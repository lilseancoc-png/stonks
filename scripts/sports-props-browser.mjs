// Real browser over the committed app, with offline made-up props/results.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { normalizeNBAQuotes } from '../lib/sports/nba-market.mjs';
import { gunzipSync } from 'node:zlib';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
// The saved-board note (2026-12-22) ships with the next site build: until then
// the committed app.js trails the renderer, and an older page is checked
// against the served board instead of the note.
const savedUi = (await readFile(resolve(new URL('../sports/public/', import.meta.url).pathname, 'app.js'), 'utf8')).includes('data-sp-saved');
if (!savedUi) console.log('NOTE: the committed app.js has no saved-board note yet (next site build); checking what an older page does with a served board');
// The refresh-only page (2026-12-24, lib/sports/saved-board.mjs) also ships with
// the next site build; an older page shows the same reason in its own header.
const pressUi = (await readFile(resolve(new URL('../sports/public/', import.meta.url).pathname, 'app.js'), 'utf8')).includes('data-sp-needs-refresh');
let pressOnly = false; // the flows below build on open, as with the switch off
// Use a date after the Dec 3 line-history launch and preserve gzip bytes in the store.
const root = resolve(new URL('../sports/public/', import.meta.url).pathname), now = Date.parse('2026-12-10T18:00Z');
const at = new Date(now).toISOString(); let serverNow = now;
const game = { game_id: 'g1', season: 2026, local_date: '2026-12-10', start_utc: '2026-12-10T23:00Z', home_team: 'lal', away_team: 'gs', status: 'scheduled' };
const players = ['One', 'Two', 'Out'].map((n, i) => ({ sport: 'nba', player_id: 'p' + i, name: 'Fixture ' + n, position: 'G', team: i === 1 ? 'gs' : 'lal', provider_ids: { espn: String(i + 1) } }));
const rows = players.flatMap((p) => Array.from({ length: 20 }, (_, i) => ({ player_id: p.player_id, game_id: 'old' + i, sport: 'nba', season: 2026,
  date: new Date(Date.parse('2026-11-20T12:00Z') + i * 86400000).toISOString().slice(0, 10), team: p.team, opponent: p.team === 'lal' ? 'gs' : 'lal', home: p.team === 'lal', played: true, starter: true, position: 'G', minutes: p.name === 'Fixture Out' ? 12 : 32, stats: { points: 25, rebounds: 7, assists: 5 } })));
const objects = new Map();
const put = (kind, value, opts = {}) => objects.set(sportsKey(kind, { sport: 'nba', ...opts }), JSON.stringify(value));
put('status', { state: 'ok', seasons: [2026], last_success_utc: at, latest_game_date: '2026-12-09' });
put('players', { players }); put('games', { games: [game] }, { season: 2026 }); put('player-games', { rows }, { season: 2026 });
put('model', { model_version: 'fixture-team-context', as_of_date: '2026-12-09',
  context: { groups: { points: { all: { rate: 25 / 32 } } }, spread: { points: { a: 6, b: 1.5 } },
    factors: { points: { team_efficiency: { betas: [0.5, 0.5, 0, 0] }, team_pace: { betas: [1] } } },
    nba_team_context: { as_of_date: '2026-12-09', window: 20, source: 'box_score_estimate', league: { rating: 110, pace: 100 }, teams: {
      lal: { games: 10, offensive_rating: 112, defensive_rating: 108, net_rating: 4, pace: 98 },
      gs: { games: 12, offensive_rating: 115, defensive_rating: 111, net_rating: 4, pace: 102 },
    } } }, evaluation: { points: { status: 'validated' } } });
const store = { backend: 'r2', rawGet: async (k) => objects.has(k) ? Buffer.from(objects.get(k)) : null, rawPut: async (k, v) => objects.set(k, Buffer.from(v)), withLease: async (_, fn) => { await fn(() => {}); return { busy: false }; } };
let includeGoblins = false;
let feedState = 'ok', sourceCalls = 0, lastForce = null, holdNextRecord = false, heldRecordReady, releaseHeldRecord;
const referenceEvents = () => ['draftkings', 'fanduel', 'betmgm'].map((book) => ({ id: 'e1', home_team: 'Los Angeles Lakers', away_team: 'Golden State Warriors', commence_time: game.start_utc,
  bookmakers: [{ key: book, markets: players.flatMap((p) => (includeGoblins ? [15.5,10.5] : [15.5]).map((threshold) => ({ key: 'player_points', period: null, line_type: 'main', last_update: new Date(serverNow).toISOString(), outcomes: [
    { name: 'Over', description: p.name, point: threshold, price: threshold === 10.5 ? -600 : -400 }, { name: 'Under', description: p.name, point: threshold, price: threshold === 10.5 ? 500 : 300 },
  ] }))) }] }));
const sources = async (args = {}) => { sourceCalls++; lastForce = !!args.force; return {
  lines: { goblin_lines: includeGoblins ? players.map(p => ({ event_id: 'e1', home_team: 'Los Angeles Lakers', away_team: 'Golden State Warriors', start_utc: game.start_utc, player_name: p.name, stat: 'points', side: 'over', threshold: 10.5, offer_type: 'goblin', observed_utc: at })) : [], state: feedState, provider: 'Fixture PropLine', message: feedState === 'ok' ? null : 'Fixture feed unavailable', lines: players.map((p) => ({ event_id: 'e1', home_team: 'Los Angeles Lakers', away_team: 'Golden State Warriors', start_utc: game.start_utc, player_name: p.name, stat: 'points', side: 'over', threshold: 15.5, observed_utc: at })) },
  reference: { state: 'ok', quotes: normalizeNBAQuotes(referenceEvents(), serverNow), raw_events: referenceEvents() },
  lineups: { state: 'ok', observed_utc: at, teams: ['lal', 'gs'].map(team => ({
    event_id: 'e1', team, updated_utc: at,
    players: players.filter(p => p.team === team).map(p => ({ name: p.name.toLowerCase(), role: p.name === 'Fixture Out' ? 'inactive' : 'starter' })),
  })) },
  injuries: { state: 'ok', observed_utc: at, reports: [{ name: 'Fixture Out', team: 'lal', status: 'Out', detail: 'Fixture injury', report_utc: at }] },
}; };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.status = (s) => { res.statusCode = s; return res; }; res.json = (b) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); };
  res.send = (b) => res.end(b);
  if (url.pathname === '/api/auth/me') {
    req.headers['x-forwarded-proto'] = 'http';
    if (req.method === 'POST') { let body = ''; for await (const chunk of req) body += chunk; req.body = body; }
    req.query = Object.fromEntries(url.searchParams);
    if (req.query.sports === 'props-record' && !req.query.download) {
      const send = res.json;
      res.json = (body) => {
        if (!holdNextRecord) return send(body);
        holdNextRecord = false; heldRecordReady();
        return new Promise((done) => { releaseHeldRecord = () => { res.setHeader('X-Fixture-Stale', '1'); send(body); done(); }; });
      };
    }
    if (req.query.sports) return handleSportsRequest(req, res, { store, now: () => serverNow, env: { PRIVATE_DATA_ENABLED: '1', ...(pressOnly ? {} : { SPORTS_REFRESH_ONLY: '0' }) }, getSession: async () => ({ sub: 'fixture-owner', tr: true, tp: true }), loadPropSources: sources });
    return res.json({ enabled: true, authed: true, trackRecord: true, topPicks: true, user: { name: 'Fixture Owner' } });
  }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/data/')) return res.json({});
  if (url.pathname.startsWith('/_vercel/')) return res.end('');
  const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!path.startsWith(root + sep)) { res.statusCode = 404; return res.end(); }
  try { res.setHeader('Content-Type', ({ '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' })[extname(path)] || 'application/octet-stream'); res.end(await readFile(path)); }
  catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const output = process.env.QA_OUTPUT || resolve(tmpdir(), 'stonks-sports-props'); await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } }), page = await context.newPage(), errors = [];
    await page.clock.install({ time: now });
    await page.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
    page.on('pageerror', (e) => errors.push(e.message));
    let rankingRequests = 0;
    page.on('request', r => { if (new URL(r.url()).searchParams.get('sports') === 'best-bets') rankingRequests++; });
    await page.goto(base + '/?tab=sports-nba');
    const pane = page.locator('#sports-nba-root');
    await pane.locator('.sp-prop').nth(1).waitFor();
    assert.equal(await pane.locator('.sp-prop').count(), 2);
    const cards = pane.locator('.nb-cards [data-nb-quote]');
    const quotes = locator => locator.evaluateAll(nodes => nodes.map(n => [n.dataset.spPlayer,n.dataset.nbStat,n.dataset.nbSide,n.dataset.nbQuote]));
    const top = await quotes(cards);
    assert.equal(top.length, 2, 'only two ranked players are available');
    assert.equal(rankingRequests, 0, 'opening Games does not start a rankings refresh');
    assert.match(await pane.locator('.nb-board-title').innerText(), /Top ranked props/);
    await pane.locator('.nb-board').screenshot({path:resolve(output,'ranked-cards-' + width + '.png')});
    await pane.locator('[data-sp-view="best-bets"]').click();
    const rankedRows = pane.locator('[data-sp-bb-group="player"] [data-nb-quote]');
    await rankedRows.first().waitFor();
    assert.deepEqual(await quotes(rankedRows), top,'the same ranked players, stats, sides and lines appear on both tabs');
    await pane.locator('[data-sp-view="games"]').click();
    await cards.first().click();
    await pane.locator('[data-nb-line]').waitFor();
    assert.equal(await pane.locator('[data-nb-line]').inputValue(),top[0][3]);
    await pane.locator('[data-sp-close="player"]').click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'NBA game board fits the viewport');
    assert.ok(!(await pane.locator('.sp-props').innerText()).includes('Fixture Out\nMore'), 'Out player excluded');
    await pane.locator('.sp-prop details summary').first().click();
    assert.match(await pane.locator('.sp-prop').first().innerText(), /Workload & rest/);
    assert.match(await pane.locator('.sp-prop').first().innerText(), /Team efficiency/);
    assert.match(await pane.locator('.sp-prop').first().innerText(), /per 100 estimated possessions/);
    assert.match(await pane.locator('.sp-prop').first().innerText(), /Game pace/);
    assert.match(await pane.locator('.sp-prop').first().innerText(), /Sportsbook comparison/);
    assert.match(await pane.locator('.sp-prop').first().innerText(), /Minutes & role scenario/);
    await pane.locator('.sp-prop').first().screenshot({ path: resolve(output, 'team-context-' + width + '.png') });
    await pane.getByRole('button', { name: 'Rebounds & assists' }).click();
    await pane.getByRole('heading', { name: 'Rebounds & assists picker' }).waitFor();
    assert.match(await pane.locator('[data-sp-slate="opportunity_today"]').innerText(), /Pass\./);
    assert.equal(await pane.locator('.sp-prop').count(), 0, 'focused picker hides general props');
    await pane.getByRole('button', { name: 'All props' }).click();
    await pane.locator('.sp-prop').nth(1).waitFor();
    const pairCard = pane.locator('[data-sp-pair-game]');
    assert.equal(await pane.locator('[data-sp-slate="today"] .sp-slate-prop').count(), 2);
    assert.match(await pane.locator('[data-sp-slate="today"]').innerText(), /Best two-player pair across the slate/);
    await pairCard.locator('[data-sp-nba-payout]').fill('3');
    await pairCard.locator('[data-sp-nba-evaluate]').click();
    await pairCard.getByText('Experimental screen passes', { exact: true }).waitFor();
    if (width === 1440) { await pairCard.locator('[data-sp-nba-save]').click(); await pairCard.getByText('Paper pair saved at 3×. Its original players, line and entered payout stay fixed.', { exact: true }).waitFor(); }
    await pairCard.locator('[data-sp-nba-payout]').fill('1.5');
    await pairCard.locator('[data-sp-nba-evaluate]').click();
    await pairCard.getByText('Pass · no verified edge', { exact: true }).waitFor();
    const researchDownload = page.waitForEvent('download'); await pairCard.locator('[data-sp-nba-export]').click();
    const researchFile = await (await researchDownload).path();
    const research = JSON.parse(gunzipSync(await readFile(researchFile)));
    assert.equal(research.format, 'nba-research-export-1'); assert.ok(research.research.points[0].candidates.length >= 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'no horizontal page overflow');
    await page.screenshot({ path: resolve(output, 'picks-' + width + '.png'), fullPage: true });
    assert.ok(await pane.locator('.sp-be-tag').count() > 0, 'picks show the 57.7% break-even tag beside the books\u2019 chance');
    await pane.locator('[data-sp-prop-add]').first().click();
    const draft = await page.evaluate(() => JSON.parse(sessionStorage.getItem('stonks-sports-draft-v1')));
    assert.equal(draft.legs.length, 1); assert.equal(draft.legs[0].threshold, 15.5); assert.equal(draft.legs[0].probability, null);
    await pane.locator('[data-sp-view="record"]').first().click();
    await pane.locator('.sp-prop-record').waitFor();
    assert.match(await pane.locator('.sp-prop-record').innerText(), /Pending/);
    const original = JSON.parse(objects.get(sportsKey('prop-record', { sport: 'nba', season: 2026 })));
    assert.equal(original.picks.length, 2);
    assert.ok(original.picks.every((p) => p.model.team_context.efficiency.applied), 'record preserves the ratings and applied adjustment');
    const held = new Promise((done) => { heldRecordReady = done; });
    holdNextRecord = true;
    await pane.locator('[data-sp-record-refresh]').click(); await held;
    put('games', { games: [{ ...game, status: 'final' }] }, { season: 2026 });
    put('player-games', { rows: original.picks.map((p, i) => ({ player_id: p.player_id, game_id: game.game_id, played: true, stats: { points: i ? 5 : 25 } })) }, { season: 2026 });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await pane.getByText('Bust', { exact: true }).waitFor();
    const staleResponse = page.waitForResponse((r) => r.headers()['x-fixture-stale'] === '1');
    releaseHeldRecord(); await (await staleResponse).finished(); await page.waitForTimeout(100);
    assert.match(await pane.locator('.sp-prop-record').innerText(), /50\.0%/);
    assert.match(await pane.locator('.sp-prop-record').innerText(), /95% range\s*9\.4–90\.5%/, 'win rate shows its Wilson range');
    assert.match(await pane.locator('.sp-prop-record').innerText(), /Break-even\s*57\.7% · not proven[\s\S]*the win rate a 2-pick power play at 3x needs/, 'and the break-even with its verdict');
    assert.match(await pane.locator('.sp-prop-record').innerText(), /Results by what the books said[\s\S]*3\+ books[\s\S]*Books repricing after PrizePicks/, 'the record splits by what the books said at issue');
    assert.match(await pane.locator('.sp-nba-research').innerText(), /Books\u2019 closing chance on our saved lines[\s\S]*Last pregame pair \(books priced\)/, 'the research block shows the closing chance and the last pregame pair');
    assert.equal(await pane.getByText('Bust', { exact: true }).count(), 1, 'a slower pending response cannot overwrite the newer settled results');
    const smallDownload = page.waitForEvent('download');
    await pane.locator('[data-sp-record-export]').click();
    const small = await smallDownload;
    assert.equal(JSON.parse(await readFile(await small.path(), 'utf8')).records.length, 2);
    await page.screenshot({ path: resolve(output, 'record-' + width + '.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await context.close();
    // Restore the fixture before the second viewport; issued pair stays put.
    put('games', { games: [game] }, { season: 2026 }); put('player-games', { rows }, { season: 2026 });
  }
  const context = await browser.newContext(), page = await context.newPage();
  await page.clock.install({ time: now });
  await page.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
  await page.goto(base + '/?tab=sports-nba'); await page.locator('.sp-prop').first().waitFor();
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }));
  const beforeHidden = sourceCalls;
  await page.clock.fastForward(121000);
  assert.equal(sourceCalls, beforeHidden, 'hidden page stops line polling');
  serverNow = now + 121000;
  // Since 2026-12-22 the page serves the saved board (lib/sports/saved-board.mjs):
  // the first open built and saved it, so the next look reads that copy and
  // no feed. Only the Refresh button reads the feeds again.
  const served = page.waitForResponse((r) => r.url().includes('sports=props') && !r.url().includes('refresh=1'));
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
  await served;
  if (savedUi) await page.locator('[data-sp-saved]').filter({ hasText: /Board from the last refresh at 10:00/ }).waitFor();
  assert.equal(sourceCalls, beforeHidden, 'returning to a hidden tab serves the saved board, no feed read');
  // The refresh button shows it is working, forces a feed re-read and says when it finished.
  const beforeManual = sourceCalls, refreshBtn = page.locator('[data-sp-props-refresh]');
  await refreshBtn.click();
  await page.locator('.sp-props-status').getByRole('status').filter({ hasText: /Refreshed at/ }).waitFor();
  assert.ok(sourceCalls > beforeManual && lastForce === true, 'refresh button forces a feed re-read');
  assert.equal(await page.locator('[data-sp-props-refresh]').innerText(), 'Refresh lines & injuries');
  assert.equal(await page.locator('[data-sp-saved]').count(), 0, 'a refreshed board is the live one');
  // The next poll serves the board that refresh saved, without a feed read.
  // A failed poll must retain readable, disabled old analysis.
  const beforeAuto = sourceCalls;
  serverNow = now + 241000;
  await page.clock.fastForward(120000);
  if (savedUi) {
    await page.locator('[data-sp-saved]').filter({ hasText: /Board from the last refresh at 10:02:01 AM \(2 min ago\)/ }).waitFor();
    assert.equal(sourceCalls, beforeAuto, 'an automatic poll never forces a feed read');
  } else {
    // An older page still forces its NBA poll: the server reads the feeds.
    await page.waitForFunction(() => document.querySelector('.sp-props-status')?.textContent.includes('10:04'));
    assert.ok(sourceCalls > beforeAuto && lastForce, 'an older page forces its automatic poll');
  }
  await page.route('**/api/auth/me?**sports=props&**', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Fixture refresh failure"}' }));
  // A served board is looked at again two minutes later (a live one sooner).
  await page.clock.fastForward(savedUi ? 121000 : 61000);
  await page.locator('.sp-props-status').filter({ hasText: 'Refresh failed. Previous analysis' }).waitFor();
  assert.equal(await page.locator('.sp-prop').count(), 2, 'expired analysis remains readable');
  assert.ok(await page.locator('[data-sp-prop-add]').first().isDisabled());
  assert.ok(await page.locator('[data-sp-nba-evaluate]').isDisabled());
  assert.ok(await page.locator('[data-sp-slate-add="today"]').isDisabled());
  await page.unroute('**/api/auth/me?**sports=props&**');
  serverNow = now; feedState = 'rate_limited';
  await page.goto(base + '/?tab=sports-nba'); await page.getByText('Fixture feed unavailable').first().waitFor();
  assert.equal(await page.locator('.sp-prop').count(), 0, 'outage never displays cached recommendations');
  assert.equal(JSON.parse(objects.get(sportsKey('prop-record', { sport: 'nba', season: 2026 }))).picks.length, 2, 'outage does not erase record');
  await context.close();
  // Cross-game slate rendering and Add both preserve each game's identity.
  feedState = 'ok'; serverNow = now;
  const crossContext = await browser.newContext(), crossPage = await crossContext.newPage();
  await crossPage.clock.install({ time: now });
  const otherGame = { ...game, game_id: 'g2', home_team: 'chi', away_team: 'bos', start_utc: '2026-12-10T23:30Z' };
  await crossPage.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.fulfill({ body: '' });
    if (!['board', 'props'].includes(url.searchParams.get('sports'))) return route.continue();
    const response = await route.fetch(), body = await response.json();
    if (url.searchParams.get('sports') === 'board') body.games.push({ ...otherGame, day: 'today' });
    else {
      const S = body.slates.find((s) => s.day === 'today');
      S.picks[1] = { ...S.picks[1], game_id: 'g2', team: 'chi', opponent: 'bos', player_id: 'cross-player', player_name: 'Fixture Cross Game', start_utc: otherGame.start_utc, game_start_utc: otherGame.start_utc };
      S.pair = { ...S.pair, method: 'independent_games', low: 0.6, high: 0.6 };
      // An unrelated per-game expiry must not disable this fresh slate.
      body.expires_utc = new Date(now - 1).toISOString();
    }
    return route.fulfill({ response, json: body });
  });
  await crossPage.goto(base + '/?tab=sports-nba');
  const crossSlate = crossPage.locator('[data-sp-slate="today"]');
  await crossSlate.getByText(/Different games; assumes independent outcomes/).waitFor();
  await crossSlate.locator('[data-sp-slate-add]').click();
  const crossDraft = await crossPage.evaluate(() => JSON.parse(sessionStorage.getItem('stonks-sports-draft-v1')));
  assert.deepEqual(crossDraft.legs.map((p) => p.game_id), ['g1', 'g2']);
  assert.deepEqual(crossDraft.legs.map((p) => p.threshold), [15.5, 15.5]);
  assert.equal(crossDraft.legs[1].game_start_utc, otherGame.start_utc);
  await crossSlate.locator('[data-sp-slate-add]').click();
  assert.equal((await crossPage.evaluate(() => JSON.parse(sessionStorage.getItem('stonks-sports-draft-v1')))).legs.length, 2, 'duplicate pair adds neither leg');
  await crossContext.close();
  // Real UI + HTTP flow: Goblin/standard/mixed comparisons, actual payouts,
  // owner-private persistence, re-ranking, and Builder payout invalidation.
  includeGoblins = true;
  for (const width of [1440,390]) {
    // Each viewport starts with no previously confirmed payouts.
    for (const key of objects.keys()) if (key.includes('/nba/payouts/')) objects.delete(key);
    const ctx = await browser.newContext({ viewport: { width, height: 1000 } }), pg = await ctx.newPage(), errors = [];
    await pg.clock.install({ time: now });
    await pg.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
    pg.on('pageerror', e => errors.push(e.message));
    await pg.goto(base + '/?tab=sports-nba');
    const slate = pg.locator('[data-sp-slate="today"]');
    await slate.locator('.sp-slate-prop').nth(1).waitFor();
    assert.equal(await slate.locator('.sp-slate-prop').filter({ hasText: 'Goblin' }).count(),2);
    assert.match(await slate.innerText(), /Payout needed/);
    await slate.locator(':scope > [data-sp-slate-check] input').fill('1.3');
    await slate.locator(':scope > [data-sp-slate-check] button').click();
    await pg.waitForFunction(() => document.querySelector('[data-sp-slate="today"] > [data-sp-slate-check] [data-sp-slate-ev]')?.textContent.includes('Expected net per $1'));
    assert.match(await slate.locator(':scope > [data-sp-slate-check] [data-sp-slate-ev]').innerText(), /−\$/);
    const more = slate.locator(':scope > details').filter({ has: pg.locator('summary', { hasText: /Compare more pairs/ }) });
    await more.locator(':scope > summary').click();
    const standard = more.locator('[data-sp-slate-alternative]').filter({ hasText: /Standard/ }).filter({ hasNotText: /Goblin/ }).first();
    const beforePayout = sourceCalls;
    // Exercise the production 202 continuation with a real payout response.
    let pendingBoard, polls = 0;
    await pg.route('**/api/auth/me?sports=nba-slate-payout', async route => {
      const response = await route.fetch();
      pendingBoard = await response.json();
      assert.ok(pendingBoard.board && pendingBoard.quote);
      await route.fulfill({status:202,json:{schema_version:1, ticket:'fixture', retry_ms:3000}});
    }, {times:1});
    await pg.route('**/api/auth/me?sports=refresh-result&ticket=fixture', async route => {
      polls++;
      await route.fulfill({status:200,json:pendingBoard});
    }, {times:1});
    await standard.locator('input').fill('3'); await standard.locator('[data-sp-slate-check-payout]').click();
    await slate.getByRole('heading', { name: 'Best value among checked pairs' }).waitFor();
    assert.equal(polls, 1);
    assert.equal(sourceCalls, beforePayout + 1, 'one provider read for validation and the updated board');
    assert.equal(await slate.locator('.sp-slate-prop').filter({ hasText: 'Standard' }).count(),2, 'lower hit chance wins at the better payout');
    await more.locator(':scope > summary').click();
    const goblin = more.locator('[data-sp-slate-alternative]').filter({ hasText: /Goblin/ }).filter({ hasNotText: /Standard/ }).first();
    await goblin.locator('input').fill('2.5'); await goblin.locator('[data-sp-slate-check-payout]').click();
    await pg.waitForFunction(() => [...document.querySelectorAll('[data-sp-slate="today"] .sp-slate-prop')].filter(e => e.textContent.includes('Goblin')).length === 2);
    assert.match(await slate.innerText(), /Best value among checked pairs/);
    // The full offer search allows comparison outside the short list.
    const custom = slate.locator(':scope > details').filter({ has: pg.locator('summary', { hasText: 'Compare your own two-player pair' }) });
    await custom.locator(':scope > summary').click();
    for (const [i, name] of ['Fixture One','Fixture Two'].entries()) {
      await custom.locator('[data-sp-slate-search="today-' + i + '"]').fill(name);
      const select = custom.locator('[data-sp-slate-offer="today-' + i + '"]');
      const option = select.locator('option').filter({ hasText: 'Standard' }).first();
      await select.selectOption(await option.getAttribute('value'));
    }
    await custom.locator('[data-sp-slate-custom-payout]').fill('1.2');
    const firstSelect = custom.locator('[data-sp-slate-offer="today-0"]'), originalSelection = await firstSelect.inputValue();
    await firstSelect.selectOption(await firstSelect.locator('option').filter({ hasText: 'Goblin' }).first().getAttribute('value'));
    assert.equal(await custom.locator('[data-sp-slate-custom-payout]').inputValue(), '', 'a different custom pair must not inherit the entered payout');
    await firstSelect.selectOption(originalSelection);
    await custom.locator('[data-sp-slate-custom-payout]').fill('1.2');
    await custom.locator('[data-sp-slate-custom-check]').click();
    await pg.waitForFunction(() => document.querySelector('[data-sp-slate="today"]')?.textContent.includes('2 pairs have current app payouts'));
    assert.equal(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await custom.locator(':scope > summary').click();
    await pg.screenshot({ path: resolve(output, 'goblin-ev-' + width + '.png'), fullPage: true });
    await slate.locator(':scope > [data-sp-slate-add]').click();
    const copied = await pg.evaluate(() => JSON.parse(sessionStorage.getItem('stonks-sports-draft-v1')));
    assert.equal(copied.payouts[2],2.5); assert.ok(copied.payout_quote); assert.ok(copied.legs.every(l => l.offer_type === 'goblin' && l.probability_source === 'book'));
    const savedEntry = await pg.evaluate(async d => {
      const r = await fetch('/api/auth/me?sports=save-entry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      return { status: r.status, body: await r.json() };
    }, copied);
    assert.equal(savedEntry.status, 200, JSON.stringify(savedEntry.body));
    const journal = JSON.parse(objects.get(sportsKey('journal')));
    assert.ok(journal.events.at(-1).entry.legs.every(l => l.offer_type === 'goblin'));
    assert.equal(journal.events.at(-1).entry.payouts[2], 2.5);
    const observations = objects.get(sportsKey('observations'));
    assert.ok(!observations || JSON.parse(observations).observations.every(o => o.threshold !== 10.5), 'Goblins do not appear as standard-line movement');
    await pg.goto(base + '/?tab=sports-pick-builder');
    await pg.locator('[data-sp-leg-line]').first().fill('11.5');
    assert.deepEqual(await pg.evaluate(() => JSON.parse(sessionStorage.getItem('stonks-sports-draft-v1')).payouts), {});
    assert.equal(await pg.locator('[data-sp-payout="2"]').inputValue(), '');
    // Restoring a saved draft after the confirmation deadline clears its payout.
    await pg.evaluate(d => sessionStorage.setItem('stonks-sports-draft-v1',JSON.stringify(d)), copied);
    await pg.clock.setSystemTime(now + 300001); await pg.reload();
    assert.equal(await pg.locator('[data-sp-payout="2"]').inputValue(), '');
    const history = JSON.parse(objects.get(sportsKey('prop-record', { sport: 'nba', season: 2026 })));
    assert.ok(history.picks.every(p => p.threshold === 15.5), 'standard accuracy record keeps standard lines');
    assert.deepEqual(errors, []); await ctx.close();
  }
  includeGoblins = false;
  // Refresh only (2026-12-24): opening the page builds nothing on the server;
  // Refresh does, and hours later the saved board shows with nothing to add.
  {
    pressOnly = true; serverNow = now; feedState = 'ok';
    for (const key of objects.keys()) if (key.includes('/nba/payouts/')) objects.delete(key);
    objects.delete(sportsKey('props-board', { sport: 'nba' }));
    for (const width of [1440, 390]) {
      serverNow = now;
      const ctx = await browser.newContext({ viewport: { width, height: 1000 } }), pg = await ctx.newPage(), errors = [];
      await pg.clock.install({ time: now });
      await pg.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
      pg.on('pageerror', (e) => errors.push(e.message));
      const before = sourceCalls;
      await pg.goto(base + '/?tab=sports-nba');
      const pane = pg.locator('#sports-nba-root');
      if (width === 1440) {
        await pane.locator('.sp-props-status').filter({ hasText: /No saved board yet\./ }).waitFor();
        if (pressUi) assert.equal(await pane.locator('[data-sp-needs-refresh]').count(), 1);
        assert.equal(await pane.locator('.sp-prop').count(), 0);
        await pg.clock.fastForward(121000); await pg.waitForTimeout(200);
        assert.equal(sourceCalls, before, 'neither the open nor the next poll builds a board');
        await pg.screenshot({ path: resolve(output, 'needs-refresh-' + width + '.png'), fullPage: true });
        await pane.locator('[data-sp-props-refresh]').click();
        await pane.locator('.sp-prop').nth(1).waitFor();
        assert.ok(sourceCalls > before && lastForce, 'Refresh builds one');
      }
      const built = sourceCalls;
      serverNow = now + 3 * 3600000; await pg.clock.setSystemTime(serverNow); await pg.reload();
      await pane.locator('.sp-prop').nth(1).waitFor();
      assert.equal(sourceCalls, built, 'three hours later the open page still builds nothing');
      if (pressUi) await pane.locator('[data-sp-saved]').filter({ hasText: /3 hours ago\)\. Refresh lines & injuries reads the feeds now\. Lines, injuries and lineups may have changed since, so adding a pick waits for a refresh\./ }).waitFor();
      assert.ok(await pane.locator('[data-sp-prop-add]').first().isDisabled(), 'nothing on an old board can be added');
      assert.equal(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'no horizontal page overflow');
      await pg.screenshot({ path: resolve(output, 'old-board-' + width + '.png'), fullPage: true });
      assert.deepEqual(errors, []); await ctx.close();
    }
    pressOnly = false; serverNow = now;
  }
  // Complete browser download over multiple response-size-bounded pages.
  const recordKey = sportsKey('prop-record', { sport: 'nba', season: 2026 });
  const largeRecord = JSON.parse(objects.get(recordKey));
  for (let i = 0; i < 325; i++) largeRecord.picks.push({ ...largeRecord.picks[0], prop_id: 'archive-' + i, game_id: 'archive-' + i,
    issued_utc: new Date(now - 86400000 - i * 1000).toISOString(), evidence: [{ label: 'Frozen research', text: 'archived analysis '.repeat(1000) }] });
  assert.ok(JSON.stringify(largeRecord).length > 4500000);
  objects.set(recordKey, JSON.stringify(largeRecord)); feedState = 'ok';
  const exportContext = await browser.newContext(), exportPage = await exportContext.newPage();
  await exportPage.clock.install({ time: now });
  await exportPage.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
  const exportRequests = []; let downloadCount = 0;
  exportPage.on('request', (r) => { if (r.url().includes('download=1')) exportRequests.push(r.url()); });
  exportPage.on('download', () => { downloadCount++; });
  await exportPage.goto(base + '/?tab=sports-nba');
  await exportPage.locator('#sports-nba-root [data-sp-view="record"]').first().click();
  const exportButton = exportPage.locator('#sports-nba-root [data-sp-record-export]');
  await exportButton.waitFor();
  const fullDownload = exportPage.waitForEvent('download'); await exportButton.click();
  const downloaded = await fullDownload;
  const json = JSON.parse(await readFile(await downloaded.path(), 'utf8'));
  assert.equal(json.records.length, 327); assert.equal(new Set(json.records.map((p) => p.prop_id)).size, 327);
  assert.ok(exportRequests.length > 1, 'large research files are assembled from multiple bounded server replies');
  assert.equal(json.records.find((p) => p.prop_id === 'archive-324').evidence[0].text.length, 18000);
  assert.equal(downloaded.suggestedFilename(), 'nba-prop-record.json');
  await exportPage.route('**/api/auth/me?*', (route) => {
    const q = new URL(route.request().url()).searchParams;
    return q.get('download') === '1' && Number(q.get('offset')) > 0
      ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'The prop record changed while downloading. Please retry the download.' }) }) : route.continue();
  });
  await exportButton.click();
  await exportPage.locator('#sports-nba-root [role="alert"]').filter({ hasText: 'changed while downloading' }).waitFor();
  assert.equal(downloadCount, 1, 'failed multi-page export never downloads a partial dataset');
  assert.ok(await exportButton.isEnabled()); await exportContext.close();
  console.log('Sports prop browser passed: picks, mobile layout, builder, settled-result races, complete large downloads, snapshot failures, hidden-tab resume and feed outages. Screenshots: ' + output);
} finally { await browser.close(); await new Promise((r) => server.close(r)); }
