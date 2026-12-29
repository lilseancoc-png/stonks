# What drives each stock

Owner only. Page: Owner · Research → **What drives each stock** (`?tab=stock-drivers`, `&symbol=NVDA` opens one stock). Card and timeline: the top of a stock's Overview.
Code: `lib/stock-drivers.mjs` (pure), `lib/stock-driver-groups.mjs` (peer groups), `writeStockDriverFiles` in `scripts/build.mjs`, `scripts/render/stock-drivers-client.mjs` and `stock-drivers-css.mjs`.
Tests: `node scripts/stock-drivers-smoke.mjs`, `node scripts/stock-drivers-browser.mjs`.

It answers three questions for each covered stock: what holds the price away from its average now, since when, and what did so before. No AI, no download, and **no pick, grade, gate, engine or Track Record reads it**.

## The split

1. **Each day's move.** A stock's log move is split into market (beta × SPY), group (load × the median peer's move less SPY) and its own. Both numbers are fitted on the 252 sessions before that day, so no day helps explain itself. The first 126 sessions of the history share one fit.
2. **Results days.** The own move on the session that reacted to results and on the next one goes to fundamentals. When the report time is unknown, the busier of the two days counts as the reaction. From the day a takeover is signed, reports no longer count here, because the offer sets the price.
3. **The distance.** The price's distance from its plain 200-day average is the average of its distance from each of the 200 closes. The logarithmic mean turns each of those into log moves with nothing left over, so the four parts always add up to the distance the site shows.
4. **Estimates.** Yearly profit estimates are compared with their own average over the same 200 sessions, and then with the typical covered stock. A change that points the same way as the unexplained part moves that much of it to fundamentals: only what results days have not already shown, and never more than is there.

The four parts: **Market**, **Sector** (the peer group), **Fundamentals**, and **Re-priced** (the rest: it can be a narrative, a deal, money flows or the chart).

## The driver

- The biggest part leads when it is at least 40% of all four (sizes, ignoring sign) and 10 points ahead of the next. Otherwise the label is **Mixed**.
- A new leader must hold **10 sessions in a row**. The change is then dated from the first of them, and until then the card says a change is under way.
- **Deal**: a signed takeover in `SIGNED_DEALS` sets the label from its date whatever the split says. The list is kept by hand. Remove a row when the deal closes or breaks.
- **Re-priced is not named further.** The card lists the stock's three biggest own days and up to three open storylines (severity 2 or 3) that point the same way, with how much of the move came after each opened. Naming a **Narrative** from that timing was tried and dropped in the build audit: on real data it named one stock of 16, and picked the wrong story: the biggest day came from other news. A story that opened weeks earlier passes any such test. Naming needs a read of the news on those days.
- **Confidence** (High, Medium, Low, No lead) describes today's split. It is not a tested chance. A re-pricing never reads High, because its reason is not known. It is Low when the part is under half of all four, when a change is under way, or when leaving out one peer would give today another leader (`peersThatDecide`; the card names the peer). On Dec 24, 2026 that last rule covered 10 stocks.

## Peer groups

`DRIVER_GROUPS` gives every covered stock two or more peers that the site already tracks or keeps in the wide list. The group's move is the median, so one peer cannot decide it. Broad sector funds were tried first and called 32 of 69 stocks Re-priced, 11 of them groups (cyber, banks, cards) that were moving together. A stock added to the site without a group falls back to its site sector; give it one in the same change.

A group change moves the labels from that day on. Raise `STOCK_DRIVERS_VERSION` with it, because the record keeps the version of each session.

## Files

- `stock-drivers.json` (Owner only): one entry per stock with the parts, label, start date, timeline and the peers used.
- `stock-drivers-log.json` (Owner only, archived): one row per stock a session, the label as it was known that evening. The first write wins. It keeps 400 sessions and never fills an old gap.
- `research/stock-drivers/estimate-history-seed.json`: weekly estimates from before the site saved its own (DoltHub `post-no-preference/earnings`, CC BY-SA 4.0), joined to the site's own rows where those begin.

Only finished sessions are read. A stock with fewer than 220 is listed as too new. A failure keeps the stored files. A record that is there but can't be read is never written over; the page says it needs a repair. Build logs print counts only, because they are public.

**Switch:** `STOCK_DRIVERS=0` (Owner Settings → Research). The page says it is off, the card disappears, and sessions while it is off are missing from the record for good.

## What the research says

38,241 checks on S&P 500 members of the time, February 2018 to November 2026, bar t 3:

- A clear leader shows in 67% of checks, and in 69% when the moves are shuffled. Having a leader is not a signal.
- A change of driver says nothing about the next direction, size or swings.
- High volatility does not mark a narrative: re-priced stocks' option volatility was slightly lower than that of stocks led by fundamentals.
- The same driver still led a quarter later (against how often it leads any stock): Market 41% (28%), Sector 25% (7%), Fundamentals 25% (12%), Re-priced 33% (19%). The page shows both numbers.

So these are **not** to be built on it: a trade signal from the label, an alert to buy or sell on a change of driver, or volatility as the test for a narrative.

**How it is judged:** the parts add up; labels change about 4 or 5 times a year per stock; and the label agrees with the Owner on at least 7 of 10 stocks the Owner names. `driversLogCheck` counts the changes from the record.

## Known limits

- Estimates near zero or below cannot give a percentage, so a company around break-even shows less under fundamentals.
- News that moves a whole group counts as Sector, even when it began with this company.
- A results day counts as fundamentals even when something else happened that day, except for a company that signed to be bought.
