// Closing prices (2026-12-28, build 57): each book's exact last price before
// a game. The line history (line-history.mjs) keeps a step only when a line
// or a price moved, so the price a book showed at the start could only be
// read to within that step. This keeps one row per book and player line (and
// per book and game) and replaces it at every read before the start: the
// line, both prices, the no-vig Over chance to four decimals and the
// provider's own change time. The last row written is the closing price, and
// its first field says when it was read.
//
// Written by the props scan only (GitHub), from the lines it already read: no
// new request, no AI, nothing on Vercel. One gzipped file per sport and game
// date: `_stonks/sports/v1/<sport>/closing-prices/<date>.json.gz`.
//   games[<game id>] = { start_utc, read_utc,
//     players: { '<player id>|<stat>': { bk: { book: row }, xb: { book: row } } },
//     lines: { book: row } }
// Read by the best-bets record's closing read (best-bets.mjs closingRead).
// Switch: SPORTS_CLOSING_PRICES=0 (Vercel or the Owner Settings switch); off,
// no file is written, the record falls back to the stored steps and those
// steps go back to 3 points. Off with the line history too.
import { gzipSync, gunzipSync } from 'node:zlib';
import { sportsKey, isSportsKey } from './store.mjs';

export const CLOSING_PRICES_VERSION = 1;
export const closingPricesOn = (env = process.env) => String(env?.SPORTS_CLOSING_PRICES ?? '').trim() !== '0' && String(env?.SPORTS_LINE_HISTORY ?? '').trim() !== '0';
const MAX_BYTES = 24 * 1024 * 1024;
// Player rows kept in one day's file (a full NBA or NFL day has under 30,000).
export const MAX_CLOSING_ROWS = 80000;
export const CLOSING_FIELDS = Object.freeze({
  player_row: ['read_utc', 'line', 'over_american', 'under_american', 'over_no_vig', 'changed_utc (the provider’s own time, or null)', 'pulled_utc (only when the book took the line down)'],
  game_row: ['read_utc', 'total', 'over_no_vig', 'home_margin (MLB: run line)', 'home_cover_no_vig', 'home_win_no_vig', 'home_ml', 'away_ml', 'draw_ml', 'over_american', 'under_american', 'spread_home_american', 'spread_away_american', 'pulled_utc (only when the book took the game down)'],
});
const PLAYER_PULLED = CLOSING_FIELDS.player_row.length - 1;
const GAME_PULLED = CLOSING_FIELDS.game_row.length - 1;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const minuteIso = (ms) => new Date(Math.floor(ms / 60000) * 60000).toISOString().replace(':00.000Z', 'Z');

export async function readClosingPrices(store, key) {
  if (!isSportsKey(key)) throw new Error('not a sports key');
  const bytes = await store.rawGet(key);
  if (bytes == null) return null;
  return JSON.parse(gunzipSync(Buffer.from(bytes), { maxOutputLength: MAX_BYTES }).toString('utf8'));
}
export function loadClosingPrices(store, sport, date) {
  return readClosingPrices(store, sportsKey('closing-prices', { sport, date })).catch(() => null);
}

// Fold one scan (line-history.mjs collectScan, one date) into the day's file
// (mutates `file`); returns the rows written. `now` is the time just before
// the lines were read, `by` the time they are written: a game that started in
// between is left alone, since its prices may already be in-play ones.
export function foldClosing(file, scan, { now, by = now }) {
  const t = minuteIso(now), games = file.games || (file.games = {});
  let rows = 0, kept = 0;
  for (const g of Object.values(games)) for (const p of Object.values(g.players || {})) kept += Object.keys(p.bk || {}).length + Object.keys(p.xb || {}).length;
  const begun = (gid) => !(Date.parse(scan.starts?.get(gid) || games[gid]?.start_utc || '') > by);
  const gameOf = (gid) => {
    const g = games[gid] || (games[gid] = { start_utc: null, read_utc: null, players: {}, lines: {} });
    g.start_utc = scan.starts?.get(gid) || g.start_utc;
    g.read_utc = t;
    return g;
  };
  for (const [k, e] of scan.series) {
    const cut = k.indexOf('|'), gid = k.slice(0, cut), id = k.slice(cut + 1);
    if ((!e.bk.size && !e.xb.size) || begun(gid)) continue;
    const g = gameOf(gid), p = g.players[id] || (g.players[id] = {});
    for (const field of ['bk', 'xb']) for (const [book, b] of e[field]) {
      const list = p[field] || (p[field] = {});
      if (!list[book]) { if (kept >= MAX_CLOSING_ROWS) continue; kept++; }
      list[book] = [t, b.line, b.over ?? null, b.under ?? null, b.p4 ?? b.p, b.changed || null];
      rows++;
    }
  }
  // A book's line gone from a player tied this scan, while that book posted
  // lines elsewhere in the same read: taken down (the line history's rule).
  // The last price stays, marked, and is never read as a closing price.
  for (const [gid, g] of Object.entries(games)) for (const [id, p] of Object.entries(g.players || {})) {
    if (!scan.players?.has(gid + '|' + id.slice(0, id.indexOf('|'))) || begun(gid)) continue;
    const e = scan.series.get(gid + '|' + id);
    for (const field of ['bk', 'xb']) {
      if (!scan.bookFields?.[field]) continue;
      for (const [book, row] of Object.entries(p[field] || {})) if (!row[PLAYER_PULLED] && scan.booksSeen.has(field + ':' + book) && !e?.[field]?.has(book)) { row[PLAYER_PULLED] = t; rows++; }
    }
  }
  // Each book's own game lines, replaced the same way.
  const gameBooksSeen = new Set([...(scan.gameBooks || [])].flatMap(([, m]) => [...m.keys()]));
  for (const [gid, m] of scan.gameBooks || []) {
    if (begun(gid)) continue;
    const g = gameOf(gid), lines = g.lines || (g.lines = {});
    for (const [book, v] of m) { lines[book] = [t, ...v]; rows++; }
    for (const [book, row] of Object.entries(lines)) if (!row[GAME_PULLED] && gameBooksSeen.has(book) && !m.has(book)) { row[GAME_PULLED] = t; rows++; }
  }
  return rows;
}

// Read, fold and write one day's file. Called inside the line history's lease
// for the same sport and date, so two scans never write it at once.
export async function recordClosing({ store, sport, date, scan, now, by = now, guard = () => {} }) {
  if (![...scan.series.values()].some((e) => e.bk.size || e.xb.size) && !scan.gameBooks?.size) return 0;
  const key = sportsKey('closing-prices', { sport, date });
  const prior = await readClosingPrices(store, key);
  // A damaged file is an error, never an invitation to start it over.
  if (prior && (!prior.games || typeof prior.games !== 'object' || Array.isArray(prior.games))) throw new Error('invalid closing prices');
  const file = prior || { schema_version: CLOSING_PRICES_VERSION, sport, date, games: {} };
  const rows = foldClosing(file, scan, { now, by });
  if (!rows) return 0;
  file.updated_utc = new Date(now).toISOString();
  file.fields = CLOSING_FIELDS;
  const body = Buffer.from(JSON.stringify(file));
  if (body.length > MAX_BYTES) throw Object.assign(new Error('closing prices exceed their size ceiling'), { code: 'RESOURCE_LIMIT' });
  guard();
  await store.rawPut(key, gzipSync(body, { level: 9 }));
  return rows;
}

// ---- Reading ---------------------------------------------------------------
// One book's price at `ms`: its closing row when it was read by then, still
// up, and no older than the newest stored step by then (the Owner's board
// can add a step after the last scan); else that step. `pts` are the line
// history's steps, `row` a closing row; both start [time, ...] and share the
// line and chance positions. `exact` says which one it is.
export function closingRow(pts, row, ms, { game = false } = {}) {
  let step = null;
  for (const p of pts || []) { if (Date.parse(p[0]) <= ms) step = p; else break; }
  const at = row && !row[game ? GAME_PULLED : PLAYER_PULLED] ? Date.parse(row[0]) : NaN;
  if (isNum(at) && at <= ms && (!step || at >= Date.parse(step[0]))) return { row, at, exact: true };
  return step ? { row: step, at: Date.parse(step[0]), exact: false } : null;
}
