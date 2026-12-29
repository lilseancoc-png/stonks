import { isSportsOwner } from "./sports/access.mjs";
import { getSession } from "./session.mjs";
import { isSameOriginRequest } from "./discord-auth.mjs";

// Per-project switch cache. Keep one leased settings document so existing
// scheduled jobs still see their values and edits never overwrite the other site.
export function siteSettings(site, SITE_SWITCH_KEYS) {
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
  let siteSwitchCache = { at: 0, overrides: {} };
  async function refresh() {
    if (process.env.PRIVATE_DATA_ENABLED !== "1") { syncSiteSwitches({}); return; }
    if (Date.now() - siteSwitchCache.at > 30_000) {
      try {
        const [{ store }, settings] = await Promise.all([import("./datastore.mjs"), import("./owner-settings.mjs")]);
        siteSwitchCache = { at: Date.now(), overrides: settings.runtimeEnvOverrides(await store.get(settings.OWNER_SETTINGS_KEY)) };
      } catch (err) {
        console.warn("owner settings read failed", { message: String(err?.message || err) });
        siteSwitchCache = { at: Date.now(), overrides: siteSwitchCache.overrides };
      }
    }
    syncSiteSwitches(siteSwitchCache.overrides);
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
    const session = await getSession(req, { site }).catch(() => null);
    if (!session) return res.status(401).json({ error: "auth required" });
    if (site === "sports" ? !isSportsOwner(session) : session.tr !== true || session.tp !== true) return res.status(401).json({ error: "role required" });
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "method not allowed" });
    }
    if (req.method === "POST" && !isSameOriginRequest(req)) return res.status(403).json({ error: "forbidden" });
    const S = await import("./owner-settings.mjs");
    const body = req.method === "POST" ? (typeof req.body === "string" ? (() => { try { return JSON.parse(req.body); } catch { return null; } })() : req.body) : null;
    if (req.method === "POST") {
      const check = S.applyOwnerSettingsRequest(null, body, { site });
      if (check.error && body?.act !== "undo") return res.status(400).json({ error: check.error, ...(check.needsConfirm ? { needsConfirm: true } : {}) });
    }
    try {
      const { store } = await import("./datastore.mjs");
      const readApplied = async () => { try { const raw = await store.get(S.OWNER_SETTINGS_APPLIED_KEY); return raw == null ? null : JSON.parse(raw.toString("utf8")); } catch { return null; } };
      const view = async (doc) => S.ownerSettingsView(doc, { site, applied: site === "sports" ? null : await readApplied(), env: siteSwitchBase() });
      if (req.method === "GET") return res.status(200).json(await view(S.readOwnerSettingsDoc(await store.get(S.OWNER_SETTINGS_KEY))));
      // Read, change and save under the store's lease so two quick clicks (or
      // both owners at once) can't drop each other's change.
      const save = async (guard) => {
        const raw = await store.get(S.OWNER_SETTINGS_KEY);
        const current = raw == null ? null : JSON.parse(raw.toString("utf8"));
        if (current?.version != null && current.version !== S.OWNER_SETTINGS_VERSION) {
          return { error: "Settings version changed. Please update this deployment." };
        }
        const out = S.applyOwnerSettingsRequest(current, body, { site, at: new Date().toISOString(), by: session.name || null });
        if (out.error) return out;
        if (!out.unchanged) {
          if (guard) guard();
          await store.put(S.OWNER_SETTINGS_KEY, JSON.stringify(S.mergeStoredSettings(current, out.doc)));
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

  return { refresh, handle: ownerSettingsRoute };
}
