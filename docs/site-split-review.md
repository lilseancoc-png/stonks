# Mingstreet site split review

**Decision on December 28, 2026** — Ready for a private preview. Hold production until the two hosted sites pass the checks in [the deployment guide](sports-deployment.md).

The review uses GitHub revision `2805821538ed12a7c4e30aad74fa5866034f90f7`.
The reviewed patch includes the entire split and all corrections. Apply it to that base once.
The original draft is preserved separately. No remote project, branch, domain, data or sign-in settings changed.

## Findings corrected

| Area | What the review found | What now happens |
|---|---|---|
| Settings access | The Stocks data reader could serve the combined settings file to a Stocks owner. | Both data URLs refuse the raw settings and last-build reports. The settings API and connector show the current site's values, history and editor. |
| Settings writes | An older deployment could discard an unfamiliar setting. Activity on one site could displace the other site's undo history. | The existing storage lease protects updates. Writes preserve unrelated values and the history retains up to 50 changes per product. The test makes 55 Sports changes and then undoes a Stocks edit. |
| Monitoring | Sports failures and an unrelated Vercel status could affect the Stocks alert. | The Stocks dashboard filters Sports jobs, retired endpoint checks, alarms and request labels. It selects the `stonks` deployment. Repository diagnostics and aggregate quota accounting remain shared. |
| Old links | Stocks could retain a private Pick Builder entry in a shareable URL. A saved Sports workspace could appear empty. | Stocks drops the stale entry and player parameters and removes the empty default workspace. Custom Stocks windows survive. |
| Owner access | Retrying a failed Discord login could lose the original link. A denied request could leave cached boards mounted. | Sports restores the intended link, accepts mixed-case tabs and clears the boards on confirmed session loss. |
| Controls | The initial Sports split lost the history and reset controls. | The Sports settings dialog supports undo, individual resets, reset all and recent history. |
| Connectors | Shared descriptions could mention brokerage or investment activity on Sports. | Sports presents its own consent, research language and payout-log disclosure. Each server advertises and dispatches only its own tools. |

## Coverage

Three independent reviews covered Stocks, Sports and the shared backend. A separate build and integration pass checked the resulting changes together.

| Surface | Local verification |
|---|---|
| Stocks | All 76 destinations across 11 sections. Guests and partial sessions saw 46 public destinations. All 30 owner-only destinations were absent for guests. Tested navigation, search, split view, historical links, saved workspaces, Back and Forward. |
| Sports | NBA, NFL, MLB, soccer and Pick Builder. Exercised 32 league subviews with fixture data, player links, a two-leg entry, owner denial, sign-in retries and expiration. |
| Settings and languages | Checked the 28 Sports switches and exercised history, undo and resets in English, Traditional Chinese, Simplified Chinese, Japanese and Korean. Some labels and confirmation text still fall back to English. |
| APIs and connectors | Mocked Discord role decisions and OAuth flows, logout, session separation, API routing, data restrictions, cross-site writes and tool visibility. The owner fixture exposed 49 Stocks tools and 29 Sports tools. |
| Delivery | Both builds ran locally. Checked the 11 Stocks functions and bundled the Sports handler locally. Confirmed the Stocks catalog and ran 338 accessibility assertions. |

**314 automated test scripts passed** in the clean review copy. The run used cached dependencies and synchronous child-process output to avoid truncated test JSON on macOS. The package cache lacked a locked dependency for a clean offline install. Vercel must still install from the lockfile.

Four additional scripts could not complete here. Two require a local listening server, one requires GNU `date`, and one requires a paid Claude API key. The original snapshot had the same limitations. No paid request was made.

The browser checks used a simulated DOM with fixtures, including missing-data responses on Stocks. They test navigation and behavior. They do not verify pixel layout, live market or sports feeds, every calculation, real Discord redirects, or the Vercel routing layer.

## Before production

1. Verify that the team can claim `mingstreet-sports.vercel.app`. Configure the separate Sports project, test storage, unique session secret and registered preview callback.
2. Preview both projects from the same revision. Check desktop and phone layouts in a real browser, hosted login and logout, deep links, the private journal, isolated settings and connector discovery.
3. Confirm the current GitHub market build has not changed the generated assets. Regenerate them on the release branch if it has.
4. Once release is approved, verify Sports first. Then remove Sports from the live Stocks deployment. Keep the previous Stocks deployment available for rollback.

This split separates the websites and their request handlers. The repository, R2 bucket, scheduled jobs, backups and AI spending limit remain shared. Independent storage and billing would be a separate migration.
