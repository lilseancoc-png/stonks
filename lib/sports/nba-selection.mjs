// Selective pregame policy for the NBA board. Historical replay still uses
// nba-market-1 with its original selection rules.
// nba-market-3 (2026-12-03): Kalshi's player ladders joined the reference books
// (exact rungs only); nba-market-2 was the same rules without them.
// nba-market-4 (2026-12-04, Owner): the lowest book may put the pick above
// 45% (was above 50%), so a pick no longer needs every book to favor it.
// The Owner Settings switch "Looser NBA price check" (SPORTS_NBA_LOOSE_FLOOR=0)
// goes back to nba-market-3 and the 50% floor. The rule set is stamped on
// every issued pick, so the prop record splits them (by_rules).
// nba-market-5 (2026-12-13, audit): nba-market-4 plus the injury-report
// fallback. From 2026-11-30 to the audit the selective rules issued no pick in
// 68 games (the record froze at 2026-11-29): every standard line needs
// PropLine's confirmed lineup for its exact event and team, read within five
// minutes, and the hourly scan (:37) rarely lands after a team's confirmed
// five is posted and before tip, so nearly every line passed as
// 'lineup_unconfirmed'. Unverified from the scan logs (they were not readable
// during the audit); the pass log the record now keeps (nbaGamePassEntry)
// shows it. Under nba-market-5, when the lineup is missing for a feed-level
// reason (NBA_FEED_MISS: the feed is down or stale, or tonight's lineup is not
// posted yet) the latest ESPN injury report, already required fresh, stands in:
// the line goes on with `lineup: { source: 'injury_report', confirmed: false }`
// and `lineup_unconfirmed: true`. A miss about the player himself (listed
// under another id, missing from a posted lineup) still blocks. Owner Settings
// switch "NBA lineup fallback" (SPORTS_NBA_LINEUP_FALLBACK=0) goes back to
// nba-market-4; the looser price switch off still means nba-market-3.
// nba-market-6 (2026-12-22, Owner): nba-market-5 with the NBA's official
// injury report laid over ESPN's (lib/sports/nba-official.mjs: PropLine's
// `official_status`, else the league's own PDF). For every player the
// official report lists for an upcoming game, its status (Out, Doubtful,
// Questionable, Probable, Available) replaces ESPN's, so a player the league
// lists Available plays and one it lists Out is skipped even when ESPN lags.
// When the official read fails the overlay is left out and the rules are
// nba-market-5's; each issued pick keeps `injury_source`. Owner Settings
// switch "NBA official injury report" (SPORTS_NBA_OFFICIAL_INJURIES=0) goes
// back to nba-market-5.
export const NBA_SELECTIVE_FLOORS = Object.freeze({ 'nba-market-3': 0.5, 'nba-market-4': 0.45, 'nba-market-5': 0.45, 'nba-market-6': 0.45 });
export const NBA_SELECTIVE_VERSION = 'nba-market-6';
export const NBA_SELECTIVE_NO_OFFICIAL_VERSION = 'nba-market-5';
export const NBA_SELECTIVE_NO_FALLBACK_VERSION = 'nba-market-4';
export const NBA_SELECTIVE_STRICT_VERSION = 'nba-market-3';
export const NBA_FALLBACK_VERSIONS = new Set(['nba-market-5', 'nba-market-6']);
export const nbaLooseFloorOn = (env = process.env) => String(env?.SPORTS_NBA_LOOSE_FLOOR ?? '').trim() !== '0';
export const nbaLineupFallbackOn = (env = process.env) => String(env?.SPORTS_NBA_LINEUP_FALLBACK ?? '').trim() !== '0';
export const nbaOfficialInjuriesOn = (env = process.env) => String(env?.SPORTS_NBA_OFFICIAL_INJURIES ?? '').trim() !== '0';
export const nbaSelectiveVersion = (env = process.env) => !nbaLooseFloorOn(env) ? NBA_SELECTIVE_STRICT_VERSION
  : !nbaLineupFallbackOn(env) ? NBA_SELECTIVE_NO_FALLBACK_VERSION
  : nbaOfficialInjuriesOn(env) ? NBA_SELECTIVE_VERSION : NBA_SELECTIVE_NO_OFFICIAL_VERSION;
export const nbaUsesLineupFallback = (version) => NBA_FALLBACK_VERSIONS.has(version);
// The lineup misses that say nothing about the player: the feed itself is
// down or old, or tonight's lineup for his game or team is not there (yet).
export const NBA_FEED_MISS = Object.freeze(['feed_down', 'feed_stale', 'not_posted', 'team_code', 'posted_after_start', 'two_lineups']);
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

// One game's pass entry for the prop record's pass log (2026-12-13, audit):
// what the scan saw, so a game with no pick says why (the furthest check its
// standard lines reached, as in nbaPassSummary) with the line counts behind
// it, and why the rebounds/assists picker had none. Pure; null for a closed
// game. `fallback`: lines that went on with the injury report standing in
// for the lineup.
export function nbaGamePassEntry(g) {
  if (!g || g.state === 'closed') return null;
  const standard = (g.research?.candidates || []).filter((p) => p.offer_type !== 'goblin');
  const lines = {};
  let furthest = -1, fallback = 0;
  for (const p of standard) {
    if (p.lineup?.source === 'injury_report') fallback++;
    const i = NBA_PASS_ORDER.indexOf(p.pass_reason);
    if (i < 0) continue;
    lines[p.pass_reason] = (lines[p.pass_reason] || 0) + 1;
    if (i > furthest) furthest = i;
  }
  const picks = g.picks?.length || 0;
  const reason = g.state === 'waiting' ? 'waiting' : picks >= 2 ? null : furthest >= 0 ? NBA_PASS_ORDER[furthest] : 'no_lines';
  const rebAst = standard.filter((p) => NBA_OPPORTUNITY_STATS.includes(p.stat));
  const opportunityPicks = g.opportunity?.picks?.length || 0;
  const opportunity = g.state === 'waiting' ? 'waiting' : opportunityPicks >= 2 ? null : !rebAst.length ? 'no_reb_ast_lines'
    : !rebAst.some((p) => p.pass_reason === null) ? 'standard_checks' : !rebAst.some((p) => p.opportunity) ? 'no_tracking' : 'tracking_below_half';
  return { state: g.state, picks, reason, lines, candidates: standard.length, ...(fallback ? { fallback_lines: fallback } : {}),
    opportunity: { picks: opportunityPicks, reason: opportunity }, ...(g.message ? { message: g.message } : {}) };
}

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
