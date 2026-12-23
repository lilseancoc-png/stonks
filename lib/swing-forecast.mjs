// How much a stock is likely to swing from here, for judging a position
// already held (2026-12-23, build 8 of the research build list).
//
// The position check used to move the stock at the average of its own last 20
// and 60 sessions. Option prices know more: they include the report due next
// week, and they fall back faster after a shock. So the forecast is now, in
// order:
//
//   iv30     the stock's own 30-day at-the-money implied volatility, as
//            quoted, from the last build (chain.ivRank.iv: checked quotes
//            only, no scaling). S&P 500, Sep 2009 to Nov 2026, VIX against
//            the last 20 and 60 sessions: the forecast loss (QLIKE) is 0.38
//            against 0.54 over the next 21 sessions, and lower at 10, 63, 126
//            and 252 sessions too.
//   iv90     the 90-day reading instead, when the window runs past
//            SWING.longSessions and the 90-day sits under the 30-day. After a
//            shock the 30-day is too high for a long hold (same test, days
//            with VIX over VIX3M: 0.44 against 0.49 at 126 sessions, 0.47
//            against 0.53 at 252).
//   report   no fresh option reading, and an earnings report lands inside the
//            window: the last 20 and 60 sessions for the ordinary days, plus
//            the stock's usual report-day move for the report day. 54 stocks,
//            Oct 2018 to fall 2025: loss 0.34 against 0.60 for the plain
//            average when a report is due.
//   recent   otherwise the last 20 and 60 sessions, as before.
//
// One option is not the at-the-money option. A call above the price usually
// trades under the at-the-money IV and a put below it over, because swings
// shrink on the way up and grow on the way down; the simulation moves the
// stock at one steady pace and cannot see that. Moving it at the plain
// forecast would hand every far call a made-up gain and every far put a
// made-up loss, so contractSwing keeps the contract's own distance from the
// at-the-money IV at its expiry and applies only what the forecast says about
// the at-the-money level. A live quote against a reading a few days old
// cancels out the same way.
//
// Read by the position check (lib/position-eval.mjs) and scored in the
// volatility lab (lib/labs/vol.mjs). The engines' entry check, the chance of
// profit and the expected-gain stamps do NOT read this: they keep pathVolOf
// (lib/trade-pop.mjs). Pure: no network, no AI, no clock.

import { pathVolOf, sessionsUntil } from "./trade-pop.mjs";

export const SWING = Object.freeze({
  ivMaxAgeDays: 5,      // calendar days: a Thursday reading still serves the Tuesday after a long weekend
  ivMin: 0.02, ivMax: 5, // the build's own plausible range for an option IV
  longSessions: 42,     // two months: past this the 90-day reading can cap the 30-day
  iv90MinShare: 0.4,    // a 90-day reading under this share of the 30-day is a bad sample
  reportMinPrints: 4,   // past reports needed for a usual report-day move
  reportEvery: 63,      // sessions between reports
  skewRange: Object.freeze([0.5, 2]), // a contract's IV over the at-the-money IV, kept inside this
});

const num = (v) => (v == null || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v)) ? null : Number(v));
const r3 = (x) => Math.round(x * 1000) / 1000;
const YEAR = 252;
const pct1 = (x) => Math.round(x * 1000) / 10;

// The expected square of a report-day move from its average size (a normal
// move's mean square is pi/2 times its mean size squared). Average size, not
// average square, so one freak print does not set the number.
export const reportDayVariance = (avgAbsMove) => (num(avgAbsMove) > 0 ? Number(avgAbsMove) ** 2 * (Math.PI / 2) : null);

// Annual volatility over `sessions` when `reports` of them are report days:
// `sigma` (annual) on the ordinary days, `reportVar` (one day) on the others.
export function blendReportDays(sigma, reportVar, reports, sessions) {
  const k = Math.min(Math.max(0, reports), sessions);
  return Math.sqrt(((sessions - k) * sigma * sigma + k * reportVar * YEAR) / sessions);
}

// The build's checked at-the-money readings, when they are fresh.
function optionRead(chain, today) {
  const iv30 = num(chain?.ivRank?.iv), asOf = String(chain?.ivRank?.asOf || "").slice(0, 10);
  if (!(iv30 > SWING.ivMin && iv30 < SWING.ivMax)) return null;
  const age = (Date.parse(`${today}T12:00:00Z`) - Date.parse(`${asOf}T12:00:00Z`)) / 86400000;
  if (!(age >= 0 && age <= SWING.ivMaxAgeDays)) return null;
  const slope = String(chain?.ivSurface?.asOf || "").slice(0, 10) === asOf ? num(chain.ivSurface.termSlope) : null;   // 90-day less 30-day
  const iv90 = slope != null && iv30 + slope >= iv30 * SWING.iv90MinShare ? iv30 + slope : null;
  return { iv30, iv90, asOf };
}

// The at-the-money IV at `days` to expiry, between the 30- and 90-day readings
// in total variance (the build's own rule), flat outside them.
function atmAt(read, days) {
  if (read.iv90 == null || days <= 30) return read.iv30;
  if (days >= 90) return read.iv90;
  const lo = read.iv30 ** 2 * 30, hi = read.iv90 ** 2 * 90;
  return Math.sqrt((lo + ((days - 30) / 60) * (hi - lo)) / days);
}

// The pace to move the stock at when pricing one contract: `forecast` from
// swingForecast, the contract's own IV and its calendar days to expiry. With no
// option reading behind the forecast it is the forecast itself.
export function contractSwing(forecast, contractIv, days) {
  if (!forecast) return null;
  const iv = num(contractIv);
  if (!forecast.atm || !(iv > 0)) return forecast.sigma;
  const [lo, hi] = SWING.skewRange;
  return r3(forecast.sigma * Math.min(hi, Math.max(lo, iv / atmAt(forecast.atm, Math.max(1, num(days) ?? 30)))));
}

// Reports whose reaction session falls in the next `sessions` sessions.
function reportsAhead(chain, today, sessions) {
  const nx = chain?.earningsHx?.next, lr = chain?.earningsHx?.longRun;
  if (!nx?.date || !(num(lr?.n) >= SWING.reportMinPrints)) return null;
  const v = reportDayVariance(lr.avgAbsMovePct);
  if (!v || nx.date < today) return null;
  // Before the open moves that day; after the close (or no time given) the next.
  const first = sessionsUntil(today, nx.date) + (nx.session === "AM" ? 0 : 1);
  if (!(first >= 1 && first <= sessions)) return null;
  return { date: nx.date, move: Number(lr.avgAbsMovePct), variance: v, count: 1 + Math.floor((sessions - first) / SWING.reportEvery) };
}

// { sigma (annual, a fraction), source, from (words for the page), asOf, atm
// (the option readings, when they are the source) }, or null with nothing to
// read. `bars`: [{ c }] daily closes; `fallbackIv`: the
// held option's own IV, used only with no price history.
export function swingForecast({ chain = null, bars = [], today, sessions = 21, fallbackIv = null } = {}) {
  const n = Math.max(1, Math.round(num(sessions) ?? 21));
  const iv = optionRead(chain, today);
  if (iv) {
    const capped = n > SWING.longSessions && iv.iv90 != null && iv.iv90 < iv.iv30;
    const atm = { iv30: iv.iv30, iv90: iv.iv90 };
    return capped
      ? { sigma: r3(iv.iv90), source: "iv90", from: `what its 90-day at-the-money options priced in on ${iv.asOf}, under the 30-day`, asOf: iv.asOf, atm }
      : { sigma: r3(iv.iv30), source: "iv30", from: `what its 30-day at-the-money options priced in on ${iv.asOf}`, asOf: iv.asOf, atm };
  }
  const own = pathVolOf(bars, null);
  if (!own) {
    const last = pathVolOf([], fallbackIv);
    return last ? { sigma: last.sigma, source: "option-iv", from: last.from, asOf: null } : null;
  }
  const rep = reportsAhead(chain, today, n);
  if (rep) return { sigma: r3(blendReportDays(own.sigma, rep.variance, rep.count, n)), source: "report", from: `${own.from}, plus its usual ${pct1(rep.move)}% move on the report due ${rep.date}`, asOf: null };
  return { sigma: own.sigma, source: "recent", from: own.from, asOf: null };
}
