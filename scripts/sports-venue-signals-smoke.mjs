#!/usr/bin/env node
// Prediction-market signals (lib/sports/venue-signals.mjs, 2026-12-10):
// dated points only on change, the money / thin / price / line flags over the
// open and the last-3-hours windows, the game and day views, grading against
// the closing chance (win, loss, push, soccer's away-or-draw side), the
// summary's verdict bar, trimming, and the switch / store / MCP / page wiring.
// Offline fixtures in the venue-games record's shape. Run by
// sports-venue-futures-smoke.
import { readFileSync } from 'node:fs';
import {
  pointOf, updateSignals, movesOf, gameSignals, daySignals, slateSignals, resultOf, gradeSignals, signalsSummary,
  venueSignalsLine, venueSignalsOn, SIGNAL_RULES,
} from '../lib/sports/venue-signals.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { sportsReadOnlyStore } from '../lib/mcp/read-only-store.mjs';
import { venueVsModel } from '../lib/sports/venue-games.mjs';

let failures = 0;
const ok = (cond, msg) => { if (cond) console.log('ok   ' + msg); else { failures++; console.error('FAIL ' + msg); } };
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const H = 3600000;
const START = '2026-12-11T00:30:00Z';
const T0 = Date.parse('2026-12-10T12:00:00Z');

// A venue row as venue-games.mjs writes it.
const kalshi = ({ home, spLine = -4.5, cover = 0.5, tot = 221.5, over = 0.5, vol, vml, vsp = 0, vtot = 0, oi = 5000 }) => ({
  bets: [{}], volume: vol, open_interest: oi, volume_by: { moneyline: vml, spread: vsp, total: vtot },
  main: { moneyline: { home: { p: home }, away: { p: 1 - home } }, spread: { home_line: spLine, home: { p: cover }, away: { p: 1 - cover } }, total: { line: tot, over: { p: over }, under: { p: 1 - over } } },
});
const pmus = ({ home }) => ({ bets: [{}], main: { moneyline: { home: { p: home }, away: { p: 1 - home } } } });
const rec = (iso, venues, games = null) => ({ state: 'ok', sport: 'nba', fetched_utc: iso, games: games || { g1: { home: 'orl', away: 'chi', start_utc: START, venues } } });

// ---- points ------------------------------------------------------------------------------
const p = pointOf('2026-12-10T12:00:00Z', kalshi({ home: 0.6, vol: 1000, vml: 800, vsp: 150, vtot: 50 }));
ok(p.length === 11 && near(p[3], 0.6) && p[4] === -4.5 && near(p[5], 0.5) && p[6] === 221.5 && p[8] === 800 && p[1] === 1000 && p[2] === 5000, 'a point keeps volume, open interest, the three main chances and volume per market');
const soc = pointOf('x', { main: { moneyline: { home: { p: 0.5 }, away: { p: 0.25 }, draw: { p: 0.3 } } } });
ok(near(soc[3], 0.5 / 1.05), 'a three-way book is scaled to 100% before the home chance is kept');
ok(pointOf('x', { main: { moneyline: { home: { p: 0.5 }, away: { p: 0.2 } } } })[3] == null, 'a book far from 100% gives no chance');

// ---- update: only on change, before the game only -----------------------------------------
let r = updateSignals(null, rec('2026-12-10T12:00:00Z', { kalshi: kalshi({ home: 0.6, vol: 1000, vml: 800 }), polymarket_us: pmus({ home: 0.6 }) }), T0);
r = updateSignals(r, rec('2026-12-10T13:00:00Z', { kalshi: kalshi({ home: 0.6, vol: 1000, vml: 800 }), polymarket_us: pmus({ home: 0.6 }) }), T0 + H);
ok(r.series['g1|kalshi'].pts.length === 1 && r.series['g1|polymarket_us'].pts.length === 1, 'an unchanged read adds no point');
r = updateSignals(r, rec('2026-12-10T19:00:00Z', { kalshi: kalshi({ home: 0.68, vol: 3200, vml: 2500, spLine: -5.5, tot: 221.5, over: 0.56, vtot: 300 }), polymarket_us: pmus({ home: 0.67 }) }), T0 + 7 * H);
r = updateSignals(r, rec('2026-12-10T23:00:00Z', { kalshi: kalshi({ home: 0.7, vol: 3500, vml: 2700, spLine: -5.5, tot: 221.5, over: 0.57, vtot: 400 }), polymarket_us: pmus({ home: 0.71 }) }), T0 + 11 * H);
const late = updateSignals(r, rec('2026-12-11T01:00:00Z', { kalshi: kalshi({ home: 0.9, vol: 9000, vml: 8000 }) }), T0 + 13 * H);
ok(late.series['g1|kalshi'].pts.length === 3, 'a read after the start adds nothing (pre-game only)');
ok(r.sport === 'nba' && r.version === 'venue-signals-1' && r.series['g1|kalshi'].home === 'orl', 'the record carries sport, version and each series\' teams');

// ---- moves -------------------------------------------------------------------------------
const km = movesOf(r.series['g1|kalshi'], { at: Date.parse('2026-12-10T23:30:00Z') });
const ml = km.find((m) => m.window === 'open' && m.market === 'moneyline');
ok(ml && ml.flag === 'money' && ml.side === 'home' && near(ml.from, 0.6) && near(ml.to, 0.7) && ml.volume_added === 1900 && ml.volume_scope === 'market', 'money: 10 points on 1,900 contracts in the moneyline itself');
ok(km.some((m) => m.market === 'spread' && m.flag === 'line' && m.from_line === -4.5 && m.to_line === -5.5), 'line: the main spread moved, so its chances are not compared');
const tot = km.find((m) => m.window === 'open' && m.market === 'total');
ok(tot && tot.flag === 'thin' && tot.side === 'over' && tot.volume_added === 400, 'thin: a 7-point total move on 400 traded');
ok(km.some((m) => m.window === 'recent') === false || km.filter((m) => m.window === 'recent').every((m) => Date.parse(m.since_utc) <= Date.parse('2026-12-10T20:00:00Z')), 'recent: measured from the last point 3+ hours before the newest');
const pm = movesOf(r.series['g1|polymarket_us'], { at: Date.parse('2026-12-10T23:30:00Z') }).find((m) => m.window === 'open');
ok(pm && pm.flag === 'price' && pm.volume_added == null, 'price: Polymarket US reports no volume');
const down = movesOf({ venue: 'kalshi', pts: [['2026-12-10T12:00:00Z', 0, 0, 0.55, null, null, null, null, 0, null, null], ['2026-12-10T18:00:00Z', 2000, 0, 0.45, null, null, null, null, 1500, null, null]] });
ok(down[0].side === 'away' && near(down[0].from, 0.45) && near(down[0].to, 0.55), 'a home drop is the away side rising');
const socDown = movesOf({ venue: 'kalshi', league: 'eng.1', pts: [['2026-12-10T12:00:00Z', 0, 0, 0.5, null, null, null, null, 0, null, null], ['2026-12-10T18:00:00Z', 2000, 0, 0.4, null, null, null, null, 1500, null, null]] });
ok(socDown[0].side === 'away_or_draw', 'soccer: a home drop is the away-or-draw side');
const small = movesOf({ venue: 'kalshi', pts: [['2026-12-10T12:00:00Z', 0, 0, 0.55, null, null, null, null, 0, null, null], ['2026-12-10T18:00:00Z', 9000, 0, 0.59, null, null, null, null, 9000, null, null]] });
ok(!small.length, `a move under ${SIGNAL_RULES.minMove * 100} points is no signal`);
const gameVol = movesOf({ venue: 'polymarket_intl', pts: [['2026-12-10T12:00:00Z', 1000, null, 0.5, null, null, null, null, null, null, null], ['2026-12-10T18:00:00Z', 2500, null, 0.6, null, null, null, null, null, null, null]] });
ok(gameVol[0].flag === 'money' && gameVol[0].volume_scope === 'game', 'a venue with game volume only measures the game\'s');

// ---- views ---------------------------------------------------------------------------------
const NOWV = Date.parse('2026-12-10T23:30:00Z');
const gs = gameSignals(r, 'g1', { now: NOWV, sport: 'nba' });
ok(gs && gs.home === 'orl' && gs.away === 'chi' && gs.venues.kalshi.volume === 3500 && gs.venues.kalshi.reads === 3 && gs.venues.kalshi.path.length === 3, 'the game view: teams, volume, reads and the path');
ok(gs.moves[0].flag === 'money' && gs.money_moved.length >= 1 && /never a pick/.test(gs.rules), 'money moves first, and the rules say context only');
ok(gameSignals(r, 'nope') == null && gameSignals(null, 'g1') == null, 'no series: no view');
const day = daySignals(r, { date: '2026-12-10', now: NOWV, sport: 'nba' });
ok(day && day.games.length === 1 && day.games[0].venues.kalshi.volume === 3500 && day.money_moved >= 1 && !day.moves.some((m) => m.flag === 'price'), 'the day view (game in ET on Dec 10) leaves price-only moves out');
ok(daySignals(r, { date: '2026-12-11', now: NOWV }) == null, 'another ET day: nothing');
ok(daySignals(r, { gameId: 'g1', now: NOWV }).moves.some((m) => m.flag === 'price'), 'one game: every move, price-only too');
ok(slateSignals(r, { now: NOWV }).every((m) => m.flag === 'money' || m.flag === 'line'), 'the slate list holds money and line moves only');

// ---- grading -------------------------------------------------------------------------------
const final = (h, a) => ({ game_id: 'g1', status: 'final', home_score: h, away_score: a, local_date: '2026-12-10' });
ok(resultOf({ market: 'moneyline', side: 'home' }, final(110, 100)) === 'win' && resultOf({ market: 'moneyline', side: 'away' }, final(110, 100)) === 'loss', 'moneyline sides');
ok(resultOf({ market: 'moneyline', side: 'away_or_draw' }, final(1, 1)) === 'win' && resultOf({ market: 'moneyline', side: 'away' }, final(20, 20)) === 'push', 'soccer away-or-draw wins a draw; a tie pushes the plain side');
ok(resultOf({ market: 'spread', side: 'home', line: -5.5 }, final(110, 104)) === 'win' && resultOf({ market: 'spread', side: 'home', line: -6 }, final(110, 104)) === 'push' && resultOf({ market: 'spread', side: 'away', line: -5.5 }, final(110, 106)) === 'win', 'spread: home line, push on the number');
ok(resultOf({ market: 'moneyline', side: 'home' }, { ...final(2, 1), extra_time: true }) === 'loss' && resultOf({ market: 'moneyline', side: 'away_or_draw' }, { ...final(2, 1), extra_time: true }) === 'win' && resultOf({ market: 'total', side: 'over', line: 2.5 }, { ...final(2, 1), extra_time: true }) == null, 'soccer extra time: a draw on 90 minutes, the total not graded');
ok(resultOf({ market: 'total', side: 'over', line: 221.5 }, final(120, 102)) === 'win' && resultOf({ market: 'total', side: 'under', line: 222 }, final(120, 102)) === 'push', 'totals');
const g = JSON.parse(JSON.stringify(r));
ok(gradeSignals(g, [{ ...final(110, 100), status: 'scheduled' }], { now: NOWV }) === 0 && g.entries.length === 0, 'a game not final is not graded');
const added = gradeSignals(g, [final(112, 104)], { now: Date.parse('2026-12-11T04:00:00Z'), sport: 'nba' });
const money = g.entries.find((e) => e.flag === 'money');
ok(added >= 3 && money && money.result === 'win' && near(money.to, 0.7) && g.entries.filter((e) => e.flag === 'graded').length === 2, 'graded once per series: the open moves at the start, and a done marker per venue');
ok(!g.entries.some((e) => e.flag === 'line'), 'line moves are not graded');
ok(gradeSignals(g, [final(112, 104)], { now: Date.parse('2026-12-11T05:00:00Z') }) === 0, 'a graded series is not graded again');
ok(g.summary.money.n === 1 && g.summary.money.verdict === 'not_enough' && g.summary.money_by_market.moneyline?.n === 1 && g.summary.money_by_size['8-12']?.n === 1, 'summary: money moves by market and size, no verdict under 30');
const many = (win) => Array.from({ length: 40 }, (_, i) => ({ flag: 'money', market: 'moneyline', venue: 'kalshi', move: 0.06, from: 0.5, to: 0.56, result: i < win ? 'win' : 'loss' }));
ok(signalsSummary(many(36)).money.verdict === 'beats_close' && signalsSummary(many(10)).money.verdict === 'trails_close' && signalsSummary(many(22)).money.verdict === 'matches_close', 'from 30 graded: beats, trails or matches the closing chance');
ok(signalsSummary(many(36)).money.brier_close != null, 'Brier at the open and the close');
const old = { ...g, entries: [{ game_id: 'x', date: '2026-01-01', venue: 'kalshi', flag: 'graded' }, ...g.entries] };
gradeSignals(old, [], { now: Date.parse('2026-12-11T05:00:00Z') });
ok(!old.entries.some((e) => e.date === '2026-01-01'), `entries older than ${SIGNAL_RULES.keepDays} days are dropped`);
const gone = updateSignals(r, null, Date.parse(START) + (SIGNAL_RULES.keepHoursAfter + 1) * H);
ok(!Object.keys(gone.series).length, `a series is dropped ${SIGNAL_RULES.keepHoursAfter} hours after its start`);
const longS = { series: {} };
let lr = longS;
for (let i = 0; i < SIGNAL_RULES.maxPoints + 10; i++) lr = updateSignals(lr, rec(new Date(T0 + i * 60000).toISOString(), { kalshi: kalshi({ home: 0.5 + i / 1000, vol: i, vml: i }) }), T0 + i * 60000);
ok(lr.series['g1|kalshi'].pts.length === SIGNAL_RULES.maxPoints && lr.series['g1|kalshi'].pts[0][0] === new Date(T0).toISOString(), 'trimmed to the cap, the first read kept');
ok(/0 moves graded now/.test(venueSignalsLine(r, 0)) && !/orl|chi/i.test(venueSignalsLine(r, 0)) && venueSignalsLine(null) === 'prediction-market signals off', 'the public log line holds counts only');

// ---- the game panel row carries the signals --------------------------------------------------
const vv = venueVsModel(null, { sport: 'nba', home_team: 'orl', away_team: 'chi' }, { as_of: '2026-12-10T23:00:00Z', venues: { kalshi: { bets: [{ market: 'moneyline' }], main: null } }, signals: gs }, { now: NOWV });
ok(vv && vv.signals === gs, 'venueVsModel passes the signals through to team_bets.venues');

// ---- wiring -------------------------------------------------------------------------------------
ok(venueSignalsOn({}) && !venueSignalsOn({ SPORTS_PM_SIGNALS: '0' }), 'the switch');
ok(sportsKey('venue-signals', { sport: 'nba' }).endsWith('nba/venue-signals.json'), 'store key');
const store = { rawGet: async (k) => (k.endsWith('venue-signals.json') ? '{}' : null) };
ok(await sportsReadOnlyStore(store).rawGet(sportsKey('venue-signals', { sport: 'nfl' })) != null, 'the MCP store may read it');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_PM_SIGNALS", scope: "site"/.test(settings) && /SPORTS_PM_SIGNALS: "0"/.test(settings) && /"SPORTS_PM_SIGNALS"/.test(read('../api/auth/[action].js')), 'Owner Settings site switch, its off value and the site switch list');
const scan = read('./refresh-sports-props.mjs');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_PM_SIGNALS'/.test(scan) && /updateSignals\(prior,/.test(scan) && /gradeSignals\(next, finals/.test(scan), 'the props scan reads the switch, adds the points and grades finished games');
ok(/load\('venue-signals'/.test(read('../lib/sports/read.mjs')) && /gameSignals\(signalRec/.test(read('../lib/sports/read.mjs')), 'the game view loads the record');
ok(/venue_signals: venueSignals/.test(read('../lib/mcp/sports-more-tools.mjs')) && /MONEY_MOVED/.test(read('../lib/mcp/sports-tools.mjs')), 'MCP sports_line_moves venue_signals and the sports_team_odds warning');
ok(/function tbSignalsHtml/.test(read('../scripts/render/sports-client.mjs')), 'the game panel draws them');

if (failures) { console.error(`${failures} venue-signals check(s) failed`); process.exit(1); }
console.log('sports venue signals smoke: all passed');
await import('./sports-sleeper-smoke.mjs');
