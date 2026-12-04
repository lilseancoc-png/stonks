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

// Why NBA games get no pick (2026-12-04, log only). The checks run in this
// order; a game's blocking check is the furthest any of its standard lines
// reached, so 'market_neutral' means at least one line had a confirmed
// lineup, a clear role and 3+ books, but no book set had it above 50%.
export const NBA_PASS_ORDER = Object.freeze(['lineup_unconfirmed', 'role_uncertain', 'insufficient_books', 'market_neutral']);

export function nbaPassSummary(games) {
  const games_by = Object.fromEntries(NBA_PASS_ORDER.map((k) => [k, 0]));
  const lines_by = Object.fromEntries(NBA_PASS_ORDER.map((k) => [k, 0]));
  let checked = 0, picked = 0, limited = 0, waiting = 0, noLines = 0;
  for (const g of games || []) {
    if (g.state === 'closed') continue;
    if (g.state === 'waiting') { waiting++; continue; }
    checked++;
    const n = g.picks?.length || 0;
    if (n >= 2) { picked++; continue; }
    if (n === 1) limited++;
    const standard = (g.research?.candidates || []).filter((p) => p.offer_type !== 'goblin');
    let furthest = -1;
    for (const p of standard) {
      const i = NBA_PASS_ORDER.indexOf(p.pass_reason);
      if (i < 0) continue;
      lines_by[p.pass_reason]++;
      if (i > furthest) furthest = i;
    }
    if (n === 1) continue;
    if (furthest < 0) noLines++;
    else games_by[NBA_PASS_ORDER[furthest]]++;
  }
  return { checked, picked, limited, waiting, no_lines: noLines, games: games_by, lines: lines_by };
}
