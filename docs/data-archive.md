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
| Private R2 store, `_stonks/archive/v1/` | One gzipped JSON object per kind per ET trading day | For good (backups: 30 days plus each month's last day) |
| The Owner's Mac, `~/Mingstreet-archive/` | Every private record, byte for byte, plus CSVs and an index page | 90 days of dated files, then only once a drive has them |
| External drive, `<drive>/Mingstreet-archive/` | Every file the Mac ever copied, checked | For good (nothing is ever deleted there) |

No AI call anywhere. The archive step adds a few R2 reads and writes per
build and about 1 to 2 MB of storage a trading day (chains are ~1 MB a day
gzipped).

## Kinds

Code: `lib/data-archive.mjs` (pure helpers), `scripts/data-archive.mjs`
(the store step). Keys: `_stonks/archive/v1/<kind>/<YYYY>/<YYYY-MM-DD>.json.gz`.

| Kind | Written by | What one day holds |
|---|---|---|
| `flow` | every unusual-flow scan | every flag in the 7-day log, by the day it fired |
| `grades` | every bake | every build's grade for every name (`columns` + one row per name per run) |
| `news` | every bake | every distinct AI news read per name, with its headlines |
| `chains` | the 16:10 ET bake | each name's post-close option chain, one row per contract |
| `unified-signal` | every bake | each decision run's Unified Signal rows, slim (a run already kept is not added again) |
| `backups` | every bake (the day's last copy wins) | one bundle of the one-copy records (request-time Owner files and the Webull runner logs such as `webull-closes.json`, Sports journal and records, the accumulating track records) |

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
  and direction with a t-stat once 30+ days are in. Shown on the Unified Signal
  page as "Forward record: did these calls beat SPY?".
- **Evidence board event read** (`eventRead` in `lib/shadow-research.mjs`): a
  sparse signal (one that fires on few days) is judged on the days it fired
  (signed mean, hit rate, t) instead of a daily IC full of zeros; the board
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
site/current/<key>                        the site's current data files
browse/<kind>/<YYYY>/<date>-<name>.csv    the dated archive as CSV
index.html                                open this: every day of every kind
manifest.json                             every file with its size and SHA-256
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
`.gz`, clearing only after the drive has a file). Sports parts:
`scripts/sports-pick-smoke.mjs`; the event read: `scripts/shadow-research-smoke.mjs`.
