// Line history (2026-12-03, Owner ask: "track every line change, graph it,
// what time the lines changed and how", to see how the line setters price
// each player). The line archive (line-archive.mjs) keeps only the first and
// the latest line; this keeps every step the scans saw, per game day (ET):
//
//   - PrizePicks: the standard line, and on NBA the Goblin (lower, More
//     only) and Demon (higher, More only) lines, for every player the props
//     scan tied to a stored player. A standard line that leaves the board
//     while its game still has other lines is stepped to null ("pulled").
//   - Sportsbooks: each book's main line for the same player and stat (the
//     pair priced closest to even) with its Over / Under American prices and
//     the no-vig Over chance (Shin's method, as the books' price elsewhere).
//     A book step is kept when its line moves or its Over chance moves 1
//     point or more (3 points before 2026-12-31), so price drift without a
//     line move still shows; `movedAt` (line-steps.mjs) gives the last
//     3-point move, the clock the "has this book moved" checks use. The
//     price a book showed at the start is kept exactly in closing-prices.mjs.
//     Since 2026-12-13 (sportsbook audit) a book line gone from a player the
//     scan still tied, while that book posted lines elsewhere in the same
//     read, is stepped to null ("pulled"), as PrizePicks and the apps are;
//     `book_seen` keeps when each book was last in a read and
//     `book_scan_utc` the newest read that had book lines, so a reader can
//     tell a book that stopped posting from one whose line did not move.
//   - Game lines: the books' median total, home margin and no-vig home win
//     (and draw) chance, a step whenever one of them changes.
//
// Nothing is fetched for it: it is written from the lines the props scan
// (scripts/refresh-sports-props.mjs) and the Owner props board already read,
// so the PropLine request count is unchanged, and no AI is called. A step's
// time is the provider's own change stamp (PropLine `last_change_at`) when
// it reports one inside the window since the last step, else the time of the
// scan that first saw it; `exact` marks which.
//
// Stored gzipped, one file per sport and game date:
// `_stonks/sports/v1/<sport>/line-history/<date>.json.gz` (sportsKey kind
// `line-history`). A file is written only when something changed. Bounded:
// at most MAX_SERIES player-stat series and MAX_POINTS steps per series and
// source (a series at the cap keeps its first steps and replaces its last).
// Kill switch: SPORTS_LINE_HISTORY=0 (Vercel or the Owner Settings switch).
import { ladderGridRows } from './venue-props.mjs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { sportsKey, isSportsKey } from './store.mjs';
import { localDate } from './time.mjs';
import { nbaName } from './nba-market.mjs';
import { appSteps } from './pickem-apps.mjs';
import { PK_FIELDS } from './pickem-list.mjs';
import { closingPricesOn, recordClosing } from './closing-prices.mjs';
import { BOOK_PRICE_STEP, COARSE_PRICE_STEP, within, movedAt } from './line-steps.mjs';

export const LINE_HISTORY_VERSION = 1;
export const LINE_HISTORY_START = '2026-12-03';
export const MAX_SERIES = 40000;
export const MAX_POINTS = 96;
export const MAX_GAME_POINTS = 120;
// A book step without a line move needs the Over chance to move this much:
// 1 point since 2026-12-31 (build 57), 3 points before, with the closing
// prices switched off, and once a day's file passes FINE_MAX_BYTES (so a very
// busy day can never grow into the size ceiling).
export { BOOK_PRICE_STEP, COARSE_PRICE_STEP, movedAt };
export const FINE_MAX_BYTES = 12 * 1024 * 1024;
const MAX_BYTES = 24 * 1024 * 1024;
export const priceStepFor = (env = process.env, bytes = 0) => (closingPricesOn(env) && !(bytes > FINE_MAX_BYTES) ? BOOK_PRICE_STEP : COARSE_PRICE_STEP);

export const lineHistoryOn = (env = process.env) => String(env?.SPORTS_LINE_HISTORY ?? '').trim() !== '0';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const halfLine = (v) => isNum(v) && v >= 0 && v <= 1000 && Number.isInteger(v * 2);
const minuteIso = (ms) => new Date(Math.floor(ms / 60000) * 60000).toISOString().replace(':00.000Z', 'Z');
// No value stays no value (2026-12-31): null used to round to 0, so a pulled line read as a 0% chance.
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
const r4 = (v) => Math.round(v * 10000) / 10000;

async function readSized(store, key) {
  if (!isSportsKey(key)) throw new Error('not a sports key');
  const bytes = await store.rawGet(key);
  if (bytes == null) return { file: null, bytes: 0 };
  const raw = gunzipSync(Buffer.from(bytes), { maxOutputLength: MAX_BYTES });
  return { file: JSON.parse(raw.toString('utf8')), bytes: raw.length };
}
export async function readLineHistory(store, key) {
  return (await readSized(store, key)).file;
}
async function writeLineHistory(store, key, value) {
  if (!isSportsKey(key)) throw new Error('not a sports key');
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > MAX_BYTES) throw Object.assign(new Error('line history exceeds its size ceiling'), { code: 'RESOURCE_LIMIT' });
  await store.rawPut(key, gzipSync(body, { level: 9 }));
}
export function loadLineHistory(store, sport, date) {
  return readLineHistory(store, sportsKey('line-history', { sport, date })).catch(() => null);
}

// When the step happened: the provider's change stamp when it sits after
// the series' last step and not after the scan, else the scan time.
function stepTime(changedIso, lastIso, now) {
  const c = Date.parse(changedIso || ''), last = Date.parse(lastIso || '') || 0;
  if (Number.isFinite(c) && c > last && c <= now + 60000) return [minuteIso(Math.min(c, now)), 1];
  return [minuteIso(now), 0];
}
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);
// Append a step, keeping the first MAX steps; past the cap the last one is
// replaced, so the newest value is always the series' last.
function push(pts, step, max = MAX_POINTS) {
  if (pts.length >= max) pts[pts.length - 1] = step; else pts.push(step);
}
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

// The books' main line per book, player and stat: among one book's lines
// the pair priced closest to an even Over chance. Kalshi's player ladders
// are left out: their rungs sit about 5 points apart, so the rung nearest an
// even chance can jump between scans and fake a line move.
function mainBookLines(quotes) {
  const best = new Map();
  for (const q of quotes || []) {
    if (!q || typeof q.book !== 'string' || q.book === 'kalshi' || !halfLine(q.threshold) || !isNum(q.over_probability) || !q.sides?.over || !q.sides?.under) continue;
    const k = q.book + '|' + (q.player_key || nbaName(q.player_name)) + '|' + q.stat + '|' + q.start_utc;
    const was = best.get(k);
    if (!was || Math.abs(q.over_probability - 0.5) < Math.abs(was.over_probability - 0.5)) best.set(k, q);
  }
  return [...best.values()];
}

// What one scan saw, grouped by game date (ET): { date: { series: Map(key →
// { pp, gb, dm, bk: Map(book → step) }), games: Map, scanned: Set(game) } }.
// `view.line_history_input` (props.mjs, not enumerable) carries every line
// tied to a stored player, Goblins included, with the player's feed name.
export function collectScan({ sport, view, sources, now, ladders = null }) {
  const input = view?.line_history_input || {};
  const matched = Array.isArray(input.matched) ? input.matched : [];
  const out = new Map();
  const pregame = (startIso) => {
    const start = Date.parse(startIso || '');
    if (!(start > now)) return null;
    const date = localDate(start, 'America/New_York');
    return date < LINE_HISTORY_START ? null : date;
  };
  // Book reads (sportsbook audit, 2026-12-13): which books posted lines in
  // this read (`booksSeen`, 'bk:<book>' / 'xb:<book>'), which fields were
  // read at all (`bookFields`) and which players were tied (`players`), so a
  // book line gone from a tied player can be stepped to null.
  const booksSeen = new Set(), bookFields = { bk: false, xb: false };
  const day = (date) => out.get(date) || out.set(date, { series: new Map(), games: new Map(), gameBooks: new Map(), starts: new Map(), scanned: new Set(), appGames: new Set(), players: new Set(), booksSeen, bookFields }).get(date);
  const entry = (d, k) => d.series.get(k) || d.series.set(k, { gb: [], dm: [], bk: new Map(), xb: new Map(), pk: new Map() }).get(k);
  // Who is who: the feed's name and start time → game and stored player.
  const who = new Map();
  for (const l of matched) {
    if (!l || typeof l.game_id !== 'string' || typeof l.player_id !== 'string' || typeof l.stat !== 'string' || !halfLine(l.threshold)) continue;
    const date = pregame(l.start_utc);
    if (!date) continue;
    if (l.player_name) {
      const w = { game_id: l.game_id, player_id: l.player_id, start_utc: l.start_utc }, n = nbaName(l.player_name);
      if (l.event_id) who.set(n + '|e|' + l.event_id, w);
      who.set(n + '|t|' + (l.feed_start_utc || l.start_utc), w);
      who.set(n + '|g|' + l.game_id, w);
    }
    const d = day(date), k = l.game_id + '|' + l.player_id + '|' + l.stat, e = entry(d, k);
    d.players.add(l.game_id + '|' + l.player_id);
    d.starts.set(l.game_id, l.start_utc);
    // The model's forecast and the last-10 average (book grid, 2026-12-09),
    // from the series' standard line (else any matched line).
    if ((!e.md || !l.offer_type) && (isNum(l.model_mean) || isNum(l.last10_avg))) e.md = [isNum(l.model_mean) ? Math.round(l.model_mean * 10) / 10 : null, isNum(l.last10_avg) ? Math.round(l.last10_avg * 10) / 10 : null];
    if (l.offer_type === 'goblin') e.gb.push(l.threshold);
    else if (l.offer_type === 'demon') e.dm.push(l.threshold);
    else if (!l.offer_type) {
      if (l.side && l.side !== 'over' && e.pp) continue;
      e.pp = { line: l.threshold, changed: l.last_change_at || null };
      d.scanned.add(l.game_id);
    }
  }
  // The feed's event id, else its start time, with the player's name.
  const whoOf = (name, eventId, start) => (eventId && who.get(name + '|e|' + eventId)) || who.get(name + '|t|' + start) || null;
  // Demon lines are not ranked, so they are tied here by name and event.
  for (const l of input.demons || []) {
    const w = l && whoOf(nbaName(l.player_name), l.event_id, l.start_utc);
    const date = w && pregame(w.start_utc);
    if (!date || !halfLine(l.threshold) || typeof l.stat !== 'string') continue;
    entry(day(date), w.game_id + '|' + w.player_id + '|' + l.stat).dm.push(l.threshold);
  }
  if (sources?.reference?.state === 'ok') {
    bookFields.bk = true;
    for (const q of mainBookLines(sources.reference.quotes)) {
      booksSeen.add('bk:' + q.book);
      const w = whoOf(q.player_key || nbaName(q.player_name), q.event_id, q.start_utc);
      const date = w && pregame(w.start_utc);
      if (!date) continue;
      entry(day(date), w.game_id + '|' + w.player_id + '|' + q.stat).bk.set(q.book, {
        line: q.threshold, over: q.sides.over.price, under: q.sides.under.price, p: r3(q.over_probability), p4: r4(q.over_probability), changed: q.sides.over.last_change_at || null });
    }
  }
  // The book grid's extra books (Underdog, Polymarket US, Hard Rock): kept
  // apart in `xb`, so the books' median and the stale-line flag are unchanged.
  if (sources?.reference?.state === 'ok' && Array.isArray(sources.reference.grid_quotes) && (sources.reference.extra_books_state ?? 'ok') === 'ok') {
    bookFields.xb = true;
    for (const q of mainBookLines(sources.reference.grid_quotes)) {
      booksSeen.add('xb:' + q.book);
      const w = whoOf(q.player_key || nbaName(q.player_name), q.event_id, q.start_utc);
      const date = w && pregame(w.start_utc);
      if (!date) continue;
      entry(day(date), w.game_id + '|' + w.player_id + '|' + q.stat).xb.set(q.book, {
        line: q.threshold, over: q.sides.over.price, under: q.sides.under.price, p: r3(q.over_probability), p4: r4(q.over_probability), changed: q.sides.over.last_change_at || null });
    }
  }
  // The pick'em apps (Sleeper, Dabble, ParlayPlay, DraftKings Pick6;
  // pickem-apps.mjs, 2026-12-11): each app's main line with its prices and
  // alt rungs in `pk`, never a pick, the books' median or the stale-line
  // flag. `appGames` notes which app posted lines for which game this scan,
  // so a line gone from an app that still lists the game reads as pulled.
  const R = sources?.reference;
  if (R?.state === 'ok' && R.pickem_state === 'ok' && Array.isArray(R.pickem_lines)) {
    for (const l of R.pickem_lines) {
      if (!l || typeof l.book !== 'string' || typeof l.stat !== 'string' || !halfLine(l.line)) continue;
      const w = whoOf(l.player_key || nbaName(l.player_name), l.event_id, l.start_utc);
      const date = w && pregame(w.start_utc);
      if (!date) continue;
      const d = day(date);
      d.appGames.add(w.game_id + '|' + l.book);
      entry(d, w.game_id + '|' + w.player_id + '|' + l.stat).pk.set(l.book, { line: l.line, over: isNum(l.over_price) ? l.over_price : null, under: isNum(l.under_price) ? l.under_price : null,
        alt: Array.isArray(l.alt) && l.alt.length ? l.alt : null, changed: l.last_change_at || null });
    }
  }
  // The prediction markets' player ladders (venue-props.mjs, 2026-12-10): one
  // extra book row per ladder at this scan's PrizePicks line, with the
  // ladder's chance there (`xb`, so never a pick, median or stale flag).
  if (ladders?.state === 'ok') {
    const lineOf = (gameId, key, stat) => {
      const w = who.get(key + '|g|' + gameId), date = w && pregame(w.start_utc);
      const e = date && out.get(date)?.series.get(w.game_id + '|' + w.player_id + '|' + stat);
      return e?.pp && isNum(e.pp.line) ? { game_id: w.game_id, player_id: w.player_id, line: e.pp.line, date } : null;
    };
    for (const r of ladderGridRows(ladders, lineOf)) {
      const e = out.get(r.date)?.series.get(r.game_id + '|' + r.player_id + '|' + r.stat);
      if (!e || e.xb.has(r.book)) continue;
      bookFields.xb = true; booksSeen.add('xb:' + r.book);
      e.xb.set(r.book, { line: r.line, over: r.over, under: r.under, p: r3(r.p), p4: r4(r.p), changed: null });
    }
  }
  for (const g of view?.game_line_index || []) {
    const date = g && pregame(g.start_utc);
    if (!date || !isNum(g.total) || !isNum(g.home_margin)) continue;
    day(date).games.set(String(g.game_id), [r4(g.total), r4(g.home_margin), isNum(g.home_win) ? r4(g.home_win) : null, isNum(g.draw) ? r4(g.draw) : null]);
  }
  // Each book's own game lines (book grid, 2026-12-09): [total, over no-vig,
  // home margin, home cover no-vig, home win no-vig, home ML, away ML, draw ML],
  // since 2026-12-13 then the total's over / under and the spread's home /
  // away American prices (best bets read them in place of an assumed -110;
  // an older step simply ends at the draw ML).
  for (const g of view?.game_book_index || []) {
    const date = g && pregame(g.start_utc);
    if (!date || !Array.isArray(g.by_book)) continue;
    const m = new Map();
    for (const b of g.by_book) {
      if (!b || typeof b.book !== 'string') continue;
      const v = [isNum(b.total) ? b.total : null, isNum(b.over) ? r3(b.over) : null, isNum(b.home_margin) ? b.home_margin : isNum(b.run_line) ? b.run_line : null,
        isNum(b.home_cover) ? r3(b.home_cover) : null, isNum(b.home_win) ? r3(b.home_win) : null, isNum(b.ml?.home) ? b.ml.home : null, isNum(b.ml?.away) ? b.ml.away : null, isNum(b.ml?.draw) ? b.ml.draw : null,
        isNum(b.over_price) ? b.over_price : null, isNum(b.under_price) ? b.under_price : null, isNum(b.spread_home_price) ? b.spread_home_price : null, isNum(b.spread_away_price) ? b.spread_away_price : null];
      if (v.some((x) => x != null)) m.set(b.book, v);
    }
    if (m.size) { const d = day(date); d.gameBooks.set(String(g.game_id), m); d.starts.set(String(g.game_id), g.start_utc); }
  }
  return { days: out, linesOk: sources?.lines?.state === 'ok' };
}

// Fold one scan into a day's file (mutates `file`); returns the steps added.
export function foldScan(file, scan, { now, linesOk, priceStep = BOOK_PRICE_STEP }) {
  let steps = 0, count = Object.keys(file.series).length;
  const t = minuteIso(now);
  for (const [k, e] of scan.series) {
    let s = file.series[k];
    if (!s) {
      if (count >= MAX_SERIES) continue;
      s = file.series[k] = {}; count++;
    }
    if (e.pp) {
      const last = lastOf(s.pp);
      if (!last || last[1] !== e.pp.line) {
        const [at, exact] = stepTime(e.pp.changed, last?.[0], now);
        push(s.pp || (s.pp = []), exact ? [at, e.pp.line, 1] : [at, e.pp.line]); steps++;
      }
    }
    for (const [field, list] of [['gb', e.gb], ['dm', e.dm]]) {
      if (!list.length) continue;
      const v = [...new Set(list)].sort((a, b) => a - b), last = lastOf(s[field]);
      if (!last || !sameList(last[1], v)) { push(s[field] || (s[field] = []), [t, v]); steps++; }
    }
    for (const field of ['bk', 'xb']) {
      for (const [book, b] of e[field] || []) {
        const pts = (s[field] || (s[field] = {}))[book] || (s[field][book] = []), last = lastOf(pts);
        if (last && last[1] === b.line && within(last[4], b.p, priceStep)) continue;
        const [at, exact] = stepTime(b.changed, last?.[0], now);
        push(pts, exact ? [at, b.line, b.over, b.under, b.p, 1] : [at, b.line, b.over, b.under, b.p]); steps++;
      }
    }
    // Pick'em apps: a step when the line, a price or the alt rungs change.
    for (const [book, a] of e.pk || []) {
      const pts = (s.pk || (s.pk = {}))[book] || (s.pk[book] = []), last = lastOf(pts), alt = a.alt || null;
      if (last && last[1] === a.line && (last[2] ?? null) === a.over && (last[3] ?? null) === a.under && JSON.stringify(last[4] ?? null) === JSON.stringify(alt)) continue;
      const [at, exact] = stepTime(a.changed, last?.[0], now);
      push(pts, exact ? [at, a.line, a.over, a.under, alt, 1] : [at, a.line, a.over, a.under, alt]); steps++;
    }
    if (e.md) {
      const last = lastOf(s.md);
      if (!last || last[1] !== e.md[0] || last[2] !== e.md[1]) { push(s.md || (s.md = []), [t, e.md[0], e.md[1]]); steps++; }
    }
  }
  // A standard line gone from a game that still has lines this scan: pulled.
  if (linesOk) {
    for (const [k, s] of Object.entries(file.series)) {
      const gameId = k.slice(0, k.indexOf('|'));
      if (!scan.scanned.has(gameId)) continue;
      const e = scan.series.get(k), last = lastOf(s.pp);
      if (!e?.pp && last && last[1] != null) { push(s.pp, [t, null]); steps++; }
      // Goblin / Demon lines all gone from the board (same response): [].
      for (const field of ['gb', 'dm']) {
        const lastList = lastOf(s[field]);
        if (lastList && lastList[1].length && !(e?.[field]?.length)) { push(s[field], [t, []]); steps++; }
      }
    }
  }
  // A book line gone from a player tied this scan, while that book posted
  // lines elsewhere in the same read: pulled (sportsbook audit, 2026-12-13).
  // A book missing from the whole read (its source failed) is left alone and
  // reads as not seen (`book_seen` older than `book_scan_utc`).
  if (scan.bookFields && (scan.bookFields.bk || scan.bookFields.xb)) {
    for (const [k, s] of Object.entries(file.series)) {
      const [gameId, playerId] = k.split('|');
      if (!scan.players?.has(gameId + '|' + playerId)) continue;
      const e = scan.series.get(k);
      for (const field of ['bk', 'xb']) {
        if (!scan.bookFields[field] || !s[field]) continue;
        for (const [book, pts] of Object.entries(s[field])) {
          const last = lastOf(pts);
          if (last && last[1] != null && scan.booksSeen.has(field + ':' + book) && !e?.[field]?.has(book)) { push(pts, [t, null]); steps++; }
        }
      }
    }
    // Written with the file (only when a step was added), so the two clocks
    // always come from the same write.
    const seen = file.book_seen && typeof file.book_seen === 'object' ? file.book_seen : (file.book_seen = {});
    for (const fb of scan.booksSeen) seen[fb] = t;
    file.book_scan_utc = t;
  }
  // An app line gone from a series tied this scan while that app still lists
  // the game: pulled (a series not seen this scan is left alone, so a
  // player PrizePicks dropped never reads as pulled from an app).
  if (scan.appGames?.size) {
    for (const [k, s] of Object.entries(file.series)) {
      const e = scan.series.get(k);
      if (!e || !s.pk) continue;
      const gameId = k.slice(0, k.indexOf('|'));
      for (const [book, pts] of Object.entries(s.pk)) {
        const last = lastOf(pts);
        if (last && last[1] != null && !e.pk?.has(book) && scan.appGames.has(gameId + '|' + book)) { push(pts, [t, null]); steps++; }
      }
    }
  }
  for (const [gameId, m] of scan.gameBooks || []) {
    const byBook = (file.game_books || (file.game_books = {}))[gameId] || (file.game_books[gameId] = {});
    for (const [book, v] of m) {
      const pts = byBook[book] || (byBook[book] = []), last = lastOf(pts);
      const near = (a, b) => (a == null && b == null) || (isNum(a) && isNum(b) && within(a, b, priceStep));
      // A changed total or spread price is a new step too (2026-12-13).
      const samePrices = [9, 10, 11, 12].every((i) => (last?.[i] ?? null) === (v[i - 1] ?? null));
      if (last && last[1] === v[0] && last[3] === v[2] && near(last[2], v[1]) && near(last[4], v[3]) && near(last[5], v[4]) && samePrices) continue;
      push(pts, [t, ...v], MAX_GAME_POINTS); steps++;
    }
  }
  for (const [gameId, v] of scan.games) {
    const pts = file.games[gameId] || (file.games[gameId] = []), last = lastOf(pts);
    if (last && last[1] === v[0] && last[2] === v[1] && (last[3] ?? null) === v[2] && (last[4] ?? null) === v[3]) continue;
    push(pts, v[3] != null ? [t, ...v] : v[2] != null ? [t, v[0], v[1], v[2]] : [t, v[0], v[1]], MAX_GAME_POINTS); steps++;
  }
  return steps;
}

// Record one scan. Best effort: never throws; R2 only (it needs the lease).
// `closing` (the props scan only) also keeps each book's exact price at this
// read (closing-prices.mjs), for games not started when it is written
// (`clock`); a failure there never loses the steps.
export async function recordLineHistory({ store, sport, view, sources, now = Date.now(), env = process.env, ladders = null, closing = false, clock = null }) {
  if (!lineHistoryOn(env)) return { state: 'off', steps: 0, files: 0 };
  if (store?.backend !== 'r2' || typeof store.withLease !== 'function') return { state: 'skipped', steps: 0, files: 0 };
  let steps = 0, files = 0, prices = 0, pricesFailed = false;
  const keepPrices = closing && closingPricesOn(env);
  const done = (state) => ({ state, steps, files, ...(keepPrices ? { closing_rows: prices, ...(pricesFailed ? { closing_failed: true } : {}) } : {}) });
  try {
    const { days, linesOk } = collectScan({ sport, view, sources, now, ladders });
    for (const [date, scan] of [...days].sort((a, b) => a[0].localeCompare(b[0]))) {
      const key = sportsKey('line-history', { sport, date });
      const leased = await store.withLease('sports-line-history-' + sport + '-' + date, async (guard) => {
        if (keepPrices) {
          try { prices += await recordClosing({ store, sport, date, scan, now, by: clock ? clock() : now, guard }); } catch { pricesFailed = true; }
        }
        const { file: prior, bytes } = await readSized(store, key);
        // A damaged file is an error, never an invitation to start it over.
        if (prior && (!prior.series || typeof prior.series !== 'object' || Array.isArray(prior.series))) throw new Error('invalid line history');
        const file = prior || { schema_version: LINE_HISTORY_VERSION, sport, date, series: {}, games: {} };
        if (!file.games || typeof file.games !== 'object') file.games = {};
        const priceStep = priceStepFor(env, bytes);
        const added = foldScan(file, scan, { now, linesOk, priceStep });
        if (!added) return;
        file.updated_utc = new Date(now).toISOString();
        file.fields = FIELDS;
        // The coarsest price step in this day's file (none stored = 3 points).
        file.price_step = prior ? Math.max(prior.price_step ?? COARSE_PRICE_STEP, priceStep) : priceStep;
        guard();
        await writeLineHistory(store, key, file);
        steps += added; files++;
      });
      if (leased?.busy) return done('busy');
    }
    return done('ok');
  } catch {
    return done('unavailable');
  }
}

export const FIELDS = Object.freeze({
  pp: ['time_utc', 'line (null = pulled from the board)', 'exact (1 = the provider’s change time)'],
  gb: ['time_utc', 'goblin lines'], dm: ['time_utc', 'demon lines'],
  bk: ['time_utc', 'line (null = pulled)', 'over_american', 'under_american', 'over_no_vig', 'exact'],
  // Since 2026-12-13: when each book ('bk:<book>' / 'xb:<book>') was last in
  // a read, and the newest read with book lines (the stale check's clock).
  book_seen: ['field:book → time_utc'], book_scan_utc: ['time_utc'],
  // Since 2026-12-09 (book grid): the extra books, kept out of the median,
  // and the model's forecast with the last-10 average at each scan.
  xb: ['time_utc', 'line (null = pulled)', 'over_american', 'under_american', 'over_no_vig', 'exact'],
  md: ['time_utc', 'model_mean', 'last10_avg'],
  // Since 2026-12-11: the pick'em apps' own lines (Sleeper, Dabble,
  // ParlayPlay, DraftKings Pick6), by app; display only.
  pk: PK_FIELDS,
  games: ['time_utc', 'total', 'home_margin', 'home_win_no_vig', 'draw_no_vig'],
  // Since 2026-12-09: each book's own game lines, by game then book.
  game_books: ['time_utc', 'total', 'over_no_vig', 'home_margin (MLB: run line)', 'home_cover_no_vig', 'home_win_no_vig', 'home_ml', 'away_ml', 'draw_ml', 'over_american', 'under_american', 'spread_home_american', 'spread_away_american'],
});

// One book's stored game steps as rows.
export function gameBookSteps(pts) {
  return (pts || []).map((p) => ({ time_utc: p[0], total: p[1], over: p[2], home_margin: p[3], home_cover: p[4], home_win: p[5],
    ml: { home: p[6], away: p[7], ...(p[8] != null ? { draw: p[8] } : {}) },
    ...(p[9] != null || p[10] != null ? { total_prices: { over: p[9] ?? null, under: p[10] ?? null } } : {}),
    ...(p[11] != null || p[12] != null ? { spread_prices: { home: p[11] ?? null, away: p[12] ?? null } } : {}) }));
}

// ---- Reading ---------------------------------------------------------------
const median = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const round1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);

// The changes in a step list: from, to, move and direction at each step.
export function changesOf(pts, at = (p) => p[1]) {
  const out = [];
  let prev;
  for (const p of pts || []) {
    const v = at(p);
    if (prev !== undefined && v !== prev) out.push({ time_utc: p[0], from: prev, to: v, move: isNum(v) && isNum(prev) ? round1(v - prev) : null,
      direction: v == null ? 'pulled' : prev == null ? 'reposted' : v > prev ? 'up' : 'down', ...(p[p.length - 1] === 1 && p.length > 2 ? { exact: true } : {}) });
    prev = v;
  }
  return out;
}

// One series, readable: every step by source, each source's first, latest
// and move, and the books' median at each book step.
export function seriesView(s) {
  if (!s) return null;
  const pp = (s.pp || []).map((p) => ({ time_utc: p[0], line: p[1], ...(p[2] === 1 ? { exact: true } : {}) }));
  const bookSteps = (src) => Object.fromEntries(Object.entries(src || {}).map(([book, pts]) => [book, pts.map((p) => ({ time_utc: p[0], line: p[1], over: p[2], under: p[3], over_no_vig: p[4], ...(p[5] === 1 ? { exact: true } : {}) }))]));
  const books = bookSteps(s.bk);
  // The books' median line and Over chance after each book step.
  const events = Object.entries(s.bk || {}).flatMap(([book, pts]) => pts.map((p) => ({ book, t: p[0], line: p[1], p: p[4] }))).sort((a, b) => a.t.localeCompare(b.t));
  const latest = new Map(), consensus = [];
  for (const e of events) {
    // A pulled book (null line) leaves the median until it posts again.
    if (isNum(e.line)) latest.set(e.book, e); else latest.delete(e.book);
    const row = { time_utc: e.t, line: median([...latest.values()].map((x) => x.line)), over_no_vig: r3(median([...latest.values()].map((x) => x.p))), books: latest.size };
    if (consensus.length && consensus[consensus.length - 1].time_utc === row.time_utc) consensus[consensus.length - 1] = row; else consensus.push(row);
  }
  // first / latest: the first and the newest value (null = pulled now);
  // last_line: the newest value on the board, and the move to it.
  const sum = (list, at = (x) => x.line, round = round1) => {
    const vals = list.filter((x) => at(x) != null);
    if (!vals.length) return null;
    const first = at(vals[0]), last = at(list[list.length - 1]), live = at(vals[vals.length - 1]);
    return { first, first_utc: vals[0].time_utc, latest: last, latest_utc: list[list.length - 1].time_utc, ...(last == null ? { last_line: live, pulled: true } : {}),
      move: isNum(live) && isNum(first) ? round(live - first) : null, steps: Math.max(0, list.length - 1) };
  };
  return {
    prizepicks: pp, goblin: (s.gb || []).map((p) => ({ time_utc: p[0], lines: p[1] })), demon: (s.dm || []).map((p) => ({ time_utc: p[0], lines: p[1] })),
    books, books_median: consensus,
    ...(s.xb ? { extra_books: bookSteps(s.xb) } : {}),
    ...(s.pk ? { pickem_apps: appSteps(s.pk) } : {}),
    ...(s.md ? { model: s.md.map((p) => ({ time_utc: p[0], model_mean: p[1], last10_avg: p[2] })) } : {}),
    summary: { prizepicks: sum(pp), books_median: sum(consensus), books_over_no_vig: sum(consensus, (x) => x.over_no_vig, r3), books: Object.keys(books).length,
      changes: changesOf(s.pp || []).length + Object.values(s.bk || {}).reduce((n, pts) => n + changesOf(pts).length, 0) },
  };
}

export function gameLinesView(pts) {
  return (pts || []).map((p) => ({ time_utc: p[0], total: p[1], home_margin: p[2], ...(isNum(p[3]) ? { home_win: p[3] } : {}), ...(isNum(p[4]) ? { draw: p[4] } : {}) }));
}

// Each player-stat series in a file, filtered, newest-biggest movers first.
export function seriesIn(file, { gameId = null, playerId = null, stat = null } = {}) {
  const out = [];
  for (const [k, s] of Object.entries(file?.series || {})) {
    const [g, p, st] = k.split('|');
    if ((gameId && g !== gameId) || (playerId && p !== playerId) || (stat && st !== stat)) continue;
    out.push({ game_id: g, player_id: p, stat: st, ...seriesView(s) });
  }
  const size = (x) => Math.max(Math.abs(x.summary.prizepicks?.move || 0), Math.abs(x.summary.books_median?.move || 0));
  return out.sort((a, b) => size(b) - size(a) || b.summary.changes - a.summary.changes);
}

// The ET game dates to read for a player: `days` back from tomorrow.
export function recentDates(now, days = 7) {
  const out = [], base = Date.parse(localDate(now, 'America/New_York') + 'T12:00:00Z');
  for (let i = -1; i < Math.max(1, Math.min(14, days)); i++) {
    const d = new Date(base - i * 86400000).toISOString().slice(0, 10);
    if (d >= LINE_HISTORY_START) out.push(d);
  }
  return out;
}

// The page's and the MCP's read: one player's series over recent game days,
// or one game's series and game lines on its day.
export async function lineHistoryView({ store, sport, playerId = null, gameId = null, date = null, days = 7, stat = null, now = Date.now(), limit = 60 }) {
  const dates = date ? [date] : recentDates(now, days);
  const files = await Promise.all(dates.map((d) => loadLineHistory(store, sport, d)));
  const games = [];
  let series = [];
  files.forEach((f, i) => {
    if (!f) return;
    series.push(...seriesIn(f, { gameId, playerId, stat }).map((x) => ({ date: dates[i], ...x })));
    for (const [g, pts] of Object.entries(f.games || {})) if (!gameId || g === gameId) if (gameId || series.some((x) => x.game_id === g)) {
      const gb = f.game_books?.[g];
      games.push({ date: dates[i], game_id: g, lines: gameLinesView(pts), ...(gb ? { by_book: Object.fromEntries(Object.entries(gb).map(([b, p]) => [b, gameBookSteps(p)])) } : {}) });
    }
  });
  const total = series.length;
  series = series.slice(0, limit);
  return { sport, dates, files: files.filter(Boolean).length, updated_utc: files.map((f) => f?.updated_utc).filter(Boolean).sort().pop() || null,
    series_total: total, series, games, since: LINE_HISTORY_START };
}
