# Valuation lab (Owner, 2026-11-17)

Owner · Research → **Valuation lab** (`?tab=valuation-lab`, `&symbol=NVDA` opens one stock).

A stock price is what the last buyer paid. This page asks what a stock is worth under
assumptions the Owner chooses, compares that with the market price, and works backwards
to show what the market price is assuming. It then puts the company next to its own last
year and next to the analysts, and lists what the analysts or the model may be missing.

## Methods

All eight run on one set of inputs (`valuationLabFactory` in `lib/valuation-lab.mjs`,
`VALUATION_LAB_VERSION` 2).

| Method | What it does | Rate-sensitive |
|---|---|---|
| Cash flow (DCF) | Trailing revenue grown for N years (first-year growth fading in a straight line to long-run growth) × a free-cash-flow margin (today's margin plus a drift), discounted at a WACC: cost of equity = 10-year yield + shock + beta × equity risk premium; debt at 10-year + spread, after 21% tax. Terminal value by the Gordon formula. Off for banks and brokers. Refused when the discount rate is within 1 point of long-run growth. | Yes |
| Earnings path | Forward EPS (price / forward P/E, else the analysts' +1y EPS, else trailing) grown 3 years at the EPS growth input, sold at the exit P/E, discounted at the cost of equity, plus dividends at today's payout ratio. | Yes |
| Peer multiples | Peer medians from `valuation-bands.json` (forward P/E, EV/sales, price/sales; EV/sales skipped for banks) × (1 + premium) applied to this company; the median of the three (a profitable company: forward P/E alone). Peers are the tracked names in the same sub-industry (4+ names), else the same sector label; a Mega-cap tech stock is compared with the other mega-caps first (2026-12-03). | No |
| Own-history multiples | The stock's own median forward P/E, EV/sales and price/sales over its saved sessions in `valuation-bands.json` (needs 20+ sessions) applied to today's numbers; the median of the parts. Since 2026-12-10 price/sales uses the long weekly median (`ps.long`, rebuilt from SEC filings as first filed and weekly closes since about 2010, two years or more) instead of the saved sessions, and a trailing P/E part (long `pe.long` median × trailing EPS, profitable names only) is added; both are labeled with their span. Owner Settings `VALUATION_LONG_HISTORY` (on) turns the long ranges off. | No |
| Growth-adjusted P/E (PEG) | Fair P/E = fair PEG × EPS growth (growth capped at 40), × forward EPS. Off below 3% growth. The peer median PEG (Yahoo) is the default. | No |
| Earnings power | Two-stage payout model: payout = 1 − growth / ROE, discounted at the cost of equity, Gordon terminal. Works for banks. | Yes |
| Book value + excess returns | Residual income: book value per share (price / P/B) plus the discounted excess of ROE over the cost of equity, fading at 0.6 a year. Off when P/B is over 25 (book means little there). | Yes |
| Street target | Analysts' mean target (low to high shown). | No |

The blend is the weighted mean of the methods that produce a positive value (weights
normalize over those). Defaults: DCF 25, earnings 20, peers 20, own history 10, PEG 5,
earnings power 5, book 5, street 10; banks/brokers 0/20/25/5/0/20/20/10; early-stage (no
earnings) 35/0/35/15/0/0/0/15.

## Inputs (30)

- **Rates and risk:** 10-year yield, rate shock, equity risk premium, beta, borrowing spread.
- **Growth:** first-year revenue growth, years of above-normal growth, growth forever after.
- **Earnings:** EPS growth, earnings surprise / recession hit, FCF margin, margin drift, ROE.
- **Multiples:** exit P/E, peer premium, fair PEG.
- **Economy and markets:** S&P 500 move (× the stock's beta), dollar and oil moves (the
  Market Analysis scenario layer's measured sensitivities, `sensitivities[].vector.usd` /
  `.commodity`; the oil one is scaled by 0.35 per 1% of oil, as the scenario layer does,
  `OIL_DAMP`). The market, dollar, oil and party moves together are capped at ±45%.
  A rate shock goes through every discount rate instead, so rates are never counted twice;
  the stock's measured rate response (`rate10y`, % per 10bp) is shown beside it as a check.
- **Policy and politics:** corporate tax change (points off the 21% federal rate, applied to
  the US share of profit), tariff cost (points of revenue, after tax, against today's net
  margin), foreign sales lost to retaliation (applied to the non-US share), party-in-power
  tilt. The US share comes from the SEC geographic split; 60% when unknown, and the page
  says so.
- **Odds for the range:** chance of a recession (Kalshi's recession market from the Crowd
  desk, else 15%). Only the range of outcomes uses it.

## Environments (29)

One click sets several inputs at once (added to the current defaults; the note says what
moved). Quick: defaults, bear, bull, rates ±100bp, recession. Economy: soft landing,
stagflation, boom, deflation scare. Rates and the Fed: cutting cycle, higher for longer,
bond selloff. Market mood: bubble, bear market (S&P −20%), credit crunch. Policy and
politics: tariff escalation, trade deal, tax cut to 15%, tax hike to 28%, Democratic or
Republican sweep, and the two split governments. Oil and the dollar: oil ±40%, dollar ±8%.
History: the outside view on growth (see "Reality checks"), offered only for a stock with a
growth record to match.

The party scenarios read the Party tracker (`party-tracker.json`): the stock's sector ETF
(`KIND_PARTY_ETF`) return against the S&P 500 a year while each party held each branch,
weighted 0.5 president, 0.25 House, 0.25 Senate (`partyTiltFor`). The stock's kind comes
from the grade's macro fit, or from `macroContextKindOf` when the macro context is off. They are history, not a
forecast, and the page says so. They are hidden when the party data is missing.

### News since the last report (2026-11-29)

Each stock's high-impact or needs-review news events still in force (the review
list in `lib/news-events.mjs`, docs/news-pipeline.md), up to five, ride the row
as `news` and show as the "Big news since the last report" card: impact, needs
review and why, what it changes, the stock's move after SPY since and whether
that has priced it in, the source link (http(s) only) and, when the news read
stated a dollar size, a "Try it in the model" button. The button is an
environment in the "News since the last report" group (`news-1`..`news-5`,
also a `scenario` for the MCP's `value_stock`): revenue or guidance news moves
first-year growth by the amount's share of a year's revenue, EPS or margin news
moves the earnings surprise by twice that share, signed by the surprise
(`valuationPreset`). The card shows what it does to the model value. Defaults
never include it. Display only.

## Range of outcomes

300 seeded draws (the seed is the symbol, so the same inputs give the same picture) move
growth, margin, the risk premium, rates, the exit P/E and the peer premium by a typical
amount around the inputs; the recession case is applied to the share of draws the
recession odds say. Shown as a histogram with the 10th / 50th / 90th percentiles, the
share of draws worth more than the price, and a comparison with the one-year range option
prices imply (IV from `ivRank`). The table of every covered stock uses 200 draws.

## The story

- **Five views of the same company:** revenue growth, EPS growth and forward P/E as of
  last year (trailing four quarters vs the four before; own median P/E), the analysts
  (next fiscal year; peer median P/E), our Earnings Forecast (the quarter vs a year
  earlier, from filed numbers), what today's price implies and your input.
- **Then vs now:** revenue, net income, net margin, free cash flow, EPS and the own-history
  multiples, last four quarters vs the four before, plus revenue growth by quarter.
- **The analysts' record:** the last four EPS estimates vs actuals, the beat count since
  the first stored print, estimate revisions and raises/cuts, the target range, our
  forecast vs the analysts' same-quarter estimate (within 20 days of the quarter end) and
  the shareholder yield. "Assume the usual surprise" moves the earnings input by the
  average surprise.
- **What the analysts may be missing:** a beat habit, estimates still catching up, our
  forecast vs theirs (our EPS is GAAP, theirs usually adjusted, so revenue is the cleaner
  read), buybacks.
- **What our model may be missing:** the P/E near the top or bottom of its own range, the
  options' implied move, the usual earnings-day move, a model far from the analysts'
  target and which growth input explains it.

### Next fiscal year (2026-12-22, `lib/estimate-history.mjs`)

What a stock is worth hangs on the year after this one, so the story also carries next
year's EPS now and 7, 30, 60 and 90 days ago with how many analysts raised or cut it
(Yahoo's own trend). Yahoo keeps no history of its sales estimates, so both years' sales
and EPS are saved whenever they change (`estimates` in `earnings-forecast-state.json`,
Owner-only); the 30 and 90 day sales changes fill in as that history builds. The umbrella's
demand factor reads next year's EPS change, falling back to this year's. No request, no AI.

## What the price expects, and odds from option prices (2026-12-22)

The `#vl-outlook` card under the headline numbers, two reads that change nothing else:

- **Expectations gap** (`lib/expectations-gap.mjs`): the growth today's price needs (the
  lab run backwards), beside what analysts expect for next fiscal year, what the company
  guided to on its last call, and what the options' low case would need (the price with a
  10% chance of closing below, about a year out). Points of growth: under ten says little.
  A dollar guide for next fiscal year is set against what analysts expect for this one. A
  guide stated against the quarter before, or for a period that can not be placed, is left out.
  For NVDA and AMD it adds what Polymarket and Kalshi say an hour of a rented H200 will
  cost (`lib/gpu-rent.mjs`).
- **Odds from option prices** (`lib/option-odds.mjs`): the chance of closing below or
  above a price and of touching it, and the range options cover 80% of the time, per
  expiry. Out-of-the-money quotes with a live bid and ask become volatilities (Black-76 on
  the implied forward), and the slope of the put price against the strike is the chance.
  Prices outside the quoted strikes are not read. These are market prices, fear premium
  included, not forecasts. Also on the stock page's Options tab.

Both are in `value_stock`, are logged daily and are graded in the Calibration lab
([quant-labs.md](quant-labs.md) "Forward calls"). Tests: `node
scripts/option-odds-smoke.mjs`, `node scripts/expectations-gap-smoke.mjs`, `node
scripts/estimate-history-smoke.mjs`.

## The gap read

- **What today's price assumes** (solved by bisection, everything else held): first-year
  growth, FCF margin and equity risk premium that make the DCF equal the price; the exit
  P/E and EPS growth that make the earnings path equal it; the premium to peers; the PEG
  the price works out to.
- **Where the methods disagree**: the spread, the method closest to the price, the input
  that moves the answer most (each input nudged by a fixed step, ranked by swing).
- **What the market may be seeing**: estimate revisions, the site grade and macro fit,
  short interest, days to earnings, the forward P/E against its own saved range, the
  Earnings Forecast quarter, today's party mix and its sector history.
- **What the model may be missing**: bank / early-stage / cash-burn caveats, terminal
  value share over 75%, thin peers, non-USD reporting, an unknown US share, and what no
  model here sees.

Also on the page: a football field (each method's value and its range across rates
±100bp and growth ±6 points, plus the options' one-year range), a rate × growth grid of
the blend, and a table of every covered stock at defaults with the share of draws worth
more than the price.

## Reality checks (2026-12-22)

One card under the headline numbers, three questions the model cannot answer about itself.
Each part is left out when its data is missing.

**Stock pay is a cost** (`lib/stock-pay.mjs`, switch `FCF_AFTER_STOCK_PAY`). Not on the card,
but in the cash-flow method's starting margin: free cash flow for the last four quarters less
stock-based pay for the same four quarters. The reported figure adds pay in shares back, and
the lab holds the share count flat, so the cost was nowhere. The source line under the FCF
margin says which figure is used. A company whose four newest quarters do not carry both
numbers keeps the reported one. In an investment phase only capital spending comes back into
the margin, not the stock pay.

**Foreign accounts in dollars** (since 2027-01-05, `lib/foreign-accounts.mjs`, switch
`FOREIGN_ACCOUNTS_USD`, docs/top-picks.md "Foreign companies' accounts in US dollars"). Also not
on the card. Taiwan Semiconductor, Novo Nordisk, Alibaba and ASML report in their own currency;
the lab used to divide those sums by a US share count and call the result dollars. Revenue, cash
flow, cash, debt and sales estimates now arrive in dollars, so the cash-flow method, the sales
multiples, book value and the implied growth are in one currency. A note on the page names the
currency, the rate and its date. With no rate the methods that need those figures stay off. The
analysts' next-year EPS is not used as a stand-in for forward EPS there, because it can be in the
company's own currency. The company's own sales guide ("What the price expects") is read in the
currency it was given in: a dollar guide is set against sales converted at today's rate and says
so, a local-currency guide against the sales as reported.

**Growth the price needs, against history** (`lib/valuation-base-rates.mjs`, switch
`VALUATION_OUTSIDE_VIEW`). The lab solves for the sales growth today's price needs and states
it as an average a year over five years, because the first-year rate fades. It then looks up
how often S&P 500 companies that were growing as fast delivered that or better, and does the
same for your own growth inputs. Under 10% reads Rare, under 30% Uncommon. "Try the outside
view" sets the first-year growth, the years of fade and EPS growth to what the middle company
went on to do. The table, `research/valuation/growth-base-rates.json`, holds aggregates only
(no company is named): first-filed annual revenue since fiscal 2009, a company counted only
while it was in the index when it filed. Five starting speeds, plus companies growing 25% or
more on $25B+ of sales; a group under 30 cases is not used. Companies that failed or were
bought are missing, so the record is a little too kind, and one company can count in several
years. Rebuild it by hand with `node scripts/growth-base-rates.mjs` on files kept outside the
repo. The Top Picks AI grader's valuation line gets one clause of it (docs/top-picks.md).

**Its own SEC filings** (`lib/filing-flags.mjs`, switch `FILING_FLAGS`, sources in
docs/corporate-structure.md "Red flags in a company's own filings"): a late-filing notice, a
changed auditor, past statements withdrawn, and a newest report that says its controls are not
effective or that it may not keep going, each with its filing link.

**Largest customers** (`lib/customer-concentration.mjs`): the customers and shares of revenue a
company tags in its newest quarterly or annual report (companies must list customers of 10% or
more, usually without names). A share filed for the whole company wins over one filed inside a
segment; shares that add to more than all of revenue are not summed.

The stock page's Grade tab (Fundamentals) shows the filing check and the largest customers;
the MCP's `value_stock` returns `outside_view`, `filing_flags` and `largest_customers`, and
`get_stock` the last two. No AI call. Test: `node scripts/reality-checks-smoke.mjs` and
`node scripts/filing-flags-smoke.mjs` (both also run by `quant-labs-smoke`).

## The umbrella (2026-11-30)

The lab values a stock on the analysts' path with today's 10-year yield; every policy,
legal and rate-path dial starts at zero, so its value is the one with every worry
lifted. The umbrella (`lib/valuation-umbrella.mjs`, `valuationUmbrellaFactory`) puts six
factors over it, each with states that move the lab's own inputs, and odds for each state:

| Factor | Worse | Lifted | Applies to |
|---|---|---|---|
| Rates path | +50bp, spread +0.25 | -50bp, spread -0.25 | every stock |
| Financing squeeze | spread +1.5 x e, risk premium +0.75 x e (suppliers and power: growth -3 x e) | spread and premium -0.25 x e | e by Booms & busts role (borrower 1, power 0.8, supplier 0.7, spender 0.35, user 0.3), else leverage; banks 0.5; +0.2 with a 5%+ default chance |
| Policy and export rules | chip export names: lose the whole China + Hong Kong revenue share (SEC split; 60% of it before version 4); importers: 0.75 pts of revenue in tariff cost; domestic-rule names: earnings -5% | win back half the China share as growth; +1 pt growth; earnings +2% | names on a Federal Register topic, with tagged rules, linked prediction lines or regulatory news, or 30%+ foreign sales |
| Legal and governance | a cash loss per share beyond what is booked (largest of the SEC reasonably possible loss (the estimate, or the top of the range less the reserve), the reserve again, a sized news item, or 1% of market value for unsized bad legal news or the newest report's own warning of a material loss; capped at 25%); risk premium +0.25 for a leadership problem | risk premium -0.15 (overhang) | names with an SEC legal figure or legal / leadership news |
| Demand and margins | growth and EPS growth -max(5, 60%), earnings -10% to -35%, margin -3 pts | "beats": +3 pts growth, +1 pt margin | every stock |
| Geopolitical tail | earnings -40% x e, risk premium +1.5 x e | none | TSM (e 1), names the Taiwan prediction rule links (0.6), chip exporters in the supplier role or with 10%+ Taiwan revenue (0.5) |

Odds (percent, worse / lifted) are set by written rules in `umbrellaExposure` from data
the bake already has, and every rule writes the evidence line shown on the page:
rates tilt with the 2-year yield over fed funds (±5), the next Fed meeting's Kalshi /
Polymarket odds (±3) and CPI (±5) around 25 / 25; financing starts 15 / 15 and rises with
the junk-bond spread (4%+ +10, 5%+ +20, a quarter point wider in 5 days +8), the AI
buildout stage for buildout roles (bust +15, late or strain +8) and credit flags (+3 each);
policy starts 12 (6 without a topic) and adds 2 per Federal Register document in 90 days,
15% of each adverse or easing prediction line's price, and 10 / 8 per negative / positive
regulatory news item; legal starts 8 and adds 15 for negative legal news, 5 for a
needs-review item, 5 for a reserve of 0.5%+ of market value and 10 for a leadership
problem; demand starts 15 / 15 and moves with the 30-day EPS revision, guidance and
earnings news, the AI stage for suppliers, power and borrowers, and the Kalshi recession
odds (x0.3 for a beta of 1.2+, else x0.2); the Taiwan tail takes the most-traded Taiwan
line scaled to about a year (2% to 20%; 3% when there is none). Worse plus lifted never
passes 95%.

From the value of every combination of states (up to 486, each valued once; odds only
re-weight them) the factory gives the values below. The analysts' target is one of the
lab's methods and does not move with our inputs, so each combination is valued with the
street weight at zero and the lab's value is moved by the same ratio: clean stays the
lab's headline, and no state is cushioned by the street target (on 2026-11-30 data a
demand break for the largest chip name came out about $11 a share higher with the
target left in). The export hit converts a share of total revenue to the lab's share of
foreign sales with the lab's own US share (0.6 when unknown); a US-only seller gets none.
The factory gives: **clean** (every factor as now: the lab value),
the **Mingstreet value** (odds-weighted), **lifted** (worries lifted, demand intact: the
rebound case), **stress** (every worry), the chance the value is above the price, the
bridge from clean to ours (each factor's odds switched on in turn; the steps add up),
the value if each factor settles either way, the chance of each factor's worse state
that alone makes our value equal the price (or "not alone"), the single chance of every
worry at once that matches the price, and `whyPriced`: the ladder (stress, price, ours,
clean, lifted, the analysts' low / mean / high), the price against our values, what the
price implies about the worries and growth, which case the analysts' mean is closest to,
the options' range, and where we sit (between the market and the analysts, below both,
or above both).

Since 2026-12-22 (`VALUATION_UMBRELLA_VERSION` 3; `umbrellaCheck` keeps versions apart):

- **Sales at risk from a sized report** (`revenueAtRisk`). The SEC split says where customers
  are billed, not where the product ends up, so the China line can miss sales routed through
  another country. When a labeled regulatory or legal event states an amount of revenue or
  guidance at risk, the policy factor's worse case uses the larger of that share of a year's
  revenue and the China rule (a quarter's amount counts four times; at most half of revenue;
  under 0.5% is ignored). What the foreign-sales input cannot carry comes off first-year
  growth, at most 30 points. A legal item adds 10 to the policy odds. Such an amount no longer
  also counts as a legal bill.
- **Filing red flags** (`governanceFromFlags`, `FILING_FLAG_RULES`). Controls said to be not
  effective, doubt about keeping going, withdrawn statements or a report still late put 0.9
  points on the return investors ask for in the legal and governance worse case, in place of
  0.25: about what research on companies reporting control problems has found they pay. A
  changed auditor alone keeps 0.25. The odds of that case rise by 8, 10, 8, 6 and 4 points
  (controls, doubt, withdrawn, late, auditor), at most 20 together. The sizes are set by rule,
  not measured here.
- **Largest customers** are a line of evidence under demand and margins. They do not move the
  odds.

Version 4, same day (the look-ahead build):

- **A ladder instead of one rule of thumb** (`policyLadder`). "China times 0.6" was one
  number nobody had stated. Chip export names and any name with a sized report now show up
  to five sizes of a year's sales, smallest first, each with its dollars and what the stock
  would be worth: the company's own number, what analysts have cut from next fiscal year's
  sales in 90 days (30 when that is all there is), the largest outside report, every
  customer billed in China and Hong Kong, and every customer billed in Asia (a ceiling). The
  worse case takes the China line, or a sized report when it is larger, and the page marks
  it. A share the foreign-sales input cannot carry comes off first-year growth.
- **The filing's own warning** (`legalPossibleRead` in `lib/filing-flags.mjs`,
  `FILING_FLAGS_VERSION` 2). When the newest report calls legal losses or fines reasonably
  possible and possibly material without a size, the legal worse case takes 1% of market
  value. Before, that needed bad legal news first. A denial, the accounting policy line
  ("we disclose a loss when ...") and tax lines do not count. It is not a red flag.
- A late-filing notice counts once: as the red flag when the filing list has it, else as
  legal news.

- Bake: `attachUmbrella` joins `row.umbrella` (exposure, odds, evidence, baked values)
  onto every `valuation-lab.json` row after `buildValuationLab`, plus a file-level
  `umbrella` block (market reads, the three-month check). Sources: `macroBackdrop`
  (rates detail, CPI, HY spread), `fedNextDecision` on the prediction tracker, the Taiwan
  and linked lines (`linkedLines`), the Owner Booms & busts credit reads and stage,
  `policy-news.json` Federal Register docs (`frDocsFor`), the labeled big news
  (`row.news`), the SEC revenue split (`geoShares`) and the SEC loss-contingency frames.
- SEC legal figures: `fetchLegalFrames` reads the free XBRL frames API (one call returns
  every filer) for `LossContingencyAccrualAtCarryingValue`,
  `LossContingencyEstimateOfPossibleLoss` and `LossContingencyRangeOfPossibleLossMaximum`
  at the two latest quarter ends, at most six calls once a week, kept only for the covered
  names (both share classes when one filer has two), kept in the Owner-only
  `valuation-umbrella.json` (read before the wipe; a failed read keeps the last one).
- Daily log and check: the same file keeps one row per stock per ET day (price, clean,
  ours, lifted, stress, the analysts' mean, the implied chance) for 400 days;
  `umbrellaCheck` compares each day 91+ days old with the price 91 days later: median miss
  for ours, clean, the analysts and no change, and how often the price moved the way ours
  pointed. Measurement only.
- Page: the umbrella card sits under the headline numbers; the odds boxes change the
  value at once and are kept per device (`stonks-valuation-umbrella-v1`, only the factors you change, so the
  others follow the build's odds day to day; Reset odds); lab
  input changes flow into the umbrella; the sticky bar and the all-stocks table carry the
  Mingstreet value and lifted value.
- MCP: `value_stock` returns `umbrella` (values, factors with evidence and triggers,
  bridge, why priced, where we sit, ladder, check) and takes `umbrella_odds`.
- Kill switch: `VALUATION_UMBRELLA=0` (Owner Settings → Research): no umbrella on the
  rows; the state file is kept. No AI call; nothing here changes a pick, a grade, a gate or
  an engine.
- Tests: `node scripts/valuation-umbrella-smoke.mjs`, `node
  scripts/valuation-umbrella-browser.mjs`.

## Why it trades here (2026-12-01)

The Owner asked for one stock's value "and the reasons behind it" and found the
technical, mechanical and narrative answers too thin to pass at a real desk:
a site grade number, one P/E percentile, an options range, and no news on a
day the stock moved 7%. The data for a better answer was already in the build;
it never reached the valuation. `lib/price-explain.mjs` joins it, once per
stock per build, after the umbrella.

**The return split.** 250 daily returns are regressed on SPY (beta, R²); what
is left is regressed on the equal-weight peer group's move beyond each peer's
own market beta (the group load, clamped -1 to 2.5), so a high-beta group in a
rising market counts as market, not group. Each window (last week, month,
three months, since the last report, last year) is then split into market =
beta x SPY's move, group = load x the peers' move beyond their beta, and the
rest, which is not explained by the market or the group (company news, flows,
other factor moves and noise). For a before-the-open report the "since the
last report" window starts at the close before the report date.
The same fits split the year's daily variance into market, group and own.

**Four lenses.** Each lens is a list of factors with a reading in plain words,
`pull` (holds the price up, holds it down, both ways, or context that explains
the level without pushing it), the numbers behind it and their source. The
lens stance is "holding the price up" when the weight of up factors is at least
twice the down weight and one more, the mirror for down, else mixed or
neutral.

- Fundamental: the EPS growth the price implies against our default, the
  forward P/E against its own history and peers, estimate revisions, sales
  growth and our Earnings Forecast, earnings quality (net income above what the
  operating margin earns, capital spending against cash flow), the beat record,
  the street's targets, the balance sheet and capital return, the umbrella's
  single-worry and all-together implied odds against ours, and our value.
- Mechanical, flows and positioning: how much of the move is the market, what
  options price (IV against realized, put skew z, term), the open-interest
  walls, the open-interest gamma proxy (`computeGexSummary`, net sign and flip,
  with the usual dealer convention stated), seven days of signed unusual flow
  (a lean only past the grade's 3-contract / $1M floor), short interest (a
  rise counts only from 3% of float), FINRA short volume
  and borrow, the tracked funds' 13F moves and insiders' open-market Form 4
  trades, and the 24-hour perp where one trades.
- Technical: the moving averages, the 52-week range, support and resistance,
  RSI and MACD, realized volatility and the last session's volume, relative
  strength against SPY and peers, and the grade's entry-timing read.
- Narrative, news and sentiment: the AI news read (the stand-in written when
  no headline reached the read is never shown), labeled high-impact events
  with the priced-in check, the last report and how the stock took it, the
  earnings-call brief, the market stories it is part of (narratives tracker,
  its Booms & busts role), StockTwits / Reddit / Wikipedia attention, linked
  prediction markets, rating changes, news volume against the stock's own
  normal (GDELT where fresh, else our own headline counts), and the
  umbrella's policy and legal lines.

Readings that only describe a level (open-interest walls, overbought or
oversold RSI, high realized volatility, 13F moves, gamma) are `context`, not a
vote: the site cannot see dealers' or funds' real positions. A street target
filled from the Webull backup is left out of the breakdown (the MCP returns
it as written).

**Holes.** Each lens counts the inputs it reads that this stock had
(`coverage`) and lists what it could not see (`blind`). The file carries
`explainHoles`: how many covered names lacked each input, and
`NOT_COLLECTED`, the kinds of data a desk would use that the site does not
collect, each with why it matters and a free source.

The breakdown is from the build at the default inputs; the page's sliders do
not re-run it. No AI call, no download; display only. `VALUATION_EXPLAIN=0`
leaves it out. MCP `value_stock` returns it as `why_priced_here` and
`data_holes`.

**Input fixes the same day** (found checking a dual-class mega-cap): the share count comes from
market value / price when Yahoo's count differs by more than 20% (one share
class of a multi-class company); when capital spending jumped (4+ points of
revenue and 25%+ over a year earlier) the DCF's free-cash-flow margin drifts
half way back toward the operating cash margin less the old spending level,
up to 10 points (power, data center, energy and telecom names skipped); a profitable company's peer value is the peers' forward P/E alone
(sales multiples shown, not counted); and when this year's and next year's
analyst EPS growth sit more than 15 points apart, the default is the middle of
the two and revenue growth.

## Company bonds (2026-12-01)

When a stock has bonds in the iShares USIG / HYG funds, the lab's borrowing
spread input (`creditSpread`) starts from its own spread over Treasuries
(`row.bond`, from the stock's `credit` block, spec
[`company-credit.md`](company-credit.md)); otherwise the leverage rule of
thumb stays. The umbrella's financing factor reads the same bond read: a
distress level adds 20 points to the worse odds and 0.3 to the exposure, a
warning 12 and 0.15, a watch or widening spread 6, and a tightening spread 5
to the lifted side, with one line saying where the bonds trade.
`exposure.financing` carries `bondBp` and `bondLevel`. MCP `value_stock`
returns `company_bond`.

## Trends (2026-12-01)

`lib/valuation-trends.mjs` reads which way money and prices are moving and prices
another year of it into the value. Rules were written before looking at any stock;
the sizes are all in `TREND_RULES`. Today's daily bar is dropped before 16:00 ET
(`dropOpenBar`), so a half-built session never reads as a trend.

**Market reads** (`marketTrends`, from data the bake already has):

- **Rates** (`ratesTrend`, FRED `DGS10`, `DGS2`, `DFF` from the shared cache): up when
  the 10-year rose 0.25+ points over 60 sessions or the 2-year 0.30+; down mirrors. An
  early turn is a 20-session move of 0.15+ against the 60-session one (0.20 when the
  60 is flat). Hikes are priced when the 2-year sits 0.25+ over fed funds, and the gap
  rising 0.15+ in 20 sessions adds +3 to the "higher for longer" odds. Tilts on the
  umbrella's rates odds (worse, lifted): up +8 / -5, early up +4 / -2, down -5 / +8,
  early down -2 / +4.
- **Credit spreads** (`spreadsTrend`, `BAMLH0A0HYM2`, `BAMLC0A0CM`): widening when junk
  rose 0.30+ in 20 sessions or 0.50+ in 60; tightening when both fell 0.25+; early
  widening when a 0.15+ rise in 20 sessions starts from the bottom quarter of three
  years. Investment grade rising 0.10+ confirms. A blank year-earlier month reads
  unknown, not flat. Tilts on the financing odds: widening +8 / -4 (early +4 / 0),
  confirmed +4 / 0, tightening -3 / +5.
- **Bond sales** (`issuanceTrend`, SIFMA months in `ipo-credit.json`): the last three
  complete months of junk plus convertible sales against the same months a year
  earlier, rising or falling at 25%. Supply rising into widening spreads adds +4 to
  the financing worse odds; supply met by tightening adds +3 to lifted.
- **Who is raising money** (`raisingTrend`): covered companies' raises (debt,
  convertibles, shares; buybacks apart) over the last 90 days against the 90 before,
  from `ipo-credit.json`'s tracked events and `capital-raises.json` merged and deduped
  (`raiseEventsFrom`, `dedupeRaises`: one event per company and kind within 14 days,
  at the largest size). Rising or falling at 25% with 4+ events; with fewer, the SEC
  424B prospectus count of the last complete quarter against a year earlier decides.
  It names the biggest raisers and the hyperscalers' own debt and convertible sales
  (part of the build is borrowed). Rising adds +3 to the financing worse odds, +2 more
  into widening spreads.
- **Hyperscaler capex** (`capexTrend`, `ai-capex.json`): the trailing 12 months against
  the last full year (else the year-on-year change) plus the count of raised and cut
  guides. Up from +15% (or +10% with at least as many raises as cuts), down at 0 or
  below (or more cuts with under +10%). Strength is the lead over 40, between 0.25 and
  1. A run-rate 15+ points under the last full year's growth is "still growing, but
  more slowly" and counts at half strength. When rates are rising and the build is
  still up, the read says so: spending keeps climbing while rates rise.
- **Sector money** (`sectorFlows`, the wide tier's stored closes): each sector SPDR
  against SPY over one and three months on the same dates. "In" at +3 points over
  three months with the month not against it; a month of +3 against a flat or falling
  three months is an early turn.

**Credit trends together** move the financing odds by at most +10 worse / +8 lifted
(`finTrendCap`), scaled by how much credit bites the stock (0.5 plus half its credit
exposure). When the five-day spread rule and the trend both see a widening, the larger
of the two counts, not both.

**This stock's trend items** (`stockTrendItems`), each a change to the lab's own inputs
if it keeps going for a year. Sizes are a second year beyond the analysts' first-year
path, which already holds the guidance:

- **Capex, by the stock's role in the buildout** (Booms & busts): a supplier gets
  first-year and EPS growth +4 points times the strength, power +3, a borrower +3 plus
  0.15 points of credit spread, a spender a free-cash-flow margin drift of -1 (-0.5
  more when it raised its own guide). Halved when the analysts' 30-day revisions
  already move the same way (3+ net). A user of the capacity is context only.
  Keeps going 55% of the time with 3+ guides, else 45%.
- **Raising money** (90 days of the merged raise events): a share sale or convertible
  at 0.5%+ of market value cuts earnings by 0.4 of its share (the cash it brings in
  earns something; convertibles half again) and adds 0.1 to the risk premium; debt at
  2%+ adds 0.15 of credit spread; a buyback at 0.5%+ adds 0.4 of its share to
  earnings. Keeps going 50%. Raises never reverse: they continue or stop.
- **Sector money flow**: money going in lowers the risk premium by up to 0.1 points
  (full at 8 points over three months, never under 0.05), early 0.05; going out
  raises it. Keeps going 40% (early 35%).
- **Price trend** (daily closes, 221+): above a rising 200-day with the 50-day over it
  and not lagging SPY over three months is up; down mirrors. A 50/200 cross inside 15
  sessions, or a price cross of the 200-day inside 10 with the month agreeing, is
  early. Risk premium -0.1 (early -0.05), down mirrors. Keeps going 45% (early 35%).
- Flows and price are momentum, not cash flow: together they move the risk premium by
  at most 0.15 points (`momentumCap`).

**Pricing** (`priceTrendItems`): each item's effect is the value with its moves against
the value without, street target weight at 0. The items together become the umbrella's
seventh factor, **Trends in money and prices**, when they move the value 0.5%+. Three
states: "keep going" is the full move, "turn back" reverses half of it (money raising
left out, it only stops), "stall" changes nothing. When the trends help the stock,
keep going is the umbrella's "lifted" side and turn back its "worse" side; when they
hurt, the mirror. Odds: keep going = the items' persistence weighted by their effect
(25 to 65), turn back = 15 (25 when the biggest item is early). Both are set by rule,
not measured; the page and the MCP say so. The trends factor is left out of the "ours
on average" comparison, so it does not tilt that read.

**Where it shows:** a Trends card above the umbrella on the Owner Valuation lab
(`vlTrendsHtml`, from the build at default inputs; market pills for rates, spreads,
bond sales, raising, capex and sector money), the umbrella's trends row and evidence,
and MCP `value_stock` `trends` (`market` and `stock`, with `helps`,
`keeps_going_pct`, `turns_back_pct` and each item's `never_reversed`) with
`umbrella_odds.trends`. The bake log prints counts and directions only.

**What is counted where:** a company's own bond spread is the credit thread's
(`row.bond`, "Company bonds" above) and moves its financing odds directly; this section
adds only market-wide spread, bond-sale and raising trends on top, capped together.
The two are separate sources, so the stock's own spread and the market's trend can
both count. Inside the value, a borrower's capex item and a debt raise each add credit
spread to the lab's inputs; that is a change to the value, while the umbrella's
financing odds are a separate weight on the states, so they do not double one number.

**Switch:** `VALUATION_TRENDS=0` (Owner Settings → Research): no trend read, the
umbrella's trends factor does not apply and the rates and financing odds lose their
tilt. No AI call, no new download; display only, so no pick, grade, gate or engine
changes. Tests: `node scripts/valuation-trends-smoke.mjs` (synthetic) and
`node scripts/valuation-umbrella-smoke.mjs`, both also run by the umbrella browser
check.

## Data and switches

- Bake: `buildValuationLab` in `scripts/build.mjs`, right after the grade index, writes
  the Owner-only `valuation-lab.json` (one row of inputs per non-ETF stock plus the base
  result and story). Inputs: per-ticker fundamentals, quarterly history, earnings history,
  revisions, segments and `ivRank`; `valuation-bands.json` peers and own medians; the
  scenario sensitivities; the grade index; `earnings-forecast.json`; the Party tracker;
  the Crowd desk's Kalshi recession odds; the 10-year / 2-year yields and the 3-month
  bill. No fetch, no AI call.
- Kill switch: `VALUATION_LAB=0` (Owner Settings → Research). Off writes nothing; the
  stored copy stays as it was.
- The page recomputes in the browser with the same factory (pasted with `toString()`, so
  no backslashes, backticks or outside names in it, comments included); input changes
  are kept per device in `stonks-valuation-v1`. An environment button moves the economic
  inputs and keeps the method weights you set. The Inputs panel sits beside the results
  on a wide screen and is folded above them on a phone (its heading counts the changed
  inputs); `?symbol=` follows the stock on screen.
- MCP: `value_stock` (Owner) runs the same code with optional `inputs`, `weights` and
  `scenario`, and returns the range and the story too (`scenario` in the result is null
  when the one asked for does not exist for that stock).
- Display only: nothing here feeds a grade, a gate or the Track Record. The Top Picks AI
  grader reads the lab's value and the umbrella as context (docs/top-picks.md).
- Tests: `node scripts/valuation-lab-smoke.mjs` (includes 400 rows with blank, zero,
  negative or junk fields: no throw, no raw values in the text), `node
  scripts/valuation-lab-browser.mjs`.
