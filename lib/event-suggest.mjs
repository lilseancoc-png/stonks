// Event desk build D (2026-12-03): defined-risk suggestions going into (and
// just after) the event desk's events, for the Owner to approve, every one
// scored. Plain rules, no AI. Owner-only (event-desk.json `suggest`).
//
// Five kinds (docs/news-pipeline.md "Event suggestions"):
//   protect    a held stock whose bad earnings outcome (its largest past move,
//              repriced on the paper book at Webull sizes) would lose more than
//              one risk budget: at-the-money puts (calls when the book is
//              short the stock), as many as half the stock-equivalent
//              position needs at a 0.5 delta, at most one risk budget of
//              premium. The Earnings engine buys them (2026-12-04).
//   rich-sale  the options price a move 1.3x+ the stock's average past move
//              (6+ past prints): an iron condor with bought wings (short
//              strikes past the implied move, long wings at the largest past
//              move), so the most it can lose is fixed.
//   cheap      priced 0.8x or less: shown only; the Earnings engine's straddle
//              paper trial already trades that side.
//   stand-aside an event whose outcomes are wide with no measured direction:
//              no new directional trade into it.
//   after      after a CPI or jobs release that surprised (z 1+), and only when
//              SPY moved the same way on 75%+ of 4+ recent releases that
//              surprised that way: SPY shares when the way is up and SPY's
//              options are rich or very rich (lib/iv-richness.mjs), else an
//              at-the-money SPY call; a SPY put when the way is down (never
//              short stock). Logged and scored, not traded, since 2026-12-30
//              (Owner Settings ENGINES_REACTION_LOG_ONLY; the Macro engine
//              bought it from 2026-12-04).
// Options or shares, whichever fits the event (owner, 2026-12-04): `vehicle`
// is "option", "shares" or "spread" and `placedBy` names the engine that
// trades it on paper (lib/engines/event-desk-trades.mjs, Owner Settings
// ENGINES_EVENT_DESK), or null for an idea placed by hand (the iron condor:
// the engines send one- and two-leg orders only). This file places nothing.
// Approving or skipping records the Owner's choice (event-desk-decisions.json,
// request-time), which the engines read. Every suggestion is logged at its price whether approved or not and
// scored at its exit (the 11:00 ET run after the event) against doing
// nothing: the option's P/L from the saved chain, paying the ask and
// selling at the bid on the way in and on the way out; shares at the stock
// price less SHARE_COST_PCT each way. A kind with 20+ scored and a
// negative average stops being suggested. No short stock and no naked or
// uncapped option sale anywhere: every sold leg has a bought leg behind it.
//
// Pure. No network, no AI.
import { expiryExitDate, dteOf } from "./engines/contracts.mjs";
import { sessionAfter } from "./engines/straddle.mjs";
import { isNeverTrade, isSharesOnly } from "./never-trade.mjs";
import { eventStartMs } from "./event-desk.mjs";
import { IV_RICHNESS } from "./iv-richness.mjs";

export const SUGGEST_VERSION = 2;
export const SUGGEST_LIMITS = Object.freeze({
  withinDays: 3,      // pre-event suggestions for events this close
  richX: 1.3, cheapX: 0.8, minPrints: 6,
  maxDte: 45,
  maxSpreadPct: 25,   // each leg's bid/ask spread, % of its mid
  minMid: 0.05,
  maxQty: 50,
  afterMinN: 4, afterShare: 0.75, afterZ: 1,
  // Visibility (owner, 2026-12-04: "Doesn't have to be every event just any
  // event we have visibility on"): an engine trades an idea only when the
  // event's time is known and the record behind the idea is deep enough.
  seeMinPrints: 6,
  proveN: 20,         // scored per kind before its record counts
  // Engine-traded options use the engines' own liquidity bar (BOOK.minMid,
  // BOOK.maxSpreadPct in lib/engines/config.mjs), so what is shown is what
  // the engine can buy.
  engineMinMid: 0.3, engineMaxSpreadPct: 18,
  hedgeDelta: 0.5,    // an at-the-money hedge's delta, for the count
  // A protect is judged as a hedge (owner, 2026-12-04): insurance normally
  // costs a little, so it pauses only when its puts lose more than this % of
  // what they cost on average over 20+ scored (the reports moved far less
  // than the options charged), not whenever the average is below zero.
  protectMaxCostPct: 50,
  afterStopX: 2,      // a reaction share trade's stop: this many typical release-day moves
  afterStopMinPct: 1,
  sharesMaxUsd: 250000, // the engines' share cap (BOOK.sharesMaxUsd)
  keepDays: 400, keepMax: 800,
});
export const SUGGEST_KINDS = Object.freeze({
  protect: "Protect a held stock",
  "rich-sale": "Implied move rich: capped premium sale",
  cheap: "Implied move cheap: shown only",
  "stand-aside": "Stand aside",
  after: "After the event: reaction trade",
});
export const SHARE_COST_PCT = 0.05; // per side, a share trade's score
// Which engine trades each kind on paper (null: placed by hand).
export const PLACED_BY = Object.freeze({ protect: "earnings", after: "macro" });
export function suggestOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.EVENTS_SUGGEST ?? "1").trim()); }

const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const r2 = (x) => (num(x) == null ? null : Math.round(x * 100) / 100);
const r1 = (x) => (num(x) == null ? null : Math.round(x * 10) / 10);
const dayMs = 86400000;
const ET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const etDate = (ms) => { const p = Object.fromEntries(ET.formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };

// The 11:00 ET run after the event starts: the event day's when the event
// starts before 11:00, else the next session's.
export function exitMsAfter(startMs) {
  if (num(startMs) == null) return null;
  const d = etDate(startMs);
  const at = (day) => eventStartMs(day, "11:00");
  const same = at(d);
  if (same > startMs) return same;
  const next = sessionAfter(d);
  return next ? at(next) : null;
}

// --- option legs from the saved chain --------------------------------------------
function quote(row, { minMid = SUGGEST_LIMITS.minMid, maxSpreadPct = SUGGEST_LIMITS.maxSpreadPct } = {}) {
  const b = Number(row?.b), a = Number(row?.a);
  if (!(b > 0) || !(a > 0) || a < b) return null;
  const mid = (a + b) / 2;
  if (mid < minMid || ((a - b) / mid) * 100 > maxSpreadPct) return null;
  return { bid: b, ask: a, mid };
}
// The first expiry the spread can be held through its exit (its pre-expiry
// exit day after the exit day), within 45 days.
export function expiryFor(data, exitDay, nowMs) {
  const exps = Object.keys(data?.chains || {}).map(Number).filter((e) => e > 0).sort((a, b) => a - b);
  return exps.find((e) => { const x = expiryExitDate(e), d = dteOf(e, nowMs); return x && x > exitDay && num(d) != null && d > 0 && d <= SUGGEST_LIMITS.maxDte; }) || null;
}
// The quoted strike nearest `target` on one side (calls "c" / puts "p").
function strikeNear(data, exp, side, target, { above = null, bars = undefined } = {}) {
  let best = null;
  for (const row of data?.chains?.[exp]?.[side] || []) {
    const K = Number(row?.s), q = quote(row, bars);
    if (!(K > 0) || !q) continue;
    if (above === true && !(K > target)) continue;
    if (above === false && !(K < target)) continue;
    if (!best || Math.abs(K - target) < Math.abs(best.K - target)) best = { K, q };
  }
  return best;
}
// One leg's quote in a chain now (for the mark at exit), or null.
function legQuote(data, leg) {
  const row = (data?.chains?.[leg.expiry]?.[leg.type === "call" ? "c" : "p"] || []).find((r) => Math.abs(Number(r?.s) - leg.strike) < 1e-6);
  const b = Number(row?.b), a = Number(row?.a);
  return b >= 0 && a > 0 && a >= b ? { bid: b, ask: a, mid: (a + b) / 2 } : null;
}
export function legMid(data, leg) { return legQuote(data, leg)?.mid ?? null; }
// Net price of a set of legs: positive = paid (debit), per share.
// fill: pay the ask on buys, take the bid on sells; mid: both at the mid.
function priceLegs(legs) {
  let fill = 0, mid = 0;
  for (const l of legs) { fill += l.qty * (l.qty > 0 ? l.ask : l.bid); mid += l.qty * l.mid; }
  return { fill: r2(fill), mid: r2(mid) };
}
const leg = (type, exp, k, qty) => ({ type, expiry: exp, strike: k.K, qty, bid: r2(k.q.bid), ask: r2(k.q.ask), mid: r2(k.q.mid) });

// One bought option at the strike nearest the stock, on the engines'
// liquidity bar: what the engine buys (the ask) and the most it can lose.
const ENGINE_BARS = { minMid: SUGGEST_LIMITS.engineMinMid, maxSpreadPct: SUGGEST_LIMITS.engineMaxSpreadPct };
function singleLong(data, exp, type, spot) {
  const k = strikeNear(data, exp, type === "call" ? "c" : "p", spot, { bars: ENGINE_BARS });
  if (!k) return null;
  const legs = [leg(type, exp, k, 1)];
  return { structure: `long ${type}`, legs, debit: r2(k.q.ask), mid: r2(k.q.mid), maxLoss: r2(k.q.ask * 100), maxGain: null };
}
// SPY's options against its own history (the shared rule).
export function ivBandOf(data) {
  const r = data?.ivRank;
  return IV_RICHNESS.classify({ pctile: r?.pctile, iv: r?.iv, rv30: data?.technicals?.volRegime?.rv30 });
}
// Iron condor: short put and call past the implied move, long wings further
// out (at the largest past move, at least one strike past the shorts).
function ironCondor(data, exp, spot, shortPct, wingPct) {
  const sp = strikeNear(data, exp, "p", spot * (1 - shortPct / 100), { above: false });
  const sc = strikeNear(data, exp, "c", spot * (1 + shortPct / 100), { above: true });
  if (!sp || !sc) return null;
  const lp = strikeNear(data, exp, "p", Math.min(spot * (1 - wingPct / 100), sp.K - 1e-6), { above: false });
  const lc = strikeNear(data, exp, "c", Math.max(spot * (1 + wingPct / 100), sc.K + 1e-6), { above: true });
  if (!lp || !lc || !(lp.K < sp.K) || !(lc.K > sc.K)) return null;
  const legs = [leg("put", exp, lp, 1), leg("put", exp, sp, -1), leg("call", exp, sc, -1), leg("call", exp, lc, 1)];
  const p = priceLegs(legs);
  const credit = -p.fill;
  const width = Math.max(sp.K - lp.K, lc.K - sc.K);
  if (!(credit > 0) || credit >= width) return null;
  return { structure: "iron condor", legs, credit: r2(credit), mid: p.mid, width: r2(width), maxLoss: r2((width - credit) * 100), maxGain: r2(credit * 100), breakevens: [r2(sp.K - credit), r2(sc.K + credit)] };
}

// Whether an engine may trade the idea: { ok, why } (ok with no failed check).
function visibilityOf(checks, okWhy) {
  const bad = checks.filter(([ok]) => !ok).map(([, why]) => why);
  return bad.length ? { ok: false, why: bad.join("; ") } : { ok: true, why: okWhy };
}

// --- building the suggestions ---------------------------------------------------------
// cards: the event desk's cards. chains: { SYM: per-ticker data }. book:
// { bySym: { SYM: { netDeltaUsd, worst: { scenario, pnlUsd } } } } from the
// bake's book read at Webull sizes (null = no protect suggestions). recent:
// prediction-odds consensus.recent. journal: the desk's journal entries.
// status: kind -> "paused" for a kind with a negative record.
export function buildSuggestions({ cards = [], chains = {}, book = null, journal = [], odds = null, nowIso, riskUsd = 10000, status = {} } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const out = [];
  // A kind pauses as a whole, and one vehicle of a kind on its own record.
  const paused = (s) => status[s.kind] === "paused" || (s.vehicle && status[`${s.kind}:${s.vehicle}`] === "paused");
  const add = (s) => { if (paused(s)) return; out.push(s); };
  for (const c of cards) {
    // Company events are shown, never turned into a trade idea.
    if (c.kind === "company") continue;
    if (c.startMs == null || c.startMs <= nowMs || c.startMs - nowMs > SUGGEST_LIMITS.withinDays * dayMs) continue;
    const exitMs = exitMsAfter(c.startMs);
    if (!exitMs) continue;
    const exitDay = etDate(exitMs);
    const base = { event: c.id, eventLabel: c.label, eventDate: c.date, startMs: c.startMs, exitMs, exitDay };
    if (c.kind === "earnings") {
      const sym = c.sym, data = chains[sym], spot = Number(data?.spot);
      const tradable = !isNeverTrade(sym) && !isSharesOnly(sym) && spot > 0;
      const exp = tradable ? expiryFor(data, exitDay, nowMs) : null;
      // protect
      const b = book?.bySym?.[sym];
      if (b && num(b.worst?.pnlUsd) != null && -b.worst.pnlUsd > riskUsd && exp) {
        const longBook = (b.netDeltaUsd || 0) > 0, type = longBook ? "put" : "call";
        const sp = singleLong(data, exp, type, spot);
        if (sp) {
          // Enough at-the-money options to offset the position at a 0.5
          // delta, but at most one risk budget of premium (at least one).
          const need = Math.round(Math.abs(b.netDeltaUsd) / spot / 100 / SUGGEST_LIMITS.hedgeDelta);
          const afford = Math.floor(riskUsd / (sp.debit * 100));
          const qty = Math.max(1, Math.min(SUGGEST_LIMITS.maxQty, need, afford));
          const held = Math.floor(Number(b.sharesHeld) || 0);
          const vis = visibilityOf([
            [c.time === "AM" || c.time === "PM", "the report time is not known"],
            [(c.n || 0) >= SUGGEST_LIMITS.seeMinPrints, `fewer than ${SUGGEST_LIMITS.seeMinPrints} past prints on file`],
            [num(c.maxAbsPct) != null, "no largest past move on file"],
            [num(c.impliedPct) != null, "no implied move from the options"],
          ], `report time known (${c.time}), ${c.n} past prints, the options price ${c.impliedPct}%`);
          const iv = ivBandOf(data);
          add({ ...base, kind: "protect", sym, qty, spread: sp, spot: r2(spot), vehicle: "option", placedBy: PLACED_BY.protect, visibility: vis,
            trade: { vehicle: "option", side: type, optionType: type, strike: sp.legs[0].strike, expiry: exp, qty, hedgeQty: need },
            why: `${sym}'s ${b.worst.scenario === "down-largest" || b.worst.scenario === "up-largest" ? "largest past move" : "implied move"} would cost the paper book about $${Math.round(-b.worst.pnlUsd).toLocaleString("en-US")}, more than one $${Math.round(riskUsd).toLocaleString("en-US")} risk budget.${qty < need ? ` Full cover needs ${need}; one budget of premium buys ${qty}.` : ""}`,
            vehicleWhy: longBook ? `Bought ${type}s: the loss is the premium. The engines never sell stock short${held > 0 ? ", and one engine can't sell another engine's shares" : ""}.` : `Bought calls cover a book that is short ${sym} through puts.`,
            protects: { netDeltaUsd: Math.round(b.netDeltaUsd), worstUsd: Math.round(b.worst.pnlUsd), scenario: b.worst.scenario },
            ...(held > 0 && longBook ? { alt: `Or trim ${sym} shares before the print by hand (the book holds ${held.toLocaleString("en-US")}${iv.rich ? "; its options are rich, so trimming is the cheaper cover" : ""}).` } : {}),
            costUsd: r2(sp.debit * 100 * qty) });
        }
      }
      // rich-sale / cheap
      if (c.priced === "rich" && (c.n || 0) >= SUGGEST_LIMITS.minPrints && num(c.impliedPct) != null && exp) {
        const wing = Math.max(num(c.maxAbsPct) ?? 0, c.impliedPct * 1.5);
        const ic = ironCondor(data, exp, spot, c.impliedPct, wing);
        if (ic) add({ ...base, kind: "rich-sale", sym, qty: 1, spread: ic, spot: r2(spot), vehicle: "spread", placedBy: null,
          vehicleWhy: "Four legs in one order: the engines send one- and two-leg orders only, so this one is placed by hand.",
          why: `Options price a ${c.impliedPct}% move; ${sym}'s past prints averaged ${c.avgAbsPct}% (${c.impliedVsPast}x). The short strikes sit past the implied move and the bought wings cap the loss.` });
      }
      if (c.priced === "cheap") add({ ...base, kind: "cheap", sym, show: true,
        why: `Options price ${c.impliedPct}% against ${c.avgAbsPct}% on average. The Earnings engine's straddle paper trial trades this side; nothing more here.` });
      // stand-aside: a wide outcome and no measured direction before a print.
      const wide = num(c.impliedPct ?? c.avgAbsPct) != null && (c.impliedPct ?? c.avgAbsPct) >= 5;
      if (wide && c.pick && !c.held) add({ ...base, kind: "stand-aside", sym, sizePct: c.impliedPct ?? c.avgAbsPct,
        why: `${sym} reports with a ${c.impliedPct ?? c.avgAbsPct}% move priced or typical, and nothing on file says which way: no new directional ${sym} trade into the print.` });
    } else {
      // stand-aside on a macro event: release days measurably bigger than
      // other days (10%+ on the record), and the direction depends on a
      // surprise nobody knows yet.
      const t = c.typical;
      if (num(t?.meanAbsPct) != null && num(t?.otherMeanAbsPct) != null && t.meanAbsPct >= t.otherMeanAbsPct * 1.1) add({ ...base, kind: "stand-aside", sym: "SPY", sizePct: t.meanAbsPct,
        why: `${c.label}: the S&P 500 moved ${t.meanAbsPct}% on release days against ${t.otherMeanAbsPct}% on other days (${t.n} since ${t.since}), and which way depends on the surprise: no new directional trade timed into it.` });
    }
  }
  // after: a released CPI or jobs report that surprised, where SPY's
  // past moves on that kind of surprise were mostly one way.
  const recent = Array.isArray(odds?.consensus?.recent) ? odds.consensus.recent : [];
  for (const e of status.after === "paused" ? [] : journal) {
    if (!["cpi-mom", "nfp"].includes(e.kind) || num(e.outcome?.z) == null || Math.abs(e.outcome.z) < SUGGEST_LIMITS.afterZ) continue;
    const startMs = eventStartMs(e.date, e.time || "08:30");
    const exitMs = startMs ? exitMsAfter(startMs + dayMs / 2) : null; // the next session's 11:00
    if (!startMs || nowMs <= startMs || !exitMs || nowMs >= exitMs - 30 * 60000 || etDate(nowMs) !== e.date) continue;
    const series = e.kind === "nfp" ? "KXPAYROLLS" : "KXCPI";
    const sign = Math.sign(e.outcome.z);
    const same = recent.filter((r) => r.series === series && r.release !== e.date && num(r.z) != null && Math.sign(r.z) === sign && Math.abs(r.z) >= SUGGEST_LIMITS.afterZ && num(r.moves?.SPY) != null);
    if (same.length < SUGGEST_LIMITS.afterMinN) continue;
    const up = same.filter((r) => r.moves.SPY > 0).length, share = Math.max(up, same.length - up) / same.length;
    if (share < SUGGEST_LIMITS.afterShare) continue;
    const dir = up * 2 > same.length ? "up" : "down";
    const data = chains.SPY, spot = Number(data?.spot);
    const exitDay = etDate(exitMs);
    const exp = spot > 0 ? expiryFor(data, exitDay, nowMs) : null;
    const typ = e.predicted?.typicalAbsPct || 0.8;
    const id = `after|${e.id}`;
    const why = `${e.label} came in ${sign > 0 ? "above" : "below"} the market's guess (z ${r1(e.outcome.z)}). On ${same.length} recent releases that did the same, SPY closed ${dir} ${Math.round(share * 100)}% of the time (close to close; the part after the first hour is not measured).`;
    // Measured already: a released number, its surprise against the market's
    // guess and 4+ past same-way surprises mostly one way.
    const vis = visibilityOf([], `released ${e.label} with a z ${r1(e.outcome.z)} surprise and ${same.length} past same-way surprises, ${Math.round(share * 100)}% one way`);
    const head = { event: e.id, visibility: vis, eventLabel: e.label, eventDate: e.date, startMs, exitMs, exitDay, kind: "after", sym: "SPY", spot: r2(spot), dir, placedBy: PLACED_BY.after, why, _id: id };
    // Options or shares, whichever fits: up with rich options buys shares
    // (the options charge more than the moves they pay for); otherwise one
    // bought option. Down is always a bought put: never short stock.
    const iv = spot > 0 ? ivBandOf(data) : null;
    if (dir === "up" && iv?.rich) {
      const stopPct = Math.max(SUGGEST_LIMITS.afterStopMinPct, SUGGEST_LIMITS.afterStopX * typ);
      const usd = Math.min(SUGGEST_LIMITS.sharesMaxUsd, riskUsd / (stopPct / 100));
      const n = Math.floor(usd / spot);
      if (!(n > 0)) continue;
      if (paused({ kind: "after", vehicle: "shares" })) continue;
      out.push({ ...head, qty: n, vehicle: "shares",
        shares: { qty: n, entry: r2(spot), stop: r2(spot * (1 - stopPct / 100)), stopPct: r1(stopPct), usd: Math.round(n * spot), riskUsd: Math.round(n * spot * stopPct / 100) },
        trade: { vehicle: "shares", side: "call", stopPct: r1(stopPct) },
        vehicleWhy: `SPY's options are ${iv.label.toLowerCase()} against their own history, so shares: about one $${Math.round(riskUsd).toLocaleString("en-US")} risk budget to a stop ${r1(stopPct)}% down (${SUGGEST_LIMITS.afterStopX} typical release-day moves).` });
      continue;
    }
    const sp = exp ? singleLong(data, exp, dir === "up" ? "call" : "put", spot) : null;
    if (!sp || paused({ kind: "after", vehicle: "option" })) continue;
    const qty = Math.max(1, Math.min(SUGGEST_LIMITS.maxQty, Math.floor(riskUsd / (sp.debit * 100))));
    out.push({ ...head, qty, spread: sp, vehicle: "option",
      trade: { vehicle: "option", side: dir === "up" ? "call" : "put", optionType: dir === "up" ? "call" : "put", strike: sp.legs[0].strike, expiry: exp, qty },
      vehicleWhy: dir === "down" ? "A bought put: the engines never sell stock short, and the loss is the premium." : `SPY's options are ${iv ? iv.label.toLowerCase() : "of unknown price"} against their own history, so a bought call; the loss is the premium.`,
      costUsd: r2(sp.debit * 100 * qty) });
  }
  return out.map(({ _id, ...s }) => ({ id: _id || `${s.kind}|${s.event}`, ...s }));
}

// --- the log and the score ---------------------------------------------------------------
// Keeps every suggestion once (the latest pre-event price stands as the
// entry), then marks it at its exit from the chain then. decisions: the
// Owner's { id: { act, at } } (event-desk-decisions.json).
export function updateSuggestLog(prior, { suggestions = [], chains = {}, journal = [], nowIso, decisions = null } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const byId = new Map((Array.isArray(prior?.log) ? prior.log : []).filter((x) => x?.id).map((x) => [x.id, { ...x }]));
  let added = 0, scored = 0;
  // The entry is the latest pre-event price, except that a suggestion the
  // Owner approved, and a reaction trade, keep the price they were shown at.
  for (const s of suggestions) {
    const have = byId.get(s.id);
    if (have?.score) continue;
    if (!have) added++;
    const frozen = have && (s.kind === "after" || (decisions ? decisions[s.id]?.act === "approve" : have.decision?.act === "approve"));
    byId.set(s.id, { ...(have || {}), ...s, ...(frozen ? { spread: have.spread, shares: have.shares, trade: have.trade, vehicle: have.vehicle, qty: have.qty, entryAt: have.entryAt } : { entryAt: nowIso }), firstSeen: have?.firstSeen || nowIso, lastSeen: nowIso });
  }
  const moves = new Map(journal.map((e) => [e.id, e]));
  for (const x of byId.values()) {
    const d = decisions?.[x.id];
    if (d && (d.act === "approve" || d.act === "skip")) x.decision = { act: d.act, at: d.at || null };
    else if (decisions) delete x.decision; // the Owner cleared it (Undo)
    if (x.score || num(x.exitMs) == null || nowMs < x.exitMs - 30 * 60000) continue;
    if (x.spread?.legs) {
      const data = chains[x.sym];
      const marks = x.spread.legs.map((l) => legQuote(data, l));
      if (marks.some((m) => m == null)) {
        if (nowMs > x.exitMs + 3 * dayMs) { x.score = { unpriced: true, at: nowIso }; scored++; }
        continue;
      }
      // Closing pays the spread too: a bought leg sells at the bid, a sold
      // leg buys back at the ask (the mid exit is kept beside it).
      const exitNet = x.spread.legs.reduce((s, l, i) => s + l.qty * (l.qty > 0 ? marks[i].bid : marks[i].ask), 0);
      const exitMid = x.spread.legs.reduce((s, l, i) => s + l.qty * marks[i].mid, 0);
      const entryNet = x.spread.debit != null ? x.spread.debit : -x.spread.credit;
      const q = (x.qty || 1) * 100;
      const pnl = Math.max(-(x.spread.maxLoss || Infinity) / 100, exitNet - entryNet) * q;
      const risk = (x.spread.maxLoss || 0) * (x.qty || 1);
      x.score = { at: nowIso, exitNet: r2(exitNet), exitMid: r2(exitMid), pnlUsd: r2(pnl), pnlMidUsd: r2((exitMid - entryNet) * q), pnlPctRisk: risk > 0 ? r1(pnl / risk * 100) : null, positive: pnl > 0 };
      // A protect is scored as a hedge too: what the held position did over
      // the same window (its net delta dollars times the stock's move), and
      // the two together.
      const px = Number(chains[x.sym]?.spot), d = num(x.protects?.netDeltaUsd);
      if (x.kind === "protect" && px > 0 && Number(x.spot) > 0 && d != null) {
        const stock = d * (px / Number(x.spot) - 1);
        x.score.hedge = { exitSpot: r2(px), movePct: r1((px / Number(x.spot) - 1) * 100), stockPnlUsd: r2(stock), hedgedPnlUsd: r2(stock + pnl), against: stock < 0 };
      }
      scored++;
    } else if (x.vehicle === "shares" && x.shares) {
      // Shares: bought at the stock price, sold at it at the exit, less
      // SHARE_COST_PCT each way. The stop is not checked between runs.
      const px = Number(chains[x.sym]?.spot);
      if (!(px > 0)) { if (nowMs > x.exitMs + 3 * dayMs) { x.score = { unpriced: true, at: nowIso }; scored++; } continue; }
      const c = SHARE_COST_PCT / 100, n = x.shares.qty, e0 = x.shares.entry;
      const pnl = (px * (1 - c) - e0 * (1 + c)) * n;
      const risk = x.shares.riskUsd || 0;
      x.score = { at: nowIso, exitSpot: r2(px), pnlUsd: r2(pnl), pnlMidUsd: r2((px - e0) * n), pnlPctRisk: risk > 0 ? r1(pnl / risk * 100) : null, positive: pnl > 0 };
      scored++;
    } else if (x.kind === "stand-aside") {
      const e = moves.get(x.event);
      const mv = e?.kind === "earnings" ? e.moves?.[x.sym] : e?.moves?.SPY;
      if (num(mv?.duringPct) == null) { if (nowMs > x.exitMs + 5 * dayMs) { x.score = { unpriced: true, at: nowIso }; scored++; } continue; }
      const size = num(x.sizePct) ?? null;
      x.score = { at: nowIso, movePct: mv.duringPct, positive: size != null ? Math.abs(mv.duringPct) >= size : null };
      scored++;
    } else if (x.kind === "cheap") { x.score = { at: nowIso, shownOnly: true }; scored++; }
  }
  const cut = new Date(nowMs - SUGGEST_LIMITS.keepDays * dayMs).toISOString();
  const log = [...byId.values()].filter((x) => String(x.lastSeen || x.firstSeen || "") >= cut)
    .sort((a, b) => String(a.firstSeen).localeCompare(String(b.firstSeen))).slice(-SUGGEST_LIMITS.keepMax);
  return { log, added, scored, record: suggestRecord(log) };
}

// Per kind: scored, positive share, average P/L % of risk; status proving
// (under 20), positive, or paused (20+ with a negative average or, for
// stand-aside, under half positive).
// A suggestion's vehicle (older log rows have none: legs are options).
export const vehicleOf = (x) => x?.vehicle || (x?.shares ? "shares" : x?.spread?.legs ? (x.spread.legs.length > 1 ? "spread" : "option") : null);
function kindStats(log, k, rows) {
  const pct = rows.map((x) => x.score.pnlPctRisk).filter((v) => num(v) != null);
  const pos = rows.filter((x) => x.score.positive === true).length;
  const avg = pct.length ? r1(pct.reduce((a, b) => a + b, 0) / pct.length) : null;
  const n = rows.length;
  const good = goodFor(k, pos, n, avg);
  return { n, positive: pos, avgPctRisk: avg, ...(k === "protect" ? hedgeStats(rows) : {}), status: k === "cheap" ? "shown" : n < SUGGEST_LIMITS.proveN ? "proving" : good ? "positive" : "paused" };
}
// Stand-aside: half or more right. Protect, a hedge: its puts lose no more
// than protectMaxCostPct of their price on average. Others: a positive
// average.
function goodFor(k, pos, n, avg) {
  if (k === "stand-aside") return pos / Math.max(1, n) >= 0.5;
  if (k === "protect") return (avg ?? 0) > -SUGGEST_LIMITS.protectMaxCostPct;
  return (avg ?? 0) > 0;
}
// A protect's hedge read: the held position, the puts and the two together,
// and on the reports that went against the book, how much of the loss the
// puts covered.
function hedgeStats(rows) {
  const h = rows.map((x) => x.score?.hedge).filter(Boolean);
  if (!h.length) return {};
  const sum = (f) => r2(h.reduce((a, x) => a + (num(x[f]) ?? 0), 0));
  const put = r2(rows.filter((x) => x.score?.hedge).reduce((a, x) => a + (num(x.score.pnlUsd) ?? 0), 0));
  const bad = h.filter((x) => x.against);
  const badLoss = bad.reduce((a, x) => a - x.stockPnlUsd, 0), badHedged = bad.reduce((a, x) => a - x.hedgedPnlUsd, 0);
  return { hedge: { n: h.length, stockPnlUsd: sum("stockPnlUsd"), putPnlUsd: put, hedgedPnlUsd: sum("hedgedPnlUsd"),
    against: bad.length, coveredPct: badLoss > 0 ? r1((badLoss - badHedged) / badLoss * 100) : null,
    worstStockUsd: r2(Math.min(...h.map((x) => x.stockPnlUsd))), worstHedgedUsd: r2(Math.min(...h.map((x) => x.hedgedPnlUsd))) } };
}
export function suggestRecord(log = []) {
  const out = {};
  for (const k of Object.keys(SUGGEST_KINDS)) {
    const rows = log.filter((x) => x.kind === k && x.score && !x.score.unpriced && !x.score.shownOnly);
    const pct = rows.map((x) => x.score.pnlPctRisk).filter((v) => num(v) != null);
    const pos = rows.filter((x) => x.score.positive === true).length;
    const avg = pct.length ? r1(pct.reduce((a, b) => a + b, 0) / pct.length) : null;
    const approved = log.filter((x) => x.kind === k && x.decision?.act === "approve");
    const appPct = approved.map((x) => x.score?.pnlPctRisk).filter((v) => num(v) != null);
    const n = rows.length;
    const good = goodFor(k, pos, n, avg);
    const vs = [...new Set(rows.map(vehicleOf).filter(Boolean))];
    const byVehicle = vs.length > 1 ? Object.fromEntries(vs.map((v) => [v, kindStats(log, k, rows.filter((x) => vehicleOf(x) === v))])) : null;
    out[k] = { n, positive: pos, avgPctRisk: avg, ...(k === "protect" ? hedgeStats(rows) : {}), approved: approved.length, approvedAvgPctRisk: appPct.length ? r1(appPct.reduce((a, b) => a + b, 0) / appPct.length) : null,
      status: k === "cheap" ? "shown" : n < SUGGEST_LIMITS.proveN ? "proving" : good ? "positive" : "paused", ...(byVehicle ? { byVehicle } : {}) };
  }
  return out;
}
// kind -> status, plus "kind:vehicle" -> status where a kind has used more
// than one vehicle (so a losing vehicle pauses on its own record).
export function statusOf(record) {
  const out = {};
  for (const [k, v] of Object.entries(record || {})) {
    out[k] = v?.status;
    for (const [veh, r] of Object.entries(v?.byVehicle || {})) out[`${k}:${veh}`] = r?.status;
  }
  return out;
}

// The live list for the page and the MCP: today's suggestions with their
// decision; plus the log's last 30 scored.
// trades: { suggestion id: the engine trade it became } (lib/engines/
// event-desk-trades.mjs deskTradesById); mode: ENGINES_EVENT_DESK; logOnly:
// the kinds an engine would trade but only logs (logOnlyKinds there; the
// reaction idea since 2026-12-30), so the page shows no Approve on them.
export function suggestView(suggestions, logOut, { trades = null, mode = null, logOnly = [] } = {}) {
  const byId = new Map(logOut.log.map((x) => [x.id, x]));
  const withTrade = (x) => (trades?.[x.id] ? { ...x, engineTrade: trades[x.id] } : x);
  return {
    v: SUGGEST_VERSION,
    engineMode: mode,
    live: suggestions.map((s) => withTrade({ ...s, decision: byId.get(s.id)?.decision || null, ...(logOnly.includes(s.kind) ? { logOnly: true } : {}) })),
    scored: logOut.log.filter((x) => x.score).slice(-30).reverse().map(withTrade),
    record: logOut.record,
    log: logOut.log,
  };
}

// --- the Owner's decisions (request-time, api/auth/[action].js "event-desk") ----
// event-desk-decisions.json: { v, seq, updatedAt, decisions: { id: { act, at, by } } }.
// Approve or skip records the Owner's choice; clear takes it back. Nothing
// is placed: the Owner places an approved spread by hand.
export const DECISIONS_KEY = "event-desk-decisions.json";
const DECISION_ID = /^(?:protect|rich-sale|cheap|stand-aside|after)\|[A-Za-z0-9|:._-]{3,90}$/;
export function readDecisionsDoc(raw) {
  let doc = null;
  try { doc = typeof raw === "string" || Buffer.isBuffer(raw) ? JSON.parse(String(raw)) : raw; } catch { doc = null; }
  const decisions = doc && typeof doc.decisions === "object" && doc.decisions ? doc.decisions : {};
  return { v: 1, seq: Number(doc?.seq) || 0, updatedAt: doc?.updatedAt || null, decisions };
}
export function applyDecisionRequest(doc, body, { at = null, by = null } = {}) {
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  const act = typeof body?.act === "string" ? body.act.trim() : "";
  if (!DECISION_ID.test(id)) return { error: "unknown suggestion" };
  if (!["approve", "skip", "clear"].includes(act)) return { error: "act must be approve, skip or clear" };
  if (!doc) return { ok: true };
  const decisions = { ...doc.decisions };
  if (act === "clear") delete decisions[id];
  else decisions[id] = { act, at, ...(by ? { by: String(by).slice(0, 40) } : {}) };
  const keep = Object.entries(decisions).sort((a, b) => String(a[1]?.at || "").localeCompare(String(b[1]?.at || ""))).slice(-500);
  return { doc: { v: 1, seq: doc.seq + 1, updatedAt: at, decisions: Object.fromEntries(keep) } };
}
