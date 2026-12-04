// ML ranker (ML roadmap R2, 2026-12-04; owner: "R2 as shadow").
//
// A gradient-boosted tree model trained on the backtest bench (S&P 500
// members, point in time, 2007-2026, weekly samples) that ranks stocks by
// their expected 5-session return from the next open. Walk-forward by year it
// held a rank IC of about 0.02 (weak, positive in most years, weaker in 2025
// and 2026); the numbers ride in the model file under walkForward. This file holds the three parts the bake needs:
//
//   mlFeatures(bars, spyBars)   39 numbers from the stock's own daily bars
//                               and SPY's, as of the last completed session
//   rankCrossSection(rows)      the trainer's input rule: each stock feature
//                               ranked within the day among the names scored
//   mlScore(model, features)    the trees' sum (LightGBM rules for missing values)
//   mlRankRows(chains, opts)    all of the above for the covered stocks
//   addMlRankToShadow(shadow, rows)
//                               appends the key `mlr` (the model's score: the
//                               expected rank of the 5-session return from
//                               the next open, x 100) to the day's shadow block
//
// It is logged, never scored: nothing here changes a grade, a pick, a
// contract, an engine trade or the track record. lib/shadow-research.mjs
// measures `mlr` like every other shadow key and the Evidence tab shows it.
// No AI call and no network call. Kill switch: ML_RANKER=0 (also an Owner
// Settings site switch through process.env).
//
// The bench trains on these exact feature functions (a copy lives at
// bench/search/ml-ranker.mjs), and the model file carries golden rows
// (features and the trainer's own prediction) that
// scripts/ml-ranker-smoke.mjs re-scores here, so the two cannot drift apart
// silently.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ML_RANKER_VERSION = 1;
export const ML_RANKER_KEYS = Object.freeze(["mlr"]);
export const ML_RANKER_LABELS = Object.freeze({ mlr: "ML ranker: expected 5-session return rank (x100, 0 = middle)" });
export const ML_FEATURES = Object.freeze([
  "ret1", "ret2", "ret3", "ret5", "ret10", "ret21", "ret63", "ret126", "ret252", "mom12_1",
  "vol10", "vol20", "vol60", "volratio", "ma10", "ma20", "ma50", "ma200", "rsi2", "rsi14",
  "vr5_20", "vr20_120", "pos20", "pos60", "pos252", "dd252", "er20", "er60", "gap", "updays10",
  "maxret21", "skew60", "idio_ret5", "dollarvol", "hl_range",
  "mkt_ret5", "mkt_ret21", "mkt_vol20", "mkt_ma200",
]);
// Fewest bars a stock needs (ret252 and mom12_1 read 253 closes).
export const ML_MIN_BARS = 253;
// RSI is path dependent, so it always starts this many bars back: the same
// number live (two years of bars) and on the bench (twenty years).
const RSI_WINDOW = 250;

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const pos = (x) => fin(x) && x > 0;

export function mlRankerEnabled(env = process.env) {
  return String(env?.ML_RANKER ?? "").trim() !== "0";
}

// Columns from a bar list ({t,o,h,l,c,v}), oldest first.
export function barColumns(bars) {
  const list = Array.isArray(bars) ? bars.filter((b) => b && pos(Number(b.c))) : [];
  const col = (k) => list.map((b) => (b[k] == null || b[k] === "" ? NaN : Number(b[k])));
  return { t: list.map((b) => (b.t == null ? null : String(b.t).slice(0, 10))), o: col("o"), h: col("h"), l: col("l"), c: col("c"), v: col("v") };
}

function wilderRsiAt(c, e, n) {
  const a = 1 / n;
  let au = NaN, ad = NaN;
  for (let i = Math.max(1, e - RSI_WINDOW + 1); i <= e; i += 1) {
    if (!(pos(c[i]) && pos(c[i - 1]))) { au = ad = NaN; continue; }
    const d = c[i] - c[i - 1], up = d > 0 ? d : 0, dn = d < 0 ? -d : 0;
    au = Number.isNaN(au) ? up : (1 - a) * au + a * up;
    ad = Number.isNaN(ad) ? dn : (1 - a) * ad + a * dn;
  }
  return Number.isNaN(au) ? NaN : 100 - 100 / (1 + au / Math.max(ad, 1e-12));
}

function sampleStd(xs) {
  const n = xs.length;
  if (n < 2 || xs.some((x) => !fin(x))) return NaN;
  const m = xs.reduce((s, x) => s + x, 0) / n;
  return Math.sqrt(Math.max(0, xs.reduce((s, x) => s + (x - m) * (x - m), 0) / (n - 1)));
}

function skewAdj(xs) {
  const w = xs.length;
  if (w < 3 || xs.some((x) => !fin(x))) return NaN;
  const m = xs.reduce((s, x) => s + x, 0) / w;
  let m2 = 0, m3 = 0;
  for (const x of xs) { const d = x - m; m2 += d * d; m3 += d * d * d; }
  m2 /= w; m3 /= w;
  return m2 > 0 ? (Math.sqrt(w * (w - 1)) / (w - 2)) * (m3 / Math.pow(m2, 1.5)) : NaN;
}

const slice = (a, e, n) => (e - n + 1 < 0 ? null : a.slice(e - n + 1, e + 1));
const mean = (xs) => (xs && xs.length && xs.every(fin) ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);

// SPY gauges as of a date (the last SPY bar on or before it).
function spyIndex(spy) {
  const idx = new Map();
  spy.t.forEach((t, i) => { if (t) idx.set(t, i); });
  return idx;
}

function spyAt(spy, idx, date) {
  if (!date) return -1;
  if (idx.has(date)) return idx.get(date);
  let lo = 0, hi = spy.t.length - 1, best = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (spy.t[mid] <= date) { best = mid; lo = mid + 1; } else hi = mid - 1; }
  return best;
}

// Features for the stock's bar `e` (default: its last bar). cols and spyCols
// come from barColumns. spyIdx may be passed to skip rebuilding the date map.
// Every number is NaN when its inputs are missing; the trees route NaN.
export function mlFeaturesAt(cols, spyCols, e = cols.c.length - 1, spyIdx = null) {
  const { o, h, l, c, v, t } = cols;
  const f = {};
  const ret = (n) => (e - n >= 0 && pos(c[e]) && pos(c[e - n]) ? c[e] / c[e - n] - 1 : NaN);
  for (const n of [1, 2, 3, 5, 10, 21, 63, 126, 252]) f[`ret${n}`] = ret(n);
  f.mom12_1 = e - 252 >= 0 && pos(c[e - 21]) && pos(c[e - 252]) ? c[e - 21] / c[e - 252] - 1 : NaN;
  const lr = (i) => (i >= 1 && pos(c[i]) && pos(c[i - 1]) ? Math.log(c[i] / c[i - 1]) : NaN);
  const sr = (i) => (i >= 1 && pos(c[i]) && pos(c[i - 1]) ? c[i] / c[i - 1] - 1 : NaN);
  const series = (fn, n) => (e - n + 1 < 1 ? null : Array.from({ length: n }, (_, k) => fn(e - n + 1 + k)));
  const vol = (n) => { const xs = series(lr, n); return xs ? sampleStd(xs) : NaN; };
  f.vol10 = vol(10); f.vol20 = vol(20); f.vol60 = vol(60);
  f.volratio = f.vol10 / f.vol60;
  for (const n of [10, 20, 50, 200]) { const m = mean(slice(c, e, n)); f[`ma${n}`] = c[e] / m - 1; }
  f.rsi2 = wilderRsiAt(c, e, 2); f.rsi14 = wilderRsiAt(c, e, 14);
  f.vr5_20 = mean(slice(v, e, 5)) / mean(slice(v, e, 20));
  f.vr20_120 = mean(slice(v, e, 20)) / mean(slice(v, e, 120));
  for (const n of [20, 60, 252]) {
    const hs = slice(h, e, n), ls = slice(l, e, n);
    if (!hs || !hs.every(fin) || !ls.every(fin)) { f[`pos${n}`] = NaN; continue; }
    const hi = Math.max(...hs), lo = Math.min(...ls);
    f[`pos${n}`] = (c[e] - lo) / (hi - lo);
  }
  const c252 = slice(c, e, 252);
  f.dd252 = c252 && c252.every(fin) ? c[e] / Math.max(...c252) - 1 : NaN;
  for (const n of [20, 60]) {
    const d = series((i) => (pos(c[i]) && pos(c[i - 1]) ? Math.abs(c[i] - c[i - 1]) : NaN), n);
    const den = d && d.every(fin) ? d.reduce((s, x) => s + x, 0) : NaN;
    f[`er${n}`] = e - n >= 0 ? Math.abs(c[e] - c[e - n]) / den : NaN;
  }
  f.gap = e >= 1 && pos(o[e]) && pos(c[e - 1]) ? o[e] / c[e - 1] - 1 : NaN;
  const r10 = series(sr, 10);
  f.updays10 = r10 && r10.every(fin) ? r10.filter((x) => x > 0).length : NaN;
  const r21 = series(sr, 21);
  f.maxret21 = r21 && r21.every(fin) ? Math.max(...r21) : NaN;
  const r60 = series(sr, 60);
  f.skew60 = r60 ? skewAdj(r60) : NaN;
  const dvm = e - 19 >= 0 ? mean(Array.from({ length: 20 }, (_, k) => c[e - 19 + k] * v[e - 19 + k])) : NaN;
  f.dollarvol = dvm > 0 ? Math.log(dvm) : NaN;
  f.hl_range = e - 9 >= 0 ? mean(Array.from({ length: 10 }, (_, k) => { const i = e - 9 + k; return (h[i] - l[i]) / c[i]; })) : NaN;
  // Market (SPY) as of this bar's date.
  const idx = spyIdx || spyIndex(spyCols);
  const j = spyAt(spyCols, idx, t[e]);
  const sc = spyCols.c;
  const sret = (n) => (j - n >= 0 && pos(sc[j]) && pos(sc[j - n]) ? sc[j] / sc[j - n] - 1 : NaN);
  f.mkt_ret5 = sret(5); f.mkt_ret21 = sret(21);
  const sr20 = j - 20 + 1 >= 1 ? Array.from({ length: 20 }, (_, k) => { const i = j - 19 + k; return pos(sc[i]) && pos(sc[i - 1]) ? sc[i] / sc[i - 1] - 1 : NaN; }) : null;
  f.mkt_vol20 = sr20 ? sampleStd(sr20) : NaN;
  f.mkt_ma200 = j >= 199 ? sc[j] / mean(sc.slice(j - 199, j + 1)) - 1 : NaN;
  f.idio_ret5 = f.ret5 - f.mkt_ret5;
  return ML_FEATURES.map((k) => (fin(f[k]) ? f[k] : NaN));
}

// Drop today's bar while the session is still trading, so the features read
// completed sessions only (volume, range and the close are partial until the
// bell). liveDate: the ET date of a bar still forming, or null.
export function completedBars(bars, liveDate = null) {
  const list = Array.isArray(bars) ? bars : [];
  if (!liveDate || !list.length) return list;
  const last = list[list.length - 1];
  return last && String(last.t || "").slice(0, 10) === liveDate ? list.slice(0, -1) : list;
}

export function mlFeatures(bars, spyBars) {
  const cols = barColumns(bars);
  if (cols.c.length < ML_MIN_BARS) return null;
  return mlFeaturesAt(cols, barColumns(spyBars));
}

// One numeric split per internal node, LightGBM's missing-value rules:
// missing type "NaN": NaN goes the default way; "Zero": 0 and NaN go the
// default way; "None": NaN is read as 0.
function treeValue(tree, x) {
  // Compact tree: { f: feature[], th: threshold[], dl: defaultLeft(0/1)[],
  // mt: missing type (0 None, 1 Zero, 2 NaN)[], l: left[], r: right[], v: leaf value[] }.
  // Children >= 0 are nodes; ~k (negative) is leaf k.
  if (!tree.f.length) return tree.v[0];
  let n = 0;
  for (;;) {
    let val = x[tree.f[n]];
    const mt = tree.mt[n];
    let left;
    if (mt === 2 && Number.isNaN(val)) left = tree.dl[n] === 1;
    else if (mt === 1 && (Number.isNaN(val) || Math.abs(val) <= 1e-35)) left = tree.dl[n] === 1;
    else {
      if (Number.isNaN(val)) val = 0;
      left = val <= tree.th[n];
    }
    const next = left ? tree.l[n] : tree.r[n];
    if (next < 0) return tree.v[~next];
    n = next;
  }
}

export function mlScore(model, x) {
  if (!model || !Array.isArray(model.trees) || !Array.isArray(x)) return null;
  let s = 0;
  for (const tree of model.trees) s += treeValue(tree, x);
  return s;
}

let cachedModel;
export function loadMlModel(file = path.join(path.dirname(fileURLToPath(import.meta.url)), "ml-ranker-model.json")) {
  if (cachedModel !== undefined && file === loadMlModel.lastFile) return cachedModel;
  loadMlModel.lastFile = file;
  try {
    const m = JSON.parse(fs.readFileSync(file, "utf8"));
    const ok = m && Array.isArray(m.trees) && Array.isArray(m.features) && m.features.join(",") === ML_FEATURES.join(",");
    cachedModel = ok ? m : null;
  } catch {
    cachedModel = null;
  }
  return cachedModel;
}

// The trainer's input rule (bench/search/ml-train.py): every stock feature
// becomes its rank within the day among the names scored (average ties,
// pct = rank / names with a value, minus 0.5; missing = 0), the mkt_*
// features stay raw (missing = 0). Rows: arrays of ML_FEATURES numbers.
export function rankCrossSection(rows) {
  const out = rows.map((r) => r.slice());
  ML_FEATURES.forEach((name, k) => {
    if (name.startsWith("mkt_")) {
      for (const r of out) if (!fin(r[k])) r[k] = 0;
      return;
    }
    const have = [];
    rows.forEach((r, i) => { if (fin(r[k])) have.push([r[k], i]); });
    have.sort((a, b) => a[0] - b[0]);
    const m = have.length;
    for (let a = 0; a < m;) {
      let b = a;
      while (b + 1 < m && have[b + 1][0] === have[a][0]) b += 1;
      const rank = (a + b) / 2 + 1;
      for (let q = a; q <= b; q += 1) out[have[q][1]][k] = rank / m - 0.5;
      a = b + 1;
    }
    for (const r of out) if (!fin(r[k])) r[k] = 0;
  });
  return out;
}

// Fewest names to rank among (a thin day says nothing about order).
export const ML_MIN_NAMES = 10;

// Scores for every covered stock (ETFs left out: the model never saw a fund).
// chains: { SYM: data with _patternBars or _bars }. opts: { isEtf(sym),
// liveDate (ET date of a bar still forming, or null), model }.
// Returns { SYM: { mlr } }: the model's score x 100 (its target is the day's
// return rank minus 0.5, so +5 reads "about 5 rank points above the middle").
export function mlRankRows(chains, { isEtf = () => false, liveDate = null, model = loadMlModel() } = {}) {
  if (!model || !chains) return {};
  const barsOf = (d) => (Array.isArray(d?._patternBars) && d._patternBars.length ? d._patternBars : Array.isArray(d?._bars) ? d._bars : []);
  const spy = completedBars(barsOf(chains.SPY), liveDate);
  if (spy.length < 200) return {};
  const spyCols = barColumns(spy);
  const spyIdx = new Map();
  spyCols.t.forEach((t, i) => { if (t) spyIdx.set(t, i); });
  const lastSpy = spyCols.t[spyCols.t.length - 1];
  const syms = [], rows = [];
  for (const [sym, d] of Object.entries(chains)) {
    if (!d || sym === "SPY" || isEtf(sym)) continue;
    const cols = barColumns(completedBars(barsOf(d), liveDate));
    // Same session as SPY only, so every name is ranked on the same day.
    if (cols.c.length < ML_MIN_BARS || cols.t[cols.t.length - 1] !== lastSpy) continue;
    syms.push(sym);
    rows.push(mlFeaturesAt(cols, spyCols, cols.c.length - 1, spyIdx));
  }
  if (syms.length < ML_MIN_NAMES) return {};
  const ranked = rankCrossSection(rows);
  const out = {};
  syms.forEach((sym, i) => {
    const s = mlScore(model, ranked[i]);
    if (fin(s)) out[sym] = { mlr: Math.round(s * 100 * 1000) / 1000 };
  });
  return out;
}

// Append `mlr` to a shadow block in place (same shape as addGradeV2ToShadow).
export function addMlRankToShadow(shadow, rowsBySym, version = null) {
  if (!shadow || typeof shadow !== "object" || !rowsBySym) return shadow;
  if (!Array.isArray(shadow.keys)) shadow.keys = [];
  if (!shadow.rows || typeof shadow.rows !== "object") shadow.rows = {};
  for (const k of ML_RANKER_KEYS) if (!shadow.keys.includes(k)) shadow.keys.push(k);
  const width = shadow.keys.length;
  for (const [sym, row] of Object.entries(rowsBySym)) {
    const arr = Array.isArray(shadow.rows[sym]) ? shadow.rows[sym].slice() : [];
    while (arr.length < width) arr.push(null);
    for (const k of ML_RANKER_KEYS) arr[shadow.keys.indexOf(k)] = row[k] ?? null;
    shadow.rows[sym] = arr;
  }
  for (const arr of Object.values(shadow.rows)) if (Array.isArray(arr)) while (arr.length < width) arr.push(null);
  shadow.ml = version || ML_RANKER_VERSION;
  return shadow;
}
