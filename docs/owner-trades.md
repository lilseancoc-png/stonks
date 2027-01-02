# My trades (Owner discretionary trades)

Added 2026-11-29. Mingstreet is quantamental: the engines trade systematically
on the Webull paper account, and the Owner also places trades by hand in the
Webull app. Those hand trades are recorded here as the Owner's own record and
are kept fully apart from the engines.

Owner rule (2026-11-29): "whatever I do doesn't affect the engines trade or
data collection... If I produced a huge win it should not affect the engines
win or profits or any metric whatsoever."

## How a hand trade is found

Every order the mirror sends has a client order ID of "ms" + an optional
engine tag + hex, 30 characters (`clientOrderId` in `lib/webull-mirror.mjs`).
An order placed in the Webull app gets a 32-character hex ID that never starts
with "ms". At the start of each mirror run, `api/auth/[action].js`
(`webull-mirror`) reads Webull's order history and keeps every non-"ms" order
that the mirror did not send or adopt. Each read covers from an hour before
the last complete read (Webull's history can lag), stretched back to any of
the Owner's orders still working from the last day; the first read starts an
hour before the record began. At most 3 pages and 5 seconds. Webull documents
no page size or sort order for this endpoint, so the window stays short.

**Older orders are followed until they fill or end (2026-12-28,
`followOldOrders`, switch `WEBULL_OWNER_ORDERS`).** The window lets go of a
working order a day after it was placed. Until 2026-12-28 nothing read it again
unless an engine's sale was due, so a take-profit that filled days later stayed
open on My trades with its gain in the engines' account value, an engine's
shares in that stock waited, and a fill of exactly what an engine holds of the
same contract made the site take the engine's contracts for gone. Now every
order the record still has as working is asked about on every run:

- Webull's open-orders list first. An order on it with the fills the record has
  is as it was; a changed size is saved.
- Any other is read by its own ID (`orderDetail`), 3 at most at a time, the one
  that waited longest first. An order the list showed before and no longer
  shows has just ended, and is read at once.
- An order that can't be read stays as it was and is asked again. While it
  works, the mirror never takes an engine's contracts for gone
  (`handWorking`, same switch); an expired contract still settles.
- A run without an older working order makes none of these reads. An option is
  no longer asked about a week after it expired.
- An option bought by hand and never sold leaves the record with a count that
  no sale takes down. Once it has expired and Webull no longer shows it, the
  holdings check leaves it out (`positions()` in `lib/webull-mirror.mjs`), so it
  can't pause the engines' buys. My trades still shows the trade. One exercised
  into shares still shows up as a changed stock holding, as before.

- Orders in the ledger (any attempt, `brokerPosition.orderId`) and orders in
  the holdings baseline (`positionBaseline.externalOrders`, approved group
  bindings) are the mirror's, never the Owner's. A manual entry the mirror
  adopted for an engine trade stays the engine's.
- An order whose legs match a Top Pick opened in the last 3 days is labeled
  `top-picks-match` ("Top Picks, placed by agent"): an Owner's agent that
  places Top Picks through `get_trade_instructions` also gets non-"ms" IDs.
  Those stay out of the Owner's stats.
- An order the page can't describe (no ID, a leg ratio, an adjusted contract)
  is kept as `unparsed` and left out of the numbers.

The order-history endpoint is not one of the mirror's rate-limited endpoints
(`lib/webull-quota.mjs`), and neither is the open-orders list, so the scan
spends none of the engines' Webull call budget on them. `orderDetail` is one of
the engines' endpoints. The reads by ID are counted in the same log
(`handOrderReads`): before the mirror's work they use only what is left once
every order of the mirror's can be read and its reserve is kept (an order that
just left the list gets its one read regardless), and after it what the run did
not use. They share the scan's 5 seconds, then 3 seconds after the run. Before
an engine's sale the site also reads the Owner's open orders (below), with at
most three `orderDetail` calls.

## Where the data lives

`_stonks/owner-trades/v1/record.json` (raw store key, `lib/owner-trades.mjs`
`OWNER_TRADES_KEY`). Never published, never synced, never in the engine
ledger (`webull-paper-ledger.json`) or any engine record. A record that can't
be read is left untouched and the mirror runs as if the feature were off.

## What the mirror does with it

The scan builds the Owner's "sleeve" (what the Owner holds from fills since
the holdings baseline was captured, plus working orders) and passes it to the
mirror only to explain holdings:

- Reconciliation (`lib/webull-reconciliation.mjs`) subtracts the Owner's
  shares and contracts before comparing Webull's holdings with the ledger, so
  a hand trade no longer reads as "stock holdings changed" and pauses every
  engine order.
- An Owner spread group is bound from its own orders, so it no longer fails
  the positions read.
- If an Owner order sells shares the mirror holds, or trades against a
  contract the mirror holds, the alert goes to `ownerAlerts` and only that
  symbol's trades wait. It never sets the reconciliation status to
  "attention", so every other engine trade carries on.
- An engine never opens a trade with a leg the Owner holds or has a working
  order on ("shares a contract with a position the Owner holds by hand"). Only
  that trade's Webull copy is skipped. Until 2027-01-02 an engine that picked a
  contract held by hand also paused every other engine's buys for the day.
- When the Owner and an engine bought the same contract at the same time, Webull
  may show both as one row. It is read only when everything on the contract is a
  plain long and the row is exactly the two sizes added up
  (`sharedContractBindings`, 2027-01-02); anything else still pauses for review.
  Shares of the same stock may sit beside an engine's shares; each side is
  counted on its own.
- The engines sell or close only their own quantity.

- A spread held before the holdings baseline (an approved outside group) that
  the Owner closes or resizes by hand no longer pauses the account, as long
  as the change matches the Owner's own fills on every leg exactly.
- **A hand sale of an engine's own contract (2026-12-11,
  `adoptOwnerHandCloses` in `lib/webull-mirror.mjs`).** When the Owner sells,
  by hand, exactly the contracts one engine trade holds, the mirror records
  that sale as the trade's exit (source `owner-hand`, close reason
  `owner-hand-close`) instead of holding the trade for review. Exact means:
  a fully filled one-leg sell placed in the app after the holdings baseline
  and after the trade filled (`sells` in `ownerSleeve`), the Owner's net on
  the contract equal to minus that count, nothing held there at the baseline,
  Webull now flat on it, no Owner order still working on it, and one open
  long single-leg engine trade holding exactly that count with every order
  confirmed. Anything else (part of the trade sold, more sold than it held, a
  Top Picks trade, two trades on the contract) keeps the old alert on My
  trades. The next scan drops the order from the Owner's record (adoption
  wins), and the engine record closes the trade at the sale price as not
  counted ([`engines.md`](engines.md) "Webull settles the record"). No order
  is sent. Site switch `WEBULL_HAND_CLOSE` (Owner Settings → Live site, on;
  needs `OWNER_TRADES` on). This is the only way an Owner trade reaches an
  engine trade, and only to end one the Owner already ended; it never counts
  in any engine metric.
- **The same for a stuck trade (2026-12-24, `adoptStuckHandSales`).** When the
  engine's own sale is due and cannot go through, one filled hand sale of
  exactly what it still holds closes it, contracts or shares, also while the
  Owner holds the same thing themselves. Switch `WEBULL_OWNER_ORDERS`.
- **The Owner's open sell orders are read before an engine's sale
  (2026-12-24, `ownerSellReader`).** If one holds what the engine is about to
  sell, the sale waits and the reason is on the Engines page and on My trades.
  It never holds an engine's buys, and a sale that waited has no paper result.
  If an Owner order sold the engine's part too, the trade says it has to be
  fixed by hand, whichever read found the fill first (2026-12-28).
  The Owner's orders are never changed or cancelled. Site switch
  `WEBULL_OWNER_ORDERS`; the rules are in
  [`webull-paper-controls.md`](webull-paper-controls.md).

The sleeve never creates, changes or cancels an order. If this run's read
fails, the last saved record still explains what the Owner was known to hold;
if there is no readable record the mirror runs exactly as before this feature
(`summary.ownerScan` says "failed", "partial", "record unreadable" or "read";
the summary reaches a public workflow log, so it never says what the Owner
holds).

## The engines' account value leaves out the Owner's P/L

Since 2026-12-07 (Owner: "make sure whatever I do doesn't affect the
engines"). The engines (`lib/engines/nav-sizing.mjs`) and Top Picks at Webull
(`navMirrorSizing`) size each trade as a % of the account value, and Webull's
net liquidation value moves with the Owner's own gains and losses. So every
balance read the mirror saves also keeps, in the ledger's `account`:

- `ownerPnlUsd`: the Owner's P/L from the record (`ownerPnlParts`: every
  closed hand trade's P/L, plus the cash each open one has moved, fees in)
  with each open trade priced at Webull's own last price from the same run's
  positions read (`positionMarks` in `lib/webull-reconciliation.mjs`,
  `ownerPnlAtMarks`). A hand trade with no Webull price on every leg counts at
  its cost (P/L 0, `ownerUnpriced`); a run with no positions read keeps the
  last run's P/L (`ownerPnlFrom: "last"`).
- `engineNav` = `nav` - `ownerPnlUsd`. `navForMirror` and the bake's
  per-engine sizing read it (the bake falls back to `nav` when it is
  missing). A value under the sizing floor or over twice the account is not
  used (warning "engine account value out of range").

Every non-mirror order counts, a Top Pick the Owner's own agent placed too.
Hand trades from before the record started (the October TSLA put trades,
a few hundred dollars) stay in the account value. No Webull call and no AI
call is added. Switch: `NAV_WITHOUT_OWNER` (Owner Settings → Live site →
"Engines size without my trades' P/L", or `0` in Vercel); off puts
`engineNav` back to the whole account at the next mirror run. It needs
`OWNER_TRADES` on.

## The page

Owner · Trades → My trades (`scripts/render/owner-trades-client.mjs`,
`GET /api/auth/owner-trades`, Owner sign-in only). Open trades, working
orders, closed trades and the Owner's own record: win rate with a 90% range,
total P&L after fees, average win and loss, profit factor, median hold and
average size. A trade is closed when the position goes back to flat; P&L is
cash in minus cash out. Order IDs never leave the server.

### Build 2 (2026-11-30)

- **Trade ids.** Each position gets an id (`p` + 16 hex, a hash of its
  instrument and its opening order's ID, so it holds while the order fills),
  never an order ID itself. Notes and journal links hang on it.
- **What Mingstreet held at entry.** When the mirror run first sees a new
  Owner order it stamps it once with the open Top Picks and engine trades on
  that stock (directions and engine names only, from the run's own record) and
  whether the order went with them, against them, mixed, or nothing was open.
  It never changes after that. Orders seen before build 2 have no stamp.
- **Notes.** Placed by (MiniMe or LilSean), who it was (your hand trade, or a
  Top Pick placed by your agent, which moves it out of your stats), setup,
  conviction 1-5, stop, target, thesis and a note.
  `POST /api/auth/owner-trades` (Owner, same-origin) saves them to
  `_stonks/owner-trades/v1/notes.json` under its own store lease
  (`owner-trades-notes`). The mirror never reads or writes notes, and the
  page never writes the trades record or the ledger.
- **Journal.** "Write the thesis in your journal" opens the journal writer
  with the thesis, a call on the stock (up or down, by the option's expiry)
  and a page reference to `/?tab=my-trades&trade=<id>`, which links the entry
  to the trade once saved. Otherwise calls on the same stock and direction
  written from 3 days before the entry to a day after are offered as "Link
  this". The journal itself is unchanged (`get_journal` does not show links).
- **Live marks.** Open trades are marked in the browser from `/api/quotes`
  (stocks) and `/api/contract` (each option leg's mid, at most 40 legs).
  Open P&L = units x live unit value + cash so far, after fees.
- **You and the engines.** The engines' and Top Picks' own trades closed at
  Webull since the record started, from their real fills and fees (the ledger,
  read only), in the same stats as yours. "Same stock, same days" lists the
  engine trades on the stock while you held it.
- **Your record split.** Shares or options, bet up or down, with / against /
  mixed / nothing open at entry, hold length, with or without a thesis.
- **Your book.** `GET /api/auth/owner-trades?book=1` (opened on request)
  measures your open trades alone with the Book risk math
  (`lib/mcp/book-tools.mjs` `ownerBlock`): net and S&P 500 delta $, gross,
  decay a day and a week, vega, a 1-in-20 bad day, by stock with the engines'
  delta $ on the same stock and an "against the engines" flag. The MCP
  `get_book_exposure` returns the same as a separate `owner` block; its
  `book`, `by_engine` and `by_stock` are identical with or without it (tested).
  Prices are the build's saved spots, so a stock outside the site's list is
  left out ("no price").

None of this is read by `lib/engines/`, Top Picks, the track record, the
scorecards, backtests or Book risk's engine totals. `scripts/owner-trades-smoke.mjs` checks
which files may import `lib/owner-trades.mjs` or touch the raw key.

**An option held to its expiry (2027-01-02, `noteOwnerExpiries`).** Webull drops
an expired contract without an order, so the trade stayed open on My trades,
its loss was missing, and the engines' account value carried it. From the
expiry day on the record keeps the last price Webull showed for each leg
(`expired`). Once that day is over and the contract is gone, the trade closes
at that price with an "expired" chip. An exercised option closes the same way.
With no price seen from the expiry day on (no mirror run reached it, or it
expired before 2027-01-02) the contract closes at what it was worth at the
stock's own closing price that day (`expiryCloses`): the close comes from the
build's saved daily prices (`<SYM>.json`), only once that file holds a later
session or a quote from after the close, and only for two weeks after the
expiry, because saved prices are adjusted for later splits and a strike is not.
The chip then says so. Without either price nothing is guessed: the trade stays
open, marked expired.

## Kill switch

`OWNER_TRADES` (Owner Settings → Live site → "My trades (hand-placed)", or
`0` in Vercel). Off = no order-history read and no sleeve, so a hand trade in
a mirrored stock pauses the engines as it did before.

## Limits

- Cash is shared. Owner buys use the same Webull paper cash the engines' cash
  check sees (and its 15% cash floor). Software can't split one account's
  cash. The account value the engines size from does leave the Owner's P/L
  out (above).
- An Owner order older than a day that Webull's open-orders list does not show
  is read after the run when the engines need the calls before it, so its fill
  can reach My trades one run later. With `WEBULL_OWNER_ORDERS` off it is not
  followed at all.
- Webull's history can lag its holdings by a few minutes: a hand trade filled
  just before a run can pause engine orders for that one run, as it did
  before this feature. The next run explains it.
- An Owner spread with exactly the same legs as an engine spread can still
  fail closed (positions pause, as before).
- Hand trades from before the first scan are not included.

Later: a Discretionary curve over time, a 5- and 20-day "what if you had
held" exit check, and journal links shown in `get_journal`.

Cost: $0 AI. One extra Webull order-history read per mirror run, and while an
older hand order is working one open-orders read. Build 2
adds no AI call and no Webull call: marks use the site's own quote endpoints
from the Owner's browser, and the book reads published build files.
Test: `node scripts/owner-trades-smoke.mjs`.
