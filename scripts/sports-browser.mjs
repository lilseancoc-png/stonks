// Sports pages in a real browser: an Owner sees the Sports navigation and all six
// pages at desktop and phone widths in both themes; a signed-out visitor and a
// non-Owner never see the group, a pane or a Sports request. Screenshots go to
// QA_OUTPUT (default: a temp folder). Needs Playwright (PLAYWRIGHT_MODULE).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { SPORTS_PAGE_IDS } from '../lib/owner-access-policy.mjs';
import { store } from '../lib/datastore.mjs';
import { SESSION_COOKIE, signSession } from '../lib/session.mjs';
import authHandler from '../sports/api/auth/[action].js';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { NFLVERSE_URLS, NFL_SOURCE } from '../lib/sports/nflverse.mjs';
import { GAMES, PLAYERS, WEEK_2025, WEEK_2026, SNAPS_2026, INJURIES_2026 } from './fixtures/sports-nfl.mjs';
import { NBA_SOURCE, HOOPR_URLS } from '../lib/sports/hoopr.mjs';
import { SCHEDULE_2026, SCHEDULE_2027, BOX_2026, BOX_2027 } from './fixtures/sports-nba.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { SPORTS_PREFIX } from '../lib/sports/store.mjs';
import { encodePrefill } from '../lib/sports/prefill.mjs';
import { buildModel, modelSummary } from '../lib/sports/models.mjs';
import { packRows, unpackRows } from '../lib/sports/rows.mjs';
import { nbaModelLeague, MODEL_TEAMS } from './fixtures/sports-model.mjs';
import { buildTeamModel, teamModelSummary } from '../lib/sports/team-model.mjs';
import { seededRandom, seededNormals } from '../lib/sports/normal.mjs';
import { MLB_SOURCE } from '../lib/sports/mlb-statsapi.mjs';
import { SOCCER_SOURCE } from '../lib/sports/espn-soccer.mjs';
import { mlbFiles, socFiles } from './fixtures/sports-mlb-soccer.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(fileURLToPath(new URL('../sports/public/', import.meta.url)));
const now = new Date('2026-11-02T18:00:00Z');
process.env.PRIVATE_DATA_ENABLED = '1';
process.env.SESSION_SECRET = 'sports-browser-fixture-only';
// NFL records come from the real ingest over the shared CSV fixtures (minus
// the deliberately invalid row), so the page reads exactly what the job writes.
const objects = new Map();
const files = new Map([[NFLVERSE_URLS.games, GAMES], [NFLVERSE_URLS.players, PLAYERS], [NFLVERSE_URLS.weekly(2025), WEEK_2025],
  [NFLVERSE_URLS.weekly(2026), WEEK_2026.split('\n').filter((l) => !l.startsWith('00-0005,')).join('\n')],
  [NFLVERSE_URLS.snaps(2026), SNAPS_2026], [NFLVERSE_URLS.injuries(2026), INJURIES_2026]]);
await ingestLeague({ adapter: NFL_SOURCE,  store: { rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } },
  fetchText: async (u) => files.get(u) ?? null, now: Date.parse('2026-11-02T11:05:00Z') });
const nbaFiles = new Map([[HOOPR_URLS.schedule(2025), SCHEDULE_2026], [HOOPR_URLS.schedule(2026), SCHEDULE_2027], [HOOPR_URLS.box(2025), BOX_2026], [HOOPR_URLS.box(2026), BOX_2027]]);
await ingestLeague({ adapter: NBA_SOURCE, store: { rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } },
  fetchText: async (u) => nbaFiles.get(u) ?? null, now: Date.parse('2026-11-02T11:10:00Z') });
// Stat model: fitted on the made-up league (the fixture seasons are too short
// to check), plus twelve earlier made-up games for LeBron so his picks get a
// forecast. Curry keeps his four real fixture games: too few for the model.
{
  const league = nbaModelLeague({});
  const model = buildModel({ sport: 'nba', rows: league.rows, now: Date.parse('2026-11-02T11:10:00Z') });
  const key = SPORTS_PREFIX + 'nba/player-games/2025.json';
  const rec = JSON.parse(objects.get(key));
  const rows = unpackRows(rec);
  for (let i = 0; i < 12; i++) {
    const date = '2026-03-' + String(10 + i).padStart(2, '0');
    rows.push({ sport: 'nba', season: 2025, player_id: '1966', game_id: 'fixture-lal-' + i, date, team: 'lal', opponent: i % 2 ? 'gs' : 'phx', home: i % 2 === 0, played: true, starter: true,
      minutes: 33 + (i % 4), position: 'F', week: null, season_type: 'REG', dnp_reason: null, stats: { points: 22 + ((i * 7) % 11), rebounds: 6 + (i % 5), assists: 7, threes: 2, pra: 35, steals: 1, blocks: 1 } });
  }
  // The made-up league also fills the 2025-26 season so the player and team
  // stats views have a full table to sort (twelve teams, 96 players).
  rows.push(...league.rows);
  objects.set(key, JSON.stringify({ ...rec, ...packRows(rows) }));
  // LeBron's made-up games get their game records too (final scores), so
  // the game-script chart has results to split on.
  const lalGames = Array.from({ length: 12 }, (_, i) => {
    const opp = i % 2 ? 'gs' : 'phx', home = i % 2 === 0, date = '2026-03-' + String(10 + i).padStart(2, '0');
    const lal = 108 + ((i * 5) % 17), other = 104 + ((i * 7) % 19);
    return { sport: 'nba', game_id: 'fixture-lal-' + i, season: 2025, season_type: 'REG', start_utc: date + 'T23:30:00Z', local_date: date, home_team: home ? 'lal' : opp, away_team: home ? opp : 'lal',
      status: 'final', home_score: home ? lal : other, away_score: home ? (other === lal ? other + 1 : other) : lal, neutral: false, venue: null };
  });
  const gamesKey = SPORTS_PREFIX + 'nba/games/2025.json', gamesRec = JSON.parse(objects.get(gamesKey));
  objects.set(gamesKey, JSON.stringify({ ...gamesRec, games: gamesRec.games.concat(league.games, lalGames) }));
  const playersKey = SPORTS_PREFIX + 'nba/players.json', playersRec = JSON.parse(objects.get(playersKey));
  objects.set(playersKey, JSON.stringify({ ...playersRec, players: playersRec.players.concat(league.players.map(({ minutes, pts, reb, ...p }) => p)) }));
  objects.set(SPORTS_PREFIX + 'nba/model.json', JSON.stringify({ schema_version: 1, ...model, seasons: [2025] }));
  // Team model: the stored seasons are too short to fit it, so it is fitted
  // on two earlier made-up seasons between the same teams plus the stored
  // games, and tonight's PHX at GS gets a forecast to check bets against.
  const rnd = seededRandom(11), z = seededNormals(12), made = [];
  const strength = Object.fromEntries(MODEL_TEAMS.map((t, i) => [t, (i - 5.5) * 0.8]));
  let day = Date.parse('2023-10-24T23:00:00Z');
  for (const season of [2023, 2024]) {
    for (let n = 0; n < 700; n++) {
      const i = Math.floor(rnd() * MODEL_TEAMS.length);
      let j = Math.floor(rnd() * (MODEL_TEAMS.length - 1));
      if (j >= i) j++;
      const home = MODEL_TEAMS[i], away = MODEL_TEAMS[j], start = new Date(day + n * 3600000 * 6).toISOString();
      const hs = Math.round(114 + 1.5 + strength[home] + 11.5 * z()), as0 = Math.round(112 - 1.5 + strength[away] + 11.5 * z());
      made.push({ sport: 'nba', game_id: 'made-' + season + '-' + n, season, season_type: 'REG', start_utc: start, local_date: start.slice(0, 10), home_team: home, away_team: away, status: 'final', home_score: hs, away_score: as0 === hs ? as0 + 1 : as0, neutral: false });
    }
    day = Date.parse((season + 1) + '-10-22T23:00:00Z');
  }
  const stored = [2025, 2026].flatMap((y) => (objects.has(SPORTS_PREFIX + 'nba/games/' + y + '.json') ? JSON.parse(objects.get(SPORTS_PREFIX + 'nba/games/' + y + '.json')).games : []));
  const teamModel = buildTeamModel({ sport: 'nba', games: made.concat(stored), now: Date.parse('2026-11-02T11:10:00Z') });
  assert.equal(teamModel.status, 'ok', 'the fixture team model fits');
  objects.set(SPORTS_PREFIX + 'nba/team-model.json', JSON.stringify({ schema_version: 1, ...teamModel }));
  const status = JSON.parse(objects.get(SPORTS_PREFIX + 'status/nba.json'));
  objects.set(SPORTS_PREFIX + 'status/nba.json', JSON.stringify({ ...status, model: modelSummary({ ...model, seasons: [2025] }), team_model: teamModelSummary(teamModel) }));
}
// MLB and soccer (2026-12-01): the real ingest over the shared fixtures.
for (const [adapter, files] of [[MLB_SOURCE, mlbFiles], [SOCCER_SOURCE, socFiles]]) {
  await ingestLeague({ adapter, store: { rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } },
    fetchText: async (u) => files.get(u) ?? null, now: Date.parse('2026-11-02T11:15:00Z') });
}
// Game-day weather (2026-12-11): the hourly scan's record for Monday night in Seattle.
objects.set(SPORTS_PREFIX + 'nfl/weather.json', JSON.stringify({ schema_version: 1, sport: 'nfl', updated_at: '2026-11-02T17:30:00Z', graded: [], games: { '2026_08_chi_sea': {
  game_id: '2026_08_chi_sea', sport: 'nfl', start_utc: '2026-11-03T01:15:00Z', home_team: 'sea', away_team: 'chi', venue: 'Field', total_line: 44.5,
  site: { lat: 47.595, lon: -122.332, how: 'stadium', roof: 'outdoors', us: true }, read_at: '2026-11-02T17:30:00Z',
  now: { rain_chance: 85, precip_in: 0.4, snow_in: 0, wind_mph: 16, gust_mph: 27, temp_f: 44, feels_f: 38, condition: 'rain', level: 'heavy', flags: { wet: true, windy: true }, agreement: 'agree', spread: 10,
    sources: { rain: [{ src: 'open-meteo', chance: 80 }, { src: 'nws', chance: 90 }] } },
  alerts: [{ event: 'Wind Advisory', severity: 'Moderate', headline: 'Wind Advisory until Tuesday morning', ends: '2026-11-03T15:00:00Z' }],
} } }));
store.rawGet = async (key) => (objects.has(key) ? Buffer.from(objects.get(key)) : null);
for (const m of ['put', 'del', 'rawPut', 'rawDel', 'publishGeneration']) store[m] = async () => { throw new Error('Sports page attempted a store write: ' + m); };
store.get = async () => Buffer.from('{}');
// Pick Builder may append to its own journal and line records, and nothing
// else; the lease is an in-memory stand-in for the R2 conditional lock.
const writable = [SPORTS_PREFIX + 'journal/', SPORTS_PREFIX + 'markets/'];
store.rawPut = async (key, value) => {
  if (!writable.some((p) => key.startsWith(p))) throw new Error('Sports page attempted a store write: ' + key);
  objects.set(key, String(value));
};
store.backend = 'r2';
const leases = new Set();
store.withLease = async (name, fn) => {
  if (leases.has(name)) return { busy: true };
  leases.add(name);
  try { return { busy: false, result: await fn(() => {}) }; } finally { leases.delete(name); }
};
// The server reads the fixture day too (the page clock is installed below),
// so the boards and the pre-game save rule do not depend on the run date.
const started = Date.now();
const fixtureNow = () => now.getTime() + (Date.now() - started);

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const query = Object.fromEntries(url.searchParams);
  const json = (o, n = 200) => { res.statusCode = n; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  res.status = (n) => { res.statusCode = n; return res; }; res.json = (o) => json(o, res.statusCode);
  if (url.pathname === '/api/auth/me' || url.pathname.startsWith('/data/')) {
    if (url.pathname.startsWith('/data/')) query.data = url.pathname.slice(6);
    query.action = 'me'; req.query = query;
    req.headers['x-forwarded-proto'] = 'http'; // Vercel sets this; the same-origin check reads it
    if (req.method === 'POST') { // Vercel parses JSON bodies before the handler runs
      let raw = ''; for await (const chunk of req) raw += chunk;
      try { req.body = JSON.parse(raw); } catch { req.body = raw; }
    }
    // The player page and Pick Builder read only the injury report; it lists
    // LeBron as Questionable so the page shows a listing.
    if (query.sports != null) return handleSportsRequest(req, res, { now: fixtureNow, loadPropSources: async ({ parts }) => (String(parts) === 'injuries'
      ? { injuries: { state: 'ok', observed_utc: new Date(fixtureNow()).toISOString(), reports: [{ name: 'LeBron James', espn_id: '1966', team: 'lal', status: 'Questionable', detail: 'Ankle' }] } }
      : { lines: { state: 'not_configured', lines: [], message: 'Fixture: no line feed configured.' }, injuries: { state: 'unavailable', reports: [] } }) });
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
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const output = process.env.QA_OUTPUT || resolve(tmpdir(), 'stonks-sports');
await mkdir(output, { recursive: true });
let checks = 0;
async function checkPhoneTabs(page, buttons, count) {
  const original = page.viewportSize();
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const sizes = await buttons.evaluateAll(els => els.map(el => {
      const { left, right, top, height } = el.getBoundingClientRect();
      return { name: el.innerText, top, fits: left >= 0 && right <= innerWidth && height >= 44 && el.scrollWidth <= el.clientWidth + 1 };
    }));
    assert.equal(sizes.length, count);
    assert.equal(new Set(sizes.map(item => item.top)).size, 2, 'Two rows at ' + width);
    assert(sizes.every(item => item.fits), 'Tappable, unclipped tabs at ' + width + ' ' + JSON.stringify(sizes.filter(item => !item.fits)));
    checks += 3;
  }
  await page.setViewportSize(original);
}

// A stored day of line steps for Kelce, read through the real reader.
const { buildBookGrid } = await import('../lib/sports/book-grid.mjs');
const { appView } = await import('../lib/sports/pickem-apps.mjs');
const BOOK_GRID_FIXTURE = { schema_version: 1, sport: 'nfl', state: 'ok', version: 'book-grid-1', dates: ['2026-12-10'], files: 1, since: '2026-12-03', players_total: 1, check_why: [], games: [],
  note: 'From the line history the hourly scan writes.',
  players: [{ date: '2026-12-10', game_id: '2026_08_chi_sea', player_id: '00-0003', stat: 'receptions', ...buildBookGrid({ stat: 'receptions', sd: { sd: 2, sd_source: 'model' }, model: { mean: 3.2 }, last10: 5.6, prizepicks: { line: 5.5 },
    rows: [{ book: 'draftkings', line: 5.5, over_price: -120, under_price: 100, over_no_vig: 0.53 }, { book: 'fanduel', line: 5.5, over_price: -115, under_price: -105, over_no_vig: 0.52 },
      { book: 'betmgm', line: 5.5, over_price: -110, under_price: -110, over_no_vig: 0.5 }, { book: 'underdog', line: 7.5, over_price: -110, under_price: -110, over_no_vig: 0.5 }],
    // Pick'em apps (2026-12-11): Sleeper's multipliers, Dabble far from the books.
    apps: [appView('sleeper', { line: 5.5, over_price: -125, under_price: 100 }), appView('dabble', { line: 3.5, over_price: -120, under_price: 120 })] }) }] };
const LINE_HISTORY_FIXTURE = await (async () => {
  const { gzipSync } = await import('node:zlib');
  const { lineHistoryView } = await import('../lib/sports/line-history.mjs');
  const file = { schema_version: 1, sport: 'nfl', date: '2026-12-06', updated_utc: '2026-12-06T22:37:00.000Z', games: { '2026_14_kc_den': [['2026-12-06T14:37Z', 44.5, -3.5, 0.38], ['2026-12-06T19:37Z', 45.5, -3, 0.4]] },
    series: { '2026_14_kc_den|00-0003|receiving_yards': { pp: [['2026-12-06T14:37Z', 52.5], ['2026-12-06T17:12Z', 57.5, 1], ['2026-12-06T21:37Z', null]],
      bk: { draftkings: [['2026-12-06T14:37Z', 53.5, -110, -110, 0.5], ['2026-12-06T16:50Z', 56.5, -125, 102, 0.54, 1]], fanduel: [['2026-12-06T14:37Z', 52.5, -114, -106, 0.51], ['2026-12-06T18:37Z', 55.5, -110, -110, 0.5]] } },
      '2026_14_kc_den|00-0003|receptions': { pp: [['2026-12-06T14:37Z', 5.5]], bk: { draftkings: [['2026-12-06T14:37Z', 5.5, -130, 105, 0.55]] } } } };
  const fake = { rawGet: async () => gzipSync(JSON.stringify(file)) };
  return { schema_version: 1, ...(await lineHistoryView({ store: fake, sport: 'nfl', playerId: '00-0003', date: '2026-12-06' })) };
})();
// A full Range read (probability ranges, 2026-12-11) made by the real
// builder: 25 games, a forecast whose ranges were tested, three books and
// PrizePicks with a Goblin.
const RANGE_FIXTURE = await (async () => {
  const { playerDistribution } = await import('../lib/sports/distribution.mjs');
  const values = [7, 4, 6, 9, 3, 5, 8, 6, 2, 7, 5, 6, 10, 4, 6, 5, 7, 3, 8, 6, 5, 4, 9, 6, 7];
  // His own width (sports-model-12) for receptions: the Goblin's chance at
  // his width, the league's beside it (x1.35: this spread sits below the
  // mean, a Poisson, until his width lifts it past).
  const model = { context: { spread: { receptions: { a: 0.6, b: 0.55 } }, calibration: {}, player_width: { receptions: { sides: ['above', 'below'], shrink_games: 60, players: { '00-0003': [1.35, 48] } } } }, evaluation: { receptions: { test: { ranges: { r50: 0.51, r80: 0.79, r90: 0.88, n: 412, expected: { r50: 0.57, r80: 0.84, r90: 0.93 } } } } } };
  const grid = { sd: 2.1, consensus: { landing: 5.9, books: 3 }, prizepicks: { line: 5.5, goblin: [3.5], demon: [] },
    books: [{ book: 'draftkings', line: 5.5, over_no_vig: 0.56 }, { book: 'fanduel', line: 6.5, over_no_vig: 0.42 }, { book: 'betmgm', line: 5.5, over_no_vig: 0.55 }] };
  const d = playerDistribution({ sport: 'nfl', stat: 'receptions', values, seasonValues: values.slice(0, 12), forecast: { status: 'ok', mean: 5.8, quality: 'ok' }, model, grid, playerId: '00-0003' });
  return { schema_version: 1, ...d, state: 'ok', player: { player_id: '00-0003', name: 'Travis Kelce', team: 'KC', position: 'TE' }, season: 2026, lines_stored: true, ladders: 0, stats: ['receptions', 'receiving_yards'], notes: ['Display only: nothing here changes a pick or a chance used by a pick.'] };
})();
try {
  for (const role of ['anonymous', 'member', 'owner']) for (const [width, theme] of [[1440, 'dark'], [390, 'light']]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    if (role !== 'anonymous') await context.addCookies([{ name: SESSION_COOKIE, value: await signSession({ site: 'sports', sub: 'fixture-' + role, tr: role === 'owner', tp: role === 'owner' }), url: base, httpOnly: true }]);
    const page = await context.newPage(), errors = [], requests = [];
    await page.clock.install({ time: now });
    await page.addInitScript((t) => localStorage.setItem('stonks-theme', t), theme);
    await page.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.fulfill({ body: '' }));
    page.on('pageerror', (e) => errors.push(e.stack)); page.on('request', (r) => requests.push(r.url()));
    for (const id of SPORTS_PAGE_IDS) {
      await page.goto(base + '/?tab=' + id);
      await page.waitForFunction(() => document.body.hasAttribute('data-active-tab'));
      if (role !== 'owner') {
        assert.equal(await page.locator('#page-pane-' + id).count(), 0, role + ' cannot open ' + id);
        assert.equal(await page.locator('[data-nav-group="sports"]').count(), 0, role + ' never sees the Sports group');
        checks += 2; continue;
      }
      const pane = page.locator('#page-pane-' + id);
      await pane.waitFor({ state: 'visible' });
      // Every sport's picks in one list; nothing is saved in these records
      // (scripts/sports-all-picks-browser.mjs tests the filled page).
      if (id === 'sports-all-picks') { await pane.getByText('No picks right now.').waitFor(); checks++; continue; }
      await page.locator('#' + id + '-root .sp-days').waitFor();
      const text = await pane.innerText();
      assert(/Today/.test(text) && /Tomorrow/.test(text), id + ' shows the active days');
      assert(/Nov 2/.test(text) && /Nov 3/.test(text), id + ' uses the Los Angeles calendar day');
      if (id === 'sports-mlb') {
        const MR = '#sports-mlb-root ';
        await page.locator(MR + '[data-sp-search]').fill('ohtani');
        await page.locator(MR + '[data-sp-part="results"] [data-sp-player="660271"]').click();
        const MP = MR + '[data-sp-panel="player"] ';
        await page.locator(MP + '.sp-pp-name').filter({ hasText: 'Shohei Ohtani' }).waitFor();
        const head = await page.locator(MP).innerText();
        assert(/\bhits\b/i.test(head) && /pitcher strikeouts/i.test(head), 'a two-way player shows hitting and pitching stats: ' + head.slice(0, 400));
        await page.locator(MP + '[data-sp-ptab="log"]').click();
        await page.locator(MP + '.sp-log').waitFor();
        const mHeads = await page.$$eval(MP + '.sp-log thead th', (ths) => ths.map((th) => th.textContent.replace(/[▲▼↕]/g, '').trim()));
        assert(!mHeads.includes('Min') && (await page.locator(MP + '.sp-log').innerText()).includes('@ TOR'), 'the MLB log has no minutes column and lists the game: ' + mHeads.join(','));
        if (width > 760) await page.locator(MP).screenshot({ path: resolve(output, `player-page-mlb-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator(MP + '[data-sp-close="player"]').click();
        await page.locator(MR + '[data-sp-view="teams"]').click();
        await page.locator(MR + '.sp-teamtable tbody tr', { hasText: 'LAD' }).waitFor();
        assert.equal(await page.locator(MR + '[data-sp-team-comp]').count(), 0, 'no competition filter outside soccer');
        await page.locator(MR + '[data-sp-view="games"]').click().catch(() => {});
        checks += 4;
      }
      if (id === 'sports-soccer') {
        const SR = '#sports-soccer-root ';
        const sBoard = await page.locator(SR + '[data-sp-part="board"]').innerText();
        assert(/ARS/.test(sBoard) && /CHE/.test(sBoard), 'tomorrow’s Premier League match is on the board: ' + sBoard.slice(0, 300));
        await page.locator(SR + '[data-sp-search]').fill('home sub');
        await page.locator(SR + '[data-sp-part="results"] [data-sp-player="1003"]').click();
        const SP = SR + '[data-sp-panel="player"] ';
        await page.locator(SP + '.sp-pp-name').filter({ hasText: 'Home Sub' }).waitFor();
        await page.locator(SP + '[data-sp-ptab="log"]').click();
        await page.locator(SP + '.sp-log').waitFor();
        const sHeads = await page.$$eval(SP + '.sp-log thead th', (ths) => ths.map((th) => th.textContent.replace(/[▲▼↕]/g, '').trim()));
        const sLog = await page.locator(SP + '.sp-log').innerText();
        assert(sHeads.includes('Min') && /\b20\b/.test(sLog) && /\b90\b/.test(sLog), 'the soccer log shows minutes (20 off the bench, 90 as a starter): ' + sHeads.join(',') + ' ' + sLog.slice(0, 300));
        if (width > 760) await page.locator(SP).screenshot({ path: resolve(output, `player-page-soccer-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator(SP + '[data-sp-close="player"]').click();
        await page.locator(SR + '[data-sp-view="teams"]').click();
        await page.locator(SR + '[data-sp-team-comp]').waitFor();
        const tComps = await page.$$eval(SR + '[data-sp-team-comp] option', (os) => os.map((o) => o.value));
        assert(tComps.includes('eng.1') && !tComps.includes('uefa.champions'), 'the team table offers the six leagues, not the Champions League: ' + tComps);
        await page.locator(SR + '[data-sp-team-comp]').selectOption('eng.1');
        await page.locator(SR + '.sp-teamtable tbody tr', { hasText: 'ARS' }).waitFor();
        const tTeams = await page.$$eval(SR + '.sp-teamtable tbody tr td:first-child', (els) => els.map((e) => e.textContent.trim()));
        assert(tTeams.every((t) => ['ARS', 'CHE'].includes(t)), 'a league table holds that league only: ' + tTeams);
        await page.locator(SR + '[data-sp-view="players"]').click();
        await page.locator(SR + '[data-sp-lead-comp]').waitFor();
        assert((await page.$$eval(SR + '[data-sp-lead-comp] option', (os) => os.map((o) => o.value))).includes('uefa.champions'), 'player stats can show the Champions League');
        if (width > 760) await page.locator(SR + '[data-sp-part="view"]').screenshot({ path: resolve(output, `soccer-players-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator(SR + '[data-sp-view="games"]').click().catch(() => {});
        checks += 5;
      }
      if (id === 'sports-nfl') {
        assert(/Up to date/.test(text) && /2025, 2026/.test(text), 'NFL shows its job status');
        await page.locator('#sports-nfl-root [data-sp-game="2026_08_chi_sea"]').waitFor();
        const board = await page.locator('#sports-nfl-root [data-sp-part="board"]').innerText();
        assert(/CHI\s+at\s+SEA/.test(board) && /5:15\sPM\sPST/.test(board), 'Monday night is on today’s board in Pacific time');
        assert(/Tomorrow[\s\S]*No games\./.test(board), 'an empty tomorrow says so');
        assert(/SEA −3\.5 · O\/U 44\.5/.test(board), 'the board row shows the spread and total: ' + board.slice(0, 300));
        await page.locator('#sports-nfl-root [data-sp-game="2026_08_chi_sea"]').click();
        await page.locator('#sports-nfl-root [data-sp-panel="game"] [data-sp-player="00-0001"]').waitFor();
        const panel = await page.locator('#sports-nfl-root [data-sp-panel="game"]').innerText();
        assert(/Geno Smíth/.test(panel) && /Jaxon Smith-Njigba/.test(panel) && /No player games stored for this team/.test(panel), 'the game lists each team’s recent players');
        assert(/SEA favored by 3\.5 · total 44\.5 · implied CHI 20\.5, SEA 24\.0/.test(panel), 'the matchup shows the schedule’s spread and total: ' + panel.slice(0, 300));
        assert.equal(await page.locator('#sports-nfl-root [data-sp-panel="game"] .sp-tb').count(), 1, 'the game has a Team bets section');
        // Game-day weather: the tracked forecast, the alert, both teams by weather and the key players' weather games.
        {
          const WX = '#sports-nfl-root [data-sp-panel="game"] .sp-wx';
          await page.locator(WX + ' [data-sp-part="game-weather"]').filter({ hasText: /Key players|No current players/ }).waitFor();
          const wt = await page.locator(WX).innerText();
          assert(/Weather · rain 85%, wind 16 mph · Wind Advisory/i.test(wt) && /Wind Advisory until Tuesday morning\n/.test(wt) && /Open-Meteo 80% · Weather Service 90%/.test(wt) && /Weather-adjusted total: 42/.test(wt) && /^Rain: \d+ outdoor games/m.test(wt), 'the game panel shows the tracked weather: ' + wt.slice(0, 3000));
          assert(await page.locator(WX + '[open]').count() === 1 && /Weather Service forecast/.test(wt), 'a wet game opens its Weather section, with the Weather Service link');
          await page.locator(WX).screenshot({ path: resolve(output, `game-weather-${width}-${theme}.png`), animations: 'disabled' });
          checks += 2;
        }
        // Line moves in the game panel: the total and margin path and the movers.
        {
          const gameUrl = '**/api/auth/me?sports=game&sport=nfl&id=2026_08_chi_sea*', lhUrl = '**/api/auth/me?sports=line-history*';
          const moved = async (route) => { const r = await route.fetch(); const j = await r.json(); j.game.start_utc = '2026-12-07T01:15:00Z'; await route.fulfill({ response: r, body: JSON.stringify(j) }); };
          const fixture = { ...LINE_HISTORY_FIXTURE, games: [{ date: '2026-12-06', game_id: '2026_08_chi_sea', lines: LINE_HISTORY_FIXTURE.games[0].lines }],
            series: LINE_HISTORY_FIXTURE.series.map((x) => ({ ...x, game_id: '2026_08_chi_sea', player_id: '00-0001' })) };
          let asked = '';
          await page.route(gameUrl, moved);
          await page.route(lhUrl, (route) => { asked = route.request().url(); return route.fulfill({ contentType: 'application/json', body: JSON.stringify(fixture) }); });
          await page.locator('#sports-nfl-root [data-sp-close="game"]').click();
          await page.locator('#sports-nfl-root [data-sp-game="2026_08_chi_sea"]').click();
          const GL = '#sports-nfl-root [data-sp-panel="game"] .sp-lh-game ';
          await page.locator(GL + '.sp-lh-table').waitFor();
          const gt = await page.locator(GL).innerText();
          assert(/game=2026_08_chi_sea/.test(asked) && /date=2026-12-06/.test(asked), 'the game asks for its ET game day: ' + asked);
          assert(/Game total/.test(gt) && /SEA expected margin/.test(gt) && /Geno Smíth/.test(gt) && /52\.5 → 57\.5/.test(gt), 'the game panel draws its lines and lists the movers: ' + gt.slice(-700));
          assert.equal(await page.locator(GL + 'svg.sp-ch').count(), 2, 'two game-line charts');
          // Phones fire resize on scroll: a resize that leaves the width alone
          // keeps Line moves as the reader left it (2026-12-13 UI audit).
          await page.locator(GL + '> summary').click();
          await page.evaluate(() => window.dispatchEvent(new Event('resize')));
          await page.waitForTimeout(400);
          assert.equal(await page.locator(GL.trim()).evaluate((d) => d.open), false, 'Line moves stays closed through a resize');
          await page.locator(GL + '> summary').click();
          await page.unroute(gameUrl, moved); await page.unroute(lhUrl);
          checks += 4;
        }
        // A player opens a full page in place of the board, with its own address.
        await page.locator('#sports-nfl-root [data-sp-search]').fill('kelce');
        await page.locator('#sports-nfl-root [data-sp-part="results"] [data-sp-player="00-0003"]').click();
        const FP = '#sports-nfl-root [data-sp-panel="player"] ';
        await page.locator(FP + '.sp-pp-name').filter({ hasText: 'Travis Kelce' }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('player'), '00-0003', 'the player page has its own address');
        assert(!(await page.locator('#sports-nfl-root .sp-board').isVisible()) && !(await page.locator('#sports-nfl-root .sp-side').isVisible()), 'the player page takes the place of the board');
        assert(/Back to games/.test(await page.locator(FP + '[data-sp-close="player"]').innerText()), 'the back button names where it returns');
        assert.equal(await page.locator(FP + '[data-sp-ptab]').count(), 11, 'eleven player tabs (Weather for outdoor sports)');
        assert(await page.locator(FP + '.sp-pp-tile').count() >= 3, 'season tiles for the key stats');
        const ppHead = await page.locator(FP + '.sp-pp-head').innerText();
        assert(/Next game/i.test(ppHead) && /DEN/.test(ppHead), 'the head shows the next game: ' + ppHead);
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-sp-close')), 'player', 'keyboard focus lands on the back button');
        await page.locator(FP + '[data-sp-ptab="overview"]').focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator(FP + '[data-sp-ptab="upcoming"]').getAttribute('aria-selected'), 'true', 'arrow keys move between the player tabs');
        await page.keyboard.press('End');
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-sp-ptab')), 'pick', 'End goes to the last tab');
        await page.keyboard.press('Home');
        // Range (probability ranges, 2026-12-11): his spread over his games,
        // with the model's and the market's curves when there are any, from
        // the real route op.
        {
          const rq = page.waitForRequest((r) => /sports=distribution/.test(r.url()) && /player=00-0003/.test(r.url()));
          await page.locator(FP + '[data-sp-ptab="range"]').click();
          await rq;
          await page.locator(FP + '[data-sp-part="ptab"]').filter({ hasText: /How his games spread out/ }).waitFor();
          const rt = await page.locator(FP + '[data-sp-part="ptab"]').innerText();
          // The fixture stores one game for him: no ladder yet, and it says why.
          assert(/(Last \d+ games: averaged|His only stored game)/.test(rt) && /10th–90th/.test(rt) && /Over each line/i.test(rt) && /(5\+ stored games|Posted by)/.test(rt) && !/1 games/.test(rt), 'the Range tab: his spread and the line ladder (or why there is none): ' + rt.slice(0, 800));
          assert(await page.locator(FP + '[data-sp-pr-stat]').count() >= 2 && await page.locator(FP + 'svg.sp-ch rect.sp-bar').count() >= 1, 'a chip per stat and the chart of his games');
          // A full read (25 games, a forecast with tested ranges, three books
          // and PrizePicks): the curves, the ranges table and the ladder.
          await page.route('**/api/auth/me?sports=distribution*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(RANGE_FIXTURE) }));
          const chips = await page.locator(FP + '[data-sp-pr-stat]').evaluateAll((els) => els.map((e) => e.getAttribute('data-sp-pr-stat')));
          await page.locator(FP + '[data-sp-pr-stat="' + chips[1] + '"]').click();
          await page.locator(FP + '[data-sp-part="ptab"]').filter({ hasText: /Ranges for his next game/ }).waitFor();
          const rf = await page.locator(FP + '[data-sp-part="ptab"]').innerText();
          assert(/Last 20 games: averaged/.test(rf) && /8 in 10 between/.test(rf) && /Held in testing/i.test(rf) && /79% of 84%/.test(rf) && /Its chance/i.test(rf) && /PrizePicks/.test(rf) && /Goblin/.test(rf) && /DraftKings/i.test(rf) && /3 books expect him to land/.test(rf), 'the full Range read: ' + rf.slice(0, 1200));
          assert(await page.locator(FP + 'svg.sp-ch polyline.sp-rg-model').count() === 1 && await page.locator(FP + 'svg.sp-ch polyline.sp-rg-market').count() === 1 && await page.locator(FP + 'svg.sp-ch line.sp-ch-ref').count() === 1, 'the model and market curves and the PrizePicks line on the chart');
          assert(await page.locator(FP + 'tr.sp-rg-posted').count() >= 3, 'posted lines marked in the ladder');
          assert(/his own width at lines far from the forecast/.test(rf) && await page.locator(FP + 'small[title="At the league’s usual width"]').count() >= 1, 'his own width: the league chance beside the model’s at far lines');
          await page.locator(FP + '[data-sp-part="ptab"]').screenshot({ path: resolve(output, 'sports-range-' + width + '-' + theme + '.png') });
          const overR = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert(overR <= 1, 'no sideways scroll on the Range tab: ' + overR);
          await page.unroute('**/api/auth/me?sports=distribution*');
          checks += 6;
        }
        // Line moves (lib/sports/line-history.mjs): the stored steps drawn
        // PrizePicks against the books, and every change listed.
        {
          const lhReq = page.waitForRequest((r) => /sports=line-history/.test(r.url()) && /player=00-0003/.test(r.url()));
          await page.locator(FP + '[data-sp-ptab="lines"]').click();
          await lhReq;
          await page.locator(FP + '[data-sp-part="ptab"]').filter({ hasText: /No lines stored for this player/ }).waitFor();
          checks++;
          await page.route('**/api/auth/me?sports=line-history*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(LINE_HISTORY_FIXTURE) }));
          await page.locator(FP + '[data-sp-ptab="overview"]').click();
          await page.clock.runFor(301000);
          await page.locator(FP + '[data-sp-ptab="lines"]').click();
          await page.locator(FP + 'path.sp-lh-pp').first().waitFor();
          const lt = await page.locator(FP + '[data-sp-part="ptab"]').innerText();
          assert(/PrizePicks/.test(lt) && /DraftKings/.test(lt) && /▲ \+5/.test(lt) && /−110 \/ −110/.test(lt) && /pulled/.test(lt) && /50% → 54%/.test(lt), 'the Line moves tab draws and lists every change: ' + lt.slice(-1500));
          assert(await page.locator(FP + 'path.sp-lh-books').count() >= 1 && await page.locator(FP + 'path.sp-lh-band').count() === 1 && await page.locator(FP + '.sp-lh-table tbody tr').count() >= 4, 'PrizePicks, the books’ median, their range and the change table');
          assert(await page.locator(FP + '[data-sp-lh-stat]').count() === 2, 'one chip per stat with history');
          await page.locator(FP + '[data-sp-part="ptab"]').screenshot({ path: resolve(output, 'sports-line-moves-' + width + '-' + theme + '.png') });
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert(over <= 1, 'no sideways scroll on the Line moves tab: ' + over);
          await page.locator(FP + '[data-sp-lh-stat="receptions"]').click();
          await page.locator(FP + '[data-sp-lh-stat="receptions"][aria-pressed="true"]').waitFor();
          checks += 5;
          await page.unroute('**/api/auth/me?sports=line-history*');
        }
        // Books (lib/sports/book-grid.mjs, 2026-12-09): every book's line,
        // its landing spot, the consensus, PrizePicks, our model and the
        // "check why" flag.
        {
          await page.route('**/api/auth/me?sports=book-grid*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(BOOK_GRID_FIXTURE) }));
          await page.route('**/api/auth/me?sports=book-accuracy*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ state: 'empty' }) }));
          await page.locator(FP + '[data-sp-ptab="books"]').click();
          await page.locator(FP + '.sp-bk-table').first().waitFor();
          const bt = await page.locator(FP + '[data-sp-part="ptab"]').innerText();
          assert(/DraftKings/.test(bt) && /Underdog/.test(bt) && /Books consensus \(4\)/.test(bt) && /PrizePicks/.test(bt) && /Our model/.test(bt) && /Check why/.test(bt), 'the Books tab lists every book, the consensus, PrizePicks, our model and the check-why flag: ' + bt.slice(0, 900));
          assert(/Sleeper/.test(bt) && /1\.80×/.test(bt) && /Dabble/.test(bt) && /pick’em app, line only/.test(bt), 'the Books tab lists the pick’em apps with Sleeper’s multiplier: ' + bt.slice(0, 1200));
          assert.equal(await page.locator(FP + '.sp-bk-out').count(), 2, 'the outlier book and the far app are marked');
          await page.locator(FP + '[data-sp-part="ptab"]').screenshot({ path: resolve(output, 'sports-books-' + width + '-' + theme + '.png') });
          const overB = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert(overB <= 1, 'no sideways scroll on the Books tab: ' + overB);
          checks += 4;
          await page.unroute('**/api/auth/me?sports=book-grid*');
          await page.unroute('**/api/auth/me?sports=book-accuracy*');
        }
        await page.locator(FP + '[data-sp-ptab="log"]').click();
        await page.locator(FP + '.sp-log').waitFor();
        const log = await page.locator('#sports-nfl-root [data-sp-panel="player"]').innerText();
        assert(/Travis Kelce/.test(log) && /Averages over 1 stored game\b/i.test(log) && !/1 stored games/.test(log) && /@ DEN/.test(log), 'player search opens the game log: ' + log.slice(0, 400));
        const snapCells = await page.$$eval('#sports-nfl-root [data-sp-panel="player"] .sp-log', (ts) => ts.map((t) => { const i = [...t.querySelectorAll('thead th')].findIndex((th) => /Snaps/.test(th.textContent)); return i < 0 ? null : t.querySelector('tbody tr td:nth-child(' + (i + 1) + ')')?.textContent.trim(); }));
        assert(snapCells.some((c) => /^50\s*80%$/.test(c || '')), 'the NFL log shows snaps and snap share: ' + JSON.stringify(snapCells));
        const tops = await page.$$eval('#sports-nfl-root [data-sp-panel="player"] .sp-table:not(.sp-fc):not(.sp-log) tbody tr', (trs) => trs.map((tr) => tr.getBoundingClientRect().top));
        assert(tops.length > 2 && tops.every((t, i) => i === 0 || t > tops[i - 1] + 10), 'the averages table rows sit one under another: ' + tops);
        await page.locator(FP + '[data-sp-ptab="pick"]').click();
        const kStat = page.locator('#sports-nfl-root [data-sp-panel="player"] [data-sp-pickform] [name="stat"]');
        if (await kStat.count()) assert.equal(await kStat.inputValue(), 'receptions', 'a tight end’s pick starts on receptions, not passing yards');
        assert.equal(await page.locator('#sports-nfl-root [data-sp-search]').inputValue(), 'kelce', 'the search box keeps its text');
        await page.locator(FP + '[data-sp-ptab="opponents"]').click();
        const opp = await page.locator(FP + '[data-sp-part="ptab"]').innerText();
        assert(/All teams/.test(opp) && /DEN/.test(opp), 'averages against each team: ' + opp.slice(0, 300));
        {
          const wxReq = page.waitForRequest((r) => /sports=weather/.test(r.url()) && /player=00-0003/.test(r.url()));
          await page.locator(FP + '[data-sp-ptab="weather"]').click();
          await wxReq;
          await page.locator(FP + '[data-sp-part="ptab"]').filter({ hasText: /by weather|No stored games|None of his stored games/i }).waitFor();
          const wtab = await page.locator(FP + '[data-sp-part="ptab"]').innerText();
          assert(/Travis Kelce by weather 2026\n/i.test(wtab) && /Normal outdoor games/.test(wtab) || /None of his stored games has a weather read/.test(wtab), 'the Weather tab reads his weather games: ' + wtab.slice(0, 400));
          checks++;
        }
        await page.locator(FP + '[data-sp-ptab="seasons"]').click();
        assert(/2026/.test(await page.locator(FP + '[data-sp-part="ptab"]').innerText()), 'averages by season');
        await page.locator(FP + '[data-sp-ptab="upcoming"]').click();
        const upN = await page.locator(FP + '.sp-pp-up tbody tr').count();
        assert(upN >= 1 || /No upcoming games stored/.test(await page.locator(FP + '[data-sp-part="ptab"]').innerText()), 'upcoming games, or a plain note');
        // Browser Back closes the page and brings the board back as it was.
        await page.evaluate(() => history.back());
        await page.locator('#sports-nfl-root .sp-board').waitFor({ state: 'visible' });
        assert(!new URL(page.url()).searchParams.has('player') && (await page.locator(FP + '.sp-pp-name').count()) === 0, 'Back closes the player page');
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-sp-player')), '00-0003', 'focus returns to the name that opened the page');
        assert.equal(await page.locator('#sports-nfl-root [data-sp-panel="game"] [data-sp-player="00-0001"]').count() > 0, true, 'the open game is still there');
        await page.locator('#sports-nfl-root [data-sp-panel="game"] [data-sp-player="00-0001"]').first().click();
        await page.locator(FP + '.sp-pp-name').filter({ hasText: 'Geno Smíth' }).waitFor();
        await page.locator(FP + '[data-sp-ptab="pick"]').click();
        // The line box hints a line near the player's average for the chosen stat.
        const gForm = page.locator('#sports-nfl-root [data-sp-panel="player"] [data-sp-pickform]');
        assert.equal(await gForm.locator('[name="line"]').getAttribute('placeholder'), '250.5', 'a quarterback’s passing-yards line hint sits near the player’s average, not 24.5');
        await gForm.locator('[name="stat"]').selectOption('receptions');
        assert.equal(await gForm.locator('[name="line"]').getAttribute('placeholder'), '0.5', 'the hint follows the chosen stat');
        await gForm.locator('[name="stat"]').selectOption('passing_yards');
        await page.locator(FP + '[data-sp-close="player"]').click();
        await page.locator('#sports-nfl-root [data-sp-panel="game"]').waitFor({ state: 'visible' });
        assert(!new URL(page.url()).searchParams.has('player'), 'the back button clears the address');
        // A shared address opens the player page directly.
        await page.goto(base + '/?tab=sports-nfl&player=00-0003');
        await page.locator(FP + '.sp-pp-name').filter({ hasText: 'Travis Kelce' }).waitFor();
        await page.screenshot({ path: resolve(output, `player-page-nfl-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
        await page.locator(FP + '[data-sp-close="player"]').click();
        await page.locator('#sports-nfl-root .sp-board').waitFor({ state: 'visible' });
        assert(!new URL(page.url()).searchParams.has('player'), 'closing a shared address leaves the board');
        checks += 26;
      }
      if (id === 'sports-nba') {
        assert(/Up to date/.test(text) && /Sun, Nov 1/.test(text), 'NBA shows its job status and latest game');
        const chip = page.locator('#sports-nba-root .sp-data-chip');
        assert.match(await chip.textContent(), /2025–26, 2026–27/);
        assert.equal(/2025–26, 2026–27/.test(await chip.innerText()), width > 720, 'Seasons stay in Sources on phones');
        await page.locator('#sports-nba-root [data-sp-game="401900003"]').waitFor();
        const board = await page.locator('#sports-nba-root [data-sp-part="board"]').innerText();
        assert(/PHX\s+at\s+GS/.test(board) && /7:00\sPM\sPST/.test(board) && /LAL\s+at\s+PHX/.test(board), 'tonight and tomorrow on the NBA board');
        await page.locator('#sports-nba-root [data-sp-game="401900003"]').click();
        await page.locator('#sports-nba-root [data-sp-panel="game"] svg.sp-spark').first().waitFor();
        // The matchup: both teams before this game, what each defense allows by
        // position, the stored meetings, and each player's games against this opponent.
        const GP = '#sports-nba-root [data-sp-panel="game"] ';
        const rosterChart = page.locator(GP + '.sp-game-table svg.sp-spark').first();
        const tips = JSON.parse(await rosterChart.getAttribute('data-ch'));
        // Each bar names the game and value; a PrizePicks line note shows only
        // for games the archive was read for (from 2026-11-11, #1082), so these
        // fixture games (Nov 2 and before) carry none.
        assert(tips.length && tips.every(([, , tip]) => /^.+(?:vs |@ ).+\n.+ · .+\n(?:(?:Last recorded|No pregame) PrizePicks line.*\n)?Chart average /.test(tip)), 'each bar identifies the game and value, with a line note only where the archive was read');
        const sectionPicker = page.locator(GP + '[data-sp-game-section]');
        await sectionPicker.selectOption('players');
        assert(!(await page.locator(GP + '[data-sp-game-group="markets"]').isVisible()));
        await sectionPicker.selectOption('all');
        const mx = await page.locator(GP + '.sp-matchup').innerText();
        assert(/Matchup/i.test(mx) && /Record/.test(mx) && /Points per game/.test(mx) && /Allowed per game/.test(mx) && /PHX[\s\S]*GS/.test(mx), 'the matchup compares both teams: ' + mx.slice(0, 400));
        assert(/What each defense allows by position/.test(mx) && /Guards/.test(mx) && /Centers/.test(mx) && /League/.test(mx), 'what each defense allows to guards, forwards and centers');
        assert(/Recent meetings/.test(mx) && (/leads|Even at/.test(mx) || /No meetings between these teams/.test(mx)), 'meetings, or a plain note when none are stored');
        assert(/\d+(st|nd|rd|th)/.test(mx), 'league ranks are shown');
        const heads = await page.$$eval(GP + '.sp-team thead th', (ths) => ths.map((th) => th.textContent.trim()));
        assert(heads.some((h) => /^vs PHX/.test(h)), 'the GS table has a column against PHX (PHX has no stored players here): ' + heads.join(','));
        await page.locator(GP + '.sp-matchup > summary').click();
        assert.equal(await page.locator(GP + '.sp-matchup').getAttribute('open'), null, 'the matchup folds away');
        await page.locator(GP + '.sp-matchup > summary').click();
        await page.locator(GP).screenshot({ path: resolve(output, `game-matchup-${width}-${theme}.png`), animations: 'disabled' });
        const mxOv = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert(mxOv <= 1, 'the matchup has no sideways page scroll at ' + width);
        checks += 6;
        // Team bets: the team model's chances for this game, a bet checker,
        // the win-by chart and the lines.
        const TBS = GP + '.sp-tb ';
        const tbText = await page.locator(GP + '.sp-tb').innerText();
        assert(/PHX \d+%[\s\S]*GS \d+%\s*to win/.test(tbText) && /Expected PHX [\d.]+, GS [\d.]+/.test(tbText), 'team bets lead with both win chances and the expected score: ' + tbText.slice(0, 300));
        assert(/Check a bet/.test(tbText) && /Win by X or more/.test(tbText) && /Team numbers/.test(tbText), 'the checker, the win-by chart and the team numbers');
        assert.equal(await page.locator(TBS + 'svg.sp-tb-ch polyline.sp-tb-line').count(), 2, 'one win-by line per team');
        assert(await page.locator(TBS + 'svg.sp-tb-ch').getAttribute('data-ch'), 'the win-by chart uses the shared hover readout');
        assert(/Winning margin/.test(tbText) && /1-5 points/.test(tbText) && /21\+ points/.test(tbText) && /Most likely single result/.test(tbText), 'the winning-margin bands and ranges: ' + tbText.slice(0, 200));
        assert.equal(await page.locator(TBS + '.sp-tb-bands tbody tr').count(), 5, 'five NBA bands');
        // Score ranges (probability ranges, 2026-12-11): total, each team's
        // score and the margin from the same team model.
        assert(/Score ranges/i.test(tbText) && /Total\s+[\d.]+\s+[\d.]+\s+\d+–\d+\s+\d+–\d+/.test(tbText) && /GS margin/.test(tbText), 'score ranges: total, both scores and the margin: ' + (tbText.match(/Score ranges[\s\S]{0,300}/i) || [''])[0]);
        checks += 3;
        const big = () => page.locator(TBS + '[data-sp-part="tb-result"] .sp-tb-big').innerText();
        const bigPct = async () => Number((await big()).match(/(\d+(?:\.\d)?)%/)[1]);
        assert(/to win by 10 or more\s+\d+(\.\d)?%/.test(await big()), 'the checker starts on win by 10: ' + await big());
        await page.locator(TBS + '[data-sp-tb="team"]').selectOption('gs');
        await page.locator(TBS + '[data-sp-tb="line"]').fill('20');
        await page.locator(TBS + '[data-sp-part="tb-result"]').filter({ hasText: 'GS to win by 20 or more' }).waitFor();
        const by20 = await bigPct();
        assert.equal(await page.locator(TBS + '[data-sp-tb="line"]').evaluate((el) => el === document.activeElement), true, 'typing keeps the cursor in the box');
        await page.locator(TBS + '[data-sp-tb="line"]').fill('5');
        await page.locator(TBS + '[data-sp-part="tb-result"]').filter({ hasText: 'GS to win by 5 or more' }).waitFor();
        const by5 = await bigPct();
        assert(by5 > by20 && by20 > 0, 'winning by 5 is likelier than by 20: ' + by5 + ' vs ' + by20);
        await page.locator(TBS + '[data-sp-tb="price"]').fill('+400');
        await page.locator(TBS + '.sp-tb-ev').waitFor();
        assert(/At \+400 · 5\.00 · 20¢ you need 20(\.0)?% to break even/.test(await page.locator(TBS + '.sp-tb-ev').innerText()), 'a typed price gives the breakeven and the average return: ' + await page.locator(TBS + '.sp-tb-ev').innerText());
        await page.locator(TBS + '[data-sp-tb="price"]').fill('5.0');
        await page.locator(TBS + '.sp-tb-ev').filter({ hasText: /At \+400 · 5\.00 · 20¢/ }).waitFor();
        assert.equal(await page.locator(TBS + '[data-sp-tb="price"]').getAttribute('inputmode'), null, 'the odds box keeps a keyboard with a minus sign on phones');
        await page.locator(TBS + '[data-sp-tb="market"]').selectOption('total');
        await page.locator(TBS + '[data-sp-part="tb-result"]').filter({ hasText: 'Game total over' }).waitFor();
        assert.equal(await page.locator(TBS + '[data-sp-tb="team"]').count(), 0, 'a game total needs no team');
        await page.locator(TBS + '[data-sp-tb="market"]').selectOption('win_by');
        assert(await page.locator(TBS + '.sp-tb-table').first().locator('tbody tr').count() >= 4, 'the main lines: both moneylines and spreads');
        await page.locator(TBS + '.sp-tb-more > summary').click();
        assert(/GS to win by 20\+/.test(await page.locator(TBS + '.sp-tb-more').innerText()), 'more lines include the win-by ladder');
        await page.locator(GP + '.sp-tb').screenshot({ path: resolve(output, `team-bets-${width}-${theme}.png`), animations: 'disabled' });
        assert(/(GS|PHX) \d+%/.test(await page.locator('#sports-nba-root [data-sp-game="401900003"] .sp-twin').innerText()), 'the board row shows the team model’s favorite');
        checks += 14;
        await page.locator('#sports-nba-root [data-sp-game-stat]').selectOption('rebounds');
        assert(/Rebounds per game/.test(await page.locator(GP + '.sp-matchup').innerText()), 'the matchup follows the chosen stat');
        assert(/Rebounds/.test(await page.locator('#sports-nba-root [data-sp-game-stat] option:checked').innerText()) && (await page.locator('#sports-nba-root [data-sp-panel="game"] thead th', { hasText: /^Stat$/ }).count()) === 0, 'the game panel switches every player to one stat');
        assert(/out last game/.test(await page.locator('#sports-nba-root [data-sp-panel="game"]').innerText()), 'a player who sat out is flagged');
        await page.locator('#sports-nba-root [data-sp-panel="game"] [data-sp-player="3975"]').click();
        const PL = '#sports-nba-root [data-sp-panel="player"] ';
        await page.locator(PL + '.sp-pp-name').filter({ hasText: 'Stephen Curry' }).waitFor();
        const nbaOverview = await page.locator(PL).innerText();
        if (width === 390) {
          await checkPhoneTabs(page, page.locator(PL + '[data-sp-ptab]'), 10);
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: resolve(output, 'nba-player-phone.png'), animations: 'disabled' });
          await page.locator(PL + '[data-sp-ptab="upcoming"]').focus();
          await page.keyboard.press('ArrowDown');
          assert.equal(await page.locator(PL + '[role="tab"][aria-selected=true]').getAttribute('data-sp-ptab'), 'log');
          await page.keyboard.press('ArrowUp');
          assert.equal(await page.locator(PL + '[role=tabpanel]').getAttribute('aria-label'), 'Upcoming games');
          checks += 2;
        }
        await page.locator(PL + '[data-sp-ptab="log"]').click();
        await page.locator(PL + '.sp-log').waitFor();
        const nbaLog = await page.locator('#sports-nba-root [data-sp-panel="player"]').innerText();
        assert(/did not play: left ankle sprain/.test(nbaLog) && /Minutes/.test(nbaLog) && /\bMin\b/.test(nbaLog), 'the NBA log shows minutes and the missed game with its reason');
        // Stat sets: Combos shows the summed lines, All shows every stat.
        await page.locator(PL + '[data-sp-logset="combo"]').click();
        const comboHeads = await page.$$eval(PL + '.sp-log thead th', (ths) => ths.map((th) => th.textContent.replace(/[▲▼↕]/g, '').trim()));
        assert(['PRA', 'P+R', 'P+A', 'R+A', 'B+S', 'Fan'].every((h) => comboHeads.includes(h)) && !comboHeads.includes('Pts'), 'the Combos set shows the combo columns only: ' + comboHeads.join(','));
        assert(/Points \+ rebounds \+ assists/.test(await page.locator(PL + '[data-sp-part="logset"]').innerText()), 'and their averages');
        await page.locator(PL + '[data-sp-logset="all"]').click();
        const sums = await page.$$eval(PL + '.sp-log', (tables) => {
          const t = tables[0], heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▲▼↕]/g, '').trim());
          const row = [...t.querySelectorAll('tbody tr:not(.sp-dnp)')][0], cell = (h) => Number(row.children[heads.indexOf(h)].textContent);
          return { pra: cell('PRA'), pts: cell('Pts'), reb: cell('Reb'), ast: cell('Ast'), pr: cell('P+R'), dreb: cell('DReb'), oreb: cell('OReb') };
        });
        assert(sums.pra === sums.pts + sums.reb + sums.ast && sums.pr === sums.pts + sums.reb, 'PRA and P+R in the log are summed from the same game: ' + JSON.stringify(sums));
        assert(Number.isFinite(sums.oreb) ? sums.dreb === sums.reb - sums.oreb : !Number.isFinite(sums.dreb), 'defensive rebounds are rebounds minus offensive, blank when offensive is: ' + JSON.stringify(sums));
        await page.locator(PL + '[data-sp-logset="main"]').click();
        await page.locator(PL + '[data-sp-ptab="pick"]').click();
        const form = page.locator('#sports-nba-root [data-sp-panel="player"] [data-sp-pickform]');
        assert.deepEqual(await form.locator('[name="stat"] optgroup').evaluateAll((gs) => gs.map((g) => g.label)), ['Main', 'Combos', 'More'], 'the pick form lists every stat in groups');
        assert((await form.locator('[name="stat"] option').evaluateAll((os) => os.map((o) => o.value))).includes('pra'), 'combos can be picked');
        assert.equal(await form.locator('[name="stat"]').inputValue(), 'points', 'the pick form starts on the player’s main stat');
        checks += 6;
        assert(/Next game: PHX at GS/.test(await form.innerText()), 'the pick form names the next game');
        await form.locator('[name="line"]').fill('24.3');
        await form.locator('[data-sp-addpick]').click();
        assert(/whole or half number/.test(await form.locator('[data-sp-pick-msg]').innerText()), 'a bad line is refused before anything is added');
        await form.locator('[name="line"]').fill('24.5');
        await form.locator('[data-sp-addpick]').click();
        assert(/Added\. The entry has 1 pick\./.test(await form.locator('[data-sp-pick-msg]').innerText()), 'the pick goes into the Pick Builder draft');
        await page.locator(PL + '[data-sp-ptab="overview"]').click();
        assert(/Model forecast for the next game[\s\S]*fewer than 5 stored games/i.test(nbaOverview), 'too few games: the model says so instead of guessing: ' + nbaOverview.slice(0, 700));
        assert.equal(await page.locator('#sports-nba-root [data-sp-panel="player"] .sp-fc-none li').count(), 1, 'no forecast at all: one line per reason, not a table of empty columns');
        assert(/All 12 modeled stats/.test(await page.locator('#sports-nba-root [data-sp-panel="player"] .sp-fc-none').innerText()), 'the one reason covers every modeled stat');
        assert.equal(await page.locator('#sports-nba-root [data-sp-panel="player"] table.sp-fc').count(), 0);
        // Upcoming games: rest, lines, the team model's chance and what each
        // opponent allows to his position; "Open game" goes to the game.
        await page.locator(PL + '[data-sp-ptab="upcoming"]').click();
        await page.locator(PL + '.sp-pp-up tbody tr').first().waitFor();
        const upText = await page.locator(PL + '.sp-pp-up').innerText();
        assert(/vs PHX/.test(upText) && /to G/.test(upText) && /\d+%/.test(upText) && /Open game/.test(upText), 'upcoming games with the opponent’s defense and the win chance: ' + upText.slice(0, 500));
        await page.locator(PL + '[data-sp-ptab="opponents"]').click();
        assert(/All teams/.test(await page.locator(PL + '.sp-pp-opp').innerText()), 'averages against each team');
        await page.locator(PL + '[data-sp-ptab="upcoming"]').click();
        await page.locator(PL + '[data-sp-pp-game]').first().click();
        await page.locator('#sports-nba-root [data-sp-panel="game"] .sp-tb').waitFor({ state: 'visible' });
        assert.equal(await page.locator(PL + '.sp-pp-name').count(), 0, '“Open game” leaves the player page for the game');
        checks += 3;
        const nav = page.locator('#sports-nba-root .sp-league-nav');
        await nav.locator('.sp-nav-edit summary').click();
        // Read the order instead of a fixed index: the Props board view
        // (#1078) added an eighth view and moved every later one along.
        const navOrder = async () => nav.locator('[data-sp-view]').evaluateAll((els) => els.map((e) => e.getAttribute('data-sp-view')));
        const before = (await navOrder()).indexOf('sources');
        assert(before > 0, 'Data sources is in the league menu');
        await nav.getByRole('button', { name: 'Move Data sources earlier' }).click();
        assert.equal((await navOrder()).indexOf('sources'), before - 1, 'Move earlier moves Data sources up one place');
        await nav.getByRole('button', { name: 'Move Data sources later' }).click();
        await nav.locator('.sp-nav-edit summary').click();
        await nav.locator('[data-sp-view="sources"]').click();
        const tmCard = await page.locator('#sports-nba-root .sp-tmodel').innerText();
        assert(/Team bets check/i.test(tmCard) && /of 5 kinds of bet passed/.test(tmCard), 'the side card shows the team model’s check: ' + tmCard.slice(0, 300));
        const modelCardEl = page.locator('#sports-nba-root .sp-model:not(.sp-tmodel)');
        assert(/2 of 12 stats passed/.test(await modelCardEl.innerText()), 'the card opens with a tally');
        assert.equal(await modelCardEl.locator('details.sp-model-stat[open]').count(), 0, 'each stat starts folded');
        for (const st of ['points', 'rebounds']) await modelCardEl.locator('[data-sp-model-stat="' + st + '"] > summary').click();
        await modelCardEl.locator('details.sp-model-links > summary').click();
        checks += 3;
        const side = await modelCardEl.innerText();
        assert(/Model check/i.test(side) && /Points\s*[\d.]+ vs [\d.]+\s*Passed the check/.test(side) && /Rebounds\s*[\d.]+ vs [\d.]+\s*Experimental/.test(side) && /did not beat both simple baselines/.test(side) && /sports-model-\d+/.test(side), 'the model check card: ' + side);
        assert(/Game spread and total: (on\. It beat leaving it out|off; )/.test(side), 'each stat says whether the spread and total are used: ' + side.slice(0, 900));
        assert(/Player width: (on for lines|off; )/.test(side) && await modelCardEl.locator('[data-sp-player-width]').count() >= 2, 'each stat says whether its players’ own width is used: ' + (side.match(/.{0,200}Player width.{0,300}/s)?.[0] ?? 'no Player width text') + ' / count ' + (await modelCardEl.locator('[data-sp-player-width]').count()));
        assert(/Same-game links/i.test(side) && /Points and rebounds, one player/.test(side) && /later pairs: both cleared/.test(side), 'the card lists the same-game links and their check: ' + side);
        // Calibration: each model stat draws stated chance vs how often it happened.
        assert(await modelCardEl.locator('.sp-rel-svg').count() >= 1 && await modelCardEl.locator('.sp-rel-dot').count() >= 3, 'the model card draws a calibration chart');
        await modelCardEl.screenshot({ path: resolve(output, `model-calibration-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator('#sports-nba-root [data-sp-view="games"]').click();
        // NBA-only dashboard. The fixture games predate the archive, so supply
        // a deterministic mixed sample with a missing quote and an exact push.
        const nbaPlayerURL = '**/api/auth/me?sports=player&sport=nba&id=1966';
        const historyURL = '**/api/auth/me?sports=line-history&sport=nba&player=1966*';
        const scanned = '2026-11-02T17:40:00Z';
        await page.route(historyURL, route => route.fulfill({ json: { schema_version: 1, updated_utc: scanned, series: [{
          game_id: '401900004', player_id: '1966', stat: 'points',
          summary: { prizepicks: { first: 25.5, latest: 26.5, latest_utc: scanned, move: 1 } },
          books: { fixture: [{ time_utc: scanned, line: 26.5, over: -110, under: -105 }] }
        }] } }));
        await page.route(nbaPlayerURL, async route => {
          const response = await route.fetch(), payload = await response.json();
          payload.games.filter(g => g.played).slice(0,10).forEach((g,i) => {
            if (i !== 2) {
              g.prop_lines = { points: i === 1 ? g.stats.points : 25.5 + i % 3 };
              g.opening_lines = { points: 24.5 + i % 3 };
            }
          });
          await route.fulfill({ response, json: payload });
        });
        await page.locator('#sports-nba-root [data-sp-search]').fill('lebron');
        await page.locator('#sports-nba-root [data-sp-part="results"] [data-sp-player="1966"]').click();
        await page.locator('#sports-nba-root [data-sp-panel="player"] .sp-fc').waitFor();
        assert(/Back to games/.test(await page.locator(PL + '[data-sp-close="player"]').innerText()));
        const nba = page.locator(PL + '.nb-overview');
        await nba.locator('.nb-quote').waitFor();
        assert.equal(await nba.locator('[data-nb-line]').inputValue(), '26.5');
        await nba.locator('[data-nb="mode"][data-val="archive"]').click();
        await nba.locator('.nb-game').first().waitFor();
        assert(requests.some(u => u === 'https://a.espncdn.com/i/headshots/nba/players/full/1966.png'));
        assert.equal(await nba.locator('.nb-game').count(), 10);
        assert.equal(await nba.locator('.nb-tick').count(), 9);
        const firstLine = await nba.locator('.nb-right .nb-lines tbody tr').first().locator('td').allTextContents();
        assert.deepEqual(firstLine.slice(2,4), ['24.5','25.5'], 'first and last lines from the same game');
        assert(await nba.locator('.nb-x > span').evaluateAll(labels => labels.every(el => el.scrollWidth <= el.clientWidth + 1)), 'NBA opponent labels fit the bars');
        assert.equal(await nba.locator('.nb-game.push').count(), 1);
        assert.equal(await nba.locator('.nb-game.na').count(), 1);
        assert.equal(await nba.locator('.nb-ranks tbody tr').count() > 0, true);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'NBA overview fits viewport');
        await page.locator(PL + '.nb-workspace').screenshot({ path: resolve(output, 'nba-overview-' + width + '.jpg'), type:'jpeg', quality:78, animations:'disabled' });
        await nba.locator('[data-nb="expanded"]').click();
        assert.equal(await nba.locator('.nb-right .nb-lines tbody tr').count(), 9);
        await nba.locator('[data-nb-line]').fill('27.5');
        assert.equal(await nba.locator('.nb-game.na').count(), 0);
        assert.equal(await nba.locator('.nb-game.hit').count() + await nba.locator('.nb-game.miss').count(), 10);
        await nba.locator('[data-nb="side"][data-val="under"]').click();
        await nba.locator('[data-nb="range"][data-val="5"]').click();
        assert.equal(await nba.locator('.nb-game').count(), 5);
        await nba.locator('[data-nb="stat"][data-val="rebounds"]').click();
        assert.equal(await nba.locator('[data-nb-line]').inputValue(), '', 'manual line never carries to another stat');
        await nba.locator('[data-nb="panel"][data-val="splits"]').click();
        assert.match(await nba.locator('.nb-defense').innerText(), /Back-to-back/);
        await page.unroute(nbaPlayerURL);
        await page.unroute(historyURL);
        checks += 15;
        const fcText = await page.locator('#sports-nba-root [data-sp-panel="player"]').innerText();
        assert(/Model forecast for the next game/i.test(fcText) && /@ PHX/.test(fcText) && /80% range/i.test(fcText) && /Passed the check/.test(fcText) && /minutes expected/.test(fcText), 'LeBron gets a forecast for his next game: ' + fcText.slice(0, 600));
        assert.equal(await page.locator('#sports-nba-root .sp-fc tbody tr').first().locator('.sp-lines span').count(), 5, 'five lines with the chance of the over');
        assert(/Listed Questionable on the ESPN injury report \(Ankle\)/.test(await page.locator('#sports-nba-root [data-sp-panel="player"] .sp-avail').innerText()), 'the player page shows the injury listing for the next game');
        checks++;
        checks += 7;
        // Charts: the last 10 games as bars, green above the average, red below.
        const PP = '#sports-nba-root [data-sp-panel="player"] ';
        await page.locator(PP + '[data-sp-ptab="charts"]').click();
        const barRead = () => page.$$eval(PP + '[data-sp-part="chart-body"] svg.sp-ch', ([svg]) => [...svg.querySelectorAll('rect.sp-bar')].map((r, i) => ({ cls: r.getAttribute('class'), v: Number(svg.querySelectorAll('text.sp-ch-val')[i]?.textContent) })));
        await page.locator(PP + '[data-sp-part="chart-body"] svg.sp-ch').waitFor();
        let bars = await barRead();
        assert.equal(bars.length, 10, 'ten bars for the last 10 games');
        const mean = bars.reduce((a, b) => a + b.v, 0) / bars.length;
        assert(bars.every((b) => b.cls.includes(b.v > mean ? 'is-over' : b.v < mean ? 'is-under' : 'is-at')) && bars.some((b) => b.cls.includes('is-over')) && bars.some((b) => b.cls.includes('is-under')), 'bars over the average are green and under it red: ' + JSON.stringify(bars));
        assert(new RegExp('Average\\s+' + (Math.round(mean * 10) / 10).toFixed(1)).test(await page.locator(PP + '.sp-facts').innerText()), 'the facts strip shows the same average');
        assert.equal(await page.locator(PP + 'svg.sp-ch line.sp-ch-avg').count(), 1, 'one dashed average line');
        assert(await page.locator(PP + 'svg.sp-ch').getAttribute('data-ch'), 'the chart uses the shared hover readout');
        await page.locator(PP + '[data-sp-chart-line]').fill('27.5');
        await page.locator(PP + '.sp-ch-legend', { hasText: 'Over 27.5' }).waitFor();
        bars = await barRead();
        assert(bars.every((b) => b.cls.includes(b.v > 27.5 ? 'is-over' : 'is-under')) && (await page.locator(PP + 'svg.sp-ch line.sp-ch-ref').count()) === 1, 'a typed line recolors the bars against it');
        assert.equal(await page.locator(PP + '[data-sp-chart-line]').evaluate((el) => el === document.activeElement), true, 'typing keeps the cursor in the line box');
        for (const [kind, sel, min] of [['trend', 'svg.sp-ch polyline.sp-ch-line', 1], ['hits', '.sp-hit', 8], ['spread', 'svg.sp-ch rect.sp-bar', 2], ['volume', 'svg.sp-ch circle.sp-dot', 10], ['rate', 'svg.sp-ch polyline.sp-ch-line', 1], ['splits', '.sp-split', 2], ['script', '.sp-split', 2], ['pair', 'svg.sp-ch circle.sp-dot', 6]]) {
          await page.locator(PP + '[data-sp-chart-kind="' + kind + '"]').click();
          await page.locator(PP + '[data-sp-part="chart-body"] ' + sel).first().waitFor();
          assert((await page.locator(PP + '[data-sp-part="chart-body"] ' + sel).count()) >= min, kind + ' chart draws');
          if (width > 760 && theme === 'dark') await page.locator(PP + '[data-sp-part="chart"]').screenshot({ path: resolve(output, `chart-${kind}-${width}-${theme}.png`), animations: 'disabled' });
        }
        await page.locator(PP + '[data-sp-chart-kind="hits"]').click();
        assert.equal(await page.locator(PP + '.sp-hit.is-line').count(), 1, 'the typed line is marked in the hit rates');
        await page.locator(PP + '[data-sp-chart-kind="volume"]').click();
        assert(/points per minute/.test(await page.locator(PP + '[data-sp-part="chart-body"]').innerText()), 'the volume chart states the rate');
        await page.locator(PP + '[data-sp-chart-kind="splits"]').click();
        assert(/Home or away[\s\S]*Opponent/.test(await page.locator(PP + '[data-sp-part="chart-body"]').innerText()), 'splits by place and opponent');
        await page.locator(PP + '[data-sp-chart-kind="rate"]').click();
        assert(/per 36 min/.test(await page.locator(PP + '[data-sp-part="chart-body"]').innerText()), 'the rate chart reads per 36 minutes');
        await page.locator(PP + '[data-sp-chart-kind="script"]').click();
        assert(/Result[\s\S]*Team won[\s\S]*Final margin/.test(await page.locator(PP + '[data-sp-part="chart-body"]').innerText()), 'game script splits by result and margin');
        await page.locator(PP + '[data-sp-chart-kind="pair"]').click();
        await page.locator(PP + '[data-sp-chart-stat2]').selectOption('rebounds');
        await page.locator(PP + '[data-sp-part="chart-body"]').filter({ hasText: 'Rebounds average' }).waitFor();
        assert(/Correlation (−?\d\.\d\d|—) over \d+ games/.test(await page.locator(PP + '[data-sp-part="chart-body"]').innerText()), 'two stats: the correlation over the games shown');
        checks += 3;
        await page.locator(PP + '[data-sp-chart-kind="bars"]').click();
        await page.locator(PP + '[data-sp-chart-n="5"]').click();
        assert.equal((await barRead()).length, 5, 'the last-5 window draws five bars');
        await page.locator(PP + '[data-sp-chart-stat]').selectOption('rebounds');
        await page.locator(PP + '.sp-ch-legend', { hasText: 'Over 27.5' }).waitFor();
        assert(/Rebounds by game/.test(await page.locator(PP + 'svg.sp-ch').getAttribute('aria-label')), 'the stat switch redraws the chart');
        await page.locator(PP + '[data-sp-chart-line]').fill('');
        await page.locator(PP + '[data-sp-chart-n="10"]').click();
        await page.locator(PP + '[data-sp-chart-stat]').selectOption('points');
        await page.locator(PP + '[data-sp-part="chart"]').screenshot({ path: resolve(output, `chart-bars-${width}-${theme}.png`), animations: 'disabled' });
        // The chart fills its card, and the opponent names under the bars never
        // run into each other (one row when they fit, two staggered rows when not).
        const fill = await page.$eval(PP + '[data-sp-part="chart-body"]', (el) => ({ box: el.clientWidth, svg: el.querySelector('svg.sp-ch').getBoundingClientRect().width }));
        assert(fill.svg >= fill.box * 0.95 && fill.svg <= fill.box + 1, 'the chart fills its card: ' + JSON.stringify(fill));
        const labelClash = (none) => page.$eval(PP + '[data-sp-part="chart-body"] svg.sp-ch', (svg, none) => {
          const rows = new Map();
          for (const t of svg.querySelectorAll('text.sp-ch-axis:not(.sp-ch-sub)')) {
            if (t.getAttribute('text-anchor') !== 'middle' || !/^@?[A-Z]{2,4}$/.test(t.textContent)) continue;
            const r = t.getBoundingClientRect(), key = Math.round(r.top);
            rows.set(key, [...(rows.get(key) || []), [r.left, r.right, t.textContent]]);
          }
          for (const list of rows.values()) {
            list.sort((a, b) => a[0] - b[0]);
            for (let i = 1; i < list.length; i++) if (list[i][0] < list[i - 1][1] - 0.5) return list[i - 1][2] + ' / ' + list[i][2];
          }
          return none || [...rows.values()].reduce((a, l) => a + l.length, 0) ? '' : 'no labels';
        }, none);
        assert.equal(await labelClash(), '', 'opponent labels do not overlap at 10 games');
        await page.locator(PP + '[data-sp-chart-n="20"]').click();
        await page.locator(PP + '[data-sp-chart-n="20"][aria-pressed="true"]').waitFor();
        assert.equal(await labelClash(width <= 760), '', 'opponent labels do not overlap at 20 games (a phone shows dates instead)');
        await page.locator(PP + '[data-sp-chart-n="10"]').click();
        checks += 17;
        await page.locator(PP + '[data-sp-close="player"]').click();
        const NR = '#sports-nba-root ';
        if (width === 390) {
          await checkPhoneTabs(page, nav.locator('[data-sp-view]'), 8);
          const stats = ['points', 'rebounds', 'assists', 'pra', 'threes'];
          const game = { game_id: 'g1', away_team: 'lal', home_team: 'bos', start_utc: '2026-12-11T00:30:00Z', lines: stats.length };
          const rows = stats.map((s,i) => ({ s, n: 'LeBron James', p: '1966', t: 'lal', o: 'bos', g: 'g1', k: i ? 'standard' : 'goblin', l: 20.5 - i }));
          const linesUrl = '**/api/auth/me?sports=lines*';
          await page.route(linesUrl, route => route.fulfill({ json: { schema_version: 1, state: 'ok', generated_utc: game.start_utc, stats, games: [game], rows } }));
          await nav.locator('[data-sp-view="lines"]').click();
          const first = page.locator(NR + '.sp-ln-table tbody tr').first();
          await first.waitFor({ timeout: 5000 });
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: resolve(output, 'nba-props-phone.png'), animations: 'disabled' });
          const box = await first.boundingBox();
          assert(box.y + box.height <= 667, 'First player fits on a phone at ' + (box.y + box.height));
          const viewport = page.viewportSize();
          for (const w of [320, 390, 430]) {
            await page.setViewportSize({ width: w, height: 670 });
            assert(await first.locator('td:nth-child(5)').evaluate(el => el.getBoundingClientRect().right <= innerWidth), 'The line is visible beside the stat at ' + w);
            assert(await page.locator(NR + '.nb-quick-more > span').evaluate(el =>
              el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)) && el.getBoundingClientRect().right <= innerWidth),
            'The Other label and arrow fit together at ' + w);
            checks += 2;
          }
          await page.setViewportSize(viewport);
          const filters = page.locator(NR + '[data-nb-filters]');
          await filters.click();
          await page.locator(NR + '[data-sp-ln-offer]').selectOption('standard');
          await filters.click();
          assert.equal(await page.locator(NR + '[data-sp-ln-offer]').isVisible(), false);
          assert.equal(await page.locator(NR + '.sp-ln-table tbody tr').count(), 4);
          checks += 2;
          await page.locator(NR + '[data-nb-quick="rebounds"]').click();
          assert.match(await first.innerText(), /Reb/);
          await page.locator(NR + '[data-nb-ln-stat]').selectOption('threes');
          assert.match(await first.innerText(), /3PM|3pt|3P/i);
          assert.match(await page.locator(NR + '.nb-quick-more > span').innerText(), /3PM|3pt|3P/i);
          checks++;
          await page.unroute(linesUrl);
          checks += 3;
        }
        // NBA rankings separate standard lines, variable payouts and sportsbook prices.
        {
          const line = { list: 'player', player_name: 'LeBron James', team: 'lal', player_id: '1966', label: 'LeBron James Over 20.5 Pts',
            side: 'over', line: 20.5, stat: 'points', stat_short: 'Pts', tier: 'best_of_today', book_count: 3, lowest: 0.557, chance: 0.557,
            matchup: 'LAL @ BOS', start_utc: '2026-12-11T00:30:00Z', game_id: 'g1', injury: { status: 'GTD' },
            ai_note: { text: 'A long ranking explanation.' }, why: ['Three books supplied prices.'] };
          const BB = { schema_version: 1, sport: 'nba', state: 'ok', date: '2026-12-10', generated_utc: '2026-12-10T20:00:00.000Z', games: 2, line_history: 'ok', injuries: 'ok',
            headline: 'Best of today', share_text: 'NBA best bets for 2026-12-10',
            lists: { player: [line, { ...line, player_name: 'Stephen Curry', player_id: '3975', team: 'gs', chance: 0.62, book_count: 2, push: 0.13, injury: null },
              { ...line, player_name: 'Giannis Antetokounmpo', player_id: '3032977', team: 'mil' },
              { ...line, player_name: 'Fixture Four', player_id: 'nbacom:12345' }],
              goblin: [{ ...line, list: 'goblin', chance: 0.82, tier: null }],
              moneyline: [{ list: 'moneyline', label: 'NY to win', team: 'ny', tier: 'better_than_fair', book: 'kalshi', book_name: 'Kalshi', price: 203, matchup: 'NY @ BOS', start_utc: line.start_utc, game_id: 'g1', why: ['NY to win after the fee.'] }] },
            record: { verdict: 'Historical results.', graded: 45 } };
          let asked = '';
          await page.route('**/api/auth/me?sports=best-bets*', (route) => { asked = route.request().url(); return route.fulfill({ json: BB }); });
          // Preserve images in this offline browser test, including team badges.
          const imageRoute = route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle cx="25" cy="25" r="23" fill="#8f73ba"/></svg>' });
          await page.route('https://a.espncdn.com/**', imageRoute);
          await nav.getByRole('button', { name: 'Rankings', exact: true }).click();
          const board = page.locator(NR + '.nb-rankings');
          const standard = board.locator('[data-sp-bb-group="player"]');
          await standard.locator('.sp-bb-item').first().waitFor();
          const bt = await board.innerText();
          assert(/sport=nba/.test(asked) && /Pass/.test(bt) && /Best 55\.7%/.test(bt) && /57\.7% break-even/.test(bt) && /Below target/.test(bt));
          assert(!/Best of today|Historical results|long ranking explanation|Three books supplied/.test(bt));
          assert(/NY to win/.test(bt) && /\+203/.test(bt) && /Kalshi/.test(bt) && /GTD/.test(bt) && /Needs 3 books/.test(bt) && /Excl. ties/.test(bt));
          assert.equal(await board.locator('[data-sp-bb-copy]').count(), 1);
          const lebron = standard.locator('[data-sp-player="1966"]');
          assert.equal(await lebron.getAttribute('data-nb-quote'), '20.5');
          assert.equal(await lebron.locator('.nb-photo img').first().getAttribute('src'), 'https://a.espncdn.com/i/headshots/nba/players/full/1966.png');
          assert.equal(await board.locator('[data-sp-bb-group="moneyline"] .nb-logo').count(), 1);
          assert.equal(await standard.locator('.sp-bb-item:visible').count(), 3);
          if (width === 390) {
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: resolve(output, 'nba-rankings-phone.png'), animations: 'disabled' });
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => window.scrollTo(0, 500));
            const pinned = await nav.locator('.sp-seg').boundingBox();
            assert(Math.abs(pinned.y) < 1, 'NBA views stay in reach after scrolling');
            await nav.locator('[data-sp-view="lines"]').click();
            const search = await page.locator(NR + '[data-sp-ln-q]').boundingBox();
            const tabs = await nav.locator('.sp-seg').boundingBox();
            assert(search.y >= tabs.y + tabs.height && search.y < tabs.y + tabs.height + 100,
              'Switching tabs reveals the first control below the pinned tabs ' + JSON.stringify({ tabs, search }));
            await page.setViewportSize({ width, height: 1000 });
            await nav.getByRole('button', { name: 'Rankings', exact: true }).click();
            await standard.locator('.sp-bb-item').first().waitFor();
            checks += 2;
          }
          await board.screenshot({ path: resolve(output, `best-bets-${width}-${theme}.png`), animations: 'disabled' });
          await standard.locator('.nb-rank-rest > summary').click();
          assert.equal(await standard.locator('.sp-bb-item:visible').count(), 4);
          await standard.locator('.nb-rank-why summary').first().click();
          assert.match(await standard.innerText(), /long ranking explanation[\s\S]*Three books supplied/);
          await board.locator('.nb-rank-method summary').click();
          assert.match(await board.innerText(), /Historical results/);
          if (width === 390) {
            await board.locator('[data-sp-bb-list]').selectOption('goblin');
            assert.equal(await board.locator('[data-sp-bb-group]:visible').getAttribute('data-sp-bb-group'), 'goblin');
            await board.locator('[data-nb-quick="player"]').click();
            assert.equal(await board.locator('[data-sp-bb-list]').inputValue(), 'player');
            checks += 2;
          } else await board.locator('[data-sp-bb-list]').selectOption('player');
          assert.equal(await board.locator('[data-sp-bb-group]:visible').count(), 1);
          await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
            writeText: async text => { window.copiedRankings = text; }
          } }));
          await board.locator('[data-sp-bb-copy]').click();
          const copied = await page.evaluate(() => { delete navigator.clipboard; return window.copiedRankings; });
          assert.match(copied, /PrizePicks lines · Pass · Best 55\.7%/);
          assert.doesNotMatch(copied, /best bets|NBA best|LeBron|Moneylines|Goblin/);
          await lebron.click();
          await page.locator(NR + '.nb-who').waitFor();
          await page.getByRole('button', { name: /Back to rankings/ }).click();
          await standard.waitFor();
          const overBB = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert(overBB <= 1, 'no sideways scroll on Rankings: ' + overBB);
          await page.unroute('https://a.espncdn.com/**', imageRoute);
          await page.unroute('**/api/auth/me?sports=best-bets*');
          checks += 16;
        }
        // Team stats: records and what each defense allows; a team opens its players.
        await page.locator(NR + '[data-sp-view="teams"]').click();
        await page.locator(NR + '[data-sp-team-season]').waitFor();
        await page.locator(NR + '[data-sp-team-season]').selectOption('2025');
        await page.locator(NR + '.sp-teamtable tbody tr', { hasText: 'OKC' }).waitFor();
        assert.equal(await page.locator(NR + '.sp-teamtable tbody tr').count(), 12, 'all twelve teams of the made-up season');
        await page.locator(NR + '[data-sp-tsort="points_against"]').click();
        assert.equal(await page.locator(NR + '.sp-teamtable tbody tr').first().locator('td').first().innerText(), 'SA', 'the softest defense allows the most points');
        await page.locator(NR + '[data-sp-tsort="points_against"]').click();
        assert.equal(await page.locator(NR + '.sp-teamtable tbody tr').first().locator('td').first().innerText(), 'OKC', 'a second click flips the order');
        if (width > 760) await page.locator(NR + '[data-sp-part="view"]').screenshot({ path: resolve(output, `teams-table-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator(NR + '[data-sp-team-mode="chart"]').click();
        await page.locator(NR + '[data-sp-team-side]').selectOption('to:C');
        assert.equal(await page.locator(NR + '.sp-hbars li').count(), 12, 'the chart ranks every team');
        await page.locator(NR + '[data-sp-part="view"]').screenshot({ path: resolve(output, `teams-chart-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator(NR + '.sp-hbars [data-sp-team-pick="sa"]').click();
        await page.locator(NR + '.sp-lead tbody tr').first().waitFor();
        const teamsShown = await page.$$eval(NR + '.sp-lead tbody tr td:nth-child(3)', (els) => [...new Set(els.map((e) => e.textContent))]);
        assert.deepEqual(teamsShown, ['SA'], 'a team opens its players');
        assert.equal(await page.locator(NR + '[data-sp-view="players"]').getAttribute('aria-pressed'), 'true');
        await page.locator(NR + '[data-sp-lead-team]').selectOption('');
        // 2026-12-29: names may break inside a word on NBA phones, and the column once shrank to a letter a line.
        assert((await page.$$eval(NR + '.sp-lead tbody [data-sp-player]', (els) => Math.min(...els.map((e) => e.closest('td').offsetWidth)))) >= (width === 390 ? 150 : 100), 'the player column keeps room for a name');
        await page.locator(NR + '[data-sp-lsort="rebounds"]').click();
        const rebs = await page.$$eval(NR + '.sp-lead tbody tr', (trs) => trs.map((tr) => Number(tr.querySelector('td.is-sorted').textContent)));
        assert(rebs.length === 50 && rebs.every((v, i) => i === 0 || v <= rebs[i - 1]), 'rebounds sort high to low, 50 at a time');
        await page.locator(NR + '[data-sp-lead-set="combo"]').click();
        const leadHeads = await page.$$eval(NR + '.sp-lead thead th', (ths) => ths.map((th) => th.textContent.replace(/[▲▼]/g, '').trim()));
        assert(leadHeads.includes('PRA') && leadHeads.includes('Reb') && !leadHeads.includes('Pts'), 'Combos columns, and the sorted column stays: ' + leadHeads.join(','));
        await page.locator(NR + '[data-sp-lead-set="main"]').click();
        checks += 1;
        const allN = Number((await page.locator(NR + '[data-sp-lead-all]').innerText()).match(/Show all (\d+) players/)[1]);
        await page.locator(NR + '[data-sp-lead-all]').click();
        assert(allN >= 96 && (await page.locator(NR + '.sp-lead tbody tr').count()) === allN, 'show all lists every player with enough games');
        await page.locator(NR + '[data-sp-lead-group]').selectOption('C');
        assert.equal(await page.locator(NR + '.sp-lead tbody tr').count(), 24, 'the position filter keeps centers');
        if (width > 760) await page.locator(NR + '[data-sp-part="view"]').screenshot({ path: resolve(output, `players-table-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator(NR + '[data-sp-lead-mode="chart"]').click();
        assert.equal(await page.locator(NR + '.sp-hbars li').count(), 20, 'the chart shows the top 20');
        await page.locator(NR + '[data-sp-part="view"]').screenshot({ path: resolve(output, `players-chart-${width}-${theme}.png`), animations: 'disabled' });
        await page.locator(NR + '.sp-hbars [data-sp-player]').first().click();
        await page.locator(NR + '[data-sp-panel="player"] .sp-pp-tile').first().waitFor();
        assert(/Back to player stats/.test(await page.locator(NR + '[data-sp-close="player"]').innerText()), 'the back button returns to player stats');
        for (const tab of ['upcoming', 'charts', 'log', 'opponents', 'seasons', 'pick', 'overview']) {
          await page.locator(NR + '[data-sp-ptab="' + tab + '"]').click();
          assert.equal(await page.locator(NR + '[data-sp-ptab="' + tab + '"]').getAttribute('aria-selected'), 'true', tab + ' tab is selected');
          const ovTab = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert(ovTab <= 1, 'the ' + tab + ' tab has no sideways scroll at ' + width);
        }
        await page.screenshot({ path: resolve(output, `player-page-nba-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
        await page.locator(NR + '[data-sp-close="player"]').click();
        await page.locator(NR + '[data-sp-part="view"] .sp-hbars').waitFor({ state: 'visible' });
        const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert(ov <= 1, 'the stats views have no sideways scroll at ' + width);
        await page.locator(NR + '[data-sp-view="games"]').click();
        await page.locator(NR + '[data-sp-game="401900003"]').waitFor();
        checks += 13;
        if (width > 760) await page.screenshot({ path: resolve(output, `${id}-log-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
        checks += 4;
      }
      if (id === 'sports-pick-builder') {
        const R = '#sports-pick-builder-root ';
        // The steps sit in a closed "How Pick Builder works" box since #1076,
        // so innerText leaves them out; read the box's own text.
        const help = await page.locator(R + '.sp-builder-help').textContent();
        assert(/How Pick Builder works/.test(text) && /Enter the payout/.test(help) && /Paper picks only/.test(text), 'Pick Builder explains the flow');
        const leg0 = page.locator(R + '[data-sp-leg="0"]');
        await leg0.filter({ hasText: 'Cleared over 24.5' }).waitFor();
        const l0 = await leg0.innerText();
        assert(/Stephen Curry/.test(l0) && /PHX at GS/.test(l0) && /all stored 3\/4/.test(l0), 'the pick from the NBA page arrives with its history: ' + l0);
        assert(/Last 4 against over 24\.5: 3 of 4 would have won/.test(l0) && (await leg0.locator('svg.sp-legspark rect.sp-bar.is-over').count()) === 3, 'each pick shows its last games against its line: ' + l0);
        assert(/Enter the payout if the pick wins/.test(await page.locator(R + '[data-sp-part="eval"]').innerText()), 'a missing payout is asked for');
        // NBA picks ask whether the player starts (the model's lineup input), unknown by default.
        assert.equal(await leg0.locator('[data-sp-leg-start]').inputValue(), '', 'starting tonight starts as not known');
        const startReq = page.waitForRequest((r) => r.method() === 'POST' && /sports=evaluate/.test(r.url()) && /"starting":false/.test(r.postData() || ''));
        await leg0.locator('[data-sp-leg-start]').selectOption('no');
        await startReq;
        const backReq = page.waitForRequest((r) => r.method() === 'POST' && /sports=evaluate/.test(r.url()) && !/"starting"/.test(r.postData() || ''));
        await leg0.locator('[data-sp-leg-start]').selectOption('');
        await backReq;
        // A second pick through the Pick Builder's own search.
        await page.locator(R + '[data-sp-add-search]').fill('lebron');
        await page.locator(R + '[data-sp-add-player="1966"]').click();
        const addForm = page.locator(R + '[data-sp-pickform="builder"]');
        await addForm.waitFor();
        assert(/Next game: LAL at PHX/.test(await addForm.innerText()), 'LeBron’s next game is tomorrow');
        await addForm.locator('[name="line"]').fill('25.5');
        await addForm.locator('[data-sp-addpick]').click();
        await page.locator(R + '[data-sp-leg="1"]').filter({ hasText: 'Cleared over 25.5' }).waitFor();
        const leg1 = page.locator(R + '[data-sp-leg="1"]');
        await leg1.locator('[data-sp-usemodel]').waitFor();
        const l1 = await leg1.innerText();
        assert(/Model: \d+(\.\d)?% over 25\.5/.test(l1) && /80% range/.test(l1) && /minutes 10% lower/.test(l1), 'the model reads the typed line: ' + l1);
        assert(/Model: fewer than 5 stored games/.test(await leg0.innerText()), 'and says when it cannot');
        const usePct = (await leg1.locator('[data-sp-usemodel]').innerText()).match(/Use (\d+)%/)[1];
        await leg1.locator('[data-sp-usemodel]').click();
        assert.equal(await leg1.locator('[data-sp-leg-chance]').inputValue(), usePct, 'the model chance fills the box');
        assert.equal(await leg1.locator('[data-sp-src]').innerText(), 'from model');
        await page.locator(R + '[data-sp-payout="2"]').fill('3');
        await page.locator(R + '[data-sp-part="eval"]').filter({ hasText: 'Breakeven' }).waitFor();
        assert(/33\.3%/.test(await page.locator(R + '[data-sp-part="eval"]').innerText()), '3x on two picks breaks even at 33.3%');
        assert(await page.locator(R + '[data-sp-save]').isEnabled(), 'an entry without chances can still be saved');
        assert(/Too few games to copy a rate/.test(await leg0.innerText()) && (await leg0.locator('[data-sp-usehist]').count()) === 0, 'four games are shown but not offered as a chance');
        await page.locator(R + '[data-sp-leg="0"] [data-sp-leg-chance]').fill('75');
        await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-chance]').fill('55');
        await page.locator(R + '[data-sp-part="eval"] .sp-tiles').waitFor();
        const ev = await page.locator(R + '[data-sp-part="eval"]').innerText();
        assert(/41\.3%/.test(ev) && /\$12\.38/.test(ev) && /\+\$2\.38/.test(ev) && /Independence baseline/.test(ev) && !/copied from history/.test(ev), 'the baseline prices the entry: ' + ev);
        assert.equal(await leg0.locator('[data-sp-src]').innerText(), 'typed', 'the chance is labeled as typed by the owner');
        assert(/Positive expected value[\s\S]*Expected return \+23\.8%/.test(await page.locator(R + '.sp-ev.sp-ev-positive-ev').innerText()), 'the expected-value read sits above the numbers');
        if (width > 760) await page.screenshot({ path: resolve(output, `${id}-entry-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
        else await page.locator(R + '.sp-ev').screenshot({ path: resolve(output, `${id}-ev-box-positive-${width}-${theme}.png`), animations: 'disabled' });
        // Below break-even: a warning, never a block (owner, 2026-11-13).
        await page.locator(R + '[data-sp-leg="0"] [data-sp-leg-chance]').fill('55');
        await page.locator(R + '.sp-ev.sp-ev-negative-ev').waitFor();
        const neg = await page.locator(R + '.sp-ev').innerText();
        assert(/Negative expected value/.test(neg) && /This entry loses about 9\.[23]% of the stake/.test(neg) && /Both hit 30\.3% of the time against 33\.3% needed/.test(neg) && /Picks 1 \(55\.0%\) and 2 \(55\.0%\) are under the 57\.7%/.test(neg), 'a losing entry is called out: ' + neg);
        assert(await page.locator(R + '[data-sp-save]').isEnabled(), 'and can still be saved');
        if (width > 760) await page.screenshot({ path: resolve(output, `${id}-entry-negative-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
        else await page.locator(R + '.sp-ev').screenshot({ path: resolve(output, `${id}-ev-box-negative-${width}-${theme}.png`), animations: 'disabled' });
        const evBox = await page.locator(R + '.sp-ev').evaluate((el) => ({ over: el.scrollWidth - el.clientWidth, right: el.getBoundingClientRect().right, vw: document.documentElement.clientWidth }));
        assert(evBox.over <= 1 && evBox.right <= evBox.vw + 1, 'the read fits the screen at ' + width + ': ' + JSON.stringify(evBox));
        await page.locator(R + '[data-sp-leg="0"] [data-sp-leg-chance]').fill('75');
        await page.locator(R + '.sp-ev.sp-ev-positive-ev').waitFor();
        await page.locator(R + '[data-sp-note]').fill('fixture entry');
        await page.locator(R + '[data-sp-save]').click();
        await page.locator(R + '[data-sp-part="save-msg"]').filter({ hasText: 'Saved to the paper journal' }).waitFor();
        assert.equal(await page.locator(R + '[data-sp-leg]').count(), 0, 'the entry clears after saving');
        const card = page.locator(R + '.sp-entry').first();
        await card.filter({ hasText: 'fixture entry' }).waitFor();
        const cardText = await card.innerText();
        assert(/Open/.test(cardText) && /3× all 2 hit/.test(cardText) && /Not started/.test(cardText) && /expected \+\$2\.38/.test(cardText), 'the journal shows the saved entry: ' + cardText);
        await card.locator('[data-sp-withdraw]').click();
        await card.locator('[data-sp-withdraw-yes]').click();
        await page.locator(R + '.sp-entry').first().filter({ hasText: 'Withdrawn' }).waitFor();
        assert(!requests.some((u) => /prizepicks|betr\.app|sportsbook|odds/i.test(new URL(u).hostname)), 'no request leaves the site');
        checks += 18;
      }
      assert(await page.locator('[data-nav-group="sports"]').isVisible(), 'Sports navigation visible at ' + width);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (id === 'sports-nfl') await page.screenshot({ path: resolve(output, `${id}-log-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
      assert(overflow <= 1, id + ' has no sideways scroll at ' + width);
      await page.screenshot({ path: resolve(output, `${id}-${width}-${theme}.png`), fullPage: false, animations: 'disabled' });
      checks += 4;
    }
    if (role === 'owner') {
      const link = encodePrefill({ operator: 'betr', format: 'flex', stake: 5, payouts: { 2: 3 }, legs: [
        { sport: 'nba', player_id: '3975', game_id: '401900003', stat: 'points', side: 'over', threshold: 26.5 },
        { sport: 'nba', player_id: '4433', game_id: '401900003', stat: 'rebounds', side: 'under', threshold: 6.5, probability: 0.9 },
      ] });
      await page.goto(base + '/?tab=sports-pick-builder&entry=' + link);
      const R = '#sports-pick-builder-root ';
      await page.locator(R + '[data-sp-leg="1"]').filter({ hasText: 'Brandin Podziemski' }).waitFor();
      const filled = await page.locator(R).innerText();
      assert(/Filled in from a shared link/.test(filled) && /Stephen Curry/.test(filled), 'a shared link fills the draft');
      assert(!page.url().includes('entry='), 'the link leaves the address bar');
      assert.equal(await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-chance]').inputValue(), '', 'a link never brings a chance');
      assert.equal(await page.locator(R + '[data-sp-operator]').inputValue(), 'betr');
      await page.locator(R + '[data-sp-payout="2"]').fill('3');
      await page.locator(R + '[data-sp-part="eval"]').filter({ hasText: 'same game' }).waitFor();
      assert(/Picks 1 and 2 are from the same game[\s\S]*Enter your chance for every pick/.test(await page.locator(R + '[data-sp-part="eval"]').innerText()), 'same-game picks are flagged and need every chance');
      await page.locator(R + '[data-sp-leg="0"] [data-sp-leg-chance]').fill('60');
      await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-chance]').fill('55');
      await page.locator(R + '[data-sp-part="eval"] .sp-links').waitFor();
      const joint = await page.locator(R + '[data-sp-part="eval"]').innerText();
      assert(/How these picks moved together in past games/.test(joint) && /Points and rebounds, teammates/.test(joint) && /link [+−]?\d\.\d\d/.test(joint) && /If unrelated/.test(joint) && /Experimental/.test(joint) && /simulated games \(seed \d+\)/.test(joint),
        'two teammates in one game are priced with the measured link: ' + joint);
      if (width > 760) await page.screenshot({ path: resolve(output, `sports-pick-builder-same-game-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert(overflow <= 1, 'a filled Pick Builder has no sideways scroll at ' + width);
      // Compare payouts across apps (2026-12-09): typed top payouts against
      // the books' chance from the stored line history (none stored here).
      {
        await page.locator(R + '.sp-cmp > summary').click();
        await page.locator(R + '[data-sp-cmp-top="underdog"]').fill('3.5');
        const cmpReq = page.waitForRequest((r) => /sports=compare-payouts/.test(r.url()) && r.method() === 'POST');
        await page.locator(R + '[data-sp-cmp-run]').click();
        const body = JSON.parse((await cmpReq).postData() || '{}');
        assert(body.venues.some((v) => v.operator === 'underdog' && v.payouts['2'] === 3.5) && body.venues.some((v) => v.operator === 'betr' && v.payouts['2'] === 3), 'the typed payouts and the draft’s own app are sent: ' + JSON.stringify(body.venues));
        await page.locator(R + '.sp-cmp').filter({ hasText: /Books’ chance all 2 hit/ }).waitFor();
        const ct = await page.locator(R + '.sp-cmp').innerText();
        assert(/Underdog/.test(ct) && /has no stored book lines/.test(ct) && !/NO_LINES/.test(ct), 'the venues are listed and a pick with no stored book line says so: ' + ct.slice(0, 600));
        const overC = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert(overC <= 1, 'no sideways scroll with the comparison open: ' + overC);
        await page.locator(R + '.sp-cmp').screenshot({ path: resolve(output, `pick-builder-compare-${width}-${theme}.png`), animations: 'disabled' });
        checks += 3;
      }
      // Promos (2026-11-20): a profit boost and a Guarantee line from a link,
      // priced with and without the promo, and the parlay check per pick.
      const promoLink = encodePrefill({ operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 }, promo: { type: 'profit_boost', boost_pct: 50 }, legs: [
        { sport: 'nba', player_id: '3975', game_id: '401900003', stat: 'points', side: 'over', threshold: 0.5, offer_type: 'guarantee', normal_line: 24.5 },
        { sport: 'nba', player_id: '1966', game_id: '401900004', stat: 'points', side: 'over', threshold: 25.5 },
      ] });
      await page.goto(base + '/?tab=sports-pick-builder&entry=' + promoLink);
      await page.locator(R + '[data-sp-leg="1"]').filter({ hasText: 'LeBron' }).waitFor();
      const pg0 = page.locator(R + '[data-sp-leg="0"]');
      assert.equal(await pg0.locator('[data-sp-leg-offer]').inputValue(), 'guarantee', 'the Guarantee line arrives from the link');
      assert.equal(await pg0.locator('[data-sp-leg-normal]').inputValue(), '24.5', 'with its normal line');
      assert(await pg0.locator('[data-sp-leg-side] option[value="under"]').isDisabled(), 'a Guarantee pick is More only');
      assert.equal(await page.locator(R + '[data-sp-promo-type]').inputValue(), 'profit_boost', 'the promo arrives from the link');
      assert.equal(await page.locator(R + '[data-sp-promo-field="boost_pct"]').inputValue(), '50');
      await pg0.locator('[data-sp-hist]').filter({ hasText: /Measured|Promo line/ }).waitFor();
      if (await pg0.locator('[data-sp-usemeasured]').count()) {
        await pg0.locator('[data-sp-usemeasured]').click();
        assert.equal(await pg0.locator('[data-sp-src]').innerText(), 'measured', 'the measured rate keeps its label');
      } else await pg0.locator('[data-sp-leg-chance]').fill('99');
      await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-chance]').fill('50');
      await page.locator(R + '[data-sp-part="eval"] .sp-promo-eval').waitFor();
      const promoEval = await page.locator(R + '[data-sp-part="eval"]').innerText();
      assert(/Profit boost 50%[\s\S]*Expected return without the promo \+\d+\.\d%, with it \+\d+\.\d%/.test(promoEval), 'the boost is priced with and without: ' + promoEval);
      assert(/Plus EV on your own or hit-rate chances/.test(promoEval) && /Needs/.test(promoEval) && /Guarantee from 24\.5/.test(promoEval), 'the parlay check reads every pick: ' + promoEval);
      assert.equal(await page.locator(R + '.sp-pc-table tbody tr').count(), 2, 'one parlay-check row per pick');
      await page.locator(R + '[data-sp-part="eval"]').screenshot({ path: resolve(output, `pick-builder-promo-${width}-${theme}.png`), animations: 'disabled' });
      const promoOver = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert(promoOver <= 1, 'the promo check has no sideways scroll at ' + width);
      // Back to a normal line: the Guarantee's normal line becomes the line.
      await pg0.locator('[data-sp-leg-offer]').selectOption('standard');
      await page.locator(R + '[data-sp-leg="0"] [data-sp-leg-line]').waitFor();
      assert.equal(await page.locator(R + '[data-sp-leg="0"] [data-sp-leg-line]').inputValue(), '24.5', 'leaving the Guarantee restores the normal line');
      checks += 12;
      // Line types (2026-12-02): a Goblin and a Demon from a link carry their icon badge, More only.
      const typesLink = encodePrefill({ operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 }, legs: [
        { sport: 'nba', player_id: '3975', game_id: '401900003', stat: 'points', side: 'over', threshold: 19.5, offer_type: 'goblin' },
        { sport: 'nba', player_id: '1966', game_id: '401900004', stat: 'points', side: 'over', threshold: 30.5, offer_type: 'demon' },
      ] });
      await page.goto(base + '/?tab=sports-pick-builder&entry=' + typesLink);
      await page.locator(R + '[data-sp-leg="1"]').filter({ hasText: 'LeBron' }).waitFor();
      assert.equal(await page.locator(R + '[data-sp-leg="0"] .sp-lt-goblin').textContent(), '👺Goblin', 'a Goblin pick shows its icon');
      assert.equal(await page.locator(R + '[data-sp-leg="1"] .sp-lt-demon').textContent(), '😈Demon', 'a Demon pick shows its icon');
      assert.equal(await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-offer]').inputValue(), 'demon', 'the Demon line type arrives from the link');
      assert(await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-side] option[value="under"]').isDisabled(), 'a Demon pick is More only');
      if (width > 760) await page.locator(R + '[data-sp-part="legs"]').screenshot({ path: resolve(output, `pick-builder-line-types-${width}-${theme}.png`), animations: 'disabled' });
      checks += 4;
      // A long-shot parlay price in a link (121× the stake) comes back as
      // +12000, not as +121.
      const big = encodePrefill({ operator: 'sportsbook', format: 'parlay', stake: 5, payouts: { 2: 121 }, legs: [
        { kind: 'team', sport: 'nba', game_id: '401900003', market: 'total', side: 'over', line: 260.5 },
        { kind: 'team', sport: 'nba', game_id: '401900003', market: 'win_by', team: 'phx', side: 'over', line: 25 },
      ] });
      await page.goto(base + '/?tab=sports-pick-builder&entry=' + big);
      await page.locator(R + '[data-sp-parlay]').waitFor();
      assert.equal(await page.locator(R + '[data-sp-parlay]').inputValue(), '+12000', 'a big parlay price keeps its size through a link');
      assert(/121\.00× the stake/.test(await page.locator(R + '[data-sp-parlay-note]').innerText()), 'and reads as 121×');
      await page.goto(base + '/?tab=sports-pick-builder&entry=not-a-real-link');
      await page.locator(R + '.sp-banner.sp-bad').waitFor();
      checks += 10;
      // Game bets and a sportsbook parlay: who wins and the spread on one
      // game (one number, priced exactly together), each with its own odds.
      await page.locator(R + '[data-sp-clear]').click();
      await page.locator(R + '[data-sp-add-mode="game"]').click();
      await page.locator(R + '[data-sp-gb-game]').waitFor();
      await page.locator(R + '[data-sp-gb-game]').selectOption('401900003');
      await page.locator(R + '[data-sp-gb="team"]').waitFor();
      await page.locator(R + '[data-sp-gb="team"]').selectOption('gs');
      await page.locator(R + '[data-sp-part="gb-result"]').filter({ hasText: /GS to win\s+\d+(\.\d)?%/ }).waitFor();
      await page.locator(R + '[data-sp-gb-add]').click();
      await page.locator(R + '[data-sp-leg="0"]').filter({ hasText: 'GS to win' }).waitFor();
      await page.locator(R + '[data-sp-gb="market"]').selectOption('spread');
      await page.locator(R + '[data-sp-gb="team"]').selectOption('gs');
      await page.locator(R + '[data-sp-gb="line"]').fill('-5.5');
      await page.locator(R + '[data-sp-part="gb-result"]').filter({ hasText: /GS −5\.5\s+\d+(\.\d)?%/ }).waitFor();
      await page.locator(R + '[data-sp-gb-add]').click();
      await page.locator(R + '[data-sp-leg="1"]').filter({ hasText: 'GS −5.5' }).waitFor();
      await page.locator(R + '[data-sp-gb-add]').click();
      assert(/already in the entry/.test(await page.locator(R + '[data-sp-part="gb-result"]').innerText()), 'the same game bet cannot go in twice');
      assert.equal(await page.locator(R + '[data-sp-gb="line"]').getAttribute('inputmode'), null, 'a spread box keeps a keyboard with a minus sign on phones');
      await page.locator(R + '[data-sp-gb="team"]').selectOption('phx');
      await page.locator(R + '[data-sp-gb="line"]').fill('-3.5');
      await page.locator(R + '[data-sp-gb-add]').click();
      assert(/PHX −3\.5 and GS to win can never both win/.test(await page.locator(R + '[data-sp-part="gb-result"]').innerText()), 'two bets no score lets both win are refused: ' + await page.locator(R + '[data-sp-part="gb-result"]').innerText());
      assert.equal(await page.locator(R + '[data-sp-leg]').count(), 2, 'and stay out of the entry');
      await page.locator(R + '.sp-add').screenshot({ path: resolve(output, `pick-builder-game-bet-${width}-${theme}.png`), animations: 'disabled' });
      const g0 = page.locator(R + '[data-sp-leg="0"]');
      await g0.locator('[data-sp-usemodel]').waitFor();
      const g0Text = await g0.innerText();
      assert(/Model: \d+(\.\d)?% wins/.test(g0Text) && /fair odds [+−]\d+/.test(g0Text) && /margins: \d+ of \d+ would have won|No finished games/.test(g0Text), 'a game bet shows the team model and the team’s record: ' + g0Text);
      await page.locator(R + '[data-sp-operator]').selectOption('sportsbook');
      assert.equal(await page.locator(R + '[data-sp-format]').inputValue(), 'parlay', 'a sportsbook entry is a parlay');
      await page.locator(R + '[data-sp-leg="0"] [data-sp-leg-price]').fill('-150');
      await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-price]').fill('1.91');
      assert(/−150 · 1\.67 · 60¢/.test(await page.locator(R + '[data-sp-leg="0"] [data-sp-price-note]').innerText()), 'a typed price reads in all three forms');
      await page.locator(R + '.sp-parlay-all').waitFor();
      assert(/3\.18× the stake back/.test(await page.locator(R + '.sp-parlay-all').innerText()), 'the picks’ odds multiply: ' + await page.locator(R + '.sp-parlay-all').innerText());
      await page.locator(R + '[data-sp-usemodel-all]').click();
      await page.locator(R + '[data-sp-part="eval"] .sp-odds').waitFor();
      const pev = await page.locator(R + '[data-sp-part="eval"]').innerText();
      assert(/Fair odds/.test(pev) && /Your odds/.test(pev) && /Edge: [+−]\d+\.\d%/.test(pev) && /settle on the same number/.test(pev), 'the parlay shows fair odds, the offered odds and the edge: ' + pev);
      // Who wins and the spread move as one: all win is the spread's chance.
      const pAll = Number(pev.match(/Chance all hit\s+(\d+(?:\.\d+)?)%/)[1]);
      const pSpread = Number(await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-chance]').inputValue());
      assert(Math.abs(pAll - pSpread) <= 1, 'winning and covering −5.5 is the cover chance: ' + pAll + ' vs ' + pSpread);
      assert(/edge [+−]\d+\.\d%/.test(await page.locator(R + '[data-sp-leg="1"] [data-sp-price-note]').innerText()), 'each priced pick shows its own edge');
      await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-tline]').fill('-6');
      await page.locator(R + '[data-sp-leg="1"] [data-sp-usemodel]').waitFor();
      await page.locator(R + '[data-sp-leg="1"] [data-sp-usemodel]').click();
      await page.locator(R + '[data-sp-part="eval"]').filter({ hasText: 'Expected return includes push refunds' }).waitFor();
      assert(/all-win fair odds and break-even line exclude them/.test(await page.locator(R + '[data-sp-part="eval"]').innerText()), 'whole-point parlays explain what includes push refunds');
      await page.locator(R + '[data-sp-leg="1"] [data-sp-leg-tline]').fill('-5.5');
      await page.locator(R + '[data-sp-leg="1"] [data-sp-usemodel]').waitFor();
      await page.locator(R + '[data-sp-leg="1"] [data-sp-usemodel]').click();
      await page.locator(R + '[data-sp-part="eval"] .sp-odds').waitFor();
      if (width > 760) await page.screenshot({ path: resolve(output, `sports-pick-builder-parlay-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
      await page.locator(R + '[data-sp-part="eval"]').screenshot({ path: resolve(output, `pick-builder-odds-${width}-${theme}.png`), animations: 'disabled' });
      const pOv = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert(pOv <= 1, 'a parlay entry has no sideways scroll at ' + width);
      await page.locator(R + '[data-sp-save]').click();
      await page.locator(R + '[data-sp-part="save-msg"]').filter({ hasText: 'Saved to the paper journal' }).waitFor();
      // The journal list re-draws after the save message; under load the old list can still be showing.
      await page.locator(R + '.sp-entry').first().filter({ hasText: 'Sportsbook · Parlay' }).waitFor({ timeout: 15000 }).catch(() => {});
      const pcard = await page.locator(R + '.sp-entry').first().innerText();
      assert(/Sportsbook · Parlay/.test(pcard) && /Parlay at \+218/.test(pcard) && /GS to win/.test(pcard) && /GS −5\.5/.test(pcard), 'the journal shows the parlay: ' + pcard);
      await page.locator(R + '.sp-entry').first().locator('[data-sp-withdraw]').click();
      await page.locator(R + '.sp-entry').first().locator('[data-sp-withdraw-yes]').click();
      await page.locator(R + '.sp-entry').first().filter({ hasText: 'Withdrawn' }).waitFor();
      // A game's Team bets checker hands its bet to the Pick Builder.
      // Book medians can land on quarter points, which are not entry lines.
      const quarterGame = url => url.searchParams.get('sports') === 'game';
      const quarterResponse = async route => {
        const response = await route.fetch(), body = await response.json();
        if (body.team_bets?.forecast) body.team_bets.forecast.market = { total: 221.25, home_margin: -10.25 };
        await route.fulfill({ response, json: body });
      };
      await page.route(quarterGame, quarterResponse);
      await page.goto(base + '/?tab=sports-nba');
      await page.locator('#sports-nba-root [data-sp-game="401900003"]').click();
      await page.locator('#sports-nba-root [data-sp-tb-add]').waitFor();
      await page.locator('#sports-nba-root [data-sp-tb="market"]').selectOption('total');
      assert.equal(await page.locator('#sports-nba-root [data-sp-tb="line"]').getAttribute('placeholder'), '221.5', 'a quarter-point consensus defaults to a valid half-point entry');
      await page.locator('#sports-nba-root [data-sp-tb-add]').click();
      assert(/Added Game total over [\d.]+\. The entry has 1 pick/.test(await page.locator('#sports-nba-root [data-sp-part="tb-msg"]').innerText()), 'Team bets adds the checked bet to the Pick Builder');
      await page.unroute(quarterGame, quarterResponse);
      // Taking the pick out of the entry takes the "Added" note with it.
      await page.locator('#sports-nba-root [data-sp-part="tb-msg"] [data-sp-goto]').click();
      await page.locator('#sports-pick-builder-root [data-sp-remove="0"]').click();
      await page.locator('#sports-pick-builder-root [data-sp-remove]').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#sports-nba-root [data-sp-part="tb-msg"]').textContent(), '', 'a removed pick no longer reads as added on the league page');
      checks += 20;
      await page.goto(base + '/?tab=sports-nba');
      await page.locator('#sports-nba-root [data-sp-zone]').waitFor();
      await page.locator('#sports-nba-root [data-sp-zone]').selectOption('America/New_York');
      await page.waitForFunction(() => /Eastern/.test(document.querySelector('#sports-nba-root [data-sp-zone] option:checked')?.textContent || ''));
      assert.equal(await page.evaluate(() => localStorage.getItem('stonks-sports-tz-v1')), 'America/New_York', 'the chosen zone is remembered');
      assert(requests.some((u) => u.includes('sports=status&tz=America%2FNew_York')), 'the zone is sent to the server');
      checks += 2;
    } else {
      assert(!requests.some((u) => u.includes('sports=')), role + ' never requests Sports data');
      checks++;
    }
    assert.deepEqual(errors, [], 'no page errors for ' + role);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`Sports browser: ${checks} checks passed for anonymous, member and Owner at 1440 and 390. Screenshots: ${output}`);
