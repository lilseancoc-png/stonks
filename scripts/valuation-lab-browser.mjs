// Browser check for the Owner Valuation lab page (2026-11-17): the page
// renders the synthetic valuation file at 1440 light and 390 dark with no page
// errors, raw values or sideways scroll; moving an input or a weight updates
// the value; a scenario button and Reset work; picking another stock works;
// a missing file degrades to one hint; a public visitor never sees the page
// and never asks for the file. Round 2: eight methods, the environments
// (a policy scenario marks its inputs), the range of outcomes and the story
// section with the usual-surprise button. Synthetic data only (the smoke fixture).
// Run: node scripts/valuation-lab-browser.mjs (after the render output is current)
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { startSiteServer, launchBrowser, openTab, pageProblems, selfTest, settle } from './browser-harness.mjs';
import { valuationPayload } from './valuation-lab-smoke.mjs';
import { VALUATION_LAB_KEY, valuationLabFactory } from '../lib/valuation-lab.mjs';
import { buildPriceExplain, explainHoles } from '../lib/price-explain.mjs';
import { OPTION_ODDS_NOTE } from '../lib/option-odds.mjs';

const output = process.env.VALUATION_LAB_BROWSER_OUT || resolve(tmpdir(), 'stonks-valuation-lab-browser');
await mkdir(output, { recursive: true });
// One big-news item on MEGA (labeling audit, 2026-11-29): the card, its
// priced-in line and the button that reprices the model.
const NEWS_ITEM = { sym: 'MEGA', type: 'regulatory', label: 'Regulator or government', surprise: -2, impact: 'high', review: true, why: ['Major negative surprise'], title: 'Export ban on the main product', detail: 'Sales of the main product to one region stop; about $5B of revenue a year.', horizon: 'quarters', at: '2026-11-16T21:00:00Z', amountUsdM: 5000, hits: 'revenue', src: { publisher: 'Reuters', link: 'https://example.com/a' }, priced: { state: 'partly', afterSpyPct: -4, needPct: 7.5 } };
const payload = valuationPayload({ newsReview: { MEGA: [NEWS_ITEM] }, newsPreset: () => ({ add: { g1: -5 }, note: 'First-year revenue growth -5 points.' }) });
// Why it trades here (2026-12-01): a synthetic breakdown on MEGA from a
// made-up price path, so the card, its four lenses and the holes table draw.
{
  let seed = 3; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const days = []; for (let t = Date.parse('2025-09-01'); days.length < 300; t += 86400000) { const d = new Date(t); if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10)); }
  const mkt = days.map(() => (rnd() - 0.5) * 0.02);
  const walk = (b, start) => { let c = start; return days.map((t, i) => { c *= 1 + b * mkt[i] + (rnd() - 0.5) * 0.01; return { t, c: Math.round(c * 100) / 100 }; }); };
  const spy = { _bars: walk(1, 500) };
  const row = payload.rows.MEGA;
  const data = { _bars: walk(1.2, row.spot), fundamentals: {}, technicals: { rsi: 61, sma: { sma20: row.spot * 0.97, sma50: row.spot * 1.02, sma200: row.spot * 0.9 }, sr: { s20: row.spot * 0.94, r20: row.spot * 1.04 } },
    news: { paragraph: 'Shares rose after a large customer order; investors weighed heavier spending.', sentiment: 'bullish', builtAt: '2026-11-16T14:00:00Z', headlines: [{ publisher: 'Yahoo' }] } };
  row.explain = buildPriceExplain({ row, lab: valuationLabFactory(), data, spy, nowMs: Date.parse('2026-11-17T12:00:00Z') });
  payload.explainHoles = explainHoles(payload.rows);
  // What the market has priced (2026-12-22): the gap lines and the odds table.
  const S = row.spot;
  row.gap = { v: 1, kind: 'eps', needs: -14, analysts: 72, gapPts: 86, verdict: 'much-less', gpuRent: { url: 'https://example.com/rent', line: 'GPU demand, from Polymarket: an H200 is priced to rent for $5.25 an hour in Jan 2027 and $4.50 in Jun 2027 (down 14%).' }, lines: ["Today's price needs earnings to shrink about 14% a year for three years; analysts expect +72% next fiscal year. The market is pricing in much less than analysts expect.", 'GPU demand, from Polymarket: an H200 is priced to rent for $5.25 an hour in Jan 2027 and $4.50 in Jun 2027 (down 14%).'] };
  row.odds = { v: 1, spot: S, expiries: ['2026-12-18', '2027-02-19', '2027-06-18', '2027-12-17'].map((date, i) => ({ date, days: 31 + 90 * i, ivPct: 55, strikes: 30, movePct: 12 + 6 * i, lo: S * (0.85 - 0.1 * i), mid: S * 0.98, hi: S * (1.15 + 0.12 * i) })),
    levels: [{ id: 'bear', label: "This lab's bear case", price: S * 0.7, side: 'below', awayPct: -30, odds: [{ past: 0.004, touch: 0.01 }, { past: 0.08, touch: 0.16 }, { past: 0.17, touch: 0.34 }, null] }, { id: 'target-mean', label: 'Average analyst target', price: S * 1.4, side: 'above', awayPct: 40, odds: [null, { past: 0.03, touch: 0.06 }, { past: 0.1, touch: 0.2 }, { past: 0.18, touch: 0.36 }] }] };
  payload.oddsNote = OPTION_ODDS_NOTE;
}
let owner = true, haveFile = true;
const server = await startSiteServer({ owner: () => owner, data: (key) => (key === VALUATION_LAB_KEY ? (haveFile ? payload : null) : null) });
const browser = await launchBrowser();
let checks = 0;
const check = (test, label) => { assert.ok(test, label); checks++; };
const JUNK = /undefined|NaN|\[object Object\]|Infinity/;
const modeled = async (page) => (await page.locator('#vl-out .mm-kpi').nth(1).locator('b').innerText()).split('\n')[0];

try {
  await selfTest(browser, server.base);
  for (const vp of [{ width: 1440, height: 1000, theme: 'light', name: 'owner-1440-light' }, { width: 390, height: 844, theme: 'dark', name: 'owner-390-dark' }]) {
    const s = await openTab(browser, server.base, { tab: 'valuation-lab', extra: '&symbol=MEGA', ...vp });
    await s.page.locator('#vl-out .vl-kpis').waitFor({ timeout: 15000 });
    await settle(s.page, 500);
    const text = await s.page.locator('#page-pane-valuation-lab').innerText();
    check(/What is it worth/.test(text) && /Market price/.test(text) && /Modeled value/.test(text), vp.name + ': page intro and the headline numbers');
    check(/What today.s price assumes/.test(text) && /What the market may be seeing/.test(text) && /What the model may be missing/.test(text), vp.name + ': the gap read');
    check(!JUNK.test(text), vp.name + ': no raw values');
    check((await s.page.locator('[data-page-tab="valuation-lab"]').count()) === 1, vp.name + ': sidebar entry');
    check((await s.page.locator('#vl-out .vl-table tbody tr').count()) === 8, vp.name + ': one row per method');
    check((await s.page.locator('#vl-out svg.vl-field circle').count()) === 8, vp.name + ': football field has a dot per method');
    check((await s.page.locator('#vl-out svg.vl-field rect.vl-opt').count()) === 1, vp.name + ': options range on the football field');
    check(/The story: then vs now/.test(text) && /Five views of the same company/.test(text) && /Then vs now/.test(text) && /The analysts. record/.test(text), vp.name + ': story section');
    check(/What the analysts may be missing/.test(text) && /What our model may be missing/.test(text), vp.name + ': the two missing lists');
    check(/Range of outcomes/.test(text) && /Worth more than the price/.test(text) && (await s.page.locator('#vl-out svg.vl-hist rect').count()) > 5, vp.name + ': range of outcomes');
    check((await s.page.locator('#vl-out .vl-grid-t tbody tr').count()) === 5, vp.name + ': rate x growth grid');
    check((await s.page.locator('#vl-inputs [data-vl-input]').count()) >= 24, vp.name + ': every input has a slider');
    const inboxOpen = await s.page.locator('details.vl-inbox').evaluate((el) => el.open);
    check(vp.width > 1100 ? inboxOpen : !inboxOpen, vp.name + (vp.width > 1100 ? ': inputs open beside the results' : ': inputs folded above the results on a phone'));
    check(/at defaults/.test(await s.page.locator('#vl-inbox-n').innerText()), vp.name + ': inputs say they are at defaults');
    check(/Mega Platforms/.test(await s.page.locator('[data-vl-sym]').inputValue().then(() => s.page.locator('[data-vl-sym] option:checked').innerText())), vp.name + ': ?symbol= picks the stock');
    // Why it trades here: summary, the return split, four lenses, the holes.
    const exText = await s.page.locator('#vl-out .vlx').innerText();
    check(/Why it trades here/.test(exText) && /Fundamental/.test(exText) && /Mechanical, flows and positioning/.test(exText) && /Technical/.test(exText) && /Narrative, news and sentiment/.test(exText), vp.name + ': why-it-trades-here card with four lenses');
    check(/Its own/.test(exText) && (await s.page.locator('#vl-out .vlx-t tbody tr').count()) >= 3, vp.name + ': the return split table');
    check(/Shares rose after a large customer order/.test(exText) && (await s.page.locator('#vl-out .vlx-pill.vlx-up').count()) >= 1, vp.name + ': the news read as a factor that holds the price up');
    check(/Where our data is thin/.test(exText) && (await s.page.locator('#vl-out details.vlx-holes').count()) === 1, vp.name + ': the holes table');
    check(!JUNK.test(exText), vp.name + ': no raw values in the breakdown');
    await s.page.locator('#vl-out .vlx').screenshot({ path: resolve(output, `${vp.name}-why.png`) });
    // What the market has priced: the gap in words, the odds with unread cells dashed.
    const outText = await s.page.locator('#vl-outlook').innerText();
    check(/What the market has priced/.test(outText) && /Priced for far less/.test(outText) && /shrink about 14% a year/.test(outText), vp.name + ': the expectations gap');
    check((await s.page.locator('#vl-outlook .vl-odds tbody tr').count()) === 3 && /under 1%/.test(outText) && /touches it: 16%/.test(outText) && /a premium for fear/.test(outText), vp.name + ': odds from option prices');
    check((await s.page.locator('#vl-outlook a[href="https://example.com/rent"]').count()) === 1, vp.name + ': the rental market link');
    await s.page.locator('#vl-outlook').screenshot({ path: resolve(output, `${vp.name}-outlook.png`) });
    // Big news since the last report: shown with its labels, never applied by itself.
    const newsText = await s.page.locator('#vl-out .vl-news').innerText();
    check(/Big news since the last report/.test(newsText) && /High impact/.test(newsText) && /Needs review/.test(newsText) && /partly priced in/.test(newsText) && /about \$5B of revenue/.test(newsText), vp.name + ': big news card with its labels');
    check((await s.page.locator('#vl-out .vl-news a[href="https://example.com/a"]').count()) === 1, vp.name + ': the source link');
    check((await s.page.locator('#vl-inputs .vl-changed').count()) === 0, vp.name + ': the news is not applied by itself');
    await s.page.locator('#vl-out .vl-news').screenshot({ path: resolve(output, `${vp.name}-news.png`) });
    let problems = await pageProblems(s);
    check(problems.length === 0, vp.name + ': ' + problems.join(' | '));
    await s.page.screenshot({ path: resolve(output, `${vp.name}.png`), fullPage: true });
    if (vp.width > 1000) await s.page.locator('#valuation-lab-section').screenshot({ path: resolve(output, `${vp.name}-section.png`) });

    if (!inboxOpen) { await s.page.locator('details.vl-inbox > summary').click(); await settle(s.page, 150); }
    // Raising rates lowers the modeled value.
    const before = await modeled(s.page);
    await s.page.locator('[data-vl-input="rateShiftBp"]').fill('200');
    await settle(s.page, 200);
    const after = await modeled(s.page);
    check(after !== before && parseFloat(after.replace(/[$,]/g, '')) < parseFloat(before.replace(/[$,]/g, '')), vp.name + `: +200bp lowers the value (${before} -> ${after})`);
    check(/\+200bp/.test(await s.page.locator('[data-vl-iv="rateShiftBp"]').innerText()), vp.name + ': the input label follows the slider');
    // Weight to zero on four methods leaves peers alone at 100%.
    for (const k of ['dcf', 'earnings', 'history', 'peg', 'power', 'book', 'street']) await s.page.locator(`[data-vl-weight="${k}"]`).fill('0');
    await settle(s.page, 200);
    const share = await s.page.locator('#vl-out .vl-table tbody tr').nth(2).locator('td').last().innerText();
    check(share.trim() === '100%', vp.name + ': peers carry the whole blend');
    check(/^8 changed$/.test((await s.page.locator('#vl-inbox-n').innerText()).trim()), vp.name + ': the inputs heading counts the changes');
    // A scenario button, then Reset.
    await s.page.locator('[data-vl-preset="bear"]').click();
    await settle(s.page, 200);
    check((await s.page.locator('#vl-inputs .vl-changed').count()) >= 4, vp.name + ': bear case marks the inputs it moved');
    check((await s.page.locator('[data-vl-weight="dcf"]').inputValue()) === '0', vp.name + ': an environment keeps the weights you set');
    check(await s.page.locator('details.vl-inbox').evaluate((el) => el.open), vp.name + ': inputs stay open after a re-render');
    await s.page.locator('[data-vl-reset]').click();
    await settle(s.page, 200);
    check((await s.page.locator('#vl-inputs .vl-changed').count()) === 0, vp.name + ': reset returns to the defaults');
    // A policy environment from the folded list, then a party scenario.
    await s.page.locator('.vl-env summary').click();
    await s.page.locator('[data-vl-preset="tariffs"]').click();
    await settle(s.page, 200);
    check(/Tariff escalation:/.test(await s.page.locator('#vl-scn-note').innerText()), vp.name + ': scenario note');
    check((await s.page.locator('#vl-inputs .vl-changed').count()) >= 3 && /\+1\.50? pts/.test(await s.page.locator('[data-vl-iv="tariffPp"]').innerText()), vp.name + ': tariff scenario moves its inputs');
    check((await s.page.locator('[data-vl-preset="dsweep"]').count()) === 1, vp.name + ': party scenarios offered');
    await s.page.locator('[data-vl-preset="dsweep"]').click();
    await settle(s.page, 200);
    check(/\+2\.80?%/.test(await s.page.locator('[data-vl-iv="politicsPct"]').innerText()), vp.name + ': Democratic sweep sets the sector tilt');
    // The news button reprices the model and marks the input it moved.
    await s.page.locator('[data-vl-reset]').click();
    await settle(s.page, 200);
    const plain = await modeled(s.page);
    await s.page.locator('#vl-out .vl-news [data-vl-preset="news-1"]').click();
    await settle(s.page, 200);
    const priced = await modeled(s.page);
    check(parseFloat(priced.replace(/[$,]/g, '')) < parseFloat(plain.replace(/[$,]/g, '')) && (await s.page.locator('#vl-inputs .vl-changed').count()) >= 1, vp.name + `: the news button lowers the value (${plain} -> ${priced})`);
    check(!JUNK.test(await s.page.locator('#vl-out').innerText()), vp.name + ': no raw values after the news button');
    // The usual-surprise button sets the earnings surprise.
    await s.page.locator('[data-vl-reset]').click();
    await settle(s.page, 200);
    await s.page.locator('[data-vl-apply="beat"]').click();
    await settle(s.page, 200);
    check(/^\+\d/.test(await s.page.locator('[data-vl-iv="epsShock"]').innerText()), vp.name + ': usual surprise applied');
    await s.page.locator('[data-vl-reset]').click();
    await settle(s.page, 200);
    // Another stock: a bank has no DCF, and says why.
    await s.page.locator('[data-vl-sym]').selectOption('BANKX');
    await settle(s.page, 300);
    const bankText = await s.page.locator('#vl-out').innerText();
    check(/not a meaningful measure for a bank/.test(bankText), vp.name + ': bank explains the missing DCF');
    check(new URL(s.page.url()).searchParams.get('symbol') === 'BANKX', vp.name + ': the address follows the stock picked');
    // The all-stocks table opens a stock.
    await s.page.locator('.vl-screen summary').click();
    await s.page.locator('[data-vl-go="BURN"]').click();
    await settle(s.page, 300);
    check(/Cash Burner/.test(await s.page.locator('[data-vl-sym] option:checked').innerText()), vp.name + ': screen table opens a stock');
    problems = await pageProblems(s);
    check(problems.length === 0, vp.name + ' after edits: ' + problems.join(' | '));
    await s.context.close();
  }
  // Missing file: one hint, no errors.
  haveFile = false;
  {
    const s = await openTab(browser, server.base, { tab: 'valuation-lab' });
    await s.page.waitForFunction(() => /could not be loaded|No valuation file/.test(document.querySelector('#page-pane-valuation-lab')?.innerText || ''), null, { timeout: 15000 });
    check(s.errors.length === 0, 'missing file: no page errors');
    await s.context.close();
  }
  haveFile = true;
  // Public visitor: no page, no request for the file.
  owner = false;
  {
    const before = server.asks.data.filter((k) => k === VALUATION_LAB_KEY).length;
    const s = await openTab(browser, server.base, { tab: 'valuation-lab' });
    await settle(s.page, 1200);
    check(!(await s.page.locator('#page-pane-valuation-lab').isVisible()), 'public: the page stays hidden');
    check((await s.page.locator('[data-page-tab="valuation-lab"]:visible').count()) === 0, 'public: no sidebar entry');
    check(server.asks.data.filter((k) => k === VALUATION_LAB_KEY).length === before, 'public: the file is never requested');
    await s.context.close();
  }
  console.log(`valuation-lab browser: ${checks} checks passed; screenshots in ${output}`);
} finally {
  await browser.close();
  await server.close?.();
}
