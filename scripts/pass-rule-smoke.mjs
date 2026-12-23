// The one pass rule (lib/pass-rule.mjs): random signals go through the real
// code of every test that uses it, and at most 1 in 20 may pass. Also: a
// verdict is given once, kept as it was, and a second try reads new days only.
//
// Everything here is made up and seeded, so a run always gives the same
// counts. Run by scripts/engines-smoke.mjs, so every pull request runs it.
import assert from "node:assert/strict";
import { PASS_RULE, parseVerdicts, recordVerdict, testOf } from "../lib/pass-rule.mjs";
import { buildShadowResearch, SHADOW_PASS } from "../lib/shadow-research.mjs";
import { measureGradeV2, gradeV2EvidenceTest, GRADE_V2_PASS } from "../lib/grade-v2.mjs";
import { measureNewsEvents } from "../lib/news-events.mjs";
import { measureStorylines } from "../lib/news-storylines.mjs";
import { inputEvidence } from "../lib/self-loop/tune.mjs";
import { judgeChallenger } from "../lib/self-loop/challengers.mjs";
import { judgeVariants, variantEnds } from "../lib/engines/variants.mjs";

let n = 0;
const ok = (name, fn) => { const note = fn(); n++; console.log(`  ✓ ${name}${note ? ` (${note})` : ""}`); };
const LIMIT = 1 / 20;
const atMost = (passed, of, what) => { assert.ok(of >= 100, `${what}: enough tries`); assert.ok(passed / of <= LIMIT, `${what}: ${passed} of ${of} random ones passed`); return `${passed} of ${of} passed`; };

// ---- made-up data in which nothing works -------------------------------------
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const gaussOf = (r) => () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
function weekdays(start, count) { const out = []; for (let t = Date.parse(`${start}T12:00:00Z`); out.length < count; t += 864e5) if (new Date(t).getUTCDay() % 6) out.push(new Date(t).toISOString().slice(0, 10)); return out; }
const D = weekdays("2026-01-05", 230);

ok("the book: one verdict a day, four at most, a pass ends it, only dated rows are read back", () => {
  assert.deepEqual({ ...PASS_RULE }, { watchT: 2.5, passT: 3, days: 126, fdr: 0.1, tests: 4, sizeSide: 200 });
  const book = {};
  assert.deepEqual(testOf(book, "a"), { n: 1, since: null, last: null, over: false });
  assert.ok(recordVerdict(book, "a", "2027-05-14", "fail", { t: 0.2 }));
  assert.equal(recordVerdict(book, "a", "2027-05-14", "pass"), null, "not twice on one day"); assert.equal(recordVerdict(book, "a", "2027-05-13", "pass"), null, "nor on an earlier one");
  assert.deepEqual([testOf(book, "a").n, testOf(book, "a").since, testOf(book, "a").over], [2, "2027-05-14", false]);
  for (const d of ["2027-11-12", "2028-05-15", "2028-11-14"]) assert.ok(recordVerdict(book, "a", d, "inconclusive"));
  assert.equal(testOf(book, "a").over, true); assert.equal(recordVerdict(book, "a", "2029-05-15", "pass"), null, "no fifth try");
  assert.ok(recordVerdict(book, "b", "2027-05-14", "pass")); assert.equal(recordVerdict(book, "b", "2027-11-12", "fail"), null, "a pass stands");
  assert.deepEqual(parseVerdicts(JSON.parse(JSON.stringify(book))), book);
  assert.deepEqual(parseVerdicts({ a: [{ on: "soon", verdict: "pass" }, { on: "2027-05-14" }], b: "x", c: [{ on: "2027-05-14", verdict: "fail" }] }), { c: [{ on: "2027-05-14", verdict: "fail" }] });
  assert.deepEqual([parseVerdicts(null), parseVerdicts([1]), parseVerdicts("x")], [{}, {}, {}]);
});

ok("shadow signals: random keys, judged on their day, without even the false-find check", () => {
  // 40 stocks with their own betas and sectors; a third of the keys are fresh
  // every day, a third change slowly, a third hardly change at all.
  const K = 60, keys = Array.from({ length: K }, (_, i) => `k${i}`), book = {}, loose = {};
  for (let w = 0; w < 4; w++) {
    const r = rng(100 + w), g = gaussOf(r), syms = Array.from({ length: 40 }, (_, i) => `N${i}`), dates = D.slice(0, 206), mem = keys.map((_, i) => [0, 0.9, 0.983][i % 3]);
    const mkt = dates.map(() => 0.009 * g()), sec = Array.from({ length: 4 }, () => dates.map(() => 0.007 * g()));
    const walk = (step) => { let p = 100; return { dates, closes: dates.map((_, i) => (p *= 1 + step(i))) }; };
    const series = { SPY: walk((i) => mkt[i]) }, sectors = {}, state = {};
    syms.forEach((s, j) => { const b = 0.6 + 1.1 * r(); sectors[s] = `S${j % 4}`; series[s] = walk((i) => b * mkt[i] + sec[j % 4][i] + 0.02 * g()); state[s] = keys.map(() => g()); });
    const days = dates.slice(70).map((date) => {
      for (const s of syms) state[s] = state[s].map((x, i) => mem[i] * x + Math.sqrt(1 - mem[i] ** 2) * g());
      return { date, totals: Object.fromEntries(syms.map((s) => [s, g()])), shadow: { v: 12, keys, rows: Object.fromEntries(syms.map((s) => [s, state[s].slice()])) } };
    });
    const closed = days.slice(0, 40).map((d, i) => ({ symbol: syms[i], side: "call", outcome: i % 2 ? "win" : "loss", optionPnlPct: i % 2 ? 40 : -40, entryDate: d.date, entrySnapshot: { shadow: Object.fromEntries(keys.map((k) => [k, g()])) } }));
    for (const [b, pass] of [[book, SHADOW_PASS], [loose, { ...SHADOW_PASS, fdr: 1 }]]) {
      const mine = {}; buildShadowResearch({ days, series, sectors, closed, verdicts: mine, judge: true, pass });
      for (const [id, v] of Object.entries(mine)) b[`${w}|${id}`] = v;
    }
  }
  assert.equal(Object.keys(book).length, 4 * K, "every key got its verdict on that day");
  const passes = (b) => Object.values(b).filter(([v]) => v.verdict === "pass").length;
  atMost(passes(book), 4 * K, "shadow keys");
  return atMost(passes(loose), 4 * K, "shadow keys, each on its own");
});

ok("grade v2: a random second grade against a random first one", () => {
  let passed = 0; const tries = 120;
  for (let w = 0; w < tries; w++) {
    const g = gaussOf(rng(3000 + w)), names = 40, step = Array.from({ length: names }, () => Array.from({ length: 137 }, () => g())), hist = [];
    for (let i = 0; i < 126; i++) for (let j = 0; j < names; j++) { let y = 0; for (let h = 1; h <= 10; h++) y += step[j][i + h]; hist.push({ date: D[i], sym: `N${j}`, grade: g(), parts: { g2b: 50 + g(), g2u: 50 + g() }, ret: y, resid: y }); }
    const book = {}, m = measureGradeV2(hist, { today: D[140], verdicts: book, judge: true });
    assert.equal(book["grade-v2"].length, 1); assert.equal(m.status, m.verdict.verdict); if (m.status === "pass") passed++;
    if (w) continue;
    assert.equal(measureGradeV2(hist.filter((r) => r.date < D[125]), { today: D[140], verdicts: {}, judge: true }).verdict, undefined, "125 days are not 126");
  }
  return atMost(passed, tries, "grade v2");
});
ok("grade v2: a real gain passes once and stays passed; a second try reads the days after the first", () => {
  const g = gaussOf(rng(77)), at = (from, to, edge) => { const out = []; for (let i = from; i < to; i++) for (let j = 0; j < 100; j++) { const x = g(), y = edge * x + g(), p = 100 / (1 + Math.exp(-1.65 * 0.27 * x)); out.push({ date: D[i], sym: `N${j}`, grade: g(), parts: { g2b: p, g2u: p }, ret: y, resid: y }); } return out; };
  const book = {}, good = at(0, 90, 0.27);
  assert.equal(measureGradeV2(good, { today: D[100], verdicts: book, judge: true }).status, "watch"); assert.deepEqual(book, {});
  good.push(...at(90, 126, 0.27));
  assert.equal(measureGradeV2(good, { today: D[136], verdicts: book }).status, "watch", "a page never judges"); assert.deepEqual(book, {});
  const m = measureGradeV2(good, { today: D[136], verdicts: book, judge: true });
  assert.equal(m.status, "pass", JSON.stringify([m.ic, m.t, m.calUp.maxGap, m.calBeat.maxGap])); assert.ok(m.t >= GRADE_V2_PASS.t); assert.equal(m.verdict.on, D[136]);
  const later = measureGradeV2([...good, ...at(126, 200, -0.3)], { today: D[210], verdicts: book, judge: true });
  assert.equal(later.status, "pass"); assert.equal(book["grade-v2"].length, 1); assert.equal(gradeV2EvidenceTest(later).verdict, "pass");
  const none = { "grade-v2": [{ on: D[60], verdict: "fail" }] }, again = measureGradeV2(good, { today: D[136], verdicts: none, judge: true });
  assert.deepEqual([again.test.n, again.test.since, again.days, none["grade-v2"].length], [2, D[60], 65, 1]); assert.equal(gradeV2EvidenceTest(again).status, "fail", "the last verdict shows until the next");
});

ok("news events: types whose moves are random", () => {
  const types = ["guidance", "product", "analyst", "legal", "regulatory"], seen = D.slice(0, 134); let passed = 0, tries = 0;
  for (let w = 0; w < 60; w++) {
    const r = rng(6000 + w), g = gaussOf(r), rows = [];
    seen.forEach((d, i) => types.forEach((type, k) => { if (r() < 0.5) rows.push({ id: `${i}|${k}`, sym: `N${i}x${k}`, seen: d, type, novelty: "new", confidence: "high", surprise: r() < 0.5 ? 1 : -1, m: { 10: { raw: 6 * g(), res: 6 * g() } } }); }));
    const book = {}; measureNewsEvents({ rows }, { spyDates: D, verdicts: book, judge: true, today: D[150] });
    for (const t of types) if (book[`news:${t}`]) { tries++; if (book[`news:${t}`][0].verdict === "pass") passed++; }
  }
  return atMost(passed, tries, "news event types");
});

ok("company storylines: escalations whose later moves are random", () => {
  let passed = 0; const tries = 400;
  for (let w = 0; w < tries; w++) {
    const g = gaussOf(rng(7000 + w)), rows = D.slice(0, 130).map((seen, i) => ({ id: `s${i}`, sym: `N${i}`, seen, status: "escalating", severity: 3, dir: -1, m: { 10: { raw: 0, res: 6 * g() } } }));
    const m = measureStorylines({ rows }, { spyDates: D, verdicts: {}, judge: true, today: D[150] });
    assert.ok(m.verdict); if (m.status === "pass") passed++;
  }
  return atMost(passed, tries, "storylines");
});

ok("the loop's inputs: random votes never earn or lose weight", () => {
  let passed = 0, tries = 0;
  for (let w = 0; w < 30; w++) {
    const g = gaussOf(rng(9000 + w)), tests = {}, keys = Array.from({ length: 13 }, (_, i) => `i${i}`);
    // Each day's rank correlation on 80 names, sharing four of five sessions with the day before.
    const noise = keys.map(() => Array.from({ length: 131 }, () => g()));
    const days = D.slice(0, 126).map((d, i) => ({ d, ic: Object.fromEntries(keys.map((k, x) => [k, (0.113 * noise[x].slice(i, i + 5).reduce((a, b) => a + b, 0)) / Math.sqrt(5)])) }));
    const e = inputEvidence(days, { tests, today: D[131] });
    for (const k of keys) { tries++; assert.equal(tests[k].days, 126); if (e[k].proven) passed++; }
  }
  return atMost(passed, tries, "loop inputs");
});

ok("the loop's challengers: a change that does nothing", () => {
  let passed = 0; const tries = 120, spec = { id: "mute:x", kind: "mute", key: "x", start: D[0], startEt: "10:00" };
  for (let w = 0; w < tries; w++) {
    const r = rng(12000 + w), g = gaussOf(r), rows = [];
    D.slice(0, 146).forEach((d, i) => { const day = 12 * g(); for (let j = 0; j < 6; j++) { const net = Math.max(-60, Math.min(90, 6 + day + 38 * g())); rows.push({ d, et: "11:00", s: `N${i}_${j}`, side: "call", cls: "pick", out: "pick:single", tot0: 5, tot: 5, mk: "neutral", sig: { x: r() < 0.35 ? 2 : 0 }, opt: { res: net > 0 ? "tp" : "stop", net, days: 1 + Math.floor(r() * 12) } }); } });
    const j = judgeChallenger(rows, spec, { trials: 3 }); assert.notEqual(j.status, "running"); if (j.status === "ready") passed++;
  }
  return atMost(passed, tries, "challengers");
});

ok("the engines' variants: a change that does nothing", () => {
  const v = { id: "T", engine: "technicals", scope: null, side: null, match: "all", started: "2026-01-02", kind: "behavior" }, after = weekdays(variantEnds(v), 3)[1]; let ahead = 0, behind = 0; const tries = 400;
  for (let w = 0; w < tries; w++) {
    const r = rng(20000 + w), g = gaussOf(r), tr = (i, pnl) => ({ engine: "technicals", side: "call", setup: "s", symbol: "X", tradeId: `${i}`, signalKey: `k${i}`, entryDate: `${D[i]}T16:00:00Z`, exitDate: `${D[i + 2]}T16:00:00Z`, outcome: pnl > 0 ? "win" : "loss", optionPnlPct: pnl, contract: { structure: "long", mid: 20, qty: 1 } }), live = [], own = [];
    for (let i = 0; i < 110; i++) { if (r() < 0.8) live.push(tr(i, Math.round(35 * g()))); if (r() < 0.6) own.push(tr(i, Math.round(35 * g()))); }
    const state = { variants: { books: { T: { since: "2026-01-02T00:00:00Z", record: { open: [], closed: own } } } } };
    judgeVariants(state, { open: [], closed: live }, { today: after, list: [v] });
    const verdict = state.variants.verdicts.T.verdict; assert.notEqual(verdict, "too-few"); if (verdict === "ahead") ahead++; if (verdict === "behind") behind++;
  }
  atMost(behind, tries, "variants, behind");
  return atMost(ahead, tries, "variants, ahead");
});

console.log(`pass rule smoke: ok (${n} checks)`);
