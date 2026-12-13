// Book grid read (2026-12-09): the grid for a player or a game built from the
// stored line history (lib/sports/line-history.mjs), so the page and the MCP
// read it with no new PropLine request. The hourly props scan and the Owner
// props board write every book's line (`bk`), the extra books (`xb`), the
// model's forecast with the last-10 average (`md`) and each book's game lines
// (`game_books`); here the newest step of each is turned back into the grid
// of lib/sports/book-grid.mjs. Read only, no AI.
import { sportsKey, readSportsJson } from './store.mjs';
import { loadLineHistory, recentDates, LINE_HISTORY_START } from './line-history.mjs';
import { buildBookGrid, gameBookGrid, spreadFor, bookGridOn, BOOK_GRID_VERSION } from './book-grid.mjs';
import { realLinesCheck } from './models.mjs';
import { loadBookAccuracy, bookRecalOn } from './book-accuracy.mjs';
import { appRowsFromSeries } from './pickem-apps.mjs';
import { pmUsFeeRate } from './venue-games.mjs';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);

// The line history's read clocks (sportsbook audit, 2026-12-13): when each
// book was last in a read and the newest read with book lines. Null for a
// file written before 2026-12-13 (then nothing is marked not seen).
export function bookSeenOf(file) {
  const at = file?.book_scan_utc, books = file?.book_seen;
  return typeof at === 'string' && books && typeof books === 'object' ? { at, books } : null;
}

// The newest line of each book (a book whose last step is a pull is left
// out). `seen` (bookSeenOf): a book missing from the newest read with book
// lines is marked `not_seen` with `last_seen_utc`; the grid shows it but
// leaves it out of the consensus. `observed_utc` is the line's last change.
export function latestBookRows(s, seen = null) {
  const rows = [];
  for (const field of ['bk', 'xb']) for (const [book, pts] of Object.entries(s?.[field] || {})) {
    const p = lastOf(pts);
    if (!p || p[1] == null) continue;
    const last = seen ? seen.books[field + ':' + book] : null;
    const notSeen = !!seen && (!last || last < seen.at);
    rows.push({ book, line: p[1], over_price: p[2] ?? null, under_price: p[3] ?? null, over_no_vig: p[4] ?? null, observed_utc: p[0], ...(field === 'xb' ? { extra: true } : {}),
      ...(seen && last ? { last_seen_utc: last } : {}), ...(notSeen ? { not_seen: true } : {}) });
  }
  return rows;
}

// Model context the stored records carry: the stat's validation state and the
// real-lines check (availability and minutes come from sports_get_player).
export function modelContext(model, stat) {
  const ev = model?.evaluation?.[stat];
  return { ...(ev?.status ? { quality: ev.status } : {}), ...(realLinesCheck(ev) ? { real_lines_trailing: true } : {}) };
}

export function gridFromSeries({ s, sport, stat, model, recal = null, seen = null, feeRates = null }) {
  const rows = latestBookRows(s, seen);
  const ppStep = lastOf(s?.pp), md = lastOf(s?.md);
  const pp = ppStep && ppStep[1] != null ? { line: ppStep[1], goblin: lastOf(s?.gb)?.[1] || [], demon: lastOf(s?.dm)?.[1] || [] } : null;
  const center = rows.length ? rows.map((r) => r.line).sort((a, b) => a - b)[rows.length >> 1] : pp?.line ?? md?.[1] ?? null;
  const sd = spreadFor(model, sport, stat, center);
  const ctx = modelContext(model, stat);
  return buildBookGrid({ stat, rows, prizepicks: pp, model: isNum(md?.[1]) ? { mean: md[1], ...(ctx.quality ? { quality: ctx.quality } : {}) } : null,
    last10: isNum(md?.[2]) ? md[2] : null, sd: sd.sd ? sd : null, context: ctx, recal, apps: appRowsFromSeries(s), feeRates });
}

// A game's stored per-book lines as the grid's rows (newest step per book).
export function gameGridFromStored(gb) {
  const by_book = [];
  for (const [book, pts] of Object.entries(gb || {})) {
    const p = lastOf(pts);
    if (!p) continue;
    by_book.push({ book, observed_utc: p[0], total: p[1], over: p[2], home_margin: p[3], home_cover: p[4], home_win: p[5],
      ...(p[6] != null || p[7] != null ? { ml: { home: p[6], away: p[7], ...(p[8] != null ? { draw: p[8] } : {}) } } : {}) });
  }
  return by_book.length ? gameBookGrid({ by_book }) : null;
}

// The read: one player's grids (each stat), one game's grids (every player
// with book lines + the game's book lines), or the day's biggest gaps.
// sort: 'gap' (model vs consensus), 'spread' (books' landing range),
// 'prizepicks' (PrizePicks line vs consensus), 'pickem' (the pick'em app
// line furthest from the consensus).
export async function bookGridView({ store, sport, playerId = null, gameId = null, date = null, stat = null, days = 2, now = Date.now(), env = process.env, limit = 40, sort = 'spread', minBooks = 2 }) {
  if (!bookGridOn(env)) return { sport, state: 'off', message: 'The book grid is switched off (SPORTS_BOOK_GRID).' };
  const dates = date ? [date] : recentDates(now, days).slice(0, Math.max(1, days + 1));
  const [files, model, acc] = await Promise.all([
    Promise.all(dates.map((d) => loadLineHistory(store, sport, d).catch(() => null))),
    readSportsJson(store, sportsKey('model', { sport })).catch(() => null),
    bookRecalOn(env) ? loadBookAccuracy(store, sport) : Promise.resolve(null),
  ]);
  const recalOf = (st) => (acc?.recal?.[st]?.state === 'tested' ? acc.recal[st] : null);
  // Polymarket US's own fee rate from the newest venue read (audit SB-7).
  const pmRate = pmUsFeeRate(await readSportsJson(store, sportsKey('venue-games', { sport })).catch(() => null));
  const feeRates = pmRate != null ? { polymarket_us: pmRate } : null;
  const players = [], games = [];
  files.forEach((f, i) => {
    if (!f) return;
    const seen = bookSeenOf(f);
    for (const [k, s] of Object.entries(f.series || {})) {
      const [g, p, st] = k.split('|');
      if ((gameId && g !== gameId) || (playerId && p !== playerId) || (stat && st !== stat)) continue;
      const grid = gridFromSeries({ s, sport, stat: st, model, recal: recalOf(st), seen, feeRates });
      if ((grid.consensus.books || 0) < minBooks && !playerId && !gameId) continue;
      players.push({ date: dates[i], game_id: g, player_id: p, stat: st, ...grid });
    }
    for (const [g, gb] of Object.entries(f.game_books || {})) {
      if (gameId ? g !== gameId : !(playerId ? players.some((x) => x.game_id === g) : true)) continue;
      const grid = gameGridFromStored(gb);
      if (grid) games.push({ date: dates[i], game_id: g, ...grid });
    }
  });
  const key = { gap: (x) => Math.abs(x.model?.minus_consensus ?? 0), prizepicks: (x) => Math.abs(x.prizepicks?.vs_consensus ?? 0),
    pickem: (x) => Math.max(0, ...(x.pickem_apps || []).map((a) => Math.abs(a.vs_consensus ?? 0))),
    spread: (x) => (x.consensus.range ? x.consensus.range.high - x.consensus.range.low : 0) }[sort] || ((x) => 0);
  players.sort((a, b) => key(b) - key(a) || (b.consensus.books || 0) - (a.consensus.books || 0));
  const total = players.length;
  return { sport, state: 'ok', version: BOOK_GRID_VERSION, dates, files: files.filter(Boolean).length, since: LINE_HISTORY_START,
    updated_utc: files.map((f) => f?.updated_utc).filter(Boolean).sort().pop() || null,
    players_total: total, players: players.slice(0, limit), check_why: players.filter((x) => x.check_why).slice(0, 20).map((x) => ({ game_id: x.game_id, player_id: x.player_id, stat: x.stat, ...x.check_why })),
    games: games.slice(0, gameId ? 5 : 30),
    recal: acc ? 'SPORTS_BOOK_RECAL is on: model.recalibrated_mean shows the tested fix; picks never read it.' : null,
    ...(players.some((x) => x.pickem_outliers) ? { pickem_outliers: players.filter((x) => x.pickem_outliers).slice(0, 20).map((x) => ({ game_id: x.game_id, player_id: x.player_id, stat: x.stat, consensus: x.consensus.landing, prizepicks: x.prizepicks?.line ?? null, apps: x.pickem_outliers })) } : {}),
    note: 'From the line history the hourly scan writes (no new request): each book’s newest main line, the consensus landing spot (median across priced books) and our model’s forecast with the last-10 average at that scan. PrizePicks and the pick’em apps (Sleeper, Dabble, ParlayPlay, DraftKings Pick6: `pickem_apps`) have no bettable price, so they are shown against the consensus only and never counted in it.' };
}
