// Browser check for the Valuation umbrella card (2026-11-30) on the Owner
// Valuation lab page: at 1440 light and 390 dark the card shows the
// Mingstreet, clean, lifted and stress values, where we sit, the "why it is
// priced this way" read with its ladder, the six factors with their odds,
// the bridge and what would change it, with no raw values, page errors or
// sideways scroll; changing an odds box reprices the value, is kept on the
// device across a reload and Reset odds undoes it; the sticky bar and the
// all-stocks table carry the Mingstreet value; a file without the umbrella
// degrades to one hint. Synthetic data only (the umbrella smoke fixture).
// Run: node scripts/valuation-umbrella-browser.mjs (after the render output is current)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { umbrellaPayload } from './valuation-umbrella-smoke.mjs';
import { trendsPayload } from './valuation-trends-smoke.mjs';
import { VALUATION_LAB_KEY } from '../lib/valuation-lab.mjs';

const output = process.env.VALUATION_UMBRELLA_BROWSER_OUT || resolve(tmpdir(), 'stonks-valuation-umbrella-browser');
await mkdir(output, { recursive: true });
const full = umbrellaPayload();
const bare = JSON.parse(JSON.stringify(full));
for (const r of Object.values(bare.rows)) delete r.umbrella;
delete bare.umbrella;
let file = full;
const server = await startSiteServer({ owner: () => true, data: (key) => (key === VALUATION_LAB_KEY ? file : null) });
const browser = await launchBrowser();
let checks = 0;
const check = (test, label) => { assert.ok(test, label); checks++; };
const JUNK = /undefined|NaN|\[object Object\]|Infinity/;
const money = (t) => parseFloat(String(t).replace(/[^0-9.\-]/g, ''));
const ours = async (page) => money((await page.locator('#vu-card .vu-kpis .mm-kpi').first().locator('b').innerText()).split('\n')[0]);

try {
  await selfTest(browser, server.base);
  for (const vp of [{ width: 1440, height: 1000, theme: 'light', name: 'owner-1440-light' }, { width: 390, height: 844, theme: 'dark', name: 'owner-390-dark' }]) {
    const s = await openTab(browser, server.base, { tab: 'valuation-lab', extra: '&symbol=NVDA', ...vp });
    await s.page.locator('#vu-card').waitFor({ timeout: 15000 });
    await settle(s.page, 400);
    const text = await s.page.locator('#vu-card').innerText();
    check(/The umbrella: rates, credit, policy, legal, demand and trends/.test(text), vp.name + ': umbrella card');
    check(/Mingstreet value/.test(text) && /Clean/.test(text) && /Lifted/.test(text) && /Stress/.test(text) && /Price implies/.test(text), vp.name + ': the four values and the implied odds');
    check(/We sit (between|below both|above both)/.test(text), vp.name + ': where we sit');
    check(/Why it is priced this way, and where we sit against the analysts/.test(text) && /Analysts' mean target/.test(text), vp.name + ': why-priced read with the analysts');
    check((await s.page.locator('#vu-card svg.vu-ladder circle').count()) >= 6 && (await s.page.locator('#vu-card .vu-ladder-list li').count()) >= 6, vp.name + ': ladder marks the price, our values and the targets (chart, and a list on a phone)');
    check(vp.width < 640 ? await s.page.locator('#vu-card .vu-ladder-list').isVisible() : await s.page.locator('#vu-card svg.vu-ladder').isVisible(), vp.name + ': the ladder form that fits the screen');
    check((await s.page.locator('#vu-card .vu-table tbody tr').count()) === 7, vp.name + ': seven factors (trends not counted in this file)');
    check((await s.page.locator('#vu-card [data-vu-odds]').count()) === 11, vp.name + ': odds boxes (geo has no lifted box)');
    check((await s.page.locator('#vu-card .vu-bridge .vl-tr').count()) === 8, vp.name + ': bridge from clean through six factors to ours');
    check((await s.page.locator('#vu-card .vu-rungs tbody tr').count()) === 2 && /If export rules tighten: how big, by who says so/.test(text) && /Our worse case/.test(text), vp.name + ': the export-rule ladder, the rung in use marked');
    check(/What would change it/.test(text) && (await s.page.locator('#vu-card .vu-moves li').count()) >= 4, vp.name + ': what would change it');
    check(/Three-month check: collecting/.test(text), vp.name + ': three-month check status');
    check(!JUNK.test(text), vp.name + ': no raw values');
    check((await s.page.locator('#vu-card [data-vu-reset]:visible').count()) === 0, vp.name + ': no Reset odds before a change');
    if (vp.width < 1100) check(/Mingstreet/.test(await s.page.locator('#vl-sticky').innerText()), vp.name + ': sticky bar carries the Mingstreet value');
    let problems = await pageProblems(s);
    check(problems.length === 0, vp.name + ': ' + problems.join(' | '));
    await s.page.locator('#vu-card').screenshot({ path: resolve(output, `${vp.name}-umbrella.png`) });
    // Open one factor's evidence.
    await s.page.locator('#vu-card .vu-fd > summary').nth(2).click();
    await settle(s.page, 150);
    check(/Federal Register: 1 rule/.test(await s.page.locator('#vu-card .vu-fd').nth(2).innerText()), vp.name + ': policy evidence opens');
    // Raise the demand-break odds: the value drops and the change is kept.
    const before = await ours(s.page);
    const box = s.page.locator('[data-vu-odds="demand"][data-vu-state="worse"]');
    await box.fill('70');
    await box.press('Enter');
    await box.evaluate((el) => el.dispatchEvent(new Event('change', { bubbles: true })));
    await settle(s.page, 250);
    const after = await ours(s.page);
    check(after < before, vp.name + `: higher demand-break odds lower the Mingstreet value (${before} -> ${after})`);
    const saved = await s.page.evaluate(() => JSON.parse(localStorage.getItem('stonks-valuation-umbrella-v1') || '{}'));
    check(saved.NVDA && JSON.stringify(Object.keys(saved.NVDA)) === '["demand"]' && saved.NVDA.demand.worse === 70, vp.name + ': only the changed factor is kept on the device');
    check((await s.page.locator('#vu-card [data-vu-reset]:visible').count()) === 1 && /changed by you/.test(await s.page.locator('#vu-card').innerText()), vp.name + ': the change is marked and Reset odds shows');
    await s.page.reload();
    await s.page.locator('#vu-card').waitFor({ timeout: 15000 });
    await settle(s.page, 300);
    check(Math.abs((await ours(s.page)) - after) < 0.02, vp.name + ': the odds stay on this device after a reload');
    await s.page.locator('#vu-card [data-vu-reset]').click();
    await settle(s.page, 250);
    check(Math.abs((await ours(s.page)) - before) < 0.02, vp.name + ': Reset odds returns to the build\'s odds');
    // Moving a lab input moves the umbrella with it.
    if (!(await s.page.locator('details.vl-inbox').evaluate((el) => el.open))) { await s.page.locator('details.vl-inbox > summary').click(); await settle(s.page, 150); }
    await s.page.locator('[data-vl-input="rateShiftBp"]').fill('150');
    await settle(s.page, 250);
    check((await ours(s.page)) < before, vp.name + ': a rate shock in the lab inputs flows into the umbrella');
    await s.page.locator('[data-vl-reset]').click();
    await settle(s.page, 200);
    // The all-stocks table has the Mingstreet column.
    await s.page.locator('.vl-screen summary').click();
    const head = await s.page.locator('.vl-screen thead').innerText();
    check(/mingstreet/i.test(head) && /lifted/i.test(head), vp.name + ': all-stocks table has Mingstreet and lifted');
    problems = await pageProblems(s);
    check(problems.length === 0, vp.name + ' after edits: ' + problems.join(' | '));
    await s.page.screenshot({ path: resolve(output, `${vp.name}.png`), fullPage: true });
    await s.context.close();
  }
  // Trends (2026-12-01): the card sits above the umbrella, and the umbrella
  // gets its seventh row.
  file = trendsPayload();
  for (const vp of [{ width: 1440, height: 1000, theme: 'light', name: 'trends-1440-light' }, { width: 390, height: 844, theme: 'dark', name: 'trends-390-dark' }]) {
    const s = await openTab(browser, server.base, { tab: 'valuation-lab', extra: '&symbol=MEGA', ...vp });
    await s.page.locator('#vlt-card').waitFor({ timeout: 15000 });
    await settle(s.page, 300);
    const t = await s.page.locator('#vlt-card').innerText();
    check(/Rates are rising: made-up/.test(t) && /Credit spreads are widening: made-up/.test(t) && /capex|capital spending/i.test(t), vp.name + ': market trend reads');
    check(/%/.test(t) && !JUNK.test(t), vp.name + ': stock trend items with their effect, no raw values');
    check(await s.page.evaluate(() => { const a = document.getElementById('vlt-card'), b = document.getElementById('vu-card'); return !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)); }), vp.name + ': trends card above the umbrella');
    check((await s.page.locator('#vu-card .vu-table tbody tr').count()) === 7 && /Trends in money and prices/.test(await s.page.locator('#vu-card').innerText()), vp.name + ': umbrella has the trends row');
    const problems = await pageProblems(s);
    check(problems.length === 0, vp.name + ': ' + problems.join(' | '));
    await s.page.locator('#vlt-card').screenshot({ path: resolve(output, `${vp.name}-card.png`) });
    await s.context.close();
  }
  // A file without the umbrella: one hint, the lab still works.
  file = bare;
  {
    const s = await openTab(browser, server.base, { tab: 'valuation-lab', extra: '&symbol=NVDA' });
    await s.page.locator('#vl-out .vl-kpis').first().waitFor({ timeout: 15000 });
    await settle(s.page, 300);
    const t = await s.page.locator('#vl-out').innerText();
    check(/Not in this build yet/.test(t) && /Modeled value/.test(t), 'no umbrella in the file: one hint, the lab still shows');
    check(s.errors.length === 0, 'no umbrella: no page errors');
    await s.context.close();
  }
  console.log(`valuation-umbrella browser: ${checks} checks passed; screenshots in ${output}`);
} finally {
  await browser.close();
  await server.close?.();
}
