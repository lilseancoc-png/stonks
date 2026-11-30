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
    const games = Object.fromEntries(Object.entries(existing).filter(([, g]) => Date.parse(g.start_utc) >= minStart));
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
