// Real browser over the committed app: the NFL props board picked by the
// sportsbooks' prices, its "No edge" banner and badge, and the record's
// rule-set and books'-chance tables (2026-11-30). Offline made-up data.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { propEdge } from '../lib/sports/prop-record.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { normalizeQuotes } from '../lib/sports/nba-market.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(new URL('../sports/public/', import.meta.url).pathname), now = Date.parse('2026-11-05T18:00Z'), at = new Date(now).toISOString();
const game = { sport: 'nfl', game_id: 'g', season: 2026, season_type: 'REG', week: 10, status: 'scheduled', local_date: '2026-11-05', start_utc: '2026-11-05T23:00Z', home_team: 'la', away_team: 'sea' };
const HOME = 'Los Angeles Rams', AWAY = 'Seattle Seahawks';
const players = ['One', 'Two'].map((name, i) => ({ sport: 'nfl', player_id: 'p' + i, name: 'Test ' + name, position: 'WR', team: i === 0 ? 'la' : 'sea', status: 'ACT', provider_ids: { espn: String(i + 1) } }));
const rows = players.flatMap((p) => Array.from({ length: 20 }, (_, i) => ({ sport: 'nfl', season: 2026, player_id: p.player_id, game_id: 'old-' + i,
  date: new Date(now - (20 - i) * 86400000).toISOString().slice(0, 10), team: p.team, opponent: p.team === 'la' ? 'sea' : 'la', home: p.team === 'la', played: true, position: 'WR',
  stats: { receiving_yards: 40, targets: 6, receptions: 4 } })));
const line = (p, side) => ({ event_id: 'e1', player_name: p.name, stat: 'receiving_yards', side, threshold: 25.5, home_team: HOME, away_team: AWAY, start_utc: game.start_utc, observed_utc: at });
const outcomes = (p, over, under) => [{ name: 'Over', description: p.name, point: 25.5, price: over }, { name: 'Under', description: p.name, point: 25.5, price: under }];
const events = ['draftkings', 'fanduel', 'betmgm'].map((book) => ({ id: 'e1', sport_key: 'football_nfl', home_team: HOME, away_team: AWAY, commence_time: game.start_utc,
  bookmakers: [{ key: book, last_update: at, markets: [{ key: 'player_reception_yds', period: null, line_type: 'main', last_update: at, outcomes: [...outcomes(players[0], -170, 145), ...outcomes(players[1], 120, -140)] }] }] }));
// A record of 3 older model-ranked picks and 1 newer book pick (all pending:
// the split tables and the label still show).
const old = (i) => ({ prop_id: 'old' + i, game_id: 'h' + i, player_id: 'p0', team: 'la', stat: 'receiving_yards', side: 'over', threshold: 25.5, slot: 1,
  rank_score: 60, rank_version: 'nfl-rank-old', basis: 'model', issued_utc: '2026-10-0' + (i + 1) + 'T18:00:00Z', observed_utc: '2026-10-0' + (i + 1) + 'T17:50:00Z', evidence: [{ label: 'History', text: 'cleared 7 of 10' }], model: { probability: 0.6 } });
const picks = [old(0), old(1), old(2),
  { ...old(3), prop_id: 'book1', rank_version: 'nfl-market-1', basis: 'market', issued_utc: '2026-11-01T18:00:00Z', market: { state: 'supported', low: 0.6, high: 0.62, book_count: 3 } }];
const objects = new Map();
const put = (kind, value, opts = {}) => objects.set(sportsKey(kind, { sport: 'nfl', ...opts }), JSON.stringify(value));
put('status', { state: 'ok', seasons: [2026], last_success_utc: at, latest_game_date: '2026-11-04' });
put('players', { players }); put('games', { games: [game] }, { season: 2026 }); put('player-games', { rows }, { season: 2026 });
put('prop-record', { schema_version: 1, sport: 'nfl', season: 2026, policy: 'first_pair_per_game', updated_utc: at, picks }, { season: 2026 });
const store = { backend: 'r2', rawGet: async (k) => objects.has(k) ? Buffer.from(objects.get(k)) : null, rawPut: async (k, v) => objects.set(k, String(v)), withLease: async (_, fn) => { await fn(() => {}); return { busy: false }; } };
let parts = null;
const sources = async (args = {}) => { parts = args.parts || null; return {
  lines: { state: 'ok', provider: 'Fixture PropLine', lines: players.flatMap((p) => [line(p, 'over'), line(p, 'under')]) },
  reference: { state: 'ok', quotes: normalizeQuotes(events, now, 'nfl') },
  injuries: { state: 'ok', observed_utc: at, reports: [] },
}; };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.status = (s) => { res.statusCode = s; return res; }; res.json = (b) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); };
  res.send = (b) => res.end(b);
  if (url.pathname === '/api/auth/me') {
    req.headers['x-forwarded-proto'] = 'http'; req.query = Object.fromEntries(url.searchParams);
    if (req.query.sports) return handleSportsRequest(req, res, { store, now: () => now, env: { PRIVATE_DATA_ENABLED: '1', SPORTS_REFRESH_ONLY: '0' }, getSession: async () => ({ sub: 'fixture-owner', tr: true, tp: true }), loadPropSources: sources });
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
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
let checks = 0; const ok = (v, m) => { assert.ok(v, m); checks++; };
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } }), page = await context.newPage(), errors = [];
    await page.clock.install({ time: now });
    await page.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(base + '/?tab=sports-nfl');
    const pane = page.locator('#page-pane-sports-nfl');
    await pane.locator('.sp-prop').first().waitFor({ timeout: 20000 });
    ok(JSON.stringify(parts) === JSON.stringify(['lines', 'injuries', 'reference']), 'the NFL board asks for book prices: ' + JSON.stringify(parts));
    ok(await pane.locator('.sp-prop').count() === 2, 'one book-priced pick per team');
    const saved = JSON.parse(objects.get(sportsKey('prop-record', { sport: 'nfl', season: 2026 }))).picks.filter((p) => p.game_id === 'g');
    ok(saved.length === 2 && saved.every((p) => p.rank_version === 'nfl-market-1' && p.market?.book_count >= 3), 'the board saves both book picks to the record under the new rules');
    ok(!/could not be saved/.test(await pane.innerText()), 'the record save worked');
    const edge = pane.locator('[data-sp-edge]').first();
    await edge.waitFor();
    ok(/No edge/.test(await edge.innerText()), 'the board opens with the No edge label');
    ok(await pane.locator('.sp-prop .sp-badge', { hasText: 'No edge' }).count() === 2, 'each pick carries a No edge badge');
    ok(/Books/.test(await pane.locator('.sp-prop .sp-prop-score').first().innerText()), 'the score is the books\' chance');
    ok(/^No edge\. [A-Z]/.test(await edge.innerText()), 'the label reads as a sentence');
    await page.screenshot({ path: resolve(process.env.QA_OUTPUT || '/tmp', 'nfl-book-picks-' + width + '.png'), fullPage: false });
    await pane.locator('[data-sp-view="record"]').first().click();

    const rec = pane.locator('.sp-prop-record'); await rec.waitFor();
    const text = await rec.innerText();
    ok(/No edge/.test(text), 'the record repeats the No edge label');
    ok(/Results by rule set/.test(text) && /Results by the books/.test(text), 'the record splits by rule set and by the books\' chance');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 1, 'no sideways scroll at ' + width + ' (' + overflow + 'px)');
    await page.screenshot({ path: resolve(process.env.QA_OUTPUT || '/tmp', 'nfl-book-board-' + width + '.png'), fullPage: false });
    ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
    await context.close();
  }
  // 60 decided picks, 48 won: ahead, never an edge (2026-12-29).
  {
    const edge = propEdge(Array.from({ length: 60 }, (_, i) => ({ issued_utc: '2026-11-01T00:00:00Z', rank_version: 'nfl-market-1', result: i < 48 ? 'win' : 'loss' })));
    const context = await browser.newContext({ viewport: { width: 390, height: 1000 } }), page = await context.newPage();
    await page.clock.install({ time: now });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.fulfill({ body: '' });
      if (url.searchParams.get('sports') !== 'props') return route.continue();
      const answer = await route.fetch(); return route.fulfill({ response: answer, json: { ...await answer.json(), edge } });
    });
    await page.goto(base + '/?tab=sports-nfl');
    const pane = page.locator('#page-pane-sports-nfl'), label = pane.locator('[data-sp-edge="ahead"]').first();
    await label.waitFor({ timeout: 20000 });
    ok(/^Ahead so far, not proven\. 48 of 60 /.test(await label.innerText()), 'a short good run reads as ahead: ' + (await label.innerText()).slice(0, 80));
    ok(await pane.locator('.sp-prop .sp-badge', { hasText: 'Not proven' }).count() === 2, 'each pick says the edge is not proven');
    await context.close();
  }
} finally { await browser.close(); server.close(); }
console.log('NFL book board browser passed (' + checks + ' checks).');
