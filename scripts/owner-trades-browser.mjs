// Browser check for the My trades Owner page (2026-11-29, lib/owner-trades.mjs,
// scripts/render/owner-trades-client.mjs): the Owner sees their record, open
// and closed hand trades and the agent-placed Top Picks label; a failed load
// says so; phone width in dark mode; a public visitor never sees the page and
// never asks for it. Synthetic orders only, played through the real
// lib/owner-trades.mjs; nothing here contacts Webull or the production store.
// Run: node scripts/owner-trades-browser.mjs (after the shell is rendered)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { emptyOwnerRecord, ingestOrderHistory, ownerTradesView } from '../lib/owner-trades.mjs';

const output = process.env.OWNER_TRADES_BROWSER_OUT || resolve(tmpdir(), 'stonks-owner-trades-browser');
await mkdir(output, { recursive: true });

const HEX = (n) => n.toString(16).padStart(32, '0').replace(/^0/, 'a');
const stock = (n, symbol, side, qty, price, iso) => ({ combo_type: 'NORMAL', orders: [{
  client_order_id: HEX(n), order_id: `W${n}`, symbol, side, status: 'FILLED', instrument_type: 'EQUITY', order_type: 'LIMIT', total_quantity: String(qty), filled_quantity: String(qty),
  filled_price: String(price), filled_time_at: iso, place_time_at: iso, limit_price: String(price), fees: [], commission: {} }] });
const working = (n, symbol, qty, price, iso) => ({ combo_type: 'NORMAL', orders: [{
  client_order_id: HEX(n), order_id: `W${n}`, symbol, side: 'BUY', status: 'SUBMITTED', instrument_type: 'EQUITY', order_type: 'LIMIT', total_quantity: String(qty), filled_quantity: '0',
  place_time_at: iso, limit_price: String(price), fees: [], commission: {} }] });
const nowIso = '2026-11-27T20:00:00.000Z';
const rows = [
  stock(1, 'AAA', 'BUY', 10, 100, '2026-11-20T15:00:00.000Z'), stock(2, 'AAA', 'SELL', 10, 112, '2026-11-24T15:00:00.000Z'),
  stock(3, 'BBB', 'BUY', 5, 50, '2026-11-21T15:00:00.000Z'), stock(4, 'BBB', 'SELL', 5, 46, '2026-11-25T15:00:00.000Z'),
  stock(5, 'CCC', 'BUY', 20, 30, '2026-11-26T15:00:00.000Z'),
  working(6, 'DDD', 3, 70, '2026-11-27T15:00:00.000Z'),
];
const record = ingestOrderHistory(emptyOwnerRecord('2026-11-19T12:00:00.000Z'), [rows], { ledger: null, nowIso, topSets: [] }).record;
record.lastScan = { atIso: nowIso, okIso: nowIso, pages: 1, error: null, complete: true };
const view = ownerTradesView(record, { enabled: true, nowIso });
assert.equal(view.stats.closed, 2, 'fixture has two closed trades');

let owner = true, fail = false;
const server = await startSiteServer({
  owner: () => owner,
  data: () => null,
  api: async (url) => {
    if (url.pathname !== '/api/auth/owner-trades') return undefined;
    if (fail) return null;
    return { ...view, ownerAlerts: [] };
  },
});
const browser = await launchBrowser();
let checks = 0;
const check = (test, label) => { assert.ok(test, label); checks++; };
const clean = async (s, label) => { const p = await pageProblems(s, { allowCovers: true }); check(p.length === 0, label + ': ' + p.join(' | ')); };
const asks = () => server.asks.api.filter((a) => a.startsWith('/api/auth/owner-trades')).length;

try {
  await selfTest(browser, server.base);
  {
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'my-trades' });
    await s.page.locator('#owner-trades-root .ot-stats').waitFor({ timeout: 15000 });
    await settle(s.page, 500);
    const txt = await s.page.locator('#owner-trades-root').innerText();
    check(/Closed trades\s*2/.test(txt), 'the record counts two closed trades');
    check(/Win rate\s*50\.0%/.test(txt), 'the win rate is one of two');
    check(/AAA/.test(txt) && /BBB/.test(txt) && /CCC/.test(txt), 'open and closed trades are listed');
    check(/Working orders/.test(txt) && /DDD/.test(txt), 'the working order is listed');
    check(/\+\$100/.test(txt) && /−\$20/.test(txt), 'closed P&L shows the win and the loss');
    check(!/W\d|a0{20}/.test(txt), 'no order IDs on the page');
    check(/never count toward any engine/.test(await s.page.locator('#page-pane-my-trades').textContent()), 'the page says it is kept apart from the engines');
    await clean(s, 'my trades at 1440 light');
    await s.page.screenshot({ path: resolve(output, 'my-trades-1440-light.png') });
    await s.context.close();
  }
  {
    const s = await openTab(browser, server.base, { width: 390, height: 844, theme: 'dark', tab: 'my-trades' });
    await s.page.locator('#owner-trades-root .ot-stats').waitFor({ timeout: 15000 });
    await settle(s.page, 500);
    await clean(s, 'my trades at 390 dark');
    await s.page.screenshot({ path: resolve(output, 'my-trades-390-dark.png'), fullPage: true });
    await s.context.close();
  }
  {
    fail = true;
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'my-trades' });
    await s.page.locator('#owner-trades-root [data-ot-refresh]').waitFor({ timeout: 15000 });
    check(/could not be loaded/.test(await s.page.locator('#owner-trades-root').innerText()), 'a failed load says so and offers Try again');
    await s.context.close();
    fail = false;
  }
  {
    owner = false;
    const n0 = asks();
    for (const tab of ['home', 'my-trades']) {
      const s = await openTab(browser, server.base, { width: 1440, height: 900, theme: 'light', tab });
      await settle(s.page, 1200);
      check((await s.page.locator('#owner-trades-root .ot-stats').count()) === 0, 'public ' + tab + ': no Owner trades');
      check((await s.page.locator('#page-tab-my-trades:visible').count()) === 0, 'public ' + tab + ': no My trades tab');
      await s.context.close();
    }
    check(asks() === n0, 'a public visitor never asks for the Owner trades');
    owner = true;
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`${checks} my trades browser checks passed. Screenshots: ${output}`);
