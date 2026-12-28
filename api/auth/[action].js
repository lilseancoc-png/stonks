// Vercel serverless function: Discord OAuth, consolidated.
//
// One dynamic-route function handles all four auth actions so the whole flow
// costs a SINGLE serverless slot (Vercel Hobby caps at 12). The URLs are
// unchanged — Vercel routes /api/auth/<action> here with req.query.action:
//   discord-login    -> start OAuth (redirect to Discord)
//   discord-callback -> validate, role-check, mint session  (registered redirect URI)
//   logout           -> clear session (same-origin POST only)
//   me               -> report session for the "signed in as …" chip
//   picks-feed       -> private plain-text open/closed trade lines (secret link)
//   picks-fills      -> the Owner's uploaded paper/real trade log (GET / POST)
//   webull-mirror    -> copy the record's trades into the Webull paper account
//                       (POST from the build workflow) / its trade log (GET)
//   webull-data      -> the daily Webull data runner: saves option prices and
//                       other read-only Webull data (POST from
//                       webull-data.yml) / its status (GET, Owner session)
//   track-record-reset -> Owner-only, same-origin wipe of one tracker (POST)
//   track-record-data  -> Owner-only reporting view, independent of execution
//   owner-watchlist  -> the Owner's stock-page watchlist, synced across devices
//                       (GET / same-origin POST; lib/owner-watchlist.mjs)
//   ai-disruption-review -> the Owner's confirm / fix / reject decisions on the
//                       AI launch log (lib/ai-disruption/review.mjs)
//   top-picks-mode   -> the Owner's Top Picks market mode: Auto / No new puts /
//                       No new calls / Pause new trades (GET / same-origin POST;
//                       lib/top-picks-mode.mjs)
//   owner-controls   -> the Owner controls: Stop new trades, Avoid, Watch
//                       closely, catalysts, the risk dial, undo (GET /
//                       same-origin POST; lib/owner-controls.mjs)
//   picks-loop       -> the Owner's self-tuning clicks on the Owner Lab Loop
//                       tab: approve / decline / undo / restore (GET /
//                       same-origin POST; lib/self-loop/tune.mjs)
//   event-desk       -> the Owner's approve / skip / clear on event desk
//                       suggestions (GET / same-origin POST;
//                       lib/event-suggest.mjs); nothing is placed
//   data-archive     -> the Mac copy's receipt for the Data archive page
//                       (GET / same-origin POST; lib/data-archive-receipt.mjs);
//                       the next Daily build clears what the Mac holds
//   owner-settings   -> the Owner Settings page: switches and numbers saved
//                       on the site (GET / same-origin POST;
//                       lib/owner-settings.mjs)
//   contact          -> public "Send us a message" box: GET a form ticket,
//                       same-origin POST a message (lib/contact-messages.mjs)
//   contact-inbox    -> Owner-only: read the messages (GET) and mark read /
//                       unread / delete (same-origin POST)
//   journal          -> Owner-only intuition journal: entries (GET) and add /
//                       edit / outcome / delete (same-origin POST;
//                       lib/intuition-journal.mjs)
//   journal-shot     -> Owner-only journal pictures: upload (same-origin POST)
//                       and view (GET ?id=)
//   owner-trades     -> Owner-only: the trades the Owner placed by hand in the
//                       Webull paper account (GET; lib/owner-trades.mjs)
//   calendar-ics     -> .ics feed of watchlist earnings, CPI, jobs and FOMC
//                       (?s=SYMBOLS for anyone, ?o=<signed token> for an
//                       Owner's synced watchlist; lib/calendar-ics.mjs)
//   schwab-login     -> Owner-only: start the Schwab sign-in (redirect to
//                       Schwab; lib/schwab.mjs). Read only: market data and,
//                       for the Owner's MCP account tools, account data.
//   schwab-callback  -> Schwab's answer (the registered callback URL): swaps
//                       the code server-side and stores the refresh token
//                       encrypted in the private store
//   schwab-status    -> Owner-only: whether Schwab is signed in and until
//                       when (GET), or forget the sign-in (same-origin POST)
//   mcp / mcp-meta / mcp-oauth -> the Mingstreet MCP server and its OAuth
//                       endpoints (lib/mcp/; reached via vercel.json rewrites)
//
// Discord auth is intentionally an INTERNAL Owner Lab mechanism. Public site
// access never requires a login; only principals holding the existing Top Picks
// owner role can mint a session.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  serializeCookie,
  parseCookies,
  signSession,
  verifySessionToken,
  getSession,
  SESSION_COOKIE,
  STATE_COOKIE,
  SESSION_TTL_SEC,
} from "../../lib/session.mjs";
import { metered } from "../../lib/cpu-meter.mjs";

const DISCORD_AUTHORIZE = "https://discord.com/api/oauth2/authorize";
const TOKEN_URL = "https://discord.com/api/oauth2/token";
const memberUrl = (guildId) => `https://discord.com/api/users/@me/guilds/${guildId}/member`;

function proto(req) {
  return String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
}
function baseUrl(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto(req)}://${host}`;
}
function isSameOriginRequest(req) {
  const origin = req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).origin === new URL(baseUrl(req)).origin;
    } catch {
      return false;
    }
  }
  // Browsers set Sec-Fetch-Site even in the uncommon cases where Origin is
  // omitted. Cross-site pages cannot forge this forbidden request header.
  return String(req.headers["sec-fetch-site"] || "").toLowerCase() === "same-origin";
}
function redirect(res, location, cookies) {
  if (cookies) res.setHeader("Set-Cookie", cookies);
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.end();
}
// Union of a single role ID + an optional comma-separated list.
function parseRoleIds(single, list) {
  return new Set(
    [single, ...String(list || "").split(",")]
      .map((s) => String(s || "").trim())
      .filter(Boolean),
  );
}

// The MCP routes arrive through vercel.json rewrites. Read the action (and
// the metadata kind / OAuth step) from the query when Vercel fills it in, and
// from the request path otherwise, whether that is the original public path
// (/mcp, /.well-known/..., /oauth/...) or the /api/auth/... destination.
export function mcpRouteOf(req) {
  let path = "", sp = new URLSearchParams();
  try { const u = new URL(req.url || "/", "http://x"); path = u.pathname; sp = u.searchParams; } catch { path = ""; }
  const q = { kind: sp.get("kind") || undefined, step: sp.get("step") || undefined, scope: sp.get("scope") || undefined, ...(req.query || {}) };
  path = path.replace(/\/+$/, "") || "/";
  // /mcp/sports (2026-12-23) is the same server with the Sports tools only;
  // the rewrite adds scope=sports, the original path ends in /sports.
  const sportsScope = q.scope === "sports" ? { scope: "sports" } : {};
  if (q.action === "mcp" || path === "/mcp" || path === "/api/auth/mcp") return { action: "mcp", ...sportsScope };
  if (path === "/mcp/sports") return { action: "mcp", scope: "sports" };
  // RFC 8414 / RFC 9728 paths, plus OpenID discovery (some clients only try that).
  if (/^\/\.well-known\/mcp(\.json|\/server-card\.json)$/.test(path)) return { action: "mcp-meta", kind: "card" };
  const meta = /^(?:\/mcp(\/sports)?)?\/\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/mcp(\/sports)?)?$/.exec(path);
  if (q.action === "mcp-meta" || meta || path === "/api/auth/mcp-meta") {
    const kind = q.kind || (meta ? (meta[2] === "oauth-protected-resource" ? "resource" : "as") : "as");
    // Only the protected-resource document differs per address.
    const sports = kind === "resource" && (q.scope === "sports" || !!meta?.[1] || !!meta?.[4]);
    return { action: "mcp-meta", kind, ...(sports ? { scope: "sports" } : {}) };
  }
  const step = /^\/oauth\/(register|authorize|token)$/.exec(path);
  if (q.action === "mcp-oauth" || step || path === "/api/auth/mcp-oauth") return { action: "mcp-oauth", step: q.step || step?.[1] || "" };
  return null;
}

// Owner Settings "Live site" switches (lib/owner-settings.mjs) can only turn
// a feature OFF on top of the Vercel env. Read for the few actions they gate,
// cached for 30 seconds per warm instance; a failed read keeps the Vercel env.
const SITE_SWITCH_KEYS = ["CONTACT_ENABLED", "SPORTS_ENABLED", "SPORTS_SAVED_BOARD", "SPORTS_REFRESH_ONLY", "SPORTS_MCP_SLATE", "SPORTS_LINE_HISTORY", "SPORTS_KALSHI_PROPS", "SPORTS_STALE_LINE", "SPORTS_NBA_LOOSE_FLOOR", "SPORTS_NBA_LINEUP_FALLBACK", "SPORTS_NBA_OFFICIAL_INJURIES", "SPORTS_BOOK_GRID", "SPORTS_UNDERDOG", "SPORTS_PICKEM_APPS", "SPORTS_PROPLINE_BUDGET", "SPORTS_PM_GAMES", "SPORTS_PM_PROPS", "SPORTS_PM_FUTURES", "SPORTS_PM_SIGNALS", "SPORTS_SLEEPER", "SPORTS_WEATHER", "SPORTS_BEST_BETS", "SPORTS_OUTLIER_BOOK", "SPORTS_DISTRIBUTIONS", "SPORTS_PLAYER_WIDTH", "SPORTS_AI_NOTES", "SPORTS_PAYOUT_COMPARE", "SPORTS_BOOK_STUDY", "MCP_ENABLED", "MCP_PUBLIC_ACCESS", "WEBULL_MIRROR", "WEBULL_SHARES", "WEBULL_QTY", "WEBULL_PICKS_SIZING",
  // The core catch-up (2026-12-02, lib/webull-mirror.mjs coreCatchUpOk).
  "WEBULL_CORE_CATCHUP",
  "WEBULL_CONTRACT_CHECK", "WEBULL_REAL_FEES", "WEBULL_STOCK_QUOTES",
  // tastytrade live option prices for the mirror and the MCP position check
  // (2026-12-10, lib/tastytrade.mjs; Yahoo when off or when tastytrade fails).
  "WEBULL_TASTY_QUOTES", "MCP_TASTY_QUOTES",
  // Schwab live option quotes in the MCP position check (2026-12-13).
  "MCP_SCHWAB_QUOTES", "MCP_SCHWAB_LIVE", "MCP_SCHWAB_ACCOUNT",
  // Exit chase and resting stops (2026-12-02, the Webull loss review).
  "WEBULL_EXIT_CHASE", "WEBULL_SHARE_GUARD",
  // An Owner's hand sale of an engine's option adopted as its exit
  // (2026-12-11, lib/webull-mirror.mjs adoptOwnerHandCloses).
  "WEBULL_HAND_CLOSE",
  // A sale Webull keeps refusing holds only its own stock (2026-12-22,
  // lib/webull-mirror.mjs saleReviewOnly).
  "WEBULL_SALE_HOLD",
  // The Owner's own open sell orders looked at before an engine's sale
  // (2026-12-24, lib/owner-trades.mjs ownerSellReader).
  "WEBULL_OWNER_ORDERS",
  // The Owner's own hand-placed trades (2026-11-29, lib/owner-trades.mjs).
  "OWNER_TRADES",
  // The Owner's P/L kept out of the engines' account value (2026-12-07).
  "NAV_WITHOUT_OWNER",
  // The daily Webull data runner and its jobs (2026-11-19, lib/webull-data/).
  "WEBULL_DATA", "WEBULL_OPTION_SAVER",
  // W3 Webull data logs: order flow, market breadth, backups.
  "WEBULL_FLOW_LOG", "WEBULL_BREADTH_LOG", "WEBULL_BACKUPS",
  // Webull's daily closes for the learned price checks (2026-12-04).
  "WEBULL_CLOSES_LOG",
  // The Owner intuition journal (2026-11-22, lib/intuition-journal.mjs).
  "JOURNAL_ENABLED",
  // The Owner MCP book exposure tool (2026-11-25, lib/mcp/book-tools.mjs).
  "MCP_BOOK_EXPOSURE",
  // The Owner MCP position check (2026-12-02, lib/mcp/position-tools.mjs).
  "MCP_POSITION_EVAL",
  // The MCP answer cards (2026-12-22, lib/mcp/apps.mjs).
  "MCP_APPS",
  // Sports on its own MCP address, /mcp/sports (2026-12-23, lib/mcp/tools.mjs).
  "MCP_SPLIT_SPORTS"];
// Keys this module forced off, with the value they had before. The forced
// values stay in place between requests and change only when the saved
// settings change, so two requests running at once on one warm instance can
// never see each other's half-restored env (a switch the Owner turned off
// stays off for every request on the instance).
const siteSwitchForced = new Map();
function syncSiteSwitches(overrides) {
  for (const k of SITE_SWITCH_KEYS) {
    const v = overrides?.[k];
    if (v !== undefined) {
      if (!siteSwitchForced.has(k)) siteSwitchForced.set(k, process.env[k]);
      process.env[k] = v;
    } else if (siteSwitchForced.has(k)) {
      const prev = siteSwitchForced.get(k);
      if (prev === undefined) delete process.env[k]; else process.env[k] = prev;
      siteSwitchForced.delete(k);
    }
  }
}
// The Vercel value of each switch, without this page's overrides.
const siteSwitchBase = () => Object.fromEntries(SITE_SWITCH_KEYS.map((k) => [k, siteSwitchForced.has(k) ? siteSwitchForced.get(k) : process.env[k]]));
const SITE_SWITCH_ACTIONS = new Set(["contact", "contact-inbox", "journal", "journal-shot", "owner-trades", "webull-mirror", "webull-data", "mcp", "mcp-meta", "mcp-oauth"]);
let siteSwitchCache = { at: 0, overrides: {} };
async function applySiteSwitches(req, action) {
  if (!SITE_SWITCH_ACTIONS.has(action) && !(action === "me" && req.query?.sports)) return;
  if (process.env.PRIVATE_DATA_ENABLED !== "1") { syncSiteSwitches({}); return; }
  if (Date.now() - siteSwitchCache.at > 30_000) {
    try {
      const [{ store }, settings] = await Promise.all([import("../../lib/datastore.mjs"), import("../../lib/owner-settings.mjs")]);
      siteSwitchCache = { at: Date.now(), overrides: settings.runtimeEnvOverrides(await store.get(settings.OWNER_SETTINGS_KEY)) };
    } catch (err) {
      console.warn("owner settings read failed", { message: String(err?.message || err) });
      siteSwitchCache = { at: Date.now(), overrides: siteSwitchCache.overrides };
    }
  }
  syncSiteSwitches(siteSwitchCache.overrides);
}

// The part of the site a request belongs to, for the server time meter. The
// address is a visitor's own text, so only names listed here are kept; the
// rest count as "other" (cpu-meter-smoke compares the lists with the code).
const METER_ACTIONS = new Set(["discord-login", "discord-callback", "logout", "picks-feed", "picks-fills", "webull-mirror", "webull-data", "track-record-reset", "track-record-data", "owner-watchlist", "top-picks-mode", "owner-controls", "ai-disruption-review", "picks-loop", "event-desk", "data-archive", "owner-settings", "calendar-ics", "contact", "contact-inbox", "journal", "journal-shot", "owner-trades", "top-picks", "schwab-login", "schwab-callback", "schwab-status", "mcp", "mcp-meta", "mcp-oauth"]);
const METER_SPORTS = new Set(["status", "board", "game", "players", "player", "leaders", "teams", "journal", "props", "props-record", "nba-research", "line-history", "book-grid", "book-accuracy", "book-study", "futures", "best-bets", "distribution", "weather", "lines", "evaluate", "save-entry", "revise-entry", "nba-pair", "nba-slate-payout", "compare-payouts"]);
export function meterPart(req) {
  const q = req.query || {}, action = mcpRouteOf(req)?.action || q.action;
  if (action !== "me") return METER_ACTIONS.has(action) ? action : "other";
  if (q.checker != null) return "update checker";
  if (q.sports != null) return METER_SPORTS.has(q.sports) ? `sports ${q.sports}` : "sports other";
  return q.data != null ? "site data" : "sign-in check";
}

export default metered(meterPart, handler);

async function handler(req, res) {
  const mcpRoute = mcpRouteOf(req);
  await applySiteSwitches(req, mcpRoute?.action || req.query?.action);
  switch (mcpRoute?.action || req.query?.action) {
    case "discord-login":
      return login(req, res);
    case "discord-callback":
      return callback(req, res);
    case "logout":
      return logout(req, res);
    case "me":
      return me(req, res);
    case "picks-feed":
      return picksFeed(req, res);
    case "picks-fills":
      return picksFills(req, res);
    case "webull-mirror":
      return webullMirror(req, res);
    case "webull-data":
      return webullData(req, res);
    case "track-record-reset":
      return trackRecordReset(req, res);
    case "track-record-data":
      return trackRecordData(req, res);
    case "owner-watchlist":
      return ownerWatchlist(req, res);
    case "top-picks-mode":
      return topPicksMode(req, res);
    case "owner-controls":
      return ownerControlsRoute(req, res);
    case "ai-disruption-review":
      return aiDisruptionReview(req, res);
    case "picks-loop":
      return picksLoopControl(req, res);
    case "event-desk":
      return eventDeskDecision(req, res);
    case "data-archive":
      return dataArchiveReceipt(req, res);
    case "owner-settings":
      return ownerSettingsRoute(req, res);
    case "calendar-ics":
      return calendarIcs(req, res);
    case "contact":
      return contactSubmit(req, res);
    case "contact-inbox":
      return contactInbox(req, res);
    case "journal":
      return journalRoute(req, res);
    case "journal-shot":
      return journalShot(req, res);
    case "owner-trades":
      return ownerTradesRoute(req, res);
    case "top-picks":
      return (await import('../top-picks.js')).default(req,res);
    case "schwab-login":
      return schwabLogin(req, res);
    case "schwab-callback":
      return schwabCallback(req, res);
    case "schwab-status":
      return schwabStatusRoute(req, res);
    // Mingstreet MCP server (lib/mcp/). vercel.json rewrites /mcp,
    // /.well-known/oauth-* and /oauth/* here so it costs no extra function.
    case "mcp":
      return (await import("../../lib/mcp/server.mjs")).handleMcpRequest(req, res, mcpRoute.scope ? { scope: mcpRoute.scope } : {});
    case "mcp-meta": {
      if (mcpRoute.kind === "card") return (await import("../../lib/mcp/server.mjs")).serverCard(req, res);
      const oauth = await import("../../lib/mcp/oauth.mjs");
      return mcpRoute.kind === "resource"
        ? oauth.protectedResourceMetadata(req, res, { scope: mcpRoute.scope || "stocks" })
        : oauth.authorizationServerMetadata(req, res);
    }
    case "mcp-oauth": {
      const oauth = await import("../../lib/mcp/oauth.mjs");
      const step = mcpRoute.step;
      if (step === "register") return oauth.register(req, res);
      if (step === "authorize") return oauth.authorize(req, res);
      if (step === "token") return oauth.token(req, res);
      return res.status(404).json({ error: "not found" });
    }
    default:
      return res.status(404).json({ error: "not found" });
  }
}

// --- start OAuth -------------------------------------------------------------
function login(req, res) {
  const clientId = process.env.DISCORD_CLIENT_ID;
  if (!clientId) return res.status(503).json({ error: "discord auth not configured" });
  const redirectUri =
    process.env.DISCORD_REDIRECT_URI || `${baseUrl(req)}/api/auth/discord-callback`;
  const state = randomBytes(16).toString("hex");
  const secure = proto(req) === "https";
  res.setHeader(
    "Set-Cookie",
    serializeCookie(STATE_COOKIE, state, { maxAge: 600, secure, sameSite: "Lax" }),
  );
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    scope: "identify guilds.members.read",
    state,
    redirect_uri: redirectUri,
    prompt: "consent",
  });
  res.statusCode = 302;
  res.setHeader("Location", `${DISCORD_AUTHORIZE}?${params.toString()}`);
  res.end();
}

// --- OAuth callback: role-check + mint session -------------------------------
async function callback(req, res) {
  const {
    DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET,
    DISCORD_GUILD_ID,
    DISCORD_TOPPICKS_ROLE_ID,
    DISCORD_TOPPICKS_ROLE_IDS,
    SESSION_SECRET,
  } = process.env;
  const topPicksRoleIds = parseRoleIds(DISCORD_TOPPICKS_ROLE_ID, DISCORD_TOPPICKS_ROLE_IDS);
  const ownerRoleConfigured = topPicksRoleIds.size > 0;
  if (
    !DISCORD_CLIENT_ID ||
    !DISCORD_CLIENT_SECRET ||
    !DISCORD_GUILD_ID ||
    !ownerRoleConfigured ||
    !SESSION_SECRET
  ) {
    return res.status(503).json({ error: "owner auth not configured" });
  }

  const secure = proto(req) === "https";
  const clearState = serializeCookie(STATE_COOKIE, "", { maxAge: 0, secure });
  const cookies = parseCookies(req.headers.cookie || "");
  const code = req.query?.code;
  const state = req.query?.state;

  // CSRF: returned state must match the one we set pre-redirect.
  if (!code || !state || !cookies[STATE_COOKIE] || state !== cookies[STATE_COOKIE]) {
    return redirect(res, "/welcome.html?denied=state", clearState);
  }

  const redirectUri =
    process.env.DISCORD_REDIRECT_URI || `${baseUrl(req)}/api/auth/discord-callback`;

  try {
    // 1) code -> access token (server-side; client secret never leaves here).
    const tokenRes = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });
    if (!tokenRes.ok) return redirect(res, "/welcome.html?denied=token", clearState);
    const token = await tokenRes.json();

    // 2) read the user's membership + roles in OUR guild.
    const memRes = await fetch(memberUrl(DISCORD_GUILD_ID), {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    if (memRes.status === 404) return redirect(res, "/welcome.html?denied=guild", clearState);
    if (!memRes.ok) return redirect(res, "/welcome.html?denied=member", clearState);
    const member = await memRes.json();
    const roles = Array.isArray(member.roles) ? member.roles : [];

    // 3) INTERNAL OWNER GATE. Reuse the pre-existing Top Picks Discord role as
    // the single source of Owner entitlement; it was already owner-only.
    const hasOwnerRole = roles.some((r) => topPicksRoleIds.has(r));
    if (!hasOwnerRole) {
      return redirect(res, "/welcome.html?denied=role", clearState);
    }

    // 3b) An MCP client (ChatGPT, Claude, ...) started this login from
    // /oauth/authorize: answer it with an authorization code instead of a
    // site session. Only reached after the same owner role check above.
    const user0 = member.user || {};
    if (user0.id) {
      const { completeMcpAuthorization } = await import("../../lib/mcp/oauth.mjs");
      const handled = await completeMcpAuthorization(req, res, {
        discordToken: token,
        user: { id: String(user0.id), name: user0.global_name || user0.username || "owner" },
        clearCookies: [clearState],
      });
      if (handled) return;
    }

    // 4) Mint the session cookie and enter the app. Owner endpoints still
    // require the combined `tr` + `tp` compatibility claims, so the verified
    // owner role mints both explicitly inside the signed, tamper-proof JWT.
    const user = member.user || {};
    const jwt = await signSession({
      sub: user.id || null,
      name: user.global_name || user.username || "owner",
      tr: true,
      tp: true,
    });
    const sessionCookie = serializeCookie(SESSION_COOKIE, jwt, {
      maxAge: SESSION_TTL_SEC,
      secure,
      sameSite: "Lax",
    });
    return redirect(res, "/?tab=quant", [clearState, sessionCookie]);
  } catch (err) {
    console.error("discord-callback failed", { message: String(err?.message || err) });
    return redirect(res, "/welcome.html?denied=error", clearState);
  }
}

// --- logout ------------------------------------------------------------------
function logout(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (!isSameOriginRequest(req)) {
    return res.status(403).json({ error: "origin denied" });
  }
  const secure = proto(req) === "https";
  res.setHeader("Set-Cookie", serializeCookie(SESSION_COOKIE, "", { maxAge: 0, secure }));
  return res.status(204).end();
}

// --- session probe -----------------------------------------------------------
async function me(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.query?.checker != null) {
    return (await import('../../lib/update-checker-http.mjs')).handleUpdateChecker(req,res);
  }
  // Owner Sports section (lib/sports/). Same signed Owner session, no new function.
  if (req.query?.sports != null) {
    return (await import('../../lib/sports/http.mjs')).handleSportsRequest(req, res);
  }
  // Authenticated data compatibility mode. Production has delivered the
  // session cookie to this exact /api/auth/me function while a near-simultaneous
  // /api/data/* invocation received no cookie and falsely returned 401. The app
  // therefore sends store reads through this proven function when the private
  // gate is on. Import lazily so the ordinary page-boot /me probe and OAuth
  // actions do not initialize either datastore SDK. Authorization, key
  // validation, and tiered cache policy remain single-sourced in data-response.
  if (req.query?.data != null) {
    if (Array.isArray(req.query.data)) {
      return res.status(400).json({ error: "bad key" });
    }
    try {
      const { serveDataKey } = await import("../../lib/data-response.mjs");
      return await serveDataKey(req, res, req.query.data);
    } catch (err) {
      console.error("auth data route failed", { message: String(err?.message || err) });
      return res.status(502).json({ error: "data unavailable" });
    }
  }
  // `enabled` tells the client whether reads should use the private-store API.
  const enabled = process.env.PRIVATE_DATA_ENABLED === "1";
  // The pair of explicit claims is the internal Owner entitlement. Legacy or
  // malformed sessions without explicit true values fail closed and must log
  // in again after the Owner gate is deployed.
  if (!process.env.SESSION_SECRET) return res.status(200).json({ authed: false, enabled, trackRecord: false, topPicks: false });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(200).json({ authed: false, enabled, trackRecord: false, topPicks: false });
  const answer = {
    authed: true,
    enabled,
    name: session.name || null,
    sub: session.sub || null,
    trackRecord: session.tr === true,
    topPicks: session.tp === true,
  };
  // The Owner's one start-up read: the same answer plus the files and small
  // reads every Owner page needs (lib/owner-boot.mjs). Any problem answers the
  // plain session check, and the page asks for each part itself.
  if (enabled && answer.trackRecord && answer.topPicks && req.method === "GET") {
    try {
      const boot = await import("../../lib/owner-boot.mjs");
      const want = boot.bootWanted(req);
      if (want && boot.ownerBootEnabled()) {
        const [{ store }, checker] = await Promise.all([import("../../lib/datastore.mjs"), import("../../lib/update-checker-http.mjs")]);
        const body = await boot.ownerBootBody({
          req, session: answer, want, store,
          handlers: { "owner-controls": ownerControlsRoute, "owner-watchlist": ownerWatchlist, "checker-summary": checker.handleUpdateChecker },
        });
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.statusCode = 200;
        return res.end(body);
      }
    } catch (err) {
      console.error("owner boot failed", { message: String(err?.message || err) });
    }
  }
  return res.status(200).json(answer);
}

// --- private picks feed ------------------------------------------------------
// /api/auth/picks-feed?key=<PICKS_FEED_KEY> returns the open Top Picks trades
// and the last week's closes as plain-text lines (lib/pick-trade-text.mjs), so
// an outside agent can read them without a Discord session; `&format=json`
// returns them as order-ready fields (lib/trade-instructions.mjs, optional
// `kind=open|close`, `since=<ISO>`, `placeable=1`). The link itself is
// the credential and it exposes only these lines, not the rest of the Owner
// data. Reset it by changing PICKS_FEED_KEY in Vercel; unset = feed off.
const PICKS_FEED_MIN_KEY = 24;

function keyMatches(given, expected) {
  // Hash both sides so the comparison is constant-time and length-independent.
  const a = createHash("sha256").update(String(given)).digest();
  const b = createHash("sha256").update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

async function picksFeed(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  const expected = process.env.PICKS_FEED_KEY || "";
  const given = req.query?.key;
  if (
    process.env.PRIVATE_DATA_ENABLED !== "1" ||
    expected.length < PICKS_FEED_MIN_KEY ||
    typeof given !== "string" ||
    !keyMatches(given, expected)
  ) {
    return res.status(404).json({ error: "not found" });
  }
  try {
    const [{ store }, { buildPicksFeedText }] = await Promise.all([
      import("../../lib/datastore.mjs"),
      import("../../lib/pick-trade-text.mjs"),
    ]);
    const buf = await store.get("picks-accuracy.json");
    const acc = buf == null ? {} : JSON.parse(buf.toString("utf8"));
    // The Owner controls in force (a stop, avoid-and-close names), so a reader
    // knows no OPEN is coming. Unreadable = no status line, the feed still serves.
    let controls = null;
    try {
      const [oc, os] = await Promise.all([import("../../lib/owner-controls.mjs"), import("../../lib/owner-settings.mjs")]);
      const [ctlBuf, setBuf] = await Promise.all([store.get(oc.OWNER_CONTROLS_KEY), store.get(os.OWNER_SETTINGS_KEY)]);
      const values = os.readOwnerSettingsDoc(setBuf).values;
      if (oc.controlsEnabledFromSettings(values)) {
        const active = oc.activeControls(oc.readOwnerControlsDoc(ctlBuf), Date.now());
        controls = { ...oc.controlsSummary(active), stopAt: active.stopAt };
      }
    } catch (err) { console.error("picks feed controls read failed", { message: String(err?.message || err) }); }
    // ?format=json: the same trades as order-ready fields for an agent
    // (lib/trade-instructions.mjs, the MCP's get_trade_instructions answer).
    if (req.query?.format === "json") {
      const { buildTradeInstructions } = await import("../../lib/trade-instructions.mjs");
      const q = req.query || {};
      const kind = ["open", "close"].includes(q.kind) ? q.kind : "all";
      const since = typeof q.since === "string" && Number.isFinite(Date.parse(q.since)) ? q.since : null;
      const body = buildTradeInstructions(acc, { nowMs: Date.now(), controls, kind, since, placeableOnly: q.placeable === "1" });
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.statusCode = 200;
      return res.end(JSON.stringify(body));
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.statusCode = 200;
    return res.end(buildPicksFeedText(acc, { controls }));
  } catch (err) {
    console.error("picks feed failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "feed unavailable" });
  }
}

// --- Owner trade log (paper / real fills) -----------------------------------
// GET  /api/auth/picks-fills         -> { rows, updatedAt, errors, marks }
// POST /api/auth/picks-fills { csv } -> replaces the stored rows (marks kept)
// POST /api/auth/picks-fills { mark: { trade_id, took, reason } | { trade_id, clear } }
//                                    -> saves one took / skipped mark
// POST /api/auth/picks-fills { note: { trade_id | ticker, text, tags } | { ..., clear } }
//                                    -> saves one trade-journal note (notes kept on upload)
// The Track Record joins these rows to the record by trade ID (Scorecard,
// "Your fills vs the record"). Owner session with both claims required; POST
// must be same-origin. Stored under the request-time key picks-fills.json,
// which no workflow pushes or deletes.
const FILLS_KEY = "picks-fills.json";

async function trackRecordReset(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (process.env.PRIVATE_DATA_ENABLED !== '1') return res.status(404).json({ error: 'not found' });
  const session = await getSession(req).catch(() => null);
  if (!session || session.tr !== true || session.tp !== true) return res.status(401).json({ error: 'Owner access required' });
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }
  if (!isSameOriginRequest(req)) return res.status(403).json({ error: 'forbidden' });
  const { scope, range, operation, confirmation, previewToken } = req.body || {};
  if (!['webull', 'onsite'].includes(scope) || !['1D', '1W', '1M', '3M', 'ALL'].includes(range) || !['preview', 'wipe'].includes(operation)) {
    return res.status(400).json({ error: 'Select one tracker and a valid wipe period.' });
  }
  try {
    const [{ store }, { resetTrackRecord, previewTrackRecord }] = await Promise.all([
      import('../../lib/datastore.mjs'), import('../../lib/track-record-reset.mjs'),
    ]);
    if (operation === 'preview') {
      const preview = await previewTrackRecord({ store, scope, range });
      return res.status(200).json({ ...preview, previewToken: await signSession(preview, { ttlSec: 600 }) });
    }
    const preview = await verifySessionToken(previewToken);
    if (!preview || preview.kind !== 'track-record-wipe' || preview.scope !== scope || preview.range !== range ||
        confirmation !== `WIPE ${scope.toUpperCase()} ${range} RECORD`) {
      return res.status(400).json({ error: 'Confirmation expired or does not match the tracker and period. Select the period again.' });
    }
    const result = await resetTrackRecord({ store, preview });
    if (result.busy) return res.status(409).json({ error: 'Another log wipe is running. Wait for it to finish, then try again.' });
    return res.status(200).json(result.result);
  } catch (err) {
    if (err.code === 'RESET_STALE') return res.status(409).json({ error: err.message });
    console.error('track record reset failed', { code: err?.code, message: String(err?.message || err) });
    return res.status(502).json({ error: 'Could not wipe the record. Refresh to check its current state before trying again.' });
  }
}

async function trackRecordData(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (process.env.PRIVATE_DATA_ENABLED !== '1') return res.status(404).json({ error: 'not found' });
  const session = await getSession(req).catch(() => null);
  if (!session || session.tr !== true || session.tp !== true) return res.status(401).json({ error: 'Owner access required' });
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).json({ error: 'method not allowed' }); }
  const { readSiteRecord, SITE_RECORD_KEYS } = await import('../../lib/track-record-reset.mjs');
  if (!SITE_RECORD_KEYS.includes(req.query?.key)) return res.status(400).json({ error: 'Unknown Track Record log' });
  try {
    const { store } = await import('../../lib/datastore.mjs');
    return res.status(200).json(await readSiteRecord(store, req.query.key));
  } catch (err) {
    console.error('track record log read failed', { message: String(err?.message || err) });
    return res.status(502).json({ error: 'Track Record log unavailable' });
  }
}

async function picksFills(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") {
      const buf = await store.get(FILLS_KEY);
      const out = buf == null ? { rows: [], updatedAt: null, errors: [] } : JSON.parse(buf.toString("utf8"));
      // The Webull paper mirror's trades join the same view as their own
      // account ("Webull paper"); an upload never replaces them.
      const mirrored = await webullFillRows(store);
      if (mirrored.length) out.rows = [...mirrored, ...(Array.isArray(out.rows) ? out.rows : [])];
      return res.status(200).json(out);
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "method not allowed" });
    }
    if (!isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
    const { parseFillsCsv, FILLS_MAX_BYTES, applyTradeMark, applyTradeNote } = await import("../../lib/track-record-fills.mjs");
    const readPrev = async () => {
      const prevBuf = await store.get(FILLS_KEY);
      return prevBuf == null ? { rows: [], updatedAt: null, errors: [] } : JSON.parse(prevBuf.toString("utf8"));
    };
    // Each POST builds its change from the stored file; the read, change and
    // save run under the store's lease (2026-11-26, as owner-watchlist does),
    // so two saves at the same moment (a note on one device, a mark on
    // another) can't drop each other's change.
    const body = req.body && typeof req.body === "object" ? req.body : {};
    let change;
    if (body.mark) {
      // One "took it / skipped it" mark (POST { mark: { trade_id, took, reason } }).
      // Marks live beside the uploaded rows and survive the next CSV upload.
      const check = applyTradeMark({}, body.mark);
      if (check.error) return res.status(400).json({ error: check.error });
      change = (prev) => ({ ...prev, marks: applyTradeMark(prev.marks, body.mark).marks });
    } else if (body.note) {
      // One trade-journal note (POST { note: { trade_id | ticker, text, tags } }).
      const check = applyTradeNote({}, body.note);
      if (check.error) return res.status(400).json({ error: check.error });
      change = (prev) => ({ ...prev, notes: applyTradeNote(prev.notes, body.note).notes });
    } else {
      const csv = body.csv;
      if (typeof csv !== "string" || !csv.trim()) return res.status(400).json({ error: "no csv" });
      if (csv.length > FILLS_MAX_BYTES) return res.status(413).json({ error: "file too large" });
      const { rows, errors } = parseFillsCsv(csv);
      if (!rows.length) return res.status(400).json({ error: "no usable rows", errors });
      change = (prev) => ({ rows, errors, updatedAt: new Date().toISOString(), ...(prev.marks ? { marks: prev.marks } : {}), ...(prev.notes ? { notes: prev.notes } : {}) });
    }
    const save = async (guard) => {
      const out = change(await readPrev());
      if (guard) guard();
      await store.put(FILLS_KEY, JSON.stringify(out));
      return out;
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("picks-fills", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    const mirrored = await webullFillRows(store);
    return res.status(200).json(mirrored.length ? { ...out, rows: [...mirrored, ...(Array.isArray(out.rows) ? out.rows : [])] } : out);
  } catch (err) {
    console.error("picks fills failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "fills unavailable" });
  }
}

// --- Owner watchlist ----------------------------------------------------------
// GET  /api/auth/owner-watchlist  -> { symbols, updatedAt }
// POST /api/auth/owner-watchlist  { op: add|remove, symbol } or
//                                 { op: sync, local, base } (same-origin only)
// One list per Discord account (keyed by a hash of the session's user id) in
// owner-watchlist.json, which is Owner-only and request-time-owned: no
// workflow pushes or deletes it.
function ownerWatchKey(session) {
  return createHash("sha256").update("owner-watchlist:" + String(session?.sub || "owner")).digest("hex").slice(0, 24);
}
// A calendar app can't send the session cookie, so an Owner's calendar link
// carries a signed token for their watchlist key instead. It reveals only that
// Owner's watched symbols plus public dates; rotating SESSION_SECRET revokes it.
function ownerIcsToken(userKey) {
  const secret = process.env.SESSION_SECRET || "";
  if (secret.length < 16 || !/^[0-9a-f]{24}$/.test(userKey)) return null;
  return userKey + "." + createHmac("sha256", secret).update("calendar-ics:" + userKey).digest("hex").slice(0, 32);
}
function ownerIcsKeyOf(token) {
  const m = /^([0-9a-f]{24})\.([0-9a-f]{32})$/.exec(String(token || ""));
  if (!m) return null;
  const expected = ownerIcsToken(m[1]);
  return expected && keyMatches(token, expected) ? m[1] : null;
}

// GET /api/auth/calendar-ics?s=AAPL,MSFT[&dl=1]  or  ?o=<Owner token>
async function calendarIcs(req, res) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") { res.setHeader("Cache-Control", "no-store"); return res.status(404).json({ error: "not found" }); }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ error: "method not allowed" });
  }
  const { parseIcsSymbols, buildCalendarIcs } = await import("../../lib/calendar-ics.mjs");
  const token = req.query?.o;
  const ownerKey = token ? ownerIcsKeyOf(token) : null;
  if (token && !ownerKey) { res.setHeader("Cache-Control", "no-store"); return res.status(404).json({ error: "not found" }); }
  try {
    const { store } = await import("../../lib/datastore.mjs");
    let symbols = parseIcsSymbols(req.query?.s);
    if (ownerKey) {
      const { OWNER_WATCHLIST_KEY, readOwnerWatchlistDoc } = await import("../../lib/owner-watchlist.mjs");
      const doc = readOwnerWatchlistDoc(await store.get(OWNER_WATCHLIST_KEY));
      symbols = parseIcsSymbols((doc.users[ownerKey]?.symbols || []).join(","));
    }
    const buf = await store.get("calendar.json");
    const calendar = buf == null ? {} : JSON.parse(buf.toString("utf8"));
    const text = buildCalendarIcs(calendar, { symbols, siteUrl: baseUrl(req) });
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Cache-Control", ownerKey ? "private, max-age=1800" : "public, max-age=1800, s-maxage=3600");
    if (ownerKey) res.setHeader("Referrer-Policy", "no-referrer");
    if (req.query?.dl === "1") res.setHeader("Content-Disposition", 'attachment; filename="mingstreet-calendar.ics"');
    res.statusCode = 200;
    return res.end(req.method === "HEAD" ? undefined : text);
  } catch (err) {
    console.error("calendar ics failed", { message: String(err?.message || err) });
    res.setHeader("Cache-Control", "no-store");
    return res.status(502).json({ error: "calendar unavailable" });
  }
}

async function ownerWatchlist(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const { OWNER_WATCHLIST_KEY, readOwnerWatchlistDoc, applyOwnerWatchlistRequest, ownerWatchlistFactory } = await import("../../lib/owner-watchlist.mjs");
  // Validate the request before anything is read or stored.
  if (req.method === "POST") {
    const check = applyOwnerWatchlistRequest([], req.body);
    if (check.error) return res.status(400).json({ error: check.error });
  }
  try {
    const { store } = await import("../../lib/datastore.mjs");
    const key = ownerWatchKey(session);
    const readMine = async () => {
      const doc = readOwnerWatchlistDoc(await store.get(OWNER_WATCHLIST_KEY));
      const mine = doc.users[key] || { symbols: [], updatedAt: null };
      return { doc, mine, current: ownerWatchlistFactory().clean(mine.symbols) };
    };
    if (req.method === "GET") {
      const { mine, current } = await readMine();
      return res.status(200).json({ symbols: current, updatedAt: mine.updatedAt || null, icsToken: ownerIcsToken(key) });
    }
    // Read, change and save under the store's lease so two devices (or two
    // quick clicks) saving at once can't drop each other's change.
    const save = async (guard) => {
      const { doc, current } = await readMine();
      const out = applyOwnerWatchlistRequest(current, req.body);
      if (out.error) return out;
      const updatedAt = new Date().toISOString();
      doc.users[key] = { symbols: out.list, updatedAt };
      if (guard) guard();
      await store.put(OWNER_WATCHLIST_KEY, JSON.stringify(doc));
      return { symbols: out.list, updatedAt };
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("owner-watchlist", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(200).json(out);
  } catch (err) {
    console.error("owner watchlist failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "watchlist unavailable" });
  }
}

// --- Top Picks market mode ----------------------------------------------------
// GET  /api/auth/top-picks-mode  -> { mode, label, updatedAt, by, history }
// POST /api/auth/top-picks-mode  { mode: auto|no-puts|no-calls|pause }
//                                (same-origin only)
// One mode for the whole Top Picks book in top-picks-mode.json, Owner-only and
// request-time-owned: no workflow pushes or deletes it. The 11:00 / 15:30 ET
// runs read it; it only holds back NEW trades by side.
async function topPicksMode(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const { TOP_PICKS_MODE_KEY, readTopPicksModeDoc, applyTopPicksModeRequest, marketModeLabel } = await import("../../lib/top-picks-mode.mjs");
  // Validate the request before anything is read or stored.
  if (req.method === "POST" && applyTopPicksModeRequest(null, req.body).error) return res.status(400).json({ error: "bad mode" });
  const view = (doc) => ({ mode: doc.mode, label: marketModeLabel(doc.mode), updatedAt: doc.updatedAt || null, by: doc.by || null, history: doc.history || [] });
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") return res.status(200).json(view(readTopPicksModeDoc(await store.get(TOP_PICKS_MODE_KEY))));
    // Read, change and save under the store's lease so two quick clicks (or
    // both owners at once) can't drop each other's change.
    const save = async (guard) => {
      const current = readTopPicksModeDoc(await store.get(TOP_PICKS_MODE_KEY));
      const out = applyTopPicksModeRequest(current, req.body, { at: new Date().toISOString(), by: session.name || null });
      if (out.error) return out;
      if (!out.unchanged) {
        if (guard) guard();
        await store.put(TOP_PICKS_MODE_KEY, JSON.stringify(out.doc));
      }
      return view(out.doc);
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("top-picks-mode", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(200).json(out);
  } catch (err) {
    console.error("top picks mode failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "mode unavailable" });
  }
}

// --- Owner controls --------------------------------------------------------------
// GET  /api/auth/owner-controls             -> the controls, what is in force, the
//                                              account limits, the change log
// GET  /api/auth/owner-controls?scorecard=1 -> plus the scorecard (reads both records)
// POST /api/auth/owner-controls  { act, ... } (same-origin only; lib/owner-controls.mjs)
// One record in owner-controls.json, Owner-only and request-time-owned: no
// workflow pushes or deletes it. The 11:00 / 15:30 ET runs read it before the
// wipe; the Webull mirror reads it on every run.
async function ownerControlsRoute(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const oc = await import("../../lib/owner-controls.mjs");
  // Validate the request before anything is read or stored.
  if (req.method === "POST") {
    const bad = oc.validateControlsRequest(req.body);
    if (bad.error) return res.status(400).json(bad);
  }
  try {
    const [{ store }, os] = await Promise.all([import("../../lib/datastore.mjs"), import("../../lib/owner-settings.mjs")]);
    // The account limits and the OWNER_CONTROLS kill switch, from the saved
    // Owner Settings (a Vercel value wins). Unreadable = limits unknown, on.
    const settingsNow = async () => {
      try {
        const values = os.readOwnerSettingsDoc(await store.get(os.OWNER_SETTINGS_KEY)).values;
        return { limits: oc.accountLimitsFromSettings(values), enabled: oc.controlsEnabledFromSettings(values) };
      } catch { return { limits: null, enabled: oc.controlsEnabled() }; }
    };
    if (req.method === "GET") {
      const [doc, set] = await Promise.all([store.get(oc.OWNER_CONTROLS_KEY), settingsNow()]);
      const view = oc.controlsView(doc, Date.now(), set.limits, { enabled: set.enabled });
      if (req.query?.scorecard) {
        const read = async (k) => { try { const b = await store.get(k); return b == null ? null : JSON.parse(b.toString("utf8")); } catch { return null; } };
        const [eng, acc] = await Promise.all([read("engines-record.json"), read("picks-accuracy.json")]);
        view.scorecard = oc.controlsScorecard(doc, { engines: eng?.closed || [], picks: acc?.closed || [] });
      }
      return res.status(200).json(view);
    }
    // Read, change and save under the store's lease so two quick clicks (or
    // both owners at once) can't drop each other's change.
    // Avoid and Lift record the stock's price for the scorecard. The page sends
    // its live quote when it has one; otherwise the last bake's spot from the
    // stock's own public file (one read, only on those two clicks).
    let body = req.body;
    if ((body.act === "avoid" || body.act === "lift") && !(Number(body.px) > 0)) {
      try {
        const b = await store.get(`${oc.cleanSymbol(body.sym)}.json`);
        const spot = b == null ? null : Number(JSON.parse(b.toString("utf8"))?.spot);
        if (spot > 0) body = { ...body, px: spot };
      } catch { /* no price: the scorecard shows a dash */ }
    }
    const save = async (guard) => {
      const current = await store.get(oc.OWNER_CONTROLS_KEY);
      const at = new Date().toISOString();
      const out = oc.applyOwnerControlsRequest(current, body, { at, by: session.name || null });
      if (out.error) return out;
      if (out.changed) {
        if (guard) guard();
        await store.put(oc.OWNER_CONTROLS_KEY, JSON.stringify(out.doc));
      }
      const set = await settingsNow();
      return { view: oc.controlsView(out.doc, Date.parse(at), set.limits, { enabled: set.enabled }), text: out.text || null, unchanged: !!out.unchanged };
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("owner-controls", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(200).json({ ...out.view, changed: !out.unchanged, text: out.text });
  } catch (err) {
    console.error("owner controls failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "controls unavailable" });
  }
}

// --- AI disruption review ------------------------------------------------------
// GET  /api/auth/ai-disruption-review -> { decisions, history, updatedAt }
// POST /api/auth/ai-disruption-review { act: confirm|edit|reject|undo, id, fields? }
//                                     (same-origin only)
// The Owner's review of the AI launch log (lib/ai-disruption/review.mjs), in
// ai-disruption-review.json: Owner-only and request-time-owned, no workflow
// pushes or deletes it. The next bake applies every decision to the log.
async function aiDisruptionReview(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const { AI_DISRUPTION_REVIEW_KEY, readReviewDoc, applyReviewRequest } = await import("../../lib/ai-disruption/review.mjs");
  if (req.method === "POST" && applyReviewRequest(null, req.body).error) return res.status(400).json({ error: applyReviewRequest(null, req.body).error });
  const view = (doc) => ({ decisions: doc.decisions, history: (doc.history || []).slice(0, 50), updatedAt: doc.updatedAt || null });
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") return res.status(200).json(view(readReviewDoc(await store.get(AI_DISRUPTION_REVIEW_KEY))));
    const save = async (guard) => {
      const current = readReviewDoc(await store.get(AI_DISRUPTION_REVIEW_KEY));
      const out = applyReviewRequest(current, req.body, { at: new Date().toISOString(), by: session.name || null });
      if (out.error) return out;
      if (!out.unchanged) {
        if (guard) guard();
        await store.put(AI_DISRUPTION_REVIEW_KEY, JSON.stringify(out.doc));
      }
      return view(out.doc);
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("ai-disruption-review", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(200).json(out);
  } catch (err) {
    console.error("ai disruption review failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "review unavailable" });
  }
}

// --- Owner Settings page --------------------------------------------------------
// GET  /api/auth/owner-settings -> { settings, history, applied, ... }
// POST /api/auth/owner-settings { act: set, values: { KEY: value }, confirm? }
//                               { act: reset, key } | { act: reset-all }
//                               { act: undo }        (same-origin only)
// Saves owner-settings.json (Owner-only, request-time: no workflow pushes or
// deletes it). Build settings reach the next bake through
// scripts/owner-settings-env.mjs; site switches apply here within 30 seconds.
async function ownerSettingsRoute(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const S = await import("../../lib/owner-settings.mjs");
  const body = req.method === "POST" ? (typeof req.body === "string" ? (() => { try { return JSON.parse(req.body); } catch { return null; } })() : req.body) : null;
  if (req.method === "POST") {
    const check = S.applyOwnerSettingsRequest(null, body);
    if (check.error && body?.act !== "undo") return res.status(400).json({ error: check.error, ...(check.needsConfirm ? { needsConfirm: true } : {}) });
  }
  try {
    const { store } = await import("../../lib/datastore.mjs");
    const readApplied = async () => { try { const raw = await store.get(S.OWNER_SETTINGS_APPLIED_KEY); return raw == null ? null : JSON.parse(raw.toString("utf8")); } catch { return null; } };
    const view = async (doc) => S.ownerSettingsView(doc, { applied: await readApplied(), env: siteSwitchBase() });
    if (req.method === "GET") return res.status(200).json(await view(S.readOwnerSettingsDoc(await store.get(S.OWNER_SETTINGS_KEY))));
    // Read, change and save under the store's lease so two quick clicks (or
    // both owners at once) can't drop each other's change.
    const save = async (guard) => {
      const current = S.readOwnerSettingsDoc(await store.get(S.OWNER_SETTINGS_KEY));
      const out = S.applyOwnerSettingsRequest(current, body, { at: new Date().toISOString(), by: session.name || null });
      if (out.error) return out;
      if (!out.unchanged) {
        if (guard) guard();
        await store.put(S.OWNER_SETTINGS_KEY, JSON.stringify(out.doc));
      }
      return { doc: out.doc };
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("owner-settings", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    if (out.error) return res.status(400).json({ error: out.error, ...(out.needsConfirm ? { needsConfirm: true } : {}) });
    siteSwitchCache = { at: Date.now(), overrides: S.runtimeEnvOverrides(out.doc) };
    syncSiteSwitches(siteSwitchCache.overrides);
    return res.status(200).json(await view(out.doc));
  } catch (err) {
    console.error("owner settings failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "settings unavailable" });
  }
}

// --- Self-improving loop: the Owner's self-tuning clicks ----------------------
// GET  /api/auth/picks-loop  -> { seq, updatedAt, actions } (newest 20)
// POST /api/auth/picks-loop  { act: approve|decline, target }
//                            { act: undo } | { act: restore, version }
//                            (same-origin only)
// Appends one action to picks-loop-control.json (Owner-only, request-time:
// no workflow pushes or deletes it). The next build applies it; nothing here
// touches a pick, and nothing applies unless SELF_TUNE=on (docs/self-loop.md).
async function picksLoopControl(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const { LOOP_CONTROL_KEY, readLoopControlDoc, applyLoopControlRequest } = await import("../../lib/self-loop/tune.mjs");
  // Validate the request before anything is read or stored.
  if (req.method === "POST") { const check = applyLoopControlRequest(null, req.body); if (check.error) return res.status(400).json({ error: check.error }); }
  const view = (doc) => ({ seq: doc.seq, updatedAt: doc.updatedAt || null, actions: doc.actions.slice(-20).reverse() });
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") return res.status(200).json(view(readLoopControlDoc(await store.get(LOOP_CONTROL_KEY))));
    // Read, append and save under the store's lease so two quick clicks (or
    // both owners at once) can't drop each other's action.
    const save = async (guard) => {
      const current = readLoopControlDoc(await store.get(LOOP_CONTROL_KEY));
      const out = applyLoopControlRequest(current, req.body, { at: new Date().toISOString(), by: session.name || null });
      if (out.error) return out;
      if (guard) guard();
      await store.put(LOOP_CONTROL_KEY, JSON.stringify(out.doc));
      return view(out.doc);
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("picks-loop-control", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(200).json(out);
  } catch (err) {
    console.error("picks loop control failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "loop control unavailable" });
  }
}

// --- Event desk suggestions: the Owner's approve / skip ----------------------
// GET  /api/auth/event-desk  -> { seq, updatedAt, decisions }
// POST /api/auth/event-desk  { id, act: approve|skip|clear } (same-origin only)
// Writes event-desk-decisions.json (Owner-only, request-time: no workflow
// pushes or deletes it). The next build shows the choice and scores the
// suggestion either way. Nothing is placed from here: the Earnings and
// Macro engines trade protect / reaction ideas on paper at their next run
// (ENGINES_EVENT_DESK), and an approved iron condor is placed by hand.
async function eventDeskDecision(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const { DECISIONS_KEY, readDecisionsDoc, applyDecisionRequest } = await import("../../lib/event-suggest.mjs");
  if (req.method === "POST") { const check = applyDecisionRequest(null, req.body); if (check.error) return res.status(400).json({ error: check.error }); }
  const view = (doc) => ({ seq: doc.seq, updatedAt: doc.updatedAt || null, decisions: doc.decisions });
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") return res.status(200).json(view(readDecisionsDoc(await store.get(DECISIONS_KEY))));
    const save = async (guard) => {
      const current = readDecisionsDoc(await store.get(DECISIONS_KEY));
      const out = applyDecisionRequest(current, req.body, { at: new Date().toISOString(), by: session.name || null });
      if (out.error) return out;
      if (guard) guard();
      await store.put(DECISIONS_KEY, JSON.stringify(out.doc));
      return view(out.doc);
    };
    let out;
    if (store.backend === "r2" && typeof store.withLease === "function") {
      let leased;
      try { leased = await store.withLease("event-desk-decisions", save); }
      catch (err) { if (err?.code === "LEASE_CONFLICT") return res.status(409).json({ error: "busy, try again" }); throw err; }
      if (leased?.busy) return res.status(409).json({ error: "busy, try again" });
      out = leased.result;
    } else out = await save(null);
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(200).json(out);
  } catch (err) {
    console.error("event desk decision failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "event desk unavailable" });
  }
}

// --- Data archive: the Mac copy's receipt ------------------------------------
// GET  /api/auth/data-archive           -> { receipt, clear }
// POST /api/auth/data-archive { receipt } (same-origin only)
// Saves the pasted receipt (scripts/archive-export.mjs prints it) under the
// raw key _stonks/archive/v1/index/receipt.json, outside published data. It
// deletes nothing itself: the next Daily build hashes each named archive file
// and clears only exact matches that are a week old (lib/data-archive-receipt.mjs).
async function dataArchiveReceipt(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const { RECEIPT_KEY, PRUNED_KEY, RECEIPT_TOKEN_KEY, parseReceipt, receiptSummary, readPruned, readReceiptToken, receiptTokenOk, ensureReceiptToken } = await import("../../lib/data-archive-receipt.mjs");
  // The weekly Mac copy posts its receipt itself with the token it read from
  // the private store (readable only with a store key); no session, no cookie.
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers?.authorization || ""))?.[1] || null;
  let by = null;
  if (bearer) {
    if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
    try {
      const { store } = await import("../../lib/datastore.mjs");
      const b = typeof store.rawGet === "function" ? await store.rawGet(RECEIPT_TOKEN_KEY) : null;
      if (!receiptTokenOk(b == null ? null : readReceiptToken(b), bearer)) return res.status(401).json({ error: "auth required" });
    } catch { return res.status(502).json({ error: "archive receipt unavailable" }); }
    by = "Mac copy";
  } else {
    const session = await getSession(req).catch(() => null);
    if (!session) return res.status(401).json({ error: "auth required" });
    if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "method not allowed" });
    }
    if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
    by = session.name || null;
  }
  let parsed = null;
  if (req.method === "POST") {
    parsed = parseReceipt(req.body?.receipt);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
  }
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (typeof store.rawGet !== "function" || typeof store.rawPut !== "function") return res.status(404).json({ error: "not found" });
    const readJson = async (key) => { try { const b = await store.rawGet(key); return b == null ? null : JSON.parse(Buffer.from(b).toString("utf8")); } catch { return null; } };
    if (parsed) {
      const doc = { v: 1, receivedAtIso: new Date().toISOString(), by, atIso: parsed.atIso, entries: parsed.entries };
      await store.rawPut(RECEIPT_KEY, Buffer.from(JSON.stringify(doc)));
      return res.status(200).json({ receipt: receiptSummary(doc), clear: readPruned(await readJson(PRUNED_KEY)).last });
    }
    const rec = await readJson(RECEIPT_KEY);
    // Opening the page makes the Mac copy's token if no build has yet.
    await ensureReceiptToken(store).catch(() => null);
    return res.status(200).json({ receipt: rec ? receiptSummary(rec) : null, clear: readPruned(await readJson(PRUNED_KEY)).last });
  } catch (err) {
    console.error("data archive receipt failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "archive receipt unavailable" });
  }
}

// --- Contact messages ("Send us a message", Learn & help) ---------------------
// GET  /api/auth/contact            -> { ticket } (signed form ticket, public)
// POST /api/auth/contact { ticket, title, message, name?, contacts?, website }
//   Public and same-origin only. `website` is a hidden honeypot. Messages are
//   stored in one raw private record (CONTACT_KEY, outside published data)
//   and only the Owner can read them through contact-inbox.
async function withContactDoc(store, fn) {
  const { CONTACT_KEY, CONTACT_LEASE, readContactDoc } = await import("../../lib/contact-messages.mjs");
  const run = async (guard) => {
    const doc = readContactDoc(await store.rawGet(CONTACT_KEY));
    const out = fn(doc);
    if (out.save) {
      if (guard) guard();
      await store.rawPut(CONTACT_KEY, JSON.stringify(out.doc));
    }
    return out;
  };
  if (store.backend === "r2" && typeof store.withLease === "function") {
    let leased;
    try { leased = await store.withLease(CONTACT_LEASE, run); }
    catch (err) { if (err?.code === "LEASE_CONFLICT") return { busy: true }; throw err; }
    if (leased?.busy) return { busy: true };
    return leased.result;
  }
  return run(null);
}

async function contactSubmit(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  if (process.env.PRIVATE_DATA_ENABLED !== "1" || process.env.CONTACT_ENABLED === "0") return res.status(404).json({ error: "The message box is not available right now." });
  const contact = await import("../../lib/contact-messages.mjs");
  if (req.method === "GET") {
    const ticket = contact.issueTicket();
    if (!ticket) return res.status(503).json({ error: "The message box is not available right now." });
    return res.status(200).json({ ticket, limits: { title: contact.LIMITS.TITLE_MAX, message: contact.LIMITS.MESSAGE_MAX, contacts: contact.LIMITS.CONTACTS_MAX } });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (!isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const body = req.body && typeof req.body === "object" ? req.body : null;
  // Honeypot: people never see this field, simple bots fill it. Pretend it
  // worked so the bot moves on, and store nothing.
  if (body && typeof body.website === "string" && body.website.trim()) return res.status(200).json({ ok: true });
  const ticketProblem = contact.checkTicket(body?.ticket);
  if (ticketProblem === "unconfigured") return res.status(503).json({ error: "The message box is not available right now." });
  if (ticketProblem === "too-fast") return res.status(429).json({ error: "That was quick. Wait a few seconds and send again." });
  if (ticketProblem) return res.status(400).json({ error: "This form has expired. Reload the page and try again.", reload: true });
  const checked = contact.validateSubmission(body);
  if (checked.error) return res.status(400).json({ error: checked.error });
  try {
    const { store } = await import("../../lib/datastore.mjs");
    const sender = contact.senderHash(contact.clientIp(req));
    const out = await withContactDoc(store, (doc) => {
      const r = contact.addMessage(doc, checked.message, { sender });
      return { ...r, save: r.status === "saved" };
    });
    if (out.busy) return res.status(409).json({ error: "Busy, try again in a moment." });
    if (out.status === "saved" || out.status === "duplicate") return res.status(200).json({ ok: true });
    if (out.status === "rate") return res.status(429).json({ error: "You have sent several messages already. Try again later." });
    return res.status(503).json({ error: "The inbox is full right now. Try again later." });
  } catch (err) {
    console.error("contact submit failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "Your message could not be sent. Try again." });
  }
}

// GET  /api/auth/contact-inbox                      -> { messages, unread }
// POST /api/auth/contact-inbox { op: read|unread|delete, id } | { op: read-all }
async function contactInbox(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  const contact = await import("../../lib/contact-messages.mjs");
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") {
      return res.status(200).json(contact.inboxView(contact.readContactDoc(await store.rawGet(contact.CONTACT_KEY))));
    }
    const out = await withContactDoc(store, (doc) => {
      const r = contact.applyInboxOp(doc, req.body);
      return { ...r, save: !r.error };
    });
    if (out.busy) return res.status(409).json({ error: "busy, try again" });
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(200).json(contact.inboxView(out.doc));
  } catch (err) {
    console.error("contact inbox failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "inbox unavailable" });
  }
}

// --- The Owner's own trades (Owner only, 2026-11-29; build 2 2026-11-30) ------
// GET /api/auth/owner-trades -> the My trades page: open positions, closed
//   trades, stats and the last order-history read, from the Owner's own
//   record (lib/owner-trades.mjs), with the Owner's notes, the engines beside
//   them (read only) and journal matches. The mirror run writes the record;
//   this only reads it, plus the mirror's Owner alerts. No order IDs, no
//   account data. Off (OWNER_TRADES=0) still shows the record with
//   enabled:false.
// GET /api/auth/owner-trades?book=1 -> the Owner's own open trades as a book
//   (lib/mcp/book-tools.mjs ownerBlock): measured alone, beside the engines'
//   book, never inside it.
// POST /api/auth/owner-trades { id, note:{...} } (same-origin) -> save one
//   trade's notes to the Owner's own notes file (never the record, never the
//   ledger), then the page view.
async function ownerTradesRoute(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  if (req.method !== "GET" && req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ error: "method not allowed" }); }
  const session = await getSession(req).catch(() => null);
  if (!session) return res.status(401).json({ error: "auth required" });
  if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
  if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
  let saved = false;
  const NOTES_FAILED = Symbol("notes read failed");
  try {
    const [{ store }, ot] = await Promise.all([import("../../lib/datastore.mjs"), import("../../lib/owner-trades.mjs")]);
    if (req.method === "GET" && String(req.query?.book || "") === "1") {
      const [{ computeBookExposure }, { bookSizesReader }] = await Promise.all([import("../../lib/mcp/book-tools.mjs"), import("../../lib/mcp/read-only-store.mjs")]);
      const sizes = bookSizesReader(store);
      const ownerOpen = await sizes.ownerOpen().catch(() => null);
      if (!ownerOpen) return res.status(200).json({ book: null, warnings: [] });
      const read = async (key) => {
        const buf = await store.get(key);
        if (buf == null) throw new Error(`${key} missing`);
        return { payload: JSON.parse(buf.toString("utf8")) };
      };
      const out = await computeBookExposure({ read, heldSizes: () => sizes.heldSizes(), ownerOpen, nowMs: Date.now() });
      return res.status(200).json({ book: out.results.owner || null, warnings: out.warnings.filter((w) => /^OWNER_|^NO_MARKET_DAYS|^ENGINES_UNAVAILABLE/.test(w)).slice(0, 10) });
    }
    if (req.method === "POST") {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const by = String(session.name || "Owner").slice(0, 60);
      const run = async (guard) => {
        const doc = ot.readOwnerNotes(await store.rawGet(ot.OWNER_NOTES_KEY));
        const out = ot.applyOwnerNote(doc, body, { by });
        if (out.save) { if (guard) guard(); await store.rawPut(ot.OWNER_NOTES_KEY, JSON.stringify(out.doc)); }
        return out;
      };
      let out;
      if (store.backend === "r2" && typeof store.withLease === "function") {
        let leased;
        try { leased = await store.withLease(ot.OWNER_NOTES_LEASE, run); }
        catch (err) { if (err?.code === "LEASE_CONFLICT") leased = { busy: true }; else throw err; }
        if (leased?.busy) return res.status(409).json({ error: "Busy saving another note. Try again in a moment." });
        out = leased.result;
      } else out = await run(null);
      if (out.error) return res.status(out.status || 400).json({ error: out.error });
      saved = true;
    }
    const [recBuf, ledgerBuf, notesBuf, journalBuf, { ENGINES }, reset] = await Promise.all([
      store.rawGet(ot.OWNER_TRADES_KEY), store.get("webull-paper-ledger.json").catch(() => null), store.rawGet(ot.OWNER_NOTES_KEY).catch(() => NOTES_FAILED),
      process.env.JOURNAL_ENABLED !== "0" ? import("../../lib/intuition-journal.mjs").then((j) => store.rawGet(j.JOURNAL_KEY)).catch(() => null) : null,
      import("../../lib/engines/config.mjs"),
      import("../../lib/track-record-reset.mjs").then(async (r) => ({ r, buf: await store.get(r.RESET_KEYS.webull) })).catch(() => null),
    ]);
    let ledger = null, rawLedger = null;
    try { rawLedger = ledgerBuf == null ? null : JSON.parse(ledgerBuf.toString("utf8")); } catch { rawLedger = null; }
    // The engines beside you follow the Webull track record's own resets, so
    // a wiped stretch is wiped here too (lib/track-record-reset.mjs).
    // Fails closed: if the reset file can't be read, the engines are not shown.
    try { ledger = rawLedger && reset ? reset.r.projectWebullLedger(rawLedger, reset.r.parseReset(reset.buf)) : null; } catch { ledger = null; }
    let journal = null;
    if (journalBuf != null) { try { journal = (await import("../../lib/intuition-journal.mjs")).readJournalDoc(journalBuf); } catch { journal = null; } }
    // A notes read that failed is "unreadable": the page shows it and turns
    // Save off, so a blank form can never wipe saved notes.
    const notes = notesBuf === NOTES_FAILED ? { version: 1, trades: {}, unreadable: true } : ot.readOwnerNotes(notesBuf);
    const view = ot.ownerTradesView(ot.readOwnerRecord(recBuf), { enabled: envOn(process.env.OWNER_TRADES), notes, ledger, journal,
      nameOf: (k) => ENGINES[k]?.name || String(k) });
    const alerts = rawLedger?.reconciliation?.ownerAlerts;
    return res.status(200).json({ ...view, ownerAlerts: Array.isArray(alerts) ? alerts.slice(0, 20).map((a) => String(a).slice(0, 320)) : [] });
  } catch (err) {
    console.error("owner trades failed", { message: String(err?.message || err) });
    // Saved, but the page view could not be built: say so, and the page reloads.
    if (saved) return res.status(200).json({ ok: true, saved: true });
    return res.status(502).json({ error: req.method === "POST" ? "Your note could not be saved. Try again." : "record unavailable" });
  }
}

// --- Intuition journal (Owner only) -------------------------------------------
// GET  /api/auth/journal[?limit=&before=]   -> { entries, total, more }
// POST /api/auth/journal { op: add|edit|outcome|delete|discard, ... }
// GET  /api/auth/journal-shot?id=<shot id>  -> the picture (private, no-store)
// POST /api/auth/journal-shot { data: <base64 JPEG/PNG/WebP> } -> { shot }
//   One raw private record plus one raw object per picture, all under
//   `_stonks/journal/v1/` (lib/intuition-journal.mjs). Both owners read and
//   write it; an entry is edited or deleted only by the owner who wrote it.
//   JOURNAL_ENABLED=0 (Vercel or Owner Settings → Live site) turns it off.
function journalOff() {
  return process.env.PRIVATE_DATA_ENABLED !== "1" || process.env.JOURNAL_ENABLED === "0";
}
async function journalSession(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  if (journalOff()) { res.status(404).json({ error: "The journal is off right now.", off: true }); return null; }
  const session = await getSession(req).catch(() => null);
  if (!session) { res.status(401).json({ error: "auth required" }); return null; }
  if (session.tr !== true || session.tp !== true) { res.status(401).json({ error: "role required" }); return null; }
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    res.status(405).json({ error: "method not allowed" });
    return null;
  }
  if (req.method === "POST" && !isSameOriginRequest(req)) { res.status(403).json({ error: "forbidden" }); return null; }
  return session;
}
async function withJournalDoc(store, fn) {
  const { JOURNAL_KEY, JOURNAL_LEASE, SHOT_PREFIX, readJournalDoc } = await import("../../lib/intuition-journal.mjs");
  const run = async (guard) => {
    const doc = readJournalDoc(await store.rawGet(JOURNAL_KEY));
    const out = fn(doc);
    if (out.save) {
      if (guard) guard();
      await store.rawPut(JOURNAL_KEY, JSON.stringify(out.doc));
    }
    // Pictures no entry (or earlier version) uses any more, deleted while the
    // lease is still held so a save cannot pick one up in between. Best
    // effort: a failed delete leaves an unused private object, never a
    // broken entry.
    out.dropped = 0;
    for (const id of out.dropShots || []) {
      try { await store.rawDel(SHOT_PREFIX + id); out.dropped += 1; }
      catch (err) { console.warn("journal picture delete failed", { message: String(err?.message || err) }); }
    }
    return out;
  };
  if (store.backend === "r2" && typeof store.withLease === "function") {
    let leased;
    try { leased = await store.withLease(JOURNAL_LEASE, run); }
    catch (err) { if (err?.code === "LEASE_CONFLICT") return { busy: true }; throw err; }
    if (leased?.busy) return { busy: true };
    return leased.result;
  }
  return run(null);
}

async function journalRoute(req, res) {
  const session = await journalSession(req, res);
  if (!session) return;
  const journal = await import("../../lib/intuition-journal.mjs");
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") {
      const doc = journal.readJournalDoc(await store.rawGet(journal.JOURNAL_KEY));
      if (req.query?.id != null) {
        const entry = journal.journalEntry(doc, String(req.query.id));
        return entry ? res.status(200).json({ entry }) : res.status(404).json({ error: "entry not found" });
      }
      const limit = Number.parseInt(String(req.query?.limit || ""), 10);
      const before = String(req.query?.before || "");
      const view = journal.journalView(doc, { limit: Number.isInteger(limit) ? limit : undefined, before });
      return res.status(200).json({ ...view, me: { id: session.sub != null ? String(session.sub) : null, name: session.name || "Owner" } });
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const out = await withJournalDoc(store, (doc) => journal.applyJournalOp(doc, body, session));
    if (out.busy) return res.status(409).json({ error: "Busy saving another entry. Try again in a moment." });
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    return res.status(200).json({ ok: true, entry: out.entry || null, total: out.doc.entries.length, dropped: out.dropped || 0 });
  } catch (err) {
    console.error("journal failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "The journal could not be saved or read. Try again." });
  }
}

async function journalShot(req, res) {
  const session = await journalSession(req, res);
  if (!session) return;
  const journal = await import("../../lib/intuition-journal.mjs");
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "GET") {
      const id = String(req.query?.id || "");
      if (!journal.SHOT_ID_RE.test(id)) return res.status(400).json({ error: "bad picture id" });
      const buf = await store.rawGet(journal.SHOT_PREFIX + id);
      const type = buf ? journal.imageTypeOf(Buffer.from(buf)) : null;
      if (!type) return res.status(404).json({ error: "picture not found" });
      res.setHeader("Content-Type", type);
      // A picture id never changes what it points to, so this browser may keep
      // it (private: never a shared cache, and the service worker skips it).
      res.setHeader("Cache-Control", "private, max-age=604800, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", "inline");
      res.statusCode = 200;
      return res.end(Buffer.from(buf));
    }
    const shot = journal.decodeShot(req.body?.data);
    if (shot.error) return res.status(400).json({ error: shot.error });
    const id = journal.newShotId();
    await store.rawPut(journal.SHOT_PREFIX + id, shot.buf);
    return res.status(200).json({ ok: true, shot: { id, bytes: shot.buf.length, type: shot.type } });
  } catch (err) {
    console.error("journal picture failed", { message: String(err?.message || err) });
    return res.status(502).json({ error: "The picture could not be saved or read. Try again." });
  }
}

// --- Webull paper mirror ------------------------------------------------------
// POST /api/auth/webull-mirror  (Authorization: Bearer <trigger token>)
//   Runs lib/webull-mirror.mjs once: copies new record opens/closes into the
//   Webull PaperTrade account and saves webull-paper-ledger.json. The build
//   workflows call it after Top Picks publication and in the closing window.
//   The trigger token is derived from
//   R2_SECRET_ACCESS_KEY (already set in Vercel and GitHub), so no new secret
//   is shared between the two; the response carries counts only.
// GET  /api/auth/webull-mirror[?format=csv][&scope=engines|all]  (Owner session)
//   The trade log: { ledger summary, rows } or a CSV download. The default
//   scope is Top Picks' own trades; scope=engines is the strategy engines'
//   trades (lib/engines/), which share the paper account and are told apart
//   by `engine` on each trade; scope=all is both.
// The strategy engines' record (engines-record.json) joins the Top Picks
// record for every run. ENGINES_MIRROR=0 stops NEW engine trades entering the
// mirror; engine trades already in the ledger keep being managed and closed.
// Off unless WEBULL_MIRROR=on and the Webull paper keys are set. The client
// only talks to Webull's sandbox host, so it can't reach a live account.
async function webullFillRows(store) {
  try {
    const buf = await store.get("webull-paper-ledger.json");
    if (buf == null) return [];
    const { ledgerToFillRows, scopeLedger } = await import("../../lib/webull-mirror.mjs");
    const { projectWebullLedger, parseReset, RESET_KEYS } = await import('../../lib/track-record-reset.mjs');
    // Top Picks trades only: the strategy engines' fills live on their own record.
    return ledgerToFillRows(scopeLedger(projectWebullLedger(JSON.parse(buf.toString('utf8')), parseReset(await store.get(RESET_KEYS.webull))), "flagship"));
  } catch (err) {
    console.error("webull ledger read failed", { message: String(err?.message || err) });
    return [];
  }
}

// ENGINES_MIRROR=0 (Vercel) stops NEW strategy-engine trades entering the
// paper account. Unset = on.
const enginesMirrorOn = () => !["0", "off", "false", "no"].includes(String(process.env.ENGINES_MIRROR || "").trim().toLowerCase());
// Webull paper sizing (2026-11-19). Each is on unless Vercel or the Owner
// Settings "Live site" tab turns it off: WEBULL_SHARES (stock orders for
// engine share trades and the core engines), WEBULL_QTY (option quantities
// above one), WEBULL_PICKS_SIZING (Top Picks risk sizing). The Top Picks
// risk budget is the engines' ENGINES_RISK_USD (Owner Settings number, or a
// Vercel value), $2,000 when neither is set.
const envOn = (v) => !["0", "off", "false", "no"].includes(String(v ?? "").trim().toLowerCase());
// Webull's own data in the mirror (2026-11-19, wave 2 build A). Each is on
// unless Vercel or the Owner Settings "Live site" tab turns it off:
// WEBULL_CONTRACT_CHECK (option contracts checked against Webull's contract
// list before the first entry order, and Webull's price step),
// WEBULL_REAL_FEES (real fees read from Webull's order history after each
// run), WEBULL_STOCK_QUOTES (share orders priced off Webull's real-time stock
// snapshot, Yahoo as the check and the backup), WEBULL_TASTY_QUOTES (option
// orders priced off tastytrade's live quotes, 2026-12-10, Yahoo as the backup;
// needs TASTYTRADE_API_KEY in Vercel).
const mirrorDataSwitches = () => ({ contractCheck: envOn(process.env.WEBULL_CONTRACT_CHECK), realFees: envOn(process.env.WEBULL_REAL_FEES), stockQuotes: envOn(process.env.WEBULL_STOCK_QUOTES), tastyQuotes: envOn(process.env.WEBULL_TASTY_QUOTES) });
async function webullSizing(store) {
  const sizing = { shares: envOn(process.env.WEBULL_SHARES), quantities: envOn(process.env.WEBULL_QTY), picksSizing: envOn(process.env.WEBULL_PICKS_SIZING), coreCatchUp: envOn(process.env.WEBULL_CORE_CATCHUP), riskUsd: null };
  let saved = null, values = {};
  try {
    const { readOwnerSettingsDoc, OWNER_SETTINGS_KEY } = await import("../../lib/owner-settings.mjs");
    values = readOwnerSettingsDoc(await store.get(OWNER_SETTINGS_KEY)).values || {};
    saved = Number(values.ENGINES_RISK_USD);
  } catch { saved = null; values = {}; }
  const fromEnv = Number(String(process.env.ENGINES_RISK_USD ?? "").trim() || NaN);
  sizing.riskUsd = Number.isFinite(saved) && saved > 0 ? saved : Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : null;
  // Engine stock order range (Owner Settings WEBULL_STOCK_MIN_USD /
  // WEBULL_STOCK_MAX_USD, $10,000 to $250,000 unless changed since
  // 2026-11-23, $2,000 to $25,000 before; a Vercel value wins). An unreadable
  // settings file uses the defaults.
  // The Top Picks caps (Owner Settings WEBULL_PICKS_MAX_QTY, 1 to 200,
  // default 200, WEBULL_PICKS_MAX_PREMIUM_USD, default $200,000, and the put
  // caps WEBULL_PICKS_PUT_MAX_QTY 100 / WEBULL_PICKS_PUT_MAX_PREMIUM_USD
  // $100,000, since 2026-11-23; a Vercel value wins).
  const { stockRangeFromSettings, picksCapFromSettings } = await import("../../lib/webull-mirror.mjs");
  Object.assign(sizing, stockRangeFromSettings(values), picksCapFromSettings(values));
  // Per-engine sizing (2026-12-02, lib/engines/nav-sizing.mjs): Owner
  // Settings ENGINES_NAV_SIZING (on unless off), ENGINES_NAV_RISK_SCALE and
  // ACCOUNT_NAV_USD, a Vercel value winning, read the way the bake reads them.
  // Whether the Owner set the stock order range (else the account sets it).
  const { navSizingOn, navRiskScale, navFallback } = await import("../../lib/engines/nav-sizing.mjs");
  const pinned = (v) => v != null && String(v).trim() !== "";
  const val = (env, key) => (pinned(env) ? env : values?.[key] === false ? "0" : values?.[key] === true ? "1" : values?.[key] ?? "");
  const navEnv = {
    ENGINES_NAV_SIZING: val(process.env.ENGINES_NAV_SIZING, "ENGINES_NAV_SIZING"),
    ENGINES_NAV_RISK_SCALE: val(process.env.ENGINES_NAV_RISK_SCALE, "ENGINES_NAV_RISK_SCALE"),
    ACCOUNT_NAV_USD: val(process.env.ACCOUNT_NAV_USD, "ACCOUNT_NAV_USD"),
  };
  // Extended hours (2026-12-07, 23/5 trading): Owner Settings
  // ENGINES_EXTENDED (entries / exits / off), a Vercel value winning, read
  // the way the bake reads it. Share orders only; options stay 09:30-16:00.
  const { extendedMode } = await import("../../lib/extended-hours.mjs");
  sizing.extended = extendedMode({ ENGINES_EXTENDED: val(process.env.ENGINES_EXTENDED, "ENGINES_EXTENDED") });
  sizing.nav = { on: navSizingOn(navEnv), scale: navRiskScale(navEnv), fallback: navFallback(navEnv),
    stockMinSet: pinned(process.env.WEBULL_STOCK_MIN_USD) || pinned(values?.WEBULL_STOCK_MIN_USD),
    stockMaxSet: pinned(process.env.WEBULL_STOCK_MAX_USD) || pinned(values?.WEBULL_STOCK_MAX_USD) };
  return sizing;
}

async function webullMirror(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const mirror = await import("../../lib/webull-mirror.mjs");

  if (req.method === "GET") {
    const session = await getSession(req).catch(() => null);
    if (!session) return res.status(401).json({ error: "auth required" });
    if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
    try {
      const { store } = await import("../../lib/datastore.mjs");
      const buf = await store.get(mirror.LEDGER_KEY);
      const { projectWebullLedger, webullEngineRecord, parseReset, RESET_KEYS } = await import('../../lib/track-record-reset.mjs');
      const rawLedger = buf == null ? mirror.emptyLedger() : JSON.parse(buf.toString('utf8'));
      const scope = ["engines", "all"].includes(String(req.query?.scope || "")) ? String(req.query.scope) : "flagship";
      const ledger = mirror.scopeLedger(projectWebullLedger(rawLedger, parseReset(await store.get(RESET_KEYS.webull))), scope);
      const rows = mirror.ledgerToFillRows(ledger);
      if (req.query?.format === "orders") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="webull-order-attempts${scope === "flagship" ? "" : "-" + scope}.csv"`);
        res.statusCode = 200;
        return res.end(mirror.orderAttemptsToCsv(ledger));
      }
      if (req.query?.format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="webull-paper-trades${scope === "flagship" ? "" : "-" + scope}.csv"`);
        res.statusCode = 200;
        return res.end(mirror.fillRowsToCsv(rows));
      }
      const { describeObjectLease } = await import("../../lib/object-lease.mjs");
      let executionLock;
      try {
        if (store.backend !== "r2") executionLock = { state: "unsupported" };
        else {
          const lock = await store.rawGet("_stonks/leases/webull-paper.json");
          let value;
          try { value = lock == null ? null : JSON.parse(lock.toString("utf8")); }
          catch { value = null; }
          executionLock = describeObjectLease(lock == null ? null : { value });
        }
      } catch { executionLock = { state: "unavailable" }; }
      // Webull comparisons use the raw engine record, independently of the
      // on-site reporting exclusions. Never feed a report back to execution.
      const accBuf = await store.get('picks-accuracy.json');
      const rawRecord = accBuf == null ? {} : JSON.parse(accBuf.toString('utf8'));
      // The strategy engines' record: its trades share the paper account.
      let enginesRecord = null;
      try { const eb = await store.get("engines-record.json"); enginesRecord = eb == null ? null : JSON.parse(eb.toString("utf8")); } catch { enginesRecord = null; }
      // Engine trades, share trades included (stock orders since 2026-11-19).
      const engineRows = (list) => (Array.isArray(list) ? list : []).filter((e) => e?.engine && e.tradeId);
      const compareWith = scope === "engines" ? { builtAtIso: enginesRecord?.builtAtIso ?? null, open: engineRows(enginesRecord?.open), closed: engineRows(enginesRecord?.closed) }
        : scope === "all" ? { ...rawRecord, open: [...(rawRecord.open || []), ...engineRows(enginesRecord?.open)], closed: [...(rawRecord.closed || []), ...engineRows(enginesRecord?.closed)] }
        : rawRecord;
      const engineRecord = webullEngineRecord(compareWith, ledger);
      const { mirrorHealth } = await import('../../lib/webull-mirror-health.mjs');
      const enginesMirror = enginesMirrorOn();
      const sizing = await webullSizing(store);
      return res.status(200).json({
        scope,
        engineRecord,
        health: mirrorHealth({ acc: rawRecord, ledger: rawLedger, executionLock, enabled: String(process.env.WEBULL_MIRROR || "").trim().toLowerCase() === "on", engines: enginesRecord, enginesMirror, sharesMirror: sizing.shares }),
        executionLock,
        enginesMirror,
        sizing: { shares: sizing.shares, quantities: sizing.quantities, picksSizing: sizing.picksSizing, riskUsd: sizing.riskUsd ?? mirror.DEFAULT_RISK_USD, maxQty: mirror.MIRROR_MAX_QTY, picksMaxQty: sizing.picksMaxQty ?? mirror.PICKS_MAX_QTY, picksMaxPremiumUsd: sizing.picksMaxPremiumUsd ?? mirror.PICKS_MAX_PREMIUM_USD, picksPutMaxQty: sizing.picksPutMaxQty ?? mirror.PICKS_PUT_MAX_QTY, picksPutMaxPremiumUsd: sizing.picksPutMaxPremiumUsd ?? mirror.PICKS_PUT_MAX_PREMIUM_USD,
          stockMinUsd: sizing.stockMinUsd, stockMaxUsd: sizing.stockMaxUsd },
        webullData: { ...mirrorDataSwitches(), orderHistoryShape: rawLedger.orderHistoryShape ?? null, lastFeeSweep: rawLedger.lastFeeSweep ?? null },
        sharesGoLiveIso: ledger.sharesGoLiveIso ?? null,
        enabled: String(process.env.WEBULL_MIRROR || "").trim().toLowerCase() === "on",
        goLiveIso: ledger.goLiveIso,
        lastRunIso: ledger.lastRunIso,
        engineSnapshotIso: ledger.engineSnapshotIso ?? null,
        lastEndOfDayDeadlineIso: ledger.lastEndOfDayDeadlineIso ?? null,
        lastEndOfDayAudit: ledger.lastEndOfDayAudit ?? null,
        runs: (ledger.runs || []).slice(0, 10),
        reconciliation: ledger.reconciliation ? { checkedAtIso: ledger.reconciliation.checkedAtIso, status: ledger.reconciliation.status, alerts: ledger.reconciliation.alerts || [], failure: ledger.reconciliation.failure || null, externalGroups: ledger.reconciliation.externalGroups || 0 } : null,
        rows,
        trades: mirror.ledgerToTestTrades(ledger),
      });
    } catch (err) {
      console.error("webull mirror read failed", { message: String(err?.message || err) });
      return res.status(502).json({ error: "ledger unavailable" });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  const secret = process.env.R2_SECRET_ACCESS_KEY || "";
  const auth = String(req.headers.authorization || "");
  const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!secret || !given || !keyMatches(given, mirror.mirrorTriggerToken(secret))) {
    return res.status(404).json({ error: "not found" });
  }
  if (String(process.env.WEBULL_MIRROR || "").trim().toLowerCase() !== "on") return res.status(200).json({ ran: false, reason: "mirror off" });
  // Trimmed: a value pasted into Vercel with a trailing newline or space
  // would otherwise break the request signature.
  const env = (k) => String(process.env[k] || "").trim();
  const WEBULL_APP_KEY = env("WEBULL_APP_KEY"), WEBULL_APP_SECRET = env("WEBULL_APP_SECRET");
  const WEBULL_PAPER_ACCOUNT_ID = env("WEBULL_PAPER_ACCOUNT_ID"), WEBULL_ACCESS_TOKEN = env("WEBULL_ACCESS_TOKEN");
  if (!WEBULL_APP_KEY || !WEBULL_APP_SECRET || !WEBULL_PAPER_ACCOUNT_ID) {
    return res.status(200).json({ ran: false, reason: "webull paper keys not configured" });
  }
  try {
    const [{ store }, { createWebullClient }, { fetchContract, fetchQuote }, { tradingSessionAt }] = await Promise.all([
      import("../../lib/datastore.mjs"),
      import("../../lib/webull-client.mjs"),
      import("../../lib/yahoo.mjs"),
      import("../../lib/extended-hours.mjs"),
    ]);
    const lease = await store.withLease("webull-paper", async (guard) => {
      const leaseAt = Date.now();
      const [accBuf, ledgerBuf] = await Promise.all([store.get("picks-accuracy.json"), store.get(mirror.LEDGER_KEY)]);
      if (accBuf == null) return { ran: false, reason: "track record unavailable" };
      let acc = JSON.parse(accBuf.toString("utf8"));
      const ledger = ledgerBuf == null ? mirror.emptyLedger() : JSON.parse(ledgerBuf.toString("utf8"));
      if (acc.open?.some(r=>r.marketAdjustment)) {
        const [{approvedTopPicks,applyMarketAdmission},{topPicksLiveQuotes}]=await Promise.all([
          import('../../lib/top-picks-approval.mjs'),import('../top-picks.js')]);
        const approval=await approvedTopPicks({store,fetchLive:topPicksLiveQuotes}).catch(()=>null);
        acc=applyMarketAdmission(acc,approval,ledger);
      }
      // The strategy engines' trades join the run after Top Picks' own. An
      // unreadable engine record never stops the Top Picks mirror: engine
      // trades already in the ledger are held as they are for this run.
      let enginesRecord = null, enginesUnavailable = false;
      try {
        const eb = await store.get("engines-record.json");
        if (eb != null) {
          enginesRecord = JSON.parse(eb.toString("utf8"));
          if (!Array.isArray(enginesRecord?.open) || !Array.isArray(enginesRecord?.closed)) throw new Error("engines record malformed");
        }
      } catch (err) {
        console.error("engines record read failed", { message: String(err?.message || err) });
        enginesRecord = null; enginesUnavailable = true;
      }
      if (enginesRecord == null) enginesUnavailable = true;
      const sizing = await webullSizing(store);
      const client = createWebullClient({ appKey: WEBULL_APP_KEY, appSecret: WEBULL_APP_SECRET, accessToken: WEBULL_ACCESS_TOKEN || null, timeoutMs: 5000 });
      // The engines' extended-hours price pass (2026-12-07, 23/5 trading;
      // lib/webull-session.mjs, docs/engines.md "Extended hours"). Outside
      // the regular session every open engine SHARE trade is priced off
      // Webull's extended-hours or overnight book and the ones that hit a
      // price exit are closed, so the mirror sells them in this session. The
      // prices are queued in engines-session.json (request-time-exclusive);
      // the next bake replays them into the real record and state, because
      // the bake owns engines-record.json and its push would overwrite a
      // write from here. Nothing opens and nothing is learned here.
      let sessionPass = null;
      if (enginesRecord && sizing.extended !== "off") {
        try {
          const [ses, book, cfg] = await Promise.all([
            import("../../lib/webull-session.mjs"), import("../../lib/engines/book.mjs"), import("../../lib/engines/config.mjs")]);
          const nowMs = Date.now(), sessionId = tradingSessionAt(nowMs).id;
          // Batches the last bake already folded into the record are
          // cleared here: this key is the mirror's to write, and the bake
          // cannot clear it (no workflow pushes a request-time key).
          const read0 = ses.readSessionQueue(await store.get(ses.SESSION_QUEUE_KEY));
          let queue = enginesRecord.builtAtIso ? ses.clearAppliedBatches(read0, enginesRecord.builtAtIso) : read0;
          // Closes an earlier pass queued that no bake has folded in yet are
          // applied first (lib/webull-session.mjs sessionPassRecord), so a
          // trade this account already sold never reads as open again here.
          const extended = ["pre", "post", "night"].includes(sessionId);
          const base = ses.sessionPassRecord({ record: enginesRecord, queue, step: book.stepSessionBook });
          const symbols = extended ? ses.sessionSymbols(base.record, { isShares: cfg.isSharesTrade, isCore: (id) => !!cfg.ENGINES[id]?.core }) : [];
          const read = symbols.length ? await ses.fetchSessionQuotes(client, symbols, { nowMs, sessionId }) : { quotes: {}, calls: 0 };
          const pass = ses.sessionPassRecord({ record: enginesRecord, queue, quotes: read.quotes, sessionId, nowIso: new Date(nowMs).toISOString(), step: book.stepSessionBook });
          enginesRecord = pass.record;
          queue = pass.queue;
          if (extended) {
            const got = Object.keys(read.quotes).length;
            sessionPass = { session: sessionId, names: symbols.length, read: got, calls: read.calls, closed: pass.closed, pending: pass.pending };
            if (!got && symbols.length) sessionPass.why = "no extended-hours quote";
          }
          if (JSON.stringify(queue) !== JSON.stringify(read0)) { guard(); await store.put(ses.SESSION_QUEUE_KEY, JSON.stringify(queue)); }
        } catch (err) {
          if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err;
          console.error("engines session pass failed", { message: String(err?.message || err) });
          sessionPass = { failed: true };
        }
      }
      acc = mirror.mergeEngineTrades(acc, enginesRecord, ledger, { mirrorNew: enginesMirrorOn(), shares: sizing.shares });
      // The Owner controls and account limits (lib/owner-controls.mjs), read
      // fresh every run. An unreadable file holds nothing back except the
      // default account limits (the open engine stock cap).
      let openGate = null;
      try {
        const [oc, os] = await Promise.all([import("../../lib/owner-controls.mjs"), import("../../lib/owner-settings.mjs")]);
        const [ctlBuf, setBuf] = await Promise.all([store.get(oc.OWNER_CONTROLS_KEY), store.get(os.OWNER_SETTINGS_KEY)]);
        const nowMs = Date.now();
        const values = os.readOwnerSettingsDoc(setBuf).values;
        // Kill switch off (OWNER_CONTROLS): no control holds an open; the
        // account limits still apply.
        const active = oc.activeControls(oc.controlsEnabledFromSettings(values) ? oc.readOwnerControlsDoc(ctlBuf) : null, nowMs);
        // Per-engine sizing: with an account value and no Owner cap, open
        // engine stock is held to NAV.stockPct of the account in place of
        // the $1,000,000 default.
        let limits = oc.accountLimitsFromSettings(values);
        const navNow = mirror.navForMirror(ledger, sizing.nav, nowMs);
        if (navNow && !limits.sharesSet) {
          const { NAV } = await import("../../lib/engines/nav-sizing.mjs");
          limits = { ...limits, sharesUsd: Math.round((navNow.nav * NAV.stockPct) / 100), any: true };
        }
        openGate = oc.mirrorOpenGate(active, limits, { nowMs });
      } catch (err) {
        console.error("owner controls read failed", { message: String(err?.message || err) });
        // The default account limits still hold (the $1,000,000 open engine
        // stock cap, 2026-11-23) when the saved files cannot be read.
        try { const oc = await import("../../lib/owner-controls.mjs"); openGate = oc.mirrorOpenGate(null, oc.accountLimits({}), { nowMs: Date.now() }); } catch { openGate = null; }
      }
      const data = mirrorDataSwitches();
      const [{ makeContractCheck }, { makeWebullStockFetcher }, { backfillFees }] = await Promise.all([
        import("../../lib/webull-contracts.mjs"), import("../../lib/webull-quotes.mjs"), import("../../lib/webull-fees.mjs")]);
      // Share orders: Webull's stock snapshot first, Yahoo as the check and
      // the backup. Option orders: tastytrade's live quotes first (2026-12-10,
      // WEBULL_TASTY_QUOTES; real time, one call per batch of contracts), else
      // Yahoo as before (Webull's free option quotes are 15 minutes late). A
      // missing login, a failed call, a halted, empty or stale tastytrade
      // quote prices off Yahoo; the reply counts which (no symbols, no prices).
      const stockEvents = {}, optionEvents = {};
      let optionFetch = fetchContract;
      if (data.tastyQuotes) {
        try {
          const { liveContractFetcher } = await import("../../lib/tastytrade.mjs");
          optionFetch = liveContractFetcher({ yahoo: fetchContract, sessionOf: tradingSessionAt, maxCalls: 80,
            onEvent: (k) => { const key = `option quotes ${k}`; optionEvents[key] = (optionEvents[key] || 0) + 1; } }).fetchContract || fetchContract;
        } catch { optionFetch = fetchContract; }
      }
      // Outside the regular session a share order prices off Webull's
      // extended-hours or overnight book alone (2026-12-07; Yahoo has no
      // overnight book and its regular-session book would be hours old).
      const sessionNow = () => tradingSessionAt(Date.now()).id;
      const stockFetch = data.stockQuotes ? makeWebullStockFetcher(client, fetchQuote, { onEvent: (k) => { stockEvents[k] = (stockEvents[k] || 0) + 1; }, session: sessionNow })
        : (symbol) => (sessionNow() === "core" ? fetchQuote(symbol) : null);
      const quoteFn = mirror.makeQuoteFn(optionFetch, stockFetch);
      const checkpoint = async (next) => { guard(); await store.put(mirror.LEDGER_KEY, JSON.stringify(next)); };
      // The Owner's own hand-placed trades (2026-11-29, lib/owner-trades.mjs,
      // Owner Settings OWNER_TRADES): one read of Webull's order history
      // (its own endpoint, outside the mirror's counted calls) before the
      // mirror's work, saved to the Owner's own record, never to the ledger.
      // The mirror gets only what the Owner holds, so a hand trade is not
      // read as an unexplained holdings change. Anything that fails here
      // leaves `owner` null: the mirror then runs exactly as before.
      // If this run's read or save fails, the last saved record still
      // explains what the Owner was already known to hold.
      let owner = null, ownerScan = null, ownerParts = null, ot = null, known = null, ownerSells = null, handReads = null;
      if (envOn(process.env.OWNER_TRADES)) {
        try {
          ot = await import("../../lib/owner-trades.mjs");
          const nowMs = Date.now(), prev = ot.readOwnerRecord(await store.rawGet(ot.OWNER_TRADES_KEY), new Date(nowMs).toISOString());
          if (prev.unreadable) ownerScan = "record unreadable";
          else {
            known = prev;
            // Hand orders older than the scan's window are followed until they
            // fill or end (2026-12-28, with WEBULL_OWNER_ORDERS).
            if (envOn(process.env.WEBULL_OWNER_ORDERS)) handReads = mirror.handOrderReads(client, ledger);
            const scan = await ot.scanOwnerOrders({ client, accountId: WEBULL_PAPER_ACCOUNT_ID, record: prev, ledger, nowMs, check: guard, follow: handReads,
              topSets: ot.topPicksLegSets(acc, nowMs, mirror.mirrorLegs), context: ot.entryContext(acc, new Date(nowMs).toISOString()) });
            known = scan.record;
            ownerScan = scan.ok ? "read" : "partial";
            guard();
            await store.rawPut(ot.OWNER_TRADES_KEY, JSON.stringify(scan.record));
          }
        } catch (err) {
          if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err;
          console.error("owner trades scan failed", { message: String(err?.message || err) });
          ownerScan = "failed";
        }
        try { owner = ot && known ? ot.sleeveForMirror(known, ledger) : null; } catch { owner = null; ownerScan = "failed"; }
        // The Owner's P/L, so the engines' account value leaves it out
        // (2026-12-07, Owner Settings NAV_WITHOUT_OWNER). No record: none.
        try { ownerParts = ot && known ? ot.ownerPnlParts(known) : null; } catch { ownerParts = null; }
        // Before a sale: does an open order of the Owner's hold what the site
        // is about to sell (2026-12-24, Owner Settings WEBULL_OWNER_ORDERS)?
        if (ot && envOn(process.env.WEBULL_OWNER_ORDERS)) ownerSells = ot.ownerSellReader({ accountId: WEBULL_PAPER_ACCOUNT_ID, record: known });
      }
      const { summary } = await mirror.runWebullMirror({ client, accountId: WEBULL_PAPER_ACCOUNT_ID, acc, ledger, quoteFn, checkpoint, guard, endOfDayOnly: req.query?.mode === "eod", enginesUnavailable, openGate,
        sizing: mirror.navMirrorSizing({ ...sizing, riskUsd: sizing.riskUsd ?? mirror.DEFAULT_RISK_USD }, ledger, Date.now()), contractCheck: data.contractCheck ? makeContractCheck(client) : null, owner, ownerSells,
        // Exit chase and resting stops (built 2026-12-02, live 2026-12-04): on
        // unless Vercel or the Owner Settings "Live site" tab turns them off.
        execution: { exitChase: envOn(process.env.WEBULL_EXIT_CHASE), restingStops: envOn(process.env.WEBULL_SHARE_GUARD),
          // An Owner's hand sale of an engine's option adopted as its exit
          // (2026-12-11; needs the Owner's record, OWNER_TRADES).
          handCloses: envOn(process.env.WEBULL_HAND_CLOSE),
          // A sale Webull keeps refusing holds new buys in its own stock, not
          // in the whole account (2026-12-22).
          saleHold: envOn(process.env.WEBULL_SALE_HOLD) },
        // Extended hours (2026-12-07): share orders in the pre-market,
        // after-hours and overnight sessions (Owner Settings ENGINES_EXTENDED).
        extended: { mode: sizing.extended },
        // The engines and Top Picks size from the account value less the
        // Owner's own P/L (2026-12-07; lib/owner-trades.mjs ownerPnlAtMarks).
        ownerNav: { on: envOn(process.env.NAV_WITHOUT_OWNER), parts: ownerParts } });
      if (ownerScan) summary.ownerScan = ownerScan;
      // An old order of the Owner's found filled or ended goes into their
      // record, and the old orders not read yet are read with the calls the run
      // left over. The run is done: a lost lease only means it is not written.
      const found = known ? ownerSells?.updates() || [] : [];
      if (found.length || handReads) {
        try {
          const late = found.length ? ot.applyOrderUpdates(known, found) : known;
          // Not after a slow run: the function stops at 60 seconds.
          const rest = handReads && !summary.skipped && Date.now() - leaseAt < 40000 ? await ot.followOldOrders({ client: handReads.client, accountId: WEBULL_PAPER_ACCOUNT_ID, record: late, ledger, list: false, spare: handReads.left, check: guard }) : { record: late, asked: 0 };
          if (found.length || rest.asked) { guard(); await store.rawPut(ot.OWNER_TRADES_KEY, JSON.stringify(rest.record)); }
        } catch (err) { console.error("owner trades update failed", { message: String(err?.message || err) }); }
      }
      // Counts and the session name only (this reply reaches a public log).
      if (sessionPass) summary.enginesSession = sessionPass;
      if (Object.keys(stockEvents).length) summary.webullData = { ...(summary.webullData || {}), ...stockEvents };
      if (Object.keys(optionEvents).length) summary.webullData = { ...(summary.webullData || {}), ...optionEvents };
      // Real fees: one order-history read (only when a filled order lacks
      // its real fee), never blocking the run. Counts only in the reply.
      if (data.realFees && !summary.skipped) {
        try {
          const fees = await backfillFees({ client, accountId: WEBULL_PAPER_ACCOUNT_ID, ledger, check: guard });
          if (fees.calls) {
            ledger.lastFeeSweep = { atIso: new Date().toISOString(), ...fees };
            if (fees.applied) summary.webullData = { ...(summary.webullData || {}), "real fees added from order history": fees.applied };
            if (fees.error) summary.warnings = { ...(summary.warnings || {}), "order history unavailable - fees not updated": 1 };
            await checkpoint(ledger);
          }
        } catch (err) {
          // The mirror run itself is saved; a fee sweep that ran out of
          // lease time just waits for the next run.
          console.error("webull fee sweep failed", { message: String(err?.message || err), code: err?.code || null });
        }
      }
      return { ran: !summary.skipped, summary };
    });
    return res.status(200).json(lease.busy ? { ran: false, reason: "mirror already running", retryAfterMs: lease.retryAfterMs } : lease.result);
  } catch (err) {
    console.error("webull mirror failed", { message: String(err?.message || err), code: err?.code || null });
    // Only the bake's trigger sees this (bearer-gated) and prints it to a
    // public log, so it carries the error class, never Webull's text (which
    // can echo order details). A code bug's own message is safe and is what
    // makes it fixable.
    const webull = err?.name === "WebullError";
    return res.status(502).json({
      error: "mirror failed",
      code: err?.code || null,
      status: webull ? err?.status ?? null : null,
      kind: err?.name || null,
      detail: webull || err?.code === "ACCOUNT_NOT_FOUND" ? null : String(err?.message || "").slice(0, 120),
    });
  }
}

// --- Webull data runner (2026-11-19, docs/webull-data.md) ----------------------
// POST /api/auth/webull-data  (Authorization: Bearer <data trigger token>)
//   One ping of the daily runner (lib/webull-data/runner.mjs): works for at
//   most ~40 s under the per-group call caps, saves its cursor under
//   _stonks/webull-data/v1/ and answers counts only, { more, waitMs }.
//   .github/workflows/webull-data.yml pings it until done (after the close).
//   ?backfill=1 asks the first run's recent-expiry backfill again; 0 skips it.
// GET  /api/auth/webull-data  (Owner session): the status block (days saved,
//   contracts saved, last run, misses), never a price.
// Off unless WEBULL_DATA is on (unset = on; Vercel or the Owner Settings
// "Live site" switch can turn it off) and the Webull paper keys are set.
// Read-only: the client's data calls refuse any trading or account path.
async function webullData(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const { WEBULL_DATA_JOBS } = await import("../../lib/webull-data/jobs/index.mjs");
  // Each switch is on unless Vercel or the Owner Settings "Live site" tab
  // turns it off (applySiteSwitches has already applied the saved file).
  const switches = { WEBULL_DATA: envOn(process.env.WEBULL_DATA), WEBULL_OPTION_SAVER: envOn(process.env.WEBULL_OPTION_SAVER) };
  for (const j of WEBULL_DATA_JOBS) if (!(j.switchKey in switches)) switches[j.switchKey] = envOn(process.env[j.switchKey]);
  if (req.method === "GET") {
    const session = await getSession(req).catch(() => null);
    if (!session) return res.status(401).json({ error: "auth required" });
    if (session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
    try {
      const [{ store }, { readGz, webullDataKeys }, { statusView }] = await Promise.all([
        import("../../lib/datastore.mjs"), import("../../lib/webull-data/store.mjs"), import("../../lib/webull-data/runner.mjs")]);
      const state = await readGz(store, webullDataKeys.state());
      return res.status(200).json(statusView(state, { switches }));
    } catch (err) {
      console.error("webull data status failed", { message: String(err?.message || err) });
      return res.status(502).json({ error: "status unavailable" });
    }
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method not allowed" });
  }
  const secret = process.env.R2_SECRET_ACCESS_KEY || "";
  const auth = String(req.headers.authorization || "");
  const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const { webullDataTriggerToken } = await import("../../lib/webull-data/trigger.mjs");
  if (!secret || !given || !keyMatches(given, webullDataTriggerToken(secret))) return res.status(404).json({ error: "not found" });
  if (!switches.WEBULL_DATA) return res.status(200).json({ ran: false, more: false, reason: "runner off" });
  const env = (k) => String(process.env[k] || "").trim();
  const appKey = env("WEBULL_APP_KEY"), appSecret = env("WEBULL_APP_SECRET"), accessToken = env("WEBULL_ACCESS_TOKEN");
  if (!appKey || !appSecret) return res.status(200).json({ ran: false, more: false, reason: "webull keys not configured" });
  try {
    const [{ store }, { createWebullClient }, { runWebullData }] = await Promise.all([
      import("../../lib/datastore.mjs"), import("../../lib/webull-client.mjs"), import("../../lib/webull-data/runner.mjs")]);
    const client = createWebullClient({ appKey, appSecret, accessToken: accessToken || null, timeoutMs: 10000 });
    const q = req.query || {};
    const options = {
      maxContracts: env("WEBULL_OPTION_MAX_CONTRACTS"), strikeBand: env("WEBULL_OPTION_STRIKE_BAND"),
      minDte: env("WEBULL_OPTION_MIN_DTE"), maxDte: env("WEBULL_OPTION_MAX_DTE"),
      backfill: ["0", "1"].includes(String(q.backfill)) ? String(q.backfill) : "",
    };
    const lease = await store.withLease("webull-data", (guard) => runWebullData({ client, store, jobs: WEBULL_DATA_JOBS, guard, options,
      switchOn: (k) => switches[k] !== false }));
    if (lease.busy) return res.status(200).json({ ran: false, more: true, reason: "runner already running", waitMs: Math.min(60000, lease.retryAfterMs || 15000) });
    return res.status(200).json(lease.result);
  } catch (err) {
    console.error("webull data failed", { message: String(err?.message || err), code: err?.code || null });
    const webull = err?.name === "WebullError";
    return res.status(502).json({ error: "runner failed", code: err?.code || null, status: webull ? err?.status ?? null : null, kind: err?.name || null,
      detail: webull ? null : String(err?.message || "").slice(0, 120) });
  }
}

// --- Schwab sign-in (2026-12-13, lib/schwab.mjs) -----------------------------
// Read only: the stored sign-in is used for quotes, option chains, movers and
// market hours, and (Owner Settings MCP_SCHWAB_ACCOUNT, on by default) for the
// Owner's MCP account tools: balances, positions, order and transaction
// history. Nothing can place, change or cancel an order. The Owner opens
// /api/auth/schwab-login while signed in to Mingstreet, signs in at Schwab,
// and Schwab sends the browser back to /api/auth/schwab-callback. The code is
// swapped here, server-side; the refresh token is stored encrypted under a
// raw _stonks/ key. Nothing here logs a code or a token.
const SCHWAB_STATE_COOKIE = "ms_schwab_state";

async function schwabOwner(req) {
  if (process.env.PRIVATE_DATA_ENABLED !== "1") return { status: 404, error: "not found" };
  const session = await getSession(req).catch(() => null);
  if (!session) return { status: 401, error: "Sign in to Mingstreet as the Owner first, then open this link again." };
  if (session.tr !== true || session.tp !== true) return { status: 401, error: "Owner role required." };
  return { session };
}

function schwabPage(res, status, title, line) {
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.25rem">${esc(title)}</h1><p>${esc(line)}</p><p><a href="/">Back to Mingstreet</a></p></body>`);
}

async function schwabLogin(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ error: "method not allowed" }); }
  const owner = await schwabOwner(req);
  if (owner.error) return schwabPage(res, owner.status, "Schwab sign-in", owner.error);
  const sw = await import("../../lib/schwab.mjs");
  const creds = sw.parseSchwabCredentials(process.env);
  if (!creds) return schwabPage(res, 503, "Schwab sign-in", "SCHWAB_APP_KEY and SCHWAB_APP_SECRET are not set in Vercel yet.");
  // The state cookie has to live on the callback's host: start there.
  const cb = new URL(sw.schwabCallbackUrl(process.env));
  const here = new URL(baseUrl(req));
  if (cb.host !== here.host) return redirect(res, `${cb.origin}/api/auth/schwab-login`);
  const state = randomBytes(16).toString("hex");
  return redirect(res, sw.schwabAuthorizeUrl({ creds, state, env: process.env }),
    serializeCookie(SCHWAB_STATE_COOKIE, state, { maxAge: 600, secure: proto(req) === "https", sameSite: "Lax", path: "/api/auth" }));
}

async function schwabCallback(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ error: "method not allowed" }); }
  const clear = serializeCookie(SCHWAB_STATE_COOKIE, "", { maxAge: 0, secure: proto(req) === "https", sameSite: "Lax", path: "/api/auth" });
  res.setHeader("Set-Cookie", clear);
  const owner = await schwabOwner(req);
  if (owner.error) return schwabPage(res, owner.status, "Schwab sign-in", owner.error);
  const cookieState = parseCookies(req.headers?.cookie || "")[SCHWAB_STATE_COOKIE] || "";
  const queryState = typeof req.query?.state === "string" ? req.query.state : "";
  const sameState = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  // The state is required and must match the cookie this browser got at
  // schwab-login: a callback without it is refused (login CSRF, audit
  // 2026-12-13).
  if (!/^[0-9a-f]{32}$/.test(cookieState) || !/^[0-9a-f]{32}$/.test(queryState) || !sameState(queryState, cookieState)) {
    return schwabPage(res, 400, "Schwab sign-in", "This sign-in link has run out or was started elsewhere. Open /api/auth/schwab-login again.");
  }
  if (req.query?.error) return schwabPage(res, 400, "Schwab sign-in", "Schwab did not grant access. Nothing was stored.");
  const code = typeof req.query?.code === "string" ? req.query.code : "";
  const sw = await import("../../lib/schwab.mjs");
  const creds = sw.parseSchwabCredentials(process.env);
  if (!creds) return schwabPage(res, 503, "Schwab sign-in", "SCHWAB_APP_KEY and SCHWAB_APP_SECRET are not set in Vercel yet.");
  // The account tools open only for the Owner who signs in here; checked
  // before the code is swapped, so no token is minted for nothing.
  const by = sw.schwabSignerId(owner.session.sub);
  if (!by) return schwabPage(res, 400, "Schwab sign-in", "Your Mingstreet sign-in has no account id, so the Schwab sign-in could not be tied to you. Nothing was stored; sign in to Mingstreet with Discord and try again.");
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (typeof store.rawPut !== "function") return schwabPage(res, 503, "Schwab sign-in", "The private store is not set up, so the sign-in could not be kept.");
    if (!sw.schwabMayReplace(await sw.loadSchwabToken({ store, creds }), owner.session.sub)) return schwabPage(res, 409, "Schwab sign-in", "Another Owner's Schwab sign-in is active. Only they can replace it until it runs out. Nothing was stored.");
    const got = await sw.exchangeSchwabCode({ creds, code, env: process.env });
    const record = await sw.saveSchwabToken({ store, creds, refreshToken: got.refreshToken, by });
    const until = new Date(record.refreshExpiresAt).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
    return schwabPage(res, 200, "Schwab connected", `Mingstreet can read Schwab market data for the Owners and, for your own MCP account tools only, your balances, positions, orders and transactions until ${until} ET (Schwab's 7-day limit). It can't place, change or cancel an order. Owner Settings > Live site > "Schwab account data in the MCP" turns the account reads off. Sign in again before ${until} to keep it.`);
  } catch (err) {
    console.warn("schwab sign-in failed", { code: String(err?.code || "error") });
    return schwabPage(res, 502, "Schwab sign-in", `The sign-in could not be finished (${String(err?.code || "error")}). Nothing was stored; try again.`);
  }
}

async function schwabStatusRoute(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  const owner = await schwabOwner(req);
  if (owner.error) return res.status(owner.status).json({ error: owner.error });
  if (req.method !== "GET" && req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ error: "method not allowed" }); }
  const sw = await import("../../lib/schwab.mjs");
  const creds = sw.parseSchwabCredentials(process.env);
  try {
    const { store } = await import("../../lib/datastore.mjs");
    if (req.method === "POST") {
      if (!isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
      if (req.body?.op !== "forget") return res.status(400).json({ error: "op must be forget" });
      if (!sw.schwabMayReplace(await sw.loadSchwabToken({ store, creds }), owner.session.sub)) return res.status(403).json({ error: "only the Owner who signed in to Schwab can remove a live sign-in" });
      try { await sw.forgetSchwabToken({ store }); }
      catch (err) { if (err?.code === "BUSY") return res.status(409).json({ error: "busy, try again in a minute" }); throw err; }
      return res.status(200).json({ ok: true, signIn: { state: "none", connected: false } });
    }
    // Opened, not only read: a record the current app secret cannot open
    // reads "unreadable", as every reader sees it.
    const tok = await sw.loadSchwabToken({ store, creds });
    return res.status(200).json({
      appKeySet: !!creds,
      callback: sw.schwabCallbackUrl(process.env),
      loginPath: "/api/auth/schwab-login",
      readSwitch: sw.schwabEnabled(process.env),
      signIn: tok.status,
      // Only the Owner who signed in reads the account tools.
      accountReadsForYou: sw.schwabAccountReader(tok, owner.session.sub),
    });
  } catch (err) {
    return res.status(503).json({ error: "store unavailable", code: String(err?.code || "error") });
  }
}
