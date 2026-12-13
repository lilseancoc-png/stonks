// lib/mcp/broker-tools.mjs — broker market data on the Mingstreet MCP
// (2026-12-10, owner: "lets start integrating all our new API into our site
// features and data").
//
//   get_vol_metrics  (Owner)  tastytrade's market metrics as the last build
//                              saved them (lib/tastytrade.mjs): IV with its
//                              rank and percentile over the past year, IV by
//                              expiry, realized vol and the gap, beta, borrow,
//                              liquidity, the next report's date and time of
//                              day, plus the checks against our own IV history
//                              and earnings dates.
//
//   get_schwab_market (Owner) Schwab market data as the last build saved it
//                              (lib/schwab.mjs, 2026-12-13): real-time
//                              quotes for the covered names, the biggest
//                              gainers and losers of the S&P 500, Nasdaq and
//                              Dow, today's market hours and whether the
//                              Owner's 7-day Schwab sign-in is still good.
//
// Reads the Owner-only tastytrade-metrics.json through the same gated readKey
// as the rest of the MCP. Read-only, no AI call, no live request, no order.
// Live tastytrade option quotes reach the MCP through evaluate_position.
import { TASTY_METRICS_KEY, TASTY_THIN_IV_HISTORY, TASTY_IV_MISMATCH_RATIO, TASTY_IV_MISMATCH_MIN_PTS } from "../tastytrade.mjs";
import { SCHWAB_FILE_KEY, SCHWAB_MOVER_INDEXES, canonicalSymbol } from "../schwab.mjs";

const OWNER = "owner";
const num = (v) => (v == null || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v)) ? null : Number(v));
const rd = (v, d = 1) => { const n = num(v); if (n == null) return null; const f = 10 ** d; return Math.round(n * f) / f; };
const pctOf = (v, d = 1) => (num(v) == null ? null : rd(num(v) * 100, d));
const arr = (v) => (Array.isArray(v) ? v : []);
const timeWord = (s) => (s === "AM" ? "before the open" : s === "PM" ? "after the close" : "time not set");
const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// One saved row as the tool shows it (percent units, plain names).
// tastytrade keeps a company's last report date until the next one is set
// (2026-12-11: NVDA showed 2026-11-17 a month after it reported), so a date
// before today is `last_report`, never `next_report`.
function rowOut(sym, r, todayEt) {
  const report = r.earn?.date ? { date: r.earn.date, time: timeWord(r.earn.session) } : null;
  const past = report && todayEt && report.date < todayEt;
  return {
    symbol: sym,
    stale: r.stale === true,
    as_of: r.asOf || null,
    iv_pct: pctOf(r.iv),
    iv_rank: rd(r.ivr),
    iv_percentile: rd(r.ivp),
    iv_5d_change_pts: pctOf(r.iv5dChg),
    hv30_pct: pctOf(r.hv30), hv60_pct: pctOf(r.hv60), hv90_pct: pctOf(r.hv90),
    iv_over_hv30_pts: pctOf(r.ivHv),
    // Only expiries after today: a row saved before the same-day filter, or
    // carried from an earlier build, may still hold one that has passed.
    iv_by_expiry: arr(r.term).filter((t) => t?.exp && (!todayEt || t.exp > todayEt)).map((t) => ({ expiry: t.exp, iv_pct: pctOf(t.iv) })),
    beta: num(r.beta), corr_spy_3m: num(r.corrSpy),
    borrow_rate_pct: num(r.borrow), lendability: r.lendability || null,
    liquidity_rating: num(r.liq),
    next_report: past ? null : report,
    ...(past ? { last_report: report } : {}),
    // tastytrade's 1970-01-01 means no date (rows saved before the fix).
    dividend_yield_pct: pctOf(r.divYield, 2), ex_dividend: r.exDiv && r.exDiv >= "1990" ? r.exDiv : null,
  };
}

// The rolling side-by-side log in the file (lib/tastytrade.mjs
// tastyShadowLog): its summary always, and the daily rows for the names asked
// for (only when the caller named symbols, to keep the answer short).
function sideBySide(file, syms, perName) {
  const sh = file?.shadow;
  const fields = Array.isArray(sh?.fields) ? sh.fields : null;
  const days = Array.isArray(sh?.days) ? sh.days : [];
  const s = file?.shadowSummary || null;
  const out = {
    what: "Our own 30-day IV and IV percentile next to tastytrade's, one row per ET day; engines_read says whose percentile the engines used.",
    summary: s ? { days: s.days, from: s.from, to: s.to, name_days: s.nameDays, median_iv_gap_pts: s.medianIvGapPts, percentile_pairs: s.pctilePairs, percentiles_over_30_apart: s.pctileFarApart, name_days_engines_read_tastytrade: s.engineReadTasty } : null,
  };
  if (perName && fields && days.length) {
    const at = (name) => fields.indexOf(name);
    out.names = {};
    for (const sym of syms) {
      const series = days.filter((d) => Array.isArray(d?.names?.[sym])).map((d) => {
        const v = d.names[sym];
        return { date: d.date, own_iv_pct: pctOf(v[at("own")]), own_percentile: v[at("ownP")] ?? null, tastytrade_iv_pct: pctOf(v[at("tasty")]), tastytrade_percentile: v[at("tastyP")] ?? null, own_sessions: v[at("ownN")] ?? null, engines_read: v[at("used")] === 1 ? "tastytrade" : "own" };
      });
      if (series.length) out.names[sym] = series;
    }
  }
  return out;
}

export function brokerTools({ fail, envelope, readKey, normSymbol, ToolError }) {
  const ownerOnly = (ctx) => { if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required"); };
  return [
    {
      name: "get_vol_metrics",
      title: "Options vol metrics (tastytrade)",
      audience: OWNER,
      description: "tastytrade's options metrics for covered stocks and funds, as the last build saved them: IV with its rank and percentile over the past year, 5-day IV change, IV by expiry, 30/60/90-day realized vol and IV over the 30-day, beta, correlation with SPY, borrow, liquidity, and the next report's date and time (a past one shows as `last_report`). `symbols` picks names; `sort` ranks them (iv_rank, iv_percentile, iv_over_hv, iv); `limit` caps the list. `checks` lists report dates tastytrade filled or disagreed with, names whose own IV history is short (the engines read tastytrade's percentile for those), names where our 30-day IV and tastytrade's are far apart (one side is likely a bad read), and `side_by_side`: a summary of the daily log of our IV next to tastytrade's, with each named symbol's rows. Owner only. No live call: the evaluate_position tool reads a live Schwab or tastytrade option quote.",
      inputSchema: {
        type: "object",
        properties: {
          symbols: { type: "array", items: { type: "string", maxLength: 12 }, maxItems: 30, description: "Tickers; omit for every covered name." },
          sort: { type: "string", enum: ["iv_rank", "iv_percentile", "iv_over_hv", "iv"], description: "Highest first. Default: symbol order." },
          limit: { type: "integer", minimum: 1, maximum: 100 },
          checks: { type: "boolean", description: "Include the earnings and IV history checks (default true)." },
        },
        additionalProperties: false,
      },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        let file = null;
        try { file = (await readKey(ctx, TASTY_METRICS_KEY)).payload; }
        catch (err) { if (err instanceof ToolError && err.code === "DATA_UNAVAILABLE") fail("DATA_UNAVAILABLE", "No tastytrade metrics have been saved yet (the next build writes them)"); throw err; }
        const warnings = [];
        if (file?.off) warnings.push("TASTYTRADE_OFF: the tastytrade read is switched off in Owner Settings (Data & desks); nothing was saved.");
        if (file?.error) warnings.push("TASTYTRADE_READ_FAILED: the last build's tastytrade login or read failed; rows shown are carried from earlier builds (stale).");
        const rows = file?.rows && typeof file.rows === "object" ? file.rows : {};
        let syms = Object.keys(rows).sort();
        if (Array.isArray(args.symbols) && args.symbols.length) {
          const want = args.symbols.map((s) => normSymbol(s)).filter(Boolean);
          const missing = want.filter((s) => !rows[s]);
          if (missing.length) warnings.push(`NOT_IN_FILE: no tastytrade row for ${missing.join(", ")}.`);
          syms = want.filter((s) => rows[s]);
        }
        const todayEt = etDay(typeof ctx.now === "function" ? ctx.now() : Date.now());
        let out = syms.map((s) => rowOut(s, rows[s], todayEt));
        const key = { iv_rank: "iv_rank", iv_percentile: "iv_percentile", iv_over_hv: "iv_over_hv30_pts", iv: "iv_pct" }[args.sort];
        if (key) out = out.filter((r) => r[key] != null).sort((a, b) => b[key] - a[key]);
        if (args.limit) out = out.slice(0, args.limit);
        const stale = out.filter((r) => r.stale).length;
        if (stale) warnings.push(`STALE_ROWS: ${stale} row(s) are carried from an earlier build.`);
        const ck = file?.checks || null;
        const showChecks = args.checks !== false && ck;
        return envelope(ctx, {
          tool: "get_vol_metrics",
          source: { files: [TASTY_METRICS_KEY], page: "/?tab=quant-labs" },
          payload: file, owner: true, warnings,
          results: {
            provider: "tastytrade",
            as_of: file?.asOfIso || null,
            coverage: file?.coverage || null,
            rows: out,
            ...(showChecks ? {
              checks: {
                thin_own_iv_history: { under_sessions: TASTY_THIN_IV_HISTORY, names: arr(ck.thinIv).map((t) => ({ symbol: t.symbol, own_sessions: t.ownN, own_percentile: t.ownPctile ?? null, tastytrade_percentile: t.ivp, tastytrade_rank: t.ivr ?? null })) },
                earnings_dates_filled: arr(ck.earningsFilled).map((e) => ({ symbol: e.symbol, date: e.date, time: timeWord(e.session) })),
                earnings_times_filled: arr(ck.earningsSessions).map((e) => ({ symbol: e.symbol, date: e.date, time: timeWord(e.session) })),
                earnings_dates_disagree: arr(ck.earningsDisagree).map((e) => ({ symbol: e.symbol, ours: e.main, tastytrade: e.tasty, days_apart: e.days })),
                own_iv_vs_tastytrade: { flag_when: `one is ${TASTY_IV_MISMATCH_RATIO}x the other and ${rd(TASTY_IV_MISMATCH_MIN_PTS * 100, 0)}+ points apart`, names: arr(ck.ivMismatch).map((m) => ({ symbol: m.symbol, own_iv_pct: pctOf(m.own), tastytrade_iv_pct: pctOf(m.tasty), times_apart: m.ratio, higher: m.high })) },
              },
            } : {}),
            ...(showChecks ? { side_by_side: sideBySide(file, syms, Array.isArray(args.symbols) && args.symbols.length > 0) } : {}),
          },
        });
      },
    },
    {
      name: "get_schwab_market",
      title: "Schwab quotes, movers and market hours",
      audience: OWNER,
      description: "Schwab market data as the last build saved it: real-time quotes for covered stocks and funds (bid, ask, last, change in dollars, change_pct in percent, volume, 52-week range, quote time; `crossed` flags a bid above the ask), the 10 biggest gainers and losers of the S&P 500 ($SPX), Nasdaq ($COMPX) and Dow ($DJI), today's equity and option market hours, and whether the Owner's Schwab sign-in (good for 7 days) is still good. `symbols` picks names; `movers` false leaves the movers out. Broker data, Owner only. Market data only: no account and no order. No live call: evaluate_position reads a live Schwab option quote.",
      inputSchema: {
        type: "object",
        properties: {
          symbols: { type: "array", items: { type: "string", maxLength: 12 }, maxItems: 30, description: "Tickers; omit for every covered name." },
          movers: { type: "boolean", description: "Include the index movers (default true)." },
        },
        additionalProperties: false,
      },
      async run(ctx, args = {}) {
        ownerOnly(ctx);
        let file = null;
        try { file = (await readKey(ctx, SCHWAB_FILE_KEY)).payload; }
        catch (err) { if (err instanceof ToolError && err.code === "DATA_UNAVAILABLE") fail("DATA_UNAVAILABLE", "No Schwab data has been saved yet (the next build writes it once the Owner has signed in to Schwab)"); throw err; }
        const warnings = [];
        if (file?.off) warnings.push(`SCHWAB_OFF: nothing was read (${file.reason || "off"}).`);
        const sign = file?.signIn || null;
        if (sign && !["connected", "expiring"].includes(sign.state)) warnings.push("SCHWAB_NOT_SIGNED_IN: the Owner's Schwab sign-in is missing or ran out; open /api/auth/schwab-login on mingstreet.app to sign in again (good for 7 days).");
        else if (sign?.state === "expiring") warnings.push(`SCHWAB_SIGN_IN_EXPIRING: the Schwab sign-in runs out at ${sign.expiresAt}; sign in again at /api/auth/schwab-login.`);
        if (file?.stale || file?.carriedForward) warnings.push("STALE_FILE: the last build did not read Schwab; this is an earlier read.");
        if (file?.error || (Array.isArray(file?.errors) && file.errors.length)) warnings.push(`READ_ERRORS: the last read reported ${Array.isArray(file?.errors) ? file.errors.length : 1} problem(s)${file?.error ? ` (${String(file.error).slice(0, 40)})` : ""}; some rows may be missing.`);
        const quotes = file?.quotes && typeof file.quotes === "object" ? file.quotes : {};
        let syms = Object.keys(quotes).sort();
        if (Array.isArray(args.symbols) && args.symbols.length) {
          // The file's spelling (BRK.B and BRK/B are BRK-B), as schwab_quotes.
          const want = args.symbols.map((s) => canonicalSymbol(s)).filter(Boolean);
          const missing = want.filter((s) => !quotes[s]);
          if (missing.length) warnings.push(`NOT_IN_FILE: no Schwab quote for ${missing.join(", ")}.`);
          syms = want.filter((s) => quotes[s]);
        }
        const rows = syms.map((s) => {
          const q = quotes[s];
          return { symbol: s, stale: q.stale === true, carried: q.carried === true, crossed: q.crossed === true, as_of: q.asOf || null, realtime: q.realtime === true, bid: num(q.bid), ask: num(q.ask), last: num(q.last), mark: num(q.mark), prev_close: num(q.close), change: num(q.change), change_pct: rd(q.changePct, 2), volume: num(q.volume), high_52w: num(q.high52), low_52w: num(q.low52), status: q.status || null };
        });
        const carriedRows = rows.filter((r) => r.carried).length;
        const oldRows = rows.filter((r) => r.stale && !r.carried).length;
        if (carriedRows) warnings.push(`STALE_ROWS: ${carriedRows} quote(s) are carried from an earlier build.`);
        if (oldRows) warnings.push(`OLD_QUOTES: Schwab returned ${oldRows} quote(s) with no time or older than 4 days; they are marked stale.`);
        const movers = args.movers === false ? undefined : {
          as_of: file?.movers?.asOf || null, stale: file?.movers?.stale === true,
          ...Object.fromEntries(SCHWAB_MOVER_INDEXES.map((ix) => [ix, { gainers: arr(file?.movers?.[ix]?.up), losers: arr(file?.movers?.[ix]?.down) }])),
        };
        const failedLists = SCHWAB_MOVER_INDEXES.flatMap((ix) => (Array.isArray(file?.movers?.[ix]?.failed) ? file.movers[ix].failed.map((k) => `${ix} ${k === "up" ? "gainers" : "losers"}`) : []));
        if (failedLists.length) warnings.push(`MOVERS_FAILED: Schwab did not answer for ${failedLists.join(", ")}; an empty list there is unknown, not "no movers".`);
        if (movers?.stale) warnings.push(`STALE_MOVERS: the movers are from an earlier read (${movers.as_of || "date unknown"}).`);
        return envelope(ctx, {
          tool: "get_schwab_market",
          source: { files: [SCHWAB_FILE_KEY] },
          payload: file, owner: true, warnings,
          results: {
            provider: "schwab",
            as_of: file?.asOf || null,
            quotes_as_of: file?.quotesAsOf || null,
            sign_in: sign,
            coverage: file?.coverage || null,
            quotes: rows,
            ...(movers ? { movers } : {}),
            market_hours: file?.hours || {},
          },
        });
      },
    },
  ];
}
