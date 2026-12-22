# Mission Control

Owner · Desk → **Mission Control** (`?tab=mission-control`, since 2026-12-22;
the four-squares button in the header, or Alt+M / Option+M). It shows several
pages of the site at once, live, like Mission Control on a Mac. Tap a window to
jump into it, or leave them all up and watch.

Owner only. A public visitor never gets the button, the page or a window, and no
Owner file is asked for.

## Using it

- **Spaces** are saved sets of windows: Desk, Morning, Research and Sports to
  start with, plus **Recent** (the last six pages opened in this browser). `+`
  makes a new one; **Edit** renames, reorders, removes windows, deletes a space
  or puts back the starting windows. A space holds nine windows at most and
  there are twelve spaces at most.
- **Add window** lists every page this Owner can open; typing also finds a stock.
- A small window scrolls under the wheel or a finger and remembers where it was
  left. The three **A** buttons choose how large the text in the windows is.
- An open window is the real page. The arrows step to the next window, **Full
  page** closes Mission Control and opens that page, and Escape or Back returns
  to all windows. Arrow keys move between windows.
- "Site updated ..." in the bar turns into "Out of date" once a build has been
  missed.
- Spaces are saved in the browser (`stonks-mission-control-v1` in localStorage),
  not on the server, so each device has its own.

## How it works

`scripts/render/mission-control-js.mjs` (code) and `mission-control-css.mjs`.
Each window is the site in a same-origin frame with `?embed=1`, the way split
view already works, drawn at a normal page width and scaled down so every
window fits. The frame's name starts with `mc-`, which is how a copy of the site
knows it is a window (`IN_MISSION`).

The main window tells each frame its mode with a message: `view` (one of several
small windows), `open` (fills the screen) or `sleep` (out of sight).
`document.hidden` reads true inside a sleeping frame, so every live refresh on
the site stops without knowing about Mission Control. A new live refresh only
has to check `document.hidden`, as it already must; one that runs every 30
seconds should also check `paneSkipsTurn()`, so a small window refreshes once a
minute.

The default spaces are `MISSION_SPACES`. Removing or renaming a page id drops
that window from saved spaces.

## What it costs the site

No AI, no new endpoint, no new file in the store.

- The windows share the main window's one start-up read (`STONKS_PANE_START`),
  so opening six pages asks `/api/auth/me` once, not seven times.
- Two windows load at a time (one on a phone).
- A window out of sight rests after 30 seconds and is closed after five minutes
  (one minute on a phone).
- The main window's 15-minute sign-in check covers the windows. While Mission
  Control is up, its answer also carries the start files, and a new build time
  in them reloads the windows once, two at a time.
- Losing Owner access removes every window at once.

Measured on 2026-12-22 with a simulated trading session: the Desk space made 22
requests to live endpoints in ten minutes, the same as the Heatmap page alone.

## Tests

`node scripts/mission-control-browser.mjs` (Chromium; run by
`scripts/site-ui-browser.mjs`, so CI runs it), plus one check each in
`live-poll-guard-smoke`, `mcp-smoke` and `charts-smoke`.
