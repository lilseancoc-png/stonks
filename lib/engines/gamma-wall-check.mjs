// The gamma-wall check (2026-12-22, order flow research). The Flow engine's
// gamma set-up bought a stock within 4% under its call wall (the strike with
// the most open calls) and sold at the wall, on the idea that dealers' hedging
// pulls the price there. This asks whether that happens: is the wall reached
// more often than a level the same distance away on other stocks?
//
// Every case is one stock on one day, from that day's close. The distance to
// the wall is measured in the stock's own average daily range (ATR), and the
// case counts as reached when a later high touches the wall within 7 sessions
// (the engine's option holding time). The comparison is the share of every
// other covered stock whose high rose the same number of its own ATRs over the
// same 7 sessions. A stock counts once per 7 sessions, so one long stretch
// under a wall is one case, not seven.
//
//   setup  the engine's own gamma set-up trades, real and shadow
//   wide   every covered stock logged within 4% under its wall
//          (grades-daily `cw`, from WALL_RULE_FROM when the wall rule changed)
//
// A first look on 13 May and June 2026 scans found no pull: 68% of 147 cases
// reached the wall against 70% at the same distance on other stocks.
//
// Read only: nothing here opens, closes, sizes or re-targets a trade.
import { ENGINES } from "./config.mjs";

export const WALL_CHECK_SESSIONS = 7;
export const WALL_CHECK_MAX_PCT = 4;
export const WALL_RULE_FROM = "2026-11-23";
// Cases needed before the check gives an answer, and what "more often" takes:
// 5 points and a t of 2 across stocks.
export const WALL_CHECK_MIN = Object.freeze({ setup: 30, wide: 100 });
export const WALL_CHECK_EDGE = Object.freeze({ points: 5, t: 2 });

const fin = (v) => typeof v === "number" && Number.isFinite(v);
const r1 = (v) => (fin(v) ? Math.round(v * 10) / 10 : null);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

// How far a stock's high rose over the next sessions, in ATRs of day i.
function riseAtr(p, i) {
  const close = p.S.c[i], atr = p.atr[i];
  if (!(close > 0) || !(atr > 0) || i + WALL_CHECK_SESSIONS >= p.n) return null;
  let hi = 0;
  for (let j = i + 1; j <= i + WALL_CHECK_SESSIONS; j++) { if (!fin(p.S.h[j])) return null; hi = Math.max(hi, p.S.h[j]); }
  return (hi - close) / atr;
}

function summarize(cases, min) {
  const n = cases.length;
  if (!n) return { n: 0, need: min, read: "collecting" };
  const byName = new Map();
  for (const c of cases) { if (!byName.has(c.sym)) byName.set(c.sym, []); byName.get(c.sym).push(c.hit - c.base); }
  const d = [...byName.values()].map(mean), m = mean(d);
  const sd = d.length > 2 ? Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / (d.length - 1)) : null;
  const t = sd > 0 ? m / (sd / Math.sqrt(d.length)) : null;
  const reached = mean(cases.map((c) => c.hit)) * 100, base = mean(cases.map((c) => c.base)) * 100;
  const more = reached - base >= WALL_CHECK_EDGE.points && t != null && t >= WALL_CHECK_EDGE.t;
  return {
    n, need: min, names: byName.size, atrAway: r1(mean(cases.map((c) => c.k))), reachedPct: r1(reached), basePct: r1(base), t: r1(t),
    read: n < min ? "collecting" : more ? "more-often" : "no-more-often",
  };
}

// P: { SYM: precompute() columns }; events: [{ sym, date, wall | wallPct }].
export function wallCases(P, events, { isFund = () => false } = {}) {
  const ix = new Map(), rises = new Map();
  const at = (sym, date) => {
    if (!ix.has(sym)) ix.set(sym, new Map((P[sym]?.S?.t || []).map((d, i) => [String(d).slice(0, 10), i])));
    return ix.get(sym).get(date);
  };
  const risesOn = (date) => {
    if (!rises.has(date)) rises.set(date, Object.keys(P).filter((s) => !isFund(s)).map((s) => { const i = at(s, date); return i == null ? null : { s, up: riseAtr(P[s], i) }; }).filter((x) => x && x.up != null));
    return rises.get(date);
  };
  const free = new Map(), out = [], seen = { sameDay: 0, waiting: 0 }, met = new Set();
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    // An option and its shares twin are one signal.
    if (met.has(`${e.sym}|${e.date}`)) continue;
    met.add(`${e.sym}|${e.date}`);
    const p = P[e.sym], i = p ? at(e.sym, e.date) : null;
    if (i == null || isFund(e.sym) || i < (free.get(e.sym) ?? 0)) continue;
    const close = p.S.c[i], wall = fin(e.wall) ? e.wall : close * (1 + e.wallPct / 100);
    // The day ended above the wall: it was reached before this can measure it.
    if (!(wall > close)) { seen.sameDay++; continue; }
    if (wall / close - 1 > WALL_CHECK_MAX_PCT / 100 + 1e-9) continue;
    const up = riseAtr(p, i);
    if (up == null) { seen.waiting++; continue; }
    const k = (wall - close) / p.atr[i], others = risesOn(e.date).filter((x) => x.s !== e.sym);
    if (others.length < 20) continue;
    free.set(e.sym, i + WALL_CHECK_SESSIONS);
    out.push({ sym: e.sym, date: e.date, k, hit: up >= k - 1e-9 ? 1 : 0, base: others.filter((x) => x.up >= k - 1e-9).length / others.length });
  }
  return { cases: out, ...seen };
}

export function gammaWallCheck({ P = {}, days = [], record = null, state = null, isFund = () => false, target = "atr" } = {}) {
  const shadow = state?.engines?.flow?.shadow || {};
  const trades = [record?.open, record?.closed, record?.archive, shadow.open, shadow.closed].flatMap((l) => (Array.isArray(l) ? l : []))
    .filter((t) => (t?.engine || "flow") === "flow" && t?.setup === "gamma-wall" && fin(wallOf(t)) && t.entryDate)
    .map((t) => ({ sym: t.symbol, date: etDate(t.entryDate), wall: wallOf(t) }));
  const wide = [];
  for (const d of days || []) {
    const k = d?.shadow?.keys?.indexOf("cw") ?? -1;
    if (k < 0 || !(d.date >= WALL_RULE_FROM)) continue;
    for (const [sym, row] of Object.entries(d.shadow.rows || {})) if (fin(row?.[k]) && row[k] > 0 && row[k] <= WALL_CHECK_MAX_PCT) wide.push({ sym, date: d.date, wallPct: row[k] });
  }
  const one = (events, min) => { const r = wallCases(P, events, { isFund }); return { ...summarize(r.cases, min), sameDay: r.sameDay, waiting: r.waiting }; };
  return {
    sessions: WALL_CHECK_SESSIONS, maxPct: WALL_CHECK_MAX_PCT, from: WALL_RULE_FROM, target,
    label: ENGINES.flow.setups["gamma-wall"].label, setup: one(trades, WALL_CHECK_MIN.setup), wide: one(wide, WALL_CHECK_MIN.wide),
  };
}

// A closed shadow trade keeps only the wall, not its facts.
const wallOf = (t) => t.facts?.callWall ?? t.callWall;
const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
const etDate = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? ET_DAY.format(ms) : ""; };
