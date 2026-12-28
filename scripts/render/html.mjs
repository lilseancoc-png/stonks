import { writeFileSync } from 'node:fs';
import { refreshScheduleFactory } from '../../lib/refresh-schedule.mjs';
import { GLOSSARY } from '../../lib/glossary.mjs';
import { OWNER_PAGE_IDS } from '../../lib/owner-access-policy.mjs';
import { resolve } from 'node:path';
import {
  VALID_INDUSTRY_SET,
  resolveNarrativeIndustry,
  SECTORS,
  SECTOR_ORDER,
  INDUSTRIES_BY_SECTOR,
  INDUSTRY_OF_TICKER,
  htmlEscape,
} from '../build.mjs';
import { DOC_PAGES, DOC_ORDER, DOC_THEME_OVERRIDE } from './docs.mjs';
import { contactSection } from './contact-client.mjs';
import { ownerSettingsSection } from './owner-settings-client.mjs';
import { ownerTradesSection } from './owner-trades-client.mjs';
import { runningCostsSection } from './running-costs-client.mjs';
import { dataArchiveSection } from './data-archive-client.mjs';
import { nightlyAnalystSection } from './nightly-analyst-client.mjs';
import { eventDeskSection } from './event-desk-client.mjs';
import { storylinesSection } from './storylines-client.mjs';
import { SITE_SECTIONS, SITE_HUBS, TAB_BAR_SECTIONS, TAB_BAR_OWNER_SECTION } from './site-map.mjs';
import { sectorGroupOfLabel } from '../../lib/sector-groups.mjs';
import { DISCORD_INVITE_URL, KO_FI_URL } from '../../lib/links.mjs';
import { i18nPickerHtml, i18nHeadScript } from './i18n-client.mjs';
import { shellRiskFreeRate } from '../../lib/render-risk-free-rate.mjs';
import { enginesSection } from './engines-client.mjs';
import { ownerControlsBanner, ownerControlsPanel } from './owner-controls-client.mjs';

export function ownerMarketBriefSection() {
  return `<section class="card" id="owner-market-brief-section"><header class="card-header"><h2 class="card-title">Owner Market Brief</h2><span class="card-eyebrow">Owner only</span></header><p class="hint">The public market read expanded with private research. Review conditional outcomes, suggested next steps and the evidence that could change them. Source timestamps, entry restrictions and uncertainty stay visible.</p><div id="owner-market-brief-root" aria-live="polite"></div></section>`;
}

// Reference / legal / info pages (Buyer's manual, Chart patterns, Privacy, and
// Terms) — formerly standalone .html files, now in-app tabs.
// Each is emitted as a pane carrying an empty shadow-host + an inert <template>
// of the page's own <style> (+ the shared DOC_THEME_OVERRIDE appended last, so
// the pages are re-skinned onto the app's design tokens) + markup; app.js mounts
// the template into a shadow root on first open (mountDocPane). The shadow root
// still isolates the pages' layout CSS from the app's global stylesheet.
// Source: scripts/render/docs.mjs.
function docPanesHtml() {
  return DOC_ORDER.map((key) => {
    const d = DOC_PAGES[key];
    if (!d) return '';
    return `<div class="page-pane doc-pane" id="page-pane-${key}" role="region" aria-labelledby="page-tab-${key}" hidden>` +
      `<div class="doc-host" data-doc="${key}"></div>` +
      `<template data-doc-tpl="${key}"><style>${d.style}${DOC_THEME_OVERRIDE}</style>${d.body}</template>` +
      `</div>`;
  }).join('\n  ');
}

// Sidebar navigation glyphs — one hand-picked 24×24 stroke icon per
// destination (feather/lucide vocabulary, drawn with currentColor so the
// stylesheet owns all tinting). Stored as bare path data; sideNavItem()
// wraps each in the shared <svg class="pt-ico"> shell.
const SIDE_NAV_ICONS = {
  'update-checker': '<path d="M4 4h16v16H4zM7 12h3l2-5 2 10 2-5h2"/>',
  'owner-settings': '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  'sports-nba': '<circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5v19"/><path d="M5.3 5.3c2.6 2.4 2.6 11 0 13.4M18.7 5.3c-2.6 2.4-2.6 11 0 13.4"/>',
  'sports-nfl': '<path d="M20.5 3.5c-6-1-12.6.9-15.7 4S2.5 17.5 3.5 20.5c3 1 10-.2 13.2-3.3s4.8-9.7 3.8-13.7z"/><path d="m9 15 6-6M10.5 10.5l3 3M12.5 8.5l3 3M8.5 12.5l3 3"/>',
  'sports-mlb': '<circle cx="12" cy="12" r="9.5"/><path d="M6.2 4.6c2.3 2.2 2.3 12.6 0 14.8M17.8 4.6c-2.3 2.2-2.3 12.6 0 14.8"/><path d="m7.6 8 1.6-.4M7.9 12h1.6M7.6 16l1.6.4M16.4 8l-1.6-.4M16.1 12h-1.6M16.4 16l-1.6.4"/>',
  'sports-soccer': '<circle cx="12" cy="12" r="9.5"/><path d="m12 7.5 4.3 3.1-1.6 5h-5.4l-1.6-5z"/><path d="M12 2.5v5M16.3 10.6l4.6-1.4M14.7 15.6l2.8 4M9.3 15.6l-2.8 4M7.7 10.6 3.1 9.2"/>',
  'sports-pick-builder': '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/><path d="m15 16 1.5 1.5L19 15"/>',
  'mission-control': '<rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/>',
  'owner-market-brief': '<path d="M4 3h16v18H4zM8 7h8M8 11h8M8 15h4"/>',
  'nightly-analyst': '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/><path d="M15 3.5v3M13.5 5h3"/>',
  'pending-buyouts': '<rect x="2" y="5" width="8" height="14" rx="2"/><rect x="14" y="5" width="8" height="14" rx="2"/><path d="M7 12h10m-3-3 3 3-3 3"/>',
  home: '<path d="m3 9.8 9-7.3 9 7.3V20a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 20Z"/><path d="M9.5 21.5V14h5v7.5"/>',
  brief: '<path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-4 0V6"/><path d="M18 14h-8M15 18h-5"/><path d="M10 6h8v4h-8V6Z"/>',
  news: '<path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1"/>',
  tickers: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  narratives: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  market: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  risk: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="m12 16 4.2-6"/><circle cx="12" cy="16" r="1.2"/>',
  'forced-liquidation': '<path d="M4 4v16h16M7 7l5 4 3-2 5 7M16 16h4v-4"/><path d="M7 16h5"/>',
  'unified-signal-engine': '<path d="M3 6h5l4 6-4 6H3M21 6h-5l-4 6 4 6h5"/><circle cx="12" cy="12" r="2"/>',
  picks: '<path d="m12 2.5 2.9 5.9 6.5 1-4.7 4.5 1.1 6.4L12 17.3l-5.8 3 1.1-6.4-4.7-4.5 6.5-1z"/>',
  leaps: '<path d="M4 16.5c3.2-.8 5.2-5.2 7.2-5.2 2.2 0 2.6 3.4 5.2 2.6"/><path d="m14.2 11.2 4.6 2.7-4.2 3.2"/>',
  stocks: '<path d="M3.5 20.5v-17"/><path d="M3.5 20.5h17"/><path d="m6.5 15.5 4-4.5 3 2.5 4.5-6"/><path d="M14.5 7.5H18V11"/>',
  rotation: '<path d="M20 7h-5V2"/><path d="M4 17h5v5"/><path d="M19 12a7 7 0 0 0-12-4.9L5 9"/><path d="M5 12a7 7 0 0 0 12 4.9L19 15"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="17" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 10.5h18"/>',
  'index-cal': '<rect x="3" y="4.5" width="18" height="17" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 10.5h18M8 15h.01M12 15h.01M16 15h.01"/>',
  'pattern-lab': '<path d="M4 16.5 8.5 12l3 3 5-6"/><path d="M4 19.5h16"/><circle cx="17.5" cy="6.5" r="2"/>',
  earnings: '<rect x="3" y="4.5" width="18" height="17" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 10.5h18"/><path d="m6.5 17.5 3-3.5 2.5 2 4-4.5"/><path d="M13.5 11.5H16V14"/>',
  calls: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.9 8.9 0 0 1-3.9-.9L3 20l1-4.9a8.4 8.4 0 0 1-1-4A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5Z"/><path d="M8 10.5h8M8 14h5"/>',
  engines: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><path d="m14 18 2.5-3 2 1.5 2.5-3.5"/>',
  'open-picks': '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  'running-costs': '<circle cx="12" cy="12" r="9.5"/><path d="M15 8.5c-.6-.9-1.7-1.5-3-1.5-1.9 0-3 1-3 2.3 0 3.2 6 1.7 6 4.9 0 1.3-1.2 2.3-3 2.3-1.4 0-2.6-.6-3.2-1.6M12 5.5V7M12 17v1.5"/>',
  'data-archive': '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/><path d="M4 11.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  'my-trades': '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  track: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14.5 2 2 4-4.5"/>',
  heatmap: '<rect x="3" y="3" width="7.5" height="7.5" rx="1"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1"/>',
  flow: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  volume: '<path d="M6 20v-5M12 20V9M18 20V4"/>',
  oi: '<path d="m12 3 10 5.5L12 14 2 8.5Z"/><path d="m2 14.5 10 5.5 10-5.5"/>',
  streaks: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  'iv-trend': '<path d="m3 17.5 6-6 4 4 8-8.5"/><path d="M14.5 7h6.5v6.5"/>',
  'ma-tracker': '<path d="M3.5 19.5h17"/><path d="M3.5 4.5v15"/><path d="m6 15 4-4 3 2 5-6"/><path d="M6 9.5h12"/>',
  spillover: '<circle cx="12" cy="12" r="2.5"/><path d="M12 5.5a6.5 6.5 0 0 1 6.5 6.5"/><path d="M12 2a10 10 0 0 1 10 10"/>',
  quant: '<path d="M18 6.5V4H6l6.5 8L6 20h12v-2.5"/>',
  'valuation-lab': '<path d="M12 3v18"/><path d="M5 7h14"/><path d="M5 7l-3 6a3 3 0 0 0 6 0z"/><path d="M19 7l-3 6a3 3 0 0 0 6 0z"/><path d="M8 21h8"/>',
  'stock-drivers': '<path d="M4 20V4"/><path d="M4 6h9"/><path d="M4 12h15"/><path d="M4 18h6"/>',
  'quant-labs': '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/><path d="M7.5 15h9"/>',
  'historical-data': '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  'party-tracker': '<path d="M4 20h16M6 20V9M10 20V9M14 20V9M18 20V9M3 9h18M12 3l8 6H4z"/>',
  'earnings-forecast': '<path d="M4 20V4M4 20h16M8 15l4-5 4 2 4-7"/><path d="M16 5h4v4"/>',
  levetf: '<path d="M3.5 20.5v-17"/><path d="M3.5 20.5h17"/><path d="m6 16.5 3.5-4 2.5 2 4-5.5"/><path d="m11.5 6.5 3-3 3 3"/><path d="M14.5 3.5v7"/>',
  overnight: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  'fear-greed': '<path d="m12 14.5 3.5-3.5"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  'bonds-usd': '<path d="M12 2.5v19M16.5 5.5H10a3 3 0 0 0 0 6h4a3 3 0 0 1 0 6H7"/>',
  'ai-capex': '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 2.5V5M15 2.5V5M9 19v2.5M15 19v2.5M2.5 9H5M2.5 15H5M19 9h2.5M19 15h2.5"/>',
  'ram-prices': '<rect x="2.5" y="6.5" width="19" height="9" rx="1.5"/><path d="M6 15.5v3M10 15.5v3M14 15.5v3M18 15.5v3"/><path d="M6.5 10v2M12 10v2M17.5 10v2"/>',
  'accelerator-prices': '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9zM9 2.5V5M15 2.5V5M9 19v2.5M15 19v2.5M2.5 9H5M2.5 15H5M19 9h2.5M19 15h2.5"/><path d="m10.5 13 1.3-3 1.2 2 1.5-1"/>',
  'central-bank-gold': '<circle cx="12" cy="12" r="8.5"/><path d="M9 8.5h6M8.5 12h7M10 15.5h4"/><path d="M12 3.5v17"/>',
  'search-interest': '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/><path d="M7.5 12.5 10 10l2 1.8 3-4"/>',
  'capital-raises': '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  'bottom-tracker': '<path d="M3 16.5c2.2 0 3.2-7 5.5-7s2.8 8 5.2 8 2.6-6 4.8-6 2.5 3 2.5 3"/><path d="M3 20h18"/>',
  commodities: '<path d="M3 20.5c0-6 3.5-9.5 9-9.5s9 3.5 9 9.5"/><path d="M12 11V3.5"/><path d="M12 3.5c2.5 0 4.5 1.5 5 3.5-2.5.5-4.5-.5-5-3.5zM12 3.5c-2.5 0-4.5 1.5-5 3.5 2.5.5 4.5-.5 5-3.5z"/>',
  f13: '<path d="M14 2.5H6.5A1.5 1.5 0 0 0 5 4v16a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 20V7.5z"/><path d="M14 2.5v5h5"/><path d="M9 13h6M9 17h6"/>',
  stock: '<path d="M3.5 3.5v17h17"/><path d="m7 15 3.5-4.5 3 2.5 4.5-6"/><circle cx="18" cy="7" r="1.6"/>',
  grade: '<circle cx="12" cy="8.5" r="5.5"/><path d="m8.8 13.2-1.3 8 4.5-2.7 4.5 2.7-1.3-8"/>',
  compare: '<rect x="3" y="3.5" width="18" height="17" rx="2"/><path d="M12 3.5v17"/>',
  strategies: '<circle cx="12" cy="12" r="9.5"/><path d="m15.8 8.2-2 5.6-5.6 2 2-5.6z"/>',
  cheatsheet: '<path d="M2.5 4.5H8a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2.5zM21.5 4.5H16a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h6.5z"/>',
  'chart-patterns': '<path d="M3.5 3.5v17h17"/><path d="m7.5 14 3.5-4 3 3 5-6.5"/>',
  timeline: '<circle cx="12" cy="12" r="9.5"/><path d="M12 6.5V12l3.5 2"/>',
  contact: '<path d="M4 5.5h16a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H9l-4.5 3v-3H4A1.5 1.5 0 0 1 2.5 17V7A1.5 1.5 0 0 1 4 5.5z"/><path d="M7 10h10M7 13.5h6"/>',
  glossary: '<path d="M4 4.5h11a3 3 0 0 1 3 3v12.5H7a3 3 0 0 1-3-3z"/><path d="M4 17a3 3 0 0 1 3-3h11"/><path d="M8.5 8.5h6M8.5 11h4"/>',
  'market-map': '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/>',
  crowd: '<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M14 14.5c.6-.3 1.3-.5 2-.5 3.3 0 6 2.7 6 6"/>',
  'ai-disruption': '<path d="M12 2.5l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 7.8l5-.7z"/><path d="M4 21h16"/>',
  'prediction-markets': '<path d="M3 20h18"/><path d="M6 16v-4M10 16V8M14 16v-6M18 16V5"/><circle cx="18" cy="4" r="1.5"/>',
  'history-rhymes': '<path d="M2.5 19.5h19"/><path d="M3 16c2.5-1 3.5-6 6-8.5 1.5 3 2.5 5 4.5 5.5 2-3 3-7.5 5-9.5 1 4.5 1.5 9 2.5 12.5"/><path d="M5 19.5v-2M9 19.5v-3M13 19.5v-2M17 19.5v-4"/>',
  'whats-changed': '<path d="M4 7h11l-3-3M20 17H9l3 3"/><circle cx="18.5" cy="7" r="1.5"/><circle cx="5.5" cy="17" r="1.5"/>',
  'past-day': '<path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/><path d="M8.5 15.5h7M8.5 12h7M8.5 8.5h4"/>',
  'earnings-week': '<rect x="3" y="4.5" width="18" height="16.5" rx="2"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4"/><path d="M7 14h2v4H7zM11 12.5h2V18h-2zM15 15h2v3h-2z"/>',
  privacy: '<path d="M12 21.5s7.5-3.7 7.5-9.5V5.5L12 2.5l-7.5 3V12c0 5.8 7.5 9.5 7.5 9.5z"/>',
  terms: '<path d="M12 3v18M7 21h10"/><path d="M4 7h2.5c1.8 0 3.8-.7 5.5-1.7C13.7 6.3 15.7 7 17.5 7H20"/><path d="m6.5 7-2.8 6.7c.8.6 1.8.9 2.8.9s2-.3 2.8-.9zM17.5 7l-2.8 6.7c.8.6 1.8.9 2.8.9s2-.3 2.8-.9z"/>',
};

// One sidebar destination. Keeps the exact id / data-page-tab / aria-controls
// wiring the app JS, cmd-K palette, premium lock marker and role-hidden tab
// removal all key off — only the inner structure (icon + label span) is new.
// `label` is trusted static HTML (entities like &amp; allowed).
// `navHidden` keeps the button in the DOM (selectTab, cmd-K targeting, and
// every "open X in the Grade tab" link work through [data-page-tab] buttons)
// but hides it from the visible sidebar — used for destination-only panes
// like Grade a ticker, reached by clicking a ticker anywhere on the site.
// `hub` / `hubRole`: a merged page (site-map.mjs SITE_HUBS). The first page
// of a hub is its one visible sidebar entry, labelled with the hub name; the
// other pages keep their buttons (links, pins and the Owner gate key off them)
// but stay out of the visible sidebar, and open as tabs under the hub title.
function sideNavItem(id, label, { selected = false, navHidden = false, alias = '', hub = '', hubRole = '' } = {}) {
  const icon = SIDE_NAV_ICONS[id] || '';
  const hubAttrs = hub ? ` data-hub="${hub}"${hubRole === 'lead' ? ' data-hub-lead="1"' : ' data-hub-member="1"'}` : '';
  return `<button type="button" class="page-tab" data-page-tab="${id}"${selected ? ' aria-current="page"' : ''} aria-controls="page-pane-${id}" id="page-tab-${id}"${navHidden ? ' data-nav-hidden="1"' : ''}${hubAttrs}${alias ? ` data-nav-alias="${htmlEscape(alias)}"` : ''}><svg class="pt-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><span class="pt-label">${label}</span></button>`;
}

// The sidebar, rendered from the shared site map (site-map.mjs). Each group
// is a native <details> with a one-line description; the Owner group stays
// hidden until the Owner session resolves (data-role-group). `alias` rides
// along as data-nav-alias so the sidebar filter still finds a page by its
// older or more technical name.
function sideNavGroupsHtml() {
  return SITE_SECTIONS.map((sec) => {
    const role = sec.owner ? ' data-role-group="owner"' : '';
    const leads = new Set();
    const items = sec.items.map((it) => {
      if (!it.hub) return sideNavItem(it.id, htmlEscape(it.label), {
        selected: it.id === 'home', navHidden: !!it.navHidden, alias: it.alias || '',
      });
      const lead = !leads.has(it.hub);
      leads.add(it.hub);
      if (!lead) return sideNavItem(it.id, htmlEscape(it.label), { alias: it.alias || '', hub: it.hub, hubRole: 'member' });
      // The hub entry is searchable by every page inside it.
      const all = sec.items.filter((m) => m.hub === it.hub).map((m) => [m.label, m.alias || ''].join(' ')).join(' ');
      return sideNavItem(it.id, htmlEscape(SITE_HUBS[it.hub].label), { alias: all.trim(), hub: it.hub, hubRole: 'lead' });
    }).join('\n      ');
    return `<details class="side-nav-group" data-nav-group="${sec.id}"${role} open${sec.owner ? ' hidden' : ''}>
    <summary class="side-nav-group-label">${htmlEscape(sec.label)}</summary>
    <div class="side-nav-group-items">
      ${items}
    </div>
  </details>`;
  }).join('\n  ');
}

const TAB_BAR_ICONS = {
  today: '<path d="M3.5 11.5 12 4l8.5 7.5"/><path d="M5.5 10v10h13V10"/>',
  stocks: '<path d="M3.5 20.5h17"/><path d="m4.5 15 5-5 4 3.5 6-7"/>',
  market: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5S9.5 6.1 12 3.5z"/>',
  options: '<path d="M13 2.5 4.5 13.5h6l-1 8 8.5-11h-6z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  trades: '<path d="M7 3.5v17M17 3.5v17"/><rect x="4.5" y="7.5" width="5" height="8" rx="1"/><rect x="14.5" y="5.5" width="5" height="9" rx="1"/>',
};
function phoneTabBarHtml() {
  const ico = (k) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TAB_BAR_ICONS[k]}</svg>`;
  const secs = TAB_BAR_SECTIONS.map((id) => SITE_SECTIONS.find((s) => s.id === id)).filter(Boolean);
  // The Owner trade pages get their own button, hidden until the Owner
  // sign-in check passes (app.js shows it), so public visitors never see it.
  const own = SITE_SECTIONS.find((s) => s.id === TAB_BAR_OWNER_SECTION && s.owner);
  return secs.map((s) => `<button type="button" class="phone-tab" data-tabbar-section="${s.id}">${ico(s.id)}<span>${htmlEscape(s.short)}</span></button>`).join('')
    + (own ? `<button type="button" class="phone-tab" data-tabbar-section="${own.id}" data-tabbar-owner hidden>${ico('trades')}<span>${htmlEscape(own.short)}</span></button>` : '')
    + `<button type="button" class="phone-tab" data-tabbar-search="1">${ico('search')}<span>Search</span></button>`;
}

// Collapsible explainer — keeps the full descriptive text on the page (nothing
// is removed) but defaults it CLOSED so each tab is faster to scan, on small
// screens especially. The user clicks the summary to read the methodology.
// Reuses the established <details> disclosure pattern (cf. .picks-howto /
// .bonds-primer). `body` is trusted static HTML (one or more <p>…</p>).
// The measured intraday volume curve the flow scan wrote (lib/volume-flags.mjs),
// so the browser's live relative-volume read uses the same pace as the scan.
// A meta that already carries curveKnots (even null, the switch is off) wins.
function volumeCurveKnotsOf(volumeFlags) {
  if (!volumeFlags) return null;
  if (Object.prototype.hasOwnProperty.call(volumeFlags, "curveKnots")) {
    return Array.isArray(volumeFlags.curveKnots) ? volumeFlags.curveKnots : null;
  }
  const curve = volumeFlags.curve;
  return curve?.mode === "measured" && Array.isArray(curve.knots) ? curve.knots : null;
}

function infoNote(summary, body) {
  return `<details class="info-note">
      <summary>${summary}</summary>
      <div class="info-note-body">${body}</div>
    </details>`;
}

// Section helpers — relocated from scripts/build.mjs.
// Each returns the static HTML for one tab pane; renderHtml below stitches
// them together. htmlEscape is the only external dep.
function tickersSection({ symbols, sectors, industries }) {
  const sorted = symbols.slice().sort();
  const optionCards = sorted.map((sym) => {
    const sec = sectors[sym] || "";
    const ind = industries[sym] || "";
    const grp = sectorGroupOfLabel(sec) || "";
    // One label per card: the industry when known ("Semiconductors"), else
    // the sector. "SEMIS · SEMICONDUCTORS" said the same thing twice.
    const subtitle = ind || sec;
    return `<a class="ticker-card" href="?s=${encodeURIComponent(sym)}" data-ticker="${htmlEscape(sym)}" data-sector="${htmlEscape(sec)}" data-sector-group="${htmlEscape(grp)}" data-industry="${htmlEscape(ind)}">
      <span class="ticker-card-head">
        <span class="ticker-sym">${htmlEscape(sym)}</span>
        <span class="ticker-grade" data-grade-for="${htmlEscape(sym)}" hidden></span>
      </span>
      <span class="ticker-name" data-name-for="${htmlEscape(sym)}"></span>
      <span class="ticker-card-row">
        <span class="ticker-spot" data-spot-for="${htmlEscape(sym)}"></span>
        <span class="ticker-chg" data-chg-for="${htmlEscape(sym)}" hidden></span>
      </span>
      ${subtitle ? `<span class="ticker-sector">${htmlEscape(subtitle)}</span>` : ""}
    </a>`;
  }).join("");
  // VIX is a tracked market gauge, not an option-chain symbol. Keep it out of
  // the grader manifest/build loop, but give it a first-class directory card
  // whose live value comes from the fixed-symbol /api/macro-live endpoint.
  const trackerCards = `<div class="ticker-card ticker-card-tracker" data-ticker="^VIX" data-sector="Market gauge" data-sector-group="Market gauge" data-industry="Volatility" data-tracker-only="vix" aria-label="VIX market gauge">
      <span class="ticker-card-head">
        <span class="ticker-sym">VIX</span>
        <span class="ticker-tracker-badge">market gauge</span>
      </span>
      <span class="ticker-card-row">
        <span class="ticker-spot" data-spot-for="^VIX"></span>
        <span class="ticker-chg" data-chg-for="^VIX" hidden></span>
      </span>
      <span class="ticker-sector">Market gauge · Volatility</span>
    </div>`;
  const cards = trackerCards + optionCards;
  const totalSymbols = sorted.length + 1;
  // The filter lists the BROAD sector groups (lib/sector-groups.mjs), so the
  // menu stays short and no entry holds a single stock; each card keeps its
  // fine label in its subtitle, its table column and the search text. Sorted by
  // occurrence count so the densest groups come first — matches how the user
  // is likely to scan.
  const sectorCounts = {};
  sorted.forEach((sym) => { const sec = sectorGroupOfLabel(sectors[sym]) || ""; if (sec) sectorCounts[sec] = (sectorCounts[sec] || 0) + 1; });
  const sectorOptions = Object.keys(sectorCounts)
    .sort((a, b) => sectorCounts[b] - sectorCounts[a])
    .map((sec) => `<option value="${htmlEscape(sec)}">${htmlEscape(sec)} (${sectorCounts[sec]})</option>`)
    .join("");
  return `<section class="card" id="tickers-section">
    <header class="card-header">
      <h2 class="card-title">All stocks</h2>
      <span class="card-eyebrow"><span id="tickers-visible-count">${totalSymbols}</span> / ${totalSymbols} symbols</span>
      <span class="tab-live-state" id="tickers-live-state" aria-live="polite"></span>
    </header>
    <p class="hint" data-owner-only>Search the universe, rank its strongest directional grades, then separate thesis strength from entry timing. Stocks and ETFs open the full contract grader; market gauges such as VIX open the market-tape view.</p>
    <p class="hint" data-public-only>Search the tracked stocks and ETFs by ticker, sector or industry. Compare their prices, returns, market value and trading volume.</p>
    <div class="tickers-model-summary" id="tickers-model-summary" hidden aria-live="polite"></div>
    <div class="tickers-controls">
      <label class="tickers-field tickers-search-wrap">
        <span class="tickers-field-label">Find</span>
        <input type="search" id="tickers-search" class="tickers-search" placeholder="Ticker, sector, industry…" autocomplete="off" aria-label="Search tickers, sectors, or industries" />
      </label>
      <label class="tickers-field">
        <span class="tickers-field-label">Sector</span>
        <select id="tickers-sector" class="tickers-select" aria-label="Filter tickers by sector">
          <option value="">All sectors (${totalSymbols})</option>
          <option value="Market gauge">Market gauge (1)</option>
          ${sectorOptions}
        </select>
      </label>
      <label class="tickers-field">
        <span class="tickers-field-label">Sort</span>
        <select id="tickers-sort" class="tickers-select" aria-label="Sort ticker directory">
          <option value="conviction">Strongest conviction</option>
          <option value="ready">Entry-ready first</option>
          <option value="score">Grade score (bullish first)</option>
          <option value="move1d">Day move</option>
          <option value="move1m">1-month move</option>
          <option value="mcap">Market cap</option>
          <option value="sector">Sector</option>
          <option value="alpha">Ticker A → Z</option>
        </select>
      </label>
      <button type="button" class="tickers-ready" id="tickers-ready" aria-pressed="false" disabled>Entry ready only</button>
    </div>
    <p class="tickers-model-note" id="tickers-model-note">Loading model grades…</p>
    <div class="tickers-grid" id="tickers-grid">${cards}</div>
    <div class="tickers-table" id="tickers-table" hidden></div>
    <div class="tickers-scatter" id="tickers-scatter" hidden>
      <div class="sc-controls">
        <label>Across <select id="tickers-sc-x" aria-label="Scatter horizontal axis">
          <option value="score">Grade score</option><option value="move1d">Day move</option><option value="move1m">1-month move</option><option value="mcap">Market cap</option>
        </select></label>
        <label>Up <select id="tickers-sc-y" aria-label="Scatter vertical axis">
          <option value="move1m">1-month move</option><option value="move1d">Day move</option><option value="score">Grade score</option><option value="mcap">Market cap</option>
        </select></label>
        <span class="sc-legend"><i class="sc-key call"></i>Call lean <i class="sc-key put"></i>Put lean <i class="sc-key neutral"></i>No trade</span>
      </div>
      <div id="tickers-sc-chart" class="sc-host"></div>
      <p class="hint sc-hint" data-owner-only>Each dot is one ticker that matches the filters above. Hover or tap for its numbers; click a dot to open it in Grade a ticker.</p>
      <p class="hint sc-hint" data-public-only>Each dot is one ticker that matches the filters above. Hover or tap for its numbers.</p>
    </div>
    <div class="tickers-empty" id="tickers-empty" hidden>
      <span>No tickers match the current search + sector filter.</span>
      <button type="button" class="tickers-empty-reset" id="tickers-empty-reset">Clear filters</button>
    </div>
  </section>`;
}

function narrativesSection() {
  // Card chrome only — the sector tab strip, industry rows and narrative
  // cards are rendered client-side from the inline manifest in app.js so we
  // don't have to escape narrative text through Node's template literal.
  return `<section class="card" id="narratives-section">
    <header class="card-header">
      <h2 class="card-title">Active market narratives</h2>
      <span class="card-eyebrow" id="narratives-count" aria-live="polite"></span>
    </header>
    <div data-owner-only>${infoNote('How to use a market narrative', `<p>A narrative tells you <em>where to look</em>, not when to enter. Start with the trade posture and its first invalidation check, then confirm the individual ticker in the Grade tab before risking capital. Sector and story cards keep lifecycle, fundamentals-vs-hype, bull/base/bear scenarios, industry grades, and source evidence under expandable detail so the decision state stays visible first.</p>`)}</div>
    <div id="narratives-pulse" class="narr-pulse" hidden></div>
    <div id="narratives-tabs" class="narr-tabs" role="tablist" aria-label="Market sectors"></div>
    <div id="narratives-panel" class="narr-panel" role="tabpanel"></div>
    <div id="narratives-empty" class="narr-empty" hidden>No narratives recorded for this build.</div>
    <div id="narratives-ended" class="narr-ended"></div>
    <div id="narratives-macro" class="narr-macro"></div>
    <section id="book-narr-board" class="book-view" hidden></section>
  </section>`;
}

function marketAnalysisSection() {
  // Skeleton chrome only — the Market analysis tab is the risk-on / risk-off
  // home: the live market-tape regime read (chip + expandable panel), the
  // cross-asset barometer, the regime history calendar, plus the free tools
  // that used to ride the Top Picks tab (grade-any-ticker search, the
  // held-position checker). The actual picks roster lives on the separate,
  // role-gated Top Picks tab. The regime widgets keep their historical
  // `picks-*` element ids — renderMacroTape()/renderRiskBarometer()/
  // renderRegimeHistory() in app.js target these ids, and the CSS keys off
  // the same classes; only their host pane moved.
  return `<section class="card" id="market-section">
    <header class="card-header">
      <h2 class="card-title">Market analysis</h2>
      <span class="card-eyebrow" id="market-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to read market labels', `<p>The regime describes a weighted set of current market observations. <b>Neutral</b> means usable evidence is mixed; <b>insufficient data</b> means core evidence is missing or stale. Check coverage, observation dates and opposing contributions before using the label. Forward scenarios below are unvalidated relative risk weights, not calibrated probabilities or point forecasts.</p>`)}
    <p class="hint">Start with the market posture, its drivers and what would change the stance. The combined desk read is on Risk analysis. Expand the scenario and source details as needed. Check a contract you hold on Open picks.</p>
    <div id="market-load-status" class="market-load-status" hidden></div>
    <div id="market-desk-strip" class="desk-strip-host" hidden aria-live="polite"></div>
    <div id="market-action" class="market-action" hidden aria-live="polite"></div>
    <div id="picks-regime-drift" class="picks-regime-drift" hidden aria-live="polite"></div>
    <div id="picks-barometer" class="picks-barometer" hidden></div>
    <div id="picks-tape" class="picks-tape" hidden></div>
    <details class="market-secondary"><summary>Premarket follow-through</summary><div id="market-premarket-movers" class="market-movers" hidden></div></details>
    <details class="market-secondary"><summary>Cycle clock</summary><p class="hint">Growth against inflation, one dot per month end for the past year, from the macro read the Top Picks grader sees.</p><div id="market-cycle-clock" class="market-cycle-clock" hidden></div></details>
    <details class="market-secondary"><summary>Forward scenarios and sensitivity tools</summary><p class="hint">Build-time scenario context. These unvalidated weights do not refresh with each quote check.</p><div id="market-scenario-engine" class="market-scenario-engine" hidden></div></details>
    <div id="picks-regime-hist" class="picks-regime-hist" hidden></div>
    <div id="market-webull" data-wb="market" hidden></div>
    <div class="picks-search" role="search">
      <label class="picks-search-label" for="picks-search-input">Grade any ticker</label>
      <div class="combo picks-search-combo" id="picks-search-combo">
        <input type="text" id="picks-search-input" role="combobox"
               aria-expanded="false" aria-controls="picks-search-listbox"
               aria-autocomplete="list"
               aria-label="Search any tracked ticker to see its 4-pillar grade and conviction"
               placeholder="Search a symbol or sector — e.g. AAPL, NVDA, Energy…"
               autocomplete="off" spellcheck="false">
        <button type="button" class="combo-clear" id="picks-search-clear" aria-label="Clear" tabindex="-1">&times;</button>
        <ul id="picks-search-listbox" role="listbox" hidden></ul>
      </div>
      <p class="picks-search-hint">See the full 4-pillar grade &amp; conviction for any of the tracked tickers &mdash; not just today&rsquo;s top picks.</p>
    </div>
  </section>`;
}

function riskAnalysisSection() {
  return `<section class="card" id="risk-section">
    <header class="card-header">
      <h2 class="card-title">Risk analysis</h2>
      <span class="card-eyebrow" id="risk-eyebrow" aria-live="polite">Seven desks, one position</span>
    </header>
    ${infoNote('How to read a disagreement', `<p>Each desk measures a different layer. <b>Market analysis</b> is the cross-asset regime. <b>Fear &amp; Greed</b> is slow sentiment. <b>Daily index moves</b> show the month's path. <b>Heatmap</b>, <b>volume</b>, and <b>overnight markets</b> are today's tape. <b>Gamma</b> says whether the next move is more likely to be pinned or extended. A severe label and a neutral label can both be true. This page explains the gap. It does not average them into a new score or change position limits.</p>`)}
    <div id="risk-stack" class="risk-stack" aria-live="polite"></div>
    <div id="risk-odds" hidden></div>
    <div id="risk-rhymes" hidden></div>
    <div id="risk-horizons" hidden></div>
  </section>`;
}

export function topPicksSection() {
  // Skeleton chrome only — renderPicks() in app.js fetches data/picks.json
  // lazily on first tab activation and fills these containers in. Card body is
  // intentionally a list of cards rather than a table so each pick can carry
  // its own signal breakdown. ROLE-GATED like Track Record: the tab is hidden
  // (nav button + pane removed at boot) for anyone without the Top Picks
  // Discord role, and api/data 401s picks.json/picks-open.json without it.
  // The market-tape / barometer / regime widgets moved to marketAnalysisSection().
  return `<section class="card" id="picks-section">
    <header class="card-header">
      <div class="picks-heading"><span class="picks-kicker">Options research</span><h2 class="card-title">Top options picks</h2><p class="picks-intro">Review the thesis, check the entry, then inspect the contract.</p></div>
      <span class="card-eyebrow" id="picks-eyebrow" aria-live="polite"></span>
      <span class="tab-live-state" id="picks-live-state" aria-live="polite"></span>
      <button type="button" id="picks-export-csv" class="csv-export-btn" title="Download picks as CSV">Export CSV</button>
    </header>
    <div class="picks-status-row">
    <div id="picks-market-note" class="picks-market-note" role="status" aria-live="polite" hidden></div>
    ${ownerControlsBanner('picks')}
    <div id="picks-mode" class="picks-mode" hidden></div>
    </div>
    <div id="picks-market-evidence"></div>
    <div id="picks-live-board" class="picks-live-board" hidden></div>
    <div id="picks-listview" class="picks-listview">
    <details class="picks-howto">
      <summary>How to read these picks <span class="picks-howto-cue" aria-hidden="true">+</span></summary>
      <div class="picks-howto-body">
        <p>Each Top Pick answers three questions. <b>Stock conviction</b> is the directional case from Fundamentals, Technicals, Mechanicals and Narrative. <b>Market trade score</b> applies option cost and one market multiplier before ranking. <b>Entry confirmation</b> checks timing, events, structure and executable option economics. A strong stock case can therefore remain visible while its trade waits. The roster can contain fewer than six recommendations, including zero.</p>
        <p>The market multiplier uses the existing Risk-on, Neutral, Fragile, Risk-off and Severe risk-off labels, with a bounded adjustment for independent confirmation and deterioration. Overseas markets, bonds, credit and the other market inputs contribute through this assessment. Overlapping panels do not count as independent votes. Stock and market review times appear separately on the cards. Fresh evidence can suspend a new entry; a fresh published stock and contract review is required to clear a confirmed hold. The Track record's <b>Market policy</b> view compares the previous policy, market labels alone and the combined policy using frozen prospective evidence. These starting settings have not demonstrated a validated forward edge.</p>
        <p><b>Fundamentals.</b> Earnings surprise, EPS/revenue growth, analyst targets and rating changes, valuation versus sector, guidance, major contracts, capital raises/dilution and free cash flow answer: <i>is the business getting better or worse?</i> In-line guidance earns only +1, an analyst target needs 20% upside to count, and a won or lost contract stops counting once no deal headline from the last 30 days backs it. The forward trajectory badge is shown as context but no longer adds points. A bounded <b>CapEx quality</b> read (&minus;2&hellip;+1) compares sequential and year-over-year CapEx/Sales &mdash; or CapEx/Operating Cash Flow only when OCF is positive &mdash; with the company&rsquo;s own history and eligible sector peers. Scoring needs at least five aligned quarters and a latest quarter no more than 200 days old; thin or stale history is unavailable and neutral. Unsupported acceleration is a warning; a modest positive requires sourced growth confirmation plus improving capital efficiency. Missing backlog or true ROIC evidence stays explicitly unavailable rather than being inferred from headlines, generic guidance, ROA or ROE.</p>
        <p><b>Technicals.</b> RSI movement and reversal-confirmed extremes (oversold-and-turning +2, overbought-and-turning only &minus;1), MACD, the moving-average stack, streaks, confirmed support/resistance breaks, and 52-week position describe the chart. Price/volume dislocation is <b>one capped standardized-move family</b>: 5-, 10- and 20-session return z-scores plus volume z, interpreted with ATR distance and Bollinger location. Trend-aligned expansion may confirm continuation only when the latest confirmed bar and its volume agree; conflicting extreme horizons fail neutral. An unsupported upside extreme feeds exhaustion; a downside extreme earns mean-reversion credit only after support holds on drying volume. <b>Unsigned raw relative volume never earns or loses a Technicals point.</b></p>
        <p><b>Mechanicals.</b> Unusual options flow, open-interest call/put skew, current FINRA short interest and <b>direction-signed</b> unusual underlying volume ask what positioning and participation are doing. Put-side flow and open interest need a clearer skew (call/put at or under 0.5) to read bearish, because puts are often hedges; heavy short interest only reads as a squeeze when shorts are covering and the price is rising. A volume spike can support the move&rsquo;s actual direction here; raw volume by itself is never automatically bullish.</p>
        <p><b>Narrative.</b> AI-read recent-news catalysts (good +2 / bad -3), an active sector tailwind/headwind (&plusmn;2, faded by lifecycle), and current social sentiment (&plusmn;1) describe the story driving the name. Systemic tape inputs are handled by the regime overlay instead of being restacked as ticker-level Narrative points.</p>
        <p><b>IV Cost (&minus;2&hellip;+1).</b> Uses the site&rsquo;s one &ldquo;are the options expensive?&rdquo; rule, shared with Top Picks, the Strategy builder and Trending IV. Today&rsquo;s ATM ~30-day IV is ranked inside the name&rsquo;s own saved history. <b>Cheap</b> (bottom fifth) adds 1 point. <b>Rich</b> (top fifth <i>and</i> above the stock&rsquo;s 30-day realized volatility) costs 2 points; <b>Very rich</b> (top tenth, same realized check) costs the same 2 points here and is the only band where Top Picks sells a credit spread. A high percentile while IV is at or below realized volatility counts as Normal, because the options are only keeping up with the stock&rsquo;s actual moves. Expensive premium reduces call and put conviction equally, cheap premium adds less, and the adjustment cannot flip the side. A materially inverted front end adds only a small &minus;0.5 penalty when unexplained; an earnings or scheduled-macro event that explains the inversion owns that risk, so it is not counted twice. Earnings inside 14 days is shown as a tag and never changes the band.</p>
        <p><b>Entry timing (execution-only, &minus;8 &hellip; +2).</b> Asset quality aside, <i>is now a good moment?</i> One aligned confirmed-daily OHLCV series feeds five component groups: extension/exhaustion, pullback/setup quality, momentum confirmation, event proximity, and structure/payoff. A deterministic Go requires a score of at least +2, positive directional confirmation, at least two independent evidence families, a call invalidation below entry or put invalidation above entry within 2 ATR, estimated reward/risk of at least 1.5:1, and the full crowded/counter-regime proof, including a reclaim when required. Earnings or a major macro event inside the <b>next two trading sessions</b> is a hard Wait. AI and the live quote overlay cannot promote a negative, incomplete, hard-Wait or Avoid setup or waive a prerequisite; a live trigger with incomplete baked readiness only arms an alert.</p>
        <p><b>How the market tape moves the picks.</b> Equity-call reference multipliers start at 1.05&times; for Risk-on, 1.00&times; for Neutral, 0.90&times; for Fragile, 0.75&times; for Risk-off and 0.60&times; for Severe risk-off. Stress within a band and one confirmation adjustment produce a final multiplier bounded to 0.50&ndash;1.10&times;. The trade score applies it after option cost. Puts and long-volatility instruments use their exposure direction; gold and bonds receive no generic equity discount. The market evidence panel shows the dated inputs. More warnings cannot soften an existing adverse adjustment. These starting values have not been calibrated to future returns.</p>
        <p><b>Entry proof.</b> Counter-regime trades still need full momentum confirmation, clean structure and a confirmed reclaim. Top Picks accepts a reclaim within the last five confirmed daily bars only when every later close holds it. A recent cross alone does not clear the other prerequisites. One market trade score replaces the previous numerical scenario grade gate and ranking preference; the same scenario warning is not added again as a separate score or sizing haircut.</p>
        <p><b>Tiers &amp; sizing.</b> Absolute score magnitude of 7 or more is Strong, 4 to below 7 is Call/Put, and below 4 is No&nbsp;Trade. Market support cannot move a sub-Strong option-adjusted conviction into Strong. Recommendations also require the thesis, timing, liquidity and option-payoff gates; a raised recent-loss bar may require more than 7. The labeled tactical-put exception stays watch-only. Existing risk-based sizing, market gross reduction and realized-edge sizing remain in place. This policy adds no portfolio restrictions.</p>
        <p><b>Suggested contract.</b> A single option with absolute delta 0.30–0.50 (target 0.40), at most 15% out of the money, with IV &lt;200%, 30&ndash;90 days to expiry (ideal 45&ndash;75), standard monthly expirations, a tight spread, real open interest, and premium capped at the greater of $35/share or 12% of spot. The option-entry feasibility panel shows the horizon, quote-cost assumptions and IV scenarios. These are modeled checks, not expected returns or guaranteed fills.</p>
        <p><b>Entry &amp; exit plan.</b> Each pick matches one of six named strategies (Pullback to Confluence, Breakout + Retest, Moving-Average Pullback, Support + Confirmation, RSI + Divergence, Volume Breakout) with scale-in tranches at confluence prices, and a layered exit ladder &mdash; meaningful levels above and below spot, each with an action and its reasoning. The hard stop is volatility-aware (a multiple of ATR, so ordinary noise doesn&rsquo;t shake the trade out), and the track record additionally cuts in <b>premium</b> terms (a fixed % loss of the option), since a symmetric move on the stock is a very asymmetric move on the contract. Triggers also cover earnings-in-window IV-crush risk and stretched RSI. There is <b>no time stop and no pre-earnings exit</b>: a trade is held &mdash; through earnings prints included &mdash; for as long as its original thesis stays intact and the contract hasn&rsquo;t expired.</p>
        <p><b>How to read it &mdash; and what it isn&rsquo;t.</b> The fixed grade bars rank names consistently, while IV Cost compares each name only with its own history and realized moves; neither promises an absolute edge. The engine is candidly <b>research / unproven</b> &mdash; its directional signal has not yet shown a validated edge on forward data, and the track record&rsquo;s option P&amp;L is <i>modeled</i> (there is no live options-price feed). Buying a call or put risks the entire premium. None of this is financial advice; treat the picks as a starting watchlist, not a recommendation to trade.</p>
      </div>
    </details>
    <div class="picks-controls" role="toolbar" aria-label="Sort top picks">
      <span class="picks-controls-title">Setup overview</span>
      <div id="picks-summary" class="picks-summary"></div>
      <label class="picks-sort">
        <span class="picks-sort-label">Sort</span>
        <select id="picks-sort-select" aria-label="Sort top picks">
          <option value="conviction">Highest market trade score</option>
          <option value="alpha">A → Z</option>
          <option value="sector">Sector</option>
          <option value="side">Side (calls first)</option>
          <option value="dte">Soonest expiry</option>
          <option value="breakeven">Smallest move to breakeven</option>
          <option value="premium">Cheapest premium</option>
          <option value="pop">Highest expiry odds</option>
          <option value="delta">Highest delta</option>
          <option value="iv">Lowest IV</option>
          <option value="oi">Most open interest</option>
          <option value="maxloss">Smallest max loss</option>
          <option value="score">Grade score (bullish first)</option>
        </select>
      </label>
    </div>
      <div id="picks-whatif" class="picks-whatif-host" hidden></div>
      <div id="picks-liquidation-watch" class="fl-picks-watch" hidden></div>
      <div id="picks-grid" class="picks-grid">Loading top picks…</div>
      <div id="picks-empty" class="picks-empty" hidden>No actionable picks in this build — nothing cleared every bar (a strong grade, a strong thesis <em>and</em> a confirmed buy-now entry). A short or empty list is by design: the engine holds cash rather than pad a weak tape, and strong names still waiting on their entry sit in the watch list with a trigger price.</div>
      <p class="picks-foot">Picks rebuild from scratch on every refresh. Each actionable pick clears the conviction ranking, an absolute quality floor <em>and</em> a confirmed buy-now entry (never an extended/overbought chase), and a contract whose modeled two-week target scenario supports the profit exit after quote costs. The list can be short, or empty, on a poor day.</p>
    </div>
    <div id="picks-detail" class="picks-detail" hidden>
      <button type="button" id="picks-back" class="picks-back">&larr;&nbsp;All picks</button>
      <div id="picks-detail-card" class="picks-detail-card"></div>
    </div>
  </section>`;
}

function leapsSection() {
  return `<section class="card" id="leaps-section">
    <header class="card-header">
      <div class="picks-heading"><span class="picks-kicker">Owner research</span><h2 class="card-title">LEAPS</h2><p class="picks-intro">A stock research shortlist. Entry readiness is separate from qualification.</p><p class="picks-intro leaps-research-only"><b>Research only for now.</b> This desk picks no contracts, places no trades and keeps no paper record yet, so nothing here has a track record behind it.</p></div>
      <span class="card-eyebrow" id="leaps-eyebrow" aria-live="polite"></span>
      <span class="idea-record-slot" id="leaps-record-chip"></span>
    </header>
    ${infoNote("How this score is built", `<p>LEAPS uses the four pillar scores Top Picks already computed. It does not make another model call and it does not read a far-dated option chain. The weights are set for the hold this desk is for &mdash; one to two years &mdash; so the business leads and the fastest-moving evidence counts least: <b>Fundamentals 2.0</b>, <b>Trend 1.25</b>, <b>Narrative 1.0</b>, <b>Flow 0.75</b>. That weighted average, put on the same sum scale as Top Picks, is the score. (Through 25 October 2026 the mix was the other way up &mdash; Narrative 1.5 and Fundamentals 1.0 &mdash; which suited a one- to two-week trade, not this one.)</p><p>Every name starts one point higher, because a stock is more likely to be up than down over one to two years. The forward fundamental path can add up to two more points. A rich or cheap IV reading moves the score and cannot flip the side.</p><p>Research qualification needs a call score of 8 or put magnitude of 9, with at least two aligned pillars &mdash; and at least one of those two has to be a <b>durable</b> pillar, fundamentals or trend, because news tone and option flow both turn over long before the contract expires. The fundamentals pillar may not point the other way either. A declining fundamental path holds a call back; a put needs a declining path. Go, Wait and Avoid are separate short-term entry warnings and do not remove a research-qualified stock. The idea floor is 5. Qualification does not recommend buying a LEAPS contract or choose its strike, expiration or strategy.</p>`)}
    <div id="leaps-root" class="leaps-root">Loading LEAPS scores&hellip;</div>
  </section>`;
}

export function trackRecordSection() {
  // Skeleton chrome only — renderAccuracy() in app.js fetches
  // data/picks-accuracy.json lazily on first tab activation and fills the
  // containers in. The tracker grades whether each past pick's SCORE actually
  // predicted the move, so we can see if the judgment held up.
  // The body is split into sub-tabs (Summary / Scorecard / Top 10 / Activity /
  // Picks / Equity / Breakdowns / Simulator / Monte Carlo) wired by
  // bindAccuracyTabs() in app.js — one short view at a time instead of the old
  // single long scroll. Summary is the default: a deterministic plain-English
  // engine report (health verdict, loss anatomy, what is working vs what needs
  // work, per-pick win/loss attribution) rendered by renderSummaryView().
  // renderAccuracy() still fills the same container IDs (now nested inside the
  // panes) and toggles the per-pane empty notes + the count badges on the tabs.
  // Each pane opens with an "At a glance" summary strip (the acc-sum-* slots,
  // filled by accPaneSummary() in app.js) highlighting that view's key numbers
  // + a one-line takeaway before the detail below.
  return `<section class="card" id="accuracy-section">
    <header class="card-header">
      <h2 class="card-title">Pick track record</h2>
      <span class="card-eyebrow" id="accuracy-eyebrow" aria-live="polite"></span>
    </header>
    <p class="hint">Modeled Black-Scholes marks at constant entry IV from the enrollment snapshot — not live chain fills. Start with the sample size and results below; win rates stay blank until enough resolved trades exist, and the page never invents them. Grade edge tests the stored grade on the stock, at a fixed horizon. Real fills compares the record with real and paper fills. Webull Equity and Webull Breakdown chart that paper account the same way Site Equity and Site Breakdown chart the modeled record. Open trades are on the Open picks page. Use the other views to inspect the ledger, cohorts and simulations.</p>
    <details class="accuracy-how">
      <summary>How this works</summary>
      <p>A pick <b>resolves</b> when the underlying reaches its take-profit (<span class="acc-ok">win</span>), hits its cut (<span class="acc-bad">loss</span>), <b>breaks its thesis</b> (the live grade flips to the opposite side, the stop level is breached, or every supporting driver goes quiet), or expires (graded vs. breakeven). There is no time stop, no pre-earnings exit, and no weekly force-close &mdash; a position is held, through earnings prints included, for as long as its original thesis stays intact and the contract has time left. The <b>Summary</b> tab is the rules-based engine report: an overall health verdict, why the losers lost (direction miss vs. theta bleed), why the winners won, which segments are working vs. lagging, and a specific "what to fix next" list — all computed from the resolved record, no AI. The <b>win rate by tier</b> asks whether higher-conviction scores actually win more. <b>Top&nbsp;6 — picks in &amp; out</b> shows the current 6-name roster, what changed in the 4 pillars since the last refresh, what dropped out and what replaced it, and a rules-based upgrade/downgrade read on each name (click a row for the full rubric); <b>Recent crossings</b> is the chronological log of names crossing the conviction bar on or off the actionable set; <b>Grade changes</b> logs every ticker whose grade moves up or down (and why); each pick&rsquo;s <b>Day&nbsp;0 / 2wk / 1mo</b> checkpoints show whether the price moved the way the score predicted. The <b>Site&nbsp;Equity</b>, <b>Site&nbsp;Breakdown</b>, <b>Simulator</b>, and <b>Monte&nbsp;Carlo</b> tabs add a modeled-dollar profitability lens — an equity curve + drawdown, per-DTE / expiry-odds / thesis / conviction tables and cross-tabs, a hypothetical $100k risk-managed book, and a bootstrap of the outcome distribution. <b>Real&nbsp;fills</b> holds the real-trading comparison (ask-in, bid-out fills, exits at the trigger, picks vs a SPY option), the upload for your own trade log, and every trade the Webull paper mirror copied: how close paper fills land to the engine&rsquo;s prices, a real-money estimate from the recorded bid/ask, pick accuracy, how well the model&rsquo;s P&amp;L matches the account, and a full trade log. <b>Webull&nbsp;Equity</b> and <b>Webull&nbsp;Breakdown</b> repeat that equity curve, calendar, histogram, split, and cohort tables on the paper mirror’s verified fills. The <b>Market-sized</b> lens and <b>Market environment</b> simulator mode use the daily Market Analysis history: defensive sizing is $5k instead of $10k, full size returns after 3 consecutive risk-on sessions, and 2 consecutive risk-off sessions cut it back in half; neutral stays defensive. Top Picks and its record refresh twice each market day, at 11:00 and 15:30 ET, not intraday.</p>
    </details>
    <div class="acc-reset-controls">
      <span class="muted">Start a fresh record</span>
      <button type="button" class="acc-danger-btn" data-track-reset="webull">Wipe Webull record</button>
      <button type="button" class="acc-danger-btn" data-track-reset="onsite">Wipe on-site record</button>
    </div>
    <dialog id="acc-reset-dialog" class="acc-reset-dialog" aria-labelledby="acc-reset-title" aria-describedby="acc-reset-description">
      <form id="acc-reset-form">
        <h3 id="acc-reset-title">Wipe tracked data?</h3>
        <div class="acc-reset-body">
        <label class="acc-reset-period" for="acc-reset-range">Period to wipe</label>
        <select id="acc-reset-range">
          <option value="1D">1D · Last 24 hours</option>
          <option value="1W">1W · Last 7 days</option>
          <option value="1M">1M · Last 30 days</option>
          <option value="3M">3M · Last 90 days</option>
          <option value="ALL">Wipe ALL</option>
        </select>
        <p id="acc-reset-summary" class="acc-reset-summary" role="status"></p>
        <button id="acc-reset-refresh" class="link-btn" type="button">Refresh preview</button>
        <p id="acc-reset-description">The selected period will be removed from this reporting log:</p>
        <ul id="acc-reset-data" class="acc-reset-data"></ul>
        <p id="acc-reset-kept"></p>
        <label class="acc-reset-sure"><input id="acc-reset-sure" type="checkbox" required> I am 100% sure. I understand this cannot be undone.</label>
        <p id="acc-reset-error" class="acc-reset-error" role="alert"></p>
        </div>
        <div class="acc-reset-actions">
          <button id="acc-reset-cancel" class="wb-refresh" type="button" autofocus>Cancel</button>
          <button id="acc-reset-confirm" class="acc-danger-btn" type="submit" disabled>Yes, wipe record</button>
        </div>
      </form>
    </dialog>
    <div id="acc-load-state" hidden></div>
    <div class="acc-tabs" role="tablist" aria-label="Track record view">
      <button type="button" class="acc-tab" role="tab" aria-selected="true" aria-controls="acc-pane-summary" id="acc-tab-summary" data-acc-tab="summary">Summary</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-recap" id="acc-tab-recap" data-acc-tab="recap">Week&nbsp;recap</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-scorecard" id="acc-tab-scorecard" data-acc-tab="scorecard">Scorecard</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-webull" id="acc-tab-webull" data-acc-tab="webull">Real&nbsp;fills</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-webull-equity" id="acc-tab-webull-equity" data-acc-tab="webull-equity">Webull&nbsp;Equity</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-top10" id="acc-tab-top10" data-acc-tab="top10">Top&nbsp;6<span class="acc-tab-n" id="acc-tab-n-top10" hidden></span></button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-activity" id="acc-tab-activity" data-acc-tab="activity">Activity<span class="acc-tab-n" id="acc-tab-n-activity" hidden></span></button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-picks" id="acc-tab-picks" data-acc-tab="picks">Picks<span class="acc-tab-n" id="acc-tab-n-picks" hidden></span></button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-equity" id="acc-tab-equity" data-acc-tab="equity">Site&nbsp;Equity</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-breakdowns" id="acc-tab-breakdowns" data-acc-tab="breakdowns">Site&nbsp;Breakdown</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-webull-breakdown" id="acc-tab-webull-breakdown" data-acc-tab="webull-breakdown">Webull&nbsp;Breakdown</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-sim" id="acc-tab-sim" data-acc-tab="sim">Simulator</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-montecarlo" id="acc-tab-montecarlo" data-acc-tab="montecarlo">Monte&nbsp;Carlo</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-research" id="acc-tab-research" data-acc-tab="research">Grade edge</button>
      <button type="button" class="acc-tab" role="tab" aria-selected="false" aria-controls="acc-pane-market-policy" id="acc-tab-market-policy" data-acc-tab="market-policy">Market policy</button>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-summary" aria-labelledby="acc-tab-summary">
      <div id="acc-sum-summary" class="acc-pane-sum-slot"></div>
      <div id="an-summary" class="acc-analytics">Loading engine summary…</div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-recap" aria-labelledby="acc-tab-recap" hidden>
      <div id="acc-recap" class="acc-recap">Loading the week…</div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-scorecard" aria-labelledby="acc-tab-scorecard" hidden>
      <div id="acc-sum-scorecard" class="acc-pane-sum-slot"></div>
      <div id="accuracy-stats" class="accuracy-stats">Loading track record…</div>
      <div id="accuracy-empty" class="accuracy-empty" hidden>No picks have been tracked yet — the record starts filling in on the next scheduled Top Picks run.</div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-webull" aria-labelledby="acc-tab-webull" hidden>
      <div id="acc-realfills" class="acc-realfills"></div>
      <div class="acc-an-subhead acc-wb-head">Webull paper mirror <span class="acc-an-tag">every copied trade</span></div>
      <div id="acc-sum-webull" class="acc-pane-sum-slot"></div>
      <div id="an-webull" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-webull-equity" aria-labelledby="acc-tab-webull-equity" hidden>
      <div id="acc-sum-webull-equity" class="acc-pane-sum-slot"></div>
      <div id="an-webull-equity" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-top10" aria-labelledby="acc-tab-top10" hidden>
      <div id="acc-sum-top10" class="acc-pane-sum-slot"></div>
      <div id="accuracy-roster" class="accuracy-roster"></div>
      <p class="acc-pane-empty" id="acc-empty-top10" hidden>No roster snapshot yet. It appears after the next Top Picks run.</p>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-activity" aria-labelledby="acc-tab-activity" hidden>
      <div id="acc-sum-activity" class="acc-pane-sum-slot"></div>
      <div id="accuracy-grade-log" class="accuracy-grade-log"></div>
      <div id="accuracy-picks-changes" class="accuracy-picks-changes"></div>
      <p class="acc-pane-empty" id="acc-empty-activity" hidden>No grade changes or conviction-bar crossings logged yet.</p>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-picks" aria-labelledby="acc-tab-picks" hidden>
      <div id="acc-sum-picks" class="acc-pane-sum-slot"></div>
      <div id="accuracy-root" class="accuracy-root"></div>
      <p class="acc-pane-empty" id="acc-empty-picks" hidden>No open or resolved picks yet.</p>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-equity" aria-labelledby="acc-tab-equity" hidden>
      <div id="acc-sum-equity" class="acc-pane-sum-slot"></div>
      <div id="an-equity" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-breakdowns" aria-labelledby="acc-tab-breakdowns" hidden>
      <div id="acc-sum-breakdowns" class="acc-pane-sum-slot"></div>
      <div id="an-breakdowns" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-webull-breakdown" aria-labelledby="acc-tab-webull-breakdown" hidden>
      <div id="acc-sum-webull-breakdown" class="acc-pane-sum-slot"></div>
      <div id="an-webull-breakdown" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-sim" aria-labelledby="acc-tab-sim" hidden>
      <div id="acc-sum-sim" class="acc-pane-sum-slot"></div>
      <div id="an-sim" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-montecarlo" aria-labelledby="acc-tab-montecarlo" hidden>
      <div id="acc-sum-montecarlo" class="acc-pane-sum-slot"></div>
      <div id="an-mc" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-research" aria-labelledby="acc-tab-research" hidden>
      <div id="acc-sum-research" class="acc-pane-sum-slot"></div>
      <div id="an-research" class="acc-analytics"></div>
    </div>
    <div class="acc-pane" role="tabpanel" id="acc-pane-market-policy" aria-labelledby="acc-tab-market-policy" hidden>
      <div id="an-market-policy" class="acc-analytics"></div>
    </div>
    <p class="picks-foot">Track record is informational, not a performance claim: option P&amp;L is a constant-IV Black-Scholes mark from the enrollment snapshot, not a live chain fill. The <b>$ profitability, Site Equity curve, Simulator, and Monte&nbsp;Carlo</b> views are <b>modeled and hypothetical</b>. Webull Equity and Webull Breakdown use the paper mirror’s recorded fills, not the broker’s cash balance. Grade edge uses stored grades and daily closes, with no new market-data or model call. Annualized CAGR is withheld until a curve covers 365 calendar days. Not financial advice.</p>
  </section>`;
}

function calendarSection() {
  // Card chrome only — the timeline rows, FOMC widget, and macro-report
  // rows render client-side from data/calendar.json (fetched lazily on
  // first tab activation by loadCalendar() in app.js).
  return `<section class="card" id="calendar-section">
    <header class="card-header">
      <h2 class="card-title">Calendar</h2>
      <button type="button" class="card-jump" id="calendar-idxcal-link" data-go="index-cal" title="Open Daily index moves">Daily index moves &rarr;</button>
      <span class="card-eyebrow" id="calendar-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote("What's on this calendar?", `<p>A month-at-a-time view of every dated market event, opening on the <b>current month</b> — use <b>&lsaquo;</b> / <b>&rsaquo;</b> to step between months (or <b>Today</b> to jump back), and tap any day to see its full details below the grid. It tracks: available earnings dates (with AM/PM session tagging) for the current stock universe, cross-checked against a rolling 21-day Nasdaq sweep; ticker-specific catalysts (company conferences, product launches, FDA dates, contract decisions, court rulings and investor days from published company schedules and dated news, with 90 days of recent company-event history); official <b>BLS</b>, <b>BEA</b>, <b>Census</b> and <b>ISM</b> release schedules; selected economic events from this week and next week; U.S. stock market closures and early closes; the Federal Reserve Board calendar (speeches, testimony, minutes, conferences, and statistical releases); the Kansas City Fed&rsquo;s Jackson Hole symposium; detailed market-moving reports with Actual / Previous / Consensus values; and upcoming FOMC decisions. Official source labels open the publisher&rsquo;s calendar. Effective Fed Funds, FedWatch probabilities, the official vote map, and the full rate path live together in <b>Bonds &amp; USD</b>. Ticker chips are clickable.</p>`)}
    <details id="calendar-context" class="calendar-context">
      <summary>Event risk &amp; overview <span id="calendar-context-summary"></span></summary>
    <div id="calendar-briefing" class="cal-briefing" hidden aria-live="polite"></div>
    <div id="calendar-overview" class="cal-overview" hidden></div>
    </details>
    <div class="calendar-controls" role="toolbar" aria-label="Filter calendar">
      <div class="calendar-type-filter" role="radiogroup" aria-label="Filter by event type">
        <button type="button" class="calendar-pill is-on" data-cal-type="all" role="radio" aria-checked="true">All<span class="calendar-pill-count" aria-hidden="true"></span></button>
        <button type="button" class="calendar-pill" data-cal-type="earnings" role="radio" aria-checked="false">Earnings<span class="calendar-pill-count" aria-hidden="true"></span></button>
        <button type="button" class="calendar-pill" data-cal-type="catalysts" role="radio" aria-checked="false">Catalysts<span class="calendar-pill-count" aria-hidden="true"></span></button>
        <button type="button" class="calendar-pill" data-cal-type="reports" role="radio" aria-checked="false">Reports<span class="calendar-pill-count" aria-hidden="true"></span></button>
        <button type="button" class="calendar-pill" data-cal-type="fomc" role="radio" aria-checked="false">Fed<span class="calendar-pill-count" aria-hidden="true"></span></button>
        <button type="button" class="calendar-pill" data-cal-type="macro" role="radio" aria-checked="false">Macro<span class="calendar-pill-count" aria-hidden="true"></span></button>
        <button type="button" class="calendar-pill" data-cal-type="market" role="radio" aria-checked="false" title="Options expirations, index rebalances, VIX expiry and estimated IPO lockup ends">Market dates<span class="calendar-pill-count" aria-hidden="true"></span></button>
      </div>
      <button type="button" id="calendar-export-csv" class="csv-export-btn" title="Download visible events as CSV">Export CSV</button>
    </div>
    <div class="ics-box" id="ics-box" hidden></div>
    <div id="calendar-coverage" class="calendar-coverage" hidden aria-live="polite"></div>
    <div id="calendar-root" class="calendar-root">Loading calendar…</div>
    <div id="calendar-empty" class="calendar-empty" hidden>No upcoming events.</div>
    <section id="book-cal-density" class="book-view" hidden></section>
  </section>`;
}

function indexCalSection() {
  // Card chrome only — the monthly index-close grid (SPY/QQQ/IWM/SMH/DIA/VXUS/
  // TLT/GLD/VIX red/green + %change), the index toggle, the month nav, and the
  // per-month summary render
  // client-side from data/index-calendar.json (public; lazy-fetched on first
  // tab activation by loadIndexCal() in app.js).
  return `<section class="card" id="index-cal-section">
    <header class="card-header">
      <h2 class="card-title">Daily index moves</h2>
      <span class="card-eyebrow" id="index-cal-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to read daily index moves', `<p>Use the month grid as a <b>cross-asset participation record</b>: SPY, QQQ, IWM, SMH, DIA and VXUS show whether equity strength is broad or concentrated; TLT, GLD and VIX add rate, defensive and stress context. Click a day to compare all nine instruments. Beneath it, the <b>First &amp; last hour tracker</b> logs SPY / QQQ / IWM from regular-session 30-minute bars: previous close&rarr;open gap, 9:30&rarr;10:30&nbsp;ET return/range/volume, 10:30&rarr;close recovery or continuation, 3:00&rarr;4:00&nbsp;ET return, open&rarr;close result, and whether the day&rsquo;s high or low first printed in the opening hour, middle, or closing hour. Conditional cards answer what followed an opening move of at least your chosen threshold; gap and prior-close VIX filters add regime context. Green means up except for VIX, where green means volatility eased. Today begins populating after 10:30 and finalizes after the close. Not financial advice.</p>`)}
    <div id="index-cal-root" class="idx-cal-root">Loading daily index moves&hellip;</div>
  </section>`;
}

function stockPicksSection() {
  // Card chrome only — the quality-dip candidate cards render client-side
  // from data/stock-picks.json (Owner; lazy-fetched on first tab activation
  // by loadStocks() in app.js). A separate product from Top Picks: shares,
  // not option contracts.
  return `<section class="card" id="stocks-section">
    <header class="card-header">
      <h2 class="card-title">Stock picks</h2>
      <span class="card-eyebrow" id="stocks-eyebrow" aria-live="polite"></span>
      <span class="idea-record-slot" id="stocks-record-chip"></span>
    </header>
    ${infoNote('How to read stock picks', `<p>Share ideas, <em>not</em> option contracts &mdash; the Top Picks tab times leveraged trades; this page runs one buy-the-dip playbook over the same ${'~'}138-name universe, built on <b>three separate questions answered independently</b> (never blended into one number). <b>1&nbsp;&middot;&nbsp;Is it a good business?</b> A hard quality gate: consistently profitable (positive net margin <em>and</em> free cash flow when both exist), a manageable debt load (more cash than debt, or debt/equity &le;&nbsp;2x), net margins holding vs a year ago, and revenue still growing on a trailing-twelve-month view. Missing profitability, debt, margin or revenue fields fail closed &mdash; those names never enter the dip rank. Names that fail are never shown, however far they&rsquo;ve fallen &mdash; that&rsquo;s how value traps get in. <b>2&nbsp;&middot;&nbsp;Is it beaten down right now?</b> Five reads of &ldquo;cheap vs its own recent self&rdquo;: RSI(14) under 35, 4%+ below the 50-day average, 15%+ off the 52-week high, stretched &minus;2&sigma; against its 20-day mean (&asymp; the lower Bollinger band), and lagging SPY by 4+ points over ten sessions (company-specific selling, not a market-wide selloff). Each read is z-scored <em>across the quality-passed universe</em> and averaged into the card&rsquo;s <b>dip score</b>, so the page surfaces the most unloved names relative to each other rather than leaning on fragile fixed thresholds; a name needs at least two reads fired to list at all. <b>3&nbsp;&middot;&nbsp;Is it down because something actually broke?</b> Yellow trap flags &mdash; a fresh earnings print inside the drop, heavy-volume selling, a long red streak, analysts cutting estimates, a bearish news tone, or a binary event just ahead. Flags never block a candidate; they ride the card so the final call stays with you. The execution read then separates <b>Start small</b> (clean dip plus a positive close and improving RSI), <b>Wait for turn</b> (clean but still deteriorating), and <b>Research first</b> (one or more trap flags). Every card names the current entry or confirmation trigger, the nearest structural level that forces a thesis review, the first mean-reversion objective, and the reference payoff between them. The review level is not an automatic stop &mdash; long-horizon owners must re-underwrite the business there. Every card also carries an expandable <b>investment thesis checklist</b> &mdash; the full owner&rsquo;s due-diligence list (management &amp; moat, financial health &amp; cash flow, unit economics, valuation &amp; growth, macro sensitivity, risks &amp; scenarios) with each question answered from the tracked data where possible and honestly labeled <em>unsure</em> (a heuristic or proxy read) or <em>unanswered</em> (not visible in our data) where it isn&rsquo;t. Fully deterministic, recomputed at 11:00 and 15:30 ET, and honest &mdash; a tape with no quality name on sale shows nothing. Not financial advice.</p>`)}
    <div id="stocks-root" class="stk-root">Loading stock picks&hellip;</div>
  </section>`;
}

function sectorRotationSection() {
  // Card chrome only — the sector-led rebound candidates render client-side
  // from data/sector-rotation.json (Owner; lazy-fetched on first tab
  // activation). The screen separates a shared group washout from company-
  // specific damage, then waits for the stock itself to prove it is turning.
  return `<section class="card" id="rotation-section">
    <header class="card-header">
      <h2 class="card-title">Sector rotation</h2>
      <span class="card-eyebrow" id="rotation-eyebrow" aria-live="polite"></span>
      <span class="idea-record-slot" id="rotation-record-chip"></span>
    </header>
    ${infoNote('How to use this fundamentals-first rebound desk', `<p><b>This tab is a long-only quality-recovery screen for peer washouts</b> &mdash; not a sector-ETF allocation model, the Market Tape offense/defense gauge, or the Heatmap breadth alert. Start with the <b>Quality Recovery Shortlist</b>, then use the detailed board to answer five questions in order: is the business intact, why was it beaten down, what evidence supports recovery, is valuation reasonable, and has price confirmed an entry with acceptable payoff? <b>Qualified recovery</b> means the profile&rsquo;s required evidence clears; <b>Verify first</b> remains non-actionable until incomplete or uncertain business and forward evidence is resolved; and <b>Rejected</b> profiles stay in the near-miss research section rather than the candidate board. Each card shows the underlying profitability, balance-sheet, revenue, margin and coverage evidence when supplied, separates a sourced positive recovery driver from a statistical mean-reversion case, labels missing valuation rather than assuming a lower price is cheap, and keeps thesis risks visible before the trade plan. The rotation model then tests whether a strong company fell with a broadly damaged peer group instead of because its own business broke. For each survivor it freezes the pre-drop trend mean and robust standard deviation at the episode peak, requires the trough close to reach at least <b>&minus;1.5&sigma;</b>, and measures how much of that dislocation has reverted without allowing the mean to drift down toward price. <b>Washed out</b> is extreme but unproven, <b>first thrust</b> waits for a controlled pullback, <b>confirmed</b> requires group and stock follow-through with runway left, and <b>late</b> means the edge is mostly spent. The plan uses the earlier of the frozen mean and structural resistance as its first target and invalidates below the actual trough; no score, z-score, or live quote can upgrade a Verify-first or Rejected recovery profile into an actionable trade. The accountability ledger enrolls only the first baked <b>ready</b> signal confirmed by a recent in-zone regular-session quote, then freezes entry, stop and target. Live quotes can update price, payoff and sizing between bakes, but not the baked business evidence or statistical classification. &sigma; is context, not a probability or a promise that price must revert. Not financial advice.</p>`)}
    <div id="rotation-root" class="rot-root">Loading sector rotation screen&hellip;</div>
  </section>`;
}

function openPicksSection() {
  // Card chrome only — renderOpenPicks() in app.js fills it from the open
  // trades in data/picks-accuracy.json (Owner; lazy-fetched on first tab
  // activation, shared with the Track Record tab when that already loaded it),
  // the engine trades in engines.json and the Webull paper account
  // (/api/auth/webull-mirror?scope=all), since 2026-11-19.
  return `<section class="card" id="open-picks-section">
    <header class="card-header">
      <h2 class="card-title">Open picks</h2>
      <span class="card-eyebrow" id="open-picks-eyebrow" aria-live="polite"></span>
    </header>
    ${ownerControlsBanner('open')}
    <p class="hint">Every trade open in the Webull paper account right now: Top Picks first, then every strategy engine trade (paper trials and tests included), each with what Webull filled. Top Picks marks are modeled Black-Scholes at constant entry IV and engine marks are the engine record's last mid; both refresh at the 11:00 and 15:30 ET runs. The trade lines at the bottom list the Top Picks trades and every Top Picks close from the last 7 days; the Top Picks track record counts Top Picks only, and each engine keeps its own record.</p>
    <div id="open-picks-sum" class="acc-pane-sum-slot"></div>
    <div id="open-picks-root" class="accuracy-root">Loading open picks&hellip;</div>
  </section>`;
}

function leveragedEtfsSection() {
  // Card chrome only — the leveraged-ETF idea cards render client-side from
  // data/leveraged-etfs.json (Owner; lazy-fetched on first tab activation by
  // loadLevEtf() in app.js, then decorated with live quotes via /api/quotes).
  // Functions like Top Picks but the instrument is a leveraged ETF, not an
  // option contract.
  return `<section class="card" id="levetf-section">
    <header class="card-header">
      <h2 class="card-title">Leveraged ETFs</h2>
      <span class="card-eyebrow" id="levetf-eyebrow" aria-live="polite"></span>
      <span class="idea-record-slot" id="levetf-record-chip"></span>
    </header>
    ${infoNote('How to use this trade desk', `<p>Start with <b>Enter now</b> versus <b>Wait</b>, then read the card&rsquo;s <b>underlying entry, invalidation and first target</b> before looking at the leveraged ticker. The risk planner converts your account-level loss cap and the card&rsquo;s estimated ETF stop width into a maximum share count once the live quote arrives, then cash-caps that count at <code>floor(account / spot)</code> the same way Sector Rotation does. Levels are deterministic and live on the underlying; the ETF percentages are only a same-day leverage translation, so gaps, daily resets, spreads and tracking error can make the actual exit worse. The screen maps the grade engine&rsquo;s trend / flow / fundamentals / narrative read onto verified listed products, requires breadth for sector trades, strips the options-only IV-cost pillar, and never invents a missing vehicle. Reset drag, carry, earnings risk, tape alignment and the simulated path remain on every card because a good direction with a bad vehicle or hold period is still a bad trade. Short-horizon trading tools only; not financial advice.</p>`)}
    <div id="levetf-root" class="lev-root">Loading leveraged ETF screen&hellip;</div>
  </section>`;
}

function briefSection() {
  // Card chrome only — the pre-market + scheduled decision brief renders client-side
  // from data/briefs.json (fetched lazily on first tab activation by
  // loadBrief() in app.js).
  return `<section class="card" id="brief-section">
    <header class="card-header">
      <h2 class="card-title">Market brief</h2>
      <span class="card-eyebrow" id="brief-eyebrow" aria-live="polite"></span>
    </header>
    <p class="hint">An AI<span class="tip ai-info" tabindex="0" role="button" aria-label="About the market brief" data-tip="One rolling digest per trading day. A lightweight Brief-only job writes the morning setup at 8:30 a.m. ET from overnight and foreign moves, macro levels, Fear &amp; Greed, the day's calendar and the prior verified public market data; private Owner desks never feed this payload and no full pre-market bake runs. Session builds refresh it at 11:00 and 13:30, and the 16:10 close build writes the closing read. AI writes the headline and prose; standouts, chips and stats are computed.">i</span>-written market digest: a fresh overnight setup, focused 11:00 and 13:30 session updates, and a closing read after 4&nbsp;pm ET. Each update checks public tools for material standouts, including streak reversals and moving averages, Pattern lab, insider filings, capital markets and industry pricing. Ticker chips are clickable. Not financial advice.</p>
    <div id="brief-root" class="brief-root">Loading brief&hellip;</div>
  </section>`;
}

function newsFeedSection() {
  // Compact, free triage queue from data/news-feed.json. The feed is built
  // from current raw per-ticker headlines, published economic prints, and the
  // market-wide press slate behind Briefs; it excludes premium prose/signals.
  return `<section class="card" id="news-feed-section">
    <header class="card-header">
      <h2 class="card-title">News desk</h2>
      <span class="card-eyebrow" id="news-feed-eyebrow" aria-live="polite"></span>
    </header>
    <p class="hint">Straight headlines for every covered stock plus a dedicated macro lane for Fed, inflation, labor, growth, policy and energy news. Published economic releases include actual, consensus and prior values. Stories are ranked by likely materiality and active tape, with evidence kept separate from market direction.</p>
    ${infoNote('How news priority works', `<p><b>High impact</b> surfaces hard company events plus major inflation, labor, Fed and policy catalysts. <b>Notable</b> catches analyst actions, launches, restructuring, growth data and fast-moving market context; everything else stays <b>Context</b>. Freshness, source type and materiality can move a story up. Repeated distribution does not establish independent confirmation. For articles, the green / red <b>Headline</b> chip is read only from the headline wording; the AI news take that feeds each stock&rsquo;s grade reads the stories separately, so the two can differ. For a published economic print it stays <b>Unclear</b>, because hotter, cooler, stronger or weaker data is factual evidence &mdash; not a universal bullish or bearish verdict.</p><p><b>Active tape</b> means a related ticker or broad index is moving materially or trading unusually heavy at the same time; it does <em>not</em> prove the headline caused that move. Use it as a verification queue: open the source, confirm the event is new, then check whether price and volume agree. Carried-forward context is labeled, unconfirmed stories are labeled, and exact duplicate links are collapsed without removing distinct coverage of the same event.</p>`) }
    ${infoNote('Official-source coverage', `<p>Company announcements and FDA records are collected only through reviewed mappings to the covered stock universe. The available issuer and FDA mappings are shown below; unmapped companies are not represented as fully covered. Routine marketing and duplicate distribution are filtered. EIA rows retain their weekly period and units, with no universal bullish/bearish verdict. New official-source items are labeled <b>Context only · not scored</b>. An unavailable source is not the same as no news.</p>`)}
    <div id="news-feed-summary" class="news-feed-summary" aria-live="polite"></div>
    <div id="news-source-health" aria-live="polite"></div>
    <div class="news-feed-toolbar" role="search" aria-label="Filter news">
      <label class="news-feed-search-wrap">
        <span class="sr-only">Search headlines, tickers, or publishers</span>
        <input type="search" id="news-feed-search" class="news-feed-search" placeholder="Search ticker, macro topic, source&hellip;" autocomplete="off" />
      </label>
      <div class="news-impact-filter" role="group" aria-label="News triage view">
        <button type="button" class="news-filter-chip is-active" data-news-view="" aria-pressed="true">All</button>
        <button type="button" class="news-filter-chip" data-news-view="macro" aria-pressed="false">Macro</button>
        <button type="button" class="news-filter-chip" data-news-view="active" aria-pressed="false">Active tape</button>
        <button type="button" class="news-filter-chip" data-news-view="high" aria-pressed="false">High impact</button>
        <button type="button" class="news-filter-chip" data-news-view="notable" aria-pressed="false">Notable+</button>
      </div>
      <label class="news-feed-select-wrap"><span>Sort</span>
        <select id="news-feed-sort" aria-label="Sort news">
          <option value="impact">Impact first</option>
          <option value="latest">Latest</option>
          <option value="oldest">Oldest</option>
          <option value="move">Biggest move today</option>
          <option value="ticker">Ticker A → Z</option>
          <option value="sector">Sector A → Z</option>
          <option value="source">Source A → Z</option>
        </select>
      </label>
    </div>
    <details class="news-more-filters" id="news-more-filters">
      <summary>More filters <span id="news-filter-count" class="news-filter-count" hidden></span></summary>
      <div class="news-more-grid">
        <label><span>Desk</span><select id="news-feed-scope"><option value="">Stocks + macro + market</option><option value="company">Covered stocks</option><option value="macro">Macro economy</option><option value="market">Market pulse</option></select></label>
        <label><span>Headline wording</span><select id="news-feed-direction"><option value="">Any wording</option><option value="positive">Favorable</option><option value="negative">Adverse</option><option value="mixed">Mixed</option><option value="unclear">Unclear</option></select></label>
        <label><span>Sector</span><select id="news-feed-sector"><option value="">All sectors</option></select></label>
        <label><span>Category</span><select id="news-feed-category"><option value="">All categories</option></select></label>
        <label><span>Age</span><select id="news-feed-age"><option value="168">Past 7 days</option><option value="72">Past 72 hours</option><option value="24">Past 24 hours</option><option value="6">Past 6 hours</option></select></label>
      </div>
    </details>
    <div id="news-feed-root" class="news-feed-root" aria-live="polite">Loading news&hellip;</div>
    <div id="news-feed-empty" class="news-feed-empty" hidden>No headlines match those filters.</div>
    <button type="button" id="news-feed-more" class="news-feed-more" hidden>Show more</button>
  </section>`;
}

function overnightSection() {
  // Card chrome only — the risk-tone strip, the broad backdrop chips, and the
  // per-region tiles render client-side from data/correlations.json (fetched
  // lazily on first tab activation by loadOvernight() in app.js).
  return `<section class="card" id="overnight-section">
    <header class="card-header">
      <h2 class="card-title">Overnight markets</h2>
      <span class="card-eyebrow" id="overnight-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to read overnight markets', `<p>Cross-market lead-lag signals. Asian cash markets and FX trade and close <em>before</em> the US opens, so an overnight move in a foreign peer is a leading read on its US counterpart — Samsung &amp; SK Hynix selling off in Seoul flags memory names like MU; a yen-carry unwind in Tokyo flags broad US risk. Use <b>24H / 5D / 20D</b> to separate a fresh overnight shock from a developing swing trend, then click any market card for its path, convention, source, and linked US names. The Japan-carry desk combines official Japan 2Y/10Y yields, the US-minus-Japan 10Y spread, AUD/JPY and EUR/JPY, and an effective-rate differential (EFFR minus the BOJ overnight call rate). Currency strength is a simple equal-weight relative comparison across USD, JPY, EUR, AUD and GBP. The USD/JPY volatility tile is a clearly labeled near-30-day FXY ATM-straddle proxy because the institutional OTC/CME benchmark requires licensed distribution.</p><p>Beyond tech, commodities and rates drive their own sectors: crude (energy &amp; fuel-heavy logistics), copper (industrials), gold/silver vs the dollar (metals), nat gas (power), long yields (banks, homebuilders, TLT) and bitcoin (crypto-levered names). Markets that close before the US open are genuine <b>leading</b> reads; <b>concurrent</b> (Europe, cash VIX/yields) and <b>24h</b> tiles are tagged as co-movement, not a lead. The latest completed sessions refresh from the fixed live market feed while this tab is open; longer histories and correlations remain tied to the verified build snapshot, so different market clocks can still carry different as-of dates.</p>`)}
    <div id="overnight-decision"></div>
    <div id="overnight-broad" class="overnight-broad" role="group" aria-label="Global backdrop"></div>
    <div id="overnight-root" class="overnight-root">Loading overnight markets&hellip;</div>
    <p class="hint ovn-footnote">How the US links are measured <span class="tip" tabindex="0" role="button" aria-label="How correlation and sensitivity are measured" data-tip="Correlation (r) and sensitivity (&beta;) are computed from up to 150 trading days of daily-return overlap (sample size n is shown; faint or asterisked low-n fits are noisier). &beta; &times; the peer&rsquo;s move is a rough implied read, not a forecast. Yield moves are shown in basis points. Foreign closes can lag the US session by up to a day.">i</span> &middot; Not financial advice.</p>
  </section>`;
}

function earningsTrackerSection() {
  // Card chrome only — content renders client-side from data/earnings-tracker.json,
  // lazy-fetched on first tab activation by loadEarningsTracker() in app.js.
  // Universe-wide season scoreboard: beat/miss/guidance splits, expected-move
  // hit rate, post-print breadth, biggest gaps, AI season read.
  return `<section class="card" id="earnings-section">
    <header class="card-header">
      <h2 class="card-title">Earnings tracker</h2>
      <span class="card-eyebrow" id="earnings-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to use earnings season', `<p>Start with the <b>Event posture</b>, which translates the current season into exposure risk: how many tracked names report next, how many already carry a double-digit pre-print move, whether positive reaction breadth is holding, and whether realized gaps are exceeding what options priced. The <b>Event desk</b> pairs each report session with its decision deadline and the straddle-implied move when a real final-week snapshot exists; it is a gap-risk screen, not a directional call. A <b>crowded run-up</b> can raise sell-the-news risk; a <b>heavy selloff</b> can mean either washed-out positioning or expectations that are still deteriorating. Neither label is an automatic fade. Use the report session to decide whether a position carries overnight event risk, then define the maximum loss before holding through it.</p><p>Below that, each <b>season</b> groups prints announced in one calendar quarter (Jan&ndash;Mar reports cover fiscal Q4, Apr&ndash;Jun cover Q1, and so on). The scoreboard separates EPS results, guidance, pre-print drift, the first regular-session reaction, the options market&rsquo;s expected move and one-week follow-through. The implied move is the straddle-implied &plusmn;% snapshotted in the final week before a print; it estimates magnitude, not direction. Guidance and implied-move coverage accumulate going forward, so older seasons can be incomplete.</p>`)}
    <div id="earnings-root" class="earnings-root">Loading earnings tracker&hellip;</div>
    <div id="earnings-empty" class="earnings-empty" hidden>Earnings tracker data will appear after the next daily build refresh.</div>
    <section id="book-earnings" class="book-view" hidden></section>
    <p class="hint">Coverage is the curated tracked-ticker universe, not the full market; implied-move and guidance columns accumulate from live snapshots, so older quarters can show &ldquo;&mdash;&rdquo;. Not financial advice.</p>
  </section>`;
}

function earningsCallsSection() {
  // Card chrome only — content renders client-side from data/earnings-calls.json
  // (the covered-name index), lazy-fetched on first tab activation by
  // loadEarningsCalls() in app.js; opening a card fetches that name's full
  // brief from data/transcript-<SYM>.json. The tab and both payloads are free.
  return `<section class="card" id="calls-section">
    <header class="card-header">
      <h2 class="card-title">Earnings calls</h2>
      <span class="card-eyebrow" id="calls-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to use this call desk', `<p>Start with the <b>decision queue</b>: it prioritizes explicit outlook changes, misses, management caution and disputed Q&amp;A instead of asking you to scan every transcript equally. Open a company to separate <b>what changed</b> from <b>what must be watched next</b>, then use the research disclosures for the reported numbers, full guidance table, management wording, analyst questions, operating detail and source transcript. A constructive call is not an entry signal and a cautious call is not automatically a short &mdash; confirm the Grade view, price reaction and valuation before acting. Every brief is AI-generated from the full transcript and can contain errors. New briefs mint twice on weekdays: 9:00 ET (30 minutes before the open) and 19:00 ET (three hours after the close).</p>`)}
    <div id="calls-root" class="calls-root">Loading earnings calls&hellip;</div>
    <div id="calls-empty" class="calls-empty" hidden>Earnings-call summaries appear here as transcripts are published.</div>
    <p class="hint">Summaries are AI-generated from third-party transcripts and can contain errors &mdash; always verify against the linked transcript. Not financial advice.</p>
  </section>`;
}

function aiCapexSection() {
  // Card chrome only — content renders client-side from data/ai-capex.json,
  // lazy-fetched on first tab activation by loadAiCapex() in app.js. SEC XBRL
  // CapEx for major AI infrastructure buyers: aggregate this-FY-vs-last-FY + per-company comparison.
  return `<section class="card" id="ai-capex-section">
    <header class="card-header">
      <h2 class="card-title">AI buildout spending</h2>
      <span class="card-eyebrow" id="ai-capex-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to use the AI CapEx signal', `<p>Separate <b>infrastructure demand</b> from <b>investment quality</b>. Rising aggregate CapEx can support chip, networking, power, and data-center suppliers, but it can also pressure the buyers&rsquo; margins and free cash flow when spending outruns revenue. Start with management&rsquo;s latest full-year outlook, then compare SEC-reported CapEx growth with revenue growth and the current run-rate before checking supplier backlog/guidance and each ticker&rsquo;s Grade. Guidance definitions differ by company and remain separate from reported cash CapEx; fiscal years also differ.</p>`)}
    <div id="ai-capex-root" class="ai-capex-root">Loading AI CapEx…</div>
    <div id="ai-capex-empty" class="ai-capex-empty" hidden>AI CapEx data will appear after the next daily build refresh.</div>
    <p class="hint">How this spending compares with the railroad and telecom buildouts: <a href="?tab=history-rhymes">Booms &amp; busts</a>.</p>
  </section>`;
}

function ramPricesSection() {
  // Card chrome only — content renders client-side from data/ram-prices.json,
  // lazy-fetched on first tab activation by loadRamPrices() in app.js.
  // Wholesale DRAM spot (TrendForce/DRAMeXchange) + US retail DDR5 kit prices
  // (WhereIsMyRam), with % increases over 1d/7d/30d/1y.
  return `<section class="card" id="ram-prices-section">
    <header class="card-header">
      <h2 class="card-title">Memory pricing cycle</h2>
      <span class="card-eyebrow" id="ram-prices-eyebrow" aria-live="polite"></span>
    </header>
    <div data-owner-only>${infoNote('How to use the memory-cycle signal', `<p>Start with the <b>trade posture</b>, then require upstream and downstream confirmation. Wholesale DRAM spot usually moves first; US retail shows whether the pressure is passing through to finished DDR5 kits. Retail confirmation uses the median move and breadth across reasonably stocked categories because a scarce configuration can distort the all-kit composite. Tightening favors memory-supplier pricing-power research; easing can relieve system-builder input costs. Verify the move against supplier guidance, relative strength, earnings risk, and each ticker&rsquo;s Grade before acting. Spot data: TrendForce / DRAMeXchange; retail data: WhereIsMyRam.</p>`)}</div>
    <div id="ram-prices-root" class="ram-prices-root">Loading RAM prices&hellip;</div>
    <div id="ram-prices-empty" class="ram-prices-empty" hidden>RAM price data will appear after the next Friday refresh (usually in the afternoon ET).</div>
    <p class="hint">Spot prices are per chip/module in USD (session average); retail prices are per kit in USD (lowest in-stock offer / category average). Sources are scraped best-effort and can go stale. Not financial advice.</p>
  </section>`;
}

function acceleratorPricesSection() {
  // Public GPU-cloud marketplace and provider prices, normalized to one GPU
  // hour and tracked daily in data/accelerator-prices.json.
  return `<section class="card" id="accelerator-prices-section">
    <header class="card-header">
      <h2 class="card-title">GPU cloud prices</h2>
      <span class="card-eyebrow" id="accelerator-prices-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to read the compute-cost chart', `<p>First choose one accelerator so every number on the desk refers to the <b>same GPU model</b>. The chart is daily rental-price history in USD per GPU-hour: the thicker line is the cross-provider median and the thinner colored lines are individual provider / market lanes. A <b>falling line means compute is getting cheaper</b>; a rising line means it is getting more expensive. Use Spot to inspect interruptible capacity, On-demand for standard rentals, or All for the broad blended read. The 7-day and 30-day cards compare like-for-like daily snapshots; “Building” means not enough calendar history exists yet. These are rental list prices, not chip selling prices or provider revenue, and a posted rate does not prove capacity was available. Vast.ai rows are medians of verified rentable offers; CoreWeave, Runpod and Lambda rows are provider-published prices.</p>`) }
    <div id="accelerator-prices-root" class="ap-root">Loading GPU cloud prices&hellip;</div>
    <div id="accelerator-prices-empty" class="ap-empty" hidden>Accelerator price data will appear after the next Friday refresh (usually in the afternoon ET).</div>
    <p class="hint">Public list and marketplace prices only. Taxes, storage, networking, commitments, negotiated discounts, interruption risk and actual capacity can change the effective cost. Not financial advice. Falling rents and what they did to past builders: <a href="?tab=history-rhymes">Booms &amp; busts</a>.</p>
  </section>`;
}

function centralBankGoldSection() {
  return `<section class="card" id="central-bank-gold-section">
    <header class="card-header">
      <h2 class="card-title">Central-bank gold</h2>
      <span class="card-eyebrow" id="central-bank-gold-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to read official-sector gold demand', `<p>Use the two series for different questions. <b>Global net demand</b> is the World Gold Council / Metals Focus quarterly estimate of purchases minus sales, including activity that may not yet be publicly reported. <b>Country holdings</b> are official reported reserves compiled from IMF IFS and central-bank sources; reporting dates vary and can lag. The country table shows each bank&rsquo;s latest known tonnes, gold&rsquo;s share of its reserves, and changes over roughly three and twelve months. A rising total supports the structural gold-demand backdrop, but it is not a short-term entry signal for gold or miners &mdash; confirm price, real yields, the dollar, valuation and each ticker&rsquo;s Grade.</p>`)}
    <div id="central-bank-gold-root" class="cbg-root">Loading central-bank gold data&hellip;</div>
    <div id="central-bank-gold-empty" class="cbg-empty" hidden>Central-bank gold data will appear after the next daily build refresh.</div>
    <p class="hint">Holdings are latest reported by country and may have different as-of dates. Global demand is an estimate and can be revised; it will not equal the sum of disclosed country changes. Sources: World Gold Council, IMF IFS, central banks and Metals Focus. Not financial advice.</p>
  </section>`;
}

function searchInterestSection() {
  // Google Trends relative interest, collected once weekly on the free API
  // tier by refresh-search-interest.mjs and lazy-loaded on first tab entry.
  return `<section class="card" id="search-interest-section">
    <header class="card-header">
      <h2 class="card-title">Search interest</h2>
      <span class="card-eyebrow" id="search-interest-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to use search interest', `<p>Search attention is a <b>participation signal</b>, not a buy signal. Start with the 7-day change to find themes entering public attention, then check whether price, volume, catalysts and fundamentals confirm the move in related assets. A surge without market confirmation can be curiosity, controversy or late-cycle crowding. Interest is Google Trends&rsquo; relative 0&ndash;100 index, normalized here against the same <em>stock market</em> anchor so themes can be compared; it is not absolute search volume.</p>`)}
    <div id="search-interest-root" class="si-root">Loading search interest&hellip;</div>
    <div id="search-interest-empty" class="si-empty" hidden>Search-interest data will appear after the next weekly refresh.</div>
    <p class="hint">US Google Search interest over the trailing 90 days, refreshed weekly on the free API tier. Source: Google Trends via SerpApi. Not financial advice.</p>
  </section>`;
}

function commoditiesSection() {
  // Card chrome only — content renders client-side from data/commodities.json,
  // lazy-fetched on first tab activation by loadCommodities() in app.js.
  // Sixteen equity-relevant commodity, input-cost and demand signals: energy
  // (WTI crude, natural gas), precious metals (gold, silver), softs (cocoa,
  // cotton, coffee, sugar, palm oil), industrial inputs (copper, lumber,
  // potash, lithium), freight (container
  // rates, Baltic Dry) and used-vehicle values.
  return `<section class="card" id="commodities-section">
    <header class="card-header">
      <h2 class="card-title">Commodities &amp; equity impact</h2>
      <span class="card-eyebrow" id="commodities-eyebrow" aria-live="polite"></span>
    </header>
    <div data-owner-only>${infoNote('How to use commodity signals', `<p>Start with the <b>trade posture</b>, then separate input-cost pressure from demand. Crude and natural gas are revenue for producers and a cost for fuel-heavy and power-hungry businesses; copper is a read on global growth and grid build-outs. Gold and silver can reflect the dollar, real yields, safe-haven demand and, for silver, industrial demand; rising cocoa or coffee can hurt exposed buyers, while rising Baltic Dry can signal firmer industrial demand. The desk compares market series over 30 days and monthly series month over month so a noisy one-day move does not outrank a persistent trend. Aged observations are excluded from the decision desk but remain visible in detail. Use the impact label and linked tickers to confirm whether the move is transmitting through relative strength, volume, pricing actions, miner economics, and margin guidance before acting. Items marked <b>proxy</b> track an ETF rather than the native spot benchmark.</p>`)}</div>
    <div id="commodities-root" class="commodities-root">Loading commodities&hellip;</div>
    <div id="commodities-empty" class="commodities-empty" hidden>Commodity data will appear after the next daily build refresh.</div>
    <p class="hint">Futures are front-month continuous contracts (daily settles); FRED series are monthly and publish on a lag. Proxy ETFs track direction, not the spot level. Scraped overlays are best-effort and can go stale. Not financial advice.</p>
  </section>`;
}

function ipoCreditSection() {
  // Card chrome only — content renders client-side from data/ipo-credit.json,
  // lazy-fetched on first tab activation by loadIpoCredit() in app.js.
  // Shown under Capital raises on the Capital markets page. Quarterly IPO
  // counts, market-wide SEC raise-filing counts, and the national credit
  // backdrop (FRED G.19
  // revolving credit, H.8 bank deposits, NY Fed household debt & credit).
  return `<section class="card" id="ipo-credit-section">
    <header class="card-header">
      <h2 class="card-title">IPOs &amp; credit</h2>
      <span class="card-eyebrow" id="ipo-credit-eyebrow" aria-live="polite"></span>
    </header>
    <div data-owner-only>${infoNote('How to use capital availability', `<p>Start with the <b>upcoming IPO calendar</b> for the scheduled date, expected raise, proposed share-price range, and sector, then use the <b>trade posture</b> to judge the broader funding window. Dates and terms can change until pricing. Bond issuance shows whether companies can borrow, but an investment-grade-led month is not the same as broad access for riskier issuers. IPO counts are adjusted to a quarter run-rate before comparison with the completed prior quarter, and SPAC share is shown because a SPAC-heavy calendar can overstate conventional equity appetite. Bank deposits indicate funding stability; revolving and NY Fed balances describe household leverage, not immediate default stress. Confirm an open window with high-yield participation, improving ex-SPAC IPO pace, and stable deposits. Treat filing counts as activity rather than unique companies, and inspect the underlying sleeve before changing exposure.</p>`)}</div>
    <div id="ipo-credit-root" class="ipo-credit-root">Loading IPOs &amp; credit&hellip;</div>
    <div id="ipo-credit-empty" class="ipo-credit-empty" hidden>IPO &amp; credit data will appear after the next daily build refresh.</div>
    <p class="hint">Upcoming IPO dates and terms are estimates until priced and may be postponed or withdrawn. IPO counts include SPACs and small-caps. Filing counts are filings, not companies. FRED series publish on a lag (G.19 ~2 months, H.8 ~1 week); the NY Fed report is quarterly. Not financial advice.</p>
  </section>`;
}

function bottomTrackerSection() {
  return `<section class="card" id="bottom-tracker-section">
    <header class="card-header">
      <h2 class="card-title">Bottom tracker</h2>
      <span class="card-eyebrow" id="bottom-tracker-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How this read is staged', `<p>A 10% drop from the three-year high only opens the checklist. It is not a bottom. <b>Damage slowing</b> means the catalyst is easing, both credit spreads have stopped widening, and earnings downgrades are less severe. Price can still fall. <b>A bottom may be forming</b> only after both spreads have started narrowing, funding stress is not rising, and SPY and QQQ are at least 3% off the decline low with that low at least 10 sessions old. A close back under either low cancels it.</p><p>An <b>emerging recovery</b> keeps that forming evidence, adds broader participation and a higher low, and requires a forming read on a recent session. <b>Stronger confirmation</b> adds a 200-day hold, improving earnings forecasts, and stable credit, after the prior recent read was already an emerging recovery. Liquidity and valuation are shown. One missing credit series does not pass. No combination proves the final low.</p>`)}
    <div id="bottom-tracker-root" class="btm-root">Loading bottom tracker&hellip;</div>
    <div id="bottom-odds" hidden></div>
  </section>`;
}

function pendingBuyoutsSection() {
  return `<section class="card" id="pending-buyouts-section">
    <header class="card-header">
      <h2 class="card-title">Pending buyouts</h2>
      <span class="card-eyebrow" id="pending-buyouts-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to use the buyout tracker', `<p>The evidence ladder is <b>Rumor &rarr; Reported talks &rarr; Definitive agreement &rarr; Regulatory / vote pending &rarr; Expected close</b>. These are public-source labels, not hard completion probabilities. For cash deals, consideration per share is the stated offer; stock and mixed consideration can move with the buyer&rsquo;s shares. Premium to the unaffected price is shown only when a cited source states it. <b>Estimated equity value</b> is consideration per share multiplied by current implied shares outstanding&mdash;an estimate, not enterprise value. Rumors keep undisclosed price, premium, spread, and close fields blank. A wide deal spread can reflect regulatory, financing, timing, or break risk&mdash;never assume it is free money. A price shown without a currency sign is in the target&rsquo;s home-market currency (most listings outside the US).</p>`)}
    <div class="pb-summary" id="pending-buyouts-summary" aria-live="polite"></div>
    <div class="pb-controls" role="toolbar" aria-label="Filter pending buyouts">
      <label class="pb-search"><span class="sr-only">Search buyouts</span><input id="pending-buyouts-search" type="search" placeholder="Target, ticker, or buyer&hellip;" autocomplete="off" spellcheck="false" /></label>
      <div class="pb-status-filter" role="radiogroup" aria-label="Filter by deal status">
        <button type="button" class="pb-pill is-on" data-pb-status="all" role="radio" aria-checked="true">All</button>
        <button type="button" class="pb-pill" data-pb-status="rumor" role="radio" aria-checked="false">Rumor</button>
        <button type="button" class="pb-pill" data-pb-status="active_talks" role="radio" aria-checked="false">Talks</button>
        <button type="button" class="pb-pill" data-pb-status="announced" role="radio" aria-checked="false">Definitive</button>
        <button type="button" class="pb-pill" data-pb-status="regulatory_vote" role="radio" aria-checked="false">Reg / vote</button>
        <button type="button" class="pb-pill" data-pb-status="expected_close" role="radio" aria-checked="false">Close</button>
      </div>
      <label class="pb-field"><span>Type</span><select id="pending-buyouts-type" aria-label="Filter buyouts by consideration type"><option value="all">All types</option><option value="cash">Cash</option><option value="stock">Stock</option><option value="mixed">Mixed</option><option value="special">Special</option><option value="rumor">Rumor</option></select></label>
      <label class="pb-field"><span>Sort</span><select id="pending-buyouts-sort" aria-label="Sort pending buyouts"><option value="close">Expected close</option><option value="spread">Largest spread</option><option value="value">Largest equity value</option><option value="latest">Latest public update</option><option value="alpha">Target A&ndash;Z</option></select></label>
      <span id="pending-buyouts-view" class="pb-view"></span>
    </div>
    <div id="pending-buyouts-root" class="pb-root">Loading pending buyouts&hellip;</div>
    <div id="pending-buyouts-empty" class="pb-empty" hidden>No deals match these filters.</div>
    <p class="hint">Definitive terms come from an active merger-arbitrage feed with a cited source per deal; recent linked coverage supplies stage evidence and corroboration counts. A site count measures distinct publishers found, not deal probability. Verify filings, announcements, regulatory dockets, and vote materials before trading. Refreshed by the scheduled full build. Not financial advice.</p>
  </section>`;
}

function spilloverSection() {
  // Card chrome only — content renders client-side from data/spillover-pairs.json,
  // lazy-fetched on first tab activation by loadSpillover() in app.js. The Event
  // Spillover Matrix (docs/event-spillover.md): same-sector earnings read-through
  // across the FULL tracked universe (sector groups derived from SECTORS; the
  // 2026-07-19 banks pilot proved the method). ANALYTICAL ONLY — it maps
  // correlation, it never suggests trades.
  return `<section class="card" id="spillover-section">
    <header class="card-header">
      <h2 class="card-title">Event spillover</h2>
      <span class="card-eyebrow" id="spillover-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('What is this?', `<p>When a company reports earnings, its <b>same-sector peers</b> move too &mdash; this matrix measures that <b>read-through</b> across the whole tracked universe, grouped into sector complexes (semis &amp; memory, software, banks, payments, consumer, healthcare, space, &hellip;), each with its sector ETF. For every driver&rarr;follower pair inside a group it estimates the <b>event-window beta</b> (how much of the driver's print-day move the follower echoes, Newey-West significance, shrunk toward the pooled sector beta on small samples), the <b>direction hit rate</b>, and whether the follower's <b>options already price</b> the echo (its ATM implied move vs its realized average). Pairs must clear fixed statistical gates (R&sup2;, significance after a false-discovery correction run across every sector's pairs, &ge;60% direction consistency) to count as qualified. Upcoming driver events show both engines' expected follower moves &mdash; sector-routed (via the ETF) and direct-pair &mdash; with the running forward accuracy of each. Forward direction hit rate stays hidden until an engine has at least six resolved events. <b>This is a correlation map, not a trade signal</b>: nothing here is a recommendation to buy or sell anything.</p>`)}
    <div id="spillover-root" class="spill-root">Loading event spillover&hellip;</div>
    <div id="spillover-empty" class="spill-empty" hidden>Spillover data will appear after the next daily build refresh.</div>
    <section id="book-spill" class="book-view" hidden></section>
    <p class="hint">Event betas re-estimate once per trading day; event depth accumulates from the earnings-history store. Sector prints cluster (bank mornings especially), so many windows carry shared-print/CPI-week flags &mdash; shown, not hidden. Names with no same-sector peer tracked are listed rather than dropped. Analytical only. Not financial advice.</p>
  </section>`;
}

// Quant labs has its own Owner page since 2026-11-16 (it was a view of Owner
// Lab, which had grown to seven views). The old ?tab=quant&lab=labs link
// still opens it.
function quantLabsSection() {
  return `<section class="card" id="quant-labs-section">
    <header class="card-header"><h2 class="card-title">Quant labs</h2><span class="card-eyebrow">Owner · measurement only</span></header>
    <div class="owner-lab-intro"><div><h3>How likely, how honest, and would it survive a recount?</h3><p>The chance of a 10% or 20% market fall and of a recovery, fitted on S&amp;P 500 history since 1962; a check of every chance, score and range the site states against what happened; what the grade and the trades lean on; each stock's volatility forecast against its option prices; what changed in the annual and quarterly reports; and a registry that counts every attempt behind a result. No AI. Nothing here changes a pick, a grade or the Track Record.</p></div><button type="button" class="book-more" data-owner-labs-refresh>Refresh labs</button></div>
    <p class="hint" id="owner-labs-status" role="status" aria-live="polite">The labs load on first open.</p>
    <div id="quant-labs-root" class="evb-root rgl-root slp-root ql-root"></div>
  </section>`;
}

// Irregularity radar (2026-12-04, Owner · Quant labs page): stock-only shocks,
// unusual volume and decoupled pairs linked to the news beside them. Rendered
// by scripts/render/irregularity-radar-client.mjs from irregularity-radar.json.
function irregularityRadarSection() {
  return `<section class="card" id="irregularity-radar-section">
    <header class="card-header"><h2 class="card-title">Irregularity radar</h2><span class="card-eyebrow" id="irregularity-radar-eyebrow" aria-live="polite">Owner · last five sessions</span></header>
    <p class="hint">What moved oddly in the covered stocks this week, and whether a news event, a filing or earnings sits next to it. Rules only, no AI. A look-at-this list, not a signal: nothing here changes a pick, a grade or an engine.</p>
    <div id="irregularity-radar-root" class="irr-root" aria-live="polite"></div>
  </section>`;
}

// Options vol board (2026-12-10, Owner · Quant labs page): tastytrade's
// market metrics for every covered name and the checks against our own IV
// history and report dates. Rendered by scripts/render/broker-vol-client.mjs
// from the Owner-only tastytrade-metrics.json.
function brokerVolSection() {
  return `<section class="card" id="broker-vol-section">
    <header class="card-header"><h2 class="card-title">Options vol board</h2><span class="card-eyebrow" id="broker-vol-eyebrow" aria-live="polite">Owner · tastytrade</span></header>
    <p class="hint">Each covered name's options pricing from the tastytrade API: IV against its own past year (rank and percentile), against what the stock has actually moved (30-day realized), IV by expiry, beta, borrow and the next report. Read once each build; no AI.</p>
    <div id="broker-vol-root" class="irr-root" aria-live="polite"></div>
  </section>`;
}

// Valuation lab (2026-11-17, Owner · Research): eight valuation methods on
// inputs the Owner can change, in 28 market and political environments,
// compared with the market price, last year and the analysts. Rendered by
// scripts/render/valuation-lab-client.mjs from valuation-lab.json.
function valuationLabSection() {
  return `<section class="card" id="valuation-lab-section">
    <header class="card-header"><h2 class="card-title">Valuation lab</h2><span class="card-eyebrow">Owner · price discovery</span></header>
    <div class="owner-lab-intro"><div><h3>What is it worth, and what is the market seeing?</h3><p>A price is what the last buyer was willing to pay. This page values a stock eight ways (cash flow, an earnings path, peer multiples, its own past multiples, growth-adjusted P/E, rate-justified earnings power, book value plus excess returns and the analysts' target), blends them with weights you set, and compares the answer with the market price. Move any input (rates, growth, margins, multiples, the market, the dollar, oil, taxes, tariffs, which party holds power) or pick one of 28 environments, and every number updates. Then it works backwards: what today's price assumes, which input matters most, the range of outcomes, how the company compares with last year and with the analysts, and what the analysts or the model may be missing. No AI. Nothing here changes a pick or a grade.</p></div></div>
    <p class="hint" id="valuation-lab-status" role="status" aria-live="polite">The lab loads on first open.</p>
    <div id="valuation-lab-root" class="vl-root"></div>
  </section>`;
}

// What drives each stock (2026-12-28, Owner · Research): every stock by the
// force that put it where it is against its 200-day average. Rendered by
// scripts/render/stock-drivers-client.mjs from stock-drivers.json.
function stockDriversSection() {
  return `<section class="card" id="stock-drivers-section">
    <header class="card-header"><h2 class="card-title">What drives each stock</h2><span class="card-eyebrow">Owner · which force is in charge</span></header>
    <div class="owner-lab-intro"><div><h3>One main driver usually sets the price. Which one is it now?</h3><p>Every stock’s distance from its 200-day average is split into four parts that add up: the market, its sector, fundamentals, and the part where the stock was re-priced by itself. The biggest one is in charge until another takes over. This explains a price; it does not forecast one, and no pick, grade or engine reads it.</p></div></div>
    <p class="hint" id="stock-drivers-status" role="status" aria-live="polite">Loads on first open.</p>
    <div id="stock-drivers-root"></div>
  </section>`;
}

function quantSection() {
  return `<section class="card" id="quant-section">
    <header class="card-header"><h2 class="card-title">Owner Lab</h2><span class="card-eyebrow" id="quant-eyebrow" aria-live="polite"></span></header>
    <p class="hint">Explore unusual market readings, or inspect the records and tests behind the research. Sizing tools sit on their own desks: the position checker on Open picks, the DCA dial on Stock picks, and risk caps on Sector rotation and Leveraged ETFs.</p>
    <div class="owner-lab-tabs" role="tablist" aria-label="Owner Lab views">
      <button type="button" role="tab" id="owner-tab-research" data-owner-view="research" aria-controls="owner-panel-research" aria-selected="true">Research screens</button>
      <button type="button" role="tab" id="owner-tab-diagnostics" data-owner-view="diagnostics" aria-controls="owner-panel-diagnostics" aria-selected="false" tabindex="-1">Diagnostics</button>
      <button type="button" role="tab" id="owner-tab-evidence" data-owner-view="evidence" aria-controls="owner-panel-evidence" aria-selected="false" tabindex="-1">Evidence</button>
      <button type="button" role="tab" id="owner-tab-regime" data-owner-view="regime" aria-controls="owner-panel-regime" aria-selected="false" tabindex="-1">Regime Lab</button>
      <button type="button" role="tab" id="owner-tab-loop" data-owner-view="loop" aria-controls="owner-panel-loop" aria-selected="false" tabindex="-1">Loop</button>
    </div>
    <section id="owner-panel-research" class="owner-lab-panel" data-owner-panel="research" role="tabpanel" aria-labelledby="owner-tab-research">
      <div class="owner-lab-intro"><div><h3>What stands out?</h3><p>Research candidates from the latest stored build. An unusual reading alone does not establish a trade.</p></div><button type="button" class="book-more" data-owner-research-refresh>Refresh research</button></div>
      <div id="quant-root" class="quant-root">Open this view to load the research snapshot.</div>
      <div id="quant-empty" class="quant-empty" hidden>No research snapshot is available yet.</div>
      <details class="research-details owner-lab-help"><summary>Screen definitions and educational playbook</summary>
    ${infoNote('What is this?', `<p>Statistical screens quants actually run, over the same data the rest of the site already collects. <b>Regime conditioning</b> &mdash; every build first classifies the tape on four axes (volatility: VIX + term structure + SPY realized vol; trend vs range: SPY efficiency ratio + higher-highs/lower-lows; risk-on/off: the Market Analysis tape; earnings-heavy vs quiet: share of the universe reporting inside ~2 weeks). The single-name sigma screen keeps a fixed 3&sigma; bar in every regime; VRP &ldquo;rich&rdquo; needs a bigger z when high vol makes fat premium normal, pair-spread &ldquo;stretched&rdquo; widens in high vol and tightens in calm tape, and term-structure inversions are down-weighted through earnings-heavy stretches. Rows are never hidden by regime &mdash; only badged and re-ordered &mdash; and the strip at the top shows the bars in force. <b>Vol risk premium</b> &mdash; each name&rsquo;s ATM ~30-day implied vol minus its 30-day realized vol, z-scored against the name&rsquo;s own derived history: persistently positive is the premium option sellers harvest; an extreme z flags premium unusually rich (or cheap) vs that name&rsquo;s norm. <b>Pairs</b> &mdash; within-industry pairs whose daily returns correlate &ge;0.60, watched on two spreads: the <em>hedged</em> price spread lnA &minus; &beta;&middot;lnB, with &beta; from a <b>one-year Engle-Granger regression</b> whose residual ADF test (vs the MacKinnon 5% bar) supplies a <b>cointegrated</b> badge &mdash; read on both a 60-day and a ~1-year horizon (some pairs only mean-revert on one), with a rolling hedge-ratio drift check, a corr-stability-across-lookbacks badge, and a factor match grade (SPY-beta / size / momentum gaps + a liquidity floor) &mdash; and the implied-vol spread vs its 120-day norm (relative options mispricing between peers). <b>Vol surface</b> &mdash; term-structure slope (~90d vs ~30d ATM; inverted = near-term stress, badged when the name&rsquo;s own print is inside ~5 weeks &mdash; event vol loading the front is expected) and 25&Delta; put&minus;call skew per name; their z-scores activate automatically once enough surface history accumulates. <b>Dispersion</b> &mdash; an implied-correlation proxy from SPY&rsquo;s IV vs the cap-weighted basket of tracked large-caps: high = index options rich relative to single names. Multi-screen overlap, 3&sigma; price moves with expected moves, and post-earnings drift are on the public Unusual options trades, Rising volatility and Earnings results pages. Everything is deterministic &mdash; fixed formulas, documented windows and threshold tables, no AI and no cross-sectional curve-fitting.</p>`)}
    <div class="quant-playbook">
      <div class="quant-sub">The classical playbook (educational &mdash; not signals, not advice)</div>
      <div class="quant-tbl-wrap"><table class="quant-tbl quant-play-tbl">
        <thead><tr><th>Situation</th><th>What quants typically do</th><th>Why it works (and when it doesn't)</th></tr></thead>
        <tbody>
          <tr><td>Price z &ge; +3&sigma; (overbought)</td><td>Mean-reversion fade / sell call premium</td><td>Statistically stretched; fades work best range-bound &mdash; and fail in strong trends</td></tr>
          <tr><td>Price z &le; &minus;3&sigma; (oversold)</td><td>Mean-reversion long / sell put premium</td><td>Same logic inverted; falling knives trend too</td></tr>
          <tr><td>Pair spread z &ge; &plusmn;2&sigma;</td><td>Long the cheap leg, short the rich leg</td><td>Classic stat-arb entry &mdash; only if the spread actually mean-reverts (see the cointegration + half-life badges)</td></tr>
          <tr><td>Regime shifts (calm&rarr;crisis, range&rarr;trend)</td><td>Re-check the tape before trusting a fade</td><td>Even a 3&sigma; deviation can keep stretching in a strong trend; the strip at the top shows the current regime</td></tr>
          <tr><td>Fresh 3&sigma; daily move, IV still low</td><td>Buy volatility (straddles/strangles)</td><td>Realized-vol spikes often lead IV expansion</td></tr>
          <tr><td>Inside 1&sigma; expected move, IV rich</td><td>Sell premium outside the 3&sigma; band</td><td>High theoretical win rate &mdash; with severe tail risk when it breaks</td></tr>
          <tr><td>Position sizing</td><td>Size so a 3&sigma; adverse move risks ~0.5&ndash;1% of capital</td><td>Volatility-aware sizing; stops beyond 3&sigma; of recent range avoid noise shakeouts</td></tr>
        </tbody>
      </table></div>
    </div>
      <p class="hint">A z-score measures distance from the usual reading in standard deviations. Percentiles compare a company with its own history. These statistical screens are analytical, not validated trading strategies.</p>
      </details>
    </section>
    <section id="owner-panel-diagnostics" class="owner-lab-panel" data-owner-panel="diagnostics" role="tabpanel" aria-labelledby="owner-tab-diagnostics" hidden>
      <div class="owner-lab-intro"><div><h3>Inspect the research records</h3><p>Open only the record you need. These records do not feed back into the live grade. To see one company's grade breakdown, evidence, relationships and grader log together, use <button type="button" class="link-btn" data-owner-use-record data-wf-go="unified-signal-engine">Company record in the Unified Signal Engine</button>.</p></div><button type="button" class="book-more" data-owner-diagnostics-refresh>Refresh opened records</button></div>
      <p class="hint" id="owner-diagnostics-status" role="status" aria-live="polite">Records load on first open and stay on that snapshot until you request a refresh.</p>
      <section id="book-evidence" class="book-view" hidden></section>
      <section id="book-link" class="book-view" hidden></section>
      <section id="book-rejections" class="book-view" hidden></section>
      <section class="evb-section" id="cost-history-section" aria-labelledby="cost-history-title"><h3 id="cost-history-title">Daily AI cost against the $1 target</h3><div id="cost-history-root" class="evb-root"><p class="hint">Loads with this view.</p></div></section>
    </section>
    <section id="owner-panel-evidence" class="owner-lab-panel" data-owner-panel="evidence" role="tabpanel" aria-labelledby="owner-tab-evidence" hidden>
      <div class="owner-lab-intro"><div><h3>Tests and gates</h3><p>Every open question about the engine, how much evidence each one has, and when it can be decided. Below the board: what every scored name did after each run, the picks against a random control book, and the AI grader's buy-now call. Nothing here feeds back into a grade or a pick.</p></div><button type="button" class="book-more" data-owner-evidence-refresh>Refresh board</button></div>
      <p class="hint" id="owner-evidence-status" role="status" aria-live="polite">The board loads on first open.</p>
      <div id="evidence-board-root" class="evb-root"></div>
    </section>
    <section id="owner-panel-regime" class="owner-lab-panel" data-owner-panel="regime" role="tabpanel" aria-labelledby="owner-tab-regime" hidden>
      <div class="owner-lab-intro"><div><h3>Which market are we in, and what works in it?</h3><p>The market's volatility era and trend character as a six-cell label, computed through the prior close and confirmed over two sessions; the playbook each cell would use, run as paper books beside the live record; today's risk scores and stop ladder; the headline oracle; and the F1-F22 test catalog with the G1-G10 guards. Nothing here changes a pick, a grade or the Track Record.</p></div><button type="button" class="book-more" data-owner-regime-refresh>Refresh lab</button></div>
      <p class="hint" id="owner-regime-status" role="status" aria-live="polite">The lab loads on first open.</p>
      <div id="regime-lab-root" class="evb-root rgl-root"></div>
    </section>
    <section id="owner-panel-loop" class="owner-lab-panel" data-owner-panel="loop" role="tabpanel" aria-labelledby="owner-tab-loop" hidden>
      <div class="owner-lab-intro"><div><h3>Is the engine learning?</h3><p>At every Top Picks run the loop writes down a chance for every scored name (that it moves the grade's way in 5, 10 and 20 sessions, and that the planned option reaches +25% before -50%), then grades those chances once the moves are in. It also replays every trade-grade name's option, picked or not, and checks whether each open-pick rule kept the book out of worse trades. Measurement only unless self-tuning is switched on.</p></div><button type="button" class="book-more" data-owner-loop-refresh>Refresh loop</button></div>
      <p class="hint" id="owner-loop-status" role="status" aria-live="polite">The loop loads on first open.</p>
      <div id="self-loop-root" class="evb-root rgl-root slp-root"></div>
    </section>
  </section>`;
}

// One trading day across (08:00 to 20:00 ET), one row per job, a dot at
// each scheduled start. The shaded band is the regular session.
// The dots come from the same schedule the header's "next update" line reads.
const REFRESH_SCHEDULE = refreshScheduleFactory();
const REFRESH_DAY_JOBS = ['brief', 'build', 'picks', 'flow', 'oi', 'calls', 'weekly'].map((key) => {
  const job = REFRESH_SCHEDULE.JOBS[key];
  const tag = (min) => (key === 'weekly' ? 'Fri ' : '') + (job.approx ? '~' : '') + REFRESH_SCHEDULE.clock(min) +
    (key === 'calls' && min >= 19 * 60 ? ' (calls only)' : '') + ' ET' + (job.lateNote ? ' (' + job.lateNote + ')' : '');
  return [job.label, job.runs.map((min) => [min / 60, tag(min)])];
});
function refreshDayTimelineHtml() {
  const from = 8, to = 20, pct = (h) => ((h - from) / (to - from) * 100).toFixed(2) + '%';
  const ticks = [];
  for (let h = from; h <= to; h += 2) ticks.push(`<span class="rdt-tick" style="left:${pct(h)}">${h > 12 ? h - 12 : h}${h >= 12 ? 'p' : 'a'}</span>`);
  const rows = REFRESH_DAY_JOBS.map(([label, runs]) => `<div class="rdt-row"><span class="rdt-label">${label}</span><span class="rdt-track">${runs.map(([h, t]) => `<i class="rdt-dot" style="left:${pct(h)}" title="${label}: ${t}"></i>`).join('')}</span></div>`).join('');
  return `<figure class="rdt" aria-label="Scheduled refresh times on a trading day, Eastern Time">
      <div class="rdt-row rdt-axis"><span class="rdt-label"></span><span class="rdt-track"><span class="rdt-session" style="left:${pct(9.5)};width:calc(${pct(16)} - ${pct(9.5)})"></span>${ticks.join('')}</span></div>
      ${rows}
      <figcaption>Each dot is a scheduled start, Eastern Time. The shaded band is the regular session (9:30 a.m. to 4:00 p.m.). Hover a dot for its time. On a weekday market holiday only the two earnings-call runs and a Friday&rsquo;s weekly job go ahead; on a 1:00 p.m. early close there is no 15:30 Top Picks run and no 14:30 or 15:30 build. The weekly Alt Data job is set for Friday 11:30 a.m., but GitHub&rsquo;s scheduler has started it between about 2:30 and 5:00 p.m. every week since September, so that data lands in the afternoon.</figcaption>
    </figure>`;
}

// Learn & help: every word the tap-to-define popovers explain, in one list.
function glossarySection() {
  const rows = Object.entries(GLOSSARY).sort((a, b) => a[1].term.localeCompare(b[1].term)).map(([key, g]) =>
    // A link to an Owner-only page (the Strategy builder) is hidden for public
    // visitors, who would otherwise land back on Home.
    `<div id="gl-${key}"><dt>${htmlEscape(g.term)}</dt><dd>${htmlEscape(g.def)}${g.tab ? ` <a href="/?tab=${g.tab}"${OWNER_PAGE_IDS.includes(g.tab) ? ' data-owner-only' : ''}>See it in use</a>` : ''}</dd></div>`).join('');
  return `<section class="card" id="glossary-section">
    <header class="card-header"><div><span class="card-eyebrow">Learn &amp; help</span><h2 class="card-title">Words used on this site</h2></div></header>
    <p class="hint">Tap a dotted word anywhere on the site to see its meaning. This is the full list.</p>
    <dl class="gl-list">${rows}</dl>
  </section>`;
}

function marketMapSection() {
  return `<section class="card" id="market-map-section">
    <header class="card-header"><div><span class="card-eyebrow">Stocks · every tracked name</span><h2 class="card-title">Market map</h2></div><span class="card-eyebrow" id="mm-asof"></span></header>
    <div id="mm-root"><p class="mm-empty">Loading the market map&hellip;</p></div>
    <p class="hint">Rebuilt at every full build from daily closes, the option chains and FINRA short interest. Hover or tap a dot, a cell or a chart for the numbers; click a stock to open it. Not investment advice.</p>
  </section>`;
}

function crowdSection() {
  return `<section class="card" id="crowd-section">
    <header class="card-header"><div><span class="card-eyebrow">Sentiment &amp; odds · positioning and attention</span><h2 class="card-title">Crowd &amp; positioning</h2></div><span class="card-eyebrow" id="crowd-asof"></span></header>
    <div id="crowd-root"><p class="crd-empty">Loading crowd and positioning data&hellip;</p></div>
    <p class="hint">Put/call ratios, futures positioning, margin debt, short selling, borrow fees, Reddit and Wikipedia attention, Kalshi odds and 24/7 stock perps, all from free public sources. Facts and market-implied readings only: nothing here is a recommendation. Not investment advice.</p>
  </section>`;
}

function aiDisruptionSection() {
  // AI disruption tracker (lib/ai-disruption/): rendered client-side from the
  // public ai-disruption.json; the Owner Review and Scorecard tabs read
  // ai-disruption-owner.json after sign-in.
  return `<section class="card" id="ai-disruption-section">
    <header class="card-header"><div><span class="card-eyebrow">Industry trends · what the AI labs ship</span><h2 class="card-title">AI disruption</h2></div><span class="card-eyebrow" id="aid-asof"></span></header>
    ${infoNote('How to read this page', `<p>Every product the big AI labs (OpenAI, Anthropic, Google, Microsoft, Meta and xAI) launch, from their own release notes, tagged with what it does: write slides, take meeting notes, build apps, run a support desk and so on. Each launch gets a <b>customer-capture score</b> from 0 to 100: how ready it is to pull paying customers away from traditional software, from how much of the job it does, how far along it is, whether companies can buy it and how much it works on its own.</p><p>Each launch names the software companies that sell the same thing, and how it could reach them: replacing a core product, changing how a core product earns, or turning a paid add-on into a free feature. A row marked <b>auto</b> was tagged by the site’s rules and not yet checked by a person. This describes products, not stocks.</p>`)}
    <div id="aid-root"><p class="crd-empty">Loading the AI launch log&hellip;</p></div>
    <p class="hint">From the AI labs’ own release notes and news pages, read once a trading day. Facts about products only: nothing here is a recommendation. Not investment advice.</p>
  </section>`;
}

function predictionMarketsSection() {
  // Prediction markets (lib/prediction/): rendered client-side from the public
  // prediction-odds.json; the Owner tabs read prediction-odds-owner.json after
  // sign-in.
  return `<section class="card" id="prediction-markets-section">
    <header class="card-header"><div><span class="card-eyebrow">Sentiment &amp; odds · what traders are betting on</span><h2 class="card-title">Prediction markets</h2></div><span class="card-eyebrow" id="pm-asof"></span></header>
    ${infoNote('How to read this page', `<p>Kalshi and Polymarket let people buy a contract that pays $1 if something happens. A contract trading at 62 cents is the crowd putting a 62% chance on it. This page tracks the contracts that can move stocks: Fed decisions and data releases, tariffs and other policy, elections, wars and ceasefires, oil and gold, crypto, and bets that name a covered company or its leaders.</p><p>Each contract lists the covered stocks it could move. A <b>+</b> link means YES would help that stock and a <b>&minus;</b> link means it would hurt, set in advance from what the event means for the business. A <b>?</b> link names the company or a broad event whose direction has to show in the data first. The prices are the traders&rsquo;, not the site&rsquo;s forecast, and a thin market can move on a single order.</p>`)}
    <div id="pm-root"><p class="crd-empty">Loading prediction market odds&hellip;</p></div>
    <p class="hint">Free public market data from Kalshi and Polymarket, refreshed with each full site update. Facts and market-implied readings only: nothing here is a recommendation. Not investment advice.</p>
  </section>`;
}

function historyRhymesSection() {
  // Booms & busts (lib/history-rhymes.mjs): rendered client-side from the
  // public history-rhymes.json; the Owner-only Stocks tab reads
  // history-rhymes-owner.json after sign-in.
  return `<section class="card" id="history-rhymes-section">
    <header class="card-header"><div><span class="card-eyebrow">History · past booms and busts</span><h2 class="card-title">Booms &amp; busts</h2></div><span class="card-eyebrow" id="history-rhymes-asof"></span></header>
    ${infoNote('How to read this page', `<p>Each case study is a past buildout or credit boom: the British and American railroads, the 1996&ndash;2002 telecom and fiber build, and the 2000s housing boom that ended in the 2008 crisis. Each one is set beside the AI data center buildout. <b>Now vs history</b> has two panels. The AI buildout panel reads six signs that showed up before those busts (SEC spending and revenue, the builders&rsquo; debt, GPU rents and stock prices). The whole-market panel reads six signs that came before past US bear markets (margin debt, stocks against bond yields, bond sales, interest rates, the yield curve and credit spreads), and tests each bust sign against every S&amp;P 500 bear market since 1950. Each panel counts boom signs and bust signs apart. It describes how much today looks like the run-up to past busts; it is not a forecast or a timing signal, and some booms never busted.</p><p>Single-company credit default swap prices are sold by data vendors and are not free, so CDS levels appear only as dated quotes reported in the press, next to free bond-market spreads.</p>`)}
    <div id="history-rhymes-root"><p class="hr-empty">Loading the case studies&hellip;</p></div>
    <p class="hint">Dated facts link to their sources. Computed numbers (house prices, delinquencies, spreads, index moves) come from FRED and index history. Not investment advice.</p>
  </section>`;
}

function whatsChangedSection() {
  return `<section class="card" id="whats-changed-section">
    <header class="card-header"><div><span class="card-eyebrow">Today · since the previous trading day</span><h2 class="card-title">What changed</h2></div><span class="card-eyebrow" id="wc-asof"></span></header>
    <div id="wc-root"><p class="wc-empty">Loading what changed&hellip;</p></div>
    <p class="hint">Each full build saves a small snapshot of what the site shows. This page compares the newest one with the last one from the previous trading day. Not investment advice.</p>
  </section>`;
}

function pastDaySection() {
  return `<section class="card" id="past-day-section">
    <header class="card-header"><div><span class="card-eyebrow">Today · the last year of trading days</span><h2 class="card-title">Past days</h2></div><span class="card-eyebrow" id="pd-asof"></span></header>
    <div id="pd-root"><p class="pd-empty">Loading past days&hellip;</p></div>
    <p class="hint">Daily close-to-close moves for every tracked stock. Tiles are sized by today&rsquo;s company value and grouped by today&rsquo;s sectors, so a past day reads on the same map as today. Not investment advice.</p>
  </section>`;
}

function zeroDteSection() {
  return `<section class="card zdte-card" id="zero-dte-section">
    <header class="card-header"><div><span class="card-eyebrow">Options volume by time to expiry</span><h2 class="card-title">How short-dated is the trading?</h2></div><span class="card-eyebrow" id="zdte-asof"></span></header>
    <div id="zdte-root"><p class="zdte-empty">Loading option volume by expiry&hellip;</p></div>
  </section>`;
}

function earningsWeekSection() {
  return `<section class="card" id="earnings-week-section">
    <header class="card-header"><div><span class="card-eyebrow">Earnings · next 10 days</span><h2 class="card-title">Earnings week ahead</h2></div></header>
    <div id="ewb-root"><p class="ewb-empty">Loading the earnings week&hellip;</p></div>
    <p class="hint">Rebuilt at every full build from the option chains and the stored earnings history. The expected move is read from the at-the-money straddle. Past moves are the next-session close-to-close change. Not investment advice.</p>
  </section>`;
}

function buildTimelineSection() {
  return `<section class="card refresh-schedule" id="refresh-schedule-section">
    <header class="card-header">
      <div><span class="card-eyebrow">Market schedule · ET (America/New_York)</span><h2 class="card-title">Build &amp; refresh timeline</h2></div>
      <span class="card-eyebrow">Weekdays unless noted</span>
    </header>
    <p class="hint">A scheduled start is not a guaranteed publish minute: GitHub runner queues, source latency and validation time vary. A service is live only when its own tab shows the new timestamp. Failed or incomplete runs publish nothing, so the prior coherent snapshot remains visible. The header&rsquo;s time-zone setting converts actual build, scan and headline timestamps; market-session rules stay labeled in ET.</p>
    ${refreshDayTimelineHtml()}
    <div class="refresh-schedule-grid">
      <article class="refresh-schedule-card is-lead"><span>08:30 ET</span><h3>Premarket Brief</h3><p>The lightweight Brief run starts one hour before the bell and refreshes overnight markets, Fear &amp; Greed, macro releases and headlines, then checks every current public evidence desk for material standouts. It becomes live immediately after freshness verification and the private-store push; confirm the timestamp in Brief. The Brief is written again at 11:00, 13:30 and 16:10 (the closing read).</p><em>Brief only &middot; no full chain build</em></article>
      <article class="refresh-schedule-card"><span>09:00 &amp; 19:00 ET</span><h3>Earnings-call summaries</h3><p>Reads newly posted earnings-call transcripts and writes the summaries on Earnings calls. The 09:00 pass picks up calls from the previous evening before the open; the 19:00 pass picks up the day&rsquo;s after-close calls.</p><em>Transcripts only &middot; no full chain build</em></article>
      <article class="refresh-schedule-card"><span>10:00, 11:00, 13:30, 15:30 &amp; 16:10 ET</span><h3>Full market build</h3><p>Refreshes ticker chains and daily/intraday bars, grades, technicals, narratives, calendars, Pending Buyouts, MA Tracker, the Bottom tracker, earnings, Market Analysis and Quant Lab. The 16:10 run captures the completed close; it keeps the 15:30 market themes when that read still has at least four real stories.</p><em>Five evidence windows &middot; no unreliable 09:30 auction build</em></article>
      <article class="refresh-schedule-card"><span>11:00 &amp; 15:30 ET</span><h3>Swing decision desks</h3><p>Runs Top Picks, LEAPS scores, Stock Picks, Sector Rotation and Leveraged ETFs. Other full builds carry the last coherent decisions and ledgers unchanged.</p><em>Twice per market day &middot; aligned evidence</em></article>
      <article class="refresh-schedule-card"><span>Hourly 09:00&ndash;16:00 ET</span><h3>Flow, Volume &amp; Heatmap</h3><p>Re-scans unusual options flow and intraday volume/S&amp;R breaks, then refreshes heatmap price/change fields. The day&rsquo;s closing story is the 16:10 Brief.</p><em>One serialized scan &middot; no partial publish</em></article>
      <article class="refresh-schedule-card"><span>~08:30 and ~17:00 ET</span><h3>Near-term OI</h3><p>The morning pass publishes settled T+1 OI and day-over-day changes. The evening pass adds completed-session volume and Vol/OI positioning; today&rsquo;s net OI does not publish until the next morning. Neither pass runs on a weekday market holiday, and day-over-day changes always compare with the last trading day.</p><em>Two different evidence windows</em></article>
      <article class="refresh-schedule-card"><span>Checked on each full build</span><h3>Central-bank gold</h3><p>Checks the World Gold Council for a new quarterly global-demand estimate and refreshed official country holdings. Source reporting normally lags the current date.</p><em>Quarterly source cadence &middot; last-good carry-forward</em></article>
      <article class="refresh-schedule-card"><span>Fridays, set for 11:30 ET</span><h3>Weekly Alt Data</h3><p>Refreshes Search Interest theme timelines, wholesale and retail RAM prices, and public GPU-cloud rental prices in one weekly job. GitHub&rsquo;s scheduler starts it late, usually between about 2:30 and 5:00 p.m. ET, so each week&rsquo;s numbers land in the afternoon.</p><em>One scan each &middot; Search Interest capped at 40 requests</em></article>
      <article class="refresh-schedule-card"><span>About every 30 seconds while open</span><h3>Live browser overlays</h3><p>Relevant tabs poll live quotes/chains only while visible and the market is regular. These overlays do not replace the stamped build or scanner snapshot and pause outside the session.</p><em>Best-effort request-time data</em></article>
    </div>
    <div class="refresh-schedule-rule"><b>How to verify freshness:</b> use the timestamp inside the service you are reading, not the footer alone. The footer describes the generated shell; scanner-owned data can be newer.</div>
  </section>`;
}

function ivTrendSection() {
  // Card chrome only — content renders client-side from data/iv-trending.json,
  // lazy-fetched on first tab activation by loadIvTrend() in app.js. Every
  // tracked name's current ATM ~30d IV vs its own ~18-month history (z-score,
  // percentile) plus short-term direction (5d/20d IV change, rising streak);
  // elevated-and-climbing names are tiered (surging / trending / building).
  return `<section class="card" id="iv-trend-section">
    <header class="card-header">
      <h2 class="card-title">Trending IV</h2>
      <span class="card-eyebrow" id="iv-trend-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('What is this?', `<p>Each name's <b>constant-maturity ATM ~30-day IV</b> is interpolated between surrounding expirations in total-variance space, which reduces false jumps when the nearest contract rolls. The current read is compared with that name's own daily history using both classical and median/MAD z-scores; the more conservative agreeing magnitude is used, plus percentile, a 5-session ramp, lighter 20-session context, and a short rising streak. Tiers require both statistical elevation and a real percentage expansion in premium. Histories under 60 comparable sessions are labeled <b>provisional</b> and must clear stricter score and z bars. Rising IV says <b>magnitude</b>, not direction, and overlapping momentum inputs are deliberately down-weighted so one climb is not counted three times. Names already rich but no longer climbing are marked <b>Rich</b>, using the site&rsquo;s one IV rule: today&rsquo;s IV in the top fifth of its own history <i>and</i> above the stock&rsquo;s 30-day realized volatility (the same rule the grade, Top Picks and the Strategy builder use).</p>`)}
    <div id="iv-trend-root" class="ivt-root">Loading Trending IV&hellip;</div>
    <div id="iv-trend-empty" class="ivt-empty" hidden>Trending-IV data will appear after the next daily build refresh.</div>
    <p class="hint">IV history accumulates one sample per trading day; names with under a month of samples are excluded. Rich IV is a read on expected move size, not direction. Not financial advice.</p>
    <section id="book-iv-hist" class="book-view" hidden></section>
    <section id="book-iv-price" class="book-view" hidden></section>
  </section>`;
}

function capitalTimelineSection() {
  // Card chrome only. renderCapTimeline() in app.js fills it from
  // capital-raises.json + ipo-credit.json once either has loaded.
  return `<section class="card" id="cap-timeline-section">
    <header class="card-header">
      <h2 class="card-title">Capital markets timeline</h2>
      <span class="card-eyebrow" id="cap-timeline-eyebrow" aria-live="polite"></span>
    </header>
    <div id="cap-timeline-root" class="cap-timeline-root">Loading the timeline…</div>
  </section>`;
}

function capitalRaisesSection() {
  // Card chrome only — renders client-side from data/capital-raises.json,
  // lazy-fetched on first tab activation by loadCapitalRaises() in app.js.
  return `<section class="card" id="capital-raises-section">
    <header class="card-header">
      <h2 class="card-title">Capital raises &amp; buybacks</h2>
      <span class="card-eyebrow" id="capital-raises-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to use financing events', `<p>Start with the <b>verified event mix</b>, then review the newest financing terms before changing exposure. Share issuance expands the float; convertibles can add both leverage and future dilution; straight debt raises interest and refinancing risk without automatically diluting shareholders. Buyback authorizations are only intent until the company actually purchases shares. Only headlines that explicitly name the issuer and transaction enter the risk totals. Ambiguous ticker associations and insider-sale wording remain in the review ledger. Amounts shown from SEC filings are context and may describe a different reporting period, so confirm the offering price, coupon, maturity, conversion terms, share count, and use of proceeds at the linked source.</p>`)}
    <div id="capital-raises-root" class="capital-raises-root">Loading capital raises…</div>
    <div id="capital-raises-empty" class="capital-raises-empty" hidden>No capital-raise headlines flagged recently — check back after the next refresh.</div>
  </section>`;
}

function f13Section() {
  // Card chrome only — content renders client-side from data/13f.json,
  // fetched lazily on first tab activation by loadF13() in app.js. The
  // data file contains full collected manager disclosures alongside the
  // quarterly change summaries; see lib/ownership-13f.mjs for the schema.
  return `<section class="card" id="f13-section">
    <header class="card-header">
      <h2 class="card-title">Who owns what</h2>
      <span class="card-eyebrow" id="f13-eyebrow" aria-live="polite"></span>
    </header>
    <div data-owner-only>${infoNote('How to use SEC ownership signals', `<p><b>13F:</b> start with share-direction breadth. A stock added by many managers is stronger evidence than a large dollar change from one manager; dollar value also includes price drift, and filings can arrive 45 days after quarter-end. <b>Form 4:</b> code P open-market purchases are separated from code S sales and from grants, option exercises, gifts and tax withholding. Insider sales can reflect diversification or taxes, so no filing supplies an entry by itself. Open the ticker in Grade and confirm the current trend, catalyst, valuation and risk.</p>`)}</div>
    <div id="f13-root" class="f13-root">Loading SEC ownership filings…</div>
    <div id="f13-empty" class="f13-empty" hidden>SEC ownership filings will appear after the next daily build refresh.</div>
  </section>`;
}

function unusualFlowSection() {
  // Card chrome only — the per-ticker rows and contract chips render
  // client-side from the inline manifest in app.js. Populated by the hourly
  // GitHub Actions scan (scripts/scan-unusual.mjs). The controls bar
  // (search/side/hot-only/sort + collapse-all) and the section collapse
  // chevron are also wired in app.js. Rows render collapsed by default so
  // the section stays a scannable list of headers.
  return `<section class="card flow-card" id="flow-section">
    <header class="card-header flow-card-header">
      <button type="button" id="flow-collapse" class="flow-collapse-btn" aria-expanded="true" aria-controls="flow-body" title="Collapse section">
        <svg class="flow-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
        <h2 class="card-title">Unusual options flow</h2>
      </button>
      <span class="card-eyebrow" id="flow-eyebrow" aria-live="polite"></span>
    </header>
    <div id="flow-body" class="flow-body">
      <div data-owner-only>${infoNote('What counts as unusual flow?', `<p>Discovery stays broad: 5–50% OTM contracts with vol &gt; OI that picked up at least the stock&rsquo;s own bar this hour remain visible as block/sweep candidates. The bar is 1% of the stock&rsquo;s normal full-day option volume for contracts expiring within 2 weeks (0.5% further out), between 500 and 4,000 contracts (250 to 2,000 further out); a stock with under a week of history uses 4,000 / 2,000. The first scan after the 9:30 open counts each contract&rsquo;s volume since the open. The <strong>decision queue</strong> is stricter: it credits only ask/above-ask execution, requires material premium (normally $100k, or $50k when repeated, or $25k when aggressive demand spans multiple strikes), rejects quoted spreads wider than 35% of midpoint, and demands extra support for far-OTM or penny contracts. Midpoint prints remain evidence but are not called directional, and an old or closed-session scan is never called executable. Each chip shows <strong>volume-to-OI</strong> and hourly premium; 🔥 ×N marks repeats over five trading days. A single hour&rsquo;s flags are a <strong>small sample</strong> &mdash; treat one print as a watch, not a confirmed positioning shift. FINRA ATS volume is shown as a <strong>secondary, delayed context signal</strong> with dark-pool share of matching weekly consolidated volume and week-over-week change; it never changes the live flow direction or actionability call. Flow is a watchlist input, not an entry: calls can be sold, puts can be hedges, and every read still needs confirmation from the underlying price, volume, and structure. Hourly scan of the nearest expiration, the next two weekly ones and the next monthly.</p>`)}</div>
      <div id="flow-decision" class="flow-decision" aria-live="polite"></div>
      <div class="flow-controls" role="toolbar" aria-label="Filter unusual flow">
        <label class="flow-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="search" id="flow-search-input" placeholder="Search ticker (e.g. NVDA, TSLA)" autocomplete="off" spellcheck="false" />
          <button type="button" id="flow-search-clear" class="flow-search-clear" aria-label="Clear search" hidden>&times;</button>
        </label>
        <div class="flow-side-filter" role="radiogroup" aria-label="Filter by side">
          <button type="button" class="flow-pill is-on" data-side="all" role="radio" aria-checked="true">All</button>
          <button type="button" class="flow-pill" data-side="call" role="radio" aria-checked="false">Calls</button>
          <button type="button" class="flow-pill" data-side="put" role="radio" aria-checked="false">Puts</button>
        </div>
        <label class="flow-toggle">
          <input type="checkbox" id="flow-near-only" />
          <span>Near-term ≤14d</span>
        </label>
        <label class="flow-toggle">
          <input type="checkbox" id="flow-repeat-only" />
          <span>🔥 Repeats only</span>
        </label>
        <label class="flow-sort">
          <select id="flow-sort-select" aria-label="Sort">
            <option value="delta">Biggest hourly delta</option>
            <option value="contracts">Most contracts</option>
            <option value="volume">Most total volume</option>
            <option value="premium">Biggest premium (this hr)</option>
            <option value="repeats">Most 🔥 repeats</option>
            <option value="calls">Calls first (call premium share)</option>
            <option value="puts">Puts first (put premium share)</option>
            <option value="expiry">Soonest expiry</option>
            <option value="sector">Sector</option>
            <option value="alpha">A → Z</option>
          </select>
        </label>
        <button type="button" id="flow-expand-toggle" class="flow-action-btn" aria-pressed="true">Expand all</button>
        <button type="button" id="flow-export-csv" class="flow-action-btn csv-export-btn" title="Download visible rows as CSV">Export CSV</button>
      </div>
      <div id="flow-summary" class="flow-summary" hidden></div>
      <div id="flow-sectors" class="flow-sectors" hidden></div>
      <div id="flow-list" class="flow-list" role="list"></div>
      <div id="flow-empty" class="flow-empty" hidden>No unusual flow flagged in the latest scan.</div>
      <div id="flow-no-results" class="flow-empty" hidden>No tickers match these filters.</div>
    </div>
  </section>`;
}

function patternLabSection() {
  return `<section class="card" id="pattern-lab-section">
    <header class="card-header">
      <h2 class="card-title">Pattern lab</h2>
      <span class="card-eyebrow" id="pattern-lab-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('How to read this page', '<p>Six research studies with Overview, Charts, and sortable Tables views. Stock studies request two years of daily closes; actual coverage is listed in the page. Index seasonality keeps its separate long history. Nothing here replaces a grade, Daily index moves, or Overnight markets, and nothing here is a position. Seasonality is the close-to-close price change, without dividends. Counts can include overlapping observations. Read the unit on each figure: a full month, a full window, or one day.</p>')}
    <div id="pattern-lab-root" class="pat-root">Loading pattern lab&hellip;</div>
  </section>`;
}

function movingAverageTrackerSection() {
  return `<section class="card ma-track-card" id="ma-tracker-section">
    <header class="card-header">
      <h2 class="card-title">Moving-average crossover tracker</h2>
      <span class="card-eyebrow" id="ma-tracker-eyebrow" aria-live="polite"></span>
    </header>
    <div data-owner-only>${infoNote('How crossover priority is ranked', `<p>The desk watches every tracked stock against its <b>20, 50, 100 and 200-day simple moving averages</b> and surfaces only levels within 5% of the latest regular-session price. The 0&ndash;100 priority score is deterministic, not a probability: proximity contributes up to 50 points, a contracting gap 25, aligned 1-day/5-day momentum 20, relative volume 5, and nearby-average confluence 5 (the total is capped at 100). &ldquo;Likely&rdquo; requires a high score, a contracting gap and aligned five-session momentum. A cross is a watch trigger, not a trade by itself; confirm the close, volume, broader trend and event risk.</p>`)}</div>
    <div id="ma-tracker-root" class="ma-track-root">Loading moving-average tracker&hellip;</div>
    <div id="ma-tracker-empty" class="quant-empty" hidden>No tracked stock is currently within 5% of a monitored moving average.</div>
    <section id="book-ma-dist" class="book-view" hidden></section>
  </section>`;
}

function gexSection() {
  // Card shell only — the per-ticker gamma-exposure heatmap renders
  // client-side in scripts/render/app-js.mjs (computeGex/renderGex). It
  // computes an OI-based GEX proxy (Γ × OI × 100 × spot² × 1%) for every strike and
  // expiration from the baked per-ticker chain (data/<SYM>.json, lazy-loaded
  // via the shared fetchChain()), so it works for any tracked name with no
  // bake-time data file of its own. The <select> is populated from
  // MANIFEST.symbols at init.
  return `<section class="card gex-card" id="gex-section">
    <header class="card-header">
      <h2 class="card-title">Gamma exposure (GEX)</h2>
      <span class="card-eyebrow" id="gex-eyebrow" aria-live="polite"></span>
    </header>
    ${infoNote('What is gamma exposure (GEX)?', `<p>This is an open-interest-based <strong>GEX proxy</strong> per strike and expiration: <code>Γ × OI × 100 × spot² × 1%</code>, with Black-Scholes gamma computed from each contract's implied vol. The display applies the conventional call-positive / put-negative convention, so a cell is call GEX minus put GEX. That convention is useful for locating concentrations, walls, and a model-implied flip, but <strong>open interest does not reveal whether dealers are actually long or short each contract</strong>. The sign is therefore a scenario proxy, not observed dealer inventory. It is a snapshot of listed OI at one scan, not a time series and not a dealer-inventory count.</p>
      <p>Rows are strikes centered on spot; columns are expirations, near-term first, and <strong>Net&nbsp;Σ proxy</strong> sums the shown expirations. The largest call- and put-side gamma concentrations form the <strong>gamma call wall</strong> (<span class="gex-key-pos">CW</span>) and <strong>gamma put wall</strong> (<span class="gex-key-neg">PW</span>). The open-interest tracker below has its own <strong>OI walls</strong>: the strikes with the most open contracts in the next two weekly expirations and the next monthly. The two can name different strikes because gamma weighs each contract by how close it is to spot and to expiry, across eight expirations. A <span class="gex-key-pos">positive proxy</span> carries a stabilizing/pinning bias under the conventional sign assumption; a <span class="gex-key-neg">negative proxy</span> carries an amplifying bias. Confirm those scenarios with actual price and share volume rather than treating the sign as fact. OI is end-of-session data published the next morning; only spot refreshes intraday.</p>`)}
    <div class="gex-controls" role="toolbar" aria-label="Gamma exposure controls">
      <div class="gex-control gex-control-ticker">
        <span class="gex-control-label" id="gex-symbol-label">Ticker</span>
        <div class="combo gex-combo" id="gex-symbol-combo">
          <input type="text" id="gex-symbol" role="combobox"
                 aria-expanded="false" aria-controls="gex-symbol-listbox"
                 aria-autocomplete="list" aria-labelledby="gex-symbol-label"
                 placeholder="Search ticker — e.g. SPY, NVDA…"
                 autocomplete="off" spellcheck="false">
          <button type="button" class="combo-clear" id="gex-symbol-clear" aria-label="Clear" tabindex="-1">&times;</button>
          <ul id="gex-symbol-listbox" role="listbox" hidden></ul>
        </div>
      </div>
      <label class="gex-control">
        <span class="gex-control-label">Strike range</span>
        <select id="gex-range" aria-label="Strike range">
          <option value="near">Near (±12)</option>
          <option value="mid" selected>Mid (±22)</option>
          <option value="wide">Wide (±40)</option>
        </select>
      </label>
      <button type="button" id="gex-refresh" class="gex-action-btn" title="Re-fetch the live spot and recompute">Refresh</button>
    </div>
    <div id="gex-summary" class="gex-summary"></div>
    <div class="gex-grid-wrap"><div id="gex-grid" class="gex-grid" role="region" aria-label="GEX heatmap"></div></div>
    <div class="gex-legend" aria-hidden="true">
      <span class="gex-legend-label">Put gamma (−)</span>
      <span class="gex-legend-bar"></span>
      <span class="gex-legend-label">Call gamma (+)</span>
    </div>
    <div id="gex-empty" class="gex-empty" hidden></div>
  </section>`;
}

function oiTrackerSection() {
  // Card shell only — per-ticker rows render client-side from
  // data/oi-tracker.json, lazy-fetched on tab entry (populated by
  // scripts/scan-oi.mjs; the manifest carries only oiMeta). Twice-daily scan,
  // the next two weekly expirations and the next monthly.
  return `<section class="card oi-card" id="oi-section">
    <header class="card-header oi-card-header">
      <button type="button" id="oi-collapse" class="oi-collapse-btn" aria-expanded="true" aria-controls="oi-body" title="Collapse section">
        <svg class="oi-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
        <h2 class="card-title">Near-term OI &amp; gamma squeeze</h2>
      </button>
      <span class="card-eyebrow" id="oi-eyebrow" aria-live="polite"></span>
      <span class="tab-live-state" id="oi-live-state" aria-live="polite"></span>
    </header>
    <div id="oi-body" class="oi-body">
      ${infoNote('How the OI ladder & squeeze score work', `<p>Start with the <strong>positioning desk</strong>: it identifies the strongest current squeeze candidate, distinguishes a 4–5/5 setup from a watch-only concentration, and states the price/flow evidence that must confirm or invalidate it. The ladder shows the top 12 highest-OI strikes across this week's and next week's expirations. The <strong>Gamma Squeeze Score</strong> (0–5) awards a call strike within 10% above spot holding at least 1.5× the open interest of its nearby strikes (and 1,000+ contracts) · C/P ratio ≥ 2:1 · call-wall Vol/OI ≥ 1.5× · an overhead call wall within 7.5% · material ask-side call flow aligned to that wall's strike and expiration. FINRA short interest (% float, days-to-cover, and change vs prior cycle) appears beside the setup as <strong>secondary squeeze fuel</strong> but does not alter the five-point gamma score. A score of <strong>4–5</strong> is a potential setup, not an entry. Strikes with <strong>OI &gt; 1000</strong> get a chip; ΔOI chips fire at <strong>+30%</strong> and <strong>+100%</strong>. The 08:30 ET pass refreshes settled T+1 OI and ΔOI; the 17:00 ET pass refreshes completed-session volume and Vol/OI while carrying that settled OI observation until the next morning. OI and short interest are lagged: price must still break and hold the wall with live share volume. Twice-monthly FINRA short interest.</p>`)}
      <div id="oi-decision" class="flow-decision oi-decision flow-decision-empty" aria-live="polite"></div>
      <div class="oi-controls" role="toolbar" aria-label="Filter OI tracker">
        <label class="oi-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="search" id="oi-search-input" placeholder="Search ticker (e.g. NVDA, TSLA)" autocomplete="off" spellcheck="false" />
          <button type="button" id="oi-search-clear" class="oi-search-clear" aria-label="Clear search" hidden>&times;</button>
        </label>
        <label class="oi-toggle">
          <input type="checkbox" id="oi-flagged-only" />
          <span>Flagged only (score ≥ 4)</span>
        </label>
        <label class="oi-sort">
          <span class="oi-sort-label">Sort</span>
          <select id="oi-sort-select" aria-label="Sort">
            <option value="score">Gamma score</option>
            <option value="oi">Total OI</option>
            <option value="cp">Most calls per put</option>
            <option value="delta">Biggest OI change %</option>
            <option value="callwall">Nearest OI call wall</option>
            <option value="putwall">Nearest OI put wall</option>
            <option value="sector">Sector</option>
            <option value="alpha">A → Z</option>
          </select>
        </label>
        <button type="button" id="oi-expand-toggle" class="oi-action-btn" aria-pressed="false">Expand all</button>
      </div>
      <div id="oi-list" class="oi-list" role="list"></div>
      <div id="oi-empty" class="oi-empty" hidden>Waiting for the first OI scan to land.</div>
      <div id="oi-no-results" class="oi-empty" hidden>No tickers match these filters.</div>
      <section id="book-walls" class="book-view" hidden></section>
    </div>
  </section>`;
}

function volumeFlagsSection() {
  // Card shell only — the per-ticker rows render client-side from
  // data/volume-flags.json, lazy-fetched on tab entry (populated by
  // scripts/scan-unusual.mjs's volume pass; the manifest carries only
  // volumeFlagsMeta). See lib/volume-flags.mjs for the classification rules.
  return `<section class="card vol-card" id="vol-section">
    <header class="card-header">
      <h2 class="card-title">Volume &amp; S/R breaks</h2>
      <span class="card-eyebrow" id="vol-eyebrow" aria-live="polite"></span>
      <div class="vol-head-legend vol-hour-legend" aria-label="How to read the hour bars">
        <span class="vol-head-legend-title">Hour bars, open to close</span>
        <span><i class="vol-lg-bar is-up"></i>Price up</span>
        <span><i class="vol-lg-bar is-dn"></i>Price down</span>
        <span><i class="vol-lg-bar is-flat"></i>Flat</span>
        <span><i class="vol-lg-bar is-quiet"></i>Not flagged</span>
        <span><i class="vol-lg-sr is-up"></i>Broke resistance</span>
        <span><i class="vol-lg-sr is-dn"></i>Broke support</span>
        <span class="vol-head-legend-note">Taller means more volume than usual for that hour.</span>
      </div>
    </header>
    ${infoNote('How the volume flags work', `<p>Each window's volume is compared with the share of a normal day that usually trades in it. That pace is measured from these stocks' own recent sessions (the last 20 the scan logged; until five are logged, a curve measured from 14 sessions in May and June 2026): about 16% of the day by 10:00, a third by 11:00, slower through midday, and about a quarter in the last hour, closing auction included. The grade's volume vote reads the session so far (volume since the open against that pace) rather than the busiest single window. <strong>≥1.2×</strong> expected pace is a participation watch; <strong>≥1.5×</strong> is the stronger action threshold. The required price move adapts to each ticker's ATR (roughly half an ATR, bounded at 0.6–2.0%) so a quiet utility and a volatile semiconductor are not judged by the same fixed move. At/after 16:00 ET, full-day volume <strong>≥1.3×</strong> the 20D average flags as EOD. Support/resistance uses the prior completed sessions only plus an ATR-scaled crossing buffer; Strong Alert requires ≥1.5×, Watch is 0.8–1.5×, and &lt;0.8× is Likely Fakeout.</p>
    <p>Each row reads <em>Vol actual / expected · ratio</em> — shares traded in that bucket vs. the bucket's share of the 20-day average, and the multiple between them. The trailing % is the price change across the bucket. A flag leans <span class="vol-key-up">bullish</span> when price is up on heavy volume (real demand) and <span class="vol-key-dn">bearish</span> when price is down on heavy volume (real selling pressure).</p>
    <p>Each card also carries a <strong>follow-the-case verdict</strong> — whether the volume evidence says to <em>follow</em> the bull or bear case (heavy volume confirmed the move), <em>wait for confirmation</em> (heavy participation but no decisive direction yet), or <em>not follow</em> it (a weak move or a likely fakeout, prone to fading). Expand a ticker to read the verdict's reasoning in full.</p>
    <p>Names are grouped by sector and <strong>collapsed by default</strong> — click a sector header to open it, then a ticker to expand its hour-by-hour breakdown with the reasoning. Each row's one-line summary shows its strongest flag, bullish/bearish lean, peak hour ratio, and EOD move, and a six-bar <strong>intraday volume profile</strong> — one bar per session hour (open → close), taller where volume ran hotter and tinted <span class="vol-key-up">green</span>/<span class="vol-key-dn">red</span> by that hour's price direction — so you can see <em>when</em> the heavy tape hit (the open, midday, or into the close) without expanding. <em>Group by sector</em> and <em>Expand all</em> toggle the layout.</p>`)}
    <div id="vol-decision" class="flow-decision vol-decision flow-decision-empty" aria-live="polite"></div>
    <div class="vol-controls" role="toolbar" aria-label="Filter volume flags">
      <label class="vol-search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input type="search" id="vol-search-input" placeholder="Search ticker (e.g. NVDA, TSLA)" autocomplete="off" spellcheck="false" />
        <button type="button" id="vol-search-clear" class="vol-search-clear" aria-label="Clear search" hidden>&times;</button>
      </label>
      <div class="vol-filter" role="radiogroup" aria-label="Filter by flag type">
        <button type="button" class="vol-pill is-on" data-vol-filter="all" role="radio" aria-checked="true">All</button>
        <button type="button" class="vol-pill" data-vol-filter="hourly" role="radio" aria-checked="false">Hourly</button>
        <button type="button" class="vol-pill" data-vol-filter="sr" role="radio" aria-checked="false">S/R breaks</button>
        <button type="button" class="vol-pill" data-vol-filter="eod" role="radio" aria-checked="false">EOD</button>
      </div>
      <div class="vol-filter vol-lean-filter" role="radiogroup" aria-label="Filter by bullish or bearish lean">
        <button type="button" class="vol-pill is-on" data-vol-lean="all" role="radio" aria-checked="true">Any lean</button>
        <button type="button" class="vol-pill" data-vol-lean="bull" role="radio" aria-checked="false" title="Only tickers whose flagged volume leans bullish (price up on the heavy tape)">Bullish</button>
        <button type="button" class="vol-pill" data-vol-lean="bear" role="radio" aria-checked="false" title="Only tickers whose flagged volume leans bearish (price down on the heavy tape)">Bearish</button>
      </div>
      <div class="vol-toggles">
        <button type="button" id="vol-group-btn" class="vol-pill vol-toggle-pill is-on" aria-pressed="true" title="Group tickers under collapsible sector sections">Group by sector</button>
        <button type="button" id="vol-expand-btn" class="vol-pill vol-toggle-pill" aria-pressed="false" title="Expand or collapse every ticker's hour-by-hour detail">Expand all</button>
      </div>
      <label class="vol-sort">
        <span class="vol-sort-label">Sort</span>
        <select id="vol-sort-select" aria-label="Sort volume flags">
          <option value="ratio">Hottest hour ratio</option>
          <option value="verdict">Verdict (follow first)</option>
          <option value="eod">EOD day ratio</option>
          <option value="dayvol">Day volume</option>
          <option value="move">Largest day move</option>
          <option value="sr">S/R break conviction</option>
          <option value="grade">Grade score (bullish first)</option>
          <option value="sector">Sector</option>
          <option value="alpha">A → Z</option>
        </select>
      </label>
    </div>
    <div id="vol-summary" aria-live="polite"></div>
    <div id="vol-list" class="vol-list" role="list"></div>
    <div id="vol-empty" class="vol-empty" hidden>No volume or S/R-break flags in the latest scan.</div>
    <div id="vol-no-results" class="vol-empty" hidden>No tickers match these filters.</div>
  </section>`;
}

function volumeCalendarSection() {
  // Historical daily-volume tracker. The client joins each ticker's persisted
  // priceSeries {t,c,v} with index-calendar.json so the calendar can distinguish
  // stock-specific leadership/laggard behavior from a broad tape move.
  return `<section class="card vol-cal-card" id="vol-cal-section">
    <header class="card-header">
      <div>
        <span class="card-kicker">Daily participation</span>
        <h2 class="card-title">Stock volume calendar</h2>
      </div>
      <span class="card-eyebrow" id="vol-cal-eyebrow" aria-live="polite"></span>
      <div class="vol-cal-legend vol-head-legend" aria-label="Volume comparison legend">
        <span><i class="is-above"></i>Above its 20-day average</span>
        <span><i class="is-below"></i>Below its 20-day average</span>
        <span><i class="is-strong"></i>1.3× or 0.7× and beyond</span>
      </div>
    </header>
    <p class="hint">Search for a stock, then select a session. Every completed day is compared with the prior 20-session average: green marks above-average participation and blue marks below-average participation. The detail card cross-checks SPY, QQQ, IWM and SMH to show whether the stock led or lagged the tape.</p>
    ${infoNote('How to read the volume calendar', `<p>The comparison uses the <b>prior 20 completed sessions</b>, excluding the day being judged, so a volume shock cannot inflate its own baseline. Every eligible session is marked above or below average; stronger deviations at <b>&ge;1.30&times;</b> or <b>&le;0.70&times;</b> receive extra emphasis. An in-progress session shows its shares traded but is not classified against a full-day average.</p><p><b>Leader / laggard</b> compares the stock&rsquo;s close-to-close move with the median move of the available SPY, QQQ and IWM benchmarks. A gap of at least 0.50 percentage points is leadership; minus 0.50 points is lagging; smaller gaps are in line. Same-day reputable headlines are shown as a <em>likely catalyst</em>, never asserted as proven cause. If the tracked feed has no dated headline, the summary stays honest and describes only the observable price, volume and index context. Not financial advice.</p>`)}
    <div class="vol-cal-controls" role="toolbar" aria-label="Stock volume calendar controls">
      <label class="vol-cal-symbol-field">
        <span>Ticker</span>
        <span class="vol-cal-symbol-search">
          <input id="vol-cal-symbol" type="search" list="vol-cal-symbol-list" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Search ticker" aria-label="Search ticker for the volume calendar" aria-describedby="vol-cal-symbol-status">
          <datalist id="vol-cal-symbol-list"></datalist>
          <button type="button" id="vol-cal-symbol-go">View</button>
        </span>
        <small id="vol-cal-symbol-status" class="vol-cal-symbol-status" aria-live="polite"></small>
      </label>
    </div>
    <div id="vol-cal-root" class="vol-cal-root" aria-live="polite">Choose a stock to load its volume calendar&hellip;</div>
  </section>`;
}

function compareCompaniesSection() {
  // Side-by-side fundamentals/grade comparator. Pure browser tool — adds
  // tickers as chips, lazy-fetches each data/<SYM>.json + grades.json (all FREE
  // keys), and renders a metric table with the per-row leader highlighted, a
  // %-vs-base delta on every other column, and a plain-language summary. Wired
  // in app.js (initCompare / renderCompare / cmpSearch). The ticker picker is
  // the same custom .combo listbox as the Grade/GEX/Strategy tabs (a native
  // <datalist> here rendered as an unstyled browser popup pinned to the
  // viewport edge).
  return `<section class="card" id="compare-section">
    <header class="card-header">
      <h2 class="card-title">Compare companies</h2>
    </header>
    <p class="hint">Put 2–6 companies side by side. Choose a sector to limit the ticker list to that group, then add the names you want. Each column keeps that company’s color from the price chart. Choose which company the gaps are measured against; every other cell is labeled versus that ticker and shows the number gap, then the percent gap when the reference reading is positive. The first group follows the chart’s 1M, 3M, 6M, YTD, or 1Y window. Switch the chart between return, drawdown, 20-day volatility, implied volatility<span data-owner-only> and grade score</span>, and add SPY, QQQ, IWM, SMH, the average of your picks, or the reference’s sector average as a benchmark line. Valuation and the other accounting rows are the current snapshot. A daily record of those ratios is saved at each bake so a later window can show how they changed. Anything older than one year is dropped. Option contracts are left out.</p>
    <div class="cmp-controls">
      <select id="cmp-sector" class="cmp-sector" aria-label="Filter tickers by sector">
        <option value="">All sectors</option>
      </select>
      <div class="combo" id="cmp-combo">
        <input type="text" id="cmp-input" role="combobox"
               aria-expanded="false" aria-controls="cmp-listbox"
               aria-autocomplete="list"
               aria-label="Add a ticker to compare"
               placeholder="Add ticker — type & press Enter…"
               autocomplete="off" spellcheck="false" maxlength="6">
        <ul id="cmp-listbox" role="listbox" hidden></ul>
      </div>
      <button type="button" class="cmp-btn" id="cmp-add" aria-label="Add ticker">Add</button>
      <button type="button" class="cmp-btn cmp-btn-quick" id="cmp-quick-mega4" title="Compare AAPL, MSFT, GOOGL and AMZN">Mega 4</button>
      <button type="button" class="cmp-btn cmp-btn-ghost" id="cmp-clear">Clear</button>
      <button type="button" class="cmp-btn cmp-btn-ghost" id="cmp-share" title="Copy a link that opens Compare with these names">Copy link</button>
    </div>
    <div id="cmp-chips" class="cmp-chips" aria-label="Selected companies"></div>
    <div id="cmp-ref" class="cmp-ref" hidden>
      <span id="cmp-ref-label" class="cmp-ref-label">Gaps versus</span>
      <div id="cmp-ref-picks" class="cmp-ref-picks" role="radiogroup" aria-labelledby="cmp-ref-label"></div>
    </div>
    <div id="cmp-status" class="opt-status" role="status"></div>
    <div id="cmp-chart-card" class="cmp-chart-card" hidden>
      <div class="cmp-chart-head">
        <div>
          <div class="cmp-chart-eyebrow">Price overlay</div>
          <h3 class="cmp-chart-title">Relative performance</h3>
          <p class="cmp-chart-sub" id="cmp-chart-sub">Daily closes, rebased to 0% on the first shared session.</p>
        </div>
        <div id="cmp-range" class="cmp-range" role="group" aria-label="Comparison chart range">
          <button type="button" class="cmp-range-btn" data-cmp-range="1m" aria-pressed="false">1M</button>
          <button type="button" class="cmp-range-btn is-active" data-cmp-range="3m" aria-pressed="true">3M</button>
          <button type="button" class="cmp-range-btn" data-cmp-range="6m" aria-pressed="false">6M</button>
          <button type="button" class="cmp-range-btn" data-cmp-range="ytd" aria-pressed="false">YTD</button>
          <button type="button" class="cmp-range-btn" data-cmp-range="1y" aria-pressed="false">1Y</button>
        </div>
      </div>
      <div class="cmp-chart-ctl">
        <label>Chart <select id="cmp-mode" aria-label="Chart type"><option value="return">Return %</option><option value="drawdown">Drawdown from high</option><option value="vol">20-day volatility</option><option value="iv">Implied vol</option><option value="grade">Grade score</option></select></label>
        <label>Benchmark <select id="cmp-bench" aria-label="Benchmark line"><option value="">None</option><option value="SPY">SPY</option><option value="QQQ">QQQ</option><option value="IWM">IWM</option><option value="SMH">SMH (semis)</option><option value="avg">Average of selected</option><option value="sector">Sector average</option></select></label>
      </div>
      <div id="cmp-chart-legend" class="cmp-chart-legend" aria-label="Chart legend"></div>
      <div id="cmp-chart" class="cmp-chart"></div>
      <div id="cmp-chart-read" class="cmp-chart-read" aria-live="polite"></div>
    </div>
    <div id="cmp-summary" class="cmp-summary" hidden aria-live="polite"></div>
    <div id="cmp-pillars" class="cmp-pillars" hidden></div>
    <div id="cmp-table-wrap" class="cmp-table-wrap" hidden></div>
    <details id="cmp-tech" class="cmp-tech" open hidden>
      <summary>
        <span class="cmp-tech-copy">
          <b>Market &amp; technicals</b>
          <small>Implied vol, turnover, moving averages, momentum, support and resistance. Same readings as the Grade tab.</small>
        </span>
      </summary>
      <div id="cmp-tech-body"></div>
    </details>
    <details id="cmp-sectors" class="cmp-sectors">
      <summary><span class="cmp-chart-eyebrow">Compare sectors</span> <b>Sectors side by side</b> <small>returns<span data-owner-only>, grades</span> and IV for up to 6 sectors</small></summary>
      <div id="cmp-sectors-body" class="cmp-sectors-body"></div>
    </details>
  </section>`;
}

function optionEvalSection() {
  // The ticker combobox + segmented call/put control + chain selects all
  // bind live in app.js — picking a ticker auto-loads its chain and any
  // change to type/expiry/strike re-grades immediately. No Evaluate button.
  return `<section class="card" id="opt-eval-section">
    <header class="card-header">
      <h2 class="card-title">Grade a ticker</h2>
    </header>
    <p class="hint">Choose a ticker, check whether the entry is ready, then grade the exact call or put. The setup and contract both regrade as fresh quotes arrive.</p>
    <div class="opt-controls">
      <div class="combo" id="symbol-combo">
        <input type="text" id="symbol-input" role="combobox"
               aria-expanded="false" aria-controls="symbol-listbox"
               aria-autocomplete="list"
               aria-label="Search any tracked ticker to grade it"
               placeholder="Search ticker or sector…"
               autocomplete="off" spellcheck="false">
        <button type="button" class="combo-clear" id="symbol-clear" aria-label="Clear" tabindex="-1">&times;</button>
        <ul id="symbol-listbox" role="listbox" hidden></ul>
      </div>
      <span id="opt-cmp-slot" class="opt-cmp-slot"></span>
    </div>
    <div id="opt-eval-status" class="opt-status" role="status"></div>
    <div id="opt-live-quote" class="opt-live" hidden aria-live="polite"></div>
    <div id="opt-live-refresh" class="opt-live-refresh" hidden aria-live="polite"></div>
    <div id="opt-narr-chips" class="opt-narr-chips" hidden aria-label="Narratives this ticker rides"></div>
    <div id="opt-price-host" class="opt-price-host" hidden></div>
    <div id="opt-grade-hist" class="opt-grade-hist" hidden aria-live="polite"></div>
    <div id="opt-analysis" class="opt-analysis" hidden>
      <div class="opt-direction" aria-label="Directional thesis">
        <div class="opt-direction-copy"><span>Thesis side</span><small>Drives both entry timing and the contract grade.</small></div>
        <div class="segmented" role="radiogroup" aria-label="Option type">
          <input type="radio" name="opt-type" id="opt-type-call" value="call" checked>
          <label for="opt-type-call">Calls</label>
          <input type="radio" name="opt-type" id="opt-type-put" value="put">
          <label for="opt-type-put">Puts</label>
        </div>
      </div>
      <div class="opt-tabs" role="tablist" aria-label="Ticker decision workflow">
        <button type="button" class="opt-tab" role="tab" aria-label="Setup and timing" aria-selected="true" aria-controls="opt-tab-pane-tech" id="opt-tab-btn-tech" data-tab="tech">Setup</button>
        <button type="button" class="opt-tab" role="tab" aria-selected="false" aria-controls="opt-tab-pane-contract" id="opt-tab-btn-contract" data-tab="contract">Contract grade</button>
        <button type="button" class="opt-tab" role="tab" aria-selected="false" aria-controls="opt-tab-pane-fund" id="opt-tab-btn-fund" data-tab="fund">Fundamentals</button>
        <button type="button" class="opt-tab" role="tab" aria-selected="false" aria-controls="opt-tab-pane-iv" id="opt-tab-btn-iv" data-tab="iv">Implied vol</button>
        <button type="button" class="opt-tab" role="tab" aria-selected="false" aria-controls="opt-tab-pane-news" id="opt-tab-btn-news" data-tab="news">Grade news</button>
      </div>
      <div class="opt-tab-pane" role="tabpanel" id="opt-tab-pane-tech" aria-labelledby="opt-tab-btn-tech">
        <div id="opt-exec-host" aria-live="polite"></div>
        <section id="opt-technicals" class="opt-tech" hidden aria-label="Technical signals for this ticker">
          <header class="opt-tech-head">
            <h3 class="opt-tech-title">Technical signals</h3>
            <span class="opt-tech-sub">Momentum &amp; recent price structure on the daily chart</span>
          </header>
          <div class="opt-tech-grid" id="opt-tech-grid"></div>
          <p class="opt-tech-foot">Indicators are computed at build time from ~1 year of Yahoo daily closes. Use them as context for your option strike pick — they describe the stock, not the contract itself.</p>
        </section>
      </div>
      <div class="opt-tab-pane" role="tabpanel" id="opt-tab-pane-contract" aria-labelledby="opt-tab-btn-contract" hidden>
        <section id="opt-contract-grade" class="opt-contract-grade" aria-label="Grade a specific contract on this ticker">
          <p class="hint">Pick a call or put, then dial in expiry and strike — the verdict regrades as you go. Or paste one straight from your broker in the card below.</p>
          <div id="opt-pinned-strip" class="opt-pinned-strip" hidden aria-label="Pinned option contracts"></div>
          <div id="opt-chain-row" class="opt-chain-row" hidden>
            <label class="field">
              <span class="field-label">Expiration</span>
              <select id="opt-expiry" aria-label="Expiration"></select>
            </label>
            <label class="field">
              <span class="field-label">Strike</span>
              <select id="opt-strike" aria-label="Strike"></select>
            </label>
          </div>
          <div id="opt-max-pain" class="opt-max-pain" hidden aria-live="polite"></div>
          <div id="opt-toppick" class="opt-toppick" hidden aria-live="polite" aria-label="Top Picks grade for this ticker"></div>
          <div class="opt-result-wrap">
            <div id="opt-result-sticky" class="opt-result-sticky" hidden></div>
            <div id="opt-eval-result" class="opt-result"></div>
          </div>
        </section>
      </div>
      <div class="opt-tab-pane" role="tabpanel" id="opt-tab-pane-fund" aria-labelledby="opt-tab-btn-fund" hidden>
        <section id="opt-fundamentals" class="opt-fund" hidden aria-label="Fundamentals and earnings for this ticker">
          <header class="opt-fund-head">
            <h3 class="opt-fund-title">Fundamentals &amp; earnings</h3>
            <span id="opt-fund-verdict" class="opt-fund-verdict"></span>
          </header>
          <p id="opt-fund-summary" class="opt-fund-summary"></p>
          <div id="opt-fund-recap" class="opt-fund-recap" hidden></div>
          <div class="opt-fund-columns">
            <div class="opt-fund-col opt-fund-pos">
              <div class="opt-fund-col-head">Positives</div>
              <ul id="opt-fund-pos-list" class="opt-fund-list"></ul>
            </div>
            <div class="opt-fund-col opt-fund-neg">
              <div class="opt-fund-col-head">Negatives</div>
              <ul id="opt-fund-neg-list" class="opt-fund-list"></ul>
            </div>
          </div>
          <div id="opt-fund-metrics" class="opt-fund-metrics"></div>
          <div id="opt-fund-segments" class="opt-fund-segments" hidden>
            <div id="opt-fund-seg-product" class="opt-fund-seg-chart"></div>
            <div id="opt-fund-seg-geo" class="opt-fund-seg-chart"></div>
          </div>
          <div class="opt-fund-charts" id="opt-fund-charts">
            <div id="opt-fund-earnings-history"     class="opt-fund-eh" hidden></div>
            <div id="opt-fund-revenue-history"      class="opt-fund-eh" hidden></div>
            <div id="opt-fund-gross-profit-history" class="opt-fund-eh" hidden></div>
            <div id="opt-fund-operating-costs-history" class="opt-fund-eh" hidden></div>
            <div id="opt-fund-net-income-history"   class="opt-fund-eh" hidden></div>
            <div id="opt-fund-fcf-history"          class="opt-fund-eh" hidden></div>
            <div id="opt-fund-net-margin-history"   class="opt-fund-eh" hidden></div>
          </div>
          <div id="opt-fund-earnings-hx" class="opt-fund-ehx" hidden></div>
          <p class="opt-fund-foot">Verdict + bullets are AI-generated from Yahoo's last-reported fundamentals and earnings. For information only — cross-check before trading.</p>
        </section>
      </div>
      <div class="opt-tab-pane" role="tabpanel" id="opt-tab-pane-iv" aria-labelledby="opt-tab-btn-iv" hidden>
        <section id="opt-iv" class="opt-iv" hidden aria-label="Implied vol term structure and rank">
          <header class="opt-iv-head">
            <h3 class="opt-iv-title">Implied volatility</h3>
            <span id="opt-iv-rank" class="opt-iv-rank"></span>
          </header>
          <div class="opt-iv-term" id="opt-iv-term"></div>
          <p class="opt-iv-foot">Term structure plots ATM (call/put average) IV for every expiration in the chain — rising left-to-right is contango, falling is backwardation. IV percentile is the midrank of today’s constant-maturity ~30-day ATM IV inside this name’s own daily history: days strictly below, plus half of the exact ties. A higher percentile means more saved days were cheaper than today. IV rank is where that same reading sits between the lowest and highest saved day, so 100 means it equals the window high and 0 means it equals the window low. Both need 60 days before they are shown.</p>
        </section>
      </div>
      <div class="opt-tab-pane" role="tabpanel" id="opt-tab-pane-news" aria-labelledby="opt-tab-btn-news" hidden>
        <div id="opt-news-pane" class="opt-news-pane"></div>
      </div>
    </div>
    <details class="opt-explainer" id="opt-grade-explainer">
      <summary>How is the contract grade computed?</summary>
      <div class="opt-explainer-body">
        <p>The verdict you see has two halves working together &mdash; a <b>YES / NO buy panel</b> that walks every signal we have, and a short <b>mechanical verdict chip</b> that grades just the contract structure (spread / delta / theta). The panel is the one to read carefully; the chip is a quick mechanical read.</p>
        <h4>YES / NO buy panel</h4>
        <p>This is the one that aims at profitable trades. It collects <b>every</b> reason in play &mdash; not just the first one to break &mdash; and lays them out so you can weigh the full picture:</p>
        <ul>
          <li><b>Hard fails</b> &mdash; mechanical deal-breakers (wide spread, far-OTM delta, bleeding theta, &le;3 DTE, &gt;80% time value with &lt;14 DTE). Any one forces NO and overrides the mechanical verdict to Poor &mdash; no more &ldquo;Mixed&rdquo; sitting next to a NO badge.</li>
          <li><b>What&rsquo;s pulling for / against</b> &mdash; each signal in the stack listed with its weight: news (&plusmn;2), RSI / MACD / volume conviction (&plusmn;1 each), fundamentals verdict (&plusmn;1), macro backdrop (&plusmn;1). The aligned score is the sum &times; direction (+1 for calls, &minus;1 for puts).</li>
          <li><b>Soft warnings</b> &mdash; the 30-DTE theta-acceleration penalty and similar nudges that don&rsquo;t kill the trade but you should know about.</li>
          <li><b>Try this instead</b> &mdash; when NO is driven by a hard fail and the chain has a cleaner alternative, the panel surfaces it: usually a longer expiry (to defuse theta / DTE crunch) or a closer-to-ATM strike (to fix far-OTM delta / wide spread). Click the button to switch the chain dropdowns to that contract and regrade.</li>
        </ul>
        <p><b>Confidence</b> rates how decisive the call is: <em>Strong</em> (aligned score &ge;+3 or two-plus hard fails), <em>Moderate</em> (aligned score &ge;+2), <em>Tentative</em> (clean mechanics, no opposing signals, but no positive conviction either). Take Tentative YES as a green light to consider, not to size in heavy.</p>
        <h4>Mechanical verdict chip</h4>
        <p>A quick read of just spread + delta + theta:</p>
        <ul>
          <li>1+ hard fail &rarr; <b>Poor contract</b> (forced by the buy panel)</li>
          <li>2+ bad grades &rarr; <b>Poor contract</b></li>
          <li>1 bad grade &rarr; <b>Mixed &mdash; proceed with caution</b></li>
          <li>2+ good grades &rarr; <b>Good contract</b></li>
          <li>otherwise &rarr; <b>Acceptable</b></li>
        </ul>
        <p>A clear <b>news tailwind</b> or <b>headwind</b> can nudge an <em>Acceptable</em> verdict to Good or Poor based on the AI-summarized headline sentiment<span class="tip ai-info" tabindex="0" role="button" aria-label="About this AI signal" data-tip="The model reads the recent reputable-publisher headlines fetched per ticker each daily refresh and emits a short paragraph + bullish/neutral/bearish tag.">i</span> (but only when no hard fails are in play).</p>
        <h4>Per-metric thresholds</h4>
        <ul>
          <li><b>Spread:</b> Tight (&le;5% of mid, or absolute spread &le;$0.02, or &le;$0.05 with &le;15% relative), Moderate (5&ndash;15% of mid), Wide (&gt;15%). The absolute-cents floor stops a 1-cent gap on a $0.10 contract from being flagged "Moderate" just because the percentage is high.</li>
          <li><b>Delta:</b> Balanced (0.40&ndash;0.70), Slightly OTM (0.30&ndash;0.40), OTM (0.15&ndash;0.30), Deep ITM (&gt;0.70), Far OTM (&lt;0.15). <em>Assumes a single-leg directional buy</em> — spread sellers (credit spreads, iron condors) read these bands inverted and should ignore the delta grade.</li>
          <li><b>Theta:</b> Slow decay (&lt;1% of mid/day), Normal (1&ndash;3%), Bleeding (&gt;3%). Skipped when mid &lt; $0.10 — a fraction of a cent per day on a nickel contract is just how cheap short-dated options behave, not a real bleed.</li>
          <li><b>Liquidity (open interest):</b> Thin (&lt;10), Light (&lt;100), Liquid (&ge;100)</li>
          <li><b>30d realized vol:</b> Calm (bottom 30% of this name&rsquo;s own history), Normal, Elevated (top 30%)</li>
        </ul>
        <h4>Volume conviction</h4>
        <p>Today&rsquo;s daily volume vs the trailing 20-day average, paired with today&rsquo;s 1-day price move, sorts the print into one of four buckets:</p>
        <ul>
          <li><b>Strong:</b> large move (&ge;1.5%) on heavy volume (&ge;1.5&times; avg) &mdash; real conviction</li>
          <li><b>Indecision:</b> small move (&lt;0.5%) on heavy volume &mdash; accumulation or distribution</li>
          <li><b>Weak:</b> large move on light volume (&lt;0.7&times; avg) &mdash; treat with skepticism (a 10% after-hours pop on 1,000 shares is not 10% of conviction)</li>
          <li><b>None:</b> small move on light volume &mdash; nothing to react to</li>
        </ul>
        <p class="opt-explainer-foot">All thresholds are simple heuristics, not optimal strategies.</p>
      </div>
    </details>
  </section>
  <section class="card" id="opt-manual-section">
    <details class="opt-manual-details">
      <summary class="card-header">
        <h2 class="card-title">Grade your own contract</h2>
        <span class="opt-manual-trigger-sub">paste from your broker</span>
      </summary>
      <div class="opt-manual-body">
        <p class="hint">Paste numbers straight off Robinhood, Schwab, etc. — we strip <code>$</code>, <code>%</code>, commas, and size suffixes. IV / OI / volume are optional; without IV the Greeks are skipped.</p>
        <form id="opt-manual-form" class="opt-manual-grid">
      <label class="opt-manual-field opt-manual-paste">
        <span class="opt-manual-field-label">Paste contract symbol <span class="opt-manual-opt">optional · fills type / strike / expiry</span></span>
        <input id="m-paste" type="text" placeholder="AAPL250117C00150000" autocomplete="off" spellcheck="false">
        <span class="opt-paste-hint" id="m-paste-hint"></span>
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Type</span>
        <select id="m-type">
          <option value="call">Call</option>
          <option value="put">Put</option>
        </select>
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Share price</span>
        <input id="m-spot" type="text" inputmode="decimal" placeholder="100.77" autocomplete="off" required>
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Strike price</span>
        <input id="m-strike" type="text" inputmode="decimal" placeholder="103" autocomplete="off" required>
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Expiration</span>
        <input id="m-expiry" type="date" required>
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Bid</span>
        <input id="m-bid" type="text" inputmode="decimal" placeholder="3.15 (or 3.15 × 55)" autocomplete="off" required>
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Ask</span>
        <input id="m-ask" type="text" inputmode="decimal" placeholder="3.30 (or 3.30 × 74)" autocomplete="off" required>
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Implied volatility <span class="opt-manual-opt">optional</span></span>
        <input id="m-iv" type="text" inputmode="decimal" placeholder="100.81%" autocomplete="off">
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Open interest <span class="opt-manual-opt">optional</span></span>
        <input id="m-oi" type="text" inputmode="numeric" placeholder="996" autocomplete="off">
      </label>
      <label class="opt-manual-field">
        <span class="opt-manual-field-label">Volume <span class="opt-manual-opt">optional</span></span>
        <input id="m-vol" type="text" inputmode="numeric" placeholder="1,251" autocomplete="off">
      </label>
      <button type="submit" class="opt-manual-submit">Grade contract</button>
        </form>
        <div id="opt-manual-status" class="opt-status" role="status"></div>
        <div id="opt-manual-result" class="opt-result"></div>
      </div>
    </details>
  </section>`;
}

function strategiesSection() {
  // Multi-leg options strategy builder. The card shell is static; everything
  // inside #strat-templates, #strat-legs-list, #strat-results is populated
  // by the Strategies module in app-js.mjs once a ticker is picked. Chains
  // and technicals are loaded via the same fetchChain() helper Grade uses
  // — no new data files.
  return `<section class="card strat-card" id="strat-section">
    <header class="card-header">
      <h2 class="card-title">Options strategies</h2>
      <span class="card-eyebrow" id="strat-eyebrow" aria-live="polite"></span>
    </header>
    <p class="hint">Choose a ticker and the desk will match its grade (or its chart tape when the ticker has no grade), volatility regime and event risk to a defined-risk starting structure. You can then edit every leg, price your actual fill, and inspect the expiration payoff.</p>
    <div class="strat-controls">
      <div class="combo" id="strat-symbol-combo">
        <input type="text" id="strat-symbol-input" role="combobox"
               aria-expanded="false" aria-controls="strat-symbol-listbox"
               aria-autocomplete="list"
               aria-label="Search ticker or sector for strategies"
               placeholder="Search ticker or sector…"
               autocomplete="off" spellcheck="false">
        <button type="button" class="combo-clear" id="strat-symbol-clear" aria-label="Clear" tabindex="-1">&times;</button>
        <ul id="strat-symbol-listbox" role="listbox" hidden></ul>
      </div>
      <button type="button" class="strat-btn-ghost" id="strat-clear" hidden>Clear strategy</button>
    </div>
    <section id="strat-starter" class="strat-starter" aria-labelledby="strat-starter-title">
      <div class="strat-starter-head">
        <div>
          <span class="strat-starter-kicker">Start with the thesis</span>
          <h3 id="strat-starter-title">What do you expect the stock to do?</h3>
          <p>Pick the market view first. After you choose a ticker, the desk will load a defined-risk starting structure and test it against the grade, the chart tape, volatility, events, liquidity and payoff.</p>
        </div>
        <span class="strat-starter-step">1 view &rarr; 2 ticker &rarr; 3 verify</span>
      </div>
      <div class="strat-start-grid">
        <button type="button" class="strat-start-card strat-start-bull" data-strat-intent="bull-call-spread" aria-pressed="false">
          <span>Upside</span><b>Bullish, defined risk</b><small>Start with a bull call spread</small>
        </button>
        <button type="button" class="strat-start-card strat-start-bear" data-strat-intent="bear-put-spread" aria-pressed="false">
          <span>Downside</span><b>Bearish, defined risk</b><small>Start with a bear put spread</small>
        </button>
        <button type="button" class="strat-start-card strat-start-move" data-strat-intent="long-straddle" aria-pressed="false">
          <span>Volatility</span><b>Big move, direction unclear</b><small>Start with a long straddle</small>
        </button>
        <button type="button" class="strat-start-card strat-start-range" data-strat-intent="iron-condor" aria-pressed="false">
          <span>Range</span><b>Price stays contained</b><small>Start with an iron condor</small>
        </button>
      </div>
      <div class="strat-start-next">
        <div>
          <span>Quick ticker</span>
          <div class="strat-quick-symbols" aria-label="Popular strategy tickers">
            <button type="button" data-strat-symbol="SPY">SPY</button>
            <button type="button" data-strat-symbol="QQQ">QQQ</button>
            <button type="button" data-strat-symbol="NVDA">NVDA</button>
            <button type="button" data-strat-symbol="TSLA">TSLA</button>
          </div>
        </div>
        <p id="strat-start-read" aria-live="polite">Choose a view, then search any ticker above.</p>
      </div>
      <p class="strat-start-rule"><b>No auto-trade:</b> this only builds the first draft. The live verdict, invalidation, event window, liquidity and reward-to-risk checks decide whether it is actionable.</p>
    </section>
    <div id="strat-status" class="opt-status" role="status"></div>
    <div id="strat-ticker-meta" class="strat-ticker-meta" hidden aria-live="polite"></div>
    <div id="strat-guidance" class="strat-guidance" hidden aria-live="polite"></div>
    <details id="strat-templates" class="strat-templates strat-disclosure" hidden>
      <summary class="strat-disclosure-summary">
        <span><b>All strategy templates</b><small>Directional, volatility, neutral and income structures</small></span>
        <em id="strat-template-summary-meta">12 structures</em>
        <i class="strat-chevron" aria-hidden="true"></i>
      </summary>
      <div class="strat-disclosure-body">
        <div class="strat-tpl-groups">
          <div class="strat-tpl-group">
            <div class="strat-tpl-group-head">Directional</div>
            <div class="strat-tpl-chips" id="strat-tpl-directional"></div>
          </div>
          <div class="strat-tpl-group">
            <div class="strat-tpl-group-head">Volatility</div>
            <div class="strat-tpl-chips" id="strat-tpl-volatility"></div>
          </div>
          <div class="strat-tpl-group">
            <div class="strat-tpl-group-head">Range &amp; neutral</div>
            <div class="strat-tpl-chips" id="strat-tpl-neutral"></div>
          </div>
          <div class="strat-tpl-group">
            <div class="strat-tpl-group-head">Income</div>
            <div class="strat-tpl-chips" id="strat-tpl-income"></div>
          </div>
        </div>
        <p class="strat-tpl-foot">Templates use the nearest expiration and strikes around spot. Treat them as a starting structure, then verify liquidity and edit the legs to match your actual entry.</p>
      </div>
    </details>
    <div id="strat-results" class="strat-results" hidden>
      <header class="strat-results-head">
        <div class="strat-results-head-left">
          <h3 class="strat-section-title" id="strat-name">Custom strategy</h3>
          <span class="strat-bias" id="strat-bias"></span>
        </div>
        <div class="strat-score-wrap" id="strat-score-wrap" hidden>
          <span class="strat-score-label">Strategy score</span>
          <span class="strat-score-chip" id="strat-score-chip"></span>
        </div>
      </header>
      <div class="strat-payoff-wrap strat-payoff-lead">
        <div class="strat-payoff-head">
          <div class="strat-payoff-title">Payoff at expiration <small>shaded green is profit, red is loss; dashed lines mark break-even</small></div>
          <div class="strat-payoff-axis" id="strat-payoff-axis"></div>
        </div>
        <div id="strat-payoff" class="strat-payoff"></div>
      </div>
      <div id="strat-verdict" class="strat-verdict"></div>
      <div id="strat-summary" class="strat-summary"></div>
      <details class="strat-analysis strat-disclosure">
        <summary class="strat-disclosure-summary">
          <span><b>Greeks &amp; score anatomy</b><small>Sensitivity and how the score was built</small></span>
          <em>Full analysis</em>
          <i class="strat-chevron" aria-hidden="true"></i>
        </summary>
        <div class="strat-disclosure-body">
          <div class="strat-results-body">
            <div class="strat-greeks-wrap">
              <div class="strat-greeks-title">Net greeks</div>
              <div id="strat-greeks" class="strat-greeks"></div>
              <div class="strat-score-explain" id="strat-score-explain" hidden></div>
            </div>
          </div>
          <p class="strat-foot">Payoff above is plotted at the nearest leg's expiration. For calendar spreads the far leg is repriced with Black-Scholes at that instant using its chain IV. Max gain / loss is labelled "unlimited" when a naked leg leaves one side open.</p>
        </div>
      </details>
    </div>
    <details id="strat-legs" class="strat-legs strat-disclosure" hidden>
      <summary class="strat-disclosure-summary">
        <span><b>Edit contract legs</b><small>Expiry, strike, quantity and your fill</small></span>
        <em class="strat-leg-counter" id="strat-leg-count">0 legs</em>
        <i class="strat-chevron" aria-hidden="true"></i>
      </summary>
      <div class="strat-disclosure-body strat-legs-body">
        <div class="strat-legs-actions">
          <button type="button" class="strat-btn-ghost" id="strat-add-leg">+ Add leg</button>
        </div>
        <div id="strat-legs-list" class="strat-legs-list" role="list"></div>
        <p class="strat-legs-foot">Each leg prices off the live chain <b>mid</b>. Type a <b>Price</b> to use your own fill; cost, breakeven and P/L then update from that entry.</p>
      </div>
    </details>
  </section>`;
}

export function renderHtml({ symbols, builtAt, builtAtIso, narratives = [], sectorOverviews = {}, recentlyEnded = [], macroHeadlines = [], unusual = null, spots = {}, fearGreed = null, macro = null, volumeFlags = null, marketBackdrop = null, nextFomcDates = [], oi = null, riskFreeRate = null, assetVersion = null, assetVersions = null, renderedAtIso = null, dataDir = null }) {
  const tickerCount = symbols.length;
  // Backfill industry on narratives loaded from older trends.json snapshots
  // (pre-taxonomy builds didn't tag one). Also accept legacy `triggers` as
  // `watchFor` so stale-fallback data still renders red flags. resolveNarrativeIndustry
  // votes from each narrative's longs/shorts so they slot into the right tab
  // even without a fresh AI run.
  const narrativesTagged = narratives.map((n) => {
    const out = {
      ...n,
      industry: n.industry && VALID_INDUSTRY_SET.has(n.industry)
        ? n.industry
        : resolveNarrativeIndustry(n.industry, n.longs || [], n.shorts || []),
    };
    if (!Array.isArray(out.watchFor) || !out.watchFor.length) {
      if (Array.isArray(n.triggers) && n.triggers.length) out.watchFor = n.triggers;
    }
    return out;
  });
  // Manifest is embedded inline so the narratives card + combobox can paint
  // on first frame. Per-ticker chain JSON is still lazy-fetched from
  // data/<SYMBOL>.json on demand.
  // --- Manifest split (private-data migration / Path B) ----------------------
  // The manifest's heavy fields are externalized to sidecars so the committed
  // (public-repo) index.html carries only a non-sensitive SHELL (ticker list,
  // sector taxonomy, freshness-stub meta) plus a `deferred` flag. app.js then
  // fetches two public sidecars and merges them before first paint:
  //   \u2022 data/manifest.json \u2014 unusual-flow snapshot.
  //   \u2022 data/manifest-free.json \u2014 macro
  //     narratives, sector overviews, recently-ended narratives, headlines,
  //     last spots, fear-greed, macro backdrop, market backdrop. Powers the
  //     Narratives / Bonds & USD / Fear & Greed / Grade / Heatmap surfaces.
  // Without dataDir, inline the full manifest (legacy/standalone render).
  // Both sidecars carry provenance that is deliberately separate from the
  // shell's display timestamp. The publish-time freshness gate uses this to
  // prove the sidecars were regenerated from the same bake before the private
  // store is flushed; the browser ignores unknown `_meta` fields.
  const sidecarMeta = {
    dataBuiltAtIso: builtAtIso,
    renderedAtIso: renderedAtIso || assetVersion || builtAtIso,
  };
  const flowManifest = {
    _meta: sidecarMeta,
    unusual: unusual || null,
  };
  const freeManifest = {
    _meta: sidecarMeta,
    narratives: narrativesTagged,
    sectorOverviews: sectorOverviews || {},
    recentlyEnded,
    macroHeadlines,
    spots,
    fearGreed: fearGreed || null,
    macro: macro || null,
    marketBackdrop: marketBackdrop || null,
  };
  const shellManifest = {
    builtAt,
    builtAtIso,
    symbols,
    sectors: SECTORS,
    industries: INDUSTRY_OF_TICKER,
    sectorOrder: SECTOR_ORDER,
    industriesBySector: INDUSTRIES_BY_SECTOR,
    // Manifest diet: the full volume-flags + OI-tracker payloads are lazy-fetched
    // on tab entry; only these tiny freshness-stub metas stay inline.
    volumeFlagsMeta: volumeFlags
      ? { scannedAt: volumeFlags.scannedAt || null, etDate: volumeFlags.etDate || null, marketState: volumeFlags.marketState || null, curveKnots: volumeCurveKnotsOf(volumeFlags) }
      : null,
    nextFomcDates: Array.isArray(nextFomcDates) ? nextFomcDates : [],
    oiMeta: oi
      ? { scannedAt: oi.scannedAt || null, scanType: oi.scanType || null }
      : null,
    // The calculators' risk-free rate. It moves on most builds, so it lives
    // here and not in app.js, which visitors keep until its code changes.
    riskFreeRate: shellRiskFreeRate(riskFreeRate),
  };
  let inlineManifest;
  if (dataDir) {
    try {
      writeFileSync(resolve(dataDir, "manifest.json"), JSON.stringify(flowManifest), "utf8");
      writeFileSync(resolve(dataDir, "manifest-free.json"), JSON.stringify(freeManifest), "utf8");
      inlineManifest = { ...shellManifest, deferred: true };
    } catch (err) {
      // Abort rather than shipping a partial manifest split.
      throw new Error(`manifest sidecar write failed: ${err?.message || err}`, { cause: err });
    }
  } else {
    inlineManifest = { ...shellManifest, ...freeManifest, ...flowManifest };
  }
  const manifestPayload = JSON.stringify(inlineManifest)
    .replace(/</g, "\\u003C").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  // Static assets are served with 1-year immutable caching. Prefer independent
  // content-derived versions so an unchanged multi-megabyte asset keeps its URL
  // across scanner deploys; assetVersion remains a compatibility fallback.
  const legacyAssetVersion = assetVersion || builtAtIso;
  const cacheBustFor = (key) => encodeURIComponent(assetVersions?.[key] || legacyAssetVersion);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<title>Mingstreet</title>
<meta name="description" content="Track stock prices, market data, company fundamentals, earnings and sourced market news." />
<link rel="icon" type="image/svg+xml" href="favicon.svg">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="theme-color" content="#0c0b09">
<meta name="apple-mobile-web-app-title" content="Mingstreet">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta property="og:type" content="website">
<meta property="og:title" content="Mingstreet">
<meta property="og:description" content="Track stock prices, market data, company fundamentals, earnings and sourced market news.">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="Mingstreet">
<meta name="twitter:description" content="Track stock prices, market data, company fundamentals, earnings and sourced market news.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400..600;1,9..144,400..600&family=Hanken+Grotesk:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap">
<link rel="stylesheet" href="styles.css?v=${cacheBustFor("styles")}">
${i18nHeadScript()}
<script>/* Split-view pane: hide the site chrome before first paint. */try{if(window.self!==window.top)document.documentElement.classList.add('is-embed')}catch(e){document.documentElement.classList.add('is-embed')}</script>
</head>
<body>
<div class="pwa-offline" id="pwa-offline" role="status" aria-live="polite" hidden></div>
<a class="skip-content" href="#main-content">Skip to content</a>
<header class="site-header">
  <div class="site-header-inner">
    <div class="site-header-lead">
    <button id="side-nav-toggle" class="icon-btn side-nav-toggle" type="button" aria-label="Toggle navigation menu" aria-expanded="true" aria-controls="side-nav">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
    </button>
    <a class="brand" href="/" aria-label="Mingstreet home">
      <svg class="brand-mark" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        <circle cx="11" cy="11" r="3.3" fill="currentColor"/>
        <circle cx="11" cy="11" r="9" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="1.4 2.6" opacity="0.55"/>
      </svg>
      <span class="brand-word">Mingstreet</span>
    </a>
    </div>
    <nav class="site-nav">
      <button id="cmd-palette-trigger" class="cmd-palette-trigger" type="button" title="Search stocks, pages and themes (⌘K / Ctrl+K)">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <span class="cmd-palette-trigger-label">Search stocks, pages and themes…</span>
        <kbd class="cmd-palette-trigger-kbd" aria-hidden="true">⌘K</kbd>
      </button>
      <a class="discord-btn" href="${DISCORD_INVITE_URL}" target="_blank" rel="noopener" aria-label="Join the Ming Street Discord to discuss market research" title="Join the Discord to discuss market research">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.25.5c1.6.4 2.9 1 4.1 1.8a13.5 13.5 0 0 0-11.5 0c1.2-.8 2.6-1.4 4.1-1.8L11.6 3A19.8 19.8 0 0 0 6.7 4.4 20.6 20.6 0 0 0 3 18.6 19.9 19.9 0 0 0 8 21l.6-.9c-.9-.3-1.7-.7-2.4-1.2.2-.1.4-.3.6-.4a14.2 14.2 0 0 0 12.4 0c.2.1.4.3.6.4-.7.5-1.5.9-2.4 1.2l.6.9a19.9 19.9 0 0 0 5-2.4 20.6 20.6 0 0 0-3.7-14.2ZM9 15.3c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z"/></svg>
        <span>Join Discord</span>
      </a>
      <a class="donate-btn" href="${KO_FI_URL}" target="_blank" rel="noopener" aria-label="Support Mingstreet on Ko-fi" title="Support Mingstreet on Ko-fi">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h14v7a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5Z"/><path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M7.5 11.5c1-1.4 3-1.4 4 0 1-1.4 3-1.4 4 0 0 2.2-2 3.5-4 4.7-2-1.2-4-2.5-4-4.7Z"/></svg>
        <span>Support</span>
      </a>
      <!-- Owner-only intuition journal (journal-client.mjs): hidden until the Owner session is confirmed.
           It sits outside the settings pop-over so it is one tap away on every screen. -->
      <button id="journal-toggle" class="icon-btn" type="button" hidden aria-expanded="false" aria-label="Intuition journal: write and review your market calls" title="Intuition journal (Alt+J)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3Z"/><path d="M5 17a3 3 0 0 1 3-3h11"/><path d="M9 8h6"/></svg>
      </button>
      <div class="workspace-settings" id="workspace-settings">
      <button type="button" class="icon-btn" id="workspace-settings-toggle" aria-label="Open settings" aria-expanded="false" aria-controls="workspace-settings-panel">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--surface)"/><circle cx="15" cy="17" r="3" fill="var(--surface)"/></svg>
      </button>
      <div id="workspace-settings-panel" class="workspace-settings-panel" role="group" aria-label="Display and account settings">
      <label class="time-zone-control" title="Display timestamped data in your local zone or a selected U.S. market zone. Trading schedules stay in ET.">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
        <span class="sr-only">Display time zone</span>
        <select id="time-zone-select" aria-label="Display time zone">
          <option value="local">Local</option>
          <option value="et">ET</option>
          <option value="ct">CT</option>
          <option value="mt">MT</option>
          <option value="pt">PT</option>
          <option value="utc">UTC</option>
        </select>
      </label>
      <!-- Owner-only Export menu (export-js.mjs): hidden until the Owner session is confirmed. -->
      <button id="export-toggle" class="icon-btn" type="button" hidden aria-haspopup="dialog" aria-expanded="false" aria-controls="export-panel" aria-label="Export this page: image, PDF, CSV, Excel or JSON" title="Export: image, PDF, CSV, Excel or JSON">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
      </button>
      <!-- Owner-only Mission Control (mission-control-js.mjs): hidden until the Owner session is confirmed. -->
      <button id="mission-toggle" class="icon-btn" type="button" hidden aria-pressed="false" aria-label="Mission Control: several pages live at once" title="Mission Control: several pages at once (Alt+M)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/></svg>
      </button>
      <button id="split-toggle" class="icon-btn" type="button" aria-pressed="false" aria-label="Split view: show two pages side by side" title="Split view: two pages side by side">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/></svg>
      </button>
      ${i18nPickerHtml()}
      <button id="theme-toggle" class="icon-btn" aria-label="Toggle theme" type="button">
        <svg class="i-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>
        <svg class="i-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
      </button>
      <!-- Owner session chip. Public visitors never see a login CTA. -->
      <div id="auth-chip" class="auth-chip" hidden></div>
      </div>
      </div>
    </nav>
  </div>
</header>
<p class="page-sub">Market news, upcoming events, stock research and options activity in plain English, refreshed throughout the trading day.</p>
<div id="freshness-banner" class="freshness" data-built-at="${builtAtIso}" role="status" aria-live="polite">
  <span class="freshness-dot" aria-hidden="true"></span>
  <span id="freshness-text">Checking data freshness&hellip;</span>
  <span id="market-status" class="market-status" aria-live="off" hidden></span>
</div>
<!-- Collapsible sidebar navigation. Destinations are grouped by the question
     a visitor is asking (scripts/render/site-map.mjs is the one source for the
     groups, labels and one-line page summaries). Items keep the same ids / data-page-tab /
     aria-controls wiring, so cmd-K targeting, premium locks and role-hidden
     removal continue to work unchanged. Desktop: pushes content, defaults
     open, collapse persisted. Mobile: overlay drawer, closes on navigation. -->
<div class="side-nav-backdrop" id="side-nav-backdrop" hidden></div>
<aside class="side-nav" id="side-nav">
  <div class="nav-tools">
    <div class="nav-tools-heading"><span>Pages</span><button type="button" class="icon-btn nav-drawer-close" id="nav-drawer-close" aria-label="Close navigation">&times;</button></div>
    <!-- One search for the whole site: this opens the same search as the
         header (stocks, pages and themes). The old page filter input stays in
         the DOM, hidden, for code that reads its value. -->
    <button type="button" class="nav-search-btn" id="nav-search-btn" aria-label="Search stocks, pages and themes">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>
      <span>Search the site</span><kbd class="cmd-palette-trigger-kbd" aria-hidden="true">⌘K</kbd>
    </button>
    <div class="nav-filter-box" hidden>
      <input id="nav-filter" type="search" aria-label="Filter navigation" aria-controls="workspace-tabs" autocomplete="off" spellcheck="false" tabindex="-1">
      <button type="button" id="nav-filter-clear" aria-label="Clear navigation filter" hidden>&times;</button>
    </div>
    <button type="button" id="workspace-pin" class="workspace-pin-toggle" aria-pressed="false">Pin this page</button>
    <p id="nav-filter-status" class="nav-filter-status" role="status" aria-live="polite" hidden></p>
    <section id="workspace-pinned" class="workspace-pinned" aria-label="Pinned pages" hidden><h2>Pinned</h2><div id="workspace-pinned-list"></div></section>
    <section id="workspace-recent" class="workspace-recent" aria-label="Recently viewed" hidden><h2>Recently viewed</h2><div id="workspace-recent-list" class="workspace-recent-list"></div></section>
  </div>
<nav class="page-tabs" id="workspace-tabs" aria-label="Pages">
  ${sideNavGroupsHtml()}
</nav>
</aside>
<main id="main-content" tabindex="-1">
<div id="start-failed" hidden></div>
  <div class="page-pane" id="page-pane-home" role="region" aria-labelledby="page-tab-home">
    <section class="landing-hero">
      <div class="landing-hero-main">
        <div class="landing-hero-copy">
          <span class="landing-hero-eyebrow">Today's market</span>
          <h1 class="landing-hero-title">Start with the context.</h1>
          <p class="landing-hero-sub">Review news, scheduled events, breadth, macro conditions, and source-backed company research across ${tickerCount} tracked names.</p>
        </div>
        <div class="landing-quick" role="group" aria-label="Trader shortcuts">
          <button type="button" class="landing-quick-card" data-go="brief">
            <span>Read the tape</span><b>Market brief</b><small>What changed and what matters now.</small><em aria-hidden="true">&rarr;</em>
          </button>
          <button type="button" class="landing-quick-card" data-go="picks">
            <span>Find a trade</span><b>Top picks</b><small>Contracts ranked with an explicit entry state.</small><em aria-hidden="true">&rarr;</em>
          </button>
          <button type="button" class="landing-quick-card" data-go="grade">
            <span>Look it up</span><b>Look up a stock</b><small>Check the name, levels and exact contract.</small><em aria-hidden="true">&rarr;</em>
          </button>
          <button type="button" class="landing-quick-card" data-go="calendar">
            <span>Check the risk</span><b>Calendar</b><small>Earnings, macro releases and FOMC timing.</small><em aria-hidden="true">&rarr;</em>
          </button>
        </div>
      </div>
      <div id="landing-pulse" class="landing-pulse" role="list" aria-label="Market pulse — major index ETFs, last close" hidden></div>
    </section>
    <section class="landing-section landing-glance-section" aria-labelledby="landing-glance-title">
      <header class="landing-section-head">
        <h2 class="landing-section-title" id="landing-glance-title">At a glance</h2>
        <p class="landing-section-sub">Live readings from the latest build. Tap one to open its page.</p>
      </header>
      <div class="landing-glance">
        <button type="button" class="landing-glance-tile" data-go="fear-greed">
          <span class="landing-glance-label">Market mood</span>
          <b class="landing-glance-stat" id="land-stat-fg">0–100</b>
          <small class="landing-glance-sub" id="land-sub-fg">fear to greed</small>
        </button>
        <button type="button" class="landing-glance-tile" data-go="bonds-usd">
          <span class="landing-glance-label">Rates &amp; the dollar</span>
          <b class="landing-glance-stat" id="land-stat-bonds">10Y / DXY</b>
          <small class="landing-glance-sub" id="land-sub-bonds">yields and the dollar</small>
        </button>
        <button type="button" class="landing-glance-tile" data-go="news">
          <span class="landing-glance-label" id="land-lbl-news">News</span>
          <b class="landing-glance-stat" id="land-stat-news">Headlines</b>
          <small class="landing-glance-sub" id="land-sub-news">ranked by market impact</small>
        </button>
        <button type="button" class="landing-glance-tile" data-go="flow">
          <span class="landing-glance-label">Unusual options trades</span>
          <b class="landing-glance-stat" id="land-stat-flow">—</b>
          <small class="landing-glance-sub" id="land-sub-flow">contracts flagged</small>
        </button>
        <button type="button" class="landing-glance-tile" data-go="narratives">
          <span class="landing-glance-label">Market themes</span>
          <b class="landing-glance-stat" id="land-stat-narratives">—</b>
          <small class="landing-glance-sub" id="land-sub-narratives">active themes</small>
        </button>
        <button type="button" class="landing-glance-tile" data-go="streaks">
          <span class="landing-glance-label">Up/down streaks</span>
          <b class="landing-glance-stat" id="land-stat-streaks">G/R</b>
          <small class="landing-glance-sub" id="land-sub-streaks">active runs</small>
        </button>
        <button type="button" class="landing-glance-tile" data-go="f13">
          <span class="landing-glance-label">Who owns what</span>
          <b class="landing-glance-stat" id="land-stat-f13">Q</b>
          <small class="landing-glance-sub" id="land-sub-f13">latest 13F quarter</small>
        </button>
        <button type="button" class="landing-glance-tile" data-go="picks">
          <span class="landing-glance-label">Top picks</span>
          <b class="landing-glance-stat" id="land-stat-picks">Today</b>
          <small class="landing-glance-sub" id="land-sub-picks">highest conviction</small>
        </button>
      </div>
    </section>
    <section class="landing-section landing-desk-section" id="landing-desk" aria-labelledby="landing-desk-title" data-owner-only hidden>
      <header class="landing-section-head">
        <h2 class="landing-section-title" id="landing-desk-title">Your desk</h2>
        <p class="landing-section-sub">Owner only. What changed since your last visit, open trades, the next Top Picks run, the Owner brief and alerts on your watchlist.</p>
        <button type="button" class="mc-home-link" data-go="mission-control">Open Mission Control</button>
      </header>
      <div class="since-box" id="landing-desk-since" hidden></div>
      <div class="landing-glance landing-desk" id="landing-desk-tiles" data-count="4"></div>
      <div class="wla-box" id="landing-desk-alerts" hidden></div>
    </section>
    <section class="landing-section landing-topics-section" aria-labelledby="landing-topics-title">
      <details class="landing-topics-fold" id="landing-topics-fold" open>
        <summary class="landing-section-head">
          <h2 class="landing-section-title" id="landing-topics-title">Explore by topic</h2>
          <p class="landing-section-sub">Everything on the site, grouped by the question you are asking.</p>
        </summary>
        <div id="landing-topics" class="landing-topics"></div>
      </details>
    </section>
    <p class="landing-foot">Use the navigation menu or press <kbd>⌘K</kbd> to jump to available research.</p>
  </div>
  <div class="page-pane" id="page-pane-brief" role="region" aria-labelledby="page-tab-brief" hidden>
  ${briefSection()}
  </div>
  <div class="page-pane" id="page-pane-news" role="region" aria-labelledby="page-tab-news" hidden>
  ${newsFeedSection()}
  </div>
  <div class="page-pane" id="page-pane-tickers" role="region" aria-labelledby="page-tab-tickers" hidden>
  ${tickersSection({ symbols, sectors: SECTORS, industries: INDUSTRY_OF_TICKER })}
  </div>
  <div class="page-pane" id="page-pane-stock" role="region" aria-labelledby="page-tab-stock" hidden>
    <div class="stp-page" id="stock-root" aria-live="polite"><p class="stp-loading">Loading…</p></div>
  </div>
  <div class="page-pane" id="page-pane-narratives" role="region" aria-labelledby="page-tab-narratives" hidden>
  ${narrativesSection()}
  </div>
  <div class="page-pane" id="page-pane-update-checker" role="region" aria-labelledby="page-tab-update-checker" hidden>
    <section class="card"><header class="card-header"><h2 class="card-title">Update Checker</h2></header><p class="hint">Track failed builds and inspect published feature outputs. The checker records workflow failures even when the data build stops early.</p><div id="update-checker-root" aria-live="polite"></div></section>
  </div>
  <div class="page-pane" id="page-pane-owner-settings" role="region" aria-labelledby="page-tab-owner-settings" hidden>
    ${ownerControlsBanner('settings')}
    ${ownerSettingsSection()}
  </div>
  <div class="page-pane" id="page-pane-my-trades" role="region" aria-labelledby="page-tab-my-trades" hidden>
    ${ownerTradesSection()}
  </div>
  <div class="page-pane" id="page-pane-running-costs" role="region" aria-labelledby="page-tab-running-costs" hidden>
    ${runningCostsSection()}
  </div>
  <div class="page-pane" id="page-pane-data-archive" role="region" aria-labelledby="page-tab-data-archive" hidden>
    ${dataArchiveSection()}
  </div>
  <!-- Mission Control draws over the page (mission-control-js.mjs); its pane stays empty. -->
  <div class="page-pane" id="page-pane-mission-control" role="region" aria-labelledby="page-tab-mission-control" hidden></div>
  <div class="page-pane" id="page-pane-owner-market-brief" role="region" aria-labelledby="page-tab-owner-market-brief" hidden>
    ${ownerMarketBriefSection()}
  </div>
  <div class="page-pane" id="page-pane-nightly-analyst" role="region" aria-labelledby="page-tab-nightly-analyst" hidden>
    ${nightlyAnalystSection()}
  </div>
  <div class="page-pane" id="page-pane-market" role="region" aria-labelledby="page-tab-market" hidden>
  <div class="mr-line" data-mr-line="market" role="region" aria-label="Market risk reads" hidden></div>
  ${marketAnalysisSection()}
  </div>
  <div class="page-pane" id="page-pane-risk" role="region" aria-labelledby="page-tab-risk" hidden>
  <div class="mr-line" data-mr-line="risk" role="region" aria-label="Market risk reads" hidden></div>
  ${riskAnalysisSection()}
  </div>
  <div class="page-pane" id="page-pane-picks" role="region" aria-labelledby="page-tab-picks" hidden>
    ${topPicksSection()}
  </div>
  <div class="page-pane" id="page-pane-engines" role="region" aria-labelledby="page-tab-engines" hidden>
  ${ownerControlsBanner('engines')}
  ${enginesSection()}
  ${ownerControlsPanel()}
  </div>
  <div class="page-pane" id="page-pane-leaps" role="region" aria-labelledby="page-tab-leaps" hidden>
  ${leapsSection()}
  </div>
  <div class="page-pane" id="page-pane-stocks" role="region" aria-labelledby="page-tab-stocks" hidden>
  ${stockPicksSection()}
  <section class="owner-suite owner-desk-tool" data-owner-tool="dca" aria-labelledby="owner-tool-dca-title">
      <header class="owner-suite-head">
        <div><span>Private tool</span><h3 id="owner-tool-dca-title">Your daily DCA amount</h3></div>
        <p>The published VOO and QQQ multiplier applied to your own daily dollar baseline (saved on this device).</p>
      </header>
      <div id="owner-dca-root" class="owner-tool-root">Loading personalized DCA sizing&hellip;</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-rotation" role="region" aria-labelledby="page-tab-rotation" hidden>
  ${sectorRotationSection()}
  <section class="owner-suite owner-desk-tool" data-owner-tool="rotation" aria-labelledby="owner-tool-rotation-title">
      <header class="owner-suite-head">
        <div><span>Private tool</span><h3 id="owner-tool-rotation-title">Size a Sector Rotation setup</h3></div>
        <p>Your account size and max loss per trade applied to the setup levels above.</p>
      </header>
      <details class="research-details" id="owner-rotation-panel"><summary>Open the sizing table</summary><div id="owner-rotation-root" class="owner-tool-root">Loading Sector Rotation sizing&hellip;</div></details>
    </section>
  </div>
  <div class="page-pane" id="page-pane-levetf" role="region" aria-labelledby="page-tab-levetf" hidden>
  ${leveragedEtfsSection()}
  <section class="owner-suite owner-desk-tool" data-owner-tool="lev" aria-labelledby="owner-tool-lev-title">
      <header class="owner-suite-head">
        <div><span>Private tool</span><h3 id="owner-tool-lev-title">Size a leveraged ETF setup</h3></div>
        <p>Your account size and max loss per trade applied to the leveraged ETF setups above.</p>
      </header>
      <details class="research-details" id="owner-lev-panel"><summary>Open the sizing table</summary><div id="owner-lev-root" class="owner-tool-root">Loading leveraged-ETF sizing&hellip;</div></details>
    </section>
  </div>
  <div class="page-pane" id="page-pane-open-picks" role="region" aria-labelledby="page-tab-open-picks" hidden>
  ${openPicksSection()}
  ${eventDeskSection()}
  ${storylinesSection()}
  <section class="owner-suite owner-desk-tool" data-owner-tool="position" aria-labelledby="owner-tool-position-title">
      <header class="owner-suite-head">
        <div><span>Private tool</span><h3 id="owner-tool-position-title">Check a position you hold</h3></div>
        <p>Review a long call or put you hold against its live price, P&amp;L, grade and premium plan.</p>
      </header>
      <details class="picks-position owner-position" id="picks-position">
        <summary>Open the position checker &rarr;</summary>
        <div class="picks-position-body">
          <p class="hint">Review a single long call or put against its price, P&amp;L, grade and premium plan. A hold/sell read requires a recent regular-session bid and ask. Last-trade and older prices are reference only. Tracked tickers only. Not financial advice.</p>
          <div class="pos-form">
            <label class="pos-field"><span>Ticker</span><input type="text" id="pos-symbol" autocomplete="off" spellcheck="false" placeholder="e.g. NVDA" maxlength="6"></label>
            <label class="pos-field pos-field-sm"><span>Side</span><select id="pos-side"><option value="call">Call</option><option value="put">Put</option></select></label>
            <label class="pos-field"><span>Expiry</span><select id="pos-expiry" disabled><option value="">&mdash;</option></select></label>
            <label class="pos-field pos-field-sm"><span>Strike</span><input type="number" id="pos-strike" list="pos-strike-list" step="0.5" min="0" inputmode="decimal" placeholder="&mdash;" disabled><datalist id="pos-strike-list"></datalist></label>
            <label class="pos-field pos-field-sm"><span>Price paid</span><input type="number" id="pos-entry" step="0.01" min="0" inputmode="decimal" placeholder="per share"></label>
            <label class="pos-field pos-field-xs"><span>Contracts</span><input type="number" id="pos-qty" step="1" min="1" value="1" inputmode="numeric"></label>
            <button type="button" id="pos-check" class="pos-check-btn" disabled>Check position</button>
          </div>
          <div id="pos-status" class="pos-status" role="status" aria-live="polite"></div>
          <div id="pos-result" class="pos-result" role="status" aria-live="polite" hidden></div>
        </div>
      </details>
    </section>
  </div>
  <div class="page-pane" id="page-pane-track" role="region" aria-labelledby="page-tab-track" hidden>
  ${trackRecordSection()}
  </div>
  <div class="page-pane" id="page-pane-heatmap" role="region" aria-labelledby="page-tab-heatmap" hidden>
    <section class="card" id="heatmap-section">
      <header class="card-header">
        <h2 class="card-title">Market heatmap</h2>
        <span class="card-eyebrow" id="heatmap-eyebrow" aria-live="polite"></span>
      </header>
      <p class="hint" data-owner-only>Read the tape at a glance: tile size shows market cap and color shows the selected 1D, 1W, 1M, 3M, YTD, or 1Y return. Find a ticker, switch to relative volume, or tap any tile to open its Grade.</p>
      <p class="hint" data-public-only>Read the tape at a glance: tile size shows market cap and color shows the selected 1D, 1W, 1M, 3M, YTD, or 1Y return. Find a ticker or switch to relative volume to explore observed market activity.</p>
      ${infoNote('How to read this map', `<p>Choose a <b>Period</b> to compare session, weekly, monthly, quarterly, year-to-date, or one-year performance. Deeper green and red mark larger moves on a scale adjusted to that horizon. In <b>Relative volume</b> mode, saturation shows current cumulative volume versus the fraction of a normal 20-day session expected by that clock time, using the same intraday pace the Volume page measures from recent sessions; hue still shows the selected period&rsquo;s direction. That keeps the morning comparable with the close instead of labeling every incomplete session quiet. Pre-market keeps the last completed-session read rather than treating prior-session volume as live. Group by sector or industry, press Enter after searching to center the first match, and use the zoom controls or wheel/pinch to inspect the small-cap tail.</p><p>The <b>Sector breadth streak</b> flags a group only after at least 70% of its tracked names have closed in the same direction for two or more consecutive sessions. That proves participation is broad and persistent; it does <em>not</em> measure ETF inflows/outflows, relative strength versus SPY, or the Owner Sector Rotation desk&rsquo;s quality-washout rebound setup. Use a green streak as a leadership candidate and a red streak as a group-risk flag, then confirm with relative performance and volume. Not financial advice.</p><p><b>Names: Tracked or Wide.</b> Tracked is our own list, with live prices while the market is open. Wide is every S&amp;P 500 and Nasdaq-100 member (about 520 companies), grouped by GICS sector, refreshed hourly in market hours and from the close after 4:10 PM ET; our tracked names are outlined. Wide adds a sector table (sector fund returns and member breadth), our groups, and a rules-only &ldquo;worth a look&rdquo; list. Only tracked names open a stock page. <b>Vs its sector</b> colors each name by its return minus its sector&rsquo;s cap-weighted return over the same period.</p>`)}
      <div id="heatmap-decision" class="heatmap-decision" aria-live="polite"></div>
      <div class="heatmap-controls" role="toolbar" aria-label="Heatmap controls">
        <div class="heatmap-control heatmap-source-control" role="group" aria-label="Which names to show">
          <span class="heatmap-control-label">Names</span>
          <span class="heatmap-source-seg">
            <button type="button" data-heatmap-source="tracked" aria-pressed="true" title="Our tracked list, with live prices in market hours">Tracked</button>
            <button type="button" data-heatmap-source="wide" aria-pressed="false" title="S&amp;P 500 and Nasdaq-100 members, refreshed hourly in market hours">Wide</button>
          </span>
        </div>
        <label class="heatmap-control heatmap-group-control">
          <span class="heatmap-control-label">Group by</span>
          <select id="heatmap-group-select" aria-label="Group heatmap by">
            <option value="sector">Sector</option>
            <option value="industry">Industry</option>
          </select>
        </label>
        <label class="heatmap-control heatmap-color-control">
          <span class="heatmap-control-label">Color by</span>
          <select id="heatmap-color-select" aria-label="Color heatmap by">
            <option value="perf">Performance</option>
            <option value="rvol">Rel. volume</option>
            <option value="grade">Grade score</option>
            <option value="iv">IV vs own average</option>
            <option value="rel">Vs its sector</option>
          </select>
        </label>
        <label class="heatmap-control heatmap-layout-control">
          <span class="heatmap-control-label">View</span>
          <select id="heatmap-layout-select" aria-label="Heatmap layout">
            <option value="map">Map</option>
            <option value="list">Sortable list</option>
            <option value="bars">Ranked bars</option>
            <option value="periods">Two periods</option>
          </select>
        </label>
        <label class="heatmap-control heatmap-period-control">
          <span class="heatmap-control-label">Period</span>
          <select id="heatmap-period-select" aria-label="Heatmap performance period">
            <option value="1d">1D</option>
            <option value="1w">1W</option>
            <option value="1m">1M</option>
            <option value="3m">3M</option>
            <option value="ytd">YTD</option>
            <option value="1y">1Y</option>
          </select>
        </label>
        <label class="heatmap-control heatmap-periodb-control" hidden>
          <span class="heatmap-control-label">Next to</span>
          <select id="heatmap-periodb-select" aria-label="Second period to show beside the first">
            <option value="1d">1D</option>
            <option value="1w">1W</option>
            <option value="1m">1M</option>
            <option value="3m">3M</option>
            <option value="ytd">YTD</option>
            <option value="1y">1Y</option>
          </select>
        </label>
        <div class="heatmap-control heatmap-search-control">
          <span class="heatmap-control-label">Find</span>
          <input type="search" id="heatmap-search" class="heatmap-search-input" placeholder="Ticker…" aria-label="Find a ticker on the heatmap" autocomplete="off" spellcheck="false" />
        </div>
        <label class="heatmap-control heatmap-live-toggle">
          <input type="checkbox" id="heatmap-live-toggle" checked />
          <span class="heatmap-control-label">Live overlay</span>
        </label>
        <span class="heatmap-live-state" id="heatmap-live-state" aria-live="polite"></span>
      </div>
      <div id="heatmap-streaks" class="heatmap-streaks" role="status" aria-live="polite" hidden></div>
      <div id="heatmap-breadth" class="heatmap-breadth" aria-live="polite"></div>
      <div class="heatmap-stage">
        <div class="heatmap-zoombar">
          <span class="heatmap-zoom-hint">Scroll over the map to zoom. Drag to move around once zoomed in.</span>
          <div class="heatmap-control heatmap-zoom" role="group" aria-label="Zoom">
            <span class="heatmap-control-label">Zoom</span>
            <button type="button" class="heatmap-zoom-btn" id="heatmap-zoom-out" aria-label="Zoom out" disabled>&minus;</button>
            <span class="heatmap-zoom-level" id="heatmap-zoom-level" aria-live="polite">100%</span>
            <button type="button" class="heatmap-zoom-btn" id="heatmap-zoom-in" aria-label="Zoom in">+</button>
            <button type="button" class="heatmap-zoom-btn heatmap-zoom-reset" id="heatmap-zoom-reset" aria-label="Reset zoom" disabled>Reset</button>
          </div>
        </div>
        <div id="heatmap-root" class="heatmap-root">Loading heatmap…</div>
      </div>
      <div id="heatmap-alt" class="heatmap-alt" hidden></div>
      <div class="heatmap-legend" id="heatmap-legend" aria-hidden="true">
        <span class="heatmap-legend-label">−3%</span>
        <span class="heatmap-legend-bar"></span>
        <span class="heatmap-legend-label">+3%</span>
      </div>
      <div id="heatmap-wide" class="heatmap-wide" hidden></div>
      <div id="heatmap-eod-summary" class="heatmap-eod-summary" hidden></div>
      <section id="book-breadth" class="book-view" hidden></section>
      <section id="book-grade-return" class="book-view" hidden></section>
    </section>
  </div>
  <div class="page-pane" id="page-pane-calendar" role="region" aria-labelledby="page-tab-calendar" hidden>
  ${calendarSection()}
  </div>
  <div class="page-pane" id="page-pane-pending-buyouts" role="region" aria-labelledby="page-tab-pending-buyouts" hidden>
  ${pendingBuyoutsSection()}
  </div>
  <div class="page-pane" id="page-pane-earnings" role="region" aria-labelledby="page-tab-earnings" hidden>
  ${earningsTrackerSection()}
  </div>
  <div class="page-pane" id="page-pane-calls" role="region" aria-labelledby="page-tab-calls" hidden>
  ${earningsCallsSection()}
  </div>
  <div class="page-pane" id="page-pane-spillover" role="region" aria-labelledby="page-tab-spillover" hidden>
  ${spilloverSection()}
  </div>
  <div class="page-pane" id="page-pane-quant" role="region" aria-labelledby="page-tab-quant" hidden>
  ${quantSection()}
  </div>
  <div class="page-pane" id="page-pane-valuation-lab" role="region" aria-labelledby="page-tab-valuation-lab" hidden>
  ${valuationLabSection()}
  </div>
  <div class="page-pane" id="page-pane-stock-drivers" role="region" aria-labelledby="page-tab-stock-drivers" hidden>
  ${stockDriversSection()}
  </div>
  <div class="page-pane" id="page-pane-quant-labs" role="region" aria-labelledby="page-tab-quant-labs" hidden>
  ${quantLabsSection()}
  ${irregularityRadarSection()}
  ${brokerVolSection()}
  </div>
  <div class="page-pane" id="page-pane-sports-nba" role="region" aria-labelledby="page-tab-sports-nba" hidden>
    <section class="card sp-section" id="sports-nba-section">
      <header class="card-header"><h2 class="card-title">NBA</h2><span class="card-eyebrow">Owner · sports research</span></header>
      <p class="use-intro">Compare two-player PrizePicks combinations across the NBA slate, plus per-game analysis and a win/bust track record. Private research and paper picks only.</p>
      <div id="sports-nba-root" aria-live="polite">Open this view to load the NBA board.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-sports-nfl" role="region" aria-labelledby="page-tab-sports-nfl" hidden>
    <section class="card sp-section" id="sports-nfl-section">
      <header class="card-header"><h2 class="card-title">NFL</h2><span class="card-eyebrow">Owner · sports research</span></header>
      <p class="use-intro">One PrizePicks prop from each team per game, player analysis and a win/bust track record. Private research and paper picks only.</p>
      <div id="sports-nfl-root" aria-live="polite">Open this view to load the NFL board.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-sports-mlb" role="region" aria-labelledby="page-tab-sports-mlb" hidden>
    <section class="card sp-section" id="sports-mlb-section">
      <header class="card-header"><h2 class="card-title">MLB</h2><span class="card-eyebrow">Owner · sports research</span></header>
      <p class="use-intro">The best PrizePicks props per game, hitter and pitcher analysis, team bets and a win/bust track record. Private research and paper picks only.</p>
      <div id="sports-mlb-root" aria-live="polite">Open this view to load the MLB board.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-sports-soccer" role="region" aria-labelledby="page-tab-sports-soccer" hidden>
    <section class="card sp-section" id="sports-soccer-section">
      <header class="card-header"><h2 class="card-title">Soccer</h2><span class="card-eyebrow">Owner · sports research</span></header>
      <p class="use-intro">Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, MLS and the Champions League: player props, team bets with the draw, player analysis and a win/bust track record. Private research and paper picks only.</p>
      <div id="sports-soccer-root" aria-live="polite">Open this view to load the soccer board.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-sports-pick-builder" role="region" aria-labelledby="page-tab-sports-pick-builder" hidden>
    <section class="card sp-section" id="sports-pick-builder-section">
      <header class="card-header"><h2 class="card-title">Pick Builder</h2><span class="card-eyebrow">Owner · paper picks</span></header>
      <p class="use-intro">Put 1 to 6 picks together with the payout your app shows, see the chance it hits and what it is worth, and save it as a paper pick. Nothing is ever placed with a sportsbook.</p>
      <div id="sports-pick-builder-root" aria-live="polite">Open this view to load the Pick Builder.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-unified-signal-engine" role="region" aria-labelledby="page-tab-unified-signal-engine" hidden>
    <section class="card" id="unified-signal-section">
      <header class="card-header"><h2 class="card-title">Unified Signal Engine</h2><span class="card-eyebrow">Owner research · multiple perspectives</span></header>
      <p class="use-intro">Inspect the existing decision alongside separate investment and trading perspectives. Compare business assumptions with price, explore confirmed setups, and see where the views disagree. Research is unproven; entry checks and missing data stay visible.</p>
      <div id="unified-signal-root">Open this view to load the private decision snapshot.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-historical-data" role="region" aria-labelledby="page-tab-historical-data" hidden>
    <section class="card" id="historical-data-section">
      <header class="card-header"><h2 class="card-title">Historical Data</h2><span class="card-eyebrow">Owner · historical research</span></header>
      <p class="hint">Compare today's market with seasonal windows and past election cycles. Inspect the sample, the spread of outcomes and where this period differs.</p>
      <div id="historical-data-root" aria-live="polite">Open this view to load the historical snapshot.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-party-tracker" role="region" aria-labelledby="page-tab-party-tracker" hidden>
    <section class="card" id="party-tracker-section">
      <header class="card-header"><h2 class="card-title">Party tracker</h2><span class="card-eyebrow">Owner · market history</span></header>
      <p class="hint">See how the market and each sector did when Democrats or Republicans held the presidency, the House, or the Senate, from Bush’s inauguration through the latest close.</p>
      <div id="party-tracker-root" aria-live="polite">Open this view to load party control history.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-earnings-forecast" role="region" aria-labelledby="page-tab-earnings-forecast" hidden>
    <section class="card" id="earnings-forecast-section">
      <header class="card-header"><h2 class="card-title">Earnings Forecast</h2><span class="card-eyebrow">Owner research · company financials & valuation</span></header>
      <p class="use-intro">Inspect quarterly forecasts, retain company history, connect industry evidence, and model the next full year. Conditional valuations and forecast accuracy remain unproven.</p>
      <div id="earnings-forecast-root" aria-live="polite">Open this view to load the private forecast snapshot.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-forced-liquidation" role="region" aria-labelledby="page-tab-forced-liquidation" hidden>
    <section class="card" id="forced-liquidation-section">
      <header class="card-header"><h2 class="card-title">Forced Liquidation Tracker</h2><span class="card-eyebrow">Owner · SEC collateral research</span></header>
      <p class="hint">See which stocks in our universe have disclosed pledges and how many shares are involved. Pledges stay visible when loan terms are unknown. Open a filing for the evidence; price thresholds appear when enough terms are available.</p>
      <div id="forced-liquidation-root" aria-live="polite">Open this view to load SEC collateral disclosures.</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-index-cal" role="region" aria-labelledby="page-tab-index-cal" hidden>
  ${indexCalSection()}
  </div>
  <div class="page-pane" id="page-pane-pattern-lab" role="region" aria-labelledby="page-tab-pattern-lab" hidden>
  ${patternLabSection()}
  </div>
  <div class="page-pane" id="page-pane-overnight" role="region" aria-labelledby="page-tab-overnight" hidden>
  ${overnightSection()}
  </div>
  <div class="page-pane" id="page-pane-flow" role="region" aria-labelledby="page-tab-flow" hidden>
  ${unusualFlowSection()}
  ${zeroDteSection()}
  </div>
  <div class="page-pane" id="page-pane-ma-tracker" role="region" aria-labelledby="page-tab-ma-tracker" hidden>
  ${movingAverageTrackerSection()}
  </div>
  <div class="page-pane" id="page-pane-volume" role="region" aria-labelledby="page-tab-volume" hidden>
  ${volumeCalendarSection()}
  ${volumeFlagsSection()}
  </div>
  <div class="page-pane" id="page-pane-oi" role="region" aria-labelledby="page-tab-oi" hidden>
  ${gexSection()}
  ${oiTrackerSection()}
  </div>
  <div class="page-pane" id="page-pane-grade" role="region" aria-labelledby="page-tab-grade" hidden>
  ${optionEvalSection()}
  </div>
  <div class="page-pane" id="page-pane-compare" role="region" aria-labelledby="page-tab-compare" hidden>
  ${compareCompaniesSection()}
  </div>
  <div class="page-pane" id="page-pane-strategies" role="region" aria-labelledby="page-tab-strategies" hidden>
  ${strategiesSection()}
  </div>
  <div class="page-pane" id="page-pane-iv-trend" role="region" aria-labelledby="page-tab-iv-trend" hidden>
  ${ivTrendSection()}
  </div>
  <div class="page-pane" id="page-pane-streaks" role="region" aria-labelledby="page-tab-streaks" hidden>
    <section class="card" id="streaks-section">
      <header class="card-header">
        <h2 class="card-title">Daily green / red streaks</h2>
        <span class="card-eyebrow" id="streaks-eyebrow" aria-live="polite"></span>
      </header>
      ${infoNote('How streaks are counted', `<p>Daily moves first pass an adaptive noise floor based on the ticker's own recent median absolute move (bounded at 0.08–0.35%), so microscopic closes do not create streaks. Counter-day and cumulative-tolerance break bars also scale with that volatility, within conservative bounds. A same-direction close partially heals the tolerance bank and one counter day rather than erasing all prior damage. The displayed streak count is the number of same-direction days; when tolerated counter/flat days occur, the sparkline may span a longer session window. Cumulative return is compounded, not summed.</p><p><b>Trend read.</b> A run of 3+ days is read with the stock's 20/50/100-day averages. An up run above most of the averages with volume holding up is the bullish read. A bounce below the averages and a slide below them are the bearish reads. A dip inside an uptrend, an up run on falling volume, and a run with no clear trend are neutral. In a replay of 135 stocks (Sep 2025 to May 2026) the trend decided what came next, not the run length: bounces below the averages lagged the group over the next 10 sessions and dips inside an uptrend beat it.</p><p>“Recently ended” only includes a material prior run (3+ same-direction days plus length or move significance) with a meaningful reversal. In the same replay the old direction usually resumed: ended down runs kept lagging and ended up runs kept leading, so this is not a reversal queue.</p><p data-owner-only>Top Picks uses the same read as its streak vote: +1 for an up run with the trend, −1 for a bounce or a slide below the averages, and no vote otherwise.</p><p>“Recently ended” shares the ticker, minimum-run, sector, read, and sorting controls. Its length, move, volume, and tolerance sorts use the ended run; last close and Grade use the latest data. Flat sessions interrupt the consecutive counter-day count without healing the tolerance bank. Moving-average context uses the same completed closes as the streak. It shows the nearest 20/50/100/200-day simple average, its five-session slope, and any reclaim or loss on the latest close; this context does not add scoring points.</p>`)}
      <div class="streaks-controls" role="toolbar" aria-label="Filter and sort streaks">
        <label class="streaks-field streaks-field-search">
          <span class="streaks-field-label">Find</span>
          <input id="streaks-search" type="search" inputmode="latin" autocomplete="off" spellcheck="false" placeholder="Ticker…" aria-label="Filter streaks by ticker" />
        </label>
        <label class="streaks-field">
          <span class="streaks-field-label">Min run</span>
          <select id="streaks-min-select" aria-label="Minimum streak length">
            <option value="2">2+ days</option>
            <option value="3">3+ days</option>
            <option value="4">4+ days</option>
            <option value="5">5+ days</option>
          </select>
        </label>
        <label class="streaks-field">
          <span class="streaks-field-label">Sector</span>
          <select id="streaks-sector-select" aria-label="Filter by sector">
            <option value="">All sectors</option>
          </select>
        </label>
        <label class="streaks-field">
          <span class="streaks-field-label">Read</span>
          <select id="streaks-read-select" aria-label="Filter by trend read">
            <option value="">All reads</option>
            <option value="uptrend-run">Up run with the trend</option>
            <option value="bear-rally">Bounce below the averages</option>
            <option value="downtrend-slide">Slide with the trend</option>
            <option value="uptrend-dip">Dip in an uptrend</option>
            <option value="uptrend-run-thin">Up run on fading volume</option>
            <option value="no-trend">No clear trend</option>
          </select>
        </label>
        <label class="streaks-sort">
          <span class="streaks-sort-label">Sort</span>
          <select id="streaks-sort-select" aria-label="Sort streaks">
            <option value="streak">Longest streak</option>
            <option value="read">Trend read (strongest first)</option>
            <option value="cum">Biggest cumulative move</option>
            <option value="vol">Volume trend</option>
            <option value="last">Last close</option>
            <option value="tol">Closest to breaking</option>
            <option value="up">Biggest up move first</option>
            <option value="down">Biggest down move first</option>
            <option value="grade">Grade score (bullish first)</option>
            <option value="sector">Sector</option>
            <option value="alpha">A → Z</option>
          </select>
        </label>
      </div>
      <div id="streaks-root" class="streaks-root">Loading streaks…</div>
      <section id="book-streaks" class="book-view" hidden></section>
      <div id="streaks-footer" class="streaks-footer"></div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-fear-greed" role="region" aria-labelledby="page-tab-fear-greed" hidden>
    <section class="card" id="mood-section" hidden>
      <header class="card-header">
        <h2 class="card-title">Market mood</h2>
        <span class="card-eyebrow" id="mood-eyebrow"></span>
      </header>
      <div id="mood-root" class="mood-root"></div>
    </section>
    <section class="card" id="fng-section">
      <header class="card-header">
        <h2 class="card-title">CNN Fear &amp; Greed Index</h2>
        <span class="card-eyebrow" id="fng-eyebrow" aria-live="polite"></span>
      </header>
      ${infoNote('About the Fear &amp; Greed index', `<p>A 0–100 sentiment gauge built by CNN from seven equally-weighted indicators of US equity-market psychology. Low readings (extreme fear) have historically preceded rebounds; high readings (extreme greed) often mark overheated conditions. Refreshed each build from <a href="https://www.cnn.com/markets/fear-and-greed" target="_blank" rel="noopener noreferrer">cnn.com/markets/fear-and-greed</a>.</p>`)}
      <div id="fng-root" class="fng-root">Loading Fear &amp; Greed…</div>
    </section>
  </div>
  <div class="page-pane" id="page-pane-bonds-usd" role="region" aria-labelledby="page-tab-bonds-usd" hidden>
    <section class="card" id="bonds-live-card">
      <header class="card-header">
        <h2 class="card-title">Rates &amp; dollar monitor</h2>
        <span class="card-eyebrow" id="bonds-live-eyebrow">as of last build</span>
      </header>
      <div class="bonds-live-status" id="bonds-live-status" role="status" aria-live="polite">
        <span class="bonds-live-status-dot" aria-hidden="true"></span>
        <span>Live overlay starts when this tab is open.</span>
      </div>
      <div class="bonds-live-grid" id="bonds-live-grid">
        <!-- Populated client-side from window.STONKS_MANIFEST.macro -->
      </div>
      <details class="bonds-monitor-notes">
        <summary>
          <span>Data notes</span>
          <span class="bonds-monitor-notes-hint">Alert thresholds and source cadence</span>
        </summary>
        <div class="bonds-monitor-notes-body">
          <p class="hint">The 10Y, 30Y and DXY come from the latest build with a best-effort live quote overlay. The 2Y uses the latest official U.S. Treasury daily par-yield close because there is no reliable free cash-2Y intraday index; a 2Y yield future is not substituted. On an FOMC decision day the open tab refreshes the rates monitor every five minutes so available meeting-day moves stay current. Tiles show the 1-day move (basis points for yields, % for DXY), movement band, and 5-day trend. A <span class="bonds-live-alert" aria-hidden="true">!</span> chip marks DXY ±0.6% or the 10Y ±10 bps on a daily close.</p>
          <p class="hint"><strong>CPI and unemployment</strong> are monthly BLS prints, not live quotes. The unemployment tile&rsquo;s Sahm read compares the 3-month average with its prior-year low; ≥0.5pp is the classic recession-onset threshold.</p>
        </div>
      </details>
    </section>

    <section class="card bonds-charts-card" id="bonds-charts-card">
      <header class="card-header">
        <h2 class="card-title">Yield curve and the dollar</h2>
        <span class="card-eyebrow">Today against a month and a year ago</span>
      </header>
      <div class="bonds-charts">
        <div class="bonds-curve" id="bonds-curve" hidden></div>
        <div class="bonds-history" id="bonds-history"><p class="bonds-live-empty">Loading a year of yields&hellip;</p></div>
        <div class="bonds-history bonds-liquidity" id="bonds-liquidity"><p class="bonds-live-empty">Loading the Fed liquidity line&hellip;</p></div>
        <div class="bonds-history bonds-volcurve" id="bonds-volcurve"><p class="bonds-live-empty">Loading the volatility curve&hellip;</p></div>
      </div>
    </section>

    <section class="card rates-long-card" id="rates-long-card">
      <header class="card-header">
        <h2 class="card-title">Interest rates since 1857</h2>
        <span class="card-eyebrow">Hover any month, drag a range for its stats</span>
      </header>
      <div id="rates-long" class="rates-long"><p class="bonds-live-empty">Loading the rate history&hellip;</p></div>
    </section>

    <section class="card" id="bonds-auctions-card">
      <header class="card-header">
        <h2 class="card-title">Treasury auctions</h2>
        <span class="card-eyebrow">Demand at the last coupon auctions</span>
      </header>
      <div id="bonds-auctions" class="bonds-auctions"><p class="bonds-live-empty">Loading auction results&hellip;</p></div>
    </section>

    <section class="card" id="bonds-fed-policy-card">
      <header class="card-header">
        <h2 class="card-title">Fed policy &amp; rate path</h2>
        <span class="card-eyebrow">Effective rate &middot; meeting odds &middot; official votes</span>
      </header>
      <div id="fomc-widget" class="fomc-widget" hidden></div>
    </section>

    <section class="card bonds-context-card" id="bonds-context-card">
      <header class="card-header">
        <h2 class="card-title">Rates decision desk</h2>
        <span class="card-eyebrow" id="bonds-context-eyebrow">Freshness · confirmation · equity lens</span>
      </header>
      <div id="bonds-context" class="bonds-context">Reading today&rsquo;s drivers&hellip;</div>
      <p class="hint">This is a deterministic cross-asset read, not a claim of causation. A catalyst that points against the observed move is shown as conflict, not confirmation.</p>
    </section>

    <section class="card fomc-day-card" id="fomc-day-card">
      <header class="card-header">
        <div>
          <span class="card-eyebrow">Decision-day event study</span>
          <h2 class="card-title">FOMC day history</h2>
        </div>
        <span class="card-eyebrow">SPY &middot; QQQ &middot; IWM &middot; TLT</span>
      </header>
      <p class="hint">Compare what rate move was priced before each decision with the actual action, the equity close, the bond reaction, and the official dissenters.</p>
      <div class="fomc-day-root" id="fomc-day-root" aria-live="polite">
        <p class="bonds-live-empty">Loading meeting history&hellip;</p>
      </div>
    </section>

    <details class="card bonds-scale-card" id="bonds-scale-card">
      <summary class="bonds-card-summary">
        <span>
          <span class="bonds-card-summary-title">Movement scale</span>
          <span class="bonds-card-summary-copy">What counts as a notable, big or very large daily move</span>
        </span>
        <span class="bonds-card-summary-action">View thresholds</span>
      </summary>
      <div class="bonds-scale-body">
        <p class="hint">Reference bands for sizing a daily change. Small moves are normal noise; larger moves deserve a catalyst and volume check before treating them as regime information.</p>
        <div class="bonds-scale-scroll">
          <table class="bonds-usd-table bonds-scale-table">
            <thead><tr><th>Asset</th><th><span class="bonds-live-band band-normal">Normal</span></th><th><span class="bonds-live-band band-notable">Notable</span></th><th><span class="bonds-live-band band-big">Big</span></th><th><span class="bonds-live-band band-very-large">Very large</span></th></tr></thead>
            <tbody>
              <tr><td>DXY</td><td>0.2–0.4%</td><td>0.5%</td><td>0.7–1.0%</td><td>&gt;1.0%</td></tr>
              <tr><td>10Y yield</td><td>&lt; 8 bps</td><td>8–10 bps</td><td>10–15 bps</td><td>15+ bps</td></tr>
              <tr><td>2Y yield</td><td>&lt; 8 bps</td><td>8–12 bps</td><td>12–20 bps</td><td>20+ bps</td></tr>
              <tr><td>30Y yield</td><td>&lt; 8 bps</td><td>8–10 bps</td><td>10–15 bps</td><td>15+ bps</td></tr>
            </tbody>
          </table>
        </div>
        <p class="hint"><em>Weekly context.</em> DXY moves of 0.5–1.0% are meaningful and 1.5%+ is a strong trend signal. For the 10Y, 20–30 bps is significant and 40+ bps signals a clear regime shift.</p>
      </div>
    </details>
    <details class="bonds-primer">
      <summary class="bonds-primer-summary">
        <span class="bonds-primer-summary-title">Learn: how bonds &amp; the dollar move stocks</span>
        <span class="bonds-primer-summary-hint">Primer &mdash; Treasury types, the 2Y/10Y/30Y, DXY, gold &amp; the dollar-stocks relationship</span>
      </summary>
      <div class="bonds-primer-body">
    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Bonds, Treasury yields &amp; the US dollar</h2>
        <span class="card-eyebrow">Primer</span>
      </header>
      <p class="hint">A primer on how Treasury yields and the US Dollar Index (DXY) shape stock-market behavior. US Treasuries are debt securities issued by the US government and are considered among the safest financial assets in the world. They influence borrowing costs globally, impact stock-market valuations, affect mortgage and loan rates, drive risk-on / risk-off behavior, and shape the strength of the US dollar.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Types of US Treasuries</h2>
      </header>
      <table class="bonds-usd-table">
        <thead><tr><th>Type</th><th>Maturity</th><th>Interest payment</th></tr></thead>
        <tbody>
          <tr><td>T-Bills</td><td>4 weeks to 1 year</td><td>No coupon. Sold at discount, mature at face value.</td></tr>
          <tr><td>T-Notes</td><td>2 to 10 years</td><td>Semiannual interest payments.</td></tr>
          <tr><td>T-Bonds</td><td>20 to 30 years</td><td>Semiannual interest payments.</td></tr>
        </tbody>
      </table>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">2-Year Treasury yield</h2>
        <span class="card-eyebrow">Fed policy proxy</span>
      </header>
      <p class="hint">Most sensitive to current Federal Reserve policy. Reacts quickly to Fed rate hikes or cuts, reflects short-term interest-rate expectations, and is closely tied to monetary policy.</p>
      <p class="hint"><em>Higher 2-year yields</em> generally tighten financial conditions, hurt growth stocks and speculative assets, and make bonds more attractive relative to equities. Example: if the 2-year yields 5%, investors may prefer a guaranteed return over taking stock-market risk.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">10-Year Treasury yield</h2>
        <span class="card-eyebrow">Benchmark</span>
      </header>
      <p class="hint">The benchmark yield and arguably the most important Treasury rate. Influences 30-year mortgage rates, corporate borrowing costs, stock valuations, consumer loans, and the discount rate used for equities.</p>
      <p class="hint"><em>Higher 10-year yields</em> pressure stock valuations, increase borrowing costs, reduce future-earnings valuations, and tighten credit conditions.</p>
      <p class="hint"><em>Lower 10-year yields</em> support growth stocks, encourage borrowing and investing, and improve liquidity conditions.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">30-Year Treasury yield</h2>
        <span class="card-eyebrow">Long-term inflation</span>
      </header>
      <p class="hint">A gauge for long-term inflation expectations and fiscal sustainability. Sensitive to government deficits, long-term inflation expectations, pension and insurance demand, and global risk sentiment.</p>
      <p class="hint"><em>Higher 30-year yields</em> can signal inflation concerns, fiscal stress, or weak demand for long-duration bonds.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Treasury yields &amp; the stock market</h2>
      </header>
      <p class="hint">Higher Treasury yields make bonds more attractive relative to stocks. As yields rise, investors may move from stocks into bonds, borrowing becomes more expensive, corporate investment slows, credit conditions tighten, and interest on new loans increases.</p>
      <p class="hint">Risk assets often struggle when Treasury yields rise rapidly, when the Federal Reserve hikes interest rates, or when liquidity conditions tighten.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">US Dollar strength (DXY)</h2>
        <span class="card-eyebrow">Overview</span>
      </header>
      <p class="hint">The US Dollar Index (DXY) measures the strength of the US dollar relative to a basket of foreign currencies. Dollar strength has major effects on corporate earnings, commodity prices, emerging markets, global liquidity, and risk appetite.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Stronger US dollar (rising DXY)</h2>
        <span class="card-eyebrow">Bearish for stocks</span>
      </header>
      <p class="hint"><em>Multinational earnings take a hit.</em> Approximately 40% of S&amp;P 500 revenue comes from overseas. A stronger dollar means foreign earnings convert into fewer US dollars, and reported earnings decline.</p>
      <p class="hint"><em>US exports become more expensive.</em> American goods become less competitive globally — a headwind for exporters, industrial companies, and manufacturing sectors.</p>
      <p class="hint"><em>Commodities often fall.</em> Commodities are priced in USD, so a stronger dollar typically pressures energy, materials, agriculture, and metals.</p>
      <p class="hint"><em>Emerging markets suffer.</em> Borrowing in USD becomes more expensive — capital outflows, higher debt stress, and weakening foreign currencies follow.</p>
      <p class="hint"><em>Higher yields often accompany a stronger dollar.</em> The combination makes risk assets less attractive.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Weaker US dollar (falling DXY)</h2>
        <span class="card-eyebrow">Bullish for stocks</span>
      </header>
      <p class="hint"><em>Good for stocks.</em> Supports earnings growth, global liquidity, and risk appetite.</p>
      <p class="hint"><em>Boosts multinational earnings.</em> Foreign earnings convert into more US dollars — positive for large multinationals, technology companies, and global consumer brands.</p>
      <p class="hint"><em>US exports become cheaper.</em> American goods become more competitive internationally.</p>
      <p class="hint"><em>Commodities often rise.</em> A weaker dollar is a major tailwind for gold, industrials, materials, and energy.</p>
      <p class="hint"><em>Emerging markets &amp; international stocks perform better.</em> Foreign assets become worth more in USD terms — supportive for international equities, EM, and foreign currencies.</p>
      <p class="hint"><em>Easier global financial conditions.</em> Encourages risk-on behavior across markets.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Winners during weak-dollar environments</h2>
      </header>
      <ul class="bonds-usd-list">
        <li>Multinationals</li>
        <li>Exporters</li>
        <li>Cyclicals</li>
        <li>Commodities</li>
        <li>International stocks</li>
        <li>Emerging markets</li>
      </ul>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Dollar &amp; stock-market relationship</h2>
        <span class="card-eyebrow">Caveats</span>
      </header>
      <p class="hint">The relationship is not always perfectly inverse.</p>
      <p class="hint"><em>Strong growth periods.</em> Sometimes stocks and the dollar rise together — this can occur during strong US economic growth.</p>
      <p class="hint"><em>Risk-off environments.</em> Typically the dollar rises while stocks fall — investors seek safety in USD assets.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Gold &amp; dollar inverse correlation</h2>
      </header>
      <p class="hint"><em>Gold is priced in USD.</em> A stronger dollar makes gold more expensive for foreign buyers and less attractive globally.</p>
      <p class="hint"><em>Gold pays no yield.</em> A stronger dollar often comes with higher interest rates and higher Treasury yields, which increases the opportunity cost of holding gold.</p>
      <p class="hint"><em>The dollar competes with gold as a safe haven.</em> When investors seek safety, capital can flow into either USD or gold — a strengthening dollar often pressures gold prices.</p>
    </section>

    <section class="card">
      <header class="card-header">
        <h2 class="card-title">Summary</h2>
        <span class="card-eyebrow">TL;DR</span>
      </header>
      <p class="hint"><em>Weak dollar</em> — generally bullish for stocks, bullish for commodities, supportive of risk assets. Weak dollar + falling yields often supports strong bull-market rallies.</p>
      <p class="hint"><em>Strong dollar</em> — generally bearish for stocks, tightens financial conditions, hurts risk assets. Strong dollar + rising Treasury yields can create severe market stress.</p>
    </section>
      </div>
    </details>
  </div>
  <div class="page-pane" id="page-pane-ai-capex" role="region" aria-labelledby="page-tab-ai-capex" hidden>
  ${aiCapexSection()}
  </div>
  <div class="page-pane" id="page-pane-ai-disruption" role="region" aria-labelledby="page-tab-ai-disruption" hidden>
  ${aiDisruptionSection()}
  </div>
  <div class="page-pane" id="page-pane-ram-prices" role="region" aria-labelledby="page-tab-ram-prices" hidden>
  ${ramPricesSection()}
  </div>
  <div class="page-pane" id="page-pane-accelerator-prices" role="region" aria-labelledby="page-tab-accelerator-prices" hidden>
  ${acceleratorPricesSection()}
  </div>
  <div class="page-pane" id="page-pane-central-bank-gold" role="region" aria-labelledby="page-tab-central-bank-gold" hidden>
  ${centralBankGoldSection()}
  </div>
  <div class="page-pane" id="page-pane-search-interest" role="region" aria-labelledby="page-tab-search-interest" hidden>
  ${searchInterestSection()}
  </div>
  <div class="page-pane" id="page-pane-commodities" role="region" aria-labelledby="page-tab-commodities" hidden>
  ${commoditiesSection()}
  </div>
  <div class="page-pane" id="page-pane-capital-raises" role="region" aria-labelledby="page-tab-capital-raises" hidden>
  ${capitalTimelineSection()}
  ${capitalRaisesSection()}
  ${ipoCreditSection()}
  </div>
  <div class="page-pane" id="page-pane-bottom-tracker" role="region" aria-labelledby="page-tab-bottom-tracker" hidden>
  <div class="mr-line" data-mr-line="bottom-tracker" role="region" aria-label="Market risk reads" hidden></div>
  ${bottomTrackerSection()}
  </div>
  <div class="page-pane" id="page-pane-f13" role="region" aria-labelledby="page-tab-f13" hidden>
  ${f13Section()}
  </div>
  <div class="page-pane" id="page-pane-timeline" role="region" aria-labelledby="page-tab-timeline" hidden>
  ${buildTimelineSection()}
  </div>
  <div class="page-pane" id="page-pane-contact" role="region" aria-labelledby="page-tab-contact" hidden>
  ${contactSection()}
  </div>
  <div class="page-pane" id="page-pane-glossary" role="region" aria-labelledby="page-tab-glossary" hidden>
  ${glossarySection()}
  </div>
  <div class="page-pane" id="page-pane-market-map" role="region" aria-labelledby="page-tab-market-map" hidden>
  ${marketMapSection()}
  </div>
  <div class="page-pane" id="page-pane-crowd" role="region" aria-labelledby="page-tab-crowd" hidden>
  ${crowdSection()}
  </div>
  <div class="page-pane" id="page-pane-prediction-markets" role="region" aria-labelledby="page-tab-prediction-markets" hidden>
  ${predictionMarketsSection()}
  </div>
  <div class="page-pane" id="page-pane-history-rhymes" role="region" aria-labelledby="page-tab-history-rhymes" hidden>
  ${historyRhymesSection()}
  </div>
  <div class="page-pane" id="page-pane-whats-changed" role="region" aria-labelledby="page-tab-whats-changed" hidden>
  ${whatsChangedSection()}
  </div>
  <div class="page-pane" id="page-pane-past-day" role="region" aria-labelledby="page-tab-past-day" hidden>
  ${pastDaySection()}
  </div>
  <div class="page-pane" id="page-pane-earnings-week" role="region" aria-labelledby="page-tab-earnings-week" hidden>
  ${earningsWeekSection()}
  </div>
  ${docPanesHtml()}
</main>
<footer class="site-footer">
  <div>Built <span id="footer-built-time" class="muted" data-built-at="${builtAtIso}">checking&hellip;</span></div>
  <div class="muted">All analytical and editorial content is AI-generated or algorithmically produced and may be wrong. Verify independently. Data: third-party sources. For information only — not investment advice.</div>
  <div><a class="foot-discord" href="${DISCORD_INVITE_URL}" target="_blank" rel="noopener">Discuss the research in our Discord</a></div>
  <div><a class="foot-support" href="${KO_FI_URL}" target="_blank" rel="noopener">Support Mingstreet on Ko-fi</a></div>
  <div><a href="/?tab=privacy">Privacy Policy</a> · <a href="/?tab=terms">Terms of Use</a> · <a href="/?tab=glossary">Words used on this site</a> · <a href="/?tab=contact">Send us a message</a> · <button type="button" class="link-btn foot-kb" data-kb-help>Keyboard shortcuts</button></div>
  <div class="muted foot-credit">Price charts by <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noopener">TradingView Lightweight Charts&trade;</a>, Copyright &copy; 2025 TradingView, Inc.</div>
</footer>
<!-- Phone tab bar (hidden on wider screens): each button opens the sidebar at
     that section; Search opens the command palette. -->
<nav class="phone-tabbar" id="phone-tabbar" aria-label="Site sections">
  ${phoneTabBarHtml()}
</nav>
<button id="back-to-top" class="back-to-top" type="button" aria-label="Back to top" title="Back to top">
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>
</button>
<div id="cmd-palette" class="cmd-palette" hidden role="dialog" aria-modal="true" aria-labelledby="cmd-palette-title">
  <div class="cmd-palette-backdrop" data-cmd-close></div>
  <div class="cmd-palette-modal" role="document">
    <h2 id="cmd-palette-title" class="cmd-palette-srtitle">Command palette</h2>
    <div class="cmd-palette-input-wrap">
      <svg class="cmd-palette-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="text" id="cmd-palette-input" placeholder="Find a stock (NVDA, Apple), a page or a theme…" autocomplete="off" spellcheck="false" aria-label="Search stocks, pages and themes" aria-controls="cmd-palette-results" aria-expanded="true" />
      <kbd class="cmd-palette-kbd">esc</kbd>
    </div>
    <ul id="cmd-palette-results" class="cmd-palette-results" role="listbox" aria-label="Command palette results"></ul>
    <div class="cmd-palette-footer">
      <span><kbd>↑↓</kbd> navigate</span>
      <span><kbd>↵</kbd> open</span>
      <span><kbd>esc</kbd> close</span>
    </div>
  </div>
</div>
<script>window.STONKS_MANIFEST=${manifestPayload};<\/script>
<script>window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};<\/script>
<script defer data-disable-auto-track="1" src="/_vercel/insights/script.js"></script>
<script src="app.js?v=${cacheBustFor("app")}" defer></script>
<script type="module" src="js/streaks.js?v=${cacheBustFor("streaks")}"></script>
<script type="module" src="js/book-views.js?v=${cacheBustFor("bookViews")}"></script>
</body>
</html>`;
}
