import { sportsFactory } from '../scripts/render/sports-client.mjs';
import { oddsCalcFactory } from '../lib/sports/odds-calc.mjs';
import { decodePrefill as sportsDecodePrefill } from '../lib/sports/prefill.mjs';
import { SPORTS_STATS, SOCCER_LEAGUES } from '../lib/sports/schema.mjs';
import { SPORTS_PAGE_IDS } from '../lib/owner-access-policy.mjs';
import { chartHoverJs, chartHoverCss } from '../scripts/render/chart-hover.mjs';
import { renderSportsCss } from '../scripts/render/sports-css.mjs';
import { contentAssetVersion } from '../lib/asset-version.mjs';
import { siteLocale } from '../lib/site-locales.mjs';
import { readFileSync } from 'node:fs';
import { startSports } from './browser.mjs';
import { nbaRankings } from './nba-rankings.mjs';
import { nbaPlays } from './nba-plays.mjs';
import { nbaWorkspace } from './nba.mjs';
import { sportsCardViewFactory } from './player-view.mjs';
import { sportsAllPicks } from './all-picks.mjs';

import { I18N_LANGS, i18nPickerHtml, renderI18nJs, renderI18nCss } from '../scripts/render/i18n-client.mjs';

// The Sports pages' stat names and groups (no combo recipes: the server sums those).
const SPORTS_STAT_CATALOG = Object.fromEntries(Object.entries(SPORTS_STATS).map(([lg, list]) => [lg, list.map((s) => ({ id: s.id, label: s.label, short: s.short, group: s.group, model: !!s.model }))]));

const icons = {
  'sports-all-picks': '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3.5 6 1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2"/>',
  'sports-nba': '<circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5v19"/><path d="M5.3 5.3c2.6 2.4 2.6 11 0 13.4M18.7 5.3c-2.6 2.4-2.6 11 0 13.4"/>',
  'sports-nfl': '<path d="M20.5 3.5c-6-1-12.6.9-15.7 4S2.5 17.5 3.5 20.5c3 1 10-.2 13.2-3.3s4.8-9.7 3.8-13.7z"/><path d="m9 15 6-6M10.5 10.5l3 3M12.5 8.5l3 3M8.5 12.5l3 3"/>',
  'sports-mlb': '<circle cx="12" cy="12" r="9.5"/><path d="M6.2 4.6c2.3 2.2 2.3 12.6 0 14.8M17.8 4.6c-2.3 2.2-2.3 12.6 0 14.8"/><path d="m7.6 8 1.6-.4M7.9 12h1.6M7.6 16l1.6.4M16.4 8l-1.6-.4M16.1 12h-1.6M16.4 16l-1.6.4"/>',
  'sports-soccer': '<circle cx="12" cy="12" r="9.5"/><path d="m12 7.5 4.3 3.1-1.6 5h-5.4l-1.6-5z"/><path d="M12 2.5v5M16.3 10.6l4.6-1.4M14.7 15.6l2.8 4M9.3 15.6l-2.8 4M7.7 10.6 3.1 9.2"/>',
  'sports-pick-builder': '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/><path d="m15 16 1.5 1.5L19 15"/>',
};
// The first label is the page the site opens on; the tab order is SPORTS_PAGE_IDS.
const labels = {
  "sports-nba": "NBA",
  "sports-nfl": "NFL",
  "sports-mlb": "MLB",
  "sports-soccer": "Soccer",
  "sports-pick-builder": "Pick Builder",
  "sports-all-picks": "All picks"
};
const introductions = {
  "sports-all-picks": "Our best player lines and moneylines right now, with the sportsbook to use.",
  "sports-nba": "Find a player to compare game logs, previous lines and opponent defense. Private research and paper picks only.",
  "sports-nfl": "One PrizePicks prop from each team per game, player analysis and a win/bust track record. Private research and paper picks only.",
  "sports-mlb": "The best PrizePicks props per game, hitter and pitcher analysis, team bets and a win/bust track record. Private research and paper picks only.",
  "sports-soccer": "Premier League, LaLiga, Bundesliga, Serie A, Ligue 1, MLS and the Champions League: player props, team bets with the draw, player analysis and a win/bust track record. Private research and paper picks only.",
  "sports-pick-builder": "Put 1 to 6 picks together with the payout your app shows, see the chance it hits and what it is worth, and save it as a paper pick. Nothing is ever placed with a sportsbook."
};
const aliases = {
    sports: 'sports-nba', nba: 'sports-nba', basketball: 'sports-nba', nfl: 'sports-nfl', football: 'sports-nfl', mlb: 'sports-mlb', baseball: 'sports-mlb', soccer: 'sports-soccer', 'football-soccer': 'sports-soccer', epl: 'sports-soccer', 'premier-league': 'sports-soccer', 'pick-builder': 'sports-pick-builder', 'sports-picks': 'sports-pick-builder', 'paper-picks': 'sports-pick-builder', 'all-picks': 'sports-all-picks', picks: 'sports-all-picks',
};

export function renderSports() {
  const locales = Object.fromEntries(I18N_LANGS.filter(l => l.code !== 'en').map(({ code }) =>
    [code, siteLocale('sports', readFileSync(new URL(`../i18n/${code}.json`, import.meta.url), 'utf8'))]));
  const styles = readFileSync(new URL('./shell.css', import.meta.url), 'utf8') + renderI18nCss() + chartHoverCss + renderSportsCss()
    + readFileSync(new URL('./player-view.css', import.meta.url), 'utf8')
    + readFileSync(new URL('./nba.css', import.meta.url), 'utf8')
    + readFileSync(new URL('./all-picks.css', import.meta.url), 'utf8');
  const app = `(() => {
  "use strict";
  const escapeHtml = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  ${renderI18nJs(contentAssetVersion(Object.values(locales).join('')))}
  ${chartHoverJs}
  (${startSports.toString()})(${sportsFactory.toString()}, {
    nbaWorkspace: ${nbaWorkspace.toString()},
    nbaPlays: ${nbaPlays.toString()},
    nbaRankings: ${nbaRankings.toString()},
    cardView: ${sportsCardViewFactory.toString()},
    allPicks: ${sportsAllPicks.toString()},
    oddsCalc: (${oddsCalcFactory.toString()})(),
    decodePrefill: ${sportsDecodePrefill.toString()},
    statCatalog: ${JSON.stringify(SPORTS_STAT_CATALOG)},
    soccerLeagues: ${JSON.stringify(SOCCER_LEAGUES.map(({id, label, short}) => ({id, label, short})))},
    hover: points => ' data-ch="' + escapeHtml(JSON.stringify(points.map(p => [p.x, p.y, p.label]))) + '"'
  }, ${JSON.stringify(labels)}, ${JSON.stringify(aliases)});
})();
`;
  const nav = SPORTS_PAGE_IDS.map(id => `<a id="page-tab-${id}" data-page-tab="${id}" href="?tab=${id}">
    <svg viewBox="0 0 24 24" aria-hidden="true">${icons[id]}</svg>${labels[id]}</a>`).join('');
  const panes = SPORTS_PAGE_IDS.map(id => `<section class="page-pane sp-section" id="page-pane-${id}" aria-labelledby="page-tab-${id}" hidden>
    <h1>${labels[id]}</h1><p class="use-intro">${introductions[id]}</p>
    <div id="${id}-root" aria-live="polite"></div>
  </section>`).join('');
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Mingstreet Sports</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css?v=${contentAssetVersion(styles)}">
<script defer src="/app.js?v=${contentAssetVersion(app)}"></script>
</head><body>
<header class="mast"><div class="frame">
  <a href="/" class="brand"><img src="/favicon.svg" alt="" width="32" height="32">Mingstreet <strong>Sports</strong></a>
  <button type="button" id="nb-menu" aria-label="Site menu" aria-expanded="false" hidden>
    <svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
  </button>
  ${i18nPickerHtml()}
  <button id="theme">Theme</button>
  <button id="settings" hidden>Settings</button><button id="logout" hidden>Log out</button>
</div></header>
<main class="frame">
  <section id="gate" class="gate">
    <p class="eyebrow">Owner access</p><h1>Mingstreet Sports</h1>
    <p id="status" role="status">Checking your session…</p>
    <a class="login" href="/api/auth/discord-login" hidden>Sign in with Discord</a>
    <noscript>Enable JavaScript to use the sports boards.</noscript>
  </section>
  <template id="boards">
    <nav data-nav-group="sports" aria-label="Sports">${nav}</nav>
    ${panes}
  </template>
  <dialog id="controls" aria-labelledby="controls-title"><form method="dialog"><button>Close</button></form>
    <h2 id="controls-title">Sports settings</h2><p id="feedback" role="status"></p><div id="switches"></div>
  </dialog>
</main>
</body></html>
`;
  return { html, app, styles, locales };
}
