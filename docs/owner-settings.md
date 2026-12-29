# Owner Settings page

Owner · Admin → **Settings** (`?tab=owner-settings`) lets an Owner change a
short, fixed list of switches and numbers on the site instead of in the repo.
Source: `lib/owner-settings.mjs` (catalog, validation, history, build and
request-time application), `scripts/render/owner-settings-client.mjs` (page),
`api/auth/[action].js` action `owner-settings`, `scripts/owner-settings-env.mjs`
(build preload). Test: `npm run test:owner-settings`.

The [Sports site](sports-deployment.md) has its own Settings dialog and owner
session. Stocks and Sports share the underlying file. Each site exposes its
own settings, editor information and history through its settings route.
A release on one site preserves values added by a newer version of the other.

## What can change

The page is laid out like a game's settings menu: tabs down the side (a
scrolling row on phones) with a count of changed settings on each, folding
sections inside each tab, a search box across every tab and a "Changed only"
filter. The chosen tab is remembered on the device.

**Big impact.** 41 settings that change how Mingstreet trades or runs carry
`impact: "high"` and a `warn` sentence in `lib/owner-settings.mjs`: the Top
Picks engine guards (event plays, macro context, singles, option structure,
the losing-record brake, the event checks, credit spreads into events), the
book limits (most open trades, new trades per group, the single cost cap),
the market tape itself, the AI final grader, the measurement switches whose
missed days can't be rebuilt (crowd, run archive, Regime Lab, loop), the
strategy engines switch (Frozen stops their exits), the Owner controls kill
switch and the four account limits, every
Engine hook and seven live switches (message box, public MCP, MCP,
Webull mirror, Webull share orders, Webull quantities above one, Webull Top
Picks risk sizing). Each row shows a red "Big impact" tag and its warning in bold
red, and a "Big impact only" filter lists them. Changing one opens an "are you
sure" box that repeats the warning (Cancel has focus; Escape or Back closes
it); undo and reset ask the same way when they touch one, and reset all always
asks and lists what it will put back. The server refuses a change that moves
one of them off its default without `confirm: true`, so an older copy of the
page can't skip the box (it opens the box when the server asks). Going back
to a default never needs it.

| Tab | Settings | Applies |
|---|---|---|
| Top Picks | Engine: event plays, macro context block + strength (0.25-1.5), singles by default, pick the option structure, raise the bar after losses. Book and sizes: most picks per run (1-6), most open trades (5-30), new trades per stock group per run (1-4), most watch ideas (0-10), single option cost cap ($1,000-$10,000), display account size. Events: wait out Fed/CPI/PPI/jobs days, event risk check, earnings window for spreads (0-30 days), credit spreads into macro events | next build; Top Picks from the next 11:00 / 15:30 ET run |
| Market tape | The tape on the picks, and one switch per input: indexes, credit, breadth, put/call, bond volatility, Fear & Greed, inflation and jobs, oil and gold shocks, geopolitical headlines, overnight markets, sector rotation | next Top Picks run |
| AI & cost | AI final grader, web search before grading (both can only be turned off from their default, so AI spend can only fall); the AI upgrades of 2026-12-03 (`AI_UPGRADE_GUARD_USD`, $5.50 by default since 2026-12-07, $4 before: the upgrades step down for the rest of the UTC day once today's spend reaches it, 0 = no guard; `AI_NARRATIVE_THINKING`, `AI_NEWS_DEEPER`, `AI_RESEARCH_DEEPER`, `AI_CLAUDE_429_RETRY`, each on by default, off = the earlier settings); even spacing of calls to Claude, with up to three tries when it is busy instead of one (`AI_CLAUDE_PACING`, off: it moves some stock news reads from Gemini to Claude, and the grade reads them); the write-ups on Claude Sonnet 5.6, never the Top Picks grader (`AI_BRIEFS_SONNET56`, on: the Briefs; `AI_CALLS_SONNET56`, off and big impact: the earnings-call summaries, whose guidance reading the Earnings engine uses; `AI_STORIES_SONNET56`, off and big impact: the market stories, which one vote of every grade reads) and the most it may add in a UTC day (its thinking and longer text) before they go back to Sonnet 5.5 (`AI_WRITEUPS_EXTRA_USD`, $0.30); Leadership document reads; better stories for the stock news read (`NEWS_READ_STORIES`) and its superseded-facts check (`NEWS_FACT_CHECK`), both on since 2026-12-22, each change re-reads every stock once; whether the news paragraph, which signed-out visitors are never sent, may state facts only the stored Alpaca stories report (`NEWS_STORIES_IN_TEXT`, on by default; off = they go to an Owner note instead); the storylines' Sonnet read (`NEWS_STORYLINES_AI`, on; the storylines themselves are `NEWS_STORYLINES` under Data & desks and their engine gate `ENGINES_STORYLINE_GATE` under Strategy engines); the stock news read's explicit prompt cache (`AI_TICKER_EXPLICIT_CACHE`, off by default; on lowers spend and moves the instructions into the system instruction slot, so it is big impact) | next Top Picks run |
| Data & desks | Prediction-market odds, crowd data, IBKR borrow fees, LEAPS desk, stock picks shown (1-24), Earnings Forecast refresh, Earnings Forecast: use the history test winner (off keeps the current rule; the Top Picks grader reads the current rule either way), annual and quarterly report text from the SEC (Quant labs), the look-ahead switches of 2026-12-22 (what the filing says `NEWS_FILING_READ`, labels el3 `EVENT_LABELS_V3`, priced in against the group `EVENT_PRICED_GROUP`, Congress hearings `CONGRESS_HEARINGS`, company event cards `COMPANY_EVENT_CARDS`), strategy engines (On / Manage open trades only / Frozen; engines act at the next Top Picks run), the engines' Allocator and shares switches, and the four engine money-leak fixes (retire two put setups, washout-bounce calls, $2,000 of premium a trade, Technicals' 3 ATR share stop; each on by default, off puts that part back for new engine trades), the engines' risk budget and the most contracts an engine trade buys (`ENGINES_MAX_QTY`, 1 to 25, default 25 since 2026-11-20; 10 before) | next build |
| Research | Run archive, Regime Lab, self-improving loop, Quant labs, the forward calls log (`FORWARD_CALLS`), chance of profit on Webull trades (big impact: days while it is off are missing from its logs) | next build |
| Engine hooks | Crowd squeeze veto, crowd lines in the grader, prediction odds in the grader, Cboe put/call source, self-tuning (shadow / off / on) | next Top Picks run; all off by default, each is big impact (confirm). These were refused before 2026-12-07 until the Owner lifted that lock on 2026-11-16 |
| Account limits | Owner controls (the kill switch for Stop new trades, Avoid, Watch closely, catalysts and the risk dial; off = nothing saved applies, the file is kept), cap on open option premium, daily loss stop, cap per stock across engines, most new trades a day (all 0 = off), cap on open engine stock (`ACCOUNT_LIMIT_SHARES_USD`, $1,000,000 unless set, 0 = off, since 2026-11-23) (strategy engines and the Webull paper mirror; see [owner-controls.md](owner-controls.md)); smallest and largest engine stock order at Webull (`WEBULL_STOCK_MIN_USD` $10,000, `WEBULL_STOCK_MAX_USD` $250,000 since 2026-11-23; Webull paper mirror only, see [webull-paper-controls.md](webull-paper-controls.md) "Stock order range"); the most contracts and premium a Top Pick buys at Webull (`WEBULL_PICKS_MAX_QTY` 1 to 200, default 200, and `WEBULL_PICKS_MAX_PREMIUM_USD` $200,000; a put `WEBULL_PICKS_PUT_MAX_QTY` 100 and `WEBULL_PICKS_PUT_MAX_PREMIUM_USD` $100,000; since 2026-11-23) | engines from the next Top Picks run; the Webull mirror at its next run (it reads the saved value, a Vercel value wins) |
| Costs | AI budget per trading day (default $6 since 2026-12-07, $4.50 from 2026-12-03, $4 from 2026-11-30), Claude credit per month ($100), who pays for each service (Claude, Gemini, Vercel, Cloudflare R2, GitHub, the domain, other subscriptions) and each plan's price. The budget draws a line and a warning on Owner · Admin → Running costs and is also the build's hard daily dollar cap (bulk calls stop $0.20 short; see [running-costs.md](running-costs.md)). Also edited on the Running costs page itself, through the same history and undo | the page at once; the build saves a copy into `ai-cost-history.json` |
| Live site | Message box, public MCP tools, MCP server, intuition journal (`JOURNAL_ENABLED`; off hides the panel, its API and `get_journal`, entries are kept), Sports line history (`SPORTS_LINE_HISTORY`; off stops new steps, stored days stay readable, the hourly props scan reads it from the store), Webull paper mirror | within 30 seconds; these can only turn a feature OFF on top of Vercel |
| Display (this device) | Theme, text size, layout density, motion, start page | at once, this browser only (`stonks-display-v1` + `stonks-theme` in localStorage, applied by `ownerDisplayBoot` at the top of app.js) |
| History | The newest 50 changes | |

`npm run test:owner-settings` fails if a setting's key is not read from
`process.env` anywhere in `lib/`, `api/` or `scripts/build.mjs`, or if a
constant copied from it is never used, so a dead switch can't look like it
works (`PICKS_EVENT_NO_NAKED_LONG` is declared in `build.mjs` but read nowhere,
so it is not offered). `daily.yml` passes
`EARNINGS_FORECAST_ENABLED` as the plain repo variable (it used to default to
`'1'`, which pinned it).

Market mode stays on Top Picks (the page links to it).

Not here on purpose: AI models, AI budgets and caps, exits, grading weights,
conviction bars (they also set the public Call/Put grade labels), schedules,
the stock list, secrets, Robinhood approvals, and any Track Record reset.
Picks per run is capped at today's 6 so the AI grader never reads more names.

## How it works

- `owner-settings.json` (Owner-only, request-time-exclusive: no workflow pushes
  or deletes it) holds only values that differ from the default, plus the
  newest 50 changes per site (`{ id, at, by, kind, changes: [{ key, from, to }] }`).
  Saves run under the R2 lease `owner-settings`.
- Requests: `{ act: "set", values, confirm? }`, `{ act: "reset", key }`,
  `{ act: "reset-all" }`, `{ act: "undo", confirm? }` (reverses the newest
  change not yet undone; repeat to walk back further). A set or undo that
  moves a big-impact setting off its default returns `needsConfirm` without
  `confirm: true`. Out-of-range values, unknown keys and
  locked values are refused; a tampered file is cleaned on read.
- Build: daily.yml runs `node --import ./scripts/owner-settings-env.mjs
  scripts/build.mjs`. The preload copies saved build values into
  `process.env` before `lib/top-picks-config.mjs` and the other switches read
  them. A non-empty env value (a repo variable) wins and the page shows the
  setting as pinned. Locked values are skipped again here. No file = defaults.
- Page files: `scripts/regen-static.mjs` renders app.js, styles.css and
  index.html again at the end of every build and after every flow and open
  interest scan. Its first import, `scripts/page-settings-env.mjs`, applies the
  same saved values (since 2026-12-28; before that a page switch turned off
  here came back on at the next render). The build empties `data/`, so its own
  last render reads `owner-settings-applied.json` instead. With neither file, a
  page switch stays the way the current page has it (`PAGE_SWITCH_OFF` in
  `lib/page-settings.mjs`; a new switch read at render time needs a line there).
- The bake writes `owner-settings-applied.json` (Owner-only) with what it used,
  what was pinned and what it skipped; the page shows it as "Last build to read
  them" and flags a newer change that has not reached a build.
- New Top Picks record trades carry `ownerSettings` (e.g.
  `PICKS_COUNT=4,PICKS_EVENT_AWARE=off`) while a Top Picks setting differs from
  its default, and the Track Record draws a dated divider when it changes
  (`ACC_RULE_DIMS` key `settings`). Once any Top Picks setting has been
  changed here, trades opened back on the defaults carry `ownerSettings:
  "default"`, so a revert starts its own segment instead of folding into the
  trades from before this page. The record is never reset.
- Live site switches: the auth function reads the file (30-second cache per
  warm instance) for `contact`, `contact-inbox`, `webull-mirror`, the MCP
  routes and, in the Sports deployment, `me?sports=`. It forces the env value off on that warm
  instance. The forced value stays in place between requests and is put back
  only when the saved settings change (or on a save), so two requests running
  at once never see a half-restored env.
- Webull sizing switches (2026-11-19): `WEBULL_SHARES`, `WEBULL_QTY` and
  `WEBULL_PICKS_SIZING` are live site switches read by `webull-mirror` (on by
  default; off = no stock orders, one contract per option trade, one contract
  per Top Pick). They change only new trades; the mirror's Top Picks risk
  budget reuses `ENGINES_RISK_USD` when it is saved here. See
  docs/webull-paper-controls.md "Quantities and order recovery".
- Webull data switches (2026-11-19): `WEBULL_CONTRACT_CHECK`,
  `WEBULL_REAL_FEES` and `WEBULL_STOCK_QUOTES` are live site switches read by
  `webull-mirror` (on by default; off = no contract lookup before option
  orders, no order-history fee sweep, share orders priced off Yahoo only). The
  contract check and stock quotes are marked high impact because they change
  which orders the mirror sends or at what price. See
  docs/webull-paper-controls.md "Webull's own data".
- My trades switch (2026-11-29): `OWNER_TRADES` is a live site switch read by
  `webull-mirror` (on by default). On = each run reads Webull's order history
  for the Owner's hand-placed orders and tells the mirror what they hold, so a
  hand trade doesn't pause the engines. Off = no read, and a hand trade in a
  mirrored stock pauses engine orders as before. See docs/owner-trades.md.

No AI call, no new fetch, serverless function or workflow. The only env variables added since are the six optional Webull switches above (three sizing, three data) (`0` in Vercel does what the switch does).

Tests: `npm run test:owner-settings` (catalog, rules, route) and `npm run
test:owner-settings-browser` (tabs, filters, warnings, the are-you-sure box,
Display; 1440 and 390, light and dark).
