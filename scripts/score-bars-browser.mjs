// Top Picks score bars in a real browser, Owner only, 1440 and 390, light and
// dark, with invented picks.   node scripts/score-bars-browser.mjs
// (no npm script on purpose: a package.json change trips verify:risk-cost)
// Page files rendered before 2026-12-28 have no card yet: then only the
// no-error checks run.  Pictures: $QA_OUTPUT or <tmp>/stonks-score-bars.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { samplePicks } from './score-bars-smoke.mjs';
import { startSiteServer, launchBrowser, openTab, settle } from './browser-harness.mjs';

const out = process.env.QA_OUTPUT || resolve(tmpdir(), 'stonks-score-bars');
await mkdir(out, { recursive: true });
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const drawn = /id="picks-score-bars"/.test(html) && /function scoreBarsFactory/.test(app);
const now = Date.now(), iso = new Date(now).toISOString();
const payload = { builtAtIso: iso, asOf: iso, minConviction: 4, rosterMeta: {}, picks: samplePicks.map((p) => ({ ...p, sector: 'Test', spot: 100, group: 'watch', classification: 'waitEntry', recommendation: { tier: p.side, label: p.side === 'put' ? 'Put' : 'Call' }, entry: { now: false, headline: 'Wait' } })) };

let owner = true, checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const server = await startSiteServer({ owner: () => owner, data: (k) => (k === 'picks.json' ? payload : null), api: (url) => (url.pathname === '/api/auth/top-picks' ? payload : undefined) });
const browser = await launchBrowser();
try {
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']]) {
    const s = await openTab(browser, server.base, { tab: 'picks', width, height: width < 600 ? 844 : 900, theme });
    await s.page.waitForSelector('.pick-tab-card', { timeout: 10000 });
    await settle(s.page, 500);
    const at = `${width} ${theme}`;
    if (drawn) {
      const box = s.page.locator('#picks-score-bars');
      ok(await box.isVisible(), `${at}: the card shows`);
      const r = await box.evaluate((el) => {
        const cards = Object.fromEntries([...document.querySelectorAll('.pick-tab-card')].map((c) => [c.dataset.pickOpen, c.querySelector('.ptc-score').firstChild.textContent.trim()]));
        return { cards, wide: el.scrollWidth - el.clientWidth, page: document.documentElement.scrollWidth - innerWidth, rows: [...el.querySelectorAll('[data-sb-open]')].map((row) => {
          const track = row.querySelector('.sb-track').getBoundingClientRect(), inside = [...row.querySelectorAll('.sb-side i')].map((i) => i.getBoundingClientRect());
          return { symbol: row.dataset.sbOpen, total: row.querySelector('.sb-total').textContent, h: row.getBoundingClientRect().height, fits: inside.every((b) => b.left >= track.left - 1 && b.right <= track.right + 1), letters: [...row.querySelectorAll('.sb-side i')].every((i) => i.scrollWidth <= Math.ceil(i.getBoundingClientRect().width)), said: row.getAttribute('aria-label') };
        }) };
      });
      ok(r.rows.length === samplePicks.length && r.wide <= 1 && r.page <= 1, `${at}: one row a pick, nothing sticks out`);
      for (const row of r.rows) {
        assert.equal(row.total, r.cards[row.symbol], `${at}: ${row.symbol} shows the same score as its card`);
        ok(row.fits && row.letters && row.h >= (width < 600 ? 44 : 32) && /Fundamentals/.test(row.said), `${at}: ${row.symbol} fits and reads aloud`);
      }
      await box.locator('.sb-numbers summary').click();
      ok(await box.locator('.sb-numbers table').isVisible() && await box.locator('.sb-numbers tbody tr').count() === samplePicks.length, `${at}: the numbers open as a table`);
      await box.screenshot({ path: resolve(out, `bars-${width}-${theme}.png`) });
      await s.page.locator('#picks-section').getByRole('button', { name: 'Risk map', exact: true }).click();
      ok(await box.isHidden(), `${at}: the Risk map stands alone`);
      await s.page.locator('#picks-section').getByRole('button', { name: 'Cards', exact: true }).click();
      await box.locator('[data-sb-open="AAA"]').click();
      ok(await s.page.locator('#picks-detail').isVisible() && /AAA/.test(await s.page.locator('#picks-detail-card').textContent()), `${at}: a bar opens its pick`);
      await s.page.locator('#picks-back').click();
    }
    await s.page.screenshot({ path: resolve(out, `page-${width}-${theme}.png`) });
    assert.deepEqual([...s.errors, ...s.consoleErrors], [], `${at}: no errors`); checks++;
    await s.context.close();
  }
  owner = false;
  const v = await openTab(browser, server.base, { tab: 'picks' });
  await settle(v.page, 700);
  ok(await v.page.evaluate(() => { const b = document.getElementById('picks-score-bars'); return !document.querySelector('.sb-row') && (!b || !b.getClientRects().length); }), 'a visitor never sees the bars');
  await v.context.close();
} finally {
  await browser.close();
  await server.close();
}
console.log(`score-bars-browser: ${checks} checks passed${drawn ? '' : ' (the page files are not rendered yet: no-error checks only)'}. Pictures in ${out}`);
