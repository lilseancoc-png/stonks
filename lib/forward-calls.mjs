// Forward calls log (2026-12-22, owner: "implement 1-8", fix 8 of the
// look-ahead review). The site now says several things about dates ahead:
// the odds option prices hold, how much growth a price needs, what the
// Valuation lab thinks a stock is worth, how often demand should break, and
// how far a stock should have moved by an event. Each is written down here on
// the day it was said and graded once the date has passed, in the Calibration
// lab (lib/labs/calibration.mjs) beside every other stated chance.
//
// Samples do not overlap for one stock: the next 30-day odds sample is taken
// once the last one's expiry has passed, and the same holds for the 90-day
// sample and the "next 91 days" one. Different stocks over the same weeks
// still move together, which the notes say.
//
// Prices are compared in the units they were logged in: a later split moves
// the old closes too, so the close of the day before the sample (`px`, logged)
// against the same day's close today gives the split factor.
//
// One Owner-only file, forward-calls.json, read before the wipe and written
// after it. No AI, no request. It changes no pick, grade, gate or engine.
// FORWARD_CALLS=0 logs nothing new and keeps grading what is open.
import { priceOdds } from "./option-odds.mjs";

export const FORWARD_CALLS_KEY = "forward-calls.json";
export const FORWARD_CALLS_VERSION = 1;
export const FORWARD_DAYS = 91;
export const FORWARD_KEEP = 8000;
const DAY = 86400000;
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pos = (v) => num(v) != null && v > 0;
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const r2 = (v) => Math.round(v * 100) / 100;
const dayNo = (iso) => Math.floor(Date.parse(`${iso}T12:00:00Z`) / DAY);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export const forwardCallsOn = (env = process.env) => !/^(?:0|false|off|no)$/i.test(String(env?.FORWARD_CALLS ?? "1").trim());
export const emptyForwardCalls = () => ({ v: FORWARD_CALLS_VERSION, updatedAt: null, open: [], done: [], lapsed: 0 });

// The two odds horizons: the expiry nearest each target, inside its limits.
export const ODDS_HORIZONS = Object.freeze([{ h: 30, min: 18, max: 45 }, { h: 90, min: 65, max: 120 }]);

// One stock's odds sample from an expiry curve (lib/option-odds.mjs).
function oddsSample(sym, curve, spot, levels) {
  const lo = curve.at(0.1), mid = curve.at(0.5), hi = curve.at(0.9);
  const down = priceOdds(curve, spot * 0.9, spot), up = priceOdds(curve, spot * 1.1, spot);
  if (![lo, mid, hi].every(pos) && !down && !up) return null;
  const lv = [];
  for (const l of levels || []) {
    const o = pos(l?.price) ? priceOdds(curve, l.price, spot) : null;
    // A price the options call all but impossible or certain grades nothing.
    if (o && num(o.past) != null && o.past >= 0.01 && o.past <= 0.99) lv.push([r2(l.price), l.price < spot ? -1 : 1, r4(o.past), num(o.touch) != null ? r4(Math.min(1, o.touch)) : null]);
  }
  return { k: "o", s: sym, x: curve.date, sp: spot, ...([lo, mid, hi].every(pos) ? { q: [r2(lo), r2(mid), r2(hi)] } : {}), ...(down ? { d: r4(down.past) } : {}), ...(up ? { u: r4(up.past) } : {}), ...(lv.length ? { lv: lv.slice(0, 4) } : {}) };
}

// Log today's samples and grade the ones whose date has passed.
//   symbols     every stock (ETFs included)
//   barsOf      confirmed daily bars, oldest first: [{ t, h, l, c }]
//   curvesOf    the stock's expiry curves; levelsOf: its shown key prices
//   spotOf      the price now
//   viewOf      { gapPts, valueGapPct, demandWorse } from the Valuation lab row
//   estimateOf  { end, eps } the next fiscal year's EPS estimate now
//   estimateAt  (sym, end) that same fiscal year's EPS estimate today
//   sessionOn   true when today's regular session has started and the option
//               prices are today's; nothing is logged otherwise
export function updateForwardCalls(prior, { today, nowIso, symbols = [], barsOf, curvesOf = () => null, levelsOf = () => [], spotOf, viewOf = () => null, estimateOf = () => null, estimateAt = () => null, sessionOn = false, logOn = true } = {}) {
  const state = prior?.v === FORWARD_CALLS_VERSION ? { ...emptyForwardCalls(), ...prior, open: [...(prior.open || [])], done: [...(prior.done || [])] } : emptyForwardCalls();
  const stats = { logged: 0, graded: 0, lapsed: 0 };
  const cache = new Map();
  const bars = (s) => { if (!cache.has(s)) cache.set(s, (barsOf(s) || []).filter((b) => b && b.t && pos(b.c))); return cache.get(s); };
  const spyBars = bars("SPY"), spySpot = spotOf("SPY");

  if (logOn && sessionOn) {
    // The date each stock's last sample of a kind runs to.
    const runsTo = new Map(), kindOf = (e) => `${e.k === "o" ? `o${e.h}` : "v"}|${e.s}`;
    for (const e of [...state.open, ...state.done]) if (!(runsTo.get(kindOf(e)) >= e.x)) runsTo.set(kindOf(e), e.x);
    const taken = (key) => runsTo.get(key) > today || state.open.some((e) => e.id === `${key}|${today}`);
    const add = (e) => { state.open.push(e); runsTo.set(kindOf(e), e.x); stats.logged += 1; };
    for (const sym of symbols) {
      const list = bars(sym), last = list[list.length - 1], spot = spotOf(sym);
      if (!last || !pos(spot) || Math.abs(dayNo(today) - dayNo(last.t)) > 7) continue;
      // A price far from the last close is a bad print or an unadjusted split.
      if (spot / last.c > 2 || spot / last.c < 0.5) continue;
      const base = { on: today, b: last.t, px: last.c };
      for (const z of ODDS_HORIZONS) {
        const key = `o${z.h}|${sym}`, id = `${key}|${today}`;
        if (taken(key)) continue;
        const curve = (curvesOf(sym) || []).filter((c) => c.days >= z.min && c.days <= z.max).sort((a, b) => Math.abs(a.days - z.h) - Math.abs(b.days - z.h))[0];
        const e = curve ? oddsSample(sym, curve, spot, levelsOf(sym)) : null;
        if (e) add({ id, h: z.h, ...e, ...base });
      }
      const id = `v|${sym}|${today}`;
      const v = taken(`v|${sym}`) ? null : viewOf(sym);
      if (v && pos(spySpot) && spyBars.length && [v.gapPts, v.valueGapPct, v.demandWorse].some((x) => num(x) != null)) {
        const est = estimateOf(sym);
        add({ id, k: "v", s: sym, x: addDays(today, FORWARD_DAYS), sp: spot, spy: spySpot, spyPx: spyBars[spyBars.length - 1].c, ...(num(v.gapPts) != null ? { g: v.gapPts } : {}), ...(num(v.valueGapPct) != null ? { w: v.valueGapPct } : {}), ...(num(v.demandWorse) != null ? { dw: v.demandWorse } : {}), ...(est?.end && num(est.eps) != null && Math.abs(est.eps) >= 0.05 ? { e: [est.end, est.eps] } : {}), ...base });
      }
    }
  }

  const still = [];
  // Today's close for an old day, and the last close on or before `x` once
  // the history has reached it.
  const factor = (s, b, px) => { const was = bars(s).find((z) => z.t === b); return was && pos(px) ? was.c / px : null; };
  const closeAt = (s, x) => { const l = bars(s); if (!l.length || l[l.length - 1].t < x) return null; let r = null; for (const b of l) { if (b.t > x) break; r = b; } return r && dayNo(x) - dayNo(r.t) <= 6 ? r : null; };
  for (const e of state.open) {
    if (e.x >= today && !(bars(e.s).at(-1)?.t >= e.x)) { still.push(e); continue; }
    const f = factor(e.s, e.b, e.px), end = closeAt(e.s, e.x);
    let g = null;
    if (f && end) {
      const a = end.c / f; // in the units of the day it was said
      if (e.k === "o") {
        g = { id: e.id, k: "o", h: e.h, s: e.s, on: e.on, x: e.x, sp: e.sp, a: r2(a) };
        if (e.q) g.q = [e.q[0], e.q[2]];
        if (e.d != null) g.d = [e.d, a < e.sp * 0.9 ? 1 : 0];
        if (e.u != null) g.u = [e.u, a > e.sp * 1.1 ? 1 : 0];
        // Days after the sample was taken; its own day is part traded.
        const path = bars(e.s).filter((z) => z.t > e.on && z.t <= e.x);
        const lows = path.map((z) => (pos(z.l) ? z.l : z.c) / f), highs = path.map((z) => (pos(z.h) ? z.h : z.c) / f);
        if (e.lv) g.lv = e.lv.map(([price, side, p, t]) => [p, (side < 0 ? a < price : a > price) ? 1 : 0, t, path.length ? ((side < 0 ? Math.min(...lows) <= price : Math.max(...highs) >= price) ? 1 : 0) : null]);
      } else {
        const fs = factor("SPY", e.b, e.spyPx), se = closeAt("SPY", e.x);
        if (fs && se) {
          const ret = a / e.sp - 1, spy = se.c / fs / e.spy - 1;
          g = { id: e.id, k: "v", s: e.s, on: e.on, x: e.x, r: r4(ret), m: r4(spy), ...(e.g != null ? { g: e.g } : {}), ...(e.w != null ? { w: e.w } : {}), ...(e.dw != null ? { dw: e.dw } : {}) };
          if (e.e) { const now = num(estimateAt(e.s, e.e[0])); if (now != null) g.c = r4((now / f - e.e[1]) / Math.abs(e.e[1])); }
        }
      }
    }
    if (g) { state.done.push(g); stats.graded += 1; }
    // A stock that left the data: let it go a month after its date.
    else if (dayNo(today) - dayNo(e.x) > 30) { stats.lapsed += 1; state.lapsed = (state.lapsed || 0) + 1; }
    else still.push(e);
  }
  state.open = still;
  state.done = state.done.slice(-FORWARD_KEEP);
  state.updatedAt = nowIso || null;
  return { state, stats };
}

// The event desk's company cards (its journal keeps what was said before each
// event): the stock's move from the last close before it was said to the close
// of the expiry named, against the average move the options held.
export function eventMoveRows(journal, barsOf) {
  const rows = [];
  for (const e of Array.isArray(journal) ? journal : []) {
    if (e?.kind !== "company" || !e.predictedAt) continue;
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(e.predictedAt)).map((x) => [x.type, x.value]));
    const said = `${parts.year}-${parts.month}-${parts.day}`, closed = Number(parts.hour) >= 16;
    for (const m of e.predicted?.implied || []) {
      const list = (barsOf(m.sym) || []).filter((b) => b?.t && pos(b.c));
      if (!pos(m.toDatePct) || !list.length || list[list.length - 1].t < m.through) continue;
      const from = list.filter((b) => (closed ? b.t <= said : b.t < said)).at(-1), to = list.filter((b) => b.t <= m.through).at(-1);
      if (!from || !to || to.t <= from.t) continue;
      rows.push({ lo: -m.toDatePct, hi: m.toDatePct, actual: r2((to.c / from.c - 1) * 100), t: e.date });
    }
  }
  return rows;
}
// Its Fed, CPI, jobs and core PCE cards: the S&P 500 move to expect
// (lib/event-expected.mjs) against SPY that day.
export function macroMoveRows(journal) {
  return (Array.isArray(journal) ? journal : []).filter((e) => pos(e?.predicted?.expected?.pct) && Number.isFinite(e.moves?.SPY?.duringPct))
    .map((e) => ({ lo: -e.predicted.expected.pct, hi: e.predicted.expected.pct, actual: e.moves.SPY.duringPct, t: e.date }));
}

// Calibration lab sources (lib/labs/calibration.mjs extraSources).
export function forwardCallSources(state, { journal = null, barsOf = () => [] } = {}) {
  const done = state?.done || [], open = state?.open || [];
  const odds = (h) => done.filter((e) => e.k === "o" && e.h === h), views = done.filter((e) => e.k === "v");
  const waiting = (f) => { const n = open.filter(f).length; return n ? ` ${n} waiting for their date.` : ""; };
  const fear = "Option prices hold a premium for fear, so the downside should come out a little too high.";
  const together = "One stock's samples never overlap; different stocks over the same weeks move together, so the real evidence is thinner than the count.";
  const out = [];
  for (const h of [30, 90]) {
    const rows = odds(h), wait = waiting((e) => e.k === "o" && e.h === h), where = "Stock page, Options; Valuation lab", name = `about ${h} days`;
    out.push(
      { id: `opt-range-${h}`, kind: "range", claimed: 0.8, label: `Option odds: the 80% range, ${name} out`, where, event: "The close on the expiry date lands inside the range", note: `${together}${wait}`, rows: rows.filter((e) => e.q).map((e) => ({ lo: e.q[0], hi: e.q[1], actual: e.a, t: e.x })) },
      { id: `opt-down-${h}`, kind: "chance", label: `Option odds: 10% lower or worse, ${name} out`, where, event: "The close on the expiry date is more than 10% below the price that day", note: `${fear} ${together}${wait}`, rows: rows.filter((e) => e.d).map((e) => ({ p: e.d[0], y: e.d[1], t: e.x })) },
      { id: `opt-up-${h}`, kind: "chance", label: `Option odds: 10% higher or better, ${name} out`, where, event: "The close on the expiry date is more than 10% above the price that day", note: `${together}${wait}`, rows: rows.filter((e) => e.u).map((e) => ({ p: e.u[0], y: e.u[1], t: e.x })) },
    );
  }
  const lv = done.filter((e) => e.k === "o").flatMap((e) => (e.lv || []).map((x) => ({ x, t: e.x })));
  out.push(
    { id: "opt-level-close", kind: "chance", label: "Option odds: closing past a key price", where: "Stock page, Options; Valuation lab", event: "The close on the expiry date is past an analyst target or a lab price", note: `${fear} Several prices of one stock share one outcome.`, rows: lv.map(({ x, t }) => ({ p: x[0], y: x[1], t })) },
    { id: "opt-level-touch", kind: "chance", label: "Option odds: touching a key price on the way", where: "Stock page, Options; Valuation lab", event: "The stock trades at or past the price before the expiry date", note: "The touch chance is a rule of thumb: about twice the chance of closing past it.", rows: lv.filter(({ x }) => x[2] != null && x[3] != null).map(({ x, t }) => ({ p: x[2], y: x[3], t })) },
  );
  const beat = (e) => (e.r > e.m ? 1 : 0), vWait = waiting((e) => e.k === "v");
  out.push(
    { id: "gap-vs-spy", kind: "score", label: "Expectations gap: analysts' growth less what the price needs", where: "Valuation lab, What the market has priced", event: "The stock beats the S&P 500 over the next 91 days", note: `${together}${vWait}`, rows: views.filter((e) => e.g != null).map((e) => ({ s: e.g, y: beat(e), t: e.x })) },
    { id: "umbrella-vs-spy", kind: "score", label: "Valuation umbrella: Mingstreet value against the price", where: "Valuation lab", event: "The stock beats the S&P 500 over the next 91 days", note: `${together}${vWait}`, rows: views.filter((e) => e.w != null).map((e) => ({ s: e.w, y: beat(e), t: e.x })) },
    { id: "umbrella-demand", kind: "score", label: "Valuation umbrella: odds that demand breaks", where: "Valuation lab", event: "Analysts cut the next fiscal year's EPS by 2% or more over the next 91 days", note: `Graded as a ranking, not a chance: the lab's "demand breaks" is a bigger fall than a 2% cut. ${together}${vWait}`, rows: views.filter((e) => e.dw != null && e.c != null).map((e) => ({ s: e.dw, y: e.c <= -0.02 ? 1 : 0, t: e.x })) },
  );
  if (journal) out.push({ id: "event-moves", kind: "range", claimed: 0.58, label: "Event desk: the move priced by a company event", where: "Event desk", event: "The stock's move to that expiry stays inside the average move options held", note: "An average-sized move should hold about 58% of outcomes, not half: most moves are small and a few are large.", rows: eventMoveRows(journal, barsOf) });
  if ((journal || []).some?.((e) => e?.predicted?.expected)) out.push({ id: "macro-moves", kind: "range", claimed: 0.58, label: "Event desk: the S&P 500 move to expect on Fed, CPI, jobs and core PCE days", where: "Event desk", event: "SPY's move that day stays inside the expected move", note: "An average-sized move should hold about 58% of days: most are small and a few are large.", rows: macroMoveRows(journal) });
  return out;
}
