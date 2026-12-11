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
// Reads the Owner-only tastytrade-metrics.json through the same gated readKey
// as the rest of the MCP. Read-only, no AI call, no live request, no order.
// Live tastytrade option quotes reach the MCP through evaluate_position.
import { TASTY_METRICS_KEY, TASTY_THIN_IV_HISTORY } from "../tastytrade.mjs";

const OWNER = "owner";
const num = (v) => (v == null || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v)) ? null : Number(v));
const rd = (v, d = 1) => { const n = num(v); if (n == null) return null; const f = 10 ** d; return Math.round(n * f) / f; };
const pctOf = (v, d = 1) => (num(v) == null ? null : rd(num(v) * 100, d));
const arr = (v) => (Array.isArray(v) ? v : []);
const timeWord = (s) => (s === "AM" ? "before the open" : s === "PM" ? "after the close" : "time not set");
const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// tastytrade keeps a company's last report date until the next one is set, so
// a date before today (ET) is the last report, not the next (seen live
// 2026-12-11: ZS, CSCO and NVDA). Decisions already drop it (tastyEarningsMap);
// this keeps the tool from showing it as upcoming.
function reportOut(earn, today) {
  if (!earn?.date) return {};
  const at = { date: earn.date, time: timeWord(earn.session) };
  return today && earn.date < today ? { next_report: null, last_report: at } : { next_report: at };
}

// One saved row as the tool shows it (percent units, plain names).
function rowOut(sym, r, today) {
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
    iv_by_expiry: arr(r.term).map((t) => ({ expiry: t.exp, iv_pct: pctOf(t.iv) })),
    beta: num(r.beta), corr_spy_3m: num(r.corrSpy),
    borrow_rate_pct: num(r.borrow), lendability: r.lendability || null,
    liquidity_rating: num(r.liq),
    next_report: null,
    ...reportOut(r.earn, today),
    dividend_yield_pct: pctOf(r.divYield, 2), ex_dividend: r.exDiv || null,
  };
}

export function brokerTools({ fail, envelope, readKey, normSymbol, ToolError }) {
  const ownerOnly = (ctx) => { if (!ctx.principal.owner) fail("FORBIDDEN", "Owner sign-in required"); };
  return [
    {
      name: "get_vol_metrics",
      title: "Options vol metrics (tastytrade)",
      audience: OWNER,
      description: "tastytrade's options metrics for covered stocks and funds, as the last build saved them: IV with its rank and percentile over the past year, the 5-day IV change, IV by expiry, 30 / 60 / 90-day realized vol and how far IV sits over the 30-day, beta, correlation with SPY, borrow rate, liquidity and the next report's date and time of day (a report already past shows as last_report). `symbols` picks names; `sort` ranks them (iv_rank, iv_percentile, iv_over_hv, iv) and `limit` caps the list. `checks` lists where tastytrade filled or disagreed with our own report dates and the names whose own IV history is still short (the engines read tastytrade's percentile for those). Broker data, Owner only. No live call: the evaluate_position tool reads a live tastytrade option quote.",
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
        const today = etDay(typeof ctx.now === "function" ? ctx.now() : Date.now());
        let out = syms.map((s) => rowOut(s, rows[s], today));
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
              },
            } : {}),
          },
        });
      },
    },
  ];
}
