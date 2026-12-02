# Changelog

All notable changes to **stonks** are recorded here, grouped under the date the
change landed (newest first). This root file carries only the **current month**;
each completed month is archived under [`docs/changelog/`](docs/changelog/) and
linked from the index below, so this file stays small.

Categories: **Added** (new features), **Changed** (changes to existing behavior),
**Fixed** (bug fixes), **Removed** (dropped features), **Perf** (performance),
**Docs** (documentation/CLAUDE.md).

<!-- CONVENTION (also in CLAUDE.md):
     - Add each new entry under a "## YYYY-MM-DD" heading for the day the change
       lands (create the heading + "### Category" subhead if missing — newest
       date first, categories in the order Added / Changed / Fixed / Removed /
       Perf / Docs). One bullet per change, present tense, plain language,
     reference the PR (#NNN) when there is one.
     - MONTHLY ROLLOVER: on the first entry of a new month, move ALL of the
     previous month's "## YYYY-MM-DD" sections into docs/changelog/YYYY-MM.md
     (same format, plus the archive preamble) and add that month to the
     "Older changelogs" index below. -->

## 2026-12-02

### Added

- Owner MCP tool `evaluate_position`: P/L, greeks, odds, a price x date grid, an exit plan, expected value against selling now, alternatives (rolls, spreads, covered call) and Mingstreet's signals for one call, put or stock the Owner holds, with a hold / trim / exit read. One live Yahoo call, no AI call; Owner Settings switch `MCP_POSITION_EVAL`.
- Add nine **Owner Sports MCP tools**: today's prop board with the model's and the books' chance on every line (`sports_get_board`), the best entries for a payout table built from it and priced exactly (`sports_build_entry`), a Kelly stake (`sports_size_entry`), the saved paper entries (`sports_get_entries`), team odds where the model and the market part across the slate (`sports_scan_team_odds`), slate news (injuries, lineups, probable starters, weather), PrizePicks line moves, players side by side, and the payout log. No AI call.
- Add a **payout log**: every entry the MCP checks with a payout is logged with its platform, format, payout table and shape (pick kinds, stats, offer types, same-game grouping), the books' and the model's all-hit chance and the share of a fair price the platform paid, never players, teams, lines or stakes (`lib/sports/payout-log.mjs`; `log_payout: false` skips one; `SPORTS_PAYOUT_LOG=0` stops it). `sports_get_payout_log` shows how each platform prices each kind of entry and what it keeps.
- Add twelve **stock MCP tools** so an AI app can use every site page: a one-read desk summary (`get_house_view`), an options screener on IV rank, change and earnings (`scan_options`), what could move named stocks or the open book soon (`get_event_risk`), a multi-leg option strategy pricer with greeks, breakevens and chance of profit (`price_strategy`), one stock's earnings setup (`get_earnings_setup`), stocks side by side (`compare_stocks`), an S&P 500 + Nasdaq-100 screener (`screen_wide`), what changed for the Owner's book (`whats_changed_for_me`), data health (`get_data_health`), Owner Settings (`get_site_settings`), running costs (`get_running_costs`) and the paper book under a market drop or a past sell-off (`stress_book`). Compare, Strategies, My trades, Owner Settings, Running costs and the Update checker now each name their tool in `list_features`. Read-only, no AI call, no live call.

### Changed

- Strategy engines buy **calls again**: every signal engine now defaults to "Both" (an option plus a shares twin on each bullish signal, each scored on its own line), so bullish signals buy calls beside their shares. Owner Settings → Data & desks, "what its trades buy", sets any engine back to each setup's own, options only or shares only. No AI call.
- Top Picks **call relief**: when the market has read risk-off for 5 sessions in a row but stocks are not selling off (only rates, oil and other non-stock votes keep it there), calls open from the normal bar of 7 instead of 8 and their scores are no longer cut for the risk-off market. Puts keep the risk-off rules; the rates check still stops rate-sensitive calls. Owner Settings switch `PICKS_CALL_RELIEF`; new trades are stamped for a Track Record divider. No new AI call.
- The Sports **payout log** now keeps each player pick's player, line and line type: normal, 👺 Goblin (a lower line that pays less) or 😈 Demon (a higher line that pays more), checked against the normal line the props scans stored for that player and game, so it shows how far a Goblin or Demon sits from the normal line and what each mix does to the payout (`line_types` in `sports_get_payout_log`; filter by player or line type). Stakes and typed chances are still never kept. Demon lines are now a line type everywhere: `sports_evaluate_entry` (with a `LINE_TYPE_CHECK` warning when a "normal" line looks like a Goblin or Demon), the Pick Builder (Goblin and Demon for every sport, More only) and the MCP board and entry builder (`include_demons`); Goblin and Demon picks show their icon on the Pick Builder, saved entries and the NBA pair tool. No AI call.

### Fixed

- Fix the MLB and soccer MCP Sports tools, which answered "unavailable": their store reader only allowed NBA and NFL records.

## 2026-12-01

### Added

- Add **MLB and soccer game context** to the Owner Sports model and MCP: the opposing probable starter, park, weather and batting order for MLB, and the posted lineup and rest for soccer, each kept per stat only where it beats leaving it out (`lib/sports/game-context.mjs`, model `sports-model-8`); the MCP reads today's probables, lineups and weather, and the soccer XI within three hours of kickoff, and flags a player missing from the posted lineup. Every evaluated pick now explains why it is good or bad to take (`why`, `lib/sports/pick-why.mjs`), and every entry states the multiplier it needs: the chance all picks hit, the breakeven multiplier (1 ÷ that chance; 80% × 80% = 64% → 1.56×) and a margin-of-safety multiplier, with or without a typed payout (`breakeven_multiplier`). No AI call.
- Add **MLB and soccer** to the Owner Sports section, the same as the NBA and NFL: games, boards, player pages, player and team stats, stat forecasts, the team game model and team bets, the props board and track record, the Pick Builder and all nine MCP Sports tools. MLB comes from the free MLB Stats API (hitting and pitching on one row, so two-way players show both; quality starts; margin from the moneyline, run line kept apart); soccer from ESPN's free API across the Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, MLS and the Champions League, with a competition filter, a three-way moneyline with a draw bet, bets settled on 90 minutes and substitute positions filled in. Two more data jobs twice a day; the props scan reads MLB and soccer lines only when a game starts within 36 hours. No AI call, no paid data.
- Add the **engine management pack**. Lead engines (Macro and Reversion by default, Owner Settings `ENGINES_LEAD`): their share setups the Allocator rates above normal get 1.5x size (2x at most with conviction), two more slots and one more new trade a run, never options or puts, and the step turns itself off for an engine whose tilted trades lose (20+ closes, t under -1). Every engine trade now carries its plan (what would end it, how it will be sold) and a review at each mark. The 10:00 and 13:30 ET builds now manage open engine trades (exits and part sales, nothing new opens; `ENGINES_MANAGE`), and the Webull paper account copies those exits right after. Engine winners sell part on the way up (half of a Reversion or Macro option trade at +50%, a third of a share trade at 2 ATR; `ENGINES_SCALE_OUT`, off by default because the 2007-2026 history test showed it cutting Reversion from about $195,000 to $158,000 and Macro from +$11,000 to -$3,000), and Webull sells the same part when it is on. Shown on the engines page. No AI call; changes no Top Pick (docs/engines.md "Management pack").
- Add **company credit** for every covered company: its own bond spread over Treasuries (free iShares investment-grade and high-yield fund holdings against the Treasury curve), the 5, 20 and 60-session change, whether it is widening or tightening against the market, what rating its bonds trade like, and a distress read; plus its ratings from its own SEC bond term sheets with the agency and date, and rating news. Shown on the stock page's Fundamentals; single-name CDS is paid data, so the page says so, and a company with no bonds says that too. Used by Top Picks (no new call on a distress name, `PICKS_CREDIT_VETO`; one line in the AI grader, no new AI call), the strategy engines (credit gate: distress holds back new longs, a warning halves their size, `ENGINES_CREDIT_GATE`), the Valuation lab and umbrella, data checks, the Owner brief and the MCP. No AI; switch `COMPANY_CREDIT` (docs/company-credit.md).
- Turn the audit into a loop: the Audit workflow now also runs on its own, a quick run after the 11:00 ET Top Picks run and after the close, a full run every weekday evening, and a since-last run after each merge to main (render-only and chore commits skipped). Read-only and no AI call, as before.
- Add the Owners' standing rules to the audit (`lib/audit/rules.mjs`): 18 rules with their words and where they came from (Top Picks at six names twice a day, never reset the track record, call/put files Owner-only, the Owners' own trades never reach the engines, the never-trade list, Webull paper only, never run backtest-picks, the AI cost check, merge windows, the CHANGELOG line, the daily AI budget, fresh data, smoke exit codes, every thread auditing its own work and more), seven with checks of their own and the rest tied to the checks that already test them. Each rule's result is the worst of its checks, in the report's `rules` list.
- Add a merged-PR audit (`prs.merged`, `lib/audit/threads.mjs`): every PR merged in the last 14 days against the merge rules (its checks passed, a CHANGELOG line, the AI cost stated when it changes pick, engine or AI code, no merge in the Top Picks windows, a test changed beside library code, the next Daily build, and, from 2026-12-01, the thread's own audit of its work stated in the PR), with the PR's own summary as its claimed outcome, in the report's `prs` list. A new judgment check, `review.threads`, holds each thread's claim against what happened.
- Add **Why it trades here** to the Owner Valuation lab and MCP `value_stock` (`why_priced_here`, `data_holes`; `lib/price-explain.mjs`): each stock's move over a week, a month, three months, since the last report and a year split into the market (beta x S&P 500), its peer group (beyond the peers' own market beta) and what neither explains, plus the factors under four lenses (fundamental; options, flows and positioning; technical; news and sentiment), each marked as holding the price up, down or context with the numbers behind it, its source and what we could not see. It joins data the build already had but never used for the valuation: the AI news read, the earnings-call brief, the last report's reaction, social and Reddit attention, linked prediction markets, rating changes, option skew and term, open-interest walls, the open-interest gamma proxy, news volume against the stock's own normal, signed flow, short interest and short volume, 13F fund moves, insider trades and the chart. A site-wide table counts which inputs each name lacked and lists 15 kinds of data the site does not collect, with free sources. No AI call, no new download; display only. Switch `VALUATION_EXPLAIN=0`.
- Add **trends** to the Owner Valuation lab and MCP `value_stock` (`lib/valuation-trends.mjs`): which way rates, credit spreads, bond sales, hyperscaler capex and sector money are moving (early turns marked), who is raising money (covered companies' raises against the prior 90 days, SEC prospectus counts, the hyperscalers' own borrowing), and each stock's own trends (capex by its role in the buildout, its own raises, sector money flow, the 50/200-day trend) priced as another year of each into the value. They become the umbrella's seventh factor, Trends in money and prices (keep going, stall, or turn back half; odds set by rule), and tilt its rates and financing odds, capped so the same widening is not counted twice. No AI call, no new download, no pick, grade or engine change; `VALUATION_TRENDS=0` turns it off.

- Add a coverage map to the audit: every page, library file, data file, API endpoint and test, with the checks that touched it, when and how (read live, reached by a test that ran, or named in a result), and anything no check touched in 30 days marked plainly. Each check's row also says how much it touched. Read-only bookkeeping, no AI call.

### Changed

- Track **DIS, BA and HYG** (user decision; 78 to 81 names). Disney (back after leaving on 2026-11-19) and Boeing get full chains, grades, AI reads, flow scans and the stock engines; HYG (high-yield bonds) is tracked as a fund (no earnings or fundamentals) and is still read as the credit gauge it was. The Macro engine trades only its own funds, so HYG needs its own Macro setup before Macro trades it. DIS leaves `WIDE_EXTRAS` (it stays on the wide map as an S&P 500 member). New labels: BA "Aerospace & Defense" industry, an Industrials growth profile, GDELT and Wikipedia names, prediction-market terms, company-credit issuer names. A 3x sector fund with no tracked proxy (DUSL, Industrials) now needs two tracked names in its group before it reads, so Boeing alone never drives an Industrials idea. About +$0.015 a trading day in AI.

- Give the Top Picks AI grader the full picture on each stock (`lib/grader-context.mjs`): the crowd and debt-stress lines are now on by default, and four new prompt blocks follow them: labeled news events still in force with the priced-in check, the Valuation lab value, analysts' target, implied growth and umbrella, the market type with the Bottom tracker verdict and market-fall odds, and the strategy engines' open trades, recent closes and Fundamentals rank on the name. Each block is worded as context, not a vote, and has its own Owner Settings switch (`PICKS_CROWD_GRADER`, `PICKS_GRADER_NEWS`, `PICKS_GRADER_VALUATION`, `PICKS_GRADER_MARKET`, `PICKS_GRADER_ENGINES`); new trades carry `graderContext` and the Track Record draws a dated divider. About 400 to 1,100 more input tokens per graded name (no new AI call), under $0.06 a day.
- The audit report now gives totals over the newest result of every check (`overall`), each table row's last-run time with an "old" mark past 36 hours, what started each run, and drops results of checks no longer in the registry. Run history rows carry the overall counts.

### Fixed

- The audit coverage map no longer lists per-stock and per-day file families twice ({SYMBOL} and <SYM> spellings), so those families read as touched when they are.
- The audit's engine-feed check showed only "fail" for a failing feed; it now carries the feed's reason.
- The audit's AI cost check measured against a $3 budget; it now reads the Owners' budget from Owner Settings ($4 by default).
- CLAUDE.md now matches the code on three facts the audit flagged: 27 Owner-only pages (plus Sports), eleven engine data feeds, and the Top Picks grade's five-hour stable-swing reuse.
- The audit no longer counts the Top Picks hold-to-expiry odds as a calibration fail: they are graded against trades that exit at +25% / -50%, so the gap is expected and shows as a warn with that reason.
- Value multi-class stocks on market value / price when Yahoo's share count covers one class (it could be about half the real count).
- Let the DCF see an investment phase: when capital spending jumped (4+ points of revenue and 25%+ over a year earlier), the free-cash-flow margin climbs half way back toward the pre-surge level (at most 10 points; power, data center, energy and telecom names skipped) instead of staying at the trough.
- Value profitable companies on the peers' forward P/E only; sales multiples are shown for reference, because a few fast growers in a mixed group could lift the median price/sales far above what profitable names earn.
- Take the middle of this year's EPS growth, next year's and revenue growth when the two analyst years sit 15+ points apart (a one-off gain or charge in one year).

## Older changelogs

- [2026-11](docs/changelog/2026-11.md)
- [2026-10](docs/changelog/2026-10.md)
- [2026-09](docs/changelog/2026-09.md)
- [2026-08](docs/changelog/2026-08.md)
- [2026-07](docs/changelog/2026-07.md)
- [2026-06](docs/changelog/2026-06.md) — 458 entries
