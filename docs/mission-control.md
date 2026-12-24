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
  there are twelve spaces at most. An empty space offers the starting sets, so a
  deleted one can be had again.
- **Moving windows**: drag a window by its name with a mouse; in Edit any part
  of it can be dragged, with a finger too, and the arrow buttons do the same.
- **Undo** shows for ten seconds after a window or a space is removed or the
  starting windows are put back (Ctrl+Z / Cmd+Z does the same).
- **Add window** lists every page this Owner can open; typing finds pages by
  name first and stocks by ticker or company, and Enter adds the outlined match.
- A small window scrolls under the wheel or a finger and remembers where it was
  left. The three **A** buttons choose how large the text in the windows is.
- Keys 1 to 9 open that window (its number is in its name bar). A window opens
  at the part that was tapped and goes back to where it was.
- **Refresh** loads the windows again, two at a time. **Full screen** leaves only
  the windows and keeps the screen awake, for a spare monitor; both are left out
  on phones.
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

A small window (`html.mc-view` inside the frame) leaves out what only helps on
the full page: the page header, introductions, filters, export buttons and an
"Owner controls: none in force" line (one that is in force stays). Its page also
uses the window's whole width. All of it is back when the window is open. The
list is at the end of `mission-control-css.mjs`.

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

Server time ([server-time.md](server-time.md)), counted the same way on
2026-12-23: opening the Desk space makes about 30 function calls (its public
files come from the edge cache), and each new build about 30 more as the
windows reload. Left open for a whole trading day that is about 1,300 calls,
two thirds of them the live prices one Heatmap page asks for. At an assumed 10
to 30 ms a call it is 13 to 40 seconds a day out of the plan's four hours per
30 days; the meter on the Update checker page shows the real figure. A browser
tab in the background asks for no prices.

## Tests

`node scripts/mission-control-browser.mjs` (Chromium; run by
`scripts/site-ui-browser.mjs`, so CI runs it), plus one check each in
`live-poll-guard-smoke`, `mcp-smoke` and `charts-smoke`.
