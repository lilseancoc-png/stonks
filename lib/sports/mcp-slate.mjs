// The props scan's saved copy of the heavy Owner Sports MCP answers (MCP
// research item 2, 2026-12-22).
//
// sports_get_board, sports_build_entry, sports_safe_overs, sports_game_day
// and sports_best_bets, and the Sports pages' Props board tab, rebuilt the
// whole slate on Vercel at every call: every stored player-game row of the
// season (the NBA file alone is about 14 MB), the model over every line, a
// game view per game, and the live feed reads. The hourly props scan already
// reads the same feeds, so after its reason paragraphs it builds those
// answers once, with the same code, from its own feed read, and saves them
// (`<sport>/mcp-slate.json`). The tools and the Props board serve that copy.
//
// A copy is served only when it gives what a live build from the scan's feed
// read would give: the same switches, at most 90 minutes old, the default
// arguments it was built with (the board's 36 hours or fewer; a 10-game
// window, 5 overs a game and today's ET date for safe overs and game day;
// today's best bets at the default list sizes), and every game the live
// answer would hold still in the copy. The copy keeps up to 20 games (the
// tools show 14) and, for NBA, NFL and MLB, 37.5 hours (the board shows 36),
// so a game that started since the save leaves no gap; when one would, or a
// best bet's game has started, the call builds live as before. Filters
// (stat, side, team, player, game, sort, limit, offset) apply to the copy as
// they apply to a live build. A call may pass `fresh: true` to build live.
// Every served answer says so (`served_from`, warning SAVED_SLATE).
//
// One store read per call; no feed request and no AI. Switch: Owner Settings
// site switch SPORTS_MCP_SLATE (off = every call builds live, as before; the
// scan stops saving). This module imports nothing from the MCP code: the
// scan hands it the builders (lib/mcp/sports-more-tools.mjs imports it).
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { localDate } from './time.mjs';
import { nbaSelectiveVersion } from './nba-selection.mjs';
import { refreshOnly } from './saved-board.mjs';

export const MCP_SLATE_VERSION = 'mcp-slate-1';
export const MCP_SLATE = Object.freeze({
  // Older than this, the tools build live (a missed scan).
  maxAgeMin: 90,
  // The tools' defaults the copy is built for.
  hours: 36, window: 10, oversPerGame: 5, showGames: 14,
  // Room past them, so a copy up to 90 minutes old still holds every game
  // a live answer would. Soccer keeps 36 hours: the scan reads only the
  // competitions playing within 36 hours.
  roomHours: 1.5, keepGames: 20,
  // The oldest copy the Props board tab still shows (pageSlate).
  pageMaxAgeMin: 24 * 60,
});

export const mcpSlateOn = (env = process.env) => String(env?.SPORTS_MCP_SLATE ?? '').trim() !== '0';

// The switches that change these answers; the scan applies the same Owner
// Settings site switches (its SITE_KEYS), so the two match unless a Vercel
// or GitHub env value pins one. A mismatch builds live until the next scan.
export const MCP_SLATE_RULE_KEYS = Object.freeze([
  'SPORTS_LINE_HISTORY', 'SPORTS_KALSHI_PROPS', 'SPORTS_STALE_LINE', 'SPORTS_NBA_LOOSE_FLOOR', 'SPORTS_NBA_LINEUP_FALLBACK', 'SPORTS_NBA_OFFICIAL_INJURIES',
  'SPORTS_UNDERDOG', 'SPORTS_PICKEM_APPS', 'SPORTS_PM_GAMES', 'SPORTS_PM_PROPS', 'SPORTS_PM_SIGNALS', 'SPORTS_SLEEPER', 'SPORTS_WEATHER', 'SPORTS_BEST_BETS',
  'SPORTS_OUTLIER_BOOK', 'SPORTS_AI_NOTES', 'SPORTS_DISTRIBUTIONS', 'SPORTS_PLAYER_WIDTH', 'SPORTS_LOW_LINE_SPREAD',
  'SPORTS_NFL_QB_STARTS', 'SPORTS_NFL_FILL_IN', 'SPORTS_ROSTERS',
]);
const offOf = (env, key) => (String(env?.[key] ?? '').trim() === '0' ? '0' : '1');
export function slateRules(sport, env = process.env) {
  return [sport,
    // Vercel-only choices the scan never reads (as on the saved board).
    sport === 'nba' ? nbaSelectiveVersion(env) : '',
    sport === 'nfl' ? (env?.SPORTS_NFL_BOOK_PICKS === '0' ? 'rank' : 'books') : '',
    ...MCP_SLATE_RULE_KEYS.map((k) => k.replace(/^SPORTS_/, '') + '=' + offOf(env, k))].join('|');
}

const ET = 'America/New_York';
const ms = (x) => Date.parse(x?.start_utc);
const iso = (t) => new Date(t).toISOString();
// Both teams of a game from its matchup: "bos@gsw" (board, safe overs) or
// "BOS @ GSW" (game day).
const teamsOf = (matchup) => String(matchup || '').split('@').map((s) => s.trim().toLowerCase()).filter(Boolean);
const plain = (x) => JSON.parse(JSON.stringify(x));
// A part is served only when the scan's feeds answered (a failed read is
// tried again live): PrizePicks lines, the injury report, the books' prices
// and game lines and the NBA lineups wherever the part reads them.
const OK_FEED = new Set(['ok', 'not_read', 'nflverse schedule']);
const feedsOk = (src) => src?.lines === 'no_games' || ['lines', 'injuries', 'books', 'game_lines', 'lineups'].every((k) => src?.[k] == null || OK_FEED.has(src[k]));

// The feeds as the builders would read them live, from the scan's one read:
// only the parts a builder asks for (the board does not read the game lines,
// safe overs no book prices), so a copy carries nothing a live read would not.
export function scanSources(sources) {
  return async ({ parts = [] } = {}) => {
    if (!sources) throw new Error('no feed read');
    const has = (p) => parts.includes(p);
    return {
      lines: has('lines') ? sources.lines : { state: 'skipped', lines: [] },
      injuries: has('injuries') ? sources.injuries : { state: 'skipped', reports: [] },
      ...(has('reference') && sources.reference ? { reference: has('game_lines') ? sources.reference : { ...sources.reference, game_lines_state: 'skipped', game_lines: [] } } : {}),
      ...(has('lineups') && sources.lineups ? { lineups: sources.lineups } : {}),
    };
  };
}

// Build the copy (the props scan, after its reason paragraphs). `builders`:
// slateBoard, slateSafeOvers, slateGameDay (lib/mcp/sports-more-tools.mjs),
// bestBetsView (lib/sports/best-bets.mjs), recordLoader (lib/sports/http.mjs).
// A part that fails is left out (its tool builds live); never throws.
export async function buildMcpSlate({ sport, now = Date.now(), store, env = process.env, sources, builders }) {
  const ctx = { now: () => now, sportsStore: store, env, loadPropSources: scanSources(sources) };
  const day = localDate(now, ET);
  const hours = MCP_SLATE.hours + (sport === 'soccer' ? 0 : MCP_SLATE.roomHours);
  const rec = { version: MCP_SLATE_VERSION, sport, saved_utc: iso(now), rules: slateRules(sport, env), day, parts: {} };
  const part = async (name, fn) => {
    try { const v = await fn(); if (v) rec[name] = v; rec.parts[name] = v ? 'ok' : 'none'; } catch { rec.parts[name] = 'failed'; }
  };
  await part('board', async () => {
    const B = await builders.slateBoard(ctx, sport, { hours, maxGames: MCP_SLATE.keepGames });
    const { status, ...body } = B;
    return { hours, ...plain(body), injuries: B.injuries ? plain(B.injuries) : null, next_start_utc: B.next_start_utc || null };
  });
  await part('safe_overs', async () => {
    const S = await builders.slateSafeOvers(ctx, sport, { window: MCP_SLATE.window, maxGames: MCP_SLATE.keepGames });
    const { status, ...body } = S;
    return { ...plain(body), next_start_utc: S.next_start_utc || null };
  });
  await part('game_day', async () => {
    const G = await builders.slateGameDay(ctx, sport, { window: MCP_SLATE.window, oversPerGame: MCP_SLATE.oversPerGame, maxGames: MCP_SLATE.keepGames });
    const { status, ...body } = G;
    return { ...plain(body), next_start_utc: G.next_start_utc || null };
  });
  await part('best_bets', async () => {
    const view = await builders.bestBetsView({ load: builders.recordLoader(store), store, sport, now, env, injuries: sources?.injuries || null });
    if (view?.state !== 'ok') return null;
    return { view: plain(view), starts: Array.isArray(view.starts) ? [...view.starts] : null };
  });
  return rec;
}

// A plain read (not the shared hour cache): the copy changes every scan.
export async function readMcpSlate(store, sport) {
  if (!store || typeof store.rawGet !== 'function') return null;
  return readSportsJson(store, sportsKey('mcp-slate', { sport }));
}

// Written unless the stored copy is newer (two scans can finish out of order).
export async function writeMcpSlate(store, sport, rec) {
  const prior = await readMcpSlate(store, sport).catch(() => null);
  if (prior && Date.parse(prior.saved_utc) > Date.parse(rec.saved_utc)) return { state: 'newer_kept', bytes: 0 };
  const text = JSON.stringify(rec);
  await writeSportsJson(store, sportsKey('mcp-slate', { sport }), rec);
  return { state: 'ok', bytes: Buffer.byteLength(text) };
}

// Whether a copy fits this call at all, and why not.
export function slateUsable(rec, { sport, now, env = process.env, fresh = false, status = null } = {}) {
  if (fresh) return { ok: false, why: 'fresh' };
  if (!mcpSlateOn(env)) return { ok: false, why: 'off' };
  if (!rec || rec.version !== MCP_SLATE_VERSION || rec.sport !== sport) return { ok: false, why: 'none' };
  const at = Date.parse(rec.saved_utc);
  if (!Number.isFinite(at) || at > now + 60000) return { ok: false, why: 'none' };
  if (now - at > MCP_SLATE.maxAgeMin * 60000) return { ok: false, why: 'old' };
  if (rec.rules !== slateRules(sport, env)) return { ok: false, why: 'rules' };
  // The data job rewrote the stored games and models since the save.
  if (Date.parse(status?.last_success_utc) > at) return { ok: false, why: 'records' };
  return { ok: true, why: null };
}

// The saved games a live build would show now (not started, inside the
// window, through the filter, the first `show`), or null when the copy may
// be missing one: fewer than `show` left and a game the copy left out
// (`nextStart`, the first scheduled game after the saved ones) could fall
// inside the window.
export function liveGames(saved, { now, until = Infinity, keep = () => true, show = MCP_SLATE.showGames, nextStart = null }) {
  const left = (saved || []).filter((x) => ms(x) > now && ms(x) < until && keep(x));
  if (left.length >= show) return left.slice(0, show);
  const next = Date.parse(nextStart);
  return Number.isFinite(next) && next < until ? null : left;
}

// What the tools add to a served answer.
export function servedFrom(rec, now) {
  return { source: 'props_scan', saved_utc: rec.saved_utc, age_minutes: Math.max(0, Math.round((now - Date.parse(rec.saved_utc)) / 60000)) };
}
export function savedWarning(rec, now) {
  const s = servedFrom(rec, now);
  return `SAVED_SLATE: built by the hourly props scan at ${s.saved_utc} (${s.age_minutes} min ago) from its own read of the feeds; pass fresh: true to read them live.`;
}

// The board (sports_get_board, sports_build_entry, the Props board tab): the
// shape slateBoard returns, `status` left for the caller to read live.
export function boardFromSlate(rec, { now, hours = MCP_SLATE.hours }) {
  const b = rec?.board;
  if (!b || !Array.isArray(b.games) || !Array.isArray(b.candidates) || !(hours <= MCP_SLATE.hours) || !feedsOk(b.sources)) return null;
  const games = liveGames(b.games, { now, until: now + hours * 3600000, nextStart: b.next_start_utc });
  if (!games) return null;
  const ids = new Set(games.map((x) => x.game_id));
  // No game left: what a live build answers when nothing starts in the window.
  const out = { status: null, games, candidates: b.candidates.filter((c) => ids.has(c.game_id)), stars_missing: (b.stars_missing || []).filter((x) => ids.has(x.game_id)),
    sources: games.length ? b.sources : { lines: 'no_games' } };
  Object.defineProperty(out, 'injuries', { value: games.length ? b.injuries || null : null });
  return out;
}

// The Props board tab without Refresh (2026-12-24): the page never builds the
// slate itself, so it gets the last saved board of the last day with its age,
// even past 90 minutes or a data job run, and without a game the copy missed.
// null = nothing to show (no copy, other rules, a failed feed, or every saved
// game has started while a later one is in the window): the tab asks for
// Refresh lines. Switch: SPORTS_REFRESH_ONLY with SPORTS_MCP_SLATE.
export const pageSlateOn = (env = process.env) => mcpSlateOn(env) && refreshOnly(env);
export async function pageSlate(store, sport, { now, env = process.env, hours = MCP_SLATE.hours }) {
  const rec = await readMcpSlate(store, sport).catch(() => null);
  if (!rec || rec.version !== MCP_SLATE_VERSION || rec.sport !== sport || rec.rules !== slateRules(sport, env)) return null;
  const at = Date.parse(rec.saved_utc), b = rec.board;
  if (!Number.isFinite(at) || at > now + 60000 || now - at > MCP_SLATE.pageMaxAgeMin * 60000) return null;
  if (!b || !Array.isArray(b.games) || !Array.isArray(b.candidates) || !feedsOk(b.sources)) return null;
  const until = now + Math.min(hours, MCP_SLATE.hours) * 3600000, next = Date.parse(b.next_start_utc);
  const games = b.games.filter((x) => ms(x) > now && ms(x) < until).slice(0, MCP_SLATE.showGames);
  if (!games.length && Number.isFinite(next) && next < until) return null;
  const ids = new Set(games.map((x) => x.game_id));
  return { data: { status: null, games, candidates: b.candidates.filter((c) => ids.has(c.game_id)), stars_missing: (b.stars_missing || []).filter((x) => ids.has(x.game_id)), sources: games.length ? b.sources : { lines: 'no_games' } },
    served: servedFrom(rec, now) };
}

// Safe overs (sports_safe_overs) for today with the default window.
export function safeOversFromSlate(rec, { now, date = null, window = MCP_SLATE.window, minHits = null, stats = null, team = null }) {
  const s = rec?.safe_overs;
  const today = localDate(now, ET);
  if (!s || !Array.isArray(s.games) || window !== MCP_SLATE.window || minHits != null || stats != null || s.day !== today || (date && date !== today) || !feedsOk(s.sources)) return null;
  const games = liveGames(s.games, { now, keep: (x) => !team || teamsOf(x.matchup).includes(team), nextStart: s.next_start_utc });
  if (!games) return null;
  return { status: null, day: s.day, games, sources: games.length ? s.sources : { lines: 'no_games', injuries: 'no_games' } };
}

// Game day (sports_game_day) for today with the default window and overs.
export function gameDayFromSlate(rec, { now, date = null, team = null, gameId = null, window = MCP_SLATE.window, minHits = null, oversPerGame = MCP_SLATE.oversPerGame }) {
  const d = rec?.game_day;
  const today = localDate(now, ET);
  if (!d || !Array.isArray(d.games) || window !== MCP_SLATE.window || minHits != null || oversPerGame !== MCP_SLATE.oversPerGame || d.day !== today || (date && date !== today) || !feedsOk(d.sources)) return null;
  const games = liveGames(d.games, { now, keep: (c) => (!team || teamsOf(c.matchup).includes(team)) && (!gameId || c.game_id === gameId), nextStart: d.next_start_utc });
  if (!games) return null;
  // No game left: a live build answers with empty sources.
  return { status: null, day: d.day, games, sources: games.length ? d.sources : {} };
}

// Best bets (sports_best_bets) for today at the default list sizes, while no
// game it ranked has started (a started game drops out and the lists move up).
export function bestBetsFromSlate(rec, { now, date = null, limit = null }) {
  const b = rec?.best_bets;
  const today = localDate(now, ET);
  if (!b?.view || b.view.state !== 'ok' || b.view.injuries !== 'ok' || limit != null || b.view.date !== today || (date && date !== today)) return null;
  const listed = Object.values(b.view.lists || {}).flat();
  const starts = [...(b.starts || []), ...listed.map((x) => x?.start_utc)];
  if (!Array.isArray(b.starts) || starts.some((t) => !(Date.parse(t) > now))) return null;
  return b.view;
}

// One short line for the scan log (counts only).
export function mcpSlateLine(sport, rec, w) {
  const n = (k) => rec?.[k]?.games?.length ?? 0;
  const parts = Object.entries(rec?.parts || {}).filter(([, v]) => v !== 'ok').map(([k, v]) => k + ' ' + v);
  return `${sport}: saved MCP slate ${w?.state || 'unavailable'}; board ${n('board')} games / ${rec?.board?.candidates?.length ?? 0} lines, safe overs ${n('safe_overs')}, game day ${n('game_day')}, best bets ${rec?.best_bets ? 'ok' : 'none'}${parts.length ? ' (' + parts.join(', ') + ')' : ''}, ${Math.round((w?.bytes || 0) / 1024)} KB`;
}
