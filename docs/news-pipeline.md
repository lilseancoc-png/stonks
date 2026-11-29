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
| News against open trades | `lib/news-positions.mjs` | `NEWS_POSITION_FLAGS`, `NEWS_POSITION_ACT` | Owner `news-positions.json` |
| One story across sources | `lib/news-feed.mjs` (`mergeSameStories`) | `NEWS_STORY_MERGE` (Data & desks) | none |
| Grade v2 challenger | `lib/grade-v2.mjs` | `GRADE_V2` (Research) | shadow keys in the existing files |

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

## 2. News event log (Owner-only)

`news-events.json` is read before the wipe and written after the grade index.
Each event gets one row with its type, surprise, confidence, source tier and the
stock's 1, 5, 10 and 20-session moves after the market (beta × SPY) and the
sector are taken out (`residualMovesOn` in `lib/grade-research.mjs`, the grade
research's own code, so there is one outcome tracker). Two items of one type on
one name inside three sessions count once. 400 days, 6,000 rows at most.

`measureNewsEvents` reads each type against a bar written before the first row:
30+ counted events, the 10-session residual (signed by the surprise) the same
sign in both halves, and a Benjamini-Hochberg q of 0.10 or less across the types
with 30+. The Owner Lab Evidence board shows it as "News events"
(`newsEventsEvidenceTest`, start 2026-11-30). **Nothing feeds the grade until a
type passes and the Owner says yes.**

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

A close goes through the existing paths at the next decision run's mark: a Top
Pick as `thesis-broken` (`closeWhy: "news"`), an engine trade as `news-close`
(no cooldown, no learning, like an Owner Avoid). Closes are held for a run when
the news-event data check fails. `NEWS_POSITION_ACT=0` keeps the checks and the
log but closes nothing (a close-level row reads "would close").
`NEWS_POSITION_FLAGS=0` stops the checks and the log.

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
  days, weighted by confidence and how much is priced), options (`g2op`: OI
  skew).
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
grade by 0.03+ in both halves over 40+ graded days, both chances within 0.05 of
what happened, and the bench trial-adjusted bar. Review 2027-01-15.

**Bench result (2026-11-29, Claude-side, not a pass):** on 611 names
2006-2026 the price half's 10-day IC was −0.011 for today's technicals and
+0.006 for the fitted fast price score (first half 0.001, second 0.010): a gain
of about 0.017, under 0.03 and not in both halves. Calibration was within 0.05.
On 202 months the slow score's IC was 0.0065 against 0.0032 (first half 0.017,
second −0.001). Earnings-surprise drift against a same-days basket of reporters
(not SPY) averaged 0.07% (t 0.71). Aggregates only:
`research/grade-v2/results/latest.json`. Events and flow have no history, so the
live log is the only test of them.

## Cost

AI: the per-stock read returns about 600 more output tokens per fresh read and a
little more input (the 8-K and call block), plus one re-read of every name on
the first build after deploy (new cache signature). Everything else is $0.

## Tests

`node scripts/news-pipeline-smoke.mjs` (also in the Update Checker CI job), `node scripts/news-positions-browser.mjs` (the Open picks panel, Owner and public, 1440 light and 390 dark), plus
`data-checks-smoke`, `owner-settings-smoke`, `render-smoke`, `news-smoke`,
`picks-smoke`, `engines-smoke` and `shadow-research-smoke`.
