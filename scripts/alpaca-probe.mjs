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
const TICKERS_OLD = ["SPY","QQQ","IWM","SMH","UVXY","TLT","USO","GLD","SLV","KWEB","EWY","HYG","AAPL","MSFT","AMZN","META","GOOGL","TSLA","NVDA","AMD","AVGO","MU","INTC","QCOM","ARM","TSM","ASML","LRCX","AMAT","MRVL","ORCL","CRM","ADBE","NOW","PLTR","SNOW","NET","CRWD","PANW","ZS","CSCO","IBM","DELL","HPE","ANET","SMCI","COIN","HOOD","PYPL","SQ","V","MA","JPM","GS","BAC","WFC","XOM","CVX","LLY","UNH","NFLX","DIS","BA","UBER","SHOP","ABNB","WMT","COST","HD","NKE","SBUX","MCD","KO","PEP","PG","JNJ","PFE","MRK","ABBV","CAT","DE","GE","VRT"];
const TICKERS = "SPY,QQQ,IWM,SMH,UVXY,TLT,USO,GLD,SLV,KWEB,EWY,HYG,AAPL,MSFT,AMZN,META,GOOGL,TSLA,NVDA,TSM,AVGO,ORCL,NFLX,JPM,V,MA,LLY,MRNA,MRK,WMT,COST,CRWD,ADBE,SHOP,BAC,SCHW,BABA,MS,GS,HOOD,AXP,AMD,C,UNH,DELL,ASML,VST,NOW,ACN,OKTA,SNOW,CRM,FTNT,INTU,TEAM,NKE,PANW,IBM,QCOM,HD,PLTR,SBUX,ANET,TXN,INTC,NVO,CRWV,MRVL,AMAT,MU,BE,SNDK,WDC,DRAM,SPCX,ARM,VRT,TGT,UBER,DIS,BA,ZS,CSCO".split(",");
let calls = 0;
const ONLY2 = true;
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

const strip2 = (h) => String(h || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
// A. Per-stock news counts Dec 1-7 with the real list + GOOG alias, updated_at share, multi-symbol share.
{
  const syms = [...TICKERS, "GOOG"];
  const per = {}; let token = null, pages = 0, n = 0, upd = 0, multi = 0, outside = 0, sumLen = 0, maxLen = 0;
  do {
    const u = new URL(`${DATA}/v1beta1/news`);
    u.searchParams.set("symbols", syms.join(",")); u.searchParams.set("start", "2026-12-01T00:00:00Z"); u.searchParams.set("end", "2026-12-08T00:00:00Z");
    u.searchParams.set("limit", "50"); u.searchParams.set("include_content", "true"); if (token) u.searchParams.set("page_token", token);
    const r = await get(u.toString()); if (r.status !== 200) { console.log("news HTTP " + r.status); break; } pages++;
    for (const a of r.body.news || []) {
      n++; if (a.updated_at !== a.created_at) upd++; if ((a.symbols || []).length > 1) multi++;
      const L = strip2(a.content).length; sumLen += L; maxLen = Math.max(maxLen, L);
      for (const s of a.symbols || []) { if (syms.includes(s)) per[s] = (per[s] || 0) + 1; else outside++; }
    }
    token = r.body.next_page_token || null;
  } while (token && pages < 80);
  const vals = TICKERS.map((s) => per[s] || 0).sort((a, b) => a - b);
  console.log(`news Dec 1-7 real list: ${n} articles, ${pages} pages, updated later ${upd}, multi-symbol ${multi}, other symbols on them ${outside}, body avg ${Math.round(sumLen / Math.max(1, n))} max ${maxLen} chars`);
  console.log(`per stock/week: zero ${vals.filter((v) => v === 0).length}/${TICKERS.length}, median ${vals[Math.floor(vals.length / 2)]}, p75 ${vals[Math.floor(vals.length * 0.75)]}, p90 ${vals[Math.floor(vals.length * 0.9)]}, max ${vals[vals.length - 1]}, >=7/week ${vals.filter((v) => v >= 7).length}, >=14/week ${vals.filter((v) => v >= 14).length}`);
  console.log(`zero: ${TICKERS.filter((s) => !per[s]).join(",")}; GOOG ${per.GOOG || 0}, GOOGL ${per.GOOGL || 0}`);
}
// B. Split / merger field names (whole market, next 60 days and last 120)
{
  const d = (ms) => new Date(ms).toISOString().slice(0, 10);
  for (const [label, start, end] of [["next 60d", Date.now(), Date.now() + 60 * 864e5], ["last 180d", Date.now() - 180 * 864e5, Date.now()]]) {
    const r = await get(`${DATA}/v1/corporate-actions?types=forward_split,reverse_split,spin_off,cash_merger,stock_merger,stock_and_cash_merger,name_change,stock_dividend,redemption&start=${d(start)}&end=${d(end)}&limit=1000`);
    const ca = r.body?.corporate_actions || {};
    console.log(`whole market ${label}: HTTP ${r.status} ${JSON.stringify(Object.fromEntries(Object.entries(ca).map(([k, l]) => [k, (l || []).length])))} next ${!!r.body?.next_page_token}`);
    for (const [k, l] of Object.entries(ca)) if ((l || [])[0]) console.log(`  fields ${k}: ${Object.keys(l[0]).join(",")}`);
  }
  const bad = await get(`${DATA}/v1/corporate-actions?symbols=AAPL&types=forward_split&start=2020-08-01&end=2020-09-30`);
  const fs = bad.body?.corporate_actions?.forward_splits || [];
  console.log(`AAPL 2020 split: HTTP ${bad.status}, rows ${fs.length}, sample rates new ${fs[0]?.new_rate} old ${fs[0]?.old_rate} ex ${fs[0]?.ex_date}`);
}
console.log(`total calls ${calls}`);
