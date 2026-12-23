# Self-improving Top Picks loop (November 9, 2026)

The loop turns the Top Picks engine into something that checks itself:
**gather -> estimate -> compare -> diagnose -> test a fix -> change -> repeat.**
At every 11:00 and 15:30 ET Top Picks run it writes down, for every scored
name, a chance that can be proved wrong. Once the moves happen it grades those
chances, finds where the engine is wrong, tests fixes on paper, and (only when
switched on and only inside fixed limits) applies the ones that pass.

The design and its options (ids L, D, S, C, A, K) are the Claude Doc
"Self-improving Top Picks loop: design and options" of November 9, 2026. The
owner asked for all of it, built in four steps, each its own pull request:

| Step | What it adds | Ids | Changes picks? |
|---|---|---|---|
| 1. Measure | prediction ledger, option outcomes, honest odds, scorecard, rule audit | L1-L4 | No |
| 2. Diagnose | input decay, market-type splits, loss patterns, weekly report | D1-D4 | No |
| 3. Challenge | shadow challenger books with a promotion check | C1-C4 | No |
| 4. Adjust | bounded live weights, mutes, the expected-value gate, auto-undo | S1-S4, A2, K1-K4 | Only when switched on |

Steps 1-3 are measurement only. Nothing in them changes a pick, a grade, a
gate or the Track Record. Step 4 ships in **shadow**: it works out what it
would change and shows it, and nothing applies until `SELF_TUNE=on` is set
(a repo variable, or the Owner Settings choice). It was also date-locked until
December 7, 2026; the Owner lifted that lock on 2026-11-16, so `on` now applies
from the next Top Picks run. Nothing switches it on by itself. The loop adds
**no AI call**, no new fetch, no serverless function and no workflow (the
Owner's approve / undo clicks use one more action on the existing
`api/auth/[action].js`).

Rollback: the branch `backup/pre-self-loop-2026-11-09` holds `main` as it was
before step 1 (commit d557b0a). Each step is one squash merge, so `git revert`
of that merge undoes it. The kill switch `LOOP=0` (repo variable, passed by
`daily.yml`) stops the loop on the next build and leaves its files in place.
`SELF_TUNE=off` keeps the measurement running and puts the engine back on its
base settings at the next run.

## Where things live

| Piece | File |
|---|---|
| Prediction ledger, option replay, join to the stock outcomes | `lib/self-loop/ledger.mjs` |
| The count model behind every stated chance, reliability scoring | `lib/self-loop/calibrate.mjs` |
| Scorecard and rule audit | `lib/self-loop/scorecard.mjs` |
| Input decay, market splits, loss patterns, weekly report | `lib/self-loop/diagnose.mjs` |
| Paper challengers, the promotion check | `lib/self-loop/challengers.mjs` |
| Self-tuning: modes, settings, versions, undo, freeze, the Owner's clicks | `lib/self-loop/tune.mjs` |
| Tuning applied to a Top Picks run | `applyLoopTuning`, `structuralVeto` (`loop-ev`), `loopTradeBar` in `scripts/build.mjs` |
| The Owner's approve / decline / undo / restore | `api/auth/[action].js` action `picks-loop` |
| The two bake hooks, the files, the evidence rows | `lib/self-loop/index.mjs` |
| Owner Lab "Loop" tab | `scripts/render/self-loop-client.mjs`, `self-loop-css.mjs` |
| Tests | `scripts/self-loop-smoke.mjs` (`npm run test:self-loop`), `scripts/self-loop-browser.mjs` (`npm run test:self-loop-browser`) |

## Files

Both keys are Owner-only (`lib/premium-keys.mjs`), bake-owned and optional
(`lib/data-ownership.mjs`), never delete-staled.

- `picks-loop-state.json`: the loop's memory. The ledger (one row per scored
  name per run, kept for the newest 90 run days, about 5 MB when full), the
  daily score history (400 days), the run count. Read **before** the bake's
  wipe like every accumulating file. A missing file is a fresh start; a file
  that cannot be read this time skips the loop for that build and leaves the
  stored copy alone; a file that reads but is not loop state starts over.
- `picks-loop.json`: what the Owner Lab Loop tab draws (about 50-100 KB). The
  browser never asks for the state file.
- `picks-loop-control.json` (step 4): the Owner's clicks, one append-only list
  of actions (at most 200). Owner-only and **request-time-owned**
  (`REQUEST_TIME_EXCLUSIVE_KEYS`): only `api/auth/[action].js` writes it, no
  workflow pushes or deletes it, and the bake reads its hydrated copy before
  the wipe. The settings themselves live in the state file under `tune`.

The MCP serves the view as the Owner Lab dataset `quant.loop`.

## Step 1: measure (L1-L4)

### The prediction ledger (L1)

`loopOnRun` runs right after each Top Picks run, after the run archive and the
outcome rows are written. For every scored name it stores:

| Field | Meaning |
|---|---|
| `d`, `et`, `s`, `side` | run date, run time, symbol, call or put (the same key as `picks-outcomes.json`) |
| `tot`, `tot0` | the grade total, and the untuned total (equal unless step 4's live weights moved it) |
| `out`, `ev`, `mk`, `cell`, `ep` | what the run did (`pick:actionable` = opened; `held:<rule>` = shipped as a watch idea, so never traded, with the rule that held it; `gate:<rule>` / `open` / `below-bar`), the AI entry call, market type, Regime Lab cell, event play |
| `bar`, `bar0` | the run's trade bar (with any loop bar) and the bar without the loop bar (the edge governor's, else the base 4) |
| `p5`, `p10`, `p20` | stated chance (percent) the stock moves the trade's way over 5, 10 and 20 sessions |
| `em10`, `im10` | expected 10-session move the trade's way, and the move the options price (ATM IV, one standard deviation) |
| `pTp` | stated chance the planned single option reaches +25% before -50% |
| `pn` | graded rows behind the finest group the estimate came from (0 = the 50% starting point) |
| `c`, `px` | the planned contract `[strike, expiry, mid, iv]` and the run spot |
| `sig`, `pl` | the non-zero signal votes and pillar scores (for step 2's input decay read) |
| `xv` | the stated value of the planned option after costs, in points (for step 3's expected-value challenger) |
| `o` | the modeled option outcome, filled later |

The stock moves are not stored twice: `joinedRows` joins them from
`picks-outcomes.json` (r1/r5/r10/r20, signed to the trade's side).

### The option outcome (L2)

Every full bake replays the planned contract of every ledger row that can be
decided: Black-Scholes at the entry IV on each later daily close, measured
against the same model's value at the run spot (so a gap between the model and
the quoted mid on day one cannot fake an exit), with the record's exits: +25%
take-profit, -50% stop, at most 20 sessions, scored after 3.5 points of
round-trip cost. A close dated today is a partial bar and is skipped. A
contract whose expiry falls before the 20th session settles at intrinsic on
the last close before expiry. A stock split between the run and the outcome
(the run day's adjusted close more than 20% off the stored spot, within 10% of
a whole-number ratio such as 2:1 or 1:10) rescales the run spot and the
contract the same way, in the option replay and in the stock moves
(`splitFactor` in `lib/picks-outcomes.mjs`); a gap that matches no whole
ratio (a 3:2 split, or a 25%+ move on the run day itself) leaves the row
unfilled rather than recording a fake move. This
covers about 170 names a day, picked or not, instead of a few trades a month.
It is a model, not fills; the Track Record stays the real book.

### Honest odds (L3)

Every stated chance comes from a count table, not a fitted curve
(`lib/self-loop/calibrate.mjs`). Resolved rows are counted into four nested
groups: all, grade band (whole points of |total|, 9 = 9 and up), band x side,
band x side x market type. An estimate starts at the coin-flip and is pulled
toward each finer group with 20 pseudo-samples (`SHRINK_K`; 400 for the
stock-direction chances since v3, below), so a group with 5 samples says almost
what its parent says and a group with 300 mostly speaks for itself.

Walk-forward: the model used at a run is fitted only on rows whose run date is
before that day, and it counts rows by their untuned total (`tot0`), so a live
weight change in step 4 cannot grade itself. Until the model holds 200 graded
rows (`MIN_ROWS_FOR_ESTIMATE`) and, since calibration v3, 40 run days with a
resolved outcome (`MIN_DAYS_FOR_ESTIMATE`, `modelLearning`), every chance is
labeled "learning", and the expected-value gate is neither offered nor applied.

**Calibration v3 (2026-12-04 audit).** One market move drives every name on a
run day, so the ~170 rows of a day are not 170 independent tries. Each cell now
also counts its distinct run days per outcome (`d5`, `d10`, `d20`, `dno`), and
the pull toward a cell's own rate weighs those days, never its rows (`effN`).
The stock-direction chances (`p5`, `p10`, `p20`, and `em10`) shrink with
`SHRINK_K_DIR` = 400 day-samples; the option outcome keeps `SHRINK_K` = 20. Why:
the live 5-session chances, built on 18 run days of one falling tape, chased
the last fortnight (stated 15% where 50% happened, 64% where 31% happened;
Brier 0.299 against 0.242 for the base rate). A walk-forward replay on the
bench's 2007-2026 price grades (one run a day, a 90-day ledger, these cells)
showed the same flaw: against the base rate, k 20 by rows lost in 15 of 20
years (5 sessions) and k 20 by days in 10; k 60 in 3, k 200 and k 400 in 0;
a flat 50% in 0. Band, side and market type carry almost no 5 to 20 session
direction, so these chances stay near 50% until months of run days say
otherwise. They are graded only from 2026-12-07 (`DIR_GRADED_FROM`,
`dirGradable`), in the scorecard and the Calibration lab alike.

The option outcome (`pTp`, `ev`) counts a row only once its whole 20-session
window is over by the day the model is used (`optionWindowOver`,
`sessionsBetween` on the NYSE calendar). A row is decided the day it first
touches +25% or -50%, so counting every row decided so far over-weights the
fast outcomes of the newest runs: in the November 2026 slide the quick
take-profits came first and the stops days later, and rows stated near 94%
settled near 36% (audit 2026-11-20). Until the first runs' windows close
(about 2026-12-09 for the 2026-11-10 start) the option odds read the 50%
prior and `ev` 0, so the expected-value gate blocks nothing. The stock moves
(5/10/20 sessions) have fixed windows and need no cut.

The scorecard (`buildScorecard`) grades the chances once the moves are in:

- **Honesty:** Brier score per horizon (the average squared miss; always
  saying 50% scores 0.250) against the base rate's score on the same rows,
  plus ten stated-vs-happened bins. Only estimates with real rows behind them
  count. The option chance (`pTp`) is graded only on rows stated from
  2026-11-20 (`PTP_GRADED_FROM`, calibration v2) whose 20-session window is
  over (`pTpGradable`); the Calibration lab's "Loop: planned option reaches
  +25% before -50%" source uses the same rule. Before the 2026-11-30 audit fix
  both graded every row decided so far, so the old fit's 94-96% chances and
  the early-decided sample read as "said 72%, 49% happened" although the
  model itself had been fixed on 2026-11-20. Expect no graded rows until about
  2026-12-22 (20 sessions after 2026-11-20).
- **Direction:** how often the move went the grade's way (flat moves left
  out), for any lean and for trade-grade names, at 5/10/20 sessions.
- **Rank skill:** the Spearman correlation of the grade total with the move
  across every name in a run, averaged over runs; its t value keeps one date
  per horizon length (the 11:00 and 15:30 runs of a kept date read the same
  moves, so they count once, as their average), so overlapping windows are
  not counted as independent.
- **Size of moves:** realized 10-session move against the implied move, and
  how far off the stated expected move was.
- **Option outcomes:** trade-grade names by side, market type, Regime Lab
  cell, event play, AI entry call, what the run did (opened, held as a watch
  idea, gated, already open, under the bar), and grade band. Trade-grade means
  past that run's own bar (`bar`), so a run where the edge governor or the
  loop raised the bar is read at the raised bar.

### Rule audit (L4)

For every rule that turned a trade-grade name away (`gate:` in the run row,
or `held:` when the name shipped only as a watch idea), the modeled option
result of the names it stopped against the names the run opened. `saved` = let-through average minus stopped average, in points
after costs. With 20+ names on each side a rule reads **paying** (saved over
+2), **costing** (under -2) or no clear effect.

### Evidence board

Rows in the lane "Self-improving loop":

- `loop-honest-odds`: pass when 400+ fitted 10-session estimates beat the base
  rate's Brier score by more than 1%, fail when they score worse.
- `loop-gate-audit`: ready once 20 let-through names have a modeled outcome.
- `loop-challengers` (step 3): see the promotion check below.

### Bake order

1. Before the wipe: `loadLoopState`.
2. Top Picks run (11:00 / 15:30 ET only): archive, outcome rows, control
   draws, then `loopOnRun`.
3. Every full bake, before the evidence board: `loopOnBake` (fill option
   outcomes, prune to 90 run days, score, build the view), then
   `writeLoopFiles`, then the board with the loop rows.

Each step is wrapped so a failure logs a warning and the build goes on; the
loop and the evidence board have separate guards, so one failing never takes
the other down, and a loop step that fails before the outcome rows still runs
from the saved Track Record. A stored `picks-loop-state.json` that does not
parse is left alone and the loop skips the run (nothing overwrites it); to
start over, delete that key from the store. `regen-picks.mjs` does not run the
loop (it is an offline maintenance tool).

## Step 2: diagnose (D1-D4)

`loopOnBake` adds `diagnosis` and `reports` to the view
(`lib/self-loop/diagnose.mjs`). Still measurement only.

### Which inputs still work (D1)

For every input the grade uses (each signal vote, and each pillar score as
`P:f`, `P:t`, `P:m`, `P:n`, `P:iv`, `P:rg`), per run: the Spearman
correlation between the vote (bullish positive; a name with no vote counts
as 0) and the stock's own 5-session move across every name in the run. Read
over the newest 20 sessions, the newest 60 and all of it, plus all of it on
10-session moves. Since 2026-12-22 the move is the adjusted one, from the run
day's close with beta x SPY and the sector peers' average taken out
(`a5` / `a10`, `lib/ic-bar.mjs` `attachAdjustedMoves`; docs/top-picks.md "One
yardstick"), and every average shows its t on dates that do not overlap. A
bake without SPY closes falls back to the raw move and says so
(`diagnosis.move`). Direction, option and honesty reads stay on the move a
trade earns. Status (an early read: 20 sessions hold four independent dates,
so a status only names a paper challenger):

| Status | Rule |
|---|---|
| collecting | under 10 sessions in the newest 20-session window |
| pointing the wrong way | newest 20 average -0.03 or worse, and 35% or fewer runs positive |
| fading | newest 60 average +0.02 or better, newest 20 at or under 0 |
| working | newest 20 average +0.03 or better, and 60% or more runs positive |
| no clear read | anything else |

### Where the engine works (D2)

Direction hit rate (grade 4+), rank skill, Brier against the base rate and
the modeled option average, split by market type at the run and by Regime
Lab cell. Each input's 10-session IC is also read per market type; an input
averaging +0.03 or better in one market type and -0.03 or worse in another
(10+ sessions each) is listed as changing sign with the market.

### How losses happen (D3)

Over trade-grade names with a modeled option result: how the losses ended
(stopped within 3 sessions, stopped later, ran out of time or expired), and
whether the stock went the wrong way or went the trade's way and the option
still lost (time decay, a move too small or too slow). Then every value of
side, market type, cell, event play, AI call, grade band (4-5, 6-7, 8+),
implied move (under 5%, 5-8%, 8-12%, 12%+), what the run did, and the pairs
side x market / side x cell / side x grade, with 15+ names: the setups at
least 3 points worse than the book after costs (and losing at least 1.1x as
often) and the ones at least 3 points better.

### Weekly report (D4)

Written once per week into the state (`reports`, 26 weeks kept, the newest 8
in the view): at the first build after the Friday close (16:00 ET), or at the
next build when that one was missed (a Friday holiday, a failed build), for the
newest finished week. Never before the loop's first run, and never for a week
that ended before the loop started. It
carries the headline reads (10-session Brier and its skill over the base rate,
hit rate at grade 4+, rank skill, option average and win rate), their change
since the last report, and a plain-language "what to look at" list: inputs
pointing the wrong way or fading, inputs that change sign with the market, the
worst setups, rules that cost the book, the shape of the losses, and stated
odds that score worse than the base rate. Each item names the step-3
challenger or step-4 setting it points to; nothing is changed by the report.

## Step 3: challenge (C1-C4)

`loopOnBake` adds `challengers` to the view and keeps the book in the state
(`lib/self-loop/challengers.mjs`). Still measurement only: a challenger is a
paper book, never a change.

### The menu (C1)

A challenger is one small, named change taken from a fixed menu, never searched
for:

| Kind | What it does | Step 4 can apply it live |
|---|---|---|
| `mute` | take one input's vote out of the total | yes (weight 0) |
| `up` | count one input's vote half again | yes (weight 1.5) |
| `bar` | trade bar one point higher, or half a point lower | yes |
| `ev-gate` | take only names whose stated option value after costs is zero or better | yes |
| `rule-off` | switch off one open-pick rule | no, it names the code change |
| `skip` | skip one side in one market type | no, it names the Owner market mode or a code change |
| `add` | add one logged-not-scored shadow input (lib/shadow-signals.mjs) at up to one point, in the direction the Evidence tab measured | no, adding an input to the grade is the owners' call |

The diagnosis picks what to try, in this order: inputs pointing the wrong way
(mute), rules that cost the book (rule-off), the worst side x market setup
(skip), the expected-value gate once the count model is past 200 rows and 40 run days, shadow
inputs whose 10-session rank IC (on the adjusted move) is 0.03 or more over 20+ days with the same
sign in both halves (add, strongest first), inputs that work (up), fading inputs (mute), then the bar one point up and half a
point down. At most **three** run at once and at most **one** new one starts a
week (only on the build that writes the weekly report), so the number of things
tried stays small. The same change is not tried again within 60 sessions of its
end.

An `add` challenger reads the input from the ledger: at each run the ledger
stores every shadow key as a rank score in [-1, 1] among that run's scored
names (`sh`, `shadowRanks` in `lib/self-loop/ledger.mjs`), only on rows within
2.5 points of the bar's reach (`SHADOW_NEAR_BAR`), since a one-point input
cannot move a name further away across it. The challenger adds the score
(flipped when lower is better) to the untuned total; it never flips a side,
and a row without the key stays as the base rules have it.

### Judged forward on the same trades (C2)

A challenger is judged only on runs strictly **after** the run it started at
(its start date and ET time, so an 11:00 start never counts that day's 11:00
run, and a start written by the 16:10 bake counts from the next day), against a
replica of the current rules over the same runs: the same planned contracts, the same
modeled option outcomes, exits and costs (step 1). Both books take one trade
per name and side at a time, as the engine does (no new trade while the last
one is still open). The replica takes the names the run opened; a challenger
starts from those plus the names under the bar (each run's own bar without
the loop bar, `bar0`), re-scores each one
(delta method: muting takes the vote out of the untuned total, `up` adds half
of it again; a re-score that flips the side drops the name), and applies its
own bar, gate or skip.

Two simplifications, both in the challenger's favor and so worth knowing when a
result looks good:

- A below-bar name a challenger lifts over the bar is treated as if it had
  passed every other open-pick rule (those rules were never run on it).
- Votes are added straight to the total; the real grade clamps each pillar at
  ±5, so a mute on a name whose pillar sat at the clamp moves the score less in
  practice than here.

### The promotion check (C3)

The check is made **once** (the one pass rule, `lib/pass-rule.mjs`, 2026-12-23),
on the trades of the challenger's first 126 sessions (`JUDGE_SESSIONS`), 20
sessions later (`SETTLE_SESSIONS`) when the last of them have finished. A
challenger reads **ready** only when all of these hold that day:

| Check | Bar |
|---|---|
| Sessions since the start | 146: 126 judged and 20 to finish |
| Decided trades in its book | 40+ (`MIN_TRADES`) |
| Edge over the replica, after costs | 2+ points a trade (`MIN_EDGE`) |
| Both halves of its time | better than the replica in each |
| The newest fifth (holdout) | better than the replica |
| Best three trades dropped | still better than the replica |
| Costs doubled | its own average still above zero |
| t value of its edge, 5-session blocks | 3 or more, and above the bar for the number of trials |

The t value is Newey-West (one lag), so neighbouring blocks that share open
trades cannot inflate it; it can only come out lower than the plain t. The bar
is a one-sided 5% test split over every challenger ever started (Bonferroni)
and read off Student's t with one degree of freedom fewer than the blocks (a
normal quantile when there are under three): 2.02 with one trial and six
blocks, 3.36 with five trials and six blocks, 2.72 with five trials and twelve
blocks. Trying more things, or judging on fewer blocks, raises the bar; on 126
sessions it goes over 3 from about 17 trials on. Before that day a
challenger that meets every other check at a t of 2.5 reads **watch**, which
decides nothing, and one that is behind after 30 sessions and 40 trades is
dropped early as **no edge**. Until 2026-12-23 the check was made at every build
from session 30 to 60. The ledger keeps 90 run days, so a running challenger
carries its own older trades with it (`kept`, `keepTrades`): the verdict is the
same as on the whole history.

### What passing means (C4)

A ready challenger is a recommendation. The Loop tab lists it under "Passed the
check" with the setting it points to. `mute`, `up`, `bar` and `ev-gate` are the
ones step 4 can apply, only when switched on and only inside its limits; a
`rule-off` or `skip` that passes names the code change or the Owner market mode
to consider, and nothing changes until someone makes it.

The Evidence board gains `loop-challengers`: pass once a challenger passes the
check, collecting while one runs, waiting before the first starts.

## Step 4: adjust (S1-S4, A2, K1-K4)

The only part of the loop that can change a live pick. Everything here is
deterministic, logged and undoable, and it never touches AI spend, live money
or Webull settings, the Track Record, the universe, exits, stops or option
structures.

### Modes (K1)

| `SELF_TUNE` (repo variable) | What happens |
|---|---|
| unset (default) | **shadow**: the weekly step is worked out and shown on the Loop tab as "What it would apply"; nothing reaches a pick |
| `on` (`1`, `true`, `live`) | applies from the next Top Picks run (`LIVE_FLOOR` is 2026-11-16, the day the Owner lifted the earlier December 7 lock; before that date it behaves like shadow) |
| `off` (`0`, `false`) | the base settings, nothing worked out |

`LOOP=0` also turns self-tuning off. Going live starts from the base settings,
not from the shadow path. Turning it on is the Owner's call; nobody sets it as
part of a code change.

### What it can change (S1-S4)

| Id | Change | How | Who decides |
|---|---|---|---|
| S1 | Stated odds on each pick card | the count model's 10-session chance, the option reaching +25% first, and the stated value after costs ("Loop odds" line) | automatic, live only |
| S3 | Input weights | once a week, after the weekly report: an input whose last test proved it drifts toward `1 + 5 x average x n / (n + 60)`, inside 0.5x-1.5x, at most 0.1 a week. A test is 126 sessions, judged once (since 2026-12-23): a per-day rank correlation of 0.03+ with the same sign in both halves, a t of 3+ and a pass of the 10% false-discovery check over every input. That verdict holds until the next test, which reads new sessions only; an input its last test did not prove eases back 0.1 a week, and one whose fourth test (or a later one) did not prove it is not tested again | automatic |
| S4 | Auto-mute | an input whose last test found it at -0.03 or worse with both halves negative, and the same t and false-discovery limits, goes to weight 0; it comes back at 0.5x once a later test no longer says so and both halves of its newest read (40+ sessions) are at or above zero | automatic |
| S2 | Expected-value gate | a name whose stated option value after costs is below zero does not open (gate `loop-ev`); offered once the count model has 200 graded rows over 40 run days, never while it is learning | the Owner |
| C3 | A challenger that passed step 3's check | `mute` (weight 0), `up` (weight 1.5), `bar` (trade bar 3.5-6) or `ev-gate` | the Owner |

A weight works on the vote it already casts: the change to a name's total is
`(weight - 1) x vote`, summed over its signal votes and pillar scores, capped
at **2 points** for all weights together, and it **never flips a side** (a
call that would cross zero stops at zero). A name tuned under the trade bar
loses its side, as an untuned one would. An event play is reviewed after its
event on the untuned grade, so tuning may lower it but never lift it. On the
market-adjustment path the total has no regime pillar, so a `P:rg` weight is
left out there. The tuned total sets the tier and
the order; the trade bar and the AI grader slots read it. A loop bar never
undercuts a bar the edge governor has already raised.

Tuning applies only to the Top Picks decision rows of the 11:00 and 15:30 ET
runs. `grades.json`, LEAPS, the grade research and `regen-picks.mjs` stay on the
untuned grade, so the input measurements are never fed by their own changes.
The count model is fitted on the untuned totals (`tot0`) for the same reason.

### Approvals and versions (A2, K3)

The Loop tab's "Self-tuning" section lists what waits on the Owner with
Approve and Decline, and every kept version with Undo (the one in use) and
Restore (any other). A click is a same-origin POST to
`/api/auth/picks-loop` (`{ act: approve | decline, target }`,
`{ act: undo }`, `{ act: restore, version }`), Owner session with both claims
only, validated before anything is read, appended under the store lease
`picks-loop-control`. The next full build applies every action newer than the
last one it saw. Each click is numbered from the clock (milliseconds), so a
control file that was deleted or reset still produces numbers newer than the
last one the build saw and no click is lost. An approval made in shadow is kept
for when it goes live; a decline is not offered again for 60 sessions; only the
newest approved trade bar is kept (approving one bar drops the others), and
approvals past the newest 40 are pruned. Undo goes back to the version before
the one in use; Undo of a version that was itself an undo brings back what that
undo took away. Restore takes any kept version by number.

Every change is a new version in `tune.versions` (the newest 60 plus v0, the
base), with the date, what changed and who made it (`loop`, `owner`,
`auto-undo`). A new record trade opened while a tuned version is live carries
`loopVersion`, and the Track Record draws a dated divider where it changes.
`rosterMeta.loopTune` on `picks.json` names the version a run used.

### Safety (K2, K4)

- **Auto-undo (K2).** A rolling test over the tuned streak: from the first run
  on settings that differ from the base (date and ET time), every bake while
  tuned settings are in use takes the newest 15 decided trades and compares
  them with what the base rules would have taken over the same span of runs
  (rows past each run's own bar without the loop bar, on their untuned totals,
  including the ones the loop turned away). Trailing by more than 5 points a
  trade reverts to the base settings, and everything that differed is held for
  60 sessions. Because the streak spans versions, the weekly weight steps
  cannot reset the count, and a version that once passed is still tested as
  new trades land. Back on the base settings, the streak ends. One limit: the
  base replay cannot know which cap slots or gates a tuned pick displaced, so
  it compares books, not exact trade-for-trade swaps.
- **Losing-streak freeze (K4).** Six record losses in a row, or the last 20
  record trades averaging under -10%, since tuning went live, freezes new
  self-made changes until it clears. Trading goes on, the Owner's approvals
  still apply, and the market mode stays the Owner's brake.
- **Rollback drill.** With no live plan the overlay returns the same rows
  object, no odds are attached and the bar is the engine's own, so the picks
  are exactly what the base settings choose (`picks.json` gains no loop
  field: `rosterMeta.loopTune` and `rosterMeta.loopVetoed` appear only with a
  live plan); the smoke test checks the same-object return. Only the loop's
  own value gate (`loop-ev`) drops a roster name; every other veto keeps its
  handling from before the loop.

### Bake order

`main()` reads the loop state and the control file before the wipe. Before
the Top Picks run it builds the live plan (`loopLivePlan`: null unless live;
the count model is refitted walk-forward on rows before today), the run uses
it, and `loopOnRun` records both totals. `loopOnBake` then runs the week's
step (`stepTune`) after the challengers and writes `tune` into the view.

## What to expect

The loop's first stated chances are the 50% starting point. Ten-session
outcomes start to land about two weeks after the first run, the model crosses
200 graded rows within a few more days, and the honesty test needs 400 graded
estimates (roughly three to four weeks of runs). The early look at direction
skill is November 23 and the full test December 7, as already planned.
The first challenger can start with the first weekly report, and none can read
ready before 146 sessions (about seven months) after it started. Better-calibrated
odds do not by themselves mean more winners: the loop's job is to say how good
the engine is, honestly, and to find the parts worth changing. Self-tuning
goes live only when the Owner switches it on (the December 7 date lock was
lifted on 2026-11-16). A weight moves only for an input proven (the bar in
S3 above, on the move after market and sector) on
126 sessions, which the ledger reaches around mid-May 2027, so until then the
only live changes possible are the Owner's
approvals (the value gate, a passed challenger) and the odds on the cards. The
day-by-day rank correlations are kept past the ledger's 90 run days in
`inputDays` (170 days) for this.
