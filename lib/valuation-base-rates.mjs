// The outside view on growth (2026-12-22, owner: "implement 1-4"). The
// Valuation lab can say what growth today's price needs. This adds how often
// companies that started from the same growth went on to deliver it, from
// research/valuation/growth-base-rates.json (S&P 500 companies' fiscal years
// since 2009, first-filed revenue, aggregates only; rebuilt by hand with
// scripts/growth-base-rates.mjs).
//
// The math the page runs lives in the lab factory (outside() in
// lib/valuation-lab.mjs), so moving a slider updates it. This file picks the
// history that fits a stock. Context only: it changes no value by itself;
// the "Outside view" environment sets the inputs when the Owner clicks it.
// Kill switch VALUATION_OUTSIDE_VIEW=0 (Owner Settings, Research).

export const GROWTH_BASE_RATES_PATH = "research/valuation/growth-base-rates.json";

export function outsideViewEnabled(env = globalThis.process?.env || {}) {
  return String(env?.VALUATION_OUTSIDE_VIEW ?? "").trim() !== "0";
}

const fin = (x) => typeof x === "number" && Number.isFinite(x);

// The history block for one stock: the bucket its last year's sales growth
// falls in, or the "already large" set for a fast grower with $25B+ of sales.
export function outsideBlock(table, { growthPct, revenue, growthBasis = null } = {}) {
  if (!table || !Array.isArray(table.buckets) || !fin(growthPct)) return null;
  const min = table.minN || 30;
  const ok = (b) => ["y1", "y3", "y5"].every((k) => b?.[k]?.q && b[k].n >= min);
  let b = table.buckets.find((x) => (x.lo == null || growthPct >= x.lo) && (x.hi == null || growthPct < x.hi)) || null;
  let big = false;
  if (growthPct >= 25 && fin(revenue) && revenue >= (table.bigRevenueUsd || Infinity) && ok(table.bigFast)) { b = table.bigFast; big = true; }
  if (!ok(b)) return null;
  return {
    start: Math.round(growthPct * 10) / 10, basis: growthBasis, label: big ? "25% or more, with $25B+ of sales" : b.label, big,
    who: big ? "were growing 25% or more on $25B+ of sales" : b.lo == null ? "had shrinking sales" : `were growing ${b.label}`,
    n1: b.y1.n, n3: b.y3.n, n5: b.y5.n, q1: b.y1.q, q3: b.y3.q, q5: b.y5.q, keep25: b.y5.keep25 ?? null,
    from: String(table.from || "").slice(0, 4), caveat: [table.caveat, "One company can count in several years, so the cases are not all independent."].filter(Boolean).join(" "),
  };
}
