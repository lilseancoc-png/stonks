// Company profit without the gains on stakes in other companies (2027-01-20).
//
// Amazon, Alphabet, Nvidia and Microsoft own pieces of private and newly
// public companies (Anthropic, SpaceX, OpenAI and others). When the price of
// one of those pieces changes, accounting rules put the change into the
// owner's profit. In the June 2026 quarter that added $99.0 billion before
// tax to Alphabet's profit, $6.26 of its $9.11 a share, and Amazon's earnings
// "grew" 242% while its operating income grew 43%. A year later the same
// quarter will look like a collapse. Neither says anything about the business.
//
// So the reads that score growth, the earnings surprise and the trailing P/E
// use profit WITHOUT that one filed line, after tax:
//   - Top Picks: the EPS growth, Earnings surprise, P/E and (when there is no
//     guidance) estimate votes, the sector's middle P/E, the trajectory arrow;
//   - Stock Picks' and Sector Rotation's P/E, margin and estimate checks;
//   - the Fundamentals engine's rank (EPS growth, beats and misses);
//   - the AI grader's and the news judgment's fact lines, which show both;
//   - the market stories' earnings check (a beat or a miss of a linked name);
//   - the Factor lab's margin and the Valuation lab's trailing profit figures.
// The stock page shows both numbers. Not changed: return on equity, the PEG
// (the data vendor's own five-year forward figure), the P/E bands and the
// fundamentals history file, which keep what was filed, the Unified Signal's
// earnings line, which compares a surprise with the stock's own past ones, and
// the Earnings engine, which trades the price gap.
//
// Only these four companies. A gap between profit and operating income is
// common (26% of S&P 500 stock-months have one of 25+ points) and usually has
// another cause, so nothing is stripped by formula from any other stock.
//
// Where the numbers come from: FILED below holds nine quarters typed in from
// each company's own earnings release. A newer quarter is read from the same
// line in the company's SEC filing (three small downloads a company), and only
// after that line reproduces the typed quarters, so a changed tag or a stock
// split stops the read instead of feeding it wrong numbers. On report day the
// filing can lag the release: until it is in, the gain in the new quarter is
// unknown, so its growth, surprise and P/E score nothing.
//
// PROFIT_WITHOUT_STAKE_GAINS=0 (Owner Settings) puts the reported figures back
// everywhere.
//
// Pure. No network (the caller passes the filing rows in), no AI.

export const STAKE_GAINS_VERSION = "2027-01-20-profit-without-stake-gains";

const DAY = 86400000;
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const ms = (d) => Date.parse(String(d || "").slice(0, 10) + "T00:00:00Z");
const daysBetween = (a, b) => (ms(b) - ms(a)) / DAY;
const r4 = (x) => (fin(x) ? Math.round(x * 1e4) / 1e4 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

export const stakeGainsEnabled = (env = process.env) => !["0", "off", "false", "no"].includes(String(env.PROFIT_WITHOUT_STAKE_GAINS ?? "").trim().toLowerCase());

// The tax on a gain. Alphabet prints it: $21.9B on $99.0B (22.1%), $8.2B on
// $36.9B (22.2%), $0.48B on $2.3B (21.0%). Nvidia's own adjustment runs 21%.
export const STAKE_TAX = 0.22;
// A gain under this share of the quarter's EPS is too small to tell which
// basis a data vendor's "actual" is on, unless it is the filed EPS to the cent.
const SMALL_SHARE = 0.03;

// The one line each company files. `tag` is its name in the SEC's data.
export const STAKE_COMPANIES = Object.freeze({
  AMZN: Object.freeze({ cik: "0001018724", tag: "OtherNonoperatingIncomeExpense", line: "Other income (expense), net" }),
  GOOGL: Object.freeze({ cik: "0001652044", tag: "EquitySecuritiesFvNiGainLoss", line: "Gain (loss) on equity securities, net" }),
  NVDA: Object.freeze({ cik: "0001045810", tag: "GainLossOnInvestments", line: "Gains from equity securities, net" }),
  // Microsoft's line also holds its net interest, which is small ($38 million
  // in all in the September 2026 quarter), and its share of OpenAI's results.
  MSFT: Object.freeze({ cik: "0000789019", tag: "NonoperatingIncomeExpense", line: "Other income (expense), net" }),
});
export const STAKE_SYMBOLS = Object.freeze(Object.keys(STAKE_COMPANIES));

// [quarter end, the line in $ millions, diluted EPS as reported, diluted
// shares in millions], from the companies' earnings releases (read 2026-12-23):
//   AMZN  ir.aboutamazon.com, "Amazon.com Announces ... Results"
//   GOOGL abc.xyz/investor, "Alphabet Announces ... Results" and the 10-Q
//   NVDA  nvidianews.nvidia.com, the GAAP to non-GAAP table
//   MSFT  microsoft.com/investor, the income statements
export const FILED = Object.freeze({
  AMZN: [
    ["2024-09-30", -27, 1.43, 10735], ["2024-12-31", 468, 1.86, 10771], ["2025-03-31", 2749, 1.59, 10793],
    ["2025-06-30", 1117, 1.68, 10806], ["2025-09-30", 10186, 1.95, 10845], ["2025-12-31", 1177, 1.95, 10863],
    ["2026-03-31", 15647, 2.78, 10874], ["2026-06-30", 53415, 5.75, 10903], ["2026-09-30", -703, 1.89, 10929],
  ],
  GOOGL: [
    ["2024-09-30", 1821, 2.12, 12419], ["2024-12-31", 364, 2.15, 12348], ["2025-03-31", 9758, 2.81, 12291],
    ["2025-06-30", 1286, 2.31, 12198], ["2025-09-30", 10734, 2.87, 12203], ["2025-12-31", 2302, 2.82, 12228],
    ["2026-03-31", 36915, 5.11, 12238], ["2026-06-30", 99031, 9.11, 12309], ["2026-09-30", -8664, 2.12, 12368],
  ],
  NVDA: [
    ["2024-10-27", 37, 0.78, 24774], ["2025-01-26", 727, 0.89, 24706], ["2025-04-27", -175, 0.76, 24611],
    ["2025-07-27", 2247, 1.08, 24532], ["2025-10-26", 1354, 1.3, 24483], ["2026-01-25", 5491, 1.76, 24432],
    ["2026-04-26", 15936, 2.39, 24391], ["2026-07-26", 7771, 2.46, 24285], ["2026-10-25", 1767, 2.7, 24186],
  ],
  MSFT: [
    ["2024-09-30", -283, 3.3, 7470], ["2024-12-31", -2288, 3.23, 7468], ["2025-03-31", -623, 3.46, 7461],
    ["2025-06-30", -1707, 3.65, 7461], ["2025-09-30", -3660, 3.72, 7466], ["2025-12-31", 9971, 5.16, 7460],
    ["2026-03-31", 942, 4.27, 7445], ["2026-06-30", 3444, 4.81, 7443], ["2026-09-30", 38, 4.92, 7446],
  ],
});

// One quarter as an object: `gain` in dollars after tax, `per` the same a
// share, `core` the EPS without it.
function rowOf([end, gainM, eps, sharesM]) {
  const after = gainM * 1e6 * (1 - STAKE_TAX), per = after / (sharesM * 1e6);
  return { end, pretax: gainM * 1e6, gain: after, eps, per, core: eps - per };
}
// Typed quarters plus the newer ones read from filings, oldest first.
export function filedRows(sym, extra = []) {
  const base = FILED[sym];
  if (!base) return [];
  const last = base[base.length - 1][0];
  const more = (Array.isArray(extra) ? extra : []).filter((r) => Array.isArray(r) && r[0] > last && r.slice(1, 4).every(fin) && r[3] > 0);
  return [...base, ...more].map(rowOf).sort((a, b) => (a.end < b.end ? -1 : 1));
}

// ---- reading a newer quarter from the filing ---------------------------------

// SEC rows for one line ({ start, end, val, filed }) as one value a quarter.
// A quarter with no three-month figure of its own (the fourth, and every
// quarter of a cash-flow line) is the longer period less the one before it.
// `averages` (share counts) are never subtracted: the longer period stands in.
export function quarterValues(facts, { averages = false } = {}) {
  const spans = new Map();
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!f?.start || !f?.end || f.val == null || !fin(Number(f.val))) continue;
    const days = daysBetween(f.start, f.end), key = `${f.start}|${f.end}`, old = spans.get(key);
    if (!(days >= 80 && days <= 380)) continue;
    if (!old || String(f.filed || "") > old.filed) spans.set(key, { start: f.start, end: f.end, val: Number(f.val), days, filed: String(f.filed || "") });
  }
  const all = [...spans.values()], out = new Map();
  for (const end of new Set(all.map((s) => s.end))) {
    const mine = all.filter((s) => s.end === end), q = mine.find((s) => s.days <= 100);
    if (q) { out.set(end, q.val); continue; }
    const long = mine.sort((a, b) => a.days - b.days)[0];
    if (averages) { out.set(end, long.val); continue; }
    const before = all.find((s) => s.start === long.start && daysBetween(s.end, end) >= 80 && daysBetween(s.end, end) <= 100);
    if (before) out.set(end, long.val - before.val);
  }
  return out;
}

// Quarters newer than the typed ones, as FILED rows. Nothing is returned
// unless the filing's line gives back the typed quarters it overlaps, in
// either sign: at least three, the newest among them, and at most one older
// one off when five or more overlap. So the caller can tell a wrong read
// (`problem`) from a quarter that is not filed yet, and from a line that did
// not load (`unread`).
export function newerFiled(sym, { gain, eps, shares } = {}) {
  const base = FILED[sym];
  if (!base) return { rows: [], problem: "not a covered company" };
  const g = quarterValues(gain), e = quarterValues(eps), s = quarterValues(shares, { averages: true });
  if (!g.size || !e.size || !s.size) return { rows: [], problem: "the filing lines could not be read", unread: true };
  const same = [], flipped = [];
  for (const [end, m, reported] of base) {
    if (e.has(end) && Math.abs(e.get(end) - reported) > 0.045) return { rows: [], problem: `EPS for ${end} is ${r2(e.get(end))} in the filings, ${reported} in the table (a stock split or a restatement)` };
    if (!g.has(end)) continue;
    const v = g.get(end) / 1e6, tol = Math.max(100, Math.abs(m) * 0.02);
    same.push(Math.abs(v - m) <= tol);
    flipped.push(Math.abs(-v - m) <= tol);
  }
  const hits = (xs) => xs.filter(Boolean).length, matches = (xs) => xs.length >= 3 && xs[xs.length - 1] && hits(xs) >= xs.length - (xs.length >= 5 ? 1 : 0);
  const sign = matches(same) ? 1 : matches(flipped) ? -1 : 0;
  if (!sign) return { rows: [], problem: `the line "${STAKE_COMPANIES[sym].tag}" does not match the typed quarters (${Math.max(hits(same), hits(flipped))} of ${same.length})` };
  const rows = [];
  let prev = base[base.length - 1][0];
  for (const end of [...g.keys()].filter((d) => d > prev).sort()) {
    const gap = daysBetween(prev, end);
    if (!(gap >= 80 && gap <= 100) || !e.has(end) || !(s.get(end) > 0)) break;
    rows.push([end, Math.round(sign * g.get(end) / 1e6), r2(e.get(end)), Math.round(s.get(end) / 1e6)]);
    prev = end;
  }
  return { rows, problem: null };
}

// ---- the block kept on a stock's fundamentals ---------------------------------

const near = (a, b, days = 10) => Math.abs(daysBetween(a, b)) <= days;
const rowsOf = (xs) => (Array.isArray(xs) ? xs : []).filter((r) => r?.date && fin(r.value)).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
const yearAgo = (rows, date) => rows.find((r) => { const d = daysBetween(r.date, date); return d >= 335 && d <= 395; }) || null;
// Growth in %, null off a base too small or negative to mean anything.
const growth = (now, then, floor = 0) => (fin(now) && fin(then) && then > floor ? (now / then - 1) * 100 : null);

// The newest quarter the data vendor already shows.
export function latestReported(f) {
  const ds = [
    ...rowsOf(f?.netIncomeHistory).map((r) => r.date),
    ...(Array.isArray(f?.earningsHistory) ? f.earningsHistory : []).filter((r) => r?.date && fin(r.epsActual)).map((r) => r.date),
  ].sort();
  return ds.length ? ds[ds.length - 1] : null;
}

// A vendor's EPS "actual" may or may not hold the gain (Yahoo carries
// Microsoft and Nvidia on the companies' adjusted basis, Amazon and Alphabet
// as reported). Whichever of the two filed figures it sits nearer to says so.
// Far from both (a stock split since the table was typed) reads as unknown.
const fits = (actual, row) => [row.eps, row.core].some((x) => actual / x > 0.6 && actual / x < 1.6);
export function actualWithoutGain(actual, row) {
  if (!fin(actual) || !row) return actual;
  if (Math.abs(row.per) < SMALL_SHARE * Math.abs(row.eps) && Math.abs(actual - row.eps) >= 0.005) return actual;
  if (!fits(actual, row)) return null;
  return Math.abs(actual - row.eps) <= Math.abs(actual - row.core) ? r4(actual - row.per) : actual;
}
const surpriseOf = (actual, est) => (fin(actual) && fin(est) && est !== 0 ? r2(((actual - est) / Math.abs(est)) * 100) : null);

// This fiscal year's expected growth without the gains. Once a fiscal year
// has passed, its gains sit in the base ("next year's earnings fall 25%");
// before that, the ones already booked sit in the estimate itself.
function yearGrowth(est, rows) {
  if (!est?.end || !fin(est.eps)) return null;
  const inYear = (from, to) => rows.filter((r) => { const d = daysBetween(r.end, est.end); return d > from && d <= to; });
  const base = inYear(355, 720), booked = inYear(-10, 355);
  if (base.length !== 4) return null;
  let eps = est.eps;
  if (booked.length) {
    const left = 4 - booked.length, asFiled = sum(booked.map((r) => r.eps)), core = sum(booked.map((r) => r.core));
    // Does the estimate hold the booked gains? Take the reading under which
    // the quarters still to come look like the ones already reported.
    const miss = (got) => (left > 0 ? Math.abs((est.eps - got) / left - core / booked.length) : Math.abs(est.eps - got));
    if (miss(asFiled) <= miss(core)) eps = est.eps - (asFiled - core);
  }
  return growth(eps, sum(base.map((r) => r.core)), 0.05);
}

// Everything the site needs for one of the four companies, or null for any
// other stock. `f` is its fundamentals block, `extra` the newer filed rows.
export function stakeGainsOf(sym, f, { extra = [], price = null, checkedAt = null, problem = null } = {}) {
  const spec = STAKE_COMPANIES[sym];
  if (!spec || !f) return null;
  const rows = filedRows(sym, extra), last = rows[rows.length - 1];
  const latest = latestReported(f), pending = !!latest && daysBetween(last.end, latest) > 45;
  const four = rows.slice(-4), prior = yearAgo(rows.map((r) => ({ date: r.end, row: r })), last.end)?.row || null;
  const ttmCore = sum(four.map((r) => r.core));
  // A split changes the vendor's per-share figures and not the table's: no
  // per-share read (P/E, this year's estimate) until the table is updated.
  const split = (Array.isArray(f.earningsHistory) ? f.earningsHistory : []).some((e) => {
    const row = e?.date && fin(e.epsActual) ? rows.find((r) => near(r.end, e.date)) : null;
    return !!row && !fits(e.epsActual, row);
  });
  if (split && !problem) problem = "EPS on file is far from the filed EPS (a stock split since the table was typed?)";
  return {
    v: STAKE_GAINS_VERSION, sym, line: spec.line, extra, checkedAt, ...(problem ? { problem } : {}),
    asOf: last.end, latest, pending,
    // The newest filed quarter, as reported and without the gain.
    pretax: last.pretax, after: last.gain, perShare: r2(last.per), eps: last.eps, epsCore: r2(last.core),
    growth: r1(growth(last.eps, prior?.eps, 0.05)), growthCore: r1(growth(last.core, prior?.core, 0.05)),
    epsTtm: r2(sum(four.map((r) => r.eps))), epsTtmCore: r2(ttmCore), gainTtm: Math.round(sum(four.map((r) => r.gain))),
    peCore: !split && fin(price) && price > 0 && ttmCore > 0 ? r2(price / ttmCore) : null,
    fyGrowthCore: split ? null : r1(yearGrowth(f.annualEstimates?.y, rows)),
  };
}

// Which quarter's figures are missing: true when the vendor shows a quarter
// the filed rows do not reach yet, so the filing should be read again.
export function stakeReadDue(sym, f, prior, now = Date.now(), days = 7) {
  if (!STAKE_COMPANIES[sym]) return false;
  const rows = filedRows(sym, prior?.extra), latest = latestReported(f);
  if (latest && daysBetween(rows[rows.length - 1].end, latest) > 45) return true;
  const at = Date.parse(prior?.checkedAt || "");
  return !(now - at < days * DAY);
}

// ---- what the scoring reads ----------------------------------------------------

// A stock's fundamentals with the stake gains taken out of growth, surprise,
// P/E and margins. The same object comes back untouched for every other stock,
// with the switch off, or when the block was made by another version.
export function coreFundamentals(f, on = stakeGainsEnabled()) {
  const b = f?.stakeGains;
  if (!on || !b || b.v !== STAKE_GAINS_VERSION) return f;
  const rows = filedRows(b.sym, b.extra);
  if (!rows.length) return f;
  const last = rows[rows.length - 1];
  const rowFor = (date) => rows.find((r) => near(r.end, date)) || null;
  const isNew = (date) => daysBetween(last.end, date) > 45;
  // A quarter with no filed row is dropped.
  const strip = (xs, value) => rowsOf(xs).map((x) => { const r = rowFor(x.date); return r ? { ...x, value: value(x, r) } : null; }).filter((x) => x && fin(x.value));
  const revenue = new Map(rowsOf(f.revenueHistory).map((r) => [r.date, r.value]));
  const report = (e) => {
    if (!e?.date) return e;
    if (isNew(e.date)) return fin(e.epsActual) ? { ...e, epsActual: null, surprisePct: null } : e;
    const actual = actualWithoutGain(e.epsActual, rowFor(e.date));
    return actual === e.epsActual ? e : { ...e, epsActual: actual, surprisePct: surpriseOf(actual, e.epsEstimate) };
  };
  return {
    ...f,
    trailingPE: b.pending ? null : b.peCore,
    earningsGrowthYoy: b.pending ? null : b.growthCore,
    earningsQuarterlyGrowthYoy: null, // the vendor's reported net income growth, the same figure twice
    growthEstimateCurY: b.fyGrowthCore,
    // Net profit margin over the last four quarters.
    profitMargin: b.pending || !fin(f.profitMargin) || !(f.revenue > 0) ? null : r2(f.profitMargin - (b.gainTtm / f.revenue) * 100),
    netIncomeHistory: strip(f.netIncomeHistory, (x, r) => x.value - r.gain),
    netMarginHistory: strip(f.netMarginHistory, (x, r) => (revenue.get(x.date) > 0 ? x.value - (r.gain / revenue.get(x.date)) * 100 : null)),
    earningsHistory: (Array.isArray(f.earningsHistory) ? f.earningsHistory : []).map(report),
    lastQuarter: report(f.lastQuarter),
  };
}

// The site's stored reports of one stock (dated by the day it reported) for
// the Fundamentals engine's rank, with the gains taken out. A newest report
// whose filing is not in yet is left out, so the rank keeps the stock's place
// from the report before and moves it once, when the filed gain is known.
export function coreReports(sym, events, block = null, on = stakeGainsEnabled()) {
  if (!on || !STAKE_COMPANIES[sym] || !Array.isArray(events)) return events;
  const rows = filedRows(sym, block?.extra), last = rows[rows.length - 1], out = [];
  for (const e of events) {
    const date = String(e?.date || "").slice(0, 10), actual = e?.epsActual == null || e.epsActual === "" ? null : Number(e.epsActual);
    const row = rows.filter((r) => { const d = daysBetween(r.end, date); return d >= 5 && d <= 80; }).pop();
    if (!row) {
      if (daysBetween(last.end, date) > 80 && (actual != null || e.surprisePct != null)) continue;
      out.push(e);
      continue;
    }
    const core = actualWithoutGain(actual, row);
    out.push(core === actual ? e : { ...e, epsActual: core, surprisePct: surpriseOf(core, e.epsEstimate == null || e.epsEstimate === "" ? null : Number(e.epsEstimate)) });
  }
  return out;
}

// One stored report the same way; its surprise is null while the filing that
// shows the gain is not in yet.
export const coreReport = (sym, e, block = null, on = stakeGainsEnabled()) => coreReports(sym, [e], block, on)[0] || { ...e, epsActual: null, surprisePct: null };

// ---- words -------------------------------------------------------------------

const pctText = (x) => `${x >= 0 ? "+" : ""}${r1(x)}%`;
// Short notes for the score card and the AI fact lines: what the figure would
// have read with the gains in. null when nothing was taken out.
export function stakeNotes(f, on = stakeGainsEnabled()) {
  const b = f?.stakeGains;
  if (!on || !b || b.v !== STAKE_GAINS_VERSION) return null;
  if (b.pending) return { wait: "not scored until the new quarter's filing shows the gain or loss on its stakes in other companies" };
  const c = coreFundamentals(f, on), newest = (x) => (Array.isArray(x?.earningsHistory) ? x.earningsHistory[x.earningsHistory.length - 1]?.surprisePct : null);
  const say = (now, was, text) => (fin(now) && fin(was) && Math.abs(now - was) >= 0.05 ? `without gains or losses on stakes in other companies; ${text(was)} reported` : null);
  return {
    growth: say(c.earningsGrowthYoy, f.earningsGrowthYoy, pctText),
    pe: say(c.trailingPE, f.trailingPE, (x) => String(r1(x))),
    surprise: say(newest(c), newest(f), pctText),
  };
}
