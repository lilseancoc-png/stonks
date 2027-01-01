#!/usr/bin/env node
// Kalshi / Polymarket US futures (lib/sports/venue-futures.mjs, 2026-12-10):
// team codes, a one-winner book scaled to 100%, the first Kalshi series with
// an open event, Polymarket US paging and win totals, the merged list with
// both venues, the daily history and its moves, the view the MCP returns,
// failures and the switch wiring. Offline fixtures in the venues' shapes
// (checked live 2026-12-10). Run by sports-venue-props-smoke.
import { readFileSync } from 'node:fs';
import {
  readVenueFutures, KALSHI_PACE, venueFuturesOn, venueFuturesLine, futuresView, futuresTeamCode, venueBook, mergeFutures,
  updateFuturesHistory, futuresMoves, oneWinnerChances, FAIR_METHOD, kalshiFutureOutcomes, pmUsFutureOutcomes, FUTURES_MARKETS, normName,
} from '../lib/sports/venue-futures.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { sportsReadOnlyStore } from '../lib/mcp/read-only-store.mjs';

let failures = 0;
const ok = (cond, msg) => { if (cond) console.log('ok   ' + msg); else { failures++; console.error('FAIL ' + msg); } };
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-10T17:00:00Z');
const noSleep = async () => {};

// ---- team codes ----------------------------------------------------------------------
ok(futuresTeamCode('nba', { name: 'Atlanta', abbreviation: 'ATL' }) === 'atl' && futuresTeamCode('nba', { name: 'Golden State', abbreviation: 'GSW' }) === 'gs', 'Kalshi: the city and the ticker code name our team');
ok(futuresTeamCode('nfl', { name: 'San Francisco 49ers', abbreviation: 'sf' }) === 'sf' && futuresTeamCode('nba', { name: 'New York Knicks', abbreviation: 'ny' }) === 'ny', 'Polymarket US: the nickname names our team');
ok(futuresTeamCode('nba', { name: 'Nobody', abbreviation: 'ZZZ' }) == null, 'an unknown team stays unmatched');
const reg = { ars: { code: 'ars', name: 'Arsenal', league: 'eng.1' }, liv: { code: 'liv', name: 'Liverpool', league: 'eng.1' } };
ok(futuresTeamCode('soccer', { name: 'Arsenal', abbreviation: 'ARS' }, { teams: reg, league: 'eng.1' }) === 'ars', 'soccer: the club registry names the club');
{ // A Champions League club stored under its home league still gets its code, under either venue's name (2026-12-11).
  const ucl = { ...reg, mun: { code: 'mun', name: 'Bayern Munich', league: 'ger.1' }, dor: { code: 'dor', name: 'Borussia Dortmund', league: 'ger.1' },
    bodo: { code: 'bodo', name: 'Bodo/Glimt', league: 'uefa.champions' }, slp: { code: 'slp', name: 'Slavia Prague', league: 'uefa.champions' },
    sab: { code: 'sab', name: 'Sabah FK', league: 'uefa.champions' } };
  const code = (name) => futuresTeamCode('soccer', { name }, { teams: ucl, league: 'uefa.champions' });
  ok(code('Arsenal') === 'ars' && code('FC Bayern München') === 'mun' && code('Bayern Munich') === 'mun', 'soccer: a Champions League market names a home-league club');
  ok(code('BV Borussia 09 Dortmund') === 'dor' && code('Dortmund') === 'dor' && code('FK Bodø/Glimt') === 'bodo' && code('Bodoe/Glimt') === 'bodo', 'soccer: both venues\' spellings name one club');
  ok(code('SK Slavia Praha') === 'slp' && code('Sabah Masazir') === 'sab' && code('Nobody United') == null, 'soccer: home-language names match, an unknown club stays unmatched');
  ok(futuresTeamCode('soccer', { name: 'Bayern Munich' }, { teams: ucl, league: 'eng.1' }) == null, 'soccer: a domestic market still looks only in its own league');
}
ok(normName('Luka Dončić Jr.') === 'luka doncic', 'names fold accents and suffixes');

// ---- Kalshi fixtures (shape of /events?series_ticker=…&with_nested_markets=true) ------
const km = (ticker, name, bid, ask, extra = {}) => ({ ticker, yes_sub_title: name, yes_bid_dollars: String(bid), yes_ask_dollars: String(ask), previous_price_dollars: extra.prev != null ? String(extra.prev) : undefined, volume_fp: '2451917.06', volume_24h_fp: '23431.71', open_interest_fp: '2138426.75', status: 'active', close_time: extra.close || '2027-07-30T14:00:00Z' });
const champ = { event_ticker: 'KXNBA-27', title: '2027 Pro Basketball Champion', sub_title: '2026-27', mutually_exclusive: true,
  markets: [km('KXNBA-27-OKC', 'Oklahoma City', 0.30, 0.31, { prev: 0.28 }), km('KXNBA-27-BOS', 'Boston', 0.08, 0.09), km('KXNBA-27-ATL', 'Atlanta', 0.01, 0.02), km('KXNBA-27-SAS', 'San Antonio', 0.22, 0.23), km('KXNBA-27-NYK', 'New York', 0.12, 0.13), km('KXNBA-27-BKN', 'Brooklyn', 0, 0.01), km('KXNBA-27-DEN', 'Denver', 0.20, 0.21), km('KXNBA-27-CLE', 'Cleveland', 0.10, 0.11)] };
const mvp = { event_ticker: 'KXNBAMVP-27', title: 'Pro Basketball MVP Winner', sub_title: '2026-27 season', mutually_exclusive: true,
  markets: [km('KXNBAMVP-27-VWEMBANYAMA1', 'Victor Wembanyama', 0.65, 0.66), km('KXNBAMVP-27-LDONCIC77', 'Luka Doncic', 0.23, 0.24), km('KXNBAMVP-27-SGA2', 'Shai Gilgeous-Alexander', 0.02, 0.03), km('KXNBAMVP-27-X', 'Closed Guy', 0.1, 0.2)] };
mvp.markets[3].status = 'settled';
const champOuts = kalshiFutureOutcomes('nba', FUTURES_MARKETS.nba.find((d) => d.key === 'champion'), champ);
ok(champOuts.find((o) => o.name === 'San Antonio')?.team === 'sa' && champOuts.find((o) => o.name === 'New York')?.team === 'ny' && champOuts.find((o) => o.name === 'Oklahoma City')?.prev === 0.28, 'Kalshi outcomes: team codes from the ticker, yesterday\'s price kept');
const okc = champOuts.find((o) => o.team === 'okc');
ok(near(okc.mid, 0.305) && near(okc.cost, 0.31 + 0.02) && okc.volume === 2451917 && okc.volume_24h === 23432 && okc.open_interest === 2138427, 'Kalshi outcome: mid, cost after the fee, volume and open interest');
const book = venueBook({ one: true, kind: 'team' }, champOuts);
const sum = champOuts.reduce((a, o) => a + o.mid, 0);
ok(near(book.book_sum, sum) && near(oneWinnerChances(champOuts).reduce((a, x) => a + x, 0), 1), 'a one-winner book adds up to 100%, the overround kept as book_sum');
{
  // 2026-12-31: a favorite never reads under its own bid because of longshots.
  const q = (bid, ask) => ({ bid, ask, mid: (bid + ask) / 2 });
  const field = [q(0.44, 0.46), q(0.30, 0.32), q(0.20, 0.22), ...Array.from({ length: 30 }, () => q(0, 0.01))];
  const f = oneWinnerChances(field);
  ok(f[0] >= 0.44 && f[0] <= 0.46 && f[1] >= 0.3 && f[2] >= 0.2 && near(f.reduce((a, x) => a + x, 0), 1), '30 longshots at 0 to 1 cent no longer pull a 45% favorite to 40%');
  const low = oneWinnerChances([q(0.48, 0.52), q(0.44, 0.48)]);
  ok(near(low[0], 0.52) && near(low[1], 0.48), 'a book that adds up to less than 100% moves toward the asks');
  ok(oneWinnerChances([q(0.5, 0.5), q(0.7, 0.7)]).every((x) => x > 0 && x < 1), 'no spread at all: scaled');
}
ok(book.outcomes.every((o) => o.mid >= 0.005) && book.outcomes_quoted === 8, 'half-cent and wider outcomes count in the book; all are listed above half a cent');
const nonOne = venueBook({ one: false, kind: 'team' }, kalshiFutureOutcomes('nba', { kind: 'team', one: false }, champ));
ok(near(nonOne.outcomes[0].fair, 0.305), 'a several-winner market keeps each price as it is');
ok(kalshiFutureOutcomes('nba', { kind: 'player' }, mvp).filter(Boolean).length === 3, 'a settled market is left out');

// ---- Polymarket US fixtures (shape of /v1/events?tagSlug=…) -----------------------------
const pm = (title, bid, ask, team = null, extra = {}) => ({ title, marketType: 'futures', sportsMarketType: 'futures', active: true, closed: false, feeCoefficient: 0.11,
  bestBidQuote: { value: String(bid) }, bestAskQuote: { value: String(ask) }, marketSides: [{ long: true, ...(team ? { team } : {}) }, { long: false }], ...extra });
const pmChamp = { slug: 'nba-champ-2027-06-18-w', title: '2027 NBA Champion', endDate: '2027-06-20T00:00:00Z',
  markets: [pm('Oklahoma City', 0.28, 0.29, { name: 'Oklahoma City Thunder', abbreviation: 'okc' }), pm('San Antonio', 0.24, 0.25, { name: 'San Antonio Spurs', abbreviation: 'sa' }), pm('Denver', 0.19, 0.20, { name: 'Denver Nuggets', abbreviation: 'den' }), pm('New York', 0.12, 0.13, { name: 'New York Knicks', abbreviation: 'ny' }), pm('Boston', 0.09, 0.10, { name: 'Boston Celtics', abbreviation: 'bos' }), pm('Cleveland', 0.10, 0.11, { name: 'Cleveland Cavaliers', abbreviation: 'cle' })] };
const pmMvp = { slug: 'nba-mvp-2027-05-17-w', title: 'NBA MVP', endDate: '2027-05-20T00:00:00Z', markets: [pm('Victor Wembanyama', 0.65, 0.66), pm('Luka Doncic', 0.23, 0.24), pm('Cooper Flagg', 0.01, 0.02)] };
const pmWins = { slug: 'nba-2027-04-11-wintotals', title: 'NBA Regular Season Win Totals', endDate: '2027-04-12T00:00:00Z',
  markets: [pm('Memphis 29+ wins', 0.96, 0.97, { name: 'Memphis Grizzlies', abbreviation: 'mem' }, { line: 29 }), pm('Portland 42+ wins', 0.71, 0.92, { name: 'Portland Trail Blazers', abbreviation: 'por' }, { line: 42 })] };
const pmNflWins = { slug: 'nfl-wins-2027-01-10-ari', title: 'Arizona Win Totals', markets: [pm('4.5+ Wins', 0.77, 0.78, { name: 'Arizona Cardinals', abbreviation: 'ari' }), pm('7.5+ Wins', null, 0.01, { name: 'Arizona Cardinals', abbreviation: 'ari' })] };
const nflWins = pmUsFutureOutcomes('nfl', FUTURES_MARKETS.nfl.find((d) => d.key === 'win_totals'), pmNflWins);
ok(nflWins[0].team === 'ari' && nflWins[0].line === 4.5 && nflWins[0].name === 'Arizona Cardinals' && nflWins[1].bid === 0 && nflWins[1].line === 7.5, 'NFL win totals per team: "4.5+ Wins" as over 4.5, the team from the market side, no bid as 0');
ok(!FUTURES_MARKETS.nfl[0].pm.test('nfl-champ-2027-02-14-matchup') && FUTURES_MARKETS.nfl[0].pm.test('nfl-champ-2027-02-14-w'), 'the champion pattern skips the Super Bowl matchup event');
const pmGame = { slug: 'nba-chi-orl-2026-12-10', title: 'CHI Bulls vs. ORL Magic', markets: [{ title: 'Bulls', marketType: 'moneyline' }] };
const wins = pmUsFutureOutcomes('nba', FUTURES_MARKETS.nba.find((d) => d.key === 'win_totals'), pmWins);
ok(wins[0].team === 'mem' && wins[0].line === 28.5 && wins[0].name === 'Memphis' && wins[1].wide === true, 'Polymarket US win totals: the team, "29+ wins" as over 28.5, a wide quote flagged');
ok(near(pmUsFutureOutcomes('nba', { kind: 'team' }, pmChamp)[0].cost, 0.29 + 0.11 * 0.29 * 0.71), 'Polymarket US: cost after its market fee rate');

// ---- the read --------------------------------------------------------------------------
const calls = [];
const fetchJson = async (url) => {
  calls.push(url);
  if (url.includes('kalshi')) {
    const t = /series_ticker=([A-Z0-9]+)/.exec(url)[1];
    if (t === 'KXNBA') return { events: [champ] };
    if (t === 'KXNBAMVP') return { events: [mvp] };
    if (t === 'KXNBADPOY') throw Object.assign(new Error('x'), { status: 503 });
    return { events: [] };
  }
  const off = Number(/offset=(\d+)/.exec(url)[1]);
  if (off === 0) return { events: [pmGame, pmChamp, pmMvp, pmWins, ...Array.from({ length: 96 }, (_, i) => ({ slug: 'nba-filler-' + i, markets: [] }))] };
  if (off === 100) return { events: [] };
  throw new Error('page past the end read');
};
const rec = await readVenueFutures({ sleep: noSleep, sport: 'nba', now: NOW, fetchJson, env: {} });
ok(rec.state === 'ok' && rec.venues.kalshi.state === 'ok' && rec.venues.kalshi.error === 'http_503' && rec.venues.polymarket_us.pages === 2, 'the read: both venues, a failed series noted, Polymarket US paged until a short page');
ok(calls.filter((u) => u.includes('kalshi')).length === FUTURES_MARKETS.nba.reduce((a, d) => a + d.kalshi.length, 0), 'one Kalshi request per listed series');
const C = rec.markets.champion;
ok(C && C.venues.kalshi.event === 'KXNBA-27' && C.venues.polymarket_us.event === 'nba-champ-2027-06-18-w' && C.one_winner === true, 'the champion market from both venues');
const okcRow = C.outcomes.find((r) => r.team === 'okc');
ok(okcRow && near(okcRow.chances.kalshi, oneWinnerChances(champOuts)[0]) && okcRow.chances.polymarket_us > 0 && near(okcRow.chance, (okcRow.chances.kalshi + okcRow.chances.polymarket_us) / 2) && okcRow.venue_gap != null, 'merged: one row per team with each venue\'s chance and the average');
ok(C.outcomes[0].team === 'okc' && C.outcomes.find((r) => r.team === 'atl')?.chances.polymarket_us == null, 'merged rows sorted by chance; a team one venue lists has one chance');
// A wide quote (0 to 97 cents) is noise: it leaves the average when another venue quotes tight.
{
  const wm = { one_winner: true, venues: {
    kalshi: { outcomes: [{ name: 'Cleveland', team: 'cle', fair: 0.014, mid: 0.015, bid: 0.01, ask: 0.02 }, { name: 'San Antonio', team: 'sa', fair: 0.41, mid: 0.44, bid: 0.43, ask: 0.45 }, { name: 'Boston', team: 'bos', fair: 0.05, mid: 0.055, bid: 0.05, ask: 0.06 }] },
    polymarket_us: { outcomes: [{ name: 'Cavaliers', team: 'cle', fair: 0.111, mid: 0.485, bid: 0, ask: 0.97, wide: true }, { name: 'Spurs', team: 'sa', fair: 0.43, mid: 0.45, bid: 0.44, ask: 0.46 }, { name: 'Knicks', team: 'nyk', fair: 0.06, mid: 0.485, bid: 0, ask: 0.97, wide: true }] },
  } };
  const rows = mergeFutures(wm);
  const cle = rows.find((r) => r.team === 'cle'), sa = rows.find((r) => r.team === 'sa'), nyk = rows.find((r) => r.team === 'nyk');
  ok(near(cle.chance, 0.014) && cle.venue_gap == null && !cle.wide && cle.chances.polymarket_us === 0.111, 'a wide quote leaves the average and the venue gap when another venue quotes tight (still listed per venue)');
  ok(near(sa.chance, 0.42) && near(sa.venue_gap, 0.02), 'two tight quotes: averaged, gap shown');
  ok(near(nyk.chance, 0.06) && nyk.wide === true, 'only a wide quote: kept and flagged wide');
  ok(rows.indexOf(cle) > rows.indexOf(rows.find((r) => r.team === 'bos')), 'a wide quote no longer lifts a team up the list');
}
const M = rec.markets.mvp;
ok(M.outcomes.find((r) => r.name === 'Luka Doncic')?.chances.polymarket_us > 0 && M.outcomes.find((r) => r.name === 'Luka Doncic')?.chances.kalshi > 0, 'players match across venues by name');
ok(rec.markets.win_totals?.venues.polymarket_us && !rec.markets.win_totals.one_winner && rec.markets.win_totals.outcomes.length === 2, 'win totals from Polymarket US');
ok(!rec.markets.dpoy && !Object.values(rec.markets).some((m) => m.key === 'east'), 'no market without an open event');
ok(/futures: kalshi=ok\(http_503\) markets=2 requests=\d+ polymarket_us=ok markets=3 requests=2; 3 markets/.test(venueFuturesLine(rec)) && !/Oklahoma|okc|0\.3/.test(venueFuturesLine(rec)), 'the log line has counts only: ' + venueFuturesLine(rec));

// ---- history and moves ---------------------------------------------------------------------
ok(Object.keys(rec.history).length > 0 && Object.values(rec.history).every((p) => p.length === 1 && p[0][0] === '2026-12-10'), 'today\'s point for every outcome');
const prior = { history: { 'champion|t:okc': [['2026-12-01', 0.2, FAIR_METHOD], ['2026-12-03', 0.25, FAIR_METHOD], ['2026-12-09', 0.28, FAIR_METHOD], ['2026-12-10', 0.99, FAIR_METHOD], ['2026-09-01', 0.1, FAIR_METHOD]] } };
const H = updateFuturesHistory(prior, rec.markets, NOW);
ok(H['champion|t:okc'].length === 4 && !H['champion|t:okc'].some((p) => p[0] === '2026-09-01') && H['champion|t:okc'].at(-1)[1] === okcRow.chance, 'history: older than 60 days dropped, today\'s point replaced');
const mv = futuresMoves(H, 'champion|t:okc', NOW);
ok(near(mv.move_1d, okcRow.chance - 0.28) && near(mv.move_7d, okcRow.chance - 0.25) && mv.days_kept === 4, 'moves: against yesterday and the point 7+ days back');
const mixedMv = futuresMoves({ k: [['2026-12-03', 0.25], ['2026-12-09', 0.28], ['2026-12-10', 0.3, FAIR_METHOD]] }, 'k', NOW);
ok(mixedMv.move_1d === null && mixedMv.move_7d === null && mixedMv.days_kept === 1, 'a move never compares a chance with one worked out the older way');
const rec2 = await readVenueFutures({ sleep: noSleep, sport: 'nba', now: NOW + 86400000, prior: { history: H }, fetchJson, env: {} });
ok(rec2.history['champion|t:okc'].length === 5, 'the next day adds a point');

// ---- view (the MCP) ---------------------------------------------------------------------------
const list = futuresView(rec2, { now: NOW + 86400000 + 3600000 });
ok(list.state === 'ok' && !list.stale && list.markets.find((m) => m.key === 'champion')?.leader?.team === 'okc' && list.markets.every((m) => !m.outcomes?.length || typeof m.outcomes === 'number'), 'list: one line per market with the leader');
const one = futuresView(rec2, { market: 'champion', limit: 3, now: NOW + 86400000 });
const o0 = one.markets[0].outcomes[0];
ok(one.markets.length === 1 && one.markets[0].outcomes.length === 3 && o0.venues.kalshi.cost_after_fee > o0.venues.kalshi.ask && o0.venues.kalshi.volume > 0 && o0.move_1d != null && one.markets[0].venues.kalshi.overround_pct > 0, 'a market: each venue\'s chance, cost after fee, volume, moves and overround');
const team = futuresView(rec2, { team: 'okc', now: NOW });
ok(team.markets.length === 1 && team.markets[0].outcomes.every((r) => r.team === 'okc'), 'a team narrows every market');
const pl = futuresView(rec2, { player: 'doncic', now: NOW });
ok(pl.markets.length === 1 && pl.markets[0].key === 'mvp' && pl.markets[0].outcomes[0].name === 'Luka Doncic', 'a player name narrows every market');
ok(futuresView(rec2, { now: NOW + 86400000 + 40 * 3600000 }).stale === true && futuresView(null).state === 'empty', 'a read 36+ hours old is stale; none is empty');

// ---- failures and the switch ------------------------------------------------------------------
let called = 0;
const off = await readVenueFutures({ sleep: noSleep, sport: 'nba', now: NOW, fetchJson: async () => { called++; return {}; }, env: { SPORTS_PM_FUTURES: '0' } });
ok(off.state === 'off' && called === 0 && !venueFuturesOn({ SPORTS_PM_FUTURES: '0' }) && venueFuturesOn({}), 'switch off: no request');
const dead = await readVenueFutures({ sleep: noSleep, sport: 'nba', now: NOW, prior: { history: H }, fetchJson: async () => { throw new TypeError('fetch failed'); }, env: {} });
ok(dead.state === 'unavailable' && dead.venues.kalshi.error === 'network' && dead.history['champion|t:okc']?.length === 3, 'both venues down: unavailable (not written), the history is not given a new point');
const soccer = await readVenueFutures({ sleep: noSleep, sport: 'soccer', teams: reg, now: NOW, env: {}, fetchJson: async (url) => {
  if (url.includes('KXPREMIERLEAGUE')) return { events: [{ event_ticker: 'KXPREMIERLEAGUE-27', markets: [km('KXPREMIERLEAGUE-27-ARS', 'Arsenal', 0.69, 0.70), km('KXPREMIERLEAGUE-27-LFC', 'Liverpool', 0.11, 0.12)] }] };
  if (url.includes('tagSlug=epl') && url.includes('offset=0')) return { events: [{ slug: 'epl-title-2027-05-30-w', endDate: '2027-05-30T00:00:00Z', markets: [pm('Arsenal', 0.68, 0.69, { name: 'Arsenal' }), pm('Liverpool', 0.12, 0.13, { name: 'Liverpool' })] }] };
  return { events: [] };
} });
ok(soccer.state === 'ok' && soccer.markets.eng_title?.league === 'eng.1' && soccer.markets.eng_title.outcomes[0].team === 'ars' && Object.keys(soccer.markets.eng_title.outcomes[0].chances).length === 2, 'soccer: the league title from both venues, matched to the club');

// ---- 2026-12-11 live fixes ----------------------------------------------------------------------
{
  // Kalshi 429s: paced, and a refused series is asked again (twice at most)
  // instead of being skipped.
  const waits = [];
  let n429 = 0;
  const r = await readVenueFutures({ sport: 'nba', now: NOW, env: {}, venues: ['kalshi'], sleep: async (ms) => { waits.push(ms); },
    fetchJson: async (url) => {
      const t = /series_ticker=([A-Z0-9]+)/.exec(url)[1];
      if (t === 'KXNBA' && n429++ < 2) throw Object.assign(new Error('x'), { status: 429 });
      return t === 'KXNBA' ? { events: [champ] } : { events: [] };
    } });
  ok(r.markets.champion?.venues.kalshi && r.venues.kalshi.retried === 2 && waits.includes(KALSHI_PACE.retryWaitMs[0]) && waits.includes(KALSHI_PACE.retryWaitMs[1]) && !r.venues.kalshi.error, 'a 429 waits and asks again: the champion market is read on the third try');
  let refused = 0;
  const r2 = await readVenueFutures({ sport: 'nba', now: NOW, env: {}, venues: ['kalshi'], sleep: noSleep, fetchJson: async (url) => {
    if (url.includes('series_ticker=KXNBA&')) { refused++; throw Object.assign(new Error('x'), { status: 429 }); }
    return { events: [] };
  } });
  ok(refused === 3 && r2.venues.kalshi.error === 'http_429' && !r2.markets.champion, 'a series still refused after two waits is skipped and noted');
  // A threshold ladder is not a one-winner market; one series' best / worst
  // record events: only the one the market names.
  const ladder = { event_ticker: 'KXNBAMOSTWINS-27', mutually_exclusive: false, markets: [km('KXNBAMOSTWINS-27-65', '65+ wins', 0.36, 0.44)] };
  const best = { event_ticker: 'KXNBARECORD-27BEST', mutually_exclusive: true, markets: [km('KXNBARECORD-27BEST-OKC', 'Oklahoma City', 0.3, 0.33), km('KXNBARECORD-27BEST-BOS', 'Boston', 0.04, 0.07)] };
  const worst = { event_ticker: 'KXNBARECORD-27WORST', mutually_exclusive: true, markets: [km('KXNBARECORD-27WORST-BKN', 'Brooklyn', 0.03, 0.05)] };
  const r3 = await readVenueFutures({ sport: 'nba', now: NOW, env: {}, venues: ['kalshi'], sleep: noSleep, fetchJson: async (url) => {
    if (url.includes('series_ticker=KXNBARECORD&')) return { events: [worst, best] };
    if (url.includes('series_ticker=KXNBA&')) return { events: [ladder] };
    return { events: [] };
  } });
  const br = r3.markets.best_record;
  ok(br?.venues.kalshi.event === 'KXNBARECORD-27BEST' && br.outcomes[0].team === 'okc' && !br.outcomes.some((o) => o.team === 'bkn'), 'best record: the BEST event of KXNBARECORD, never the worst');
  ok(!r3.markets.champion, 'an event Kalshi marks not mutually exclusive is never scaled as one winner');
  ok(!FUTURES_MARKETS.nba.find((d) => d.key === 'best_record').kalshi.includes('KXNBAMOSTWINS'), 'the "65+ wins" ladder series is gone from best record');
  // MLB: Kalshi KXMLB first, Polymarket US mlb-ws-<date>-w.
  const ws = FUTURES_MARKETS.mlb.find((d) => d.key === 'champion');
  ok(ws.kalshi[0] === 'KXMLB' && ws.pm.test('mlb-ws-2027-10-30-w') && ws.pm.test('mlb-champ-2027-10-30') && !ws.pm.test('mlb-ws-2027-10-30-matchup'), 'World Series: Kalshi KXMLB and Polymarket US mlb-ws-...-w');
}

// ---- the page route (?sports=futures) -----------------------------------------------------------
{
  const { handleSportsRequest } = await import('../lib/sports/http.mjs');
  const st = { rawGet: async (k) => (k.endsWith('nba/venue-futures.json') ? Buffer.from(JSON.stringify(rec)) : null) };
  const call = async (env) => {
    const r = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await handleSportsRequest({ method: 'GET', headers: {}, query: { sports: 'futures', sport: 'nba' } }, r, { env: { PRIVATE_DATA_ENABLED: '1', ...env }, getSession: async () => ({ sub: 'o', tr: true, tp: true }), store: st, now: () => NOW });
    return r;
  };
  const r = await call({});
  const champ = r.body?.markets?.find((m) => m.key === 'champion');
  ok(r.statusCode === 200 && r.body.state === 'ok' && champ && champ.outcomes[0].team === 'okc' && champ.outcomes[0].venues.kalshi?.cost_after_fee > 0 && champ.outcomes.length <= 10, 'page route: every market with its top outcomes and each venue\'s price');
  const off = await call({ SPORTS_PM_FUTURES: '0' });
  ok(off.statusCode === 200 && off.body.state === 'off' && !off.body.markets.length, 'page route: the switch turns it off');
  const page = read('../scripts/render/sports-client.mjs');
  ok(/\['futures', 'Futures'\]/.test(page) && /function futuresHtml/.test(page) && /api\('futures'/.test(page), 'the sport page has a Futures view reading the route');
}

// ---- wiring ------------------------------------------------------------------------------------
ok(sportsKey('venue-futures', { sport: 'nba' }).endsWith('nba/venue-futures.json'), 'store key');
const store = { rawGet: async (k) => (k.endsWith('venue-futures.json') ? '{}' : null) };
ok(await sportsReadOnlyStore(store).rawGet(sportsKey('venue-futures', { sport: 'mlb' })) != null, 'the MCP store may read it');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_PM_FUTURES", scope: "site"/.test(settings) && /SPORTS_PM_FUTURES: "0"/.test(settings) && /"SPORTS_PM_FUTURES"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch, its off value and the site switch list');
const ingest = read('./sports-ingest.mjs');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_PM_FUTURES'/.test(ingest) && /readVenueFutures\(\{ sport, teams, prior,/.test(ingest) && /!args\['source-dir'\]\) \{\n\s+try \{\n\s+const \{ readVenueFutures/.test(ingest), 'the data job reads the switch and the futures (never offline)');
ok(/name: "sports_futures"/.test(read('../lib/mcp/sports-books-tools.mjs')) && /sports_futures/.test(read('../docs/mcp.md')), 'MCP sports_futures and its docs row');

if (failures) { console.error(`${failures} venue-futures check(s) failed`); process.exit(1); }
console.log('sports venue futures smoke: all passed');
await import('./sports-venue-signals-smoke.mjs');
