// Per-engine sizing in units of the account (2026-12-02; owner: "I would want
// the engine to determine their sizing based off their percieved risk and
// strategy"; docs/engines.md "Per-engine NAV sizing").
//
// Every size used to come from fixed dollar numbers ($10,000 risk a trade,
// $3,000 to $50,000 core lots, a $10,000 to $250,000 Webull order range, a
// $1,000,000 open stock cap) that knew nothing of the account's value, so a
// ~$10M paper account ran 1.4% invested with sizes 16x apart. With
// ENGINES_NAV_SIZING on (the default) and an account value known:
//   - each signal engine risks its own share of NAV a trade (NAV.budgets),
//     set by how it trades (stop width, holding time, gap risk, instrument)
//     and how much record backs it, times the Owner Settings scale
//     ENGINES_NAV_RISK_SCALE. A record factor (0.5x to 1.5x, from 30 closed
//     risk-sized trades, at most 0.1x a week) multiplied it too until the
//     steadier engine sizes (NAV.holdDate); it is still counted and shown,
//     and sizes nothing while ENGINES_RECORD_FACTOR_HOLD is on (the default);
//   - the engine still sizes from its own risk measure (stop / ATR for
//     shares, premium at risk for options, the whole premium for Downside
//     puts, a report's typical move when one falls inside the hold) and its
//     own conviction, tape, credit, brake and lead steps, as before;
//   - core holdings are % of NAV sleeves, cut by a volatility target (the
//     Trend follower holds a steady 85% of its sleeve instead, while
//     ENGINES_TREND_STEADY is on, the default);
//   - % of NAV caps hold the book: one share position 3%, one option's
//     premium 0.5% (and at most 10% of the contract's open interest), one
//     name 5%, open risk 6%, option premium 10%, engine stock 75% (in place
//     of the $1,000,000 default when the Owner set none), and the Webull
//     mirror keeps 15% of NAV in cash.
// Off, or no account value (none read in NAV.holdDays days and none set): the
// fixed-dollar sizing exactly.
// Pure: no I/O. The history test never passes an account value.

import { ENGINES, BOOK, NOT_COUNTED } from "./config.mjs";
import { positionUsd, contractsOf } from "./contracts.mjs";
import { tradeUsd } from "./record.mjs";

const fin = Number.isFinite;
const r2 = (x) => Math.round(x * 100) / 100;

export const NAV = Object.freeze({
  // Risk a trade, % of NAV, by engine (before the record factor and scale).
  budgets: Object.freeze({
    reversion: 0.20, macro: 0.20, technicals: 0.12, fundamentals: 0.10,
    flow: 0.08, earnings: 0.08, downside: 0.05,
  }),
  // Top Picks at Webull (the mirror's risk-sized quantity).
  topPicksPct: 0.10,
  // Engines that risk the whole premium on an option (hedge puts).
  wholePremium: Object.freeze(["downside"]),
  // Core sleeves: % of NAV per holding, and the volatility target (a year,
  // as a fraction like HEDGE.volTarget) each is cut to at its monthly read.
  // Momentum keeps its own 35% basket target (ENGINES_VOL_TARGET). The Trend
  // follower's target is used only with ENGINES_TREND_STEADY off: on, it
  // holds `steadySize` (config.mjs, 85%) of its 10%, whatever the volatility.
  core: Object.freeze({
    trend: Object.freeze({ pct: 10, volTarget: 0.15 }),
    momentum: Object.freeze({ pct: 1, volTarget: null }),
    rotation: Object.freeze({ pct: 3, volTarget: 0.15 }),
  }),
  // Per-trade caps, % of NAV.
  sharePosPct: 3,
  optionPremPct: 0.5,
  oiPct: 10,          // contracts at most this % of the contract's open interest
  // Book caps, % of NAV.
  namePct: 5,         // one name across the signal engines
  openRiskPct: 6,     // sum of each open signal trade's risk at entry
  premiumPct: 10,     // option premium held
  // One sector group's open signal-engine long cost (the theme cap, Owner
  // 2026-12-04: measured on the account, not on the other engine longs; was
  // 25% of the open engine longs). Applies while ENGINES_THEME_CAP is on.
  themePct: 10,
  themeDate: "2026-12-04",
  themeEngines: Object.freeze(["earnings", "macro", "technicals", "fundamentals", "flow", "reversion"]),
  stockPct: 75,       // engine stock at cost, core included (when the Owner set no dollar cap)
  cashFloorPct: 15,   // the Webull mirror keeps this much cash
  minOrderUsd: 1000,  // the mirror's smallest stock order (in place of the $10,000 floor)
  orderMaxPct: 11,    // the mirror's largest stock order (a Trend holding is 10%), in place of $250,000
  // A report inside the hold: risk a share at least this times the stock's
  // typical report move (median of the last four).
  reportPad: 1.25,
  // The account value: a fresh read is under this age (calendar days) and
  // inside this move from the last one used unless seen again on a later run day.
  // 5 (audit fix, 2026-12-03; was 3): the mirror reads it at the 11:00 and
  // 15:30 ET runs, which come after the bake, so a Friday read was 3.8 days
  // old at a Tuesday 10:00 ET bake after a Monday holiday (and Thursday to
  // Monday at Christmas and New Year), and the first runs of that day,
  // the month's core reads included, fell back to the fixed-dollar sizes.
  maxAgeDays: 5,
  // No newer read (audit fix, 2026-12-22): the Webull mirror runs on the site,
  // so a paused site saves no account value. The last one read then stands for
  // this many days, with a note, instead of the engines falling back to the
  // fixed-dollar sizes and losing every % cap on day six. 45 covers Vercel's
  // 30-day pause.
  holdDays: 45,
  jumpLo: 0.5, jumpHi: 2,
  navMin: 10000,
  // The date of the per-engine sizing rules step (insertRulesStep).
  rulesDate: "2026-12-02",
  // Steadier engine sizes: the Trend follower's steady size (rules step 32)
  // and the record factor held at 1x (step 33).
  steadyDate: "2026-12-29",
  holdDate: "2027-01-06",
  // The record factor. Counted every week either way; it moves a size only
  // with ENGINES_RECORD_FACTOR_HOLD off.
  factor: Object.freeze({ minN: 30, lo: 0.5, hi: 1.5, perT: 0.25, tCap: 2, step: 0.1, kept: 120 }),
  scaleMin: 0.25, scaleMax: 2,
});

const isOff = (v) => /^(0|off|false|no)$/.test(String(v ?? "").trim().toLowerCase());
export function navSizingOn(env = process.env) { return !isOff(env?.ENGINES_NAV_SIZING); }
export function navRiskScale(env = process.env) {
  const raw = String(env?.ENGINES_NAV_RISK_SCALE ?? "").trim(), n = Number(raw);
  return raw !== "" && fin(n) && n >= NAV.scaleMin && n <= NAV.scaleMax ? n : 1;
}
export function navFallback(env = process.env) {
  const raw = String(env?.ACCOUNT_NAV_USD ?? "").trim(), n = Number(raw);
  return raw !== "" && fin(n) && n >= NAV.navMin ? n : null;
}

// The account value to size from. `account` is the Webull mirror's last read
// ({ nav, asOf }, saved in the ledger); `prev` is state.nav from the last run.
// Returns { nav, source, asOf, why } or { nav: null, why }, and the state to keep.
// In order: a read under maxAgeDays old, the Owner Settings value, the last
// read up to holdDays old (`held: true`), none.
export function chooseNav({ account = null, fallback = null, prev = null, nowMs = Date.now(), today = null } = {}) {
  const st = { ...(prev || {}) };
  const a = account && fin(Number(account.nav)) && Number(account.nav) >= NAV.navMin ? { nav: Number(account.nav), asOf: account.asOf || null } : null;
  const ageDays = a ? (nowMs - Date.parse(a.asOf)) / 86400000 : null;
  if (a && fin(ageDays) && ageDays <= NAV.maxAgeDays && ageDays >= -1) {
    const last = fin(st.used) ? st.used : null;
    const jump = last && (a.nav / last < NAV.jumpLo || a.nav / last > NAV.jumpHi);
    if (!jump) {
      st.used = a.nav; st.source = "webull"; st.asOf = a.asOf; st.pending = null;
      return { nav: a.nav, source: "webull", asOf: a.asOf, state: st };
    }
    // A big jump (an account reset, or a bad read): used once it is read
    // again on a later run day; until then the last value stands.
    if (st.pending && Math.abs(st.pending.nav / a.nav - 1) < 0.02 && st.pending.day && today && st.pending.day < today) {
      st.used = a.nav; st.source = "webull"; st.asOf = a.asOf; st.pending = null;
      return { nav: a.nav, source: "webull", asOf: a.asOf, why: "a new account value, read on two days", state: st };
    }
    if (!st.pending || Math.abs(st.pending.nav / a.nav - 1) >= 0.02) st.pending = { nav: a.nav, day: today };
    return { nav: last, source: st.source || "webull", asOf: st.asOf || null, why: `Webull reads ${Math.round(a.nav).toLocaleString("en-US")}, far from the last value; kept the last one until it is read again on a later day`, state: st };
  }
  if (fin(fallback) && fallback >= NAV.navMin) { st.used = fallback; st.source = "setting"; st.asOf = null; return { nav: fallback, source: "setting", state: st }; }
  if (a && fin(ageDays) && ageDays > NAV.maxAgeDays && ageDays <= NAV.holdDays) {
    // A jump still waiting for its second day keeps the value in use.
    const nav = st.pending && fin(st.used) ? st.used : a.nav, asOf = st.pending && fin(st.used) ? st.asOf || a.asOf : a.asOf;
    st.used = nav; st.source = "webull"; st.asOf = asOf;
    return { nav, source: "webull", asOf, held: true, why: `No new Webull account read for ${Math.floor(ageDays)} days; the last one is used (for up to ${NAV.holdDays} days)`, state: st };
  }
  return { nav: null, why: a ? `the last Webull account read is more than ${NAV.holdDays} days old` : "no Webull account read yet and no ACCOUNT_NAV_USD set", state: st };
}

// The risk a trade took at entry, in dollars. Options: the risk a contract
// times the contracts when the trade was risk sized, else the premium.
// Shares: the risk a share times the shares, else entry minus stop, else
// a tenth of the cost.
export function tradeRiskUsd(t) {
  const c = t?.contract, sz = c?.size || {};
  if (!c) return 0;
  if (c.structure === "shares") {
    const n = Number(c.shares) || 0;
    if (fin(sz.riskPerShare) && n > 0) return sz.riskPerShare * n;
    const px = Number(c.mid) || 0;
    if (fin(t.stopLevel) && px > t.stopLevel) return (px - t.stopLevel) * n;
    return 0.1 * positionUsd(c);
  }
  if (fin(sz.risk1) && sz.risk1 > 0) return sz.risk1 * contractsOf(c);
  return positionUsd(c);
}

// The record factor for one engine: closed risk-sized signal trades (no
// trials, tests or core), each trade's P&L over its risk at entry. From
// `minN` trades the target is 1 + perT x t (t capped at tCap), shrunk toward
// 1 by n / (n + minN), inside [lo, hi]; the factor moves toward it at most
// `step` a week (ISO week of `today`).
export function recordTarget(closed, id) {
  const F = NAV.factor;
  const rows = (closed || []).filter((t) => t.engine === id && !t.trial && !t.test && t.outcome !== "void" && !NOT_COUNTED.has(t.status) && t.contract?.size?.mode === "risk")
    // Newest first on the record, so this is the latest `kept` closes (until
    // 2026-12-22 it took the oldest ones once an engine had more).
    .slice(0, F.kept)
    .map((t) => { const risk = tradeRiskUsd(t), pnl = tradeUsd(t); return risk > 0 && fin(pnl) ? pnl / risk : null; })
    .filter(fin);
  const n = rows.length;
  if (n < F.minN) return { n, t: null, target: 1 };
  const m = rows.reduce((a, x) => a + x, 0) / n, sd = Math.sqrt(rows.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
  const t = sd > 0 ? m / (sd / Math.sqrt(n)) : 0;
  const raw = 1 + F.perT * Math.max(-F.tCap, Math.min(F.tCap, t));
  const shrunk = 1 + (raw - 1) * (n / (n + F.minN));
  return { n, t: r2(t), avgR: r2(m), target: r2(Math.max(F.lo, Math.min(F.hi, shrunk))) };
}
export function isoWeek(day) {
  const d = new Date(String(day).slice(0, 10) + "T12:00:00Z");
  if (!fin(d.getTime())) return null;
  const wd = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wd + 3);
  const y = d.getUTCFullYear(), jan4 = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}
// Steps every signal engine's factor once a week. `prev` = state.navFactor.
export function stepFactors(prev, closed, today) {
  const F = NAV.factor, week = isoWeek(today);
  const out = { week: prev?.week || null, by: { ...(prev?.by || {}) } };
  const stepNow = week && out.week !== week;
  for (const id of Object.keys(NAV.budgets)) {
    const rd = recordTarget(closed, id), cur = fin(out.by[id]?.f) ? out.by[id].f : 1;
    let f = cur;
    if (stepNow) f = r2(cur + Math.max(-F.step, Math.min(F.step, rd.target - cur)));
    out.by[id] = { f, target: rd.target, n: rd.n, t: rd.t, ...(fin(rd.avgR) ? { avgR: rd.avgR } : {}) };
  }
  if (stepNow) out.week = week;
  return out;
}

// The sizing plan for one run: dollars by engine, caps, core lots. `specs` is
// the registry as run (engineSpecs), which says whether the record factor is
// held (`recordHold`, on unless false) and what steady share of its sleeve the
// Trend follower holds (`steadySize`, null = the volatility target).
export function navPlan({ nav, scale = 1, factors = null, source = null, asOf = null, specs = ENGINES }) {
  if (!fin(nav) || nav < NAV.navMin) return null;
  const pct = (p) => (p / 100) * nav;
  const engines = {};
  for (const [id, p] of Object.entries(NAV.budgets)) {
    // What the engine's own record would set; held, it sizes nothing.
    const record = fin(factors?.by?.[id]?.f) ? factors.by[id].f : 1, held = specs?.[id]?.recordHold !== false;
    const f = held ? 1 : record;
    engines[id] = { pct: p, factor: f, ...(held ? { held, record } : {}), scale, budgetUsd: Math.round(pct(p * f * scale)) };
  }
  const core = {};
  for (const [id, c] of Object.entries(NAV.core)) {
    const steady = fin(c.volTarget) && fin(specs?.[id]?.steadySize) ? specs[id].steadySize : null;
    const p = steady ? r2(c.pct * steady) : c.pct;
    core[id] = { pct: p, lotUsd: Math.round(pct(p)), volTarget: steady ? null : c.volTarget, ...(steady ? { steady, ofPct: c.pct } : {}) };
  }
  return {
    nav: Math.round(nav), source, asOf, scale, engines, core,
    topPicksUsd: Math.round(pct(NAV.topPicksPct * scale)),
    caps: {
      sharePosUsd: Math.round(pct(NAV.sharePosPct)), optionPremUsd: Math.round(pct(NAV.optionPremPct)), oiPct: NAV.oiPct,
      nameUsd: Math.round(pct(NAV.namePct)), openRiskUsd: Math.round(pct(NAV.openRiskPct)), premiumUsd: Math.round(pct(NAV.premiumPct)),
      stockUsd: Math.round(pct(NAV.stockPct)), cashFloorUsd: Math.round(pct(NAV.cashFloorPct)), themeUsd: Math.round(pct(NAV.themePct)),
    },
  };
}

// The registry with the plan applied: each signal engine's own budget, the
// whole-premium rule, core lots and volatility targets, and a dated rules
// step on every engine it reaches. Specs not named are returned unchanged.
export function navSpecs(specs, plan) {
  if (!plan) return specs;
  const out = { ...specs };
  for (const [id, spec] of Object.entries(specs)) {
    if (!spec) continue;
    const e = plan.engines[id], c = plan.core[id];
    if (!e && !c) continue;
    const base = spec.rules || { n: 1, key: null };
    const note = e
      ? `New rules (per-engine sizing): each trade risks ${e.pct}% of the account (${usd(e.budgetUsd)} at ${usd(plan.nav)}${e.factor !== 1 ? `, record factor ${e.factor}x` : ""}${plan.scale !== 1 ? `, scale ${plan.scale}x` : ""}) in place of the fixed budget${NAV.wholePremium.includes(id) ? ", counting the whole premium of a put" : ""}; one share position at most ${NAV.sharePosPct}% of the account and one option's premium ${NAV.optionPremPct}%; the book caps are in % of the account. Trades already open keep their size.`
      // The step as it went in on its own day: the Trend follower's steady
      // size (below) came after it.
      : `New rules (per-engine sizing): each holding is ${c.ofPct ?? c.pct}% of the account (${usd(((c.ofPct ?? c.pct) / 100) * plan.nav)} at ${usd(plan.nav)})${NAV.core[id].volTarget ? `, cut at each monthly read when its volatility runs above ${Math.round(NAV.core[id].volTarget * 100)}% a year` : ""}, in place of the fixed ${usd(spec.lotUsd)} lot. Holdings already open keep their size.`;
    let rules = insertRulesStep(base, { date: NAV.rulesDate, note });
    // The theme cap on the account (2026-12-04), a dated step of its own on
    // the engines it reaches.
    if (e && spec.themeCap !== false && NAV.themeEngines.includes(id)) {
      rules = insertRulesStep(rules, { date: NAV.themeDate, note: `New rules (theme cap on the account): no new stock long while its sector group already holds ${NAV.themePct}% of the account (${usd(plan.caps.themeUsd)} at ${usd(plan.nav)}) in open signal-engine longs, in place of 25% of the open engine longs. Trades already open are kept.` });
    }
    // Steadier engine sizes: the record factor held at 1x (rules step 33) and
    // the Trend follower's steady size (step 32).
    if (e) {
      const F = NAV.factor;
      rules = partStep(rules, !!e.held, { date: NAV.holdDate, tag: "flatrecord", name: "record factor held at 1x",
        note: `the engine's own closed trades no longer move its share of the account (from ${F.minN} of them they could, between ${F.lo}x and ${F.hi}x). What they would have set is still counted and shown`,
        off: `the engine's own closed trades move its share of the account again, between ${F.lo}x and ${F.hi}x` });
    } else if (fin(ENGINES[id]?.steadySize)) {
      const target = Math.round(NAV.core[id].volTarget * 100);
      rules = partStep(rules, !!c.steady, { date: NAV.steadyDate, tag: "steadysize", name: "steady size",
        note: `each holding is a steady ${Math.round(ENGINES[id].steadySize * 100)}% of the engine's ${NAV.core[id].pct}% of the account (${usd(c.lotUsd)} at ${usd(plan.nav)}), in place of the cut to ${target}% yearly volatility. A holding already open is topped up to it at the monthly check (the core rebalance) and never trimmed`,
        off: `each holding is ${NAV.core[id].pct}% of the account, cut to ${target}% yearly volatility at the monthly read, again` });
    }
    if (e) out[id] = Object.freeze({ ...spec, navBudgetUsd: e.budgetUsd, ...(NAV.wholePremium.includes(id) ? { navWhole: true } : {}), rules });
    else out[id] = Object.freeze({ ...spec, lotUsd: c.lotUsd, lotUsdBefore: spec.lotUsd, ...(c.volTarget && !fin(spec.volTarget) ? { volTarget: c.volTarget } : {}), rules });
  }
  return out;
}

// A part of the account sizing with its own dated rules step and its own
// switch. On: the step sits at its date and the key does not change, so
// putting it in does not make a core engine read this month's target again
// (standCore). Off: no step, and the key says so (`|tag:off`), so switching it
// either way is logged and, on a core engine, reads the target again.
function partStep(rules, on, { date, tag, name, note, off }) {
  const said = rules.switchNote || "Rules switched in Owner Settings.", Name = name[0].toUpperCase() + name.slice(1);
  if (!on) return Object.freeze({ ...rules, key: `${rules.key ?? ""}|${tag}:off`, switchNote: `${said} ${Name} switched off: ${off}.` });
  return Object.freeze({ ...insertRulesStep(rules, { date, note: `New rules (${name}): ${note}.` }), switchNote: `${said} ${Name} on: ${note}.` });
}

// Puts a rules step in the engine's rules chain at its own date (audit fix,
// 2026-12-03). Per-engine sizing is applied after every dated rules layer, so
// it used to sit on top even of a later step: on 2026-12-03 "one budget per
// signal" (step 18) went in under it, the rules number still rose by one, and
// adoptRules (learn.mjs) logged the sizing note a second time instead of the
// new rule's. Steps dated after this one are kept above it (renumbered), so a
// new step's own note is the one logged when it arrives. The keys are kept as
// they were: this step adds nothing to the key, so the top key is unchanged.
export function insertRulesStep(base, { date, note }) {
  const later = [];
  let rest = base;
  while (rest && typeof rest.date === "string" && rest.date > date && rest.before) { later.unshift(rest); rest = rest.before; }
  let node = Object.freeze({ n: (rest?.n || 1) + 1, date, note, before: rest, key: rest?.key ?? null, switchNote: rest?.switchNote });
  for (const s of later) node = Object.freeze({ ...s, n: node.n + 1, before: node });
  return node;
}

// The sizing input with the plan's per-trade caps (the share and premium caps
// replace the Owner Settings dollar caps while the plan is on; the contract
// caps stay).
export function navSizing(sizing, plan) {
  if (!plan || sizing?.mode !== "risk") return sizing;
  // The book's dollar caps take $1,000 to $1,000,000 (normalizeSharesMaxUsd /
  // normalizePremiumUsd fall back to their defaults outside it), so the
  // account's share is held inside that range.
  const inRange = (v) => Math.max(1000, Math.min(1000000, v));
  const prem = inRange(plan.caps.optionPremUsd);
  return { ...sizing, nav: plan.nav, sharesMaxUsd: inRange(plan.caps.sharePosUsd), maxPremiumUsd: prem, putMaxPremiumUsd: Math.min(prem, sizing.putMaxPremiumUsd ?? prem), oiPct: plan.caps.oiPct };
}

// A stock's typical report move (median of the absolute reaction moves of
// its last four reports, %), or null.
export function typicalReportMove(earn) {
  const rows = [earn?.last, ...(earn?.hist || [])].filter(Boolean).slice(0, 4).map((r) => Math.abs(Number(r.movePct))).filter((x) => fin(x) && x > 0);
  if (rows.length < 2) return null;
  rows.sort((a, b) => a - b);
  const m = rows.length >> 1;
  return rows.length % 2 ? rows[m] : (rows[m - 1] + rows[m]) / 2;
}
// The risk a share counts when a report falls inside the hold, or null.
export function reportRiskPerShare(view, px, holdSessions, exitBy = null) {
  const nx = view?.earn?.next;
  if (!nx || !fin(nx.sessionsUntil) || !(px > 0)) return null;
  if (exitBy && nx.exitBy && exitBy <= nx.exitBy) return null;
  if (fin(holdSessions) && nx.sessionsUntil > holdSessions) return null;
  const mv = typicalReportMove(view.earn);
  return mv ? { perShare: r2((NAV.reportPad * mv / 100) * px), movePct: r2(mv), date: nx.date } : null;
}

// The book caps (signal engines; engine stock counts the core too). `legs`
// are the new trade's contracts. Returns the reason it would pass one, or null.
export function navLimitWhy(plan, open, specs, { symbol, core = false, legs = [], ownerStockCap = false }) {
  if (!plan) return null;
  const C = plan.caps, live = (open || []).filter((t) => !t.closed);
  const sig = live.filter((t) => !specs[t.engine]?.core);
  const add = legs.filter(Boolean);
  const addRisk = add.reduce((a, l) => a + (l.risk || 0), 0);
  const addCost = (kind) => add.filter((l) => (kind === "shares") === (l.contract?.structure === "shares")).reduce((a, l) => a + positionUsd(l.contract), 0);
  const say = (what, cap) => `account cap: ${what} (${usd(cap)}, ${capPct(cap, plan.nav)} of the account) would be passed`;
  if (!core) {
    const risk = sig.reduce((a, t) => a + tradeRiskUsd(t), 0);
    if (risk + addRisk > C.openRiskUsd) return say("open risk", C.openRiskUsd);
    const name = sig.filter((t) => t.symbol === symbol).reduce((a, t) => a + positionUsd(t.contract), 0);
    if (name + addCost("shares") + addCost("options") > C.nameUsd) return say(`${symbol} across the engines`, C.nameUsd);
    const prem = live.filter((t) => t.contract?.structure !== "shares").reduce((a, t) => a + positionUsd(t.contract), 0);
    if (addCost("options") > 0 && prem + addCost("options") > C.premiumUsd) return say("option premium held", C.premiumUsd);
  }
  if (!ownerStockCap && addCost("shares") > 0) {
    const stock = live.filter((t) => t.contract?.structure === "shares").reduce((a, t) => a + positionUsd(t.contract), 0);
    if (stock + addCost("shares") > C.stockUsd) return say("engine stock", C.stockUsd);
  }
  return null;
}

// The page's block.
export function navView(plan, info = null, factors = null) {
  if (!plan) return { on: !!info?.on, nav: null, why: info?.why || null };
  return {
    on: true, nav: plan.nav, source: plan.source, asOf: plan.asOf, scale: plan.scale, why: info?.why || null,
    engines: Object.entries(plan.engines).map(([id, e]) => ({ id, name: ENGINES[id]?.name || id, pct: e.pct, factor: e.factor, ...(e.held ? { held: true, record: e.record } : {}), budgetUsd: e.budgetUsd, n: factors?.by?.[id]?.n ?? 0, t: factors?.by?.[id]?.t ?? null, target: factors?.by?.[id]?.target ?? 1 })),
    core: Object.entries(plan.core).map(([id, c]) => ({ id, name: ENGINES[id]?.name || id, pct: c.pct, lotUsd: c.lotUsd, ...(c.steady ? { steadyPct: Math.round(c.steady * 100), ofPct: c.ofPct } : {}), volTargetPct: fin(c.volTarget) ? Math.round(c.volTarget * 100) : id === "momentum" && fin(ENGINES.momentum?.volTarget) ? Math.round(ENGINES.momentum.volTarget * 100) : null })),
    topPicksUsd: plan.topPicksUsd, caps: plan.caps,
    pcts: { sharePos: NAV.sharePosPct, optionPrem: NAV.optionPremPct, oi: NAV.oiPct, name: NAV.namePct, openRisk: NAV.openRiskPct, premium: NAV.premiumPct, stock: NAV.stockPct, cashFloor: NAV.cashFloorPct },
    before: { riskUsd: BOOK.riskUsd },
  };
}

function usd(x) { return "$" + Math.round(Number(x) || 0).toLocaleString("en-US"); }
function capPct(cap, nav) { return `${Math.round((cap / nav) * 1000) / 10}%`; }
