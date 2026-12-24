# Alpaca data (2026-12-10)

Owner ask: "lets start integrating all our new API into our site features and
data. Whatever new information or things we could use". Alpaca's **free**
market data plan (Trading API + Market Data API; not the Broker API) feeds
Owner-only research. No paid plan (owner rule: Algo Trader Plus is ruled
out), GET requests only, **no AI call**. Public pages keep their current
sources.

## The key

One GitHub Actions secret, `ALPACA_API_KEY`, holds the key ID and the secret
as `name=value` lines (the key ID is the 26-character `PK…` value, the secret
44 characters). `splitAlpacaSecret` in `lib/alpaca/client.mjs` also takes
JSON or two bare values, and `ALPACA_KEY_ID` + `ALPACA_SECRET_KEY` (or
`APCA_API_KEY_ID` + `APCA_API_SECRET_KEY`) win over the combined secret.
`daily.yml` passes it to the "Build site" step only. Nothing logs, stores or
returns a key: the client replaces both values with `[hidden]` in any error,
and the bake log prints counts and dates only.

The client (`createAlpacaClient`) talks to `data.alpaca.markets` and, for the
option contract list only, `paper-api.alpaca.markets/v2/options/contracts`;
any other host or trading path is refused. Requests are paced 330 ms apart
(the free plan allows 200 a minute), a 429 or 5xx waits and retries once, and
a bake may spend at most 600 requests.

## What the bake reads

Started beside the option chain fetch, awaited after the policy-news reads;
60 seconds at most on a Top Picks run, 150 on other bakes. Each part has an
Owner Settings switch (Data & desks → Data sources; the gate under Strategy
engines); `ALPACA` is the master. No key or `ALPACA=0` = no request, the
prior files are kept.

| Part | Switch | When | What is kept |
|---|---|---|---|
| News | `ALPACA_NEWS` | every bake | Every story on the 83 covered stocks (headline, summary, full text up to 4,000 characters, source, link, symbols) since the last read (15-minute overlap), one Owner file per ET day. Alphabet's stories are tagged GOOG and stored under GOOGL. |
| News backfill | `ALPACA_NEWS` | every bake | Whole earlier days back to 2026-04-29 (the archive's first story): 14 days a bake, 4 on a Top Picks run, so about three trading days to finish. A day that cannot be merged safely (its file did not come back) is re-read whole (`redo`). |
| Story counts | `ALPACA_NEWS_GATE` | every bake | Per-stock counts in `policy-news.json` `alpaca` for the engines' news gate (docs/policy-news.md "Alpaca's story counts"). Off keeps the counts and stops the engines reading them. |
| Stock news read | `NEWS_READ_STORIES`, `NEWS_FACT_CHECK` | every bake | Since 2026-12-22 the per-stock AI read also gets a company's own stored stories of the last 4 days, and a 60-day memory of the stories on subjects that matter (`news-story-memory.json`, Owner-only) checks its old facts and feeds the company storylines (docs/news-pipeline.md section 6). No extra Alpaca request; no title, link or text reaches a public page. The paragraph the read writes may state what they report, and it is Owner-only: a signed-out visitor is sent neither it nor the tone nor the grade (`lib/public-data-policy.mjs`). `NEWS_STORIES_IN_TEXT` off would keep such facts in a separate Owner note (`lib/news-public-text.mjs`). |
| Movers | `ALPACA_MOVERS` | every bake | The whole market's 50 most active stocks (covered ones marked) and the top gainers and losers, 60 days of history. |
| Corporate actions | `ALPACA_CORP_ACTIONS` | once an ET day | Splits, reverse splits, spin-offs, mergers, name changes and dividends on the covered stocks, 30 days back and 90 ahead. |

**Option trades** are read by the hourly unusual-flow scan, not the bake
(`lib/flow-tape.mjs`, 2027-01, docs/top-picks.md "Read from every trade"): every
trade of each flagged contract, for its side. `ALPACA` stops them; about 15
requests a scan, at most 45 seconds during the day and 4 minutes before the
open or after the close. `flow-tape.json` (Owner, written by the scan) keeps our own result (three
numbers a flag), never the trades.

Requests: up to about 80 a bake while the backfill runs (about five news
pages a backfilled day), about 4 after (a news page or two, two screeners,
and the corporate actions read once a day).

## Files

- `alpaca.json` (Owner, bake-owned, optional bake key, read before the wipe):
  the news cursor and backfill progress (`oldest`, `done`, `redo`), the newest
  80 headlines without text, the movers and their history, the corporate
  actions, and each part's health. A failed part keeps its prior block marked
  `stale`.
- `alpaca-news-<YYYY-MM-DD>.json` (Owner, bake-owned, one per ET day):
  `{ source: "alpaca", date, complete, count, bySymbol, articles }`. The bake
  reopens the last 4 ET days (`ALPACA_NEWS_HYDRATE_DAYS`, `lib/data-hydration.mjs`)
  and writes only the days it touched; older days stay in the store (dated
  keys are never delete-staled). `scripts/verify-data-freshness.mjs` checks
  each written day's shape. The whole `alpaca-news-` namespace is Owner-only
  (`lib/premium-keys.mjs`). The data archive leaves these write-once-a-day
  files to the Mac copy (`WRITE_ONCE` in `lib/data-archive-site.mjs`).
- Size: about 100 to 250 KB a day file (110 to 250 stories, text averages
  about 480 characters), so the backfill adds about 30 to 50 MB to R2 once and
  about 0.2 MB a trading day after.

## Where it shows

- **Engines' news gate**: GDELT first, then Alpaca's story counts, then our
  own headline counts (`policyNewsShadow` fallback order; rows carry
  `src: "alpaca"`). Reversion's news tag, Downside's news points and the
  gate read whatever row the stock has. Changes no Top Pick.
- **Data checks and source health**: the news check and the GDELT source row
  count Alpaca as the stand-in once its counts are fresh and cover seven days
  (on the GDELT row both for a low read and for a build where GDELT answered
  for no stock, ahead of our own counts); four source rows (`alpaca-news`, `alpaca-movers`, `alpaca-corp-actions`,
  `alpaca-option-trades`).
- **Owner Market Brief**: a held name's news spike says "Alpaca story count";
  findings for splits, mergers or spin-offs on held names (priority 1),
  corporate actions on covered names (2), dividends going ex on held names
  within 14 days (3), and busy stocks outside our coverage (3). Context only.
- **Valuation lab "Why it trades here"**: the news-volume factor names
  Alpaca's counts when they are the source.
- **MCP** (Owner): `get_news_archive`, `get_market_movers`,
  `get_corporate_actions` (`lib/mcp/alpaca-tools.mjs`, docs/mcp.md).

## Not used, and why

- Live SIP quotes and trades: paid only (refused with 403 on the free plan).
- IEX live quotes: one exchange's book, thinner than Yahoo / Webull; the
  tastytrade thread brings real-time quotes, IV rank and earnings.
- The option chain snapshot: the free feed is "indicative" (delayed); Yahoo
  stays the chain source.
- News before 2026-04-29: the archive has none (checked 2026-12-10).

## History for the bench (Mac only)

`scripts/alpaca-history.mjs` (pure parts in `lib/alpaca/history.mjs`) runs on
the Mac, never in a workflow. The key comes from the environment or
`~/.mingstreet/alpaca.env` (the same `name=value` text as the secret). The
output folder must be outside the git checkout (the data is for personal
use; only aggregates may be committed), e.g. the external drive.

```bash
# One-minute bars, full market (SIP), regular session, raw prices, 2016 on:
node scripts/alpaca-history.mjs stocks --out /Volumes/Drive/alpaca
#   --symbols AAPL,MSFT  --from 2020-01  --to 2026-11  --session all  --max-calls 5000
# Daily bars of every contract a Top Picks or engine record trade held:
node scripts/alpaca-history.mjs options --out /Volumes/Drive/alpaca --records ~/Mingstreet-archive/site/current
node scripts/alpaca-history.mjs status --out /Volumes/Drive/alpaca
```

- Stocks: `stocks-1min/<SYM>/<YYYY-MM>.jsonl.gz`, rows `{ t, o, h, l, c, v,
  n, vw }`, raw prices (adjust with the corporate actions; a stored month
  never changes). A finished month is never read again; the current month is
  re-read each run (the free plan holds back the last 15 minutes). Full run:
  83 stocks x about 131 months, about 22,000 requests, roughly two hours at
  the free pace; Ctrl-C stops cleanly and the next run resumes.
- Options: `options-daily/<UNDERLYING>/<YEAR>.jsonl.gz` in the shared
  option-history row shape (`lib/option-history/index.mjs`, `source:
  "alpaca"`; open, high, low, close, volume, trades; no bid, ask or greeks,
  so the real-price reprice script does not read them). History starts
  February 2024. A contract read through its expiry is finished.

## Tests

`node scripts/alpaca-smoke.mjs` (offline: a fake Alpaca, made-up keys):
secret splitting, the client's host lock, retry, budget and scrubbing, the
news archive and backfill (missed downloads, gaps, failures, switches), the
story counts and the fallback order, movers, corporate actions, the Owner
brief findings, publication rules, the three MCP tools, the Mac collector end
to end, and that nothing stored or printed carries the key.
