# Nightly AI analyst (2026-12-22)

Owner · Desk → **Owner brief → Nightly analyst** (`?tab=nightly-analyst`). Once
per trading night one Claude Sonnet run reads the day's records, does its own
arithmetic with code, and leaves a short note: a headline, a summary, up to
five findings and up to five charts.

**Report only.** Nothing reads the note. It changes no pick, grade, gate,
engine, order or setting, and it is not passed to any other AI call.

## When it runs

A step at the end of the 19:00 ET transcript job in `daily.yml`, after that
job has published its transcripts and AI ledger. `analystDecision` skips it:

- before 17:00 ET (so the 09:00 ET transcript run never starts it),
- on a weekend or NYSE holiday (half days run),
- when tonight's note is already saved,
- when the switch is off, the cap is 0, there is no Anthropic key, or
  `AI_PROVIDER` is not `claude` (code execution is a Claude tool).

The step can never fail the job or hold back the transcripts. A failed night is
logged in the file and shown above the last good note. While the analyst is
off (last line of the list), each trading evening only stamps the file as off:
no AI call, the notes stay, the page says why, and the Update Checker does not
call it late.

## What it reads

`buildDayPack` in `lib/nightly-analyst.mjs` makes one compact JSON file from
stored records. There is no new download.

| Section | Source | Window |
|---|---|---|
| Strategy engine trades | `engines-record.json` | open, plus closes from the last 30 days |
| Top Picks record | `picks-accuracy.json` | open, plus closes from the last 30 days |
| Unified Signal forward record | `unified-signal-record.json` | 45 days |
| Webull paper trades and fills | `webull-paper-ledger.json` | 30 days |
| Data feeds and engine data checks | `source-health.json` | latest |
| AI spend | `ai-cost-history.json`, `ai-usage.json` | 30 days |
| Market close line | `heatmap.json` | latest |

`flatRecord` drops every field whose name contains order, account, client,
broker, token, secret or ends in key, and masks an order or account number
inside a sentence, so none is sent. Each engine trade carries `holds` (stock,
call option or put option), because `side` is only the direction: a bought
stock is stored as side "call" too.
The rows go up as a file for the code tool; the prompt only describes the
sections and field names. The uploaded file is deleted when the run ends, and
the run's log line says whether that worked. It also carries a one-hour expiry
(`fileTtlSec`), so a failed delete never leaves it there.

A file Claude's own code saves to its output folder would go to our Files
storage too, with no expiry. The prompt never asks for one, and the run
deletes any that a result lists (`madeFileIds`, two tries each) and counts
them in the log line. An answer cut off mid-stream can only clean up the files
it had already reported. The code container is separate: Anthropic can keep
its data, our rows included, for up to 30 days, and nothing here shortens that.

## The run

`runAnalyst` sends one Messages API request to Claude Sonnet 5.5 at medium
effort with the code execution tool. A paused turn resumes in the same
container, at most four requests a night. If Sonnet declines the request, the
API may answer with Sonnet 5 at the same price.

The answer is streamed (`readMessageStream`), because a run takes longer than
one plain request may stay open. Three minutes with no data, or 15 minutes in
all, ends the run; the workflow step stops at 18. A busy API (HTTP 429 or 5xx)
that answered nothing is asked once more after 30 seconds. An answer that breaks
part way is not retried, and the tokens that arrived are still booked.

`cleanNote` keeps only the known shape: known severities and areas, line or bar
charts, finite numbers, bounded text lengths. The page escapes all of it.

## Cost

About $0.15 to $0.50 a trading night at list prices ($2 per million tokens in,
$10 out); the real figure for each run is on the page. The limits:

1. `AI_ANALYST_MAX_USD` ($0.50 by default): no further request starts once the
   night's spend reaches it. The request already running can finish past it.
2. What is left of the Owners' budget for the US Eastern day (`nightlyCap`,
   $6 by default). After a $5.70 day the run may start requests until $0.30 is
   spent; with under $0.10 left it does not run and the page says why. The
   site's own caps count by UTC day, and in winter 19:00 ET is already the next
   UTC day, so without this check the evening could pass the day's budget.
3. The site's daily token, call and dollar caps. The analyst uses the bulk
   tier, so it stops before the narratives and Briefs do. In winter its cost
   counts toward the next UTC day's caps and the $5.50 upgrade guard, like the
   transcript run it follows.
4. `AI_NIGHTLY_ANALYST` off: no request at all.

Every request is booked in `ai-usage.json` as `nightly-analyst` ("Nightly AI
analyst" on Running costs).

## Files and code

- `nightly-analyst.json`: Owner-only, written only by this step (owner
  `analyst` in `lib/data-ownership.mjs`). It keeps 14 notes and 40 runs. No
  build pushes or deletes it. `verify-data-freshness.mjs --owner=analyst`
  checks it before the push.
- `lib/nightly-analyst.mjs`: pack, prompt, request loop, note checks, saved
  file.
- `scripts/nightly-analyst.mjs`: the step. `--dry-run` prints the pack's counts
  with no AI call; `--force` skips the time, trading-day and once-a-night
  checks only. Its log prints counts, states and dollars, never the note's
  words, because Actions logs are public.
- `scripts/render/nightly-analyst-client.mjs`: the page.
- Owner Settings → AI & cost → Nightly analyst: the switch and the cap.
- Test: `node scripts/nightly-analyst-smoke.mjs` (offline, Update Checker CI
  job).
