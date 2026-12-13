# Schwab API (Owner only)

Added 2026-12-13. `lib/schwab.mjs` is one client for the Charles Schwab Trader
API (Individual), app status "Ready For Use", products "Accounts and Trading
Production" and "Market Data Production". The app's order limit is 0, and the
client can't place an order anyway: it sends only `GET` requests, to an allow
list of paths.

## What it reads

| Data | Where it shows | How often |
| --- | --- | --- |
| Real-time quotes, movers ($SPX, $COMPX, $DJI), market hours | `data/schwab.json` (Owner only), MCP `get_schwab_market`, data health row | Each daily bake (`Read Schwab market data` step in `daily.yml`) |
| Option chains with greeks | MCP `evaluate_position` (first, then tastytrade, then Yahoo), `schwab_option_chain` | Live, when asked |
| Quotes, price history, movers, hours, fundamentals | MCP `schwab_quotes`, `schwab_price_history`, `schwab_market`, `schwab_fundamentals` | Live, when asked |
| Balances, positions, orders, transactions | MCP `schwab_account`, `schwab_orders`, `schwab_transactions` | Live, when asked; never saved |

All MCP tools are Owner only. The three account tools go further: they open
only for the Owner who signed in to Schwab. The callback stores a hash of that
Owner's Mingstreet (Discord) account id with the sealed sign-in and binds it
into the encryption, so it can't be swapped; another Owner, the shared MCP
owner key, or a sign-in with no signer gets "forbidden". The market tools stay
open to every Owner. `/api/auth/schwab-status` answers `accountReadsForYou`
from the same check. A live sign-in can be replaced or removed only by the
Owner who made it (409 / 403 for another Owner); one that ran out, can't be
opened or has no signer, by any Owner. The MCP consent page says the app can
read the signer's Schwab account data. Anyone who holds the Schwab app secret
and the private store's keys (the Vercel and R2 settings) could still open the
sealed sign-in outside the code.
Account numbers show as their last four digits;
Schwab's account hashes stay in memory for one request and are scrubbed from
every error. Long digit runs in descriptions are cut to their last four.

The eight `schwab_*` tools count against the live-tool budget (20 calls a
minute per session), and every result is capped at 48 KB (a `TRIMMED` warning
says when rows were cut). Symbols are canonical: `BRK.B`, `BRK/B` and `brk-b`
all read `BRK-B` (also in `get_schwab_market`). Dates must be real calendar days (`YYYY-MM-DD`). The MCP
reads the sign-in through a reader that can open only the token file and
write nothing. The option chain returns calls and puts as separate lists for
up to 4 expiries by default (`expiries`, at most 8); whole later expiries are
left out, with a warning, if the answer would pass the size cap. When one
expiry alone is too long, it keeps the strikes nearest the stock price on each
side and says so (`TRIMMED_STRIKES`).

The daily read checks each quote: a quote time more than a minute ahead or no
price drops the row; no quote time, or one older than 4 days, keeps it marked
stale; a bid above the ask is flagged `crossed`. A quote carried from an
earlier read is marked `carried` and replaces an older or undated one Schwab
returned; `get_schwab_market` names carried rows (`STALE_ROWS`) apart from old
ones Schwab sent (`OLD_QUOTES`). A mover list Schwab did not answer, or that
was not read because the sign-in stopped partway, is listed under `failed` and
reported, not shown as empty. Saving,
rotating or forgetting the sign-in while another of those is running answers
"busy, try again" (409) instead of reporting success.

Units: option chain prices are dollars per share (multiply by the contract
multiplier, usually 100; `nonStandard` contracts are flagged and never
matched to a held position), greeks per share, IV as a decimal (0.25 = 25%). Quote `changePct` / `change_pct` is percent (Schwab's `netPercentChange` on a quote).
Fundamentals keep Schwab's units (percent fields are percent). Mover
`changePct` is derived from the price change when both prices are present;
otherwise Schwab's `netPercentChange` is read as a fraction. Confirm this on
the first signed-in read.

## Sign-in

Schwab uses OAuth: a 30-minute access token and a 7-day refresh token (a hard
limit; Schwab can't extend it). The Owner signs in once a week:

1. Signed in to Mingstreet as the Owner, open `https://mingstreet.app/api/auth/schwab-login`.
2. Sign in at Schwab and approve the app. Schwab sends you back to
   `https://mingstreet.app/api/auth/schwab-callback`, which must match the
   callback set on the Schwab app exactly.
3. The callback trades the code for tokens and saves them in the private store
   at `_stonks/schwab/v1/token.json`, sealed with AES-256-GCM under a key
   derived (HKDF-SHA256) from the app secret. Nothing is written to a log.

`/api/auth/schwab-status` (Owner) shows whether the app key is set and when the
sign-in runs out; a same-origin `POST {"op":"forget"}` deletes the stored
token. The daily read warns two days before the sign-in runs out; after it
runs out every Schwab reader falls back to its old source.

The login sets a 10-minute `ms_schwab_state` cookie (path `/api/auth`,
HttpOnly, Secure, SameSite=Lax); the callback refuses any request without both
the cookie and Schwab's `state` (32 hex characters each), compares them
timing-safe, and needs the Owner session.

A token rotation writes only if the stored sign-in has not changed since it was
read, so a "forget" (or a newer sign-in) is never undone by a run already in
flight. The sealed token lives under `_stonks/schwab/`, which the data archive
and the archive export skip.

## Settings

| Name | Where | Meaning |
| --- | --- | --- |
| `SCHWAB_APP_KEY`, `SCHWAB_APP_SECRET` | Actions secrets (done) and Vercel env (LilSean) | The app's key and secret. Or one `SCHWAB_API_KEY` holding both as `name=value` lines or JSON. |
| `SCHWAB_CALLBACK_URL` | Vercel env, optional | Only if the callback ever moves off mingstreet.app. |
| `SCHWAB` | Owner Settings, build | The daily read. |
| `MCP_SCHWAB_QUOTES` | Owner Settings, site | Schwab first in `evaluate_position`. |
| `MCP_SCHWAB_LIVE` | Owner Settings, site | The five live market tools. |
| `MCP_SCHWAB_ACCOUNT` | Owner Settings, site | The three read-only account tools. |

Without the Vercel variables, sign-in can't run and nothing changes for any
page or tool. Schwab's own MCP server (schwab.com, for ChatGPT and Claude) is a
separate product; this integration is Mingstreet's own.

## Data health

The Schwab row reads **ok** with a note while it waits for the Owner's first
sign-in (readers use tastytrade and Yahoo), and ok with the expiry date when
the sign-in is close to running out. A sign-in that ran out, was made under
another app key, or can't be opened reads **partial**, which opens the data
health issue after three build days. On Actions, `schwab.json` counts as this
build's only if its `runId` matches the run; movers carried from an earlier
read are marked stale and dropped after the carry window.

## Limits and cost

About 120 requests a minute per app. The daily read uses at most 30 calls; each
MCP call at most 3-4. No AI call. Test: `node scripts/schwab-smoke.mjs`.
