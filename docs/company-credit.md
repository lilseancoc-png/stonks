# Company credit: bond spreads and ratings (2026-12-01)

Each covered company's own credit read, from free public data: how far its
bonds trade over Treasuries, whether that spread is flat, widening or
tightening against the market, a distress read, and its agency ratings.
Code: `lib/company-credit.mjs`. Test: `node scripts/company-credit-smoke.mjs`.

## What it is and is not

- **Bond spread, not CDS.** Single-name credit default swap spreads are paid
  data (Markit, Bloomberg, ICE). Mingstreet shows the company's own bond
  spread over Treasuries instead, which usually moves with its CDS. Every
  block carries `cds: null` and `cdsNote`, and the page says so.
- **No bonds, said plainly.** A company with no bonds in the two index funds
  (no public debt, only convertible notes, or bonds too small for the
  indexes) gets `status: "no-bonds"` and a note. It is never guessed.
- **Ratings with their date.** A rating comes from the company's own SEC bond
  term sheets (FWP filings, "Expected Ratings"), or from a hand-verified
  rating action when that is newer. Each rating carries its agency, date,
  source link and an age label (`current` up to a year, `dated` up to two,
  `stale` after). Rating news in the stock's own headlines after that date is
  flagged (`ratingNews`), never turned into a new rating.
- **What counts as rating news** (`ratingNewsOf`, 2026-12-26). The headline
  must name the company and say an agency acted ("S&P lowers", "outlook to
  negative", "rating lowered to AA-"); a headline about the S&P 500 index is
  not one. The newest match is shown. It is kept for 180 days (`keptRatingNews`,
  `RATING_NEWS_RULES`), because headlines leave the feed within days, and goes
  as soon as a rating dated on or after it arrives. For 10 days after a
  hand-verified action, that agency's own headlines are skipped: they report
  the same action. The MCP's `get_stock` says `RATING_NEWS` when the newest
  news is an upgrade or a downgrade the shown rating does not have yet.

## Sources (all free, no key)

| Data | Source | How often |
| --- | --- | --- |
| Bond prices and yields | iShares USIG (investment grade, portfolio 239460) and HYG (high yield, 239565) daily holdings files | the latest file once per ET day; past dates backfilled six a bake on the 10:00, 13:30 and 16:10 bakes until 65 sessions are stored |
| Treasury par curve | US Treasury daily par yield curve (already read by the bake); when that feed has no row from the last week, FRED's constant-maturity series (DGS1MO to DGS30, the same Treasury par yields a business day later; `treasuryRowsFromFred` in `lib/rates-history.mjs`) | every bake |
| Ratings | SEC EDGAR full-text search for FWP term sheets, then the term sheet itself (`SEC_USER_AGENT`) | each issuer once a week, eight a bake (three on Top Picks runs) |
| Market buckets | ICE BofA OAS by rating (AAA, AA, A, BBB, BB, B, CCC) on FRED, in the shared long-history cache | with that cache |

The step has a time budget: 45 seconds on the 11:00 and 15:30 ET Top Picks
runs, 150 seconds on the others (`maxMs`); once spent, no more past dates or
ratings that bake. Each download also has its own limit (60 s for a holdings
file, 20 s for a search).

## The read

- **Spread.** Each bond's yield to worst (yield to maturity when the file has
  none) minus the Treasury par yield at the same maturity, interpolated. The
  company's spread is the median of its bonds maturing in 2 to 12 years (all
  its bonds when it has none there). A bond in both funds counts once.
- **Changes.** 5, 20 and 60 sessions, and 30 calendar days, from the stored
  history (`hist`, up to 400 points).
- **Against the market.** The same window's move in the company's rating
  bucket (its rating's letter grade, else where its spread sits) is taken
  out, giving `idio5Bp` / `idio20Bp`. A widening the whole bucket shares is
  not the company's distress.
- **Trend.** Widening or tightening when the 20-session move is at least
  10bp and 12% of where it started, else flat.
- **Implied rating.** The bucket the spread sits nearest (log scale). When
  the bonds trade 3+ notches under the rating, `implied.vs` is `below`.
- **Levels** (`CREDIT_RULES`):
  - `distress`: spread 1,000bp or more, or 100bp+ (and half the starting
    spread) wider than the market in 5 sessions, or 150bp+ (and three
    quarters) in 20.
  - `warn`: 500bp or more, or 40bp+ (and a quarter) wider than the market in
    5 sessions, or 60bp+ (and 35%) in 20, or bonds trading 4+ notches under
    the rating.
  - `watch`: widening, or 300bp or more.
  - `ok`: none of these.
- **Stale.** A read more than six days old is `status: "stale"` and the page
  says "last good read".
- **No curve, no read (audit 2026-12-04).** A holdings file whose date has no
  Treasury curve within five days is not stored and does not mark the day
  done (`fetchedDay`), so the next bake reads it again; the bake log counts
  these as "date(s) with no Treasury curve" (`stats.noCurve`). Treasury's feed
  answered 404 from 2026-12-01 13:30 ET, which kept every spread at its
  2026-11-30 read with no 5/20/60-session change until the FRED stand-in.

## Where it is used

| Place | What it does |
| --- | --- |
| Stock page, Grade tab, Fundamentals | Bond spread with a 60-point spark and its 5/20/60-session change, the credit read and why, what rating the bonds trade like, every agency's rating on its last bond sale, rating news, the CDS note, or "No index bonds" |
| Top Picks | `PICKS_CREDIT_VETO` (on): no new call on a `distress` name (gate `credit-distress`, `rosterMeta.creditBlocked`; puts untouched). Every AI grader call gets one line of credit facts (`creditGraderBlock`). No new AI call. |
| Strategy engines | Credit gate (rules step 15, `CREDIT_PACK`, Owner Settings `ENGINES_CREDIT_GATE`, on): signal engines and Downside open no new long on a `distress` name (shadow-tracked) and buy a `warn` long at half size; puts and core engines untouched; each new trade is stamped `credit`. |
| Valuation lab | The borrowing-spread input starts from the company's own spread (`row.bond`), else the old leverage rule of thumb. |
| Valuation umbrella | The financing factor reads the bond level and trend: distress +20 worse odds and +0.3 exposure, warning +12 / +0.15, watch or widening +6, tightening +5 to the lifted side. |
| Data checks | Feed `credit` (Company bond spreads): coverage, believable spreads, freshness; guard mode hands the engines no credit feed when it fails. |
| Owner brief | `desk:credit`: warning and distress names, held ones first. |
| MCP | `get_stock` returns `company_credit` (and a `CREDIT_DISTRESS` / `CREDIT_WARNING` warning); `value_stock` returns `company_bond`. The older equity-implied `credit_read` (Merton) is unchanged. |

## Files and switches

- Per stock: `credit` in each public `data/<SYM>.json` (facts only).
- `company-credit.json`: Owner-only state (history, latest spreads, SEC
  ratings, tried dates), an optional bake key read before the wipe.
- `COMPANY_CREDIT=0` (Owner Settings, Data sources): no downloads, nothing
  attached, the stored state kept.
- `PICKS_CREDIT_VETO=0` (Owner Settings, Top Picks): the Top Picks block off;
  the grader line stays.
- `ENGINES_CREDIT_GATE=0` (Owner Settings, Strategy engines): the engines'
  gate and half size off.
- Issuer names: `ISSUER_PATTERNS` maps each fund's issuer name to the stock
  (the holding company, or its usual bond issuer such as TSMC Arizona or
  Vistra Operations). A company that starts issuing bonds needs a row there.

No AI call anywhere in this feature.
