// Analysts' full-year estimates, today and over time (2026-12-22, look-ahead
// fix 2). Pure: no file, no network, no AI.
//
// The site read this year's EPS estimate and its 30 and 90 day change. What a
// stock is worth hangs on the year after, and Yahoo sends that too: next
// year's EPS now and 7, 30, 60 and 90 days ago, how many analysts raised or
// cut it, and next year's sales. Yahoo keeps no history of the sales estimate,
// so both years' sales and EPS are saved here for every covered stock whenever
// they change (`estimates` in earnings-forecast-state.json, Owner-only).
import { finite, round } from "./labs/stats.mjs";

const DAY = 86400000;
export const ESTIMATE_DAILY_DAYS = 120;   // every change kept this long, then one row a week
export const ESTIMATE_KEEP = 260;         // rows kept per stock

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const pct = (now, ago) => (finite(now) && finite(ago) && Math.abs(ago) >= 0.05 ? Math.round(((now - ago) / Math.abs(ago)) * 10000) / 100 : null);
const iso = (v) => { const s = v instanceof Date ? (Number.isNaN(v.getTime()) ? "" : v.toISOString()) : String(v || ""); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null; };

// One year from Yahoo's earningsTrend row ("0y" or "+1y").
export function annualEstimate(node) {
  if (!node) return null;
  const e = node.earningsEstimate || {}, r = node.revenueEstimate || {};
  const out = {
    end: iso(node.endDate), eps: num(e.avg), epsLow: num(e.low), epsHigh: num(e.high), epsN: num(e.numberOfAnalysts), epsYearAgo: num(e.yearAgoEps),
    rev: num(r.avg), revLow: num(r.low), revHigh: num(r.high), revN: num(r.numberOfAnalysts), revYearAgo: num(r.yearAgoRevenue),
  };
  return out.eps == null && out.rev == null ? null : out;
}
// The estimate now against 7, 30, 60 and 90 days ago, in % (null when a side
// is missing or within 5 cents of zero, where a % means nothing).
export function epsRevision(node, period = null) {
  const t = node?.epsTrend || {};
  const cur = num(t.current);
  if (cur == null) return null;
  const out = { ...(period ? { period } : {}), end: iso(node.endDate), current: cur, pct7: pct(cur, num(t["7daysAgo"])), pct30: pct(cur, num(t["30daysAgo"])), pct60: pct(cur, num(t["60daysAgo"])), pct90: pct(cur, num(t["90daysAgo"])) };
  return out.pct7 == null && out.pct30 == null && out.pct60 == null && out.pct90 == null ? null : out;
}

// Save both years for one stock: a row only when a number changed.
// Row: { d, y: [end, eps, revenue], n: [end, eps, revenue] }.
export function archiveEstimates(archive, symbol, fundamentals, day) {
  const a = fundamentals?.annualEstimates;
  const pack = (x) => (x && x.end && (finite(x.eps) || finite(x.rev)) ? [x.end, finite(x.eps) ? round(x.eps, 4) : null, finite(x.rev) && x.rev > 0 ? Math.round(x.rev) : null] : null);
  const y = pack(a?.y), n = pack(a?.n);
  if (!y && !n) return archive[symbol] || null;
  const list = Array.isArray(archive[symbol]) ? archive[symbol] : [];
  const row = { d: day, y, n };
  const last = list[list.length - 1];
  if (last && last.d > day) return list; // a rerun of an older day never rewrites the past
  if (last && JSON.stringify([last.y, last.n]) === JSON.stringify([y, n])) { archive[symbol] = list; return list; }
  if (last?.d === day) list[list.length - 1] = row; else list.push(row);
  archive[symbol] = thinEstimates(list, day);
  return archive[symbol];
}
// Every change for 120 days, then the last row of each week.
export function thinEstimates(list, day, { dailyDays = ESTIMATE_DAILY_DAYS, keep = ESTIMATE_KEEP } = {}) {
  const cut = new Date(Date.parse(day) - dailyDays * DAY).toISOString().slice(0, 10);
  const week = (d) => Math.floor((Date.parse(d) / DAY + 3) / 7); // Monday-based weeks
  const out = [];
  for (const r of list) {
    const prev = out[out.length - 1];
    if (prev && r.d < cut && prev.d < cut && week(prev.d) === week(r.d)) out[out.length - 1] = r; else out.push(r);
  }
  return out.slice(-keep);
}

// How next year's sales estimate has moved over the last `days` days, from the
// archive: the row in force `days` ago, for the same fiscal year. Null until
// the archive reaches back that far (or the fiscal year rolled in between).
export function estimateChange(rows, { days = 30, asOf, which = "n", field = "rev" } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const now = list[list.length - 1]?.[which];
  const at = Date.parse(iso(asOf) || "");
  if (!now || !Number.isFinite(at)) return null;
  const cut = new Date(at - days * DAY).toISOString().slice(0, 10);
  const k = field === "eps" ? 1 : 2;
  const old = [...list].reverse().find((r) => r.d <= cut);
  // The year in force then can be this year's "next" or, across a fiscal
  // year end, the same year under the other label.
  const then = old ? [old.n, old.y].find((x) => x && x[0] === now[0]) : null;
  if (!then || !finite(now[k]) || !finite(then[k])) return null;
  return field === "eps" ? pct(now[k], then[k]) : then[k] > 0 ? Math.round((now[k] / then[k] - 1) * 10000) / 100 : null;
}
