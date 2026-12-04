#!/usr/bin/env node
// Builds research/pattern-lab/trend-age.json, the trend-age odds table the
// Pattern lab reads every build (lib/pattern-trend-age.mjs). Run by hand on
// the bench's S&P 500 panel (611 names with bars of the 891 past and present
// members, 2006 onward; /mnt/project-files/bench/data/sp500/bars-sp500.json.gz):
//
//   node scripts/pattern-trend-age-research.mjs --bars PATH [--out PATH]
//
// Same counting as the roadmap probe p9 (2026-12-04): every name with 300+
// closes, finished trends only, split by the year the trend started
// (2006-2016 and 2017 onward). Trends already running when a name's history
// starts are left out here (the probe kept them; dropping them moves no
// number by more than about a point). Aggregates only: no name or date of a
// single trend is written. No AI, no network.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { trendRuns, trendAgeCounts, TREND_AGES, TREND_AHEAD, TREND_MA, TREND_CONFIRM } from "../lib/pattern-trend-age.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const barsPath = arg("--bars", "/mnt/project-files/bench/data/sp500/bars-sp500.json.gz");
const outPath = resolve(ROOT, arg("--out", "research/pattern-lab/trend-age.json"));
const keepLeft = process.argv.includes("--keep-left-censored");

const raw = JSON.parse(gunzipSync(readFileSync(barsPath)).toString("utf8"));
const all = [];
let names = 0;
for (const v of Object.values(raw)) {
  const bars = (v.t || []).map((t, i) => ({ t, c: v.c?.[i] })).filter((b) => Number.isFinite(b.c) && b.c > 0);
  if (bars.length < 300) continue;
  names++;
  for (const r of trendRuns(bars).runs) if (keepLeft || !r.leftCensored) all.push(r);
}
const SPLIT = 2017;
const parts = [
  { label: "2006-2016", runs: all.filter((r) => Number(r.start.slice(0, 4)) < SPLIT) },
  { label: "2017-2026", runs: all.filter((r) => Number(r.start.slice(0, 4)) >= SPLIT) },
];
const span = (rs) => rs.reduce((a, r) => ({ from: !a.from || r.start < a.from ? r.start : a.from, to: !a.to || r.end > a.to ? r.end : a.to }), {});
const out = {
  version: 1,
  builtAt: new Date().toISOString().slice(0, 10),
  source: `S&P 500 bench panel: ${names} names with 300+ daily closes (of 891 past and present members), ${all.length} finished trends`,
  rule: { ma: TREND_MA, confirm: TREND_CONFIRM, ahead: TREND_AHEAD, ages: TREND_AGES, leftCensored: keepLeft ? "kept" : "dropped" },
  caveat: "Names that left the index without bars in the panel are missing (survivor-heavy), and the table counts finished trends only. Counts are of trends, not independent trades: many stocks trend together in one market.",
  halves: parts.map((p) => ({ label: p.label, ...span(p.runs), table: trendAgeCounts(p.runs) })),
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
for (const h of out.halves) {
  for (const d of ["up", "down"]) {
    const t = h.table[d];
    console.log(`${d.padEnd(4)} ${h.label} runs ${t.runs} median ${t.medianLen} | ${t.ages.map((a) => `${a.age}:${a.pct}% (n ${a.n})`).join(" ")}`);
  }
}
console.log(`wrote ${outPath}`);
