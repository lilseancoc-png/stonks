# Server time on Vercel's free plan

Vercel's free plan gives the whole account **4 hours of Fluid Active CPU per
rolling 30 days** (the CPU the site's functions use while they answer) and
pauses the project when it is used up. That took mingstreet.app down on
December 17, 2026; the plan's one free un-pause was used on December 23. So
server time is a budget like the AI budget: a change that adds work on Vercel
says roughly how much.

## What keeps it low (2026-12-24)

- **Boards on Refresh only.** An open or a poll of a Sports page never builds a
  props board on Vercel; it shows the last saved one with its age
  ([sports/README.md](sports/README.md), switch `SPORTS_REFRESH_ONLY`).
- **Light start-up.** `lib/datastore.mjs` loads the Vercel Blob SDK only when
  that fallback store is used (about 0.2 s of CPU per cold start), and keeps
  the checked manifest of the live generation instead of reading and checking
  its 480 KB again on every data read.
- **Health check.** The Update Checker asks the home page (a static file) every
  hour and the functions every three hours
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
the objects up, keeps 30 days of day sums in its report and deletes the
meter's own objects a week after their day is summed. The Update Checker page
shows the total against the 4 hours and the largest parts; the job's log says
the same total and what the meter recorded today ("Measured today (UTC): ..."),
so a meter that stopped saving shows at once.

**Warning:** the job ends one run red per US Eastern day, so GitHub emails it,
when the pace of the last three full days reaches 4 hours within a week, when
less than 15 minutes are left, or when one day uses 10 minutes or more
(`SERVER_TIME`).

It is an estimate. Middleware and part of the runtime's own start are billed
but not visible to a function, so measured time gets a fifth more, and a day
with no record counts as 4 minutes. Days before the meter existed come from
Vercel's usage page (218 minutes on December 23, 2026) and drop out by
mid January 2027. To correct it, compare with Vercel, Usage, Fluid Active CPU
and change `SERVER_TIME.margin`.
