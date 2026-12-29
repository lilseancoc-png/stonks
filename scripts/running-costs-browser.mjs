// Browser check for the Running costs Owner page (2026-11-30,
// scripts/render/running-costs-client.mjs, docs/running-costs.md): the Owner
// sees today and the month against the budget, a warning when over it, the
// 30-day chart, where the money went, the services with who pays, and the
// Anthropic bill section (not connected, then connected); editing saves
// through the Owner Settings endpoint; phone width in dark mode; a public
// visitor never sees the page and never asks for the ledger. Synthetic
// numbers only; nothing here contacts Anthropic or the production store.
// Run: node scripts/running-costs-browser.mjs (after the shell is rendered)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { applyOwnerSettingsRequest, ownerSettingsView, readOwnerSettingsDoc } from '../lib/owner-settings.mjs';
import { runningCostsConfigFromEnv } from '../lib/running-costs.mjs';
import { closureTables } from '../lib/us-equity-calendar.mjs';

const output = process.env.RUNNING_COSTS_BROWSER_OUT || resolve(tmpdir(), 'stonks-running-costs-browser');
await mkdir(output, { recursive: true });

// Thirty Eastern days ending today: $1.50 a trading day, $0.20 on closed days,
// and the last trading day before today at $6.80, over the $6 budget.
const etToday = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// Use the same NYSE closures as the page, including observed holidays.
const { holidays } = closureTables();
const marketClosed = (d) => [0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()) || Object.hasOwn(holidays, d);
let lastTrading = addDays(etToday, -1);
while (marketClosed(lastTrading)) lastTrading = addDays(lastTrading, -1);
const etDays = [];
for (let i = 29; i >= 0; i--) {
  const d = addDays(etToday, -i);
  const usd = d === lastTrading ? 6.8 : (marketClosed(d) ? 0.2 : 1.5);
  etDays.push({ d, calls: Math.round(usd * 60), usd, providers: { claude: usd * 0.9, gemini: usd * 0.1 },
    models: { 'claude-sonnet-5-5': usd * 0.6, 'claude-haiku-5-5': usd * 0.3, 'gemini-3.6-flash': usd * 0.1 },
    types: { 'pick-thesis': { calls: 6, usd: usd * 0.5 }, 'ticker-judgment': { calls: 50, usd: usd * 0.3 }, 'brief-hourly': { calls: 4, usd: usd * 0.2 } } });
}
const days = etDays.map((r) => ({ d: r.d, calls: r.calls, usd: r.usd, models: r.models, types: r.types }));
const baseHist = { v: 2, target: 6, updatedAt: new Date().toISOString(), days, etDays, config: runningCostsConfigFromEnv({}), bill: null };
const billHist = { ...baseHist, bill: { ok: true, fetchedAt: new Date().toISOString(), refreshedAt: new Date().toISOString(), monthUsd: 21.37, keyNames: { k1: 'Mingstreet' },
  days: etDays.slice(-5).map((r) => ({ d: r.d, usd: r.usd * 0.95, models: {}, keys: { k1: r.usd * 0.95 } })) } };

let owner = true, hist = baseHist, doc = readOwnerSettingsDoc(null), posts = [];
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => ok(b)); });
const server = await startSiteServer({
  owner: () => owner,
  data: (key) => (key === 'ai-cost-history.json' ? hist : null),
  api: async (url, req) => {
    if (url.pathname !== '/api/auth/owner-settings') return undefined;
    if (req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      posts.push(body);
      const out = applyOwnerSettingsRequest(doc, body, { by: 'Synthetic owner' });
      if (out.error) return { error: out.error };
      doc = out.doc;
    }
    return ownerSettingsView(doc);
  },
});
const browser = await launchBrowser();
let checks = 0;
const check = (test, label) => { assert.ok(test, label); checks++; };
const clean = async (s, label) => { const p = await pageProblems(s, { allowCovers: true }); check(p.length === 0, label + ': ' + p.join(' | ')); };
const ledgerAsks = () => server.asks.data.filter((k) => k === 'ai-cost-history.json').length;

try {
  await selfTest(browser, server.base);
  {
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'running-costs' });
    await s.page.locator('#running-costs-root .rc-tiles').first().waitFor({ timeout: 15000 });
    await settle(s.page, 500);
    const txt = await s.page.locator('#running-costs-root').innerText();
    check(/Today \((trading day|market closed)\)/.test(txt) && /of \$6\.00 a trading day/.test(txt), 'today shows against the $6 budget');
    check(/cost \$6\.80, over the \$6\.00 budget/.test(txt), 'the last trading day over the budget gives a warning');
    check(/Warnings only\. No AI call is stopped/.test(txt), 'the warning says nothing is stopped');
    check(/This month so far/.test(txt) && /trading days ×/.test(txt), 'the month budget is trading days times the daily budget');
    check(/Claude credit used/.test(txt) && /of \$100 this month/.test(txt), 'the Claude credit tile');
    check((await s.page.locator('#running-costs-root svg.rc-chart rect.rc-bar').count()) === 30, 'thirty bars in the chart');
    check((await s.page.locator('#running-costs-root svg.rc-chart[data-ch]').count()) === 1, 'the chart has hover readouts');
    check(/Top Picks grader/.test(txt) && /Briefs/.test(txt) && /claude-sonnet-5-5/.test(txt), 'split by job and model with plain names');
    check(/Claude API/.test(txt) && /Vercel/.test(txt) && /Cloudflare R2/.test(txt) && /MiniMe/.test(txt) && /Free plan, nobody pays/.test(txt), 'services and who pays');
    check(/Each Owner’s share/.test(txt), 'each Owner’s share');
    check(/Not connected/.test(txt) && /ANTHROPIC_ADMIN_KEY/.test(txt), 'the Anthropic bill explains how to connect it');
    check(!/sk-ant/.test(txt), 'no key text on the page');
    await clean(s, 'running costs at 1440 light');
    await s.page.screenshot({ path: resolve(output, 'running-costs-1440-light.png'), fullPage: true });

    // Edit: change the budget and who pays for the domain, then save.
    await s.page.locator('[data-rc-edit]').click();
    await s.page.locator('input[data-rc-key="COST_BUDGET_DAY_USD"]').fill('5');
    await s.page.locator('select[data-rc-key="COST_PAYER_DOMAIN"]').selectOption('lilsean');
    await s.page.locator('input[data-rc-key="COST_DOMAIN_USD"]').fill('24');
    await s.page.locator('[data-rc-save]').click();
    await s.page.locator('#running-costs-root [role="status"]').waitFor({ timeout: 10000 });
    const after = await s.page.locator('#running-costs-root').innerText();
    check(posts.length === 1 && posts[0].act === 'set' && posts[0].values.COST_BUDGET_DAY_USD === 5 && posts[0].values.COST_PAYER_DOMAIN === 'lilsean' && posts[0].values.COST_DOMAIN_USD === 24 && Object.keys(posts[0].values).length === 3, 'save sends only the changed values to Owner Settings');
    check(/Saved\. 3 changes/.test(after), 'save is confirmed');
    check(/of \$5\.00 a trading day/.test(after) && /Within budget|over the/.test(after), 'the new budget shows at once');
    check(/LilSean/.test(after) && /\$24\.00 a year/.test(after), 'the domain shows its payer and yearly price');
    check(/AI budget per trading day \$6\.00 → \$5\.00/.test(after) && /Synthetic owner/.test(after), 'the change log names the change and who made it');
    await clean(s, 'running costs after a save');
    await s.context.close();
  }
  {
    hist = billHist;
    const s = await openTab(browser, server.base, { width: 390, height: 844, theme: 'dark', tab: 'running-costs' });
    await s.page.locator('#running-costs-root .rc-tiles').first().waitFor({ timeout: 15000 });
    await settle(s.page, 500);
    const txt = await s.page.locator('#running-costs-root').innerText();
    check(/Billed by Anthropic this month/.test(txt) && /\$21\.37/.test(txt) && /Mingstreet/.test(txt), 'a connected bill shows the billed total and the key name');
    await clean(s, 'running costs at 390 dark');
    await s.page.screenshot({ path: resolve(output, 'running-costs-390-dark.png'), fullPage: true });
    await s.context.close();
  }
  {
    hist = null;
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'running-costs' });
    await s.page.locator('#running-costs-root [data-rc-refresh]').waitFor({ timeout: 15000 });
    check(/not written yet|could not be loaded/.test(await s.page.locator('#running-costs-root').innerText()), 'a missing ledger says so and offers Try again');
    await s.context.close();
    hist = baseHist;
  }
  {
    owner = false;
    const n0 = ledgerAsks();
    for (const tab of ['home', 'running-costs']) {
      const s = await openTab(browser, server.base, { width: 1440, height: 900, theme: 'light', tab });
      await settle(s.page, 1200);
      check((await s.page.locator('#running-costs-root .rc-tiles').count()) === 0, 'public ' + tab + ': no costs');
      check((await s.page.locator('#page-tab-running-costs:visible').count()) === 0, 'public ' + tab + ': no Running costs tab');
      await s.context.close();
    }
    check(ledgerAsks() === n0, 'a public visitor never asks for the cost ledger');
    owner = true;
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`${checks} running costs browser checks passed. Screenshots: ${output}`);
