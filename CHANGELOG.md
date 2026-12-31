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

## [Unreleased]

## 2027-01-01

### Fixed

- **Sports scans no longer depend on GitHub's morning timer at the weekend** (Owner's data gathering review, build 69; $0, no AI call, no pick or grade rule): every morning trigger came more than five hours late on Dec 26 and 27, so on that Sunday no props scan ran between 5:42 AM and 1:37 PM ET and the 1 PM NFL games had no usable closing price. The props scans that start from 10 PM ET on Friday and Saturday, which arrive on time, now start the next day's game-day keeper. It sleeps through the night, and the first props scan runs at 9:37 AM ET (10:37 in summer), then hourly; a second start only waits as a spare, so nothing is scanned twice. Off with the keeper: repo variable `SPORTS_SUNDAY=off`. (#1182)

## Older changelogs

- [2026-12](docs/changelog/2026-12.md)
- [2026-11](docs/changelog/2026-11.md)
- [2026-10](docs/changelog/2026-10.md)
- [2026-09](docs/changelog/2026-09.md)
- [2026-08](docs/changelog/2026-08.md)
- [2026-07](docs/changelog/2026-07.md)
- [2026-06](docs/changelog/2026-06.md) — 458 entries
