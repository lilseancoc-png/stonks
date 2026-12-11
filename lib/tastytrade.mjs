// lib/tastytrade.mjs — tastytrade market data (2026-12-10, owner: "lets start
// integrating all our new API into our site features and data").
//
// READ-ONLY. One OAuth token exchange, then GET requests: market metrics (IV
// rank and percentile over the past year, IV by expiry, realized vol, beta,
// borrow rate, liquidity, the next report date and time of day) and live
// quotes (stocks, and options with greeks, IV, theo price and open interest).
// No order, no account read. Never on a public page: the bake writes one
// Owner-only file (tastytrade-metrics.json); the engines, the Top Picks
// grader line, the Owner Quant labs card, the MCP and the Webull paper
// mirror's option prices read it or the live quotes. Every caller falls back
// to the source it used before (Yahoo, our own IV history, Nasdaq / Yahoo
// earnings dates) when the login or a call fails.
//
// Credentials: one secret, TASTYTRADE_API_KEY, holding name=value lines
// TASTYTRADE_CLIENT_ID / TASTYTRADE_CLIENT_SECRET / TASTYTRADE_REFRESH_TOKEN
// (the personal OAuth grant; the refresh token does not expire). The three
// separate variables work too. Logs are public (GitHub Actions): nothing
// here prints a credential, a token, an account number or a balance; errors
// are scrubbed and, on Actions, every value is masked first.
//
// No AI call. tastytrade market data is free for a funded account.
import { createHash } from "node:crypto";

export const TASTY_BASE = "https://api.tastyworks.com";
// tastytrade refuses a request without a User-Agent of the form product/version.
export const TASTY_UA = "mingstreet/1.0";
export const TASTY_METRICS_KEY = "tastytrade-metrics.json";
export const TASTY_METRICS_VERSION = 1;
export const TASTY_METRICS_PER_CALL = 50;
export const TASTY_QUOTES_PER_CALL = 100;
// Own IV history (data/iv-history/<SYM>.json, one sample a session) shorter
// than this reads tastytrade's 52-week IV percentile in the engines instead.
export const TASTY_THIN_IV_HISTORY = 60;
// A live option quote older than this is not used (the mirror then prices
// off Yahoo as before). Quiet contracts keep an old stamp while their book is
// unchanged, so the bar is generous.
export const TASTY_QUOTE_MAX_AGE_MS = 30 * 60_000;
// A carried row older than this is dropped from the file.
export const TASTY_CARRY_DAYS = 5;
// Reports further out than this are not used as an earnings backup.
export const TASTY_EARNINGS_MAX_DAYS = 90;

const DAY_MS = 86_400_000;
const isOff = (v) => ["0", "off", "false", "no"].includes(String(v ?? "").trim().toLowerCase());
const trim = (v) => String(v ?? "").trim();
const num = (v) => { if (v == null || v === "" || typeof v === "boolean") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const rd = (v, d = 2) => { const n = num(v); if (n == null) return null; const f = 10 ** d; return Math.round(n * f) / f; };
const isoDay = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const daysBetween = (a, b) => { const x = Date.parse(`${a}T12:00:00Z`), y = Date.parse(`${b}T12:00:00Z`); return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / DAY_MS) : null; };

// The bake's switch (Owner Settings → Data & desks, TASTYTRADE): off reads nothing.
export const tastyEnabled = (env = process.env) => !isOff(env.TASTYTRADE);

// --- Credentials -------------------------------------------------------------

const looksJwt = (t) => /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(t);
const looksUuid = (t) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t);

// { clientId, clientSecret, refreshToken } or null. Reads the separate
// variables first, then the one combined secret (name=value lines, JSON, or
// bare values told apart by shape). Never logs.
export function parseTastyCredentials(env = process.env) {
  let clientId = trim(env.TASTYTRADE_CLIENT_ID), clientSecret = trim(env.TASTYTRADE_CLIENT_SECRET), refreshToken = trim(env.TASTYTRADE_REFRESH_TOKEN);
  const combined = trim(env.TASTYTRADE_API_KEY);
  if (combined) {
    let pairs = [];
    try { const o = JSON.parse(combined); if (o && typeof o === "object" && !Array.isArray(o)) pairs = Object.entries(o).map(([k, v]) => [k, trim(v)]); } catch { pairs = []; }
    if (!pairs.length) {
      for (const line of combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        const m = line.match(/^["']?([A-Za-z_\- ]+?)["']?\s*[:=]\s*["']?(\S+?)["']?,?$/);
        pairs.push(m ? [m[1], m[2]] : ["", line]);
      }
    }
    if (pairs.length === 1 && !pairs[0][0]) pairs = combined.split(/[\s,;|]+/).filter(Boolean).map((t) => ["", t]);
    for (const [name, v] of pairs) {
      const n = String(name).toLowerCase();
      if (/refresh/.test(n) || (!n && looksJwt(v))) refreshToken ||= v;
      else if (/secret/.test(n)) clientSecret ||= v;
      else if (/client.?id|^id$/.test(n) || (!n && looksUuid(v))) clientId ||= v;
    }
    // One unnamed value left over besides the refresh token is the secret.
    if (refreshToken && !clientSecret) {
      const left = pairs.filter(([n, v]) => !n && v !== refreshToken && v !== clientId);
      if (left.length === 1) clientSecret = left[0][1];
    }
  }
  if (!clientSecret || !refreshToken) return null;
  return { clientId: clientId || null, clientSecret, refreshToken };
}

// On GitHub Actions, mask each value before anything else runs, so a value
// can never reach the public log even inside a library's error text.
function maskOnActions(values, env = process.env) {
  if (env?.GITHUB_ACTIONS !== "true") return;
  for (const v of values) if (typeof v === "string" && v.length >= 8) process.stdout.write(`::add-mask::${v}\n`);
}

export function tastyError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// --- Client ------------------------------------------------------------------

// Access tokens live 900 s. A warm Vercel instance reuses one between
// requests; keyed by a hash of the grant, never the grant itself.
const TOKEN_CACHE = new Map();

// createTastyClient({ creds }) -> { marketMetrics, quotes, get, stats }.
// maxCalls bounds the requests (token exchange included); a failed token
// exchange stops the client for the rest of its life (callers fall back).
export function createTastyClient({ creds, fetchImpl = globalThis.fetch, timeoutMs = 8000, maxCalls = Infinity, env = process.env, now = () => Date.now() } = {}) {
  const secrets = [creds?.clientId, creds?.clientSecret, creds?.refreshToken].filter(Boolean);
  maskOnActions(secrets, env);
  const scrub = (s) => {
    let out = String(s ?? "");
    for (const x of secrets) if (x) out = out.split(x).join("[hidden]");
    return out.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[token]").replace(/Bearer\s+\S+/gi, "Bearer [hidden]").replace(/\s+/g, " ").slice(0, 240);
  };
  const stats = { calls: 0, ok: 0, failed: 0, tokenCalls: 0, errors: [] };
  const note = (msg) => { if (stats.errors.length < 5) stats.errors.push(scrub(msg)); };
  const cacheKey = creds ? createHash("sha256").update(`${creds.clientSecret}|${creds.refreshToken}`).digest("hex").slice(0, 24) : null;
  let dead = null;
  async function timed(url, init) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try { return await fetchImpl(url, { ...init, signal: ctl.signal }); }
    finally { clearTimeout(timer); }
  }
  async function token(force = false) {
    if (!creds) throw tastyError("NO_CREDENTIALS", "no tastytrade credentials");
    if (dead) throw dead;
    const hit = force ? null : TOKEN_CACHE.get(cacheKey);
    if (hit && hit.expMs - now() > 60_000) { if (!secrets.includes(hit.token)) secrets.push(hit.token); return hit.token; }
    if (stats.calls >= maxCalls) throw tastyError("BUDGET", "tastytrade call budget reached");
    stats.calls++; stats.tokenCalls++;
    let res, text = "";
    try {
      res = await timed(`${TASTY_BASE}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "user-agent": TASTY_UA },
        body: JSON.stringify({ grant_type: "refresh_token", refresh_token: creds.refreshToken, client_secret: creds.clientSecret, ...(creds.clientId ? { client_id: creds.clientId } : {}) }),
      });
      text = await res.text();
    } catch (err) {
      stats.failed++;
      dead = tastyError("TOKEN_FAILED", `token exchange failed: ${scrub(err?.name === "AbortError" ? "timed out" : err?.message || err)}`);
      note(dead.message);
      throw dead;
    }
    let body = null; try { body = JSON.parse(text); } catch { body = null; }
    if (res.status !== 200 || typeof body?.access_token !== "string") {
      stats.failed++;
      dead = tastyError("TOKEN_FAILED", `token exchange failed: HTTP ${res.status} ${scrub(body?.error_description || body?.error?.message || body?.error || "")}`.trim());
      note(dead.message);
      throw dead;
    }
    stats.ok++;
    secrets.push(body.access_token);
    maskOnActions([body.access_token], env);
    const life = num(body.expires_in) > 0 ? num(body.expires_in) : 900;
    TOKEN_CACHE.set(cacheKey, { token: body.access_token, expMs: now() + life * 1000 });
    return body.access_token;
  }
  async function get(path, retried = false) {
    const tok = await token(retried);
    if (stats.calls >= maxCalls) throw tastyError("BUDGET", "tastytrade call budget reached");
    stats.calls++;
    let res, text = "";
    try {
      res = await timed(TASTY_BASE + path, { headers: { authorization: `Bearer ${tok}`, accept: "application/json", "user-agent": TASTY_UA } });
      text = await res.text();
    } catch (err) {
      stats.failed++;
      const e = tastyError("NETWORK", `GET ${path.split("?")[0]}: ${scrub(err?.name === "AbortError" ? "timed out" : err?.message || err)}`);
      note(e.message);
      throw e;
    }
    // An expired or revoked access token: one fresh exchange, one retry.
    if (res.status === 401 && !retried) { TOKEN_CACHE.delete(cacheKey); return get(path, true); }
    let body = null; try { body = JSON.parse(text); } catch { body = null; }
    if (res.status !== 200) {
      stats.failed++;
      const e = tastyError(`HTTP_${res.status}`, `GET ${path.split("?")[0]}: HTTP ${res.status} ${scrub(body?.error?.message || body?.error?.code || text)}`.trim());
      note(e.message);
      throw e;
    }
    stats.ok++;
    return body;
  }
  const items = (body) => (Array.isArray(body?.data?.items) ? body.data.items : []);
  // Market metrics for many symbols, TASTY_METRICS_PER_CALL a call.
  async function marketMetrics(symbols) {
    const list = [...new Set((symbols || []).map(toTastySymbol).filter(Boolean))];
    const rows = {}, errors = [];
    for (let i = 0; i < list.length; i += TASTY_METRICS_PER_CALL) {
      const part = list.slice(i, i + TASTY_METRICS_PER_CALL);
      try {
        const body = await get(`/market-metrics?symbols=${part.map(encodeURIComponent).join(",")}`);
        for (const it of items(body)) { const row = normalizeMetric(it); if (row) rows[row.symbol] = row; }
      } catch (err) {
        errors.push(err.message);
        if (["TOKEN_FAILED", "NO_CREDENTIALS", "BUDGET"].includes(err.code)) break;
      }
    }
    return { rows, errors };
  }
  // Live quotes: { equity: [SYM], option: [tastytrade option symbols] } ->
  // { rows: { symbol: quote }, errors }. TASTY_QUOTES_PER_CALL symbols a call.
  async function quotes({ equity = [], option = [] } = {}) {
    const all = [...new Set(equity.map(toTastySymbol).filter(Boolean))].map((s) => ["equity", s])
      .concat([...new Set(option.filter(Boolean))].map((s) => ["equity-option", s]));
    const rows = {}, errors = [];
    for (let i = 0; i < all.length; i += TASTY_QUOTES_PER_CALL) {
      const part = all.slice(i, i + TASTY_QUOTES_PER_CALL);
      const q = new URLSearchParams();
      for (const kind of ["equity", "equity-option"]) {
        const syms = part.filter(([k]) => k === kind).map(([, s]) => s);
        if (syms.length) q.set(kind, syms.join(","));
      }
      try {
        const body = await get(`/market-data/by-type?${q}`);
        for (const it of items(body)) { const row = normalizeQuote(it); if (row) rows[row.symbol] = row; }
      } catch (err) {
        errors.push(err.message);
        if (["TOKEN_FAILED", "NO_CREDENTIALS", "BUDGET"].includes(err.code)) break;
      }
    }
    return { rows, errors };
  }
  return { get, marketMetrics, quotes, stats, scrub, get ready() { return !!creds && !dead; } };
}

// For tests: forget every cached access token.
export function clearTastyTokenCache() { TOKEN_CACHE.clear(); }

// --- Symbols -----------------------------------------------------------------

// Our tickers are plain (no class shares today); a class share would be
// BRK/B at tastytrade.
export const toTastySymbol = (sym) => { const s = trim(sym).toUpperCase(); return /^[A-Z0-9]{1,6}([./-][A-Z])?$/.test(s) ? s.replace(/[.-]/, "/") : null; };
export const fromTastySymbol = (sym) => trim(sym).toUpperCase().replace("/", "-");

// OCC option symbol with the root padded to six characters, as tastytrade
// writes it ("AAPL  261218C00310000"). expiry is YYYY-MM-DD; type call / put.
export function tastyOptionSymbol(underlying, expiry, type, strike) {
  const root = trim(underlying).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trim(expiry));
  const k = num(strike);
  if (!root || root.length > 6 || !m || k == null || !(k > 0)) return null;
  const milli = Math.round(k * 1000);
  if (milli > 99999999) return null;
  const t = /^p/i.test(trim(type)) ? "P" : "C";
  return `${root.padEnd(6, " ")}${m[1].slice(2)}${m[2]}${m[3]}${t}${String(milli).padStart(8, "0")}`;
}

// Yahoo's expiration stamp (seconds, midnight UTC of the expiry date) as
// YYYY-MM-DD, the same reading as the Webull mirror's legs.
export function expiryFromSec(expirySec) {
  const n = num(expirySec);
  if (n == null) return null;
  const d = new Date(n * 1000);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

// --- Normalizers -------------------------------------------------------------

// tastytrade's report time of day -> our AM / PM / TBD.
export function sessionOf(timeOfDay) {
  const t = trim(timeOfDay).toUpperCase();
  // "AMC" (after the close) starts with "AM", so the after-close words go first.
  if (/^(AMC|AFTER|POST|PM)/.test(t)) return "PM";
  if (/^(BMO|BTO|BEFORE|PRE|AM)/.test(t)) return "AM";
  return "TBD";
}

// One /market-metrics row -> a compact row. Ranks and percentiles come as
// 0-1 and are kept as 0-100; IV is a decimal; realized vol comes in percent
// and is kept as a decimal like IV. Fields with no value are left out.
export function normalizeMetric(it) {
  if (!it || typeof it !== "object" || !it.symbol) return null;
  const symbol = fromTastySymbol(it.symbol);
  const pct01 = (v) => { const n = num(v); return n == null ? null : rd(n <= 1.0001 ? n * 100 : n, 1); };
  const hv = (v) => { const n = num(v); return n == null ? null : rd(n / 100, 4); };
  const iv = rd(it["implied-volatility-index"], 4);
  const hv30 = hv(it["historical-volatility-30-day"]);
  const e = it.earnings && typeof it.earnings === "object" ? it.earnings : null;
  const earnDate = isoDay(e?.["expected-report-date"]);
  const term = (Array.isArray(it["option-expiration-implied-volatilities"]) ? it["option-expiration-implied-volatilities"] : [])
    .map((x) => ({ exp: isoDay(x?.["expiration-date"]), iv: rd(x?.["implied-volatility"], 4), kind: trim(x?.["option-chain-type"]), settle: trim(x?.["settlement-type"]) }))
    .filter((x) => x.exp && x.iv > 0 && (!x.kind || /^standard$/i.test(x.kind)) && (!x.settle || /^pm$/i.test(x.settle)))
    .sort((a, b) => (a.exp < b.exp ? -1 : 1)).slice(0, 8).map(({ exp, iv: v }) => ({ exp, iv: v }));
  const row = {
    symbol,
    asOf: trim(it["updated-at"]) || null,
    ivAsOf: trim(it["implied-volatility-updated-at"]) || null,
    iv, ivr: pct01(it["implied-volatility-index-rank"]), ivp: pct01(it["implied-volatility-percentile"]),
    ivrSource: trim(it["implied-volatility-index-rank-source"]) || null,
    iv5dChg: rd(it["implied-volatility-index-5-day-change"], 4),
    hv30, hv60: hv(it["historical-volatility-60-day"]), hv90: hv(it["historical-volatility-90-day"]),
    ivHv: iv != null && hv30 != null ? rd(iv - hv30, 4) : null,
    beta: rd(it.beta, 2), corrSpy: rd(it["corr-spy-3month"], 2),
    borrow: rd(it["borrow-rate"], 2), lendability: trim(it.lendability) || null,
    liq: num(it["liquidity-rating"]), liqRank: rd(it["liquidity-rank"], 3),
    earn: earnDate ? { date: earnDate, session: sessionOf(e?.["time-of-day"]) } : null,
    divYield: rd(it["dividend-yield"], 4), exDiv: isoDay(it["dividend-ex-date"]),
    pe: rd(it["price-earnings-ratio"], 1), eps: rd(it["earnings-per-share"], 2),
    term,
  };
  for (const [k, v] of Object.entries(row)) if (v == null || (Array.isArray(v) && !v.length)) delete row[k];
  return row;
}

// One /market-data/by-type row -> a quote.
export function normalizeQuote(it) {
  if (!it || typeof it !== "object" || !it.symbol) return null;
  const option = /option/i.test(trim(it["instrument-type"])) || /\d{6}[CP]\d{8}$/.test(trim(it.symbol));
  const q = {
    symbol: option ? String(it.symbol) : fromTastySymbol(it.symbol), option,
    bid: num(it.bid), ask: num(it.ask), mid: num(it.mid), mark: num(it.mark), last: num(it.last),
    updatedAt: trim(it["updated-at"]) || null, halted: it["is-trading-halted"] === true,
  };
  if (option) Object.assign(q, { delta: num(it.delta), gamma: num(it.gamma), theta: num(it.theta), vega: num(it.vega), iv: num(it.volatility), theo: num(it["theo-price"]), oi: num(it["open-interest"]), volume: num(it.volume) });
  else q.prevClose = num(it["prev-close"]);
  return q;
}

// --- The bake's file ---------------------------------------------------------

// Read the metrics for `symbols` and build the Owner-only file. A name the
// read missed keeps its prior row for TASTY_CARRY_DAYS, marked stale.
// Returns { payload, stats }. Never throws: a failed login is a file with
// every row carried and the error named (scrubbed).
export async function refreshTastyMetrics({ symbols, prior = null, client = null, env = process.env, nowMs = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  const builtAtIso = new Date(nowMs).toISOString();
  const want = [...new Set((symbols || []).map((s) => trim(s).toUpperCase()).filter(Boolean))];
  let read = { rows: {}, errors: [] }, c = client, error = null;
  if (!c) {
    const creds = parseTastyCredentials(env);
    if (!creds) error = "no tastytrade credentials (TASTYTRADE_API_KEY)";
    else c = createTastyClient({ creds, env, fetchImpl, maxCalls: 1 + Math.ceil(want.length / TASTY_METRICS_PER_CALL) + 2 });
  }
  if (c) {
    try { read = await c.marketMetrics(want); }
    catch (err) { read = { rows: {}, errors: [String(err?.message || err)] }; }
    if (!Object.keys(read.rows).length && read.errors.length) error = read.errors[0];
  }
  const rows = {};
  let fresh = 0, carried = 0;
  for (const sym of want) {
    const r = read.rows[sym];
    if (r) { rows[sym] = { ...r, stale: false }; fresh++; continue; }
    const p = prior?.rows?.[sym];
    const age = p?.asOf ? (nowMs - Date.parse(p.asOf)) / DAY_MS : Infinity;
    if (p && age <= TASTY_CARRY_DAYS) { rows[sym] = { ...p, stale: true }; carried++; }
  }
  const of = want.length;
  const status = !of ? "none" : fresh === of ? "ok" : fresh * 10 >= of * 9 ? "ok" : fresh * 2 >= of ? "partial" : fresh ? "low" : "none";
  const stamps = Object.values(rows).filter((r) => !r.stale).map((r) => Date.parse(r.asOf)).filter(Number.isFinite);
  const payload = {
    version: TASTY_METRICS_VERSION, source: "tastytrade", builtAtIso,
    asOfIso: stamps.length ? new Date(Math.max(...stamps)).toISOString() : (prior?.asOfIso || null),
    coverage: { fresh, carried, of, status },
    ...(error ? { error: String(error).slice(0, 240) } : {}),
    rows,
  };
  return { payload, stats: { fresh, carried, of, calls: c?.stats?.calls ?? 0, errors: (c?.stats?.errors || read.errors || []).slice(0, 3) } };
}

// The file written when the switch is off: no rows, nothing to read.
export function tastyOffPayload(nowMs = Date.now()) {
  return { version: TASTY_METRICS_VERSION, source: "tastytrade", builtAtIso: new Date(nowMs).toISOString(), off: true, coverage: { fresh: 0, carried: 0, of: 0 }, rows: {} };
}

// A usable row: fresh, or carried at most TASTY_CARRY_DAYS.
const rowOf = (payload, sym) => {
  const r = payload?.rows?.[sym];
  return r && typeof r === "object" ? r : null;
};

// --- Engines: IV band for thin own history ----------------------------------

// { SYM: { pctile, iv, hv30, ownN } } for every name whose own IV history is
// shorter than TASTY_THIN_IV_HISTORY (or missing) and that has a fresh
// tastytrade IV percentile. ownOf(sym) -> { n } | null (chains[sym].ivRank).
// The engines read it only where their own band would come from too short a
// history (lib/engines/index.mjs). Funds included.
export function tastyIvFeed(payload, symbols, ownOf = () => null, { minOwn = TASTY_THIN_IV_HISTORY } = {}) {
  const out = {};
  for (const sym of symbols || []) {
    const r = rowOf(payload, sym);
    if (!r || r.stale || num(r.ivp) == null) continue;
    const own = ownOf(sym);
    const n = num(own?.n);
    if (n != null && n >= minOwn) continue;
    out[sym] = { pctile: r.ivp, iv: num(r.iv), hv30: num(r.hv30), ownN: n ?? 0 };
  }
  return out;
}

// --- Earnings dates and times -----------------------------------------------

// { SYM: { date, session } } for the next report inside maxDays (today
// counts; a past date is dropped: tastytrade keeps the last report until the
// next one is set). Funds have none.
export function tastyEarningsMap(payload, todayEt, { maxDays = TASTY_EARNINGS_MAX_DAYS, isEtf = () => false } = {}) {
  const out = {};
  for (const [sym, r] of Object.entries(payload?.rows || {})) {
    if (isEtf(sym) || !r?.earn?.date) continue;
    const d = daysBetween(todayEt, r.earn.date);
    if (d == null || d < 0 || d > maxDays) continue;
    out[sym] = { date: r.earn.date, session: r.earn.session || "TBD" };
  }
  return out;
}

const mainDateOf = (data, todayEt) => {
  const d = isoDay(data?.fundamentals?.nextEarningsDate);
  return d && daysBetween(todayEt, d) >= 0 ? d : null;
};

// Top Picks' copy-on-write view of chains (like the Webull earnings backup):
// a name with no upcoming main-source date takes tastytrade's date and time
// (source "tastytrade-backup"), and a main-source date whose time is unknown
// (TBD) takes tastytrade's time when both name the same day. Nothing public
// reads the copy. Returns { chains, filled, sessions, disagree }.
export function chainsWithTastyEarnings(chains, payload, todayEt, { isEtf = () => false, maxDays = TASTY_EARNINGS_MAX_DAYS } = {}) {
  const map = tastyEarningsMap(payload, todayEt, { maxDays, isEtf });
  const filled = [], sessions = [], disagree = [];
  let out = null;
  for (const [sym, data] of Object.entries(chains || {})) {
    const t = map[sym];
    if (!data || !t || isEtf(sym)) continue;
    const main = mainDateOf(data, todayEt);
    const f = data.fundamentals || {};
    if (!main) {
      out ||= { ...chains };
      out[sym] = { ...data, fundamentals: { ...f, nextEarningsDate: t.date, nextEarningsSession: t.session, nextEarningsSource: "tastytrade-backup" } };
      filled.push({ symbol: sym, date: t.date, session: t.session });
      continue;
    }
    if (main === t.date) {
      const s = String(f.nextEarningsSession || "TBD").toUpperCase();
      if ((s === "TBD" || !f.nextEarningsSession) && t.session !== "TBD") {
        out ||= { ...chains };
        out[sym] = { ...data, fundamentals: { ...f, nextEarningsSession: t.session, nextEarningsSessionSource: "tastytrade" } };
        sessions.push({ symbol: sym, date: t.date, session: t.session });
      }
    } else {
      const gap = daysBetween(main, t.date);
      if (gap != null && Math.abs(gap) > 1) disagree.push({ symbol: sym, main, tasty: t.date, days: gap });
    }
  }
  return { chains: out || chains, filled, sessions, disagree };
}

// The check block the file keeps for the Owner card and the MCP: earnings
// fills and disagreements against our main source, and the names whose own
// IV history is thin (with both reads side by side).
export function tastyChecks(payload, chains, todayEt, { isEtf = () => false, ownOf = () => null } = {}) {
  const e = chainsWithTastyEarnings(chains, payload, todayEt, { isEtf });
  const thinIv = [];
  for (const [sym, r] of Object.entries(payload?.rows || {})) {
    if (r?.stale || num(r?.ivp) == null) continue;
    const own = ownOf(sym);
    const n = num(own?.n) ?? 0;
    if (n >= TASTY_THIN_IV_HISTORY) continue;
    thinIv.push({ symbol: sym, ownN: n, ownPctile: num(own?.pctile), ivp: r.ivp, ivr: num(r.ivr) });
  }
  return {
    earningsFilled: e.filled, earningsSessions: e.sessions, earningsDisagree: e.disagree,
    thinIv: thinIv.sort((a, b) => a.ownN - b.ownN || (a.symbol < b.symbol ? -1 : 1)),
  };
}

// --- The AI grader's line ----------------------------------------------------

const pc = (v, d = 1) => (num(v) == null ? null : `${(num(v) * 100).toFixed(d)}%`);
const sessionWord = (s) => (s === "AM" ? "before the open" : s === "PM" ? "after the close" : "time not set");

// One line of facts for the Top Picks grader (PICKS_GRADER_BROKER). Null when
// the name has no fresh row.
export function tastyGraderLine(row, todayEt) {
  if (!row || row.stale) return null;
  const bits = [];
  if (num(row.iv) != null) {
    const rank = [num(row.ivr) != null ? `rank ${Math.round(row.ivr)}` : null, num(row.ivp) != null ? `percentile ${Math.round(row.ivp)}` : null].filter(Boolean).join(", ");
    bits.push(`IV ${pc(row.iv)}${rank ? ` (${rank} of the past year)` : ""}`);
  }
  if (num(row.hv30) != null) bits.push(`30-day realized ${pc(row.hv30)}${num(row.ivHv) != null ? ` (IV ${row.ivHv >= 0 ? "+" : ""}${(row.ivHv * 100).toFixed(1)} pts over it)` : ""}`);
  if (Array.isArray(row.term) && row.term.length >= 2) bits.push(`IV by expiry ${row.term.slice(0, 4).map((t) => `${t.exp.slice(5)} ${pc(t.iv, 0)}`).join(", ")}`);
  if (num(row.beta) != null) bits.push(`beta ${row.beta}`);
  if (num(row.borrow) != null && row.borrow > 0) bits.push(`borrow ${row.borrow}%`);
  if (row.earn?.date && todayEt && daysBetween(todayEt, row.earn.date) >= 0) bits.push(`next report ${row.earn.date} ${sessionWord(row.earn.session)}`);
  return bits.length ? bits.join("; ") : null;
}

// --- Live option quotes (Webull mirror, MCP) --------------------------------

// A contract fetcher with the same signature and row shape as lib/yahoo.mjs
// fetchContract ({ s, b, a, l, iv, oi, v, spot, marketState }), plus source,
// quoteAsOf and greeks. tastytrade first (real time); Yahoo when tastytrade
// has no usable quote (no login, call failed, contract missing, halted, a
// crossed or empty book, or older than TASTY_QUOTE_MAX_AGE_MS). Requests made
// in the same tick go out as one call. onEvent(kind) counts what happened
// ("tasty", "fallback-<why>").
export function makeTastyContractFetcher({ client, yahoo, onEvent = () => {}, now = () => Date.now(), maxAgeMs = TASTY_QUOTE_MAX_AGE_MS, sessionOf: sessionAt = null } = {}) {
  const pending = new Map();   // tasty option symbol -> { underlying, resolvers }
  let timer = null;
  // Two calls in a row that answer nothing stop tastytrade for this fetcher
  // (a slow or failing API must not eat a mirror run's time).
  let misses = 0;
  // Requests for one contract within a few seconds share one answer (the
  // legs of a run's first pass); a later re-price asks again, so a quote is
  // never reused for the rest of a long run.
  const results = new Map();   // tasty option symbol -> { pr: Promise<{ opt, under } | null>, at }
  const REUSE_MS = 5_000;
  const flush = async () => {
    timer = null;
    const batch = [...pending.entries()];
    pending.clear();
    if (!batch.length) return;
    let read = { rows: {}, errors: [] };
    try { read = await client.quotes({ equity: batch.map(([, p]) => p.underlying), option: batch.map(([s]) => s) }); }
    catch (err) { read = { rows: {}, errors: [String(err?.message || err)] }; }
    if (!Object.keys(read.rows || {}).length && (read.errors || []).length) misses++;
    else misses = 0;
    for (const [sym, p] of batch) {
      const opt = read.rows?.[sym] || null;
      const under = read.rows?.[p.underlying] || null;
      for (const r of p.resolvers) r(opt ? { opt, under } : null);
    }
  };
  const tastyQuote = (underlying, osym) => {
    const hit = results.get(osym);
    if (hit && now() - hit.at < REUSE_MS) return hit.pr;
    const pr = new Promise((resolve) => {
      const p = pending.get(osym) || { underlying, resolvers: [] };
      p.resolvers.push(resolve);
      pending.set(osym, p);
      if (!timer) timer = setTimeout(flush, 0);
    });
    results.set(osym, { pr, at: now() });
    return pr;
  };
  const marketState = () => {
    if (typeof sessionAt !== "function") return null;
    try { const id = sessionAt(now())?.id; return id === "core" ? "REGULAR" : id === "pre" ? "PRE" : id === "post" ? "POST" : id ? "CLOSED" : null; } catch { return null; }
  };
  return async function fetchContract(symbol, expirySec, side, strike) {
    const fallback = (why) => { onEvent(`fallback-${why}`); return yahoo ? yahoo(symbol, expirySec, side, strike) : null; };
    if (!client?.ready) return fallback("no-login");
    if (misses >= 2) return fallback("down");
    const osym = tastyOptionSymbol(symbol, expiryFromSec(expirySec), side, strike);
    if (!osym) return fallback("symbol");
    let got = null;
    try { got = await tastyQuote(toTastySymbol(symbol), osym); } catch { got = null; }
    const o = got?.opt;
    if (!o) return fallback("missing");
    if (o.halted) return fallback("halted");
    const b = num(o.bid), a = num(o.ask);
    if (b == null || a == null || b < 0 || !(a > 0) || b > a) return fallback("book");
    const t = Date.parse(o.updatedAt || "");
    if (!Number.isFinite(t) || now() - t > maxAgeMs) return fallback("stale");
    const u = got.under;
    const ub = num(u?.bid), ua = num(u?.ask);
    const spot = ub > 0 && ua > 0 && ub <= ua ? rd((ub + ua) / 2, 4) : num(u?.last) ?? num(u?.mark) ?? null;
    onEvent("tasty");
    return {
      s: num(strike), b, a, l: num(o.last), iv: num(o.iv), oi: num(o.oi), v: num(o.volume),
      spot, marketState: marketState(), source: "tastytrade", quoteAsOf: new Date(t).toISOString(),
      delta: num(o.delta), gamma: num(o.gamma), theta: num(o.theta), vega: num(o.vega), theo: num(o.theo),
    };
  };
}

// The live fetcher for a Vercel request: tastytrade first when the
// credentials are set and `switchKey` is not off, else Yahoo alone. One
// client per call of this function (a mirror run, an MCP request).
export function liveContractFetcher({ env = process.env, yahoo, switchKey = null, onEvent, sessionOf: sessionAt = null, maxCalls = 40, fetchImpl } = {}) {
  if (switchKey && isOff(env[switchKey])) return { fetchContract: yahoo, tasty: false, why: "switch off" };
  const creds = parseTastyCredentials(env);
  if (!creds) return { fetchContract: yahoo, tasty: false, why: "no credentials" };
  const client = createTastyClient({ creds, env, maxCalls, timeoutMs: 5000, ...(fetchImpl ? { fetchImpl } : {}) });
  return { fetchContract: makeTastyContractFetcher({ client, yahoo, onEvent, sessionOf: sessionAt }), tasty: true, client };
}
