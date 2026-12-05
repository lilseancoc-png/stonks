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

// Why a line found no confirmed lineup role (2026-12-05, log only; changes no
// pick). The checks follow nbaConfirmedLineup and nbaLineupRole in order. The
// feed keeps each team's most recent confirmed lineup, so before tonight's is
// posted a team's entry belongs to its previous game: 'not_posted'. A wrong
// team code for this event reads 'team_code'; a player listed under the same
// name but another id reads 'id_mismatch'. null = the line has a role.
export const NBA_LINEUP_MISS = Object.freeze(['feed_down', 'feed_stale', 'not_posted', 'team_code', 'posted_after_start', 'two_lineups', 'id_mismatch', 'player_missing', 'player_ambiguous']);
export function nbaLineupMiss(feed, line, team, now, name, providerId) {
  const seen = Date.parse(feed?.observed_utc);
  if (feed?.state !== 'ok') return 'feed_down';
  if (!(seen <= now && seen + NBA_QUOTE_AGE_MS > now)) return 'feed_stale';
  const event = (feed.teams || []).filter((entry) => entry.event_id === line.event_id);
  if (!event.length) return 'not_posted';
  const own = event.filter((entry) => entry.team === team);
  if (!own.length) return 'team_code';
  const slots = own.filter((entry) => Date.parse(entry.updated_utc) <= now && Date.parse(entry.updated_utc) < Date.parse(line.start_utc));
  if (!slots.length) return 'posted_after_start';
  if (slots.length > 1) return 'two_lineups';
  if (nbaLineupRole(slots[0], name, providerId)) return null;
  const key = nbaName(name), byName = slots[0].players.filter((p) => p.name === key);
  if (providerId && byName.length === 1) return 'id_mismatch';
  return byName.length > 1 ? 'player_ambiguous' : 'player_missing';
}
