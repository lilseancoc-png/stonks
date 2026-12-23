// News against open positions (2026-11-29, owner build "news pipeline and
// grade v2", brief item 4).
//
// Every bake checks the structured news events (lib/news-events.mjs) of each
// name an open Top Picks or strategy-engine trade holds, on a fixed ladder:
//
//   flag      a substantive new event whose surprise points against the
//             trade's direction (guidance, deal, regulatory, legal,
//             management, earnings, contract or product; medium or high
//             confidence). Log only.
//   tighten   a flag the price already confirms: the stock moved 2%+ against
//             the trade, after SPY, since the event. Log only: the log keeps
//             what a stop at -25% from the flag would have done.
//   close     one of four clear thesis killers (below). The trade closes at
//             the next decision run's mark through the existing paths: a Top
//             Pick as "thesis-broken" (closeWhy "news"), an engine trade as
//             "news-close" (no cooldown, no learning, like an Owner Avoid).
//
// The thesis killers (reputable source = an SEC filing, the earnings call, a
// wire, an edited publication or a company release; never an analysis site,
// an aggregator or an unknown site; seen in the last three days):
//   buyout     the company is the TARGET of a deal (role "target", high
//              confidence, reputable). Closes option trades on both sides:
//              the stock pins near the offer and the option's thesis is gone.
//              Share trades are flagged only.
//   guide-cut  a new guidance cut (surprise -1 or -2, high confidence,
//              reputable) with the price confirming (2%+ down after SPY).
//              Closes long-direction trades (calls and shares).
//   integrity  a restatement or bankruptcy 8-K item, or a new legal event
//              with surprise -2, high confidence, reputable and the price
//              confirming. Closes long-direction trades.
//   good-news  (2026-12-22, owner) the mirror for puts: a new event of one of
//              the substantive types with surprise +1 or +2, high confidence,
//              reputable, and the price confirming (2%+ up after SPY, by the
//              plain count and by the stock's own beta, so a high-beta stock
//              riding a market bounce does not count). Closes put trades.
//              A protective put (event desk "event-protect") and a straddle
//              leg are not a bet against the stock, so good news never closes
//              one (tradeIsHedge, the test the net-the-book rule uses).
//
// Switches (Owner Settings, build): NEWS_POSITION_FLAGS=0 stops the checks
// and the log; NEWS_POSITION_ACT=0 keeps the checks and the log but never
// closes a trade (a close-level row reads "would close"); NEWS_POSITION_PUTS=0
// drops the good-news rule alone (the event is flagged or tightened as before).
//
// Public repo: the bake prints counts only. The log (news-positions.json) is
// Owner-only. Pure: no network, no AI, no file access.

import { sourceTierOf } from "./news-feed.mjs";

export const NEWS_POSITIONS_KEY = "news-positions.json";
export const NEWS_POSITIONS_VERSION = 1;
export const NEWS_POSITION_LOOKBACK_DAYS = 3;
export const NEWS_POSITION_CONFIRM_PCT = 2;
export const NEWS_POSITION_TIGHT_STOP_PCT = -25;
export const NEWS_POSITION_KEEP = 400;
export const NEWS_POSITION_RULES = Object.freeze({
  buyout: "The company is the target of a deal (reputable source, high confidence)",
  "guide-cut": "A new guidance cut, high confidence, reputable source, the stock down 2%+ after SPY",
  integrity: "A restatement, bankruptcy filing or a major legal blow, the stock down 2%+ after SPY",
  "good-news": "New good news for a stock held short through a put (high confidence, reputable source), the stock up 2%+ after SPY and its beta; protective puts and straddle legs are left alone",
});
// The good-news rule's dated stamp on new Top Picks trades (Track Record
// divider); null while the rule, the closes or the whole check is off.
export const NEWS_PUT_VERSION = "2026-12-22-news-put";
const SUBSTANTIVE = new Set(["guidance", "deal", "regulatory", "legal", "management", "earnings", "contract", "product"]);
const REPUTABLE = new Set(["official", "wire", "publication", "release"]);

export function newsPositionFlagsEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.NEWS_POSITION_FLAGS ?? "1").trim()); }
export function newsPositionActEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.NEWS_POSITION_ACT ?? "1").trim()); }
export function newsPositionPutsEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.NEWS_POSITION_PUTS ?? "1").trim()); }
export function newsPutRuleVersion(env = process.env) {
  return newsPositionFlagsEnabled(env) && newsPositionActEnabled(env) && newsPositionPutsEnabled(env) ? NEWS_PUT_VERSION : null;
}

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r1 = (v) => (fin(v) ? Math.round(v * 10) / 10 : null);

// The trade shape the checks read, from a Top Picks record entry or an
// engine record trade.
export function topPickTrade(e, idOf) {
  if (!e?.symbol) return null;
  return { tradeId: e.tradeId || (idOf ? idOf(e) : null), src: "top-picks", engine: null, symbol: e.symbol, long: e.side !== "put", option: true, entryAt: e.entryDate || null, pnl: num(e.optionPnlPct) };
}
export function engineTrade(t, isShares) {
  if (!t?.symbol || !t.tradeId) return null;
  const shares = typeof isShares === "function" ? !!isShares(t) : false;
  return { tradeId: t.tradeId, src: "engine", engine: t.engine || null, symbol: t.symbol, long: t.side !== "put", option: !shares, entryAt: t.entryDate || null, pnl: num(t.optionPnlPct), ...(tradeIsHedge(t) ? { hedge: true } : {}) };
}
// A leg that is not a view on the stock's direction: an earnings straddle leg
// or an event desk protective hedge (the same two marks lib/engines/book.mjs
// skips when it nets the book).
export function tradeIsHedge(t) {
  return !!t?.straddle || (!!t?.eventDesk && t.setup === "event-protect");
}

function tierOf(ev) {
  return ev?.src?.tier || sourceTierOf(ev?.src?.publisher, null);
}
const recent = (ev, nowMs) => {
  const t = Date.parse(ev?.at || "");
  return Number.isFinite(t) && t <= nowMs + 15 * 60000 && t >= nowMs - NEWS_POSITION_LOOKBACK_DAYS * 86400000;
};
// The stock's move after SPY since the event (from news-events moveSince).
const excessOf = (m) => (m && fin(m.stock) ? m.stock - (fin(m.spy) ? m.spy : 0) : null);
// The smaller of that and the move after beta x SPY (`move.beta`, when known):
// what the good-news rule must see clear the bar.
const excessBothWays = (m) => {
  const ex = excessOf(m);
  return ex != null && fin(m.beta) && fin(m.spy) ? Math.min(ex, m.stock - m.beta * m.spy) : ex;
};

// Which thesis killer an event is for a trade, or null.
export function killerFor(ev, trade, move, { puts = true } = {}) {
  // An opinion or speculative headline (news-events headlineStyle, event
  // labels v2) never closes a trade; a hard 8-K item still can.
  if (ev?.style && !ev.hard) return null;
  // Nor does one the event desk's second check lowered to low once its
  // verdicts apply (lib/event-second-check.mjs, build B).
  if (ev?.secondCheck?.applied && ev.secondCheck.verdict === "low" && !ev.hard) return null;
  const reputable = REPUTABLE.has(tierOf(ev));
  const ex = excessOf(move);
  if (ev.type === "deal" && ev.role === "target" && ev.confidence === "high" && reputable) {
    return trade.option ? "buyout" : null;
  }
  if (!trade.long) {
    if (!puts || trade.hedge || !trade.option) return null;
    const up = excessBothWays(move);
    return SUBSTANTIVE.has(ev.type) && ev.novelty === "new" && ev.surprise >= 1 && ev.confidence === "high" && reputable && up != null && up >= NEWS_POSITION_CONFIRM_PCT ? "good-news" : null;
  }
  const confirmed = ex != null && ex <= -NEWS_POSITION_CONFIRM_PCT;
  if (ev.hard === "restatement" || ev.hard === "bankruptcy") return "integrity";
  if (ev.type === "guidance" && ev.novelty === "new" && ev.surprise <= -1 && ev.confidence === "high" && reputable && confirmed) return "guide-cut";
  if (ev.type === "legal" && ev.novelty === "new" && ev.surprise <= -2 && ev.confidence === "high" && reputable && confirmed) return "integrity";
  return null;
}

// Check every open trade against its name's live events.
//   trades:  [topPickTrade | engineTrade]
//   events:  { SYM: [event...] } (this bake's reads plus the log's last days)
//   moves:   (sym, event) -> { stock, spy, beta? } | null
//   puts:    the good-news rule for puts (NEWS_POSITION_PUTS)
// Returns { rows: [{ tradeId, src, engine, symbol, level, rule, event, at }],
//           closes: Map tradeId -> { rule, title } } (closes empty when act is off).
export function checkNewsPositions({ trades = [], events = {}, moves = () => null, nowIso, act = true, puts = true } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const rows = [];
  const closes = new Map();
  for (const trade of trades) {
    if (!trade?.tradeId) continue;
    const entryMs = Date.parse(trade.entryAt || "") || 0;
    let best = null;
    for (const ev of events[trade.symbol] || []) {
      if (!recent(ev, nowMs)) continue;
      // News from before the trade opened was already there when it opened.
      const evMs = Date.parse(ev.at || "");
      if (Number.isFinite(evMs) && entryMs && evMs < entryMs) continue;
      if (ev.confidence === "low") continue;
      const move = moves(trade.symbol, ev);
      const killer = killerFor(ev, trade, move, { puts });
      let level = null;
      if (killer) level = "close";
      else {
        const dir = trade.long ? 1 : -1;
        const against = SUBSTANTIVE.has(ev.type) && ev.novelty === "new" && ev.surprise && Math.sign(ev.surprise) === -dir;
        if (!against) continue;
        const ex = excessOf(move);
        level = ex != null && ex * dir <= -NEWS_POSITION_CONFIRM_PCT ? "tighten" : "flag";
      }
      const rank = { flag: 1, tighten: 2, close: 3 }[level];
      if (!best || rank > best.rank) best = { rank, level, rule: killer, ev, move };
    }
    if (!best) continue;
    const ex = excessOf(best.move);
    rows.push({
      tradeId: trade.tradeId, src: trade.src, engine: trade.engine, symbol: trade.symbol, long: trade.long, option: trade.option, ...(trade.hedge ? { hedge: true } : {}),
      level: best.level, rule: best.rule || null, acted: best.level === "close" && !!act,
      event: { type: best.ev.type, surprise: best.ev.surprise, confidence: best.ev.confidence, novelty: best.ev.novelty, role: best.ev.role || "none", title: best.ev.title, tier: tierOf(best.ev), at: best.ev.at || null, ...(best.ev.hard ? { hard: best.ev.hard } : {}) },
      moveAfterSpy: r1(ex), pnl: trade.pnl,
    });
    if (best.level === "close" && act) closes.set(trade.tradeId, { rule: best.rule, title: best.ev.title });
  }
  return { rows, closes };
}

// --- the log (what each flag and close was worth) -------------------------------

export function emptyNewsPositionLog() { return { v: NEWS_POSITIONS_VERSION, updatedAt: null, rows: [], last: null }; }
export function readNewsPositionLog(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.rows)) return emptyNewsPositionLog();
  return { ...emptyNewsPositionLog(), ...raw, rows: raw.rows.filter((r) => r && r.tradeId && r.level) };
}

// Add this bake's check rows (one log row per trade and level, first sighting
// kept), then follow each open row: the trade's P/L now, the lowest since the
// flag, whether a stop at -25% from the flag would have fired, and the final
// P/L once the trade closes.
//   open:    Map tradeId -> current pnl (trades still open)
//   closed:  Map tradeId -> { pnl, status } (trades closed, any time)
export function updateNewsPositionLog(prior, { rows = [], open = new Map(), closed = new Map(), nowIso } = {}) {
  const log = readNewsPositionLog(prior);
  const byKey = new Map(log.rows.map((r) => [`${r.tradeId}|${r.level}`, r]));
  let added = 0;
  for (const r of rows) {
    const k = `${r.tradeId}|${r.level}`;
    if (byKey.has(k)) continue;
    const row = { ...r, flaggedAt: nowIso, pnlAtFlag: r.pnl, minAfter: r.pnl, lastPnl: r.pnl, done: false };
    delete row.pnl;
    byKey.set(k, row);
    log.rows.push(row);
    added++;
  }
  for (const row of log.rows) {
    if (row.done) continue;
    if (closed.has(row.tradeId)) {
      const c = closed.get(row.tradeId);
      row.finalPnl = num(c?.pnl);
      row.closedBy = c?.status || null;
      row.done = true;
      if (fin(row.finalPnl)) row.minAfter = fin(row.minAfter) ? Math.min(row.minAfter, row.finalPnl) : row.finalPnl;
    } else if (open.has(row.tradeId)) {
      const p = num(open.get(row.tradeId));
      if (p != null) { row.lastPnl = p; row.minAfter = fin(row.minAfter) ? Math.min(row.minAfter, p) : p; }
    }
    // The tighten counterfactual: a stop at -25% (of the option's value) from
    // the P/L at the flag.
    if (row.level !== "close" && fin(row.pnlAtFlag) && fin(row.minAfter)) {
      const stopAt = ((1 + row.pnlAtFlag / 100) * (1 + NEWS_POSITION_TIGHT_STOP_PCT / 100) - 1) * 100;
      row.wouldStop = row.minAfter <= stopAt;
      row.stopAt = r1(stopAt);
    }
  }
  let kept = log.rows.sort((a, b) => String(a.flaggedAt).localeCompare(String(b.flaggedAt)));
  if (kept.length > NEWS_POSITION_KEEP) kept = kept.slice(-NEWS_POSITION_KEEP);
  return { log: { ...log, v: NEWS_POSITIONS_VERSION, updatedAt: nowIso, rows: kept }, added };
}

// The summary the page, the Owner brief and the build log read (counts and
// the open rows; the log itself keeps the history).
export function newsPositionSummary(log, { act = true, flags = true, puts = true } = {}) {
  const rows = readNewsPositionLog(log).rows;
  const openRows = rows.filter((r) => !r.done);
  const byLevel = (lvl) => rows.filter((r) => r.level === lvl);
  const doneStat = (list) => {
    const d = list.filter((r) => r.done && fin(r.finalPnl) && fin(r.pnlAtFlag));
    if (!d.length) return { n: 0 };
    const after = d.map((r) => r.finalPnl - r.pnlAtFlag);
    return { n: d.length, avgAfterFlag: r1(after.reduce((s, x) => s + x, 0) / d.length), worse: d.filter((r) => r.finalPnl < r.pnlAtFlag).length };
  };
  return {
    v: NEWS_POSITIONS_VERSION, act, flags, puts,
    counts: { flag: byLevel("flag").length, tighten: byLevel("tighten").length, close: byLevel("close").length, open: openRows.length },
    afterFlag: doneStat(byLevel("flag")), afterTighten: doneStat(byLevel("tighten")),
    tightenStops: byLevel("tighten").filter((r) => r.wouldStop).length,
    open: openRows.map((r) => ({ tradeId: r.tradeId, src: r.src, engine: r.engine, symbol: r.symbol, level: r.level, rule: r.rule, acted: r.acted, event: r.event, flaggedAt: r.flaggedAt, pnlAtFlag: r.pnlAtFlag, lastPnl: r.lastPnl })),
    rules: NEWS_POSITION_RULES,
  };
}
