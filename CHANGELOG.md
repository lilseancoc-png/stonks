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

## [Unreleased]

### Changed

- **NBA Games.** The three compact cards follow the standard PrizePicks list on Rankings. The header shows how many qualify or says Pass. Each card still opens the player’s history at the displayed line.

- **Vercel free plan.** Run Sports board refreshes and connector cache misses in GitHub Actions. Validate an NBA payout and update its board with one live read. Share simultaneous market requests, reuse sanitized public JSON by published version and load each connector’s own tools. Update Checker combines both projects’ CPU use and cuts routine checks near the limit. Existing data schedules and validity windows stay in place.

- On phones, NBA and player tabs fit in two rows. Rankings and Props have one-tap filters, larger text and more room for players. The Other menu keeps its arrow beside the label.

- NBA Rankings adds player photos and team logos, marks a pass when no standard PrizePicks line qualifies, and puts the full analysis and track record behind expandable controls.

- Give Mingstreet Sports its own Vercel site, Discord session, owner controls and AI connector. Move the five Sports pages and their API off Stocks while preserving saved entries.
- Every Mingstreet Sports tab and the sign-in card use the NBA page's purple, in dark and light. NFL, MLB, Soccer and Pick Builder were green, so the page changed color on a tab switch. Colors only: no layout, number or pick changes.
- NFL forecasts: a quarterback listed as the starter is projected only from games where he threw 10 or more passes, once he has two of them, so a backup who takes over is no longer averaged with the games he sat. When a runner or receiver is ruled out, 40% of his carries and targets go to his position group instead of 80%. Both change NFL picks; Owner Settings switches "NFL quarterbacks: starts only" and "NFL fill-ins: 40% of the missing work" bring the old numbers back. No AI cost.
- MLB "Passed the check" badges are tested on 28,519 real PrizePicks lines from the 2026 season. Nine of the thirteen stats lose the badge at the next data refresh. Forecast numbers do not change.
- Capital markets shows one entry per deal, at the size it sold for, in place of one per headline ($0 AI, display only: grades, picks and the Valuation lab read what they read before). Plans, talks and buyback limits are labelled as such, and a sale that is only announced stays out of the chart.
- The Engines page counts slots used, with share twins and paper trials beside the count, and "Open result" takes in all of them, the same as the All engines table.
- Clearer labels: AI spending says it is all capital spending, Market themes counts fading stories apart, "Held now" reads "Held at quarter end", 13F links open the readable filing page, and a manager's biggest moves open on a tap.
- Best bets says "ahead so far, not proven" from 30 graded picks and "proven" only from 300, on the PrizePicks list and the other-books list, in the shared text and in the connector. It said "proven so far" from 30, which a list with no edge reached by luck in about 1 of 8 simulated seasons. No pick, chance or ranking changes. The NFL props label follows the same two steps: "Ahead so far, not proven" from 30 decided picks, "Edge shown" from 300.
- **The Trend follower, Momentum and Rotation trade a quarter each week from January 11, 2027** (Owner picked "From January 11", from the quant fund research): each engine's money is in four equal parts with their own monthly check, at the month-end close and 5, 10 and 15 sessions after it, so the result no longer hangs on one day of the month. January 4 is still one full rebalance; then a quarter on January 11, 19 and 26. A part that drops a name sells only its own shares, and the size check runs by quarter. On 2007-2026 prices, through the engines' own code, the parts made 10.70% a year on Momentum (S&P 500 members at the time) against 10.62% for the average of all 19 check days, whose results ran from 6.9% to 14.2%; Rotation 9.08% against 9.32%, just inside the 0.25-point limit set before the test. The Trend follower missed its limit: it landed 0.47 above its average day (11.33% against 10.86%) where 0.25 was allowed, and went in by the Owner's choice ("Include Trend"). The engines page shows the four quarters, what each holds and when it trades next. A core lot the paper account buys late, because the site was down or an earlier order missed, is now bought at the shares the engine still holds, so a part already sold is not bought first. A quarter whose check day is missing a price waits up to a day for it. Owner Settings `ENGINES_CORE_WEEKLY`. Changes no Top Pick. No AI.

### Fixed

- Player tracking, five repairs (Mingstreet Sports, Owner-only; switch `SPORTS_ROSTERS` for the first three):
  - NFL: a regular on injured reserve counts as out for his teammates even when the injury report leaves him off, and the page says so beside his name. "Active" no longer shows as a warning.
  - NBA: a game a player missed is worked out from his team's schedule. "Without this teammate" now reads real games, and the page's log and the season table show them. NBA picks can change: games with a rotation player out were nearly always passed on, and many can now be judged. On 21,402 stored PrizePicks lines, the ones this opens did no worse than the rest (forecast side right 52.2% against 50.1%).
  - NBA and MLB: a player's team is today's roster team, read twice a day by the data job. A trade or a waiver shows before the next game, and a roster that can't be read changes nothing.
  - Player search finds names with ø, æ, ß and similar letters by their plain spelling, and De'Aaron or C.J. without the marks.
  - Soccer leaves out the MLS All-Star games of July 2025 and July 2026, which counted as league games.
- NFL stats whose chance has done worse than a coin flip on our graded picks are hidden again. When a stat also failed the test on real lines (receptions, receiving yards, carries), its chance was still shown and still counted in the props ranking.
- The NFL player page, Pick Builder and connector now give a fill-in the same share of a ruled-out teammate's work as the props board; they gave him none.
- Card view shows "Out" or "Doubtful" in place of a forecast for a player who is not expected to play, and the MLB and soccer forecast notes say what the model really reads.
- Player averages headed "All stored" are headed "This and last season", which is what they cover. The search boxes give a team and stat from the open sport (KC on NFL, ARS on soccer) in place of BOS. "Added" notes go away when the pick is removed from Pick Builder, or the entry is saved or cleared.
- Keep saved settings, history, undo and deployment alerts scoped to each website.
- Clear retired Sports links and empty Sports workspaces from Stocks. Keep valid saved windows.
- Restore Sports links after a Discord retry and hide cached boards when owner access expires.
- Leadership tab: holdings that differ only by number ("LLC 1" to "LLC 6") are kept apart, so an insider's stake no longer loses all but one of them, and each person has one voting figure on every view. About 420 filings are read once more over the next builds.
- Calendar: a news headline of the day is counted apart from the scheduled events, is tagged News, and no longer raises "Event risk today". It said a binary risk was active on a holiday with three news stories.
- Compare and the stock page no longer call a price saved during the session a close, and the volume calendar drops the old stock's numbers while a new one loads.
- Capital markets no longer lists shares already bought back, or what is left of an old program, as a new buyback (Intuit $1.5B and Sandisk $10.5B on December 31). Display only, $0 AI: grades, picks and trades read the same rows as before.

## 2027-01-02

### Fixed

- **Repairs before the engines' January 4 rebalance** (faults from the December 28 audit; Owner's yes; $0 AI, no extra request, no rule, stop or target changes). **Trend, Momentum and Rotation:** a holding whose first Webull order missed is tried again once a day, ten days at most, instead of being left out for the month, and only after the engine has read its target that day and kept it; the month's target is read again when a month-end price arrives late; Momentum keeps its target when QQQ's history is missing that run. The engines page says when a price was missing or late.
- **Five Webull faults that could stop every engine buy.** An expired engine option settles even when other engines hold shares of the stock. An engine that picks a contract held by hand skips that one buy. A hand and an engine position that Webull shows as one row are told apart when they add up exactly. An order Webull never took in closes as missed ten minutes later once its time to buy is over. A refused order that could not be read is read again. Orders whose outcome is not known are read first in each run, so many resting stops can no longer keep them waiting.
- **A Webull answer that stops halfway no longer hangs a run.** The 15-second limit ended when the answer began, not when it was read to the end. It now covers the whole answer; an order cut off that way has an unknown outcome, as with any timeout, and is never counted as not sent. Not seen live; $0, no trade rule changes.
- **A Webull price pass or engine build is no longer lost when GitHub answers "server error".** The 6:30 AM ET pass on December 31 was asked for once, got HTTP 500 and never ran. The engines timer and the Daily build's Webull start now look whether the run started anyway and ask again if it did not, three times at most. $0, no trade rule changes.
- **My trades closes an option held to its expiry** at the last price Webull showed that day, so its result counts and the engines' account value no longer carries it. With no price seen that day it stays open, marked expired.
- **An engine no longer buys a stock again while it still holds the shares half of an earlier trade** whose option already closed (switch: Owner Settings `ENGINES_HELD_HALF`), and a trade that sold part of itself counts toward the limits at what is left.
- **The check before each option buy learns from skipped trades** (Owner's yes; switch: Owner Settings `ENGINES_SKIPPED_MOVES`). They were meant to count, but were stored without the stock's prices. One skipped trade a stock counts at a time, from now on.
- **The credit spread keeps its vote after a three-day weekend** (Owner's yes). The market read dropped it as too old on the first session back, seven times in 2026. Top Picks and the engines both read it, so it can change which trades open on such a day; new Top Picks trades carry a dated Track Record divider.
- The Fundamentals rank compares earnings with the same quarter a year ago by date, so a missing quarter no longer shifts the comparison. The engines' data checks leave out a 3-month VIX that stopped updating and check the high-yield spread's age and range.

## 2027-01-01

### Added

- **All picks recommends only its best picks** (#1220, $0, no AI call, no new PropLine request; no pick on another page changes): a bet is recommended only when its price pays 2% or more over what it needs after fees, three or more other places price that exact bet, every one of them agrees, its chance is 40% or more, the price was in the newest read and the player is not on the injury report. Every posted line is checked, on both sides. The rest is folded away, each with what it lacked. Replayed on closing prices of December 3 to 19 (almost all NBA): 286 bets, 12 cents back per $1, likely between 1 and 24 cents; the bar was found on those same games, so it is promising and not proven, and the page says so.
- **All picks keeps score of its best picks** (#1220): each is kept at its first price, graded after its game and shown as won, lost and return per $1, good or bad. `sports_all_picks` returns the same flag, reason and score.
- **All picks: tap a line to see why it is there** (#1219, $0, no AI call, no new PropLine request; no pick changes): the price in words (what it needs to win, what the other sportsbooks say, what $1 returns on average), reasons marked For, Against or Note from stored records (his last 10 games against the line, our forecast where it has earned a say, Kalshi's traders, books that moved, the injury report, weather, both teams' form), and every place that takes the bet with what it needs. The Sports MCP's `sports_all_picks` returns the same reasons.

### Changed

- All picks shows how its best-pick bar did on the days it was found on and on seven later days it had never seen, where the good result did not hold up, and says the bar is not proven. The connector's `sports_all_picks` warning says the same. Words only: no pick, rule or number on a line changes ($0, no AI call, no new request) (#1223).
- All picks: no player is a best pick when that sport's injury report could not be read or the sport has none, and the page says so ($0, no AI call, no new request); moneylines are not affected (#1222).
- All picks: a best pick on a player waits for his stats, 3 days at most, before it counts, so an NFL game whose snap counts land first is no longer scored as if he had 0 ($0) (#1222).
- All picks: every line opens with at least one plain reason: a player with fewer than five stored games with this team gets a note that says so, and a line with nothing else on record says the price is all there is to go on ($0) (#1222).
- Best bets, the outlier-book list and the payout comparison count Novig's and ProphetX's trading fee, so +100 there reads about -103, and each reason says what the app shows. Best bets never names Pinnacle or Unibet as the place to bet. New picks are marked `best-bets-4` and `grade-board-3`; older ones keep their own rules ($0, no AI call, no new request) (#1221).
- Futures: a favorite's chance no longer reads too low (about 4 points too low on average before). Each chance now sits between its bid and ask and a market still adds up to 100%. The 1-day and 7-day moves restart (#1221).
- The payout comparison ranks apps by the average return per $1, so a flex entry's smaller payouts count (#1221).
- All picks no longer names Unibet (it left the US) or Pinnacle (it takes no US bets) as a place to bet; their prices still count in the chance (#1219).
- All picks counts ProphetX's new fee (0.025 x price x (1 - price) a contract since December 9) instead of 2% of winnings; a ProphetX price reads 0.1 to 0.3 points worse (#1219).

### Fixed

- **Who controls Congress is filled in from January 3, 2027** (#1194, Party tracker, the Valuation lab's party line, and the politics line and macro fit in Top Picks; Owner-only, $0 AI). Democrats hold the House (260 to 175) and the Senate (54 plus two independents who caucus with them, to 44) after the 2026 elections. The tables ended on January 3, so the Party tracker would have lost its "who is in office" line after the January 4 close, and Top Picks would have kept reading a Republican Congress. Every date before January 3 reads as before. Top Picks reads control on the day of the build instead of the last close. In a replay of December 24 the change moves the macro fit of 36 of 69 stocks by 0.03 point at most, changes no grade and blocks no new call or put. A stretch that opened less than 90 days ago shows its total return without a yearly rate. A new test fails when the two tables disagree.
- NFL picks are no longer left out of the record as "did not play" when the stats land after the final score: they wait up to 3 days, and the 25 affected picks to December 20 are graded again at the next data run (#1221).
- Line moves: a book that pulled its line leaves the books' range instead of reading as 0. Pick Builder: the "Use X%" chips switch off while a changed line is being checked, and an answer for the old entry is ignored (#1221).
- Kalshi: two games between the same teams on back-to-back nights match the right night; Bilbao, Köln and M'gladbach are recognized; its own low and high totals are kept (#1221).
- **All picks showed a percent that did not match its price** (#1219): the lowest sportsbook's chance stood beside a price judged on the middle of the others, so good lines read as losing bets (63% shown where the price was judged on about 67%). Each line now shows the chance its price is judged on and what that price needs.
- All picks no longer offers a second sportsbook that pays too little, says so when even the best price does, and gives a player line "Good price" only with three or more books (#1219).
- The hourly Sports scan reads every Kalshi game line again (#1219): Kalshi refused part of a fast burst (7 of soccer's 28 lists in a check on December 31), so some games had no Kalshi price. Reads are now spaced and a refused one is asked again.
- **Sports scans no longer depend on GitHub's morning timer at the weekend** (Owner's data gathering review, build 69; $0, no AI call, no pick or grade rule): every morning trigger came more than five hours late on Dec 26 and 27, so on that Sunday no props scan ran between 5:42 AM and 1:37 PM ET and the 1 PM NFL games had no usable closing price. The props scans that start from 10 PM ET on Friday and Saturday, which arrive on time, now start the next day's game-day keeper. It sleeps through the night, and the first props scan runs at 9:37 AM ET (10:37 in summer), then hourly; a second start only waits as a spare, so nothing is scanned twice. Off with the keeper: repo variable `SPORTS_SUNDAY=off`. (#1182)

## Older changelogs

- [2026-12](docs/changelog/2026-12.md)
- [2026-11](docs/changelog/2026-11.md)
- [2026-10](docs/changelog/2026-10.md)
- [2026-09](docs/changelog/2026-09.md)
- [2026-08](docs/changelog/2026-08.md)
- [2026-07](docs/changelog/2026-07.md)
- [2026-06](docs/changelog/2026-06.md) — 458 entries
