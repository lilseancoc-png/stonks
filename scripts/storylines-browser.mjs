// Browser check for "Company storylines" on Open picks (2026-12-22): an Owner
// sees each open story with its status, severity, threads, the figures being
// argued over and the next dates; the buttons change the list; phone width in
// dark mode; a public visitor never asks for news-storylines.json. Synthetic
// data only.
// Run: node scripts/storylines-browser.mjs (after the render output is current)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';

const output = process.env.STORYLINES_BROWSER_OUT || resolve(tmpdir(), 'stonks-storylines-browser');
await mkdir(output, { recursive: true });
const now = Date.now(), at = (d) => new Date(now - d * 86400000).toISOString(), day = (d) => at(d).slice(0, 10);
const item = (d, title, dir = -1) => ({ at: at(d), title, src: 'Synthetic wire', kind: 'story', dir });
const thread = (subject, label, status, severity, items) => ({ subject, label, status, severity, dir: -1, openedAt: at(20), lastAt: items[0].at, count: items.length, days: items.length, items });
const line = (sym, status, severity, threads, extra = {}) => ({ sym, name: sym + ' Synthetic Corporation', status, severity, dir: -1, lead: threads[0].subject, label: threads[0].label, title: threads[0].items[0].title, openedAt: at(20), lastAt: threads[0].items[0].at, rule: { status, severity, dir: -1 }, threads, ...extra });
const file = () => ({
  v: 1, updatedAt: at(0),
  lines: {
    NVDA: line('NVDA', 'escalating', 3, [thread('export', 'Export rules and China', 'escalating', 3, [item(1, 'Synthetic company suspends some shipments while an analyst sees up to 20% of revenue at risk'), item(3, 'Synthetic company halts shipments after new curbs')]), thread('probe', 'Investigations', 'developing', 2, [item(5, 'Synthetic agency widens its probe')])], {
      by: 'read', read: { on: day(0), model: 'synthetic', summary: 'Shipments to one region are on hold. An analyst puts up to 20% of revenue at risk; the company says about 1%.', numbers: [{ value: '20%', what: 'revenue at risk', who: 'a synthetic analyst', quote: 'up to 20% of revenue could be at risk', at: at(1), src: 'Synthetic wire' }, { value: '1%', what: 'revenue at risk', who: 'the company', quote: 'about 1% of revenue', at: at(1), src: 'Synthetic wire' }], next: [{ date: day(-20), what: 'Hearing', quote: 'a hearing is set', src: 'Synthetic wire' }] } }),
    MSFT: line('MSFT', 'developing', 1, [thread('legal', 'Lawsuits', 'developing', 1, [item(6, 'Synthetic rival files a patent suit')])]),
    // Getting worse, while the newest story is good news (2026-12-26).
    INTC: line('INTC', 'escalating', 2, [{ ...thread('legal', 'Lawsuits', 'escalating', 2, [item(1, 'Synthetic judge sides with the company', 1), item(2, 'Synthetic states join the suit')]), why: '4 bad-news items in 5 days, 1 in the 5 before' }]),
    ADBE: line('ADBE', 'settled', 2, [thread('deal', 'Deals', 'settled', 2, [item(9, 'Synthetic deal closes')])]),
  },
  corrections: { NVDA: [{ id: 'c1', sym: 'NVDA', fact: 'The synthetic chief resigned in the autumn', now: 'The synthetic chief is back in the job', by: { title: 'Synthetic board reinstates its chief', at: at(20) }, at: at(1) }] },
  notes: { NVDA: { text: 'A synthetic wire story says shipments resume in March.', at: at(0), tone: 'neutral' } },
  measure: { pass: { n: 30, horizon: 10, t: -3, days: 126 }, status: 'collecting', n: 4, days: 12, mean: -1.2, t: -0.6, logged: 9 },
});
let owner = true;
const server = await startSiteServer({ owner: () => owner, data: (key) => (!owner ? null : key === 'picks-accuracy.json' ? { builtAtIso: at(0), open: [], closed: [] } : key === 'news-storylines.json' ? file() : null) });
const browser = await launchBrowser();
let checks = 0;
const check = (test, label) => { assert.ok(test, label); checks++; };
const root = '#storylines-root';
try {
  await selfTest(browser, server.base);
  {
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'open-picks' });
    await s.page.locator(root).getByText('NVDA').first().waitFor({ timeout: 15000 });
    await settle(s.page, 400);
    await s.page.locator(root + ' summary').first().click();
    let text = await s.page.locator(root).innerText();
    check(/Getting worse/i.test(text) && /Major/i.test(text), 'Owner: status and severity: ' + text);
    const turned = s.page.locator(root + ' details.sl-line').filter({ hasText: 'INTC' });
    check(/Newest story is good news/i.test(await turned.locator('summary').innerText()), 'Owner: a story that turned says so');
    await turned.locator('summary').click();
    check(/Why getting worse: 4 bad-news items in 5 days, 1 in the 5 before/i.test(await turned.innerText()), 'Owner: what the status rests on');
    check(/20%/.test(text) && /the company/.test(text) && /Hearing/.test(text), 'Owner: the figures with who said them, and the next date');
    check(/back in the job/.test(text), 'Owner: the overturned fact shows');
    check(/Kept out of the news paragraph/i.test(text) && /shipments resume in March/.test(text), 'Owner: what the paragraph leaves out');
    check(/4 of 30 scored/.test(text) && /Judged once, when they span 126 trading days \(12 so far\)/.test(text), 'Owner: the record so far');
    check(!/Synthetic deal closes/.test(text), 'Owner: settled stories stay out at first');
    await s.page.locator(root).screenshot({ path: resolve(output, 'storylines-1440-light.png') });
    await s.page.locator(root).getByRole('button', { name: /settled/i }).click();
    text = await s.page.locator(root).innerText();
    check(/Synthetic deal closes/.test(text), 'Owner: the button adds settled stories');
    const p = await pageProblems(s);
    check(p.length === 0, 'Owner desktop: ' + p.join(' | '));
    await s.context.close();
  }
  {
    const s = await openTab(browser, server.base, { width: 390, height: 844, theme: 'dark', tab: 'open-picks' });
    await s.page.locator(root).getByText('NVDA').first().waitFor({ timeout: 15000 });
    await settle(s.page, 400);
    const small = await s.page.locator(root + ' button').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.height < 24 || r.width < 24); }).length);
    check(small === 0, 'Owner phone: tap targets are 24 px or more');
    const p = await pageProblems(s);
    check(p.length === 0, 'Owner phone dark: ' + p.join(' | '));
    await s.page.locator(root).screenshot({ path: resolve(output, 'storylines-390-dark.png') });
    await s.context.close();
  }
  owner = false;
  {
    const before = server.asks.data.length;
    const s = await openTab(browser, server.base, { width: 1440, height: 1000, theme: 'light', tab: 'open-picks' });
    await settle(s.page, 1500);
    check((await s.page.locator(root).innerText().catch(() => '')) === '', 'Public: no storylines');
    const asked = server.asks.data.slice(before);
    check(!asked.some((k) => /news-storylines|news-story-memory/.test(k)), 'Public: never asks for the Owner files: ' + asked.join(', '));
    await s.context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(checks + ' storylines browser checks passed. Screenshots: ' + output);
