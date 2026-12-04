import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createStreaksPreview} from './streaks-preview.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const preview=await createStreaksPreview({fixture:true}),out=resolve(tmpdir(),'stonks-pattern-lab-browser');await mkdir(out,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
try {
 for(const width of [1440,768,390])for(const theme of ['dark','light']) {
  const context=await browser.newContext({viewport:{width,height:1000},acceptDownloads:true}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(t=>localStorage.setItem('stonks-theme',t),theme);
  await page.clock.install({time:new Date('2026-10-28T01:00:00Z')});
  await page.route('**/*',r=>new URL(r.request().url()).origin===preview.base?r.continue():r.fulfill({body:''}));
  await page.goto(preview.base+'/?tab=pattern-lab');const root=page.locator('#pattern-lab-root');
  await root.locator('[data-pat-view="overview"]').waitFor();
  assert.equal(await root.locator('[data-pat-study-section]').count(),7);
  // Trend age and big days (lib/pattern-trend-age.mjs): both halves with counts.
  const odds=root.locator('[data-pat-study-section="odds"]');
  assert.match(await odds.innerText(),/SPY on 2026-10-27/);
  assert.match(await odds.innerText(),/QQQ day/);
  assert.equal(await odds.locator('table.pat-odds-table').count(),3,'SPY, QQQ and the trend-age table');
  assert.match(await odds.innerText(),/Up · 2006-2016/);
  assert.match(await odds.innerText(),/Down · 2017-2026/);
  assert.match(await odds.innerText(),/n=\d/);
  assert.equal(await odds.locator('[data-ts-key="pattern-trend-age"] tbody tr').count(),3,'three covered stocks read a trend');
  assert.equal(await root.locator('[data-pat-symbol]').inputValue(),'^GSPC','new S&P 500 index seasonality remains the default');
  await root.locator('.pat-coverage summary').click();
  assert.match(await root.locator('.pat-coverage').innerText(),/2024-10-28/);
  assert.match(await root.locator('.pat-coverage').innerText(),/2026-10-27/);
  await root.locator('.pat-coverage summary').click();
  await root.locator('[data-pat-view="charts"]').click();
  assert((await root.locator('.pat-bar-row').count())>20);
  assert.match(await root.innerText(),/direction-matched baseline/);
  await root.locator('[data-pat-study]').selectOption('divergences');
  assert.equal(await root.locator('[data-pat-study-section]').count(),1);
  assert.equal(await root.locator('.pat-bar-row').count(),8);
  assert.match(await root.innerText(),/limited sample/);
  await root.locator('[data-pat-direction]').selectOption('bullish');
  assert.equal(await root.locator('.pat-bar-row').count(),4);
  await root.locator('[data-pat-direction]').selectOption('all');
  await root.locator('[data-pat-view="tables"]').click();
  const current=root.locator('[data-ts-key="pattern-current-divergences"]');
  assert.equal(await current.locator('tbody tr').count(),3);
  // CSS locator: Playwright's role name for this header was intermittently empty while the table re-rendered.
  await current.locator('thead th').filter({hasText:/^Price between pivots$/}).click();
  const sorted=await current.locator('tbody tr td:last-child').allTextContents();
  assert(['+4.00%,-2.00%,-3.00%','-3.00%,-2.00%,+4.00%'].includes(sorted.join(',')),'table headers sort actual numbers');
  await root.locator('[data-pat-query]').fill('ALFA');
  assert.equal(await current.locator('tbody tr').count(),1);
  await root.locator('[data-pat-direction]').selectOption('bearish');
  assert.equal(await current.locator('tbody tr').count(),0);
  await root.locator('[data-pat-query]').fill('');
  assert.equal(await current.locator('tbody tr').count(),1);
  const downloadEvent=page.waitForEvent('download');await root.locator('[data-pat-export]').click();const download=await downloadEvent;
  const csv=await readFile(await download.path(),'utf8');assert.match(csv,/RSI bearish/);assert.doesNotMatch(csv,/RSI bullish/);assert.match(csv,/-0.5/);
  await page.reload();await root.locator('[data-pat-view="tables"][aria-pressed="true"]').waitFor();
  assert.equal(await root.locator('[data-pat-study]').inputValue(),'divergences');
  await root.locator('[data-pat-study]').selectOption('seasonality');
  await root.locator('[data-pat-symbol]').selectOption('QQQ');
  await root.locator('[data-pat-view="charts"]').click();
  assert.match(await root.innerText(),/QQQ/);
  assert.match(await root.innerText(),/Mean daily return/);
  assert.match(await root.innerText(),/Mean full-month return/);
  await page.reload();await root.locator('[data-pat-symbol]').waitFor();assert.equal(await root.locator('[data-pat-symbol]').inputValue(),'QQQ');
  await root.locator('[data-pat-study]').selectOption('leadLag');
  assert.match(await root.innerText(),/In-sample t-statistic/);
  await root.locator('[data-pat-view="tables"]').click();
  const leadDownload=page.waitForEvent('download');await root.locator('[data-pat-export]').click();const leadFile=await leadDownload;
  const leadCsv=await readFile(await leadFile.path(),'utf8');
  assert.match(leadCsv,/ALFA \/ PEER-A/);
  assert.match(leadCsv,/BETA \/ PEER-B[^\n]*"199"/,'prior-session association exports its matched sample count');
  await root.locator('[data-pat-study]').selectOption('divergences');await root.locator('[data-pat-view="charts"]').click();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no document overflow at '+width);
  await page.evaluate(()=>scrollTo(0,document.querySelector('#pattern-lab-root').getBoundingClientRect().top+scrollY-90));
  await page.screenshot({path:resolve(out,'pattern-charts-'+width+'-'+theme+'.png')});
  assert.deepEqual(errors,[]);await context.close();console.log('PASS Pattern Lab '+width+' '+theme);
 }
 preview.setScenario('error');const page=await browser.newPage();await page.route('**/*',r=>new URL(r.request().url()).origin===preview.base?r.continue():r.fulfill({body:''}));
 await page.goto(preview.base+'/?tab=pattern-lab');await page.getByText('Pattern Lab could not load.').waitFor();preview.setScenario('normal');await page.locator('[data-pat-retry]').click();await page.locator('[data-pat-study]').waitFor();
 console.log('PASS failed request and retry');
 // The cached-snapshot check needs a hydrated data/ folder (sync-data pull); skip it without one, like streaks-browser.
 const hasCache=['streaks.json','pattern-recognition.json'].every(f=>existsSync(new URL('../data/'+f,import.meta.url)));
 const cached=hasCache?await createStreaksPreview():null;
 if(!cached)console.log('SKIP older cached snapshot (no data/streaks.json or data/pattern-recognition.json)');
 if(cached) try {
  const actual=await browser.newPage(),errors=[];actual.on('pageerror',e=>errors.push(e.message));
  await actual.route('**/*',r=>new URL(r.request().url()).origin===cached.base?r.continue():r.fulfill({body:''}));
  await actual.goto(cached.base+'/?tab=pattern-lab');const root=actual.locator('#pattern-lab-root');await root.locator('[data-pat-study]').waitFor();
  assert.match(await root.innerText(),/older snapshot does not record stock-history depth/);
  await root.locator('[data-pat-study]').selectOption('divergences');await root.locator('[data-pat-view="tables"]').click();
  const table=root.locator('[data-ts-key="pattern-divergences"]');
  const labels=await table.locator('thead th').allTextContents(),col=labels.indexOf('Same-direction baseline');
  const bearish=table.locator('tbody tr').filter({hasText:'RSI bearish'});
  const payload=JSON.parse(await readFile(new URL('../data/pattern-recognition.json',import.meta.url),'utf8'));
  const raw=payload.pieces.divergences.record.rsiBearish.baselineAvgPct;
  assert.equal(Number(await bearish.locator('td').nth(col).getAttribute('data-sort')),payload.version<2?-raw:raw);
  assert.deepEqual(errors,[]);console.log('PASS older cached snapshot and baseline compatibility');
 } finally {await new Promise(r=>cached.server.close(r));}

} finally {await browser.close();await new Promise(r=>preview.server.close(r));}
console.log('Screenshots: '+out);
