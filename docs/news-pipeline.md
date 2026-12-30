# News pipeline and grade v2 (2026-11-29)

Owner build "news pipeline and grade v2". Five parts, each with its own Owner
Settings switch; every switch off gives exactly the earlier behavior. No new AI
call, no new download, no new serverless function or workflow. Nothing here
changes a grade, a Top Pick's selection, a gate or the six-name roster. The one
part that can act on a trade (news against open positions) acts only for clear
thesis killers and only through the exits that already exist.

| Part | Code | Switch (Owner Settings) | Files |
|---|---|---|---|
| Structured news events | `lib/news-events.mjs` | `NEWS_EVENTS` (AI & cost) | rides `data/<SYM>.json` (`_newsEvents`, internal) |
| News event log | `lib/news-events.mjs` | `NEWS_EVENT_LOG` (Data & desks) | Owner `news-events.json` |
| News against open trades | `lib/news-positions.mjs` | `NEWS_POSITION_FLAGS`, `NEWS_POSITION_ACT`, `NEWS_POSITION_PUTS` | Owner `news-positions.json` |
| Press-release text (2026-12-22) | `lib/filing-release-text.mjs` | `NEWS_FILING_TEXT` (AI & cost) | kept texts ride `ticker-judgment-cache.json` |
| News read score (2026-12-22) | `lib/news-read-score.mjs` | `NEWS_READ_SCORE` (Data & desks) | `readScore` in Owner `news-events.json` |
| One story across sources | `lib/news-feed.mjs` (`mergeSameStories`) | `NEWS_STORY_MERGE` (Data & desks) | none |
| Grade v2 challenger | `lib/grade-v2.mjs` | `GRADE_V2` (Research) | shadow keys in the existing files |
| Better inputs for the read (2026-12-22) | `lib/news-read-inputs.mjs` | `NEWS_READ_STORIES` (AI & cost) | none |
| Superseded facts (2026-12-22) | `lib/news-facts.mjs`, `lib/news-story-memory.mjs`, `lib/news-subjects.mjs` | `NEWS_FACT_CHECK` (AI & cost) | Owner `news-story-memory.json` |
| Company storylines (2026-12-22) | `lib/news-storylines.mjs` | `NEWS_STORYLINES`, `NEWS_STORYLINES_AI`, `ENGINES_STORYLINE_GATE` | Owner `news-storylines.json` |

## 1. Structured news events

The per-stock AI read (`attachTickerJudgments` in `scripts/build.mjs`) used to
end in one sentiment word. The same request now also returns `events[]`, at most
six, most material first:

- `type`: earnings, guidance, contract, regulatory, legal, management, deal,
  product, analyst, macro, other
- `novelty` (new / repeat), `surprise` (−2..+2), `horizon` (days / quarters),
  `confidence` (high / medium / low), `priced` (yes / partly / no / unclear),
  `role` for deals (target / acquirer / none), `sourceTitle`

New inputs on the same request: the name's SEC 8-K filings of the last week
(`lib/sec-filing-news.mjs`, item numbers named) and what changed on its latest
earnings call against the one before (the transcript brief's `prior` block, at
most 100 days old), plus the stock's move since each headline after SPY
(`moveSince`), so the read can say whether a story is already priced.

`news.sentiment` and the catalyst vote are unchanged. `cleanNewsEvents` drops
items whose `sourceTitle` matches no supplied headline, filing or call line,
clamps the numbers and adds `hard` for a restatement or bankruptcy 8-K item
(`filingHardEvents`). The cache signature includes `NEWS_EVENTS_VERSION` and the
8-K / call block (`eventInputsKey`), so a deploy re-reads each name once; after
that a name re-reads only when its evidence changes, as before. The Claude path
and the Gemini fallback send the same schema. `NEWS_EVENTS=0` sends the old
instructions and schema byte for byte, so the old cache keeps matching.

### Press-release text and after-close calls (2026-12-22)

The read used to see an 8-K only as its item list. `lib/filing-release-text.mjs`
now finds the release attached to a filing (exhibit 99.1 in the filing's index
on SEC EDGAR, else another 99, else the filing's own item text), trims it and
puts it on the filing row as `text`; `eventInputsBlock` prints it under that
filing's line. Items 2.02, 1.01, 2.05, 5.02, 7.01 and 8.01 only, the newest two
filings a stock. A results release keeps its lead plus its outlook section with
that section's table rows (3,600 characters at most; the section is found by its
heading, else by the sentence that states or withdraws guidance), anything else
2,000; other table rows, contacts, call notices, safe-harbor and statement pages
are dropped. Checked on 55 filings of 32 large companies (October 20 to December
18, 2026): all 55 gave text, 40 from a release and 15 from the filing itself.

- It is fetched only for a stock that is about to get a fresh read, and it is
  **not** in the cache key (`eventInputsKey`), so a late or failed download
  never re-reads a stock.
- One request at a time, 250 ms apart, beside the SEC pass; a filing holds its read 40 s
  at most and the pass 150 s; a 403, 429 or rate page stops the asking for the
  build. No text means the filing line alone, as before.
- Kept by accession number on the stock's read-cache entry, so each filing is
  downloaded once. An empty result is kept too; a failure is not.

An earnings call has a date but no time, and every call was dated midday, so
the reaction to an after-close report was measured from the close before the
report's own session. `callSessionOf` reads the stored report session
(`earnings-history.json`), else the time SEC accepted that day's results 8-K,
and `callChangesFor` dates an after-close call 16:05 New York time on its day
(`afterCloseIso`). `callDate` and the cache key are unchanged. With no session
known the call stays at midday. The new time also lets a call made after a
trade opened that afternoon count as news for that trade.

### Impact, needs review and priced in (ne2, labeling audit, 2026-11-29)

The Owner's test case: an earnings call where NVDA says it will stop selling
to China at about a $10 billion hit. Before ne2 that came out as "guidance,
−2, quarters" with nothing about its size, no flag to read it, and nothing that
repriced the stock. `NEWS_EVENTS_VERSION` is now `ne2` (one re-read per name,
the same first build as #948) and each event also carries:

- **What it changes** (from the read): `detail` (a short line), `hits`
  (revenue / eps / margin / cash / guidance / none), `amountUsdM` (a dollar
  size only when the material states one) and `period`.
- **Impact** (`impactOf`, rules only): **high** for a −2/+2 surprise at
  medium or high confidence, a hard 8-K item, a quarters-long legal,
  regulatory, management, guidance or deal event with a direction, or a stated
  size of 2%+ of a year's revenue or 1%+ of market value; **medium** for any
  other event with a direction or 0.5%+ of revenue; **low** otherwise. Off-topic
  and low-confidence events never rank high.
- **Needs review**: a high event that lasts quarters or hits revenue, EPS,
  margin or guidance; a hard 8-K item; the serious 8-K items 1.05 (cyber
  incident), 2.06 (impairment), 4.01 (auditor change) and 3.01 (listing
  notice), added as their own events with no direction; a deal worth 10%+ of
  the company; a quarters-long management change. `why` lists up to four
  reasons ("About 4.3% of a year's revenue").
- **Off-topic headlines**: a headline that is not about the company
  (`headlineIsAboutSubject` on the title, then the article's start) is marked
  "may be about another company" in the read's input; an event built on one is
  kept as `offTopic` at low confidence, so it never counts, flags or closes.
- **Novelty by date** for call and filing events (`eventNovelty`): new within
  3 days of the call or filing, else repeat. Reused reads re-date it.
- **The call brief's own words**: the summary, risks (marked when the last
  call had them too), legal lines, financial rows and capital-allocation lines
  join the call block, so a risk said only on the call can become an event.

**Priced in** (`pricedCheck`; rule replaced 2026-12-22, see "What the filing
says, stories and priced in v3" below): the stock's move after SPY since the
event against what a surprise that size usually moves it: 1.5 daily moves
(20-day) per surprise point, at least 2% a point. **yes** at the full move in the
event's direction, **partly** at half, **against** when it went the other way
by half, **no** otherwise, **unclear** with no direction or no move to read.
The read's own `priced` guess is kept beside it (`readPriced`).

**Review list** (`reviewList`): every high-impact or needs-review event still
in force (7 days, or 90 for quarters-long news; this bake's reads plus the
log), each with the priced-in check, sorted needs-review first, at most 40. A
management change dated on or after the filings the Leadership tab is built
from is marked needs review with "Leadership tab roles are from filings as of
<date> and may not show this change". It feeds:

- the **Valuation lab** ("Big news since the last report" card and scenarios
  under "News since the last report"): impact, needs review, the priced-in
  line and, when the read stated a dollar size, a one-click input change
  (`valuationPreset`: revenue or guidance hits move first-year growth by the
  share of a year's revenue; EPS or margin hits move the earnings surprise by
  twice that share), with what it does to the model value. Never applied by
  itself. The MCP's `value_stock` returns the same list as `big_news`.
- the **Owner brief** (finding `desk:news-review`, priority 1 when a
  needs-review event is not priced in yet).
- `news-events.json` as `review` (the prior list is kept on a bake where it
  did not build).
- the **strategy engines' event gate** (`engineEvents` → `view.live.events`,
  `eventBlock` in `lib/engines/config.mjs`, Owner Settings
  `ENGINES_EVENT_GATE`): a high-impact on-topic company event with a direction
  from the last 3 days (14 for quarters-long news) that the price has taken in
  only partly or not at all holds back a new trade against it (bad news: longs;
  good news: puts), shadow-tracked. Analyst notes, industry stories and "other"
  never gate. A failed news-event data check skips the gate for that run. New
  engine trades carry the name's `events` (type, surprise, priced).
- **grade v2** (`longEvents`, `g2-2`): high-impact quarters-long events 3 to
  63 days old keep half their say, at their priced-in state today.

Nothing here changes a Top Pick, a grade or the Track Record.

### Event labels v2 (event desk build A, 2026-12-03)

The Dec 3 build marked every big-news item on the Owner's held names high, and
most of them were opinion pieces ("Can Target Stock Fall 30%?" as a regulator
acting, "Worst CEOs Of 2026: Nike's Elliott Hill" as a leadership change), an
analyst's long-range target sized as money ("AWS could hit $1 trillion by
2032"), or speeches and hearings read as lasting regulatory events. v2 is
rules only (`lib/news-events.mjs`: `headlineStyle`, `reportsMove`,
`relabelEvent`, `impactOf` v2, `PRICED_RULE_V2`), and every rule only lowers a
label:

- **Opinion headlines** (a question, a list such as "3 Reasons", best / worst
  lists, a first-person pick, "the case to buy", analysis, takeaways, preview)
  keep their surprise at -1..+1 (`surpriseRead` keeps the read's value) and are
  at most medium; their dollar figure is not counted; they never reach the
  review list, the engine gate or grade v2's long news, and never close a trade
  (`killerFor`). **Speculative headlines** (could, might, may as a verb,
  market chatter, rumor, potential) are at most medium. Filings and the
  earnings call are never styled.
- **Dollar figures** count only for company event types (contract, deal,
  legal, regulatory, earnings, guidance, product), never for a year two or more
  years out; the share of revenue only when the event hits revenue, guidance,
  EPS or margin (or is a contract or a quarter); money the company chose to
  spend or raise (hits cash with good news: a buyback, a build-out, a loan) is
  sized for medium at most. A fine or charge is sized as before.
- **No direction** (surprise 0): at most medium unless a hard 8-K item.
- **Quarters-long stories with surprise 1**: guidance and leadership changes
  stay high (the company is the source); a regulator, court or deal story needs
  a filing, the call, an official or wire source, or a second outlet, read at
  high confidence.
- **Moves the article reports** ("Soars 7%", "shares fall 6%", "edge lower"):
  the move is read from the close before the session that moved
  (`moveSince(..., { fromPrior })`, `eventMoveSince`), for the priced-in check
  and for the "stock since" line the read sees.
- **Priced in** needs one daily move per surprise point (floor 1.5%) instead
  of 1.5 (floor 2%).

Stored events are not rewritten: the bake labels the log's rows and reused
reads again where it reads them (`relabelEvents`, with each stock's revenue
and market value), so old rows get the new labels on the first build.
`EVENT_LABELS_V2=0` (Owner Settings, Data & desks) goes back to the ne2 rules.
No AI call and no prompt change (no re-read).

Answer key: `research/events/label-answer-key.json`, the 40 items the site
showed as high on Dec 3 with a written rubric; scored by
`scripts/event-labels-smoke.mjs` (ne2 rules: 4 of 36 right; v2: 36 of 36, every
true high kept). The key is small, the truth is a written judgment (Owner
spot-check pending), and the MCP did not give each item's source tier or
horizon, so those are filled with the values that made the old rules say
high. The second check (build B, below) must pass this key before it may act.

### Second check on big news (event desk build B, 2026-12-03)

`lib/event-second-check.mjs`. Every event the rules still call high impact
(this bake's reads plus the log; not a filing fact, not macro, not off topic
or low confidence; up to 63 days old for quarters-long events, 7 for the rest)
is read once by the bake's analysis model (Sonnet under Claude,
`AI_EVENT_CHECK_MODEL` overrides; thinks at medium effort), up to 20 events a
call. It sees the headline, the first read's detail, type, surprise, horizon,
confidence, source, stated amount and the rules' reasons, and answers high,
medium or low under the answer key's rubric, with one reason and a quote of 5
to 25 words copied from the headline or detail. Unsure means high.

- **Lower only.** A verdict below high changes a label only when code finds
  the quote in the text the model was shown (`quoteVerified`: case, spaces,
  curly quotes and end punctuation aside). A verdict of high never changes
  anything, and nothing is ever raised. Filing facts (`hard`) are never sent.
- **Answer-key gate.** Once per check version (`SECOND_CHECK_VERSION`), the
  same model and prompt read the 40 answer-key items (two calls). Verdicts
  apply only when it gets 80%+ of the scored items right, lowers no true high
  and answers every item; until then (and always with `EVENTS_SECOND_CHECK=record`)
  each verdict is only shown. A run that errors or skips items is tried again
  on the next bake; a run that scores under the bar stays recorded until the
  check version changes.
- **Where it acts.** An applied verdict sets the event's impact (with a
  "Second check: ..." reason first), so it leaves the engine event gate
  (`engineEvents`), grade v2's long reading (`longEvents`) and the review list
  unless it is still flagged; one lowered to low never closes a trade
  (`killerFor`). The grader's news line says "lowered by the second check".
  The bake applies verdicts to this bake's reads and to the log rows where it
  reads them, like the v2 labels; stored rows keep their label.
- **Shown.** The review list items carry `secondCheck` (verdict, reason,
  quote, quote found, applied); MCP `get_event_risk` shows `second_check` per
  big-news item and `big_news_second_check` (mode, applies, answer-key score).
- **State** is `secondCheck` inside `news-events.json` (Owner-only, read
  before the wipe): verdicts by event (the review list's key, 70 days, 1,500
  at most), the answer-key result and each ET day's events / calls / spend.
- **Caps.** 40 events a day; `EVENTS_AI_USD_DAY` ($0.60, Owner Settings, AI &
  cost) of the event desk's estimated spend a day, the answer-key run
  included; the bake's own daily AI caps still apply.
  `EVENTS_SECOND_CHECK` (Owner Settings, Data & desks): on (default), record,
  off.

Cost: about $0.02 to $0.05 a call on Sonnet (20 events in, a short line
each out, medium thinking); a busy day is 2 to 6 calls, so about $0.05 to
$0.30, plus about $0.05 to $0.10 once for the answer-key run. Call types `event-second-check` and
`event-second-check-key` on Running costs. Test:
`node scripts/event-second-check-smoke.mjs` (run by event-labels-smoke), a fake
model, no AI call.

### Event cards and journal (event desk build C, 2026-12-03)

`lib/event-desk.mjs`, Owner-only `event-desk.json` (read before the wipe,
written after the prediction odds files). Changes no trade.

- **Cards.** One for each Fed decision, CPI (m/m), jobs report and core PCE
  in `calendar.json` within 14 days, and one for the next earnings of every
  stock an open Top Picks or engine trade holds or `picks.json` names
  (`earningsHx.next`), 24 at most. A macro card holds the market's guess
  (`prediction-odds.json` `consensus.upcoming`: Kalshi's middle and central
  80% range, or the Fed cut / hike odds), the S&P 500's past release-day
  moves (`historical-data.json` econ study: average absolute move, count,
  since) and the last 8 releases with surprise, z and the SPY / QQQ / TLT
  moves (`consensus.recent`). An earnings card holds the straddle-implied
  move, the average and largest past moves, implied vs past (rich at 1.3x,
  cheap at 0.8x), the beat and miss reactions, the median IV drop after a
  print (two prints at least), the run-up so far and the last four prints.
- **Scenarios** are sizes, never a direction the data does not show: macro
  typical down / up, a big down day (twice typical or the largest recent
  release-day move), and above / below the guess when 3+ recent releases did
  each; earnings up / down by the implied move (else the average) and by the
  largest move.
- **Dollars on the book** are worked out at read time by MCP
  `get_event_desk` (`bookEffect`, the Book risk `pnlOf` on
  `computeBookExposure`'s positions, Webull held sizes): macro moves each
  stock by its beta with stress_book's IV rule; earnings moves only that
  stock and drops its IV by the median past drop (10 points when unknown).
- **Written read.** Sonnet (`AI_EVENT_CHECK_MODEL`, medium thinking) writes
  90 words at most per card within 4 days, one call a bake for up to 5
  cards, once per ET day per card; again the same day only when the odds
  moved a number in the read off the card (the read shows `stale` until then). `numbersCheck` drops any read with a number the card does
  not hold (a date gives only its year and day). Never a trade suggestion.
  Shares `EVENTS_AI_USD_DAY` with the second check (each side counts the
  other's spend). `EVENTS_DESK_READ=0` skips it.
- **Journal.** Every bake before an event freezes what the desk said
  (`predicted`: the market's guess, typical / implied move, scenarios, the
  read). After it, `outcome` (macro: actual, expected, surprise, z, inside
  the 80% range; earnings: EPS surprise, move, beyond the implied move) and
  `moves` (run-up over 5 sessions, the event session, the next day and the
  next 5 sessions; macro SPY / QQQ / TLT, earnings the stock and SPY;
  confirmed closes only, a PM print counted from the next session) are filled
  as the data arrives. Kept 400 days, 600 entries; `summary` per kind.
  Nothing is filled that the data does not hold.
- `EVENTS_DESK=0` (Owner Settings, Data & desks) carries the prior file.

Cost: the read is one Sonnet call a bake at most, on the bakes where a card
within 4 days is new or changed: about $0.02 to $0.04 a call, $0.03 to $0.10 a
trading day, inside the event desk's $0.60. Call type `event-desk-read`. Test:
`node scripts/event-desk-smoke.mjs` (run by event-labels-smoke), a fake model.

**The move to expect** (January 2027, `lib/event-expected.mjs`, switch `EVENTS_EXPECTED_MOVE`, on;
off leaves the desk exactly as it was). Three additions, for display and the journal only:

- `expected` on the Fed, CPI, jobs and core PCE cards: the average absolute S&P 500 move the day is
  priced for. Once the session before the event has closed it is VIX1D, Cboe's one-day volatility
  index, on that evening (`basis: "vix1d"`: VIX1D / sqrt(252) x sqrt(2 / pi)). Before that VIX1D
  covers the wrong day, so it is the average move on past release days since 2007, scaled by the
  latest VIX against the average VIX on the evenings before those releases (`basis: "scaled"`). The
  card keeps both (`scaled` beside the VIX1D value). `asOf` is the close it was read from, never
  later than the evening before the event. VIX1D comes from Yahoo (`^VIX1D`), with Cboe's own CSV as
  the backup, and is asked for only while a card needs that evening; a failed download keeps the
  value the card already had for the same evening, else the scaled average stands.
- `releaseDays` on the core PCE card, which had no numbers: how many releases since 2007, the
  average move on them against days with no Fed, CPI, jobs or core PCE report, the share that rose
  and the last four. Release dates are FRED release 54 (`pce` in `HISTORICAL_RELEASES`), with six
  stray postings that were not the monthly report left out (`NOT_RELEASES`).
- `scorecard` in `event-desk.json`: expected against actual from the journal, for the macro days
  together, by kind and by basis, against the fixed past average and the scaled one on the same days,
  and the earnings cards' implied moves apart. Under 30 days it says it is too early to judge. The
  Calibration lab grades the same days (`macro-moves`, `lib/forward-calls.mjs`).

What it can never do: `typical` and `scenarios` are untouched (the suggestions and the reaction
trade's stop read them), `readInput` leaves both new fields out (so no paid read is bought because a
number moved), and nothing here feeds a suggestion, a pause, an engine, a grade or a pick. No AI.

Measured first (142 Fed, CPI and jobs days, May 2022 to December 2026): VIX1D said 0.99% a day on
average and the S&P 500 moved 0.99%; 58% of days stayed inside it. It missed by 0.59 points a day, the
scaled average by 0.63 and the fixed average by 0.67. One-day options are not clearly better than the
scaled average, and the page says so. Data and code: the project's `event-research-2026-12-22` folder.

**Company events** (2026-12-22, `lib/company-event-cards.mjs`, kind `company`, switch
`COMPANY_EVENT_CARDS`): the desk also carries the other dates the market can see coming for
open trades, Top Picks and the watch list, at most 10: Congress hearings
([policy-news.md](policy-news.md)), federal rules that take effect or close for comments,
quarterly and annual reports that are due or already late (`FILING_DAYS`, `GRACE_DAYS`), court
dates from cited news, and the calendar's other dated company events. Each card carries
`implied`: the move the stock's own options hold through that date and, when an expiry sits
close to it, the part priced for the event itself (`eventMove`). It is a size, never a
direction. The journal keeps them (a postponed event is dropped), the written read covers
them after the macro and earnings cards inside the same daily limit (about $0.01 a day more),
and the suggestions and engines skip them. Test: `node scripts/company-events-smoke.mjs`.

### Event suggestions (event desk build D, 2026-12-03; engines trade them, 2026-12-04)

`lib/event-suggest.mjs`, `event-desk.json` `suggest` (Owner-only). Plain
rules, no AI. Each idea uses options or shares, whichever fits the event
(owner, 2026-12-04: "It could be options or stocks just depends"); nothing
sells stock short or sells an option uncovered. Since 2026-12-04 the
protect ideas are traded on paper by the strategy engines (see
docs/engines.md "Event desk trades"), and until 2026-12-30 the reaction ideas
were too; those are now logged and scored only (`ENGINES_REACTION_LOG_ONLY`,
docs/engines.md "The reaction trade is logged, not traded"). An
engine trades only events with enough visibility (owner: "just any event we
have visibility on"); the capped premium sale is placed by hand. The Owner approves or skips on Open picks (Event desk
section). Nothing here changes a Top Pick.

- **Protect** (a held stock's earnings within 3 days): the bake reprices the
  paper book at Webull held sizes (`computeBookExposure` + `bookEffect`, the
  MCP's own book math; the raw ledger is read before the wipe for sizes only).
  When the card's worst scenario loses more than one engine risk budget
  (`ENGINES_RISK_USD`, else $10,000): bought at-the-money puts (calls when
  the book is net short through puts) in the first expiry held past the
  exit, as many as offset the position at a 0.5 delta (net delta dollars /
  spot / 100 / 0.5) but at most one risk budget of premium (1 to 50). The
  loss is the premium. When the book holds the shares, "or trim before the
  print by hand" rides along (an engine never sells another engine's
  shares). Visibility: the report time known (before the open or after the
  close), 6+ past prints, the largest past move and an implied move on file;
  otherwise `visibility.ok` is false and no engine trades it.
- **Capped premium sale**: implied move 1.3x+ the average past move with 6+
  prints: an iron condor, short strikes just past the implied move, bought
  wings at the larger of the largest past move and 1.5x implied. Four legs,
  so placed by hand (`placedBy: null`).
- **Cheap** (0.8x or less): shown only; the Earnings engine's straddle trial
  already trades that side.
- **Stand aside**: a Top Picks name not held reporting with a 5%+ move priced
  or typical, and a macro event whose release days moved the S&P 500 10%+ more
  than other days (Pattern lab). Scored on whether the event day moved at
  least that size.
- **Reaction trade** (logged and scored, not traded, since 2026-12-30): on the day of a CPI or jobs release that surprised
  (|z| 1+), only when SPY moved one way on 75%+ of 4+ recent releases that
  surprised the same way (`prediction-odds.json` `consensus.recent`; this
  measured rule is its visibility). Up with SPY's options rich or very rich
  (the shared IV rule): SPY shares, about one risk budget to a stop two
  typical release-day moves down (at least 1%), at most $250,000. Up
  otherwise: one at-the-money SPY call; down: one at-the-money SPY put (never
  short stock), each about one risk budget of premium. Held to the next
  session's 11:00 ET run. Its price is frozen when first shown. The record is
  close to close, so it includes the opening move the trade cannot catch;
  the text says so.

Each idea carries `vehicle` (option / shares / spread), `vehicleWhy`,
`placedBy` (`earnings`, `macro` or null), `visibility` (`ok`, `why`) and
`trade` (what an engine buys, or would buy while its kind is log-only: the view
marks it `logOnly`). The view adds `engineMode` and, once traded,
`engineTrade` (trade ID, engine, count, open or closed).

Legs come from the saved chain: the first expiry
that can be held past the exit (its exit day two sessions before expiry falls
after the event's exit day) within 45 days; a bought single option meets the
engines' own liquidity bar (mid 30 cents or more, bid/ask spread under 18% of
the mid), so what is shown is what an engine can buy; a condor leg's spread
under 25% of its mid and its mid 5 cents or more. Entry pays the ask and sells at
the bid. The log keeps each
suggestion once (`id` = kind | event id): the latest pre-event price stands,
except an approved one keeps the price it was shown at. At the 11:00 ET run
after the event (from 30 minutes before) it is scored from the saved chain,
closing at the bid / ask too (`pnlMidUsd` keeps the mid exit beside it), the
loss capped at the worst loss: P/L in dollars and as a % of the worst loss,
against doing nothing; a
leg missing from the chain for 3 days is `unpriced`, never a made-up mark.
`record` per kind: scored, paid, average, approved and their average, status
proving (under 20), positive or paused (20+ with a negative average; stand
aside: under half the days that big; protect, a hedge: its puts losing more
than `protectMaxCostPct`, 50%, of their price on average, owner 2026-12-04),
and `byVehicle` the same per vehicle. A protect row also carries
`score.hedge` (the held position's P/L over the same window from its net
delta dollars, and the two together) and its record `hedge` (totals, worst
report with and without the puts, and the share of the loss covered on
reports that went against the book). A
paused kind is not suggested, nor a paused vehicle of a kind (`kind:vehicle`).
A share idea is scored at the stock price less 0.05% each way, as a % of its
risk to the stop. Kept
400 days, 800 entries.

The Owner's choices live in `event-desk-decisions.json` (request-time only,
`REQUEST_TIME_EXCLUSIVE_KEYS`; `api/auth/[action].js` `event-desk`: GET, and
same-origin POST `{ id, act: approve | skip | clear }` under the
`event-desk-decisions` lease). The bake reads its hydrated copy before the
wipe and never pushes it; with no copy, marks already on the log stay.
`EVENTS_SUGGEST=0` (Owner Settings, Data & desks) makes no new suggestions
and keeps scoring the logged ones. `ENGINES_EVENT_DESK` (auto / approved /
off) decides whether the engines trade them. MCP `get_event_desk` returns them as
`suggestions`. Cost $0 (no AI, no network). Test:
`node scripts/event-suggest-smoke.mjs` (run by event-labels-smoke).


## What the filing says, stories and priced in v3 (2026-12-22)

From the NVIDIA case: the Nov 23 reinstatement filing and the Dec 9 pay filing
were both logged as "Huang resigns" (-2), one earnings call was 24 of the 64
logged items, the criminal charges and the late 10-Q read medium, and
"priced in" took only SPY off each headline's move. Rules only, no AI call, no
prompt change (no re-read of every stock; a stock with a fresh item 5.02
filing is read once more because its filing line changed).

- **The filing's own words** (`NEWS_FILING_READ`, `lib/sec-filing-news.mjs`):
  each item 5.02 filing is opened once (at most 10 a pass, 3 tries) and read
  by `leadershipRead` (`lib/corporate-structure/eightk.mjs`): `reinstate`,
  `change`, `depart`, `appoint`, `pay` or `unclear`, with the sentence it came
  from. Sentences dated more than 12 days before the filing, or "previously
  disclosed", are background. The title names it ("Executive pay only, nobody
  joins or leaves (Item 5.02)") and the read's input carries the sentence.
  `applyFilingRead` corrects an event that contradicts it (a pay filing is
  never a leadership change; a reinstatement or appointment is never an exit)
  and keeps what the read said in `readSaid`. Stored rows are corrected where
  the log is read (`applyFilingReads`), from the Leadership data's own read of
  the same filing; the file is not rewritten.
- **Late filings**: NT 10-Q, NT 10-K and NT 20-F notices are filing events
  (`eventClass: "late-filing"`, `hard`, -1, high, needs review).
- **Labels el3** (`EVENT_LABELS_V3`, needs v2; `seriousNews`): criminal charges
  against the company or its leaders, a late SEC filing, and a company's or
  filing's words that a loss could be material read high and needs review.
  Opinions, guesses, low confidence, dropped charges and a story about someone
  outside the company are left as v2 has them.
- **Stories** (`assignStories`): `story` is one real event: every item from one
  filing; every item from one call and the earnings and guidance headlines
  within 3 days of it; management headlines within 3 days of a 5.02 filing;
  every type one article was split into; and headlines of one type within 3
  days that share most of their words. `firstAt` is its first report. The
  review list shows one item per story (`also` = the rest), the engines get one
  per story and direction, the grader one line per story and direction.
- **Priced in v3** (`EVENT_PRICED_GROUP`, `lib/story-move.mjs`): the move runs
  from the close before the story's first report and is split the way the
  Valuation lab splits a move (`splitFit` in `lib/price-explain.mjs`): beta x
  SPY, then the group beyond the market (the tracked sector fund, SMH for
  chips, or else the equal-weight group of at least 3 covered names).
  Regulatory and macro stories take off the market only, since they move the
  whole group. A call after the close starts from that day's close. The bar is
  one of the stock's usual OWN daily moves per surprise point (floor 1%),
  growing with the square root of the sessions past the first two. **yes** at
  the full move, or when the first two sessions made it and at least half has
  held; **partly** at half; **against** at half the other way. The event keeps
  `ownPct`, `vs`, `reactPct` beside the old `afterSpyPct`. With too little
  history the check falls back to the move after SPY. When the whole group moved,
  the wording carries the group's own move ("+3.1% against SMH, which moved +8.7%"), so a
  small move of its own does not read as "the market ignored it".

The long reading for the shadow grade v2 (`gradeV2Long`) and the open-position
flags (`lib/news-positions.mjs`) stay on the older move, so what they are being
measured with does not change part way.

Tests: `node scripts/look-ahead-news-smoke.mjs`.

## 2. News event log (Owner-only)

`news-events.json` is read before the wipe and written after the grade index.
Each event gets one row with its type, surprise, confidence, source tier and the
stock's 1, 5, 10 and 20-session moves after the market (beta × SPY) and the
sector are taken out (`residualMovesOn` in `lib/grade-research.mjs`, the grade
research's own code, so there is one outcome tracker). Two items of one type on
one name inside three sessions count once. Every row is kept whole for 90 days
(`NEWS_EVENT_DETAIL_DAYS`, the longest any reader looks back); after that only
the rows a measure can score (new, with a direction) stay, without their long
text, up to 400 days. Until 2026-12-23 the log was cut at its newest 6,000 rows,
about 22 trading days at the live rate, so a test of 126 days could never have
ended; 40,000 is now only a guard on the file's size.

`measureNewsEvents` reads each type against a bar written before the first row:
30+ counted events, the 10-session residual (signed by the surprise) the same
sign in both halves, and a Benjamini-Hochberg q of 0.10 or less across the types
with 30+. Since 2026-12-23, before any type had 30 events, it also takes a t of
3 or more, and each type is judged once, when its events span 126 trading days
(the one pass rule, docs/top-picks.md); the same bar at t 2.5 before that reads
"watch". The Owner Lab Evidence board shows it as "News events"
(`newsEventsEvidenceTest`, start 2026-11-30). **Nothing feeds the grade until a
type passes and the Owner says yes.**

### Was the read right? (2026-12-22, measurement only)

`scoreNewsReads` (`lib/news-read-score.mjs`) runs after the log is filled and
rides it as `readScore`. It asks two things of stored rows and daily closes:

- **Agreement.** Each new story with a direction (no industry, off-topic or
  superseded rows) against the stock's first two sessions that could react to
  it, from `residualMovesOn` (beta × SPY and the sector out). The base close
  follows the story's New York time (`baseDateOf`; a title that reports a move
  is read from before that move). Several stories on one stock in one window
  are one outcome, scored as the strongest. The share right is compared with
  chance: the share of all covered stocks that moved that way over the same
  sessions, with a 95% range. Split by kind of news, source, confidence,
  impact, size, direction, and whether the read had the story's text
  (`src.text`, stamped by `markEventText` from 2026-12-22) or only a headline.
  Under 30 outcomes a split says "collecting"; the splits are many, so one that
  clears chance on its own is a lead to follow, not a finding.
- **Big moves.** Each covered stock's session of the last ten that moved 4%+
  and 2.5+ of its own daily moves after the market and sector: did the read
  have a story on the right side rated above low? `caught`, `underrated`,
  `no-direction`, `backwards` or `skipped`, with that day's headlines, 200 at
  most. With no story for that session, the session before's count, since a
  story is scored over two sessions. What was not caught is the list of candidates for the label answer key
  (`research/events/label-answer-key.json`); a person adds them.

The read is shown how far a stock has moved since each headline, so a read made
after the reaction can lean on the answer. `blind` scores only stories read
before the first reaction session opened, and the Evidence board row "News read
accuracy" (`newsReadEvidenceTest`, 60 such outcomes) judges that figure alone.
The MCP's `get_event_risk` returns the score to the Owner as `news_read_score`.
No grade, gate, exit or pick reads it. `NEWS_READ_SCORE=0` scores nothing.

A data check (`checkNewsEvents` in `lib/data-checks.mjs`, feed `news-events`)
fails when under half the names were read, or when half or more of 8+ names
carry a new −2 event at once (a broken read). The Update Checker, the Owner
brief and the Strategy engines page show it beside the other engine feeds.

## 3. News against open trades

Every bake checks each open Top Picks and strategy-engine trade against its
name's events of the last three days (news from before the trade opened is
ignored; low confidence is ignored):

- **flag**: a new substantive event whose surprise points against the trade.
  Log only.
- **tighten**: a flag the price confirms (2%+ against the trade after SPY). Log
  only; the log keeps what a stop at −25% from the flag would have done.
- **close**: a thesis killer from a reputable source (SEC filing, earnings call,
  wire, edited publication or company release):
  - `buyout`: the company is the target of a deal, high confidence. Closes
    option trades on both sides; share trades are flagged only.
  - `guide-cut`: a new guidance cut, high confidence, the stock down 2%+ after
    SPY. Closes calls and shares.
  - `integrity`: a restatement or bankruptcy 8-K item, or a new −2 legal event,
    high confidence, price confirming. Closes calls and shares.
  - `good-news` (2026-12-22, owner): the mirror for puts. A new event of a
    substantive type (guidance, deal, regulatory, legal, management, earnings,
    contract, product) with a surprise of +1 or more, high confidence, and the
    stock up 2%+ after SPY both by the plain count and by its own beta
    (`betaBefore`, 60 sessions), so a high-beta stock riding a market bounce
    does not count. Closes puts. A protective put (`event-protect`) or an
    earnings straddle leg is not a bet against the stock and is only flagged
    (`tradeIsHedge`, the same marks the net-the-book rule skips).
    `NEWS_POSITION_PUTS=0` turns this rule alone off: the event is flagged or
    tightened as before.

A close goes through the existing paths at the next decision run's mark: a Top
Pick as `thesis-broken` (`closeWhy: "news"`), an engine trade as `news-close`
(no cooldown, no learning, like an Owner Avoid). Closes are held for a run when
the news-event data check fails. `NEWS_POSITION_ACT=0` keeps the checks and the
log but closes nothing (a close-level row reads "would close").
`NEWS_POSITION_FLAGS=0` stops the checks and the log.

The good-news close is a news close, not an engine rule: like the others it
takes the `news-close` path, which the engines' learning, loser brake and
cooldown skip, so it is no new rules step. Each close names its rule
(`newsClose.rule`), and new Top Picks trades carry `newsPutVersion`
(`2026-12-22-news-put`) so the Track Record draws a dated divider. A closed put
never resizes another trade: a call opened at half size because the put was
held keeps that size, as when the put closes on its own stop, and the theme cap
counts longs only. An engine does not reopen the put from the same signal
(`signalKey`).

Shown to the Owner as an Owner brief finding (`desk:news-positions`) and a
"News on open trades" panel on Open picks (each row tagged flag / tighten / close), and to an Owner MCP client as `get_feature` `picks` dataset `news`. The bake log
prints counts only; held tickers never go into public logs or commits.

## 4. One story across sources

`mergeSameStories` merges copies of one story (`sameStory`: most words shared,
published within six hours) into one row before the per-stock read. The row from
the heaviest source stays the origin (`SOURCE_TIERS`: official and wire 1,
company release 0.9, edited publication 0.85, analysis 0.5, aggregator 0.4,
unknown 0.3), the longest body is kept and `alsoIn` lists the others. The Update
Checker's source health has an "Article text for the news read" row (the share
of article fetches that returned text, warns under 3% on 20+ tries).
`NEWS_STORY_MERGE=0` sends every copy as before.

## 5. Grade v2 (logged challenger)

`lib/grade-v2.mjs` logs a second grade beside today's for every scored name. It
changes no pick: Top Picks stays at six names on today's grade.

- **Fast score** (`g2f`): trend (`g2tr`: moving-average stack, streak, RSI,
  S/R break), reversal (`g2rv`: −21-day return / 15), flow (`g2fl`: unusual
  flow and volume), events (`g2ev`: the structured events of the last three
  days, weighted by confidence and how much is priced; since `g2-2` also
  high-impact quarters-long news 3 to 63 days old at half weight, from the
  log), options (`g2op`: OI skew).
- **Slow score** (`g2s`): quality (`g2q`), revisions (`g2r`), valuation
  (`g2v`), growth (`g2g`).
- **Two chances**: up over 10 sessions (`g2u`) and beating its sector and the
  market (`g2b`), from two small logistic models. They start at the bench prior
  (only trend and reversal have measured weights; every other part starts at 0)
  and are refitted every bake on the logged rows once 2,000 rows over 30 days
  exist, shrunk toward the prior (ridge, λ 200).

The keys ride the shared shadow block, so they reach the run archive,
`grades-daily.json` and each new trade's `entrySnapshot` with no new file, and
`lib/shadow-research.mjs` measures each one like any other shadow key. The
Evidence board row "Grade v2" (`gradeV2EvidenceTest`) and two Calibration lab
sources (`grade-v2-up`, `grade-v2-beat`) score it.

**Pass bar** (set before logging): the daily rank IC of `g2b` beats today's
grade by 0.03+ in both halves, both chances within 0.05 of what happened, and
the bench trial-adjusted bar. It was to be read at 40 graded days on 2027-01-15.
Since 2026-12-23, before any read was in, it follows the one pass rule
(docs/top-picks.md): judged once, on 126 graded days, with a t of 3 or more on
the daily gain (one day in ten). That is about mid-June 2027. From 40 days on
the same bar at t 2.5 reads "watch".

**Bench result (2026-11-29, Claude-side, not a pass):** on 611 names
2006-2026 the price half's 10-day IC was −0.011 for today's technicals and
+0.006 for the fitted fast price score (first half 0.001, second 0.010): a gain
of about 0.017, under 0.03 and not in both halves. Calibration was within 0.05.
On 202 months the slow score's IC was 0.0065 against 0.0032 (first half 0.017,
second −0.001). Earnings-surprise drift against a same-days basket of reporters
(not SPY) averaged 0.07% (t 0.71). Aggregates only:
`research/grade-v2/results/latest.json`. Events and flow have no history, so the
live log is the only test of them.

## 6. Better inputs, superseded facts and storylines (2026-12-22)

From the narrative and sentiment research of 2026-12-20: on December 10 and 11
all 14 stock news reads of NVDA said its CEO had resigned, three weeks after he
was reinstated, and 12 of the 14 called the tone neutral during the export
probe. The read was given the five newest public headlines (often lists about
other companies) and carried its own old facts forward. Three parts, five
Owner Settings switches, all on; every switch off is the earlier behavior byte
for byte.

### Better inputs for the read (`NEWS_READ_STORIES`, `lib/news-read-inputs.mjs`)

- **Stored stories.** The name's own Alpaca stories of the last 4 days
  (docs/alpaca.md; summary plus the start of the text, 700 characters) join
  the public headlines. Stories go only to the companies they are about
  (`newsSubjects`: a bank that only wrote the note is not a subject). A story
  both have is listed once: the public row gains the stored text.
- **Order.** Rows that name the company in the headline or the text come
  first; lists, recaps, opinion pieces and "may / could" headlines last. Then
  the newest first. Eight rows (`READ_SLOTS`) in place of five.
- **A new company story can cause a fresh read**; an analyst's note alone
  cannot, so the number of reads stays close to before.
- **Owner-only data stays Owner-only.** Alpaca's stories never reach a public
  page: `publicHeadlines` / `publicRow` give the page the public rows with
  their own text, `sources` names only public publishers, and a stored story
  is never a catalyst's date evidence. The paragraph written from them is
  Owner-only too (next part).
- The bake waits up to 20 seconds for this build's stories
  (`NEWS_STORIES_WAIT_MS`), then goes on with the stored days.

### Facts only Alpaca reports (`NEWS_STORIES_IN_TEXT`, `lib/news-public-text.mjs`)

On (the default), the paragraph and the fundamentals fields may state a fact that
only a stored story reports. That text is Owner-only: `lib/public-data-policy.mjs`
drops `news`, `catalysts` and every `judgment` from what a signed-out visitor is
sent (`news-public-text-smoke` pins it), and the text is what the Top Picks
grader and the market themes read. If it is ever shown to the public, turn the
switch off first; Alpaca's terms for that have not been checked. While it is off:

- **The read is told** to keep a fact only those sources report out of the
  paragraph and the fundamentals fields and to put it in `news.ownerNote` (60
  words). The tone and the events use every source. Corrections that rest on a
  stored story are marked "owner-only" in the message.
- **Code checks the finished text** sentence by sentence (`heldBackReason`):
  a figure, a name, a subject (leadership, a probe, a deal ...), a change of
  state or a set of words that a stored story has and no public source has moves
  the sentence to the note, with any sentence that leans on it ("That ...").
  Public sources are every public headline and article text of the name, the
  fundamentals snapshot, the filings, the call lines and the last read. When
  nothing is left the paragraph is one fixed line (`NOTHING_PUBLIC`).
- **It compares words, so it is not a proof.** On two sets of made-up sentences
  it was not written against, it caught 22 of 28 rewordings on first sight (25 with
  the rules added since) and held back none of 43 harmless sentences. The
  build log counts the notes and the sentences held back.
- **The note** rides the read's cache entry and is listed as `notes` in the
  Owner file `news-storylines.json`: under "Company storylines" on Open picks
  and as `kept_out_of_paragraph` in `get_storylines`. No grade, grader or Top
  Pick reads it, so off costs them those facts.

### Superseded facts (`NEWS_FACT_CHECK`, `lib/news-facts.mjs`)

- **Story memory** (`lib/news-story-memory.mjs`, Owner file
  `news-story-memory.json`): the last 60 days of stories on a subject that
  matters here (`lib/news-subjects.mjs`: leadership, probes, export rules,
  accounting, guidance, deals, lawsuits, ...), 40 a company at most, headline
  and 240 characters. Filled back 45 days, a few days a build, never on a Top
  Picks run.
- **The question.** Before each read, up to 9 standing facts (its last read,
  the last earnings call, big events in the log, earlier corrections) are
  listed beside the newer stories and filings on the same subject. Nothing
  newer on the subject = nothing is asked. The model answers in a new
  `superseded[]` field on the same call: which fact, what is true now, which
  item says so.
- **Code checks every answer** (`checkSuperseded`): the fact and the item must
  exist, share a subject, the item must be newer, and every figure and most of
  the words in the new version must be in the item. A refused answer changes
  nothing.
- **What a confirmed correction does**, for 120 days: the sentence that states
  the old fact leaves the read, an event that repeats it is dropped, the old
  row in `news-events.json` is marked `superseded` (kept in the file, still
  measured, no longer read by the engine gates, the grader's events, grade v2
  or the storylines) and the call lines say "no longer true". A newer story
  that says it happened again is new news and is never dropped.

New record trades carry `newsReadVersion` and the Track Record draws a dated
divider (`newsread` in `ACC_RULE_NOTES`), because the read's sentiment feeds
the news catalyst vote.

### Company storylines (`NEWS_STORYLINES`, `lib/news-storylines.mjs`)

One running story per company in the Owner file `news-storylines.json`.

- **Items**: event log rows (not superseded, off topic, opinion or low
  confidence) and stored stories of the last 45 days, joined by subject into
  threads. A thread opens on a real event, or on two days of stories on a
  serious subject.
- **Status** (rules): `escalating` = fresh bad news in the last 5 days on a
  matter already running, or three or more bad items coming faster than the 5
  days before; `settled` = the newest word says it ended (closed, dismissed,
  settled, completed, reinstated) or 21 quiet days; `developing` = the rest.
  The first news of a matter is never an escalation.
- **Why it has that status** (2026-12-26): `statusWhy` names the story the
  status rests on, and each item carries its own direction. The newest story
  can point the other way (a court win on a matter that has been getting
  worse), so the page tags it "Newest story is good news" and the MCP returns
  `status_why` and `latest_direction`. The rules above are unchanged, and so is
  the engines' gate.
- **Severity** (rules): 3 major (a filing or label that names a serious event,
  a high-impact surprise of 2, or high impact with three days of news), 2
  serious, 1 minor.
- **Sonnet read** (`NEWS_STORYLINES_AI`, call label `storyline-read`): only
  open stories of severity 2 or 3 with news in the last 4 days, held names
  first, one read a company a day and only on new items, at most 3 calls and
  $0.30 a day, never on a Top Picks build. It writes a short summary, the
  figures being argued over with who said them, the next dates, and may move
  the severity by one. A figure or date is kept only with an exact quote from
  the item that holds it; a summary with a figure not in the items is dropped.
  Bad news after the item it quotes puts the rules back in charge, and a read
  is worth 4 days.
- **Who reads it**: the Open picks section "Company storylines", the Owner MCP
  tool `get_storylines`, and the engines' storyline gate (docs/engines.md
  "Storyline pack"). No grade or Top Pick reads it.
- **Record**: each time a story starts to escalate or settles, a row is logged
  (once in 14 days a company and status) and measured over 1, 5, 10 and 20
  sessions after the market and the sector. The bar for a grade use, written
  before the first row: 30 or more escalations on bad news, below zero in both
  halves of the record over 10 sessions, t value -2 or lower, and the Owner's
  yes. Since 2026-12-23 the t value is -3 and the test is judged once, when the
  escalations span 126 trading days (the one pass rule, docs/top-picks.md); the
  verdict stays in the file's `verdicts`, and -2.5 before that day reads
  "watch".

## Cost

AI: the per-stock read returns about 600 more output tokens per fresh read and a
little more input (the 8-K and call block), plus one re-read of every name on
the first build after deploy (new cache signature). Everything else is $0.
ne2 adds four short fields per event and up to 14 call-brief lines (about 150
more output tokens and 400 more input tokens per fresh read, about $0.01 to
$0.03 a trading day on Haiku); its re-read falls on the same first build as
#948's. Impact, priced in, the review list, the presets and the event gate are
rules only. Event labels v2 (2026-12-03) is rules only: $0, no prompt change.
The second check (build B, 2026-12-03) is a new Sonnet call on would-be-high
events only: about $0.05 to $0.30 a trading day, capped at $0.60 and 40 events,
plus about $0.05 to $0.10 once per check version for the answer-key run.
Section 6 (2026-12-22): better inputs about $0.15 to $0.40 a trading day (longer
messages and 60 to 110 more fresh reads, Haiku), the superseded-facts check
about $0.03 to $0.07 (no new call), the Owner note about $0.02 (up to 150 more
output tokens a fresh read), the storyline read about $0.08 to $0.12 (Sonnet,
capped at 3 calls and $0.30 a day), and one re-read of every name on the first
build (about $0.20).

Press-release text (2026-12-22): no new call. Measured on the same 55 filings, a
text is about 650 input tokens on average (870 for a results release, 400 for
the rest). On Haiku ($0.10 a million) that is under $0.0002 a read: about $0.01 a
trading day, up to about $0.03 in the peak earnings week when nearly every read
has one. SEC downloads are free. The after-close timing, the read score and
the put close are rules only: $0.

## Tests

`node scripts/news-pipeline-smoke.mjs` (also in the Update Checker CI job; it runs `event-labels-smoke.mjs` and `news-read-smoke.mjs`), `node scripts/news-positions-browser.mjs` (the Open picks panel, Owner and public, 1440 light and 390 dark), plus
`data-checks-smoke`, `owner-settings-smoke`, `render-smoke`, `news-smoke`,
`picks-smoke`, `engines-smoke` and `shadow-research-smoke`. Section 6: `news-read-inputs-smoke` (runs the real read on the NVDA case with a stand-in model, switches on and off) and `news-storylines-smoke` (both run by `news-pipeline-smoke`), `news-public-text-smoke` (who is sent the text, and the check behind `NEWS_STORIES_IN_TEXT` off, also run by `news-pipeline-smoke`), `storylines-browser` (the Open picks section, Owner and public, 1440 light and 390 dark).
