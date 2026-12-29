// Shared Discord flow. The caller fixes the destination site, never a query string.
import { randomBytes } from "node:crypto";
import { serializeCookie, parseCookies, signSession, SESSION_COOKIE, STATE_COOKIE, SESSION_TTL_SEC } from "./session.mjs";

const DISCORD_AUTHORIZE = "https://discord.com/api/oauth2/authorize";
const TOKEN_URL = "https://discord.com/api/oauth2/token";
const memberUrl = (guildId) => `https://discord.com/api/users/@me/guilds/${guildId}/member`;

export function proto(req) {
  return String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
}
export function baseUrl(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto(req)}://${host}`;
}
export function isSameOriginRequest(req) {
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
export function redirect(res, location, cookies) {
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

// --- start OAuth -------------------------------------------------------------
export function login(req, res) {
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
export async function callback(req, res, site = "stocks") {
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
      const { completeMcpAuthorization } = await import("./mcp/oauth.mjs");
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
      site,
      name: user.global_name || user.username || "owner",
      tr: true,
      tp: true,
    });
    const sessionCookie = serializeCookie(SESSION_COOKIE, jwt, {
      maxAge: SESSION_TTL_SEC,
      secure,
      sameSite: "Lax",
    });
    return redirect(res, site === "sports" ? "/" : "/?tab=quant", [clearState, sessionCookie]);
  } catch (err) {
    console.error("discord-callback failed", { message: String(err?.message || err) });
    return redirect(res, "/welcome.html?denied=error", clearState);
  }
}

// --- logout ------------------------------------------------------------------
export function logout(req, res) {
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
