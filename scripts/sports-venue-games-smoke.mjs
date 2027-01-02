#!/usr/bin/env node
// Kalshi / Polymarket game lines (lib/sports/venue-games.mjs, 2026-12-10):
// parsing, tight-quote and fee rules, game matching, main lines, the book
// grid rows, the model comparison and the switch wiring. Offline fixtures
// in the venues' documented shapes. Run by sports-book-grid-smoke; runs
// sports-venue-props-smoke.
import { readFileSync } from 'node:fs';
import {
  readVenueGames, venueGamesOn, tightQuote, venueFee, kalshiOrderFee, kalshiHalfLine, kalshiBets, pmUsBets, gammaBets, matchVenueEvent, dropOddTotals, ODD_TOTAL_BAND,
  venueBookRow, mergeVenueRows, venueVsModel, venuePricesFor, venueGamesLine, venueKalshiSeries, VENUE_RULES, venuePages,
} from '../lib/sports/venue-games.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { sportsReadOnlyStore } from '../lib/mcp/read-only-store.mjs';
import { gameDayCard, teamsBlock } from '../lib/sports/game-day.mjs';

let failures = 0;
const ok = (cond, msg) => { if (cond) console.log('ok   ' + msg); else { failures++; console.error('FAIL ' + msg); } };
const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const NOW = Date.parse('2026-12-10T17:00:00Z');
const START = new Date(NOW + 5 * 3600000).toISOString();
const G = { game_id: 'g1', sport: 'nba', season: 2027, status: 'scheduled', start_utc: START, local_date: '2026-12-10', home_team: 'orl', away_team: 'chi' };
const GAMES = [G, { game_id: 'g2', status: 'scheduled', start_utc: new Date(NOW + 80 * 3600000).toISOString(), home_team: 'bos', away_team: 'ny' }];

// ---- rules -------------------------------------------------------------------
ok(tightQuote(0.40, 0.42) && !tightQuote(0.30, 0.45) && !tightQuote(0.02, 0.05) && !tightQuote(0.95, 0.98) && !tightQuote(0.5, 0.49), 'tight quotes only: 10c wide at most, 3c to 97c');
ok(near(venueFee('kalshi', 0.5), 0.02) && near(venueFee('polymarket_us', 0.5, 0.11), 0.0275) && near(venueFee('polymarket_us', 0.5, 9), 0.0275) && venueFee('polymarket_intl', 0.5) === 0, 'fees: Kalshi 0.07, Polymarket US its rate (0.11 fallback), International none');
// 2026-12-13 audit: Kalshi rounds its fee UP to the cent per order of C
// contracts (ceil(0.07 x C x P x (1 - P)) cents); one contract when no size.
ok(near(kalshiOrderFee(0.5, 1), 0.02) && near(kalshiOrderFee(0.5, 4), 0.07) && near(kalshiOrderFee(0.5, 100), 1.75) && near(kalshiOrderFee(0.03, 1), 0.01), 'Kalshi order fee: rounded up to the cent (7 cents on 4 at 50c, not 8; 1 cent on one 3c contract)');
ok(near(venueFee('kalshi', 0.5, null, { contracts: 100 }), 0.0175) && near(venueFee('kalshi', 0.42), 0.02) && near(venueFee('kalshi', 0.42, null, { contracts: 10 }), 0.018) && venueFee('kalshi', 1) === 0, 'per contract: the order fee over its size, a cent or two on one contract');
ok(kalshiHalfLine({ floor_strike: 217.5 }) === 217.5 && kalshiHalfLine({ floor_strike: 4, strike_type: 'greater' }) === 4.5 && kalshiHalfLine({ floor_strike: 5, strike_type: 'greater_or_equal' }) === 4.5
  && kalshiHalfLine({ yes_sub_title: 'Over 2.5 goals' }) === 2.5 && kalshiHalfLine({ floor_strike: 4 }) === null, 'Kalshi lines read as half points');
ok(venueKalshiSeries('nba').map((s) => s.ticker).join() === 'KXNBAGAME,KXNBASPREAD,KXNBATOTAL,KXNBATEAMTOTAL', 'Kalshi NBA series: winner, spread, total, team total');
ok(venueKalshiSeries('soccer', ['eng.1']).length === 4 && venueKalshiSeries('soccer', ['eng.1'])[2].ticker === 'KXEPLTOTAL', 'soccer reads only the competitions playing');

// ---- fixtures -----------------------------------------------------------------
const km = (label, ticker, bid, ask, extra = {}) => ({ yes_sub_title: label, ticker, yes_bid_dollars: String(bid), yes_ask_dollars: String(ask), volume_fp: '100', open_interest_fp: '50', status: 'active', ...extra });
const EV = 'KXNBA?-26DEC10CHIORL';
const KALSHI = {
  KXNBAGAME: [{ event_ticker: EV.replace('?', 'GAME'), markets: [km('Chicago', 'KXNBAGAME-26DEC10CHIORL-CHI', 0.40, 0.42), km('Orlando', 'KXNBAGAME-26DEC10CHIORL-ORL', 0.57, 0.59)] }],
  KXNBASPREAD: [{ event_ticker: EV.replace('?', 'SPREAD'), markets: [km('Orlando wins by over 4.5 points', 'KXNBASPREAD-26DEC10CHIORL-ORL5', 0.48, 0.51, { floor_strike: 4.5, strike_type: 'greater' })] }],
  KXNBATOTAL: [{ event_ticker: EV.replace('?', 'TOTAL'), markets: [km('Over 217.5 points', 'KXNBATOTAL-26DEC10CHIORL-217', 0.50, 0.52, { floor_strike: 217.5 }),
    km('Over 230.5 points', 'KXNBATOTAL-26DEC10CHIORL-230', 0.20, 0.22, { floor_strike: 230.5 }), km('Over 240.5 points', 'KXNBATOTAL-26DEC10CHIORL-240', 0.30, 0.45, { floor_strike: 240.5 })] }],
  KXNBATEAMTOTAL: [{ event_ticker: EV.replace('?', 'TEAMTOTAL'), markets: [km('Chicago over 108.5 points', 'KXNBATEAMTOTAL-26DEC10CHIORL-CHI109', 0.49, 0.52, { floor_strike: 108.5 })] }],
};
const side = (long, description, name, abbreviation) => ({ long, description, ...(name ? { team: { name, abbreviation } } : {}) });
const PMUS = [{
  teams: [{ name: 'Chicago Bulls', abbreviation: 'CHI', ordering: 'away' }, { name: 'Orlando Magic', abbreviation: 'ORL', ordering: 'home' }], startTime: START,
  markets: [
    { marketType: 'moneyline', sportsMarketType: 'basketball_team_full_game_winner', feeCoefficient: 0.11, bestBidQuote: { value: 0.58 }, bestAskQuote: { value: 0.60 },
      marketSides: [side(true, 'Orlando Magic', 'Orlando Magic', 'ORL'), side(false, 'Chicago Bulls', 'Chicago Bulls', 'CHI')] },
    { marketType: 'spreads', sportsMarketType: 'basketball_team_full_game_spread', line: -4.5, feeCoefficient: 0.11, bestBidQuote: { value: 0.49 }, bestAskQuote: { value: 0.51 },
      marketSides: [side(true, '-4.50', 'Orlando Magic', 'ORL'), side(false, '+4.50', 'Chicago Bulls', 'CHI')] },
    { marketType: 'totals', sportsMarketType: 'basketball_team_full_game_total', line: 217.5, feeCoefficient: 0.11, bestBidQuote: { value: 0.47 }, bestAskQuote: { value: 0.49 },
      marketSides: [side(true, 'Over'), side(false, 'Under')] },
    { marketType: 'spreads', sportsMarketType: 'basketball_team_first_half_spread', line: -2.5, bestBidQuote: { value: 0.49 }, bestAskQuote: { value: 0.51 },
      marketSides: [side(true, '-2.50', 'Orlando Magic', 'ORL'), side(false, '+2.50', 'Chicago Bulls', 'CHI')] },
  ],
}];
const GAMMA = [{
  title: 'Bulls vs. Magic', slug: 'nba-chi-orl-2026-12-10', endDate: START,
  markets: [
    { sportsMarketType: 'moneyline', question: 'Bulls vs. Magic', outcomes: '["Bulls","Magic"]', bestBid: 0.40, bestAsk: 0.41 },
    { sportsMarketType: 'spreads', question: 'Spread: Magic (-4.5)', line: -4.5, outcomes: '["Magic","Bulls"]', bestBid: 0.50, bestAsk: 0.52 },
    { sportsMarketType: 'totals', question: 'Bulls vs. Magic: O/U 217.5', line: 217.5, outcomes: '["Over","Under"]', bestBid: 0.50, bestAsk: 0.51 },
    { sportsMarketType: 'totals', question: '1H O/U 108.5', line: 108.5, outcomes: '["Over","Under"]', bestBid: 0.50, bestAsk: 0.51 },
    { sportsMarketType: 'points', question: 'Paolo Banchero: Points O/U 24.5', line: 24.5, outcomes: '["Over","Under"]', bestBid: 0.50, bestAsk: 0.51 },
    { sportsMarketType: 'moneyline', question: 'closed', outcomes: '["Bulls","Magic"]', bestBid: 0.40, bestAsk: 0.41, closed: true },
  ],
}];
const urls = [];
const fetchJson = async (url) => {
  urls.push(url);
  const s = /series_ticker=([A-Z0-9]+)/.exec(url);
  if (s) return { events: KALSHI[s[1]] || [] };
  if (url.includes('gateway.polymarket.us/v1/sports/4/')) return { events: url.includes('offset=0') ? PMUS : [] };
  if (url.includes('gamma-api.polymarket.com') && url.includes('series_id=10345')) return GAMMA;
  return [];
};

// ---- the read -----------------------------------------------------------------
const rec = await readVenueGames({ sport: 'nba', games: GAMES, now: NOW, fetchJson, env: {} });
const row = rec.games.g1;
ok(rec.state === 'ok' && row && Object.keys(rec.games).length === 1, 'read ok; only the game inside 48 hours is matched');
ok(row && ['kalshi', 'polymarket_us', 'polymarket_intl'].every((k) => row.venues[k]?.bets.length), 'all three venues priced the game');
const K = row.venues.kalshi.bets, P = row.venues.polymarket_us.bets, I = row.venues.polymarket_intl.bets;
const kChi = K.find((b) => b.market === 'moneyline' && b.team === 'chi');
ok(kChi && near(kChi.cost, 0.42 + 0.02) && kChi.p === 0.41 && kChi.american === Math.round(100 * (1 - kChi.cost) / kChi.cost), 'Kalshi moneyline: cost = ask + fee, mid chance, American from the cost');
const kAway = K.find((b) => b.market === 'spread' && b.team === 'chi');
ok(K.some((b) => b.market === 'spread' && b.team === 'orl' && b.line === -4.5) && kAway?.line === 4.5 && near(kAway.ask, 0.52), 'Kalshi "wins by over 4.5": home -4.5 (YES), away +4.5 at 1 - bid (NO)');
ok(K.filter((b) => b.market === 'total').length === 4 && !K.some((b) => b.line === 240.5), 'Kalshi totals: both sides of each tight rung; a wide rung left out');
ok(K.some((b) => b.market === 'team_total' && b.team === 'chi' && b.line === 108.5 && b.side === 'over') && K.some((b) => b.market === 'team_total' && b.side === 'under'), 'Kalshi team total from the ticker tail');
const pOrl = P.find((b) => b.market === 'moneyline' && b.team === 'orl'), pChi = P.find((b) => b.market === 'moneyline' && b.team === 'chi');
ok(pOrl && near(pOrl.cost, 0.60 + 0.11 * 0.60 * 0.40) && pChi && near(pChi.ask, 0.42), 'Polymarket US moneyline: long side at the ask, the other side at 1 - bid, fee at the market rate');
ok(P.some((b) => b.market === 'spread' && b.team === 'orl' && b.line === -4.5) && P.some((b) => b.market === 'spread' && b.team === 'chi' && b.line === 4.5) && !P.some((b) => b.line === -2.5 || b.line === 2.5), 'Polymarket US spread from the side description; the first half left out');
ok(P.some((b) => b.market === 'total' && b.side === 'under' && near(b.ask, 0.53)), 'Polymarket US totals: Over long, Under at 1 - bid');
ok(I.every((b) => b.fee === 0) && I.some((b) => b.market === 'spread' && b.team === 'orl' && b.line === -4.5) && I.filter((b) => b.market === 'total').length === 2 && !I.some((b) => b.line === 24.5 || b.line === 108.5), 'Polymarket International: no fee; props, first half and closed markets left out');
ok(row.venues.polymarket_intl.tradable === false && row.venues.polymarket_intl.url.includes('nba-chi-orl'), 'Polymarket International is reference only, linked to its event');
ok(row.venues.kalshi.volume === 700 && row.venues.kalshi.url.startsWith('https://kalshi.com/markets/'), 'Kalshi volume summed; link to the series');

// ---- main lines and grid rows ------------------------------------------------------
const mainK = row.venues.kalshi.main;
ok(mainK.spread.home_line === -4.5 && mainK.total.line === 217.5 && mainK.moneyline.home && mainK.moneyline.away, 'Kalshi main line: spread, the total rung nearest 50%, both moneylines');
const br = venueBookRow('nba', row, 'kalshi', mainK);
ok(br.extra === true && br.home_margin === 4.5 && br.total === 217.5 && near(br.home_win, 0.58 / (0.58 + 0.41)) && br.ml.home < 0, 'grid row: extra book, home margin = minus home spread, moneyline chance from the mids');
ok(venueBookRow('mlb', row, 'kalshi', mainK).run_line === 4.5 && venueBookRow('mlb', row, 'kalshi', mainK).home_margin === null, 'MLB: the spread is the run line');
const index = [{ game_id: 'g1', start_utc: START, by_book: [{ book: 'polymarket_us', home_margin: 5, total: 216 }, { book: 'kalshi', extra: true, home_margin: 1 }] }];
mergeVenueRows(index, rec, 'nba');
const rows = index[0].by_book;
ok(rows.find((b) => b.book === 'polymarket_us').home_margin === 5 && rows.find((b) => b.book === 'kalshi').home_margin === 4.5 && rows.some((b) => b.book === 'polymarket_intl'), 'a reference book row stays; a grid-only row is replaced; a new venue is added');
const fresh = mergeVenueRows([], rec, 'nba');
ok(fresh.length === 1 && fresh[0].by_book.length === 3, 'no PropLine view: an index of the venues alone');

// ---- beside the model ------------------------------------------------------------
const normalPmf = (mean, sd, lo, hi) => { const p = []; for (let k = lo; k <= hi; k++) p.push(Math.exp(-0.5 * ((k - mean) / sd) ** 2)); const s = p.reduce((a, b) => a + b, 0); return { start: lo, p: p.map((x) => x / s) }; };
const fc = { pmf: { margin: normalPmf(3, 12, -50, 50), total: normalPmf(220, 15, 150, 290), home: normalPmf(111, 9, 70, 150), away: normalPmf(109, 9, 70, 150) }, win: { home: 0.6, away: 0.4 } };
const vv = venueVsModel(fc, G, { ...row, as_of: rec.fetched_utc }, { now: NOW + 3600000 });
ok(vv && !vv.stale && Object.keys(vv.venues).length === 3 && vv.venues.polymarket_intl.note, 'model view: three venues, fresh, the reference note kept');
const over = vv.venues.kalshi.model_vs.find((r) => r.market === 'total' && r.side === 'over');
ok(over && near(over.ev_per_dollar, over.model / over.cost - 1, 2e-4) && near(over.gap, over.model - over.venue_chance, 2e-4), 'expected return = model chance / cost - 1; gap = model - venue');
ok(vv.venues.kalshi.model_vs.every((r) => r.market !== 'team_total' && (r.market !== 'total' || r.line === 217.5)), 'the table shows main lines only');
ok(vv.value.every((r) => r.tradable && r.ev_per_dollar > 0) && vv.value.length <= VENUE_RULES.valueRows, 'value: tradable venues only, positive expected return');
ok(vv.best_prices.length && vv.best_prices.every((r) => r.tradable), 'best price across the tradable venues');
ok(venueVsModel(fc, G, { ...row, as_of: rec.fetched_utc }, { now: NOW + 4 * 3600000 }).stale === true, 'older than 3 hours reads as stale');
const vp = venuePricesFor(row, G, { market: 'spread', team: 'orl', line: -4.5 });
ok(vp.length === 3 && vp[0].cost <= vp[1].cost && vp[1].cost <= vp[2].cost && vp[0].venue === 'polymarket_intl', 'typed bet: every venue posting it, cheapest first');
ok(venuePricesFor(row, G, { market: 'total', line: 217.5, side: 'under' }).length === 3 && venuePricesFor(row, G, { market: 'spread', team: 'home', line: -3.5 }).length === 0, 'exact line and side only');

const card = gameDayCard({ sport: 'nba', game: G, view: { team_bets: { venues: vv } } });
ok(card.reasons.odds.some((x) => /^Prediction markets, cost of a \$1 payout after fees: Kalshi CHI \d+(\.\d+)?¢, ORL/.test(x) && /Polymarket US/.test(x) && !/International/.test(x)), 'game-day card: tradable venues\' moneylines after fees');
// A team with no finished game yet has no record or margin to print (2026-12-22).
const openers = teamsBlock('nba', G, { [G.home_team]: { results: { record: null, avg_margin: null }, rating: {} }, [G.away_team]: { results: { record: '2-1', last10: [4, -3, 6], avg_margin: 2.3 }, rating: {} } });
ok(!/null|undefined/.test(openers.read.join(' ')) && openers.read.some((x) => /has no finished games yet\.$/.test(x)) && openers.read.some((x) => / 2-1, 2-1 in the last 3, average margin \+2\.3\.$/.test(x)), 'team form: no "+null" margin before the first game');

// ---- soccer ------------------------------------------------------------------------
const TEAMS = { 1: { code: 'ful', name: 'Fulham', league: 'eng.1' }, 2: { code: 'bre', name: 'Brentford', league: 'eng.1' } };
const SG = { game_id: 's1', status: 'scheduled', start_utc: START, local_date: '2026-12-10', league: 'eng.1', home_team: 'ful', away_team: 'bre' };
const SOCCER = {
  KXEPLSPREAD: [{ event_ticker: 'KXEPLSPREAD-26DEC10FULBRE', title: 'Fulham vs Brentford: Spread', markets: [km('Fulham wins by more than 1.5 goals', 'KXEPLSPREAD-26DEC10FULBRE-FUL2', 0.30, 0.33, { floor_strike: 1.5 })] }],
  KXEPLGAME: [{ event_ticker: 'KXEPLGAME-26DEC10FULBRE', title: 'Fulham vs Brentford Winner?', markets: [km('Fulham', 'KXEPLGAME-26DEC10FULBRE-FUL', 0.45, 0.47), km('Brentford', 'KXEPLGAME-26DEC10FULBRE-BRE', 0.28, 0.30), km('Tie', 'KXEPLGAME-26DEC10FULBRE-TIE', 0.25, 0.27)] }],
  KXEPLTOTAL: [{ event_ticker: 'KXEPLTOTAL-26DEC10FULBRE', title: 'Fulham vs Brentford: Total Goals', markets: [km('Over 2.5 goals', 'KXEPLTOTAL-26DEC10FULBRE-2', 0.52, 0.54, { floor_strike: 2.5 })] }],
};
const srec = await readVenueGames({ sport: 'soccer', games: [SG], teams: TEAMS, now: NOW, env: {}, venues: ['kalshi'],
  fetchJson: async (url) => { const s = /series_ticker=([A-Z0-9]+)/.exec(url); return { events: (s && SOCCER[s[1]]) || [] }; } });
const sb = srec.games.s1?.venues.kalshi.bets || [];
ok(sb.some((b) => b.market === 'spread' && b.team === 'ful' && b.line === -1.5) && sb.some((b) => b.market === 'spread' && b.team === 'bre' && b.line === 1.5), 'soccer spread: club read from the label, ": Spread" dropped from the title');
ok(sb.some((b) => b.market === 'moneyline' && b.team === 'draw') && sb.some((b) => b.market === 'total' && b.line === 2.5), 'soccer: the draw and the goals total');
const sbr = venueBookRow('soccer', srec.games.s1, 'kalshi', srec.games.s1.venues.kalshi.main);
ok(sbr.ml.draw != null && near(sbr.home_win + sbr.away_win + sbr.draw, 1, 2e-4), 'soccer grid row: three-way chances add to 1');
ok(gammaBets({ sportsMarketType: 'moneyline', groupItemTitle: 'Draw (Fulham vs. Brentford)', question: 'Will Fulham vs. Brentford end in a draw?', outcomes: '["Yes","No"]', bestBid: 0.25, bestAsk: 0.26 }, SG, 'soccer', { teams: TEAMS })[0]?.team === 'draw', 'gamma soccer: the Yes/No draw market');
ok(pmUsBets({ marketType: 'drawable_outcome', sportsMarketType: 'soccer_team_full_time_winner', bestBidQuote: { value: 0.45 }, bestAskQuote: { value: 0.47 }, marketSides: [side(true, 'Yes', 'Fulham', 'FUL'), side(false, 'No', 'Fulham', 'FUL')] }, SG, 'soccer', { teams: TEAMS })[0]?.team === 'ful', 'Polymarket US soccer: a club Yes market');
ok(matchVenueEvent([{ name: 'Brentford' }, { name: 'Fulham' }], START, [SG], 'soccer', { teams: TEAMS })?.game_id === 's1' && !matchVenueEvent([{ name: 'Brentford' }, { name: 'Fulham' }], new Date(NOW + 30 * 3600000).toISOString(), [SG], 'soccer', { teams: TEAMS }), 'events match either way round, within 12 hours');

// ---- failure, off and no games ---------------------------------------------------------
let called = 0;
const off = await readVenueGames({ sport: 'nba', games: GAMES, now: NOW, fetchJson: async () => { called++; return {}; }, env: { SPORTS_PM_GAMES: '0' } });
const none = await readVenueGames({ sport: 'nba', games: [GAMES[1]], now: NOW, fetchJson: async () => { called++; return {}; }, env: {} });
ok(off.state === 'off' && none.state === 'no_games' && called === 0 && !venueGamesOn({ SPORTS_PM_GAMES: '0' }) && venueGamesOn({}), 'switch off or no game ahead: no request');
const down = await readVenueGames({ sport: 'nba', games: GAMES, now: NOW, fetchJson: async () => { throw Object.assign(new Error('x'), { status: 503 }); }, env: {} });
ok(down.state === 'unavailable' && down.venues.kalshi.error === 'http_503' && !Object.keys(down.games).length, 'every venue down: unavailable, never throws');
const line = venueGamesLine(rec);
ok(/kalshi=ok/.test(line) && !/orl|chi|magic|bulls|217/i.test(line), 'public log line: counts only');

// ---- wiring ------------------------------------------------------------------------------
ok(sportsKey('venue-games', { sport: 'nba' }) === '_stonks/sports/v1/nba/venue-games.json', 'store key');
const ro = sportsReadOnlyStore({ rawGet: async () => Buffer.from('{}'), backend: 'r2' });
let readable = true;
try { await ro.rawGet('_stonks/sports/v1/soccer/venue-games.json'); } catch { readable = false; }
ok(readable, 'the MCP can read the record');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_PM_GAMES", scope: "site"/.test(settings) && /SPORTS_PM_GAMES: "0"/.test(settings) && /"SPORTS_PM_GAMES"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch, its off value and the site switch list');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_PM_GAMES'/.test(read('./refresh-sports-props.mjs')), 'the props scan reads SPORTS_PM_GAMES');
ok(/venues: TB\.venues/.test(read('../lib/mcp/sports-tools.mjs')) && /venue_prices/.test(read('../lib/mcp/sports-tools.mjs')) && /tbVenuesHtml\(TB\)/.test(read('../scripts/render/sports-client.mjs')), 'MCP team odds and the game panel show the venues');
ok(/load\('venue-games'/.test(read('../lib/sports/read.mjs')) && /venueVsModel\(fc/.test(read('../lib/sports/team-bets.mjs')), 'the game view reads the record and sets it beside the model');

// ---- team totals never read as game totals (2026-12-10 fix) ------------------------------
const tt = (extra, sides) => pmUsBets({ marketType: 'totals', sportsMarketType: 'basketball_team_full_game_total', line: 114.5, feeCoefficient: 0.11, bestBidQuote: { value: 0.49 }, bestAskQuote: { value: 0.51 }, marketSides: sides || [side(true, 'Over'), side(false, 'Under')], ...extra }, G, 'nba');
ok(tt({ question: 'Orlando Magic Team Total: O/U 114.5', team: { name: 'Orlando Magic', abbreviation: 'ORL' } }).every((b) => b.market === 'team_total' && b.team === 'orl'), 'PM US: "team total" in the text with the market team = team total');
ok(tt({}, [side(true, 'Over', 'Orlando Magic', 'ORL'), side(false, 'Under', 'Orlando Magic', 'ORL')]).every((b) => b.market === 'team_total' && b.team === 'orl'), 'PM US: a total whose side carries a team = team total');
ok(tt({ question: 'Team total O/U 114.5' }).length === 0, 'PM US: a team total with no team is dropped, never a game total');
const vb = (line, side2 = 'over', p = 0.5) => ({ market: 'total', team: null, line, side: side2, p, cost: p + 0.02 });
const oddRow = { venues: { kalshi: { bets: [vb(219.5), vb(219.5, 'under')] }, polymarket_us: { bets: [vb(116.5, 'over', 0.18), vb(108.5, 'over', 0.42), vb(225.5, 'over', 0.4), { market: 'moneyline', team: 'orl', p: 0.74 }] } } };
ok(dropOddTotals(oddRow, G) === 2 && oddRow.venues.polymarket_us.bets.map((b) => b.line ?? 'ml').join() === '225.5,ml', `a "game total" outside ${ODD_TOTAL_BAND.join('x to ')}x of Kalshi's main total is dropped (team totals read as game totals)`);
const noRef = { venues: { polymarket_us: { bets: [vb(219.5), vb(223.5, 'over', 0.42), vb(112.5, 'over', 0.56), vb(106.5, 'over', 0.49)] } } };
ok(dropOddTotals(noRef, G) === 2 && noRef.venues.polymarket_us.bets.every((b) => b.line > 200), 'with no Kalshi total, the venue\u2019s own upper group is the yardstick');
ok(dropOddTotals({ venues: { kalshi: { bets: [vb(44.5)] }, polymarket_us: { bets: [vb(41.5), vb(21.5)] } } }, { ...G, sport: 'nfl' }) === 1, 'NFL: a 21.5 team total next to a 44.5 game total is dropped');
const soc = { venues: { kalshi: { bets: [vb(1.5, 'over', 0.75), vb(2.5), vb(4.5, 'over', 0.12)] } } };
ok(dropOddTotals(soc, { ...G, sport: 'soccer' }) === 0 && soc.venues.kalshi.bets.length === 3, 'Kalshi\u2019s own totals are all kept (soccer over 1.5 and 4.5 are real lines)');

// ---- Polymarket pages under the scan's 24 MB cap (2026-12-11 fix) -----------------------------
{
  // A Polymarket US NFL event carries ~300 quarter / half markets (~1.2 MB):
  // 100 a page (37.6 MB on Dec 11) never read. NFL pages hold 10, halve after
  // an over-cap page, and stop once a whole page starts past the window.
  const urls = [];
  const ev = (h) => ({ startTime: new Date(NOW + h * 3600000).toISOString(), teams: [], markets: [] });
  const pmFetch = async (url) => {
    urls.push(url);
    const lim = Number(/limit=(\d+)/.exec(url)[1]), off = Number(/offset=(\d+)/.exec(url)[1]);
    if (lim > 5) throw new Error('provider response too large');
    return { events: Array.from({ length: lim }, (_, i) => ev(10 + (off + i) * 8)) };
  };
  const nfl = await readVenueGames({ sport: 'nfl', games: [{ ...G, sport: 'nfl', home_team: 'kc', away_team: 'buf' }], now: NOW, fetchJson: pmFetch, env: {}, venues: ['polymarket_us'] });
  const pmUrls = urls.filter((u) => u.includes('polymarket.us'));
  ok(/limit=10&offset=0/.test(pmUrls[0]) && /limit=5&offset=0/.test(pmUrls[1]), 'NFL Polymarket US: pages of 10, halved to 5 after an over-cap page');
  ok(nfl.venues.polymarket_us.state === 'ok' && nfl.venues.polymarket_us.page_size === 5 && !nfl.venues.polymarket_us.error, 'the halved pages read: ' + JSON.stringify(nfl.venues.polymarket_us));
  ok(pmUrls.length === 4 && /offset=10/.test(pmUrls[3]), 'stops once a whole page starts past the 48 + 12 hour window (events 8 hours apart: the page from 90 hours is the last read)');
  const st = { requests: 0 };
  let threw = null;
  try { await venuePages({ fetchJson: async () => { throw new Error('provider response too large'); }, url: (n, o) => `x?limit=${n}&offset=${o}`, limit: 4, maxEvents: 100, until: null, startOf: () => NaN, late: () => false, st }); } catch (err) { threw = err; }
  ok(threw && st.requests === 3 && st.page_size === 1, 'a page still too big at one event fails (4, 2, 1: three requests)');
  // Gamma: pages of 10 with an offset (one 200-event read passed 24 MB on busy days).
  const g = [];
  await readVenueGames({ sport: 'nba', games: GAMES, now: NOW, env: {}, venues: ['polymarket_intl'], fetchJson: async (url) => { g.push(url); return Array.from({ length: url.includes('offset=0') ? 10 : 3 }, () => ({ title: 'x', endDate: START, markets: [] })); } });
  ok(g.length === 2 && /limit=10&offset=0/.test(g[0]) && /limit=10&offset=10/.test(g[1]) && /order=endDate&ascending=true/.test(g[0]), 'Polymarket International read in pages of 10, soonest first');
  const big = await readVenueGames({ sport: 'nba', games: GAMES, now: NOW, env: {}, venues: ['polymarket_intl'], fetchJson: async () => { throw new Error('provider response too large'); } });
  ok(big.venues.polymarket_intl.error === 'too_large', 'an over-cap read is labeled too_large, not network');
}

if (failures) { console.error(`${failures} venue-games check(s) failed`); process.exit(1); }
console.log('sports venue games smoke: all passed');
// Their player-prop ladders (lib/sports/venue-props.mjs, 2026-12-10).
await import('./sports-venue-props-smoke.mjs');
