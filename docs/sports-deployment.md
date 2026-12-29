# Deploying Mingstreet Sports separately

The [Sports preview](https://mingstreet-sports.vercel.app) and
[Stocks preview](https://stonks-git-mingstreet-sports-preview-lilseancoc-pngs-projects.vercel.app)
track `mingstreet-sports-preview`. The live Stocks site still serves the original
combined product. Both previews have private data disabled. Vercel may ask
reviewers to sign in. The Sports access screen keeps the boards private while
the preview lacks a Discord connection. Stock data panels can report missing data.

In the Sports project the domain is assigned to the Preview environment for
this branch. The Ignored Build Step skips other branches with
`test "$VERCEL_GIT_COMMIT_REF" != "mingstreet-sports-preview"`. Keep this filter
in place during review. Before an approved launch, choose the production
branch, update the filter, move the Sports address to Production and rebuild
with the production environment. Keep the existing Stocks project unchanged
until the new Sports deployment has passed its checks.

| | Stocks | Sports |
|---|---|---|
| Project | Existing `stonks` | New `mingstreet-sports` |
| Root directory | Repository root | `sports` |
| Website | `mingstreet.app` | Separate Vercel domain |
| Public files | Root `public/` staged by `scripts/prepare-vercel.mjs` | `sports/public/` built by `sports/build.mjs` |
| Sign-in | Existing Discord callback, Stocks session | Separate callback and Sports session, same owner role |
| Connector | `https://mingstreet.app/mcp` | `<sports-origin>/mcp` |

## What stays shared

Both projects use this repository, its scheduled jobs and the existing private R2
bucket. Sports records stay under `_stonks/sports/v1/`, including paper entries.
There is no data copy, reseed or deletion. The settings document is shared. Each
site reads, changes, resets and undoes only its own settings through its API.
The existing backup and maintenance jobs continue to cover both products.
Sports analysis also shares the existing AI spending limit. The Stocks monitor
uses the `stonks` Vercel project name and ignores Sports workflow failures.

These are separate web deployments with shared backend storage. A server credential
for the bucket may still have access to both datasets. Fully separate storage
credentials would require a separate bucket and changes to the writers and backups.

## Review offline

From the repository root, use Node 22 and the locked dependencies. With a patch,
first run `git apply --check /path/to/mingstreet-split.patch` on a clean checkout
of the matching revision. Apply it on a review branch. Automated market commits
can change generated files. If those files have drifted, apply the source changes
and regenerate against the current Stocks manifest.

```sh
npm ci
node scripts/site-catalog.mjs
node scripts/regen-owner-restrictions.mjs
node scripts/prepare-vercel.mjs
npm run build:sports
npm run test:sites
npm run test:site-catalog
npm run test:api
npm run test:sports
npm run test:mcp
```

These commands require no market refresh or production credentials. The Sports
build emits only the site shell, client, styles, icon and language files.
`test:sites` uses mock Discord replies and in-memory storage. It checks both
HTTP entry points, cross-site cookie rejection, settings, consent and tool lists.
For visual checks with Playwright and Chromium installed, run
`npm run test:sports-browser` and `npm run test:sports-props-browser`.

## Preview configuration

1. The two Vercel projects use the same Git repository. Keep the existing
   Stocks root, domains and settings intact. Choose `sports` as the new root.
   Enable **Include source files outside of the Root Directory in the Build Step**
   so the [monorepo build](https://vercel.com/docs/monorepos/monorepo-faq) can
   read the shared libraries, templates, translations and lockfile.
2. Use the checked-in `sports/vercel.json` with the Other framework preset.
   It installs with `cd .. && npm ci`, runs `node build.mjs` in `sports/` and
   publishes `public` relative to that root. It serves one API function.
   Keep `sports/package.json` in the build so Vercel treats it as an ES module.
   Dependencies remain in the repository root and use the shared lockfile.
   Use a review branch containing the split before updating the main branch.
3. Confirm the Sports hostname belongs to this project. Use its actual HTTPS
   origin in place of `<sports-origin>` throughout. Register
   `<sports-origin>/api/auth/discord-callback` in Discord. Keep the existing
   Stocks callback. Use a stable preview hostname and register that separately
   for testing.
4. Configure the Sports environment below. Use a separate test bucket and a
   separate signing secret for previews. Board loads can record snapshots,
   and checking payouts can write to the payout log. Keep previews isolated
   from production data.

| Sports environment | Value |
|---|---|
| `PRIVATE_DATA_ENABLED` | `1`. Missing or off closes Sports. |
| `SESSION_SECRET` | A new random secret unique to this site and environment. |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_GUILD_ID` | The owner Discord app and guild. |
| `DISCORD_TOPPICKS_ROLE_ID` or `DISCORD_TOPPICKS_ROLE_IDS` | Existing owner role ID or comma-separated IDs. |
| `DISCORD_REDIRECT_URI` | Leave unset to use the request host, or set the exact registered Sports callback. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Dedicated credentials for the target bucket. Set `R2_ENDPOINT` only for a custom endpoint. |
| `MCP_PUBLIC_ORIGIN` | The Sports HTTPS origin, without a path. Use the preview's own origin for a preview. |
| `MCP_OWNER_KEY` | Optional for clients without OAuth. Leave unset or use a unique Sports key. Keep `MCP_PUBLIC_ACCESS` off. |
| `PROPLINE_API_KEY` | Optional for live Sports prices. The existing scanner secrets stay in GitHub Actions. |
| `SPORTS_ENABLED` | Defaults on. Set to `0` to pause the boards and Sports tools. |

Keep brokerage, trading and stock data provider credentials out of Sports.

## Verification and release order

1. Preview both projects. On Sports, check guest and non-owner access, then
   sign in with the owner role. Open NBA, NFL, MLB, soccer, Pick Builder, a
   player link and a saved journal entry. Test back navigation, phone layout,
   settings and logout. Use fixture data for writes.
2. Check that Sports has no stock quote, chain, data or brokerage endpoints.
   On Stocks, verify the market pages, Owner login and existing connector.
   The Sports navigation must be absent and `/api/auth/me?sports=status`
   must return 404. Inspect `/.well-known/mcp.json` on both domains and
   confirm each connector lists only its own tools.
3. Once approved, configure the Sports production environment with the existing
   private bucket, deploy Sports from the reviewed revision and verify the owner login and journal.
   Then release the Stocks change. Merging to `main` can deploy Stocks immediately.
4. Replace the old Stocks connector path `/mcp/sports` with `<sports-origin>/mcp`
   and sign in again. For saved Sports links, retain the query string and change
   the origin. There is no automatic redirect to an unverified domain. Finish
   unsaved Pick Builder drafts before switching. Local preferences and drafts
   stay with the old browser origin.

To roll back, restore the previous Stocks deployment and pause the Sports
deployment. Revert the split on the deployment branch before the next market
build can redeploy it. Keep the original storage and scheduled jobs intact.
