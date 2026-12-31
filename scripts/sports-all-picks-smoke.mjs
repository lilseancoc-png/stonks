// All picks smoke (lib/sports/all-picks.mjs + sports/all-picks.mjs, 2026-12-31).
// Offline: a made-up line history day; checks which place each bet is sent to,
// the tags, the record the scan writes, the four-read view, the page's rows
// and filters, and the wiring (route op, switch, MCP tool, scan, archive).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ALL_PICKS, ALL_PICKS_VERSION, EXCHANGE_FEES, decimalAfterFee, byOffer, playerOffers, moneylineOffers, playerTier, dayPicks, pickDates, buildAllPicks, writeAllPicks, allPicksLine, allPicksView, allPicksOn } from '../lib/sports/all-picks.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { recordLoader } from '../lib/sports/http.mjs';
import { sportsAllPicks } from '../sports/all-picks.mjs';
import { SPORTS_PAGE_IDS } from '../lib/owner-access-policy.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; };
const near = (a, b, msg, d = 1e-3) => { assert.ok(Math.abs(a - b) <= d, `${msg}: ${a} vs ${b}`); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const NOW = Date.parse('2026-12-10T20:00:00Z'); // 3 PM ET
const DATE = '2026-12-10';
const T = (h) => new Date(NOW - h * 3600000).toISOString().replace(':00.000Z', 'Z');
const START = '2026-12-11T00:30:00Z', LATE = '2026-12-11T03:00:00Z';
const games = [
  { game_id: 'g1', sport: 'nba', season: 2026, status: 'scheduled', home_team: 'bos', away_team: 'ny', start_utc: START, local_date: DATE },
  { game_id: 'g2', sport: 'nba', season: 2026, status: 'scheduled', home_team: 'lal', away_team: 'gs', start_utc: LATE, local_date: DATE },
  { game_id: 'g3', sport: 'nba', season: 2026, status: 'scheduled', home_team: 'mia', away_team: 'orl', start_utc: '2026-12-10T19:00:00Z', local_date: DATE },
];
const series = {
  // Three books at 12.5 near 60% Over; FanDuel pays the most, DraftKings on 13.5.
  'g1|p1|points': { pp: [[T(5), 12.5]], bk: { draftkings: [[T(1), 13.5, 105, -125, 0.47]], fanduel: [[T(1), 12.5, -125, 100, 0.6]], betmgm: [[T(1), 12.5, -150, 120, 0.61]], betrivers: [[T(1), 12.5, -145, 115, 0.6]] } },
  // Books near even at 7.5, one an old price that looks best.
  'g2|p2|assists': { pp: [[T(5), 7.5]], bk: { draftkings: [[T(9), 7.5, 150, -180, 0.5]], fanduel: [[T(1), 7.5, 112, -130, 0.5]], betmgm: [[T(1), 7.5, -115, -105, 0.5]], betrivers: [[T(1), 7.5, -110, -110, 0.5]] } },
  // PrizePicks only.
  'g2|p3|points': { pp: [[T(5), 20.5]] },
};
const gb = {
  g1: { draftkings: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, -190, 160, null]], fanduel: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, -185, 185, null]], betmgm: [[T(1), 221.5, 0.48, 4.5, 0.5, 0.64, -200, 175, null]] },
  g2: { draftkings: [[T(1), 230.5, 0.5, -2.5, 0.5, 0.42, 120, -140, null]], fanduel: [[T(1), 230.5, 0.5, -2.5, 0.5, 0.42, 118, -145, null]], betmgm: [[T(1), 230.5, 0.5, -2.5, 0.5, 0.42, 115, -150, null]] },
};
const file = { series, game_books: gb };

// ---- fees: what $1 returns after an exchange takes its cut
near(decimalAfterFee('fanduel', 100), 2, 'a sportsbook price is paid as shown');
near(decimalAfterFee('prophetx', 100), 1.98, 'ProphetX: 2% of the winnings');
near(decimalAfterFee('novig', 100), 1 / (0.5 + 0.03 * 0.25), 'Novig: 0.03 x P x (1 - P) a contract');
ok(decimalAfterFee('fanduel', null) === null, 'no price, no return');

// ---- where to take a player bet
{
  const a = playerOffers({ s: series['g1|p1|points'], sport: 'nba', stat: 'points', side: 'over', line: 12.5 });
  eq(a.offers.map((o) => o.book).sort(), ['betmgm', 'betrivers', 'fanduel', 'prizepicks'], 'only books on that exact number are named (DraftKings is on 13.5)');
  ok(a.offers[0].book === 'fanduel' && a.offers[0].price === -125, 'the best price first');
  // FanDuel: the other two books at 12.5 say 60.5% (median of 61 and 60); -125 pays 1.8.
  near(a.offers[0].edge, 0.605 * 1.8 - 1, 'the edge leaves the book itself out of the fair chance');
  const pp = a.offers.find((o) => o.book === 'prizepicks');
  ok(pp.kind === 'pickem' && pp.price === null, 'PrizePicks has no price of its own');
  near(pp.edge, a.fair / 0.577 - 1, 'PrizePicks is measured against 57.7% a pick', 2e-3);
  ok(a.books === 4 && a.chance <= Math.min(0.6, 0.61), 'the stated chance is the lowest of the books, DraftKings moved to this line');
  const b = playerOffers({ s: series['g2|p2|assists'], sport: 'nba', stat: 'assists', side: 'over', line: 7.5 });
  ok(b.offers[0].book === 'fanduel' && b.offers.at(-1).book === 'draftkings' && b.offers.at(-1).stale === true, 'an old price that looks best goes last');
  ok(playerTier(b) === 'good_price' && b.offers[0].edge >= ALL_PICKS.goodEdge, '+112 on an even bet is a good price');
  ok(playerTier({ books: 3, chance: 0.6, offers: a.offers }) === 'clears' && playerTier({ books: 2, chance: 0.7, offers: a.offers }) === 'top' && playerTier({ books: 0, offers: [] }) === 'app_only', 'clearing needs three books');
  const under = playerOffers({ s: series['g1|p1|points'], sport: 'nba', stat: 'points', side: 'under', line: 12.5 });
  ok(under.offers.find((o) => o.book === 'fanduel').price === 100, 'an Under takes the Under price');
  ok([{ name: 'B', edge: 0.1, kind: 'exchange' }, { name: 'A', edge: 0.1, kind: 'sportsbook' }].sort(byOffer)[0].name === 'A', 'on a tie a regular sportsbook comes first');
}
// ---- a book that did not move is old only when the others really moved: 3 points or a new line, never a 1-point drift
{
  const others = (p) => ({ draftkings: [[T(6), 7.5, 105, -125, 0.5]], fanduel: [[T(6), 7.5, -115, -105, 0.5], [T(1), 7.5, -118, -102, p]], betmgm: [[T(6), 7.5, -115, -105, 0.5], [T(1), 7.5, -118, -102, p]] });
  const at = (p) => playerOffers({ s: { bk: others(p) }, sport: 'nba', stat: 'assists', side: 'over', line: 7.5 }).offers.find((o) => o.book === 'draftkings').stale === true;
  eq([at(0.51), at(0.53)], [false, true], 'player bet: a drift of 1 point is not a move, 3 points is');
  const row = (h, p) => [T(h), 220.5, 0.5, 4.5, 0.5, p, -190, 160, null];
  const ml = (p) => moneylineOffers({ gb: { draftkings: [row(6, 0.64)], fanduel: [row(6, 0.64), row(1, p)], betmgm: [row(6, 0.64), row(1, p)] }, team: 'ny', game: games[0] }).offers.find((o) => o.book === 'draftkings').stale === true;
  eq([ml(0.65), ml(0.67)], [false, true], 'moneyline: the same rule');
}
// ---- where to take a moneyline
{
  const venueRec = { fetched_utc: T(0.5) }, venueRow = { venues: { kalshi: { tradable: true, bets: [{ market: 'moneyline', team: 'ny', ask: 0.31, cost: 0.33 }] }, polymarket_intl: { tradable: false, bets: [{ market: 'moneyline', team: 'ny', ask: 0.2, cost: 0.2 }] } } };
  const m = moneylineOffers({ gb: gb.g1, team: 'ny', game: games[0], venueRow, venueRec, now: NOW });
  eq(m.offers.map((o) => o.book), ['kalshi', 'fanduel', 'betmgm', 'draftkings'], 'best price first; Polymarket International is never a place to bet');
  ok(m.offers[0].cents === 31 && m.offers[0].kind === 'exchange', 'Kalshi is shown in cents, as its app shows it');
  near(m.offers[0].edge, m.fair / 0.33 - 1, 'and judged on the 33 cents it costs after the fee', 2e-3);
  ok(!moneylineOffers({ gb: gb.g1, team: 'ny', game: games[0], venueRow, venueRec: { fetched_utc: T(5) }, now: NOW }).offers.some((o) => o.book === 'kalshi'), 'an old Kalshi read is left out');
}
// ---- one day
{
  const best = { lists: { player: [
    { game_id: 'g1', player_id: 'p1', player_name: 'Alpha One', team: 'bos', stat: 'points', side: 'over', line: 12.5, injury: { status: 'Questionable' } },
    { game_id: 'g3', player_id: 'p9', player_name: 'Started Already', team: 'mia', stat: 'points', side: 'over', line: 9.5 }],
  book_prop: [{ game_id: 'g2', player_id: 'p2', player_name: 'Beta Two', team: 'lal', stat: 'assists', side: 'over', line: 7.5, tier: 'better_than_fair' }, { game_id: 'g2', player_id: 'p4', player_name: 'Not Listed', team: 'lal', stat: 'assists', side: 'over', line: 7.5, tier: 'fair' }],
  moneyline: [{ game_id: 'g1', team: 'ny', tier: 'better_than_fair' }, { game_id: 'g2', team: 'gs', tier: 'best_price' }] } };
  const issued = [{ from: 'board', game_id: 'g1', player_id: 'p1', player: 'Alpha One', team: 'bos', stat: 'points', side: 'over', line: 12.5, probability: 0.6 },
    { from: 'board', game_id: 'g2', player_id: 'p3', player: 'Gamma Three', team: 'gs', stat: 'points', side: 'under', line: 20.5, probability: 0.49 }];
  const d = dayPicks({ sport: 'nba', date: DATE, games, file, best, issued, now: NOW });
  eq(d.players.map((p) => p.player), ['Alpha One', 'Beta Two', 'Gamma Three'], 'clears, then good price, then the app-only pick; a started game and a fair-only price are out');
  eq(d.players[0].from, ['board', 'best_bets'], 'one line for a bet that two lists name');
  ok(d.players[0].injury === 'Questionable' && d.players[0].stat_label === 'Points' && d.players[0].matchup === 'NY @ BOS', 'the injury status, stat name and game ride along');
  ok(d.players[2].tier === 'app_only' && d.players[2].offers[0].book === 'prizepicks' && d.players[2].chance === 0.49, 'a pick with no book names PrizePicks and keeps the board\'s chance');
  ok(d.moneylines[0].team === 'ny' && d.moneylines[0].team_name === 'New York Knicks' && d.moneylines[0].tier === 'good_price' && d.moneylines[1].tier === 'best_price', 'moneylines: the good price first, with the full team name');
}
// ---- a price far from every other book is a wrong price until checked
{
  const row = (d, home, away) => [[T(1), 220.5, 0.5, 4.5, 0.5, d, home, away, null]];
  const odd = { draftkings: row(0.58, -150, 130), fanduel: row(0.58, -152, 128), betrivers: row(0.58, -155, 125), betmgm: row(0.36, 165, -190) };
  const m = moneylineOffers({ gb: odd, team: 'bos', game: games[0], now: NOW });
  ok(m.offers[0].book === 'draftkings' && m.offers.at(-1).book === 'betmgm' && m.offers.at(-1).far === true && m.offers.at(-1).edge > 0.4 && !m.offers[0].far, '+165 where every other book has -150 goes last, marked far');
  const best = { lists: { player: [], book_prop: [{ game_id: 'g1', player_id: 'p1', player_name: 'Alpha One', team: 'bos', stat: 'points', side: 'over', line: 12.5, tier: 'better_than_fair' }], moneyline: [{ game_id: 'g1', team: 'bos', tier: 'better_than_fair' }] } };
  const bk = { fanduel: [[T(1), 12.5, -110, -110, 0.5]], draftkings: [[T(1), 12.5, -112, -108, 0.5]], betrivers: [[T(1), 12.5, -110, -110, 0.5]] };
  const day = (price) => dayPicks({ sport: 'nba', date: DATE, games, file: { series: { 'g1|p1|points': { bk: { ...bk, betmgm: [[T(1), 12.5, price, -200, 0.4]] } } }, game_books: { g1: odd } }, best, now: NOW });
  const far = day(160), fairly = day(112);
  ok(far.moneylines[0].tier === 'best_price', 'and never makes a moneyline a good price');
  ok(!far.players.length && fairly.players[0]?.tier === 'good_price' && fairly.players[0].offers[0].book === 'betmgm', 'a prop listed only for such a price is dropped; an ordinary better price stays');
}
eq(pickDates([...games, { ...games[0], game_id: 'x', start_utc: '2026-12-15T00:30:00Z' }], { sport: 'nba', now: NOW }), [DATE], 'only near days with a game still to start');

// ---- the scan's record and the four-read view
const objects = new Map(); let reads = 0;
const mem = { rawGet: async (k) => { reads++; return objects.get(k) ?? null; }, rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); } };
const put = (kind, opts, v) => objects.set(sportsKey(kind, opts), Buffer.from(JSON.stringify(v)));
put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', seasons: [2026], last_success_utc: T(2) });
put('games', { sport: 'nba', season: 2026 }, { schema_version: 1, games });
put('players', { sport: 'nba' }, { schema_version: 1, players: [{ player_id: 'p1', name: 'Alpha One', team: 'bos' }, { player_id: 'p2', name: 'Beta Two', team: 'lal' }, { player_id: 'p3', name: 'Gamma Three', team: 'gs' }] });
objects.set(sportsKey('line-history', { sport: 'nba', date: DATE }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: DATE, ...file })));
const board = { games: [{ game_id: 'g2', start_utc: LATE, picks: [{ game_id: 'g2', player_id: 'p3', player_name: 'Gamma Three', team: 'gs', stat: 'points', side: 'under', threshold: 20.5, market: { probability: 0.49 } }] }, { game_id: 'g3', start_utc: games[2].start_utc, picks: [{ player_id: 'p1' }] }] };
const rec = await buildAllPicks({ sport: 'nba', now: NOW, store: mem, load: recordLoader(mem), env: {}, view: board });
ok(rec.version === ALL_PICKS_VERSION && rec.dates.length === 1 && rec.players.some((p) => p.player === 'Alpha One') && rec.players.at(-1).player === 'Gamma Three' && rec.moneylines.length === 2, 'built from the stored day and the board\'s own picks');
const saved = await writeAllPicks(mem, 'nba', rec);
const line = allPicksLine('nba', rec, saved);
ok(/3 player lines, 2 moneylines/.test(line) && !/Alpha|Gamma|fanduel|over/i.test(line), 'the public log prints counts only');
{
  reads = 0;
  const v = await allPicksView(mem, { now: NOW + 10 * 60000, env: {} });
  ok(reads === 4 && v.state === 'ok' && v.players.length === 3 && v.sports.nba.age_minutes === 10 && !v.sports.nba.old && v.sports.mlb.state === 'none', 'four store reads for every sport');
  const later = await allPicksView(mem, { now: Date.parse(START) + 60000, env: {} });
  ok(later.players.every((p) => p.game_id === 'g2') && later.sports.nba.old, 'a game that started is gone, an old record says so');
  ok((await allPicksView(mem, { now: NOW + 40 * 3600000, env: {} })).state === 'none', 'a record past 36 hours is not shown');
  ok((await allPicksView(mem, { now: NOW, env: { SPORTS_ALL_PICKS: '0' } })).state === 'off' && !allPicksOn({ SPORTS_ALL_PICKS: ' 0 ' }) && allPicksOn({}), 'the switch turns it off');
  ok((await allPicksView({ rawGet: async () => { throw new Error('down'); } }, { now: NOW, env: {} })).state === 'unavailable', 'a failed read says unavailable, never "no picks"');
}

// ---- the page
{
  const data = await allPicksView(mem, { now: NOW, env: {} });
  const nfl = { ...structuredClone(data.moneylines[1]), sport: 'nfl', team: 'buf', team_name: 'Buffalo Bills', matchup: 'NE @ BUF', start_utc: '2026-12-13T18:00:00Z', tier: 'best_price' };
  data.moneylines.push(nfl); data.sports.nfl = { state: 'ok', saved_utc: T(0.2), players: 0, moneylines: 1 };
  const box = new Map(), realNow = Date.now;
  Date.now = () => NOW;
  const host = { localStorage: { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: (k) => box.delete(k) } };
  // As the page gets it: pasted text, so an outside name would fail here.
  const make = new Function('return (' + sportsAllPicks.toString() + ')')();
  const seg = (attr, list, current) => list.map(([id, label]) => `<button ${attr}="${id}" aria-pressed="${id === current}">${label}</button>`).join('');
  let signedIn = true;
  const page = make(host, { getElementById: () => null }, { escape: (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), team: (t) => t.toUpperCase(), api: null, fmtTime: () => '7:30 PM EST', zone: () => 'America/New_York', seg, emptyBox: (t, more = '') => `<div class="sp-empty">${t}${more}</div>`, owner: () => signedIn });
  try {
    page.state.data = data; page.state.at = NOW;
    let h = page.html();
    ok(h.indexOf('Alpha One') < h.indexOf('Beta Two') && /Over 12\.5 Points/.test(h) && /Use <\/span>FanDuel <span class="ap-price">−125</.test(h), 'a pick reads: player, bet, the sportsbook to use and its price');
    ok(/New York Knicks to win/.test(h) && /FanDuel <span class="ap-price">\+185/.test(h), 'a moneyline names the team and the book');
    ok(/2 more games, best price only/.test(h) && !/<details class="ap-rest" open/.test(h), 'games with no better-than-fair price are folded');
    ok(/href="\/\?tab=sports-nba&player=p1"/.test(h) && /data-ap-sport="nfl"/.test(h) && !/data-ap-sport="mlb"/.test(h) && /No picks right now: MLB, Soccer\./.test(h), 'player links; only sports with picks get a button');
    ok(/No list has a proven edge yet/.test(h) && /with 2 or more picks/.test(h), 'the honest line and the PrizePicks rule are on the page');
    ok(/data-ap-day="Today"/.test(h) && /Sun, Dec 13/.test(h), 'days are offered when there is more than one');
    // A strong pick and a weaker one never share a heading.
    const split = h.indexOf('class="ap-weak"'), at = (n) => h.indexOf(n);
    ok(split > at('Alpha One') && data.players.every((p) => (at(p.player) < split) === (p.tier === 'clears' || p.tier === 'good_price')), 'weaker picks sit under their own heading');
    const tiers = data.players.map((p) => p.tier), kept = data.players;
    data.players = kept.filter((p) => p.tier !== 'clears' && p.tier !== 'good_price');
    h = page.html();
    ok(data.players.length && /No player pick is strong enough right now/.test(h) && !/ap-weak/.test(h), 'a day with no strong pick says so');
    data.players = kept; ok(new Set(tiers).size > 1, 'the fixture has both kinds');
    page.saveBooks(['betmgm']);
    h = page.html();
    ok(/BetMGM <span class="ap-price">−150/.test(h) && !/Use <\/span>FanDuel/.test(h) && !/Gamma Three/.test(h) && /1 pick is hidden/.test(h) && /My sportsbooks: 1 of/.test(h), 'my sportsbooks: another book is named, and a pick none of them take is counted');
    ok(!/ap-good/.test(h.slice(h.indexOf('Beta Two'), h.indexOf('Moneylines'))), 'the good-price tag follows the book shown, not one that is hidden');
    // Only doubtful places left: say so, and never offer one as the second choice.
    page.saveBooks(null);
    const one = data.players[0], whole = one.offers;
    one.offers = [{ ...whole[0], far: true }]; ok(/Far from the others, check it first/.test(page.html()), 'a far price used alone says to check it');
    one.offers = [whole[0], { ...whole[1], book: 'odd', name: 'Odd Book', far: true }]; h = page.html();
    ok(!/or Odd Book/.test(h) && /the others look old or wrong/.test(h), 'a doubtful price is never the second choice');
    one.offers = whole;
    page.saveBooks(null); page.state.sport = 'nfl';
    h = page.html();
    ok(/Buffalo Bills to win/.test(h) && !/Alpha One/.test(h) && /No moneyline pays more than it should/.test(h), 'one sport at a time; no better-than-fair price says so and shows the best prices');
    page.state.sport = 'all'; page.state.at = NOW - 100 * 60000;
    ok(/ap-old/.test(page.html()) && /Check the price in the app first/.test(page.html()), 'prices over 90 minutes old carry a warning');
    page.state.data = { ...data, state: 'off' }; ok(/switched off/.test(page.html()), 'switched off says so');
    page.state.data = { ...data, state: 'unavailable' }; ok(/could not be loaded/.test(page.html()) && /Try again/.test(page.html()), 'a failed read offers Try again');
    page.state.data = { ...data, state: 'none', players: [], moneylines: [] }; ok(/No picks right now\./.test(page.html()), 'an empty day says so');
    signedIn = false; ok(/Owner sign-in required/.test(page.html()), 'signed out: nothing');
  } finally { Date.now = realNow; }
}

// ---- wiring
ok(SPORTS_PAGE_IDS[0] === 'sports-all-picks' && SPORTS_PAGE_IDS[1] === 'sports-nba', 'first tab; the other tabs keep their order');
const render = read('../sports/render.mjs');
ok(/allPicks: \$\{sportsAllPicks\.toString\(\)\}/.test(render) && /all-picks\.css/.test(render) && render.indexOf('"sports-nba": "NBA"') < render.indexOf('"sports-all-picks": "All picks"'), 'pasted into the page; the site still opens on NBA');
ok(/op === 'picks'/.test(read('../lib/sports/http.mjs')) && /allPicksView\(/.test(read('../lib/sports/http.mjs')), 'route op');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_ALL_PICKS", scope: "site"/.test(settings) && /SPORTS_ALL_PICKS: "0"/.test(settings) && /"SPORTS_ALL_PICKS"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch');
const scan = read('./refresh-sports-props.mjs');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_ALL_PICKS'/.test(scan) && /buildAllPicks\(/.test(scan) && /allPicksLine\(/.test(scan), 'the props scan writes it');
ok(/all-picks/.test(read('../lib/mcp/read-only-store.mjs')) && /name: "sports_all_picks"/.test(read('../lib/mcp/sports-books-tools.mjs')) && /all-picks/.test(read('../lib/data-archive-site.mjs')), 'the MCP may read it; the archive leaves the cache out');
ok(!/fetch\(|PROPLINE_API_KEY|anthropic|gemini/i.test(read('../lib/sports/all-picks.mjs')) && EXCHANGE_FEES.novig, 'no request and no AI call');

console.log(`sports-all-picks smoke: ${passed} checks passed`);
