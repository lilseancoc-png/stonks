// All picks smoke (lib/sports/all-picks.mjs + sports/all-picks.mjs, 2026-12-31).
// Offline: a made-up line history day; checks which place each bet is sent to,
// the tags, the record the scan writes, the four-read view, the page's rows
// and filters, and the wiring (route op, switch, MCP tool, scan, archive).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ALL_PICKS, ALL_PICKS_VERSION, EXCHANGE_FEES, decimalAfterFee, byOffer, playerOffers, moneylineOffers, playerTier, dayPicks, pickDates, buildAllPicks, writeAllPicks, allPicksLine, allPicksView, allPicksOn, NOT_IN_US, isBest, seenIn, bestPlayerLines } from '../lib/sports/all-picks.mjs';
import { fewGames, formReason, playerWhy, moneylineWhy, recentGames, teamForm } from '../lib/sports/all-picks-why.mjs';
import { CLOSING_FIELDS } from '../lib/sports/closing-prices.mjs';
import { LATE_STATS_MS } from '../lib/sports/late-stats.mjs';
import { RECORD, emptySums, addSums, sumsOf, recordRead, stepRecord, updateAllPicksRecord, recordLine } from '../lib/sports/all-picks-record.mjs';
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
  // Four books at 12.5 near 60% Over; FanDuel pays the most, DraftKings on 13.5.
  'g1|p1|points': { pp: [[T(5), 12.5]], bk: { draftkings: [[T(1), 13.5, 105, -125, 0.47]], fanduel: [[T(1), 12.5, -125, 100, 0.6]], betmgm: [[T(1), 12.5, -150, 120, 0.61]], betrivers: [[T(1), 12.5, -145, 115, 0.6]], fanatics: [[T(1), 12.5, -155, 125, 0.61]] } },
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
  eq(a.offers.map((o) => o.book).sort(), ['betmgm', 'betrivers', 'fanatics', 'fanduel', 'prizepicks'], 'only books on that exact number are named (DraftKings is on 13.5)');
  ok(a.offers[0].book === 'fanduel' && a.offers[0].price === -125, 'the best price first');
  // FanDuel: the other three books at 12.5 say 61% (median of 61, 60 and 61); -125 pays 1.8.
  near(a.offers[0].edge, 0.61 * 1.8 - 1, 'the edge leaves the book itself out of the fair chance');
  const pp = a.offers.find((o) => o.book === 'prizepicks');
  ok(pp.kind === 'pickem' && pp.price === null, 'PrizePicks has no price of its own');
  near(pp.edge, a.fair / 0.577 - 1, 'PrizePicks is measured against 57.7% a pick', 2e-3);
  ok(a.books === 5 && a.low <= Math.min(0.6, 0.61), 'the lowest book (DraftKings moved to this line) decides "clears"');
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
  const d = dayPicks({ sport: 'nba', date: DATE, games, file, best, issued, reports: [], now: NOW });
  const [beta, alpha] = d.players;
  eq(d.players.map((p) => p.player), ['Beta Two', 'Alpha One', 'Gamma Three'], 'the best pick, then a good price, then the app-only pick; a started game and a fair-only price are out');
  eq(alpha.from, ['board', 'best_bets'], 'one line for a bet that two lists name');
  ok(alpha.injury === 'Questionable' && alpha.stat_label === 'Points' && alpha.matchup === 'NY @ BOS', 'the injury status, stat name and game ride along');
  ok(isBest(beta) && !isBest(alpha) && alpha.offers[0].miss === 'hurt' && alpha.offers[0].edge > beta.offers[0].edge, 'a player on the injury report is never a best pick, however good the price');
  // The report is checked for a pick that carries no status of its own, and a
  // sport with no report at all names no player; its moneylines still can.
  const clean = structuredClone(best); delete clean.lists.player[0].injury;
  const people = new Map([['p1', { player_id: 'p1', name: 'Alpha One', team: 'bos' }], ['p2', { player_id: 'p2', name: 'Beta Two', team: 'lal' }]]);
  const listed = (reports) => dayPicks({ sport: 'nba', date: DATE, games, file, best: clean, issued, people, reports, now: NOW }).players.filter((p) => p.tier !== 'app_only').map((p) => [p.player, isBest(p), p.injury || null, p.offers[0].miss || null]);
  eq(listed([{ name: 'Alpha One', player_name: 'Alpha One', player: 'Alpha One', team: 'bos', code: 'bos', status: 'Questionable' }]), [['Beta Two', true, null, null], ['Alpha One', false, 'Questionable', 'hurt']], 'a saved pick is checked against the injury report too');
  eq(listed([]).map((p) => p[1]), [true, true], 'a report that names neither leaves both');
  eq(listed(null).map((p) => [p[1], p[3]]), [[false, 'report'], [false, 'report']], 'no report was read: no player is a best pick, and the reason says so');
  ok(d.players[2].tier === 'app_only' && d.players[2].offers[0].book === 'prizepicks' && d.players[2].chance === 0.49, 'a pick with no book names PrizePicks and keeps the board\'s chance');
  ok(d.moneylines[0].team === 'ny' && d.moneylines[0].team_name === 'New York Knicks' && d.moneylines[0].tier === 'good_price' && d.moneylines[1].tier === 'best_price', 'moneylines: the good price first, with the full team name');
}
// ---- a best pick: 2%+ after fees, three other places on that exact line, every one of them above what it needs
{
  const at = (over, p) => [[T(0.5), 7.5, over, -200, p]];
  const lead = (bk, seen) => playerOffers({ s: { bk }, sport: 'nba', stat: 'assists', side: 'over', line: 7.5, ...(seen ? { seen } : {}) }).offers[0];
  const good = { fanduel: at(112, 0.5), betmgm: at(-115, 0.5), betrivers: at(-110, 0.49), draftkings: at(-110, 0.51) };
  ok(lead(good).best && lead(good).others === 3 && lead(good).low === 0.49 && !lead(good).miss, 'three others, all above the 47.2% it needs');
  eq([lead({ ...good, draftkings: undefined }), lead({ ...good, fanduel: at(103, 0.5) }), lead({ ...good, betrivers: at(-110, 0.46) })].map((o) => [o.best, o.miss]), [[undefined, 'few'], [undefined, 'edge'], [undefined, 'low']], 'two others, a thin price, or one other that disagrees: not a best pick');
  const long = { fanduel: at(200, 0.35), betmgm: at(170, 0.36), betrivers: at(165, 0.36), draftkings: at(170, 0.35) };
  ok(lead(long).edge > 0.02 && lead(long).miss === 'chance', 'nor a long shot under 40%');
  ok(lead(good, (r) => r.book !== 'fanduel').miss === 'old' && lead(good, (r) => r.book !== 'draftkings').miss === 'few', 'a price the newest read did not have is no best pick, and does not vouch for another');
  // The fee decides: the same +106 is a best pick at a sportsbook, and not at an exchange.
  const fee = (book) => lead({ ...good, fanduel: undefined, [book]: at(106, 0.5), betrivers: at(-110, 0.5) });
  ok(fee('caesars').best && fee('novig').miss === 'edge' && fee('novig').edge < 0.02 && fee('novig').need > fee('caesars').need, 'what an exchange price needs counts its fee');
  const closing = { games: { g1: { players: { 'p1|points': { bk: { fanduel: [T(0.1), 0, 0, 0, 0, 0], betmgm: [T(2), 0, 0, 0, 0, 0] } } }, lines: {} } } };
  const rows = ['fanduel', 'betmgm', 'betrivers'].map((book) => ({ book }));
  eq(rows.map(seenIn(closing, NOW).player('g1', 'p1', 'points')), [true, false, false], 'seen: a row stamped in the last 30 minutes');
  const xb = { games: { g1: { players: { 'p1|points': { bk: {}, xb: { novig: [T(0.1), 0, 0, 0, 0, 0], prophetx: [T(2), 0, 0, 0, 0, 0] } } }, lines: { fanduel: [T(0.1)], betmgm: [T(2)] } } } };
  eq(['novig', 'prophetx'].map((book) => seenIn(xb, NOW).player('g1', 'p1', 'points')({ book, extra: true })), [true, false], 'an extra book is looked up among the extra books');
  ok(!seenIn(xb, NOW).player('g1', 'p1', 'points')({ book: 'novig' }), 'and never stands in for a regular one');
  eq(['fanduel', 'betmgm', 'betrivers'].map((book) => seenIn(xb, NOW).game('g1')({ book })), [true, false, false], 'the same for a game\u2019s prices');
  closing.games.g1.players['p1|points'].bk.fanduel[CLOSING_FIELDS.player_row.length - 1] = T(0.1);
  ok(!seenIn(closing, NOW).player('g1', 'p1', 'points')(rows[0]) && seenIn(null, NOW).player('g1', 'p1', 'points')(rows[2]), 'a pulled price is not; with no such file the line history decides');
  // Every posted line is checked, on both sides, and the best one a player and game is kept.
  const people = new Map([['p1', { player_id: 'p1', name: 'Alpha One', team: 'bos' }], ['p5', { player_id: 'p5', name: 'Traded Away', team: 'den' }]]);
  const ahead = new Map([['g1', games[0]]]), better = { ...good, fanduel: at(118, 0.5) };
  const every = (extra = {}) => bestPlayerLines({ sport: 'nba', file: { series: { 'g1|p1|assists': { bk: good }, 'g1|p1|rebounds': { bk: better }, 'g1|p5|assists': { bk: better }, 'g9|p1|assists': { bk: better }, 'g1|p1|made_up': { bk: better } } }, ahead, people, reports: [], ...extra });
  eq(every().map((p) => [p.player, p.stat, p.side, p.line]), [['Alpha One', 'rebounds', 'over', 7.5]], 'one a player and game, the one that pays most; not a player who changed teams, a game not ahead or an unknown stat');
  ok(!every({ reports: [{ player: 'Alpha One', player_name: 'Alpha One', name: 'Alpha One', team: 'bos', code: 'bos', status: 'Questionable' }] }).length, 'nor a player on the injury report');
  ok(!every({ reports: null }).length, 'nor anyone when no report was read');
  const flip = Object.fromEntries(Object.entries(better).map(([b, [[t, line, over, under, p]]]) => [b, [[t, line, under, over, 1 - p]]]));
  eq(bestPlayerLines({ sport: 'nba', file: { series: { 'g1|p1|assists': { bk: flip } } }, ahead, people, reports: [] }).map((p) => [p.side, p.edge]), [['under', every()[0].edge]], 'the same prices on the under side give the under, at the same return');
  // A moneyline is checked on both sides, also the one Best bets did not name.
  const ml = (h, a, p) => [[T(0.5), 220.5, 0.5, 4.5, 0.5, p, h, a, null]];
  const gbBest = { g1: { draftkings: ml(-120, 100, 0.53), fanduel: ml(-118, 100, 0.53), betrivers: ml(-120, 102, 0.53), betmgm: ml(-120, 122, 0.53) } };
  const d = dayPicks({ sport: 'nba', date: DATE, games, file: { series: {}, game_books: gbBest }, best: { lists: { moneyline: [{ game_id: 'g1', team: 'bos', tier: 'best_price' }] } }, now: NOW });
  ok(d.moneylines.length === 1 && d.moneylines[0].team === 'ny' && isBest(d.moneylines[0]) && d.moneylines[0].offers[0].book === 'betmgm', 'the side that is a best pick is the one listed');
  const noList = (gbAll) => dayPicks({ sport: 'nba', date: DATE, games, file: { series: {}, game_books: gbAll }, now: NOW }).moneylines.map((r) => r.game_id + ' ' + r.team);
  eq([noList(gbBest), noList({ ...gbBest, g2: gb.g2 })], [['g1 ny'], ['g1 ny']], 'a game no list named shows up only with a best pick');
  const mlLead = (seen) => moneylineOffers({ gb: gbBest.g1, team: 'ny', game: games[0], now: NOW, seen: (r) => !seen.includes(r.book) }).offers.find((o) => o.book === 'betmgm');
  eq([mlLead([]), mlLead(['draftkings']), mlLead(['betmgm'])].map((o) => [o.best, o.miss, o.others]), [[true, undefined, 3], [undefined, 'few', 2], [undefined, 'old', 3]], 'moneyline: another place the newest read did not have does not vouch, and its own price must be there');
  const kalshi = (h) => moneylineOffers({ gb: gbBest.g1, team: 'ny', game: games[0], now: NOW, venueRow: { venues: { kalshi: { tradable: true, bets: [{ market: 'moneyline', team: 'ny', ask: 0.44, cost: 0.45 }] } } }, venueRec: { fetched_utc: T(h) } }).offers.find((o) => o.book === 'kalshi');
  eq([kalshi(0.2), kalshi(0.75)].map((o) => [o.best, o.miss]), [[true, undefined], [undefined, 'old']], 'a Kalshi price from an older read is listed, never a best pick');
}
// ---- the best picks' own score
{
  const pick = (over = {}) => ({ date: DATE, game_id: 'g1', start_utc: START, player_id: 'p1', stat: 'points', side: 'over', line: 12.5, offers: [{ book: 'fanduel', price: 112, need: 0.4717, fair: 0.5, low: 0.49, others: 3, edge: 0.06, best: true }], ...over });
  const team = { ...pick({ player_id: undefined, stat: undefined, side: undefined, line: undefined }), team: 'ny' };
  const first = stepRecord({ sport: 'nba' }, { picks: [pick(), team], now: NOW });
  ok(first.added === 2 && first.record.since === DATE && first.record.rows[0].price === 112 && first.record.sums.all.n === 0, 'kept at its first listing');
  const again = stepRecord(first.record, { picks: [pick({ offers: [{ ...pick().offers[0], price: 130, need: 0.43 }] }), pick({ line: 13.5 })], now: NOW + 3600000 });
  ok(again.added === 0 && again.record.rows[0].price === 112 && again.record.rows[0].last_utc > again.record.rows[0].first_utc, 'a later price never replaces the first one, and one game holds one bet a player');
  ok(stepRecord(null, { picks: [pick()], now: Date.parse(START) + 1 }).added === 0, 'nothing is added once its game has started');
  const final = new Map([['g1', { ...games[0], status: 'final', home_score: 100, away_score: 104 }]]), after = Date.parse(START) + 4 * 3600000;
  const stats = (points) => ({ player_id: 'p1', game_id: 'g1', played: true, stats: { points } });
  const won = stepRecord(first.record, { games: final, box: [stats(15)], now: after }).record;
  eq(won.rows.map((r) => r.result), ['win', 'win'], 'graded from the stored score');
  near(won.rows[0].profit, 1 / 0.4717 - 1, 'a win pays what the price paid after fees');
  ok(stepRecord(first.record, { games: final, box: [stats(9)], now: after }).record.rows[0].profit === -1, 'a loss costs the stake');
  const tied = stepRecord(stepRecord(null, { picks: [pick({ line: 12 })], now: NOW }).record, { games: final, box: [stats(12)], now: after }).record;
  ok(tied.rows[0].result === 'push' && tied.rows[0].profit === 0 && tied.sums.all.tie === 1, 'a tie returns it');
  const grade = (opts) => stepRecord(first.record, { games: final, now: after, ...opts }).record.rows[0].result;
  const mate = { ...stats(8), player_id: 'p9' }, late = after + LATE_STATS_MS;
  ok(!grade({}) && grade({ now: late }) === 'void' && !grade({ now: late, sure: { rows: false } }), 'a game with no box score waits 3 days, then is void; never when the file did not load');
  ok(grade({ box: [mate] }) === 'void', 'NBA: the box score is in and he is not: he did not play');
  // NFL: snap counts first (every stat 0), the stats hours later.
  const nfl = (box, now = after) => stepRecord({ ...first.record, sport: 'nfl' }, { games: final, box, now }).record.rows[0].result;
  const snaps = { ...stats(0), source: 'snaps', snaps: 40 };
  eq([nfl([snaps]), nfl([snaps, mate]), nfl([mate]), nfl([mate, { ...snaps, player_id: 'p8' }])], [undefined, 'loss', undefined, 'void'], 'NFL: snap counts alone are not stats, and a missing player waits for them');
  const blank = { ...stats(8), stats: { points: null } };
  eq([nfl([mate, blank]), nfl([mate, blank], late), nfl([mate], late)], [undefined, 'loss', 'void'], 'NFL: a blank stat waits 3 days, then counts as 0; no row after 3 days is void');
  ok(!grade({ games: new Map(), now: after }) && grade({ games: new Map(), now: after + 8 * 86400000 }) === 'void' && !grade({ games: new Map(), now: after + 8 * 86400000, sure: { games: false } }), 'the same for a game with no final score, after seven days');
  ok(grade({ games: new Map([['g1', { ...games[0], status: 'postponed' }]]) }) === 'void', 'a game called off is void');
  // The read: by game, and never "proven" early.
  const many = (n, share, g = n) => Array.from({ length: n }, (_, i) => ({ game_id: 'x' + (i % g), player_id: 'p' + i, need: 0.5, ...((i * 7) % 10 < share * 10 ? { result: 'win', profit: 1 } : { result: 'loss', profit: -1 }) }));
  eq([[], many(20, 0.9), many(40, 0.5), many(40, 0.9), many(400, 0.7), many(40, 0.1), many(40, 0.9, 5)].map((r) => recordRead(sumsOf(r)).state), ['none', 'few', 'open', 'ahead', 'proven', 'behind', 'few'], 'the states');
  const rd = recordRead(sumsOf(many(100, 0.6)));
  near(rd.return, 0.2, 'return per $1'); near(rd.high - rd.return, 1.984 * Math.sqrt(0.96 * 100 / 99) / 10, 'with one bet a game its range is the plain 95% range');
  // Ten games, five won: profit sd 1, so a half width of 2.262 x sqrt(10 / 9) / sqrt(10).
  const ten = recordRead(sumsOf(many(10, 0.5)));
  near(ten.high - ten.return, 2.262 * Math.sqrt(1 / 9), 'few games make the range wider (G / (G - 1))', 0.005);
  ok(recordRead(sumsOf(many(100, 0.6, 20))).games === 20 && addSums(sumsOf(many(10, 0.5)), sumsOf(many(20, 0.5))).n === 30 && sumsOf([{ result: 'void' }]).n === 0 && emptySums().n === 0, 'sums add up; a void bet is no bet');
  // Old days fold into sums; the score keeps them.
  const old = [...Array.from({ length: RECORD.keep }, (_, i) => ({ ...many(1, 1)[0], date: '2026-11-01', game_id: 'o' + i, start_utc: T(900) })), { ...won.rows[0], date: '2026-11-02' }];
  const folded = stepRecord({ sport: 'nba', since: '2026-11-01', rows: old }, { now: NOW }).record;
  ok(folded.rows.length === 1 && folded.past.until === '2026-11-01' && folded.sums.all.n === RECORD.keep + 1 && folded.since === '2026-11-01', 'folded days still count');
  // The scan's step, on a store.
  const disk = new Map(), file = { rawGet: async (k) => disk.get(k) ?? null, rawPut: async (k, v) => { disk.set(k, Buffer.from(v)); } }, key = sportsKey('all-picks-record', { sport: 'nba' });
  const files = { status: { seasons: [2026] }, games: { games: [...final.values()] }, 'player-games': packRows([{ ...stats(15), team: 'bos', date: DATE }]) };
  const load = async (kind) => files[kind] ?? null, list = { players: [pick(), pick({ player_id: 'p2', offers: [{ ...pick().offers[0], best: undefined }] })], moneylines: [team] };
  const one = await updateAllPicksRecord({ store: file, load, sport: 'nba', rec: list, best: isBest, now: NOW });
  ok(one.added === 2 && one.summary.open === 2 && /2 added, 0 graded, 2 waiting$/.test(recordLine('nba', one)), 'only best picks are kept; counts only in the log');
  const two = await updateAllPicksRecord({ store: file, load, sport: 'nba', now: after });
  ok(two.graded === 2 && two.summary.sums.all.won === 2 && two.summary.sums.player.n === 1 && two.summary.sums.moneyline.n === 1 && JSON.parse(disk.get(key)).rows.length === 2, 'a scan with no new list still grades');
  // The whole game's box lines are read, not only his: a teammate's stats say they have landed.
  const nflDisk = new Map(), nflStore = { rawGet: async (k) => nflDisk.get(k) ?? null, rawPut: async (k, v) => { nflDisk.set(k, Buffer.from(v)); } };
  const nflStep = (rows, now) => updateAllPicksRecord({ store: nflStore, load: async (kind) => (kind === 'player-games' ? packRows(rows) : files[kind] ?? null), sport: 'nfl', rec: now ? null : { players: [pick()], moneylines: [] }, best: isBest, now: now || NOW });
  eq([(await nflStep([])).added, (await nflStep([snaps], after)).graded, (await nflStep([snaps, mate], after)).graded], [1, 0, 1], 'NFL on a store: waits on snap counts alone, graded once the stats are in');
  disk.set(key, Buffer.from('{"rows":"?"}'));
  await assert.rejects(updateAllPicksRecord({ store: file, load, sport: 'nba', rec: list, best: isBest, now: NOW }), /invalid/); passed++;
  const old1 = JSON.stringify({ version: 'all-picks-record-0', rows: [], sums: {} });
  disk.set(key, Buffer.from(old1));
  await assert.rejects(updateAllPicksRecord({ store: file, load, sport: 'nba', rec: list, best: isBest, now: NOW }), /invalid/); passed++;
  ok(String(disk.get(key)) === old1, 'a score kept under another version is an error and is left as it was');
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
  const short = (values, sport = 'nba') => fewGames({ sport, rows: log(values), stat: 'points' })?.[1];
  eq([short([20, 20, 20]), short([20], 'soccer'), short([]), short([1, 2, 3, 4, 5])], ['We have only 3 stored games with this team, too few to judge recent form.', 'We have only 1 stored match with this team, too few to judge recent form.', 'We have no stored games with this team, so there is no recent form to judge.', undefined], 'too few games to judge is said');
  const bare = { sport: 'nba', s: null, stat: 'points', side: 'over', line: 12.5, rows: log([20, 20]), now: NOW };
  ok(playerWhy({ ...bare, known: true }).length === 1 && !playerWhy(bare).length, 'and only when every stored season was read');
  const mixed = [...log([20, 20, 20]), ...log([5, 5, 5], 'ny').map((r) => ({ ...r, date: '2026-10-01' }))];
  ok(recentGames(mixed, { playerId: 'p1', team: 'bos', date: DATE }).length === 3 && !recentGames(mixed, { playerId: 'p1', team: 'lal', date: DATE }).length, 'only games with his team today count');
  const s = { pp: [[T(5), 12.5]], xb: { kalshi: [[T(1), 12.5, null, null, 0.66]] }, bk: { draftkings: [[T(6), 12.5, -110, -110, 0.5], [T(1), 13.5, -110, -110, 0.5]], fanduel: [[T(6), 12.5, -110, -110, 0.5], [T(1), 13.5, -110, -110, 0.5]], betmgm: [[T(6), 12.5, -110, -110, 0.5], [T(1), 13.5, -110, -110, 0.5]] } };
  const w = playerWhy({ sport: 'nba', s, stat: 'points', side: 'over', line: 12.5, need: 0.6, injury: 'Questionable', now: NOW });
  eq(w, [['+', 'Traders on Kalshi put it at 66%.'], ['+', 'The sportsbooks have moved toward the over since PrizePicks set its line.'], ['-', 'Listed as questionable on the injury report. Check the lineup before you bet.']], 'Kalshi, a line that moved, and the injury report');
  ok(playerWhy({ sport: 'nba', s, stat: 'points', side: 'under', line: 12.5, need: 0.6, now: NOW }).every(([d]) => d === '-'), 'the same facts speak against the other side');
  ok(!playerWhy({ sport: 'nba', s: { ...s, xb: { kalshi: [[T(1), 13.5, null, null, 0.66]] } }, stat: 'points', side: 'over', line: 12.5, need: 0.6, now: NOW }).some(([, t]) => /Kalshi/.test(t)), 'Kalshi on another line says nothing about this one');
  const done = (i, h, a, hs, as) => ({ game_id: 'd' + i, status: 'final', home_team: h, away_team: a, home_score: hs, away_score: as, start_utc: `2026-11-${10 + i}T00:30:00Z` });
  const all = [0, 1, 2, 3, 4].flatMap((i) => [done(i, 'ny', 'chi', 100, i ? 90 : 110), done(i, 'mia', 'bos', 100, 90)]);
  eq(teamForm(all, 'ny', { sport: 'nba', before: NOW }), { games: 5, wins: 4, draws: 0, sport: 'nba' }, 'wins in the last games');
  const mw = moneylineWhy({ sport: 'nba', m: { model: { model: 0.48, lean: false, validated: true, beats_market: false } }, game: games[0], team: 'ny', name: 'New York Knicks', otherName: 'Boston Celtics', fair: 0.36, all, steps: [[T(6), 220, 4.5, 0.69, null], [T(1), 220, 4.5, 0.64, null]] });
  eq(mw, [['', 'Our team model gives them 48%, higher than the sportsbooks. We do not count it here: it has not beaten the sportsbooks\u2019 own prices on past games.'], ['+', 'The sportsbooks moved toward them: up 5 points since we first saw the game.'], ['', 'New York Knicks won 4 of their last 5 games. Boston Celtics won 0 of their last 5.']], 'a moneyline: the model, the move and both teams\u2019 form');
  const reads = (o) => moneylineWhy({ sport: 'nba', m: null, game: games[0], team: 'ny', fair: 0.36, ...o }).map(([, t]) => t);
  eq(['ny', 'draw'].map((team) => reads({ sport: 'soccer', team, steps: [[T(6), 2.5, 0.5, 0.5, 0.2], [T(1), 2.5, 0.5, 0.5, 0.26]] })[0]), ['The sportsbooks moved away from them: down 6 points since we first saw the game.', 'The sportsbooks moved toward the draw: up 6 points since we first saw the game.'], 'the away side\u2019s chance leaves the draw out');
  ok(/20%, lower than the sportsbooks/.test(reads({ m: { model: { model: 0.2 } } })[0]) && /37%, about the same as the sportsbooks/.test(reads({ m: { model: { model: 0.37 } } })[0]), 'our model: higher, lower or about the same');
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
const build = (injuries) => buildAllPicks({ sport: 'nba', now: NOW, store: mem, load: recordLoader(mem), env: {}, view: board, injuries });
const rec = await build({ state: 'ok', reports: [] });
ok(rec.version === ALL_PICKS_VERSION && rec.dates.length === 1 && rec.players[0].player === 'Alpha One' && isBest(rec.players[0]) && rec.players.at(-1).player === 'Gamma Three' && !isBest(rec.players.at(-1)) && rec.moneylines.length === 2, 'built from the stored day and the board\'s own picks');
ok(rec.players[0].why.some(([d, t]) => d === '+' && t === 'Went over 12.5 in 5 of the last 6 games, averaging 17.5.') && rec.moneylines.every((m) => Array.isArray(m.why)) && !rec.why_failed, 'the scan saves the reasons, with the stored games read for the listed players');
// Every listed line says something, also a player with no stored game and a
// scan that could not read the stored games.
const told = (r) => [...r.players, ...r.moneylines].every((x) => x.why.length && x.why.every(([d, t]) => ['+', '-', ''].includes(d) && /\.$/.test(t)));
ok(told(rec) && /^We have no stored games with this team/.test(rec.players.at(-1).why[0][1]), 'every listed line has a reason, also for a player with no stored game');
{
  const key = sportsKey('player-games', { sport: 'nba', season: 2026 }), kept = objects.get(key);
  objects.delete(key);
  const blind = await build({ state: 'ok', reports: [] });
  ok(told(blind) && /nothing else on record/.test(blind.players.at(-1).why[0][1]) && ![...blind.players].some((x) => x.why.some(([, t]) => /stored games/.test(t))), 'games that could not be read are never called "no games"');
  objects.set(key, kept);
}
const saved = await writeAllPicks(mem, 'nba', rec);
const line = allPicksLine('nba', rec, saved);
ok(/3 player lines, 2 moneylines on 1 day\(s\), 2 best, \d explained/.test(line) && !/Alpha|Gamma|fanduel|over/i.test(line), 'the public log prints counts only');
// A failed injury read, and a sport that has no report (soccer's read says `none`).
for (const injuries of [null, { state: 'ok', none: true, reports: [] }]) {
  const blind = await build(injuries);
  ok(!rec.no_report && blind.no_report === true && !blind.players.some(isBest) && blind.players.some((p) => p.offers[0].miss === 'report') && blind.moneylines.length === rec.moneylines.length && /no injury report: no player can be best/.test(allPicksLine('nba', blind, saved)), 'no injury report: no player is a best pick, and the record and the log say so');
}
{
  reads = 0;
  const v = await allPicksView(mem, { now: NOW + 10 * 60000, env: {} });
  ok(reads === 4 && v.state === 'ok' && v.players.length === 3 && v.sports.nba.age_minutes === 10 && !v.sports.nba.old && v.sports.mlb.state === 'none', 'four store reads for every sport');
  const later = await allPicksView(mem, { now: Date.parse(START) + 60000, env: {} });
  ok(later.players.every((p) => p.game_id === 'g2') && later.sports.nba.old, 'a game that started is gone, an old record says so');
  const from = async (over) => { const was = objects.get(sportsKey('all-picks', { sport: 'nba' })); put('all-picks', { sport: 'nba' }, { ...rec, ...over }); const x = await allPicksView(mem, { now: NOW, env: {} }); objects.set(sportsKey('all-picks', { sport: 'nba' }), was); return x; };
  const other = await from({ version: 'all-picks-1' }), blind = await from({ no_report: true });
  ok(other.state === 'none' && !other.players.length && !other.moneylines.length, 'a list saved under another version is not shown');
  ok(blind.sports.nba.no_report === true && !('no_report' in v.sports.nba), 'the view passes on that no injury report was read');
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
    const rows = () => h.match(/<li class="ap-row"[\s\S]*?(?=<li class="ap-row"|<\/ol>)/g) || [], row = (name) => rows().find((x) => x.includes(name)) || '';
    const alpha = data.players.find((p) => p.player === 'Alpha One'), beta = data.players.find((p) => p.player === 'Beta Two'), gamma = data.players.find((p) => p.player === 'Gamma Three');
    // The best picks lead, in one list; the rest is one closed line.
    const cut = h.indexOf('<details class="ap-rest"');
    ok(/Best picks <span>2<\/span>/.test(h) && h.indexOf('Alpha One') < h.indexOf('Beta Two') && h.indexOf('Beta Two') < cut, 'the best picks come first, the one that pays most for its chance on top');
    ok(/<details class="ap-rest"><summary>4 other picks we do not recommend</.test(h) && ['Gamma Three', 'New York Knicks', 'Buffalo Bills'].every((n) => h.indexOf(n) > cut), 'everything else is folded away as not recommended');
    ok((h.match(/class="ap-word">Use /g) || []).length === 2 && h.lastIndexOf('class="ap-word">Use ') < cut && (h.slice(cut).match(/class="ap-use ap-poor"/g) || []).length === 4, 'only a best pick says "Use"');
    ok(/Over 12\.5 Points/.test(row('Alpha One')) && /Use <\/span>FanDuel <span class="ap-price">−125</.test(row('Alpha One')) && /All 3 others agree/.test(row('Alpha One')), 'a pick reads: player, bet, the sportsbook to use, its price and who agrees');
    ok(/New York Knicks to win/.test(h) && /FanDuel <span class="ap-price">\+185/.test(h) && /Only 2 to compare/.test(row('New York Knicks')), 'a moneyline names the team and the book, and says what it lacked');
    ok(/href="\/\?tab=sports-nba&player=p1"/.test(h) && /data-ap-sport="nfl"/.test(h) && !/data-ap-sport="mlb"/.test(h) && /No picks right now: MLB, Soccer\./.test(h), 'player links; only sports with picks get a button');
    ok(/No list has a proven edge yet/.test(h) && /This bar is not proven/.test(h) && /286 bets at closing prices, \+12¢ per \$1/.test(h) && /187 bets came to −4¢ per \$1/.test(h) && !/promising/.test(h) && /too few NFL lines and moneylines to check/.test(h) && /PrizePicks needs two or more picks/.test(h), 'the honest lines and the PrizePicks rule are on the page');
    ok(/data-ap-day="Today"/.test(h) && /Sun, Dec 13/.test(h), 'days are offered when there is more than one');
    // The percent, the price and the words agree on every line, and a second
    // place is offered only when it is a best pick too (the faults of Dec 31).
    ok(row('Alpha One').includes(`<b>${Math.round(alpha.offers[0].fair * 100)}%</b>`) && /needs 56%/.test(row('Alpha One')), 'the percent is the one the named price is judged on, with what it needs beside it');
    ok(/<small>or PrizePicks<\/small>/.test(row('Alpha One')), 'a second place that is a best pick too is offered');
    ok(beta.offers[1].edge < 0 && !/<small>or /.test(row('Beta Two')) && /only here, the others fall short/.test(row('Beta Two')), 'a second place that falls short is never offered');
    // Open one line: the reasons, in the line's own numbers.
    ok(!/class="ap-why"/.test(h) && (h.match(/data-ap="why" aria-expanded="false"/g) || []).length === 6, 'every line can be opened; all start closed');
    alpha.why.push(['-', 'A reason against it.']);
    for (const li of h.match(/data-ap-row="[^"]+"/g)) page.state.open.add(li.slice(13, -1));
    h = page.html();
    ok((h.match(/class="ap-why"/g) || []).length === h.match(/data-ap-row="/g).length, 'every line has an explanation');
    ok(/FanDuel pays −125, so this has to win 55\.6% of the time to break even\. Going by everyone else’s prices, the chance is 61\.0%\. If they are right, you make about 10¢ per \$1 on average\. It is a best pick because all 3 others at this line agree: even the lowest says 60\.0%\./.test(row('Alpha One')), 'the price in words, and why it is a best pick');
    ok(/<b class="ap-yes">For<\/b><span>Went over 12\.5 in 5 of the last 6 games/.test(row('Alpha One')) && /<b class="ap-no">Against<\/b><span>A reason against it/.test(row('Alpha One')), 'reasons for and against');
    ok(/Where you can bet it/.test(row('Beta Two')) && /FanDuel \+112<\/b><span>needs 47\.2%<\/span><span class="ap-yes">Best pick/.test(row('Beta Two')) && /Old price, check it/.test(row('Beta Two')) && /class="ap-no">Pays too little/.test(row('Beta Two')), 'every place with what it needs and a plain verdict');
    ok(/No sportsbook prices this line/.test(row('Gamma Three')) && gamma.offers[0].edge === null, 'an app-only line says there is nothing to check it against');
    ok(/We left it out of the best picks because only 2 other places price this exact bet\./.test(row('New York Knicks')) && /you lose about \d+¢ per \$1/.test(row('Golden State')), 'a line that fell short says why');
    ok(!/undefined|NaN|\[object/.test(h.replace(/data-[a-z-]+="[^"]*"/g, '')), 'no broken value in any explanation');
    // Every other reason a place can fall short has its own words.
    for (const [miss, tag, words] of [['old', 'Price may be gone', /may be gone\./], ['low', 'Not all agree', /do not all agree: the lowest says 50\.0%\./], ['chance', 'Long shot', /less than 40% of the time\./], ['hurt', 'Injury report', /on the injury report\./], ['report', 'Injuries not checked', /no injury report to check the player against\./], ['edge', 'About even', /too little to matter\./]]) {
      const was = beta.offers; beta.offers = [{ ...was[0], best: undefined, miss }];
      h = page.html(); const x = row('Beta Two');
      ok(x.includes('<i class="ap-tag">' + tag + '</i>') && words.test(x) && !/Use </.test(x), 'not a best pick: ' + miss);
      beta.offers = was;
    }
    ok(!/We have no injury report/.test(h), 'a sport whose report was read says nothing about it');
    data.sports.nba.no_report = true; data.sports.nfl.no_report = true; h = page.html();
    ok(/is not on the injury report\. We have no injury report for NBA right now, so no player there can be one\.</.test(h), 'one with no report says so, and a sport with only moneylines is left out');
    delete data.sports.nba.no_report; delete data.sports.nfl.no_report;
    page.state.open.clear();
    // Our own score, good or bad, in one line.
    ok(/Our score:<\/b> none graded yet/.test(page.html()), 'no graded pick yet says so');
    const score = (x) => { data.record = { since: '2027-01-01', missing: [], all: x }; return /<p class="ap-score[\s\S]*?<\/p>/.exec(page.html())[0]; }, had = data.record;
    ok(/Our score since Jan 1:<\/b> 12 won, 9 lost, 1 tied, \+4¢ per \$1 bet\. Too few to judge\./.test(score({ state: 'few', bets: 22, won: 12, lost: 9, ties: 1, return: 0.041 })), 'a short score says it is too short');
    ok(/−9¢ per \$1 bet \(likely between −17¢ and −1¢\)\. These have lost so far\. Do not rely on them\./.test(score({ state: 'behind', bets: 400, won: 180, lost: 220, return: -0.09, low: -0.17, high: -0.01 })), 'a losing score is shown as plainly');
    ok(/Not proven yet/.test(score({ state: 'open', bets: 40, won: 22, lost: 18, return: 0.05, low: -0.2, high: 0.3 })) && /Ahead so far, not proven/.test(score({ state: 'ahead', bets: 40, won: 30, lost: 10, return: 0.3, low: 0.05, high: 0.5 })) && /Ahead over 400 bets/.test(score({ state: 'proven', bets: 400, won: 230, lost: 170, return: 0.1, low: 0.01, high: 0.2 })), 'the other states');
    data.record = had;
    page.saveBooks(['betmgm']);
    h = page.html();
    ok(/BetMGM <span class="ap-price">−150/.test(h) && !/class="ap-word">Use /.test(h) && /No best pick at your sportsbooks right now/.test(h) && /2 best picks are at sportsbooks you did not choose/.test(h) && !/Gamma Three/.test(h) && /1 pick is hidden/.test(h) && /My sportsbooks: 1 of/.test(h), 'my sportsbooks: nothing there is a best pick, and the ones elsewhere are counted');
    page.saveBooks(['betrivers']); h = page.html();
    ok(/Use <\/span>BetRivers <span class="ap-price">−145/.test(row('Alpha One')) && /1 best pick is at sportsbooks you did not choose/.test(h) && h.indexOf('Beta Two') > h.indexOf('ap-rest'), 'my sportsbooks: a best pick there is named with that place, another falls to the rest');
    // Only doubtful places left: say so, and never offer one as the second choice.
    page.saveBooks(null);
    const whole = alpha.offers;
    alpha.offers = [{ ...whole[0], best: undefined, miss: 'old', far: true }]; h = page.html(); ok(/Too good, check it/.test(row('Alpha One')) && /check it first/.test(row('Alpha One')) && h.indexOf('Alpha One') > h.indexOf('ap-rest'), 'a far price used alone says to check it');
    alpha.offers = [whole[0], { ...whole[1], book: 'odd', name: 'Odd Book', far: true, best: undefined }]; h = page.html();
    ok(!/or Odd Book/.test(h) && /only here, the others fall short/.test(row('Alpha One')), 'a doubtful price is never the second choice');
    alpha.offers = whole;
    page.state.sport = 'nfl'; h = page.html();
    ok(/Buffalo Bills to win/.test(h) && !/Alpha One/.test(h) && /Nothing meets our bar right now\./.test(h) && /rather show none than a weak one/.test(h), 'one sport at a time; no best pick says so');
    page.state.sport = 'all'; page.state.at = NOW - 100 * 60000;
    ok(/ap-old/.test(page.html()) && /Check the price in the app first/.test(page.html()), 'prices over 90 minutes old carry a warning');
    page.state.at = NOW;
    // A list the view already found too old holds no best pick, and says so.
    page.state.data = await allPicksView(mem, { now: NOW + 100 * 60000, env: {} }); h = page.html();
    ok(!/class="ap-word">Use /.test(h) && /These prices are too old to call anything a best pick\./.test(h) && /Alpha One/.test(h), 'an old list names no best pick');
    // More than ten: the first ten, the rest one tap away.
    page.state.data = { ...data, players: Array.from({ length: 13 }, (_, i) => ({ ...alpha, player_id: 'n' + i, player: 'Many ' + i })) }; h = page.html();
    ok(/Best picks <span>13<\/span>/.test(h) && /Show all 13/.test(h) && /Many 9</.test(h) && !/Many 10</.test(h), 'ten best picks at first, the rest on a tap');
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
