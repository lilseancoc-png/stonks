// Smoke test for the ML ranker (lib/ml-ranker.mjs, ML roadmap R2).
//   node scripts/ml-ranker-smoke.mjs
// 1. The model file loads and names the same 39 features as the code.
// 2. Golden days: the trainer's own predictions for the Mingstreet names on
//    three dates, re-ranked and re-scored here, must match (inputs + trees).
// 3. Golden bars: features recomputed here from raw bars must match the
//    training set's row for that stock and date (feature code parity).
// 4. completedBars drops a bar still forming; mlRankRows skips ETFs, short
//    histories and names off SPY's last session, and needs 10 names.
// 5. addMlRankToShadow appends `mlr` without disturbing the other keys.
import assert from "node:assert/strict";
import {
  ML_FEATURES, ML_RANKER_KEYS, loadMlModel, mlScore, rankCrossSection, mlFeaturesAt, barColumns,
  completedBars, mlRankRows, addMlRankToShadow, mlRankerEnabled, ML_MIN_BARS,
} from "../lib/ml-ranker.mjs";

let n = 0;
const ok = (msg) => { n += 1; console.log(`ok ${n} ${msg}`); };

const model = loadMlModel();
assert.ok(model, "model file loads");
assert.deepEqual(model.features, [...ML_FEATURES]);
assert.ok(model.trees.length > 0 && model.golden.length >= 3);
ok(`model loads: ${model.trees.length} trees, ${model.features.length} features, walk-forward IC ${model.walkForward.ic}`);

let worst = 0;
for (const g of model.golden) {
  const rows = g.x.map((r) => r.map((v) => (v == null ? NaN : v)));
  const ranked = rankCrossSection(rows);
  ranked.forEach((r, i) => {
    const s = mlScore(model, r);
    worst = Math.max(worst, Math.abs(s - g.p[i]));
  });
}
assert.ok(worst < 1e-7, `golden predictions differ by ${worst}`);
ok(`golden days match the trainer (${model.golden.map((g) => `${g.date} ${g.syms.length} names`).join(", ")}; worst gap ${worst.toExponential(1)})`);

const toBars = (rows) => rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
let worstF = 0;
for (const gb of model.goldenBars || []) {
  const x = mlFeaturesAt(barColumns(toBars(gb.bars)), barColumns(toBars(gb.spy)));
  x.forEach((v, k) => {
    const want = gb.x[k];
    if (want == null) { assert.ok(Number.isNaN(v), `${gb.sym} ${ML_FEATURES[k]} should be missing`); return; }
    const gap = Math.abs(v - want) / Math.max(1, Math.abs(want));
    worstF = Math.max(worstF, gap);
    assert.ok(gap < 1e-5, `${gb.sym} ${gb.date} ${ML_FEATURES[k]}: ${v} vs ${want}`);
  });
}
assert.ok((model.goldenBars || []).length >= 1, "golden bars present");
ok(`features from raw bars match the training set (${model.goldenBars.map((g) => `${g.sym} ${g.date}`).join(", ")}; worst relative gap ${worstF.toExponential(1)})`);

// Synthetic bars: a slow uptrend with a wiggle.
const mk = (n, drift, phase = 0, start = "2024-01-01") => {
  const out = [];
  const d0 = Date.parse(`${start}T00:00:00Z`);
  let day = 0;
  for (let i = 0; i < n; i += 1) {
    let t;
    do { t = new Date(d0 + day * 86400000); day += 1; } while (t.getUTCDay() === 0 || t.getUTCDay() === 6);
    const c = 100 * Math.exp(drift * i + 0.02 * Math.sin(i / 3 + phase));
    out.push({ t: t.toISOString().slice(0, 10), o: c * 0.998, h: c * 1.01, l: c * 0.99, c, v: 1e6 + 1000 * ((i * 7 + phase * 13) % 50) });
  }
  return out;
};
const spy = mk(400, 0.0004);
const x = mlFeaturesAt(barColumns(spy), barColumns(spy));
const c = spy.map((b) => b.c), e = c.length - 1;
assert.ok(Math.abs(x[ML_FEATURES.indexOf("ret5")] - (c[e] / c[e - 5] - 1)) < 1e-12);
assert.ok(Math.abs(x[ML_FEATURES.indexOf("gap")] - (spy[e].o / c[e - 1] - 1)) < 1e-12);
assert.ok(Math.abs(x[ML_FEATURES.indexOf("idio_ret5")]) < 1e-12, "SPY against itself has no idiosyncratic return");
assert.equal(completedBars(spy, spy[e].t).length, spy.length - 1);
assert.equal(completedBars(spy, null).length, spy.length);
ok("hand-checked features and the live-bar drop");

const chains = { SPY: { _patternBars: spy } };
for (let k = 0; k < 12; k += 1) chains[`S${k}`] = { _patternBars: mk(400, 0.0002 * k - 0.001, k) };
chains.FUND = { _patternBars: mk(400, 0.0003, 99) };
chains.SHORT = { _patternBars: mk(ML_MIN_BARS - 1, 0.0003, 5) };
chains.STALE = { _patternBars: mk(400, 0.0003, 7).slice(0, -1) };
const rows = mlRankRows(chains, { isEtf: (s) => s === "FUND", model });
assert.equal(Object.keys(rows).length, 12, Object.keys(rows).join(","));
assert.ok(!rows.FUND && !rows.SHORT && !rows.STALE && !rows.SPY);
for (const r of Object.values(rows)) assert.ok(Number.isFinite(r.mlr));
const few = mlRankRows({ SPY: chains.SPY, S1: chains.S1, S2: chains.S2 }, { model });
assert.deepEqual(few, {});
assert.deepEqual(mlRankRows(chains, { model: null }), {});
ok(`mlRankRows scores 12 stocks, skips the fund, the short history and the stale name, needs 10 names (e.g. S0 ${rows.S0.mlr}, S11 ${rows.S11.mlr})`);

const shadow = { v: 9, keys: ["r21", "im21"], rows: { S0: [1.5, 2], OTHER: [3, null] } };
addMlRankToShadow(shadow, { S0: { mlr: 1.234 }, NEW: { mlr: -2 } });
assert.deepEqual(shadow.keys, ["r21", "im21", ...ML_RANKER_KEYS]);
assert.deepEqual(shadow.rows.S0, [1.5, 2, 1.234]);
assert.deepEqual(shadow.rows.OTHER, [3, null, null]);
assert.deepEqual(shadow.rows.NEW, [null, null, -2]);
assert.equal(shadow.ml, 1);
ok("addMlRankToShadow appends mlr in place");

assert.equal(mlRankerEnabled({}), true);
assert.equal(mlRankerEnabled({ ML_RANKER: "0" }), false);
assert.equal(mlRankerEnabled({ ML_RANKER: "1" }), true);
ok("ML_RANKER=0 turns it off");

console.log(`ml-ranker-smoke: ${n} checks passed`);
