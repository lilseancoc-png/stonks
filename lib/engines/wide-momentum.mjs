// Strategy engines: the wide-list Momentum shadow basket (strategy review
// pack, 2026-12-02; ENGINES_WIDE_MOMENTUM, on unless "0").
//
// The Momentum basket's own monthly rule (lib/engines/core.mjs momentumRead:
// the 10 strongest stocks by 12-month return skipping the last month while
// SPY is above its 10-month average, else TLT when it beat T-bills, else
// T-bills) run on the wide list (about 520 S&P 500 and Nasdaq-100 names; the
// wide tier keeps about two years of their daily closes) instead of the
// covered list, which was picked with hindsight. On the bench a
// hindsight-free list made about 9.9% a year against about 24% on ours, so
// this measures live how much of Momentum's edge is the list.
//
// Paper only: never traded, mirrored or learned from, and it changes nothing
// the engines do. Both baskets are kept the same way (equal weight, bought
// and sold at the last close when the month turns, T-bills at the 12-month
// fed funds rate), so the pair compares like with like; SPY over the same
// span is the yardstick.
//
// Pure. No network, no AI.

import { momentumRead } from "./core.mjs";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);

export const WIDE_MOM = Object.freeze({ top: 10, minNames: 100, kept: 24 });

// Month-end closes from daily rows [{ t, c }] as of a decision during
// `today` (the same rule as features.mjs monthEnds): the last close of each
// month that has ended, the last 14.
export function monthEndsOf(rows, today) {
  const bars = (rows || []).filter((r) => r && r.t && r.t < String(today) && r.c > 0);
  const mo = [];
  for (let j = 0; j < bars.length; j++) {
    const next = bars[j + 1]?.t || String(today);
    if (bars[j].t.slice(0, 7) !== next.slice(0, 7)) mo.push({ m: bars[j].t.slice(0, 7), d: bars[j].t, c: bars[j].c });
  }
  return mo.slice(-14);
}

// Daily closes [{ t, c }] for one name from the wide tier's stored bars
// ({ dates, c: { SYM: [...] } }, lib/wide-tier.mjs barsFor without volume).
export function wideRows(bars, sym) {
  const c = bars?.c?.[sym], d = bars?.dates;
  if (!Array.isArray(c) || !Array.isArray(d)) return [];
  const out = [];
  for (let i = 0; i < d.length; i++) if (c[i] != null && Number(c[i]) > 0) out.push({ t: String(d[i]).slice(0, 10), c: Number(c[i]) });
  return out;
}

// The last close before `today`.
const lastClose = (rows, today) => { for (let j = (rows || []).length - 1; j >= 0; j--) if (rows[j]?.t < today && rows[j].c > 0) return rows[j].c; return null; };

// One basket's book: rotate at a new month, mark otherwise.
// book: { nav, month, hold: [{ symbol, px }], cashFrom }
function stepBasket(book, read, pxOf, cash12, today) {
  const b = book || { nav: 100, month: null, hold: [], months: [] };
  const openRet = () => {
    if (!b.hold.length) return fin(cash12) && b.cashFrom ? (cash12 / 100) * (monthsApart(b.cashFrom, today) / 12) : 0;
    const rs = b.hold.map((h) => { const p = pxOf(h.symbol); return fin(p) && h.px > 0 ? p / h.px - 1 : 0; });
    return rs.reduce((a, x) => a + x, 0) / rs.length;
  };
  if (read && read.month !== b.month) {
    if (b.month) {
      const ret = openRet();
      b.nav = b.nav * (1 + ret);
      b.months = [{ month: b.month, ret: r2(ret * 100), hold: b.hold.map((h) => h.symbol) }, ...(b.months || [])].slice(0, WIDE_MOM.kept);
    }
    b.month = read.month;
    b.hold = (read.hold || []).map((s) => ({ symbol: s, px: pxOf(s) })).filter((h) => fin(h.px) && h.px > 0);
    b.cashFrom = b.hold.length ? null : today;
    b.why = read.why || null;
    b.ranked = read.reads?.ranked ?? null;
  }
  const open = openRet();
  b.navNow = r2(b.nav * (1 + open));
  b.openPct = r2(open * 100);
  return b;
}
function monthsApart(a, b) {
  const ms = Date.parse(String(b).slice(0, 10) + "T12:00:00Z") - Date.parse(String(a).slice(0, 10) + "T12:00:00Z");
  return fin(ms) && ms > 0 ? ms / (86400000 * 30.44) : 0;
}

// One step. st: state.wideMom (or null). views: the run's covered views (SPY,
// QQQ and TLT come from here), ctx: the run's context (ctx.macro.cash12),
// wide: { bars: { dates, c }, members: [symbols] }, barsFor: the bars reader
// (wideRows unless given). Returns the new state, or the old one with `skipped` when the wide
// list is not on hand.
export function stepWideMomentum(st, { views, ctx, wide, barsFor = wideRows, today, neverTrade = () => false }) {
  const prev = st || null;
  const members = Array.isArray(wide?.members) ? wide.members : [];
  if (!wide?.bars || members.length < WIDE_MOM.minNames || typeof barsFor !== "function") return { ...(prev || {}), skipped: `wide list not on hand (${members.length} names)` };
  const rows = {}, fake = {};
  for (const sym of ["SPY", "QQQ", "TLT"]) if (views?.[sym]) fake[sym] = { sym, isEtf: true, mo: views[sym].mo };
  for (const sym of members) {
    if (!sym || fake[sym] || neverTrade(sym)) continue;
    const r = barsFor(wide.bars, sym);
    if (!Array.isArray(r) || r.length < 260) continue;
    rows[sym] = r;
    fake[sym] = { sym, isEtf: false, mo: monthEndsOf(r, today) };
  }
  const read = momentumRead(fake, ctx, { top: WIDE_MOM.top });
  const covRead = momentumRead(views, ctx, { top: WIDE_MOM.top });
  const pxWide = (s) => (rows[s] ? lastClose(rows[s], today) : fin(views?.[s]?.f?.c) ? views[s].f.c : null);
  const pxCov = (s) => (fin(views?.[s]?.f?.c) ? views[s].f.c : null);
  const cash12 = ctx?.macro?.cash12;
  const spyNow = pxCov("SPY");
  const out = {
    since: prev?.since || today, spy0: prev?.spy0 ?? spyNow, asOf: today,
    wide: stepBasket(prev?.wide, read, pxWide, cash12, today),
    covered: stepBasket(prev?.covered, covRead, pxCov, cash12, today),
    names: Object.keys(rows).length,
  };
  out.spyNow = spyNow;
  return out;
}

// The page's block.
export function wideMomentumView(st, { enabled = true } = {}) {
  if (!st) return { on: enabled, started: false };
  const basket = (b) => (b ? { month: b.month, navNow: b.navNow, retPct: fin(b.navNow) ? r1(b.navNow - 100) : null, openPct: b.openPct, hold: (b.hold || []).map((h) => h.symbol), why: b.why || null, ranked: b.ranked ?? null, months: (b.months || []).slice(0, 12) } : null);
  return {
    on: enabled, started: true, since: st.since, asOf: st.asOf || null, names: st.names ?? null, skipped: st.skipped || null,
    wide: basket(st.wide), covered: basket(st.covered),
    spy: fin(st.spy0) && fin(st.spyNow) && st.spy0 > 0 ? { from: st.spy0, now: st.spyNow, retPct: r1((st.spyNow / st.spy0 - 1) * 100) } : null,
    note: "Paper only: the Momentum rule on the wide list (about 520 S&P 500 and Nasdaq-100 names) beside the same rule on the covered list, both kept the same way. Never traded or mirrored.",
  };
}
