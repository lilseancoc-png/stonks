// Browser check for the My trades Owner page (2026-11-29, lib/owner-trades.mjs,
// scripts/render/owner-trades-client.mjs): the Owner sees their record, open
// and closed hand trades and the agent-placed Top Picks label; a failed load
// says so; phone width in dark mode; a public visitor never sees the page and
// never asks for it. Build 2 (2026-11-30): live marks and open P&L, the
// engines beside you, splits, notes saved and kept while marks arrive, the
// journal opened with a draft that links the trade, and your own book. Synthetic orders only, played through the real
// lib/owner-trades.mjs; nothing here contacts Webull or the production store.
// Run: node scripts/owner-trades-browser.mjs (after the shell is rendered)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { emptyOwnerRecord, ingestOrderHistory, ownerTradesView, entryContext, readOwnerNotes, applyOwnerNote } from '../lib/owner-trades.mjs';

const output = process.env.OWNER_TRADES_BROWSER_OUT || resolve(tmpdir(), 'stonks-owner-trades-browser');
await mkdir(output, { recursive: true });

const HEX = (n) => n.toString(16).padStart(32, '0').replace(/^0/, 'a');
const stock = (n, symbol, side, qty, price, iso) => ({ combo_type: 'NORMAL', orders: [{
  client_order_id: HEX(n), order_id: `W${n}`, symbol, side, status: 'FILLED', instrument_type: 'EQUITY', order_type: 'LIMIT', total_quantity: String(qty), filled_quantity: String(qty),
  filled_price: String(price), filled_time_at: iso, place_time_at: iso, limit_price: String(price), fees: [], commission: {} }] });
const working = (n, symbol, qty, price, iso) => ({ combo_type: 'NORMAL', orders: [{
  client_order_id: HEX(n), order_id: `W${n}`, symbol, side: 'BUY', status: 'SUBMITTED', instrument_type: 'EQUITY', order_type: 'LIMIT', total_quantity: String(qty), filled_quantity: '0',
  place_time_at: iso, limit_price: String(price), fees: [], commission: {} }] });
const opt = (n, symbol, side, strike, qty, price, iso) => ({ combo_type: 'NORMAL', orders: [{
  client_order_id: HEX(n), order_id: `W${n}`, symbol, side, status: 'FILLED', instrument_type: 'OPTION', option_strategy: 'SINGLE', order_type: 'LIMIT', total_quantity: String(qty), filled_quantity: String(qty),
  filled_price: String(price), filled_time_at: iso, place_time_at: iso, limit_price: String(price), position_intent: 'BUY_TO_OPEN', fees: [], commission: {},
  legs: [{ quantity: String(qty), side, symbol, option_type: 'CALL', option_expire_date: '2027-01-15', strike_price: String(strike), option_contract_multiplier: '100', option_contract_deliverable: '100' }] }] });
const nowIso = '2026-11-27T20:00:00.000Z';
const rows = [
  stock(1, 'AAA', 'BUY', 10, 100, '2026-11-20T15:00:00.000Z'), stock(2, 'AAA', 'SELL', 10, 112, '2026-11-24T15:00:00.000Z'),
  stock(3, 'BBB', 'BUY', 5, 50, '2026-11-21T15:00:00.000Z'), stock(4, 'BBB', 'SELL', 5, 46, '2026-11-25T15:00:00.000Z'),
  stock(5, 'CCC', 'BUY', 20, 30, '2026-11-26T15:00:00.000Z'),
  working(6, 'DDD', 3, 70, '2026-11-27T15:00:00.000Z'),
  opt(7, 'EEE', 'BUY', 40, 1, 2, '2026-11-26T16:00:00.000Z'),
];
// Mingstreet at entry: a Top Pick up on CCC, an engine down on it.
const context = entryContext({ open: [{ symbol: 'CCC', side: 'call', contract: {} }, { symbol: 'CCC', side: 'put', engine: 'flow', contract: { structure: 'long' } }] }, '2026-11-26T15:00:00.000Z');
const record = ingestOrderHistory(emptyOwnerRecord('2026-11-19T12:00:00.000Z'), [rows], { ledger: null, nowIso, topSets: [], context }).record;
record.lastScan = { atIso: nowIso, okIso: nowIso, pages: 1, error: null, complete: true };
const ledger = { trades: {
  e1: { engine: 'flow', symbol: 'CCC', side: 'put', structure: 'long', fillPrice: 2, closeFillPrice: 3, closedQty: 2, fees: 0, fillIso: '2026-11-25T15:00:00Z', closeFillIso: '2026-11-26T18:00:00Z' },
  t1: { engine: null, symbol: 'ZZZ', side: 'call', structure: 'long', fillPrice: 4, closeFillPrice: 3, closedQty: 1, fees: 0, fillIso: '2026-11-21T15:00:00Z', closeFillIso: '2026-11-22T15:00:00Z' },
} };
let notes = readOwnerNotes(null);
const viewOf = () => ownerTradesView(record, { enabled: true, nowIso, ledger, notes, nameOf: (k) => (k === 'flow' ? 'Flow engine' : k) });
const view = viewOf();
assert.equal(view.stats.closed, 2, 'fixture has two closed trades');
const ccc = view.open.find((t) => t.symbol === 'CCC');
const posts = [];
const bookBody = { book: { trades: 2, net_delta_usd: 1200, sp500_usd: 1300, gross_delta_usd: 1200, decay_per_day_usd: -3, decay_per_week_usd: -21, vega_per_vol_point_usd: 9, value_usd: 850, bad_day_1_in_20_usd: -40,
  against_engines_symbols: ['CCC'], by_stock: [{ symbol: 'CCC', net_delta_usd: 600, engines_net_delta_usd: -300, against_engines: true, trades: [{ what: 'CCC shares' }] }], left_out: {} }, warnings: [] };
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => ok(b)); });
let owner = true, fail = false;
const server = await startSiteServer({
  owner: () => owner,
  data: () => null,
  api: async (url, req) => {
    if (url.pathname === '/api/quotes') return { quotes: [{ symbol: 'CCC', spot: 33 }, { symbol: 'EEE', spot: 41 }] };
    if (url.pathname === '/api/contract') return url.searchParams.get('symbol') === 'EEE' && url.searchParams.get('strike') === '40' && url.searchParams.get('exp') === String(Date.UTC(2027, 0, 15) / 1000) ? { b: 2.4, a: 2.6, l: 2.5 } : null;
    if (url.pathname !== '/api/auth/owner-trades') return undefined;
    if (fail) return null;
    if (req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      posts.push(body);
      const out = applyOwnerNote(notes, body, { by: 'MiniMe', nowIso });
      if (out.error) return null;
      notes = out.doc;
      return { ...viewOf(), ownerAlerts: [] };
    }
    if (url.searchParams.get('book') === '1') return bookBody;
    return { ...viewOf(), ownerAlerts: [] };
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
    // Build 2: live marks, the engines beside you, splits, what Mingstreet held at entry.
    await s.page.waitForFunction(() => /\+\$60/.test(document.getElementById('owner-trades-root').innerText), null, { timeout: 15000 });
    const txt2 = await s.page.locator('#owner-trades-root').innerText();
    check(/\+\$60/.test(txt2), 'CCC open P&L at the live price: 20 x $33 - $600');
    check(/\+\$50/.test(txt2), 'the EEE call at its live mid: $2.50 - $2.00, x 100');
    check(/You and the engines/.test(txt2) && /All engines/.test(txt2) && /Flow engine/.test(txt2) && /Top Picks/.test(txt2), 'the engines beside you, Top Picks on its own row');
    check(/Your record split/.test(txt2) && /Held under 5 days/.test(txt2), 'your record split');
    check(/Mingstreet mixed/.test(txt2), 'CCC: a Top Pick up and an engine down at entry');
    // Notes: open, type, marks arrive, save.
    await s.page.locator(`[data-ot-pick="${ccc.id}"]`).click();
    const form = s.page.locator('#ot-detail [data-ot-form]');
    await form.waitFor({ timeout: 5000 });
    check(/Same stock, same days: Flow engine \(down\)/.test(await s.page.locator('#ot-detail').innerText()), 'the engine trade on the same stock in your dates');
    await form.locator('textarea[name="thesis"]').fill('Breakout over the range');
    await s.page.locator('[data-ot-marks]').click();
    await s.page.waitForFunction(() => !document.querySelector('[data-ot-marks][disabled]'), null, { timeout: 10000 });
    check((await form.locator('textarea[name="thesis"]').inputValue()) === 'Breakout over the range', 'typing survives a marks refresh');
    await form.locator('select[name="conviction"]').selectOption('4');
    await form.locator('input[name="stop"]').fill('$28');
    await form.locator('button[type="submit"]').click();
    await s.page.locator('#ot-detail .ot-msg', { hasText: 'Saved.' }).waitFor({ timeout: 5000 });
    const sent = posts[posts.length - 1];
    check(sent && sent.id === ccc.id && sent.note.thesis === 'Breakout over the range' && sent.note.conviction === '4' && sent.note.stop === '28' && sent.note.label === '', 'the note is sent for this trade, the scan label left alone');
    check(notes.trades[ccc.id] && notes.trades[ccc.id].thesis === 'Breakout over the range', 'the note is saved');
    check((await s.page.locator('#ot-detail textarea[name="thesis"]').inputValue()) === 'Breakout over the range', 'the saved note shows');
    // Journal: opens the writer with a draft that links back to this trade.
    await s.page.locator('[data-ot-journal]').click();
    await s.page.locator('.jr-panel [data-jr-text]').waitFor({ timeout: 5000 });
    check((await s.page.locator('.jr-panel [data-jr-text]').inputValue()) === 'Breakout over the range', 'the journal opens with the thesis');
    check((await s.page.locator('.jr-panel [data-jr-call="subject"]').inputValue()) === 'CCC', 'the call is on the stock');
    const draft = await s.page.evaluate(() => { try { return JSON.parse(Object.keys(localStorage).filter((k) => /journal/i.test(k)).map((k) => localStorage.getItem(k)).find((v) => /evidence/.test(v)) || 'null'); } catch (e) { return null; } });
    check(draft && draft.evidence && draft.evidence[0] && draft.evidence[0].url === '/?tab=my-trades&trade=' + ccc.id, 'the draft carries a page link to the trade');
    await s.page.locator('.jr-panel [data-jr-close]').click();
    // Your book, on request.
    await s.page.locator('[data-ot-book] > summary').click();
    await s.page.locator('[data-ot-book-body] .ot-stats').waitFor({ timeout: 5000 });
    const bt = await s.page.locator('[data-ot-book-body]').innerText();
    check(/against the engines/.test(bt) && /\+\$1,200/.test(bt), 'your book: your exposure, beside the engines, flagged where you lean the other way');
    check(asks() >= 3, 'the page, the book and the save each asked');
    await clean(s, 'my trades at 1440 light');
    await s.page.screenshot({ path: resolve(output, 'my-trades-1440-light.png'), fullPage: true });
    await s.context.close();
  }
  {
    const s = await openTab(browser, server.base, { width: 390, height: 844, theme: 'dark', tab: 'my-trades' });
    await s.page.locator('#owner-trades-root .ot-stats').waitFor({ timeout: 15000 });
    await settle(s.page, 500);
    await s.page.locator(`[data-ot-pick="${ccc.id}"]`).click();
    await s.page.locator('#ot-detail [data-ot-form]').waitFor({ timeout: 5000 });
    const wide = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(wide <= 1, 'no sideways page scroll at phone width with the notes open (' + wide + 'px)');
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
