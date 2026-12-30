// lib/mcp/book-tools.mjs — the Owner book exposure read on the Mingstreet MCP
// (2026-11-25).
//
// get_book_exposure (Owner): every open Top Picks and strategy-engine trade at
// the size the Webull paper account holds, as one book: net stock exposure
// (delta $), the same in S&P 500 dollars (each stock's beta to SPY over the
// last year), gross exposure, time decay a day and a week, volatility exposure,
// a 1-in-20 bad day, exposure by engine and by stock, and "opposite bets"
// (one trade long a stock, another short it). The same math and the same
// sizing rule as the Open picks "Book risk" panel (lib/book-risk.mjs
// positionOf / bySymbol), so the two agree.
//
// Sizes: ctx.bookSizes (lib/mcp/read-only-store.mjs bookSizesReader) opens the
// Webull ledger on the server and returns only each trade's size fields; the
// ledger itself stays unreadable through the MCP. Read-only, zero AI calls, no
// fetch beyond the store. Owner Settings switch MCP_BOOK_EXPOSURE turns it off.
import { bookRiskFactory } from "../book-risk.mjs";
import { BOOK_CRASHES } from "../book-risk-crashes.mjs";
import { greeks, bsPrice, expiryCloseEpochSec } from "../greeks.mjs";
import { pickTradeId } from "../pick-trade-text.mjs";
import { ENGINES } from "../engines/config.mjs";
import { bookEffect } from "../event-desk.mjs";

const OWNER = "owner";
const SKIP_WORDS = { missed: "missed at Webull", "not-bought": "not bought at Webull", closed: "already closed at Webull", shared: "held by another trade on the same contract", "no-price": "no price", "no-expiry": "no expiry", "no-contract": "no contract" };
const round = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v));

// The book's numbers, shared by get_book_exposure and the Owner's My trades
// page. read(key) -> a published file's JSON (throws when missing);
// heldSizes() -> the ledger's held sizes (bookSizesReader). ownerOpen: the
// Owner's own open hand trades (lib/owner-trades.mjs ownerPositions), or null.
// The Owner's trades are measured in their own `owner` block and never enter
// `book`, `by_engine` or `by_stock` (Owner rule, 2026-11-29: nothing the Owner
// does changes an engine number).
export async function computeBookExposure({ read, heldSizes = null, ownerOpen = null, nowMs = Date.now(), args = {} }) {
  const warnings = [];
  const record = (await read("picks-accuracy.json")).payload;
  let engines = null;
  try { engines = (await read("engines.json")).payload; } catch { warnings.push("ENGINES_UNAVAILABLE: the engines' file could not be read; only Top Picks trades are counted."); }
  let ledger = null;
  try { ledger = heldSizes ? await heldSizes() : null; } catch { ledger = null; }
  if (!ledger) warnings.push("WEBULL_SIZES_UNAVAILABLE: the Webull paper ledger could not be read, so every trade uses its record's own size.");
  let days = null;
  try { days = (await read("market-days.json")).payload; } catch { warnings.push("NO_MARKET_DAYS: last year's daily moves could not be read, so S&P 500 dollars, betas and the bad day are missing."); }

  // The build's own risk-free rate (the panel's RFR) and its saved spots
  // (the panel's SPOTS come from the same bake), so the two agree.
  let rate = null, spots = {};
  try { const rf = (await read("rfr-history.json")).payload; if (Number.isFinite(Number(rf?.rate))) rate = Number(rf.rate); } catch { rate = null; }
  try { for (const t of (await read("heatmap.json")).payload?.tickers || []) if (t?.t && Number(t.sp) > 0) spots[t.t] = Number(t.sp); } catch { spots = {}; }
  const BR = bookRiskFactory({ price: bsPrice, greeks, r: rate ?? undefined });
  const nowSec = nowMs / 1000;
  const env = {
    ledger,
    spot: (sym, last, entry) => Number(last) || spots[sym] || Number(entry) || 0,
    yrs: (exp) => Math.max(1e-6, (expiryCloseEpochSec(exp) - nowSec) / (365.25 * 86400)),
    tradeId: pickTradeId,
  };
  const pos = [], skipped = {};
  const add = (r) => { if (r.skip) skipped[r.skip] = (skipped[r.skip] || 0) + 1; else pos.push(r); };
  for (const o of Array.isArray(record?.open) ? record.open : []) add(BR.positionOf(o, "Top Picks", false, env));
  for (const e of Array.isArray(engines?.engines) ? engines.engines : []) {
    for (const t of Array.isArray(e?.open) ? e.open : []) if (t && t.tradeId) add(BR.positionOf(t, t.madeBy || ENGINES[t.engine]?.name || String(t.engine || "Engine"), true, env));
  }
  // A missing implied volatility: the stock's own swings over the year
  // (else 45%), the panel's own rule (BR.fillIv).
  const series = days ? BR.seriesFrom(days) : null;
  BR.fillIv(pos, series);
  const ivEst = pos.filter((p) => p.ivEst).length;
  const G = pos.map(BR.greeksOf);
  const covid = BOOK_CRASHES.windows.find((w) => w.id === "covid-2020");
  const A = series && pos.length ? BR.analyze(pos, series, { crisisRho: covid ? covid.corr : null }) : null;
  const betas = A?.ok ? A.betas : null;
  const BS = BR.bySymbol(pos, G, betas);
  let net = 0, gross = 0, theta = 0, week = 0, vega = 0, value = 0;
  const src = {};
  pos.forEach((p, i) => {
    const g = G[i];
    net += g.deltaUsd; gross += Math.abs(g.deltaUsd); theta += g.thetaUsd; week += BR.decayOver(p, 7); vega += g.vegaUsd; value += g.valueUsd;
    const s = src[p.src] = src[p.src] || { made_by: p.src, trades: 0, net_delta_usd: 0, sp500_usd: betas ? 0 : null, decay_per_day_usd: 0 };
    s.trades++; s.net_delta_usd += g.deltaUsd; s.decay_per_day_usd += g.thetaUsd;
    if (betas) s.sp500_usd += g.deltaUsd * (betas[p.symbol] ?? 1);
  });
  const sym = args.symbol ? String(args.symbol).replace(/^\$/, "").toUpperCase() : null;
  let rows = BS.rows;
  if (sym) rows = rows.filter((r) => r.symbol === sym);
  if (args.opposite_bets_only) rows = rows.filter((r) => r.clash);
  if (sym && !BS.rows.some((r) => r.symbol === sym)) warnings.push(`NOT_HELD: no open trade on ${sym} in the paper book.`);
  const tradeKind = (t) => (t.kind === "shares" ? "shares" : `${t.side}${t.spread ? " spread" : ""}`);
  const basisById = Object.fromEntries(pos.map((p) => [p.id, p.basis]));
  const spyRow = pos.find((p) => p.symbol === "SPY");
  const spySpot = spyRow ? spyRow.S : spots.SPY || null;
  const results = {
    book: {
      trades: pos.length,
      net_delta_usd: round(net),
      sp500_usd: A?.ok ? round(A.betaDelta) : null,
      sp500_shares_equiv: A?.ok && spySpot ? Math.round(A.betaDelta / spySpot) : null,
      gross_delta_usd: round(gross),
      decay_per_day_usd: round(theta),
      decay_per_week_usd: round(week),
      vega_per_vol_point_usd: round(vega),
      value_usd: round(value),
      bad_day_1_in_20_usd: A?.ok ? round(-A.hist.var95) : null,
      opposite_bets: BS.clashes,
      opposite_bet_symbols: BS.rows.filter((r) => r.clash).map((r) => r.symbol),
    },
    by_engine: Object.values(src).sort((a, b) => Math.abs(b.net_delta_usd) - Math.abs(a.net_delta_usd))
      .map((s) => ({ ...s, net_delta_usd: round(s.net_delta_usd), sp500_usd: round(s.sp500_usd), decay_per_day_usd: round(s.decay_per_day_usd) })),
    by_stock: rows.map((r) => ({
      symbol: r.symbol,
      net_delta_usd: round(r.deltaUsd),
      beta: r.beta == null ? null : Math.round(r.beta * 100) / 100,
      sp500_usd: round(r.betaUsd),
      decay_per_day_usd: round(r.thetaUsd),
      opposite_bets: r.clash ? { nets: r.clash.nets, long_by: r.clash.longBy, short_by: r.clash.shortBy, cancelled_usd: round(r.clash.cancelledUsd) } : null,
      trades: r.trades.map((t) => ({ trade_id: t.id, made_by: t.src, kind: tradeKind(t), size: t.qty, size_unit: t.kind === "shares" ? "shares" : "contracts", size_from: basisById[t.id] || null, delta_usd: round(t.deltaUsd) })),
    })),
    left_out: Object.fromEntries(Object.entries(skipped).map(([k, n]) => [SKIP_WORDS[k] || k, n])),
  };
  if (ivEst) warnings.push(`IV_ESTIMATED: ${ivEst} option trade(s) had no implied volatility on the record; the stock's own one-year swings (or 45%) stand in.`);
  const notSent = pos.filter((p) => p.basis === "not-sent" || p.basis === "record").length;
  if (ledger && notSent) warnings.push(`RECORD_SIZE: ${notSent} trade(s) have no Webull ledger row, so their record's own size is used.`);
  // Last, after every engine number is done, and fenced: a problem with the
  // Owner's trades drops only the Owner block, never the engine book.
  if (ownerOpen) {
    try {
      const owner = ownerBlock({ BR, series, open: ownerOpen, spot: (sym) => spots[sym] || Number(pos.find((p) => p.symbol === sym)?.S) || 0, nowSec, enginePos: pos, engineG: G });
      results.owner = owner.block;
      if (owner.warnings.length) warnings.push(...owner.warnings);
    } catch {
      warnings.push("OWNER_BLOCK_FAILED: your own trades could not be measured this time; the engine book above is complete.");
    }
  }
  return { results, warnings, record, ivEst, notSent: pos.filter((p) => p.basis === "not-sent" || p.basis === "record").length, ledger, calc: { BR, pos, betas } };
}

// The Owner's own open hand trades as a book of their own (2026-11-30): the
// same math as the engine book, run on the Owner's positions alone, so not
// one engine number moves. by_stock adds the engines' net delta $ on the same
// stock and flags where the Owner leans the other way. Prices: the build's
// saved spots (live marks are the My trades page's own, from /api/quotes).
export function ownerBlock({ BR, series, open, spot, nowSec, enginePos = [], engineG = [] }) {
  const warnings = [], pos = [], skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  for (const r of Array.isArray(open) ? open : []) {
    if (!r || !r.symbol || !Number.isFinite(Number(r.units)) || !Number(r.units)) { skip("no size"); continue; }
    const S = Number(spot(r.symbol)) || 0;
    if (!(S > 0)) { skip("no price"); continue; }
    const base = { id: r.id, symbol: r.symbol, src: "Owner", label: r.label || "owner", what: r.what || null, S, basis: "held", trade: null };
    if (r.instrument === "EQUITY") { pos.push({ ...base, side: "shares", kind: "shares", T: 0, legs: [], shares: Number(r.units) }); continue; }
    const legs = Array.isArray(r.legs) ? r.legs : [];
    const exps = [...new Set(legs.map((l) => l.expiry))];
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(exps.sort()[0] || "");
    if (!legs.length || !m) { skip("no contract"); continue; }
    if (exps.length > 1) warnings.push(`OWNER_CALENDAR: ${r.symbol} has legs on more than one expiry; every leg is priced to the nearest one.`);
    const exp = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000;
    const T = Math.max(1e-6, (expiryCloseEpochSec(exp) - nowSec) / (365.25 * 86400));
    const units = Number(r.units);
    const L = legs.map((l) => ({ type: String(l.type).toLowerCase() === "put" ? "put" : "call", K: Number(l.strike), q: units * (l.side === "SELL" ? -1 : 1), iv: null }));
    if (L.some((l) => !(l.K > 0))) { skip("no contract"); continue; }
    pos.push({ ...base, side: L[0].type, kind: "option", T, exp, legs: L, shares: 0 });
  }
  BR.fillIv(pos, series);
  const G = pos.map(BR.greeksOf);
  const A = series && pos.length ? BR.analyze(pos, series, {}) : null;
  const betas = A?.ok ? A.betas : null;
  let net = 0, gross = 0, theta = 0, week = 0, vega = 0, value = 0;
  const bySym = new Map();
  pos.forEach((p, i) => {
    const g = G[i];
    net += g.deltaUsd; gross += Math.abs(g.deltaUsd); theta += g.thetaUsd; week += BR.decayOver(p, 7); vega += g.vegaUsd; value += g.valueUsd;
    const row = bySym.get(p.symbol) || { symbol: p.symbol, net_delta_usd: 0, decay_per_day_usd: 0, trades: [] };
    row.net_delta_usd += g.deltaUsd; row.decay_per_day_usd += g.thetaUsd;
    row.trades.push({ trade_id: p.id, what: p.what, label: p.label, agent_placed: p.label === "top-picks-match", kind: p.kind === "shares" ? "shares" : p.legs.length > 1 ? `${p.side} spread` : p.side,
      size: p.kind === "shares" ? Math.abs(p.shares) : Math.abs(p.legs[0].q), size_unit: p.kind === "shares" ? "shares" : "contracts", delta_usd: round(g.deltaUsd), iv_estimated: !!p.ivEst });
    bySym.set(p.symbol, row);
  });
  // The engines' own exposure on the same stock: read only, for the "against
  // the engines" flag.
  const engineNet = {};
  enginePos.forEach((p, i) => { engineNet[p.symbol] = (engineNet[p.symbol] || 0) + (engineG[i]?.deltaUsd || 0); });
  const rows = [...bySym.values()].sort((a, b) => Math.abs(b.net_delta_usd) - Math.abs(a.net_delta_usd)).map((r) => {
    const e = engineNet[r.symbol];
    return { ...r, net_delta_usd: round(r.net_delta_usd), decay_per_day_usd: round(r.decay_per_day_usd), beta: betas && betas[r.symbol] != null ? Math.round(betas[r.symbol] * 100) / 100 : null,
      sp500_usd: betas ? round(r.net_delta_usd * (betas[r.symbol] ?? 1)) : null,
      engines_net_delta_usd: e == null ? null : round(e), against_engines: e != null && Math.abs(e) >= 1 && Math.abs(r.net_delta_usd) >= 1 && Math.sign(e) !== Math.sign(r.net_delta_usd) };
  });
  const ivEst = pos.filter((p) => p.ivEst).length;
  if (ivEst) warnings.push(`OWNER_IV_ESTIMATED: ${ivEst} of your option trade(s) are priced with the stock's own one-year swings (or 45%), not a quoted implied volatility.`);
  return {
    warnings: [...new Set(warnings)],
    block: {
      trades: pos.length,
      net_delta_usd: round(net),
      sp500_usd: A?.ok ? round(A.betaDelta) : null,
      gross_delta_usd: round(gross),
      decay_per_day_usd: round(theta),
      decay_per_week_usd: round(week),
      vega_per_vol_point_usd: round(vega),
      value_usd: round(value),
      bad_day_1_in_20_usd: A?.ok ? round(-A.hist.var95) : null,
      against_engines_symbols: rows.filter((r) => r.against_engines).map((r) => r.symbol),
      by_stock: rows,
      left_out: skipped,
    },
  };
}

// The event desk's suggestions for the MCP: the live ones (internal times
// dropped), the last 10 scored, and the record per kind.
function suggestionsOf(sg, { sym = null, kind = null } = {}) {
  if (!sg) return null;
  const keep = (x) => (!sym || x.sym === sym) && (!kind || kind === "all" || (kind === "macro" ? !/^earnings\|/.test(x.event) : /^earnings\|/.test(x.event)));
  const clean = ({ startMs, exitMs, ...x }) => ({ ...x, exit_at: exitMs ? new Date(exitMs).toISOString() : null });
  return { live: (sg.live || []).filter(keep).map(clean), scored: (sg.scored || []).filter(keep).slice(0, 10).map(clean), record: sg.record || {}, engine_mode: sg.engineMode || null, placing: "Protect ideas are traded on paper by the Earnings engine (Owner Settings ENGINES_EVENT_DESK: auto, approved only, or off), only on events with enough visibility; each item's engineTrade names the trade it became. An item marked logOnly (SPY reaction ideas since 2026-12-30, Owner Settings ENGINES_REACTION_LOG_ONLY) is logged and scored, not traded: the engine could only trade it after most of the move. The iron condor and anything the Owner skips are never traded; the capped premium sale is placed by hand. Nothing here places an order." };
}

export function bookTools({ fail, envelope, readKey }) {
  return [{
    name: "get_book_exposure",
    title: "Read the paper book's exposure",
    audience: OWNER,
    bookExposure: true,
    description: "The whole Webull paper book (every open Top Picks and strategy-engine trade, options and shares, at the size the paper account holds) as one position: net exposure in delta $ and in S&P 500 dollars (beta-weighted, with the SPY-share equivalent), gross exposure, time decay per day and week, P/L per point of implied volatility, a 1-in-20 bad day from last year's moves, exposure by engine (`made_by`) and by stock with an `opposite_bets` tag where one trade is long a stock and another short it. Same numbers as the Book risk panel on Open picks. Filter with `symbol` or `opposite_bets_only`. The Owner's hand trades come in a separate `owner` block, never in the engine totals. Owner only; read-only; sizes only from Webull (no orders, prices or account data).",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", maxLength: 12, pattern: "^\\$?[A-Za-z][A-Za-z0-9.^=-]{0,9}$", description: "Only this stock's row in by_stock (the book totals still cover every trade)." },
        opposite_bets_only: { type: "boolean", description: "Only the stocks with opposite bets in by_stock." },
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required");
      if (ctx.env?.MCP_BOOK_EXPOSURE === "0") fail("NOT_FOUND", "The book exposure read is switched off");
      const owner = ctx.bookSizes && typeof ctx.bookSizes.ownerOpen === "function" ? await ctx.bookSizes.ownerOpen().catch(() => null) : null;
      const { results, warnings, record } = await computeBookExposure({ read: (key) => readKey(ctx, key), heldSizes: ctx.bookSizes ? () => ctx.bookSizes.heldSizes() : null,
        ownerOpen: owner, nowMs: ctx.now(), args });
      return envelope(ctx, {
        tool: "get_book_exposure",
        source: { files: ["picks-accuracy.json", "engines.json", "market-days.json", "heatmap.json", "rfr-history.json"], sizes: "Webull paper account (held quantity only)", page: "/?tab=open-picks" },
        payload: record?.builtAtIso ? { builtAtIso: record.builtAtIso } : null,
        owner: true,
        warnings,
        limitations: [
          "Prices are each trade's last saved mark from the latest build (else its entry price), not live quotes; options are priced with Black-Scholes at each trade's implied volatility at entry.",
          "size_from: held = filled at Webull, pending = order still working (size asked for), not-sent / record = the record's own size (no ledger row, or the ledger could not be read).",
          "owner (when present): the Owner's own hand trades from the My trades record, priced at the build's saved prices with the stock's one-year swings standing in for implied volatility; kept out of every engine number.",
          "Delta $ is the stock-equivalent position: if every stock rose 1%, the book would gain about 1% of it. Decay a day is the options' theta (calendar days); decay a week is the next seven days repriced at today's prices and volatility, so an option expiring inside the week loses at most its value.",
        ],
        results,
      });
    },
  }, {
    name: "stress_book",
    title: "Stress-test the paper book",
    audience: OWNER,
    bookExposure: true,
    description: "What the whole Webull paper book (every open Top Picks and strategy-engine trade at its held size) would gain or lose if the market moved: a grid of S&P 500 moves (each stock moved by its one-year beta, options repriced with implied volatility up 1 point per 1% fall and down half a point per 1% rise), your own scenario (`spy_move_pct`, `iv_change_points`, `days_forward`), and four past sell-offs replayed on today's trades (each stock's own move in that window where it traded, else beta times SPY's; IV up by the VIX's rise). Each result splits by engine and lists the worst trades. Same math as the Book risk panel. The Owner's hand trades are not included. Owner only; read-only.",
    inputSchema: {
      type: "object",
      properties: {
        spy_move_pct: { type: "number", minimum: -60, maximum: 60, description: "Your scenario: S&P 500 move in percent." },
        iv_change_points: { type: "number", minimum: -40, maximum: 80, description: "Your scenario: implied volatility change in points (default from the move: +1 per 1% fall, -0.5 per 1% rise)." },
        days_forward: { type: "integer", minimum: 0, maximum: 90, description: "Your scenario: days of time decay before the move (default 0)." },
        replays: { type: "boolean", description: "Include the past sell-off replays (default true)." },
        worst: { type: "integer", minimum: 1, maximum: 25, description: "Worst trades listed per scenario (default 5)." },
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required");
      if (ctx.env?.MCP_BOOK_EXPOSURE === "0") fail("NOT_FOUND", "The book exposure read is switched off");
      const { results: base, warnings, record, calc } = await computeBookExposure({ read: (key) => readKey(ctx, key), heldSizes: ctx.bookSizes ? () => ctx.bookSizes.heldSizes() : null, nowMs: ctx.now() });
      const { BR, pos, betas } = calc;
      const worstN = args.worst || 5;
      const ivFor = (m) => (m < 0 ? -m : -m / 2) / 100;
      const run = (label, spyPct, ivAdd, days = 0) => {
        let total = 0;
        const bySrc = {}, rows = [];
        for (const p of pos) {
          const move = (betas && betas[p.symbol] != null ? betas[p.symbol] : 1) * spyPct / 100;
          const v = BR.pnlOf(p, move, days / 365.25, ivAdd);
          total += v; bySrc[p.src] = (bySrc[p.src] || 0) + v;
          rows.push({ trade_id: p.id, symbol: p.symbol, made_by: p.src, stock_move_pct: Math.round(move * 1000) / 10, pnl_usd: round(v) });
        }
        rows.sort((a, b) => a.pnl_usd - b.pnl_usd);
        return { scenario: label, spy_move_pct: spyPct, iv_change_points: Math.round(ivAdd * 1000) / 10, days_forward: days, pnl_usd: round(total),
          by_engine: Object.fromEntries(Object.entries(bySrc).map(([k, v]) => [k, round(v)])), worst_trades: rows.slice(0, worstN) };
      };
      const grid = [-20, -10, -5, -2, 2, 5].map((m) => run(`S&P 500 ${m > 0 ? "+" : ""}${m}%`, m, ivFor(m)));
      const mine = args.spy_move_pct != null || args.iv_change_points != null || args.days_forward
        ? run("your scenario", args.spy_move_pct ?? 0, args.iv_change_points != null ? args.iv_change_points / 100 : ivFor(args.spy_move_pct ?? 0), args.days_forward || 0) : null;
      const replays = args.replays === false ? [] : BOOK_CRASHES.windows.map((w) => {
        const r = BR.replay(pos, w, betas);
        return { scenario: r.label, from: r.from, to: r.to, spy_move_pct: r.spy != null ? Math.round(r.spy * 1000) / 10 : null, iv_change_points: Math.round(r.ivAdd * 1000) / 10, pnl_usd: round(r.total),
          stocks_with_own_move: r.own, stocks_via_beta: r.viaBeta, by_engine: Object.fromEntries(Object.entries(r.bySrc).map(([k, v]) => [k, round(v)])),
          worst_trades: r.rows.slice(0, worstN).map((x) => ({ trade_id: x.id, symbol: x.symbol, made_by: x.src, stock_move_pct: Math.round(x.move * 1000) / 10, pnl_usd: round(x.pnl) })) };
      });
      if (!betas) warnings.push("NO_BETAS: one-year betas were missing, so every stock moves one for one with the S&P 500.");
      return envelope(ctx, {
        tool: "stress_book",
        source: { files: ["picks-accuracy.json", "engines.json", "market-days.json", "heatmap.json", "rfr-history.json"], sizes: "Webull paper account (held quantity only)", page: "/?tab=open-picks" },
        payload: record?.builtAtIso ? { builtAtIso: record.builtAtIso } : null,
        owner: true,
        warnings,
        limitations: ["A what-if on today's trades at their last saved marks, not a forecast. Betas are one year of daily moves; a crash can move stocks together more than that.", "The IV rule for the grid is a rule of thumb; past sell-offs use the VIX's own rise in that window."],
        results: { book: { trades: base.book.trades, net_delta_usd: base.book.net_delta_usd, sp500_usd: base.book.sp500_usd, value_usd: base.book.value_usd }, grid, ...(mine ? { your_scenario: mine } : {}), replays },
      });
    },
  }, {
    // Event desk build C (2026-12-03, lib/event-desk.mjs): the bake's cards
    // plus, at read time, what each scenario would do to the paper book in
    // dollars (bookEffect: stress_book's own pnlOf and IV rule). With the
    // book read off (MCP_BOOK_EXPOSURE) or failing, the cards come without
    // dollars. Not hidden by that switch: the cards carry no Webull data.
    name: "get_event_desk",
    title: "Read the event desk",
    audience: OWNER,
    eventDesk: true,
    description: "Mingstreet's event desk: a card for each Fed decision, CPI, jobs report and core PCE in the next two weeks, for the earnings of every stock held or in Top Picks, and (kind `company`) for dated events of held, picked and watched names (hearings, rules, court dates), each with `implied`, the move the stock's options hold through that date (`eventPct` = the event's part). Other cards: the market's guess, past moves and surprises, `expected` (the S&P 500 move to expect that day), the implied move against past prints and the usual IV drop. Size-only scenarios show the Webull paper book's dollars by engine; numbers in the written read are checked by code. `journal`: what the desk said before each past event and what happened; `scorecard`: expected against actual moves. `suggestions`: defined-risk ideas (SPY reactions: logged only) with cost, worst loss, the Owner's choice, its engine trade and each kind's record. Places nothing. Owner only; read-only.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["all", "macro", "earnings", "company"], description: "Which cards (default all)." },
        symbol: { type: "string", maxLength: 12, pattern: "^\\$?[A-Za-z][A-Za-z0-9.^=-]{0,9}$", description: "Only this stock's earnings and company event cards and journal entries." },
        days: { type: "integer", minimum: 1, maximum: 14, description: "Cards for events within this many days (default 14)." },
        book: { type: "boolean", description: "Add the paper book's dollars per scenario (default true)." },
        journal: { type: "integer", minimum: 0, maximum: 100, description: "Most recent journal entries listed (default 20; 0 = summary only)." },
        worst: { type: "integer", minimum: 1, maximum: 10, description: "Worst trades listed per scenario (default 3)." },
      },
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required");
      const { payload } = await readKey(ctx, "event-desk.json");
      const warnings = [];
      const nowMs = ctx.now();
      const sym = args.symbol ? String(args.symbol).replace(/^\$/, "").toUpperCase() : null;
      const endMs = nowMs + (args.days || 14) * 86400000;
      let cards = (Array.isArray(payload?.cards) ? payload.cards : []).filter((c) => c.startMs == null || (c.startMs > nowMs - 6 * 3600000 && c.startMs <= endMs));
      const ofKind = (x) => (args.kind === "macro" ? x.kind !== "earnings" && x.kind !== "company" : args.kind === "earnings" || args.kind === "company" ? x.kind === args.kind : true);
      const about = (x) => !sym || x.sym === sym || (x.syms || []).includes(sym);
      cards = cards.filter((c) => ofKind(c) && about(c));
      let calc = null, bookTrades = null;
      if (args.book !== false && cards.length) {
        if (ctx.env?.MCP_BOOK_EXPOSURE === "0") warnings.push("BOOK_OFF: the book exposure read is switched off, so the cards come without dollars.");
        else {
          try {
            const b = await computeBookExposure({ read: (key) => readKey(ctx, key), heldSizes: ctx.bookSizes ? () => ctx.bookSizes.heldSizes() : null, nowMs });
            calc = b.calc; bookTrades = b.results.book.trades;
            warnings.push(...b.warnings);
            if (!calc.betas) warnings.push("NO_BETAS: one-year betas were missing, so every stock moves one for one with the S&P 500 on macro cards.");
          } catch {
            warnings.push("BOOK_UNAVAILABLE: the paper book could not be read, so the cards come without dollars.");
          }
        }
      }
      const reads = payload?.reads || {};
      const out = cards.map((c) => {
        const { startMs, ...card } = c;
        const r = reads[c.id];
        const dollars = calc ? bookEffect(c, { ...calc, worst: args.worst || 3 }) : null;
        return {
          ...card,
          starts_at: startMs ? new Date(startMs).toISOString() : null,
          ...(dollars ? { book: dollars } : {}),
          read: r?.text ? { text: r.text, written: r.on, model: r.model || null, ...(r.stale ? { stale: true } : {}) } : r?.dropped ? { dropped: r.dropped, written: r.on } : null,
        };
      });
      let journal = Array.isArray(payload?.journal) ? payload.journal : [];
      journal = journal.filter((e) => ofKind(e) && about(e));
      const nJ = args.journal == null ? 20 : args.journal;
      if (payload?.builtAtIso && nowMs - Date.parse(payload.builtAtIso) > 36 * 3600000) warnings.push("STALE: the event desk was last built more than 36 hours ago.");
      return envelope(ctx, {
        tool: "get_event_desk",
        source: { files: ["event-desk.json", ...(calc ? ["picks-accuracy.json", "engines.json", "market-days.json", "heatmap.json", "rfr-history.json"] : [])], ...(calc ? { sizes: "Webull paper account (held quantity only)" } : {}) },
        payload: payload?.builtAtIso ? { builtAtIso: payload.builtAtIso } : null,
        owner: true,
        warnings,
        limitations: [
          "Scenarios are sizes from the records (typical and big moves), not forecasts of direction. Macro: each stock moves by its one-year beta times the S&P 500 move, implied volatility +1 point per 1% fall and -0.5 per 1% rise (stress_book's rule). Earnings: only that stock moves; its options lose the stock's median past IV drop after a print (10 points when fewer than two prints have one). Company event: only the named stocks move, by the size their option prices hold, implied volatility unchanged; the card's date can slip.",
          "Dollars use each trade's last saved mark and the Webull held size, the same as get_book_exposure; the Owner's hand trades are not included.",
          ...(payload?.scorecard ? ["`expected` is an average size, never a direction: basis `vix1d` is Cboe's one-day volatility index at the evening before's close, `scaled` is the past average since 2007 scaled by the VIX. About 6 in 10 days should stay inside it; in a 142-day test the first was not clearly better than the second."] : []),
          "The written read is optional and checked only for numbers; it is context, never a trade suggestion.",
        ],
        results: { cards: out, book_trades: bookTrades, suggestions: suggestionsOf(payload?.suggest, { sym, kind: args.kind }), journal_summary: payload?.summary || {}, ...(payload?.scorecard ? { scorecard: payload.scorecard } : {}), journal: nJ ? journal.slice(-nJ).reverse() : [] },
      });
    },
  }];
}
