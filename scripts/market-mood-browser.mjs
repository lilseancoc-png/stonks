// Browser check for the market mood line (2026-12-24) on the Market mood page:
// at 1440 light and 390 dark the word, the two odds and the caveat show with no
// page errors, raw values or sideways scroll; the details list all five moods
// and gauges; no reading hides the card and leaves Fear & Greed alone.
// Synthetic data only; nothing here contacts a provider or the store.
// Run: node scripts/regen-static.mjs && node scripts/market-mood-browser.mjs
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { MOOD_LEVELS, MOOD_ODDS } from '../lib/market-mood.mjs';

const output = process.env.MARKET_MOOD_BROWSER_OUT || resolve(tmpdir(), 'stonks-market-mood-browser');
await mkdir(output, { recursive: true });
const DAY = '2026-12-23', NOW = '2026-12-24T15:00:00Z';
const moodAt = (level) => ({
  v: 1, day: DAY, level, score: 0.2, says: MOOD_LEVELS[level].says, odds: { ...MOOD_ODDS }, levels: MOOD_LEVELS.map(({ name, fall, rise }) => ({ name, fall, rise })),
  gauges: [{ id: 'ts', value: 0.8619, z: -0.5 }, { id: 'pc', value: 0.586, z: -0.2 }, { id: 'fg', value: 38, z: 0.6 }, { id: 'hy', value: 0.03198, z: 1.7 }, { id: 'baa', value: 1.56, z: -0.5 }],
});
const part = (score) => ({ score, rating: 'fear' });
const fearGreed = {
  asOf: '2026-12-24T14:30:00Z', score: 38, rating: 'fear', stale: false, previous: { close: 36, week: 30, month: 22, year: 51 },
  components: Object.fromEntries(['momentum', 'strength', 'breadth', 'putCall', 'volatility', 'safeHaven', 'junkBond'].map((k, i) => [k, part(20 + i * 9)])),
  history: Array.from({ length: 60 }, (_, i) => ({ date: new Date(Date.parse('2026-10-20T12:00:00Z') + i * 864e5).toISOString().slice(0, 10), score: 30 + (i % 20) })),
};
let mood = null;
const server = await startSiteServer({ data: (key) => (key === 'manifest.json' ? { unusual: null } : key === 'manifest-free.json' ? { spots: {}, narratives: [], fearGreed: { ...fearGreed, ...(mood ? { mood } : {}) } } : null) });
const browser = await launchBrowser();
let checks = 0;
const check = (ok, label) => { assert.ok(ok, label); checks++; };

try {
  await selfTest(browser, server.base);
  for (const [level, width, height, theme] of [[3, 1440, 1000, 'light'], [4, 390, 844, 'dark'], [0, 390, 844, 'light']]) {
    mood = moodAt(level);
    const s = await openTab(browser, server.base, { tab: 'fear-greed', width, height, theme, now: NOW });
    await s.page.locator('#mood-section .mood-line').waitFor({ timeout: 15000 });
    await settle(s.page, 400);
    const at = `${MOOD_LEVELS[level].name} ${width} ${theme}`, text = await s.page.locator('#mood-section').innerText();
    check(text.includes(MOOD_LEVELS[level].name) && text.includes(MOOD_LEVELS[level].says), `${at}: the word and its line`);
    check(text.includes(`${MOOD_LEVELS[level].fall} in 100`) && text.includes(`${MOOD_LEVELS[level].rise} in 100`) && (text.match(/Any day: 15 in 100/g) || []).length === 2, `${at}: both odds with the usual ones`);
    check(/not which way they go/.test(text) && /VIX alone/.test(text), `${at}: the caveat shows without opening anything`);
    check(/As of the Dec 23, 2026 close/.test(text), `${at}: dated`);
    await s.page.locator('.mood-more > summary').click();
    await settle(s.page, 200);
    check(await s.page.locator('.mood-table tbody tr').count() === 5 && await s.page.locator('.mood-table tr.is-now').count() === 1, `${at}: five moods, today's marked`);
    const more = await s.page.locator('.mood-more').innerText();
    check(await s.page.locator('.mood-gauges li').count() === 5 && /behind by 3\.2%, more fearful than usual/.test(more) && /38, more fearful than usual/.test(more) && /0\.59, about usual/.test(more), `${at}: five gauges in plain words`);
    check(/likely between 18 and 34 in 100 for a fall and 31 and 45 for a rise\./.test(more), `${at}: how sure the odds are`);
    check(await s.page.locator('#fng-root .fng-gauge').count() === 1, `${at}: Fear & Greed below it`);
    const problems = await pageProblems(s);
    check(problems.length === 0, `${at}: ${problems.join(' | ')}`);
    await s.page.screenshot({ path: resolve(output, `mood-${level}-${width}-${theme}.png`), fullPage: false });
    await s.context.close();
  }
  mood = { ...moodAt(2), day: '2026-12-10' };
  let s = await openTab(browser, server.base, { tab: 'fear-greed', now: NOW });
  await s.page.locator('#mood-section .mood-line').waitFor({ timeout: 15000 });
  check(/Old reading, Dec 10, 2026 close/.test(await s.page.locator('#mood-eyebrow').innerText()), 'an old reading says so');
  await s.context.close();
  mood = null;
  s = await openTab(browser, server.base, { tab: 'fear-greed', now: NOW });
  await s.page.locator('#fng-root .fng-gauge').waitFor({ timeout: 15000 });
  check(!(await s.page.locator('#mood-section').isVisible()), 'no reading: no card');
  check((await pageProblems(s)).length === 0, 'no reading: the page is fine');
  await s.context.close();
} finally {
  await browser.close();
  await server.close();
}
console.log(`market-mood-browser: ${checks} checks passed; screenshots in ${output}`);
