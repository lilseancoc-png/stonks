// Browser check for the "News on open trades" panel on Open picks (news
// pipeline, 2026-11-29): an Owner sees each flagged trade with its level
// (flag / tighten / close), the event and the P&L columns; a "would close"
// label when closing is switched off; phone width in dark mode; and a public
// visitor never asks for news-positions.json. Synthetic data only.
// Run: node scripts/news-positions-browser.mjs (after the render output is current)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';

const output = process.env.NEWS_POSITIONS_BROWSER_OUT || resolve(tmpdir(), 'stonks-news-positions-browser');
await mkdir(output, { recursive: true });
const nowIso = new Date().toISOString();
let owner = true;
let act = true;
const rows = () => [
  { tradeId: 'T1', src: 'picks', symbol: 'ADBE', level: 'close', rule: 'guide-cut', event: { type: 'guidance', surprise: -2, tier: 'wire', title: 'Synthetic company cuts its full-year outlook' }, pnlAtFlag: -12.5, lastPnl: -14 },
  { tradeId: 'T2', src: 'engine', engine: 'Technicals', symbol: 'MSFT', level: 'tighten', event: { type: 'regulatory', surprise: -1, tier: 'publication', title: 'Synthetic regulator opens a review' }, pnlAtFlag: 3.2, lastPnl: -1.1 },
  { tradeId: 'T3', src: 'engine', engine: 'Flow', symbol: 'NVDA', level: 'flag', event: { type: 'product', surprise: -1, tier: 'release', title: 'Synthetic product delay' }, pnlAtFlag: 8, lastPnl: 9.5 },
];
const server = await startSiteServer({
  owner: () => owner,
  data: (key) => {
    if (!owner) return null;
    if (key === 'picks-accuracy.json') return { builtAtIso: nowIso, open: [], closed: [] };
    if (key === 'news-positions.json') return { v: 1, updatedAt: nowIso, rows: [], summary: { act, flags: true, open: rows() } };
    return null;
  },
});
const browser = await launchBrowser();
let checks = 0;
const check = (test, label) => { assert.ok(test, label); checks++; };

try {
  await selfTest(browser, server.base);

  // Owner, desktop light: the panel with all three levels.
  {
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'open-picks' });
    await s.page.locator('#open-picks-root .op-news').waitFor({ timeout: 15000 });
    await settle(s.page, 400);
    const text = await s.page.locator('#open-picks-root .op-news').innerText();
    check(/News on open trades/.test(text), 'Owner: the panel has its heading');
    check(await s.page.locator('#open-picks-root .op-news tbody tr').count() === 3, 'Owner: one row per flagged trade');
    check(/Closed on news/.test(text) && /News against, price agrees/.test(text) && /News against/.test(text), 'Owner: each level is labeled: ' + text);
    check(/Top Picks/.test(text) && /Technicals/.test(text) && /Flow/.test(text), 'Owner: Made by names Top Picks and the engines');
    check(/guidance, surprise -2, wire/.test(text) && /regulatory, surprise -1, publication/.test(text), 'Owner: the event type, surprise and source tier show');
    check(await s.page.locator('#open-picks-root .op-news .sig-neg').count() >= 2, 'Owner: losses read red');
    const p = await pageProblems(s);
    check(p.length === 0, 'Owner desktop: ' + p.join(' | '));
    await s.page.locator('#open-picks-root .op-news').screenshot({ path: resolve(output, 'open-picks-news-1440-light.png') });
    await s.context.close();
  }

  // Owner, phone dark, closing switched off: "would close".
  act = false;
  {
    const s = await openTab(browser, server.base, { width: 390, height: 844, theme: 'dark', tab: 'open-picks' });
    await s.page.locator('#open-picks-root .op-news').waitFor({ timeout: 15000 });
    await settle(s.page, 400);
    const text = await s.page.locator('#open-picks-root .op-news').innerText();
    check(/Would close \(closing off\)/.test(text) && !/Closed on news/.test(text), 'Owner phone: closing off reads "would close": ' + text);
    const p = await pageProblems(s);
    check(p.length === 0, 'Owner phone dark: ' + p.join(' | '));
    await s.page.screenshot({ path: resolve(output, 'open-picks-news-390-dark.png'), fullPage: false });
    await s.context.close();
  }

  // Public visitor: Open picks is Owner-only, and the news log is never asked for.
  owner = false;
  {
    const before = server.asks.data.length;
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'open-picks' });
    await settle(s.page, 1500);
    check(await s.page.locator('.op-news').count() === 0, 'Public: no news panel');
    const asked = server.asks.data.slice(before);
    check(!asked.some((k) => /news-positions\.json/.test(k)), 'Public: never asks for news-positions.json: ' + asked.join(', '));
    await s.context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(checks + ' news-positions browser checks passed. Screenshots: ' + output);
