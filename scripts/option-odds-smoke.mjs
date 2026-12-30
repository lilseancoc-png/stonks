#!/usr/bin/env node
// Odds from option prices (look-ahead fix 6, 2026-12-22): against worlds whose
// true odds are known.  Offline.  node scripts/option-odds-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ncdf } from "../lib/greeks.mjs";
import { expiryCurve, oddsCurves, shownCurves, priceOdds, keyLevels, optionOdds, eventMove, optionOddsOn } from "../lib/option-odds.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const close = (a, b, tol, msg) => assert.ok(a != null && Math.abs(a - b) <= tol, `${msg || ""} got ${a}, want ${b} ± ${tol}`);

const NOW = Date.UTC(2026, 11, 22, 19, 0, 0) / 1000, R = 0.04, YEAR = 365.25 * 86400;
const sec = (d) => Date.parse(d + "T00:00:00Z") / 1000;
const Tof = (d) => (Date.parse(d + "T21:00:00Z") / 1000 - NOW) / YEAR;
// A world is a mix of lognormals on forwards that average to the forward.
const put = (mix, K, T) => mix.reduce((a, m) => { const sd = m.v * Math.sqrt(T), d1 = (Math.log(m.F / K) + sd * sd / 2) / sd; return a + m.w * (K * ncdf(-(d1 - sd)) - m.F * ncdf(-d1)); }, 0);
const below = (mix, K, T) => mix.reduce((a, m) => { const sd = m.v * Math.sqrt(T); return a + m.w * ncdf(-((Math.log(m.F / K) - sd * sd / 2) / sd)); }, 0);
const q = (x) => Math.round(x * 100) / 100;
function chainOf(mix, T, strikes, { spread = 0.02 } = {}) {
  const F = mix.reduce((a, m) => a + m.w * m.F, 0), D = Math.exp(-R * T);
  const row = (K, p) => ({ s: K, b: Math.max(0, q(p * (1 - spread) - 0.005)), a: q(p * (1 + spread) + 0.005), l: q(p), iv: 0.5, oi: 10, v: 1 });
  return { c: strikes.map((K) => row(K, D * (put(mix, K, T) + F - K))), p: strikes.map((K) => row(K, D * put(mix, K, T))) };
}
const ks = (a, b, step) => { const o = []; for (let k = a; k <= b; k += step) o.push(k); return o; };
const flat = (S, v, T) => [{ w: 1, F: S * Math.exp(R * T), v }];
// 15% of a crash of about a third, the rest a little higher.
const crash = (S, T) => { const F = S * Math.exp(R * T); return [{ w: 0.15, F: F * 0.65, v: 0.5 }, { w: 0.85, F: (F - 0.15 * F * 0.65) / 0.85, v: 0.4 }]; };

test("a plain lognormal world: the odds come back within a point", () => {
  const d = "2027-04-16", T = Tof(d), mix = flat(127.5, 0.55, T);
  const c = expiryCurve(chainOf(mix, T, ks(50, 260, 5)), { spot: 127.5, expSec: sec(d), nowSec: NOW, r: R });
  assert.equal(c.date, d); assert.equal(c.days, 115);
  close(c.atm, 0.55, 0.005, "volatility");
  for (const K of [80, 100, 120, 140, 175, 200]) close(c.below(K), below(mix, K, T), 0.01, `below ${K}`);
  close(c.at(0.5), 127.5 * Math.exp((R - 0.55 ** 2 / 2) * T), 1.5, "middle");
});

test("a world with a crash in it: the fat left tail is read, not smoothed away", () => {
  const d = "2027-04-16", T = Tof(d), mix = crash(127.5, T);
  const c = expiryCurve(chainOf(mix, T, ks(40, 260, 5)), { spot: 127.5, expSec: sec(d), nowSec: NOW, r: R });
  for (const K of [70, 85, 100, 120, 140, 175]) close(c.below(K), below(mix, K, T), 0.02, `below ${K}`);
});

test("bad quotes bend nothing: an off-market strike, one-sided and crossed rows are left out", () => {
  const d = "2027-01-15", T = Tof(d), mix = flat(100, 0.4, T), chain = chainOf(mix, T, ks(70, 140, 2.5));
  chain.p.find((x) => x.s === 90).b *= 3; chain.p.find((x) => x.s === 90).a *= 3;
  chain.c.find((x) => x.s === 110).b = 0;
  chain.c.find((x) => x.s === 115).a = 0.01;
  const c = expiryCurve(chain, { spot: 100, expSec: sec(d), nowSec: NOW, r: R });
  for (const K of [85, 90, 95, 105, 115]) close(c.below(K), below(mix, K, T), 0.03, `below ${K}`);
  let last = -1;
  for (let K = 71; K < 139; K++) { const p = c.below(K); if (p == null) continue; assert.ok(p >= last - 1e-9, `the chance never falls as the price rises (${K})`); last = p; }
});

test("too little to read is null, and a price outside the quoted strikes is not guessed", () => {
  const d = "2027-01-15", T = Tof(d), mix = flat(100, 0.4, T);
  assert.equal(expiryCurve(chainOf(mix, T, [95, 100, 105]), { spot: 100, expSec: sec(d), nowSec: NOW, r: R }), null, "three strikes");
  assert.equal(expiryCurve(null, { spot: 100, expSec: sec(d), nowSec: NOW }), null);
  assert.equal(expiryCurve(chainOf(mix, T, ks(80, 120, 5)), { spot: 100, expSec: sec("2026-12-18"), nowSec: NOW }), null, "expired");
  const c = expiryCurve(chainOf(mix, T, ks(80, 120, 2.5)), { spot: 100, expSec: sec(d), nowSec: NOW, r: R });
  assert.equal(c.below(40), null); assert.equal(c.below(200), null);
  assert.equal(priceOdds(c, 40, 100), null);
  assert.deepEqual(oddsCurves({ spot: 0, chains: {} }), []);
  assert.equal(optionOdds({ spot: 100, chains: {} }, { nowSec: NOW }), null);
});

const dates = ["2026-12-24", "2026-12-31", "2027-01-08", "2027-01-15", "2027-01-22", "2027-02-19", "2027-03-19", "2027-06-18", "2027-12-17"];
const stock = () => {
  const S = 127.5, data = { spot: S, chains: {}, fundamentals: { targetLowPrice: 90, targetMeanPrice: 210, targetHighPrice: 300, fiftyTwoWeekLow: 118, fiftyTwoWeekHigh: 212 } };
  for (const d of dates) { const T = Tof(d); data.chains[sec(d)] = chainOf(flat(S, 0.5, T), T, ks(60, 320, 5), { spread: 0.01 }); }
  return data;
};

test("the block a stock carries: one expiry per horizon, levels past or touched, near-duplicates out", () => {
  const data = stock(), o = optionOdds(data, { nowSec: NOW, r: R });
  assert.deepEqual(o.expiries.map((e) => e.date), ["2027-01-22", "2027-03-19", "2027-06-18", "2027-12-17"]);
  const e = o.expiries[1], T = Tof(e.date);
  close(e.movePct, 0.5 * Math.sqrt(T) * 0.7979 * 100, 0.5, "average move");
  assert.ok(e.lo < e.mid && e.mid < e.hi);
  close(below(flat(127.5, 0.5, T), e.lo, T), 0.1, 0.01, "10% below the low end");
  close(below(flat(127.5, 0.5, T), e.hi, T), 0.9, 0.01, "90% below the high end");
  assert.deepEqual(o.levels.map((l) => l.id), ["target-low", "low-52w", "target-mean", "target-high"], "212 is within a percent of 210: one line");
  const low = o.levels[0], hi = o.levels[2];
  assert.equal(low.side, "below"); assert.equal(hi.side, "above");
  close(low.odds[3].past, below(flat(127.5, 0.5, Tof("2027-12-17")), 90, Tof("2027-12-17")), 0.015, "below 90 by December");
  assert.equal(low.odds[3].touch, Math.min(1, Math.round(200 * low.odds[3].past) / 100));
  assert.ok(o.levels.every((l) => l.odds.length === 4));
});

test("levels: sorted, today's price and repeats left out, extra ones join", () => {
  const l = keyLevels({ spot: 100, fundamentals: { targetMeanPrice: 100.4, targetLowPrice: 70, fiftyTwoWeekLow: 70.02, fiftyTwoWeekHigh: 130 } }, [{ id: "bear", label: "Bears' price", price: 55 }, { id: "x", label: "none", price: null }]);
  assert.deepEqual(l.map((x) => x.id), ["bear", "target-low", "high-52w"]);
});

test("a move priced for one event is read from the expiries around it", () => {
  const S = 100, data = { spot: S, chains: {} }, jump = 0.08;
  // 30% a year of ordinary movement plus one 8-point-deviation day on Jan 12.
  for (const d of dates) { const T = Tof(d), v = Math.sqrt((0.09 * T + (d >= "2027-01-12" ? jump * jump : 0)) / T); data.chains[sec(d)] = chainOf(flat(S, v, T), T, ks(60, 160, 1), { spread: 0.002 }); }
  const cs = oddsCurves(data, { nowSec: NOW, r: R });
  const m = eventMove(cs, "2027-01-12", { nowSec: NOW });
  assert.equal(m.through, "2027-01-15");
  close(m.eventPct, jump * 0.7979 * 100, 0.8, "the event's own average move");
  assert.ok(m.toDatePct > m.eventPct);
  assert.equal(eventMove(cs, "2027-01-20", { nowSec: NOW }).eventPct, null, "a quiet week has no event in it");
  assert.equal(eventMove(cs, "2027-05-05", { nowSec: NOW }).eventPct, null, "expiries three months apart can not single out a day");
  // An event at the bell or later on an expiry day is read from the next expiry.
  const close15 = cs.find((c) => c.date === "2027-01-15").closeSec, on15 = (atSec) => eventMove(cs, "2027-01-15", { nowSec: NOW, atSec }).through;
  assert.equal(on15(null), "2027-01-15"); assert.equal(on15(close15 - 3600), "2027-01-15"); assert.ok(on15(close15) > "2027-01-15"); assert.ok(on15(close15 + 1800) > "2027-01-15");
  assert.equal(eventMove(cs, "2028-05-05", { nowSec: NOW }), null); assert.equal(eventMove([], "2027-01-12"), null);
});

test("stock page: the options table and the prediction odds strip have their own places", () => {
  const page = readFileSync(new URL("./render/stock-page-js.mjs", import.meta.url), "utf8");
  for (const id of ["stp-odds", "stp-opt-odds"]) assert.equal(page.split(`id="${id}"`).length - 1, 1, id);
});

test("shown expiries: none twice, none within ten days", () => {
  const s = shownCurves([{ days: 3 }, { days: 9 }, { days: 24 }, { days: 60 }].map((c, i) => ({ ...c, closeSec: i })));
  assert.deepEqual(s.map((c) => c.days), [24, 60]);
  assert.equal(optionOddsOn({}), true); assert.equal(optionOddsOn({ OPTION_ODDS: "0" }), false);
});
console.log(`option-odds-smoke: ${passed} passed`);
