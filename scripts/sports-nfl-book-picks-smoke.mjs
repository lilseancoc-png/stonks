// NFL picks from the sportsbooks' prices and the "No edge" label (2026-11-30).
// Offline: made-up players, lines and book quotes. Run by sports-props-smoke.
import assert from 'node:assert/strict';
import { recommendationsView, nflBookPicksOn, PROP_RANK_VERSION } from '../lib/sports/props.mjs';
import { normalizeQuotes, selectNFLProps, NFL_MARKET_VERSION } from '../lib/sports/nba-market.mjs';
import { capturePropPicks, propRecordView, propEdge, bookChance, bookBand, RECORD_BREAKEVEN } from '../lib/sports/prop-record.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';

const now = Date.parse('2026-11-05T18:00Z'), at = new Date(now).toISOString();
const game = { game_id: 'g', season: 2026, status: 'scheduled', local_date: '2026-11-05', start_utc: '2026-11-05T23:00Z', home_team: 'la', away_team: 'sea' };
const HOME = 'Los Angeles Rams', AWAY = 'Seattle Seahawks';
const players = ['One', 'Two'].map((name, i) => ({ player_id: 'p' + i, name: 'Test ' + name, position: 'WR', team: i === 0 ? 'la' : 'sea', status: 'ACT', provider_ids: { espn: String(i + 1) } }));
// Both clear 25.5 receiving yards every game, so the history and the rank
// favour the over for both; Test Two's under is a weak line by rank.
const rows = players.flatMap((p) => Array.from({ length: 20 }, (_, i) => ({ sport: 'nfl', season: 2026, player_id: p.player_id, game_id: 'old-' + i,
  date: new Date(now - (20 - i) * 7 * 86400000 / 7).toISOString().slice(0, 10), team: p.team, opponent: p.team === 'la' ? 'sea' : 'la', home: p.team === 'la', played: true, position: 'WR',
  stats: { receiving_yards: 40, targets: 6, receptions: 4, rushing_yards: 30, carries: 6 } })));
const line = (p, stat, side, threshold) => ({ event_id: 'e1', player_name: p.name, stat, side, threshold, home_team: HOME, away_team: AWAY, start_utc: game.start_utc, observed_utc: at });
const lines = players.flatMap((p) => ['over', 'under'].flatMap((side) => [line(p, 'receiving_yards', side, 25.5), line(p, 'rushing_yards', side, 20.5)]));
const injuries = { state: 'ok', observed_utc: at, reports: [] };
// Three books price both receiving lines; only two price Test Two's rushing
// line (a very likely over that must not be picked: too few books).
const outcomes = (p, point, over, under) => [{ name: 'Over', description: p.name, point, price: over }, { name: 'Under', description: p.name, point, price: under }];
const market = (key, outs) => ({ key, period: null, line_type: 'main', last_update: at, outcomes: outs });
const events = ['draftkings', 'fanduel', 'betmgm'].map((book, i) => ({ id: 'e1', sport_key: 'football_nfl', home_team: HOME, away_team: AWAY, commence_time: game.start_utc,
  bookmakers: [{ key: book, last_update: at, markets: [
    market('player_reception_yds', [...outcomes(players[0], 25.5, -170, 145), ...outcomes(players[1], 25.5, 120, -140)]),
    ...(i < 2 ? [market('player_rush_yds', outcomes(players[1], 20.5, -400, 300))] : []),
  ] }] }));
const quotes = normalizeQuotes(events, now, 'nfl');
assert.ok(quotes.length >= 6, 'the fixture quotes normalize as NFL book prices');
const load = async (kind, options = {}) => options.season != null && options.season !== 2026 ? null
  : ({ status: { seasons: [2026] }, games: { games: [game] }, players: { players }, 'player-games': { rows } })[kind] || null;
const sources = (reference) => ({ lines: { state: 'ok', lines }, injuries, ...(reference ? { reference } : {}) });
const view = (reference, nflBooks = true) => recommendationsView({ load, sport: 'nfl', now, tz: 'America/Los_Angeles', sources: sources(reference), nflBooks });

// 1. The books choose: each team's line with the highest lowest no-vig chance.
const booked = await view({ state: 'ok', quotes });
const G = booked.games.find((g) => g.game_id === 'g');
assert.equal(booked.rank_version, NFL_MARKET_VERSION);
assert.equal(G.selection, 'books');
assert.deepEqual(G.picks.map((p) => [p.player_id, p.stat, p.side]).sort(), [['p0', 'receiving_yards', 'over'], ['p1', 'receiving_yards', 'under']],
  'Test Two gets the under the books favour, a line the rank alone would drop, not the two-book rushing line');
assert.ok(G.picks.every((p) => p.market.state === 'supported' && p.market.book_count >= 3), 'every pick has three or more books');
assert.ok(G.picks.find((p) => p.player_id === 'p0').market.low > RECORD_BREAKEVEN.rate, 'the -170 over clears the 57.7% bar');
assert.equal(booked.sources.reference.count, quotes.length, 'the board says how many book quotes it checked');
assert.equal(G.priced, 4, 'four lines have three books (both sides of both receiving lines)');

// 2. No book prices: no pick. The model does not stand in.
const down = await view({ state: 'unavailable', quotes: [], message: 'Fresh sportsbook prices are unavailable right now.' });
const D = down.games.find((g) => g.game_id === 'g');
assert.equal(D.picks.length, 0, 'a failed book read issues no NFL pick');
assert.match(D.message, /Sportsbook prices are unavailable/);
const unpriced = await view({ state: 'ok', quotes: [] });
assert.match(unpriced.games.find((g) => g.game_id === 'g').message, /Waiting for sportsbook prices/);
const oneTeam = selectNFLProps(G.picks.concat(), quotes.filter((q) => q.player_key !== 'test two'), now);
assert.deepEqual(oneTeam.picks.map((p) => p.player_id), ['p0'], 'a team with no priced line leaves its slot open');

// 3. The switch puts the model-ranked picks back.
const ranked = await view({ state: 'ok', quotes }, false);
assert.equal(ranked.rank_version, PROP_RANK_VERSION);
assert.ok(ranked.games.find((g) => g.game_id === 'g').picks.every((p) => p.side === 'over'), 'off: the old rank picks the overs');
assert.equal(nflBookPicksOn({}), true); assert.equal(nflBookPicksOn({ SPORTS_NFL_BOOK_PICKS: '0' }), false);

// 4. The record: book picks save their price, split apart from the old rules,
// and the label stays "No edge" until the new rules' whole range clears 57.7%.
const objects = new Map();
const store = { backend: 'r2', rawGet: async (k) => objects.has(k) ? Buffer.from(objects.get(k)) : null, rawPut: async (k, v) => { objects.set(k, String(v)); },
  withLease: async (_, fn) => { await fn(() => {}); return { busy: false }; } };
const key = sportsKey('prop-record', { sport: 'nfl', season: 2026 });
const old = Array.from({ length: 88 }, (_, i) => ({ prop_id: 'old' + i, game_id: 'old-game-' + i, slot: 1, player_id: 'x' + i, player_name: 'Old ' + i, team: 'la', stat: 'receiving_yards', side: 'under', threshold: 20,
  rank_score: 60, rank_version: 'props-rank-4', basis: 'history_only', evidence: [], observed_utc: '2026-10-01T00:00:00Z', issued_utc: '2026-10-01T00:00:' + String(i % 60).padStart(2, '0') + 'Z', game_start_utc: '2026-10-02T00:00:00Z', season: 2026 }));
objects.set(key, JSON.stringify({ schema_version: 1, sport: 'nfl', season: 2026, policy: 'first_pair_per_game', picks: old }));
assert.equal((await capturePropPicks({ store, view: booked, lines, now })).added, 2);
const saved = JSON.parse(objects.get(key)).picks.filter((p) => p.rank_version === NFL_MARKET_VERSION);
assert.ok(saved.length === 2 && saved.every((p) => p.market?.state === 'supported' && typeof bookChance(p) === 'number'), 'saved picks keep the books’ price');
const finals = new Map([...old.map((p, i) => [p.game_id, i < 37 ? 10 : 30]), ['g', null]]);
const loadRecord = async (kind, options) => {
  if (kind === 'prop-record') return JSON.parse(objects.get(key));
  if (kind === 'games') return { games: [...old.map((p) => ({ game_id: p.game_id, status: 'final', start_utc: p.game_start_utc })), { ...game, status: 'final' }] };
  if (kind === 'player-games') return { rows: [...old.map((p) => ({ game_id: p.game_id, player_id: p.player_id, played: true, stats: { receiving_yards: finals.get(p.game_id) } })),
    { game_id: 'g', player_id: 'p0', played: true, stats: { receiving_yards: 40 } }, { game_id: 'g', player_id: 'p1', played: true, stats: { receiving_yards: 40 } }] };
  return load(kind, options);
};
const rec = await propRecordView({ load: loadRecord, sport: 'nfl', seasons: [2026], now: now + 86400000, limit: 5 });
assert.deepEqual([rec.summary.wins, rec.summary.losses], [38, 52], '37-51 on the old rules, then one win and one bust on the books');
assert.deepEqual(Object.keys(rec.by_rules).sort(), [NFL_MARKET_VERSION, 'props-rank-4'], 'each rule set counted apart');
assert.deepEqual([rec.by_rules[NFL_MARKET_VERSION].wins, rec.by_rules[NFL_MARKET_VERSION].losses], [1, 1]);
assert.equal(rec.by_book['books at or above break-even'].wins, 1, 'the -170 over won');
assert.equal(rec.by_book['books 50% to break-even'].losses, 1, 'the under lost');
assert.equal(rec.by_book['no book price'].picks, 88, 'older picks have no book price');
assert.equal(rec.summary.book_check.samples, 2);
assert.equal(rec.edge.state, 'no_edge');
assert.equal(rec.edge.label, 'No edge');
assert.equal(rec.edge.rules, NFL_MARKET_VERSION, 'the label reads the newest rules');
assert.deepEqual([rec.edge.current.graded, rec.edge.overall.graded], [2, 90]);
assert.match(rec.edge.text, /^No edge: all saved picks: 38 of 90 decided picks won \(42%.*below the 57\.7% break-even\. Since 2026-11-05 the picks follow the sportsbooks’ prices: 1 of 2 decided picks won \(50%.*not proven/);
assert.equal((await propRecordView({ load: loadRecord, sport: 'nba', seasons: [2026], now, limit: 1 })).edge, undefined, 'the label is NFL only');
// The label flips only when the newest rules' whole range clears the bar.
const mk = (n, w, v) => Array.from({ length: n }, (_, i) => ({ issued_utc: (v === NFL_MARKET_VERSION ? '2026-12-02' : '2026-11-01') + 'T00:00:' + String(i % 60).padStart(2, '0') + 'Z', rank_version: v, result: i < w ? 'win' : 'loss' }));
assert.equal(propEdge([...mk(88, 37, 'props-rank-4'), ...mk(300, 210, NFL_MARKET_VERSION)]).state, 'edge');
assert.equal(propEdge([...mk(300, 210, 'props-rank-4'), ...mk(6, 5, NFL_MARKET_VERSION)]).state, 'no_edge', 'an old record cannot vouch for new rules');
assert.equal(propEdge([]).text, 'No edge: no decided picks yet.');
const lucky = propEdge(mk(20, 20, NFL_MARKET_VERSION));
assert.equal(lucky.state, 'no_edge', '20 straight wins are still too few to call an edge');
assert.match(lucky.text, /^No edge: .*Luck alone can do this over a short run; an edge needs 300 decided picks\.$/);
// From 30 it is ahead, not an edge; 299 at the same rate is still ahead.
for (const [n, state] of [[29, 'no_edge'], [30, 'ahead'], [299, 'ahead'], [300, 'edge']]) assert.equal(propEdge(mk(n, Math.round(n * 0.9), NFL_MARKET_VERSION)).state, state, n + ' decided');
const ahead = propEdge(mk(60, 48, NFL_MARKET_VERSION));
assert.equal(ahead.label, 'Ahead so far');
assert.match(ahead.text, /^Ahead so far, not proven: 48 of 60 decided picks won .*an edge needs 300 decided picks\.$/);
assert.ok(!/Luck alone/.test(propEdge(mk(300, 210, NFL_MARKET_VERSION)).text), 'an edge carries no luck note');
assert.equal(propEdge(mk(300, 150, NFL_MARKET_VERSION)).state, 'no_edge', '300 picks at a coin flip are no edge');
assert.equal(bookBand({ market: { state: 'thin', low: 0.7 } }), 'no book price', 'fewer than three books is no price');
// 5. The NFL board reads the books (one request per cache window) and
// carries the record's label; the switch drops the book read.
{
  const res = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const asked = [];
  const deps = (env) => ({ env: { PRIVATE_DATA_ENABLED: '1', ...env }, getSession: async () => ({ sub: 'owner', tr: true, tp: true }), store: { rawGet: async () => null }, now: () => now,
    loadPropSources: async (a) => { asked.push(a.parts || null); return sources({ state: 'ok', quotes }); } });
  const req = { method: 'GET', query: { sports: 'props', sport: 'nfl', refresh: '1' }, headers: {} };
  const on = res(); await handleSportsRequest(req, on, deps({}));
  assert.equal(on.code, 200);
  assert.deepEqual(asked[0], ['lines', 'injuries', 'reference'], 'the NFL board asks for the book prices');
  assert.equal(on.body.edge?.label, 'No edge', 'the board carries the record\u2019s label');
  const off = res(); await handleSportsRequest(req, off, deps({ SPORTS_NFL_BOOK_PICKS: '0' }));
  assert.equal(asked[1], null, 'switched off: the default NFL read, no book request');
  assert.equal(off.body.rank_version, PROP_RANK_VERSION);
}
console.log('NFL book picks smoke passed: the books choose, no price means no pick, the switch restores the rank, the record splits by rules and book chance, and the label stays No edge until proven.');
