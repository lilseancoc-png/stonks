#!/usr/bin/env node
// Technical analysis pack (lib/technical-analysis.mjs, 2026-12-04): known
// answers for the indicators, a no-look-ahead check (every value at bar i is
// the same whether or not later bars exist), the chart read's shape, and the
// two engine paper trials (ENGINES_TRIAL_FIB_PULLBACK / _CHANNEL_LOW). No network.
import assert from "node:assert/strict";
import { taArrays, taFeatAt, taSnapshot, FIB_RATIOS } from "../lib/technical-analysis.mjs";
import fs from "node:fs";
import { engineSwitches, engineSpecs, ENGINE_TRIALS, TA } from "../lib/engines/config.mjs";
import { precompute, featAt } from "../lib/engines/features.mjs";

let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// A seeded random walk with volume, as columns.
function walk(n, seed = 7, drift = 0.0005) {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const t = [], o = [], h = [], l = [], c = [], v = [];
  let p = 100;
  const d0 = Date.UTC(2020, 0, 1);
  for (let i = 0; i < n; i++) {
    const op = p, ch = drift + (rnd() - 0.5) * 0.04, cl = op * (1 + ch);
    t.push(new Date(d0 + i * 86400000).toISOString().slice(0, 10));
    o.push(op); c.push(cl); h.push(Math.max(op, cl) * (1 + rnd() * 0.01)); l.push(Math.min(op, cl) * (1 - rnd() * 0.01));
    v.push(1e6 * (0.5 + rnd())); p = cl;
  }
  return { t, o, h, l, c, v };
}

ok("regression: a straight exponential line has slope = daily growth and R² = 1", () => {
  const n = 160, g = 0.004, c = Array.from({ length: n }, (_, i) => 50 * Math.exp(g * i));
  const S = { t: c.map((_, i) => String(i)), o: c, h: c.map((x) => x * 1.001), l: c.map((x) => x * 0.999), c, v: c.map(() => 1000) };
  const T = taArrays(S);
  near(T.reg50.slope[n - 1], g, 1e-9, "slope50");
  near(T.reg100.slope[n - 1], g, 1e-9, "slope100");
  near(T.reg100.fit[n - 1], c[n - 1], 1e-6, "fit");
  assert.ok(T.reg100.r2[n - 1] > 0.999999, "r2");
  assert.equal(T.reg100.slope[98], null, "no value before 100 bars");
});

ok("OBV adds volume on up closes and takes it away on down closes", () => {
  const c = [10, 11, 10.5, 10.5, 12], v = [100, 200, 300, 400, 500];
  const S = { t: c.map(String), o: c, h: c, l: c, c, v };
  const T = taArrays(S);
  assert.deepEqual(T.obv, [0, 200, -100, -100, 400]);
});

ok("ADX is high in a steady trend and +DI leads", () => {
  const n = 120, c = Array.from({ length: n }, (_, i) => 100 + i);
  const S = { t: c.map(String), o: c.map((x) => x - 0.5), h: c.map((x) => x + 0.5), l: c.map((x) => x - 1), c, v: c.map(() => 1e5) };
  const T = taArrays(S);
  assert.ok(T.adx[n - 1] > 50, `adx ${T.adx[n - 1]}`);
  assert.ok(T.pdi[n - 1] > T.mdi[n - 1]);
  assert.equal(T.st[n - 1], 1, "supertrend up");
  assert.ok(T.cmf20[n - 1] > 0.3, "closes near the highs = money flowing in");
});

ok("no look-ahead: every array at bar i is the same with later bars removed", () => {
  const S = walk(420, 11);
  const full = taArrays(S);
  for (const cut of [130, 211, 333]) {
    const P = Object.fromEntries(Object.entries(S).map(([k, a]) => [k, a.slice(0, cut)]));
    const part = taArrays(P);
    const i = cut - 1;
    const flat = (T) => ({
      ...Object.fromEntries(Object.entries(T).filter(([, a]) => Array.isArray(a)).map(([k, a]) => [k, a[i]])),
      r50z: T.reg50.z[i], r100z: T.reg100.z[i], r100s: T.reg100.slope[i],
    });
    const a = flat(full), b = flat(part);
    for (const k of Object.keys(b)) {
      if (typeof b[k] === "number") near(a[k], b[k], 1e-9 * Math.max(1, Math.abs(b[k])), `${k} at ${cut}`);
      else assert.equal(a[k], b[k], `${k} at ${cut}`);
    }
  }
});

ok("Fibonacci: the up leg, its retracement and the levels agree", () => {
  // Rise 100 -> 140 over 40 bars, then fall back to 125.
  const up = Array.from({ length: 80 }, (_, i) => 100 + (i < 40 ? 0 : (i - 40)));
  const c = [...up, ...Array.from({ length: 15 }, (_, i) => 139 - i)];
  const S = { t: c.map((_, i) => `2024-01-${String((i % 28) + 1).padStart(2, "0")}`), o: c, h: c.map((x) => x + 0.2), l: c.map((x) => x - 0.2), c, v: c.map(() => 1e5) };
  const T = taArrays(S), i = c.length - 1;
  const F = taFeatAt(T, i, c[i], T.atr14[i]);
  assert.ok(F.legHi >= 139 && F.legLo <= 100, `leg ${F.legLo}-${F.legHi}`);
  near(F.fibRet, (F.legHi - c[i]) / (F.legHi - F.legLo), 1e-12, "fibRet");
  const snap = taSnapshot(S);
  assert.equal(snap.levels.fib.leg, "up");
  assert.deepEqual(snap.levels.fib.levels.map((x) => x.pct), FIB_RATIOS.map((k) => String(Math.round(k * 1000) / 10)));
  near(snap.levels.fib.levels.find((x) => x.pct === "50").price, (F.legHi + F.legLo) / 2, 0.01, "50% level");
});

ok("chart read: shape, zones on the right side of the price, one-line read", () => {
  const S = walk(300, 3);
  const snap = taSnapshot(S);
  assert.equal(snap.v, 1);
  assert.equal(snap.trend.of, snap.trend.votes.length);
  assert.ok(snap.trend.votes.length >= 6);
  for (const z of snap.levels.support) assert.ok(z.price < snap.close, "support under the price");
  for (const z of snap.levels.resistance) assert.ok(z.price > snap.close, "resistance over the price");
  assert.ok(snap.read.length > 20 && !snap.read.includes("undefined") && !snap.read.includes("NaN"), snap.read);
  assert.ok(JSON.stringify(snap).length < 6000, "compact");
  assert.equal(taSnapshot(walk(40)), null, "needs 60 bars");
});

ok("chart read: no volume reads as no volume, never as OBV falling (2026-12-20 math check)", () => {
  const S = walk(300, 3);
  const withVol = taSnapshot(S);
  assert.ok(/OBV (rising|falling)/.test(withVol.read), withVol.read);
  const noVol = taSnapshot({ ...S, v: S.v.map(() => null) });
  assert.ok(!/OBV/.test(noVol.read) && /no volume data/.test(noVol.read), noVol.read);
  assert.equal(noVol.volume.obvRising, null);
  assert.equal(noVol.volume.score, 0);
});

ok("features: featAt carries the TA fields the engines read", () => {
  const S = walk(400, 5);
  const bars = S.t.map((t, i) => ({ t, o: S.o[i], h: S.h[i], l: S.l[i], c: S.c[i], v: S.v[i] }));
  const P = precompute(bars);
  const f = featAt(P, 399);
  for (const k of ["adx", "cmf20", "obvUp", "obvNewHigh", "reg100Slope", "reg100R2", "reg100Z", "reg100Fit", "legAtr", "fibRet", "fibRetLow3", "structure"]) assert.ok(k in f, k);
});

ok("paper trials: each switch retires its setup; on by default; the rules note both", () => {
  const on = engineSwitches({}).trials;
  assert.equal(on.fibPullback, true); assert.equal(on.channelLow, true);
  const off = engineSwitches({ ENGINES_TRIAL_FIB_PULLBACK: "0", ENGINES_TRIAL_CHANNEL_LOW: "0" }).trials;
  assert.equal(off.fibPullback, false); assert.equal(off.channelLow, false);
  assert.equal(engineSwitches({ ENGINES_SHARES: "0" }).trials.fibPullback, false, "a share trial is off with share trades off");
  const t = ENGINE_TRIALS.filter((x) => x.layer === "ta").map((x) => x.env).sort();
  assert.deepEqual(t, ["ENGINES_TRIAL_CHANNEL_LOW", "ENGINES_TRIAL_FIB_PULLBACK"]);
  const S = engineSpecs();
  assert.equal(S.technicals.setups["fib-pullback"].trial, true);
  assert.equal(S.reversion.setups["channel-low"].trial, true);
  // The entry EV gate (rules step 19, 2026-12-04) sits on top of the trials.
  // The storyline pack (step 22, 2026-12-22) on top of that.
  const preStory = (r) => (/\|story:[^|]*$/.test(r?.key || "") ? r.before : r);
  const preEv = (r) => { const x = preStory(r); return /\|ev:[^|]*$/.test(x?.key || "") ? x.before : x; };
  assert.match(preEv(S.technicals.rules).key, /\|trials6:fibPullback$/);
  assert.match(preEv(S.reversion.rules).key, /\|trials6:channelLow$/);
  assert.ok(!/FIB_BENCH|CHL_BENCH/.test(preEv(S.technicals.rules).note + preEv(S.reversion.rules).note), "bench placeholders filled");
  const S0 = engineSpecs(undefined, { fibPullback: false, channelLow: false });
  assert.equal(S0.technicals.setups["fib-pullback"].retired, true);
  assert.equal(S0.reversion.setups["channel-low"].retired, true);
  assert.equal(S0.technicals.rules.n, S.technicals.rules.n - 1, "switched off = the rules underneath");
  assert.ok(Object.isFrozen(TA));
});

ok("signals: the trials come out of their setups beside the engine's own, never through bestPerSymbol", () => {
  const src = fs.readFileSync(new URL("../lib/engines/signals.mjs", import.meta.url), "utf8");
  assert.match(src, /trial\.push\(cand\("technicals", view, "call", "fib-pullback"/);
  assert.match(src, /trial\.push\(cand\("reversion", view, "call", "channel-low"/);
  assert.match(src, /return \[\.\.\.bestPerSymbol\(out, ctx\), \.\.\.trial\];/);
});

console.log(`\n${passed} technical-analysis checks passed`);
