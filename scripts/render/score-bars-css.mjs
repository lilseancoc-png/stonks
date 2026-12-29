import { picksScoreBars } from '../../lib/site-display.mjs';

// Score bars on the Owner's Top Picks page (lib/score-bars.mjs). The four
// evidence colors stay apart for color-blind readers on both card surfaces
// (checked in light and dark); option cost and market are grays, because they
// adjust the evidence rather than add to it. Letters repeat the color.
export function renderScoreBarsCss() {
  if (!picksScoreBars()) return '';
  return `
/* === Top Picks score bars (Owner, 2026-12-28) === */
.score-bars { --sb-1:#338ced; --sb-2:#df6a20; --sb-3:#19b096; --sb-4:#b34a92; --sb-5:#8b8577; --sb-6:#6b665b;
  margin: 0 0 var(--s-4); padding: var(--s-4); border: 1px solid var(--border); border-radius: var(--r-3); background: var(--surface); }
:root[data-theme="light"] .score-bars { --sb-1:#2a78d8; --sb-2:#dd6a1a; --sb-3:#1aa38c; --sb-4:#a83a86; --sb-5:#7b8798; --sb-6:#a3adbb; }
.sb-head h3 { margin: 0; color: var(--text-strong); font: 650 15px/1.3 var(--font-sans); }
.sb-head p, .sb-numbers p { margin: 4px 0 0; color: var(--muted); font: 400 13px/1.45 var(--font-sans); }
.sb-key { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 12px 0 4px; color: var(--text); font: 500 12px/1.3 var(--font-sans); }
.sb-key span { display: inline-flex; align-items: center; gap: 6px; }
.sb-key i { width: 12px; height: 12px; border-radius: 3px; }
.sb-fundamentals { background: var(--sb-1); } .sb-technicals { background: var(--sb-2); } .sb-mechanicals { background: var(--sb-3); }
.sb-narrative { background: var(--sb-4); } .sb-option { background: var(--sb-5); }
.sb-market { background: repeating-linear-gradient(135deg, var(--sb-6) 0 3px, transparent 3px 5px), color-mix(in srgb, var(--sb-6) 45%, var(--surface)); }
.sb-row { display: grid; grid-template-columns: 92px minmax(0, 1fr) 48px; gap: 12px; align-items: center; width: 100%; min-height: 34px; padding: 0 8px; border: 0; border-radius: var(--r-2); background: none; color: var(--text); text-align: left; cursor: pointer; }
.sb-row:hover, .sb-row:focus-visible { background: var(--surface-2); }
.sb-axis, .sb-axis:hover { min-height: 20px; background: none; cursor: default; }
.sb-name { display: flex; align-items: baseline; gap: 6px; color: var(--text-strong); font: 650 13px/1.2 var(--font-mono); }
.sb-name small { color: var(--muted); font: 500 12px/1.2 var(--font-sans); }
.sb-track { position: relative; display: block; height: 18px; }
.sb-line { position: absolute; top: -8px; bottom: -8px; width: 0; border-left: 1px dashed var(--border-strong, var(--muted)); opacity: .8; }
.sb-zero { border-left: 1px solid var(--muted); opacity: 1; }
.sb-side { position: absolute; top: 0; bottom: 0; display: flex; gap: 2px; }
.sb-side.is-against { flex-direction: row-reverse; }
.sb-side i { display: flex; align-items: center; justify-content: center; min-width: 2px; flex-basis: 0; color: #fff; font: 700 11px/1 var(--font-sans); }
.sb-side .sb-technicals, .sb-side .sb-mechanicals { color: #16130c; }
.sb-side.is-for i:last-child { border-radius: 0 4px 4px 0; }
.sb-side.is-against i:last-child { border-radius: 4px 0 0 4px; }
b.sb-mark { position: absolute; top: -4px; bottom: -4px; width: 3px; margin-left: -1.5px; border-radius: 2px; background: var(--text-strong); box-shadow: 0 0 0 2px var(--surface); }
.sb-key i.sb-mark { width: 3px; height: 14px; border-radius: 2px; background: var(--text-strong); }
.sb-tick { position: absolute; bottom: 2px; transform: translateX(-50%); color: var(--muted); font: 500 12px/1 var(--font-sans); white-space: nowrap; }
.sb-tick em { font-style: normal; }
.sb-lines { display: none !important; }
.sb-total { color: var(--text-strong); font: 650 13px/1.2 var(--font-mono); font-variant-numeric: tabular-nums; text-align: right; }
.sb-numbers { margin-top: 8px; }
.sb-numbers summary { display: inline-flex; align-items: center; min-height: 32px; color: var(--muted-strong); font: 600 13px/1.3 var(--font-sans); cursor: pointer; }
.sb-scroll { overflow-x: auto; }
.sb-numbers table { border-collapse: collapse; font: 500 13px/1.4 var(--font-sans); }
.sb-numbers th, .sb-numbers td { padding: 6px 14px 6px 0; border-bottom: 1px solid var(--border); text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.sb-numbers th:first-child { text-align: left; }
.sb-numbers thead th { color: var(--muted); font-weight: 600; }
html.mc-view .sb-numbers, html.mc-view .sb-head p { display: none; }
@media (max-width: 640px) {
  .score-bars { padding: var(--s-3); }
  .sb-row { grid-template-columns: 58px minmax(0, 1fr) 40px; gap: 8px; min-height: 44px; padding: 0 4px 0 0; }
  .sb-axis { min-height: 16px; }
  .sb-tick em { display: none; }
  .sb-key .sb-lines { display: inline !important; color: var(--muted); }
  .sb-name { flex-direction: column; gap: 2px; }
  .sb-numbers summary { min-height: 44px; }
}
`.trimEnd();
}
