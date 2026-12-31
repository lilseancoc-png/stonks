// Styles for stock-drivers-client.mjs (2026-12-28): the driver card and
// timeline on the stock page and the Owner page of every stock by driver. The
// five driver colors are checked for color-blind separation and contrast in
// both themes; green and red stay for up and down.
export function renderStockDriversCss() {
  return `
/* ---- Owner: what is driving each stock ------------------------------------- */
.drv { --drv0: #338ced; --drv1: #00a888; --drv2: #d28e05; --drv3: #e24d8b; --drv4: #6f6858; min-width: 0; color: var(--text); }
:root[data-theme="light"] .drv { --drv0: #1f6fcb; --drv1: #00876d; --drv2: #a86f00; --drv3: #c2407a; --drv4: #8693a5; }
.drv-box { display: grid; gap: 16px; padding: 18px 20px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
.drv-sec { margin: 0 0 14px; padding: 18px 20px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); scroll-margin-top: 80px; }
.drv-sec:focus { outline: none; }
.drv-card { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 14px 30px; }
.drv-title { margin: 0; font: 650 24px/1.2 var(--font-sans); color: var(--text-strong); }
.drv-h2 { margin: 0 0 4px; font: 650 17px/1.3 var(--font-sans); color: var(--text-strong); }
.drv-h { margin: 14px 0 4px; font: 650 14px/1.35 var(--font-sans); color: var(--text-strong); }
.drv-sub { margin: 6px 0 14px; font-size: 15px; line-height: 1.5; }
.drv-p { margin: 0 0 8px; max-width: 76ch; font-size: 14px; line-height: 1.5; }
.drv-dim { color: var(--muted-strong); font-size: 13px; }
.drv-bar { display: grid; grid-template-columns: 158px minmax(0, 1fr) 52px; gap: 10px; align-items: center; margin: 8px 0; font-size: 14px; }
.drv-bar b { text-align: right; color: var(--text-strong); font-variant-numeric: tabular-nums; }
.drv-track { position: relative; height: 20px; }
.drv-track::before { content: ""; position: absolute; left: 50%; top: -5px; bottom: -5px; width: 1px; background: var(--muted); }
.drv-track i { position: absolute; top: 0; height: 20px; }
.drv-track .is-pos { left: 50%; border-radius: 0 4px 4px 0; }
.drv-track .is-neg { right: 50%; border-radius: 4px 0 0 4px; }
.drv-total { padding-top: 8px; border-top: 1px solid var(--border); }
.drv-why > summary { margin: 0 0 8px; font: 650 14px/1.35 var(--font-sans); color: var(--text-strong); cursor: pointer; }
.drv-why > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.drv-bar .drv-dot { display: flex; align-items: center; }
.drv-bar .drv-dot::before { flex: none; }
.drv-dot::before { content: ""; display: inline-block; width: 11px; height: 11px; margin-right: 7px; border-radius: 3px; vertical-align: -1px; background: var(--c); }
.drv-c0 { --c: var(--drv0); } .drv-c1 { --c: var(--drv1); } .drv-c2 { --c: var(--drv2); } .drv-c3 { --c: var(--drv3); } .drv-c4 { --c: var(--drv4); }
i.drv-f0 { background: var(--drv0); } i.drv-f1 { background: var(--drv1); } i.drv-f2 { background: var(--drv2); } i.drv-f3 { background: var(--drv3); }
.drv-dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 7px 16px; margin: 0; font-size: 14px; }
.drv-dl dt { color: var(--muted-strong); }
.drv-dl dd { margin: 0; color: var(--text-strong); font-weight: 600; }
.drv-dl small { display: block; margin-top: 1px; font: 450 12.5px/1.4 var(--font-sans); color: var(--muted-strong); }
.drv-ul { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.5; }
.drv-ul li { margin: 3px 0; overflow-wrap: anywhere; }
.drv-key { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0 0 6px; font-size: 13px; color: var(--muted-strong); }
.drv-svg { display: block; width: 100%; height: 306px; touch-action: pan-y; }
.drv-svg:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.drv-svg text { font: 500 13px var(--font-sans); fill: var(--muted-strong); }
.drv-svg .drv-t1 { fill: var(--text-strong); font-weight: 650; }
.drv-price { fill: none; stroke: var(--text-strong); stroke-width: 2; stroke-linejoin: round; }
.drv-avg { fill: none; stroke: var(--muted-strong); stroke-width: 1.5; stroke-dasharray: 6 4; }
.drv-cross { stroke: var(--muted-strong); }
rect.drv-f0 { fill: var(--drv0); } rect.drv-f1 { fill: var(--drv1); } rect.drv-f2 { fill: var(--drv2); } rect.drv-f3 { fill: var(--drv3); } rect.drv-f4 { fill: var(--drv4); }
.drv-tip { min-height: 21px; margin: 4px 0 8px; font-size: 14px; color: var(--text-strong); }
.drv-pick { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 0 0 14px; font-size: 14px; }
.drv-pick select { max-width: 100%; min-height: 36px; padding: 5px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text-strong); font: 500 14px/1.3 var(--font-sans); }
.drv-pick a { color: var(--text-strong); }
.drv-row { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 8px 16px; padding: 12px 0; border-top: 1px solid var(--border); }
.drv-row strong { display: block; color: var(--text-strong); font-size: 14px; }
.drv-row small { display: block; margin-top: 2px; font-size: 12.5px; line-height: 1.4; color: var(--muted-strong); }
.drv-chips { display: flex; flex-wrap: wrap; align-content: flex-start; gap: 6px; }
.drv-chips button { min-height: 32px; padding: 0 10px; border: 1px solid transparent; border-radius: 8px; background: var(--surface-2); color: var(--text-strong); font: 600 13px/1 var(--font-sans); font-variant-numeric: tabular-nums; cursor: pointer; }
.drv-chips button span { margin-left: 3px; font-weight: 500; color: var(--muted-strong); }
.drv-chips button:hover { border-color: var(--accent); }
.drv-chips button[aria-pressed="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.drv-chips button:focus-visible, .drv-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.drv-link { min-height: 0; padding: 2px 0; border: 0; background: none; color: var(--text-strong); font: 650 13px/1.3 var(--font-sans); text-decoration: underline; text-decoration-color: var(--border-strong); text-underline-offset: 3px; cursor: pointer; }
.drv-table td { vertical-align: middle; }
.drv-table td:last-child { white-space: nowrap; }
.drv-two { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px 28px; }
@media (max-width: 900px) { .drv-card, .drv-two { grid-template-columns: minmax(0, 1fr); } .drv-row { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) { .drv-box, .drv-sec { padding: 14px; } .drv-title { font-size: 21px; } .drv-bar { grid-template-columns: 124px minmax(0, 1fr) 46px; gap: 6px; } .drv-table th, .drv-table td { padding: 8px 4px; font-size: 12.5px; } .drv-table th:first-child, .drv-table td:first-child { padding-left: 8px; } .drv-chips button { min-height: 40px; } .drv-link { min-height: 36px; } }
`;
}
