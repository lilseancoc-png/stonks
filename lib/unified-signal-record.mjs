// Unified Signal forward record (2026-12-04, data storage audit fix 11).
// The Unified Signal Engine writes a full decision snapshot every 11:00 and
// 15:30 ET build, but nothing ever checked what its calls were worth. This
// record keeps one row per name per ET day (the day's first decision build)
// and scores it 10 sessions later: the stock's close-to-close return from the
// call day minus SPY's over the same sessions. The summary splits the scored
// rows by policy state (eligible, wait, watch, blocked...) and direction, and
// signs the excess by the direction (a bearish call scores when the stock
// lags SPY), so each state reads as "did this kind of call beat the market".
//
// Measurement only: nothing here changes a decision, a pick or an engine.
// Pure; build.mjs reads the prior file before the data/ wipe and writes it
// after. Owner-only (lib/premium-keys.mjs). No AI, no network.

import { prepareSeries, forwardReturn } from "./grade-research.mjs";

export const UNIFIED_SIGNAL_RECORD_KEY = "unified-signal-record.json";
export const UNIFIED_RECORD_VERSION = 1;
export const UNIFIED_RECORD_HORIZON = 10;
export const UNIFIED_RECORD_MAX_ROWS = 30000; // ~85 names x ~350 trading days
export const UNIFIED_RECORD_READ_MIN = 30;    // a state's first read needs this many scored rows
export const COLUMNS = Object.freeze(["date", "symbol", "status", "direction", "grade", "price", "ret", "spy", "excess"]);

const fin = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (fin(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (fin(v) ? Math.round(v * 1000) / 1000 : null);
const etDate = (iso) => new Date(Date.parse(iso)).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const C = Object.fromEntries(COLUMNS.map((c, i) => [c, i]));

function rowsOf(prior) {
  if (!prior || prior.v !== UNIFIED_RECORD_VERSION || !Array.isArray(prior.rows)) return [];
  return prior.rows.filter((r) => Array.isArray(r) && r.length === COLUMNS.length);
}

// Add today's calls (only the first decision build of an ET day adds rows:
// the 15:30 build does not overwrite 11:00) and score every row whose 10
// sessions have passed. `series`: { SYM: priceSeries-like {t,c} or {dates,closes} }.
export function updateUnifiedRecord(prior, { payload = null, series = {}, nowIso, spy = "SPY", horizon = UNIFIED_RECORD_HORIZON } = {}) {
  const rows = rowsOf(prior).map((r) => r.slice());
  const have = new Set(rows.map((r) => r[C.date] + "|" + r[C.symbol]));
  let added = 0;
  if (payload?.builtAtIso && Array.isArray(payload.decisions)) {
    const date = etDate(payload.builtAtIso);
    for (const d of payload.decisions) {
      if (!d?.symbol || have.has(date + "|" + d.symbol)) continue;
      rows.push([date, d.symbol, d.status || null, d.direction || null, r2(d.grade), r2(d.quote?.value), null, null, null]);
      have.add(date + "|" + d.symbol); added++;
    }
  }
  const prepared = {};
  const ser = (sym) => {
    if (!(sym in prepared)) { const p = series[sym] ? prepareSeries(series[sym]) : null; prepared[sym] = p?.dates?.length ? p : null; }
    return prepared[sym];
  };
  const spySer = ser(spy);
  let scored = 0;
  for (const r of rows) {
    if (fin(r[C.excess])) continue;
    const s = ser(r[C.symbol]);
    if (!s || !spySer) continue;
    // The stock must have a close on the call day itself (no stale fill).
    if (!s.index?.has?.(r[C.date]) || !spySer.index?.has?.(r[C.date])) continue;
    const a = forwardReturn(s, r[C.date], horizon, 0), m = forwardReturn(spySer, r[C.date], horizon, 0);
    if (!a || !m) continue;
    r[C.ret] = r2(a.ret); r[C.spy] = r2(m.ret); r[C.excess] = r2(a.ret - m.ret);
    scored++;
  }
  rows.sort((a, b) => (a[C.date] === b[C.date] ? a[C.symbol].localeCompare(b[C.symbol]) : a[C.date].localeCompare(b[C.date])));
  const kept = rows.slice(-UNIFIED_RECORD_MAX_ROWS);
  return { v: UNIFIED_RECORD_VERSION, updatedAtIso: nowIso, horizon, columns: [...COLUMNS], rows: kept, summary: summarizeUnifiedRecord(kept), lastRun: { added, scored } };
}

// The direction sign: bullish +1, bearish -1, anything else (mixed) 0, read
// unsigned (a mixed call has no side to be right about).
const dirSign = (d) => (d === "bullish" ? 1 : d === "bearish" ? -1 : 0);

function stats(list) {
  const vals = list.map((r) => (dirSign(r[C.direction]) || 1) * r[C.excess]);
  const n = vals.length;
  if (!n) return { n: 0, mean: null, hit: null, t: null, read: "too-few" };
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  // Rows of one day share the market, so the t statistic is taken over days:
  // each day's average signed excess is one observation.
  const byDay = new Map();
  list.forEach((r, i) => { const d = r[C.date]; byDay.set(d, (byDay.get(d) || []).concat(vals[i])); });
  const dayMeans = [...byDay.values()].map((v) => v.reduce((a, b) => a + b, 0) / v.length);
  const days = dayMeans.length;
  const dm = days ? dayMeans.reduce((a, b) => a + b, 0) / days : 0;
  const dsd = days > 1 ? Math.sqrt(dayMeans.reduce((s, v) => s + (v - dm) ** 2, 0) / (days - 1)) : null;
  const t = dsd && days > 2 ? dm / (dsd / Math.sqrt(days)) : null;
  const read = n < UNIFIED_RECORD_READ_MIN ? "too-few" : mean > 0 && (t ?? 0) >= 2 ? "beats" : mean < 0 && (t ?? 0) <= -2 ? "lags" : "no-edge";
  return { n, days, mean: r2(mean), hit: r3(vals.filter((v) => v > 0).length / n), t: r2(t), read };
}

export function summarizeUnifiedRecord(rows) {
  const done = rows.filter((r) => fin(r[C.excess]));
  const groups = new Map();
  for (const r of done) {
    const k = (r[C.status] || "unknown") + "|" + (r[C.direction] || "mixed");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const byState = [...groups.entries()].map(([k, list]) => { const [status, direction] = k.split("|"); return { status, direction, ...stats(list) }; })
    .sort((a, b) => b.n - a.n);
  const directional = done.filter((r) => dirSign(r[C.direction]));
  const dates = rows.map((r) => r[C.date]).sort();
  return {
    rows: rows.length, scored: done.length, pending: rows.length - done.length,
    first: dates[0] || null, last: dates[dates.length - 1] || null,
    all: stats(directional), byState,
    note: "Each row is the day's first decision for a name; scored 10 sessions later as the stock's return minus SPY's, signed by the call's direction (mixed calls unsigned). Days, not rows, set the t statistic. Measurement only.",
  };
}
