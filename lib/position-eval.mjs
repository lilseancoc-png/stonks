// Evaluate a held position (2026-12-02, owner request: "I have GOOGL $325
// calls 1/15/2027, 2 contracts I paid $4.58 each. Is it worth holding?").
//
// One call returns everything a hold / trim / exit decision needs, for a long
// call, a long put or long shares:
//
//   position      what is held, the cost basis, the mark (mid) and what
//                 selling now would bring (the bid), P/L both ways
//   greeks        delta, gamma, theta a day, vega, per contract and for the
//                 whole position in dollars
//   odds          breakeven at expiry on your cost and for a fresh buyer, the
//                 move each needs, chance of finishing in the money and past
//                 each breakeven (Black-Scholes N(d2) at the option's IV), an
//                 approximate chance of touching your breakeven first, and the
//                 options' one-sigma range to expiry
//   scenarios     the position's value and P/L on a grid of stock prices x
//                 dates (IV held flat)
//   exit_plan     a profit target, a stop and a time stop (rules of thumb the
//                 caller can change), each turned into the stock price that
//                 reaches it today and on the time-stop date
//   expected      the expected result of holding with that plan and of holding
//                 to expiry, against selling now at the bid, under (a) no edge
//                 (the stock swings as much as its own 30-day options price
//                 in, else its recent swings: lib/swing-forecast.mjs; IV
//                 drifts to its own mean: lib/trade-pop.mjs expectedGain), (b)
//                 Mingstreet's own forecast (the self-improving loop's
//                 expected 10-session move) with that forecast's track record,
//                 (c) the caller's own target price, when given
//   alternatives  sell, trim, roll out, roll to the money, roll up, turn into
//                 a vertical, sell a nearer call or put against it (options);
//                 covered call, protective put, collar (shares); each with its
//                 cash in or out and the new breakeven / risk
//   verdict       hold / trim / exit from fixed, listed points (reasons for
//                 and against), never a model call
//
// Pure: no network, no AI, no clock (now is passed in). The MCP tool
// (lib/mcp/position-tools.mjs) gathers the quote and the site's signals and
// passes them here.

import { greeks, bsPrice, ncdf, expiryCloseEpochSec } from "./greeks.mjs";
import { modelChance, expectedGain, heldToExpiryChance, pathVolOf, ivShiftOf, sessionsUntil } from "./trade-pop.mjs";
import { swingForecast, contractSwing } from "./swing-forecast.mjs";
import { IV_RICHNESS } from "./iv-richness.mjs";
import { sessionForDate } from "./us-equity-calendar.mjs";

// 2 (2026-12-23): the stock's path moves at the swing forecast (option prices
// first). `ivForecast: false` (Owner Settings MCP_POSITION_IV_FORECAST off)
// gives version 1 back: the last 20 and 60 sessions.
export const POSITION_EVAL_VERSION = 2;
const versionOf = (input) => (input.ivForecast === false ? 1 : POSITION_EVAL_VERSION);
// Default exit rules (the caller can change each). Not fitted: a long option
// held for a swing gives back half its premium before it is cut, takes a
// +50% gain, and is reviewed three weeks before expiry, when time decay
// speeds up.
export const POSITION_RULES = Object.freeze({ targetPct: 50, stopPct: -50, timeStopDays: 21, sharesStopPct: -8, minEdgePct: 5 });
const YEAR_SEC = 365.25 * 86400;
const DAY_MS = 86400000;

const num = (v) => (v == null || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v)) ? null : Number(v));
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r0 = (x) => (fin(x) ? Math.round(x) : null);
const pct = (x) => (fin(x) ? r1(x * 100) : null);
const usd = (x) => (fin(x) ? Math.round(x) : null);
const money = (x) => (fin(x) ? `$${Math.abs(x) >= 1000 ? Math.round(x).toLocaleString("en-US") : x.toFixed(2)}` : "n/a");
const signed = (x, d = 1) => (fin(x) ? `${x >= 0 ? "+" : ""}${x.toFixed(d)}` : "n/a");

// --- dates ---------------------------------------------------------------------------------
export const expSecOf = (day) => Date.parse(String(day).slice(0, 10) + "T00:00:00Z") / 1000;
export const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const dayOfSec = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY_MS);
// The last trading day on or before `day`: NYSE closures from
// lib/us-equity-calendar.mjs, weekends only for a year it does not list.
export function weekdayOnOrBefore(day) {
  let d = day;
  for (let i = 0; i < 10; i++) {
    const s = sessionForDate(d);
    const w = new Date(Date.parse(d + "T12:00:00Z")).getUTCDay();
    if (s ? s.open : w !== 0 && w !== 6) return d;
    d = addDays(d, -1);
  }
  return d;
}
// Years from `ms` to 16:00 ET on the expiry date. 0 once expired.
export function yearsLeft(expiryDay, ms) {
  const close = expiryCloseEpochSec(expSecOf(expiryDay));
  return fin(close) ? Math.max(0, (close - ms / 1000) / YEAR_SEC) : 0;
}
// 16:00 ET on `day` in epoch ms (for valuing on a scenario date).
const closeMsOf = (day) => expiryCloseEpochSec(expSecOf(day)) * 1000;

// --- option math ---------------------------------------------------------------------------
export function optValue(type, S, K, T, iv, r) {
  const intrinsic = type === "put" ? Math.max(0, K - S) : Math.max(0, S - K);
  if (!(T > 1 / (365 * 24))) return intrinsic;
  const v = bsPrice(type, S, K, T, iv, r);
  return fin(v) ? Math.max(v, intrinsic * Math.exp(-r * T) * 0.999) : intrinsic;
}
// IV from a price by bisection (null when the price is below intrinsic or
// above what any volatility gives).
export function impliedVol(type, price, S, K, T, r) {
  if (!(price > 0 && S > 0 && K > 0 && T > 0)) return null;
  let lo = 0.01, hi = 4;
  const f = (s) => bsPrice(type, S, K, T, s, r) - price;
  if (f(lo) > 0 || f(hi) < 0) return null;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (f(m) > 0) hi = m; else lo = m; }
  return (lo + hi) / 2;
}
// The stock price at which the option is worth `target` (option value rises
// with the stock for a call and falls for a put).
export function spotForValue(type, K, T, iv, r, target) {
  if (!(target > 0 && K > 0)) return null;
  let lo = K * 0.05, hi = K * 6;
  const f = (S) => optValue(type, S, K, T, iv, r) - target;
  const up = type !== "put";
  const fLo = f(lo), fHi = f(hi);
  if (up ? fLo > 0 || fHi < 0 : fLo < 0 || fHi > 0) return null;
  for (let i = 0; i < 70; i++) {
    const m = (lo + hi) / 2, v = f(m);
    if (up ? v > 0 : v < 0) hi = m; else lo = m;
  }
  return (lo + hi) / 2;
}

// The mark of a quoted row { b, a, l, iv }: mid when the book is two-sided,
// else last, else null.
export function markOf(row) {
  const b = num(row?.b), a = num(row?.a), l = num(row?.l);
  if (b != null && a != null && a > 0 && b >= 0 && a >= b) return { mid: (a + b) / 2, bid: b, ask: a, from: b > 0 ? "mid" : "mid (no bid)" };
  if (l != null && l > 0) return { mid: l, bid: b != null && b > 0 ? b : null, ask: a != null && a > 0 ? a : null, from: "last trade (no two-sided quote)" };
  return null;
}

// --- signals -> points ---------------------------------------------------------------------
// Each signal is { key, label, points, text } with points in the position's
// favor (+) or against it (-). `dir` is +1 for a bullish position (long call,
// long shares) and -1 for a bearish one (long put).
const sideDir = (side) => (side === "call" || side === "long" || side === "bull" ? 1 : side === "put" || side === "short" || side === "bear" ? -1 : 0);

export function signalPoints(dir, s = {}) {
  const out = [];
  const add = (key, label, points, text) => out.push({ key, label, points, text });
  const way = dir > 0 ? "up" : "down";
  // Grade (4-pillar total; call/put at +/-4, strong at 7).
  const g = s.grade;
  if (g) {
    const gd = sideDir(g.side), conv = num(g.conviction) ?? Math.abs(num(g.total) ?? 0);
    if (gd && conv >= 4) add("grade", "Mingstreet grade", gd * dir * (conv >= 7 ? 2 : 1), `Grade ${signed(num(g.total))} (${g.tier || g.side}): ${gd === dir ? "agrees with" : "against"} your position.`);
    else add("grade", "Mingstreet grade", 0, `Grade ${signed(num(g.total))}: no trade either way (the bar is 4).`);
  }
  // Top Picks.
  const tp = s.topPick;
  if (tp) {
    const td = sideDir(tp.side);
    add("top_picks", "Top Picks", tp.group === "actionable" ? td * dir : 0, `On Top Picks as a ${tp.side} (${tp.group || "listed"}${tp.ai_grade ? `, AI grade ${tp.ai_grade}` : ""})${tp.group === "actionable" ? "" : "; not actionable, so not counted"}.`);
  } else if (s.topPicksRead) add("top_picks", "Top Picks", 0, "Not on today's Top Picks.");
  // Engines: open trades and today's candidates.
  const e = s.engines;
  if (e && (e.bull || e.bear)) {
    const net = (e.bull || 0) - (e.bear || 0);
    add("engines", "Strategy engines", Math.sign(net) * dir, `${e.bull || 0} engine view${e.bull === 1 ? "" : "s"} bullish, ${e.bear || 0} bearish (open trades and today's candidates).`);
  } else if (e) add("engines", "Strategy engines", 0, "No engine holds or wants this stock today.");
  // Trend against the 50- and 200-day averages.
  const t = s.trend;
  if (t && fin(t.spot) && fin(t.sma50) && fin(t.sma200)) {
    const above = t.spot > t.sma50 && t.spot > t.sma200, below = t.spot < t.sma50 && t.spot < t.sma200;
    const tdir = above ? 1 : below ? -1 : 0;
    add("trend", "Price trend", tdir * dir, `Price ${money(t.spot)} is ${above ? "above" : below ? "below" : "between"} its 50-day (${money(t.sma50)}) and 200-day (${money(t.sma200)}) averages${tdir ? `: the trend points ${tdir > 0 ? "up" : "down"}` : ": mixed trend"}.`);
  }
  // Valuation gap (the Valuation lab's modeled value at default inputs).
  const v = s.valuation;
  if (v && fin(v.gapPct)) {
    const vd = v.gapPct >= 15 ? 1 : v.gapPct <= -15 ? -1 : 0;
    add("valuation", "Valuation lab", vd * dir, `Modeled value ${money(v.value)} is ${signed(v.gapPct)}% vs the price${vd ? (vd > 0 ? " (looks cheap)" : " (looks rich)") : " (within 15%, no lean)"}. A multi-year read; weak over weeks.`);
  }
  // Market tape.
  const m = s.market;
  if (m && m.state) {
    const md = /severe|risk-off/.test(m.state) ? -1 : /risk-on/.test(m.state) ? 1 : 0;
    add("market", "Market tape", md * dir, `Market reads ${m.state}${md ? `: ${md > 0 ? "a tailwind" : "a headwind"} for a bet on the stock going ${way}` : ""}.`);
  }
  // Company credit.
  const c = s.credit;
  if (c && c.level) {
    const bad = c.level !== "ok";
    add("credit", "Company credit", bad ? -1 * dir : 0, bad ? `Credit flag: ${c.level}${c.why?.length ? ` (${c.why.slice(0, 2).join("; ")})` : ""}.` : `Credit fine (${c.rating || "unrated"}, spread ${c.spreadBp ?? "n/a"} bp).`);
  }
  // Mingstreet's own direction forecast, counted only once it has shown skill.
  const f = s.forecast;
  if (f && fin(f.pUp10)) {
    const fd = f.pUp10 >= 55 ? 1 : f.pUp10 <= 45 ? -1 : 0;
    add("forecast", "Mingstreet forecast", f.proven ? fd * dir : 0, `Loop gives ${r1(f.pUp10)}% odds the stock is higher in 10 sessions (expected ${signed(f.move10)}%)${f.proven ? "" : "; not counted: it has not beaten a coin flip yet"}.`);
  }
  return out;
}

// --- the verdict ---------------------------------------------------------------------------
export function verdictOf({ points, qty, kind, stopHit = false, timeStopHit = false, expiringSoon = false, targetHit = false }) {
  const all = [...points];
  if (stopHit) all.push({ key: "stop", label: "Stop", points: -2, text: "The position is at or below its stop." });
  if (timeStopHit) all.push({ key: "time", label: "Time stop", points: -1, text: "Inside the time-stop window: time decay is fastest now." });
  if (targetHit) all.push({ key: "target", label: "Target", points: 0, text: "At or past the profit target: take some, or trail the rest." });
  const score = all.reduce((a, p) => a + (p.points || 0), 0);
  let verdict = score >= 2 ? "hold" : score <= -2 ? "exit" : "trim";
  if (expiringSoon && kind !== "shares") verdict = "exit";
  if (targetHit && verdict === "hold") verdict = "trim";
  const notes = [];
  if (verdict === "trim" && kind !== "shares" && qty < 2) notes.push("With one contract, trimming means selling it or holding it with a tight stop.");
  if (expiringSoon && kind !== "shares") notes.push("Expires within a week: an option this close to expiry is mostly a bet on the next few days.");
  return {
    verdict, score,
    rule: "Sum of the points below: +2 or more hold, -2 or less exit, in between trim. The stop adds -2, the time-stop window -1. Fixed rules, not advice.",
    reasons_for: all.filter((p) => p.points > 0).map((p) => `${p.label} (+${p.points}): ${p.text}`),
    reasons_against: all.filter((p) => p.points < 0).map((p) => `${p.label} (${p.points}): ${p.text}`),
    neutral: all.filter((p) => !p.points).map((p) => `${p.label}: ${p.text}`),
    notes,
  };
}

// --- the evaluation ------------------------------------------------------------------------
// input:
//   symbol, kind "call" | "put" | "shares", strike, expiry (YYYY-MM-DD), qty,
//   cost (per share or per option share), nowMs, rfr,
//   quote { spot, spotFrom, row { b, a, l, iv, oi, v }, rowFrom, asOf },
//   chain (the saved per-ticker file: chains, ivRank, ivSurface, technicals,
//          priceSeries, earningsHx), signals (signalPoints input),
//   forecast { move10 (stock %), pUp10, n, proven, check } | null,
//   view { price, date } | null, rules (overrides), prices [], dates []
export function evaluatePosition(input) {
  const kind = input.kind;
  return kind === "shares" ? evaluateShares(input) : evaluateOption(input);
}

function rulesOf(input) {
  const r = { ...POSITION_RULES };
  for (const k of Object.keys(r)) if (num(input.rules?.[k]) != null) r[k] = Number(input.rules[k]);
  return r;
}

function bars(chain) {
  const ps = chain?.priceSeries;
  if (ps && Array.isArray(ps.c)) return ps.c.map((c) => ({ c }));
  if (Array.isArray(ps)) return ps.map((b) => ({ c: num(b?.c ?? b) }));
  return [];
}

function ivRead(chain, earningsDays) {
  const ivr = chain?.ivRank || null;
  const rv30 = num(chain?.technicals?.volRegime?.rv30);
  const band = ivr ? IV_RICHNESS.classify({ pctile: ivr.pctile, iv: ivr.iv, rv30, earningsDays }) : null;
  return band ? {
    band: band.band, label: band.label, note: band.note, atm_iv_pct: pct(num(ivr.iv)), iv_percentile: num(ivr.pctile), iv_mean_pct: pct(num(ivr.mean)),
    realized_30d_pct: pct(rv30), term_slope: num(chain?.ivSurface?.termSlope), skew_25d: num(chain?.ivSurface?.skew25), as_of: ivr.asOf || null,
  } : null;
}

function earningsRead(chain, today, until) {
  const nx = chain?.earningsHx?.next;
  if (!nx?.date) return null;
  const lr = chain?.earningsHx?.longRun || {};
  const inside = nx.date >= today && (!until || nx.date <= until);
  return {
    date: nx.date, session: nx.session || null, days_away: daysBetween(today, nx.date), before_expiry: until ? inside : null,
    usual_move_pct: pct(num(lr.avgAbsMovePct)), biggest_move_pct: pct(num(lr.maxAbsMovePct)), prints_counted: lr.n ?? null,
    note: until ? (inside ? "Earnings land before expiry: expect a gap either way and an IV drop the next morning." : "Earnings are after expiry: no print inside this trade.") : null,
  };
}

function techLevels(chain) {
  const t = chain?.technicals;
  if (!t) return null;
  return { rsi: num(t.rsi), sma20: num(t.sma?.sma20), sma50: num(t.sma?.sma50), sma200: num(t.sma?.sma200), support_20d: num(t.sr?.s20), resistance_20d: num(t.sr?.r20), resistance_50d: num(t.sr?.r50), support_50d: num(t.sr?.s50), as_of_close: num(t.asOfClose) };
}

// A sim run (lib/trade-pop.mjs modelChance) of the held option from now.
function simRun(base, move, sessions, paths = 2000) {
  const res = modelChance({ ...base, move, moveSessions: sessions, crn: true }, { paths });
  return res ? { avg: res.avgX ?? res.avg, p: res.p, tp: res.tp, stop: res.stop, end: res.end, down: res.down } : null;
}

function evaluateOption(input) {
  const rules = rulesOf(input);
  const type = input.kind === "put" ? "put" : "call";
  const dir = type === "put" ? -1 : 1;
  const K = Number(input.strike), qty = Number(input.qty), cost = Number(input.cost), r = num(input.rfr) ?? 0.045;
  const now = input.nowMs, today = etDay(now), expiry = input.expiry;
  const S = Number(input.quote.spot);
  const T = yearsLeft(expiry, now);
  const dte = daysBetween(today, expiry);
  const mult = 100 * qty;
  const warnings = [];
  // Mark and IV.
  let mk = markOf(input.quote.row);
  let iv = mk ? impliedVol(type, mk.mid, S, K, T, r) : null;
  const yIv = num(input.quote.row?.iv);
  if (iv == null && yIv > 0.03 && yIv < 5) iv = yIv;
  if (iv == null) iv = num(input.chain?.ivRank?.iv) ?? null;
  if (!mk) {
    if (!(iv > 0)) return { error: "No quote and no IV to price this contract." };
    const v = optValue(type, S, K, T, iv, r);
    mk = { mid: v, bid: null, ask: null, from: "modeled (Black-Scholes at the stock's ATM IV; no quote for this contract)" };
    warnings.push("MODELED_MARK: no quote for this contract; the mark is a Black-Scholes value at the stock's at-the-money IV.");
  }
  if (!(iv > 0)) iv = 0.3;
  const mid = mk.mid, bid = mk.bid ?? Math.max(0, mid * 0.97);
  const spreadPct = mk.ask != null && mk.bid != null && mid > 0 ? ((mk.ask - mk.bid) / mid) * 100 : null;
  const intrinsic = type === "put" ? Math.max(0, K - S) : Math.max(0, S - K);
  const g = greeks(type, S, K, Math.max(T, 1 / YEAR_SEC * 3600), iv, r) || { delta: 0, gamma: 0, thetaDay: 0, vega: 0 };
  const position = {
    symbol: input.symbol, kind: type, strike: K, expiry, days_to_expiry: dte, contracts: qty, cost_per_contract: r2(cost * 100), cost_basis_usd: usd(cost * mult), cost_per_share: r2(cost),
    opened: input.opened || null, days_held: input.opened ? daysBetween(input.opened, today) : null,
    spot: r2(S), spot_from: input.quote.spotFrom || null,
    option: { bid: r2(mk.bid), ask: r2(mk.ask), mid: r2(mid), last: r2(num(input.quote.row?.l)), mark_from: mk.from, quote_from: input.quote.rowFrom || null, quote_as_of: input.quote.asOf || null, spread_pct_of_mid: r1(spreadPct), open_interest: num(input.quote.row?.oi), volume: num(input.quote.row?.v), iv_pct: pct(iv), quote_iv_pct: pct(yIv) },
    intrinsic: r2(intrinsic), time_value: r2(Math.max(0, mid - intrinsic)), moneyness_pct: r1((S / K - 1) * 100 * (type === "put" ? -1 : 1)),
    value_mid_usd: usd(mid * mult), value_if_sold_at_bid_usd: usd(bid * mult),
    pnl_mid_usd: usd((mid - cost) * mult), pnl_mid_pct: r1((mid / cost - 1) * 100),
    pnl_if_sold_usd: usd((bid - cost) * mult), pnl_if_sold_pct: r1((bid / cost - 1) * 100),
  };
  if (spreadPct != null && spreadPct > 10) warnings.push(`WIDE_SPREAD: the bid-ask spread is ${r1(spreadPct)}% of the mid; selling at the bid gives up a lot.`);
  const greeksOut = {
    per_contract: { delta: r2(g.delta), gamma: g.gamma, theta_per_day_usd: r2(g.thetaDay * 100), vega_per_iv_point_usd: r2(g.vega * 100) },
    position: {
      share_equivalent: r1(g.delta * mult), delta_usd: usd(g.delta * mult * S), gamma_shares_per_1usd: r2(g.gamma * mult),
      theta_per_day_usd: usd(g.thetaDay * mult), theta_per_week_usd: usd((optValue(type, S, K, Math.max(0, T - 7 / 365.25), iv, r) - optValue(type, S, K, T, iv, r)) * mult),
      vega_per_iv_point_usd: usd(g.vega * mult), theta_pct_of_value_per_day: mid > 0 ? r2((g.thetaDay / mid) * 100) : null,
    },
    note: "Black-Scholes at the IV implied by the mark; theta is one calendar day, the week figure reprices seven days ahead.",
  };
  // Odds.
  const beYou = type === "put" ? K - cost : K + cost, beFresh = type === "put" ? K - mid : K + mid;
  const sd = iv * Math.sqrt(Math.max(T, 1e-6));
  const d2 = (Math.log(S / K) + (r - (iv * iv) / 2) * T) / sd;
  const pItm = type === "put" ? ncdf(-d2) : ncdf(d2);
  const pYou = beYou > 0 ? heldToExpiryChance({ spot: S, breakeven: beYou, sigma: iv, T, rfr: r, side: type }) : 0; // a put bought at or over its strike can never finish past breakeven
  const pFresh = beFresh > 0 ? heldToExpiryChance({ spot: S, breakeven: beFresh, sigma: iv, T, rfr: r, side: type }) : 1;
  const odds = {
    breakeven_at_expiry_on_your_cost: r2(beYou), move_needed_pct: r1((beYou / S - 1) * 100),
    breakeven_for_a_fresh_buyer: r2(beFresh), fresh_move_needed_pct: r1((beFresh / S - 1) * 100),
    chance_in_the_money_at_expiry_pct: pct(pItm), chance_past_your_breakeven_at_expiry_pct: pct(pYou), chance_past_fresh_breakeven_at_expiry_pct: pct(pFresh),
    chance_touch_your_breakeven_before_expiry_pct: pYou != null ? pct(Math.min(1, 2 * pYou)) : null,
    one_sigma_range_at_expiry: [r2(S * Math.exp(-sd)), r2(S * Math.exp(sd))], one_sigma_move_pct: r1(sd * 100),
    basis: "Market odds: lognormal at the option's own IV, no edge. The touch chance is the usual twice-the-finish approximation.",
  };
  // Time stop: N days before expiry, earlier if earnings land before then.
  const earn = earningsRead(input.chain, today, expiry);
  let timeStop = weekdayOnOrBefore(addDays(expiry, -rules.timeStopDays)), timeStopWhy = `${rules.timeStopDays} days before expiry, when time decay speeds up`;
  if (earn?.before_expiry && earn.date > today) {
    const pre = weekdayOnOrBefore(addDays(earn.date, earn.session === "AM" ? -1 : 0));
    if (pre < timeStop) { timeStop = pre; timeStopWhy = `the last session before earnings on ${earn.date} (${earn.session || "time not set"})`; }
  }
  const timeStopHit = timeStop <= today;
  if (timeStopHit) timeStop = today;
  const Tstop = yearsLeft(expiry, closeMsOf(timeStop));
  const target = cost * (1 + rules.targetPct / 100), stop = cost * (1 + rules.stopPct / 100);
  const targetHit = mid >= target, stopHit = mid <= stop;
  const lvl = (v, TT) => r2(spotForValue(type, K, TT, iv, r, v));
  const tech = techLevels(input.chain);
  const exitPlan = {
    profit_target: { option_price: r2(target), gain_pct: rules.targetPct, position_value_usd: usd(target * mult), stock_price_today: lvl(target, T), stock_price_on_time_stop: lvl(target, Tstop), reached: targetHit,
      then: "Take half at the target and trail the rest 25 points under its best value, or close it all." },
    stop: { option_price: r2(stop), loss_pct: rules.stopPct, position_value_usd: usd(stop * mult), stock_price_today: lvl(stop, T), stock_price_on_time_stop: lvl(stop, Tstop), hit: stopHit,
      chart_level: tech ? (type === "put" ? tech.resistance_20d : tech.support_20d) : null,
      chart_note: tech ? (type === "put" ? `A close above the 20-day high (${money(tech.resistance_20d)}) breaks the bearish case.` : `A close under the 20-day low (${money(tech.support_20d)}) breaks the bullish case.`) : null },
    time_stop: { date: timeStop, why: timeStopWhy, reached: timeStopHit, days_left_after: daysBetween(timeStop, expiry),
      rule: "If neither the target nor the stop has hit by this date, close or roll: the last weeks cost the most decay." },
    rules_used: { target_pct: rules.targetPct, stop_pct: rules.stopPct, time_stop_days: rules.timeStopDays },
    note: "Rules of thumb, not fitted to this stock; change them with target_pct, stop_pct and time_stop_days. Stock levels assume IV stays where it is.",
  };
  if (stopHit) warnings.push("STOP_HIT: the option is at or below the stop on your cost.");
  // Scenario grid.
  const scen = scenarioGrid({ type, K, iv, r, S, cost, mult, now, today, expiry, timeStop, beYou, prices: input.prices, dates: input.dates });
  // Expected value: hold with the plan / to expiry vs selling now.
  const expected = expectedBlock({ type, dir, K, S, T, iv, r, mid, bid, mult, cost, today, expiry, timeStop, targetHit, stopHit, target, stop, spreadPct, chain: input.chain, forecast: input.forecast, view: input.view, ivForecast: input.ivForecast !== false, id: `${input.symbol}|${type}|${K}|${expiry}` });
  // Alternatives.
  const alternatives = optionAlternatives({ type, K, S, T, iv, r, mid, bid, cost, qty, mult, expiry, today, chain: input.chain, now, beYou, g });
  // Signals and verdict.
  const ivr = ivRead(input.chain, earn?.days_away ?? null);
  const pts = signalPoints(dir, input.signals || {});
  if (ivr && ivr.band !== "unknown") {
    const b = ivr.band;
    pts.push({ key: "iv", label: "Option premium", points: b === "rich" || b === "very-rich" ? -1 : b === "cheap" ? 1 : 0,
      text: `IV ${ivr.label.toLowerCase()} (${ivr.iv_percentile}th percentile of its own history${ivr.realized_30d_pct != null ? `, realized 30-day ${ivr.realized_30d_pct}%` : ""})${b === "rich" || b === "very-rich" ? ": selling now collects rich premium" : b === "cheap" ? ": cheap premium is cheap to keep" : ""}.` });
  }
  const thetaPct = greeksOut.position.theta_pct_of_value_per_day;
  if (fin(thetaPct)) pts.push({ key: "decay", label: "Time decay", points: Math.abs(thetaPct) >= 2.5 ? -1 : 0, text: `Loses about ${r2(Math.abs(thetaPct))}% of its value a day (${money(Math.abs(greeksOut.position.theta_per_day_usd))} for the position)${Math.abs(thetaPct) >= 2.5 ? ": fast" : ""}.` });
  if (pYou != null) pts.push({ key: "odds", label: "Market odds", points: pYou >= 0.5 ? 1 : pYou <= 0.2 ? -1 : 0, text: `${pct(pYou)}% market odds of finishing past your breakeven ${money(beYou)} (needs ${signed((beYou / S - 1) * 100)}%).` });
  if (expected?.decision) {
    const e = expected.decision;
    pts.push({ key: "edge", label: "Hold vs sell now", points: e.edge_pct >= rules.minEdgePct ? 1 : e.edge_pct <= -rules.minEdgePct ? -1 : 0,
      text: `Holding with the plan is worth ${signed(e.edge_pct)}% (${e.edge_usd >= 0 ? "+" : "-"}${money(Math.abs(e.edge_usd))}) against selling at the bid now, under ${e.view}.` });
  }
  if (earn?.before_expiry) pts.push({ key: "earnings", label: "Earnings", points: 0, text: earn.note });
  const verdict = verdictOf({ points: pts, qty, kind: type, stopHit, timeStopHit, expiringSoon: dte <= 7, targetHit });
  return {
    version: versionOf(input), position, greeks: greeksOut, odds, scenarios: scen, exit_plan: exitPlan, expected_value: expected, alternatives,
    context: { iv: ivr, earnings: earn, chart_levels: tech }, verdict, warnings,
  };
}

function scenarioGrid({ type, K, iv, r, S, cost, mult, now, today, expiry, timeStop, beYou, prices, dates }) {
  let px = (Array.isArray(prices) && prices.length ? prices.map(num).filter((x) => x > 0) : null);
  if (!px || !px.length) {
    // Even steps around the price, plus the strike and your breakeven (a step
    // within 1% of either gives way to it).
    const keys = [K, beYou].filter((x) => x > 0);
    px = [-15, -10, -5, 0, 5, 10, 15].map((p) => S * (1 + p / 100)).filter((x, i) => i === 3 || !keys.some((k) => Math.abs(x / k - 1) < 0.01));
    px.push(...keys);
  } else px.push(S);
  px = [...new Set(px.map((x) => Math.round(x * 100) / 100))].sort((a, b) => a - b).slice(0, 14);
  let ds = Array.isArray(dates) && dates.length ? dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= today && d <= expiry) : [addDays(today, 7), addDays(today, 14), addDays(today, 28), timeStop];
  ds = [...new Set([today, ...ds.map(weekdayOnOrBefore).filter((d) => d >= today && d <= expiry), expiry])].sort().slice(0, 8);
  const rows = ds.map((d) => {
    const TT = d === today ? yearsLeft(expiry, now) : yearsLeft(expiry, closeMsOf(d));
    const vals = px.map((p) => optValue(type, p, K, TT, iv, r));
    return { date: d, days_to_expiry: daysBetween(d, expiry), option: vals.map(r2), pnl_usd: vals.map((v) => usd((v - cost) * mult)), pnl_pct: vals.map((v) => r0((v / cost - 1) * 100)) };
  });
  return { stock_prices: px, rows, note: `Option value per share and position P/L on your cost at each stock price and date (close of that day; ${pct(iv)}% IV held flat; the last row is expiry, intrinsic value only).` };
}

function expectedBlock({ type, dir, K, S, T, iv, r, mid, bid, mult, cost, today, expiry, timeStop, targetHit, stopHit, target, stop, spreadPct, chain, forecast, view, ivForecast = true, id }) {
  const sessPlan = Math.max(1, sessionsUntil(today, timeStop) || 1), sessExp = Math.max(1, sessionsUntil(today, expiry) || 1);
  const haircut = mid > 0 && fin(spreadPct) ? Math.min(0.3, spreadPct / 200) : 0.02;
  // The stock's swings over each window: with the plan, and held to expiry.
  const recent = pathVolOf(bars(chain), iv);
  const swing = (sessions) => (ivForecast ? swingForecast({ chain, bars: bars(chain), today, sessions, fallbackIv: iv }) : recent);
  const fcPlan = swing(sessPlan), fcExp = swing(sessExp), daysLeft = daysBetween(today, expiry);
  // The pace the simulation moves the stock at for this contract.
  const paced = (f) => (f && ivForecast ? { sigma: contractSwing(f, iv, daysLeft), from: f.from } : f);
  const path = paced(fcPlan), pathExp = paced(fcExp);
  const ivs = ivShiftOf(chain);
  const v0 = optValue(type, S, K, T, iv, r);
  if (!(v0 > 0.01)) return null;
  const tpRel = !targetHit ? (target / v0 - 1) * 100 : null;
  const stopRel = !stopHit ? (stop / v0 - 1) * 100 : null;
  const base = { id, kind: "option", side: type, spot: S, sigma: iv, rfr: r, T, legs: [{ type, strike: K, qty: 1, iv }], entryRatio: 1, exitHaircut: haircut,
    pathSigma: path?.sigma ?? iv, ivShift: ivs?.shift ?? 0, ivHalfLife: 20 };
  const plan = { ...base, sessions: sessPlan, tp: tpRel, stop: stopRel };
  const hold = { ...base, pathSigma: pathExp?.sigma ?? iv, sessions: sessExp, tp: null, stop: null };
  const sellNow = bid * mult;
  const valueOf = (avg) => v0 * (1 + avg / 100) * mult;
  const views = [];
  const runView = (label, from, moveStock, sessions, extra = {}) => {
    // modelChance takes the move in stock terms.
    // A window shorter than the forecast gets the matching share of the move.
    const part = (H) => { const w = Math.min(sessions, H); return [moveStock * (w / sessions), w]; };
    const pl = simRun(plan, ...part(sessPlan));
    const ho = simRun(hold, ...part(sessExp));
    if (!pl || !ho) return null;
    const row = {
      view: label, from, stock_move_pct: r2(moveStock), over_sessions: sessions,
      with_plan: { expected_value_usd: usd(valueOf(pl.avg)), vs_selling_now_usd: usd(valueOf(pl.avg) - sellNow), expected_return_on_mark_pct: r1(pl.avg), chance_of_gain_pct: pct(pl.p), hits_target_pct: pct(pl.tp), hits_stop_pct: pct(pl.stop), runs_to_time_stop_pct: pct(pl.end), sessions: sessPlan },
      to_expiry: { expected_value_usd: usd(valueOf(ho.avg)), vs_selling_now_usd: usd(valueOf(ho.avg) - sellNow), expected_return_on_mark_pct: r1(ho.avg), chance_of_gain_pct: pct(ho.p), sessions: sessExp },
      ...extra,
    };
    views.push(row);
    return row;
  };
  runView("no edge", ivForecast
    ? `no directional view: the stock swings ${pct(fcPlan?.sigma ?? iv)}% a year (${fcPlan?.from || "option IV"}), this option is priced at ${pct(iv)}% IV, IV drifts ${ivs?.from || "flat"}`
    : `no directional view: the stock moves at its own ${path?.from || "option IV"} volatility (${pct(path?.sigma ?? iv)}% a year vs the option's ${pct(iv)}% IV), IV drifts ${ivs?.from || "flat"}`, 0, 10);
  let fcRow = null;
  if (forecast && fin(forecast.move10)) {
    fcRow = runView("Mingstreet forecast", forecast.from || "self-improving loop", forecast.move10, 10, { track_record: forecast.check || null, counted_in_verdict: !!forecast.proven });
  }
  let viewRow = null;
  if (view && num(view.price) > 0) {
    const vs = view.date ? Math.max(1, sessionsUntil(today, view.date) || 1) : sessExp;
    viewRow = runView("your view", `stock at ${money(Number(view.price))}${view.date ? ` by ${view.date}` : " by expiry"}`, (Number(view.price) / S - 1) * 100, vs);
  }
  // The hurdle: the move over the plan window at which holding with the plan
  // breaks even with selling now, plus the shares comparison.
  let hurdle = null;
  try {
    const eg = expectedGain({ id, model: { ...plan, kind: "option", side: type }, forecast: { move: fcRow && forecast?.proven ? dir * forecast.move10 : 0, sessions: Math.min(10, sessPlan) }, path, iv: ivs, costUsd: v0 * mult });
    if (eg) hurdle = {
      stock_move_needed_pct: fin(eg.hurdle) ? r2(dir * eg.hurdle) : null, over_sessions: Math.min(10, sessPlan), note: eg.hurdleWhy || "The move (in the stock's direction terms) over the window at which holding with the plan averages zero against the mark, after the exit spread.",
      shares_instead: eg.twin && fcRow && forecast?.proven ? { expected_return_pct: r1(eg.twin.ev), better_vehicle: eg.better || null } : null,
    };
  } catch { hurdle = null; }
  const pick = fcRow && forecast?.proven ? fcRow : viewRow || views[0];
  const decision = pick ? { view: pick.view === "your view" ? "your view" : pick.view === "Mingstreet forecast" ? "Mingstreet's forecast (it has shown skill)" : "no edge (Mingstreet's forecast has not shown skill yet)", edge_usd: pick.with_plan.vs_selling_now_usd, edge_pct: sellNow > 0 ? r1((pick.with_plan.vs_selling_now_usd / sellNow) * 100) : null } : null;
  return {
    selling_now_usd: usd(sellNow), mark_usd: usd(mid * mult), views, hurdle, decision,
    ...(ivForecast ? { swing_forecast: {
      with_plan: { vol_pct: pct(fcPlan?.sigma ?? iv), used_for_this_option_pct: pct(path?.sigma ?? iv), sessions: sessPlan, from: fcPlan?.from || "option IV" },
      to_expiry: { vol_pct: pct(fcExp?.sigma ?? iv), used_for_this_option_pct: pct(pathExp?.sigma ?? iv), sessions: sessExp, from: fcExp?.from || "option IV" },
      last_20_60_sessions_pct: recent && !/option IV/.test(recent.from) ? pct(recent.sigma) : null,
      note: "The stock's expected swings, a year. 'used_for_this_option' keeps this contract's own gap to the at-the-money IV, so a strike away from the price is not read as cheap or dear for that alone.",
    } } : {}),
    note: "Simulated paths (seeded) of the stock from today; the option re-priced every session at its IV drifting toward its own mean, sold at the mid less half the spread. 'vs_selling_now' compares with selling at the bid now. Sunk cost is ignored: the question is what the position is worth from here.",
  };
}

// Saved-chain rows at an expiry date.
function rowsAt(chain, day, type) {
  const c = chain?.chains?.[String(expSecOf(day))];
  return (c?.[type === "put" ? "p" : "c"] || []).filter((x) => num(x?.s) > 0);
}
function expDays(chain) { return Object.keys(chain?.chains || {}).map(Number).filter((x) => x > 0).sort((a, b) => a - b).map(dayOfSec); }

function optionAlternatives({ type, K, S, T, iv, r, mid, bid, cost, qty, mult, expiry, today, chain, now, beYou, g }) {
  const out = [];
  const up = type !== "put";
  const exps = expDays(chain);
  const rowFor = (day, k, t = type) => rowsAt(chain, day, t).find((x) => Math.abs(x.s - k) < 0.01) || null;
  const nearest = (day, k, t = type) => rowsAt(chain, day, t).sort((a, b) => Math.abs(a.s - k) - Math.abs(b.s - k))[0] || null;
  const ivOf = (row, day, t = type) => { const m = markOf(row); const TT = yearsLeft(day, now); return (m && impliedVol(t, m.mid, S, row.s, TT, r)) || num(row.iv) || iv; };
  const dOf = (row, day, t = type) => greeks(t, S, row.s, Math.max(yearsLeft(day, now), 1e-4), ivOf(row, day, t), r) || { delta: 0, thetaDay: 0 };
  const savedAsOf = chain?.quoteAsOf || null;
  // 1. Sell everything now.
  out.push({ id: "sell", action: `Sell all ${qty} at the bid`, cash_usd: usd(bid * mult), realized_pnl_usd: usd((bid - cost) * mult), note: "Ends the risk and the decay. Use a limit near the mid; the bid is the floor." });
  // 2. Trim half.
  if (qty >= 2) {
    const n = Math.floor(qty / 2);
    out.push({ id: "trim", action: `Sell ${n}, keep ${qty - n}`, cash_usd: usd(bid * 100 * n), realized_pnl_usd: usd((bid - cost) * 100 * n), keeps_delta_shares: r1(g.delta * 100 * (qty - n)), note: "Halves the risk and the decay while keeping a stake in the move." });
  }
  if (!exps.length) return out;
  const curRow = rowFor(expiry, K);
  const sellPx = bid;
  // Later expirations at least three weeks past this one.
  const later = exps.filter((d) => d > expiry && daysBetween(expiry, d) >= 20).slice(0, 2);
  const rollRow = (label, id, day, row, why) => {
    if (!row) return;
    const m = markOf(row);
    if (!m || !(m.ask > 0)) return;
    const debit = m.ask - sellPx;
    const basis = cost + debit;
    const be = up ? row.s + basis : row.s - basis;
    const d = dOf(row, day);
    const TT = yearsLeft(day, now), ivN = ivOf(row, day);
    out.push({
      id, action: label, new_contract: { strike: row.s, expiry: day, ask: r2(m.ask), mid: r2(m.mid) },
      cash_usd: usd(-debit * mult), new_total_cost_basis_usd: usd(basis * mult),
      new_breakeven_on_total_cost: r2(be), move_needed_pct: r1((be / S - 1) * 100),
      chance_past_that_breakeven_at_expiry_pct: be > 0 ? pct(heldToExpiryChance({ spot: S, breakeven: be, sigma: ivN, T: TT, rfr: r, side: type })) : null,
      new_delta_shares: r1(d.delta * mult), new_theta_per_day_usd: usd(d.thetaDay * mult), note: why,
    });
  };
  // 3. Roll out, same strike.
  if (later[0]) rollRow(`Roll out to ${later[0]}, same $${K} strike`, "roll_out", later[0], rowFor(later[0], K), "Buys time for the thesis at a cost; the strike and the move needed stay the same.");
  // 4. Roll to the money (down for an out-of-the-money call, up for a put), next expiry.
  const otm = up ? K > S * 1.02 : K < S * 0.98;
  if (otm && later[0]) { const atm = nearest(later[0], S); if (atm && atm.s !== K) rollRow(`Roll to the $${atm.s} strike, ${later[0]}`, "roll_to_money", later[0], atm, "More delta and time; costs more, and the new breakeven counts everything paid so far."); }
  // 5. Roll up (call) / down (put) when deep in the money and ahead: bank part of the gain.
  const itm = up ? S > K * 1.05 : S < K * 0.95;
  if (itm && mid > cost) {
    const nk = nearest(expiry, up ? S * 1.03 : S * 0.97);
    const m = nk && markOf(nk);
    if (nk && m && m.ask > 0 && nk.s !== K) {
      const credit = sellPx - m.ask;
      const d = dOf(nk, expiry);
      out.push({ id: "roll_up", action: `Roll ${up ? "up" : "down"} to the $${nk.s} strike, same expiry`, new_contract: { strike: nk.s, expiry, ask: r2(m.ask) }, cash_usd: usd(credit * mult), new_delta_shares: r1(d.delta * mult), new_theta_per_day_usd: usd(d.thetaDay * mult), note: "Takes cash off the table and keeps a cheaper stake in the move." });
    }
  }
  // 6. Turn it into a vertical: sell a further strike, same expiry.
  if (curRow || mid > 0) {
    const rows = rowsAt(chain, expiry, type).filter((x) => (up ? x.s > K : x.s < K));
    const withD = rows.map((x) => ({ x, d: Math.abs(dOf(x, expiry).delta) })).filter((o) => o.d > 0.03);
    const picks = [];
    for (const want of [0.3, 0.15]) { const o = withD.slice().sort((a, b) => Math.abs(a.d - want) - Math.abs(b.d - want))[0]; if (o && !picks.some((p) => p.x.s === o.x.s)) picks.push(o); }
    for (const { x } of picks) {
      const m = markOf(x);
      if (!m || !(m.bid > 0)) continue;
      const width = Math.abs(x.s - K), basis = cost - m.bid;
      const be = up ? K + basis : K - basis;
      const dl = dOf(x, expiry);
      out.push({
        id: `spread_${x.s}`, action: `Sell the $${x.s} ${type} (${expiry}) against it: a ${K}/${x.s} ${up ? "call" : "put"} vertical`, cash_usd: usd(m.bid * mult),
        max_value_usd: usd(width * mult), max_profit_on_cost_usd: usd((width - basis) * mult), max_loss_usd: usd(Math.max(0, basis) * mult),
        new_breakeven: r2(be), chance_past_new_breakeven_at_expiry_pct: be > 0 ? pct(heldToExpiryChance({ spot: S, breakeven: be, sigma: iv, T, rfr: r, side: type })) : null,
        new_delta_shares: r1((g.delta - dl.delta) * mult), new_theta_per_day_usd: usd((g.thetaDay - dl.thetaDay) * mult),
        note: `Lowers your cost and decay; caps the gain at $${x.s}.`,
      });
    }
  }
  // 7. Sell a nearer-dated option against it (a diagonal), strike at or past yours.
  const nearer = exps.filter((d) => d > today && daysBetween(today, d) >= 10 && daysBetween(d, expiry) >= 7);
  const nd = nearer.sort((a, b) => Math.abs(daysBetween(today, a) - 25) - Math.abs(daysBetween(today, b) - 25))[0];
  if (nd) {
    const floorK = up ? Math.max(K, S * 1.03) : Math.min(K, S * 0.97);
    const rows = rowsAt(chain, nd, type).filter((x) => (up ? x.s >= floorK : x.s <= floorK)).map((x) => ({ x, d: Math.abs(dOf(x, nd).delta) })).filter((o) => o.d > 0.05);
    const o = rows.sort((a, b) => Math.abs(a.d - 0.25) - Math.abs(b.d - 0.25))[0];
    const m = o && markOf(o.x);
    if (o && m && m.bid > 0) {
      const dl = dOf(o.x, nd);
      out.push({
        id: "diagonal", action: `Sell the $${o.x.s} ${type} expiring ${nd} against it (a diagonal)`, cash_usd: usd(m.bid * mult), short_delta: r2(dl.delta),
        new_delta_shares: r1((g.delta - dl.delta) * mult), new_theta_per_day_usd: usd((g.thetaDay - dl.thetaDay) * mult),
        cap: `Gains above $${o.x.s} are capped until ${nd}; if the stock is past it then, buy the short back or roll it.`,
        note: "Collects premium while you wait; your later-dated option covers the short (same or better strike).",
      });
    }
  }
  if (savedAsOf) for (const a of out) if (a.id !== "sell" && a.id !== "trim") a.priced_from = `saved chain, ${savedAsOf}`;
  return out;
}

function evaluateShares(input) {
  const rules = rulesOf(input);
  const qty = Number(input.qty), cost = Number(input.cost), r = num(input.rfr) ?? 0.045, now = input.nowMs, today = etDay(now);
  const S = Number(input.quote.spot);
  const chain = input.chain || {};
  const warnings = [];
  const bidS = num(input.quote.bid) > 0 ? Number(input.quote.bid) : S;
  const atm = num(chain.ivRank?.iv) ?? null;
  const on = input.ivForecast !== false;
  const swing = (sessions) => swingForecast({ chain, bars: bars(chain), today, sessions });
  const month = on ? swing(21) : null, vol = on ? month?.sigma ?? 0.35 : atm ?? pathVolOf(bars(chain), null)?.sigma ?? 0.35;
  const vol90 = on ? swing(63)?.sigma ?? vol : vol;
  const volFrom = on ? month?.from || "a default: no option or price history" : atm != null ? "at-the-money IV" : "realized";
  const position = {
    symbol: input.symbol, kind: "shares", shares: qty, cost_per_share: r2(cost), cost_basis_usd: usd(cost * qty), opened: input.opened || null, days_held: input.opened ? daysBetween(input.opened, today) : null,
    spot: r2(S), spot_from: input.quote.spotFrom || null, value_usd: usd(S * qty), pnl_usd: usd((S - cost) * qty), pnl_pct: r1((S / cost - 1) * 100),
  };
  const greeksOut = { position: { share_equivalent: qty, delta_usd: usd(S * qty), one_sigma_day_usd: usd(S * qty * vol / Math.sqrt(252)), one_sigma_month_usd: usd(S * qty * vol * Math.sqrt(21 / 252)) }, note: `Volatility ${pct(vol)}% a year (${volFrom}).` };
  const pAbove = (days, v = vol) => { const t = days / 365; const sd = v * Math.sqrt(t); return ncdf((Math.log(S / cost) + (r - v * v / 2) * t) / sd); };
  const odds = { chance_above_your_cost_in_30d_pct: pct(pAbove(30)), chance_above_your_cost_in_90d_pct: pct(pAbove(90, vol90)), one_sigma_range_30d: [r2(S * Math.exp(-vol * Math.sqrt(30 / 365))), r2(S * Math.exp(vol * Math.sqrt(30 / 365)))], basis: on ? "Lognormal at the swing forecast in the note above, no edge." : "Lognormal at the stock's ATM IV, no edge." };
  const tech = techLevels(chain);
  const earn = earningsRead(chain, today, null);
  const res = [tech?.resistance_20d, tech?.resistance_50d, input.signals?.valuation?.value].filter((x) => fin(x) && x > S * 1.01).sort((a, b) => a - b);
  const sup = [tech?.support_20d, tech?.support_50d].filter((x) => fin(x) && x < S * 0.995).sort((a, b) => b - a);
  const targetPx = res[0] ?? S * (1 + rules.targetPct / 100 / 5);
  const stopPx = sup[0] && sup[0] > S * (1 + rules.sharesStopPct / 100 * 1.6) ? sup[0] : S * (1 + rules.sharesStopPct / 100);
  const exitPlan = {
    profit_target: { stock_price: r2(targetPx), gain_from_here_pct: r1((targetPx / S - 1) * 100), from: res[0] === tech?.resistance_20d ? "20-day high" : res[0] === tech?.resistance_50d ? "50-day high" : res[0] != null ? "Valuation lab value" : "default" },
    stop: { stock_price: r2(stopPx), loss_from_here_pct: r1((stopPx / S - 1) * 100), position_pnl_at_stop_usd: usd((stopPx - cost) * qty), from: sup[0] && stopPx === sup[0] ? "20/50-day low" : `${rules.sharesStopPct}% from here` },
    time_stop: earn ? { date: earn.date, rule: "Review before the next earnings print: hold through it only on purpose." } : null,
    note: "Rules of thumb from chart levels and the Valuation lab; change them as you like.",
  };
  const scen = { stock_prices: [-15, -10, -5, 0, 5, 10, 15].map((p) => r2(S * (1 + p / 100))), pnl_usd: [-15, -10, -5, 0, 5, 10, 15].map((p) => usd((S * (1 + p / 100) - cost) * qty)) };
  if (Array.isArray(input.prices) && input.prices.length) { scen.stock_prices = input.prices.map(num).filter((x) => x > 0).sort((a, b) => a - b); scen.pnl_usd = scen.stock_prices.map((p) => usd((p - cost) * qty)); }
  const views = [];
  if (input.forecast && fin(input.forecast.move10)) views.push({ view: "Mingstreet forecast", stock_move_pct: r2(input.forecast.move10), over_sessions: 10, expected_pnl_change_usd: usd(S * qty * input.forecast.move10 / 100), track_record: input.forecast.check || null, counted_in_verdict: !!input.forecast.proven });
  if (input.view && num(input.view.price) > 0) views.push({ view: "your view", stock_move_pct: r2((input.view.price / S - 1) * 100), expected_pnl_change_usd: usd((input.view.price - S) * qty), by: input.view.date || null });
  const alternatives = shareAlternatives({ S, qty, cost, bidS, chain, now, today, r });
  const pts = signalPoints(1, input.signals || {});
  // The stop that can be "hit" is the loss on your cost (as for options):
  // stopPx above is set under today's price, so it can never be at or over it.
  const sharesStopHit = S <= cost * (1 + rules.sharesStopPct / 100);
  if (sharesStopHit) warnings.push(`STOP_HIT: the stock is ${Math.abs(rules.sharesStopPct)}% or more under your cost.`);
  const verdict = verdictOf({ points: pts, qty, kind: "shares", stopHit: sharesStopHit });
  return { version: versionOf(input), position, greeks: greeksOut, odds, scenarios: scen, exit_plan: exitPlan, expected_value: { views, note: "Shares carry no decay: the expected change is the forecast move times the position." }, alternatives, context: { iv: ivRead(chain, earn?.days_away ?? null), earnings: earn, chart_levels: tech }, verdict, warnings };
}

function shareAlternatives({ S, qty, cost, bidS, chain, now, today, r }) {
  const out = [{ id: "sell", action: `Sell all ${qty} shares`, cash_usd: usd(bidS * qty), realized_pnl_usd: usd((bidS - cost) * qty) }];
  if (qty >= 2) { const n = Math.floor(qty / 2); out.push({ id: "trim", action: `Sell ${n}, keep ${qty - n}`, cash_usd: usd(bidS * n), realized_pnl_usd: usd((bidS - cost) * n) }); }
  const lots = Math.floor(qty / 100);
  const exps = expDays(chain);
  const pickExp = (lo, hi, want) => exps.filter((d) => { const n = daysBetween(today, d); return n >= lo && n <= hi; }).sort((a, b) => Math.abs(daysBetween(today, a) - want) - Math.abs(daysBetween(today, b) - want))[0];
  const byDelta = (day, t, want, side) => rowsAt(chain, day, t).filter((x) => (side > 0 ? x.s > S : x.s < S)).map((x) => {
    const m = markOf(x); const TT = Math.max(yearsLeft(day, now), 1e-4); const iv = (m && impliedVol(t, m.mid, S, x.s, TT, r)) || num(x.iv);
    const g = iv ? greeks(t, S, x.s, TT, iv, r) : null; return { x, m, d: g ? Math.abs(g.delta) : null };
  }).filter((o) => o.d != null && o.m).sort((a, b) => Math.abs(a.d - want) - Math.abs(b.d - want))[0];
  if (!lots) { out.push({ id: "options", action: "Covered calls and collars", note: "Need at least 100 shares per contract." }); return out; }
  const cc = pickExp(21, 50, 35), pp = pickExp(30, 75, 50);
  const call = cc && byDelta(cc, "call", 0.27, 1), put = pp && byDelta(pp, "put", 0.25, -1);
  if (call && call.m.bid > 0) {
    const days = daysBetween(today, cc);
    out.push({ id: "covered_call", action: `Sell ${lots} covered call${lots > 1 ? "s" : ""}: $${call.x.s} expiring ${cc}`, cash_usd: usd(call.m.bid * 100 * lots), yield_pct: r2((call.m.bid / S) * 100), yield_annualized_pct: r1((call.m.bid / S) * (365 / days) * 100),
      called_away_at: call.x.s, gain_if_called_usd: usd((call.x.s - cost + call.m.bid) * 100 * lots), chance_called_pct: pct(call.d), note: `Income now; gives up gains above $${call.x.s} until ${cc}.` });
  }
  if (put && put.m.ask > 0) {
    out.push({ id: "protective_put", action: `Buy ${lots} protective put${lots > 1 ? "s" : ""}: $${put.x.s} expiring ${pp}`, cash_usd: usd(-put.m.ask * 100 * lots), cost_pct_of_value: r2((put.m.ask / S) * 100), floor: put.x.s, worst_case_pnl_usd: usd((put.x.s - cost - put.m.ask) * 100 * lots), note: `Insurance below $${put.x.s} until ${pp}.` });
    if (call && call.m.bid > 0) out.push({ id: "collar", action: `Collar: buy the $${put.x.s} put (${pp}) and sell the $${call.x.s} call (${cc})`, cash_usd: usd((call.m.bid - put.m.ask) * 100 * lots), floor: put.x.s, cap: call.x.s, note: "Caps both ways; often near zero cost. The call expires first: re-sell it or leave the put alone." });
  }
  if (chain?.quoteAsOf) for (const a of out) if (!["sell", "trim", "options"].includes(a.id)) a.priced_from = `saved chain, ${chain.quoteAsOf}`;
  return out;
}

// --- the loop forecast -----------------------------------------------------------------------
// The newest self-improving loop row for a stock, from the prediction ledger
// ({ keys, rows }). Rows store the trade's way; returned in stock terms.
export function loopRowFor(ledger, symbol) {
  const keys = ledger?.keys, rows = ledger?.rows;
  if (!Array.isArray(keys) || !Array.isArray(rows)) return null;
  const I = Object.fromEntries(keys.map((k, i) => [k, i]));
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row[I.s] !== symbol) continue;
    const s = row[I.side] === "put" ? -1 : 1;
    const em = num(row[I.em10]), p10 = num(row[I.p10]);
    if (em == null) return null;
    return { date: row[I.d], at: row[I.et] || null, side: row[I.side], move10: r2(s * em), pUp10: p10 != null ? r1(s > 0 ? p10 : 100 - p10) : null, implied10: num(row[I.im10]), n: num(row[I.pn]) ?? 0 };
  }
  return null;
}
// The loop's own report card (picks-loop.json scorecard): proven = the 10-day
// chances beat a coin flip (Brier skill > 0) on 100+ resolved rows and the
// 10-day direction hit rate is above 50%.
export function loopCheckOf(view) {
  const sc = view?.scorecard;
  if (!sc) return null;
  const h10 = sc.honesty?.p10 || {}, d10 = sc.direction?.all?.y10 || {}, mv = sc.moves || {};
  const proven = num(h10.n) >= 100 && num(h10.skill) > 0 && num(d10.hit) > 50;
  return { proven, graded_10d: num(h10.n), brier_skill_vs_coin: num(h10.skill), direction_hit_10d_pct: num(d10.hit), expected_move_bias_pct: num(mv.emBias), expected_move_avg_miss_pct: num(mv.emMae), since: view.startedAt ? String(view.startedAt).slice(0, 10) : null };
}
