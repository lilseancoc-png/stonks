// Selective pregame policy for the NBA board. Historical replay still uses
// nba-market-1 with its original selection rules.
// nba-market-3 (2026-12-03): Kalshi's player ladders joined the reference books
// (exact rungs only); nba-market-2 was the same rules without them.
export const NBA_SELECTIVE_VERSION = 'nba-market-3';

export const NBA_OPPORTUNITY_STATS = Object.freeze(['rebounds', 'assists']);

export function nbaPickPassReason(pick) {
  if (!pick.lineup) return 'lineup_unconfirmed';
  if (pick.role?.risk_flags?.length || pick.features?.unresolved_teammates?.length) return 'role_uncertain';
  if (pick.market?.state !== 'supported') return 'insufficient_books';
  if (!(pick.market.low > 0.5)) return 'market_neutral';
  return null;
}

export function nbaOpportunityEligible(pick) {
  return NBA_OPPORTUNITY_STATS.includes(pick.stat) && pick.pass_reason === null && pick.opportunity?.stressed_probability > 0.5;
}
