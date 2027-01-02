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
// The weekly parts (2027-01-11, ENGINES_CORE_WEEKLY): each engine's money is
// split into four equal parts, and each part has its own monthly check: at the
// month-end close and 5, 10 and 15 sessions after it (standParts below). One
// part trades a week, so the result no longer hangs on one day of the month.
//
// Pure. No network, no AI. Nothing here reads a Top Picks grade.

import { ENGINES } from "./config.mjs";
import { volScale } from "./hedge.mjs";
import { isNeverTrade } from "../never-trade.mjs";
import { openSharesOf } from "./contracts.mjs";
import { addSessions, nextTradingDate, previousTradingDate } from "../us-equity-calendar.mjs";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const r4 = (x) => Math.round(x * 10000) / 10000;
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
  if (weeklyOn(spec, today)) return standParts(es, id, views, ctx, { today, spec });
  if (es.core?.parts) monthlyAgain(es, today);
  const read = coreRead(id, views, ctx, spec, es.core), key = coreKey(spec);
  const later = read && (!es.core || String(es.core.month) < read.month);
  const switched = read && !later && es.core && String(es.core.month) === read.month && (es.core.rulesKey ?? null) !== key;
  // A read that had funds missing (no current history this run, the
  // rotation) is replaced in the same month by a later run that sees more of
  // them, so one failed fetch on the first run of a month does not fix the
  // whole month's target. The month's log line is rewritten, not repeated.
  // So is one read before the month's last close had come (2027-01-02): SPY's
  // own (`asOf` moves on), or a fund's (`reads.late`).
  const fuller = read && !later && es.core && String(es.core.month) === read.month
    && String(read.asOf) >= String(es.core.asOf) && (String(read.asOf) > String(es.core.asOf) || gapsIn(es.core).length > gapsIn(read).length);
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
// The funds a read had no history for, or not their newest close.
const gapsIn = (r) => [...(r?.reads?.missing || []), ...(r?.reads?.late || [])];
// What the engine's rules want on the latest check in `views`, or null.
// `was`: the target it would replace.
function coreRead(id, views, ctx, spec, was = null) {
  let read = null;
  try {
    read = id === "trend" ? trendRead(views, ctx)
      : id === "momentum" ? momentumRead(views, ctx, { top: spec.top, sectorSwitch: !!spec.sectorSwitch, sectorFunds: spec.sectorFunds || [], sectorTop: spec.sectorTop || 3 })
      : id === "rotation" ? rotationRead(views, ctx, { funds: spec.funds, top: spec.top }) : null;
  } catch { read = null; }
  // The sector switch needs QQQ. It was read last time and has no history this
  // run: keep the stored target until a run that has it, as when SPY is
  // missing (2027-01-02; it used to buy the ten stocks for the month).
  if (read?.reads?.spyAbove && spec.sectorSwitch && !fin(read.reads.qqq) && fin(was?.reads?.qqq)) read = null;
  // The volatility target (2026-11-21): the size every new holding of this
  // month is bought at.
  if (read && read.hold.length && fin(spec.volTarget)) {
    const vs = volScale(views, read.hold, spec.volTarget);
    if (vs) {
      read.vol = vs;
      read.why += vs.scale < 1 ? `. Sized to ${Math.round(vs.scale * 100)}% of each lot: the basket's volatility is ${vs.vol}% a year against a ${vs.target}% target, the rest stays in T-bills` : `. Full size: the basket's volatility is ${vs.vol}% a year, under the ${vs.target}% target`;
    }
  }
  if (read) read.rulesKey = coreKey(spec);
  return read;
}
// The core rebalance and the weekly parts change what is bought and when,
// never what a check picks, so switching them does not make a target be read
// again.
const coreKey = (spec) => String(spec.rules?.key ?? "").replace(/\|(corebal|coreweekly):[^|]*/g, "") || null;

// ---- The weekly parts (2027-01-11, ENGINES_CORE_WEEKLY, `spec.weekly`;
// docs/engines.md "Core engines in weekly parts") ----
//
// `spec.weekly.days` are the sessions after the month-end close each part is
// checked on. Each part keeps its own target ({ month, asOf, hold, setups,
// vol, sized, ... } in es.core.parts) and its own share of every lot
// (`trade.slices`, open shares by part), and does what the whole engine did
// once a month: names it drops are sold, new names are bought at its part of
// the lot, and names it keeps are sized against its part of the lot. A name
// two parts hold is held twice, so a part that drops it sells only its own
// shares.
export const weeklyOn = (spec, today) => Array.isArray(spec?.weekly?.days) && spec.weekly.days.length > 0 && String(today || "") >= spec.weekly.from;

// Every name's closes on the days SPY's calendar puts `off` sessions after a
// month-end, as views the monthly reads take.
function checkViews(views, off) {
  if (!off) return views;
  const cal = views?.SPY?.checks?.(off) || [], out = {};
  if (!cal.length) return null;
  for (const [sym, v] of Object.entries(views)) {
    if (typeof v?.closeOn !== "function") continue;
    let mo = [];
    for (const { m, d } of cal) { const b = v.closeOn(d); if (b?.c > 0) mo.push({ m, d: b.d, c: b.c }); else mo = []; }
    out[sym] = { sym, isEtf: v.isEtf, mo, closes: v.closes };
  }
  return out;
}
const PART_FIELDS = ["engine", "month", "asOf", "since", "hold", "setups", "why", "reads", "ranked", "vol", "top", "sectors", "rulesKey", "prev", "sized"];
const partOf = (t, today) => ({ ...Object.fromEntries(PART_FIELDS.filter((f) => t[f] !== undefined).map((f) => [f, f === "sized" ? structuredClone(t[f]) : t[f]])), again: today });

// The latest day a part's check fell on before `today`, by the exchange's own
// calendar; "" outside the years it covers (the history tests), where SPY's
// closes alone set the days.
function dueCheck(off, today) {
  for (let y = Number(String(today).slice(0, 4)), m = Number(String(today).slice(5, 7)) - 1, i = 0; i < 3; i++, m--) {
    const end = monthEndBefore(y, m), d = off ? addSessions(end, off) : end;
    if (d && d < today) return d;
  }
  return "";
}
const monthEndBefore = (y, m) => previousTradingDate(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10));

// The engine's funds with a year of month-ends to read.
const fundsHad = (views, spec) => ["QQQ", CORE.safe, ...(spec.sectorFunds || []), ...(spec.funds || [])].filter((s, i, all) => all.indexOf(s) === i && (views[s]?.mo?.length || 0) >= 13);
// Bring every part's target up to date: a part is read again at the first run
// after its own check day. The first time, every part starts from the target
// the engine is on, so nothing trades until a part's own check comes.
//
// Data that comes late (the 2027-01-02 repairs, by part): a new check whose
// reading has a fund with no history or no close for that day, when the fund
// had its full history at the part's last reading (`had`: one not launched yet
// is no fault), or that SPY's own last close is still missing from, is not
// traded that day. The part keeps what it holds (`wait`) until a run has
// the data, and from the next day on takes the reading as it is. A check
// already taken is read again when more of its data comes, as a month's is.
function standParts(es, id, views, ctx, { today, spec }) {
  const days = spec.weekly.days, key = coreKey(spec);
  const was = es.core?.parts?.length === days.length ? es.core.parts : es.core ? days.map(() => partOf(es.core, today)) : days.map(() => null);
  const news = [], parts = was.map((p, k) => {
    const cal = days[k] ? views?.SPY?.checks?.(days[k]) : views?.SPY?.mo, last = cal?.length ? cal[cal.length - 1] : null;
    if (!last || (p && String(p.asOf) > last.d)) return p;
    // The same check again (its month) only for the reasons a month's target
    // is read again: other rules, data that was missing or has moved on, a
    // name on the never-trade list.
    const same = !!p && String(p.month) === last.m, redo = same && ((p.rulesKey ?? null) !== key || p.asOf !== last.d || (p.hold || []).some(isNeverTrade));
    if (same && !redo && !gapsIn(p).length) return p;
    const cv = checkViews(views, days[k]), read = cv ? coreRead(id, cv, ctx, spec, p) : null;
    if (!read || read.asOf !== last.d) return p;
    if (same && !redo && !(gapsIn(p).length > gapsIn(read).length)) return p;
    if (p && !same && !(p.wait && p.wait.on < today)) {
      const gone = gapsIn(read).filter((s) => (p.had ? p.had.includes(s) : !gapsIn(p).includes(s)));
      const end = days[k] ? null : monthEndBefore(Number(last.m.slice(0, 4)), Number(last.m.slice(5, 7)));
      if (end && last.d !== end) gone.unshift("SPY");
      if (gone.length) return { ...p, wait: { on: p.wait?.on || today, for: gone } };
    }
    const prev = same ? p.prev || p.hold || [] : p?.hold || [];
    const next = { ...read, since: same ? p.since : today || null, prev, ...(p?.again ? { again: p.again } : {}), ...(same && p.sized ? { sized: p.sized } : {}), had: fundsHad(cv, spec) };
    news.push({ k, same, line: { month: next.month, asOf: next.asOf, since: next.since, part: k, hold: next.hold, in: next.hold.filter((s) => !prev.includes(s)), out: prev.filter((s) => !next.hold.includes(s)), why: next.why } });
    return next;
  });
  for (const { k, same, line } of news) es.coreLog = [line, ...(es.coreLog || []).filter((c) => !(same && c.part === k && c.month === line.month))].slice(0, CORE.logKept * 2);
  // `readOn`: a part whose latest check is in, on a run that has SPY's closes
  // (see readToday below).
  if (views?.SPY?.mo?.length) parts.forEach((p, k) => { if (p && today && String(p.since || "") > dueCheck(days[k], today)) p.readOn = today; });
  if (parts.some(Boolean)) es.core = joinParts(parts);
  return es.core || null;
}
// Was the target this holding is in read or confirmed today? With the weekly
// parts: of every part that has shares of it. Webull tries a missed core buy
// again only then (`targetOn`, coreRetryOk in lib/webull-mirror.mjs).
export function readToday(es, t, today) {
  const parts = es?.core?.parts;
  if (!parts) return es?.core?.readOn === today;
  return parts.some((p, k) => sliceOf(t, k) > 0) && parts.every((p, k) => !(sliceOf(t, k) > 0) || p?.readOn === today);
}
// The engine's target as the page and the book read it: every name a part
// holds, with the reads of the latest check.
function joinParts(parts) {
  const live = parts.filter(Boolean), latest = live.reduce((a, p) => (String(p.asOf) > String(a.asOf) ? p : a)), hold = [], setups = {};
  for (const p of [latest, ...live]) for (const s of p.hold || []) { if (!hold.includes(s)) hold.push(s); setups[s] ??= p.setups?.[s]; }
  const { prev, sized, again, wait, readOn, had, ...rest } = latest;
  return { ...rest, hold, setups, parts };
}
// Switched off: the whole engine is on its month-end part's target again.
// `again` (the day it moved over, here and when the parts start) is in the
// signal keys, so a name already bought or topped up on that target can be
// once more.
function monthlyAgain(es, today) {
  const p = es.core.parts[0];
  if (!p) { es.core = null; return; }
  const { prev, sized, wait, readOn, had, ...rest } = p, now = es.core.hold || [];
  es.core = { ...rest, since: today || null, again: today || null };
  es.coreLog = [{ month: p.month, asOf: p.asOf, since: es.core.since, hold: p.hold, in: [], out: now.filter((s) => !p.hold.includes(s)), why: `Weekly parts off: all of the engine is back on its month-end target. ${p.why}` }, ...(es.coreLog || [])].slice(0, CORE.logKept);
}

// Each part's open shares of a lot. A lot bought before the parts began is
// split evenly; switched off, the split is dropped.
export const sliceOf = (t, k) => Number(t?.slices?.[k]) || 0;
export function splitLots(es, id, open) {
  const n = es?.core?.parts?.length || 0;
  let turn = 0;
  for (const t of open || []) {
    if (t.engine !== id) continue;
    if (!n) { delete t.slices; continue; }
    if (t.slices?.length === n) continue;
    const whole = Math.floor(openSharesOf(t) + 1e-6), each = Math.floor(whole / n);
    t.slices = Array.from({ length: n }, () => each);
    for (let k = 0; k < whole - each * n; k++) t.slices[turn++ % n]++;
    t.slices[0] = r4(t.slices[0] + openSharesOf(t) - whole);
  }
}
// The date a part is checked next (its close; it trades the session after).
export function nextCheck(off, asOf, today) {
  for (let y = Number(String(today).slice(0, 4)), m = Number(String(today).slice(5, 7)) - 1, i = 0; i < 4; i++, m++) {
    const end = monthEndBefore(y, m), d = off ? addSessions(end, off) : end;
    if (d && d >= today && d > String(asOf || "")) return { check: d, trade: nextTradingDate(d) };
  }
  return null;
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
// With the weekly parts: every holding of a part's target that part does not
// hold (`open`: the engine's open trades).
export function evalCore(id, views, es, spec = ENGINES[id], open = []) {
  if (!es?.core?.parts) return targetCands(id, views, es?.core, spec);
  return es.core.parts.flatMap((p, k) => (p ? targetCands(id, views, p, spec, { part: k, of: es.core.parts.length }).filter((c) => !open.some((t) => t.engine === id && t.symbol === c.symbol && sliceOf(t, k) > 0)) : []));
}
function targetCands(id, views, tgt, spec, { part = null, of = 1 } = {}) {
  if (!tgt || !Array.isArray(tgt.hold)) return [];
  const out = [];
  const { lot: whole, scale } = coreLot(tgt, spec), lot = Math.round(whole / of);
  tgt.hold.forEach((sym, k) => {
    const v = views?.[sym];
    if (!v || !(v.spot > 0) || isNeverTrade(sym)) return;
    const setup = tgt.setups?.[sym] || Object.keys(spec.setups)[0];
    const r = (tgt.ranked || []).find((x) => x.symbol === sym);
    const basis = id === "rotation" || setup === "sectors" ? "average 3, 6 and 12-month rise" : "12-1 momentum";
    const reasons = [part == null ? null : `Part ${part + 1} of ${of}, checked at the ${tgt.asOf} close`, tgt.why, r ? `Ranked ${r.rank} of ${tgt.reads?.ranked ?? "?"} on ${basis} (${r.mom >= 0 ? "+" : ""}${r.mom}%)` : null].filter(Boolean);
    out.push({
      engine: id, symbol: sym, side: "call", setup, score: 100 - k, reasons,
      facts: { month: tgt.month, asOf: tgt.asOf, ...(r ? { rank: r.rank, mom: r.mom } : {}), reads: tgt.reads, ...(scale < 1 ? { volScale: scale, vol: tgt.vol.vol, volTarget: tgt.vol.target } : {}) },
      signalKey: `${sym}|${id}|${part == null ? "" : `part${part + 1}|`}${tgt.asOf}${tgt.again ? `|${tgt.again}` : ""}`, signalDate: tgt.asOf, lotUsd: lot,
      ...(part == null ? {} : { part }),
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
// Returns { adds: [{ symbol, usd, ... }], cuts: [{ tradeId, shares, ... }] }.
// `marked` (a Map by trade ID): only a holding whose every lot was marked this
// run is judged. With the weekly parts each part is judged on its own shares
// against its own part of the lot, once per check of that part.
export function coreSizeCheck(id, views, es, spec, open, o = {}) {
  const parts = es?.core?.parts;
  if (!parts) return targetSizeCheck(id, views, es?.core, spec, open, o);
  const all = parts.map((p, k) => targetSizeCheck(id, views, p, spec, (open || []).filter((t) => sliceOf(t, k) > 0), { ...o, part: k, of: parts.length }));
  return { adds: all.flatMap((x) => x.adds), cuts: all.flatMap((x) => x.cuts) };
}
function targetSizeCheck(id, views, tgt, spec, open, { nowIso = null, marked = null, part = null, of = 1 } = {}) {
  const R = spec?.resize, adds = [], cuts = [], own = (t) => (part == null ? openSharesOf(t) : sliceOf(t, part)), at = part == null ? {} : { part };
  if (!R || !fin(spec.lotUsdBefore) || !Array.isArray(tgt?.hold) || !tgt.hold.length || String(tgt.month) < R.from) return { adds, cuts };
  const lot = Math.round(coreLot(tgt, spec).lot / of);
  if (!(lot > 0)) return { adds, cuts };
  const sized = (tgt.sized ||= {});
  for (const sym of tgt.hold) {
    const px = Number(views?.[sym]?.spot);
    if (!(px > 0) || isNeverTrade(sym)) continue;
    // Newest lot first: a cut sells what was bought last.
    const lots = (open || []).filter((t) => t.engine === id && t.symbol === sym).sort((a, b) => String(b.entryDate).localeCompare(String(a.entryDate)));
    if (!lots.length) { sized[sym] ||= { act: "new", lotUsd: lot }; continue; }
    if (marked && !lots.every((t) => marked.has(t.tradeId))) continue;
    const usd = lots.reduce((a, t) => a + own(t), 0) * px;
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
    if (d.act === "add") { adds.push({ symbol: sym, usd: Math.round(gapUsd), heldUsd: Math.round(usd), lotUsd: lot, of: lots[lots.length - 1].tradeId, sized: d, ...at }); continue; }
    for (const t of lots) {
      if (n < 1) break;
      const q = Math.min(n, own(t));
      if (q > 0) { cuts.push({ tradeId: t.tradeId, symbol: sym, shares: q, sized: d, ...at }); n -= q; }
    }
  }
  return { adds, cuts };
}
// What a part's check dropped while another part still holds the name: that
// part's shares of each lot. (A lot no part wants any more closes whole at
// its mark, as "rotate".)
export function partDrops(id, es, open, { marked = null } = {}) {
  const parts = es?.core?.parts, cuts = [];
  if (parts) for (const t of open || []) {
    if (t.engine !== id || !t.slices || (marked && !marked.has(t.tradeId))) continue;
    parts.forEach((p, k) => { if (p && sliceOf(t, k) > 0 && !(p.hold || []).includes(t.symbol)) cuts.push({ tradeId: t.tradeId, symbol: t.symbol, shares: sliceOf(t, k), part: k, drop: true }); });
  }
  return cuts;
}
// One top-up as a candidate for the book's entry path.
export function coreTopUp(id, es, spec, a) {
  const part = Number.isInteger(a.part) ? a.part : null, tgt = part == null ? es.core : es.core.parts[part], $ = (x) => "$" + Math.round(x).toLocaleString("en-US");
  return { engine: id, symbol: a.symbol, side: "call", setup: tgt.setups?.[a.symbol] || Object.keys(spec.setups)[0], score: 100 - tgt.hold.indexOf(a.symbol),
    reasons: [part == null ? `Stays in the ${tgt.month} target and is brought back to the month's size: ${$(a.heldUsd)} held against ${$(a.lotUsd)}`
      : `Part ${part + 1} of ${es.core.parts.length} keeps it at its ${tgt.asOf} check and brings it back to that part's size: ${$(a.heldUsd)} held against ${$(a.lotUsd)}`],
    facts: { month: tgt.month, asOf: tgt.asOf, heldUsd: a.heldUsd, lotUsd: a.lotUsd }, signalKey: `${a.symbol}|${id}|${part == null ? "" : `part${part + 1}|`}size|${tgt.asOf}${tgt.again ? `|${tgt.again}` : ""}`, signalDate: tgt.asOf, lotUsd: a.usd, topUpOf: a.of, ...(part == null ? {} : { part }) };
}

// Put each covered name's place on its view for the thesis check: true =
// in the engine's current target, false = not. Left unset when the engine
// has no target yet (a holding is then kept).
export function markCoreViews(views, id, es) {
  const hold = es?.core?.hold, parts = es?.core?.parts;
  if (!Array.isArray(hold)) return;
  for (const [sym, v] of Object.entries(views || {})) if (v) {
    (v.core ||= {})[id] = hold.includes(sym);
    if (parts) (v.coreParts ||= {})[id] = parts.map((p) => (p ? p.hold.includes(sym) : null));
  }
}

// The page's read of a core engine.
export function coreView(es, open = [], { days = null, today = null } = {}) {
  const t = es?.core || null, held = [...new Set(open.map((x) => x.symbol))];
  return t ? {
    month: t.month, asOf: t.asOf, since: t.since || null, hold: t.hold, setups: t.setups || {}, why: t.why, reads: t.reads || null, ranked: t.ranked || null,
    held, log: (es.coreLog || []).slice(0, t.parts ? 16 : 12), vol: t.vol || null, sectors: !!t.sectors, ...(t.sized ? { sized: t.sized } : {}),
    ...(t.parts ? { parts: t.parts.map((p, k) => ({ day: days?.[k] ?? null, month: p?.month || null, asOf: p?.asOf || null, since: p?.since || null, hold: p?.hold || [], vol: p?.vol?.scale ?? null, ...(p?.sized ? { sized: p.sized } : {}), ...(p?.wait ? { wait: p.wait.for } : {}), next: days ? nextCheck(days[k], p?.asOf, today) : null })) } : {}),
  } : { month: null, hold: [], held, log: [] };
}
