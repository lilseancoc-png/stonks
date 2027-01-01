// Shared public/Owner data response used by both api/data/* and the authenticated
// data mode on api/auth/me. Keeping validation, role checks, cache policy, and
// store access here prevents the compatibility route from drifting away from
// lib/premium-keys.mjs (the authorization source of truth).

import { DATA_INTERNAL_PREFIX, store } from "./datastore.mjs";
import { getSession } from "./session.mjs";
import { isPremiumKey, isRetiredKey, roleClaimForKey } from "./premium-keys.mjs";
import { sanitizePublicJsonText } from "./public-data-policy.mjs";

import { inFlight } from "./in-flight.mjs";

// Only successful, sanitized PUBLIC responses are reusable. Cache by the
// immutable object selected by the current manifest, never by ticker alone.
export function publicReader(source, maxBytes = 12 * 1024 * 1024) {
  const entries = new Map(), join = inFlight();
  let bytes = 0;
  const clean = (key, buf) => buf == null ? null :
    Buffer.from(sanitizePublicJsonText(key, buf.toString("utf8")) ?? buf);
  return async (key) => {
    let versioned = false;
    const buf = await source.get(key, { immutable(path, read) {
      versioned = true;
      if (entries.has(path)) return entries.get(path);
      return join(path, async () => {
        const value = clean(key, await read());
        if (value && value.length <= maxBytes) {
          while (entries.size >= 128 || bytes + value.length > maxBytes) {
            const oldest = entries.keys().next().value;
            bytes -= entries.get(oldest).length;
            entries.delete(oldest);
          }
          entries.set(path, value);
          bytes += value.length;
        }
        return value;
      });
    }});
    return versioned ? buf : clean(key, buf);
  };
}
const readPublic = publicReader(store);

// JSON-only, no traversal: the cheap allowlist defense for store keys.
export const DATA_KEY_RE = /^[A-Za-z0-9_./-]+\.json$/;

export async function serveDataKey(req, res, rawKey) {
  // Start every branch uncacheable. The only exception is a successful free
  // key, where the public cache policy is set immediately before the response.
  res.setHeader("Cache-Control", "no-store");

  if (process.env.PRIVATE_DATA_ENABLED !== "1") {
    return res.status(404).json({ error: "not found" });
  }

  const key = typeof rawKey === "string" ? rawKey : "";
  if (
    !key ||
    key.includes("..") ||
    key.split("/").some((segment) => segment === "." || segment === "") ||
    !DATA_KEY_RE.test(key) ||
    key.startsWith("/") ||
    key.startsWith(DATA_INTERNAL_PREFIX)
  ) {
    return res.status(400).json({ error: "bad key" });
  }

  // Removed features stay unreachable even while old immutable generations
  // and fallback-store objects age out. Stop before auth and storage access.
  // Only the site-specific settings handler may expose the filtered document.
  // Both data URLs must stop before reading any shared settings or history.
  if (isRetiredKey(key) || key === "owner-settings.json" || key === "owner-settings-applied.json") {
    return res.status(404).json({ error: "not found" });
  }

  const ownerProjection = req.query?.owner === "1";
  const premium = isPremiumKey(key) || ownerProjection; // Owner data never enters a public cache
  const roleClaim = ownerProjection ? ["tr", "tp"] : roleClaimForKey(key);
  if (premium) {
    res.setHeader("Cache-Control", "private, no-store");
    const session = await getSession(req).catch(() => null);
    if (!session) return res.status(401).json({ error: "auth required" });
    // Single-claim keys preserve the established legacy-session behavior: only
    // an explicit false denies. Multi-claim keys are deliberately stricter and
    // require every claim to be explicitly true (Quant Lab requires tr + tp).
    const roleClaims = Array.isArray(roleClaim) ? roleClaim : roleClaim ? [roleClaim] : [];
    const missingRole = Array.isArray(roleClaim)
      ? roleClaims.some((claim) => session[claim] !== true)
      : roleClaims.some((claim) => session[claim] === false);
    if (missingRole) {
      return res.status(401).json({ error: "role required" });
    }
  }

  try {
    const buf = await (premium ? store.get(key) : readPublic(key));
    if (buf == null) return res.status(404).json({ error: "not found" });
    if (!premium) {
      res.setHeader(
        "Cache-Control",
        "public, max-age=60, s-maxage=120, stale-while-revalidate=600",
      );
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.statusCode = 200;
    return res.end(buf);
  } catch (err) {
    res.setHeader("Cache-Control", "no-store");
    console.error("data read failed", { key, message: String(err?.message || err) });
    return res.status(502).json({ error: "data unavailable" });
  }
}
