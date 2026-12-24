// Why it trades here (Owner-only, 2026-12-01).
//
// The Owner asked the Valuation lab for one stock's value "and the reasons
// behind it" under four lenses and found the technical, mechanical and
// narrative answers thin: a site grade number, one P/E percentile, an
// options range, and no news at all on a day the stock moved 7%. The data
// for a real answer was already in the build (the chart, the option
// surface, open interest, signed flow, short interest and short volume,
// tracked funds' 13F changes, insider trades, the AI news read, the
// earnings-call brief, social and search attention, linked prediction
// markets, the umbrella's price-implied odds). It just never reached the
// valuation. This module joins it into one explanation per stock:
//
//   - attribution: how much of the stock's move over a week, a month, three
//     months, since the last report and a year came from the market (beta x
//     SPY), its peer group (the group's move over the market) and the stock
//     itself, plus the same split of its daily variance over the year;
//   - four lenses (fundamental; mechanical, flows and positioning;
//     technical; narrative, news and sentiment), each a list of factors with
//     a plain-words reading, whether it is holding the price up, holding it
//     down or is context, the numbers behind it and where they came from;
//   - per lens, what we could not see for this stock (a missing input or a
//     kind of data the site does not collect), so the holes are visible;
//   - a short "why it trades here" summary built from the strongest factors.
//
// Pure: every input is passed in (no fetch, no AI, no clock but nowMs).
// Display only; nothing here feeds a grade, a gate, a pick, an engine or the
// Track Record.

import { pricedMoveText } from "./news-events.mjs";

export const PRICE_EXPLAIN_VERSION = 1;

const DAY = 86400000;
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (x) => (x == null || x === "" ? null : fin(Number(x)) ? Number(x) : null);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const pct = (x, d = 1) => (fin(x) ? `${x > 0 ? "+" : x < 0 ? "-" : ""}${Math.abs(x).toFixed(d)}%` : "n/a");
const pctAbs = (x, d = 1) => (fin(x) ? `${Math.abs(x).toFixed(d)}%` : "n/a");
const money = (x) => {
  if (!fin(x)) return "n/a";
  const a = Math.abs(x), s = x < 0 ? "-" : "";
  if (a >= 1e12) return `${s}$${(a / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  if (a >= 1000) return `${s}$${Math.round(a).toLocaleString("en-US")}`;
  return `${s}$${a.toFixed(2)}`;
};
const px = (x) => (fin(x) ? `$${x >= 1000 ? Math.round(x).toLocaleString("en-US") : x.toFixed(2)}` : "n/a");
const shares = (x) => (fin(x) ? (Math.abs(x) >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : `${Math.round(x).toLocaleString("en-US")}`) : "n/a");
const day = (t) => (typeof t === "string" ? t.slice(0, 10) : fin(t) ? new Date(t > 1e12 ? t : t * 1000).toISOString().slice(0, 10) : null);
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const pts = (x) => (fin(x) ? `${Math.abs(x).toFixed(1)} point${Math.abs(x).toFixed(1) === "1.0" ? "" : "s"}` : "n/a");
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const joinAnd = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const ordinal = (n) => { const v = Math.round(n); const s = ["th", "st", "nd", "rd"], m = v % 100; return v + (s[(m - 20) % 10] || s[m] || s[0]); };

// ---- Prices and the return split ------------------------------------------

export function closesOf(data) {
  const b = data?._bars;
  let rows = [];
  if (Array.isArray(b) && b.length) rows = b.map((x) => ({ t: day(x?.t), c: num(x?.c) }));
  else if (data?.priceSeries && Array.isArray(data.priceSeries.t) && Array.isArray(data.priceSeries.c)) rows = data.priceSeries.t.map((t, i) => ({ t: day(t), c: num(data.priceSeries.c[i]) }));
  const seen = new Map();
  for (const r of rows) if (r.t && r.c > 0) seen.set(r.t, r.c);
  return [...seen.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([t, c]) => ({ t, c }));
}

function returnsByDate(closes) {
  const out = new Map();
  for (let i = 1; i < closes.length; i++) out.set(closes[i].t, closes[i].c / closes[i - 1].c - 1);
  return out;
}

function ols(y, x) {
  const n = y.length;
  if (n < 20) return null;
  const mx = x.reduce((a, v) => a + v, 0) / n, my = y.reduce((a, v) => a + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  if (!(sxx > 0) || !(syy > 0)) return null;
  const beta = sxy / sxx;
  return { beta, alpha: my - beta * mx, r2: (sxy * sxy) / (sxx * syy), n };
}

// Cumulative return from the close `k` sessions before the last bar to the
// last bar, or from the last close on or before `fromDate`.
function windowReturn(closes, { k = null, fromDate = null, beforeOpen = false } = {}) {
  if (closes.length < 2) return null;
  const end = closes[closes.length - 1].c;
  let start = null;
  if (fromDate) { for (const r of closes) { if (beforeOpen ? r.t >= fromDate : r.t > fromDate) break; start = r.c; } }
  else if (k != null && closes.length > k) start = closes[closes.length - 1 - k].c;
  return start > 0 ? (end / start - 1) * 100 : null;
}

// The market and peer-group fit behind every split on the site: the stock's
// beta to SPY, each peer's own beta, and the stock's load on what its peers
// did beyond the market. Also read by the news priced-in check
// (lib/story-move.mjs), so both say the same thing about one stock.
export function splitFit({ data, spy, peers = [], minPeers = 2, sessions = 250, before = null }) {
  const s = closesOf(data), m = closesOf(spy);
  if (s.length < 40 || m.length < 40) return null;
  const sr = returnsByDate(s), mr = returnsByDate(m);
  const peerCloses = peers.map((p) => closesOf(p.data)).filter((c) => c.length >= 40);
  const peerRets = peerCloses.map(returnsByDate);
  const dates = [...sr.keys()].filter((t) => mr.has(t) && (!before || t < before)).slice(-sessions);
  // Each peer's own market beta, so the group part is the peers' move beyond
  // what the market alone explains (a high-beta group in a rising market is
  // market, not group).
  const peerBetas = peerRets.map((r) => {
    const py = [], px = [];
    for (const t of dates) { const v = r.get(t); if (fin(v)) { py.push(v); px.push(mr.get(t)); } }
    const f = py.length >= 40 ? ols(py, px) : null;
    return f ? f.beta : 1;
  });
  const ys = [], xs = [], gs = [];
  for (const t of dates) {
    const ps = peerRets.map((r, i) => (fin(r.get(t)) ? r.get(t) - peerBetas[i] * mr.get(t) : null)).filter(fin);
    ys.push(sr.get(t)); xs.push(mr.get(t)); gs.push(ps.length >= minPeers ? ps.reduce((a, v) => a + v, 0) / ps.length : 0);
  }
  const fit = ols(ys, xs);
  if (!fit) return null;
  const resid = ys.map((y, i) => y - fit.beta * xs[i]);
  const gfit = peerRets.length >= minPeers ? ols(resid, gs) : null;
  const gamma = gfit ? clamp(gfit.beta, -1, 2.5) : 0;
  // The stock's own daily move, in points: what is left after the market
  // (`marketVolPct`) and after the group too (`ownVolPct`).
  const sd = (a) => { const mu = a.reduce((x, v) => x + v, 0) / a.length; return Math.sqrt(a.reduce((x, v) => x + (v - mu) ** 2, 0) / Math.max(1, a.length - 1)) * 100; };
  return { s, m, peerCloses, peerBetas, fit, gfit, gamma, marketVolPct: sd(resid), ownVolPct: sd(resid.map((v, i) => v - gamma * gs[i])) };
}

// Market (beta x SPY), peer group (the equal-weight group's move over the
// market, times the stock's measured load on it) and stock-specific parts.
export function returnAttribution({ data, spy, peers = [], lastReportDate = null, lastReportSession = null, groupLabel = null }) {
  const f = splitFit({ data, spy, peers });
  if (!f) return null;
  const { s, m, peerCloses, peerBetas, fit, gfit, gamma } = f;
  const groupShare = gfit ? gfit.r2 * (1 - fit.r2) : 0;
  const windows = [];
  const add = (key, label, opts) => {
    const st = windowReturn(s, opts), mk = windowReturn(m, opts);
    if (!fin(st) || !fin(mk)) return;
    const pw = peerCloses.map((c, i) => ({ r: windowReturn(c, opts), b: peerBetas[i] })).filter((x) => fin(x.r));
    const peerAvg = pw.length >= 2 ? pw.reduce((a, x) => a + x.r, 0) / pw.length : null;
    const peerResid = pw.length >= 2 ? pw.reduce((a, x) => a + (x.r - x.b * mk), 0) / pw.length : null;
    const market = fit.beta * mk;
    const group = fin(peerResid) ? gamma * peerResid : 0;
    windows.push({ key, label, stock: r1(st), spy: r1(mk), peers: r1(peerAvg), market: r1(market), group: r1(group), specific: r1(st - market - group) });
  };
  add("1w", "Last week", { k: 5 });
  add("1m", "Last month", { k: 21 });
  add("3m", "Last 3 months", { k: 63 });
  // A before-the-open report reacts on its own date, so start from the close
  // before it; otherwise from the report date's close.
  if (lastReportDate) add("report", `Since the last report (${lastReportDate})`, { fromDate: lastReportDate, beforeOpen: lastReportSession === "AM" });
  if (s.length > 240) add("1y", "Last year", { k: Math.min(250, s.length - 1) });
  return {
    beta: r2(fit.beta), groupLoad: r2(gamma), sessions: fit.n, groupLabel,
    peerCount: peerCloses.length,
    variance: { market: r1(fit.r2 * 100), group: r1(groupShare * 100), specific: r1((1 - fit.r2 - groupShare) * 100) },
    windows,
  };
}

// ---- Factor helpers --------------------------------------------------------

// pull: "up" holds the price up, "down" holds it down, "mixed", "context"
// (explains the level without pushing it either way).
function factor(key, label, pull, text, { evidence = null, source = null, weight = 1 } = {}) {
  return { key, label, pull, text, evidence, source, weight };
}
const PULL_SIGN = { up: 1, down: -1, mixed: 0, context: 0 };

function stanceOf(factors) {
  let up = 0, down = 0;
  for (const f of factors) { if (f.pull === "up") up += f.weight; else if (f.pull === "down") down += f.weight; }
  if (!up && !down) return { stance: "neutral", up, down };
  if (up >= down * 2 && up - down >= 1) return { stance: "supports", up, down };
  if (down >= up * 2 && down - up >= 1) return { stance: "weighs", up, down };
  return { stance: "mixed", up, down };
}
const STANCE_WORD = { supports: "holding the price up", weighs: "holding the price down", mixed: "pulling both ways", neutral: "not pushing either way" };

function signalOf(grade, pillar, key) {
  const list = grade?.pillars?.[pillar]?.signals;
  return Array.isArray(list) ? list.find((s) => s?.key === key) || null : null;
}

// ---- Lenses ----------------------------------------------------------------

function fundamentalLens({ row, lab, umb, def, a, credit = null }) {
  const f = row.facts || {}, st = row.story || {}, an = st.analysts || {}, out = [], blind = [];
  const name = row.name || row.symbol;
  const imp = a?.implied || {};
  const d = def?.inputs || {};
  // 1. What the price assumes.
  if (fin(imp.epsGrowth) && fin(d.epsGrowth)) {
    const gap = imp.epsGrowth - d.epsGrowth;
    const read = gap <= -3
      ? `the market is pricing in ${pts(gap)} a year less earnings growth than analysts expect, so it doubts the estimates or how long the growth lasts`
      : gap >= 3 ? `the market is paying for ${pts(gap)} a year more growth than analysts expect, so it is betting on upside the estimates do not show yet`
        : "that is close to what analysts expect, so the price mostly takes the estimates at face value";
    out.push(factor("implied", "What the price assumes", "context",
      `At ${px(row.spot)} the price works if earnings per share grow about ${pct(imp.epsGrowth)} a year for three years and then sell at ${r1(d.exitPE)}x (${def.sources?.exitPE || "the default exit P/E"}). Our default growth is ${pct(d.epsGrowth)}: ${read}.`,
      { evidence: `implied EPS growth ${pct(imp.epsGrowth)}; default ${pct(d.epsGrowth)} (${def.sources?.epsGrowth || "analysts"}); implied exit P/E ${r1(imp.exitPE)}x`, source: "Valuation lab (earnings path solved for the price)", weight: 1 }));
  }
  // 2. Multiples: own history and peers.
  const mf = st.multiples?.fpe;
  const peerFpe = row.peers?.fpe;
  if (fin(f.forwardPE) && (mf || fin(peerFpe))) {
    const bits = [];
    if (mf && fin(mf.median)) bits.push(`its own median of ${r1(mf.median)}x (${ordinal(mf.pct)} percentile over ${mf.days} saved sessions)`);
    if (fin(peerFpe)) bits.push(`the ${row.peers.label || "peer"} median of ${r1(peerFpe)}x`);
    const vsPeer = fin(peerFpe) ? (f.forwardPE / peerFpe - 1) * 100 : null;
    const pull = fin(vsPeer) && vsPeer <= -15 ? "context" : fin(vsPeer) && vsPeer >= 25 ? "context" : "context";
    out.push(factor("multiple", "Forward P/E vs its history and peers", pull,
      `It trades at ${r1(f.forwardPE)}x the next year's earnings against ${bits.join(" and ")}${fin(vsPeer) ? `: a ${vsPeer < 0 ? `${pctAbs(vsPeer, 0)} discount` : `${pctAbs(vsPeer, 0)} premium`} to peers` : ""}. ${fin(vsPeer) && vsPeer <= -10 ? "A discount this size means the market wants a reason to pay up (see the earnings-quality and estimate lines)." : fin(vsPeer) && vsPeer >= 15 ? "A premium this size has to be earned by faster or steadier growth than the group." : "In line with what the market usually pays."}`,
      { evidence: `fwd P/E ${r1(f.forwardPE)}x; own median ${r1(mf?.median)}x; peers ${r1(peerFpe)}x`, source: "Yahoo forward P/E, saved daily multiples, peer bands" }));
    if (mf && fin(mf.days) && mf.days < 250) blind.push(`Own valuation history is only ${mf.days} saved sessions (since ${mf.from || "recently"}); a desk compares with 5 to 10 years of its own multiples.`);
  }
  // 3. Estimate revisions.
  // Next fiscal year's estimate leads when the site has it (2026-12-22): the
  // price hangs on that year more than on the one already mostly reported.
  const nextRev = fin(an.nextRevision30) || fin(an.nextRevision90);
  if (nextRev || fin(an.revision30) || fin(an.revision90) || fin(an.down30)) {
    const r30 = nextRev ? an.nextRevision30 : an.revision30, r90 = nextRev ? an.nextRevision90 : an.revision90;
    const hasCounts = nextRev ? fin(an.nextDown30) : fin(an.down30);
    const up = (nextRev ? an.nextUp30 : an.up30) || 0, dn = (nextRev ? an.nextDown30 : an.down30) || 0;
    const falling = (fin(r90) && r90 <= -2) || dn >= Math.max(3, up * 2);
    const rising = (fin(r90) && r90 >= 2) || up >= Math.max(3, dn * 2);
    out.push(factor("revisions", "Earnings estimate revisions", falling ? "down" : rising ? "up" : "context",
      `Analysts' EPS estimate for ${nextRev ? "next" : "this"} fiscal year moved ${pct(r30)} in 30 days and ${pct(r90)} in 90${nextRev && fin(an.revision90) ? ` (this year's: ${pct(an.revision90)} in 90)` : ""}${hasCounts ? `, with ${up} raising and ${dn} cutting in the last month` : ""}. ${falling ? "Stocks rarely re-rate while estimates are still being cut: this is weight on the price until the cuts stop." : rising ? "Rising estimates pull the price up even at a flat multiple." : "Estimates are steady, so this is not moving the price."}`,
      { evidence: `${nextRev ? "next FY" : "this FY"} rev 30d ${pct(r30)}, 90d ${pct(r90)}; up ${up} / down ${dn} (30d)`, source: "Yahoo EPS trend and revisions", weight: falling || rising ? 1.5 : 1 }));
  }
  // 4. Growth and our forecast.
  const rq = st.rev?.quarters || [];
  const lastQ = rq.length ? rq[rq.length - 1] : null;
  if (lastQ && fin(lastQ.yoyPct)) {
    const accel = st.rev?.accel;
    const pull = lastQ.yoyPct >= 15 && (!fin(accel) || accel >= -1) ? "up" : lastQ.yoyPct < 3 || (fin(accel) && accel <= -4) ? "down" : "context";
    const fc = st.ourForecast;
    out.push(factor("growth", "Sales growth", pull,
      `Revenue grew ${pctAbs(lastQ.yoyPct)} from a year earlier in the quarter to ${lastQ.date}${fin(accel) ? `, ${accel >= 0 ? "up" : "down"} ${pts(accel)} from ${fin(st.rev?.accelSpan) && st.rev.accelSpan > 1 ? `${st.rev.accelSpan} quarters` : "the quarter"} before` : ""}${fin(an.revGrowthNextY) ? `; analysts expect ${pctAbs(an.revGrowthNextY)} next year` : ""}.${fc && fin(fc.vsStreetRevPct) ? ` Our Earnings Forecast for ${fc.quarterEnd} is ${pct(fc.vsStreetRevPct)} vs the analysts' revenue estimate${Math.abs(fc.vsStreetRevPct) >= 3 ? ", a real gap to watch on the print" : ", close to the street"}.` : ""}`,
      { evidence: `latest q ${pct(lastQ.yoyPct)} y/y; accel ${pct(accel)} pts`, source: "Quarterly revenue (Yahoo), Mingstreet Earnings Forecast" }));
  }
  // 5. Earnings quality: one-off gains, cash conversion, capital spending.
  {
    const ni = st.netIncome?.ttm, rev = st.rev?.ttm, fcf = st.fcf || {};
    const opInc = fin(f.operatingMargin) && fin(rev) ? rev * f.operatingMargin / 100 : null;
    const lines = [];
    let pull = "context", w = 1;
    if (fin(ni) && fin(opInc) && opInc > 0 && ni > opInc * 0.95 && !row.financial) {
      const extra = ni - opInc * 0.83;
      lines.push(`Net income over the last year (${money(ni)}) is above what its ${r1(f.operatingMargin)}% operating margin produces after tax (about ${money(opInc * 0.83)}): about ${money(extra)} more than operations alone explain at a typical tax rate. That gap can be gains on investments, a low tax rate or a one-off tax benefit, or interest income on a large cash pile; check the filing before reading the trailing P/E of ${r1(f.trailingPE)}x as cheap. The forward P/E is the cleaner read.`);
    }
    if (fin(f.capexIntensity) && fin(f.capexIntensityPrior) && f.capexIntensity >= f.capexIntensityPrior + 4) {
      lines.push(`Capital spending is ${pctAbs(f.capexIntensity)} of revenue (${money(f.capexTtm)} over four quarters) against ${pctAbs(f.capexIntensityPrior)} a year earlier${fin(f.ocfTtm) && f.ocfTtm > 0 && fin(f.capexTtm) ? `, using ${Math.round(Math.abs(f.capexTtm) / f.ocfTtm * 100)}% of cash from operations` : ""}. Free cash flow ${fin(fcf.ttm) && fin(fcf.priorTtm) ? (fcf.ttm < fcf.priorTtm ? "fell" : "still rose") + " to" : "is"} ${money(fcf.ttm)} (${pctAbs(fcf.marginTtm)} of revenue). Until that spending shows a return, a cash-flow value comes out low, and the market may be holding the multiple back for the same reason.`);
      pull = "down"; w = 1.5;
    } else if (fin(fcf.conversion) && fcf.conversion < 0.6 && fin(ni) && ni > 0) {
      lines.push(`Only ${Math.round(fcf.conversion * 100)}% of net income became free cash flow over the last year, so earnings overstate the cash the owners get.`);
      pull = "down";
    } else if (fin(fcf.conversion) && fcf.conversion >= 1.1) {
      lines.push(`Free cash flow is ${fcf.conversion.toFixed(1)}x net income: the business turns its earnings into cash, which supports the multiple.`);
      pull = "up";
    }
    if (lines.length) out.push(factor("quality", "Earnings quality and cash", pull, lines.join(" "),
      { evidence: `net income ${money(ni)}; op margin ${r1(f.operatingMargin)}%; FCF ${money(fcf.ttm)} (${r1(fcf.marginTtm)}% of revenue); capex ${r1(f.capexIntensity)}% of revenue vs ${r1(f.capexIntensityPrior)}%`, source: "Quarterly cash flow and income (Yahoo)", weight: w }));
    if (lines.length && /operations alone explain/.test(lines[0])) blind.push("The one-off gains are estimated from the gap between net income and operating income; the site does not read the filed non-operating line items (SEC XBRL tags such as OtherNonoperatingIncomeExpense) to name them.");
  }
  // 6. The print record and the reaction.
  const bt = st.beats || {};
  if (fin(bt.n) && bt.n > 0) {
    const last = (bt.last || [])[bt.last.length - 1];
    const missLast = last && fin(last.surprisePct) && last.surprisePct < 0;
    out.push(factor("beats", "Earnings record", missLast ? "down" : bt.beat >= 3 ? "up" : "context",
      `It beat the EPS estimate in ${bt.beat} of the last ${bt.n} quarters${bt.longRun ? ` (${bt.longRun.beat} of ${bt.longRun.n} since ${String(bt.longRun.since).slice(0, 4)})` : ""}${last ? `; the latest, for ${last.date}, came in ${pct(last.surprisePct)} against the estimate` : ""}.${missLast ? " A miss on the most recent report resets trust in the estimates even with a good record." : ""}`,
      { evidence: `beats ${bt.beat}/${bt.n}; avg surprise ${pct(bt.avgSurprise)}`, source: "Earnings history (Yahoo, Nasdaq)" }));
  }
  // 7. The street.
  const sr = row.street || {};
  if (fin(sr.mean) && sr.mean > 0) {
    const up = (sr.mean / row.spot - 1) * 100;
    const ra = f.analystRevisions || null;
    out.push(factor("street", "Analysts' targets", "context",
      `${fin(sr.n) ? `${sr.n} analysts` : "Analysts"} have a mean target of ${px(sr.mean)} (${pct(up)} from the price)${fin(sr.low) && fin(sr.high) ? `, ranging ${px(sr.low)} to ${px(sr.high)}` : ""}.${Math.abs(up) >= 20 ? ` A gap that wide says the market does not believe the street's path; targets usually follow the price, not the other way round.` : ""}`,
      { evidence: `mean ${px(sr.mean)}; rating ${sr.rating || "n/a"}`, source: "Yahoo analyst targets" }));
  }
  // 8. Balance sheet and capital return.
  {
    const net = fin(f.cash) && fin(f.debt) ? f.cash - f.debt : null;
    const cap = st.capital || {};
    const bits = [];
    if (fin(net)) bits.push(`${net >= 0 ? "net cash" : "net debt"} of ${money(Math.abs(net))}${fin(f.marketCap) ? ` (${pctAbs(Math.abs(net) / f.marketCap * 100)} of market value)` : ""}`);
    if (fin(cap.shareholderYield)) bits.push(`buybacks and dividends returning ${pctAbs(cap.shareholderYield, 2)} of market value a year`);
    if (bits.length) {
      const strong = fin(net) && net > 0;
      const heavy = fin(net) && fin(f.marketCap) && net < 0 && -net / f.marketCap > 0.3;
      out.push(factor("balance", "Balance sheet and capital return", heavy ? "down" : strong && fin(cap.shareholderYield) && cap.shareholderYield >= 2 ? "up" : "context",
        `It has ${bits.join(", and ")}. ${heavy ? "Debt this large makes the equity sensitive to rates and credit." : strong ? "The balance sheet is not a concern for the price." : ""}`.trim(),
        { evidence: `cash ${money(f.cash)}; debt ${money(f.debt)}`, source: "Yahoo balance sheet" }));
    }
  }
  // 8b. Company credit (slot for the per-company bond spread and rating feed,
  // 2026-12-01; filled when the build passes `credit`). Shape:
  // { rating, outlook, spreadBp, spreadChg30dBp, spreadPctile, asOf, source }.
  if (credit && (fin(credit.spreadBp) || credit.rating)) {
    const chg = num(credit.spreadChg30dBp), sp = num(credit.spreadBp);
    const widening = fin(chg) && chg >= 50, tight = fin(chg) && chg <= -25;
    out.push(factor("credit", "Its bonds: spread and rating", widening ? "down" : tight ? "up" : "context",
      `${credit.rating ? `Rated ${credit.rating}${credit.outlook ? ` (outlook ${credit.outlook})` : ""}. ` : ""}${fin(sp) ? `Its bonds pay ${Math.round(sp)} basis points over Treasuries${fin(chg) ? `, ${chg >= 0 ? "up" : "down"} ${Math.abs(Math.round(chg))} in 30 days` : ""}${fin(num(credit.spreadPctile)) ? ` (${ordinal(credit.spreadPctile)} percentile of its own history)` : ""}. ` : ""}${widening ? "Bond investors are demanding fast-rising pay to lend to it: credit usually sees trouble before the stock, so this is weight on the price." : tight ? "Lenders are getting more comfortable, which supports the equity." : "Credit is steady, so it is not moving the stock."}`,
      { evidence: credit.asOf ? `as of ${day(credit.asOf)}` : null, source: credit.source || "Company bond spreads and ratings", weight: widening ? 1.5 : 1 }));
  } else blind.push("No company bond spread or credit rating yet (being added): a fast-widening spread is an early distress signal the equity read misses.");
  // 9. The umbrella's price-implied worry.
  if (umb && fin(umb.today)) {
    const worst = (umb.factors || []).filter((x) => x.applies && x.implied && fin(x.implied.pct)).sort((x, y) => y.implied.pct - x.implied.pct)[0];
    const big = (umb.bridge || []).slice().sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))[0];
    const txt = [];
    txt.push(`Weighting six worries (rates, financing, policy, legal, demand, a Taiwan tail) by our odds gives ${px(umb.today)} against a clean ${px(umb.clean)}.`);
    if (worst) {
      const ours = worst.odds?.worse;
      txt.push(`On its own the price fits about a ${Math.round(worst.implied.pct)}% chance of "${String(worst.states?.find((x) => x.id === "worse")?.label || "the worse case").toLowerCase()}" (${worst.label.toLowerCase()}); our rules put it at ${fin(ours) ? Math.round(ours) : "?"}%.${fin(ours) && worst.implied.pct > ours + 20 ? " The market is more worried than our rules: that worry is the main thing holding the price below the clean value." : ""}`);
    } else if (umb.together?.why === "above") txt.push("Even with every worry cleared our value is below the price, so these worries are not what holds it down: the price is paying for more than the model's inputs hold (faster growth, a higher multiple for longer).");
    else if (umb.together?.why === "below") txt.push("Even with every worry coming true our value is above the price: the market is pricing a risk the six factors do not cover.");
    else if (umb.together?.note) txt.push(umb.together.note);
    if (umb.together?.why === "ok" && fin(umb.together.pct)) txt.push(`All six together: the price fits about a ${Math.round(umb.together.pct)}% chance of each going wrong; our rules average ${fin(umb.oursAvgWorse) ? Math.round(umb.oursAvgWorse) : "?"}%.`);
    out.push(factor("worry", "The worry priced in", worst && fin(worst.odds?.worse) && worst.implied.pct > worst.odds.worse + 20 ? "down" : "context", txt.join(" "),
      { evidence: big && fin(big.delta) ? `largest bridge: ${big.label} ${big.delta >= 0 ? "+" : ""}${r2(big.delta)}/share` : null, source: "Valuation umbrella (rule-set odds)", weight: 1.5 }));
  }
  // 10. Our value.
  if (a?.result && fin(a.result.value)) {
    const g = a.result.gapPct;
    out.push(factor("value", "Our modeled value", "context",
      `The eight-method blend at default inputs is ${px(a.result.value)}, ${pct(g)} from the price${fin(umb?.today) ? `; ${px(umb.today)} after the umbrella's odds` : ""}. ${Math.abs(g) < 10 ? "Close enough that valuation alone does not explain much of where it trades." : g > 0 ? "The model sees more value than the price: the gap is what the other lenses have to explain." : "The price is above what the reported numbers support: the gap is paid for by something the model does not hold (growth beyond the estimates, momentum, scarcity)."}`,
      { evidence: Object.entries(a.result.methods || {}).filter(([, m]) => fin(m?.value)).map(([k, m]) => `${k} ${px(m.value)}`).join("; "), source: "Valuation lab" }));
  }
  if (!row.story?.ourForecast) blind.push("No Mingstreet Earnings Forecast for the next quarter to set against the street.");
  blind.push("No segment profit split (for example cloud vs ads): SEC filings give segment revenue on the site, not segment operating income.");
  blind.push("No management guidance numbers: the call brief says raised / held / cut, not the figures.");
  return { factors: out, blind };
}

function mechanicalLens({ row, data, grade, attr, crowd, f13, gex, insiders, ats }) {
  const out = [], blind = [];
  const f = data?.fundamentals || {};
  // 1. How much of the stock is the market.
  if (attr?.variance) {
    const v = attr.variance;
    out.push(factor("variance", "How much of its move is the market", "context",
      `Over the last ${attr.sessions} sessions, about ${Math.round(v.market)}% of its daily moves came from the S&P 500 (beta ${attr.beta}), ${Math.round(v.group)}% from its ${attr.groupLabel || "peer group"} moving as a block, and ${Math.round(v.specific)}% were its own. ${v.market >= 50 ? "It trades mostly as part of the market: index and factor flows set much of the price." : v.specific >= 55 ? "It mostly trades on its own story: company news and positioning matter more than the index." : ""}`.trim(),
      { evidence: `beta ${attr.beta}; group load ${attr.groupLoad}; ${attr.peerCount} peers`, source: "Daily closes (Yahoo), regression on SPY and the peer group" }));
  }
  // 2. The option surface.
  const iv = num(data?.ivRank?.iv), ivPct = num(data?.ivRank?.pctile), rv = num(data?.technicals?.volRegime?.rv30), sz = num(data?.ivSurface?.skewZ), sk = num(data?.ivSurface?.skew25), tz = num(data?.ivSurface?.termZ);
  if (fin(iv)) {
    const bits = [`Options price about ${pctAbs(iv * 100, 0)} a year of movement ${fin(ivPct) ? ` (${ordinal(ivPct)} percentile of its own history)` : ""}`];
    if (fin(rv)) bits.push(iv < rv * 0.9 ? `below the ${pctAbs(rv * 100, 0)} it has actually moved over 30 days, so options are not charging extra for the risk` : iv > rv * 1.2 ? `above the ${pctAbs(rv * 100, 0)} it has actually moved, so buyers are paying up for protection or for a coming event` : `close to the ${pctAbs(rv * 100, 0)} it has actually moved`);
    let pull = "context", w = 1;
    let skewTxt = "";
    if (fin(sz)) {
      if (sz >= 1.5) { skewTxt = ` Downside puts cost unusually more than calls (skew ${sz.toFixed(1)} standard deviations above its norm): holders are paying up for protection, a sign of nervous ownership.`; pull = "down"; }
      else if (sz <= -1.5) { skewTxt = ` Calls are unusually rich against puts (skew ${Math.abs(sz).toFixed(1)} standard deviations below its norm): traders are chasing upside.`; pull = "up"; }
      else skewTxt = " Put and call pricing is normal for this stock.";
    }
    const termTxt = fin(tz) && tz >= 1.5 ? " Near-dated options cost more than later ones, so the market sees an event soon." : "";
    out.push(factor("options", "What options are pricing", pull, `${bits.join(", ")}.${skewTxt}${termTxt}`,
      { evidence: `IV ${pctAbs(iv * 100, 0)}${fin(ivPct) ? ` (${ordinal(ivPct)} pct)` : ""}; RV30 ${fin(rv) ? pctAbs(rv * 100, 0) : "n/a"}; 25-delta skew ${fin(sk) ? sk.toFixed(3) : "n/a"} (z ${fin(sz) ? sz.toFixed(1) : "n/a"})`, source: "Option chains (Yahoo), IV history", weight: w }));
  } else blind.push("No implied-volatility read for this stock this build.");
  // 3. Open interest and the walls.
  const oi = data?.oiTrackerRow;
  if (oi && (oi.callWall || oi.putWall)) {
    const spot = num(row.spot) || num(oi.spot);
    const cw = oi.callWall, pw = oi.putWall;
    const exp = (w) => (w?.expSec ? new Date(w.expSec * 1000).toISOString().slice(0, 10) : null);
    const bits = [];
    if (cw && spot) bits.push(`the biggest call open interest within 10% of the price sits at ${px(cw.strike)} (${pct((cw.strike / spot - 1) * 100)} away, ${shares(cw.oi)} contracts, expiring ${exp(cw)})`);
    if (pw && spot) bits.push(`the biggest put open interest within 10% at ${px(pw.strike)} (${pct((pw.strike / spot - 1) * 100)}, ${shares(pw.oi)} contracts)`);
    const near = cw && spot && Math.abs(cw.strike / spot - 1) <= 0.03;
    const cp = num(oi.cpRatio);
    const cpTxt = fin(cp) && cp > 0 ? (cp >= 1.05 ? ` Call open interest is ${r1(cp)}x put open interest.` : cp <= 0.95 ? ` Put open interest is ${r1(1 / cp)}x call open interest.` : " Calls and puts are about even in open interest.") : "";
    out.push(factor("oi", "Open interest and the strike walls", "context",
      `In the next two weekly expiries and the next monthly, ${bits.join(" and ")}. Large strikes can act as magnets or brakes into expiry if dealers are hedging them, but open interest alone does not show which side dealers are on.${near ? " The call wall is within 3% of the price, so watch that strike until the expiry passes." : ""}${cpTxt}${fin(oi.score) && oi.score >= 3 ? ` The gamma-squeeze score is ${oi.score} of 5, so a break above the wall could accelerate as dealers buy back hedges.` : ""}`,
      { evidence: `call wall ${px(cw?.strike)}, put wall ${px(pw?.strike)}, C/P ${oi.cpRatio}; scanned ${day(oi.scannedAt) || "n/a"}`, source: "OI tracker (twice a day)" }));
  } else blind.push("No open-interest snapshot for this stock in the last scan.");
  if (gex && fin(gex.net)) {
    const spotG = num(row.spot);
    const flip = num(gex.flip);
    const neg = gex.net < 0;
    out.push(factor("gamma", "Option gamma (open-interest proxy)", "context",
      `Summing gamma over the saved chain with the usual convention (dealers long calls, short puts), net gamma is ${neg ? "negative" : "positive"} at about ${money(Math.abs(gex.net))} per 1% move${fin(flip) && spotG ? `, with the flip near ${px(flip)} (${pct((flip / spotG - 1) * 100)} from the price)` : ""}. ${neg ? "If that convention holds, hedging adds to moves rather than damping them." : "If that convention holds, hedging tends to damp moves."} It is a proxy from open interest, not dealers' real positions.`,
      { evidence: `net ${money(gex.net)}; flip ${fin(flip) ? px(flip) : "n/a"}; call wall ${px(gex.callWall?.strike)}; put wall ${px(gex.putWall?.strike)}`, source: "Saved option chains, lib/gex.mjs (same model as the Options walls page)" }));
  } else blind.push("No gamma estimate for this stock this build (no usable saved chain).");
  // 4. Signed options flow.
  const sf = data?.signedFlow;
  // Since build 53 the side is every trade's in each flagged hour (`src`).
  const every = sf?.src === "trades";
  if (sf && (sf.bullUsd || sf.bearUsd)) {
    const bal = num(sf.balance);
    // Same floor as the grade's vote (lib/flow-direction.mjs VOTE_MIN_*).
    const big = (num(sf.contracts) || 0) >= 3 && (num(sf.bullUsd) || 0) + (num(sf.bearUsd) || 0) >= 1e6;
    const pull = !big ? "context" : fin(bal) && bal >= 0.3 ? "up" : fin(bal) && bal <= -0.4 ? "down" : "context";
    out.push(factor("flow", "Unusual options flow (7 days)", pull,
      `Flagged trades over the last seven days were ${money(sf.bullUsd)} of bullish delta (calls bought, puts sold) against ${money(sf.bearUsd)} bearish across ${sf.contracts || "?"} contracts${every ? ", counting every single trade in each flagged hour and leaving out spreads and trades tied to stock" : ""}${sf.opened ? `, ${sf.opened} confirmed as new positions by the next day's open interest` : ""}. ${pull === "up" ? "Big option buyers lean long." : pull === "down" ? "Big option buyers lean short or are hedging." : !big ? "Too few or too small to count as a lean." : "No clear lean from the large prints."}`,
      { evidence: `balance ${fin(bal) ? bal.toFixed(2) : "n/a"}; flagged prints ${sf.n ?? "n/a"}${sf.unread ? `; ${sf.unread} not read yet` : ""}`, source: every ? "Hourly unusual-flow scan, trades from Alpaca" : "Hourly unusual-flow scan" }));
  } else if (sf?.unread > 0) blind.push("Flagged option prints are still waiting for their trades, so the week's option flow has no direction yet.");
  else if (sf?.even > 0) blind.push("Option prints were flagged in the last seven days, but none had a clear side: buying and selling were nearly balanced, or most of the trades were spreads.");
  else blind.push("No unusual option prints flagged in the last seven days.");
  // 5. Short interest, short volume, borrow.
  {
    const si = f.shortInterest || null;
    const siPct = num(si?.percentFloat) ?? num(f.shortPercentOfFloat);
    const dtc = num(si?.daysToCover) ?? num(f.shortRatio);
    const ch = num(si?.changePct) ?? (num(f.sharesShort) && num(f.sharesShortPriorMonth) ? (f.sharesShort / f.sharesShortPriorMonth - 1) * 100 : null);
    const bits = [];
    if (fin(siPct)) bits.push(`${pctAbs(siPct)} of the float is sold short${fin(dtc) ? ` (${r1(dtc)} days of volume to cover)` : ""}${fin(ch) ? `, ${ch >= 0 ? "up" : "down"} ${pctAbs(Math.abs(ch), 0)} on the prior report` : ""}`);
    if (crowd && fin(crowd.shortPct)) bits.push(`short sales were ${pctAbs(crowd.shortPct)} of reported volume on ${crowd.shortDate || "the last day"} vs a 20-day average of ${pctAbs(crowd.shortAvg20Pct)} (40% to 50% is normal, mostly market makers, so this is not a bet against the stock on its own)`);
    if (crowd && fin(crowd.borrowFeePct)) bits.push(`borrowing the shares costs ${pctAbs(crowd.borrowFeePct, 2)} a year`);
    if (bits.length) {
      const building = fin(ch) && ch >= 5 && fin(siPct) && siPct >= 3, heavy = fin(siPct) && siPct >= 10;
      out.push(factor("short", "Short sellers", building ? "down" : heavy && fin(ch) && ch <= -5 ? "up" : "context",
        `${bits.join("; ")}. ${heavy ? "That is a crowded short: good news can force covering." : fin(siPct) && siPct < 3 ? "Shorts are a small part of the stock, so they are not what sets the price." : ""}${building ? " Shorts are adding, a vote against the price." : ""}`.trim(),
        { evidence: `SI ${fin(siPct) ? r1(siPct) : "n/a"}% float; settle ${si?.settlementDate || f.dateShortInterest || "n/a"}; short vol z ${crowd && fin(crowd.shortZ20) ? crowd.shortZ20 : "n/a"}`, source: "FINRA short interest and daily short volume" }));
    }
    if (!(crowd && fin(crowd.borrowFeePct))) blind.push("No borrow fee for this stock (the free borrow source covers few names).");
  }
  // 6. Funds: 13F changes.
  if (f13) {
    const rows = [];
    for (const [firm, p] of Object.entries(f13.perFirm || {})) {
      for (const side of ["topBought", "topSold"]) for (const x of p?.[side] || []) if (x?.ticker === row.symbol && fin(x.shareChange)) rows.push({ firm, change: x.shareChange, value: x.valueChange, isNew: !!x.isNew, isExit: !!x.isExit });
    }
    if (rows.length) {
      const spot13 = num(row.spot);
      for (const x of rows) x.flow = fin(spot13) ? x.change * spot13 : null;
      rows.sort((x, y) => Math.abs(y.change) - Math.abs(x.change));
      const net = rows.reduce((s, x) => s + (x.flow || 0), 0);
      const buyers = rows.filter((x) => x.change > 0), sellers = rows.filter((x) => x.change < 0);
      const lead = rows.slice(0, 4).map((x) => `${x.firm} ${x.change > 0 ? "+" : ""}${shares(x.change)} shares${x.isNew ? " (new)" : x.isExit ? " (exit)" : ""}`).join(", ");
      out.push(factor("f13", `Tracked funds in ${f13.period || "the last quarter"}`, "context",
        `Among the big moves of the ${Object.values(f13.perFirm || {}).filter(Boolean).length} tracked hedge funds, ${buyers.length} added shares and ${sellers.length} cut${fin(spot13) ? `, a net ${money(net)} at today's price` : ""}: ${lead}. 13F filings show positions at the quarter end (${f13.periodEndIso || "n/a"}), filed up to 45 days later, and only each fund's 20 biggest buys and 20 biggest sells are kept, so this is who was building or cutting then, not today.`,
        { evidence: `${rows.length} firm moves in the top-20 lists`, source: "SEC 13F (tracked managers)" }));
    } else blind.push("None of the 14 tracked funds had it among their 20 biggest buys or sells last quarter; the site does not hold whole-market institutional ownership changes.");
  }
  // 7. Insiders.
  if (insiders) {
    const tx = (insiders.transactions || []).filter((t) => t?.symbol === row.symbol && t.openMarket);
    if (tx.length) {
      const buys = tx.filter((t) => t.direction === "buy"), sells = tx.filter((t) => t.direction === "sell");
      const bv = buys.reduce((s, t) => s + (num(t.value) || 0), 0), sv = sells.reduce((s, t) => s + (num(t.value) || 0), 0);
      out.push(factor("insiders", "Insider trades (60 days)", buys.length >= 2 && bv > sv ? "up" : "context",
        `Open-market insider trades: ${buys.length ? `${plural(buys.length, "buy", "buys")} (${money(bv)})` : "no buys"} and ${sells.length ? `${plural(sells.length, "sale", "sales")} (${money(sv)})` : "no sales"} in the last ${insiders.lookbackDays || 60} days. ${buys.length >= 2 && bv > sv ? "Insiders buying with their own money is one of the few signals with a long record." : sells.length && !buys.length ? "Insider sales are usually planned diversification and say little on their own." : ""}`.trim(),
        { evidence: tx.slice(0, 3).map((t) => `${t.ownerName} ${t.direction} ${money(t.value)} ${t.transactionDate}`).join("; "), source: "SEC Form 4" }));
    }
  }
  // 8. 24-hour tokenized trading.
  if (crowd && fin(crowd.perpFundingAnnualPct)) {
    out.push(factor("perp", "Around-the-clock trading", "context",
      `Its 24-hour perpetual contract last traded ${pct(crowd.perpVsClosePct, 2)} from the close, and ${crowd.perpFundingAnnualPct >= 0 ? "longs pay" : "shorts pay"} ${pctAbs(Math.abs(crowd.perpFundingAnnualPct))} a year in funding, ${crowd.perpFundingAnnualPct >= 15 ? "a sign of crowded leveraged longs" : crowd.perpFundingAnnualPct <= -15 ? "a sign of crowded leveraged shorts" : "a normal level"}.`,
      { evidence: `funding ${r1(crowd.perpFundingAnnualPct)}%/yr; OI ${money(crowd.perpOiUsd)}`, source: "Perp venues (crowd page)" }));
  }
  blind.push("No ETF creation and redemption flows: passive and sector-fund buying or selling is not measured.");
  // 9. Dark-pool share of volume (FINRA's weekly ATS report, a few weeks late).
  if (ats && fin(num(ats.darkPoolPct))) {
    out.push(factor("ats", "Dark-pool share of volume", "context",
      `Dark pools handled ${pctAbs(ats.darkPoolPct)} of its volume in the week of ${ats.weekStartDate}${fin(num(ats.priorDarkPoolPct)) ? `, against ${pctAbs(ats.priorDarkPoolPct)} the week before` : ""}. Funds use them to trade size quietly. The report says how much traded there, not whether it was buying or selling.`,
      { evidence: `ATS ${shares(ats.atsVolume)} shares; published ${ats.publishedDate || "n/a"}`, source: "FINRA weekly ATS report" }));
  } else blind.push("No dark-pool share for this stock in the latest FINRA weekly report.");
  blind.push("No single block trades: FINRA publishes weekly dark-pool totals, not the trades or their direction.");
  blind.push("No buyback execution pace: the site knows last year's buyback dollars, not how much is being bought now.");
  return { factors: out, blind };
}

function technicalLens({ row, data, grade, attr }) {
  const out = [], blind = [];
  const t = data?.technicals || {}, f = data?.fundamentals || {};
  const spot = num(row.spot) || num(t.asOfClose);
  const sma = t.sma || {};
  // 1. Trend.
  const levels = [["20-day", sma.sma20], ["50-day", sma.sma50], ["100-day", sma.sma100], ["200-day", sma.sma200]].filter(([, v]) => fin(v));
  if (spot && levels.length) {
    const above = levels.filter(([, v]) => spot > v).map(([k]) => k), below = levels.filter(([, v]) => spot <= v).map(([k]) => k);
    const longUp = fin(sma.sma50) && fin(sma.sma200) && sma.sma50 > sma.sma200;
    const pull = above.length === levels.length ? "up" : below.length === levels.length ? "down" : below.includes("200-day") && below.includes("50-day") ? "down" : above.includes("200-day") && above.includes("50-day") ? "up" : "mixed";
    out.push(factor("trend", "Trend", pull,
      `At ${px(spot)} it is ${above.length ? `above its ${joinAnd(above)} average${above.length > 1 ? "s" : ""}` : ""}${above.length && below.length ? " but " : ""}${below.length ? `below its ${joinAnd(below)} average${below.length > 1 ? "s" : ""}` : ""}; the 50-day is ${longUp ? "above" : "below"} the 200-day. ${pull === "down" ? "Trend followers are sellers or out until the longer averages are reclaimed; those averages are where rallies tend to meet supply." : pull === "up" ? "Trend followers own it, which keeps dips bought." : "The short-term bounce has not yet turned the longer trend."}`,
      { evidence: levels.map(([k, v]) => `${k} ${px(v)}`).join("; "), source: "Daily bars (Yahoo)", weight: 1.25 }));
  }
  // 2. Where it sits in its year.
  const hi = num(f.fiftyTwoWeekHigh), lo = num(f.fiftyTwoWeekLow);
  if (spot && fin(hi) && fin(lo) && hi > lo) {
    const offHi = (spot / hi - 1) * 100, offLo = (spot / lo - 1) * 100, pos = (spot - lo) / (hi - lo) * 100;
    out.push(factor("range52", "52-week range", offHi <= -20 ? "down" : offHi >= -5 ? "up" : "context",
      `It is ${pctAbs(offHi)} below its 52-week high of ${px(hi)} and ${pctAbs(offLo)} above the low of ${px(lo)} (${Math.round(pos)}% of the way up the range). ${offHi <= -20 ? "A drawdown of this size leaves many holders under water above the price, which is supply on rallies." : offHi >= -5 ? "Near the high, few holders are under water, so there is little overhead supply." : ""}`.trim(),
      { evidence: `high ${px(hi)}; low ${px(lo)}`, source: "Yahoo 52-week range" }));
  }
  // 3. Support and resistance.
  // The prior 20/100-day range (today's possibly partial bar left out), as
  // the grade reads it; the full range only when the prior one is missing.
  const sr = t.srPrior || t.sr || {};
  if (spot && (fin(sr.r20) || fin(sr.s20))) {
    const res = [sr.r20, sr.r50, sr.r100, sr.r200].filter((v) => fin(v) && v > spot).sort((a, b) => a - b)[0];
    const sup = [sr.s20, sr.s50, sr.s100, sr.s200].filter((v) => fin(v) && v < spot).sort((a, b) => b - a)[0];
    out.push(factor("levels", "Support and resistance", fin(res) && (res / spot - 1) < 0.03 ? "down" : "context",
      `The nearest resistance is ${fin(res) ? `${px(res)} (${pct((res / spot - 1) * 100)})` : "above the year's range"} and the nearest support ${fin(sup) ? `${px(sup)} (${pct((sup / spot - 1) * 100)})` : "below the year's range"}. Those are the prior highs and lows where buyers and sellers last showed up.`,
      { evidence: [["20d", sr.s20, sr.r20], ["100d", sr.s100, sr.r100], ["200d", sr.s200, sr.r200]].filter(([, lo, hi]) => fin(lo) && fin(hi)).map(([k, lo, hi]) => `${k} ${px(lo)}-${px(hi)}`).join("; ") || null, source: "Daily bars (Yahoo)" }));
  }
  // 4. Momentum.
  if (fin(t.rsi)) {
    const rsi = t.rsi, h = num(t.macd?.hist);
    const pull = rsi >= 70 || rsi <= 30 ? "context" : fin(h) && h > 0 && rsi >= 50 ? "up" : fin(h) && h < 0 && rsi < 50 ? "down" : "context";
    out.push(factor("momentum", "Momentum", pull,
      `RSI is ${r1(rsi)}${fin(t.rsi5d) ? ` (a 5-day RSI of ${r1(t.rsi5d)})` : ""}${fin(h) ? ` and the MACD histogram is ${h > 0 ? "positive (momentum turning up)" : "negative (momentum still down)"}` : ""}. ${rsi >= 70 ? "Overbought: stretched, though strong trends can stay overbought for weeks." : rsi <= 30 ? "Oversold: stretched, though falling stocks can stay oversold." : "Not stretched either way."}`,
      { evidence: `RSI ${r1(rsi)}; MACD hist ${fin(h) ? h.toFixed(2) : "n/a"}`, source: "Daily bars" }));
  }
  // 5. Volatility and the last session.
  const vr = t.volRegime || {}, vol = t.volume || {};
  if (fin(vr.rv30) || fin(vol.rvol)) {
    const bits = [];
    if (fin(vr.rv30)) bits.push(`It has moved about ${pctAbs(vr.rv30 * 100, 0)} a year over the last 30 days${fin(vr.rv30Pctile) ? ` (${ordinal(vr.rv30Pctile)} percentile of the past year)` : ""}`);
    if (fin(vol.priceMove1dPct)) bits.push(`the last session was ${pct(vol.priceMove1dPct)} on ${fin(vol.rvol) ? `${r1(vol.rvol)}x normal volume` : "normal volume"}${vol.conviction ? ` (${vol.conviction} conviction)` : ""}`);
    out.push(factor("vol", "Volatility and volume", "context",
      `${bits.join("; ")}. ${fin(vr.rv30Pctile) && vr.rv30Pctile >= 85 ? "Moves this large for this stock can lead volatility-targeting funds to hold less of it." : ""}`.trim(),
      { evidence: `RV30 ${fin(vr.rv30) ? pctAbs(vr.rv30 * 100, 0) : "n/a"}; rvol ${r1(vol.rvol)}`, source: "Daily bars" }));
  }
  // 6. Relative strength.
  const w1m = attr?.windows?.find((w) => w.key === "1m"), w3m = attr?.windows?.find((w) => w.key === "3m");
  if (w1m && w3m) {
    const rel = w3m.stock - w3m.spy;
    out.push(factor("relative", "Relative strength", rel <= -5 ? "down" : rel >= 5 ? "up" : "context",
      `Over three months it is ${pct(w3m.stock)} against ${pct(w3m.spy)} for the S&P 500${fin(w3m.peers) ? ` and ${pct(w3m.peers)} for its peers` : ""}; over one month ${pct(w1m.stock)} vs ${pct(w1m.spy)}. ${rel <= -5 ? "A laggard against the market." : rel >= 5 ? "A leader against the market." : "In step with the market."}`,
      { evidence: `3m vs SPY ${pct(rel)}`, source: "Daily closes" }));
  }
  // 7. The entry read the grade carries.
  const tm = grade?.timing?.[grade?.side || "call"] || grade?.timing?.call;
  if (tm?.headline) out.push(factor("timing", "Entry timing read", "context", `The site's entry-timing read says: ${clip(tm.headline, 220)}`, { evidence: `state ${tm.state}`, source: "Grade entry timing" }));
  blind.push("No intraday volume profile or anchored VWAP from the last report: the levels are from daily closes and ranges.");
  return { factors: out, blind };
}

const ROLE_WORDS = { borrower: "borrows to build", power: "sells the power", supplier: "sells the chips and gear", spender: "pays for the build-out from its own cash", user: "uses what is built" };

function narrativeLens({ row, data, grade, callBrief, odds, umbRow, aiStage, newsVol, newsEventsOn = true, nowMs }) {
  const out = [], blind = [];
  const news = data?.news || null;
  // 1. The news read.
  if (news?.paragraph && news.fallback) {
    blind.push("No real news read this build: no readable headlines reached the AI read, so the site wrote a stand-in from sector and macro data. It is not shown here.");
  } else if (news?.paragraph) {
    const heads = Array.isArray(news.headlines) ? news.headlines : [];
    const pubs = [...new Set(heads.map((h) => h?.publisher).filter(Boolean))];
    const ageH = news.builtAt ? (nowMs - Date.parse(news.builtAt)) / 3600000 : null;
    const sent = String(news.sentiment || "").toLowerCase();
    out.push(factor("news", "What the news says", sent === "bullish" ? "up" : sent === "bearish" ? "down" : "context",
      `${clip(news.paragraph, 700)}${news.stale ? " (an earlier read carried forward: the latest build could not reach the news)" : ""}`,
      { evidence: `${heads.length} headlines, ${pubs.length ? pubs.join(", ") : "no publisher"}; sentiment ${sent || "n/a"}${fin(ageH) ? `; read ${ageH < 1 ? "under an hour" : `${Math.round(ageH)} hours`} ago` : ""}`, source: "AI news read on the build's headlines (no extra AI call)", weight: sent === "bullish" || sent === "bearish" ? 1.25 : 1 }));
    if (pubs.length <= 1) blind.push(`News comes from ${pubs.length ? pubs[0] : "one feed"} only this build: the wider news search (GDELT) has returned nothing from the build machines since late November, so breadth and tone across outlets are not measured.`);
  } else blind.push("No news read for this stock this build.");
  // 2. Labeled events.
  const ev = Array.isArray(row.news) ? row.news : [];
  if (ev.length) {
    const top = ev.slice(0, 3).map((n) => `${n.label || n.type} (${String(n.at || "").slice(0, 10)}): ${clip(n.detail || n.title, 140)}${n.priced?.state ? `; priced in: ${n.priced.state}${pricedMoveText(n.priced) ? ` (stock ${pricedMoveText(n.priced)} since)` : ""}` : ""}`);
    out.push(factor("events", "Events the rules call high impact", "context", top.join(" | "), { evidence: plural(ev.length, "event", "events"), source: "News event labels (rules)" }));
  } else if (newsEventsOn) out.push(factor("events", "Events the rules call high impact", "context", "None in force: no labeled event (guidance, deal, regulator, lawsuit, leadership) the rules rate high impact since the last report.", { source: "News event labels (rules)" }));
  else blind.push("News event labels are switched off this build (NEWS_EVENTS), so high-impact events are not read.");
  // 3. The last report and its reaction.
  const evs = Array.isArray(data?.earningsHx?.events) ? data.earningsHx.events.filter((e) => e?.date && fin(num(e.movePct))) : [];
  const last = evs.length ? evs[evs.length - 1] : null;
  if (last) {
    const mv = num(last.movePct) * 100, gap = num(last.gapPct);
    const since = fin(num(last.closeBefore)) && row.spot ? (row.spot / last.closeBefore - 1) * 100 : null;
    out.push(factor("report", "The last report and how it was taken", mv <= -5 && fin(since) && since < 0 ? "down" : mv >= 5 && fin(since) && since > 0 ? "up" : "context",
      `On ${last.date} it reported EPS of ${last.epsActual ?? "n/a"} against ${last.epsEstimate ?? "n/a"} expected (${pct(num(last.surprisePct))})${last.revenueActual ? ` on ${money(last.revenueActual)} of revenue` : ""}${last.guidance ? `, guidance ${last.guidance}` : ""}. The stock ${mv >= 0 ? "rose" : "fell"} ${pctAbs(mv)} on the day${fin(gap) ? ` (gapped ${pct(gap * 100)} at the open)` : ""}${fin(num(last.impliedMovePct)) ? ` against ${pctAbs(num(last.impliedMovePct) * 100)} options had priced` : ""}${fin(since) ? `, and it is ${pct(since)} from the close before the report` : ""}.${fin(since) && mv <= -5 && since < -3 ? " The market has not forgiven the report yet; the reaction is still in the price." : fin(since) && mv <= -5 && since >= 0 ? " The report's drop has been fully recovered." : ""}`,
      { evidence: `move ${pct(mv)}; since ${pct(since)}; next report ${data?.earningsHx?.next?.date || "n/a"}`, source: "Earnings history and daily bars", weight: Math.abs(mv) >= 5 ? 1.25 : 1 }));
  }
  // 4. The earnings call.
  if (callBrief?.headline) {
    const tone = callBrief.mgmtTone ? `management sounded ${callBrief.mgmtTone}` : "";
    const atone = callBrief.analystTone ? `analysts were ${callBrief.analystTone}` : "";
    out.push(factor("call", "The earnings call", /cautious|defensive|negative/i.test(callBrief.mgmtTone || "") ? "down" : /confident|optimistic|upbeat|positive/i.test(callBrief.mgmtTone || "") ? "up" : "context",
      `${callBrief.quarter || "The latest"} call (${callBrief.callDate || "n/a"}): "${clip(callBrief.headline, 200)}". ${[tone, atone].filter(Boolean).join("; ")}${tone || atone ? "." : ""}`,
      { evidence: callBrief.source || null, source: "Earnings-call brief (transcript)" }));
  } else blind.push("No earnings-call brief for this stock yet.");
  // 5. The market's stories.
  const sn = signalOf(grade, "narrative", "sectorNarrative");
  const storyBits = [];
  if (sn?.available && sn.value) storyBits.push(`It sits on the ${sn.score > 0 ? "long" : "short"} side of an active market story: "${sn.value}".`);
  const role = umbRow?.umbrella?.exposure?.financing?.role;
  if (aiStage?.label && role) storyBits.push(`In the AI build-out (our read: "${aiStage.label}") this company ${ROLE_WORDS[role] || `has the role "${role}"`}: when that story wobbles, the stock trades with the whole group.`);
  if (storyBits.length) out.push(factor("story", "Market stories it is part of", sn?.score > 0 ? "up" : sn?.score < 0 ? "down" : "context", storyBits.join(" "), { source: "Narratives tracker, Booms & busts" }));
  // 6. Crowd: social, Reddit, Wikipedia.
  {
    const so = data?.social, bits = [];
    if (so && fin(num(so.msgCount24h))) bits.push(`StockTwits: ${so.msgCount24h} of the newest 30 posts were within 24 hours, ${Math.round(so.bullishPct || 0)}% bullish and ${Math.round(so.bearishPct || 0)}% bearish${so.trend ? ` (${so.trend})` : ""}`);
    const cr = umbRow?._crowd || null;
    if (cr && fin(cr.redditMentions)) bits.push(`Reddit: rank ${cr.redditRank ?? "n/a"} with ${cr.redditMentions} mentions (${r1(cr.redditVsAvg7)}x its 7-day average)`);
    if (cr && fin(cr.wikiRatio30)) bits.push(`Wikipedia views at ${r1(cr.wikiRatio30)}x their 30-day average`);
    if (bits.length) {
      const net = so ? (so.bullishPct || 0) - (so.bearishPct || 0) : 0;
      const hot = cr && ((fin(cr.redditVsAvg7) && cr.redditVsAvg7 >= 2) || (fin(cr.wikiRatio30) && cr.wikiRatio30 >= 2));
      out.push(factor("crowd", "Retail attention and mood", net >= 35 && hot ? "up" : net <= -35 ? "down" : "context",
        `${bits.join("; ")}. ${hot ? "Attention is well above normal: retail flow can move the price on top of the fundamentals." : "Attention is near normal, so retail is not driving it."}`,
        { evidence: so?.sources ? Object.keys(so.sources).join(", ") : null, source: "StockTwits, Reddit, Wikipedia pageviews" }));
    }
  }
  // 7. Prediction markets.
  if (odds?.contracts?.length) {
    const list = odds.contracts.slice(0, 3).map((c) => `"${clip(c.title, 110)}" at ${c.p}%${fin(c.ch7) ? ` (${c.ch7 >= 0 ? "+" : ""}${c.ch7} pts in 7 days)` : ""}`);
    out.push(factor("odds", "Prediction markets that name it", "context", `Linked traded odds: ${list.join("; ")}. These are bets people pay for, so a fast move in them is often news before the headline.`, { source: "Kalshi / Polymarket (linked lines)" }));
  }
  // 8. Rating changes.
  const ra = data?.fundamentals?.analystRevisions;
  if (ra?.latest) {
    out.push(factor("ratings", "Analyst rating changes (90 days)", (ra.net ?? 0) < 0 ? "down" : (ra.net ?? 0) > 0 ? "up" : "context",
      `${plural(ra.upgrades ?? 0, "upgrade", "upgrades")} and ${plural(ra.downgrades ?? 0, "downgrade", "downgrades")} in ${ra.windowDays || 90} days; the latest: ${ra.latest.firm} ${ra.latest.action === "down" ? "cut" : ra.latest.action === "up" ? "raised" : "changed"} it ${ra.latest.fromGrade ? `from ${ra.latest.fromGrade} ` : ""}to ${ra.latest.toGrade || "n/a"} on ${ra.latest.date}.`,
      { source: "Yahoo upgrades and downgrades" }));
  }
  // 9. Policy and legal lines from the umbrella.
  const why = umbRow?.umbrella?.why || {};
  const pl = [...(why.policy || []), ...(why.legal || [])].filter((x) => typeof x === "string" && !/^Watch:/.test(x)).slice(0, 2);
  if (pl.length) out.push(factor("policy", "Policy and legal", "context", pl.join(" "), { source: "Federal Register, SEC filings, labeled news" }));
  blind.push("No sell-side research text: the site sees target and rating changes, not the reasons analysts give.");
  if (newsVol && (fin(num(newsVol.ratio)) || fin(num(newsVol.vol24)))) {
    const ratio = num(newsVol.ratio), ntn = num(newsVol.ntn);
    out.push(factor("newsvol", "How much it is in the news", "context",
      `${fin(num(newsVol.vol24)) ? `${plural(newsVol.vol24, "story", "stories")} in the last 24 hours` : "Coverage"}${fin(num(newsVol.base)) && newsVol.base > 0 ? ` against about ${r1(newsVol.base)} a day the week before` : ""}${fin(ratio) ? ` (${r1(ratio)}x its normal)` : ""}. ${fin(ratio) && ratio >= 2 ? `A spike in coverage${fin(ntn) ? `, with the wording ${ntn > 0 ? "more positive" : ntn < 0 ? "more negative" : "no different"} than usual` : ""}; spikes often come with a repricing.` : fin(ratio) ? "Coverage is near its usual level." : "Too little stored history yet to compare with its normal."}`,
      { evidence: `ratio ${fin(ratio) ? r1(ratio) : "n/a"}; source ${newsVol.src === "gdelt" ? "GDELT" : newsVol.src === "alpaca" ? "Alpaca story counts" : "our own headline counts"}`, source: "Headline counts (Yahoo and Google News RSS), Alpaca news or GDELT" }));
  } else blind.push("Not enough stored headlines yet to compare its news volume with its own normal.");
  return { factors: out, blind };
}

// ---- The summary -------------------------------------------------------------

function summaryLines({ row, attr, lenses, a, umb }) {
  const out = [];
  const name = row.name || row.symbol;
  const rep = attr?.windows?.find((w) => w.key === "report") || attr?.windows?.find((w) => w.key === "3m");
  if (rep) {
    const parts = [`the market ${pct(rep.market)}`, `its ${attr.groupLabel || "peer group"} ${pct(rep.group)}`, `not explained by market or group ${pct(rep.specific)}`];
    const biggest = [["market", rep.market], ["group", rep.group], ["specific", rep.specific]].sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))[0][0];
    out.push(`${rep.label}: ${row.symbol} is ${pct(rep.stock)}. Split: ${parts.join(", ")}. ${biggest === "specific" ? "Most of it is not explained by the market or the group: company news, flows, other factor moves and noise." : biggest === "market" ? "Most of it is the market moving." : "Most of it is the whole group moving."}`);
  }
  const imp = lenses.fundamental.factors.find((x) => x.key === "implied");
  if (imp) out.push(imp.text);
  for (const key of ["fundamental", "mechanical", "technical", "narrative"]) {
    const L = lenses[key];
    const top = L.factors.filter((x) => x.pull === "up" || x.pull === "down").sort((x, y) => y.weight - x.weight)[0];
    if (top) out.push(`${L.label}: ${STANCE_WORD[L.stance]}. Strongest: ${top.label.toLowerCase()} (${top.pull === "up" ? "holding it up" : "holding it down"}).`);
  }
  return out;
}

// Inputs one lens expects and whether this stock had them, for the
// coverage count and the site-wide holes table.
function coverage({ row, data, grade, attr, crowd, f13Hit, callBrief, odds, credit = null, gex = null, ats = null, newsVol = null, newsEventsOn = true }) {
  const f = data?.fundamentals || {};
  const has = (x) => !!x;
  return {
    fundamental: {
      "Analyst estimates and revisions": has(fin(row.story?.analysts?.revision30) || fin(row.story?.analysts?.epsThisY)),
      "Quarterly cash flow and capex": has(fin(row.facts?.capexIntensity)),
      "Own multiple history (1 year+)": has(row.story?.multiples?.fpe?.days >= 250),
      "Peer multiples": has(fin(row.peers?.fpe)),
      "Our Earnings Forecast": has(row.story?.ourForecast),
      "Analyst targets": has(fin(row.street?.mean)),
      "Umbrella odds": has(row.umbrella && !row.umbrella.error),
      "Company bond spread and rating": has(credit && (fin(credit.spreadBp) || credit.rating)),
    },
    mechanical: {
      "Return split (market / group / own)": has(attr?.variance),
      "Implied volatility and skew": has(fin(num(data?.ivRank?.iv)) && fin(num(data?.ivSurface?.skewZ))),
      "Open-interest walls": has(data?.oiTrackerRow?.callWall || data?.oiTrackerRow?.putWall),
      "Option gamma estimate": has(gex && fin(gex.net)),
      "Signed options flow": has(data?.signedFlow && data.signedFlow.n !== 0),
      "Short interest (current)": has(fin(num(f.shortInterest?.percentFloat) ?? num(f.shortPercentOfFloat))),
      "Daily short volume": has(crowd && fin(crowd.shortPct)),
      "Borrow fee": has(crowd && fin(crowd.borrowFeePct)),
      "Dark-pool share of volume": has(ats && fin(num(ats.darkPoolPct))),
      "13F fund moves": has(f13Hit),
    },
    technical: {
      "Moving averages": has(fin(num(data?.technicals?.sma?.sma200))),
      "Support and resistance": has(fin(num(data?.technicals?.sr?.r20))),
      "Momentum (RSI, MACD)": has(fin(num(data?.technicals?.rsi))),
      "Realized volatility": has(fin(num(data?.technicals?.volRegime?.rv30))),
      "Relative strength": has(attr?.windows?.length),
    },
    narrative: {
      "News read": has(data?.news?.paragraph && !data.news.fallback),
      "More than one news source": has(new Set((data?.news?.headlines || []).map((h) => h?.publisher).filter(Boolean)).size >= 2),
      "News event labels": has(newsEventsOn),
      "News volume vs its normal": has(newsVol && fin(num(newsVol.ratio))),
      "Earnings-call brief": has(callBrief?.headline),
      "Social sentiment": has(fin(num(data?.social?.msgCount24h))),
      "Reddit / Wikipedia attention": has(crowd && (fin(crowd.redditMentions) || fin(crowd.wikiRatio30))),
      "Linked prediction markets": has(odds?.contracts?.length),
    },
  };
}

const LENS_LABEL = { fundamental: "Fundamental", mechanical: "Mechanical, flows and positioning", technical: "Technical", narrative: "Narrative, news and sentiment" };

// One stock's explanation. `lab` is valuationLabFactory(), `U` the umbrella
// factory over it (may be null).
export function buildPriceExplain({ row, lab, U = null, data, spy, peers = [], grade = null, crowd = null, odds = null, callBrief = null, f13 = null, aiStage = null, credit = null, gex = null, ats = null, newsVol = null, newsEventsOn = true, nowMs = Date.now() }) {
  if (!row || !lab || !data) return null;
  // A street target filled from the Webull backup never reaches this text
  // (the MCP strips Webull values and returns the breakdown as written), so
  // the whole breakdown, value included, is built as if there were none.
  const streetDropped = row.street?.source === "webull-backup";
  if (streetDropped) row = { ...row, street: null };
  const def = lab.defaults(row);
  const a = lab.analyze(row, def.inputs);
  let umb = null;
  try { umb = U && row.umbrella && !row.umbrella.error ? U.evaluate(row, def.inputs) : null; } catch { umb = null; }
  if (umb) {
    // The single-worry price check the page shows (U.evaluate already
    // carries it on each factor as `implied`).
    umb.together = umb.together || null;
  }
  const evs = Array.isArray(data?.earningsHx?.events) ? data.earningsHx.events.filter((e) => e?.date && e.date <= new Date(nowMs).toISOString().slice(0, 10) && e.epsActual != null) : [];
  const lastReportDate = evs.length ? evs[evs.length - 1].date : null;
  const lastReportSession = evs.length ? evs[evs.length - 1].session || null : null;
  const attr = returnAttribution({ data, spy, peers, lastReportDate, lastReportSession, groupLabel: row.peers?.label || null });
  const umbRow = { ...row, _crowd: crowd };
  const f13Rows = f13 ? Object.values(f13.perFirm || {}).some((p) => [...(p?.topBought || []), ...(p?.topSold || [])].some((x) => x?.ticker === row.symbol)) : false;
  const lenses = {
    fundamental: fundamentalLens({ row, lab, umb, def, a, credit }),
    mechanical: mechanicalLens({ row, data, grade, attr, crowd, f13, gex, insiders: f13?.insiderTransactions || null, ats }),
    technical: technicalLens({ row, data, grade, attr }),
    narrative: narrativeLens({ row, data, grade, callBrief, odds, umbRow, aiStage, newsVol, newsEventsOn, nowMs }),
  };
  if (streetDropped) lenses.fundamental.blind.push("The analyst target for this stock came from the backup feed, so it is left out here; the lab's headline value above still counts it, so the two values can differ.");
  const cov = coverage({ row, data, grade, attr, crowd, f13Hit: f13Rows, callBrief, odds, credit, gex, ats, newsVol, newsEventsOn });
  for (const k of Object.keys(lenses)) {
    const L = lenses[k];
    const s = stanceOf(L.factors);
    L.label = LENS_LABEL[k];
    L.stance = s.stance;
    const c = cov[k], have = Object.values(c).filter(Boolean).length, of = Object.keys(c).length;
    L.coverage = { have, of, missing: Object.keys(c).filter((x) => !c[x]) };
  }
  const out = {
    v: PRICE_EXPLAIN_VERSION,
    price: row.spot,
    summary: [],
    attribution: attr,
    lenses,
  };
  out.summary = summaryLines({ row, attr, lenses, a, umb });
  return out;
}

// Site-wide: how many covered stocks had each input, so the holes show as
// counts, not anecdotes.
export function explainHoles(rows) {
  const counts = {};
  let n = 0;
  for (const r of Object.values(rows || {})) {
    const ex = r?.explain;
    if (!ex?.lenses) continue;
    n++;
    for (const [k, L] of Object.entries(ex.lenses)) {
      counts[k] ||= {};
      for (const miss of L.coverage?.missing || []) counts[k][miss] = (counts[k][miss] || 0) + 1;
    }
  }
  return { names: n, missing: counts, notCollected: NOT_COLLECTED };
}

// Data a desk would use that the site does not collect at all, with a free
// source that could fill it. Kept here so the page, the MCP and the write-up
// read one list.
export const NOT_COLLECTED = Object.freeze([
  { lens: "fundamental", what: "Named one-off items (gains on investments, impairments, tax charges)", why: "Separates operating earnings from noise, such as a year lifted by gains on a stake in another company.", free: "SEC XBRL company facts (OtherNonoperatingIncomeExpense, EquitySecuritiesFvNiGainLoss, IncomeTaxExpenseBenefit), already fetched for capex" },
  { lens: "fundamental", what: "Segment operating income", why: "Shows which business earns the money (cloud vs ads, data center vs gaming).", free: "The 10-Q / 10-K XBRL instance documents (segment members; the companyfacts API drops them), which the build already parses for revenue segments" },
  { lens: "fundamental", what: "Depreciation and maintenance capex", why: "Needed to tell growth spending from the cost of standing still in a DCF.", free: "SEC XBRL DepreciationDepletionAndAmortization; Yahoo cash-flow statement" },
  { lens: "fundamental", what: "Guidance figures", why: "The call brief records raised / held / cut, not the numbers the company gave.", free: "8-K Item 2.02 press releases (EX-99.1) on EDGAR, already in the filing feed" },
  { lens: "fundamental", what: "Multi-year own valuation history", why: "Own-multiple bands start 2026-10-16; desks use 5-10 years.", free: "Rebuild from SEC quarterly EPS and revenue plus the stored daily closes" },
  { lens: "mechanical", what: "ETF creation and redemption flows", why: "Passive and sector-fund buying is often the marginal buyer of mega-caps.", free: "Issuer daily shares-outstanding files (SPDR, iShares, Invesco) for SPY, QQQ, XLK, SMH" },
  { lens: "mechanical", what: "Borrow fee and availability for most names", why: "Cost and crowding of shorts.", free: "iBorrowDesk (Interactive Brokers data) per symbol, free" },
  { lens: "mechanical", what: "Index additions and deletions", why: "Forced buying or selling when a stock joins or leaves an index (the rebalance dates are already on the Calendar).", free: "S&P and Nasdaq index announcements (press releases)" },
  { lens: "mechanical", what: "Buyback execution pace", why: "Whether the company is in the market now.", free: "10-Q Item 2 monthly repurchase tables (EDGAR)" },
  { lens: "mechanical", what: "Planned (10b5-1) insider sales flagged apart", why: "Separates scheduled sales from discretionary ones.", free: "Form 4 checkbox for 10b5-1 plans (since 2023), in the filings the site already reads" },
  { lens: "technical", what: "Intraday volume profile and anchored VWAP", why: "Where most shares changed hands since a key event.", free: "Yahoo 5-minute bars (the site already pulls intraday series for some views)" },
  { lens: "narrative", what: "News breadth across outlets", why: "GDELT has returned nothing to the build machines since late November; the site counts its own Yahoo and Google News RSS headlines instead, which caps what a busy stock shows.", free: "GDELT via a different host or its BigQuery public set; more RSS feeds per ticker" },
  { lens: "narrative", what: "Sell-side reasons behind rating changes", why: "Targets move with the price; the reasons are the narrative.", free: "Press coverage of upgrades (Yahoo / Benzinga headlines in the RSS already read)" },
  { lens: "narrative", what: "Search interest per stock", why: "Retail attention beyond StockTwits and Reddit (search interest is collected by theme, not per stock).", free: "Google Trends per ticker (the theme collector's source), Wikipedia page views (have)" },
]);
