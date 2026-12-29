# Mingstreet (stonks)

**[mingstreet.app](https://mingstreet.app)** is a free market-research site for
everyday investors. It follows about 85 widely traded, liquid US stocks and
ETFs and explains what is moving them in plain English: the day's market
brief and news, upcoming events, company fundamentals and earnings, options
activity, and the economic backdrop. Data refreshes throughout the trading day.


## Finding your way around

The site is one page with a sidebar of sections. Each section answers one
question a visitor tends to ask.

| Section | What it answers | Pages |
|---|---|---|
| **Today** | What is happening in the market right now? | Home, Market brief, News, Heatmap, Calendar, Overnight markets |
| **Stocks** | How is a company doing? | All stocks, Look up a stock (Owners also see the grade here), Compare stocks, Who owns what, Pending buyouts |
| **Earnings** | How did companies report, and what did they say? | Earnings results, Earnings calls, Earnings ripple effects |
| **Market & economy** | What is the big picture? | Market mood (Fear & Greed), Rates & the dollar, Commodities, Central-bank gold, Capital markets, Market themes |
| **Options activity** | Where are traders placing bets? | Unusual options trades, Options walls (gamma exposure), Rising volatility, Strategy builder |
| **Price signals** | What do price trends, volume and patterns say? | Moving averages, Up/down streaks, Trading volume, Pattern lab, Daily index moves |
| **Industry trends** | What does real-world data say about the AI and chip trade? | AI spending, Memory chip prices, GPU cloud prices, Search trends |
| **Learn & help** | How do I read all this? | Options guide, Chart patterns, When data updates (Privacy Policy and Terms of Use are in the footer) |

Ways to move around:

- **Sidebar** of sections. Older page names still work in search
  (typing "Fear & Greed" finds Market mood).
- **Search** (⌘K / Ctrl+K, or the magnifier) jumps to any stock, market theme
  or page. Everyday words work ("insider buying", "rate cut odds"), and with an
  empty search it lists what you viewed recently.
- **Page header**: every page opens with a "Home / Section / Page" trail, a
  one-line summary of what the page shows, and chips for the other pages in
  its section.
- **Previous / Next** links at the bottom of every page walk through the site
  in sidebar order.
- **Explore by topic** on Home lists every section and its pages.
- **Recently viewed** in the sidebar (kept only in your own browser).
- **Phone tab bar** at the bottom on small screens: Today, Stocks, Market,
  Options and Search. Each button opens the menu at that section.
- **Click any ticker** anywhere on the site to open its full stock report.
- **Pin** pages you use often to the top of the sidebar.
- **Split view**: the two-column button next to the light/dark switch puts two
  pages side by side (stacked on phones). Each side has its own page picker;
  drag the divider to resize, use **Swap** to trade sides, or **Full page** to
  go back to one page. Split view stays on until you close it.
- **Export (owners only)**: the download-arrow button beside split view
  appears only when an owner is signed in. Pick what to export (the whole
  page, the Top picks cards or just the actionable ones, an opened pick in its
  Recommendation or Grade view, a track-record panel, a table or a section)
  and save it as an image (PNG, copy or share), a PDF, a print, or as data
  (CSV, Excel, JSON, copied table). Pages that draw cards export the data
  file behind the page. It all runs in your browser; no AI or extra cost.

## Reading the charts and numbers

- Green means up and red means down, and every move also carries a ▲ or ▼
  arrow so it reads without colour.
- Sparklines have a soft fill under the line; price charts use round gridline
  values ($200, $210, …).
- Hover or tap any chart for the exact value; on most time-series charts you
  can drag across to measure a change.
- Tables sort by clicking a column header; the Sort menu next to a list always
  takes priority over an earlier header click. Sort, filter and layout choices
  are remembered per device ("Reset saved sorts and views" at the foot of the
  sidebar clears them).
- Each page shows when its data was last updated. A **Stale** tag means the
  data is older than it should be.

## The stock report

Clicking a ticker opens its report (the Grade tab), led by the price chart:

- **Setup**: trend, moving averages, support and resistance, RSI, MACD and
  volume, each with a plain-English label.
- **Contract grade**: pick an expiration and strike (or paste a quote from
  your broker) for a Good / Mixed / Poor read with Greeks, breakeven and
  spread cost.
- **Fundamentals**, **Implied vol** and **News** (an AI-written news take with
  a sentiment tag).
- A live spot price while the market is open, from `/api/quote`.

## How it updates

`.github/workflows/daily.yml` runs `node scripts/build.mjs` on ET-aware
schedules triggered from cron-job.org:

- **08:30 ET weekdays**: pre-market Brief only.
- **09:00 and 19:00 ET weekdays**: earnings-call summaries only.
- **10:00, 11:00, 13:30, 15:30 and 16:10 ET weekdays**: full builds.
- **11:00 and 15:30 ET weekdays**: the Owner decision desks recompute; other
  builds carry them forward.
- **11:00, 13:30 and 16:10 ET weekdays**: Brief refreshes.
- **Friday 11:30 ET**: weekly Alt Data (search trends, memory and GPU prices).

Hourly scans add unusual options flow, volume flags and the heatmap. Data
files live in a private store and are served through `/api/data/*`; the build
commits only the rendered `index.html`, `app.js` and `styles.css`, and that
commit triggers the Vercel deploy. If too few tickers come back from a build,
the run fails and the previous good build keeps serving. The "When data
updates" page on the site lists the full schedule.

## AI insights

GitHub Actions generates the site’s AI insights. Gemini is the default. In Claude mode, Haiku 5.5 handles ticker news, fundamentals, signals, Leadership filing extraction, earnings-season summaries and catalyst searches. Sonnet 5.6 writes market briefs (`AI_BRIEFS_SONNET56` off in Owner Settings puts them back on Sonnet 5.5). Sonnet 5.5 writes the earnings-call summaries (`AI_CALLS_SONNET56` on moves them to 5.6), the narratives (`AI_STORIES_SONNET56`, the same) and the final Top Picks theses.

1. Add a fresh `ANTHROPIC_API_KEY` in the repository’s **Settings → Secrets and variables → Actions → Secrets**. For an organization-scoped key, also set the Actions variable `ANTHROPIC_WORKSPACE_ID` to the workspace that will run the requests.
2. Run **Claude live verification** from Actions to check the key, the Claude models, grounded search, and transcript batching with synthetic inputs. Select **verify_fallback** to check a Claude brief and a live Gemini failover.
3. For an 8:30 a.m. ET pre-market brief pilot, set the Actions variable `PREMARKET_AI_PROVIDER=claude`. The job logs show the model, tokens and estimated cost. The published brief records the model that wrote it.
4. To enable Claude for all scheduled AI insights, set the Actions variable `AI_PROVIDER=claude` and clear the pilot override. To switch back to Gemini, clear both variables or set both to `gemini` and keep the Gemini secret in place.

Set the Actions variable `AI_GEMINI_FALLBACK=1` to enable automatic failover in Claude mode. Keep `GEMINI_API_KEY` in Actions Secrets. Rate limits, provider or account failures, and connection failures can retry on Gemini 3.1 Flash-Lite or Gemini 3.6 Flash within the existing call budget. If the Claude key is missing, new requests start on Gemini. Content refusals and local budget stops follow the existing behavior. Pending transcript batches always use their original provider.

Claude defaults to 30 requests per minute. Set `CLAUDE_RPM` within your workspace’s request and token limits. Both providers share the daily token and call caps. Transcript jobs use the selected provider’s batch API by default. Keep both keys available while a pending batch from the previous provider finishes. For fresh catalyst research, enable web search in the Anthropic workspace. Each Claude research request can run up to three searches, and the grader accepts only research responses with cited sources. When fresh AI output is unavailable, the site can use previously generated results and deterministic analysis.

## Project layout

- `scripts/build.mjs`: the bake (Yahoo chains and history, technicals,
  AI news takes and themes, every data file).
- `scripts/render/`: the page templates. `index.html`, `app.js` and
  `styles.css` are generated from these; never edit the generated files.
  - `site-map.mjs`: the one list of sidebar sections, page names, older names
    and one-line page summaries. The sidebar, page headers, Home tiles, phone
    tab bar and search all read it.
  - `html.mjs`, `app-js.mjs`, `styles-css.mjs`: page shell, browser code and
    styles.
  - `wayfinding-js.mjs` / `wayfinding-css.mjs`: page headers, Previous / Next,
    Explore by topic, Recently viewed, phone tab bar.
  - `data-display-css.mjs`: the shared chart and number styling.
  - `split-view-js.mjs` / `split-view-css.mjs`: split view (two pages side
    by side, each loaded with `?embed=1`).
  - `export-js.mjs` / `export-css.mjs`: the Owner-only Export menu
    (`js/vendor/html-to-image-1.11.11.js`, MIT, draws the pictures).
  - `views-client.mjs`: shared sorting, Cards / Table switch and compare tray.
  - `docs.mjs`: the Options guide, Chart patterns, Privacy and Terms pages.
- `api/`: Vercel functions (live quotes and chains, the gated data reader,
  Owner sign-in).
- `lib/`: shared helpers used by the build and the API.
- `scripts/*-smoke.mjs`: test scripts (`npm run test:render`,
  `npm run test:site-map`, and the others listed in `package.json`).

See `CLAUDE.md` for the full architecture notes.

## Running locally

```bash
npm install

# Re-render index.html / app.js / styles.css from an existing data/ folder
# (no Yahoo, no Gemini). Use this after changing anything in scripts/render/.
node scripts/regen-static.mjs

# Full rebuild (fetches from Yahoo; the selected provider’s key is optional).
node scripts/build.mjs

# Serve the static site...
python3 -m http.server 8000
# ...or the full stack, including /api/quote
npx vercel dev
```

Requires Node 20+. With the private data store enabled, run
`node scripts/sync-data.mjs pull` first to hydrate `data/`.

## Deployment

Mingstreet Stocks builds from the repository root. A push to `main` deploys
the Stocks project. See [private data and sign-in](docs/private-data-migration.md).

[Stocks](https://mingstreet.app) and [Sports](https://mingstreet-sports.vercel.app) use separate Vercel projects, private Blob stores and R2 buckets.
Build it locally with `npm run build:sports` and check both sites with
`npm run test:sites`. Follow the [Sports deployment guide](docs/sports-deployment.md)
for private storage, Discord role verification, scheduled jobs and recovery.

The Supabase portfolio feature (`js/portfolio.js`, `api/portfolio-review.js`,
`supabase/schema.sql`) is dormant: the code is kept but no page loads it.

## Disclaimer

For information only. Not investment advice. Analysis is AI-generated or
algorithmic and may be wrong; verify independently.
