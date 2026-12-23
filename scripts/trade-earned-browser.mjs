// Browser check for "What each trade really earned" (lib/trade-earned.mjs,
// scripts/render/trade-earned-client.mjs): the all-engines table, one engine's
// table and trade list, a core engine, the Top Picks panel on the Track Record
// (options beside the same exposure in shares, puts apart), the first morning
// with no file, phone width in dark mode, and a public visitor who never asks
// for the file. Synthetic data only.
// Run: node scripts/trade-earned-browser.mjs (after the render output is current)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { enginesFixture } from './engines-fixture.mjs';
import { ALL_PARTS, STOCK_PARTS, TRADE_EARNED_VERSION, summarizeEarned } from '../lib/trade-earned.mjs';
import { pickTradeId } from '../lib/pick-trade-text.mjs';

const output = process.env.TRADE_EARNED_BROWSER_OUT || resolve(tmpdir(), 'stonks-trade-earned-browser');
await mkdir(output, { recursive: true });
const nowIso = new Date().toISOString();
const fx = await enginesFixture({ env: { ENGINES_EV_GATE: '0' } });
const NAMES = ['AAPL', 'MSFT', 'NVDA', 'AMD', 'JPM', 'COST', 'LLY', 'CAT'];
const r2 = (v) => Math.round(v * 100) / 100;
// Rows in the file's own shape, spread over many entry weeks.
function rows(n, base, shape) {
  return Array.from({ length: n }, (_, i) => {
    const wob = (k) => r2(Math.sin(i * 1.7 + k * 2.3) * shape.spread), keys = base.kind === 'shares' ? [...STOCK_PARTS, 'cost'] : ALL_PARTS;
    const parts = Object.fromEntries(keys.map((k, j) => [k, k === 'cost' ? shape.avg.cost : r2((shape.avg[k] || 0) + wob(j))]));
    const pnl = r2(Object.values(parts).reduce((a, b) => a + b, 0)), entry = Date.parse('2026-09-01T15:00:00Z') + i * 2 * 86400000;
    return { ...base, id: `${base.engine || 'TP'}-${base.side}-${i}`, symbol: NAMES[i % NAMES.length], entryDate: new Date(entry).toISOString(), exitDate: new Date(entry + 6 * 86400000).toISOString(), pnl, parts, move: 1, spy: 0.4, beta: 1.2, basis: i % 3 ? 'run' : 'daily',
      ...(base.kind === 'option' ? { lev: 5, shares: r2(parts.market + parts.list + parts.sector + parts.left - 0.5), iv: [0.4, 0.38], px: 'quote' } : {}) };
  });
}
const engineRows = [
  ...rows(42, { book: 'engine', engine: 'technicals', setup: 'breakout', side: 'call', kind: 'shares' }, { spread: 1.2, avg: { market: 0.75, list: 0.61, sector: 0.11, left: 0.02, cost: -0.1 } }),
  ...rows(12, { book: 'engine', engine: 'technicals', setup: 'fib', side: 'call', kind: 'shares', trial: true }, { spread: 1, avg: { market: 0.5, list: 0.3, sector: 0.1, left: -0.2, cost: -0.1 } }),
  ...rows(33, { book: 'engine', engine: 'technicals', setup: 'breakout', side: 'put', kind: 'option' }, { spread: 9, avg: { market: -3, list: -2, sector: 0, left: 1.4, curve: 6, time: -7, vol: 1, cost: -4 } }),
  ...rows(35, { book: 'engine', engine: 'momentum', setup: 'top', side: 'call', kind: 'shares' }, { spread: 1, avg: { market: 4.4, list: 3.2, sector: 0.9, left: 2.8, cost: -0.1 } }),
];
const picks = Array.from({ length: 4 }, (_, i) => ({ symbol: NAMES[i], side: i % 2 ? 'put' : 'call', entryDate: new Date(Date.parse('2026-12-01T16:00:00Z') + i * 86400000).toISOString(), exitDate: new Date(Date.parse('2026-12-08T20:30:00Z') + i * 86400000).toISOString(), entrySpot: 100, exitSpot: 102, optionPnlPct: 12 - i * 9, status: 'hit-tp-prem', outcome: i < 2 ? 'win' : 'loss', contract: { structure: 'long', strike: 100, expiry: 1800000000, mid: 5, iv: 0.4 } }));
const pickRows = [
  ...picks.map((e, i) => ({ ...rows(1, { book: 'picks', side: e.side, kind: 'option' }, { spread: 4, avg: { market: 2, list: 1, sector: 0, left: -1, curve: 5, time: -7, vol: -1, cost: -3 } })[0], id: pickTradeId(e), symbol: e.symbol, side: e.side, entryDate: e.entryDate, exitDate: e.exitDate, record: 9.5 + i })),
  ...rows(210, { book: 'picks', side: 'call', kind: 'option' }, { spread: 6, avg: { market: 2.2, list: 1.75, sector: -0.1, left: -1.5, curve: 6.4, time: -7.7, vol: -1, cost: -6 } }),
];
const all = [...engineRows, ...pickRows].sort((a, b) => Date.parse(b.exitDate) - Date.parse(a.exitDate));
let owner = true, written = true;
const file = { version: TRADE_EARNED_VERSION, builtAtIso: nowIso, rows: all, skipped: [{ why: 'x' }], runs: [], waiting: 2, model: { engine: 1, picks: 3 }, summary: summarizeEarned(all) };
const server = await startSiteServer({
  owner: () => owner,
  data: (key) => {
    if (!owner) return null;
    if (key === 'engines.json') return fx.view;
    if (key === 'trade-earned.json') return written ? file : null;
    return null;
  },
  // The Track Record reads its own report route (a wiped trade is left out there).
  api: (url) => (url.pathname === '/api/auth/track-record-data' && url.searchParams.get('key') === 'picks-accuracy.json' && owner ? { builtAtIso: nowIso, open: [], closed: picks, stats: {} } : undefined),
});
const browser = await launchBrowser();
let checks = 0;
const check = (test, label) => { assert.ok(test, label); checks++; };
const addsUp = async (page, sel, label) => {
  const bad = await page.locator(sel + ' .slp-table').evaluateAll((tables) => {
    const out = [], num = (td) => Number((td.childNodes[0].textContent || td.textContent).replace('−', '-').replace(/[^0-9.\\-]/g, ''));
    for (const t of tables) {
      if (![...t.querySelectorAll('thead th')].some((h) => h.textContent === 'Market')) continue;
      const heads = [...t.querySelectorAll('thead th')].map((h) => h.textContent), from = heads.indexOf('Market'), to = heads.indexOf('Costs'), res = heads.indexOf('Result');
      for (const tr of t.querySelectorAll('tbody tr')) { const td = [...tr.children]; let s = 0; for (let i = from; i <= to; i++) s += num(td[i]); if (!(Math.abs(s - num(td[res])) <= 0.45)) out.push(tr.textContent + ' = ' + s); }
    }
    return out;
  });
  check(bad.length === 0, label + ': ' + bad.join(' | '));
};
async function clean(s, label) { const p = await pageProblems(s); check(p.length === 0, label + ': ' + p.join(' | ')); }

try {
  await selfTest(browser, server.base);
  for (const [name, view] of [['1440-light', { width: 1440, height: 1000, theme: 'light' }], ['390-dark', { width: 390, height: 844, theme: 'dark' }]]) {
    // Every engine and Top Picks in one place.
    {
      const s = await openTab(browser, server.base, { ...view, tab: 'engines' });
      const box = s.page.locator('#eng-all-earned');
      await box.locator('.slp-table').first().waitFor({ timeout: 15000 });
      await settle(s.page, 400);
      const text = await box.innerText();
      check(/Share trades, % of the share price/.test(text) && /Options, % of the premium/.test(text), name + ': shares and options in their own tables');
      check(/Technicals/.test(text) && /Momentum/.test(text) && /Top Picks calls/.test(text) && /Paper trials/.test(text), name + ': every engine, Top Picks and the trials: ' + text.slice(0, 400));
      check(/Too early\s+[24] of 30 trades/.test(text) && /Not proven/.test(text), name + ': a small sample reads too early');
      check(/Options behind/.test(text), name + ': 211 calls behind the same shares get a verdict');
      check(/2 trades wait for daily closes/.test(text) && /1 trade could not be split/.test(text) && /4 options were closed on a model price/.test(text), name + ': what is missing is said');
      await addsUp(s.page, '#eng-all-earned', name + ': the shown parts add up to the shown result');
      await clean(s, name + ' all engines');
      await box.screenshot({ path: resolve(output, `all-engines-${name}.png`) });
      await s.context.close();
    }
    // One engine, with its trades, then a core engine.
    for (const [id, want] of [['technicals', /Shares/], ['momentum', /Shares/]]) {
      const s = await openTab(browser, server.base, { ...view, tab: 'engines', extra: `&engine=${id}&ev=record` });
      const box = s.page.locator('#eng-earned');
      await box.locator('.slp-table').first().waitFor({ timeout: 15000 });
      check(want.test(await box.innerText()) && !/Top Picks/.test(await box.innerText()), `${name} ${id}: only its own trades`);
      await box.locator('details summary').click();
      await settle(s.page, 300);
      check(await box.locator('.vt-table tbody tr').count() > 20, `${name} ${id}: the trade list opens`);
      await addsUp(s.page, '#eng-earned', `${name} ${id}: the parts add up`);
      await clean(s, `${name} ${id}`);
      await box.screenshot({ path: resolve(output, `${id}-${name}.png`) });
      await s.context.close();
    }
    // Top Picks, on the Track Record.
    {
      const s = await openTab(browser, server.base, { ...view, tab: 'track', extra: '&acc=breakdowns' });
      const box = s.page.locator('#acc-earned');
      await box.locator('.slp-table').first().waitFor({ timeout: 15000 });
      await settle(s.page, 400);
      const text = await box.innerText();
      check(/Same exposure in shares/i.test(text) && /Calls/.test(text) && /Puts/.test(text), name + ' Top Picks: calls and puts apart, each beside the same shares');
      check(!/Technicals/.test(text), name + ' Top Picks: no engine trade');
      check(/The averages include 210 trades no longer in this report/.test(text), name + ' Top Picks: trades not in the report are counted out loud');
      check(/3 Top Picks options were closed on a model price/.test(text), name + ' Top Picks: what is left out is said');
      await box.locator('details summary').click();
      check(await box.locator('.vt-table tbody tr').count() === 4 && /on the record/.test(await box.innerText()), name + ' Top Picks: the list keeps to this report, with the record’s own number');
      await addsUp(s.page, '#acc-earned', name + ' Top Picks: the parts add up');
      if (view.width > 1000) check(await box.locator('.slp-table').evaluateAll((ts) => ts.every((t) => { const edge = t.parentElement.getBoundingClientRect().right + 1; return [...t.querySelectorAll('td:last-child > *')].every((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().right <= edge; }); })), name + ' Top Picks: the last column fits');
      await clean(s, name + ' Top Picks');
      await box.screenshot({ path: resolve(output, `top-picks-${name}.png`) });
      await s.context.close();
    }
  }
  // The first morning: no file yet.
  written = false;
  {
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'engines' });
    await s.page.locator('#eng-all-earned').getByText('Not written yet').waitFor({ timeout: 15000 });
    check(true, 'no file: the section says when it comes');
    await s.context.close();
  }
  // A public visitor never asks for it.
  owner = false; written = true; server.asks.data.length = 0;
  {
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'home' });
    await settle(s.page, 800);
    check(!server.asks.data.some((k) => /trade-earned/.test(k)), 'Public: never asks for trade-earned.json');
    await s.context.close();
  }
} finally { await browser.close(); await server.close(); }
console.log(checks + ' trade-earned browser checks passed. Screenshots: ' + output);
