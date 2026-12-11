// Alpaca market data client (2026-12-10, owner: "integrate all our new API
// into our site features and data"). READ-ONLY: GET requests to two fixed
// hosts, never an order, never an account change.
//
//   data.alpaca.markets        news, screeners, corporate actions, bars
//   paper-api.alpaca.markets   the option contract list (GET only; the key
//                              is a paper key, and this client refuses every
//                              path outside /v2/options/contracts there)
//
// The key lives in ONE GitHub secret, ALPACA_API_KEY, holding both the key ID
// and the secret as two name=value lines (the research thread's free-plan
// test, 2026-12-10). splitAlpacaSecret reads that shape, JSON, or two values
// with a separator; ALPACA_KEY_ID + ALPACA_SECRET_KEY (or the APCA_* names)
// work too. Nothing here prints a key, a secret or a URL with either in it:
// every error text goes through scrub(), and the public Actions log only ever
// sees counts.
//
// Free plan limits (verified 2026-12-10, run 48652971771): 200 requests a
// minute (x-ratelimit-limit), live full-market (SIP) quotes refused, SIP bars
// and quotes allowed when 16+ minutes old. Paid plans are ruled out by the
// owner, so nothing here asks for one.

export const ALPACA_DATA = "https://data.alpaca.markets";
export const ALPACA_PAPER = "https://paper-api.alpaca.markets";
const HOSTS = new Set(["data.alpaca.markets", "paper-api.alpaca.markets"]);
// 200 a minute on the free plan; 330 ms apart keeps us near 180.
export const ALPACA_MIN_GAP_MS = 330;
export const ALPACA_TIMEOUT_MS = 15000;

const off = (v) => /^(?:0|false|off|no)$/i.test(String(v ?? "").trim());
const isKeyId = (t) => /^[PAC]K[A-Z0-9]{10,}$/.test(String(t || ""));

// One secret holding both values -> { keyId, secret, format } or null.
// Same rules as scripts/alpaca-free-plan-test.mjs splitCombined (branch
// claude/alpaca-free-plan-test), which read the real secret on 2026-12-10.
export function splitAlpacaSecret(raw) {
  const v = String(raw ?? "").trim();
  if (!v) return null;
  try {
    const o = JSON.parse(v);
    if (o && typeof o === "object" && !Array.isArray(o)) {
      const vals = Object.entries(o).map(([k, x]) => [k.toLowerCase(), String(x).trim()]);
      const sec = vals.find(([k]) => /secret/.test(k));
      const key = vals.find(([k, x]) => (!sec || k !== sec[0]) && (/key.?id|api.?key$|^key$|^id$/.test(k) || isKeyId(x)));
      if (key && sec && key[1] && sec[1]) return { keyId: key[1], secret: sec[1], format: "json" };
    }
  } catch { /* not JSON */ }
  const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const kv = lines.map((l) => l.match(/^(?:export\s+)?["']?([A-Za-z_\- ]+)["']?\s*[:=]\s*["']?([^"'\s,]+)["']?,?$/)).filter(Boolean);
  if (kv.length >= 2) {
    const sec = kv.find((m) => /secret/i.test(m[1]));
    const key = kv.find((m) => m !== sec && (/key|id/i.test(m[1]) || isKeyId(m[2])));
    if (key && sec) return { keyId: key[2], secret: sec[2], format: "name=value lines" };
  }
  const toks = v.split(/[\s,;:|]+/).map((t) => t.replace(/^["']|["']$/g, "")).filter((t) => t.length >= 16);
  if (toks.length >= 2) {
    const key = toks.find(isKeyId) || toks[0];
    const sec = toks.filter((t) => t !== key).sort((a, b) => b.length - a.length)[0];
    if (key && sec) return { keyId: key, secret: sec, format: "two values" };
  }
  return null;
}

// The credentials from the environment, or null. `from` names the variable
// (never the value) so a log can say which one was used.
export function alpacaCredentials(env = process.env) {
  const pairs = [["ALPACA_KEY_ID", "ALPACA_SECRET_KEY"], ["APCA_API_KEY_ID", "APCA_API_SECRET_KEY"]];
  for (const [k, s] of pairs) {
    const keyId = String(env[k] || "").trim(), secret = String(env[s] || "").trim();
    if (keyId && secret) return { keyId, secret, from: `${k} + ${s}` };
  }
  const split = splitAlpacaSecret(env.ALPACA_API_KEY);
  if (split) return { keyId: split.keyId, secret: split.secret, from: `ALPACA_API_KEY (${split.format})` };
  return null;
}

// Master switch: ALPACA=0 (Owner Settings, Data sources) stops every Alpaca
// request; each part has its own switch on top (lib/alpaca/index.mjs).
export function alpacaOn(env = process.env) {
  return !off(env.ALPACA);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A paced, GET-only client. get(path, params) -> { status, body, error }.
// Never throws for an HTTP or network failure; `error` is scrubbed text.
// maxCalls bounds one bake's requests (a runaway page loop stops there).
export function createAlpacaClient({ env = process.env, creds = null, fetchImpl = globalThis.fetch, timeoutMs = ALPACA_TIMEOUT_MS, minGapMs = ALPACA_MIN_GAP_MS, maxCalls = 600, sleepImpl = sleep, nowImpl = Date.now } = {}) {
  const c = creds || alpacaCredentials(env);
  const secrets = c ? [c.keyId, c.secret].filter((x) => x && x.length >= 6) : [];
  const scrub = (text) => {
    let s = String(text ?? "");
    for (const x of secrets) s = s.split(x).join("[hidden]");
    return s;
  };
  const stats = { calls: 0, errors: 0, rateLimited: 0, status: {} };
  let last = 0;
  async function pace() {
    const wait = last + minGapMs - nowImpl();
    if (wait > 0) await sleepImpl(wait);
    last = nowImpl();
  }
  async function once(url) {
    await pace();
    stats.calls += 1;
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      const r = await fetchImpl(url, { method: "GET", headers: { "APCA-API-KEY-ID": c.keyId, "APCA-API-SECRET-KEY": c.secret, accept: "application/json", "user-agent": "mingstreet-data/1.0" }, signal: ctl?.signal });
      const text = await r.text();
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }
      return { status: r.status, body, text, retryAfter: Number(r.headers?.get?.("retry-after")) || null };
    } catch (err) {
      return { status: 0, body: null, text: String(err?.name === "AbortError" ? "timed out" : err?.message || err) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async function get(base, path, params = {}) {
    if (!c) return { status: 0, body: null, error: "no Alpaca key" };
    const url = new URL(path, base);
    if (!HOSTS.has(url.hostname) || url.protocol !== "https:") return { status: 0, body: null, error: "host not allowed" };
    if (url.hostname === "paper-api.alpaca.markets" && !/^\/v2\/options\/contracts(?:\/|$)/.test(url.pathname)) return { status: 0, body: null, error: "path not allowed on the trading host" };
    for (const [k, v] of Object.entries(params || {})) if (v != null && v !== "") url.searchParams.set(k, Array.isArray(v) ? v.join(",") : String(v));
    if (stats.calls >= maxCalls) return { status: 0, body: null, error: `call budget of ${maxCalls} used` };
    let res = await once(url.toString());
    // One wait-and-retry on a rate limit or a 5xx; nothing else is retried.
    if (res.status === 429 || res.status >= 500) {
      if (res.status === 429) stats.rateLimited += 1;
      await sleepImpl(Math.min(30000, (res.retryAfter || (res.status === 429 ? 6 : 2)) * 1000));
      if (stats.calls < maxCalls) res = await once(url.toString());
    }
    stats.status[res.status] = (stats.status[res.status] || 0) + 1;
    if (res.status !== 200) {
      stats.errors += 1;
      const msg = res.body?.message || res.body?.error || res.text || "";
      return { status: res.status, body: res.body, error: scrub(`HTTP ${res.status}${msg ? `: ${String(msg).slice(0, 160)}` : ""}`) };
    }
    return { status: 200, body: res.body, error: null };
  }
  return {
    ok: !!c,
    from: c?.from || null,
    stats,
    scrub,
    data: (path, params) => get(ALPACA_DATA, path, params),
    paper: (path, params) => get(ALPACA_PAPER, path, params),
  };
}
