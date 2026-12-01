# Audit pipeline

An on-demand audit of the whole site: one check or a broad sweep, run when the
Owner asks. It is read-only. It reads the repo, the private store, the public
site and GitHub, and writes one Owner-only report. It makes no AI call, places
no order and deploys nothing. Scope (2026-11-29):
https://claude.ai/artifact/AajX5Fjr2nREqEzwpXmk5g.

## Two layers

1. **Scripted checks (69, $0).** `lib/audit/*` and `scripts/audit-suite.mjs`.
   Each check returns `{ state: pass | warn | fail | skip, finding, counts,
   items: [{ subject, state, detail }] }`. A check that throws or times out is
   a `fail`, never a crash of the run. A unit or browser test that fails while
   others run beside it is run once more on its own; passing then makes it
   `flaky` (the check warns) rather than broken.

The report's `table` holds one flat row per check (`id`, `title`, `group`, `where`, `state`, `finding`, `items` that are fail or warn, `carried`, `openSince`). Read it through the MCP (`get_feature quant`, dataset `audit`, path `table`, `max_items` 100): the MCP caps an object at about 60 keys, so `results` alone shows only part of a full run.
2. **Judgment checks (19, `review.*`).** Read by Claude in a session through the
   `mingstreet-audit` skill: Owner pages in a real browser, labels, logic,
   math intent, theses, biases, cost against value, improvement ideas and a
   follow-up of earlier findings. The `deep` preset lists them in the report so
   the session knows what to read.

## Where each check runs

| `where` | Reads | Skips when |
|---|---|---|
| `repo` | The checkout (tests, scripts, git) | never |
| `store` | The private store (R2), or a hydrated `data/` folder with `--data DIR` | no store |
| `site` | The live site over HTTP, pages in Playwright (Chromium, plus WebKit on full runs) | no network or no Playwright |
| `github` | The GitHub API (`GH_TOKEN`, falling back to `gh api` on a 401) | no token |
| `bench` | `/mnt/project-files/bench/bench` (the backtest bench) | not in a Claude session |

## The 24 areas

UI, QoL, sorting, cross-platform, labeling, integration, data stack,
providers, integrity, structure, code, logic, math, forward looking, biases,
psychology, risk, strategies, testing, cost, bugs, implementation,
improvements, audits. `node scripts/audit-suite.mjs --list` prints every check
with its areas; each area has at least one scripted or judgment check.

## Presets and selection

- `quick` (about 2 minutes): data freshness, engine feeds, open-trade counts,
  today's Top Picks runs, AI cost, workflows, alert issues.
- `full`: every scripted check.
- `deep`: `full` plus the judgment list for a Claude review.
- `since-last`: the quick set plus each check whose `touches` globs match a
  file changed since the last report's commit.
- `--ids a,b` takes check ids or a group (`engines` = every `engines.*`);
  `--areas risk,biases` takes areas. Given alone they run only those checks;
  given with `--preset` they add to it (the workflow drops the preset when ids
  or areas are set).

## Running it

- **Button:** Actions → Audit → Run workflow (`.github/workflows/audit.yml`,
  manual only, no schedule). Inputs: preset, ids, areas. The job has 150
  minutes and its own queue (`stonks-audit`), so it never waits on or holds the
  data workflows.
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

**The public log** (the repo is public) prints only check ids, states and
numeric counts: no finding text, no stock, trade, file or person. Findings
stay in the report. The workflow uploads no artifact.

## Adding a check

Add one `D(id, title, areas, where, run, touches, { quick, slow })` line in
`lib/audit/checks.mjs`, with the check in the module for its `where`. Keep it
read-only, fail soft (a missing file is `skip` or `warn`, not a throw) and put
names only in `items`. `node scripts/audit-suite-smoke.mjs` runs every store
check on a fixture folder with planted faults and checks that the public lines
leak nothing; it runs in the Update Checker CI job.
