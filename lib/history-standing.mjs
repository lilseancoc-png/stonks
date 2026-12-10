// Where today's market readings sit in their own long history (2026-12-10,
// the Owner's "more reference points for all our features" ask; docs/engines.md
// "History standing").
//
// For each series (rates, spreads, financial conditions, the dollar, CPI
// inflation, VIX, CNN Fear & Greed) the latest value is placed in three
// slices of its own past: the last year, the last ten years and everything
// we hold (the shared long-history cache reaches back to 1954 for fed funds,
// 1962 for the 10-year, 1986 for the Baa spread, 1990 for VIX). The math is
// lib/range-stats.mjs (rangeStanding: mid-rank percentile, z-score, median),
// the same rule the history charts use, so a chart and a tag never disagree.
//
// Readers, all context only:
//   - the strategy engines stamp a compact `hist` on each new trade
//     (historyStamp, Owner Settings ENGINES_HISTORY_TAGS) so a later study can
//     ask whether trades opened with rates or spreads at a historical extreme
//     did better or worse; the engines page shows today's table;
//   - the Top Picks AI grader reads one HISTORY line (historyGraderLines,
//     Owner Settings PICKS_GRADER_HISTORY).
// Nothing here adds points, opens a gate, vetoes or sizes a trade.
// Pure: no network, no AI, no clock unless given.

import { rangeStanding } from "./range-stats.mjs";

export const HISTORY_STANDING_VERSION = 1;

// key: short stamp key; id: the source series; maxAgeDays: older than this
// and the series is left out (stale); yoy: the series is a price level and
// the reading is its change over 12 months.
export const HISTORY_SERIES = Object.freeze([
  Object.freeze({ key: "y10", id: "DGS10", label: "10-year Treasury yield", unit: "%", maxAgeDays: 10, grader: true }),
  Object.freeze({ key: "y2", id: "DGS2", label: "2-year Treasury yield", unit: "%", maxAgeDays: 10 }),
  Object.freeze({ key: "ff", id: "DFF", label: "Fed funds rate", unit: "%", maxAgeDays: 10, grader: true }),
  Object.freeze({ key: "crv", id: "T10Y2Y", label: "10-year minus 2-year", unit: " pts", maxAgeDays: 10, grader: true }),
  Object.freeze({ key: "baa", id: "BAA10Y", label: "Baa corporate spread", unit: " pts", maxAgeDays: 14, grader: true }),
  Object.freeze({ key: "hy", id: "BAMLH0A0HYM2", label: "High-yield spread", unit: " pts", maxAgeDays: 10 }),
  Object.freeze({ key: "nfci", id: "NFCI", label: "Financial conditions (NFCI)", unit: "", maxAgeDays: 21 }),
  Object.freeze({ key: "usd", id: "DTWEXBGS", label: "Broad dollar index", unit: "", maxAgeDays: 14 }),
  Object.freeze({ key: "cpi", id: "CPIAUCSL", label: "CPI inflation, year over year", unit: "%", maxAgeDays: 75, yoy: true, grader: true }),
  Object.freeze({ key: "vix", id: "VIX", label: "VIX", unit: "", maxAgeDays: 7, grader: true }),
  Object.freeze({ key: "fg", id: "FNG", label: "CNN Fear & Greed", unit: "", maxAgeDays: 7, grader: true }),
]);

// A slice counts only when the series covers at least COVER of it, so a
// series with three years of data never reports a "10-year" percentile.
export const HISTORY_WINDOWS = Object.freeze([
  Object.freeze({ key: "y1", years: 1, label: "1 year" }),
  Object.freeze({ key: "y10", years: 10, label: "10 years" }),
  Object.freeze({ key: "all", years: null, label: "all we hold" }),
]);
export const HISTORY_COVER = 0.9;
// The "all we hold" slice must reach further back than the 10-year one to be
// worth a separate number.
export const HISTORY_ALL_MIN_YEARS = 12;

const DAY = 86400000;
const fin = (v) => typeof v === "number" && Number.isFinite(v);
const dayMs = (t) => Date.parse(String(t).slice(0, 10) + "T12:00:00Z");
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const r2 = (v) => Math.round(v * 100) / 100;

// Rows from any of the shapes the build holds: {t,v} / {date,value} / {date,score} / bars {t,c}.
export function historyRows(rows) {
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const t = r?.t ?? r?.date;
    const v = Number(r?.v ?? r?.value ?? r?.score ?? r?.c);
    if (t == null || !Number.isFinite(v)) continue;
    const d = typeof t === "number" ? isoDay(t > 1e12 ? t : t * 1000) : String(t).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    out.set(d, v);
  }
  return [...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([t, v]) => ({ t, v }));
}

// Year-over-year change (in %) of a monthly price level, dated at the later month.
export function yoyRows(rows) {
  const list = historyRows(rows), byMonth = new Map(list.map((r) => [r.t.slice(0, 7), r]));
  const out = [];
  for (const r of list) {
    const [y, m] = r.t.slice(0, 7).split("-").map(Number);
    const prev = byMonth.get(`${y - 1}-${String(m).padStart(2, "0")}`);
    if (prev && prev.v > 0) out.push({ t: r.t, v: (r.v / prev.v - 1) * 100 });
  }
  return out;
}

// series: { [id]: rows } for every id in HISTORY_SERIES (missing ids are
// skipped). today: ET date "YYYY-MM-DD" (rows after it are ignored).
export function buildHistoryStanding({ series = {}, today = null } = {}) {
  const asOf = today ? String(today).slice(0, 10) : isoDay(Date.now());
  const nowMs = dayMs(asOf);
  const rows = [], skipped = [];
  for (const def of HISTORY_SERIES) {
    let list = def.yoy ? yoyRows(series[def.id]) : historyRows(series[def.id]);
    list = list.filter((r) => r.t <= asOf);
    if (list.length < 30) { if (series[def.id]) skipped.push({ key: def.key, why: "too short" }); continue; }
    const last = list[list.length - 1];
    const age = Math.round((nowMs - dayMs(last.t)) / DAY);
    if (age > def.maxAgeDays) { skipped.push({ key: def.key, why: `stale (${last.t})` }); continue; }
    const firstMs = dayMs(list[0].t);
    const spanYears = (dayMs(last.t) - firstMs) / (365.2425 * DAY);
    const windows = {};
    for (const w of HISTORY_WINDOWS) {
      if (w.years != null) {
        const fromMs = dayMs(last.t) - w.years * 365.2425 * DAY;
        if (firstMs > fromMs + (1 - HISTORY_COVER) * w.years * 365.2425 * DAY) { windows[w.key] = null; continue; }
        const s = rangeStanding(list, last.v, { from: isoDay(fromMs), to: last.t });
        windows[w.key] = s ? { p: Math.round(s.percentile), z: fin(s.z) ? r2(s.z) : null, median: r2(s.median), n: s.n } : null;
      } else {
        if (spanYears < HISTORY_ALL_MIN_YEARS) { windows.all = null; continue; }
        const s = rangeStanding(list, last.v, { to: last.t });
        windows.all = s ? { p: Math.round(s.percentile), z: fin(s.z) ? r2(s.z) : null, median: r2(s.median), n: s.n } : null;
      }
    }
    if (!windows.y1 && !windows.y10 && !windows.all) { skipped.push({ key: def.key, why: "no window covered" }); continue; }
    rows.push({ key: def.key, id: def.id, label: def.label, unit: def.unit, value: r2(last.v), date: last.t, since: list[0].t, years: Math.round(spanYears), windows });
  }
  return { v: HISTORY_STANDING_VERSION, asOf, rows, skipped };
}

// The compact per-trade tag: { v, y10: [p1y, p10y, pAll], ... } (percentiles
// 0-100, null where a slice is not covered). Under ~250 bytes.
export function historyStamp(standing) {
  if (!standing?.rows?.length) return null;
  const out = { v: HISTORY_STANDING_VERSION };
  for (const r of standing.rows) out[r.key] = HISTORY_WINDOWS.map((w) => (r.windows?.[w.key] ? r.windows[w.key].p : null));
  return out;
}

const ordinal = (n) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

// One line for the Top Picks AI grader. Only the series marked grader: true.
export function historyGraderLines(standing, side) {
  const parts = [];
  for (const r of standing?.rows || []) {
    const def = HISTORY_SERIES.find((d) => d.key === r.key);
    if (!def?.grader) continue;
    const w = r.windows || {};
    const bits = [];
    if (w.y1) bits.push(`1y ${ordinal(w.y1.p)}`);
    if (w.y10) bits.push(`10y ${ordinal(w.y10.p)}`);
    if (w.all) bits.push(`since ${r.since.slice(0, 4)} ${ordinal(w.all.p)}`);
    if (!bits.length) continue;
    parts.push(`${r.label} ${r.value}${r.unit.trim() === "%" ? "%" : r.unit} (${bits.join(", ")})`);
  }
  if (!parts.length) return [];
  return [`HISTORY (where today's market readings sit in their own past, percentile 0-100, 50 = the middle; whole market, not this name): ${parts.join("; ")}. A reading at an extreme is context for how unusual the backdrop is, not a signal with a tested edge; weigh it against a ${side === "put" ? "put" : "call"}'s 1-2 week hold.`];
}

// Counts for the engines page (log only, like the market-risk tags).
export function historyTagCounts(record, readAt = 30) {
  const all = [...(record?.open || []), ...(record?.closed || [])].filter((t) => t?.hist);
  const closed = all.filter((t) => t.exitDate && t.outcome !== "void");
  return { tagged: all.length, closed: closed.length, readAt, ready: closed.length >= readAt };
}

export function historyTagsEnabled(env = process.env) {
  return !/^(0|off|false|no)$/.test(String(env?.ENGINES_HISTORY_TAGS ?? "").trim().toLowerCase());
}
