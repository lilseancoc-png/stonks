// Browser check for Mission Control (docs/mission-control.md) on the committed
// (or rendered) site with made-up data: the windows load two at a time from one
// start-up read, tap in and Escape out, Back / Forward / reload, spaces and
// editing, windows out of sight stop refreshing, new data reloads them, a
// failed window says so, dragging, Undo, keys and refresh, and a public
// visitor gets no trace of it.
// Nothing here leaves the machine.
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/mission-control-browser.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isPremiumKey } from '../lib/premium-keys.mjs';
import { launchBrowser, openTab, pageProblems, ROOT, settle, startSiteServer } from './browser-harness.mjs';

// The shipped page files may trail their renderer until the next build
// commits them (a PR never carries a render), so there is nothing to test yet.
const [app, html] = await Promise.all(['app.js', 'index.html'].map((f) => readFile(ROOT + f, 'utf8')));
if (!app.includes('stonks-mission-control-v1') || !html.includes('mission-toggle')) {
  console.log('NOTE mission-control-browser: the shipped page files trail their renderer; the next build regenerates them. Skipped.');
  process.exit(0);
}

let n = 0;
const check = (c, m) => { assert.ok(c, m); n++; };
const same = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const stamp = (h) => ({ _meta: { renderedAtIso: new Date(Date.now() - h * 3600000).toISOString() } });
const data = { 'manifest-free.json': {}, 'manifest.json': stamp(1), 'picks-open.json': { builtAtIso: new Date().toISOString(), open: [] },
  'heatmap.json': { ...stamp(1), builtAtIso: new Date().toISOString(), tickers: [['NVDA', 'NVIDIA Corporation', 4e12, 1.2], ['AAPL', 'Apple Inc.', 3e12, -0.6], ['JPM', 'JPMorgan Chase & Co.', 8e11, 0.3]].map(([t, n, mc, ch]) => ({ t, n, s: 'Test', i: 'Test', mc, ch, sp: 100 })) } };
let owner = true;
const server = await startSiteServer({
  owner: () => owner, boot: true, data: (key) => data[key] ?? null,
  api: (url) => url.pathname === '/api/auth/owner-controls' ? { dial: { level: 'normal' }, avoid: [], watch: [], log: [], limits: {} }
    : url.pathname === '/api/auth/owner-watchlist' ? { symbols: ['NVDA'] } : url.searchParams.get('checker') === 'summary' ? { version: 1, monitor: { status: 'ok' }, counts: {}, checks: [] } : undefined,
});
const browser = await launchBrowser();
const open = async (o) => { const s = await openTab(browser, server.base, o); s.page.setDefaultTimeout(10000); return s; };
const forget = () => { server.asks.data.length = server.asks.api.length = 0; };
const starts = () => server.asks.api.filter((x) => x === '/api/auth/me').length;
const shown = '.mc-tile:not(.is-off)';
const ready = (p, count) => p.waitForFunction(([sel, k]) => { const t = document.querySelectorAll(sel); return t.length === k && [...t].every((x) => !x.classList.contains('is-waiting')); }, [shown, count], { timeout: 25000 });
const names = (p) => p.locator(shown + ' .mc-name b').allTextContents();
const at = (p) => p.evaluate(() => ({ tab: new URLSearchParams(location.search).get('tab'), on: document.body.classList.contains('mc-on'), open: (document.querySelector('.mc-tile.is-open b') || {}).textContent || '' }));
const button = (p, name) => p.locator('.mc').getByRole('button', { name, exact: true });
// The scaled windows are pages of their own; the page around them is what is checked here.
const clean = async (s, what) => { same(await pageProblems(s, { allowCovers: true }), [], what); };
const inside = (p) => p.evaluate((sel) => {
  const out = [], stage = document.querySelector('.mc-stage').getBoundingClientRect(), boxes = [...document.querySelectorAll(sel)].map((t) => t.getBoundingClientRect());
  boxes.forEach((b, i) => {
    if (b.left < stage.left - 1 || b.right > stage.right + 1 || b.top < stage.top - 1 || b.bottom > stage.bottom + 1 || stage.bottom > innerHeight + 1) out.push('window ' + i + ' is cut off');
    if (b.width < 110 || b.height < 100) out.push('window ' + i + ' is too small: ' + Math.round(b.width) + ' x ' + Math.round(b.height));
    boxes.slice(i + 1).forEach((c) => { if (b.left < c.right - 1 && c.left < b.right - 1 && b.top < c.bottom - 1 && c.top < b.bottom - 1) out.push('windows overlap'); });
  });
  return out;
}, shown);

async function windowsOnScreen() {
  const s = await open({ tab: 'home', height: 900, now: Date.now() }), p = s.page;
  await settle(p, 1200);
  await p.evaluate(() => {
    window.__most = 0;
    new MutationObserver(() => { window.__most = Math.max(window.__most, [...document.querySelectorAll('.mc-tile.is-waiting')].filter((t) => /Loading/.test(t.textContent)).length); }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  forget();
  await p.locator('#mission-toggle').click();
  await ready(p, 6);
  same(await names(p), ['Open picks', 'Strategy engines', 'Top picks', 'Market analysis', 'Heatmap', 'News'], 'the Desk space');
  check(starts() <= 1, 'six windows cost at most one start-up read, not ' + starts());
  check(!server.asks.data.some((k) => /^manifest/.test(k)), 'no window fetches the start files itself: ' + server.asks.data);
  check(!server.asks.api.some((x) => /owner-controls|owner-watchlist|checker=summary/.test(x)), 'nor the controls, watchlist or checker line: ' + server.asks.api);
  check(await p.evaluate(() => window.__most) <= 2, 'two windows load at a time');
  same(await inside(p), [], 'six windows fit the screen');
  await clean(s, 'all windows');
  check(await p.locator('#main-content').isHidden(), 'the page behind is put away');
  check(/^Site updated /.test(await p.locator('.mc-fresh').textContent()), 'says when the site was built');

  // Tap in, step, and back out.
  await button(p, 'Open Heatmap').click();
  same(await at(p), { tab: 'mission-control', on: true, open: 'Heatmap' }, 'a tap opens the window');
  const modes = () => p.evaluate(() => [...document.querySelectorAll('.mc-tile')].map((t) => t.querySelector('iframe').contentDocument.hidden));
  await p.waitForTimeout(400);
  same(await modes(), [false, false, false, false, false, false], 'a quick look leaves the others running');
  await p.clock.fastForward(31000);
  await p.waitForTimeout(300);
  same(await modes(), [true, true, true, true, false, true], 'after half a minute the others rest');
  check(await p.frameLocator('.mc-tile.is-open iframe').locator('.wf-head').first().isVisible(), 'an open window shows the whole page');
  await button(p, 'Next window').click();
  same((await at(p)).open, 'News', 'next window');
  await p.locator('.mc-tile.is-open iframe').evaluate((f) => f.contentDocument.body.focus());
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.mc-tile.is-open'));
  await p.waitForTimeout(400);
  same(await modes(), [false, false, false, false, false, false], 'every window runs again');
  same(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Open News', 'focus returns to that window');
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('Enter');
  same((await at(p)).open, 'Heatmap', 'arrow keys and Enter work');
  await p.goBack();
  same(await at(p), { tab: 'mission-control', on: true, open: '' }, 'Back shows all windows');
  await p.goForward();
  same((await at(p)).open, 'Heatmap', 'Forward opens it again');
  await p.reload();
  await p.waitForFunction(() => document.querySelector('.mc-tile.is-open:not(.is-waiting)'), null, { timeout: 30000 });
  same((await at(p)).open, 'Heatmap', 'a reload keeps it open');
  await button(p, 'Full page').click();
  same(await at(p), { tab: 'heatmap', on: false, open: '' }, 'Full page opens the normal page');
  await p.goBack();
  same((await at(p)).on, true, 'and Back returns');
  await p.keyboard.press('Alt+m');
  await p.waitForTimeout(100);
  same((await at(p)).on, false, 'Alt+M closes it');
  await p.keyboard.press('Alt+m');
  same((await at(p)).on, true, 'and opens it');
  same(s.errors.concat(s.consoleErrors), [], 'no errors');
  await s.context.close();
}

async function spacesAndEditing() {
  const s = await open({ tab: 'mission-control', height: 900, theme: 'dark' }), p = s.page;
  await ready(p, 6);
  same(await button(p, 'Sports').count(), 0, 'no Sports workspace on Stocks');
  await button(p, 'Morning').click();
  await ready(p, 6);
  same(await inside(p), [], 'six windows fit');
  same(await p.locator('.mc-tile.is-off').count(), 6, 'the other space waits out of sight');
  await button(p, 'New space').click();
  await p.locator('[data-mc-find]').fill('heat');
  await p.locator('.mc-pick', { hasText: 'Heatmap' }).first().click();
  await p.locator('[data-mc-find]').fill('calendar');
  await p.locator('.mc-pick').first().click();
  await p.locator('[data-mc-picked]').click();
  await p.locator('[data-mc-name]').fill('Mine');
  await ready(p, 2);
  same(await names(p), ['Heatmap', 'Calendar'], 'two added windows');
  await button(p, 'Move Calendar earlier').click();
  await p.reload();
  await ready(p, 2);
  same(await names(p), ['Calendar', 'Heatmap'], 'the order and the space are saved');
  check(await button(p, 'Mine').isVisible(), 'and its name');
  await button(p, 'Edit').click();
  await button(p, 'Remove Heatmap').click();
  same(await names(p), ['Calendar'], 'a window is removed');
  await button(p, 'Undo').click();
  await ready(p, 2);
  same(await names(p), ['Calendar', 'Heatmap'], 'Undo puts it back in its place');
  await button(p, 'Remove Heatmap').click();
  await button(p, 'Delete this space').click();
  await ready(p, 6);
  check(!(await button(p, 'Mine').count()), 'the space is deleted');
  await p.keyboard.press('Control+z');
  await ready(p, 1);
  same([await names(p), await button(p, 'Mine').isVisible()], [['Calendar'], true], 'Ctrl+Z brings the space back');
  await button(p, 'Delete this space').click();
  await ready(p, 6);
  await button(p, 'Desk').click();
  check(await p.locator('.mc-toast').isHidden(), 'moving on puts Undo away');
  // A deleted starting space can be had again in a new one.
  await button(p, 'Morning').click();
  await button(p, 'Edit').click();
  await button(p, 'Delete this space').click();
  await button(p, 'New space').click();
  await p.locator('[data-mc-fill="morning"]').click();
  await ready(p, 6);
  check(await button(p, 'Morning').isVisible(), 'a ready-made set fills an empty space and names it');
  // Nine is the most, and every count fits.
  await button(p, 'Research').click();
  await button(p, 'Add window').click();
  for (const page of ['Heatmap', 'News', 'Calendar']) await p.locator('.mc-pick', { hasText: new RegExp('^' + page) }).first().click();
  check(await p.locator('.mc-pick').first().isDisabled(), 'nine windows is the most');
  await p.locator('[data-mc-picked]').click();
  await ready(p, 9);
  same(await inside(p), [], 'nine windows fit');
  await clean(s, 'nine windows');
  // The place a window was scrolled to is kept.
  await button(p, 'Desk').click();
  await ready(p, 6);
  // (Made-up data is short, so take a window with a page longer than itself.)
  const nth = await p.evaluate(() => [...document.querySelectorAll('.mc-tile:not(.is-off) iframe')].findIndex((f) => !/tab=heatmap/.test(f.contentWindow.location.search) && f.contentDocument.documentElement.scrollHeight > f.contentWindow.innerHeight + 60));
  check(nth >= 0, 'one window holds a long page');
  await p.locator('.mc-tile:not(.is-off) .mc-hit').nth(nth).hover();
  await p.mouse.wheel(0, 90);
  await p.waitForTimeout(200);
  const y = () => p.evaluate((i) => [...document.querySelectorAll('.mc-tile:not(.is-off) iframe')][i].contentWindow.scrollY, nth);
  const was = await y();
  check(was > 0, 'the wheel scrolls a small window');
  await p.reload();
  await ready(p, 6);
  await p.waitForTimeout(1200);
  check(Math.abs(await y() - was) < 4, 'and it opens there next time');
  // The Heatmap window shows the map itself, at every text size.
  for (const size of ['m', 'l', 's', 'm']) {
    await p.locator('[data-mc-size="' + size + '"]').click();
    await p.waitForFunction(() => {
      const f = [...document.querySelectorAll('.mc-tile:not(.is-off) iframe')].find((x) => /tab=heatmap/.test(x.contentWindow.location.search));
      return Math.abs(f.contentDocument.getElementById('heatmap-root').getBoundingClientRect().top - 12) < 4;
    }, null, { timeout: 9000 });
  }
  check(true, 'the Heatmap window stays on its map when the text size changes');
  // Something that arrives late above the map does not leave it off its map.
  await p.waitForTimeout(2200);
  const map = () => p.evaluate(() => { const f = [...document.querySelectorAll('.mc-tile:not(.is-off) iframe')].find((x) => /tab=heatmap/.test(x.contentWindow.location.search)); return Math.round(f.contentDocument.getElementById('heatmap-root').getBoundingClientRect().top); });
  await p.evaluate(() => { const d = [...document.querySelectorAll('.mc-tile:not(.is-off) iframe')].find((x) => /tab=heatmap/.test(x.contentWindow.location.search)).contentDocument, late = d.createElement('div'); d.documentElement.style.overflowAnchor = 'none'; late.style.height = '90px'; const pane = d.getElementById('heatmap-root').closest('.page-pane'); pane.prepend(late); });
  check(Math.abs(await map() - 12) > 40, 'the map is pushed down');
  await p.locator('[data-mc-size="l"]').click();
  await p.waitForTimeout(700);
  check(Math.abs(await map() - 12) < 4, 'and put back at the next change of size');
  await p.locator('[data-mc-size="m"]').click();
  // Split view and Mission Control never show together.
  await p.locator('#split-toggle').click();
  await p.waitForTimeout(300);
  same(await p.evaluate(() => ['mc-on', 'split-on'].map((c) => document.body.classList.contains(c))), [false, true], 'split view replaces it');
  await p.locator('#mission-toggle').click();
  same(await p.evaluate(() => ['mc-on', 'split-on'].map((c) => document.body.classList.contains(c))), [true, false], 'and the other way round');
  same(s.errors.concat(s.consoleErrors), [], 'no errors');
  await s.context.close();
}

// Moving windows by hand, number keys, the list of pages, keeping your place,
// refresh and full screen.
async function comforts() {
  const s = await open({ tab: 'mission-control', width: 1440, height: 900, theme: 'light' }), p = s.page;
  await ready(p, 6);
  const mid = async (sel, i) => { const b = await p.locator(sel).nth(i).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const drag = async (from, to) => { await p.mouse.move(...from); await p.mouse.down(); await p.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 }); await p.mouse.move(...to, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(250); };
  await drag(await mid(shown + ' .mc-name', 0), await mid(shown + ' .mc-hit', 5));
  const order = async () => p.evaluate((sel) => [...document.querySelectorAll(sel)].map((t) => [t.querySelector('.mc-name b').textContent, t.offsetTop * 9999 + t.offsetLeft]).sort((a, b) => a[1] - b[1]).map((x) => x[0]), shown);
  same(await order(), ['Strategy engines', 'Top picks', 'Market analysis', 'Heatmap', 'News', 'Open picks'], 'a window is dragged by its name to the last place');
  same([await inside(p), (await at(p)).open, await p.locator('.mc-tile[style*="transform"]').count()], [[], '', 0], 'it lands square and does not open');
  await drag(await mid(shown + ' .mc-hit', 1), await mid(shown + ' .mc-hit', 2));
  same((await order())[0], 'Strategy engines', 'the page inside is no handle until Edit');
  await p.waitForTimeout(100);
  if ((await at(p)).open) await p.keyboard.press('Escape');
  await p.reload();
  await ready(p, 6);
  same(await names(p), ['Strategy engines', 'Top picks', 'Market analysis', 'Heatmap', 'News', 'Open picks'], 'the new order is saved');
  await button(p, 'Edit').click();
  await drag(await mid(shown + ' .mc-hit', 5), await mid(shown + ' .mc-hit', 0));
  same((await order())[0], 'Open picks', 'while editing any part of a window drags it');
  await p.keyboard.press('Escape');
  // Number keys and the name bar open a window.
  await p.keyboard.press('5');
  same((await at(p)).open, 'Heatmap', 'the 5 key opens the fifth window');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.mc-tile.is-open'));
  await p.locator(shown + ' .mc-name', { hasText: 'News' }).click();
  same((await at(p)).open, 'News', 'so does a click on its name');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.querySelector('.mc-tile.is-open'));
  // The list of pages: Enter adds the first match, a click outside closes it.
  await button(p, 'Add window').click();
  await p.keyboard.type('crowd');
  same(await p.locator('.mc-pick.is-first').evaluate((b) => b.firstChild.textContent), 'Crowd & positioning', 'a page with that name leads the matches');
  await p.keyboard.press('Enter');
  same((await names(p)).pop(), 'Crowd & positioning', 'Enter adds it');
  await p.keyboard.type('nvidia');
  await p.waitForFunction(() => /^NVDA/.test((document.querySelector('.mc-pick.is-first') || {}).textContent));
  n++;
  await p.locator(shown + ' .mc-hit').first().click({ position: { x: 30, y: 60 } });
  same([await p.locator('.mc-picker').isHidden(), (await at(p)).open], [true, ''], 'a click outside only closes the list');
  await ready(p, 7);
  // A window opens at the part that was tapped, and goes back to where it was.
  const long = () => p.evaluate(() => { const f = [...document.querySelectorAll('.mc-tile:not(.is-off) iframe')].find((x) => /tab=market/.test(x.contentWindow.location.search)); const d = f.contentDocument; if (!d.getElementById('tall')) { const box = d.createElement('div'); box.id = 'tall'; box.innerHTML = Array.from({ length: 80 }, (_, i) => '<p style="height:40px;margin:0" data-row="' + i + '">Row ' + i + '</p>').join(''); [...d.querySelectorAll('.page-pane')].find((x) => x.getClientRects().length).append(box); } return Math.round(f.contentWindow.scrollY); });
  const rowAt = (fy) => p.evaluate((fy) => { const f = [...document.querySelectorAll('.mc-tile:not(.is-off) iframe')].find((x) => /tab=market/.test(x.contentWindow.location.search)), w = f.contentWindow, e = w.document.elementFromPoint(w.innerWidth / 2, w.innerHeight * fy); return e && e.dataset ? Number(e.dataset.row) : null; }, fy);
  await long();
  const tile = p.locator(shown, { hasText: 'Market analysis' }).locator('.mc-hit');
  await tile.hover();
  await p.mouse.wheel(0, 700);
  await p.waitForTimeout(200);
  const before = await long(), box = await tile.boundingBox();
  check(before > 300, 'the window is scrolled down');
  await p.evaluate(() => document.querySelectorAll('.mc-frame-box').forEach((b) => { b.inert = false; }));
  const wanted = await rowAt(0.6);
  await p.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
  await p.waitForTimeout(700);
  const got = await rowAt(0.6);
  check(Math.abs(got - wanted) <= 1, 'it opens at the row that was tapped: ' + wanted + ', not ' + got);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(700);
  check(Math.abs(await long() - before) < 4, 'and goes back to where it was: ' + before + ', not ' + await long());
  // Refresh loads every window again, two at a time.
  await p.evaluate(() => document.querySelectorAll('.mc-tile iframe').forEach((f) => { f.contentWindow.__old = 1; }));
  await button(p, 'Refresh every window').click();
  await p.waitForFunction(() => { const f = [...document.querySelectorAll('.mc-tile:not(.is-waiting):not(.is-off) iframe')]; return f.length === 7 && f.every((x) => !x.contentWindow.__old); }, null, { timeout: 60000 });
  n++;
  // Full screen puts the site header away; leaving Mission Control ends it.
  await button(p, 'Full screen').click();
  await p.waitForFunction(() => document.fullscreenElement && document.body.classList.contains('mc-big'));
  check(await p.locator('.site-header').isHidden(), 'full screen: only the windows');
  same(await inside(p), [], 'full screen: they fit');
  await p.keyboard.press('Alt+m');
  await p.waitForFunction(() => !document.fullscreenElement && !document.body.classList.contains('mc-big'));
  check(await p.locator('.site-header').isVisible(), 'and the header is back after it');
  same(s.errors.concat(s.consoleErrors), [], 'no errors');
  await s.context.close();
  // On a big screen a small window's page uses its whole width, and rows
  // that say nothing there are put away until it is opened.
  const w = await open({ tab: 'mission-control', width: 2560, height: 1440, theme: 'dark' }), q = w.page;
  await ready(q, 6);
  const pane = () => q.evaluate(() => { const f = document.querySelector('.mc-tile:not(.is-off) iframe'), d = f.contentDocument, m = d.getElementById('main-content').getBoundingClientRect(); return [Math.round(m.width), f.contentWindow.innerWidth, [...d.querySelectorAll('.oc-banner')].filter((x) => x.getClientRects().length).length]; });
  const [wide, screen, banner] = await pane();
  check(screen > 1200 && wide > screen - 20, 'the page fills its window: ' + wide + ' of ' + screen);
  same(banner, 0, 'no "none in force" row in a small window');
  await button(q, 'Open Open picks').click();
  await q.waitForTimeout(400);
  same((await pane())[2] > 0, true, 'it is there once the window is open');
  await w.context.close();
}

async function phones() {
  for (const theme of ['light', 'dark']) {
    const s = await open({ tab: 'mission-control', width: 390, height: 844, theme }), p = s.page;
    await ready(p, 6);
    same(await inside(p), [], 'phone: six windows fit');
    await clean(s, 'phone ' + theme);
    const small = await p.evaluate(() => [...document.querySelectorAll('.mc-bar button')].filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 40).map((b) => b.textContent));
    same(small, [], 'phone: buttons are easy to tap');
    const off = () => p.evaluate(() => [...document.querySelectorAll('.site-header button, .site-header a, .mc-bar button, .mc-edit button, .mc-move button')].filter((b) => b.getClientRects().length && !b.closest('.mc-spaces') && (b.getBoundingClientRect().right > innerWidth || b.getBoundingClientRect().left < 0)).map((b) => b.id || b.textContent));
    same(await off(), [], 'phone: no button runs off the side');
    same(await p.evaluate(() => { const a = document.querySelector('.mc-spaces').getBoundingClientRect(), b = document.querySelector('[data-mc-edit]').getBoundingClientRect(); return Math.abs(a.top - b.top) < 12; }), true, 'phone: spaces and buttons share one row');
    await button(p, 'Edit').click();
    same(await off(), [], 'phone: nor while editing');
    same(await p.evaluate(() => [...document.querySelectorAll('.mc-tile:not(.is-off) .mc-name b')].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent)), [], 'phone: names are whole while editing');
    await clean(s, 'phone editing ' + theme);
    // A finger drags a window while editing.
    const cdp = await s.context.newCDPSession(p), mid = async (i) => { const b = await p.locator(shown + ' .mc-name').nth(i).boundingBox(); return { x: b.x + b.width / 3, y: b.y + b.height / 2 }; };
    const [from, to, was] = [await mid(0), await mid(1), await names(p)];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + (to.x - from.x) * i / 8, y: from.y + (to.y + 20 - from.y) * i / 8 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForTimeout(300);
    same((await p.evaluate(() => JSON.parse(localStorage.getItem('stonks-mission-control-v1')))).spaces[0].w.length, was.length, 'phone: nothing is lost in a drag');
    same(await p.evaluate((sel) => [...document.querySelectorAll(sel)].map((t) => { const b = t.getBoundingClientRect(); return [t.querySelector('.mc-name b').textContent, Math.round(b.top) * 9999 + b.left]; }).sort((a, b) => a[1] - b[1]).slice(0, 2).map((x) => x[0]), shown), [was[1], was[0]], 'phone: a finger drag swaps two windows');
    await button(p, 'Done').click();
    await button(p, 'Open Heatmap').click();
    await p.waitForTimeout(400);
    same((await at(p)).open, 'Heatmap', 'phone: a tap opens it');
    await button(p, 'All windows').click();
    await p.waitForFunction(() => !document.querySelector('.mc-tile.is-open'));
    n++;
    await s.context.close();
  }
}

async function trouble() {
  // A window that does not load says so and can be tried again.
  const s = await open({ tab: 'calendar', height: 900 }), p = s.page;
  let block = true;
  await p.route(/tab=market&embed=1/, (r) => (block ? r.fulfill({ status: 500, contentType: 'text/html', body: '<p>broken</p>' }) : r.fallback()));
  await settle(p, 800);
  await p.locator('#mission-toggle').click();
  await p.locator('.mc-tile.is-failed').waitFor({ timeout: 30000 });
  check(/did not load/.test(await p.locator('.mc-tile.is-failed .mc-wait').textContent()), 'a failed window says so');
  await p.waitForFunction(() => document.querySelectorAll('.mc-tile:not(.is-waiting)').length === 5, null, { timeout: 60000 });
  block = false;
  await p.locator('.mc-tile.is-failed').getByRole('button', { name: 'Try again' }).click();
  await ready(p, 6);
  n++;
  // A new build: the sign-in check brings the new start file, the windows load again.
  await p.evaluate(() => document.querySelectorAll('.mc-tile iframe').forEach((f) => { f.contentWindow.__old = 1; }));
  data['manifest.json'] = stamp(0);
  await p.evaluate(() => { const real = Date.now; Date.now = () => real() + 16 * 60000; window.dispatchEvent(new Event('focus')); });
  await p.waitForFunction(() => { const f = [...document.querySelectorAll('.mc-tile:not(.is-waiting) iframe')]; return f.length === 6 && f.every((x) => !x.contentWindow.__old); }, null, { timeout: 60000 });
  n++;
  // Signed out elsewhere: the next check takes every window away.
  owner = false;
  await p.evaluate(() => { const real = Date.now; Date.now = () => real() + 16 * 60000; window.dispatchEvent(new Event('focus')); });
  await p.waitForFunction(() => !document.querySelector('.mc-frame') && !document.body.classList.contains('mc-on'), null, { timeout: 30000 });
  n++;
  owner = true;
  await s.context.close();
}

async function publicVisitor() {
  owner = false;
  forget();
  const s = await open({ tab: 'mission-control' }), p = s.page;
  await settle(p, 1200);
  check(await p.locator('#mission-toggle').isHidden(), 'public: no button');
  await p.keyboard.press('Alt+m');
  same(await p.evaluate(() => [document.body.classList.contains('mc-on'), document.querySelectorAll('.mc, .mc-frame, [data-tab="mission-control"], [data-go="mission-control"]').length]), [false, 0], 'public: no page, link or window');
  same(server.asks.data.filter((k) => isPremiumKey(k)), [], 'public: no Owner file is asked for');
  await clean(s, 'public');
  await s.context.close();
  owner = true;
  // Never inside itself.
  const e = await open({ tab: 'calendar' });
  await e.page.evaluate(() => { const f = document.createElement('iframe'); f.id = 'copy'; f.src = '/?tab=mission-control&embed=1'; f.width = f.height = 700; document.body.appendChild(f); });
  await settle(e.page, 2500);
  same(await e.page.evaluate(() => { const d = document.getElementById('copy').contentDocument; return [d.documentElement.classList.contains('is-embed'), d.querySelectorAll('.mc-frame').length, d.body.classList.contains('mc-on')]; }), [true, 0, false], 'a framed copy never opens Mission Control');
  await e.context.close();
}

try {
  await windowsOnScreen();
  await Promise.all([spacesAndEditing(), phones(), comforts()]);
  await trouble();
  await publicVisitor();
  console.log('mission-control-browser: ' + n + ' checks passed');
} finally {
  await browser.close();
  await server.close();
}
