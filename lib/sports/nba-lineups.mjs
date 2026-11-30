// PropLine publishes full, game-specific lineups. A projection or a partial
// starting five is insufficient to classify anyone as a starter or reserve.
import { nbaName, NBA_QUOTE_AGE_MS } from './nba-market.mjs';

export function normalizeNBALineups(body, teamCode) {
  if (!Array.isArray(body?.games)) throw new Error('unexpected NBA lineup response');
  return body.games.flatMap((game) => {
    const eventId = String(game.event_id ?? '');
    if (!/^\d+$/.test(eventId) || !Array.isArray(game.teams)) return [];
    return game.teams.flatMap((team) => {
      if (team.status !== 'confirmed' || !team.team_abbr || !Number.isFinite(Date.parse(team.updated_at))) return [];
      const players = (Array.isArray(team.players) ? team.players : []).filter((p) => p.status === 'confirmed' && p.player_name &&
        ['starter', 'bench', 'inactive'].includes(p.role)).map((p) => ({
        id: String(p.player_id ?? ''), name: nbaName(p.player_name), role: p.role,
      }));
      if (players.filter((p) => p.role === 'starter').length !== 5 ||
          new Set(players.filter((p) => p.id).map((p) => p.id)).size !== players.filter((p) => p.id).length) return [];
      return [{ event_id: eventId, team: teamCode(team.team_abbr, 'nba'), updated_utc: team.updated_at, players }];
    });
  });
}

export function nbaConfirmedLineup(feed, line, team, now) {
  const seen = Date.parse(feed?.observed_utc);
  if (feed?.state !== 'ok' || !(seen <= now && seen + NBA_QUOTE_AGE_MS > now)) return null;
  const slots = (feed.teams || []).filter((entry) => entry.event_id === line.event_id && entry.team === team &&
    Date.parse(entry.updated_utc) <= now && Date.parse(entry.updated_utc) < Date.parse(line.start_utc));
  return slots.length === 1 ? slots[0] : null;
}

export function nbaLineupRole(lineup, name, providerId) {
  const key = nbaName(name);
  const matches = lineup?.players.filter((p) => providerId ? p.id === String(providerId) : p.name === key) || [];
  return matches.length === 1 ? matches[0].role : null;
}
