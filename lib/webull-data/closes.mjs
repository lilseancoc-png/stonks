// Webull daily closes log (R3 learned data checks, 2026-12-04).
//
// Once a day after the close the job (jobs/webull-closes.mjs) reads Webull's
// stock snapshot (GET /market-data/stocks/snapshots/list, 100 symbols a call,
// category US_STOCK or US_ETF; the same official endpoint the option saver
// reads for spot) for every covered name and keeps the session's regular
// close and the previous close. The bake compares them with Yahoo's daily
// bars (lib/price-sanity.mjs `sourceGap`): two sources that disagree on a
// close by more than a name's usual gap means one of them is wrong.
//
// Only a read taken after the close on the session's own ET date is kept
// (a read the next morning can carry pre-market prices in `price`, and its
// `close` field is not documented as the prior session's close), and only
// when the row's last trade is on that date (a halted or delisted name keeps
// an old close).
//
// Owner-only (Webull's terms of service section 5: no republishing without
// written consent). The checks show only the % gap between the two sources,
// never a Webull price. Pure functions.

export const CLOSES_KEY = "webull-closes.json";
export const CLOSES_VERSION = 1;
export const CLOSES_MAX_SESSIONS = 60;     // about three months per name, ~70 KB for 90 names
// Column order of each stored row.
export const CLOSES_COLUMNS = Object.freeze(["date", "close", "preClose", "volume"]);

const num = (v) => (v == null || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v)) ? null : Number(v));
const DATE10 = /^\d{4}-\d{2}-\d{2}$/;
const ET = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const etDateOf = (ms) => { const n = num(ms); return n && n > 0 ? ET.format(new Date(n)) : null; };
const r4 = (v) => (v == null ? null : Math.round(v * 10000) / 10000);

export function emptyClosesFile() {
  return { v: CLOSES_VERSION, key: CLOSES_KEY, updatedAt: null, lastDate: null, columns: CLOSES_COLUMNS.slice(), rows: {} };
}

// One stock snapshot row -> [date, close, preClose, volume], or null when
// the row is not a closing read of `date`: no positive close, or the last
// trade (else the quote time) is on another ET date.
export function closeRow(r, date) {
  if (!r || !DATE10.test(String(date || ""))) return null;
  const close = num(r.close), pre = num(r.pre_close), vol = num(r.volume);
  if (!(close > 0)) return null;
  const tradeDay = etDateOf(r.last_trade_time) || etDateOf(r.quote_time);
  if (tradeDay !== date) return null;
  return [date, r4(close), pre > 0 ? r4(pre) : null, vol != null && vol >= 0 ? Math.round(vol) : null];
}

// Upsert one session's rows ({ SYM: row }) into the file. A later read of
// the same date replaces an earlier one. Keeps the newest
// CLOSES_MAX_SESSIONS rows per name. Returns the file (mutated in place).
export function mergeCloses(file, rowsBySym, { nowIso = new Date().toISOString(), max = CLOSES_MAX_SESSIONS } = {}) {
  const f = file && typeof file === "object" && file.rows && typeof file.rows === "object" ? file : emptyClosesFile();
  for (const [sym, row] of Object.entries(rowsBySym || {})) {
    if (!Array.isArray(row) || row.length !== CLOSES_COLUMNS.length || !DATE10.test(String(row[0]))) continue;
    const byDate = new Map((Array.isArray(f.rows[sym]) ? f.rows[sym] : []).map((x) => [x[0], x]));
    byDate.set(row[0], row);
    f.rows[sym] = [...byDate.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-max);
    if (!f.lastDate || row[0] > f.lastDate) f.lastDate = row[0];
  }
  f.updatedAt = nowIso;
  return f;
}

// { SYM: Map(date -> { close, preClose }) } for the checks. Null when the
// file holds nothing.
export function closesBySymbol(file) {
  if (!file || typeof file !== "object" || !file.rows || typeof file.rows !== "object") return null;
  const out = {};
  for (const [sym, rows] of Object.entries(file.rows)) {
    if (!Array.isArray(rows)) continue;
    const m = new Map();
    for (const x of rows) if (Array.isArray(x) && DATE10.test(String(x[0])) && num(x[1]) > 0) m.set(x[0], { close: num(x[1]), preClose: num(x[2]) > 0 ? num(x[2]) : null });
    if (m.size) out[sym] = m;
  }
  return Object.keys(out).length ? out : null;
}

// Counts for the bake log: names and the newest date only.
export function closesSummary(file) {
  const rows = file && file.rows && typeof file.rows === "object" ? file.rows : {};
  const names = Object.values(rows).filter((r) => Array.isArray(r) && r.length).length;
  return { names, lastDate: file?.lastDate || null };
}
