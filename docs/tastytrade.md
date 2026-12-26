# tastytrade data (2026-12-10)

Owner ask: "lets start integrating all our new API into our site features and
data. Whatever new information or things we could use". This is the
tastytrade part. Schwab is waiting on its app approval, and the Alpaca news
and bars are another branch.

tastytrade's API gives us, for free with the Owners' account:

- **real-time option quotes** (bid, ask, greeks, theoretical price, open
  interest), which replace Yahoo's delayed quotes where an order is priced, and
- **market metrics** per stock: IV with its rank and percentile over the past
  year, realized vol (30, 60 and 90 days), IV by expiry, beta, correlation to
  SPY, borrow rate, liquidity, and the next report's date and time of day.

All of it is Owner and engine data. **Public pages stay on Yahoo.** Every
reader falls back to what it used before when the login or a call fails.
**No AI call is added anywhere; the only AI cost is one more line in the Top
Picks grader prompt (below).**

## One client: `lib/tastytrade.mjs`

- **Login.** One GitHub secret, `TASTYTRADE_API_KEY`, holds three
  `name=value` lines: `TASTYTRADE_CLIENT_ID`, `TASTYTRADE_CLIENT_SECRET` and
  `TASTYTRADE_REFRESH_TOKEN` (`parseTastyCredentials` also takes three
  separate variables, JSON, or bare values told apart by shape). The refresh
  token is exchanged at `POST /oauth/token` for a 15-minute access token. The
  token is kept in memory keyed by a hash of the login, so it is never
  written anywhere. A 401 exchanges once more and retries once. A failed
  exchange makes the client dead for the run, and every error it returns is
  scrubbed of the login values. On GitHub Actions the three values are masked
  (`::add-mask::`) before any request.
- **User-Agent.** tastytrade refuses requests without a `product/version`
  User-Agent; we send `mingstreet/1.0`.
- **Budget.** Every client has a call budget (`maxCalls`); the bake's metrics
  read is one token call plus one call per 50 names (two for our 83 names).
- **Never logged:** keys, tokens, the account number or any
  `/customers/me/accounts` reply. The client does not call account endpoints.
- **Kill switch:** Owner Settings `TASTYTRADE` (Data & desks, Data sources).
  Off: no read, and the file is written as `{ off: true, rows: {} }`, so every
  reader below uses its old source.

## Vol metrics and report times (the bake)

`refreshTastyMetrics` runs in every bake (`main()` in `scripts/build.mjs`,
right after the company credit read). It writes the Owner-only
`tastytrade-metrics.json` (`lib/premium-keys.mjs`, an `OPTIONAL_BAKE_KEYS`
key read before the wipe):

- `rows[SYM]`: `iv`, `ivr` / `ivp` (rank and percentile, 0 to 100), `hv30` /
  `hv60` / `hv90` (decimals, like IV), `ivHv` (IV minus 30-day realized),
  `term` (IV by expiry; standard, PM-settled expiries only, the nearest 8),
  `beta`, `corrSpy`, `borrow`, `lendability`, `liq`, `earn` (`date`,
  `session` AM / PM / TBD from tastytrade's BMO / AMC), dividend fields,
  `asOf`, and `stale: true` on a row carried from an earlier build (at most 5
  days, `TASTY_CARRY_DAYS`).
- `coverage` (fresh, carried, of, status), `error` (scrubbed) when the read
  failed, and `checks`: names whose own IV history is thin (under 60 days)
  with both percentiles side by side, report dates filled from tastytrade,
  report times filled, and dates that disagree with our main source by more
  than a day.

The build log prints counts only (fresh, carried, calls).

Shown on the **Options vol board** card on the Owner Quant labs page
(`scripts/render/broker-vol-client.mjs`), the data health row "Vol metrics
and report times (Owner)" (`lib/source-health.mjs`, partial under half the
names fresh, carried when most rows are carried), the MCP's Owner tool
`get_vol_metrics` (`lib/mcp/broker-tools.mjs`, rows in percent, sort by IV
rank, IV percentile, IV over realized or IV; `checks`) and the MCP
`get_feature` dataset `quant.broker-vol`, and the Owner export list for
Quant labs.

## Who reads it

| Reader | What it takes | Switch (Owner Settings) |
|---|---|---|
| Webull paper mirror | real-time option quotes for every option order it prices (entries, the mid re-price, exits); Yahoo when tastytrade has no usable quote | `WEBULL_TASTY_QUOTES` (Live site) |
| MCP `evaluate_position` | the same live quote for the held contract | `MCP_TASTY_QUOTES` (Live site) |
| Strategy engines | tastytrade's past-year IV percentile for names with under 60 days of our own IV history (the options-or-shares choice); report dates as a backup when our sources have none | `ENGINES_TASTY_IV`, `TASTYTRADE_EARNINGS` |
| Top Picks | report dates as a backup and missing report times (AM / PM), on a copy of the chains; this can hold a pick back near a report or change its structure, as the Webull backup does. Since 2026-12-26 an earlier day here than ours also counts, for Top Picks and the engines (docs/engines.md "Report dates that disagree") | `TASTYTRADE_EARNINGS`, `REPORT_DATE_CHECK` |
| Top Picks AI grader | one line of facts per graded name (below) | `PICKS_GRADER_BROKER` (Engine hooks) |

Not changed: the grade, the IV cost pillar, every engine score, the Track
Record and any public page.

### Live option quotes

`makeTastyContractFetcher` has the same signature and row shape as
`fetchContract` in `lib/yahoo.mjs`, plus `source: "tastytrade"`,
`quoteAsOf` and the greeks. Requests made in the same tick go out as one
`/market-data/by-type` call (up to 100 contracts). It falls back to Yahoo
for a contract tastytrade does not return, a halted or crossed or empty
book, a quote older than 30 minutes, no login, or a failed call; after two
failed calls in a row the run stops asking tastytrade. The mirror's order
log names the source (`tastytrade option quote`, `Yahoo option quote`, or
`tastytrade and Yahoo synthetic net quote` for a spread priced from both)
and counts the reads and fallbacks in its data summary (counts only).

**The live quotes need `TASTYTRADE_API_KEY` in the Vercel project env too**
(the mirror and the MCP run on Vercel). Until it is there the mirror and the
MCP stay on Yahoo; nothing else is needed.

### The engines' IV read

`tastyIvFeed` gives a name tastytrade's percentile only when our own history
(`data/iv-history/<SYM>.json`) has fewer than 60 sessions, as for DIS, BA and
HYG (added 2026-12-01) and ZS and CSCO (2026-12-03). The band comes from the
one IV rule (`lib/iv-richness.mjs`) with tastytrade's percentile and IV and
our own 30-day realized vol (tastytrade's when ours is missing). The view is
marked `src: "tastytrade"`. Once a name has 60 sessions of its own history,
our own read is used again.

### The grader line

`OPTIONS VOL (tastytrade, today; context, weigh it): IV 27.6% (rank 51,
percentile 43 of the past year); 30-day realized 19.0% (IV +8.5 pts over
it); IV by expiry 12-12 31.0%, 12-19 25.1%; beta 1.12; next report
2027-01-29 after the close`

It is added after the company credit line, only for a fresh row (a carried
row gets no line). Context only: no points, no gate. New record trades carry
the grader context stamp `2026-12-10-full:...,broker` and the Track Record
draws a dated divider. **Cost:** about 40 to 60 input tokens per graded name;
at most 6 names a run, two runs a day, so under $0.01 a day. No new AI call.

## Tests

`node scripts/tastytrade-smoke.mjs` (offline, a fake tastytrade server; run in
the Update Checker CI job): login parsing, token reuse and the 401 retry, a
dead client leaking nothing, the metrics file and its carry, the IV feed, the
earnings copy, the grader line, live-quote batching and every fallback, the
mirror's source labels, the MCP tool, and the wiring (Owner-only key, data
health states, switches, the grader stamp). The engine view is covered in
`scripts/engines-smoke.mjs`.
