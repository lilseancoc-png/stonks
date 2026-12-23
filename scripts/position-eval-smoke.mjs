// Smoke test for lib/position-eval.mjs (the MCP evaluate_position math).
// No network. Run: node scripts/position-eval-smoke.mjs [--print]
import assert from "node:assert/strict";
import { evaluatePosition, expSecOf, loopRowFor, loopCheckOf, spotForValue, impliedVol, optValue, weekdayOnOrBefore, signalPoints, verdictOf } from "../lib/position-eval.mjs";
import { bsPrice } from "../lib/greeks.mjs";
import { SWING, blendReportDays, contractSwing, reportDayVariance, swingForecast } from "../lib/swing-forecast.mjs";
import { pathVolOf, engineTradePop, picksTradePop } from "../lib/trade-pop.mjs";
import { readFileSync } from "node:fs";

const nowMs = Date.parse("2026-12-02T15:00:00Z"); // 10:00 ET, Wednesday
const spot = 299.975, r = 0.04;
// A GOOGL-like saved chain: rows priced by Black-Scholes with a gentle skew.
const days = ["2026-12-18", "2026-12-31", "2027-01-15", "2027-02-19", "2027-03-19"];
const ivAt = (k) => 0.35 - 0.0006 * (k - spot);
const yrs = (d) => (Date.parse(d + "T21:00:00Z") - nowMs) / (365.25 * 86400000);
const rowOf = (type, k, d) => { const v = bsPrice(type, spot, k, yrs(d), ivAt(k), r); const half = Math.max(0.03, v * 0.01); return { s: k, b: +(v - half).toFixed(2), a: +(v + half).toFixed(2), l: +v.toFixed(2), iv: ivAt(k), oi: 1000, v: 100 }; };
const strikes = Array.from({ length: 31 }, (_, i) => 225 + i * 5);
const chain = {
  spot, quoteAsOf: "2026-12-01T21:00:00.000Z",
  chains: Object.fromEntries(days.map((d) => [String(expSecOf(d)), { c: strikes.map((k) => rowOf("call", k, d)), p: strikes.map((k) => rowOf("put", k, d)) }])),
  technicals: { rsi: 53.6, sma: { sma20: 284.42, sma50: 314.61, sma200: 336.04 }, sr: { s20: 262.73, r20: 304.97, s50: 262.73, r50: 364.17 }, volRegime: { rv30: 0.5595 } },
  ivRank: { pctile: 55, iv: 0.3514, mean: 0.3422, asOf: "2026-12-01" }, ivSurface: { termSlope: 0.02, skew25: 0.03 },
  priceSeries: { c: Array.from({ length: 120 }, (_, i) => 300 * Math.exp(0.02 * Math.sin(i * 1.3) + 0.0005 * i)) },
  earningsHx: { next: { date: "2027-02-03", session: "PM" }, longRun: { n: 42, avgAbsMovePct: 0.0484, maxAbsMovePct: 0.1264 } },
};
const row325 = rowOf("call", 325, "2027-01-15");
const signals = {
  grade: { side: null, total: 2.6, conviction: 2.6, tier: "No Trade" }, topPicksRead: true,
  engines: { bull: 0, bear: 0, views: [] }, trend: { spot, sma50: 314.61, sma200: 336.04 },
  valuation: { value: 360, gapPct: (360 / spot - 1) * 100 }, market: { state: "risk-off" }, credit: { level: "ok", rating: "AA+", spreadBp: 56.5 },
  forecast: { pUp10: 32, move10: -3.7, proven: false },
};
const base = { symbol: "GOOGL", kind: "call", strike: 325, expiry: "2027-01-15", qty: 2, cost: 4.58, nowMs, rfr: r,
  quote: { spot, spotFrom: "test", row: row325, rowFrom: "saved chain", asOf: chain.quoteAsOf }, chain, signals,
  forecast: { move10: -3.7, pUp10: 32, n: 86, proven: false, check: { proven: false }, from: "loop" } };

// --- helpers ---------------------------------------------------------------------------------
assert.equal(weekdayOnOrBefore("2026-12-26"), "2026-12-24", "Saturday steps back past Christmas");
assert.equal(weekdayOnOrBefore("2026-12-20"), "2026-12-18", "Sunday steps back to Friday");
{
  const T = 0.12, v = bsPrice("call", 300, 325, T, 0.33, r);
  assert.ok(Math.abs(impliedVol("call", v, 300, 325, T, r) - 0.33) < 1e-4, "IV round trip");
  const s = spotForValue("call", 325, T, 0.33, r, v * 2);
  assert.ok(s > 300 && Math.abs(optValue("call", s, 325, T, 0.33, r) - v * 2) < 1e-3, "stock level for a target value");
  const sp = spotForValue("put", 275, T, 0.33, r, 10);
  assert.ok(sp > 260 && sp < 300 && Math.abs(optValue("put", sp, 275, T, 0.33, r) - 10) < 1e-3, "put stock level");
}

// --- the GOOGL call ------------------------------------------------------------------------------
const t0 = Date.now();
const res = evaluatePosition(base);
const ms = Date.now() - t0;
if (process.argv.includes("--print")) console.log(JSON.stringify(res, null, 1));
assert.ok(!res.error, res.error);
const text = JSON.stringify(res);
assert.ok(!/NaN|Infinity/.test(text), "no NaN or Infinity anywhere");
assert.ok(ms < 4000, `fast enough for a serverless call (${ms} ms)`);
const P = res.position;
assert.equal(P.cost_basis_usd, 916);
assert.equal(res.odds.breakeven_at_expiry_on_your_cost, 329.58);
assert.ok(Math.abs(P.option.mid - (row325.a + row325.b) / 2) < 0.01);
assert.equal(P.pnl_mid_usd, Math.round((P.option.mid - 4.58) * 200));
assert.ok(P.value_if_sold_at_bid_usd <= P.value_mid_usd);
assert.ok(res.greeks.position.share_equivalent > 0 && res.greeks.position.share_equivalent < 200, "long call delta");
assert.ok(res.greeks.position.theta_per_day_usd < 0 && res.greeks.position.theta_per_week_usd < res.greeks.position.theta_per_day_usd, "decay");
assert.ok(res.odds.chance_in_the_money_at_expiry_pct > res.odds.chance_past_your_breakeven_at_expiry_pct, "ITM odds above breakeven odds");
assert.ok(res.odds.one_sigma_range_at_expiry[0] < spot && res.odds.one_sigma_range_at_expiry[1] > spot);
// Grid: today .. expiry, values rise with the stock, expiry row is intrinsic.
const G = res.scenarios;
assert.equal(G.rows[0].date, "2026-12-02");
assert.equal(G.rows.at(-1).date, "2027-01-15");
for (const row of G.rows) for (let i = 1; i < row.option.length; i++) assert.ok(row.option[i] >= row.option[i - 1], "call value rises with the stock");
const iK = G.stock_prices.indexOf(325);
assert.ok(iK >= 0 && G.rows.at(-1).option[iK] === 0, "at expiry the $325 call is worth 0 at $325");
assert.ok(G.stock_prices.includes(329.58), "the breakeven is on the grid");
// Exit plan.
const X = res.exit_plan;
assert.ok(X.profit_target.stock_price_today > spot && X.stop.stock_price_today < spot, "target above, stop below the stock");
assert.ok(X.profit_target.stock_price_on_time_stop > X.profit_target.stock_price_today, "later, the stock must be higher for the same option value");
assert.equal(X.time_stop.date, "2026-12-24", "21 days before 2027-01-15 is Christmas: the session before");
// Expected value.
const E = res.expected_value;
assert.ok(E.views.length >= 2 && E.views[0].view === "no edge" && E.views[1].view === "Mingstreet forecast");
assert.ok(E.views[1].with_plan.expected_value_usd < E.views[0].with_plan.expected_value_usd, "a down forecast lowers a call's value");
assert.ok(E.decision.view.startsWith("no edge"), "an unproven forecast does not drive the decision");
assert.ok(E.hurdle && Number.isFinite(E.hurdle.stock_move_needed_pct), "hurdle found");
// Alternatives.
const ids = res.alternatives.map((a) => a.id);
for (const id of ["sell", "trim", "roll_out", "roll_to_money", "diagonal"]) assert.ok(ids.includes(id), `alternative ${id}`);
assert.ok(ids.some((x) => x.startsWith("spread_")), "vertical alternative");
const ro = res.alternatives.find((a) => a.id === "roll_out");
assert.equal(ro.new_contract.expiry, "2027-02-19");
assert.ok(ro.cash_usd < 0, "rolling out costs money");
const sp = res.alternatives.find((a) => a.id.startsWith("spread_"));
assert.ok(sp.cash_usd > 0 && sp.new_breakeven < 329.58, "a vertical takes in cash and lowers the breakeven");
const dg = res.alternatives.find((a) => a.id === "diagonal");
assert.ok(dg.cash_usd > 0 && /expiring 2026-12-/.test(dg.action), "diagonal sells a nearer date");
// Verdict.
const V = res.verdict;
assert.ok(["hold", "trim", "exit"].includes(V.verdict));
assert.ok(V.reasons_against.some((x) => x.startsWith("Price trend")) && V.reasons_against.some((x) => x.startsWith("Market tape")));
assert.ok(V.neutral.some((x) => x.startsWith("Mingstreet forecast")), "unproven forecast counted as zero");
assert.ok(V.reasons_for.some((x) => x.startsWith("Valuation lab")));

// --- your view raises the value --------------------------------------------------------------------
{
  const v = evaluatePosition({ ...base, view: { price: 340, date: "2027-01-08" } });
  const mine = v.expected_value.views.find((x) => x.view === "your view");
  assert.ok(mine && mine.to_expiry.expected_value_usd > v.expected_value.views[0].to_expiry.expected_value_usd, "a bullish view raises the expected value");
  assert.equal(v.expected_value.decision.view, "your view");
}
// --- caller grid --------------------------------------------------------------------------------
{
  const v = evaluatePosition({ ...base, prices: [310, 320], dates: ["2026-12-20"] });
  assert.deepEqual(v.scenarios.stock_prices, [299.98, 310, 320]);
  assert.deepEqual(v.scenarios.rows.map((x) => x.date), ["2026-12-02", "2026-12-18", "2027-01-15"], "a Sunday steps back to Friday");
}
// --- stop already hit -------------------------------------------------------------------------------
{
  const v = evaluatePosition({ ...base, cost: 20 });
  assert.equal(v.exit_plan.stop.hit, true);
  assert.ok(v.warnings.some((w) => w.startsWith("STOP_HIT")));
  assert.ok(v.verdict.reasons_against.some((x) => x.startsWith("Stop")));
}
// --- no quote: modeled -------------------------------------------------------------------------------
{
  const v = evaluatePosition({ ...base, quote: { ...base.quote, row: null } });
  assert.ok(v.warnings.some((w) => w.startsWith("MODELED_MARK")) && v.position.option.mid > 0);
}
// --- a put ------------------------------------------------------------------------------------------
{
  const row = rowOf("put", 280, "2027-01-15");
  const v = evaluatePosition({ ...base, kind: "put", strike: 280, cost: 6, quote: { ...base.quote, row } });
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(v)));
  assert.equal(v.odds.breakeven_at_expiry_on_your_cost, 274);
  assert.ok(v.greeks.position.share_equivalent < 0);
  assert.ok(v.exit_plan.profit_target.stock_price_today < spot && v.exit_plan.stop.stock_price_today > spot);
  assert.ok(v.verdict.reasons_for.some((x) => x.startsWith("Price trend")), "a downtrend helps a put");
  for (const r2 of v.scenarios.rows) for (let i = 1; i < r2.option.length; i++) assert.ok(r2.option[i] <= r2.option[i - 1], "put value falls as the stock rises");
}
// A put bought at or over its strike can never finish past its breakeven.
{
  const row = rowOf("put", 280, "2027-01-15");
  const v = evaluatePosition({ ...base, kind: "put", strike: 280, cost: 280, quote: { ...base.quote, row } });
  assert.equal(v.odds.chance_past_your_breakeven_at_expiry_pct, 0);
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(v)));
}
// --- shares ----------------------------------------------------------------------------------------------
{
  const v = evaluatePosition({ ...base, kind: "shares", strike: null, expiry: null, qty: 200, cost: 280, quote: { spot, spotFrom: "test", bid: 299.9 } });
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(v)));
  assert.equal(v.position.pnl_usd, Math.round((spot - 280) * 200));
  const ids2 = v.alternatives.map((a) => a.id);
  for (const id of ["sell", "trim", "covered_call", "protective_put", "collar"]) assert.ok(ids2.includes(id), `shares alternative ${id}`);
  assert.ok(v.exit_plan.stop.stock_price < spot && v.exit_plan.profit_target.stock_price > spot);
  assert.ok(!v.verdict.reasons_against.some((x) => /^Stop/.test(x)) && !v.warnings.some((w) => /STOP_HIT/.test(w)), "a gain is not at its stop");
  // 10% under cost is past the 8% shares stop: the stop counts.
  const down = evaluatePosition({ ...base, kind: "shares", strike: null, expiry: null, qty: 200, cost: spot / 0.9, quote: { spot, spotFrom: "test", bid: spot - 0.1 } });
  assert.ok(down.warnings.some((w) => /STOP_HIT/.test(w)) && down.verdict.reasons_against.some((x) => /^Stop/.test(x)), "shares past the stop on cost warn and count");
}
// --- loop helpers -----------------------------------------------------------------------------------------
{
  const ledger = { keys: ["d", "et", "s", "side", "p10", "em10", "im10", "pn"], rows: [["2026-12-01", "11:07", "GOOGL", "call", 40, -2, 7, 50], ["2026-12-01", "15:37", "GOOGL", "put", 60, 3, 7, 51], ["2026-12-01", "15:37", "META", "call", 50, 1, 7, 9]] };
  const lr = loopRowFor(ledger, "GOOGL");
  assert.deepEqual([lr.move10, lr.pUp10, lr.at], [-3, 40, "15:37"], "a put-side row turns into stock terms");
  assert.equal(loopRowFor(ledger, "AMD"), null);
  assert.equal(loopCheckOf({ scorecard: { honesty: { p10: { n: 311, skill: 0 } }, direction: { all: { y10: { hit: 43.1 } } } } }).proven, false);
  assert.equal(loopCheckOf({ scorecard: { honesty: { p10: { n: 311, skill: 0.04 } }, direction: { all: { y10: { hit: 54 } } } } }).proven, true);
}
// --- points and verdict ---------------------------------------------------------------------------------
{
  const pts = signalPoints(1, { grade: { side: "call", total: 8, conviction: 8 } });
  assert.equal(pts[0].points, 2);
  assert.equal(signalPoints(-1, { grade: { side: "call", total: 5, conviction: 5 } })[0].points, -1);
  assert.equal(verdictOf({ points: [{ points: 2 }], qty: 2, kind: "call" }).verdict, "hold");
  assert.equal(verdictOf({ points: [{ points: 2 }], qty: 2, kind: "call", stopHit: true }).verdict, "trim");
  assert.equal(verdictOf({ points: [{ points: -1 }, { points: -1 }], qty: 2, kind: "call" }).verdict, "exit");
  assert.equal(verdictOf({ points: [{ points: 5 }], qty: 2, kind: "call", expiringSoon: true }).verdict, "exit");
}
// --- the swing forecast (2026-12-23) ------------------------------------------------------------------
{
  const bars = chain.priceSeries.c.map((c) => ({ c })), today = "2026-12-02", own = pathVolOf(bars).sigma;
  const f = (over = {}, sessions = 15) => swingForecast({ chain: { ...chain, ...over }, bars, today, sessions });
  // Option price first, as quoted.
  assert.deepEqual([f().source, f().sigma, f().asOf], ["iv30", 0.351, "2026-12-01"], "the 30-day reading, unscaled");
  assert.ok(Math.abs(own - 0.351) > 0.05, "the fixture's own swings are not the option's");
  // The 90-day reading caps a long window only, and only when it is lower.
  assert.equal(f({}, 63).source, "iv30", "a normal curve keeps the 30-day");
  const inv = { ivRank: { ...chain.ivRank, iv: 0.6 }, ivSurface: { termSlope: -0.15, asOf: "2026-12-01" } };
  assert.deepEqual([f(inv, 63).source, f(inv, 63).sigma], ["iv90", 0.45], "after a shock a long hold uses the 90-day");
  assert.equal(f(inv, SWING.longSessions).source, "iv30", "a short one does not");
  assert.equal(f({ ...inv, ivSurface: { termSlope: -0.15, asOf: "2026-11-27" } }, 63).source, "iv30", "a 90-day reading from another day is not mixed in");
  assert.equal(f({ ...inv, ivSurface: { termSlope: -0.5, asOf: "2026-12-01" } }, 63).source, "iv30", "a broken 90-day sample is ignored");
  // Stale, missing or impossible readings fall back to the stock's own swings.
  for (const [ivRank, why] of [[{ ...chain.ivRank, asOf: "2026-11-26" }, "six days old"], [{ ...chain.ivRank, asOf: "2026-12-03" }, "from the future"], [{ ...chain.ivRank, asOf: null }, "undated"], [{ ...chain.ivRank, iv: 9 }, "impossible"], [null, "missing"]])
    assert.deepEqual([f({ ivRank }).source, f({ ivRank }).sigma], ["recent", own], `an option reading ${why} is not used`);
  assert.equal(f({ ivRank: { ...chain.ivRank, asOf: "2026-11-27" } }).source, "iv30", "the reading before a long weekend still counts");
  // The fallback sets a report day apart when one is due inside the window.
  const noIv = (next, lr = chain.earningsHx.longRun) => ({ ivRank: null, earningsHx: { next, longRun: lr } });
  const due = f(noIv({ date: "2026-12-08", session: "PM" }), 10);
  assert.equal(due.source, "report");
  assert.ok(Math.abs(due.sigma - Math.sqrt((9 * own * own + 0.0484 ** 2 * (Math.PI / 2) * 252) / 10)) < 0.001, "nine ordinary days and one report day");
  assert.ok(Math.abs(blendReportDays(0.3, reportDayVariance(0.05), 0, 21) - 0.3) < 1e-12, "no report, no change");
  assert.equal(f(noIv({ date: "2026-12-16", session: "AM" }), 10).source, "report", "a report before the open on the last session is inside");
  assert.equal(f(noIv({ date: "2026-12-16", session: "PM" }), 10).source, "recent", "after the close on the last session it is outside");
  assert.equal(f(noIv({ date: "2026-12-02", session: "AM" }), 10).source, "recent", "this morning's report has already moved the stock");
  assert.equal(f(noIv({ date: "2026-12-02", session: "PM" }), 10).source, "report", "tonight's has not");
  assert.equal(f(noIv({ date: "2026-12-08", session: "PM" }, { n: 3, avgAbsMovePct: 0.05 }), 10).source, "recent", "three past reports are too few");
  assert.ok(f(noIv({ date: "2026-12-08", session: "PM" }), 140).sigma > f(noIv({ date: "2026-12-08", session: "PM" }), 60).sigma - 0.02, "a long window counts the later reports too");
  assert.equal(swingForecast({ chain: {}, bars: [], today, fallbackIv: 0.4 }).source, "option-iv");
  assert.equal(swingForecast({ chain: {}, bars: [], today }), null);
  // One contract keeps its own gap to the at-the-money IV at its expiry.
  const curve = f({ ivSurface: { termSlope: 0.02, asOf: "2026-12-01" } }), plain = f();
  assert.equal(contractSwing(plain, 0.3514, 30), 0.351, "an at-the-money option moves at the forecast");
  assert.ok(Math.abs(contractSwing(plain, 0.335, 44) - 0.335) < 0.001 && Math.abs(contractSwing(plain, 0.38, 44) - 0.38) < 0.001, "a strike's own discount or premium is kept, not read as an edge");
  assert.ok(contractSwing(curve, 0.3714, 90) < 0.352 && contractSwing(curve, 0.3714, 90) > 0.35, "a 90-day option at the 90-day IV moves at the 30-day forecast");
  assert.ok(contractSwing(curve, 0.36, 60) < 0.36 && contractSwing(curve, 0.36, 60) > 0.34, "between the two readings the at-the-money IV is interpolated");
  assert.equal(contractSwing(plain, 3, 30), 0.702, "a broken contract IV cannot run away");
  assert.equal(contractSwing(f({ ivRank: null }), 0.335, 44), own, "with no option reading the forecast is used as it is");
  assert.equal(contractSwing(null, 0.3, 30), null);
  // In the check: the switch moves only the stock's path.
  const on = evaluatePosition(base), off = evaluatePosition({ ...base, ivForecast: false });
  assert.deepEqual([on.version, off.version], [2, 1]);
  assert.equal(on.expected_value.swing_forecast.with_plan.vol_pct, 35.1);
  assert.equal(on.expected_value.swing_forecast.last_20_60_sessions_pct, Math.round(own * 1000) / 10);
  assert.equal(off.expected_value.swing_forecast, undefined, "off reads as before");
  assert.match(off.expected_value.views[0].from, /20- and 60-session realized volatility/);
  assert.match(on.expected_value.views[0].from, /30-day at-the-money options priced in on 2026-12-01/);
  assert.notEqual(on.expected_value.views[0].with_plan.expected_value_usd, off.expected_value.views[0].with_plan.expected_value_usd);
  for (const k of ["position", "greeks", "odds", "scenarios", "exit_plan", "alternatives", "context"]) assert.deepEqual(on[k], off[k], `${k} does not change`);
  assert.equal(on.expected_value.swing_forecast.with_plan.used_for_this_option_pct, on.position.option.iv_pct, "the $325 call keeps its own IV here");
  // No edge and no IV drift: holding is worth about the mark, for a call over
  // the price (IV under at the money) and a put under it (IV over) alike.
  for (const [kind, strike] of [["call", 325], ["call", 300], ["put", 275]]) {
    const row = rowOf(kind, strike, "2027-01-15"), still = { ...chain, ivRank: { ...chain.ivRank, mean: chain.ivRank.iv } };
    const e = evaluatePosition({ ...base, kind, strike, cost: (row.a + row.b) / 2, chain: still, quote: { ...base.quote, row } }).expected_value;
    assert.ok(Math.abs(e.views[0].to_expiry.expected_value_usd / e.mark_usd - 1) < 0.07, `no edge is worth about the mark ($${strike} ${kind}: ${e.views[0].to_expiry.expected_value_usd} against ${e.mark_usd})`);
  }
  // Shares: the same forecast behind the ranges.
  const sh = { ...base, kind: "shares", strike: null, expiry: null, qty: 100, cost: 280, quote: { spot, spotFrom: "test", bid: 299.9 } };
  assert.match(evaluatePosition(sh).greeks.note, /30-day at-the-money options/);
  assert.match(evaluatePosition({ ...sh, ivForecast: false }).greeks.note, /at-the-money IV/);
  assert.match(evaluatePosition({ ...sh, chain: {} }).greeks.note, /no option or price history/);
  // The entry check and the stamps keep their own method: the shared module
  // never reads the swing forecast.
  assert.ok(!/swing-forecast/.test(readFileSync(new URL("../lib/trade-pop.mjs", import.meta.url), "utf8")) && !/swing-forecast|swingForecast/.test(readFileSync(new URL("../lib/engines/index.mjs", import.meta.url), "utf8")) && !/swing-forecast|swingForecast/.test(readFileSync(new URL("./build.mjs", import.meta.url), "utf8")), "the engines, Top Picks and the build do not read it");
  assert.ok(typeof engineTradePop === "function" && typeof picksTradePop === "function");
}

console.log(`position-eval-smoke: ok (${ms} ms for the GOOGL evaluation)`);
