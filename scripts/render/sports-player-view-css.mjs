// Styles for the optional card view of a Sports player page
// (sports-player-view-client.mjs). Site tokens only. The page measures its own
// box (a container query), so it also fits a split-view pane.
export function renderSportsPlayerViewCss() {
  return `
/* ---- Sports player page: card view (optional) ---- */
.sp-pp-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.sp-pp-top .sp-seg, .sp-cv .sp-seg { margin: 0; }
.sp-cv-entry { margin: 0 0 12px; }
.sp-cv-say { display: inline; margin-left: 10px; font-size: 13px; }
.sp-cv { container: sp-cv / inline-size; }
.sp-cv-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; align-items: start; min-height: 60vh; align-content: start; }
.sp-cv-grid > * { min-width: 0; }
.sp-cv-head, .sp-cv-main, .sp-cv-side { border: 1px solid var(--border); border-radius: 12px; background: var(--surface); padding: 14px 16px; }
.sp-cv button:focus-visible, .sp-cv input:focus-visible, .sp-cv select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

/* players with a posted line */
.sp-cv-strip { display: flex; flex-wrap: nowrap; align-items: stretch; gap: 6px; margin: 0; overflow-x: auto; padding: 2px 2px 6px; scrollbar-width: thin; }
.sp-cv-strip[hidden] { display: none; }
.sp-cv-strip button { font: inherit; display: flex; align-items: center; gap: 8px; flex: none; text-align: left; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 5px 10px 5px 6px; cursor: pointer; }
.sp-cv-strip button:hover { border-color: var(--border-strong); background: var(--surface-2); }
.sp-cv-strip button[aria-current="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.sp-cv-sn { min-width: 0; line-height: 1.25; }
.sp-cv-sn b, .sp-cv-sn small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp-cv-sn b { font-size: 12.5px; font-weight: 600; }
.sp-cv-sn small, .sp-cv-sg { font-size: 11.5px; color: var(--muted-strong); }
.sp-cv-sg { flex: none; align-self: center; padding: 0 2px 0 8px; white-space: nowrap; }
.sp-cv-av { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 50%; background: var(--surface-2); border: 1px solid var(--border-strong); font-size: 11.5px; font-weight: 600; color: var(--text); }
.sp-cv-av i { position: absolute; right: -9px; bottom: -4px; font-style: normal; font-size: 10.5px; line-height: 1; padding: 2px 4px; border-radius: 4px; background: var(--text); color: var(--surface); }

/* name and tiles */
.sp-cv-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; }
.sp-cv-who { display: flex; align-items: center; gap: 18px; min-width: 0; }
.sp-cv-who .sp-cv-av { width: 52px; height: 52px; font-size: 18px; }
.sp-cv-who p { margin: 2px 0 0; }
.sp-cv-tiles { display: flex; flex-wrap: wrap; gap: 8px; }
.sp-cv-tile { min-width: 118px; padding: 8px 12px; border-radius: 10px; background: var(--surface-2); line-height: 1.3; }
.sp-cv-tile span, .sp-cv-tile small { display: block; font-size: 11.5px; color: var(--muted-strong); }
.sp-cv-tile b { display: block; font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text); }

/* stat row, line and side */
.sp-cv-stats { display: flex; gap: 4px; overflow-x: auto; margin: -4px -6px 12px; padding: 4px 6px 6px; border-bottom: 1px solid var(--border); scrollbar-width: thin; }
.sp-cv-stats button { font: inherit; flex: none; display: grid; gap: 2px; justify-items: center; font-size: 13px; color: var(--muted-strong); background: transparent; border: 1px solid transparent; border-radius: 8px; padding: 6px 10px; cursor: pointer; white-space: nowrap; }
.sp-cv-stats button:hover { color: var(--text); background: var(--surface-2); }
.sp-cv-stats button[aria-pressed="true"] { color: var(--text); font-weight: 600; background: var(--surface-2); border-color: var(--border-strong); }
.sp-cv-stats small { font-size: 11.5px; font-weight: 400; }
.sp-cv-pct { font-variant-numeric: tabular-nums; color: var(--muted-strong); }
.sp-cv-pct.is-good { color: var(--pos); }
.sp-cv-pct.is-bad { color: var(--neg); }
.sp-cv-stats small.sp-cv-pct { font-weight: 600; }
.sp-cv .sp-cv-game { margin: 0 0 10px; font-size: 13px; color: var(--muted-strong); }
.sp-cv-game b { color: var(--text); font-weight: 600; }
.sp-cv-pick { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.sp-cv-step { display: inline-flex; align-items: center; gap: 4px; }
.sp-cv-step .sp-btn { padding: 6px 12px; }
.sp-cv-step input { font: inherit; font-size: 15px; font-weight: 600; width: 74px; text-align: center; color: var(--text); background: var(--surface); border: 1px solid var(--border-strong); border-radius: 6px; padding: 6px 4px; font-variant-numeric: tabular-nums; appearance: textfield; -moz-appearance: textfield; }
.sp-cv-step input::-webkit-inner-spin-button, .sp-cv-step input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
.sp-cv-what { font-size: 15px; font-weight: 600; }
.sp-cv-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.sp-cv-chips button, .sp-cv-wins button, .sp-cv-book { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
.sp-cv-chips button { font-size: 12.5px; padding: 5px 9px; }
.sp-cv-chips small { color: var(--muted-strong); font-size: 11.5px; }
.sp-cv-chips button:hover, .sp-cv-wins button:hover:not(:disabled), .sp-cv-book:hover { background: var(--surface-2); border-color: var(--border-strong); }
.sp-cv-chips button[aria-pressed="true"], .sp-cv-wins button[aria-pressed="true"], .sp-cv-book[aria-pressed="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.sp-cv .sp-cv-from { margin: 6px 0 0; font-size: 12.5px; min-height: 0; }
.sp-cv .sp-cv-from:empty { display: none; }

/* chart */
.sp-cv-chart { margin: 12px 0 0; }
.sp-cv-chart .sp-ch-wrap { overflow: hidden; }
.sp-cv-box { fill: color-mix(in srgb, var(--text) 5%, transparent); stroke: var(--muted-strong); stroke-width: 1; }
.sp-cv-in { font-size: 11.5px; font-weight: 600; fill: var(--surface); font-variant-numeric: tabular-nums; }
.sp-cv-out { paint-order: stroke; stroke: var(--surface); stroke-width: 3px; stroke-linejoin: round; }
.sp-cv-tight { font-size: 10px; letter-spacing: -0.02em; }
.sp-cv-rk { font-size: 11px; font-weight: 600; fill: var(--muted-strong); font-variant-numeric: tabular-nums; }
.sp-cv-rk.is-tough { fill: var(--neg); }
.sp-cv-rk.is-soft { fill: var(--pos); }
.sp-cv-vol { font-weight: 600; }
.sp-cv-chart .sp-ch-legend .sp-cv-top { display: block; flex-basis: 100%; }
.sp-cv-key { display: inline-block; width: 10px; height: 10px; border: 1px solid var(--muted-strong); border-radius: 2px; }
.sp-cv-t { font-weight: 600; }
.sp-cv-t.is-tough { color: var(--neg); }
.sp-cv-t.is-soft { color: var(--pos); }

/* hit rates */
.sp-cv-wins { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin-top: 12px; }
.sp-cv-wins button { display: grid; justify-items: center; gap: 1px; padding: 7px 4px; line-height: 1.3; }
.sp-cv-wins button:disabled { cursor: default; opacity: .6; }
.sp-cv-wins span { font-size: 12px; color: var(--muted-strong); }
.sp-cv-wins small { font-size: 11.5px; color: var(--muted-strong); font-variant-numeric: tabular-nums; }
.sp-cv-wins b { font-size: 16px; font-weight: 600; color: var(--text); }
.sp-cv-wins b.is-good { color: var(--pos); }
.sp-cv-wins b.is-bad { color: var(--neg); }

/* books */
.sp-cv-odds h5 { margin: 16px 0 8px; font-size: 14px; }
.sp-cv-odds h5 small { font-weight: 400; font-size: 12px; }
.sp-cv-books { display: grid; grid-template-columns: repeat(auto-fill, minmax(124px, 1fr)); gap: 6px; }
.sp-cv-book { display: grid; gap: 3px; text-align: left; padding: 7px 10px; font-size: 12.5px; }
.sp-cv-book > b { font-weight: 600; }
.sp-cv-book span { display: flex; gap: 5px; align-items: baseline; font-variant-numeric: tabular-nums; }
.sp-cv-book span b { margin-left: auto; font-weight: 600; }
.sp-cv-book small { color: var(--muted-strong); font-size: 11.5px; }
.sp-cv .sp-cv-fair { margin: 10px 0 0; font-size: 13px; }

/* right panel */
.sp-cv-pbody { margin-top: 12px; }
.sp-cv-tools { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
.sp-cv-oh { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; margin-top: 14px; }
.sp-cv-oh h4 { margin: 0; font-size: 16px; }
.sp-cv-badge { font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 6px; border: 1px solid var(--border-strong); color: var(--muted-strong); }
.sp-cv-badge.is-tough { color: var(--neg); border-color: currentColor; }
.sp-cv-badge.is-soft { color: var(--pos); border-color: currentColor; }
.sp-cv .sp-cv-sub { margin: 4px 0 12px; font-size: 12.5px; }
.sp-cv-spots { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 6px; }
.sp-cv-spot { padding: 8px 10px; border-radius: 8px; background: var(--surface-2); line-height: 1.3; }
.sp-cv-spot span { display: block; font-size: 11.5px; color: var(--muted-strong); }
.sp-cv-spot b { display: block; font-size: 13.5px; font-weight: 600; }
.sp-cv-spot small { display: block; font-size: 11.5px; color: var(--muted-strong); font-variant-numeric: tabular-nums; }
.sp-cv-spot.is-tough small { color: var(--neg); }
.sp-cv-spot.is-soft small { color: var(--pos); }
.sp-cv .sp-cv-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 10px 0 0; font-size: 12px; color: var(--muted-strong); }
.sp-cv-legend span::before { content: ''; display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 6px; background: var(--muted); }
.sp-cv-legend .is-tough::before { background: var(--neg); }
.sp-cv-legend .is-soft::before { background: var(--pos); }
.sp-cv-table { width: 100%; margin-top: 8px; border-collapse: collapse; }
.sp-cv-table th, .sp-cv-table td { padding: 6px 4px; }
.sp-cv-table th[scope="row"] { white-space: normal; font-size: 12.5px; font-weight: 400; color: var(--text); }
.sp-cv-table .is-on th[scope="row"], .sp-cv-table .is-on th[scope="row"] .sp-link { font-weight: 600; }
.sp-cv-table tr.is-on > * { background: var(--accent-soft); }
.sp-cv-table .sp-n { text-align: right; font-variant-numeric: tabular-nums; }
.sp-cv-sec th { padding-top: 14px; font-size: 13px; color: var(--text); }
.sp-cv-sec th small, .sp-cv-sec td { font-weight: 400; font-size: 11.5px; color: var(--muted-strong); vertical-align: bottom; }
.sp-cv-ends { display: table-cell; width: 34%; }
.sp-cv-ends span:last-child { float: right; }
.sp-cv-div { width: 34%; min-width: 84px; }
.sp-cv-track { position: relative; display: block; height: 8px; border-radius: 4px; background: var(--surface-2); }
.sp-cv-track::after { content: ''; position: absolute; left: 50%; top: -3px; bottom: -3px; width: 1px; background: var(--muted-strong); }
.sp-cv-track i { position: absolute; top: 0; bottom: 0; border-radius: 4px; background: var(--muted); }
.sp-cv-track i.is-tough { background: var(--neg); }
.sp-cv-track i.is-soft { background: var(--pos); }
.sp-cv-rank { font-weight: 600; }
.sp-cv-rank small { display: block; font-weight: 400; font-size: 11.5px; color: var(--muted-strong); }
.sp-cv-rank.is-tough { color: var(--neg); }
.sp-cv-rank.is-soft { color: var(--pos); }
.sp-cv-more { margin-top: 10px; }
.sp-cv-more summary { cursor: pointer; font-size: 13px; font-weight: 600; padding: 8px 4px; border-radius: 6px; }
.sp-cv-more summary:hover { background: var(--surface-2); }
.sp-cv-more summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.sp-cv-more .sp-cv-table { margin-top: 0; }
.sp-cv-side .sp-cv-pbody > :first-child { margin-top: 0; }

/* the forecast table in the side panel: one block per stat, nothing cut off */
.sp-cv-side .sp-fc, .sp-cv-side .sp-fc tbody { display: block; }
.sp-cv-side .sp-fc thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.sp-cv-side .sp-fc tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 10px; padding: 8px 0; border-bottom: 1px solid var(--border); }
.sp-cv-side .sp-fc tbody td { display: block; position: static; border: 0; padding: 0; min-width: 0; white-space: normal; background: none; box-shadow: none; }
.sp-cv-side .sp-fc tbody td:nth-child(1) { font-weight: 600; }
.sp-cv-side .sp-fc tbody td:nth-child(3), .sp-cv-side .sp-fc tbody td:nth-child(4), .sp-cv-side .sp-fc tbody td.sp-wrap { grid-column: 1 / -1; text-align: left; font-size: 12.5px; }
.sp-cv-side .sp-fc tbody td:nth-child(2):not(.sp-wrap)::before { content: 'Expected '; color: var(--muted-strong); font-size: 12px; }
.sp-cv-side .sp-fc tbody td:nth-child(3)::before { content: '80% range '; color: var(--muted-strong); }
.sp-cv-side .sp-fc tbody td:nth-child(3) small { display: inline; margin-left: 6px; }
.sp-cv-side .sp-fc tbody td:nth-child(4)::before { content: 'Over '; color: var(--muted-strong); }
.sp-cv-side .sp-fc tbody td:nth-child(4):not(.sp-wrap) { display: flex; flex-wrap: wrap; gap: 2px 12px; }
.sp-cv-side .sp-fc tbody td:nth-child(4) > * { white-space: nowrap; margin: 0; }
.sp-cv-side .sp-log th, .sp-cv-side .sp-log td { padding: 5px 4px; font-size: 12.5px; }
.sp-cv-side .sp-log td:first-child { white-space: normal; min-width: 3.9em; }

@media (max-width: 560px) { .sp-cv.sp-ppage { padding: 10px 8px; } }
@container sp-cv (max-width: 520px) {
  .sp-cv-head, .sp-cv-main, .sp-cv-side { padding: 12px 10px; }
  .sp-cv-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); width: 100%; }
  .sp-cv-tile { min-width: 0; padding: 8px 9px; }
  .sp-cv-ends span { font-size: 0; }
}
@container sp-cv (min-width: 620px) and (max-width: 899.98px) {
  .sp-cv-wins { grid-template-columns: repeat(6, minmax(0, 1fr)); }
}
@container sp-cv (min-width: 1240px) {
  .sp-cv-wins { grid-template-columns: repeat(6, minmax(0, 1fr)); }
}
@container sp-cv (min-width: 900px) {
  .sp-cv-grid { grid-template-columns: minmax(0, 1fr) minmax(320px, 36%); }
  .sp-cv-head { grid-column: 1 / -1; }
  .sp-cv.has-strip .sp-cv-grid { grid-template-columns: 144px minmax(0, 1fr) minmax(320px, 34%); grid-template-rows: auto 1fr; }
  .sp-cv.has-strip .sp-cv-head { grid-column: 2 / -1; }
  .sp-cv.has-strip .sp-cv-main { grid-column: 2; }
  .sp-cv.has-strip .sp-cv-side { grid-column: 3; }
  .sp-cv-strip { flex-direction: column; grid-column: 1; grid-row: 1 / span 2; position: sticky; top: 16px; max-height: calc(100vh - 32px); overflow: hidden auto; padding: 2px 6px 2px 2px; }
  .sp-cv-strip .sp-cv-sg { align-self: flex-start; padding: 8px 0 0 2px; }
  .sp-cv-strip .sp-cv-sg:first-child { padding-top: 0; }
  .sp-cv-strip button { width: 100%; gap: 7px; padding: 5px 6px 5px 5px; }
  .sp-cv-strip .sp-cv-av { width: 26px; height: 26px; font-size: 10.5px; }
}
`;
}
