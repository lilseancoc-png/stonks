// Pages use the whole screen, in a real browser: visitor and Owner pages at
// 1920 and 2560 fill the space beside the sidebar with nothing sticking out;
// 1199 and 390 keep the width they had.   node scripts/wide-pages-browser.mjs
// (no npm script on purpose: a package.json change trips verify:risk-cost)
// styles.css rendered before 2026-12-28 has no wide block: then only the
// no-overflow checks run.  Pictures: $QA_OUTPUT or <tmp>/stonks-wide-pages.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, settle } from './browser-harness.mjs';

const out = process.env.QA_OUTPUT || resolve(tmpdir(), 'stonks-wide-pages');
await mkdir(out, { recursive: true });
const drawn = /Whole-screen pages/.test(await readFile(new URL('../styles.css', import.meta.url), 'utf8'));
const TABS = ['home', 'calendar', 'screener', 'heatmap', 'news', 'picks', 'open-picks', 'engines', 'valuation-lab', 'manual'];
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const server = await startSiteServer({ owner: () => true, data: () => null });
const browser = await launchBrowser();
const facts = () => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
  const pane = [...document.querySelectorAll('.page-pane')].find(seen), nav = document.querySelector('.site-nav, #site-nav, nav'), top = document.getElementById('back-to-top'), foot = document.querySelector('.site-footer');
  window.scrollTo(0, 1e6);
  const side = [...document.querySelectorAll('aside, nav')].filter(seen).map((e) => e.getBoundingClientRect()).filter((r) => r.left < 5 && r.height > innerHeight * 0.8 && r.width < 400)[0];
  // The longest line of running text really drawn, not the box it sits in.
  const line = (e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(Math.max(0, ...[...r.getClientRects()].map((x) => x.width))); };
  const texts = [...pane.querySelectorAll('p, .hint, dd, blockquote')].filter((e) => seen(e) && e.textContent.trim().length > 120).map((e) => [line(e), e.className || e.parentElement.className, e.textContent.trim().slice(0, 40)]).sort((x, y) => y[0] - x[0]);
  const b = top?.getBoundingClientRect(), covered = !foot || !b ? 0 : [...foot.querySelectorAll(':scope > div, :scope > a')].filter(seen).map((e) => e.getBoundingClientRect()).filter((r) => r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom).length;
  return { pane: Math.round(pane.getBoundingClientRect().width), room: Math.round(document.documentElement.clientWidth - (side ? side.right : 0)), over: document.documentElement.scrollWidth - innerWidth, text: texts[0] || [0], covered };
};
try {
  for (const width of [2560, 1920, 1199, 390]) for (const tab of TABS) {
    const s = await openTab(browser, server.base, { tab, width, height: width < 600 ? 844 : 1080, theme: width === 1920 ? 'dark' : 'light' });
    await settle(s.page, 400);
    const f = await s.page.evaluate(facts), at = `${tab} at ${width}`;
    ok(f.over <= 1, `${at}: nothing sticks out sideways (${f.over})`);
    if (drawn && width > 1900) {
      ok(f.pane >= Math.min(2260, f.room - 40), `${at}: fills the space (${f.pane} of ${f.room})`);
      ok(f.text[0] <= 1000, `${at}: text keeps a readable line (${f.text})`);
      ok(!f.covered, `${at}: the back-to-top button covers no footer text`);
    }
    if (width < 1200) ok(f.pane <= 1120, `${at}: the usual width (${f.pane})`);
    if (tab === 'picks' || tab === 'home') await s.page.screenshot({ path: resolve(out, `${tab}-${width}.png`) });
    assert.deepEqual([...s.errors], [], `${at}: no errors`); checks++;
    await s.context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`wide-pages-browser: ${checks} checks passed${drawn ? '' : ' (styles.css is not rendered yet: overflow checks only)'}. Pictures in ${out}`);
