import { pagesWide } from '../../lib/site-display.mjs';

// Pages use the whole screen (2026-12-28). Loaded last, so leaving it out
// (PAGES_WIDE=0, Owner Settings) is exactly the 1,120 px column from before.
export function renderWidePagesCss() {
  if (!pagesWide()) return '';
  return `
/* === Whole-screen pages (2026-12-28) === */
@media (min-width: 1200px) {
  :root { --w-content: 2280px; --w-shell: 2380px; }
  /* Tables, grids and charts take the room; running text keeps a line the eye can follow. */
  :where(main) :where(p, .hint, dd, blockquote, details > ul > li, .brief-analog-v) { max-width: 88ch; }
  /* Drawings that scale with their box stop at the size they had before. */
  :where(main) :where(svg[viewBox][role="img"]:not([preserveAspectRatio="none"])) { max-width: 1120px; }
  /* Owner cards that set their own 1,080 px. */
  #data-archive-section, #event-desk-section, #nightly-analyst-section, #owner-settings-section, #owner-trades-section, #running-costs-section, #storylines-section { max-width: none; }
  /* Up/down streaks: the new room goes to the table, not to the side note. */
  .streaks-board:not(.is-snapped-collapsed) { grid-template-columns: minmax(0, 1fr) clamp(280px, 22%, 360px); }
  /* Market themes: a story's gauges wrap inside its card instead of running past it. */
  .narr-analytics { display: flex; flex-wrap: wrap; }
  .narr-analytics .narr-strength { flex: 1 1 170px; }
  /* The footer now reaches the corner: keep its text clear of the back-to-top button. */
  .site-footer { padding-right: 72px; }
}
`.trimEnd();
}
