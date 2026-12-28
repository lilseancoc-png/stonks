// Grade v2: a logged challenger to today's grade (2026-11-29). Spec:
// docs/news-pipeline.md "Grade v2". Measurement only: nothing here changes a
// pick, a grade, a gate, the roster size (Top Picks stays at 6) or the Track
// Record. The keys ride the shadow block (grades-daily, the run archive and
// every new trade's entrySnapshot) and are scored by grade research, the
// shadow research and the Calibration lab.
//
// From the same pillar signals today's grade scores:
//   Fast score  = trend + reversal + flow + events + options
//     trend     the four trend votes (smaStack, streak, rsiMomentum, srBreak)
//               as ONE reading capped at +/-2 (today they are four votes)
//     reversal  the 21-day move read the other way, clamp(-r21/15, +/-1)
//     flow      unusualFlow + unusualVolume, capped +/-2
//     events    the structured event read (lib/news-events.mjs): new, medium
//               or high confidence company events, signed by the surprise,
//               discounted when the move already happened, capped +/-2
//     options   oiSkew, capped +/-1
//   Slow score  = quality + revisions + valuation + growth, each capped +/-2
//     quality   fcf + capexQuality
//     revisions analystRevisions + guidance + earningsSurprise
//     valuation pe + analystTarget
//     growth    revGrowth + epsGrowth (scored against the sector when the
//               sector-growth read is on)
// Two answers per name: the chance the stock is up over the next 10
// sessions, and the chance it beats its sector and the market after beta
// (the grade-research residual). Both come from a small logistic model whose
// prior was fitted on the bench's 2006-2026 S&P 500 history (price parts
// only: the history has no flow, event or estimate record, so those parts
// start at 0 weight) and is refitted walk-forward from grades-daily rows
// whose 10-session outcome is in, shrunk toward the prior ("learning" under
// GRADE_V2_FIT.minRows rows).
//
// Pure: no fetch, no AI, no state of its own.

import { residualMovesOn } from "./grade-research.mjs";
import { PASS_RULE, recordVerdict, testOf } from "./pass-rule.mjs";

// g2-2 (2026-11-29): news that lasts quarters keeps half its say for about a
// quarter (eventReading's `long`), from the event log.
export const GRADE_V2_VERSION = "g2-2";
export const GRADE_V2_HORIZON = 10;
// Shadow keys (version 10 of lib/shadow-signals.mjs appends them).
export const GRADE_V2_PART_KEYS = Object.freeze(["g2tr", "g2rv", "g2fl", "g2ev", "g2op", "g2q", "g2r", "g2v", "g2g"]);
export const GRADE_V2_KEYS = Object.freeze(["g2f", "g2s", "g2u", "g2b", ...GRADE_V2_PART_KEYS]);
export const GRADE_V2_LABELS = Object.freeze({
  g2f: "Grade v2 fast score", g2s: "Grade v2 slow score",
  g2u: "Grade v2 chance up, 10 sessions (%)", g2b: "Grade v2 chance of beating sector and market, 10 sessions (%)",
  g2tr: "Grade v2 trend reading (one capped vote)", g2rv: "Grade v2 21-day reversal", g2fl: "Grade v2 flow",
  g2ev: "Grade v2 news events", g2op: "Grade v2 options positioning",
  g2q: "Grade v2 quality", g2r: "Grade v2 revisions", g2v: "Grade v2 valuation", g2g: "Grade v2 growth vs sector",
});
// Model features, in order. Index 0 is the intercept.
export const GRADE_V2_FEATURES = Object.freeze(["g2tr", "g2rv", "g2fl", "g2ev", "g2op", "g2q", "g2r", "g2v", "g2g"]);
// Prior coefficients (logit per point). Bench run 2026-11-29
// (research/grade-v2/results/latest.json): trend and reversal from the
// full-sample fit on 611 S&P 500 names, 2006-2026, every 5th session.
// Unmeasured parts start at 0.
export const GRADE_V2_PRIOR = Object.freeze({
  up: Object.freeze([0.2001, 0.0036, 0.0722, 0, 0, 0, 0, 0, 0, 0]),
  beat: Object.freeze([-0.0101, 0.0101, 0.0513, 0, 0, 0, 0, 0, 0, 0]),
});
// Walk-forward refit: rows (name-days) whose outcome is in; ridge toward the
// prior; "learning" below minRows or minDays.
export const GRADE_V2_FIT = Object.freeze({ minRows: 2000, minDays: 30, lambda: 200 });
// Pass bar (brief 2026-11-29): Q2 rank IC beats today's grade by +0.03 in
// both halves, both chances calibrated within 0.05, and the bench's
// trial-adjusted bar. It was to be read from 40 graded days on, in mid-January;
// read again at every build, noise clears that about 1 time in 15 within 126
// days. Since 2026-12-23, before any read was in, it follows the one pass rule
// (lib/pass-rule.mjs): judged once, on 126 graded days, with a t of 3 or more on
// the daily gain too; from 40 days on the same bar at t 2.5 is "watch".
// `review` is about when the 126 days are in.
export const GRADE_V2_PASS = Object.freeze({ icGain: 0.03, calGap: 0.05, minDays: PASS_RULE.days, t: PASS_RULE.passT, watchDays: 40, watchT: PASS_RULE.watchT, review: "2027-06-15" });

export function gradeV2Enabled(env = process.env) {
  return String(env.GRADE_V2 ?? "1").trim() !== "0";
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const sigm = (z) => 1 / (1 + Math.exp(-z));

// Signal score by key from a pillars object ({ name: { signals: [...] } }).
// null when the signal is absent or not available.
function signalMap(pillars) {
  const out = {};
  for (const p of Object.values(pillars || {})) {
    for (const s of Array.isArray(p?.signals) ? p.signals : []) {
      if (!s?.key || s.available === false) continue;
      const v = num(s.score);
      if (v != null) out[s.key] = v;
    }
  }
  return out;
}
const sumOf = (m, keys) => {
  let n = 0, total = 0;
  for (const k of keys) if (m[k] != null) { n++; total += m[k]; }
  return n ? total : null;
};

const EVENT_SKIP = new Set(["analyst", "other", "macro"]);
const CONF_W = { high: 1, medium: 0.5 };
const PRICED_W = { yes: 0.25, partly: 0.5, no: 1, unclear: 1 };
export const GRADE_V2_EVENT_DAYS = 3;
export const GRADE_V2_LONG_WEIGHT = 0.5;
// The structured event reading: new company events with a direction, dated
// in the last GRADE_V2_EVENT_DAYS days when nowMs is given (a reused read
// keeps its events, so an old "new" event stops counting here). `long`: the
// name's high-impact news that lasts quarters, older than that (longEvents in
// lib/news-events.mjs, about a quarter), at half weight, its priced-in state
// read today; one also in `events` counts once.
export function eventReading(events, nowMs = null, long = null) {
  const list = Array.isArray(events) ? events : [];
  let total = 0, n = 0;
  const titleKey = (e) => `${e?.type}|${String(e?.title || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120)}`;
  const inList = new Set(list.map(titleKey));
  for (const e of Array.isArray(long) ? long : []) {
    if (!e || EVENT_SKIP.has(e.type) || !CONF_W[e.confidence] || inList.has(titleKey(e))) continue;
    const s = num(e.surprise);
    if (!s) continue;
    total += s * CONF_W[e.confidence] * (PRICED_W[e.priced] ?? 1) * GRADE_V2_LONG_WEIGHT;
    n++;
  }
  for (const e of list) {
    if (!e || e.novelty !== "new" || EVENT_SKIP.has(e.type) || !CONF_W[e.confidence]) continue;
    if (nowMs != null) { const t = Date.parse(e.at || ""); if (Number.isFinite(t) && t < nowMs - GRADE_V2_EVENT_DAYS * 86400000) continue; }
    const s = num(e.surprise);
    if (!s) continue;
    total += s * CONF_W[e.confidence] * (PRICED_W[e.priced] ?? 1);
    n++;
  }
  return n ? clamp(total, -2, 2) : 0;
}

// The parts for one name. `r21` is the 21-day return in percent (the shadow
// row's r21); `events` the name's current event list (null = not read).
export function gradeV2Parts({ pillars, r21 = null, events = null, long = null, nowMs = null }) {
  const m = signalMap(pillars);
  const trend = sumOf(m, ["smaStack", "streak", "rsiMomentum", "srBreak"]);
  const flow = sumOf(m, ["unusualFlow", "unusualVolume"]);
  const quality = sumOf(m, ["fcf", "capexQuality"]);
  const revisions = sumOf(m, ["analystRevisions", "guidance", "earningsSurprise"]);
  const valuation = sumOf(m, ["pe", "analystTarget"]);
  const growth = sumOf(m, ["revGrowth", "epsGrowth"]);
  const rv = num(r21);
  return {
    g2tr: trend == null ? null : clamp(trend, -2, 2),
    g2rv: rv == null ? null : r2(clamp(-rv / 15, -1, 1)),
    g2fl: flow == null ? null : clamp(flow, -2, 2),
    g2ev: events == null && !(Array.isArray(long) && long.length) ? null : r2(eventReading(events, nowMs, long)),
    g2op: m.oiSkew == null ? null : clamp(m.oiSkew, -1, 1),
    g2q: quality == null ? null : clamp(quality, -2, 2),
    g2r: revisions == null ? null : clamp(revisions, -2, 2),
    g2v: valuation == null ? null : clamp(valuation, -2, 2),
    g2g: growth == null ? null : clamp(growth, -2, 2),
  };
}

const featuresOf = (parts) => [1, ...GRADE_V2_FEATURES.map((k) => num(parts?.[k]) ?? 0)];

// One name's full row: parts, the two scores and the two chances (percent).
export function gradeV2Row(input, model = null) {
  const parts = gradeV2Parts(input);
  const fastParts = ["g2tr", "g2rv", "g2fl", "g2ev", "g2op"].map((k) => parts[k]);
  const slowParts = ["g2q", "g2r", "g2v", "g2g"].map((k) => parts[k]);
  if (fastParts.every((v) => v == null) && slowParts.every((v) => v == null)) return null;
  const add = (xs) => r2(xs.reduce((a, v) => a + (v ?? 0), 0));
  const w = model || { up: GRADE_V2_PRIOR.up, beat: GRADE_V2_PRIOR.beat };
  const x = featuresOf(parts);
  const z = (coef) => x.reduce((a, v, i) => a + v * (coef[i] ?? 0), 0);
  return {
    ...parts,
    g2f: add(fastParts),
    g2s: add(slowParts),
    g2u: r2(sigm(z(w.up)) * 100),
    g2b: r2(sigm(z(w.beat)) * 100),
  };
}

// Every name: inputs [{ symbol, pillars, r21, events }] -> { SYM: row }.
export function gradeV2Rows(inputs, model = null) {
  const out = {};
  for (const inp of Array.isArray(inputs) ? inputs : []) {
    if (!inp?.symbol) continue;
    const row = gradeV2Row(inp, model);
    if (row) out[inp.symbol] = row;
  }
  return out;
}

// Append the grade v2 keys to a shadow block in place (it is the same object
// the run archive, grades-daily and the entry snapshot read). Rows for
// names with no shadow row yet are created with nulls for the other keys.
export function addGradeV2ToShadow(shadow, rowsBySym) {
  if (!shadow || typeof shadow !== "object" || !rowsBySym) return shadow;
  if (!Array.isArray(shadow.keys)) shadow.keys = [];
  if (!shadow.rows || typeof shadow.rows !== "object") shadow.rows = {};
  for (const k of GRADE_V2_KEYS) if (!shadow.keys.includes(k)) shadow.keys.push(k);
  const width = shadow.keys.length;
  for (const [sym, row] of Object.entries(rowsBySym)) {
    const arr = Array.isArray(shadow.rows[sym]) ? shadow.rows[sym].slice() : [];
    while (arr.length < width) arr.push(null);
    for (const k of GRADE_V2_KEYS) arr[shadow.keys.indexOf(k)] = row[k] ?? null;
    shadow.rows[sym] = arr;
  }
  for (const [sym, arr] of Object.entries(shadow.rows)) if (Array.isArray(arr)) while (arr.length < width) arr.push(null);
  shadow.g2 = GRADE_V2_VERSION;
  return shadow;
}

// Inputs from scored rows (the Top Picks universe: { sym, pillars }) or the
// grade index ({ SYM: { pillars } }), with r21 from the shadow block and the
// event list from the chains (data._newsEvents).
export function gradeV2Inputs(source, { shadow = null, chains = null, nowMs = null, longEvents = null } = {}) {
  const r21Of = (sym) => {
    const i = Array.isArray(shadow?.keys) ? shadow.keys.indexOf("r21") : -1;
    const row = shadow?.rows?.[sym];
    return i >= 0 && Array.isArray(row) ? num(row[i]) : null;
  };
  const eventsOf = (sym) => {
    const ne = chains?.[sym]?._newsEvents;
    return ne && Array.isArray(ne.list) ? ne.list : null;
  };
  const list = Array.isArray(source)
    ? source.map((r) => ({ symbol: r?.sym || r?.symbol, pillars: r?.pillars }))
    : Object.entries(source || {}).map(([symbol, g]) => ({ symbol, pillars: g?.pillars }));
  return list.filter((r) => r.symbol && r.pillars).map((r) => ({ ...r, r21: r21Of(r.symbol), events: eventsOf(r.symbol), long: longEvents?.[r.symbol] || null, nowMs }));
}

// ---------- walk-forward refit and measurement ----------

function storedParts(shadow, sym) {
  const keys = Array.isArray(shadow?.keys) ? shadow.keys : [];
  const row = shadow?.rows?.[sym];
  if (!Array.isArray(row)) return null;
  const out = {};
  let any = false;
  for (const k of GRADE_V2_KEYS) {
    const i = keys.indexOf(k);
    const v = i >= 0 ? num(row[i]) : null;
    out[k] = v;
    if (v != null && k !== "g2u" && k !== "g2b") any = true;
  }
  return any ? out : null;
}

// Name-day rows with the outcome in: { date, sym, parts, grade, ret, resid }.
// `days` are grades-daily rows; `series` from seriesFromChains (SPY inside).
export function gradeV2History(days, { series, sectors, horizon = GRADE_V2_HORIZON } = {}) {
  const spy = series?.SPY;
  const out = [];
  if (!spy?.dates?.length) return out;
  for (const day of Array.isArray(days) ? days : []) {
    if (!day?.shadow || !day.date) continue;
    const syms = Object.keys(day.shadow.rows || {}).filter((s) => storedParts(day.shadow, s));
    if (!syms.length) continue;
    const moves = residualMovesOn(day.date, series, spy, sectors, horizon);
    if (!moves.size) continue;
    for (const sym of syms) {
      const mv = moves.get(sym);
      if (!mv || !Number.isFinite(mv.ret) || !Number.isFinite(mv.residual)) continue;
      out.push({ date: day.date, sym, parts: storedParts(day.shadow, sym), grade: num(day.totals?.[sym]), ret: mv.ret, resid: mv.residual });
    }
  }
  return out;
}

// Ridge logistic toward a prior (Newton steps).
function fitToward(X, y, prior, lambda) {
  const p = prior.length;
  let w = prior.slice();
  for (let it = 0; it < 30; it++) {
    const g = new Array(p).fill(0), H = Array.from({ length: p }, () => new Array(p).fill(0));
    for (let i = 0; i < X.length; i++) {
      const z = X[i].reduce((a, v, k) => a + v * w[k], 0), q = sigm(z), e = q - y[i], v = q * (1 - q);
      for (let a = 0; a < p; a++) { g[a] += e * X[i][a]; for (let b = 0; b < p; b++) H[a][b] += v * X[i][a] * X[i][b]; }
    }
    for (let a = 1; a < p; a++) { g[a] += lambda * (w[a] - prior[a]); H[a][a] += lambda; }
    H[0][0] += 1e-6;
    const step = solve(H, g);
    if (!step) return prior.slice();
    w = w.map((v, k) => v - step[k]);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  return w.map((v) => Math.round(v * 1e5) / 1e5);
}
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// The model for today's chances: the prior until enough resolved rows, then
// a refit on rows dated before `today` only (no look-ahead: every row's
// 10-session outcome is already in).
export function fitGradeV2(history, { today = null } = {}) {
  const rows = (history || []).filter((r) => !today || r.date < today);
  const dates = new Set(rows.map((r) => r.date));
  const base = { version: GRADE_V2_VERSION, rows: rows.length, days: dates.size, up: GRADE_V2_PRIOR.up.slice(), beat: GRADE_V2_PRIOR.beat.slice() };
  if (rows.length < GRADE_V2_FIT.minRows || dates.size < GRADE_V2_FIT.minDays) return { ...base, state: "learning" };
  const X = rows.map((r) => featuresOf(r.parts));
  return {
    ...base,
    state: "fitted",
    up: fitToward(X, rows.map((r) => (r.ret > 0 ? 1 : 0)), GRADE_V2_PRIOR.up.slice(), GRADE_V2_FIT.lambda),
    beat: fitToward(X, rows.map((r) => (r.resid > 0 ? 1 : 0)), GRADE_V2_PRIOR.beat.slice(), GRADE_V2_FIT.lambda),
  };
}

function rankArr(xs) {
  const idx = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const r = new Array(xs.length);
  for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2; i = j + 1; }
  return r;
}
function spearmanXY(a, b) {
  if (a.length < 10) return null;
  const ra = rankArr(a), rb = rankArr(b), n = ra.length;
  const ma = ra.reduce((s, v) => s + v, 0) / n, mb = rb.reduce((s, v) => s + v, 0) / n;
  let c = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { c += (ra[i] - ma) * (rb[i] - mb); da += (ra[i] - ma) ** 2; db += (rb[i] - mb) ** 2; }
  return da > 0 && db > 0 ? c / Math.sqrt(da * db) : null;
}
const meanOf = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function dailyIc(rows, pick) {
  const byDate = new Map();
  for (const r of rows) { const v = pick(r); if (v == null || !Number.isFinite(v)) continue; (byDate.get(r.date) || byDate.set(r.date, []).get(r.date)).push([v, r.resid]); }
  const out = [];
  for (const [date, xs] of [...byDate.entries()].sort()) {
    const ic = spearmanXY(xs.map((x) => x[0]), xs.map((x) => x[1]));
    if (ic != null) out.push({ date, ic });
  }
  return out;
}
function calibrationOf(rows, key, hit) {
  const xs = rows.map((r) => [num(r.parts?.[key]), hit(r)]).filter(([p]) => p != null).sort((a, b) => a[0] - b[0]);
  if (xs.length < 100) return { n: xs.length, maxGap: null, bins: [] };
  const bins = [];
  for (let b = 0; b < 5; b++) {
    const s = xs.slice(Math.floor((b * xs.length) / 5), Math.floor(((b + 1) * xs.length) / 5));
    bins.push({ chance: r2(meanOf(s.map((x) => x[0]))), hit: r2(meanOf(s.map((x) => (x[1] ? 100 : 0)))), n: s.length });
  }
  return { n: xs.length, maxGap: r2(Math.max(...bins.map((b) => Math.abs(b.chance - b.hit))) / 100), bins };
}

// The challenger's read: daily rank IC of the beat chance (Q2) against
// today's grade total, each half, and both chances' calibration. Only the
// chances stated on a day (stored g2u / g2b) are graded, so a refit never
// grades itself.
// `verdicts` is the stored verdict book; with `judge` (the daily build) the
// verdict is written into it on the build that has the 126 days. A second try
// reads only the days after the first verdict.
export function measureGradeV2(history, { today = null, verdicts = null, judge = false } = {}) {
  const book = verdicts || {}, test = testOf(book, "grade-v2");
  const since = test.over ? null : test.since;
  const rows = (history || []).filter((r) => r.parts && (!today || r.date < today) && (!since || r.date > since));
  const v2 = dailyIc(rows, (r) => r.parts.g2b);
  const now = dailyIc(rows, (r) => r.grade);
  const dates = [...new Set(v2.map((d) => d.date))].sort();
  const half = Math.floor(dates.length / 2);
  const gainIn = (ds) => {
    const set = new Set(ds);
    const a = meanOf(v2.filter((d) => set.has(d.date)).map((d) => d.ic));
    const b = meanOf(now.filter((d) => set.has(d.date)).map((d) => d.ic));
    const r4 = (v) => (v == null ? null : Math.round(v * 1e4) / 1e4);
    return { v2: r4(a), grade: r4(b), gain: a == null || b == null ? null : r4(a - b) };
  };
  const all = gainIn(dates), first = gainIn(dates.slice(0, half)), second = gainIn(dates.slice(half));
  const calUp = calibrationOf(rows, "g2u", (r) => r.ret > 0);
  const calBeat = calibrationOf(rows, "g2b", (r) => r.resid > 0);
  // The gain's t: the day's v2 rank IC less the grade's, one day in every ten
  // so no two share a session.
  const nowOn = new Map(now.map((d) => [d.date, d.ic]));
  const gains = v2.filter((d) => nowOn.has(d.date)).map((d) => d.ic - nowOn.get(d.date)).filter((_, i) => i % GRADE_V2_HORIZON === 0);
  const m = meanOf(gains), sd = gains.length > 2 ? Math.sqrt(gains.reduce((a, x) => a + (x - m) ** 2, 0) / (gains.length - 1)) : 0;
  const t = sd > 0 ? r2(m / (sd / Math.sqrt(gains.length))) : null;
  const P = GRADE_V2_PASS;
  const clears = (bar) => [first.gain, second.gain].every((g) => g != null && g >= P.icGain)
    && [calUp.maxGap, calBeat.maxGap].every((g) => g != null && g <= P.calGap) && t != null && t >= bar;
  if (judge && today && dates.length >= P.minDays) recordVerdict(book, "grade-v2", today, clears(P.t) ? "pass" : "fail", { days: dates.length, gain: all.gain, t });
  const end = testOf(book, "grade-v2");
  const status = !end.over && end.n === test.n && dates.length >= P.watchDays && clears(P.watchT) ? "watch" : end.last?.verdict || "waiting";
  return { version: GRADE_V2_VERSION, horizon: GRADE_V2_HORIZON, days: dates.length, rows: rows.length, ic: { all, first, second }, t, calUp, calBeat, status, test: { n: end.n, since: end.since, over: end.over }, ...(end.last ? { verdict: end.last } : {}), pass: P };
}

// Evidence board row (Owner Lab Evidence tab), lane "signals".
export const GRADE_V2_START = "2026-11-30";
export function gradeV2EvidenceTest(measure, { model = null } = {}) {
  const m = measure || {};
  const have = m.days || 0;
  const verdict = m.verdict?.verdict || null;
  return {
    id: "grade-v2", name: "Grade v2 (fast and slow scores, two chances)", lane: "signals",
    question: "Does grade v2 (one trend reading, the 21-day reversal, flow, news events and options as a fast score; quality, revisions, valuation and growth vs sector as a slow score) rank which stocks beat their sector and the market over 10 sessions better than today's grade, with honest chances?",
    start: GRADE_V2_START, due: GRADE_V2_PASS.review, projected: null,
    progress: { have, need: GRADE_V2_PASS.minDays, unit: "graded days" },
    read: {
      days: have, rows: m.rows || 0, model: model?.state || "learning",
      icV2: m.ic?.all?.v2 ?? null, icGrade: m.ic?.all?.grade ?? null, gain: m.ic?.all?.gain ?? null,
      gainFirst: m.ic?.first?.gain ?? null, gainSecond: m.ic?.second?.gain ?? null, t: m.t ?? null,
      calUp: m.calUp?.maxGap ?? null, calBeat: m.calBeat?.maxGap ?? null,
      bench: "2006-2026 S&P 500 history: price part beat today's technicals by +0.017 rank IC (fitted, mostly the reversal), below the +0.03 bar and not in both halves; slow part +0.003. Chances calibrated within 0.05.",
    },
    rule: `Q2 rank IC (chance of beating sector and market) beats today's grade by +${GRADE_V2_PASS.icGain} in both halves, both chances within ${GRADE_V2_PASS.calGap} of their hit rates, a t value of ${GRADE_V2_PASS.t} or more on the daily gain, and the bench's trial-adjusted bar. Judged once, when ${GRADE_V2_PASS.minDays} graded days are in (about mid-June 2027; the first plan was to read it from 40 days on, in mid-January). Logged only: it changes no pick until it passes and the Owner says yes.`,
    status: verdict || (have > 0 ? "collecting" : "waiting"), verdict, watch: m.status === "watch",
  };
}

// Calibration lab sources (lib/labs/calibration.mjs extraSources shape):
// one per chance, stated chance (0..1) against the outcome.
export function gradeV2CalibrationSources(history) {
  const rows = (history || []).filter((r) => r.parts);
  const mk = (key, hit, id, label, event) => ({
    id, kind: "chance", label, where: "Owner Lab, Evidence (grade v2)", event,
    rows: rows.filter((r) => num(r.parts[key]) != null).map((r) => ({ p: num(r.parts[key]) / 100, y: hit(r) ? 1 : 0, t: r.date })),
  });
  return [
    mk("g2u", (r) => r.ret > 0, "grade-v2-up", "Grade v2: chance up, 10 sessions", "Stock up after 10 sessions"),
    mk("g2b", (r) => r.resid > 0, "grade-v2-beat", "Grade v2: chance of beating sector and market", "Stock beats beta x SPY and its sector over 10 sessions"),
  ];
}
