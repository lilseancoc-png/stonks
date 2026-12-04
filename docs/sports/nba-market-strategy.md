# NBA market research (`nba-market-1`)

NBA uses sportsbook prices to compare two-player combinations across each
day’s slate, as well as one player from each team within a game. NFL ranking is
unchanged. The existing first-issued prop
record is immutable; NBA also starts a separate prospective cohort so its
results are not mixed with the old ranking. No retrospective accuracy gain
is claimed. New games, recorded before kickoff, test this strategy.

## Selective issuance and the Rebounds & assists picker

The current `nba-market-4` policy (`nba-market-3` with the market floor lowered from 50% to 45%, 2026-12-04, Owner Settings switch `SPORTS_NBA_LOOSE_FLOOR`; `nba-market-3` was `nba-market-2` plus Kalshi's exact rungs) can pass an entire game or issue a single
standard leg. It uses the free PropLine lineups feed and requires a confirmed
starter or reserve, at least five of the last ten played games in that role,
no unresolved role flags, and a lowest conservative market estimate above 45% (50% under `nba-market-3`) from
at least three fresh operators. Expected lineups and inactive players do not
qualify. The daily slate takes the same qualifying pool and retains Goblin
More, cross-game and exact-payout checks.

The **Rebounds & assists** view restricts candidates to rebounds or assists.
It uses final PropLine tracking data joined by player, team, opponent and
Eastern game date, with minutes as a consistency check. At least five
same-role tracking games and fifteen total opportunities are required.
The forecast multiplies estimated minutes by recent rebound chances or
potential assists per minute and the player's observed conversion rate.
When three matched games reflect a currently absent teammate, they contribute
a sample-discounted adjustment to opportunities per minute. A count model
using the existing stat spread checks the posted side under ±10% minutes.
The conservative tracking chance and the conservative sportsbook chance must
both favor the same side. The tracking estimate is experimental.

The scheduled NBA data refresh uses the existing `PROPLINE_API_KEY` to
populate an Owner-only rolling 28-day tracking record in R2. It fetches up
to 180 final game records on a cold start and incrementally checks new finals
and late tracking data on later runs. The interactive and scheduled prop
scans add one bulk lineup request each. Missing lineup data leads to a pass.
Missing tracking data only prevents a pick in the focused view.

The track record shows the new general selector by version, plus a focused
per-game cohort with coverage, leg hit rate and the rate at which both
standard legs won. The slate still uses Pick Builder for manually tracked
cross-game or Goblin entries. Existing research bundles replay with their
original policy. The remaining sections describe the pricing, original
selection behavior and archive underlying both versions.

## Quote comparisons

The existing PropLine key makes two bulk NBA requests: PrizePicks and
reference operators DraftKings, FanDuel, BetMGM, Pinnacle, BetRivers and
Fanatics. Current prices are available with the existing free key; the
provider's paid EV endpoint is not used. See the primary
[provider contract](https://prop-line.com/docs), especially timestamps,
bookmakers, full-game periods and the distinction between DFS synthetic
prices and sportsbook payout odds.

- Only pregame, full-game, coherent Over/Under pairs from the same operator,
  market delivery, player and threshold qualify. One-sided N+ ladders,
  withdrawn selections, suspended/boosted markets, contradictory duplicates,
  invalid odds and stale data are excluded. NBA PrizePicks lines must
  explicitly identify their DFS type as standard, or Goblin More for the daily
  slate; unknown types, Demon and promotional lines are excluded. No best-price mixing across
  operators or deliveries is used to remove margin.
- Both sides must be offered within five minutes and within thirty seconds
  of each other. An outcome that missed its market's latest delivery is
  excluded. Where a book publishes its own timestamp, it must also be fresh.
  Pinnacle's cached-feed timestamp is required: a fresh scrape cannot refresh
  a source that is already fifteen minutes old. Cache hits recheck age.
- American prices become implied probabilities, then the margin is removed
  with Shin's method (`shinProbabilities` in `lib/sports/nba-market.mjs`,
  since 2026-11-11; it was a plain divide-by-the-pair's-total before). Shin
  takes more margin off the longer price, which is how books actually shade
  favourite/longshot pairs: −200/+160 becomes 64.1% instead of 63.4%, and an
  even pair still splits 50/50. Quotes carry `vig_method: "shin"`. Accept
  overround from 0% through 25%; reject underround or extreme-margin pairs. PrizePicks' synthetic +100/+100 values never enter
  this calculation. Normalization is a market estimate, not a guarantee that
  a bookmaker probability is correct.
- Reference prices use half thresholds on integer count stats, avoiding the
  unknown push mass in whole-line two-way odds. For an integer PrizePicks
  threshold T, More T has the same strict win event as sportsbook Over T+0.5,
  and Less T is Under T-0.5. Fantasy scores have no such integer guarantee
  and remain research without a supported comparison.
- For different thresholds, monotonicity gives bounds, with no interpolated
  point estimate. For example, a book's fair Over 25.5 probability is a lower
  bound for More 24.5. A contradictory ladder is excluded. At least three
  distinct reference operators are required for a supported comparison.
  The smallest book lower estimate and largest upper estimate form a quote
  sensitivity range; they are **not statistical confidence intervals**.
- Exact comparisons additionally report the median fair probability. Raw
  last-change times produce a repricing watch when multiple references move
  after PrizePicks; that is a hypothesis, not proof of a lag, and never adds a
  second probability boost for information already in the prices.

Player identity, team stint, recent activity, injury restrictions and eight
usable played games still apply. The history score no longer excludes an
otherwise eligible NBA candidate just because it is below 50: the market
comparison drives selection. Research can still show two ideas when market
coverage is incomplete; that pair displays **Pass**, not a recommendation.

## Role and game context

Minutes use a recency-weighted last ten, with measured teammate-DNP changes
shrunk by n/(n+10). Material absences require a teammate with at least twenty
normal minutes and at least three explicit DNP observations; insufficient
evidence flags unresolved rotation risk. The 10th–90th historical minute
range describes variation, not a confidence interval. Minutes are capped at
48 for this regulation-minute scenario.

Stat production per minute can change in the same measured DNP sample.
Usage is estimated from FGA + 0.44×FTA + turnovers, scaled by team minutes and
team totals. A possessions proxy uses team FGA + 0.44×FTA + turnovers −
offensive rebounds, normalized to 48 minutes. Recent opponent/team tempo
adjusts the scenario, bounded to 0.8–1.2 of the player's team rate. Missing
box inputs remain unavailable. Position defense, player/opponent splits,
location and rest remain visible in the original evidence.

These are **experimental opportunity scenarios**. They do not increase the
market probability or claim a confirmed starting lineup. Unresolved teammate
status, unmeasured material rotation changes and a minute range over fourteen
minutes make the entry screen pass. Prospective snapshots let later models
test whether these inputs improve predictions.

## Team efficiency and pace (`sports-model-6`)

NBA stat forecasts now include `team_context`: both teams' offensive and
defensive rating (estimated points scored/allowed per 100 possessions), net
rating and pace per 48 minutes. These are computed from the existing stored
player boxes and final schedules, not a new paid feed or official NBA ratings.
The [NBA definitions](https://jr.nba.com/basictraditional-stats-vs-advanced-stats/)
separate scoring efficiency from game pace.

A game counts only when both teams have complete possession inputs and
minutes, at least five distinct players, and their points reconcile exactly
with the final score. Possessions are the average of both teams' `FGA +
0.44*FTA - OREB + TOV` estimates; pace uses the teams' summed minutes so
overtime does not look like a faster regulation game. Each team uses up to
20 complete games from the last 60 days, with at least five required per
team. Eight league-average pseudo-games shrink short samples. The league
baseline also uses only those earlier games.

For every historical forecast the context is captured **before the game's
calendar date**. Today's boxes are added only after all that day's forecasts.
The four efficiency inputs are own offense, opponent defense, own defense
and opponent offense relative to the league. Net rating is explanatory only,
not a fifth correlated input. The pace input is the matchup's average pace
relative to the player's own team's normal pace, because the player's past
production already reflects its usual tempo.

These factors are fitted per stat on residual errors after the existing
opponent, location, absence and accepted game factors. Each needs 200
observations on both sides of the chronological check, better Brier and log
loss, and a Brier gain larger than its date-grouped standard error. A failed
factor remains visible as context with `applied: false`, without changing
probabilities. Old stored models and incomplete team data remain usable.
The next normal NBA data refresh fits the new factors; code deployment alone
does not change the stored model.

Prop explanations and frozen records carry the ratings, sample counts, date
and applied factors. Player forecasts, Pick Builder and MCP share that same
model output. The NBA shortlist's history/model score therefore includes
accepted team adjustments; sportsbook estimates are not multiplied again by
those factors. The market support, role-risk and payout gates remain in force.
NFL inputs and prediction math are unchanged.

### Initial offline check (2026-11-13)

Compared with the preceding model code on the same 74,566 stored player
rows across the 2024–2026 seasons (latest results November 11), efficiency
passed the incremental check for 9 of 12 stats. Pace passed for rebounds
and rebounds + assists. Steals, blocks and turnovers kept neither factor.
The resulting probability-error changes were small: held-out Brier score
for points moved from 0.2373 to 0.2371 and assists from 0.2315 to 0.2310
(lower is better). The check uses proxy lines as described in the model.

The smaller real offered-line samples were mixed: points improved from
0.2578 to 0.2570 (133 observations), while rebounds worsened from 0.2543
to 0.2548 (109). This supports testing the inputs prospectively, not a claim
of a proven win-rate or return improvement. Existing first-issued results
remain frozen; new records preserve the model version and team inputs.

## Pair choice and actual payout

For the per-game alternative, consider the best ten research candidates on
each team and choose the pair
with the strongest conservative pair estimate, favoring resolved role risk.
For supported comparisons, a fresh, previously validated opponent link from
the existing points/rebounds model can provide a Gaussian-copula sensitivity
range. Over/Under direction reverses the correlation sign appropriately.
This transfer to sportsbook marginals is still experimental. An unsupported
or stale link uses Fréchet bounds instead of assuming independence. No
unvalidated same-game correlation estimate silently becomes a precise price.

No 3× payout is assumed. The Owner enters the actual total multiplier shown
for those two players and clicks **Evaluate pair**. A positive screen needs
both props supported, no unresolved role risk and a positive return at the
lower sensitivity estimate: multiplier × probability − 1. The screen always
states its experimental status; a positive screen is not verified alpha.
Changes to entered payout or the board invalidate the displayed result.

**Save paper pair** is an explicit same-origin Owner POST. It freezes one
paper pair per game, with the original snapshot, players, side, threshold and
owner-entered payout. Idempotent repeats are safe; replacing it with a
different pair or payout returns 409. A pass can be saved for research and is
reported separately from positive screens. Source age, snapshot expiry and
both kickoff times are rechecked at use/save time. No wagers are placed.

## Private evidence and replay

The Owner API and collector save the same evidence under
`_stonks/sports/v1/nba/research/`:

- `inputs/<sha256>.json`: immutable, compressed complete stored statistical
  input (players, original season rows/schedules, model and status).
- `<season>/games/<id>.json`: compressed first decision and last fifteen full
  snapshots; snapshots used to issue either frozen leg and the first saved
  paper entry are pinned. Raw PrizePicks/reference boards, normalized quotes,
  injury details, every scored candidate, rejection reasons, role/matchup
  features and chosen pair survive together. There is no outcome-based
  replacement. Intermediate snapshots can be dropped to meet a sixteen-MB
  raw/two-MB compressed per-game limit; first/pinned/latest evidence remains.
- `<season>/index.json`: compact issued/paper summaries and the last supported
  pregame pricing of the **original** thresholds. Started games close without
  incorporating in-game prices. A later scan repairs an index write
  interrupted after its game object was saved.

Content hashes detect corruption; capped decompression prevents oversized
records. These keys never enter the public data generations or reader.
Responses require the signed Owner session and are `private, no-store`.
No API key is included in a response, stored decision or download.

The game and prospective-record UI download a gzip JSON bundle containing
all retained snapshots and their exact statistical inputs. Web downloads
over four MB fail explicitly rather than omitting fields; the private CLI
has no web-response ceiling. Offline replay verifies the decision and input
hashes, then reruns the live scorer/selector using the frozen time, histories,
injuries, prices and model. It cannot silently substitute current data.

```sh
# Read-only statistics from the private store
node --env-file=r2.env scripts/nba-research-report.mjs
# Complete private export, including bundles above the web limit
node --env-file=r2.env scripts/nba-research-report.mjs --season=2026 --game=<id>
# Offline verification; no provider or store calls
node scripts/replay-nba-research.mjs data/nba-research/nba-research-<id>.json.gz
```

## Prospective metrics and collection

The NBA track-record view separately reports all first-issued research
props, both-win pair results, exact-price Brier/calibration bins, indicative
closing value and paper unit returns. Calibration bins with fewer than thirty
samples say so. Closing comparisons require a supported exact price for the
same original threshold, captured within ten minutes before kickoff; they
are not automatically the true closing sportsbook price or proof of profit.

Paper ROI uses the entered payout only on fully resolved win/loss pairs;
push/void pairs are excluded because operator settlement/reboot rules are
not reconstructed. Missing final stats or player rows remain pending; a partial NBA box score
  never supplies an inferred DNP. Observed cancellations/postponements remain
  excluded even if a later schedule reopens the game. Positive screens and
pass entries have separate paper-return breakdowns. Never select new cutoffs
using the already-inspected historical holdout; these new, frozen decisions
provide a fresh prospective sample instead.

The combined collector (hourly since 2026-11-17, every half hour before)
remains in place, with NFL unchanged. A
new NBA-only workflow captures at :22 and :52 during UTC 16:00–03:59 (since
2026-11-17; it ran every five minutes during UTC 17:00–07:59 before), eight
minutes before each possible on-the-hour or half-hour tip-off. Baseline
workflow queues are separate so NBA runs cannot displace a pending NFL scan;
shared R2 leases coordinate actual writes. A busy collector defers safely
while the combined collector continues to NFL. Baseline
traffic is about 75 requests/day from the combined job plus 48 from the NBA
one since 2026-11-17 (it was 144 plus 300), within the existing free key's
1,000/day allowance before interactive use. A failed or busy research capture
no longer stops the props record (2026-11-17); the run logs a warning. GitHub
schedule delays can leave closing coverage incomplete; timestamps determine
quality, not the scheduled time. Outages preserve old records and produce
pass states; NBA outage evidence can still be retained.

Offline regression coverage: `npm run test:nba-alpha` and
`npm run test:sports-props-browser` (desktop and mobile). Fixtures exercise
freshness, withdrawal, duplicate ladders, margin removal, threshold bounds,
correlation, role risk, exact replay, immutable paper entries, settlement,
CLV/ROI, Owner/CSRF isolation and the unchanged NFL feed contract.


## Daily slate selection and freshness (November 13, 2026)

The NBA board now also ranks a two-player pair across every eligible game for
**today**, and separately for **tomorrow** in the selected timezone. It uses all
matched candidates, not just the old per-game winners. Each leg needs three
fresh reference operators. Players and teams must differ; started, postponed,
unmatched and stale selections stay out. Pairs without unresolved role risks
rank ahead of research-only pairs, then the highest joint lower estimate wins.
Dominated candidates with the same game/team/stat/side/role/risk case are pruned;
there is no arbitrary top-ten cutoff in slate selection.

Different-game estimates multiply the marginal quote bounds, explicitly assuming
independence. They never use the fitted opponent link from a same-game model.
Same-game alternatives use the existing validated copula sensitivity or Frechet
bounds. These are experimental estimates, not measured winning percentages.
The slate card adds both selections to Pick Builder, where the actual payout can
be evaluated and the entry saved in the journal. Existing immutable per-game
issuance and paper-pair records remain separate; their win rates do not measure
this new cross-game selector.

Previously the board expired after two minutes or the earliest selected source
on **any** game. A duplicate research snapshot could also carry an almost-expired
deadline into the entire new response. NBA validity now follows each game's own
five-minute quote/selection ages, thirty-minute injury report limit and earliest
canonical/provider tipoff. The slate has its own two-leg deadline. Reuse requires
more than thirty seconds left and at least the new analysis deadline on the prior
research snapshot; it cannot shorten
another game's validity. The legacy top-level expiry remains a conservative
fallback for older clients.

`refresh_after_utc` separates polling from validity: refresh within two minutes
or thirty seconds before expiry, with a thirty-second minimum retry interval.
Automatic NBA refresh requests fresh provider data (the provider's existing
thirty-second force-reuse guard still applies). On a delayed/failed refresh the
previous analysis remains readable, while actions reject expired lines. Hidden
tabs stop polling and refresh when resumed. NFL ranking and polling are unchanged.

## Goblins and payout-aware slate comparisons (November 13, 2026)

The NBA slate also searches explicitly tagged Goblin **More** offers, including
alternate thresholds. It does not accept the synthetic Under outcomes in the
feed. These offers use the same fresh three-book comparison and role checks.
The standard per-game issuance, real-line calibration archive and their win-rate
cohorts remain standard-only; complete research snapshots retain Goblin offers
and candidates for replay. NFL selection is unchanged.

The card compares standard, mixed and double-Goblin pairs across a local day's
games. Its shortlist shows four probability-ranked pairs per offer mix, plus
all currently priced pairs and the highest-hit pair. The full supported offer
pool is searchable for custom comparisons. Only distinct players from distinct
teams may form an entry.

PropLine's [DFS payout documentation](https://prop-line.com/docs) supplies the
published standard schedules, not numeric PrizePicks Goblin modifiers or exact
entry quotes. Its synthetic +100 prices are not payouts. The Owner therefore
enters the **actual two-pick Power total multiplier** shown in PrizePicks for
each exact pair. Nothing is inferred from the standard 3× table, the number of
Goblins or a per-leg modifier. [PrizePicks explains variable payouts here](https://www.prizepicks.com/help-center/payouts).

Confirmed pairs rank by conservative expected net per unit staked,
`multiplier × joint probability − 1`, then by conservative hit probability.
The card also shows the central estimate where available, the sensitivity
range and the break-even win probability. A promoted best-value pair must have
positive conservative EV and no unresolved lineup/workload risk. Otherwise the
card labels the highest-hit pair as research. “Best value” means **among checked
pairs**: unpriced combinations cannot be ranked by EV. Every checked pair is
evaluated from the full pool, even if its lines were pruned from the probability
shortlist. Thus a lower-hit pair can win when its actual payout is higher.

Same-origin Owner POST `nba-slate-payout` rechecks current sources, games and
exact offer IDs before saving. Quotes are private and owner-specific under
`_stonks/sports/v1/nba/payouts/<owner hash>.json`, limited to 64 records. Identity
includes both players, games, stats, sides, thresholds, offer types, provider
projection IDs and canonical starts. Quotes expire after five minutes or tipoff;
source expiry can end the displayed analysis earlier. Fresh source reads do not
extend the payout confirmation. Changed lines, another day or owner, stale
quotes and missing support cannot inherit a payout.

Add both copies available market probabilities and, into an empty Power entry,
the checked payout to Pick Builder. Editing the selections/operator/format or
reopening after its deadline clears that carried payout. Saving a paper entry
retains Goblin tags, exact lines and the entered multiplier in the journal.
Goblin thresholds do not enter standard-line movement history. This is still
an experimental estimate, not a measured Goblin win rate or verified alpha.
