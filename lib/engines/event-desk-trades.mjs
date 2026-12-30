// Strategy engines: the event desk's ideas traded on paper (2026-12-04,
// owner: "We can let the engines execute the trades whatever engines fits
// this or create a new engine for this", and "It could be options or stocks
// just depends").
//
// The event desk (lib/event-suggest.mjs, Owner-only event-desk.json
// `suggest`) builds rules-only ideas going into and just after big events.
// Two of its kinds are traded here, by the engine whose subject they are:
//   protect  -> Earnings & events (ERN), setup "event-protect": bought
//               at-the-money puts (calls on a short book) on a held stock
//               before its report, sold at the 11:00 ET run after it.
//   after    -> Macro (MAC), setup "event-after": after a CPI or jobs
//               surprise whose past same-way surprises moved SPY one way,
//               SPY shares (way up, options rich), a SPY call (way up) or a
//               SPY put (way down), sold at the next session's 11:00 ET run;
//               the share trade also has a stock stop. Since 2026-12-30
//               (owner, ENGINES_REACTION_LOG_ONLY) the setup is `logOnly`:
//               nothing opens, the run's check row says so, and the desk's own
//               log (updateSuggestLog) keeps each idea and scores it at its
//               exit, so what the old rule would have made stays on file.
// The iron condor (four legs) is not traded: the engines and the Webull
// mirror send one- and two-leg orders only. Cheap and stand-aside are not
// trades. Nothing here ever sells stock short or sells an option.
//
// Owner Settings ENGINES_EVENT_DESK: "auto" (every live idea trades unless
// the Owner skipped it), "approved" (only ideas the Owner approved), "off".
// Either way only ideas whose `visibility.ok` is set trade (owner,
// 2026-12-04: "just any event we have visibility on"): a protect needs a
// known report time, 6+ past prints, the largest past move and an implied
// move; a reaction trade is measured by its own rule.
// Skip on the Event desk section always stops an idea.
//
// Like the straddle trial (straddle.mjs) it is a paper-trial layer: its own
// slots and day limit outside the engine's, no learning, no Allocator, no
// conviction sizing, scored apart (`trial: true`). It reads the desk's ideas
// from the previous bake's event-desk.json (read before the wipe; at most
// EVENT_TRADES.maxAgeMin old), re-prices them from this run's chains, and
// the Owner controls, account limits and the same-contract rule apply.
// Called by stepBook last (input.eventDesk); live runs only, never the
// history test or a variant.
//
// Pure. No network, no AI.

import { BOOK, sideMaxQty, sideMaxPremiumUsd, premiumMaxQty, normalizeSharesMaxUsd, eventDeskMode } from "./config.mjs";
import { contractKey, dteOf, expiryExitDate, positionUsd } from "./contracts.mjs";
import { etClock } from "../us-equity-calendar.mjs";
import { isNeverTrade, isSharesOnly } from "../never-trade.mjs";
import { rulesVersion } from "./learn.mjs";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const r4 = (x) => (fin(x) ? Math.round(x * 10000) / 10000 : null);

export const EVENT_TRADES = Object.freeze({
  idSuffix: "EV",
  // kind -> { engine, setup }
  kinds: Object.freeze({
    protect: Object.freeze({ engine: "earnings", setup: "event-protect" }),
    after: Object.freeze({ engine: "macro", setup: "event-after" }),
  }),
  maxAgeMin: 360,        // the desk's file this old at most (one missed bake still counts)
  closeBeforeMin: 30,    // an idea this close to its exit is not opened
  perDay: 3,             // event trades opened a day, both engines together
  shareCostPct: BOOK.sharesCostPct,
});
export const LOG_ONLY_WHY = "logged and scored, not traded";
export const EVENT_SETUPS = Object.freeze(Object.values(EVENT_TRADES.kinds).map((k) => k.setup));
export const EVENT_DESK_MODES = Object.freeze(["auto", "approved", "off"]);
export { eventDeskMode };
export const isEventDeskTrade = (t) => !!t?.eventDesk && EVENT_SETUPS.includes(t.setup);

function quoteRow(row) {
  const b = Number(row?.b), a = Number(row?.a);
  if (!(b > 0) || !(a > 0) || a < b) return null;
  const mid = (a + b) / 2;
  return { bid: b, ask: a, mid, spreadPct: ((a - b) / mid) * 100 };
}
const ET_ID = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "2-digit", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function tradeIdOf(tag, symbol, kind, nowIso) {
  const p = {};
  for (const x of ET_ID.formatToParts(new Date(nowIso))) p[x.type] = x.value;
  return `${tag}:${symbol}-${kind}-${p.month}/${p.day}/${p.year}-${p.hour}:${p.minute}-${EVENT_TRADES.idSuffix}`;
}

// Whether this idea may trade now, or why not (the Owner's choice first).
export function deskGate(s, { mode, decisions = null, nowMs }) {
  if (mode === "off") return "event desk trading switched off";
  const d = decisions?.[s.id]?.act || null;
  if (d === "skip") return "skipped by the owner";
  if (mode === "approved" && d !== "approve") return "waiting for the owner's approval";
  if (s.kind === "protect" && !(fin(s.startMs) && nowMs < s.startMs)) return "the event has started";
  if (!(fin(s.exitMs) && nowMs < s.exitMs - EVENT_TRADES.closeBeforeMin * 60000)) return "too close to its exit";
  return null;
}

// Opens the run's event-desk trades. ctx: { record, views, chains, nowIso,
// nowMs, today, queues: { earnings: { spec, es }, macro: { spec, es } },
// sizingFor(engine) -> sizing, fillBasis, mode (the engines' mode), off,
// ctl, dial, holders, limitWhy(spec, c, contract), countNew(),
// desk: { live, decisions, builtAtIso, mode } }.
// Returns { opened: [trades], rows: { engine: [check rows] } }.
export function openEventTrades(ctx) {
  const { record, chains, nowIso, nowMs, today, queues, sizingFor, fillBasis, mode, off, ctl, dial, holders, limitWhy, countNew, desk } = ctx;
  const out = { opened: [], rows: {} };
  const live = Array.isArray(desk?.live) ? desk.live : [];
  if (!live.length) return out;
  const builtMs = Date.parse(desk?.builtAtIso || "");
  const stale = !fin(builtMs) || nowMs - builtMs > EVENT_TRADES.maxAgeMin * 60000;
  const etDay = (iso) => { const ms = Date.parse(iso); return fin(ms) ? etClock(ms).date : null; };
  const todayN = () => [...record.open, ...record.closed].filter((t) => isEventDeskTrade(t) && etDay(t.entryDate) === today).length;
  for (const s of live) {
    const map = EVENT_TRADES.kinds[s?.kind];
    if (!map || !s.trade) continue;
    const q = queues?.[map.engine];
    if (!q?.spec) continue;
    const sdef = q.spec.setups?.[map.setup];
    if (!sdef || sdef.retired) continue;
    const sym = s.sym, tr = s.trade;
    const row = { symbol: sym, side: tr.side === "put" ? "put" : "call", setup: map.setup, score: null, reasons: [String(s.eventLabel || s.event || "")], taken: false, why: null };
    (out.rows[map.engine] ||= []).push(row);
    // Logged, not traded: the desk keeps and scores the idea; no trade opens.
    if (sdef.logOnly) { row.why = LOG_ONLY_WHY; row.logOnly = true; continue; }
    // Ends in a date so the book's 30-session sweep of `seen` forgets it.
    const signalKey = `desk|${s.id}|${/^\d{4}-\d{2}-\d{2}$/.test(String(s.exitDay || "")) ? s.exitDay : today}`;
    const es = q.es;
    if (es?.seen?.[signalKey]) { row.why = "already traded this idea"; continue; }
    if (stale) { row.why = "the event desk's ideas are too old"; continue; }
    // Only events we can see (owner, 2026-12-04): the idea's own check.
    if (s.visibility?.ok !== true) { row.why = `not enough visibility: ${s.visibility?.why || "no check on file"}`; continue; }
    const g = deskGate(s, { mode: desk.mode, decisions: desk.decisions, nowMs });
    if (g) { row.why = g; continue; }
    if (isNeverTrade(sym)) { row.why = "on the never-trade list"; continue; }
    if (tr.vehicle === "option" && isSharesOnly(sym)) { row.why = "shares-only name: no options"; continue; }
    if (tr.vehicle === "shares" && ctx.sharesOn === false) { row.why = "engine share trades are switched off"; continue; }
    if (mode !== "on") { row.why = "engines paused by the owner"; continue; }
    if (ctl?.stop) { row.why = "new trades stopped by the owner"; continue; }
    if (off?.has?.(map.engine)) { row.why = "engine switched off"; continue; }
    if (ctl?.avoid?.has(sym)) { row.why = "on the owner's avoid list"; continue; }
    const openSame = record.open.filter((t) => t.setup === map.setup).length;
    if (openSame >= (sdef.slots || 1)) { row.why = `no free slot (${sdef.slots || 1} open)`; continue; }
    if (record.open.some((t) => isEventDeskTrade(t) && t.eventDesk.id === s.id)) { row.why = "already open"; continue; }
    if (todayN() >= EVENT_TRADES.perDay) { row.why = `day limit (${EVENT_TRADES.perDay} event trades a day)`; continue; }
    const data = chains?.[sym], spot = Number(data?.spot);
    if (!(spot > 0)) { row.why = "no price"; continue; }
    const sizing = sizingFor ? sizingFor(map.engine) : null;
    const budget = Number(sizing?.budget) > 0 ? Number(sizing.budget) : BOOK.riskUsd;
    let contract, why, side = row.side, stopLevel = null;
    if (tr.vehicle === "shares") {
      const stopPct = Number(tr.stopPct) > 0 ? Number(tr.stopPct) : 1;
      const capUsd = normalizeSharesMaxUsd(sizing?.sharesMaxUsd);
      const wantUsd = Math.min(capUsd, budget / (stopPct / 100));
      let n = Math.floor(wantUsd / spot);
      if (dial?.sizeMult && dial.sizeMult !== 1) n = Math.max(1, Math.min(Math.floor(capUsd / spot), Math.round(n * dial.sizeMult)));
      if (!(n > 0)) { row.why = "one share costs more than the cap"; continue; }
      stopLevel = r2(spot * (1 - stopPct / 100));
      contract = { structure: "shares", optionType: "call", shares: n, flatShares: n, mid: r4(spot), usd: Math.round(n * spot), costPct: EVENT_TRADES.shareCostPct * 2,
        size: { mode: "event", budget, stopPct: r1(stopPct), why: `about one $${budget.toLocaleString("en-US")} risk budget to a stop ${r1(stopPct)}% down${n * spot >= capUsd - spot ? ` (capped at $${capUsd.toLocaleString("en-US")} of stock)` : ""}` } };
      why = contract.size.why;
      side = "call";
    } else if (tr.vehicle === "option") {
      const type = tr.optionType === "put" ? "put" : "call", col = type === "put" ? "p" : "c";
      const exp = Number(tr.expiry);
      const rowC = (data?.chains?.[exp]?.[col] || []).find((r) => Math.abs(Number(r?.s) - Number(tr.strike)) < 0.005);
      const qt = rowC ? quoteRow(rowC) : null;
      if (!qt) { row.why = "the contract has no two-sided quote now"; continue; }
      if (qt.mid < BOOK.minMid || qt.spreadPct > BOOK.maxSpreadPct) { row.why = `the contract's spread is too wide now (${r1(qt.spreadPct)}%)`; continue; }
      const exitDay = expiryExitDate(exp);
      if (!exitDay || (s.exitDay && exitDay <= s.exitDay)) { row.why = "the expiry would close before the event's exit"; continue; }
      const key = contractKey(sym, { expiry: exp, strike: Number(tr.strike), optionType: type });
      if (holders?.has(key)) { row.why = "the contract is already held"; continue; }
      const px = fillBasis ? qt.ask : qt.mid;
      if (px * 100 > BOOK.maxCost) { row.why = `one contract costs more than the $${BOOK.maxCost.toLocaleString("en-US")} cap`; continue; }
      const flat = Math.max(1, Math.floor(budget / (px * 100) + 1e-9));
      const want = Math.min(flat, Number.isInteger(tr.hedgeQty) && tr.hedgeQty > 0 ? tr.hedgeQty : flat);
      const cap = Math.min(sideMaxQty(sizing, type), sizing?.mode === "risk" ? premiumMaxQty(px * 100, sideMaxPremiumUsd(sizing, type)) : Infinity);
      let qty = Math.max(1, Math.min(want, cap)), dialWhy = "";
      if (dial?.sizeMult && dial.sizeMult !== 1) { const q2 = Math.max(1, Math.min(cap, Math.round(qty * dial.sizeMult))); if (q2 !== qty) { dialWhy = `; risk dial ${dial.label} ${dial.sizeMult}x`; qty = q2; } }
      why = `one contract costs $${Math.round(px * 100).toLocaleString("en-US")} against a $${budget.toLocaleString("en-US")} budget: ${qty}${want < flat ? ` (the hedge needs ${want})` : ""}${qty < want ? ` (capped at ${cap})` : ""}${dialWhy}`;
      const dte = Math.round(dteOf(exp, nowMs));
      contract = { structure: "long", optionType: type, strike: Number(tr.strike), expiry: exp, dte, bid: r2(qt.bid), ask: r2(qt.ask), mid: r2(qt.mid), spreadPct: r1(qt.spreadPct),
        iv: Number(rowC.iv) > 0.03 ? r4(Number(rowC.iv)) : null, oi: Number(rowC.oi) || 0, vol: Number(rowC.v) || 0, qty, flatQty: flat,
        size: { mode: "event", budget, qty, flatQty: flat, why }, ...(fillBasis ? { entryFill: qt.ask } : {}) };
      side = type;
    } else { row.why = "placed by hand"; continue; }
    const lw = (limitWhy ? limitWhy(q.spec, { symbol: sym, side, setup: map.setup }, contract) : null) || (positionUsd(contract) > 0 ? null : "no price")
      || (ctx.navWhy ? ctx.navWhy(sym, contract, stopLevel, s.kind === "protect") : null);
    if (lw) { row.why = lw; continue; }
    const tag = q.spec.tag || map.engine.slice(0, 3).toUpperCase();
    const tradeId = tradeIdOf(tag, sym, tr.vehicle === "shares" ? "S" : side === "put" ? "P" : "C", nowIso);
    if (record.open.some((t) => t.tradeId === tradeId)) { row.why = "a trade with this ID is open"; continue; }
    const t = {
      engine: map.engine, tag, symbol: sym, side, setup: map.setup, score: null, reasons: row.reasons,
      facts: { kind: s.kind, event: s.event, ...(s.dir ? { dir: s.dir } : {}) },
      signalKey, signalDate: today, entryDate: nowIso, entrySpot: r2(spot), contract,
      exits: {}, stopLevel, targetLevel: null, exitBy: null, trial: true,
      ...(es ? { rulesVersion: rulesVersion(q.spec, es), bar: es.bar ?? null } : {}),
      lastSpot: r2(spot), lastMid: contract.mid, optionPnlPct: 0, hiPct: 0, loPct: 0, sessions: 0, lastMarkDate: today,
      tradeId,
      eventDesk: { id: s.id, kind: s.kind, event: s.event, eventLabel: s.eventLabel || null, vehicle: tr.vehicle, exitMs: s.exitMs, exitDay: s.exitDay || null,
        decision: desk.decisions?.[s.id]?.act || null, mode: desk.mode, why: s.why || null, vehicleWhy: s.vehicleWhy || null },
      ...(dial ? { ownerControls: { dial: dial.level } } : {}),
    };
    if (contract.structure !== "shares" && fillBasis) {
      t.fill = { basis: "ask-bid", entry: contract.ask, entryMid: contract.mid };
      const bid0 = Number(contract.bid) > 0 ? Number(contract.bid) : Number(contract.mid);
      t.optionPnlPct = r1((bid0 / contract.ask - 1) * 100); t.markPnlPct = 0;
      if (Number(contract.bid) > 0) t.lastBid = contract.bid;
    }
    record.open.push(t); out.opened.push(t);
    if (contract.structure !== "shares") holders?.set(contractKey(sym, contract), { engine: map.engine, tradeId, trade: t });
    if (countNew) countNew(t);
    if (es) { es.seen ||= {}; es.seen[signalKey] = "t"; }
    row.taken = true; row.tradeId = tradeId; row.size = why;
  }
  return out;
}

// The time exit: the 11:00 ET run after the event (30 minutes early is
// close enough for a run that starts a little early). A trade with no quote
// that long after its exit closes at its last mark.
export function eventExitDue(t, nowMs) {
  if (!isEventDeskTrade(t) || !fin(t.eventDesk.exitMs)) return false;
  return nowMs >= t.eventDesk.exitMs - EVENT_TRADES.closeBeforeMin * 60000;
}

// The idea kinds the engines log and score but do not trade, from the engine
// specs of the run (the event desk's view and its page read this).
export function logOnlyKinds(specs) {
  return Object.entries(EVENT_TRADES.kinds).filter(([, m]) => specs?.[m.engine]?.setups?.[m.setup]?.logOnly).map(([kind]) => kind);
}

// For the event desk file: which engine trade (if any) each idea became.
export function deskTradesById(record) {
  const out = {};
  for (const t of [...(record?.open || []), ...(record?.closed || [])]) {
    if (!isEventDeskTrade(t)) continue;
    out[t.eventDesk.id] = { tradeId: t.tradeId, engine: t.engine, vehicle: t.eventDesk.vehicle, open: !t.exitDate, entryDate: t.entryDate,
      qty: t.contract?.structure === "shares" ? t.contract.shares : t.contract?.qty ?? 1, unit: t.contract?.structure === "shares" ? "shares" : "contracts",
      pnlPct: t.optionPnlPct ?? null, status: t.status || null };
  }
  return out;
}
