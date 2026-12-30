// Shared Discord flow. The caller fixes the destination site, never a query string.
import { randomBytes } from "node:crypto";
import { serializeCookie, parseCookies, signSession, SESSION_COOKIE, STATE_COOKIE, SESSION_TTL_SEC } from "./session.mjs";

const DISCORD_AUTHORIZE = "https://discord.com/api/oauth2/authorize";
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
  const { ownerAuthConfigured, exchangeOwnerCode, completeMcpAuthorization } = await import("./mcp/oauth.mjs");
  if (!ownerAuthConfigured(process.env)) {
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
    const result = await exchangeOwnerCode(code, redirectUri, process.env);
    if (!result.check?.ok) return redirect(res, "/welcome.html?denied=" +
      (result.check?.reason || "error"), clearState);
    const user = result.check.user;
    if (await completeMcpAuthorization(req, res, {
      discordToken: result.token || { refresh_token: result.discord.dr },
      user, clearCookies: [clearState],
    })) return;

    // Each deployment signs a host-only session with its own key.
    const jwt = await signSession({ sub: user.id, site, name: user.name, tr: true, tp: true });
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
