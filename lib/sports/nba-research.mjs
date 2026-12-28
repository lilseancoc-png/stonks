// Private, bounded pregame evidence. First decision + last 15 snapshots;
// the first explicit paper entry pins its original snapshot too. Raw financial
// data publication, sync-data and the public reader cannot reach this prefix.
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { NBA_ALPHA_VERSION, nbaMarketForProp, nbaPairEstimate, checkNBAPayout, quoteFresh, nbaPicksExpiry } from './nba-market.mjs';
import { lineMatchesGame } from './props.mjs';
import { unpackRows } from './rows.mjs';
import { statValue } from './schema.mjs';
import { isNbaSelectiveVersion } from './nba-selection.mjs';
import { wilsonRange, perPickBreakeven } from './payout.mjs';

// One game's record keeps the full sportsbook and PrizePicks responses for
// that game at its first and latest capture. With ten reference books a busy
// slate's game passed 16 MB / 2 MB on 2026-11-21 (two captures failed as
// game/size-limit), so the ceiling is 32 MB raw / 4 MB packed; that is still
// well under the 24 MB sports-record write ceiling once base64 encoded.
export const MAX_RAW = 32 * 1024 * 1024, MAX_GZIP = 4 * 1024 * 1024;
const MAX_EXPORT = 4 * 1024 * 1024;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status, expose: true }); };
const round = (n) => Number.isFinite(n) ? Math.round(n * 1000000) / 1000000 : null;
// Closing window (2026-11-30). The research capture is dispatched on the hour
// and the :22 / :52 backup cron often starts hours late, so a capture inside
// ten minutes of the tip never happened (0 of 173 games by 2026-11-28). The
// books' closing chance and the last pregame pair now count a capture up to
// two hours before the start, and the summary shows the lead it had.
export const NBA_CLOSE_WINDOW_SECONDS = 2 * 3600;
// The bar a pick needs to pay back a 2-pick power play at 3x (1/sqrt(3)).
// Five- and six-pick flex entries need about 54%; this is the common case.
export const NBA_PLAYABLE_RATE = perPickBreakeven('power', { 2: 3 }, 2);
export function encodeNBAResearch(value, { input = false } = {}) {
  const raw = Buffer.from(JSON.stringify(value)), zipped = gzipSync(raw);
  if (raw.length > (input ? 64 * 1024 * 1024 : MAX_RAW) || zipped.length > (input ? 4 * 1024 * 1024 : MAX_GZIP)) fail(413, 'NBA research record exceeds its size limit. Existing records remain intact.');
  return { encoding: 'gzip-base64', sha256: hash(raw), raw_bytes: raw.length, payload: zipped.toString('base64') };
}
export function decodeNBAResearch(record, { input = false } = {}) {
  if (!record || record.encoding !== 'gzip-base64' || typeof record.payload !== 'string' || !/^[a-f0-9]{64}$/.test(record.sha256)) throw new Error('Invalid NBA research envelope');
  const raw = gunzipSync(Buffer.from(record.payload, 'base64'), { maxOutputLength: input ? 64 * 1024 * 1024 : MAX_RAW });
  if (raw.length !== record.raw_bytes || hash(raw) !== record.sha256) throw new Error('NBA research digest mismatch');
  return JSON.parse(raw.toString('utf8'));
}
function compactPick(p) {
  return { player_id: p.player_id, player_name: p.player_name, team: p.team, opponent: p.opponent, stat: p.stat, side: p.side, threshold: p.threshold,
    market: { state: p.market.state, method: p.market.method, probability: p.market.probability, low: p.market.low, high: p.market.high, book_count: p.market.book_count,
      ...(p.market.movement ? { watch: p.market.movement.watch === true } : {}) },
    model_probability: p.model?.probability ?? null };
}
function matchRaw(events, game) { return (events || []).filter((e) => lineMatchesGame({ start_utc: e.commence_time, home_team: e.home_team, away_team: e.away_team }, game, 'nba')); }
function inputRefs(caseData) { return [...new Set(caseData.points.map((p) => p.input_hash))]; }
async function readCase(store, season, gameId) {
  const record = await readSportsJson(store, sportsKey('nba-research-game', { sport: 'nba', season, gameId }));
  return record ? decodeNBAResearch(record) : null;
}
// Slim captures (2026-12-04, opt-in SPORTS_NBA_SLIM=1): an in-between
// snapshot (not the first, not the latest, not pinned by an issued pick or a
// paper entry) drops its full PrizePicks and sportsbook responses and keeps
// the matched lines, quotes, decisions and picks. Off by default: the raw
// responses stay in R2 until the weekly Mac copy holds them. With the switch
// off, a record still over its limit once every other in-between capture is
// gone gives up raw responses too (slimForRoom), so the new capture is saved.
export const nbaSlimOn = (env = process.env) => /^(1|on|true|yes)$/i.test(String(env?.SPORTS_NBA_SLIM ?? '').trim());
export function slimPoints(points, pinned) {
  let n = 0;
  points.forEach((p, i) => {
    if (i === 0 || i === points.length - 1 || pinned.has(p.snapshot_id) || p.slim) return;
    if (p.prizepicks == null && p.sportsbook == null) return;
    delete p.prizepicks; delete p.sportsbook; p.slim = true; n++;
  });
  return n;
}

// Room for a record that holds only captures it must keep (2026-12-28): the
// in-between pinned captures give up their raw responses first, then the first
// capture, then the newest. Each call frees one step; false = nothing is left.
// The decision, its lines, book prices and picks stay on every capture.
function slimForRoom(points) {
  const raw = (p) => p.prizepicks != null || p.sportsbook != null, last = points.length - 1;
  const step = [points.filter((p, i) => i > 0 && i < last && raw(p)), points.slice(0, last ? 1 : 0).filter(raw), points.slice(-1).filter(raw)].find((x) => x.length);
  for (const p of step || []) { delete p.prizepicks; delete p.sportsbook; p.slim = true; }
  return Boolean(step);
}

export function trimCase(data) {
  const pinned = new Set([data.paper?.snapshot_id, ...[...data.issued, ...(data.issued_opportunity || [])].map((p) => p.snapshot_id)]);
  if (nbaSlimOn()) slimPoints(data.points, pinned);
  while (data.points.length > 16) {
    const remove = data.points.findIndex((p, i) => i > 0 && i < data.points.length - 1 && !pinned.has(p.snapshot_id));
    if (remove < 0) break;
    data.points.splice(remove, 1); data.dropped_intermediate++;
  }
  for (;;) {
    try { if (data.index_head) { data.index_head.retained = data.points.length; data.index_head.input_hashes = inputRefs(data); } return encodeNBAResearch(data); }
    catch (err) {
      if (err.status !== 413) throw err;
      const remove = data.points.findIndex((p, i) => i > 0 && i < data.points.length - 1 && !pinned.has(p.snapshot_id));
      if (remove >= 0) { data.points.splice(remove, 1); data.dropped_intermediate++; }
      else if (!slimForRoom(data.points)) throw err;
    }
  }
}

// A fixed label for why a capture failed, safe for the public workflow log
// (no keys, ids or provider text): which step stopped and what kind of error.
export function researchFailure(step, err) {
  const msg = String(err?.message || '');
  const http = msg.match(/\bHTTP (\d{3})\b/);
  const kind = err?.status === 413 ? 'size-limit'
    : typeof err?.code === 'string' && /^LEASE_[A-Z_]{2,30}$/.test(err.code) ? err.code.toLowerCase().replace(/_/g, '-')
      : /Invalid NBA research index/.test(msg) ? 'bad-index'
        : /Wrong input at content address/.test(msg) ? 'input-mismatch'
          : /Invalid NBA research envelope|digest mismatch/.test(msg) ? 'corrupt-record'
            : http ? 'store-http-' + http[1]
              : ['TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError'].includes(err?.name) ? err.name : 'error';
  return { step, kind };
}

export async function captureNBAResearch({ store, view, now = Date.now(), clock = () => now }) {
  if (view.sport !== 'nba') return null;
  if (store.backend !== 'r2' || typeof store.withLease !== 'function' || !view.research_input) return { state: 'unavailable', failure: { step: 'setup', kind: !view.research_input ? 'no-input' : 'no-lease-store' }, message: 'Complete NBA research could not be recorded.' };
  let added = 0, step = 'input', skipped = 0, tooBig = null;
  try {
    const input = encodeNBAResearch(view.research_input, { input: true }), digest = input.sha256;
    const inputKey = sportsKey('nba-research-input', { sport: 'nba', digest });
    const existing = await readSportsJson(store, inputKey);
    if (!existing) await writeSportsJson(store, inputKey, input);
    else if (decodeNBAResearch(existing, { input: true }) && existing.sha256 !== digest) throw new Error('Wrong input at content address');
    const seasons = [...new Set([...(view.research_input.status?.seasons || []), ...view.games.map((g) => g.season)])].filter(Number.isInteger);
    for (const season of seasons) {
      step = 'lease';
      const lease = await store.withLease('sports-nba-research-' + season, async (guard) => {
        step = 'index';
        const indexKey = sportsKey('nba-research-index', { sport: 'nba', season });
        const priorIndex = await readSportsJson(store, indexKey);
        if (priorIndex && (priorIndex.version !== NBA_ALPHA_VERSION || !priorIndex.games || typeof priorIndex.games !== 'object')) throw new Error('Invalid NBA research index');
        const index = priorIndex || { version: NBA_ALPHA_VERSION, season, games: {} }; let changed = false;
        for (const g of view.games.filter((g) => g.season === season)) {
          step = 'game';
          const captured = clock(), knownStart = Math.min(Date.parse(g.start_utc), ...g.picks.map((p) => Date.parse(p.start_utc)));
          if (!(knownStart > captured) || Date.parse(g.expires_utc || view.expires_utc) <= captured) continue;
          const sources = view.research_sources, game = g.research?.game || g;
          const first = await readCase(store, season, g.game_id);
          const point = { version: NBA_ALPHA_VERSION, game, evaluated_utc: view.generated_utc, captured_utc: new Date(captured).toISOString(),
            expires_utc: g.expires_utc || view.expires_utc, input_hash: digest, sources: { ...view.sources },
            prizepicks: matchRaw(sources.lines.raw_events, game), sportsbook: matchRaw(sources.reference?.raw_events, game),
            offered_lines: [...sources.lines.lines, ...(sources.lines.goblin_lines || [])].filter((l) => lineMatchesGame(l, game, 'nba')),
            quotes: (sources.reference?.quotes || []).filter((q) => lineMatchesGame(q, game, 'nba')),
            injuries: sources.injuries, decisions: g.research?.decisions || [], candidates: g.research?.candidates || [],
            picks: g.picks, pair: g.pair, matchup: g.research?.matchup || null };
          if (isNbaSelectiveVersion(view.rank_version)) {
            const ids = new Set(point.offered_lines.map((line) => line.event_id));
            point.selection_version = view.rank_version;
            point.lineups = sources.lineups ? { ...sources.lineups, teams: (sources.lineups.teams || []).filter((t) => ids.has(t.event_id)) } : null;
            point.opportunity_picks = g.research?.opportunity_picks || [];
          }
          const fingerprint = hash(JSON.stringify({ ...point, captured_utc: null, evaluated_utc: null, expires_utc: null }));
          const last = first?.points.at(-1);
          if (last?.fingerprint === fingerprint && captured - Date.parse(last.captured_utc) < 120000 && Date.parse(last.expires_utc) > captured + 30000 && Date.parse(last.expires_utc) >= Date.parse(point.expires_utc)) {
            g.research_snapshot_id = last.snapshot_id; g.research_expires_utc = last.expires_utc;
            g.paper_pair_saved = Boolean(first.paper);
            g.paper_pair_payout = first.paper?.payout_multiplier ?? null;
            g.expires_utc = new Date(Math.min(Date.parse(g.expires_utc || view.expires_utc), Date.parse(last.expires_utc))).toISOString();
            // Repair an index write interrupted after the game object was saved.
            if (index.games[g.game_id]?.latest_snapshot_id === last.snapshot_id) continue;
          } else {
            point.fingerprint = fingerprint; point.snapshot_id = hash(JSON.stringify(point));
          }
          const data = first || { version: NBA_ALPHA_VERSION, season, game_id: g.game_id, start_utc: g.start_utc, points: [], issued: [], paper: null, dropped_intermediate: 0 };
          if (point.snapshot_id) data.points.push(point);
          const active = data.points.at(-1);
          // Independent prospective NBA cohort: the first issued players stay
          // fixed even when a game already had a legacy prop-record pair.
          if (!data.issued.length || (data.issued[0].selection_version || NBA_ALPHA_VERSION) === view.rank_version)
            for (const p of active.picks) if (data.issued.length < 2 && !data.issued.some((x) => x.player_id === p.player_id || x.team === p.team))
              data.issued.push({ ...p, selection_version: view.rank_version, issued_utc: active.captured_utc, snapshot_id: active.snapshot_id });
          if (point.opportunity_picks?.length) {
            data.issued_opportunity ||= [];
            for (const p of active.opportunity_picks || []) {
              if (data.issued_opportunity.length >= 2 || data.issued_opportunity.some((x) => x.player_id === p.player_id || x.team === p.team) ||
                  nbaPicksExpiry([p], now, { start: game.start_utc }) <= captured) continue;
              data.issued_opportunity.push({ ...p, issued_utc: active.captured_utc, snapshot_id: active.snapshot_id });
            }
          }
          const head = { game_id: g.game_id, start_utc: g.start_utc, latest_snapshot_id: active.snapshot_id, latest_capture_utc: active.captured_utc,
            captures: (index.games[g.game_id]?.captures || 0) + (point.snapshot_id ? 1 : 0), retained: data.points.length, input_hashes: inputRefs(data),
            issued: data.issued.map(compactPick), paper: data.paper ? { ...data.paper, picks: data.paper.picks.map(compactPick) } : null };
          if (point.selection_version || data.issued_opportunity?.length) {
            head.selection_version = data.issued[0]?.selection_version || (data.issued.length ? NBA_ALPHA_VERSION : point.selection_version);
            head.selective_capture = true;
            head.issued_opportunity = (data.issued_opportunity || []).map(compactPick);
          }
          const oldHead = index.games[g.game_id];
          if (oldHead?.closing) head.closing = oldHead.closing;
          if (oldHead?.late) head.late = oldHead.late;
          // The last pregame pair (2026-11-30): the board's pair at the latest
          // capture where both picks had 3+ books, overwritten each capture and
          // frozen at the tip. The first issued pair above never changes.
          if (active.picks?.length === 2 && active.picks.every((p) => p.market?.state === 'supported'))
            head.late = { captured_utc: active.captured_utc, snapshot_id: active.snapshot_id, lead_seconds: (Date.parse(g.start_utc) - Date.parse(active.captured_utc)) / 1000, picks: active.picks.map(compactPick) };
          if (oldHead?.voided_status) { head.voided_status = oldHead.voided_status; head.voided_utc = oldHead.voided_utc; }
          if (['canceled', 'postponed'].includes(game.status)) { head.voided_status = game.status; head.voided_utc ||= new Date(clock()).toISOString(); }
          // Price the ORIGINAL issued thresholds using only this pregame
          // snapshot. A pulled PP selection need not still be offered.
          const closing = data.issued.map((p) => ({ player_id: p.player_id, stat: p.stat, side: p.side, threshold: p.threshold,
            market: nbaMarketForProp(p, active.quotes, Date.parse(active.captured_utc), { historicalThreshold: true }) }));
          if (closing.length === 2 && closing.every((p) => p.market.state === 'supported')) head.closing = { captured_utc: active.captured_utc,
            lead_seconds: (Date.parse(g.start_utc) - Date.parse(active.captured_utc)) / 1000,
            picks: closing.map((p) => ({ ...p, market: { method: p.market.method, probability: p.market.probability, low: p.market.low, high: p.market.high, book_count: p.market.book_count } })) };
          data.index_head = head;
          // A game whose record cannot fit loses this one capture; before
          // 2026-12-28 it also stopped every later game and the index.
          let envelope;
          try { envelope = trimCase(data); }
          catch (err) { if (err.status !== 413) throw err; skipped++; tooBig = researchFailure(step, err); continue; }
          if (!(knownStart > clock()) || Date.parse(g.expires_utc || view.expires_utc) <= clock()) continue;
          guard(); await writeSportsJson(store, sportsKey('nba-research-game', { sport: 'nba', season, gameId: g.game_id }), envelope);
          index.games[g.game_id] = head; changed = true; added += point.snapshot_id ? 1 : 0;
          g.research_snapshot_id = active.snapshot_id; g.research_expires_utc = active.expires_utc;
          g.paper_pair_saved = Boolean(data.paper);
          g.paper_pair_payout = data.paper?.payout_multiplier ?? null;
        }
        // Repair a game-object write whose subsequent index write failed,
        // including the first capture of a game that has since started.
        step = 'close';
        const recentlyStarted = view.research_input.records.flatMap((r) => r.games?.games || []).filter((g) => g.season === season && Date.parse(g.start_utc) <= clock() && clock() - Date.parse(g.start_utc) < 86400000);
        for (const g of recentlyStarted) {
          if (index.games[g.game_id]?.closed_utc) continue;
          const data = await readCase(store, season, g.game_id);
          if (data?.index_head) { index.games[g.game_id] = { ...data.index_head, closed_utc: new Date(clock()).toISOString() }; changed = true; }
        }
        const schedule = new Map(view.research_input.records.flatMap((r) => r.games?.games || []).map((g) => [g.game_id, g]));
        for (const g of Object.values(index.games)) {
          const status = schedule.get(g.game_id)?.status;
          if (!g.voided_status && ['canceled', 'postponed'].includes(status)) { g.voided_status = status; g.voided_utc = new Date(clock()).toISOString(); changed = true; }
          if (!g.closed_utc && Date.parse(g.start_utc) <= clock()) { g.closed_utc = new Date(clock()).toISOString(); changed = true; }
        }
        if (changed) { guard(); await writeSportsJson(store, indexKey, index); }
      });
      if (lease?.busy) return { state: 'busy', added, message: 'NBA evidence recording is busy; refresh before evaluating a pair.' };
    }
    return { state: 'ok', added, ...(skipped ? { skipped, failure: tooBig } : {}), policy: 'First decision and last 15 complete pregame snapshots, bounded by bytes; first saved paper entry is pinned.' };
  } catch (err) { return { state: 'unavailable', added, failure: researchFailure(step, err), message: 'Complete NBA evidence could not be saved. Refresh before evaluating or saving a paper pair.' }; }
}

export async function nbaPairAction({ store, body, now = Date.now(), clock = () => now }) {
  const { season, game_id: gameId, snapshot_id: snapshotId, payout_multiplier: payout, save } = body;
  if (!Number.isInteger(season) || season < 1946 || season > 2100 || typeof gameId !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,95}$/.test(gameId) || typeof snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotId) || typeof save !== 'boolean') fail(400, 'Invalid NBA pair request');
  const evaluate = async (guard) => {
    const data = await readCase(store, season, gameId); if (!data) fail(404, 'No NBA evidence for this game yet');
    const point = data.points.find((p) => p.snapshot_id === snapshotId);
    const current = clock();
    if (!point || Date.parse(point.expires_utc) <= current || !(Date.parse(point.game.start_utc) > current)) fail(409, 'This board expired or changed. Refresh lines before evaluating the pair.');
    const schedule = await readSportsJson(store, sportsKey('games', { sport: 'nba', season })), game = schedule?.games?.find((g) => g.game_id === gameId);
    if (!game || game.status !== 'scheduled' || game.time_tbd || !(Date.parse(game.start_utc) > clock()) || Math.abs(Date.parse(game.start_utc) - Date.parse(point.game.start_utc)) > 600000) fail(409, 'The game status or start time changed. Refresh the board.');
    // Recheck every source at use time, including book-published timestamps.
    const picks = point.picks.map((p) => ({ ...p, market: nbaMarketForProp(p, point.quotes, current) }));
    if (picks.some((p) => !quoteFresh(p.observed_utc, current) || !(Date.parse(p.start_utc) > current))) fail(409, 'The PrizePicks selections expired. Refresh before evaluating or saving.');
    const input = await readSportsJson(store, sportsKey('nba-research-input', { sport: 'nba', digest: point.input_hash }));
    const bundle = decodeNBAResearch(input, { input: true });
    const screen = checkNBAPayout(nbaPairEstimate(picks, bundle.model, current), payout);
    if (!save) return { screen, saved: false };
    if (picks.length !== 2) fail(400, 'A complete opposing-team pair is required to save a paper entry');
    if (data.paper) {
      if (data.paper.snapshot_id !== snapshotId || data.paper.payout_multiplier !== payout) fail(409, 'This game already has a frozen paper pair. Its original picks and payout stay unchanged.');
      const indexKey = sportsKey('nba-research-index', { sport: 'nba', season }), index = await readSportsJson(store, indexKey);
      if (index?.games?.[gameId] && !index.games[gameId].paper) { index.games[gameId].paper = { ...data.paper, picks: data.paper.picks.map(compactPick) }; guard(); await writeSportsJson(store, indexKey, index); }
      return { screen: data.paper.screen, saved: true, entry: data.paper };
    }
    data.paper = { snapshot_id: snapshotId, issued_utc: new Date(current).toISOString(), payout_multiplier: payout, payout_source: 'owner_entered', picks, screen };
    const indexKey = sportsKey('nba-research-index', { sport: 'nba', season }), index = await readSportsJson(store, indexKey);
    if (!index?.games?.[gameId]) fail(409, 'The research index is not ready; refresh before saving.');
    data.index_head.paper = { ...data.paper, picks: picks.map(compactPick) };
    const envelope = trimCase(data);
    if (!(Math.min(Date.parse(point.game.start_utc), Date.parse(game.start_utc)) > clock()) || Date.parse(point.expires_utc) <= clock()) fail(409, 'The pair expired before it could be saved.');
    guard(); await writeSportsJson(store, sportsKey('nba-research-game', { sport: 'nba', season, gameId }), envelope);
    index.games[gameId].paper = { ...data.paper, picks: picks.map(compactPick) };
    guard(); await writeSportsJson(store, indexKey, index);
    return { screen, saved: true, entry: data.paper };
  };
  if (!save) return evaluate(() => {});
  if (store.backend !== 'r2' || !store.withLease) fail(503, 'Private paper recording is unavailable');
  let result;
  const lease = await store.withLease('sports-nba-research-' + season, async (guard) => { result = await evaluate(guard); });
  if (lease?.busy) fail(409, 'NBA evidence is being recorded. Try again shortly.');
  return result;
}

export async function exportNBAResearch({ store, season, gameId, webLimit = true }) {
  const data = await readCase(store, season, gameId); if (!data) fail(404, 'No NBA research for this game');
  const inputs = {};
  for (const digest of inputRefs(data)) inputs[digest] = decodeNBAResearch(await readSportsJson(store, sportsKey('nba-research-input', { sport: 'nba', digest })), { input: true });
  const body = gzipSync(Buffer.from(JSON.stringify({ format: 'nba-research-export-1', research: data, inputs })));
  if (webLimit && body.length > MAX_EXPORT) fail(413, 'This complete research bundle exceeds the web download limit. Use the private research CLI; no fields were discarded.');
  return body;
}

const medianOf = (xs) => { const a = xs.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
const winRate = (w, l) => w + l ? { n: w + l, wins: w, losses: l, win_rate: round(w / (w + l)) } : { n: 0, wins: 0, losses: 0, win_rate: null };
function rateSplit(bucket) { return Object.fromEntries(Object.entries(bucket).sort().map(([k, b]) => [k, winRate(b.wins, b.losses)])); }
// The books' no-margin chance, at the last capture with 3+ books inside the
// window, on each issued pick's ORIGINAL line. Average uses exact prices only;
// "clears" uses the lowest book (conservative) against the 2-pick bar.
function closingChanceSummary(rows, tooEarly) {
  const exact = rows.filter((r) => Number.isFinite(r.probability)), clears = rows.filter((r) => Number.isFinite(r.low) && r.low >= NBA_PLAYABLE_RATE);
  const w = (list) => winRate(list.filter((r) => r.win).length, list.filter((r) => !r.win).length);
  return { n: rows.length, too_early: tooEarly, exact_n: exact.length, average_probability: exact.length ? round(exact.reduce((a, r) => a + r.probability, 0) / exact.length) : null,
    observed: w(rows), clears_breakeven: { ...w(clears), share: rows.length ? round(clears.length / rows.length) : null }, median_lead_seconds: medianOf(rows.map((r) => r.lead)),
    note: 'Books\u2019 no-margin chance on the saved line at the last capture with 3+ books within two hours of the tip. Clears means even the lowest book had it at the 2-pick 3x break-even (57.7%) or higher. Settled picks only.' };
}
function lastPairSummary(late) {
  const settled = late.picks.filter((p) => ['win', 'loss'].includes(p.result)), playable = settled.filter((p) => Number.isFinite(p.low) && p.low >= NBA_PLAYABLE_RATE);
  const w = (list) => winRate(list.filter((p) => p.result === 'win').length, list.filter((p) => p.result === 'loss').length);
  const all = w(settled), lows = late.picks.map((p) => p.low).filter(Number.isFinite);
  return { games: late.leads.length + late.too_early, counted_games: late.leads.length, too_early: late.too_early, ...all,
    win_range: all.n ? wilsonRange(all.wins, all.n) : null, breakeven_verdict: !all.n ? null : wilsonRange(all.wins, all.n).low > NBA_PLAYABLE_RATE ? 'above' : wilsonRange(all.wins, all.n).high < NBA_PLAYABLE_RATE ? 'below' : 'not_proven',
    pushes: late.picks.filter((p) => p.result === 'push').length, voids: late.picks.filter((p) => p.result === 'void').length, pending: late.picks.filter((p) => p.result === 'pending').length,
    resolved_pairs: late.pairs, both_win: late.both, both_win_rate: late.pairs ? round(late.both / late.pairs) : null,
    average_market_low: lows.length ? round(lows.reduce((a, b) => a + b, 0) / lows.length) : null, playable: w(playable), median_lead_seconds: medianOf(late.leads),
    note: 'The board\u2019s pair at the last capture with 3+ books on both picks, within two hours of the tip; saved from 2026-11-30 beside the first issued pair, which never changes. Playable: the lowest book had the pick at 57.7% or higher.' };
}
// NBA box scores list only the players who got on the floor, so a final game
// with his team's rows stored and none for him means he did not play: void.
// Before 2026-12-11 the stored-box flag passed in here was never read, and
// such a pick stayed pending for good.
const teamStored = (index, team) => { if (!team) return index.size > 0; for (const r of index.values()) if (r.team === team) return true; return false; };
function grade(p, index) {
  const row = index.get(p.player_id), actual = row?.played ? statValue(row, p.stat) : null;
  if (row?.played === false || (!row && teamStored(index, p.team))) return 'void';
  return actual == null ? 'pending' : actual === p.threshold ? 'push' : (p.side === 'over' ? actual > p.threshold : actual < p.threshold) ? 'win' : 'loss';
}
export async function nbaResearchSummary({ load, seasons, now = Date.now() }) {
  let captures = 0, games = 0, wins = 0, losses = 0, pushes = 0, voids = 0, pending = 0, pairs = 0, both = 0, brier = 0, calibrated = 0;
  const opportunities = { games: 0, games_with_pick: 0, wins: 0, losses: 0, pending: 0, pushes: 0, voids: 0, pairs: 0, both_win: 0 };
  const clv = [], clvLeads = [], closeRows = [], closeEarly = { n: 0 }, late = { picks: [], pairs: 0, both: 0, leads: [], too_early: 0 };
  const byBook = {}, byWatch = {}, byRules = {};
  const tally = (bucket, key, s) => { const b = bucket[key] || (bucket[key] = { wins: 0, losses: 0 }); if (s === 'win') b.wins++; else if (s === 'loss') b.losses++; };
  const paper = { saved: 0, resolved: 0, wins: 0, units_returned: 0, excluded_push_void: 0, pending: 0 }, bins = new Map(), recent = [], screenGroups = {};
  for (const season of seasons) {
    const [ix, box, schedule] = await Promise.all([load('nba-research-index', { sport: 'nba', season }), load('player-games', { sport: 'nba', season }), load('games', { sport: 'nba', season })]);
    const rows = unpackRows(box), byGame = new Map(), statuses = new Map((schedule?.games || []).map((g) => [g.game_id, g.status]));
    for (const r of rows) { const m = byGame.get(r.game_id) || new Map(); m.set(r.player_id, r); byGame.set(r.game_id, m); }
    for (const head of Object.values(ix?.games || {})) {
      games++; captures += head.captures;
      const recentEntry = { game_id: head.game_id, season, start_utc: head.start_utc }; recent.push(recentEntry);
      const final = statuses.get(head.game_id) === 'final', canceled = Boolean(head.voided_status) || ['canceled', 'postponed'].includes(statuses.get(head.game_id)), stats = byGame.get(head.game_id) || new Map();
      if (head.selective_capture && final && !canceled) opportunities.games++;
      if (head.issued_opportunity?.length) {
        if (final && !canceled) opportunities.games_with_pick++;
        const outcomes = head.issued_opportunity.map((p) => canceled ? 'void' : final ? grade(p, stats) : 'pending');
        for (const result of outcomes) opportunities[{ win: 'wins', loss: 'losses', pending: 'pending', push: 'pushes', void: 'voids' }[result]]++;
        if (outcomes.length === 2 && outcomes.every((s) => s === 'win' || s === 'loss')) {
          opportunities.pairs++;
          if (outcomes.every((s) => s === 'win')) opportunities.both_win++;
        }
      }
      const grades = (head.issued || []).map((p) => canceled ? 'void' : final ? grade(p, stats) : 'pending');
      grades.forEach((s) => { if (s === 'win') wins++; else if (s === 'loss') losses++; else if (s === 'push') pushes++; else if (s === 'void') voids++; else pending++; });
      if (grades.length) {
        const r = byRules[head.selection_version || NBA_ALPHA_VERSION] ||= { games: 0, wins: 0, losses: 0, pushes: 0, voids: 0, pending: 0 };
        r.games++; grades.forEach((s) => { r[{ win: 'wins', loss: 'losses', push: 'pushes', void: 'voids' }[s] || 'pending']++; });
      }
      if (grades.length === 2 && grades.every((s) => ['win', 'loss'].includes(s))) { pairs++; if (grades.every((s) => s === 'win')) both++; }
      (head.issued || []).forEach((p, i) => {
        // Splits on what was known when the pick was issued (stored on every
        // issued pick since the cohort began, so they cover the whole record).
        tally(byBook, p.market.state === 'supported' ? 'books_3_plus' : p.market.state === 'thin' ? 'books_1_2' : 'no_book_price', grades[i]);
        if (p.market.state === 'supported' && typeof p.market.watch === 'boolean') tally(byWatch, p.market.watch ? 'watch' : 'no_watch', grades[i]);
        if (['win', 'loss'].includes(grades[i]) && p.market.state === 'supported' && p.market.method === 'exact' && Number.isFinite(p.market.probability)) {
          const predicted = p.market.probability, y = grades[i] === 'win' ? 1 : 0; brier += (predicted - y) ** 2; calibrated++;
          const key = Math.min(9, Math.floor(predicted * 10)), b = bins.get(key) || { n: 0, predicted: 0, wins: 0 }; b.n++; b.predicted += predicted; b.wins += y; bins.set(key, b);
        }
        const close = head.closing?.picks.find((q) => q.player_id === p.player_id && q.stat === p.stat && q.side === p.side && q.threshold === p.threshold);
        const inWindow = head.closing?.lead_seconds >= 0 && head.closing.lead_seconds <= NBA_CLOSE_WINDOW_SECONDS;
        if (!canceled && Date.parse(head.start_utc) <= now && inWindow && close && p.market.state === 'supported' && p.market.method === 'exact' && close.market.method === 'exact' && p.market.probability != null && close.market.probability != null) { clv.push(close.market.probability - p.market.probability); clvLeads.push(head.closing.lead_seconds); }
        // The books' closing chance on the saved line (2026-11-30): needs no
        // book price at issue, so it scores picks issued before books posted.
        if (!canceled && Date.parse(head.start_utc) <= now && close && ['win', 'loss'].includes(grades[i])) {
          if (!inWindow) closeEarly.n++;
          else closeRows.push({ probability: close.market.method === 'exact' ? close.market.probability : null, low: close.market.low, lead: head.closing.lead_seconds, win: grades[i] === 'win' });
        }
      });
      // The last pregame pair, counted once the game has started. A pair
      // captured more than the window before the tip is not a tip-time pick.
      if (head.late && Date.parse(head.start_utc) <= now) {
        if (!(head.late.lead_seconds >= 0 && head.late.lead_seconds <= NBA_CLOSE_WINDOW_SECONDS)) late.too_early++;
        else {
          const lg = head.late.picks.map((p) => canceled ? 'void' : final ? grade(p, stats) : 'pending');
          late.leads.push(head.late.lead_seconds);
          head.late.picks.forEach((p, i) => late.picks.push({ result: lg[i], low: p.market.low, probability: p.market.probability, watch: p.market.watch }));
          if (lg.length === 2 && lg.every((s) => ['win', 'loss'].includes(s))) { late.pairs++; if (lg.every((s) => s === 'win')) late.both++; }
        }
      }
      if (head.paper) {
        paper.saved++;
        const group = screenGroups[head.paper.screen.state] || (screenGroups[head.paper.screen.state] = { saved: 0, resolved: 0, wins: 0, returned: 0 }); group.saved++;
        const results = head.paper.picks.map((p) => canceled ? 'void' : final ? grade(p, stats) : 'pending');
        recentEntry.paper = { payout: head.paper.payout_multiplier, players: head.paper.picks.map((p) => p.player_name), result: results.some((s) => ['push', 'void'].includes(s)) ? 'excluded' : results.every((s) => s === 'win') ? 'win' : results.every((s) => ['win', 'loss'].includes(s)) ? 'loss' : 'pending' };
        if (results.some((s) => ['push', 'void'].includes(s))) paper.excluded_push_void++;
        else if (results.length === 2 && results.every((s) => ['win', 'loss'].includes(s))) { paper.resolved++; group.resolved++; if (results.every((s) => s === 'win')) { paper.wins++; group.wins++; group.returned += head.paper.payout_multiplier; paper.units_returned += head.paper.payout_multiplier; } }
        else paper.pending++;
      }
    }
  }
  return { version: NBA_ALPHA_VERSION, games, captures, wins, losses, pushes, voids, pending, hit_rate: round(wins / (wins + losses)), resolved_pairs: pairs, both_win: both,
    both_win_rate: round(both / pairs), calibration: { n: calibrated, brier: round(brier / calibrated), bins: [...bins].sort((a, b) => a[0] - b[0]).map(([key, b]) => ({ bin: key * 10, n: b.n, predicted: round(b.predicted / b.n), observed: round(b.wins / b.n), status: b.n >= 30 ? 'descriptive' : 'insufficient_sample' })) },
    closing_value: { n: clv.length, average_probability_change: round(clv.reduce((a, b) => a + b, 0) / clv.length), positive: clv.filter((v) => v > 0).length, median_lead_seconds: medianOf(clvLeads),
      note: 'Original threshold, last supported pregame capture within two hours of the tip (ten minutes before 2026-11-30, which no capture met); needs an exact book price at issue too. Indicative CLV, not proof of profit.' },
    closing_chance: closingChanceSummary(closeRows, closeEarly.n),
    last_pregame_pair: lastPairSummary(late),
    issued_by_book_price: rateSplit(byBook),
    issued_by_reprice_watch: rateSplit(byWatch),
    playable_rate: round(NBA_PLAYABLE_RATE),
    paper: { ...paper, units_returned: round(paper.units_returned), net_units: round(paper.units_returned - paper.resolved), roi: round((paper.units_returned - paper.resolved) / paper.resolved) },
    paper_by_screen: Object.fromEntries(Object.entries(screenGroups).map(([k, s]) => [k, { ...s, net_units: round(s.returned - s.resolved), roi: round((s.returned - s.resolved) / s.resolved) }])),
    opportunities: { ...opportunities, hit_rate: round(opportunities.wins / (opportunities.wins + opportunities.losses)),
      win_range: opportunities.wins + opportunities.losses ? wilsonRange(opportunities.wins, opportunities.wins + opportunities.losses) : null },
    // The rule set each game's first captured pair was issued under (2026-12-13).
    issued_by_rules: byRules,
    // Why this differs from the prop record's totals (2026-12-13 audit: 181-153
    // with 11 voids here, 183-149 with 9 in the record on 2026-12-13).
    cohort: 'Research cohort: the first pair the NBA research collector captured per game under the nba-market rules (from 2026-11-13), saved under its own lease before the prop record and graded here. It is not the prop record: the record also holds the earlier props-rank picks, and its own write re-checks that each line and its analysis are still fresh (and is skipped on a scan whose book feed failed), so a game can have a pair here and another pair, or none, in the record. Canceled or postponed games seen by the collector are voids here.',
    recent_games: recent.sort((a, b) => b.start_utc.localeCompare(a.start_utc)).slice(0, 30),
    note: 'New prospective NBA cohort. First issued props and first explicit paper pair remain fixed. Payouts are owner-entered. Push/void paper pairs are excluded from ROI; no operator-specific settlement is invented.' };
}
