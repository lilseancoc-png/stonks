// lib/schwab.mjs — Charles Schwab Trader API, read only (2026-12-13,
// owner: "begin integrating schwab and whatever it can do into our
// data/feature stack").
//
// READ-ONLY. The client reaches Schwab's OAuth token endpoint, the Market
// Data API (quotes, option chains, expirations, price history, movers,
// market hours, instruments) and, only when a caller asks for it with
// `accounts: true` (the Owner's MCP account tools, 2026-12-13, owner: "Make
// sure we use everything we get from the Schwab API"), a few GET endpoints of
// the Trader API: account balances and positions, order history and
// transactions. Every request is a GET to an allow-listed path; there is no
// code that posts, replaces or deletes an order, so nothing can be placed,
// changed or cancelled from here (the Schwab app's own order limit is 0 too).
// Account numbers never leave this module: callers see the last four digits;
// Schwab's account hashes stay in memory. The daily bake reads market data
// only; account data is read live for the Owner and never saved to a file.
//
// Sign-in: Schwab has no long-lived key. The Owner signs in once at Schwab
// (GET /api/auth/schwab-login, Owner session required), Schwab sends a code
// to /api/auth/schwab-callback, and the callback swaps it server-side for a
// refresh token (7 days, a hard limit set by Schwab) and an access token (30
// minutes). Only the refresh token is kept: encrypted (AES-256-GCM, key from
// HKDF over SCHWAB_APP_SECRET) in the private store under a raw `_stonks/`
// key that is never published, synced or archived (lib/data-archive-site.mjs
// and scripts/archive-export.mjs skip `_stonks/schwab/`). Access tokens live in
// memory only. After 7 days the Owner signs in again; until then every
// reader falls back to the source it used before (tastytrade, Yahoo).
//
// Credentials: SCHWAB_APP_KEY and SCHWAB_APP_SECRET (Vercel and the GitHub
// Actions secrets), or one SCHWAB_API_KEY secret holding both as name=value
// lines. Logs are public (GitHub Actions): nothing here prints a credential,
// a token or a code; errors are scrubbed and, on Actions, values are masked.
//
// Rate: Schwab allows about 120 market data requests a minute; requests are
// paced at least SCHWAB_PACE_MS apart and every client has a call budget.
//
// No AI call. Schwab market data is free with a Schwab account.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

export const SCHWAB_OAUTH_BASE = "https://api.schwabapi.com/v1/oauth";
export const SCHWAB_MARKET_BASE = "https://api.schwabapi.com/marketdata/v1";
export const SCHWAB_TRADER_BASE = "https://api.schwabapi.com/trader/v1";
export const SCHWAB_CALLBACK_DEFAULT = "https://mingstreet.app/api/auth/schwab-callback";
// The raw private-store key of the encrypted refresh token. Under _stonks/,
// so it is never published or synced into data/; the archive and the Mac and
// drive export skip _stonks/schwab/.
export const SCHWAB_TOKEN_KEY = "_stonks/schwab/v1/token.json";
export const SCHWAB_TOKEN_LEASE = "schwab-token";
// The Owner-only file the daily read writes (data/schwab.json).
export const SCHWAB_FILE_KEY = "schwab.json";
export const SCHWAB_FILE_VERSION = 1;
export const SCHWAB_REFRESH_DAYS = 7;
// Warn this long before the sign-in runs out.
export const SCHWAB_EXPIRING_MS = 2 * 86_400_000;
export const SCHWAB_PACE_MS = 550;
export const SCHWAB_QUOTES_PER_CALL = 100;
export const SCHWAB_MOVER_INDEXES = ["$SPX", "$COMPX", "$DJI"];
// A live option quote older than this is not used (the same bar as tastytrade).
export const SCHWAB_QUOTE_MAX_AGE_MS = 30 * 60_000;
// Saved quotes older than this are dropped from the file.
export const SCHWAB_CARRY_DAYS = 3;

const DAY_MS = 86_400_000;
// A quote time more than this ahead of the clock is not trusted.
const FUTURE_SKEW_MS = 60_000;
// A saved quote older than this (a long weekend plus a holiday) is stale.
export const SCHWAB_QUOTE_OLD_DAYS = 4;

// Whether the saved schwab.json is this build's read (scripts/build.mjs): on
// Actions only when the step stamped this run's id; off Actions, a read in
// the last 6 hours.
export function schwabFileIsThisRun(file, { env = process.env, builtMs = Date.now() } = {}) {
  if (!file || typeof file !== "object") return false;
  const runId = env.GITHUB_RUN_ID ? `${env.GITHUB_RUN_ID}.${env.GITHUB_RUN_ATTEMPT || "1"}` : null;
  if (runId) return file.runId === runId;
  const ranMs = Date.parse(file.ranAt || "");
  return Number.isFinite(ranMs) && builtMs - ranMs >= 0 && builtMs - ranMs < 6 * 3_600_000;
}
const isOff = (v) => ["0", "off", "false", "no"].includes(String(v ?? "").trim().toLowerCase());
const trim = (v) => String(v ?? "").trim();
const num = (v) => { if (v == null || v === "" || typeof v === "boolean") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const rd = (v, d = 2) => { const n = num(v); if (n == null) return null; const f = 10 ** d; return Math.round(n * f) / f; };
const isoOf = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

// The bake's switch (Owner Settings → Data & desks, SCHWAB): off reads nothing.
export const schwabEnabled = (env = process.env) => !isOff(env.SCHWAB);

export function schwabError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// --- Credentials -------------------------------------------------------------

// { appKey, appSecret } or null. The separate variables first, then the one
// combined secret (name=value lines or JSON). Never logs.
export function parseSchwabCredentials(env = process.env) {
  let appKey = trim(env.SCHWAB_APP_KEY), appSecret = trim(env.SCHWAB_APP_SECRET);
  const combined = trim(env.SCHWAB_API_KEY);
  if (combined && (!appKey || !appSecret)) {
    let pairs = [];
    try { const o = JSON.parse(combined); if (o && typeof o === "object" && !Array.isArray(o)) pairs = Object.entries(o).map(([k, v]) => [k, trim(v)]); } catch { pairs = []; }
    if (!pairs.length) {
      for (const line of combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        const m = line.match(/^["']?([A-Za-z_\- ]+?)["']?\s*[:=]\s*["']?(\S+?)["']?,?$/);
        if (m) pairs.push([m[1], m[2]]);
      }
    }
    for (const [name, v] of pairs) {
      const n = String(name).toLowerCase();
      if (/secret/.test(n)) appSecret ||= v;
      else if (/key|client.?id|^id$/.test(n)) appKey ||= v;
    }
  }
  if (!appKey || !appSecret) return null;
  return { appKey, appSecret };
}

export const schwabCallbackUrl = (env = process.env) => trim(env.SCHWAB_CALLBACK_URL) || SCHWAB_CALLBACK_DEFAULT;

// A short, non-secret fingerprint of the app key: tells a stored sign-in
// made under another app apart (a new app needs a new sign-in).
// Who signed in: a hash of the Mingstreet (Discord) account id, kept with the
// sealed record and bound into its encryption, so only that Owner reads the
// account tools (Owner ask 2026-12-13: LilSean should not see the balances).
export const schwabSignerId = (sub) => (typeof sub === "string" && sub && sub !== "owner-key" ? createHash("sha256").update(`schwab-signer|${sub}`).digest("hex").slice(0, 32) : null);
const schwabAad = (keyId, by) => Buffer.from(by ? `schwab|${keyId}|${by}` : `schwab|${keyId}`);

export const schwabKeyId = (creds) => (creds?.appKey ? createHash("sha256").update(`schwab-app|${creds.appKey}`).digest("hex").slice(0, 12) : null);

// On GitHub Actions, mask each value before anything else runs.
function maskOnActions(values, env = process.env) {
  if (env?.GITHUB_ACTIONS !== "true") return;
  for (const v of values) if (typeof v === "string" && v.length >= 8) process.stdout.write(`::add-mask::${v}\n`);
}

function makeScrub(secrets) {
  return (s) => {
    let out = String(s ?? "");
    for (const x of secrets) if (x && x.length >= 6) out = out.split(x).join("[hidden]");
    return out
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[token]")
      .replace(/(Bearer|Basic)\s+\S+/gi, "$1 [hidden]")
      .replace(/("?(?:access_token|refresh_token|id_token|code)"?\s*[:=]\s*)"?[^",&\s]+"?/gi, "$1[hidden]")
      .replace(/\s+/g, " ").slice(0, 240);
  };
}

// --- Sign-in (authorization code) ------------------------------------------

// The Schwab page the Owner opens to sign in. state ties the answer to the
// Owner's browser (a cookie); the callback checks it.
export function schwabAuthorizeUrl({ creds, state, env = process.env } = {}) {
  if (!creds?.appKey) throw schwabError("NO_CREDENTIALS", "no Schwab app key");
  const q = new URLSearchParams({ client_id: creds.appKey, redirect_uri: schwabCallbackUrl(env), response_type: "code" });
  if (state) q.set("state", state);
  return `${SCHWAB_OAUTH_BASE}/authorize?${q}`;
}

async function tokenCall({ creds, form, fetchImpl = globalThis.fetch, timeoutMs = 10_000, scrub, grantCode = "SIGN_IN_EXPIRED" }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res, text = "";
  try {
    res = await fetchImpl(`${SCHWAB_OAUTH_BASE}/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${creds.appKey}:${creds.appSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams(form).toString(),
      signal: ctl.signal,
    });
    text = await res.text();
  } catch (err) {
    throw schwabError("TOKEN_FAILED", `token call failed: ${scrub(err?.name === "AbortError" ? "timed out" : err?.message || err)}`);
  } finally { clearTimeout(timer); }
  let body = null; try { body = JSON.parse(text); } catch { body = null; }
  if (res.status !== 200 || typeof body?.access_token !== "string") {
    // invalid_grant on a refresh: the 7-day sign-in ran out or was revoked.
    // On a code swap it means a bad or already used code (BAD_CODE).
    const grant = /invalid_grant|refresh_token_authentication_error|unsupported_token_type/i.test(String(body?.error || "") + String(body?.error_description || ""));
    throw schwabError(grant ? grantCode : "TOKEN_FAILED", `token call failed: HTTP ${res.status} ${scrub(body?.error_description || body?.error || "")}`.trim());
  }
  return body;
}

// Swap the code from the callback for tokens. Returns { refreshToken,
// accessToken, expiresIn }; never logs.
export async function exchangeSchwabCode({ creds, code, env = process.env, fetchImpl, timeoutMs } = {}) {
  if (!creds) throw schwabError("NO_CREDENTIALS", "no Schwab app key");
  const c = trim(code);
  if (!c || c.length > 2048) throw schwabError("BAD_CODE", "no sign-in code");
  const scrub = makeScrub([creds.appKey, creds.appSecret, c]);
  const body = await tokenCall({ creds, form: { grant_type: "authorization_code", code: c, redirect_uri: schwabCallbackUrl(env) }, fetchImpl, timeoutMs, scrub, grantCode: "BAD_CODE" });
  if (typeof body.refresh_token !== "string" || !body.refresh_token) throw schwabError("TOKEN_FAILED", "token call returned no refresh token");
  return { refreshToken: body.refresh_token, accessToken: body.access_token, expiresIn: num(body.expires_in) || 1800 };
}

// --- Token vault ------------------------------------------------------------

function vaultKey(creds) {
  return Buffer.from(hkdfSync("sha256", Buffer.from(creds.appSecret, "utf8"), Buffer.from("mingstreet-schwab-vault", "utf8"), Buffer.from("refresh-token v1", "utf8"), 32));
}

// The stored record: plain metadata (no secret) beside the sealed token.
export function sealSchwabToken({ creds, refreshToken, issuedAtMs = Date.now(), refreshExpiresAtMs = null, by = null } = {}) {
  if (!creds?.appSecret || !refreshToken) throw schwabError("NO_TOKEN", "nothing to store");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", vaultKey(creds), iv);
  cipher.setAAD(schwabAad(schwabKeyId(creds), by));
  const data = Buffer.concat([cipher.update(String(refreshToken), "utf8"), cipher.final()]);
  return {
    v: 1,
    alg: "A256GCM",
    keyId: schwabKeyId(creds),
    ...(by ? { by } : {}),
    issuedAt: isoOf(issuedAtMs),
    refreshExpiresAt: isoOf(refreshExpiresAtMs ?? issuedAtMs + SCHWAB_REFRESH_DAYS * DAY_MS),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

// The refresh token, or null when the record is missing, from another app,
// or does not open with this secret. Never throws, never logs.
export function openSchwabToken(record, creds) {
  try {
    if (!record || record.v !== 1 || !creds?.appSecret || record.keyId !== schwabKeyId(creds)) return null;
    const d = createDecipheriv("aes-256-gcm", vaultKey(creds), Buffer.from(record.iv, "base64"));
    d.setAAD(schwabAad(record.keyId, typeof record.by === "string" ? record.by : null));
    d.setAuthTag(Buffer.from(record.tag, "base64"));
    const out = Buffer.concat([d.update(Buffer.from(record.data, "base64")), d.final()]).toString("utf8");
    return out || null;
  } catch { return null; }
}

export function parseSchwabRecord(buf) {
  if (buf == null) return null;
  try { const o = JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)); return o && typeof o === "object" ? o : null; } catch { return null; }
}

// Where the sign-in stands, from the record's plain metadata only.
// { state: "none" | "connected" | "expiring" | "expired" | "other-app", ... }
export function schwabStatus(record, nowMs = Date.now(), creds = null) {
  if (!record || record.v !== 1) return { state: "none", connected: false };
  if (creds && record.keyId !== schwabKeyId(creds)) return { state: "other-app", connected: false, issuedAt: record.issuedAt || null };
  const exp = Date.parse(record.refreshExpiresAt || "");
  if (!Number.isFinite(exp)) return { state: "none", connected: false };
  const left = exp - nowMs;
  const base = { issuedAt: record.issuedAt || null, expiresAt: record.refreshExpiresAt, hoursLeft: Math.max(0, Math.round(left / 360_000) / 10), daysLeft: Math.max(0, Math.round(left / 8_640_000) / 10) };
  if (left <= 0) return { ...base, state: "expired", connected: false };
  return { ...base, state: left <= SCHWAB_EXPIRING_MS ? "expiring" : "connected", connected: true };
}

// Can this Owner (session or MCP `sub`) read the account tools? Only when the
// sign-in is live and was made by them. One predicate for the tools and the
// status route (audit round 4).
export function schwabAccountReader(tok, sub) {
  const by = typeof tok?.record?.by === "string" ? tok.record.by : null;
  return !!(tok?.refreshToken && by && by === schwabSignerId(sub));
}
// May this Owner replace or forget the stored sign-in? A live sign-in only
// by the Owner who made it; one that ran out, can't be opened or has no
// signer, by any Owner (audit round 4: a co-owner could cut off the link).
export function schwabMayReplace(tok, sub) {
  const by = typeof tok?.record?.by === "string" ? tok.record.by : null;
  if (!tok?.refreshToken || !by) return true;
  return by === schwabSignerId(sub);
}

// Read the stored record and open it: { record, refreshToken, status }.
export async function loadSchwabToken({ store, creds, nowMs = Date.now() } = {}) {
  if (!store || typeof store.rawGet !== "function") return { record: null, refreshToken: null, status: { state: "none", connected: false } };
  const record = parseSchwabRecord(await store.rawGet(SCHWAB_TOKEN_KEY));
  const status = schwabStatus(record, nowMs, creds);
  const refreshToken = status.connected ? openSchwabToken(record, creds) : null;
  if (status.connected && !refreshToken) return { record, refreshToken: null, status: { ...status, state: "unreadable", connected: false } };
  return { record, refreshToken, status };
}

// Save a new sign-in (callback) or a rotated refresh token (keeps the
// original 7-day end: Schwab does not extend it on refresh).
export async function saveSchwabToken({ store, creds, refreshToken, issuedAtMs = Date.now(), refreshExpiresAtMs = null, onlyIfIssuedAt = null, by = null } = {}) {
  const record = sealSchwabToken({ creds, refreshToken, issuedAtMs, refreshExpiresAtMs, by });
  // A rotation (onlyIfIssuedAt set) rewrites the record only while it is the
  // same sign-in: never over a newer sign-in, never after a forget.
  const write = async () => {
    if (onlyIfIssuedAt != null) {
      const cur = parseSchwabRecord(await store.rawGet(SCHWAB_TOKEN_KEY));
      if (!cur || cur.issuedAt !== onlyIfIssuedAt) return;
    }
    await store.rawPut(SCHWAB_TOKEN_KEY, JSON.stringify(record));
  };
  await underLease(store, write);
  return record;
}

// The token lease: a busy lease (another sign-in, a forget or a rotation in
// flight) is an error, never a silent no-op (audit round 2, 2026-12-13).
async function underLease(store, fn) {
  if (store.backend === "r2" && typeof store.withLease === "function") {
    const res = await store.withLease(SCHWAB_TOKEN_LEASE, fn);
    if (res?.busy) throw schwabError("BUSY", "the Schwab sign-in is being updated; try again in a minute");
    return res?.result;
  }
  return fn();
}

// --- Client ------------------------------------------------------------------

// Access tokens live 30 minutes. A warm Vercel instance reuses one between
// requests; keyed by a hash of the refresh token, never the token itself.
const TOKEN_CACHE = new Map();
export function clearSchwabTokenCache() { TOKEN_CACHE.clear(); }

// Forget the stored sign-in (Owner, /api/auth/schwab-status POST): under the
// same lease as a save, so a rotation in flight cannot write it back, and
// this instance's cached access token goes too. Other warm instances keep
// theirs for at most its 30 minutes; Schwab has no revoke call for it.
export async function forgetSchwabToken({ store } = {}) {
  await underLease(store, () => store.rawDel(SCHWAB_TOKEN_KEY));
  clearSchwabTokenCache();
}

// Allowed paths, GET only. Market data always; the Trader API's read-only
// account paths only for a client made with accounts: true.
const MARKET_PATH = /^\/(quotes|chains|expirationchain|pricehistory|movers\/\$?[A-Z.]+|markets|instruments)(\?|$)/;
const ACCOUNT_PATH = /^\/(accounts\/accountNumbers|accounts|accounts\/[A-Za-z0-9]{16,128}|accounts\/[A-Za-z0-9]{16,128}\/(orders|transactions)|orders)(\?|$)/;
// Schwab's transaction types (the API needs at least one).
export const SCHWAB_TXN_TYPES = ["TRADE", "RECEIVE_AND_DELIVER", "DIVIDEND_OR_INTEREST", "ACH_RECEIPT", "ACH_DISBURSEMENT", "CASH_RECEIPT", "CASH_DISBURSEMENT", "ELECTRONIC_FUND", "WIRE_OUT", "WIRE_IN", "JOURNAL", "MEMORANDUM", "MARGIN_CALL", "MONEY_MARKET", "SMA_ADJUSTMENT"];
export const SCHWAB_ORDER_STATUSES = ["AWAITING_PARENT_ORDER", "AWAITING_CONDITION", "AWAITING_STOP_CONDITION", "AWAITING_MANUAL_REVIEW", "ACCEPTED", "AWAITING_UR_OUT", "PENDING_ACTIVATION", "QUEUED", "WORKING", "REJECTED", "PENDING_CANCEL", "CANCELED", "PENDING_REPLACE", "REPLACED", "FILLED", "EXPIRED", "NEW", "AWAITING_RELEASE_TIME", "PENDING_ACKNOWLEDGEMENT", "PENDING_RECALL", "UNKNOWN"];

// createSchwabClient({ creds, refreshToken }) -> { quotes, chain, priceHistory,
// movers, marketHours, get, stats, ready }. maxCalls bounds the requests
// (token calls included); a failed token call stops the client (callers fall
// back). onRotate(newRefreshToken) is called if Schwab returns a new one.
export function createSchwabClient({
  creds, refreshToken, fetchImpl = globalThis.fetch, timeoutMs = 8000, maxCalls = Infinity, env = process.env,
  now = () => Date.now(), paceMs = SCHWAB_PACE_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRotate = null,
  accounts: accountsAllowed = false,
} = {}) {
  const secrets = [creds?.appKey, creds?.appSecret, refreshToken].filter(Boolean);
  maskOnActions(secrets, env);
  const scrub = makeScrub(secrets);
  const stats = { calls: 0, ok: 0, failed: 0, tokenCalls: 0, errors: [] };
  const note = (msg) => { if (stats.errors.length < 5) stats.errors.push(scrub(msg)); };
  const cacheKey = refreshToken ? createHash("sha256").update(`schwab|${refreshToken}`).digest("hex").slice(0, 24) : null;
  let dead = null;
  let lastAt = 0;
  async function pace() {
    const wait = lastAt + paceMs - now();
    if (wait > 0) await sleep(wait);
    lastAt = now();
  }
  async function token(force = false) {
    if (!creds) throw schwabError("NO_CREDENTIALS", "no Schwab app key");
    if (!refreshToken) throw schwabError("NOT_SIGNED_IN", "no Schwab sign-in stored");
    if (dead) throw dead;
    const hit = force ? null : TOKEN_CACHE.get(cacheKey);
    if (hit && hit.expMs - now() > 60_000) { if (!secrets.includes(hit.token)) secrets.push(hit.token); return hit.token; }
    if (stats.calls >= maxCalls) throw schwabError("BUDGET", "Schwab call budget reached");
    stats.calls++; stats.tokenCalls++;
    let body;
    try {
      body = await tokenCall({ creds, form: { grant_type: "refresh_token", refresh_token: refreshToken }, fetchImpl, timeoutMs, scrub });
    } catch (err) {
      stats.failed++;
      dead = schwabError(err.code || "TOKEN_FAILED", scrub(err.message));
      note(dead.message);
      throw dead;
    }
    stats.ok++;
    secrets.push(body.access_token);
    maskOnActions([body.access_token], env);
    if (typeof body.refresh_token === "string" && body.refresh_token && body.refresh_token !== refreshToken) {
      secrets.push(body.refresh_token);
      maskOnActions([body.refresh_token], env);
      if (typeof onRotate === "function") { try { await onRotate(body.refresh_token); } catch { note("could not store a rotated refresh token"); } }
    }
    const life = num(body.expires_in) > 0 ? num(body.expires_in) : 1800;
    TOKEN_CACHE.set(cacheKey, { token: body.access_token, expMs: now() + life * 1000 });
    return body.access_token;
  }
  async function get(path, retried = false, freshToken = false) {
    const isMarket = MARKET_PATH.test(path);
    const isAccount = !isMarket && accountsAllowed && ACCOUNT_PATH.test(path);
    if (!isMarket && !isAccount) throw schwabError("PATH_REFUSED", accountsAllowed ? "only read-only Schwab paths are allowed" : "only Schwab market data paths are allowed");
    const tok = await token(freshToken);
    if (stats.calls >= maxCalls) throw schwabError("BUDGET", "Schwab call budget reached");
    stats.calls++;
    await pace();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res, text = "";
    try {
      res = await fetchImpl((isMarket ? SCHWAB_MARKET_BASE : SCHWAB_TRADER_BASE) + path, { method: "GET", headers: { authorization: `Bearer ${tok}`, accept: "application/json" }, signal: ctl.signal });
      text = await res.text();
    } catch (err) {
      stats.failed++;
      const e = schwabError("NETWORK", `GET ${scrub(path.split("?")[0])}: ${scrub(err?.name === "AbortError" ? "timed out" : err?.message || err)}`);
      note(e.message);
      throw e;
    } finally { clearTimeout(timer); }
    // An expired access token: one fresh token call, one retry. A 429 or a
    // server error: one retry after a pause.
    // Only a 401 asks for a new access token; a 429 or 5xx reuses it.
    if (res.status === 401 && !retried) { TOKEN_CACHE.delete(cacheKey); return get(path, true, true); }
    if ((res.status === 429 || res.status >= 500) && !retried) { await sleep(res.status === 429 ? 2_000 : 500); return get(path, true, false); }
    let body = null; try { body = JSON.parse(text); } catch { body = null; }
    if (res.status !== 200) {
      stats.failed++;
      const msg = body?.errors?.[0]?.detail || body?.errors?.[0]?.title || body?.message || body?.error || "";
      const e = schwabError(`HTTP_${res.status}`, `GET ${scrub(path.split("?")[0])}: HTTP ${res.status} ${scrub(msg)}`.trim());
      note(e.message);
      throw e;
    }
    stats.ok++;
    return body;
  }
  const stop = (err) => ["TOKEN_FAILED", "SIGN_IN_EXPIRED", "NO_CREDENTIALS", "NOT_SIGNED_IN", "BUDGET"].includes(err?.code);
  // Quotes for many symbols, SCHWAB_QUOTES_PER_CALL a call -> { rows, errors }.
  async function quotes(symbols) {
    const list = [...new Set((symbols || []).map(toSchwabSymbol).filter(Boolean))];
    const rows = {}, errors = [];
    for (let i = 0; i < list.length; i += SCHWAB_QUOTES_PER_CALL) {
      const part = list.slice(i, i + SCHWAB_QUOTES_PER_CALL);
      try {
        const body = await get(`/quotes?${new URLSearchParams({ symbols: part.join(","), fields: "quote,reference", indicative: "false" })}`);
        for (const [sym, it] of Object.entries(body || {})) {
          if (sym === "errors") continue;
          const row = normalizeSchwabQuote(it, sym);
          if (row) rows[fromSchwabSymbol(row.symbol)] = row;
        }
      } catch (err) {
        errors.push(err.message);
        if (stop(err)) break;
      }
    }
    return { rows, errors };
  }
  // One expiry and strike of one stock's chain, with the stock's price.
  async function chain(symbol, { side = null, strike = null, from = null, to = null, strikeCount = null } = {}) {
    const s = toSchwabSymbol(symbol);
    if (!s) throw schwabError("SYMBOL", "not a symbol Schwab can quote");
    const q = new URLSearchParams({ symbol: s, includeUnderlyingQuote: "true", strategy: "SINGLE" });
    if (side) q.set("contractType", /^p/i.test(side) ? "PUT" : "CALL");
    if (num(strike) != null) q.set("strike", String(num(strike)));
    if (from) q.set("fromDate", from);
    if (to) q.set("toDate", to);
    if (num(strikeCount) != null) q.set("strikeCount", String(num(strikeCount)));
    return get(`/chains?${q}`);
  }
  async function priceHistory(symbol, { periodType = "day", period = 1, frequencyType = "minute", frequency = 1, extended = false } = {}) {
    const s = toSchwabSymbol(symbol);
    if (!s) throw schwabError("SYMBOL", "not a symbol Schwab can quote");
    const q = new URLSearchParams({ symbol: s, periodType, period: String(period), frequencyType, frequency: String(frequency), needExtendedHoursData: String(!!extended) });
    const body = await get(`/pricehistory?${q}`);
    return normalizeSchwabCandles(body);
  }
  async function movers(index, sort = "PERCENT_CHANGE_UP") {
    if (!SCHWAB_MOVER_INDEXES.includes(index)) throw schwabError("INDEX", "unknown movers index");
    const body = await get(`/movers/${encodeURIComponent(index).replace(/%24/g, "$")}?${new URLSearchParams({ sort, frequency: "0" })}`);
    return normalizeSchwabMovers(body);
  }
  async function marketHours(date = null) {
    const q = new URLSearchParams({ markets: "equity,option" });
    if (date) q.set("date", date);
    return normalizeSchwabHours(await get(`/markets?${q}`));
  }
  async function expirationChain(symbol) {
    const s = toSchwabSymbol(symbol);
    if (!s) throw schwabError("SYMBOL", "not a symbol Schwab can quote");
    const body = await get(`/expirationchain?${new URLSearchParams({ symbol: s })}`);
    return (Array.isArray(body?.expirationList) ? body.expirationList : []).map((e) => ({ expiry: String(e.expirationDate || "").slice(0, 10), dte: num(e.daysToExpiration), type: e.expirationType || null, standard: e.standard !== false })).filter((e) => e.expiry);
  }
  async function instrument(symbol, projection = "fundamental") {
    const s = toSchwabSymbol(symbol);
    if (!s) throw schwabError("SYMBOL", "not a symbol Schwab can quote");
    const body = await get(`/instruments?${new URLSearchParams({ symbol: s, projection })}`);
    return (Array.isArray(body?.instruments) ? body.instruments : []).map(normalizeSchwabInstrument).filter(Boolean);
  }
  // --- read-only account data (accounts: true) ---
  // last4 -> hash, in memory only.
  let hashes = null;
  async function accountHashes() {
    if (hashes) return hashes;
    const body = await get("/accounts/accountNumbers");
    hashes = new Map();
    for (const a of Array.isArray(body) ? body : []) {
      const n = String(a?.accountNumber || ""), h = String(a?.hashValue || "");
      if (n && h) { for (const x of [n, h]) if (!secrets.includes(x)) secrets.push(x); hashes.set(n.slice(-4), h); }
    }
    return hashes;
  }
  const hashFor = async (last4) => {
    const m = await accountHashes();
    const h = m.get(String(last4 || "").replace(/\D/g, "").slice(-4));
    if (!h) throw schwabError("ACCOUNT", "no Schwab account ends in those four digits");
    return h;
  };
  async function accountsList({ positions = true } = {}) {
    await accountHashes();
    const body = await get(`/accounts${positions ? "?fields=positions" : ""}`);
    return (Array.isArray(body) ? body : []).map(normalizeSchwabAccount).filter(Boolean);
  }
  async function orders({ account = null, fromMs, toMs, status = null, maxResults = 100 } = {}) {
    const q = new URLSearchParams({ fromEnteredTime: new Date(fromMs).toISOString(), toEnteredTime: new Date(toMs).toISOString(), maxResults: String(Math.min(3000, Math.max(1, maxResults | 0))) });
    if (status) q.set("status", status);
    const path = account ? `/accounts/${await hashFor(account)}/orders?${q}` : `/orders?${q}`;
    const body = await get(path);
    return (Array.isArray(body) ? body : []).map(normalizeSchwabOrder).filter(Boolean);
  }
  async function transactions({ account, fromMs, toMs, types = SCHWAB_TXN_TYPES, symbol = null } = {}) {
    const q = new URLSearchParams({ startDate: new Date(fromMs).toISOString(), endDate: new Date(toMs).toISOString(), types: types.join(",") });
    if (symbol) q.set("symbol", toSchwabSymbol(symbol) || "");
    const body = await get(`/accounts/${await hashFor(account)}/transactions?${q}`);
    return (Array.isArray(body) ? body : []).map(normalizeSchwabTransaction).filter(Boolean);
  }
  return {
    get, quotes, chain, priceHistory, movers, marketHours, expirationChain, instrument,
    ...(accountsAllowed ? { accountsList, orders, transactions, accountLast4s: async () => [...(await accountHashes()).keys()] } : {}),
    stats, scrub, get ready() { return !!creds && !!refreshToken && !dead; },
  };
}

// --- Symbols -----------------------------------------------------------------

// Schwab writes a class share as BRK/B and an index with a leading $.
export const toSchwabSymbol = (sym) => {
  const s = trim(sym).toUpperCase();
  if (/^\$[A-Z]{2,6}$/.test(s)) return s;
  return /^[A-Z0-9]{1,6}([./-][A-Z])?$/.test(s) ? s.replace(/[.-]/, "/") : null;
};
export const fromSchwabSymbol = (sym) => trim(sym).toUpperCase().replace("/", "-");
// The site's spelling of any accepted input (BRK.B, BRK/B, brk-b -> BRK-B).
export const canonicalSymbol = (sym) => { const s = toSchwabSymbol(sym); return s ? fromSchwabSymbol(s) : null; };

// Schwab's option symbol: the root padded to six characters, yymmdd, C or P,
// the strike times 1000 in eight digits ("AAPL  261218C00310000").
export function schwabOptionSymbol(underlying, expiry, type, strike) {
  const root = trim(underlying).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trim(expiry));
  const k = num(strike);
  if (!root || root.length > 6 || !m || k == null || !(k > 0)) return null;
  const milli = Math.round(k * 1000);
  if (milli > 99999999) return null;
  const t = /^p/i.test(trim(type)) ? "P" : "C";
  return `${root.padEnd(6, " ")}${m[1].slice(2)}${m[2]}${m[3]}${t}${String(milli).padStart(8, "0")}`;
}

// Yahoo's expiration stamp (seconds, midnight UTC of the expiry) as YYYY-MM-DD.
const expiryFromSec = (sec) => { const n = num(sec); return n == null ? null : new Date(n * 1000).toISOString().slice(0, 10); };

// --- Normalizers -------------------------------------------------------------

export function normalizeSchwabQuote(it, key = null) {
  if (!it || typeof it !== "object") return null;
  const q = it.quote && typeof it.quote === "object" ? it.quote : it;
  const symbol = trim(it.symbol || key);
  if (!symbol) return null;
  const quoteMs = num(q.quoteTime), tradeMs = num(q.tradeTime);
  return {
    symbol,
    assetType: it.assetMainType || null,
    realtime: it.realtime === true,
    bid: num(q.bidPrice), ask: num(q.askPrice), last: num(q.lastPrice), mark: num(q.mark),
    close: num(q.closePrice), open: num(q.openPrice), high: num(q.highPrice), low: num(q.lowPrice),
    change: num(q.netChange), changePct: num(q.netPercentChange),
    volume: num(q.totalVolume),
    high52: num(q["52WeekHigh"]), low52: num(q["52WeekLow"]),
    status: q.securityStatus || null,
    quoteAt: isoOf(quoteMs), tradeAt: isoOf(tradeMs),
  };
}

export function normalizeSchwabContract(c) {
  if (!c || typeof c !== "object") return null;
  const vol = num(c.volatility);
  return {
    symbol: trim(c.symbol) || null,
    side: /^p/i.test(trim(c.putCall)) ? "put" : "call",
    strike: num(c.strikePrice),
    bid: num(c.bid), ask: num(c.ask), last: num(c.last), mark: num(c.mark),
    // Schwab sends IV in percent; -999 or NaN means none.
    iv: vol != null && vol > 0 && vol < 1000 ? rd(vol / 100, 4) : null,
    oi: num(c.openInterest), volume: num(c.totalVolume),
    delta: c.delta === -999 ? null : num(c.delta), gamma: c.gamma === -999 ? null : num(c.gamma),
    theta: c.theta === -999 ? null : num(c.theta), vega: c.vega === -999 ? null : num(c.vega),
    theo: c.theoreticalOptionValue === -999 ? null : num(c.theoreticalOptionValue),
    // Shares per contract and Schwab's flag for an adjusted contract (after a
    // split or merger); the live quote fetcher uses standard contracts only.
    multiplier: num(c.multiplier), nonStandard: c.nonStandard === true,
    quoteAt: isoOf(num(c.quoteTimeInLong)),
  };
}

// Every contract in a chain reply: [{ expiry, ...contract }].
export function schwabChainContracts(body) {
  const out = [];
  for (const map of [body?.callExpDateMap, body?.putExpDateMap]) {
    if (!map || typeof map !== "object") continue;
    for (const [expKey, strikes] of Object.entries(map)) {
      const expiry = String(expKey).slice(0, 10);
      for (const rows of Object.values(strikes || {})) {
        for (const c of Array.isArray(rows) ? rows : []) { const n = normalizeSchwabContract(c); if (n) out.push({ expiry, ...n }); }
      }
    }
  }
  return out;
}

// Schwab's published schema names the fields last / change / percentChange;
// the live API has been seen sending lastPrice / netChange / netPercentChange
// (a fraction). Both are read. The percent comes from the price change when
// both prices are there (no unit to guess), else from the field: a fraction
// for netPercentChange, percent for percentChange. To confirm against the
// first signed-in read (docs/schwab.md).
export function moverChangePct(r) {
  const last = num(r?.lastPrice ?? r?.last), change = num(r?.netChange ?? r?.change);
  if (last != null && change != null && last - change > 0) return rd((change / (last - change)) * 100, 2);
  if (num(r?.netPercentChange) != null) return rd(num(r.netPercentChange) * 100, 2);
  if (num(r?.percentChange) != null) return rd(num(r.percentChange), 2);
  return null;
}

export function normalizeSchwabMovers(body) {
  const rows = Array.isArray(body?.screeners) ? body.screeners : Array.isArray(body) ? body : [];
  return rows.map((r) => ({
    symbol: fromSchwabSymbol(r.symbol || ""),
    name: trim(r.description) || null,
    last: num(r.lastPrice ?? r.last), change: num(r.netChange ?? r.change),
    changePct: moverChangePct(r),
    volume: num(r.volume ?? r.totalVolume),
  })).filter((r) => r.symbol).slice(0, 10);
}

export function normalizeSchwabHours(body) {
  const out = {};
  for (const [market, products] of Object.entries(body || {})) {
    for (const [product, h] of Object.entries(products || {})) {
      if (!h || typeof h !== "object") continue;
      const sessions = {};
      for (const [name, list] of Object.entries(h.sessionHours || {})) {
        const first = Array.isArray(list) ? list[0] : null;
        if (first?.start && first?.end) sessions[name] = { start: first.start, end: first.end };
      }
      out[`${market}.${product}`] = { date: h.date || null, open: h.isOpen === true, sessions };
    }
  }
  return out;
}

// Fundamentals for one symbol (projection=fundamental).
export function normalizeSchwabInstrument(it) {
  if (!it || typeof it !== "object") return null;
  const f = it.fundamental && typeof it.fundamental === "object" ? it.fundamental : {};
  const pick = (k) => num(f[k]);
  return {
    symbol: fromSchwabSymbol(it.symbol || f.symbol || ""), name: trim(it.description) || null, exchange: it.exchange || null, assetType: it.assetType || null,
    fundamental: Object.keys(f).length ? {
      peRatio: pick("peRatio"), pegRatio: pick("pegRatio"), pbRatio: pick("pbRatio"), prRatio: pick("prRatio"), pcfRatio: pick("pcfRatio"),
      grossMarginTTM: pick("grossMarginTTM"), netProfitMarginTTM: pick("netProfitMarginTTM"), operatingMarginTTM: pick("operatingMarginTTM"),
      returnOnEquity: pick("returnOnEquity"), returnOnAssets: pick("returnOnAssets"), quickRatio: pick("quickRatio"), currentRatio: pick("currentRatio"),
      totalDebtToEquity: pick("totalDebtToEquity"), epsTTM: pick("epsTTM"), epsChangePercentTTM: pick("epsChangePercentTTM"), revChangeTTM: pick("revChangeTTM"),
      dividendYield: pick("divYield"), dividendAmount: pick("divAmount"), dividendPayDate: f.divPayDate || null, exDividendDate: f.divExDate || null,
      beta: pick("beta"), marketCap: pick("marketCap"), sharesOutstanding: pick("sharesOutstanding"), marketCapFloat: pick("marketCapFloat"),
      high52: pick("high52"), low52: pick("low52"), avgVolume10Day: pick("avg10DaysVolume"), avgVolume3Month: pick("avg3MonthVolume"),
      shortIntToFloat: pick("shortIntToFloat"), shortIntDayToCover: pick("shortIntDayToCover"), nextEarningsDate: f.nextEarningsDate || null, nextDividendDate: f.nextDivPayDate || null,
    } : null,
  };
}

// --- Account data (read-only, Owner) ----------------------------------------

// The last four digits only; never the whole number.
export const maskAccount = (n) => { const d = String(n ?? "").replace(/\D/g, ""); return d ? `...${d.slice(-4)}` : null; };
// Long digit runs in free text (a bank or account number in a description).
const scrubDigits = (t) => trim(t).replace(/\d{6,}/g, (m) => `...${m.slice(-4)}`).slice(0, 120);

function normalizeSchwabPosition(p) {
  if (!p || typeof p !== "object") return null;
  const ins = p.instrument || {};
  const occ = /^([A-Z0-9 ]{6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(String(ins.symbol || ""));
  return {
    symbol: trim(ins.symbol) || null, assetType: ins.assetType || null, description: ins.description ? scrubDigits(ins.description) : null,
    underlying: ins.underlyingSymbol || (occ ? occ[1].trim() : null), putCall: ins.putCall || (occ ? (occ[5] === "C" ? "CALL" : "PUT") : null),
    expiry: occ ? `20${occ[2]}-${occ[3]}-${occ[4]}` : null, strike: occ ? Number(occ[6]) / 1000 : null,
    longQty: num(p.longQuantity), shortQty: num(p.shortQuantity), avgPrice: num(p.averagePrice),
    marketValue: num(p.marketValue), dayPL: num(p.currentDayProfitLoss), dayPLPct: num(p.currentDayProfitLossPercentage),
    openPL: num(p.longOpenProfitLoss) ?? num(p.shortOpenProfitLoss), maintenance: num(p.maintenanceRequirement),
  };
}

export function normalizeSchwabAccount(a) {
  const s = a?.securitiesAccount;
  if (!s || typeof s !== "object") return null;
  const b = s.currentBalances || {};
  return {
    account: maskAccount(s.accountNumber), type: s.type || null, dayTrader: s.isDayTrader === true, roundTrips: num(s.roundTrips),
    balances: {
      liquidationValue: num(b.liquidationValue) ?? num(a?.aggregatedBalance?.liquidationValue), cash: num(b.cashBalance), equity: num(b.equity),
      buyingPower: num(b.buyingPower) ?? num(b.cashAvailableForTrading), dayTradingBuyingPower: num(b.dayTradingBuyingPower), availableFunds: num(b.availableFunds),
      longMarketValue: num(b.longMarketValue), shortMarketValue: num(b.shortMarketValue), longOptionValue: num(b.longOptionMarketValue), shortOptionValue: num(b.shortOptionMarketValue),
      maintenance: num(b.maintenanceRequirement), marginBalance: num(b.marginBalance), moneyMarket: num(b.moneyMarketFund),
    },
    positions: (Array.isArray(s.positions) ? s.positions : []).map(normalizeSchwabPosition).filter(Boolean),
  };
}

export function normalizeSchwabOrder(o) {
  if (!o || typeof o !== "object") return null;
  const fills = [];
  for (const act of Array.isArray(o.orderActivityCollection) ? o.orderActivityCollection : []) for (const l of Array.isArray(act?.executionLegs) ? act.executionLegs : []) fills.push({ price: num(l.price), qty: num(l.quantity), time: l.time || null });
  return {
    id: o.orderId != null ? String(o.orderId) : null, account: maskAccount(o.accountNumber), status: o.status || null,
    entered: o.enteredTime || null, closed: o.closeTime || null, type: o.orderType || null, duration: o.duration || null, session: o.session || null,
    strategy: o.complexOrderStrategyType && o.complexOrderStrategyType !== "NONE" ? o.complexOrderStrategyType : o.orderStrategyType || null,
    price: num(o.price), stopPrice: num(o.stopPrice), quantity: num(o.quantity), filled: num(o.filledQuantity), remaining: num(o.remainingQuantity),
    legs: (Array.isArray(o.orderLegCollection) ? o.orderLegCollection : []).map((l) => ({ instruction: l.instruction || null, qty: num(l.quantity), symbol: trim(l.instrument?.symbol) || null, assetType: l.instrument?.assetType || null, effect: l.positionEffect || null })),
    fills: fills.slice(0, 20),
  };
}

export function normalizeSchwabTransaction(t) {
  if (!t || typeof t !== "object") return null;
  return {
    id: t.activityId != null ? String(t.activityId) : null, account: maskAccount(t.accountNumber), type: t.type || null, status: t.status || null,
    time: t.time || null, tradeDate: t.tradeDate || null, settleDate: t.settlementDate || null, netAmount: num(t.netAmount),
    description: t.description ? scrubDigits(t.description) : null,
    items: (Array.isArray(t.transferItems) ? t.transferItems : []).filter((i) => i?.instrument?.assetType !== "CURRENCY").map((i) => ({ symbol: trim(i.instrument?.symbol) || null, assetType: i.instrument?.assetType || null, amount: num(i.amount), price: num(i.price), cost: num(i.cost), effect: i.positionEffect || null })).slice(0, 10),
  };
}

export function normalizeSchwabCandles(body) {
  const rows = Array.isArray(body?.candles) ? body.candles : [];
  return rows.map((c) => ({ t: isoOf(num(c.datetime)), o: num(c.open), h: num(c.high), l: num(c.low), c: num(c.close), v: num(c.volume) })).filter((c) => c.t && c.c != null);
}

// --- The daily read (Owner-only data/schwab.json) ---------------------------

export function schwabOffPayload(nowMs = Date.now(), reason = "off") {
  return { version: SCHWAB_FILE_VERSION, source: "schwab", ranAt: isoOf(nowMs), off: true, reason, coverage: { fresh: 0, carried: 0, of: 0 }, quotes: {}, movers: {}, hours: {} };
}

// Reads quotes for every covered name, the movers of the three indexes and
// today's market hours. Quotes the read missed are carried from `prior` for
// up to SCHWAB_CARRY_DAYS, marked stale. About 10 calls.
export async function refreshSchwabMarket({ symbols = [], prior = null, client, status = null, nowMs = Date.now() } = {}) {
  const ranAt = isoOf(nowMs);
  const base = { version: SCHWAB_FILE_VERSION, source: "schwab", ranAt, signIn: status ? { state: status.state, expiresAt: status.expiresAt || null, daysLeft: status.daysLeft ?? null } : null };
  const carryQuotes = () => {
    const out = {};
    for (const [sym, r] of Object.entries(prior?.quotes || {})) {
      const t = Date.parse(r?.asOf || "");
      if (Number.isFinite(t) && nowMs - t <= SCHWAB_CARRY_DAYS * DAY_MS) out[sym] = { ...r, stale: true, carried: true };
    }
    return out;
  };
  // Movers carry with their own date, and only for SCHWAB_CARRY_DAYS.
  const carryMovers = () => {
    const t = Date.parse(prior?.movers?.asOf || "");
    return Number.isFinite(t) && nowMs - t <= SCHWAB_CARRY_DAYS * DAY_MS ? { ...prior.movers, stale: true } : {};
  };
  if (!client?.ready) {
    const quotes = carryQuotes();
    return {
      payload: { ...base, error: status?.connected ? "not ready" : "not signed in", coverage: { fresh: 0, carried: Object.keys(quotes).length, of: symbols.length, status: "none" }, quotes, movers: carryMovers(), hours: {} },
      stats: { fresh: 0, of: symbols.length, carried: Object.keys(quotes).length, calls: 0 },
    };
  }
  const errors = [];
  const read = await client.quotes(symbols);
  errors.push(...read.errors);
  const quotes = {};
  let fresh = 0;
  // Each quote is checked before it counts (audit round 2): a time more than
  // a minute ahead or no usable price drops the row; no quote time, or one
  // older than SCHWAB_QUOTE_OLD_DAYS, keeps it marked stale; a crossed book
  // is flagged.
  let dropped = 0;
  for (const sym of symbols) {
    const r = read.rows[sym];
    if (!r) continue;
    const t = Date.parse(r.quoteAt || "");
    const price = [r.last, r.mark, r.bid, r.ask].some((v) => num(v) > 0);
    if ((Number.isFinite(t) && t - nowMs > FUTURE_SKEW_MS) || !price) { dropped++; continue; }
    const old = !Number.isFinite(t) || nowMs - t > SCHWAB_QUOTE_OLD_DAYS * DAY_MS;
    const crossed = num(r.bid) > 0 && num(r.ask) > 0 && num(r.bid) > num(r.ask);
    quotes[sym] = { ...r, asOf: Number.isFinite(t) ? r.quoteAt : null, stale: old, ...(crossed ? { crossed: true } : {}) };
    if (!old) fresh++;
  }
  if (dropped) errors.push(`${dropped} quote(s) dropped: dated ahead of the clock or no price`);
  // A carried row fills a gap, and also replaces a row Schwab returned this
  // run when that row is old or undated and the carried one is newer (audit
  // round 3). Carried rows say so with `carried`.
  const carried = carryQuotes();
  let carriedN = 0;
  for (const [sym, r] of Object.entries(carried)) {
    if (!symbols.includes(sym)) continue;
    const cur = quotes[sym];
    const newer = cur?.stale && (!cur.asOf || Date.parse(r.asOf) > Date.parse(cur.asOf));
    if (!cur || newer) { quotes[sym] = r; carriedN++; }
  }
  const movers = {};
  let moversRead = 0;
  {
    for (const index of SCHWAB_MOVER_INDEXES) {
      movers[index] = {};
      for (const [key, sort] of [["up", "PERCENT_CHANGE_UP"], ["down", "PERCENT_CHANGE_DOWN"]]) {
        // Once the client has stopped, every list not read is recorded as
        // failed rather than left out (audit round 3).
        if (!client.ready) { movers[index][key] = []; (movers[index].failed ||= []).push(key); continue; }
        try { movers[index][key] = await client.movers(index, sort); moversRead++; }
        catch (err) { errors.push(err.message); movers[index][key] = []; (movers[index].failed ||= []).push(key); }
      }
    }
  }
  let hours = {};
  if (client.ready) { try { hours = await client.marketHours(); } catch (err) { errors.push(err.message); } }
  const of = symbols.length;
  const status2 = of && fresh === 0 ? "none" : of && fresh * 10 < of * 9 ? "low" : "ok";
  const asOf = fresh ? ranAt : null;
  // The newest quote time (a weekend run reads Friday's last quotes).
  const quoteTimes = Object.values(quotes).filter((q) => !q.stale).map((q) => Date.parse(q.asOf || "")).filter(Number.isFinite);
  const quotesAsOf = quoteTimes.length ? isoOf(Math.max(...quoteTimes)) : null;
  // Nothing read: an earlier read carries if there is one; otherwise the
  // empty lists stay, each marked failed, so none reads as "no movers".
  const carriedMovers = carryMovers();
  const moversOut = moversRead ? { ...movers, asOf: ranAt } : carriedMovers.asOf ? carriedMovers : movers;
  return {
    payload: {
      ...base, ...(asOf ? { asOf } : {}), ...(quotesAsOf ? { quotesAsOf } : {}),
      ...(errors.length ? { errors: errors.slice(0, 5).map(String) } : {}),
      ...(fresh === 0 ? { error: "the read failed" } : {}),
      coverage: { fresh, carried: carriedN, of, status: status2 },
      quotes, movers: moversOut, hours,
    },
    stats: { fresh, of, carried: carriedN, calls: client.stats?.calls ?? 0 },
  };
}

// --- Live option quotes (MCP position check) ---------------------------------

// A contract fetcher with lib/yahoo.mjs fetchContract's signature and row
// shape ({ s, b, a, l, iv, oi, v, spot, marketState }) plus source, quoteAsOf
// and greeks. Schwab first (real time); `next` (tastytrade, then Yahoo) when
// Schwab has no usable quote: no sign-in, a failed call, a missing contract, a
// crossed or empty book, or a quote older than SCHWAB_QUOTE_MAX_AGE_MS.
// onEvent(kind) counts what happened ("schwab", "fallback-<why>").
export function makeSchwabContractFetcher({ client, next, onEvent = () => {}, now = () => Date.now(), maxAgeMs = SCHWAB_QUOTE_MAX_AGE_MS, sessionOf: sessionAt = null } = {}) {
  let misses = 0;
  const marketState = () => {
    if (typeof sessionAt !== "function") return null;
    try { const id = sessionAt(now())?.id; return id === "core" ? "REGULAR" : id === "pre" ? "PRE" : id === "post" ? "POST" : id ? "CLOSED" : null; } catch { return null; }
  };
  return async function fetchContract(symbol, expirySec, side, strike) {
    const fallback = (why) => { onEvent(`fallback-${why}`); return next ? next(symbol, expirySec, side, strike) : null; };
    if (!client?.ready) return fallback("no-login");
    if (misses >= 2) return fallback("down");
    const expiry = expiryFromSec(expirySec);
    const osym = schwabOptionSymbol(symbol, expiry, side, strike);
    if (!osym) return fallback("symbol");
    let body = null;
    try { body = await client.chain(symbol, { side, strike, from: expiry, to: expiry }); misses = 0; }
    catch { misses++; return fallback("call"); }
    // The exact OCC symbol first; else a standard 100-share contract with the
    // same expiry, side and strike (never an adjusted one after a split).
    const all = schwabChainContracts(body);
    const standard = (x) => !x.nonStandard && (x.multiplier == null || x.multiplier === 100);
    const c = all.find((x) => x.symbol === osym && standard(x)) || all.find((x) => standard(x) && x.expiry === expiry && x.side === (/^p/i.test(side) ? "put" : "call") && Math.abs((x.strike ?? -1) - num(strike)) < 1e-6);
    if (!c) return fallback("missing");
    const b = c.bid, a = c.ask;
    if (b == null || a == null || b < 0 || !(a > 0) || b > a) return fallback("book");
    const t = Date.parse(c.quoteAt || "");
    if (!Number.isFinite(t) || now() - t > maxAgeMs || t - now() > FUTURE_SKEW_MS) return fallback("stale");
    // The stock's price only when Schwab says it is real time and recent;
    // else none, and the position check asks Yahoo for both.
    const u = body?.underlying || null;
    const ut = num(u?.quoteTime) ?? num(u?.tradeTime);
    // No underlying block or no time on it counts as not fresh.
    const uFresh = !!u && u.delayed !== true && ut != null && now() - ut <= maxAgeMs && ut - now() <= FUTURE_SKEW_MS;
    const ub = num(u?.bid), ua = num(u?.ask);
    const spot = !uFresh ? null : ub > 0 && ua > 0 && ub <= ua ? rd((ub + ua) / 2, 4) : num(u?.last) ?? null;
    onEvent("schwab");
    return {
      s: num(strike), b, a, l: c.last, iv: c.iv, oi: c.oi, v: c.volume,
      spot, marketState: marketState(), source: "schwab", quoteAsOf: new Date(t).toISOString(),
      delta: c.delta, gamma: c.gamma, theta: c.theta, vega: c.vega, theo: c.theo,
    };
  };
}

// A live client for a Vercel request (the Owner's MCP tools): the app keys,
// the stored sign-in, a small call budget. { client, why }.
export async function liveSchwabClient({ env = process.env, store = null, maxCalls = 6, accounts = false, fetchImpl, now = () => Date.now() } = {}) {
  const creds = parseSchwabCredentials(env);
  if (!creds) return { client: null, why: "no app key" };
  let tok;
  try {
    const s = store || (await import("./datastore.mjs")).store;
    tok = await loadSchwabToken({ store: s, creds, nowMs: now() });
  } catch { return { client: null, why: "store unreadable" }; }
  if (!tok.refreshToken) return { client: null, why: tok.status.state, status: tok.status };
  // `signer`: who signed in (schwabSignerId), for the account tools' check.
  return { client: createSchwabClient({ creds, refreshToken: tok.refreshToken, env, maxCalls, timeoutMs: 6000, paceMs: 0, now, accounts, ...(fetchImpl ? { fetchImpl } : {}) }), status: tok.status, signer: typeof tok.record?.by === "string" ? tok.record.by : null };
}

// The live fetcher for a Vercel request: Schwab first when the app keys are
// set, the Owner is signed in and `switchKey` is not off; else `next` alone.
export async function liveSchwabFetcher({ env = process.env, next, switchKey = null, store = null, onEvent, sessionOf: sessionAt = null, maxCalls = 6, fetchImpl, now = () => Date.now() } = {}) {
  if (switchKey && isOff(env[switchKey])) return { fetchContract: next, schwab: false, why: "switch off" };
  const creds = parseSchwabCredentials(env);
  if (!creds) return { fetchContract: next, schwab: false, why: "no app key" };
  let tok;
  try {
    const s = store || (await import("./datastore.mjs")).store;
    tok = await loadSchwabToken({ store: s, creds, nowMs: now() });
  } catch { return { fetchContract: next, schwab: false, why: "store unreadable" }; }
  if (!tok.refreshToken) return { fetchContract: next, schwab: false, why: tok.status.state };
  const client = createSchwabClient({ creds, refreshToken: tok.refreshToken, env, maxCalls, timeoutMs: 5000, paceMs: 0, now, ...(fetchImpl ? { fetchImpl } : {}) });
  return { fetchContract: makeSchwabContractFetcher({ client, next, onEvent, now, sessionOf: sessionAt }), schwab: true, client };
}
