// lib/mcp/position-tools.mjs — evaluate a held position on the Mingstreet MCP.
//
// evaluate_position (Owner, 2026-12-02): one call for a long call, long put or
// long shares: P/L now, greeks, odds, a price x date grid, an exit plan, the
// expected value of holding against selling now (no edge, Mingstreet's own
// forecast with its track record, the caller's view), alternatives with their
// cost, Mingstreet's signals on the stock in one place and a hold / trim /
// exit verdict with the points behind it. Math in lib/position-eval.mjs.
//
// One live Yahoo call (the contract with the stock price, or the stock
// quote), falling back to the last build's saved chain with its time. Every
// other input is a saved build file. Zero AI calls. Places nothing.
// Owner Settings / Vercel switch MCP_POSITION_EVAL=0 hides the tool.
import { evaluatePosition, etDay, expSecOf, loopRowFor, loopCheckOf, yearsLeft } from "../position-eval.mjs";
import { valuationLabFactory, VALUATION_LAB_KEY } from "../valuation-lab.mjs";
import { yahooBookOff, STOCK_QUOTE_BAND_PCT } from "../webull-quotes.mjs";

const OWNER = "owner";
const DATE = "^\\d{4}-\\d{2}-\\d{2}$";
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// Why tastytrade's live quote was not used, from its fetcher's events
// (lib/tastytrade.mjs makeTastyContractFetcher).
export const TASTY_FALLBACK_WHY = Object.freeze({
  "no-login": "the tastytrade login failed", down: "tastytrade missed twice in this request", symbol: "the contract symbol could not be built",
  missing: "tastytrade had no quote for this contract", halted: "the contract is halted", book: "tastytrade's bid or ask was empty or crossed",
  stale: "tastytrade's quote was too old", "no-spot": "tastytrade had the option but not the stock's price",
});

const SCHWAB_FALLBACK_WHY = Object.freeze({
  "no-login": "the Owner's Schwab sign-in is missing or expired", down: "Schwab failed twice in a row", symbol: "the option symbol could not be built",
  call: "the Schwab request failed", missing: "Schwab had no quote for this contract", book: "Schwab's bid or ask was empty or crossed",
  stale: "Schwab's quote was too old",
});

// What evaluate_position's live option read tried, for its `quote_source`
// (2026-12-13: the answer said "live Yahoo" even when tastytrade was tried
// first). onEvent takes the fetcher's events; tastyReads counts quote reads
// actually sent to tastytrade (no read when the login failed, it was down or
// the symbol could not be built).
export function liveSourceTracker({ injected = false } = {}) {
  const st = { tasty: null, why: null, yahooCalls: 0, tastyReads: 0, schwab: null, schwabWhy: null, schwabReads: 0, injected };
  // Schwab's fetcher runs ahead of tastytrade (2026-12-13) and reports on its
  // own channel, so its fallbacks are not read as tastytrade's.
  st.onSchwab = (ev) => {
    const e = String(ev || "");
    if (e === "schwab") { st.schwab = "used"; st.schwabReads += 1; return; }
    if (!e.startsWith("fallback-")) return;
    const k = e.slice(9);
    if (["call", "missing", "book", "stale"].includes(k)) st.schwabReads += 1;
    st.schwab = "tried"; st.schwabWhy = SCHWAB_FALLBACK_WHY[k] || k;
  };
  st.onEvent = (ev) => {
    const e = String(ev || "");
    if (e === "tasty") { st.tasty = "used"; st.tastyReads += 1; return; }
    if (!e.startsWith("fallback-")) return;
    const k = e.slice(9);
    if (!["no-login", "down", "symbol", "no-spot"].includes(k)) st.tastyReads += 1;
    st.tasty = "tried"; st.why = TASTY_FALLBACK_WHY[k] || k;
  };
  st.describe = ({ live = true, rowFrom = null } = {}) => (!live
    ? { priced_from: rowFrom ? `${rowFrom} (live: false)` : "none: not in the saved chain (live: false)" }
    : { priced_from: rowFrom || "none: no live quote and not in the saved chain", ...(st.schwab ? { schwab: st.schwab === "tried" ? `tried; fell back because ${st.schwabWhy || "of an unknown reason"}` : st.schwab } : {}), tastytrade: st.tasty === "tried" ? `tried; fell back because ${st.why || "of an unknown reason"}` : st.tasty });
  return st;
}

export function positionTools({ fail, envelope, readKey, normSymbol }) {
  return [{
    name: "evaluate_position",
    title: "Evaluate a position you hold",
    audience: OWNER,
    positionEval: true,
    live: true,
    description:
      "Should I hold, trim or exit? Evaluates one held long call, long put or long shares: P/L at the mid and the bid, dollar greeks, breakeven and odds of finishing in the money or past it, a P/L grid of prices x dates, an exit plan (target, stop, time stop, each with its stock price), expected value of holding vs selling now (no edge, Mingstreet's forecast with its record, your target), alternatives with their cash cost (sell, trim, roll, spreads; covered call, put, collar for shares), Mingstreet's signals (grade, Top Picks, engines, trend, IV, Valuation lab, credit, events before expiry) and a hold / trim / exit verdict with reasons. Live quote from Schwab, then tastytrade, then Yahoo, then the saved chain (`quote_source`). Research only; places nothing. Owner only.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", maxLength: 12, description: "Stock ticker, e.g. GOOGL. Mingstreet's signals come only for covered stocks." },
        kind: { type: "string", enum: ["call", "put", "shares"], description: "What you hold (long only)." },
        quantity: { type: "number", minimum: 0.0001, maximum: 1000000, description: "Contracts for options, shares for stock." },
        cost: { type: "number", minimum: 0.0001, maximum: 1000000, description: "What you paid: per-share option price (4.58, not 458) or price per share." },
        strike: { type: "number", minimum: 0.01, maximum: 1000000, description: "Option strike (options only)." },
        expiry: { type: "string", pattern: DATE, maxLength: 10, description: "Option expiry YYYY-MM-DD (options only)." },
        opened: { type: "string", pattern: DATE, maxLength: 10, description: "Optional: the day you opened it." },
        live: { type: "boolean", description: "Default true: price the contract with a live quote (Schwab first while signed in, then tastytrade when it is set up, then Yahoo). false uses the last build's saved chain." },
        target_pct: { type: "number", minimum: 5, maximum: 1000, description: "Profit target on your cost, % (default 50)." },
        stop_pct: { type: "number", minimum: -95, maximum: -5, description: "Stop on your cost, % (default -50; shares -8 from here)." },
        time_stop_days: { type: "integer", minimum: 0, maximum: 120, description: "Options: review this many days before expiry (default 21)." },
        view_price: { type: "number", minimum: 0.01, maximum: 1000000, description: "Optional: your own target stock price, to price the position under your view." },
        view_date: { type: "string", pattern: DATE, maxLength: 10, description: "Optional: the date for view_price (default expiry)." },
        prices: { type: "array", items: { type: "number" }, maxItems: 12, description: "Optional stock prices for the scenario grid (default -15% to +15%, the strike and your breakeven)." },
        dates: { type: "array", items: { type: "string", pattern: DATE, maxLength: 10 }, maxItems: 6, description: "Optional dates YYYY-MM-DD for the grid (default today, +1/2/4 weeks, the time stop and expiry)." },
      },
      required: ["symbol", "kind", "quantity", "cost"],
      additionalProperties: false,
    },
    async run(ctx, args) {
      if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required");
      if (ctx.env?.MCP_POSITION_EVAL === "0") fail("NOT_FOUND", "The position check is switched off");
      const sym = normSymbol(args.symbol);
      const kind = args.kind;
      const isOpt = kind === "call" || kind === "put";
      const nowMs = ctx.now();
      const today = etDay(nowMs);
      if (isOpt) {
        if (!(num(args.strike) > 0) || !args.expiry) fail("INVALID_INPUT", "Options need `strike` and `expiry` (YYYY-MM-DD)");
        if (!Number.isInteger(args.quantity)) fail("INVALID_INPUT", "`quantity` is a whole number of contracts for options");
        if (args.expiry < today) fail("INVALID_INPUT", `That option expired on ${args.expiry}`);
        if (args.cost > Number(args.strike)) fail("INVALID_INPUT", "`cost` is the per-share option price (e.g. 4.58), not the dollars per contract");
      }
      const warnings = [];
      const limitations = [
        "Option math is Black-Scholes (European, no dividends) at the IV implied by the mark; American early exercise is ignored.",
        "Signals are the last site build's saved research; the verdict is a fixed points rule, not a forecast or advice.",
      ];
      const missing = [];
      const soft = async (key) => { try { return (await readKey(ctx, key)).payload; } catch { missing.push(key); return null; } };
      const [chain, grades, picks, engines, loopState, loopView, valuation, calendar, rfrHist] = await Promise.all([
        soft(`${sym}.json`), soft("grades.json"), soft("picks.json"), soft("engines.json"), soft("picks-loop-state.json"), soft("picks-loop.json"),
        soft(VALUATION_LAB_KEY), soft("calendar.json"), soft("rfr-history.json"),
      ]);
      if (!chain) warnings.push(`NOT_COVERED: no saved research for ${sym}; live math only, without Mingstreet's signals or alternatives.`);
      const rfr = num(rfrHist?.rate) ?? 0.045;

      // --- the quote: live first, the saved chain second -----------------------------------------
      const quote = { spot: null, spotFrom: null, row: null, rowFrom: null, asOf: null, bid: null };
      const savedSpot = num(chain?.spot);
      // What the live option read tried, for `quote_source` (2026-12-13: the
      // answer said "live Yahoo" even when tastytrade was tried first).
      const liveSrc = liveSourceTracker({ injected: !!ctx.fetchContract });
      if (isOpt) {
        const expSec = expSecOf(args.expiry);
        let liveRow = null;
        if (args.live !== false) {
          try {
            // tastytrade's live quote first (2026-12-10, lib/tastytrade.mjs;
            // Owner Settings MCP_TASTY_QUOTES, needs TASTYTRADE_API_KEY in
            // Vercel), Yahoo when it is off, has no login or no usable quote.
            let fetchContract = ctx.fetchContract;
            if (!fetchContract) {
              const yahooRaw = (await import("../yahoo.mjs")).fetchContract;
              const yahoo = (...a) => { liveSrc.yahooCalls += 1; return yahooRaw(...a); };
              const tastyOn = !["0", "off", "false", "no"].includes(String(process.env.MCP_TASTY_QUOTES ?? "").trim().toLowerCase());
              fetchContract = yahoo;
              liveSrc.tasty = "switched off (MCP_TASTY_QUOTES)";
              if (tastyOn) {
                try {
                  const [{ liveContractFetcher }, { tradingSessionAt }] = await Promise.all([import("../tastytrade.mjs"), import("../extended-hours.mjs")]);
                  const lf = liveContractFetcher({ yahoo, onEvent: liveSrc.onEvent, sessionOf: tradingSessionAt, maxCalls: 3 });
                  fetchContract = lf.fetchContract || yahoo;
                  liveSrc.tasty = lf.tasty ? "not reached" : lf.why === "no credentials" ? "not set up (no TASTYTRADE_API_KEY)" : `not used (${lf.why || "unknown"})`;
                } catch { fetchContract = yahoo; liveSrc.tasty = "not used (it failed to load)"; }
              }
              // Schwab's real-time quote ahead of both (2026-12-13,
              // lib/schwab.mjs; Owner Settings MCP_SCHWAB_QUOTES) while the
              // Owner's 7-day Schwab sign-in is good; else the chain above.
              try {
                const [{ liveSchwabFetcher }, { tradingSessionAt }] = await Promise.all([import("../schwab.mjs"), import("../extended-hours.mjs")]);
                if (!["0", "off", "false", "no"].includes(String(process.env.MCP_SCHWAB_QUOTES ?? "").trim().toLowerCase())) {
                  const sf = await liveSchwabFetcher({ next: fetchContract, switchKey: "MCP_SCHWAB_QUOTES", onEvent: liveSrc.onSchwab, sessionOf: tradingSessionAt, maxCalls: 3, store: ctx.schwabStore || null });
                  fetchContract = sf.fetchContract || fetchContract;
                  if (!sf.schwab) liveSrc.schwab = `not used (${sf.why || "unknown"})`;
                } else liveSrc.schwab = "switched off (MCP_SCHWAB_QUOTES)";
              } catch { /* keep tastytrade / Yahoo */ }
            }
            liveRow = await fetchContract(sym, expSec, kind, Number(args.strike));
            // A tastytrade quote without the stock's price (its stock quote
            // missing) would drop to the saved chain below; ask Yahoo instead.
            if ((liveRow?.source === "tastytrade" || liveRow?.source === "schwab") && !(num(liveRow.spot) > 0) && !ctx.fetchContract) {
              liveSrc.yahooCalls += 1;
              if (liveRow.source === "schwab") { liveSrc.schwab = "tried"; liveSrc.schwabWhy = "Schwab had the option but not a fresh stock price"; }
              else liveSrc.onEvent("fallback-no-spot");
              liveRow = await (await import("../yahoo.mjs")).fetchContract(sym, expSec, kind, Number(args.strike));
            }
          } catch { liveRow = null; }
          if (!liveRow) warnings.push("LIVE_QUOTE_UNAVAILABLE: neither Schwab, tastytrade nor Yahoo returned this contract live; using the last build's saved chain.");
        }
        if (liveRow && num(liveRow.spot) > 0) {
          const liveFrom = liveRow.source === "schwab" ? "live Schwab" : liveRow.source === "tastytrade" ? "live tastytrade" : "live Yahoo";
          quote.spot = Number(liveRow.spot); quote.spotFrom = `${liveFrom} (${liveRow.marketState || "market state unknown"})`;
          quote.row = liveRow; quote.rowFrom = liveFrom; quote.asOf = liveRow.quoteAsOf || new Date(nowMs).toISOString();
          if (liveRow.marketState && liveRow.marketState !== "REGULAR") warnings.push(`MARKET_CLOSED: the market is ${String(liveRow.marketState).toLowerCase()}; option bids and asks may be stale until the open.`);
        } else {
          const rows = chain?.chains?.[String(expSec)]?.[kind === "put" ? "p" : "c"];
          const row = Array.isArray(rows) ? rows.find((x) => Math.abs(Number(x?.s) - Number(args.strike)) < 0.01) : null;
          if (!(savedSpot > 0)) fail("DATA_UNAVAILABLE", `No live or saved price for ${sym}`);
          quote.spot = savedSpot; quote.spotFrom = `saved build ${chain.quoteAsOf || ""}`.trim();
          quote.row = row || null; quote.rowFrom = row ? "saved chain" : null; quote.asOf = row ? chain.quoteAsOf || null : null;
          if (!row) warnings.push(`NOT_IN_SAVED_CHAIN: the $${args.strike} ${kind} for ${args.expiry} is not in the saved chain.`);
        }
        if (!(yearsLeft(args.expiry, nowMs) > 0)) fail("INVALID_INPUT", "That option has expired");
      } else {
        let live = null;
        if (args.live !== false) {
          try { const fetchQuote = ctx.fetchQuote || (await import("../yahoo.mjs")).fetchQuote; live = await fetchQuote(sym); } catch { live = null; }
        }
        if (live && num(live.spot) > 0) {
          quote.spot = Number(live.spot); quote.spotFrom = `live Yahoo (${live.marketState || "?"})`; quote.asOf = new Date(nowMs).toISOString();
          // Outside the regular session Yahoo's bid is often an old one far
          // from the last trade; selling is then priced at the last price
          // (fixed 2026-12-25; the rule get_live_quotes uses).
          const bid = num(live.bid);
          if (bid > 0 && (yahooBookOff(live) || Math.abs(bid / quote.spot - 1) * 100 > STOCK_QUOTE_BAND_PCT)) warnings.push(`STALE_BOOK: Yahoo's bid ${bid} is out of date against the last price ${quote.spot}; selling is priced at the last price.`);
          else quote.bid = bid;
        }
        else if (savedSpot > 0) { quote.spot = savedSpot; quote.spotFrom = `saved build ${chain.quoteAsOf || ""}`.trim(); if (args.live !== false) warnings.push("LIVE_QUOTE_UNAVAILABLE: using the last build's price."); }
        else fail("DATA_UNAVAILABLE", `No live or saved price for ${sym}`);
      }

      // --- Mingstreet's signals -----------------------------------------------------------------
      const signals = {};
      const g = grades?.grades?.[sym];
      if (g) signals.grade = { side: g.side ?? null, total: g.total ?? null, conviction: g.conviction ?? null, tier: g.recommendation?.label ?? g.recommendation?.tier ?? null };
      const pickRows = Array.isArray(picks?.picks) ? picks.picks : null;
      if (pickRows) {
        signals.topPicksRead = true;
        const p = pickRows.find((x) => x?.symbol === sym);
        if (p) signals.topPick = { side: p.side, group: p.group ?? null, total: p.total ?? null, ai_grade: p.finalGrade?.tier ?? null, contract: p.contract ? { type: p.contract.optionType ?? p.side, strike: p.contract.strike ?? p.contract.longStrike ?? null, expiry: p.contract.expiryLabel ?? null } : null };
        const away = (picks.rosterMeta?.turnedAway || []).filter((x) => (x?.sym || x?.symbol) === sym).map((x) => x.gate).filter(Boolean);
        if (away.length) signals.topPicksGates = [...new Set(away)];
        const reg = picks.rosterMeta?.macroRegime;
        if (reg?.state) signals.market = { state: reg.state, summary: reg.summary ?? null };
      }
      if (engines && Array.isArray(engines.engines)) {
        const views = [];
        for (const e of engines.engines) {
          const name = e.name || e.id;
          for (const t of e.open || []) if (t?.symbol === sym) views.push({ engine: name, kind: "open trade", side: t.side, setup: t.setup ?? null, instrument: t.contract?.structure === "shares" ? "shares" : "option", opened: t.entryDate ? String(t.entryDate).slice(0, 10) : null });
          for (const t of e.candidates || []) if (t?.symbol === sym) views.push({ engine: name, kind: "candidate", side: t.side, setup: t.setup ?? null, score: t.score ?? null });
          for (const t of e.shadow?.open || []) if (t?.symbol === sym) views.push({ engine: name, kind: "shadow (not counted)", side: t.side, setup: t.setup ?? null });
        }
        const checked = (engines.checks?.rows?.[sym] || []).slice(0, 8).map((c) => ({ engine: c.engine, setup: c.setup, side: c.side, score: c.score, taken: c.taken, why: c.why }));
        const counted = views.filter((v) => v.kind !== "shadow (not counted)");
        signals.engines = { bull: counted.filter((v) => v.side === "call" || v.side === "long").length, bear: counted.filter((v) => v.side === "put" || v.side === "short").length, views, last_run_checks: checked };
      }
      const tech = chain?.technicals;
      if (tech) signals.trend = { spot: quote.spot, sma50: num(tech.sma?.sma50), sma200: num(tech.sma?.sma200) };
      if (valuation?.rows?.[sym]) {
        try {
          const lab = valuationLabFactory();
          const stored = valuation.rows[sym];
          const row = stored?.street?.source === "webull-backup" ? { ...stored, street: { mean: null, low: null, high: null, n: null, rating: stored.street.rating ?? null } } : stored;
          const a = lab.analyze(row, lab.defaults(row).inputs);
          const value = num(a?.result?.value);
          if (value > 0) signals.valuation = { value, gapPct: (value / quote.spot - 1) * 100, range: a.range ? { p10: a.range.p10, median: a.range.p50, p90: a.range.p90, chance_above_price_pct: num(a.range.aboveShare) != null ? a.range.aboveShare * 100 : null } : null, as_of: valuation.builtAtIso || null };
        } catch { missing.push("valuation (model error)"); }
      }
      const cr = chain?.credit;
      if (cr && cr.status === "ok") signals.credit = { level: cr.level || "ok", rating: cr.rating || null, spreadBp: cr.spreadBp ?? null, trend: cr.trend || null, why: cr.why || [] };
      // Mingstreet's own forecast: the loop's newest row for this stock, and its report card.
      const check = loopCheckOf(loopView);
      const lr = loopState?.ledger ? loopRowFor(loopState.ledger, sym) : null;
      const forecast = lr ? { move10: lr.move10, pUp10: lr.pUp10, n: lr.n, proven: !!check?.proven, check, from: `self-improving loop, expected 10-session move (${lr.date}${lr.at ? ` ${lr.at} ET` : ""} run, ${lr.n} similar rows)`, implied10: lr.implied10 } : null;
      if (forecast) signals.forecast = forecast;

      // --- macro events before expiry -------------------------------------------------------
      const until = isOpt ? args.expiry : null;
      const events = Array.isArray(calendar?.events) ? calendar.events.filter((e) => e && e.date >= today && (!until || e.date <= until) && e.importance === "high" && e.type !== "earnings" && (!e.symbol || e.symbol === sym))
        .slice(0, 12).map((e) => ({ date: e.date, time: e.time || null, title: e.title, type: e.type })) : [];

      const result = evaluatePosition({
        symbol: sym, kind, strike: num(args.strike), expiry: args.expiry || null, qty: Number(args.quantity), cost: Number(args.cost), opened: args.opened || null, nowMs, rfr,
        quote, chain: chain || {}, signals, forecast,
        view: args.view_price ? { price: args.view_price, date: args.view_date || null } : null,
        rules: { targetPct: args.target_pct, stopPct: kind === "shares" ? undefined : args.stop_pct, sharesStopPct: kind === "shares" ? args.stop_pct : undefined, timeStopDays: args.time_stop_days },
        prices: args.prices, dates: args.dates,
      });
      if (result.error) fail("DATA_UNAVAILABLE", result.error);
      warnings.push(...(result.warnings || []));
      if (missing.length) warnings.push(`PARTIAL_SIGNALS: could not read ${missing.join(", ")}.`);
      if (forecast && !forecast.proven) warnings.push("FORECAST_UNPROVEN: Mingstreet's own forecast has not beaten a coin flip yet; it is shown but the verdict leaves it out.");

      const { warnings: _w, ...body } = result;
      return envelope(ctx, {
        tool: "evaluate_position",
        source: { live: args.live !== false, files: [`${sym}.json`, "grades.json", "picks.json", "engines.json", "picks-loop-state.json", "picks-loop.json", VALUATION_LAB_KEY, "calendar.json"], page: `/?tab=stock&s=${sym}` },
        payload: chain || { builtAtIso: new Date(nowMs).toISOString() },
        owner: true,
        warnings,
        limitations,
        results: {
          ...body,
          signals: {
            grade: signals.grade || null,
            top_picks: signals.topPick || (signals.topPicksRead ? "not on today's list" : null),
            top_picks_gates: signals.topPicksGates || undefined,
            engines: signals.engines || null,
            forecast: forecast ? { stock_move_10_sessions_pct: forecast.move10, chance_higher_in_10_sessions_pct: forecast.pUp10, options_implied_10_session_move_pct: forecast.implied10, from: forecast.from, track_record: check, counted_in_verdict: forecast.proven } : null,
            valuation: signals.valuation ? { modeled_value: signals.valuation.value, vs_price_pct: signals.valuation.gapPct, range: signals.valuation.range, as_of: signals.valuation.as_of } : null,
            credit: signals.credit || null,
            market: signals.market || null,
            macro_events_before_expiry: isOpt ? events : undefined,
          },
          quote_source: isOpt ? liveSrc.describe({ live: args.live !== false, rowFrom: quote.rowFrom }) : undefined,
          cost: { ai_calls: 0, live_yahoo_calls: args.live === false ? 0 : !isOpt || liveSrc.injected ? 1 : liveSrc.yahooCalls, live_tastytrade_reads: liveSrc.tastyReads, live_schwab_reads: liveSrc.schwabReads },
        },
      });
    },
  }];
}
