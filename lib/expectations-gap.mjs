// The expectations gap (2026-12-22, look-ahead fix 3): what today's price
// needs from a company, beside what analysts expect, what the company guides
// to, and what the low case in option prices would need. Pure: no file, no
// network, no AI.
//
//   price     the Valuation lab run backwards: the sales or earnings growth
//             that makes its value equal the price (lab.implied);
//   analysts  the change from this fiscal year's estimate to next year's;
//   company   the last call's own sales guide against the same quarter (or
//             year) before it; a dollar guide for next year is set against
//             what analysts expect for this one;
//   options   the price options leave a 10% chance of closing below, about a
//             year out (lib/option-odds.mjs), and the growth that price needs.
//
// The comparison is in points of growth. The lab's growth runs for three years
// (earnings) or starts in year one and fades (sales), so a gap of a few points
// says nothing; ten or more does. Display only; every reading is logged and
// scored in the Calibration lab (lib/forward-calls.mjs).

import { optionOdds, keyLevels, OPTION_ODDS_NOTE } from "./option-odds.mjs";
import { reportedAccounts } from "./foreign-accounts.mjs";

export const EXPECTATIONS_GAP_VERSION = 1;
export const GAP_WIDE_PTS = 10;
export const GAP_SOME_PTS = 5;

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null; };
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const signed = (x) => `${x >= 0 ? "+" : ""}${Math.round(x)}%`;
const money = (x) => `$${x >= 1000 ? Math.round(x).toLocaleString("en-US") : x.toFixed(x >= 100 ? 0 : 2)}`;
const monthDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function expectationsGapOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.EXPECTATIONS_GAP ?? "1").trim()); }

// Analysts' growth from this fiscal year to the next, in %, for earnings (only
// from a profit worth measuring from) and sales.
export function consensusGrowth(fundamentals) {
  const a = fundamentals?.annualEstimates, y = a?.y || null, n = a?.n || null;
  const pct = (now, then, floor = 0) => (fin(now) && pos(then) && then > floor ? r1((now / then - 1) * 100) : null);
  const out = { eps: pct(num(n?.eps), num(y?.eps), 0.05), sales: pct(num(n?.rev), num(y?.rev)), end: n?.end || null, analysts: num(n?.epsN) };
  return out.eps == null && out.sales == null ? null : out;
}

// --- the company's own guide -------------------------------------------------

const UNIT = { trillion: 1e12, tn: 1e12, t: 1e12, billion: 1e9, bn: 1e9, b: 1e9, million: 1e6, mn: 1e6, mm: 1e6, m: 1e6 };
// Company-wide sales only: a segment's guide is not the company's.
const SALES_RE = /^(?:(?:total|net|company|consolidated|overall|gaap|reported|quarterly|annual|full[- ]year|fiscal(?:[- ]year)?|fy\d{2,4}|q[1-4])\s+)*(?:revenues?|sales)(?:\s+(?:growth|guidance|outlook|range|forecast|target|\(?(?:yoy|y\/y|year[- ]over[- ]year)\)?))*$/i;
const dollarsIn = (text) => {
  const s = String(text || "").replace(/(?:plus or minus|\+\/-|±)\s*\$?[\d.,]+\s*(?:%|percent|[a-z]+)?/gi, " ");
  const found = [...s.matchAll(/\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(trillion|billion|million|tn|bn|mn|mm|t|b|m)?\b(?!\s*(?:%|percent))/gi)]
    .filter((m) => m[2] || /\$/.test(m[0])).map((m) => ({ v: Number(m[1].replace(/,/g, "")), u: m[2] ? UNIT[m[2].toLowerCase()] : null }));
  const unit = found.map((f) => f.u).filter(Boolean).pop();
  if (!unit) return null;
  const vals = found.slice(0, 2).map((f) => f.v * (f.u || unit));
  // "$29.5 to $30.5 billion" is a range; two far-apart figures are not.
  return vals.length === 2 && Math.max(...vals) / Math.min(...vals) <= 1.5 ? (vals[0] + vals[1]) / 2 : vals[0];
};
const pctIn = (text) => {
  const s = String(text || "").replace(/(?:plus or minus|\+\/-|±)\s*[\d.]+\s*%?/gi, " ");
  const m = /(-?\d+(?:\.\d+)?)\s*%?\s*(?:to|-|–|—|and)\s*(-?\d+(?:\.\d+)?)\s*%/.exec(s);
  if (m) { const a = Number(m[1]), b = Number(m[2]); return (a + b) / 2 * (/declin|decreas|down|lower/i.test(s) && a > 0 ? -1 : 1); }
  const one = /(-?\d+(?:\.\d+)?)\s*%/.exec(s);
  return one ? Number(one[1]) * (/declin|decreas|down|lower/i.test(s) && !one[1].startsWith("-") ? -1 : 1) : null;
};

// A guide in US dollars ("$41 billion", "US$41 billion"; not "NT$" or "HK$").
const IN_USD_RE = /(?:^|[^A-Z])\$|\bUS\s?\$|\bUSD\b|\bU\.?S\.? dollars?\b/i;

// Growth on the quarter before is not growth on a year before.
const ON_LAST_QUARTER = /sequential|quarter[- ](?:over|on|to)[- ]quarter|\bq\/q\b|\bqoq\b|\b(?:from|than|versus|vs\.?|over|on|to) (?:the |this |our )?(?:q[1-4]|(?:prior|previous|last|preceding|current|first|second|third|fourth) (?:fiscal )?quarter)\b/i;
const yearsIn = (text) => [...new Set([...String(text || "").matchAll(/(20[2-4]\d)(?!\d)|\b(?:fy|cy|fiscal|calendar)(?: year)?\s?'?(\d{2})\b/gi)].map((m) => Number(m[1] || `20${m[2]}`)))];

// Which year a yearly guide is for, counted from the one the estimate file
// calls this year (`y`, which ends on y.end): 0 that year, 1 the one after,
// null any other, or one that can not be told.
function guidedYear(text, { y, n, called, usd }) {
  const over = !!y?.end && Date.parse(y.end) <= Date.parse(called);
  // The estimates moved on a year since this call: "the full year" is a past one.
  const old = !!y?.end && Date.parse(y.end) - Date.parse(called) > 370 * 86400000;
  const named = yearsIn(text);
  if (!named.length) return old ? null : over || /\bnext (?:full |fiscal |calendar )*year\b/i.test(text) ? 1 : 0;
  // "2027 to 2030" is no single year; "fiscal 2026, ending January 2027" is.
  if (!y?.end || (named.length > 1 && !/\bend(?:s|ed|ing)\b/i.test(text))) return null;
  const off = named[0] - Number(y.end.slice(0, 4));
  if (Number(y.end.slice(5, 7)) > 2) return off === 1 ? 1 : off === 0 && !over ? 0 : null;
  // A year that ends in January or February: chip and software companies name
  // it after that year, most shops after the one before. The nearer estimate
  // tells the two apart.
  if (off === 1) return 1;
  if (off === -1) return over ? null : 0;
  if (off !== 0) return null;
  const far = (v) => Math.abs(Math.log(usd / v));
  return over || (usd && pos(y.rev) && pos(n?.rev) && far(n.rev) < far(y.rev)) ? 1 : 0;
}

// `call`: the stored call brief (transcript-<SYM>.json). `revenueHistory`: the
// reported quarters, oldest first. Returns the sales guide as growth on the
// same period a year before, or null when the call gave no company-wide number
// that can be placed.
export function companyGuide(call, fundamentals) {
  const rows = Array.isArray(call?.summary?.guidance) ? call.summary.guidance : [];
  const called = String(call?.callDate || "").slice(0, 10);
  if (!rows.length || !/^\d{4}-\d{2}-\d{2}$/.test(called)) return null;
  const age = (d) => (Date.parse(called) - Date.parse(d)) / 86400000;
  const accounts = (f) => {
    const hist = (Array.isArray(f?.revenueHistory) ? f.revenueHistory : []).map((q) => ({ d: String(q?.date || "").slice(0, 10), v: pos(q?.value) })).filter((q) => q.v && q.d);
    // The quarter the call reported: ended up to 100 days before it.
    let i = -1;
    hist.forEach((q, k) => { if (age(q.d) >= 0 && age(q.d) <= 100) i = k; });
    return { hist, i, y: f?.annualEstimates?.y || null, n: f?.annualEstimates?.n || null };
  };
  // A foreign company guides in dollars (TSMC) or in its own currency (ASML):
  // each guide is set against the accounts in the same one. A dollar guide is
  // growth in the company's own currency at today's rate (the block has one
  // rate), so the words say so: the company's own dollar growth can differ.
  const inUsd = accounts(fundamentals), asReported = fundamentals?.reported ? accounts(reportedAccounts(fundamentals)) : inUsd;
  const out = [];
  for (const g of rows) {
    if (!g?.metric || g.change === "withdrawn" || !SALES_RE.test(String(g.metric).trim())) continue;
    const period = String(g.period || ""), all = `${g.metric} ${period} ${g.value}`;
    const when = `${period} ${g.metric}`;
    const quarter = /q[1-4]|[1-4]q|quarter|(?:three|3) months|(?:thirteen|13) weeks/i.test(period);
    const year = !quarter && (/full[- ]year|fiscal year|\bannual\b|\byear\b/i.test(when) || yearsIn(when).length > 0);
    // A half, a five-year aim or no period at all fits neither.
    if (!quarter && (!year || /\bhalf|\bh[12]|\b[12]h|\b\d{1,2}m\b|months|weeks|long[- ]term|multi[- ]?year/i.test(when))) continue;
    const said = !ON_LAST_QUARTER.test(all) && /growth|grow|increase|up |higher|declin|decreas|down |year[- ]over[- ]year|yoy|y\/y/i.test(all) ? pctIn(g.value) : null;
    const usd = dollarsIn(g.value), inDollars = IN_USD_RE.test(String(g.value || "")), { hist, i, y, n } = inDollars ? inUsd : asReported;
    const atRate = inDollars && fundamentals?.reported ? `, in ${fundamentals.reported.currency} at today's exchange rate` : "";
    let growth = null, basis = null, on = "a year before";
    if (year) {
      const ahead = guidedYear(when, { y, n, called, usd });
      if (ahead == null) continue;
      const before = ahead ? pos(y?.rev) : y?.end ? pos(y.revYearAgo) : null;
      if (usd && before) {
        growth = (usd / before - 1) * 100;
        on = (ahead ? "what analysts expect for the year before it" : on) + atRate;
      } else if (said != null) growth = said;
      basis = ahead ? "next fiscal year" : "the fiscal year";
    } else {
      // Next quarter against the one a year before it: three back from the
      // quarter just reported, about nine months older.
      const ago = i >= 3 ? hist[i - 3] : null;
      const gap = ago ? (Date.parse(hist[i].d) - Date.parse(ago.d)) / 86400000 : null;
      if (usd && ago && gap > 240 && gap < 310) { growth = (usd / ago.v - 1) * 100; on += atRate; }
      else if (said != null) growth = said;
      basis = "next quarter";
    }
    if (!fin(growth) || growth < -80 || growth > 400) continue;
    out.push({ growthPct: r1(growth), basis, on, value: String(g.value).slice(0, 80), change: g.change || null, callDate: called });
  }
  // Next year first: it is the year the analysts' growth is for. Then this one.
  return ["next fiscal year", "the fiscal year"].map((b) => out.find((x) => x.basis === b)).find(Boolean) || out[0] || null;
}

// --- the gap ------------------------------------------------------------------

const WORDS = {
  "much-less": "The market is pricing in much less than analysts expect.",
  less: "The market is pricing in a little less than analysts expect.",
  same: "The market and the analysts are about in line.",
  more: "The market is pricing in a little more than analysts expect.",
  "much-more": "The market is pricing in much more than analysts expect.",
};
export function gapVerdict(gapPts) {
  if (!fin(gapPts)) return null;
  return gapPts >= GAP_WIDE_PTS ? "much-less" : gapPts >= GAP_SOME_PTS ? "less" : gapPts > -GAP_SOME_PTS ? "same" : gapPts > -GAP_WIDE_PTS ? "more" : "much-more";
}

// `lab` the lab factory, `inputs` its defaults for the row, `odds` the option
// block, `guide` companyGuide's result, `gpuRent` the rental read for the chip
// makers it is linked to.
export function expectationsGap({ row, lab, inputs, fundamentals = null, odds = null, guide = null, gpuRent = null } = {}) {
  if (!row || !lab || !inputs || !pos(row.spot)) return null;
  const imp = lab.implied(row, inputs) || {};
  const c = consensusGrowth(fundamentals);
  // Earnings when both sides have them, else sales.
  const kind = fin(imp.epsGrowth) && fin(c?.eps) ? "eps" : fin(imp.g1) && fin(c?.sales) ? "sales" : fin(imp.epsGrowth) ? "eps" : fin(imp.g1) ? "sales" : null;
  if (!kind) return null;
  const key = kind === "eps" ? "epsGrowth" : "g1";
  const needs = r1(imp[key]), analysts = c ? c[kind] : null;
  const gapPts = analysts != null ? r1(analysts - needs) : null;
  const out = { v: EXPECTATIONS_GAP_VERSION, kind, needs, analysts, analystsEnd: c?.end || null, gapPts, verdict: gapVerdict(gapPts) };
  const other = kind === "eps" ? { needs: r1(imp.g1), analysts: c?.sales ?? null } : null;
  if (other && fin(other.needs) && fin(other.analysts)) out.sales = other;
  if (guide) out.guide = guide;
  const far = odds?.expiries?.length ? odds.expiries[odds.expiries.length - 1] : null;
  if (far && pos(far.lo)) {
    const low = lab.implied({ ...row, spot: far.lo }, inputs) || {};
    out.low = { price: far.lo, date: far.date, chancePct: 10, needs: r1(low[key]) };
  }
  if (gpuRent) out.gpuRent = gpuRent;
  const what = kind === "eps" ? "earnings" : "sales";
  const dir = (x) => (Math.round(x) === 0 ? "stay flat" : x > 0 ? `grow about ${Math.round(x)}%` : `shrink about ${Math.round(-x)}%`);
  const lines = [`Today's price needs ${what} to ${dir(needs)}${kind === "eps" ? " a year for three years" : " in the first year, then fade"}${analysts != null ? `; analysts expect ${signed(analysts)} next fiscal year` : ""}.${out.verdict ? ` ${WORDS[out.verdict]}` : ""}`];
  if (guide) lines.push(`The company's own sales guide for ${guide.basis} is ${signed(guide.growthPct)} on ${guide.on || "a year before"} (${guide.value}, ${monthDay(guide.callDate)} call).`);
  if (out.low) lines.push(`Options leave a 10% chance of a close below ${money(out.low.price)} on ${monthDay(out.low.date)}${out.low.needs != null ? `; at that price ${what} would have to ${dir(out.low.needs)}${kind === "eps" ? " a year" : " in the first year"}` : ""}.`);
  if (gpuRent?.line) lines.push(gpuRent.line);
  out.lines = lines;
  return out;
}

// Puts `row.odds` (the option odds at this stock's own bear prices as well as
// the analysts' and the year's range) and `row.gap` on every lab row. Runs
// after the umbrella, whose stress value is one of the prices.
export function attachOutlook(labFile, lab, { chains = {}, curvesOf = null, rate = 0.045, guideOf = () => null, gpuRentOf = () => null, gapOn = true, nowMs = Date.now() } = {}) {
  let odds = 0, gaps = 0;
  for (const row of Object.values(labFile?.rows || {})) {
    const data = chains[row.symbol];
    if (!data) continue;
    const def = lab.defaults(row).inputs;
    try {
      const curves = curvesOf ? curvesOf(row.symbol) : null;
      if (curves?.length) {
        const bearInputs = lab.applyScenario(row, def, "bear");
        const bear = bearInputs ? lab.compute(row, bearInputs).value : null;
        const o = optionOdds(data, { nowSec: nowMs / 1000, r: rate, curves, levels: keyLevels(data, [
          { id: "bear", label: "This lab's bear case", price: r2(bear) },
          { id: "stress", label: "Umbrella: every worry comes true", price: r2(num(row.umbrella?.base?.stress)) },
        ]) });
        if (o) { row.odds = o; odds++; }
      }
    } catch { /* the lab row stands without odds */ }
    if (!gapOn) continue;
    try {
      const g = expectationsGap({ row, lab, inputs: def, fundamentals: data.fundamentals, odds: row.odds || null, guide: guideOf(row.symbol), gpuRent: gpuRentOf(row.symbol) });
      if (g) { row.gap = g; gaps++; }
    } catch { /* and without the gap */ }
  }
  if (odds) labFile.oddsNote = OPTION_ODDS_NOTE;
  return { odds, gaps };
}
