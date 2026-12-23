// Company profit without the gains on stakes in other companies
// (lib/stake-gains.mjs, 2027-01-20): the typed table, the filing reader and
// its self-check, the four companies' core figures, report day, a new fiscal
// year, a stock split, the switch, and that no other stock changes.
import assert from "node:assert/strict";
import {
  STAKE_GAINS_VERSION, STAKE_SYMBOLS, STAKE_COMPANIES, FILED, stakeGainsEnabled, filedRows, quarterValues, newerFiled,
  stakeGainsOf, stakeReadDue, coreFundamentals, coreReports, stakeNotes, actualWithoutGain,
} from "../lib/stake-gains.mjs";
import { buildGradesIndex, buildThesisUserMessage, buildStockChecklist, applyNarrativeRiskOverlays, buildNarrativeRiskDigest } from "./build.mjs";
import { newEngineState } from "../lib/engines/learn.mjs";
import { ENGINES } from "../lib/engines/config.mjs";
import { standRank } from "../lib/engines/rank.mjs";
import { prepareReports, fundCore } from "../lib/engines/earn.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { valuationRow } from "../lib/valuation-lab.mjs";
import { fundFactor } from "../lib/labs/factors.mjs";

let n = 0;
const test = (name, fn) => { fn(); n++; console.log("  ok " + name); };
const DAY = 86400000, plus = (d, k) => new Date(Date.parse(d) + k * DAY).toISOString().slice(0, 10);
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} ${a} vs ${b}`);
const OFF = { PROFIT_WITHOUT_STAKE_GAINS: "0" };
const row = (sym, end) => filedRows(sym).find((r) => r.end === end);

test("the table: nine back-to-back quarters a company, and the after-tax gain the companies print", () => {
  assert.deepEqual([...STAKE_SYMBOLS].sort(), ["AMZN", "GOOGL", "MSFT", "NVDA"]);
  for (const s of STAKE_SYMBOLS) {
    assert.equal(FILED[s].length, 9, s);
    for (let i = 1; i < 9; i++) { const gap = (Date.parse(FILED[s][i][0]) - Date.parse(FILED[s][i - 1][0])) / DAY; assert.ok(gap >= 85 && gap <= 98, `${s} ${FILED[s][i][0]}`); }
  }
  // Alphabet: $6.26, $2.35, $0.68 and $0.15 a share.
  for (const [end, per] of [["2026-06-30", 6.26], ["2026-03-31", 2.35], ["2025-09-30", 0.68], ["2025-12-31", 0.15]]) close(row("GOOGL", end).per, per, 0.02, end);
  // Core EPS is close to the companies' own adjusted figures (NVDA $2.68, $2.22, $1.87; MSFT $4.89 and $4.14).
  for (const [s, end, x] of [["NVDA", "2026-10-25", 2.68], ["NVDA", "2026-07-26", 2.22], ["NVDA", "2026-04-26", 1.87], ["MSFT", "2026-09-30", 4.89], ["MSFT", "2025-12-31", 4.14]]) close(row(s, end).core, x, 0.05, `${s} ${end}`);
});

// SEC-style rows for a company: three-month figures for Q1 to Q3, the full
// year for Q4 (`cash`: year to date only, as on a cash-flow statement).
function secRows(quarters, { fyStart, cash = false, sign = 1, average = false }) {
  const out = []; let from = null, total = 0, k = 0;
  for (const [end, val] of quarters) {
    if (from == null || k === 4) { from = from == null ? fyStart : plus(quarters[quarters.findIndex((q) => q[0] === end) - 1][0], 1); total = 0; k = 0; }
    const start = k ? plus(quarters[quarters.findIndex((q) => q[0] === end) - 1][0], 1) : from;
    total += val; k++;
    if (!cash && k < 4) out.push({ start, end, val: sign * val, filed: plus(end, 30) });
    if (k > 1 || cash) out.push({ start: from, end, val: average ? val : sign * total, filed: plus(end, 30) });
  }
  return out;
}
const fake = (sym, extra = [], opts = {}) => {
  // Drop leading quarters so the series starts on a fiscal year.
  const lead = { AMZN: 2, GOOGL: 2, NVDA: 2, MSFT: 0 }[sym], q = [...FILED[sym].slice(lead), ...extra], fyStart = plus(q[0][0], -89);
  return {
    gain: secRows(q.map((r) => [r[0], r[1] * 1e6]), { fyStart, ...opts }),
    eps: secRows(q.map((r) => [r[0], r[2]]), { fyStart }),
    shares: secRows(q.map((r) => [r[0], r[3] * 1e6]), { fyStart, average: true }),
  };
};
test("the reader: a quarter is its three months, else the longer period less the one before", () => {
  const v = quarterValues(fake("AMZN").gain);
  assert.equal(v.get("2026-06-30"), 53415e6); assert.equal(v.get("2025-12-31"), 1177e6);
  const cash = quarterValues(fake("NVDA", [], { cash: true, sign: -1 }).gain);
  assert.equal(cash.get("2026-10-25"), -1767e6); assert.equal(cash.get("2026-04-26"), -15936e6);
  assert.equal(quarterValues(null).size, 0);
  // The latest filing of a restated figure wins.
  assert.equal(quarterValues([{ start: "2026-01-01", end: "2026-03-31", val: 1, filed: "2026-05-01" }, { start: "2026-01-01", end: "2026-03-31", val: 2, filed: "2026-08-01" }]).get("2026-03-31"), 2);
});
test("a new quarter is taken only when the filing gives back the typed ones", () => {
  const next = { AMZN: ["2026-12-31", 9000, 2.9, 10950], GOOGL: ["2026-12-31", 4000, 3.1, 12400], NVDA: ["2027-01-31", 3000, 3.0, 24100], MSFT: ["2026-12-31", 500, 5.1, 7440] };
  for (const s of STAKE_SYMBOLS) for (const opts of s === "NVDA" ? [{}, { cash: true, sign: -1 }] : [{}]) {
    const r = newerFiled(s, fake(s, [next[s]], opts));
    assert.equal(r.problem, null, s); assert.deepEqual(r.rows, [next[s]], s);
    assert.deepEqual(newerFiled(s, fake(s, [], opts)), { rows: [], problem: null }, "nothing new yet");
  }
  const good = fake("AMZN", [next.AMZN]);
  assert.match(newerFiled("AMZN", { ...good, gain: good.gain.map((r) => ({ ...r, val: r.val * 1.2 })) }).problem, /does not match/);
  assert.match(newerFiled("AMZN", { ...good, eps: good.eps.map((r) => ({ ...r, val: r.val / 10 })) }).problem, /split/);
  assert.equal(newerFiled("AMZN", { gain: [], eps: [], shares: [] }).unread, true);
  // One older quarter filed under another line is let through; the newest typed one off is not.
  const off = (end) => ({ ...good, gain: good.gain.map((r) => (r.end === end && r.start > plus(end, -100) ? { ...r, val: r.val + 9e9 } : r)) });
  assert.deepEqual(newerFiled("AMZN", off("2025-06-30")).rows, [next.AMZN]); assert.match(newerFiled("AMZN", off("2026-09-30")).problem, /does not match/);
  assert.deepEqual(newerFiled("AMZN", { ...good, eps: good.eps.filter((r) => r.end !== "2026-12-31") }).rows, [], "no EPS, no row");
  assert.deepEqual(newerFiled("AMZN", { ...good, gain: good.gain.filter((r) => r.end !== "2026-12-31").concat({ start: "2027-01-01", end: "2027-03-31", val: 1e9, filed: "2027-04-30" }) }).rows, [], "a missing quarter in between stops the read");
  // An extra row can never replace a typed one.
  assert.equal(filedRows("AMZN", [["2026-06-30", 0, 5.75, 10903]]).length, 9);
});

// One company's fundamentals as the build has them after its September report.
const EST = { AMZN: 2.01, GOOGL: 2.94, NVDA: 2.47, MSFT: 4.71 }, ACT = { AMZN: 1.89, GOOGL: 2.12, NVDA: 2.68, MSFT: 4.89 };
function fundOf(sym, over = {}, block = {}) {
  const t = FILED[sym], last = t[8], n = (i) => t[i][2] * t[i][3] * 1e6;
  const hist = t.map((r, i) => ({ date: r[0], value: n(i) })), rev = t.map((r) => ({ date: r[0], value: 150e9 }));
  const e = (i, actual, est) => ({ date: t[i][0], epsActual: actual, epsEstimate: est, surprisePct: Math.round((actual / est - 1) * 1e4) / 100 });
  const f = {
    name: sym, sector: "Technology", trailingPE: 20, revenue: 600e9, profitMargin: 40, earningsGrowthYoy: (last[2] / t[4][2] - 1) * 100, revenueGrowthYoy: 15, earningsQuarterlyGrowthYoy: 1,
    growthEstimateCurY: 60, netIncomeHistory: hist, revenueHistory: rev, netMarginHistory: hist.map((r) => ({ date: r.date, value: (r.value / 150e9) * 100 })),
    grossProfitHistory: t.map((r, i) => ({ date: r[0], value: 60e9 + i * 1e9 })), operatingCostsHistory: t.map((r) => ({ date: r[0], value: 30e9 })),
    earningsHistory: [e(7, t[7][2], 2.9), e(8, ACT[sym], EST[sym])], ...over,
  };
  f.lastQuarter = f.earningsHistory[f.earningsHistory.length - 1];
  f.stakeGains = stakeGainsOf(sym, f, { price: 250, ...block });
  return f;
}
test("after the September reports: growth, surprise, P/E and margins without the gains", () => {
  const want = { AMZN: [59.4, -3.5], GOOGL: [22.1, -9.3], NVDA: [110.3, 8.5], MSFT: [19.8, 3.82] };
  for (const s of STAKE_SYMBOLS) {
    const f = fundOf(s), c = coreFundamentals(f, true);
    close(c.earningsGrowthYoy, want[s][0], 0.06, s); close(c.earningsHistory[1].surprisePct, want[s][1], 0.3, `${s} surprise`);
    assert.equal(c.lastQuarter.surprisePct, c.earningsHistory[1].surprisePct);
    close(c.trailingPE, 250 / filedRows(s).slice(-4).reduce((a, r) => a + r.core, 0), 0.01, `${s} P/E`);
    assert.equal(c.netIncomeHistory.length, 9);
    close(c.profitMargin, 40 - (FILED[s].slice(-4).reduce((a, r) => a + r[1], 0) * 1e6 * 0.78 / 600e9) * 100, 0.006, `${s} margin`);
    assert.equal(f.netIncomeHistory[7].value, FILED[s][7][2] * FILED[s][7][3] * 1e6, "the reported figures are not touched");
  }
  const g = coreFundamentals(fundOf("GOOGL"), true), was = fundOf("GOOGL");
  close(was.netMarginHistory[7].value - g.netMarginHistory[7].value, (99031e6 * 0.78 / 150e9) * 100, 1e-6);
  close(g.earningsHistory[0].epsActual, 2.835, 0.001);
});
test("the vendor's basis: a figure already without the gain is left alone", () => {
  const g = row("GOOGL", "2026-06-30"), a = row("AMZN", "2026-06-30"), m = row("MSFT", "2025-12-31"), v = row("NVDA", "2026-10-25");
  close(actualWithoutGain(9.11, g), g.core, 1e-3); assert.equal(actualWithoutGain(1.95, a), 1.95); assert.equal(actualWithoutGain(4.14, m), 4.14);
  assert.equal(actualWithoutGain(2.68, v), 2.68, "a gain too small to tell"); close(actualWithoutGain(2.7, v), v.core, 1e-3);
  assert.equal(actualWithoutGain(0.911, g), null, "far from both"); assert.equal(actualWithoutGain(null, g), null); assert.equal(actualWithoutGain(3, null), 3);
});
test("off, another stock and an older block all pass through as the same object", () => {
  const f = fundOf("GOOGL"), other = { earningsGrowthYoy: 12, trailingPE: 30, netIncomeHistory: [{ date: "2026-09-30", value: 1 }] };
  assert.equal(coreFundamentals(f, false), f); assert.equal(coreFundamentals(other, true), other); assert.equal(coreFundamentals(null, true), null); assert.equal(coreFundamentals(undefined, true), undefined);
  const old = { ...f, stakeGains: { ...f.stakeGains, v: "x" } }; assert.equal(coreFundamentals(old, true), old);
  assert.equal(stakeGainsOf("META", other), null); assert.equal(stakeNotes(other, true), null); assert.equal(stakeNotes(f, false), null);
  const ev = [{ date: "2026-07-22", epsActual: 9.11, epsEstimate: 2.88, surprisePct: 216.32 }];
  assert.equal(coreReports("META", ev), ev); assert.equal(coreReports("GOOGL", ev, null, false), ev);
  for (const v of ["0", "off", "false", "no", "OFF"]) assert.equal(stakeGainsEnabled({ PROFIT_WITHOUT_STAKE_GAINS: v }), false, v);
  for (const v of [undefined, "", "1", "on"]) assert.equal(stakeGainsEnabled({ PROFIT_WITHOUT_STAKE_GAINS: v }), true, String(v));
});

// Report day: the vendor has the December quarter, the filing is not in.
const withNew = (sym, ni, gross) => {
  const f = fundOf(sym), end = "2026-12-31";
  f.netIncomeHistory = [...f.netIncomeHistory, { date: end, value: ni }]; f.revenueHistory = [...f.revenueHistory, { date: end, value: 150e9 }];
  f.netMarginHistory = [...f.netMarginHistory, { date: end, value: 20 }];
  f.grossProfitHistory = [...f.grossProfitHistory, { date: end, value: gross }]; f.operatingCostsHistory = [...f.operatingCostsHistory, { date: end, value: 30e9 }];
  f.earningsHistory = [f.earningsHistory[1], { date: end, epsActual: 4, epsEstimate: 2, surprisePct: 100 }]; f.lastQuarter = f.earningsHistory[1]; f.earningsGrowthYoy = 105;
  return f;
};
test("report day: the new quarter waits for its filing", () => {
  const f = withNew("AMZN", 60e9, 65e9); f.stakeGains = stakeGainsOf("AMZN", f, { price: 250 });
  assert.equal(f.stakeGains.pending, true);
  const c = coreFundamentals(f, true);
  assert.equal(c.earningsGrowthYoy, null); assert.equal(c.trailingPE, null); assert.equal(c.profitMargin, null); assert.equal(c.earningsHistory[1].surprisePct, null); assert.equal(c.lastQuarter.epsActual, null);
  assert.equal(c.netIncomeHistory.at(-1).date, "2026-09-30", "the new quarter is not read as a trend"); assert.match(stakeNotes(f, true).wait, /not scored until/);
  // The filing arrives.
  const done = withNew("AMZN", 60e9, 65e9); done.stakeGains = stakeGainsOf("AMZN", done, { price: 250, extra: [["2026-12-31", 25000, 4, 10950]] });
  assert.equal(done.stakeGains.pending, false); const d = coreFundamentals(done, true), r = filedRows("AMZN", done.stakeGains.extra).at(-1);
  close(d.earningsGrowthYoy, (r.core / row("AMZN", "2025-12-31").core - 1) * 100, 0.06); close(d.earningsHistory[1].epsActual, r.core, 1e-3);
});
test("the filing is read again on a new quarter, else once a week", () => {
  const now = Date.parse("2026-12-24T15:00:00Z"), at = (d) => ({ extra: [], checkedAt: new Date(now - d * DAY).toISOString() }), f = fundOf("AMZN");
  assert.equal(stakeReadDue("AMZN", f, null, now), true); assert.equal(stakeReadDue("AMZN", f, at(2), now), false); assert.equal(stakeReadDue("AMZN", f, at(8), now), true);
  assert.equal(stakeReadDue("AMZN", withNew("AMZN", 6e10, 6e10), at(0), now), true); assert.equal(stakeReadDue("META", f, null, now), false);
});
test("this year's expected growth: gains come out of the base, and out of the estimate when it holds them", () => {
  const core = (s, from, to) => filedRows(s).slice(from, to).reduce((a, r) => a + r.core, 0), y = (s, est, end = "2026-12-31") => stakeGainsOf(s, { ...fundOf(s), annualEstimates: { y: { end, eps: est } } }, {}).fyGrowthCore;
  const base = core("AMZN", 2, 6), nine = core("AMZN", 6, 9), filed9 = FILED.AMZN.slice(6, 9).reduce((a, r) => a + r[2], 0);
  // The same $2.10 last quarter, written on either basis, gives one answer.
  close(y("AMZN", nine + 2.1), ((nine + 2.1) / base - 1) * 100, 0.1); close(y("AMZN", filed9 + 2.1), ((nine + 2.1) / base - 1) * 100, 0.1);
  // 2027, once Yahoo's "this year" rolls: $9.50 against 2026.
  const extra = [["2026-12-31", 5000, 2.4, 10950]], f = { ...fundOf("AMZN"), annualEstimates: { y: { end: "2027-12-31", eps: 9.5 } } };
  const roll = stakeGainsOf("AMZN", f, { extra }).fyGrowthCore, base26 = filedRows("AMZN", extra).slice(-4).reduce((a, r) => a + r.core, 0), rep26 = FILED.AMZN.slice(6, 9).reduce((a, r) => a + r[2], 0) + 2.4;
  close(roll, (9.5 / base26 - 1) * 100, 0.1); assert.ok(roll > 10 && (9.5 / rep26 - 1) * 100 < -20, "reported growth would have read as a 20%+ fall and cost 3 points");
  assert.equal(stakeGainsOf("AMZN", f, {}).fyGrowthCore, null, "a base quarter is missing"); assert.equal(stakeGainsOf("AMZN", fundOf("AMZN"), {}).fyGrowthCore, null);
});
test("a stock split since the table was typed: no per-share figure, growth stays", () => {
  const f = fundOf("NVDA"); f.earningsHistory = f.earningsHistory.map((e) => ({ ...e, epsActual: e.epsActual / 10, epsEstimate: e.epsEstimate / 10 }));
  f.stakeGains = stakeGainsOf("NVDA", f, { price: 25 });
  assert.match(f.stakeGains.problem, /split/); assert.equal(f.stakeGains.peCore, null); assert.equal(f.stakeGains.fyGrowthCore, null); close(coreFundamentals(f, true).earningsGrowthYoy, 110.3, 0.06);
});

// ---- through the site's own scoring --------------------------------------------
const withEnv = (v, fn) => { const was = process.env.PROFIT_WITHOUT_STAKE_GAINS; if (v == null) delete process.env.PROFIT_WITHOUT_STAKE_GAINS; else process.env.PROFIT_WITHOUT_STAKE_GAINS = v; try { return fn(); } finally { if (was == null) delete process.env.PROFIT_WITHOUT_STAKE_GAINS; else process.env.PROFIT_WITHOUT_STAKE_GAINS = was; } };
const quiet = (fn) => { const l = console.log; console.log = () => {}; try { return fn(); } finally { console.log = l; } };
const AT = "2026-12-23T15:00:00Z";
const grade = (chains) => quiet(() => buildGradesIndex(structuredClone(chains), [], null, null, null, null, { builtAtIso: AT }));
const sig = (g, key) => g.pillars.fundamentals.signals.find((x) => x.key === key);
const recent = (f) => { // keep the last report inside the 180-day window on any later test day
  const d = new Date(Date.now() - 60 * DAY).toISOString().slice(0, 10), i = f.earningsHistory.length - 1;
  return { ...f, earningsHistory: f.earningsHistory.map((e, k) => (k === i && Date.now() - Date.parse(e.date) > 170 * DAY ? { ...e, date: d } : e)) };
};
test("Top Picks: Alphabet and Amazon move, the switch puts the old read back, no other stock changes", () => {
  const chains = {
    GOOGL: { spot: 250, chains: {}, fundamentals: fundOf("GOOGL") }, AMZN: { spot: 250, chains: {}, fundamentals: fundOf("AMZN") },
    COST: { spot: 900, chains: {}, fundamentals: { sector: "Consumer Defensive", trailingPE: 50, earningsGrowthYoy: 11, revenueGrowthYoy: 7.5, growthEstimateCurY: 12, earningsHistory: [{ date: "2026-11-30", epsActual: 5, epsEstimate: 4, surprisePct: 25 }] } },
  };
  const on = withEnv(null, () => grade(chains)), off = withEnv("0", () => grade(chains));
  assert.equal(sig(off.GOOGL, "epsGrowth").score, 0); assert.equal(sig(on.GOOGL, "epsGrowth").score, 1); assert.match(sig(on.GOOGL, "epsGrowth").note, /-26\.1% reported/);
  assert.equal(sig(off.AMZN, "epsGrowth").score, 0); assert.equal(sig(on.AMZN, "epsGrowth").score, 2);
  assert.doesNotMatch(JSON.stringify(off), /other companies/);
  assert.deepEqual(on.COST, off.COST, "a stock with no block grades the same");
  // With the block but the switch off, the grade is the one from before the block existed.
  const bare = structuredClone(chains); for (const s of ["GOOGL", "AMZN"]) delete bare[s].fundamentals.stakeGains;
  assert.deepEqual(withEnv(null, () => grade(bare)), off);
  // The surprise vote (its 180-day window runs on today's date).
  if (Date.now() - Date.parse("2026-09-30") < 180 * DAY) { assert.equal(sig(off.GOOGL, "earningsSurprise").score, -2); assert.equal(sig(on.GOOGL, "earningsSurprise").score, 0); }
  // Report day: nothing scored from the unread quarter.
  const wait = withNew("AMZN", 60e9, 65e9); wait.stakeGains = stakeGainsOf("AMZN", wait, { price: 250 });
  const g = withEnv(null, () => grade({ AMZN: { spot: 250, chains: {}, fundamentals: wait } })).AMZN;
  for (const k of ["epsGrowth", "earningsSurprise", "pe"]) { assert.equal(sig(g, k).score, 0, k); assert.match(sig(g, k).note, /not scored until/, k); }
});
test("the AI grader and Stock Picks read the same figures, with the reported one beside them", () => {
  const f = recent(fundOf("GOOGL")), data = { spot: 250, fundamentals: f, earningsHx: { events: [{ date: "2026-07-22", epsActual: 9.11, epsEstimate: 2.88, surprisePct: 216.32, movePct: -0.0713 }] } };
  const facts = (v, d = data) => withEnv(v, () => quiet(() => buildThesisUserMessage({ sym: "GOOGL", data: d, pillars: {} }, "call", null)));
  assert.match(facts(null), /EPS growth \+22\.1% YoY \(without gains or losses on stakes in other companies; -26\.1% reported\)/); assert.match(facts(null), /P\/E \d+\.\d \(without gains/); assert.match(facts(null), /EPS surprise -1\.6% without stake gains/);
  assert.match(facts("0"), /EPS growth -26\.1% YoY,/); assert.match(facts("0"), /EPS surprise \+216\.3%, stock/);
  const w = withNew("GOOGL", 90e9, 65e9); w.stakeGains = stakeGainsOf("GOOGL", w, {}); assert.match(facts(null, { ...data, fundamentals: w }), /YoY reported, which may hold a gain/);
  const list = (v) => JSON.stringify(withEnv(v, () => buildStockChecklist("GOOGL", data, null, 30, [], [])));
  assert.notEqual(list(null), list("0"));
});
test("the market stories: a stake gain is not a beat that confirms a story, and a new report waits for its filing", () => {
  const now = Date.parse("2026-07-30T16:00:00Z"), f = fundOf("GOOGL");
  const rep = (over = {}) => ({ date: "2026-07-22", epsActual: 9.11, epsEstimate: 2.88, surprisePct: 216.32, guidance: "raised", guidanceSrc: "call", ...over });
  const chains = (ev) => ({ GOOGL: { fundamentals: f, earningsHx: { events: [ev] } } });
  const story = (v, ev) => withEnv(v, () => applyNarrativeRiskOverlays([{ name: "AI search", status: "active", sentiment: "bullish", strength: 50, longs: ["GOOGL"], shorts: [] }], {}, { chains: chains(ev), previousHistory: [], nowMs: now })).narratives[0].earningsCheckpoint;
  assert.equal(story("0", rep()).state, "confirmed"); assert.equal(story(null, rep()).state, "watch"); // +216% reported, -1.6% without the gain
  const digest = (v, ev, at) => withEnv(v, () => { const real = Date.now; Date.now = () => at; try { return buildNarrativeRiskDigest(chains(ev)); } finally { Date.now = real; } });
  assert.match(digest(null, rep(), now), /EPS surprise -1\.6% without gains or losses on stakes in other companies; official-call guidance raised/);
  assert.match(digest("0", rep(), now), /EPS surprise 216\.3%; official-call/);
  assert.match(digest(null, rep({ date: "2027-02-03", epsActual: 6, epsEstimate: 3, surprisePct: 100 }), Date.parse("2027-02-04T16:00:00Z")), /EPS surprise n\/a; official-call guidance raised/);
});
test("the Fundamentals rank: the gain comes out of growth and beats, only that stock refreshes, report day keeps its old place", () => {
  const ev = FILED.GOOGL.map((r, i) => ({ date: plus(r[0], 27), session: "PM", epsActual: r[2], epsEstimate: i === 8 ? 2.94 : 2.6, surprisePct: (r[2] / (i === 8 ? 2.94 : 2.6) - 1) * 100 }));
  const core = (list) => { const r = prepareReports(list).reverse(); return fundCore({ last: r[0], hist: r.slice(1) }); };
  close(core(ev).epsYoy, -26.1, 0.1); const c = core(coreReports("GOOGL", ev, null, true)); close(c.epsYoy, 22.1, 0.1); close(c.epsYoyPrev, 27.2, 0.1);
  assert.deepEqual(coreReports("GOOGL", [{ date: "2020-02-03", epsActual: 15, epsEstimate: 12, surprisePct: 25 }], null, true)[0].surprisePct, 25, "before the table: as stored");
  // A December report with no filing yet is left out, then arrives.
  const dec = { date: "2027-02-03", session: "PM", epsActual: 6, epsEstimate: 3, surprisePct: 100 };
  assert.equal(coreReports("GOOGL", [...ev, dec], null, true).length, 9);
  const got = coreReports("GOOGL", [...ev, dec], { extra: [["2026-12-31", 45000, 6, 12400]] }, true).at(-1); close(got.epsActual, 6 - (45000 * 0.78) / 12400, 1e-3); close(got.surprisePct, (got.epsActual / 3 - 1) * 100, 0.01);
  // The standing rank.
  const core1 = (y) => ({ epsYoy: y, epsYoyPrev: 10, beats4: 3, misses4: 1, lastDate: "2026-10-28" });
  const view = (y, own) => ({ isEtf: false, spot: 100, fund: { core: core1(y), ...(own != null ? { own: core1(own) } : {}), live: null, groupPE: null } });
  const views = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`S${i}`, view(i * 5)])); views.GOOGL = view(-26);
  const es = newEngineState(ENGINES.fundamentals); standRank(es, views, { today: "2026-12-22" });
  const before = structuredClone(es.rank.rows); views.GOOGL = view(-26, 22); views.S3 = view(99);
  const rk = standRank(es, views, { today: "2026-12-23" });
  assert.equal(rk.rows.GOOGL.asOf, "2026-12-23"); assert.ok(rk.rows.GOOGL.score > before.GOOGL.score);
  for (let i = 0; i < 14; i++) { assert.equal(rk.rows[`S${i}`].asOf, "2026-12-22"); assert.equal(rk.rows[`S${i}`].score, before[`S${i}`].score); }
  const offRow = standRank(es, views, { today: "2026-12-24", stakeGains: false }).rows.GOOGL;
  assert.equal(offRow.asOf, "2026-12-24", "the switch going off refreshes it too"); assert.equal(offRow.score, before.GOOGL.score);
});
test("the Valuation lab and the factor lab: trailing profit without the gains, unknown until the filing, reported with the switch off", () => {
  const ev = FILED.GOOGL.map((r) => ({ date: plus(r[0], 27), session: "PM", epsActual: r[2], epsEstimate: 2.6 }));
  const data = (f) => ({ spot: 250, fundamentals: { ...f, forwardPE: 25, marketCap: 3e12, sharesOutstanding: 12.4e9, revenue: 600e9 }, earningsHx: { events: ev } });
  const lab = (v, f) => withEnv(v, () => valuationRow({ sym: "GOOGL", data: data(f), sectorLabel: "Internet" }));
  const f = fundOf("GOOGL"), on = lab(null, f), off = lab("0", f), last4 = filedRows("GOOGL").slice(-4), sum = (k) => last4.reduce((a, r) => a + r[k], 0);
  close(on.facts.trailingEps, sum("core"), 0.01); assert.equal(off.facts.trailingPE, 20); close(on.facts.profitMargin, 40 - (sum("gain") / 600e9) * 100, 0.01);
  close(on.story.eps.ttm, sum("core"), 0.01); close(off.story.eps.ttm, sum("eps"), 0.01); close(off.story.netIncome.ttm - on.story.netIncome.ttm, sum("gain"), 2);
  assert.match(on.notes.join(" "), /leave out gains or losses on stakes in other companies \(\$101\.1B after tax/); assert.equal(on.facts.stakeGain.reportedPE, 20);
  assert.equal(off.facts.stakeGain, undefined); assert.doesNotMatch(off.notes.join(" "), /stakes in other companies/);
  const w = withNew("GOOGL", 90e9, 65e9); w.stakeGains = stakeGainsOf("GOOGL", w, { price: 250 }); const wait = lab(null, w);
  assert.equal(wait.story.netIncome.ttm, null); assert.equal(wait.story.eps.ttm, null); assert.equal(wait.facts.trailingPE, null); assert.match(wait.notes.join(" "), /left out until the new quarter's filing/);
  assert.equal(fundFactor("margin", coreFundamentals(f, true)), on.facts.profitMargin); assert.equal(fundFactor("margin", coreFundamentals(f, false)), 40);
});
test("the switch is in Owner Settings and the version is dated", () => {
  const d = ownerSettingDef("PROFIT_WITHOUT_STAKE_GAINS");
  assert.equal(d.default, true); assert.equal(d.picks, true); assert.equal(d.scope, "build"); assert.match(STAKE_GAINS_VERSION, /^20\d\d-\d\d-\d\d-profit-without-stake-gains$/); assert.equal(ENGINES.fundamentals.rules.date, STAKE_GAINS_VERSION.slice(0, 10), "the engine rule and the Track Record divider carry one date"); assert.equal(Object.keys(STAKE_COMPANIES).length, 4); assert.equal(stakeGainsEnabled(OFF), false);
});
console.log(`stake-gains smoke: ${n} tests passed`);
