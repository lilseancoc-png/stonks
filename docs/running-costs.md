# Running costs (2026-11-30)

Owner · Admin → **Running costs** (`?tab=running-costs`) shows what it costs to
run Mingstreet, against a budget the Owners set, and who pays for each service.
It is for MiniMe and LilSean to check each other's costs and stay within budget.

**Display only.** The budget draws a line and a warning. Nothing here stops,
skips or delays an AI call, so no pick, grade, brief or engine trade can change
because of it.

## What the page shows

- **Today** (US Eastern day) against the budget per trading day, with the
  number of AI calls.
- **This month so far** against the month's budget: the daily budget times the
  month's trading days (the NYSE table in `lib/us-equity-calendar.mjs`).
- **Month at this pace**: spent so far plus the average of the last 10 trading
  days for each trading day left, and the average of the last 8 other days for
  each weekend or holiday left.
- **Claude credit used**: this month's Claude calls against the monthly credit
  the API key draws from ($100 by default), with the month-end estimate.
- **Fixed plans**: the monthly total of the plan prices entered.
- Warnings when the last trading day, today, the month at this pace or the
  Claude credit runs over, and when Anthropic's bill could not be read.
- A 30-day bar chart with the budget line (pale bars are market-closed days).
- Where the month's AI money went, by provider, by job (plain names from
  `AI_CALL_TYPE_LABELS`) and by model.
- **Services and who pays**: Claude API, Gemini (backup), Vercel, Cloudflare
  R2, GitHub, the domain and other subscriptions, each with its payer and cost
  this month, then each Owner's share (AI at this pace plus plans at their
  monthly price). Free services the site uses are listed under it.
- **Anthropic's own bill** (when connected, below).
- **Recent changes** to the budget, payers and prices, from the Owner Settings
  history (who and when).

## Where the numbers come from

AI is the only cost that changes with use. Every call is priced as it happens
from the token counts the provider returns, at list prices (`estimateAiBucketCost`
in `scripts/build.mjs`: Claude Sonnet 5.5 and 5.6 $2 / $10, Haiku 5.5 $0.10 / $0.50
per million input / output tokens (thinking counts as output), cached reads at the cache rate, web searches
$0.01; Gemini at Google's paid rates).

- `recordAiUsage` adds each call's cost to its US Eastern day in the usage
  ledger (`etCost` in `ai-usage.json`, `addEtCost` in `lib/ai-cost-history.mjs`,
  14 days). The 19:00 ET transcript job therefore counts on its trading day,
  not the next UTC day.
- `writeAiUsageState` upserts those days into the Owner-only
  `ai-cost-history.json` as `etDays` (400 days), beside the older UTC `days`
  rows. Days before `etDays` began are shown from the UTC rows and labeled.
- Fix (2026-11-30): the bake now reads `ai-cost-history.json` before its
  `data/` wipe. It used to read it only after the wipe, so the long ledger was
  rebuilt from the 14-day usage ledger every bake.

## Settings

Fourteen Owner Settings rows on the **Costs** tab (`lib/owner-settings.mjs`,
scope `build`), also edited on the Running costs page (same endpoint, so every
change has a name, a time and an undo on Settings):

| Key | Default | What |
|---|---|---|
| `COST_BUDGET_DAY_USD` | 6 | AI budget per trading day ($0.50 to $50; $6 since 2026-12-07, $4.50 from 2026-12-03, $4 before). Also the build's hard daily dollar cap (`aiUsdCapFrom`) |
| `COST_CLAUDE_CREDIT_USD` | 100 | Monthly Claude credit (0 hides the line) |
| `COST_PAYER_<CLAUDE, GEMINI, VERCEL, R2, GITHUB, DOMAIN, OTHER>` | Claude MiniMe; Vercel, R2, GitHub free plan; others not set | Who pays: MiniMe, LilSean, Shared, Free plan, Not set |
| `COST_<VERCEL, R2, GITHUB, OTHER>_USD` | 0 | Price per month |
| `COST_DOMAIN_USD` | 0 | Price per year (a twelfth counts each month) |

The page reads the live values from `/api/auth/owner-settings`. The bake (only
the Daily build, which runs with the Owner's settings in its environment)
saves a copy as `config` in `ai-cost-history.json` (`runningCostsConfigFromEnv`
in `lib/running-costs.mjs`), so the page still has the last applied values if
the settings endpoint is down. Other producers keep the prior copy.

## Anthropic's own bill (optional)

Our numbers are estimates. To show Anthropic's billed amount beside them:

1. MiniMe creates an **Admin API key** in the Claude Console (Settings → Admin
   keys) in the organization that owns the Mingstreet key. Admin keys need a
   Console organization; an individual account cannot create one.
2. LilSean adds it as the GitHub Actions secret **`ANTHROPIC_ADMIN_KEY`**.
   Only the Daily workflow's "Build site" step receives it. It is never set in
   Vercel, never printed and never stored.

With the key, `fetchAnthropicBill` (`lib/anthropic-cost.mjs`) reads
`GET /v1/organizations/analytics/cost` at most once an hour (last 31 UTC days,
by day, API key and model) plus the key names, and saves only dollar amounts as
`bill` in `ai-cost-history.json`. A failed read keeps the last good numbers and
shows the error. Anthropic's data lags by up to a few hours, sometimes a day,
so the newest day is partial. The bill covers every key in the organization,
including Console use; our estimate covers the site's scheduled calls.

Without the key nothing is read and the page explains how to connect it.

## Cost

No AI call. With the admin key, one HTTP read an hour (two with the key names)
during builds. No new serverless function, workflow, dependency or store key.

## Tests

`node scripts/running-costs-smoke.mjs` (settings, the bake's copy, the Eastern
ledger, the bill reader against a fake API) and
`node scripts/running-costs-browser.mjs` (the page, Owner and public, 1440 light
and 390 dark). Both run in the Update Checker CI job.
