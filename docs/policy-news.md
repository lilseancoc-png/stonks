# Policy and news data (Federal Register + GDELT)

Added 2026-11-19 (owner request: "implement all the free providers"). Code in
`lib/policy-news/`. Free, no key, no AI call. This is the data layer the
planned shock detector (engine roadmap wave 2) will read. Today it feeds only
the shadow log and the Owner MCP; **nothing reads it into a pick, a grade, a
gate, an engine or a record.**

## What is read, and when

Once per ET trading day, on the first bake after 09:00 ET that is not a Top
Picks run (normally the 10:00 ET bake), the same slot as the AI disruption
collector, so it never delays a pick. The reads start at the top of `main()`
and run while the option chains load; the result is awaited just before the
shadow signals.

| Source | Calls a day | What we keep |
|---|---|---|
| Federal Register documents API (`federalregister.gov/api/v1/documents.json`) | 1 to 3 (1,000 documents a page, last 3 days) | Rules, proposed rules and presidential documents from a mapped agency; any document whose title or abstract names a covered company or a mapped topic; every presidential document (market wide). 30 days kept, 1,500 at most. |
| Federal Register public inspection (`public-inspection-documents/current.json`) | 1 | Documents filed today for tomorrow's issue, tagged the same way, marked `pending`. The published copy replaces it the next day. |
| GDELT DOC 2.0 (`api.gdeltproject.org/api/v2/doc/doc`) | about 70 to 80 | Per covered stock (funds left out): articles in the last 24 hours, the six-day daily average before it, their ratio, and (only when the ratio is 2+ with 10+ articles, at most 12 a day) the average tone of each window. One row per ET day, 90 days kept. |

GDELT asks for at most about one request every five seconds; the reader waits
5.5 s between calls, stops the pass on a rate-limit answer, and has a 6-minute
budget. Stocks it did not reach stay due and are read on the next
non-Top-Picks bake the same day.

### Fixes of 2026-11-24 (reads and labels)

- **Ratio needs a real base.** GDELT returns hourly points only for hours it
  has data (missing hours are not zero-filled). The first reads (Nov 20)
  showed about a 20x "spike" on every stock read because GDELT held almost
  nothing for the six days before. The base is now the average over the days
  among the six that hold any point (`baseDays`), and a ratio needs four of
  six (`GDELT_MIN_BASE_DAYS`). GDELT's own monitored volume per hour (`norm`)
  is compared too: when the last 24 hours run more than 3x above or below the
  base (`normShift`), the read gives no ratio. Rows now carry `baseDays` and,
  when GDELT sent `norm`, `normShift`.
- **Network failures.** On Nov 23, 29 of 31 calls ended with Node's bare
  "fetch failed". The error now names the cause (`network: ECONNRESET`,
  `network: timeout`, ...), a failed call is retried once after 12 s, and
  three stocks in a row with no answer stop the pass as `unreachable`
  instead of spending the budget on timeouts (`health.network` counts them).
- **Honest health.** One stock read used to clear `stale`, and the read
  attempt time (`health.at`, now `health.ranAt`) counted as an observation,
  so source health said "ok" with 4 of 64 stocks read. `gdelt.coverage`
  (`{ checkedOn, fresh, withRatio, of, status }`, written every bake) counts
  covered stocks with a read from today or yesterday; source health shows
  `partial` under half ("Fresh reads for 4 of 64 names") and dates the block
  only by `lastOkDate`.
- The engines page's data check says how many stocks had a news read (the
  news gate and Downside's news points skip a stock with none).
- **Rate limits (2026-11-29).** GDELT often limits GitHub's shared runners.
  An HTTP 429 (or another error answer carrying GDELT's "limit requests"
  text) now waits 30 seconds once (`GDELT_RATE_WAIT_MS`); a second one in a
  row stops the pass as `rate limited`. A plain-text limit answer sent with a
  200 still stops the pass at once, as before. Stocks not reached stay due
  for the next non-Top-Picks bake. If reads stay low, Owner Settings `GDELT_NEWS`
  turns the source off.

### Dates ahead: hearings and rules (2026-12-22)

- **Congress hearings** (`lib/congress-hearings.mjs`, `hearings` in `policy-news.json`,
  Owner-only, switch `CONGRESS_HEARINGS`): read once a day in the same slot. The Senate's own
  committee schedule file needs no key. The House comes from the Library of Congress API,
  which needs a free key (`CONGRESS_API_KEY`, a GitHub secret passed to the build step); with
  it the Senate file is only the stand-in. At most 60 meeting details a day. Tagged from the
  title and the witnesses' organizations with the Federal Register topic words, exact company
  names, and the agency head (Commerce or BIS: chip export names; FDA and CMS: drug names).
- **Rule dates**: documents keep `effectiveOn` and `commentsClose`; a tagged one stays in
  the file past 30 days while a date is still ahead (`datesAhead`).

Both feed the event desk's company cards ([news-pipeline.md](news-pipeline.md)).

## Tagging rules (Federal Register)

`lib/policy-news/federal-register.mjs`:

- `AGENCY_RULES`: CMS (UnitedHealth, drug makers), FDA (drug makers), BIS
  (chip makers), USTR (importers), SEC (brokers), CFPB (card networks and
  big banks), Fed / OCC / FDIC (banks), FAA (Rocket Lab, SpaceX), FERC / DOE
  (power names). FTC, DOJ Antitrust and ITC add stocks by company name only.
  A notice from a mapped agency counts only when a topic or a name matched.
- `TOPIC_RULES`: chips and export controls, tariffs, drug pricing, GLP-1,
  vaccines, Medicare Advantage, bank capital, card fees, crypto, broker rules,
  commercial space, the power grid and data centers.
- `FR_NAMES`: legal-style, case-sensitive company names, so a farm notice
  about apples never tags Apple.

Each kept document carries `tickers` and `why` (`agency:<id>`, `topic:<id>`,
`name`).

## File

One Owner-only key, `policy-news.json` (`lib/premium-keys.mjs`,
`OPTIONAL_BAKE_KEYS`), read before the wipe and written after it:
`{ version, updatedAt, fr: { lastRunDate, lastOkDate, stale, docs, health },
gdelt: { date, done, lastOkDate, stale, days: { SYM: [{ d, vol24, base,
ratio, baseDays, normShift?, tone24?, toneBase? }] }, health, coverage } }`. A failed read keeps the prior
block marked `stale`. Source health rows `federal-register` and `gdelt-news`.
MCP: `get_feature quant` dataset `policy-news`.

## Shadow keys (version 9)

`lib/shadow-signals.mjs`: per name `frn` (tagged Register documents, last
three days or filed for tomorrow; 0 when read and nothing matched), `nvr`
(news volume ratio), `ntn` (tone change on a volume spike); market gauges
`frp` (presidential documents, three days) and `nvs` (stocks with a news
spike, when 10+ were read). Measured by `lib/shadow-research.mjs` on the
Evidence board like every other shadow key; nothing scores them.

## Held names on the Owner brief (2026-11-19)

`heldPolicyNews` lists the names with an open Top Picks or strategy-engine
trade that have a tagged Register document in the last three days (or on the
public inspection list) or a news spike (2x usual volume, 10+ articles),
two documents per name at most, from fresh reads only. The bake passes it to
the Owner Market Brief as `desk.policy`, which shows one finding, "News or a
federal rule on a name you hold" (priority 1 when a document is marked
significant or the spike is 4x or more). Context only: no Top Picks rule reads it.

## Strategy engines (since 2026-11-19)

The engines read the same fresh rows (`policyNewsShadow` rows, today's or
yesterday's read): the news gate on the signal engines and Downside
(`newsBlock` in `lib/engines/config.mjs`, switch `ENGINES_NEWS_GATE`),
Downside's souring-news points and the Reversion news tag. A stock with no
fresh read is never blocked or scored; the engines page's news data check
shows how many had one.

### Our own news counts when GDELT fails (2026-11-30)

From 2026-11-25 GDELT answered most requests from GitHub's shared runners
with HTTP 429, so it read 0 of 66 stocks and the engines' news gate saw
nothing. `lib/policy-news/own-news.mjs` keeps a stand-in from headlines every
bake already fetches (the Yahoo / Google News rows behind the News page, not
the official-context rows): each story once, by its normalized title and its
earliest publish time, for eight days, in `policy-news.json` under `own`
(`runs`: the bake times; `seen`: per stock `[key, time, direction]`). It reads
the same numbers as GDELT: stories in the last 24 hours, against the stories a
day in the six spans before that had a bake (a weekend or missed day is left
out, not read as quiet); a ratio from four such spans and a base of one story
a day; tone only on a spike (2x and 5+ stories), from the headlines' wording
(`headlineDirection`) times 2.5, so a one-point tone change is a 0.4 swing in
the net share of positive over negative headlines. The bake only fetches each
stock's newest headlines, so a busy stock's count is capped, the same cap every
day.

Used only by the engines (`policyNewsShadow(..., { fallback: true })`) and
only for a stock with no GDELT row from today or yesterday; such a row carries
`src: "own"`. The shadow log, the Owner brief's held names and the MCP's
spikes stay GDELT only. The news data check reads a stale GDELT with the
stand-in covering half the stocks as a warning, not a failure, so the guard
keeps the rows; before the stand-in has four spans it fails as before. The
counts start when this ships and give ratios from about the fifth trading day.
No AI, no new download.

### Alpaca's story counts, between GDELT and our own (2026-12-10)

Alpaca's free news feed (docs/alpaca.md) lists every story on the covered
stocks with the time it was published, not only the newest few, and reaches
back to 2026-04-29, so its six-day base exists from the first day.
`lib/policy-news/alpaca-news.mjs` keeps its counts in `policy-news.json`
under `alpaca` (`seen`: per stock `[story id, time, direction]`; `spans`: the
stretches the feed was read end to end; `gate`), eight days. It reads the
same numbers: stories in the last 24 hours against the stories a day in the
six days before, a ratio only when all seven days were read and the base is
at least one story a day, tone only on a spike (2x and 5+ stories), from the
headlines' wording as above. A stock the feed has no story for (the funds,
TEAM) has no ratio, never a quiet one. It is one source (fiscal.ai), so the
counts run lower than GDELT's (a median of about six stories a week a stock).

Order for the engines (`policyNewsShadow(..., { fallback: true })`): a GDELT
row from today or yesterday, else Alpaca's read (`src: "alpaca"`), else our
own counts (`src: "own"`). The Owner brief's held names use an Alpaca spike
when GDELT has none and say "Alpaca story count"; the shadow log and the
MCP's spikes stay GDELT only. The news data check and source health count
Alpaca as a stand-in once its counts are fresh (30 hours) and cover seven
days. Owner Settings `ALPACA_NEWS_GATE` off keeps the counts and stops the
engines reading them. No AI.

## Switches

Owner Settings, Data & desks, Data sources: `FEDERAL_REGISTER` and
`GDELT_NEWS` (on by default). Off = no request; the prior block is carried.

## Terms

The Federal Register is a US government work (public domain). GDELT is open
for any use with credit ("GDELT Project", gdeltproject.org); the MCP summary
carries the credit line.

## Test

`node scripts/policy-news-smoke.mjs` (offline; fake fetches). Neither host
was reachable from the build sandbox, so the first live 10:00 ET bake is the
first real read; check its log lines `Federal Register:` and `GDELT:`.
