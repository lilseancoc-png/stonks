# Strategy engines

Ten rules-only paper engines run beside Top Picks: seven signal engines (the
first six, plus Downside puts since 2026-11-20) and three core engines (Trend
follower and Momentum basket since 2026-11-17, the Multi-asset rotation since
2026-11-20). Each has its own idea, its own data and its own track record. The
signal engines score their own setups 0 to 100 and trade options, and risk-sized
shares on the slow call setups, in the one Webull paper account that Top Picks
uses. The core engines hold long-only shares picked at a monthly check, bought
as stock in the same Webull paper account since 2026-11-19 (the Webull stock
order range applies there, so a lot under its minimum is bought larger at
Webull than on the record). The Allocator (2026-11-17) reads every signal
setup's record in today's market type; see [Allocator](#allocator-2026-11-17).
Paper tracking starts 2026-11-16.

None of them makes an AI call or a network request, and none can read or
change a Top Pick, a grade, a gate or the Top Picks Track Record. Top Picks
stays the flagship; the engines are the test bed.

Code: `lib/engines/`. Page: **Strategy engines** (`?tab=engines`, Owner ·
Ideas; `scripts/render/engines-client.mjs`). The engines have their own page
since 2026-11-16, so Top picks and the Top Picks track record show Top Picks
only. Since 2026-11-19 (owner) Open picks lists every open trade in the Webull
paper account: the Top Picks trades, then a "Strategy engine trades" table
(engine, trial and test trades, each with the engine that made it and a Webull
column from `/api/auth/webull-mirror?scope=all`), then any trade still working
at Webull after its record closed (`engOpenPicksHtml`, `opLoadWebull`,
`opWebullOnly` in `engines-client.mjs`). Nothing there changes a record. `?tab=engines&engine=<id>&ev=<view>` opens one engine and view, and an
old `?tab=picks&engine=...` link lands on the new page. The All engines tab
holds the side-by-side scorecards, one running-total chart with a line per
engine that has closed trades (each engine flat at 0 until its first close),
and one table of every engine's open trades (sortable; "Held by" shows a
contract another engine or Top Picks already holds). Tests: `node scripts/engines-smoke.mjs`,
`node scripts/engines-mirror-smoke.mjs` and `node scripts/engines-browser.mjs`;
all three run in the Update checker CI job (no npm scripts, on purpose).

A Fundamentals trade's reasons read "Ranked 3 of 69 stocks with full data":
the count is the ranked stocks (covered stocks with a beat record, no funds),
not all 85 covered names.

## The engines

| Engine | Tag | Trades | Idea | Contract | Exits | Slots |
|---|---|---|---|---|---|---|
| Earnings & events | ERN | stocks | Drift after a real earnings surprise; the run-in before a report for stocks that usually climb into it (always closed before the report) | 21-60 days, 0.55 delta | +30% / -40%, 10 sessions | 5 |
| Macro | MAC | SPY, QQQ, IWM, TLT, GLD, EWY, KWEB | Rates, the dollar, financial conditions, the VIX curve, and the reaction to Fed, CPI and jobs days | 21-70 days, 0.50 delta | +30% / -40%, 12 sessions | 3 |
| Technicals | TEC | every covered name | Price and volume only: trend pullbacks, range breakouts and breakdowns, squeeze breaks | 30-90 days, 0.70 delta | +30% / -40%, 15 sessions | 5 |
| Fundamentals | FUN | stocks | One standing rank of every covered stock on earnings power, quality and price; calls on the best, puts on the worst, swapped only when a holding leaves its third | 75-200 days, 0.62 delta | +50% / -40%, 60 sessions, or the stock leaves its third of the rank | 8 (3 calls, 5 puts; 5 with 2 puts before 2026-11-20) |
| Flow & positioning | FLO | every covered name | One-sided signed option flow (trades bought vs sold, in delta dollars; since 2026-11-16), gamma set-ups near a call wall (sold at 3 ATR, not at the wall, since 2026-12-22), short squeezes | 14-50 days, 0.50 delta | +35% / -40%, 7 sessions | 4 |
| Reversion | REV | every covered name | Washouts in long-term uptrends, spikes in long-term downtrends, capitulation days | 14-45 days, 0.60 delta | +30% / -35%, 5 sessions | 4 |
| Downside puts | DWN | stocks | Puts only, only while the Top Picks market tape reads risk-off or severe: stocks that just lost their 200-day (falling 50-day, weaker than SPY over three months), scored up by the bubble tracker, hikes priced and a souring news spike (live test since 2026-11-20) | 30-70 days, 0.50 delta | +50% / -40%, 20 sessions, or a close 0.5 ATR back over the 200-day | 4 |
| Trend follower | TRD | SPY, QQQ, TLT | Core: at each monthly check, the stronger of SPY and QQQ over 12 months if it beat T-bills, else TLT if it beat T-bills, else cash | $50,000 of shares | Swapped at the monthly check only | 1 |
| Momentum basket | MOM | every covered stock | Core: the ten strongest by 12-1 momentum, equal weight; TLT with the basket's money while SPY closes a month under its 10-month average | $3,000 of shares each ($30,000 of TLT) | Swapped at the monthly check only | 10 |

The registry is `lib/engines/config.mjs` (`ENGINES`): every setup, its
plain-language trigger, the entry bar and its limits, the exits and the
contract window. The rule code is `lib/engines/signals.mjs`.

### Core engines: Trend follower and Momentum basket (2026-11-17)

The owner's plan for beating the S&P 500 is a long-only stock core that
follows trend and momentum, with the signal engines as a smaller timed
options sleeve. The two core engines are that core, built from the rules that
beat holding the S&P 500 in the 1972-2026 and 2006-2026 research
(`engines/beat-sp500-2026-11-17` in the project files). Code:
`lib/engines/core.mjs`.

- **Monthly check.** Both read month-end closes (`monthEnds` in
  `features.mjs`, on each view as `view.mo`; a bar counts as a month-end once
  a later month has started). The target is fixed from one month-end to the
  next (`standCore`, "standing" like the Fundamentals rank), so a day's quote
  cannot reshuffle the book. A holding closes only as `rotate` ("swapped at
  the monthly check") when the next check drops it (`thesisCheck`). No stops,
  no targets, no time limit, no learning, no cooldown.
- **When the month's last close is late (2027-01-02).** The target used to be
  read once a month from whatever closes the first run had, so a run that got
  the bars late fixed the whole month on the day before the last. It is read
  again in the same month when a later month-end close has come (`asOf`) or
  when a fund that had none, or an older one than SPY's, has caught up
  (`reads.missing`, `reads.late`); never with older closes. With no QQQ
  history, the Momentum basket keeps the target it has instead of skipping its
  sector switch and buying ten stocks for the month.
- **Trend follower (TRD).** Compares SPY's and QQQ's 12-month returns and
  holds the stronger if it beat T-bills; otherwise TLT if TLT beat T-bills;
  otherwise nothing. T-bills = the average fed funds rate over the 12 months
  (`ctx.macro.cash12`). One $50,000 lot.
- **Momentum basket (MOM).** Ranks the covered stocks (needs 20 or more) by
  the rise from 12 months ago to 1 month ago and owns the ten strongest at
  $3,000 each. While SPY's month-end close is under its 10-month average it
  owns $30,000 of TLT instead (nothing when TLT also trails T-bills).
- **Book.** Core trades are exempt from the book's per-run cap and from the
  Allocator, buy shares only, and (since 2026-11-19) are bought as stock in
  the Webull paper account at the record's share count. The
  page shows each core engine as a portfolio: the holdings, the last monthly
  checks, the ranked list (Momentum), and dollars since its first trade
  against the same dollars in SPY bought that day (`coreBench`). The dollars
  put in are the most the engine held at once at entry cost (`corePeakUsd`,
  2026-12-11; the lot size times the holdings before a first holding). The
  All engines tab counts a signal engine's open trades that hold a slot
  against its slots; shares twins and paper trials are listed under it.
- **History score.** A $1 portfolio that follows the holdings at each open
  and close, idle money earning fed funds, 0.1% costs a round trip, against
  SPY bought the same day (`coreMark` in `backtest.mjs`).

### Real option prices for later history tests (2026-11-19)

The Webull daily data runner (`docs/webull-data.md`) now saves a daily snapshot
of every covered name's option quotes and the daily bars of each contract after
it expires. `scripts/webull-options-export.mjs` writes them as research-kit
files in the same row shape as the DoltHub history pull. Nothing in
`lib/engines/backtest.mjs` reads them yet; using them in place of the
model price is a later step.

### Shares for the slow setups (rules 2, 2026-11-17)

The 1971-2026 history test split every trade into idea, timing and contract.
For most call setups the idea was right more often than not, but the stock
moved too little in the holding time for a 0.5-0.7 delta option to beat its
own decay and spread. Those setups now buy stock on their call side
(`calls: "shares"` in the registry; `instrumentFor`):

| Engine | Buys shares | Stays on options |
|---|---|---|
| Technicals | trend pullback, range breakout | squeeze, every put |
| Reversion | capitulation day | washout in an uptrend, every put |
| Earnings | post-earnings drift (calls) | run-in, drift puts |
| Flow | aggressive flow (bullish), gamma set-up, short squeeze | bearish flow (puts) |
| Macro | gold with yields and the dollar, dollar against Asia funds (both still on shadow) | conditions easing, yields falling, event drift, every put |
| Fundamentals | rank-top (since 2026-11-28, the quantamental pack) | rank-bottom puts |

A share trade (`sharesContract` in `contracts.mjs`, `BOOK.shares*`):

- $5,000 of stock at the run's price (the same 11:00 and 15:30 ET runs), whole
  shares; a share dearer than $5,000 is not bought.
- Marked at the stock price. Its result (`optionPnlPct`, kept as the field
  name) is the stock move less 0.1% a round trip.
- Exits: the setup's own stock stop or 2 ATR under the entry, whichever is
  higher; the setup's own target or 3 ATR over it, whichever is lower; the
  setup's thesis and event exits; 20 sessions at most. No premium take-profit
  or stop, and no expiry.
- Long only. A put is always an option: the engines never short stock.
- Trade ID marked `S` (`TEC:AAPL-S-11/17/26-11:00`), "Shares" badge on the
  page, `instrument: "shares"` on the page file.
- Scored apart: each engine's `stats` are its option trades, `sharesStats` its
  share trades (% of the share price), and the totals the same way. Learning
  counts a share result 5x (`LEARN.sharesScale`, about the leverage of the
  engines' options) so its thresholds mean the same thing; its change notes
  say so.
- Bought as stock in the Webull paper account since 2026-11-19 (the record's
  whole-share count, moved inside the Owner's $10,000 to $250,000 stock order
  range, long only; Owner Settings `WEBULL_SHARES` off leaves them
  on the record only, as before). Share trades opened before share orders went
  live (`sharesGoLiveIso`) are never bought late. The same-contract rule does
  not apply: each engine buys its own shares. See docs/webull-paper-controls.md.

`ENGINES_SHARES=0` (Owner Settings → Data & desks → "Engines buy shares
for slow setups"; there is no repo variable, so the daily workflow is
unchanged) puts every setup back on calls; open share trades still run to
their exits.

Macro's "VIX curve back to normal" setup (SPY calls) was dropped the same day:
it lost 11.6% a trade over 128 trades in the 1971-2026 test. It stays in the
registry as retired so old shadow rows keep their label.

### Money-leak fixes (rules 3, 2026-11-17)

The owner asked where the signal engines lose money. Every 2007-2026 history
trade was replayed with other entries, exits, contracts and stops, and each
candidate fix was then checked again inside the whole book: the full history
re-run with that one fix switched off, so a trade held longer blocks the next
one the way it does live. Five changes went in (rules 3 on every signal
engine, one logged rules change each):

| Fix | What changed | Full book, as the engine runs | Switch (Owner Settings → Data & desks) |
|---|---|---|---|
| Retire two put setups | Reversion's spike-in-a-downtrend fade and Technicals' range breakdown open nothing (they stay in the registry as `retired`, so old trades keep their labels and checks) | Reversion $72,000 → $136,700, Technicals $49,900 → $52,500 | `ENGINES_FIX_RETIRE_PUTS` |
| Washout-bounce calls | Reversion's `oversold-bounce` buys calls of about 0.3 delta, 14 to 35 days out (ideal 21), with a -60% stop (`contract` and `exits` on the setup; `contractFor` / `exitsFor` in `config.mjs`) | +0.8% → +7.7% a trade (981 → 884 trades), ahead in both halves | `ENGINES_FIX_BOUNCE` |
| $2,000 of premium | Each option trade records the number of contracts nearest $2,000 (`optionQty`, at least one; `qty` on the contract, `positionUsd` / `tradeUsd` count it). Percent results are unchanged; the dollar totals now weigh every trade about the same. Since 2026-11-19 the Webull paper account buys the same `qty` (capped at 10; one contract for trades opened before 2026-11-17) | Dollars only | `ENGINES_FIX_SIZE` |
| Technicals share stop | Share trades stop 3 ATR under the entry instead of at the setup's own tighter stop or 2 ATR (`sharesStopAtr: 3`, `sharesOwnStop: false` on the engine) | +0.5% → +0.9% a trade on 1,158 share trades | `ENGINES_FIX_TEC_SHARES` |
| Live against the test | Each engine's Track record tab shows every setup's live record under the current rules beside the same setup in the history test (`liveVsHistory`, read once a setup has 10 closed trades: in line within 5 points, else ahead or behind). Macro setups whose test gain came mostly from the option price model are marked | Page only | None |

Not made: **no take-profit on Macro's yields-falling TLT calls.** Trade by
trade it looked far better (+29.3% against +11.8% on the same 115 entries),
but in the full book each call sat up to 12 sessions and blocked the next TLT
signal: 72 trades and $17,356 against 115 and $27,060. The owner chose to keep
the +30% take-profit (2026-11-17). Lesson kept for later fixes: score a rule
change inside the book, never on a fixed list of trades.

The bounce's -60% stop is the least settled part: with every setup trading the
engine's -35% stop did a little better, as the engine runs the -60% did, and
no stop beat both in both runs (not adopted: more fitting to the same history).

Each switch is on by default; off puts that part back for new trades only
(open trades keep the exits and size they opened with). `engineSpecs(fixes)`
builds the registry with some fixes off and the rules note rewritten to list
only the fixes on; switching one off or back on is logged as a rules change
on the engines it reaches (`rules.key` / `rules.switchNote`, `adoptRules`), so
the record and the live-against-test table split there, and each new trade
carries `fixesOff` with the switched-off fixes that reach its engine. An
engine still on its first rules gets the rules 2 and rules 3 notes in one
change (`rules.before`). The page's All engines tab lists the fixes with their
state; the Setups and learning tab lists every hand-made rules step. These
fixes were picked from the same history they are scored on, so the live
record is the real test.

### Paper trials (rules 4 on Reversion and Macro, 2026-11-19)

A paper trial is a setup the history test did not prove but that may do
better live. It runs on paper beside the engine, labeled unproven, behind its
own switch, so the live record can decide. Both come from the
2026-11-19 strategy test series (553 variants tried on 2007-2026 bars with
real Cboe implied volatility; no idea cleared the trials-adjusted bar of
t 3.9):

| Trial | Rule | What the history showed | Switch (Owner Settings → Data & desks) |
|---|---|---|---|
| RSI(2) dip in an uptrend (`rsi2-dip`, Reversion) | Above the 200-day with a 2-day RSI under 5. Buys $5,000 of stock (never options: calls on these dips lost money on real option prices) and sells on a close back above the 5-day average, after 10 sessions, or at the usual 2 ATR stop / 3 ATR target | +0.62% a trade, t 3.0 against random days in the same names and t 5.1 against SPY, alike in 2007-16 and 2017-26; weak on sector funds (+0.21%). Through the engine code: 2,439 trades, +0.4%, 64% wins, at or above zero in 18 of 20 years (2008 and 2018 lost) | `ENGINES_TRIAL_RSI2_DIP` |
| Index funds after extreme fear (`fear-index`, Macro) | The day after CNN Fear & Greed first closes under 25 (the last two daily closes before the run, from `fear-greed-history.json`, read by `fearReading` in `macro.mjs`; none older than 5 days), buys $5,000 each of SPY, QQQ and IWM and holds them 20 sessions with no stop or target (`levels: false`), as tested | Through the engine code on our rebuild of Fear & Greed (entry at the next open, `--fg <file>` on the history test, version 4): 216 trades, +1.0% a trade, 63% wins; by period 2008 -1.4%, 2009-12 +0.2%, 2013-17 +2.5%, 2018-19 +2.2%, 2020 -2.9%, 2021 +3.4%, 2022 -2.4%, 2023-24 +5.2%. The first numbers quoted for it (+1.26% over 162 trades, -0.06% / +2.49% by half, and 162 trades at +1.3% through the engine code) read the rebuild file's third column, the VIX, as the score (fixed 2026-11-19 in the merge with #873: the history test reads the second column). Unproven; the owner asked for it on paper (2026-11-19) | `ENGINES_TRIAL_FEAR_INDEX` |

In the engine's own history test (`research/engines/results/latest.json`,
version 3, and version 4 since the merge with #873) each trial is scored
apart and set against 20 books of random $5,000 lots in the names it traded,
each lot held no longer than a real trial trade drawn beside it and with the
same exits. The edge is small: +0.1 points a trade for the RSI(2) dip (2,412
trades, it beat 60 to 75% of the books; 27 fewer than before #873 because it
now leaves a stock the extreme-fear test holds) and +0.1 for index fear on
the Fear & Greed score (65 to 70%). Before version 3 every random share lot rode up to 20
sessions, which made short holds look worse than random; the engines' own
share setups now use matched holds too.

How a trial is kept apart (`trial: true` on the setup, `trial` on each trade):

- **Own slots.** Each trial has its own open trades and new ones a run (RSI(2): 4 and 2; index fear: 3 and 3),
  outside the engine's slots, the per-run cap of five and `bestPerSymbol`, so
  it never takes a place from a proven setup (the history test's option lines
  are unchanged with either trial on). It is offered after every engine's own
  turn.
- **No learning, no Allocator.** Its closes are not fed to the engine's
  learning or the Allocator, a loss starts no cooldown, and the Allocator
  never reads, sizes or holds back a trial, so an unproven rule cannot pause,
  mute or reweight a proven one.
- **Scored apart.** `engineStats` puts trial trades in their own `trials`
  block (live and in the history test), so they never move an engine's
  option or share numbers. The page shows a Paper trial badge on the trade,
  setup and live-against-test rows, a "Paper trials" section on each
  engine's record, and "Paper trials in this test" on its history tab.
- **Shares only.** With `ENGINES_SHARES=0` it opens nothing.
- **Rules version.** Turning a trial on or off is a rules change on its
  engine (`trialRules`, rules 4 with it on), so the record splits there.
  Off marks the setup `retired` for new trades; open trial trades run to
  their exits.
- **Webull.** Since #869 the mirror buys engine share trades as stock, so a
  trial's trades reach the paper account like any engine share trade
  (`ENGINES_MIRROR=0` stops new ones).

The RSI(2) trial survived a test on the same history it came from, and the
stocks are today's names (survivor bias). The index-fear trial did not pass
at all; the live CNN index also differs from the rebuild it was tested on
(six of CNN's seven parts, no put/call history). The live record is the
real test for both. A 10-day-average exit for the RSI(2) trial is not run
beside it: it can be read later from each trade's entry and the daily bars.

### Honest paper trades (rules 4, rules 5 on Reversion and Macro, 2026-11-19)

The owner asked for a paper record a real trader would recognise: fills a
broker would give, a size that depends on the risk and on how good the setup
looks, and the losing option setups moved to shares. Six changes went in,
one logged rules change on every signal engine: rules 4 on Earnings,
Technicals, Fundamentals and Flow, and rules 5 on Reversion and Macro, where
the paper trials above are rules 4 (`fixRules` builds rules 3, then
`trialRules`, then this step, so each gets its own dated divider). Each is an
Owner Settings switch (Data & desks → Strategy engines), on by default; off
puts that part back for new trades only (open trades keep the fill basis, size
and exits they opened with), and a flip is logged as a rules change on the
engines it reaches, like the rules 3 fixes (`ENGINE_FIXES` entries with
`step: 4`).

| Change | What changed | Switch |
|---|---|---|
| Fill basis | A new option trade books the **ask going in and the bid coming out** (`entryFill`, `exitFill`, `basis: "bid"`, or `"est"` = the mark less half the spread the contract had at entry when the chain has no two-sided quote). Stops and targets still fire on the mid; only the booked result changes. The page shows "booked: ask → bid" beside the mid result | `ENGINES_FILL_BASIS` |
| Risk sizing | Each trade risks about `ENGINES_RISK_USD` (default $2,000, 500 to 10,000). An option expiring within 30 days (`BOOK.riskWholeDte`) risks its whole premium, a longer one premium × its stop × 1.25 (`riskStopPad`); 1 to 10 contracts (`riskMaxQty`; 1 to 25 since 2026-11-20, see "Contract cap" below). A contract costing over 2× the budget (`riskSkipX`) is not bought: the call side buys shares instead, a put is skipped. A share trade risks entry minus stop per share, at most $25,000 of stock (`sharesMaxUsd`). Every trade stores `qty` and `flatQty` (`shares` / `flatShares`) and a `size` object with the arithmetic. Off = the rules 3 sizing (about $2,000 of premium, or one contract with `ENGINES_FIX_SIZE=0`; $5,000 share lots) | `ENGINES_RISK_SIZE`, `ENGINES_RISK_USD` |
| Conviction multiplier | The risk size times a multiplier, 0.5× to 2× (`BOOK.convMin` / `convMax`), the product of small parts in `SIZE_WEIGHTS`: the score over the engine's entry bar (0.85× at the bar to 1.25× at 20+ points over), the Allocator's read (held back 0.75×, size 1.5×+ 1.15×, 0.5× or less 0.85×), option IV against the stock's own history (cheap 1.15×, rich 0.85×, very rich 0.75×), the spread (over 8% of the mid 0.9×, over 12% 0.8×), the name already open in another engine or Top Picks 0.75×, two or more open trades in its sector group 0.85×. Each trade shows its parts (`convictionRead`, `size.parts`). Off = the flat risk size | `ENGINES_SIZE_MULTIPLIER` |
| Instrument per engine | Each signal engine can buy options, shares on the up side (puts stay options: the engines never short stock) or both (an option trade plus a shares twin, scored apart) | `ENGINES_INSTRUMENT_EARNINGS`, `_MACRO`, `_TECHNICALS`, `_FUNDAMENTALS`, `_FLOW`, `_REVERSION` (default = the registry) |
| Technicals shares only | Technicals' squeeze calls buy shares, and its squeeze puts and rally fade are retired (they stay in the registry so old trades keep their labels) | `ENGINES_TEC_SHARES_ONLY` |
| Crash stand-aside | Reversion's washout bounce (`oversold-bounce`, `crashStand: true`) stands aside when the prior five sessions held a one-day drop of 7% or more (`BOOK.crashDrop`, feature `worst5`); listed under Now with the reason | `ENGINES_CRASH_STANDASIDE` |
| Extreme-fear bounce test | Reversion's `fear-bounce` (`test: true`): the same washout, only while CNN's fear and greed reading is under 25 (`BOOK.fearBelow`; a reading over 3 days old or marked stale is ignored, `fearRead`), with the crash stand-aside built in. Buys one call of about 0.3 delta 14 to 35 days out (fixed at one contract) plus a shares twin, and never takes a contract another trade holds (`avoid`), so the Webull paper account fills it on its own. Labelled Test on the page; test trades never move learning or the Allocator hold-back | `ENGINES_FEAR_BOUNCE` |

How it sits with the paper trials and the Owner controls (merged
2026-11-19):

- **Owner controls first.** In `consider()` Stop new trades and Avoid run
  before the extreme-fear pool, the shares twin and the sizing, so they hold
  every new trade (a twin and an `-XF` trade included, never shadowed). The
  risk dial's bar change applies to the fear test like any setup, and its
  size (half or 1.5x) multiplies the risk size of the option trade and of its
  shares twin; an account limit is checked on the option trade, then on the
  twin with the option already counted (a twin a limit stops is not opened,
  the option trade stands). The twin counts as a new trade for the
  new-trades-a-day limit.
- **No double opens.** A paper trial is counted in no pool, slot or run
  limit of the engine's own setups (#870's rule), and the extreme-fear test
  and the RSI(2) dip trial, both on Reversion, never hold the same stock:
  whichever opened first keeps it (the fear test runs in the engine's turn,
  the trials after every engine). The two fear rules firing on the same
  reading is intended: the fear bounce buys a washed-out stock (option plus
  shares) on CNN's current reading, the index-fear trial buys SPY, QQQ and
  IWM shares on Macro the day after the first close under 25.
- **Sizing.** A paper trial keeps its tested $5,000 lot: risk sizing and the
  conviction multiplier do not reach it (the dial and the account limits do).

**The Webull paper account buys each trade's size** (since #869, 2026-11-19):
an option trade sends its record `qty` (1 to 10, the same cap as risk
sizing; 1 to 25 since 2026-11-20) and a share trade its whole-share count, so risk sizing and the
conviction multiplier reach the paper account (Owner Settings `WEBULL_QTY` /
`WEBULL_SHARES` turn that off). The fill basis stays on the engine record:
Webull fills at its own prices, and the mirror's exit ladder starts from the
model mid (`markPnlPct`), not the booked bid.

History test (`node scripts/engines-backtest.mjs --long <dir> --fg <fear and
greed file>`, 2007-2026, modeled option prices, version `engines-backtest-4`;
figures below are the shadow-start-held-back run, learning off, with the
research kit's fear and greed rebuild):

- With every rules 4 switch off (`--off fillBasis,riskSize,conviction,tecShares,crashStand,fearBounce`)
  the merged code reproduces main's committed result (rules 3 plus the paper
  trials) exactly, apart from the fields this change adds (`flatUsd`, share
  splits by environment), when it is given the same fear input main's run
  used (see the index-fear note under Paper trials).
- At the old sizing (`--sizing premium`), the rule changes take the option book
  from $124,398 (1,754 trades) to $205,194 (1,590): Reversion 1,029 → 1,039
  trades, +5.3% → +9.2% a trade (the crash stand-aside, and the fear test's
  126 calls at +19.4%), Technicals options to none and 1,600 share trades at
  +1.1%. Side effect: capitulation shares now get through on some crash days.
- Those numbers ran on the 85 names covered before the wide tier (#875). The
  committed result (`research/engines/results/latest.json`, re-run
  2026-11-19 on the 80 tracked names, risk sizing, `--fg` from the research
  kit) reads: Technicals 1,600 share trades at +1.3% a trade, Reversion 1,024
  option trades at +9.6% and 242 share trades at +0.1%, Macro 551 option
  trades at +1.4%, the Momentum basket 540 swaps (11.4% a lot), the Trend
  follower unchanged (33 swaps).
- Risk sizing changes dollar weights, not percent results: options $82,600
  (flat size $79,526, so the multiplier adds about 4%), shares $337K (lots up
  to $25,000 of stock against the old $5,000). The option total falls because
  cheap contracts are capped at 10 and counts round down. By half the
  multiplier is a wash (whole book, learning off: about -1% in 2007-2016, +1%
  in 2017-2026), so it is shown as how a trader would size, with the flat
  result beside it, not as an edge. A $5,000 budget lowers the option total:
  dear contracts get more weight and Macro's dear calls lose.
- The fear test, on a rebuilt fear and greed series (`--fg FILE`): calls 126
  trades at +19.4% a trade on modeled prices, shares twins 172 at +0.2% (fewer
  than before the merge with #870: it now leaves a stock the RSI(2) dip trial
  holds). On
  real implied volatility (Cboe indexes, the 2026-11-19 research) the same
  calls lost 9.3% a trade, which is why it is a labelled test.
- On real implied volatility (Cboe's indexes, a stand-in for names without
  one; learning off) the option book still loses: rules 3 lost 2.2% a trade
  (1,793 trades), rules 4 loses 1.4% a trade (1,519 trades; Reversion -2.7%
  to -1.4%, Technicals' losing options gone). Share trades hold at +1.1% a
  trade either way. The engines' option edge is not proven; the paper record
  is the test.
- The fill basis is not in the history test (the modeled prices have no bid
  or ask; the 3.5% round-trip cost stands in for the spread).

Rerun flags: `--sizing risk|premium|one`, `--budget N`, `--conviction 0`,
`--off <ids>` (`ENGINE_FIXES` ids), `--inst engine=options|shares|both`,
`--fg FILE` (`[date, score, vix]` rows: the score is the second column), `--cost N`, `--iv-ratio N`. Each result lists
`sizing` and the changed `assumptions`, and carries `flatUsd` (the same trades
at the flat size).

Not built (owner, 2026-11-19): fear-state sizing, adding to losing option
trades, black-swan hedges. No leverage and no shorting in any mode.

How they differ from Top Picks, on purpose:

- **No shared grade.** Top Picks sums four pillars into one score. Each engine
  reads only its own kind of evidence and scores a named setup from 0 to 100.
- **No AI.** Top Picks has an AI final grader. The engines are rules only.
- **Singles only, different contracts.** One long call or put (about $2,000
  of premium since 2026-11-17; the Webull paper account buys the same
  `qty`, 1 to 10 since 2026-11-19 and 1 to 25 since 2026-11-20), or
  $5,000 of stock for the slow call setups above. Each engine has its own
  expiry window and delta, and a setup may carry its own (the washout bounce).
- **Different exits.** Each engine has its own take-profit, stop and time
  limit; some setups carry their own (see the table on the page). Technical
  and reversion trades also carry a stock stop or target.
- **Different universe.** Macro trades funds only; Earnings and Fundamentals
  trade single stocks only.
- **Not all of them use a score and a bar.** Fundamentals enters by rank (see
  below). The engines may each use the system that fits their idea (owner,
  2026-11-16).

### Contract cap (rules 5, rules 6 on Reversion and Macro, 2026-11-20)

Owner, 2026-11-20: "both to 25 and we can raise or lower in owner settings".
The point is to see whether the engine sizes well on its own. Under risk
sizing the cap of 10 set the size of about two option trades in three, so
the conviction multiplier could rarely move it.

- **The cap.** A risk-sized option trade buys 1 contract up to
  `ENGINES_MAX_QTY` (Owner Settings → Data & desks, 1 to 200, default 200
  since 2026-11-23, 25 before;
  `BOOK.riskMaxQty`, `normalizeMaxQty`, read by `engineSwitches` into
  `sizing.maxQty`). The Riskier dial stops at the same cap (`scaleContract`
  in `lib/owner-controls.mjs`). Shares are unchanged (at most $25,000).
- **Rules step.** A cap other than the old 10 is the next rules number on
  every signal engine, dated 2026-11-20 (`capRules` in `config.mjs`); the cap
  is in the rules `key` (`|cap:N`), so changing it in Owner Settings later is
  logged as a rule change and the record splits there. Set back to 10, the
  rules stay on the honest-paper step with a key that says so.
- **Why a trade got its size.** Each new option trade's `size` keeps `cap`,
  `wantQty` (what the budget and the multiplier asked for) and `capped` (the
  cap, not the budget, set it); the trade's Size line says "at the cap" and
  the arithmetic names the cap.
- **Does bigger size do better?** The engines page splits closed risk-sized
  trades by the multiplier (sized down under 0.9x, about flat, sized up over
  1.1x) and option trades by contracts bought (1-2, 3-5, 6-10, 11-17, 18-25),
  each with its win rate, average result in % and dollars
  (`sizingCompare` → `buckets`). It reads "helps" or "hurts" only once both
  the sized-up and the sized-down groups have `SIZE_READ_MIN` (200) closed
  trades. It was 20 until 2026-12-23: option results are so spread out that 20
  a side names a winner by luck, and about 180 a side give even odds of seeing
  a real gap of 10 points. Labeled tests (one contract) are left out.
- **Top Picks at Webull** have their own cap, `WEBULL_PICKS_MAX_QTY` (Owner
  Settings → Account limits, 1 to 200, default 200 since 2026-11-23; a Vercel
  value wins), held under `WEBULL_PICKS_MAX_PREMIUM_USD` ($200,000) and, for
  a put, `WEBULL_PICKS_PUT_MAX_QTY` (100) / `WEBULL_PICKS_PUT_MAX_PREMIUM_USD`
  ($100,000), and the mirror never sends more than `MIRROR_MAX_QTY` (200). An engine trade at
  Webull follows its record. See docs/webull-paper-controls.md.

History test, 2007-2026, the 1,265 closed option trades of the learning-on
run, modeled option prices (optimistic: on real implied volatility the option
book loses money), same trades and same % results at both caps:

| | Cap 10 | Cap 25 |
|---|---|---|
| Trades the cap sized | 836 (66%) | 344 (27%) |
| Average contracts, sized down / sized up | 8.4 / 8.7 | 14.3 / 16.8 |
| Option dollars at the size taken | $92,173 | $136,882 |
| Same trades at the flat size | $81,508 | $151,743 |
| What the multiplier added | +$10,664 | −$14,861 |
| Worst single trade | −$2,110 | −$2,531 |

With the room to act, the multiplier sized up the wrong trades: sized-up
trades averaged +4.8% against +7.1% for sized-down ones (194 against 742),
in both halves (2007-2016: +2.7% against +7.1%; 2017-2026: +5.5% against
+7.1%), and the rank correlation between the multiplier and the result is
−0.04. Under the cap of 10 that did not show, because the cap flattened
both groups to about the same size. The multiplier stays on (Owner Settings
`ENGINES_SIZE_MULTIPLIER`), so the live record shows whether it holds up;
the page's size table is the place to judge it.

### Live data pack (2026-11-20)

Owner, 2026-11-20: the goal is as much live market data as possible from
quality trades; ideas the history test cannot settle are worth running live
at Webull, because live markets may differ from the simulation. Each part is
an Owner Settings switch (Data & desks → Strategy engines), on by default,
and each flip is logged as a rules change.

- **Flow paper trials** (rules 6 on Flow, `trials2:bigOrder,optionSurge` in
  the key). The Flow engine had opened nothing: about 92% of the flagged
  option prints the scanner reads are more than 15 minutes old at the scan
  or have no quote side, so its setups rarely find five signed prints on one
  name (the engines page now shows this every run, "Flow data check",
  `flowHealth`). Two shares-only trials read other data the bake already has:
  - `big-order-buying` (`ENGINES_TRIAL_BIG_ORDER`): Webull capital flow
    (`webull-flow.json`, sessions before today) shows large orders net
    buying 10%+ of everything traded over five sessions and net buying on
    the latest one.
  - `option-surge` (`ENGINES_TRIAL_OPTION_SURGE`): today's flagged contracts
    7+ days out carry $500k+ of call premium, 70%+ of the flagged premium is
    calls, and the stock is up 0.1 ATR or more today (the side of most prints
    cannot be read, so the stock's own move stands in).
  Both need a stock (not a fund) above its 50-day and pass the chasing
  filter; $5,000 of stock, own 3 slots and one a run, 10 sessions at most,
  ATR stop and target, no learning (`FLOW_TRIAL` in `signals.mjs`).
- **Earnings run-in by options price** (`ENGINES_RUNIN_BY_IV`, rules 6 on
  Earnings). When the options are rich or very rich against the stock's own
  history, the run-in's up side buys shares instead of a call (`buyShares`),
  still closed before the report. Very rich used to skip the setup.
  `facts.ivBand` keeps the band. (From 2026-12-02 to 2026-12-30 very rich
  skipped it again: "Run-ins with very rich options" below.)
- **Setup score out of the size** (`ENGINES_CONV_NO_SCORE`, rules 7 on
  Reversion and Macro, `convScore: false`). In the 2007-2026 test their
  higher scores did worse (Reversion 80-84 lost 5.2%, Macro 75-79 lost 4.1%),
  so the conviction multiplier leaves the score part at 1x there; the other
  parts stay.
- **News tag on Reversion** (log only). Bounce entries (washout, fear test,
  capitulation, RSI(2) dip) keep `facts.news` from the Federal Register and
  GDELT read (`frn`, `nvr`, `ntn`, `spike` at 2x volume), so a later review
  can split bounces with and without a reason for the drop. No tag means the
  read had nothing for the name, not that there was no news.
- **Multi-asset rotation** (ROT, core, `ENGINES_ROTATION`, `liveTest`). Ten
  funds (SPY, QQQ, IWM, SMH, TLT, GLD, SLV, USO, EWY, KWEB) ranked monthly by
  the average of their 3, 6 and 12-month rises; it holds up to three, each
  only while it closed the month above its 10-month average and beat
  T-bills over 12 months, else that place stays in cash. $10,000 a lot,
  shares, no stop, swapped as `rotate` at the next monthly check
  (`rotationRead` in `core.mjs`). In the 2007-2026 review a multi-asset trend
  book did worse than the Trend follower; it runs live because it is the one
  engine that can own gold, silver, oil, small caps or Asia when US large
  caps are not leading. There is no sector cap on the Momentum basket (owner:
  the universe is tech by design).

Webull: every part is a share trade, bought as stock with its engine's tag
(`msflo…`, `msern…`, `msrot…`) inside the Owner's stock order range, and
reported under `made_by` (`engines-mirror-smoke` checks it end to end).

### Downtrend pack (2026-11-20)

Owner, 2026-11-20: "We can increase fundamentals from 2 puts to 5 puts
allowance", "Our engines should all be news aware too and adjust based on
sentiment", "for puts we can cap it at 10 contracts max", and an engine that
"only fires puts but under certain conditions". Rules only (no AI calls).
Each part has its own Owner Settings switch, on by default, and the whole
pack is one dated rules step on top of every signal engine (`|down:` and
`|putcap:N` in the rules key, so a switch flipped later is a logged change).

- **Fundamentals holds up to 5 puts** (`ENGINES_FUN_PUTS5`): 8 slots, 3
  calls and 5 puts, one new trade a run (two since 2026-11-23). Off goes back to 5 slots and
  2 puts.
- **Put cap** (`ENGINES_PUT_MAX_QTY`, 1 to 200, default 100 since
  2026-11-23, 10 before; and `ENGINES_PUT_MAX_PREMIUM_USD`, $100,000): a
  risk-sized put buys at most this many contracts and this much premium,
  under the calls' caps too; calls keep 200 and $200,000. The Riskier dial stops at the same cap for puts (`sideMaxQty` in
  `config.mjs`). Top Picks is not affected.
- **News gate** (`ENGINES_NEWS_GATE`, every signal engine and Downside
  puts): the GDELT read for the name (`view.live.news`) with news volume at
  least twice its usual and the 24-hour tone a point or more under the six
  days before holds back a new long (call or shares); a point or more over
  holds back a new put (`newsBlock`, `NEWS_GATE`). The held-back trade is
  tracked as a shadow trade so the gate can be scored (Fundamentals, a
  standing engine, just reads the rank again next run). A name with no read
  is never blocked. Paper trials are gated too. Core engines are not (a
  one-day block would leave a monthly slot empty). Every signal trade keeps
  the read as `news`.
- **Market-risk sizing** (`ENGINES_TAPE_SIZE`): new longs on signal engines
  (calls, shares and shares twins) are scaled by the Top Picks market tape's
  own de-gross multiplier (`macroRegime.grossMult`, passed as `macroGross`):
  0.8x on a fragile tape, 0.6x to 1x risk-off by stress, 0.4x severe
  (`tapeRead`; 0.4x floor; insufficient data, risk-on and plain neutral are
  1x). Puts and paper trials keep their size. Every signal trade keeps
  `tape: { state, mult }`; the size line says when the tape set it.
- **Downside puts** (DWN, `ENGINES_DOWNSIDE`, `test: "forward"`, its own
  rules 1, `ownRules`). One setup, `lost-200`, stocks only: the market tape
  reads risk-off or severe risk-off; the stock closed under its 200-day
  within the last 10 sessions after at least 15 of the 20 sessions before
  closed over it (`below200Days`, `above200Prior20` in `features.mjs`); its
  50-day is falling; it trails SPY over 63 sessions; not within 6 sessions
  of a report; options not very rich; the chasing filter. Score from 54:
  severe +4; up to +6 for weakness against SPY; hikes priced (2-year at
  least 0.5 over fed funds) +4; the bubble tracker (`history-rhymes.json`,
  fresh reads only, passed as `bubble`): AI buildout bust +6 or late +3 when
  the stock has a buildout role, whole market bust, late or strain +3; a
  souring news spike +5; a Federal Register notice +1; fear and greed 25-45
  +2. Bar 60. Half the risk budget (`budgetX: 0.5`), half again under fear
  and greed 25 (the candidate's `budgetX`); puts of about 0.5 delta, 30 to
  70 days out; +50% / -40%, 20 sessions, or a close 0.5 ATR back over the
  200-day; 4 slots, one a run. The part history can see was tested
  2007-2026 on about 70 stocks (1,881 first closes under the 200-day after
  20+ sessions over it): the stocks rose 1.6% over the next 20 sessions and
  45-day puts lost money under every market gate tested (best: SPY under
  its 200-day with hikes priced, -7.5% a trade; survivorship makes puts
  look worse than they were). The tape, the bubble tracker and the news have
  no stored history, so it is a live test and its paper record decides.

### VIX and rates pack (2026-11-21)

Owner, 2026-11-21: "Build all five, one PR", after the rotate-out-of-tech vs
hedge test (`/mnt/project-files/engines/rotate-vs-hedge-2026-11-21/`, run on
every engine history trade 2007-2026 at real implied volatility). That test
found that buying puts or inverse funds lost money at every VIX trigger and
option length tried, and that trimming the tech universe cost more than it
saved, so nothing here hedges and the universe stays as it is. The five rules
that held up are in `lib/engines/hedge.mjs`; each has its own Owner Settings
switch, on by default, and the pack is one dated rules step (`ENGINE_FIXES`
step 8, `|hedge:` in the rules key, on top of the same day's scorecard pack)
on every signal engine but Reversion and on Momentum (the core engines' first
rules are now written down in `CORE_RULES` so they can take a step; the Trend
follower and the rotation have none). Rules only: no AI call and no new
download.

- **VIX-rising pause** (`ENGINES_VIX_PAUSE`, every signal engine but
  Reversion, `PAUSE_ENGINES`). From a VIX
  jump while VIX is still under 25 (up 20% or more in five sessions, or over
  1.25x its 50-day average) until VIX closes back under its 50-day average,
  no new long (call or shares) in a tech name: the three tech sector groups
  plus QQQ, SMH, KWEB, EWY, SPY, IWM, VRT, BABA and SPCX (`isTechName`; the
  test paused stock-index funds too, since they fall with tech). Read through
  the prior close (`vixTrack`, `buildMacro` fields `vixHold`, `vixHoldSince`,
  `vixAvg50`, `vixChg5`). Puts, paper trials, core engines and other names
  are never paused, and neither is Reversion: its dip buys are what a VIX
  jump sets up, and pausing them cost $54K of its $102K in the engines'
  history test (the first build paused it; the pack then trailed the book
  without it). The held-back trade is a shadow trade, so the pause gets its
  own record. Trade-list test: worst drop -$64.7K to -$51.7K, Sharpe 0.85 to 0.92
  (2007-2016) and 1.00 to 1.10 (2017-2026), for $41K of the $785K total. On
  about a quarter of sessions.
- **Rate-hike pause** (`ENGINES_HIKE_PAUSE`, the same engines). While the
  2-year yield is 0.5 points or more over fed funds (`hikeGap`, the FRED
  lags the macro reads already use) and QQQ closes under its 200-day average,
  the same longs are held back the same way. Trade-list test: +$12K, worst drop -$64.7K
  to -$59.7K, t 0.9: weak. **Off by default since 2026-11-22 (owner)**:
  `engineSwitches` reads it as on only with `1` / `on`, and the Owner Settings
  switch defaults off; turning it on is a dated rules change on its engines.
- **VIX-rollover buy** (`ENGINES_TRIAL_VIX_ROLLOVER`, a Macro paper trial,
  setup `vix-rollover`, `trials3` layer). After VIX has closed at 25 or more
  within ten sessions and then closes 15% or more under that peak (at most one
  event every 20 sessions; `vixRoll` is the date of that close), buy $25,000
  of QQQ shares (the Webull mirror's largest stock order; the test bought
  $30,000) the next session and hold 20 sessions, no stop or target. Not
  paused by the VIX pause (it is a trial). Test: 72 events, +2.1% in 20
  sessions (69% up) against +1.35% on any day, in both halves.
- **Momentum's non-tech sector switch** (`ENGINES_MOM_SECTORS`, Momentum).
  At the monthly check, when QQQ closed the month under its 10-month average
  while SPY did not, the basket holds the three strongest of nine non-tech
  sector SPDRs (XLP, XLV, XLU, XLE, XLF, XLI, XLB, XLY, XLRE), ranked by
  their average 3, 6 and 12-month rise like the rotation engine, each only
  while above its 10-month average and ahead of T-bills, at $10,000 each
  (the basket's $30,000 over three), setup `sectors`. The funds are not
  covered names: live they are `aux` views from the wide tier's stored daily
  closes and its last hourly mark (`sectorBars`, `sectorSpot` passed by the
  bake; `auxViews` in `index.mjs`, `auxView` in `hedge.mjs`), which no signal
  engine reads; the history test reads them from the long-history download
  (`auxSeries`). With fewer than six funds on hand (the wide tier off) the
  basket stays on stocks and says why. Test: 2022 -30% to -19% at the same
  yearly return.
- **Volatility target** (`ENGINES_VOL_TARGET`, Momentum 35%).
  Each new monthly lot is bought at min(1, target / the basket's trailing
  126-session volatility) of its size (equal-weight daily returns of the
  month's holdings, at least 60 sessions; never under a tenth), the rest left
  in T-bills (`basketVol`, `volScale`; the target's `vol` and the trade's
  `volScale` facts). Holdings already open keep their size. Trade-list test:
  Sharpe 1.07 to 1.13 and the 2026 drop -40% to -23%. Rotation at 20% was
  built too and taken out: in the engines' history test it cost 1.2 points a
  year (12.2% to 11.0%) for a worst drop of -34.3% to -33.5%.

The engines' own history test (`scripts/engines-backtest.mjs`, learning on,
2007-2026, 77 names, 2026-11-21), the pack against the same run without it:

| | Without | With |
|---|---|---|
| Signal engines, total | $497K | $533K |
| 2007-2016 / 2017-2026 | $186K / $311K | $215K / $318K |
| Technicals shares (worst drop) | $321K ($38.3K) | $321K ($35.8K) |
| Macro options (worst drop) | $29.2K ($18.6K) | $28.4K ($17.2K) |
| VIX-rollover trial | none | $35.3K, 72 trades, 69% up |
| Momentum basket | 25.2% a year, worst -40.8% | 24.6% a year, worst -29.5% |
| Multi-asset rotation | 12.2%, -34.3% | unchanged |

So in the engine book the two pauses are about even in money and trim
drawdowns a little (the trade-list test, which has no slots or learning,
showed more); the rollover trial makes nearly all the difference, and random
entries in QQQ made +1.3% against its +2.0%, so most of it is QQQ's own
rise; the Momentum changes only work together (each alone barely moved the
worst drop). The committed `research/engines/results/latest.json` was not
re-run (it uses the Owner's 80-name download).

A rules change inside a month (this pack on its first run after the deploy)
re-reads a core engine's target for that month once (`switched` in
`standCore`), so the new rules apply from the next Top Picks run rather than
next month; a holding the new target drops closes as `rotate`.
`scripts/engines-backtest.mjs` takes `--off vixPause,hikePause,momSectors,volTarget`
and `--trials-off vixRollover` to run the history test without them.
### Scorecard pack (2026-11-21)

Owner, 2026-11-20: "measure the engines individual performances improve risk
and entry because each engine should be given different weighting when it
comes to position sizing based on what the engine actually measures", and
shadow engines that "run with different risks, entries, exits, methodology"
to "measure if x changed what the outcome would be", "as long as it makes
sense what we are measuring". The research (2026-11-20, real option prices)
found no sizing weight that beats flat risk sizing in both halves of the
2007-2026 test, so this pack measures first, sizes down only one place, and
tests every other idea as a paired paper experiment. Rules only, no AI call,
no new download. The rules part is one dated step on every signal engine
(`|card:` in the rules key; Reversion and Macro go to rules 9).

- **Scorecard** (`lib/engines/scorecard.mjs`, `scorecard` in `engines.json`,
  the page's Scorecard tab): from the live record only (closed trades,
  realized dollars on the day each trade closed), one row per engine: trades,
  return a trade, win rate, dollars and dollars a trade, worst drop of the
  running closed dollars, a weekly Sharpe ratio once the engine has 20 weeks,
  "the book without this engine" (dollars, worst drop, Sharpe), options /
  shares / paper trials apart, results by the Top Picks market tape at entry
  (`macroState`), weekly correlation between engines once the book has 12
  weeks (engines with 4+ weeks with a close), and the history reference:
  each sleeve in the 2007-2026 test on real option prices
  (`research/engines/scorecard/latest.json`, aggregates only). Measurement
  only.
- **Loser brake** (`lib/engines/brake.mjs`, `ENGINES_LOSER_BRAKE`): a setup
  (engine x setup x side x option or shares) with 30 or more closes and a t
  value (average over its standard error) under -1 sizes new trades at half.
  The count is the history test's closes on real option prices
  (`brakePrior` in the research file: closed trades, sum and sum of squares
  of % results) plus every live and shadow close since (`state.brake`,
  seeded once from the record and the shadow books). With the market tape
  step a trade is never under a quarter, and it always keeps one contract or
  one share, so the brake never stops a setup from trading. It only sizes
  down, and a setup back above the line is back to normal size at the next
  run. Paper trials, core engines and Owner closes are left out. At launch it
  brakes three setups: Reversion's bounce calls, the extreme-fear bounce
  calls (already one contract, so only stamped) and Macro's yields-rising
  puts. Each braked trade carries `brake` (mult, t, closes, history closes)
  and the sizing note says why. The page's Scorecard tab lists every setup
  with 10+ closes.
- **Technicals sizes without the score** (`ENGINES_TEC_NO_SCORE`): as
  Reversion and Macro since 2026-11-20 (`convScore: false`), because the
  score did not rank Technicals' trades in the history test.
- **Variant shadows** (`lib/engines/variants.mjs`, `ENGINES_VARIANTS`, the
  page's Experiments tab): each variant is a copy of one engine with one
  thing changed and a stated hypothesis and adoption rule. Behavior variants
  are stepped by the same `stepBook` code on the same input right after the
  live book, in a paper book of their own (`state.variants.books`, inside
  `engines-state.json`; no new data key): learning off, the account limits
  off, trade IDs prefixed `<variant>~`, never mirrored to Webull, never in
  the live record, the Allocator, learning or Top Picks. They are compared
  with the live engine signal by signal (a trade only one side took counts
  as $0 for the other; a pair waits while either side is open). A variant
  that changes how a trade is made, not which trades are made (options or
  shares, the contract window, the stop; `match: "same"` on `TEC-stop2.5`,
  `FUN-top-calls` and `FLO-fade-puts`),
  is read only on signals both books took, so a free slot in the variant's
  younger book or an expiry the run did not load is not read as the change;
  `side: "call"` keeps a shares variant's comparison to calls (its puts stay
  options). A new book starts with its parent's seen signals and cooldowns
  as they were before that run's live step, so it opens only on signals that
  arrive after it started. Closed variant trades drop their reasons, signal
  facts, marks and size notes to keep `engines-state.json` small. Sizing
  variants are recomputed from the live record (the sleeve at another size,
  with the whole book's Sharpe and worst drop beside it). Each
  runs six months (up to 12 when its signals are rare), then manages its
  open trades and opens none. It is judged **once** (the one pass rule,
  `lib/pass-rule.mjs`, 2026-12-23): on the first run after its end date with no
  pair still open, or 60 days after it. "Ahead" needs 30 paired closes and a t
  of 3 or more, "behind" a t of -3 or less; anything else is no clear
  difference, and under 30 pairs is too few to tell. The verdict and its date
  stay in `state.variants.verdicts` and the engine's change log. Before that day
  a t of 2.5 either way reads "Watch". (Until then it was read again at every
  run from the 30th pair on, at t 2.4.) Adopting one
  is the Owner's call and a new rules version. At most 3 per engine and about
  20 in all. Starter set (from 2026-11-21):

| Variant | Engine | Change |
|---|---|---|
| `TEC-bar65` | Technicals | Entry bar at least 65 |
| `TEC-stop2.5` | Technicals | Share stop 2.5 ATR instead of 3 |
| ~~`REV-bounce-shares`~~ | Reversion | Ended 2026-12-02 (strategy review pack): merged into the parent, which buys a shares twin beside every washout-bounce call since #982 |
| `REV-rsi2-7500` | Reversion | RSI(2) dip trial sized 1.5x (sizing, from the record) |
| `MAC-riskoff-aside` | Macro | No new trade while the tape reads risk-off |
| ~~`MAC-fall60`~~ | Macro | Ended 2026-12-02 (strategy review pack): about 4 signals a year, so it could not reach 30 paired closes |
| ~~`FUN-top-shares`~~ | Fundamentals | Retired 2026-11-28: the live engine buys shares since the quantamental pack; `FUN-top-calls` shadows the old calls instead |
| `FUN-top-calls` | Fundamentals | From 2026-11-28: top-of-rank trades bought as calls (the old rule) beside the live shares |
| ~~`ERN-runin-shares`~~ | Earnings & events | Ended 2026-12-02 (strategy review pack): merged into the parent, which buys a shares twin beside every run-in call since #982 |
| `DWN-budget75` | Downside puts | 0.75x the risk budget |

The shadow pack (from 2026-11-25; the Owner asked for shadow tests of each
engine on 2026-11-24, and the ideas were audited before they were built,
which dropped an undo of the bounce skip (its skipped bounces are already
shadow trades), an undo of the news gate (it blocks almost nothing) and a
longer Flow hold (Flow's calls are shares, already held 20 sessions)). Each
setting is read by the engine code only when a variant sets it, so the live
engines trade exactly as before:

| Variant | Engine | Change | Setting |
|---|---|---|---|
| ~~`MAC-timeonly`~~ | Macro | Retired 2026-11-27: Macro went time-only live with the exit pack; `MAC-fixed-exits` shadows the old exits instead | |
| `DWN-timeonly` | Downside puts | No premium target or stop (20 sessions); the 200-day stock stop kept | `exits` `tp`/`stop` null, `sizeStop` |
| `FLO-loose` | Flow | Aggressive flow from 3 flagged trades and $100k (was 5 and $250k); score bar unchanged | `minPrints`, `minPrem` |
| `FLO-fade-puts` | Flow | Bearish aggressive flow on a stock above its 200-day buys the stock for up to 7 sessions (the put's own limit) instead of a put (only those signals) | `fadeBear: "only"` |
| ~~`FUN-put-downtrend`~~ | Fundamentals | Retired 2026-11-28: the live engine needs the downtrend since the quantamental pack; `FUN-put-anytrend` shadows the old rule instead | |
| ~~`FUN-put-anytrend`~~ | Fundamentals | 2026-11-28 to 2026-12-07: bottom-of-rank puts in any trend (the old rule) beside the live downtrend-only puts; ended when Fundamentals shares only retired the puts | `needDowntrend: false` |
| `ERN-gap-drift` | Earnings & events | Drift on any 5%+ gap that held, whatever the EPS number (a gap against the number scores with no EPS points) | `gapOnly` |
| `MAC-fixed-exits` | Macro | From 2026-11-27: option trades with the old exits (+30% / -40%, the event drift +25% / -35%, stock levels) beside the live time-only ones | `optTimeExits: false` |
| `REV-fixed-exits` | Reversion (washout bounce calls) | From 2026-11-27: the old -60% stop, +30% take-profit and 20-day close beside the live time-only bounce | `optTimeExits: false` |
| `TEC-target` | Technicals | From 2026-11-27: share trades with the old 3 ATR price target | `noShareTarget: false` |

`sizeStop` sizes an option with no premium stop as if it had that stop
(`sizeOption`), so a time-only variant buys the same count as its parent and
only the exits differ. The pullback's 2-day RSI line is also a setting
(`rsiMax`, default 20) for a later Technicals variant; the RSI 5 to 30 sweep
on the bench decides whether one is added.

Tests: `node scripts/engines-smoke.mjs` (brake math and prior, brake in
`stepBook`, Technicals conviction, scorecard, variants registry, paired books
and the paired read), `node scripts/engines-browser.mjs` (Scorecard and
Experiments tabs).

### Logic audit fixes (2026-11-21)

Owner, 2026-11-21: "Build all 6 fixes", after the engine logic audit (Claude
Doc "Engine logic audit, Nov 21": how each engine enters, exits, structures
and records a trade, checked against main after #902). Five of the fixes
change how trades open or close, so each has its own Owner Settings switch,
on by default, and together they are one dated rules step (`ENGINE_FIXES`
step 9, `|audit:` in the rules key, `AUDIT_PACK`) on top of the VIX and rates
pack: rules 9 on Technicals and Fundamentals, 10 on Earnings, Flow and
Reversion, 12 on Macro, and **rules 2 on Downside puts** (its first rules are
`firstRules`, `ownRules` in `config.mjs` layers the step on them). The core
engines take none of it. Rules only: no AI call, no new download.

- **Too-dear check on the full budget** (`ENGINES_FIX_DEAR_FULL`, Downside
  puts). Downside trades at half the risk budget and at half again in extreme
  fear, and `sizeOption` skipped any contract over twice the budget it was
  handed, so a put over $1,000 (or $2,000) never opened (PLTR and UNH were
  skipped on 2026-11-20). The book now passes `dearBudget` (the full budget);
  the half budgets still set the count, so a $1,500 put in extreme fear buys
  one contract. A put over $4,000 is still skipped.
- **Allocator on advise leaves the size alone** (`ENGINES_FIX_ALLOC_ADVISE`,
  every signal engine and Downside). With `ENGINES_ALLOCATOR` on advise (the
  default) the Allocator's read still entered `convictionRead` (0.75x to
  1.15x), from a prior built on modeled option prices that the loser brake's
  real-price record disagrees with (Reversion's washout bounce sized up by
  one, down by the other). Now its part is in the size only when the
  Allocator is `on`; the read is still stamped on every trade (`alloc`).
- **Name-held cut counts same-side trades only** (`ENGINES_FIX_HELD_SAME_SIDE`).
  The 0.75x "already open" part counted the core engines' fund holdings and
  trades on the other side, so a QQQ call was cut because Trend owns QQQ.
  Now it counts open signal-engine trades on the same side (core engines
  left out) and Top Picks trades on the same side (`flagSides`; a bearish
  pick is a put).
- **A signal turned away for room can open later** (`ENGINES_FIX_SLOT_RETRY`).
  A signal rejected only for "no free slot" or the run limit was shadowed and
  marked seen (`s`), so a later run could never take it, which mattered most
  for signals whose key keeps the same date all week (the earnings run-in).
  It is now marked `w`: tracked once as a shadow trade, never shadowed again,
  and free to open for real at a later run while the signal holds (then
  marked `t`, and its shadow copy is dropped so the close is not counted
  twice by learning, the Allocator or the brake). The history test steps once a day, so live this can open a
  few more trades at 15:30 than the history test shows.
- **Earnings run-in closes at the first run of its last day**
  (`ENGINES_FIX_RUNIN_EARLY`, Earnings). `exitBy` closed only at the late
  (15:30) run, so a missed or late afternoon run held the trade through the
  report. New run-in trades carry `exitEarly` and close at whichever run
  comes first that day; trades already open keep the old rule.
- **Without a switch** (a guard and two labels, no trade changes on today's
  defaults): the too-dear swap to shares now honors `ENGINES_SHARES=0` and an
  engine or setup set to options only; a closed option trade whose last mark
  was the model price (no usable quote) says so on the page (`exitModel`,
  "on a model price") and is counted in the summary (`modelExits`).

`scripts/engines-backtest.mjs` takes `--off dearFull,allocAdvise,heldSameSide,slotRetry,runInEarly`
to run the history test without them.

### Bounce skip rules (2026-11-22)

Owner, 2026-11-22: "For oversold bounce setup trade we got to make sure we
aren't catching a falling knife", then "Both skip rules, panic exception" on
the bounce test. One Owner Settings switch, `ENGINES_BOUNCE_SKIP` (on by
default), and one dated rules step on Reversion only (`ENGINE_FIXES` step 10,
`BOUNCE_PACK`, `|bounce:` in the rules key): rules 11. Code: `BOUNCE`,
`bounceSkipWhy` and `breadthUnder50` in `lib/engines/hedge.mjs`, checked in
`stepBook` after the news gate and the pauses.

Reversion's washout bounce (`oversold-bounce`, calls) and its RSI(2) dip paper
trial (`rsi2-dip`, shares) open no new trade while VIX is under 30 and **the
market is grinding lower**: SPY closes under its 50-day average and more than
60% of the covered names (sector funds left out; at least 20 names, else no
read) close under theirs.

**Sell-off rule only (owner, 2026-11-22, before the first live run).** The
first version had a second rule: skip them whenever hikes are priced (the
2-year Treasury yield 0.5 points or more over fed funds). That read was true
every session from July 2026 (0.88 on Nov 20), so under VIX 30 it worked as a
standing off switch for bounces, and the owner had already turned off the
similar rate-hike pause for the other engines (#904). On the bench (same setup
as below), the grind rule alone made +$842,559 with a worst drop of -$57,822
(2022 -$32.7K; 776 bounce calls, +$93.8K), against +$835,081 / -$52,043 with
both rules and +$834,732 / -$63,695 with neither: most of the drawdown
protection with more live bounce trades. The owner chose "Keep sell-off rule
only"; the hike part was dropped and rules 11 keeps its number and date.

With VIX at 30 or more the rule does not apply: a panic still trades. The VIX
read is today's quote on the run day (`ENGINES_LIVE_VIX`), the breadth read the
prior close. With no VIX reading there is no panic exception; with no breadth
reading there is no skip. A skipped washout bounce
is tracked as a shadow trade (so the rule can be scored live); the dip trial,
like every trial, is not. The capitulation bounce, the extreme-fear bounce test
and every other engine are untouched.

Why (the 2026-11-22 test on stock returns, 76 covered names, 2007-2026): all
washout bounces made +0.40% a trade (n 2,954, 57% won). With hikes priced and
VIX under 30 they lost 0.50% (n 623, 44% won); in a grind with VIX under 30 they
lost 0.16% (n 918); both negative in both halves. With VIX at 30 or more they
made 2.44% (n 234, 72% won). Both rules together kept 1,657 trades at +0.80% and
removed 1,297 at -0.10%; on the RSI(2) dip, kept +0.60% against removed +0.09%.
A deeper stretch is not a better bounce in a grind: 3 standard deviations under
the 20-day lost 0.74% a trade where these rules block it and made 0.60% where
they allow it. Stock-level filters (a 4%+ gap down, a stock-specific drop,
heavy volume) were weaker and inconsistent across halves, so none is used.

The tables below are the first version, with both rules.

The engines' own code on the calibrated backtest bench (snapshot 2026-11-20,
option prices calibrated to Webull, 8.2-point option round trip, learning off;
on against `--off bounceSkip`):

| | Off | On |
|---|---|---|
| Washout bounce calls | 980 trades, +9.1% a trade, 57% won, +$108K | 660 trades, +12.2%, 60% won, +$87K |
| Bounce halves (2007-16 / 2017-26) | +8.1% / +9.7% | +9.5% / +13.7% |
| Bounce vs random entries (z) | 1.6 | 2.4 |
| RSI(2) dip trial (shares) | 2,366 trades, +0.39%, +$46K | 1,620 trades, +0.54%, +$44K |
| Capitulation shares (freed room) | 240 trades, +$8K | 262 trades, +$28K |
| All engines together | +$834,732, worst drop -$63,695 | +$835,081, worst drop -$52,043 |
| 2008 / 2022 | -$26,211 / -$38,463 | -$28,503 / -$25,916 |

The total is the same, each kept trade is better, and the book's worst drop is
18% smaller (mostly 2022). The removed bounce calls were still slightly
positive on option prices (about +2.7% a trade), so the rule trades some
profit for a smaller drawdown; the bounce option numbers are trust grade C
(72% of option trades priced on the calibrated stand-in volatility). Nov 18-19,
2026 (hikes priced at 0.88, VIX 24.6 and 28.4, 75-80% of names under their
50-day) the rule would have held back the MRK, ACN, HD and SHOP buys; at the
Nov 20 close (VIX 35.9) it would not. `scripts/engines-backtest.mjs --off
bounceSkip` runs the history test without it.

### Bigger size limits (2026-11-23)

Owner, 2026-11-23: "For shares its minimum is $10,000 and at most $250,000.
Options up to 200 contracts per trade or a limit of $200,000 whichever
first. Top picks can increase the cap to 200 contracts cap too with the same
$200,000 limit", puts "100 contracts or a limit of $100,000", and open engine
stock "a 1m total position at any point". New positions only: open trades
and orders already sent keep their size.

| Limit | Engines (record) | Webull paper | Owner Settings |
|---|---|---|---|
| Option contracts | 1 to 200 (25 before) | engine trades send the record's count, at most 200 (`MIRROR_MAX_QTY`); Top Picks 1 to 200 | `ENGINES_MAX_QTY`, `WEBULL_PICKS_MAX_QTY` |
| Option premium | at most $200,000 (contracts x price x 100), whichever comes first | Top Picks the same (a credit spread: width less credit) | `ENGINES_MAX_PREMIUM_USD`, `WEBULL_PICKS_MAX_PREMIUM_USD` |
| Puts | 100 contracts and $100,000 (10 contracts before) | Top Picks puts the same | `ENGINES_PUT_MAX_QTY`, `ENGINES_PUT_MAX_PREMIUM_USD`, `WEBULL_PICKS_PUT_MAX_QTY`, `WEBULL_PICKS_PUT_MAX_PREMIUM_USD` |
| One share trade | at most $250,000 of stock ($25,000 before) | each stock order $10,000 to $250,000 ($2,000 to $25,000 before) | `ENGINES_SHARES_MAX_USD`, `WEBULL_STOCK_MIN_USD`, `WEBULL_STOCK_MAX_USD` |
| Open engine stock | at most $1,000,000 at cost, the new trade included | the same over the account's live stock lots | `ACCOUNT_LIMIT_SHARES_USD` (0 = off) |

Sizing is unchanged: each trade still risks about `ENGINES_RISK_USD` ($2,000)
times its conviction multiplier (0.5x to 2x), so the caps bind only on a
cheap contract (under about $0.20 to $0.30) or a much bigger budget; the
budget, not the caps, is the lever. A contract over 2x the budget is still
skipped or bought as shares (unchanged). The Riskier dial and the market tape
stop at every cap (`capFor` / `sharesFor` in `book.mjs`). A share trade that
would pass the open stock cap is not opened (no shadow); at Webull it is not
bought and never bought later. Each option trade records `size.capBy`
(`contracts` or `premium`) and `size.maxPremiumUsd`; a Webull Top Picks order
capped by premium keeps `qtyCapBy: "premium"` and `premiumCapUsd`. The rules
key gains `|prem:200000|shcap:250000` (and `|putprem:100000` in the downtrend
pack), and a dated rules step on top of every signal engine with the fix
history (`sizeLimitRules` in `config.mjs`, date 2026-11-23, while risk sizing
is on) splits the record there with one note; Downside puts keeps its own
rules but sizes under the same caps. A cap changed later in Owner Settings is
a logged rule change at the same rules number.

### More trades a run (2026-11-23)

Owner, 2026-11-23: "the signal engines should be able to open at most 15
instead of 5 new trades per run", then "actually raise it to 20", with the
goal "gather market data by opening more trades but not sacrifice quality by
forcing bad trades to open". The Owner also chose to raise each signal
engine's own run limit by one, so the larger book limit can be reached.

| Limit | Before | Now |
|---|---|---|
| New signal-engine trades a run, all engines (`BOOK.perRunTotal`) | 5 | 20 (Owner Settings `ENGINES_PER_RUN_TOTAL`, 1 to 25) |
| Earnings, Technicals, Reversion (each) | 2 | 3 |
| Macro, Fundamentals, Flow, Downside puts (each) | 1 | 2 |

The engines' own limits add up to 17, so a run opens at most 17 signal
trades (18 with the extreme-fear test, which has its own limit of one); the
book limit of 20 is room above that, and a lower Owner Settings number binds
first. Paper trials and the core engines stay outside both limits, as before.

Nothing else moves: entry bars, scores, the ranking and turn order, slots,
side slots, cooldowns, the price filter, sizing and every Owner control are
unchanged. In `consider()` the "below the bar" and slot checks come before
the run-limit checks, so more room only lets in trades that already passed
every rule and were turned away for room alone (`engines-smoke`: the same run
at 5 and at 20 opens a superset, the same scores and sizes, and every extra
trade was "book run limit" at 5). Slots still cap what an engine holds:
Fundamentals still holds three calls and five puts, it just fills them in
fewer runs. The risk dial's Safer setting still allows one new trade a run.

It is a dated rules step on top of every signal engine (`runLimitRules` in
`config.mjs`, `RUN_LIMIT_BEFORE` keeps the old numbers; same rules key, so a
running engine logs the note once and the record splits there). The run log
keeps each run's book limit as `runCap`, and the page file carries it as `book.perRunTotal`.

At Webull more entries can land in one mirror run; the mirror now keeps
Webull's own call limit (below and docs/webull-paper-controls.md "Call
limits"), and entries that do not fit go out at the two-minute follow-up.

### Trade audit fixes (2026-11-24)

Owner, 2026-11-23: "Build fixes 1-3" from the two-pass engine audit. Three
problems seen in live trades, each an Owner Settings switch (on by default;
off puts that part back) and one dated rules step on top of every signal
engine (`TRADE_PACK`, step 11, key `|trade:`; Downside puts gets the two
contract fixes on its own rules). New trades only.

1. **Contract fit** (`ENGINES_FIX_CONTRACT_FIT`). `pickContract` walked the
   first four expiries nearest the ideal and took the first one with any
   passing strike, however poor the fit: on 2026-11-23 Downside wanted a 0.50
   delta UNH put and bought the 355 put at 0.70 delta with a 13.6% spread and
   1 contract traded. Now an expiry is used only when it has a strike within
   `BOOK.fitDelta` (0.15) of the target delta, and the best such strike is
   taken there even if a tighter strike further off scores better;
   otherwise the best fit over the expiries looked at wins (the same fit score: delta miss plus spread /
   400). An on-target strike in the nearest expiry is still taken there.
2. **Liquidity** (`ENGINES_FIX_LIQUIDITY`). A strike passed with open
   interest of 50 *or* 10 contracts traded, so one busy day let open
   interest of 3 or 4 through (MRK 137 and ACN 230 calls, both lost). Now it
   needs open interest of 50 *and* 10 traded today, or open interest of 100
   (`BOOK.minOiAlone`), so a liquid strike is not refused for a quiet
   morning.
3. **Share risk floor** (`ENGINES_FIX_SHARE_RISK`). A risk-sized share
   trade buys budget / (entry minus stop). With the $250,000 cap of
   2026-11-23 a stop 1% away bought about $200,000 of stock, and a 5% gap
   through it lost about five times the budget. Now the risk counted a share
   is at least 1 ATR or 2% of the price, whichever is larger
   (`BOOK.shareRiskAtr`, `BOOK.shareRiskPct`; `minRisk` in `sizeShares`);
   the stop itself does not move. The size records `riskFloor` and
   `stopGap` when the floor set it. Paper trial lots and core holdings are
   not risk sized and are untouched.

The switches ride the spec (`contractFit`, `liquidAnd`, `shareRisk`): the
first two go to `pickContract` as `prefs.fit` / `prefs.liquidAnd` (the `pick`
wrapper in `index.mjs`), the third to `sizeShares` from `sharesLeg` in
`book.mjs`, so the history test runs the same code. No AI call, no new
download.

### Exit pack (2026-11-27)

Owner, 2026-11-27: "Implement what you suggested and we can test it out",
after the 2026-11-26 bench test of dropping the take-profit. Two Owner
Settings switches (on by default; off puts the fixed exits back for new
trades) and one dated rules step on Reversion, Macro and Technicals
(`EXIT_PACK`, step 12, key `|exit:`). New trades only; open trades keep the
exits they opened with.

1. **Time-only option exits** (`ENGINES_OPT_TIME_EXITS`, spec
   `optTimeExits`). Reversion and Macro option trades open with no premium
   take-profit, no premium stop and no stock target or stop: each is held
   for its setup's `maxSessions` (Reversion 5, Macro 12, the event drift 5)
   and closes earlier only on a thesis break or two sessions before expiry.
   `optionExitsFor` / `optTimeOnly` in `config.mjs` (read by `exitsFor`,
   `book.mjs` and the page view) keep only `maxSessions`. The extreme-fear
   bounce test and the paper trials keep their own exits. With no stop,
   `sizeOption` sizes a trade on its whole premium, so a longer-dated option
   buys fewer contracts for the same risk budget (the washout bounce, under
   30 days, was already sized that way).
2. **No Technicals share target** (`ENGINES_TEC_NO_TARGET`, spec
   `noShareTarget`). Technicals share trades open with no 3 ATR price
   target; the 3 ATR stop and the session limit stay.

The bench (2007-2026, calibrated option prices, the real engine code with
the switches on and off): the engines together about $924,000 with the
fixed exits and $1.16M time-only (worst drop -$77,000 and -$72,000); at
12-point option costs $807,000 and $1.09M; on the older option prices
$764,000 and $902,000. Macro options went from about -$65,000 to +$12,000,
Reversion options from about +$121,000 to +$264,000, Technicals shares about
+$19,000. But random Reversion entries held the same way gained most of it
(the engine beat 15 of 20 random books), so the gain is mostly the hold, not
the timing, and Reversion's option profit sits inside the price-fit
uncertainty. Earnings, Fundamentals, Flow and Downside were not testable and
keep their exits. The three shadows above (`MAC-fixed-exits`,
`REV-fixed-exits`, `TEC-target`) keep the old exits on the same signals for
the paired read; each side is risk sized on its own exits (the fixed side on
its stop, the live side on the whole premium), so both risk about the same
budget, as on the bench. The engines page's "Live vs history" rows still
compare against the committed history test, which ran the fixed exits,
until that test is run again. No AI call, no new download.

### Earnings straddle paper trial (2026-11-27)

Owner, after the 2026-11-26 event tests: "Implement the paper trial straddle
strategy then". A paper trial on the Earnings engine (setup `straddle`,
`trials4` layer, the newest rules step on Earnings), opened by
`lib/engines/straddle.mjs` (`openStraddles`), not by the evaluator. Owner
Settings `ENGINES_TRIAL_STRADDLE` (on) retires it for new trades; it buys
options, so it runs with `ENGINES_SHARES=0` too.

- **When.** The 15:30 ET (`late`) run of the last session before a report's
  reaction: the report day for an after-the-close report, the session
  before for a before-the-open one (`earn.next.exitBy`). A report whose time
  is unknown (`TBD`) or whose date only Webull's backup list gives is
  skipped. Live runs only (`stepBook` input `straddle`); the history test
  and the variant shadows never open one.
- **Cheap test.** Expected size = the average absolute reaction-day move
  (close to close) of the last 8 reports, at least 6 on hand. Implied move =
  the at-the-money straddle's call mid plus put mid over the stock price, in
  the first expiry whose pre-expiry exit day (two sessions before it, when
  the mirror's expiry control closes it) is after the sale day, within 45
  days. Buys when expected / implied is 1.15 or more (the Earnings week
  page's cheap line).
- **What.** The call and the put at one strike (the strike nearest the stock
  that quotes both sides at 30 cents or more, inside the 18% spread limit,
  with the engines' liquidity rule, each leg under the $5,000 contract cap,
  within 5% of the stock, and not a contract another trade holds), the same
  count of each: the risk budget (`ENGINES_RISK_USD`, $2,000) over one
  straddle at the ask, at least one; a straddle over twice the budget is not
  bought. Held under the call and put contract and premium caps; the risk
  dial scales both legs alike. No conviction, tape, brake or Allocator size.
- **Exit.** Both legs close as `after-report` ("sold the morning after the
  report") at the first run on the reaction day (`sellOn`, the 11:00 ET run),
  whatever they show; no stop, no target. With no quote that day a leg waits
  one session, then closes at its last mark.
- **Limits.** At most 2 straddles a day and 4 open, cheapest first. The
  Owner's Stop and Avoid, a paused or switched-off engine, the never-trade
  and shares-only lists and the account limits (the pair checked as one
  position) hold it back. One straddle per stock at a time, one per report
  (`es.seen`).
- **Record.** Each leg is an ordinary option trade on the Earnings record
  (`trial: true`, IDs `ERN:SYM-C|P-MM/DD/YY-HH:MM-ST`), so both reach the
  Webull paper account as option buys and show in Open picks. `straddle` on
  each leg links the pair (`id` = the call leg's ID, `pair`, report date and
  session, expected and implied move, ratio). It teaches the engine nothing
  and is scored with the paper trials; the engines page's Earnings record
  tab has an **Earnings straddles** table with each pair as one row
  (`straddleRows`, view `straddles`). The legs get no chance-of-profit stamp
  (one leg always loses), are never tagged as opposite bets against each
  other, and Book risk nets them as one position. If Webull fills only one
  leg, the paper account holds half a straddle until the sale; the record
  keeps both.
- **Evidence.** 2026-11-26 event study (Claude-side, bench folder
  `event-tests/`): AAPL, AMZN, IBM and GS since 2011, the implied move from
  Cboe's single-stock volatility indexes before each report (no
  look-ahead), straddle return = |move| / implied - 1 - 10% costs. Cheap:
  +44.0% a print over 99 (t 3.6; halves +32% and +54%; +34% at double
  costs; +33% without the top 3). Rich: -25.7% over 83. The site's own 2026
  prints (stamped implied moves): cheap +39.9% over 18, but -5.6% without
  WMT, ACN and BAC. Hence a paper trial, not an engine.

### Quantamental pack (2026-11-28)

Owner, 2026-11-28: "Mingstreet will be quantamental investing", then, after
the research pass and a second audit, "FUN puts can have 3 slots and if we
only allow puts in a downtrend then we should double check what constitutes
a downtrend and how we would actually trade it first". The research (Claude
Doc "Quantamental research pass", section "Audit before the build") tested
free point-in-time SEC filings for 992 companies, 2010 to 2026, against the
same-days basket of every covered stock (our list beats SPY by about 9
points a year on survivorship alone, so SPY is the wrong yardstick). Growth
signals worked only on our list and were flat off it; cheapness and quality
lost. One rules step on Fundamentals (`QUANT_PACK`, step 13, key `|quant:`)
and three Owner Settings switches, all on; new trades only, open trades keep
their exits (the re-rank in point 3 can still close one as `rank-out`):

1. **Puts only in a downtrend, three at most** (`ENGINES_FUN_PUTS_DOWN`,
   setup `needDowntrend` on `rank-bottom`). A bottom-of-rank put opens only
   when the stock closed under its 50-day average, the 50-day is under the
   200-day, and the 50-day is lower than 10 sessions ago (`trendDown` in
   `features.mjs`, the same test the Downside engine reads). The book is
   three calls and three puts (six slots). On the bench every downtrend
   rule tried (none, this one, under the 200-day, a falling 50-day, a
   falling 200-day, plus SPY under its 200-day, plus weak relative strength)
   lost 7% to 15% a put, and puts from a random rank lost the same, so the
   rank has no put skill; this rule halves the trades and the loss (about
   -$177,000 to -$85,000 over 2011-2026). The puts stay because the Owner
   wants live put data (engine philosophy 2026-11-20); the shadow
   `FUN-put-anytrend` keeps the old rule beside it. Off: any trend, eight
   slots, three calls and five puts (five slots, three and two, with
   `ENGINES_FUN_PUTS5` off too).
2. **Top of the rank buys shares** (`ENGINES_FUN_SHARES`, `calls: "shares"`
   on `rank-top`): $5,000 of stock (risk sized like every share trade),
   a 3 ATR stop under the entry, no price target (`noShareTarget`), 60
   sessions at most (the setup's own `maxSessions`), and still the
   `rank-out` close when the stock leaves the top third. Bench: shares about
   +5.2% a trade and $261,000 against calls about +1.9% and $25,000, about
   1.3% a trade over the basket; a 2 or 3 ATR target was the worst variant.
   The shadow `FUN-top-calls` keeps the calls. Off: calls, +50% / -40%.
3. **Rank weights 60 / 30 / 10** (`ENGINES_FUN_WEIGHTS`, spec `rankWeights`,
   `RANK.weights`): earnings power 60%, quality 30%, price 10% (was 40 / 30
   / 30, `RANK.weightsBefore`). The cheap third trailed by about 18% a year
   on the bench; 60 / 30 / 10 was the best mix for shares (+6.1% a trade,
   $311,000, basket +2.3). The stored rank keeps the weights it was made
   with (`rank.wkey`), so a change re-ranks every stock once on the run it
   lands, never mixing two weightings. That re-rank is the one way the pack
   can close an open trade: a held stock that leaves its third under the new
   weights closes as `rank-out` at that run, as it would at any re-rank.
   Off: 40 / 30 / 30.

Measure only, with no switch: every new signal-engine trade carries `fund`,
its stock's place on the Fundamentals rank at entry (rank, of, score, the
three parts and `eZone`, the third it sits in on earnings power alone). The
Quant labs "Earnings tilt watch" reads closed trades by that third
(`earningsTilt` in `lib/labs/factors.mjs`): the 2011-2026 filter study found
RSI(2) dips on the strongest earners did better (t 2.9, under the 3.3 bar),
so it is watched, not traded. The Factor lab logs the inputs that have no
free history every week from now on (see docs/quant-labs.md), and the
quarterly workflow `research-factor-refresh.yml` re-runs the SEC and Yahoo
collector on the `research-factor-data` branch (the 20th of March, May,
August and November; no secret, no AI, never touches main).

No AI call, no new download in the build. The long history test has no
fundamentals, so this engine is judged on the bench and forward (switch ids
`funPutsDown`, `funShares`, `funWeights` for `--off`). Test:
`node scripts/engines-smoke.mjs`.

### Fundamentals: the standing rank (rules 2, 2026-11-16)

Fundamentals change slowly, so this engine no longer waits for the three
weeks after a report and scores one stock at a time against a bar. It keeps
one rank of every covered stock (`lib/engines/rank.mjs`).

- **What is ranked.** Every covered stock (no funds) with a beat record: three
  of its last four reports on file.
- **How.** Up to eleven numbers in three parts. Each number becomes the
  stock's place among the covered stocks that have it (0 worst, 100 best), so
  one outlier cannot dominate. *Earnings power* (40%): EPS against a year
  earlier, beats minus misses in the last four reports, whether growth is
  speeding up, the 30-day change in the full-year EPS estimate, revenue
  growth. *Quality* (30%): operating margin, return on equity, free cash flow
  against market value, debt against equity. *Price* (30%): forward P/E
  against its sector group's, the analysts' average target against the price.
  A part with no numbers is left out and the others carry its weight. Since
  2026-11-28 the parts weigh 60 / 30 / 10 ("Quantamental pack").
- **Standing.** A stock's number is fixed until the calendar month changes or
  the stock reports again, so one day's quote cannot reshuffle the book.
- **Entry.** A new call comes only from the 8 best-ranked stocks and a new put
  only from the 8 worst, best first. Not inside six sessions of the stock's
  report, not on its reaction day, not a call more than 8% under its 200-day
  or a put more than 5% above it, and not when today's price already ran
  (the same price filter every engine uses). The 0 to 100 number shown is
  the distance from the end of the rank; it orders the candidates and is not
  compared with an entry bar. The bar does not move for this engine.
- **Book.** At most three calls and two puts, one new trade a run (two since
  2026-11-23, "More trades a run"). Since 2026-11-28 three and three, the
  puts only in a downtrend and the top of the rank as shares ("Quantamental
  pack").
- **Exit.** +50% / -40% on the option, 60 sessions (was 45), two sessions
  before expiry, or **the stock leaves its third**: a call closes when the
  stock is no longer in the top third of the rank, a put when it is no longer
  in the bottom third (close reason `rank-out`). With fewer than 12 ranked
  stocks there is no rank: nothing opens and nothing closes on it.
- **After any close** (stop, take-profit, time limit or a swap) the same stock
  is not bought again until it is ranked again (next month or its next
  report).
- **Shadow trades.** A ranked name with no free slot is looked at again next
  run. It is not parked as a shadow trade. Muted setups, a stand-down and the
  brake still make shadow trades, as for every engine.
- **Old trades.** Trades opened under the first rules (`compounder`,
  `deteriorating`, now marked retired) keep their own exits and checks.
- **Version.** A running engine goes from `FUN-1` to `FUN-2` at its first run
  under these rules, with a note in its change log (`adoptRules` in
  `learn.mjs`, driven by `rules: { n, date, note }` in the registry). Split
  the record there.
- **Not tested on history.** The long history test has no fundamentals. The
  build's own two-year replay has only the report numbers, so it ranks on
  earnings power alone. This engine is judged forward.

### What each engine is fed

Everything is data the build already holds in memory at a Top Picks run.

| Engine | Data |
|---|---|
| Technicals | Confirmed daily bars (open, high, low, close, volume) |
| Reversion | The same bars, plus report dates (it stands aside near a report) |
| Macro | FRED 10-year and 2-year yields, the curve, fed funds, Chicago Fed financial conditions, the trade-weighted dollar, CPI, unemployment, the recession flag; the VIX curve; Fed, CPI and jobs dates; fund bars and chains |
| Earnings | The stored report list (dates, sessions, EPS, surprise, guidance, implied move), reactions and run-ins from bars, the shared IV band |
| Fundamentals | EPS growth and the beat record from the report list, estimate revisions, margins, cash flow, debt, forward P/E against the sector group, analyst targets |
| Flow | Unusual prints at the ask and their premium, the 7-day flow balance, OI walls and the gamma score, short interest, borrow, the hourly volume read (FINRA short-sale volume is logged only since 2026-12-22, see "Order flow clean-up") |

Every engine also gets the option chain, and every trade is stamped with the
Regime Lab market type and the macro backdrop (Fed policy, inflation,
financial conditions, yield curve, VIX level, economy) on the day it opened.

Only confirmed bars are read: nothing dated today reaches a signal, live or
in the history test.

## When they act

At the 11:00 and 15:30 ET Top Picks runs, right after the Top Picks record is
written. That is when the Webull mirror is pinged, so the record and the paper
account move together. Since 2026-12-01 the 10:00 and 13:30 ET builds also run
a management pass (marks, reviews, exits and scale-out sales of the signal
engines' open trades; nothing opens; see "Management pack"), and the Webull
mirror is sent after a pass that closed or trimmed something. Every other
build re-writes the three files exactly as it read them.

The next report date comes from the stock's earnings history (Yahoo /
Nasdaq). When that has none, the Webull backup date stands in
(`earningsBackup`, same `WEBULL_BACKUPS` switch as Top Picks, 2026-11-19),
session unknown. It only holds back new entries near the report (Reversion's
two-session stand-aside, Fundamentals' six-session hold); the run-in setup
never opens on it. The data check
on the page lists the names that took it.

Each run, in order (`stepBook` in `lib/engines/book.mjs`):

1. Mark every open trade and shadow trade on the chain and close the ones
   whose exit fired: take-profit, premium stop, trailing stop, stock stop,
   price target, time limit, event exit, setup no longer valid, two sessions
   before expiry, or the name left coverage (not counted).
2. Let each engine learn from what closed.
3. Score this run's candidates and open new trades inside each engine's slots
   and per-run limit, at most 20 new engine trades a run (five before
   2026-11-23; Owner Settings `ENGINES_PER_RUN_TOTAL`).

**Turns (2026-11-16).** The run's trades are handed out in turns: each engine opens at
most one trade per pass, in order, and passes repeat until the limit is used
or no engine has a candidate left. The engine that goes first moves on by one
every run (`state.turn`; the run log's "Went first" column),
so no engine keeps first call on the shared limit. Before this the engines
were served in a fixed order and the first ones could use all five.

**Price filter rows.** A setup that matches but whose price already ran more
than 1.5 ATR its way today, or moved more than 0.9 ATR against it, is not
scored and not traded (this rule is unchanged). Since 2026-11-16 those rows
are listed under Now with no score and the reason ("price already ran X ATR
its way today (not chased)"), up to six per engine. They are never traded,
never tracked as shadow trades and never count as seen.

**Reversion and earnings.** Reversion stands aside from two sessions before a
report through the first full session after it. A report after the close on
the last confirmed bar counts too (`earnView().reacting`): the stock is
trading on that report during today's run, so Reversion opens nothing in it.

The engines act only while the market is open. A forced build on a weekend, a
holiday, before the open or after the close carries the files forward: no
marks, no session counted, no trades.

Contract screen: mid at least $0.30, spread at most 18% of the mid, open
interest 50+ or volume 10+, one contract at most $5,000, delta 0.3 to 0.8
(down to 0.05 under a lower target: the washout bounce's 0.3-delta calls may
take 0.25 to 0.3).

## The record

Three Owner-only files (`lib/premium-keys.mjs`), read before the build wipes
`data/` and written after:

| File | Holds |
|---|---|
| `engines-record.json` | Every engine's open and closed trades. The track record. |
| `engines-state.json` | Each engine's learning state: outcome log, shadow trades, entry bar, rules version, change log |
| `engines.json` | The page file: candidates, open trades, scorecards, the history test |

The Top Picks Track Record (`picks-accuracy.json`) is never read into these
and never written by this code. Trade IDs carry the engine tag:
`TEC:AAPL-C-11/16/26-11:00` (`-S-` for a share trade).

Results are modeled from option mids at each run, like the Top Picks record.
The Webull paper tab shows what the paper account actually filled: filled,
partly filled or missed per trade, with what was asked and what filled; the
Track record tab's open and closed tables carry the same read as an "At
Webull" column beside the engine's own result.

**Webull results by engine (2026-11-22).** All engines → The paper account
opens with one row per engine and, under it, one row per setup (options,
shares, paper trials and tests on their own rows); each engine's Webull paper
tab shows the same table by setup. Columns: sent, filled, missed, open,
closed, won, the average paper result and the engine record's own result on
the same closed trades, the gap between them, paper dollars (fill prices times
size less known fees) and the average entry gap. % results come from the fill
prices before fees. It reads only the mirror's trade log
(`/api/auth/webull-mirror`, `engWbByEngineHtml` in
`scripts/render/engines-client.mjs`); no new file, fetch or AI call. Each
trade row in the paper tables also names its setup under the trade ID.

A file that is missing is a fresh start. A file that is there and cannot be
read skips the engines for that build and keeps the stored copy (an empty
record never replaces a real one).

### Stock splits (2026-11-20)

An engine trade keeps its entry, stop, target and strike in the dollars of
the day it opened, so a split would otherwise read as a loss: Sandisk's
8-for-1 at the open on 2026-11-20 would have marked the Momentum basket's
SNDK lot at about -87%, and an option's old strike prices near zero on the
new tape. Before each open or shadow trade is marked, `lib/engines/split.mjs`
compares the run's price with the trade's last mark. It never acts on the
day of the last mark (a split takes effect at an open; a same-day move is
real, and Yahoo's live bar for today already shows it):

- Yahoo's split list comes with the daily history call (`events.splits`,
  kept as `bars.splitEvents`, no extra request). A listed split between the
  last mark and today confirms its ratio when the gap is within 35% of it.
- Otherwise the gap has to be about one standard ratio (1.5, 2, 2.5, 3, 4, 5, 6, 7, 8,
  10, 20, or the reverse). Yahoo back-adjusts its daily closes after a split,
  so the close on the last mark's date, divided into the last mark, must give
  the same ratio (within 10%); the stock may also have moved up to 35% since.
- Before Yahoo adjusts, only an exact gap (within 4%) of a ratio of 3 or more
  counts. With no dated history at all, an exact gap counts for any ratio
  (the Top Picks rule).
- A 40%+ move within 10% of a ratio that nothing confirms yet is held
  unmarked (no exit fires): four runs (two sessions) for a ratio of 3 or
  more, one run for 1.5, 2 or 2.5 (a real crash that size is not rare).
  Then it is marked as a real move and the trade carries `splitUnconfirmed`
  for a look. Any other gap is never held. Without the hold, the first mark
  would move the last price to the new scale and no later run could see the
  split.

A split divides every dollar level by the ratio and multiplies the share or
contract count by it (the OCC's adjustment; strikes keep three decimals,
775 / 8 = 96.875, and the chain lookup matches to half a cent), so the trade's dollars and its %
result do not move; `corpActions` on the trade and `splits` on the run log say
so. A 3:2 or 5:2 split on an option sets `splitReview` (Webull changes the
deliverable instead). The history test passes no history to the guard (its
bars are split-adjusted). Owner Settings → Data & desks → "Engine trades
follow stock splits" (`ENGINES_SPLIT_GUARD`) turns it off.

The Webull paper mirror does not follow a split by itself: Webull's own
adjustment changes the held shares or contracts, the holdings check sees the
difference and pauses orders for review (`lib/webull-reconciliation.mjs`).
A mirrored trade whose engine trade was rescaled after it was mirrored
(`splitSinceLedger`: option strikes no longer match, or a stock fill before
the split) is flagged `SPLIT_REVIEW` once, before the position check (which
would otherwise read the old strikes as flat and settle it), and is held with
no order, exit or settlement until it is checked by hand and the review is
cleared; an entry with nothing filled or working is abandoned. The engine
page shows "Followed a 8-for-1 split" on the trade (`splits` on each row),
and a gap marked as a real move after the hold (`splitUnconfirmed`). Top
Picks' own split rescale keeps strikes to three decimals too, so a contract
both hold still matches.
Test: `node scripts/engines-split-smoke.mjs` (also run by `engines-smoke.mjs`).

## Same contract on two engines

When two engines, or an engine and Top Picks, pick the exact same contract
(ticker, expiry, strike, call or put):

- Whoever held it first owns the one paper position.
- The other still records the trade on its own track record, labeled "Held by
  <engine>". It is not bought a second time.
- The holder's trade is labeled "Also on <engine>".
- Open picks shows a note when a Top Picks trade shares a contract.

The engines flag this themselves when they open a trade. The mirror also
checks, which catches Top Picks opening a contract an engine already holds.

Limits to know:

- The follower's result is tracked on option mids, not on a fill, because it
  has no fill.
- When the holder closes first, the paper position is sold. The follower's
  trade carries on in its own record on mids until its own exit.
- A different strike or expiry on the same stock is a different contract and
  is bought normally.

## Webull paper mirror

`lib/webull-mirror.mjs` reads both records at each mirror run: Top Picks rows
first, then engine rows. Every ledger trade carries `engine`, so reports split
cleanly:

- `/api/auth/webull-mirror` returns Top Picks trades only, as before.
- `?scope=engines` returns engine trades, `?scope=all` both. CSV downloads
  take the same parameter.
- The Top Picks Real fills tab never shows an engine trade.

If the engines' record cannot be read, the Top Picks mirror still runs and
engine trades already in the ledger are held as they are for that run.

**Which engine made a trade (2026-11-16).** Four labels, all from the same
stored `engine` field:

- The trade ID starts with the engine's tag (`TEC:AAPL-C-...`).
- The order ID sent to Webull starts with `ms` plus the tag in lower case
  (`mstec...`, `msrev...`), 30 characters as before. A Top Picks order is `ms`
  plus 28 hex characters, which can never spell a tag. Orders sent before this
  change keep the ID they were sent with (plain `ms`). Whether the Webull app's
  own order screen shows this ID has not been checked; the API and exports do.
- Both CSV downloads have a `made_by` column (the engine's name, or "Top
  Picks"; never blank), and the orders CSV has `webull_order_prefix`.
- The Strategy engines page shows "Made by" and the order prefix per trade.
  The full order ID is never sent to the browser.

## Learning

Each engine checks its own results and tightens itself, inside fixed limits
(`lib/engines/learn.mjs`):

- **Brake.** Five losses in a row, or the last eight trades averaging -20% or
  worse, pauses new trades for five sessions.
- **Setup mute.** A setup whose 40+ results are clearly losing stops trading.
- **Market-type stand-down.** A market type whose last results are clearly
  losing is skipped.
- **Entry bar.** Moves up when trades just over the bar lose and higher scores
  did better; down when setups just under it would have won. It stays inside
  the engine's limits. Fundamentals enters by rank and has no bar to
  move.

A mute, a stand-down and a bar move each need a result unlikely to be luck.
Learning can only hold an engine back. It never adds size, slots, setups or
data, and it never touches Top Picks.

**Shadow trades.** A setup the engine saw and did not buy (muted, under the
bar, standing down, no free slot) is tracked as a shadow trade: priced like a
real one, never sent to the paper account. Shadow trades are how a muted
setup earns its way back, and they show what each limit costs. A shadow trade
never blocks a real one.

**Starts on shadow.** Six setups lost more than 3% a trade in both halves of
the first history test. They are tracked from day one and start trading only
when 40+ shadow trades average +5% or better. Five remain since Macro's
VIX-curve-back-to-normal setup was dropped (2026-11-17).

Every change bumps the engine's rules version (`TEC-2`, `TEC-3`, …), goes in
its change log and is stamped on new trades, so the record can be split by it.

Top Picks learns through its own loop (`docs/self-loop.md`), which stays in
shadow until the Owner switches self-tuning on. Nothing here changes that.

## History test

`node scripts/engines-backtest.mjs --long <dir>` replays Technicals, Reversion
and Macro day by day through the same `stepBook` code over the long-history
download, with modeled option prices (Black-Scholes at 1.15x realized
volatility) and 3.5% of premium taken as costs per round trip. It writes
`research/engines/results/latest.json` (aggregates only), which the page shows
split by time period, Regime Lab market type and macro environment.

Three versions of each test: every setup with no learning, shadow-start setups
held back with no learning, and the engine as it runs (learning on). Each is
compared with books that bought the same kind of contract on random days.

Result, 2007 to 2026, as each engine runs (learning on, the Allocator
advising), with share trades scored on their own lines. Rerun on 2026-11-17
with the money-leak fixes (rules 3; option trades at about $2,000 of premium,
so the option dollars are not comparable with the rules 2 table below):

| Engine | Kind | Trades | Average trade | Dollars |
|---|---|---|---|---|
| Technicals | options | 92 | +1.4% | +$1,406 |
| Technicals | shares | 1,158 | +0.9% | +$51,096 |
| Reversion | options | 884 | +7.7% | +$135,090 |
| Reversion | shares | 53 | +0.6% | +$1,656 |
| Macro | options | 490 | +2.2% | +$20,071 |

Rules 2 (shares for the slow setups, one contract per option trade), rerun
the same day after a fix to the slot count (a run's own new trades were
counted twice against an engine's free slots):

| Engine | Kind | Trades | Win rate | Average trade | Dollars | Random entries | Beat random |
|---|---|---|---|---|---|---|---|
| Technicals | options | 194 | 42% | -3.6% | -$8,501 | -6.6% | 90% of books |
| Technicals | shares | 1,347 | 46% | +0.8% | +$52,209 | +1.0% | 30% |
| Reversion | options | 1,136 | 46% | -1.7% | -$3,273 | -3.9% | 80% |
| Reversion | shares | 39 | 59% | +1.8% | +$3,419 | +0.6% | 70% |
| Macro | options | 490 | 51% | +2.2% | -$6,311 | -7.9% | 100% |

Before the share change (every call an option): Technicals 1,043 trades,
-2.3% a trade, -$23,675; Reversion -$7,272; Macro -$7,473.

Honest read: buying shares instead of calls turned Technicals from a steady
loser into a winner, but its share trades did no better than random share
buys in the same names (they beat 30% of random books): the gain is the
stocks' own rise, not the timing. Reversion's capitulation shares and Macro
did better than random. No option side shows a reliable profit after costs.
The learning rules worked as a brake, not an edge.

Core engines, 2007-02-01 to 2026-11-06, scored as portfolios against SPY
bought the same day:

| Engine | A year | SPY a year | Total | SPY total | Worst drop | SPY worst drop | Invested | Swaps |
|---|---|---|---|---|---|---|---|---|
| Trend follower | 14.1% | 10.6% | +1,242% | +631% | -30.7% | -55.2% | 94% | 33 |
| Momentum basket | 27.9% | 10.6% | +12,777% | +631% | -40.5% | -55.2% | 93% | 539 |

The Trend follower's edge is mostly sidestepping 2008 (+0.6% against -36.8%)
and 2022 (-11.6% against -18.2%); it trailed in rebounds (2009 -7.3% against
+26.4%, 2019 +12.0% against +31.2%). The Momentum number is the most
flattered result in this test: it picks the ten strongest of today's 85
covered names, which are largely the names that went on to win. On a
1,000-name list of the time the same rule made about 21% a year, not 28%.

What the test cannot see:

- Real spreads and real implied volatility are not in the history.
- The names are today's list, so companies that failed are missing.
- The shadow-start setups were picked with hindsight on this same history.
- Share trades use split-adjusted prices as they are and enter at the open.
- Earnings and Fundamentals need report dates and EPS from the private store,
  so they are not in the long run. Every build replays them over the bars it
  holds (the "Recent replay" on the page). Pass `--earnings FILE` with a
  hydrated `earnings-history.json` to include them.
- Flow has no stored history. It is judged forward only, on its paper record
  and its shadow trades.

## Allocator (2026-11-17)

`lib/engines/allocator.mjs`. The Allocator picks no trades. Before each
signal-engine trade it looks up how that setup has done, keyed by engine,
setup, side and instrument (`allocKey`: `engine|setup|side|o` or `|s`), in
today's Regime Lab market type and everywhere, and blends the two:
expected = cn/(cn+30) x the average here + 30/(cn+30) x the average
everywhere (`allocDecide`). Options count % of premium, shares % of the
share price x 5 (as in the learning rules). Fewer than 30 results: "new",
normal size. Expected at or under zero: "closed". Above zero: a size
w = expected / 4, clamped to 0.1x-2x.

- **Its record.** Every finished signal trade, real and shadow
  (`allocObserve`), on top of a starting record from the history test's
  every-setup run (`research.allocPrior`, counts and sums only).
- **Real option prices (2026-11-23).** The starting record is read from
  `research/engines/allocator/latest.json` when that file exists
  (`loadEnginesResearch`, `realAllocPrior`), else from the main history run's
  `allocPrior` in `research/engines/results/latest.json`, which prices options
  on modeled volatility (1.15x realized) and read dip-buying calls far better
  than they did on real prices. The file is written by hand with
  `node scripts/engines-alloc-prior.mjs --long DIR --cboe DIR --fg FILE`: the
  same every-setup run (`researchBase`, `allocPriorOfRaw`) with the engines'
  current rules and each option priced on real 30-day implied volatility
  through `runBacktest`'s `ivAdj` hook (the Cboe index for SPY, QQQ, IWM, AAPL,
  AMZN, GOOGL, GS, IBM, TLT, GLD, SLV, USO, else k x VIX^0.7, the loser brake's
  pricing). Share trades are priced on the stock as before (their counts move
  a little, since option prices change which trades take the slots). First run, 2007-01-03 to 2026-11-06,
  3,496 trades. Against modeled prices on the same rules, the extreme-fear
  bounce calls went from +23.9% a trade to -5.2%, the washout calls from
  +10.2% to +0.6%, TLT rates-fall calls from +8.0% to +3.0% and the VIX-curve
  puts from +1.7% to -5.2%. On advise this changes no trade (the read
  is stamped, not sized, `ENGINES_FIX_ALLOC_ADVISE`); it changes what the
  Allocator would do if switched `on` and its own dollar line. Rerun it after a
  rule change to a history-tested engine.
- **A shares twin reads its own row (2026-11-23).** The extreme-fear bounce
  test opens an option and a shares twin; each now carries the read of its
  own row (`readFor` in `book.mjs`), where the twin used to carry the option
  row's. The hold-back stays one call per signal.
- **Older rows.** A row the rules no longer reach (an option call on a setup
  that buys shares only, a retired put side) keeps its record but is left off
  the page (`allocRowLive`, `oldRows`).
- **Modes** (`ENGINES_ALLOCATOR`). `advise` (the default): every trade opens
  and carries the read as `alloc` (`{ w, status, ev, n, cn, cell, mode }`);
  the page counts the closed trades it would have held back and what they
  made (`allocBook` `heldUsd`: below zero, holding back would have helped).
  `on`: a "closed" setup's trade is held back and tracked as a shadow trade
  ("held back by the Allocator"), so the setup keeps a record and can earn its
  way back. `off`: not run. In every mode the size is a scored dollar line
  only; no lot is resized. The core engines are not allocated.
- **Why it advises by default.** In the history test (Technicals, Reversion,
  Macro, learning on), holding back lowered the dollar total in both runs:
  starting from nothing, $37,543 without it and $16,471 with it; with the
  2007-2016 record carried into 2017-2026 (the way it runs live), $18,391
  and $7,217. On the same trades, the ones it would have held back made
  money ($10,730 over 919 trades, and $14,165 over 252): its read was right
  on Macro (the Macro trades it would have held back lost money in both runs)
  and wrong on Technicals and Reversion. Its sizes lowered the total starting
  from nothing and were flat with the record. The advising run's live count
  is the test of whether that changes.
- **Page.** Strategy engines → Allocator tab: today's market type, every
  setup's read (size, expected, results here and everywhere, live vs history
  count), the live counts, and the history test with the note read from the
  numbers. Candidates and open trades carry an Allocator line.

## Switches

| Switch | Where | Effect |
|---|---|---|
| `ENGINES` | GitHub repo variable | Unset = on. `pause` = manage open trades, open none. `0` = freeze (files carried forward untouched) |
| Strategy engines | Owner Settings → Data & desks | The same switch on the site: On, Manage open trades only (`pause`), Frozen (`off`). Applies from the next Top Picks run. A repo variable, when set, wins |
| `ENGINES_OFF` | GitHub repo variable | Comma list of engines that open no new trades (`earnings`, `macro`, `technicals`, `fundamentals`, `flow`, `reversion`, `trend`, `momentum`, `rotation`, or their tags) |
| `ENGINES_ALLOCATOR` | Owner Settings → Data & desks → "Engine Allocator" (no repo variable) | Unset / `advise` = the Allocator records its read on every signal trade and holds nothing back. `on` = it holds back setups expected to lose in today's market type (shadow trades). `0` = not run |
| `ENGINES_SHARES` | Owner Settings → Data & desks → "Engines buy shares for slow setups" (no repo variable) | Unset = on. `0` puts every setup back on calls; open share trades run to their exits |
| `ENGINES_MIRROR` | Vercel env | `0` stops new engine trades entering the paper account. Trades already there keep being managed and closed |
| `ENGINES_FIX_RETIRE_PUTS` | Owner Settings → Data & desks | Unset / on = Reversion's spike fade and Technicals' range breakdown open nothing. `0` brings them back for new trades |
| `ENGINES_FIX_BOUNCE` | Owner Settings → Data & desks | Unset / on = the washout bounce buys ~0.3-delta calls about 21 days out with a -60% stop. `0` = the engine's 0.6-delta calls and -35% stop |
| `ENGINES_FIX_SIZE` | Owner Settings → Data & desks | Unset / on = option trades record about $2,000 of premium. `0` = one contract, as before. Webull buys the record's `qty` (1 to 200) unless Owner Settings `WEBULL_QTY` is off |
| `ENGINES_FIX_TEC_SHARES` | Owner Settings → Data & desks | Unset / on = Technicals' share trades stop 3 ATR under the entry. `0` = the setup's own stop or 2 ATR |
| `ENGINES_FILL_BASIS` | Owner Settings → Data & desks | Unset / on = new option trades book the ask going in and the bid coming out (triggers stay on the mid). `0` = the mid both ways |
| `ENGINES_SPLIT_GUARD` | Owner Settings → Data & desks | Unset / on = open trades follow a stock split (levels divided, count multiplied; see "Stock splits"). `0` = old prices marked on the new tape |
| `ENGINES_RISK_SIZE` | Owner Settings → Data & desks | Unset / on = each trade risks about `ENGINES_RISK_USD`, 1 contract up to `ENGINES_MAX_QTY` and `ENGINES_MAX_PREMIUM_USD`, or up to `ENGINES_SHARES_MAX_USD` of stock ($250,000; $25,000 before 2026-11-23). `0` = the rules 3 sizing |
| `ENGINES_MAX_QTY` | Owner Settings → Data & desks | The most contracts a risk-sized option trade buys, 1 to 200 (default 200 since 2026-11-23; 25 from 2026-11-20, 10 before). A cap other than 10 is a dated rules step; changing it later is logged as a rule change. The Riskier dial stops there too |
| `ENGINES_RISK_USD` | Owner Settings → Data & desks | The risk budget a trade, $500 to $10,000 (default $10,000 since 2026-12-01, $2,000 before) |
| `ENGINES_SIZE_MULTIPLIER` | Owner Settings → Data & desks | Unset / on = the conviction multiplier (0.5x to 2x, parts on each trade). `0` = the flat risk size |
| `ENGINES_TEC_SHARES_ONLY` | Owner Settings → Data & desks | Unset / on = Technicals buys shares only (squeeze puts and rally fade retired). `0` = its rules 3 setups |
| `ENGINES_CRASH_STANDASIDE` | Owner Settings → Data & desks | Unset / on = Reversion's washout bounce stands aside after a one-day drop of 7%+ in the prior five sessions. `0` = it buys anyway |
| `ENGINES_FEAR_BOUNCE` | Owner Settings → Data & desks | Unset / on = the extreme-fear bounce test (one call plus a shares twin under fear and greed 25). `0` = not run |
| `ENGINES_INSTRUMENT_<ENGINE>` | Owner Settings → Data & desks | Per signal engine (`EARNINGS`, `MACRO`, `TECHNICALS`, `FUNDAMENTALS`, `FLOW`, `REVERSION`): `both` (the default since 2026-12-02, `INSTRUMENT_DEFAULTS`: an option plus a shares twin), `default` (the registry, each setup's own), `options` or `shares` (call signals buy stock; puts stay options) |
| `ENGINES_TRIAL_RSI2_DIP` | Owner Settings → Data & desks | Unset / on = Reversion's RSI(2) dip paper trial buys shares (own 4 slots, 2 a run, no learning). `0` = retired for new trades. Opens nothing while `ENGINES_SHARES` is `0` |
| `ENGINES_TRIAL_FEAR_INDEX` | Owner Settings → Data & desks | Unset / on = Macro's index-fear paper trial buys SPY, QQQ and IWM shares after Fear & Greed first closes under 25 (own 3 slots, no learning). `0` = retired for new trades. Opens nothing while `ENGINES_SHARES` is `0` |
| `ENGINES_TRIAL_BIG_ORDER` | Owner Settings → Data & desks | Unset / on = Flow's Webull big-order paper trial buys shares (own 3 slots, one a run, 10 sessions). `0` = retired for new trades. Opens nothing while `ENGINES_SHARES` is `0` |
| `ENGINES_TRIAL_OPTION_SURGE` | Owner Settings → Data & desks | Unset / on = Flow's option-call surge paper trial buys shares. `0` = retired for new trades |
| `ENGINES_TRIAL_STRADDLE` | Owner Settings → Data & desks | Unset / on = the Earnings engine's straddle paper trial buys a call and a put before a report when past moves are 1.15x+ the straddle's price (2 a day, 4 open, sold at the 11:00 run on the reaction day). `0` = retired for new trades (open ones are still sold on schedule). Runs with `ENGINES_SHARES=0` too |
| `ENGINES_TRIAL_MONTH_END` | Owner Settings → Data & desks | Added 2026-12-22. Unset / on = Macro's month-end rebalance paper trial buys $25,000 of TLT or SPY shares on the month's third-to-last session (own slot, no learning). `0` = retired for new trades. Opens nothing while `ENGINES_SHARES` is `0` |
| `ENGINES_RUNIN_BY_IV` | Owner Settings → Data & desks | Unset / on = the earnings run-in buys shares when options are rich or very rich. `0` = calls, and very rich skips |
| `ENGINES_CONV_NO_SCORE` | Owner Settings → Data & desks | Unset / on = Reversion's and Macro's size leaves the setup score out. `0` = the score part is back |
| `ENGINES_FUN_PUTS5` | Owner Settings → Data & desks | Unset / on = Fundamentals holds up to 3 calls and 5 puts (8 slots). `0` = 5 slots, 2 puts. Read only while `ENGINES_FUN_PUTS_DOWN` is off |
| `ENGINES_FUN_PUTS_DOWN` | Owner Settings → Data & desks | Added 2026-11-28. Unset / on = Fundamentals puts open only in a downtrend (close under the 50-day, the 50-day under the 200-day and lower than 10 sessions ago), 3 calls and 3 puts. `0` = puts in any trend, slots from `ENGINES_FUN_PUTS5`. Since 2026-12-01 on means 10 slots, 5 calls and 5 puts (the bigger budget and more room) |
| `ENGINES_FUN_SHARES` | Owner Settings → Data & desks | Added 2026-11-28. Unset / on = the top of the Fundamentals rank buys shares (3 ATR stop, no target, 60 sessions, out when it leaves the top third). `0` = calls, +50% / -40% |
| `ENGINES_FUN_WEIGHTS` | Owner Settings → Data & desks | Added 2026-11-28. Unset / on = the Fundamentals rank weighs earnings power 60%, quality 30%, price 10%. `0` = 40 / 30 / 30. A change re-ranks every stock once |
| `ENGINES_PUT_MAX_QTY` | Owner Settings → Data & desks | The most contracts a risk-sized engine put buys, 1 to 200 (default 100 since 2026-11-23; 10 from 2026-11-20), never over `ENGINES_MAX_QTY` |
| `ENGINES_MAX_PREMIUM_USD` | Owner Settings → Data & desks | Added 2026-11-23. The most premium a risk-sized option trade buys, $1,000 to $1,000,000 (default $200,000), whichever of this and `ENGINES_MAX_QTY` comes first; never under one contract. A rules key part (`prem:`), so a change is logged as a rule change |
| `ENGINES_PUT_MAX_PREMIUM_USD` | Owner Settings → Data & desks | Added 2026-11-23. The most premium a risk-sized put buys (default $100,000), never over `ENGINES_MAX_PREMIUM_USD` (`putprem:` in the downtrend pack's key) |
| `ENGINES_SHARES_MAX_USD` | Owner Settings → Data & desks | Added 2026-11-23 ($25,000 before). The most stock a risk-sized share trade buys, $1,000 to $1,000,000 (default $250,000); the Riskier dial and the tape stop there too (`shcap:` in the key) |
| `ACCOUNT_LIMIT_SHARES_USD` | Owner Settings → Account limits | Added 2026-11-23. Cap on open engine stock at cost (every share trade, core holding and trial), default $1,000,000, 0 = off. A new share trade that would pass it is not opened (record: `account limit: open engine stock cap`; Webull: not bought, never later) |
| `ENGINES_NEWS_GATE` | Owner Settings → Data & desks | Unset / on = a news spike with a souring tone holds back new longs on that stock, a brightening one new puts (tracked as shadow trades). `0` = no gate |
| `ENGINES_TAPE_SIZE` | Owner Settings → Data & desks | Unset / on = new signal-engine longs are sized by the Top Picks tape's multiplier (0.4x severe risk-off); puts keep their size. `0` = full size |
| `ENGINES_DOWNSIDE` | Owner Settings → Data & desks | Unset / on = Downside puts opens puts on a risk-off tape. `0` = it opens nothing new; open puts run to their exits |
| `ENGINES_ROTATION` | Owner Settings → Data & desks | Unset / on = the Multi-asset rotation opens holdings. `0` = it opens nothing new; a holding already open still closes when a monthly check drops it, and nothing replaces it |
| `ENGINES_LOSER_BRAKE` | Owner Settings → Data & desks | Unset / on = a signal setup with 30+ closes (history test plus live) and t under -1 sizes new trades at 0.5x, never under 0.25x with the tape step, always at least one contract or share. `0` = full size |
| `ENGINES_TEC_NO_SCORE` | Owner Settings → Data & desks | Unset / on = Technicals' size leaves the setup score out. `0` = the score part is back |
| `ENGINES_VARIANTS` | Owner Settings → Data & desks | Unset / on = the variant shadows run beside their engines on paper (never mirrored, never in the record). `0` = none run; their books are kept |
| `ENGINES_FIX_DEAR_FULL` | Owner Settings → Data & desks | Unset / on = Downside's too-dear check reads the full risk budget (one put up to $4,000 opens; the half budgets set the count). `0` = it reads the halved budget |
| `ENGINES_FIX_ALLOC_ADVISE` | Owner Settings → Data & desks | Unset / on = on advise the Allocator's read is recorded but does not move the conviction size. `0` = it moves the size on advise too |
| `ENGINES_FIX_HELD_SAME_SIDE` | Owner Settings → Data & desks | Unset / on = the "already open" size cut counts only same-side signal-engine and Top Picks trades. `0` = every holding counts, core engines and the other side too |
| `ENGINES_FIX_SLOT_RETRY` | Owner Settings → Data & desks | Unset / on = a signal turned away for a slot or the run limit is shadowed once and can open at a later run. `0` = it is marked done |
| `ENGINES_FIX_RUNIN_EARLY` | Owner Settings → Data & desks | Unset / on = new earnings run-in trades close at the first run (11:00 or 15:30) of their last day. `0` = 15:30 only |
| `ENGINES_BOUNCE_SKIP` | Owner Settings → Data & desks | Unset / on = Reversion opens no new washout bounce or RSI(2) dip while VIX is under 30 and the market is grinding lower (SPY under its 50-day, more than 60% of covered names under theirs; the rate-hike part was dropped 2026-11-22); `0` / off = both trade in every market. A dated rules change on Reversion (bounce skip rules, 2026-11-22). |
| `ENGINES_FIX_CONTRACT_FIT` | Owner Settings → Data & desks | Unset / on = an option is taken from the expiry nearest the ideal only when its best strike is within 0.15 of the target delta, else the best fit over the first four expiries; `0` / off = the first expiry with any passing strike. A dated rules change (trade audit fixes, 2026-11-24). |
| `ENGINES_FIX_LIQUIDITY` | Owner Settings → Data & desks | Unset / on = a strike needs open interest 50 and 10 traded today, or open interest 100; `0` / off = open interest 50 or 10 traded. Same rules step. |
| `ENGINES_FIX_SHARE_RISK` | Owner Settings → Data & desks | Unset / on = a risk-sized share trade counts at least 1 ATR or 2% of the price of risk a share (the stop is unchanged); `0` / off = the stop distance alone. Same rules step. |
| `ENGINES_OPT_TIME_EXITS` | Owner Settings → Data & desks | Unset / on = Reversion and Macro option trades open with no premium target, stop or stock levels, held for their sessions and sized on the whole premium; `0` / off = the fixed exits. A dated rules change (exit pack, 2026-11-27). |
| `ENGINES_TEC_NO_TARGET` | Owner Settings → Data & desks | Unset / on = Technicals share trades have no price target (the 3 ATR stop and the session limit stay); `0` / off = the 3 ATR target. Same rules step. |
| `ENGINES_LIVE_VIX` | Owner Settings → Data & desks | Unset / on = on the run day the engines' market read (`buildMacro`) uses the day's VIX and VIX3M quote from the bake's macro backdrop, only when that quote is stamped today; `0` / off = the prior close, as before. The history test always reads the prior close. A plain switch, not a rules step (2026-11-22). |
| `ENGINES_EVERY_RUN` | Owner Settings → Data & desks | Added 2026-12-07. Unset / on = every in-session build (10:00, 11:00, 12:00, 13:30, 14:30, 15:30 ET) is a full engine run: marks, exits, learning and new trades. `0` / off = new trades at 11:00 and 15:30 only, the other builds manage open trades (as before 2026-12-07) |
| `ENGINES_EXTENDED` | Owner Settings → Data & desks | Added 2026-12-07. `entries` (default) = the 16:10 build and the pre-market passes open and close share trades, after-hours and pre-market passes sell. `exits` = the extended passes sell only. `off` = regular hours only. Overnight (20:00-04:00 ET) is always sell-only; options, puts and core engines never trade outside 09:30-16:00 |
| `ENGINES_OPTION_MIDDAY` | Owner Settings → Data & desks | Added 2026-12-22. Unset / on = engine option trades open from the 12:00 ET run, and an option's time limit and days-to-expiry exit wait for it that day. `0` / off = options trade at every run. See "Midday options and close entries" below |
| `ENGINES_CLOSE_ENTRY` | Owner Settings → Data & desks | Added 2026-12-22. Unset / off = Reversion's channel-low paper trial buys the next morning. `1` / on = it buys its shares at the 16:10 ET run on that day's finished bar; needs `ENGINES_EXTENDED=entries` |
| `ENGINES_RUNIN_REREAD` | Owner Settings → Data & desks | Added 2026-12-30. Unset / on = an open run-in trade's sale day follows its report date at every run. `0` / off = the day set when it was bought. See "Run-ins follow the report date" below |
| `ENGINES_RUNIN_DEAR_SHARES` | Owner Settings → Data & desks | Added 2026-12-30 (rules step 37 on Earnings). Unset / on = the earnings run-in buys the shares alone when options are very rich. `0` / off = it buys nothing then. See "Run-ins with very rich options" below |
| `ENGINES_HELD_HALF` | Owner Settings → Data & desks | Added 2027-01-02. Unset / on = shares left over after their option closed count as holding the stock. `0` / off = they never do. See "Repairs from the December 28 audit" below |
| `ENGINES_SKIPPED_MOVES` | Owner Settings → Data & desks | Added 2027-01-02. Unset / on = the entry EV gate's forecast also counts how the stocks of skipped trades moved. `0` / off = real closes and the history test only. See "Entry EV gate" below |
| `ENGINES_CLOCK` | GitHub repo variable | Added 2026-12-07. Unset = the slot chain runs (`engines-clock.yml`: the 12:00 / 14:30 builds and the extended-hours passes). `off` = no slot is dispatched; the regular cron-job.org builds are unaffected |
| `TRADE_POP` | Owner Settings → Research | Unset / on = every new engine trade (and every Top Picks trade) gets a stated chance of profit at entry and its outcome at the close, shown on Open picks with a Why and graded in the Chance of profit check (`docs/trade-pop.md`). Off = no new stamps. Changes no trade |
| Owner controls | Strategy engines page → Controls; kill switch Owner Settings → Account limits → `OWNER_CONTROLS` | Stop new trades, Avoid (optionally closing open trades as `owner-avoid`), Watch closely, Flag a catalyst and the Risk dial, from the next Top Picks run. Off = nothing saved applies. See "Owner controls" below |
| `ACCOUNT_LIMIT_OPEN_USD`, `_DAY_LOSS_USD`, `_NAME_USD`, `_NEW_PER_DAY` | Owner Settings → Account limits | All 0 = off. Caps on open option premium, a daily loss stop, money per stock across engines and new trades a day; a trade a limit holds back is not opened and not shadowed. A limit never closes a trade |

## Owner controls (2026-11-19)

Full spec: [`owner-controls.md`](owner-controls.md). In the book
(`stepBook` input `controls`, built by `readOwnerControlsForRun` in
`build.mjs`):

- **Stop new trades** opens nothing (not even shadow trades); every exit runs.
- **Avoid** opens nothing on the stock in any engine. With "close its open
  trades", a trade opened before the avoid closes as `owner-avoid`: counted on
  the record, but it sets no loss cooldown and learning and the Allocator
  never see it.
- **Watch closely** puts the stock at the front of each engine's queue for
  five sessions. No bar is lowered.
- **Risk dial** (until Friday's close): Safer = half the contracts or shares,
  entry bar +5, one new trade a run across the engines. Riskier = 1.5x the
  contracts or shares (at most the contract and premium caps, 200 and
  $200,000 unless set in Owner Settings, and a share trade at most the share
  cap, $250,000, unless a trade already had more; 25 before 2026-11-23, 10
  before 2026-11-20),
  bar -3, and back to the normal size when 1.5x would pass an account limit.
  Core engines keep their size and have no bar.
- **Account limits** (above) count signal and core option premium and money
  per stock; core engines are not counted against the daily loss stop or the
  new-trades count.
- Each run keeps every scored row by stock (`state.checks`, `checks` in
  `engines.json`) for the page's read-only **Check this stock**, and the run
  log records `controls`. New trades carry `ownerControls`.
- **Webull mirror:** Stop, Avoid or a limit logs a new record trade
  `skipped` with `ownerHold`; it is never bought later. Mirror health counts
  them as held, never as an issue. Exits are untouched.
- The history test passes no controls, so its result is unchanged.


## Never-trade list (2026-11-23)

Owner: "VIX should not be traded at all but should be used as a market
gauge", then "Same for USO". `lib/never-trade.mjs` holds the list: VIX and
its options (`VIX`, `^VIX`, `VIXW`), every VIX product (`UVXY`, `UVIX`,
`VIXY`, `VXX`, `VIXM`, `VXZ`, `SVXY`, `SVIX`) and `USO`. It is code, not a
setting: no Owner Settings switch, Owner control (the `OWNER_CONTROLS` kill
switch included), repo variable or Vercel value lifts it.

- **Engines** (`stepBook`): a listed name is dropped from every engine's
  candidates before any rule and shown as skipped by rule ("never traded");
  `consider` refuses it again, so it opens no trade and no shadow trade. An
  open trade or shadow trade on it closes at the run's mark as `never-trade`
  (this wins over the trade's own exit on the same run); like `owner-avoid`
  it sets no cooldown and learning, the Allocator and the loser brake never
  see it.
- **Rotation**: listed funds stay ranked (the page and the read show them as
  gauges, and the read's text names them) but are never held; the next fund
  down takes the place. A stored target for the month that holds a listed
  fund is read again the same month (`standCore`).
- **Top Picks** (`buildTopPicks`): a listed name is held off before every
  other gate (`rosterMeta.neverTradeHeld`, gate trace `never-trade`) and never
  takes an AI grader slot (`aiGraderCandidates`); its grade still shows. An
  open record trade on it closes as `never-trade`.
- **Webull mirror**: a record trade on a listed name is logged `skipped`
  ("Not bought: ... never-trade list") before the Owner controls gate, and
  `place` refuses any entry order on it, even for a ledger row from before the
  list. Exits still go out.
- **Trade instructions**: an OPEN on a listed name carries `never_trade` in
  `blocked_by`.
- Shown read-only on Owner Settings → Account limits (`neverTrade` in the
  settings view) and beside Avoid on the Owner controls card (`neverTrade` in
  the controls view).

**Shares only** (`SHARES_ONLY`, same file, owner review 2026-11-24): `DRAM`,
`KWEB`, `EWY`, each with its reason (`MRNA` and `SPCX` keep options). The
engines may trade them as stock, never through options: in `stepBook` a call signal's instrument becomes shares
(an option twin too), and it is skipped by rule when share trades are off; a
put signal is skipped by rule (the engines never short stock) and takes no
run-limit room. Top Picks buys options only, so it holds them off right after
the never-trade check (`rosterMeta.sharesOnlyHeld`, gate trace `shares-only`)
and `aiGraderCandidates` skips them. The Webull mirror logs an option trade on
one as skipped and `place` refuses an option entry; share orders go on.
Trade instructions add `shares_only` to an option OPEN. Open option trades on
these names were left to run to their own exits.

Every read of these names as a gauge is unchanged: VIX and its curve, the VIX
pause, the bounce skip, the VIX-rollover trial (it buys QQQ), Macro's VIX
curve setups, the UVXY market tile, the heat maps and the history test.
Tests: `engines-smoke` (three never-trade checks), `entry-policy-smoke`,
`owner-controls-smoke`, `trade-instructions-smoke`, `owner-settings-browser`.

## Data checks (2026-11-24)

`lib/data-checks.mjs` checks every data feed the engines read on every bake
(5 a trading day), so a broken feed is caught by the build instead of by an
audit. Ten feeds: daily bars, option flow, Webull capital flow, GDELT news,
crowd, VIX, FRED series, Fear & Greed, sector funds and earnings dates.

Each feed gets three checks:

- **Coverage**: did it read most names? Under half of the covered names (bars:
  under 75%) is a fail, not "ok".
- **Believable values**: sane ranges per feed (`LIMITS`, `FRED_LIMITS`). A
  daily bar is a bad print when a close is zero or not a number, the high is
  under the low, a close sits outside the day's range, or a 50%+ day comes back
  within 5% of the prior close the next session. A 50%+ move that holds is a
  warning only (real moves such as SNDK or MRNA stay readable). A news spike on
  half the stocks at once is a fail.
- **Freshness**: from the latest session (sessions behind, per feed).
  Stale data that is quietly reused is marked.

States are ok / warn / fail / missing. A check that throws marks its feed
fail ("the check itself failed"). A feed whose own switch is off on purpose (`GDELT_NEWS=0`,
`CROWD=0`) reads missing and is not guarded. The feeds are built in a
function inside a try, so a bad input can never stop the bake.

**Engine guard** (`guardEngineInputs`, on the 11:00 / 15:30 runs only): a
failed feed is handed to `runEngines` as missing, which every rule already
reads as "no reading" (the news gate does not block, no VIX pause, no flow
setups, and so on). A name with a bad-print bar is left out of the views for
that run: no new entry, open trades are still marked and closed. Bad FRED
series, bad Webull names and bad sector funds are dropped one by one. The bake's
own objects are never changed (the guard works on a copy), and nothing reaches
Top Picks, a grade, a gate or the Track Record. Earnings dates are checked but
never guarded. Caveat: a name left out on the first run of a month can be
missing from that month's Momentum target, the same as a name with stale bars.

**Where it shows:** the Update Checker's "Engine data checks" table (source
health `engineFeeds`), one Owner brief finding when a feed failed (`desk`
`dataChecks`), and the Strategy engines page's data guard note (what was
skipped this run and why). The bake log prints one `[data-checks]` line.

**Switch:** Owner Settings `DATA_CHECKS` (Data & desks → Strategy engines):
`guard` (default: check and guard), `report` (check and show only), `off`.
No AI call, no new download, function or workflow. Test:
`node scripts/data-checks-smoke.mjs` (no npm script).

### Learned price checks per stock (2026-12-04)

R3 of the ML and pattern-mining roadmap. The fixed bar checks above catch only
the impossible; `lib/price-sanity.mjs` learns each name's own normal from its
last year of confirmed bars (250 before the 5 checked) and adds one feed row,
`price-sanity` ("Price data, learned per stock"), that warns about:

- **frozen**: the same close on 3+ sessions in a row and more than the name's
  longest run in its baseline year;
- **copy**: a bar whose open, high, low and close equal the day before (any
  name when the volume is equal too; otherwise only a name that repeated no
  bar in its baseline, so T-bill and dollar funds stay quiet);
- **zero-volume**: no volume on a session for a name that traded every
  baseline session;
- **spike**: a close 6+ of the name's own daily standard deviations away
  (1.4826 x the median absolute log return) and 6%+, under the 50% the fixed
  check owns, that the next close (today's quote for the newest bar) undoes to
  within a quarter, while the universe's median move that day was under 1% or a
  quarter of it and no two other names moved half as far the same way;
- **source-gap**: Yahoo's close and Webull's close for the same session
  (`webull-closes.json`, docs/webull-data.md "F") differ by more than the
  name's usual gap.

Calibrated on the bench bars (2006-2026, the 151 names in the 2026-11-20
snapshot, replayed one bake a session): spike 10 times in 20 years, none since
2022 (thin funds, a SPAC shell, UNG and UVXY days; the peers rule removed the
2023-03-13 regional banks), frozen 6 times since 2023, copy 5 times since
2019, zero volume 5 times (2015-17). Intraday high/low spikes were tried and
dropped: on this data they are real flash-crash prints (2010-05-06,
2015-08-24).

Warnings only: the row never fails, is never guarded and takes no name away
from the engines (the fixed check still does). Webull's prices never appear in
the text, only the % gap. Switch Owner Settings `DATA_CHECKS_LEARNED` (Data &
desks → Strategy engines, on by default; off = no row). Guard mode for these
rules is a later step once a few weeks of warnings have been read. Test:
`node scripts/price-sanity-smoke.mjs` (run by `data-checks-smoke`).

## Opposite-side tags and market-risk stamps (2026-11-26)

Two measure-only stamps written by `runEngines` after the book step, so the
book, learning, the Allocator, the brake, the history test and the Webull
mirror never read them.

**Opposite-side tags** (`lib/engines/opposite.mjs`). When a trade opened this
run takes the other side of a stock that another open trade holds (another
engine's, a core engine's fund or stock lot, or a Top Pick), the new trade gets
`opposes: [{ tradeId, engine, side }]` and an opposed engine trade gets
`opposedBy: [{ tradeId, engine, since }]` (at most six links each). A put bets
down; calls, shares and core lots bet up. Shares twins are left out (their
parent stands for the signal), and two new trades in one run make one pair.
A Top Pick is named on the engine trade only; nothing is written to
`picks-accuracy.json`. `oppositeScoreboard` builds `opposites` in
`engines.json`: every tagged pair, settled once both sides have closed and
count, the winner judged in dollars when both are engine trades (an option and
a share trade move by very different percentages for the same stock move),
else by % return; splits against another engine and against Top Picks, and
by engine. Shown as "Opposite sides of one stock" on the All engines tab; the
Owner brief adds a priority-3 desk finding (`desk:opposite`) while a pair is
open. Book risk (`lib/book-risk.mjs`, `bySymbol`) keeps showing today's
opposite bets. Owner Settings `ENGINES_OPPOSITE_TAG` (Research, on): off stops
new tags and hides the scoreboard; stored tags stay.

**Market-risk stamps** (`lib/market-risk-stamp.mjs`). Each new engine trade
gets `marketRisk` and each new Top Picks trade gets `entrySnapshot.risk`:
`{ v, bt, f10_3, f10_6, f10_12, f20_12, low6, hi12, oa, dec }`, the Bottom
tracker verdict of this build and the Quant labs card's chances (a 10% fall
within 3, 6 and 12 months, a 20% fall within 12, the low holding for 6 months,
a new high within 12) from the prior `quant-labs.json` (the labs run after the
engines). A stale card, or one more than 10 days old, is left out; a missing
input is never written as zero. The engines page shows only how many trades
carry it and how many closed. Read it after 30+ tagged closes before any hold
or gate is considered. No switch: it changes nothing.

Both: no AI call, no new download, no new file. Test:
`node scripts/engine-trade-stamps-smoke.mjs`.

## News events pack (2026-11-29)

`ENGINE_FIXES` step 14 (`EVENT_PACK`, key `|events:`), every signal engine and
Downside puts, Owner Settings `ENGINES_EVENT_GATE` (on). The bake hands
`runEngines` each name's high-impact company events still in force
(`engineEvents` in `lib/news-events.mjs`: a direction, on topic, not low
confidence, not an analyst note, an industry story or "other"; from the last 3
days, or 14 for news the read says lasts quarters) with its priced-in check:
the stock's own move since the story's first report, after the market and
its group (`lib/story-move.mjs`, 2026-12-22), against one of its usual own
daily moves per surprise point (at least 1% a point); every item about one
story counts once. In `consider()` after the GDELT news
gate, `eventBlock` holds back a new long against bad news and a new put
against good news while the check reads **no** or **partly**; once the move
has happened (yes), went the other way (against) or cannot be read (unclear)
nothing is held. The skipped trade is a shadow trade (Fundamentals, a standing
engine, makes none, as with the news gate). Core engines are never gated. New
trades carry `events` (type, surprise, priced) for the name. A failed
news-event data check sets `newsEvents` to null for that run. The engines page
health has `events` (names with an event, names with one not priced). Off: the
news read never holds back a trade; the rules step is the key only. History
test: no event history, so the gate has no backtest and is judged live on its
shadow trades.

## Company credit pack (2026-12-01)

`ENGINE_FIXES` step 15 (`CREDIT_PACK`, key `|credit:`), every signal engine and
Downside, Owner Settings `ENGINES_CREDIT_GATE` (on). The bake hands
`runEngines` each covered stock's own bond read (`creditFeed` in
`lib/company-credit.mjs`, spec [`company-credit.md`](company-credit.md)): its
spread over Treasuries from the iShares USIG / HYG holdings, its 5- and
20-session change against its rating bucket, and a level. In `consider()`
after the news and event gates, `creditBlock` holds back a new call or long
shares when the level is **distress** (1,000bp or more, or 100bp+ wider than
the market in 5 sessions, or 150bp+ in 20); the skipped trade is a shadow
trade. A **warning** (500bp or more, or widening hard against the market)
buys the new long at half size (`creditSizeMult`, `CREDIT_GATE.warnMult`
0.5, never under one contract or share), after the tape step; paper trials
keep their lot. Puts, core engines and stocks with no bonds in the funds are
never held back. New trades carry `credit` (level, spread, 20-session
change). A failed `credit` data check sets the feed to null for that run. The
engines page health has `credit` (names with a read, warnings, distress).
Off: the bond read never holds back or sizes a trade; the rules step is the
key only. History test: the bond history starts with this feature, so the
gate has no backtest and is judged live on its shadow trades.

## Management pack (2026-12-01)

The Owners picked two lead engines and asked the engines to manage what they
hold, not only open and close it. Three parts, each an Owner Settings switch
(Data & desks → Strategy engines). No AI call, no new download, function or
workflow.

**Lead engines (`ENGINES_LEAD`, default Macro and Reversion).** Reversion is
the pick for today's choppy, fearful market and Macro for the trend that
usually follows. A lead engine's **share** setup that the Allocator rates
above 1x in today's market type (`ad.w > 1`, a setup with a record) gets
`BOOK.lead`: 1.5x the size (held so conviction times the lead stays at or
under 2x, `combinedMax`), two more open slots and one more new trade a run.
Options, puts, paper trials, labeled tests and pooled setups are never
tilted, and the loser brake wins (a braked trade gets no lead step). Each
tilted trade carries `lead: { mult, w }` and a `lead` part on its size line.
The step switches itself off for an engine once 20 or more tilted trades have
closed and together average a loss with t under -1 (`leadObserve`,
`state.lead[engine].off`, a `lead-off` rules note); picking the leads again
starts a fresh record (`state.leadKey`). Choices: Macro and Reversion,
Reversion and Technicals, Macro and Technicals, one of them, or off. A lead
engine's rules gain a step (`leadRules`, key `|lead:1` / `|lead:0`), so the
record splits there and is never reset. **Call plus shares twin (audit
2026-12-04):** since 2026-12-02 every signal engine buys an option plus a
shares twin by default (`INSTRUMENT_DEFAULTS` "both"), which left the tilt
firing only on shares-only trades (rich options). The twin is the setup's
share trade, so it now takes the lead size step on its own Allocator row
(`leadTwinOn`, `adS.w > 1`); the option is never tilted and the pair gets no
extra slots or run room (those would open more options too).

**Position ledger and review (T1).** Every new signal-engine trade carries a
`ledger`: what would end it (stock stop, premium stop, thesis, event, time
limit, expiry) and the plan (take-profit, target, trail, scale-out, "no adds:
one entry per signal"), from `tradeLedger` in `lib/engines/book.mjs`. Each
mark writes a `review` (`reviewTrade`: time, count, verdict, what is closest:
ATR to the stop, points above the premium stop, sessions left, a report
date, the scale-out level). Display only: the existing exits still decide.
The engines page shows both in the open-trade row's detail.

**Management passes (T2, `ENGINES_MANAGE`, on).** The 10:00 and 13:30 ET
builds run `runEngines({ manageOnly: true })`: the signal engines (not the
core engines) are marked and reviewed, exits and scale-out sales fire, and
nothing opens, nothing is learned and the candidate lists stay from the last
entry run. The bake writes `engines-run.json` (gitignored); when a management
pass closed or trimmed something, `daily.yml` dispatches
`webull-mirror.yml` so the paper account copies it the same hour. Side
effects to know: a run-in trade with `exitEarly` closes at the first pass of
its exit day (10:00); the straddle's after-report sale happens at 10:00; a
news close of an engine trade can act at a management pass.

**Scale-out sales (T4, `ENGINES_SCALE_OUT`, off by default).** Signal engines only (not
Downside puts, core engines, trials, tests or straddles; `scalePlanFor`). An
option trade on a time-only setup (Reversion and Macro) with 2+ contracts
sells half the first time it is up 50% at the mid; a call-side share trade
with 3+ shares sells a third the first time the stock is 2 ATR (at entry)
over the entry (`BOOK.scale`). Once a trade (`scaleOutCheck`); the sale is
booked at the bid for options. The record keeps `scale` (when, how many of
how many, the result at the sale) and `restPnlPct`, and `optionPnlPct` is the
blend of the two parts, so learning, the Allocator, the brake and every total
read the whole trade. The Webull mirror sells the same part (`trimStep` in
`lib/webull-mirror.mjs`: the paper position's filled quantity × the fraction,
never all of it; "position too small to split" when it would be under one;
the same price ladder as an exit, six tries at most, an order still working
shows as "trim order working"). A trim Webull could not fill keeps the record
trimmed and logs the miss. The mirror's exit gap blends the trim and the
final fill. **Off by default since the pre-merge check (2026-12-01):** the
history test (2007-2026, learning on, the Allocator advising) cut Reversion
from about $195,000 to $158,000 and Macro from about +$11,000 to -$3,000;
the win rate rose from 43% to 51% but the winners it cut short were worth
more. The option part cost about $43,000 and the share part about $11,000.
`1` turns it on. Off: no part sales (a plan already on an open trade
waits); part-sold trades keep their record.

**History test of the lead tilt (2026-12-01).** Same run: the tilt added
about $200 to Reversion and nothing to Macro with the full prior; fitted on
2007-2016 and tested on 2017-2026 it was about $9,600 (2.4%) worse. The
tilt is small either way and stays on as the Owners chose. The management
passes (exits about an hour earlier on the 10:00 and 13:30 builds) cannot
be tested on daily bars.

The engines page's **Lead engines and position management** section (All
engines) shows each lead engine (lead or stepped back, its lead trades and
what the bigger size added), the scale-out sales and what selling part added
against holding all of it to the same exit, and the last management pass.
The run log marks management passes. `management` in `engines.json`
(`managementView`). Tests: `node scripts/engines-smoke.mjs`,
`node scripts/engines-mirror-smoke.mjs`, `node scripts/engines-browser.mjs`.

Not built: buying more of a winner, hedges, pair trades and the AI review of
the book from the roadmap; and the theme guard (T6).

## Bigger budget and more room (2026-12-01)

Owner, 2026-12-01: "raise the risk budget to $10,000 / the contract price
ceiling we can raise to $5,000 / technicals can be raised to 10 max,
fundamental too". A check the same day had found that the hard caps (200
contracts, $200,000 of premium, $250,000 of stock) never bound: none of the
7 option trades in `engines.json` was capped. Size was set by the $2,000
risk budget, the market tape, the contract price ceiling (twice the budget,
$4,000) and the slots.

| | Before | Now |
|---|---|---|
| Risk budget a trade (`BOOK.riskUsd`, Owner Settings `ENGINES_RISK_USD`, 500 to 10,000) | $2,000 | $10,000 default; a saved Owner Settings value still wins |
| Most one contract may cost | twice the budget, $4,000 (`riskSkipX`); `BOOK.maxCost` $5,000 never reached | $5,000 (`BOOK.maxCost`; twice the budget is now $20,000, so the ceiling decides) |
| Technicals open trades | 5 | 10 |
| Fundamentals open trades | 6 (3 calls, 3 puts) | 10 (5 calls, 5 puts) |
| Downside puts | half the budget, $1,000 | half the budget, $5,000 |
| Earnings straddle pair | about $2,000 | about $10,000 (it sizes on the budget) |

What does not move: the conviction multiplier (0.5x to 2x), the market tape
and credit cuts, the loser brake, the lead step and the risk dial all still
act on the budget; the contract, premium and share caps, the run limits,
the open engine stock cap (`ACCOUNT_LIMIT_SHARES_USD`, $1,000,000), the
Webull stock order range ($10,000 to $250,000) and every other engine's
slots. Trades already open keep their size.

What will now bind: a share trade risks $10,000 between entry and stop, so a
stop 4% away or nearer (8% at 2x conviction) buys the $250,000 share cap;
four such trades fill the $1,000,000 open engine stock cap, and later share
trades are not opened until one closes. A cheap option (about $0.50 a
contract at 1x conviction, $1 at 2x, more for a long-dated option sized on
its stop) reaches 200 contracts. Each option trade is about five times its old count.
The paper account uses no margin, so an order the cash cannot cover is logged
"Not enough cash" and skipped.

Top Picks at Webull are unchanged: they read a saved `ENGINES_RISK_USD`, else
$2,000 (`DEFAULT_RISK_USD` in `webull-mirror.mjs`). Owner Settings drops a
value equal to its default, so saving $10,000 there does not size Top Picks;
any other saved value does, as before.

Rules: one dated step on top of every signal engine and Downside puts
(`roomRules` in `config.mjs`, `ROOM_BEFORE` / `ROOM_NOW`), not a switch. Its
note names the budget, the contract ceiling and, on Technicals and
Fundamentals, the slots; the rules key is unchanged, so a running engine
logs one rules change. The older switches that set Fundamentals' slots
(`ENGINES_FUN_PUTS_DOWN`, `ENGINES_FUN_PUTS5`) still put back their own
counts when switched off (8 slots, 3 calls and 5 puts; or 5 slots, 3 and 2).
Tests: `node scripts/engines-smoke.mjs` ("bigger budget and more room"; the
older book tests run on the old slots through `oldRoom`).

## Calls back: an option plus a shares twin by default (2026-12-02)

The owner asked why the Webull book held no calls while the market rose, and
then: "I want calls back." Since the money-leak fixes (2026-11-17) and the
quantamental pack (2026-11-28) most call-side setups bought shares
(`calls: "shares"`), because their calls lost money in the 2007-2026 history
test (Technicals -2.3% a trade with every call an option; on real option
prices the option book went from +$124,398 to -$81,109) while the shares
made money. So every bullish signal looked like stock and every bearish one
like a put.

Now each signal engine's instrument choice defaults to `both`
(`INSTRUMENT_DEFAULTS` in `config.mjs`, read by `engineSwitches` when Owner
Settings has no choice saved): a call signal buys the option and a shares
twin (`twinOf`), each scored on its own line. The twin takes no slot and is
sized on its own, so a bullish signal now puts about twice the money to work.
The share trades the history test favoured keep running; the calls give live
results to set beside them. Everything that already applied to "both" still
does: a paper trial buys shares only, a contract over 2x the risk budget
keeps only the shares half, the run-in's IV swap is off (the twin is already
there; this made very rich options buy nothing until 2026-12-30), and the record logs the change as an Owner Settings rule change (the
record splits there). Puts are unchanged. Owner Settings → Data & desks,
"what its trades buy", takes any engine back to each setup's own (`default`),
options only or shares only. $0 AI.

## Per-engine NAV sizing (2026-12-02)

Owner, 2026-12-02: "for a 30m webull testing account our sizing is very small
and all over the place", then "I would want the engine to determine their
sizing based off their percieved risk and strategy." No size was tied to the
account: a fixed risk budget, fixed core lots ($50,000 / $3,000 / $10,000), a
$10,000 to $250,000 Webull order range and a $1,000,000 open stock cap, so the
paper account (net liquidation $9.99M on the Dec 1 read) was 1.4% invested
with trades $1,470 to $22,954 apart.

With Owner Settings `ENGINES_NAV_SIZING` on (the default) and an account value
known (`lib/engines/nav-sizing.mjs`):

| | Risk a trade, % of the account | Why |
|---|---|---|
| Reversion | 0.20% | tight, defined stops, short holds; best history record |
| Macro | 0.20% | index funds, wide diversification, small gap risk |
| Technicals | 0.12% | single stocks, stop at 3 ATR |
| Fundamentals | 0.10% | long holds (60 sessions), reports inside the hold |
| Flow, Earnings | 0.08% | event and gap risk |
| Downside | 0.05% | a hedge: counts the whole premium of the put (`navWhole`) |
| Top Picks at Webull | 0.10% | the mirror's risk-sized quantity |

- Each engine still sizes from its own risk unit (shares: entry minus stop;
  options: the premium at risk; Downside: the whole premium) and its own
  conviction (0.5x to 2x), tape, credit, loser brake, lead and risk dial
  steps, unchanged. Only the dollar budget they start from changes
  (`spec.navBudgetUsd` in `stepBook`; the engine's `budgetX` is not applied on
  top, since the per-engine share replaces it).
- A share trade with a report inside its hold counts at least 1.25x the
  stock's typical report move (median of the last four) as its risk a share
  (`reportRiskPerShare`, `size.report` on the trade).
- Record factor: once an engine has 30 closed trades sized by risk, its share
  moves toward 1 + 0.25 x t (t of the average result over risk, capped at 2,
  shrunk by n / (n + 30)), between 0.5x and 1.5x, at most 0.1x a week
  (`stepFactors`, `state.navFactor`, stepped on decision runs only). Every
  engine starts at 1x.
- `ENGINES_NAV_RISK_SCALE` (0.25 to 2, default 1) multiplies every engine's
  share and Top Picks' 0.10%. The caps below do not move.
- Core sleeves: Trend 10% of the account, Momentum 1% a name, Rotation 3% a
  fund; Trend and Rotation are cut at each monthly read to a 15% yearly
  volatility target (Momentum keeps its 35% basket target). New holdings take
  the new lot at the next monthly read; a holding that stays in the target is
  brought to it once a month from January 2027 ("Core rebalance" below).
- Per-trade caps: one share position 3% of the account; one option's premium
  0.5%; at most 10% of the contract's open interest (`sizing.oiPct`, `capBy:
  "open interest"`). The 200 / 100 contract caps stay.
- Book caps (`navLimitWhy`, signal engines; engine stock counts core too):
  one stock 5%, open risk (each open signal trade's risk at entry) 6%, option
  premium held 10%, engine stock 75% unless the Owner set
  `ACCOUNT_LIMIT_SHARES_USD` (then that cap applies, as before). Paper trials
  keep their fixed lots and are not held by these caps.
- Webull mirror: Top Picks risk 0.10% of the account (option premium at most
  0.5%); the engine stock order range becomes $1,000 to 11% of the account
  unless the Owner set one (the engines size each lot); open engine stock is
  held to 75% unless the Owner set a cap; opening orders keep 15% of the
  account in cash ("The account's cash floor would be passed.").

The account value is the Webull paper account's net liquidation value
(`total_net_liquidation_value` in the balance reply, `parseAccountValue`),
saved in the ledger as `account: { nav, cash, asOf }` by every mirror run
that reads the balance, plus one read at the end of a run when the saved
value is over 12 hours old. The engines use it when under 5 days old (`NAV.maxAgeDays`; 5 so a Friday read
still counts on the Tuesday after a long weekend); a jump
outside 0.5x to 2x of the last value used waits until it is read again on a
later day (`chooseNav`, `state.nav`). Else Owner Settings `ACCOUNT_NAV_USD`;
else the last read for up to 45 days (`NAV.holdDays`, `held`, 2026-12-22: the
mirror runs on the site, so while the site is paused nothing saves a new value,
and on day six the engines would have dropped to the fixed dollars, $50,000 for
a Trend lot instead of 10% of the account, and lost every % cap; the page says
how old the value is); else the fixed-dollar sizing exactly as before. The
mirror's own sizing follows the same order (`navForMirror`). The first engine run after
the deploy has no saved value yet and sizes as before.

Rules: one dated step on every engine it reaches (`navSpecs`, date
2026-12-02, key unchanged, so a running engine logs one rules change). Trades
already open keep their size (core holdings since 2026-12-22: "Core
rebalance" below). The history test and the recent replay never
pass an account value, so they are unchanged. The engines page's All engines
tab shows the plan ("Trade size from the account", `view.navSizing`).
Honest note: no per-engine weighting beat flat sizing in past tests; the
budgets follow each engine's risk shape, not a measured edge. $0 AI. Off:
Owner Settings → Data & desks → Strategy engines → Size engine trades from
the account's value. Test: `node scripts/nav-sizing-smoke.mjs`.

## Core rebalance (2026-12-22)

The account sizing above changed only what a core engine buys next. A holding
the monthly check keeps stayed at the lot it was bought with, so three weeks
after the change the Trend follower still held $49,760 of SPY against a sleeve
of 10% of a $9.96M account. In the bench (every month since 2008 as a start)
the old lots took a median of 11 months to turn over by themselves.

With Owner Settings `ENGINES_CORE_RESIZE` on (the default) and an account
value known, each core engine compares what it holds of a name with this
month's size for it, once per name per monthly target:

| | Tops up when under by more than | Sells back when over by more than |
|---|---|---|
| Trend follower | 20% | never |
| Momentum basket | 20% | 20% |
| Rotation | 20% | 20% |

- **When.** The first target it acts on is December 2026's, read on the first
  session of January 2027 (`CORE_RESIZE.from`). The verdict is stored with the
  target (`es.core.sized[symbol]`: `new`, `keep`, `add` or `trim`), so a price
  move later in the month does nothing. A change under $1,000 is left alone.
- **Buying more** opens a second lot of the same name (`topUpOf` = the first
  lot, trade ID ending `-T`), so both keep their own entry price and the
  record needs no averaging. A top-up takes no slot, counts under no per-run
  limit and is never a shadow trade. A pause, an Owner stop, an account cap or
  the cash floor holds it back like any entry, and it is tried again on the
  next entry run that month.
- **Selling back** takes the newest lot first: whole lots close as `resize`
  ("sold back to the month's size"), then part of the next one
  (`sellCorePart`). A lot can be sold down in more than one month: `t.scale`
  keeps the total (`qty`), each sale (`parts`), the count (`n`) and
  `why: "resize"`, and the trade's result blends what was sold with what is
  still held. The mirror sends each later sale as one more partial sell
  (`trimStep`).
- **When the check drops a name** every lot closes as `rotate`, as before.
- **Comparison with SPY.** The holdings-against-SPY line used one starting
  amount. It now runs in stretches (`stepCoreBench`, `bench.steps`): a new one
  starts when the money at work grows by more than a quarter, SPY is measured
  on the same dollars over the same dates, and the percentages are chained.
  Without that, $50,000 of early gains would be read against $1M.
- The rules step is dated 2026-12-22 on the three engines; switching it does
  not re-read the month's target.

What the bench said (monthly closes, 2008 to 2026, sizes as live): topping up in
one go against waiting for turnover made a median $87K more over the next 12
months and was better in 71% of 214 starts; the worst was $384K less, which is
what holding more stock into a fall costs. That run topped up on all three and
never trimmed. The rule as built, with trims on two of them, made a median $76K
more and was better in 68% of starts (worst $379K less); the Trend follower
alone made $34K of it. Keeping holdings near their size from
then on helped the Momentum basket (excess Sharpe 0.93 against 0.76, t 3.5) and
slightly the Rotation (0.44 against 0.35, t 1.5). It did not help the Trend
follower (0.61 against 0.64), which is why that one only tops up. The price of
trimming is dollars: winners that would have run past their size are cut, so on
a constant $10M the Momentum basket made $4.90M instead of $5.59M over 19 years
and the Rotation $1.48M instead of $1.55M. What it buys is smaller drops. A
second test in separate code (daily prices, 19 check days, S&P 500 members as
they were then) put the worst drop as a share of the account, averaged over the
days, at 4.7% instead of 9.3% for the Momentum basket and 2.9% instead of 3.8%
for the Rotation, smaller on all 19 days; on today's covered names the Momentum
basket's is 4.2% instead of 12.2%. The built rule was run through the engines'
own code over 2007 to 2026 and lands within 0.1% of the simulation on all three.
Prices are the day's open with 0.1% round-trip cost, the covered names are
today's list (which flatters the Momentum basket), so read the comparison
between rules, not the totals. $0 AI. Off: Owner Settings → Data & desks →
Strategy engines → Bring core holdings to the month's size. Test: `node
scripts/core-rebalance-smoke.mjs`.

## Core engines in weekly parts (2027-01-11)

A core engine read its rules once, at the month-end close, so its whole result
hung on that one day. Run on each of the 19 possible check days, the same
Momentum rules made 6.9% to 14.2% a year. That spread is luck. Hoffstein and
co-authors at Newfound Research measured it and named it
([Rebalance Timing Luck](https://www.thinknewfound.com/rebalance-timing-luck));
what they suggest is done here: split the money and rebalance each part on its
own day.

With Owner Settings `ENGINES_CORE_WEEKLY` on (the default), the Trend follower,
Momentum and the Rotation run in four equal parts from January 11, 2027
(`CORE_WEEKLY` in `config.mjs`, `spec.weekly`):

| Part | Checked at the close | January 2027 | Trades the next session |
|---|---|---|---|
| 1 | month-end | Dec 31 (the whole engine, under the core rebalance) | Jan 4 |
| 2 | 5 sessions later | Jan 8 | Jan 11 |
| 3 | 10 sessions later | Jan 15 | Jan 19 (the 18th is a holiday) |
| 4 | 15 sessions later | Jan 25 | Jan 26 |

- **Targets.** `es.core.parts[k]` holds each part's own target (`asOf`, `hold`,
  `vol`, `sized` and the rest of what one monthly target had). `standParts`
  re-reads a part at the first run after its own check day and at no other
  time, with the same rules on closes from the same day of the earlier months
  (`checkDays` and `closeOn` in `features.mjs`; SPY's calendar sets the days).
  On January 11 every part starts from the target the engine is on, so only the
  part checked on January 8 can trade. `es.core` itself is what the parts hold
  together, for the page and for `view.core`.
- **Shares.** `trade.slices` says how many open shares of a lot belong to each
  part; they always add up to the lot's open shares. A lot bought before the
  parts is split evenly once. A part buys at a quarter of the engine's lot, in
  its own lot (trade ID ending `-P1` to `-P4`, a top-up `-P2T`), and fills the
  engine's slots and run limit on its own count.
- **Leaving a name.** A part that drops a name sells its own shares
  (`partDrops`, one sale a lot a run, `parts[].drop` in `t.scale`). The lot
  closes as `rotate` when no part that owns shares in it still wants it. Like
  any core exit this runs while the engines are paused or stopped.
- **Size check.** The core rebalance's bands apply to each part's own shares
  against a quarter of the lot, once per check of that part, so a full holding
  is never cut to a quarter.
- **Late or missing data** (with the January 2 repairs below): a part's new
  reading is not traded that day when a fund it had last time has no history,
  when a fund's close for the check day has not come, or when SPY's own
  month-end close has not. The part keeps what it holds and the page says what
  it waits for (`parts[].wait`). A later run that day with the data trades it;
  from the next day on the reading is taken as it is, and read again if the
  data still comes. Momentum waits for QQQ as long as it takes, as SPY does.
- **Missed Webull buys** are tried again by lot, so by part: a lot gets today's
  stamp (`targetOn`) only when every part with shares in it has read or
  confirmed its check that day (`readToday`), tries are counted on that lot's
  own ID, and only the shares the engine still holds are bought.
- **Switched off** after it started: the engine is back on its month-end target
  at the next run. Names only later parts hold are sold, and the rest are sized
  against the full lot again at once (`again` in the signal keys lets a name
  already bought this month be bought back). Switched on again, the parts start
  from that target.
- The rules step is 28, dated 2027-01-11, on the three engines; switching it does
  not re-read a target. Before January 11 the code does exactly what it did.
- With no account value known the lots are the small fixed dollars, and a part's
  quarter ($750 on Momentum) can be less than one share, which buys none. At
  Webull the smallest stock order ($10,000) would lift such a quarter to
  $10,000, more than the whole $3,000 lot. The last account value is kept for 45
  days, so this needs a long outage.
- A lot bought late at Webull (the site was down when the engine bought it) is
  bought at the shares the record still holds: parts already sold are neither
  bought nor sold there (`coreStillHeld`, `catchUp.soldBefore` in
  `lib/webull-mirror.mjs`).
- The history test's portfolio line counts a lot sold in part for what is left.
- The account's stock cap counts what a lot in parts still holds, not its full
  first cost (`navLimitWhy`).

What the test said (the engines' own code, not a copy: one engine on its own
money, 5 basis points a side, fills at the next open, 2007-04-02 to
2026-11-20). The limit was set before the run: within 0.25 point a year of the
average of all 19 check days, with a worst drop no deeper. Each engine ran with
the sizing it has when the account value is known: Momentum with its 35%
volatility target, the Rotation and the Trend follower with their 15% target.

| | Range by check day | Average day | Four parts | Worst drop, average day | Four parts | |
|---|---|---|---|---|---|---|
| Momentum, S&P 500 members at the time | 6.85% to 14.18% | 10.62% | 10.70% | -38.4% | -38.1% | pass |
| Momentum, our own list (hindsight) | 23.49% to 29.49% | 26.32% | 26.41% | -35.1% | -32.4% | pass |
| Rotation | 8.18% to 10.98% | 9.32% | 9.08% | -26.2% | -24.8% | 0.24 under, a narrow pass |
| Trend follower | 8.88% to 12.14% | 10.86% | 11.33% | -27.7% | -27.4% | 0.47 over, a miss |

**The Trend follower missed its test and went in by the owner's choice**
("Include Trend", 2026-12-28): it landed 0.47 above the average day where 0.25
was allowed. Two things to remember when its card is decided: its old day, the
month-end, was among the best of the 19 (12.12% a year), which is luck but does
mean the parts would have earned less than that day did; and four parts starting
one to three sessions later landed 0.23 below to 0.98 above the average, so the
0.47 is mostly the day the parts start on. Its parts can hold different funds.
Each reads the 15% volatility target at its own check, so their sizes can differ
too; like the whole engine they are topped up and never cut back.

A year of one check day lands on average 5.7 points from the average day on
Momentum, 2.7 on the Rotation and 2.8 on the Trend follower; a year of the parts
1.6, 1.0 and 1.1. Do not read the small gaps in the table as precision: parts
starting one or two sessions later made 9.67% and 11.82% on Momentum, and on the
Rotation the three other starts landed 0.04 below to 0.16 above the average. The
parts are not expected to earn more, and turnover is the same (4.3 times a year
on Momentum either way), in about four times as many smaller orders. With the
parts' code on the month-end day alone, every run made the same trades as the
old code to the share. Delisted S&P 500 members have no prices, so levels lean
high; the comparison between check days is less affected.

A first round had left out the 15% volatility target on the Rotation and the
Trend follower. Without it they landed 0.02 and 0.32 above their average day, so
the two verdicts are the same.

The site's own history test and recent replay follow the same dates, so they
keep one monthly check until January 11, 2027. Top Picks is not touched. $0 AI.
Test: `node scripts/core-weekly-smoke.mjs`.

## Strategy review pack (2026-12-02)

From the strategy review of every book (owner: "should be no new puts while
fear and greed is under 20", then items 4 to 14 of the review's list). One
dated rules step on every signal engine and Downside puts (`REVIEW_PACK`,
step 17, key `|review:<fixes on>`; paper trials on the `trials5` layer,
`|trials5:<ids>`), constants in `REVIEW` (`config.mjs`). Every part is an
Owner Settings switch (Data & desks → Strategy engines), on by default; off
puts that part back for new trades, open trades keep their exits, and
nothing here reads or changes a Top Pick. No AI call, no new fetch.

**Extreme-fear put brake** (`ENGINES_FEAR_PUT_BRAKE`, `fearPutBrake`). While
CNN fear and greed reads under 20 (`REVIEW.fearPutBelow`), no signal engine,
Downside puts included, opens a new put (`fearWhy` in `consider()`). The read is
`fearRead(ctx)`: a missing reading, a stale one, or one more than 3 days
older than the run does not count, so Friday's close still counts on
Monday. The skipped put is a shadow trade (a standing engine such as
Fundamentals reads its rank again at the next run instead). The earnings
straddle trial buys a call and a put together and is not held back. In the
November 2026 loss review 6 of 8 losing engine puts were bought after the
20 November low with fear and greed at 9 to 19. Top Picks has its own "No
new puts" market mode and does not read this switch.

**Call relief reaches the engines** (`ENGINES_RELIEF_TAPE`, `reliefTape`).
The bake passes Top Picks' call relief (`callRelief`, #982) as
`callRelief`. While it is active, `tapeRead` sizes new longs at 1x instead
of the risk-off cut, and Downside opens no new put (`reliefWhy`, shadowed).

**Net the book** (`ENGINES_OPPOSITE_HALF`, `oppositeHalf`). A trade against
a side another engine or an open Top Pick already holds on the same stock
opens at `REVIEW.oppositeMult` (0.5x) after every other size step, stamped
`netted: { by, mult }` and named in the size note. Paper trials keep their
fixed lot. **Theme cap** (`ENGINES_THEME_CAP`, `themeCap`): once 4 or more
signal-engine longs are open, a broad sector group (`sectorGroupOf`) that
holds 25% or more of their dollars takes no new long (`themeWhyFor`,
shadowed; Fundamentals reads its rank again instead). Core engines, puts and
index funds are not counted; puts, index funds and paper trials are never
held back. The covered list is mostly tech on purpose, so this cap can bind
often in a tech run. **On the account since 2026-12-04 (Owner):** with an
account value (per-engine NAV sizing on, `navPlan`) the cap is a group's open
signal-engine long cost against the account, `NAV.themePct` (10%, so $1.0M at
a $10M account; `caps.themeUsd`), with no minimum count; a dated rules step on
the six signal engines (`NAV.themeDate`, added in `navSpecs`). With no account
value the share-of-longs rule above still applies. `reviewView` shows both
(`basis`, `navCapUsd`, each group's `pctNav`).

**Reversion dip ladder** (`ENGINES_DIP_LADDER`, `dipLadder`; owner pick:
stepped buying on deeper dips). When Reversion holds a washout or
capitulation call and the stock is at least 1 ATR (at entry) under the
lowest buy so far, within 10 weekdays of the first buy, it buys again in
shares at half the risk budget (`dipAdds`, run after the main pass). Three
buys a name at most; no step under the 200-day average or on a day the stock
fell 7% or more. Each step has its own 2 ATR stop, sells at the first buy's
target (else the 20-day average), lasts 10 sessions at most, takes no slot,
and is stamped `stepOf` / `step` (trade ID suffix `L2`, `L3`).

**Vehicle by IV** (`ENGINES_IV_VEHICLE`, `ivVehicle`). For an engine set to
an option plus a shares twin, a call signal whose options read rich or very
rich on the site's one IV rule (`lib/iv-richness.mjs`) buys the shares only,
stamped `vehicle`. On the 2007-2026 bench priced on real implied volatility
(every signal engine on "both"), the very rich option trades lost about
$342,000 over 309 trades (-6.3% a trade, a loss in both halves) and the rich
ones made about $23,000 over 355 (mixed: a loss before 2017, a gain after),
so the rule adds about $318,000. The bench's band is partly a VIX-scaled
stand-in for names without their own Cboe index. Puts and paper trials are
untouched; the history test has no live IV band, so the rule never fires
there.

**Learning measure-only** (`ENGINES_LEARN_MEASURE`, `learnMeasure`). The
learning layer still reads every closed trade and records what it would do
on a copy (`adaptMeasure`, `learnWould`; "Measure only, not applied: ..."),
but the engine trades at its base bar with no pause, stand-down or learned
mute (a setup that starts on probation stays on shadow until the copy would
lift it). On the bench
learning cost about $78,000 over 20 years; the loser brake and the Allocator
still hold losing setups back. The Learn tab shows what it would do.

**Three paper trials**, shares, scored apart:
- Flow score (`ENGINES_TRIAL_FLOW_SCORE`, setup `flow-score`): Flow's five
  reads (signed delta flow, Webull big-order buying, a call surge of $100,000+
  premium, a gamma wall 0-4% above the price, short covering) become one
  score from 0 to 100 (`flowScore` in `signals.mjs`, at least two reads); a
  stock above its 50-day average scoring 65 or more buys $5,000 of shares for
  up to 10 sessions. While it is on, Flow's own long setups are shadows (bearish
flow still buys puts) and its two
  older trials open nothing new (`REVIEW.flowScore.folded`). Every other
  signal trade logs the score as `flowVote` (log only). No flow history, so no
  bench.
- HYG credit ease (`ENGINES_TRIAL_HYG_CREDIT`, Macro setup `credit-ease`):
  FRED `BAMLH0A0HYM2` (read with a 2-day lag, `buildMacro` `hy*`) peaked at its
  year's 80th percentile or wider within 63 sessions, has since come in by a
  year's standard deviation, did not widen over 20 sessions, and HYG is above
  its 50-day average: $25,000 of HYG for 20 sessions, no stop or target;
  Macro trades carry `hy`. On the 2007-2026 bench on a HYG-to-IEF stand-in, 63
  trades made +0.35% a trade against +0.30% for HYG on any day (t 1.08).
- Quality dips (`ENGINES_TRIAL_QUALITY_DIP`, Fundamentals setup
  `quality-dip`): the top three names on this run's Stock picks quality-dip
  list it does not already hold (`stockPicks` passed by the bake, `qdip` on
  each view), $5,000 each, 20 sessions, a 2 ATR stop and no target. On the
  2011-2026 bench (3,221 trades) it made +1.37% a trade but trailed buying
  every covered stock on the same days (+1.48%).

**Wide-list Momentum shadow** (`ENGINES_WIDE_MOMENTUM`,
`lib/engines/wide-momentum.mjs`). Paper only, never traded or mirrored: the
Momentum basket's monthly rule on the wide tier's stored closes (about 520
S&P 500 and Nasdaq-100 names) beside the same rule on the covered list, in
`state.wideMom`, shown on All engines. On the bench a hindsight-free list
made about 9.9% a year against about 24% on the covered list.

**Variant read dates and bench replays.** Each variant shows the day it
should reach its 30 paired closes at its pace so far (`projectRead` in
`variants.mjs`) and whether that comes before its end date. The variants
whose engine opens trades on the bench were replayed over 2007-2026 on real
implied volatility against today's rules (Technicals opens none there, and
the Fundamentals, Earnings, Flow and Downside variants have no bench
history):

| Variant | Paired signals (a year) | Variant minus parent | First half / second half |
|---|---|---|---|
| `REV-bounce-shares` | 408 (20.5) | +$300,458, t 1.76 | +$138,534 / +$161,924 |
| `REV-fixed-exits` | 577 (29.0) | -$130,286, t -1.10 | -$19,554 / -$110,732 |
| `MAC-fixed-exits` | 403 (20.3) | -$27,798, t -0.30 | -$22,984 / -$4,814 |
| `MAC-fall60` | 71 (3.6) | +$7,641, t 0.68 | +$3,589 / +$4,052 |

Three ended on 2026-12-02. `REV-bounce-shares` and `ERN-runin-shares` are
merged into their parents: since #982 every washout-bounce and run-in call
is bought with a shares twin on the same signal, so the parent's own call
and twin pairs answer the same question about twice as fast. `MAC-fall60`
ended because about four signals a year cannot reach 30 paired closes in its
12 months. The rest keep running; at the bench's pace `REV-fixed-exits`
(about 24 by its end date) and `MAC-fixed-exits` (about 20) will end short
of 30; on the same signals the bench favors the live time-only exits for
Reversion (t -1.10) and shows no difference for Macro (t -0.30).

**Dip ladder on the bench.** Reversion over 2007-2026 on real implied
volatility, signal trades only: $233,591 with the ladder against $145,250
without. The 96 adds made $95,368 (t 1.91), but $90,039 of it came in
2017-2026 (65 adds) and $5,329 in 2007-2016 (31 adds); a third buy happened
once.

**History test on real IV.** The committed history test
(`research/engines/results/latest.json`, 2007 to 2026-11-20, $10,000 risk
budget) now prices options on real implied volatility. Every setup,
learning off, Reversion falls from +$766,013 (modeled, profit factor 1.71)
to +$120,445 (profit factor 1.04) and Macro from -$21,525 to -$64,284: real
IV on washout days is well above the model's 1.15x realized volatility,
which is what the IV vehicle rule acts on. Technicals opens no trade on the
bench, as before.

**Webull: the Trend follower's lot caught up** (Owner Settings
`WEBULL_CORE_CATCHUP`, live site). The Trend follower bought its lot on 17
November 2026, two days before share orders reached the paper account, so it
was never bought there. While it is still held, the mirror buys it once in a
regular session at the engine's mark now (`coreCatchUpOk`,
`applyCoreCatchUp`, `CORE_CATCH_UP = ["trend"]`); the ledger trade keeps
`catchUp: { recordEntryPrice, recordEntryIso }` and a "Bought late" label.
Since 2026-12-22 the same switch also catches up
a holding of any core engine (Trend follower, Momentum basket, Multi-asset
rotation) bought while no mirror run came for its whole entry session, as in
the site pause that began on 17 December 2026 (`coreMissedWhileDown`,
`catchUp.why: "site-down"`): the core engines buy once a month and hold, so the
account would otherwise sit out the month. It is bought once, at the mark on
the first regular-session run back; signal trades from that stretch are never
bought and stay on their engine's record (see "Webull settles the record").
Since 2027-01-02 a core buy that ended missed on a day the mirror did run is
tried again too (`coreRetryOk`, `catchUp.why: "missed"`): once a day, in a
later regular session, at the engine's mark then, while the engine still holds
the lot, up to `CORE_RETRY_MAX` (10) times (`catchUp.tries`). It waits for that
day's engine run: the engine stamps each lot it keeps with the day it read its
target (`targetOn`), and without today's stamp nothing is bought. So on the
first session of a month a holding the new month's target drops is never bought
back first. Before, a price
that ran from the limit or orders paused all day on the first session of a
month left the account out of that holding for the month, while the engine's
record kept it. The earlier orders stay on the trade marked `earlier` and count
toward no limit of the new try. Not tried again: after a "not enough cash" or
cash-floor hold, with an order in doubt or a check open, once anything filled,
or a trade the Owner controls or an account limit turned away.
One combined SPY order for Trend and the
Multi-asset rotation was not built: Webull already holds the shares as one
SPY position, separate stock orders cost the same, and one order would mix
the two engines' fills and exits.

**History test on real implied volatility.** `scripts/engines-backtest.mjs
--cboe DIR` prices options on Cboe's own 30-day index for the names that
have one and the name's modeled volatility scaled to the VIX for the rest
(`realIvAdj`, the Allocator prior's pricing); the result carries `iv`.

Tests: `node scripts/engines-smoke.mjs` (the "review pack" checks),
`node scripts/engines-browser.mjs`, `node scripts/webull-shares-smoke.mjs`
(the catch-up).

## One budget per signal (2026-12-03)

Owner, 2026-12-03 ("build 2", from the Webull book review of 2026-12-02,
doc https://claude.ai/artifact/Tpej7Nay2FtS9YFZfWsWEe). Since the calls-back
change of 2026-12-02 every signal engine buys an option plus a shares twin
on a call signal, and each leg was risk sized on a whole budget, so one
signal risked two. On 2026-12-02 Fundamentals' MU 850 call (5 contracts,
about $12,400 of risk at 1.25x conviction) and its 63-share twin (about
$12,400) carried about $24,800 on one signal, 2.5x the engine's per-trade
budget, and nearly all of the paper book's market risk. The per-engine
sizing plan said the option and its twin share one budget; the code sized
the twin from the whole budget again.

**The rule** (`ENGINES_TWIN_BUDGET`, fix `twinBudget`, constant `TWIN` in
`config.mjs`, rules step 18 "one budget per signal" on the six signal
engines, key `|twin:`). When a trade will buy a shares twin, `stepBook`
sizes the option on `TWIN.optionShare` (0.5) of the engine's risk budget and
the twin on the rest (`splitSizing` in `book.mjs`). Everything after the
budget is unchanged and applies to each leg as before: conviction, the
market tape, the credit and net-the-book steps, the loser brake, the risk
dial, the account limits and the NAV caps. Each leg's `size` carries
`twinShare` and `wholeBudget`, and its `why` ends "50% of the signal's
$X budget, the shares twin takes the rest (one budget per signal)" (the
twin: "the option takes the rest").

What keeps the whole budget:
- a signal that ends up buying one leg: options-only or shares-only
  engines, the IV vehicle's shares-only buy, an option too dear or not
  found (the shares then take the whole budget), a stock with no price to
  buy the twin at;
- shadow trades (no twin is bought), paper trials and labeled tests (their
  tested sizes), setups with a fixed contract count, core holdings and
  Downside puts (no twin).

The too-dear check still reads the whole budget (`dearBudget`), so the
same contracts qualify as before; only the count changes. Minimums are
unchanged (one contract, one share), so a contract whose risk is over half
the budget still buys one, and a twin with no stop to size from buys its usual
dollar lot as before (only its option is halved). Off: each leg on a whole budget again. Trades
already open keep their size. The engines page's review block shows the
switch. No AI call, no new fetch; nothing reads or changes a Top Pick.
Test: `node scripts/engines-smoke.mjs` ("one budget per signal").

## Gate shadows (2026-12-03)

Owner, 2026-12-03 ("yeah we can have the engine news gate tracked"), from
the audit of PRs #942-#966. The news gate (a GDELT news spike with a souring
or brightening tone, `newsBlock`), the event gate (#950, `eventBlock`) and
the credit gate (`creditBlock`) hold back new signal-engine trades. On every
engine but Fundamentals the held-back trade already runs as a shadow trade
with the same exits, so the gate can be scored. Fundamentals is a standing
engine: it reads its rank again every run, and its rank keeps the same
signal key until the month changes or the stock reports, so a shadow trade
used to be skipped there (it would have marked the signal as used and kept
the name from opening for real once the gate cleared). Its gate skips were
never measured.

**The change** (`ENGINES_GATE_SHADOW`, Owner Settings, Data & desks →
Strategy engines, on; read by `engineSwitches` as `gateShadow` and passed to
`stepBook`; `lib/engines/gate-shadow.mjs`):
- a Fundamentals name a gate holds back opens a shadow trade once, marked
  `gateHold`, and its signal is marked `w` (waiting), so the name still opens
  for real when the gate clears, exactly as before;
- while it stays gated it is not shadowed again ("already tracked as a
  shadow trade");
- when the engine opens the name for real, the shadow closes at that run's
  mark as `gate-cleared` (`clearGateShadows`, `clearedBy` = the real trade's
  ID): its result is what waiting for the gate did;
- a `gateHold` shadow is measure only: its close never reaches learning, the
  Allocator or the loser brake, so tracking it cannot change a real trade.

**The scoreboard** (`gateScoreboard`, `gates` in `engines.json`, All engines
tab "What the news, event, credit, unlock and storyline gates skipped"): every engine's shadow
trades a gate held back, by gate (`gateKindOf` reads the reason), held back /
still open / cleared later, by engine, and options and shares apart (closed,
won, average %, and a read once `GATE_READ_MIN` (200) of a kind have closed,
20 until 2026-12-23: the skipped trades lost on average = the gate helped; made
money = it cost the engine those trades). Off: Fundamentals is looked at again next run with no shadow trade,
as before; the scoreboard still reads the other engines. No rules step (no
real trade changes), no AI call, no new fetch; nothing reads or changes a Top
Pick. Test: `node scripts/engines-smoke.mjs` ("gate shadows"),
`node scripts/engines-browser.mjs`.

## Technical analysis pack (2026-12-04)

Owner, 2026-12-04: "Improve technical analysis and chart vision. Make sure we
cover more types of technical analysis and can use them in our engines that
are based on technical analysis. Like regressions, SMA, retracements, volume."
AI chart vision was offered and declined (owner: it was tried before), so all
of this is code: no AI call, no new fetch.

**The library** (`lib/technical-analysis.mjs`). One O(n) pass per symbol over
the daily bars builds every rolling array, and `features.mjs` merges them into
`featAt`, so the live bake and the history test read the same numbers:
EMA 8/21/50; linear regression channels on log price (50 and 100 sessions:
slope, R², distance from the line in residual standard deviations); ADX / +DI
/ -DI; Supertrend (10, 3); Ichimoku (9/26/52); Aroon; stochastic, Williams %R,
CCI, rate of change; on-balance volume (with its 20-day EMA and 55-day high),
Chaikin money flow, money flow index, up / down volume, 20-day VWAP and VWAP
anchored at the last swing low and high; an ATR zigzag of swings (a swing is
confirmed only once price turns 3 ATR from it, so nothing reads ahead), swing
structure (higher highs and lows), and the share of the latest up leg given
back (Fibonacci). `taSnapshot` turns the last bar into the **chart read**:
seven trend votes, a volume read, the Fibonacci levels of the leg the price is
working in, daily and monthly floor pivots, Keltner and Donchian channels,
support / resistance zones where several levels agree (within half an ATR,
each side of the price grouped on its own), six candle patterns and a
squeeze flag, plus a one-line `read`. The bake stores it as
`technicals.ta` in each public `data/<SYM>.json` (`TECHNICALS_TA=0` leaves it
out). The stock page's Overview shows it as **Technical read**, the MCP's
`get_stock` returns it as `chart_read`, and the Top Picks AI grader gets the
one line (`PICKS_GRADER_CHART`, see docs/top-picks.md).

**Five ideas, fixed before the test.** Each was run alone against the same
baseline on the 2007-2026 bench (options on real IV, measured cost):

| Idea | What it did | Result |
|---|---|---|
| ADX gate on the trend pullback (stand aside under ADX 18, +4 from 25) | removed 436 pullbacks | **Dropped.** The pullbacks under ADX 18 made +1.56% a trade against +1.03% for the rest; those at 25+ did worse, not better |
| Volume check on the breakout and squeeze (stand aside on distribution, +4 on an OBV 55-day high) | the stand-aside hit 2 trades in 20 years | **Dropped.** Breakouts with an OBV 55-day high made +1.17% against +2.31% for the rest |
| Regression-channel score on the washout bounce (+5 in a rising channel, -5 in a falling one) | reordered candidates | **Dropped.** Calls in a rising channel did better in 2007-2016 (+28.4% vs +19.5%) and worse after (+20.0% vs +35.4%) |
| Fibonacci pullback (new setup) | +1.47% a trade over 498 | Held up, but in Technicals' own slots it pushed out breakouts that did better; the engine's total was flat |
| Regression channel low (new setup) | +0.68% a trade over 336 | -0.06% a trade in 2007-2016, +1.36% after, in Reversion's own slots |

**What ships: two paper trials** (config.mjs `ENGINE_TRIALS` layer `ta`,
rules key `|trials6:`, the newest rules number on Technicals and Reversion,
dated 2026-12-04). As trials they buy $5,000 of shares in their own 4 slots
(2 a run) and never take a slot, a run place or a name from the engines' own
setups; they are marked `apart`, so their lots are also left out of the
conviction sizing's positioning read (name held, group crowding) and never
shrink the engines' own trades. They still count toward the account caps
(open risk, a name across the engines, engine stock), as every open trade
does. Their trade IDs end `-FP` and `-CL` (`idSuffix`), so a trial and the
engine's own share trade on the same name in the same run never share an ID.

**Trade ID endings (every paper trial since 2026-12-23).** The eight older
trials had no ending, so when one bought the same stock in the same run as its
engine's own share trade (or an option's shares twin), both trades got one ID.
On the bench that was the RSI(2) dip beside the washout bounce or the
capitulation day, 241 times in 2007-2026. The Webull mirror keeps one trade per
ID: it bought only the trial's small lot, never the engine's own shares, and
sold it when either of the two closed. Now each has its own order and its own
exit. New trades only: a saved trade keeps the ID it was opened with.

| Engine | Trial or pooled setup: ending |
|---|---|
| Reversion | RSI(2) dip `RD`, channel low `CL`, extreme-fear bounce `XF` |
| Macro | extreme-fear index funds `FI`, VIX rollover `VR`, credit ease `CE`, month-end `ME`, event desk `EV` |
| Fundamentals | quality dip `QD` |
| Flow | big-order buying `BO`, call volume surge `OS`, flow score `FS` |
| Technicals | Fibonacci pullback `FP` |
| Earnings | straddle `ST`, event desk `EV` |

`T` (a core top-up) and `L2`, `L3` (dip ladder adds) belong to the book. A new
trial needs two capital letters of its own in its engine: `engines-smoke` fails
without them ("trade IDs").

- **Fibonacci pullback** (Technicals, `ENGINES_TRIAL_FIB_PULLBACK`): an
  uptrend (price, 50-day and 200-day in order, 50-day rising) whose latest up
  leg of 4+ ATR gave back 38.2% to 65% (the lowest low of the last three
  sessions), then a close at least 5% of the leg back up from that low, up
  on the day and in the top half of its range; it stands aside while money flows
  out (Chaikin money flow under zero and OBV under its 20-day EMA). Stop under
  the 78.6% level, target the leg's top. Bench: +1.36% a trade over 1,000
  trades (t 4.3; +0.98% in 2007-2016, +1.71% after; losing years 2008, 2015,
  2018, 2022).
- **Regression channel low** (Reversion, `ENGINES_TRIAL_CHANNEL_LOW`): above
  the 200-day, a rising 100-session regression line with R² 0.5+, a close 2+
  residual standard deviations under it, then a close back up in the top half
  of the day; target the line, 2 ATR stop, none after a crash day. Bench:
  +0.95% a trade over 590 trades (t 3.1; +0.88% / +1.02% by half).

With both on, the engines' own trades made about $172,000 less over the 20
years on the bench ($5.01M against $5.19M, about 3%): about $32,000 from NAV
sizing and the rest from the trials' positions taking room under the account
caps, which changed about 750 of 4,200 engine trades. Before the `apart` mark
the trials' lots also sized down 518 engine trades (about $144,000). The live
paper account runs far under its caps, so the live cost should be smaller;
the switches turn either trial off. Lines (`TA` in config.mjs) were fixed
before the test and not tuned to it.

Tests: `node scripts/technical-analysis-smoke.mjs` (known answers, no
look-ahead, the chart read, the trials and their switches).

## Event desk trades (2026-12-04)

Owner, 2026-12-04: "We can let the engines execute the trades whatever
engines fits this or create a new engine for this", "It could be options or
stocks just depends" and "Doesn't have to be every event just any event we
have visibility on". No new engine: each idea goes to the engine whose
subject it is, as a paper-trial layer like the earnings straddle
(`lib/engines/event-desk-trades.mjs`, called last in `stepBook` when the
live run passes `input.eventDesk`; never in the history test or a variant).

- **Protect -> Earnings & events**, setup `event-protect` (trial
  `eventProtect`, 3 slots): the event desk's protect idea (docs/news-pipeline.md
  "Event suggestions"): bought at-the-money puts on a held stock before its
  report (calls when the book is short it through puts), as many as it takes
  to offset the position at a 0.5 delta each but at most one risk budget of
  premium.
- **Reaction -> Macro**, setup `event-after` (trial `eventAfter`, 1 slot;
  logged and scored, not traded, since 2026-12-30, see below):
  after a CPI or jobs surprise with a 75%+ one-way SPY record, SPY shares
  (way up with SPY's options rich: about one risk budget to a stop two typical
  release-day moves down, at most $250,000), else one SPY call (up) or put
  (down) sized to about one risk budget.
- The iron condor (four legs) stays place-by-hand: the engines and the Webull
  mirror send one- and two-leg orders only. Cheap and stand-aside are not
  trades. Nothing sells stock short or sells an option.

**Which ideas trade.** The bake reads the previous build's `event-desk.json`
before the wipe (at most 6 hours old) and the Owner's
`event-desk-decisions.json`; `runEngines` runs before this build's desk, so a
protect idea from the 13:30 ET build trades at 15:30 (and a CPI idea from the
10:00 ET build traded at 11:00 while the reaction trade was on). Only ideas with `visibility.ok` trade (the
report time known, 6+ past prints, a largest past move and an implied move;
a reaction idea's own measured rule). Owner Settings `ENGINES_EVENT_DESK`:
`auto` (default: every such idea unless the Owner skipped it), `approved`
(only ideas the Owner approved), `off` (both setups retired for new trades;
open ones still close on time). Skip always stops an idea; a protect never
opens once its report has started, and no idea opens within 30 minutes of
its exit. At most 3 event trades a day across both engines.

**What still applies.** Engines paused or frozen, an engine switched off,
the Owner's Stop and Avoid, the risk dial, the account limits and NAV caps
(`limitWhy`), the never-trade and shares-only lists, engine share trades
switched off, the same-contract rule (a contract another trade holds is not
bought again), the engines' liquidity bar and the $5,000 contract ceiling.
The idea is re-priced from this run's chain; fill basis (ask in, bid out)
as for every engine option. Sizing: the engine's own budget (its NAV budget
when NAV sizing is on, else the risk budget); a protect is capped at what
the hedge needs. No learning, no Allocator, no conviction multiplier, no
chance-of-profit stamp; scored apart (`trial: true`).
Both setups are marked `apart`, and since the 2026-12-04 audit a protect
hedge (like an earnings straddle leg) never halves a new trade on the same
stock through "net the book" and is never tagged as an opposite bet: it is
bought against the book's own holding on purpose.

**Exit.** Sold at the 11:00 ET run after the event (from 30 minutes
before), status `after-event`, whatever it shows; a share trade's stock stop
closes it first. With no quote it waits up to a day past its exit, then
closes at its last mark. Each trade carries `eventDesk` (idea id, kind,
event, vehicle, exit time, the Owner's choice, mode); trade IDs end `-EV`.
The desk's view names the trade each idea became (`deskTradesById` ->
`engineTrade`), shown on Open picks' Event desk section and the MCP's
`get_event_desk`. Both engines get one dated rules step (`trials7` layer, on top of the technical analysis trials).

No AI call, no new fetch, no new order code. Test:
`node scripts/engines-event-desk-smoke.mjs` (run by engines-smoke).

### The reaction trade is logged, not traded (2026-12-30)

Owner decision, 2026-12-22 (build 39 of the December build list). The desk
still writes its SPY reaction idea down at its price when it first sees the
surprise and scores it at the 11:00 ET run of the next session. The Macro
engine no longer trades it.

**Why.** The report is out at 08:30 ET, the desk first sees it at the 10:00 ET
build and the engine could buy at 11:00, when most of the move is over.
Replaying the rule on past reports (February 2024 to November 2026, from SPY's
open on the day to the next open) gave ten ideas: one won, and the average was
-0.35% of SPY's price. With the Kalshi guess read right (2026-12-23) it is two
of ten and -0.45%. Ten cases cannot prove that it loses, so the log goes on.

**The rule.** `EVENT_RULES_PACK` in `lib/engines/config.mjs` (step 27, key
`|eventrules:reactionLogged`, Macro only) marks the setup `logOnly: true`, and
`openEventTrades` skips a log-only setup with the reason "logged and scored, not
traded". Protect ideas on the Earnings engine are untouched. The Strategy
engines page shows the setup as "Logged, not traded", and the desk's card and
`get_event_desk` say the same and offer no Approve. An open reaction trade keeps
its own exit. The rule card is `reactionlog` in `lib/engines/rule-cards.mjs`
(decision date 2028-06-16, because the idea comes up about four times a year).
Owner Settings `ENGINES_REACTION_LOG_ONLY` (Data & desks, Strategy engines; on):
off trades it again as `ENGINES_EVENT_DESK` allows, and a change is a dated
rules step.

## Entry EV gate (built 2026-12-02, live 2026-12-04)

From the Webull loss review of 2026-12-01: the engines' own expected-gain
estimate (`pop.eg`, lib/trade-pop.mjs, "Chance of profit on Webull trades")
had flagged most of the losing puts of the late-November sell-off as bad
buys, but it was only displayed. Rules step 19 (`EV_PACK`, dated 2026-12-04, the newest layer, key `|ev:`, every
signal engine and Downside puts), Owner Settings `ENGINES_EV_GATE` (on):

- At entry the live run works out the expected gain of each new option trade
  the same way the stamp does (the same simulation at the option's own IV
  through its real exits, ask in and bid out, with the setup's forecast move;
  `entryCheck` in `stepInput`, cached per contract so the stamp reuses it).
- Under -1% of the premium (`EV_GATE.minEv`), the option is not bought. On
  the call side, when the shares twin rates better (`better: "shares"`), the
  trade buys shares instead; otherwise (and always for a put) it is skipped
  and tracked as a shadow trade (`shadowWhy: "entry EV gate"`), so the gate
  can be scored.
- A setup whose 2007-2026 history test made +5% a trade or more over 100 or
  more option trades is exempt (`exemptAvg`, `exemptN`): with no live record
  its forecast move is zero, so the estimate sees only the spread and the
  decay, not the setup's own edge. Today that is Reversion's washout bounce
  (+8.2% over 898 trades), whose winning calls a plain -1% gate would have
  blocked (+$1,608 live).
- **What the forecast learns from (2027-01-02, `ENGINES_SKIPPED_MOVES`, on).**
  The forecast move is meant to pool earlier live closes and skipped (shadow)
  trades of the same engine, setup and side, but a closed shadow trade was
  stored without its stock prices, so it never counted, and a setup with few
  closed trades, such as Downside's puts, was judged from those alone. Closed
  shadow trades keep both prices now, and count from then on (rows stored
  earlier have none and stay out). An idea
  the gate refuses run after run is one shadow trade per stock, not a new one
  each run, so one stock can't be counted many times. Trades held back by a
  news, event or credit gate on a standing engine stay out: they are there to
  measure that gate. Off: real closes and the history test only.
- No estimate (no chain, no IV) = no gate. Every new option trade carries
  `evGate` (its EV, the bar, the twin's EV, and why it was exempt). The
  history test has no entry estimate and runs without the gate.

Replay of the built rule on every live engine option trade the Webull
account took (stamped EVs from 2026-11-22, recomputed before): it skips 7
trades (6 puts and the Technicals NKE put that made +$150), saving $3,453 on
the closed ones and $1,739 at marks on the open ones. It does not stop the
TSLA put (-$2,425; its EV read about 0) or trades opened with no estimate.
Tests: `node scripts/engines-smoke.mjs` ("entry EV gate").

## Fundamentals shares only (2026-12-07)

From the engine exits review of 2026-12-07 (Owner picked "Fundamentals shares
only, no puts"). The open book went from about +$13,600 at the Dec 3 close to
about -$8,100 on Dec 7, and about $20,900 of that swing was one Fundamentals
signal: five MU 850 calls (Feb 19) and their 63-share twin. Rules step 20
(`FUN_PACK`, dated 2026-12-07, the newest layer, key `|funshares:`,
Fundamentals only), Owner Settings `ENGINES_FUN_SHARES_ONLY` (on):

- The top of the rank (`rank-top`) buys shares only: the setup carries
  `instrument: "shares"`, which wins over the Owner Settings instrument
  choice (`ENGINES_INSTRUMENT_FUNDAMENTALS`, default "both"), so no call and
  no shares twin. Exits are the quantamental pack's share exits (3 ATR stop,
  no target, 60 sessions, `rank-out` when the stock leaves the top third).
- The bottom-of-rank puts (`rank-bottom`) are retired. The standing rank
  still reads the bottom third, so an open put still closes as `rank-out`.
- With `ENGINES_FUN_SHARES` or `ENGINES_FUN_PUTS_DOWN` off, their undo
  replaces the setups whole; `engineSpecs` puts shares only and the
  retirement back on top while this switch is on.
- Slots are unchanged (five calls / five puts), so the engine holds at most
  five share trades; the put slots sit empty.
- The variant shadow `FUN-put-anytrend` ended (its parent opens no puts);
  `FUN-top-calls` keeps reading calls against the share trades.
- Off: calls (per the instrument choice) and downtrend puts come back.
- `ENGINES_SHARES=0` (every share setup back on options) still wins: the
  top of the rank then buys calls, as before (`instrumentFor`).

Bench (2011-2026, `fund-live`, survivor-biased list of today's names):
share trades about +$261,000 (t 4.5, 293 trades); calls about +$25,000 at
0.62 delta (t 0.2) and -$60,000 to -$80,000 at 0.36-0.45 delta, which is
what the $5,000 contract ceiling buys on a high-priced stock (MU was
0.36-0.38); puts -$19,000 to -$85,000 at every delta (t -2.2 to -3.7).
Moving the option stop to 0% or +5% once up 40% did not help (the exits
review, Claude Doc "Engine exits and fills review (Dec 2026)").
Tests: `node scripts/engines-smoke.mjs` ("Fundamentals shares only").

## Stock pay as a cost (2026-12-22)

Rules step 21 (`STOCK_PAY_PACK`, key `|stockpay:`, Fundamentals only), switch
`FCF_AFTER_STOCK_PAY` (one switch for the whole site, Owner Settings → Top
Picks). The rank's free cash flow yield, one of four quality numbers (about
7.5% of the rank), is read after stock-based pay (`fcfForScore` in
`lib/stock-pay.mjs`, docs/top-picks.md "Stock pay counts as a cost"). The
stored rank keeps `|sp` in its weights key, so it re-ranks once when the switch
changes, and a holding that leaves the top third then closes as `rank-out`.
A stock without both numbers for the same four quarters keeps the reported
figure. Entry, exits, slots and sizing are unchanged. Test:
`node scripts/engines-smoke.mjs`. Its [rule card](#rule-cards-2026-12-22) is
read on 2028-06-16 from the Factor lab's weekly rows, which log both yields
(`fcfPay`, `fcfRep`): the one after stock pay should rank stocks better by
0.005 in rank correlation.

## Midday options and close entries (2026-12-22)

The owner picked two changes from the entry timing research (Claude Doc
"Anomalies, entry timing and market structure",
https://claude.ai/artifact/F7HYFZNnv9xxQcqDQbDAUN). Both change when the book
acts, not a setup, a bar, a size or an exit level, so neither is a rules
step. The history test runs on daily bars and passes neither, so its results
do not move. No Top Pick, grade or Track Record row changes. No AI call and no
download.

**Midday options (`ENGINES_OPTION_MIDDAY`, on).** On our saved chains of
December 10 and 11 (83 names, 54,151 contract-days) the same contract's
bid-ask spread was 1.33x its 13:30 ET width at the 10:00 build, 1.10x at
11:00, 1.01x at 12:00 and 1.00x at 14:30 and 15:30. The record books the ask
in and the bid out, so that is about 0.7 points of premium on each side.
Two days of chains is a small sample; both days, every expiry group and every
delta group agreed. Before 12:00 ET on a full trading day
(`optionMorning`, `lib/us-equity-calendar.mjs`):

- No signal-engine option opens. An option-only signal is neither shadowed nor
  marked seen, so the 12:00 run reads it again with fresh prices. The same
  goes for a signal a rule holds back whose shadow trade would buy an option.
- A signal that buys an option and a shares twin buys the shares half in the
  morning (`optionLater`) and the option half at the first run from 12:00 that
  day, on its half of the same budget. The two are then linked as usual
  (`twin` / `twinOf`), take one slot, and the option half counts toward the
  book's run limit only. If the signal is gone by then, the price has run, the
  options have turned rich or the entry EV gate says no, the shares half stays
  alone at its half budget. If the morning run already finds no option worth
  buying, the shares take the whole budget at once, as before.
- An option that reaches its time limit or its days-to-expiry exit day waits
  for the 12:00 run. If that run is missed the next run closes it, and a day
  late it closes at the first run. Stops, targets, stock stops, news, event,
  report and thesis exits never wait.
- Open option trades carry `middayExit` while the switch is on, and the Webull
  mirror then holds its own expiry close until 12:00 ET on that day too.
- Share trades, core holdings, the earnings straddle and event desk trades
  keep their times. A 13:00 ET half day is unchanged.

**Close entries (`ENGINES_CLOSE_ENTRY`, off by default).** The research first
read the night after a channel-low signal as 0.24% better than other stocks (t
3.3). That count used only the trades the history test had opened, and the test
picks its trades with the next morning's open in hand: it drops a name that
opens down more than 0.75 ATR and ranks one that opens up higher. The night
being measured had chosen the sample. Counted on every channel-low signal on
the same stocks, priced at the signal day's close, the night is +0.04% (t 0.9,
967 signals), -0.01% away from reports, and +0.03% (t 2.0) across the S&P 500
as it was at the time. An after-hours order costs about 0.05% to 0.10%, so the
switch ships off and the trial keeps buying the next morning.

With the switch on, the setups in `CLOSE_ENTRY_SETUPS` are read on the day's
finished bar at the 16:10 ET after-close run (`buildCloseViews`) and bought in
shares then. The signal key is the one the next morning would give, so a name
is never bought twice, and one the 16:10 run could not take (no slot, a stop on
new trades, no bar for today yet) is still open to the next morning. A stock
near its own report stands aside by the next morning's rule, and one that
reported today or reports tonight always does. Trades carry `closeEntry`. No
other setup reads today's bar.

Tests: `node scripts/engines-midday-smoke.mjs` (run by engines-smoke).

## Extended hours: the 23/5 schedule (2026-12-07)

Webull turned on 23/5 trading, and the owner asked for the engines to trade
and manage positions over more of the day ("23/5 trading is live now. So we
need to now expand when our engines can trade, when we do our refresh
scans"). Nothing here changes a Top Pick, a grade or the Track Record.

**What Webull allows.** `support_trading_session` on a stock order is `CORE`
(09:30-16:00 ET), `ALL` (04:00-20:00, pre-market and after-hours), `NIGHT`
(20:00-04:00, overnight) or `ALL_DAY`. Options are core-only: an option order
outside 09:30-16:00 is refused with HTTP 417
`OPENAPI_OPTION_ONLY_SUPPORT_MARKET_IN_CORE_TIME`. Outside regular hours
Webull takes limit orders only, whole shares only, and no short sale, with
time in force DAY. A night stock order was placed and cancelled on the paper
account on 2026-12-07 to prove the path. Overnight prices on the paper
account read about 15 minutes late, and the night book arrives in the
snapshot's `ovn_*` fields rather than the top-level bid and ask
(`lib/extended-hours.mjs`, `extendedQuote`).

**One rule for sessions and allowances.** `lib/extended-hours.mjs` is the
single source: `tradingSessionAt(ms)` returns `core`, `pre`, `post`, `night`
or `closed` with the Webull session name and the ET date (early closes read
from `lib/us-equity-calendar.mjs`, so a 13:00 ET half day's after-hours ends
at 17:00); `extendedAllows(mode, session, phase)` answers whether an entry or
an exit may go now; `extendedQuote(row, session, nowMs)` turns a Webull
snapshot into a mid with its age and a source label, and refuses a quote more
than 20 minutes old or a spread wider than 2.5%. Overnight is always
exit-only. Options, puts, core-engine holdings and short sales are refused in
every extended session.

**The new schedule (ET).** Entries and full engine runs stay inside the
regular session, where the engines' own prices and option chains are real:

| Time | What runs |
|---|---|
| 10:00, 11:00, 12:00, 13:30, 14:30, 15:30 | Full engine run: mark, exits, learning, new trades. 11:00 and 15:30 also refresh Top Picks. 12:00 and 14:30 are engines-only builds (no Top Picks, no swing desks, no Brief, no fresh narratives). |
| 16:10 | After-close run: shares only. Opens and closes share trades in the after-hours session; option trades are only marked, never opened or closed. |
| 16:30, 17:30, 18:30, 19:30 | After-hours price passes: mark open share trades, sell the ones that hit a stop, target or trail. |
| 20:30, 22:30, 00:30, 02:30 | Overnight price passes: sell only. |
| 04:30, 06:30, 08:00, 09:15 | Pre-market price passes: sell, and (in `entries` mode) open share trades. |

`ENGINES_EVERY_RUN` (on) makes every in-session build a full run; off puts new
trades back on 11:00 and 15:30 only. `ENGINES_EXTENDED` is `entries` (buy and
sell outside the open), `exits` (sell only) or `off` (regular hours only).

**The after-close run.** `runEngines({ afterClose: true })` runs at the 16:10
ET build when the session reads `post`. It steps the book with
`sharesOnly: true`: the mark loop skips options, a call signal whose vehicle
would be an option buys the shares twin instead, and an option-only setup
logs "after the close: options trade 09:30-16:00 ET only" rather than
opening. Straddles, the event desk, the EV gate, variants and the wide
momentum basket stay on the entry runs. An entry opened after the close stays
fillable until the next regular close (`extendedEntryOpen`), instead of
expiring with its ET date.

**The price passes, and why they are a queue.** Webull's keys live only in
Vercel, so an extended-hours pass has to run inside the mirror's own request
(`api/auth/[action].js`, action `webull-mirror`). The pass reads one batched
snapshot per 50 symbols with `extend_hour_required` and `overnight_required`
(`lib/webull-session.mjs`, `fetchSessionQuotes`), steps a deep copy of the
engine record through `stepSessionBook` in `lib/engines/book.mjs` (price-only
marks: take-profit, stop, trail, stock stop and target, and no session is
counted, because no session has passed), and lets the mirror place the exit
share orders in the same request. The closes cannot be written straight to
`engines-record.json`, because `scripts/sync-data.mjs` re-stages every
bake-owned key and the next bake would overwrite them. So each pass appends
its quote batch to `engines-session.json` - a request-time-exclusive,
Owner-only key - and the next bake replays the queued batches through the
same book code at the recorded prices and times, skipping anything already
closed, with the run's own specs, Allocator mode and loser brake
(`sessionStepOptions` in `lib/engines/index.mjs`), so those records count
an extended-hours close like any other. The mirror clears batches at or
before `record.builtAtIso`, so a batch is applied exactly once. Until a bake
has folded a batch in, every mirror run (any session) applies the queued
batches to its copy first (`sessionPassRecord` in `lib/webull-session.mjs`),
so a trade the account already sold never reads as open again when its
price comes back. Every trade closed this way carries `extendedExit`
(session, time, quote source).

**The timer.** GitHub's own cron runs hours late, so the slots are walked by a
chain: `lib/engines-clock.mjs` holds the slot table and `nextEngineSlot(now)`
picks the next one that fits the current session (a build slot only in the
regular session, a price pass only in pre, post or night), `scripts/engines-clock.mjs`
waits for it (150 minutes at most), dispatches `daily.yml` with
`engine_slot=true` or `webull-mirror.yml` with two follow-ups, and then
dispatches `engines-clock.yml` again for the slot after that. When GitHub
answers a start with a 5xx error or not at all (the 6:30 AM ET price pass of
December 31, 2026 was lost to one HTTP 500), `lib/workflow-start.mjs` waits 15
and then 45 seconds, looks whether the run started anyway, and asks again only
if it did not: three asks at most. An engine build is asked for again only when
both of GitHub's lists answer and show none, so a second one is not started by a guess. The Daily
build starts the Webull mirror the same way (`scripts/start-workflow.mjs`).
`.github/workflows/engines-clock.yml` runs in its own concurrency group with
`cancel-in-progress: true`, so a new run takes over a sleeping one and a
doubled or dead chain heals itself; every Daily build re-seeds it, and a
five-times-a-day GitHub cron is the backup. Repo variable `ENGINES_CLOCK=off`
stops it. An engine slot that arrives outside the regular session no-ops in
the router.

**Costs.** The two new builds (12:00 and 14:30) run with Top Picks, the swing
desks, the Brief and fresh narratives all off, so their only AI is the
per-ticker news read, which mostly hits its cache: about $0.10-0.25 a build.
The extended-hours price passes make no AI call at all (they are a Webull
snapshot read and arithmetic). The daily caps were raised the same day to $6,
a $5.50 upgrade guard, 14,000,000 tokens and 1,400 calls.

Tests: `node scripts/extended-hours-smoke.mjs`, `node scripts/engines-smoke.mjs`,
`node scripts/engines-mirror-smoke.mjs`, `npm run test:webull-mirror`.

## Builders' plans in the bubble tracker (2026-12-10)

Downside puts score up when the Booms & busts AI buildout stage reads late
boom or bust (`evalDownside`). Since 2026-12-10 that stage reads a seventh
sign, the builders' plans for next year (docs/history-rhymes.md, Owner
Settings `BUBBLE_CAPEX_DOUBT`), so a cut in 2027 spending plans reaches
Downside through the stage it already reads. No engine rule was added. A
clear reading counts too: builders still planning to spend more lower the
bust share, and on today's inputs the stage can read late boom (+3 for a
buildout stock) where it read bust (+6).

The bubble tracker is also an engine data check (`bubble`, `checkBubble` in
`lib/data-checks.mjs`): an unknown stage id or a newest market close more than
7 days old fails and the guard drops Downside's bubble points for the run; a
panel with fewer than half its signs read, or an AI spending file more than 14
days old, warns. A stale carried copy was never passed to the engines and
reads missing.

## History standing (2026-12-10)

The Owner asked for "more reference points for all our features" and for the
engines to get the longer history too. `lib/history-standing.mjs` places the
latest reading of eleven series in its own past: the 10-year and 2-year
yields, fed funds, the 10-year minus 2-year curve, the Baa corporate spread,
the high-yield spread, NFCI, the broad dollar, CPI inflation (year over year
from the level), VIX and CNN Fear & Greed. For each it gives the mid-rank
percentile, z-score and median over the last year, the last ten years and
everything the shared long-history cache holds (fed funds since 1954, the
10-year since 1962, Baa since 1986, VIX since 1990), with the same math as
the history charts' range stats (`rangeStanding` in `lib/range-stats.mjs`).
A window counts only when the series covers 90% of it, "all we hold" only
past 12 years, and a series older than its own freshness limit (7 to 75 days
by frequency) is skipped and named in the build log.

- **Tag on every new engine trade** (`hist`, Owner Settings
  `ENGINES_HISTORY_TAGS`, on): `{ v, y10: [1y, 10y, all], ff: [...], ... }`,
  written in `runEngines` after the book step, like the market-risk stamp.
  Log only: no rule, size, exit, learning step or the Allocator reads it.
  The first read of whether trades opened at an extreme did better waits for
  30 tagged closes.
- **Engines page**: "Where today sits in history" under What the market
  looks like to them (`engHistoryNowHtml`, from `historyNow` in
  `engines.json`), with the tag counts.
- **AI grader**: one HISTORY line (Owner Settings `PICKS_GRADER_HISTORY`),
  see docs/top-picks.md "The full picture for the AI grader".

What was looked at and not wired (see the plan doc): the Macro HYG
credit-ease trial already reads the high-yield spread over one year (252
sessions, the window its bench rule was tested on), so a longer window would
be a new, untested rule, not more data; the IV percentile behind the options
vs shares choice is shared with the Top Picks grade, so a longer IV window
changes the grade too and needs its own test; and a sign from the 2027 AI
capex outlook into the bubble tracker waits on the freshness work and the
Owner's call.

No AI in the engines part, no fetch. Test: `node scripts/history-standing-smoke.mjs`.

## tastytrade IV and report dates (2026-12-10)

Owner ask: use the new broker APIs in the site's data. Spec:
[`tastytrade.md`](tastytrade.md). Two feeds reach `buildEngineViews`
(`lib/engines/index.mjs`) from the bake's Owner-only
`tastytrade-metrics.json`:

- `brokerIv` (Owner Settings `ENGINES_TASTY_IV`): for a name with under 60
  sessions of our own IV history (DIS, BA, HYG, ZS, CSCO in December 2026),
  the view's IV band comes from tastytrade's past-year IV percentile through
  the one IV rule (`IV_RICHNESS.classify`, our own 30-day realized vol, else
  tastytrade's); `view.live.iv.src` is `"tastytrade"`. This feeds the
  options-or-shares choice (the IV vehicle rule and the run-in's rich-IV
  shares). Once our own history reaches 60 sessions it is used again.
- `brokerEarnings` (`TASTYTRADE_EARNINGS`): a report date (and AM / PM) for a
  name our sources and the Webull backup have none for, marked
  `source: "tastytrade-backup"`. It only holds back new entries near a report,
  like the Webull backup; it never opens a run-in or straddle trade (both
  skip any source ending in `-backup`).

Both are counted in the data note (`health.tastyIv`, `health.earnTasty`) and
off with their switch. The IV read takes only a row fresh from this build (a
carried row leaves the name on our own read); a report date may come from a
row carried up to 5 days. No rules step: no setup, bar or size changes. The history test
never passes them. No AI.

## Report dates that disagree (2026-12-26)

Our report date comes from Yahoo and is checked against Nasdaq for the
Calendar. On December 24, 2026 the sources named different days for ten
covered stocks, and for two of them another source had the report earlier than
we did, so the rules that stay out of a report were counting to the later day.

`lib/report-dates.mjs` collects what Nasdaq, tastytrade and Webull each say
(`reportDateFeed`; dates the build already has, no new request). When one has
the coming report on an **earlier** day than ours (`disputedReport`: more than
one day earlier, today or later, and at least 45 days after the last report),
nobody knows which day is right, so the engines count to the earlier one:

- Reversion stands aside 2 sessions before it, Fundamentals and Downside 6
  (their usual report rules), and a share lot whose hold runs into it is sized
  for the report.
- Its source ends in `-backup` and it carries `dispute`, so it never opens a
  run-in, a straddle or any trade of its own.
- When the earlier day passes with no report, the next date takes over.
- A later day elsewhere changes nothing: we already keep away from ours.

The names are in the data note (`health.earnDisputed`). Not covered: the event
desk's cards and protect ideas, and the public Earnings week board, which keep
our date. The switch is Owner Settings `REPORT_DATE_CHECK` (on). Like the
other report-date sources it is not a rules step, and the history test never
passes it. No AI. Top Picks uses the same read (docs/top-picks.md "Report
dates that disagree"). Test: `node scripts/report-dates-smoke.mjs` (run by
engines-smoke).

## Run-ins follow the report date (2026-12-30)

An audit on December 28, 2026 found that the Earnings engine's run-in trades
could be held through a report. The setup buys 4 to 9 sessions before a report
and promises "always closed before the report", but the sale day (`exitBy`) was
worked out once, when the trade opened. A company that then moved its report
earlier would have reported while we still held. No run-in trade had opened yet.

`lib/engines/report-reread.mjs` (`followReportDate`) now reads the stock's next
report again at every run, before the exits are checked, for real trades, shadow
trades and paper variants. The sale day is the earlier of the one set at entry
and the one the newest date gives:

| What changed | What the trade does |
|---|---|
| The report moves to an earlier day, or from after the close to before the open | The sale day moves up with it |
| Another source names an earlier day ("Report dates that disagree" above) | The sale day moves up with it |
| The report moves back later | The sale day goes back too, never past the first one |
| Only the time of day is missing this run, or there is no date at all | Nothing |
| The report is already out (its row is on file, or the next date is 45+ days later) | Sold at this run |

It sells as `event-exit`, like before, at the first run of its sale day. The
trade keeps the first day in `exitMove` and its card says that the report moved.

It opens nothing and changes no entry, size, stop or target, so it is not a
rules step: the engine's rule stays the same and is now kept. The Earnings
engine's change log says it once. The history test knows every report date and
never passes it. Straddles and event desk trades have their own sale days and
are not touched. Limits: the overnight and pre-market price passes read no
report dates, so a date that moves after the 16:10 ET run is seen at 10:00 ET
the next session; and a move that none of our sources knows about cannot be
seen. Switch: Owner Settings `ENGINES_RUNIN_REREAD` (on). No AI, no new request.
Test: `node scripts/engines-runin-smoke.mjs` (run by engines-smoke).

## Run-ins with very rich options (2026-12-30)

The same audit found a second gap. The run-in's text says "calls, or shares when
the stock's options are rich or very rich". Since every signal engine buys a
call plus a shares twin (2026-12-02), a stock with very rich options was
dropped before anything was bought: the check asked whether the call could be
swapped for shares, and "both" answered no.

**The rule.** `RUNIN_PACK` in `lib/engines/config.mjs` (step 37, key
`|runin:`, Earnings only): the run-in carries `bothShares`, and the book then
lets a very rich stock through and buys the shares alone. One signal still
risks one budget, and the share limits, slots and account limits are those of
every other share trade. Puts still wait when options are very rich. Off:
Owner Settings `ENGINES_RUNIN_DEAR_SHARES`, or "options only" for the engine.

**What it is worth.** It is a repair, not an edge. All 628 up-side run-ins on
75 stocks since 2018, bought as shares, made 0.66% each after costs (t 2.5),
and any stock in an uptrend made 0.81% over the same days. The ones with very
rich options cannot be split out, because option prices are stored since May
2026 only. The rule card (`runindear`) holds it to a gain by June 2028.

**Checked.** On 13,860 stored readings (2018 to 2026, each with normal, rich
and very rich options) the switch off gives exactly the old picks, and the
switch on changes only the very rich up side. That is so while the vehicle by
IV rule (`ENGINES_IV_VEHICLE`) is on, as it is by default. With it off, a stock
whose options are only rich also buys the shares alone, where it bought a call
plus shares.

**The newest report.** The audit also noted that the rule reads the eight
reports before the newest one. Counting the newest made the past trades a
little worse (0.09% against 0.47% each, both sides together), so the picks stay
as they are (owner, 2026-12-29) and only the text now says so.

No AI, no new request. Test: `node scripts/engines-runin-smoke.mjs`.

## Repairs from the December 28 audit (2027-01-02)

The audit of December 28, 2026 read every engine against its own rules. These
are places where the code did not do what its text says. None is a rules step:
no entry, size, stop or target rule changes. The two that change most, the
left-over shares and the skipped trades, each have a switch and one dated line
in the engines' change logs.

- **Shares left over from a call-and-shares pair (`ENGINES_HELD_HALF`, on).** A
  call signal opens an option and a shares twin, and each closes on its own
  exits. The twin was left out of every "do we hold this stock" check, because
  it rides beside its option. Once the option had closed, the engine read the
  stock as not held and could buy it a second time. Now a twin rides only while
  its option is open (`ridesAlong` in `contracts.mjs`); after that its engine
  already holds the name, and the conviction read, the opposite-side tags and
  the rank table count it. It still takes no slot. Off: as before.
- **Dollars after a part sale (`heldUsd`).** A trade that sold part of itself
  (a core rebalance, a scale-out) kept its first size in every account limit,
  the theme cap and the per-engine account caps, which held room back. They
  read what is still held now.
- **Another engine's opposite trade.** The half size for a trade against a side
  held on the stock (`ENGINES_OPPOSITE_HALF`, "Strategy review pack") was also
  given for a trade of the same engine, such as its paper trial. It is about
  another engine or a Top Pick, as its text says.
- **The same quarter a year ago (`fundCore`).** The Fundamentals rank compared
  EPS with the report four places back in the list. With a quarter missing from
  the store that is a different quarter. It is found by date now, 364 days back
  give or take half a quarter, and with none there the comparison is left out.
  On the December 28 data this moved five stocks, none into or out of the ends
  the engine buys from or the third it holds in.
- **Old readings (`lib/data-checks.mjs`).** A 3-month VIX series that stopped
  updating kept its last value beside a moving VIX and could read as an
  inverted curve: closes past the VIX limit are left out, with a warning. The
  high-yield spread (`BAMLH0A0HYM2`, Macro's HYG trial) now has a range and an
  age limit like the other FRED series.
- **Skipped trades in the entry check** (owner, 2026-12-29: "Repair both"):
  "Entry EV gate" below.

The monthly reads and the Webull buys of the core engines were repaired the
same day ("Core engines: Trend follower and Momentum basket", and
`WEBULL_CORE_CATCHUP` in "Strategy review pack").
One repair of the same day does reach Top Picks: the market read keeps the
credit spread's vote after a three-day weekend (docs/top-picks.md, `recentDaily`),
and Top Picks and the engines read the same tape. New Top Picks trades carry a
dated Track Record divider for it. No Top Pick reads anything else here.
$0 AI, no new request. Test:
`node scripts/engines-repairs-smoke.mjs` (run by engines-smoke).

## Webull settles the record (2026-12-11)

Owner ask (review of the Webull book, 2026-12-11): the engine record should
match what Webull actually did. Two closes, both `void` (not counted:
`NOT_COUNTED` in `config.mjs`, so they never reach learning, the Allocator,
the brake, the scorecard or the NAV record factor, and set no cooldown):

- `webull-missed`: an open signal-engine trade whose Webull entry ended
  `missed` with nothing filled, every attempt final and confirmed, the trade
  not manual and not flagged for review, and its entry window over (the same
  ET day for a regular-hours entry, the next regular close for one placed out
  of hours; the mirror could still retry before that). The Fundamentals NKE
  37.5 put x6 and AMZN 275 put x1 of November 2026 are the two such trades.
  Not closed (2026-12-22, owner: "Keep them on the record"): a trade opened
  while the site was down until its entry session ended, as in the pause that
  began on 17 December 2026. The mirror marks it `siteDown`
  (`openedWhileDown`), no order was ever sent, and it runs to its own exit on
  the record and counts. The page marks the days as a gap
  (`lib/site-gaps.mjs`, docs/site-down.md "The gap label"); the Owner chose
  again on 2026-12-24 to keep counting these trades.
  The same goes for a trade a stuck sale kept from being sent
  (`lib/webull-sale-hold.mjs`, 2026-12-22; see
  [`webull-paper-controls.md`](webull-paper-controls.md) "A stuck sale"). The
  mirror marks it `saleHold`, and the map names it `held`. From 16 December
  2026 the old account-wide hold had already led to such trades being closed
  as `webull-missed`; `stepBook` puts those back (`reopenTrade`, `t.putBack`)
  with their own entry and exits, marked at that run's price, the sessions
  they were off counted toward their time limit. A stop or target crossed in
  between therefore closes at the first price after, not the price that
  crossed it. A trade is not put back if its engine has bought the stock again
  since.
- `owner-hand-close`: the mirror adopted the Owner's own sale of the trade's
  contract as its exit (`adoptOwnerHandCloses`, see
  [`owner-trades.md`](owner-trades.md)); the record closes at that sale
  price, booked against the trade's own fill when it has one. The engine's
  CRWV 70 put sold by hand in December 2026 is the first.

`lib/engines/webull-settle.mjs` (`webullSettleOf`, `webullSettleMap`) reads
the Webull ledger the bake already reads before the wipe; `scripts/build.mjs`
passes the map to `runEngines` as `webullSettle`, and `stepBook` applies it
before the trade's own exits on that run (left coverage still wins; core
engines, Top Picks and trades with no ledger row are never touched). The
history test and the variants never pass it. A missed trade often missed
because the price ran away, so taking it off the record can lean the record a
little toward the losers it did fill; it is labeled on every close. Owner
Settings `ENGINES_WEBULL_SETTLE` (Data & desks → Strategy engines, on) turns
it off: off, both trades stay on the record as before. No rules step, no AI.
Test: `node scripts/engines-webull-settle-smoke.mjs` (run by engines-smoke).

**Size gaps (not a bug).** ROT SPY (14 shares on the record, 15 at Webull,
2026-11-24) and TEC LLY (6 vs 8, 2026-11-25) were raised to the stock order
minimum of the time, $10,000 (`WEBULL_STOCK_MIN_USD`, label "shares-min").
Since per-engine NAV sizing (2026-12-02) the minimum is $1,000
(`NAV.minOrderUsd`), so this no longer moves a normal order.

## Month-end rebalance trial (2026-12-22)

Owner ask ("implement 1-3" from the market mechanics report). Pension and
target-date funds hold fixed shares of stocks and bonds. When one side has
beaten the other during a month they sell some of it and buy the other into the
month's close. Macro's paper trial `month-end` buys the side they should be
buying (`lib/engines/month-end.mjs`, constants `MONTH_END` in `config.mjs`):

- **When:** the 15:30 ET run on the month's third-to-last session (the last
  hour before the close; any run on a half day). No other run opens it.
- **What:** SPY's month to date less TLT's, from last month's final close to
  the price now, payouts added back. 3.45 points or more ahead: $25,000 of TLT.
  0.96 points or more behind: $25,000 of SPY. In between: nothing.
- **Out:** the first run from 15:00 ET on the month's last session, status
  `month-end`, whatever it shows. No stop or target. A trade with no quote
  waits a day, then closes at its last mark; three sessions is the backstop.
- **Its own slot** (`apart`, ID suffix `-ME`), shares only, no learning, no
  Allocator, about eight trades a year. Reaches the Webull paper account like
  any engine share trade.

**Test.** SPY and TLT daily closes with dividends, 2006 to October 2026, bought
at the third-to-last close and sold at the last: TLT +0.50% after stocks had
led (t 3.6), SPY +0.53% after they had lagged (t 2.5). The cutoffs are that
sample's own thirds, so expect less live. Buying SPY puts after stocks had led
was left out: SPY was flat over those two sessions in 2016-2026. The site's
history test does not run the trial (its entries are morning entries).

**Payouts.** The tested closes include dividends and the engine's do not, so
`payoutPct` adds one usual TLT payout (0.37%) from February to November, two in
December, none in January, and SPY's (0.28%) in each quarter's last month.

Rules step 27 on Macro (key `|trials8:`). Owner Settings
`ENGINES_TRIAL_MONTH_END`. No AI call, no new fetch. Its [rule card](#rule-cards-2026-12-22)
expects +0.2% a trade, keeps it at +0.1% or more, and is read on 2028-06-16.

## Rule cards (2026-12-22)

A rules step used to carry only a note of what changed. A note can't fail, so
a rule stayed whatever it did. Every rules step dated **2026-12-22 or later**
(a pack in `config.mjs`, a paper trial, a step `nav-sizing.mjs` puts in, or a
new engine's first rules) also needs a card in `RULE_CARDS`,
`lib/engines/rule-cards.mjs`:

| Field | What it says |
|---|---|
| `expected` | the effect the rule should have, as a number |
| `smallest` | the smallest effect worth keeping it for (same direction, no larger) |
| `decide` | the date the result is read, within 550 days of the step |
| `measure`, `unit` | what is compared with what, and the unit of the two numbers |
| `basis` | where the expected number comes from: a bench run, a study, or "judgment" |
| `engines`, `date`, `match` | which step it belongs to: the engines, the step's own date and words from its note |

`scripts/rule-cards-smoke.mjs` fails when a step has no card, a card misses a
field, or a card fits no step, and prints an example to copy. It checks the
registry with every switch on, as shipped, and with per-engine sizing applied.
`engines-smoke.mjs` runs it, so every pull request does. A change with no rules
step (a schedule, a data source) is outside the check, and so is switching a
rule in Owner Settings.

The Setups and learning tab prints each card under its step, with "Decision
due" once the date has come. When it is read, add `decided: { date, verdict:
"keep" | "change" | "drop", read }` and leave the other fields as they were
written. A card is read once, on its date and not before (the one pass rule,
`lib/pass-rule.mjs`): the check refuses a `decided` dated before `decide`. A card changes nothing an engine does: no pick, size or exit reads it.

## Share unlock gate (2026-12-22)

Owner: "add 1-4" (item 2 of the emerging markets research). A company's
prospectus sets the dates from which locked-up holders may sell more shares.
Anthropic's (ANT, back on the tracked list the same day) is a 23-step table:
315M shares on the first trading day after the prospectus, then 303M, 303M, 353M and 353M on fixed
days after the prospectus date (Dec 15, Jan 5, Jan 19 and Feb 2), then
steps after each results release through the Q3 2027 report. The table is
hand-kept in `LOCKUP_SCHEDULES` (`lib/market-dates.mjs`, with the 424B4 link
and the date it was checked) and replaces the old 180-day estimate for that
name. It was checked on 2026-12-22 against two reports that quote the 424B4's
table (ValueAdd VC and Money365), plus the day arithmetic for the four dated
steps, not read from the SEC copy itself, which is too long to read whole from
the build sandbox; re-check it against the filing when one is at hand. The
steps that hang on a results date are dated once the calendar has the report
(`lockupStepsFor`, `fullTradingDayAfter` for "second full trading day after
the results"). Each step's size is measured against the shares already
able to trade (`unlockImportance`: a tenth or more is high, 3% medium).

Where it shows: the Calendar's market dates and the .ics feed (type `market`,
subtype `lockup`, `unlock.prospectus`), the event desk's "Share unlocks"
table and MCP `get_event_risk` `unlocks`.

The engines read it through `unlockGateFeed` (passed to `runEngines` as
`unlocks`): from two trading sessions before a step that frees a tenth or more
of the trading shares through the day itself, `unlockBlock` in
`lib/engines/config.mjs` holds back every new long (call or shares) on that
stock; puts are untouched. The held-back trade runs once as a shadow trade
with gate kind `unlock` and is scored on the gate scoreboard beside the news,
event and credit gates. Estimated (180-day) dates never gate; only a
prospectus table does. No Top Pick reads it. Owner Settings
`ENGINES_UNLOCK_GATE` (Data & desks → Strategy engines, on). No AI call, no
fetch.

SPCX, SKHY and CBRS were checked the same way: CBRS's prospectus steps had
all passed by Nov 10 and it is not tracked; SPCX had only one unverified
secondary source; SKHY is not tracked. None has a table.

## Order flow clean-up (2026-12-22)

Owner ask ("implement 5-7", the order flow research of 2026-12-20). One dated
rules step on the Flow engine (step 24, `ORDER_FLOW_PACK`, key `|orderflow:`)
with two switches, plus one read-only check. No AI call and no new download.
Nothing here reads or changes a Top Pick, and open trades keep the target they
were opened with.

**FINRA short-sale volume scores nothing** (`ENGINES_FLOW_NO_SHORT_VOL`, on).
The short squeeze gave 3 points for a high short-sale volume, and the one flow
score (`flowScore`) took half a vote off for heavy shorting. Both are zero.
FINRA's daily file counts how sales were marked, so it mixes in market makers'
own short sales. The two halves have different support. In published tests of
this same file (Wang, Yan and Zheng, Journal of Financial Economics, 2020)
heavy short volume came before slightly lower returns, so 3 bullish points had
the wrong sign. The bearish vote had the right sign, but the effect in large
stocks is 0.01% to 0.02% a day, too small for half a vote. The squeeze keeps its short interest, shorts covering, price,
volume and borrow parts. In the flow score the read still counts as a read
(value 0), so the number of reads and the bar of 65 do not move. The number is
still logged as `sv` and `svz`, so it can earn its way back.

The `flowVote` stamp comes from the same score and sits on every signal
engine's trades, so it means something slightly different from this step on.
Any later study of `flowVote` must keep trades from before and after apart, by
entry date: only Flow's rules number moves here, so the other engines' rules
numbers do not mark the change.

**The gamma set-up sells at 3 ATR** (`ENGINES_FLOW_WALL_3ATR`, on). The set-up
buys a stock within 4% under its call wall (the strike with the most open
calls). Its shares used to sell at the wall; now they use the book's usual
target, 3 ATR over the entry. The entry rule, the 2 ATR stop and the 20-session
limit are unchanged. This is a real rule change with its own switch, separate
from the check below. The reasons:

- 13 pre-market scans, May 27 to June 12, 2026: 68% of 147 stocks within 4%
  under their wall (50 names) reached it within 7 sessions, against 70% of the
  other covered stocks for a level the same number of ATRs away. With a gamma
  score of 3 or more: 65% of 51 against 72%. No pull in either.
- The wall sat about 0.75 ATR over the price on average, against a 2 ATR stop.
  Over 110,000 stock-days since 2006, a 0.75 ATR target with that stop made
  +0.28% a trade and a 3 ATR target +0.79% (a gap of 0.51 points by month,
  t 4.9). That is any stock on any day, not gamma set-ups.
- Against it: on the 51 gamma cases themselves the wall target lost less (-0.65%
  a trade against -3.53%), because those weeks fell. The scan sample is small,
  overlapping and from one stretch of market, and the bars leave out delisted
  names. That is why the check keeps counting.

While the flow-score paper trial runs, Flow's own long set-ups are shadow
trades, so for now the new target shows on those.

**The call-wall check** (`lib/engines/gamma-wall-check.mjs`, `wallCheck` in
`engines.json`, All engines tab "Do call walls pull the price?"). A read only:
it opens, closes, sizes and re-targets nothing. Each case is one stock on one
day, from that day's close. It asks whether a later high touches the wall
within 7 sessions, and compares that with the share of the other covered
stocks (20 or more, funds left out) whose highs rose the same number of their
own ATRs over the same sessions. A stock counts once per 7 sessions. Two rows:
the set-up's own trades, real and shadow (an answer from 30 cases), and every
logged stock within 4% under its wall since 2026-11-23, when the wall rule
changed (from 100). "More often" needs 5 points and t 2 across stocks.

The same request added two test signals and the move-size read for dealer
gamma: docs/top-picks.md "Order flow test signals". Test:
`node scripts/order-flow-signals-smoke.mjs` (run by engines-smoke).

Its [rule card](#rule-cards-2026-12-22) covers the target change only: share
trades on every covered stock logged within 4% under its call wall should do
0.25 points a trade better sold at 3 ATR than at the wall, it stays at 0.1 or
more, and it is read on 2027-12-15.

## Storyline pack (2026-12-22)

`ENGINE_FIXES` step 22 (`STORY_PACK`, tag `story`, the newest layer), every
signal engine and Downside, Owner Settings `ENGINES_STORYLINE_GATE` (on). The
bake hands `runEngines` the company storylines that are getting worse on bad
news (`engineStorylines` in `lib/news-storylines.mjs`, spec
[`news-pipeline.md`](news-pipeline.md) section 6), from a file under 30 hours
old. In `consider()` after the news, event and credit gates, `storyBlock` holds
back a new call or long shares when the story is **major** (severity 3); the
skipped trade is a shadow trade of the gate kind `story` ("Storyline gate" on
the gate scoreboard) and closes as `gate-cleared` when the engine later opens
the trade for real. A **serious** one (severity 2) buys the new long at half size
(`storySizeMult`, `STORY_GATE.mult` 0.5, never under one contract or share),
after the tape and credit steps; paper trials keep their lot. Puts, core
engines and trades already open are never touched. A story with no new item in
5 days no longer counts. New trades carry `story` (status, severity, subject).
A failed `news-events` data check sets the feed to null for that run. The
engines page health has `storylines` (names in the feed, how many are major).

No history test: the storylines start with this feature, so the gate is judged
live on its shadow trades. Off: the storyline never holds back or sizes a
trade; the rules step is the key only. $0 AI in the engines.

## Not in scope

- No real money and no broker other than the Webull paper sandbox.
- No spreads, and no short stock.
- Share trades, core-engine holdings included, reach the paper account as
  long-only stock orders since 2026-11-19 (#869); nothing is sold short.
- The Allocator never resizes a lot.
- No engine result feeds a Top Picks grade, gate or record.
