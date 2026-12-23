# Data archive

Added 2026-12-04 (data storage and analysis audit, owner: "store any and all
useful data ... easy to go over, efficient, UI looks good, data is presented
well, and there are no errors in the numbers").

The site already collected more than it kept: unusual-options flags lived 7
days, grades were kept as one row a day, each stock's news read only as its
newest copy, option chains only as today's, and several Owner records existed
as one copy. The archive keeps all of it, in three places:

| Where | What | How long |
|---|---|---|
| Private R2 store, `_stonks/archive/v1/` | One gzipped JSON object per kind per ET trading day | Until the Mac copy has a day and it is a week old (see "Clearing the store"); month-end backups always |
| The Owner's Mac, `~/Mingstreet-archive/` | Every private record, byte for byte, plus CSVs and an index page | 90 days of dated files, then only once a drive has them |
| External drive, `<drive>/Mingstreet-archive/` | Every file the Mac ever copied, checked | For good (nothing is ever deleted there) |

No AI call anywhere. Storage: see "Storage" below.

**Since 2026-12-05** (owner: "make sure the site saves every form of data,
graphs, options, engine picks, anything and everything"; "after my mac
downloads the data we can remove that site data next week"; "no information
is missing"; "we don't want to overload Mingstreet storages"), three more
kinds keep every page's data, every stock's data and each build's decisions,
and the store clears a day only after the Mac holds it.

## Kinds

Code: `lib/data-archive.mjs` (pure helpers), `scripts/data-archive.mjs`
(the store step). Keys: `_stonks/archive/v1/<kind>/<YYYY>/<YYYY-MM-DD>.json.gz`.

| Kind | Written by | What one day holds |
|---|---|---|
| `flow` | every unusual-flow scan | every flag in the 7-day log, by the day it fired |
| `grades` | every bake | every build's grade for every name (`columns` + one row per name per run) |
| `news` | every bake | every distinct AI news read per name, with its headlines |
| `chains` | the 16:10 ET bake | each name's post-close option chain, one row per contract |
| `chains-intraday` | every bake during the session (10:00, 11:00, 13:30, 15:30 ET; since 2026-12-07) | each build's option chain of every name, one `run` per build (`at`, `count`, `contracts`, `symbols` shaped as in `chains`); a rerun of a build replaces only its own run; pre-open builds (the prior close) are skipped; the Mac copy writes one CSV per build (`<date>-chains-HHMM.csv`) |
| `unified-signal` | every bake | each decision run's Unified Signal rows, slim (a run already kept is not added again) |
| `backups` | every bake (the day's last copy wins) | one bundle of the one-copy records (request-time Owner files and the Webull runner logs such as `webull-closes.json`, Sports journal and records, the accumulating track records) |
| `site` | every bake (the day's last copy wins) | every published data file not in another kind (the data behind every page and chart: Top Picks, engines, briefs, heatmap, calendar, Valuation lab, macro, crowd, odds, 13F book parts...), plus the undated private records (Sports models and players, Webull registry, status files). A file is stored only on a day it changed; the rest are named under `same` with the day that holds the copy, and files that disappeared under `removed` |
| `stocks` | every bake | each stock's own files the same way: `<SYM>.json` without its option chains when this build's chains were archived (the `chains` kind at the close, `chains-intraday` during the session; `chainsIn` says which; `archive-open.mjs` puts them back), IV history, fundamentals history, the call transcript brief |
| `runs` | every bake | the decision files at each build of the day (`RUN_KEYS`: picks, picks-open, auto-picks, engines, market analysis, Owner brief, briefs, event desk, trends, narratives, the idea desks, heatmap, macro, crowd, odds, Bottom tracker, Valuation lab, news feed); a file unchanged since the day's previous build points to it |

Each object has a fixed header (`v`, `kind`, `date`, `updatedAtIso`, `count`).
A rerun on the same day merges into that day's object (the newer copy of the
same row wins), so it never duplicates or loses a row. The `_stonks/` prefix is
outside the published generations: the public `/data` reader cannot serve it,
sync-data never pushes or deletes it, the generation GC never touches it and
the MCP refuses it. A failed archive step logs and never fails the build or
scan.

The bake writes `data-archive-status.json` (Owner-only, `PREMIUM_KEYS`): per
kind the days kept, date range, size and any missing trading days. The
**Data archive** Owner page (Owner · Admin, `scripts/render/data-archive-client.mjs`)
shows it, with the last 30 trading days as a strip per kind and the Mac and
drive steps.

Switch: repo variable `DATA_ARCHIVE=0` turns the archive step off.

### What each piece of site data is kept by (inventory, 2026-12-05)

| Data | Overwritten or capped where it lives? | Kept by |
|---|---|---|
| Every page's data file (picks, engines, briefs, heatmap, calendar, Market analysis, Valuation lab, crowd, odds, macro...) | Overwritten every build | `site` (end of day), `runs` (each build for the decision files) |
| Each stock page (`<SYM>.json`), IV history, fundamentals history, call briefs | Overwritten every build | `stocks`; the option chains at the close in `chains`, during the day in `chains-intraday` |
| Grades | Overwritten every build | `grades` (every build) and `site` |
| News reads and headlines | Newest copy only | `news` |
| Unusual-options flags | 7-day log | `flow` |
| Unified Signal decisions | Dated snapshots in the store | written once; the Mac copy keeps each under `site/current/`; slim rows in `unified-signal` |
| Top Picks run archive (`picks-run-<date>`), evidence and AI rejection logs, Earnings Forecast sources and runs | Dated or id-named, never rewritten | written once; the Mac copy keeps each under `site/current/` |
| SEC 13F book parts | Dropped about a day after a newer part replaces them | `site` |
| Track records, engine state, ledgers, histories (`*-log`, `*-history`, `*-state`, `*-record`...) | Accumulate, some capped | `backups` |
| Owner request-time files (settings, controls, fills, watchlists, Webull ledger and runner logs) | One copy | `backups` |
| Sports journal, payout log, prop and win-by records | One copy | `backups` |
| Sports models, players, team model, Webull option registry and other undated private records | Rewritten in place | `site` |
| Sports dated captures (line archive, line history, research cases), Webull option snapshots and expired bars | Dated, never rewritten | the Mac copy (`raw/`) |
| Option chains during the day | Overwritten every build | `chains-intraday` (each build during the session, since 2026-12-07); the close in `chains` |

Gaps, said plainly: option chains between builds are not kept (each build's
chains are, since 2026-12-07; the hourly flow scan's chain reads are not); a
private record over 24 MB is not put in `site` (the weekly Mac copy keeps its
latest copy in `raw/`, so only its in-between days are missed); a
Sports record rewritten on a weekend is kept as of the next weekday bake; a
dated record removed from the store before a weekly Mac copy runs is lost
(none is removed today).

## Clearing the store after the Mac copy

`lib/data-archive-receipt.mjs`. The Mac copy holds only a read-only key, so
it cannot write to the store. It makes a **receipt** of what it holds (also
`receipt.txt` in the folder and on the index page). Since 2026-12-05 it sends
the receipt to the site by itself: the bake keeps a random token at
`_stonks/archive/v1/index/receipt-token.json` (made once; never published or
served), the read-only key can read it, and the Mac posts the receipt to
`/api/auth/data-archive` with it as a bearer. If that fails (no token yet, the
site unreachable) the copy prints the receipt and puts it on the clipboard to
paste. `--no-send` prints only. The receipt:

```
MINGSTREET ARCHIVE RECEIPT v1 2026-12-12T15:00:00.000Z
2026-12-04 grades:1a2b3c4d5e6f7a8b news:... site:... stocks:... runs:...
```

one line per archive day, the first 16 hex characters of the SHA-256 of each
daily file it downloaded and checked. Paste it on the Data archive page
(`POST /api/auth/data-archive`, Owner session, same origin; saved to
`_stonks/archive/v1/index/receipt.json`). The next Daily build reads each named
file, hashes it, and deletes it only when the hash equals the receipt's, the
day is at least 7 days old (flow days 10, because the flow scan still
rewrites the last 7), it is not the last backup of its month, and today is on
or after `CLEAR_START_DATE` (2026-12-17: the Owners moved the first clearing
from Dec 14 by 3 days on 2026-12-07 because the drive had not arrived; move
the constant later to wait longer). Before that date every build reports
"nothing cleared before ..." and the page says so. Each
cleared day is written to `index/pruned.json` first, then deleted, and is
never written again (a late rewrite would replace the Mac's full copy with a
partial one). A file that changed after the Mac copy stays until a newer
receipt. **Nothing is cleared without a receipt**, and the backups' old
30-day prune is off: a backup leaves the store only once the Mac has it.

The page shows days cleared after the Mac copy in green ("on your Mac"),
counts them as kept (not missing), and shows the last clear: files cleared,
waiting, month ends kept, and any that changed.

## Opening a whole day

`scripts/archive-open.mjs` rebuilds one day from the Mac copy (and the
drive for older days), following the `same` pointers, so the folder it writes
holds every file in full:

```
node scripts/archive-open.mjs --date=2026-12-05
node scripts/archive-open.mjs --date=2026-12-05 --kind=runs --key=picks.json
node scripts/archive-open.mjs --date=2026-08-03 --drive="/Volumes/YOUR DRIVE/Mingstreet-archive"
```

Output: `~/Mingstreet-archive/open/<date>/site/<file>`, `stocks/<file>`,
`runs/<HH-MM ET>/<file>`; private records under `private/`. Local files
only.

## Storage

Estimated from the 2026-11-29 storage inventory and the first week of the
archive (gzipped, per trading day): `backups` ~7.5 MB, `chains` ~2 MB,
`chains-intraday` ~8 MB (four builds at ~2 MB each; ~37 MB of CSV a day on the Mac),
`site` ~5 to 12 MB (the first day ~15 to 25 MB, since every file is new), `runs` ~2
MB, `stocks` ~1 MB, the rest under 0.3 MB. About **26 to 33 MB a trading day**,
~550 to 700 MB a month (18 to 25 MB before `chains-intraday`).

- With the weekly Mac copy and its receipt, the store holds about two to
  three weeks of archive: ~300 to 450 MB, steady.
- With no receipt, nothing is cleared: the archive alone reaches the page's
  2 GB budget warning (`ARCHIVE_BUDGET_BYTES`) in about four months.

### What else grows the store (inventory of 2026-12-05)

The storage inventory of 2026-12-05 04:34 UTC read 1.55 GB and "66 MB a day"
since 2026-11-29. Most of that is not lasting growth:

| Area | Per day | Lasting? |
|---|---|---|
| Old publication copies waiting for cleanup (`_stonks/generations/`, kept 26 hours after the next publish) | ~23 MB (327 MB on 11-29, 447 MB now) | No: a window that rises and falls with build count and file size |
| Sports MLB and soccer seasons stored for the first time (12-02 to 12-05) | ~12 MB over those days | No: one time, ~65 MB |
| NBA research captures (`_stonks/sports/v1/nba/research/`, games + inputs) | ~12 MB | Yes |
| Earnings Forecast source copies (`earnings-forecast/sources/`) | ~6 MB | Yes |
| Unified Signal snapshots (`signal-decisions/`) | ~5 MB | Yes |
| Webull option data | ~1.6 MB | Yes |
| This archive before 2026-12-05 | ~2 MB | Yes |

Lasting growth before this change was about 27 MB a day. This change adds
18 to 25 MB a trading day of archive that the receipt clears weekly. So the
store grows about **27 MB a day with the weekly receipt** (10 GB in about ten
months from 1.55 GB) and about 47 MB a day without it (about six months). The
three big growers are dated records the archive does not clear, because the
site's own pages read them; the Mac copy already holds every one:

- `SPORTS_NBA_SLIM=1` (repo variable, LilSean) trims new NBA research
  captures now that the first Mac copy has the full versions.
- Clearing old `signal-decisions/` and `earnings-forecast/sources/` copies the
  Mac holds would need its own check of what reads them; not done here.

The archive step reads each changed private record once per build (unchanged
ones are known by size and upload time, unchanged published files by the
manifest's SHA-256), so R2 operations stay a few hundred per build, far under
the free tier's million a month.

## Other storage fixes in the same change

- **Leveraged ETFs and Sector rotation** keep an all-time summary of every
  closed trade (`lib/closed-archive.mjs`, `allTime` on the payload) after the
  log trims to its cap, shown as All-time chips.
- **Engine gate shadows** fold trimmed closed shadows into running totals per
  gate kind (`gatePast`, `foldGatePast` in `lib/engines/gate-shadow.mjs`), so
  the gate scoreboard counts every trade, not just the kept ones.
- **Sports journal and line observations** roll their oldest entries into
  `journal/archive.json` and `markets/observations-archive.json` instead of
  dropping them (`rollOver`, `allJournalEvents` in `lib/sports/journal.mjs`).
  The prop record keeps 10,000 picks (was 5,000).
- **Payout log from saves**: every Pick Builder save with a payout is now
  logged too (`logSavedPayout`), not only MCP evaluations; each NBA data run
  backfills earlier saves not yet logged, up to 200 a run (`backfillPayoutLog`).
- **NBA research slimming** (`SPORTS_NBA_SLIM=1` repo variable, off by
  default): trims per-point detail in stored NBA research cases. Turn it on
  only after the first Mac copy has the full versions.
- **Unified Signal forward record** (`lib/unified-signal-record.mjs`,
  `unified-signal-record.json`, Owner-only): the day's first decision per name,
  scored 10 trading days later against SPY close to close, summarized by state
  and direction. The t-stat counts only call days at least 10 sessions apart
  (`periods`), because closer ones share most of the same moves; "Beats SPY" or
  "Lags SPY" needs 30+ scored calls, 8+ separate periods (about four months)
  and a t of 2 (since 2026-12-22). Shown on the Unified Signal page as
  "Forward record: did these calls beat SPY?".
- **Evidence board event read** (`eventRead` in `lib/shadow-research.mjs`): a
  sparse signal (one that fires on few days) is judged on the days it fired
  (signed mean, hit rate, t; the move after market and sector since 2026-12-22) instead of a daily IC full of zeros; the board
  shows it in an "Event days" column.
- **GPU marketplace gauge** (`gpuMkt30` in `lib/shadow-signals.mjs`): the
  30-day change of the Vast.ai marketplace lane only. The list-price lanes
  (CoreWeave, Lambda, Runpod) barely move, which is why the old blended
  `gpu30` read 0.

Not automated: pruning the old Unified Signal snapshots. They live inside the
published generations, and deleting them outside `sync-data` is unsafe; the
slim per-day archive rows and the Mac copy cover them.

## The Mac copy

`scripts/archive-export.mjs`. Needs only a **read-only** R2 key; it lists and
reads, and never writes, deletes or publishes anything in the store.

One-time setup on the Mac:

1. Ask LilSean for a read-only R2 API token (Cloudflare dashboard → R2 →
   Manage R2 API Tokens → Create API token → permission **Object Read only**,
   applied to the Mingstreet bucket only). It gives an Access Key ID and a
   Secret Access Key; the Account ID is in the R2 overview (and in the
   endpoint `https://<account id>.r2.cloudflarestorage.com`).
2. Save it in `~/.mingstreet/r2-read.env` (never in the repo):

   ```
   R2_ACCOUNT_ID=...
   R2_ACCESS_KEY_ID=...
   R2_SECRET_ACCESS_KEY=...
   R2_BUCKET=...
   ```

   then `chmod 600 ~/.mingstreet/r2-read.env`.
3. In a clone of the repo: `npm ci`.

Each week, from the repo folder:

```
node --env-file=$HOME/.mingstreet/r2-read.env scripts/archive-export.mjs
```

Options: `--to=DIR` (default `~/Mingstreet-archive`), `--keep-days=90`,
`--no-site` (skip the current site data), `--dry` (list only).

What lands in the folder:

```
raw/<store path>                          every private record, byte for byte
site/current/<key>                        the site's current data files (written-once
                                          files stay even after the store drops them)
browse/<kind>/<YYYY>/<date>-<name>.csv    the dated archive as CSV (site / stocks:
                                          every file and its state; runs: every
                                          build's files, its Top Picks and engine checks)
index.html                                open this: every day of every kind
manifest.json                             every file with its size and SHA-256
receipt.txt                               paste it on the Data archive page
open/<date>/                              a whole day, from archive-open.mjs
```

Only new or changed objects are downloaded (same size and upload time =
same object). Every download is written, read back and hashed, and a `.gz`
must open; a file that fails is removed and retried next run. CSVs carry the
stored numbers unrounded (RFC 4180 quoting). The first run is the big one
(everything so far, a few GB with the Webull option data); later runs are a
few MB to tens of MB.

## The drive copy

`scripts/archive-to-drive.mjs`. No network, no store access.

```
node scripts/archive-to-drive.mjs --to="/Volumes/YOUR DRIVE/Mingstreet-archive"
```

It copies every file the Mac manifest lists that the drive lacks or holds
with a different checksum, reads each copy back and compares its SHA-256.
Only a match is marked "on drive" in the Mac manifest; the next Mac copy may
then clear that file from the Mac once it is past `--keep-days`. The drive
keeps its own `manifest.json` and `index.html`, listing every day it ever
held, so it is browsable on its own. Nothing is ever deleted on the drive or
in the store.

## Bench calibration from the Mac copy

`bench/live/calib-points.mjs --webull <Mac copy>/raw/_stonks/webull-data/v1`
reads the saved Webull option snapshots (quotes, the `--per-name` nearest the
money per name per day, default 20) and expired contracts' bars (closes) as
extra calibration points, on dates inside the bench snapshot.

## Tests

`node scripts/data-archive-smoke.mjs` (also a step in `daily.yml`): keys and
merges, CSV and index escaping, missing-day status, the store step on a fake
store, and the Mac copy and drive copy end to end (checksums, reruns, a bad
`.gz`, clearing only after the drive has a file). It runs
`scripts/data-archive-site-smoke.mjs` too: which file goes to which kind,
same / removed pointers across days and builds, a failed listing that keeps
records, the runs kind, the receipt, clearing (exact copies a week old,
month-end backups kept, tombstones, no receipt = nothing cleared), and two
days of builds end to end through the Mac copy, the receipt and a whole day
rebuilt byte for byte. Sports parts:
`scripts/sports-pick-smoke.mjs`; the event read: `scripts/shadow-research-smoke.mjs`.
