// The bad-day estimate the engines read, its limit and its own score
// (2026-12-23, limits for the whole book, Owner approved 2026-12-22;
// docs/engines.md "Limits for the whole book").
//
// The estimate: what the whole paper book (Top Picks and every engine, options
// and shares, at the size the Webull account holds) would lose on a 1-in-20
// bad day. Two readings of the last year's daily moves on today's trades, and
// the larger one counts (lib/book-risk.mjs badDayOf): the replay as it stands,
// and the replay scaled to how much the book has been swinging lately. The
// same math as the Owner's Book risk panel and the MCP's get_book_exposure.
//
// The limit (ENGINES_BOOK_LIMIT, book.mjs): while the estimate is over
// NAV.badDayPct of the account (2%), a signal engine opens nothing new, except
//   - a hedge: a trade that would have gained on the book's worst replayed
//     days (a put while the book leans long, a fund that rises when it falls),
//     and the event desk's protect puts;
//   - Reversion's dip buys. They come after sharp falls, when the estimate is
//     at its highest, and the history test's gains came from those days;
//   - paper trials with a fixed small lot, as with the other book caps;
//   - the core engines' monthly holdings, which are counted in the estimate.
// Exits are never held back. No account value, no daily moves, or moves more
// than BAD_DAY.maxAge sessions old: no estimate, and nothing is held back.
//
// The score: each day's last estimate and the trades behind it are kept, and
// once the next session's closes are in, those same trades are run through the
// next session's moves. A loss past the estimate is a miss. About 5% of days
// should be misses (12 or 13 in 250); 20 in 250 is the point to look again.
// The year's replay alone (the reading before 2026-12-23) is scored beside it.
//
// Pure: no I/O, no fetch, no AI.

import { bookRiskFactory } from "../book-risk.mjs";
import { greeks, bsPrice, expiryCloseEpochSec } from "../greeks.mjs";
import { buildMarketDays } from "../market-days.mjs";
import { pickTradeId } from "../pick-trade-text.mjs";
import { sessionsBetween } from "../us-equity-calendar.mjs";
import { ENGINES } from "./config.mjs";

export const BAD_DAY = Object.freeze({
  // Engines the limit holds back. Reversion is left out on purpose (above).
  engines: Object.freeze(["earnings", "macro", "technicals", "fundamentals", "flow", "downside"]),
  maxAge: 2,          // the newest finished session may be this many sessions before today
  kept: 260,          // scored days kept
  pendingKept: 5,     // days still waiting for the next session's closes
  window: 250,        // days the miss count reads
  expected: 0.05,     // the share of days that should be misses
  reviewAt: 20,       // misses in `window` that call for another look
});

const fin = Number.isFinite;
const r3 = (x) => (fin(x) ? Math.round(x * 1000) / 1000 : null);
const r5 = (x) => (fin(x) ? Math.round(x * 100000) / 100000 : null);
const usd = (x) => "$" + Math.round(Number(x) || 0).toLocaleString("en-US");

// The last year's daily moves off the bars the engines read, finished sessions
// only: today's bar counts once the market has closed (`through` = today then,
// else yesterday), so a half day of trading never reads as a calm day. Built
// by the function that writes market-days.json. `extra`: the sector funds'
// bars, which the covered list does not carry.
export function dailyMoves({ symbols, barsOf, extra = null, through }) {
  const chains = {};
  const put = (sym, bars) => {
    if (chains[sym] || !Array.isArray(bars) || !bars.length) return;
    const rows = bars.filter((b) => b?.t && String(b.t).slice(0, 10) <= through);
    if (rows.length) chains[sym] = { _bars: rows };
  };
  for (const s of symbols || []) put(s, barsOf?.(s));
  for (const [s, bars] of Object.entries(extra || {})) put(s, bars);
  return chains.SPY ? buildMarketDays({ chains, symbols: Object.keys(chains), builtAtIso: null }) : null;
}

// What reads the book this run. days: dailyMoves(); held: trade ID -> the
// Webull ledger's size fields, or null (each record's own size then);
// flagship: the Top Picks record's open rows; spotOf(sym) -> price now.
// Returns { ok, why, to, read(openTrades), positions(openTrades), ... }.
export function badDayReader({ days, held = null, flagship = [], spotOf = () => null, nowMs, today, rfr = 0.045 }) {
  const BR = bookRiskFactory({ price: bsPrice, greeks, r: rfr });
  const data = days ? BR.seriesFrom(days) : null;
  const to = data?.dates?.[data.dates.length - 1] || null;
  const no = (why) => ({ ok: false, why, to, sizes: held ? "webull" : "record" });
  if (!data?.bySym?.SPY) return no("the last year's daily moves could not be read");
  if (data.dates.length < BR.MIN_DAYS) return no(`only ${data.dates.length} days of moves`);
  if (sessionsBetween(to, today) > BAD_DAY.maxAge) return no(`the newest daily moves are from ${to}`);
  const nowSec = nowMs / 1000;
  const env = {
    ledger: held,
    spot: (sym, last, entry) => Number(last) || Number(spotOf(sym)) || Number(entry) || 0,
    yrs: (exp) => Math.max(1e-6, (expiryCloseEpochSec(exp) - nowSec) / (365.25 * 86400)),
    tradeId: pickTradeId,
  };
  const top = (Array.isArray(flagship) ? flagship : []).map((o) => BR.positionOf(o, "Top Picks", false, env)).filter((p) => !p.skip);
  const positions = (open) => {
    const list = [...top, ...(open || []).map((t) => BR.positionOf(t, ENGINES[t.engine]?.name || String(t.engine), true, env)).filter((p) => !p.skip)];
    BR.fillIv(list, data);
    return list;
  };
  // An empty book has nothing to lose: an estimate of zero, not a missing one.
  const flat = { ok: true, usd: 0, replay: 0, swings: 0, scale: 1, by: "replay", trades: 0, moveOn: () => null };
  const read = (open) => {
    const pos = positions(open);
    if (!pos.length) return flat;
    const b = BR.badDay(pos, data);
    return b.ok ? { ...b, trades: pos.length } : b;
  };
  return { ok: true, why: null, to, days: data.dates.length, sizes: held ? "webull" : "record", dates: data.dates, bySym: data.bySym, read, positions, BR };
}

// Why a new trade is held back, or null. `c`: { symbol, side }.
export function badDayWhy(read, limitUsd, nav, c) {
  if (!read?.ok || !(limitUsd > 0) || !(read.usd > limitUsd)) return null;
  // The stock's average move on the book's worst replayed days: a put gains
  // when it fell, anything else when it rose.
  const mv = read.moveOn(c.symbol);
  if (mv != null && (c.side === "put" ? -mv : mv) > 0) return null;
  const pc = (x) => Math.round((x / nav) * 1000) / 10;
  return `bad-day limit: a 1-in-20 bad day on the whole book is ${usd(read.usd)}, ${pc(read.usd)}% of the account (limit ${usd(limitUsd)}, ${pc(limitUsd)}%)`;
}

// A day's trades in the smallest form that can be run through a day's moves.
const pack = (p) => (p.kind === "shares" ? { y: p.symbol, S: p.S, n: p.shares } : { y: p.symbol, S: p.S, T: r5(p.T), l: p.legs.map((l) => [l.type === "put" ? "p" : "c", l.K, l.q, r3(l.iv)]) });
const unpack = (x) => (x.l ? { symbol: x.y, kind: "option", S: x.S, T: x.T, shares: 0, legs: x.l.map(([t, K, q, iv]) => ({ type: t === "p" ? "put" : "call", K, q, iv })) } : { symbol: x.y, kind: "shares", S: x.S, T: 0, legs: [], shares: x.n });

// One day's trades through the next session's own moves. A symbol with no
// move that day moves with SPY.
export function dayResult(BR, packed, bySym, i) {
  const spy = bySym.SPY?.[i] ?? 0;
  return packed.reduce((a, x) => a + BR.pnlOf(unpack(x), bySym[x.y]?.[i] ?? spy, 1 / 365.25, 0), 0);
}

// Scores the days whose next session has closed, then keeps this run's reading
// as today's (each run of the day writes over the one before it, so the last
// one stands). prev: state.badDay. nav: the account value, or null.
export function stepBadDay(prev, { reader, open = [], today, nav = null }) {
  const st = { pending: [...(prev?.pending || [])], rows: [...(prev?.rows || [])], last: prev?.last || null };
  if (!reader?.ok) { st.last = { date: today, ok: false, why: reader?.why || "no reading" }; return st; }
  const wait = [];
  for (const p of st.pending) {
    if (p.date >= today) { wait.push(p); continue; }
    const i = reader.dates.findIndex((d) => d > p.date);
    // The next finished session must be the very next one: a gap in the bars
    // would score one day's trades on a later day.
    if (i < 0) { if (sessionsBetween(p.date, today) <= BAD_DAY.pendingKept) wait.push(p); continue; }
    if (sessionsBetween(p.date, reader.dates[i]) !== 1) continue;
    const pnl = Math.round(dayResult(reader.BR, p.pos, reader.bySym, i));
    st.rows.push({ date: p.date, next: reader.dates[i], est: p.est, replay: p.replay, pnl, miss: pnl < -p.est, missReplay: pnl < -p.replay, ...(p.nav ? { nav: p.nav } : {}) });
  }
  const now = reader.read(open), pos = reader.positions(open);
  st.last = now.ok
    ? { date: today, ok: true, usd: Math.round(now.usd), replay: Math.round(now.replay), scale: r3(now.scale), by: now.by, trades: now.trades, to: reader.to, sizes: reader.sizes }
    : { date: today, ok: false, why: now.why };
  st.pending = wait.filter((p) => p.date !== today).slice(-BAD_DAY.pendingKept);
  // A book with no trade has nothing to score.
  if (now.ok && pos.length) st.pending.push({ date: today, est: Math.round(now.usd), replay: Math.round(now.replay), ...(nav ? { nav: Math.round(nav) } : {}), pos: pos.map(pack) });
  st.rows = st.rows.slice(-BAD_DAY.kept);
  return st;
}

// The page's block: today's reading against the limit and the score so far.
export function badDayView(st, { on = true, plan = null, held = 0 } = {}) {
  const L = st?.last || null, limitUsd = plan?.caps?.badDayUsd || null, nav = plan?.nav || null;
  const pc = (x) => (nav && fin(x) ? Math.round((x / nav) * 1000) / 10 : null);
  const rows = (st?.rows || []).slice(-BAD_DAY.window), misses = rows.filter((r) => r.miss).length;
  return {
    on, ok: !!L?.ok, why: L?.ok ? (limitUsd ? null : "no account value read, so the limit is not applied") : L?.why || null, date: L?.date || null, to: L?.to || null, sizes: L?.sizes || null,
    usd: L?.usd ?? null, replayUsd: L?.replay ?? null, scale: L?.scale ?? null, by: L?.by || null, trades: L?.trades ?? null,
    limitUsd, limitPct: limitUsd ? pc(limitUsd) : null, pct: pc(L?.usd), over: !!(L?.ok && limitUsd && L.usd > limitUsd), held,
    exempt: ["hedges", "Reversion's dip buys", "paper trials", "the core engines"],
    score: { days: rows.length, misses, missesReplay: rows.filter((r) => r.missReplay).length, expected: Math.round(rows.length * BAD_DAY.expected * 10) / 10, window: BAD_DAY.window, reviewAt: BAD_DAY.reviewAt, review: misses >= BAD_DAY.reviewAt, from: rows[0]?.date || null, recent: rows.filter((r) => r.miss).slice(-5).reverse().map((r) => ({ date: r.next, est: r.est, pnl: r.pnl })) },
  };
}
