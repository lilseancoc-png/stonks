// Long history for every covered stock (2026-12-10, "extend history for all
// our data"). Two stores in one Owner-internal key, stock-long-history.json,
// read before the wipe and refreshed a few names a build:
//
//   prices  weekly split-adjusted closes since LONG_PRICE_START (Yahoo chart,
//           interval 1wk, one call per name a week) plus the split dates, for
//           every name in TICKERS (funds too).
//   sec     each US filer's quarterly revenue, net income and diluted shares
//           as first filed (SEC company facts, one download per name every
//           LONG_SEC_REFRESH_DAYS), back LONG_SEC_YEARS fiscal years (the
//           XBRL record starts 2009 to 2011).
//
// From the two, longValuation() rebuilds each stock's weekly trailing P/E and
// price / sales: market value = the week's close times the latest filed
// diluted share count (moved onto the same split basis as the close) over the
// last four filed quarters, using only quarters filed by that week. The bands
// (lib/valuation-band.mjs) show it as each multiple's `long` range and the
// Valuation lab's own-history method uses its medians. A stock whose rebuilt
// multiple today is far from Yahoo's (another share class, an odd unit) is
// left out (`check`). Display and research only: no pick, grade, gate or
// engine reads it. No AI. Pure except refreshLongHistory, whose network calls
// come in as injected functions.

import { normalizeCompanyFacts, quarterlyFacts } from "./earnings-forecast.mjs";

export const LONG_HISTORY_KEY = "stock-long-history.json";
export const LONG_HISTORY_VERSION = 1;
export const LONG_PRICE_START = "2006-01-01";
export const LONG_SEC_YEARS = 18;
export const LONG_PRICE_REFRESH_DAYS = 7;
export const LONG_SEC_REFRESH_DAYS = 14;
// Per build: the 11:00 / 15:30 Top Picks runs take fewer so they stay quick.
export const LONG_BUDGET = Object.freeze({ prices: 20, sec: 8, decisionPrices: 6, decisionSec: 0 });
// Wall-clock cap for one build's refresh; the rest waits for the next build.
export const LONG_MAX_MS = Object.freeze({ normal: 90000, decision: 20000 });
export const LONG_MIN_WEEKS = 104;
// Today's rebuilt multiple must sit within this ratio of Yahoo's.
export const LONG_CHECK_RATIO = 1.5;
const SEC_MAX_BYTES = 40e6;
const DAY = 86400000;

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const isDay = (x) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x + "T00:00:00Z"));
const sig = (x) => Number(Number(x).toPrecision(6));
const r1 = (x) => (finite(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (finite(x) ? Math.round(x * 100) / 100 : null);
const dayOf = (d) => {
  const ms = d instanceof Date ? d.getTime() : Date.parse(d);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
};

export function emptyLongHistory() {
  return { version: LONG_HISTORY_VERSION, prices: {}, sec: {} };
}

// A stored copy, cleaned; anything unreadable starts empty.
export function readLongHistory(raw) {
  const out = emptyLongHistory();
  if (!raw || typeof raw !== "object" || raw.version !== LONG_HISTORY_VERSION) return out;
  for (const [sym, p] of Object.entries(raw.prices || {})) {
    if (!p || !Array.isArray(p.t) || !Array.isArray(p.c) || p.t.length !== p.c.length) continue;
    out.prices[sym] = { fetchedAt: p.fetchedAt || null, t: p.t, c: p.c, splits: Array.isArray(p.splits) ? p.splits : [], error: p.error || null };
  }
  for (const [sym, s] of Object.entries(raw.sec || {})) {
    if (!s || typeof s !== "object") continue;
    out.sec[sym] = { fetchedAt: s.fetchedAt || null, cik: s.cik || null, rows: Array.isArray(s.rows) ? s.rows : [], error: s.error || null };
  }
  return out;
}

// Yahoo's weekly chart reply -> { t, c, splits }: one close per week (split
// adjusted, the way Yahoo sends `close`), splits as [date, new shares per old].
export function weeklyFromChart(result) {
  const t = [], c = [];
  const seen = new Set();
  for (const q of Array.isArray(result?.quotes) ? result.quotes : []) {
    const d = q?.date ? dayOf(q.date) : null;
    const v = Number(q?.close);
    if (!d || !(v > 0) || seen.has(d)) continue;
    seen.add(d); t.push(d); c.push(sig(v));
  }
  const order = t.map((d, i) => i).sort((a, b) => (t[a] < t[b] ? -1 : t[a] > t[b] ? 1 : 0));
  const splits = [];
  for (const s of Array.isArray(result?.events?.splits) ? result.events.splits : []) {
    const d = s?.date ? dayOf(s.date) : null;
    const n = Number(s?.numerator), m = Number(s?.denominator);
    if (!d || !(n > 0) || !(m > 0) || n === m) continue;
    splits.push([d, sig(n / m)]);
  }
  splits.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { t: order.map((i) => t[i]), c: order.map((i) => c[i]), splits };
}

// SEC company facts -> quarter rows [end, filed, revenue, netIncome, shares,
// sharesFiled], each value as first filed (no later restatement), USD only.
export function quarterRowsFromFacts(raw, { symbol, nowIso }) {
  const norm = normalizeCompanyFacts(raw, { symbol, firstSeenAt: nowIso, rawHash: "long-history", currency: "USD", historyYears: LONG_SEC_YEARS });
  const quarters = quarterlyFacts(norm.observations, nowIso, { earliest: true });
  const rows = [];
  for (const q of quarters) {
    if (q.currency && q.currency !== "USD") continue;
    const rev = q.metrics.revenue, ni = q.metrics.netIncome, sh = q.metrics.dilutedShares;
    if (!rev || !finite(rev.value) || !(rev.value > 0)) continue;
    rows.push([q.end, String(rev.availableAt).slice(0, 10), rev.value, ni && finite(ni.value) ? ni.value : null,
      sh && finite(sh.value) && sh.value > 0 ? sh.value : null, sh?.availableAt ? String(sh.availableAt).slice(0, 10) : null]);
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { issuerId: norm.issuerId, rows };
}

// Which names to refresh this build: missing first, then the oldest, within
// the budget. `fresh(entry)` says an entry can wait.
export function longDue(store, symbols, nowIso, refreshDays, limit) {
  const now = Date.parse(nowIso);
  const ageOf = (e) => (e?.fetchedAt ? now - Date.parse(e.fetchedAt) : Infinity);
  return symbols
    .filter((s) => !(ageOf(store[s]) < refreshDays * DAY))
    .sort((a, b) => ageOf(store[b]) - ageOf(store[a]) || (a < b ? -1 : 1))
    .slice(0, Math.max(0, limit));
}

// One build's refresh. chart(sym, query) is Yahoo's chart (the bake passes
// chartSkippingSchemaErrors); fetchText(url) returns an SEC body or throws.
// A failed name keeps its stored rows and records the error.
export async function refreshLongHistory({ prev = null, symbols = [], secSymbols = [], cikMap = null, chart = null, fetchText = null, nowIso = new Date().toISOString(), decisionRun = false, log = () => {}, maxMs = null, clock = Date.now } = {}) {
  const state = readLongHistory(prev);
  const started = clock();
  const limitMs = maxMs ?? (decisionRun ? LONG_MAX_MS.decision : LONG_MAX_MS.normal);
  const outOfTime = () => clock() - started > limitMs;
  const budget = decisionRun ? { prices: LONG_BUDGET.decisionPrices, sec: LONG_BUDGET.decisionSec } : { prices: LONG_BUDGET.prices, sec: LONG_BUDGET.sec };
  const counts = { prices: 0, pricesFailed: 0, sec: 0, secFailed: 0, outOfTime: false };
  if (chart) {
    for (const sym of longDue(state.prices, symbols, nowIso, LONG_PRICE_REFRESH_DAYS, budget.prices)) {
      if (outOfTime()) { counts.outOfTime = true; break; }
      try {
        const got = weeklyFromChart(await chart(sym, { period1: new Date(LONG_PRICE_START + "T00:00:00Z"), period2: new Date(nowIso), interval: "1wk", events: "split" }));
        if (got.t.length < 52) throw new Error(`only ${got.t.length} weeks`);
        state.prices[sym] = { fetchedAt: nowIso, ...got, error: null };
        counts.prices++;
      } catch (err) {
        const old = state.prices[sym];
        state.prices[sym] = { ...(old || { t: [], c: [], splits: [] }), fetchedAt: nowIso, error: String(err?.message || err).slice(0, 160) };
        counts.pricesFailed++;
      }
    }
  }
  if (fetchText && cikMap) {
    for (const sym of longDue(state.sec, secSymbols, nowIso, LONG_SEC_REFRESH_DAYS, budget.sec)) {
      if (outOfTime()) { counts.outOfTime = true; break; }
      const cik = cikMap.get ? cikMap.get(sym) : cikMap[sym];
      const old = state.sec[sym];
      if (!cik) { state.sec[sym] = { ...(old || { rows: [] }), cik: null, fetchedAt: nowIso, error: "no SEC filer number" }; continue; }
      try {
        const body = await fetchText(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, "0")}.json`);
        const got = quarterRowsFromFacts(JSON.parse(body), { symbol: sym, nowIso });
        if (got.rows.length < 4) throw new Error(`only ${got.rows.length} USD quarters filed`);
        state.sec[sym] = { fetchedAt: nowIso, cik: got.issuerId, rows: got.rows, error: null };
        counts.sec++;
      } catch (err) {
        state.sec[sym] = { ...(old || { rows: [] }), cik, fetchedAt: nowIso, error: String(err?.message || err).slice(0, 160) };
        counts.secFailed++;
      }
    }
  }
  log(`long history: ${counts.prices} price histories (${counts.pricesFailed} failed), ${counts.sec} SEC filers (${counts.secFailed} failed)${counts.outOfTime ? "; stopped at the time cap, the rest wait" : ""}`);
  return { state, counts };
}

// The bake's SEC reader: one GET with the SEC user agent, a size cap and a
// pause between calls (SEC asks for at most 10 a second).
export function secTextFetcher({ userAgent, fetchImpl = globalThis.fetch, pauseMs = 150 } = {}) {
  let last = 0;
  return async (url) => {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "data.sec.gov") throw new Error("SEC host only");
    const wait = pauseMs - (Date.now() - last);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    const res = await fetchImpl(url, { headers: { "user-agent": userAgent, accept: "application/json" }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`SEC HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > SEC_MAX_BYTES) throw new Error("SEC file over the size cap");
    return text;
  };
}

// Weekly trailing P/E and price / sales from one name's prices and filed
// quarters: [[date, pe, ps]], a multiple null where it cannot be formed.
export function longValuationSeries(prices, secRows) {
  if (!prices || !Array.isArray(prices.t) || !Array.isArray(secRows) || secRows.length < 4) return [];
  const splits = (prices.splits || []).filter((s) => Array.isArray(s) && isDay(s[0]) && s[1] > 0);
  const factorAfter = (day) => splits.reduce((f, [d, r]) => (d > day ? f * r : f), 1);
  const rows = secRows.filter((r) => Array.isArray(r) && isDay(r[0]) && isDay(r[1]) && r[2] > 0)
    .map(([end, filed, rev, ni, sh, shFiled]) => ({ end, filed, rev, ni, sh, shFiled: isDay(shFiled) ? shFiled : filed }))
    .sort((a, b) => (a.end < b.end ? -1 : 1));
  const out = [];
  for (let i = 0; i < prices.t.length; i++) {
    const day = prices.t[i], close = prices.c[i];
    if (!isDay(day) || !(close > 0)) continue;
    const known = rows.filter((r) => r.filed <= day);
    if (known.length < 4) continue;
    const last4 = known.slice(-4);
    const ends = last4.map((r) => Date.parse(r.end + "T00:00:00Z"));
    let ok = (Date.parse(day + "T00:00:00Z") - ends[3]) / DAY <= 200;
    for (let k = 1; k < 4 && ok; k++) { const gap = (ends[k] - ends[k - 1]) / DAY; if (gap < 60 || gap > 125) ok = false; }
    if (!ok) continue;
    const shareRow = [...last4].reverse().find((r) => r.sh > 0);
    if (!shareRow) continue;
    const mcap = close * shareRow.sh * factorAfter(shareRow.shFiled);
    const rev = last4.reduce((a, r) => a + r.rev, 0);
    const niOk = last4.every((r) => finite(r.ni));
    const ni = niOk ? last4.reduce((a, r) => a + r.ni, 0) : null;
    const ps = rev > 0 ? mcap / rev : null;
    const pe = ni > 0 ? mcap / ni : null;
    out.push([day, pe > 0 && pe <= 400 ? r2(pe) : null, ps > 0 && ps <= 200 ? r2(ps) : null]);
  }
  return out;
}

function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// The long range of one multiple: weekly values, today's place among them and
// quarter-end points (plus the newest week's month) for charts; the bands
// file is public, so the chart points stay small. Null under LONG_MIN_WEEKS
// weeks.
export function longBand(series, idx, current) {
  const pts = series.filter((p) => finite(p[idx]));
  if (pts.length < LONG_MIN_WEEKS) return null;
  const vals = pts.map((p) => p[idx]);
  const sorted = vals.slice().sort((a, b) => a - b);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  let pct = null;
  if (finite(current)) {
    let below = 0, equal = 0;
    for (const v of vals) { if (v < current) below++; else if (v === current) equal++; }
    pct = r1(((below + equal / 2) / vals.length) * 100);
  }
  const monthly = new Map();
  const lastMonth = pts[pts.length - 1][0].slice(0, 7);
  for (const p of pts) {
    const m = p[0].slice(0, 7);
    if (m === lastMonth || ["03", "06", "09", "12"].includes(m.slice(5))) monthly.set(m, r1(p[idx]));
  }
  const from = pts[0][0], to = pts[pts.length - 1][0];
  return {
    weeks: pts.length, from, to,
    years: r1((Date.parse(to) - Date.parse(from)) / (365.25 * DAY)),
    lo: r2(sorted[0]), p25: r2(quantile(sorted, 0.25)), median: r2(quantile(sorted, 0.5)), p75: r2(quantile(sorted, 0.75)), hi: r2(sorted[sorted.length - 1]),
    mean: r2(mean), pct,
    points: [...monthly.entries()],
  };
}

// Every name's long P/E and price / sales bands. current(sym) gives Yahoo's
// { pe, ps } today; a name whose newest rebuilt multiple (within 21 days) is
// more than LONG_CHECK_RATIO away from Yahoo's on either is left out.
export function longValuation(state, symbols, current = () => ({}), nowIso = new Date().toISOString()) {
  const out = {}, skipped = {};
  for (const sym of symbols) {
    const series = longValuationSeries(state?.prices?.[sym], state?.sec?.[sym]?.rows);
    if (!series.length) continue;
    const cur = current(sym) || {};
    const last = series[series.length - 1];
    const fresh = (Date.parse(nowIso) - Date.parse(last[0] + "T00:00:00Z")) / DAY <= 21;
    const off = (a, b) => finite(a) && finite(b) && a > 0 && b > 0 && Math.max(a / b, b / a) > LONG_CHECK_RATIO;
    if (!fresh || off(last[2], cur.ps) || off(last[1], cur.pe)) {
      skipped[sym] = !fresh ? "rebuilt series is not current" : "rebuilt multiple today is far from Yahoo's (share class or unit)";
      continue;
    }
    const pe = longBand(series, 1, cur.pe), ps = longBand(series, 2, cur.ps);
    if (pe || ps) out[sym] = { pe, ps };
  }
  return { bands: out, skipped };
}
