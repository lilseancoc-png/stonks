// Real option price history for research (2026-11-19, owner request).
//
// Source: DoltHub's post-no-preference/options database (option_chain table:
// daily end-of-day bid, ask, implied volatility and greeks for about 2,300
// US stocks and funds since 2019). It is free and keyless; the database
// states no license, so it is used for personal research only, and only
// aggregates (never a price row) are ever committed or shown on the site.
//
// The rows are written in the shared option-history shape agreed with the
// Webull option-price saver (engine roadmap wave 2), so the two sources can
// be read by the same code:
//   { date, symbol, underlying, expiry, strike, right, bid, ask, iv, delta,
//     gamma, vega, theta, source }
//   date / expiry  YYYY-MM-DD; symbol the OCC symbol without padding
//   (AAPL261218C00150000); right "C" | "P"; iv a decimal (0.32 = 32%);
//   any optional number may be null.
// Files: <dir>/<UNDERLYING>/<YEAR>.jsonl.gz, one row per line, by trade date.
// Optional extra fields (OPTION_HISTORY_EXTRA, 2026-11-29) ride the same row
// when a source has them (Webull's saver and ThetaData do; DoltHub does not):
// sizes, last and OHLC, volume, open interest, rho, the stock price beside
// the quote, quote times, cycle and Penny Pilot flag. A reader ignores what it
// does not know.
//
// Licensed sources (ThetaData, 2026-11-29): normalizeThetaRow / mergeThetaRows
// turn a ThetaData download into the same rows. ThetaData's subscriber
// agreement is personal internal use, no redistribution, and every row must
// be deleted within 30 days of the subscription ending, so its folder is
// written outside any git checkout with a LICENSED.json marker
// (scripts/thetadata-options-import.mjs) and removed by
// scripts/licensed-data-purge.mjs; only aggregate results are ever kept.
//
// Nothing here runs in the bake. Pure helpers are exported for the offline
// smoke test (scripts/option-history-smoke.mjs).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// The shared row's fields, in the order files write them.
export const OPTION_HISTORY_FIELDS = Object.freeze(["date", "symbol", "expiry", "strike", "right", "bid", "ask", "iv", "delta", "gamma", "vega", "theta", "source", "underlying"]);
export const OPTION_HISTORY_EXTRA = Object.freeze(["bid_size", "ask_size", "last", "open", "high", "low", "close", "pre_close", "volume", "trades", "oi",
  "deal_amount", "rho", "spot", "under_close", "quote_time", "last_trade_time", "delay_min", "instrument_id", "cycle", "pp", "stale", "wide"]);
export const THETADATA_SOURCE_NOTE = "ThetaData (licensed, personal internal use; rows deleted within 30 days of the subscription ending; aggregates only kept).";

export const DOLTHUB_API = "https://www.dolthub.com/api/v1alpha1/post-no-preference/options/master";
export const OPTION_HISTORY_SOURCE_NOTE = "DoltHub post-no-preference/options (no license stated; personal research use, aggregates only).";

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const isoDate = (v) => {
  if (v == null || v === "") return null;
  const s = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
};

// OCC symbol, unpadded: ROOT + YYMMDD + C/P + strike x 1000 in 8 digits.
export function occSymbol(underlying, expiryIso, right, strike) {
  const root = String(underlying || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiryIso || ""));
  const k = Math.round(Number(strike) * 1000);
  if (!root || !m || !(k > 0) || !/^[CP]$/.test(right)) return null;
  return `${root}${m[1].slice(2)}${m[2]}${m[3]}${right}${String(k).padStart(8, "0")}`;
}

export function rightOf(v) {
  const s = String(v ?? "").trim().toUpperCase();
  if (s === "C" || s === "CALL" || s === "CALLS") return "C";
  if (s === "P" || s === "PUT" || s === "PUTS") return "P";
  return null;
}

// One DoltHub row (column names vary a little between table versions) to the
// shared shape, or null when a required field is missing or the quote is
// impossible (ask below bid, no positive price at all).
export function normalizeDoltRow(r) {
  if (!r || typeof r !== "object") return null;
  const date = isoDate(r.date ?? r.quote_date ?? r.trade_date);
  const underlying = String(r.act_symbol ?? r.symbol ?? r.underlying ?? "").trim().toUpperCase();
  const expiry = isoDate(r.expiration ?? r.expiry ?? r.expiration_date);
  const strike = num(r.strike ?? r.strike_price);
  const right = rightOf(r.call_put ?? r.right ?? r.type ?? r.option_type);
  if (!date || !underlying || !expiry || !(strike > 0) || !right || expiry < date) return null;
  const bid = num(r.bid), ask = num(r.ask);
  if (bid == null && ask == null) return null;
  if (bid != null && ask != null && ask < bid) return null;
  if (!((ask ?? 0) > 0 || (bid ?? 0) > 0)) return null;
  let iv = num(r.vol ?? r.iv ?? r.implied_volatility);
  if (iv != null && iv > 5) iv = iv / 100;   // a percentage, not a decimal
  return {
    date, symbol: occSymbol(underlying, expiry, right, strike), underlying, expiry, strike, right,
    bid, ask, iv, delta: num(r.delta), gamma: num(r.gamma), vega: num(r.vega), theta: num(r.theta), source: "dolthub",
  };
}

// DoltHub SQL API answer: { query_execution_status, query_execution_message,
// schema, rows: [{ col: value }] }. Returns { rows, ok, message, truncated }.
export function parseDoltApi(body) {
  let j = body;
  if (typeof body === "string") { try { j = JSON.parse(body); } catch { return { rows: [], ok: false, message: "not JSON", truncated: false }; } }
  const status = String(j?.query_execution_status || "").toLowerCase();
  const rows = Array.isArray(j?.rows) ? j.rows : [];
  const ok = status === "success" || status === "rowlimit" || (!status && Array.isArray(j?.rows));
  return { rows, ok, message: j?.query_execution_message || null, truncated: status === "rowlimit" };
}

export function doltQueryUrl(sql) {
  return `${DOLTHUB_API}?q=${encodeURIComponent(sql)}`;
}

// Read every row of one underlying and year from a history folder. Returns a
// Map date -> [row]. A missing file is an empty map.
export function readYear(dir, underlying, year) {
  const file = path.join(dir, String(underlying).toUpperCase(), `${year}.jsonl.gz`);
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  const text = zlib.gunzipSync(fs.readFileSync(file)).toString("utf8");
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r?.date) continue;
    if (!out.has(r.date)) out.set(r.date, []);
    out.get(r.date).push(r);
  }
  return out;
}

// Merge rows into the folder: one file per underlying and year, rows keyed by
// date + OCC symbol (a later row replaces an earlier one for the same key),
// sorted by date then symbol. Returns the number of rows written.
export function writeRows(dir, rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!r?.underlying || !r.date || !r.symbol) continue;
    const k = `${r.underlying}|${r.date.slice(0, 4)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  let written = 0;
  for (const [k, list] of groups) {
    const [u, y] = k.split("|");
    const prior = readYear(dir, u, y);
    const byKey = new Map();
    for (const rs of prior.values()) for (const r of rs) byKey.set(`${r.date}|${r.symbol}`, r);
    for (const r of list) byKey.set(`${r.date}|${r.symbol}`, r);
    const all = [...byKey.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
    const file = path.join(dir, u, `${y}.jsonl.gz`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zlib.gzipSync(all.map((r) => JSON.stringify(r)).join("\n") + "\n"));
    written += all.length;
  }
  return written;
}

// A reader over a history folder with a per-(underlying, year) cache:
// rowsOn(underlying, date) -> [row] for that trade date (empty when none).
export function historyReader(dir) {
  const cache = new Map();
  const year = (u, y) => {
    const k = `${u}|${y}`;
    if (!cache.has(k)) cache.set(k, readYear(dir, u, y));
    return cache.get(k);
  };
  return {
    rowsOn: (underlying, date) => year(String(underlying).toUpperCase(), String(date).slice(0, 4)).get(date) || [],
    datesFor: (underlying, fromIso, toIso) => {
      const u = String(underlying).toUpperCase(), out = [];
      for (let y = Number(fromIso.slice(0, 4)); y <= Number(toIso.slice(0, 4)); y++) {
        for (const d of year(u, String(y)).keys()) if (d >= fromIso && d <= toIso) out.push(d);
      }
      return out.sort();
    },
  };
}

// --- ThetaData (2026-11-29) -------------------------------------------------
// One row of a ThetaData option download (Theta Terminal: end-of-day quote
// and trade rows, end-of-day Greeks rows with implied_vol and
// underlying_price, open interest rows), in CSV or JSON, to a partial shared
// row. Column names are read loosely because they differ between Terminal
// versions (v2 used `root`, a YYYYMMDD `date` and the strike in tenths of a
// cent; v3 uses `symbol`, ISO times and the strike in dollars): check the
// first file of a real download against this before a long import. Null when
// the contract cannot be named.
export function normalizeThetaRow(r) {
  if (!r || typeof r !== "object") return null;
  const lower = {};
  for (const [k, v] of Object.entries(r)) lower[String(k).trim().toLowerCase()] = v;
  const g = (...ks) => { for (const k of ks) if (lower[k] != null && lower[k] !== "") return lower[k]; return null; };
  const ymd = (v) => {
    if (v == null) return null;
    const t = String(v).trim();
    if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
    return isoDate(t);
  };
  const underlying = String(g("symbol", "root", "underlying", "ticker") || "").trim().toUpperCase();
  const expiry = ymd(g("expiration", "exp", "expiry"));
  let strike = num(g("strike", "strike_price"));
  // v2 strikes are in thousandths of a dollar (150000 = $150).
  if (strike != null && strike >= 10000 && Number.isInteger(strike)) strike = strike / 1000;
  const right = rightOf(g("right", "option_type", "type"));
  const date = ymd(g("date", "created", "timestamp", "last_trade", "ms_of_day_date"));
  if (!underlying || !expiry || !(strike > 0) || !right || !date || expiry < date) return null;
  let iv = num(g("implied_vol", "implied_volatility", "iv"));
  if (iv != null && (iv <= 0 || iv > 20)) iv = null; // ThetaData marks a failed solve with 0 or a sentinel
  const out = {
    date, symbol: occSymbol(underlying, expiry, right, strike), underlying, expiry, strike, right,
    bid: num(g("bid")), ask: num(g("ask")), iv, delta: num(g("delta")), gamma: num(g("gamma")), vega: num(g("vega")), theta: num(g("theta")),
    source: "thetadata",
    bid_size: num(g("bid_size")), ask_size: num(g("ask_size")), open: num(g("open")), high: num(g("high")), low: num(g("low")), close: num(g("close")),
    volume: num(g("volume")), trades: num(g("count")), oi: num(g("open_interest")), rho: num(g("rho")), spot: num(g("underlying_price")),
  };
  for (const k of Object.keys(out)) if (out[k] == null) delete out[k];
  return out;
}

// Merge partial ThetaData rows (quote, Greeks, open interest files for the
// same contracts) into one row per date + contract. A later file fills
// fields an earlier one left empty; it never blanks one. Rows with neither a
// bid, an ask nor a close are dropped, and an ask under the bid is dropped.
export function mergeThetaRows(parts) {
  const by = new Map();
  for (const p of parts) {
    if (!p?.symbol || !p.date) continue;
    const k = `${p.date}|${p.symbol}`;
    const cur = by.get(k);
    if (!cur) { by.set(k, { ...p }); continue; }
    for (const [f, v] of Object.entries(p)) if (cur[f] == null && v != null) cur[f] = v;
  }
  const out = [];
  for (const r of by.values()) {
    if (r.bid == null && r.ask == null && r.close == null) continue;
    if (r.bid != null && r.ask != null && r.ask < r.bid) continue;
    const row = {};
    for (const f of [...OPTION_HISTORY_FIELDS, ...OPTION_HISTORY_EXTRA]) row[f] = r[f] ?? null;
    out.push(row);
  }
  return out;
}

// CSV text to row objects (plain comma CSV with a header line, the form the
// Terminal writes; quoted fields with commas are handled).
export function parseCsv(text) {
  const lines = String(text || "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const split = (line) => {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
    }
    out.push(cur);
    return out;
  };
  const head = split(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((l) => { const v = split(l); const o = {}; head.forEach((h, i) => { o[h] = v[i]; }); return o; });
}
