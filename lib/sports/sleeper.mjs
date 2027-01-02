// Sleeper (2026-12-10, Owner ask "add the Sleeper API ... make sure it's
// integrated properly"). Sleeper's free, keyless, read-only public API
// (https://api.sleeper.app/v1, docs.sleeper.com) has no betting lines, but
// it carries what moves them:
//
//   players    every player's injury status, body part and note, NFL practice
//              participation, depth-chart position and order, roster status
//              and the time of his latest news (`news_updated`). One file of
//              about 5 MB per sport; Sleeper asks that it be read at most
//              once a day, so it is read once per 20 hours (SLEEPER.playersEveryMs).
//   trending   the players most added and dropped in Sleeper fantasy leagues
//              over the last 24 hours (a crowd-attention signal; Sleeper asks
//              for attribution, SLEEPER_ATTRIBUTION). Read at most once an hour.
//
// From two players reads in a row the job keeps a dated list of `changes`
// (injury status, practice, depth order, team, roster status), and the props
// scan checks each fresh change against the line history (line-history.mjs):
// a PrizePicks or sportsbook line still sitting where it was before the
// news broke is flagged "news before books" (`lags`), for the player himself
// and, when he is ruled out or doubtful, for his teammates in the same game.
// Later scans note whether and when that line moved (`after`), so the record
// says how often and how fast the books catch up.
//
// Context only: nothing here feeds a pick, a rank, the books' median or the
// stale-line flag. Shown on the props board (a tag per pick), the player
// page, the game panel and the MCP (sports_get_player `sleeper`,
// sports_get_slate_news `sleeper`, sports_get_board candidates). NFL and NBA
// only (Sleeper has no MLB or soccer game). Stored in <sport>/sleeper.json.
// No AI, no key. Switch: SPORTS_SLEEPER=0 (Vercel or the Owner Settings
// site switch) stops the reads and hides every view.
import { nbaName } from './nba-market.mjs';
import { teamCode } from './prop-sources.mjs';
import { localDate } from './time.mjs';
import { movedAt } from './line-steps.mjs';

export const SLEEPER_VERSION = 'sleeper-1';
export const SLEEPER_SPORTS = Object.freeze(['nfl', 'nba']);
export const SLEEPER = Object.freeze({
  base: 'https://api.sleeper.app/v1',
  playersEveryMs: 20 * 3600000,
  trendingEveryMs: 50 * 60000,
  lookbackHours: 24,
  trendLimit: 50,
  playersMaxBytes: 24 * 1024 * 1024,
  changeDays: 14,
  // Room for the whole changeDays window (an NFL week alone runs to hundreds).
  maxChanges: 3000,
  recentHours: 48,
  lagHours: 36,
  lagKeepDays: 14,
  maxLags: 400,
  lagsPerScan: 80,
  teammatesPerNews: 24,                            // one player ruled out never takes the whole scan's flags
  // NFL props cover these positions; kickers and defenses are left out.
  nflPositions: ['QB', 'RB', 'WR', 'TE', 'FB'],
});
export const SLEEPER_ATTRIBUTION = 'Injury, practice, depth-chart and trending data: Sleeper (sleeper.com).';
export const SLEEPER_NOTE = 'Context only: Sleeper news and fantasy adds never choose a pick. "News before books" = a PrizePicks or sportsbook line that had not moved since Sleeper’s news time when the scan looked.';
// Reason paragraphs follow their own switch (SPORTS_AI_NOTES).
const sleeperNotesOn = (env = process.env) => String(env?.SPORTS_AI_NOTES ?? '').trim() !== '0';
export const sleeperOn = (env = process.env) => String(env?.SPORTS_SLEEPER ?? '').trim() !== '0';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const text = (v, max = 80) => (v == null || v === '' ? null : String(v).trim().slice(0, max) || null);
const iso = (ms) => new Date(ms).toISOString();
const minuteIso = (ms) => new Date(Math.floor(ms / 60000) * 60000).toISOString().replace(':00.000Z', 'Z');
const NBA_EXTRA = { was: 'wsh', pho: 'phx', bkn: 'bkn', brk: 'bkn' };
export const sleeperTeam = (t, sport) => {
  const raw = String(t || '').trim().toLowerCase();
  if (!raw) return null;
  return sport === 'nba' ? (NBA_EXTRA[raw] || teamCode(raw, sport)) : teamCode(raw, sport);
};

// Injury status severity: listed out or worse = 3+.
const INJ_RANK = { questionable: 1, probable: 0, doubtful: 2, out: 3, ir: 4, pup: 4, sus: 4, suspended: 4, na: 4, cov: 4, dnr: 4, gtd: 1, 'day-to-day': 1, dtd: 1 };
export const injuryRank = (s) => (s == null ? 0 : INJ_RANK[String(s).toLowerCase()] ?? 1);

// One Sleeper player object, slimmed to what the views use.
export function slimPlayer(o, sport) {
  const name = text(o.full_name, 60) || text([o.first_name, o.last_name].filter(Boolean).join(' '), 60);
  if (!name) return null;
  const news = Number(o.news_updated);
  const out = {
    name, team: sleeperTeam(o.team, sport), pos: text(o.position, 6),
    status: text(o.status, 24), inj: text(o.injury_status, 16), part: text(o.injury_body_part, 30), notes: text(o.injury_notes, 120),
    inj_start: text(o.injury_start_date, 10), practice: text(o.practice_participation, 16), practice_desc: text(o.practice_description, 60),
    depth_pos: text(o.depth_chart_position, 6), depth_order: isNum(Number(o.depth_chart_order)) && o.depth_chart_order != null ? Number(o.depth_chart_order) : null,
    news_utc: Number.isFinite(news) && news > 1e12 && news < 4.1e12 ? iso(news) : null,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v != null));
}

// Which Sleeper players to keep: rostered (a team), NFL skill positions.
function keepPlayer(o, sport) {
  if (!o || typeof o !== 'object' || !o.team) return false;
  if (sport !== 'nfl') return true;
  const pos = [o.position, ...(Array.isArray(o.fantasy_positions) ? o.fantasy_positions : [])].map((p) => String(p || '').toUpperCase());
  return pos.some((p) => SLEEPER.nflPositions.includes(p));
}

// Tie Sleeper ids to our player ids: NFL gsis id, then ESPN id, then the
// folded name with the team, then a name only one of our players carries.
export function matchPlayers(raw, players, sport) {
  const ours = Array.isArray(players) ? players : [];
  const byGsis = new Map(), byEspn = new Map(), byNameTeam = new Map(), byName = new Map();
  for (const p of ours) {
    if (!p?.player_id) continue;
    if (p.provider_ids?.gsis) byGsis.set(String(p.provider_ids.gsis).trim().toLowerCase(), p.player_id);
    if (p.provider_ids?.espn) byEspn.set(String(p.provider_ids.espn).trim(), p.player_id);
    const n = nbaName(p.name);
    if (!n) continue;
    if (p.team) byNameTeam.set(n + '|' + p.team, p.player_id);
    byName.set(n, byName.has(n) && byName.get(n) !== p.player_id ? null : p.player_id);
  }
  const kept = {}, used = new Set();
  // with_espn_id, unmatched_rostered and unmatched_sample (2026-12-13): why
  // a join falls short (NBA matched by name only, by_espn 0), for the status
  // record: how many kept Sleeper players carry an ESPN id at all, and up to
  // 15 unmatched players who are on a team.
  const counts = { sleeper_players: 0, kept: 0, matched: 0, by_gsis: 0, by_espn: 0, by_name: 0, unmatched: 0, with_espn_id: 0, unmatched_rostered: 0, unmatched_sample: [] };
  for (const [sid, o] of Object.entries(raw || {})) {
    counts.sleeper_players++;
    if (!keepPlayer(o, sport)) continue;
    const slim = slimPlayer(o, sport);
    if (!slim) continue;
    let pid = null, how = null;
    const gsis = String(o.gsis_id || '').trim().toLowerCase(), espn = String(o.espn_id ?? '').trim();
    if (espn) counts.with_espn_id++;
    if (sport === 'nfl' && gsis && byGsis.has(gsis)) { pid = byGsis.get(gsis); how = 'by_gsis'; }
    else if (espn && byEspn.has(espn)) { pid = byEspn.get(espn); how = 'by_espn'; }
    else {
      const n = nbaName(slim.name);
      if (n && slim.team && byNameTeam.has(n + '|' + slim.team)) { pid = byNameTeam.get(n + '|' + slim.team); how = 'by_name'; }
      else if (n && byName.get(n)) { pid = byName.get(n); how = 'by_name'; }
    }
    if (pid && used.has(pid)) pid = null; // two Sleeper ids on one of ours: keep the first
    if (pid) { used.add(pid); slim.pid = pid; counts.matched++; counts[how]++; }
    else {
      counts.unmatched++;
      if (slim.team) { counts.unmatched_rostered++; if (counts.unmatched_sample.length < 15) counts.unmatched_sample.push(slim.name + ', ' + slim.team); }
    }
    kept[String(sid)] = slim;
    counts.kept++;
  }
  return { players: kept, counts };
}

const CHANGE_FIELDS = [['inj', 'injury'], ['practice', 'practice'], ['depth_order', 'depth'], ['team', 'team'], ['status', 'status']];
// What changed between two players snapshots (same Sleeper id). A player new
// to the file is not a change; a first snapshot makes none.
export function diffPlayers(prior, next, now) {
  const out = [];
  if (!prior || !next) return out;
  for (const [sid, p] of Object.entries(next)) {
    const was = prior[sid];
    if (!was) continue;
    for (const [field, kind] of CHANGE_FIELDS) {
      const a = was[field] ?? null, b = p[field] ?? null;
      if (a === b) continue;
      // Depth: only for a listed position (an unlisted player has no order).
      if (kind === 'depth' && (a == null || b == null) && !p.depth_pos) continue;
      const row = { seen_utc: minuteIso(now), sid, ...(p.pid ? { player_id: p.pid } : {}), name: p.name, team: p.team || null, pos: p.pos || null, kind, from: a, to: b };
      if (p.news_utc && p.news_utc !== was.news_utc) row.news_utc = p.news_utc;
      if (kind === 'injury') { row.worse = injuryRank(b) > injuryRank(a); if (p.part) row.part = p.part; }
      if (kind === 'depth' && p.depth_pos) row.depth_pos = p.depth_pos;
      out.push(row);
    }
  }
  return out;
}

const trendRows = (list) => (Array.isArray(list) ? list : []).map((x) => [String(x?.player_id ?? ''), Number(x?.count)]).filter(([sid, c]) => sid && isNum(c) && c >= 0);

// Read what is due (players file once per 20 hours, trending once per
// 50 minutes) and fold it into the record. Never throws: a failed read keeps
// the prior parts and says so in `reads`.
export async function readSleeper({ sport, prior = null, players = [], fetchJson, now = Date.now(), force = false }) {
  if (!SLEEPER_SPORTS.includes(sport)) return { state: 'skipped', reason: 'sport' };
  const rec = prior && prior.version === SLEEPER_VERSION ? structuredClone(prior) : {
    version: SLEEPER_VERSION, sport, source: 'Sleeper public API (api.sleeper.app)', attribution: SLEEPER_ATTRIBUTION,
    players_read_utc: null, trending_read_utc: null, players: {}, match: null, changes: [], trending: null, lags: [],
  };
  rec.sport = sport;
  const reads = {};
  const due = (at, every) => force || !at || now - Date.parse(at) >= every;
  if (due(rec.players_read_utc, SLEEPER.playersEveryMs)) {
    try {
      const raw = await fetchJson(`${SLEEPER.base}/players/${sport}`, SLEEPER.playersMaxBytes);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length < 50) throw new Error('players file too small');
      const { players: kept, counts } = matchPlayers(raw, players, sport);
      const fresh = diffPlayers(rec.players_read_utc ? rec.players : null, kept, now);
      rec.players = kept; rec.match = counts; rec.players_read_utc = iso(now);
      rec.changes = [...(rec.changes || []), ...fresh];
      reads.players = { state: 'ok', kept: counts.kept, matched: counts.matched, changes: fresh.length };
    } catch (err) { reads.players = { state: 'failed', ...(Number.isInteger(err?.status) ? { http: err.status } : {}) }; }
  }
  if (due(rec.trending_read_utc, SLEEPER.trendingEveryMs)) {
    try {
      const q = `?lookback_hours=${SLEEPER.lookbackHours}&limit=${SLEEPER.trendLimit}`;
      const [add, drop] = await Promise.all([fetchJson(`${SLEEPER.base}/players/${sport}/trending/add${q}`, 1024 * 1024), fetchJson(`${SLEEPER.base}/players/${sport}/trending/drop${q}`, 1024 * 1024)]);
      if (!Array.isArray(add) || !Array.isArray(drop)) throw new Error('trending not a list');
      rec.trending = { read_utc: iso(now), lookback_hours: SLEEPER.lookbackHours, add: trendRows(add), drop: trendRows(drop) };
      rec.trending_read_utc = iso(now);
      reads.trending = { state: 'ok', add: rec.trending.add.length, drop: rec.trending.drop.length };
    } catch (err) { reads.trending = { state: 'failed', ...(Number.isInteger(err?.status) ? { http: err.status } : {}) }; }
  }
  const cut = now - SLEEPER.changeDays * 86400000;
  rec.changes = (rec.changes || []).filter((c) => Date.parse(c.seen_utc) >= cut).slice(-SLEEPER.maxChanges);
  const anyOk = Object.values(reads).some((r) => r.state === 'ok');
  const anyFail = Object.values(reads).some((r) => r.state === 'failed');
  rec.as_of = rec.players_read_utc || rec.trending_read_utc ? [rec.players_read_utc, rec.trending_read_utc].filter(Boolean).sort().pop() : null;
  rec.reads = reads;
  // Nothing stored at all and every read failed: nothing to write.
  const state = !rec.players_read_utc && !rec.trending_read_utc ? 'unavailable' : 'ok';
  return Object.assign(rec, { state, changed: anyOk, partial: anyFail });
}

// ---- News before books (props scan) ----------------------------------------
const lastStep = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);
const median = (xs) => { const s = xs.filter(isNum).sort((a, b) => a - b); if (!s.length) return null; const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
// One series now: PrizePicks line and when it last moved, the books' median
// line and when one of them last really moved (movedAt: a line change or 3
// points of chance, so a one-point drift after the news still counts as a lag).
function seriesNow(s) {
  const pp = lastStep(s?.pp);
  const series = Object.values(s?.bk || {}).filter((pts) => isNum(lastStep(pts)?.[1])), books = series.map(lastStep);
  return {
    pp_line: pp ? pp[1] : undefined, pp_utc: pp ? pp[0] : null,
    books_line: books.length ? median(books.map((b) => b[1])) : null, books_utc: books.length ? series.map((pts) => movedAt(pts)).sort((a, b) => Date.parse(a) - Date.parse(b)).pop() : null, books: books.length,
  };
}

// Flag new lags and update the open ones. `files` maps an ET date to its
// line-history file; `games` are the stored scheduled games ahead.
export function checkNewsBeforeBooks(rec, { files, games, now = Date.now() }) {
  if (!rec || rec.state === 'unavailable') return { flagged: 0, updated: 0, closed: 0 };
  const lags = Array.isArray(rec.lags) ? rec.lags : (rec.lags = []);
  const gameById = new Map((games || []).map((g) => [g.game_id, g]));
  const fileFor = (g) => files.get(localDate(Date.parse(g.start_utc), 'America/New_York'));
  const counts = { flagged: 0, updated: 0, closed: 0 };
  // Open lags: note a later move, close at the start.
  for (const L of lags) {
    if (L.closed) continue;
    const start = Date.parse(L.start_utc);
    const g = gameById.get(L.game_id);
    const s = g ? fileFor(g)?.series?.[L.game_id + '|' + L.player_id + '|' + L.stat] : null;
    if (s) {
      const n = seriesNow(s);
      const after = L.after || {};
      // Times compare as instants (line-history stamps carry seconds, ours do not).
      const flaggedMs = Date.parse(L.flagged_utc);
      if (n.pp_utc && Date.parse(n.pp_utc) > flaggedMs && n.pp_line !== L.pp_line && !after.pp_moved_utc) { after.pp_moved_utc = n.pp_utc; after.pp_line = n.pp_line; if (n.pp_line === null) after.pulled = true; counts.updated++; }
      if (n.books_utc && Date.parse(n.books_utc) > flaggedMs && isNum(n.books_line) && n.books_line !== L.books_line && !after.books_moved_utc) { after.books_moved_utc = n.books_utc; after.books_line = n.books_line; counts.updated++; }
      if (Object.keys(after).length) L.after = after;
    }
    if (!(start > now)) { L.closed = true; counts.closed++; }
  }
  // New: changes seen within lagHours, against lines of games not started.
  const have = new Set(lags.map((L) => L.key));
  // One open flag per line: a second piece of news on a line already flagged
  // (injury and practice in one update) adds nothing.
  const openSeries = new Set(lags.filter((L) => !L.closed).map((L) => L.game_id + '|' + L.player_id + '|' + L.stat));
  const fresh = (rec.changes || []).filter((c) => ['injury', 'practice', 'depth', 'team', 'status'].includes(c.kind) && now - Date.parse(c.seen_utc) <= SLEEPER.lagHours * 3600000);
  const pidTeam = new Map(Object.values(rec.players || {}).filter((p) => p.pid).map((p) => [p.pid, p.team]));
  let added = 0;
  // A player's own news first, so his line carries it rather than a teammate's.
  for (const pass of ['player', 'teammate']) for (const c of fresh) {
    const newsMs = Date.parse(c.news_utc || c.seen_utc);
    const teammates = c.kind === 'injury' && injuryRank(c.to) >= 2 && injuryRank(c.to) > injuryRank(c.from);
    let mates = 0;
    for (const g of games || []) {
      if (!(Date.parse(g.start_utc) > now) || !c.team || (g.home_team !== c.team && g.away_team !== c.team)) continue;
      const file = fileFor(g);
      for (const [k, s] of Object.entries(file?.series || {})) {
        if (added >= SLEEPER.lagsPerScan) break;
        const [gid, pid, stat] = k.split('|');
        if (gid !== g.game_id) continue;
        const own = c.player_id && pid === c.player_id;
        if (pass === 'player' ? !own : (own || !(teammates && pidTeam.get(pid) === c.team) || mates >= SLEEPER.teammatesPerNews)) continue;
        const key = k + '|' + c.sid + '|' + c.kind + '|' + c.seen_utc;
        if (have.has(key) || openSeries.has(k)) continue;
        const n = seriesNow(s);
        if (n.pp_line == null) continue; // not on the board now
        const ppLag = !!n.pp_utc && Date.parse(n.pp_utc) < newsMs;
        const booksLag = n.books > 0 && !!n.books_utc && Date.parse(n.books_utc) < newsMs;
        if (!ppLag && !booksLag) continue;
        lags.push({ key, flagged_utc: minuteIso(now), game_id: g.game_id, start_utc: g.start_utc, player_id: pid, stat, role: own ? 'player' : 'teammate',
          news: { sid: c.sid, ...(c.player_id ? { player_id: c.player_id } : {}), name: c.name, team: c.team, kind: c.kind, from: c.from, to: c.to, news_utc: c.news_utc || null, seen_utc: c.seen_utc },
          pp_line: n.pp_line, pp_set_utc: n.pp_utc, books_line: n.books_line, books_utc: n.books_utc, pp_lag: ppLag, books_lag: booksLag });
        have.add(key); openSeries.add(k); added++; counts.flagged++; if (!own) mates++;
      }
    }
  }
  const cut = now - SLEEPER.lagKeepDays * 86400000;
  rec.lags = lags.filter((L) => Date.parse(L.flagged_utc) >= cut).slice(-SLEEPER.maxLags);
  rec.lag_summary = lagSummary(rec.lags);
  return counts;
}

// How often a flagged line moved later, and how long it took.
export function lagSummary(lags) {
  const list = Array.isArray(lags) ? lags : [];
  const closed = list.filter((L) => L.closed);
  const mins = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000));
  const ppMoves = closed.filter((L) => L.pp_lag && L.after?.pp_moved_utc).map((L) => mins(L.flagged_utc, L.after.pp_moved_utc));
  const ppLagged = closed.filter((L) => L.pp_lag);
  return {
    flagged: list.length, open: list.length - closed.length, closed: closed.length,
    pp_lagged_closed: ppLagged.length, pp_moved_later: ppMoves.length, pp_pulled_later: ppLagged.filter((L) => L.after?.pulled).length,
    pp_never_moved: ppLagged.length - ppMoves.length,
    books_moved_later: closed.filter((L) => L.books_lag && L.after?.books_moved_utc).length,
    median_minutes_to_pp_move: ppMoves.length ? median(ppMoves) : null,
  };
}

// ---- Views -------------------------------------------------------------------
export function playerIndex(rec) {
  const byPid = new Map(), bySid = new Map();
  for (const [sid, p] of Object.entries(rec?.players || {})) { bySid.set(sid, p); if (p.pid) byPid.set(p.pid, { sid, ...p }); }
  return { byPid, bySid };
}
const trendMap = (rec, side) => new Map((rec?.trending?.[side] || []).map(([sid, c]) => [sid, c]));
const recentChanges = (rec, now, hours = SLEEPER.recentHours) => (rec?.changes || []).filter((c) => now - Date.parse(c.seen_utc) <= hours * 3600000);
const fieldsOf = (p) => Object.fromEntries(['team', 'pos', 'status', 'inj', 'part', 'notes', 'inj_start', 'practice', 'practice_desc', 'depth_pos', 'depth_order', 'news_utc'].filter((k) => p?.[k] != null).map((k) => [k, p[k]]));
const lagView = (L) => ({ game_id: L.game_id, start_utc: L.start_utc, player_id: L.player_id, stat: L.stat, role: L.role, news: L.news, flagged_utc: L.flagged_utc,
  pp_line: L.pp_line, pp_set_utc: L.pp_set_utc, books_line: L.books_line, pp_lag: L.pp_lag, books_lag: L.books_lag, ...(L.after ? { after: L.after } : {}), ...(L.closed ? { closed: true } : {}),
  // The props scan's Haiku paragraph on this flag (lib/sports/ai-notes.mjs, 2026-12-10).
  ...(L.ai_note?.text && sleeperNotesOn() ? { ai_note: L.ai_note } : {}) });

// One player: his Sleeper listing, fantasy adds/drops, changes and lags.
export function sleeperPlayer(rec, playerId, { now = Date.now() } = {}) {
  if (!rec || rec.state === 'unavailable' || !playerId) return null;
  const { byPid } = playerIndex(rec);
  const p = byPid.get(playerId);
  if (!p) return { state: 'not_matched', as_of: rec.as_of || null, attribution: SLEEPER_ATTRIBUTION };
  const add = trendMap(rec, 'add').get(p.sid), drop = trendMap(rec, 'drop').get(p.sid);
  const changes = (rec.changes || []).filter((c) => c.sid === p.sid).slice(-10).reverse();
  const lags = (rec.lags || []).filter((L) => L.player_id === playerId && !L.closed).map(lagView);
  return {
    state: 'ok', as_of: rec.as_of || null, players_read_utc: rec.players_read_utc || null, ...fieldsOf(p),
    ...(add != null || drop != null ? { trending: { adds_24h: add ?? 0, drops_24h: drop ?? 0, read_utc: rec.trending?.read_utc || null } } : {}),
    ...(changes.length ? { changes } : {}), ...(lags.length ? { news_before_books: lags } : {}),
    attribution: SLEEPER_ATTRIBUTION,
  };
}

// A short tag for one board pick / MCP candidate (null when nothing to say).
export function sleeperTag(rec, playerId, { gameId = null, stat = null, now = Date.now() } = {}) {
  if (!rec || !playerId) return null;
  const { byPid } = playerIndex(rec);
  const p = byPid.get(playerId);
  if (!p) return null;
  const add = trendMap(rec, 'add').get(p.sid), drop = trendMap(rec, 'drop').get(p.sid);
  const change = recentChanges(rec, now).filter((c) => c.sid === p.sid).pop() || null;
  const lag = (rec.lags || []).find((L) => !L.closed && L.player_id === playerId && (!gameId || L.game_id === gameId) && (!stat || L.stat === stat)) || null;
  const out = {
    ...(p.inj ? { injury: p.inj + (p.part ? ' (' + p.part + ')' : '') } : {}),
    ...(p.practice ? { practice: p.practice } : {}),
    ...(isNum(p.depth_order) && p.depth_pos ? { depth: p.depth_pos + p.depth_order } : {}),
    ...(add ? { adds_24h: add } : {}), ...(drop ? { drops_24h: drop } : {}),
    ...(change ? { change: { kind: change.kind, from: change.from, to: change.to, seen_utc: change.seen_utc, ...(change.news_utc ? { news_utc: change.news_utc } : {}) } } : {}),
    ...(lag ? { news_before_books: { about: lag.news.name, kind: lag.news.kind, to: lag.news.to, pp_lag: lag.pp_lag, books_lag: lag.books_lag, role: lag.role, ...(lag.ai_note?.text && sleeperNotesOn() ? { ai_note: lag.ai_note } : {}) } } : {}),
  };
  return Object.keys(out).length ? out : null;
}

// One game: both teams' listed players, fresh changes, fantasy movers, lags.
export function sleeperGame(rec, game, { now = Date.now(), limit = 12 } = {}) {
  if (!rec || rec.state === 'unavailable' || !game) return null;
  const teams = [game.away_team, game.home_team].filter(Boolean);
  const add = trendMap(rec, 'add'), drop = trendMap(rec, 'drop');
  const listed = {}, movers = [];
  for (const code of teams) listed[code] = [];
  for (const [sid, p] of Object.entries(rec.players || {})) {
    if (!teams.includes(p.team)) continue;
    if (p.inj || (p.practice && p.practice.toLowerCase() !== 'full')) listed[p.team].push({ name: p.name, ...(p.pid ? { player_id: p.pid } : {}), ...fieldsOf(p) });
    if (add.has(sid) || drop.has(sid)) movers.push({ name: p.name, ...(p.pid ? { player_id: p.pid } : {}), team: p.team, pos: p.pos || null, adds_24h: add.get(sid) || 0, drops_24h: drop.get(sid) || 0 });
  }
  for (const code of teams) listed[code] = listed[code].sort((a, b) => injuryRank(b.inj) - injuryRank(a.inj) || a.name.localeCompare(b.name)).slice(0, 25);
  movers.sort((a, b) => (b.adds_24h + b.drops_24h) - (a.adds_24h + a.drops_24h));
  const changes = recentChanges(rec, now).filter((c) => teams.includes(c.team)).slice(-limit).reverse();
  const lags = (rec.lags || []).filter((L) => L.game_id === game.game_id && !L.closed).slice(-limit).map(lagView);
  return { state: 'ok', as_of: rec.as_of || null, players_read_utc: rec.players_read_utc || null, trending_read_utc: rec.trending_read_utc || null,
    listed, changes, trending: movers.slice(0, limit), news_before_books: lags, attribution: SLEEPER_ATTRIBUTION, note: SLEEPER_NOTE };
}

// The record's own summary (MCP, page).
export function sleeperSummary(rec) {
  if (!rec || rec.state === 'unavailable') return null;
  return { as_of: rec.as_of || null, players_read_utc: rec.players_read_utc || null, trending_read_utc: rec.trending_read_utc || null, match: rec.match || null,
    changes_14d: (rec.changes || []).length, lags: rec.lag_summary || lagSummary(rec.lags), attribution: SLEEPER_ATTRIBUTION };
}

// Board: tag every pick; a short block for the page.
export function attachSleeperTags(view, rec, { now = Date.now() } = {}) {
  if (!view || !rec || rec.state === 'unavailable') return 0;
  let n = 0;
  for (const g of view.games || []) {
    for (const list of [g.picks, g.opportunity?.picks, g.candidates].filter(Array.isArray)) {
      for (const p of list) {
        const t = sleeperTag(rec, p.player_id, { gameId: g.game_id, stat: p.stat, now });
        if (t) { p.sleeper = t; n++; }
      }
    }
  }
  view.sleeper = { as_of: rec.as_of || null, tagged: n, open_news_before_books: (rec.lags || []).filter((L) => !L.closed).length, attribution: SLEEPER_ATTRIBUTION, note: SLEEPER_NOTE };
  return n;
}

// A public-log line: counts and states only.
export function sleeperLine(rec, lag = null) {
  if (!rec) return 'sleeper: off';
  if (rec.state !== 'ok') return 'sleeper: ' + rec.state + (rec.reason ? ' (' + rec.reason + ')' : '');
  const r = rec.reads || {};
  const part = (k) => (r[k] ? `${k} ${r[k].state}${r[k].http ? ' (http ' + r[k].http + ')' : ''}` : `${k} not due`);
  const m = rec.match || {};
  return `sleeper: ${part('players')}, ${part('trending')}; ${m.kept ?? 0} kept, ${m.matched ?? 0} matched (${m.by_gsis ?? 0} gsis, ${m.by_espn ?? 0} espn, ${m.by_name ?? 0} name); `
    + `${r.players?.changes ?? 0} new changes, ${(rec.changes || []).length} in 14 days` + (lag ? `; news before books: ${lag.flagged} flagged, ${lag.updated} moved later, ${lag.closed} closed` : '');
}

// The ET game dates a scan's lag check reads: today and tomorrow.
export function lagDates(now) {
  const d0 = localDate(now, 'America/New_York');
  const d1 = localDate(now + 86400000, 'America/New_York');
  return [...new Set([d0, d1])];
}

