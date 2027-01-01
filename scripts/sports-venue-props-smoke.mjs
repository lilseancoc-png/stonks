#!/usr/bin/env node
// Kalshi / Polymarket player-prop ladders (lib/sports/venue-props.mjs,
// 2026-12-10): rung parsing, the curve (non-increasing mids, probit fit,
// chance at any line), the read with game matching and failures, the line
// history's extra book rows at PrizePicks' line, the combo check and the
// switch wiring. Offline fixtures in the venues' documented shapes (checked
// live 2026-12-10). Run by sports-venue-games-smoke.
import { readFileSync } from 'node:fs';
import {
  readVenueProps, venuePropsOn, parseLadderRung, cleanRungs, fitLadder, ladderChance, rungCost, gammaRung, ladderSeries,
  ladderView, laddersFor, ladderGridRows, comboCheck, venuePropsLine,
} from '../lib/sports/venue-props.mjs';
import { collectScan } from '../lib/sports/line-history.mjs';
import { venueComboChecks } from '../lib/sports/payout-compare.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { sportsReadOnlyStore } from '../lib/mcp/read-only-store.mjs';

let failures = 0;
const ok = (cond, msg) => { if (cond) console.log('ok   ' + msg); else { failures++; console.error('FAIL ' + msg); } };
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const NOW = Date.parse('2026-12-10T17:00:00Z');
const START = new Date(NOW + 5 * 3600000).toISOString();
const G = { game_id: 'g1', sport: 'nba', season: 2027, status: 'scheduled', start_utc: START, local_date: '2026-12-10', home_team: 'orl', away_team: 'chi' };

// ---- rungs and series ------------------------------------------------------------
ok(near(parseLadderRung({ yes_sub_title: 'Franz Wagner: 35+', floor_strike: 34.5 }).line, 34.5) && parseLadderRung({ yes_sub_title: 'Franz Wagner: 35+' }).name === 'Franz Wagner', '"Name: 35+" reads as over 34.5');
ok(parseLadderRung({ yes_sub_title: 'Paolo Banchero', title: 'Paolo Banchero: Double Double', floor_strike: 0.5 })?.line === 0.5, 'a double-double: the name with floor 0.5');
ok(parseLadderRung({ yes_sub_title: 'Tommy DeVito', floor_strike: 1, strike_type: 'greater_or_equal' })?.line === 0.5 && parseLadderRung({ yes_sub_title: 'Tommy DeVito', floor_strike: 1, strike_type: 'greater' })?.line === 1.5, 'whole floors read with their strike type');
ok(!parseLadderRung({ yes_sub_title: 'NE Patriots D/ST: 1+' }) && !parseLadderRung({ yes_sub_title: 'No goalscorer', floor_strike: 0.5 }) && !parseLadderRung({ yes_sub_title: 'Tie', floor_strike: 0.5 }), 'team defenses, no goalscorer and a tie are not players');
ok(ladderSeries('nba').length === 14 && ladderSeries('nba').some((s) => s.ticker === 'KXNBAPRA' && s.stat === 'pra') && ladderSeries('nfl').some((s) => s.ticker === 'KXNFLTD' && s.stat === 'touchdowns'), 'NBA and NFL series map to our stats');
ok(ladderSeries('soccer', ['eng.1']).map((s) => s.ticker).join() === 'KXEPLGOAL' && ladderSeries('soccer', ['uefa.champions']).length === 4, 'soccer reads only the competitions playing');
ok(gammaRung({ sportsMarketType: 'points', question: 'Franz Wagner: Points O/U 26.5', outcomes: '["Yes","No"]', line: 26.5, bestBid: 0.48, bestAsk: 0.52 })?.line === 26.5
  && !gammaRung({ sportsMarketType: 'moneyline', question: 'Bulls vs. Magic', outcomes: '["Bulls","Magic"]' }), 'gamma: player O/U lines with Yes = over, game markets skipped');

// ---- the curve -------------------------------------------------------------------
const L = { venue: 'kalshi', rungs: [[14.5, 0.84, 0.88], [19.5, 0.66, 0.69], [24.5, 0.44, 0.47], [29.5, 0.22, 0.26], [34.5, 0.08, 0.11]] };
const pts = cleanRungs(L.rungs), fit = fitLadder(pts);
ok(pts.length === 5 && pts.every((x, i) => !i || x.p <= pts[i - 1].p), 'mids kept non-increasing');
ok(cleanRungs([[1, 0.5, 0.6], [2, 0.6, 0.7], [3, 0.2, 0.3]]).map((x) => x.p).join() === '0.6,0.6,0.25', 'a rung priced above the one below is pooled with it');
ok(fit && fit.landing > 22.5 && fit.landing < 24.5 && fit.sd > 6 && fit.sd < 11, 'probit fit: landing near the 50% point, a sane spread');
ok(!fitLadder([{ line: 24.5, p: 0.5 }]) && !fitLadder([{ line: 1, p: 0.3 }, { line: 2, p: 0.6 }]), 'no fit from one rung or a rising curve');
ok(ladderChance(L, 24.5).source === 'rung' && near(ladderChance(L, 24.5).p, 0.455), 'on a rung: its mid');
const mid = ladderChance(L, 26.5);
ok(mid.source === 'between' && mid.p < 0.455 && mid.p > 0.25, 'between rungs: interpolated on the probit scale');
ok(ladderChance(L, 10).source === 'curve' && ladderChance(L, 40) === null && ladderChance(L, 3) === null, 'past the ends: the curve within one rung gap, else nothing');
const rc = rungCost(L, 24.5, 'over');
ok(near(rc.cost, 0.47 + 0.02) && rungCost(L, 26.5) === null, 'a rung costs its ask plus Kalshi’s fee; off a rung, no price');
ok(near(rungCost(L, 24.5, 'under').ask, 0.56), 'the Under is the No side: 1 - the yes bid');
const lv = ladderView(L, { line: 24.5 });
ok(lv.rungs.length === 5 && lv.at_line.over_chance === 0.455 && lv.at_line.over_cost != null && lv.tradable, 'ladder view: rungs, curve and the chance at a line');

// ---- the read ------------------------------------------------------------------------
const km = (label, bid, ask, extra = {}) => ({ yes_sub_title: label, yes_bid_dollars: String(bid), yes_ask_dollars: String(ask), volume_fp: '120', open_interest_fp: '40', status: 'active', ...extra });
const PTS = { event_ticker: 'KXNBAPTS-26DEC10CHIORL', title: 'Chicago vs Orlando: Points', markets: [
  km('Franz Wagner: 15+', 0.84, 0.88), km('Franz Wagner: 20+', 0.66, 0.69), km('Franz Wagner: 25+', 0.44, 0.47), km('Franz Wagner: 30+', 0.22, 0.26), km('Franz Wagner: 35+', 0.08, 0.11),
  km('Franz Wagner: 40+', 0.01, 0.30), // wide: dropped
  km('Josh Giddey: 15+', 0.50, 0.53)] };
const OTHER = { event_ticker: 'KXNBAPTS-26DEC10BOSNY', markets: [km('Jalen Brunson: 25+', 0.5, 0.52)] };
const fetchJson = async (url) => {
  if (url.includes('series_ticker=KXNBAPTS')) return { events: [PTS, OTHER] };
  if (url.includes('gamma-api')) return [{ title: 'Bulls vs. Magic', teams: [{ name: 'Bulls', abbreviation: 'chi' }, { name: 'Magic', abbreviation: 'orl' }], startTime: START,
    markets: [{ sportsMarketType: 'points', question: 'Franz Wagner: Points O/U 24.5', outcomes: '["Yes","No"]', line: 24.5, bestBid: 0.45, bestAsk: 0.5, volumeNum: 900 }] }];
  return { events: [] };
};
const rec = await readVenueProps({ sport: 'nba', games: [G], now: NOW, fetchJson, env: {} });
const wag = laddersFor(rec, { gameId: 'g1', name: 'Franz Wagner', stat: 'points' });
ok(rec.state === 'ok' && rec.venues.kalshi.matched === 1 && rec.venues.kalshi.wide === 1, 'read: the stored game matched, the other skipped, the wide rung counted and dropped');
ok(wag.length === 2 && wag.find((l) => l.venue === 'kalshi').rungs.length === 5 && wag.find((l) => l.venue === 'kalshi').fit && wag.find((l) => l.venue === 'polymarket_intl').rungs.length === 1, 'Kalshi ladder with a curve, Polymarket International one line');
const line = venuePropsLine(rec);
ok(/kalshi=ok/.test(line) && !/wagner|giddey|orl|chi|24\.5/i.test(line), 'public log line: counts only');
let called = 0;
const off = await readVenueProps({ sport: 'nba', games: [G], now: NOW, fetchJson: async () => { called++; return {}; }, env: { SPORTS_PM_PROPS: '0' } });
const none = await readVenueProps({ sport: 'nba', games: [{ ...G, start_utc: new Date(NOW + 90 * 3600000).toISOString() }], now: NOW, fetchJson: async () => { called++; return {}; }, env: {} });
ok(off.state === 'off' && none.state === 'no_games' && called === 0 && !venuePropsOn({ SPORTS_PM_PROPS: '0' }) && venuePropsOn({}), 'switch off or no game ahead: no request');
const down = await readVenueProps({ sport: 'nba', games: [G], now: NOW, fetchJson: async () => { throw Object.assign(new Error('x'), { status: 429 }); }, env: {} });
ok(down.state === 'unavailable' && down.venues.kalshi.error === 'http_429' && !Object.keys(down.games).length, 'venues down: unavailable, never throws');
const soccer = await readVenueProps({ sport: 'soccer', games: [{ game_id: 's1', status: 'scheduled', start_utc: START, league: 'eng.1', home_team: 'ars', away_team: 'che' }], now: NOW,
  fetchJson: async (url) => { called++; return { events: [] }; }, env: {} });
ok(soccer.venues.kalshi.requests === 1, 'soccer: one series for one league playing');

// ---- line history: an extra book at PrizePicks' line ---------------------------------------
const view = { line_history_input: { matched: [
  { game_id: 'g1', player_id: 'p9', stat: 'points', threshold: 26.5, start_utc: START, player_name: 'Franz Wagner', event_id: 'pl1' },
  { game_id: 'g1', player_id: 'p7', stat: 'points', threshold: 15.5, start_utc: START, player_name: 'Someone Else', event_id: 'pl1' }] } };
const scan = collectScan({ sport: 'nba', view, sources: { lines: { state: 'ok' } }, now: NOW, ladders: rec });
const s9 = [...scan.days.values()][0].series.get('g1|p9|points');
ok(s9.xb.get('kalshi') && s9.xb.get('kalshi').line === 26.5 && near(s9.xb.get('kalshi').p, mid.p, 2e-3) && s9.xb.get('kalshi').over === null, 'Kalshi row at PrizePicks’ 26.5: chance read off the ladder, no price off a rung');
ok(s9.xb.get('polymarket_intl') === undefined, 'Polymarket International’s one line at 24.5 gives no chance at 26.5 (no curve)');
ok(!s9.bk.size && ![...scan.days.values()][0].series.get('g1|p7|points').xb.size, 'never in the books’ own rows; a player with no ladder gets none');
const exact = ladderGridRows(rec, () => ({ game_id: 'g1', player_id: 'p9', line: 24.5, date: '2026-12-10' }));
ok(exact.find((r) => r.book === 'kalshi').over != null && exact.find((r) => r.book === 'polymarket_intl').p === 0.475, 'on a rung: American prices after the fee; Polymarket International at its own line');
ok(!collectScan({ sport: 'nba', view, sources: {}, now: NOW, ladders: null }).days.size || ![...collectScan({ sport: 'nba', view, sources: {}, now: NOW }).days.values()][0].series.get('g1|p9|points').xb.size, 'no ladders: no extra row');

// ---- combo check -----------------------------------------------------------------------------
const cc = comboCheck({ venue: 'kalshi', legs: [{ over: 0.55, side: 'over' }, { over: 0.6, side: 'under' }], typed: 0.25 });
ok(near(cc.own_chance_all, 0.22) && cc.own_fair_cents === 22 && cc.markup > 0.15 && cc.cost_after_fee_cents > 25, 'combo check: own singles multiplied, typed price after the fee, markup');
ok(comboCheck({ venue: 'kalshi', legs: [{ over: 0.5, side: 'over' }, { over: null, side: 'over' }] }).own_fair_cents === null, 'a leg with no ladder: no fair price');
ok(near(comboCheck({ venue: 'kalshi', legs: [{ over: 0.5, side: 'over' }, { over: 0.5, side: 'over' }], linkRatio: 1.2 }).own_chance_all, 0.3), 'same-game legs scaled by the books’ link');
const load = async (kind) => (kind === 'venue-props' ? rec : kind === 'players' ? { players: [{ player_id: 'p9', name: 'Franz Wagner' }] } : null);
const checks = await venueComboChecks({ load, picks: [{ sport: 'nba', player_id: 'p9', game_id: 'g1', stat: 'points', side: 'over', threshold: 24.5 }], venues: [{ operator: 'kalshi', combo_price: 0.5 }], env: {} });
ok(checks.length === 2 && checks[0].venue === 'kalshi' && near(checks[0].leg_chances[0], 0.455) && checks[0].typed_cents === 50 && checks[1].ladders_from, 'combo check reads each venue’s ladder for the pick');

// ---- wiring --------------------------------------------------------------------------------
ok(sportsKey('venue-props', { sport: 'nba' }) === '_stonks/sports/v1/nba/venue-props.json', 'store key');
const ro = sportsReadOnlyStore({ rawGet: async () => Buffer.from('{}'), backend: 'r2' });
let readable = true;
try { await ro.rawGet('_stonks/sports/v1/nfl/venue-props.json'); } catch { readable = false; }
ok(readable, 'the MCP can read the record');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_PM_PROPS", scope: "site"/.test(settings) && /SPORTS_PM_PROPS: "0"/.test(settings) && /"SPORTS_PM_PROPS"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch, its off value and the site switch list');
const scan2 = read('./refresh-sports-props.mjs');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_PM_PROPS'/.test(scan2) && /readVenueProps\(/.test(scan2) && /recordLineHistory\(\{ store, sport, view, sources, now, ladders, closing: true, clock: Date\.now \}\)/.test(scan2), 'the props scan reads the switch, the ladders and passes them to the line history');
ok(/ladderView\(/.test(read('../lib/mcp/sports-books-tools.mjs')) && /combo_price/.test(read('../lib/mcp/sports-books-tools.mjs')) && /combo_price/.test(read('../lib/sports/http.mjs')), 'MCP compare_books ladders; combo price in the MCP and the route');
ok(/data-sp-cmp-cents/.test(read('../scripts/render/sports-client.mjs')) && /combo_check/.test(read('../scripts/render/sports-client.mjs')), 'Pick Builder: combo price inputs and the combo check line');
ok(/polymarket_intl' \|\| r\.book === 'kalshi' \? 'prediction_market'/.test(read('../lib/sports/book-grid.mjs')), 'the grid labels Polymarket International a prediction market');

ok(/field === 'xb' && \(b === 'kalshi' \|\| b === 'polymarket_intl'\)\) continue/.test(read('../lib/sports/book-accuracy.mjs')), 'the weekly study never counts a ladder row as moving first (its line is PrizePicks’)');

if (failures) { console.error(`${failures} venue-props check(s) failed`); process.exit(1); }
console.log('sports venue props smoke: all passed');

await import('./sports-venue-futures-smoke.mjs');
