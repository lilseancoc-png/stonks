// The All picks page in a real browser, on the built Sports site (node
// sports/build.mjs first): one request opens it, only best picks stand in the
// open and say "Use", the rest are folded, every row names the place to bet, the filters work and are remembered, a player opens and Back returns,
// nothing runs off the screen; desktop and phone, dark and light. Records are
// made up here and read through the real route. Pictures go to QA_OUTPUT
// (default: a temp folder). Needs Playwright (PLAYWRIGHT_MODULE).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { store } from '../lib/datastore.mjs';
import { SESSION_COOKIE, signSession } from '../lib/session.mjs';
import authHandler from '../sports/api/auth/[action].js';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { ALL_PICKS, ALL_PICKS_VERSION, byOffer, byMoneyline, byPlayerPick, playerTier, decimalAfterFee } from '../lib/sports/all-picks.mjs';
import { addSums, sumsOf } from '../lib/sports/all-picks-record.mjs';
import { bookName } from '../lib/sports/book-grid.mjs';
import { SPORTS_STATS } from '../lib/sports/schema.mjs';
import { NBA_SOURCE, HOOPR_URLS } from '../lib/sports/hoopr.mjs';
import { SCHEDULE_2026, SCHEDULE_2027, BOX_2026, BOX_2027 } from './fixtures/sports-nba.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(fileURLToPath(new URL('../sports/public/', import.meta.url)));
const now = new Date('2026-11-02T18:00:00Z'), started = Date.now(), fixtureNow = () => now.getTime() + (Date.now() - started);
process.env.PRIVATE_DATA_ENABLED = '1';
process.env.SESSION_SECRET = 'sports-all-picks-fixture-only';

// ---- Records: NBA's real fixture, plus one made-up list per sport ------------
const objects = new Map(), memory = { rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
const files = new Map([[HOOPR_URLS.schedule(2025), SCHEDULE_2026], [HOOPR_URLS.schedule(2026), SCHEDULE_2027], [HOOPR_URLS.box(2025), BOX_2026], [HOOPR_URLS.box(2026), BOX_2027]]);
await ingestLeague({ adapter: NBA_SOURCE, store: memory, fetchText: async (u) => files.get(u) ?? null, now: Date.parse('2026-11-02T11:05:00Z') });
const TODAY = '2026-11-03T00:30:00Z', LATE = '2026-11-03T03:00:00Z', TUE = '2026-11-04T01:00:00Z', SUN = '2026-11-08T18:00:00Z';
const label = (sport, stat) => SPORTS_STATS[sport].find((s) => s.id === stat).label;
// Judged by the page's own bar: `n` other places on the exact bet, the lowest at `low`.
const judged = (o, n, low, hurt) => { const miss = n < ALL_PICKS.bestOthers ? 'few' : o.edge < ALL_PICKS.bestEdge ? 'edge' : low < o.need ? 'low' : o.fair < ALL_PICKS.bestChance ? 'chance' : hurt ? 'hurt' : null; return { ...o, ...(miss ? { miss } : { best: true }), others: n, ...(n ? { low } : {}) }; };
const offers = (fair, list, n = 0, low = null, hurt = false) => list.map(([book, price, extra]) => ({ book, name: bookName(book), kind: 'sportsbook', price, fair, need: price == null ? 0.577 : Math.round(1e4 / decimalAfterFee(book, price)) / 1e4, edge: price == null ? Math.round((fair / 0.577 - 1) * 1e4) / 1e4 : Math.round((fair * decimalAfterFee(book, price) - 1) * 1e4) / 1e4, ...(extra || {}) })).map((o) => judged(o, n, low, hurt)).sort(byOffer);
const PP = ['prizepicks', null, { name: 'PrizePicks', kind: 'pickem' }];
const WHY_P = [['+', 'Went over 6.5 in 7 of the last 10 games, averaging 7.9.'], ['', 'Our model expects 7.4. We do not count it here: on this stat it has done no better than a coin flip.'], ['-', 'The sportsbooks have moved toward the under since PrizePicks set its line.'], ['+', 'Traders on Kalshi put it at 64%.']];
const WHY_M = [['', 'Our team model gives them 48%, against 50% from the sportsbooks. We do not count it here: it has not beaten the sportsbooks\u2019 own prices on past games.'], ['+', 'The sportsbooks moved toward them: 46% when we first saw the game, 50% now.'], ['', 'Boston Celtics won 6 of their last 10 games. New York Knicks won 7 of their last 10.']];
const player = (id, name, team, matchup, stat, side, line, chance, books, list, extra = {}) => { const r = { sport: 'nba', date: '2026-11-02', game_id: matchup, start_utc: LATE, matchup, player_id: id, player: name, team, stat, stat_label: label('nba', stat), stat_short: stat, side, line, low: books >= 3 ? chance : null, chance: chance + 0.01, books, from: ['board'], offers: offers(chance + 0.01, list, books, chance, !!extra.injury), why: WHY_P, ...extra }; if (!books) r.offers.forEach((o) => { o.fair = o.edge = null; }); return { ...r, tier: playerTier(r) }; };
const nbaPlayers = [
  player('1966', 'LeBron James', 'lal', 'GS @ LAL', 'rebounds', 'over', 6.5, 0.612, 5, [['fanduel', -148], ['draftkings', -155], ['betmgm', -160], PP]),
  player('3975', 'Stephen Curry', 'gs', 'GS @ LAL', 'points', 'under', 27.5, 0.59, 6, [['draftkings', -130], ['betrivers', -138], PP]),
  player('a1', 'Shai Gilgeous-Alexander', 'okc', 'OKC @ DEN', 'pra', 'over', 41.5, 0.58, 4, [['novig', -122, { kind: 'exchange' }], ['betmgm', -135], PP], { injury: 'Questionable', start_utc: TODAY }),
  player('a2', 'Jaylen Brown', 'bos', 'BOS @ NY', 'threes', 'over', 2.5, 0.53, 5, [['betrivers', -104], ['fanduel', -118], ['draftkings', -120], PP], { start_utc: TODAY }),
  player('a3', 'Karl-Anthony Towns', 'ny', 'BOS @ NY', 'rebounds', 'under', 11.5, 0.545, 4, [['draftkings', -115], ['fanduel', -122], PP], { start_utc: TODAY }),
  player('a4', 'Kentavious Caldwell-Pope', 'mem', 'MEM @ DAL', 'points', 'under', 10.5, 0.585, 2, [PP]),
  ...['Nikola Jokic', 'Jamal Murray', 'Luka Doncic', 'Kyrie Irving', 'Ja Morant', 'Jayson Tatum', 'Derrick White'].map((n, i) => player('b' + i, n, 'den', 'OKC @ DEN', i % 2 ? 'assists' : 'points', i % 3 ? 'over' : 'under', 5.5 + i, 0.585 - i * 0.002, 3, [['fanduel', -125 - i], PP], { start_utc: TODAY })),
  player('a9', 'Trayce Jackson-Davis', 'gs', 'GS @ LAL', 'rebounds', 'under', 5.5, 0.5, 0, [PP]),
].sort(byPlayerPick);
const NBA = { lal: 'Los Angeles Lakers', gs: 'Golden State Warriors', bos: 'Boston Celtics', okc: 'Oklahoma City Thunder', dal: 'Dallas Mavericks' };
const money = (sport, team, name, matchup, start, chance, tier, list, extra = {}) => ({ sport, date: start.slice(0, 10), game_id: matchup, start_utc: start, matchup, team, ...(name ? { team_name: name } : {}), opponent: null, chance, books: 6, tier, offers: offers(chance, list, 6, chance - 0.015), why: WHY_M, ...extra });
const nbaMoney = [
  money('nba', 'bos', NBA.bos, 'BOS @ NY', TODAY, 0.5, 'good_price', [['kalshi', 114, { name: 'Kalshi', kind: 'exchange', cents: 45 }], ['fanduel', 112], ['draftkings', 110]]),
  money('nba', 'okc', NBA.okc, 'OKC @ DEN', TODAY, 0.61, 'model_lean', [['betrivers', -154], ['betmgm', -160]]),
  money('nba', 'lal', NBA.lal, 'GS @ LAL', LATE, 0.55, 'best_price', [['draftkings', -120], ['fanduel', -124]]),
  money('nba', 'dal', NBA.dal, 'MEM @ DAL', TUE, 0.52, 'best_price', [['betmgm', -108]]),
].sort(byMoneyline);
const nflMoney = [['kc', 'Kansas City Chiefs', 'KC @ BUF'], ['wsh', 'Washington Commanders', 'WSH @ DAL'], ['sf', 'San Francisco 49ers', 'SF @ LAR']].map(([t, n, m], i) => money('nfl', t, n, m, SUN, 0.5 + i * 0.02, 'best_price', [['fanduel', -104 - i * 8], ['draftkings', -112 - i * 8]]));
const socMoney = [money('soccer', 'mun', 'Wolverhampton Wanderers', 'WOL @ BHA', TUE, 0.31, 'good_price', [['bovada', 240], ['draftkings', 220]], { league: 'epl' }), money('soccer', 'draw', null, 'ARS @ LIV', TUE, 0.27, 'best_price', [['fanduel', 260]], { league: 'epl' })];
// Twelve graded best picks in eleven games: 7 won, 4 lost, 1 tied.
const graded = ['win', 'loss', 'win', 'win', 'loss', 'win', 'tie', 'win', 'loss', 'win', 'loss', 'win'].map((result, i) => ({ game_id: 'g' + Math.min(i, 10), player_id: 'p' + i, result, need: 0.52, profit: result === 'win' ? 0.92 : result === 'loss' ? -1 : 0 }));
const score = (rows) => ({ since: '2026-10-28', open: 3, sums: { all: sumsOf(rows), player: sumsOf(rows), moneyline: addSums() } });
const saved = (sport, minutes, players, moneylines, rows = []) => objects.set(sportsKey('all-picks', { sport }), JSON.stringify({ schema_version: 1, version: ALL_PICKS_VERSION, sport, saved_utc: new Date(now.getTime() - minutes * 60000).toISOString(), dates: [], players, moneylines, record: score(rows) }));
saved('nba', 23, nbaPlayers, nbaMoney, graded); saved('nfl', 24, [], nflMoney); saved('soccer', 25, [], socMoney); saved('mlb', 26, [], []);
store.rawGet = memory.rawGet; store.get = async () => Buffer.from('{}'); store.backend = 'r2';
for (const m of ['put', 'del', 'rawPut', 'rawDel', 'publishGeneration']) store[m] = async () => { throw new Error('The page attempted a store write: ' + m); };

let failing = false, checks = 0;
const good = (v, msg) => { assert.ok(v, msg); checks++; };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1'), query = Object.fromEntries(url.searchParams);
  const json = (o, n = 200) => { res.statusCode = n; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  res.status = (n) => { res.statusCode = n; return res; }; res.json = (o) => json(o, res.statusCode);
  if (url.pathname === '/api/auth/me' || url.pathname.startsWith('/data/')) {
    if (url.pathname.startsWith('/data/')) query.data = url.pathname.slice(6);
    query.action = 'me'; req.query = query; req.headers['x-forwarded-proto'] = 'http';
    if (query.sports === 'picks' && failing) return json({ error: 'made-up failure' }, 500);
    if (query.sports != null) return handleSportsRequest(req, res, { now: fixtureNow, loadPropSources: async () => ({ injuries: { state: 'unavailable', reports: [] }, lines: { state: 'not_configured', lines: [] } }) });
    return authHandler(req, res);
  }
  if (url.pathname.startsWith('/api/')) return json({});
  if (url.pathname.startsWith('/_vercel/')) return res.end('');
  const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(root + sep)) return json({}, 404);
  try {
    const body = await readFile(path);
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' })[extname(path)] || 'application/octet-stream');
    res.end(body);
  } catch { json({}, 404); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port, output = process.env.QA_OUTPUT || resolve(tmpdir(), 'stonks-sports-all-picks');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const R = '#sports-all-picks-root ';
try {
  for (const [width, theme] of [[1440, 'dark'], [390, 'light'], [390, 'dark'], [320, 'light']]) {
    const at = `${width} ${theme}`, context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'America/New_York', hasTouch: width < 700 });
    await context.addCookies([{ name: SESSION_COOKIE, value: await signSession({ site: 'sports', sub: 'fixture-owner', tr: true, tp: true }), url: base, httpOnly: true }]);
    const page = await context.newPage(), errors = [], asked = [];
    await page.clock.install({ time: now });
    await page.addInitScript((t) => { localStorage.setItem('stonks-theme', t); }, theme);
    await page.route('**/*', (route) => (new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' })));
    page.on('pageerror', (e) => errors.push(e.stack));
    page.on('request', (r) => { const s = new URL(r.url()).searchParams.get('sports'); if (s) asked.push(s); });
    await page.goto(base + '/?tab=sports-all-picks');
    await page.locator(R + '.ap-row').first().waitFor();
    good(asked.join() === 'picks', at + ': one Sports request opens the page, not ' + asked.join());
    good(await page.locator('#page-pane-sports-all-picks h1').innerText() === 'All picks' && await page.locator('nav [data-page="sports-all-picks"]').count() + await page.locator('nav a[href*="sports-all-picks"]').count() > 0, at + ': titled, and in the tab row');
    const rows = page.locator(R + '.ap-row'), text = await page.locator(R).innerText();
    const bestRows = page.locator(R + '.ap-best .ap-row'), restRows = page.locator(R + '.ap-rest .ap-row');
    good(await bestRows.count() === 10 && /Best picks\s*12/.test(text) && /Show all 12/.test(text), at + ': ten best picks first, twelve in all: ' + text.slice(0, 900));
    good(await page.locator(R + '.ap-best .ap-agree').count() === 10 && await page.locator(R + '.ap-best .ap-word').count() === 10 && await page.locator(R + '.ap-rest .ap-agree, ' + R + '.ap-rest .ap-word').count() === 0 && !(await restRows.first().isVisible()), at + ': only a best pick says "Use"; the rest are folded away');
    good((await rows.first().innerText()).includes('LeBron James') && /Over 6\.5 Rebounds/.test(await rows.first().innerText()), at + ': the strongest pick leads');
    good(/Boston Celtics to win/.test(text) && /Kalshi\s*45¢/.test(text) && /or FanDuel \+112/.test(text), at + ': a moneyline with Kalshi in cents and the best sportsbook beside it');
    good(/Our score since Oct 28: 7 won, 4 lost, 1 tied, \+20¢ per \$1 bet \(likely between −\d+¢ and \+\d+¢\)\. Too few to judge\./.test(text), at + ': the score so far, with its range and no claim: ' + text.slice(0, 600));
    good(/11 other picks we do not recommend/.test(text) && /No list has a proven edge yet\./.test(text) && /This bar is not proven\./.test(text) && /December 3 to 19, 2026: 286 bets/.test(text) && /December 20 to 26, days it had never seen, 187 bets/.test(text) && /No picks right now: MLB\./.test(text), at + ': the rest counted, the evidence in plain words, a sport with nothing named');
    // Every row names a place, nothing runs off the screen or over its neighbor.
    const layoutOf = () => page.evaluate((sel) => {
      const wide = document.documentElement.scrollWidth - innerWidth, bad = [];
      document.querySelectorAll(sel + '.ap-row').forEach((r) => {
        const [a, b, c] = [...r.children].map((x) => x.getBoundingClientRect());
        if (!c.width) return;
        if (c.right > innerWidth + 0.5 || a.right > c.left + 0.5 || (b.right > c.left + 0.5 && b.bottom <= c.bottom && b.left < c.left) || !r.querySelector('.ap-use b').textContent.trim()) bad.push(r.textContent.slice(0, 60));
        r.querySelectorAll('a,strong,b,small').forEach((e) => { if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') bad.push('cut: ' + e.textContent); });
      });
      const small = [...document.querySelectorAll(sel + 'button,' + sel + '.ap-bet a,' + sel + 'summary')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && b.height < 24; }).map((e) => e.textContent + ' ' + e.getBoundingClientRect().height);
      return { wide, bad, small };
    }, R);
    const layout = await layoutOf();
    good(layout.wide <= 0 && !layout.bad.length, at + ': fits the screen ' + JSON.stringify(layout));
    if (width < 700) good(!layout.small.length, at + ': big enough to tap ' + JSON.stringify(layout.small));
    await page.screenshot({ path: resolve(output, `all-picks-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
    // Opening the rest shows what each one lacked, in its own words.
    await page.locator(R + '.ap-rest > summary').click();
    const others = await page.locator(R + '.ap-rest').innerText();
    good(await restRows.count() === 11 && ['Questionable', 'Only 2 to compare', 'Nothing to compare', 'Pays too little', 'Long shot'].every((t) => others.toLowerCase().includes(t.toLowerCase())) && !/\bUse\b/.test(others), at + ': each other pick says what it lacked: ' + others);
    const after = await layoutOf();
    good(after.wide <= 0 && !after.bad.length && (width >= 700 || !after.small.length), at + ': the rest fits the screen ' + JSON.stringify(after));
    await page.screenshot({ path: resolve(output, `all-picks-rest-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
    // A tap anywhere on a line opens the reasons; the button works by keyboard.
    const first = rows.first(), ask = first.locator('[data-ap="why"]');
    good(await page.locator(R + '.ap-why').count() === 0 && await ask.getAttribute('aria-expanded') === 'false', at + ': every explanation starts closed');
    await first.locator('.ap-chance').click();
    good(await first.locator('.ap-why').isVisible() && await ask.getAttribute('aria-expanded') === 'true', at + ': a tap on the line opens it');
    const said = await first.locator('.ap-why').innerText();
    good(/has to win 57\.7% of the time/.test(said) && /the chance is 62\.2%/.test(said) && /It is a best pick because all 5 others at this line agree: even the lowest says 61\.2%/.test(said) && /For\s*Went over 6\.5 in 7 of the last 10/.test(said) && /Against\s*The sportsbooks have moved/.test(said) && /Where you can bet it\s*PrizePicks\s*needs 57\.7%\s*Best pick\s*FanDuel −148\s*needs 59\.7%\s*Best pick/.test(said), at + ': the price in words, for, against and every place: ' + said);
    await rows.nth(1).locator('[data-ap="why"]').focus();
    await page.keyboard.press('Enter');
    good(await page.locator(R + '.ap-why').count() === 2 && await page.evaluate(() => document.activeElement?.getAttribute('data-ap')) === 'why', at + ': the keyboard opens a second one, focus kept');
    const injured = restRows.filter({ hasText: 'Shai Gilgeous-Alexander' });
    await injured.locator('[data-ap="why"]').click();
    good(/We left it out of the best picks because the player is on the injury report\./.test(await injured.locator('.ap-why').innerText()), at + ': why a line is not a best pick');
    const open = await page.evaluate((sel) => ({ wide: document.documentElement.scrollWidth - innerWidth, cut: [...document.querySelectorAll(sel + '.ap-why *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 0.5 || b.left < 0); }).map((e) => e.textContent.slice(0, 40)), over: [...document.querySelectorAll(sel + '.ap-places li')].filter((li) => { const k = [...li.children].map((x) => x.getBoundingClientRect()).filter((b) => b.width); return k.some((b, i) => i && b.left < k[i - 1].right - 0.5 && Math.abs(b.top - k[i - 1].top) < 4); }).length }), R);
    good(open.wide <= 0 && !open.cut.length && !open.over, at + ': the explanation fits the screen ' + JSON.stringify(open));
    await page.screenshot({ path: resolve(output, `all-picks-why-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
    await ask.click();
    good(await first.locator('.ap-why').count() === 0 && await ask.getAttribute('aria-expanded') === 'false' && asked.length === 1, at + ': a second tap closes it, and nothing was asked of the server');
    if (width === 320) { good(!errors.length, errors.join('\n')); await context.close(); continue; }

    await page.locator(R + '[data-ap="all"]').click();
    good(await bestRows.count() === 12 && /Show the first 10/.test(await page.locator(R + '.ap-best').innerText()), at + ': all twelve');
    await page.locator(R + '[data-ap-sport="nfl"]').click();
    good(/Nothing meets our bar right now\. We would rather show none than a weak one\./.test(await page.locator(R).innerText()) && await bestRows.count() === 0 && await restRows.count() === 3 && await page.evaluate(() => document.activeElement?.getAttribute('data-ap-sport')) === 'nfl', at + ': NFL alone, focus kept');
    if (width === 390) await page.screenshot({ path: resolve(output, `all-picks-none-${theme}.png`), animations: 'disabled' });
    await page.locator(R + '[data-ap-sport="all"]').click();
    await page.locator(R + '[data-ap-day="Today"]').click();
    good(!/Wolverhampton/.test(await page.locator(R).innerText()), at + ': one day at a time');
    await page.locator(R + '[data-ap-day="all"]').click();
    await page.locator(R + '.ap-books summary').click();
    await page.locator(R + '[data-ap="books-none"]').click();
    await page.locator(R + '[data-ap-book="draftkings"]').check();
    const mine = await page.locator(R + '.ap-use > b').allTextContents();
    good(mine.length > 0 && mine.every((t) => /DraftKings/.test(t)) && /hidden: not at the sportsbooks you chose/.test(await page.locator(R).innerText()), at + ': only my sportsbook is named, the rest are counted');
    if (width === 390) await page.screenshot({ path: resolve(output, `all-picks-my-books-${theme}.png`), animations: 'disabled' });
    await page.reload();
    await page.locator(R + '.ap-row').first().waitFor();
    good((await page.locator(R + '.ap-use > b').allTextContents()).every((t) => /DraftKings/.test(t)), at + ': remembered on this device');
    await page.locator(R + '.ap-books summary').click();
    await page.locator(R + '[data-ap="books-all"]').click();
    // A player opens in his sport and Back returns to the list.
    await page.locator(R + 'a[href*="player=1966"]').click();
    await page.waitForFunction(() => document.body.dataset.activeTab === 'sports-nba');
    await page.locator('#sports-nba-root').getByText('LeBron James').first().waitFor();
    good(page.url().includes('player=1966'), at + ': the player page opens');
    await page.goBack();
    await page.locator(R + '.ap-row').first().waitFor({ state: 'visible' });
    good(asked.filter((x) => x === 'picks').length === 2, at + ': coming back within five minutes asks for nothing');
    failing = true;
    await page.reload();
    await page.locator(R + '[data-ap="retry"]').waitFor();
    failing = false;
    await page.locator(R + '[data-ap="retry"]').click();
    await page.locator(R + '.ap-row').first().waitFor();
    good(!errors.length, errors.join('\n'));
    await context.close();
  }
  // The NBA page's fixed phone tab row takes the extra tab.
  for (const width of [390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    await context.addCookies([{ name: SESSION_COOKIE, value: await signSession({ site: 'sports', sub: 'fixture-owner', tr: true, tp: true }), url: base, httpOnly: true }]);
    const page = await context.newPage();
    await page.clock.install({ time: now });
    await page.route('**/*', (route) => (new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' })));
    await page.goto(base + '/?tab=sports-nba');
    await page.waitForFunction(() => document.body.dataset.activeTab === 'sports-nba');
    const nav = await page.evaluate(() => { const l = [...document.querySelectorAll('nav a, nav button')].map((e) => e.getBoundingClientRect()).filter((b) => b.width); return { n: l.length, apart: Math.max(...l.map((b) => b.top)) - Math.min(...l.map((b) => b.top)), over: Math.max(...l.map((b) => b.right)) - innerWidth, cut: [...document.querySelectorAll('nav a, nav button')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent) }; });
    await page.screenshot({ path: resolve(output, `nba-tabs-${width}.png`), animations: 'disabled' });
    good(nav.over <= 0 && nav.apart < 20 && !nav.cut.length, width + ': the NBA tab row still fits on one line ' + JSON.stringify(nav));
    await page.screenshot({ path: resolve(output, `nba-tabs-${width}.png`), animations: 'disabled' });
    await context.close();
  }
} finally { await browser.close(); server.close(); }
console.log(`sports-all-picks browser: ${checks} checks passed; pictures in ${output}`);
