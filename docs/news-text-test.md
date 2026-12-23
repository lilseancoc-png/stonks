# Fuller news text: a one-time test

Build 20 of the 2026-12-22 build list, approved by the Owner on 2026-12-22
("Yes to all three" on the AI money card: about $0.05-0.15 a day for the live
part and $2-9 once to test it on stored stories).

The live part is already in: since #1110 the per-stock news read gets the text
of the stored Alpaca stories (`lib/news-read-inputs.mjs`, `NEWS_READ_STORIES`).
On 2026-12-23 89% (10:00 ET) and 99% (11:00 ET) of the items it read had text,
against 2-5 of 20-100 before. So this build adds no daily cost. What it adds is
the test of whether the text helps: the same saved stories read twice, once
with the headlines only and once with the text, scored with the news read
score's own rule (`lib/news-read-score.mjs`, #1133).

**Report only.** Nothing reads its result into a pick, a grade, an engine, the
Track Record or another AI call. It needs no Track Record divider.

## What is read

- The Alpaca stories saved for 2026-07-01 to 2026-12-18 (US Eastern dates).
  The model knows the world up to June 2026, so July on is fair.
- Grouped into **slates**: one stock and one reaction. A story's reaction
  starts at the close it could not have moved (`baseDateOf`, the score's own
  rule). Only stories out before that reaction's first session opened (09:30
  ET) are kept, so every read is made before the market reacted ("blind").
- At most 8 stories a slate, picked by the live read's own ranking
  (`pickReadRows`), newest first, in the live read's line format. A slate
  with no story text is skipped (both reads would see the same thing).
- Covered stocks only, no funds. At most 5,000 slates, in a fixed order (a
  hash of the slate's id), so a night that stops early leaves an even spread.

Both reads get the same stories in the same order. The only difference is the
`SUMMARY` line under each title. No price move is printed in either. Both use
the live read's model (Haiku through `insightModel`, fixed when the test
starts) and its thinking setting (`AI_NEWS_DEEPER`), the live read's event
rules word for word (`NEWS_EVENTS_PROMPT`) and its cleaner (`cleanNewsEvents`,
which keeps a headline-only event at medium confidence at most). Six slates go
in one request, each under its own id. The test asks only for events, not the
live read's sentiment or fundamentals fields, so it is cheaper than the live
read; both arms get the same question.

## The pass mark

Written down on 2026-12-23, before the first read:

- **Outcome:** the score's. The stock's move over the first two sessions after
  the market (its own 60-session beta to SPY) and its sector are taken out;
  one call per stock and reaction (the strongest event); right when the move
  went the way the call said.
- **A pair** is a slate where both reads made a call the score can grade.
- **At least 300 pairs** before any verdict. Under that: "too few".
- **"Text helps"** only when all three hold:
  1. the text read is right at least **3 points** more often than the headline
     read on the pairs;
  2. the **95% range** of that gap (paired bootstrap, 2,000 draws, fixed seed
     20261223) is wholly **above zero**;
  3. on the pairs where no story title or text reports a price move, the gap
     is still **zero or more** (the text must not win only by telling the read
     how the stock already moved).
- **"Text hurts"**: 3+ points worse and the range wholly below zero.
- **Anything else is "not shown".** A small gap either way is not a yes or a
  no.

The stop rule never reads a figure: the test stops on money, on the end date
or when every slate is read, never on how the result looks. No figure is
printed before it ends.

Also reported (not part of the pass mark): how often each read made a call the
score could grade, how often the two reads called the same direction, and
each read's own score against chance (`agreement`).

## Money and timing

A step at the end of the 19:00 ET transcripts job in `daily.yml`, after the
site's own reads (call summaries, the nightly analyst). The script holds every
limit (`TEXT_TEST` in `lib/news-text-test.mjs`):

| Limit | Value |
| --- | --- |
| A night | at most $0.60 and 150 calls, 10 minutes |
| In all | $9 (hard stop) |
| A busy day | no reads once the day's AI spend is $4.50 |
| The guard | never past the $5.50 daily guard (the grader check counts too) |
| Tier | bulk (`acquireAiSlot`): the first caller to stop when the day runs hot |
| Ends | by 2027-01-12, with what it has |

What it has spent is the larger of its own record and what the AI cost ledger
booked under call type `news-text-test`. The day's spend is the larger of the
UTC day's and the US Eastern day's. Claude only, with no backup model: another
model's answer would be another test.

Estimate: about $0.003-0.006 a request pair of six slates, so $0.25-0.45 a
night and $2-5 for 5,000 slates; about 11 nights (450 slates a night).

Time: under Claude the site's own pacer lets 30 calls start a minute (the
`CLAUDE_RPM` repo variable, when set), so a full night of 150 calls takes 5-6
minutes. The step stops reading at 10
minutes and is cut at 14; it saves what it read and paid every 10 request
pairs, so a cut night keeps its reads.

## Files and switches

- State: `_stonks/news-text-test/v1/state.json`, a raw private record (never
  synced, never served by `/data`, never read by the MCP), written only by the
  script. It holds the reads (each event: surprise, new or not, type,
  confidence, time, source title), the nights' counts and, at the end, the
  result. A record that is there but will not read stops the test: nothing is
  spent or overwritten.
- Owner Settings → AI & cost → **Fuller news text test** (`NEWS_TEXT_TEST`,
  on). Off = no reads; what was read stays.
- The log prints counts, dollars and shares only, never a ticker, and the
  figures only on the night it ends.
- A hand run: `node --import ./scripts/owner-settings-env.mjs
  scripts/news-text-test.mjs --dry-run --any-hour` (needs the store keys and a
  hydrated `data/`).

## When it ends

The result goes to the planning thread. Any choice about the live read (keep
the stored text, or not) is the Owner's.

Test: `node scripts/news-text-test-smoke.mjs` (run by `news-pipeline-smoke`).
