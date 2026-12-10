#!/usr/bin/env node
// Alpaca free-plan test (Mingstreet, 2026-12-10). READ-ONLY: GET requests only,
// no orders, no account changes. Reads ALPACA_KEY_ID / ALPACA_SECRET_KEY from
// ~/.mingstreet/alpaca.env (or the environment). Never prints the key or secret.
// Writes a report next to this script: alpaca-free-plan-report.md
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const envFile = join(homedir(), ".mingstreet", "alpaca.env");
const env = { ...process.env };
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?([^"\s]*)"?\s*$/);
    if (m) env[m[1]] = m[2];
  }
}
// Accept the common secret names; report only which name was used.
const pick = (names) => { for (const n of names) if (env[n]) return [n, env[n]]; return [null, null]; };
let [KEY_NAME, KEY] = pick(["ALPACA_KEY_ID", "ALPACA_API_KEY_ID", "ALPACA_API_KEY", "APCA_API_KEY_ID", "ALPACA_KEY"]);
let [SECRET_NAME, SECRET] = pick(["ALPACA_SECRET_KEY", "ALPACA_API_SECRET_KEY", "ALPACA_API_SECRET", "APCA_API_SECRET_KEY", "ALPACA_SECRET"]);
// One secret holding both values: split it. Prints only the format found.
function splitCombined(raw) {
  const v = String(raw).trim();
  const isKeyId = (t) => /^[PAC]K[A-Z0-9]{10,}$/.test(t);
  try { // JSON object
    const o = JSON.parse(v);
    if (o && typeof o === "object") {
      const vals = Object.entries(o).map(([k, x]) => [k.toLowerCase(), String(x).trim()]);
      const key = vals.find(([k, x]) => /key.?id|api.?key$|^key$/.test(k) || isKeyId(x));
      const sec = vals.find(([k]) => /secret/.test(k));
      if (key && sec) return ["json", key[1], sec[1]];
    }
  } catch {}
  const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const kv = lines.map((l) => l.match(/^["']?([A-Za-z_\- ]+)["']?\s*[:=]\s*["']?([^"'\s,]+)["']?,?$/)).filter(Boolean);
  if (kv.length >= 2) { // NAME=VALUE / Name: value lines
    const sec = kv.find((m) => /secret/i.test(m[1]));
    const key = kv.find((m) => m !== sec && (/key|id/i.test(m[1]) || isKeyId(m[2])));
    if (key && sec) return ["name=value lines", key[2], sec[2]];
  }
  const toks = v.split(/[\s,;:|]+/).map((t) => t.replace(/^["']|["']$/g, "")).filter((t) => t.length >= 16);
  if (toks.length >= 2) {
    const key = toks.find(isKeyId) || toks[0];
    const sec = toks.filter((t) => t !== key).sort((a, b) => b.length - a.length)[0];
    if (key && sec) return ["two values with a separator", key, sec];
  }
  if (toks.length === 1 && isKeyId(v.slice(0, 20)) && v.length >= 50) return ["key then secret, no separator", v.slice(0, 20), v.slice(20)];
  return [null, null, null];
}
if (KEY && !SECRET) {
  const [fmt, k, s] = splitCombined(KEY);
  if (fmt) {
    console.log(`${KEY_NAME} holds both values (${fmt}); split it. Key ID length ${k.length}, starts ${k.slice(0, 2)}; secret length ${s.length}.`);
    KEY = k; SECRET = s; SECRET_NAME = `${KEY_NAME} (second part)`;
  } else {
    const shape = String(KEY).trim();
    console.error(`${KEY_NAME} holds one value of length ${shape.length}, ${shape.split(/\r?\n/).length} line(s); could not find a secret in it.`);
  }
}
if (!KEY || !SECRET || KEY.includes("PASTE") || SECRET.includes("PASTE")) {
  console.error(`Key name found: ${KEY_NAME || "none"}; secret name found: ${SECRET_NAME || "none"}.`);
  console.error(`No Alpaca key found. Fill in ${envFile} (ALPACA_KEY_ID=..., ALPACA_SECRET_KEY=...) and run again.`);
  process.exit(2);
}
const H = { "APCA-API-KEY-ID": KEY, "APCA-API-SECRET-KEY": SECRET, accept: "application/json" };
const DATA = "https://data.alpaca.markets";
const scrub = (s) => String(s).split(KEY).join("[key]").split(SECRET).join("[secret]");

async function get(url) {
  try {
    const r = await fetch(url, { headers: H });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch {}
    return { status: r.status, body, text: scrub(text).slice(0, 300) };
  } catch (e) { return { status: "network error", body: null, text: scrub(e.message) }; }
}
const rows = [];
function add(test, res, verdict, detail) {
  rows.push({ test, status: res.status, verdict, detail: scrub(detail) });
  console.log(`${verdict.padEnd(7)} ${test} [${res.status}] ${scrub(detail)}`);
}
const ok = (r) => r.status === 200 && r.body;
const err = (r) => (r.body && (r.body.message || r.body.error)) || r.text;

// 1. News latest
{
  const r = await get(`${DATA}/v1beta1/news?symbols=NVDA,AAPL&limit=5&sort=desc`);
  const n = r.body?.news || [];
  add("News: latest headlines (NVDA, AAPL)", r, ok(r) && n.length ? "PASS" : "FAIL",
    ok(r) ? `${n.length} items; newest ${n[0]?.created_at || "-"} from ${n[0]?.source || "-"}: "${(n[0]?.headline || "").slice(0, 90)}"; body text included: ${n.some(x => (x.content || "").length > 0) ? "yes" : "no"}` : err(r));
}
// 2. News history depth
{
  const r = await get(`${DATA}/v1beta1/news?symbols=AAPL&start=2016-01-04T00:00:00Z&end=2016-02-01T00:00:00Z&limit=3&sort=asc`);
  const n = r.body?.news || [];
  add("News: history back to Jan 2016", r, ok(r) && n.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${n.length} items; oldest ${n[0]?.created_at || "-"}` : err(r));
}
// 2b. News depth by year (no symbol filter) and full article text
for (const y of [2015, 2017, 2019, 2021, 2023]) {
  const r = await get(`${DATA}/v1beta1/news?start=${y}-03-02T00:00:00Z&end=${y}-03-06T00:00:00Z&limit=3&sort=asc`);
  const n = r.body?.news || [];
  add(`News: any headlines in early March ${y}`, r, ok(r) && n.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${n.length} items; first ${n[0]?.created_at || "-"} from ${n[0]?.source || "-"}` : err(r));
}
{
  const r = await get(`${DATA}/v1beta1/news?symbols=NVDA&limit=5&sort=desc&include_content=true`);
  const n = r.body?.news || [];
  const withBody = n.filter((x) => (x.content || "").length > 200).length;
  add("News: full article text (include_content)", r, ok(r) && withBody ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${withBody} of ${n.length} with body text; sources ${[...new Set(n.map((x) => x.source))].join(", ")}` : err(r));
}
// 2c. Re-check: newest headline before each cut-off date (finds where the archive starts)
for (const end of ["2016-06-01", "2020-01-01", "2024-01-01", "2025-06-01", "2026-06-01", "2026-11-01"]) {
  const r = await get(`${DATA}/v1beta1/news?end=${end}T00:00:00Z&limit=1&sort=desc`);
  const n = r.body?.news || [];
  add(`News: newest headline before ${end}`, r, ok(r) && n.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${n.length} items; ${n[0]?.created_at || "-"} from ${n[0]?.source || "-"}` : err(r));
}
{
  const r = await get(`${DATA}/v1beta1/news?sort=asc&limit=1&start=2000-01-01T00:00:00Z`);
  const n = r.body?.news || [];
  add("News: oldest headline in the archive", r, ok(r) && n.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${n[0]?.created_at || "-"} from ${n[0]?.source || "-"}` : err(r));
}
// 2d. Re-check SIP: last 15 minutes vs older full-market quotes and trades
{
  const end = new Date(Date.now() - 16 * 60e3).toISOString();
  const start = new Date(Date.now() - 20 * 60e3).toISOString();
  const r = await get(`${DATA}/v2/stocks/AAPL/quotes?feed=sip&start=${start}&end=${end}&limit=3`);
  const q = r.body?.quotes || [];
  add("Stocks: full-market AAPL quotes 16-20 minutes ago", r, ok(r) && q.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${q.length} quotes; last ${q.at(-1)?.t || "-"}` : err(r));
}
{
  const r = await get(`${DATA}/v2/stocks/AAPL/trades/latest?feed=sip`);
  add("Stocks: latest full-market AAPL trade", r, ok(r) ? "PASS" : "FAIL", ok(r) ? `price ${r.body?.trade?.p} at ${r.body?.trade?.t}` : err(r));
}
{
  const r = await get(`${DATA}/v2/stocks/snapshots?symbols=AAPL,NVDA&feed=sip`);
  add("Stocks: full-market snapshot AAPL, NVDA", r, ok(r) ? "PASS" : "FAIL", ok(r) ? `symbols ${Object.keys(r.body || {}).join(", ")}` : err(r));
}
// 3. Most actives
{
  const r = await get(`${DATA}/v1beta1/screener/stocks/most-actives?by=volume&top=10`);
  const a = r.body?.most_actives || [];
  add("Screener: most active stocks", r, ok(r) && a.length ? "PASS" : "FAIL",
    ok(r) ? `${a.length} names, e.g. ${a.slice(0, 5).map(x => x.symbol).join(", ")}; last updated ${r.body.last_updated || "-"}` : err(r));
}
// 4. Movers
{
  const r = await get(`${DATA}/v1beta1/screener/stocks/movers?top=10`);
  const g = r.body?.gainers || [];
  add("Screener: top movers", r, ok(r) && g.length ? "PASS" : "FAIL",
    ok(r) ? `${g.length} gainers, ${(r.body.losers || []).length} losers, top gainer ${g[0]?.symbol || "-"} ${g[0]?.percent_change ?? ""}%; last updated ${r.body.last_updated || "-"}` : err(r));
}
// 5. Option chain snapshot (indicative)
{
  const today = new Date(), to = new Date(today.getTime() + 21 * 864e5);
  const d = (x) => x.toISOString().slice(0, 10);
  const r = await get(`${DATA}/v1beta1/options/snapshots/AAPL?feed=indicative&expiration_date_gte=${d(today)}&expiration_date_lte=${d(to)}&limit=200`);
  const snaps = Object.entries(r.body?.snapshots || {});
  const withGreeks = snaps.filter(([, s]) => s.greeks && s.greeks.delta != null).length;
  const withIv = snaps.filter(([, s]) => s.impliedVolatility != null).length;
  const sample = snaps.find(([, s]) => s.latestQuote && s.greeks);
  add("Options: AAPL chain snapshot (free indicative feed)", r, ok(r) && snaps.length ? "PASS" : "FAIL",
    ok(r) ? `${snaps.length} contracts; with greeks ${withGreeks}; with IV ${withIv}; sample ${sample ? `${sample[0]} bid ${sample[1].latestQuote.bp} ask ${sample[1].latestQuote.ap} delta ${sample[1].greeks.delta} IV ${sample[1].impliedVolatility ?? "-"} quote time ${sample[1].latestQuote.t}` : "-"}` : err(r));
}
// 6. Option history (expired contract)
{
  const r = await get(`${DATA}/v1beta1/options/bars?symbols=AAPL240315C00175000&timeframe=1Day&start=2024-02-01&end=2024-03-16`);
  const b = r.body?.bars?.AAPL240315C00175000 || [];
  add("Options: daily bars of an expired contract (Mar 2024)", r, ok(r) && b.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${b.length} bars, first ${b[0]?.t || "-"}` : err(r));
}
// 7. 1-minute bars, full market, 2016
{
  const r = await get(`${DATA}/v2/stocks/bars?symbols=AAPL&timeframe=1Min&start=2016-03-01T14:30:00Z&end=2016-03-01T15:00:00Z&feed=sip&limit=100`);
  const b = r.body?.bars?.AAPL || [];
  add("Stocks: 1-minute bars from 2016 (full market)", r, ok(r) && b.length ? "PASS" : (ok(r) ? "EMPTY" : "FAIL"),
    ok(r) ? `${b.length} bars, first ${b[0]?.t || "-"} close ${b[0]?.c ?? "-"}` : err(r));
}
// 8. Latest quote: IEX (free) vs full market
for (const feed of ["iex", "sip", "delayed_sip"]) {
  const r = await get(`${DATA}/v2/stocks/quotes/latest?symbols=AAPL&feed=${feed}`);
  const q = r.body?.quotes?.AAPL;
  add(`Stocks: latest AAPL quote, feed ${feed}`, r, ok(r) && q ? "PASS" : "FAIL",
    ok(r) && q ? `bid ${q.bp} ask ${q.ap} at ${q.t}` : err(r));
}
// 9. Corporate actions
{
  const r = await get(`${DATA}/v1/corporate-actions?symbols=AAPL,NVDA&start=2024-01-01&end=2024-12-31&limit=20`);
  const kinds = r.body?.corporate_actions ? Object.keys(r.body.corporate_actions).filter(k => (r.body.corporate_actions[k] || []).length) : [];
  add("Corporate actions (2024, AAPL/NVDA)", r, ok(r) ? "PASS" : "FAIL", ok(r) ? `types returned: ${kinds.join(", ") || "none"}` : err(r));
}

console.log(`Secrets used: ${KEY_NAME} / ${SECRET_NAME}`);
const md = [`# Alpaca free-plan test`, ``, `Run ${new Date().toISOString()} (read-only, no orders). Secrets used: ${KEY_NAME} / ${SECRET_NAME}.`, ``,
  `| Result | Test | HTTP | Detail |`, `| --- | --- | --- | --- |`,
  ...rows.map(r => `| ${r.verdict} | ${r.test} | ${r.status} | ${String(r.detail).replace(/\|/g, "/")} |`)].join("\n");
const out = env.REPORT_PATH || join(dirname(fileURLToPath(import.meta.url)), "alpaca-free-plan-report.md");
writeFileSync(out, md + "\n");
if (env.GITHUB_STEP_SUMMARY) writeFileSync(env.GITHUB_STEP_SUMMARY, md + "\n", { flag: "a" });
console.log(`\nReport: ${out}`);
