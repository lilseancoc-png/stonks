// Stock pay counted as a cost (2026-12-22).
//
// Reported free cash flow adds stock-based pay back, as if paying staff in
// shares cost nothing. It does cost something: the company either buys the
// shares back with cash or the owners are diluted. So these read the figure
// AFTER stock pay:
//   - the Top Picks "Free cash flow" vote and the AI grader's one line,
//   - the Fundamentals engine's free cash flow yield,
//   - the Valuation lab's cash-flow margin.
// Three yes/no checks still read the reported sign: the capital spending
// vote's extra penalty, and the Stock Picks and Sector Rotation gates, which
// also ask for a positive net margin (stock pay is already an expense there).
// Screens that show the reported figure still show it, labeled as reported.
//
// The number comes from the same quarterly cash-flow statement the build
// already reads (Yahoo `stockBasedCompensation`), so there is no new request
// and no AI. Free cash flow and stock pay must cover the same four quarters;
// when they do not (many foreign filers), the reported figure is used and
// the basis says so. A stock with no reported figure stays without one, so
// banks do not gain a vote they never had.
//
// FCF_AFTER_STOCK_PAY=0 (Owner Settings) puts the reported figure back
// everywhere.
//
// Pure. No network, no AI.

export const STOCK_PAY_VERSION = "2026-12-22-fcf-after-stock-pay";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const DAY = 86400000;
const r1 = (x) => Math.round(x * 10) / 10;

export const stockPayEnabled = (env = process.env) => !["0", "off", "false", "no"].includes(String(env.FCF_AFTER_STOCK_PAY ?? "").trim().toLowerCase());

const rowsOf = (xs) => (Array.isArray(xs) ? xs : []).filter((r) => r?.date && fin(r.value));

// The newest four reported quarters of free cash flow with the stock pay of
// the same quarters, or null when any quarter is missing, the four do not
// make up one year, or the newest is over 220 days old.
export function stockPayOf({ fcfHistory, stockPayHistory, revenueHistory } = {}, now = Date.now()) {
  const fcf = rowsOf(fcfHistory).slice().sort((a, b) => a.date.localeCompare(b.date)).slice(-4);
  if (fcf.length < 4) return null;
  const end = Date.parse(fcf[3].date), span = (end - Date.parse(fcf[0].date)) / DAY;
  if (!(span >= 240 && span <= 300) || !((now - end) / DAY <= 220)) return null;
  const payBy = new Map(rowsOf(stockPayHistory).map((r) => [r.date, r.value]));
  if (!fcf.every((q) => payBy.has(q.date))) return null;
  const ttm = fcf.reduce((a, q) => a + payBy.get(q.date), 0);
  // The add-back is positive on the statement; a negative year is a data error.
  if (!(ttm >= 0)) return null;
  const fcfTtm = fcf.reduce((a, q) => a + q.value, 0);
  const revBy = new Map(rowsOf(revenueHistory).map((r) => [r.date, r.value]));
  const revTtm = fcf.every((q) => revBy.has(q.date)) ? fcf.reduce((a, q) => a + revBy.get(q.date), 0) : null;
  return {
    asOf: fcf[3].date,
    ttm, fcfTtm, fcfAfter: fcfTtm - ttm,
    pctRevenue: fin(revTtm) && revTtm > 0 ? r1(ttm / revTtm * 100) : null,
    pctFcf: fcfTtm > 0 ? r1(ttm / fcfTtm * 100) : null,
  };
}

// The free cash flow to score: after stock pay when the switch is on and the
// four quarters line up, else the reported figure. `f` is a stock's
// fundamentals block.
export function fcfForScore(f, on = stockPayEnabled()) {
  const reported = fin(f?.freeCashFlow) ? f.freeCashFlow : null;
  if (reported == null) return { value: null, basis: null };
  const after = f?.stockPay?.fcfAfter;
  return on && fin(after) ? { value: after, basis: "after-stock-pay" } : { value: reported, basis: "reported" };
}
