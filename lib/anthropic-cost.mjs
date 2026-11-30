// Anthropic's own bill for the Running costs page (2026-11-30). Optional:
// off until an Admin API key is stored as the GitHub Actions secret
// ANTHROPIC_ADMIN_KEY (docs/running-costs.md). The bake reads Anthropic's
// Usage and Cost Analytics API at most once an hour and keeps only dollar
// amounts per UTC day, model and API key; the key itself never leaves the
// build step and is never printed.
//
// GET /v1/organizations/analytics/cost (beta analytics-usage-cost-2026-08-24):
// rows carry starting_at, group.{api_key_id, model} and cost.amount, a
// decimal string in cents (after discounts, before credits). Anthropic
// refreshes the data within about 4 hours (up to 24), so the newest day is
// partial; data_refreshed_at says how far it goes. No AI call.

const BASE = "https://api.anthropic.com/v1/organizations";
const HEADERS = (key) => ({
  "x-api-key": key,
  "anthropic-version": "2026-10-21",
  "anthropic-beta": "analytics-usage-cost-2026-08-24",
});
export const ANTHROPIC_BILL_DAYS = 31;            // one request spans at most 31 days
export const ANTHROPIC_BILL_MIN_MINUTES = 60;     // read at most once an hour
const r4 = (v) => Math.round(v * 10000) / 10000;
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

// Rows -> { days: [{ d, usd, models, keys }] }. Exported for the smoke test.
export function parseAnthropicCostRows(rows) {
  const byDay = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const d = String(row?.starting_at || "").slice(0, 10);
    const cents = Number(row?.cost?.amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(cents)) continue;
    const usd = cents / 100;
    const day = byDay.get(d) || { d, usd: 0, models: {}, keys: {} };
    day.usd += usd;
    const model = String(row?.group?.model || "other");
    const key = String(row?.group?.api_key_id || "none");
    day.models[model] = (day.models[model] || 0) + usd;
    day.keys[key] = (day.keys[key] || 0) + usd;
    byDay.set(d, day);
  }
  return [...byDay.values()].sort((a, b) => (a.d < b.d ? -1 : 1)).map((day) => ({
    d: day.d, usd: r4(day.usd),
    models: Object.fromEntries(Object.entries(day.models).map(([k, v]) => [k, r4(v)])),
    keys: Object.fromEntries(Object.entries(day.keys).map(([k, v]) => [k, r4(v)])),
  }));
}

// Is a fresh read due? Prior bill from ai-cost-history.json.
export function anthropicBillDue(prior, now = Date.now()) {
  const at = Date.parse(prior?.fetchedAt || "");
  return !Number.isFinite(at) || now - at >= ANTHROPIC_BILL_MIN_MINUTES * 60000;
}

async function getJson(fetchImpl, url, key, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: HEADERS(key), signal: ctl.signal });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) {
      const msg = String(body?.error?.message || "").replace(/sk-ant-[\w-]+/g, "[key]").slice(0, 160);
      const err = new Error(`HTTP ${res.status}${msg ? `: ${msg}` : ""}`);
      err.status = res.status;
      throw err;
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

// One read: the last 31 UTC days by day, model and API key, plus the key
// names. Never throws; a failure comes back as { ok: false, error }.
export async function fetchAnthropicBill({ adminKey, now = Date.now(), fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const fetchedAt = new Date(now).toISOString();
  const key = String(adminKey || "").trim();
  if (!key) return { ok: false, fetchedAt, error: "no admin key" };
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const start = today - (ANTHROPIC_BILL_DAYS - 1) * 86400000;
  const query = (end, page) => {
    const p = new URLSearchParams();
    p.set("starting_at", new Date(start).toISOString().replace(".000", ""));
    p.set("ending_at", new Date(end).toISOString().replace(".000", ""));
    p.set("time_bucket_width", "1d");
    p.append("group_by[]", "api_key_id");
    p.append("group_by[]", "model");
    p.set("order_by", "time");
    p.set("order", "asc");
    p.set("limit", "1000");
    if (page) p.set("page", page);
    return `${BASE}/analytics/cost?${p.toString()}`;
  };
  try {
    const rows = [];
    let refreshedAt = null;
    // The end is the next UTC midnight so today's partial bucket is kept;
    // if the API refuses an end in the future, fall back to today 00:00 UTC.
    let end = today + 86400000, page = null, first;
    try { first = await getJson(fetchImpl, query(end, null), key, timeoutMs); }
    catch (err) { if (err.status !== 400) throw err; end = today; first = await getJson(fetchImpl, query(end, null), key, timeoutMs); }
    for (let body = first, i = 0; body && i < 5; i++) {
      if (Array.isArray(body.data)) rows.push(...body.data);
      refreshedAt = body.data_refreshed_at || refreshedAt;
      page = body.has_more && body.next_page ? body.next_page : null;
      body = page ? await getJson(fetchImpl, query(end, page), key, timeoutMs) : null;
    }
    const keyNames = {};
    try {
      const list = await getJson(fetchImpl, `${BASE}/api_keys?limit=100`, key, timeoutMs);
      for (const k of Array.isArray(list?.data) ? list.data : []) if (k?.id) keyNames[k.id] = String(k.name || "").slice(0, 60);
    } catch { /* names are optional */ }
    const days = parseAnthropicCostRows(rows);
    const month = new Date(now).toISOString().slice(0, 7);
    return {
      ok: true, fetchedAt, refreshedAt, days, keyNames,
      monthUsd: r4(days.filter((d) => d.d.startsWith(month)).reduce((a, d) => a + d.usd, 0)),
      from: dayKey(start),
    };
  } catch (err) {
    const msg = err?.name === "AbortError" ? "timed out" : String(err?.message || err).replace(/sk-ant-[\w-]+/g, "[key]").split("\n")[0].slice(0, 200);
    return { ok: false, fetchedAt, error: msg };
  }
}
