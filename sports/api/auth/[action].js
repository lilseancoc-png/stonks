// The sole function on the Sports deployment. No market, trading or generic data routes.
import { login, callback, logout } from "../../../lib/discord-auth.mjs";
import { getSession } from "../../../lib/session.mjs";
import { sportsEnabled, isSportsOwner } from "../../../lib/sports/access.mjs";
import { siteSettings } from "../../../lib/owner-settings-http.mjs";
import { mcpRouteOf, serveMcp } from "../../../lib/mcp/routes.mjs";
import { metered } from "../../../lib/cpu-meter.mjs";

const SITE_SWITCH_KEYS = [
  "SPORTS_ENABLED",
  "SPORTS_SAVED_BOARD",
  "SPORTS_REFRESH_ONLY",
  "SPORTS_MCP_SLATE",
  "SPORTS_ALL_PICKS",
  "SPORTS_LINE_HISTORY",
  "SPORTS_CLOSING_PRICES",
  "SPORTS_LOW_LINE_SPREAD",
  "SPORTS_KALSHI_PROPS",
  "SPORTS_STALE_LINE",
  "SPORTS_NBA_LOOSE_FLOOR",
  "SPORTS_NBA_LINEUP_FALLBACK",
  "SPORTS_NBA_OFFICIAL_INJURIES",
  "SPORTS_BOOK_GRID",
  "SPORTS_UNDERDOG",
  "SPORTS_PICKEM_APPS",
  "SPORTS_PROPLINE_BUDGET",
  "SPORTS_PM_GAMES",
  "SPORTS_PM_PROPS",
  "SPORTS_PM_FUTURES",
  "SPORTS_PM_SIGNALS",
  "SPORTS_SLEEPER",
  "SPORTS_WEATHER",
  "SPORTS_BEST_BETS",
  "SPORTS_OUTLIER_BOOK",
  "SPORTS_DISTRIBUTIONS",
  "SPORTS_PLAYER_WIDTH",
  "SPORTS_NFL_QB_STARTS",
  "SPORTS_NFL_FILL_IN",
  "SPORTS_ROSTERS",
  "SPORTS_AI_NOTES",
  "SPORTS_PAYOUT_COMPARE",
  "SPORTS_BOOK_STUDY",
];
const settings = siteSettings("sports", SITE_SWITCH_KEYS);
const METER_SPORTS = new Set(["refresh-result", "status", "board", "game", "players", "player", "leaders", "teams", "journal", "props", "props-record", "nba-research", "line-history", "book-grid", "book-accuracy", "book-study", "futures", "best-bets", "picks", "distribution", "weather", "lines", "evaluate", "save-entry", "revise-entry", "nba-pair", "nba-slate-payout", "compare-payouts"]);

export function meterPart(req) {
  const op = req.query?.sports;
  return op == null ? "sports site" : METER_SPORTS.has(op) ? `sports ${op}` : "sports other";
}

export default metered(meterPart, async function sportsHandler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  const missing = () => res.status(404).json({ error: "not found" });
  if (req.query?.data != null || req.query?.checker != null || req.query?.lab != null) return missing();
  const mcp = mcpRouteOf(req);
  if (mcp) {
    await settings.refresh();
    if (process.env.PRIVATE_DATA_ENABLED !== "1" || process.env.SPORTS_ENABLED === "0") return missing();
    return serveMcp(req, res, mcp, "sports");
  }
  switch (req.query?.action) {
    case "discord-login": return login(req, res);
    case "discord-callback": return callback(req, res, "sports");
    case "logout": return logout(req, res);
    case "owner-settings": return settings.handle(req, res);
    case "me": {
      const session = await getSession(req, { site: "sports" });
      const enabled = process.env.PRIVATE_DATA_ENABLED === "1";
      const owner = enabled && isSportsOwner(session);
      if (owner) await settings.refresh();
      if (req.query?.sports != null) {
        const { handleSportsRequest } = await import("../../../lib/sports/http.mjs");
        return handleSportsRequest(req, res, { getSession: async () => session });
      }
      return res.status(200).json({ enabled, authed: owner, trackRecord: owner, topPicks: owner, sports: sportsEnabled(session) });
    }
    default: return missing();
  }
});
