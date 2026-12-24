# Top Picks

New Top Picks publications use the [market trade-score policy](top-picks-market-policy.md).
Stock conviction stays visible, while one directional market multiplier replaces
the old numerical regime overlay for Top Picks eligibility and ranking. The
shared Grade engine retains the formula documented below. The linked policy
specifies the Top Picks-only timing changes, live approval and prospective
Track Record measurement; it supersedes the older Top Picks overlay behavior
described in this reference. No other research desk adopts this new policy.

The canonical spec for how a name becomes a **Top Pick**. The engine is a clean
rebuild (it replaced a 263-knob, four-document tangle of nine self-contradicting
reworks). It lives in the `// TOP PICKS ENGINE` block of
[`scripts/build.mjs`](../scripts/build.mjs); every threshold below is a named
constant in [`lib/top-picks-config.mjs`](../lib/top-picks-config.mjs) (moved
there 2026-11-06 with no change in values) or, for the sector / factor /
same-run caps, [`lib/top-picks-caps.mjs`](../lib/top-picks-caps.mjs). **If the code and this doc disagree, the code wins — fix the doc.**

> **Scope.** "Top Picks" = the ≤6 *actionable* trades the engine will put on
> today (`picks.json`). It is **not** the grade-any-ticker search (`grades.json`,
> the full ~138-name index, a FREE feature). Both share one `scoreTicker()` pass;
> Top Picks then adds gates (a tradeable contract, re-entry suppression, sector
> caps) and ships only the survivors. The roster may honestly ship **fewer than
> 6, or zero** — *cash is a position.* A zero-candidate current build publishes
> an empty roster; it never republishes yesterday's picks as current trades.

The full Top Picks decision pipeline runs twice each regular market day, at
11:00 and 15:30 ET. The roster, grounded research, contract selection, churn,
roster snapshot, and track-record marks refresh together. Other full builds
carry that coherent snapshot forward unchanged while shared grades and market
data continue to refresh.

---

## 1. The one rule

Asset conviction folds into **one number per ticker, `total`**. Entry Timing is
a separate execution decision, so a strong thesis can remain strong while the
correct action is still Wait or Avoid. The market regime is a continuous,
directional overlay applied only after the four asset pillars and IV Cost have
formed the side; it is not a fifth alpha pillar and it never consumes the Entry
Timing score.

```
base       = Trend + Flow + Fundamentals + Narrative
             (each asset pillar clamped to ±5)
side       = sign(base)            (+ = call, − = put)
preRegime  = side × max(0, |base| + ivCost)        (ivCost −2..+1)
total      = regimeOverlay(preRegime, side)

conviction = |total|
entry      = entryTimingV3      (execution-only −8..+2 → Go / Wait / Avoid)
```

`scoreTicker()` runs this for every ticker. `buildGradesIndex()` keeps them all
(`grades.json`); `buildTopPicks()` keeps the actionable ones and ships a contract.

### The six lessons that shaped it
The only non-obvious rules are the ones real losses taught us (the old engine ran
a ~5–11% win rate). Everything else is deliberately plain:

1. **Direction is what kills you** — 100% of past losses were direction-driven,
   not theta. So the side call matters most, and the engine will **stand down**.
2. **Don't buy the top / catch a knife** — losers had max-favorable-excursion
   ≈ 0% (they fell the instant they were bought). → the **entry-timing** penalty.
3. **Controlled single-option exposure**, 0.30–0.50 absolute delta with 0.40
   preferred and a 15% OTM ceiling. Debit-spread anchors retain ~0.55Δ.
4. **One entry per name** until it resolves — 58% of past entries were restacks
   of the same losing thesis. → **re-entry suppression**.
5. **Fast option exits** (+25% take-profit / −50% stop; the bank-half-and-trail
   scale-out is opt-in — see §8).
6. **Willing to go short and to hold cash** — long-only into a risk-off tape was
   fatal; fewer/zero picks is allowed.

---

## 2. The four pillars (`scoreFundamentals/Technicals/Mechanicals/Narrative`)

Each pillar is the integer sum of a few clearly-motivated signals, then clamped
to **±5** so no single family dominates a thin thesis. Every signal renders as a
chip on the card (`{key,label,score,value,note}`).

**Technicals** (trend & momentum — the core read for a ~2-week option):
RSI movement (±1), RSI extreme reading (contrarian, reversal-confirmed, asymmetric:
oversold-and-turning +2, overbought-and-turning −1),
moving-average trend (±1), streak read with the trend (±1), support/resistance
break against the **prior** 20/100-day range (±2), and a capped
**standardized-move** family. (The AI chart-pattern vote was removed on
2026-10-19; the MACD and 52-week votes on 2026-11-06, see "Price pillar
fixes" below. `GRADE_MODEL_VERSION = "2026-11-price-pillar"`.)

The standardized-move family computes trailing return z-scores at 5, 10 and 20
sessions plus a volume z-score, with ATR-normalized distance or Bollinger `%B`
as volatility-regime context. The correlated readings produce **one capped
contribution**, never four stackable points. An extreme positive move earns only
a modest continuation credit when the latest confirmed bar rises on expanding
volume and the prevailing trend agrees. Conflicting positive/negative extreme
horizons fail neutral rather than letting an older rally hide a fresh selloff.
The same upside move without direction-matched volume confirmation, or after an
extended streak, scores `−1` and feeds the Entry Timing exhaustion audit. An extreme
negative move may support a mean-reversion setup only when price holds/reclaims
support and selling volume is drying; it cannot average away the falling-knife
veto. **Unsigned raw volume never scores.** Raw relative volume remains evidence
for signed Mechanicals and Entry Timing confirmation, not an automatic bullish
grade point.

**Mechanicals** (order flow leads price short-term):
unusual options flow (signed since 2026-11-16, see "Signed option flow": +1 at a
signed balance of +0.30, −1 only at −0.40, because put buying is often a hedge;
`FLOW_SIGNED=0` restores the older +1 at an ask-side call/put ratio ≥1.5, −1 at
≤0.5), open-interest call/put skew (+1 above 1.5,
−1 only below 0.5), short interest (+1 only when ≥15% of float is short AND shorts
are covering ≥5% AND the 5-session return is positive; −1 when shares short rise
≥5%; no vote without a share-of-float figure, so none on funds), unusual intraday volume + direction (±1; since 2026-11-17 the session so
far against the measured intraday curve, see "Intraday volume read").

**Fundamentals** (slower, but the *event* signals still move fast):
earnings surprise (±2; not scored when the EPS estimate is under $0.10; see
"Earnings surprise unit fix"), EPS
growth and revenue growth (each −2..+2 against the name's **sector norm**, see
below), analyst price target (+1 only at ≥20% upside, −1 at ≥10%
downside), analyst rating *changes* (±2), P/E vs sector (±1), guidance
(raised +3 / inline +1 / soft −1 / lowered −3, with a dividend-headline guard;
with no guidance read the FY estimate gives +1 at ≥10% growth and −3 at ≤−10%),
major contract won/lost (+2/−3, only while a contract/deal headline from the
last 30 days is in the name's news — `freshMajorContractStatus`),
**capital raise / dilution** (a fresh
headline-flagged financing: equity/convertible issuance −2/−3, debt/notes
−1/−2/−3, buyback +2/+3 — magnitude-scaled so a multi-billion bond raise or
dilutive deal is a *dominant* driver, not a footnote; `data.capitalRaise`),
free cash flow (±1; since 2026-12-22 read after stock-based pay, see "Stock pay
counts as a cost"), and a bounded **CapEx quality** signal (−2..+0.5). The
forward **trajectory** (`computeFundamentalsTrajectory` — guidance, growth
acceleration, revisions, margin slope, surprise momentum) is still computed and
shipped as `pillars.fundamentals.trajectory = { dir, score, confidence, reason }`
for the ↗/↘ badge, Stock Picks, Sector Rotation and the AI grader prompt, but it
is **not scored** (2026-10-10): it re-counted inputs the pillar already scores.
Net-margin trend was removed from the score for the same reason.

**Sector growth norms** (2026-10-20, `lib/sector-growth.mjs`,
`GRADE_MODEL_VERSION = "2026-10-sector-growth"`). Revenue and EPS growth (latest
quarter vs the same quarter a year earlier) are judged against the growth that is
normal for the name's kind of business, anchored to long-run industry history
(Damodaran's Jan 2026 industry dataset) and the S&P 500's 10-year averages
(FactSet: revenue 5.7%/yr, earnings 9.5%/yr). Each profile has an in-line band:
at or above its top +1, at or above the "+2" bar +2, inside the band 0, below
the band −1, below the "shrink" bar −2.

| Profile | Revenue in line | +2 at | −2 below | EPS in line | +2 at | −2 below |
|---|---|---|---|---|---|---|
| Software | 12–20% | 30% | 0% | 15–25% | 40% | −20% |
| Semis (NVDA included) | 10–20% | 35% | −15% | 10–25% | 50% | −30% |
| Semi equipment (ASML, AMAT, LRCX) | 8–15% | 25% | −15% | 10–18% | 35% | −25% |
| Memory & storage (MU, SNDK, WDC, STX, DRAM) | 10–25% | 50% | −25% | 10–40% | 100% | −50% |
| Mega-cap platforms | 8–15% | 25% | −5% | 10–18% | 30% | −15% |
| Hardware & networking (SMCI included) | 5–15% | 30% | −15% | 10–20% | 35% | −20% |
| IT services | 3–8% | 15% | −5% | 5–10% | 18% | −10% |
| Banks | 3–9% | 15% | −10% | 5–12% | 25% | −20% |
| Payments | 7–12% | 18% | −5% | 10–15% | 25% | −15% |
| Brokers | 5–15% | 30% | −15% | 5–15% | 35% | −25% |
| Pharma | 3–10% | 20% | −10% | 4–12% | 25% | −20% |
| Managed care | 6–12% | 18% | −5% | 8–14% | 20% | −10% |
| Retail | 2–7% | 11% | −5% | 5–10% | 18% | −15% |
| Apparel | 2–8% | 15% | −8% | 3–10% | 20% | −20% |
| Restaurants | 3–8% | 14% | −5% | 5–10% | 18% | −15% |
| Media | 3–8% | 15% | −8% | 3–12% | 25% | −20% |
| China internet | 5–12% | 25% | −10% | 5–15% | 30% | −20% |
| Power | 2–10% | 20% | −15% | 3–12% | 25% | −25% |
| Electrical / data center | 10–20% | 35% | −10% | 12–20% | 35% | −15% |
| Early-stage (Space, CBRS) | +1 at 30% | 60% | −10% | not scored | | |

Two guards keep one bad print from reading as a decline:
- **Recovery.** A below-norm penalty is waived when the year-over-year rate rose
  at least 10 points on the quarter before (20 for memory and early-stage),
  e.g. −40% → −10%. The verdict reads "recovering" while the rate is negative
  and "improving" once it is positive. Revenue reads the accumulated quarterly
  revenue history; EPS reads quarterly GAAP net income (the same basis as
  Yahoo's EPS growth figure, and unaffected by stock splits). The history must
  end at the latest reported quarter. Comparing two year-over-year rates keeps
  seasonal quarters (a holiday quarter, a 16-week fiscal Q4) from tripping it.
  Without two quarters of revenue history, the consensus revenue estimate for
  the next quarter stands in. EPS has no consensus stand-in because the
  estimate is adjusted EPS while the scored figure is GAAP.
- **EPS one-off.** An EPS penalty needs confirmation: revenue below its norm
  too, or net income growth below the EPS norm the quarter before as well. A
  single weak EPS quarter on healthy revenue is shown but not scored.

Names outside these profiles (ETFs) keep the old one-size bars: EPS +1 at ≥10%,
+2 at ≥30%, −2 below −25%; revenue +1 at ≥8%, +2 at ≥20%, −2 below −20%.

CapEx quality measures the sequential and year-over-year change in CapEx/Sales
(CapEx/Operating Cash Flow is the fallback only when OCF is positive), compares
the current burden with the company's own multi-year history and with eligible
sector peers, and ships every ratio, comparison window and availability flag in
the signal audit. Large acceleration is negative when it is above its own/peer
burden and lacks a corresponding structured forward-revenue estimate or
improving FCF/OCF conversion. The current implementation awards only `+0.5`, and
only when both the forward revenue estimate and FCF conversion improve. A prose
growth narrative already scored in Narrative is not counted again inside CapEx
quality; without a structured tie between the spend and that growth, it stays
context rather than a second point award.

Availability is honest. The engine does **not** infer backlog growth from a
contract headline, does not substitute ROA/ROE for ROIC, and does not treat
generic guidance as revenue guidance. Until backlog or ROIC arrives as a dated,
structured source, management revenue guidance, backlog and ROIC remain
`unavailable`, not `false` and not zero. Analyst forward revenue support is
labeled as an estimate, never as management guidance.
Thin, stale or misaligned CapEx, sales, OCF or peer histories likewise produce an
available-false, zero-point signal rather than a guessed ratio. Scoring requires
at least five aligned quarterly observations (current plus the year-ago
comparator), and the latest quarter must be no more than 200 days old. The separate
Mag-7 AI CapEx desk is context only and never fills a missing company-level
Top Picks observation.

> **ETFs / funds have no Fundamentals pillar.** For a curated `SECTORS[sym] ===
> "ETF"` (GLD, SLV, USO, SPY, TLT, …) the whole company-fundamentals pillar is
> suppressed (score 0, one "n/a for a fund" chip) — a basket has no earnings,
> guidance, contracts or cash flow, and the AI news reads otherwise hallucinate
> them (a "major contract lost" on a gold ETF). An ETF's grade rests on its
> price action (Technicals), flow (Mechanicals) and the macro Narrative.

**Narrative** (light — one AI read is noisy):
news catalyst (bullish +2 / bearish −3, asymmetric), sector narrative (±2, faded
by lifecycle). Social sentiment (Stocktwits) is shown but not scored since
January 6, 2027 ("Stocktwits left the grade" below).

Continuous signals retain their raw values and documented transforms in the
payload. Price/volume dislocations use the own-series z family above; IV Cost
reads the shared own-history IV band described in §3. Absolute bars still
define grade tiers, and no rolling normalization may silently change a tier or
erase an availability failure.

---

## 3. Entry timing (`computeEntryTiming`) — the risk control

Reads one aligned **confirmed OHLCV** series (the in-progress daily bar is
dropped once) and returns an execution-only score clamped to `−8…+2`. It never
changes `total`, side, or conviction.

The five capped component groups are:

| Group | Core behavior |
|---|---|
| **Extension / exhaustion** | Prior-ATR distance and five-session impulse, with percentage floors, set mild `−1` and soft `−2…−3` bands. RSI heat remains supporting evidence. A hard `−6…−8` top guard requires multiple extreme readings **plus** a momentum rollover or ≥1.8× volume climax, unless one reading is catastrophic. Extension alone is not exhaustion. |
| **Pullback / setup** | Detects a real prior impulse over 20 sessions, requiring at least 4% or 2 ATR. An orderly 25–50% impulse retracement (or 0.75–1.75 ATR) that holds structure earns `+1`; drying pullback volume ≤0.90× adds another `+1`. Deep/stale pullbacks lose points. |
| **Momentum confirmation** | MACD histogram turning with the trade on the correct side of SMA20, RSI recovery from the opposite extreme, and a directional ≥1.3× turn day are correlated evidence and therefore cap at `+2`. Strongly adverse momentum is `−2`; mixed RSI/MACD is `−1`. |
| **Events** | A scheduled earnings release or major macro event inside the **next two trading sessions** is a hard Wait for the shared grade. Top Picks may instead trade through it as an **event play** when the evidence agrees (see "Event plays, November 6, 2026" below). Session distance, not calendar-day distance, controls the veto so a Monday event is treated correctly on Friday. The next near-term tier is a moderate penalty; distant events are neutral/context only. A hard event cannot be averaged away or cleared by the AI. |
| **Structure / payoff** | A nearby support/resistance level defining invalidation within 2 ATR earns `+1`; level confluence adds `+1`; unclear structure is `−1`. A call invalidation must be below entry and a put invalidation above entry before risk or R:R is computed. Go additionally requires estimated reward/risk ≥1.5:1. |

Falling-knife logic is an override, not just another negative row. With prior
volatility available, the candidate adverse-move thresholds are max(3%, 2 ATR)
for one session and max(4%, 1.5 × √3 ATR) over three sessions. A candidate needs
at least two breakdown traits for the ordinary veto. Severe thresholds are
max(5%, 2.75 ATR) and max(7%, 2.3 × √3 ATR). Each ATR reference ends before the
entire tested return window. Countertrend trades multiply the ATR terms by
0.75 without lowering the percentage floors. Emergency adverse moves of 20%
in one session or 30% over three still veto regardless of ATR. Missing prior
ATR retains the legacy percentage fallback. Exact extension/impulse bands and
limitations are documented in [risk policy](risk-analysis-policy.md).

Final mapping:

- hard knife/exhaustion → **Avoid**;
- event inside the next two trading sessions → **Wait**;
- score `≤−5` → **Avoid**;
- score `−4…+1` → **Wait**, with a pullback/reclaim/reversal/event trigger;
- score `≥+2` → **Go** only with positive directional confirmation, two
  independent evidence families, invalidation within 2 ATR, and payoff ≥1.5:1.

Regime changes the proof required instead of applying a blanket aligned-trade
bonus. Countertrend calls/puts need a reclaim, full momentum confirmation and
structure. In strong risk-on, an already-extended call needs full confirmation
and payoff; the same applies to an already-extended put in risk-off. A clean
pullback with the tape is not penalized.

### Entry signal (`computeEntrySignal`) — buy now vs a trigger price

The per-pick **"✅ Buy now / ⏳ Wait $X"** call — and, since 2026-07-10, the
**third hard gate on the actionable group** (§9a): an actionable pick must
read buy-now, so a wait/dip/event-triggered name demotes to the "wait for
entry" watch tier until an (hourly) build confirms the entry. Every actionable
pick still enrolls in the track record (§9); with the gate live, new
enrollments are by construction all buy-now entries.

**The FINAL buy/wait call still uses the AI final grader, but AI is a ratchet,
not an exception to GO**:
`generateAiTheses` returns an **`entryVerdict`** (`buy-now`/`wait`) +
`entryReason` alongside the grade, judged over the whole picture — catalyst
urgency, the calendar, macro, IV, live **web-search research** (§9), and the
deterministic price read below, which rides its prompt as *context, not the
answer*. A final Buy Now requires **all deterministic GO invariants**: no
next-two-session event or hard veto, positive directional confirmation, at
least two independent evidence families, a clear invalidation within 2 ATR,
reward/risk ≥1.5:1, and the full crowded/counter-regime proof (including a
successful reclaim when required). The AI may turn a deterministic Go into
Wait (`wait-ai`, `rosterMeta.aiEntryHeldBack`). It may promote only an ordinary
**nonnegative soft Wait whose complete invariant package already clears**; it
can never promote a negative/incomplete/hard Wait or Avoid, bless a soft
extension that lacks full proof, or bypass an unavailable payoff/structure input. A missing verdict
(keyless/offline, legacy cache, past the grader cap) falls back to the
deterministic read — never a fabricated buy. The final call is overlaid onto
`entry` so the card, enrolled cohort and gate always agree, and the full GO
invariant state is part of the thesis cache signature so the verdict re-reads
when any prerequisite changes.

The live quote overlay is bound by the same contract. A reached reclaim or an
incompletely confirmed pullback can arm an amber alert intraday, but price alone
cannot waive a prerequisite. A green live buy-zone appears only when the baked
daily read had already cleared the readiness bar plus every direction,
structure, payoff, event, crowded-trade and counter-regime invariant.

`computeEntrySignal` no longer runs a second momentum checklist. It translates
the single timing result into the action: Go → `buy-now`; hard event →
`wait-event`; confirmed exhaustion → reachable `wait-pullback`; wrong-side
trend → `wait-reclaim`; knife/broken setup → `wait-reversal`; other waits →
a nearby structure/minor-weakness trigger. The entry payload carries the
component audit, readiness prerequisites, invalidation, target, and R:R.

**IV cost** (`computeIvCostContribution`, direction-agnostic) remains bounded
`−2..+1`, and since **2026-10-26** its points come from the site's one
"expensive options" rule (`lib/iv-richness.mjs`, `IV_RICHNESS.classify`) rather
than a cross-sectional cohort: **Rich or Very rich costs 2 points, Cheap earns
1, everything else is neutral**. The bands read the name's own ATM ~30-day IV
history and its realized moves — `cheap` ≤20th percentile; `rich` ≥80th **and**
IV above 30-day realized vol; `very-rich` ≥90th on the same condition — so a
high percentile while IV sits at or below realized moves is **not** rich (the
options are keeping up with the moves, not charging extra for them). A missing
realized-vol read lets the percentile decide alone, which errs toward expensive
(no extra credit, and no naked long). Earnings inside 14 days is a shipped tag
(`earningsSoon`), never a band. The universe context now supplies only the
snapshot date: a rank whose `asOf` doesn't match the universe's is dropped from
live scoring rather than voting stale. The payload ships `band`, `bandLabel`,
`bandNote`, `ivOverRv`, `rv30`, `pctile`, `ownZ` and `method`
(`IV_RICHNESS_VERSION`). The same four consumers read that one band: this score,
the structure router below, the Strategy builder and Trending IV's `elevated`
flag — change the module, not a call site. (Before 2026-10-26 the points came
from a standardized comparison across the fresh eligible universe, with the
own-history percentile/z as interpretation only; that cohort machinery is
retired.)

A materially inverted **non-event** term structure (`IV90 − IV30` below a
documented negative materiality threshold) may add one small long-premium
penalty, capped at `−0.5` inside the existing IV Cost bound. If earnings or a
scheduled macro event already explains the front volatility, the event overlay
owns that risk and the inversion is context only — never a duplicate penalty.
IV Cost is mirrored by `sign(base)`, so expensive
premium reduces call and put conviction symmetrically and can never cross zero or
manufacture the opposite side. The 25-delta risk reversal is **not** an IV Cost
point: adverse intended-side skew can only route an otherwise eligible naked long
to a debit spread (§6.5); it cannot change direction, conviction, or create a
credit trade on its own.

---

## 4. Tiers (`tierForScore`) — fixed absolute bars

| `|total|` | Tier | Conviction |
|---|---|---|
| ≥ `PICKS_TIER_STRONG` (7) | Strong Call / Strong Put | Very High |
| ≥ `PICKS_MIN_CONVICTION` (4) | Call / Put | High |
| else | No Trade | — (not shipped) |

The bars are absolute and stable. Universe-relative IV and the continuous regime
overlay may re-rank or demote within those bars, but neither may promote a name
that failed its pre-overlay bar or lift a Moderate name into the Strong tier.

---

## 5. Market regime — continuous tape overlay (`computeMacroRegime`)

A multi-axis cross-asset gauge that **resets every build** from the live factors
(no cross-build persistence — the chip reflects *this* build's tape). Each axis
votes −2..+2 (negative = risk-off); the composite sets the descriptive state ∈
`risk-on` / `neutral` / `risk-off` / `severe-risk-off`. The descriptive state is
not itself a flat score nudge. The engine combines the overall risk score with
the forward Scenario Engine's risk-off, continuation and exhaustion
probabilities, gross cap and warning count into a continuous **Regime Bias**
(practical range approximately `−2..+2`). The shipped `riskScore` uses the
dashboard convention `0 = risk-off`, `50 = neutral`, `100 = risk-on` (so 56 is
a modest risk-on lean). The axes:

| Axis | Reads |
|---|---|
| **Indexes** | SPY + QQQ — the overall market (1d move, 5d, 20D trend). Shares an equity cluster with breadth and rotation. |
| **VIX** | level + trend + term-structure backwardation |
| **Yields** | 10Y / 30Y 1d bps (bonds) |
| **Dollar** | DXY 1d/5d (USD) |
| **Fed path** | FedWatch hawkish drift **+ an imminent FOMC decision** (≤3 sessions → cautious) |
| **Commodity** | crude spike + gold haven bid (supply / war shock) |
| **Geopolitics** | war / tariffs / Iran / sanction headlines + the AI narrative layer |
| **Inflation** | CPI YoY momentum + unemployment (Sahm) |
| **Fear & Greed** | CNN equity internals (confirming vote; also raises a `fragile` flag) |
| **Global tape** | overnight cross-asset breadth (futures / Asia-EU / yen / BTC) |

The composite is **weighted** (`MACRO_AXIS_WEIGHTS` — each axis's −2..+2 vote is
scaled by how directly that factor prices equity risk, in *both* the net-stress
sum and the effective axis counts): the Indexes axis ×1.5 (the market's own read),
Fed path / credit / VIX ×1.25, yields / 2Y / global tape / breadth ×1.0, dollar /
MOVE / commodity / geo / put-call ×0.75, and inflation / sentiment / rotation ×0.5
(monthly CPI transmits via the heavier Fed-path/rates axes; F&G re-aggregates
other axes; rotation is derivative of equity). Override per axis via
`PICKS_MACRO_AXIS_WEIGHTS="fed:1.5,inflation:0.25"`; the weights ship in the
thresholds sidecar so the browser's live re-port weighs identically, and each
axis tile shows its ×w chip. The composite is also **collinearity-aware**
(`macroEffectiveAxisCount` — a coordinated vol/fear or dollar/rates move counts
once, not N times: the heaviest lit axis in a cluster counts at full weight,
extras at the cluster discount × their weight; the **Inflation axis sits in the
rates cluster**, since a hot CPI's equity impact transmits through the Fed
path / yields / dollar the tape already reads live, and the monthly CPI vote
otherwise double-counts that one tightening story for weeks at a time). All three
regime gates use **effective** (weighted, collinearity-discounted) axis counts:
`severe-risk-off` needs ≥3 effective risk-off axes **and** stress ≤ −4; `risk-off`
needs ≥2 effective **and** net stress ≤ 0 (`PICKS_MACRO_RISKOFF_STRESS` — two
marginal −1 votes can't lock the tape defensive against a broadly positive board);
`risk-on` needs ≥2 effective risk-on axes, stress ≥ +2, ≤1 effective dissenting
axis, a non-negative VIX **and Indexes axis**, and no axis at −2 (an acute
reading vetoes at any weight). (The table
above lists the original ten axes; the gauge has since grown to sixteen — 2Y
yields, bond vol/MOVE, breadth, put/call, credit spreads and sector rotation
vote alongside them, same −2..+2 convention.)

Market-data coverage is separate from the regime. A directional label requires
usable index and VIX observations plus another confirmation family. Missing core
inputs produce `insufficient-data`, not `neutral`; incomplete optional inputs
produce a partial-coverage disclosure. Missing values stay null. Insufficient
coverage caps the regime multiplier at 0.5 and cannot create a positive Regime
Bias or a forward scenario forecast.

HY credit votes use the ICE BofA HY OAS level and five-session spread change.
HYG/LQD relative performance is context only because the funds have different
interest-rate durations. The spread observation date is distinct from collection
time. Falling Treasury yields do not receive a positive easing vote when index,
VIX, or credit signals show stress.

The Owner Market Analysis evidence panel uses those same axis votes and weights.
It shows missing inputs, opposing votes, and weighted contributions. Raw market
moves do not create a second risk-on/off verdict. The combined model limit is
`regime multiplier × scenario multiplier`, before edge and portfolio limits;
it does not report observed holdings. Details merge accepted quote observations
with retained build-time trends. Untimestamped or stale quotes are not treated
as current observations. Source times accept Unix seconds, milliseconds, and
ISO timestamps; closed markets and official daily series retain their dates.

Automatic saved-analysis refresh reuses the deployment ID returned by the
existing quote poll. A changed ID signals a check; returning to Market Analysis
after 15 minutes also checks saved data. There is no new polling timer, build,
AI call, or provider request. Automatic reads are limited to 12 per rolling
24 hours per tab, persisted in session storage when available. Normal checks
are at least 15 minutes apart; failures permit one retry after five minutes,
inside the same 12-read budget. Hidden tabs and inactive Market Analysis panes
do not check, and requests cannot overlap. A manual error retry is throttled
to once per 30 seconds. Initial loading is separate and can use the existing
Top Picks fallback; automatic checks read only `market-analysis.json`.

Valid newer snapshots replace regime, scenarios, and follow-through together.
Equal versions keep the current snapshot; older or malformed responses retain
the previous snapshot and show a retry message. Build time orders core versions,
with `refreshedAtIso` ordering follow-through updates within the same build.
Only the deployment ID is added to the quote response, never environment secrets.

The overlay is applied **after pillars + IV Cost and before roster ranking**;
Entry Timing remains separate. Its direction is side-aware: positive Bias
amplifies calls and dampens puts, while negative Bias amplifies puts and dampens
calls. The side is frozen from `preRegime`, so the overlay cannot cross zero,
turn a call into a put, or create a thesis. Promotion is also prohibited: a name
below the actionable bar before the overlay remains below-bar, and the overlay
cannot lift a Moderate pre-overlay grade into Strong. Operationally the allowed
tier is the lower of the pre- and post-overlay tiers; the overlay may demote or
re-rank within a tier, never promote across one. Hard Entry Timing vetoes remain
absolute.

The Scenario Engine is a **side-correct conditional filter**, not a second
alpha pillar. Alignment
compares the candidate's actual side with the scenario direction: a put aligned
with a bearish primary scenario is `with-primary`, not automatically
counter-regime; the symmetric rule holds for calls in a bullish scenario.
Dominant high-gross continuation gives already-eligible aligned names only a
bounded `+0.15` ranking nudge. An against-primary name in that state is admitted
only when its **pre-overlay** grade was already Strong / Very High, and the
regime layer cannot boost it. Against-scenario names otherwise receive a small
adverse adjustment and explicit labeling; the filter may only retain, demote,
downsize or remove them — never raise a weak name, flip its side, or backfill a
below-bar idea. The scenario size multiplier is enforced after portfolio
normalization as a genuine per-name cap, so released allocation stays cash
instead of being redistributed. The regime's stress-ramped `grossMult` can
de-gross the whole book independently of conviction.

Every shipped pick carries a structured `regimeOverlay` audit:

```text
{ state, riskScore, bias, tradeBias, adjustment,
  preRegimeTotal, adjustedTotal, alignment, primaryScenario,
  tapeSignals[], warningCount, grossMultiplier, asOf }
```

`tapeSignals` cites the selected decision-grade components (for example
Breadth, aggregate Put/Call, HY credit, MOVE, VIX level/change, and
Offense/Defense Rotation). Missing/stale tape is unavailable and cannot vote.
The global per-axis breakdown, raw inputs, scenario probabilities and threshold
snapshot remain in `rosterMeta`; the per-pick object explains exactly which
bias and alignment affected that name.

The engine ships a per-axis breakdown + the raw inputs + a threshold snapshot in
`picks.json`'s `rosterMeta.macroRegime`, so the browser's **live market tape**
(`computeLiveMacroRegime` in `scripts/render/app-js.mjs`) recomputes the *price*
axes (Indexes/VIX/yields/dollar/commodity/Fear & Greed/global) intraday from
`/api/macro-live` while the Top Picks tab is open — the slow axes (Fed path,
geopolitical news, inflation) carry from the last build. Keep the two in sync.
(`applyMacroRegimePersistence` / `detectMarketRegime` remain exported for the SPY+VIX
fallback chip + tests, but the build no longer persists — it resets each bake.)

---

## 6. Contract selection (`pickContractForPick`)

A single near-the-money long on the graded side. Hard filters, then a composite
quality score picks the best survivor:

- **DTE** 30–90, ideal 45–75 (one floor for roster, autoPick and vertical legs)
  — moved out from 14–60 / ideal 21–45 on 2026-07-10: picks are
  buy-and-hold-while-the-thesis-holds trades (no time stop, §8), and a 2-week
  contract turns a thesis trade into a theta race. `MAX_EXPIRATIONS` in
  `build.mjs` was raised 10 → 14 so weekly-heavy chains actually reach the
  window (10 slots topped the most liquid names out around ~46 DTE).
- **|Δ|** 0.30–0.50 (target 0.40) — single options may be up to 15% OTM; percentage loss can still be large. Vertical legs hold a ±0.15 band around their own targets.
- **Spread** ≤ 12% (roster ≤ 10%), **OI** ≥ 100 (lenient/autoPick mode: 50),
  **IV** ≤ 200%. Crossed quotes (bid > ask) are rejected outright.
- **Premium** ≤ max($35/share, 12% of spot) — price-aware.
- Composite quality (delta fit weighted hardest, then spread) must clear
  `PICKS_MIN_QUALITY` (0.45) or the name drops. Ship fewer picks rather than an
  untradeable contract.

The contract payload carries the fields the card renders (greeks, breakeven,
expected move, R/R, probability-of-profit, `contractQuality`).

---

## 6.5 Strategy selection (`selectStrategy` + `pickVerticalForPick`)

The grade decides the **side + conviction**; the strategy layer decides the
**structure** — none, naked long, debit vertical, or credit vertical — so the
engine stops reflexively buying a single long into every setup *and* never
recommends a trade when the **thesis** is too thin to justify one. It is
**deterministic** and keyed on the IV band + conviction + the **thesis tier**
(`assessThesisQuality`, §9). The IV band is the shared rule
(`lib/iv-richness.mjs`) over the current ATM-30d `ivRank` (computed in
`attachIvRanks`) and the name's 30-day realized vol — the same band the IV Cost
score in §3 reads, so the structure and the score can never disagree about
whether a name's options are expensive. The non-event term slope and 25-delta
skew are separate routing inputs. Top Picks consumes only the bounded term
penalty and one-way skew router specified here; the full term/skew surfaces and
history remain Quant Lab context rather than a new alpha pillar.

> **Since 2026-11-07 the default is a single option** (`PICKS_SINGLES_DEFAULT`,
> on). See "Single options by default, November 7, 2026" at the end of this
> file for the rule that applies now. The table below is the earlier engine
> mix, which `PICKS_SINGLES_DEFAULT=0` restores.

The decision tree is checked top-down (first match wins):

| # | Condition | Structure | Why |
|---|---|---|---|
| 0 | **Thesis tier is `weak`**, except an explicitly labeled defensive tactical put | **none** | The grade cleared the bar but the case is thin / single-pillar → recommend *no trade*. Ship the grade + thesis as a watch idea (the "high grade but weak thesis → no strategy recommendation" rule). The pre-existing risk-off tactical-put path is the narrow exception: it stays watch-only but must carry a real defined-risk structure. |
| 1 | The shared IV rule calls the options **Very rich** (`lib/iv-richness.mjs`: `pctile ≥ 90` **and** IV above 30-day realized vol) — **and** no imminent event/earnings | **credit vertical** | Premium is expensive by the site's one measure → *sell* it on the bias side (bullish → bull-put, bearish → bear-call); sell near-money, buy a further-OTM wing, targeting a credit ≈ ⅓ of the width. High IV mean-reverts and theta works for you. The **headline rule** — fires even at strong conviction. Since **2026-10-26** this is the `very-rich` band only: the old 1.5σ / 60th-percentile `PICKS_IV_CREDIT_Z_ELEVATED` test made roughly a third of the universe a credit candidate on premium that wasn't actually rich versus the stock's own realized moves. The plain `rich` band (≥80th + above realized) no longer routes to credit; it costs the grade 2 points and blocks a naked long. |
| 2 | Strong tier (`|total| ≥ 7`) **and** thesis tier `strong` **and** the shared rule reads the options **Cheap or Normal** (not `rich`, not `very-rich`), no event, and no materially adverse intended-side 25Δ skew | **naked long** | **Rare.** Exceptional, multi-signal conviction and a strong thesis with reasonable IV/skew → a single long for max delta/gamma + uncapped upside. Rich put skew blocks a naked put; rich call skew blocks a naked call. |
| 3 | Everything else — moderate conviction/thesis, **or** a strong view into rich (or event-blocked very-rich) IV, **or** an imminent event/earnings | **debit vertical** | The default: long near-money financed by a short OTM wing (same side). Caps theta/vega + the premium at risk; defined-risk into events (a naked long eats the IV crush, a credit spread eats the gap). |

The IV percentile/z-score is computed from the in-memory history only after this
build's ATM ~30-day IV sample has been upserted. A sample must have a plausible
IV (2%-500%) backed by a positive two-sided bid/ask; Yahoo's premarket/opening
placeholders (`bid=ask=0`, often with IV near zero) cannot enter IV history,
skew, term structure, or the debit-versus-credit decision. Each observation has
`capturedAtIso`, and each shipped rank carries its `asOf` date. If the current
chain cannot produce a usable ATM IV, the rank is omitted from live scoring
instead of reusing yesterday's premium regime.

Missing or stale IV history is labeled `unknown`, not `reasonable`. Without a
current percentile, the automatic strategy router recommends a debit
spread and does not permit a single long. This limits premium outlay; it does
not establish that the spread is cheap or has positive expected return.

Skew is a one-way safety router. When the intended long option is materially
rich relative to the opposite wing, row 2 demotes to row 3 so the short leg helps
finance that skew. Skew never awards points, changes side, upgrades debit to
naked, or selects a credit spread by itself. The non-event term inversion is
already bounded inside IV Cost; Strategy displays it but does not subtract it a
second time. The own-history skew z-score is preferred once mature; while that
history is collecting, a raw intended-side premium of at least five volatility
points is the documented fail-closed fallback that still blocks a naked long.

In the earlier engine mix, a binary **earnings date within
`PICKS_STRATEGY_EARNINGS_DAYS` (14d)** or an active scheduled macro-event window
forces row 3 (with singles by default, only the earnings date does) — defined-risk only, no naked
long into the IV crush, no credit spread
into the gap. This broader structure window is distinct from §3's hard GO veto
inside the next two trading sessions. A `none` pick carries **no contract** and
is never enrolled in the track record (nothing to mark).

> **Audit the structure mix.** `buildTopPicks` records
> `rosterMeta.strategyMix` plus `rosterMeta.creditDeferred` so an event, skew, or
> unavailable wing cannot silently turn every name into the same structure.
> Event and skew deferrals must carry their exact reason. Validate any routing
> threshold on resolved picks before changing it — see §11.

`pickVerticalForPick(side, data, rfr, {type})` builds the two-leg contract:
- **debit** legs are the *same* type as the side (bull-call / bear-put): long
  ~0.55Δ near-money + short ~`PICKS_DEBIT_SHORT_DELTA` OTM wing. A candidate
  must clear `PICKS_DEBIT_MIN_RR` (1.0 — **reward:risk ≥ 1x**, i.e. the net
  debit can never exceed half the strike width) or it is rejected; a debit
  spread whose payout is under 1x the risk is never recommended.
- **credit** legs are the *opposite* type (a bull-put on a bullish name): short
  ~`PICKS_CREDIT_SHORT_DELTA` near-money + a long wing chosen by
  `pickCreditWing` to collect ≈ `PICKS_CREDIT_WIDTH_FRAC` of the width (rejecting
  anything under `PICKS_CREDIT_WIDTH_FRAC_MIN`).

The payload carries `structure` (`long` / `debit_vertical` / `credit_vertical`),
`legs[]` (`{qty,type,strike,iv,delta,thetaDay,vega,mid,…}`), `shortStrike` /
`longStrike`, `mid` (net debit/credit), `maxLoss` / `maxProfit` / `width`,
breakeven, net greeks, PoP, and `contractQuality`. `buildPickContract` permits
long → debit and credit → debit fallbacks and stamps `strategy.fallback`.
A debit or credit recommendation never falls back to a single long. If no
permitted spread can be built, the trade drops instead of bypassing the IV,
event, skew, or thesis restriction. Off via `PICKS_STRATEGY_AUTO=0` (always
naked long, legacy). Each pick ships `strategy = {type,label,reason,ivZ,…}`.

**Track-record marking is structure-aware** (`markOptionToMarket` /
`resolvePickOutcome`): a spread is repriced leg-by-leg (Black-Scholes) and the
P/L is normalized so **+ always = the trade making money**; credit verticals
take profit / stop on % of the credit (`PICKS_CREDIT_TP_PCT` / `_STOP_PCT`,
+50%/−50%), not the premium gates, and neither the theta stop nor the
scale-out/trail applies to them. The enrolled
accuracy entry stores the legs so later builds can mark it. (`diagnose-pick-losses`
skips spreads — its single-leg model would mislead.)

---

## 7. Roster construction (`buildTopPicks`)

1. A normal candidate must clear the edge-governed bar on **both `preRegime`
   and `total`**, so positive regime support cannot recruit a below-bar name.
   **The actionable bar is edge-governed** (`edgeGatedConviction`):
   when the trailing resolved book's realized option edge is materially negative
   (the live record had run a ~33% win rate against the legacy +20/−30 exits, an
   expectancy that needs >60% to break even), the bar steps **up** — to
   `min(Strong, 4+2)=6` at ≤ −8%, all the way to the **Strong tier (7)** at ≤ −15%
   — so a losing book ships only its highest-conviction reads (genuinely standing
   down, lesson #1/#6) instead of trading the same breadth smaller. It needs
   `PICKS_EDGE_GATE_MIN_N` (12) decided closes to engage and relaxes automatically
   as the trailing record recovers. Off via `PICKS_EDGE_GATE=0`; the raised bar
   ships in `rosterMeta.edgeGate`/`tradeCut`. Open picks already need Strong
   (7), so raising the candidate bar alone never slowed enrollments. While the
   gate is engaged (soft or hard), **an open pick needs |total| ≥
   `PICKS_EDGE_GATE_STRONG_BAR` (8)** (owner decision, 2026-10-19):
   `edgeGatedConviction` returns it as `strongBar`, `classifyPick` demotes a
   Strong name under it to watch (`demotion: "edge-bar"`,
   `rosterMeta.edgeBarDemoted`), and `rosterMeta.actionableBar` shows the bar
   in force. The existing, explicitly labeled
   **risk-off tactical-put** path remains a separate defensive exception at
   `PICKS_RISKOFF_PUT_BAR`; it is watch-only, capped at `0.5×` normal size after
   portfolio normalization, and never a regime promotion into Actionable.
2. Apply the continuous Regime Bias with the §5 promotion clamp. It may demote
   or re-rank a candidate but cannot rescue a failed bar, cross a tier upward,
   or flip the side formed by `preRegime`.
3. **Drop names with an open tracked position** (re-entry suppression).
4. **Drop `avoid`-timed names.** (Steps 1–4 are the **DATA GATE** — they decide
   which names are *eligible*; the AI then grades only the **top
   `PICKS_MAX_AI_THESES` (= `PICKS_COUNT`, 6)** of them, ranked by
   deterministic conviction — the AI factor is applied ONLY to the
   deterministic top 6 (owner directive). The rest ship a deterministic-only
   card.) **AI-slot priority (2026-10-19):** before choosing the 6,
   `prioritizeAiSlots` runs every open-pick test that doesn't need the AI
   (`openPickPrecheck`: the open-pick score bar, 2+ aligned pillars, the full
   GO timing package via `entryPromotionBlocked`, the factor-trend gate, a
   buildable contract for a strong thesis) and the sector / factor / side caps
   counted over the names ahead in the queue. Names that pass are graded first,
   in rank order; leftover slots go to the rest in rank order. The AI can only
   tighten those gates, so this spends the same 6 calls on names that can still
   open. The roster order is unchanged.
5. **AI veto** — the AI final grade is `reject` (the thesis doesn't hold up even
   though the data cleared): drop the name (`rosterMeta.aiVetoed`).
6. Apply the **side-correct Scenario context**. Primary-scenario alignment was
   already reflected conservatively in the overlay/tie-break: a bearish-aligned
   put and bullish-aligned call are treated symmetrically, while an against-
   primary name carries the explicit label and small adverse adjustment. The
   detailed scenario adapter then recomputes side-correct impact, timing,
   vehicle and size context for the actual call/put; it never promotes or flips.
7. **Require a tradeable contract** (else drop).
8. **Sector cap** ≤3 per sector + a correlation-factor cap (the tech/AI complex),
   ETFs uncapped; plus a per-side cap so the book isn't wildly one-way.
   **Same-run factor limit** (since 2026-11-06, live): one run opens at most
   `PICKS_MAX_NEW_PER_FACTOR_RUN` (2) new trades from one factor. Every
   actionable pick in a run is a new entry (open names are dropped by
   re-entry suppression), so the limit applies to the actionable roster and
   to the AI-slot priority pass; watch ideas keep the 5-per-factor cap. Names
   held back trace as gate `factor-run-cap` (`rosterMeta.factorRunCapped`).
   Trades carry `capsVersion` so the Track Record draws a dated divider. The
   caps live in `lib/top-picks-caps.mjs`. Why: on 2026-10-28 15:33 ET one run
   opened WDC, TSM, MU and ORCL calls together and all four were stopped.
9. **Factor-trend gate** (`computeFactorTrendHealth`): the resolved track record's
   worst loss was a long-Tech/AI-call book wiped while the *broad* tape barely moved
   (SPY ≈ −1.5%, the picks ≈ −9.6%) — a factor-specific drawdown the broad
   SPY/QQQ/VIX regime can't see. So each correlated factor's **own** trend is
   measured from its members' bars (share below the 20D SMA + median confirmed 5-day
   return); when a factor is actively breaking down (`PICKS_FACTOR_WEAK_SHARE` ≥0.6
   below 20D **and** `PICKS_FACTOR_WEAK_RET5` median 5d ≤ −3%) **new long calls** in
   it are suppressed — only a strong-tier, `go`-timed call earns a reprieve. **Puts
   are unaffected** (a falling factor is fine to be short). Ships
   `rosterMeta.factorTrend` + `factorTrendGated`; off via `PICKS_FACTOR_TREND_GATE=0`.
10. **Rank by deterministic post-overlay conviction** (`|total|`, then
   with-primary/neutral/against-primary on an exact tie, then signed total and
   symbol — the same order that picked the grader's top 6), ship up to 6. The
   rank order also governs which names survive the caps above. The AI's
   0–100 `score` does NOT rank (owner directive: deterministic-first) — it ships
   on the card as the grader's confidence; the AI's levers are the grade tier
   (classification), the `reject` veto, and the entry verdict.

**Sizing** (`applyPickSizing`): risk-based and conviction-tilted, normalized to a
gross target that **ramps with roster size** (a 1–2 name roster holds more cash)
and is scaled down by the regime de-gross and a realized-edge governor
(`computeEdgeScale` — cut gross when the trailing record's option expectancy is
negative). Each pick ships a `sizing` block (`weight`, `riskToStopPct`,
`suggestedContracts`) against a display-only `PICKS_DISPLAY_ACCOUNT`.

---

## 8. Exits (`buildExitPlan` / `resolvePickOutcome`)

- **Option-space (primary):** flat **+25% take-profit / −50% stop** on premium
  (2026-07-15, owner directive: with the book capped at
  `PICKS_MAX_OPEN_POSITIONS` 20, the prior bank-half-and-trail runners held
  slots open for days and froze enrollment — the record filled to 20 open /
  0 closed in three sessions; fast flat gates turn positions over so new picks
  keep enrolling). `PICKS_OPT_SCALE_OUT=1` restores the scale-out: at +25% the
  position **banks HALF at the marked price and arms a trailing stop on the
  runner** — floored at breakeven, ratcheting up to (peak −
  `PICKS_OPT_TRAIL_GIVEBACK_PCT` 25pts) as the runner extends (`trail-stop`),
  with the closed record blending the two halves (`0.5×banked + 0.5×exit`).
  The plan still
  surfaces the **concrete contract price** for each gate off the entry mid
  (`optionStop`/`optionTp` + per-level `optionPrice`/`optionPct`/`entryPrem`):
  e.g. a $5.00 long → stop at **$2.50**, take profit at **$6.00**. Credit
  verticals keep **hard gates on the credit** (no scale-out — decay is the
  edge): +50% take-profit / **−50% stop** (buy-back ≈ 1.5× the credit; the old
  −100% default was a 2:1 inverted payoff vs the +50% TP). The credit exit
  ladder's stock-level rungs (`buildCreditExitPlan`): **cut** anchors at the
  short strike (a close beyond it starts realizing the loss) and **take-profit**
  at the delta-estimated *favorable* move that would collapse the buy-back to
  the +50% target — NOT the expiry breakeven, which sits on the adverse side of
  entry (shortK ∓ credit) and is not a profit target; it ships as an "Also exit
  if" context line instead. The real TP trigger is the SPREAD's buy-back price
  (theta gets there with no move at all).
- **Underlying (enforced):** admission, display and the frozen stock stop use the same confirmed-bar structure plan. Invalidation is the price-derived anchor plus a 0.25-ATR buffer; target is prior directional support/resistance or the labeled 2.5-ATR projection. Risk/reward uses the published entry spot. Credit spreads retain a separate short-strike defense, also enforced. Existing recorded trades retain their stored plans. Stock targets remain advisory; premium exits remain binding.
- **Thesis-based holding (no time stop, no pre-earnings exit):** a position is
  held — through earnings prints, past two weeks — for as long as its **original
  thesis stays intact and the contract hasn't expired**. The invalidation exit
  (status `thesis-broken`) fires off the per-mark thesis re-score
  (`thesisStatus`, §9): the live grade flips to the opposite actionable side,
  the frozen stop level is breached, or every supporting driver goes quiet.
  The old **14-day time stop** and the **pre-earnings exit** (≤2 days before a
  print) were retired — both force-closed trades whose thesis was still valid.
  A theta stop still cuts a dead-money bleeder (a vehicle failure, not a thesis
  call): ≥2.5%/day bleed, red, after 4 days held, non-credit only.
- **News closes** (`closeWhy: "news"`, also `thesis-broken`; rules in
  [`news-pipeline.md`](news-pipeline.md) "News against open trades"): a guidance
  cut or an integrity event closes a call, a buyout closes any option, and since
  2026-12-22 confirmed good news closes a put (new, surprise +1 or more, high
  confidence, stock up 2%+ after the market and its own beta;
  `NEWS_POSITION_PUTS`). New record trades carry `newsPutVersion`
  (`2026-12-22-news-put`, dated divider, `ACC_RULE_DIMS` key `newsput`).

---

## 9. The feedback loop (accuracy / history / roster)

- `updatePicksAccuracyFile` enrolls **every** shipped **actionable** pick
  (`group === "actionable"`; lower-conviction watch ideas and tactical-tape
  puts are excluded, so the scorecard reflects only the trades the engine
  actually recommends). Each enrolled entry still freezes `cohort` (`go` = a
  clean buy-now from `computeEntrySignal`, `wait` = a trigger-state entry),
  `entrySignal`, and the readiness score — but since the 2026-07-10 **entry
  gate** (§9a gate 3) demotes any non-buy-now name out of the actionable group,
  every NEW enrollment is by construction a `go`-cohort entry (the cohort field
  stays recorded so the go-vs-wait A/B in `diagnose-pick-losses.mjs` can still
  adjudicate the legacy mixed-cohort history on **resolved** trades).
  (Gate history: the 2026-07-07 buy-now **enrollment** gate was retired
  2026-07-10 — it starved the record while hiding the wait-entry names
  entirely; the same-day entry gate on the actionable GROUP reinstates the
  buy-now bar but keeps the waiting names visible as "wait for entry" watch
  ideas that self-promote when their entry confirms.) Enrollment is
  dedup per `symbol:side`, **capped at
  `PICKS_MAX_OPEN_POSITIONS` (20) concurrently-open positions** — each build ships
  ≤6 picks, but re-entry suppression surfaces NEW names every build while the
  already-enrolled ones stay open until an exit rule fires, so an uncapped book
  compounded past 25 intraweek; the cap enrolls in rank order and the rest wait
  for a freed slot —
  marks each to market on its **contract** every build (Black-Scholes), resolves
  on the exit rules above, and computes stats (`winRate`, option expectancy,
  option peak/dip `avgOptHiPct`/`avgOptLoPct`, `byTier`/`bySector`/`byRegime`).
  Each enrolled entry also **freezes a display snapshot at entry** — the
  `strategy` object (`type`/`label`/`reason`/`ivTier`, term slope, 25-delta
  skew, adverse-skew guard, and `fallback`, i.e. *why* the engine shipped this
  structure) plus the contract's `expiryLabel`, `breakeven`,
  and per-leg `shortMid`/`longMid` on verticals — which powers the Track Record
  tab's per-pick **"Strategy & entry details"** disclosure (`accStrategyBlock` in
  `app-js.mjs`: the trade as taken, per-leg buy-in prices, entry cost per
  contract, greeks/PoP at entry, and the modeled value now / at exit). Legacy
  entries without the snapshot derive a structure name client-side and drop the
  missing rows.
  Two guards protect the marking loop: a **corporate-action guard**
  (`detectSplitFactor` + `applySplitToEntry` — a split between marks would
  reprice the frozen pre-split contract on the post-split tape, marking an ATM
  long −100% and a put +huge, both phantom; a spot gap matching a standard
  split ratio, corroborated by the back-adjusted price history, rescales the
  frozen dollar basis instead, exactly like the OCC adjustment, and stamps
  `corpActions` on the entry) and a **transient-miss guard** (a ticker absent
  from one build's chains — the bake tolerates up to 25% Yahoo fetch misses —
  carries its last mark forward and only resolves `dropped` after
  `PICKS_DROPPED_MIN_MISSES` consecutive misses; an unmarkable resolution is
  `void` on EVERY exit path — never counted as a win or a loss). An open trade
  on a name that has **left coverage** (no longer in `TICKERS`) doesn't wait for
  the miss counter: the next Top Picks run closes it at its last mark as
  `left-coverage` (not counted; closed rather than deleted since 2026-10-20 so
  the picks feed emits a CLOSE line for anyone mirroring the book). A `dropped` close that already happened on an
  uncovered name stays visible but is relabeled `left-coverage`, neither a win
  nor a loss, so it is out of every stat and the edge governors. **Rule log
  (2026-10-19):** every Top Picks run, `buildTopPicks` records the first rule
  that kept each candidate from opening (`rosterMeta.turnedAway`, gates such as
  `below-strong`, `losing-streak-bar`, `confluence`, `no-ai-slot`, `ai-wait`,
  `timing-checks`, `ai-not-strong`, `no-contract`, the caps) plus the names
  picked. `updatePicksAccuracyFile` appends them to `gateLog` in
  `picks-accuracy.json` (a picked name is split into `opened` or `book-full`;
  a name the same rule keeps blocking is logged again only after
  `GATE_LOG_REPEAT_DAYS` (7), so samples don't overlap at the 5-day horizon,
  while every opened trade is logged) and follows each row's stock move in the
  trade direction 5, 10 and 20 completed trading sessions later (today's
  unfinished bar never counts). A row whose 20-day
  move is in, or that is older than `GATE_LOG_KEEP_DAYS` (60), is folded into
  `gateTotals` and dropped, and `gateStats` combines both for the Track
  Record's "What each open-pick rule turned away" table. These are stock moves,
  not option P&L, because most rules act before a contract exists. No AI calls
  and no extra fetches. **There is no
  weekly reset**: the record accumulates and open positions are never
  force-closed at a week boundary — every trade rides until one of the exit
  rules above fires (the old weekly reset, which force-closed the open book at
  its marks with status `reset`, was retired along with the time stop; legacy
  `reset`/`timed-out`/`pre-earnings` rows may still appear in the closed
  history until they age out). To restart the record after a strategy change,
  use `scripts/wipe-history.mjs` — or, creds-free, bump
  `PICKS_ACCURACY_RESET_EPOCH` in `build.mjs`: `readPicksAccuracyState` discards
  a stored record whose `resetEpoch` stamp doesn't match, so the first bake
  after the bump starts a fresh record (open book + closed history + stats;
  used 2026-07-07 when the BUY-NOW enrollment gate landed, and again 2026-07-10
  when that gate was replaced by enroll-all-actionable + the tightened
  actionable definition).

  **This specification bundle is a new decision-model epoch.** CapEx quality,
  standardized price/volume moves, IV points, the continuous
  Regime overlay, side-correct Scenario filter, and full GO invariants change
  enrollment semantics together. The implementation release must bump
  `PICKS_ACCURACY_RESET_EPOCH` once before its first production bake and stamp
  that epoch on picks, grades and enrolled records. Never blend pre-change open
  positions or closed expectancy with the new model's scorecard; preserve any
  old export only as explicitly labeled historical evidence.

  **The Track Record tab shows only this contract (option)
  scorecard** — the win/loss already resolves on the modeled option P&L, and the
  stock-move chips (stock expectancy, vs-SPY, stock peak/dip) were dropped; the
  generic stock win-rate chip remains only as a fallback for legacy pre-snapshot data.
- **Real-fill measurement (since 2026-10-21, `lib/track-record-fills.mjs`):** none of
  this changes the model mark or any exit rule. It adds the numbers a person trading
  the picks would see:
  - every new enrollment stores the entry **bid/ask** (per leg on spreads) and the
    chain's `quoteAsOf`;
  - each Top Picks run also writes a **real-fill P&L** (`realFillPnlPct`): pay the ask
    to open, take the bid to close (shorts the other way), from the chain the run
    already fetched. A leg with no usable quote falls back to the model less half
    its entry spread (`realFillBasis: "model"`). Trades enrolled before this have none;
  - each close carries an **`exitDetail`** (trigger level, booked mark, overshoot,
    and `atTriggerPct`: what a resting order at the trigger would have booked);
  - a close that rounds to **0.0% is "flat"**, not a win, so it stays out of the
    win rate;
  - a **SPY baseline** (`baseline` / `baselineStats`): each new pick opens a paired
    ~0.40-delta SPY option on the same side, closed by the same premium/theta/expiry
    rules or when the pick closes (`pair-closed`). It never feeds the record, the
    edge governor or the feed;
  - closed trades past the 120-day / 250-trade window move to a slim **`archive`**
    (cap 5,000) instead of being dropped; `allTimeStats` covers window + archive;
  - the Owner's own paper/real **trade log** (CSV) uploads to `/api/auth/picks-fills`
    (request-time key `picks-fills.json`, Owner session, same-origin POST) and the
    Scorecard's "Your fills vs the record" joins it to the record by trade ID.
- **Thesis tracking:** each pick ships a structured `thesisCard` (`buildThesisCard`).
  Its core is the **everything-aware AI thesis** (`thesisCard.ai`, from
  `generateAiTheses`), written as a data-woven **narrative arc** (the gold-thesis
  gold standard — it must *complement* the grade, not restate it, and weave the
  actual numbers into the prose): a 1–2-sentence **`summary`**, then the story —
  **`setup`** (the backdrop: what's been driving the name and where price/sentiment
  stand), **`catalyst`** (what is changing *now* that creates the edge today, cause
  → effect), **`confirmation`** (2–4 observable signals the thesis is already
  playing out), **`outlook`** (the forward expectation over the ~1–2-week horizon) —
  plus the **`drivers`** it judged load-bearing, an **`invalidation`** list (3–4
  specific, observable conditions), a **`strategyRationale`** that justifies the
  option structure from the IV environment (with singles by default it describes
  that rule, and the two reference theses' structure lines follow it; under
  `PICKS_SINGLES_DEFAULT=0`: elevated IV → sell premium / defined-risk; cheap IV →
  buy a debit; defined-risk into events), a **`macroRead`**
  + **`macroSupport`** verdict, and the AI's own **`confidence`**. The system prompt
  carries two **gold-standard reference theses** (`THESIS_GOLD_EXAMPLES` — a bearish
  oil-producer read and a bearish gold read) plus the *"what makes a good thesis"*
  framework (clear, cause→effect, specific, testable, actionable; complement the
  grade) so every grade is held to that bar — the oil example also models the
  IV→structure logic (debit when IV is reasonable; the gold example sells a credit
  spread because gold IV is rich). (A bumped
  `THESIS_PROMPT_VERSION` remains a manual shape version, while the exact
  model/system-prompt/schema hash automatically invalidates instruction changes;
  legacy `reasoning`-only payloads still render.) It is fed the
  WHOLE picture per name — since 2026-07-10 the **full evidence table**: every
  scored signal across the four pillars, each with its display value and marked
  FOR/AGAINST the trade ("!" = a heavy vote), the technical structure & levels
  (SMAs, nearest support/resistance, rvol, the daily streak), the **earnings track record** (recent prints' EPS surprise vs
  the next-session move + the upcoming print's straddle-implied move from
  `earningsHx`), the **pre-earnings drift** (2026-07-16: when the upcoming print
  is inside `PICKS_THESIS_DRIFT_DAYS` (25) the prompt adds how many recent prints
  the name ran higher vs lower into — the `pre15Pct`/`pre10Pct` run-up stamps,
  ±2% flat band, avg %, labeled a small-sample tendency — plus the live
  drift-so-far into this print), the fundamentals trajectory, headline-flagged capital events,
  company fundamentals, the AI news take + fundamental judgment + headlines +
  catalysts, the full cross-asset macro
  backdrop (rates / dollar / Fed / inflation / geopolitics) with the name's
  macro-kind sensitivity, the **forward macro calendar** (2026-07-16:
  `buildMacroCalendarAhead` — the scheduled FOMC decisions + major prints
  (CPI/PPI/NFP, family-deduped, already-printed rows dropped) inside the full
  ~2-week trade horizon (`PICKS_THESIS_CAL_DAYS`, 14) that the hard
  next-two-trading-session defer gate can't see; the nearest event also rides
  the cache signature so a print
  clearing re-grades), the **near-term OI positioning** (the scanner's
  `oiTrackerRow`, next two weekly expirations and the next monthly: call/put walls with OI, total C/P,
  gamma-squeeze score, scan stamp), the IV regime **and its momentum** (the
  Trending-IV row: 1d/5d/20d IV change, rising-session streak, trend
  tier/elevated flag), and the deterministic entry-timing
  read (§3) — and DECIDES which factors matter (so a
  consumer-discretionary name reads rates + inflation via consumer spending; a
  semi reads long yields + the dollar; an energy name reads crude), explicitly
  cross-examining whether the FOR votes tell one coherent story and whether the
  AGAINST votes break it. It is generated
  for the **top `PICKS_MAX_AI_THESES` (= `PICKS_COUNT`, 6) names that cleared the DATA GATE**
  — ranked by deterministic conviction (the bar + the cheap re-entry / avoid-timing
  screens): the AI factor is applied ONLY to the deterministic top 6 (owner
  directive) — there is deliberately no bench below the cut, so an AI reject/wait
  shrinks the roster honestly instead of backfilling from lower-conviction names;
  below-cut survivors ship deterministic-only. From there
  the AI is the **FINAL
  GRADER**: alongside the narrative it returns a final `grade`
  (`strong`/`moderate`/`weak`/`reject`) + a 0–100 `score` + a `gradeReason`, **and
  the final ENTRY CALL** — `entryVerdict` (`buy-now`/`wait`) + `entryReason`, the
  is-now-the-time judgment that resolves §9a's entry gate (bounded by the hard
  risk vetoes; deterministic fallback when absent). That
  grade is **authoritative for whether to ACT** — it sets the execution matrix
  (§9a) and a `reject` **vetoes** a name that cleared the data screen but whose
  thesis doesn't hold up; the roster ORDER stays deterministic (the `score` is
  the grader's displayed confidence, not a ranker). **The grader is web-search-grounded (2026-07-10, owner
  directive)**: each cache-miss name first gets ONE Google-Search-grounded research
  call (`fetchThesisWebResearch` — fresh news, dated catalysts, analyst actions,
  anything contradicting the direction, as dated bullet facts) whose digest rides
  the grader prompt as a `WEB RESEARCH` section, so the final grade + entry call
  weigh live news the baked Yahoo headlines miss. It is a **two-step** because the
  Gemini API rejects `googleSearch` + a forced `responseSchema` in one call; the
  research step uses `AI_THESIS_SEARCH_MODEL` (default
  `gemini-3.1-flash-lite`) for this compact grounded extraction and failing it
  degrades gracefully (the grader runs on baked data alone; since 2026-11-20 an
  answer with no Google Search queries or sources behind it is dropped the same
  way, so the grader never weighs an unsearched answer as live news),
  `AI_THESIS_SEARCH=0` disables it, and the grounding **sources** ride the thesis
  payload (`ai.webResearch.sources`) for audit. The grader runs on the capable
  tier (`AI_THESIS_MODEL`, default **full `gemini-3.6-flash`** with a real
  thinking budget — `AI_THESIS_THINK`, default 1024) since it grades ≤14
  names/build and its judgment is the product. The deterministic scaffolding
  remains the keyless/offline fallback: the
  **`marketRead`** (`buildMarketRead`) — which the AI read **replaces** when present
  and otherwise falls back to a **`MACRO_PROFILES`** sensitivity table that maps
  every name in the universe (`macroKindOf`) to one of ~30 fine-grained kinds, each
  with the cross-asset axes that genuinely drive it + a plain-English causal note:
  the tech complex splits into mega-cap / semiconductors / software / AI-infra /
  enterprise; financials into banks / brokers / payments / asset-managers; consumer
  into discretionary-goods / restaurants / media / services; healthcare into pharma
  / insurers / devices; plus space (risk-appetite + cost-of-capital), long bonds
  (pure duration), long-vol (inverse to risk), gold, homebuilders, energy, etc. —
  so no name shares a wrong macro read (only the broad-market index ETFs are
  `broad`) — plus the synthesised **`edge`** (`buildEdgeStatement`), the supporting
  `works` split into **`companyDrivers`** / **`confirmation`**, the structural
  `invalidators` (price stop / thesis break / grade-flip — no time stop; the AI's
  thesis-level invalidators lead when present), the **`strategy`** rationale (kept deterministic —
  it is IV-mechanics, not narrative), the **`thesisQuality`** (`{ score, tier,
  checklist }`, §9a) + matrix **`classification` / `group`**, a `conviction` label,
  **`hasSolidThesis`**, and the honest **`disclosure`**. The AI thesis degrades
  gracefully without `GEMINI_API_KEY` (the deterministic `marketRead` + card stand
  alone) and is cached per `symbol:side` in `pick-thesis-cache.json` only for
  exact duplicate/retry builds: v9 hashes the full base prompt, all current
  headlines, complete macro calendar, IV momentum, research query, both model
  configurations, system prompt, and schema. The default 20-minute lifetime is
  shorter than even the 09:30→10:00 scheduled gap, so every normal build runs
  current web research and a fresh full-Flash grade/entry decision
  (read-before-wipe / write-after, **not** written by the offline
  `regen-picks`). The browser renders a **scannable head** (the AI summary
  + classification badge + strategy chip *or* "no recommendation" note + conviction
  + the AI confidence + disclosure) and a collapsed **"Expand for full reasoning"**
  with the detailed thesis + the structured sections + the quality checklist. A
  compact snapshot is frozen on the enrolled `open`
  entry (contract-bearing picks only); every later build re-scores it against the
  **live grade** into `thesisStatus` (on-track / mixed / broken). A `broken`
  verdict is not just display — it fires the track record's `thesis-broken`
  exit (§8): with the time stop and pre-earnings exit retired, the thesis
  re-score is what bounds how long a trade can be held.

### 9a. Thesis quality + the execution matrix

The grade says *how strong the signal is*; the **thesis quality**
(`assessThesisQuality`, exported) says *whether there's a clear, multi-factor,
testable, strategy-coherent case behind it*. It sums an auditable **0..8 points**
rubric — a clear driver (0/1/2), technical/flow confirmation (0/1/2), multi-pillar
alignment (0/1/2), a non-fighting tape (−1/0/+1), and signal-specific invalidation
(0/1) — into a **tier**: `strong` (passes every hard gate **and** `score ≥
PICKS_THESIS_STRONG_SCORE`), `moderate` (a real but not airtight case, `score ≥
PICKS_THESIS_MOD_SCORE` + multi-pillar), or `weak` (thin / single-pillar). This
deterministic rubric is the **keyless/offline fallback**. When an AI thesis exists
(the normal keyed build), the **AI's final `grade` is authoritative** and
`applyAiThesisGrade` overlays it onto the assessment — its tier replaces the
deterministic thesis tier in the matrix below; its 0–100 `score` is displayed
confidence and never a rank input (a `reject` grade is handled upstream as a
veto and never reaches the matrix). The AI is the final should-we-act grader for
classification/veto/entry, while roster order stays deterministic. The **data
grade stays AI-free** (four pillars + the shared IV Cost band + the bounded
Regime overlay → direction and conviction), as does **structure** selection.

The grade tier (Strong `|total| ≥ 7` / Moderate `4–6`) **crosses** the thesis tier
in `classifyPick` to set `classification` + `group`:

| grade ＼ thesis | strong | moderate | weak |
|---|---|---|---|
| **Strong (≥7)** | `actionable` — **Actionable top pick**, full strategy | `moderate` — watch idea, strategy shown | `highGradeWeakThesis` — grade shown, **no strategy** |
| **Moderate (4–6)** | `moderate` — **Moderate conviction**, strategy shown | `moderate` — watch idea, strategy | `idea` — grade-only, **no strategy** |

`group = "actionable"` only for the top-left cell; everything else is `"watch"`.
The actionable cell additionally has to clear **three hard gates** (2026-07-10 —
the actionable group IS the enrolled track record now, so its membership is held
to the trades the engine truly stands behind):

1. **Direction confluence** — `pillarsAligned ≥ 2` (at least two of the four
   pillars have a signal voting the trade's side). Direction is what kills
   (lesson #1); a Strong grade whose in-direction evidence lives in ONE pillar
   is a single-story trade. The deterministic strong tier already enforces this
   via its alignment gate, but the AI final grade *replaces* the deterministic
   tier — this keeps confluence a data-side invariant whoever graded. Demoted
   names land in `rosterMeta.confluenceDemoted`.
2. **An AI final grade is required when the grader is live** — an actionable
   pick always carries its AI thesis + grade. A name the grader missed (API
   flake, beyond the `PICKS_MAX_AI_THESES` cut) demotes to watch
   (`rosterMeta.aiUngraded`) instead of shipping ungraded. Keyless/offline
   builds (and a total AI outage — an empty thesis map) keep the deterministic
   tier as the fallback grade, so the site never blanks.
3. **A confirmed buy-now entry with the full GO invariants** — "actionable"
   is the product's no-thinking-required promise: open the broker and buy the
   shown contract *now*. The deterministic timing result must already be Go:
   no event in the next two trading sessions or hard knife/exhaustion veto,
   positive directional confirmation, two independent evidence families,
   invalidation within 2 ATR, payoff ≥1.5:1, and full crowded/counter-regime
   reclaim proof. When the grader is live its **`entryVerdict` must also be
   `buy-now`**. AI may hold a deterministic Go back and may adjudicate a
   nonnegative ordinary soft Wait only after every listed invariant clears; it
   cannot promote a negative/incomplete/hard Wait or Avoid or waive an
   invariant. Without a verdict the deterministic Go
   stands as the keyless/offline fallback. Any final wait demotes the name to
   the watch group as classification **`waitEntry`**
   ("Wait for entry" badge, its trigger price — or the grader's reason — on
   the card, counted in `rosterMeta.entryDemoted`). The
   hourly bake re-evaluates, so the pick promotes itself to Actionable the
   build its entry confirms — the user never has to babysit a trigger. This
   deliberately means the actionable list can be **empty on many builds**
   (everything strong is stretched, event-blocked, or waiting on a reclaim) —
   that IS the signal: nothing is a buy right now, cash is the position.
   Combined with the §3 invariants, an actionable pick can never be a
   parabolic/blow-off chase or an unconfirmed soft momentum exception. A mildly
   extended name can ship only if the complete deterministic GO package still
   clears and the grader agrees. (History: a buy-now **enrollment** gate shipped
   2026-07-07 and was retired 2026-07-10 for starving the record; this gate is
   different — it moves wait-entry names to the visible watch queue instead of
   silently not scoring them, and it exists because the actionable list's job
   is "buy this now", not "here's a trade to think about". Expect a slower
   record accumulation as the honest cost.)

`buildTopPicks` partitions the roster into the two groups (capped at `PICKS_COUNT`
/ `PICKS_WATCH_COUNT`), and the Top Picks tab renders them as **Actionable top
picks** vs **Ideas · Watch**. A `weak`-thesis pick is shown (grade + thesis + the
honest disclosure) but carries no strategy and no contract — *cash is a position.*
- `diffGradesHistory` / `buildPicksChanges` / `buildPicksRoster` log whole-universe
  grade changes, the actionable-bar in/out churn, and the Top-10 roster snapshot.
- `appendGradesDaily` / `appendRegimeHistory` keep the IC substrate + risk-on/off
  calendar.

The **data grade is deterministic — no AI** (direction + conviction + the trade
structure). The AI enters **after** the data gate as the **final grader**: it writes
the thesis narrative AND assigns the final grade (`strong`/`moderate`/`weak`/`reject`
+ score) that sets classification, may hold an entry back, and vetoes a `reject`
(§9 / §9a). It never ranks the roster or relaxes a deterministic GO invariant.
It degrades gracefully without `GEMINI_API_KEY` — the deterministic rubric stands in
as the fallback grade, so the engine still grades, gates, and ships a full card.

---

## 10. The constants you'll reach for

Existing knobs live in `lib/top-picks-config.mjs` (the caps in
`lib/top-picks-caps.mjs`); `build.mjs` imports them. Rows without a code-style knob name are required controls whose
implementation must expose the stated value and audit fields:

| Knob | Default | Effect |
|---|---|---|
| `PICKS_MIN_CONVICTION` / `PICKS_TIER_STRONG` | 4 / 7 | actionable / strong grade bars |
| `PICKS_THESIS_STRONG_SCORE` / `_MOD_SCORE` | 5 / 3 | thesis-quality bars (strong / moderate tier) |
| `PICKS_EDGE_GATE_SOFT` / `_HARD` / `_MIN_N` | −8 / −15 / 12 | edge-governed bar: raise the actionable cut toward Strong when the realized option edge is this negative (after this many decided closes) |
| `PICKS_EDGE_GATE_STRONG_BAR` | 8 | open-pick score bar while the edge gate is engaged |
| `PICKS_COUNT` / `PICKS_WATCH_COUNT` | 6 / 6 | max Actionable / max Ideas·Watch roster size |
| `PICKS_MAX_AI_THESES` | = `PICKS_COUNT` (6) | only the top N data-gate survivors BY DETERMINISTIC CONVICTION get the AI thesis + final grade (the AI factor applies ONLY to the deterministic top 6); the rest ship deterministic-only watch cards. No bench below the cut: an AI reject/wait honestly shrinks the roster instead of backfilling |
| `PICKS_ENTRY_WAIT_SIZE_MULT` | 0.75 | size haircut on a contract-bearing pick whose entry signal is still a wait/dip trigger (`entry.now === false`). Since the 2026-07-10 entry gate an actionable pick is always entry-confirmed, so this only shapes the display sizing of watch ideas |
| `PICKS_TACTICAL_SIZE_MULT` | 0.50 | post-normalization max-size cap for the labeled risk-off tactical-put exception; released gross stays cash |
| `PICKS_ENTRY_EXTENDED_DIST` / `PICKS_TIMING_CHASE_RSI` | 4 / 72 | mild/soft extension evidence. A single reading creates a penalty/wait, not a hard veto, but AI cannot promote it: Actionable still requires every deterministic GO invariant |
| `ENTRY_VOLATILITY_POLICY` / `PICKS_ENTRY_CHASE_RSI_HARD` | prior-ATR bands / 80 | volatility-aware exhaustion confluence; legacy percentage bands apply only when prior ATR is unavailable |
| `PICKS_ENTRY_PULLBACK_ATR_MULT` | 1.5 | wait-pullback trigger = a ~1.5×ATR dip (clamped 2–5%), floored at the 20D when nearer — reachable, never the raw 20D far below spot |
| `PICKS_MAX_PER_SECTOR` | 3 | correlation cap |
| `PICKS_MAX_PER_FACTOR` | 5 | tech/AI-complex correlation cap (watch ideas) |
| `PICKS_MAX_NEW_PER_FACTOR_RUN` | 2 | new trades one run may open from one factor (actionable roster) |
| `PICKS_FACTOR_WEAK_SHARE` / `PICKS_FACTOR_WEAK_RET5` | 0.6 / −3 | factor-trend gate: suppress new calls in a rolling-over factor |
| `PICKS_OPT_TP_PCT` / `PICKS_OPT_STOP_PCT` | 0.25 / 0.50 | +25% take-profit / −50% stop (not env-tunable — code constants) |
| `PICKS_OPT_SCALE_OUT` | off | 1 = bank half + trail the runner at the TP instead of the flat take-profit |
| `PICKS_OPT_TRAIL_GIVEBACK_PCT` | 0.25 | runner trail: stop = max(breakeven, peak − 25pts) |
| `PICKS_UNDERLYING_STOP` | on | enforce the exit ladder's stock stop in the track record (`hit-stop-under`) |
| `PICKS_MAX_OPEN_POSITIONS` | 20 | hard cap on the concurrently-tracked open book (enrollment walks the roster in rank order; excess picks wait for a slot) |
| `PICKS_SPLIT_RATIOS` / `PICKS_SPLIT_TOL` | 1.5…20 / 0.04 | corporate-action guard: a mark-to-mark spot gap matching a standard split ratio (confirmed against the back-adjusted bars) rescales the frozen entry basis instead of marking a phantom ±100% (`detectSplitFactor`/`applySplitToEntry`; the entry records `corpActions`) |
| `PICKS_DROPPED_MIN_MISSES` | 3 | consecutive builds a ticker must be missing from the chains before an open position resolves `dropped` (a single Yahoo flake carries the last mark forward instead); a drop with no mark at all resolves `void` — excluded from win/loss stats |
| `PICKS_DELTA_MIN/MAX/IDEAL` | 0.30 / 0.50 / 0.55; single ideal 0.40 | independent single/spread delta targets |
| `PICKS_MIN_DTE` / `PICKS_MAX_DTE` | 30 / 90 | contract clock (ideal 45–75 — the 2026-07-10 hold-longer window) |
| `PICKS_STRATEGY_AUTO` | on | structure auto-select (off = always naked long) |
| `PICKS_SINGLES_DEFAULT` | on | single call or put by default; a debit spread only for earnings inside the hold, a contract over the cap, very rich IV an event keeps from a credit spread, unknown IV or adverse skew (0 = the earlier engine mix) |
| `PICKS_SINGLE_MAX_COST` | 5000 | dollars per contract (mid × 100) above which a single becomes a debit spread; a debit spread also uses a width at or under it when one exists; 0 turns the cap off |
| IV band cut-offs (`lib/iv-richness.mjs`) | cheap ≤20th; rich ≥80th; very rich ≥90th; earnings tag 14d | the site's one "expensive options" rule, over the name's OWN IV history, with `rich`/`very-rich` also requiring IV above 30-day realized vol. IV Cost points: −2 rich/very rich, +1 cheap, else 0. A rank whose `asOf` ≠ the universe snapshot is dropped, not reused |
| CapEx quality bounds / eligibility | −2 / +1; 5 quarters; ≤200d old | confirmed CapEx burden/efficiency sub-signal inside Fundamentals; thin/stale history, unavailable backlog, or true ROIC evidence stays explicitly unavailable and never becomes zero/false evidence |
| standardized move windows | 5 / 10 / 20 sessions | capped return z-scores are interpreted with volume z; unsigned raw volume contributes no points |
| non-event term-inversion cap | −0.5 | small penalty inside IV Cost only beyond a documented negative `IV90 − IV30` materiality threshold; event-driven inversion is context only and cannot be double-counted |
| credit-vertical gate | `very-rich` band | retired 2026-10-26: `PICKS_IV_CREDIT_Z_ELEVATED` / `PICKS_IV_CREDIT_PCTILE` (1.5σ / 60th) and `PICKS_IV_CREDIT_Z` / `PICKS_IV_RICH` (2σ / 80th). Credit now needs the shared `very-rich` band |
| `PICKS_SKEW_ADVERSE_RAW` | 0.05 | before the 25Δ-skew z-score matures, a five-vol-point intended-side raw premium blocks naked and routes to debit |
| (naked IV gate) | not `rich` | naked needs the shared band to read `cheap` or `normal` **and** a strong grade + strong thesis |
| 25Δ skew gate | adverse intended-side skew | routing-only safety gate: demote naked long to a debit vertical; never add/subtract points, choose the side, or route to credit |
| `PICKS_CREDIT_WIDTH_FRAC` / `_MIN` | 0.34 / 0.22 | credit-spread target / floor (credit ÷ width) |
| `PICKS_CREDIT_TP_PCT` / `_STOP_PCT` | 0.50 / 0.50 | credit-spread exits (% of the credit; stop = buy-back ≈1.5×) |
| `PICKS_GROSS_TARGET` | 0.80 | deployed gross (rest cash) |
| continuous Regime Bias cap | ±2 | side-aware tape overlay applied after pillars + IV; cannot cross zero, flip side, clear a below-bar name, or promote a tier |
| `PICKS_SCENARIO_HIGH_GROSS_MIN` / alignment nudge | 0.85 / +0.15 aligned | dominant-continuation Strong-only counter-regime gate plus a bounded conditional ranking preference; it cannot materially outrank conviction |
| hard event window | next 2 trading sessions | earnings or major macro inside the window forces Wait; calendar-day approximations and AI overrides are forbidden |
| `PICKS_ACCURACY_RESET_EPOCH` | bump once for this bundle | start a clean accuracy epoch before the first production bake and stamp the new epoch on picks, grades and enrollments |

---

## 11. Verifying a change

There is no live `data/` in a fresh checkout, so the engine is exercised by a
synthetic smoke test: `node scripts/picks-smoke.mjs` (asserts grades, timing
gates, contract selection, caps, re-entry suppression, the continuous Regime
overlay, exits, and every output shape the UI reads). The epoch implementation
must also cover CapEx availability/confirmation; capped 5/10/20-session return
z-scores with volume z and no unsigned-volume points; disclosed universe-IV
cohort statistics and thin-cohort neutrality; non-event term-inversion capping;
skew-only naked-to-debit routing; no below-bar, cross-tier, or side-flip regime
promotion; side-correct Scenario filtering; the next-two-trading-session hard
event Wait; full deterministic GO invariants under AI; and the accuracy-epoch
reset/stamps. To regenerate from a hydrated `data/`, first run
`node scripts/sync-data.mjs pull`, then `node scripts/regen-picks.mjs`.

> **Retune gates on *resolved* picks, not day-1 marks.** An open position is marked
> the session it's entered, so its visible P/L is `netDelta × one-session move ÷ a
> cheap debit` — pure leverage of intraday noise, and **symmetric across winners and
> losers** (the same mechanic that shows a −18% red row shows a +17% green one). Do
> **not** tune a scoring/timing/regime/structure constant to shrink a day's red rows:
> it is fitting noise, and the identical mechanic produced that day's green rows.
> Only **correctness** fixes (a wrong sign, a wrong unit) and pure instrumentation are
> safe to ship on a single session; everything tunable waits for ~20–30 **closed**
> picks. When you do A/B a change, diff two `regen-picks` runs on the **same** `data/`
> (stash the edit → run → restore → run), not the bake's `grades.json` (which carries
> AI-thesis overlays + newer data and will mask your change). `scripts/diagnose-pick-losses.mjs`
> decomposes resolved losses into direction vs theta/vol for exactly this purpose —
> note the attribution is **hold-time aware**: a flat-stock loss closed inside
> `MIN_THETA_DAYS` (2 calendar days — roster churn; legacy weekly-reset /
> pre-earnings rows) is bucketed as a **forced early close**, not theta, and excluded from the
> direction-vs-theta verdict (the site's Track Record Summary mirrors this via
> `ACC_MIN_THETA_DAYS` in `app-js.mjs`). The engine's actual theta-stop exit only
> fires after `PICKS_THETA_STOP_MIN_HOLD` (4) days held at a ≥2.5%/day bleed.

---

## 12. Pointers

- Engine: the `// TOP PICKS ENGINE` block in `scripts/build.mjs`; settings in `lib/top-picks-config.mjs`, caps in `lib/top-picks-caps.mjs`.
- Offline rebuild: `scripts/regen-picks.mjs`. Smoke test: `scripts/picks-smoke.mjs`.
- Browser render: `loadPicks`/`renderPicks` + the grade-search + Track-record
  views in `scripts/render/app-js.mjs` (read `picks.json` / `grades.json` /
  `picks-accuracy.json` / `picks-roster.json` / `picks-changes.json`).

## Webull paper execution controls (October 22, 2026)

The broker lifecycle and its deployment requirements are documented in
[webull-paper-controls.md](webull-paper-controls.md). The non-credit profit
target is now +25%, with the -50% premium stop unchanged. Existing unversioned
open trades adopt this policy when next evaluated; closed historical results
are retained. Each newly evaluated open trade and new enrollment stores its
`exitPolicy` version and thresholds; credit targets remain +50%/-50% of credit.

## Entry policy update, October 23, 2026

The strategy earnings window is 14 calendar days; the two-session hard calendar Wait is unchanged. Single options allow absolute delta 0.30–0.50, prefer 0.40, and have a 15% OTM ceiling. Spread delta targets and the 30–90-day expiration window are unchanged.

Before Buy, the selected contract must pass the option-entry feasibility check at the shared underlying target after 14 calendar days. Flat-IV target return must support the existing managed profit exit after current quote-crossing costs. IV stresses are 20% lower and higher and have no probabilities. Fees default to unestimated. Failures remain watch ideas with their audit, never AI-promoted buys. New enrollments freeze the policy version and audit; no historical reset occurs. See [policy design and limits](risk-analysis-policy.md).

### Permitted contract comparison and volatility policy, October 23

Before returning Wait for option economics, search qualifying single options across already-fetched 30–90 DTE expirations and up to four spread anchors × four wings per anchor per expiration. Try the original strategy first; only its already-permitted debit fallback is available. Stop at the first feasible candidate in quality order, keeping the preferred contract when it clears. This is a bounded feasible-contract search, not a claim of a globally optimal structure. The full comparison summary is frozen with entry economics. Timing version 4 adds prior-window ATR knife and exhaustion bands, with no account-sizing or fresh-reclaim change.

## Buyout-target veto and shadow signals, October 26, 2026

**Buyout-target veto.** `scoreAllTickers` attaches `pendingBuyout` (from the
already-baked `pending-buyouts.json`, `lib/pending-buyout-guard.mjs`) to each
scored name. A confirmed pending deal on a covered name keeps it off the
open-pick path on either side, because a signed deal pins the stock to its
terms and a 1–2 week option on it is a bet on the deal breaking. Rumored
targets never block; they are listed in `rosterMeta.buyoutWatch`. A deal whose
quoted target price is more than 15% from our spot is treated as a different
listing and does not block. Drops appear in `rosterMeta.buyoutGated` and in the
gate trace as `pending-buyout`. No grade points change.

**Shared structural vetoes.** `structuralVeto(r, side)` holds the
collateral-stress veto (calls only) and the buyout veto. `buildTopPicks` and the
AI grader's pre-screen (`aiGraderCandidates`) both use it, so a vetoed name no
longer takes one of the `PICKS_MAX_AI_THESES` grader slots and then gets
dropped.

**Shadow signals.** Once per ET day the bake stores candidate inputs next to the
grade totals in `grades-daily.json` (`shadow`, `lib/shadow-signals.mjs`): own
21-day return, leave-one-out industry 21-day return, IV minus 20-day realized
vol, distance to the front-expiry call and put OI walls, the latest print's
guidance within 45 days, and qualified peer earnings in the next 14 days. They
are never scored. `scripts/diagnose-grade-ic.mjs` reports each one's IC at
5/10/14 days, its IC after the grade, a t-stat on non-overlapping days, and a
pooled read for the sparse ones. A signal is a candidate for the grade only
after it shows the right sign at 5 and 10 days, stays positive after the
grade, and reaches t ≈ 2 on non-overlapping days (since December 23, 2026
the one pass rule applies instead: t 3 over 126 trading days, judged once, see
"One pass rule"). Only the newest 160 rows
keep their shadow block. `regen-picks` keeps the day's block when it rewrites
the totals.

## Event plays, November 6, 2026

Owner directive: the engine should trade events and earnings, not sit them
out. The rules live in `lib/event-play.mjs`; `computeEntryTiming` applies them
only under `topPicksPolicy` (the shared grade keeps the old waits), and
`PICKS_EVENT_AWARE=0` turns the whole thing off. The entry-timing version is
5, with a dated Track Record divider.

**Macro events (FOMC, CPI, PPI, jobs inside two sessions).** The hard wait
becomes a trade-through when the tape agrees with the side: calls in a
risk-on or neutral tape, puts in a risk-off or severe tape, and never when
the broad regime fights the trade. Otherwise the wait stands.

**Earnings (the stock's own print inside seven sessions).** Three votes on the
trade's side: the stock's reaction record (+1 at 60%+ of prints moving the
trade's way, −1 at 40% or less; the 10-year count when it has 8+ prints), this
season's reactions from `buildTopPicksMarketContext` (+1/−1 on the same 60/40
split, needs 8+ prints), and the run-in (`earningsHx.next.pre10Pct`: −1 when the
stock already ran 6%+ the trade's way; a put gets +1 for a 6%+ run-up into a
season that sells prints). Trade through when the votes total +1 or more and
the stock's own record is not against the trade. Fewer than 4 priced prints
waits.

**Post-shock lane.** When `shockLaneState` sees a risk-off or severe tape, the
SPY/QQQ axis at −2 and both indexes below their 20-day average, equity puts
are tagged `shock` and `classifyPick` opens them at the regular trade bar
(normally 4) with a strong or moderate thesis, instead of the Strong bar.
Confluence, the AI grade and a confirmed entry still bind.

**Structure, caps and tag.** `selectStrategy` already forces a debit spread
inside an event window. `buildTopPicks` caps event plays at 2 open picks per
macro event, 4 event opens in 7 days and 2 open post-shock puts
(`rosterMeta.eventCapped`, gate `event-cap`). The play is frozen on the record
as `eventPlay` (kind, label, date, session, key, release time, reason).
`rosterMeta.eventPlays` and `eventWaits` list what traded and what waited.

**Exits.** After every price exit, `eventPlayExit` runs one post-event review
once the event has resolved (macro: release time + 15 minutes; AM print: 10:00
ET that day; PM print: the next ET date). If the live grade on the trade's
side is below 4 the trade closes as `event-review`; otherwise the review is
stamped on `eventPlay.reviewed` and the trade is held under the normal rules.
Post-shock puts close as `shock-time` after 10 trading sessions, because the
historical follow-through after a broad drop fades within about 20 sessions.

**AI grader.** The prompt carries an `EVENT PLAY` line (or `EVENT CHECK` when the
engine kept a wait) and tells the grader an upcoming event is not by itself a
reason to wait on an event play.

Tests: `npm run test:event-play` (rules, caps, roster wiring, enrollment, both
exits) and the event checks in `scripts/picks-smoke.mjs`.

**Bottom tracker guard (added the same day).** `shockLaneState(macroRegime,
indexes, bottom)` keeps the post-shock lane shut while the Bottom tracker
(`macroBackdrop.bottomTracker`, the verdict the bake just wrote; `regen-picks`
reads `bottom-tracker.json`) reads `potential`, `emerging` or `confirmed`
(`SHOCK_LANE_BOTTOM_STAGES`). New puts that late in a selloff chase a turn.
`rosterMeta.shockLane` then carries `{ active: false, bottomHeld, reason }`.

## Earnings surprise unit fix, December 22, 2026

Yahoo's `earningsHistory` sends the surprise as a fraction (0.0509 is a 5.09%
beat). From September 7 the build kept it as if it were already percentage
points, so a 5.09% beat was stored as 0.05 and a 94% beat as 0.94. While that
lasted:

- The **earnings surprise** vote (±1 past 10%, ±2 past 25%) and the ±0.5 vote
  for beats getting larger or smaller were 0 for every stock.
- The per-stock AI news read, the stock page and Compare showed surprises such
  as "+0.1%".
- Grade v2's `revisions` input and the measured record of this vote (Evidence
  board, self-improving loop) read a flat line, so their numbers for it before
  December 22 say nothing about the vote.

`yahooEpsRow` in `build.mjs` now reads the row in the right unit. A quarter with
no surprise stays unknown (`asPctPoints` used to turn a missing value into 0),
and `repairEpsSurprise` rebuilds the false zeros in `earnings-history.json` from
actual against estimate, or blanks them when one is missing. The engines and the
Earnings results page read that store, whose sources (Nasdaq and Yahoo's
earnings dates) always sent points, so only its false zeros change there.

**What it does to picks:** a stock whose last report beat by more than 10% gains
1 to 2 points of grade, a miss loses as much, inside the ±5 fundamentals limit.
`GRADE_MODEL_VERSION` moves to `2026-12-eps-surprise` with a dated Track Record
divider; the record is not reset. No new AI call. Test: `picks-smoke.mjs`.

## Stocktwits left the grade, January 6, 2027

The Narrative pillar gave a stock +1 when the newest 30 Stocktwits posts were
35 points or more bullish (bullish minus bearish share), and -1 when they were
35 points or more bearish. The owner dropped that point (approved December 23, 2026). The posts are still
read on every build and shown on the stock page, in Crowd & positioning and on
the grade card, where the row reads "shown but not scored".

Why: the point mostly followed the price. In the build logs from September 25 to
December 23 (one reading per stock and session, the last before the close, 60
sessions, 4,135 stock readings with 5 or more posts) it was +1 in 21% of the
readings and -1 in 0.6%, so it was close to a one-way bonus. Stocks that got the
+1 had beaten the average covered stock by 1.5 points over the five sessions
before, and did not beat it over the next 1, 2, 5 or 10 sessions (0.0, -0.1,
-0.6 and -0.8 points, none clear of chance). Sixty sessions is a short sample.

- `PICKS_STOCKTWITS_VOTE=1` (Owner Settings, Top Picks, Engine) scores it again.
- `GRADE_MODEL_VERSION` moves to `2027-01-no-stocktwits` with a dated Track
  Record divider; the record is not reset.
- An open trade that listed the Stocktwits point among its entry reasons is
  re-scored on its other reasons (`thesisDriverKeys` skips a row marked
  `scored: false`; the saved picks page does the same), so no trade closes
  because the Stocktwits reason went quiet. A trade can still close if the
  one-point move takes its grade past an exit bar: the side flip (a call at -4
  or lower, a put at +4 or higher) or the event-play review (under 4 on its own
  side).
- The LEAPS score reads the Narrative pillar, so a name's LEAPS score moves by
  the same point.
- No AI call is added. The AI grader no longer sees a Stocktwits line, because
  its evidence table lists only the rows that score. A grade that moves can ask
  for one fresh grader read, but saved reads last five hours and the change goes
  live after the last grader run of a day, so nothing is graded twice.

Test: `picks-smoke.mjs`.

## Price pillar fixes and the entry snapshot, November 6, 2026

From the inputs audit (replay of 135 stocks, Sep 2025 to May 2026, 10-day
returns against the group). `GRADE_MODEL_VERSION = "2026-11-price-pillar"`, a
dated Track Record divider; the record is not reset.

**Support/resistance break.** `computeTechnicals` now also stores `srPrior`,
the 20/50/100-day support and resistance computed **without the latest bar**.
`srBreak` compares the close with those levels (+2 above the prior 20-day high,
+1 above the prior 100-day high only, mirrored for breakdowns). The old vote
used a range that included the same day, so the close could never be outside
it and the vote never fired. `priorSupportResistance(data)` falls back to the
stored `priceSeries` highs and lows for older payloads. The display `sr`
levels are unchanged.

**Streak read with the trend.** One rule in `lib/streaks.mjs`
(`streakTrendRead`, `STREAK_TREND_READS`), used by the grade, the
`streaks.json` rows (`trendRead`, `endedRead`) and the Streaks page:

| Run (3+ days) | Trend (most of the 20/50/100-day averages) | Vote | Replay, next 10 sessions |
|---|---|---|---|
| Up | above, volume not falling | +1 | +0.94% |
| Up | above, volume falling | 0 | −0.31% |
| Up | below (bounce) | −1 | −1.6%, 34% beat the group |
| Down | below (slide) | −1 | −1.24% |
| Down | above (dip in an uptrend) | 0 | +0.79% |
| Any | mixed | 0 | — |

The grade uses the `smaStack` vote as the trend; the Streaks page uses the
moving-average context (`streakTrendFromMa`). Runs shorter than 3 days get no
vote. Ended runs usually kept their old direction (5+ day red runs that ended
lagged by 1.07%), so the page no longer calls them a reversal queue.

**Dropped votes.** MACD added nothing on top of RSI and the moving-average
trend, and the 52-week vote pointed the wrong way (names near the high kept
leading). `RETIRED_SIGNAL_KEYS` lists both. The per-mark thesis check ignores
them, so an open trade whose only entry drivers were MACD or 52-week does not
close as `thesis-broken` when those votes disappear. `buildPickForecast` reads
`rsiMomentum`, `smaStack`, `srBreak`, `guidance`, `analystRevisions` and
`sectorNarrative`.

**Entry snapshot instead of a shadow log.** `updatePicksAccuracyFile` freezes
`entrySnapshot` (`lib/trade-snapshot.mjs`, `buildEntrySnapshot`, under 1 KB)
on every new record trade: `pillars` (f/t/m/n/iv/rg/tm), every available
signal's vote by key (zeros kept), `ctx` (RSI, MACD histogram, distance from
the 20/50/200-day averages, rvol, the prior 20-day high and low, the streak and
its read), `retired` (what the MACD and 52-week votes would have said),
`heavy` (the latest move's z-score and volume z-score), `ped` (the latest
print's date, session, move and the drift since) and the day's `shadow` row
from `grades-daily.json`. `compactClosedForArchive` keeps it, so archived
trades carry it too. The Webull mirror ignores it.

**Grader context.** `graderContextBuilder(opts)` adds two prompt lines from
payloads the bake already holds (no new calls), both part of the thesis cache
signature: `PEER EARNINGS IN THE HOLD` (validated ripple pairs from the Earnings
ripple matrix whose driver reports within `GRADER_PEER_EVENT_DAYS` = 14 days,
with the typical move on this stock) and `SITE EARNINGS FORECAST` (the Earnings
Forecast desk's revenue/EPS point forecast when the stock reports inside the
hold). The streak line in `TECHNICAL STRUCTURE` now names the trend read, and
the support/resistance line names the prior 20-day levels.

Tests: `npm run test:price-pillar`, `node scripts/event-play-smoke.mjs` (the
Bottom tracker guard), `node scripts/streaks-browser.mjs` (the page).

## Run archive, November 7, 2026

Every Top Picks decision run (11:00 and 15:30 ET) now saves what the engine saw
for the whole universe, not just for the trades it opened. The record is
measurement only: it is built after the roster and never feeds it.

**File.** One Owner-only file per ET trading day, `picks-run-YYYY-MM-DD.json`
(`lib/picks-run-archive.mjs`), shaped `{ v, date, runs: [record, ...] }`. The
15:30 run appends to the 11:00 one; a re-run with the same `builtAtIso`
replaces its earlier copy, and at most `PICKS_RUN_MAX_PER_DAY` (8) runs are
kept. Each record holds:

- `rows`: one per scored name. `tot` (total), `side`, `spot`, `out` (what the
  run did: `pick:<group>`, `gate:<first rule that turned it away>`, `open`
  for a name already on the book, `below-bar`, or null when the walk never
  reached it), the `buildEntrySnapshot` fields (`pillars`, `signals`, `ctx`,
  `retired`, `heavy`, `ped`), `tm` (entry timing state, score, defer kind, hard
  veto/wait, invalidation, event play), `iv` (ATM IV, percentile, z, 30-day
  realized vol), `ne` (next earnings), `ai` (the final grader's grade, score,
  buy-now/wait verdict, confidence, macro support and clipped reasons, only
  for names it graded) and `c` (the single option `pickContractForPick` would
  buy on that side: strike, expiry, DTE, bid, ask, mid, IV, delta, OI, spread,
  earnings-in-window).
- `picks`: each shipped pick with its group, classification, final grade,
  strategy and reason, the real contract with every leg's bid and ask, the
  entry signal and sizing.
- Run context: `versions` (grade, entry policy, entry timing, model epoch,
  caps, event play, exit policy, market policy, strategy-auto, the option
  structure rule and the per-contract cap), `bars`
  (trade/strong/actionable cuts), `regime` (state, stress, axis votes), `ai`
  (active / skipped / graded count), `open` (the book at run time) and
  `lists` (every rosterMeta list of symbols, such as `sectorCapped`).

About 1 KB a name, so about 100 KB a run and 200 KB a day.

**Storage.** `isPicksRunArchiveKey` (`lib/data-ownership.mjs`) marks the keys
bake-owned and not dynamic, so push never delete-stales an older day.
`lib/premium-keys.mjs` makes them Owner-only with no flag to flip.
`lib/data-hydration.mjs` lets the bake download only today's file; scanners
never download it, and `pull --include-archives` gets every day for research.
`main()` reads today's file before `writeChainFiles` wipes `data/`, then
`persistPicksRun` writes it after `picks.json`. The freshness verifier accepts
only today's file and only when this run rewrote it. Being flat (not nested),
a signed-in Owner can open `/data/picks-run-<date>.json`.

**Off switch.** `PICKS_RUN_ARCHIVE=0` stops the writer; the files already in
the store stay. A failed record or write logs `[picks-run]` and never fails the
bake. An unreadable day file starts the day over.

**Why.** The year-to-date backtest could rebuild only the price half of the
grade. News, fundamentals, flow, the AI verdict and real option quotes are
gone once a run ends. With this archive a rule change (structure, exits, bars,
gates) can be replayed on the inputs and quotes the engine really had.

Tests: `node scripts/picks-run-archive-smoke.mjs` (keys, privacy, hydration,
merge, file round trip, a real roster through the real engine, bake wiring)
and `node scripts/data-hydration-smoke.mjs` (the pull boundary).

**Walk-forward replay (November 8, 2026).** `lib/walk-forward.mjs` joins the
archive's pillar scores with `picks-outcomes.json` (what each name did 1, 5,
10 and 20 sessions after the run) and walks forward in time: refit pillar
weights on 20 run days, score the next 5 with them, compare the out-of-sample
Spearman IC against the fixed total's IC on the same days, slide. The
in-sample IC sits next to the out-of-sample one so overfitting is visible.
`node scripts/walk-forward.mjs --horizon=r10 --train=20 --test=5` prints the
table from a hydrated `data/` (pull with `--include-archives`). It is a read,
never a rule: no weight, grade or pick changes because of it. Test:
`npm run test:walk-forward`.

## Single options by default, November 7, 2026

The Jan 2 to Nov 6 backtest found debit spreads trailing single options by 5
to 8 points a trade after costs in every window (about 12 points round trip
for a spread against 3.5 for a single; before costs the two were about even).
The owner approved buying singles by default (plan "Top Picks changes from the
backtest", Change 1, with a $5,000 per-contract cap).

With `PICKS_SINGLES_DEFAULT` on (the default), `selectStrategy` checks, top
down:

| # | Condition | Structure |
|---|---|---|
| 0 | Thesis tier `weak` (not a tactical put) | none (unchanged) |
| 1 | IV **very rich** and no event or earnings close | credit vertical (unchanged) |
| 2 | Earnings within `PICKS_STRATEGY_EARNINGS_DAYS` (14 days, the planned hold) | debit vertical |
| 3 | IV very rich but an event keeps it from a credit spread | debit vertical |
| 4 | IV history unknown or stale | debit vertical (unchanged) |
| 5 | Adverse 25-delta skew on the intended side | debit vertical (unchanged) |
| 6 | Everything else, including a macro event, Rich IV and a moderate grade or thesis | **single option** |

Then `buildPickContract` applies the cost cap: when one contract of the single
the engine would buy costs more than `PICKS_SINGLE_MAX_COST` dollars (mid × 100,
`singleContractCost`), the pick becomes a debit spread and `strategy.costCap`
records `{cost, cap, spreadCost}`; `rosterMeta.costCapped` lists those names.
Every debit spread follows the same cap: the engine uses a width whose net debit
is at or under it when one exists (on the November 6 chains this kept ASML, MU
and SNDK spreads under $5,000 instead of $5,200 to $11,000). When none is, the
usual spread stands, `strategy.costCap` adds `overCap: true` and the reason says
the spread is over the cap. The economics
search never ships a single over the cap. A single that cannot be built (or
fails the option-price check) may still fall back to a debit spread as before.

Macro events no longer force a spread: the event plays (§ "Event plays") decide
whether to trade through one, and an earnings trade still uses a debit spread
through row 2. `rosterMeta.structurePolicy` names the rule in force, and every
new record trade carries `structurePolicyVersion: "2026-11-singles-default"`,
so the Track Record draws a dated divider (no reset) and its Scorecard shows a
"Singles vs spreads" table (decided trades, win rate with its range, model
P&L, real fill, real minus model). Exits are unchanged: +25% take profit and
-50% stop on singles and debit spreads.

The AI final grader's prompt describes the same rule for its
`strategyRationale`, so the card's AI line and the deterministic reason agree.

**Judging it.** After about 40 closed trades under the new rule: it stays if
singles beat the earlier spreads per trade and real fills land within a few
points of the model's 3.5-point cost. Otherwise set `PICKS_SINGLES_DEFAULT=0`.

Tests: `npm run test:picks` runs `scripts/picks-smoke.mjs` twice, as shipped
and with `PICKS_SINGLES_DEFAULT=0`.

## Market mode, November 7, 2026

An Owner switch on the Top Picks page (`#picks-mode`) that holds back new
trades by side. The owner asked for it after the market-lane tests: puts opened
in sell-offs lost about 15% a trade in both backtest halves (the grade turns
bearish only after a stock has already dropped, then the bounce stops the put),
and the six live risk-on losses came from two runs that bought calls after a
one-day jump. No automatic per-market rule held up in both halves, so this is a
manual control, not a new rule.

| Mode | New calls | New puts |
|---|---|---|
| `auto` (default) | normal rules | normal rules |
| `no-puts` | normal rules | held back |
| `no-calls` | held back | normal rules |
| `pause` | held back | held back |

Rules live in `lib/top-picks-mode.mjs` (ES5 factory, embedded in `app.js` as
`PICKS_MODE`). The record is `top-picks-mode.json`
(`{ version, mode, updatedAt, by, history }`, last 20 changes): Owner-only in
`lib/premium-keys.mjs`, request-time-owned in `lib/data-ownership.mjs`, written
only by `POST /api/auth/top-picks-mode` (Owner session, same-origin, store
lease) and read by `GET` on the same route. A missing, unreadable or unknown
record reads as Auto.

How the engine applies it:

- `main()` reads the hydrated copy before `writeChainFiles` wipes `data/`
  (`readTopPicksMarketMode`) and passes it to `writeTopPicksFile`, which gives
  it only to the Top Picks decision pass (the legacy research pass keeps the
  plain rules). `regen-picks.mjs` reads it the same way.
- `openPickPrecheck` returns `market-mode` for a held side, so those names never
  take one of the six AI grader slots, and in Pause no slot is ready (the grader
  skips new calls under `PICKS_AI_SKIP_WHEN_NONE_READY`).
- In `buildTopPicks` the mode is the last check before `classifyPick`, after
  the AI verdict and the event caps: a held side gets `entry.signal`
  `wait-mode` and drops to the watch list, traced as gate `market-mode`.
  `rosterMeta.marketMode` names the mode the run used and
  `rosterMeta.marketModeHeld` lists the names it held back.
- `updatePicksAccuracyFile` never enrolls a held side (a second guard) and
  stamps `marketMode` on each new trade; the run archive records it under
  `versions.marketMode`.

Open trades, their exits, the grade, the research pages, the Webull mirror's
exit handling and the live market review are unchanged. A change saved while a
run is in progress applies from the next run.

## Market-side lanes, November 20, 2026

The owner asked why so few trades opened. Over November 9 to 19 three rules
held almost everything back: the market read was severe risk-off on 13 of 15
runs, so the market-adjusted call scores topped out at 4 to 6.5 under a bar of
8 (the losing-streak bar); the AI grader was skipped on 13 of 17 runs because
nothing cleared that bar (`PICKS_AI_SKIP_WHEN_NONE_READY`); and the strong puts
that did clear were mostly stopped by the macro-conflict block. An offline
backtest (June 24 to November 19, the daily grade totals for the 79 names still
covered, a daily-bar option model checked against the record: 27 of 28 trades
the same sign, about 10 points more pessimistic) found that every bar from 4 to
8 lands within about 2 points of "every name on that side", so the bar is not
what makes quality. A bar of 5 with the market and 8 against it gave about 30%
more trades at the same quality, and the held-back macro-conflict puts won 6 of
6. Survivorship: names that left coverage have no saved prices, so they are not
in the test.

`PICKS_MARKET_SIDE` (on; `lib/top-picks-config.mjs`, Owner Settings) applies
three rules:

| Rule | Before | Now |
|---|---|---|
| Open bar | 7 for both sides (8 on a losing streak) | 5 on the market's side with a strong or moderate thesis, 8 against it (`PICKS_MARKET_SIDE_BAR`, `PICKS_MARKET_AGAINST_BAR`) |
| AI grader | skipped when no name could open | runs whenever a market-side name is in its six slots; market-side names take the slots first inside each group |
| Macro-conflict block | both sides | only trades against the market |

The market's side: calls in risk-on, puts in risk-off or severe risk-off, none
when neutral (`marketSideOfState`). Gold, bond and volatility funds have no
market side and keep the earlier rules. Every other gate still binds: two
pillars must agree, the AI grade and a confirmed buy-now entry are required
when the grader is live, the entry timing, option economics, caps, event caps,
market mode and Owner controls. A market-side lane overrides the losing-streak
bar on its side only; the other side needs 8 either way. Sizing still scales
with the score, so a 5 is sized smaller than a 7.

Code: `marketLaneFor`, `marketLaneBar`, `marketLaneCandidateBar` and
`structuralVeto(r, side, marketState)` in `build.mjs`; the lane reaches
`openPickPrecheck`, `prioritizeAiSlots`, `aiGraderCandidates`,
`generateAiTheses` and `classifyPick` (`gates.marketLane`, demotion
`market-against`, gate label `market-against`). Each pick carries `marketLane`
and its own `actionableBar`, which the request-time market review
(`revalidate` in `lib/top-picks-market.mjs`) uses instead of the roster bar.
`rosterMeta.marketSide` names the side and both bars, and
`rosterMeta.marketLaneOpened` lists the picks that opened under the lower bar.
New record trades carry `marketSideVersion` (`2026-11-20-market-side`) and
`marketLane`, and the Track Record draws a dated divider (`ACC_RULE_DIMS` key
`marketside`). Off (`PICKS_MARKET_SIDE=0`) restores the earlier rules and stops
the stamp. Tests: `node scripts/picks-smoke.mjs` ("market-side lanes").

The research copy of the roster (`sharedResearch` in `picks.json`: the Volume
page's pinned list, the Unified Signal Engine and the MCP) keeps the earlier
rules. Its own grader pass and roster run with `marketLanes: false`
(`laneStateOf` in `build.mjs`; `regen-picks.mjs` too), so it skips the grader
when nothing could open under those rules. As first merged it took the lanes
too and graded the same names a second time on every run, about $0.15 a run
(fixed 2026-11-20).

## Call relief on a rates-only risk-off, December 2, 2026

The owner asked why the Webull book held no calls while the market rose for a
week (Nov 24 to Dec 1). The market tape read risk-off or severe risk-off at
every run from November 10 to December 1. On December 1 the index vote was
+1 and VIX, credit and breadth were not risk-off, but long yields, the 2-year,
crude and the standing "hikes priced" Fed vote (-1 every day since November 9)
kept the tape risk-off. A call was therefore against the market: it needed 8
(`PICKS_MARKET_AGAINST_BAR`) and its score was multiplied by about 0.7 (DIS
11.0 became 7.7), so Top Picks opened no call after November 9. Owner: stop
raising the call bar when only rates and oil keep the market risk-off; "it
should be risk off for a time but not forever or else we would never get
trades."

`PICKS_CALL_RELIEF` (on; Owner Settings, Top Picks; `lib/top-picks-call-relief.mjs`)
judges a stock call on a neutral market when all three hold:

| Condition | Read |
|---|---|
| The tape reads risk-off or severe risk-off | `macroRegime.state` |
| Stocks are not selling off | the indexes vote is present and 0 or more, and none of VIX, credit or breadth votes risk-off (`STOCK_AXES`) |
| The risk-off has lasted | at least 5 weekday sessions in a row, today included (`PICKS_CALL_RELIEF_SESSIONS`, 1 to 30); a too-little-data day neither counts nor breaks the run, a weekend build row is not a session (`regime-history.json`) |

Under the relief the call has no market lane, so it opens from the base bar
(7, or the losing-streak bar), and it is scored on the neutral anchor (1.0)
instead of the risk-off one; the session confirmation still applies. Puts keep
the risk-off rules (bar 5, the risk-off multiplier). Gold, bond and volatility
funds are untouched. The macro-conflict veto still stops a rate-sensitive call,
since a call with no lane is not "with" the market. The AI grader is told why
(the reason is added to the market policy line of its message), and the
adjustment keeps the real market state.

Why 5 sessions: replaying the tape from October 7 to December 1 2026, the
relief fires only on December 1. A rates shock with flat stocks on November
10 to 13 came just before the November 16 to 20 drop; with a 3-session wait
the relief would have fired on November 12 and 13, with 5 it stays shut. One
replayed day is not a test of the rule's value, so the Track Record splits it
out: every new record trade carries `callReliefVersion`
(`2026-12-02-call-relief`) while the switch is on (dated divider, `ACC_RULE_DIMS`
key `callrelief`), and a call opened under it carries `callRelief: true`.

Code: `callRelief` runs in `buildTopPicksMarketContext` (the read sits on
`marketAssessment.callRelief`), `prepareTopPicksScoring` marks the row
(`r.callRelief`) and scores it with `reliefAssessment`, `marketLaneFor` returns
no lane for a relieved call, `rosterMeta.callRelief` holds the read and
`rosterMeta.marketSide.callBar` the bar calls opened from (the Top Picks page
note names it). AI cost: no new call site; the grader still reads at most 6
names a run, so a relief day can swap call names into those slots (re-graded
once) or run the grader on a day it would have skipped, worst case about
$0.72 a day (6 names x 2 runs x about $0.06). Off (`PICKS_CALL_RELIEF=0`)
restores the earlier rule and stops the stamp. Test:
`node scripts/top-picks-call-relief-smoke.mjs`.

## Owner controls, November 19, 2026

Beside market mode, the Owner has quick controls that reach Top Picks, the
strategy engines and the Webull paper mirror at once (full spec:
[`owner-controls.md`](owner-controls.md); rules in `lib/owner-controls.mjs`,
record `owner-controls.json`, request-time-owned and read before the wipe like
`top-picks-mode.json`). What they do to Top Picks:

- **Stop new trades** and **Avoid**: `openPickPrecheck` returns
  `owner-control`, so the name takes no AI grader slot; in `buildTopPicks` a
  held name gets `entry.signal` `wait-owner` and drops to the watch list
  (gate `owner-control`, `rosterMeta.ownerControlHeld`);
  `updatePicksAccuracyFile` never enrolls one (a second guard).
- **Avoid with "close its open trades"**: an open trade opened before the
  avoid closes at the next run as `owner-avoid` (counted on the record, read
  "closed by your Avoid"), checked after the price exits and before the event
  exits.
- **Watch closely** (five sessions): `prioritizeAiSlots` moves watched ready
  names first for the six AI slots. No bar is lowered.
- **Risk dial Safer** (until Friday's close): one new record trade a run. The
  Top Picks bar and size are unchanged by either dial setting.
- New trades carry `ownerControls` `{ dial?, watch?, catalyst? }`;
  `rosterMeta.ownerControls` records what was in force. The Track Record
  draws a divider only for Safer (`ACC_RULE_DIMS` key `dial`).

Open trades' normal exits, the grade and the research pages are unchanged.
Kill switch: Owner Settings `OWNER_CONTROLS` (off = nothing saved applies).
Market mode is separate and unchanged.

## Missed-run watchdog, similar-setup odds and the edge panel, November 7, 2026

Three Owner additions that change no pick, grade, exit or record rule. None
calls an AI model or adds a serverless function.

**Missed-run watchdog.** cron-job.org dispatches the 11:00 and 15:30 ET Top
Picks builds. Until now a dispatch that never arrived, or a build that failed
before publishing, left the record unmarked until the next slot with nobody
told. `lib/top-picks-watchdog.mjs` decides, per slot, whether it published:
the slot's run is the `workflow_dispatch` Daily build received at exactly
11:00 or 15:30 ET (the same minute rule the router uses), and it published
when its build job's "Flush verified data to private store" step (or the
legacy commit step) succeeded. Then, at most once per slot:

| Slot state | Action |
|---|---|
| No run 5+ minutes after the slot, or the run failed or was cancelled | one retry: a forced Daily build with the Top Picks refresh on, titled `Top Picks retry <slot> ET <date>`, while the session allows (11:00 until 15:00 ET; 15:30 until 15:45 ET; 15 minutes before an early close) |
| Still running 45 minutes after the slot | alert only (a retry would queue behind it) |
| Retry also failed, or the retry window has passed | alert only |
| The latest due slot published (on time or through its retry) | close the alert |

The alert is one GitHub issue labeled `top-picks-run` (creating it emails the
repo's watchers; later checks refresh the body). The repo is public, so the
issue holds slot times, run states and run links only, never picks or record
numbers. The check runs as the last step of every Daily build (on time,
because cron-job.org dispatches those) and from `top-picks-watchdog.yml` on a
GitHub cron as a backup. `TOP_PICKS_WATCHDOG` (repo variable): `on` (default),
`alert` (issue only) or `off`. A retry opens and closes record trades exactly
as the scheduled run would have; it is a later run of the same rules.

**Similar-setup odds.** Each Top Picks run builds `setupOdds`
(`lib/setup-odds.mjs`) into `picks-open.json` and `picks-accuracy.json`: for
each roster pick and open trade, how past decided Top Picks trades (current
window plus archive, every rule set, win or loss only) with a similar setup
turned out. "Similar" is the same side, the same grade band (under 7, 7, 8,
9+) and the same market type at entry (risk-on, neutral, risk-off; severe
counts as risk-off), loosened one step at a time until at least 8 trades
match: side + band + market, side + band, side + market, side. The card shows
wins of matched trades, the likely win-rate range (Wilson 95%), the average
modeled P&L, and "few" under 10 trades. Open trades use their setup frozen at
entry. This is a description of the record, not a forecast; the grade itself
is unchanged.

**"Do we have an edge yet?"** The Scorecard now opens with one panel: the
average modeled P&L per closed trade with a resampled 95% range, the same for
real fills (ask in, bid out) and for each pick minus the SPY option opened at
the same run, the win rate against the rate the average win and loss need to
break even, the newest rule set on its own, a running-average chart, and
roughly how many more closed trades would settle the question at today's
average and spread. It reads "Edge showing" only with 30+ closed trades, the
whole range of the average above zero and the SPY comparison not below zero;
"Losing so far" when the whole range is below zero; otherwise "Not yet clear"
(or "Too early to say" under 10).

**Run health.** Home's "Next Top Picks run" tile says when the last run
published, and Open picks shows a note when the latest due run has not
published 45 minutes after its slot (or published late). Both read the run's
own timestamp in the Owner files only a Top Picks run writes.

Tests: `npm run test:top-picks-watchdog`, `npm run test:setup-odds` and
`npm run test:edge-odds-browser`.

## Macro, cycle and rotation context, November 8, 2026 (on since the owner approved it)

Built after the owner asked why the engine liked AXP calls while financial
conditions tightened and more Fed hikes were priced. The market tape
(`computeMacroRegime`) reads what changed today and applies one market-wide
tilt; nothing in the grade asked how a card lender, a bank or a chip maker
usually behaves when rates, credit, inflation or the dollar move. This layer
adds that. The owner approved it on November 8, 2026 ("block at 0.5 plus
context": the block, the Fed and rotation fixes and the grader lines, without
adding the points to the grade), so it is **on by default**.
`PICKS_MACRO_CONTEXT=0` is the kill switch: with it, every grade, prompt and
output is byte-for-byte what it was before (the macro-context smoke checks the
off path).

**What it reads** (`lib/macro-context.mjs`, pure, no fetch, no AI):

| Cycle | Inputs | Labels |
|---|---|---|
| Fed path and short rates | 2-year yield minus fed funds (hikes or cuts priced), fed funds change over 6 months, 2-year change over 3 months, 3-month bill minus fed funds | tightening, hikes priced, on hold, cuts priced, easing |
| Curve, inflation | 10y-2y slope and its change; CPI and core CPI level and direction, 5-year breakevens | hot, warm, cool |
| Growth | unemployment vs its 12-month low, jobless claims, industrial production, real retail sales | strong, steady, slowing |
| Credit | junk bonds vs Treasuries, Chicago Fed conditions, bank lending standards, HY spread change | easy, repair, normal, tightening, stress |
| Market cycle | SPY vs its 200-day, drawdown, 6-month momentum, VIX and its curve | bull, late bull, correction, recovery, bear |
| Liquidity, dollar, oil | Fed balance sheet minus Treasury cash minus reverse repo, M2; DXY and USO 3-month moves | expanding, steady, draining |
| Politics | president, House and Senate party (same dates as the Party tracker) | unified, divided |

It also builds a **rotation map** over the stocks' own groups (one-week,
one-month, quarter and half-year moves against the equal-weight universe, a
flow score, and a plain-English guess at why money is moving) and a **stress
check**: normal, rotation (money moving between groups), broad de-risking, or
systemic (most groups down together with credit or volatility confirming).
The stress check is context only: in the 2008-2026 replay, blocking calls in
systemic weeks made results worse because those weeks often sat near lows.

**Per-stock macro fit.** Each stock's exposure to the nine factors is half a
written playbook (`KIND_EXPOSURES`: a card lender loses when credit tightens,
a homebuilder when rates rise, energy gains with oil) and half its own
measured one-year sensitivities. AXP, COF and other card issuers read as
`cardLender` here only; `macroKindOf` and `MACRO_PROFILES` are unchanged. The
fit multiplies exposure by each factor's level, its 4-week change and its
13-week change, adds the group's money flow, its one-week move and its
party-in-power history, and weighs the 30 inputs with one set of weights
learned walk-forward on 25 sector and industry ETFs, 2008-2026
(`lib/macro-weights.json`, refit by `research/macro-backtest/run.mjs`). The
prediction is a 10-day relative return; 0.222% = one grade point, capped at
±1.5. Weights by environment were tested and did not beat one global set.

**With the switch on (the default):**

- Every stock's `macroFit` rides the scored row, the pick, `grades.json`
  (points and group) and the entry snapshot (`ctx.mx`). Funds get none.
- **The macro block** (`macroConflict`, inside `structuralVeto`): a call whose
  fit reads −0.5 or lower, or a put at +0.5 or higher
  (`PICKS_MACRO_BLOCK_PTS`, 0 turns it off), is kept off the open list and
  does not take an AI grader slot. It is traced as gate `macro-conflict`
  ("Fights the macro backdrop") in `rosterMeta.turnedAway`, the Why no picks
  today list and the Scorecard's rule table, and listed in
  `rosterMeta.macroBlocked`.
- The fit is **not** added to the grade unless `PICKS_MACRO_POINTS=1`; then
  `scoreTicker` adds it before the market-regime overlay, under the same
  never-cross-zero guard as IV cost. In the replay below the block did better
  than the points, so the points stay off by default.
- The Fed-path axis is floored at −1 when hikes are priced (2-year yield at
  least `PICKS_MACRO_FED_PRICED_PTS`, 0.25, over fed funds). The priced level
  called the Fed's next six months right 88% of the time in 2008-2026; one
  day of FedWatch drift, 57%.
- The rotation axis reads the one-month offense-minus-defense spread
  (`PICKS_MACRO_ROTATION_PP_20D`, 4 points) instead of one day. The one-day
  spread had almost no link to the next month (correlation 0.01); one month,
  0.09.
- The AI grader gets the cycle, politics, rotation and stress lines plus the
  stock's fit sentence, appended after the base message (`macroGraderLines`),
  about 250 tokens per graded name.
- `GRADE_MODEL_VERSION` becomes `2026-11-macro-context`, so the Track Record
  splits there (`ACC_RULE_NOTES`).
- The browser's market tape carries the Fed and rotation axes from the build
  (both are slow axes), and its help text reads `macroContextOn`,
  `rotationPp20d` and `fedPricedPts` from the shipped thresholds so it
  describes the one-month and hikes-priced reads.

**Data.** Six free FRED series join the shared long-history cache
(`SHARED_FRED_EXTRA`: DGS3MO, T5YIE, ICSA, NFCI, DRTSCILM, M2SL; last five
years kept), downloaded once a day with the rest whether or not the switch is
on. The bake reads that cache, the chains, the overnight sweep's DXY / VIX /
VIX3M bars and the Party tracker; `regen-picks` reads the saved cache and
falls back to FRED's dollar and VIX.

**Test results** are in the owner report linked from the thread "Make Top
Picks understand rates and rotations" and in
`/mnt/project-files/top-picks-review/macro-backtest-2026-11-07/`. Short
version: the factor read explains same-period sector moves well (rank
correlation about 0.23) and forecasts them weakly (0.02-0.04). In the replay of
the price-half grade (top six with a grade of 4 or more, every fifth session,
10-day stock move in the trade's direction):

| Rule | Avg move | Right way | Years helped of 17 | 2026 real grades |
|---|---|---|---|---|
| Grade alone | +0.45% | 52% | | −0.38% |
| Points added to the grade | +0.56% | 53% | 11 | −0.27% |
| Block at 0.75 points | +0.60% | 54% | 9 | |
| Block at 0.5 points (default) | +0.62% | 54% | 12 | −0.23% |
| Points plus block at 0.5 | +0.60% | 54% | 9 | |

The block keeps about a fifth fewer picks. Test: `npm run test:macro-context`.

## Regime Lab, November 9, 2026

The Regime Lab (`lib/regime-lab/`, spec [`docs/regime-lab.md`](regime-lab.md))
is measurement around the engine, not a change to it. Every session gets a
six-cell market label (era x character, confirmed over two sessions, read
through the prior close); each cell's playbook runs as a paper book from every
Top Picks run beside a same-rules baseline; every new record trade carries
`labRegime` (the label in force) and `riskScore` (1-10 from structure, era,
the stock's vol rank, days to expiry and an event in the hold); each run
archive record carries `lab`. The exits, the grade, the gates and the record
are unchanged; the lab's own exits (the era stop ladder, continuous and price
stops, size-first, time stops, book brakes) run only in the harness and the
shadow books. The research runner's first read on the 2006+ price-half replay
is in the spec; no engine change follows from it until the archive test
(about a month of archived runs) and the owner's say-so.

## Crowd signals: logged, measured, switch-guarded, November 9, 2026

The Crowd & positioning sources (`lib/crowd/`, docs/crowd-data.md) reach the
engine in three steps, and only the first two run today.

**Logged.** `lib/shadow-signals.mjs` is version 3: beside the ten older
candidates, every covered name's daily shadow row records the FINRA
short-volume share (`sv`) and its 20-session z (`svz`), the IBKR borrow fee
(`bf`), a retail attention score (`att`, the mean percentile of Reddit
mentions, Wikipedia views vs the 30-day average and Stocktwits watcher
growth) with its parts (`rdv`, `wkr`, `stw`), and the Hyperliquid perp
funding (`pf`) and its 09:00 ET pre-open gap to the last close (`pgp`, one
fixed time of day so every row means the same thing). The block also carries one
row of market gauges for the day (`mkt`: Cboe equity put/call level, z and
percentile, the total ratio, CFTC net positions as 3-year z-scores for
leveraged funds in S&P 500, Nasdaq-100 and VIX futures and asset managers in
S&P 500, margin debt y/y and m/m, leveraged bull and bear ETF flows over five
days, the Kalshi S&P 500 range market's 80% band width per square root of the
days left to settle (`kxWid`; the implied mean was a price level and was
dropped on 2026-11-09), Kalshi's US recession odds (`kxRec`), market
short-volume share). The block
is built once per bake, before the Top Picks run, so the run archive's rows
(`lib/picks-run-archive.mjs`, gauges once per run as `mkt`) and every new
record trade's `entrySnapshot` (version 2, `shadow` + `mkt`) carry the same
numbers `grades-daily.json` keeps. Nothing scores.

**Measured.** `lib/shadow-research.mjs` runs in every full bake and in
`regen-picks`: for each logged key, the rank correlation with each name's
**adjusted move** over the next 5 and 10 sessions on every shadow day (mean
over all days, halves in date order, a partial correlation with the grade
total held fixed, and a t-statistic on non-overlapping days beside each
number), plus the same key on the decided
Top Picks trades that froze it (side-signed value against option P&L). The
market gauges get one time-series read each against SPY's forward 10
sessions. The table rides `grade-research.json` (`shadow`) and the Owner Lab
Evidence board (`evidence-board.json` `shadow`, drawn under the tests table),
and the board's "Shadow signals" test reads pass / fail from the agreed bar:
30 or more decided trades, a 10-day IC of 0.03 or more with the same sign in
both halves, and the same sign at 0.02 or more after the grade, read once on
126 days (the one pass rule, below). A key that clears it is a candidate; the
owners promote.
Test: `npm run test:shadow-research`. (`node scripts/diagnose-grade-ic.mjs`
prints an older offline version on raw returns.)

*One yardstick (2026-12-22, `lib/ic-bar.mjs`).* The adjusted move is the
stock's return less its own 60-session beta x SPY's, less its sector peers'
average: the residual the grade research has always scored the grade on
(`adjustedMovesAt` in `lib/grade-research.mjs`). Until this date shadow keys
and the loop's inputs were scored on raw returns, which pays a key for picking
high-beta names in a rising market. The event read uses the same move; market
gauges still face SPY's own return, and the trade read the option P&L. The bar
also gained two limits, because in a simulation the old one passed about four
in ten keys that were pure noise: a **t value** either way on days whose
10-session windows do not overlap (2.5 then, 3 since the next day), and a **10%
false-discovery check** (Benjamini-Hochberg, Student t p values) over every key
with 40 or more days. A key that is large and stable but not proven reads "No
clear answer", not "Fails". Without SPY closes in a build the table falls
back to raw returns and says so (`move: "raw"`). The board's rank-skill line
shows the grade on the same move with its t (`gradeRankIc`); the two dated
direction-skill tests keep the raw move they were registered on.

*The one pass rule (2026-12-23, `lib/pass-rule.mjs`).* One rule for everything
that is logged or run on paper first and may later move a pick or a live rule:

| Step | What it takes | What it does |
|---|---|---|
| Watch | the test's whole bar at a t of **2.5** | worth a look; moves nothing |
| Pass | the same bar at a t of **3**, on **126 trading days** of results | may move a pick, with the Owner's yes where the test asks for one |
| Judged once | on the first daily build that has those 126 days, whatever the read says that day | the verdict is stored with its date and never worked out again |
| Another try | new days only, four tries at most | a pass, or a fourth verdict, ends the test |

It covers the shadow keys (`shadow:<key>`), dealer gamma's size test
(`size:gxn`), grade v2 (`grade-v2`) and the news event types (`news:<type>`),
whose verdicts sit in `grades-daily.json` under `verdicts`, beside the rows they
were read from; the company storylines (`verdicts` in `news-storylines.json`,
`docs/news-pipeline.md`); the loop's inputs and challengers (`docs/self-loop.md`); and the
engine variants (`docs/engines.md`). Each keeps its other conditions. Only the
daily build judges, never `regen-picks`, a build without SPY closes or a page.
Shadow blocks are kept 160 days instead of 130 so a test's 126 days and their
10-day results fit. The engines page says nothing about bigger sizes or about a
gate's skipped trades before 200 have closed (`SIZE_READ_MIN` a side,
`GATE_READ_MIN` a kind; both were 20). Scores that only describe (the news read
score, the gamma-wall check, the Unified Signal record) keep their own counts
and may not move a pick or a rule: a change built on one needs a test of its own
under this rule.

Why: a test read again at every build is settled by its first lucky day.
Measured on made-up data in which nothing predicts anything (2026-12-23; the
share of random signals that pass):

| Test | Before, first look | Before, at some build in about six months | Now, on its date |
|---|---|---|---|
| Shadow keys, rule until 2026-12-22 (720 keys) | 27% | 60% | |
| Shadow keys, t 2.5 rule of 2026-12-22, each key on its own | 4.2% | 18.6% | 0.6% |
| The same with the false-discovery check over 60 keys | | 1.4% | 0.1% |
| News event types (2,000) | 5.6% | 14.3% | 0.6% |
| Grade v2 (300) | 1.7% | 6.7% | 0% |
| Loop inputs (520) | 0.2% | 5.2% | 0.2% |
| Loop challengers (400) | 0.8% | 4.0% | 0% |
| Engine variants, "ahead" (1,000) | | 4.9% | 0.2% |

Over all four tries a shadow key on its own passes 2.2% of the time (0.3% with
the check) and a loop input 2.5%. Between 0.4% and 7% show "watch" at some build
before their date.

The price is that a real signal is found late or not at all: 126 days hold
about 12 windows that do not overlap, so a key with a true IC of 0.05 reads a t
near 1.2 on average and will usually end as "No clear answer". A key that has
history should be judged on the bench. The first shadow keys started on
2026-10-26, so their first verdicts come around mid-May 2027. Tests:
`scripts/pass-rule-smoke.mjs` (random signals through the real code of every
test, run by `engines-smoke.mjs` on every pull request).

**Switch-guarded hooks (all off).** Three hooks exist in code so a promotion
is a variable flip with a dated divider, not a code change; `daily.yml`
passes each as a repo variable (`lib/top-picks-config.mjs`):

| Variable | What it does when set |
|---|---|
| `PICKS_CROWD_SQUEEZE_VETO=1` | `structuralVeto` returns `crowd-squeeze` for a put on a name with an IBKR borrow fee at `PICKS_CROWD_SQUEEZE_FEE` (5%) or more, or at `PICKS_CROWD_SQUEEZE_FEE_LO` (2%) or more with a short-volume z at `PICKS_CROWD_SQUEEZE_SVZ` (1.5) or more. The name shows on Top Picks as turned away ("Hard to borrow with heavy shorting"). Calls are untouched. |
| `PICKS_MACRO_PUTCALL_SRC=cboe` | The market tape's put/call axis votes on the Cboe equity-only put/call ratio's percentile against its own 250 sessions (`crowd.json`): -2 at the 90th or higher, -1 at the 75th, +1 at the 15th or lower (`PICKS_MACRO_PUTCALL_CBOE_VHI/HI/LO`). A day without a Cboe print falls back to the universe OI read. The browser keeps the baked vote (`src: cboe` in `rosterMeta.macroRegime.inputs.putCall`) and shows the Cboe chip. |
| `PICKS_CROWD_GRADER=1` | `crowdGraderLines` appends two lines to the AI grader's prompt after the macro block: the market gauges (CFTC leveraged funds and asset managers z, Nasdaq-100 z, Cboe put/call and z, margin debt y/y, market short volume) and the name's own short volume, borrow fee, attention and perp funding, each worded as a condition, not a direction. The cache signature turns over with the gauges. About 120 tokens per graded name. |

Every scored name also carries `crowd` (`crowdContextFor`: `sv`, `svz`,
`bf`, `att`, `rdv`, `wkr`, `stw`, `pf`, `pgp`, `asOf`; here `pgp` is the
latest overnight gap: the live read outside the session, else the 09:00 ET
snapshot) on the Owner-only
`picks.json` row and in the scored record the grader sees. `regen-picks`
reads `crowd.json` from disk for the same context. Nothing here feeds a
grade point; the direction-skill test on Dec 7 comes first.

## Order flow test signals, December 22, 2026

Three additions to the shadow log and its Evidence board table, from the order
flow research of 2026-12-20. All three are measured only: no grade, gate, pick
or engine reads them. No AI call and no new download.

**Option-to-stock volume (O/S), keys `osr` and `osd`** (shadow version 12,
`lib/option-stock-volume.mjs`). `osr` is a stock's option volume for one
session over every strike the bake downloads (contracts x 100) as a % of its
share volume. `osd` is that number against the stock's own average over its
last 20 logged sessions (10 needed). The low side is the bullish side: Johnson
and So (2012, Journal of Financial Economics) found US stocks with the lowest
O/S beat those with the highest over the next week. Expect little: in the Open
Source Asset Pricing rebuild of that signal (monthly, smallest companies left
out) low minus high made 0.63% a month in 1996-2010 (t 1.7) and 0.08% from 2011
to September 2025 (t 0.4). So it is logged, and earns points only on its own
record. The board ranks `osr`
across stocks on the same day, so the two keys are the two comparisons the
research asked for: against other names, and against the stock itself.

- Only a finished session is logged, read at least five minutes after its
  close. A build during the day carries the session before; the block's `osDay`
  names the session.
- Only contracts whose last trade was that session count, because Yahoo keeps
  showing an old volume until a contract trades again.
- The side is fixed in advance (`OS_WANT`): a read where high O/S does better
  fails instead of clearing the bar. O/S has no event-day column, because it is
  over zero every day.
- Funds are left out (`fundCheck`; DRAM, filed under Semis, too). The bake reads up to 14 expirations a name, so a name
  with more has its far-dated volume left out every day alike.
- No history is filled in: the saved chains keep strikes within 50% of the
  price and carry no trade date per contract, so past days would not match.

**Dealer gamma is scored on move size, key `gxn`**
(`lib/shadow-move-size.mjs`; the key itself comes from
`lib/gamma-history.mjs`). When dealers hold positive gamma they trade against
the move, so the stock should move less, up or down alike. A direction test
would fail that idea for the wrong reason. So the board scores it against the
size of the next five sessions' move: the move after market beta and sector are
taken out, without its sign, over the stock's own usual five-session move (its
daily standard deviation over the last 20 sessions x the square root of 5).
Funds are left out: with the market taken out an index fund barely moves
whatever its gamma, so it would pass the test on its own.
"Tells move size" needs 40 days, an average rank correlation of -0.05 or lower
with both halves negative, t -2.5 or lower on days whose windows do not
overlap, and -0.02 left with `vrp` held fixed (what option prices already say).
It never counts among the keys that pass or fail the direction bar, nor as one
of the tries in that bar's false-discovery check, and the self-improving
loop's "add an input" paper test skips it.

FINRA short-sale volume (`sv`, `svz`) stays logged; the Flow engine stopped
scoring it the same day (docs/engines.md "Order flow clean-up"). Test:
`node scripts/order-flow-signals-smoke.mjs`.

## Self-improving loop, November 9, 2026

The loop (`lib/self-loop/`, spec [`docs/self-loop.md`](self-loop.md)) writes
down a chance for every scored name at every Top Picks run (moves the grade's
way in 5 / 10 / 20 sessions, and the planned option reaching +25% before
-50%), replays every trade-grade name's planned option on daily closes, and
grades the chances once the moves are in. It also audits each open-pick rule
against the names it let through. Step 2 reads which inputs still work, where the
engine works by market type, how losses happen, and writes a weekly report.
Step 3 runs small fixed changes as paper challenger books against a replica of
the current rules, with a strict promotion check. Steps 1-3 are measurement
only: the grade, the gates, the contracts and the record are unchanged.

Step 4 (`lib/self-loop/tune.mjs`) is the only part that can change a pick, and
it ships in shadow: repo variable `SELF_TUNE` unset works out and shows what it
would change, and nothing applies. With `SELF_TUNE=on` (the Owner's switch; the
December 7, 2026 date lock was lifted on 2026-11-16),
it reweights inputs once a week (0.5x-1.5x, at most 0.1 a week, only for inputs
proven over 40+ sessions in both halves), mutes one pointing the wrong way,
puts the loop's odds on each pick card, and, with the Owner's OK, adds the
expected-value gate (`loop-ev` in `structuralVeto`) and passed challengers.
All weights together move a name at most 2 points and never flip its side;
the tuned total feeds the tier, the order, the trade bar and the AI grader
slots, while `grades.json`, LEAPS and `regen-picks` stay untuned. Every change
is a version with undo; tuning reverts to the base settings when its newest
15 decided trades trail the base rules by more than 5 points a trade (a rolling
test across versions), and a losing streak freezes self-changes. New trades
under a tuned version carry `loopVersion` (Track Record divider), and
`rosterMeta.loopTune` names the version a run used.

## Booms & busts shadow inputs, November 12, 2026

`lib/shadow-signals.mjs` is version 4. Each covered name's shadow row adds
`epd`, the Merton (1974) equity-implied five-year default chance from the
Booms & busts Owner file (`lib/history-rhymes.mjs`, docs/history-rhymes.md;
financials and ETFs have none), and the daily `mkt` row adds `bsl` (how many
of the nine buildout warning signs show, lit 1 / partial 0.5) and `baa` (the
Baa corporate spread over the 10-year Treasury). They ride `grades-daily.json`,
the run archive and every new trade's `entrySnapshot` like the crowd keys, and
`lib/shadow-research.mjs` measures them on the same bar. Nothing scores, gates
or changes a pick; using them is an Owner decision after the evidence bar.

## New data into the engines, November 12, 2026

`lib/shadow-signals.mjs` is version 5. Every input here is logged and
measured, never scored; nothing changes a pick, a grade, a gate or the Track
Record, and each hook stays off until the Owner switches it on (the Dec 7 lock was
lifted on 2026-11-16).

**New per-name keys** (read from files the bake already writes; a source that
did not run leaves its key out, it never logs a fake zero):

| Key | What | Source |
|---|---|---|
| `ibr` | option-implied borrow rate, % a year (put-call parity) | the chain (`impliedBorrow`, lib/market-structure.mjs); the stand-in while the IBKR borrow file (`bf`) cannot be reached from the GitHub runner |
| `fls` | highest stress score of a confirmed, current share pledge (0-100) | `forced-liquidation.json` |
| `hfp` | days of the stock's volume held by stressed hot funds (0 when the 13F screen ran and no stressed fund holds it) | `leverage-distress.json` |
| `lrb` | leveraged single-stock ETF close-of-day rebalance as % of average volume, signed (selling negative) | `leverage-distress.json` |
| `csh` | 1 when the name is in today's hot-fund cluster selloff, else 0 | `leverage-distress.json` |
| `ins` | distinct open-market insider buyers minus sellers over 30 days | the Leadership collector's state (`corporate-structure.json`, read before the wipe and refreshed in the bake, passed to `insiderFromStructure`); only names whose Form 4 record (`completeFrom`) covers the whole window, so the first names log about 30 days after the collector's first full sweep |

**New market gauges** in the `mkt` row: `gpu30` (H100 rental price, 30-day
change), `dram30` (DRAM spot, median 1-month change), `cxYoy` (big-tech capex
year over year), `rnw` / `rnf` ("Resembles now": how many stress analogs
matched and their median S&P 500 move 20 sessions after). The leveraged-ETF
flow gauges (`levBull5` / `levBear5`) are read only from version 5 rows: the
earlier rows carry a fake $0 from the share-count gap fixed in
`lib/crowd/lev-flows.mjs` (flows now fall back to the change in net assets
net of the NAV move, and a side with no measured fund totals null, not $0).

**Measurement.** `lib/shadow-research.mjs` tags the new per-name keys as
`distress` on the Evidence tab and adds an **Earnings plays** column: the
key's read on decided earnings event plays only (`eventTradeRead`), since the
entry snapshot already freezes every key on every trade. The Regime Lab adds a
positioning and credit labeler (docs/regime-lab.md); the Bottom tracker shows
non-voting context rows (Baa spread, put/call, margin debt, asset-manager
futures, press CDS quotes); the macro context carries the Baa spread and
Kalshi recession odds as unscored `candidates` (`lib/macro-context.mjs`).

**Hooks, all off.** The self-improving loop can run an **add an input**
challenger on paper (docs/self-loop.md); it is never applied by the tuner.
`PICKS_CROWD_GRADER=1` (off by default; an Owner Settings engine hook) now also
gives the AI grader one line of credit and forced-selling facts when one is
notable (`crowdGraderLines`, `GRADER_DISTRESS_NOTABLE`: default chance 5%+,
pledge stress 50+, half a day of hot-fund volume, a 5%+ rebalance, a cluster
selloff, any net insider count, 3%+ implied borrow).

## Dealer gamma history, December 22, 2026

The site worked out net dealer gamma at every build and kept none of it, so it
could not be tested. `lib/shadow-signals.mjs` version 10 logs it
(`lib/gamma-history.mjs`); it is measured on the Evidence tab and never scored.

- `gxn` per stock: net gamma, the dollar hedging trade a 1% move calls for, in
  % of the stock's average dollar volume over 20 sessions, signed (+ dealers
  trade against the move, - with it).
- `gxSpy`, `gxQqq`, `gxIwm` in the `mkt` row: the same in $ billions.
  `gxfSpy`, `gxfQqq`, `gxfIwm`: how far the fund is above (+) or below (-) the
  price where its net gamma turns, in %.

The sign is the usual convention (dealers long calls, short puts). Open
interest does not say who holds which side. The figure reads the nearest eight
expirations and the next monthly (`gexExpirations` in `lib/gex.mjs`).

**Backfill.** The archive step of the bake (`scripts/data-archive.mjs`,
`backfillGamma`) fills logged days of the last 14 that lack the key from their
archived closing chains, once each. A day whose chains were already cleared to
the Mac copy stays empty. `lrb` counts every issuer's fund since the same date
(docs/forced-liquidation.md), so its level steps up; its rank within a day,
which is what the Evidence tab tests, still compares like with like.

## Signed option flow, November 16, 2026

The Unusual flow vote used to count flagged calls against flagged puts printed
at the ask, and fell back to a 7-day count that read every flagged call as
bullish and every put as bearish, whichever side traded. A call written at the
bid (bearish or neutral) could lift the grade. Two scanner bugs made it worse:
the bid/ask tag checked the ask first with a 1-cent margin, so on 1-cent-wide
markets a print at the bid was tagged "ask"; and an old last trade was read
against a fresh quote.

`lib/flow-direction.mjs` (owner decision 2026-11-16: live on merge, no shadow
period) is now the one rule for the grade's vote, the FLO engine and the 7-day
read:

- **Tag** (scanner, always on): the last print against the bid and ask in whole
  cents; at or past the ask = bought, at or past the bid = sold, within 5% of
  the spread of the midpoint = no side. A last trade more than 15 minutes older
  than the feed's own clock (the scan less Yahoo's ~15-minute delay, capped at
  the 16:00 ET close; `FEED_DELAY_MS`, since 2026-11-22) gets no tag
  (`tapeStale`). Before that fix the scan clock marked about 99% of prints stale.
- **Sign**: call bought +1, call sold −1, put bought −1, put sold +1.
- **Weight**: delta dollars (contracts × |delta| × 100 × spot), delta from the
  contract's own IV. Same-day expiries and contracts under $0.10 are left out.
- **Next-morning open interest**: each scan stamps the 7-day log's earlier
  prints with the 08:30 ET settled OI (`oi-history.json`): ΔOI of a quarter of
  the day's volume or more = opened (full weight), a fall = closed (a quarter),
  anything between = mixed (half). Today's prints count half until then. A
  morning snapshot the provider has not rolled forward (90%+ of contracts
  unchanged) is skipped.
- **Age**: weight halves every 3 days over the 7-day window.
- **Vote**: balance = (bull − bear) / (bull + bear); +1 from +0.30, −1 from
  −0.40, with at least 3 contracts and $1M of delta dollars.

Measured in the open: the older vote rides each Unusual flow signal as
`legacy`, and the shadow log (version 7) keeps `ufo` (older vote), `ufn`
(signed vote) and `ufb` (signed balance) for every name each day, measured on
the Evidence board like any other key. `GRADE_MODEL_VERSION` moves to
`2026-11-signed-flow` with a dated Track Record divider; the record is not
reset. Stated risks: the weights are a judgment call (bounded by the ±2
positioning family cap), OI confirmation lands a day late, and the Dec 7 grade
test spans the change.

`FLOW_SIGNED=0` (Owner Settings → Top Picks → Engine, or a workflow env value)
brings back the older vote for the grade and the FLO engine. The tag fix and the
stale check stay on either way. Tests: `node scripts/flow-direction-smoke.mjs`,
`node scripts/picks-smoke.mjs` (and with `FLOW_SIGNED=0`),
`node scripts/engines-smoke.mjs`.

### Read from every trade, January 2027

A flag covers an hour of trading, and the vote gave that whole hour the side of
its **last trade**. The block trades research (December 23, 2026) read every
trade behind 840 flags from December 9 to 18: the last trade was a median of one
contract, it agreed with the direction of the hour's own single trades 48% to
50% of the time, and 27% of the volume behind the voting flags was packages
(spreads, trades tied to stock), which are often hedges. The owner chose to read
every trade (build 53, December 23, 2026).

`lib/flow-tape.mjs`, run by the hourly scan after it writes its log:

- **Trades**: Alpaca's free option trade history (`/v1beta1/options/trades`, 15
  minutes late), one contract at a time, newest first, from the day's start to
  15 minutes before the scan. The window is the last trades that add up to the
  volume that flagged.
- **Packages out**: the exchange's label on each trade says whether it was a
  plain single trade (`I S a b e` or none), a package (`c d` crosses, `f` to `m`
  multi-leg, `n` to `s` tied to stock, and `k`) or something else. Only single
  trades count.
- **Side**: the tick rule. A trade above the last different price is a buy,
  below it a sell, at the same price the last direction holds. It was right on
  73% of the 240 trades a bid or ask could settle, 67% over all 480 readable.
  The flag's net share is bought less sold over both; under 10% either way it
  has no side (`TAPE_SIDE_MIN`).
- **Weight**: the delta dollars above times the share of the hour that was
  single trades. Next-morning open interest, age, the bars and the 3-contract,
  $1M floor are unchanged. The scanner's own tag and stale check no longer
  decide a side.
- **A flag with no read has no side**, never the last trade's. Alpaca down, off
  (`ALPACA=0`) or not answering means the vote stays out, the health row
  "Every trade behind flagged options" and the option flow data check say so,
  and the next scan reads what is missing. An open trade that listed the flow
  vote among its reasons is not closed for it (`unread` on the grade row,
  `thesisDriverKeys`). A contract Alpaca can't match settles with no side after
  a day.
- **Time**: a scan during the day reads for 45 seconds at most, because the
  Daily build waits in the same queue; a scan before the open or after the
  close for 4 minutes, which is where a backlog clears (the first fill of the
  week's flags, or a day without Alpaca), before the 11:00 ET Top Picks run.
- **Kept**: `flow-tape.json` (Owner only) holds three numbers a flag (`net`,
  `single`, `n`), and the flow archive keeps them on each flag's row. Never the
  trades. No AI call and no paid data.

`FLOW_ALL_TRADES=0` (Owner Settings → Top Picks → Engine) goes back to the last
trade for the grade and the Flow engine (rules step 35, `|alltrades:`).
`FLOW_SIGNED=0` wins over it. `GRADE_MODEL_VERSION` moves to
`2027-01-all-trades`.

**Logged side by side** (shadow version 14): `ufn` / `ufb` stay the last-trade
vote and balance, `uft` / `uftb` are the every-trade ones, whichever way the
switch is. The read keeps running with the switch off.

**What it can't promise.** Eight days of flags are too few to test returns, and
the every-trade side was no steadier from one flag to the next (53% of 108
pairs) than the last trade's (55% of 97). It reads the hour more truly; whether
that predicts anything is unknown. It is judged once, by the one pass rule
(`lib/pass-rule.mjs`: t 3 over 126 trading days, about July 2027), with `uftb`
the key to read. The rule gives each key its own four tries. Counted as one
idea, signed option flow is now logged four ways (`ufn`, `ufb`, `uft`, `uftb`;
a vote and its balance are nearly the same read), which uses the idea's four:
one of them passing alone is weak evidence, and no fifth version is logged
before these have their verdicts.

Tests: `node scripts/flow-tape-smoke.mjs`, and `node scripts/picks-smoke.mjs`
with `FLOW_ALL_TRADES=0` and with `FLOW_SIGNED=0`.
`node scripts/flow-tape-replay.mjs FLAGDIR` replays saved flags and saved
builds both ways and prints totals: flags with a side, votes, grade lines, open
trades the closing check would treat differently, Flow engine set-ups. It needs
the trades and the archive on the owner's Mac.

## Flow scan: opening half hour and a bar per stock, November 17, 2026

The Options activity audit (2026-11-17) found two gaps in the hourly scan that
feeds the Unusual flow vote and the FLO engine (`lib/flow-scan-rules.mjs`):

- **Opening half hour** (`FLOW_OPEN_WINDOW`): the 9:00 ET scan is before the
  open, so the first in-session scan had no same-day snapshot and flagged
  nothing; 9:30-10:00 was never counted. Now, when no same-day in-session
  snapshot exists and the scan is by 11:30 ET, a contract that has traded
  today counts all of today's volume (Yahoo restarts a contract's volume at
  its first trade of the day). A contract that has not traded today still
  carries yesterday's total and stays unmeasured. These flags carry
  `sinceOpen` and read "since the open" on the page.
- **A bar per stock** (`FLOW_STOCK_BARS`): one bar (4,000 contracts an hour
  inside 14 days, 2,000 past) flagged mostly NVDA, SPY and MU; 49 of 85
  stocks never flagged in 60 scans. A stock's bar is now 1% (0.5% past 14
  days) of its median full-day option volume over its last 10 complete
  sessions (the scanned expirations, strikes within 55% of spot; a day counts
  once a scan at 15:00 ET or later recorded it), never above the old bar and
  never below 500 (250). The scanner records each stock's session volume in
  `unusual-history.json` (`dailyVol`, 20 days); a stock keeps the old bar
  until 5 complete sessions are on file, so the change phases in over the
  first week.

The vote itself is unchanged (3+ contracts and $1M of delta dollars), so the
grade version stays; new record trades carry `flowScanVersion` and the Track
Record draws a dated divider. Both switches default on and are Owner Settings
(Top Picks → Engine); the scanner reads them from the hydrated settings file.
A workflow env value also works, but `unusual-flow.yml` passes none today.
Not tested on history: the scan keeps no past chains, so the effect is read
forward. Test: `node scripts/flow-scan-rules-smoke.mjs`.
## News read inputs, December 22, 2026

The news catalyst vote reads the per-stock news read's sentiment. Since
2026-12-22 that read gets the company's stored stories, relevance-ranked, eight
instead of the five newest headlines, and drops facts newer news has overturned
(docs/news-pipeline.md section 6; Owner Settings `NEWS_READ_STORIES`,
`NEWS_FACT_CHECK`, both on). The vote's rule and weight are unchanged, so the
grade version stays; new record trades carry `newsReadVersion` and the Track
Record draws a dated divider.

## Who writes the market stories and the earnings-call summaries, December 23, 2026

The Sector narrative vote (up to 2 points either way for being named on the
long or short side of an active story, half of that once the story is late in
its life) reads the market stories. Claude Sonnet 5.5 writes them. The Owner
Settings switch `AI_STORIES_SONNET56` moves them to Sonnet 5.6 and is **off by
default**, because the switch moves grades and no test shows yet that the moved
grades are better. The Briefs, which no pick, grade or engine reads, have their
own switch, on.

Six paired calls on the same day's data (84 stocks, the same Haiku news read
for both models):

| | Sonnet 5.5 | Sonnet 5.6 |
|---|---|---|
| Stories read as late (peak, challenged or falling apart) | 8 to 10 | 3 to 5 |
| Bearish stories | 7 to 9 | 9 |
| Stocks losing the full 2 points | 3 to 9 | 20 to 26 |
| Stocks losing 1 point | 16 to 22 | 2 to 9 |
| All votes added up | +5 to +14 | -9 to +1 |

Two runs of the same model gave the same vote on 68 to 75 of 84 stocks; one run
of each gave the same vote on 45 to 60. So roughly 16 more stocks than usual
move, nearly always by a point and not across to the other side (3 such flips in
nine pairs). On average that is about 0.2 points lower a stock. It was measured
on one day, before the build's own risk checks (which can also mark a story
late).

`trends.json` keeps who wrote the stories (`aiModel`). With the switch on, a new
record trade whose stories Sonnet 5.6 wrote carries `storyModelVersion`, and the
Track Record draws a divider from the first such trade; when the stories fall
back to Sonnet 5.5 or Gemini the stamp is left off.

The earnings-call summaries stay on Sonnet 5.5 for the same reason
(`AI_CALLS_SONNET56`, off by default). Whether a company raised or lowered its
guidance is read off the summary (`transcriptGuidanceDirection`) and reaches the
Earnings engine and the per-stock news read. Six recent calls, each read twice
by 5.5 and once by 5.6: 5.5 gave the same direction both times on all six; 5.6
gave a different one on three, two "kept" and one "lowered" where 5.5 read
neither. Reading those three calls by hand: 5.6 was right that Winnebago cut
its fiscal 2027 forecast (adjusted EPS $1.40 to $2.00, from $1.65 to $2.25),
which 5.5 missed both times; 5.5 was right that Here Group gave no forecast; RF
Industries can be read either way (no formal forecast, one sales goal repeated).
A "kept" reading scores the same as none in the Earnings engine, though it stops
the news read's own guidance reading from filling the gap. One call that mattered
is too few to switch on.

## Intraday volume read, November 17, 2026

The `unusualVolume` vote (±1 when volume runs at 1.3× or more of normal with a
0.5% or larger move) used to read the busiest single window from the hourly
scan, judged against a fixed hour-by-hour curve (25 / 14 / 11 / 11 / 14 / 25%).
Measured on 14 sessions of the scanner's own readings (May 26 to June 12,
2026), the median name had traded 16.7% of its day by the 10:00 scan, not
12.5%, and only about 70% of the volume the curve expected in the 14:00 to
15:00 window. Taking the best of several windows on top of that opened the vote
to 39% of names by 11:00 and about 50% by 15:30, when roughly 15% of names
truly have a heavy day.

Two changes, each with its own switch (Owner Settings, Top Picks → Engine):

| Switch | What it does | Off (`=0`) |
|---|---|---|
| `VOLUME_MEASURED_CURVE` | The scanner measures the curve from these stocks' own sessions (`learnCurveDay` / `curveFromDays` in `lib/volume-flags.mjs`: median name's share of the finished day at each scan time, last 20 sessions, a scan time used once five sessions have it; a seed measured from the May to June data until then). The Volume page, the heatmap's relative volume and the stock page's live relative volume all read it. | fixed 25 / 14 / 11 / 11 / 14 / 25% curve |
| `VOLUME_SESSION_READ` | The vote reads the session so far: volume since the open against the curve, move since the prior close (`session.reads` in `volume-flags.json`, read by `hourlyVolumeRead` in `build.mjs`). Replayed on the same sessions it opens the vote to 12-15% of names. The strategy engines' relative volume (`hourlyVolume.volRatio`) follows it. | busiest single window |

New Top Picks trades carry `volumeReadVersion` (`2026-11-17`, or `-curve` /
`-read` when one switch is off) and the Track Record draws a divider where it
changes. The 16:00 scan still reads volume before the closing auction posts;
that is a separate fix.


## Webull order flow, breadth and backups, November 19, 2026

Measurement first (spec: [`docs/webull-data.md`](webull-data.md) "W3"). The
shadow log moves to **version 8**: per name `wfl` (Webull large-order net as a
% of everything traded, the session before the bake's date), `wft` (all order
sizes, %) and `wfl5` (large orders over five sessions, %); market gauges
`wbAdv` (% of Webull movers up), `wbHL` (new 52-week highs minus lows, only
when neither list hit Webull's 200-row cap) and `wbUp5` (share of stocks up 5%+
minus down 5%+, only from a complete histogram). Nothing scores; two Evidence
board rows ("Webull order flow", "Webull breadth") wait for about three months
of sessions (63) before the first test.

One change can reach the decision: **the Webull earnings date is a backup for
Top Picks only**. When a stock has no Yahoo or Nasdaq earnings date and Webull
lists one in the next 30 days, the Top Picks build sees that date (on a copy of
the chains map, never in a public file), so the earnings-window rules
(structure, event plays, the event defer) can treat it as an event. Switch:
Owner Settings `WEBULL_BACKUPS` (off = no backups anywhere). Every fill and
every disagreement with the main source is listed in the Owner-only
`webull-backup-check.json` and on Market analysis.

## Chance of profit, November 22, 2026

Every new record trade gets a `pop` stamp at enrollment (`picksTradePop` in
`lib/trade-pop.mjs`, called from `updatePicksAccuracyFile`): a simulation of
the stock at the contract's own implied volatility through the record's
exits (+25% / -50% on the mid, the stock stop, no time stop, to expiry),
blended with the self-improving loop's chance once it has stopped learning,
else the Similar-setup odds. The outcome is stamped when the trade closes.
Shown on Open picks with a Why and graded in the Chance of profit check.
Nothing here changes a pick, a gate or the record. Switch `TRADE_POP`
(Owner Settings, Research). Spec: `docs/trade-pop.md`.

## Flagship review changes, November 22, 2026

Five rule changes from the November 22 flagship review, each an Owner
Settings switch (Top Picks → Engine), plus three measurement additions that
are on. Settings live in `lib/top-picks-config.mjs`. **On since 2026-11-22**
(owner decision after the combination test, which ran about 840 bench runs):
the call hold exit and shorter contracts. The other three are off by default.

- **Shorter contracts** (`PICKS_SHORT_DTE`, on). The contract picker reads
  `PICKS_DTE_LO` / `PICKS_DTE_HI` (21 / 45 days, ideal 25-35) instead of
  30 / 90 (ideal 45-75); `PICKS_MIN_DTE` / `PICKS_MAX_DTE` stay as the outer
  data window the chain fetch covers. Singles, spreads and the paired SPY
  baseline all use the window. New trades carry `dtePolicyVersion`
  (`2026-11-22-short-dte`, Track Record divider key `dte`). In the test,
  30-day contracts made +7.3% a trade on the saved grades (today +3.5%) and
  lost less over 20 years of the price half (-4.6% vs -5.4%); with the hold
  exit a call still has about two weeks left when it closes.

- **Lift soft timing waits** (`PICKS_SOFT_WAITS`). `entryGateBlocked` in
  `build.mjs` runs today's full `entryPromotionBlocked` check, or only
  `entryHardBlocked` while the switch is on. Hard (still binding): the top
  guard, an event or earnings defer (`wait-event`), a reclaim or reversal
  wait, a hard wait or veto, an unclear stop (`structure.clear`), a payoff
  under 1.5:1 (`payoffOk`). Soft (lifted): one evidence family, direction or
  structure not yet confirmed, an unproven crowded or countertrend read, a
  negative timing score. A lifted name enters unless the AI grader says wait
  (no verdict enters, the way the history test ran it); its entry reads
  `basis: "soft-wait-lifted"`, the run lists it in `rosterMeta.softWaitLifted`
  and the trade carries `softWaitVersion`. The precheck (`openPickPrecheck`)
  uses the same gate, so a lifted name can take an AI grader slot.
- **Hold exit for calls** (`PICKS_CALL_HOLD`, on; `PICKS_CALL_HOLD_SESSIONS`,
  `PICKS_CALL_HOLD_STOP_PCT`). A new single call's `exitPolicy` is
  `{ style: "hold", holdSessions: 10, stopPct: 60, takeProfitPct: null }`
  (`holdExitPolicy` in `lib/top-picks-exit-review.mjs`). `resolvePickOutcome`
  skips the take-profit, the stock stop and the theta stop for it, closes at
  the premium stop, at expiry, at `time-limit` once `heldSessions` reaches the
  hold, and early only on a grade flip (`thesisFlip`; the drivers-quiet and
  stop-level parts of the thesis check do not close a hold trade). Puts,
  spreads and open trades keep their frozen rules.
- **Put skew against the market** (`PICKS_SKEW_RELATIVE`). In
  `selectStrategy`, a put's skew is adverse (forcing a debit spread) only when
  its 25-delta skew z-score is 1.5+ above SPY's (`skewBasis: "vs-market-z"`).
  SPY's z is read once per scoring pass (`setTopPicksMarketSkew`). Calls and a
  missing SPY read keep the absolute test. Not testable on the bench (no skew
  history there).
- **Losing-streak brake on the newest closes** (`PICKS_EDGE_GATE_LAST_N`).
  Above 0, `edgeGateWindow` reads the newest N decided closes instead of the
  10-day window, which held 12 closes about once a quarter.

Measurement (changes no trade):

- **Shadow exit** (`PICKS_SHADOW_EXIT`, on). Every open single option also runs
  the other exit rule (hold for a trade on today's exits, today's exits for a
  hold trade) on the same mark (`shadowExit` on the trade). When the trade
  closes first, its shadow moves to `shadowOpen` in `picks-accuracy.json` and
  keeps being marked (price, expiry and the grade flip) until it closes, then
  `settleShadows` writes it onto the closed trade (archive included).
  `exitReview` (`shadowExitStats`) compares them, by side; the Track Record
  headline shows "hold exit vs real exit".
- **AI vs rules.** Each gated name's deterministic read before the AI's call
  (`buy-now` / `wait` / `soft-wait` / `blocked`) is kept in
  `rosterMeta.entryRules`, the run archive (`rl`), the trade (`entryRules`)
  and the self-loop ledger (`rl`); the loop scorecard splits outcomes by
  "ai <verdict> / rules <read>" (`aiVsRules`).
- **Hold exit in the ledger.** The self-loop ledger replays every scored
  name's planned option under the hold exit too (`oh`, beside `o`), and the
  scorecard's `exits` compares the two on the same rows.
- **Real fills in the headline.** The Track Record headline shows the
  real-fill expectancy (ask in, bid out) beside the modeled one.

Test: `node scripts/top-picks-review-smoke.mjs`.

## Company credit, December 1, 2026

Each scored row carries `credit` (`companyCreditContext` in `build.mjs`): the
stock's own bond spread over Treasuries, its trend against the market, its
level and its rating (spec [`company-credit.md`](company-credit.md)). Two
uses, no new AI call:

- **Distress block** (`PICKS_CREDIT_VETO`, on; Owner Settings, high impact):
  `structuralVeto` returns `credit-distress` for a new **call** on a stock
  whose bonds read as distress (1,000bp or more, or 100bp+ wider than the
  market in 5 sessions, or 150bp+ in 20). Puts are untouched. Turned-away
  names land in `rosterMeta.creditBlocked` and "Why no picks today" shows the
  rule. A stock with no bonds in the funds is never held back.
- **Grader line:** every AI final-grader call gets one line of credit facts
  after the macro block (`creditGraderBlock`: rating with agency and date,
  spread and its 5/20-session change, trend, what rating the bonds trade
  like, the level and rating news). About 40 tokens a name.

The grade itself and the conviction bars are unchanged.

## The full picture for the AI grader, December 1, 2026

The Owners asked that the site's research desks feed the grader's judgment,
not only its pages. The final grader's prompt now carries, after the macro
block, the crowd lines and four new blocks (`lib/grader-context.mjs`, joined by
`graderFullPictureBuilder` in `build.mjs`). Each is on by default and has its
own Owner Settings switch on the Engine hooks tab (0 leaves that block out and
the rest unchanged):

| Switch | Block | Source |
|---|---|---|
| `PICKS_CROWD_GRADER` | The crowd lines and the credit and forced-selling line (`crowdGraderLines`). On by default since this change. A missing reading is left out, not shown as 0 (since 2026-12-22). | `crowd.json`, the day's shadow row |
| `PICKS_GRADER_NEWS` | NEWS EVENTS: up to four labeled events still in force (high or medium impact or flagged for a read, not low confidence, 7 days for "days" events and 90 for "quarters"), each with surprise, horizon and the priced-in check (`pricedCheck`: the move after SPY since the event against 1.5 daily moves per surprise point), plus up to two older quarters-long events from the event log (`longEvents`). A high-impact event against the trade's side that is not or partly priced adds one line asking the grader to say how the thesis survives it. | `data._newsEvents`, `news-events.json` (read before the wipe) |
| `PICKS_GRADER_VALUATION` | VALUATION: the Valuation lab's blended value at default inputs, the analysts' average target, the first-year revenue growth today's price implies, and the umbrella's value, stress and all-clear values, chance above the price and the two biggest worries by odds, all against today's price. A call on a stock 25%+ above the blended value, or a put on one 25%+ below, gets one sentence asking for a near-term catalyst. Since 2026-12-22 one clause says what growth the price needs over five years and how often companies growing as fast delivered it (`VALUATION_OUTSIDE_VIEW`, docs/valuation-lab.md "Reality checks"); it adds the tag `outside` to the grader stamp (`2026-12-22-full:...`). | the prior build's `valuation-lab.json` (read before the wipe; the lab is rebuilt after Top Picks) |
| `PICKS_GRADER_MARKET` | MARKET TYPE AND MARKET RISK: the Regime Lab cell and era with its paper playbook (labeled unproven), the Bottom tracker verdict and the Quant labs odds of a 10% fall in 3 and 6 months and a 20% fall in 12 months (and, inside a decline, of the low holding). The same block for every name. | `regimeLabRun`, `marketRiskStamp` |
| `PICKS_GRADER_ENGINES` | STRATEGY ENGINES: the engines' open trades on the name (same side or opposite), their closes there in the last 30 days and the Fundamentals standing rank. | `engines-record.json`, `engines-state.json` |
| `PICKS_GRADER_CHART` | CHART READ (2026-12-04): the code chart read's one line from `lib/technical-analysis.mjs` (`taSnapshot`): trend votes out of seven (EMA and SMA stacks, the 100-session regression line, ADX, Supertrend, Ichimoku, swings), the volume read (OBV, Chaikin money flow), the Fibonacci give-back of the last swing leg and the nearest support / resistance zones. Placed after TECHNICAL STRUCTURE, at most 420 characters (about 60-100 tokens). Adds `chart` to the grader context stamp (`2026-12-04-full:...`). | `technicals.ta` in `<SYM>.json` |
| `PICKS_GRADER_HISTORY` | HISTORY (2026-12-10): one line from `lib/history-standing.mjs` (`historyGraderLines`): where the 10-year yield, fed funds, the 10-year minus 2-year curve, the Baa corporate spread, CPI inflation (year over year), VIX and CNN Fear & Greed sit in their own past, as a mid-rank percentile over the last year, the last ten years and all the history the shared long-history cache holds (`rangeStanding` in `lib/range-stats.mjs`, the history charts' own math). A window the series does not cover is left out (90% coverage; "all" needs 12+ years). The same line for every name, about 200 tokens. Adds `history` to the grader context stamp (`2026-12-10-full:...`). | the shared long-history cache and `fear-greed-history.json` |

Every block says how far its source has been tested (none has shown an edge
yet), and none adds points, opens a gate or vetoes a trade: the grader reads
them and decides. A block whose data is missing or throws is left out. The
blocks ride the per-name context, so the cache signature hashes the same text
the grader reads; the five-hour stable-swing guard still lets a grade be
reused while the decision inputs have not moved, so the change does not force
a re-grade on deploy.

New record trades carry `graderContext` (the date plus the blocks that were
on) while the grader is live, and the Track Record draws a dated divider
(`ACC_RULE_DIMS` key `graderctx`). It is measured by the loop scorecard's AI vs
rules table and the grader's direction IC.

Cost: measured on a busy example, the four new blocks come to about 750 input
tokens (news 330 with three events, valuation 180, market 130, engines 110) and
the crowd lines about 120 more; a name with four news events and two earlier
ones reaches about 1,100, a quiet name about 400. At most about 24 grader calls
a day, that is at most about 26,000 tokens, under $0.06 a day at the Sonnet
input rate. No new call, download, function or workflow. Test: `node scripts/grader-context-smoke.mjs`.

## Stock pay counts as a cost, December 22, 2026

Reported free cash flow adds stock-based pay back as if paying staff in shares
were free. Owners pay for it, either by being diluted or by buying the shares
back. `lib/stock-pay.mjs` takes it out: free cash flow for the last four
quarters less stock pay for the same four quarters, both from the quarterly
cash-flow statement the build already reads (no new request).

- The free cash flow vote (±1) reads the figure after stock pay. A company
  whose cash flow is positive only because staff are paid in shares moves from
  +1 to -1, two points on the fundamentals pillar. Nothing changes for a
  company whose cash flow is bigger than its stock pay.
- The AI grader's one-word free cash flow read (positive or negative) follows
  the same figure and says so.
- A company whose four newest quarters do not carry both numbers (many foreign
  filers) keeps the reported figure. A company with no reported figure still
  gets no vote.
- The Fundamentals engine's rank (docs/engines.md) and the Valuation lab's
  cash-flow margin (docs/valuation-lab.md) use the same number.
- Three yes/no checks keep the reported figure: the capital spending vote's
  extra penalty for negative cash flow, the Stock Picks quality gate and the
  Sector Rotation recovery gate. The two gates also ask for a positive net
  margin, which already counts stock pay as an expense.

New record trades carry `stockPayVersion`, and the Track Record draws a dated
divider (`ACC_RULE_DIMS` key `stockpay`). Kill switch: Owner Settings
`FCF_AFTER_STOCK_PAY` (off = the reported figure in all of them). No AI call. Tests:
`node scripts/picks-smoke.mjs`, `node scripts/reality-checks-smoke.mjs`.

## Missing figures in the AI grader's facts, January 6, 2027

The final grader's message (`buildThesisUserMessage`) read every figure with
`pnum`, and `Number(null)` is 0. So a figure we do not have was told to the
grader as a real zero. Funds had no analyst target and read "analyst target $0
(-100.0% vs spot)"; a company with no P/E read "P/E 0.0"; a stock whose next
report was more than eight days away read "the straddle already implies a ±0.0%
move", because the build only stores that figure in the last eight days.

Since this change a missing figure is left out and a real zero still shows
(`graderFigure`). It covers EPS and revenue growth, analyst target, P/E, beta,
RSI, the 50-day average, the 52-week range, volume, the prior 20-day levels,
open interest and its call/put ratio, the IV percentile and z-score, the IV
changes, the option-implied report move, the run-up into a report (a missing
15-day figure now falls back to the 10-day one), our own sales and EPS
forecast, and a peer report's typical move (`graderContextBuilder`). A name
with every figure reads word for word as before, apart from the report moves
below. The other grader blocks (crowd, credit, tastytrade, news, valuation,
market, engines, history, memory, macro) already left a missing figure out.

The same change prints report moves in percent. The store keeps them as
fractions, and the old text printed a 6.5% option-implied move as "±0.1%" and a
5% run-up into a report as "+0.1%". Both now read right.

The short interest vote follows too (`shortInterestVote`, Owner approved December
23, 2026). FINRA's row carries a share-of-float figure only when Yahoo gives us
the float, and no fund has one. The vote read the missing figure as 0% of float,
so a fund lost a point whenever shorts rose 5% and could never gain one. Now a
missing figure falls back to Yahoo's own share-of-float figure, and with neither
there is no vote. On the December 23 list that is all 13 funds. Eight of them had
lost the point on FINRA's November 30 report, and three to ten (five on average)
on each of the ten reports from July 15. Their grade rises by one point, before
the pillar limit, the option cost and the market adjustment. A grade that crosses
zero can move by a little more or less, but it is too small to trade on either
side. No stock is known to change: Yahoo had the figure for every covered stock
we could check (64 of 71). The build log prints the counts, never the names.

The change must not close a trade by itself. An open trade closes when every
reason it was opened on has gone quiet, and a vote with no figure can't speak. So
`thesisDriverKeys` leaves the short interest reason out of that check while the
name has no figure, as it already does for retired votes.

Switch: Owner Settings `PICKS_GRADER_SKIP_MISSING` (Engine hooks, on by
default; off = the text as before). New record trades carry `gaps` at the end
of the grader context stamp (`2027-01-06-full:...,gaps`), and the Track Record
draws a dated divider. No AI cost: the message gets a little shorter, and saved
grades stay in use for their five hours, so nothing is graded again because of
it. Test: `node scripts/grader-missing-figures-smoke.mjs`.

## ML ranker shadow key, December 4, 2026

Owner decision (ML roadmap R2): build the ML ranker as a shadow signal only.
`lib/ml-ranker.mjs` scores every covered stock (funds left out) with a
150-tree gradient-boosted model, `lib/ml-ranker-model.json`, and appends the
score to the day's shadow block as `mlr` (block field `ml`), before the Top
Picks run, so grades-daily, the run archive and new trades' `entrySnapshot`
carry it and `lib/shadow-research.mjs` measures it on the Evidence board like
every other shadow key. It changes no grade, pick, gate, contract, engine
trade or track record row.

- **Inputs:** 39 numbers per stock from its own daily bars (returns over 1 to
  252 sessions, 12-1 momentum, volatility, distance from its 10/20/50/200-day
  averages, RSI(2) and RSI(14), volume ratios, place in its 20/60/252-day
  range, drop from the 52-week high, trendiness, the opening gap, up days,
  the biggest daily gain, skew, return vs SPY, dollar volume, daily range)
  and four SPY gauges (5- and 21-day return, 20-day volatility, distance
  from the 200-day average). Each stock number is ranked among the names
  scored that day; the SPY gauges stay raw. Bars come from the two-year
  `_patternBars` with a bar still forming dropped, so the score reads the
  last completed session; a name needs 253 bars and SPY's last session.
- **Target and data:** the rank of the stock's return from the next open to
  the close five sessions later, on the backtest bench's S&P 500 members
  (point in time, 2006-2026, weekly samples, ~391,000 rows; delisted members
  mostly lack bars, so the set leans toward survivors).
- **Walk-forward (train on earlier years, test each year 2011-2026):** rank
  IC 0.0235 (t 3.9), above zero in 14 of 16 years, 0.022 / 0.024 in the two
  halves; on Mingstreet's own stocks ranked among themselves 0.018 (t 2.2,
  12 of 16 years). 2025 and 2026 were below zero. Weak, so it stays a shadow
  key until the Evidence board's usual test passes on live data.
- **Score:** `mlr` is the model's output x 100; 0 is the middle of the day's
  names, +5 about five rank points above it.
- **Parity:** the bench trains on a copy of this exact file
  (`bench/search/ml-ranker.mjs`); the model file carries golden days and
  raw-bar cases, and `node scripts/ml-ranker-smoke.mjs` re-scores them here.
  Retraining: `node bench/search/ml-dataset.mjs`, then
  `python3 bench/search/ml-train.py --cfg small` (walk-forward) and
  `--final --out lib/ml-ranker-model.json`, then
  `node bench/search/ml-golden-bars.mjs lib/ml-ranker-model.json`.
- **Cost and switch:** no AI call, no network call, about 30 ms per bake.
  `ML_RANKER=0` (Owner Settings → Research → Measurement) appends nothing.
