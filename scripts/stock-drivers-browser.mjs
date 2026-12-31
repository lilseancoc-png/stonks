// Browser check for "What drives each stock" (2026-12-28): the Owner page and
// the stock page's card draw a made-up market at 1440 light and 390 dark with
// no page error, raw value or sideways scroll; picking a stock from the board,
// a list or the menu works; the timeline reads by pointer and by key; the card
// steps aside on other tabs; "off", missing and broken files say so in one
// line; a public visitor never sees it and never asks for the file.
// Run: node scripts/stock-drivers-browser.mjs (after the render output is current)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { madeUpDrivers } from './fixtures/stock-drivers.mjs';
import { STOCK_DRIVERS_KEY } from '../lib/stock-drivers.mjs';

const output = process.env.STOCK_DRIVERS_BROWSER_OUT || resolve(tmpdir(), 'stonks-stock-drivers-browser');
await mkdir(output, { recursive: true });
const { file, bars } = madeUpDrivers();
const stock = (s) => (bars[s] ? { symbol: s, name: s, marketState: 'CLOSED', spot: bars[s].at(-1).c, priceSeries: { t: bars[s].slice(-252).map((b) => b.t), c: bars[s].slice(-252).map((b) => b.c) }, technicals: { sma: {} }, fundamentals: { name: s }, news: { paragraph: 'A made-up paragraph.', builtAt: '2026-12-24T21:00:00Z' } } : null);
let answer = file, owner = true;
const site = await startSiteServer({ owner: () => owner, data: (k) => (k === STOCK_DRIVERS_KEY ? answer : stock(/([A-Z]+)\.json$/.exec(k)?.[1])) });
const browser = await launchBrowser();
const open = async (o) => { const t = await openTab(browser, site.base, { tab: 'stock-drivers', ...o }); await settle(t.page); return t; };
const text = (t, sel) => t.page.locator(sel).innerText();
const clean = async (t, name) => { const p = await pageProblems(t); assert.deepEqual(p, [], `${name}: ${p.join('; ')}`); await t.page.screenshot({ path: resolve(output, `${name}.jpg`), type: 'jpeg', quality: 70, fullPage: true }); };

try {
  await selfTest(browser, site.base);
  for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) {
    const t = await open({ width, theme, extra: '&symbol=CSCO' });
    await t.page.waitForSelector('#drv-one .drv-title');
    assert.match(await text(t, '#stock-drivers-status'), /9 stocks · prices to/);
    assert.equal(await text(t, '#drv-one .drv-title'), 'CSCO: re-priced with no new numbers');
    assert.ok((await text(t, '#drv-one')).includes('A <b>big</b> customer signs'), 'a headline is shown as text, never as markup');
    assert.match(await text(t, '#drv-one'), /Its biggest days on its own: [A-Z][a-z]{2} \d+ \(\+3\d\.\d%\)[\s\S]*What might be behind it[\s\S]*timing, not proof/);
    assert.equal(await t.page.locator('.drv-chips button').count(), 9);
    assert.match(await text(t, '#stock-drivers-root'), /Not enough history yet: SPCX \(120 sessions\)/);
    // Bars add up to the total that is shown.
    const nums = (await t.page.locator('#drv-one .drv-bar b').allInnerTexts()).map((v) => Number(v.replace('−', '-').replace(/[+%]/g, '')));
    assert.equal(nums.slice(0, 4).reduce((a, v) => a + v, 0), nums[4]);
    await t.page.click('.drv-chips [data-drv-go="ZS"]');
    assert.equal(await text(t, '#drv-one .drv-title'), 'ZS: the deal leads'); assert.match(t.page.url(), /symbol=ZS/);
    assert.equal(await t.page.getAttribute('.drv-chips [data-drv-go="ZS"]', 'aria-pressed'), 'true');
    await t.page.selectOption('#drv-sel', 'NKE');
    assert.equal(await text(t, '#drv-one .drv-title'), 'NKE: fundamentals lead');
    // The timeline by pointer and by key.
    const svg = t.page.locator('#drv-one svg'), tip = '#drv-one .drv-tip', end = await text(t, tip);
    assert.match(end, /Driver: Fundamentals, since/);
    await svg.scrollIntoViewIfNeeded(); const box = await svg.boundingBox();
    await t.page.mouse.move(box.x + 10, box.y + 60); const early = await text(t, tip); assert.notEqual(early, end);
    await t.page.mouse.move(box.x + 10, box.y - 60); assert.equal(await text(t, tip), end, 'leaving goes back to today');
    await svg.focus(); await t.page.keyboard.press('Home'); assert.match(await text(t, tip), /before this chart starts/);
    await t.page.keyboard.press('End'); assert.equal(await text(t, tip), end);
    await clean(t, `page-${width}-${theme}`);
    await t.context.close();

    const s = await open({ width, theme, tab: 'stock', extra: '&s=NVDA' });
    await s.page.waitForSelector('#stp-driver .drv-title');
    assert.equal(await text(s, '#stp-driver .drv-title'), 'NVDA: re-priced with no new numbers');
    const y = async (sel) => (await s.page.locator(sel).boundingBox()).y;
    assert.ok(await y('#stp-driver') < await y('#stp-chart'), 'the card sits above the price chart');
    assert.equal(await s.page.locator('#stp-driver details.drv-why').getAttribute('open') !== null, width > 640, 'the detail is folded on a phone');
    await s.page.waitForSelector('#stp-driver-line svg rect');
    assert.match(await text(s, '#stp-tab-body'), /What is moving it/, 'the rest of the Overview is still there');
    await clean(s, `stock-${width}-${theme}`);
    await s.page.click('[data-stock-tab="news"]'); assert.ok(await s.page.locator('#stp-driver').isHidden(), 'the card steps aside on other tabs');
    await s.page.click('[data-stock-tab="overview"]'); await s.page.waitForSelector('#stp-driver .drv-title'); await s.page.waitForSelector('#stp-driver-line svg rect');
    await s.context.close();
  }
  // Too new, and a fund the file does not hold.
  bars.SPCX = bars.WMT;
  const young = await open({ tab: 'stock', extra: '&s=SPCX' }); await young.page.waitForSelector('#stp-driver .stp-empty');
  assert.match(await text(young, '#stp-driver'), /Too new: .* has 120/); await young.context.close();
  const fund = await open({ tab: 'stock', extra: '&s=SPY' }); await fund.page.waitForSelector('#stp-tab-body .stp-returns'); assert.ok(await fund.page.locator('#stp-driver').isHidden()); await fund.context.close();
  // Off, missing and broken files.
  for (const [payload, say] of [[{ v: 1, off: true }, /Switched off in Owner Settings/], [null, /Not written yet/], [{ v: 1 }, /Not written yet/]]) {
    answer = payload;
    const t = await open({}); await t.page.waitForFunction(() => !/Loading|Loads on/.test(document.getElementById('stock-drivers-status').textContent));
    assert.match(await text(t, '#stock-drivers-status'), say); await clean(t, 'none'); await t.context.close();
    const s = await open({ tab: 'stock', extra: '&s=NVDA' }); await s.page.waitForSelector('#stp-tab-body .stp-returns'); assert.ok(await s.page.locator('#stp-driver').isHidden()); await s.context.close();
  }
  // A public visitor.
  // A daily record that can't be read: the page works and says so.
  {
    answer = { ...file, log: { unreadable: true } };
    const t = await open({ width: 1440, theme: 'light', extra: '' });
    await t.page.waitForSelector('#drv-one .drv-title');
    assert.match(await t.page.locator('#stock-drivers-root').textContent(), /record of labels could not be read at this build[\s\S]*needs a repair\./);
    assert.ok(!/sessions? so far/.test(await t.page.locator('#stock-drivers-root').textContent()));
    await t.context.close();
  }
  answer = file; owner = false; site.asks.data.length = 0;
  const pub = await open({ extra: '&symbol=NVDA' }); assert.ok(await pub.page.locator('#page-pane-stock-drivers').isHidden()); await pub.context.close();
  const ps = await open({ tab: 'stock', extra: '&s=NVDA' }); await ps.page.waitForSelector('#stp-tab-body .stp-returns');
  assert.equal(await ps.page.locator('#stp-driver, #stp-driver-line').count(), 0); await ps.context.close();
  assert.ok(!site.asks.data.includes(STOCK_DRIVERS_KEY), 'a visitor never asks for the Owner file');
  console.log('stock-drivers browser: all checks passed. Pictures: ' + output);
} finally { await browser.close(); await site.close(); }
