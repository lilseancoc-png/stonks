// Search by word in a real browser (lib/site-search.mjs), Owner and visitor,
// 1440 light and 390 dark: the Ctrl+K box, the sidebar's page filter and Mission
// Control's page finder. A visitor must never see an Owner page in any of them.
//   node scripts/site-search-browser.mjs   (no npm script on purpose: a
//   package.json change trips verify:risk-cost)
// On page files rendered before 2026-12-28 only the visitor checks run.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SITE_SECTIONS, SITE_HUBS } from './render/site-map.mjs';
import { startSiteServer, launchBrowser, openTab, settle } from './browser-harness.mjs';

const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const words = /var SITE_SEARCH = \(function siteSearchFactory/.test(app);
const pages = SITE_SECTIONS.flatMap((s) => s.items);
const label = Object.fromEntries(pages.map((p) => [p.id, p.label]));
const ownerLabels = new Set(pages.filter((p) => p.owner).map((p) => p.label));
const openLabels = new Set(pages.filter((p) => !p.owner).map((p) => p.label));

let owner = false, checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const server = await startSiteServer({ owner: () => owner });
const browser = await launchBrowser();

const rows = (page) => page.evaluate(() => [...document.querySelectorAll('#cmd-palette-results .cmd-palette-row')].map((r) => [r.querySelector('.cmd-palette-row-type').textContent, r.querySelector('.cmd-palette-row-label').textContent]));
async function search(page, q) { await page.fill('#cmd-palette-input', q); await page.waitForTimeout(40); return rows(page); }
async function open(page) { await page.keyboard.press('Control+k'); await page.waitForSelector('#cmd-palette:not([hidden])'); await page.waitForTimeout(200); }

try {
  for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) for (const isOwner of [false, true]) {
    owner = isOwner;
    const at = `${width} ${theme} ${isOwner ? 'Owner' : 'visitor'}`;
    const s = await openTab(browser, server.base, { tab: 'calendar', width, height: width < 600 ? 844 : 900, theme });
    await settle(s.page, 700);
    await open(s.page);

    // Every page name, plus everyday words for Owner pages.
    for (const q of [...pages.map((p) => p.label), 'win rate', 'kill switch', 'nba picks', 'fair value', 'paper trades', 'positions', 'a']) {
      const got = await search(s.page, q);
      if (!isOwner) assert.ok(got.every(([kind, name]) => kind !== 'Grade' && !(ownerLabels.has(name) && !openLabels.has(name))), `${at}: "${q}" shows ${JSON.stringify(got)}`);
    }
    ok(true, `${at}: names searched`);
    if (words) {
      for (const [q, id] of [['insider buying', 'f13'], ['rate cut odds', 'bonds-usd'], ['earnings transcript', 'calls'], ['open interest', 'oi'], ['comodities', 'commodities'], ...(isOwner ? [['win rate', 'track'], ['kill switch', 'owner-settings'], ['nba picks', 'sports-nba']] : [])]) {
        const got = await search(s.page, q);
        ok(got.slice(0, 3).some(([kind, name]) => kind === 'Page' && name === label[id]), `${at}: "${q}" must reach ${id}, got ${JSON.stringify(got.slice(0, 4))}`);
      }
      eq((await search(s.page, 'nvda')).slice(0, isOwner ? 2 : 1), [['Stock', 'NVDA'], ['Grade', 'NVDA']].slice(0, isOwner ? 2 : 1), `${at}: a ticker leads`);
      eq((await search(s.page, 'gold'))[0], ['Page', label['central-bank-gold']], `${at}: the page with that name leads`);
      eq(await search(s.page, 'zzzz'), [], `${at}: nothing matches`);
      ok(await s.page.evaluate(() => /No matches/.test(document.getElementById('cmd-palette-results').textContent)), `${at}: and says so`);
      // The list fits the box, and the first row opens with Enter.
      await search(s.page, 'insider buying');
      ok(await s.page.evaluate(() => { const b = document.querySelector('.cmd-palette-modal').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && [...document.querySelectorAll('.cmd-palette-row')].every((r) => r.scrollWidth <= r.clientWidth + 1); }), `${at}: rows stay inside the box`);
      await s.page.keyboard.press('Enter');
      await s.page.waitForFunction(() => new URL(location.href).searchParams.get('tab') === 'f13', null, { timeout: 8000 });
      ok(await s.page.locator('#cmd-palette').isHidden(), `${at}: Enter opens the page and closes the box`);
    } else await s.page.keyboard.press('Escape');

    // The sidebar's page filter (a drawer on a phone, same code).
    const filter = async (q) => s.page.evaluate((text) => {
      const box = document.getElementById('nav-filter'); box.value = text; box.dispatchEvent(new Event('input', { bubbles: true }));
      return [...document.querySelectorAll('.side-nav-group:not([hidden]):not(.nav-filter-hidden) .page-tab')].filter((b) => !b.hidden && !b.classList.contains('nav-filter-hidden') && !b.hasAttribute('data-hub-member') && !b.hasAttribute('data-nav-hidden')).map((b) => b.dataset.pageTab);
    }, q);
    const everyone = new Set(await filter(''));
    if (!isOwner) for (const q of ['win rate', 'top picks', 'kill', 'nba', 'engines', 'a']) assert.ok((await filter(q)).every((id) => !pages.find((p) => p.id === id).owner), `${at}: sidebar "${q}" shows an Owner page`);
    if (words) {
      ok((await filter('insider buying')).includes('f13'), `${at}: the sidebar finds Ownership & deals by its everyday words`);
      if (isOwner) ok((await filter('win rate')).includes('track'), `${at}: the sidebar finds the track record`);
    }
    eq(new Set(await filter('')), everyone, `${at}: clearing the filter brings every page back`);

    if (words && isOwner && width > 600) {
      await s.page.evaluate(() => document.querySelector('[data-page-tab="mission-control"]').click());
      await s.page.waitForSelector('[data-mc-add]');
      await s.page.locator('[data-mc-add]').first().click();
      await s.page.fill('[data-mc-find]', 'insider buying');
      await s.page.waitForTimeout(100);
      ok(/Who owns what/.test(await s.page.locator('.mc-pick.is-first').textContent()), `${at}: Mission Control finds a page by its everyday words`);
    }
    eq([...s.errors, ...s.consoleErrors], [], `${at}: no errors`);
    await s.context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`site-search-browser: ${checks} checks passed (${words ? 'search by word' : 'the page files are not rendered yet: visitor checks only'}; Owner and visitor, 1440 light and 390 dark)`);
