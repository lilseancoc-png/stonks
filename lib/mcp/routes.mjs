// The MCP routes arrive through vercel.json rewrites. Read the action (and
// the metadata kind / OAuth step) from the query when Vercel fills it in, and
// from the request path otherwise, whether that is the original public path
// (/mcp, /.well-known/..., /oauth/...) or the /api/auth/... destination.
export function mcpRouteOf(req) {
  let path = "", sp = new URLSearchParams();
  try { const u = new URL(req.url || "/", "http://x"); path = u.pathname; sp = u.searchParams; } catch { path = ""; }
  const q = { kind: sp.get("kind") || undefined, step: sp.get("step") || undefined, ...(req.query || {}) };
  path = path.replace(/\/+$/, "") || "/";
  if (q.action === "mcp" || path === "/mcp" || path === "/api/auth/mcp") return { action: "mcp" };
  // RFC 8414 / RFC 9728 paths, plus OpenID discovery (some clients only try that).
  if (/^\/\.well-known\/mcp(\.json|\/server-card\.json)$/.test(path)) return { action: "mcp-meta", kind: "card" };
  const meta = /^(?:\/mcp)?\/\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/mcp)?$/.exec(path);
  if (q.action === "mcp-meta" || meta || path === "/api/auth/mcp-meta") {
    const kind = q.kind || (meta ? (meta[1] === "oauth-protected-resource" ? "resource" : "as") : "as");
    return { action: "mcp-meta", kind };
  }
  const step = /^\/oauth\/(register|authorize|token)$/.exec(path);
  if (q.action === "mcp-oauth" || step || path === "/api/auth/mcp-oauth") return { action: "mcp-oauth", step: q.step || step?.[1] || "" };
  return null;
}

// The deployment selects the tool catalog. Neither URL nor request data can select it.
export async function serveMcp(req, res, mcpRoute, scope) {
  switch (mcpRoute.action) {
    case "mcp":
      return (await import("./server.mjs")).handleMcpRequest(req, res, { scope });
    case "mcp-meta": {
      if (mcpRoute.kind === "card") return (await import("./server.mjs")).serverCard(req, res, { scope });
      const oauth = await import("./oauth.mjs");
      return mcpRoute.kind === "resource"
        ? oauth.protectedResourceMetadata(req, res, { scope })
        : oauth.authorizationServerMetadata(req, res);
    }
    case "mcp-oauth": {
      const oauth = await import("./oauth.mjs");
      const step = mcpRoute.step;
      if (step === "register") return oauth.register(req, res);
      if (step === "authorize") return oauth.authorize(req, res, { scope });
      if (step === "token") return oauth.token(req, res);
      return res.status(404).json({ error: "not found" });
    }
  }
}
