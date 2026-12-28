// Foreign companies' accounts in US dollars (2027-01-05, owner: "Convert to
// dollars").
//
// Yahoo gives a company's revenue, cash flow, cash and debt in the currency it
// reports in (`financialCurrency`), beside a market value and a share price in
// US dollars. The site read both as dollars, so TSMC's NT$4.9 trillion of
// revenue counted as $4.9 trillion: its cash flow yield, debt against market
// value, EV/sales, price/sales and Valuation lab value were all wrong by the
// exchange rate. Four covered stocks report in another currency today (TSM,
// NVO, BABA, ASML); the code works for any.
//
// The build converts once, right after the Yahoo fetch, so every later reader
// (Top Picks, the AI grader's lines, the Fundamentals engine, the Valuation
// lab, the stock page) gets dollars and none needs its own rule.
//   - ONE rate for the whole block: the latest daily close. Every growth rate
//     and margin inside the block therefore stays exactly as reported.
//   - No rate: the money figures are blank, never the foreign number. The rate
//     saved by the last build is used for up to 7 days before that, so one
//     failed call does not empty a company's figures for a day.
//   - The reported figures stay beside them in `reported`, with the currency,
//     the rate and its date. The stores that build up over months in the
//     company's own currency read those (reportedAccounts).
//   - Per-share figures are never converted here. The price, the P/E ratios and
//     the analysts' price targets are already in dollars per US share (one TSM
//     share is five in Taiwan); the EPS estimates are not used as money.
//   - A company that reports in dollars comes back as the same object.
//
// FOREIGN_ACCOUNTS_USD=0 (Owner Settings) puts the reported figures back.
//
// Pure apart from the price fetch the caller passes in. No AI.

export const FOREIGN_ACCOUNTS_VERSION = "2027-01-05-foreign-accounts-usd";
export const FOREIGN_RATE_MAX_DAYS = 7;
// The covered companies this was wrong for. Only for reading what was saved
// before the version's day; the conversion itself goes by the currency.
export const FOREIGN_REPORTERS_BEFORE = Object.freeze(["TSM", "NVO", "BABA", "ASML"]);
export const FOREIGN_RATE_MAX_OFF = 0.1; // off the 20-session median: a bad tick

export const foreignAccountsOn = (env = process.env) => !["0", "off", "false", "no"].includes(String(env.FOREIGN_ACCOUNTS_USD ?? "").trim().toLowerCase());

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const DAY = 86400000;
const CODE = /^[A-Z]{3}$/;
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
const daysApart = (a, b) => (Date.parse(a) - Date.parse(b)) / DAY;

const AMOUNTS = ["revenue", "freeCashFlow", "operatingCashFlow", "totalCash", "totalDebt", "revenueEstimateCurQ", "revenueEstimateCurY"];
const SERIES = ["revenueHistory", "grossProfitHistory", "operatingCostsHistory", "netIncomeHistory", "fcfHistory", "stockPayHistory", "capexHistory", "operatingCashFlowHistory", "revenueForwardEstimates"];
const PARTS = {
  stockPay: ["ttm", "fcfTtm", "fcfAfter"],
  capitalAllocation: ["buybackTtm", "dividendsTtm", "capexTtm", "debtRepayTtm"],
};
const ESTIMATE = ["rev", "revLow", "revHigh", "revYearAgo"];
const MULTIPLES = ["priceToSales", "priceToBook"];
// Every key of the fundamentals block the conversion changes.
export const FOREIGN_MONEY_KEYS = Object.freeze([...AMOUNTS, ...SERIES, ...Object.keys(PARTS), "annualEstimates", ...MULTIPLES]);

const currencyOf = (f) => (typeof f?.financialCurrency === "string" && CODE.test(f.financialCurrency) ? f.financialCurrency : null);

// The currency a block's accounts were reported in: the one kept beside the
// converted figures, else the block's own.
export const reportedCurrency = (f) => (CODE.test(String(f?.reported?.currency || "")) ? f.reported.currency : currencyOf(f));

// The block as the company reported it. The same object when it was never
// converted.
export function reportedAccounts(f) {
  if (!f?.reported) return f;
  const { reported, ...rest } = f;
  return { ...rest, ...(reported.figures || {}), financialCurrency: reported.currency };
}

// Book value from the balance sheet Yahoo gives in one currency: debt over the
// debt-to-equity ratio (a percent). Yahoo's own price/book divides the dollar
// price by a book value per share in the foreign currency for some of these
// companies (ASML read 1,154x), so it is never used for them.
const equityOf = (debt, debtToEquity) => (fin(debt) && debt > 0 && fin(debtToEquity) && debtToEquity > 0 ? debt / (debtToEquity / 100) : null);

// The block with its money in dollars. `rate` is foreign units for one US
// dollar (Yahoo "<CUR>=X"); without one the money is blank.
export function accountsInDollars(f, { rate = null, rateDate = null } = {}) {
  const raw = reportedAccounts(f), currency = currencyOf(raw);
  if (!currency || currency === "USD") return f;
  const ok = fin(rate) && rate > 0;
  const usd = (v) => (ok && fin(v) ? Math.round(v / rate) : null);
  const figures = {}, out = {};
  for (const k of FOREIGN_MONEY_KEYS) if (raw[k] !== undefined) figures[k] = raw[k];
  for (const k of AMOUNTS) if (raw[k] !== undefined) out[k] = usd(raw[k]);
  for (const k of SERIES) if (raw[k] !== undefined) out[k] = ok && Array.isArray(raw[k]) ? raw[k].map((r) => ({ ...r, value: usd(r?.value) })) : [];
  for (const [k, keys] of Object.entries(PARTS)) if (raw[k] !== undefined) {
    out[k] = ok && raw[k] ? { ...raw[k], ...Object.fromEntries(keys.filter((x) => x in raw[k]).map((x) => [x, usd(raw[k][x])])) } : null;
  }
  if (raw.annualEstimates !== undefined) {
    const year = (y) => (y ? { ...y, ...Object.fromEntries(ESTIMATE.filter((x) => x in y).map((x) => [x, usd(y[x])])) } : y);
    out.annualEstimates = ok && raw.annualEstimates ? { ...raw.annualEstimates, y: year(raw.annualEstimates.y), n: year(raw.annualEstimates.n) } : null;
  }
  const cap = fin(raw.marketCap) && raw.marketCap > 0 ? raw.marketCap : null;
  const equity = ok ? equityOf(raw.totalDebt, raw.debtToEquity) : null;
  out.priceToSales = ok && cap && raw.revenue > 0 ? cap / (raw.revenue / rate) : ok && fin(raw.priceToSales) ? raw.priceToSales * rate : null;
  out.priceToBook = cap && equity ? cap / (equity / rate) : null;
  return {
    ...raw, ...out, financialCurrency: "USD",
    reported: { currency, rate: ok ? rate : null, rateDate: ok ? rateDate : null, figures },
  };
}

// The newest usable daily close of a "<CUR>=X" series ({ t, c } rows, oldest
// first) on or before `day`, at most a week older. A close more than 10% off
// the median of the 20 sessions around it is a bad tick and is passed over.
export function rateOn(bars, day) {
  if (!isDay(day)) return null;
  const rows = (Array.isArray(bars) ? bars : []).filter((b) => fin(b?.c) && b.c > 0 && isDay(b.t) && b.t <= day).slice(-20);
  if (!rows.length) return null;
  const sorted = rows.map((b) => b.c).sort((a, b) => a - b), mid = sorted[Math.floor(sorted.length / 2)];
  for (let i = rows.length - 1; i >= 0; i--) {
    if (daysApart(day, rows[i].t) > FOREIGN_RATE_MAX_DAYS) return null;
    if (Math.abs(rows[i].c / mid - 1) <= FOREIGN_RATE_MAX_OFF) return { rate: rows[i].c, date: rows[i].t };
  }
  return null;
}

// Converts every company in `chains` that reports in another currency, in
// place. `barsOf(currency)` fetches the daily rate, once per currency;
// `savedRate(currency)` is what the last build used. Returns counts for the
// build log and the rates for the history store.
export async function convertForeignAccounts(chains, { on = true, today, barsOf = null, savedRate = null } = {}) {
  const out = { on, companies: 0, converted: 0, blank: 0, saved: 0, noCurrency: 0, currencies: [], bars: {} };
  const rates = {};
  for (const data of Object.values(chains || {})) {
    const f = data?.fundamentals;
    if (!f) continue;
    const currency = reportedCurrency(f);
    if (!currency && fin(f.revenue)) out.noCurrency++;
    if (!currency || currency === "USD") continue;
    out.companies++;
    if (!on) { data.fundamentals = reportedAccounts(f); continue; }
    if (!(currency in rates)) {
      out.currencies.push(currency);
      let bars = [];
      try { bars = (await barsOf?.(currency)) || []; } catch { bars = []; }
      let hit = rateOn(bars, today);
      if (!hit) {
        const s = savedRate?.(currency);
        if (fin(s?.rate) && s.rate > 0 && isDay(s.rateDate) && s.rateDate <= today && daysApart(today, s.rateDate) <= FOREIGN_RATE_MAX_DAYS) { hit = { rate: s.rate, date: s.rateDate }; out.saved++; }
      }
      rates[currency] = hit;
      out.bars[currency] = bars;
    }
    const hit = rates[currency];
    data.fundamentals = accountsInDollars(f, { rate: hit?.rate, rateDate: hit?.date });
    if (hit) out.converted++; else out.blank++;
  }
  return out;
}

// ---- the daily fundamentals history (data/fundamentals-history) -------------
// One point a day per stock. A converted point carries the currency, that day's
// rate and the figures as reported (`raw`), so days saved before the switch are
// converted at their own day's rate and all of it can be put back.
const POINT_MONEY = ["rev", "fcf", "debt", "cash"];
const POINT_KEYS = [...POINT_MONEY, "ps", "pb"];
const r2 = (x) => Math.round(x * 100) / 100;

export function reportedPoint(p) {
  if (!p?.raw) return p;
  const { raw, cur, fx, ...rest } = p;
  for (const k of POINT_KEYS) delete rest[k];
  return { ...rest, ...raw };
}

export function pointInDollars(p, { currency, rate = null } = {}) {
  const base = reportedPoint(p), ok = fin(rate) && rate > 0, raw = {}, out = { ...base };
  for (const k of POINT_KEYS) if (base[k] !== undefined) { raw[k] = base[k]; delete out[k]; }
  if (ok) {
    for (const k of POINT_MONEY) if (fin(raw[k])) out[k] = Math.round(raw[k] / rate);
    if (fin(base.mcap) && base.mcap > 0 && raw.rev > 0) out.ps = r2(base.mcap / (raw.rev / rate));
    else if (fin(raw.ps)) out.ps = r2(raw.ps * rate);
    const equity = equityOf(raw.debt, base.de);
    if (fin(base.mcap) && base.mcap > 0 && equity) out.pb = r2(base.mcap / (equity / rate));
  }
  return { ...out, cur: currency, ...(ok ? { fx: rate } : {}), raw };
}

// A stock's saved points, in dollars (`on`) or as reported. A point already
// converted keeps its own rate; one with no rate for its day leaves its money
// out and is tried again by the next build.
export function historyInDollars(entries, { on = true, currency = null, bars = null, today = null, rate = null } = {}) {
  const rows = Array.isArray(entries) ? entries : [];
  if (!on) return rows.some((p) => p?.raw) ? rows.map(reportedPoint) : rows;
  if (!currency || currency === "USD") return rows;
  return rows.map((p) => {
    if (p?.raw && fin(p.fx)) return p;
    return pointInDollars(p, { currency, rate: p?.date === today && fin(rate) ? rate : rateOn(bars, p?.date)?.rate });
  });
}
