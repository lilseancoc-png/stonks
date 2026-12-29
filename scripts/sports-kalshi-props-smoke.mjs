// Kalshi NBA player props as one more reference book (lib/sports/kalshi-props.mjs).
// Offline: a fake Kalshi API and PropLine events. Run by sports-nba-smoke.
import { readFileSync } from 'node:fs';
import { parseKalshiProp, kalshiQuoteOf, readKalshiProps, kalshiPropsLine, kalshiPropsOn, nbaCodeOf, americanOf, KALSHI_PROPS } from '../lib/sports/kalshi-props.mjs';
import { nbaMarketForProp, REFERENCE_BOOKS, REQUEST_BOOKS, NBA_BOOKS } from '../lib/sports/nba-market.mjs';
import { runtimeEnvOverrides } from '../lib/owner-settings.mjs';

let passed = 0, failed = 0;
const ok = (c, m) => { if (c) passed++; else { failed++; console.error('FAIL', m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

// Labels and strikes.
eq(parseKalshiProp({ yes_sub_title: 'Jalen Brunson: 25+ points' }), { name: 'Jalen Brunson', threshold: 24.5 }, 'label N+');
eq(parseKalshiProp({ title: 'Will Stephen Curry record 5+ threes?' }), { name: 'Stephen Curry', threshold: 4.5 }, 'question form');
eq(parseKalshiProp({ yes_sub_title: 'Jayson Tatum', floor_strike: 7.5 }), { name: 'Jayson Tatum', threshold: 7.5 }, 'half strike');
eq(parseKalshiProp({ yes_sub_title: 'Jayson Tatum', floor_strike: 8, strike_type: 'greater_or_equal' }), { name: 'Jayson Tatum', threshold: 7.5 }, 'N or more');
eq(parseKalshiProp({ yes_sub_title: 'Jayson Tatum', floor_strike: 8, strike_type: 'greater' }), { name: 'Jayson Tatum', threshold: 8.5 }, 'above N');
eq(parseKalshiProp({ yes_sub_title: 'Jayson Tatum', floor_strike: 8 }), null, 'whole strike with no type is not guessed');
eq(parseKalshiProp({ yes_sub_title: 'Celtics win' }), null, 'not a player ladder');

// Tight markets only.
const q = kalshiQuoteOf({ yes_bid: 44, yes_ask: 47 });
ok(Math.abs(q.over - 0.47) < 1e-9 && Math.abs(q.under - 0.56) < 1e-9 && Math.abs(q.margin - 0.03) < 1e-9, 'over = yes ask, under = no ask');
ok(kalshiQuoteOf({ yes_bid_dollars: '0.4400', yes_ask_dollars: '0.4700' })?.over === 0.47, 'dollar fields');
eq(kalshiQuoteOf({ yes_bid: 30, yes_ask: 50 }), null, `spread over ${KALSHI_PROPS.maxSpread}`);
eq(kalshiQuoteOf({ yes_bid: 0, yes_ask: 3 }), null, 'no bid');
eq(kalshiQuoteOf({ yes_bid: 1, yes_ask: 2 }), null, 'longshot under 3 cents');
eq(kalshiQuoteOf({ yes_bid: 97, yes_ask: 99 }), null, 'near-certain over 97 cents');
eq(kalshiQuoteOf({ yes_bid: 44, yes_ask: 47, status: 'settled' }), null, 'settled market');
eq(americanOf(0.5), -100, 'even'); eq(americanOf(0.25), 300, 'dog'); eq(americanOf(0.75), -300, 'favorite');

// Team codes.
eq(['Golden State Warriors', 'LA Clippers', 'Philadelphia 76ers', 'Portland Trail Blazers', 'New York Knicks', 'Nowhere FC'].map((n) => nbaCodeOf(n)), ['gs', 'lac', 'phi', 'por', 'ny', null], 'team names to codes');

// A slate: one PropLine game (NYK at BOS tonight), one game PropLine does not list.
const NOW = Date.parse('2026-12-03T20:00:00Z'), START = '2026-12-04T00:30:00Z';
const events = [{ id: 'pl-1', home_team: 'Boston Celtics', away_team: 'New York Knicks', commence_time: START }];
const ladder = (name, stat, rows) => rows.map(([n, bid, ask], i) => ({ ticker: `${stat}-${name}-${n}-${i}`, yes_sub_title: `${name}: ${n}+ ${stat}`, yes_bid: bid, yes_ask: ask, status: 'active' }));
const kalshi = {
  KXNBAPTS: [{ event_ticker: 'KXNBAPTS-26DEC03NYKBOS', markets: [...ladder('Jalen Brunson', 'points', [[25, 48, 51], [30, 20, 23], [35, 5, 30]]), ...ladder('Jalen Brunson', 'points', [[25, 10, 12]])] },
    { event_ticker: 'KXNBAPTS-26DEC03LALDEN', markets: ladder('LeBron James', 'points', [[25, 50, 53]]) }],
  KXNBAREB: [{ event_ticker: 'KXNBAREB-26DEC03NYKBOS', markets: ladder('Jayson Tatum', 'rebounds', [[8, 46, 49]]) }],
  KXNBAAST: [],
};
const calls = [];
const fetchJson = async (url) => {
  calls.push(url);
  const s = new URL(url).searchParams.get('series_ticker');
  if (s === 'KXNBA3PT') throw Object.assign(new Error('nope'), { status: 404 });
  if (s === 'KXNBAAST' && !new URL(url).searchParams.get('cursor')) return { events: [], cursor: 'p2' };
  return { events: kalshi[s] || [], cursor: '' };
};
const out = await readKalshiProps({ events, now: NOW, fetchJson, fetchImpl: null, env: {} });
eq(out.state, 'ok', 'state');
eq(out.quotes.length, 3, 'Brunson 24.5 and 29.5, Tatum 7.5 (wide 34.5 and the duplicate 24.5 dropped)');
ok(out.quotes.every((x) => x.book === 'kalshi' && x.event_id === 'pl-1' && x.start_utc === START && x.home_team === 'Boston Celtics'), 'tied to the PropLine event');
eq(out.quotes.map((x) => [x.player_key, x.stat, x.threshold]).sort(), [['jalen brunson', 'points', 24.5], ['jalen brunson', 'points', 29.5], ['jayson tatum', 'rebounds', 7.5]].sort(), 'lines');
const b = out.quotes.find((x) => x.threshold === 24.5);
ok(Math.abs(b.over_probability + b.under_probability - 1) < 1e-6 && b.over_probability > 0.45 && b.over_probability < 0.5, 'no-vig chances');
ok(b.sides.over.price === -104 && b.sides.under.price === -108 && b.sides.over.observed_utc === new Date(NOW).toISOString(), 'American prices and time');
eq(b.kalshi_ticker, 'points-Jalen Brunson-25-0', 'contract ticker kept');
eq(out.series.KXNBAPTS, { ok: true, events: 2, matched: 1, quotes: 2 }, 'points series counts');
eq(out.series.KXNBAAST.ok && calls.filter((u) => u.includes('KXNBAAST')).length, 2, 'follows a cursor, at most two pages');
eq(out.series.KXNBA3PT, { ok: false, events: 0, matched: 0, quotes: 0, error: 'http_404' }, 'unlisted series fails soft');
ok(calls.length <= 8, 'at most 8 reads');
const line = kalshiPropsLine(out);
ok(line.startsWith('kalshi_props=ok') && line.includes('KXNBAPTS:1/2 games 2 lines') && !/brunson|tatum/i.test(line), 'log line: counts only');

// Started games, the kill switch, a dead API.
eq((await readKalshiProps({ events, now: Date.parse(START) + 60000, fetchJson, env: {} })).quotes.length, 0, 'no quote after the start');
eq(await readKalshiProps({ events, now: NOW, fetchJson, env: { SPORTS_KALSHI_PROPS: '0' } }), { state: 'off', quotes: [] }, 'kill switch');
eq(kalshiPropsLine({ state: 'off' }), 'kalshi_props=off', 'off line');
ok(kalshiPropsOn({}) && !kalshiPropsOn({ SPORTS_KALSHI_PROPS: '0' }), 'on by default');
eq((await readKalshiProps({ events, now: NOW, fetchJson: async () => { throw new TypeError('down'); }, env: {} })).state, 'unavailable', 'API down fails soft');
eq((await readKalshiProps({ events, now: NOW, fetchJson, env: {}, sport: 'nfl' })).state, 'skipped', 'NBA only');

// One more operator: it counts toward the three-book rule, and is never asked of PropLine.
ok(REFERENCE_BOOKS.nba.includes('kalshi') && !REQUEST_BOOKS.nba.includes('kalshi') && REQUEST_BOOKS.nba.length === NBA_BOOKS.length, 'books');
const book = (name, over, under) => ({ ...b, book: name, sides: { over: { ...b.sides.over }, under: { ...b.sides.under } }, over_probability: over, under_probability: under });
const pick = { event_id: 'pl-1', home_team: 'Boston Celtics', away_team: 'New York Knicks', start_utc: START, stat: 'points', player_name: 'Jalen Brunson', threshold: 24.5, side: 'over', observed_utc: new Date(NOW).toISOString() };
const two = [book(NBA_BOOKS[0], 0.52, 0.48), book(NBA_BOOKS[1], 0.5, 0.5)];
eq(nbaMarketForProp(pick, two, NOW).state, 'thin', 'two books are thin');
const three = nbaMarketForProp(pick, [...two, b], NOW);
ok(three.state === 'supported' && three.books.some((x) => x.book === 'kalshi'), 'Kalshi is the third book');

// Audit replay: three books exact at 26.5, Kalshi rungs only at 24.5 / 29.5.
// A rung that is not the slip's line must not lower the chance or drop the pick.
const pick26 = { ...pick, threshold: 26.5 };
const at = (name, over) => ({ ...book(name, over, 1 - over), threshold: 26.5 });
const three26 = [at(NBA_BOOKS[0], 0.57), at(NBA_BOOKS[1], 0.58), at(NBA_BOOKS[2], 0.56)];
const rung = (t, over) => ({ ...b, threshold: t, over_probability: over, under_probability: 1 - over });
const before26 = nbaMarketForProp(pick26, three26, NOW), with26 = nbaMarketForProp(pick26, [...three26, rung(24.5, 0.66), rung(29.5, 0.33)], NOW);
eq([with26.state, with26.low, with26.probability, with26.method, with26.book_count], [before26.state, before26.low, before26.probability, 'exact', 3], 'an off-line Kalshi rung is not a book');
const exact26 = nbaMarketForProp(pick26, [...three26, rung(26.5, 0.6)], NOW);
eq([exact26.book_count, exact26.method, exact26.low], [4, 'exact', 0.56], 'an exact Kalshi rung counts');

// Either team order ties a Kalshi event to the PropLine game.
const flipped = await readKalshiProps({ events, now: NOW, env: {}, fetchJson: async (url) => {
  const s = new URL(url).searchParams.get('series_ticker');
  return { events: s === 'KXNBAREB' ? [{ event_ticker: 'KXNBAREB-26DEC03BOSNYK', markets: ladder('Jayson Tatum', 'rebounds', [[8, 46, 49]]) }] : [], cursor: '' };
} });
eq(flipped.quotes.length, 1, 'home-first ticker still matches');

// A slow Kalshi does not hold the board past the budget.
const t0 = Date.now();
const slow = await readKalshiProps({ events, now: NOW, env: {}, fetchJson: async (url) => {
  const s = new URL(url).searchParams.get('series_ticker');
  if (s === 'KXNBAREB') return { events: kalshi.KXNBAREB, cursor: '' };
  return new Promise(() => {});
} });
ok(Date.now() - t0 < KALSHI_PROPS.budgetMs + 1500 && slow.timed_out === true, 'stops at the time budget');
eq([slow.state, slow.quotes.length, slow.series.KXNBAPTS.error, slow.series.KXNBAREB.error], ['ok', 1, 'timeout', undefined], 'keeps what was read');

// Kalshi's ladder is not a main line in the line history (rungs jump between scans).
ok(/q\.book === 'kalshi'/.test(readFileSync(new URL('../lib/sports/line-history.mjs', import.meta.url), 'utf8')), 'line history leaves the ladder out');

// The Owner Settings switch reaches the props scan and the board.
eq(runtimeEnvOverrides({ values: { SPORTS_KALSHI_PROPS: false } }), { SPORTS_KALSHI_PROPS: '0' }, 'Owner Settings switch');
ok(/const SITE_SWITCH_KEYS = \[[^\]]*"SPORTS_KALSHI_PROPS"/.test(readFileSync(new URL('../sports/api/auth/[action].js', import.meta.url), 'utf8')), 'board reads the site switch');
ok(/SPORTS_KALSHI_PROPS/.test(readFileSync(new URL('./refresh-sports-props.mjs', import.meta.url), 'utf8')), 'hourly scan reads it');
ok(/SITE_KEYS = \['SPORTS_LINE_HISTORY', 'SPORTS_STALE_LINE'[,\]]/.test(readFileSync(new URL('./sports-ingest.mjs', import.meta.url), 'utf8')), 'data job reads the stale-line switch');

console.log(`sports-kalshi-props-smoke: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
