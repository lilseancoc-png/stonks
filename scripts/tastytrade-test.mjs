#!/usr/bin/env node
// tastytrade data test (Mingstreet, 2026-12-10). READ-ONLY: one OAuth token
// exchange, then GET requests only; no orders, no account changes. The log is
// public (Actions), so it prints status codes, counts and market numbers only:
// never a token, account number, name, email or balance.
const env = process.env;
const UA = "mingstreet-data-test/1.0";
const BASE = "https://api.tastyworks.com";

// Credentials: separate secrets, or one TASTYTRADE_API_KEY holding several values.
const looksJwt = (t) => /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(t);
const looksUuid = (t) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t);
let clientId = env.TASTYTRADE_CLIENT_ID || "", clientSecret = env.TASTYTRADE_CLIENT_SECRET || "", refresh = env.TASTYTRADE_REFRESH_TOKEN || "";
const combined = String(env.TASTYTRADE_API_KEY || "").trim();
const shape = [];
if (combined) {
  let pairs = [];
  try { const o = JSON.parse(combined); if (o && typeof o === "object") pairs = Object.entries(o).map(([k, v]) => [k, String(v).trim()]); } catch {}
  if (!pairs.length) {
    for (const line of combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      const m = line.match(/^["']?([A-Za-z_\- ]+?)["']?\s*[:=]\s*["']?(\S+?)["']?,?$/);
      pairs.push(m ? [m[1], m[2]] : ["", line]);
    }
  }
  if (pairs.length === 1 && !pairs[0][0]) pairs = combined.split(/[\s,;|]+/).filter(Boolean).map((t) => ["", t]);
  for (const [name, v] of pairs) {
    const n = name.toLowerCase();
    let as = "unknown";
    if (/refresh/.test(n) || (!n && looksJwt(v))) { refresh ||= v; as = "refresh token"; }
    else if (/secret/.test(n)) { clientSecret ||= v; as = "client secret"; }
    else if (/client.?id|^id$/.test(n) || (!n && looksUuid(v))) { clientId ||= v; as = "client id"; }
    shape.push(`${name ? `"${name}"` : "unnamed"} (${v.length} chars${looksJwt(v) ? ", JWT" : ""}${looksUuid(v) ? ", UUID" : ""}) -> ${as}`);
  }
  // One unnamed leftover besides a refresh token is most likely the client secret.
  if (refresh && !clientSecret) {
    const left = pairs.filter(([n, v]) => !n && v !== refresh && v !== clientId);
    if (left.length === 1) { clientSecret = left[0][1]; shape.push("the one other unnamed value taken as the client secret"); }
  }
  console.log(`TASTYTRADE_API_KEY holds ${pairs.length} value(s): ${shape.join("; ")}`);
}
console.log(`Have: client id ${clientId ? "yes" : "no"}, client secret ${clientSecret ? "yes" : "no"}, refresh token ${refresh ? "yes" : "no"}`);
if (!refresh || !clientSecret) {
  console.error("Need a refresh token and a client secret (personal OAuth grant). Stopping before any call.");
  process.exit(2);
}
const secrets = [clientId, clientSecret, refresh].filter(Boolean);
const scrub = (s) => secrets.reduce((a, x) => a.split(x).join("[hidden]"), String(s));

// 1. Token exchange
const tr = await fetch(`${BASE}/oauth/token`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json", "user-agent": UA },
  body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refresh, client_secret: clientSecret, ...(clientId ? { client_id: clientId } : {}) }),
}).catch((e) => ({ status: "network error", text: async () => e.message }));
const ttext = await tr.text();
let tok = null; try { tok = JSON.parse(ttext); } catch {}
if (tr.status !== 200 || !tok?.access_token) {
  console.error(`Token exchange failed: ${tr.status} ${scrub(ttext).replace(/eyJ[\w.-]+/g, "[token]").slice(0, 300)}`);
  process.exit(3);
}
const access = tok.access_token; secrets.push(access);
console.log(`Token exchange OK (expires in ${tok.expires_in ?? "?"} s, scopes: ${tok.scope ?? "?"})`);
const H = { authorization: `Bearer ${access}`, accept: "application/json", "user-agent": UA };

async function get(path) {
  try {
    const r = await fetch(BASE + path, { headers: H });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch {}
    return { status: r.status, body, text: scrub(text).slice(0, 300) };
  } catch (e) { return { status: "network error", body: null, text: scrub(e.message) }; }
}
const ok = (r) => r.status === 200;
const err = (r) => r.body?.error?.message || r.body?.error?.code || r.text;
const rows = [];
const add = (name, r, verdict, detail) => { rows.push([verdict, name, r.status, detail]); console.log(`${verdict}\t${name} [${r.status}] ${detail}`); };
const items = (r) => r.body?.data?.items || [];

// 2. Accounts (count only; marks whether market data needs funding)
{
  const r = await get("/customers/me/accounts");
  add("Accounts on this login", r, ok(r) ? "PASS" : "FAIL", ok(r) ? `${items(r).length} account(s)` : err(r));
}
// 3. Market metrics: IV rank, IV percentile, realized vol, earnings, borrow
{
  const r = await get("/market-metrics?symbols=AAPL,NVDA,DIS,BA,HYG,ZS,CSCO,SPY");
  const it = items(r);
  const fmt = (m) => `${m.symbol}: IV rank ${m["implied-volatility-index-rank"] ?? m["tw-implied-volatility-index-rank"] ?? "-"}, IV pct ${m["implied-volatility-percentile"] ?? "-"}, IV ${m["implied-volatility-index"] ?? "-"}, HV30 ${m["historical-volatility-30-day"] ?? "-"}, beta ${m.beta ?? "-"}, earnings ${m.earnings?.["expected-report-date"] ?? "-"} ${m.earnings?.["time-of-day"] ?? ""}, borrow ${m["borrow-rate"] ?? "-"}, liquidity ${m["liquidity-rating"] ?? "-"}`;
  add("Market metrics (8 names incl. new DIS/BA/HYG/ZS/CSCO)", r, ok(r) && it.length ? "PASS" : "FAIL", ok(r) ? `${it.length} rows; ${it.slice(0, 8).map(fmt).join(" | ")}` : err(r));
  if (ok(r) && it[0]) console.log(`  fields on a row: ${Object.keys(it[0]).join(", ")}`);
}
// 4. Option chain (nested)
let sampleOcc = null;
{
  const r = await get("/option-chains/AAPL/nested");
  const exps = r.body?.data?.items?.[0]?.expirations || [];
  const strikes = exps.reduce((a, e) => a + (e.strikes?.length || 0), 0);
  const mid = exps[Math.min(3, exps.length - 1)];
  const st = mid?.strikes?.[Math.floor((mid?.strikes?.length || 0) / 2)];
  sampleOcc = st?.call || null;
  add("AAPL option chain (nested)", r, ok(r) && exps.length ? "PASS" : "FAIL", ok(r) ? `${exps.length} expirations, ${strikes} strikes; sample call ${sampleOcc || "-"}` : err(r));
}
// 5. Live quotes by type (stocks + one option)
{
  const q = new URLSearchParams({ equity: "AAPL,SPY,NVDA" });
  if (sampleOcc) q.set("equity-option", sampleOcc);
  const r = await get(`/market-data/by-type?${q}`);
  const it = items(r);
  const fmt = (m) => `${m.symbol}: bid ${m.bid ?? "-"} ask ${m.ask ?? "-"} last ${m.last ?? "-"} at ${m["updated-at"] ?? "-"}${m.delta != null ? ` delta ${m.delta} IV ${m.volatility ?? m["implied-volatility"] ?? "-"}` : ""}`;
  add("Live quotes: AAPL, SPY, NVDA + one AAPL option", r, ok(r) && it.length ? "PASS" : "FAIL", ok(r) ? `${it.length} rows; ${it.map(fmt).join(" | ")}` : err(r));
  if (ok(r) && it.find((m) => m["instrument-type"] === "Equity Option")) console.log(`  option row fields: ${Object.keys(it.find((m) => m["instrument-type"] === "Equity Option")).join(", ")}`);
}
// 6. Past earnings reports
{
  const r = await get("/market-metrics/historic-corporate-events/earnings-reports/AAPL?start-date=2024-01-01");
  const it = items(r);
  add("AAPL past earnings reports since 2024", r, ok(r) && it.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"), ok(r) ? `${it.length} reports; latest ${it.at(-1)?.["occurred-date"] ?? "-"} EPS ${it.at(-1)?.eps ?? "-"}` : err(r));
}
// 7. Streaming token (DXLink) available?
{
  const r = await get("/api-quote-tokens");
  add("Streaming quote token (DXLink)", r, ok(r) ? "PASS" : "FAIL", ok(r) ? `level ${r.body?.data?.level ?? "-"}, streamer url given: ${r.body?.data?.["dxlink-url"] ? "yes" : "no"}` : err(r));
}
// 8. Instrument lookup
{
  const r = await get("/instruments/equities/AAPL");
  add("Instrument lookup AAPL", r, ok(r) ? "PASS" : "FAIL", ok(r) ? `${r.body?.data?.description ?? "-"}; options tradable: ${r.body?.data?.["is-options-closing-only"] === false ? "yes" : "?"}` : err(r));
}
const pass = rows.filter((r) => r[0] === "PASS").length;
console.log(`\n${pass} of ${rows.length} calls passed.`);
if (env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(env.GITHUB_STEP_SUMMARY, `## tastytrade data test\n\n| Result | Call | Status |\n|---|---|---|\n${rows.map((r) => `| ${r[0]} | ${r[1]} | ${r[2]} |`).join("\n")}\n`);
}
