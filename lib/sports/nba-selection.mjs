// Selective pregame policy for the NBA board. Historical replay still uses
// nba-market-1 with its original selection rules.
// nba-market-3 (2026-12-03): Kalshi's player ladders joined the reference books
// (exact rungs only); nba-market-2 was the same rules without them.
// nba-market-4 (2026-12-04, Owner): the lowest book may put the pick above
// 45% (was above 50%), so a pick no longer needs every book to favor it.
// The Owner Settings switch "Looser NBA price check" (SPORTS_NBA_LOOSE_FLOOR=0)
// goes back to nba-market-3 and the 50% floor. The rule set is stamped on
// every issued pick, so the prop record splits them (by_rules).
export const NBA_SELECTIVE_FLOORS = Object.freeze({ 'nba-market-3': 0.5, 'nba-market-4': 0.45 });
export const NBA_SELECTIVE_VERSION = 'nba-market-4';
export const NBA_SELECTIVE_STRICT_VERSION = 'nba-market-3';
export const nbaLooseFloorOn = (env = process.env) => String(env?.SPORTS_NBA_LOOSE_FLOOR ?? '').trim() !== '0';
export const nbaSelectiveVersion = (env = process.env) => nbaLooseFloorOn(env) ? NBA_SELECTIVE_VERSION : NBA_SELECTIVE_STRICT_VERSION;
export const isNbaSelectiveVersion = (v) => Object.prototype.hasOwnProperty.call(NBA_SELECTIVE_FLOORS, v);
export const nbaMarketFloor = (version) => NBA_SELECTIVE_FLOORS[version] ?? NBA_SELECTIVE_FLOORS[NBA_SELECTIVE_STRICT_VERSION];

export const NBA_OPPORTUNITY_STATS = Object.freeze(['rebounds', 'assists']);

export function nbaPickPassReason(pick, floor = NBA_SELECTIVE_FLOORS[NBA_SELECTIVE_VERSION]) {
  if (!pick.lineup) return 'lineup_unconfirmed';
  if (pick.role?.risk_flags?.length || pick.features?.unresolved_teammates?.length) return 'role_uncertain';
  if (pick.market?.state !== 'supported') return 'insufficient_books';
  if (!(pick.market.low > floor)) return 'market_neutral';
  return null;
}

export function nbaOpportunityEligible(pick) {
  return NBA_OPPORTUNITY_STATS.includes(pick.stat) && pick.pass_reason === null && pick.opportunity?.stressed_probability > 0.5;
}

// Why NBA games get no pick (2026-12-04, log only). The checks run in this
// order; a game's blocking check is the furthest any of its standard lines
// reached, so 'market_neutral' means at least one line had a confirmed
// lineup, a clear role and 3+ books, but the lowest book was at or under the
// floor. `both_teams` counts the games without a pair where each team has such a line above
// 50% and above 45%, whichever floor is in use (log only; a pair also needs
// fresh offers, so this is the most picks either floor could give).
export const NBA_PASS_ORDER = Object.freeze(['lineup_unconfirmed', 'role_uncertain', 'insufficient_books', 'market_neutral']);

export function nbaPassSummary(games) {
  const games_by = Object.fromEntries(NBA_PASS_ORDER.map((k) => [k, 0]));
  const lines_by = Object.fromEntries(NBA_PASS_ORDER.map((k) => [k, 0]));
  let checked = 0, picked = 0, limited = 0, waiting = 0, noLines = 0;
  const both = { '50': 0, '45': 0 };
  for (const g of games || []) {
    if (g.state === 'closed') continue;
    if (g.state === 'waiting') { waiting++; continue; }
    checked++;
    const n = g.picks?.length || 0;
    if (n >= 2) { picked++; continue; }
    if (n === 1) limited++;
    const standard = (g.research?.candidates || []).filter((p) => p.offer_type !== 'goblin');
    const priced = standard.filter((p) => (p.pass_reason === null || p.pass_reason === 'market_neutral') && p.market?.state === 'supported');
    for (const [k, f] of [['50', 0.5], ['45', 0.45]]) if (new Set(priced.filter((p) => p.market.low > f).map((p) => p.team)).size >= 2) both[k]++;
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
  return { checked, picked, limited, waiting, no_lines: noLines, games: games_by, lines: lines_by, both_teams: both };
}
