# Mingstreet production sites

| | Stocks | Sports |
|---|---|---|
| Website | [mingstreet.app](https://mingstreet.app) | [mingstreet-sports.vercel.app](https://mingstreet-sports.vercel.app) |
| Vercel project and root | `stonks`, repository root | `mingstreet-sports`, `sports/` |
| Private Vercel Blob | `mingstreet-stocks-private` | `mingstreet-sports-private` |
| Live R2 bucket | `stonks-data` | `mingstreet-sports-data` |
| Connector | [Stocks MCP](https://mingstreet.app/mcp) | [Sports MCP](https://mingstreet-sports.vercel.app/mcp) |

Both projects use the main branch of this repository. Sports uses the Other preset,
includes files outside its root, installs from the root lockfile and publishes only
`sports/public/`. Its build filter skips stock-only data commits. The Stocks
project stages its own public files and excludes `sports/`. Both applications
reject the other site's API actions. The retired `/mcp/sports` address no longer
serves a connector. Reauthorize on the new origin. Move bookmarks by retaining
the query string on the Sports host. Unsaved drafts stay in the old browser origin.

The builds split translation files using `i18n/site-keys.json`. Add Sports
labels to `sportsOnly` and common controls to `shared`. All other translated
keys ship on Stocks alone. Run `npm run test:sites` after translation changes.

## Storage and jobs

Each production project has a different R2 read/write identity limited to that
site's bucket. Each uses the four environment names `R2_ACCOUNT_ID`,
`R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. The Sports data,
props and NBA research jobs take their credentials only from the four
`SPORTS_R2_*` Actions secrets. Scanners require the migration receipt in
`_stonks/sports-ready.json`. Use a Sports-scoped environment for local Sports
tools. Never connect a preview to production stores. Keep brokerage credentials
out of Sports and the PropLine key out of future Stocks deployments.

Each store has an independent `owner-settings.json` and lease. Sports stores
the league histories, models, journal, payouts and snapshots under
`_stonks/sports/v1/`. The Sports data schedule verifies a separate daily
recovery bundle of journal, settings, observations, payouts and season records.
Sports notes use their own daily ledger and `SPORTS_AI_MAX_USD` limit (default
$0.25 per Eastern day). Stocks jobs use their own budget. The GitHub and
Vercel accounts and their plan limits remain shared.

Production builds check the bucket and write a filtered settings snapshot into
each project's own private Blob store, then read it back. The seven weekday
slots hold the last deployment for each weekday. Tokens are
`STOCKS_BLOB_READ_WRITE_TOKEN` on Stocks and `BLOB_READ_WRITE_TOKEN` on Sports.
These copies are for recovery. R2 handles conditional updates and bulk data.
The original pre-split records remain a cold fallback. Do not copy them over
the live journal. Migrations must reconcile newer writes and verify all bytes
before switching writers. Never re-run the one-time copy against an active store.

## On-demand Sports refresh

Set the sensitive variable `SPORTS_DISPATCH_TOKEN` on Production for the Sports
project only. Use a fine-grained GitHub token for this repository with
Actions read/write and the required metadata read permission. Rotate by
replacing the variable, redeploying Sports, verifying one refresh, then
revoking the old token. The token can dispatch other workflows in this repo.
The server always chooses `sports-refresh.yml` on main.

The signed page or Owner connector writes a private ticket under
`_stonks/sports-refresh/v1/`. Only a random ID reaches Actions. The worker
uses the existing Sports bucket credentials, migration receipt, site settings
and PropLine key. Duplicate in-progress requests join the same job. Results
require the original owner and operation. They expire after 90 seconds at
most, sooner at the original expiration or four minutes after the request.
Hourly cleanup removes records over an hour old. The shared checker uses
both sets of bucket credentials to read CPU counters, prune old records
and write the budget tier. It runs only trusted default-branch code.

The page follows a 202 response automatically. A connector returning
`refresh_pending` accepts the same arguments plus the returned `refresh_id`.
If a queue or credential fails, check the Actions run and token expiration.
Do not replay a payout automatically. The old saved boards keep their
original timestamps and the normal scheduled scans continue independently.

## Sign-in

Each production site needs `PRIVATE_DATA_ENABLED=1`, a unique `SESSION_SECRET`
and its own registered Discord redirect. Both use the same Discord application
and existing owner role. Stocks keeps the Discord client secret, guild and
role IDs. Sports uses only the public client ID and its registered redirect
`https://mingstreet-sports.vercel.app/api/auth/discord-callback` alongside
`MCP_PUBLIC_ORIGIN=https://mingstreet-sports.vercel.app`.

Sports uses `DISCORD_VERIFIER_ORIGIN=https://mingstreet.app`. On Stocks set
`DISCORD_DELEGATE_REDIRECT_URI` to that exact Sports callback. Use the same
independent production-only `DISCORD_DELEGATE_KEY` on both servers, never
either session secret. The verification endpoint accepts authenticated POST
requests only. It uses the fixed callback, checks the role with Discord and
returns the verified identity and an encrypted grant for MCP refresh. Only
the verifier can open this grant. Discord access and refresh tokens stay
at the verifier. Sign-in and connector refresh require the verifier. Normal
requests use the local site's session and store. Never share session cookies.

## Checks and recovery

Use Node 22 and `npm ci`, then run `node scripts/prepare-vercel.mjs`,
`npm run build:sports`, `npm run test:sites`, `npm run test:api`,
`npm run test:mcp` and `npm run test:sports`. Verify the two production domains,
the owner sign-in redirect and each `/.well-known/mcp.json`. A guest cannot
read the Sports boards. Stocks must return 404 for `/api/auth/me?sports=status`.
Sports must return 404 for `/api/auth/me?data=grades.json`.
If needed, pause the affected site's writers and restore its last good
split deployment. A combined deployment predates the storage cutover and
would write stale Sports data. Retain both stores and reconcile first.
