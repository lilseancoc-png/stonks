# Changelog

All notable changes to **stonks** are recorded here, grouped under the date the
change landed (newest first). This root file carries only the **current month**;
each completed month is archived under [`docs/changelog/`](docs/changelog/) and
linked from the index below, so this file stays small.

Categories: **Added** (new features), **Changed** (changes to existing behavior),
**Fixed** (bug fixes), **Removed** (dropped features), **Perf** (performance),
**Docs** (documentation/CLAUDE.md).

<!-- CONVENTION (also in CLAUDE.md):
     - Add each new entry under a "## YYYY-MM-DD" heading for the day the change
       lands (create the heading + "### Category" subhead if missing — newest
       date first, categories in the order Added / Changed / Fixed / Removed /
       Perf / Docs). One bullet per change, present tense, plain language,
     reference the PR (#NNN) when there is one.
     - MONTHLY ROLLOVER: on the first entry of a new month, move ALL of the
     previous month's "## YYYY-MM-DD" sections into docs/changelog/YYYY-MM.md
     (same format, plus the archive preamble) and add that month to the
     "Older changelogs" index below. -->

## 2026-12-01

### Added

- Add **Why it trades here** to the Owner Valuation lab and MCP `value_stock` (`why_priced_here`, `data_holes`; `lib/price-explain.mjs`): each stock's move over a week, a month, three months, since the last report and a year split into the market (beta x S&P 500), its peer group (beyond the peers' own market beta) and what neither explains, plus the factors under four lenses (fundamental; options, flows and positioning; technical; news and sentiment), each marked as holding the price up, down or context with the numbers behind it, its source and what we could not see. It joins data the build already had but never used for the valuation: the AI news read, the earnings-call brief, the last report's reaction, social and Reddit attention, linked prediction markets, rating changes, option skew and term, open-interest walls, the open-interest gamma proxy, news volume against the stock's own normal, signed flow, short interest and short volume, 13F fund moves, insider trades and the chart. A site-wide table counts which inputs each name lacked and lists 15 kinds of data the site does not collect, with free sources. No AI call, no new download; display only. Switch `VALUATION_EXPLAIN=0`.

### Fixed

- Value multi-class stocks on market value / price when Yahoo's share count covers one class (it could be about half the real count).
- Let the DCF see an investment phase: when capital spending jumped (4+ points of revenue and 25%+ over a year earlier), the free-cash-flow margin climbs half way back toward the pre-surge level (at most 10 points; power, data center, energy and telecom names skipped) instead of staying at the trough.
- Value profitable companies on the peers' forward P/E only; sales multiples are shown for reference, because a few fast growers in a mixed group could lift the median price/sales far above what profitable names earn.
- Take the middle of this year's EPS growth, next year's and revenue growth when the two analyst years sit 15+ points apart (a one-off gain or charge in one year).

## Older changelogs

- [2026-11](docs/changelog/2026-11.md)
- [2026-10](docs/changelog/2026-10.md)
- [2026-09](docs/changelog/2026-09.md)
- [2026-08](docs/changelog/2026-08.md)
- [2026-07](docs/changelog/2026-07.md)
- [2026-06](docs/changelog/2026-06.md) — 458 entries
