// All picks smoke (lib/sports/all-picks.mjs + sports/all-picks.mjs, 2026-12-31).
// Offline: a made-up line history day; checks which place each bet is sent to,
// the tags, the record the scan writes, the four-read view, the page's rows
// and filters, and the wiring (route op, switch, MCP tool, scan, archive).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ALL_PICKS, ALL_PICKS_VERSION, EXCHANGE_FEES, decimalAfterFee, byOffer, playerOffers, moneylineOffers, playerTier, dayPicks, pickDates, buildAllPicks, writeAllPicks, allPicksLine, allPicksView, allPicksOn, NOT_IN_US } from '../lib/sports/all-picks.mjs';
import { formReason, playerWhy, moneylineWhy, recentGames, teamForm } from '../lib/sports/all-picks-why.mjs';
import { packRows } from '../lib/sports/rows.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { recordLoader } from '../lib/sports/http.mjs';
import { sportsAllPicks } from '../sports/all-picks.mjs';
import { SPORTS_PAGE_IDS } from '../lib/owner-access-policy.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; };
const near = (a, b, msg, d = 1e-3) => { assert.ok(Math.abs(a - b) <= d, `${msg}: ${a} vs ${b}`); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const offerNeed = (book, price) => 1 / decimalAfterFee(book, price);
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
near(decimalAfterFee('prophetx', 100), 1 / (0.5 + 0.025 * 0.25), 'ProphetX: 0.025 x P x (1 - P) a contract (schedule of Dec 9, 2026)');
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
  ok(a.books === 4 && a.low <= Math.min(0.6, 0.61), 'the lowest book (DraftKings moved to this line) decides "clears"');
  // The screenshot fault of Dec 31: 52% shown beside a price judged on 60.5%.
  ok(a.chance === a.offers[0].fair && a.offers.every((o) => o.edge === null || Math.abs(o.fair / o.need - 1 - o.edge) < 1e-3), 'the percent shown is the one the first place is judged on, and every edge is chance against need');
  near(a.offers[0].need, 1 / 1.8, '-125 has to win 55.6%');
  ok(pp.need === 0.577 && decimalAfterFee('novig', 100) * offerNeed('novig', 100) === 1, 'PrizePicks needs 57.7%; an exchange needs its fee back too');
  const b = playerOffers({ s: series['g2|p2|assists'], sport: 'nba', stat: 'assists', side: 'over', line: 7.5 });
  ok(b.offers[0].book === 'fanduel' && b.offers.at(-1).book === 'draftkings' && b.offers.at(-1).stale === true, 'an old price that looks best goes last');
  ok(playerTier(b) === 'good_price' && b.offers[0].edge >= ALL_PICKS.goodEdge, '+112 on an even bet is a good price');
  ok(playerTier({ books: 3, low: 0.6, offers: a.offers }) === 'clears' && playerTier({ books: 2, low: 0.7, offers: a.offers }) === 'top' && playerTier({ books: 0, offers: [] }) === 'app_only', 'clearing needs three books');
  ok(playerTier({ books: 3, low: 0.6, offers: a.offers.filter((o) => o.book !== 'prizepicks') }) !== 'clears' && playerTier({ books: 3, low: 0.55, chance: 0.62, offers: a.offers }) !== 'clears', 'and PrizePicks on that exact number; the middle chance alone never clears');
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
// ---- a book closed to US bettors still counts in the chance, but is never a place to bet
{
  const row = (o, u) => [[T(1), 7.5, o, u, 0.5]];
  const a = playerOffers({ s: { bk: { pinnacle: row(150, -170), unibet: row(140, -160), fanduel: row(112, -130), betmgm: row(-110, -110) } }, sport: 'nba', stat: 'assists', side: 'over', line: 7.5 });
  eq(a.offers.map((o) => o.book), ['fanduel', 'betmgm'], 'player bet: Pinnacle and Unibet are not named');
  ok(a.books === 4 && a.offers[0].fair === 0.5, 'and both still count among the four books');
  const ml = (h, aw) => [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, h, aw, null]];
  const gbUs = { pinnacle: ml(-150, 400), fanduel: ml(-185, 165), betmgm: ml(-200, 175) };
  const m = moneylineOffers({ gb: gbUs, team: 'ny', game: games[0], now: NOW });
  ok(m.books === 3 && m.offers.length === 2 && m.offers[0].book === 'betmgm' && [...NOT_IN_US].every((b) => !m.offers.some((o) => o.book === b)), 'moneyline: the same');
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
// ---- why: plain reasons, each for, against or neither
{
  const log = (values, team = 'bos') => values.map((v, i) => ({ player_id: 'p1', team, played: true, date: `2026-11-${String(28 - i).padStart(2, '0')}`, stats: { points: v } }));
  const form = (values, side = 'over', line = 12.5) => formReason({ sport: 'nba', rows: log(values), stat: 'points', side, line });
  eq(form([20, 20, 20, 20, 20, 20, 20, 5, 5, 5]), ['+', 'Went over 12.5 in 7 of the last 10 games, averaging 15.5.'], 'recent games for it');
  eq(form([20, 20, 20, 5, 5, 5, 5, 5, 5, 5]).at(0), '-', 'recent games against it');
  eq(form([13, 13, 14, 15, 10, 9], 'under', 13), null, 'four games without a tie are too few to say');
  eq(form([13, 14, 15, 10, 9, 8], 'under', 13), ['+', 'Stayed under 13 in 3 of the last 5 games (1 tie left out), averaging 11.5.'], 'a tie is left out and named');
  const mixed = [...log([20, 20, 20]), ...log([5, 5, 5], 'ny').map((r) => ({ ...r, date: '2026-10-01' }))];
  ok(recentGames(mixed, { playerId: 'p1', team: 'bos', date: DATE }).length === 3 && !recentGames(mixed, { playerId: 'p1', team: 'lal', date: DATE }).length, 'only games with his team today count');
  const s = { pp: [[T(5), 12.5]], xb: { kalshi: [[T(1), 12.5, null, null, 0.66]] }, bk: { draftkings: [[T(6), 12.5, -110, -110, 0.5], [T(1), 13.5, -110, -110, 0.5]], fanduel: [[T(6), 12.5, -110, -110, 0.5], [T(1), 13.5, -110, -110, 0.5]], betmgm: [[T(6), 12.5, -110, -110, 0.5], [T(1), 13.5, -110, -110, 0.5]] } };
  const w = playerWhy({ sport: 'nba', s, stat: 'points', side: 'over', line: 12.5, need: 0.6, injury: 'Questionable', now: NOW });
  eq(w, [['+', 'Traders on Kalshi put it at 66%.'], ['+', 'The sportsbooks have moved toward the over since PrizePicks set its line.'], ['-', 'Listed as questionable on the injury report. Check the lineup before you bet.']], 'Kalshi, a line that moved, and the injury report');
  ok(playerWhy({ sport: 'nba', s, stat: 'points', side: 'under', line: 12.5, need: 0.6, now: NOW }).every(([d]) => d === '-'), 'the same facts speak against the other side');
  const done = (i, h, a, hs, as) => ({ game_id: 'd' + i, status: 'final', home_team: h, away_team: a, home_score: hs, away_score: as, start_utc: `2026-11-${10 + i}T00:30:00Z` });
  const all = [0, 1, 2, 3, 4].flatMap((i) => [done(i, 'ny', 'chi', 100, i ? 90 : 110), done(i, 'mia', 'bos', 100, 90)]);
  eq(teamForm(all, 'ny', { sport: 'nba', before: NOW }), { games: 5, wins: 4, draws: 0, sport: 'nba' }, 'wins in the last games');
  const mw = moneylineWhy({ sport: 'nba', m: { model: { model: 0.48, lean: false, validated: true, beats_market: false } }, game: games[0], team: 'ny', name: 'New York Knicks', otherName: 'Boston Celtics', fair: 0.36, all, steps: [[T(6), 220, 4.5, 0.69, null], [T(1), 220, 4.5, 0.64, null]] });
  eq(mw, [['', 'Our team model gives them 48%, against 36% from the sportsbooks. We do not count it here: it has not beaten the sportsbooks\u2019 own prices on past games.'], ['+', 'The sportsbooks moved toward them: 31% when we first saw the game, 36% now.'], ['', 'New York Knicks won 4 of their last 5 games. Boston Celtics won 0 of their last 5.']], 'a moneyline: the model, the move and both teams\u2019 form');
  ok(moneylineWhy({ sport: 'nba', m: { model: { model: 0.48, lean: true } }, game: games[0], team: 'ny', fair: 0.36 })[0][0] === '+', 'a model that earned it counts for the pick');
}
eq(pickDates([...games, { ...games[0], game_id: 'x', start_utc: '2026-12-15T00:30:00Z' }], { sport: 'nba', now: NOW }), [DATE], 'only near days with a game still to start');

// ---- the scan's record and the four-read view
const objects = new Map(); let reads = 0;
const mem = { rawGet: async (k) => { reads++; return objects.get(k) ?? null; }, rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); } };
const put = (kind, opts, v) => objects.set(sportsKey(kind, opts), Buffer.from(JSON.stringify(v)));
put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', seasons: [2026], last_success_utc: T(2) });
put('games', { sport: 'nba', season: 2026 }, { schema_version: 1, games });
put('players', { sport: 'nba' }, { schema_version: 1, players: [{ player_id: 'p1', name: 'Alpha One', team: 'bos' }, { player_id: 'p2', name: 'Beta Two', team: 'lal' }, { player_id: 'p3', name: 'Gamma Three', team: 'gs' }] });
put('player-games', { sport: 'nba', season: 2026 }, { schema_version: 1, sport: 'nba', season: 2026, ...packRows([20, 20, 20, 5, 20, 20].map((v, i) => ({ player_id: 'p1', game_id: 'x' + i, team: 'bos', played: true, date: '2026-12-0' + (i + 1), stats: { points: v } }))) });
objects.set(sportsKey('line-history', { sport: 'nba', date: DATE }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: DATE, ...file })));
const board = { games: [{ game_id: 'g2', start_utc: LATE, picks: [{ game_id: 'g2', player_id: 'p3', player_name: 'Gamma Three', team: 'gs', stat: 'points', side: 'under', threshold: 20.5, market: { probability: 0.49 } }] }, { game_id: 'g3', start_utc: games[2].start_utc, picks: [{ player_id: 'p1' }] }] };
const rec = await buildAllPicks({ sport: 'nba', now: NOW, store: mem, load: recordLoader(mem), env: {}, view: board });
ok(rec.version === ALL_PICKS_VERSION && rec.dates.length === 1 && rec.players.some((p) => p.player === 'Alpha One') && rec.players.at(-1).player === 'Gamma Three' && rec.moneylines.length === 2, 'built from the stored day and the board\'s own picks');
ok(rec.players[0].why.some(([d, t]) => d === '+' && t === 'Went over 12.5 in 5 of the last 6 games, averaging 17.5.') && rec.moneylines.every((m) => Array.isArray(m.why)) && !rec.why_failed, 'the scan saves the reasons, with the stored games read for the listed players');
const saved = await writeAllPicks(mem, 'nba', rec);
const line = allPicksLine('nba', rec, saved);
ok(/3 player lines, 2 moneylines on 1 day\(s\), 1 explained/.test(line) && !/Alpha|Gamma|fanduel|over/i.test(line), 'the public log prints counts only');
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
    // The percent, the price and the words agree on every line, and a second
    // place is offered only when it pays enough too (the faults of Dec 31).
    const strongest = data.players.find((p) => p.player === 'Alpha One'); strongest.tier = 'clears'; strongest.low = 0.585; strongest.why.push(['-', 'Listed as questionable on the injury report. Check the lineup before you bet.']);
    const row = (name) => { const i = h.indexOf('<li class="ap-row"', h.lastIndexOf('<li class="ap-row"', h.indexOf(name)) - 1); return h.slice(i, h.indexOf('<li class="ap-row"', i + 5) < 0 ? undefined : h.indexOf('<li class="ap-row"', i + 5)); };
    h = page.html();
    const alpha = data.players.find((p) => p.player === 'Alpha One'), beta = data.players.find((p) => p.player === 'Beta Two'), gamma = data.players.find((p) => p.player === 'Gamma Three');
    ok(row('Alpha One').includes(`<b>${Math.round(alpha.offers[0].fair * 100)}%</b>`) && /needs 56%/.test(row('Alpha One')), 'the percent is the one the named price is judged on, with what it needs beside it');
    ok(/Clears 57\.7% on PrizePicks/.test(row('Alpha One')) && /<small>or PrizePicks<\/small>/.test(row('Alpha One')), 'the tag names PrizePicks; a second place that pays is offered');
    ok(beta.offers[1].edge < 0 && !/<small>or /.test(row('Beta Two')) && /the others pay too little/.test(row('Beta Two')), 'a second place that loses money is never offered');
    ok(/best price, but it pays too little/.test(h) && !/ap-poor"><b><span class="ap-word">Use/.test(h), 'a price that pays too little is not called "Use"');
    // Open one line: the reasons, in the line's own numbers.
    ok(!/class="ap-why"/.test(h) && (h.match(/data-ap="why" aria-expanded="false"/g) || []).length >= 5, 'every line can be opened; all start closed');
    for (const li of h.match(/data-ap-row="[^"]+"/g)) page.state.open.add(li.slice(13, -1));
    h = page.html();
    ok((h.match(/class="ap-why"/g) || []).length === h.match(/data-ap-row="/g).length, 'every line has an explanation');
    ok(/FanDuel pays −125, so this has to win 55\.6% of the time to break even\. Going by everyone else’s prices, the chance is 60\.5%\. If they are right, you make about 9¢ per \$1 on average\./.test(row('Alpha One')), 'the price in words');
    ok(/<b class="ap-yes">For<\/b><span>Went over 12\.5 in 5 of the last 6 games/.test(row('Alpha One')) && /<b class="ap-no">Against<\/b><span>Listed as questionable/.test(row('Alpha One')), 'reasons for and against');
    ok(/Where you can bet it/.test(row('Beta Two')) && /FanDuel \+112<\/b><span>needs 47\.2%<\/span><span class="ap-yes">Good price/.test(row('Beta Two')) && /Old price, check it/.test(row('Beta Two')) && /Pays too little/.test(row('Beta Two')), 'every place with what it needs and a plain verdict');
    ok(/No sportsbook prices this line/.test(row('Gamma Three')) && gamma.offers[0].edge === null, 'an app-only line says there is nothing to check it against');
    ok(/It is listed only to show the best price for this game\./.test(h) && /you lose about \d+¢ per \$1/.test(h), 'a moneyline with no good price says it loses on average');
    ok(!/undefined|NaN|\[object/.test(h.replace(/data-[a-z-]+="[^"]*"/g, '')), 'no broken value in any explanation');
    // A record the scan wrote before these fields existed still reads.
    const old = structuredClone(data); for (const r of old.players.concat(old.moneylines)) { delete r.why; delete r.low; for (const o of r.offers) { delete o.fair; delete o.need; } }
    page.state.data = old; h = page.html();
    ok(/Alpha One/.test(h) && !/undefined|NaN|needs /.test(h.slice(0, h.indexOf('ap-notes'))), 'an older record shows without the new numbers');
    page.state.data = data; page.state.open.clear();
    page.saveBooks(['fanduel']);
    ok(!/Clears 57\.7% on PrizePicks/.test(page.html()), '"Clears" needs PrizePicks among my sportsbooks');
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
ok(!/fetch\(|PROPLINE_API_KEY|anthropic|gemini/i.test(read('../lib/sports/all-picks.mjs') + read('../lib/sports/all-picks-why.mjs')) && EXCHANGE_FEES.novig, 'no request and no AI call');
ok(/fetchKalshi = pacedFetch\(/.test(scan) && /startsWith\(KALSHI_BASE\) \? fetchKalshi/.test(scan), 'the scan paces Kalshi, whose prices this page names');

console.log(`sports-all-picks smoke: ${passed} checks passed`);
