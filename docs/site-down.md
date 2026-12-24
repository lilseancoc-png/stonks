# When the site is down

Added 2026-12-23, after Vercel paused the site on December 17, 2026. This page
is the plan for that: what stops, what to do by hand, the order of work when
the site returns, and how to put the private store back if it is ever lost.
Nothing here changes a pick, a grade, an engine rule or an order, and nothing
makes an AI call.

## What stops and what keeps running

The builds and scans run on GitHub and keep their data in the private store
(Cloudflare R2), so they do not need the site. Everything that touches
Webull does: Webull's keys are held only by the site.

| Job | While the site is down | Backup |
|---|---|---|
| Daily builds, option flow, open interest, Sports, weekly data | Keep running. The engines and Top Picks keep deciding, and their records keep going | None needed |
| `webull-mirror.yml` (buys, sells, expiry control, the extended-hours passes `engines-clock.yml` starts) | Nothing is bought, sold or closed at Webull. The run ends red | The outage list below, by hand. Trades opened meanwhile stay on the engines' record (`siteDown`, docs/engines.md) |
| `webull-eod.yml` (last buys and emergency closes at 3:40 PM ET) | Stops the same way | The outage list |
| Resting stops on engine share trades | A good-till-cancelled stop keeps working at Webull. A day stop lapses at the close, and a new trade has none | The outage list counts and names the shares without one |
| `webull-data.yml` (Webull's own data) | Runs without the site once Webull's keys are also GitHub secrets (docs/webull-data.md "On the GitHub runner"); until then nothing is saved | Add the keys. Webull deletes an expired option's prices one to two weeks after expiry, so a longer gap is lost for good |
| The site itself, the MCP, Discord sign-in, the calendar and picks feeds | Not available | None. Read the store from the Mac (below) |
| Anything the Owners save on the site (settings, Stop new trades, trade notes) | Cannot be changed. The last saved copy keeps applying in the builds | None |
| Schwab sign-in | Runs out after seven days and can only be renewed on the site | The builds leave Schwab out |
| `archive-export.mjs` on the Mac (Sundays) | Copies the store as usual. The receipt cannot be sent, so the store clears nothing | None needed; the next Sunday sends it |
| `update-checker.yml` | Runs, and turns red once a day while the site is down (docs/update-checker.md "Site-down alarm") | That red run is the signal |

### The gap label

`lib/site-gaps.mjs` lists the days the site was down (first: December 17 to 23,
2026). The Strategy engines page prints each gap on the Scorecard, and on the
Track record and Webull paper tabs of every engine with a trade opened or
closed inside it. The Track Record's Real fills view says it for Top Picks,
because a pick opened in a pause can be missing from the Webull log altogether.
It is a label only. Trades the engines opened in a pause stay on their record
and count (Owner, 2026-12-22 and 2026-12-24), and no Top Picks result changes.
After another pause, add a row with its start and end.

### The outage list

`scripts/outage-list.mjs` reads the saved Webull log and the two records and
names every trade Webull still holds that cannot wait:

- an option within three trading days of expiry, or past it,
- a trade its record has closed that Webull has not sold,
- an engine share trade whose stop no longer rests at Webull.

When a mirror run finds the site not answering, its workflow prints the counts
(public log, so never a name). For the names, on the Mac:

```
cd ~/MingStreet-Webull/data-archive/stonks && git pull --ff-only
npm ci --no-audit --no-fund --ignore-scripts
node --env-file=$HOME/.mingstreet/r2-read.env scripts/outage-list.mjs
```

Each line says what to do in the Webull app. An engine's single option sold in
exactly the held quantity is taken as that trade's exit when the mirror is
back (`adoptOwnerHandCloses`). Anything else done by hand is held for review.
The list knows only what the log knew at the last mirror run, so it repeats a
trade already closed by hand.

### A second address

`WEBULL_MIRROR_URL` (GitHub repo variable, unset = mingstreet.app) is the full
https address the mirror and end-of-day jobs call. With a second copy of the
site on another host, setting it is enough to move the paper orders there.
That host would need the store's keys, `WEBULL_MIRROR`, Webull's keys and
account ID, and the other `WEBULL_*` values of the first. A second project in
the same paused Vercel account would be paused too. Never let two copies run
the mirror at once on purpose; the store lease `webull-paper` stops it if it
happens. No second copy exists today.

## When the site returns

Vercel first serves the last deploy it made, which is the code from before the
outage. That old mirror would treat every trade opened meanwhile as missed. So
both Webull jobs check first (`scripts/webull-return-guard.mjs`): when the site
serves a page a day or more older than the code on GitHub, and the mirror has
missed at least one whole trading day, the job stops with "Wait for a new
deploy" and nothing reaches Webull. Any error in the check means no wait.

1. **Before un-pausing.** Merge fixes to the mirror that the outage needs. For
   the December 2026 outage both are merged: #1116 (trades opened during an
   outage stay on the record) and #1134 (a sale Webull refuses holds new buys
   in its own stock only).
2. **Un-pause** in Vercel (LilSean's list). More than 30 days after the pause
   it does not restart by itself: press Resume Project.
3. **Deploy the current code right away.** Vercel → the project →
   Deployments → Create Deployment → type `main` → Create Deployment
   ([Vercel's steps](https://vercel.com/docs/git#creating-a-deployment-from-a-git-reference)).
   Without this the next build's commit starts one, which can be the next
   trading morning.
4. **Check the deploy, then the order list.** mingstreet.app opens and its
   "Updated" line shows the latest build, not the day of the pause. Run the
   outage list once more: those are the trades the first run will sell or
   hold for review.
5. **Run the mirror once**, in market hours if possible: GitHub → Actions →
   "Webull paper reconciliation" → Run workflow. It sells what the records
   closed, controls expiries, puts the resting stops back, takes over exact
   hand sales and buys the core engines' missed holdings at today's price. It
   does not chase the other trades it missed.
6. **Compare** Track Record → Real fills with the Webull app, and clear
   anything held for review.
7. **Save Webull's data again:** Actions → "Webull data" → Run workflow with
   `backfill` = 1.
8. **Sign in again:** Discord on the site, Schwab at `/api/auth/schwab-login`,
   and any AI app whose Mingstreet connection asks for it.
9. **Send the archive receipt:** the next Sunday run on the Mac does it, or run
   `scripts/archive-export.mjs` by hand.
10. **The Update checker** shows "answered again" after its next hourly probe.

To run a Webull job on the old code anyway, tick "Run even if the site still
serves old code" in Run workflow. After one such run the check no longer
stops the jobs. The repo variable `WEBULL_RETURN_GUARD=off` turns the check
off.

## Restore

`scripts/restore-store.mjs` puts the private store back from the Mac copy
(docs/data-archive.md "The Mac copy"). It writes **only into an empty place**:
a target that holds anything, or that is the live bucket, is refused before
the first write. Without `--write` it only says what it would do.

```
# Is the copy whole?
node scripts/restore-store.mjs

# Into a new folder, to look at.
node scripts/restore-store.mjs --to-folder=$HOME/Mingstreet-restored --write

# Into a new, empty bucket. Run it without --write first.
node --env-file=$HOME/.mingstreet/r2-read.env --env-file=$HOME/.mingstreet/r2-restore.env \
  scripts/restore-store.mjs --to-bucket=NAME --write
```

For a bucket, LilSean first makes a new one in Cloudflare R2 and a key that can
read and write only that bucket. The key goes in `~/.mingstreet/r2-restore.env`
as `RESTORE_R2_ACCOUNT_ID`, `RESTORE_R2_ACCESS_KEY_ID` and
`RESTORE_R2_SECRET_ACCESS_KEY`. Delete that file when the restore is done.

- Every file is checked against its SHA-256 before it is written and read back
  after. A damaged file is named and left out, never written.
- `--drive=DIR` also reads the drive's copy: it fills in old days the Mac has
  cleared and replaces a file damaged on the Mac.
- `--continue` finishes a restore that stopped part-way. It is refused when the
  target holds a finished restore, another copy, files a build put there, or
  a file someone has changed since (settings, the Webull log, notes): those
  are never overwritten.
- The run ends with "The restore is complete" or a list of what is missing.
  Do not use a place whose restore is not complete.

To switch to the restored bucket: stop the builds (GitHub → Actions, disable
Daily build, Unusual flow and the other data workflows), set `R2_BUCKET` and
that bucket's key in Vercel and in the GitHub Actions secrets, redeploy, then
turn the builds back on. The mirror's sign-in token comes from the key, so
both sides must change together.

The restored Webull log can be up to a week old, and the mirror does not manage
a trade that is missing from it. So before the redeploy set `WEBULL_MIRROR` in
Vercel to `off`. Afterwards compare Track Record → Real fills with what the
Webull app holds, settle what differs, and only then turn it back `on` and
redeploy.

**What a restore cannot bring back:** anything saved after the last copy (the
Mac copies once a week, so up to seven days; the builds make most of it again,
but not the Webull log, notes, settings or journal entries), the Schwab
sign-in, and locks. Archive days the store had already cleared stay in the Mac
copy and are not put back.

## Practice drill

`restore-drill.yml` runs `scripts/site-down-drill.mjs` on January 3, April 3,
July 3 and October 3, in the night, and by hand (Actions → "Restore drill" →
Run workflow). On GitHub's machine it:

1. copies the whole private store, with the same code the Mac uses,
2. restores the copy into an empty folder and compares every file,
3. breaks things on purpose and checks each is caught: a damaged file, a
   missing file, a target that is not empty, the live store as the target,
4. pretends the site is paused, and back on old code, and checks that the
   mirror job, the outage list and the return check do what this page says.

It only reads the live store (every write throws), prints counts, uploads
nothing and deletes its folders. A failed check turns the run red. Once a
year, also do it by hand on the Mac: `node scripts/restore-store.mjs` on the
real copy, and with `--from=` on the drive's copy.

Tests: `node scripts/site-down-smoke.mjs` (offline; a pretend store, bucket
and site).
