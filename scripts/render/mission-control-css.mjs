// Styles for mission-control-js.mjs: the full-screen page of live windows in
// the main window, and the trimmed page shown inside each small window
// (html.mc-view).
export function renderMissionCss() {
  return `
#mission-toggle[aria-pressed="true"] { color: var(--accent); border-color: var(--accent-line, var(--accent)); background: var(--accent-tint-2, var(--surface-2)); }
#mission-toggle[hidden] { display: none; }
.mc-home-link { display: inline-flex; align-items: center; gap: 7px; min-height: 36px; margin-top: 8px; padding: 0 13px; border: 1px solid var(--border-strong, var(--border)); border-radius: 7px; background: var(--surface); color: var(--text-strong); font: 600 13px/1 var(--font-sans); cursor: pointer; }
.mc-home-link:hover { border-color: var(--accent); }

/* An Owner's phone header has the journal button too: without the Discord link
   (it is on the settings side of a wider screen) everything fits the width. */
@media (max-width: 430px) { body.is-owner .site-nav .discord-btn { display: none; } }
@media (max-width: 350px) { body.is-owner .brand-word { font-size: 16px; } }

.mc { display: none; }
body.mc-on { padding-left: 0 !important; overflow: hidden; }
body.mc-on #main-content, body.mc-on .site-footer, body.mc-on .page-sub, body.mc-on #freshness-banner,
body.mc-on .side-nav, body.mc-on .side-nav-backdrop, body.mc-on #side-nav-toggle, body.mc-on .phone-tabbar,
body.mc-on .back-to-top, body.mc-on .cmp-tray, body.mc-big .site-header { display: none !important; }
body.mc-on .mc {
  display: flex; flex-direction: column; gap: 10px; position: fixed; left: 0; right: 0; bottom: 0; top: var(--header-h); z-index: 50; container: mc / inline-size;
  padding: 10px max(12px, env(safe-area-inset-right, 0px)) max(12px, env(safe-area-inset-bottom, 0px)) max(12px, env(safe-area-inset-left, 0px));
  background: color-mix(in srgb, var(--bg) 82%, var(--text-strong) 6%);
}
.mc [hidden] { display: none !important; }

.mc-bar { flex: none; display: flex; align-items: center; gap: 12px; min-width: 0; }
.mc-spaces { flex: 1 1 auto; display: flex; gap: 4px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
.mc-spaces::-webkit-scrollbar { display: none; }
.mc-space { flex: none; height: 34px; padding: 0 14px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--muted-strong, var(--muted)); font: 600 13.5px/1 var(--font-sans); white-space: nowrap; cursor: pointer; }
@media (hover: hover) { .mc-space:hover { color: var(--text-strong); background: color-mix(in srgb, var(--text-strong) 7%, transparent); } }
.mc-space[aria-pressed="true"] { border-color: var(--border-strong, var(--border)); background: var(--surface); color: var(--text-strong); }
.mc-space-new { width: 34px; padding: 0; font-size: 18px; font-weight: 400; }
.mc-tools { flex: none; display: flex; align-items: center; gap: 8px; margin-left: auto; }
.mc-fresh { margin-right: 4px; color: var(--muted-strong, var(--muted)); font: 500 13px/1.2 var(--font-sans); white-space: nowrap; }
.mc-fresh.is-old { color: var(--warn, var(--accent)); font-weight: 600; }
.mc-btn { flex: none; min-height: 34px; padding: 0 12px; border: 1px solid var(--border-strong, var(--border)); border-radius: 7px; background: var(--surface); color: var(--text-strong); font: 600 13px/1 var(--font-sans); white-space: nowrap; cursor: pointer; }
@media (hover: hover) { .mc-btn:hover { border-color: var(--accent); } }
.mc-btn[aria-pressed="true"], .mc-btn[aria-expanded="true"] { border-color: var(--accent); color: var(--accent); }
.mc-x { width: 34px; padding: 0; font-size: 18px; font-weight: 400; }
.mc-btn:has(svg) { display: inline-flex; align-items: center; justify-content: center; gap: 7px; }
.mc-btn svg { flex: none; }
.mc-size { display: inline-flex; border: 1px solid var(--border-strong, var(--border)); border-radius: 7px; background: var(--surface); overflow: hidden; }
.mc-size button { width: 32px; height: 32px; padding: 0; border: 0; background: transparent; color: var(--muted-strong, var(--muted)); font: 600 11px/1 var(--font-sans); cursor: pointer; }
.mc-size button:nth-child(2) { font-size: 14px; }
.mc-size button:nth-child(3) { font-size: 17px; }
.mc-size button[aria-pressed="true"] { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
.mc-one-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-strong); font: 700 15px/1.2 var(--font-sans); }
.mc-edit { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; font: 500 13px/1.3 var(--font-sans); color: var(--muted-strong, var(--muted)); }
.mc-edit label { display: inline-flex; align-items: center; gap: 8px; }
.mc-edit input { width: 170px; height: 34px; padding: 0 10px; border: 1px solid var(--border-strong, var(--border)); border-radius: 7px; background: var(--bg); color: var(--text-strong); font: 600 13.5px/1 var(--font-sans); }

.mc-stage { position: relative; flex: 1 1 0; min-height: 0; }
.mc-tile { position: absolute; display: flex; flex-direction: column; min-width: 0; overflow: hidden; border: 1px solid var(--border-strong, var(--border)); border-radius: 10px; background: var(--bg); box-shadow: 0 12px 28px -20px rgba(0, 0, 0, .5); }
.mc-tile.is-off { visibility: hidden; pointer-events: none; }
.mc-tile.is-moving { z-index: 3; }
.mc-tile.is-open { z-index: 2; border-radius: 8px; }
.mc.has-open .mc-tile:not(.is-open) { visibility: hidden; }
.mc-tile:not(.is-open):hover, .mc-tile:not(.is-open):focus-within { border-color: var(--accent); }
.mc-name { flex: none; display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 10px; border-bottom: 1px solid var(--border); background: var(--surface); color: var(--text-strong); font: 600 12.5px/1 var(--font-sans); }
.mc-tile.is-open .mc-name { display: none; }
.mc-num { flex: none; min-width: 12px; border: 0; background: none; box-shadow: none; color: var(--muted-strong, var(--muted)); font: 500 12px/1 var(--font-sans); text-align: right; opacity: .75; }
.mc.is-editing .mc-num { display: none; }
@media (hover: none), (max-width: 760px) { .mc-num { display: none; } }
/* A name opens its window; with a mouse it is also the handle to drag it by. */
.mc-name { cursor: pointer; user-select: none; -webkit-user-select: none; }
.mc.is-editing:not(.is-fixed) .mc-name, .mc.is-editing:not(.is-fixed) .mc-hit { cursor: grab; touch-action: none; }
.mc-tile.is-dragging { z-index: 6; border-color: var(--accent); box-shadow: 0 26px 60px -18px rgba(0, 0, 0, .65); opacity: .94; }
.mc-tile.is-dragging .mc-name, .mc-tile.is-dragging .mc-hit { cursor: grabbing !important; }
.mc.is-arranging .mc-tile:not(.is-dragging) { transition: left .18s ease, top .18s ease; }
html.reduce-motion .mc.is-arranging .mc-tile { transition: none !important; }
@media (prefers-reduced-motion: reduce) { .mc.is-arranging .mc-tile { transition: none !important; } .mc-spin { animation-duration: 3s; } }
.mc-name b { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; line-height: 1.3; }
.mc-icon { flex: none; display: inline-flex; color: var(--muted-strong, var(--muted)); }
.mc-icon svg { width: 15px; height: 15px; }
.mc-move { display: none; flex: none; gap: 2px; margin-right: -6px; }
.mc.is-editing .mc-move { display: inline-flex; }
.mc-move button { width: 28px; height: 26px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--text-strong); font: 400 18px/1 var(--font-sans); cursor: pointer; }
.mc-move button:hover:not(:disabled) { background: color-mix(in srgb, var(--text-strong) 10%, transparent); }
.mc-move button:disabled { opacity: .3; cursor: default; }
.mc-screen { position: relative; flex: 1 1 0; min-height: 0; overflow: hidden; }
.mc-frame-box { position: absolute; inset: 0; overflow: hidden; }
.mc-frame { display: block; border: 0; background: var(--bg); transform-origin: 0 0; }
.mc-tile.is-waiting .mc-frame { opacity: 0; }
.mc-wait { position: absolute; inset: 0; display: none; align-content: center; justify-items: center; gap: 10px; padding: 12px; color: var(--muted-strong, var(--muted)); font: 500 12.5px/1.4 var(--font-sans); text-align: center; }
.mc-tile.is-waiting .mc-wait { display: grid; }
.mc-tile.is-failed .mc-wait { z-index: 2; }
.mc-spin { width: 20px; height: 20px; border: 2px solid var(--border-strong, var(--border)); border-top-color: var(--accent); border-radius: 50%; animation: mc-spin 1s linear infinite; }
@keyframes mc-spin { to { transform: rotate(360deg); } }
.mc-hit { position: absolute; inset: 0; z-index: 1; width: 100%; padding: 0; border: 0; background: transparent; cursor: zoom-in; touch-action: none; }
.mc-tile.is-open .mc-hit { display: none; }
.mc-empty { position: absolute; inset: 0; display: grid; align-content: center; justify-items: center; gap: 12px; color: var(--muted-strong, var(--muted)); font: 500 15px/1.4 var(--font-sans); }
.mc-empty p { margin: 0; }
.mc-space:focus-visible, .mc-btn:focus-visible, .mc-size button:focus-visible, .mc-move button:focus-visible, .mc-edit input:focus-visible, .mc-pick:focus-visible, .mc-pick-head input:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mc-hit:focus-visible { outline: 3px solid var(--accent); outline-offset: -3px; }

.mc-picker { position: absolute; z-index: 5; top: 52px; right: 12px; width: min(400px, calc(100% - 24px)); max-height: min(640px, calc(100% - 64px)); display: flex; flex-direction: column; border: 1px solid var(--border-strong, var(--border)); border-radius: 10px; background: var(--surface); box-shadow: 0 24px 60px -24px rgba(0, 0, 0, .6); }
.mc-pick-head { flex: none; display: flex; gap: 8px; padding: 10px; border-bottom: 1px solid var(--border); }
.mc-pick-head input { flex: 1 1 auto; min-width: 0; height: 36px; padding: 0 10px; border: 1px solid var(--border-strong, var(--border)); border-radius: 7px; background: var(--bg); color: var(--text-strong); font: 500 14px/1 var(--font-sans); }
.mc-pick-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 4px 6px 10px; }
.mc-pick-list h3 { margin: 10px 8px 4px; color: var(--muted-strong, var(--muted)); font: 600 12px/1.3 var(--font-sans); }
.mc-pick { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; width: 100%; padding: 8px; border: 0; border-radius: 6px; background: transparent; color: var(--text-strong); font: 500 14px/1.3 var(--font-sans); text-align: left; cursor: pointer; }
.mc-pick:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 12%, transparent); }
.mc-pick.is-first:not(:disabled) { box-shadow: inset 0 0 0 1px var(--border-strong, var(--border)); }
.mc-pick:disabled { opacity: .5; cursor: default; }
.mc-pick small { flex: none; color: var(--muted-strong, var(--muted)); font-size: 12px; }
.mc-sets { display: flex; flex-wrap: wrap; gap: 6px; padding: 2px 8px 6px; }
.mc-toast { position: absolute; z-index: 7; left: 50%; bottom: max(22px, env(safe-area-inset-bottom, 0px)); transform: translateX(-50%); display: flex; align-items: center; gap: 14px; max-width: calc(100% - 24px); padding: 8px 8px 8px 16px; border: 1px solid var(--border-strong, var(--border)); border-radius: 10px; background: var(--surface); color: var(--text-strong); box-shadow: 0 18px 44px -16px rgba(0, 0, 0, .6); font: 500 14px/1.3 var(--font-sans); }
.mc-pick-note { margin: 12px 8px; color: var(--muted-strong, var(--muted)); font: 500 13.5px/1.4 var(--font-sans); }

/* The journal panel sits beside the windows, as it does beside split view. */
@media (min-width: 761px) { body.jr-on.mc-on .mc { right: var(--jr-w); } }
/* Room for the bar is what is left of the screen, with or without the journal. */
@container mc (max-width: 1040px) { .mc-fresh:not(.is-old) { display: none; } }
@container mc (max-width: 860px) { .mc-bar-all { flex-wrap: wrap; } .mc-bar-all .mc-spaces { flex-basis: 100%; } .mc-tools { flex-wrap: wrap; } .mc-back span, .mc-full span { display: none; } }
/* A phone held sideways: one row of buttons, the height goes to the windows. */
@media (max-height: 500px) {
  .mc-bar-all { flex-wrap: nowrap; }
  .mc-bar-all .mc-spaces { flex: 1 1 0; }
  .mc-tools { flex-wrap: nowrap; }
  .mc-size, .mc-wide, .mc-num { display: none !important; }
  .mc-name { padding-inline: 8px 4px; gap: 5px; }
  .mc-name b { font-size: 12px; }
}
@media (max-width: 760px) {
  body.mc-on .mc { gap: 8px; padding: 8px max(8px, env(safe-area-inset-right, 0px)) max(8px, env(safe-area-inset-bottom, 0px)) max(8px, env(safe-area-inset-left, 0px)); }
  /* One row: the spaces, Edit and Close. Editing swaps the spaces for its own buttons. */
  .mc .mc-bar { gap: 8px; }
  .mc .mc-bar-all { flex-wrap: nowrap; }
  .mc .mc-bar-all .mc-spaces { flex: 1 1 auto; mask-image: linear-gradient(90deg, #000 calc(100% - 18px), transparent); -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 18px), transparent); }
  .mc .mc-tools { flex-wrap: nowrap; }
  .mc .mc-bar-all:has(.is-old) { flex-wrap: wrap; }
  .mc .mc-bar-all:has(.is-old) .mc-spaces { flex-basis: 100%; }
  .mc .mc-bar-all:has(.is-old) .mc-tools { flex-wrap: wrap; width: 100%; }
  .mc-fresh.is-old { flex: 1 1 0; margin: 0; white-space: normal; }
  .mc-size, .mc-wide, .mc:not(.is-editing) [data-mc-add] { display: none !important; }
  .mc.is-editing .mc-bar-all .mc-spaces, .mc.is-editing .mc-fresh, .mc-edit-note { display: none; }
  .mc.is-editing .mc-bar-all .mc-tools { width: 100%; }
  .mc.is-editing .mc-bar-all [data-mc-add], .mc.is-editing .mc-bar-all [data-mc-edit] { flex: 1 1 0; }
  .mc-space, .mc-btn { min-height: 44px; }
  .mc-space { padding: 0 11px; }
  .mc-space-new, .mc-x, .mc-back, .mc-full { width: 44px; padding: 0; }
  .mc-one-name { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: normal; font-size: 14px; }
  .mc-name { height: 24px; padding: 0 7px; gap: 6px; font-size: 11.5px; }
  .mc-icon svg { width: 13px; height: 13px; }
  /* Editing: the name keeps its room, the buttons sit on the window itself. */
  .mc.is-editing .mc-move { position: absolute; z-index: 2; left: 0; right: 0; bottom: 8px; justify-content: center; gap: 6px; margin: 0; pointer-events: none; }
  .mc-move button { width: 44px; height: 44px; border: 1px solid var(--border-strong, var(--border)); border-radius: 9px; background: var(--surface); font-size: 20px; pointer-events: auto; }
  .mc-move button:disabled { visibility: hidden; }
  .mc-edit { gap: 8px; }
  .mc-edit label { flex: 1 1 100%; }
  .mc-edit input { flex: 1 1 0; width: auto; min-width: 0; height: 44px; font-size: 16px; }
  .mc-edit .mc-btn { flex: 1 1 0; white-space: normal; line-height: 1.15; }
  .mc-pick-head input { height: 44px; font-size: 16px; }
  .mc-pick { min-height: 44px; align-items: center; }
  .mc-picker { top: 8px; right: 8px; width: calc(100% - 16px); max-height: calc(100% - 16px); }
  .mc-toast { width: max-content; }
}

/* Inside a small window: straight to the page's data, across the whole window.
   Its title, links to other pages, explainers and the rows of buttons nobody can
   press at that size come back when the window is opened. The owner controls
   line stays whenever a control is on. */
html.mc-view .wf-head, html.mc-view .wf-foot, html.mc-view #freshness-banner, html.mc-view .back-to-top, html.mc-view .cmp-tray,
html.mc-view .oc-banner:not(.is-on):not(.is-stop), html.mc-view .use-intro, html.mc-view .owner-lab-intro, html.mc-view #picks-section > .card-header, html.mc-view #leaps-section > .card-header, html.mc-view .picks-howto,
html.mc-view .info-note, html.mc-view .csv-export-btn, html.mc-view .ics-box, html.mc-view .calendar-controls,
html.mc-view .news-feed-toolbar, html.mc-view .news-more-filters, html.mc-view .picks-search { display: none !important; }
html.mc-view { --w-content: none; }
html.mc-view body { overflow-x: hidden; }
html.mc-view main { padding: 8px 8px 20px; }
html.mc-view .page-pane > .card { padding: 14px 16px; }
html.mc-view #nightly-analyst-section { max-width: none; }
`.trimEnd();
}
