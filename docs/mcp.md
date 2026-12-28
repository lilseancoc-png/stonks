# Mingstreet MCP server

Mingstreet exposes its research to AI apps (ChatGPT, Claude, Claude Code, Cursor, the MCP Inspector, or any
other MCP client) at two addresses:

```
https://mingstreet.app/mcp          stocks, options, the paper book and every site page
https://mingstreet.app/mcp/sports   the Owner Sports tools (NBA, NFL, MLB, soccer)
```

Since 2026-12-23 the 28 `sports_*` tools, their two prompts and the game-day card live only at `/mcp/sports`,
so an app that connects for stocks no longer loads about 70 KB of Sports tool descriptions (the full list was
about 141 KB, Sports a little over half of it). Add each address as its own connector. One Discord sign-in
works for both: the token's audience is `<origin>/mcp` either way. Owner Settings → Live site → **MCP Sports
on its own address** (`MCP_SPLIT_SPORTS`, on) turned off puts the Sports tools back on `/mcp` as well;
`/mcp/sports` keeps working either way. A Sports tool called at `/mcp` answers "Unknown tool here: … is on the
Sports server at …/mcp/sports" (and the other way round), but only to a caller who may use that tool.

It is **read-only**, makes **zero AI calls**, and is **Owner-only by default**. The AI app signs in with the
same Discord owner role as the site's Owner login. Code: `lib/mcp/`. Tests: `node scripts/mcp-smoke.mjs` and
`node scripts/sports-mcp-smoke.mjs`.

"Works with any AI app" means any MCP client can connect and sign in, not that anyone can: every client still
goes through the Discord owner check. The server speaks every published MCP protocol version, accepts public
(PKCE-only) and confidential (client secret) OAuth clients, answers OAuth and OpenID discovery at the paths
clients try, accepts browser-based clients from any https origin (auth is a bearer token, never a cookie), and
offers `search`/`fetch` for apps that only use those two tools.

## Connect

The same addresses work everywhere: `https://mingstreet.app/mcp` and, for Sports, `https://mingstreet.app/mcp/sports`
(add it the same way, as a second connector, e.g. named `mingstreet-sports`). Pick the way your app supports.

### 1. Remote connector with sign-in (most apps, recommended)

No key needed. The app opens a Mingstreet consent page, then Discord; it registers itself (dynamic client
registration) and refreshes its own sign-in.

| App | Where |
|---|---|
| **ChatGPT** (web, desktop, scheduled tasks) | Settings → Apps & Connectors → Advanced → turn on Developer mode, then Create. URL above, authentication **OAuth**. Deep research and API connectors use the same URL and call `search` / `fetch` |
| **Claude** (claude.ai, desktop, mobile) | Settings → Connectors → Add custom connector → URL above. Leave client ID and secret blank |
| **Claude Code** | `claude mcp add --transport http mingstreet https://mingstreet.app/mcp`, then `/mcp` → Authenticate |
| **Cursor** | `~/.cursor/mcp.json`: `{"mcpServers": {"mingstreet": {"url": "https://mingstreet.app/mcp"}}}` |
| **VS Code (Copilot agent mode)** | `.vscode/mcp.json`: `{"servers": {"mingstreet": {"type": "http", "url": "https://mingstreet.app/mcp"}}}` |
| **Gemini CLI** | `~/.gemini/settings.json`: `{"mcpServers": {"mingstreet": {"httpUrl": "https://mingstreet.app/mcp"}}}`, then `/mcp auth mingstreet` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json`: `{"mcpServers": {"mingstreet": {"serverUrl": "https://mingstreet.app/mcp"}}}` |
| **Le Chat (Mistral), Copilot Studio, the MCP Inspector, others** | Add a remote / HTTP (Streamable HTTP) MCP server with the URL above and OAuth. Clients that ask for a client secret get one at registration (`client_secret_post` or `client_secret_basic`) |

After a server update that adds tools, refresh or reconnect the connector so the app re-reads the tool list.

### Prompts (2026-12-22)

The server offers ten ready-made asks (`prompts/list`; `lib/mcp/prompts.mjs`), which apps show as slash commands or
a prompt menu. A prompt is only text: it names the tools to call, in order, and what to report. It runs nothing,
reads nothing and costs nothing; your app's model then calls the tools as usual. A prompt is listed only when every
tool it names is in your tool list, so signed-out callers see only the public ones and a switched-off section
(`SPORTS_ENABLED=0`, `MCP_POSITION_EVAL=0`, `MCP_BOOK_EXPOSURE=0`) hides its prompts too. The two Sports prompts are
listed at `/mcp/sports`, with the Sports tools (2026-12-23).

| Prompt | Who | Arguments | Tools it names |
|---|---|---|---|
| `check_stock` | everyone | symbol | get_price_history, get_earnings_setup, get_event_risk, get_option_chain |
| `price_options_idea` | everyone | symbol, view (up / down / flat), by_date | get_option_chain, price_strategy, get_event_risk, get_earnings_setup |
| `compare_side_by_side` | everyone | symbols (2 to 6) | compare_stocks, get_event_risk |
| `morning_desk` | Owner | none | whats_changed_for_me, get_house_view, get_top_picks, get_event_desk, get_data_health |
| `why_no_picks` | Owner | none | get_near_misses, get_top_picks, get_house_view |
| `check_position` | Owner | symbol, kind, quantity, cost, strike, expiry | evaluate_position, get_event_risk, get_book_exposure |
| `book_risk` | Owner | none | get_book_exposure, stress_book |
| `stock_deep_dive` | Owner | symbol | get_stock, value_stock, get_earnings_setup, get_event_risk |
| `sports_slate` | Owner | sport | sports_game_day, sports_best_bets, sports_get_slate_news, sports_weather |
| `sports_check_entry` | Owner | sport, picks, payout | sports_find_players, sports_evaluate_entry, sports_compare_payouts |

`prompts/get` checks each argument before writing it into the text (tickers match the same rule as the tools, sport,
kind and view are fixed lists, dates are YYYY-MM-DD, free text is one line under 400 characters) and answers
`-32602` for a missing or bad argument, or for a prompt you can't see (the same answer as for one that doesn't
exist). `completion/complete` fills in sport, kind and view. Every prompt asks the model to report `as_of` and
`warnings`, and says it is research, not advice, and that nothing can be placed from here. The pick'em prompt never
makes up a payout.
The server version (`serverInfo.version` in `initialize` / `server/discover`, and the server card) ends in a short
hash of the whole tool, prompt and card catalog (`1.5.0+tools.<hash>`, `toolCatalogHash` in `lib/mcp/server.mjs`), so it changes
whenever a tool, prompt or card is added, removed or changed, and an app that caches the tool list by version re-reads it. The
server is stateless, so it never sends `list_changed` notifications (`listChanged: false`).
On the consent page, check the app name and the address it will return you to. Press **Continue with Discord**
only if you started the connection yourself.

### Answer cards (2026-12-22)

In chat apps that support the MCP Apps extension (`io.modelcontextprotocol/ui`), three answers come with a drawn card
(`lib/mcp/apps.mjs`, browser code `lib/mcp/app-cards-client.mjs`):

| Card | Tool | Who |
|---|---|---|
| `ui://mingstreet/price-chart.html` | get_price_history | everyone |
| `ui://mingstreet/position-check.html` | evaluate_position | Owner |
| `ui://mingstreet/game-day.html` | sports_game_day | Owner |

The tool's definition carries `_meta.ui.resourceUri` (and the older `ui/resourceUri`). The app reads the card once
(`resources/read`, `text/html;profile=mcp-app`), draws it in a sandboxed frame and hands it the tool's normal result.
The card holds no data, only drawing code, so it can never show more than the answer the model reads. It declares
no outside domains (the default MCP Apps content policy: no network), makes no request, calls no tool, opens no link
and writes every value as text. Apps without the extension ignore `_meta` and keep the text answer. A card is listed
and readable only when its tool is in your tool list, so Owner cards never reach a signed-out caller (a hidden card
answers `-32002` like one that doesn't exist). Owner Settings → Live site → **MCP answer cards** (`MCP_APPS=0`) drops
the cards and links and keeps the text answers. Browser test: `node scripts/mcp-apps-browser.mjs` (needs Playwright;
a test page plays the chat app).

### 2. Desktop apps that only run local (stdio) servers

Use the `mcp-remote` bridge, which runs on your computer, speaks stdio to the app and does the sign-in in your
browser. For example in Claude Desktop's `claude_desktop_config.json` (or any app with a `command` / `args`
server entry):

```json
{ "mcpServers": { "mingstreet": { "command": "npx", "args": ["-y", "mcp-remote", "https://mingstreet.app/mcp"] } } }
```

### 3. Owner key, for scripts and apps without OAuth (off unless turned on)

For GitHub Actions, API-based agents (OpenAI Responses API `mcp` tool, Anthropic Messages API MCP connector,
Gemini SDK), n8n and similar, which can send a header but can't open a sign-in page. LilSean sets
`MCP_OWNER_KEY` in the Vercel env to a random value of 32+ characters (`openssl rand -hex 32`), using only
letters, digits and `. _ ~ + / = -` (the characters a bearer token may hold); unset means off. The client sends it as a bearer token:

```
Authorization: Bearer <MCP_OWNER_KEY>
```

- OpenAI Responses API: `{"type": "mcp", "server_label": "mingstreet", "server_url": "https://mingstreet.app/mcp", "authorization": "<key>", "require_approval": "never"}`
- Anthropic Messages API: `"mcp_servers": [{"type": "url", "url": "https://mingstreet.app/mcp", "name": "mingstreet", "authorization_token": "<key>"}]`
- Claude Code / Cursor / VS Code / Gemini CLI: add `headers: {"Authorization": "Bearer <key>"}` to the entries above
- Plain HTTPS: `curl -s https://mingstreet.app/mcp -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`

The key is the Owner (all Owner tools, same read-only rules), skips Discord, and never expires on its own:
anyone holding it reads Owner research. Keep it in a secret store, never in a repo or a prompt. To revoke it,
change or delete `MCP_OWNER_KEY` (`MCP_TOKEN_VERSION` revokes sign-in tokens only, not the key; `MCP_ENABLED=0`
and the Owner Settings MCP switch turn off both). Calls made with it are logged as `who: "owner-key"`. A key under 32 characters
never works. Comparison is constant-time (`ownerKeyMatches` in `lib/mcp/oauth.mjs`).

### Finding the server

- `https://mingstreet.app/.well-known/mcp.json` (also `/.well-known/mcp/server-card.json`): a public server card
  with the endpoint, transport, protocol versions and how to sign in. It names no tools.
- The card lists the Sports address under `related` (with its own protected-resource metadata URL).
- Opening `https://mingstreet.app/mcp` or `/mcp/sports` in a browser shows a short "add this to your AI app"
  page that names the other address.
- `401` replies carry `WWW-Authenticate` with the protected-resource metadata URL, which is how MCP clients
  find the sign-in.

### If an app won't connect or call tools

- **"Couldn't connect" / sign-in loop**: remove the connector and add it again; the sign-in starts fresh.
- **Tools missing after an update**: refresh or reconnect the connector (apps cache the tool list).
- **ChatGPT shows the connector but never calls it**: Developer mode must be on for custom connectors, and in a
  chat or task the connector has to be enabled for that conversation. Naming a tool (start with `list_features`)
  in the prompt helps.
- **A tool returns `INVALID_INPUT`**: the message lists the allowed arguments; the model usually retries with
  them.

## Tools

| Tool | Access | What it reads |
|---|---|---|
| `list_features` | any | Site catalog (`lib/site-catalog/site-catalog.mjs`), which tool reads each page, covered symbols |
| `get_feature` | per feature | The saved payload behind a page (`lib/site-catalog/feature-sources.mjs`), trimmed; `ticker`/`path`/`max_items` narrow it (`path` takes negative indexes, `entries.-1` is the last row). `dataset` reads a page's other files (`FEATURE_DATASETS` in `lib/mcp/tools.mjs`, listed per page by `list_features` with a note for the non-obvious ones): histories and logs, the Owner Lab files (`quant` → `evidence`, `outcomes`, `regime-lab`, `loop`, `labs`, `history`, `source-health`), `crowd` → `owner`, `prediction-markets` → `owner` (the odds tests whole), `history-rhymes` → `owner` (each stock's buildout role and model default chance), `pattern-lab` → `engines-history` and `engines` → `history` (the 1971-2026 engine history test, aggregates only, with today's market cell and regime fit), `leaps` → `paper`, `bonds-usd` → `auctions`, `unified-signal-engine` → `link-map`, the Owner Top Picks files (`picks` → `open`, `raw`, `runs`, `mode`; `grade` → `auto-picks`), per-stock files (`calls` → `transcript`, `iv-trend` → `iv-history`, `grade` → `fundamentals-history`) that need `ticker`, and per-day files (`picks` → `runs`, `past-day` → `picks-run`, the Top Picks run archive) that take `date` and default to the newest saved day in the last 8 |
| `get_stock` | owner | `<SYMBOL>.json`: compact sections by default, named `sections` on request; plus `chart_read` (2026-12-04, from `technicals.ta`: the one-line read, trend votes, ADX, the 100-session regression line, volume, momentum, the Fibonacci leg, support / resistance zones, pivots, candle patterns; code only, `lib/technical-analysis.mjs`), `company_credit` (the company's own bond spread over Treasuries, its 5/20/60-session change, trend against the market, distress level, ratings with agency and date, rating news, and a CDS note: single-name CDS is paid data, so `cds` is always null; `CREDIT_DISTRESS` / `CREDIT_WARNING` in `warnings`, and since 2026-12-26 `RATING_NEWS` when an upgrade or downgrade in the news is newer than the rating shown; docs/company-credit.md) and `credit_read` from `history-rhymes-owner.json` when the stock has one (buildout role, Merton model five-year default chance and spread, flags, press CDS quotes; a model, not a market quote; `stale: true` when the newest build could not rebuild the file); plus `filing_flags` and `largest_customers` (2026-12-22, `lib/filing-flags.mjs`, `lib/customer-concentration.mjs`; warning `FILING_RED_FLAG`) |
| `get_price_history` | any | `priceSeries` (daily, ≤252) or `intradaySeries` (30m) from `<SYMBOL>.json` |
| `get_option_chain` | any | `chains` from `<SYMBOL>.json` (the last build's Yahoo chain): every saved expiration, then one expiry's calls and/or puts nearest spot with bid, ask, mid, last, IV, OI, volume and moneyness. Default expiry is the first at least 7 days out |
| `get_stock_grades` | owner | `grades.json`, flattened and sortable |
| `get_live_quotes` | any | Live Yahoo quotes (`lib/yahoo.mjs`), ≤10 covered symbols; a symbol it cannot quote (an index such as `^VIX`, a name outside coverage) gets an error on its own row instead of failing the batch (`NOT_QUOTED`), and a bid / ask whose middle sits 1%+ from the last price is left out with a `book_note` (`STALE_BOOK`; the Webull mirror's `yahooBookOff` rule) |
| `get_top_picks` | owner | `approvedTopPicks()`, the same answer as the Top Picks tab, as compact rows (side, scores, AI grade, contract, entry, market approval, macro fit, invalidators), the market check, and the names each gate turned away, plus `owner_controls` (stop, avoided, closing, watched, catalysts, risk dial; a `NEW_TRADES_STOPPED` warning first when stopped). `symbol` returns that one pick in full |
| `get_near_misses` | owner | "Why no picks today": the names that came closest in the last run and the first rule that stopped each (`lib/no-picks.mjs` over `rosterMeta.turnedAway`, the approved roster as in `get_top_picks`, topped up from `grades.json` under the score bar), plus how many names each rule stopped |
| `value_stock` | owner | (Since 2026-12-22 also `expectations_gap`, `option_implied_odds` and, in the umbrella, `policy_ladder`.) `valuation-lab.json` (`lib/valuation-lab.mjs`, the Valuation lab page's code): one stock valued eight ways (DCF, earnings path, peer multiples, own-history multiples, PEG, rate-justified earnings power, book value plus excess returns, street target) and blended, against the market price; optional `inputs` (rates, risk premium, beta, growth, margins, exit P/E, peer premium, fair PEG, S&P 500, dollar, oil, tax change, tariffs, lost foreign sales, party tilt, recession odds), `weights` and `scenario` (one of 28 environments, listed in the result); returns what today's price implies, the top drivers, a rate × growth grid, a range of outcomes, the options' one-year range, the story (last year vs analysts vs our forecast vs the price, what the analysts or the model may be missing) and the plain-English gap read; `why_priced_here` (since 2026-12-01, `lib/price-explain.mjs`): the move split into market, peer group and its own over a week, a month, three months, since the last report and a year, and the factors under four lenses (fundamental; options, flows and positioning; technical; news and sentiment) with up / down / context, evidence, source and blind spots; `data_holes`: inputs missing across covered names and data the site does not collect, with free sources; since 2026-12-22 also `outside_view` (the growth the price needs against how often companies growing as fast delivered it), `filing_flags` and `largest_customers`. Since 2026-12-26 a long answer is shortened to fit one read (`fitResults`: data holes, scenarios and the lens text first, never a modeled value, input or range; a `TRIMMED` warning names the parts) and `sections` keeps a part whole |
| `get_journal` | owner | The Owners' intuition journal (`_stonks/journal/v1/entries.json` through `journalReadOnlyStore`, which can read nothing else; `lib/mcp/journal-tools.mjs`): entries newest first with the time written, author, text, tags, the call (subject, direction, target, by-date, confidence), the price and market when written, evidence picked from site pages (pictures listed, not sent), the result and an `open_on_site` link; filters `id`, `query`, `author`, `symbol`, `tag`, `direction`, `outcome` (`open` = a call not yet marked), `since` / `until`, `limit` ≤ 100, `include_history`. Hidden when Owner Settings turns `JOURNAL_ENABLED` off |
| `get_book_exposure` | owner | The Webull paper book as one position (2026-11-25, `lib/mcp/book-tools.mjs`): every open Top Picks (`picks-accuracy.json`) and engine (`engines.json`) trade at the size the Webull paper account holds, sized and priced by the Open picks Book risk panel's own code (`lib/book-risk.mjs` `positionOf` / `greeksOf` / `analyze` / `bySymbol`). `book`: trades, net delta $, S&P 500 $ (one-year beta to SPY from `market-days.json`) and its SPY-share equivalent, gross delta $, decay per day and per week, $ per volatility point, value, a 1-in-20 bad day, `opposite_bets` count and symbols; `by_engine` (made_by, trades, net delta $, S&P 500 $, decay); `by_stock` (net delta $, beta, S&P 500 $, decay, `opposite_bets` {nets, long_by, short_by, cancelled_usd} where one trade is long the stock and another short, and each trade's `trade_id`, made_by, kind, size, `size_from` held / pending / not-sent / record, delta $); `left_out` (missed, not bought, closed, shared). Filters `symbol`, `opposite_bets_only`. Sizes come from `bookSizesReader` (`lib/mcp/read-only-store.mjs`), which opens the ledger on the server and returns only `state`, `fillOutcome` and the quantity fields per trade ID (Owner-approved narrow exception, 2026-11-25). Prices are the last saved marks (else the build's spot from `heatmap.json`), the rate is the build's (`rfr-history.json`), and an opposite bet needs the smaller side to be $250+ and a tenth of the larger. `owner` (2026-11-30, only when the Owner holds hand trades from the My trades record): those trades measured alone by `ownerBlock`, with the engines' delta $ on the same stock and `against_engines`; never counted in `book`, `by_engine` or `by_stock` (`bookSizesReader.ownerOpen` hands over only ids, symbols, legs, signed units and labels). Hidden when Owner Settings turns `MCP_BOOK_EXPOSURE` off |
| `evaluate_position` | owner | "Should I hold, trim or exit?" for one call, put or stock the Owner holds (2026-12-02, `lib/mcp/position-tools.mjs`, math in `lib/position-eval.mjs`). Inputs: `symbol`, `kind` (call / put / shares), `quantity`, `cost` (per-share price paid), `strike` + `expiry` for options, optional `opened`, `live` (default true), `target_pct` / `stop_pct` / `time_stop_days` (defaults +50% / -50% / 21 days before expiry), `view_price` + `view_date` (your own target), `prices` (up to 12) and `dates` (up to 6) for the grid. Returns `position` (mid / bid / ask, P/L at the mid and at the bid, spread, IV from the mid), `greeks` per contract and for the position in dollars (delta, theta a day and a week, vega, gamma), `odds` (breakeven on your cost and for a new buyer, market chance of finishing in the money and past each breakeven, touch, one-standard-deviation range), `scenarios` (price x date grid of value and P/L), `exit_plan` (target, stop, time stop on a trading day before expiry or the session before earnings, with the stock price for each), `expected_value` (hold to the plan or to expiry vs selling now at the bid under no edge, Mingstreet's 10-session forecast and your view; the forecast counts only once the self-improving loop has proven it), `alternatives` (sell, trim, roll out, roll to the money or up, verticals, a diagonal; covered call, protective put and collar for shares; priced from the saved chain with its `as_of`), `signals` (grade, Top Picks and its gates, engine views, forecast with its track record, valuation, credit, market tape, macro events before expiry), `context` (IV rank and band, earnings vs expiry, chart levels) and a points-based `verdict` (hold / trim / exit with reasons for and against). One live Yahoo contract or quote call (falls back to the saved chain or spot with a warning), no AI call, no store write. Research only, places nothing. Hidden when Owner Settings turns `MCP_POSITION_EVAL` off |
| `get_track_record` | owner | `readSiteRecord('picks-accuracy.json')`: stats, all-time stats, open trades and recent closes as compact rows (trade ID, contract, entry and model mark, P&L %), trade lines |
| `get_trade_instructions` | owner | `buildTradeInstructions` (`lib/trade-instructions.mjs`) over the live `picks-accuracy.json` (not the on-site wipe view) and the Owner controls: every Top Picks open and every close of the last 7 days as order-ready fields for an agent that places trades with its own broker connector (closes first: the record's, newest first, then expiry exits; then opens). The record holds a contract until it expires, so an open trade also gets a CLOSE with `reason` `expiry_exit` from two trading sessions before its expiration (the Webull mirror's rule, `expiryControl`; `exit_from` is that date and `act_by` the expiry session's close; past the known calendar, from 3 days out), with the same `trade_id` as its OPEN; `since` never hides one. Each has `kind` (OPEN / CLOSE), `trade_id`, `action` (`buy_to_open`, `sell_to_open`, `sell_to_close`, `buy_to_close`, `none` for an expired contract), `symbol`, `structure` (single / debit_vertical / credit_vertical), `option_type`, `expiry`, `strike` or `long_strike` / `short_strike`, `occ_symbol` (singles), `legs` with their own OCC symbols and sides as this instruction trades them (an OPEN in opening direction, a CLOSE reversed), `quantity` 1, `order_type` limit, `price` (`engine` = Mingstreet's per-share model price, `start`, `worst` and `worst_is` max for buys / min for sells, 5% from the engine price, on a step valid for every option: $0.05 under $3, $0.10 from $3), `if_unfilled` (`skip` for opens; closes step to the bid, or ask for a buyback, before the close), `act_by` (an OPEN is valid until its own session's close, 16:00 or 13:00 ET; a CLOSE has none), `days_to_expiry`, `expiry_warning`, and `agent_placeable` with `blocked_by` codes (`multi_leg`, `expired`, `reopened` (a CLOSE whose contract a newer Top Picks trade bought again, so closing would sell that trade), `expires_soon` under 3 days or inside the expiry exit, `act_by_passed`, `session_unknown`, `feed_stale`, `run_in_progress`, `new_trades_stopped`, `owner_closing`, `owner_avoid`, `never_trade`, `shares_only`, `no_price`). The top level carries `feed` (`fresh` / `run_in_progress` / `missed` / `unknown` for the latest 11:00 or 15:30 ET slot, `check_again_at`, `next_run_at`), `rules` (codes), `counts`. Filters `kind`, `since`, `placeable_only`. Every string is a code, date, symbol or ID (the smoke test checks there is no prose). Top Picks only. The same JSON is the picks feed's `&format=json` |
| `stress_book` | owner | The same paper book as `get_book_exposure` (2026-12-02, `lib/mcp/book-tools.mjs`) under a market move: a grid of S&P 500 moves (-20%, -10%, -5%, -2%, +2%, +5%) with implied volatility rising 1 point per 1% fall and easing 0.5 per 1% rise, your own move (`spy_move_pct`, `iv_change_points`, `days_forward`), the Book risk panel's past sell-off replays (`replays`, `lib/book-risk-crashes.mjs`), and the loss by engine and the `worst` trades. Every trade is repriced by the Book risk panel's own code (`pnlOf`, `replay`); stock moves are SPY's times each name's one-year beta. Hidden with `MCP_BOOK_EXPOSURE` off |
| `get_event_desk` | owner | (Since 2026-12-22 also `kind: "company"` cards: hearings, federal rules, filing deadlines, court and other dated events for held, Top Picks and watched names, each with the move the options hold through the date.) The event desk (2026-12-03, event desk build C, `lib/event-desk.mjs` cards, `lib/mcp/book-tools.mjs` tool): a card for each Fed decision, CPI, jobs report and core PCE in the next two weeks and for the earnings of every stock Top Picks or an engine holds or Top Picks names, from `event-desk.json`: the market's guess (Kalshi middle and central 80% range, Fed cut / hike odds), past S&P 500 release-day moves (Pattern lab) and recent releases with their surprise, or the implied move against the stock's past prints with beat / miss reactions and the median IV drop; scenarios (typical and big moves) with the paper book's dollars per scenario at read time (`bookEffect`: stress_book's `pnlOf` and IV rule for macro, only that stock with the IV drop for earnings), by engine and the `worst` trades; the optional written read; and the event journal (what the desk said before, what happened after) with `journal_summary`. `suggestions` (build D, `lib/event-suggest.mjs`): the live defined-risk ideas (protect with bought puts, capped premium sale, cheap shown only, stand aside, a SPY reaction trade in shares or a bought option) with legs or shares, cost, worst loss, exit time, `vehicleWhy`, `visibility`, the Owner's approve / skip, `engineTrade` (the paper trade the Earnings or Macro engine made from it, since 2026-12-04), `engine_mode` (`ENGINES_EVENT_DESK`) and each kind's scored `record` (`byVehicle`); the tool itself places nothing. Filters `kind`, `symbol`, `days`, `book`, `journal`. With `MCP_BOOK_EXPOSURE` off the cards come without dollars (`BOOK_OFF`); the tool stays listed |
| `get_storylines` | owner | Company storylines (2026-12-22, `lib/mcp/storyline-tools.mjs` over `news-storylines.json`, docs/news-pipeline.md section 6): one running story per company with its status (escalating, developing, settled), since 2026-12-26 what that status rests on (`status_why`) and which way the newest story points (`latest_direction`, `direction` on each item), severity (1 minor, 2 serious, 3 major) and threads by subject, plus, for the ones Sonnet has read, a summary, the figures being argued over with who said them and the exact quote, and the next dates; also the older facts newer news has overturned, any facts kept out of the news paragraph because only stored Alpaca stories report them (`kept_out_of_paragraph`, empty while `NEWS_STORIES_IN_TEXT` is on, the default), and the record so far. `symbol` gives one company in full; without it the open stories of severity 2 and up, worst first (`status`, `min_severity`, `limit`). A symbol with nothing says `NONE`; a file over 36 hours old says `STALE` |
| `get_house_view` | owner | One read of the whole desk (2026-12-02, `lib/mcp/stock-more-tools.mjs`): the Owner brief's headline, priorities, top findings and scenarios (`owner-market-brief.json`), the market tape, the market-risk reads (Bottom tracker verdict, Quant labs fall and recovery odds, both Booms & busts stages), the open book by side (Top Picks and engines), Owner controls, the Top Picks market mode and the engine data checks; files it could not read are listed in `missing` |
| `scan_options` | any | `iv-trending.json` as a screener: IV band, tier, percentile and 5-day change ranges, earnings within / not within N days, sector; sorted by percentile, z, 5-day change, score, implied move or IV. The Owner also gets each name's grade |
| `get_event_risk` | any | What could move named stocks in the next `days` (default 10): the next report with implied and past moves (`earnings-week.json`, `calendar.json`), company calendar events, macro releases at or above `macro_importance`, and linked prediction lines (`prediction-odds.json` `bySymbol`). With no symbols the Owner gets the open book; anyone else gets the market calendar and the reports ahead. The Owner also gets big news waiting for review (`news-events.json`) and how often the news read called a story's direction right, with the big moves it missed (`news_read_score`) |
| `price_strategy` | any | Prices a 1-4 leg option or stock strategy on the saved chain (calls, puts, shares; buy or sell; mid or natural fills): net debit or credit, position greeks in dollars, max profit and loss at the first expiry (or unlimited), breakevens, the log-normal chance of profit at the legs' IV, P/L by move, and the value after `days_forward` with an `iv_change_points` shift. Black-Scholes from `lib/greeks.mjs`, the build's rate from `rfr-history.json`. No live call |
| `get_earnings_setup` | any | One stock's next report: date and session (since 2026-12-26 `other_dates` and a `DATE_DISAGREES` warning when the Calendar's row or, for the Owner, tastytrade names another day), implied move vs its past moves, how often it beat the implied move and EPS (from `earningsHx`), the pre-report run-in, the season so far and the last call (`earnings-calls.json` `calls[SYM]`: quarter, date, headline, tones, EPS verdict; summary points and the guidance table from `transcript-<SYM>.json`). The Owner also gets the Top Picks event plan (`earnings-week-plan.json`), the Earnings Forecast (with what currencies add or take, since 2026-12-28) and Kalshi's open contracts on the results (`earnings-odds.json`: middle, likely range, analysts, a week ago, thin or not) |
| `compare_stocks` | any | Two to six covered stocks side by side: price, moves, 50/200-day trend, 52-week range, market value and relative volume (`wide-tier.json`), the main fundamentals, RSI, IV and its band, the next report. The Owner also gets each grade and the Valuation lab's blended value and gap |
| `screen_wide` | any | The wide tier (S&P 500 + Nasdaq-100, `wide-tier.json`) as a screener: sector, industry, market value, relative volume, a return over 1w / 1m / 3m / 1y / YTD, trend (above or below the 50 or 200-day, golden or death cross), distance from the 52-week high or low, earnings within N days, covered only; with today's breadth and the worth-a-look list |
| `whats_changed_for_me` | owner | What changed since `since` (default 24 hours, up to 14 days): Top Picks and engine trades opened and closed, grade moves of `min_grade_move`+ points (default 2) and every move on a held name (`grades-history.json`), news flags on open trades (`news-positions.json`), Owner control changes, and the brief's own change list. A trade the Webull paper account never bought is marked "not at Webull" (since 2026-12-26; trade IDs saved by each market-day build, `notAtWebullIds`; it still counts; off with `MCP_BOOK_EXPOSURE`) |
| `get_data_health` | owner | The Update Checker as a read: each outside feed's state (`source-health.json`), each desk the Owner brief reads with its age and whether it is past its stale time, the engine data checks, and the audit's open problems (`audit-report.json`); `problems_only` |
| `get_site_settings` | owner | Owner Settings as a read (`lib/owner-settings.mjs` `ownerSettingsView`): the settings changed from their default, pinned by a repo variable or turned off in Vercel (or `all`, by `tab`), when the bake last applied them and the recent change log. Read only; nothing is changed |
| `get_running_costs` | owner | The Running costs page as a read (`ai-cost-history.json`, the one file in `NOT_SERVED_KEYS` a dedicated tool reads): AI spend today (US Eastern day) by provider, model and job, the average per trading day (last 10 trading days), the 7 and 30 calendar-day averages, this month so far against the month's budget (daily budget × trading days) and at this pace (the page's own projection, trading-day and closed-day run rates), the last 14 days, a `NO_BILL` warning while no Anthropic bill has been read, against the Owners' daily budget, plus the Anthropic bill and the services list when the build kept them. Dollar amounts only; `ai-usage.json` stays unreadable |
| `get_news_archive` | owner | Alpaca's news archive (2026-12-10, `lib/mcp/alpaca-tools.mjs`, docs/alpaca.md): every story on the covered stocks from the Owner day files `alpaca-news-<date>.json` (2026-04-29 on, as far as the backfill has reached), newest first, by `symbol`, `from` / `to` (ET dates, last 3 days by default, 31 at most), `query` words over headline, summary and text, or one story by `id` + `date`; `full_text` adds each story's text (12 at most). Warnings `ARCHIVE_START`, `NOT_BACKFILLED`, `PARTIAL_DAY`, `STALE`, `RANGE_CUT`, `TEXT_CAPPED` |
| `get_market_movers` | owner | Alpaca's whole-market screeners from `alpaca.json`: the 50 most active stocks with the covered ones marked, gainers and losers at $5 and up (`raw` adds the unfiltered lists, mostly penny stocks), and stocks outside our coverage that were among the most active on several days (`busy_outside_coverage`). Context only |
| `get_corporate_actions` | owner | Alpaca's corporate actions on the covered stocks from `alpaca.json` (read once an ET day, 30 days back and 90 ahead): splits, reverse splits, spin-offs, mergers, name changes and dividends with ex, record, payable and effective dates, rates and a plain note; `symbol`, `type`, `from` / `to`, `dividends: false`. Upcoming first, nearest first, then the newest past ones. Context only |
| `get_prediction_markets` | any | `prediction-odds.json` (Kalshi and Polymarket, saved once per build; `lib/mcp/prediction-tools.mjs`): tracked contracts by `topic` (fed, macro, policy, politics, geopolitics, commodities, crypto, company, markets) with the chance, its 1/7/30-day move in points, volume, a `thin` mark and the covered stocks each could move (`if_yes` up / down / unknown and the link rule); `ticker`, `query` and `contract_id` (adds the 30-day daily line) narrow it; `view` `moves` (10-point daily jumps, last 14 days), `resolved` (last 30 days, with the chance before the result) or `releases` (the market's guess for the next CPI, jobs and Fed releases, and recent guess vs actual). Gauges: chances of a hike, a hold and a cut at the next Fed meeting (Kalshi, else Polymarket; `next_fed_meeting`, `next_fed_source`), policy churn, contracts that jumped today. A contract past its end date with no result saved yet is listed last with `awaiting_result` |
| `get_odds_reactions` | owner | `prediction-odds-owner.json`: per link rule and stock, the jump test (same day, next 1 and 3 days, the 3 days before), the daily lead / echo test and the run-up test, each with its held-out verdict; `view` `runup` (contracts closing within 90 days that are moving, with each linked stock's 10-day move), `alerts` (open Top Picks trades whose linked contract moved 5+ points in a day or 10+ in a week; helps / hurts only from a declared sign or one that passed a test, else `pending`), `moves` (each jump with the linked stocks' reactions), `releases` (stock moves on CPI / jobs / Fed surprises) and `shadow` (the `pmn` / `pmo` inputs logged beside each grade); `ticker` narrows every view |
| `get_ai_launches` | any | `ai-disruption.json` (the AI disruption launch log, `lib/mcp/ai-disruption-tools.mjs`): what the AI labs shipped, newest first, each with its capabilities, plans, availability, autonomy, customer-capture score (0-100), status (`auto` = rule-tagged, `confirmed` = checked by the Owner) and the companies it targets with how a hit reaches them; filters `lab`, `capability`, `company` (ticker or name), `status`, `since`, `query`, `limit`; `id` returns one launch with every target |
| `get_ai_capability_board` | any | `ai-disruption.json`: per capability, the best score each lab has shipped, the launch that set it and the score it replaced, launches per lab, and who sells that capability (core, add-on, adjacent); `capability` narrows to one |
| `get_ai_exposure` | any | `ai-disruption.json`: one company (`company`, ticker or name): what it sells that the labs ship, its defense, and the launches aimed at it in `days` (default 180) with how each could reach it; `MENTION_ONLY` warning for a company outside coverage. Descriptive only, no stock score |
| `sports_list_games` | owner | Owner Sports: today's and tomorrow's NBA, NFL, MLB or soccer games (soccer: each game's `league`) (`leagueView('board')`), in a chosen US time zone, with each game's spread and total and the team model's win chance (`team_win`) |
| `sports_find_players` | owner | Owner Sports: player search by name, for the ids the other Sports tools take |
| `sports_get_game` | owner | Owner Sports: one game, its teams and each team's recent players with averages per measure (`last5`, `last10`, `average`, …), each keyed by stat; main stats unless `stats` names others, combos included; each player's average against this opponent; `matchup` with both teams' records, scoring and what each defense allows by position (league ranks, 1 = fewest allowed) and the stored meetings `weather` (2026-12-11): the tracked game-window forecast, alerts, the weather-adjusted total and how both teams did in past weather games (`sports_weather` for more); switch `SPORTS_WEATHER`. |
| `sports_team_odds` | owner | Owner Sports: team vs team odds for one game (`game_id`, or `team` and `opponent`): the team game model's forecast (expected margin and total, win chances, the market line it started from), up to 12 `bets` priced (moneyline, spread, win by X, total, team total; chance, push, fair price and, with an American `price`, breakeven and expected return), the lines ladder, a win-by ladder `1+` to `30+` per team, both teams' numbers (against the spread, over / under, margins, rest, ratings with ranks, NBA pace) and the held-out check per kind of bet; NBA reads the books' live game lines (no-vig chances, `BOOK_DISAGREES`); `margin_bands` (each winning-margin band, the most likely result, 50% / 80% margin ranges), `ranges` (2026-12-11: margin, total and each team's score as sd and p10-p90, NFL key margins), `kalshi` (Kalshi's winner and win-by prices beside the model, `KALSHI_DISAGREES` at a 5-point gap, `KALSHI_STALE` after 18 hours), `venues` (since 2026-12-10: Kalshi, Polymarket US and Polymarket International main lines after fees beside the model, best price per bet, `value`, typed bets' `venue_prices`, `VENUE_STALE` / `VENUE_DISAGREES`; `signals`: each venue's volume, open interest, price path and money-moved / thin / line moves, warning `MONEY_MOVED`; `lib/sports/venue-games.mjs`, `venue-signals.mjs`; context only) and `live_record` (how frozen pre-game forecasts did after the finals) `weather` (2026-12-11): the tracked game-day weather (see `sports_weather`); warning `WEATHER`. |
| `sports_get_player` | owner | Owner Sports: game log, averages, next game and the stat model's forecast for it, the team's next five games (`upcoming`: opponent record, what its defense allows to the player's position, spread, total, win chance, the player's average against them), `splits` (home / away, role, team result, margin, rest, favored / underdog, season, opponent), the player's injury status (`availability`) and, for NBA, the sportsbooks' no-vig over chance at each posted line next to the model's (`book_lines`), each forecast's `sd`, `range_tested` (how often its 80% range held on held-out games) and `range_expected` (the chance the curve gave that range there) and `ranges` (2026-12-11: per stat his last-20 spread, steady / swingy tag and the 80% range's record; `sports_distribution` has the curves). Forecast `player_width` (2026-12-11, `sports-model-12`): his own width factor and, at a typed line, `here` (the factor used there), `over` and the league-width `league_over`; it moves the chance only a spread or more from his projection, for stats that passed (switch `SPORTS_PLAYER_WIDTH`). NFL / NBA `sleeper` (2026-12-10, `lib/sports/sleeper.mjs`): Sleeper's injury, practice and depth listing, fantasy adds / drops (24h), dated changes and `news_before_books` flags; warnings `SLEEPER_NEWS`, `NEWS_BEFORE_BOOKS`; switch `SPORTS_SLEEPER`. |
| `sports_evaluate_entry` | owner | Owner Sports: a 1-6 pick entry (player lines and game bets: `kind: team` with moneyline / spread / win_by / total / team_total; formats power, flex or parlay with each pick's `price` as American, decimal or cents) checked by the Pick Builder's own `evaluateEntry` (fair odds and edge per pick and for the entry, `hit_history` with 95% ranges, model chance, the sportsbooks' no-vig chance and its gap to the model, injury status, breakeven and breakeven per pick, joint chance including same-game links, expected value, and `evaluation.ev_check`: a negative_ev / unsure / positive_ev / unknown verdict with its reason, the return at the model's tested hit rates and the picks that drag the entry, repeated as a `NEGATIVE_EV` or `EV_UNSURE` warning; `evaluation.breakeven_multiplier`: the chance all picks hit, the breakeven multiplier 1 / that and a margin-of-safety multiplier, with or without a typed payout, repeated as a `BREAKEVEN` warning; `why` per pick, the inputs that help or hurt it; MLB starter / park / weather / batting order and the soccer posted lineup read live before a game; any catalog stat or combo, with a model chance only for modeled stats) plus `pick_builder_link`, a `?tab=sports-pick-builder&entry=` link that fills the entry on the site. Saves nothing |
| `sports_get_model_check` | owner | Owner Sports: the stat model's, the team game model's (`team_model`, per kind of bet) and the same-game links' check on later games, and the paper journal's totals and chance calibration. Per stat `player_width` (2026-12-11, `sports-model-12`): whether each player's own width is used at far lines, on which side, and its held-out score with and without (lines, Brier, gain, se) |
| `sports_get_prop_record` | owner | Owner Sports: the issued-props record (`propRecordView`, as on the Sports page): totals, win rate, splits by stat, basis, rank and closing-line move, and the newest picks (`recent`, `offset`) as compact rows with result and actual stat; `prop_id` returns one pick in full. `as_of` is the record's own save time Picks may carry `ai_note` (saved Haiku paragraph, 2026-12-10). |
| `sports_get_league_stats` | owner | Owner Sports: the Leaders view (per-game averages over the season, last 10 or last 5, sorted by any shown stat, `min_games` optional) or the Teams view, for one stored season; both take `team`, `limit` and `offset`. `missed` counts only games where the box score listed the player as not playing |
| `sports_get_board` | owner | Owner Sports (2026-12-02, `lib/mcp/sports-more-tools.mjs`): every current PrizePicks line for a slate (games within `hours`, default 36, at most 14) from the props board's own ranking (`rankGameProps`, every candidate kept), each with the model's chance and quality, the books' no-vig chance (`anchored` when no book posts the exact line), the gap in points, recent hit counts, `swing` (2026-12-11: steady or swingy over his last 50 with his team) and the rank score; `real_lines_trailing` marks a stat whose model trails a coin flip on real lines; sort and filter by stat, side, team, player, minimum chance NFL / NBA lines carry a `sleeper` tag (injury, practice, depth, adds, last change, news before books) since 2026-12-10. Since 2026-12-11 a line where one book sits far from the other books' consensus while our model sides with the rest carries `outlier_book` (that book, the bet toward the consensus, its chance, need and edge; `lib/sports/outlier-book.mjs`, switch `SPORTS_OUTLIER_BOOK`). Also since 2026-12-11 a player listed questionable, day-to-day or on a minutes limit keeps his lines on the board (`rankGameProps` `keepQuestionable`), each tagged `availability` (state, status, detail, report time) with a `QUESTIONABLE` warning; games carry `questionable_lines` / `questionable_players`; and for NBA each team's top three regulars (28+ minutes over his last 10 games, a game in the last 14 days) with no line on the board are listed in `stars_without_lines` with why, and as `STAR_NO_LINES` warnings (`starsWithoutLines` in `lib/sports/props.mjs`; a star listed Out is expected to have none). The scan's picks still leave questionable players out. Games and lines of a tracked outdoor game with weather worth a look carry `weather` (2026-12-11, a tag; player forecasts do not read rain or snow); warning `WEATHER`. Each line also carries `pickem_apps` (2026-12-11: Sleeper, Dabble, ParlayPlay and DraftKings Pick6 lines for the same player and stat, display only) and `sources.pickem_apps` the read's state. |
| `sports_build_entry` | owner | Owner Sports: the best 2-6 pick power or flex entries for a typed payout table, from that board: each pick at the books' chance, else the model's (never a trailing model chance), one per player and per game unless `allow_same_game`; a beam search ranks combinations by expected return if unrelated, then the top `top` (default 3) are priced exactly by `evaluateEntry` + `withBookCheck` (same-game links, `ev_check`, `parlay_check`, breakeven multiplier) with a Pick Builder link (no chances). Lines on questionable players are left out, with a `QUESTIONABLE_LEFT_OUT` warning (2026-12-11). Not logged to the payout log |
| `sports_size_entry` | owner | Owner Sports: a Kelly stake from each pick's chance (or `chance_all_hit`) and the payout table or parlay odds: full Kelly, the chosen fraction (default 0.25), the stake for a bankroll, expected return and growth, chance of losing the stake, and a cautious stake with each chance `haircut` points lower (default 3). Pure arithmetic |
| `sports_get_entries` | owner | Owner Sports: the paper journal (`journalView`): entries with picks, payout, stake, settlement and expected return at save, totals, normal vs promo, and chance calibration; filter by state, sport, operator, `mine` |
| `sports_scan_team_odds` | owner | Owner Sports: every game on the slate through the team game model (`leagueView('game')`, as `sports_team_odds`) with the books' live game lines: the ladder rows and Kalshi win-by prices where the model and the market are `min_gap` points apart (default 3), with each market's held-out check |
| `sports_get_slate_news` | owner | Owner Sports: today's and tomorrow's games with the ESPN injury report by team, the official NFL report, NBA confirmed lineups, MLB probable starters, batting orders and weather, soccer posted XIs, spread, total and team-model win chance NFL / NBA: per-game `sleeper` (players listed per team, changes in 48 hours, fantasy movers, `news_before_books`) and a top-level `sleeper` summary with the flags' record (`lags`); warnings `NEWS_BEFORE_BOOKS`, `NO_SLEEPER` (2026-12-10). `game_weather` per game from the tracked record (2026-12-11). |
| `sports_line_moves` | owner | Owner Sports: PrizePicks main lines that moved between the first and the latest scan for one ET game day, from the line archive (`<sport>/lines/<date>.json`); player, stat, first and current line, times, move. Since 2026-12-03 each move also carries `steps` and the books' median move, and with `player_id` or `game_id` (or `full_path: true`) `paths` gives every step of every line from the line history (`<sport>/line-history/<date>.json.gz`, `lib/sports/line-history.mjs`): PrizePicks with its change times, Goblin and Demon lines, each book's line, prices and no-vig Over chance, and the books' median; `game_paths` the game total, home margin and win chance; since 2026-12-10 `venue_signals`: Kalshi / Polymarket game-line volume, open interest, money-moved / thin / line moves and their graded `record` (`lib/sports/venue-signals.mjs`); since 2026-12-11 each path's `pickem_apps`: every step of the Sleeper, Dabble, ParlayPlay and DraftKings Pick6 lines (`null` = pulled). Earlier dates carry `NO_LINE_HISTORY` |
| `sports_compare_players` | owner | Owner Sports: two to four players side by side: season average, last 5, last 10, median per stat, next game, the model's forecast and, with `line`, each one's model over chance and last 10 / 20 hit counts |
| `sports_safe_overs` | owner | Owner Sports (2026-12-07): every player on one ET day's slate (games not started) with the over line he cleared in his last `window` games with his team (5, 10 or 20; default 10), needing `min_hits` of them (default all): 4+ threes in each of the last 10 gives over 3.5 threes. No posted line needed. Each line: clear counts over the last 5 / 10 / 20 / 50, typical game, the model's chance of the over, the PrizePicks line (and lowest Goblin) when posted; `say` reads it in one sentence, `also` lists the next three stats in short form; 60 players a reply, `offset` for more. The best line per player scores the last-50 clear rate (Wilson lower bound) times floor / median times line / (line + 1). Skips players listed out or doubtful, flags questionable. Warning `NOT_A_PRICE` (a safe line is usually a low-paying alt or Goblin). `lib/sports/safe-overs.mjs` |
| `sports_game_day` | owner | Owner Sports (2026-12-07): one report per game on an ET day (`date`, `team` or `game_id`; 4 games a reply, `offset`; `overs` 0-12 per game, default 5; `window` 5 / 10 / 20; `text_only`). Each card: `odds` (posted moneyline per team with the books' no-vig chance, fair price and the team model's chance; spread and total with both sides' chances; `model_status`; `lean` only when the model beats the books by 3+ points on a validated market where its expected margin is 1+ point (total 1.5+) from the books' line), `kalshi`, `availability` (out / questionable from ESPN or the NFL official report), NBA `lineups`, `weather` (the tracked game-window record when there is one, `tracked: true`, `sources.weather` `tracked`, `weather_tracked` count, warning `WEATHER` for wet, windy, snowy or alerted games; otherwise NFL: Open-Meteo kickoff forecast for outdoor and open-roof stadiums, with the since-2010 wind table; MLB: ballpark context; NBA indoors), `teams` (record, last 10, ranks, rest, ATS / over-under), `line_moves`, `player_overs` (take, why, `also`; fantasy score only with a PrizePicks line) and `reasons` (all sentences). `share_text` is the whole report as plain text with a responsible-betting line, never cut. Warnings `NO_BOOK_LINES`, `NO_INJURY_REPORT`, `NO_WEATHER`, `NO_MODEL_CHANCE`, `MORE_GAMES`, `NO_GAMES`, `NOT_A_PRICE`. No AI; one Open-Meteo read for NFL games the tracker has not read. `lib/sports/game-day.mjs`, `lib/sports/weather.mjs` Each card may carry `ai_note`, the props scan's saved Claude Haiku paragraph (2026-12-10; `stale` within 3 hours of newer numbers, warning `AI_NOTE_STALE`); the share text adds "In short:" for a current one. The tool makes no AI call. |
| `sports_weather` | owner | Owner Sports (2026-12-11, `lib/sports/weather-track.mjs`, `lib/sports/weather-splits.mjs`): game-day weather for outdoor NFL, MLB and soccer games, tracked by the hourly props scan from Open-Meteo (best-match blend plus the GFS, ECMWF and ICON models) and the National Weather Service (hourly forecast and alerts), with Kalshi / Polymarket weather markets near the stadium as context (daily highs and "will it rain"; they settle on a whole day, never the game window). `game_id`: the game-window forecast (rain chance and each source's, amounts, wind, gusts, temperature, `agreement`), alerts, the forecast's changes, the weather-adjusted total (closing total plus the shrunk rain shift times the rain chance; a history read, not a pick), both teams' records in rain / snow / wind / cold games against their normal outdoor games (points, against the total and spread) and key players' averages in such games. `team` / `player_id`: their splits. Neither: the slate, worst weather first. After a game: what fell and each source's graded rain call. `measured`: the 2010-2026 NFL table (rain -2.9 points against the closing total, 205 games; walk-forward test). Warnings `ALERT`, `FEW_GAMES`, `SOURCES_SPLIT`, `NOT_TRACKED_YET`, `NO_FORECAST_YET`, `OFF`. No AI, no live request. Switch `SPORTS_WEATHER` |
| `sports_compare_books` | owner | Owner Sports (2026-12-09, `lib/mcp/sports-books-tools.mjs`, `lib/sports/book-grid-view.mjs`): every book's newest line for a player stat or a game from the line history (no new request): line, odds, hold, no-vig Over chance, landing spot (line + spread x z(no-vig chance)), gap to the consensus (median landing spot), outlier flag; PrizePicks' line against the consensus; our model and the last-10 average; `check_why` (model 15%+ off the books and the last 10 on their side, with reasons); game lines by book. Neither id = the day's biggest gaps (`sort` spread / gap / prizepicks / pickem). Since 2026-12-11 the pick'em apps Sleeper, Dabble, ParlayPlay and DraftKings Pick6 show as `pickem_apps` (each app's line against the consensus, its multiplier or price, its own lean; never in the consensus) with `pickem_outliers` and `PICKEM_FAR` warnings (switch `SPORTS_PICKEM_APPS`). Switch `SPORTS_BOOK_GRID` |
| `sports_compare_payouts` | owner | Owner Sports (2026-12-09, `lib/sports/payout-compare.mjs`): one 1-6 pick entry at every venue: typed payout tables (PrizePicks, Underdog, Betr, sportsbook, Kalshi, Polymarket) and each book's single prices multiplied where it posts every line (`same_game_repriced` for picks in one game); per venue share of fair (top payout x the books' chance all hit, linked), return per $1, breakeven and the chance each pick needs. Since 2026-12-11 each pick lists the pick'em apps' lines (`pickem_apps`: line, multiplier or price, the books' chance at the app's line) with `pickem_note`; no entry payout is computed for an app. Nothing saved or logged. Switch `SPORTS_PAYOUT_COMPARE` |
| `sports_book_accuracy` | owner | Owner Sports (2026-12-09, `lib/sports/book-accuracy.mjs`): each book's pre-game line, the consensus, PrizePicks, our model and last 10 graded against results (mae, bias, Brier); game lines by book; outliers; player suggestions (3+ same big misses in his last 10); per-stat recalibration plan (300+ rows, off by a lot, held-out win; never applied to picks). Warnings `RECAL_CHECK`, `RECAL_PASSES` |
| `sports_book_study` | owner | Owner Sports (2026-12-09): the weekly pricing study: per book hold, distance from the consensus, outlier share, lines moved and moved first; PrizePicks against the books, Goblin and Demon gaps The study may carry `ai_note` (saved Haiku paragraph). |
| `sports_futures` | owner | Owner Sports (2026-12-10): Kalshi and Polymarket US season markets (champion, conference, division, top seed, best record, awards, playoff spots, win totals; soccer titles, top 4, relegation, Champions League, MLS Cup), each venue's chance with its overround taken out, cost after the fee, volume, the venue gap and 1-day / 7-day moves; `team` / `player` narrow it |
| `sports_best_bets` | owner | Owner Sports (2026-12-10, `lib/sports/best-bets.mjs`): the day's ranked summary per sport with plain reasons. `player`: PrizePicks lines led by the lowest of 3+ books' no-vig chance at PrizePicks' line (points for a line moved our way, the model, a Kalshi ladder, recent form; questionable -1; Out skipped; tiers clears 57.7% / best of today). `goblin` / `demon` (Over at its own line from the books' landing spot), `book_prop` (each book's player price vs the other books' fair chance), `moneyline` (best price at books, Kalshi or Polymarket US after the fee vs the books' no-vig fair; then the model's lean), `spread` / `total` (best line vs the consensus; book prices assumed -110). `record`: the frozen first and last copies graded after the games, by list and tier, with the verdict. `share_text`. Each item may carry `ai_note`, the props scan's saved Claude Haiku paragraph (read only; the tool makes no AI call). `outlier_book` (2026-12-11, `lib/sports/outlier-book.mjs`): one book (or PrizePicks / Underdog) far from the other books' consensus (leave-one-out median; accuracy-weighted only for a stat that passed its 300+ row held-out test) while our model sides with the rest, the bet toward the consensus at that book, with `consensus_measures` (median, mean, weighted, same-line no-vig chance), `chance_source`, `sd` / `sd_source`, tiers better than fair / price assumed / check the line, and its own record (`record.outlier_book`, `chance_check`); switch `SPORTS_OUTLIER_BOOK`. No new PropLine request. Switch `SPORTS_BEST_BETS` Items of a game with weather worth a look carry `weather` and a why line (2026-12-11; context, never a rank change); warning `WEATHER`. |
| `sports_distribution` | owner | Owner Sports (2026-12-11, `lib/sports/distribution*.mjs`): probability ranges. `player_id` + `stat`: `past` (last 5 / 10 / 20 / 50 games and the season: mean, median, sd, CV, p10-p90, skew, boom / bust), `swing` (steady / usual / swingy against the model's usual spread at his average, 20+ games), `ladder` (his hit rate at each line beside the model's and the market's Over chance), `model` (the forecast's curve: percentiles, 25th-75th / 10th-90th / 5th-95th ranges each with the curve's own `chance`, `held` vs `expected` on the model's held-out games and a verdict), `market` (the books' consensus landing spot with the league's usual width; a Kalshi / Polymarket ladder or a fit across books' lines rides along as `candidate_width` and replaces it per stat only after beating it on 300+ graded rows; `source`), `compare`, `chart`. `game_id`: margin, total and team-score ranges (NFL key margins) and `moneyline` moves through the day. `record: true` (+ `stat`, `limit`): both curves frozen before each game by the props scan and graded by the data job (Brier and log loss at every posted line, ranked probability score, range coverage against each curve's `expected`, `width_check` fitted vs league width, near vs far lines, by swing; verdict only from 300 lines). Warnings `NOT_VALIDATED`, `RANGE_TOO_NARROW` / `RANGE_TOO_WIDE`, `NO_LINES_STORED`, `MARKET_WIDTH_LEAGUE`, `SWINGY`, `NO_VERDICT_YET`, `OFF`. The model curve uses the player's own width where his stat passed (`player_width`, `league_over` / `model_league_over` beside it); the record grades it with and without (`player_width_check`). No new request, no AI. Switch `SPORTS_DISTRIBUTIONS` |
| `sports_get_payout_log` | owner | Owner Sports: the payout log (`lib/sports/payout-log.mjs`): per platform, format and entry shape the payout tables seen, the median top multiplier and implied per-pick chance, and where the books priced every pick the share of a fair price paid (`platform_take_at_book` = 1 minus it); `line_types` (each 👺 Goblin / 😈 Demon mix's median top payout against all-normal entries, and how far those lines sat from the normal line); newest records with each pick as text (`picks_text`); filters `player_id`, `line_type` |
| `search` | any | Pages (from `list_features`, so only the ones the caller may read) and covered stocks (names and sectors from `heatmap.json`) matching the words; returns `{results: [{id, title, url}]}` |
| `fetch` | any | One `search` id (`feature:<id>` or `stock:<TICKER>`): `{id, title, text, url, metadata}`, where `text` is the JSON the matching tool returns (`get_feature`, the page's dedicated tool, `get_stock` for the Owner, `get_price_history` otherwise) |

**Every page has a reader** (2026-12-02): `list_features` names each page's tool in `read_with`. Pages with no saved file of their own now point at the tool that does their job: Look up a stock (`get_stock`), Compare (`compare_stocks`), Strategies (`price_strategy`), My trades (`get_book_exposure`), Owner Settings (`get_site_settings`), Running costs (`get_running_costs`) and the Update checker (`get_data_health`); `get_feature` on one of them answers `USE_TOOL` with that name. The stock tools in `lib/mcp/stock-more-tools.mjs` read through the same `readKey` gate as `get_feature`, make no AI call and no live call, and write nothing.

**Sports tools** (`lib/mcp/sports-tools.mjs`, and since 2026-12-02 `lib/mcp/sports-more-tools.mjs`) call the same functions as the Sports pages, so the same stored
games, model and seed give the same number on the site and here. They are listed only for an Owner token and
disappear with `SPORTS_ENABLED=0`. Their store handle (`sportsReadOnlyStore`) reads only Sports game, player,
model, team model, status, issued-props record, line archive, NFL injury report and journal records under `_stonks/sports/v1/`; the Pick Builder's captured
lines and every other raw key are refused,
and every write throws, with one exception: the **payout log** (2026-12-02, Owner ask). `sports_evaluate_entry` (the only tool marked not read-only) appends each entry that carries a payout or parlay odds to `markets/payout-log.json` through `sportsPayoutLogWriter`, a handle that can read and write that one key and take its lease (`sports-payout-log`) and nothing else. A record holds the platform, format, payout table, promo, each pick's kind, sport, league, stat or market, side, line type, same-game grouping and hours to start, plus the books' and the model's all-hit chance and the share of a fair price paid. Since `payout-log-2` (2026-12-02, Owner ask) a player pick also keeps the player (id, name, team), the line, its line type (standard, goblin 👺, demon 😈, discount, guarantee; `lib/sports/line-types.mjs`) and, when the props scans' line archive has one, the player's normal line for that stat and game with the gap and a `line_type_check`; evaluate warns `LINE_TYPE_CHECK` / `LINE_TYPE_MISMATCH` when the typed type and the stored normal line disagree. Never a game id, a game bet's team, a stake, the Owner's own chances or who asked (`log_payout: false` skips one; Vercel `SPORTS_PAYOUT_LOG=0` stops writes; `sports_get_payout_log` reads it). The same 2026-12-02 change opened the reader to MLB and soccer records (the tools answered UNAVAILABLE for them), the NBA tracking file and the payout log. There is deliberately **no save tool** for entries: Claude or ChatGPT reads a slip screenshot, finds
the players (`sports_find_players`), checks the entry (`sports_evaluate_entry`) and hands back the Pick Builder
link; the Owner checks it on the site and saves it. Chances are passed only when the Owner gave them, and
`use_model_chances` copies the model's chance only when asked; the link never carries chances.
`sports_evaluate_entry` and `sports_get_player` also read ESPN injuries (none for soccer) and, for NBA, MLB and soccer, PropLine sportsbook prices
(read-only, through the props board's `loadPropSources` and its two-minute cache; nothing is written): each pick
gets the books' no-vig chance (`book`, Shin method), `book_vs_model`, the player's `availability`,
`breakeven_per_pick` and ranges on its hit rates, with `BOOK_DISAGREES` when model and books differ by 5+ points.
For NBA, regular teammates listed Out or Doubtful also raise the model's forecast where that tested better
(`model.teammates_out`, `TEAMMATES_OUT`). `use_book_chances` copies the book chance in. Since 2026-11-11 both
also return the game's spread and total (`game_lines` per pick, `next_game_lines` on a player; the forecast's
`model.game_lines.applied` says whether it used them), the official NFL injury report and roster status
(`OFFICIAL_REPORT`, `ROSTER`), `TEAM_CHANGED` for a player who moved teams after his last stored game, and
`data_check` (last data run, latest game, the data job's checks; `STALE_DATA` after 1.5 days). Since 2026-11-12
`sports_team_odds` prices team bets from the team game model (`lib/sports/team-model.mjs`, refit by the Sports data
job into `<sport>/team-model.json`) and, for NBA, asks the same feed for the books' game spreads, totals and
moneylines (its own request; the player tools leave it out). Its warnings: `NOT_VALIDATED` (a kind of bet that has
not passed its check), `WIDTH_UNTESTED`, `NO_MARKET_LINE`, `BOOK_DISAGREES`, `GAME_FROM_SCHEDULE`, `BET_<n>`. See
docs/sports/README.md "Team bets" and "MCP tools".

Every result is a JSON envelope: `schema_version`, `tool`, `source` (store key and page), `access`, `as_of` (the
payload's build time), `generated_at`, `ai_calls: 0`, `warnings` (stale, expired `validUntil`, trimmed, no match), `limitations`,
`results`. Results are capped at about 48 KB; `search` and `fetch` return OpenAI's plain shape instead. When a
list is cut, histories and logs stored oldest first keep their **newest** rows (with an `…N earlier items` marker),
and `max_items` is a ceiling at every size budget. Payloads without a build stamp (logs, histories, per-stock files)
are dated by their Yahoo fetch time or their newest row.

**Works with every major client's tool format.** `tools/list` sends each schema in the subset OpenAI,
Anthropic and Gemini all accept (`portableSchema` drops map-only keywords such as `propertyNames`; the server
still checks them). Arguments are forgiving about form (`validateArgs`): the whole arguments object as a JSON
string, `"5"` for an integer, `"true"` for a boolean, `"NVDA, AMD"` or `"NVDA"` for a list, one object for a list
of objects, and `null` or `""` for an optional argument are all accepted; an unknown argument fails with the
list of allowed ones. `scripts/mcp-smoke.mjs` checks every tool's name, description length (1,024 max) and
schema keywords.

**Slim output** (`tidyResults`): headline rows drop Google News RSS redirect links (opaque, 300+ characters),
duplicate `bodyLink` / `bodyPublisher` and the internal `sourceId`; a long note repeated across splits (the
Sports prop record's closing-line note per stat, basis and rank) is sent once and later copies read
`(same text as earlier in this result)`.

Readable output (`reduceValue`/`tidyDeep` in `lib/mcp/tools.mjs`): every tool rounds float tails (2 decimals from
1,000 up, 4 from 1, 5 significant digits below 1; rounding alone is not a trim) and turns epoch numbers under
time-named keys (`expSec`, `closeMs`, `exp`) into ISO dates. The size ladder shortens lists, text and key counts
before it cuts depth. A dated list keeps its newest rows; one that runs into the future (the calendar) keeps today and the days
after. In `get_feature` (without `ticker`) every cut names the path that reads the rest:
`{object with 3 keys; read with path "a.b"}`, `…5 more items (paths "x.25" to "x.29", or raise max_items)`, and
`…44 more keys: k1, k2, …; read one with path "thresholds.k1"`. Large series (`history`, `priceSeries`, chains) and
internal bookkeeping (forced-liquidation `inspected`, 13F `mappingAttempts`/`holdingsParts`/`ownershipRetainedParts`)
are left out with a read-with-path note; base64 or compressed blobs become `[encoded data omitted: N characters]`.
`get_stock` lists series and chains with `read_with` (`get_price_history`, `get_option_chain`), and closed
`get_track_record` rows carry `close_reason` in words.

**Never reachable**, even for the Owner (one narrow exception: `get_book_exposure` gets each open trade's held quantity through `bookSizesReader`, never the ledger itself): `picks-fills.json`, `webull-paper-ledger.json`,
`picks-watchlist.json`, AI caches and accounting (`ai-usage.json`; `ai-cost-history.json` only as dollar totals through `get_running_costs`), the contact inbox
(visitor messages), the Sports captured lines, track-record reset markers,
`_stonks/*` (except the Sports records the Sports tools read), retired keys, and any field whose name looks like a secret. `get_feature` reads only the keys mapped
in `feature-sources.mjs` and `FEATURE_DATASETS`, so no other store key can be named. `scripts/mcp-smoke.mjs`
fails when a page loads a data file (`scripts/render/*` `dataUrl`/`vnJson`/`quantFetchJson`, or
`EXPORT_SOURCES`) that is neither served nor listed in `NOT_SERVED_KEYS`, so a new page can't be left out by
accident.

## Read-only by design

- Tools only ever hold a get-only store (`lib/mcp/read-only-store.mjs`). `put`, `del`, `list`, leases and
  generation publishing all throw `READ_ONLY` before reaching R2, and the handle is frozen.
- `get_top_picks` and `get_near_misses` run the site's live market approval (`approvedTopPicks`) on a throwaway overlay
  (`dryRunStore`). On the site that step saves market holds to `top-picks-approval.json`, which the Webull paper
  mirror reads; through the MCP the agent sees the same answer and nothing is saved.
- No tool places orders, triggers the Webull mirror, uploads fills, edits the watchlist, starts a build or calls AI.
  `get_trade_instructions` describes orders for an agent's own broker connector; it never reaches a broker.
  MCP tokens can't act as the site session cookie, so they can't reach the site's Owner actions either.
- Yahoo-backed tools (`get_live_quotes`, `get_top_picks`, `get_near_misses`) are capped at 20 calls a minute per token, inside the
  120-a-minute overall cap, so an agent can't get the site's shared Yahoo access throttled.
- `scripts/mcp-smoke.mjs` runs every tool against a store whose write methods record any call and asserts none;
  `scripts/sports-mcp-smoke.mjs` does the same for the Sports tools and checks they match the Pick Builder route.

## Access model

- Owner-only payloads follow `lib/premium-keys.mjs`; Owner-only pages follow `lib/owner-access-policy.mjs`.
  `tools/list` is filtered per caller, so an anonymous caller never sees Owner tool names or descriptions. A
  guessed Owner tool name gets the same "unknown tool" answer as a nonexistent one.
- `MCP_PUBLIC_ACCESS=1` (Vercel env, off by default) lets callers without a token use the public tools on
  public pages, with the same public sanitizer as `/api/data`. Leave it off unless you want the site's research
  open to any agent. Each call runs a Vercel function on the Hobby plan.

## OAuth (lib/mcp/oauth.mjs, lib/mcp/tokens.mjs)

Mingstreet acts as both the resource server and a minimal authorization server, and it stores nothing:

- `/.well-known/oauth-protected-resource[/mcp]`: `resource = <origin>/mcp`, authorization server = `<origin>`.
  `/.well-known/oauth-protected-resource/mcp/sports`: `resource = <origin>/mcp/sports`, `resource_name`
  "Mingstreet Sports", the same authorization server (clients check that the resource matches the server URL).
  A sign-in may ask for either resource (`resourceAllowed`); the token's audience is `<origin>/mcp` for both.
- `/.well-known/oauth-authorization-server` (also served at `/.well-known/openid-configuration`, with or
  without a `/mcp` suffix or prefix): S256 PKCE, `none`, `client_secret_post` and `client_secret_basic` client
  auth, `iss` returned on redirect.
- `POST /oauth/register`: the `client_id` is a signed record of the redirect URIs (https, http on loopback, or a
  native app scheme; no fragments). A client that asks for `client_secret_post` or `client_secret_basic` also
  gets a `client_secret`, an HMAC of its `client_id` under `SESSION_SECRET`, so nothing is stored. PKCE is still
  required for every client.
- `GET /oauth/authorize`: consent page, then Discord through the **already-registered**
  `/api/auth/discord-callback`. The callback runs the normal owner-role check. When a pending MCP request
  (cookie, bound to that Discord `state`) is present, it returns an encrypted 5-minute code instead of a site
  session.
- `POST /oauth/token` (`client_id` in the body, or HTTP Basic): `authorization_code` (PKCE checked, client and
  redirect bound) or `refresh_token`. A secret, when sent (body `client_secret` or the Basic password), must
  match or the call fails with `invalid_client`; public clients send none.
  Access tokens last 1 hour, with audience `<origin>/mcp`. Refresh tokens last 30 days, are encrypted, and carry
  the Discord refresh and access tokens, so **every refresh re-checks the owner role with Discord**.
- **Refresh is race-safe** (`refreshOwnerCheck`). Discord rotates its refresh token on each use, so two refreshes
  racing on one token (two scheduled tasks firing together, or a retried request) used to leave the loser
  signed out. Now the role is checked with the saved Discord access token while it has more than 3 days left
  (Discord's last 7), so Discord's refresh token is used about once every 4 days, not hourly. When it is used
  and Discord says it was already rotated, the saved access token answers the role check instead. A Discord
  outage or rate limit (429 / 5xx) returns `503 temporarily_unavailable` with `Retry-After: 30`, so the app keeps
  its tokens and retries rather than asking you to sign in again. A new sign-in is needed only when the role is
  gone, the 30-day refresh token lapses, or both Discord tokens are dead. Each refresh logs
  `evt: mcp.token` with `discord: saved | rotated | saved-after-race`.

Keys are derived from `SESSION_SECRET` with a per-purpose label. MCP tokens can't act as site cookies, and site
cookies can't act as MCP tokens.

## Operations

| Env (Vercel, all optional) | Effect |
|---|---|
| `MCP_ENABLED=0` | Kill switch: `/mcp`, the metadata and the OAuth endpoints all return 404 |
| `MCP_TOKEN_VERSION` | Change it (e.g. `2`) to revoke every MCP token and client at once; site sessions unaffected |
| `MCP_PUBLIC_ACCESS=1` | Allow tokenless use of public tools (see above) |
| `MCP_OWNER_KEY` | Optional Owner key (32+ characters) for clients without OAuth; unset = off (see Connect, way 3) |
| `MCP_PUBLIC_ORIGIN` | Override the issuer/resource origin (normally derived from the request host) |
| `MCP_SPLIT_SPORTS=0` | Put the `sports_*` tools, prompts and game-day card back on `/mcp` too (2026-12-23); `/mcp/sports` still answers. Also an Owner Settings site switch |
| `SPORTS_MCP_SLATE=0` | The heavy Sports tools (`sports_get_board`, `sports_safe_overs`, `sports_game_day`, `sports_best_bets`, `sports_build_entry`) build every answer live instead of serving the props scan's saved copy (`<sport>/mcp-slate.json`, 2026-12-22, `lib/sports/mcp-slate.mjs`; served only when a live build would match, with `served_from` and a `SAVED_SLATE` warning; `fresh: true` reads live per call). Also an Owner Settings site switch |

Required and already set: `PRIVATE_DATA_ENABLED=1`, the R2 keys, `SESSION_SECRET`, the `DISCORD_*` owner
variables. No Discord app change is needed.

- **Routing.** `vercel.json` rewrites `/mcp`, `/mcp/`, `/mcp/sports` (to `mcp?scope=sports`), `/.well-known/oauth-*` (with or without `/mcp/sports`), `/.well-known/openid-configuration`,
  `/.well-known/mcp.json`, `/.well-known/mcp/server-card.json` and `/oauth/*` to `api/auth/[action].js`
  (`mcp`, `mcp-meta`, `mcp-oauth`), so the MCP uses no extra serverless function (Hobby limit 12). The handler routes by `req.query.action` and falls
  back to the request path (`mcpRouteOf`), so it works whichever form of the URL Vercel passes after a rewrite.
- **Protocol.** Stateless Streamable HTTP with JSON responses and no `Mcp-Session-Id`. It serves 2026-07-28
  (`server/discover`, `Mcp-Method`/`Mcp-Name` checked against the body) and 2024-11-05 / 2025-03-26 /
  2025-06-18 / 2025-11-25 (`initialize` negotiates). `GET /mcp` returns 405 because there is no server push (a
  browser asking for HTML gets the info page). JSON-RPC batches (up to 20 messages, at most 4 tool calls) are answered
  one reply per request. A client whose `Accept` lists only `text/event-stream` gets the reply as one SSE `message` event;
  everyone else gets JSON. Bodies are limited to 64 KB. `resources/list` and `resources/read` serve the answer cards (see "Answer cards" below);
  `resources/templates/list` answers an empty list; `logging/setLevel` answers an empty result. `prompts/list`, `prompts/get` and `completion/complete`
  serve the prompts (see "Prompts" below). Browser `Origin`s: any https origin, plus http on localhost (the MCP Inspector); plain
  http from another host is refused. This is safe because auth is a bearer token the client holds, never a
  cookie the browser adds; a page without a token gets 401.
- **Deploy gotcha (2026-11-20).** Vercel packs only the files its tracer can see from each function's imports. A file
  read through a path built at runtime (``new URL(`./${name}`, import.meta.url)``) is left out, and the function
  crashes on load (`FUNCTION_INVOCATION_FAILED`) while every local test passes. That took `/mcp` and the server card
  down from #840 (the AI disruption registry) until 2026-11-20. Name every file in full;
  `scripts/vercel-bundle-check.mjs` (in CI) fails on the pattern, and the Update Checker probes `/mcp`,
  `/.well-known/mcp.json` and the OAuth metadata every scan (`lib/update-checker-endpoints.mjs`).
- **Logs.** One JSON line per call (`evt: mcp.call`): tool, outcome, ms, a hashed subject and client. No
  arguments or data.
- **Budget.** 120 calls per minute per token per instance. No AI is called; reads are R2 GETs plus Yahoo for
  live quotes and Top Picks approval.

## Not served

Sports paper-pick saves (by decision: the Pick Builder link instead), the live props board (it writes tracking
records; the Sports tools only read the injury and sportsbook-price feeds), the contact inbox, AI cost accounting, and any write or broker action.
The heavy studies are already precomputed by the bake, and Hobby has no job queue.
