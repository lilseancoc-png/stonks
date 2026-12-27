# News log

Build 49 of the 2026-12-22 build list, approved by the Owner on 2026-12-23
("Log and mood line"). One row a trading day on how news spreads and how
stocks react to it, so that in July 2027 we know whether any of it says
something about the next week.

**Report only.** Nothing reads it into a pick, a grade, a gate, an engine, the
Track Record or an AI call (`scripts/news-log-smoke.mjs` checks that no other
file reads it). No AI, $0. It needs no Track Record divider.

Why a log and not a signal: on the headlines of 2010 to June 2020, the number
of sectors with unusually heavy bad news went with bigger moves in the S&P 500
over the next week (t 2.6 with an AI tone model, beyond VIX and recent swings),
and average news tone, breadth and concentration said nothing. That is enough
to watch and not enough to act on. How many outlets carry a story, and how
fast, could not be tested at all: no free history has it.

## What is saved

After the 19:00 ET job on a trading day (`scripts/news-log.mjs`, a step of the
transcripts job in `daily.yml`), for the session that just closed. Its stories
are those out after the close before it, up to its own close.

| Part | What | From |
| --- | --- | --- |
| Sector reach | stories, bad and good ones per sector group (seven groups, no funds) | the saved Alpaca stories, worded good or bad by the site's own rules (`headlineDirection`) |
| Reactions | per group, how many stocks had net good or net bad news, and their same-day move less the group's average, added up | the same stories and the day's closes |
| Outlets | per stock: outlets that wrote about it, headlines, outlets on its widest story, minutes from that story's first copy to its third outlet, and whether the answer was full (100 rows) | one free Google News search a stock |
| VIX | the close | FRED, else Cboe |

- **Unusually heavy**: a group's bad stories over five sessions are at least
  one standard deviation above its own past 250 sessions (at least 120).
- The first run also reads the saved stories back to 2026-04-29, so each group
  has a past from day one. Only sessions from the first run's own day on are
  judged (`start` in the record, set once). An older day is never judged, also
  when the first run could not read it and a later one can.
- The newest five sessions' stories are read again each night (late stories,
  late closes). Outlets are read once, on the night.
- The 09:00 ET run makes up a session the evening run missed. A session
  with a story day missing or unreadable is left out, not counted as quiet.
- One story is one story when most words of the shorter title are in the
  longer one and the copies are within six hours (`sameStory`). Rewritten
  headlines count as different stories, so "outlets on its widest story" is a
  floor. A bank quoted on another company is not news about the bank.

## The pass mark

Written down on 2026-12-23, before the first live row. It does not move
(`LOG_RULES`, `SWING_BASE` in `lib/news-log.mjs`).

1. **Reach.** When more groups have unusually heavy bad news, does SPY swing
   more over the next five sessions than VIX and its own recent swings already
   said? Outcome: the log of SPY's actual swing rate less the expected one. The
   expected one is a formula fixed in advance on 1990 to December 2026.
2. **Outlets.** When more outlets write about a stock, does it move more on its
   own (less its group's average) over the next five sessions, compared with
   the other stocks that day? One rank correlation a day, with the ranks of its
   recent own moves (63, 21 and 5 sessions and today) taken out. At least 30
   stocks a day.

Each question follows the site's one pass rule (`lib/pass-rule.mjs`):

- judged **once**, on its first **126** live trading days, the night the last
  one's five sessions are in (about July 7, 2027);
- a **t of 3** or more, with **both halves** above zero, is a pass; 2.5 is
  "watch"; anything else, or a result the wrong way round, is a fail;
- the t allows for overlapping weeks (Newey-West, 7 and 5 lags);
- at most four tries, each on new days only, and a verdict is never worked out
  again;
- a pass changes nothing by itself. It goes to the Owner as a question.

**Reactions get no verdict.** They are read over 63 sessions, so 126 days hold
only two separate readings. Testing them needs a plan of its own first.

No interim figure is ever printed, only how many days are in, so nobody can
stop or change the test on how it is going.

### What July can and cannot show

Run with these exact rules on the old headlines:

| | 2010 to June 2020 | A 126-day stretch of it reaches t 3 |
| --- | --- | --- |
| Reach (42 of our stocks that had headlines) | each extra group went with 6% bigger swings, t 3.2, the same in both halves | 2 to 3 times in 100; the direction is right 84 times in 100 |
| Outlets (headline counts stand in for outlets, three random lists of 70 S&P 500 stocks) | correlation about +0.02, t 5 to 9 | 10 to 28 times in 100 |

So a "fail" in July does **not** mean the effect is gone. For reach it is what
to expect even if the old link still holds: the useful part is whether the
direction agrees. The outlets question has the better chance, because it
compares about 70 stocks every day. A wrong pass happens 1 or 2 times in 100 for
each question.

The history also flatters both: the 42 stocks are today's list, and reach was
picked out of about a dozen news measures.

## Files and switches

- State: `_stonks/news-log/v1/log.json`, a raw private record (never synced,
  never served by `/data`, never read by the MCP), written only by the script,
  about 2 KB a day. The weekly Mac copy keeps it. A record that is there but
  will not read stops the step; nothing is overwritten.
- Owner Settings → AI & cost → **Daily news log** (`NEWS_LOG`, on). Off = no
  new rows.
- The Actions log prints counts only: never a ticker, a group or an interim
  figure.
- A hand run: `node --import ./scripts/owner-settings-env.mjs
  scripts/news-log.mjs --dry-run` (needs the store keys and a hydrated
  `data/`).

Test: `node scripts/news-log-smoke.mjs` (run by `news-pipeline-smoke`).
