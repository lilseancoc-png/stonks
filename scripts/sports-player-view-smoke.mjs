// The optional card view of a Sports player page
// (sports/player-view.mjs): it is off until chosen, its
// counts and ranks match the ones the rest of Sports uses, it never calls a
// stand-in line posted, it leaves out a book that took its line down, and each
// chart keeps its hover readout. No network, no store.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { sportsFactory } from './render/sports-client.mjs';
import { renderSports } from '../sports/render.mjs';
import { nbaWorkspace } from '../sports/nba.mjs';
import { sportsCardViewFactory } from '../sports/player-view.mjs';
import { SPORTS_STATS } from '../lib/sports/schema.mjs';
import { positionGroup } from '../lib/sports/models.mjs';

let n = 0;
const ok = (v, m) => { assert.ok(v, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

const saved = {};
const host = { localStorage: { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = String(v); } }, setTimeout, clearTimeout, location: { href: 'http://x/', search: '', pathname: '/', hash: '' }, matchMedia: () => ({ matches: false }) };
const doc = { addEventListener() {}, getElementById: () => null, documentElement: { contains: () => false }, body: {}, activeElement: null };
const statCatalog = Object.fromEntries(Object.entries(SPORTS_STATS).map(([lg, list]) => [lg, list.map(({ id, label, short, group }) => ({ id, label, short, group }))]));
const make = (extra) => sportsFactory(host, doc, { owner: () => true, go() {}, hover: (p) => " data-ch='" + JSON.stringify(p.map((x) => [x.x, x.y, x.label])).replace(/'/g, '&#39;') + "'", statCatalog, soccerLeagues: [], ...extra });
const S = make({ cardView: sportsCardViewFactory }), V = S.pageTest.cards, T = V.test;

// Off until chosen, kept on this device, and a missing option changes nothing.
eq(make({}).pageTest.cards, null, 'Sports works without the card view');
const LEAGUES = ['nba', 'nfl', 'mlb', 'soccer'];
eq(LEAGUES.filter((lg) => make({ cardView: sportsCardViewFactory, nbaWorkspace }).pageTest.cardsFor(lg)), LEAGUES, 'every sport offers the view');
eq(LEAGUES.map((lg) => V.on(lg)), [false, false, false, false], 'today’s pages are the default');
ok(/data-sp-pview="classic" aria-pressed="true"/.test(V.toggleHtml('nfl')) && /Card view/.test(V.toggleHtml('nfl')), 'both layouts are offered');
T.setMode('card', 'nfl');
eq([LEAGUES.map((lg) => V.on(lg)), { ...saved }], [[false, true, true, true], { 'stonks-sports-player-view': 'card' }], 'the choice is saved on the device, and NBA keeps its own page');
T.setMode('card', 'nba'); T.setMode('classic', 'mlb');
eq([LEAGUES.map((lg) => V.on(lg)), { ...saved }], [[true, false, false, false], { 'stonks-sports-player-view': 'classic', 'stonks-sports-player-view-nba': 'card' }], 'NBA’s choice is a separate one');
T.setMode('classic', 'nba'); T.setMode('card', 'nfl');

// A tight end: 12 games, a next game, a slip line, five books (one gone).
const rec = [3, 7, 4, 6, 4, 2, 6, 7, 5, 5, 5, 3], opps = ['sf', 'la', 'chi', 'hou', 'ari', 'no', 'jax', 'tb', 'nyg', 'dal', 'was', 'kc'];
const games = rec.map((v, i) => ({ game_id: 'g' + i, season: i < 9 ? 2026 : 2025, season_type: 'REG', date: '2026-' + String(12 - i).padStart(2, '0') + '-06', week: 14 - i, team: 'sea', opponent: opps[i], home: i % 2 === 0, played: true, minutes: null, position: 'TE',
  stats: { receptions: v, targets: v + (i % 3), receiving_yards: v * 11, touchdowns: i % 2, receiving_tds: i % 2, passing_yards: 0, rushing_yards: 0 }, advanced: { target_share: 0.2 } }));
games.splice(2, 0, { ...games[2], game_id: 'dnp', played: false, stats: {} });
const P = { player: { player_id: '1', name: 'Test O’Tight Jr.', team: 'sea', position: 'TE' }, stats: ['receptions', 'receiving_yards', 'touchdowns', 'passing_yards', 'rushing_yards'], context_stats: ['targets', 'receiving_tds'], games,
  next_game: { game_id: 'next', home_team: 'sf', away_team: 'sea', start_utc: '2026-12-13T21:25:00Z', local_date: '2026-12-13' },
  upcoming: [{ game_id: 'next', home: false, opponent: 'sf', win_chance: 0.44, lines: { total: 48, team_margin: -2.5 }, opponent_team: { season: 2026, group: 'TE' } }],
  forecast: { home: false, forecasts: { receptions: { status: 'ok', mean: 4.62, quality: 'validated', lines: [{ threshold: 4.5, over: 0.48 }] } } } };
const L = S.pageTest.league('nfl');
L.playerId = '1'; L.player = P;
const book = (id, line, over, under, extra) => ({ book: id, name: id, line, over_price: over, under_price: under, observed_utc: '2026-12-13T17:00:00Z', ...extra });
const C = T.own('nfl');
C.books = { id: '1', grid: { state: 'ok', updated_utc: '2026-12-13T17:04:00Z', players: [
  { game_id: 'later', player_id: '1', stat: 'receptions', books: [book('draftkings', 9.5, -110, -110)] },
  { game_id: 'next', player_id: '1', stat: 'receptions', prizepicks: { line: 4.5 }, consensus: { books: 3, line: 4.5, over_at_line: 0.47 },
    books: [book('draftkings', 4.5, -118, -112), book('fanduel', 4.5, 105, -135), book('betmgm', 5.5, 140, -180), book('betrivers', 3.5, -200, 150, { left_out: 'not_seen' })] }] } };

eq(T.statsOf(P, 'nfl').includes('passing_yards'), false, 'a stat he never records gets no tab');
eq(T.postedOf('nfl', P, 'receptions').map((x) => [x.line, x.names.length]), [[4.5, 3], [5.5, 1]], 'posted lines come from the next game only, without a book that took its line down');
eq(T.lineOf('nfl', P, 'receptions'), { line: 4.5, from: 'posted' }, 'PrizePicks’ line leads');
eq(T.lineOf('nfl', P, 'receiving_yards').from, 'average', 'no posted line: a stand-in, marked');
ok(/no line/.test(T.tabsHtml(P, 'nfl')), 'a stat with no posted line shows no hit rate');

// The same count as every Sports page: a game on the line is left out and named.
const played = games.filter((g) => g.played), vals = played.slice(0, 10).map((g) => g.stats.receptions);
for (const line of [4.5, 4, 5]) {
  const mine = ['over', 'under'].map((side) => T.hitsOf(played.slice(0, 10), 'receptions', side, line));
  eq(mine.map((h) => h.hits), [vals.filter((v) => v > line).length, vals.filter((v) => v < line).length], 'hits at ' + line);
  eq(mine.map((h) => [h.n, h.ties]), [0, 1].map(() => [vals.filter((v) => v !== line).length, vals.filter((v) => v === line).length]), 'of the games that did not land on ' + line);
}
const win = Object.fromEntries(T.windowsOf(P, 'nfl', 'receptions').map((w) => [w.id, w.games.length]));
eq(win, { season: 9, last: 3, opp: 1, l5: 5, l10: 10, l20: 12 }, 'spans leave out the game he missed');
ok(/disabled/.test(T.winsHtml({ ...P, games: played.filter((g) => g.season === 2026) }, 'nfl')), 'a span with no games cannot be chosen');

// On NBA the hit rates are the NBA page's own: a game that lands on the line is
// left out there, so switching layout never changes a rate.
{
  const nba = nbaWorkspace({ league: () => ({}), escape: String, label: String, time: String, season: String });
  const pts = [20, 24, 20, 31, 8, 20, 27, 19, 22, 20, 15, 33, 20, 11, 26, 20, 18, 29, 21, 20, 25, 9];
  const N = { player: { player_id: '9', name: 'N B', team: 'okc', position: 'G' }, stats: ['points'], context_stats: [], next_game: { game_id: 'n', home_team: 'okc', away_team: 'bos' }, upcoming: [{ game_id: 'n', opponent: 'bos', home: true }],
    games: pts.map((v, i) => ({ game_id: 'n' + i, season: i < 14 ? 2026 : 2025, season_type: i === 3 ? 'CUP' : 'REG', date: '2026-11-01', team: 'okc', opponent: i % 3 ? 'ny' : 'bos', home: i % 2 === 0, played: i !== 5, stats: i === 5 ? {} : { points: v } })) };
  const L = S.pageTest.league('nba'); L.playerId = '9'; L.player = N;
  for (const side of ['over', 'under']) for (const line of [20, 20.5]) {
    const theirs = nba.data(N, { stat: 'points', side, venue: 'all', range: '10', custom: line }, {}).windows.map((w) => [w.key, w.rows.length, w.hits, w.graded]);
    const mine = Object.fromEntries(T.windowsOf(N, 'nba', 'points').map((w) => [w.id, T.hitsOf(w.games, 'points', side, line, 'nba')]));
    eq([['5', 'l5'], ['10', 'l10'], ['20', 'l20'], ['h2h', 'opp'], ['season', 'season']].map(([key, id]) => [key, mine[id].games, mine[id].hits, mine[id].n]), theirs, 'NBA ' + side + ' ' + line + ': the same games and rates as the NBA page');
  }
  L.playerId = null; L.player = null;
}
// Ranks: 1st = fewest allowed, ties share a place, thirds as on the page.
const codes = 'ari atl bal buf car chi cin cle dal den det gb hou ind jax kc la lac lv mia min ne no nyg nyj phi pit sea sf tb ten was'.split(' ');
const teams = codes.map((team, i) => ({ team, games: 13, points_against: 17 + i * 0.3, against: { receptions: 20 + (i % 8), receiving_yards: 200 + i }, against_by: { TE: { receptions: 4 + Math.floor(i / 2) * 0.2, receiving_yards: 40 + i, receiving_tds: 0.3 + (i % 4) * 0.1, targets: 6 + i * 0.1, passing_yards: 0 } } }));
const D = { sport: 'nfl', season: 2026, seasons: [2026, 2025], stats: ['passing_yards', 'receptions', 'receiving_yards', 'touchdowns', 'rush_rec_yards', 'pass_rush_yards', 'receiving_tds', 'targets', 'carries'], groups: ['QB', 'RB', 'WR', 'TE'], teams };
const te = (st) => ['TE', st];
eq([T.placeOf(D, 'ari', te('receptions')).rank, T.placeOf(D, 'atl', te('receptions')).rank, T.placeOf(D, 'bal', te('receptions')).rank], [1, 1, 3], 'ties share a place');
eq([1, 10, 11, 21, 22, 32].map((rank) => T.zoneOf({ rank, of: 32 })), ['tough', 'tough', 'mid', 'mid', 'soft', 'soft'], 'thirds of the league');
eq(T.placeOf(D, 'xyz', te('receptions')), null, 'an unknown team has no place');
// The server's places come from exact averages: two teams level at one decimal
// are apart there, and the page shows its place.
{
  const at = D.stats.indexOf('receptions'), sent = { ...D, teams: teams.map((t) => (t.team === 'atl' ? { ...t, allowed_places: { points: 2, TE: D.stats.map((_, i) => (i === at ? 2 : null)) } } : t)) };
  eq([T.placeOf(sent, 'ari', te('receptions')).rank, T.placeOf(sent, 'atl', te('receptions')).rank, T.placeOf(sent, 'atl', te('targets')).rank, T.placeOf(sent, 'atl', 'points').rank], [1, 2, 2, 2], 'the server’s place leads; without one the page counts');
}
C.teams[2026] = { data: D }; C.teams[2025] = { data: { ...D, season: 2025 } };
const O = T.opponentHtml(P, 'nfl');
ok(/SF defense allows/.test(O) && /Softest spot/.test(O) && /Toughest spot/.test(O) && /1st = allows the fewest/.test(O), 'the opponent panel names the next opponent and its rank rule');
ok(!/Passing yards/.test(O.split('sp-cv-table')[1]), 'no passing yards for a tight end');
ok((O.match(/data-ch-tip=/g) || []).length >= 4, 'each bar has a readout');
for (const [sport, list] of [['nba', ['PG', 'SF', 'C', 'F', 'C-F', 'G-F']], ['nfl', ['QB', 'FB', 'RB', 'WR', 'TE']], ['soccer', ['G', 'D', 'M', 'F']]]) for (const position of list) {
  eq(T.groupOf({ player: { position }, games: [], upcoming: [] }, sport), positionGroup(sport, position), sport + ' ' + position + ' counts in the group the server uses');
}

// Chart: one bar and one readout a game, volume boxed only on the same axis.
const chart = T.chartHtml(P, 'nfl');
eq([(chart.match(/class="sp-bar is-over"/g) || []).length, (chart.match(/class="sp-bar is-under"/g) || []).length, (chart.match(/class="sp-cv-box"/g) || []).length], [vals.filter((v) => v > 4.5).length, vals.filter((v) => v < 4.5).length, 10], 'green over the line, red under it, targets boxed');
eq(JSON.parse(chart.match(/data-ch='([^']*)'/)[1].replace(/&#39;/g, "'")).length, 10, 'a hover readout for each game');
C.side = 'under';
ok(new RegExp('is-over"').test(T.chartHtml(P, 'nfl')) && (T.chartHtml(P, 'nfl').match(/class="sp-bar is-over"/g) || []).length === vals.filter((v) => v < 4.5).length, 'on Under, a game under the line is the hit');
C.side = 'over';
eq(T.volumeOf(P, 'nfl', 'receiving_yards'), { stat: 'targets', onAxis: false }, 'yards never share an axis with targets');
ok(!/sp-cv-box/.test((C.stat = 'receiving_yards', T.chartHtml(P, 'nfl'))), 'no box behind yards');
C.stat = null;

// Books: PrizePicks has no price, a gone book is named and not offered, no "best".
const odds = T.oddsHtml(P, 'nfl');
ok(/pick’em/.test(odds) && /−118/.test(odds) && /\+105/.test(odds) && /Taken down since: betrivers/i.test(odds) && !/−200/.test(odds) && !/best/i.test(odds), 'books as posted');
ok(/Over 4\.5 is <b>47%/.test(odds), 'the books’ fair chance at their line');
C.books.grid.state = 'off'; C.books.grid.message = 'Books are off.';
ok(/Books are off\./.test(T.oddsHtml(P, 'nfl')), 'a switched-off source says so');
C.books.grid.state = 'ok';
ok(/data-sp-retry="cv-books"/.test((C.books.err = new Error('x'), T.oddsHtml(P, 'nfl'))), 'a failed read offers Try again');
C.books.err = null;
ok(/data-sp-retry="cv-teams"/.test((C.teams[2026] = { err: new Error('x') }, T.opponentHtml(P, 'nfl'))), 'a failed team read offers Try again');

// Tiles, forecast and the page itself.
const tiles = T.tilesHtml(P, 'nfl');
ok(/4\.9/.test(tiles) && /20% of the team’s targets/.test(tiles) && /4\.6/.test(tiles) && /Over 4\.5: 48%/.test(tiles) && !/rating/i.test(tiles), 'average, targets and our forecast; no rating we cannot stand behind');
// 2026-12-29: a player who is out has no forecast on the tile, by the listing
// or by injured reserve (no ESPN status at all); a stat whose chance is hidden
// says why; a teammate's work and a quarterback's starts are named.
{
  const F = P.forecast, f = F.forecasts.receptions, was = { ...f }, side = () => { C.panel = 'forecast'; const h = T.sideHtml(P, 'nfl'); C.panel = 'opponent'; return h; };
  for (const availability of [{ state: 'ok', status: 'Out', out: true }, { state: 'ok', status: null, out: true, roster_status: { code: 'RES', label: 'reserve list' } }]) {
    P.availability = availability;
    const out = T.tilesHtml(P, 'nfl');
    ok(/<b>Out<\/b><small>4\.6 if he plays/.test(out) && !/Over 4\.5: 48%/.test(out), 'out: no forecast and no chance on the tile');
  }
  P.availability = { state: 'ok', status: 'not listed', out: true, official: { state: 'ok', game_status: 'Doubtful' } };
  ok(/<b>Doubtful<\/b><small>4\.6 if he plays/.test(T.tilesHtml(P, 'nfl')), 'doubtful is called doubtful');
  P.availability = { state: 'ok', status: 'Questionable', out: false, unsure: true };
  ok(/Over 4\.5: 48%/.test(T.tilesHtml(P, 'nfl')), 'questionable keeps the forecast');
  delete P.availability;
  Object.assign(F, { opponent: 'sf' });
  Object.assign(f, { low: 2, high: 7, games: 12, expected_opportunity: 6.1, unit: 'targets', opponent_factor: 1, regular_role: true, as_of_date: '2026-12-08' });
  ok(!/not shown/.test(side()) && /his own injury does not lower it/.test(side()), 'a chance on show has no such note; the NFL note says what is left out');
  Object.assign(f, { lines: null, chance_hidden: { n: 44, note: 'Our chance for this stat is not shown.' }, redistributed: { added: 2.4, carries: 1.2, targets: 2.4, from: ['Gone Guy'] }, starts_only: { games: 3, attempts: 10 } });
  const h = side();
  ok(/data-sp-chance-hidden[^>]*>not shown: over 44 graded picks it did worse than a coin flip/.test(h), 'the hidden chance says why');
  ok(/chance not shown/.test(T.tilesHtml(P, 'nfl')) && /4\.6/.test(T.tilesHtml(P, 'nfl')), 'the tile keeps the forecast and says the chance is not shown');
  ok(/Gone Guy ruled out: about 1\.2 carries and 2\.4 targets of that work added to his usual role\. Used for Receptions/i.test(h), 'the work handed on is named');
  ok(/only from games where he threw 10 or more passes \(3 of them\)/.test(h), 'and the quarterback’s starts');
  F.forecasts.receptions = was;
  const notes = (lg) => S.pageTest.forecastBlock({ ...P, stats: ['hits'], forecast: { home: true, opponent: 'bos', forecasts: { hits: { ...was, low: 0, high: 2, games: 60, expected_opportunity: 4, unit: 'plate appearances', opponent_factor: 1, regular_role: true, as_of_date: '2026-09-08' } } } }, lg);
  ok(/the opposing starter, the ballpark, his spot in the batting order/.test(notes('mlb')) && !/are not in the data; the game’s moneyline/.test(notes('mlb')), 'MLB: the note names what the model reads');
  ok(/a regular starter can read about a fifth too low/.test(notes('soccer')), 'soccer: before the line-ups, starters read low');
}
const page = V.html('nfl', '<div class="sp-pp-top"></div>', '');
ok(['cv-strip', 'cv-tiles', 'cv-stats', 'cv-lines', 'cv-chart', 'cv-wins', 'cv-odds', 'cv-side'].every((x) => page.includes('data-sp-part="' + x + '"')), 'every part is on the page');
ok(!/\bundefined\b|\bNaN\b|\[object/.test(page), 'nothing unfilled is printed');
ok(!/<script|onerror/i.test(V.html('nfl', '', '').replace(P.player.name, '')), 'plain markup');
P.player.name = '<img src=x onerror=1>';
ok(!/<img/.test(V.html('nfl', '', '')), 'names are escaped');

// A pitcher sees pitching stats allowed, a hitter hitting stats.
const mlb = { stats: ['hits', 'home_runs', 'pitcher_strikeouts', 'pitching_outs'], teams: codes.slice(0, 8).map((team, i) => ({ team, games: 10, against: { hits: 7 + i, home_runs: 1 + i / 10, pitcher_strikeouts: 5 + i, pitching_outs: 15 + i } })) };
const mp = (st) => ({ player: { position: st === 'hits' ? 'OF' : 'P' }, games: [{ played: true, season: 2026, stats: { [st]: 5 } }], stats: [st] });
const flat = (P0) => T.sectionsOf(P0, 'mlb', mlb, 'all').flatMap(([, l]) => l);
eq([flat(mp('hits')), flat(mp('pitcher_strikeouts'))], [['hits', 'home_runs'], ['pitcher_strikeouts', 'pitching_outs']], 'hitters and pitchers apart');

// NBA: the charted stat's section is open, the rest folds, and a stat a team
// hardly ever allows is never the softest or toughest spot.
{
  const big = ['points', 'rebounds', 'assists', 'threes', 'pra', 'pts_reb', 'pts_ast', 'reb_ast', 'steals', 'blocks', 'turnovers', 'double_double', 'triple_double'];
  const nbaTeams = codes.slice(0, 30).map((team, i) => ({ team, games: 20, points_against: 105 + i, against: Object.fromEntries(big.map((s, j) => [s, s === 'triple_double' ? (29 - i) / 100 : 5 + ((i * (j + 2)) % 30)])), against_by: {} }));
  const LN = S.pageTest.league('nba');
  const NP = { player: { player_id: '9', name: 'Test Guard', team: 'atl', position: 'G' }, stats: ['points', 'steals'], context_stats: [], upcoming: [{ game_id: 'n', home: true, opponent: 'ari', opponent_team: { season: 2027 } }], next_game: null,
    games: [0, 1, 0, 2, 1, 0].map((v, i) => ({ game_id: 'n' + i, season: 2027, date: '2026-12-0' + (6 - i), team: 'atl', opponent: 'ari', home: true, played: true, minutes: 30, stats: { points: 10 + i, steals: v } })) };
  LN.playerId = '9'; LN.player = NP;
  const N = T.own('nba');
  N.stat = 'points'; N.group = 'all'; N.opp = 'ari';
  N.teams[2027] = { data: { sport: 'nba', season: 2027, seasons: [2027], stats: big, groups: [], teams: nbaTeams } };
  const html = T.opponentHtml(NP, 'nba'), [open, folded] = html.split('<details');
  ok(/class="is-on"/.test(open) && folded && !/class="is-on"/.test(folded) && !/<details[^>]* open/.test(html), 'the charted stat is in the open table, the rest is folded');
  ok(!/sp-cv-spot[^"]*"><span>[^<]*<\/span><b>Triple/i.test(html), 'a rare stat is not a matchup spot');
  N.more = true;
  ok(/<details[^>]* open/.test(T.opponentHtml(NP, 'nba')), 'an opened table stays open when the page redraws');
  // Small counts: the axis numbers keep their decimals and their room.
  N.stat = 'steals';
  const svg = T.chartHtml(NP, 'nba'), ticks = [...svg.matchAll(/<text[^>]*x="([\d.]+)"[^>]*text-anchor="end"[^>]*>([\d.]+)</g)].map((m) => [Number(m[1]), m[2]]);
  ok(ticks.length > 1 && ticks.every(([x, t]) => x >= t.length * 6.2), 'every axis number fits beside the chart: ' + JSON.stringify(ticks));
}

// "vs team" is kept from player to player; one with no next game falls back to
// his last 10, and one with no stored game says so instead of loading for good.
{
  const L2 = S.pageTest.league('soccer'), C2 = (L2.playerId = 's', T.own('soccer'));
  const SP = { player: { player_id: 's', name: 'Test Forward', team: 'ars', position: 'F' }, stats: ['shots', 'goals'], context_stats: [], upcoming: [], next_game: null,
    games: [2, 1, 3].map((v, i) => ({ game_id: 's' + i, season: 2026, date: '2026-10-0' + (6 - i), team: 'ars', opponent: 'che', home: true, played: true, minutes: 90, stats: { shots: v, goals: 0 } })) };
  L2.player = SP; C2.win = 'opp';
  const all = T.tilesHtml(SP, 'soccer') + T.chartHtml(SP, 'soccer') + T.winsHtml(SP, 'soccer') + T.oddsHtml(SP, 'soccer');
  ok(/Last 10 · 3 games/.test(all) && !/undefined|NaN/.test(all) && /data-sp-cv-win="l10" aria-pressed="true"/.test(all), 'a span this player lacks falls back to his last 10');
  const none = L2.player = { ...SP, games: [], stats: ['shots'] }, page0 = V.html('soccer', '', '');
  ok(/No games are stored/.test(T.opponentHtml(none, 'soccer')) && !/undefined|NaN|class="sp-loading"/.test(page0), 'a player with no games is not left loading');
}

// NBA faces come from the NBA page's own picture helper; the other sports, and
// a site without that page, show initials.
{
  const W = make({ cardView: sportsCardViewFactory, nbaWorkspace }), cards = W.pageTest.cards, face = (site, lg) => {
    const X = site.pageTest.league(lg);
    X.playerId = '77'; X.player = { player: { player_id: '77', name: 'Test Guard', team: 'atl', position: 'G' }, stats: ['points'], context_stats: [], upcoming: [], next_game: null, games: [] };
    X.lines.data = { state: 'ok', games: [], rows: [{ p: '77', n: 'Test Guard', t: 'atl', g: 'g', st: 'points' }] };
    const out = site.pageTest.cards.html(lg, '', '');
    return [(out.match(/class="nb-photo/g) || []).length, (out.match(/class="sp-cv-av"/g) || []).length];
  };
  eq([face(W, 'nba'), face(W, 'mlb'), face(S, 'nba')], [[2, 0], [0, 2], [0, 2]], 'pictures on NBA, initials elsewhere');
  ok(!/<nav/.test(cards.html('nba', '', '')), 'the players’ row is not a site menu, so no menu rule hides it on a phone');
}

// A failed read waits for Try again instead of asking on every redraw.
ok(/B\.pending \|\| B\.err/.test(sportsCardViewFactory.toString()), 'a failed books read is not repeated by itself');

// Pasted into app.js: no outside name, no new request kind, CSS braces close.
const src = sportsCardViewFactory.toString();
ok(typeof vm.runInNewContext('(' + src + ')', {}) === 'function', 'the factory stands alone');
eq([...new Set([...src.matchAll(/H\.api\('([a-z-]+)'/g)].map((m) => m[1]))].sort(), ['book-grid', 'teams'], 'only the two stored reads it names');
ok(!/refresh/.test(src.match(/H\.loadLines\([^)]*\)/g).join('')) && !/loadLines\(page, lg, (true|1)/.test(src), 'it never asks for a live line read');
const css = readFileSync(new URL('../sports/player-view.css', import.meta.url), 'utf8');
eq(css.split('{').length, css.split('}').length, 'CSS braces close');
ok(!/#[0-9a-f]{3,8}\b/i.test(css), 'site colors only');
// Every rule names the card view, its entry button or the view switch, so today's pages keep their own look.
eq([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].trim().startsWith('@') ? [] : m[1].split(/,(?![^(]*\))/)).map((s) => s.trim()).filter((s) => !/\.sp-cv|data-sp-pview|data-sp-cv/.test(s)), [], 'no rule reaches a page without the view');
const { app, styles } = renderSports();
ok(app.includes("'stonks-sports-player-view'") && styles.includes(css), 'the Sports site gets the view and its styles');

console.log('Sports card view smoke: ' + n + ' checks passed.');
