// How far a stock has moved on one story, after its market and its own group
// (2026-12-22, look-ahead fix 4).
//
// The priced-in check used to take SPY off the stock's move and nothing else.
// On Dec 17 NVIDIA rose 11.75% on a hearing while chip stocks rose 8.7%: about
// 3 points were its own, and the check read all of it (less a flat SPY) as the
// market taking in NVIDIA's news. It also read each headline from its own time,
// so a follow-up three weeks in started the clock again.
//
// Now the move runs from the close before the story's FIRST report (news-events
// assignStories) and is split the way the Valuation lab splits a stock's move
// (price-explain splitFit): beta x SPY, then the group's move beyond the market
// times the stock's load on it. What is left is the stock's own move, and that
// is what is held against its own usual daily move. The group is the sector
// fund the site tracks (SMH for chips) or else the equal-weight group of
// covered names.
//
// A regulator's or government's story usually hits the whole group at once
// (an export rule moves every chip stock), so taking the group off would hide
// it: those are read after the market only.
//
// A call after the close is read from that day's close, not the one before.
//
// Pure. EVENT_PRICED_GROUP=0 (Owner Settings) goes back to the move after SPY.

import { splitFit, closesOf } from "./price-explain.mjs";
import { eventMoveSince, storyBaseDate } from "./news-events.mjs";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const day = (v) => { const s = String(v || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };

export const STORY_REACT_SESSIONS = 2;
export const STORY_MIN_PEERS = 3;
// Types read after the market only (see above).
export const MARKET_ONLY_TYPES = Object.freeze(new Set(["regulatory", "macro"]));

export function storyMovesOn(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.EVENT_PRICED_GROUP ?? "1").trim()); }

// The close on or before `date`, and its place in the list.
function at(closes, date) {
  let i = -1;
  for (let k = 0; k < closes.length; k++) { if (closes[k].t > date) break; i = k; }
  return i;
}

// `dataOf(sym)` -> the chain data, `spy` SPY's, `groupOf(sym)` -> { label, etf,
// members }, `sessionOf(sym, date)` -> "AM" | "PM" | null for an earnings date.
// Returns moveOf(sym, ev) for pricedCheck: the old { stock, spy } fields plus
// `own` (points after market and group), `react` (the same over the first two
// sessions), `sessions`, `ownVol` (its usual own daily move) and `vs` (what was
// taken off, in words). Falls back to the plain move when the split has too
// little history.
export function makeStoryMoves({ dataOf, spy, groupOf = () => null, sessionOf = () => null, env = process.env } = {}) {
  const fits = new Map();
  const on = storyMovesOn(env);
  const fitOf = (sym) => {
    if (fits.has(sym)) return fits.get(sym);
    let out = null;
    try {
      const data = dataOf(sym), g = groupOf(sym) || null;
      const etf = g?.etf && g.etf !== sym ? dataOf(g.etf) : null;
      const useEtf = etf && closesOf(etf).length >= 60;
      const members = useEtf ? [] : (g?.members || []).filter((m) => m !== sym).map((m) => dataOf(m)).filter((d) => d && closesOf(d).length >= 60);
      const peers = useEtf ? [{ data: etf }] : members.length >= STORY_MIN_PEERS ? members.map((d) => ({ data: d })) : [];
      const fit = splitFit({ data, spy, peers, minPeers: 1 });
      out = fit ? { ...fit, spots: peers.map((p) => num(p.data?.spot)), spot: num(data?.spot), spySpot: num(spy?.spot), vs: !peers.length ? "the market" : useEtf ? g.etf : `its group (${peers.length} names)` } : null;
    } catch { out = null; }
    fits.set(sym, out);
    return out;
  };
  return function moveOf(sym, ev) {
    const plain = eventMoveSince(ev, dataOf(sym), spy, env);
    if (!on || !plain) return plain;
    const f = fitOf(sym);
    if (!f) return plain;
    const firstAt = ev?.firstAt && Date.parse(ev.firstAt) < Date.parse(ev?.at || "") ? ev.firstAt : ev?.at ?? ev?.publishedAt;
    const call = ev?.src?.kind === "call";
    const callDay = call ? day(ev?.at) : null;
    // The close the story starts from. Its first item decides: a headline that
    // reports a move starts before that move.
    const base = callDay && String(sessionOf(sym, callDay) || "").toUpperCase() === "PM" ? callDay : storyBaseDate({ ...ev, at: firstAt }, f.s, env);
    if (!base) return plain;
    const i0 = at(f.s, base), m0 = at(f.m, base);
    if (i0 < 0 || m0 < 0) return plain;
    const marketOnly = MARKET_ONLY_TYPES.has(ev?.type);
    // Move from the base to `end` (a session index, or null for now's price).
    const split = (k) => {
      const d = k == null ? null : f.s[k]?.t;
      if (k != null && !d) return null;
      const last = (closes, spot) => (d ? closes[at(closes, d)]?.c : spot > 0 ? spot : closes[closes.length - 1]?.c);
      const ret = (closes, spot) => { const a = closes[at(closes, base)]?.c, b = last(closes, spot); return a > 0 && b > 0 ? (b / a - 1) * 100 : null; };
      const st = ret(f.s, f.spot), mk = ret(f.m, f.spySpot);
      if (!fin(st) || !fin(mk)) return null;
      const market = f.fit.beta * mk;
      let group = 0, groupPct = null;
      if (!marketOnly && f.peerCloses.length) {
        const rs = f.peerCloses.map((c, i) => ({ r: at(c, base) >= 0 ? ret(c, f.spots[i]) : null, b: f.peerBetas[i] })).filter((x) => fin(x.r));
        if (rs.length) {
          groupPct = rs.reduce((a, x) => a + x.r, 0) / rs.length;
          group = f.gamma * (rs.reduce((a, x) => a + (x.r - x.b * mk), 0) / rs.length);
        }
      }
      return { stock: st, spy: mk, groupPct, own: st - market - group };
    };
    const now = split(null);
    if (!now) return plain;
    const lastBar = f.s[f.s.length - 1];
    // Sessions since the base; a live price past the last close is one more.
    const sessions = Math.max(1, f.s.length - 1 - i0 + (f.spot > 0 && Math.abs(f.spot / lastBar.c - 1) > 1e-6 ? 1 : 0));
    const react = sessions > STORY_REACT_SESSIONS ? split(Math.min(f.s.length - 1, i0 + STORY_REACT_SESSIONS)) : now;
    return {
      stock: r2(now.stock), spy: r2(now.spy), ...(fin(now.groupPct) ? { group: r2(now.groupPct) } : {}),
      own: r2(now.own), react: r2(react?.own ?? now.own), sessions, base,
      ownVol: r2(marketOnly ? f.marketVolPct : f.ownVolPct), vs: marketOnly ? "the market" : f.vs,
      ...(plain.fromPrior ? { fromPrior: true } : {}),
    };
  };
}
