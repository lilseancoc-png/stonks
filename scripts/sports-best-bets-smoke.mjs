// Best-bets summary smoke (lib/sports/best-bets.mjs, 2026-12-10). Offline:
// a made-up line history day, players, injury report, venue record and team
// model; checks the ranking rules, the reasons, the freeze, the grading and
// the wiring (route op, MCP tool, switch, store kinds, scan and data job).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildBestBets, rankPlayerLine, rankAltLines, rankBookProp, rankMoneyline, rankGameLine, bestBetsText, foldFreeze, gradeBestBets, gradePick,
  recordSummary, bestBetsOn, BEST_BETS, BEST_BETS_VERSION, BEST_BETS_RULES, compactPick, freezeBestBets, updateBestBetsRecord, bestBetsView,
  nextGameDay,
} from '../lib/sports/best-bets.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { recordLoader } from '../lib/sports/http.mjs';
import { gzipSync } from 'node:zlib';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const NOW = Date.parse('2026-12-10T20:00:00Z'); // 3 PM ET
const DATE = '2026-12-10';
const T = (h) => new Date(NOW - h * 3600000).toISOString().replace(':00.000Z', 'Z');
const START = '2026-12-11T00:30:00Z';
const games = [
  { game_id: 'g1', sport: 'nba', season: 2026, status: 'scheduled', home_team: 'bos', away_team: 'ny', start_utc: START, local_date: DATE },
  { game_id: 'g2', sport: 'nba', season: 2026, status: 'scheduled', home_team: 'lal', away_team: 'gs', start_utc: '2026-12-11T03:00:00Z', local_date: DATE },
  { game_id: 'g0', sport: 'nba', season: 2026, status: 'final', home_team: 'mia', away_team: 'orl', start_utc: '2026-12-10T00:00:00Z', local_date: '2026-12-09', home_score: 110, away_score: 100 },
];
const players = [
  { player_id: 'p1', name: 'Alpha One', team: 'bos' }, { player_id: 'p2', name: 'Beta Two', team: 'ny' },
  { player_id: 'p3', name: 'Gamma Three', team: 'lal' }, { player_id: 'p4', name: 'Delta Four', team: 'gs' }, { player_id: 'p5', name: 'Echo Five', team: 'bos' },
];
// bk step: [t, line, over_am, under_am, over_no_vig]
const books = (line, p, t = T(1)) => ({ draftkings: [[t, line, -150, 120, p]], fanduel: [[t, line, -145, 118, p - 0.01]], betmgm: [[t, line, -155, 125, p + 0.01]] });
const file = {
  series: {
    // p1 points: PP 20.5, books 22.5 at 52% Over -> Over 20.5 well above break-even; PrizePicks never moved while the books rose.
    'g1|p1|points': { pp: [[T(6), 20.5]], bk: { draftkings: [[T(6), 20.5, -110, -110, 0.5], [T(1), 22.5, -110, -110, 0.52]], fanduel: [[T(6), 20.5, -110, -110, 0.5], [T(1), 22.5, -112, -108, 0.51]], betmgm: [[T(6), 20.5, -110, -110, 0.5], [T(1), 22.5, -105, -115, 0.53]] },
      md: [[T(1), 23.4, 23.1]], gb: [[T(1), [17.5, 18.5]]], dm: [[T(1), [23.5]]] },
    // p2 rebounds: books right at the line, ~50%: below the floor, not listed.
    'g1|p2|rebounds': { pp: [[T(5), 8.5]], bk: books(8.5, 0.5), md: [[T(1), 8.4, 8.6]] },
    // p3 assists: 2 books only, 58% under at the line -> best of today (half weight).
    'g2|p3|assists': { pp: [[T(5), 7.5]], bk: { draftkings: [[T(1), 7.5, 140, -175, 0.42]], fanduel: [[T(1), 7.5, 135, -170, 0.42]] }, md: [[T(1), 6.9, 6.5]] },
    // p4 points: out on the injury report -> skipped.
    'g2|p4|points': { pp: [[T(5), 25.5]], bk: books(27.5, 0.55), md: [[T(1), 27, 26]] },
    // p5 points: questionable, books 58% over -> listed with -1.
    'g1|p5|points': { pp: [[T(5), 12.5]], bk: books(12.5, 0.6), md: [[T(1), 13.5, 13.9]],
      xb: { hardrock: [[T(1), 12.5, 120, -150, 0.44]], underdog: [[T(1), 12.5, 200, -300, 0.3]], kalshi: [[T(1), 12.5, -150, 120, 0.6]] } },
  },
  games: { g1: [[T(1), 220.5, -4.5, 0.64]], g2: [[T(1), 230.5, 2.5, 0.42]] },
  game_books: {
    // [t, total, over_nv, home_margin, home_cover_nv, home_win_nv, home_ml, away_ml, draw_ml]
    g1: { draftkings: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, -190, 160, null]], fanduel: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, -185, 155, null]], betmgm: [[T(1), 221.5, 0.48, 4.5, 0.5, 0.64, -200, 175, null]],
      kalshi: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.6, -150, 150, null]] },
    g2: { draftkings: [[T(1), 230.5, 0.5, -2.5, 0.5, 0.42, 120, -140, null]], fanduel: [[T(1), 230.5, 0.5, -2.5, 0.5, 0.42, 118, -138, null]] },
  },
};
const reports = [{ name: 'Delta Four', team: 'gs', code: 'gs', status: 'Out' }, { name: 'Echo Five', team: 'bos', code: 'bos', status: 'Questionable', detail: 'ankle' }];
const venueRec = { fetched_utc: T(0.5), games: { g1: { home: 'bos', away: 'ny', venues: { kalshi: { tradable: true, bets: [{ market: 'moneyline', team: 'ny', p: 0.36, cost: 0.33, american: 203 }, { market: 'total', side: 'under', line: 220.5, p: 0.5, cost: 0.47 }] },
  polymarket_intl: { tradable: false, bets: [{ market: 'moneyline', team: 'ny', p: 0.3, cost: 0.2 }] } } } } };

// ---- player lines
const s1 = file.series['g1|p1|points'];
const r1 = rankPlayerLine({ sport: 'nba', s: s1, stat: 'points', model: null, now: NOW });
ok(r1.side === 'over' && r1.line === 20.5 && r1.book_count === 3, 'player line: the Over at PrizePicks 20.5 from 3 books');
ok(r1.lowest >= BEST_BETS.breakeven && r1.tier === 'clears', 'lowest of 3 books above 57.7% = clears');
ok(r1.parts.books === 5 && r1.parts.line_moved === 1 && r1.evidence.line_moved, 'book points capped at 5 and the line-moved point');
ok(r1.parts.form === 0.5, 'form point: last 10 at 23.1 over 20.5');
ok(/3 sportsbooks price over 20\.5: the lowest of them gives/.test(r1.why[0]) && /moved to 20\.5 on the same curve/.test(r1.why[0]), 'the books reason names the curve move');
ok(r1.why.some((w) => /books moved from 20\.5 to 22\.5/.test(w)), 'the stale reason names the move');
const r2 = rankPlayerLine({ sport: 'nba', s: file.series['g1|p2|rebounds'], stat: 'rebounds', model: null, now: NOW });
ok(r2.tier === null, 'a coin-flip line has no tier');
const r3 = rankPlayerLine({ sport: 'nba', s: file.series['g2|p3|assists'], stat: 'assists', model: null, now: NOW });
ok(r3.side === 'under' && r3.book_count === 2 && r3.tier === 'best_of_today' && r3.parts.books < 2.6, '2 books: median at half weight, never clears');
const r5 = rankPlayerLine({ sport: 'nba', s: file.series['g1|p5|points'], stat: 'points', model: null, now: NOW, injury: { state: 'questionable', status: 'Questionable' } });
ok(r5.parts.questionable === -1 && r5.parts.ladder === 0.5 && r5.evidence.ladder === 'kalshi', 'questionable -1, the Kalshi ladder +0.5');
ok(r5.book_count === 3, 'extra books (Hard Rock, Underdog, Kalshi) never count toward the books');
ok(rankPlayerLine({ sport: 'nba', s: { pp: [[T(1), 10.5]] }, stat: 'points', model: null, now: NOW }) === null, 'no book, no rank');

// ---- Goblin / Demon
const alts = rankAltLines({ sport: 'nba', s: s1, stat: 'points', model: null });
const gob = alts.find((a) => a.list === 'goblin'), dem = alts.find((a) => a.list === 'demon');
ok(gob.line === 18.5 && gob.side === 'over' && gob.chance > 0.7, 'Goblin: the one nearest the standard line, Over, high chance');
ok(dem.line === 23.5 && dem.chance < 0.55, 'Demon: the lowest demon line');
ok(/Goblin lines pay less/.test(gob.why[1]) && /Demon lines pay more/.test(dem.why[1]), 'payout notes');
ok(!rankAltLines({ sport: 'nba', s: { ...s1, gb: [[T(1), [9.5]]], dm: [] }, stat: 'points', model: null }).length, 'a Goblin 13 points from any book line is not priced');

// ---- 2026-12-22 (best-bets-3): a whole-number line can tie. PrizePicks
// removes a tied pick, so the chance counts the picks that do not tie (as the
// record grades them), with the tie and the outright win chance beside it.
{
  const whole = { pp: [[T(1), 4]], bk: { draftkings: [[T(1), 3.5, -150, 120, 0.6]], fanduel: [[T(1), 4.5, 130, -160, 0.4]], betmgm: [[T(1), 3.5, -145, 118, 0.59]] } };
  const w = rankPlayerLine({ sport: 'nfl', s: whole, stat: 'receptions', model: null, now: NOW });
  ok(w && w.line === 4 && w.push > 0.1 && w.push < 0.3, 'whole line 4: the tie chance (exactly 4) is stated');
  ok(Math.abs(w.win_outright - w.chance * (1 - w.push)) < 0.002 && w.win_outright < w.chance, 'the outright win chance is the decided chance times no tie');
  ok(w.why.some((x) => /wins outright/.test(x) && /tie that removes the pick/.test(x)), 'the why names the tie');
  const half = rankPlayerLine({ sport: 'nfl', s: { ...whole, pp: [[T(1), 4.5]] }, stat: 'receptions', model: null, now: NOW });
  ok(half && half.push == null && half.win_outright == null, 'a half line never ties');
  const same = rankPlayerLine({ sport: 'nfl', s: { pp: [[T(1), 4]], bk: { draftkings: [[T(1), 4, -120, 100, 0.53]], fanduel: [[T(1), 4, -118, -102, 0.52]], betmgm: [[T(1), 4, -125, 105, 0.54]] } }, stat: 'receptions', model: null, now: NOW });
  ok(same && same.side === 'over' && Math.abs(same.lowest - 0.52) < 1e-9, 'books posting the same whole line keep their own no-vig chance (books refund a tie too)');
  const ga = rankAltLines({ sport: 'nfl', s: { ...whole, pp: [[T(1), 4.5]], gb: [[T(1), [3]]], dm: [] }, stat: 'receptions', model: null });
  const g3 = ga.find((a) => a.list === 'goblin');
  ok(g3 && g3.line === 3 && g3.push > 0 && g3.win_outright < g3.chance && /removes the pick/.test(g3.why[0]), 'a whole Goblin line states its tie too');
}

// ---- sportsbook props
const bp = rankBookProp({ s: file.series['g1|p5|points'], now: NOW });
ok(bp.book === 'hardrock' && bp.side === 'over' && bp.edge > 0.1, 'Hard Rock +120 on an Over the others make ~60% = best price');
ok(!['underdog', 'kalshi'].includes(bp.book), 'Underdog and Kalshi rows never priced as a book');
const staleS = { bk: { draftkings: [[T(5), 12.5, 150, -180, 0.6]], fanduel: [[T(1), 12.5, -150, 120, 0.6]], betmgm: [[T(1), 12.5, -155, 125, 0.61]] } };
const bps = rankBookProp({ s: staleS, now: NOW });
ok(bps.book !== 'draftkings' || bps.stale_risk === false, 'a line unchanged 4h while others moved is held back behind fresh ones');
ok(rankBookProp({ s: { bk: { draftkings: [[T(1), 12.5, -110, -110, 0.5]], fanduel: [[T(1), 12.5, -110, -110, 0.5]] } }, now: NOW }) === null, 'needs 3 books at one line');

// ---- moneylines
const g1 = { ...games[0], lines: { total: 220.5, home_margin: -4.5 } };
const ml = rankMoneyline({ sport: 'nba', game: g1, gb: file.game_books.g1, venueRow: venueRec.games.g1, venueRec, now: NOW });
ok(ml.book === 'kalshi' && ml.team === 'ny' && ml.tier === 'better_than_fair', 'Kalshi NY at 33c after fees beats the books’ fair ~37%');
ok(ml.books === 3 && !ml.outcomes.some((o) => o.book === 'polymarket_intl'), 'the line-history Kalshi row is not a book; Polymarket International never ranked');
ok(/after the fee/.test(ml.why[0]), 'reason says after the fee');
const mlOld = rankMoneyline({ sport: 'nba', game: g1, gb: file.game_books.g1, venueRow: venueRec.games.g1, venueRec: { ...venueRec, fetched_utc: T(3) }, now: NOW });
ok(!mlOld.outcomes.some((o) => o.book === 'kalshi'), 'venue quotes over 2h old are not ranked');
ok(rankMoneyline({ sport: 'nba', game: g1, gb: { draftkings: file.game_books.g1.draftkings }, now: NOW }) === null, 'one book is not enough');

// ---- spreads and totals
const tot = rankGameLine({ sport: 'nba', kind: 'total', game: g1, gb: file.game_books.g1, venueRow: venueRec.games.g1, venueRec, now: NOW });
ok(tot.list === 'total' && tot.chance > 0.49, 'total ranked');
ok(tot.book === 'kalshi' ? !tot.price_assumed : tot.price_assumed === true, 'book totals carry an assumed -110; venue totals their cost');
// 2026-12-11: a far venue rung (Under 191.5, 29 points off the consensus, at
// 2 cents) is priced off the normal curve's tail; it is not ranked.
const farRec = { fetched_utc: T(0.5), games: { g1: { home: 'bos', away: 'ny', venues: { polymarket_us: { tradable: true, bets: [{ market: 'total', side: 'under', line: 191.5, cost: 0.02 }, { market: 'spread', team: 'ny', line: -18.5, cost: 0.02 }] } } } } };
const farTot = rankGameLine({ sport: 'nba', kind: 'total', game: g1, gb: file.game_books.g1, venueRow: farRec.games.g1, venueRec: farRec, now: NOW });
ok(farTot.book !== 'polymarket_us' && farTot.price_assumed && farTot.tier !== 'better_than_fair', 'a total rung far off the consensus is not ranked');
const farSpr = rankGameLine({ sport: 'nba', kind: 'spread', game: g1, gb: file.game_books.g1, venueRow: farRec.games.g1, venueRec: farRec, now: NOW });
ok(farSpr.book !== 'polymarket_us' && farSpr.tier !== 'better_than_fair', 'a spread rung far off the consensus is not ranked');
ok(BEST_BETS.venueChance[0] === 0.25 && BEST_BETS.venueChance[1] === 0.75, 'venue rungs ranked only at 25-75% on the consensus curve');
const spr = rankGameLine({ sport: 'nba', kind: 'spread', game: g1, gb: file.game_books.g1, now: NOW });
ok(spr.tier !== 'better_than_fair' && spr.price_assumed, 'an assumed price is never "better than fair"');
ok(Math.abs(spr.consensus - 4.5) < 0.01 && Math.abs(spr.chance - 0.5) < 0.01, 'spread consensus = the books’ margin at 50%');
// 2026-12-11: the consensus names the favored team with a positive number
// (a live read said "has BOS by -2" when SA was favored by 2).
ok(/consensus has BOS by 4\.5/.test(spr.why[0]), 'spread reason names the home favorite');
const spr2 = rankGameLine({ sport: 'nba', kind: 'spread', game: games[1], gb: file.game_books.g2, now: NOW });
ok(/consensus has GS by 2\.5/.test(spr2.why[0]) && !/by -/.test(spr2.why.join(' ')), 'an away favorite reads "GS by 2.5", never "LAL by -2.5"');

// ---- 2026-12-13 audit (best-bets-2): totals "better than fair" paused,
// venue rungs near the books' main line, each book's own price, pushes on
// whole lines and NFL key numbers.
ok(tot.book === 'kalshi' && tot.edge >= BEST_BETS.fairEdge, 'Kalshi Under 220.5 at 47c clears the fair edge');
ok(tot.tier !== 'better_than_fair' && tot.paused_tier === 'better_than_fair' && tot.why.some((w) => /paused for totals/.test(w)), 'totals: "better than fair" is paused, the pick says so');
{
  // A rung 5 points off the books' 220.5 (NBA gap 4) is in the 25-75% band but left out.
  const near = { fetched_utc: T(0.5), games: { g1: { home: 'bos', away: 'ny', venues: { kalshi: { tradable: true, bets: [{ market: 'total', side: 'under', line: 225.5, cost: 0.4 }, { market: 'spread', team: 'ny', line: 9.5, cost: 0.4 }] } } } } };
  const t2 = rankGameLine({ sport: 'nba', kind: 'total', game: g1, gb: file.game_books.g1, venueRow: near.games.g1, venueRec: near, now: NOW });
  ok(t2.book !== 'kalshi' && t2.venue_rungs_left_out?.far === 1, 'a total rung 5 points off the main line is not ranked (in the chance band)');
  const s2 = rankGameLine({ sport: 'nba', kind: 'spread', game: g1, gb: file.game_books.g1, venueRow: near.games.g1, venueRec: near, now: NOW });
  ok(s2.book !== 'kalshi' && s2.venue_rungs_left_out?.far === 1, 'a spread rung 5 points off the main line is not ranked');
  ok(BEST_BETS.venueLineGap.total.nba === 4 && BEST_BETS.venueLineGap.margin.nfl === 3, 'venue line gaps');
  // Each book's own price ([.., over, under, home spread, away spread]).
  const step = (line, nv, m, prices) => [[T(1), line, nv, m, 0.5, 0.64, -190, 160, null, ...prices]];
  const gbP = { draftkings: step(220.5, 0.5, 4.5, [-110, -110, -110, -110]), fanduel: step(220.5, 0.5, 4.5, [-112, -108, -108, -112]), betmgm: step(220.5, 0.5, 4.5, [-105, -115, 110, -130]) };
  const sp = rankGameLine({ sport: 'nba', kind: 'spread', game: g1, gb: gbP, now: NOW });
  ok(sp.book === 'betmgm' && sp.price === 110 && !sp.price_assumed && Math.abs(sp.edge - 0.05) < 0.002, 'spread priced at the book\'s own +110 (5% at a 50% chance)');
  ok(sp.tier === 'better_than_fair' && !sp.paused_tier, 'spreads keep "better than fair" on a real price');
  const tp = rankGameLine({ sport: 'nba', kind: 'total', game: g1, gb: gbP, now: NOW });
  ok(tp.book === 'betmgm' && tp.side === 'over' && tp.price === -105 && !tp.price_assumed, 'total priced at the book\'s own -105');
  ok(tp.tier !== 'better_than_fair' && (tp.edge < BEST_BETS.fairEdge || tp.paused_tier === 'better_than_fair'), 'total never "better than fair" while paused');
  const mixed = { ...gbP, draftkings: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, -190, 160, null]] };
  ok(rankGameLine({ sport: 'nba', kind: 'spread', game: g1, gb: mixed, now: NOW }).book === 'betmgm', 'an old step without prices does not stop the others being priced');
  // A whole number: the push is left out of the chance and refunded in the return.
  const whole = { draftkings: step(220, 0.5, 4, []), fanduel: step(220, 0.5, 4, []), betmgm: step(220, 0.5, 4, []) };
  const tw = rankGameLine({ sport: 'nba', kind: 'total', game: g1, gb: whole, now: NOW });
  const pu = tw.push, dec = 1 + 100 / 110;
  ok(pu > 0.015 && pu < 0.03 && Math.abs(tw.chance - 0.5) < 0.005, 'total 220: a push ~2%, the chance 50% without it');
  ok(Math.abs(tw.edge - ((1 - pu) / 2 * (dec - 1) - (1 - pu) / 2)) < 0.001, 'the return refunds the push');
  ok(tw.why.some((w) => /a push/.test(w)), 'the reason names the push');
  // NFL: a 3-point spread carries the key number's weight.
  const nflG = { ...g1, sport: 'nfl' };
  const three = { draftkings: step(44.5, 0.5, 3, []), fanduel: step(44.5, 0.5, 3, []), betmgm: step(44.5, 0.5, 3, []) };
  const n3 = rankGameLine({ sport: 'nfl', kind: 'spread', game: nflG, gb: three, now: NOW });
  ok(n3.push > 0.06 && Math.abs(n3.chance - 0.5) < 0.01, 'NFL spread 3: a push near the key-number share, 50% without it');
  const nba3 = rankGameLine({ sport: 'nba', kind: 'spread', game: g1, gb: three, now: NOW });
  ok(nba3.push < 0.04, 'an NBA margin of 3 has no key-number weight');
  // Half-point lines off key numbers are the same as before: 220.5 at 50% lands on 220.5.
  ok(Math.abs(tp.consensus - 220.5) < 0.05, 'half-point consensus unchanged');
}

// ---- the day
const sum = buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, file, players, reports, venueRec });
ok(sum.version === BEST_BETS_VERSION && sum.games === 2, 'two games ahead (the final one left out)');
ok(sum.lists.player[0].player_id === 'p1' && sum.lists.player[0].label === 'Alpha One Over 20.5 Pts', 'top player line with label');
ok(!sum.lists.player.some((p) => p.player_id === 'p4') && sum.skipped.out === 1, 'the Out player is skipped');
ok(sum.lists.player.some((p) => p.player_id === 'p5' && p.injury?.state === 'questionable'), 'questionable player kept, flagged');
ok(!sum.lists.player.some((p) => p.player_id === 'p2'), 'coin-flip line not listed');
ok(sum.lists.goblin.length === 1 && sum.lists.demon.length === 1, 'Goblin and Demon lists');
ok(sum.lists.moneyline.length === 2 && sum.lists.total.length === 2 && sum.lists.spread.length === 2, 'every game ranked for moneyline, spread and total');
ok(/^2 PrizePicks lines where even the lowest/.test(sum.headline), 'headline counts the clearing lines');
const perGame = sum.lists.player.filter((p) => p.game_id === 'g1').length;
ok(perGame <= BEST_BETS.perGame, 'at most 2 per game');
const lim = buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, file, players, reports, limits: { players: 1 } });
ok(lim.lists.player.length === 1, 'limit');
const text = bestBetsText(sum);
ok(/^NBA best bets for 2026-12-10/.test(text) && /1\. Alpha One Over 20\.5 Pts \[clears break-even\]/.test(text) && /not a guarantee/.test(text), 'share text');
ok(buildBestBets({ sport: 'nba', date: DATE, now: NOW, games: [], file }).headline === 'No game left to rank on this day.', 'no games');

// ---- freeze
const at11 = Date.parse('2026-12-10T16:00:00Z'), at9 = Date.parse('2026-12-10T13:30:00Z');
const early = foldFreeze(null, { ...sum, generated_utc: new Date(at9).toISOString() }, { now: at9 });
ok(!early.rec.days[DATE].first && early.games === 2, 'before 10 AM ET: no first copy, last copies per game');
const f1 = foldFreeze(early.rec, { ...sum, generated_utc: new Date(at11).toISOString() }, { now: at11 });
ok(f1.first && f1.rec.days[DATE].first.picks.length > 0, 'first copy after 10 AM ET');
const f2 = foldFreeze(f1.rec, { ...sum, lists: { ...sum.lists, player: [] }, generated_utc: new Date(NOW).toISOString() }, { now: NOW });
ok(!f2.first && f2.rec.days[DATE].first.at === new Date(at11).toISOString(), 'first copy kept once set');
ok(f2.rec.days[DATE].games.g1.at === new Date(NOW).toISOString(), 'each game keeps its newest copy');
const old = foldFreeze({ days: { '2026-11-01': { games: {} } } }, sum, { now: NOW });
ok(!old.rec.days['2026-11-01'], 'days past 21 kept are dropped');
const cp = f1.rec.days[DATE].first.picks.find((p) => p.list === 'player');
ok(cp.player_id && cp.stat && cp.side && cp.line != null && cp.evidence && !('why' in cp), 'compact copy keeps the ids, not the prose');

// ---- grading
const finals = games.map((g) => (g.game_id === 'g1' ? { ...g, status: 'final', home_score: 108, away_score: 112 } : g.game_id === 'g2' ? { ...g, status: 'final', home_score: 120, away_score: 115 } : g));
const rows = [{ game_id: 'g1', player_id: 'p1', stats: { points: 25 } }, { game_id: 'g1', player_id: 'p5', stats: { points: 10 } }, { game_id: 'g2', player_id: 'p3', stats: { assists: 7 } }];
ok(gradePick({ list: 'player', stat: 'points', side: 'over', line: 20.5 }, { game: finals[0], row: rows[0] }) === 'win', 'over wins');
ok(gradePick({ list: 'player', stat: 'points', side: 'over', line: 20.5 }, { game: finals[0], row: null }) === 'void', 'no row = void (did not play)');
ok(gradePick({ list: 'moneyline', team: 'ny' }, { game: finals[0] }) === 'win' && gradePick({ list: 'spread', team: 'bos', line: -4.5 }, { game: finals[0] }) === 'loss', 'moneyline and spread settle on the score');
ok(gradePick({ list: 'total', side: 'under', line: 220.5 }, { game: finals[0] }) === 'win', 'total');
ok(gradePick({ list: 'player', stat: 'points', side: 'over', line: 20.5 }, { game: games[0], row: rows[0] }) === null, 'not final = not graded');
const g = gradeBestBets({ frozen: f2.rec, games: finals, rows, now: NOW });
ok(g.added > 0 && g.record.entries.every((e) => e.result), 'graded entries');
ok(g.record.entries.some((e) => e.copy === 'first') && g.record.entries.some((e) => e.copy === 'last'), 'both copies graded');
ok(g.record.entries.filter((e) => e.list === 'moneyline').every((e) => typeof e.profit === 'number'), 'priced picks carry a profit per $1');
ok(!g.record.entries.some((e) => e.list === 'spread' && 'profit' in e), 'assumed prices carry no profit');
const again = gradeBestBets({ frozen: f2.rec, prior: g.record, games: finals, rows, now: NOW });
ok(again.added === 0 && again.record.entries.length === g.record.entries.length, 'grading twice adds nothing');
const summ = g.record.summary;
ok(summ.edge === 'none' && /^No proven edge/.test(summ.verdict) && summ.first_copy.player && !summ.by_list.player, 'verdict: no proven edge from a few picks');

// 2026-12-13: the rules and the stated chance ride on each frozen and graded pick.
{
  const lp = f1.rec.days[DATE].first.picks;
  ok(lp.every((p) => p.rules === BEST_BETS_RULES) && BEST_BETS_RULES === 'best-bets-4', 'every frozen pick carries the rules it was made under');
  ok(lp.filter((p) => ['moneyline', 'spread', 'total'].includes(p.list)).every((p) => typeof p.chance === 'number'), 'every frozen game pick carries its stated chance');
  ok(lp.some((p) => p.list === 'total' && p.paused_tier === 'better_than_fair'), 'a paused total keeps its paused tier on the frozen copy');
  const ge = g.record.entries.filter((e) => ['moneyline', 'spread', 'total'].includes(e.list));
  ok(ge.length && ge.every((e) => e.rules === 'best-bets-4' && typeof e.chance === 'number' && e.book), 'graded game picks keep rules, stated chance and book');
  ok(g.record.entries.some((e) => e.paused_tier === 'better_than_fair'), 'graded paused totals are kept apart');
  const cc = g.record.summary.chance_check;
  ok(cc?.by_list?.total?.n >= 1 && typeof cc.by_list.total.stated === 'number' && typeof cc.by_list.total.won === 'number', 'summary: stated vs won per list');
  ok(Object.keys(cc.by_tier).every((k) => k.split(':').length === 3), 'summary: stated vs won per list, tier and rules');
  ok(Object.keys(g.record.summary.by_rules).some((k) => k.endsWith(':best-bets-4')) && g.record.summary.paused['total:better_than_fair'], 'summary: by rules and the paused tally');
  const oldRec = { entries: [{ id: 'o1', date: DATE, copy: 'last', list: 'total', tier: 'better_than_fair', result: 'loss' }, { id: 'o2', date: DATE, copy: 'last', list: 'total', tier: 'better_than_fair', result: 'win', chance: 0.55 }] };
  const os = recordSummary(oldRec);
  ok(os.by_rules['total:better_than_fair:best-bets-1'].picks === 2 && os.chance_check.by_list.total.n === 1, 'an old entry reads as best-bets-1; no stated chance, left out of the check');
  ok(compactPick({ list: 'total', tier: 'best_price', game_id: 'x', chance: 0.5, push: 0.02 }).push === 0.02, 'the push is kept on the frozen copy');
}
// Ahead from 30 graded, proven only from 300, each with the whole range above
// 57.7% (2026-12-29: a list with no edge passed the old 30-bet rule at some
// point in about 1 of 8 seasons).
const clearsRec = (wins, n) => recordSummary({ entries: Array.from({ length: n }, (_, i) => ({ id: 'x' + i, date: DATE, copy: 'last', list: 'player', tier: 'clears', result: i < wins ? 'win' : 'loss' })) });
const few = clearsRec(25, 29), ahead = clearsRec(34, 40), almost = clearsRec(254, 299), many = clearsRec(255, 300), flat = clearsRec(180, 300);
ok(few.edge === 'none' && /^No proven edge:/.test(few.verdict), '25 of 29: too few to say anything');
ok(ahead.edge === 'ahead' && /^Ahead so far, not proven: .* won 85% of 40, .*Luck alone can do this over a short run; a verdict needs 300\+\.$/.test(ahead.verdict), '34 of 40 reads ahead so far, not proven');
ok(almost.edge === 'ahead' && many.edge === 'proven' && /^Proven: /.test(many.verdict), 'the 300th graded pick makes it a verdict, not the 299th');
ok(flat.edge === 'none' && /a verdict needs 300\+/.test(flat.verdict), '180 of 300 (60%): the range still reaches 57.7%, no verdict');
{
  const text = (record) => bestBetsText({ sport: 'nba', date: DATE, lists: {}, record });
  ok(/No list has a proven edge yet/.test(text(ahead)) && !/No list has a proven edge yet/.test(text(many)), 'the shared text says no proven edge until there is one');
}

// ---- end to end: the scan's freeze and the data job's grading on a store
{
  const objects = new Map();
  const mem = { backend: 'r2', rawGet: async (k) => objects.get(k) ?? null, rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); }, writes: 0,
    withLease: async (name, fn) => { mem.leases = (mem.leases || []).concat(name); await fn(() => {}); return {}; } };
  const put = (kind, opts, v) => objects.set(sportsKey(kind, opts), Buffer.from(JSON.stringify(v)));
  put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', seasons: [2026], last_success_utc: T(2) });
  put('games', { sport: 'nba', season: 2026 }, { schema_version: 1, games });
  put('players', { sport: 'nba' }, { schema_version: 1, players });
  objects.set(sportsKey('line-history', { sport: 'nba', date: DATE }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: DATE, ...file })));
  const load = recordLoader(mem);
  const view = await bestBetsView({ load, store: mem, sport: 'nba', now: NOW, injuries: { state: 'ok', reports } });
  ok(view.state === 'ok' && view.games === 2 && view.lists.player.length > 0 && !view.lists.player.some((p) => p.player_id === 'p4'), 'view from the store: ranked, the Out player skipped');
  const fr = await freezeBestBets({ store: mem, load, sport: 'nba', now: NOW, injuries: { state: 'ok', reports } });
  ok(fr.state === 'ok' && fr.first && fr.games === 2 && mem.leases.includes('sports-best-bets-nba') && objects.has(sportsKey('best-bets', { sport: 'nba' })), 'the scan freezes a copy under its lease');
  const none = await freezeBestBets({ store: mem, load, sport: 'nba', now: Date.parse('2026-12-11T05:00:00Z') });
  ok(none.state === 'ok' && none.picks === 0 && mem.leases.length === 1, 'nothing ranked: no write');
  ok((await freezeBestBets({ store: { ...mem, backend: 'dry-run' }, load, sport: 'nba', now: NOW })).state === 'skipped' && (await freezeBestBets({ store: mem, load, sport: 'nba', now: NOW, env: { SPORTS_BEST_BETS: '0' } })).state === 'off', 'not R2 = skipped; switch off = off');
  const finals2 = games.map((g) => (g.game_id === 'g1' ? { ...g, status: 'final', home_score: 108, away_score: 112 } : g.game_id === 'g2' ? { ...g, status: 'final', home_score: 120, away_score: 115 } : g));
  const up = await updateBestBetsRecord({ store: mem, sport: 'nba', games: finals2, rows: [{ game_id: 'g1', player_id: 'p1', stats: { points: 25 } }], now: NOW + 86400000 });
  ok(up.state === 'ok' && up.added > 0 && up.record.summary && up.record.sport === 'nba', 'the data job grades the frozen copies');
}

// ---- an empty day points at the next one (Dec 16 check, 2026-12-23)
{
  const later = [
    { game_id: 'n1', status: 'final', start_utc: '2026-12-12T00:30:00Z' },
    { game_id: 'n2', status: 'postponed', start_utc: '2026-12-13T00:30:00Z' },
    { game_id: 'n3', status: 'scheduled', start_utc: '2026-12-15T00:30:00Z' },
    { game_id: 'n4', status: 'scheduled', start_utc: '2026-12-14T03:00:00Z' },
    { game_id: 'n5', status: 'scheduled', start_utc: '2026-12-30T00:30:00Z' },
  ];
  // n4 starts 10 PM ET on Dec 13: the ET date wins, not the UTC one.
  ok(nextGameDay(later, '2026-12-11', NOW) === '2026-12-13', 'the next ET day with a game to come, finals and postponed games skipped');
  ok(nextGameDay(later.filter((g) => g.game_id === 'n5'), '2026-12-11', NOW) === null, 'nothing within 10 days: no link');
  ok(nextGameDay([{ status: 'scheduled', start_utc: 'soon' }], '2026-12-11', NOW) === null, 'a bad start time is skipped');
}

// ---- switch and wiring
ok(bestBetsOn({}) && !bestBetsOn({ SPORTS_BEST_BETS: '0' }), 'switch');
ok(sportsKey('best-bets', { sport: 'nba' }).endsWith('nba/best-bets.json') && sportsKey('best-bets-record', { sport: 'nfl' }).endsWith('nfl/best-bets-record.json'), 'store kinds');
assert.throws(() => sportsKey('best-bets', { sport: 'nhl' }));
const http = read('../lib/sports/http.mjs');
ok(/'best-bets'/.test(http.match(/const GET_OPS = [^\n]+/)[0]) && /op === 'best-bets'/.test(http), 'route op');
const mcp = read('../lib/mcp/sports-books-tools.mjs');
ok(/name: "sports_best_bets"/.test(mcp) && /sports_best_bets/.test(read('../docs/mcp.md')), 'MCP tool and its docs row');
ok(/best-bets\|best-bets-record/.test(read('../lib/mcp/read-only-store.mjs')), 'the MCP reader may read both records');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_BEST_BETS", scope: "site"/.test(settings) && /SPORTS_BEST_BETS: "0"/.test(settings) && /"SPORTS_BEST_BETS"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch');
const scan = read('./refresh-sports-props.mjs');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_BEST_BETS'/.test(scan) && /freezeBestBets\(/.test(scan), 'the props scan freezes the summary');
const ingest = read('../lib/sports/ingest.mjs');
ok(/updateBestBetsRecord\(/.test(ingest) && /SITE_KEYS = \[[^\]]*'SPORTS_BEST_BETS'/.test(read('./sports-ingest.mjs')), 'the data job grades it');
ok(/best-bets/.test(read('../scripts/render/sports-client.mjs')), 'the page reads the route');

console.log(`sports-best-bets smoke: ${passed} checks passed`);
await import('./sports-ai-notes-smoke.mjs');
await import('./sports-outlier-book-smoke.mjs');
await import('./sports-weather-smoke.mjs');
await import('./sports-grade-board-smoke.mjs');
await import('./sports-best-bets-clv-smoke.mjs');
await import('./sports-all-picks-smoke.mjs');
await import('./sports-fees-late-stats-smoke.mjs');
