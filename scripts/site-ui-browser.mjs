// Browser check for the 2026-12-22 site round on the committed (or rendered)
// site with made-up data: the one Owner start-up read, "Since you last looked",
// the shared failed message and its Try again button, and the folded page
// intros on phones. Nothing here leaves the machine.
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node scripts/site-ui-browser.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchBrowser, openTab, pageProblems, ROOT, settle, startSiteServer } from './browser-harness.mjs';

// The shipped page files may trail their renderer until the next build
// commits them (a PR never carries a render), so there is nothing to test yet.
const [app, html] = await Promise.all(['app.js', 'index.html'].map((f) => readFile(ROOT + f, 'utf8')));
if (!app.includes('stonks-home-last-look') || !html.includes('landing-desk-since')) {
  console.log('NOTE site-ui-browser: the shipped page files trail their renderer; the next build regenerates them. Skipped.');
  process.exit(0);
}

let n = 0;
const check = (c, m) => { assert.ok(c, m); n++; };
const H = 3600000, at = (h) => new Date(Date.now() - h * H).toISOString();
const brief = {
  builtAtIso: at(1), headline: 'Synthetic read', changes: [], findings: [], coverage: [],
  desk: { recent: { from: at(24 * 14), rows: [
    { t: at(2), k: 'closed', s: 'AMD', by: 'Top Picks', side: 'put', pct: -31.3 },
    { t: at(3), k: 'opened', s: 'NVDA', by: 'reversion', side: 'shares' },
    { t: at(3), k: 'grade', s: 'NVDA', from: 4.5, to: 6.5, held: true },
    { t: at(30), k: 'closed', s: 'OLDX', by: 'Top Picks', side: 'call', pct: 12 },
  ] } },
};
const data = {
  'manifest-free.json': {}, 'manifest.json': {}, 'owner-market-brief.json': brief,
  'picks-open.json': { builtAtIso: at(1), open: [{ symbol: 'NVDA', side: 'call', entryDate: at(3), optionPnlPct: 4 }] },
  'site-changes.json': { builtAtIso: at(1), since: at(24).slice(0, 10), items: [{ kind: 'flow', s: 'NVDA', text: 'Synthetic change' }] },
};
let owner = true;
const mode = {
  owner: () => owner, boot: true, data,
  api: (url) => url.pathname === '/api/auth/owner-controls' ? { dial: { level: 'normal' }, avoid: [], watch: [], log: [{ at: at(1), act: 'avoid', text: 'Avoid TSLA' }], limits: {} }
    : url.pathname === '/api/auth/owner-watchlist' ? { symbols: ['NVDA'] } : url.searchParams.get('checker') === 'summary' ? { version: 1, monitor: { status: 'ok' }, counts: {}, checks: [] } : undefined,
};
const server = await startSiteServer(mode);
const browser = await launchBrowser();
const calls = async (tab) => {
  server.asks.data.length = server.asks.api.length = 0;
  const s = await openTab(browser, server.base, { tab });
  await settle(s.page, 1500);
  return { s, data: [...server.asks.data], api: server.asks.api.filter((x) => !x.startsWith('/_vercel/')) };
};
const count = (list, re) => list.filter((x) => re.test(x)).length;
const clean = async (s, what) => { const p = await pageProblems(s, { allowOverflow: false }); assert.deepEqual(p, [], what + ': ' + p.join('; ')); n++; };

try {
  // One start-up read ---------------------------------------------------------
  const home = await calls('home');
  check(count(home.data, /^(manifest|manifest-free|picks-open|owner-market-brief)\.json$/) === 0, 'Home takes its start-up files from the one read: ' + home.data);
  check(count(home.api, /owner-controls|owner-watchlist|checker=summary/) === 0, 'Home takes the controls, watchlist and checker line from it too: ' + home.api);
  const cal = await calls('calendar');
  check(count(cal.data, /^(13f|streaks|picks-open|owner-market-brief|manifest.*)\.json$/) === 0, 'the Calendar does not load Home data: ' + cal.data);
  await cal.s.context.close();
  mode.boot = false;
  const plain = await calls('home');
  check(count(plain.data, /^(manifest|manifest-free|picks-open|owner-market-brief)\.json$/) === 4 && count(plain.api, /owner-controls|owner-watchlist|checker=summary/) === 3, 'without it each part asks for itself');
  check(plain.data.length + plain.api.length >= home.data.length + home.api.length + 7, 'seven calls fewer');
  await plain.s.context.close();
  mode.boot = true;
  console.log(`Owner calls: Home ${home.data.length + home.api.length} (was ${plain.data.length + plain.api.length} without the start-up read), Calendar ${cal.data.length + cal.api.length}`);

  // Since you last looked -------------------------------------------------------
  const page = home.s.page, box = page.locator('#landing-desk-since');
  await box.waitFor({ state: 'visible', timeout: 10000 });
  let t = await box.innerText();
  check(/The last 24 hours/.test(t) && /1 trade closed/.test(t) && /AMD put −?-?31/.test(t.replace(/\s+/g, ' ')), 'the first visit covers the last 24 hours: ' + t);
  check(/1 trade opened/.test(t) && /4\.5 to \+6\.5/.test(t) && /Avoid TSLA/.test(t) && !/OLDX/.test(t), 'trades, grade move and control change since then');
  await clean(home.s, 'Owner Home');
  await page.evaluate((h) => localStorage.setItem('stonks-home-last-look', JSON.stringify({ base: Date.now() - 60 * h, last: Date.now() - 40 * h, first: false })), H);
  await page.reload(); await box.waitFor({ state: 'visible', timeout: 10000 });
  t = await box.innerText();
  check(/Since you last looked/.test(t) && /2 trades closed/.test(t) && /OLDX/.test(t) && /40 hours ago/.test(t), 'a later visit starts at the last one: ' + t);
  await page.reload(); await box.waitFor({ state: 'visible', timeout: 10000 });
  check(/2 trades closed/.test(await box.innerText()), 'a reload keeps it');
  await box.getByRole('button', { name: 'Mark as seen' }).click();
  check(/Nothing new/.test(await box.innerText()), 'Mark as seen clears it');
  await home.s.context.close();
  const phone = await openTab(browser, server.base, { width: 390, height: 844, theme: 'dark', tab: 'home' });
  await phone.page.locator('#landing-desk-since').waitFor({ state: 'visible', timeout: 10000 });
  await clean(phone, 'Owner Home on a phone');
  await phone.context.close();
  owner = false;
  const pub = await calls('home');
  check(!(await pub.s.page.locator('#landing-desk-since').count()) || !(await pub.s.page.locator('#landing-desk-since').innerText()).trim(), 'a public visitor gets no card');
  check(count(pub.data, /owner-market-brief|picks-open/) === 0, 'and asks for no Owner file');
  await pub.s.context.close();
  owner = true;

  // A failed load has a way back -------------------------------------------------
  mode.data = (key) => (key === 'site-changes.json' ? null : data[key]);
  const f = await openTab(browser, server.base, { tab: 'whats-changed' });
  const fail = f.page.locator('#wc-root .state-box.is-failed');
  await fail.waitFor({ state: 'visible', timeout: 10000 });
  check(/What changed/.test(await fail.innerText()) && !(await f.page.locator('#start-failed').isVisible()), 'the page says what failed, and only that');
  await clean(f, 'a page with a failed load');
  mode.data = data;
  await fail.getByRole('button', { name: 'Try again' }).click();
  await f.page.getByText('Synthetic change').waitFor({ timeout: 10000 });
  check(!(await fail.count()), 'Try again loads it');
  await f.context.close();
  mode.failData = true;
  const down = await openTab(browser, server.base, { tab: 'flow', width: 390, height: 844 });
  await down.page.locator('#start-failed .state-box').waitFor({ state: 'visible', timeout: 10000 });
  await clean(down, 'a phone with the store down');
  mode.failData = false;
  await Promise.all([down.page.waitForEvent('load'), down.page.locator('#start-failed').getByRole('button', { name: 'Try again' }).click()]);
  await settle(down.page, 1200);
  check(!(await down.page.locator('#start-failed').isVisible()), 'and its Try again reloads the page');
  await down.context.close();

  // A refresh that fails keeps the good copy, and the date line keeps ageing ------
  mode.data = { ...data, 'leaps-picks.json': { builtAtIso: at(2), picks: [] } };
  const old = await openTab(browser, server.base, { tab: 'leaps', now: Date.now() });
  const line = old.page.locator('#freshness-text');
  await old.page.waitForFunction(() => /Updated 2 hours ago/.test(document.getElementById('freshness-text').textContent), null, { timeout: 10000 });
  mode.data = { ...data, 'leaps-picks.json': null };
  server.asks.data.length = 0;
  await old.page.clock.fastForward(3 * H);
  await old.page.evaluate(() => { document.querySelector('[data-page-tab="calendar"]').click(); document.querySelector('[data-page-tab="leaps"]').click(); });
  await settle(old.page, 800);
  check(server.asks.data.includes('leaps-picks.json'), 'coming back after three hours asks for the file again: ' + server.asks.data);
  check(!(await old.page.locator('#page-pane-leaps .state-box.is-failed').count()), 'the failed refresh keeps the good copy');
  check(/Updated 5 hours ago/.test(await line.innerText()), 'and its date line says how old it is: ' + await line.innerText());
  await old.context.close();
  mode.data = data;

  // Folded intros ------------------------------------------------------------------
  const intro = async (width) => {
    const s = await openTab(browser, server.base, { width, height: 844, tab: 'unified-signal-engine' });
    await settle(s.page, 1000);
    const r = await s.page.evaluate(() => { const p = document.querySelector('#page-pane-unified-signal-engine .use-intro'); return { folded: !!p.closest('.wf-about'), seen: !!p.offsetParent && p.getBoundingClientRect().height > 0 }; });
    if (r.folded) { await s.page.locator('#page-pane-unified-signal-engine .wf-about-btn').click(); r.opens = await s.page.locator('#page-pane-unified-signal-engine .use-intro').isVisible(); }
    await s.context.close();
    return r;
  };
  const small = await intro(390), wide = await intro(1440);
  check(small.folded && !small.seen && small.opens, 'on a phone the intro sits closed under About this page and opens there: ' + JSON.stringify(small));
  check(!wide.folded && wide.seen, 'on a computer it stays on the page: ' + JSON.stringify(wide));
  console.log(`site-ui-browser: ${n} checks passed`);
} finally {
  await browser.close();
  await server.close();
}
// Mission Control, the Owner view that shows several of these pages at once.
await import('./mission-control-browser.mjs');
