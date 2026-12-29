# Mingstreet site split review

This is the December 28 preview review, before the production storage split.
See [current deployments and recovery](sports-deployment.md) for the production configuration.

The review uses GitHub revision `2805821538ed12a7c4e30aad74fa5866034f90f7`.
The public review branch is `mingstreet-sports-preview`. There is no change to
`main`, the live Stocks project, private data, scheduled jobs or provider credentials.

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
| Sports runtime | The first Vercel build loaded a CommonJS function as an ES module. | The Sports root declares the module type. The hosted session API responds and the unconfigured login link stays hidden. |
| Phone layout | The parlay table stretched beyond a 390 px screen. | The label and source wrap while the numeric columns stay visible. |
| Stocks calendar | A failed fetch could display a clear calendar alongside an error. | The briefing waits for a valid calendar. The retry control stays available. |

## Coverage

Three independent reviews covered Stocks, Sports and the shared backend. A separate build and integration pass checked the resulting changes together.

| Surface | Local verification |
|---|---|
| Stocks | All 76 destinations across 11 sections. Guests and partial sessions saw 46 public destinations. All 30 owner-only destinations were absent for guests. Tested navigation, search, split view, historical links, saved workspaces, Back and Forward. |
| Sports | NBA, NFL, MLB, soccer and Pick Builder. Exercised 32 league subviews with fixture data, player links, a two-leg entry, owner denial, sign-in retries and expiration. |
| Settings and languages | Checked the 28 Sports switches and exercised history, undo and resets in English, Traditional Chinese, Simplified Chinese, Japanese and Korean. Some labels and confirmation text still fall back to English. |
| APIs and connectors | Mocked Discord role decisions and OAuth flows, logout, session separation, API routing, data restrictions, cross-site writes and tool visibility. The owner fixture exposed 49 Stocks tools and 29 Sports tools. |
| Delivery | Both builds ran locally. Checked the 11 Stocks functions and bundled the Sports handler locally. Confirmed the Stocks catalog and ran 338 accessibility assertions. |

The original local review passed 314 offline scripts on macOS. GitHub Actions
ran the four remaining checks on Linux. The workflow schedule and two local
server checks passed. The [single paid Claude run](https://github.com/lilseancoc-png/stonks/actions/runs/52435263319)
passed on synthetic inputs with live Gemini failover disabled. The manual
trigger was restored. Both Vercel builds installed dependencies from the lockfile.

[The split preview job](https://github.com/lilseancoc-png/stonks/actions/runs/52435601289)
passed 504 Sports browser checks at 390 and 1440 pixels with guest, member
and owner fixtures, the separate props checks, and 104 Stocks workspace
checks. Hosted checks confirmed the locked Sports site on its own address,
cross-site route rejection and both signed-out shells on phone and desktop.
The hosted previews have no private data or real owner sessions. No live
Discord callback, private feed, production journal write or authenticated
connector was exercised there.
