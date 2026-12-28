// What is driving this stock (Owner-only, 2026-12-28).
//
// The Owner's idea: a stock has several drivers but one main driver sets its
// price against its average, and it matters when that driver fades and a new
// one takes over. This module answers "which one is it now, since when, and
// what came before" for every covered stock, with arithmetic only.
//
//   - The distance from the 200-day average (the site's own plain average) is
//     split EXACTLY into four parts: the market, the stock's group (a small
//     hand-made list of peers, lib/stock-driver-groups.mjs), fundamentals
//     (results days plus changes in analysts' estimates) and the rest,
//     "Re-priced": a narrative, a deal, money flows or the chart.
//   - The driver is the biggest part when it is 40% or more of all four and 10
//     points ahead of the next, else "Mixed". A new driver must lead 10
//     sessions in a row before the label changes; the change is then dated
//     from the FIRST of those sessions.
//   - A signed takeover is a Deal. Otherwise the reason for a re-pricing is NOT
//     named: the page lists its biggest days and the saved stories that point
//     the same way. Naming it from the stories' timing was tried and dropped,
//     because the one stock it named, it named wrongly (CSCO, Dec 2026).
//
// The research behind it (38,241 checks, S&P 500 members of the time, 2018 to
// 2026) found that the label explains and does not forecast: a handoff says
// nothing about the next direction, size or volatility. So nothing here may
// feed a grade, a gate, a pick, an engine or the Track Record.
//
// Pure: every input is passed in. No fetch, no AI, no clock.
// Spec: docs/stock-drivers.md. Test: node scripts/stock-drivers-smoke.mjs.

import { driverGroupOf, DRIVER_SKIP } from "./stock-driver-groups.mjs";

export const STOCK_DRIVERS_KEY = "stock-drivers.json";          // the page's file
export const STOCK_DRIVERS_LOG_KEY = "stock-drivers-log.json";  // one dated row a session, for judging it later
export const ESTIMATE_SEED_PATH = "research/stock-drivers/estimate-history-seed.json";
export const STOCK_DRIVERS_VERSION = 1;

export const DRIVER_RULES = Object.freeze({
  window: 200,        // sessions in the average
  shown: 252,         // sessions on the timeline
  beta: 252,          // sessions each fit reads, ending the day before
  betaMin: 126,       // before this many, the first half-year uses its own fit
  minSessions: 220,   // fewer closes than this: too new
  lead: 0.4, ahead: 0.1,
  hold: 10,
  estCover: 0.6,      // share of the window an estimate must cover
  estJump: 0.8,       // a bigger one-step change (log) is a split or a base near zero
  estMinNames: 20,    // names needed for the "typical" estimate change
  logDays: 400,
});

export const DRIVERS = Object.freeze([
  { id: "m", name: "Market" }, { id: "s", name: "Sector" }, { id: "f", name: "Fundamentals" }, { id: "o", name: "Re-priced" }, { id: "x", name: "Mixed" },
]);
const MIXED = 4;

// How often the same driver still led 63 sessions later in the research, and
// how often it leads any stock at any time (what luck alone would give).
export const STILL_LED = Object.freeze([[41, 28], [25, 7], [25, 12], [33, 19], [37, 33]]);

// Companies that have agreed to be bought. The price then follows the offer,
// not the company's numbers. Kept by hand, each with its source; remove a row
// when the deal closes or breaks.
export const SIGNED_DEALS = Object.freeze({
  ZS: { since: "2026-11-23", by: "CRWD", text: "CrowdStrike agreed to buy it with its own shares, so its price follows CrowdStrike’s", source: "The companies’ announcement, Nov 23, 2026" },
});

// Results dates the site's earnings history has wrong. Only this module reads
// the fix. ZS: the history says Nov 23, 2026 (the day of the deal); its
// quarterly report was filed on Dec 2 with no call.
export const REPORT_DATE_FIXES = Object.freeze({ ZS: { "2026-11-23": { date: "2026-12-02", session: "PM" } } });

export function stockDriversOn(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.STOCK_DRIVERS ?? "1").trim()); }

const DAY = 86400000;
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const iso = (v) => { const s = String(v || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
const median = (a) => { const b = a.filter(fin).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

// [{ t, c, v }] by date from bars or a column object; bad closes dropped.
export function closeRows(bars) {
  const rows = Array.isArray(bars) ? bars.map((b) => ({ t: iso(b?.t), c: num(b?.c), v: num(b?.v) }))
    : bars && Array.isArray(bars.t) ? bars.t.map((t, i) => ({ t: iso(t), c: num(bars.c?.[i]), v: num(bars.v?.[i]) })) : [];
  const by = new Map();
  for (const r of rows) if (r.t && r.c > 0) by.set(r.t, r);
  return [...by.values()].sort((a, b) => (a.t < b.t ? -1 : 1));
}

// ---- One day's move, split ---------------------------------------------------

// Market and group fit over rows [a, b): y = bm * market + bg * group + rest.
function fit2(y, m, g, a, b) {
  let n = 0, sy = 0, sm = 0, sg = 0;
  for (let i = a; i < b; i++) { sy += y[i]; sm += m[i]; sg += g[i]; n++; }
  if (n < 40) return null;
  const my = sy / n, mm = sm / n, mg = sg / n;
  let vm = 0, vg = 0, cmg = 0, cym = 0, cyg = 0;
  for (let i = a; i < b; i++) { const p = m[i] - mm, q = g[i] - mg, r = y[i] - my; vm += p * p; vg += q * q; cmg += p * q; cym += r * p; cyg += r * q; }
  if (!(vm > 0)) return null;
  const det = vm * vg - cmg * cmg;
  // No group on these days, or a group that is only the market again.
  if (!(vg > 0) || det <= 1e-6 * vm * vg) return { bm: cym / vm, bg: 0 };
  return { bm: (cym * vg - cyg * cmg) / det, bg: (cyg * vm - cym * cmg) / det };
}

// Every session's log move of one stock as market + group + own, each fit on
// the sessions before it. Sums back to the stock's move exactly.
export function splitDays({ rows, spy, peers = [], minPeers = 2, rules = DRIVER_RULES }) {
  const mk = new Map(spy.map((r) => [r.t, r.c]));
  const s = rows.filter((r) => mk.has(r.t));
  const n = s.length;
  if (n < 60) return null;
  const pm = peers.map((p) => new Map(p.map((r) => [r.t, r.c])));
  const y = new Float64Array(n), m = new Float64Array(n), g = new Float64Array(n);
  let grouped = 0;
  for (let i = 1; i < n; i++) {
    const a = s[i - 1].t, b = s[i].t;
    y[i] = Math.log(s[i].c / s[i - 1].c);
    m[i] = Math.log(mk.get(b) / mk.get(a));
    const ps = [];
    for (const p of pm) { const c0 = p.get(a), c1 = p.get(b); if (c0 > 0 && c1 > 0) ps.push(Math.log(c1 / c0)); }
    if (ps.length >= minPeers) { g[i] = median(ps) - m[i]; grouped++; }
  }
  const market = new Float64Array(n), group = new Float64Array(n), own = new Float64Array(n);
  const first = fit2(y, m, g, 1, Math.min(n, rules.betaMin + 1));
  let fit = first;
  for (let i = 1; i < n; i++) {
    if (i > rules.betaMin) fit = fit2(y, m, g, Math.max(1, i - rules.beta), i) || fit;
    if (!fit) return null;
    market[i] = fit.bm * m[i];
    group[i] = fit.bg * g[i];
    own[i] = y[i] - market[i] - group[i];
  }
  return { rows: s, n, y, market, group, own, fit, grouped };
}

// Rows that belong to results: the session that reacted and the one after.
// Before the open = that day; after the close = the next one. When the site
// does not know, the busier of the two days is the reaction.
export function resultsRows(rows, events = [], fixes = {}) {
  const flag = new Uint8Array(rows.length);
  const at = (d) => { let lo = 0, hi = rows.length; while (lo < hi) { const k = (lo + hi) >> 1; if (rows[k].t < d) lo = k + 1; else hi = k; } return lo; };
  let last = null;
  for (const e of events || []) {
    let d = iso(e?.date), session = String(e?.session || "").toUpperCase();
    const fix = d && fixes?.[d];
    if (fix) { d = fix.date; session = fix.session; }
    if (!d || !rows.length || d < rows[0].t || d > rows[rows.length - 1].t) continue;
    const same = at(d), next = rows[same]?.t === d ? same + 1 : same;
    let k = next;
    if (rows[same]?.t === d && session !== "PM") {
      if (session === "AM") k = same;
      else if (rows[same].v > 0 && rows[next]?.v > 0 && rows[same].v > rows[next].v) k = same;
    }
    for (const q of [k, k + 1]) if (q < rows.length) flag[q] = 1;
    if (!last || d > last.date) last = { date: d, row: k < rows.length ? k : null };
  }
  return { flag, last };
}

// ---- Analysts' estimates -----------------------------------------------------

const yearKey = (end) => { const d = iso(end); return d ? d.slice(0, 7) : null; };

// One stock's yearly EPS estimates as log series: { "2027-01": [{ d, x }] },
// x null where the estimate is too close to zero for a percent. The seed
// (weekly, from before the site saved its own; ln against its last value) is
// joined onto the site's own rows at the first one.
export function estimateSeries({ sym, seed = null, archive = [] }) {
  const out = {};
  for (const r of archive || []) for (const p of [r?.y, r?.n]) {
    const k = yearKey(p?.[0]), e = num(p?.[1]);
    if (k && iso(r.d) && e != null) (out[k] ||= []).push({ d: r.d, x: e > 0.05 ? Math.log(e) : null });
  }
  const dates = seed?.dates || [], years = seed?.rows?.[sym] || {};
  for (const [k, row] of Object.entries(years)) {
    const own = out[k] || [];
    const list = [];
    for (let i = 0; i < row.x.length; i++) { const d = dates[row.i + i]; if (d && row.x[i] !== undefined) list.push({ d, x: row.x[i] == null ? null : row.x[i] / 1000 }); }
    if (!list.length) continue;
    const end = list[list.length - 1];
    if (!own.length) { out[k] = list; continue; }
    // A gap of more than three weeks, or a side near zero, cannot be joined.
    if ((Date.parse(own[0].d) - Date.parse(end.d)) / DAY > 21 || own[0].x == null || end.x == null) continue;
    const shift = own[0].x - end.x;
    out[k] = [...list.filter((r) => r.d < own[0].d).map((r) => ({ d: r.d, x: r.x == null ? null : r.x + shift })), ...own];
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => (a.d < b.d ? -1 : 1));
  return out;
}

// A stock split shows as a one-step cut of the same size in the per-share
// estimate: put the earlier rows on the new share count.
export function undoSplits(list, splits = []) {
  const rows = list.map((r) => ({ ...r }));
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1].x, b = rows[i].x;
    if (a == null || b == null || Math.abs(b - a) < 0.35) continue;
    const hit = (splits || []).some((s) => s?.date && s.numerator > 0 && s.denominator > 0
      && Date.parse(rows[i].d) >= Date.parse(s.date) - 10 * DAY && Date.parse(rows[i - 1].d) <= Date.parse(s.date) + 21 * DAY
      && Math.abs((b - a) + Math.log(s.numerator / s.denominator)) < 0.25);
    if (hit) for (let j = 0; j < i; j++) if (rows[j].x != null) rows[j].x += b - a;
  }
  return rows;
}

// For each day in [from, n): this stock's estimates against their own average
// over the same window (log), or null. Same fiscal years on both sides; the
// nearer year counts by the time left in it, the next one at 0.8.
export function estimateGaps({ days, series, from, rules = DRIVER_RULES }) {
  const n = days.length, W = rules.window;
  const num1 = new Float64Array(n), den = new Float64Array(n);
  for (const [k, list] of Object.entries(series || {})) {
    if (!list.length) continue;
    const endMs = Date.parse(`${k}-28`);
    const x = new Array(n).fill(null);
    const jump = new Uint8Array(n);
    let p = -1, prev = null;
    for (let i = 0; i < n; i++) {
      while (p + 1 < list.length && list[p + 1].d <= days[i]) p++;
      if (p < 0) continue;
      // A year that stopped being quoted is over, not unchanged.
      if ((Date.parse(days[i]) - Date.parse(list[p].d)) / DAY > 45 && p === list.length - 1) { if (Date.parse(days[i]) > endMs) continue; }
      x[i] = list[p].x;
      if (x[i] != null) { if (prev != null && Math.abs(x[i] - prev) > rules.estJump) jump[i] = 1; prev = x[i]; }
    }
    let sum = 0, cnt = 0, jumps = 0;
    for (let i = 0; i < n; i++) {
      if (x[i] != null) { sum += x[i]; cnt++; }
      jumps += jump[i];
      if (i >= W) { if (x[i - W] != null) { sum -= x[i - W]; cnt--; } jumps -= jump[i - W]; }
      if (i < from || i < W - 1 || x[i] == null || cnt / W < rules.estCover || jumps) continue;
      const left = (endMs - Date.parse(days[i])) / DAY;
      if (left <= -10) continue;
      const w = left > 365 ? 0.8 : Math.min(1, Math.max(0.05, left / 365));
      num1[i] += w * (x[i] - sum / cnt);
      den[i] += w;
    }
  }
  return Array.from({ length: n }, (_, i) => (i >= from && den[i] > 0 ? num1[i] / den[i] : null));
}

// ---- The distance, split -------------------------------------------------------

// The distance of row i's price from its plain average, in %, as the sum of
// each part's share. For two prices the difference is (log change) x (their
// logarithmic mean), so averaging over the window splits the plain average
// with nothing left over.
export function distanceParts({ rows, cum, i, window = DRIVER_RULES.window }) {
  const p = rows[i].c, K = cum.length, out = new Float64Array(K);
  let avg = 0;
  for (let j = i - window + 1; j <= i; j++) {
    const q = rows[j].c;
    avg += q;
    const l = Math.log(p / q), L = Math.abs(l) < 1e-9 ? p : (p - q) / l;
    for (let k = 0; k < K; k++) out[k] += L * (cum[k][i] - cum[k][j]);
  }
  avg /= window;
  for (let k = 0; k < K; k++) out[k] = (out[k] / window / avg) * 100;
  return { avg, gap: (p / avg - 1) * 100, parts: out };
}

// Estimate changes explain the own move only in their own direction, only for
// what the results days have not already shown, and never past what is there.
export function withEstimates(parts, est) {
  const [m, s, f, o] = parts;
  if (!fin(est) || !est || !o || Math.sign(est) !== Math.sign(o)) return [m, s, f, o];
  const left = Math.sign(est) === Math.sign(f) ? Math.max(Math.abs(est) - Math.abs(f), 0) : Math.abs(est);
  const take = Math.min(left, Math.abs(o)) * Math.sign(o);
  return [m, s, f + take, o - take];
}

export function leaderOf(parts, rules = DRIVER_RULES) {
  const a = parts.map(Math.abs), sum = a.reduce((x, v) => x + v, 0);
  if (!(sum > 0)) return { lead: MIXED, share: 0, second: 0 };
  const order = [0, 1, 2, 3].sort((x, y) => a[y] - a[x]);
  const share = a[order[0]] / sum, second = a[order[1]] / sum;
  return { lead: share >= rules.lead && share - second >= rules.ahead ? order[0] : MIXED, share, second, top: order[0] };
}

// The label with the 10-session rule. Returns the label known on each day
// (`known`, never uses later days), the segments as they are drawn (each dated
// from the first session of the run that confirmed it) and a change under way.
export function holdLabels(plain, hold = DRIVER_RULES.hold) {
  let cur = plain[0], pend = null, start = 0, run = 0;
  const known = [], segs = [{ d: cur, i: 0 }];
  for (let i = 0; i < plain.length; i++) {
    const x = plain[i];
    if (x === cur) { pend = null; run = 0; } else if (x === pend) run++; else { pend = x; run = 1; start = i; }
    if (run >= hold) { cur = x; segs.push({ d: cur, i: start }); pend = null; run = 0; }
    known.push(cur);
  }
  return { known, segs, pending: pend == null ? null : { d: pend, i: start, run } };
}

// Whole numbers that still add up to the whole total (largest remainder).
export function wholeParts(parts, total) {
  const T = Math.round(total), fl = parts.map(Math.floor);
  let left = T - fl.reduce((a, v) => a + v, 0);
  const order = parts.map((v, i) => [v - fl[i], i]).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (left <= 0) break; fl[i]++; left--; }
  return fl.map((v) => v + 0);
}

// ---- What might be behind the re-pricing -------------------------------------------

// Results and guidance are fundamentals. Deals are left out because most deal
// headlines are the company buying something small, or someone buying its
// shares. A signed takeover of the company itself is in SIGNED_DEALS.
const NOT_A_STORY = new Set(["results", "guidance", "deal"]);

// The days that made the re-pricing: the stock's biggest own moves in its
// direction, counted by how much of today's distance each one explains.
export function biggestDays({ rows, own, i, window = DRIVER_RULES.window, part, take = 3 }) {
  if (!fin(part) || !part) return [];
  const a = i - window + 1, list = [];
  for (let j = a + 1; j <= i; j++) { const x = own[j] * ((j - a) / window); if (x && Math.sign(x) === Math.sign(part)) list.push([Math.abs(x), j]); }
  return list.sort((p, q) => q[0] - p[0]).slice(0, take).map(([, j]) => ({ d: rows[j].t, pct: r1((Math.exp(own[j]) - 1) * 100) }));
}

// The saved storylines that point the same way as the re-pricing: open,
// serious, and how much of the re-pricing came after each one opened. This is
// timing and direction only. A story that opened weeks before a jump passes
// too, so the page shows these as possibilities and never as the driver's
// name. `own` is each session's own move with results days at 0.
export function storiesFor({ line, rows, own, i, window = DRIVER_RULES.window, part }) {
  if (!line || !fin(part) || !part) return [];
  const a = i - window + 1;
  let all = 0;
  const after = new Float64Array(window + 1);
  for (let j = i; j > a; j--) { all += own[j] * ((j - a) / window); after[j - a] = all; }
  if (!all || Math.sign(all) !== Math.sign(part)) return [];
  const found = [];
  for (const t of line.threads || []) {
    const open = iso(t?.openedAt);
    if (!open || t.status === "settled" || NOT_A_STORY.has(t.subject) || !(t.severity >= 2) || Math.sign(t.dir || 0) !== Math.sign(part)) continue;
    let j = a + 1;
    while (j <= i && rows[j].t < open) j++;
    if (j > i || !(after[j - a] / all > 0)) continue;
    const rank = (x) => ({ high: 2, medium: 1 })[x.impact] || 0;
    const item = (t.items || []).filter((x) => x?.title && Math.sign(x.dir || 0) === Math.sign(part)).sort((x, y) => rank(y) - rank(x))[0];
    found.push({ label: t.label || t.subject, subject: t.subject, since: open, share: Math.round(Math.min(1, after[j - a] / all) * 100), severity: t.severity, title: item ? String(item.title).slice(0, 180) : null });
  }
  return found.sort((x, y) => y.severity - x.severity || y.share - x.share).slice(0, 3);
}

// The group is a short hand-made list, so one name in it can decide the answer.
// These are the peers whose absence would give today another leader.
export function peersThatDecide({ rows, spy, peers, flag, rel, lead, i, rules = DRIVER_RULES }) {
  if (peers.length < 2) return [];
  return peers.filter((_, k) => {
    const rest = peers.filter((__, q) => q !== k);
    const d = splitDays({ rows, spy, peers: rest.map((p) => p.rows), minPeers: Math.min(2, rest.length), rules });
    if (!d) return false;
    const cum = [0, 1, 2, 3].map(() => new Float64Array(d.n));
    for (let j = 1; j < d.n; j++) [d.market[j], d.group[j], flag[j] ? d.own[j] : 0, flag[j] ? 0 : d.own[j]].forEach((v, q) => { cum[q][j] = cum[q][j - 1] + v; });
    return leaderOf(withEstimates([...distanceParts({ rows: d.rows, cum, i, window: rules.window }).parts], rel), rules).lead !== lead;
  }).map((p) => p.s);
}

// How clear the leader is. A description of today, not a tested forecast.
// `decides`: peers that would change the leader if left out.
export function confidenceOf({ held, plain, share, second, decides = 0 }) {
  if (held === MIXED) return "No lead";
  if (plain !== held || share < 0.5 || decides) return "Low";
  // The reason for a re-pricing is not known, so it never reads High.
  if (share >= 0.65 && second <= 0.2 && held !== 3) return "High";
  return "Medium";
}

// ---- One stock ----------------------------------------------------------------

function stockSeries(input, rules) {
  const { rows: raw, spy, group, peers, events, series, splits } = input;
  const minPeers = group?.fund ? 1 : 2;
  const d = splitDays({ rows: raw, spy, peers, minPeers, rules });
  if (!d || d.n < rules.minSessions) return null;
  const { flag, last } = resultsRows(d.rows, events, input.dateFixes);
  const K = [new Float64Array(d.n), new Float64Array(d.n), new Float64Array(d.n), new Float64Array(d.n)];
  const quiet = new Float64Array(d.n);
  for (let i = 1; i < d.n; i++) {
    quiet[i] = flag[i] ? 0 : d.own[i];
    const add = [d.market[i], d.group[i], flag[i] ? d.own[i] : 0, quiet[i]];
    for (let k = 0; k < 4; k++) K[k][i] = K[k][i - 1] + add[k];
  }
  // A run-in before the first day shown, so its label has been through the
  // 10-session rule already.
  const from = Math.max(rules.window - 1, d.n - rules.shown - 30);
  const fixed = Object.fromEntries(Object.entries(series || {}).map(([k, l]) => [k, undoSplits(l, splits)]));
  const est = estimateGaps({ days: d.rows.map((r) => r.t), series: fixed, from, rules });
  return { ...d, cum: K, quiet, flag, last, from, est };
}

// ---- Every stock ----------------------------------------------------------------

// stocks: [{ sym, name, bars, events, next, estimates, splits, iv, storyline,
// deal }]; barsOf(sym) -> bars of any peer or fund. Bars must hold finished
// sessions only. Returns { file, days } (days = the rows for the log, by date).
export function buildStockDrivers({ stocks = [], spy, barsOf, seed = null, fallbackGroup = null, builtAt = null, rules = DRIVER_RULES, dateFixes = REPORT_DATE_FIXES, deals = SIGNED_DEALS }) {
  const market = closeRows(spy);
  if (market.length < rules.minSessions) return null;
  const memo = new Map();
  const barsFor = (s) => { if (!memo.has(s)) memo.set(s, closeRows(barsOf(s))); return memo.get(s); };
  const work = [], skipped = [];
  for (const st of stocks) {
    if (DRIVER_SKIP.includes(st.sym)) continue;
    const g = driverGroupOf(st.sym, fallbackGroup);
    const own = closeRows(st.bars);
    const peers = (g?.peers || []).map((s) => ({ s, rows: barsFor(s) })).filter((p) => p.rows.length >= 60);
    const need = g?.fund ? 1 : 2;
    // The last finished session that the market and most of the group share, so
    // a peer list a day behind never turns the group's move into the stock's.
    let end = null;
    const lastOf = peers.map((p) => p.rows[p.rows.length - 1].t).sort();
    if (own.length) {
      end = [own[own.length - 1].t, market[market.length - 1].t].sort()[0];
      if (peers.length >= need) { const half = lastOf[Math.floor((peers.length - 1) / 2)]; if (half < end && (Date.parse(end) - Date.parse(half)) / DAY <= 7) end = half; }
    }
    const rows = own.filter((r) => r.t <= end);
    let s = null;
    try {
      s = rows.length >= rules.minSessions ? stockSeries({
        rows, spy: market, group: g, peers: peers.map((p) => p.rows), events: st.events, splits: st.splits,
        series: estimateSeries({ sym: st.sym, seed, archive: st.estimates }), dateFixes: dateFixes?.[st.sym] || {},
      }, rules) : null;
    } catch { s = null; }
    if (!s) { skipped.push({ s: st.sym, name: st.name || null, why: rows.length < rules.minSessions ? "new" : "data", have: rows.length }); continue; }
    work.push({ st, g: g ? { ...g, peers: peers.map((p) => p.s) } : null, s, peers });
  }
  if (!work.length) return null;

  // The typical covered stock's estimate change, day by day: what is left is
  // this company against everyone else.
  const pool = new Map();
  for (const w of work) w.s.rows.forEach((r, i) => { const v = w.s.est[i]; if (v != null) { if (!pool.has(r.t)) pool.set(r.t, []); pool.get(r.t).push(v); } });
  const typical = new Map([...pool].map(([t, a]) => [t, a.length >= Math.min(rules.estMinNames, Math.ceil(stocks.length * 0.3)) ? median(a) : null]));

  const out = {}, row = {};
  let asOf = null;
  for (const w of work) {
    const { st, g, s } = w, n = s.n, sym = st.sym;
    const plain = [], days = [];
    for (let i = s.from; i < n; i++) {
      const d = distanceParts({ rows: s.rows, cum: s.cum, i, window: rules.window });
      const typ = typical.get(s.rows[i].t), rel = s.est[i] != null && typ != null ? (s.est[i] - typ) * 100 : null;
      const parts = withEstimates([...d.parts], rel);
      const l = leaderOf(parts, rules);
      plain.push(l.lead); days.push({ avg: d.avg, gap: d.gap, parts, l, rel });
    }
    const h = holdLabels(plain, rules.hold);
    const now = days[days.length - 1], i = n - 1;
    const first = Math.max(0, days.length - rules.shown);      // first day drawn, in `days`
    const held = h.known[h.known.length - 1];
    const segs = [];
    h.segs.forEach((q, k) => { const next = h.segs[k + 1]; if (next && next.i <= first) return; segs.push({ d: q.d, i: Math.max(0, q.i - first), ...(q.i < first || q.i === 0 ? { early: 1 } : {}) }); });

    // A signed deal is a fact, not a reading: from that day the offer sets the
    // price, whichever part put it where it is.
    const deal = deals?.[sym] && deals[sym].since <= s.rows[i].t ? deals[sym] : null;
    if (deal) {
      let k = 0;
      while (s.rows[s.from + first + k].t < deal.since) k++;
      while (segs.length && segs[segs.length - 1].i >= k) segs.pop();
      segs.push({ d: 3, i: k, deal: 1, ...(k === 0 ? { early: 1 } : {}) });
    }
    const stories = deal || held !== 3 ? [] : storiesFor({ line: st.storyline, rows: s.rows, own: s.quiet, i, window: rules.window, part: now.parts[3] });
    const big = deal || held !== 3 ? [] : biggestDays({ rows: s.rows, own: s.quiet, i, window: rules.window, part: now.parts[3] });
    const name = deal ? "Deal" : DRIVERS[held].name;
    const decide = deal || held === MIXED || now.l.lead !== held ? [] : peersThatDecide({ rows: s.rows, spy: market, peers: w.peers, flag: s.flag, rel: now.rel, lead: now.l.lead, i, rules });
    const pend = h.pending && !deal ? { d: h.pending.d, run: h.pending.run, since: s.rows[s.from + h.pending.i].t } : null;

    // What its daily swings follow over the past year.
    const v = [0, 0, 0, 0];
    for (let j = Math.max(1, n - rules.shown); j < n; j++) { v[0] += s.market[j] ** 2; v[1] += s.group[j] ** 2; v[s.flag[j] ? 2 : 3] += s.own[j] ** 2; }
    const vs = v.reduce((a, x) => a + x, 0) || 1;

    const shown = days.slice(first), usual = shown.reduce((a, d) => a + Math.abs(d.gap), 0) / shown.length;
    const base = s.from + first, idx = [...new Set([...Array(Math.ceil(shown.length / 4)).keys()].map((k) => k * 4).concat(shown.length - 1))];
    asOf = !asOf || s.rows[i].t > asOf ? s.rows[i].t : asOf;
    const raw = s.est[i];
    out[sym] = {
      name: st.name || null, group: g ? { label: g.label, peers: g.peers, ...(g.fund ? { fund: g.fund } : {}) } : null,
      asOf: s.rows[i].t, price: r2(s.rows[i].c), avg: r2(now.avg), gap: r1(now.gap),
      parts: now.parts.map(r1),
      // From the distance as it is shown, so the page never rounds it twice.
      whole: wholeParts(now.parts, r1(now.gap)),
      held, plain: now.l.lead, label: name, share: Math.round(now.l.share * 100), second: Math.round(now.l.second * 100),
      confidence: deal ? "High" : confidenceOf({ held, plain: now.l.lead, share: now.l.share, second: now.l.second, decides: decide.length }),
      ...(decide.length ? { decide } : {}),
      since: segs[segs.length - 1].early ? null : s.rows[base + segs[segs.length - 1].i].t,
      ...(pend ? { pending: pend } : {}),
      ...(deal ? { deal } : {}), ...(big.length ? { big } : {}), ...(stories.length ? { stories } : {}),
      times: Math.abs(now.gap) >= 1.5 && usual > 0 ? r1(Math.abs(now.gap) / usual) : null,
      moves: v.map((x) => Math.round((x / vs) * 100)),
      est: raw == null ? null : r1((Math.exp(raw) - 1) * 100), typicalEst: typical.get(s.rows[i].t) == null ? null : r1((Math.exp(typical.get(s.rows[i].t)) - 1) * 100),
      last: s.last?.date || null, next: iso(st.next) && iso(st.next) > s.rows[i].t ? iso(st.next) : null,
      ...(fin(st.iv?.now) ? { iv: { now: r1(st.iv.now), usual: r1(st.iv.usual), x: fin(st.iv.usual) && st.iv.usual > 0 ? r2(st.iv.now / st.iv.usual) : null } } : {}),
      line: { t0: base, p: shown.map((_, k) => r2(s.rows[base + k].c)), ai: idx, a: idx.map((k) => r2(shown[k].avg)), segs },
    };
    // Two stocks can miss different days, so each keeps its own dates when they
    // differ from the market's.
    const dates = shown.map((_, k) => s.rows[base + k].t);
    out[sym].line.dates = dates; delete out[sym].line.t0;
    row[sym] = [held, now.l.lead, ...now.parts.map((x) => Math.round(x * 10)), deal ? "d" : ""];
  }
  // One shared date list; a stock's own list stays only where it differs.
  const count = new Map();
  for (const x of Object.values(out)) { const k = x.line.dates.join(); count.set(k, (count.get(k) || 0) + 1); }
  const common = [...count].sort((a, b) => b[1] - a[1])[0][0];
  for (const x of Object.values(out)) if (x.line.dates.join() === common) delete x.line.dates;
  const ivx = median(Object.values(out).map((x) => x.iv?.x));
  const n = DRIVERS.map((_, k) => Object.values(out).filter((x) => (x.deal ? 3 : x.held) === k).length);
  return {
    file: {
      v: STOCK_DRIVERS_VERSION, builtAt, asOf, window: rules.window, hold: rules.hold, dates: common.split(","),
      counts: n, ivTypical: r2(ivx), stillLed: STILL_LED, stocks: out, skipped,
      sources: "Prices: Yahoo. Estimates: Yahoo since Dec 22, 2026; before that DoltHub post-no-preference/earnings (CC BY-SA 4.0).",
    },
    // Each row under its own last session: a peer list can be a day behind.
    days: Object.entries(row).reduce((o, [k, x]) => { (o[out[k].asOf] ||= {})[k] = x; return o; }, {}),
  };
}

// ---- The daily record ------------------------------------------------------------

// One row per stock a session: the label as it was known that evening, never
// rewritten, so it can be held against the Owner's own reads and against later
// moves. A stock whose peers came in a build later is added to its own day.
// Row per stock: [label, leader that day, market, sector, fundamentals,
// re-priced (tenths of a point), "d" for a signed deal].
export function updateDriversLog(prior, days, { keep = DRIVER_RULES.logDays, builtAt = null } = {}) {
  const log = prior && typeof prior === "object" && prior.days && typeof prior.days === "object" ? { ...prior, days: { ...prior.days } } : { v: 1, start: null, days: {} };
  const last = Object.keys(log.days).sort().pop() || null;
  let added = 0;
  for (const d of Object.keys(days || {}).sort()) {
    // Only the newest sessions: nothing is ever filled in for an old gap.
    if (!iso(d) || (last && Date.parse(last) - Date.parse(d) > 5 * DAY)) continue;
    const fresh = Object.entries(days[d]).filter(([k]) => !log.days[d]?.s?.[k]);
    if (!fresh.length) continue;
    log.days[d] = { v: log.days[d]?.v || STOCK_DRIVERS_VERSION, s: { ...log.days[d]?.s, ...Object.fromEntries(fresh) } };
    added += fresh.length;
  }
  if (added) {
    log.start = [log.start, Object.keys(log.days).sort()[0]].filter(Boolean).sort()[0];
    log.updatedAt = builtAt;
    for (const d of Object.keys(log.days).sort().slice(0, -keep)) delete log.days[d];
  }
  return { log, added };
}

// What the record says so far: sessions kept and label changes per stock per
// year (the research expects 4 to 5; far more means the label is too jumpy).
export function driversLogCheck(log) {
  const days = Object.keys(log?.days || {}).sort();
  const by = {};
  for (const d of days) for (const [s, r] of Object.entries(log.days[d].s || {})) (by[s] ||= []).push(r[0]);
  let changes = 0, sessions = 0;
  for (const a of Object.values(by)) for (let i = 1; i < a.length; i++) { sessions++; if (a[i] !== a[i - 1]) changes++; }
  return { start: days[0] || null, sessions: days.length, names: Object.keys(by).length, changes, perYear: sessions >= 20 * 60 ? r1((changes / sessions) * 252) : null };
}
