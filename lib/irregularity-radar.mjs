// Irregularity radar (2026-12-04, owner approved R6 of the ML / pattern-mining
// roadmap): an Owner-only list of what moved oddly in the covered stocks over
// the last five sessions, and whether a news event, a filing or earnings sits
// next to it. Rules only: no AI (the owner declined the Haiku explainer), no
// new fetch, nothing feeds a grade, a pick, a gate or an engine.
//
//   Stock-only shock  the day's return with the market taken out and, apart,
//                     with the stock's sector taken out (both leave the stock
//                     itself out of the average), each over the standard
//                     deviation of its own last 60 sessions; a shock is 4 or
//                     more on one and 3 or more on the other, same sign
//                     (roadmap probe p7's 4 sd; the second bar is 3 because a
//                     small sector with one wild member blunts that measure).
//   Unusual volume    the day's shares traded at 3x or more the 20 sessions
//                     before it (probe p7's 3x).
//   Decoupled pair    two stocks whose returns after the market is taken out
//                     moved together over the 120 sessions before the last
//                     five (correlation 0.5+), and whose beta-hedged gap over
//                     the last five sessions is 3 or more of its own
//                     five-session standard deviations (a stock in at most two
//                     listed pairs).
//   Linked news       Owner news events (news-events.json rows and this run's
//                     read: headlines, SEC 8-K filings, earnings calls) on that
//                     stock from three days before to one day after the move,
//                     and an earnings date in the same window. A row with none
//                     is marked "no news found", the ones worth a look.
//
// The roadmap probe found that a shock does not by itself predict the next 20
// sessions (post-shock drift failed in both halves), so the radar is a
// "look at this" list, not a signal.
//
// Pure: no network, no file access.

export const IRREGULARITY_RADAR_VERSION = 1;
export const IRREGULARITY_RADAR_KEY = "irregularity-radar.json";
export const RADAR_RULES = Object.freeze({
  lookback: 5, zWindow: 60, zMin: 40, shockZ: 4, shockBothZ: 3, volWindow: 20, volRatio: 3,
  pairWindow: 120, pairMinObs: 100, pairCorr: 0.5, pairZ: 3, minSectorPeers: 3,
  newsBeforeDays: 3, newsAfterDays: 1, maxVolume: 25, maxPairs: 15, maxPairsPerStock: 2,
});
export function irregularityRadarEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.IRREGULARITY_RADAR ?? "1").trim()); }

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const dayMs = 86400000;
const dateMs = (d) => Date.parse(String(d).slice(0, 10) + "T12:00:00Z");

function sdOf(xs) {
  const a = xs.filter(fin);
  if (a.length < 2) return null;
  const m = a.reduce((s, x) => s + x, 0) / a.length;
  const v = a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
  return v > 0 ? Math.sqrt(v) : null;
}
function corrBeta(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, x) => s + x, 0) / n, my = ys.reduce((s, y) => s + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  if (!(sxx > 0) || !(syy > 0)) return null;
  return { corr: sxy / Math.sqrt(sxx * syy), beta: sxy / syy };
}

// Clean daily bars (date, close, volume), oldest first.
function clean(bars) {
  const m = new Map();
  for (const b of bars || []) {
    const t = String(b?.t ?? b?.date ?? "").slice(0, 10);
    const c = Number(b?.c ?? b?.close);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || !Number.isFinite(c) || c <= 0) continue;
    const v = Number(b?.v ?? b?.volume);
    m.set(t, { c, v: Number.isFinite(v) && v > 0 ? v : null });
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([t, x]) => ({ t, ...x }));
}

// News near a date for one stock: rows are news-events log rows / current
// events ({ sym, at, seen, type, title, impact, surprise, src }).
function newsNear(newsBySym, sym, date, rules) {
  const at = dateMs(date);
  const lo = at - rules.newsBeforeDays * dayMs, hi = at + rules.newsAfterDays * dayMs;
  const seen = new Set();
  const out = [];
  for (const n of newsBySym.get(sym) || []) {
    const when = String(n.at || n.seen || "").slice(0, 10);
    const ms = dateMs(when);
    if (!fin(ms) || ms < lo || ms > hi) continue;
    const key = String(n.title || "").toLowerCase().slice(0, 80);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ date: when, type: n.type || null, title: String(n.title || "").slice(0, 180), impact: n.impact || null, surprise: fin(n.surprise) ? n.surprise : null, source: n.src?.kind === "filing" ? "SEC filing" : n.src?.kind === "call" ? "Earnings call" : n.src?.publisher || null });
  }
  out.sort((a, b) => Math.abs(dateMs(a.date) - at) - Math.abs(dateMs(b.date) - at));
  return out.slice(0, 3);
}
function earningsNear(earningsBySym, sym, date, rules) {
  const at = dateMs(date);
  for (const d of earningsBySym?.[sym] || []) {
    const ms = dateMs(d);
    if (fin(ms) && ms >= at - rules.newsBeforeDays * dayMs && ms <= at) return String(d).slice(0, 10);
  }
  return null;
}

// barsBySym: { SYM: [{ t, c, v }] } confirmed daily bars (two years is plenty).
// groupOf(sym) -> sector group label; isFund(sym) -> true for ETFs / funds.
// news: [{ sym, at, seen, type, title, impact, surprise, src }].
// earningsBySym: { SYM: ["YYYY-MM-DD", ...] } earnings dates.
export function buildIrregularityRadar({ barsBySym = {}, groupOf = () => null, isFund = () => false, news = [], earningsBySym = {}, builtAtIso = null, rules: given = {} } = {}) {
  const rules = { ...RADAR_RULES, ...given };
  const series = {};
  for (const [sym, bars] of Object.entries(barsBySym || {})) {
    const rows = clean(bars);
    if (rows.length >= rules.zWindow + rules.lookback + 2) series[sym] = rows;
  }
  const syms = Object.keys(series).sort();
  const stocks = syms.filter((s) => !isFund(s));
  // The session calendar: dates most stocks share (a stock's own holiday or
  // a missing bar never makes a session).
  const count = new Map();
  for (const s of stocks) for (const r of series[s]) count.set(r.t, (count.get(r.t) || 0) + 1);
  const need = Math.max(1, Math.floor(stocks.length * 0.5));
  const dates = [...count.entries()].filter(([, n]) => n >= need).map(([t]) => t).sort();
  const keep = Math.max(rules.pairWindow + rules.lookback + 2, rules.zWindow + rules.lookback + 2) + 5;
  const cal = dates.slice(-keep);
  const idx = new Map(cal.map((t, i) => [t, i]));
  const N = cal.length;
  // Returns and volumes on the calendar (null where the stock has no bar or
  // the day before is missing).
  const ret = {}, vol = {}, volAvg = {};
  for (const s of syms) {
    const r = new Array(N).fill(null), v = new Array(N).fill(null);
    const rows = series[s];
    for (let k = 1; k < rows.length; k++) {
      const i = idx.get(rows[k].t);
      if (i == null) continue;
      if (i > 0 && rows[k - 1].t === cal[i - 1]) r[i] = rows[k].c / rows[k - 1].c - 1;
      v[i] = rows[k].v;
    }
    const v0 = idx.get(rows[0].t);
    if (v0 != null) v[v0] = rows[0].v;
    ret[s] = r; vol[s] = v;
    // Average volume of the 20 sessions before each day from the stock's own
    // bars (not the calendar), so one missing bar does not skew it.
    const avg = new Array(N).fill(null);
    for (let k = rules.volWindow; k < rows.length; k++) {
      const i = idx.get(rows[k].t);
      if (i == null) continue;
      const prior = rows.slice(k - rules.volWindow, k).map((x) => x.v).filter(fin);
      if (prior.length >= rules.volWindow * 0.8) avg[i] = prior.reduce((a, x) => a + x, 0) / prior.length;
    }
    volAvg[s] = avg;
  }
  // Market and sector averages that leave the stock out.
  const groups = {};
  for (const s of stocks) { const g = groupOf(s) || "Other"; (groups[g] ||= []).push(s); }
  const mkt = { sum: new Array(N).fill(0), n: new Array(N).fill(0) };
  const sec = {};
  for (const [g, list] of Object.entries(groups)) {
    sec[g] = { sum: new Array(N).fill(0), n: new Array(N).fill(0) };
    for (const s of list) for (let i = 0; i < N; i++) {
      const x = ret[s][i];
      if (!fin(x)) continue;
      sec[g].sum[i] += x; sec[g].n[i]++; mkt.sum[i] += x; mkt.n[i]++;
    }
  }
  const resM = {}, resS = {}, peers = {};
  for (const s of stocks) {
    const g = groupOf(s) || "Other";
    const rm = new Array(N).fill(null), rs = new Array(N).fill(null);
    let minPeers = Infinity;
    for (let i = 0; i < N; i++) {
      const x = ret[s][i];
      if (!fin(x)) continue;
      const mN = mkt.n[i] - 1;
      if (mN >= 5) rm[i] = x - (mkt.sum[i] - x) / mN;
      const sN = sec[g].n[i] - 1;
      if (sN >= rules.minSectorPeers) { rs[i] = x - (sec[g].sum[i] - x) / sN; minPeers = Math.min(minPeers, sN); } else rs[i] = rm[i];
    }
    resM[s] = rm; resS[s] = rs; peers[s] = { group: g, peers: (groups[g]?.length || 1) - 1, sectorUsed: (groups[g]?.length || 1) - 1 >= rules.minSectorPeers };
  }
  const zAt = (res, i) => {
    if (!fin(res[i])) return null;
    const prior = res.slice(Math.max(0, i - rules.zWindow), i).filter(fin);
    if (prior.length < rules.zMin) return null;
    const s = sdOf(prior);
    return s ? res[i] / s : null;
  };
  const newsBySym = new Map();
  for (const n of news || []) { if (!n?.sym) continue; if (!newsBySym.has(n.sym)) newsBySym.set(n.sym, []); newsBySym.get(n.sym).push(n); }
  const link = (sym, date) => {
    const items = newsNear(newsBySym, sym, date, rules);
    const earnings = earningsNear(earningsBySym, sym, date, rules);
    return { news: items, earnings, explained: items.length > 0 || !!earnings };
  };
  const recent = [];
  for (let i = Math.max(1, N - rules.lookback); i < N; i++) recent.push(i);

  // Stock-only shocks.
  const shocks = [];
  for (const s of stocks) for (const i of recent) {
    const zm = zAt(resM[s], i), zs = zAt(resS[s], i);
    if (!fin(zm) || !fin(zs)) continue;
    // 4+ on one measure and 3+ on the other, same sign: a move the market
    // and the sector both fail to explain (a small sector with one wild
    // member can blunt the sector measure, so it need not reach 4 as well).
    const hi = Math.max(Math.abs(zm), Math.abs(zs)), lo = Math.min(Math.abs(zm), Math.abs(zs));
    if (hi < rules.shockZ || lo < rules.shockBothZ || Math.sign(zm) !== Math.sign(zs)) continue;
    const va = volAvg[s][i], vv = vol[s][i];
    shocks.push({ symbol: s, date: cal[i], retPct: r2(ret[s][i] * 100), zMarket: r2(zm), zSector: r2(zs), sector: peers[s].group, sectorUsed: peers[s].sectorUsed, volRatio: fin(vv) && fin(va) && va > 0 ? r2(vv / va) : null, ...link(s, cal[i]) });
  }
  shocks.sort((a, b) => (a.date === b.date ? Math.abs(b.zSector) - Math.abs(a.zSector) : a.date < b.date ? 1 : -1));

  // Unusual volume (funds too: a bond or index fund trading 3x is news).
  const volume = [];
  for (const s of syms) for (const i of recent) {
    const vv = vol[s][i], va = volAvg[s][i];
    if (!fin(vv) || !fin(va) || va <= 0 || vv / va < rules.volRatio) continue;
    const zs = isFund(s) ? null : zAt(resS[s], i);
    volume.push({ symbol: s, date: cal[i], volRatio: r2(vv / va), retPct: fin(ret[s][i]) ? r2(ret[s][i] * 100) : null, zSector: r2(zs), fund: !!isFund(s), ...link(s, cal[i]) });
  }
  volume.sort((a, b) => b.volRatio - a.volRatio);

  // Decoupled pairs: 120 sessions before the last five set the link; the
  // last five sessions are tested against it.
  const pairs = [];
  const w0 = N - rules.lookback - rules.pairWindow, w1 = N - rules.lookback;
  let tested = 0;
  if (w0 >= 1) {
    for (let a = 0; a < stocks.length; a++) for (let b = a + 1; b < stocks.length; b++) {
      // Market-removed returns: two stocks that both just fell with the
      // market have not "decoupled"; only the link beyond the market counts.
      const A = resM[stocks[a]], B = resM[stocks[b]];
      const RA = ret[stocks[a]], RB = ret[stocks[b]];
      const xs = [], ys = [];
      for (let i = w0; i < w1; i++) if (fin(A[i]) && fin(B[i])) { xs.push(A[i]); ys.push(B[i]); }
      if (xs.length < rules.pairMinObs) continue;
      let ok = true;
      for (let i = w1; i < N; i++) if (!fin(A[i]) || !fin(B[i])) ok = false;
      if (!ok) continue;
      const cb = corrBeta(xs, ys);
      if (!cb || cb.corr < rules.pairCorr) continue;
      tested++;
      const gap = xs.map((x, k) => x - cb.beta * ys[k]);
      const s = sdOf(gap);
      if (!s) continue;
      let d5 = 0, legA = 1, legB = 1;
      for (let i = w1; i < N; i++) { d5 += A[i] - cb.beta * B[i]; legA *= 1 + (fin(RA[i]) ? RA[i] : 0); legB *= 1 + (fin(RB[i]) ? RB[i] : 0); }
      const z = d5 / (s * Math.sqrt(N - w1));
      if (Math.abs(z) < rules.pairZ) continue;
      // Read: A ran ahead of (z > 0) or fell behind (z < 0) what B implies.
      const xs20 = [], ys20 = [];
      for (let i = Math.max(1, N - 20); i < N; i++) if (fin(A[i]) && fin(B[i])) { xs20.push(A[i]); ys20.push(B[i]); }
      pairs.push({
        a: stocks[a], b: stocks[b], corr: r2(cb.corr), beta: r2(cb.beta), z: r2(z), corr20: r2(corrBeta(xs20, ys20)?.corr ?? null),
        aPct: r2((legA - 1) * 100), bPct: r2((legB - 1) * 100), gapPct: r2(d5 * 100), read: `${stocks[a]} ${z > 0 ? "ahead of" : "behind"} ${stocks[b]}`, from: cal[w1], to: cal[N - 1],
        aLink: link(stocks[a], cal[N - 1]), bLink: link(stocks[b], cal[N - 1]),
      });
    }
  }
  pairs.sort((x, y) => Math.abs(y.z) - Math.abs(x.z));
  // One stock with a big move of its own breaks every link it has; list it in
  // at most two pairs so the list shows different stories.
  const perSym = new Map();
  const pairsShown = pairs.filter((p) => {
    const na = perSym.get(p.a) || 0, nb = perSym.get(p.b) || 0;
    if (na >= rules.maxPairsPerStock || nb >= rules.maxPairsPerStock) return false;
    perSym.set(p.a, na + 1); perSym.set(p.b, nb + 1);
    return true;
  });

  const unexplained = shocks.filter((r) => !r.explained).length;
  return {
    version: IRREGULARITY_RADAR_VERSION,
    builtAtIso,
    asOf: cal[N - 1] || null,
    window: { from: cal[Math.max(1, N - rules.lookback)] || null, to: cal[N - 1] || null, sessions: rules.lookback },
    rules,
    ruleText: {
      shocks: `The day's return with the market and, apart, the stock's sector taken out (the stock itself left out of both averages; a sector needs ${rules.minSectorPeers} other covered stocks, else the market stands in), each over the standard deviation of its own last ${rules.zWindow} sessions. Listed at ${rules.shockZ} or more on one and ${rules.shockBothZ} or more on the other, same sign.`,
      volume: `Shares traded at ${rules.volRatio}x or more the average of the ${rules.volWindow} sessions before.`,
      pairs: `Two stocks whose returns after the market is taken out had a correlation of ${rules.pairCorr}+ over the ${rules.pairWindow} sessions before the last ${rules.lookback}, and whose beta-hedged gap over the last ${rules.lookback} sessions is ${rules.pairZ}+ of its own ${rules.lookback}-session standard deviations. A stock shows in at most ${rules.maxPairsPerStock} pairs.`,
      news: `News events (headlines, SEC filings, earnings calls) and earnings dates from ${rules.newsBeforeDays} days before to ${rules.newsAfterDays} day after the move. "No news found" means none in the Owner news log, not that none exists.`,
    },
    counts: { stocks: stocks.length, funds: syms.length - stocks.length, shocks: shocks.length, unexplainedShocks: unexplained, volume: volume.length, pairsTested: tested, pairs: pairs.length, pairsShown: Math.min(pairsShown.length, rules.maxPairs) },
    shocks,
    volume: volume.slice(0, rules.maxVolume),
    pairs: pairsShown.slice(0, rules.maxPairs),
    note: "Rules only, no AI. A look-at-this list: the roadmap test found that a shock alone does not predict the next 20 sessions. Nothing here changes a grade, a pick or an engine.",
  };
}
