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

All MCP tools are Owner only. Account numbers show as their last four digits;
Schwab's account hashes stay in memory for one request. Long digit runs in
descriptions are cut to their last four.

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
HttpOnly, Secure, SameSite=Lax); the callback checks it against the `state`
Schwab returns (timing-safe) and needs the Owner session.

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

## Limits and cost

About 120 requests a minute per app. The daily read uses at most 30 calls; each
MCP call at most 3-4. No AI call. Test: `node scripts/schwab-smoke.mjs`.
