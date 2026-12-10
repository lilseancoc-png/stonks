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
const [KEY_NAME, KEY] = pick(["ALPACA_KEY_ID", "ALPACA_API_KEY_ID", "ALPACA_API_KEY", "APCA_API_KEY_ID", "ALPACA_KEY"]);
const [SECRET_NAME, SECRET] = pick(["ALPACA_SECRET_KEY", "ALPACA_API_SECRET_KEY", "ALPACA_API_SECRET", "APCA_API_SECRET_KEY", "ALPACA_SECRET"]);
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
