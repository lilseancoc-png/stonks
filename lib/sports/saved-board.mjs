// The props scan's saved board (Sports research item 2, 2026-12-22).
//
// Until now every open of a Sports props page rebuilt the whole board on
// Vercel: it read PropLine, ran the model over every line, wrote the line
// history and archive and recorded picks, and the NBA page did it again with
// a forced feed read every 30 seconds to five minutes while it stayed open.
// The scheduled props scan already builds the same board each run, so it now
// saves it (`<sport>/props-board.json`) after it records the picks, and the
// page serves that copy. Only the Owner's "Refresh lines & injuries" button
// builds a new board on the site (as before: it reads the feeds, records
// picks and writes the line history), and that board is saved in turn, so
// the next poll shows it rather than the older scan copy.
//
// The saved copy is served only while it fits the request: the same rule set
// (NBA picker version, NFL book picks, the stale-line, outlier-book, Kalshi
// and line-history switches), the page's time zone (the scan's Pacific
// window, the page's default) and today's date in it, at most 90 minutes
// old, and for NBA no current Owner-entered payout (those are priced per
// Owner, so the board is built live). Anything else builds the board live,
// as before. Each pick keeps its own deadline: an NBA pick needs prices under
// five minutes old, so on an older copy it shows its check time and waits for
// Refresh before it can be added. One read, or one read and one write; no
// request, no AI. Switch: Owner Settings site switch SPORTS_SAVED_BOARD (off
// = every page open builds the board live, as before).
//
// Refresh only (2026-12-24, after the Vercel CPU limit paused the site on Dec
// 17): one NBA build runs for up to a minute of server time, and the scans
// leave gaps of hours at night, midday and on weekends, so the 90-minute limit
// still let an open page build on its own. Now a page or a poll never builds
// a board: `savedBoardForPage` serves the last saved copy with its age, in any
// page zone, while it still covers the page's day (its own today or tomorrow)
// and is under 24 hours old; with none it answers `needs_refresh` and the page
// asks for a press of Refresh, which builds and saves as before. A copy past
// 90 minutes closes every pick on it (`expires_utc`), so nothing priced hours
// ago can be added. The one other live build is the Owner's own payout check.
// Switch: SPORTS_REFRESH_ONLY (off = the 90-minute rule above).
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { nbaSelectiveVersion } from './nba-selection.mjs';
import { resolveTimeZone, localDate, addDays, SPORTS_DEFAULT_TIME_ZONE } from './time.mjs';

export const SAVED_BOARD_VERSION = 'saved-board-1';
export const SAVED_BOARD = Object.freeze({
  // Older than this, the page builds the board live (a missed scan).
  maxAgeMin: 90,
  // How soon the page asks again for a served copy (one store read).
  pollMs: 120000,
  // The zone the boards are saved in: the scan's own window and the page's
  // default. A page set to another zone builds its board live, as before.
  timeZone: SPORTS_DEFAULT_TIME_ZONE,
  // Refresh only: the oldest copy a page still shows.
  pageMaxAgeMin: 24 * 60,
});

export const savedBoardOn = (env = process.env) => String(env?.SPORTS_SAVED_BOARD ?? '').trim() !== '0';

// Pages never build a board on their own (2026-12-24). Needs the saved copy.
export const refreshOnly = (env = process.env) => savedBoardOn(env) && String(env?.SPORTS_REFRESH_ONLY ?? '').trim() !== '0';

const offOf = (env, key) => (String(env?.[key] ?? '').trim() === '0' ? '0' : '1');
// The rules a board was built under. A saved copy is served only when the
// page's rules are the same; a flipped switch builds live until the next scan.
export function boardRules(sport, env = process.env) {
  return [sport,
    sport === 'nba' ? nbaSelectiveVersion(env) : '',
    sport === 'nfl' ? (env?.SPORTS_NFL_BOOK_PICKS === '0' ? 'rank' : 'books') : '',
    ...['SPORTS_STALE_LINE', 'SPORTS_OUTLIER_BOOK', 'SPORTS_KALSHI_PROPS', 'SPORTS_LINE_HISTORY', 'SPORTS_LOW_LINE_SPREAD'].map((k) => k + '=' + offOf(env, k)),
  ].join('|');
}

// The earliest deadline of any pick on the board (games, NBA rebounds and
// assists picks, NBA slates), or null when the board has no pick.
export function picksDeadline(view) {
  const ms = [];
  for (const g of view?.games || []) {
    if (g?.picks?.length && g.expires_utc) ms.push(Date.parse(g.expires_utc));
    if (g?.opportunity?.picks?.length && g.opportunity.expires_utc) ms.push(Date.parse(g.opportunity.expires_utc));
  }
  for (const s of view?.slates || []) if (s?.picks?.length && s.expires_utc) ms.push(Date.parse(s.expires_utc));
  const ok = ms.filter(Number.isFinite);
  return ok.length ? new Date(Math.min(...ok)).toISOString() : null;
}

// The tags the page adds from records that change between scans (Sleeper,
// weather, reason paragraphs): left out of a saved board and added again at
// each serve, so a tag dropped since never lingers.
export function withoutPageTags(body) {
  for (const g of body?.games || []) {
    delete g.weather;
    for (const list of [g.picks, g.opportunity?.picks, g.candidates].filter(Array.isArray)) for (const p of list) { delete p.sleeper; delete p.ai_note; }
  }
  delete body.sleeper; delete body.weather; delete body.saved;
  return body;
}

// The record a scan or a page build writes: the board as the page gets it
// (JSON, so the internal indexes are left out; after the picks and the NBA
// research snapshot are recorded, so each game keeps its snapshot id), the
// recording results, and the rules and zone it was built under.
export function boardRecord(view, { sport, now, env = process.env, tracking = null, researchTracking = null, by = 'scan' }) {
  const body = withoutPageTags(JSON.parse(JSON.stringify(view)));
  if (tracking) body.tracking = { state: tracking.state, ...(tracking.message ? { message: tracking.message } : {}) };
  if (researchTracking && sport === 'nba') body.research_tracking = JSON.parse(JSON.stringify(researchTracking));
  return { version: SAVED_BOARD_VERSION, sport, by: by === 'page' ? 'page' : 'scan', saved_utc: new Date(now).toISOString(), rules: boardRules(sport, env),
    time_zone: body.window?.time_zone || null, today: body.window?.today || null, picks_deadline_utc: picksDeadline(body), view: body };
}

// A plain read (not the shared hour cache): the copy changes every scan.
export async function readSavedBoard(store, sport) {
  if (!store || typeof store.rawGet !== 'function') return null;
  return readSportsJson(store, sportsKey('props-board', { sport }));
}

// Written unless the stored copy is newer (a scan and a Refresh can finish
// out of order; the later build wins).
export async function writeSavedBoard(store, sport, rec) {
  const prior = await readSavedBoard(store, sport).catch(() => null);
  if (prior && Date.parse(prior.saved_utc) > Date.parse(rec.saved_utc)) return { state: 'newer_kept', bytes: 0 };
  await writeSportsJson(store, sportsKey('props-board', { sport }), rec);
  return { state: 'ok', bytes: Buffer.byteLength(JSON.stringify(rec)) };
}

// Whether a board just built may be saved: built in the saved zone and, for
// NBA, with no Owner-entered payout in force (a payout prices that Owner's
// slates, so that board is not everyone's).
export function boardSavable(view, { sport, now, env = process.env, payouts = [] } = {}) {
  if (!savedBoardOn(env) || !view || !Array.isArray(view.games)) return false;
  if (view.window?.time_zone !== SAVED_BOARD.timeZone) return false;
  return !(sport === 'nba' && (payouts || []).some((q) => payoutCurrent(q, now)));
}

// An Owner-entered NBA payout still in force: the board must be built live.
const payoutCurrent = (q, now) => q?.source === 'owner_entered' && Date.parse(q.observed_utc) <= now && Date.parse(q.expires_utc) > now;

// Whether a saved copy may be served for this request, and why not.
export function savedBoardUsable(rec, { sport, now, env = process.env, tz, payouts = [] } = {}) {
  if (!savedBoardOn(env)) return { ok: false, why: 'off' };
  if (!rec || rec.version !== SAVED_BOARD_VERSION || rec.sport !== sport || !rec.view || !Array.isArray(rec.view.games)) return { ok: false, why: 'none' };
  const at = Date.parse(rec.saved_utc);
  if (!Number.isFinite(at) || at > now + 60000) return { ok: false, why: 'none' };
  if (now - at > SAVED_BOARD.maxAgeMin * 60000) return { ok: false, why: 'old' };
  if (rec.rules !== boardRules(sport, env)) return { ok: false, why: 'rules' };
  const zone = resolveTimeZone(tz);
  if (rec.time_zone !== zone || rec.today !== localDate(now, zone)) return { ok: false, why: 'zone' };
  if (sport === 'nba' && (payouts || []).some((q) => payoutCurrent(q, now))) return { ok: false, why: 'payout' };
  return { ok: true, why: null };
}

// Whether the last saved copy may stand in for a build the page must not do
// itself (refreshOnly), and why not. No zone check: each game is matched by id
// and servedBoard renames the days. `payout` is the one case that still builds.
export function savedBoardForPage(rec, { sport, now, env = process.env, tz, payouts = [] } = {}) {
  if (sport === 'nba' && (payouts || []).some((q) => payoutCurrent(q, now))) return { ok: false, why: 'payout' };
  if (!rec || rec.version !== SAVED_BOARD_VERSION || rec.sport !== sport || !rec.view || !Array.isArray(rec.view.games)) return { ok: false, why: 'none' };
  const at = Date.parse(rec.saved_utc);
  if (!Number.isFinite(at) || at > now + 60000) return { ok: false, why: 'none' };
  if (now - at > SAVED_BOARD.pageMaxAgeMin * 60000) return { ok: false, why: 'old' };
  if (rec.rules !== boardRules(sport, env)) return { ok: false, why: 'rules' };
  if (dayShift(rec.view, now, tz) == null) return { ok: false, why: 'day' };
  return { ok: true, why: null };
}

// How far the page's day is past the copy's: 0 same day, 1 the page's today is
// the copy's tomorrow, -1 the reverse; null when the copy misses the page's today.
function dayShift(view, now, tz) {
  const today = view?.window?.today, page = localDate(now, resolveTimeZone(tz));
  if (!today) return null;
  if (page === today) return 0;
  if (page === addDays(today, 1)) return 1;
  return page === addDays(today, -1) ? -1 : null;
}

const NEEDS_REFRESH = Object.freeze({
  none: 'No saved board yet.',
  old: 'The last saved board is over a day old.',
  day: 'There is no saved board for today yet.',
  rules: 'A Sports setting changed since the last saved board.',
});
// The answer when no saved copy fits: no games and no build, in the shape the
// page already reads, so it shows the reason beside the Refresh button.
export function needsRefreshBoard(sport, why, { now }) {
  const next = new Date(now + SAVED_BOARD.pollMs).toISOString();
  const message = (NEEDS_REFRESH[why] || NEEDS_REFRESH.none) + ' The next props scan saves one, or press Refresh lines & injuries to build it now.';
  return { sport, state: 'needs_refresh', why, message, generated_utc: new Date(now).toISOString(), expires_utc: next, refresh_after_utc: next, games: [], slates: [],
    sources: { lines: { state: 'needs_refresh', count: 0, message }, injuries: { state: 'not_read' } } };
}

// The copy as the page gets it: asked for again in two minutes (one store
// read), marked with when the scan saved it and whether its picks have run
// past their own deadlines. Past 90 minutes (refresh only) it is `old`: every
// pick closes at 90 minutes, so the page shows it but adds nothing from it.
// When the page's day is not the copy's (`tz`), the NBA slates move with it.
export function servedBoard(rec, { now, tz }) {
  const at = Date.parse(rec.saved_utc), next = new Date(now + SAVED_BOARD.pollMs).toISOString();
  const deadline = rec.picks_deadline_utc ? Date.parse(rec.picks_deadline_utc) : null;
  const old = now - at > SAVED_BOARD.maxAgeMin * 60000, limit = at + SAVED_BOARD.maxAgeMin * 60000;
  const view = { ...rec.view, expires_utc: next, refresh_after_utc: next,
    saved: { version: SAVED_BOARD_VERSION, by: rec.by === 'page' ? 'page' : 'scan', saved_utc: rec.saved_utc, age_minutes: Math.max(0, Math.round((now - at) / 60000)),
      picks_expired: old || (deadline != null && deadline <= now), ...(old ? { old: true } : {}) } };
  if (old) {
    const closed = (iso) => { const t = Date.parse(iso); return new Date(Number.isFinite(t) ? Math.min(t, limit) : limit).toISOString(); };
    view.games = view.games.map((g) => ({ ...g, expires_utc: closed(g.expires_utc), ...(g.opportunity ? { opportunity: { ...g.opportunity, expires_utc: closed(g.opportunity.expires_utc) } } : {}) }));
    if (Array.isArray(view.slates)) view.slates = view.slates.map((s) => ({ ...s, expires_utc: closed(s.expires_utc) }));
  }
  return tz === undefined ? view : onPageDays(view, { now, tz });
}

// The NBA slates named by the page's days: a board built in the saved zone and
// read from a page where it is already (or still) another day.
export function onPageDays(view, { now, tz }) {
  const shift = dayShift(view, now, tz);
  if (!shift || !Array.isArray(view.slates)) return view;
  const [from, to] = shift === 1 ? ['tomorrow', 'today'] : ['today', 'tomorrow'];
  return { ...view, slates: view.slates.filter((s) => String(s.day).endsWith(from)).map((s) => ({ ...s, day: String(s.day).replace(from, to) })) };
}

// The end of the last Owner payout in force (null with none): a page showing a
// board priced with it looks again only then, so one check is one build.
export function payoutsUntil(payouts, now) {
  const ends = (payouts || []).filter((q) => payoutCurrent(q, now)).map((q) => Date.parse(q.expires_utc));
  return ends.length ? new Date(Math.max(...ends)).toISOString() : null;
}

// One short line for the scan log (counts only).
export function savedBoardLine(sport, rec, w) {
  return `${sport}: saved board ${w?.state || 'unavailable'}; ${rec?.view?.games?.length || 0} games, ${(rec?.view?.games || []).filter((g) => g.picks?.length).length} with picks, ${Math.round((w?.bytes || 0) / 1024)} KB, ${rec?.time_zone || '?'}`;
}
