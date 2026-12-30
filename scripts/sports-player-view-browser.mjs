// The optional card view of a Sports player page in a real browser, on the
// built Sports site (node sports/build.mjs first): off until the Owner turns it
// on, remembered on the device, all four sports, desktop and phone, dark and
// light. The NBA page (sports/nba.mjs) stays its sport's default, with a choice
// of its own and the switch outside its header.
// Records come from the shared fixtures through the real ingest and routes; the posted lines and book prices are made up here.
// Pictures go to QA_OUTPUT (default: a temp folder). Needs Playwright
// (PLAYWRIGHT_MODULE).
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
import { SPORTS_PREFIX } from '../lib/sports/store.mjs';
import { packRows, unpackRows } from '../lib/sports/rows.mjs';
import { statValue } from '../lib/sports/schema.mjs';
import { buildBookGrid } from '../lib/sports/book-grid.mjs';
import { NFLVERSE_URLS, NFL_SOURCE } from '../lib/sports/nflverse.mjs';
import { NBA_SOURCE, HOOPR_URLS } from '../lib/sports/hoopr.mjs';
import { MLB_SOURCE } from '../lib/sports/mlb-statsapi.mjs';
import { SOCCER_SOURCE } from '../lib/sports/espn-soccer.mjs';
import { GAMES, PLAYERS, WEEK_2025, WEEK_2026, SNAPS_2026, INJURIES_2026 } from './fixtures/sports-nfl.mjs';
import { SCHEDULE_2026, SCHEDULE_2027, BOX_2026, BOX_2027 } from './fixtures/sports-nba.mjs';
import { mlbFiles, socFiles } from './fixtures/sports-mlb-soccer.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(fileURLToPath(new URL('../sports/public/', import.meta.url)));
const now = new Date('2026-11-02T18:00:00Z'), started = Date.now(), fixtureNow = () => now.getTime() + (Date.now() - started);
process.env.PRIVATE_DATA_ENABLED = '1';
process.env.SESSION_SECRET = 'sports-player-view-fixture-only';

// ---- Records ---------------------------------------------------------------
const objects = new Map(), nflFiles = new Map([[NFLVERSE_URLS.games, GAMES], [NFLVERSE_URLS.players, PLAYERS], [NFLVERSE_URLS.weekly(2025), WEEK_2025],
  [NFLVERSE_URLS.weekly(2026), WEEK_2026.split('\n').filter((l) => !l.startsWith('00-0005,')).join('\n')], [NFLVERSE_URLS.snaps(2026), SNAPS_2026], [NFLVERSE_URLS.injuries(2026), INJURIES_2026]]);
const nbaFiles = new Map([[HOOPR_URLS.schedule(2025), SCHEDULE_2026], [HOOPR_URLS.schedule(2026), SCHEDULE_2027], [HOOPR_URLS.box(2025), BOX_2026], [HOOPR_URLS.box(2026), BOX_2027]]);
const memory = { rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
for (const [adapter, files] of [[NFL_SOURCE, nflFiles], [NBA_SOURCE, nbaFiles], [MLB_SOURCE, mlbFiles], [SOCCER_SOURCE, socFiles]]) {
  await ingestLeague({ adapter, store: memory, fetchText: async (u) => files.get(u) ?? null, now: Date.parse('2026-11-02T11:05:00Z') });
}
const read = (key) => JSON.parse(objects.get(SPORTS_PREFIX + key));
{
  // A made-up 2025 NFL season behind the fixture: twelve teams, seventeen weeks,
  // four positions, so the longer spans and the team ranks have something to
  // count. Kelce is Kansas City's tight end in it.
  const TEAMS = ['kc', 'buf', 'cin', 'dal', 'den', 'det', 'gb', 'hou', 'mia', 'min', 'phi', 'sf'], rows = [], games = [];
  const stat = { QB: (n) => ({ passing_yards: 180 + n * 9, completions: 16 + (n % 11), attempts: 28 + (n % 11), passing_tds: n % 4, interceptions: n % 2, rushing_yards: n % 23, carries: n % 5 }),
    RB: (n) => ({ rushing_yards: 40 + (n * 7) % 71, carries: 11 + (n % 9), rushing_tds: n % 2, receptions: n % 5, targets: (n % 5) + 1, receiving_yards: (n % 5) * 8 }),
    WR: (n) => ({ receptions: 3 + (n % 6), targets: 5 + (n % 8), receiving_yards: 35 + (n * 11) % 78, receiving_tds: n % 2 }), TE: (n) => ({ receptions: 2 + (n % 7), targets: 4 + (n % 8), receiving_yards: 20 + (n * 9) % 64, receiving_tds: (n % 3) === 0 ? 1 : 0 }) };
  const zero = { completions: 0, attempts: 0, passing_yards: 0, passing_tds: 0, interceptions: 0, carries: 0, rushing_yards: 0, rushing_tds: 0, receptions: 0, targets: 0, receiving_yards: 0, receiving_tds: 0 };
  for (let week = 1; week <= 17; week++) for (let k = 0; k < 6; k++) {
    // Round robin: the first team stays, the others turn.
    const ring = TEAMS.slice(1), at = (x) => (x === 0 ? TEAMS[0] : ring[(x - 1 + week) % 11]), pair = [at(k), at(11 - k)];
    if (week % 2) pair.reverse();
    const date = new Date(Date.UTC(2025, 8, 14 + (week - 1) * 7)).toISOString().slice(0, 10), id = 'made-' + week + '-' + pair.join('-');
    games.push({ game_id: id, sport: 'nfl', season: 2025, season_type: 'REG', week, home_team: pair[0], away_team: pair[1], start_utc: date + 'T18:00:00Z', local_date: date, status: 'final', home_score: 17 + ((week * k) % 18), away_score: 13 + ((week + k * 5) % 20) });
    pair.forEach((team, side) => ['QB', 'RB', 'WR', 'TE'].forEach((position, p) => {
      const n = week * 5 + TEAMS.indexOf(team) * 3 + TEAMS.indexOf(pair[1 - side]) * 2 + p;
      rows.push({ sport: 'nfl', season: 2025, player_id: team === 'kc' && position === 'TE' ? '00-0003' : 'made-' + team + position, game_id: id, date, team, opponent: pair[1 - side], home: side === 0, played: true, starter: null, minutes: null, position, week, season_type: 'REG', dnp_reason: null, stats: { ...zero, ...stat[position](n) } });
    }));
  }
  const key = SPORTS_PREFIX + 'nfl/player-games/2025.json', rec = JSON.parse(objects.get(key)), kept = unpackRows(rec);
  objects.set(key, JSON.stringify({ ...rec, ...packRows(kept.concat(rows)) }));
  const gk = SPORTS_PREFIX + 'nfl/games/2025.json', g = JSON.parse(objects.get(gk));
  objects.set(gk, JSON.stringify({ ...g, games: g.games.concat(games) }));
}
store.rawGet = memory.rawGet;
store.get = async () => Buffer.from('{}');
store.backend = 'r2';
for (const m of ['put', 'del', 'rawPut', 'rawDel', 'publishGeneration']) store[m] = async () => { throw new Error('The card view attempted a store write: ' + m); };

// A made-up posted line for each stat of the players with games ahead.
const STATS = { nba: ['points', 'rebounds', 'assists', 'pra'], nfl: ['receptions', 'receiving_yards', 'rushing_yards', 'passing_yards'], mlb: ['hits', 'total_bases', 'pitcher_strikeouts', 'pitching_outs'], soccer: ['shots', 'shots_on_target', 'saves'] };
function slate(sport) {
  const keys = [...objects.keys()], games = keys.filter((k) => k.startsWith(SPORTS_PREFIX + sport + '/games/')).flatMap((k) => JSON.parse(objects.get(k)).games || []);
  const rows = keys.filter((k) => k.startsWith(SPORTS_PREFIX + sport + '/player-games/')).flatMap((k) => unpackRows(JSON.parse(objects.get(k)))).filter((r) => r.played).sort((a, b) => (a.date < b.date ? 1 : -1));
  const names = new Map((read(sport + '/players.json').players || []).map((p) => [String(p.player_id), p.name])), ahead = games.filter((g) => Date.parse(g.start_utc) > +now && Date.parse(g.start_utc) < +now + 9 * 864e5).sort((a, b) => (a.start_utc < b.start_utc ? -1 : 1));
  const seen = new Set(), out = [], used = [];
  for (const g of ahead) for (const t of [g.away_team, g.home_team]) {
    const mine = new Map();
    for (const r of rows) if (r.team === t && !mine.has(r.player_id)) mine.set(r.player_id, rows.filter((x) => x.player_id === r.player_id));
    for (const [id, list] of [...mine].slice(0, 6)) {
      if (seen.has(id)) continue;
      for (const s of STATS[sport]) {
        const v = list.slice(0, 10).map((r) => statValue(r, s)).filter(Number.isFinite);
        if (!v.length) continue;
        const line = Math.floor(v.reduce((a, b) => a + b, 0) / v.length) + 0.5;
        seen.add(id);
        if (!used.includes(g)) used.push(g);
        out.push({ id: [g.game_id, id, s, line, 'standard'].join('|'), g: g.game_id, start: g.start_utc, p: id, n: names.get(String(id)) || 'Player ' + id, t, o: t === g.home_team ? g.away_team : g.home_team, s, l: line, k: 'standard', av: {}, over: {}, under: {} });
      }
    }
  }
  return { rows: out, games: used.map((g) => ({ game_id: g.game_id, matchup: g.away_team + '@' + g.home_team, away_team: g.away_team, home_team: g.home_team, start_utc: g.start_utc, state: 'ok', lines: out.filter((r) => r.g === g.game_id).length })) };
}
const slates = Object.fromEntries(Object.keys(STATS).map((s) => [s, slate(s)]));
// Baseball has no game ahead in the fixture: the page without any posted line.
assert(slates.nfl.rows.length > 4 && slates.soccer.rows.length > 4 && !slates.mlb.rows.length, 'the made-up slates');
const wrongDay = [];
let slowBooks = null, slowLines = null;
const PRICES = [['draftkings', 0, -118, -112, 0.51], ['fanduel', 0, -125, -105, 0.54], ['betmgm', 1, 105, -135, 0.45], ['pinnacle', 0, -120, -102, 0.53], ['betrivers', 0, -150, 115, 0.58]];
function grid(sport, player) {
  return { state: 'ok', sport, updated_utc: '2026-11-02T17:37:00Z', since: '2026-10-03', note: '', players: slates[sport].rows.filter((r) => String(r.p) === String(player)).map((r) => ({ date: r.start.slice(0, 10), game_id: r.g, player_id: r.p, stat: r.s,
    ...buildBookGrid({ stat: r.s, sd: { sd: Math.max(1, r.l * 0.4), sd_source: 'model' }, prizepicks: { line: r.l },
      rows: PRICES.map(([book, d, over_price, under_price, over_no_vig]) => ({ book, line: r.l + d, over_price, under_price, over_no_vig, observed_utc: '2026-11-02T17:37:00Z', ...(book === 'betrivers' ? { not_seen: true } : {}) })) }) })) };
}

if (!(await readFile(resolve(root, 'app.js'), 'utf8').catch(() => '')).includes('stonks-sports-player-view')) {
  console.error('sports/public/ does not have the card view: run node sports/build.mjs first.');
  process.exit(1);
}

const fail = new Set(); // ops that answer 500
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1'), query = Object.fromEntries(url.searchParams);
  const json = (o, n = 200) => { res.statusCode = n; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ schema_version: 1, ...o })); };
  res.status = (n) => { res.statusCode = n; return res; }; res.json = (o) => json(o, res.statusCode);
  if (url.pathname === '/api/auth/me' || url.pathname.startsWith('/data/')) {
    if (url.pathname.startsWith('/data/')) query.data = url.pathname.slice(6);
    query.action = 'me'; req.query = query; req.headers['x-forwarded-proto'] = 'http';
    if (query.sports && fail.has(query.sports)) return json({ error: 'made-up failure' }, 500);
    const owner = String(req.headers.cookie || '').includes(SESSION_COOKIE);
    if (owner && query.sports === 'lines') { await slowLines; const s = slates[query.sport]; return json({ sport: query.sport, state: s.rows.length ? 'ok' : 'needs_refresh', generated_utc: '2026-11-02T17:37:00Z', saved: { age_minutes: 23 }, games: s.games, stats: STATS[query.sport], stat_order: STATS[query.sport], rows: s.rows, sources: { lines: 'ok' }, team_names: {} }); }
    // One stored day is asked for: the next game's date in New York.
    if (owner && query.sports === 'book-grid') {
      const mine = slates[query.sport].rows.find((r) => r.p === query.player), day = mine && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(mine.start));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(query.date || '') || (day && query.date !== day)) wrongDay.push(query.player + ' ' + query.date + ', not ' + day);
      await slowBooks;
      return json(grid(query.sport, query.player));
    }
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
const base = 'http://127.0.0.1:' + server.address().port, output = process.env.QA_OUTPUT || resolve(tmpdir(), 'stonks-sports-player-view');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
let checks = 0;
const ok = (v, m) => { assert(v, m); checks++; }, same = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

async function open({ width, theme, owner = true, saved = null, url }) {
  const phone = width < 500, context = await browser.newContext({ viewport: { width, height: 1000 }, ...(phone ? { hasTouch: true, isMobile: true } : {}) });
  if (owner) await context.addCookies([{ name: SESSION_COOKIE, value: await signSession({ site: 'sports', sub: 'fixture-owner', tr: true, tp: true }), url: base, httpOnly: true }]);
  const page = await context.newPage(), errors = [], ops = [];
  await page.clock.install({ time: now });
  await page.addInitScript(([t, v]) => { localStorage.setItem('stonks-theme', t); if (v && !localStorage.getItem('stonks-sports-player-view')) localStorage.setItem('stonks-sports-player-view', v); }, [theme, saved]);
  await page.route('**/*', (route) => (new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' })));
  page.on('pageerror', (e) => errors.push(e.stack));
  page.on('request', (r) => { const u = new URL(r.url()); if (u.searchParams.has('sports')) ops.push(u.searchParams.get('sports') + (u.searchParams.get('refresh') ? '+refresh' : '')); });
  await page.goto(base + url);
  await page.waitForFunction(() => document.body.hasAttribute('data-active-tab'));
  return { context, page, errors, ops };
}
// Nothing runs off its box, nothing covers its neighbour in the chart.
const layout = (page, sel) => page.evaluate((s) => {
  const box = document.querySelector(s), out = { page: document.documentElement.scrollWidth - innerWidth, cut: [], over: [] };
  const scrolls = (el) => el.closest('.sp-cv-strip, .sp-cv-stats, .sp-table-wrap, .sr-only, svg, select, thead');
  for (const el of box.querySelectorAll('*')) if (!scrolls(el) && el.clientWidth && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.cut.push(el.className + ':' + el.scrollWidth + '>' + el.clientWidth);
  const right = box.getBoundingClientRect().right;
  for (const el of box.querySelectorAll('button, p, td, h3, h4, b, small')) { const r = el.getBoundingClientRect(); if (!scrolls(el) && r.width && r.right > right + 1) out.cut.push('past the edge: ' + (el.className || el.tagName) + ' ' + el.textContent.slice(0, 30)); }
  // One line of players: a row on a phone, a column beside the page.
  const ends = [...box.querySelectorAll('.sp-cv-strip button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width).map((r) => Math.round(innerWidth < 1000 ? r.top : r.left));
  if (new Set(ends).size > 1) out.cut.push('the players are not in one line');
  const svg = box.querySelector('[data-sp-part="cv-chart"] svg'), rows = {};
  if (svg) {
    const frame = svg.getBoundingClientRect();
    for (const t of svg.querySelectorAll('text')) {
      const r = t.getBoundingClientRect();
      if (r.left < frame.left - 1 || r.right > frame.right + 1 || r.bottom > frame.bottom + 1 || r.top < frame.top - 1) out.over.push('outside the chart: ' + t.textContent);
      if (/sp-cv-rk|sp-ch-axis/.test(t.getAttribute('class'))) (rows[Math.round(r.top)] = rows[Math.round(r.top)] || []).push([r.left, r.right, t.textContent]);
    }
    for (const list of Object.values(rows)) { list.sort((a, b) => a[0] - b[0]); for (let i = 1; i < list.length; i++) if (list[i][0] < list[i - 1][1] - 0.5) out.over.push(list[i - 1][2] + ' on ' + list[i][2]); }
  }
  return out;
}, sel);
const clean = async (page, sel, what) => same(await layout(page, sel), { page: 0, cut: [], over: [] }, what + ': nothing cut off, nothing on top of something else');

const PEOPLE = { nba: '1966', nfl: '00-0003', mlb: '660271', soccer: '1003' };
try {
  // A signed-out visitor never gets the view, even with the choice saved.
  {
    const { page, context, errors, ops } = await open({ width: 1440, theme: 'dark', owner: false, saved: 'card', url: '/?tab=sports-nfl&player=00-0003' });
    await page.waitForTimeout(400);
    same(await page.locator('.sp-cv, [data-sp-pview], [data-sp-cv-open]').count(), 0, 'a visitor sees no card view');
    same(ops, [], 'a visitor sends no Sports request');
    same(errors, [], 'no page error for a visitor');
    await context.close();
  }
  // Card view chosen for the other sports never replaces the NBA page: it opens
  // as itself, its header holds no switch, and none of the card view's reads go
  // out. Chosen on NBA, it leaves the other sports' choice alone.
  for (const [width, theme] of [[1440, 'dark'], [390, 'light']]) {
    const { page, context, errors, ops } = await open({ width, theme, saved: 'card', url: '/?tab=sports-nba&player=1966' }), R = '#sports-nba-root ', at = 'NBA ' + width;
    await page.locator(R + '.nb-overview').waitFor();
    same([await page.locator('.sp-cv').count(), await page.locator(R + '.nb-workspace [data-sp-pview], ' + R + '.nb-head .sp-seg').count(), await page.locator(R + '.sp-cv-switch [data-sp-pview="classic"][aria-pressed="true"]').count()], [0, 0, 1], at + ': its own page opens, the switch outside it');
    await page.locator(R + '[data-sp-close="player"]').first().click();
    await page.locator(R + '[data-sp-view="players"]').first().click();
    await page.locator(R + '[data-sp-part="lead-body"] [data-sp-player]').first().waitFor();
    same(ops.filter((o) => /^(book-grid|teams|lines)$/.test(o)), [], at + ': no extra read');
    // The choice still opens the next NFL player in the card view.
    await page.locator('[data-page-tab="sports-nfl"]').click();
    await page.locator('#sports-nfl-root [data-sp-view="players"]').first().click();
    await page.locator('#sports-nfl-root [data-sp-part="lead-body"] [data-sp-player]').first().click();
    await page.locator('#sports-nfl-root .sp-cv .sp-pp-name').waitFor();
    // And back on NBA it is the NBA page again, until chosen there too.
    await page.locator('[data-page-tab="sports-nba"]').click();
    await page.locator(R + '[data-sp-part="lead-body"] [data-sp-player]').first().click();
    await page.locator(R + '.nb-overview').waitFor();
    same(await page.locator(R + '.sp-cv').count(), 0, at + ': its own page after an NFL card');
    await page.locator(R + '.sp-cv-switch [data-sp-pview="card"]').click();
    await page.locator(R + '.sp-cv .sp-pp-name').waitFor();
    await page.locator(R + '.sp-cv [data-sp-pview="classic"]').first().click();
    await page.locator(R + '.nb-overview').waitFor();
    same([await page.evaluate(() => [localStorage.getItem('stonks-sports-player-view'), localStorage.getItem('stonks-sports-player-view-nba')]), await page.locator(R + '.sp-cv').count(), errors], [['card', 'classic'], 0, []], at + ': each choice is kept apart');
    checks++;
    await context.close();
  }
  // The four sports side by side, each at its own sizes one after another.
  await Promise.all(Object.entries(PEOPLE).map(async ([lg, id]) => { for (const [width, theme] of [[1440, 'dark'], [1440, 'light'], [1100, 'light'], [390, 'dark'], [390, 'light']]) {
    const key = 'stonks-sports-player-view' + (lg === 'nba' ? '-nba' : ''), at = lg + ' ' + width + ' ' + theme, R = '#sports-' + lg + '-root ', V = R + '.sp-cv', full = width === 1440 && theme === 'dark' || width === 390 && theme === 'light';
    const { page, context, errors, ops } = await open({ width, theme, url: '/?tab=sports-' + lg + '&player=' + id });
    // Classic until asked, and Classic asks for nothing new.
    await page.locator(R + '[data-sp-ptab]').first().waitFor();
    same(await page.locator(V).count(), 0, at + ': the page opens in Classic');
    same(ops.filter((o) => /^(book-grid|teams)/.test(o)), [], at + ': Classic sends none of the card view’s reads');
    const name = (await page.locator(R + '.sp-pp-name').innerText()).trim();
    await page.locator(R + '[data-sp-pview="card"]').click();
    await page.locator(V + ' [data-sp-part="cv-chart"]').waitFor();
    await page.waitForFunction((s) => !/Loading/.test(document.querySelector(s).innerText), V);
    same(await page.evaluate((k) => [localStorage.getItem(k), document.activeElement.getAttribute('data-sp-pview')], key), ['card', 'card'], at + ': the choice is saved and the focus stays on the switch');
    same((await page.locator(V + ' .sp-pp-name').innerText()).trim(), name, at + ': same player');
    ok(!ops.some((o) => /refresh/.test(o)) && ops.every((o) => /^(status|board|props|lines|player|teams|book-grid)$/.test(o) || lg === 'nba' && o === 'line-history'), at + ': only saved reads: ' + ops.join(','));
    await clean(page, V, at);
    if (process.env.QA_PICTURES !== '0') await page.locator(V).screenshot({ path: resolve(output, `card-${lg}-${width}-${theme}.png`), animations: 'disabled' });
    if (full) {
      const part = (p) => page.locator(V + ' [data-sp-part="' + p + '"]'), bars = () => page.locator(V + ' .sp-bar').count();
      // Every span: the bars are the games it counts.
      for (const b of await page.locator(V + ' [data-sp-cv-win]:not([disabled])').elementHandles()) {
        const win = await b.getAttribute('data-sp-cv-win'), n = Number((await (await b.$('small')).innerText()).split('/')[1]);
        await page.locator(V + ' [data-sp-cv-win="' + win + '"]').click();
        same(await bars(), n, at + ': ' + win + ' draws its ' + n + ' games');
        await clean(page, V, at + ' span ' + win);
      }
      // Over and Under count the same games from both sides.
      const rate = async () => { const m = (await page.locator(V + ' [data-sp-cv-win][aria-pressed="true"]').innerText()).match(/(\d+)\/(\d+)/); return m && [Number(m[1]), Number(m[2])]; };
      const over = await rate();
      if (over) { await page.locator(V + ' [data-sp-cv-side="under"]').click(); const under = await rate(); same(over[0] + under[0], over[1], at + ': half lines have no ties'); await page.locator(V + ' [data-sp-cv-side="over"]').click(); }
      // A typed line, kept while typing, then a step.
      const field = page.locator(V + ' [data-sp-cv-line]');
      await field.fill('3.5');
      ok(await field.evaluate((el) => el === document.activeElement), at + ': the line box keeps the cursor');
      await part('cv-chart').filter({ hasText: 'Line 3.5' }).waitFor({ timeout: 5000 }); checks++;
      await page.locator(V + ' [data-sp-cv-step="1"]').click();
      same(await field.inputValue(), '4.5', at + ': plus moves the line by one');
      ok(await page.locator(V + ' [data-sp-cv-step="1"]').evaluate((el) => el === document.activeElement), at + ': the plus button keeps the focus');
      // Each stat, by keyboard.
      const stats = await page.locator(V + ' [data-sp-cv-none], ' + V + ' [data-sp-part="cv-stats"] [data-sp-cv-stat]').evaluateAll((l) => l.map((x) => x.getAttribute('data-sp-cv-stat')));
      ok(stats.length >= 3, at + ': stats to choose from');
      for (const st of stats.slice(0, 6)) {
        await page.locator(V + ' [data-sp-part="cv-stats"] [data-sp-cv-stat="' + st + '"]').focus();
        await page.keyboard.press('Enter');
        same(await page.locator(V + ' [data-sp-part="cv-stats"] [aria-pressed="true"]').getAttribute('data-sp-cv-stat'), st, at + ': ' + st + ' opens from the keyboard');
        await clean(page, V, at + ' stat ' + st);
      }
      // A bar explains itself on hover or tap.
      const box = await page.locator(V + ' [data-sp-part="cv-chart"] svg').boundingBox();
      await page.locator(V + ' [data-sp-part="cv-chart"] svg').scrollIntoViewIfNeeded();
      if (width < 500) await page.locator(V + ' [data-sp-part="cv-chart"] svg').tap({ position: { x: box.width / 2, y: box.height / 2 } }); else await page.locator(V + ' [data-sp-part="cv-chart"] svg').hover({ position: { x: box.width / 2, y: box.height / 2 } });
      await page.locator('.ch-tip').filter({ hasText: /202\d (vs|@)/ }).first().waitFor();
      checks++;
      // The right panel.
      for (const p of ['forecast', 'games', 'opponent']) { await page.locator(V + ' [data-sp-cv-panel="' + p + '"]').click(); await clean(page, V, at + ' panel ' + p); }
      for (const pick of ['opp', 'season']) {
        const sel = page.locator(V + ' select[data-sp-cv-' + pick + ']');
        if (!(await sel.count())) continue;
        const values = await sel.locator('option').evaluateAll((l) => l.map((o) => o.value));
        if (values.length > 1) { await sel.selectOption(values[values.length - 1]); await page.waitForFunction((s) => !/Loading/.test(document.querySelector(s).innerText), V + ' [data-sp-part="cv-side"]'); same(await sel.inputValue(), values[values.length - 1], at + ': ' + pick + ' picker'); await clean(page, V, at + ' ' + pick); }
      }
      // Another player from the strip: same view, no new page layout.
      const other = page.locator(V + ' [data-sp-part="cv-strip"] [data-sp-cv-player]:not([aria-current="true"])').first();
      if (await other.count()) {
        const next = await other.getAttribute('data-sp-cv-player');
        await other.click();
        await page.waitForFunction(([s, n]) => { const e = document.querySelector(s + ' [aria-current="true"]'); return e && e.getAttribute('data-sp-cv-player') === n && document.querySelector(s.replace(/ \[.*/, '') + ' .sp-pp-name'); }, [V + ' [data-sp-part="cv-strip"]', next]);
        ok(new URL(page.url()).searchParams.get('player') === next, at + ': the address names the open player');
        ok((await page.locator(V + ' .sp-pp-name').innerText()).trim() !== name, at + ': the strip opens the other player');
        await clean(page, V, at + ' second player');
      }
      // Kept after a reload, and Classic comes back with one click.
      await page.reload();
      await page.locator(V + ' .sp-pp-name').waitFor();
      await page.locator(R + '[data-sp-pview="classic"]').first().click();
      await page.locator(R + '[data-sp-ptab]').first().waitFor();
      same([await page.locator(V).count(), await page.evaluate((k) => localStorage.getItem(k), key)], [0, 'classic'], at + ': back to Classic');
      // From the games list: Player cards opens the first posted player.
      await page.locator(R + '[data-sp-close="player"]').first().click();
      const entry = page.locator(R + '[data-sp-cv-open]');
      await entry.click();
      if (slates[lg].rows.length) { await page.locator(V + ' .sp-pp-name').waitFor(); checks++; } else ok(/No posted lines|line/i.test(await page.locator(R + '[data-sp-part="cv-say"]').innerText()), at + ': says why nothing opened');
    }
    same(errors, [], at + ': no page error');
    await context.close();
  } }));
  // A failed read says so, does not ask again by itself, and Try again works.
  {
    fail.add('book-grid'); fail.add('teams');
    const { page, context, errors, ops } = await open({ width: 1440, theme: 'dark', saved: 'card', url: '/?tab=sports-nfl&player=00-0003' }), V = '#sports-nfl-root .sp-cv ';
    await page.locator(V + '[data-sp-part="cv-odds"] [data-sp-retry]').waitFor();
    await page.locator(V + '[data-sp-part="cv-side"] [data-sp-retry]').first().waitFor();
    ok(await page.locator(V + '.sp-bar').count() > 0, 'the chart draws without the two reads');
    const n = ops.length;
    await page.locator(V + '[data-sp-cv-win="l5"]').click(); await page.locator(V + '[data-sp-cv-side="under"]').click();
    await page.waitForTimeout(300);
    same(ops.length, n, 'other clicks do not repeat a failed read');
    fail.clear();
    await page.locator(V + '[data-sp-part="cv-odds"] [data-sp-retry]').click();
    await page.locator(V + '[data-sp-part="cv-odds"]').filter({ hasText: 'DraftKings' }).waitFor();
    await page.locator(V + '[data-sp-part="cv-side"] [data-sp-retry]').first().click();
    await page.locator(V + '[data-sp-part="cv-side"] .sp-cv-table').first().waitFor();
    checks += 2;
    same(errors, [], 'no page error after failures');
    await context.close();
  }
  // Books that arrive while a line is being typed leave the typing alone.
  {
    let go; slowBooks = new Promise((r) => { go = r; });
    const { page, context, errors } = await open({ width: 1440, theme: 'light', saved: 'card', url: '/?tab=sports-nfl&player=00-0003' }), V = '#sports-nfl-root .sp-cv ', box = page.locator(V + '[data-sp-cv-line]');
    await box.click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type('12');
    await page.locator(V + '[data-sp-part="cv-chart"]').filter({ hasText: 'Line 12' }).waitFor();
    go(); slowBooks = null;
    await page.locator(V + '[data-sp-part="cv-odds"]').filter({ hasText: 'DraftKings' }).waitFor();
    await page.keyboard.type('.5');
    await page.locator(V + '[data-sp-part="cv-chart"]').filter({ hasText: 'Line 12.5' }).waitFor();
    same([await box.inputValue(), errors], ['12.5', []], 'the typed line survives a late read');
    await context.close();
  }
  // "Player cards", then a player opened by hand while the lines still load:
  // his page stays open and the strip is drawn. Closed again, nothing opens.
  for (const stays of [true, false]) {
    let linesGo; slowLines = new Promise((r) => { linesGo = r; });
    const { page, context, errors } = await open({ width: 1440, theme: 'dark', saved: 'card', url: '/?tab=sports-nfl' }), R = '#sports-nfl-root ', V = R + '.sp-cv ';
    await page.locator(R + '[data-sp-cv-open]').click();
    await page.locator(R + '[data-sp-part="cv-say"]').filter({ hasText: 'Finding players' }).waitFor();
    await page.locator(R + '[data-sp-view="players"]').first().click();
    const row = page.locator(R + '[data-sp-part="lead-body"] [data-sp-player]').first();
    await row.waitFor();
    const id = await row.getAttribute('data-sp-player');
    await row.click();
    await page.locator(V + '.sp-pp-name').waitFor();
    if (!stays) await page.locator(R + '[data-sp-close="player"]').first().click();
    const read = page.waitForResponse((r) => r.url().includes('sports=lines'));
    linesGo(); await read; await page.waitForTimeout(400);
    const at = new URL(page.url()).searchParams.get('player');
    if (stays) same([at, await page.locator(V + '[data-sp-cv-player]').count() > 0], [id, true], 'opened by hand while the lines load: he stays, with the strip');
    else same([at, await page.locator(V).count()], [null, 0], 'closed again before the lines came: no player opens by itself');
    same(errors, [], 'no page error with late lines');
    slowLines = null; await context.close();
  }
  // 2026-12-29: a hidden chance says why, work handed on by a ruled-out
  // teammate is named, and a player who is out has no forecast on the tile.
  for (const [width, theme] of [[1440, 'dark'], [390, 'light']]) for (const saved of ['card', 'classic']) for (const out of [false, true]) {
    const { page, context, errors } = await open({ width, theme, saved, url: '/?tab=sports-nfl' }), R = '#sports-nfl-root ', at = saved + ' ' + width + (out ? ' out' : ' hidden');
    await page.route((u) => u.searchParams.get('sports') === 'player', async (route) => {
      const response = await route.fetch(), body = await response.json(), F = body.forecast.forecasts;
      F.receptions = { status: 'ok', quality: 'experimental', mean: 5.1, low: 2, high: 8, games: 14, expected_opportunity: 7.4, unit: 'targets', opponent_factor: 1.02, regular_role: true, as_of_date: '2026-10-25', lines: null,
        chance_hidden: { reason: 'live_record', n: 44, brier: 0.29, note: 'Our chance for this stat is not shown: on 44 graded picks it scored Brier 0.290, worse than a coin flip (0.25). Use the books\u2019 chance.' },
        redistributed: { added: 2.4, carries: 0, targets: 2.4, from: ['Marquise Longname-Brown'] } };
      if (out) body.availability = { state: 'ok', status: 'not listed', detail: null, out: true, unsure: false, teammates_out: [], teammates_unsure: [], roster_status: { code: 'RES', label: 'reserve list (injured reserve)' } };
      await route.fulfill({ response, json: body });
    });
    await page.evaluate(() => { history.pushState(null, '', '/?tab=sports-nfl&player=00-0003'); dispatchEvent(new PopStateEvent('popstate')); });
    await page.locator(R + (saved === 'card' ? '.sp-cv ' : '') + '.sp-pp-name').waitFor();
    if (saved === 'card') {
      await page.locator(R + '[data-sp-part="cv-stats"] [data-sp-cv-stat="receptions"]').click();
      const tiles = await page.locator(R + '[data-sp-part="cv-tiles"]').innerText();
      ok(out ? /\bOut\b\s*5\.1 if he plays/.test(tiles) : /5\.1\s*chance not shown/.test(tiles), at + ': the tile: ' + tiles.replace(/\s+/g, ' '));
      await page.locator(R + '[data-sp-cv-panel="forecast"]').click();
    }
    await page.locator(R + '.sp-fc').first().waitFor();
    const text = (await page.locator(R + (saved === 'card' ? '[data-sp-part="cv-side"]' : '[data-sp-panel="player"]')).innerText()).replace(/\s+/g, ' ');
    ok(/not shown: over 44 graded picks it did worse than a coin flip/.test(text), at + ': the hidden chance says why');
    ok(/Marquise Longname-Brown ruled out: about 2\.4 targets of that work added to his usual role\. Used for Receptions/i.test(text), at + ': the work handed on is named');
    ok(/his own injury does not lower it/.test(text), at + ': the note');
    ok(!/undefined|NaN|\[object/.test(text), at + ': nothing unfilled');
    same(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, at + ': the page does not run off the screen');
    if (saved === 'card') await clean(page, R + '.sp-cv', at);
    if (saved === 'card') ok(await page.locator(R + '[data-sp-part="cv-side"] [data-sp-chance-hidden]').evaluate((el) => el.getBoundingClientRect().right <= el.closest('.sp-fc').getBoundingClientRect().right + 1), at + ': the reason is not cut off');
    if (process.env.QA_PICTURES !== '0') await page.locator(R + (saved === 'card' ? '.sp-cv' : '[data-sp-panel="player"]')).screenshot({ path: resolve(output, `chance-${saved}-${width}-${out ? 'out' : 'hidden'}.png`), animations: 'disabled' });
    same(errors, [], at + ': no page error');
    await context.close();
  }
  same(wrongDay, [], 'the books are read for the next game’s day only');
console.log(`Sports card view browser: ${checks} checks passed. Pictures in ${output}.`);
} finally {
  await browser.close();
  server.close();
}
