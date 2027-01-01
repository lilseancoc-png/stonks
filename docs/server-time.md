# Server time on Vercel's free plan

Vercel's free plan gives the whole account **4 hours of Fluid Active CPU per
rolling 30 days** (the CPU the site's functions use while they answer) and
pauses the project when it is used up. That took mingstreet.app down on
December 17, 2026; the plan's one free un-pause was used on December 23. So
server time is a budget like the AI budget: a change that adds work on Vercel
says roughly how much.

## What keeps it low (2026-12-31)

- **Production refreshes.** Manual Sports boards, line reads and connector
  calculations without a matching current result run in Actions. A payout
  confirmation returns the repriced board from that same feed read.
  [Worker setup and recovery](sports-deployment.md#on-demand-sports-refresh).
- **Repeated reads.** Each site initializes its own MCP catalog. Public JSON
  is reusable only after checking the current publication pointer, keyed by
  immutable path and sanitized before caching. Owner responses stay private.
  Identical live quotes and macro requests share only work still in progress.

- **Boards on Refresh only.** An open or a poll of a Sports page never builds a
  props board on Vercel; it shows the last saved one with its age
  ([sports/README.md](sports/README.md), switch `SPORTS_REFRESH_ONLY`).
- **Light start-up.** `lib/datastore.mjs` loads the Vercel Blob SDK only when
  that fallback store is used (about 0.2 s of CPU per cold start), and keeps
  the checked manifest of the live generation instead of reading and checking
  its 480 KB again on every data read.
- **Health check.** The Update Checker asks the home page (a static file) every
  hour and healthy functions every three hours, or six at 75% usage
  ([update-checker.md](update-checker.md)).
- **The Audit** reads each public file from the live site once per run and
  hands it to its other page loads (`reuseReads` in `lib/audit/site.mjs`).
- Heavy work belongs in GitHub Actions, saved to the store, with the function
  only reading the result.

## The meter

`lib/cpu-meter.mjs` wraps every function (`export default metered(part,
handler)`; `scripts/cpu-meter-smoke.mjs` fails if a new one is not wrapped).
When a request ends, the CPU used since the last one, cold start included, is
added to that request's part (`site data`, `sports props`, `mcp`,
`webull-mirror`, `quotes`, ...). A part's name never comes from a visitor's
address: `api/auth/[action].js` lists the names it knows (`METER_ACTIONS`,
`METER_SPORTS`; the smoke test compares them with the code) and the rest count
as `other`. After the answer is sent, the totals go to one
small private object per instance and day
(`_stonks/cpu-meter/v1/<UTC day>/<instance>.json`): on the first request, then
after each half second of new CPU or five minutes. It holds part names, counts
and milliseconds, nothing about a visitor. Every error is swallowed, and
`CPU_METER=0` in the Vercel env turns it off.

The Update Checker job (`lib/server-time.mjs`, on GitHub, no server time) adds
the two buckets' counters together, keeps separate per-site totals and deletes the
meter's own objects a week after their day is summed. The Update Checker page
shows the total against the 4 hours and the largest parts; the job's log says
the same total and what the meter recorded today ("Measured today (UTC): ..."),
so a meter that stopped saving shows at once.

## Warnings and automatic changes

The target is 6 active CPU minutes a day. A steady 8 minutes a day uses the
entire allowance. The shared estimate triggers an alert when crossing 75%,
85% or 90%. A warning deliberately ends a checker run red for GitHub's
failure notification. The existing daily alarm also covers imminent
exhaustion, less than 15 minutes left, a 10-minute day, excessive pace or
a failed meter read. A failed read retains the previous totals.

The checker saves only the time and tier in the private Sports budget record.
At 75%, healthy function probes move to six hours. Failures are retried
on the next probe and manual probes still check all functions. At 85% the
Best Bets page calculation also moves to Actions. At 90%, or with a missing
or old report, the page waits longer before checking for a result. Heavy
board rebuilds stay off Vercel at every tier. No threshold changes price
validity, sports schedules, market scans or trading.

This is an estimate. The rolling window includes the entire oldest UTC date
and a 20% reserve for runtime overhead. A missing day counts as four minutes.
Before the meter started on December 24, 2026, the estimate uses daily
Vercel usage from December 1–17 and the subsequent pause. Those days roll
off in January. Check Vercel's Fluid Active CPU chart for actual billed usage.
