#!/usr/bin/env node
// Growth base rates (2026-12-22, owner: "implement 1-4", the outside view).
// How fast did companies that were growing this fast keep growing? One row a
// company and fiscal year, from first-filed annual revenue (SEC company facts
// kept outside the repo), only while the company was in the S&P 500 when it
// filed that year's report. Writes aggregates only: no company is named.
//
//   node scripts/growth-base-rates.mjs --facts facts.json.gz --members hist.csv [--out FILE]
//
// Known tilt: the filings file holds companies that are still listed today,
// so firms that failed or were bought are missing and the record is a little
// too kind.
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((x) => { const [k, ...v] = x.trim().split(/\s+/); return [k, v.join(" ") || true]; }));
if (!args.facts || !args.members) { console.error("usage: growth-base-rates.mjs --facts facts.json.gz --members hist.csv [--out FILE]"); process.exit(2); }

export const BUCKETS = [["under0", "shrinking", -Infinity, 0], ["g0", "0 to 10%", 0, 10], ["g10", "10 to 25%", 10, 25], ["g25", "25 to 50%", 25, 50], ["g50", "50% or more", 50, Infinity]];
const HORIZONS = [1, 3, 5];
const QS = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95];
const MIN_N = 30;
const BIG_REVENUE = 25e9;

const facts = JSON.parse(gunzipSync(readFileSync(args.facts)));
const EPOCH = Date.UTC(2000, 0, 1) / 86400000;
const iso = (d) => new Date((d + EPOCH) * 86400000).toISOString().slice(0, 10);

const lines = readFileSync(args.members, "utf8").trim().split("\n").slice(1).map((l) => { const i = l.indexOf(","); return [l.slice(0, i), new Set(l.slice(i + 1).replace(/"/g, "").split(",").map((s) => s.trim().replace("-", ".")))]; });
function memberOn(sym, date) {
  let lo = 0, hi = lines.length - 1, at = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m][0] <= date) { at = m; lo = m + 1; } else hi = m - 1; }
  return at >= 0 && lines[at][1].has(sym.replace("-", "."));
}

// Fiscal years as first filed: one value a year end.
function fiscalYears(rows) {
  const by = new Map();
  for (const [s, e, f, v] of rows || []) {
    const d = e - s;
    if (d < 350 || d > 380 || !(v > 0)) continue;
    const had = by.get(e);
    if (!had || f < had.f) by.set(e, { e, f, v });
  }
  return [...by.values()].sort((a, b) => a.e - b.e);
}
const near = (years, e, n) => years.find((y) => Math.abs(y.e - (e + 365.25 * n)) <= 20) || null;

const obs = [];
const names = new Set();
for (const [sym, f] of Object.entries(facts)) {
  const years = fiscalYears(f.rev);
  for (const y of years) {
    const prev = near(years, y.e, -1);
    if (!prev || y.f - y.e > 200) continue; // filed inside the year, not years later as a comparative
    if (!memberOn(sym, iso(y.f))) continue;
    const g0 = (y.v / prev.v - 1) * 100;
    if (g0 > 400 || g0 < -80) continue;
    const row = { g0, rev: y.v, at: iso(y.e) };
    for (const h of HORIZONS) { const n = near(years, y.e, h); if (n) row["h" + h] = (Math.pow(n.v / y.v, 1 / h) - 1) * 100; }
    obs.push(row); names.add(sym);
  }
}
const quant = (a, p) => { const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * p / 100; const k = Math.floor(i); return s[k] + (s[Math.min(k + 1, s.length - 1)] - s[k]) * (i - k); };
const r1 = (x) => Math.round(x * 10) / 10;
function table(rows) {
  const out = {};
  for (const h of HORIZONS) {
    const v = rows.map((r) => r["h" + h]).filter(Number.isFinite);
    if (v.length < MIN_N) { out["y" + h] = { n: v.length }; continue; }
    out["y" + h] = { n: v.length, q: Object.fromEntries(QS.map((p) => [p, r1(quant(v, p))])), keep25: r1(v.filter((x) => x >= 25).length / v.length * 100) };
  }
  return out;
}
const inB = (b) => (r) => r.g0 >= b[2] && r.g0 < b[3];
const result = {
  version: 1, builtAtIso: new Date().toISOString(),
  source: "First-filed annual revenue from SEC filings, companies in the S&P 500 when they filed",
  from: obs.map((r) => r.at).sort()[0], to: obs.map((r) => r.at).sort().pop(),
  companyYears: obs.length, companies: names.size, minN: MIN_N, bigRevenueUsd: BIG_REVENUE,
  caveat: "Companies that failed or were bought before this year are missing, so the record is a little too kind.",
  buckets: BUCKETS.map((b) => ({ id: b[0], label: b[1], lo: Number.isFinite(b[2]) ? b[2] : null, hi: Number.isFinite(b[3]) ? b[3] : null, ...table(obs.filter(inB(b))) })),
  // Fast growers that were already large.
  bigFast: { label: "25% or more with $25B+ of sales", ...table(obs.filter((r) => r.g0 >= 25 && r.rev >= BIG_REVENUE)) },
};
const text = JSON.stringify(result, null, 1);
if (args.out) writeFileSync(args.out, text + "\n"); 
console.log(result.from, result.to, result.companyYears, result.companies);
for (const b of [...result.buckets, result.bigFast]) console.log(b.label, HORIZONS.map((h) => `${h}y n${b["y" + h].n} med ${b["y" + h].q?.[50]} p10 ${b["y" + h].q?.[10]} p90 ${b["y" + h].q?.[90]} keep25 ${b["y" + h].keep25}`).join(" | "));
