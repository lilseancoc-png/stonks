// Final PropLine player tracking, reduced to the counts the prop picker uses.
import { fetchJson, teamCode } from './prop-sources.mjs';
import { localDate } from './time.mjs';
import { lineChances } from './models.mjs';
import { NBA_OPPORTUNITY_STATS } from './nba-selection.mjs';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';

const NBA = 'https://api.prop-line.com/v1/sports/basketball_nba/';
const TRACKED = ['minutes', 'reb_chances', 'rebounds', 'potential_assists', 'assists'];
const DAY = 86400000;
const WINDOW_DAYS = 28;
// Games are kept a year past the 28-day read window so the stat model's
// check can test the tracking numbers (nbaTrackingInputs); the props picker
// still reads only the last 28 days (indexNBATracking).
const KEEP_DAYS = 400;
const SCAN_LIMIT = 180;
const TRACKING_VERSION = 'nba-tracking-1';

function gameTracking(body, game) {
  if (body?.status !== 'final' || String(body.id) !== String(game.id) || Date.parse(body.commence_time) !== Date.parse(game.commence_time) ||
      body.home_team !== game.home_team || body.away_team !== game.away_team || !Array.isArray(body.stats)) return [];
  const players = new Map();
  for (const row of body.stats) {
    const key = String(row.player_id ?? '');
    if (!/^nba:\d+$/.test(key) || !row.team_abbr || !TRACKED.includes(row.stat_type) ||
        !Number.isFinite(row.stat_value) || row.stat_value < 0) continue;
    const team = teamCode(row.team_abbr, 'nba');
    const player = players.get(key) || { team, stats: {} };
    const old = player.stats[row.stat_type];
    if (player.team !== team || old != null && old !== row.stat_value) player.conflict = true;
    player.stats[row.stat_type] = row.stat_value;
    players.set(key, player);
  }
  const rows = [...players].filter(([, p]) => !p.conflict && p.stats.minutes > 0);
  const teams = [...new Set(rows.map(([, p]) => p.team))];
  if (teams.length !== 2 || teams.some((team) => rows.filter(([, p]) => p.team === team).length < 5)) return [];
  return rows.filter(([, p]) => p.stats.reb_chances != null || p.stats.potential_assists != null)
    .map(([id, { team, stats }]) => [id, team, teams.find((t) => t !== team), ...TRACKED.map((s) => stats[s] ?? null)]);
}

export async function refreshNBATracking({ store, apiKey, now = Date.now(), fetchImpl = fetch, dryRun = false, limit = SCAN_LIMIT,
  wait = () => new Promise((resolve) => setTimeout(resolve, 1000)) }) {
  if (!apiKey) return { state: 'not_configured', games: 0 };
  const key = sportsKey('nba-tracking', { sport: 'nba' });
  const readRecord = async () => {
    const record = await readSportsJson(store, key);
    if (record && (record.version !== TRACKING_VERSION || !record.games)) throw new Error('Invalid NBA tracking record');
    return record?.games || {};
  };
  const minStart = now - WINDOW_DAYS * DAY;
  const prior = await readRecord();
  const read = (path) => fetchJson(NBA + path, { 'X-API-Key': apiKey }, fetchImpl);
  const scores = await read('scores?days_from=' + WINDOW_DAYS);
  if (!Array.isArray(scores)) throw new Error('Unexpected NBA scores response');
  const candidates = new Map();
  for (const game of scores) {
    const id = String(game.id ?? ''), start = Date.parse(game.commence_time);
    const old = prior[id], age = now - (Date.parse(old?.tried_utc) || 0);
    if (!/^\d+$/.test(id) || game.status !== 'final' || !(start >= minStart && start < now)) continue;
    if (!old || (now - start < 3 * DAY && !old.complete && age >= 6 * 3600000)) candidates.set(id, game);
  }
  const pending = [...candidates].sort(([, a], [, b]) => b.commence_time.localeCompare(a.commence_time)).slice(0, limit);
  const checked = {};
  let errors = 0;
  for (let i = 0; i < pending.length; i += 4) {
    const results = await Promise.allSettled(pending.slice(i, i + 4).map(async ([id, game]) => {
      const body = await read('events/' + id + '/stats');
      if (body?.status !== 'final') return;
      const rows = gameTracking(body, game);
      const complete = rows.filter((r) => r[4] != null && r[6] != null).length >= 10;
      checked[id] = { start_utc: game.commence_time, tried_utc: new Date(now).toISOString(), complete, rows };
    }));
    errors += results.filter((r) => r.status === 'rejected').length;
    if (results.some((r) => r.status === 'rejected' && r.reason?.status === 429)) break;
    if (i + 4 < pending.length) await wait();
  }
  const merge = (existing) => {
    const games = Object.fromEntries(Object.entries(existing).filter(([, g]) => Date.parse(g.start_utc) >= now - KEEP_DAYS * DAY));
    for (const [id, fresh] of Object.entries(checked)) {
      const old = games[id];
      if (old?.tried_utc > fresh.tried_utc) continue;
      const rows = old?.rows || [];
      const filled = (list) => list.reduce((n, r) => n + Number(r[4] != null) + Number(r[6] != null), 0);
      games[id] = { ...fresh, complete: fresh.complete || Boolean(old?.complete),
        rows: filled(fresh.rows) >= filled(rows) ? fresh.rows : rows };
    }
    return games;
  };
  const summary = (games) => ({ state: 'ok', games: Object.values(games).filter((g) => g.rows.length > 0).length,
    recent_games: Object.values(games).filter((g) => g.rows.length > 0 && Date.parse(g.start_utc) >= minStart).length,
    completed: Object.values(checked).filter((g) => g.complete).length, errors });
  if (dryRun) return summary(merge(prior));
  // Acquire the lease after provider reads. A slow bootstrap never holds the
  // lease across network calls, and concurrent refreshes merge both results.
  const write = await store.withLease('sports-nba-tracking', async (guard) => {
    const games = merge(await readRecord());
    guard();
    await writeSportsJson(store, key, { version: TRACKING_VERSION, games });
    return summary(games);
  });
  return write.busy ? { state: 'busy' } : write.result;
}

export function indexNBATracking(data, now) {
  const index = new Map();
  if (data?.version !== TRACKING_VERSION || !data.games) return index;
  for (const game of Object.values(data.games)) {
    const start = Date.parse(game.start_utc);
    if (!(start < now && now - start <= WINDOW_DAYS * DAY)) continue;
    const date = localDate(start, 'America/New_York');
    for (const row of game.rows || []) {
      const key = [date, row[0], row[1], row[2]].join('|');
      index.set(key, index.has(key) ? null : row);
    }
  }
  return index;
}

export function nbaOpportunityForecast({ line, index, history, model, role, starting }) {
  if (!NBA_OPPORTUNITY_STATS.includes(line.stat) || typeof starting !== 'boolean' || !(role?.projected_minutes > 0)) return null;
  const spread = model?.context?.spread?.[line.stat];
  if (!Number.isFinite(spread?.a) || !Number.isFinite(spread?.b) || !line.provider_player_id) return null;
  const statIndex = line.stat === 'rebounds' ? 4 : 6;
  const samples = history.filter((r) => r.played && r.starter === starting).slice(0, 20).flatMap((r) => {
    const row = index.get([r.date, line.provider_player_id, r.team, r.opponent].join('|'));
    if (!row || Math.abs(row[3] - r.minutes) > 2 || row[statIndex] == null || row[statIndex + 1] == null ||
        row[statIndex + 1] > row[statIndex]) return [];
    return [{ game_id: r.game_id, minutes: row[3], opportunities: row[statIndex], converted: row[statIndex + 1] }];
  });
  if (samples.length < 5) return null;
  const total = (list, field) => list.reduce((sum, row) => sum + row[field], 0);
  const chances = total(samples, 'opportunities');
  if (chances < 15) return null;
  const recent = samples.slice(0, 5);
  const recentRate = total(recent, 'opportunities') / total(recent, 'minutes');
  const without = samples.filter((r) => role.absence_game_ids?.includes(r.game_id));
  const absenceWeight = without.length >= 3 ? without.length / (without.length + 10) : 0;
  const rate = absenceWeight ? recentRate * (1 - absenceWeight) +
    total(without, 'opportunities') / total(without, 'minutes') * absenceWeight : recentRate;
  const conversion = total(samples, 'converted') / chances;
  const mean = rate * role.projected_minutes * conversion;
  const chance = (minutesFactor) => lineChances(mean * minutesFactor, spread, line.side, line.threshold).win;
  return {
    source: 'PropLine tracking', games: samples.length, absence_games: without.length,
    opportunities_per_minute: rate, conversion, projected_minutes: role.projected_minutes, mean,
    probability: chance(1), stressed_probability: Math.min(chance(0.9), chance(1), chance(1.1)),
  };
}

// Research inputs for the stat model's check (2026-12-03): PropLine's
// rebound chances and potential assists, joined to the stored box-score rows
// by date, team, opponent, minutes within a minute and the same rebounds and
// assists (the tracking rows carry NBA.com ids, the stored rows ESPN ids).
//   track_reb  his rebound chances per minute over his last 10 tracked games
//              times his conversion over all of them, against his rebounds
//              per minute over the same games, less one (chances he did not
//              turn into rebounds yet)
//   track_ast  the same for potential assists and assists
// Each needs 5+ tracked games with 15+ chances. Research only: reported in
// the model check (`research_only`, `would_apply`), never served.
export const TRACKING_FACTORS = Object.freeze({ track_reb: Object.freeze(['rebounds']), track_ast: Object.freeze(['assists']) });
export function joinNBATracking(rows, data) {
  const byKey = new Map();
  if (data?.version !== TRACKING_VERSION || !data.games) return new Map();
  for (const game of Object.values(data.games)) {
    const start = Date.parse(game.start_utc);
    if (!Number.isFinite(start)) continue;
    const date = localDate(start, 'America/New_York');
    for (const row of game.rows || []) {
      const key = date + '|' + row[1] + '|' + row[2];
      const list = byKey.get(key) || [];
      list.push(row);
      byKey.set(key, list);
    }
  }
  const out = new Map();
  for (const r of rows || []) {
    if (!r?.played || !(r.minutes > 0)) continue;
    const list = byKey.get(r.date + '|' + r.team + '|' + r.opponent);
    if (!list) continue;
    const hits = list.filter((t) => Math.abs(t[3] - r.minutes) <= 1 && t[5] === r.stats?.rebounds && t[7] === r.stats?.assists);
    if (hits.length === 1) out.set(r.player_id + '|' + r.game_id, { minutes: r.minutes, reb_chances: hits[0][4], rebounds: hits[0][5], potential_assists: hits[0][6], assists: hits[0][7] });
  }
  return out;
}
// Every row's inputs from his earlier tracked games only (rows of one day
// never see each other).
export function nbaTrackingInputs(rows, data) {
  const tracked = joinNBATracking(rows, data);
  const out = new Map();
  if (!tracked.size) return out;
  const sorted = (rows || []).filter((r) => r?.date && r.player_id).slice().sort((a, b) => a.date.localeCompare(b.date));
  const hist = new Map();
  const z = (list, chance, made) => {
    const use = list.filter((t) => t[chance] != null && t[made] != null && t[made] <= t[chance]).slice(-10);
    if (use.length < 5) return null;
    const ch = use.reduce((a, t) => a + t[chance], 0), mk = use.reduce((a, t) => a + t[made], 0), mins = use.reduce((a, t) => a + t.minutes, 0);
    if (ch < 15 || !(mk > 0) || !(mins > 0)) return null;
    // chances per minute x conversion = made per minute; the gap is how far
    // his recent chances run ahead of what he converted.
    const allCh = list.reduce((a, t) => a + (t[chance] ?? 0), 0), allMk = list.reduce((a, t) => a + (t[chance] != null ? t[made] ?? 0 : 0), 0);
    const conv = allCh > 0 ? allMk / allCh : mk / ch;
    const v = (ch / mins) * conv / (mk / mins) - 1;
    return [Math.round(Math.max(-0.5, Math.min(0.5, v)) * 1000) / 1000];
  };
  let i = 0;
  while (i < sorted.length) {
    const date = sorted[i].date, day = [];
    while (i < sorted.length && sorted[i].date === date) day.push(sorted[i++]);
    for (const r of day) {
      const list = hist.get(r.player_id);
      if (!list) continue;
      const v = { track_reb: z(list, 'reb_chances', 'rebounds'), track_ast: z(list, 'potential_assists', 'assists') };
      if (v.track_reb || v.track_ast) out.set(r.player_id + '|' + r.game_id, Object.fromEntries(Object.entries(v).filter(([, x]) => x)));
    }
    for (const r of day) {
      const t = tracked.get(r.player_id + '|' + r.game_id);
      if (!t) continue;
      const list = hist.get(r.player_id) || [];
      list.push(t);
      if (list.length > 30) list.shift();
      hist.set(r.player_id, list);
    }
  }
  return out;
}
