# Audit pipeline

An audit of the whole site that runs on its own (a weekday schedule and after
each merge) and on demand: one check or a broad sweep. It is read-only. It reads the repo, the private store, the public
site and GitHub, and writes one Owner-only report. It makes no AI call, places
no order and deploys nothing. Scope (2026-11-29):
https://claude.ai/artifact/AajX5Fjr2nREqEzwpXmk5g.

## Two layers

1. **Scripted checks (77, $0).** `lib/audit/*` and `scripts/audit-suite.mjs`.
   Each check returns `{ state: pass | warn | fail | skip, finding, counts,
   items: [{ subject, state, detail }] }`. A check that throws or times out is
   a `fail`, never a crash of the run. A unit or browser test that fails while
   others run beside it is run once more on its own; passing then makes it
   `flaky` (the check warns) rather than broken.

The report's `table` holds one flat row per check (`id`, `title`, `group`, `where`, `state`, `finding`, `items` that are fail or warn, `carried`, `ranAt`, `old`, `openSince`). Read it through the MCP (`get_feature quant`, dataset `audit`, path `table`, `max_items` 100): the MCP caps an object at about 60 keys, so `results` alone shows only part of a full run.
2. **Judgment checks (20, `review.*`).** Read by Claude in a session through the
   `mingstreet-audit` skill: Owner pages in a real browser, labels, logic,
   math intent, theses, biases, cost against value, improvement ideas and a
   follow-up of earlier findings. The `deep` preset lists them in the report so
   the session knows what to read.

## Where each check runs

| `where` | Reads | Skips when |
|---|---|---|
| `repo` | The checkout (tests, scripts, git) | never |
| `store` | The private store (R2), or a hydrated `data/` folder with `--data DIR` | no store |
| `site` | The live site over HTTP, pages in Playwright (Chromium, plus WebKit on full runs). Each public file is read once per run and reused for the other page loads (`reuseReads`), to save [server time](server-time.md) | no network or no Playwright |
| `github` | The GitHub API (`GH_TOKEN`, falling back to `gh api` on a 401) | no token |
| `bench` | `/mnt/project-files/bench/bench` (the backtest bench) | not in a Claude session |

## The 25 areas

UI, QoL, sorting, cross-platform, labeling, integration, data stack,
providers, integrity, structure, code, logic, math, forward looking, biases,
psychology, risk, strategies, testing, cost, bugs, implementation,
improvements, audits, standing rules. `node scripts/audit-suite.mjs --list` prints every check
with its areas; each area has at least one scripted or judgment check.

## Presets and selection

- `quick` (about 3 minutes): data freshness, engine feeds, open-trade counts,
  today's Top Picks runs, AI cost, workflows (`ops.workflows` also warns
  when the Top Picks watchdog or the close-bake fallback had no run start
  inside its ET window on one of the last three trading days: GitHub's
  schedule starts them late, and a late run does nothing), alert issues, the merged-PR
  audit and every standing rule with a check of its own.
- `full`: every scripted check.
- `deep`: `full` plus the judgment list for a Claude review.
- `since-last`: the quick set plus each check whose `touches` globs match a
  file changed since the last report's commit.
- `--ids a,b` takes check ids or a group (`engines` = every `engines.*`);
  `--areas risk,biases` takes areas. Given alone they run only those checks;
  given with `--preset` they add to it (the workflow drops the preset when ids
  or areas are set).

## Running it

- **The loop (2026-12-01):** `.github/workflows/audit.yml` runs by itself.
  Weekdays a `quick` run at 17:40 and 21:50 UTC (after the 11:00 ET Top Picks
  run and after the close) and a `full` run at 02:30 UTC (Monday to Friday
  evenings ET); every push to `main` runs `since-last`, except render-only
  pushes (`app.js`, `index.html`, `styles.css`, `research/`) and commits whose
  message starts with `chore`. GitHub may start a scheduled run late; that is
  fine for an audit. Each run's `trigger` (schedule, merge, manual) is in the
  report's history. Public-repo Actions minutes are free and the audit makes
  no AI call, so the loop costs $0.
- **Button:** Actions → Audit → Run workflow. Inputs: preset, ids, areas. The
  job has 150 minutes and its own queue (`stonks-audit`), so it never waits on
  or holds the data workflows; a run waiting behind another is replaced by a
  newer one.
- **By hand:** `node scripts/audit-suite.mjs --preset quick` (add
  `--data DIR` for a local `data/` copy, `--no-site`, `--no-github`,
  `--out report.json`, `--md report.md`). With the four R2 variables it reads
  the store; `--write-report` saves the report.
- **Exit codes:** 0 all ran with no fail, 1 a check failed (the workflow passes
  `--exit-zero`, so a finding never turns the run red), 2 the audit itself
  could not run.

## The report

`audit-report.json` (Owner-only, `lib/premium-keys.mjs`; request-time owned in
`lib/data-ownership.mjs`, written only by `--write-report`, never by a data
job). It holds every result, the selection, the commit, what is new, still
open, fixed, worse or better since the last report and how long each open
finding has been open, and the last 30 runs. A check not run this time keeps
its last result marked `carried` with the time it ran. Read it through the
MCP: `get_feature` `quant`, dataset `audit`.

- `summary`: counts for the checks this run ran. `overall`: counts over the
  newest result of every check in the registry (`carried` from earlier runs,
  `old` when older than 36 hours). Results of checks no longer in the registry
  are dropped.
- `rules`: the standing rules (below), each with the worst state of its checks.
- `prs`: the merged-PR audit (below), kept from the last run that ran it.
- `history`: the last 30 runs, each with its own counts, the overall counts
  and its trigger.
- `coverage`: the coverage map (below). Each `table` row also carries
  `touched`, how many pages, library files, data files, endpoints and tests
  that check touched in its newest run.
- The live page https://claude.ai/artifact/8n7gCeZ84j8tije8gfP3iD reads
  `overall`, `history`, `table`, `rules`, `prs` and `coverage`.

## Coverage map

What each audit touched, so the gaps are in plain sight. Every check runs in
its own async scope (`inCheck` in `lib/audit/touch.mjs`), so a store read, a
site request, a page load or a script run anywhere below it is booked to that
check. `lib/audit/coverage.mjs` (`buildCoverage`) joins those with the
inventory of five kinds:

- **Pages**: every page id in `scripts/render/site-map.mjs`.
- **Library files**: every `lib/**/*.mjs` file.
- **Data files**: every key in `lib/data-ownership.mjs`, per-stock and per-day
  keys collapsed to one family (`<SYM>.json`, `picks-run-<date>.json`).
- **Endpoints**: every top-level `api/` function plus each action in
  `api/auth/[action].js`; `/mcp`, `/.well-known/*` and `/data/*` map to the
  function that serves them.
- **Tests**: every `scripts/*-smoke.mjs`, `*-browser.mjs` and selftest.

Each item says which checks touched it, when, and how (strongest first):
`live` (read or requested: a store key, a page load, a site request, a
script run), `code` (the check imported that library file and ran it against
real data; booked only when the check did not skip), `source` (the check read
that file's code to test it, such as the Webull paper-host rule; bulk scans
of every file do not count), `test` (a test that ran imports it: its own
imports and the `scripts/` helpers it loads, not `scripts/build.mjs` or
`scripts/render/`, and a library file in a subfolder only into its own folder,
so loading the build does not count as testing its 300 imports) or `result`
(a check named it in its result items). State is `now` (this run), `earlier` (a run in the
last 30 days, `COVERAGE_KEEP_DAYS`, by a check still in the registry) or
`never`. The report keeps `coverage.totals` (per kind: total, touched, now),
`coverage.groups` (per kind and group: total, touched, now, `direct` (not
only through a test), the top checks and the names never touched), `coverage.untouched`, `coverage.perCheck` and the full
`coverage.items` (Claude sessions read that one; the MCP caps lists at 100,
so the page reads `groups` and `untouched`). A check that names no inventory
item is not a gap in itself: `review.audit` reads the untouched list and
proposes checks for what matters. The public log prints only the per-kind
counts.

## Standing rules

`lib/audit/rules.mjs` (`STANDING_RULES`) lists the rules the Owners have set,
each with its words, where it came from, and either a check of its own
(`rules.*`, quick, $0) or the checks that already test it (`covered`; a
`prs.merged:<column>` entry reads one column of the PR audit). Rules a script
cannot test name the skill's judgment check (`review`). Own checks: Top Picks
at six names at 11:00 and 15:30 ET; the track-record reset epoch unchanged and
no wipe-history run in 30 days; every call/put, trade and engine file
Owner-only; no engine, loop, record or chance-of-profit file imports the
Owners' own trades; the never-trade list holds and no open trade is on it; the
Webull client reaches only the paper host; no backtest-picks run in 30 days.
When the Owners state a new rule in any thread, add a row there (and a check
when a script can test it).

## Threads and PRs

`prs.merged` (`lib/audit/threads.mjs`) reads every PR merged in the last 14
days (up to 60) with GitHub REST reads: its files, its head commit's checks
and statuses, and the first Daily build after the merge. Each PR gets `ci`,
`changelog` (a `#NNN` line in the CHANGELOG or its monthly archives counts, also when a later PR wrote it), `cost` (the PR states the AI cost when it changes pick, engine or
AI code), `window` (not merged while a build runs on a trading day: 15
minutes from 08:30, 09:00, 10:00, 13:30, 16:10 and 19:00 ET, 20 from 11:00
and 15:30; `MERGE_WINDOWS`, widened from the two Top Picks windows on
2026-12-04 because a merge mid-run throws the run and its AI spend away; a PR merged before that day is held to the two Top Picks windows only, `MERGE_WINDOWS_BEFORE`), `tests` (a test changed beside `lib/` or `api/` code) and
`after` (the next Daily build passed) and `audit` (the PR states the thread's
own audit of its work: an "Audits" heading, "Audit 1 / 2", "audited twice",
"self-audit"; Owner rule of 2026-12-01, so a PR merged before that date shows
`skip`), plus `claims`: the PR's own summary lines. `review.threads` in the
mingstreet-audit skill matches each project thread to its PR and holds the
thread's claimed outcome against these rows and the later checks; it also
covers threads with no PR (roadmaps, reviews, research), which must end with
an audit of their own document or findings (standing rule `rules.self-audit`).

**The public log** (the repo is public) prints only check ids, states and
numeric counts: no finding text, no stock, trade, file or person, no dollar
size of the paper book, no win rate and no average result of a trade.
`publicLines` leaves out every value whose key ends in `Usd`, `Pct` or `Rate`,
so give such a value a key with that ending (`grossUsd`, `winRate`,
`realPct`). They stay in the report, as findings do. The workflow uploads no
artifact.

## Adding a check

Add one `D(id, title, areas, where, run, touches, { quick, slow, light })` line in
`lib/audit/checks.mjs`, with the check in the module for its `where`. Keep it
read-only, fail soft (a missing file is `skip` or `warn`, not a throw) and put
names only in `items`. `node scripts/audit-suite-smoke.mjs` runs every store
check on a fixture folder with planted faults and checks that the public lines
leak nothing; it runs in the Update Checker CI job.
