// Strategy engines: the core engines (2026-11-17; the multi-asset rotation,
// a live paper test, since 2026-11-20). The owner's "beat the
// S&P" plan puts most of the money in a long-only stock core that follows
// trend and momentum, and a smaller options sleeve (the signal engines). The
// rules are the ones that beat holding the S&P 500 in the 1972-2026 and
// 2006-2026 research (engines/beat-sp500-2026-11-17 in the project files):
//
//   Trend follower ("dual momentum" with a T-bill fallback). At each monthly
//   check, compare SPY's and QQQ's return over the last 12 months (month-end
//   closes). Hold the stronger one if it beat T-bills. Otherwise hold TLT if
//   TLT beat T-bills, else hold nothing (cash in T-bills).
//
//   Momentum basket. At each monthly check, rank the covered stocks by their
//   rise from 12 months ago to 1 month ago ("12-1" momentum, which skips the
//   latest month's short-term reversal) and own the ten strongest, equal
//   weight. While SPY closed the month under its 10-month average, own TLT
//   with the whole basket's money instead (or nothing when TLT also trails
//   T-bills).
//
// "Standing" like the Fundamentals rank: the targets are fixed from one
// month-end to the next, so a day's quote cannot reshuffle the book. A holding
// closes as "rotate" only when a monthly check drops it. No stops, no
// targets, no learning, shares only, long only.
//
// The T-bill return is the average fed funds rate over the 12 months
// (ctx.macro.cash12), close to what 3-month bills paid.
//
// The VIX and rates pack (2026-11-21, lib/engines/hedge.mjs): while QQQ
// closes a month under its 10-month average and SPY does not, the Momentum
// basket holds the three strongest non-tech sector funds instead of ten
// stocks (`sectorSwitch`); and a standing basket with a `volTarget` buys each
// new monthly holding at min(1, target / the basket's trailing 126-session
// volatility) of its lot, the rest left in T-bills.
//
// The core rebalance (2026-12-22, ENGINES_CORE_RESIZE): a holding that stays
// in the target from one month to the next is brought back to the month's
// size once, at the first run that sees it after the monthly read, when it is
// more than 20% away from it (coreSizeCheck below).
//
// Pure. No network, no AI. Nothing here reads a Top Picks grade.

import { ENGINES } from "./config.mjs";
import { volScale } from "./hedge.mjs";
import { isNeverTrade } from "../never-trade.mjs";
import { openSharesOf } from "./contracts.mjs";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const pctTxt = (x) => (fin(x) ? `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%` : "n/a");

export const CORE = Object.freeze({
  safe: "TLT",          // the Treasuries fund
  indexes: Object.freeze(["SPY", "QQQ"]),
  minRanked: 20,        // the basket needs at least this many ranked stocks
  rankedShown: 20,      // ranked rows kept for the page
  logKept: 24,          // monthly checks kept on the engine's state
});

// 12-month return from month-end closes (13 of them), or null.
export function ret12(mo) {
  if (!Array.isArray(mo) || mo.length < 13) return null;
  const a = mo[mo.length - 13].c, b = mo[mo.length - 1].c;
  return a > 0 && b > 0 ? b / a - 1 : null;
}
// From 12 months ago to 1 month ago (the latest month left out).
export function ret12skip1(mo) {
  if (!Array.isArray(mo) || mo.length < 13) return null;
  const a = mo[mo.length - 13].c, b = mo[mo.length - 2].c;
  return a > 0 && b > 0 ? b / a - 1 : null;
}
// The average of the last 10 month-end closes.
export function avg10(mo) {
  if (!Array.isArray(mo) || mo.length < 10) return null;
  const xs = mo.slice(-10).map((x) => x.c);
  return xs.every((x) => x > 0) ? xs.reduce((a, b) => a + b, 0) / 10 : null;
}
// The month every read is for: the latest month SPY has closed.
function monthOf(views) {
  const mo = views?.SPY?.mo;
  return Array.isArray(mo) && mo.length ? mo[mo.length - 1] : null;
}
// A view's month-end series, only when it is current with SPY's month.
function moOf(views, sym, month) {
  const mo = views?.[sym]?.mo;
  return Array.isArray(mo) && mo.length && mo[mo.length - 1].m === month ? mo : null;
}

// Funds whose month-end close had not come yet when they were read: their
// newest close is older than SPY's. Named (`reads.late`), so a later run of
// the month reads them again (2027-01-02; standCore below).
const lateOf = (views, me, syms) => syms.filter((s) => { const mo = moOf(views, s, me.m); return !!mo && String(mo[mo.length - 1].d) < String(me.d); });
const gapsOf = (late, missing = []) => ({ ...(missing.length ? { missing } : {}), ...(late.length ? { late } : {}) });

// Treasuries while they beat T-bills, else nothing (T-bills).
function safeRead(views, month, cash) {
  const tlt = ret12(moOf(views, CORE.safe, month));
  return { tlt, hold: fin(tlt) && tlt * 100 > cash ? CORE.safe : null, missing: fin(tlt) ? [] : [CORE.safe] };
}

// The trend follower's read for the latest closed month, or null when a
// number it needs is missing (the engine then keeps its stored target).
export function trendRead(views, ctx) {
  const me = monthOf(views), cash = ctx?.macro?.cash12;
  if (!me || !fin(cash)) return null;
  const spy = ret12(moOf(views, "SPY", me.m)), qqq = ret12(moOf(views, "QQQ", me.m));
  if (!fin(spy) || !fin(qqq)) return null;
  const best = qqq > spy ? "QQQ" : "SPY", bestRet = best === "QQQ" ? qqq : spy;
  const safe = safeRead(views, me.m, cash);
  let hold = null, setup = null, why;
  if (bestRet * 100 > cash) { hold = best; setup = "index"; why = `${best} rose ${pctTxt(bestRet)} over 12 months, more than ${best === "QQQ" ? "SPY" : "QQQ"} (${pctTxt(best === "QQQ" ? spy : qqq)}) and more than T-bills (${r1(cash)}%)`; }
  else if (safe.hold) { hold = safe.hold; setup = "bonds"; why = `Neither index fund beat T-bills (${r1(cash)}%) over 12 months (SPY ${pctTxt(spy)}, QQQ ${pctTxt(qqq)}); TLT did (${pctTxt(safe.tlt)})`; }
  else why = `Neither index fund nor TLT beat T-bills (${r1(cash)}%) over 12 months (SPY ${pctTxt(spy)}, QQQ ${pctTxt(qqq)}, TLT ${pctTxt(safe.tlt)}): holding T-bills (cash)`;
  return {
    engine: "trend", month: me.m, asOf: me.d, hold: hold ? [hold] : [], setups: hold ? { [hold]: setup } : {}, why,
    reads: { SPY: r1(spy * 100), QQQ: r1(qqq * 100), TLT: r1(fin(safe.tlt) ? safe.tlt * 100 : null), cash: r2(cash), ...gapsOf(lateOf(views, me, ["QQQ", CORE.safe]), setup === "index" ? [] : safe.missing) },
  };
}

// The momentum basket's read for the latest closed month, or null.
// The fund scores the rotation engine uses (average 3, 6 and 12-month rise,
// above the 10-month average, ahead of T-bills), for any list of funds.
function fundRows(views, month, cash, funds) {
  const rows = [], missing = [];
  for (const sym of funds) {
    const mo = moOf(views, sym, month);
    const r3 = retK(mo, 3), r6 = retK(mo, 6), r12 = retK(mo, 12), a10 = avg10(mo);
    if (!fin(r3) || !fin(r6) || !fin(r12) || !fin(a10)) { missing.push(sym); continue; }
    const c = mo[mo.length - 1].c;
    rows.push({ symbol: sym, score: (r3 + r6 + r12) / 3, r3, r6, r12, above: c >= a10, beatCash: r12 * 100 > cash });
  }
  rows.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return { rows, missing };
}
const fundRow = (r) => ({ symbol: r.symbol, rank: r.rank, mom: r1(r.score * 100), r3: r1(r.r3 * 100), r6: r1(r.r6 * 100), r12: r1(r.r12 * 100), above: r.above, beatCash: r.beatCash });

export function momentumRead(views, ctx, { top = ENGINES.momentum?.top || 10, sectorSwitch = false, sectorFunds = [], sectorTop = 3 } = {}) {
  const me = monthOf(views), cash = ctx?.macro?.cash12;
  if (!me || !fin(cash)) return null;
  const spyMo = moOf(views, "SPY", me.m), a10 = avg10(spyMo);
  if (!spyMo || !fin(a10)) return null;
  const spyC = spyMo[spyMo.length - 1].c, above = spyC >= a10;
  const ranked = [];
  for (const [sym, v] of Object.entries(views || {})) {
    if (!v || v.isEtf) continue;
    const m = ret12skip1(moOf(views, sym, me.m));
    if (fin(m)) ranked.push({ symbol: sym, mom: m });
  }
  if (ranked.length < CORE.minRanked) return null;
  ranked.sort((a, b) => b.mom - a.mom || (a.symbol < b.symbol ? -1 : 1));
  ranked.forEach((r, i) => { r.rank = i + 1; });
  const safe = safeRead(views, me.m, cash);
  // The non-tech sector switch (2026-11-21): SPY above its 10-month average
  // but QQQ under its own.
  const qqqMo = moOf(views, "QQQ", me.m), q10 = avg10(qqqMo), qqqC = qqqMo ? qqqMo[qqqMo.length - 1].c : null;
  const qqqUnder = fin(q10) && fin(qqqC) && qqqC < q10;
  let sec = null;
  if (above && sectorSwitch && qqqUnder) {
    sec = fundRows(views, me.m, cash, sectorFunds);
    // Too few funds with a current history (the wide tier's bars did not
    // load): the basket stays on stocks this month, and says so.
    if (sec.rows.length < Math.min(sectorFunds.length, sectorTop + 3)) sec = { ...sec, short: true };
  }
  let hold, setups = {}, why;
  if (sec && !sec.short) {
    const picks = sec.rows.slice(0, sectorTop);
    hold = picks.filter((r) => r.above && r.beatCash).map((r) => r.symbol);
    for (const s of hold) setups[s] = "sectors";
    const failed = picks.filter((r) => !hold.includes(r.symbol)).map((r) => r.symbol);
    why = `QQQ closed the month ${pctTxt(qqqC / q10 - 1)} under its 10-month average while SPY is ${pctTxt(spyC / a10 - 1)} above its own: the basket holds the ${sectorTop} strongest non-tech sector funds (${picks.map((r) => `${r.symbol} ${pctTxt(r.score)}`).join(", ")})${hold.length ? `: ${hold.join(", ")}` : ": none passed both checks, so T-bills"}${failed.length && hold.length ? `; ${failed.join(" and ")} left in T-bills` : ""}`;
  } else if (above) {
    hold = ranked.slice(0, top).map((r) => r.symbol);
    for (const s of hold) setups[s] = "top-10";
    why = `SPY closed the month ${pctTxt(spyC / a10 - 1)} above its 10-month average: holding the ${top} strongest of ${ranked.length} ranked stocks`;
    if (sec?.short) why += ` (QQQ is under its 10-month average, but only ${sec.rows.length} sector funds had a current history, so the switch to sector funds waits)`;
  } else if (safe.hold) {
    hold = [safe.hold]; setups = { [safe.hold]: "safe" };
    why = `SPY closed the month ${pctTxt(spyC / a10 - 1)} under its 10-month average: the basket's money goes to TLT, which beat T-bills over 12 months (${pctTxt(safe.tlt)} against ${r1(cash)}%)`;
  } else {
    hold = [];
    why = `SPY closed the month ${pctTxt(spyC / a10 - 1)} under its 10-month average and TLT trailed T-bills (${pctTxt(safe.tlt)} against ${r1(cash)}%): holding T-bills (cash)`;
  }
  return {
    engine: "momentum", month: me.m, asOf: me.d, hold, setups, why, top,
    reads: { spy: r2(spyC), spyAvg10: r2(a10), spyAbove: above, TLT: r1(fin(safe.tlt) ? safe.tlt * 100 : null), cash: r2(cash), ranked: ranked.length,
      ...(fin(q10) ? { qqq: r2(qqqC), qqqAvg10: r2(q10), qqqAbove: !qqqUnder } : {}), ...(sec ? { sectorsRanked: sec.rows.length } : {}),
      ...gapsOf(lateOf(views, me, above ? (sectorSwitch ? ["QQQ", ...(sec ? sectorFunds : [])] : []) : [CORE.safe]), sec ? sec.missing : above ? [] : safe.missing) },
    ranked: sec && !sec.short ? sec.rows.map(fundRow) : ranked.slice(0, CORE.rankedShown).map((r) => ({ symbol: r.symbol, rank: r.rank, mom: r1(r.mom * 100) })),
    ...(sec && !sec.short ? { sectors: true } : {}),
  };
}

// Return over the last k months from month-end closes (k+1 of them), or null.
export function retK(mo, k) {
  if (!Array.isArray(mo) || mo.length < k + 1) return null;
  const a = mo[mo.length - 1 - k].c, b = mo[mo.length - 1].c;
  return a > 0 && b > 0 ? b / a - 1 : null;
}

// The multi-asset rotation's read (2026-11-20, a live paper test): every fund
// on its list scored by the average of its 3, 6 and 12-month returns; the
// `top` strongest that are above their 10-month average and beat T-bills over
// 12 months are held, equal weight. A fund that fails either check leaves its
// place in T-bills (cash). A fund with no current month-end history is left
// out (and named). Null when SPY's month or the T-bill rate is missing.
export function rotationRead(views, ctx, { funds = ENGINES.rotation?.funds || [], top = ENGINES.rotation?.top || 3 } = {}) {
  const me = monthOf(views), cash = ctx?.macro?.cash12;
  if (!me || !fin(cash)) return null;
  const { rows, missing } = fundRows(views, me.m, cash, funds);
  if (rows.length < Math.min(funds.length, top + 3)) return null;
  // The never-trade list (lib/never-trade.mjs, 2026-11-23): a listed fund
  // (USO) is still ranked and shown as a gauge but never held; the next fund
  // down takes its place.
  const barred = rows.filter((r) => isNeverTrade(r.symbol) && r.rank <= top).map((r) => r.symbol);
  const picks = rows.filter((r) => !isNeverTrade(r.symbol)).slice(0, top), hold = picks.filter((r) => r.above && r.beatCash).map((r) => r.symbol);
  const setups = Object.fromEntries(hold.map((s) => [s, "top-3"]));
  const failed = picks.filter((r) => !hold.includes(r.symbol)).map((r) => `${r.symbol} (${!r.above ? "under its 10-month average" : `12 months ${pctTxt(r.r12)}, not ahead of T-bills`})`);
  const barTxt = barred.length ? ` (${barred.join(" and ")} ranked in the top ${top} but ${barred.length > 1 ? "are" : "is"} on the never-trade list, read as a gauge only)` : "";
  const why = hold.length
    ? `The ${top} strongest of ${rows.length} funds by average 3, 6 and 12-month rise${barTxt}: ${picks.map((r) => `${r.symbol} ${pctTxt(r.score)}`).join(", ")}. Holding ${hold.join(", ")}${failed.length ? `; ${failed.join(" and ")} left in T-bills` : ""}`
    : `None of the ${top} strongest funds (${picks.map((r) => r.symbol).join(", ")}) passed both checks${barTxt}: holding T-bills (cash)`;
  return {
    engine: "rotation", month: me.m, asOf: me.d, hold, setups, why, top,
    reads: { cash: r2(cash), ranked: rows.length, ...gapsOf(lateOf(views, me, funds), missing) },
    ranked: rows.map(fundRow),
  };
}

// Bring a core engine's standing target up to date. A new read replaces the
// stored one only when it is for a later month; a read that cannot be made
// (a number missing this run) keeps the stored target. Returns the target.
// `spec` is the engine as run (engineSpecs: an Owner Settings switch may
// have turned the sector switch or the volatility target off). A target made
// under other switches (`rulesKey`) is read again the same month.
export function standCore(es, id, views, ctx, { today, spec = ENGINES[id] } = {}) {
  let read = null;
  try {
    read = id === "trend" ? trendRead(views, ctx)
      : id === "momentum" ? momentumRead(views, ctx, { top: spec.top, sectorSwitch: !!spec.sectorSwitch, sectorFunds: spec.sectorFunds || [], sectorTop: spec.sectorTop || 3 })
      : id === "rotation" ? rotationRead(views, ctx, { funds: spec.funds, top: spec.top }) : null;
  } catch { read = null; }
  // The sector switch needs QQQ. It was read last time and has no history this
  // run: keep the stored target until a run that has it, as when SPY is
  // missing (2027-01-02; it used to buy the ten stocks for the month).
  if (read?.reads?.spyAbove && spec.sectorSwitch && !fin(read.reads.qqq) && fin(es.core?.reads?.qqq)) read = null;
  // The volatility target (2026-11-21): the size every new holding of this
  // month is bought at.
  if (read && read.hold.length && fin(spec.volTarget)) {
    const vs = volScale(views, read.hold, spec.volTarget);
    if (vs) {
      read.vol = vs;
      read.why += vs.scale < 1 ? `. Sized to ${Math.round(vs.scale * 100)}% of each lot: the basket's volatility is ${vs.vol}% a year against a ${vs.target}% target, the rest stays in T-bills` : `. Full size: the basket's volatility is ${vs.vol}% a year, under the ${vs.target}% target`;
    }
  }
  // The core rebalance changes what is bought, never what is held, so
  // switching it does not make this month's target be read again.
  const key = String(spec.rules?.key ?? "").replace(/\|corebal:[^|]*/, "") || null;
  if (read) read.rulesKey = key;
  const later = read && (!es.core || String(es.core.month) < read.month);
  const switched = read && !later && es.core && String(es.core.month) === read.month && (es.core.rulesKey ?? null) !== key;
  // A read that had funds missing (no current history this run, the
  // rotation) is replaced in the same month by a later run that sees more of
  // them, so one failed fetch on the first run of a month does not fix the
  // whole month's target. The month's log line is rewritten, not repeated.
  // So is one read before the month's last close had come (2027-01-02): SPY's
  // own (`asOf` moves on), or a fund's (`reads.late`).
  const gaps = (r) => (r?.reads?.missing || []).length + (r?.reads?.late || []).length;
  const fuller = read && !later && es.core && String(es.core.month) === read.month
    && String(read.asOf) >= String(es.core.asOf) && (String(read.asOf) > String(es.core.asOf) || gaps(es.core) > gaps(read));
  // A stored target that holds a never-trade name (USO in Rotation's target
  // when the list started, 2026-11-23) is read again the same month.
  const barred = read && !later && es.core && String(es.core.month) === read.month && (es.core.hold || []).some(isNeverTrade);
  if (later || fuller || switched || barred) {
    const redo = fuller || switched || barred;
    const rest = redo ? (es.coreLog || []).slice(1) : (es.coreLog || []);
    const prev = redo ? (rest[0]?.hold || []) : (es.core?.hold || []);
    es.core = { ...read, since: redo ? es.core.since : today || null, ...(redo && es.core.sized ? { sized: es.core.sized } : {}) };
    es.coreLog = [{ month: read.month, asOf: read.asOf, since: es.core.since, hold: read.hold, in: read.hold.filter((s) => !prev.includes(s)), out: prev.filter((s) => !read.hold.includes(s)), why: read.why }, ...rest].slice(0, CORE.logKept);
  }
  // The day this target was last read or confirmed. Webull tries a missed
  // core buy again only after that day's read (coreRetryOk, `targetOn`).
  if (read && es.core) es.core.readOn = today || null;
  return es.core || null;
}

// The dollars each holding of this month's target is bought at. The basket's
// money: one safe holding takes all of it, a sector fund a third of it
// (Momentum's sector switch), a stock one lot. Then the volatility target's
// size, while the switch is on.
export function coreLot(tgt, spec) {
  const first = tgt.setups?.[tgt.hold[0]];
  const base = tgt.hold.length === 1 && first === "safe" ? spec.lotUsd * (spec.top || 1)
    : first === "sectors" ? spec.lotUsd * (spec.top || 1) / (spec.sectorTop || 3) : spec.lotUsd;
  const scale = fin(spec.volTarget) && fin(tgt.vol?.scale) ? Math.max(0.1, Math.min(1, tgt.vol.scale)) : 1;
  return { lot: Math.round(base * scale), scale };
}

// Candidates: every target holding the engine does not hold yet. The book's
// usual rules then apply (one trade per name, slots, the signal used once).
export function evalCore(id, views, es, spec = ENGINES[id]) {
  const tgt = es?.core;
  if (!tgt || !Array.isArray(tgt.hold)) return [];
  const out = [];
  const { lot, scale } = coreLot(tgt, spec);
  tgt.hold.forEach((sym, k) => {
    const v = views?.[sym];
    if (!v || !(v.spot > 0) || isNeverTrade(sym)) return;
    const setup = tgt.setups?.[sym] || Object.keys(spec.setups)[0];
    const r = (tgt.ranked || []).find((x) => x.symbol === sym);
    const basis = id === "rotation" || setup === "sectors" ? "average 3, 6 and 12-month rise" : "12-1 momentum";
    const reasons = [tgt.why, r ? `Ranked ${r.rank} of ${tgt.reads?.ranked ?? "?"} on ${basis} (${r.mom >= 0 ? "+" : ""}${r.mom}%)` : null].filter(Boolean);
    out.push({
      engine: id, symbol: sym, side: "call", setup, score: 100 - k, reasons,
      facts: { month: tgt.month, asOf: tgt.asOf, ...(r ? { rank: r.rank, mom: r.mom } : {}), reads: tgt.reads, ...(scale < 1 ? { volScale: scale, vol: tgt.vol.vol, volTarget: tgt.vol.target } : {}) },
      signalKey: `${sym}|${id}|${tgt.asOf}`, signalDate: tgt.asOf, lotUsd: lot,
    });
  });
  return out;
}

// The core rebalance (2026-12-22, ENGINES_CORE_RESIZE, `spec.resize`). Until
// then a holding kept the dollars it opened with for as long as the target
// kept it, so after the lots became a share of the account (2026-12-02) the
// old $10,000 to $50,000 holdings would have stayed small for a median of 11
// months. Each name held from before is judged once a month, at the first run
// that has its price after the monthly read: over `add` under the month's lot
// it is topped up, over `trim` over it it is cut back, else it is left alone
// until the next monthly read. The verdict is kept on the target (`sized`),
// so a price move later in the month never starts a trade; an order that
// could not go yet (paused, an account cap) is tried again at later runs.
// Only with the lot set from the account (navSpecs, `lotUsdBefore`).
// Returns { adds: [{ symbol, usd, ... }], cuts: Map(tradeId -> shares) }.
// `marked` (a Map by trade ID): only a holding whose every lot was marked this
// run is judged.
export function coreSizeCheck(id, views, es, spec, open, { nowIso = null, marked = null } = {}) {
  const R = spec?.resize, tgt = es?.core, adds = [], cuts = new Map();
  if (!R || !fin(spec.lotUsdBefore) || !Array.isArray(tgt?.hold) || !tgt.hold.length || String(tgt.month) < R.from) return { adds, cuts };
  const { lot } = coreLot(tgt, spec);
  if (!(lot > 0)) return { adds, cuts };
  const sized = (tgt.sized ||= {});
  for (const sym of tgt.hold) {
    const px = Number(views?.[sym]?.spot);
    if (!(px > 0) || isNeverTrade(sym)) continue;
    // Newest lot first: a cut sells what was bought last.
    const lots = (open || []).filter((t) => t.engine === id && t.symbol === sym).sort((a, b) => String(b.entryDate).localeCompare(String(a.entryDate)));
    if (!lots.length) { sized[sym] ||= { act: "new", lotUsd: lot }; continue; }
    if (marked && !lots.every((t) => marked.has(t.tradeId))) continue;
    const usd = lots.reduce((a, t) => a + openSharesOf(t), 0) * px;
    if (!sized[sym]) {
      const gap = usd / lot - 1;
      const act = fin(R.add) && gap < -R.add ? "add" : fin(R.trim) && gap > R.trim ? "trim" : "keep";
      sized[sym] = { act, at: nowIso, heldUsd: Math.round(usd), lotUsd: lot };
    }
    const d = sized[sym];
    if (d.done || (d.act !== "add" && d.act !== "trim")) continue;
    const gapUsd = d.act === "add" ? lot - usd : usd - lot;
    let n = Math.floor(gapUsd / px);
    if (n < 1 || n * px < R.minUsd) { d.done = nowIso; d.shares = 0; continue; }
    if (d.act === "add") { adds.push({ symbol: sym, usd: Math.round(gapUsd), heldUsd: Math.round(usd), lotUsd: lot, of: lots[lots.length - 1].tradeId }); continue; }
    for (const t of lots) {
      if (n < 1) break;
      const q = Math.min(n, openSharesOf(t));
      if (q > 0) { cuts.set(t.tradeId, q); n -= q; }
    }
  }
  return { adds, cuts };
}
// One top-up as a candidate for the book's entry path.
export function coreTopUp(id, es, spec, a) {
  const tgt = es.core, $ = (x) => "$" + Math.round(x).toLocaleString("en-US");
  return { engine: id, symbol: a.symbol, side: "call", setup: tgt.setups?.[a.symbol] || Object.keys(spec.setups)[0], score: 100 - tgt.hold.indexOf(a.symbol),
    reasons: [`Stays in the ${tgt.month} target and is brought back to the month's size: ${$(a.heldUsd)} held against ${$(a.lotUsd)}`],
    facts: { month: tgt.month, asOf: tgt.asOf, heldUsd: a.heldUsd, lotUsd: a.lotUsd }, signalKey: `${a.symbol}|${id}|size|${tgt.asOf}`, signalDate: tgt.asOf, lotUsd: a.usd, topUpOf: a.of };
}

// Put each covered name's place on its view for the thesis check: true =
// in the engine's current target, false = not. Left unset when the engine
// has no target yet (a holding is then kept).
export function markCoreViews(views, id, es) {
  const hold = es?.core?.hold;
  if (!Array.isArray(hold)) return;
  for (const [sym, v] of Object.entries(views || {})) if (v) (v.core ||= {})[id] = hold.includes(sym);
}

// The page's read of a core engine.
export function coreView(es, open = []) {
  const t = es?.core || null, held = [...new Set(open.map((x) => x.symbol))];
  return t ? {
    month: t.month, asOf: t.asOf, since: t.since || null, hold: t.hold, setups: t.setups || {}, why: t.why, reads: t.reads || null, ranked: t.ranked || null,
    held, log: (es.coreLog || []).slice(0, 12), vol: t.vol || null, sectors: !!t.sectors, ...(t.sized ? { sized: t.sized } : {}),
  } : { month: null, hold: [], held, log: [] };
}
