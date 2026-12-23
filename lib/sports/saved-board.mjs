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
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { nbaSelectiveVersion } from './nba-selection.mjs';
import { resolveTimeZone, localDate, SPORTS_DEFAULT_TIME_ZONE } from './time.mjs';

export const SAVED_BOARD_VERSION = 'saved-board-1';
export const SAVED_BOARD = Object.freeze({
  // Older than this, the page builds the board live (a missed scan).
  maxAgeMin: 90,
  // How soon the page asks again for a served copy (one store read).
  pollMs: 120000,
  // The zone the boards are saved in: the scan's own window and the page's
  // default. A page set to another zone builds its board live, as before.
  timeZone: SPORTS_DEFAULT_TIME_ZONE,
});

export const savedBoardOn = (env = process.env) => String(env?.SPORTS_SAVED_BOARD ?? '').trim() !== '0';

const offOf = (env, key) => (String(env?.[key] ?? '').trim() === '0' ? '0' : '1');
// The rules a board was built under. A saved copy is served only when the
// page's rules are the same; a flipped switch builds live until the next scan.
export function boardRules(sport, env = process.env) {
  return [sport,
    sport === 'nba' ? nbaSelectiveVersion(env) : '',
    sport === 'nfl' ? (env?.SPORTS_NFL_BOOK_PICKS === '0' ? 'rank' : 'books') : '',
    ...['SPORTS_STALE_LINE', 'SPORTS_OUTLIER_BOOK', 'SPORTS_KALSHI_PROPS', 'SPORTS_LINE_HISTORY'].map((k) => k + '=' + offOf(env, k)),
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

// The copy as the page gets it: asked for again in two minutes (one store
// read), marked with when the scan saved it and whether its picks have run
// past their own deadlines.
export function servedBoard(rec, { now }) {
  const at = Date.parse(rec.saved_utc), next = new Date(now + SAVED_BOARD.pollMs).toISOString();
  const deadline = rec.picks_deadline_utc ? Date.parse(rec.picks_deadline_utc) : null;
  return { ...rec.view, expires_utc: next, refresh_after_utc: next,
    saved: { version: SAVED_BOARD_VERSION, by: rec.by === 'page' ? 'page' : 'scan', saved_utc: rec.saved_utc, age_minutes: Math.max(0, Math.round((now - at) / 60000)),
      picks_expired: deadline != null && deadline <= now } };
}

// One short line for the scan log (counts only).
export function savedBoardLine(sport, rec, w) {
  return `${sport}: saved board ${w?.state || 'unavailable'}; ${rec?.view?.games?.length || 0} games, ${(rec?.view?.games || []).filter((g) => g.picks?.length).length} with picks, ${Math.round((w?.bytes || 0) / 1024)} KB, ${rec?.time_zone || '?'}`;
}
