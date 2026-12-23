// Logged-only setups (2026-12-23, build 7 of the research list: Macro's puts on
// an inverted VIX curve). A setup marked `logOnly` in config.mjs buys nothing.
// The book still runs its signal through every check a real trade gets
// (book.mjs consider()) and tracks it as a shadow trade, so the setup can earn
// its way back. This reads that record.
//
// A logged trade carries `logged: true`, the facts it saw at entry and, when
// the entry EV gate would have skipped it, `evSkip`. Its `shadowWhy` is
// LOGGED_ONLY_WHY when nothing but the switch kept it from being bought, or the
// rule that would have held it back anyway (the extreme-fear put brake, a gate,
// a full engine, the fund already held).
//
// One trade per name is open at a time and a loss is followed by five sessions
// off, as with real trades, so the trades do not overlap and a plain t fits.
//
// Read only: nothing here opens, closes, sizes or switches a trade.

export const LOGGED_ONLY_WHY = "logged only: no sign this setup works, so it is not bought";

const fin = (v) => typeof v === "number" && Number.isFinite(v);
const r1 = (v) => (fin(v) ? Math.round(v * 10) / 10 : null);

function stats(list) {
  const x = list.map((t) => t.optionPnlPct), n = x.length;
  if (!n) return { n: 0, winRate: null, avg: null, t: null };
  const m = x.reduce((a, b) => a + b, 0) / n;
  const sd = n > 2 ? Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) : null;
  return { n, winRate: Math.round((x.filter((v) => v > 0).length / n) * 100), avg: r1(m), t: sd > 0 ? r1(m / (sd / Math.sqrt(n))) : null };
}

// es: state.engines[id]; key: the setup; split: { fact, at, label } from
// config.mjs (`logSplit`), the group read apart.
//   all     every logged trade that closed
//   bought  the ones only the switch kept out (the EV gate would have passed)
//   high    the split group, of all
export function loggedRead(es, key, split = null) {
  const mine = (l) => (l || []).filter((t) => t?.logged && t.setup === key);
  const closed = mine(es?.shadow?.closed).filter((t) => t.outcome !== "void" && fin(t.optionPnlPct));
  const inSplit = (t) => fin(t.facts?.[split.fact]) && t.facts[split.fact] >= split.at;
  return {
    open: mine(es?.shadow?.open).length, all: stats(closed),
    bought: stats(closed.filter((t) => t.shadowWhy === LOGGED_ONLY_WHY && !t.evSkip)),
    ...(split ? { high: { label: split.label, ...stats(closed.filter(inSplit)) } } : {}),
  };
}
