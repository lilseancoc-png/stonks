# Sports (Owner-only)

Production refreshes and connector misses run in [GitHub Actions](../sports-deployment.md#on-demand-sports-refresh). Existing sports feeds, saved-board eligibility, payout validation and expiration rules still apply.

Private NBA, NFL, MLB and soccer research for the two site owners (MLB and
soccer since 2026-12-01, see "MLB and soccer" below). It collects game and
player history and helps judge pick'em lines (PrizePicks- or Betr-style
entries of 1 to 6 picks) **on paper only**. Each game also ranks up to two
player props from current PrizePicks lines supplied by PropLine and ESPN
injury reports. It never places a bet, signs into a sportsbook or makes AI
calls. Pick Builder still accepts lines typed by hand or read from a screenshot.

## MLB and soccer (2026-12-01)

Two more leagues on the same stack as the NBA and NFL: the same records,
pages (`sports-mlb`, `sports-soccer`), player pages, stats views, stat
models, team game model, props board, prop track record, Pick Builder and
the MCP Sports tools (each takes `sport: mlb` or `soccer`; until 2026-12-02 the tools' store reader refused MLB and soccer records, fixed then). No AI call, no paid
feed, no new function.

**MLB** (`lib/sports/mlb-statsapi.mjs`). MLB's own free Stats API, no key:
one schedule request per season and the game logs in bulk, 100 players a
request (a season is about 16 requests). Regular season and postseason
only. One row per player per game holds his batting and his pitching line,
so a two-way player (Shohei Ohtani) is one row with both, and his page shows
three hitting and three pitching tiles. 27 stats, 13 modeled: hitters' stats
per plate appearance, pitchers' per batter faced (`plate_appearances`,
`batters_faced` are the volume the forecasts scale). A quality start is 18+
outs and 3 or fewer earned runs in a start. The ingest checks every final:
the hitters' runs must add up to each team's score (`box_runs_off`). One
older season is kept for the model (`modelHistory: 1`). Team codes are the
clubs' own abbreviations fixed by MLB team id (the Athletics are `ath`).
The model does not know the batting order or whether a pitcher starts.

**Soccer** (`lib/sports/espn-soccer.mjs`). ESPN's free site API, no key.
One Sports league covers seven competitions: Premier League (`eng.1`),
LaLiga (`esp.1`), Bundesliga (`ger.1`), Serie A (`ita.1`), Ligue 1 (`fra.1`),
MLS (`usa.1`) and the Champions League (`uefa.champions`); every game and
row carries its `league`, and Player stats and Team stats take a Competition
filter (the team table leaves the Champions League out). The MLS All-Star
game, which ESPN lists among the league's, is left out (2026-12-29); a
finished season that still holds one is read again. A season runs July
to June. Games come from one scoreboard per competition per calendar year;
player lines from one match summary per finished match (about 430 KB each),
read at most 1,200 a run, newest first, so the first runs fill the two
stored seasons and later runs read only the new finals. Minutes come from
the line-up, substitution and red-card minutes (120 after extra time). ESPN
lists substitutes as "Substitute": a substitute takes the position he last
started in, else the position of the player he replaced (`sub_for`), so a
substitute keeper keeps his saves. 12 stats, 8 modeled, per 90 minutes;
ESPN's files have no passes or tackles. Each final's goals per team are
checked against the score (own goals explain the rest).

**Team bets and lines.** Soccer's moneyline is three-way: a draw loses both
team moneylines, and `team: draw` is the draw bet. Soccer bets settle on 90
minutes plus stoppage time: a match that went to extra time was level after
90, so its margin bets settle on 0 and its totals stay open (`extra_time` on
the game). With no handicap line, the expected goal difference comes from
the three-way price. MLB's run line is almost always 1.5 runs either way, so
the expected margin comes from the moneyline (`margin_from: moneyline`) and
the run line is kept beside it. The line archive keeps the draw chance as a
5th field.

**Game context (2026-12-01, `lib/sports/game-context.mjs`, model
`sports-model-8`).** What NBA and NFL already had per game, MLB and soccer now
have too, each a candidate input the refit keeps per stat only where it beats
leaving it out on later dates (the same `GAME_FACTORS` check):
- MLB: the **opposing probable starter** (`opp_starter`: what he allowed per
  batter faced over his last 10 starts, shrunk toward the league with 150
  batters faced, mapped to each hitter stat by `ALLOWED_FOR`), the **park**
  (`park`: runs at the venue against both teams' road games, rolling, shrunk
  with 40 games), the **weather** (`weather`: temperature and wind blowing in
  or out; a dome or closed roof reads zero) and the **batting order**
  (`batting_order`: the hitter's spot once the lineup is posted). The schedule
  request now hydrates `probablePitcher,lineups,weather` (same one request a
  season; no new call in the data job). Pitcher picks get no opposing-starter
  input.
- Soccer: the **posted lineup** (`lineup`, the same starting / bench input as
  the NBA: started against the share of his last 10 he started) and **rest**
  (`rest`: 3 days or fewer, or 10 or more, an international break).
- Live before a game (MCP and player route only): one MLB schedule request
  (cached 10 minutes) for today's probables, lineups and weather, and for
  soccer the ESPN match summary of each match starting within three hours (at
  most four) for the posted XI (`liveGameContext`; a failed read leaves the
  stored context and says `unavailable`). A soccer player not in the posted
  squad, or a hitter missing from the posted order, is flagged
  (`NOT_IN_SQUAD`, `NOT_IN_LINEUP`) and his pick reads "avoid".

**Why a pick is good or bad (`lib/sports/pick-why.mjs`, every league).** Each
pick in an evaluation carries `why`: a lean (good / thin / bad / avoid /
unknown), a one-line summary against what the pick needs, and the inputs one
by one (forecast, recent hits, opponent, home or away, game lines, lineup,
rest, return, teammates out, and for MLB the starter, park, weather and
spot), each marked helps / hurts / neutral and whether the forecast already
counts it. It explains the chances; it never moves one.

**What they do not have.** No free soccer injury report, so soccer availability is read only
from the posted lineup about an hour before kickoff. The books post no soccer
shots, shots on target or saves prices, so those PrizePicks lines have no book
reference. Kalshi game prices, the batter-vs-starter hand, the plate umpire,
Statcast and a closing-odds check came on 2026-12-03 (MLB and soccer data
build, below).

**Jobs.** `sports-data.yml` has an `mlb` job (15 minutes) and a `soccer` job
(30 minutes: the first runs read stored seasons in batches of 1,200), twice a
day beside the NFL and NBA jobs. The hourly props scan
(`refresh-sports-props.mjs`) reads MLB only when a game starts in the next 36
hours (3 PropLine requests a run) and soccer only for the leagues with a match
in that window (2 requests per league; PropLine has no Champions League key).

**Tested.** The adapters ran in a browser on real data (CORS-open APIs read
from the owner's machine, since the build sandbox cannot reach them): MLB
2025 in full (2,477 games, 73,027 player games, 0 rejected, runs check 0 off;
Judge 53 HR, Skubal 241 K and 21 quality starts) and the soccer 2025-26
season in all seven competitions (2,412 matches, 0 rejected) plus 71 current
match summaries (goals over the final: 0). In the MLB off-season the offline
test (`scripts/sports-mlb-soccer-smoke.mjs`, fixtures in
`scripts/fixtures/sports-mlb-soccer.mjs`) and the browser test cover it; the
first live run is the next scheduled data job.

## Ranked cards on NBA Games

The first three visible standard PrizePicks rows from Rankings appear above
the per-game picker. The scan saves the ordered player list with the board.
Manual refresh reuses its line and injury reads. Opening Games or polling a
saved board starts no extra calculation. A newer Rankings visit takes
precedence for that day. Search and the rebounds/assists filter apply before
the three-card limit. A Pass means none of the shown lines qualify.

## Best two props per game

**NBA uses the selective `nba-market-6` picker** (`nba-market-5` before 2026-12-22, `nba-market-4` before 2026-12-13, `nba-market-3` before 2026-12-04, `nba-market-2` before Kalshi's ladders joined the books on 2026-12-03). The board issues a prop
only with a confirmed PropLine starter or reserve, a stable recent role,
no unresolved lineup/workload flags, and at least three current sportsbook
comparisons whose lowest conservative estimate is above 45% (above 50% under
`nba-market-3`; no game cleared that from 2026-11-30 to 2026-12-03). The
Owner Settings switch "Looser NBA price check" (`SPORTS_NBA_LOOSE_FLOOR=0`)
goes back to `nba-market-3`. A 45% to 50% pick is one the books price near a
coin flip, well under the 57.7% a 2-pick power play needs, so the prop record
keeps the rule sets apart (`by_rules`). The hourly scan's log line
`nba: pick checks:` names the check each game stopped at and how many games
had a priced line for both teams above 50% and above 45%; since 2026-12-05
it also counts why lines had no confirmed lineup role (`nbaLineupMiss` in
`lib/sports/nba-lineups.mjs`: feed down or stale, `not_posted` while the feed
still lists the team's previous game, a team code or player id mismatch, two
lineups, posted after tip). A game can have
zero or one standard leg. The daily slate includes qualifying standard and
Goblin More offers across different teams and can pass entirely.

**`nba-market-5` (2026-12-13 audit).** From 2026-11-30 to 2026-12-13 the
selective rules issued no pick in 68 games and the record stopped changing at
its 2026-11-29 write. Read from the code (the scan logs were not readable
during the audit, so unverified): every line needs PropLine's confirmed five
for its exact event and team, read within five minutes, and the hourly scan
rarely lands between the confirmed five being posted and the tip, so nearly
every line passed as `lineup_unconfirmed`. Under `nba-market-5` a lineup
missing for a feed-level reason (`NBA_FEED_MISS` in
`lib/sports/nba-selection.mjs`: feed down or stale, not posted, team code,
posted after the start, two lineups) falls back to the latest ESPN injury
report (already required fresh; a player listed Out or questionable is
skipped as before). The pick carries `lineup: { source: 'injury_report',
confirmed: false, miss }`, `lineup_unconfirmed: true` and a "Lineup not
confirmed" reason line; its expiry follows the injury report, not a lineup
read. A player missing from a posted lineup, or listed under another id, still
blocks. Owner Settings switch "NBA lineup fallback"
(`SPORTS_NBA_LINEUP_FALLBACK=0`) goes back to `nba-market-4`.

The `nba-market-6` record mixes picks from before and after December 29,
2026, 4:36 PM ET. That day the current rosters and missed games went live
(`lib/sports/rosters.mjs`, #1197), which changed who counts as out but not the
rule set's name. Split at that time before you compare its picks.

**`nba-market-6`: the NBA's official injury report (2026-12-22, Owner: "Read
PropLine official_status (the NBA official injury report), with the NBA
injury PDFs as backup").** Teams file the official report with the league,
which since 2025-12-22 posts it every 15 minutes as a PDF
(`https://ak-static.cms.nba.com/referee/injury/Injury-Report_<date>_<HH>_<MM><AM|PM>.pdf`,
US Eastern time; a slot with no report answers 403). ESPN's list was the only
source before, and it can lag a team's filing. `lib/sports/nba-official.mjs`
reads the official designation two ways, one row shape:

- **PropLine's injury feed** (`/v1/sports/basketball_nba/injuries`, the same
  key; one more request per NBA source read, so about 24 to 48 a day at the
  current scan pace): each player's `official_status` (Out, Doubtful,
  Questionable, Probable, Available), `official_reason`,
  `official_report_at` and `official_game_at`. Rows with no official status
  are left out (ESPN's list already has them). A key the feed refuses (401,
  403 or 404) is not asked again for six hours in the same process, so a warm
  Vercel instance does not spend a request on every page or MCP read.
- **The league's PDF** when PropLine refuses, fails or carries no official
  status: the 15-minute slots of the last two hours, then each hour back to
  twelve (18 probes and 9 seconds at most, free, no key, no PropLine
  request), read by a small PDF text reader built in (Flate streams, object
  streams, ToUnicode maps, the text operators; no dependency) and parsed row
  by row (date, time and matchup carry down; "Last, First" becomes "First
  Last", lowercase name particles such as "da Silva" kept; a wrapped reason
  joins its row; "NOT YET SUBMITTED" teams are counted). When a reason wraps,
  the league's PDF can print its first line above the player's row, so that
  piece of text lands on the player above: reason text only, never a
  status.

`overlayOfficial` lays the official rows over ESPN's: for each player the
report lists for a game not started more than four hours ago, from a report
under a day old, his next game's status replaces ESPN's (a game already under
way counts only when no later game of his is listed) (ESPN's wording stays
as `espn_status`, plus `status_source: 'nba_official'`, `official_reason`,
`official_report_utc`), and players only the official report lists are added
(`official_only`). A player it leaves out keeps ESPN's status (a team that has
not filed yet lists nobody). One designation is kept per player, his next
game's: on a day the report lists a player only for tomorrow's game, tonight's
pick on him reads that status (it can only skip a pick, never add one). So a player the league lists Available or
Probable plays, and one it lists Out or Doubtful is skipped even when ESPN
lags. Everything that reads `injuries.reports` gets it: the props board,
best bets, safe overs, the teammates-out forecast input and the MCP
(`sports_get_player` and evaluate show `status_source`, `espn_status` and
`official_report`). The official report never replaces a failed ESPN read:
ESPN's list also holds players out long term and games the day's report does
not cover yet, so with ESPN down the board still waits. The injury-report
lineup fallback names which report it read (`lineup.report`: `nba_official`
or `espn`); issued picks keep `injury_source` and `official_report_utc`, and
`availability` rows keep `status_source`. The scan log adds
`official=<state>:<source>` with counts only (players, matched, changed,
added, teams not submitted; on the PDF path the PropLine state and probes),
and Data Health a `nba_official` feed state. Owner Settings switch "NBA
official injury report" (`SPORTS_NBA_OFFICIAL_INJURIES=0`) goes back to ESPN
only (`nba-market-5`). The overlay is data, so the other rule sets (3, 4)
read it too while the switch is on. The PDF reader is checked on PDFs the test
builds, not on a real league file (the build sandbox cannot reach nba.com):
the first live reads show in the scan log, and a PDF that reads but yields no
rows is `unparsed`. No AI. Test `node scripts/sports-nba-official-smoke.mjs`
(run by `sports-nba-smoke`).

**Pass log and freshness (2026-12-13).** Each NBA scan under the selective
rules writes, per upcoming game, why it had no pick pair into the prop record
(`passes`, `nbaGamePassEntry` / `notePasses`): the last check's reason and
line counts per check, the rebounds/assists picker's reason, scans per reason,
first and last check; a scan whose PrizePicks, injury or book feed failed logs
that (`blocked`) before it stops. The record's `checked_utc` is the last scan;
`updated_utc` stays the last pick or closing line. `propRecordView` returns
`freshness` (last pick, last write, last scan, `stale` after 2 days for NBA,
8 for NFL) and `pass_log` (last 14 days by reason, latest 30 games); the
record page shows both and MCP `sports_get_prop_record` warns `STALE_RECORD`.
The record (`cohort`) and `nba_research` (`cohort`, `issued_by_rules`) are
different cohorts: the research collector's first captured pair per game
under the nba-market rules, graded by the collector, against the record's
first issued pick per team under every rule set, re-checked for freshness
when written and skipped on a scan whose book feed failed.

The **Rebounds & assists** toggle uses those same checks and requires
agreement from a separate player-tracking forecast. It displays qualifying
individual props and compares two-player combinations across games.
Archived NBA picks retain their original scoring version. [NBA selection details](nba-market-strategy.md#selective-issuance-and-the-rebounds--assists-picker)

**NFL uses the sportsbooks' prices (`nfl-market-1`, 2026-11-30).** On real
PrizePicks lines the NFL model scored worse than a coin flip for every stat
(Brier 0.252 to 0.281 against 0.25), and the record stood at 37 wins and 51
busts (42%), below the 57.7% break-even. So the model no longer chooses NFL
picks: for each team, `selectNFLProps` (`lib/sports/nba-market.mjs`) takes the
PrizePicks line whose **lowest** no-vig chance across three or more books is
highest (`nbaMarketForProp` with `sport: 'nfl'`; the lowest book guards
against picking a line one stale book misprices). A team with no line priced
by three books gets no pick, and a failed book read issues none; the model,
recent form and the matchup stay under "Why". The board asks PropLine for
`lines`, `injuries` and `reference` (one book request per two-minute cache
window while open; the scheduled scan already read them). Nothing was fitted
to the NFL record. Expect the books' own accuracy (about 52 to 55%), not a
proven edge.

**"No edge" label.** `propEdge` (`lib/sports/prop-record.mjs`) reads the
record: the current rule set is the newest pick's `rank_version`, and the
label reads "Edge shown" only when that rule set's whole Wilson 95% range is
above the 57.7% break-even with 300 or more decided picks (`PROP_EDGE_MIN`,
30 until 2026-12-29). From 30 (`PROP_AHEAD_MIN`) the same range reads "Ahead
so far, not proven", as for the best bets' record: luck gets a new chance on
every game day. The MCP keeps its `NO_EDGE` warning until the edge is shown.
It shows on the NFL board, on every NFL pick, on the prop track record and in
the MCP (`edge`, warning `NO_EDGE`). The record also splits `by_rules` (never
reset; each rule set counted apart) and `by_book` (books at or above
break-even, 50% to break-even, under 50%, no book price), with a books'
chance check (`book_check`).

`SPORTS_NFL_BOOK_PICKS=0` (Vercel) puts the board back on `props-rank-3`, the
historical ranking described below. The scheduled scan does not read it, so
its picks keep the book rule; every pick is stamped with its rule set.

Set **`PROPLINE_API_KEY` in Vercel** (server-side only). Get a free key from
[PropLine](https://prop-line.com/odds-api/book/prizepicks); its published free
plan includes 1,000 requests/day, no card. Do not commit a key. For local
checks, use an ignored `sports.env` with `node --env-file=sports.env ...`.
No extra Vercel function is needed. The background recording job also needs
the same key as the Actions secret `PROPLINE_API_KEY`.

The NBA/NFL game boards call `GET /api/auth/me?sports=props&sport=nba|nfl&tz=...`.
The existing signed Owner gate runs **before** any provider request. Every
response is `private, no-store`; only server-side calls carry the feed key,
in the `X-API-Key` header. One bulk request per league gets its supported
markets, not one request per player or game. Concurrent warm-function calls
share a two-minute cache. The visible page refreshes every two minutes;
manual refresh uses that same cache. Hidden pages stop polling. Provider
quota/access/outage errors get explicit empty states, without stale picks.

**Saved board (2026-12-22, `lib/sports/saved-board.mjs`, `saved-board-1`).**
Until then every open of a props page, and every poll while it stayed open
(the NBA page forced a fresh feed read every 30 seconds to five minutes),
rebuilt the whole board on Vercel: PropLine, the model over every line, the
line history and archive writes and the pick record. Now each full props scan
saves the board it already built (`<sport>/props-board.json`: the view the
page gets, without its internal indexes, after the picks and the NBA research
snapshot are recorded, with the outlier-book tags added on a copy) and the
page serves that copy: one store read, no PropLine request, nothing written.
Sleeper, weather and the reason paragraphs are added at each serve from their
own records (they are left out of the saved copy, so a dropped tag never
lingers). The copy is served only while it fits: the same rules (the NBA
picker version, NFL book picks, the stale-line, outlier-book, Kalshi-ladder
and line-history switches; `boardRules`), the Pacific zone the scan builds in
(the page's default) and today's date there, at most 90 minutes old, and for
NBA no Owner-entered payout in force (that board is priced for one Owner).
Otherwise the page builds the board live as before. "Refresh lines &
injuries" always builds live with a forced feed read and saves its board too
(`by: page`; a slower, older build never replaces a newer copy), so the next
poll shows it. Polls never force a feed read: they look for a newer board
every two minutes (`refresh_after_utc`). The board says where it came from
("Board from the props scan at 3:31 PM (12 min ago)"). Each pick keeps its
own deadline: an NBA pick needs prices under five minutes old, so on an older
copy it shows "Prices checked at ..." and the add, evaluate and slate buttons
wait for a refresh; between scans the board is as of the last scan. Owner
Settings site switch `SPORTS_SAVED_BOARD` (off = every open and poll builds
the board live, polls unforced). No AI, no new request; it removes most
page-side PropLine reads and rebuilds. Test: `node
scripts/sports-saved-board-smoke.mjs` (run by `sports-props-smoke`) and
`scripts/sports-props-browser.mjs`.

**Boards are built on Vercel only on Refresh (2026-12-24, `refreshOnly`).**
Vercel paused the site on Dec 17 at the free plan's 4 hours of server time a
month, and a board the page builds itself is the heaviest thing the site does
(up to a minute of CPU for a full NBA slate). So an open or a poll no longer
builds one when the saved copy does not fit: a copy up to 24 hours old
(`SAVED_BOARD.pageMaxAgeMin`), or saved the day before, is served with its
age, without games that have started, and with every pick closed 90 minutes
after it was saved, so nothing is added from old prices. A copy made under
other rules or none at all gives `state: needs_refresh`: an empty board that
says to press Refresh. "Refresh lines & injuries" (and Refresh lines on the
Props board tab, `pageSlate` in `lib/sports/mcp-slate.mjs`) builds live as
before and saves the board. One exception still builds on its own: an
Owner-entered NBA payout in force, since that board is priced for one Owner.
The Sports MCP tools are unchanged: a call past 90 minutes still builds live.
Owner Settings site switch `SPORTS_REFRESH_ONLY` (off = the page builds as it
did before).

**Saved MCP slate (2026-12-22, `lib/sports/mcp-slate.mjs`, `mcp-slate-1`).**
The heaviest Sports MCP answers (`sports_get_board`, `sports_safe_overs`,
`sports_game_day`, `sports_best_bets`, `sports_build_entry`) and the Props
board tab rebuilt the slate on Vercel at every call: a fresh PropLine read,
the 14 MB line history and the model over every line (about 175 ms of CPU for
the history parse alone). Now each full props scan also saves those answers,
built from the scan's own feed read, into `<sport>/mcp-slate.json` (board for
36 hours, safe overs and game day at the default 10-game window, best bets),
and a call is served from that copy only when a live build would give the same
answer: the same rules (`slateRules`: the NBA picker version, NFL book picks
and 22 Sports switches), at most 90 minutes old, no newer data job run
(`status.last_success_utc`), today's date in ET, built from feeds that read
(`feedsOk`; a failed read is built live so it retries), the call's arguments
inside what was saved (a longer board window, another stat or `min_hits`, a
smaller `overs_per_game` or a best-bets `limit` build live), and every game
the live build would show still in the copy (games that start drop out;
`next_start_utc` says where the copy ends). Best bets is served only while
none of its ranked games has started. A served answer carries `served_from`
(`props_scan`, `saved_utc`, `age_minutes`) and a `SAVED_SLATE` warning; every
tool takes `fresh: true` to read the feeds now. The Props board tab shows "by
the hourly props scan (N min ago)", and Refresh lines builds live
(`refresh=1`). Owner Settings site switch `SPORTS_MCP_SLATE` (off = every call
builds live). No AI, no new PropLine request; one more store write per sport a
scan. The copy is a cache, so the data archive skips it. Test: `node
scripts/sports-mcp-smoke.mjs`.

### All picks page (2026-12-31)

Owner ask: "add a page/new section that just puts all our recommended
player/moneylines. All in one place", "simple and easy to look at, also tells
us which sportsbook to use. Something quick and fast". Page `sports-all-picks`
(first in the tab row; the site still opens on NBA), code `sports/all-picks.mjs`
and `sports/all-picks.css`, record and rules `lib/sports/all-picks.mjs`.

**What is on it.** One line per player and game: the picks the props board
issued, the Best bets player list, and sportsbook props that pay better than
fair (the stronger of two when a player is on more than one list). One
moneyline per game, on the side Best bets picked. Games run a day ahead for NBA
and MLB, two for soccer and six for the NFL. A line leaves when its game starts.

**Which sportsbook.** `playerOffers` and `moneylineOffers` list every place
that takes that exact bet (another number is a different bet) and what it
returns per $1 at the fair chance: the median no-vig chance of the *other*
books, so no book grades its own price. The best one is named first.
PrizePicks has no price, so it counts as a bet that must win 57.7% (a 2-pick
power play pays 3x). Exchange fees are counted: Novig 0.03 and
ProphetX 0.025, each x price x (1 - price) a contract, Kalshi and Polymarket US
from the venue records. The rates, and the books that take no US bets, live in
one table (`lib/sports/exchange-fees.mjs`) that Best bets, the outlier-book list
and the payout comparison read too. The price shown is the one in the app, before the fee. A
price that stood still for two hours while other books moved is never named
first, and neither is one that beats the other books by 8 or more points of
chance (`far`: a wrong price far more often than a gift). A sportsbook prop
listed only for its price drops off when that price does not hold up here.
Unibet (left the US) and Pinnacle (takes no US bets) are never named as a place
to bet (`NOT_IN_US`, 2027-01-01); their prices still count in the chance.

**One percent (2027-01-01).** The percent on a line is the chance its first
place was judged on (`fair` of that offer), and "needs" is what that price has
to win to break even after the fee (`need`), so the percent, the price and the
tag always agree. Until then the page showed the lowest book's chance beside a
price judged on the median, which read as a losing bet on good lines. The
lowest book (`low`) now only decides "Clears". A second place is named only
when it pays at least its need too, and a first place that pays less than its
need is shown without the word "Use".

**Best picks (2027-01-01, `all-picks-2`).** Owner ask: "make sure the all picks
recommendations are the best of the best". A pick is a best pick only when all
of this holds (`judge`, at the place named first):

- it pays 2% or more over what it needs after the fee (`bestEdge`);
- three or more other places price that exact bet, same line (`bestOthers`);
- every one of them, even the lowest, gives it a better chance than the price
  needs (`low` of that offer);
- its chance is 40% or more (`bestChance`);
- its price, and each price that vouches for it, was in the newest read
  (`seenIn`, from the closing-prices file), is not old and is not far from the
  others;
- a player is not on the injury report. When no report was read for a sport, or
  it has none (soccer), no player there is a best pick (`no_report` on that
  sport); its moneylines still can be.

Every posted line of every player is checked on both sides (`bestPlayerLines`),
and both sides of every moneyline, not only what other lists named. One best
pick a player and game, one a game for moneylines. Best picks lead the page, the
one that pays most for its chance first; only they say "Use". Everything else is
folded as "other picks we do not recommend", each with what it lacked (`miss`:
few, old, edge, low, chance, hurt, report). A list past 90 minutes holds no best pick.
On a day with none, the page says so.

**What supports the bar, and what does not.** Replayed on the stored closing
prices of December 3 to 19, 2026, every fee counted, one line a player and game:
286 best picks in 93 games returned +12.3% a bet (95% range by game +0.8% to
+23.8%), won 55.2% needing 49.4%. Lines that paid as much but where the others
did not all agree: 643 bets, +1.1% (-6.1% to +8.2%). 278 of the 286 were NBA;
8 NFL lines and no moneyline are too few to say. The bar was found on those same
games. An earlier figure of 483 bets left Polymarket US's fee out and is not used.

**It did not hold up on new days.** The same rule, unchanged, was run once on
December 20 to 26, 2026, games it had never seen, with the measure and the pass
mark written down first (January 1, 2027): 187 best picks in 60 games returned
-4.0% a bet (-17.5% to +9.4%), won 46.0% needing 48.2%. NBA: 176 bets, -4.2%
(-18.3% to +9.8%); 11 NFL lines are too few to say. Lines that paid as much but
where the others did not all agree: 386 bets, +4.9% (-6.1% to +16.5%), so "all
agree" did not help either. The range tops out below 12.3%, so that size did not
hold up; whether the bar makes or loses a little is not known. The prices
themselves claim about 5% for these bets, and seeing a true 5% takes about 1,500
to 3,000 graded picks. The page shows both results, and `sports_all_picks` says
both in its `NOT_PROVEN` warning. Not in that test: the price at first listing,
the injury report, moneylines.

**Its own score (`lib/sports/all-picks-record.mjs`).** Each best pick is kept in
`<sport>/all-picks-record.json` at its first listing, at that price and place,
and graded after the game by the Best bets rules (a player who did not play is
void, a tie returns the stake). Profit per $1 is 1 / `need` - 1, fees paid. A
player's stats may come up to 3 days late (`late-stats.mjs`, the one rule every
Sports record uses: NFL snap counts can land before the stats, and every player
then reads 0); a file that did not load never voids a bet. The page shows the
score in one line, good or bad: too few to judge under 30 bets or 10 games,
"ahead so far, not proven" from 30 when the whole 95% range is above zero,
"ahead over N bets" from 300, "these have lost so far" when the whole range is
below zero. Graded rows past 4,000 fold into sums by whole dates.

**Tags (`tier`, before best picks).** clears: PrizePicks takes this exact bet and
the lowest of three or more books' no-vig chances is at or above 57.7%.
good_price: the place named pays 1% or more over fair (a player line also needs
three books). model_lean: Best bets' own. They still order the folded picks and
ride the MCP. The page says no list has a proven edge.

**Why? (2027-01-01).** Owner ask: "expand or click to see an explanation as to
why it's recommended". A tap on a line (or its Why? button) opens: the price in
words, from the line's own numbers; reasons marked For, Against or Note; and
every place that takes the bet with what it needs. The reasons (`why`, written
by the props scan, `lib/sports/all-picks-why.mjs`) come from stored records
only: the last 10 games with his team against the line (60% for, 40% against, a
tie left out and named; a note says so when fewer than five are stored), our
forecast (never counted on a stat that did no better than a coin flip at real
lines), Kalshi's traders at the same number, books that moved after PrizePicks
set its line, the injury report and the weather; for a moneyline the team model (counted only where it leans and has
earned it), the books' move since the first read and both teams' last 10. A
reason never moves a percent, a tag or the order. A line with nothing else on
record says that the price is all there is to go on. No AI. If the reasons
fail, the list is saved without them and the scan log says so.

**Cost.** Each full props scan saves `<sport>/all-picks.json` from what it has
just stored (no PropLine request, no AI). The page (route op `picks`) and the
MCP tool `sports_all_picks` read the four records and build nothing: about 9 ms
of CPU on a very busy day. A scan that could not read the lines keeps the older
copy; the page shows its age, warns past 90 minutes and drops it after 36
hours. Nothing here changes a pick or a rank on another page, or any other record. "My sportsbooks" is
kept on the device (`stonks-sports-my-books-v1`). Owner Settings site switch
`SPORTS_ALL_PICKS`. The record is a cache, so the data archive skips it. Tests:
`node scripts/sports-all-picks-smoke.mjs` (run by `sports-best-bets-smoke`) and,
after `node sports/build.mjs`, `node scripts/sports-all-picks-browser.mjs`.
Copying picks into a sportsbook app is a later idea, not built.

`lib/sports/prop-sources.mjs` normalizes PropLine's odds-compatible format
and ESPN's public league injury endpoint. Per-game picks use PrizePicks
full-game, main, standard offers. NBA slate mode also accepts explicitly
tagged Goblin More offers. Suspended markets, Demons (read apart as
`demon_lines` since 2026-12-02, for the MCP board only), restricted sides,
started events and stale lines are excluded. Numeric `+100` prices in a DFS feed are synthetic
and **never** treated as a market probability or an entry payout. New lines
replace the prior snapshot; this feature does not buy the provider's paid
historical-line service. A missing `PROPLINE_API_KEY` produces a setup state.

`lib/sports/props.mjs` joins the exact home/away franchises and kickoff
(within ten minutes), then joins an ESPN player ID when present or an
unambiguous normalized player name **on one of those teams**. It uses the
player's current team stint, requires eight usable played games, and ranks
only games not yet started. History stops before the target game's date.
NFL Rams lines and injury reports normalize to nflverse's `la` team id.
Provider kickoff times are checked on cache hits, at ranking and again when
recording; the earlier known kickoff closes a selection and expires its UI.
Exact ESPN athlete ids take precedence over similar names in injury reports.
Since 2026-11-11 (`playerFor`) a name also matches a common short form on the
same team and last name (Herb / Herbert Jones, CJ / C.J. McCollum; two
possible players is no match); a line whose player now plays for another
team than his last stored game (NBA: the only player of that name in the
league; NFL: `players.csv` says so) is skipped as `team_changed` rather than
ranked on his old role, and an NFL player not on the active roster is skipped
as `not_on_active_roster`. The props job logs how many lines matched by id,
by name and by variant, and how many names matched no one (counts only).
An explicit clearance such as "no minutes restriction" does not exclude an
available player; actual restrictions still do.

**Teams today, and who is out** (`lib/sports/rosters.mjs`, 2026-12-29; Owner
Settings site switch `SPORTS_ROSTERS`, `0` = as before; no AI, no PropLine
request):

- NBA and MLB: the data job reads each player's team now, from ESPN's 30
  roster files (`readNbaRosters`) and from MLB's own people list, 100 players
  a request (`readMlbTeams`, about 19 requests). A farm club counts for the
  big-league club that holds his rights. Stored on the player: `team`,
  `roster_team` (null: on none) and `roster_date`. Before, a player's team was
  the team of his last game, so a trade, a waiver or a winter move did not
  show until he played again. MLB keeps listing some unsigned free agents
  with their last club.
- A roster counts only when it was read on a later day than his last game
  (`rosterTeam`). A line for a player who has moved is skipped as
  `team_changed`; the page shows the new team and its next game; an upcoming
  game's panel drops him from the old team and lists him with the new one
  (`new_team`). On no roster: "Not on a roster now" and no next game, but his
  lines still match by name (`currentTeam` falls back to his last team).
- When a source is down or half read, nobody is moved or marked out: "on no
  roster" needs all 30 NBA files, a name on two rosters is ignored, the read
  stops after three misses or 90 seconds, and players keep the last good
  answer until they play again. The job's status counts it
  (`integrity.rosters`) with a warning.
- NFL: a regular who is off the active roster in `players.csv` (injured
  reserve, PUP, suspended, released) or now on another team counts as out
  for his teammates even when ESPN's report, 25 names a team, leaves him out
  (`nflRosterAbsence`). A report that lists him wins, and a practice-squad
  player is never counted. The board lists him with `status_source: 'roster'`.
- NBA missed games: box scores have no line for most injured players, so a
  finished team game without one counts as missed when it falls between two
  of his games for that team, or after his last one while today's roster
  still has him there (`missedGames`). Never before his first game, between
  two teams, or for a game whose box score is not in. Worked out when read,
  never stored: "Without this teammate" splits, the role check, the page's
  log, `games_missed` and the season table's missed count use it. Averages,
  charts and the forecast model do not.
- What that does to NBA picks: a game with a rotation player out was nearly
  always passed on (`role_uncertain`), because fewer than three games without
  him were on record. Many now have them. Replayed on 21,402 PrizePicks
  mirror lines (December 2025 to November 2026, only earlier games used, the
  day's real absences as the report): lines past the role check go from
  4,044 to 7,401. The forecast's side was right on 52.2% (± 0.8) of the new
  ones and 50.1% (± 0.8) of the ones that passed before, so they are no
  worse; the rank score and the minutes scenario score the same as before.
- A saved board does not check `SPORTS_ROSTERS`, `SPORTS_NFL_QB_STARTS` or
  `SPORTS_NFL_FILL_IN`: it changes at the next scan or Refresh.

Player search and the page fold ø, æ, œ, ß, ə, ł, đ, ð, þ and ı to plain
letters (`foldName`), and a name with an apostrophe or dots is found without
them ("deaaron", "cj").

Each candidate uses a sample-discounted last-20 hit rate; where a fresh
fitted model covers the stat, the rank combines that history with the model's
worst chance under a ±10% workload change (experimental models receive a
penalty). Other evidence includes last 5/10 form, minutes or opportunities,
opponent defense by position and its league rank, player/opponent and
home/away splits, rest/back-to-backs, current injuries, and teammate DNP
splits when at least three relevant games exist. Defense is not counted
twice when the fitted model already includes it. Missing inputs are stated.
Unresolved teammates and a falling workload reduce the rank; unavailable,
questionable, day-to-day or restricted players cannot be selected (counted
in `skipped` as `out` or `questionable` since 2026-12-11; before, one
`availability_unresolved_or_out` count). The MCP board (`sports_get_board`)
keeps a questionable or restricted player's lines, tagged `availability`, so
a star listed day-to-day is still visible, and names each NBA team's top
three regulars (28+ minutes over the last 10 games) that have no line
(`stars_without_lines`, `STAR_NO_LINES`; `starsWithoutLines`). A report that
says he "will not play" counts as out. The
injury feed itself must be current within 30 minutes. "Not listed" is not
presented as a confirmed starting lineup. Injury text and both source times
are visible on every game.

Select the highest rank on **one player from each team**; fewer than two stay
explicitly unfilled if no posted line or sufficient evidence is available.
The **experimental rank score is not a calibrated win probability**. Stats
without a current fitted model are labeled **History only**. A limited
[archived-line backtest](prop-backtest-2026-11-05.md) checks the statistical
selector; the full injury-aware live system remains unvalidated. The individual
picks are not a priced same-game entry: Add to Pick Builder copies the
player, game, stat, side and line, leaving chance and payout for that page's
normal evaluation. No paper entry is saved automatically.
Ranking version `props-rank-3` requires one player from each team in both
live selection and recording, including a later fill of an empty second
slot. Earlier records remain immutable. Version `props-rank-2` fixes NFL
workload selection: receiving props
use targets, rushing props use carries, passing props use pass attempts, and
combined yardage uses the relevant combined opportunities. Existing issued
picks retain their original version and analysis.

Offline checks: `npm run test:sports-props` (also part of `test:sports`).

## Prop track record

The **Prop track record** view on both league pages is independent of the
manual Pick Builder journal. It freezes the **first issued picks per game
(from `props-rank-3`, one player from each team)**, adding a second slot later
if the first scan only found one. Later live rankings cannot replace a tracked player or change
the recorded line, direction, score or evidence. Every record includes its
pregame issue time, source observation times, version, injury statuses and
original reasoning. Only actual pregame issues are recorded; historical
games are never backfilled with hindsight picks.
New snapshots also keep numerical workload, defense, rest and split features
as structured fields for later analysis, alongside the readable evidence.

Records live at `_stonks/sports/v1/{sport}/prop-record/{season}.json`,
outside stock generations, under an R2 lease shared by the page and the
background job. A record failure is visible on the board. Files are capped
at 5,000 picks per season and the store's 24 MB limit; the code never drops
old picks to make room. The UI reads the current and previous stored season;
older season files remain retained privately for future research.

`.github/workflows/sports-props.yml` scans both leagues hourly at :37 from
14:37 to 04:37 UTC (9:37 AM to 11:37 PM Eastern in winter), 15 runs a day,
plus manual dispatch, even when no Owner has the site open. It runs
`scripts/refresh-sports-props.mjs`, shares the exact page ranking and capture
code, and logs only counts. Six bulk odds/lineup requests a run (four NBA and two NFL) is
about 90 a day. `.github/workflows/nba-prop-research.yml` captures NBA
research evidence at :22 and :52 from 16:22 to 03:52 UTC, 24 runs a day,
each eight minutes before a possible on-the-hour or half-hour tip-off;
three requests a run is 72 a day. That totals about 162 of the free 1,000
PropLine requests a day before tracking refreshes and interactive use.
Those counts are from 2026-11-17 and are out of date. Measured from the scan
logs (PropLine's own `X-Daily-Used` count, 2026-12-22): a scan spends about 4
requests per sport it reads (lines, book prices, game lines, extra books;
NBA adds lineups and the official injury report), the key reached about 313
on 2026-12-21 (NBA, NFL and soccer, evening scans every 30 minutes) and about
750 on 2026-12-11, its highest. MLB adds a fourth sport from late March, so
the scans now keep to a budget (below).

**PropLine request budget (2026-12-22, `lib/sports/propline-budget.mjs`,
`propline-budget-1`).** Before it asks for anything, each scheduled scan reads
the day's count from `markets/feed-health.json` (the highest `X-Daily-Used`
any sport saw on its last scan that UTC day, so it lags by one scan) and each
sport's own requests today (`propline_spent`, the sum of its scans'
`propline_requests`). Under 75% of the day's limit every read goes out as
before. From 75% (`tight`), or once a sport is past its own share (NBA 35%,
NFL 25%, MLB 20%, soccer 10%) while the key is past 60%, the scan leaves out
the extra-books request (Underdog, Polymarket US, Hard Rock and the pick'em
apps: book grid and line history only, never a pick). From 88% (`low`) it
also leaves out the game spreads, totals and moneylines (best bets and the
team panels keep the last archived line), the NBA research collector reads
nothing, and the data job's NBA tracking refresh reads at most 12 games. From
95% (`stop`) it also leaves out NBA lineups and the data job skips the
tracking refresh. PrizePicks lines, the sportsbook player prices and injuries
always read; the 10% left is for the Owner's board and the MCP. At 95% NBA
picks lose one input: with no lineup read the miss reads as a feed outage
(`feed_down`), so the injury-report stand-in applies and each pick is marked
lineup-unconfirmed, but the starting role is unknown and the "confirmed
inactive" skip is not available. The scan log prints `propline_sent=` and `budget=` per
sport, and a line naming what it left out; the MCP's `get_data_health`
shows each sport's requests today and its level (`sports_feeds.propline_by_sport`). No new request, no AI call, and no pick input changes below 95%. Owner
Settings site switch `SPORTS_PROPLINE_BUDGET` (off = every read, as before).
Test: `node scripts/sports-propline-budget-smoke.mjs` (run by
`sports-props-smoke`).

Until
2026-11-30 the research record's closing-line value counted only a capture
within ten minutes of the start, which no capture met (0 of 173 games: the
on-time dispatch lands on the hour and the backup cron starts hours late), so
it now counts a capture up to two hours before the tip
(`NBA_CLOSE_WINDOW_SECONDS`) and shows the median lead.
Until 2026-11-17 the props scan ran every 30 minutes around the clock (48
runs) and the research collector every five minutes (150 runs); the Owner
cut both. Measured 2026-11-10 to 11-17, GitHub's scheduler started the props
job only 3 to 5 times a day and the NBA collector 2 to 4 times a day (GitHub
drops scheduled runs when it is busy), so the real counts were far lower;
dispatching both from cron-job.org at the same times, as the market
workflows are, would make the closing captures land on time. Since
2026-11-20 the hourly flow scan and every Daily dispatch (both on time from
cron-job.org) run `scripts/sports-on-time.mjs`: it reads each sports
workflow's newest runs and dispatches the props scan or the research capture
when its hour is in the plan and nothing started in the last 40 minutes, and
the data refresh when its 13:20, 13:50 or 22:30 UTC slot has no run yet
(`lib/sports-on-time.mjs`; since 2027-01-02 a slot counts after 5 minutes, 20
before, and 13:50 is a second morning try for box scores that were not out at
the first). That covers 13:30 to 00:00 UTC on
weekdays; evenings and weekends still rely on the crons. Since 2026-12-22
Saturdays and Sundays have a keeper of their own
(`.github/workflows/sports-sunday.yml`, `lib/sports-sunday.mjs`): GitHub
dropped every Sunday props scan between 05:43 and 23:05 UTC on 2026-12-13
(and on Saturday 2026-12-19 none ran from 4:37 AM to 1:47 PM ET, with NFL
games at 5:00 and 8:20 PM), so 30 morning triggers each weekend day (every
10 minutes, 12:07-16:57 UTC) try to start one run, the first that gets in stays
up, sleeps, and runs the same on-time check at :37 past each hour from 13:37
to 22:37 UTC (8:37 AM to 5:37 PM ET in winter). Before GitHub's 6-hour job
limit it starts its own follow-up and stops. Later triggers wait their
turn (GitHub keeps one waiting and cancels the older); one that gets in after
a keeper ended takes over from that hour and at worst repeats that hour's
check, which dispatches nothing that started in the last 40 minutes. There
is no "another keeper is up" check: the concurrency group already runs one
at a time, and the GitHub API can still list a keeper that just ended as
running. On Dec 26 and 27, 2026 none of those triggers landed before 12:37
and 12:58 PM ET, so since 2026-12-28 the props scans that start from 10 PM ET
on Friday and Saturday (cron-job.org sends them on time) start the next day's
keeper as well (`seedKeeper`, the `weekend-keeper` job in `sports-props.yml`;
the whole hour counts, not one scan's minute, and a scan in the small hours
counts too). That keeper sleeps through the night, hands over after 5.5 hours
and runs the first check on time; a second start waits in the queue as a
spare. A trigger that lands on Sunday evening stops instead of waiting for
Monday. It adds no AI call and no new
script logic (the check is `scripts/sports-on-time.mjs`), and on an NFL
weekend day it adds roughly 50 to 110 PropLine requests. `SPORTS_SUNDAY=off`
(repo variable) turns it off; test `node scripts/sports-sunday-smoke.mjs`.
The Update checker counts the keeper as stuck only after 6 hours
(`LONG_RUN_MINUTES`) and its replaced triggers as cancelled by design
(`CANCEL_BY_DESIGN`). It fills missed slots only, so PropLine use stays within the planned counts above (at most
about twice that if a late cron run lands right after a dispatch).
`SPORTS_ON_TIME=off` (repo variable) turns it off. Since
2026-11-17 a failed or busy research capture no longer stops the props
record: the run warns with the failure's label (`research=<step>/<kind>`)
and records the props anyway. Since 2026-12-28 a game record over its size
limit (32 MB, 4 MB zipped) that holds only captures it must keep gives up its
raw feed responses, in-between captures first and the newest last, and keeps
every decision, line, book price and pick (`slimForRoom` in
`lib/sports/nba-research.mjs`; the replay marks such a capture `slim`). A game
that still cannot fit loses that one capture; the other games and the index
are saved.
Both production and Actions need the free line-feed key; Actions also uses
the existing R2 secrets and `PRIVATE_DATA_ENABLED` repository variable.

`GET ...?sports=props-record&sport=nba|nfl` grades the frozen picks against
the latest stored **final** box scores (refreshed by the daily Sports data
job), so stat corrections naturally appear on the next read. More/less
strictly above/below the line = win/bust; equal = push; canceled/postponed
games and recorded DNPs = void. Missing final box scores remain pending.
NBA missing players become void only once their team's rows for that game
are stored (NBA box scores list only players who got on the floor); since
2026-12-11 this covers picks under the `nba-market-` rules too, which had
waited as "awaiting stats" for good, and the NBA research record's issued
and paper picks the same way. Missing NFL rows are never an assumed zero. nflverse leaves out a
player with no stat, so a missing NFL row can mean the player sat or played
and recorded none: it waits for stats, and once the game's other rows are
stored and three days of corrections have passed it becomes `no_stats`
("No stat line"), left out of the win rate like a void (since 2026-11-11).
Since 2026-12-13 two cases are settled instead: a player with a stored row
(a stat row or a snap-count zero row, so he played) whose pick stat is blank
is graded with the blank as 0 (`actual_from: 'played_no_stat_line'`; a combo
keeps its present parts), and a missing row in a game whose snap counts are
stored (he had no offensive snap) is a void. `no_stats` is left only when the
game's snap counts are missing. Both still wait the three days first.
These are stat results, not operator-specific reboot/payout settlements.

Win rate excludes push, void, no-stat-line and pending rows. Results are broken down by
stat; the JSON also includes model/history-only and rank-band breakdowns,
plus Brier scores only for saved **model probabilities**, never for rank
scores. The latest 100 picks show in the table (fewer if a response's byte
limit is reached). **Download all research data** assembles every pick in the
loaded seasons in the browser from bounded authenticated pages, preserving
full original evidence and current results. Each server reply holds at most
250 picks and about 1 MB of record data, below Vercel's response limit.

Programmatic readers use `download=1&offset=...` and follow `next_offset`;
the first response provides `as_of` and `snapshot`, which every subsequent
page must send unchanged. Newer issues are excluded from that snapshot. A
late historical write or changed final stat returns 409 and asks for a fresh
download; the browser never offers a partial or mixed research file. Both
reads/export retain the Owner gate. Slower older view responses cannot
replace newer settled results.
The results are a research substrate; no automatic retuning runs on them.

**Closing line value** (2026-11-08). Every pregame scan also looks up the
current PrizePicks line for each saved pick whose game has not started (same
event, stat and player) and stores it as `closing` on the pick: threshold,
side, observation time and the lead before the start. The last one seen wins,
so it is the closing line; the saved line, score and evidence never change.
The record view adds `clv` to each pick (closing line, points in the pick's
favor, beat / unchanged / against, lead, `stale` when the closing line was
seen more than four hours out) and `summary.closing_line` (counts, beat rate,
average points, a half-point histogram, median lead, and the win rate split
by line move) plus `by_line_move`. The page shows saved line → close in the
table, a "Beat the close" fact, the histogram and the split. Test:
`node scripts/sports-clv-smoke.mjs`. No extra feed call: the scan already
holds every current line.

**What the books said, and the last pregame pair** (2026-11-30). Most NBA
picks are issued 12 to 36 hours before the tip, at the first scan that sees a
PrizePicks line, often before the sportsbooks post that player's prices (the
pick then falls back to the rank score). Three reads measure lines against
the books without changing which picks issue:
- `by_book_price` and `by_reprice_watch` on the NBA record
  (`bookPriceBucket` in `lib/sports/prop-record.mjs`): 3+ / 1-2 / no books
  when the pick was issued, and whether 2+ books changed their price after
  PrizePicks last moved the line (`market.movement.watch`). The break-even
  split is `by_book` (both leagues, `bookBand`; 57.7% is the 2-pick 3x
  break-even, 5- and 6-pick flex need about 54%). Every saved NBA pick keeps
  its market block, so these cover the whole record.
- `nba_research.closing_chance`: the books' no-margin chance on each issued
  pick's original line at the last capture with 3+ books within two hours of
  the tip (`head.closing`), the average of exact prices, how often it came true
  and how many cleared 57.7% at the lowest book.
- `nba_research.last_pregame_pair`: each capture with 3+ books on both of the
  board's picks overwrites `head.late` in the research index; the capture skip
  after the tip freezes it. Counted when captured within two hours of the tip.
  Starts with captures from 2026-11-30; the first issued pair is unchanged.
The board and slate cards tag each pick "clears 57.7%" / "below 57.7%" beside
the books' lowest chance (`playableTag` in `sports-client.mjs`). Tests:
`node scripts/sports-clv-smoke.mjs`, `node scripts/nba-alpha-smoke.mjs`.

## Line history (2026-12-03)

Owner ask: keep every change of every line, with the time it changed and
how, and graph it, to see how the line setters and the books price each
player. `lib/sports/line-history.mjs`.

- **What is kept.** For every player the props scan ties to a stored
  player: the PrizePicks standard line, and on NBA the 👺 Goblin and 😈
  Demon lines; each sportsbook's main line for the same player and stat (the
  pair priced closest to even) with its Over / Under American prices and the
  no-vig Over chance; and each game's books' median total, home margin and
  no-vig home win (and draw) chance. A step is saved when a line moves, when a
  book's Over chance moves 1 point or more without a line move (3 points before
  2026-12-31; each day's file says the coarsest step in it as `price_step`),
  and when a standard line leaves the board while its game still
  has other lines ("pulled"; a re-post steps back to a number).
- **When a book last moved.** The checks that ask "has this book moved since"
  (a stale price in best bets, outlier bets and All picks, a pick'em app that
  lags the books, news before books) read `movedAt` (`lib/sports/line-steps.mjs`): the
  last line change or 3-point move, the same size of move as before, so a
  1-point drift never makes another book's price look stale. The time is
  about the one the old steps gave, not always the same: when prices move fast
  it is usually a little earlier. Two readers take the steps themselves and
  shift a little too: the NBA stale-line flag, which compares prices at the
  time PrizePicks set its line, and the count of price changes on a game's
  moneyline, which rises.
- **When.** A step's time is PropLine's own change stamp (`last_change_at`)
  when it falls inside the window since the last step (marked exact), else
  the time of the scan that first saw it. Scans run hourly from 9:37 AM to
  11:37 PM ET in winter (GitHub can start one late), and the Owner props
  board adds one whenever it is opened, so an inexact time is usually good to
  within the hour; the table marks it "scan".
- **Nothing new is fetched.** It is written from the lines the hourly props
  scan (`scripts/refresh-sports-props.mjs`) and the props board already read,
  under its own lease per sport and day, so PropLine requests are unchanged
  and no AI is called. A failed or busy write never stops the scan or the
  board. Pregame only; MLB and soccer are kept the same way on the days their
  scans read lines.
- **Storage.** One gzipped file per sport and ET game date, written only when
  something changed; at most 40,000 player-stat series a day and 96 steps per
  series and source (120 per game). A busy NBA day is about 0.3 to 0.5 MB
  (the smoke test's worst case is about 0.42 MB), so a full season stays far
  inside R2's free tier.
- **Graphs.** The player page has a **Line moves** tab: a step chart per
  stat with PrizePicks, the books' median and range, Goblin and Demon lines,
  a dot and a signed label at each move, each book's Over chance on its own
  chart, and a table of every change (when, source, line, move, odds, Over
  chance; "scan" marks a time read from the scan). Each game panel adds the
  game total and home margin over the day and the players whose lines moved
  most, each opening that player's Line moves tab.
- **MCP.** `sports_line_moves` returns the full path (`paths`: PrizePicks,
  Goblin, Demon, each book and the books' median, with every change) for a
  player or a game, and `game_paths` for game lines; dates before 2026-12-03
  carry `NO_LINE_HISTORY` and fall back to the first and latest line.
  Since 2026-12-09 a path also carries `extra_books` (Underdog, Polymarket
  US, Hard Rock) and `model` (our forecast and last-10 average), and each
  game path `by_book` (each book's own total, margin and moneylines).
- **Switch.** `SPORTS_LINE_HISTORY=0` (Vercel), or the Owner Settings site
  switch "Sports line history" (the hourly scan reads it from the store),
  stops new steps; stored files stay readable.

### Closing prices (2026-12-28)

The steps say when a price moved, but the price a book showed at the start was
only known to within a step, and a line that never moved had no reading near
the start at all. `lib/sports/closing-prices.mjs` keeps each book's exact last
price before the game.

- **What is kept.** One row per book for every player line and every game, in
  one gzipped file per sport and ET game date
  (`<sport>/closing-prices/<date>.json.gz`): when it was read, the line, both
  American prices, the no-vig Over chance to four decimals and the provider's
  change time; for a game, the total, spread and moneyline with their prices.
  Each props scan replaces the rows of the books it read, moved or not. A book
  that takes a line down while posting others has its row marked, and a marked
  row is never read as a closing price.
- **Only before the start.** A game that has started by the time the file is
  written is left alone, since its prices may already be in-play ones.
- **Who writes it.** The props scan only (GitHub), inside the line history's
  own lease, from the lines it already read: no new request, no AI, nothing on
  Vercel. The scan's log says how many prices it kept. A damaged file is never
  started over, and a failure here never costs the steps.
- **Who reads it.** The best-bets record's closing read (below).
- **Size.** Steps of 1 point make the line-history file grow faster, so past
  12 MB (before compression) a day goes back to 3-point steps by itself; the
  ceiling is 24 MB.
- **Switch.** `SPORTS_CLOSING_PRICES=0` (Vercel), or "Sports closing prices" in
  the Sports site's own Settings (saved in the Sports store, where both jobs
  read it): no closing file, 3-point steps, and the
  record reads the close from the steps, as before. Off with the line history.
- **Test.** `node scripts/sports-closing-prices-smoke.mjs` (run by
  `sports-line-history-smoke`).

## Kalshi and Polymarket game lines (2026-12-10)

Owner ask: "sports lines/predictions" from Kalshi and Polymarket, "and anything
else related". Read-only public data: no account, key or order. No AI call.

- **Read (`lib/sports/venue-games.mjs`, `readVenueGames`).** The hourly props
  scan reads three free, keyless feeds for every game in the next 48 hours,
  in parallel inside 40 seconds (25 until 2027-01-01), and writes `<sport>/venue-games.json` (only
  when a venue answered): Kalshi (`KX<league>GAME`, `SPREAD`, `TOTAL`,
  `TEAMTOTAL`; soccer per competition), Polymarket US
  (`gateway.polymarket.us/v1/sports/<id>/events`: moneyline, full alt
  spread and total ladders, team totals; halves and quarters left out) and
  Polymarket International (gamma, reference only: not open to US traders,
  never in "best price" or "value"). Since 2026-12-11 Polymarket US NFL reads
  10 events a page and gamma 10 a page; a reply over the 24 MB cap halves the
  page (`venuePages`, `gammaEvents`, error label `too_large`). NFL events
  carry about 300 markets each, so 100 a page came to 37 MB. Since 2027-01-01
  Kalshi's game lines and player props share one paced queue (400 ms apart, a
  429 asked again: `pacedFetch`), because a burst lost 7 of soccer's 28
  game-line series to HTTP 429. Events are matched to stored games by
  team (nickname, abbreviation, soccer name) and a start within 12 hours.
- **Prices.** Tight contracts only (10c wide at most, 3c to 97c). Each bet
  keeps bid, ask, the mid as the chance and the **cost of a $1 payout after
  fees** (Kalshi 0.07 x C x P x (1 - P) an order, rounded up to the cent, one contract counted; Polymarket US its market fee rate x P x
  (1 - P); none counted for International) with the American price of that
  cost. The other side of a two-way contract is 1 - ask / 1 - bid.
- **Main line.** Per venue the moneyline and the home spread and total rung
  nearest 50%, a tie going to the tighter quote. Main lines join the books
  grid's game rows (`extra`, `venue`), so they count in the grid consensus
  and the line history (`game_books`) but never in a pick, the books' median
  or the stale-line flag. A PropLine reference row with the same book key is
  kept, not replaced.
- **Against the model.** `team_bets.venues` (`venueVsModel` in
  `team-bets.mjs`): each venue's main lines priced by the team game model
  (venue chance, cost, model chance, gap, expected return per $1 at the
  cost), the cheapest tradable price for each bet across venues, up to eight
  tradable bets the model calls positive, and `stale` after 3 hours. Shown on
  the game panel ("Kalshi and Polymarket vs the model"), MCP
  `sports_team_odds` (`venues`, `venue_prices` on each typed bet, warnings
  `VENUE_STALE` / `VENUE_DISAGREES`), `sports_scan_team_odds` (venue gaps) and
  the `sports_game_day` odds line (cost of a $1 payout on each tradable venue).
- **Checked live 2026-12-10** (CHI at ORL): all three venues read ORL -8.5,
  total 221.5, ORL ~74.5% to win. Polymarket US sports markets carry no
  volume field, so its volume stays empty. Switch `SPORTS_PM_GAMES` (Owner
  Settings, Live site); the research collector (`--no-game-lines`) skips it.
  Test `node scripts/sports-venue-games-smoke.mjs` (run by
  `sports-book-grid-smoke`).
- **Fixes (2026-12-10, same day).** Polymarket US team totals are kept apart
  from the game total (type, text or a team on either side; a team total with
  no team is dropped), any Polymarket total outside 0.7x-1.4x of Kalshi's or the
  books' game total is dropped (Kalshi's own are all kept since 2026-12-31; `dropOddTotals`, `odd_totals_dropped` in the scan
  log), and a venue "value" bet needs a model gap of 30 points or less
  (`VENUE_RULES.maxValueGap`). PropLine's Polymarket US prices leave out the
  venue fee, so the grid and game rows show them after the fee
  (`afterFeeAmerican` / `PROPLINE_FEE_BOOKS` in `book-grid.mjs`, row
  `fee_added`); chances and medians stay on the raw prices. The rest of the
  gap to our own read is the bid/ask spread (we price at the ask).

## Kalshi and Polymarket player props (2026-12-10)

Build 2 of the same plan. Read-only public data: no account, key or order. No
AI call.

- **Read (`lib/sports/venue-props.mjs`, `readVenueProps`).** Beside the game
  lines, the hourly props scan reads Kalshi's player-prop ladders for every
  game in the next 48 hours and writes `<sport>/venue-props.json` (only when a
  venue answered). Series (`LADDER_SERIES`): NBA points, rebounds, assists,
  threes, steals, blocks, steals + blocks, PRA, P+R, P+A, R+A, double-double,
  triple-double, free throws; NFL passing / rushing / receiving yards,
  receptions, passing TDs, anytime TD (`touchdowns`), rush + rec yards,
  interceptions, completions, attempts, carries; MLB hits, HR, total bases,
  strikeouts, H+R+RBI, RBIs, steals, earned runs, outs, hits allowed; soccer
  goals per league plus Champions League shots, shots on target and saves.
  Polymarket International (reference only) adds its NBA player O/U lines.
  Events are tied to stored games by the ticker's date and teams (soccer: the
  title's two clubs). A series with no open event costs one request.
- **The curve.** Tight rungs only (10c wide at most, 3c to 97c). Each rung's
  mid is the chance of clearing it; mids are kept non-increasing (pooled), a
  normal curve is fitted on the probit scale (two rungs at least), and its
  middle is where the market expects the player to land (`fit.landing`, with
  `fit.sd`). The chance at any line: the rung itself, the rungs either side
  interpolated on the probit scale, or the curve within one rung gap past the
  ends; nothing further out. A rung's price is its ask plus the venue fee
  (the Under is the No side, 1 - the yes bid).
- **Into the grid.** The line history gets one extra book row per ladder
  (`xb`, book `kalshi` / `polymarket_intl`) at that scan's PrizePicks line
  with the ladder's chance there; American prices only when a rung equals the
  line. So the ladders count in the book grid's consensus, the player page
  **Books** tab and the book-accuracy grading, and never in a pick, the books'
  median or the stale-line flag. The row's line follows PrizePicks', so a
  "move" on it is PrizePicks' move. The NBA picks rule (Kalshi counted only on
  a rung equal to the slip's line, `kalshi-props.mjs`) is unchanged.
- **MCP.** `sports_compare_books` with a player or game returns `ladders`:
  every rung (chance, cost after the fee, volume), the curve's landing spot and
  spread, and the chance at PrizePicks' line (warning `LADDERS_STALE` after 3
  hours).
- **Combo check.** The Pick Builder's payout comparison takes a Kalshi or
  Polymarket combo's price in cents (`combo_price`; top payout 1 / (price +
  Kalshi's fee), Polymarket's fee not counted) and, from that venue's own
  ladders, what the combo should cost (each leg's chance at its line,
  multiplied and linked by the books' same-game ratio): `combo_check`, warning
  `COMBO_MARKUP` when the typed price is 5%+ above it. Same in the MCP's
  `sports_compare_payouts`.
- **Checked live 2026-12-10:** 12 NBA games of points ladders (Franz Wagner
  20+ to 35+: landing 26.8, sd 7.9); MLB out of season and no open soccer
  goal ladder that day, so those parse from the shapes seen before. Switch
  `SPORTS_PM_PROPS` (Owner Settings, Live site). Test
  `node scripts/sports-venue-props-smoke.mjs` (run by
  `sports-venue-games-smoke`).

## Kalshi and Polymarket futures (2026-12-10)

Build 3 of the same plan. Read-only public data: no account, key or order. No
AI call. Context only: nothing reaches a pick, a grade or a model.

- **Read (`lib/sports/venue-futures.mjs`, `readVenueFutures`).** The data job
  (`sports-ingest.mjs`, twice a day) reads Kalshi's season-long markets and
  Polymarket US's `futures` markets and writes `<sport>/venue-futures.json`
  (only when a venue answered; a slow venue stops at 60 s). Since 2026-12-11
  Kalshi requests start 250 ms apart and a 429 is tried twice more after 1.5
  s and 4 s (`KALSHI_PACE`). NBA best record reads `KXNBARECORD`'s `...BEST`
  event; `KXNBAMOSTWINS` is a "65+ wins" ladder, not a one-winner market. MLB
  champion reads `KXMLB` and Polymarket US `mlb-ws-<date>-w`, and an event
  marked not mutually exclusive is skipped for one-winner markets. Markets
  (`FUTURES_MARKETS`): NBA champion, conferences, divisions, top seeds, best
  record, Cup, playoff spots, MVP, rookie, defense, sixth man, most improved,
  clutch, coach, Finals MVP and win totals; NFL Super Bowl, AFC / NFC,
  divisions, best record, playoff spots, MVP, offense / defense players and
  rookies, comeback, coach and win totals; MLB World Series, leagues,
  divisions, best record, playoff spots, MVP, Cy Young and rookie per league;
  soccer the Premier League title, top four and relegation, La Liga,
  Bundesliga, Serie A and Ligue 1 titles, the Champions League and MLS Cup.
  Kalshi tries the series names in order (some markets have two); Polymarket
  US is read by league tag, 8 pages of 100 at most, matched by slug.
- **Each outcome.** Bid, ask, mid, cost of a $1 payout after the venue's fee
  (Kalshi 0.07 x C x P x (1 - P) an order, rounded up to the cent, one contract counted; Polymarket US its market fee rate), American
  price, Kalshi's volume and open interest (Polymarket US gives none), and in a
  one-winner market its fair chance. Since 2026-12-31 (`FAIR_METHOD` 2,
  `oneWinnerChances`) every outcome moves the same share of the way from its mid
  toward its bid until the book adds to 100%; before, each mid was divided by the
  book's sum (kept as `book_sum`), and most of that excess is longshots quoted 0
  to 1 cent, so favorites read up to 4 points too low (42 of 63 sat under their
  own bid on the Dec 20 books, 1 after). History points carry the method, and
  a 1-day or 7-day move never compares two. Playoff spots are not scaled. Quotes wider than 10c are
  flagged `wide`; 40 outcomes per market and venue (win totals 160). Teams carry
  our team code (soccer from the players record's clubs), so both venues sit
  side by side with their average and the gap between them (`venue_gap`).
  A `wide` quote counts in that average only when no venue quotes the outcome
  tight (the row is then flagged `wide`), and `venue_gap` compares tight
  quotes only (2026-12-11: Polymarket US's 0-97c quotes had put Cleveland at
  6% for the NBA's best record against Kalshi's 1.4%, and Slovan Bratislava
  8th to win the Champions League).
  A Champions League market looks a club up across every league, as the
  game lines do, because a club keeps the league it was first stored under
  (before 2026-12-11 most of the field got no code and the two venues'
  spellings, "FC Bayern München" and "Bayern Munich", sat as two rows); club
  words such as FK, SK and BV are dropped and home-language names ("Slavia
  Praha") map to the stored ones. The renamed rows start a new daily history.
  Win-total lines come from Polymarket's line field or the title ("4.5+
  Wins"); a whole number N becomes N - 0.5.
- **History.** One ET-dated point per outcome a day, 60 days, for `move_1d`
  and `move_7d`.
- **Page.** A **Futures** view on each sport page (beside Games, Player
  stats and Team stats; route op `futures`): every market folded, its top 10
  outcomes with the fair chance, each venue's chance and cost after the fee,
  and the 1-day and 7-day moves. Reads the stored record only.
- **MCP.** `sports_futures` (sport; optional market, team, player, limit):
  every market with its leaders, or one market in full; warnings `OFF`,
  `NOT_READ_YET`, `FUTURES_STALE` (over 36 hours), `NO_MARKET`.
- **Checked live 2026-12-10** (Mac browser; the container and runners are not
  yet proven to reach the venues): Kalshi KXNBA, divisions and awards; the
  Polymarket US NBA and NFL champion, division and win-total events. MLB slugs
  are written from the NBA / NFL pattern and unconfirmed until the season.
  Switch `SPORTS_PM_FUTURES` (Owner Settings, Live site). Test
  `node scripts/sports-venue-futures-smoke.mjs` (run by
  `sports-venue-props-smoke`).

## Kalshi and Polymarket market signals (2026-12-10)

Build 4 of the same plan. No new request (it reuses the hourly read of the game
lines), no AI call. Context only: nothing reaches a pick, a grade, the books'
median or a model.

- **Points (`lib/sports/venue-signals.mjs`, `updateSignals`).** After each read
  of the venue game lines the props scan keeps one dated point per game and
  venue in `<sport>/venue-signals.json`, only when something changed and only
  before the start: traded volume, open interest, the main moneyline home chance
  (a three-way book scaled to 100%), the main spread line and home cover chance,
  the main total and Over chance, and Kalshi's volume per market (`volume_by`,
  added to the venue-games rows the same day). At most 96 points a series, the
  first one always kept; a series leaves 72 hours after its start.
- **Flags (`movesOf`).** Over two windows (since the first read, and over the
  last 3 hours): `money` = a side's chance moved 5+ points with 1,000+ traded in
  that market meanwhile (Kalshi contracts; Polymarket International dollars,
  game volume only); `thin` = the same move on less; `price` = Polymarket US,
  which reports no volume; `line` = the main spread or total line itself moved
  (its chances are then not compared). A home drop is the away side rising
  (soccer: away or draw).
- **Grading (`gradeSignals`).** Once the data job marks the game final, each
  open-window move as of the start is graded win / loss / push on its side,
  beside the venue's own chance at the start: the summary splits money moves by
  market, size (5-8, 8-12, 12+ points) and venue, with a Wilson range, Brier at
  the open and the close, and a verdict (`beats_close`, `trails_close`,
  `matches_close`) only from 30 graded money moves, as the stale-line flag. 180
  days kept.
- **Shown.** Each game panel's Team bets (money in each venue's lines, the
  moves), `team_bets.venues.signals` and the `MONEY_MOVED` warning on MCP
  `sports_team_odds`, and `venue_signals` (the day's games, moves and the graded
  `record`) on `sports_line_moves`. The scan's public log prints counts only.
  Switch `SPORTS_PM_SIGNALS` (Owner Settings, Live site; off = no new points,
  the record stays). Test `node scripts/sports-venue-signals-smoke.mjs` (run by
  `sports-venue-futures-smoke`).

## Sleeper news and fantasy adds (2026-12-10)

Owner ask after the Kalshi / Polymarket builds: "add the Sleeper API then. Make
sure its integrated properly". Sleeper's public read API (`api.sleeper.app/v1`,
free, no key, read-only; non-commercial use with attribution, which this
Owner-only section is) has no betting lines. It gives every player's injury
status, practice participation, depth-chart spot and news time, and the
players most added and dropped in fantasy leagues. NFL and NBA only. No AI
call. Context only: nothing reaches a pick, a grade, the books' median or a
model, and the NBA / NFL pick rules are unchanged.

- **Reads (`lib/sports/sleeper.mjs`, `readSleeper`).** The hourly props scan
  reads `/players/<sport>` (about 5 MB) once every 20 hours and
  `/players/<sport>/trending/add|drop?lookback_hours=24&limit=50` once every 50
  minutes, into `<sport>/sleeper.json`. Kept: rostered players (NFL QB, RB,
  WR, TE, FB), slimmed to name, team, position, status, injury and body part,
  notes, practice, depth chart spot and order, news time. A failed read keeps
  the stored parts and says so in `reads`; the run never fails on it.
- **Matching (`matchPlayers`).** NFL by the gsis id, then the ESPN id, then the
  name with the team, then a name only one of our players carries; two Sleeper
  ids never take one of ours. Counts in `match`.
- **Changes (`diffPlayers`).** Between two players files: injury, practice,
  depth-chart order, team and roster status, each with the time we saw it and
  Sleeper's news time; 14 days kept (600 at most). A player new to the file and
  the first file make none.
- **News before books (`checkNewsBeforeBooks`).** After each scan, for changes
  seen in the last 36 hours, the player's own lines (and, when an injury gets
  worse to doubtful or out, his teammates' lines) on today's and tomorrow's
  line history are flagged when the PrizePicks line, or the books' newest step,
  was last set before Sleeper's news time. One open flag per line, the player's
  own news first, at most 24 teammate lines per piece of news and 80 flags a
  scan. Each flag then notes a later PrizePicks or book move (or a
  pulled line) and closes at the start; `lag_summary` counts how often a
  flagged line moved later and the median minutes it took. A line set by a scan
  that did not see the provider's own change time can only be flagged less, not
  more. It is a record, not a rule: whether it pays is untested.
- **Shown.** The props board tags each pick (injury, practice, depth, fantasy
  adds / drops, the last change, a "News before line moved" badge), saved with
  the pick record; the player page's forecast block (listing, changes, flags);
  each scheduled game panel's **Sleeper news** section (players listed per team,
  changes in 48 hours, fantasy movers, flags; open while a flag stands), with a
  link to sleeper.com. MCP: `sports_get_player` `sleeper` (warnings
  `SLEEPER_NEWS`, `NEWS_BEFORE_BOOKS`), `sports_get_slate_news` per-game
  `sleeper` and the record's summary (`NEWS_BEFORE_BOOKS`, `NO_SLEEPER`), and
  `sports_get_board` `sleeper` per line. The scan's public log prints counts
  only.
- Switch `SPORTS_SLEEPER` (Owner Settings, Live site; off = no reads, nothing
  shown, the record stays). Test `node scripts/sports-sleeper-smoke.mjs` (run by
  `sports-venue-signals-smoke`); MCP checks in `sports-mcp-smoke`. The host is
  blocked from the build sandbox, so the first live props scan proves the reads.

## Best bets summary (2026-12-10)

Owner ask: "for each sport add a summary system that explains which players for
which lines are their best for their upcoming game, what are the best money
lines to take and why", and on the plan, "everything should be ranked".
`lib/sports/best-bets.mjs` ranks the day's lines for each sport from records the
site already keeps: the line history the hourly props scan writes, the venue
game lines, the stat and team models, the players file, Sleeper news and the
ESPN injury report (the same free, cached read the board uses). No new PropLine
request, no AI call. Research only: never a pick, a model input or an order.

- **PrizePicks lines (`player`).** For each standard line, every sportsbook's
  no-vig chance at PrizePicks' number (a book on another number is moved along
  its own curve with the stat's spread). The side whose **lowest** chance across
  3+ books is higher leads (1-2 books: their median at half weight). Points:
  books 0-5 (5 at the 57.7% break-even of a 2-pick Power play); +1 when the
  stale-line flag says PrizePicks has not followed the books toward this side;
  +1 / -1 for the model agreeing (52%+) or disagreeing (under 50% and 5+ points
  under the books), ignored where the stat trails a coin flip at real lines;
  +0.5 for a Kalshi or Polymarket ladder at 55%+ on PrizePicks' line; +/-0.5 for
  the last-10 average 5% (at least 0.5) past the line either way; -1 for a
  questionable listing. Out players are skipped. Tiers: **clears** (3+ books and
  the lowest at 57.7%+), **best of today** (52%+), else not listed. Ten a sport,
  one per player, two per game.
- **Whole-number lines (2026-12-22, rules `best-bets-3`).** PrizePicks removes
  a pick that lands exactly on a whole-number line, like a DNP
  ([help center](https://www.prizepicks.com/help-center/dnps-reboots-and-ties)),
  so the entry pays as if that pick were never in it. A whole line's chance is
  therefore the chance of winning among picks that stay in: from the books'
  landing spot, win outright = Over at line + 0.5, lose = Under at line - 0.5,
  tie = the rest, and the chance = win / (win + lose) (`wholeLineOver`). A
  book posting the same whole number keeps its own no-vig chance, since a
  sportsbook refunds the tie too. The pick carries `push` and `win_outright`,
  a why line says how often the tie happens, and the page shows "if no tie
  (tie X%)". Goblin and Demon whole lines read the same way. Before
  `best-bets-3` a whole line was read as a half-point line, which counted a
  tie as half a win.
- **Prices after fees (2026-12-31, rules `best-bets-4`).** A Novig or ProphetX
  price counts after its trading fee (`priceAfterFee` in
  `lib/sports/exchange-fees.mjs`: 0.03 and 0.025 x price x (1 - price) a
  contract, so +100 is about -103) on props, moneylines, spreads, totals and
  the outlier-book list. The pick carries `price` (after the fee), `shown_price`
  (what the app displays) and `fee_added`, and its reason says both. Pinnacle
  and Unibet take no US bets: they count in the fair chance and are never named
  as the place to bet.
- **Goblin and Demon lines.** Over only, at their own line (the highest Goblin,
  the lowest Demon), priced from the books' median landing spot; only when a
  book line sits within 2 points or one spread of it, whichever is larger. Five
  Goblins, three Demons. Payouts differ by line and show only in the app.
- **Sportsbook player props (`book_prop`).** Each book's price (Hard Rock and
  Polymarket US too, Polymarket after its fee) on a line 3+ books post, against
  the median no-vig chance of the other books: `edge` = fair x decimal - 1. A
  book that has not moved for 2+ hours while others did is marked and ranked
  last. Ten a sport.
- **Moneylines.** Every book's price for each side (three-way for soccer) against
  the other books' median no-vig chance (Shin's method), plus Kalshi and
  Polymarket US at their cost after fees when the venue read is under 2 hours
  old (Polymarket International is not tradable from the US and is left out).
  Tiers: **better than fair** (1%+ over the other books' fair chance and not
  stale), **model lean** (the team model's market passed its held-out check,
  since 2026-12-13 also beat the books' no-vig Brier there (`beats_market`),
  it has its own view and sits 3+ points above the books), **best price**.
- **Spreads and totals.** The books' consensus landing spot (median of each
  book's line moved by its no-vig chance) priced at every book's number and the
  venues' lines. Since 2026-12-13 (rules `best-bets-2`) each book's own
  spread / total price is stored in the line history and used; an older step
  has none, so -110 is assumed there (`price_assumed`, never "better than
  fair"). A whole-number line can push (the chance leaves the push out, the
  return refunds it) and NFL margins carry extra weight at key numbers (3, 7,
  6, 10, 14; approximate shares, `NFL_KEY_WEIGHTS` in team-model.mjs). Since
  2026-12-11 a Kalshi or Polymarket US rung counts only where the consensus
  curve puts it at 25-75% (`BEST_BETS.venueChance`); since 2026-12-13 also
  within `BEST_BETS.venueLineGap` of the books' main line (NBA 4 / 3, NFL 3 /
  3, MLB 1 / 1, soccer 0.5 / 0.5 for total / margin). "Better than fair" is
  paused for totals (`paused_tier`) until the new rules build a record. Each
  frozen and graded pick carries `rules` and its stated `chance`; the record
  summary adds `by_rules`, `chance_check` (stated vs won per list and per
  list:tier:rules) and `paused`.
- **Grade board (`grade-board-2`, 2026-12-22).** A player line priced by
  fewer than 3 books grades C at best (`gradeLetter(kind, x, books)`), as the
  "clears" tier needs 3 books; moneylines grade on their return as before.
  Each frozen game copy carries its rules version (`v`), the record keeps a
  day graded under other rules apart (`date|version`), and `boardSummary`
  counts only days under the current rules, with the rest under `older`.
  `grade-board-3` (2026-12-31) grades moneylines on the price after the fee;
  player grades did not change, so their `grade-board-2` days still count.
- **Late stats (2026-12-31, `lib/sports/late-stats.mjs`).** NFL stat rows and snap
  counts can land hours after the final score. A player pick now waits for them
  (3 days at most) instead of being left out as "did not play"; a player on the
  field with no stat recorded counts as 0. Best bets, its grade board, the
  probability ranges and the stale-line record use the same rule, and an older
  pick left out too early is graded again once its stats are stored
  (`regraded_utc`). On the saved records to Dec 20 that was 25 of 27 NFL picks.
- **Where it shows.** Each sport page's **Best bets** view (route op
  `best-bets`, with a copy button for the share text) and the MCP's
  `sports_best_bets` (`list`, `limit`, `date`; warnings `NO_LINE_HISTORY`,
  `NO_INJURY_REPORT`, `VENUE_STALE`, `NO_PROVEN_EDGE`, `OFF`).
- **Record.** The props scan freezes the summary into `<sport>/best-bets.json`
  (`freezeBestBets`, own lease): the first copy after 10 AM ET and the newest
  copy of each game before it starts, 21 days kept. The data job grades them
  (`updateBestBetsRecord`, `<sport>/best-bets-record.json`, 4,000 entries):
  each list and tier on the last copy, the first copy apart, return per $1 on
  priced picks, each piece of player-line evidence, and the verdict. "Proven"
  needs 300+ graded "clears" lines with the whole Wilson range above 57.7%.
  From 30 the same range reads "ahead so far, not proven" (`edge: 'ahead'`,
  since 2026-12-29); below that every view says there is no proven edge. The
  record is read again after each day of games, so luck gets many chances: a
  list with no edge met the old 30-line rule at some point in 12% of simulated
  runs to 300 lines (6 a day). From 300 on it is 8% by 600 lines, so a
  "proven" list still needs watching.
- **Price and gap on every bet (2026-12-28).** A graded moneyline, spread,
  total, book prop or outlier-book entry keeps its book, its American price and
  its gap over fair (`edge`), won or lost, with `price_assumed` where the price
  was; before, a losing bet kept none of them. Entries graded earlier are
  filled in from their own frozen copy while it is still kept (21 days).
- **Exact closing price (`bb-clv-2`, 2026-12-28).** Where the day has closing
  prices (above) and any of the books the read needs was read within 45
  minutes of the start, the read at the start uses those books' exact prices:
  `clv.exact` is 1, `age` is how long before the start they were read, and a
  priced bet also keeps its own book's closing line and price on our side
  (`own_line`, `own_price`). Otherwise it uses each book's newest price or
  step, as before. `record.summary.closing` counts the exact reads per list
  (`exact`, `exact_priced`, `exact_return_at_close`); the props list's cutoff
  and length are not judged before 300 bets have one (`CLV.exactGoal`).
- **Closing line (`bb-clv-1`, 2026-12-22).** The data job reads each graded
  pick twice from the stored line history (`<sport>/line-history/<date>.json.gz`),
  when its copy was frozen and at the game's start, with the same measure
  both times so the two are comparable (`closingRead`): a player line is the
  median of the books' Over chance at our line (the book itself left out for
  a book prop), plus how far PrizePicks' line (or the book's) moved for us in
  points (none for Goblins / Demons); a moneyline is the median of the other
  books' no-vig chance; a spread or total is the books' consensus landing
  spot and our line's chance on it, plus the points it moved. A priced pick
  also keeps its return per $1 at the closing chance (`ret`; none at an
  assumed -110). Each graded entry carries `clv` (`then`, `close`, `pts`,
  `ret`, `n` books, `age` = minutes between the game's last line change and
  the start); `clvRead` calls it beat / worse / even (a 0.5-point move in
  chance is even) and stale when the close was last seen 4+ hours before the
  start, which the summaries leave out. `record.summary.closing` (also read by
  the page and `sports_best_bets` as `record.closing`) has per list, for the
  last copy and the first apart: reads, beat / worse / even, the average move
  and line points, the return at the close and the win rate when the pick beat
  or lost the close, plus a plain note. The grade board's cells add the same
  counts (`kn`, `kb`, `kw`, `km`, `kr`, `ks`) and `boardSummary` shows them flat
  per grade and fifth (`closing_n`, `closing_beat_rate`, `closing_move`,
  `return_at_close`). Line-history files are read only for days with
  ungraded picks of final games, at most 8 (`closingDates`); a record graded
  before keeps its entries without `clv`. Record and display only: no pick,
  tier or grade reads it. No new request, no AI call.
- **Switch.** Owner Settings site switch `SPORTS_BEST_BETS` (Vercel `0` too):
  off hides the view and the tool and stops new copies and grading; the record
  stays. Test: `node scripts/sports-best-bets-smoke.mjs` (run by
  `sports-sleeper-smoke`; it runs `sports-best-bets-clv-smoke`), plus the MCP
  and browser checks.

## Outlier-book bets (2026-12-11)

Owner idea: "if lets say 8 books avg for Curry pt is 25 and ours is 24 pt and
1 of those 8 books has curry at 20 pts we should take the over." Then the
consensus measures to use: arithmetic mean, median, leave-one-out, weighted by
book accuracy, no-vig chance at the same line (the market-implied curve across
all lines is the probability-ranges build). `lib/sports/outlier-book.mjs`
(`outlier-book-1`) turns one book far from the rest into a bet toward the rest
at that book, when our own model sides with the rest. Rules only: no AI call,
no new PropLine request (it reads the line history the props scan already
writes). Research only: never a pick, a model input or an order.

- **Player lines.** For each stat line, every priced row (sportsbooks,
  Polymarket US after its fee, Underdog) and PrizePicks' own line is judged
  against the **other** books only (leave-one-out, 3+ others; Kalshi rungs and
  Polymarket International are never judged and never in the yardstick). The
  consensus is the median of the other books' landing spots (line + spread x
  z(no-vig Over chance), `book-grid.mjs`); the weighted consensus replaces it
  only for a stat whose book-accuracy recalibration passed (300+ graded rows
  and a held-out win, `recal[stat].weighted_consensus.passes`; none has yet).
  An outlier sits 1.5 points or 12% of the consensus from it, whichever is
  larger. Our model's forecast must sit on the consensus side of the book's
  line; no forecast, no bet.
- **The chance at the book's line.** From the other books' median no-vig
  chance at that same line when 3+ of them post it (`chance_source:
  same_line`), else off the consensus curve through one helper,
  `consensusOverAt(landing, line, sd)` (`curve`). The curve is read at 1.25x
  the stat's width (`OUTLIER_BET.curveWiden`, `curve_widen` on the row): on
  the Dec 3-8 NBA book-accuracy rows (2,725) the consensus missed with 1.13x
  the expected variance overall and up to 1.52x for steals, so a normal curve
  at the plain width overstates a far line. Each row keeps `sd` and
  `sd_source` and is marked `chance_tested: false` until the record has
  graded 300 of these bets (`chance_check`).
- **Price.** A sportsbook bet at its own price (`need` = 1 / decimal); a
  PrizePicks or Underdog pick needs 57.7% (2-pick Power play; Underdog's
  payout can differ by pick). Listed from +1% return at the consensus chance.
  A book whose line has not moved for 2+ hours while the others did is
  `stale_risk` and tiered **check the line**.
- **Game lines.** Totals and spreads with 4+ books: each book's landing spot
  against the others' median (NBA 3 / 2.5 points, NFL 2 / 2, MLB 1 / 0.75,
  soccer 0.4 / 0.4 goals for total / margin), the chance through the same
  helper at the team model's own fitted width, the team model's chance on
  the bet above 50%, at the book's own stored price (since 2026-12-13), -110
  assumed on an older step (`price_assumed`, tier **price assumed**).
  Moneylines: a book's no-vig chance 4+ points under the other books' median
  while the team model gives more than that book; the bet at its own price
  (three-way for soccer).
- **Every measure shown.** Each row carries `consensus_measures`: `used`
  (weighted or median), the median, the mean, `leave_one_out: true`, the
  weighted landing or why there is none, and the same-line block (books,
  median and mean no-vig Over chance) when others post the book's line.
- **Where it shows.** Best bets list `outlier_book` (ten a sport; better than
  fair first, then price assumed, then check the line; one per player, one per
  game and kind), an "Outlier book" tag on the props board's picks
  (`outlier_book`, route op `props`), the MCP's `sports_best_bets` (`list:
  outlier_book`) and `sports_get_board` (`outlier_book` on each line). No
  reason paragraph (template reasons only, $0 AI).
- **Record.** Frozen and graded with the rest of best bets, on its own:
  `record.summary.outlier_book` (by kind and by book, the average need, the
  verdict) and `chance_check` (the stated chance against the share that won,
  by chance source, judged from 300 graded). The verdict reads the money, not
  the win rate (`return_check`, since 2026-12-13): each graded bet's return
  per $1, a book bet at its own price, a pick'em app pick at a 2-pick 3x Power
  play's per-pick payout (1/0.577); a bet whose price was assumed (-110) is
  left out. Ahead from 30 decided and proven from 300, each with the whole 95%
  range of the return above zero. The earlier rule (win range above the bets'
  average need) could call a losing record proven when the wins paid less than
  the losses cost.
- **Switch.** Owner Settings site switch `SPORTS_OUTLIER_BOOK` (Vercel `0`
  too): off drops the list, the tag and the field; the record stays. Test:
  `node scripts/sports-outlier-book-smoke.mjs` (run by
  `sports-best-bets-smoke`).

## Probability ranges (2026-12-11)

Owner ask: "Convert projections into probability distributions, so we
understand how volatile a player or moneyline has been. Looking at deviations
and other metrics." Plan (Claude Doc):
https://claude.ai/artifact/NCbeuGzjVCNGZ3e5JaKzs9; the Owner picked "All three
phases, in order". This is Phases 1 and 2; Phase 3 (a player's own width at
far lines, gated per stat under the 300-line + holdout rule) follows. No AI,
no new request: everything comes from stored records.

- **Past games** (`lib/sports/distribution.mjs`). For one stat: mean, median,
  standard deviation (n - 1), CV, 10th-90th percentile, skew (adjusted
  Fisher-Pearson) and boom / bust shares (125%+ / 75%- of his average) over his
  last 5, 10, 20 and 50 games and this season. An sd or skew needs 10+ games;
  a longer window shows only once he has more games than the shorter one. His
  hit rate at half-point lines across his usual range (plus every posted
  line); a push on a whole line is left out and counted apart. Per 36 minutes (NBA, games of
  10+ minutes) beside it.
- **Swing tag.** Steady (0.85x or less) / usual / swingy (1.15x or more): his
  last 20-50 games' sd against the model's usual sd at his average
  (`varianceOf`). On the player tiles, the Range tab, the props board card and
  the MCP (`sports_get_board` `swing`, last 50 with his current team).
- **Our model's curve.** The forecast's whole curve (`modelCurve`): its 5th to
  95th percentiles (one pass, `quantilesOf`, same answers as `quantileOf`) and
  the 25th-75th / 10th-90th / 5th-95th ranges. Each range carries the curve's
  own `chance` of landing on or between its whole-number ends (`rangeChance`):
  on a low count the ends take whole steps, so a steals 25th-75th range of 0-1
  can carry 80% of the curve. `buildModel` measures on the held-out games
  (`evaluation[stat].test.ranges`, same cross-fitted recalibration as the page)
  how often each range `held` and the chance the curve gave it there
  (`expected`); a range whose held share is 5+ points off its expected is marked
  too narrow / too wide. On the Dec 10 archive every NBA stat's 10th-90th range
  held within 3 points of its expected; NFL receiving yards held 95% of 85%
  (too wide) and rush + rec yards 74% of 81% (too narrow). `forecastStat` adds
  `sd`, `range_tested` and `range_expected`.
- **The market's curve** (`marketCurve`). Centered on the books' consensus
  landing spot (`gridFromSeries`) with the league's usual width at that
  number. A Kalshi / Polymarket ladder fit (0.3-3x the league width) or a normal
  fit across 3+ books posting at least two different lines (0.5-2x) is kept as
  `candidate_width`; the record grades it against the league width
  (`width_check`), and it replaces the league width for a stat only after
  scoring better on 300+ graded rows (`status.integrity.distributions
  .width_trusted`). On Dec 3-8 NBA results (2,725 rows, 841 with a books fit)
  the fit scored worse (ranked probability score 2.24 vs 2.21 overall).
  `source` always names the width used.
- **Games** (`gameRanges`, `moneylineMoves`). The team model's margin, total and
  each team's score as sd and percentiles (NFL: how often it lands exactly on
  3, 7, 10, 14), on the game panel's Team bets (`team_bets.ranges`). The
  moneyline's moves through the day (the books' median no-vig home win chance
  at each change; each book's newest chance, how far apart, price changes) in
  the game panel's Books section. A team's own width is not used: it did not
  hold up from one half-season to the next (NBA margin r 0.07).
- **Where it shows.** The player page's **Range** tab (stat picker; chart of
  his last 50 games against both curves with the PrizePicks line; ranges with
  their tested record; the spread table; the line ladder), SD and swing on the
  tiles, "held N%" under the forecast's 80% range and in the pick explanation,
  the swing tag on board cards, score ranges and moneyline moves on the game
  panel. Route op `distribution` (`player` + `stat`, `game`, or `record=1`);
  the `player` op adds `ranges`. MCP: `sports_distribution`, plus `ranges` on
  `sports_get_player` and `sports_team_odds`.
- **Record (Phase 2,** `lib/sports/distribution-record.mjs`). After each props
  scan, `freezeDistributions` (lease `sports-distributions-<sport>`) keeps, for
  every player stat of today's games not started yet, the model's mean,
  variance and recalibration, the market's center, width and source, the
  league width and every posted line (PrizePicks standard, Goblin, Demon, each
  book) in `<sport>/distributions.json` (5 days; a game's copy is replaced while
  its lines move, so the last copy before the start is graded; no write when
  nothing changed). The data job grades finished games
  (`updateDistributionRecord`, `<sport>/distribution-record.json`, 120 days,
  20,000 rows; waits for the box score; a player who did not play is voided):
  Brier score and log loss at every posted line for the model, the market and
  the market at the league width (two books at the same number count once),
  near vs far lines (one model sd from its mean), by kind of line, the ranked
  probability score of each whole curve, how often each range held against the
  chance the curve gave it (`expected`), the fitted market width against the
  league width on the same rows (`width_check`), and the
  players in thirds by width ratio (his last-50 sd / the model's). A verdict
  needs 300 scored lines a stat. A record only: nothing reads it into a pick.
- **Switch.** Owner Settings site switch `SPORTS_DISTRIBUTIONS` (Vercel `0`
  too): off hides the tab, tags, bands and the tool and stops freezing and
  grading; the record stays. Test: `node scripts/sports-distribution-smoke.mjs`
  (run by `sports-ai-notes-smoke`), plus the MCP smoke.
## Game-day weather (2026-12-11)

Owner ask (2026-12-11): mention weather where rain, snow or wind matter,
"make sure we track the rain too", use several sources, and check how teams
and players did in past weather games.

**Tracking** (`lib/sports/weather-track.mjs`). Each hourly props scan reads,
for outdoor NFL games within 7 days, MLB within 3 and soccer within 4 (domes
and closed roofs skipped; a retractable roof counts as open; a game abroad
skips the Weather Service), the game window (an hour before the start to
three after) from:

- Open-Meteo (free, keyless): four forecasts in one request, its best-match
  blend plus the GFS, ECMWF and ICON models (rain chance, rain and snow
  amounts, wind and gusts, temperature and feels-like);
- the US National Weather Service (`api.weather.gov`, free, keyless, a
  generic User-Agent): the stadium grid square's hourly forecast and any
  active alert over the window (wind advisory, winter storm, flood,
  thunderstorm);
- the weather prediction markets near the stadium, context only: Kalshi's
  daily high-temperature ladders (`KXHIGH<city>`) and "will it rain" city
  markets (`KXRAIN`), and Polymarket International's daily high-temperature
  ladders (reference only). They settle on a whole day at one station, so
  they check the forecasts' day, never the game window. There is no snow
  market, and none for Cincinnati or Kansas City.

A game is read again every 12 hours a week out, every 4 inside 3 days, every 2
inside a day and hourly inside 6 hours (`WEATHER_RULES`; 60 forecast sites, 30
Weather Service and 14 market requests a scan, 50 s budget). The sources
become one consensus: rain chance is the mean of the best-match chance, the
Weather Service chance and the share of the four models with measurable rain;
amounts, wind and temperature the median; `agreement` and `spread` say how far
they differ. Flags: wet (50%+ or 0.05 in), windy (15+ mph or 25+ gusts), cold
(feels 25°F or under), snow. Changes are kept (`history`, 40), and the read a
day before and the last read before the start are frozen. After the game the
weather that fell is read (Weather Service station observations in the US,
else Open-Meteo's analysis), each source's rain chance is graded (Brier
score, a verdict from 30 games) and NFL rain games are set against the
closing total. Stored in `<sport>/weather.json` (four days of finished games,
800 graded). Log line `weather: ...` with counts only.

**What the history says** (`research/sports/weather/nfl-totals.json`, built
by `scripts/sports-weather-research.mjs` from nflverse's kickoff weather text,
outdoor and open-roof games 2010-2026). Against the closing total: dry games
+0.5 (2,801 games), rain -2.9 (205 games, se 0.94, 62% unders), rain since
2018 -4.7 (120), rain with wind 10+ mph -4.6 (70), snow +4.0 (42, se 2.05: no
lean). A rain shift fit on earlier seasons only and scored on each later one
(from 2013, 172 rain games) cut the squared error against the final total by
8.1 a game (clustered t -2.49); fit on 2018-2026 and scored on 2010-2017 it
did worse, because the rain lean has grown since 2018. The books already lower rain totals about 1.3
points. In rain games both teams together threw about 52 fewer yards and ran
about 12 more than their season averages; completions 59% against 63%, field
goals 82% against 84%. 15-20 mph wind ran 1.6 under (274 games, 56% unders);
temperature showed nothing. The weather-adjusted total (`weatherTotal`) is the
closing total plus the shrunk rain shift (-2.75) times the rain chance: a
history read, not a pick. No player or team forecast reads the rain or snow
forecast: NFL kickoff wind and temperature did not test better as player
inputs, rain has not been tried as one, and MLB's player model keeps only its
ballpark temperature and wind input (`weather` in `GAME_FACTORS`). Everything
here is context.

**Team and player splits** (`lib/sports/weather-splits.mjs`). Past games get
weather tags: NFL from the kickoff weather of every outdoor game since 2010
(`lib/sports/weather-nfl-games.mjs`, generated: rain, snow, wind 15+ mph,
32°F or colder; an outdoor game not listed was dry, calm and above freezing),
then what the tracker saw fall; MLB from the ballpark weather the schedule
posts (rain, wind out or in 10+ mph, under 50°F, 85°F or hotter); soccer only
from the tracker. A team's split is its record, points for and against, and
results against the closing total and spread in each kind of game beside its
normal outdoor games; a player's is his average per stat beside his normal
outdoor games. Under 3 games is marked `few`. Stored records only: no request.

**Where it shows.** The game panel's **Weather** section (forecast and each
source's rain chance, alerts, the weather-adjusted total, the history lines,
both teams by weather, key players in games like this one, links to the
Weather Service and Windy; open when the weather is notable or an alert is
out), a **Weather** tab on NFL, MLB and soccer player pages, a weather tag on
the props board's games and on Best bets items (a why line, never a rank
change; `counts.weather_tagged`), and the game-day report's cards and share
text. Route op `weather` (`?sports=weather&sport=nfl[&id=|&team=|&player=]`;
the slate, worst weather first, with none). MCP `sports_weather` (one game,
team, player or the slate; `measured` carries the history table), and
`weather` on `sports_get_game`, `sports_team_odds`, `sports_get_board`,
`sports_best_bets`, `sports_game_day` (the tracked record first; only an
untracked NFL game reads Open-Meteo live) and `sports_get_slate_news`; warnings
`WEATHER` and `ALERT`. Owner Settings site switch `SPORTS_WEATHER` (off: no
reads, no tags, the game-day report falls back to its own kickoff read). No AI
call; the reason paragraphs are rewritten when a game's weather text changes
(about $0.0004 a paragraph, inside the `SPORTS_AI_MAX_USD` cap). Test
`node scripts/sports-weather-smoke.mjs` (run by `sports-best-bets-smoke`).

### Each player's own width (Phase 3, `sports-model-12`, 2026-12-11)

The ranges plan's third phase: some players swing more than the league's
usual spread at their average and some less, which matters most at lines far
from the projection (a Demon, a low Goblin, a long book line).

- **The factor.** For a stat that passed (below), each player with misses
  stored gets `factor = sqrt((sum z² / league mean z² + K) / (n + K))` from his
  last 60 scored games, where `z² = (result - model mean)² / model variance`
  (capped at 16) and `K` pulls a short record toward 1 (25, 60 or 150 games,
  chosen per stat on the training days). Bounded 0.75-1.35. Served as
  `model.context.player_width[stat]` (`sides`, `shrink_games`, `league_miss`,
  `players: { id: [factor, games] }`).
- **Where it applies.** Only away from the projection: no change within half
  a spread, the whole factor from one spread out, linear in between, and only
  on the side(s) the stat passed (`above`, `below`). The over chance still
  falls as the line rises (checked for every factor in the range).
- **The gate (per stat and side, `playerWidthCheck`).** On the held-out days,
  each player's far line (the half line nearest one model spread above or
  below his mean) is scored with his factor from games before that day and
  without it: 300+ lines, better Brier score and log loss, and a Brier gain
  over twice its day-clustered standard error. (The plan said one standard
  error; at one, a side passed on a made-up league with no player differences,
  so the bar is two.) Then a guard at the stand-in lines and the real posted
  lines: counted once 100+ lines change, it fails the stat if the width scores
  worse by more than one standard error. Shown per stat on the model check card
  and MCP `sports_get_model_check` as `player_width` (lines, Brier with /
  without, gain, se, pass per side, why, players).
- **What uses it.** Every model chance for a player: `forecastStat`
  (probability, sensitivity, the five-line table, `player_width` with `here`,
  `over` and `league_over`), `overChanceAt` (MCP, best bets, the outlier
  list), the Range tab curve (`model_league_over` on ladder rows, `league_over`
  on curve rows), the pick reasons (`player_width`: helps / hurts), the board
  evidence ("Player width"), the Pick Builder leg and the forecast table ("own
  width x"). Picks and best bets move only where a line sits a spread or more
  from his projection.
- **Live check.** The props scan freezes his factor beside the model curve
  (`distributions.json`, element 9, kept whether the switch is on or off) and
  the data job grades the far lines with and without it
  (`player_width_check`: lines, Brier, gain, verdict). A stat that scores
  worse on 300+ lines by more than one standard error is listed in
  `status.integrity.distributions.player_width_losing` and the next model
  refit leaves it out (`playerWidthBlocked`).
- **Switch.** Owner Settings site switch `SPORTS_PLAYER_WIDTH` (Vercel `0`
  too): off serves the league width everywhere; the model still measures it
  and the record keeps grading it. No AI, no new request. Test: `node
  scripts/sports-player-width-smoke.mjs` (run by `sports-distribution-smoke`).

## Reason paragraphs (2026-12-10)

Owner asks: "we can use haiku reason paragraph on best bets and for any other
use case", then "All five spots". The first AI call in Sports. Owner rule the
same day: no external subscription services; spending is fine when it buys
something visible.

- **What gets one.** Best bets (top 10 PrizePicks lines, 5 moneylines and
  book props, 3 Goblins, Demons, spreads and totals per sport), issued picks
  (the prop record's picks of games within 36 hours), each game-day card, the
  weekly book study and each open Sleeper news-before-books flag.
- **How.** After each props scan's best bets, `lib/sports/ai-notes.mjs`
  (`writeNotes`) sends Claude Haiku (`claude-haiku-5-5`) only the facts the
  site already shows for that item (its reasons, percents rounded to whole
  numbers; `lib/sports/ai-notes-collect.mjs` builds the items). The paragraph
  is 2 to 4 sentences, no advice. `checkNote` throws it away when it holds a
  number or a capitalized name that is not in the facts, or is a list or too
  long. Since 2026-12-23 the prompt also gives the teams' full names (the
  facts name teams by code only, and a full name used to count as made up),
  a paragraph that is thrown away is asked once more, told what was wrong,
  and the scan log counts why paragraphs were lost and which kind of error a
  call hit (never the text). After three scans with the same facts and no
  usable paragraph it stops trying (`AI_NOTES.maxMisses`); the template
  reasons stay. A paragraph is written again only when its facts change (hash
  per item), so quiet items cost nothing.
- **Where it is kept.** `<sport>/ai-notes.json` (own lease
  `sports-ai-notes`; best bets and game cards kept 2 days, picks and the
  study 21, Sleeper 3; 1,500 at most). Sleeper flags carry theirs inside
  `sleeper.json` (`ai_note`). The spend ledger is `markets/ai-notes-usage.json`.
- **Where it shows.** `ai_note` (`text`, `written_utc`, `model`, `stale` when
  the numbers moved since) on the best-bets view, the props board and prop
  record, the book study, the Sleeper flags and each `sports_game_day` card
  (the share text adds "In short:" for a current one; warning
  `AI_NOTE_STALE`). The page shows it tagged "AI summary" with the reasons one
  click away. Every reader only reads saved text: the route and the MCP make
  no AI call.
- **Cost.** About $0.0002 a paragraph at Haiku's prices; a busy day is a few
  cents. Hard caps: Sports' own $0.25 an ET day (`SPORTS_AI_MAX_USD`, at most
  $2), 30 paragraphs a sport a scan (at most two calls each), and the site's daily AI budget (the scan reads
  the bake's `ai-usage.json` and stops when the site plus Sports would pass
  it). Sports spend is not yet on the Running costs page.
- **Switch.** Owner Settings site switch `SPORTS_AI_NOTES` (Vercel `0` too):
  off = no calls and no paragraph shown. No `ANTHROPIC_API_KEY` = no calls.
  Test: `node scripts/sports-ai-notes-smoke.mjs` (run by
  `sports-best-bets-smoke`).

## Cross-book comparison (2026-12-09)

Owner asks: compare the same line and payout across PrizePicks, Underdog,
Kalshi, Polymarket and the sportsbooks; a consensus of "where each book
expects a player or game to land"; our model against it, graded after the
games. Owner rules the same day: recalibrate only when off by a lot, never
from one game, and "double check why first"; every new data set readable
through the MCP. No AI call and no new PropLine request.

- **Landing spot (`lib/sports/book-grid.mjs`).** A book's line moved by its
  price: line + sd x z(no-vig Over chance), sd = the model's own spread for
  the stat at that line (`spreadFor`), else 1.15 x sqrt(line) (`sd_source`
  `line_scale`). Since 2026-12-28 NFL receiving yards never use a spread under
  10 yards (`LOW_LINE_SPREAD`): under a line of about 7.5 the model's rule
  falls to 0.4 yards at a 0.5 line, while real results there miss by 10 and
  more, so a price moved between two books' numbers read near 0% or 100%. The
  rule passes 10 yards at 7.5, so nothing above changes. On such a line the
  landing spot may sit under 0, which keeps a book's own chance at its own
  line. Switch `SPORTS_LOW_LINE_SPREAD=0` (Vercel, or "NFL low receiving-yards
  lines" in the Sports site's own Settings). The **consensus** is the median landing spot across priced
  books; a book 1.5+ points and 12%+ away (3+ books) is an outlier. PrizePicks
  has no price, so its line is shown against the consensus with the books'
  Over chance there (`consensus_over`).
- **Books.** The reference books plus, for the grid only, Underdog, Polymarket
  US and Hard Rock (NBA and MLB; `GRID_EXTRA_BOOKS`), read in one PropLine
  request of their own, player and game markets together (`grid_quotes`,
  `extra_books`, `extra_books_state`; since 2026-12-10: in the pricing books'
  request they pushed the NBA player read past its 64 MB cap on a full slate,
  and a failed extra-books read now only leaves them off the grid; since
  2026-12-11 a pricing or extra-books read still over the cap is read again
  as two half-market requests, a half still over it as quarters, and the
  parts are joined (`splitOdds` / `mergeMarketReads`, a moved market keeps
  its book's update time; log `split_reads=books:2`; the game read too since
  2026-12-14, with the 64 MB room for NBA and NFL, `split_reads=games:2`),
  and the log shows
  PropLine's daily count,
  `propline_today=`). They are stored apart
  (`xb` in the line history) and never reach a pick, the books' median, the
  stale-line flag or the research copy. Since 2026-12-11 Underdog's NFL
  lines are read too (one NFL extra-books request of its own, with the
  pick'em apps below). Switch `SPORTS_UNDERDOG` (off = no extra-books
  request at all, the apps included).
- **Line history additions.** `md` (the model's forecast and the last-10
  average at each scan, from the matched line), `xb` (extra books) and
  `game_books` (each book's total, Over chance, margin or MLB run line, cover
  chance, win chance and moneylines; a step only when a line moves or a chance
  moves 3+ points). Per-book game rows ride `normalizeGameLines` as a
  non-enumerable `by_book`, so the medians, the line archive and responses
  are unchanged.
- **Grid read (`lib/sports/book-grid-view.mjs`).** Route op `book-grid`
  (`player`, `game`, `date`, `stat`, `sort`), the player page's **Books** tab,
  the game panel's **Books** section and MCP `sports_compare_books`. Each
  grid: books (line, odds, hold, no-vig Over, landing, vs consensus,
  outlier), consensus (landing, line, range, Over at the line), lowest and
  highest line, best Over and Under price, PrizePicks, our model, last 10.
  Switch `SPORTS_BOOK_GRID`.
- **Check why first.** `check_why` when our model is at least max(1, 15%) off
  the consensus and the last-10 average sits on the books' side at least half
  way; reasons from the stored data (out or questionable, teammates out,
  minutes, team change, early season, model quality, real-lines check), else
  "check the news". A flag only.
- **Book accuracy (`lib/sports/book-accuracy.mjs`, `<sport>/book-accuracy.json`).**
  The data job grades each finished game day from the line history: each
  book's last step at or before the start, the consensus, PrizePicks' line,
  our model and the last 10 against the final stat (mae, bias, Brier and log
  loss of the Over call), and each book's game lines (total, margin, win).
  The consensus follows the page's 15% rule (since 2026-12-22): a book whose two
  prices hold more than 15% is graded on its own but left out of the consensus, the player
  outliers and the weekly study's distances (`countedBooks`, `consensusFrom`),
  and stored rows are recounted on every run. A line file that cannot be read
  leaves its day ungraded for the next run (`dates_unreadable` in the job's
  status); a missing file is a day with no lines. A file that is damaged for
  good uses one of the run's 14 days every time until it ages out, so if
  `dates_unreadable` stays above 0 for three days in a row, look at that file.
  Up to 14 new days a run, 150 days and 30,000 rows kept. **Player
  suggestions** need the model to miss much worse than the books the same way
  in 3+ of his last 10 graded games. **Recalibration plan** per stat: bias
  fix, model / consensus blend and a weighted consensus (1 / MAE^2 per book,
  50+ lines), each fitted on the older 70% and passing only with 300+ rows,
  the model off by a lot (10% worse than the consensus or a 5% lean) and a 1%+
  smaller miss on the newer 30%. Never applied to picks; `SPORTS_BOOK_RECAL=1`
  (env) shows `recalibrated_mean` beside the model. Route op `book-accuracy`,
  MCP `sports_book_accuracy`.
- **Weekly study (`<sport>/book-study.json`).** Every 6+ days, the last 28
  game days: per book hold, distance from the consensus, outlier share, lines
  moved and moved first; PrizePicks against the books, Goblin and Demon gaps.
  Route op `book-study`, MCP `sports_book_study`. Switch `SPORTS_BOOK_STUDY`
  (also the accuracy grading).
- **Payout comparison (`lib/sports/payout-compare.mjs`).** POST
  `compare-payouts` (1-6 player picks, up to 8 typed venues), the Pick
  Builder's "Compare payouts across apps" card and MCP
  `sports_compare_payouts`. Each pick's chance is the consensus curve at its
  line; the entry's chance all hit is linked through `evaluateEntry` for
  same-game picks. Per venue: share of fair (top payout x that chance),
  return per $1 (flex tables in full; it ranks the venues since 2026-12-31),
  breakeven, the chance each pick needs.
  Synthetic rows multiply one book's single prices, after the exchange fee, at the exact lines
  (`same_game_repriced` when picks share a game). Nothing saved. Underdog and
  Polymarket are Pick Builder apps (`OPERATORS`). Switch
  `SPORTS_PAYOUT_COMPARE`.
- **Pick'em apps (2026-12-11, `lib/sports/pickem-apps.mjs`).** Owner chose
  "Build Part 1 only" of the pick'em platforms check: Sleeper, Dabble,
  ParlayPlay and DraftKings Pick6, which PropLine's free key carries, ride
  the extra-books request (NBA and MLB: the same request, no new one; NFL:
  one extra-books request with Underdog). Each app's price is read its own
  way (`PRICE_MEANING`): Sleeper's price is its per-pick multiplier (shown as
  a decimal), Dabble's two prices are zero-margin (the app's own lean),
  Pick6 posts a flat +100 (More-only lines have no Less; a side may carry a
  payout multiplier such as 0.9x, shown as sent; alt rungs keep any payout
  multiplier), ParlayPlay's format is not documented (prices kept as
  sent, lean marked unconfirmed). Main line: PropLine's `main` row, else a
  `standard` row, else the two-sided pair closest to an even lean; up to 8
  other lines kept as alt rungs. Stored apart as `pk` in the line history (a
  step only on change; `null` when the app pulls a line while still listing
  the game) and never a pick, a book price, the consensus, the median, the
  stale-line flag, the issued record or a model input. Shown like
  PrizePicks: each app's line against the consensus with the books' Over
  chance there (book grid `pickem_apps`, an app 1.5+ points and 12%+ off is
  listed in `pickem_outliers`; since 2026-12-22 an app line unchanged for 2+
  hours, `PICKEM_LAG_MIN`, while the books moved is marked `lags_books`,
  listed in `pickem_unconfirmed` instead and read as `stale_risk` on the
  outlier list, and a line with no `last_seen_at` on either side is
  `line_checked: false`, "not rechecked" on the Books tab); the player page's Books tab and game panel,
  MCP `sports_compare_books` (sort `pickem`, `PICKEM_FAR` warnings),
  `sports_get_board` (`pickem_apps` per line, `sources.pickem_apps`),
  `sports_line_moves` (`pickem_apps` steps) and `sports_compare_payouts`
  (each pick's `pickem_apps`: the app's line, multiplier or price and the
  books' chance at the app's line; no entry payout is computed for an app,
  since PropLine does not document how Sleeper and Pick6 combine
  multipliers, `pickem_note`). An app line far from the books while our
  model sides with them joins the outlier list (`outlier-book.mjs`,
  research only). Scan log: `pickem=sleeper:N,...` and `extra_lines=`
  per extra book. Switch `SPORTS_PICKEM_APPS` (Owner Settings site switch).
  No AI. Test `node scripts/sports-pickem-apps-smoke.mjs` (run by
  `sports-book-grid-smoke`).
- Test: `node scripts/sports-book-grid-smoke.mjs` (run by
  `sports-line-history-smoke`), plus `sports-mcp-smoke` and `sports-browser`.

## Game day report (2026-12-07)

Owner ask: "make sure when the MCP is called it's very comprehensive. Telling
who is out, money lines, odds, player lines, variables like rain, snow and etc,
depending on the sport, it has sound reasoning for everything." `sports_game_day`
(MCP, `lib/sports/game-day.mjs`) returns one card per game:

- **Odds.** The posted moneyline for each team (NBA / soccer from the
  sportsbook game-line feed's median price, NFL from the schedule's consensus
  line), the books' no-vig chance (Shin) and fair price, the team model's
  chance, the spread and total with both chances, and Kalshi's winner price.
  With no team-model forecast the posted lines still show (`bookChances`).
- **Lean.** Only when the model beats the books by 3+ points on a market whose
  chances passed the held-out check and the model holds its own view (expected
  margin 1+ point from the books' spread, 1.5+ from the total). A model that
  starts from the books' line and keeps it differs only by the width of its
  curve, so that gap is shown and called "No lean". Since 2026-12-13 a lean
  also needs the market's held-out Brier to beat the books' no-vig chances
  on the same games (`beats_market`, `lean_ready` in the model summary; a
  validated market that does not is `trails_market` in the odds check). The
  served winner chance is the model's mixed with the books' no-vig moneyline
  when the game has book prices (`win_mix.weight` on the model, fitted on
  training games with 100+ book prices, else 0.5; the model's own chance is
  `win_model`).
- **Who plays.** Out and questionable from ESPN's report, the NFL official
  report for NFL, NBA starting lineups when posted, MLB probable starters.
- **Weather.** The tracked game-window record (see "Game-day weather" above)
  when there is one. Otherwise NFL: the kickoff forecast (Open-Meteo, free and keyless; one
  request for all outdoor and open-roof stadiums, cached 30 minutes, 6 s
  limit; `lib/sports/weather.mjs`) over kickoff to three hours after, with how
  outdoor games since 2010 finished against the closing total in that wind
  band (`research/sports/weather/nfl-totals.json`, built from nflverse by
  `scripts/sports-weather-research.mjs`: 15-20 mph ran about 1.6 points under,
  56% unders, 274 games, not strong enough to bet alone; temperature showed
  nothing). Player stats ignore weather (it did not help the model). MLB reads
  the ballpark weather already in the game context; NBA is indoors.
- **Teams.** Record, last 10, average margin, net / offense / defense ranks,
  rest, against the spread and over / under records, line moves.
- **Player overs.** The top `overs` safe overs (see below) with why: clear
  counts, the model's chance, the PrizePicks line, what the opponent allows
  to his position (rank and league average), teammates out, and an injury
  risk line. Fantasy score is used only when PrizePicks posts it (no book has it).
- **Share text.** `share_text` is the whole report as plain text, returned
  whole, ending with a responsible-betting line. Research only; nothing is
  saved or placed. No AI.

## Safe overs (2026-12-07)

Owner ask: "go through every player that is playing that day. Determine what
is their best line and say they should go over this expected line ... and
then I'll check my book/app." `sports_safe_overs` (MCP, `lib/sports/safe-overs.mjs`):

- **The line.** For each player on a team playing that ET day (games not yet
  started) and each main or combo stat, the value he reached in at least
  `min_hits` of his last `window` played games with his current team (default
  every one of the last 10), and the .5 line under it: 4+ threes in each of
  the last 10 gives over 3.5 threes. No posted line is needed.
- **Beside it.** How often he cleared that line in his last 5, 10, 20 and 50
  games (current team), his typical (median) game, the model's chance of the
  over at that line, and the PrizePicks line and lowest Goblin when posted
  (with how many of the 10 cleared the posted line).
- **Best line.** One per player: the last-50 clear rate as a one-standard-error
  Wilson lower bound, times floor / median (how close the line sits to his
  typical game), times line / (line + 1) (an over 0.5 counts a third). A line
  far under his typical game, or a one-steal over, is safe but ranks low.
- **Who.** Players listed out or doubtful on the injury report are skipped;
  questionable ones stay, flagged. NFL players off the active roster and
  anyone without a game in the role window (10 days NBA / MLB, 21 NFL, 24
  soccer) or with fewer games than the window are skipped (counts in `skipped`).
- **Honesty.** A line he cleared every game is usually posted, if at all, as a
  low-paying alt or Goblin line; `NOT_A_PRICE` says to check the price's
  breakeven. Model chances for stats that trail a coin flip on real lines are
  marked. Research only; nothing is saved or placed. No AI, one cached
  PrizePicks and injury read.

## NBA data build (2026-12-03)

Owner ask: "use every data point we can." Five additions on the NBA side; no
AI call and no paid feed.

- **Shot inputs (`sports-model-10`, `lib/sports/nba-shots.mjs`).** From the
  field goal, three-point and free throw attempts already stored on every NBA
  row: `shot_trend` (shots per minute, FGA + 0.44 x FTA, last 5 games against
  the 35 before), `ts_regress` (points per shot over 40 games against his
  long-run rate shrunk to the league's 1.15), `three_pct_regress` (three-point
  percentage the same way, league 36%) and `three_att_trend`. Tested on
  181,098 rows (2021-2026 seasons) with a 2026-03-01 holdout and 39,084 real
  PrizePicks lines (`scripts/sports-nba-research.mjs`, aggregates in
  `research/sports/nba-shots/latest.json`). Kept: `shot_trend` and
  `ts_regress` for points, PRA, points + rebounds and points + assists, and
  `three_pct_regress` for threes; threes attempted passed one holdout only and
  is not used. The daily refit still checks each per stat and drops one that
  stops beating leaving it out.
- **Tracking inputs (research only, `nba-tracking.mjs`).** PropLine's
  rebound chances and potential assists (already read by the props scan) are
  now kept for 400 days, not 28, and joined to the box-score rows by date,
  team, opponent and minutes. `track_reb` (rebounds) and `track_ast`
  (assists) are scored in the model check (`research_only`, `would_apply`)
  and never served until a later build turns one on after it passes.
- **Referees (`lib/sports/nba-officials.mjs`, `nba/officials.json`).** The
  crew of every stored game, read from the NBA.com box-score files the data
  job already reads, plus a backfill of this season and last (60 files a
  run). A walk-forward test asks whether a crew's free-throw and points lean
  says anything about the game total; it needs 400 scored games, t of 2 or
  more overall and the same sign in both halves. Until then it is context
  only (`referee_check` on the model check and the MCP), and nothing reads a
  crew into a forecast.
- **Stale-line flag (`lib/sports/stale-line.mjs`).** From the line history:
  a PrizePicks line is **stale** when the books' median line sits a point or
  more away and moved half a point or more that way since PrizePicks set it
  (kind `line`), or both sit on one line and the books' no-vig Over chance
  moved 8 points or more since, to 58% or more one way (kind `price`); it is
  **apart** when a point or more away with no move. Every board and scan pick
  carries `stale_line`, the prop record splits by it (`by_stale_line`: with,
  against, apart, fresh, no read), and the data job grades every flagged line
  against the box scores (`<sport>/stale-lines.json`, the model check's
  `stale_line`). It becomes a pick rule only when the picks that went with a
  stale line have 30+ decided results whose whole 95% range clears the 57.7%
  break-even; from then a pick against a stale line is dropped. Since
  2026-12-22 (`stale-line-2`) a book step whose two prices carry more than
  10% of margin together (`wideStep`, a thin exchange ladder) is not counted
  as a book line; the record re-grades from scratch when the version changes,
  and only picks flagged under the current version count toward the rule.
  Switch:
  `SPORTS_STALE_LINE=0`, or the Owner Settings site switch "Sports stale-line
  flag" (also off when line history is off).
- **Kalshi player props (`lib/sports/kalshi-props.mjs`).** Kalshi's free
  public read API lists NBA player ladders ("Jalen Brunson: 25+ points") in
  `KXNBAPTS`, `KXNBAREB`, `KXNBAAST` and, unconfirmed, `KXNBA3PT` (an unlisted
  series returns nothing). Each contract is an Over N-0.5: Over = buy yes at
  the ask, Under = buy no (1 minus the yes bid), margin removed with Shin's
  method like the books. Only a tight market counts: both sides quoted, a
  spread of 10 cents or less, prices between 3 and 97 cents, one contract per
  player and line. Each is tied to PropLine's own event for the game (Eastern
  date and the two team codes) and joins the quotes as book `kalshi`, so the
  board, the scan's picks (a line needs three books to be priced; Kalshi can
  be the third), the line history, the stale-line flag, the prop record's book
  count split and the MCP (`book_names` on `sports_get_board`) all read it
  as one more operator. It is never asked of PropLine, so it cannot count
  twice. At most 8 reads per reference read (4 series, 2 pages), in the same
  two-minute cache; a failed read never fails the sportsbook read. The scan
  log prints counts per series only. Switch: `SPORTS_KALSHI_PROPS=0`, or the
  Owner Settings site switch "Kalshi NBA player props".

Tests: `node scripts/sports-nba-officials-smoke.mjs`,
`node scripts/sports-stale-line-smoke.mjs` and
`node scripts/sports-kalshi-props-smoke.mjs` (all run by `sports-nba-smoke`).

## MLB and soccer data build (2026-12-03)

Owner ask: "use every data point we can." Six additions for MLB, soccer and
the payout log; no AI call and no paid feed. The MLB Stats API, Baseball
Savant, football-data.co.uk and Kalshi cannot be reached from the build
sandbox, so each is written to its documented format, tested offline, and
proven by the counts the first live data run writes to `integrity`.

- **Kalshi game prices for MLB and soccer (`lib/sports/win-by.mjs`).** The
  data job reads Kalshi's MLB winner (`KXMLBGAME`, the moneyline) and spread
  (`KXMLBSPREAD`, the run line) series and one winner series per soccer
  competition (`KXEPLGAME`, `KXLALIGAGAME`, `KXBUNDESLIGAGAME`,
  `KXSERIEAGAME`, `KXLIGUE1GAME`, `KXMLSGAME`, `KXUCLGAME`; soccer with the
  draw, clubs matched by name since Kalshi's letters are its own). The
  Bundesliga, Serie A and Ligue 1 tickers follow Kalshi's naming and were not
  yet seen live: an unlisted series returns nothing and costs one request.
  Shown beside the model on Team bets and frozen into the win-by record like
  NBA and NFL. `SPORTS_KALSHI=0` turns the reads off where the workflow
  passes it.
- **Payout log breakeven tables (`lib/sports/payout-log.mjs`,
  `breakevenTables`).** For every payout table seen (platform, format, picks,
  Goblin / Demon mix), the chance each pick needs to break even with the
  flex payouts counted (`breakeven_per_pick`) and with the top payout alone
  (`breakeven_top_only`), and the return per $1 at 50% to 65% a pick
  (`sports_get_payout_log` `breakeven_tables`).
- **Platoon (MLB adapter 2, `sports-model-11`).** Every MLB row and player
  keeps `bats` / `throws` from the schedule and people reads. The game factor
  `platoon` reads a hitter's side against the opposing starter's hand (a
  switch hitter always has the edge), scaled by the league's share of
  right-handed starts (`rhpShare`, from 200+ starts). A `GAME_FACTORS`
  candidate on the hitter stats, kept per stat only where it beats leaving
  it out on later dates.
- **Plate umpire.** The hydrated schedule now carries `officials`; each
  final keeps its plate umpire, and the factor `umpire` reads his strikeout,
  walk and run rates over his stored games against the league, shrunk to 30
  games and clamped at ±0.5 (`umpireZ`), on the strikeout, walk and run
  stats. Live from today's schedule when posted (`liveGameContext`).
  `pick-why` names both reasons, and the player route's `mlb_context`
  carries `platoon` and `plate_umpire`.
- **Statcast expected stats (`lib/sports/mlb-statcast.mjs`,
  `mlb/statcast.json`).** Baseball Savant's expected-statistics leaderboard
  (its own `csv=true` download), batters and pitchers, two requests a
  finished season, read again only until November 15 after it, three seasons
  kept. Three research inputs from the prior season's gaps (expected minus
  actual, shrunk by plate appearances): `xstats_bat` (xwOBA and xSLG),
  `xstats_opp` (the opposing starter's xwOBA allowed) and `xstats_pitch`
  (xERA and xwOBA allowed). A row in season S reads S - 1 only. They are
  scored in the model check as `research_only` with `would_apply` and never
  served until a holdout passes them; the player route and
  `sports_get_player` show the player's numbers as context (`statcast`).
- **Soccer closing-odds check (`lib/sports/soccer-market-check.mjs`,
  `soccer/market-check.json`).** football-data.co.uk's free league CSVs
  (Premier League `E0`, LaLiga `SP1`, Bundesliga `D1`, Serie A `I1`, Ligue 1
  `F1`) carry every finished match's score and closing 1X2 prices (Pinnacle's,
  else the market average, else Bet365's). The soccer data job reads each at
  most once per US Eastern day, removes the margin with Shin's method,
  matches each match to the forecast the win-by record froze before kickoff
  (same league and clubs, within a day), and grades both on the 90-minute
  result: paired three-way Brier score and log loss, `collecting` until 30
  matches, then `market_better`, `model_better` or `no_clear_difference` at a
  paired t of 2. It also checks football-data's final score against ours; a
  match whose scores disagree is listed and not graded. Club names football
  data shortens are mapped in `FD_NAMES`; clubs it cannot place are listed
  per league (`unmatched`). Shown as `market_check` on
  `sports_get_model_check` and `closing_odds_check` on `sports_team_odds`
  (MCP warnings `MARKET_BETTER`, `SCORE_MISMATCH`). Context only. Switch
  `SPORTS_MARKET_CHECK=0`, or the Owner Settings Live site switch "Soccer closing-odds check" (read by `scripts/sports-ingest.mjs` from the store, `marketCheckOn`).

Tests: `node scripts/sports-context-smoke.mjs` (platoon, umpire),
`node scripts/sports-mlb-statcast-smoke.mjs`,
`node scripts/sports-soccer-market-check-smoke.mjs` (all run by
`sports-mlb-soccer-smoke`), `node scripts/sports-win-by-smoke.mjs` (Kalshi
MLB and soccer) and `node scripts/sports-mcp-smoke.mjs` (payout tables, MCP
fields).

## Pages

| Page | `?tab=` | What it shows |
|---|---|---|
| NBA | `sports-nba` | Today's and tomorrow's games, player charts and game logs, player and team stats |
| NFL | `sports-nfl` | The same for the NFL |
| MLB | `sports-mlb` | Baseball games, teams, players and lines |
| Soccer | `sports-soccer` | Matches, competitions, teams and players |
| Pick Builder | `sports-pick-builder` | A 1 to 6 pick entry with its real payout, the odds, and a paper journal |

The [Sports project](../sports-deployment.md) serves all six pages.
`sports/render.mjs` builds the navigation from `SPORTS_PAGE_IDS`. `sports/browser.mjs`
mounts the boards after `/api/auth/me` verifies an Owner session for Sports.

**Today and Tomorrow** are calendar days in `America/Los_Angeles` by default
(`lib/sports/time.mjs`). The picker offers Pacific, Mountain, Central and
Eastern; the choice is a per-browser convenience in localStorage
(`stonks-sports-tz-v1`). A 10:30 p.m. Pacific tip-off is still "today" in Los
Angeles even though it is past midnight in New York.

Each upcoming game on the board shows its spread and total ("SEA −6.5 · O/U
40.5", "PK" for a pick'em): NFL from the stored schedule, NBA from the
sportsbooks' median the props scan archives for that day (none until the
scan has seen the game). The archive file's date is the game's Eastern date,
the same day hoopR stores as `local_date` (`game_date`, Eastern), so the board,
the game panel and the player page find the same line. Since 2026-11-12 each
game also shows the team model's win chance (`team_win`; see Team bets).

**Player page (since 2026-11-12).** Clicking a player anywhere (the board,
a game panel, Player stats, Team stats, the prop track record) opens a full
page for that player instead of a side panel: `?player=<id>` in the URL, so a
link, Back and Forward work (a split-view pane replaces its own history
instead). The board hides while it is open; "Back to games" (or to the view
the player came from) closes it and returns focus to the player's row. The
head shows the injury status, the next game (opponent, time, the team
model's win chance, favored or underdog by how much, the opponent's record
and the player's average against that opponent) and
season-average tiles with the last-5 change and a last-10 spark line. Seven
tabs below, keyboard-reachable (arrow keys, Home, End):

| Tab | What it shows |
|---|---|
| Overview | The model forecast for the next game and the last six games |
| Upcoming games | The team's next five games: date, home or away, opponent record and rank, what that defense allows to the player's position (with rank), rest days for both teams, spread, total, the team model's win chance, and the player's average against that opponent. Before an opponent has played this season, its numbers are last season's, labeled so |
| Charts | Every player chart (bars around the average, trend, hit rates, spread, vs minutes or volume, splits, per-minute rates, game script by team result, two-stat pairs) |
| Game log | The full stored log with the Main / Combos / More / All switch |
| Vs teams | Averages against each opponent, with games and the latest meeting |
| Seasons | Season-by-season averages |
| Add a pick | A stat, line and side straight into the Pick Builder, with the line hints from the game panel |

Rest days in every Sports view count only gaps of 30 days or less; a longer
gap (the first game of a season) shows as "first game of the season" and
gives no rest edge. `rest_days` is the days between two game dates: 1 is a
back-to-back and 3 is two days off.

**How the numbers are counted (since 2026-12-29).** The same on every page, card
and MCP tool, and `node scripts/sports-counts-smoke.mjs` holds it there:

- **Ties.** A game that lands exactly on a whole-number line is a tie: neither a
  hit nor a miss. The count leaves it out and says how many (`3/5`, 5 ties;
  `ties_last10` in the MCP, `lib/sports/ties.mjs`). Display only: the props
  ranking (`lowerRate` in `props.mjs`), the Props board's sort and the "Use X%"
  chips in the Pick Builder still count a tie as a game, so no pick moved.
- **Average against the next opponent.** The header, the Upcoming tab and the Vs
  teams tab all read every stored game against that team (the newest 200 games).
- **Defense places.** Teams are ranked on the exact average and shown rounded, so
  two teams share a place only when they are really level. The Teams view sends
  the places (`allowed_places`), and the Card view uses them.
- **NBA Cup final.** Left out of season averages, the season chart and the
  team averages, as the NBA does; last-N windows and the game log keep it.

**Card view (since 2026-12-29, optional; NBA, NFL, MLB and soccer).** The Classic /
Card view switch on a player page, or "Player cards" on a sport's page, opens a
second layout (`sports/player-view.mjs` and `player-view.css`, pasted in by
`sports/render.mjs`). The choice is kept on the
device (`stonks-sports-player-view`); Classic is the default and the off switch.
On NBA, Classic is the player workspace (`sports/nba.mjs`): the switch sits above
it, outside its header (`ownPage` in `sports-client.mjs`), and NBA's choice is saved
apart (`stonks-sports-player-view-nba`), so Card view picked for another sport never
replaces that page. NBA faces and team logos come from the workspace's own `photo`.

| Part | Reads | Rule |
|---|---|---|
| Players down the side | the saved props board (`lines`) | everyone with a posted line, game by game |
| Line | PrizePicks', else the line most books post, else the half point by his average (marked) | a typed line wins; a line a book took down is not offered |
| Bars | the player record | green past the line on the chosen side; the outlined box is the count behind it (targets, attempts) only when both share an axis |
| Place over a bar | `teams` for that game's season | the opponent's place at allowing the stat to his position; 1st = fewest, ties share a place |
| Hit rates | the player record | hits of the games that did not land on the line, as on every page; ties are left out and named |
| Odds | `book-grid` for the next game's New York date (one stored day) | prices as posted; an exchange's fee is not taken out, so no price is called best |
| Right panel | `teams`, the forecast, the last games | a stat allowed under once in three games is never the softest or toughest spot |

Left out because no source we use has it: quarters and halves, photos and
logos outside NBA, coverage, alignment, a player rating (our own forecast is shown
instead). No AI and no new kind of request; nothing feeds a pick. Server time:
about one player read and one stored day of lines for each player opened, plus
one team table a season a visit; on NBA also the stored line history that the
workspace reads for each player. Tests: `node scripts/sports-player-view-smoke.mjs`
and, after `node sports/build.mjs`, `node scripts/sports-player-view-browser.mjs`
(needs `PLAYWRIGHT_MODULE`).

## Stats

One catalog, `SPORTS_STATS` in `lib/sports/schema.mjs`, lists every stat the
pages, charts, Pick Builder and MCP take, in three groups:

| League | Main | Combos | More |
|---|---|---|---|
| NBA | points\*, rebounds\*, assists, 3-pointers made, steals, blocks, turnovers (plus minutes on the pages) | points + rebounds + assists (PRA), points + rebounds, points + assists, rebounds + assists, blocks + steals, fantasy score | field goals made / attempted, 3-pointers attempted, free throws made / attempted, offensive and defensive rebounds |
| NFL | passing yards\*, receptions\*, rushing yards, receiving yards, rush + receiving TDs | rush + receiving yards, pass + rush yards | pass completions and attempts, passing TDs, interceptions thrown, rush attempts, targets, rushing TDs, receiving TDs |

\* has a model forecast (`model: true`, which must match `MODEL_SPECS`;
`sports-smoke` checks it). Every other stat gets averages, charts, history hit
rates and Pick Builder picks, but no model chance; a pick on one says "no
forecast for this stat; history only", and a same-game pair that includes one
stays unpriced because links are measured only between modeled stats.

Combos are worked out when a row is read (`statValue`): a weighted sum of
stored stats, so no season needs a new download. An NBA combo needs every
part (a blank part means the row cannot give one). An NFL combo counts a blank
part as zero while at least one part is there, because nflverse leaves a
column blank when a player had none of that stat. Defensive rebounds are
rebounds minus offensive rebounds. The fantasy score uses PrizePicks'
published NBA weights: points 1, rebounds 1.2, assists 1.5, steals 3,
blocks 3, turnovers −1. Settlement uses the same sums.

The page gets the catalog's names and groups from `sports/render.mjs`
(`statCatalog`); every stat picker is grouped Main / Combos / More, and the
player panel's averages and game log and the Player stats table each have a
**Main / Combos / More / All** switch for their columns.

## Charts and stats views

Each league page has three views: **Games** (the board, a game's players and
player search), **Player stats** and **Team stats**. A player opened from any
of them gets the same panel.

**Player charts** (in the player panel, drawn in the page from the player's
stored games; the page asks the route for every stored game, `CHART_LIMIT`):

| Chart | What it shows |
|---|---|
| Bars | One bar per game, oldest first, a dashed line at the average of the games shown. Green above it, red below. With a typed line, colors follow the line instead and both lines are drawn |
| Trend | The game-by-game line with a five-game moving average |
| Hit rates | For a ladder of half-point lines around the average (and the typed line): how many of the games went over; a tie is left out of its share and named |
| Spread | How many games landed in each range of values |
| Vs minutes / volume | The stat against minutes (NBA) or pass attempts, targets or carries (NFL), with the per-minute or per-target rate the stat model also uses |
| Splits | Home or away, started or bench (NBA), rest before the game, each opponent and each season |

Every chart takes any stat in the catalog, combos included (and minutes for
the NBA), a window (last 5, 10 or 20 played
games, this season or every stored game) and an optional line. A facts strip
under the chart gives games, average, median, low to high, standard deviation,
how many games cleared the line (or the average) and the last five against the
window. Missed games are left out and counted. Rest days are days since the
team's previous stored game, so NFL players with no stat in a game do not
look rested.

**Player stats** (`?sports=leaders`): every player's per-game averages for one
season, over the whole season or each player's last 10 or 5 played games.
Filter by team, position group (NBA guards / forwards / centers; NFL QB, RB,
WR, TE) and games played; sort any column, or show the top 20 as bars against
the average of the players shown.

**Team stats** (`?sports=teams`): records, home, away and last-10 records,
streak and points per game from final scores, and for any stat what each team
put up per game, what it allowed, and what it allowed to each position group.
Sort any column, or chart one measure for every team against the league
average. Selecting a team opens its players in Player stats.

The game panel can switch every player to one stat and shows each player's
last ten games as small bars around their own average, and a **vs opponent**
column: the player's average against tonight's opponent over this season and
last, with the number of games.

**Matchup** (top of the game panel, `matchupView` in `lib/sports/read.mjs`;
everything is this season before this game):

- Both teams side by side: record, home and away records, last 10, streak,
  points scored and allowed per game and point difference from final scores,
  then the chosen stat (or rebounds, assists and threes for the NBA; passing,
  rushing and receiving yards for the NFL) scored and allowed per game.
- What each defense allows to each position group (NBA guards / forwards /
  centers, NFL QB / RB / WR / TE) for the chosen stat, or each group's usual
  stat (points; passing, rushing or receiving yards), next to the league
  average.
- Each number carries its league rank: 1st is the best record, the most
  scored and the **fewest allowed** (the toughest defense). The top fifth of
  defenses is tagged "tough" and the bottom fifth "soft".
- The last 10 stored meetings between the two teams (both stored seasons,
  plus the three older NFL seasons the job keeps for the model, since most
  NFL pairs do not meet every season; playoffs included) with the series
  record and average total. Only the meetings reach into those older
  seasons; player numbers stay on the two stored seasons.

Team numbers come from the same pure `teamTable` as the Team stats view, cut
to games before this one, so an old game shows what was known then. Each Pick Builder pick
shows its last ten games against its own line (green would have won); those
values are not saved with an entry.

All of it reads stored box scores only. Nothing here is a forecast except the
model section, which is labeled.

## Server route

The Sports site's `sports/api/auth/[action].js` handles `/api/auth/me?sports=<op>`
through `lib/sports/http.mjs`. Stocks rejects Sports operations.

- Needs `PRIVATE_DATA_ENABLED=1` and a signed session carrying both Owner
  claims (`tr` + `tp`) and a subject (`lib/sports/access.mjs`).
- `SPORTS_ENABLED=0` (Vercel env) is the kill switch: the route answers 404 and
  the pages show their error state. Unset means on.
- A non-Owner session gets 403. Every response is `private, no-store`.
- Ops (all `GET`, `lib/sports/read.mjs`):
  - `status`: the day window, time zones, each league's data status and the
    stat catalog.
  - `board&sport=&tz=`: games starting today or tomorrow in that zone, plus
    the next game after the window.
  - `game&sport=&id=`: the players each team used in its last three games this
    season, with averages of every stat from games before this one and each
    player's averages against this opponent (`vs_opp`, this season and
    last), plus `matchup` (below).
  - `players&sport=&q=`: player search (accents and punctuation ignored).
  - `player&sport=&id=`: a player's latest 40 stored games, with last 5, last
    10, all stored, median, low and high for each stat.
  - `player` also returns `next_game`: the team's next stored game that has
    not started, which a new pick attaches to, and `forecast`: the stat
    model's forecast of each modeled stat for that game (see Stat models).
  - `journal`: every saved paper entry, newest first, settled from the
    stored finals, with the totals (`lib/sports/journal.mjs`).
  - `line-history&sport=&player=` or `&game=` (optional `date=YYYY-MM-DD`,
    `days=1..14`, default 7): every stored step of a player's lines over the
    last days, or of one game's lines on its day (see Line history).
- Pick Builder ops are `POST` with a JSON body and must come from the site
  itself (same-origin check). Bodies over 16 KB are refused.
  - `evaluate`: read-only. Checks the picks against stored games and
    players, adds each pick's history hit counts and the model's chance for
    the typed line, and prices the entry.
  - `save-entry`: saves a paper entry (only before every game starts).
  - `revise-entry`: `{ entry_id, action: "settle", gross, note }` or
    `{ entry_id, action: "withdraw" }`.
  A request the owner can fix (a bad line, a started game, a missing payout)
  comes back as 400 / 403 / 404 / 409 with a short reason the page shows.
  Anything else is a plain 502 with no detail.

### Shared read cache (2026-12-18)

Read-only views (the Sports pages, the props board and the MCP) load their
records through `recordLoader`, which keeps the parsed copy in the serverless
instance (`lib/sports/read-cache.mjs`). On Vercel a record read in the last
hour is reused without a store read, so a page can show data up to an hour old;
after that the bytes are fetched and parsed again only when they changed. A
write in the same instance drops its record at once. Cached records are
deep-frozen, so code that edits one must load it with `readSportsJson`. Vercel
settings: `SPORTS_READ_TTL_MS` (default 3600000; `0` checks the bytes on every
read) and `SPORTS_READ_CACHE=0` (off).

## Storage

JSON files in the private R2 store under `_stonks/sports/v1/`
(`lib/sports/store.mjs`). That prefix is outside the published data
generations: `/data/*` refuses it, `sync-data.mjs` never pushes or deletes it,
and the MCP’s general key filter refuses it (only the Sports MCP tools’ own reader can read Sports records, below). Each read is capped at 24 MB.

| Kind | Key | Written by |
|---|---|---|
| `status` | `status/{sport}.json` | each league's data job (last run, seasons, counts) |
| `players` | `{sport}/players.json` | data jobs (players plus provider ids) |
| `games` | `{sport}/games/{season}.json` | data jobs |
| `player-games` | `{sport}/player-games/{season}.json` | data jobs (packed rows, below) |
| `model` | `{sport}/model.json` | data jobs (stat model numbers and their check, plus the same-game links as `joint`; about 120 KB for NBA, 70 KB for NFL) |
| `lines` | `{sport}/lines/{YYYY-MM-DD}.json` | props scans (every pregame PrizePicks main line matched to a stored player, by game date in ET; since 2026-11-11; NBA also keeps each game's sportsbook spread and total under `games`) |
| `line-history` | `{sport}/line-history/{YYYY-MM-DD}.json.gz` | props scans and the Owner props board (every step of every line, gzipped, by game date in ET; since 2026-12-03, see Line history) |
| `closing-prices` | `{sport}/closing-prices/{YYYY-MM-DD}.json.gz` | props scans (each book's exact last price before each game, gzipped, by game date in ET; since 2026-12-28, see Closing prices) |
| `statcast` | `mlb/statcast.json` | MLB data job (Baseball Savant expected stats per finished season, three kept; since 2026-12-03) |
| `market-check` | `soccer/market-check.json` | soccer data job (football-data.co.uk closing 1X2 prices matched to the frozen forecasts, with the graded summary; since 2026-12-03) |
| `injuries` | `{sport}/injuries.json` | NFL data job (the official injury report, newest week; since 2026-11-11) |
| `observations` | `markets/observations.json` | Pick Builder (captured lines, append-only) |
| `journal` | `journal/entries.json` | Pick Builder (paper entries, append-only revisions) |

JSON was chosen over a database for now: the data is small, written by one
scheduled job per league plus two owners, and R2 stays inside its free tier.

Player-game rows are stored packed (`lib/sports/rows.mjs`): one `columns`
list and an array per row, instead of repeating every key. A full NBA season
went from 16 MB to 4 MB. `unpackRows` returns the plain records the schema
defines and can unpack a single player without the rest of the season.

## Data jobs

`.github/workflows/sports-data.yml` runs twice a day, at 13:20 UTC (early
morning in the US, after the providers' overnight updates and the previous
night's games) and, since 2026-11-11, at 22:30 UTC (late afternoon in the US:
provider fixes made during the day, the NFL's Friday injury report and roster
moves before the evening's NBA games), and on demand. GitHub starts these
scheduled runs late: in the week to 2026-11-17 the 13:20 run began between
13:45 and 17:56 ET and the 22:30 run between 21:00 and 22:10 ET, after most
NBA tip-offs. NFL and NBA are separate jobs, so one provider's
outage never blocks the other. Each runs `npm run test:sports`, then
`node scripts/sports-ingest.mjs --sport=<league>`. Both leagues share one
ingest (`lib/sports/ingest.mjs`) with a small adapter per provider
(`lib/sports/leagues.mjs`):

- Keeps the current and previous season. Sports labels a season by the year
  it starts (NFL 2026 = Sept 2026 to Feb 2027; NBA 2026 = 2026-27). The
  current season refreshes every run. A finished season is stored once with
  `complete: true` and is not downloaded again unless the adapter version
  changes. Postponed games do not hold a season open.
- Stores a player's line only once the schedule marks that game final. A
  line for a game still in progress (or one the schedule has not caught up
  with) waits for the next run, so a partial stat line never reaches the
  logs, averages or charts.
- Writes data first and the status record last. If a refreshed season would
  lose more than 20% of its stored rows, or a download fails, nothing is
  replaced: the status record shows the failure and keeps the last good time.
- The status record also names the latest stored game, so a provider that
  lags shows on the page.
- After the data, the job refits the stat models on the stored seasons and
  writes `<sport>/model.json`; the status record carries the check (see Stat
  models). A failed refit keeps the stored model and is noted; the game data
  still lands. NFL also keeps three older finished seasons for the model only
  (`modelHistory: 3`, about 6,500 rows each, downloaded once) and NBA one
  (`modelHistory: 1`, the 2024-25 season, since 2026-11-11); the pages still
  read two seasons. A missing older season is noted and never fails the run.
- The refit reads the real PrizePicks lines stored so far (the issued props
  record and the line archive, `lib/sports/line-archive.mjs`) and scores the
  held-out forecasts at them too (see Stat models).
- Checks its own data every run (`integrity` in the status record, since
  2026-11-11, adapter version 2, which re-downloaded every season once):
  per season the rows added or fixed, the box scores that do not add up to
  the final score, and (NBA) a second source. The box-score check runs on
  the seasons read this run; a finished season kept as stored was checked
  when it was read, so its old count does not repeat as a warning every run.
  The status message and the MCP's `data_check` carry the warnings; the log
  prints counts only.
- Logs counts only, because workflow logs are public.

**NFL** (`lib/sports/nflverse.mjs`) reads five nflverse release files:
`schedules/games.csv`, `stats_player/stats_player_week_<season>.csv`,
`players/players.csv`, `snap_counts/snap_counts_<season>.csv` and
`injuries/injuries_<season>.csv`. It keeps quarterbacks, running backs,
receivers and tight ends and converts kickoff times from US Eastern to UTC.
Since adapter 2 (2026-11-11):

- **Spread and total.** The schedule's closing spread and total stay on each
  game (`lines: { total, home_margin }`, `home_margin` > 0 when the home team
  is favored); the moneylines are still dropped.
- **Snap counts.** Each played row gets `snaps` and `snap_pct` (offensive
  snaps and share of the team's). nflverse lists a player in the weekly stats
  only when he recorded a stat, so a skill player who played offensive snaps
  and recorded nothing used to be missing; the snap file adds that game as an
  all-zero row (`source: 'snaps'`, `zero_stat_game` in the log). That added
  934 / 983 / 947 / 814 / 408 games to the 2022-2026 seasons, and every NFL
  model scored better with them. Snap rows that match no stored player are
  counted (`snap_rows_unmatched`). A season with no snap file says so and
  keeps the old behavior.
- **Official injury report.** The newest week of the NFL's own report (game
  status Out / Doubtful / Questionable, practice participation, injury) is
  stored as `nfl/injuries.json`. It is shown beside ESPN's listing and marks a
  player out (Out, Doubtful) or unsure (Questionable) only for the week of
  his next game. It is labeled `not_yet` when the report is for an earlier
  week or when his team has filed nothing for this week yet (teams file from
  the Wednesday before a Sunday game; before the 2026-11-11 audit every
  player on a team that had not filed read "not listed"). Listed with no game
  status yet reads "no game status yet"; a filed team without him reads "not
  listed". nflverse
  can lag: on 2026-11-11 its file held all of week 9 but only two teams of
  week 10, so ESPN's live report stays the primary source.
- **Current team and roster status.** `players.csv` `latest_team` and
  `status` (ACT, RES = injured reserve, PUP, CUT, …) are kept. A traded
  player shows the new team before his first game with it; a player not on
  the active roster is marked out and is never ranked. A practice-squad
  player (DEV) is marked unsure, not out: he plays when the team elevates him
  for the game.
- **Two-way players (adapter 3, 2026-11-20).** The weekly file lists a
  player by his listed position group, so a cornerback who also plays
  receiver (Travis Hunter) was dropped from the stats and kept only as an
  all-zero snap row: his 101-yard game was stored as 0. A player outside
  QB / RB / WR / TE with a target or carry in 3+ games of a season file
  (`TWO_WAY_MIN_GAMES`, `twoWayPlayers`) is now stored like a receiver or
  back (WR when targets lead, else RB) with his offensive snaps; a game with
  no offensive snap and no touch is left out of his averages, and one-off
  trick plays (a punter's fake) stay out. The status record counts
  `two_way_players`, `two_way_rows` and `other_position_rows_skipped`. The
  version bump re-downloads every NFL season once (free GitHub release
  files).
- **Advanced columns and depth charts (adapter 4, 2026-12-03).** The weekly
  file's advanced columns are kept on every row (`NFL_ADVANCED`: sacks taken,
  passing / receiving air yards and yards after catch, first downs, passing,
  rushing and receiving EPA, CPOE, PACR, RACR, target share, air-yards share,
  WOPR; signed where nflverse makes them negative). Each row also carries
  `depth_starter` (1 / 0) from nflverse's depth charts: the weekly chart to
  2024, and from 2025 the newest dated snapshot before game day, at most 10
  days old (never the chart of game day itself). The players record carries
  the newest chart (`depth: { starter, as_of }`, plus `prior_starter` / `prior_as_of`). `check` adds counts per
  season (`advanced`: rows with the columns, team games whose target shares
  do not add up, rows whose share disagrees with the targets, team games with
  no listed quarterback starter) and the chart's age; it warns under 95%
  coverage, past 2% bad shares, past 20% team games with no listed
  quarterback starter (7-9% is normal on the dated charts and 13-14% on the
  2022-24 weekly ones: a backup starting for an injured or rested starter),
  under 60% stat rows with a depth flag, and, in season, a chart more than
  10 days old. The depth chart has its own download ceiling (300 MB, the
  dated file passed 80 MB in December 2026) and is read and parsed once per
  run for both the rows and the players record. On game day the newest chart
  is often that morning's; the players record keeps the one before it too
  (`prior_starter`, `prior_as_of`), and the live flag reads the newest chart
  dated before game day, as the model's check does. The version bump re-downloads every NFL season once.
  What the model does with them is under "NFL advanced inputs" below.

**NFL advanced inputs (sports-model-9, 2026-12-03).** The offline research
(`scripts/sports-nfl-research.mjs` on a local copy built with
`scripts/sports-nflverse-local.mjs`; results, aggregates only, in
`research/sports/nfl-advanced/latest.json`) tested 17 candidates on two
holdouts (every game, and games before 2026-03-01) and at real PrizePicks
lines: target share, air-yards share and WOPR trends, aDOT trend, the RACR
gap, receiving and rushing EPA per play, QB CPOE, EPA per dropback and sack
rate (`lib/sports/nfl-advanced.mjs`), plus Next Gen Stats separation and
yards after catch over expected, Pro Football Reference broken tackles and
drops, FTN charting blitz rate faced (research only; FTN's licence is CC
BY-SA, so nothing from it ships) and the depth-chart flag. Three passed and
are served (`GAME_FACTORS.nfl`, only for the stats in `FACTOR_STATS`):
`air_trend` (air-yards share, last 3 games against the 7 before) for
receptions, `qb_epa` (EPA per dropback over the last 6 games) for
completions, and `depth_start` (listed as a starter now against his last 4
flagged games) for receptions, carries and rush + rec yards; the daily refit
still checks each one per stat and drops it where it stops beating leaving
it out. In the 2025-26 games alone (the dated-snapshot era) `air_trend` and
`qb_epa` did not pass; the refit's own holdout decides. Referees (the
schedule's `referee`, crew total-points lean against the market total) were
tested for totals and team bets and do not help (correlation about 0 in
every era, lean hit rate 48%). Pass-route participation was not usable (its
route is the targeted receiver's only, and there is no 2026 file). No NFL
stat beats a coin flip on real lines with these inputs either, so NFL picks
stay on the books' prices (`nfl-market-1`). Live: the forecast reads the
players record's chart when it is dated 0-10 days before the game
(`liveDepthFlag`); forecasts carry `depth_chart` and `advanced_inputs`, the
player route and MCP carry `advanced` (last 4 games and season: shares, aDOT,
RACR, YAC per catch, EPA per target / carry / dropback, CPOE, sack rate,
first downs; a blank column is never shown as zero) and `depth_chart`, each
game its depth flag and advanced columns, `sports_get_player` warns
`DEPTH_CHART` when a usual starter is listed behind the starter, and the
player page's Overview shows the advanced table. Test:
`node scripts/sports-nfl-advanced-smoke.mjs` (run by `sports-nba-smoke`).

**NBA** (`lib/sports/hoopr.mjs`) reads the hoopR release files from
`sportsdataverse-data`: `espn_nba_schedules/nba_schedule_<year>.csv` and
`espn_nba_player_boxscores/player_box_<year>.csv`, where hoopR's `<year>` is
the year the season ENDS (Sports season + 1). It keeps regular season,
play-in and playoff games of the 30 NBA teams (All-Star and exhibition teams
are skipped). Did-not-play rows are kept with their reason and null stats, and
are left out of averages. Player names come from the box scores. hoopR's files
usually run a day or two behind the latest games.

Adapter 2 (2026-11-11) fixes three things the data audit found: rows with a
missing athlete id are filled from the same game's roster by name (33 rows in
2025-26), a player listed twice in one game keeps the played row and drops
the did-not-play copy, and each game's box score is summed against the final
score. Seven 2025-26 Chicago games are short by one player's points (ESPN
lost his line); they are counted as `box_points_off` and named in the private
status record. Since the 2026-11-11 audit a blank row (no minutes, no stat,
no did-not-play flag, no reason) in a team-game whose box points fall short
of its final score is dropped as unknown (`unknown_rows_dropped`; those seven
rows) instead of being stored as a game he sat out, which had counted as an
absence on his page. A blank row in a game that adds up is still a
did-not-play. Each run also checks up to
15 recent games against NBA.com's public box-score files
(`cdn.nba.com/static/json`, `nbaComCheck`): final scores, each player's
points, rebounds and assists, and players NBA.com has but the store does not.
Only counts and a few examples are kept in the status record; nothing from
NBA.com is stored as data, and when the files cannot be reached the check
says `unavailable` and the run goes on. The check compares hoopR's own finals
only (games filled from NBA.com, below, are skipped).

**NBA.com backfill (2026-12-05).** hoopR's release files are rebuilt by a
volunteer job; from 2026-12-02 they stopped, and every final after
2026-12-01 was missing while each run still finished "ok". Now a game hoopR
still lists as not final 4 hours after its start (within 30 days, at most 40
a run) takes its final score from NBA.com's schedule when NBA.com has it
final (`nbaComFinals`), and a final game with no hoopR rows takes its box
score from `boxscore_<id>.json` (`nbaComFillRows`): the same stat columns,
starters, minutes and did-not-play rows. Players map to their ESPN ids by
name and team (this season's box scores, then the stored players); a player
with no ESPN id yet is stored as `nbacom:<personId>`. A box score whose
points do not add up to the final score is not stored. The game carries
`box_source: 'nba.com'`, and its season stays open (`complete: false`), so
hoopR's own rows replace these as soon as it publishes the game. The log
prints `NBA.com fill: X of Y overdue finals ...`. `SPORTS_NBA_BACKFILL=0`
(job environment) reads hoopR alone.

**Finals behind (2026-12-05, every league).** Each run counts current-season
games that started over 6 hours ago and are still not final in what it read
(`integrity.finals_behind`: games and the oldest date), with a warning. The
MCP's `data_check` reads `stale` when the oldest is over a day and a half
old even after a run that finished ok, and adds `SOURCE_BEHIND`; the Sports
page's data chip shows "N finished games missing" and the data card a
"Finished games without a final score" row.

**Accuracy check (2026-11-20).** The stored stats were compared with outside
copies. NFL: every stored QB / RB / WR / TE row matched nflverse's weekly
file exactly; the one gap was the two-way players above, now fixed. NBA: a
sample of 278 player lines matched NBA.com's box scores (none off, one
missing), and 7 of 1,322 2025-26 games still have box points short of the
final score (the ESPN gaps above; repairing them needs NBA.com or ESPN,
which the build sandbox cannot reach). NFL final scores come from the
nflverse schedule only; there is no second free source to check them
against.

Local checks without credentials:

```bash
node scripts/sports-ingest.mjs --sport=nfl --dry-run                  # network, writes nothing
node scripts/sports-ingest.mjs --sport=nba --dry-run --source-dir=DIR # local CSV copies
```

Dry runs on 2026-11-02:

| League | Games | Player games | Players | Stored size |
|---|---|---|---|---|
| NFL (2025, 2026) | 557 | 9,111 | 748 | about 1.4 MB |
| NBA (2025-26, 2026-27) | 2,526 | 37,182 | 655 | about 5.3 MB |

## Pick Builder

Payout math lives in `lib/sports/payout.mjs`; checks, saving and settlement
in `lib/sports/journal.mjs`.

**Payouts are typed in.** The owner enters the gross multiplier the app shows
for this exact entry (stake included: 3× on $10 pays back $30). Power pays only
when every pick hits; flex can pay for fewer. The site never derives a payout
from the number of picks. Payouts clear when the picks or the entry type
change.

**Chances are the owner's.** Each pick shows how often the player cleared the
line in stored games before this one (last 5, last 10, all stored). Each count
carries a Wilson 95% range on its decided games (`wilsonRange` in
`payout.mjs`; pushes left out), shown on hover and, from 5 games, as a line
under the counts: 6 of 10 is "likely 31-83%", which is why a short run should
not be read as the player's true rate. A rate can be copied into the chance
box only from 5 or more games and when it is not 0% or 100%, and it is
labeled "from history". Nothing fills a chance in by itself. A shared link
never carries chances. Sources: `manual`, `history`, `model`, and `book` (the
sportsbook no-vig chance, set only by the MCP's `use_book_chances`).

**What the page computes** (roadmap V4 §5):

- Breakeven for power: `1 / M`, the chance all picks must hit together to pay
  back the stake on average.
- Breakeven per pick (`perPickBreakeven`, since 2026-11-11): the chance EACH
  pick needs if they were equal and independent. Power: `M^(1/n)` inverted,
  so 3 picks at 6× need 55.0% each. Flex: solved from the whole payout table
  (the `p` where `Σ C(n,k) p^k (1−p)^(n−k) × payout(k) = 1`). Shown as the
  "Each pick needs" tile and returned as `breakeven_per_pick`. A table that
  never pays back has none.
- Independence baseline: `P(k hit)` from the Poisson-binomial over the
  entered chances, `expected back = stake × Σ P(k) × payout(k)`, expected
  profit and return. Fixture: $1, 9% to hit both, 55× pays +$3.95 expected,
  +395%, breakeven 1.81818%; at 53× it is +$3.77.
- Range under any link between picks (Fréchet bounds):
  `max(0, Σp − (n − 1)) ≤ P(all hit) ≤ min p`.
- Picks from the same game are flagged: their results move together, so
  multiplying chances would be wrong. They are priced with the measured links
  between them (see "Same-game chances" below) once every pick has a chance.
  When a pair has no measured link, or a player's team is not known, the page
  shows the breakeven and the reason, never a combined number.

**The multiplier you need (`breakeven_multiplier`, 2026-12-01).** Every
evaluation (page, journal check and MCP; not saved with the entry) also
carries `evaluation.breakeven_multiplier` (`breakevenMultiplier` in
`journal.mjs`), worked out with or without a typed payout:
- Each pick's chance: the owner's, else the books' no-vig chance, else the
  measured promo rate, else the model's, labeled `source`.
- `chance_all_hit`: the picks priced together the way the entry is priced
  (independent; same-game picks through their measured links or one shared
  number). Same-game picks with no measured link use the plain product,
  labeled `status: if_unrelated`.
- `breakeven_multiplier` = 1 ÷ `chance_all_hit`. 80% × 80% = 64%, so
  breakeven is 1.56×, and 2.5× would return about +60% at those chances.
- `worth_it_multiplier`: the multiplier that still returns 10% at cautious
  chances (each pick at the lowest of its sources and the model's tested hit
  rate; one source alone takes 3 points off). 80% × 80% gives 77% × 77% =
  59.3%, so 1.86×. `multiplier_for_return` gives +10% and +25% at the main
  chances; `link_range` the breakeven across the same-game range.
- With a payout typed, `offered_multiplier` and `verdict`: worth_it,
  thin_edge (above breakeven, under the margin) or below_breakeven. For flex
  the multipliers are for the all-hit payout alone.
The MCP repeats the written-out math as a `BREAKEVEN` warning (or
`BREAKEVEN_UNKNOWN` naming the picks with no chance), and the page shows one
line under the expected-value read.

**Is it a good bet? (`ev_check`, 2026-11-13).** Every priced entry carries
`evaluation.ev_check` (`evCheck` in `payout.mjs`, attached in
`evaluateEntry`), so the page, the saved journal and the MCP give one answer.
It reads the evaluation the pricer already made and changes no number:

| Verdict | When |
|---|---|
| `negative_ev` | The expected return is below 0. With no combined chance (same-game picks without a measured link), below 0 under every link. |
| `unsure` | 0 or more, but about break-even (under 0.05%, shown as 0.0%), or below 0 at the low end of the same-game range (power, flex and parlays alike), or at the model's tested hit rates (below); with no combined chance, the any-link range runs from below 0 to above 0. |
| `positive_ev` | 0.05% or more and it stays at 0 or more through every check. |
| `unknown` | A payout or a chance is missing, or nothing bounds the return (flex with no combined chance). |

A loss too small to show (under 0.05%) is still `negative_ev`, worded "loses
a little (under 0.1% of the stake)".

The **tested hit rates** check prices the same entry again with each player
pick whose chance is the model's own moved by the holdout miss at that
chance: `model.tested.shift`, read off the stat's reliability curve
(`curveMiss` in `models.mjs`: straight lines between the centres of
neighbouring bins with 30+ held-out games, the end bins' miss beyond them,
turned to the pick's side). A bin's own miss jumps at its edges (NBA blocks:
a 59.9% call would take the 50-60% bin's +1.8 points, a 60.0% call the 60-70%
bin's −5.2), so the curve is read instead. `model.tested` still carries the
pick's bin (`said`, `hit`, `games`: the numbers behind the MCP's
`MODEL_TESTED` note and the page's "In testing, calls near …" line), and the
pick's bin needs 30+ games for any shift. Typed, history and book chances
and game bets stay as entered; the result is `at_tested_rates`. `weak_picks`
names the picks that drag the entry: a chance under what each pick needs if
all were equal and independent (power, flex, a one-price parlay), or, for a
parlay with each pick's odds, a pick that loses on its own odds. The page
shows the verdict, its one-line `reason`, the weak picks and how many
chances were typed in or copied from hit rates in a box above the numbers
(`evCheckHtml`). It is a warning only: a negative entry can still be saved
(owner, 2026-11-13: the lines come from outside apps and the MCP is used to
check a parlay, not to place it). The MCP repeats the reason as a
`NEGATIVE_EV` or `EV_UNSURE` warning.

**Saving.** A paper entry needs the app, the entry type, a stake and the
payout; chances are optional. Every game must still be ahead. The entry keeps
the evaluation it had at save. Each pick is also appended to
`markets/observations.json` as a captured line (`source: "manual"`). Both
files are append-only and written under an R2 lease (`withLease`), so two
saves cannot overwrite each other; a busy lease answers "try again". Entries
carry an owner tag (a hash of the session subject), never the Discord id.

**Settling** happens when the journal is read, from the stored finals:

| Case | Result |
|---|---|
| Final, stat above / below / equal to the line | hit / missed / push |
| NBA player did not play, or has no row once the game's box score is stored | void |
| NBA game final but its box score not stored yet | stays open |
| NFL player has no row (the file leaves out players with no stat) | stays open |
| Game postponed or canceled | void |

A power entry with any miss is lost. Any push or void sends the entry to
"needs your payout", because each app handles those its own way; the owner
types what the app paid. That typed amount can also close an NFL pick with no
row. It is allowed only after every game has started, never overrides an
entry the finals already settled, and can be corrected. **Withdraw** is for an
entry saved by mistake and works only before any game starts. Only the owner
who saved an entry can change it. Outcomes: won (more back than staked),
stake back, partly paid, lost.

The journal totals settled entries (paper profit and return) and, next to
them, the sum of the expected profit those entries had at save, so the
baseline can be checked against what happened.

**Shared links.** `/?tab=sports-pick-builder&entry=<base64url JSON>` fills
the draft (`lib/sports/prefill.mjs`: `encodePrefill` / `decodePrefill`; the
page reads the parameter once and removes it). Fields: `v: 1`, `operator`,
`format`, `stake`, `payouts`, `promo` (type and sizes, never a chance), and
`legs` of `sport`, `player_id`, `game_id`, `stat`, `side`, `threshold`, plus
`offer_type` / `normal_line` on Goblin, Demon and promo lines. The MCP's `sports_evaluate_entry` hands these
out after Claude or ChatGPT reads a screenshot. The owner still checks and
saves.

**Line types (2026-12-02, `lib/sports/line-types.mjs`).** A PrizePicks
player line is normal (standard), a Goblin (green icon 👺: a lower line that
pays less) or a Demon (red icon 😈: a higher line that pays more); Goblins
and Demons are More only, in every sport. The Pick Builder's Line menu, the
saved entries and the NBA pair tool show each with its icon. The MCP's
`sports_evaluate_entry` returns `line_type`, `line_icon` and the stored normal
line (`stored_normal_line`, from the props scans' line archive) per player
pick, and warns `LINE_TYPE_CHECK` when a "normal" line sits 1.5 (or a tenth of
the line, whichever is more) under or over the stored one, `LINE_TYPE_MISMATCH` when a Goblin is not below it or a Demon
not above it. The payout log keeps each player with the line and line type;
`sports_get_payout_log` sets each Goblin / Demon mix's top payout beside the
all-normal one. Since 2026-12-11 a Goblin not below or a Demon not above the
stored normal line counts as unclear (❔), not as a Goblin or Demon: its
entry is its own pricing class and breakeven-table mix (`u1`), and is left
out of the Goblin / Demon payout and gap reads (`left_out_unclear`). The
typed label stays on the record. Since 2026-12-13 (audit F8) a line typed
normal that sits that line-type gap below or above the stored normal line
(`looks_goblin` / `looks_demon`) is unclear too, instead of pricing as an
all-normal entry; an unclear pick's text leads with ❔ and reads "Demon label"
(or "Normal label") with why, instead of the typed 😈 and "Demon"; new records
store the pricing icons in `structure.line_icons`; and `recent` recomputes
icons, unclear count and `shape_key` from the legs, so older records read the
same way. The props board and the issued props record still use
standard lines only (Goblins for the NBA pair tool, as before).

**Promos (2026-11-20, `lib/sports/promo.mjs`).** The owner types what the app
shows; nothing reads PrizePicks.

- **Entry promo** (the Promo box): a profit boost (`boost_pct`, optional
  `max_boost` dollars: the profit above the stake grows by that share, so a
  50% boost turns 6× into 8.5×; a loss is unchanged), or a protected play (a
  net loss comes back as bonus credit worth `conversion` per $1, 40¢ when
  left empty, optional `max_bonus`). The evaluation's `promo` block gives the
  expected return with and without it and the boost or conversion that breaks
  even, from the same outcome table as the entry (`promoValue`). A settled
  boosted entry pays the boost in cash (`boost_cash`); a protected loss shows
  its bonus credit and its value apart from the cash result.
- **Promo lines** (each pick's Line box): Discount (a Taco / Flash Sale line
  below the normal line, More only, with the normal line) and Guarantee (the
  0.5 line, More only). They are priced from measured rates, not the model's
  curve, kept in `model.json` as `promo_tables` by the refit: the
  **clearance table** (real lines, from the archive and the mirror seed, in
  up to four buckets of similar size; for each, the share of results above
  the line at every 2.5% below it) and the **zero table** (held-out
  forecasts in ten bins; the share of players who played and recorded none,
  beside the model curve's own chance of 0). A pick gets `promo_line`
  (chance, range, how many games, what a normal line that size clears) and a
  "Use X% (measured)" button (source `measured`). The model's curve
  underrates zeros for yardage and big counts (NFL receiving yards: 15% of
  players forecast near 24 yards had none, the curve says 3%), which is why
  the Guarantee reads the zero table. `at_normal_lines` reprices the entry
  with every promo line back at its normal line and no entry promo: what the
  promo lines added.
- **Journal.** Saved entries keep `promo` and `promo_kind`; the summary adds
  `by_promo` (normal, promo, and each kind apart) and the calibration
  `promo_lines` (the measured rate against what happened).

**Parlay check (2026-11-20, `lib/sports/parlay-check.mjs`).** Every
evaluation carries `parlay_check`, shown under the numbers and returned by
the MCP: the chance every pick hits against what the payout needs (with the
promo), the expected return with and without the promo, the same entry at
the books' and at the model's chances, and per pick its chance and source,
the chance it needs given the others (held fixed, treated as unrelated), the
gap, the books' and the model's chance, and how far it can be trusted.
Verdicts: `plus_ev` only when the return is positive and every chance is a
sportsbook price or a measured promo rate; `plus_ev_untested` when it rests
on model chances for a stat that trails a coin flip at real lines or is
experimental; `plus_ev_books_disagree` when the same entry loses at the
books' prices; `plus_ev_unconfirmed` for the owner's or hit-rate chances;
`negative_ev`, `unsure`, `unknown`. A read, never a block. A saved entry
keeps only the verdict and trust.

**Browser storage.** The unsaved draft lives in sessionStorage
(`stonks-sports-draft-v1`) and is gone when the tab closes. Saved entries are
only in R2.

## Stat models

`lib/sports/models.mjs` (`sports-model-7` since 2026-11-20, adding the
return-from-absence and NFL vacated-volume inputs and the promo tables;
`sports-model-5` since 2026-11-13, adding the NBA lineup input; `sports-model-4` since 2026-11-11: the game
spread and total and the NFL snap share; `sports-model-3` the same day: 21
stats, teammates out, real lines; `sports-model-2` added the gated
recalibration). Deterministic and AI-free: the same stored games always
give the same numbers.

**Forecast.** expected stat = expected opportunity × rate per opportunity ×
opponent factor × home/away factor, then a straight-line correction, then
(NBA) the teammates-out lift where it tested better.

| Stat | Opportunity | Who (scored role) | Curve |
|---|---|---|---|
| NBA points, rebounds, assists, 3-pointers, steals, blocks, turnovers; combos PRA, points + rebounds, points + assists, rebounds + assists, blocks + steals | minutes | everyone (20+ minutes) | negative binomial |
| NFL passing yards | pass attempts | QBs (20+ attempts) | normal |
| NFL pass + rush yards | attempts + carries | QBs (20+) | normal |
| NFL completions, pass attempts | pass attempts | QBs (20+) | negative binomial |
| NFL receptions, receiving yards | targets | WR, TE, RB (3+ targets) | negative binomial |
| NFL rushing yards, carries | carries | RB, QB (6+ carries) | negative binomial |
| NFL rush + receiving yards | carries + targets | RB, WR, TE (6+) | negative binomial |

Combos are modeled as their own stat from the summed box-score values
(`statValue`), not by adding two forecasts, so the spread fits the combo.
Fantasy score, field goals, free throws, offensive/defensive rebounds and NFL
touchdowns, interceptions and targets stay history only.

- Opportunity: the player's recent games, recency weighted (NBA last 10,
  half-life 5; NFL last 8, half-life 4), pulled toward his own longer average.
- Rate: recency weighted over a longer window and shrunk toward the league
  rate for his position group.
- Opponent: what that team allowed in its recent games against the league
  average, shrunk hard by sample size (NBA 30 games, NFL 20).
- Correction: `x ≈ a + b × forecast`, fitted on past forecasts (slope held to
  0.6-1.2). It pulls back forecasts that ran high.
- Spread: variance = `a + b × forecast`, fitted on past misses. Counts use the
  negative binomial with that variance (a Poisson when it is not above the
  mean); passing yards are not skewed like a count, so they use a normal curve
  on whole-yard bands. A whole-number line gets a push chance.
- Fewer than 5 stored games with the stat, a player not on either team, or a
  position outside the table: no forecast, and the page says why.

**Check.** `buildModel` walks the stored seasons day by day and forecasts
each game from earlier days only. The first 60% of days fit the correction and
spread; the last 40% are held out and scored against the last-10 hit rate
(smoothed) and the plain average. Only regular-role games are scored (20+
expected minutes; 20+ attempts; 3+ targets; 6+ carries), the players lines
are posted for. The check uses the player's last-10 average rounded to a half
point as a stand-in line. A stat is `validated` only with 300+ held-out games,
a lower Brier score than both baselines and chances off by 3 points or less on
average (expected calibration error, 10 bins); otherwise `experimental`, with
the reason. A forecast for a smaller role than the check covers is always
shown as experimental.

**Real lines (since 2026-11-11).** Every props scan now stores each pregame
PrizePicks main line it matches to a stored player (`lines` in Storage; one
entry per game, player and stat, written only when a line is new or moves).
The refit reads those and the issued props record, and scores the same
held-out forecasts at the line PrizePicks really posted
(`evaluation[stat].real_lines`; pushes on whole lines are left out), against
the player's last-10 hit rate at that line and a coin flip. Once 300 held-out
games have a real line, a stat must beat both there too or it is not
validated. Until then the Model check card shows the count. The archive
starts empty, so this fills in over the season.

**Mirror seed (2026-11-20).** The public PrizePicks mirror
(github.com/enkday/prizepicks-data-mirror: one standard-line snapshot a day
since December 2025; its README allows any use) was matched to stored games
and players once by `scripts/sports-mirror-seed.mjs` (run by hand, never by
a workflow: both teams and a start within 10 minutes, the player among those
whose last stored game was with that team, the first pregame line per game,
player and stat) and committed as `research/sports/prizepicks-mirror/<sport>.json.gz`
(`[date, game_id, player_id, stat, line]`, no outcomes). The data job reads
it from the checkout (`lib/sports/mirror-seed.mjs`, no network, no store
write); a line the props scans archived for the same pick wins (archive,
then issued, then mirror). As of 2026-11-19 it holds 39,084 NBA lines (308
snapshots) and 8,096 NFL lines (278). With them the real-line check fills at
once: on the 2026-11-19 data the model scored worse than a coin flip at
real lines for NBA points, rebounds, assists and turnovers and for every NFL
stat with 300+ lines (Brier about 0.25-0.28 against 0.25), and only threes,
steals and blocks beat it slightly. So once the job runs, most stats read
experimental and carry `real_lines_check`; that is the honest read, since
PrizePicks' own lines already hold what the model knows. `real_lines.sources`
counts `mirror` beside `issued` and `archive`.

**MLB seed (2026-12-29).** The same mirror's MLB file, matched the same way
(`--sport mlb`; a doubleheader is told apart by its start): 28,519 lines of
the 2026 season (March 25 to October 28). Until then every MLB stat read
"Passed the check" with no real line behind it. On these lines nine of the
thirteen stats lose it (total bases, runs, hitter strikeouts, walks, pitcher
strikeouts, pitching outs, hits allowed, earned runs, walks allowed); hits
keeps it by a hair (Brier 0.2493 on 2,213 held-out lines), and RBIs (97
lines), pitches thrown (222) and hits + runs + RBIs (none) have too few to
be tested. The seed is refreshed by hand: run the script again after a season.

**Teammates out (NBA, since 2026-11-11).** A regular is a player whose latest
game was for that team within 12 days, who played 3 of his last 5, and who
averaged 15+ minutes over his last 10 played. When regulars are missing, a
player's forecast is multiplied by `1 + beta × minutes missing / 240` (minutes
capped at 120). Beta is fitted on the earlier days by least squares and kept
only when it beat no adjustment on the holdout on both Brier and log loss
(`evaluation[stat].teammates_out`, `context.absence`). In the check, who was
missing comes from the box scores (a player with no played row); live, the
props board, the player page, the Pick Builder and the MCP read the ESPN
injury report (Out or Doubtful, the same list that already gates props). The
player being forecast never counts as their own teammate out (`exclude` in
`teamAbsence`), and the props board's small teammate-DNP rank bump is skipped
when the forecast already applied the lift. A late scratch is not known in
advance, and the box-score check knows a few absences the report would only
have shown as questionable, so the measured lift is a little optimistic. NFL
showed no consistent lift across seasons and is not adjusted.

Since 2026-11-11 the site's player page shows the player's own listing for
the next game and the teammates listed out (with their usual minutes), and
each Pick Builder pick says when its player is listed Out, Doubtful or
Questionable (`nextGameAvailability` in `lib/sports/http.mjs`; the free ESPN
feed, cached two minutes; saving reads the same report as checking, so a
model chance keeps its label). Nothing about the listing is saved with an
entry.

**Tuning (2026-11-02, real seasons).** The first cut shrank minutes and
targets toward the position-group average, which pulled stars down and lost
to both baselines. Dropping that, pulling toward the player's own longer
average, harder opponent shrink, the correction line, the straight-line
spread and the normal curve for passing yards gave:

| Stat | Seasons | Held out | Brier: model / last-10 / average | Off by |
|---|---|---|---|---|
| NBA points | 2025-26 + 2026-27 to date | 5,200 | 0.242 / 0.255 / 0.254 | 1.6 pts |
| NBA rebounds | same | 5,200 | 0.237 / 0.253 / 0.242 | 0.9 pts |
| NFL passing yards | 2022-2026 | 890 | 0.247 / 0.261 / 0.251 | 3.0 pts (just over the bar) |
| NFL receptions | 2022-2026 | 3,867 | 0.234 / 0.249 / 0.252 | 1.3 pts |

The structural choices were made looking at these holdouts, so the numbers
flatter the model a little; the daily refit re-checks it on new games.

**More stats (2026-11-11, `sports-model-3`).** NBA now reads three seasons
(2024-25 to 2026-27 to date), NFL five. Brier score on the holdout, model /
last-10 hit rate / plain average:

| Stat | Held out | Brier | Off by | Teammates out | Recalibrated |
|---|---|---|---|---|---|
| NBA points | 14,443 | 0.241 / 0.254 / 0.260 | 1.4 pts | on (beta 0.22) | no |
| NBA rebounds | 14,443 | 0.235 / 0.252 / 0.244 | 1.2 | on (0.13) | no |
| NBA assists | 14,443 | 0.234 / 0.250 / 0.247 | 1.2 | on (0.20) | yes |
| NBA 3-pointers | 14,443 | 0.215 / 0.227 / 0.221 | 1.0 | off | no |
| NBA steals | 14,443 | 0.225 / 0.241 / 0.229 | 0.7 | off | yes |
| NBA blocks | 14,443 | 0.198 / 0.211 / 0.199 | 0.6 | off | no |
| NBA turnovers | 14,443 | 0.228 / 0.243 / 0.236 | 0.4 | on (0.20) | yes |
| NBA PRA | 14,443 | 0.240 / 0.254 / 0.262 | 1.8 | on (0.20) | no |
| NBA points + rebounds | 14,443 | 0.240 / 0.254 / 0.259 | 1.4 | on (0.20) | no |
| NBA points + assists | 14,443 | 0.240 / 0.254 / 0.262 | 1.6 | on (0.22) | no |
| NBA rebounds + assists | 14,443 | 0.237 / 0.255 / 0.253 | 1.3 | on (0.16) | yes |
| NBA blocks + steals | 14,443 | 0.227 / 0.244 / 0.232 | 0.8 | on (0.08) | no |
| NFL passing yards | 893 | 0.249 / 0.260 / 0.252 | 3.1 (experimental) | n/a | no |
| NFL pass + rush yards | 939 | 0.245 / 0.258 / 0.250 | 2.8 | n/a | no |
| NFL completions | 893 | 0.240 / 0.252 / 0.246 | 2.3 | n/a | yes |
| NFL pass attempts | 893 | 0.240 / 0.252 / 0.245 | 2.4 | n/a | yes |
| NFL receptions | 3,884 | 0.234 / 0.249 / 0.252 | 1.5 | n/a | no |
| NFL receiving yards | 3,884 | 0.236 / 0.249 / 0.251 | 1.4 | n/a | no |
| NFL rushing yards | 1,442 | 0.231 / 0.252 / 0.248 | 2.8 | n/a | no |
| NFL carries | 1,442 | 0.232 / 0.257 / 0.262 | 1.7 | n/a | yes |
| NFL rush + receiving yards | 2,895 | 0.235 / 0.252 / 0.251 | 1.2 | n/a | no |

Tried on the same holdouts and left out because they did not help: rest days
(back-to-backs), game pace, defense by position, an early-season factor (not
stable across seasons) and a short-game mixture for blowouts and early exits.
The negative binomial beat the normal curve for NFL rushing, receiving and
rush + receiving yards; passing and pass + rush yards stay normal. With
only two NFL seasons, passing yards had 239 held-out games, which is why NFL
keeps older seasons. Forecasts know nothing about news; NFL rest is used
for passing volume and NBA rest was tested and is not (see "Return from
absence and vacated volume"); they know about injuries through the NBA
teammates-out lift, the NFL vacated volume and a player's own return from
missed games (the site and the MCP show
the injury report beside them, and the MCP the sportsbook price, see "MCP
tools").

**Game spread, total and snap share (2026-11-11).** Two more inputs
(`GAME_FACTORS`), each tested per stat the same way as the teammates-out
lift and kept only where it helped:

- `game_lines`: the team's implied points (`(total ± spread) / 2`) and the
  spread, against the league's usual. NFL reads the schedule's closing line;
  NBA reads the sportsbooks' median spread and total that the props scan
  archives every half hour (PropLine's `spreads,totals` markets, which ride
  the existing NBA reference request: no extra request).
- `snap_trend` (NFL): the player's snap share in his last two games against
  his last eight played games (four with a snap count at least), so a
  growing or shrinking role moves the forecast before the averages catch up.
  A played game without a snap count is skipped, not replaced by an older
  one, so the check and the live forecast read the same eight games.

A factor is applied only when, on the later held-out dates, it beats leaving
it out on both Brier score and log loss and the Brier gain is bigger than
its day-clustered standard error. On the 2026-11-11 data the spread and
total are applied to 8 of 9 NFL stats (not carries) and the snap share to
receptions, rushing yards, rush + receiving yards and carries. Every NFL
stat scored better than before (with the zero-stat games too):

| NFL stat | Held out | Brier before → after (last-10 / average) | Spread/total | Snap share | Recalibrated |
|---|---|---|---|---|---|
| Passing yards | 881 | 0.2485 → 0.2472 (0.261 / 0.252) | on | off | no |
| Pass + rush yards | 929 | 0.2447 → 0.2434 (0.258 / 0.250) | on | off | no |
| Completions | 881 | 0.2402 → 0.2392 (0.251 / 0.245) | on | off | yes |
| Pass attempts | 881 | 0.2400 → 0.2378 (0.251 / 0.244) | on | off | yes |
| Receptions | 3,780 | 0.2342 → 0.2336 (0.250 / 0.254) | on | on | yes |
| Receiving yards | 3,780 | 0.2361 → 0.2358 (0.249 / 0.253) | on | off | no |
| Rushing yards | 1,429 | 0.2312 → 0.2278 (0.252 / 0.247) | on | on | yes |
| Carries | 1,429 | 0.2319 → 0.2287 (0.257 / 0.263) | off | on | no |
| Rush + receiving yards | 2,874 | 0.2347 → 0.2326 (0.252 / 0.251) | on | on | no |

Passing yards is now validated (calibration error 0.026); pass + rush yards
moved the other way, to experimental, at 0.0301 against the 0.03 bar. NBA
has no archived spreads and totals yet, so its `game_lines` check reads
"fewer than 200 games with this input on each side of the check yet" and
nothing changes until the archive fills (roughly the first month of
archiving). NBA's numbers are otherwise unchanged by the data fixes (all
twelve stats validated). The recalibration decision now compares unrounded
scores (a stat that tied at four decimals used to flip run to run).
**Weather** (temperature, wind, roof) was tested on the NFL holdout with the
real game-day readings and gave no gain beyond noise on any stat, so it is
not used.

**Lineup: starting or off the bench (NBA, `sports-model-5`, 2026-11-13).**
A study of held-out games (scripts and outputs in the project's
`sports/blowout-study/`) found the NBA model over-calling bench regulars
(20+ expected minutes, not starting): PRA overs said 46.3% and hit 38.2%,
points 45.6% / 39.1%. Nearly all of that came from lineup surprises: a usual
starter who comes off the bench plays fewer minutes than the model expects,
and a usual bench player promoted to start plays more. The model does not
know the lineup before tip, and the player's start share alone was too weak
to help.

So the NBA game factors gained `lineup`: `z = (1 if off the bench, else 0)
- (1 - start share)`, where start share is how often the player started the
last 10 played games (at least 5 with a starter flag). A usual starter moved
to the bench reads +1, a usual bench player who starts −1, the usual role 0.
In the check the starting flag comes from the box score; live it is used
only when it is given: the Pick Builder's **Starting** box on each NBA pick
(Not known / Starts / Off the bench), `starting` on the MCP's
`sports_evaluate_entry` picks and `sports_get_player`, and `starting=yes|no`
on the player route. Unknown leaves the forecast exactly as before.
Forecasts carry `lineup: { starting, usual_start_share, factor, applied }`;
the MCP warns `NO_LINEUP` when a usual starter (80%+) has no lineup given and
says `LINEUP` when it moved the forecast.

On the 2026-11-13 data (NBA 2024-26) the lineup factor passed the factor
check on all 12 stats (beta about −0.19 to −0.30, so a usual starter off
the bench is forecast about a quarter lower):

| NBA stat | Brier without → with | Gain ± SE |
|---|---|---|
| Points | 0.2407 → 0.2373 | 0.0034 ± 0.0007 |
| Rebounds | 0.2350 → 0.2331 | 0.0019 ± 0.0005 |
| Assists | 0.2340 → 0.2316 | 0.0024 ± 0.0005 |
| Threes | 0.2153 → 0.2143 | 0.0011 ± 0.0004 |
| Steals | 0.2248 → 0.2240 | 0.0008 ± 0.0002 |
| Blocks | 0.1982 → 0.1981 | 0.0002 ± 0.0002 |
| Turnovers | 0.2275 → 0.2262 | 0.0013 ± 0.0003 |
| PRA | 0.2399 → 0.2350 | 0.0049 ± 0.0008 |
| Points + rebounds | 0.2395 → 0.2349 | 0.0045 ± 0.0008 |
| Points + assists | 0.2402 → 0.2361 | 0.0041 ± 0.0007 |
| Rebounds + assists | 0.2371 → 0.2339 | 0.0032 ± 0.0006 |
| Blocks + steals | 0.2266 → 0.2257 | 0.0009 ± 0.0003 |

These gains assume the lineup is known, as it is in a box score. A pick
made before lineups are out gets none of it, which is why the Starting box
exists. The same study found no reliable gain from the pregame spread or a
blowout-minutes adjustment, so neither is used.

**Return from absence and vacated volume (`sports-model-7`, 2026-11-20).**
Six more game inputs were tested with the same factor check, on all seasons
and again on games before 2025-07-01 (NBA) / 2026-03-01 (NFL), offline with
`scripts/sports-factor-research.mjs` (a local copy of the records, no
network). Three passed both times and are now served; the rest were noise or
passed on one holdout and not the other:

- `return`: the first game back after missing 2+ of the team's finished
  games (`RETURN`, the player's last played game for that team within 60
  days; counted from the stored schedule, `gamesMissed` /
  `teamFinalDates`, the same way in the check and live). Players back from
  a few missed games record less: the betas are all negative, about −0.06 to
  −0.09 NBA and −0.08 to −0.23 NFL (quarterbacks most). It passes NBA
  rebounds, threes, steals, PRA, points + rebounds, points + assists and
  blocks + steals, and NFL passing yards, pass + rush yards, completions,
  rushing yards and carries. Forecasts carry `return_from_absence: {
  games_missed, factor, applied }` only on that first game back.
- `vacated` (NFL): the share of the team's targets and carries per game, over
  its last 4 games, held by regulars who are not playing (`VACATED`: played 3
  of those 4, 3+ targets or 5+ carries a game there, last game within 21
  days; each share held to 60%). In the check "not playing" is no row for
  the game; live it is the injury report's Out or Doubtful (`teamAbsence`
  for NFL, the same report and matching as NBA's teammates out). It passes
  receiving yards (targets beta +0.33), rush + receiving yards and carries
  (carries beta +0.52). Forecasts carry `vacated: { targets_share,
  carries_share, factor, applied }` when a share is above 0, and the NFL
  teammates out list each regular's targets and carries.
- Work handed to a fill-in (NFL, since 2026-12-13; the share since
  2026-12-29): when a runner or receiver is ruled out (not just Doubtful),
  40% of his recent carries and targets a game go to the active players of
  his position group, by their own recent share (`redistributeVolume`,
  `REDISTRIBUTE.keep`), and the vacated factor is left out for them. It was
  80%: over 75 games this season for backs with a teammate officially out it
  projected 55.6 rushing yards, 40% projects 45.3 and they ran for 46.9
  (receiving yards, 311 games: 32.6, 28.1 and 28.6). The same number now
  reaches the board, the player page, the Pick Builder and the MCP; before,
  the player's own page handed him nothing (`nflTeamAbsence` read his oldest
  game as his last). Forecasts carry `redistributed: { added, carries,
  targets, from }`. Owner Settings site switch `SPORTS_NFL_FILL_IN` (`0`
  brings 80% back).
- Starting quarterbacks (`sports-model-13`, 2026-12-29): a quarterback listed
  as the starter (`liveDepthFlag`) is projected only from games where he threw
  10 or more passes, once he has two (`quarterbackGames`, `QB_STARTS`); no
  carries are handed to him on top. Replayed week by week with only earlier
  games: at his 2nd to 4th start in a row (83 games with a line of 150+,
  December 2025 to December 2026) the forecast went from 158.7 to 183.0
  passing yards against an actual 220.4, and its miss from 82.5 to 67.2 (the
  line: 210.6, 53.8). Over every listed starter the miss went from 63.3 to
  60.2 in 2026 and from 59.1 to 58.9 in 2025. A first or second start still
  reads low (every stored game counts until he has two), and so does a
  starter the depth chart does not list yet. The fit and its check read
  every game, as before: fitting on starts too did slightly worse on both
  seasons. Forecasts carry `starts_only: {
  games, attempts }` when games were left out. Owner Settings site switch
  `SPORTS_NFL_QB_STARTS`.
- `rest` (NFL): a short week (5 days or less since the team's last finished
  game) and 12+ days off (`REST`, `teamRestDays`). It passes completions and
  pass attempts on both holdouts, with the same direction both times: a
  short week means about 4-8% more passing volume, a bye about 1-2% less.
  Forecasts carry `rest: { days, short_week, bye, factor, applied }` on
  those weeks. NBA rest (back-to-backs, 3+ days off) passed on different
  stats each time and stays out.

| Factor | NBA, all seasons | NBA, earlier holdout | NFL, all seasons | NFL, earlier holdout | Served |
|---|---|---|---|---|---|
| Return from absence | 7 of 12 stats | 8 of 12 | 5 of 9 | 5 of 9 | yes |
| Vacated targets / carries (NFL) | — | — | 3 of 9 | 4 of 9 | yes |
| Rest (NBA back-to-back, 3+ days off; NFL short week, bye) | 2 | 3, mostly different stats | completions, attempts | the same | NFL yes, NBA no |
| Rest against the opponent's | 0 | 0 | 0 | 0 | no |
| Time zones crossed | 2-3 | 4, different stats | 0-1 | 1, different | no |
| Same-position minutes out (NBA) | 3 | 1, different | — | — | no |

The gains are small (NBA return about 0.0001-0.0002 Brier per stat; NFL
passing up to 0.004), so these move a forecast a few percent on the games
they touch. The two holdouts overlap (both include the 2024-25 season), so
they are not fully independent; every refit tests each input again per stat
and applies it only where it still passes. Where an input is missing (no injury report read, the Pick
Builder page, which reads none) the forecast is exactly as before; the
return input needs only the stored schedule, so it works everywhere. The
player page and each Pick Builder pick say when either input moved the
forecast. Earlier tests that stay out: pace and defense by position beyond
the opponent factor, early season, a blowout mixture, weather and the NBA
pregame spread.

**Recalibration, gated (2026-11-11).** The refit also fits a Platt curve
(`fitCalibration`: `sigmoid(a + b × logit p)`, `a` held to ±0.5 and `b` to
0.5-1.5) on the held-out chances and tests it cross-fitted: fit on the first
half of the holdout dates, scored on the second, and the reverse. The curve
is applied only when that cross-fit beats the raw chances on both Brier and
log loss with 200+ games on each side; otherwise the stat keeps its raw
chances and the Model check card says why. It is applied to the chance of
going over every whole number (`calibratedCdf`), so the 80% range, the five
lines and the typed line stay one consistent curve. On the 2026-11-11 data
no stat passed: a curve fitted on all of the holdout looked better but did
worse on the half it had not seen, so all four keep raw chances. With
`sports-model-3` (more stats, a third NBA season) it passes for NBA assists,
steals, turnovers and rebounds + assists and NFL completions, pass attempts
and carries; the others keep raw chances.

**Two notes instead (2026-11-11).** What the check did find:

- Early season: forecasts for a player's first games of a season (under 8 in
  NBA, under 3 in NFL) ran high, because they lean on last season. On the
  holdout: NBA points +1.6 (1,693 games), NFL passing yards +16 (246 games),
  rebounds and receptions near zero. `evaluation[stat].early_season` stores
  the miss, each forecast carries `early_season`, and the player page, Pick
  Builder and MCP (`EARLY_SEASON`) say so when the miss is 5% of the mean or
  more.
- Tested at this chance: each forecast carries `tested`, how often the
  holdout games the model put in the same chance band actually hit (from 30
  games). Example: an over the model called 23.6% sits in a band where it
  said 26.8% and 27.0% hit over 307 games. The MCP flags `MODEL_TESTED` when
  the two differ by 5 points or more.

**Where it shows.** Player pages: the next game's forecast for each modeled
stat (expected, 80% range, chance of the over at five lines), with a line on
the game inputs (favored or underdog by how much, the game total, the
team's implied total, and for NFL the snap share last 2 vs last 8 games),
each saying which stats used it and which only show it. Next to it, the
availability line: ESPN's listing and, for NFL, the official report for that
week and the roster status. Pick Builder:
each pick's model chance for the typed line, with its range and the ±10%
opportunity check, and a button to use it (`probability_source: "model"`,
kept only when the number is exactly the model's). Saved picks keep a small
snapshot of the model's read. The journal shows, for settled picks, the model
chances and the chances used against what happened (count, average chance,
hit rate, Brier). Each league page has a Model check card, which also lists the same-game links and their check. Each stat's folded row also says whether
recalibration, the teammates-out lift and each game factor are on, with the
scores with and without (until the 2026-11-11 audit the status route dropped
these, so the card never showed them). A Pick Builder pick shows the
player's injury line (ESPN, and for NFL the official report and roster
status) only when he is out or unsure, plus the game total and team's
implied total and whether this stat's forecast used them.

## Game bets, odds and parlays (2026-11-12)

The Pick Builder takes every kind of NBA and NFL line Kalshi and the
sportsbooks list that the stored data can price, not only player lines.
Kalshi's game pages (winner, spread, total, team totals) and player pages
(points, rebounds, assists, threes, double-doubles, yards, touchdowns) map as:

| Kalshi / sportsbook | Pick Builder |
|---|---|
| Game winner | Game bet, `moneyline` (an NFL tie pushes) |
| Spread ("wins by over 5.5") | Game bet, `spread` (−5.5 = favored by 5.5; whole lines push) |
| Win by X or more | Game bet, `win_by` (yes / no) |
| Total points | Game bet, `total` over / under |
| Team total | Game bet, `team_total` over / under |
| Player "25+ points" | Player line, over 24.5 (the page shows "25+" beside the line) |
| Double-double / triple-double | Player line, `double_double` / `triple_double` over 0.5 (NBA) |

Futures, awards and season-long markets are left out: nothing stored prices
them.

**Code.** `lib/sports/bets.mjs` holds the pick kinds, the game-bet checks and
labels, results from the final score, the price parser and fair odds.
`lib/sports/entry-price.mjs` prices an entry (below). The journal
(`journal.mjs`) takes a pick `{ kind: 'team', sport, game_id, market, team,
side, line }` beside player picks; a game bet gets the team game model's
chance (win, push and loss separately), fair odds, the books' no-vig chance
where it is the market's own line, and the team's record against the same
line this season (the small chart). It settles from the final score; a
canceled or postponed game voids it. Two picks that can never both win
are refused: both teams to win, over and under the same player line that
cannot both land, and game bets on one number with no final score that pays
both (over 240.5 and under 220.5; GS −5.5 and PHX −3.5; win by 10+ and not
by 7+; `neverBothWin` in `bets.mjs`, with the page's copy checked against it).
Ranges and nested picks are allowed and priced on the one number (win by 7+
and not by 10+ is a 7-9 point win). A win-by "no" (side `under`) gets the
model's no chance.

**Adding one.** The Pick Builder's "Game bet" tab (league, game, bet, team,
line; the model's chance shows as you type) or a game's Team bets checker
("Add to Pick Builder"; its odds box reads the same three price forms). Spread
boxes keep a keyboard with a minus sign on phones.

**Odds.** A price can be typed as American (−110, +150), decimal (1.91) or
Kalshi cents (62¢, or .62). It is stored as the decimal multiplier, stake
included, and shown in all three forms (`parsePrice`; the page's copy is
`priceOf` in `sports-client.mjs`, and `sports-pick-smoke` checks they agree).
The entry shows an Odds table: fair odds for all picks winning at the chance
shown, fair odds if the picks were unrelated, the odds or payout the app
offers, and the edge (expected profit per $1; a parlay counts a pushed pick
dropping out, a power entry counts a push as a miss as its table does).

**Parlay format.** For a sportsbook or Kalshi, choose the Parlay entry type
(picking either app switches to it). Type each pick's odds and they are
multiplied, or type the one price the app shows for the whole parlay
(many books price a same-game parlay below the multiplied odds). Settling:
any losing pick loses the parlay; with each pick's odds, a pushed or voided
pick drops out and the rest pay at their own odds; with one combined price a
push goes to the owner to enter what the app paid. Two picks on the same
number in a parlay (a team to win and to cover) get a note: most sportsbooks
refuse them or price them well below the multiplied odds. A shared link keeps
a long-shot price's size (121× goes back into the box as +12000).

**Pricing (`evaluateOutcomes`).** Each pick wins, pushes or loses when one
game number lands on its side of a cut: a player's stat, the home team's
margin (to win, spread, win by), the game total, or one team's points
(`latentOf` in `bets.mjs`). Picks on the same number share it exactly, so
"LAL to win" and "LAL −5.5" together are just the −5.5 chance, and "LAL −5.5"
with "BOS to win" can never both win. Different numbers in one game are drawn
together with the measured links (the same seeded Gaussian copula, 100,000
draws); a game with one number is computed exactly. Every pick's three
outcomes go into an outcome table (up to 3⁶ rows) that pays out power, flex
and parlay from one place. Player-only entries give exactly the numbers and
seed they gave before (`sports-joint-smoke` compares them).

**Links with game numbers (`sports-joint-2`).** The data job now fits the
links on player misses and the team game model's misses together
(`teamJointRecords` in `team-model.mjs`: each team's margin and points and
the game total, walk-forward), so a player's points can be priced with
their team's margin or the game total. The game total is measured against
the home team's margin only, as the price reads it (pooling both teams'
margins cancels it to a link of exactly 0; fixed in the audit the same day). On the 2026-11-12 real data: NFL 50 game-bet
links measured, 24 passed (a running back's rushing yards with his own team's
margin +0.21; a team's points with the game total +0.72); NBA 65 measured, 60
passed (a player's points with his team's margin +0.12; a team's points with
the game total +0.79). A pair with no measured link is left unpriced, with the
range under any link and the "if unrelated" chance.

## Same-game chances

`lib/sports/joint.mjs` (`sports-joint-2` since 2026-11-12, with game numbers; method `gaussian-copula`), with the
normal-curve helpers in `lib/sports/normal.mjs`. Deterministic and AI-free.

**What it measures.** Every scored forecast in the stat-model check leaves a
miss. Each miss becomes a normal score: where the result fell on that
forecast's own curve (the middle of its whole-number step). For every kind of
pair in one game (the same player's two stats, teammates, opponents; for each
two stats) the **link** is the correlation of those scores. That one number
already holds the shared conditions roadmap §5.3 lists (pace, minutes, game
script, shared targets), measured from the stored games instead of simulated
play by play. A link needs 30+ games; its 95% interval uses Fisher's z and
counts games, not pairs (pairs from one game share players, so this errs
wide). Links are refit with the model every day and stored in `model.json` as
`joint.pairs["<stat>|<stat>|<relation>"]`.

**How an entry is priced.** Each pick wins when its own normal score lands
past the point that gives the chance the owner entered (over: the top `p`;
under: the bottom `p`). The scores of picks from one game are drawn together
with the measured links, 100,000 seeded draws per game (Cholesky; links that
do not fit together are pulled toward 0 and the page says so). That gives the
chance all picks hit and the chance of exactly k hits for flex. Picks from
different games are independent, so the games' results are combined by
convolution. The **range** re-runs the same draws with every link at the low
and the high end of its 95% interval (a higher link between two winning
directions always raises the all-hit chance) and stays inside the any-link
bounds. The page also shows the chance with the picks treated as unrelated.
The result carries `joint_probability`, `range`, `independent_probability`,
`bounds`, `distribution`, the expected payback, `links`, `model_version`,
`as_of_date` and `simulation: { draws, seed }` (the seed is a hash of the
picks, chances and links, so the same entry always gives the same number).

**Check.** Links are fitted on the earlier 60% of days and scored on the later
40% (the same split as each stat's check). For each later pair, the copula's
four outcomes (both cleared their stand-in line, only one, neither) are scored
(Brier) against treating the two as unrelated. A link is `validated` only with
300+ later pairs, a score no worse than independence, and a both-cleared rate
within 2 points of what happened; otherwise `experimental` with the reason. A
link near 0 can pass: then the check says treating that kind of pair as
unrelated was right. An entry is `validated` only when every link in it is
and every same-game pick has a regular-role forecast (the links were measured
on regular-role players).

**Real seasons (2026-11-02).** The links that matter:

| Pair | Seasons | Link | Later pairs: both cleared / link said / unrelated said | Check |
|---|---|---|---|---|
| NBA one player's points and rebounds | 2025-26 + 2026-27 to date | +0.28 | 5,200: 24.7% / 23.8% / 20.0% | passed |
| NFL QB passing yards and a teammate's receptions | 2022-2026 | +0.24 | 3,759: 25.0% / 23.5% / 20.0% | passed |
| NFL opposing QBs' passing yards | 2022-2026 | +0.11 | 424 pairs, scored worse than unrelated | experimental |
| NBA teammates' or opponents' points | 2025-26 + 2026-27 to date | about 0 (−0.01, +0.02) | treating them as unrelated was about right | mixed |

Two QBs on one team (a mid-game change) show −0.72 but have too few pairs to
check. The link is one number per kind of pair: a particular star duo may move
together more or less than teammates in general.

**Limits.** No play-by-play game simulation, no pace or injury inputs beyond
what the links already carry, and the check uses stand-in lines because past
lines are not stored. The joint chance is only as good as the chances typed in.

## Schema

`lib/sports/schema.mjs` (version 1) holds the sports, stats, statuses and
validators, and the stat catalog (see Stats). Every catalog stat can be shown
and picked; `statIds(sport, { modeledOnly: true })` gives the ones with a
model: NBA points and rebounds, NFL passing yards and receptions.
`marketSeriesKey` names one line series (operator, game, player, stat, period,
contract family); the threshold and side are left out so a line that moves
stays in the same series.

## Team bets

Since 2026-11-12 each game panel has a **Team bets** block and the MCP has
`sports_team_odds`: the chance of a team winning, winning by X or more,
covering a spread, the game total and either team's total going over or
under. `lib/sports/team-model.mjs` (deterministic, no AI) is refit by the
same twice-daily data job into `_stonks/sports/v1/<sport>/team-model.json`;
`lib/sports/team-bets.mjs` builds the block and the tool's answer.

Since 2026-11-15 (`lib/sports/win-by.mjs`) the block also shows each team's
**winning-margin bands** (the chance of each band, the most likely result and
the 50% / 80% margin ranges), **Kalshi's prices** for the game winner and the
win-by markets beside the model (read by the data job from Kalshi's free
public API into `<sport>/kalshi-games.json`; NFL `KXNFLGAME` / `KXNFLSPREAD`,
NBA `KXNBAGAME` / `KXNBASPREAD`, both seen live since the first run on 2026-11-16; `SPORTS_KALSHI=0` skips
it), and a **live record**: every forecast is frozen before the game into
`<sport>/win-by-record/<season>.json` and graded after the final (favorite
won vs the model's chance, Brier against a coin, the chance on the band that
happened, finals inside the 50% / 80% ranges, margin miss vs the books'
spread, and model vs Kalshi on the same games). Test:
`node scripts/sports-win-by-smoke.mjs`.

How a game is forecast:

1. **Ratings.** Each team has an offense and a defense rating (points scored
   and allowed above the league average), updated after every final game by
   a fixed share of the miss and shrunk toward average between seasons.
   Walk-forward: each game is predicted only from games before it. A home
   edge, and a rest edge where it beat leaving it out, are added; rest gaps
   over 30 days count as none (`REST_MAX_DAYS`).
2. **Market.** With a sportsbook spread and total (NFL from the schedule,
   NBA from the archived sportsbook median), the expected margin and total
   start from the market and move toward the ratings only by the share that
   improved earlier games (`blend`).
3. **Spread of outcomes.** Margins, totals and team scores are whole numbers
   with favorite values (NFL wins by 3 and 7), so each is a normal curve over
   whole numbers reweighted by how often each value happened, centered on the
   expected value, with the measured misses as widths. The stored curves are
   rounded and trimmed; every chance divides by the curve's own sum, so win,
   push and lose always add to 1.
4. **Check.** Fitted on earlier seasons and scored on the latest finished
   season and this season so far, per kind of bet (moneyline, spread, win by
   X, total, team total) against the market alone (else a coin flip). A kind
   is `validated` with 300+ held-out results and a calibration error of 0.03
   or less. NFL also reads 8 more finished seasons of schedule for this model
   only (`teamHistory`). NBA games with a market line borrow the ratings'
   wider miss until about 200 archived NBA lines exist (`WIDTH_UNTESTED`), so
   those chances lean toward 50%.

On the page: a lead line (who is favored and by how much, the model's win
chance), a **checker** (pick a kind of bet, a team or side, a line and an
optional American price: the chance, push chance, fair price, breakeven and
expected return per dollar), a lines table (moneyline, the main spread and
total, team totals, win by 1 / 5 / 10 / 15 / 20 for NBA and 1 / 3 / 7 / 10 /
14 / 17 for NFL), a win-by chart, the team numbers behind it (record against
the spread, over / under, average margin and total, close-game record, big
wins and losses, home / away margins, last ten margins, rest, ratings with
league ranks, and NBA pace and points per 100 possessions from the box
scores) and the check card. The board shows each game's win chance. A
positive expected return on a kind of bet that has not passed its check
carries a warning: a big edge there usually means the model is missing
something. The page's checker (`tbPrice` / `tbChances` in
`sports-client.mjs`) is a copy of the server's `priceTeamBet`;
`sports-team-smoke` prices 432 bets both ways and fails on any gap over
0.0001.

**Book chances.** NBA games carry the books' no-vig chances (Shin's method,
the median across books) for the home team winning (`h2h`), covering the
main spread and the game going over the main total. The cover and over
chances come only from books whose main line is the stored median line, so
the chance is for that exact line; when the books split around it there is
none. A model chance 5 points or more from the books' is flagged
(`BOOK_DISAGREES`).

The sportsbook game lines are their own PropLine request (`game_lines` in
`loadPropSources`' parts, `spreads,totals,h2h` from the reference books),
next to the player prices. Until 2026-11-12 they rode the player request;
every NBA scan after the game markets were added to it failed with the
reference feed "unavailable", which stopped the NBA props record and left
no NBA game lines in the archive. Split, a failed game read leaves the
player prices up and the other way round, and the scan log names the
provider's HTTP status for a failed read. The NBA research collector
skips the game request (`--no-game-lines`) and the props view falls back to
the line the hourly props scan archived for that game day.

## MCP tools

The Sports connector at `<sports-origin>/mcp` exposes Owner-only tools for
all four leagues. `lib/mcp/sports-tools.mjs` includes `sports_get_data_health`,
`sports_list_games`, `sports_find_players`,
`sports_get_game`, `sports_team_odds`, `sports_get_player`,
`sports_evaluate_entry`, `sports_get_model_check`, `sports_get_prop_record`
and `sports_get_league_stats`. They call the same functions as the pages
(`leagueView`, `evaluateEntry`, `journalView`, `modelSummary`), so the same
stored games, model and seed give the same answer. `SPORTS_ENABLED=0` hides
them. `sports_get_game` returns each player's averages as one map per
measure (`last5`, `last10`, `average`, `median`, `low`, `high`,
`stat_games`), each keyed by stat, for the league's main stats or the
`stats` named, with `vs_opp_avg` / `vs_opp_games`, and the `matchup`
limited to the same stats; `sports_evaluate_entry` returns each pick's history as
`hit_history`. Both shapes keep the numbers inside the MCP's size limit,
which shortens deep objects and drops keys named `history`.

Since 2026-11-12:

- `sports_team_odds` takes a `game_id`, or `team` (and `opponent`) to find
  the next stored game, plus up to 12 `bets` (`market` moneyline / spread /
  win_by / total / team_total, `team` or `side`, `line`, optional American
  `price`). It returns the forecast (expected margin and total, win chances,
  the market it started from), each bet priced (chance, push, fair price,
  breakeven, expected return per dollar, the books' chance and the gap), the
  lines ladder, a win-by ladder keyed `1+` to `30+` per team (an object, so
  the size limit keeps all 30), the team numbers and the check per kind of
  bet. NBA reads the books' live game lines when the feed answers, else the
  archive. Warnings: `NOT_VALIDATED`, `WIDTH_UNTESTED`, `NO_MARKET_LINE`,
  `BOOK_DISAGREES`, `GAME_FROM_SCHEDULE`, `BET_<n>`.
- `sports_list_games` carries each upcoming game's `team_win`.
- `sports_get_player` adds `upcoming` (the team's next five games, as on the
  player page) and `splits`: the player's averages over the played games
  among the newest 40 stored (`LOG_LIMIT`) for up to seven main stats, by
  home / away, started
  / bench (NBA), team won / lost, close games and blowouts, favored /
  underdog, rest, season and opponent (top 15, with the team's record and
  the latest meeting). `games_used` and `note` say how many games they cover.
- `sports_get_model_check` adds `team_model`: the team model's check per
  kind of bet.

Since 2026-11-20 `sports_evaluate_entry` takes `promo` (profit_boost,
protected) and each player pick's `offer_type` (standard, goblin, discount,
guarantee; demon since 2026-12-02) and `normal_line`, returns `promo_line` on promo picks and
`evaluation.parlay_check` (see Pick Builder) repriced with the books' chance
per pick, and warns `PLUS_EV`, `PLUS_EV_UNTESTED`, `BOOKS_DISAGREE`,
`PLUS_EV_UNCONFIRMED`, `PROMO_LINE_UNPRICED` and `PROMO_CONVERSION_ASSUMED`.
With `use_book_chances` or `use_model_chances` a promo line takes its
measured rate first (the books post no 0.5 line). NFL forecasts from
`sports_get_player` and evaluate read the injury report for the vacated
input, as NBA's do for teammates out.

The intended flow: send a slip screenshot to Claude or ChatGPT; it reads the
players, lines and payout, finds each player (`sports_find_players`), checks
the entry (`sports_evaluate_entry`, which can leave out `game_id` to use the
player's next stored game and says so) and gives back `pick_builder_link`. The
owner opens it, checks every pick and payout against the app, enters or copies
chances and saves. There is no save tool, the link never carries chances, a
chance is passed only when the owner gave one, and `use_model_chances` copies
the model's chance only when asked.

**Live checks (since 2026-11-11).** `sports_evaluate_entry` and
`sports_get_player` also read two live feeds through the same
`loadPropSources` the props board uses (two-minute cache, `parts` skips the
PrizePicks board and the game-line request): ESPN injuries for both leagues,
and for NBA the PropLine sportsbook prices (`lib/sports/book-price.mjs`).
`sports_team_odds` also asks for the game lines. Nothing is written.

- `book`: the sportsbooks' no-vig chance for that exact side and line (Shin
  margin removal, the median across books, each book listed), with its range
  when only nearby lines are posted. `book_vs_model` gives the gap, and the
  warning `BOOK_DISAGREES` fires when the model and the books differ by 5
  points or more: the books usually know something the model does not
  (injury, role, rest). `use_book_chances` copies the book chance in (source
  `book`). NFL has no sportsbook feed yet, so its picks say so.
- `availability`: the player's ESPN status and the teammates listed out or
  unsure (`INJURY`, `TEAMMATES_OUT`). For NBA, regular teammates listed Out
  or Doubtful feed the forecast's teammates-out lift (`model.teammates_out`:
  minutes missing, factor, whether it applied), and the `TEAMMATES_OUT` note
  says what the model did with them. The player's own status never changes
  the forecast; the warning is there so the reader can.
- Each pick also returns `breakeven_per_pick`, ranges on `hit_history`, the
  model's `tested` record at that chance (`MODEL_TESTED` when the holdout hit
  rate differs by 5+ points) and `early_season` (`EARLY_SEASON`).
- When a feed is down the tool still answers, with `NO_BOOK_PRICES` or the
  feed's state.
- `game_lines` (since 2026-11-11): the game's spread and total from that
  team's side (`total`, `team_margin`, `team_total`, `source` nflverse or
  sportsbooks); `sports_get_player` gives `next_game_lines` (who is favored,
  each team's implied points). The forecast's own `model.game_lines` and
  `model.snap_trend` say whether the model used them (`applied`).
- NFL picks and players also carry the official injury report
  (`availability.official`: week, game status, practice, injury;
  `OFFICIAL_REPORT`) and the roster status (`availability.roster_status`;
  `ROSTER` when not on the active roster, which also marks him out).
  `TEAM_CHANGED` says when a player moved teams after his last stored game:
  evaluate gives no model chance for him (`model.reason: team_changed`).
- `data_check`: when the league's data last updated, the latest stored game,
  the job's state, the NBA.com cross-check summary, the official report week
  and the job's own warnings. `STALE_DATA` fires when the data job has not
  finished for a day and a half; `SOURCE_BEHIND` (since 2026-12-05) when a
  finished game over a day and a half old still has no final score
  (`finals_behind`).

Their store handle reads only the Sports game, player, model, status,
journal, issued-props, line-archive and NFL injury-report records; captured lines and anything outside `_stonks/sports/v1/` are
refused, and every write throws (`sportsReadOnlyStore`).

## Kept apart from market research

Sports is not market evidence. The Owner Market Brief and the MCP feature list
(`list_features`) do not read it; Sports has its own MCP tools above. The
Update Checker lists the pages as on-demand.

## Data sources

| League | Source | Terms | Branch |
|---|---|---|---|
| NFL | [nflverse](https://github.com/nflverse/nflverse-data) releases (stats, schedule with spread and total, players, snap counts, official injury report), twice-daily scheduled job | CC BY 4.0 (FTN charting is CC BY-SA and is not used) | `sports-nfl-data`, `sports-data-integrity` |
| NBA | [hoopR](https://hoopr.sportsdataverse.org/) / ESPN box scores (sportsdataverse-data releases), twice-daily scheduled job; NBA.com public box-score files as a count-only cross-check | Private research only | `sports-nba-data`, `sports-data-integrity` |
| NBA spread, total and moneyline | PropLine `spreads,totals,h2h` (median of the reference books, no-vig chances by Shin's method), its own request beside the player prices since 2026-11-12, archived by Eastern game date | Free key, read-only | `sports-data-integrity`, `sports-team-bets` |
| Player book prices | PropLine reference books, one request per league: NBA DraftKings, FanDuel, BetMGM, Pinnacle, BetRivers, Fanatics, plus Bovada, Unibet, Novig, ProphetX since 2026-11-13; NFL Bovada, Hard Rock, Kalshi, Polymarket (and the big books when they post), since 2026-11-13, read only for the MCP and the scheduled scan | Free key, read-only | `sports-data-fallbacks` |
| NBA player props on Kalshi | Kalshi's public read API (`KXNBAPTS`, `KXNBAREB`, `KXNBAAST`, `KXNBA3PT`), read with the NBA reference prices since 2026-12-03, at most 8 reads each | Free, no key, read-only | `sports-nba-data` |
| MLB | [MLB Stats API](https://statsapi.mlb.com/) schedule and bulk game logs, twice-daily scheduled job (since 2026-12-01) | Free, no key; private research only | `sports-mlb-soccer` |
| Soccer | ESPN site API scoreboards and match summaries for seven competitions, twice-daily scheduled job (since 2026-12-01) | Free, no key; private research only | `sports-mlb-soccer` |
| MLB and soccer lines | PropLine PrizePicks lines, reference books (NBA's list) and game spreads, totals and moneylines (soccer three-way), read only for leagues with a game in the next 36 hours | Free key, read-only | `sports-mlb-soccer` |
| MLB expected stats | [Baseball Savant](https://baseballsavant.mlb.com/leaderboard/expected_statistics) expected-statistics leaderboard CSV, two reads a finished season (since 2026-12-03) | Free, no key; private research only | `sports-mlb-soccer-data` |
| Soccer closing odds | [football-data.co.uk](https://www.football-data.co.uk/) league result CSVs (five leagues), at most once a day each (since 2026-12-03) | Free, no key; private research only | `sports-mlb-soccer-data` |
| MLB and soccer game prices on Kalshi | Kalshi's public read API (MLB winner and run line, one winner series per soccer competition), read by the data job (since 2026-12-03) | Free, no key, read-only | `sports-mlb-soccer-data` |
| Sleeper | Sleeper's public read API (players file once a day, trending adds / drops hourly), read by the props scan (since 2026-12-10), NFL and NBA | Free, no key, read-only; non-commercial with attribution; private research only | `sports-sleeper` |
| Lines | Typed in, or read from a screenshot by Claude/ChatGPT | — | `sports-pick-builder` |

### Book-price fallbacks (2026-11-13)

- **Anchored price.** When no book posts the slip's line (the books stop at
  25.5, the slip is over 26.5), `anchoredPrice` takes the nearest book line's
  no-vig over chance and adds the model's own change in over chance between
  the two lines. It is used only within 2 units or 20% of the book line, is
  labeled `anchored` / `book_anchored` with the line it came from, and its gap
  to the model equals the gap at that book line.
- **Books on different numbers (2026-12-22).** When some books post the
  slip's line and others only nearby numbers (common for NFL: 25 of 40 lines
  had no book chance on Dec 16), `pointChance` moves each nearby number to the
  slip's line by the model's own step (same 2 units / 20% limit), keeps it
  inside what that book's own lines pin it to, and takes the median over every
  book (`mixed_model_step`, with `priced_books` / `moved_books`; each moved
  book reads `moved_by_model_step`). With no model forecast, two or more books
  on the exact line give the chance (`exact_books_only`). Display, Pick
  Builder and MCP only: the issued NFL and NBA picks keep their own rules.
- **NBA Cup final.** The Cup Championship game (`season_type` `CUP`) does not
  count in the NBA's season totals, so season averages on the player page and
  route (`seasonSummary`) leave it out (`cup_left_out`); last-N windows keep
  it.
- **Real-line warning.** `realLinesCheck` flags a stat from 100 real
  PrizePicks lines when its Brier score is no better than an even 50%
  (`real_lines_check` on forecasts; provisional until 300, the validation gate).
- **Game bets.** When the books split around the median spread or total, each
  book within 2 points is moved to the median line on a normal curve (NBA miss
  12.5 margin, 18 total), labeled `method: 'shifted'`.
- **Team blend.** NBA keeps the books' line (blend 0) until the blend toward
  ratings is tested on 200 lined games.
- **NBA.com.** `headersFor` in `scripts/sports-ingest.mjs` sends a browser's
  headers with nba.com as the referring page for `*.nba.com` files.

Not confirmed until a live run with the key: which NFL books the free plan
carries, and whether NBA.com accepts the new headers from the runner. The
NFL scan logs `book_lines=` and `books=` counts.

NBA.com's terms bar gambling use. This section is private research for the
owners and places no bets.

## Cost

$0 added: no new Vercel function, no AI calls, no paid feeds. R2 storage and
GitHub Actions minutes stay inside their free tiers. The 2026-11-11 data
upgrade adds a second daily data run (a few minutes for the two jobs, tests
included, on a public repo's free minutes), a few more R2 writes a day (the injury report,
the game spreads and totals in the line archive), up to 16 small NBA.com
file reads per NBA run. Since 2026-11-12 the NBA game lines are one more
PropLine request per hourly props scan (15 a day; the research
collector skips it, so the baseline was about 125 of the free 1,000 a day after
the 2026-11-17 cadence cut; measured 2026-12-21 about 313 and on 2026-12-11
about 750, see the PropLine request budget above), and the
team model refit adds a few seconds and one R2 write per league per run. The
PropLine feed (free key) is read by the props board and, since 2026-11-11, by
the MCP tools above; all share one two-minute cache per request, so a burst
of calls is one read. The 2026-11-20 promo, parlay-check and model changes
add nothing: the mirror seed is a committed file read from the checkout,
the factor script runs by hand on local files, and the NFL adapter bump
re-downloads the free nflverse files once.
The NFL advanced inputs (2026-12-03) add no AI call: the NFL job reads one
more free nflverse file per season (the depth chart, about 3 MB a season to
2024 and 50-85 MB for the dated 2025 and 2026 snapshots), adapter 4
re-downloads every season once, and the research script runs by hand.
MLB and soccer (2026-12-01) add no AI call and no paid feed: two more data
jobs twice a day (MLB a few minutes, soccer up to 30 on its first runs, then a
few), about 16 MLB Stats API requests and 28 ESPN scoreboards plus that day's
new match summaries a run, and, in season, at most about 225 more PropLine
requests a day (MLB 3 and soccer 2 per league per hourly scan, only with a
game in the next 36 hours). That 2026-12-01 worst case of about 350 is out
of date (the key reached about 750 on 2026-12-11), so the scans keep to the
PropLine request budget above.
The NBA data build (2026-12-03) adds no AI call and no paid feed: at most 8
free Kalshi reads per NBA reference read (about 120 a day from the hourly
scan, plus Owner board opens, all in its two-minute cache), up to 60 small
NBA.com box-score files a data run until the referee backfill is done, and
the stale-line and tracking records (a few hundred KB in R2).
Line history (2026-12-03) adds no request and no AI call: about 0.3 to 0.5 MB
of R2 storage on a busy NBA day and at most one more R2 write per sport per
scan.

## Build plan

One branch and pull request each, from `main`:

1. `sports-shell`: pages, Owner gate, route, storage keys, schema
2. `sports-nfl-data`: nflverse job, the NFL games board, game players, player
   search and game logs
3. `sports-nba-data`: hoopR / ESPN job, the NBA board, players and game logs,
   one shared ingest for both leagues, packed row storage. An owner CSV import
   was planned here; hoopR covers the data, so it is left for later if a
   source goes missing.
4. `sports-pick-builder`: entered payouts, breakeven, the independence
   baseline with its range, same-game flags, the paper journal with
   settlement from final stats, and shared prefill links
5. `sports-models`: per-stat forecasts with a dated holdout check, on the
   player pages and Pick Builder picks
6. `sports-joint`: same-game chances from measured links (Gaussian copula,
   seeded simulation, held-out check per kind of pair)
7. `sports-mcp`: six read-only Owner MCP tools; evaluate returns a Pick
   Builder link to save from (no MCP save tool)
8. `sports-charts`: player charts (bars around the average, trend, hit rates,
   spread, vs minutes or volume, splits), Player stats and Team stats views,
   game-panel and Pick Builder mini charts
9. `sports-combos`: one stat catalog with every stored stat and the combos
   (PRA, P+R, P+A, R+A, B+S, fantasy, rush + receiving yards, pass + rush
   yards) on every page, chart and the Pick Builder
10. `sports-matchup`: the game panel's Matchup section (both teams with
    league ranks, what each defense allows by position, recent meetings) and
    each player's averages against the opponent
11. `sports-team-bets`: the team game model (win, win by X, spreads,
    totals, team totals), the Team bets block and `sports_team_odds`, the
    full player page (`?player=`), player splits and upcoming games in the
    MCP, and the split sportsbook game-line request
12. `sports-bet-types`: game bets in the Pick Builder, odds in American /
    decimal / cents, the parlay format, the outcome-table pricer with picks
    on one number priced exactly, and same-game links with game numbers

## Tests

```bash
npm run test:sports           # access, route, time zones, keys, schema, wiring, both adapters, ingest, views, payout math, the journal, the stat models, same-game chances, the MCP tools, the player / team stats and the team game model (sports-team-smoke: pricing, page/server parity, rest, curves)
npm run test:sports-browser   # Owner / member / signed-out at 1440 and 390, all four leagues, boards, games, logs, forecasts, every chart, the stats views, the model check, the Pick Builder flow, a same-game estimate, game bets and a sportsbook parlay, Team bets and the player page (tabs, keys, focus, Back, deep links)
node scripts/sports-mlb-soccer-smoke.mjs   # MLB and soccer adapters, ingest, routes, competition filter, 90-minute settlement, game lines (also run by sports-nba-smoke)
node scripts/sports-kalshi-props-smoke.mjs   # Kalshi NBA ladders: labels, tight markets, event join, three-book rule, kill switch (also run by sports-nba-smoke)
node scripts/sports-stale-line-smoke.mjs     # stale-line flag, grading, rule, record split, model check block (also run by sports-nba-smoke)
node scripts/sports-line-history-smoke.mjs   # line history: steps, provider times, book price rule, Goblin / Demon, pulled lines, caps, kill switch, size (also run by sports-line-archive-smoke)
node scripts/sports-closing-prices-smoke.mjs # closing prices, 1-point steps, the exact closing read, price and gap on every bet, low receiving-yards lines (also run by sports-line-history-smoke)
npm run build:sports # generate sports/public/ offline
node scripts/sports-nfl-book-picks-smoke.mjs   # NFL book picks, the No edge label, the record splits (also run by sports-props-smoke)
node scripts/sports-nfl-book-browser.mjs       # the NFL board and record in a real browser at 1440 and 390
node scripts/sports-promo-smoke.mjs   # promos, promo tables, the parlay check, the mirror seed (also run by sports-pick-smoke)
node scripts/sports-factor-research.mjs --store DIR --sport nba|nfl [--before DATE]   # offline factor research on a local copy of the records
```
