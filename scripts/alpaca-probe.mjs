#!/usr/bin/env node
// One-off, read-only Alpaca probe (2026-12-10): volumes and field names only.
// GET requests only. Prints counts, sizes and field NAMES; never a key, an
// account value, a headline or article text (public Actions log).
const raw = String(process.env.ALPACA_API_KEY || "").trim();
const kv = Object.fromEntries(raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  .map((l) => l.match(/^["']?([A-Za-z_\- ]+)["']?\s*[:=]\s*["']?([^"'\s,]+)["']?,?$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const secName = Object.keys(kv).find((k) => /secret/i.test(k));
const keyName = Object.keys(kv).find((k) => k !== secName && (/key|id/i.test(k)));
const KEY = kv[keyName], SECRET = kv[secName];
if (!KEY || !SECRET) { console.log("no key found"); process.exit(2); }
const H = { "APCA-API-KEY-ID": KEY, "APCA-API-SECRET-KEY": SECRET, accept: "application/json" };
const DATA = "https://data.alpaca.markets";
const PAPER = "https://paper-api.alpaca.markets";
const TICKERS = ["SPY","QQQ","IWM","SMH","UVXY","TLT","USO","GLD","SLV","KWEB","EWY","HYG","AAPL","MSFT","AMZN","META","GOOGL","TSLA","NVDA","AMD","AVGO","MU","INTC","QCOM","ARM","TSM","ASML","LRCX","AMAT","MRVL","ORCL","CRM","ADBE","NOW","PLTR","SNOW","NET","CRWD","PANW","ZS","CSCO","IBM","DELL","HPE","ANET","SMCI","COIN","HOOD","PYPL","SQ","V","MA","JPM","GS","BAC","WFC","XOM","CVX","LLY","UNH","NFLX","DIS","BA","UBER","SHOP","ABNB","WMT","COST","HD","NKE","SBUX","MCD","KO","PEP","PG","JNJ","PFE","MRK","ABBV","CAT","DE","GE","VRT"];
let calls = 0;
async function get(url) {
  calls++;
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: H });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch {}
    return { status: r.status, body, bytes: text.length, ms: Date.now() - t0 };
  } catch (e) { return { status: "network", body: null, bytes: 0, ms: Date.now() - t0 }; }
}
const strip = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
// 1. News volume for covered tickers on sample days (all pages).
async function newsDay(day, symbols, content) {
  let token = null, n = 0, pages = 0, bytes = 0, plain = 0, withBody = 0, src = {}, symsPer = 0, covered = 0, fields = new Set(), html = 0;
  const want = new Set(symbols);
  do {
    const u = new URL(`${DATA}/v1beta1/news`);
    if (symbols.length) u.searchParams.set("symbols", symbols.join(","));
    u.searchParams.set("start", `${day}T00:00:00Z`); u.searchParams.set("end", `${day}T23:59:59Z`);
    u.searchParams.set("limit", "50"); u.searchParams.set("sort", "asc");
    if (content) u.searchParams.set("include_content", "true");
    if (token) u.searchParams.set("page_token", token);
    const r = await get(u.toString());
    if (r.status !== 200) { console.log(`news ${day}: HTTP ${r.status}`); return null; }
    pages++; bytes += r.bytes;
    for (const a of r.body.news || []) {
      n++; Object.keys(a).forEach((k) => fields.add(k));
      src[a.source] = (src[a.source] || 0) + 1;
      const p = strip(a.content); plain += p.length; if (p.length > 200) withBody++;
      if (/<[a-z]/i.test(a.content || "")) html++;
      symsPer += (a.symbols || []).length;
      if ((a.symbols || []).some((s) => want.has(s))) covered++;
    }
    token = r.body.next_page_token || null;
  } while (token && pages < 60);
  return { n, pages, bytes, plain, withBody, src, symsPer, covered, fields: [...fields].sort(), html };
}
const days = ["2026-05-05", "2026-08-12", "2026-11-18", "2026-12-08", "2026-12-09"];
for (const d of days) {
  const c = await newsDay(d, TICKERS, true);
  if (c) console.log(`news covered ${d}: ${c.n} articles, ${c.pages} pages, ${(c.bytes/1024).toFixed(0)} KB raw json, plain text ${(c.plain/1024).toFixed(0)} KB, ${c.withBody} with body>200 chars, ${c.html} with html, avg symbols ${(c.symsPer/Math.max(1,c.n)).toFixed(1)}, sources ${JSON.stringify(c.src)}`);
}
{
  const c = await newsDay("2026-12-09", [], false);
  if (c) console.log(`news ALL (no symbol filter, no content) 2026-12-09: ${c.n} articles, ${c.pages} pages, covered-symbol articles ${c.covered}, fields ${c.fields.join(",")}`);
}
// Per-symbol counts over one week for a spread of names (for the news-gate base).
{
  const per = {};
  let token = null, pages = 0;
  do {
    const u = new URL(`${DATA}/v1beta1/news`);
    u.searchParams.set("symbols", TICKERS.join(",")); u.searchParams.set("start", "2026-12-01T00:00:00Z"); u.searchParams.set("end", "2026-12-08T00:00:00Z");
    u.searchParams.set("limit", "50"); if (token) u.searchParams.set("page_token", token);
    const r = await get(u.toString()); if (r.status !== 200) break; pages++;
    for (const a of r.body.news || []) for (const s of a.symbols || []) if (TICKERS.includes(s)) per[s] = (per[s] || 0) + 1;
    token = r.body.next_page_token || null;
  } while (token && pages < 80);
  const vals = TICKERS.map((s) => per[s] || 0).sort((a, b) => a - b);
  const med = vals[Math.floor(vals.length / 2)];
  console.log(`news per stock Dec 1-7 (${pages} pages): zero for ${vals.filter((v) => v === 0).length} of ${TICKERS.length}; median ${med}/week; p90 ${vals[Math.floor(vals.length*0.9)]}; max ${vals[vals.length-1]}; under 7/week ${vals.filter((v) => v < 7).length}`);
  console.log(`zero-news symbols: ${TICKERS.filter((s) => !per[s]).join(",")}`);
}
// 2. Screeners shape
{
  const a = await get(`${DATA}/v1beta1/screener/stocks/most-actives?by=volume&top=50`);
  const row = (a.body?.most_actives || [])[0] || {};
  console.log(`most-actives: HTTP ${a.status}, ${(a.body?.most_actives || []).length} rows, row fields ${Object.keys(row).join(",")}, top-level ${Object.keys(a.body || {}).join(",")}`);
  const t = await get(`${DATA}/v1beta1/screener/stocks/most-actives?by=trades&top=50`);
  console.log(`most-actives by trades: HTTP ${t.status}, ${(t.body?.most_actives || []).length} rows`);
  const m = await get(`${DATA}/v1beta1/screener/stocks/movers?top=50`);
  const g = (m.body?.gainers || [])[0] || {};
  console.log(`movers: HTTP ${m.status}, gainers ${(m.body?.gainers || []).length}, losers ${(m.body?.losers || []).length}, row fields ${Object.keys(g).join(",")}, top-level ${Object.keys(m.body || {}).join(",")}, market_type ${m.body?.market_type}`);
  const covA = (a.body?.most_actives || []).filter((x) => TICKERS.includes(x.symbol)).length;
  const covM = [...(m.body?.gainers || []), ...(m.body?.losers || [])].filter((x) => TICKERS.includes(x.symbol)).length;
  console.log(`covered names in most-actives ${covA}/50, in movers ${covM}/100`);
  const m100 = await get(`${DATA}/v1beta1/screener/stocks/movers?top=100`);
  console.log(`movers top=100: HTTP ${m100.status} ${m100.status !== 200 ? JSON.stringify(m100.body).slice(0, 120) : ""}`);
}
// 3. Corporate actions: last 120 days + next 120 days for covered names
{
  const today = new Date(); const d = (ms) => new Date(ms).toISOString().slice(0, 10);
  let token = null, pages = 0; const kinds = {}; const fields = {};
  do {
    const u = new URL(`${DATA}/v1/corporate-actions`);
    u.searchParams.set("symbols", TICKERS.join(",")); u.searchParams.set("start", d(today - 120 * 864e5)); u.searchParams.set("end", d(+today + 120 * 864e5)); u.searchParams.set("limit", "1000");
    if (token) u.searchParams.set("page_token", token);
    const r = await get(u.toString()); if (r.status !== 200) { console.log(`corporate actions HTTP ${r.status}`); break; } pages++;
    for (const [k, list] of Object.entries(r.body.corporate_actions || {})) { kinds[k] = (kinds[k] || 0) + (list || []).length; if ((list || [])[0]) fields[k] = Object.keys(list[0]).join(","); }
    token = r.body.next_page_token || null;
  } while (token && pages < 10);
  console.log(`corporate actions +/-120d covered: ${pages} pages, ${JSON.stringify(kinds)}`);
  for (const [k, f] of Object.entries(fields)) console.log(`  fields ${k}: ${f}`);
  const fut = await get(`${DATA}/v1/corporate-actions?symbols=${TICKERS.join(",")}&start=${d(+today)}&end=${d(+today + 90 * 864e5)}&limit=1000`);
  const fk = Object.fromEntries(Object.entries(fut.body?.corporate_actions || {}).map(([k, l]) => [k, (l || []).length]));
  console.log(`corporate actions next 90d only: HTTP ${fut.status} ${JSON.stringify(fk)}`);
  const all = await get(`${DATA}/v1/corporate-actions?types=forward_split,reverse_split&start=${d(+today)}&end=${d(+today + 60 * 864e5)}&limit=1000`);
  const ak = Object.fromEntries(Object.entries(all.body?.corporate_actions || {}).map(([k, l]) => [k, (l || []).length]));
  console.log(`whole-market splits next 60d: HTTP ${all.status} ${JSON.stringify(ak)} ${all.status !== 200 ? JSON.stringify(all.body).slice(0, 160) : ""}`);
}
// 4. Bars volume: one symbol, 1Min, one day; 5Min one year
{
  const r = await get(`${DATA}/v2/stocks/bars?symbols=AAPL&timeframe=1Min&start=2026-12-08T00:00:00Z&end=2026-12-08T23:59:59Z&feed=sip&limit=10000&adjustment=raw`);
  const b = r.body?.bars?.AAPL || [];
  console.log(`1Min AAPL 2026-12-08: HTTP ${r.status}, ${b.length} bars (incl. extended hours), ${(r.bytes/1024).toFixed(0)} KB json, bar fields ${Object.keys(b[0] || {}).join(",")}`);
  const multi = await get(`${DATA}/v2/stocks/bars?symbols=AAPL,MSFT,NVDA&timeframe=1Min&start=2026-12-08T14:30:00Z&end=2026-12-08T21:00:00Z&feed=sip&limit=10000`);
  console.log(`1Min 3 symbols regular session: HTTP ${multi.status}, ${Object.values(multi.body?.bars || {}).reduce((a, l) => a + l.length, 0)} bars, next token ${!!multi.body?.next_page_token}`);
  const rec = await get(`${DATA}/v2/stocks/bars?symbols=AAPL&timeframe=1Min&start=${new Date(Date.now() - 30 * 60e3).toISOString().slice(0, 19)}Z&feed=sip&limit=100`);
  console.log(`1Min SIP last 30 min (no end): HTTP ${rec.status}, ${(rec.body?.bars?.AAPL || []).length} bars`);
  const del = await get(`${DATA}/v2/stocks/bars?symbols=AAPL&timeframe=1Min&start=${new Date(Date.now() - 60 * 60e3).toISOString().slice(0, 19)}Z&end=${new Date(Date.now() - 16 * 60e3).toISOString().slice(0, 19)}Z&feed=sip&limit=100`);
  console.log(`1Min SIP 60-16 min ago: HTTP ${del.status}, ${(del.body?.bars?.AAPL || []).length} bars`);
}
// 5. Option contracts listing (trading API, read-only GET) incl. expired
{
  const r = await get(`${PAPER}/v2/options/contracts?underlying_symbols=AAPL&status=inactive&expiration_date_gte=2024-03-01&expiration_date_lte=2024-03-31&limit=100`);
  const c = r.body?.option_contracts || [];
  console.log(`option contracts (expired, AAPL Mar 2024): HTTP ${r.status}, ${c.length} rows, next ${!!r.body?.next_page_token}, fields ${Object.keys(c[0] || {}).join(",")}`);
  const ob = await get(`${DATA}/v1beta1/options/bars?symbols=${encodeURIComponent((c[0] || {}).symbol || "AAPL240315C00175000")}&timeframe=1Day&start=2024-01-01&end=2024-04-01&limit=1000`);
  console.log(`option bars for the first listed contract: HTTP ${ob.status}, ${Object.values(ob.body?.bars || {}).reduce((a, l) => a + l.length, 0)} bars`);
  const old = await get(`${DATA}/v1beta1/options/bars?symbols=AAPL240119C00190000&timeframe=1Day&start=2023-10-01&end=2024-01-20&limit=1000`);
  console.log(`option bars Jan 2024 expiry (before Feb 2024): HTTP ${old.status}, ${Object.values(old.body?.bars || {}).reduce((a, l) => a + l.length, 0)} bars, first ${(Object.values(old.body?.bars || {})[0] || [])[0]?.t || "-"}`);
  const mb = await get(`${DATA}/v1beta1/options/bars?symbols=AAPL240315C00175000&timeframe=1Hour&start=2024-03-01&end=2024-03-16&limit=1000`);
  console.log(`option hourly bars Mar 2024: HTTP ${mb.status}, ${Object.values(mb.body?.bars || {}).reduce((a, l) => a + l.length, 0)} bars`);
}
// 6. Rate limit header
{
  const r = await fetch(`${DATA}/v1beta1/screener/stocks/movers?top=5`, { headers: H });
  calls++;
  console.log(`rate limit headers: limit ${r.headers.get("x-ratelimit-limit")}, remaining ${r.headers.get("x-ratelimit-remaining")}`);
}
console.log(`total calls ${calls}`);
