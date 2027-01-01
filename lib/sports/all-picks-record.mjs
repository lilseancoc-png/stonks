// The best picks' own score (2027-01-01): how the bets the All picks page led
// with really did, so the page can say it in one honest line.
//
// One file per sport, `<sport>/all-picks-record.json`, written only by the
// hourly props scan. A best pick goes in once, at its FIRST listing (one bet a
// player and game, one a moneyline game), at the price and place shown then;
// later scans only move `last_utc`. After the game it is graded from the
// stored scores by the Best bets rules (gradePick): a player who did not play
// is void, a tie returns the stake, and a player's stats get 3 days to arrive
// (late-stats.mjs: NFL snap counts can land before the stats, and every player
// then reads 0). Profit per $1 is 1 / need - 1 (fees paid) on a win and -1 on a
// loss. Nothing is taken out because it lost, and nothing
// here changes a pick. No request, no AI call.
//
// The range is on the return per $1 with whole games drawn together, since
// bets on one game win and lose together. Rows past KEEP are folded, whole
// dates at a time, into `past` sums, so the score never forgets them.
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { unpackRows } from './rows.mjs';
import { storedSeasons } from './read.mjs';
import { gradePick } from './best-bets.mjs';
import { storedGames } from './late-stats.mjs';

export const RECORD = Object.freeze({
  version: 'all-picks-record-1',
  keep: 4000,                 // graded rows kept one by one
  giveUpDays: 7,              // no final score by then: void
  few: 30, proven: 300,       // as the Best bets record: "ahead" from 30, "proven" from 300
  minGames: 10,               // fewer games than this: no range
});
export const KINDS = Object.freeze(['all', 'player', 'moneyline']);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const kindOf = (r) => (r.player_id ? 'player' : 'moneyline');
const betKey = (r) => r.game_id + '|' + (r.player_id || 'ml');

// Sums that add up across days and sports: bets, results, profit, and by game
// (each game's profit S and bets N) the squares a range needs.
export const emptySums = () => ({ n: 0, won: 0, lost: 0, tie: 0, void: 0, profit: 0, need: 0, games: 0, ss: 0, sn: 0, nn: 0 });
export function addSums(...list) {
  const out = emptySums();
  for (const s of list) if (s) for (const k of Object.keys(out)) out[k] = r6(out[k] + (isNum(s[k]) ? s[k] : 0));
  return out;
}
export function sumsOf(rows) {
  const out = emptySums(), games = new Map();
  for (const r of rows) {
    if (r.result === 'void') { out.void++; continue; }
    if (!r.result) continue;
    out.n++; out[r.result === 'win' ? 'won' : r.result === 'loss' ? 'lost' : 'tie']++;
    out.profit += r.profit; out.need += r.need;
    const g = games.get(r.game_id) || [0, 0];
    games.set(r.game_id, [g[0] + r.profit, g[1] + 1]);
  }
  for (const [s, n] of games.values()) { out.games++; out.ss += s * s; out.sn += s * n; out.nn += n * n; }
  return addSums(out);
}
const byKind = (rows) => Object.fromEntries(KINDS.map((k) => [k, sumsOf(k === 'all' ? rows : rows.filter((r) => kindOf(r) === k))]));
const addKinds = (a, b) => Object.fromEntries(KINDS.map((k) => [k, addSums(a?.[k], b?.[k])]));

// The two-sided 95% t value (Cornish-Fisher; within 0.02 from 5 games up).
const t95 = (df) => { const z = 1.959964, z3 = z ** 3, z5 = z ** 5; return z + (z3 + z) / (4 * df) + (5 * z5 + 16 * z3 + 3 * z) / (96 * df * df) + (3 * z ** 7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * df ** 3); };
// What the sums say: the return per $1, its range, and one plain state.
//   none      nothing graded yet            few     under 30 bets or 10 games
//   ahead     30+ and the whole range is above zero (not proven)
//   proven    300+ and the whole range is above zero
//   behind    the whole range is below zero open    anything else
export function recordRead(sums) {
  const s = addSums(sums), out = { bets: s.n, won: s.won, lost: s.lost, ties: s.tie, games: s.games };
  if (!s.n) return { ...out, state: 'none' };
  const r = s.profit / s.n, G = s.games;
  Object.assign(out, { return: r4(r), needed: r4(s.need / s.n), ...(s.won + s.lost ? { won_share: r4(s.won / (s.won + s.lost)) } : {}) });
  if (G < RECORD.minGames) return { ...out, state: 'few' };
  const half = t95(G - 1) * Math.sqrt(Math.max(0, (G / (G - 1)) * (s.ss - 2 * r * s.sn + r * r * s.nn))) / s.n;
  out.low = r4(r - half); out.high = r4(r + half);
  return { ...out, state: s.n < RECORD.few ? 'few' : out.low > 0 ? (s.n >= RECORD.proven ? 'proven' : 'ahead') : out.high < 0 ? 'behind' : 'open' };
}

// One best pick as first listed: enough to grade it and to check it later.
function rowOf(r, at) {
  const o = r.offers[0];
  return { date: r.date, game_id: r.game_id, start_utc: r.start_utc, ...(r.player_id ? { player_id: r.player_id, stat: r.stat, side: r.side, line: r.line } : { team: r.team }),
    book: o.book, ...(isNum(o.price) ? { price: o.price } : {}), need: o.need, fair: o.fair, low: o.low, others: o.others, edge: o.edge, first_utc: at, last_utc: at };
}

// Adds new best picks, marks the ones still listed and grades finished games.
// `picks`: this scan's best picks, or null when it built no list. `box`: every
// stored box line of the finished games. `sure`: the stored games and box
// scores were all read; without them nothing is voided for a missing row, since
// the file may only have failed to load.
export function stepRecord(prior, { picks = null, games = new Map(), box = [], sure = {}, now = Date.now() }) {
  const lines = new Map(box.map((b) => [b.game_id + '|' + b.player_id, b])), stored = storedGames(box);
  const at = new Date(now).toISOString(), rows = (prior?.rows || []).map((r) => ({ ...r })), index = new Map(rows.map((r) => [betKey(r), r]));
  let added = 0, graded = 0;
  for (const p of picks || []) {
    const had = index.get(betKey(p));
    if (had) { if (!had.result && had.stat === p.stat && had.side === p.side && had.line === p.line && had.team === (p.player_id ? undefined : p.team)) had.last_utc = at; continue; }
    if (!(Date.parse(p.start_utc) > now) || !(p.offers?.[0]?.need > 0)) continue;
    const row = rowOf(p, at);
    rows.push(row); index.set(betKey(row), row); added++;
  }
  for (const r of rows) {
    const since = now - Date.parse(r.start_utc);
    if (r.result || !(since > 0)) continue;
    const game = games.get(r.game_id) || null, off = ['canceled', 'postponed'].includes(game?.status);
    let result = null;
    if (off) result = 'void';
    else if (game?.status === 'final') {
      const row = r.player_id ? lines.get(r.game_id + '|' + r.player_id) || null : null;
      if (r.player_id && !row && sure.rows === false) continue;
      // null: his stats may still be on their way.
      result = gradePick({ ...r, list: r.player_id ? 'book_prop' : 'moneyline' }, { game, row, stored, sport: prior?.sport || null, now });
    } else if (sure.games !== false && since > RECORD.giveUpDays * 86400000) result = 'void';
    if (!result) continue;
    r.result = result; r.profit = result === 'win' ? r4(1 / r.need - 1) : result === 'loss' ? -1 : 0; r.graded_utc = at; graded++;
  }
  // Oldest whole dates out of the rows and into the sums once there are too many.
  rows.sort((a, b) => a.date.localeCompare(b.date));
  let past = prior?.past || null;
  while (rows.length > RECORD.keep) {
    const day = rows[0].date, of = rows.filter((r) => r.date === day);
    if (of.length === rows.length || of.some((r) => !r.result)) break;
    past = { until: day, sums: addKinds(past?.sums, byKind(of)) };
    rows.splice(0, of.length);
  }
  const since = prior?.since || rows[0]?.date || null;
  return { record: { schema_version: 1, version: RECORD.version, ...(prior?.sport ? { sport: prior.sport } : {}), since, updated_utc: at, ...(past ? { past } : {}), rows, sums: addKinds(past?.sums, byKind(rows)) }, added, graded, open: rows.filter((r) => !r.result).length };
}

// The scan's step: read, add, grade, save. Stored games and box scores are
// read only when a listed bet's game should be over. `rec`: this scan's list,
// or null (a scan with no new list still grades).
export async function updateAllPicksRecord({ store, load, sport, rec = null, best = (r) => r.offers?.[0]?.best === true, now = Date.now() }) {
  const key = sportsKey('all-picks-record', { sport });
  const prior = await readSportsJson(store, key);
  // A damaged file is an error, never an invitation to start the score over.
  if (prior && (prior.version !== RECORD.version || !Array.isArray(prior.rows))) throw new Error('invalid all picks record');
  const due = (prior?.rows || []).filter((r) => !r.result && now - Date.parse(r.start_utc) > 3600000), games = new Map(), box = [], sure = { games: true, rows: true };
  if (due.length) {
    const status = await load('status', { sport }).catch(() => null), seasons = [...storedSeasons(status, sport, now)].sort((a, b) => b - a).slice(0, 2);
    if (!status) sure.games = sure.rows = false;
    for (const season of seasons) {
      const file = await load('games', { sport, season }).catch(() => null);
      if (!file) sure.games = false;
      for (const g of file?.games || []) games.set(String(g.game_id), g);
    }
    const want = new Set(due.filter((r) => r.player_id && games.get(r.game_id)?.status === 'final').map((r) => r.game_id));
    if (want.size) for (const season of seasons) {
      const packed = await load('player-games', { sport, season }).catch(() => null);
      if (!packed) { sure.rows = false; continue; }
      for (const row of unpackRows(packed)) if (want.has(String(row.game_id))) box.push(row);
    }
  }
  const picks = rec ? [...rec.players, ...rec.moneylines].filter(best) : null;
  const out = stepRecord({ ...prior, sport }, { picks, games, box, sure, now });
  if (out.added || out.graded || (picks?.length && prior)) await writeSportsJson(store, key, { ...out.record, sport });
  return { ...out, summary: { since: out.record.since, open: out.open, sums: out.record.sums } };
}
// Counts only, never a win rate: anyone can open the job log.
export const recordLine = (sport, r) => `${sport}: best picks record; ${r.added} added, ${r.graded} graded, ${r.open} waiting`;
