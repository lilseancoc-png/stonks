// Self-improving loop smoke test (lib/self-loop/, 2026-11-09). Offline,
// synthetic data only: no store, no network, no AI.
//
// Checks the prediction ledger (append, dedupe, prune, parse), the option
// replay (take-profit, stop, expiry, time limit, no fake day-one exit), the
// join to picks-outcomes.json, the calibration (walk-forward, shrinkage,
// learning label), the reliability read, the scorecard and rule audit, the two
// bake hooks end to end with the files round-tripping, the kill switch, the
// evidence rows, the Owner-only keys and the Owner Lab Loop view.
//
// Run: node scripts/self-loop-smoke.mjs

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import * as Lg from "../lib/self-loop/ledger.mjs";
import { cellKeys, estimateFor, fitCalibration, modelTable, optionWindowOver, reliability, sessionsBetween, effN, dirGradable, DIR_GRADED_FROM, CALIBRATION_VERSION, MIN_ROWS_FOR_ESTIMATE, MIN_DAYS_FOR_ESTIMATE, SHRINK_K, SHRINK_K_DIR } from "../lib/self-loop/calibrate.mjs";
import { buildScorecard, directionRead, gateAudit, historyRows, optionRead, rankSkill, tStat } from "../lib/self-loop/scorecard.mjs";
import * as Loop from "../lib/self-loop/index.mjs";
import * as Dg from "../lib/self-loop/diagnose.mjs";
import * as Ch from "../lib/self-loop/challengers.mjs";
import * as Tn from "../lib/self-loop/tune.mjs";
import { attachAdjustedMoves, bhQ, gradeRankIc, pOfT, provenIc, tOfRho } from "../lib/ic-bar.mjs";
import { appendRunOutcomes, emptyOutcomesState, fillOutcomes } from "../lib/picks-outcomes.mjs";
import { isPremiumKey, isRoleRestrictedKey, roleClaimForKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS, REQUEST_TIME_EXCLUSIVE_KEYS, isBakeOwnedKey, isDynamicBakeKey, isLocalOnlyKey } from "../lib/data-ownership.mjs";

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// ---- fixtures ------------------------------------------------------------------------------
// Trading days from a start date, weekends skipped.
function sessions(start, n) {
  const out = [];
  let t = Date.parse(`${start}T12:00:00Z`);
  while (out.length < n) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
    t += 86400000;
  }
  return out;
}
const expEpoch = (date) => Date.parse(`${date}T00:00:00Z`) / 1000;
function runRow(s, tot, { spot = 100, out = "below-bar", ev = null, iv = 0.4, exp = null, signals = null, ep = null } = {}) {
  const side = tot < 0 ? "put" : "call";
  const k = Math.round(spot);
  return {
    s, side, tot, spot, out, signals: signals || { rsiMomentum: tot > 0 ? 1 : -1, smaStack: 0, guidance: 0.5 }, pillars: { f: 1.5, t: tot > 0 ? 2 : -2, m: 0 },
    iv: { atm: iv, pct: 50, z: 0, rv30: 0.3 }, ai: ev ? { ev } : null, tm: ep ? { ep } : null,
    c: exp ? { k, exp, dte: 45, b: 4.8, a: 5.2, m: 5, iv, d: side === "call" ? 0.55 : -0.55 } : null,
  };
}
function chainsFrom(paths) {
  const out = {};
  for (const [sym, bars] of Object.entries(paths)) out[sym] = { _bars: bars.map(([t, c]) => ({ t, c })) };
  return out;
}

// The two bake hooks over 50 sessions, one run a day over 10 names: the
// strong half of the book drifts its way, the weak half does not. Also the
// browser test's fixture (scripts/self-loop-browser.mjs).
export function selfLoopFixture({ runs = 50 } = {}) {
  const days = sessions("2026-11-10", 70);
  const syms = ["AAPL", "MSFT", "NVDA", "AMD", "META", "GOOGL", "AMZN", "TSLA", "NFLX", "AVGO"];
  const path = {};
  syms.forEach((s, j) => { path[s] = days.map((t, i) => [t, 100 * Math.pow(1 + (j < 5 ? 0.004 : -0.001), i) * (1 + 0.01 * Math.sin(i + j))]); });
  const state = Loop.emptyLoopState();
  const outcomes = emptyOutcomesState();
  const perRun = [];
  let view = null;
  for (let i = 0; i < runs; i++) {
    const d = days[i];
    const chainsToday = chainsFrom(Object.fromEntries(syms.map((s) => [s, path[s].slice(0, i + 1)])));
    const run = {
      et: "11:00", regime: { st: i % 2 ? "neutral" : "risk-on" }, lab: { cell: "up-calm" },
      rows: syms.map((s, j) => runRow(s, j < 5 ? 6 + (j % 3) : 1 + (j % 3), { spot: path[s][i][1], exp: expEpoch("2027-03-19"), out: j === 0 ? "pick:single" : j === 1 ? "gate:losing-streak" : "below-bar", ev: j === 0 ? "buy-now" : null, signals: { rsiMomentum: j < 5 ? 1 : -1, guidance: (j % 3) - 1 } })),
    };
    fillOutcomes(outcomes, chainsToday, { today: d });
    appendRunOutcomes(outcomes, run, d);
    perRun.push(Loop.loopOnRun(state, { run, date: d, outcomes, builtAtIso: `${d}T15:00:00Z` }).added);
    view = Loop.loopOnBake(state, { chains: chainsToday, outcomes, today: d, builtAtIso: `${d}T21:10:00Z` }).view;
  }
  return { state, view, perRun, days };
}

// A live self-tuning view for the browser test: two versions, a shadow path,
// a value gate and a challenger waiting on the Owner, and a log.
export function tuneViewFixture() {
  const rows = [];
  // The noise moves from day to day: a rank correlation that never varies
  // has no t value, and nothing without one is proven. Long enough for each
  // input's 126-session test to be over.
  sessions("2026-06-01", 133).forEach((d, di) => {
    for (let j = 0; j < 10; j++) { const good = j - 5; rows.push({ d, et: "11:00", s: `E${j}`, side: "call", y5: good * 0.8 + Math.sin(j * 5 + di) * 2, sig: { rsiMomentum: good, smaStack: 4 - j } }); }
  });
  const tune = Tn.emptyTune();
  Tn.stepTune(tune, { mode: "on", today: "2026-12-11", rows, weekly: true });
  Tn.markVersionLive(tune, tune.current, "2026-12-14");
  const challengers = { ready: [{ id: "mute:guidance", kind: "mute", label: "Mute company guidance", live: true, diff: 4.2, setting: "the guidance vote counts 0" }] };
  return Tn.stepTune(tune, { mode: "on", today: "2026-12-18", rows, weekly: true, modelRows: 260, challengers });
}

async function main() {
  // ---- ledger: append, dedupe, fields ------------------------------------------------------
  const days = sessions("2026-11-10", 70);
  const exp = expEpoch("2027-01-15");
  const L = Lg.emptyLedger();
  const run0 = {
    et: "11:00", regime: { st: "severe" }, lab: { cell: "up-calm" },
    rows: [
      runRow("AAPL", 6.2, { out: "pick:single", ev: "buy-now", exp, signals: { rsiMomentum: 1, smaStack: 0, macd: 0 } }),
      runRow("MSFT", -5.1, { out: "gate:crowd-squeeze", exp }),
      runRow("bad sym", 3),
      runRow("NVDA", 0.4),
    ],
  };
  const added = Lg.appendRunLedger(L, run0, days[0], { estimate: () => ({ p5: 51.23, p10: 52, p20: 53, em10: 0.333, pTp: 40, n: 7 }) });
  eq(added, 3, "three valid rows, the bad symbol dropped");
  eq(Lg.appendRunLedger(L, run0, days[0]), 0, "the same run twice adds nothing");
  const I = Lg.LEDGER_INDEX;
  const aapl = L.rows.find((r) => r[I.s] === "AAPL");
  eq(aapl[I.mk], "risk-off", "severe pools with risk-off");
  eq(aapl[I.cell], "up-calm");
  eq(aapl[I.et], "11:00", "the full run time is kept, as picks-outcomes keys it");
  eq(aapl[I.sig], { rsiMomentum: 1 }, "only non-zero votes are kept");
  eq(aapl[I.c], [100, exp, 5, 0.4], "the planned contract: strike, expiry, mid, iv");
  eq(aapl[I.px], 100, "the run spot is kept for the option model");
  eq(aapl[I.p5], 51.2, "estimates are rounded");
  eq(aapl[I.tot0], 6.2, "untuned total equals the total when no live weight moved it");
  eq(aapl[I.im10], Lg.impliedMove(0.4, 10), "the options' 10-session move from ATM IV");
  ok(Math.abs(Lg.impliedMove(0.4, 10) - 7.97) < 0.01, "40% IV prices about an 8% two-week move");
  const nvda = L.rows.find((r) => r[I.s] === "NVDA");
  eq(nvda[I.c], null, "no contract, no option replay");
  eq(nvda[I.p10], 52, "a name without a contract still gets its stock odds");
  // tot0 from baseTotals; the estimate reads the untuned band.
  const L2 = Lg.emptyLedger();
  let askedBand = null;
  Lg.appendRunLedger(L2, { et: "15:30", rows: [runRow("AMD", 7.4)] }, days[0], { baseTotals: { AMD: 4.2 }, estimate: (setup) => { askedBand = setup.band; return null; } });
  eq(L2.rows[0][I.tot0], 4.2);
  eq(askedBand, 4, "the estimate reads the band the calibration counted (untuned)");
  eq(L2.rows[0][I.mk], null, "no regime, no market type");
  // parse: a file written with a different key order or a missing key still reads.
  const shuffled = { keys: [...Lg.LEDGER_KEYS].reverse(), rows: L.rows.map((r) => [...r].reverse()) };
  eq(Lg.parseLedger(shuffled).rows, L.rows, "rows map by key name");
  const old = { keys: Lg.LEDGER_KEYS.filter((k) => k !== "px"), rows: L.rows.map((r) => r.filter((_, i) => i !== I.px)) };
  eq(Lg.parseLedger(old).rows[0][I.px], null, "a file from before a new key reads it as missing");
  eq(Lg.parseLedger({ rows: [["2026-02-30", "11:00", "AAPL", "call"], ["2026-11-10", "11:00", "AAPL", "long"], "x"] }).rows.length, 0, "bad dates, sides and rows are dropped");
  eq(Lg.parseLedger(null).rows, [], "nothing parses to empty");
  // prune keeps the newest N run days.
  const P = Lg.emptyLedger();
  days.slice(0, 5).forEach((d) => Lg.appendRunLedger(P, { et: "11:00", rows: [runRow("AAPL", 5)] }, d));
  eq(Lg.pruneLedger(P, 3), 2, "two oldest days pruned");
  eq(P.rows.map((r) => r[I.d]), days.slice(2, 5));
  eq(Lg.pruneLedger(P, 3), 0, "nothing more to prune");

  // ---- option replay ---------------------------------------------------------------------
  const opt = [100, exp, 5, 0.4];
  const flat = days.slice(1, 30).map((t) => ({ t, c: 100 }));
  const rise = days.slice(1, 30).map((t, i) => ({ t, c: 100 + 2 * (i + 1) }));
  const fall = days.slice(1, 30).map((t, i) => ({ t, c: 100 - 2 * (i + 1) }));
  const tpCall = Lg.simulateOption({ side: "call", opt, closes: rise, spot0: 100, d0: days[0] });
  eq(tpCall[0], "tp", "a steady rise reaches +25% on a call");
  ok(tpCall[1] >= 25 - Lg.OPTION_COST && tpCall[2] <= 5, "net of costs, within a few sessions");
  eq(Lg.simulateOption({ side: "call", opt, closes: fall, spot0: 100, d0: days[0] })[0], "stop", "a steady fall stops a call out");
  eq(Lg.simulateOption({ side: "put", opt, closes: fall, spot0: 100, d0: days[0] })[0], "tp", "and pays a put");
  const flatRes = Lg.simulateOption({ side: "call", opt, closes: flat, spot0: 100, d0: days[0] });
  eq(flatRes[0], "t20", "a flat stock runs the 20-session clock");
  ok(flatRes[1] < -Lg.OPTION_COST && flatRes[1] > -50, "and bleeds time value plus costs");
  eq(flatRes[2], 20);
  eq(Lg.simulateOption({ side: "call", opt, closes: flat.slice(0, 3), spot0: 100, d0: days[0] }), null, "undecided until a limit is hit");
  // A model value well under the quoted mid would fake a take-profit on day one
  // if the mid were the entry; the model entry removes that.
  const richMid = [100, exp, 3.2, 0.4];
  eq(Lg.simulateOption({ side: "call", opt: richMid, closes: flat.slice(0, 1), maxSessions: 1, spot0: 100, d0: days[0] })[0], "t20", "no fake day-one exit");
  eq(Lg.simulateOption({ side: "call", opt: richMid, closes: flat.slice(0, 1), maxSessions: 1 })[0], "tp", "(the mid alone would have faked one)");
  // Expiry inside the window.
  const shortExp = [100, expEpoch(days[3]), 2, 0.4];
  const expRes = Lg.simulateOption({ side: "call", opt: shortExp, closes: flat, spot0: 100, d0: days[0] });
  ok(expRes[0] === "exp" || expRes[0] === "stop", "a contract that expires inside the window is decided by then");
  ok(expRes[2] <= 3, "on or before its expiry session");
  eq(Lg.simulateOption({ side: "call", opt: [0, exp, 5, 0.4], closes: flat }), null, "a broken contract is skipped");
  // fill only uses sessions after the run day and before today.
  const F = Lg.emptyLedger();
  Lg.appendRunLedger(F, { et: "11:00", rows: [runRow("AAPL", 6, { exp })] }, days[0]);
  const fChains = chainsFrom({ AAPL: [[days[0], 100], ...days.slice(1, 4).map((t, i) => [t, 104 + 8 * i])] });
  eq(Lg.fillOptionOutcomes(F, fChains, { today: days[1] }), 0, "today's partial bar is not a close");
  eq(Lg.fillOptionOutcomes(F, fChains, { today: days[5] }), 1, "a later close decides it");
  eq(F.rows[0][I.o][0], "tp");
  eq(Lg.fillOptionOutcomes(F, fChains, { today: days[5] }), 0, "a decided row is not redone");
  // No bar on the expiry day: the option settles on the last close before
  // expiry, not on a later price.
  {
    const e3 = [100, expEpoch(days[3]), 3, 0.4];
    const gap = [{ t: days[1], c: 101 }, { t: days[2], c: 101 }, { t: days[5], c: 140 }];
    const res = Lg.simulateOption({ side: "call", opt: e3, closes: gap, spot0: 100, d0: days[0] });
    ok(res && res[0] !== "tp" && res[2] <= 3, `settled on the day-2 close, not the later 140 (${JSON.stringify(res)})`);
    const first = Lg.simulateOption({ side: "call", opt: e3, closes: [{ t: days[5], c: 140 }], spot0: 100, d0: days[0] });
    ok(first && first[0] !== "tp", "the first close already after expiry settles on the run's spot");
    eq(Lg.simulateOption({ side: "call", opt: e3, closes: [{ t: days[5], c: 140 }] }), null, "and without the spot it says nothing");
  }
  // A split after the run: the closes are re-based, the strike is not.
  {
    const S = Lg.emptyLedger();
    Lg.appendRunLedger(S, { et: "11:00", rows: [runRow("SPLT", 6, { exp }), runRow("SPLP", -6, { exp })] }, days[0]);
    // 10-for-1 after day 2: every close, the run day's too, is a tenth.
    const bars = [[days[0], 10.02], ...days.slice(1, 24).map((t) => [t, 10])];
    Lg.fillOptionOutcomes(S, chainsFrom({ SPLT: bars, SPLP: bars }), { today: days[25] });
    const call = S.rows.find((r) => r[I.s] === "SPLT")[I.o], put = S.rows.find((r) => r[I.s] === "SPLP")[I.o];
    ok(call && call[0] === "t20" && call[1] > -50 && call[1] < 0, `a flat stock after a 10:1 split reads as flat, not a -100% call (${JSON.stringify(call)})`);
    ok(put && put[0] === "t20" && put[1] < 30, `nor a +1900% put (${JSON.stringify(put)})`);
    // An unexplained jump on the run day is not trusted.
    const J2 = Lg.emptyLedger();
    Lg.appendRunLedger(J2, { et: "11:00", rows: [runRow("JUMP", 6, { exp })] }, days[0]);
    eq(Lg.fillOptionOutcomes(J2, chainsFrom({ JUMP: [[days[0], 72], ...days.slice(1, 24).map((t) => [t, 72])] }), { today: days[25] }), 0, "a 28% gap that is no split ratio leaves the row for later");
  }
  // Held watch ideas and the run's own bars.
  {
    const H = Lg.emptyLedger();
    Lg.appendRunLedger(H, { et: "11:00", bars: { tradeCut: 6, edgeBar: 5 }, rows: [
      runRow("ACT", 7, { out: "pick:actionable" }),
      { ...runRow("WAIT", 6.5, { out: "pick:watch" }), hold: "ai-wait" },
      runRow("WCH", 6.5, { out: "pick:watch" }),
    ] }, days[0]);
    const row = (sym) => H.rows.find((r) => r[I.s] === sym);
    eq([row("ACT")[I.out], row("WAIT")[I.out], row("WCH")[I.out]], ["pick:actionable", "held:ai-wait", "held:watch"], "only an actionable pick is a pick");
    eq([row("ACT")[I.bar], row("ACT")[I.bar0]], [6, 5], "the run's bar and the base rules' bar ride every row");
    eq([Lg.outClass("pick:actionable"), Lg.outClass("held:ai-wait"), Lg.outClass("pick:watch"), Lg.outClass("gate:x")], ["pick", "held", "held", "gate"]);
    const jr = Lg.joinedRows(H, null);
    eq(jr.map((r) => r.cls), ["pick", "held", "held"]);
    ok(!Lg.tradeGrade({ tot: 5, bar: 6 }) && Lg.tradeGrade({ tot: 5 }) && Lg.tradeGrade({ tot: 6, bar: 6 }), "trade-grade at the run's own bar");
    const old1 = Lg.emptyLedger();
    Lg.appendRunLedger(old1, { et: "11:00", rows: [runRow("OLD", 5)] }, days[0]);
    eq([old1.rows[0][I.bar], old1.rows[0][I.bar0]], [null, null], "a run without bars leaves them empty (the fallback bar applies)");
  }

  // ---- join to the stock outcomes --------------------------------------------------------
  const O = emptyOutcomesState();
  const J = Lg.emptyLedger();
  const jRun = { et: "11:00", regime: { st: "neutral" }, rows: [runRow("AAPL", 5, { exp }), runRow("MSFT", -5, { exp })] };
  appendRunOutcomes(O, jRun, days[0]);
  Lg.appendRunLedger(J, jRun, days[0]);
  const jChains = chainsFrom({ AAPL: days.slice(0, 25).map((t, i) => [t, 100 + i]), MSFT: days.slice(0, 25).map((t, i) => [t, 100 + i]) });
  fillOutcomes(O, jChains, { today: days[24] });
  const joined = Lg.joinedRows(J, O);
  const jA = joined.find((r) => r.s === "AAPL"), jM = joined.find((r) => r.s === "MSFT");
  ok(jA.y10 > 0 && jM.y10 < 0, "moves are signed to the trade's side: a rise pays the call, hurts the put");
  eq(jA.y10, -jM.y10);
  eq(jA.cls, "below-bar");
  eq(Lg.joinedRows(J, null)[0].y10, null, "no outcome file, no outcome");

  // ---- calibration ----------------------------------------------------------------------
  const synth = [];
  for (let i = 0; i < 400; i++) {
    const d = days[i % 40];
    const strong = i % 2 === 0;
    // Strong calls go their way 80% of the time, weak ones 40%.
    const hit = strong ? (i % 10) < 7 : (i % 20) < 9;
    synth.push({ d, side: "call", tot: strong ? 7.5 : 1.5, tot0: strong ? 7.5 : 1.5, mk: i % 3 ? "neutral" : "risk-on", y5: hit ? 1 : -1, y10: hit ? 2 : -2, y20: hit ? 3 : -3, opt: { res: hit ? "tp" : "stop", net: hit ? 21.5 : -53.5 } });
  }
  const model = fitCalibration(synth, { before: days[40] });
  eq(model.rows, 400);
  const strongEst = estimateFor(model, { band: 7, side: "call", mk: "neutral" });
  const weakEst = estimateFor(model, { band: 1, side: "call", mk: "neutral" });
  // Calibration v3: each run day is one sample and the stock-direction chances
  // shrink with SHRINK_K_DIR, so 40 days of 80% / 40% hits read only a little
  // off 50%, in the right order (the 2026-12-04 audit's replay).
  ok(strongEst.p10 > 52 && strongEst.p10 < 60, `strong calls lean up from 50% (${strongEst.p10})`);
  ok(weakEst.p10 > 46 && weakEst.p10 < 50, `weak calls lean down from 50% (${weakEst.p10})`);
  eq(model.days, 40, "the model counts its run days");
  eq(model.cells.all.d10, 40, "each cell counts the run days behind each outcome");
  eq([effN(400, 40), effN(5, 40), effN(5, undefined), effN(0, 3)], [40, 5, 5, 0], "effective samples: run days, never more than rows");
  // Rows from one run day are one sample: 300 rows of one day cannot move a
  // stock-direction chance much.
  const oneDay = Array.from({ length: 300 }, () => ({ d: days[0], side: "call", tot: 7.5, tot0: 7.5, mk: "neutral", y10: 2, y5: 2, y20: 2, opt: null }));
  const oneDayEst = estimateFor(fitCalibration(oneDay, { before: days[5] }), { band: 7, side: "call", mk: "neutral" });
  ok(oneDayEst.p10 > 50 && oneDayEst.p10 < 51, `300 rows of one day read as one sample (${oneDayEst.p10})`);
  eq(oneDayEst.learning, true, "one run day is still learning, whatever the rows");
  eq(strongEst.learning, false, "400 rows is past the learning bar");
  eq(strongEst.cell, "b7|call|neutral", "the finest cell with rows");
  ok(strongEst.ev > 0 && weakEst.ev < 0, "expected option value follows the hit rate");
  // Walk-forward: rows on or after the cut-off are not counted.
  eq(fitCalibration(synth, { before: days[0] }).rows, 0, "nothing before the first day");
  eq(fitCalibration(synth, { before: days[20] }).rows, 200, "only the earlier half");
  // Shrinkage: a cell with 5 rows says mostly what its parent says.
  const tiny = synth.filter((r) => r.tot === 7.5).slice(0, 200).concat([0, 1, 2, 3, 4].map((i) => ({ d: days[0], side: "put", tot: -7.5, tot0: -7.5, mk: "neutral", y10: 5, y5: 5, y20: 5, opt: null })));
  const tm = fitCalibration(tiny);
  const putEst = estimateFor(tm, { band: 7, side: "put", mk: "neutral" });
  ok(putEst.p10 < 90, `5 straight wins do not read as a sure thing (${putEst.p10})`);
  ok(putEst.p10 > estimateFor(tm, { band: 7 }).p10, "but they do pull it up from the band above");
  eq(estimateFor(null, { band: 5, side: "call" }).p10, 50, "no model reads the coin-flip prior");
  eq(estimateFor(null, { band: 5, side: "call" }).n, 0);
  eq(estimateFor(null, {}).learning, true, "and says it is learning");
  eq(cellKeys({ band: 3, side: "put", mk: "risk-on" }), ["all", "b3", "b3|put", "b3|put|risk-on"]);
  eq(cellKeys({ band: 3 }), ["all", "b3"], "no side, no side cells");
  // useBase counts by the untuned total.
  const tuned = [{ d: days[0], side: "call", tot: 8.2, tot0: 3.1, y10: 1 }];
  ok(fitCalibration(tuned, { useBase: true }).cells.b3, "counted under the untuned band");
  ok(fitCalibration(tuned).cells.b8, "or the live band when asked");
  // The option outcome counts only once its 20-session window is over: young
  // rows decided early (the fast take-profits) must not set the odds alone.
  eq(sessionsBetween("2026-11-20", "2026-11-30"), 4, "Thanksgiving is not a session: the 23rd, 24th, 25th and 27th; neither end counts");
  eq(sessionsBetween("2026-11-20", "2026-11-20"), 0);
  const youngRows = Array.from({ length: 300 }, () => ({ d: "2026-11-18", side: "call", tot: 2, tot0: 2, mk: "neutral", y5: 1, opt: { res: "tp", net: 21.5 } }));
  const youngEst = estimateFor(fitCalibration(youngRows, { before: "2026-12-01", useBase: true }), { band: 2, side: "call", mk: "neutral" });
  eq([youngEst.pTp, youngEst.ev], [50, 0], "fast take-profits inside an open window leave the option odds at the prior");
  eq(youngEst.learning, true, "one run day is learning (v3 counts run days)");
  const oldEst = estimateFor(fitCalibration(youngRows, { before: "2026-12-18", useBase: true }), { band: 2, side: "call", mk: "neutral" });
  ok(oldEst.pTp > 50 && oldEst.pTp < 62 && oldEst.ev > 0, `once the window is over they count, as one run day (${oldEst.pTp})`);
  const spreadRows = Array.from({ length: 300 }, (_, i) => ({ d: days[i % 30], side: "call", tot: 2, tot0: 2, mk: "neutral", y5: 1, opt: { res: "tp", net: 21.5 } }));
  const spreadEst = estimateFor(fitCalibration(spreadRows, { before: days[60], useBase: true }), { band: 2, side: "call", mk: "neutral" });
  ok(spreadEst.pTp > 85, `the option odds still learn at SHRINK_K over 30 run days (${spreadEst.pTp})`);
  ok(optionWindowOver({ d: "2026-11-18" }, null), "an offline fit with no cut-off counts every row");
  eq(modelTable(model).length, 20, "ten bands by two sides");
  eq(MIN_ROWS_FOR_ESTIMATE, 200);
  eq(MIN_DAYS_FOR_ESTIMATE, 40);
  eq(SHRINK_K, 20);
  eq(SHRINK_K_DIR, 400);
  eq(CALIBRATION_VERSION, 3);
  // Grading: direction chances count only from calibration v3's start.
  eq([dirGradable({ d: "2026-12-04" }), dirGradable({ d: DIR_GRADED_FROM }), dirGradable({ d: DIR_GRADED_FROM }, DIR_GRADED_FROM)], [false, true, false], "graded from v3's start, and only once the run day is past");

  // ---- reliability -----------------------------------------------------------------------
  const perfect = reliability([{ p: 100, y: true }, { p: 0, y: false }]);
  eq(perfect.brier, 0);
  const coin = reliability(Array.from({ length: 10 }, (_, i) => ({ p: 50, y: i < 5 })));
  eq(coin.brier, 0.25);
  eq(coin.skillVsBase, 0, "the coin on a 50% base rate is the base rate");
  const good = reliability(Array.from({ length: 100 }, (_, i) => ({ p: i < 50 ? 80 : 20, y: i < 50 ? i < 40 : i < 60 })));
  ok(good.skillVsBase > 0.2, "sorted odds beat the base rate");
  eq(good.bins.map((b) => b.n), [50, 50]);
  eq(reliability([]).n, 0);

  // ---- scorecard pieces ------------------------------------------------------------------
  eq(directionRead([{ y10: 1 }, { y10: -1 }, { y10: 0 }, { y10: 2 }]).hit, 66.7, "flat moves are left out of the hit rate");
  eq(optionRead([]).n, 0);
  const or = optionRead([{ opt: { res: "tp", net: 21.5 } }, { opt: { res: "stop", net: -53.5 } }]);
  eq([or.n, or.tp, or.stop, or.win, or.avg], [2, 50, 50, 50, -16]);
  eq(tStat([1, 1, 1]), null, "no spread, no t");
  // Rank skill: totals that order the moves perfectly in every run.
  const rk = [];
  days.slice(0, 30).forEach((d) => [1, 2, 3, 4, 5, 6].forEach((k) => rk.push({ d, et: "11:00", side: "call", tot: k, y10: k })));
  const rs = rankSkill(rk, "y10");
  eq(rs.avg, 1);
  eq(rs.runs, 30);
  eq(rs.indep, 3, "one run per 10 sessions counts toward t");
  {
    // Two runs a day read the same moves: a kept date counts once.
    const two = [];
    days.slice(0, 30).forEach((d) => ["11:00", "15:30"].forEach((et) => [1, 2, 3, 4, 5, 6].forEach((k) => two.push({ d, et, side: "call", tot: k, y10: k + ((d.charCodeAt(9) + k) % 3) }))));
    const r2 = rankSkill(two, "y10");
    eq([r2.runs, r2.indep], [60, 3], "60 runs, still 3 independent dates");
  }
  // Puts: a negative total with a falling stock is a correct call.
  const rkPut = [-6, -5, -4, -3, -2, -1].map((k) => ({ d: days[0], et: "11:00", side: "put", tot: k, y10: -k }));
  eq(rankSkill(rkPut, "y10").avg, 1, "the side sign is undone before ranking");
  // Rule audit.
  const ga = [];
  for (let i = 0; i < 25; i++) ga.push({ tot: 6, cls: "pick", out: "pick:single", opt: { res: "tp", net: 10 } });
  for (let i = 0; i < 25; i++) ga.push({ tot: 6, cls: "gate", out: "gate:losing-streak", opt: { res: "stop", net: -20 } });
  for (let i = 0; i < 25; i++) ga.push({ tot: -6, cls: "gate", out: "gate:crowd-squeeze", opt: { res: "tp", net: 30 } });
  for (let i = 0; i < 5; i++) ga.push({ tot: 6, cls: "gate", out: "gate:market-mode", opt: { res: "tp", net: 30 } });
  ga.push({ tot: 2, cls: "gate", out: "gate:losing-streak", opt: { res: "tp", net: 99 } });
  const audit = gateAudit(ga, { tradeBar: 4 });
  const byGate = Object.fromEntries(audit.gates.map((g) => [g.gate, g]));
  eq(byGate["losing-streak"].verdict, "paying", "the names it stopped did worse");
  eq(byGate["losing-streak"].saved, 30);
  eq(byGate["losing-streak"].n, 25, "a name under the trade bar is not counted");
  eq(byGate["crowd-squeeze"].verdict, "costing");
  eq(byGate["market-mode"].verdict, "collecting", "fewer than 20 names");
  {
    // Held watch ideas are audited under the rule that held them; a watch
    // idea is not a let-through trade; trade-grade is the run's own bar.
    const gh = [];
    for (let i = 0; i < 25; i++) gh.push({ tot: 6, cls: "pick", out: "pick:actionable", opt: { res: "tp", net: 10 } });
    for (let i = 0; i < 25; i++) gh.push({ tot: 6, cls: "held", out: "held:ai-wait", opt: { res: "stop", net: -20 } });
    for (let i = 0; i < 25; i++) gh.push({ tot: 5, bar: 6, cls: "below-bar", out: "below-bar", opt: { res: "tp", net: 50 } });
    for (let i = 0; i < 25; i++) gh.push({ tot: 5, bar: 6, cls: "gate", out: "gate:sector-cap", opt: { res: "tp", net: 50 } });
    const a2 = gateAudit(gh, { tradeBar: 4 });
    eq(a2.through.n, 25, "only actionable names are let through");
    const g2 = Object.fromEntries(a2.gates.map((g) => [g.gate, g]));
    ok(g2["ai-wait"] && g2["ai-wait"].held === 25 && g2["ai-wait"].verdict === "paying", "the AI wait call is audited as a rule");
    ok(!g2["sector-cap"], "names under that run's raised bar are not trade-grade");
    const sc2 = buildScorecard(gh, { tradeBar: 4 });
    eq(sc2.options.byOutcome.map((x) => x.key), ["pick", "held"], "held is its own outcome");
  }
  // Whole scorecard + history on the joined fixture.
  const sc = buildScorecard(synth, { tradeBar: 4 });
  eq(sc.rows, 400);
  eq(sc.days, 40);
  ok(sc.direction.trade.y10.hit === 80, "trade-grade names went their way 80%");
  eq(sc.options.bySide[0].key, "call");
  eq(historyRows(synth).length, 40, "one history row per run date");

  // ---- the two hooks end to end ----------------------------------------------------------
  const { state, view, perRun } = selfLoopFixture();
  perRun.forEach((n, i) => eq(n, 10, `run ${i} logs every name`));
  eq(state.runs, 50);
  eq(state.ledger.rows.length, 500);
  ok(view.status.modelRows >= 300, `the model grew as outcomes resolved (${view.status.modelRows})`);
  eq(view.status.learning, false, "past 200 resolved rows");
  ok(view.status.resolved.opt > 0, "option outcomes modeled");
  eq(view.latest.count, 10);
  eq(view.latest.rows[0].s, "NVDA", "today's estimates, strongest grade first");
  const last = view.latest.rows.find((r) => r.s === "AAPL");
  ok(last.p10 > 55, `the strong drifting names read better than a coin by now (${last.p10})`);
  const weak = view.latest.rows.find((r) => r.s === "AVGO");
  ok(weak.p10 < last.p10, "the weak names read worse");
  ok(view.history.length > 0 && view.history.every((h) => h.d < days[49]), "history only from resolved dates");
  eq(view.model.length, 20);
  ok(view.scorecard.honesty.p10.n > 0, "estimates with real rows behind them are graded");
  // The first run's estimates came from an empty model: walk-forward, no peeking.
  const firstRows = state.ledger.rows.filter((r) => r[I.d] === days[0]);
  ok(firstRows.every((r) => r[I.p10] === 50 && r[I.pn] === 0), "the first run had nothing to learn from");
  // Evidence rows.
  const tests = Loop.loopEvidenceTests(view);
  eq(tests.map((t) => t.id), ["loop-honest-odds", "loop-gate-audit", "loop-challengers"]);
  ok(tests.every((t) => t.lane === "loop" && t.progress && t.rule), "each row has a lane, progress and a rule");
  eq(Loop.loopEvidenceTests(null), []);
  {
    // The verdict reads the four-place skill, not the two-place display copy.
    const at = (svb) => Loop.loopEvidenceTests({ scorecard: { honesty: { p10: { n: 500, skillVsBase: Math.round(svb * 100) / 100, svb } }, gates: {} }, startedAt: "2026-11-10", today: "2027-01-10" })[0].verdict;
    eq([at(0.012), at(-0.012), at(0.008)], ["pass", "fail", "inconclusive"], "1.2% better passes, 1.2% worse fails");
  }

  // ---- step 2: diagnosis ----------------------------------------------------------------
  eq(L.rows.find((r) => r[I.s] === "AAPL")[I.pl], { f: 1.5, t: 2 }, "pillar scores ride the ledger, zeros dropped");
  // 40 run dates x 12 names. "good" always lines up with the move; "late"
  // lined up for the first 20 dates and then turned; "flip" works in risk-on
  // and points the wrong way in risk-off.
  const dRows = [];
  const ddays = sessions("2026-06-01", 40);
  ddays.forEach((d, di) => {
    const mk = di % 2 ? "risk-on" : "risk-off";
    for (let j = 0; j < 12; j++) {
      const move = (j - 5.5) * (1 + (di % 3) * 0.1);
      const side = j % 2 ? "call" : "put";
      const signed = side === "put" ? -move : move;
      dRows.push({ d, et: "11:00", s: `S${j}`, side, tot: side === "put" ? -5 : 5, mk, cell: di % 4 < 2 ? "up-calm" : "down-stressed",
        sig: { good: j, late: di < 20 ? j : -j, flip: mk === "risk-on" ? j : -j, noise: (j * 7) % 5 }, pl: { f: j % 3 },
        y5: signed, y10: signed, opt: { res: side === "put" && mk === "risk-off" ? "stop" : "tp", net: side === "put" && mk === "risk-off" ? -53.5 : 21.5, days: side === "put" ? 2 : 6 } });
    }
  });
  const byRun = Dg.inputIcByRun(dRows, "y5");
  eq(byRun.length, 40, "one IC row per run");
  eq(byRun[0].ic.good, 1, "a perfectly aligned input reads +1");
  const decay = Object.fromEntries(Dg.inputDecay(dRows).map((x) => [x.key, x]));
  eq(decay.good.status, "working");
  eq(decay.late.status, "against", "an input that turned over the newest 20 sessions points the wrong way");
  eq(decay.late.all.avg, 0, "even though over all of it the two halves cancel");
  ok(decay["P:f"], "pillars are read as inputs");
  eq(Dg.inputLabel("P:f"), "Fundamentals pillar");
  eq(Dg.inputLabel("analystRevisions"), "analyst revisions");
  // Fading: worked over 60 sessions, nothing over the last 20.
  const fadeRows = [];
  sessions("2026-03-02", 60).forEach((d, di) => { for (let j = 0; j < 10; j++) fadeRows.push({ d, et: "11:00", side: "call", tot: 5, sig: { fade: di < 40 ? j : (j * 3) % 10 === 0 ? 1 : 0 }, y5: j - 4.5 }); });
  const fade = Dg.inputDecay(fadeRows).find((x) => x.key === "fade");
  ok(fade.w60.avg >= 0.02 && fade.w20.avg <= 0.02, `fixture shape (${fade.w60.avg}, ${fade.w20.avg})`);
  ok(fade.status === "fading" || fade.status === "quiet" || fade.status === "against", "a faded input is not called working");
  const few = Dg.inputDecay(dRows.filter((r) => r.d <= ddays[4]));
  ok(few.every((x) => x.status === "collecting"), "under 10 sessions every input is still collecting");
  const ms = Dg.marketSplits(dRows, { tradeBar: 4 });
  eq(ms.byMarket.map((g) => g.key), ["risk-on", "risk-off"]);
  const flipRow = ms.inputs.find((x) => x.key === "flip");
  eq(flipRow.flips, { works: ["risk-on"], against: ["risk-off"] }, "an input that changes sign with the market is named");
  eq(ms.inputs[0].key, "flip", "flipping inputs listed first");
  eq(ms.byCell.length, 2);
  const lp = Dg.lossPatterns(dRows, { tradeBar: 4 });
  eq(lp.n, 480);
  eq(lp.lossRate, 25);
  ok(lp.worst.some((g) => g.feature === "side x market" && g.value === "put / risk-off" && g.lossRate === 100), "puts in risk-off are the losing setup");
  ok(lp.best.length > 0);
  eq(lp.how.losses, 120);
  eq(lp.how.fastStop, 120, "all stopped within 3 sessions");
  eq(lp.how.wrongWay + lp.how.rightWayLost, 120);
  eq(Dg.lossPatterns([], {}).n, 0);
  {
    // An input that only picks high-beta names in a rising market lines up
    // with the raw move and with nothing once beta and sector are out
    // (lib/ic-bar.mjs); one that picks each name's own drift keeps its read.
    const bd = sessions("2026-05-04", 130), series = {}, sectors = {}, bRows = [];
    let sd = 5; const rnd = () => { sd = (sd * 1103515245 + 12345) & 0x7fffffff; return sd / 0x7fffffff - 0.5; };
    const mkt = bd.map(() => 0.004 + rnd() * 0.012);
    const path = (daily) => { const c = [100]; for (let i = 1; i < bd.length; i++) c.push(c[i - 1] * (1 + daily(i))); return { dates: bd, closes: c }; };
    series.SPY = path((i) => mkt[i]);
    const betaOf = (j) => 0.4 + (j % 6) * 0.35, own = (j) => ((j * 7) % 5) - 2;
    for (let j = 0; j < 30; j++) { series[`B${j}`] = path((i) => betaOf(j) * mkt[i] + own(j) * 0.001 + rnd() * 0.004); sectors[`B${j}`] = j % 2 ? "Semis" : "Banks"; }
    for (let i = 70; i < 115; i++) for (let j = 0; j < 30; j++) {
      const c = series[`B${j}`].closes, side = j % 3 ? "call" : "put", up = (h) => (c[i + h] / c[i] - 1) * 100;
      bRows.push({ d: bd[i], et: "11:00", s: `B${j}`, side, tot: side === "put" ? -5 : 5, y5: side === "put" ? -up(5) : up(5), y10: side === "put" ? -up(10) : up(10), sig: { beta: betaOf(j) - 1.3, own: own(j) } });
    }
    const rawRead = Object.fromEntries(Dg.inputDecay(bRows).map((x) => [x.key, x]));
    eq(Dg.buildDiagnosis(bRows).move, "raw", "no closes handed over: the raw move, and it says so");
    eq(attachAdjustedMoves(bRows, { series: {}, sectors }), false, "no SPY closes: nothing attached");
    ok(attachAdjustedMoves(bRows, { series, sectors }), "attached with SPY closes");
    const adjRead = Object.fromEntries(Dg.inputDecay(bRows).map((x) => [x.key, x]));
    eq(Dg.buildDiagnosis(bRows).move, "adjusted");
    ok(rawRead.beta.all.avg > 0.3 && Math.abs(adjRead.beta.all.avg) < 0.1, `the beta input falls from ${rawRead.beta.all.avg} to ${adjRead.beta.all.avg}`);
    ok(adjRead.own.all.avg > 0.5 && adjRead.own.all.t > 2.5, `the stock-picking input keeps ${adjRead.own.all.avg}`);
    ok(bRows.every((r) => r.adj && (r.a5 == null || Number.isFinite(r.a5))), "every row is on one yardstick");
    const cut = Object.fromEntries(Object.entries(series).map(([k, v]) => [k, { dates: v.dates.slice(0, 100), closes: v.closes.slice(0, 100) }]));
    attachAdjustedMoves(bRows, { series: cut, sectors });
    ok(bRows.filter((r) => r.d >= bd[95]).every((r) => r.a5 == null) && bRows.some((r) => r.a5 != null), "a window that has not finished is empty, never the raw move");
  }
  // Weekly report timing (ET). 2026-11-13 is a Friday; 21:10Z is 16:10 ET.
  eq(Dg.mondayOf("2026-11-13"), "2026-11-09");
  eq(Dg.mondayOf("2026-11-15"), "2026-11-09", "Sunday belongs to the week before");
  const st0 = { startedAt: "2026-06-01T15:00:00Z" };
  eq(Dg.reportWeekDue("2026-11-13T21:10:00Z", st0), "2026-11-09", "after the Friday close: this week");
  eq(Dg.reportWeekDue("2026-11-13T20:30:00Z", st0), "2026-11-02", "Friday 15:30 ET: last week is the newest finished one");
  eq(Dg.reportWeekDue("2026-11-13T21:10:00Z", { ...st0, lastWeek: "2026-11-09" }), null, "once per week");
  eq(Dg.reportWeekDue("2026-11-16T15:00:00Z", { ...st0, lastWeek: "2026-11-02" }), "2026-11-09", "a missed Friday is caught up on Monday");
  eq(Dg.reportWeekDue("2026-11-13T21:10:00Z", { startedAt: "2026-11-16" }), null, "no report for a week before the loop started");
  eq(Dg.reportWeekDue("2026-11-13T21:10:00Z"), null, "no report before the first Top Picks run wrote an estimate");
  eq(Dg.reportWeekDue("2026-07-03T20:10:00Z", st0), "2026-06-29", "summer time: 16:10 ET is 20:10Z");
  const rstate = { reports: [], startedAt: "2026-11-10" };
  const r1st = Dg.maybeAddWeeklyReport(rstate, { builtAtIso: "2026-11-13T21:10:00Z", rows: dRows, scorecard: buildScorecard(dRows), diagnosis: Dg.buildDiagnosis(dRows) });
  eq(r1st.week, "2026-11-09");
  ok(r1st.items.some((it) => it.kind === "input-against" && /late/.test(it.text)), "the report names the input that turned");
  ok(r1st.items.some((it) => it.kind === "loss-pattern"), "and the losing setup");
  eq(Dg.maybeAddWeeklyReport(rstate, { builtAtIso: "2026-11-13T22:00:00Z", rows: dRows }), null, "not twice in a week");
  const r2nd = Dg.maybeAddWeeklyReport(rstate, { builtAtIso: "2026-11-20T21:10:00Z", rows: dRows, scorecard: { ...buildScorecard(dRows), rank: { y10: { avg: 0.5 } } }, diagnosis: Dg.buildDiagnosis(dRows) });
  eq(rstate.reports.length, 2);
  ok(r2nd.change.rank10 != null, "the change since last week is computed");
  // The end-to-end fixture spans Fridays, so the view carries reports.
  ok(view.diagnosis && view.diagnosis.inputs.length > 0, "the view carries the diagnosis");
  ok(view.reports.length >= 5 && view.reports.length <= 8, `weekly reports in the view (${view.reports.length})`);
  ok(state.reports.every((r, i, a) => i === 0 || r.week > a[i - 1].week), "one report per week, in order");

  // ---- step 3: challengers --------------------------------------------------------------
  ok(Math.abs(Ch.normInv(0.975) - 1.96) < 0.001, "inverse normal");
  ok(Math.abs(Ch.normInv(0.001) + 3.09) < 0.01, "lower tail");
  eq(Ch.tBar(1), 1.64);
  eq(Ch.tBar(10), 2.58, "the bar rises with every challenger tried");
  eq(Ch.tBar(1, 6), 2.02, "six blocks: Student t with 5 degrees of freedom");
  eq(Ch.tBar(5, 6), 3.36);
  eq(Ch.tBar(5, 12), 2.72);
  ok(Math.abs(Ch.tCdf(2.015, 5) - 0.95) < 0.001 && Math.abs(Ch.tInv(0.975, 30) - 2.042) < 0.001, "t distribution");
  eq(Ch.tStatHac([1, 2, 3]), Ch.tStatHac([1, 2, 3]), "deterministic");
  {
    // Overlapping holds make neighbouring blocks move together: the
    // Newey-West t is lower than the plain t, and never higher.
    const smooth = [1, 1.2, 1.4, 1.3, 1.5, 1.7, 1.6, 1.8];
    const plainT = (() => { const m = smooth.reduce((a, b) => a + b, 0) / smooth.length; const v = smooth.reduce((a, b) => a + (b - m) ** 2, 0) / (smooth.length - 1); return m / Math.sqrt(v / smooth.length); })();
    ok(Ch.tStatHac(smooth) < plainT, `autocorrelated blocks get a lower t (${Ch.tStatHac(smooth)} vs ${plainT})`);
    const alt = [1, 3, 1, 3, 1, 3, 1, 3];
    const altPlain = (() => { const m = 2; const v = alt.reduce((a, b) => a + (b - m) ** 2, 0) / (alt.length - 1); return m / Math.sqrt(v / alt.length); })();
    ok(Math.abs(Ch.tStatHac(alt) - altPlain) < 1e-9, "negative autocorrelation never raises t");
    // Under no edge, the bar for one trial on six blocks passes about 5%.
    let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-12)) * Math.cos(2 * Math.PI * rnd());
    let pass = 0; const N = 4000;
    for (let i = 0; i < N; i++) { const xs = Array.from({ length: 6 }, gauss); if (Ch.tStatHac(xs) >= Ch.tBar(1, 6)) pass++; }
    ok(pass / N <= 0.06, `null pass rate ${(100 * pass / N).toFixed(1)}% is at or under about 5%`);
  }
  const base = { tot0: 5, side: "call", cls: "pick", sig: { bad: 2 }, pl: { f: 1 }, xv: -1, mk: "risk-off", out: "pick:single" };
  eq(Ch.challengerTakes(base, { kind: "base" }), true);
  eq(Ch.challengerTakes(base, { kind: "mute", key: "bad" }), false, "muting a +2 vote drops a 5 to 3, under the bar");
  eq(Ch.challengerTakes(base, { kind: "mute", key: "P:f" }), true, "4 still clears the bar");
  eq(Ch.challengerTakes({ ...base, tot0: 3.5, cls: "below-bar" }, { kind: "up", key: "bad" }), true, "leaning harder lifts a 3.5 over the bar");
  eq(Ch.challengerTakes({ ...base, tot0: -1.5, side: "put", cls: "below-bar" }, { kind: "mute", key: "bad" }), false, "a vote that flips the side drops the name");
  eq(Ch.challengerTakes(base, { kind: "ev-gate" }), false, "negative stated value");
  // "Add an input": the row's rank score (-1..1 in its run) moves it at most
  // ADD_WEIGHT points, in the measured direction, never across zero.
  eq(Ch.challengerTakes({ ...base, tot0: 3.5, cls: "below-bar", sh: { ibr: 0.8 } }, { kind: "add", key: "ibr", value: 1 }), true, "a high reading lifts a 3.5 over the bar");
  eq(Ch.challengerTakes({ ...base, tot0: 3.5, cls: "below-bar", sh: { ibr: 0.8 } }, { kind: "add", key: "ibr", value: -1 }), false, "lower-is-better pushes it down");
  eq(Ch.challengerTakes({ ...base, tot0: 4.4, sh: { ibr: -1 } }, { kind: "add", key: "ibr", value: 1 }), false, "a low reading drops a 4.4 under the bar");
  eq(Ch.challengerTakes({ ...base, tot0: 3.5, cls: "below-bar" }, { kind: "add", key: "ibr", value: 1 }), false, "a row without the key stays as the base rules have it");
  eq(Ch.challengerTakes({ ...base, tot0: 0.5, cls: "below-bar", sh: { ibr: -1 } }, { kind: "add", key: "ibr", value: 1 }), false, "never flips a side");
  eq(Ch.KINDS.add.live, false, "adding an input is the owners' call, never applied by the tuner");
  {
    const ranks = Lg.shadowRanks([
      { s: "A", shadow: { ibr: 1, ins: 2 } }, { s: "B", shadow: { ibr: 2, ins: 2 } }, { s: "C", shadow: { ibr: 2 } },
      { s: "D", shadow: { ibr: 4 } }, { s: "E", shadow: { ibr: 5, ins: 0 } }, { s: "F", shadow: { ibr: null } },
    ]);
    eq(ranks.A.ibr, -1, "lowest of five is -1");
    eq(ranks.E.ibr, 1, "highest is +1");
    eq(ranks.B.ibr, ranks.C.ibr, "ties share a score");
    eq(ranks.B.ibr, -0.25, "ties take their mean position");
    ok(!ranks.F, "a missing value is not ranked");
    ok(ranks.A.ins == null, "a key on fewer than five names is not ranked");
    // The ledger keeps the ranks only on rows near enough to the bar to move.
    const SL = Lg.emptyLedger();
    const shadowRun = { et: "11:00", rows: ["AA", "BB", "CC", "DD", "EE"].map((s, i) => ({ ...runRow(s, [5, 3, 1, 0.5, -2][i]), shadow: { ibr: i } })) };
    Lg.appendRunLedger(SL, shadowRun, days[0]);
    const shRows = Lg.joinedRows(SL, emptyOutcomesState());
    const shOf = (s) => shRows.find((r) => r.s === s)?.sh;
    ok(shOf("AA")?.ibr === -1 && shOf("BB") && !shOf("DD"), "rows 1.5+ points from the bar keep their ranks, far-off rows do not");
  }
  {
    const shadow = { keys: [
      { key: "ibr", read: { 10: { days: 25, ic: -0.05, half1: -0.04, half2: -0.06 } } },
      { key: "ins", read: { 10: { days: 25, ic: 0.08, half1: 0.07, half2: 0.09 } } },
      { key: "fls", read: { 10: { days: 25, ic: 0.06, half1: -0.02, half2: 0.1 } } },
      { key: "csh", read: { 10: { days: 12, ic: 0.2, half1: 0.2, half2: 0.2 } } },
      { key: "hfp", read: { 10: { days: 30, ic: 0.01, half1: 0.01, half2: 0.01 } } },
      { key: "made-up", read: { 10: { days: 30, ic: 0.3, half1: 0.3, half2: 0.3 } } },
    ] };
    const adds = Ch.addCandidates(shadow);
    eq(adds.map((a) => `${a.key}:${a.value}`), ["ins:1", "ibr:-1"], "only steady reads with enough days and a known key, strongest first");
    const withAdds = Ch.candidateSpecs({ modelRows: 250, shadow });
    eq(withAdds.map((m) => m.id), ["ev-gate:", "add:ins:+", "add:ibr:-", "bar:5", "bar:3.5"], "add challengers sit after the value gate");
    ok(/Add .*lower is better/.test(Ch.specLabel(withAdds[2])), "the label says which way the input points");
  }
  eq(Ch.challengerTakes({ ...base, xv: 0.5 }, { kind: "ev-gate" }), true);
  eq(Ch.challengerTakes(base, { kind: "bar", value: 5.5 }), false);
  eq(Ch.challengerTakes({ ...base, cls: "gate", out: "gate:losing-streak" }, { kind: "base" }), false, "a gated name is not in the replica");
  eq(Ch.challengerTakes({ ...base, cls: "gate", out: "gate:losing-streak" }, { kind: "rule-off", key: "losing-streak" }), true, "switching the rule off lets it through");
  eq(Ch.challengerTakes(base, { kind: "skip", key: "call/risk-off" }), false);
  eq(Ch.challengerTakes({ ...base, cls: "open" }, { kind: "base" }), false, "an already-open name is never re-entered");
  eq(Ch.challengerTakes({ ...base, cls: "held", out: "held:ai-wait" }, { kind: "base" }), false, "a watch idea held back by a rule never traded: not in the replica");
  eq(Ch.challengerTakes({ ...base, cls: "held", out: "held:ai-wait" }, { kind: "rule-off", key: "ai-wait" }), true, "switching that rule off trades it");
  eq(Ch.challengerTakes({ ...base, tot0: 5, cls: "below-bar", bar0: 6 }, { kind: "base" }), false, "under the run's raised bar: the replica does not take it");
  eq(Ch.challengerTakes({ ...base, tot0: 6.5, cls: "below-bar", bar0: 6 }, { kind: "base" }), true, "over the run's own base bar (the loop's bar kept it out): the replica takes it");
  eq(Ch.challengerTakes({ ...base, tot0: 5, cls: "pick", bar0: 4 }, { kind: "bar", value: 5.5 }), false, "a bar challenger uses its own bar");
  // No new trade in a name while the last one is open.
  const bt = Ch.bookTrades([
    { d: "2026-06-01", et: "11:00", s: "A", side: "call", cls: "pick", tot0: 5, opt: { net: 10, days: 2 } },
    { d: "2026-06-01", et: "15:30", s: "A", side: "call", cls: "pick", tot0: 5, opt: { net: 10, days: 2 } },
    { d: "2026-06-02", et: "11:00", s: "A", side: "call", cls: "pick", tot0: 5, opt: { net: 10, days: 2 } },
    { d: "2026-06-03", et: "11:00", s: "A", side: "call", cls: "pick", tot0: 5, opt: { net: 10, days: 2 } },
    { d: "2026-06-04", et: "11:00", s: "A", side: "call", cls: "pick", tot0: 5, opt: { net: 10, days: 2 } },
  ], (r) => Ch.challengerTakes(r, { kind: "base" }));
  eq(bt.map((t) => t.d), ["2026-06-01", "2026-06-04"], "held for its two sessions, then free again");
  // A challenger that drops the names a bad input pushed over the bar.
  const cRows = [];
  const cdays = sessions("2026-01-05", 160);
  cdays.forEach((d, di) => {
    for (let j = 0; j < 8; j++) {
      const badVote = j < 3 ? 2 : 0;
      const net = badVote ? -40 + (di % 5) : 20 + ((di + j) % 7);
      cRows.push({ d, et: "11:00", s: `N${di}_${j}`, side: "call", cls: "pick", out: "pick:single", tot0: 5, tot: 5, mk: "neutral", sig: { bad: badVote }, opt: { res: net > 0 ? "tp" : "stop", net, days: 1 } });
    }
  });
  const goodCh = Ch.judgeChallenger(cRows, { id: "mute:bad", kind: "mute", key: "bad", start: cdays[0], startEt: "10:00" }, { trials: 3 });
  eq(goodCh.status, "ready", JSON.stringify(goodCh.checks));
  ok(goodCh.diff > 20 && goodCh.trades === 630 && goodCh.baseTrades === 1008, `mute beats the replica on its first 126 sessions (${goodCh.diff})`);
  eq(goodCh.live, true, "a mute can be applied live by step 4");
  // Only runs after the build that started it: a 16:10 start leaves out that
  // day's runs, a start with no clock counts from the next day.
  eq(Ch.judgeChallenger(cRows, { id: "mute:bad", kind: "mute", key: "bad", start: cdays[0], startEt: "16:10" }, { trials: 3 }).trades, 630, "the 11:00 run before a 16:10 start is not in its book");
  eq(Ch.judgeChallenger(cRows, { id: "mute:bad", kind: "mute", key: "bad", start: cdays[120] }, { trials: 3 }).trades, 39 * 5, "a start without a clock counts from the next day");
  eq([goodCh.tNeed, goodCh.blocks], [3, 26], "126 sessions are 26 blocks, and the bar is t 3");
  ok(Ch.judgeChallenger(cRows, { id: "mute:bad", kind: "mute", key: "bad", start: cdays[0], startEt: "10:00" }, { trials: 40 }).tNeed > 3.2, "with forty tries behind it the trials bar is the higher one");
  {
    // Judged once, on the build that has its 126 sessions finished: a good
    // read before that is only something to watch.
    const at = (n) => Ch.judgeChallenger(cRows.filter((r) => r.d <= cdays[n - 1]), { id: "mute:bad", kind: "mute", key: "bad", start: cdays[0], startEt: "10:00" }, { trials: 3 });
    eq([at(29), at(30), at(145), at(146)].map((j) => [j.status, j.watch]), [["running", false], ["running", true], ["running", true], ["ready", false]]);
    eq(at(146).diff, at(160).diff, "later sessions change nothing in the verdict");
  }
  const worse = Ch.judgeChallenger(cRows, { id: "bar:5.5", kind: "bar", value: 5.5, start: cdays[0] }, { trials: 3 });
  eq(worse.trades, 0);
  eq(worse.status, "no-edge", "nothing to show on its judging day: no edge");
  const young = Ch.judgeChallenger(cRows.slice(0, 70 * 8), { id: "mute:bad", kind: "mute", key: "bad", start: cdays[50] }, { trials: 3 });
  eq(young.status, "running", "judged only on runs after it started: 20 sessions is not enough");
  eq(young.sessions, 19, "a start with no clock counts from the next day");
  ok(!young.checks.sessions, "the sessions check fails");
  // Menu order follows the diagnosis.
  const menu = Ch.candidateSpecs({ diagnosis: { inputs: [{ key: "late", status: "against", w20: { days: 20 } }, { key: "good", status: "working", w20: { days: 20 } }], losses: { worst: [{ feature: "side x market", value: "put / risk-off", lossRate: 80 }] } }, scorecard: { gates: { gates: [{ gate: "crowd-squeeze", verdict: "costing" }] } }, modelRows: 250 });
  eq(menu.map((m) => m.id), ["mute:late", "rule-off:crowd-squeeze", "skip:put/risk-off", "ev-gate:", "up:good", "bar:5", "bar:3.5"]);
  // Stepping: a new challenger only with a weekly report, three at most.
  const book = Ch.emptyChallengers();
  const diag = { inputs: [{ key: "bad", status: "against", w20: { days: 20 } }] };
  const upTo = (i) => cRows.filter((r) => r.d <= cdays[i]);
  let step = Ch.stepChallengers(book, { rows: upTo(0), diagnosis: diag, today: cdays[0], startNew: false });
  eq(book.active.length, 0, "nothing starts without a report");
  step = Ch.stepChallengers(book, { rows: upTo(0), diagnosis: diag, today: cdays[0], startNew: true });
  eq(step.started.id, "mute:bad");
  eq(book.trials, 1);
  Ch.stepChallengers(book, { rows: upTo(5), diagnosis: diag, today: cdays[5], startNew: true });
  Ch.stepChallengers(book, { rows: upTo(10), diagnosis: diag, today: cdays[10], startNew: true });
  Ch.stepChallengers(book, { rows: upTo(15), diagnosis: diag, today: cdays[15], startNew: true });
  eq(book.active.length, 3, "three at most");
  eq(book.active.map((x) => x.id), ["mute:bad", "bar:5", "bar:3.5"]);
  eq(book.trials, 3, "a full book starts nothing new");
  step = Ch.stepChallengers(book, { rows: upTo(45), diagnosis: diag, today: cdays[45], startNew: false });
  ok(!step.ready.length && step.running.find((r) => r.id === "mute:bad")?.watch === true, "after 45 sessions the mute is worth watching, not passed");
  ok(book.done.some((x) => x.id === "bar:5"), "the bar at 5 took the same names as the replica (every name is a 5): no edge, dropped early");
  {
    // The ledger holds 90 run days and a test needs 146: from here the rows
    // before that are gone, as they are live, and the trades kept with the
    // challenger stand in for them. The verdict is the one the whole history gives.
    const spec = JSON.parse(JSON.stringify(book.active.find((x) => x.id === "mute:bad")));
    const whole = Ch.judgeChallenger(upTo(147), { ...spec, kept: undefined }, { trials: 3 });
    for (let i = 46; i <= 147; i++) step = Ch.stepChallengers(book, { rows: upTo(i).filter((r) => r.d > cdays[i - 90 < 0 ? 0 : i - 90]), diagnosis: diag, today: cdays[i], startNew: false });
    const got = book.done.find((x) => x.id === "mute:bad");
    ok(got && !got.kept && got.end === cdays[146], "judged on its set day, the kept trades dropped");
    const { sessions: _a, ...a } = got.result, { sessions: _b, ...b } = whole;
    eq(a, b, "the same verdict as with every row still there");
  }
  ok(!book.active.some((x) => x.id === "mute:bad"), "finished, verdict kept");
  ok(step.ready.some((r) => r.id === "mute:bad"), "a judged challenger that passed is listed as ready");
  const after = Ch.stepChallengers(book, { rows: upTo(147).filter((r) => r.d > cdays[57]), diagnosis: diag, today: cdays[147], startNew: true });
  ok(!after.started || after.started.id !== "mute:bad", "the same change is not tried again right away");
  eq(Ch.parseChallengers({ active: [{ id: "x", kind: "nope", start: "2026-01-01" }, { id: "mute:a", kind: "mute", key: "a", start: "2026-01-01" }], done: [null], trials: 7 }).active.length, 1, "bad entries dropped");
  ok(view.challengers && view.challengers.trials >= 1, `the fixture started challengers with its weekly reports (${view.challengers?.trials})`);
  ok(view.challengers.replica.trades > 0, "the replica book traded");

  // ---- step 4: self-tuning ------------------------------------------------------------------
  {
  // K1: the switch.
  eq(Tn.tuneMode({}), "shadow", "unset is shadow");
  eq(Tn.tuneMode({ SELF_TUNE: "on" }), "on");
  eq(Tn.tuneMode({ SELF_TUNE: "0" }), "off");
  eq(Tn.tuneMode({ SELF_TUNE: "on", LOOP: "0" }), "off", "LOOP=0 stops self-tuning too");
  // Settings are clamped to the limits.
  eq(Tn.cleanSettings({ weights: { a: 3, b: 0.2, c: 0, d: -1, e: 1, "../x": 1.2, "P:f": 1.3, "P:zz": 1.2 }, evGate: "yes", bar: 10 }),
    { weights: { "P:f": 1.3, a: 1.5, b: 0.5, c: 0, d: 0 }, evGate: false, bar: 6 });
  eq(Tn.cleanSettings({ bar: 2 }).bar, 3.5);
  ok(Tn.isBaseSettings({ weights: { a: 1 } }) && !Tn.isBaseSettings({ evGate: true }));
  // The delta method, bounded, never flipping the side.
  eq(Tn.loopDelta({ rsiMomentum: 2 }, { f: 2 }, { rsiMomentum: 0, "P:f": 1.5 }), { delta: -1, parts: { rsiMomentum: -2, "P:f": 1 } });
  eq(Tn.loopDelta({ a: 5, b: 5 }, null, { a: 0, b: 0 }).delta, -2, "all weights together move a name at most 2 points");
  eq(Tn.loopDelta({ a: 1 }, null, {}).delta, 0);
  eq([Tn.tunedTotal(5, -1), Tn.tunedTotal(2, -3), Tn.tunedTotal(-5, 1), Tn.tunedTotal(-1, 2), Tn.tunedTotal(5, 0)], [4, 0, -4, 0, 5]);
  eq([Tn.loopTradeBar(4, 5), Tn.loopTradeBar(5.5, 5), Tn.loopTradeBar(4, 3.5), Tn.loopTradeBar(5, 3.5), Tn.loopTradeBar(4, null)], [5, 5.5, 3.5, 5, 4], "the loop bar never undercuts a raised edge-governor bar");
  // The run plan: null unless switched on past the floor date.
  const tState = Loop.emptyLoopState();
  eq(Tn.loopLivePlan(tState, { mode: "shadow", today: "2026-12-10" }), null, "shadow: no live plan");
  eq(Tn.LIVE_FLOOR, "2026-11-16", "the floor is the day the Owner lifted the Dec 7 lock");
  eq(Tn.loopLivePlan(tState, { mode: "on", today: "2026-11-13" }), null, "on, but before the floor date: no live plan");
  ok(Tn.loopLivePlan(tState, { mode: "on", today: "2026-11-16" }), "on at the floor date: a live plan");
  const basePlan = Tn.loopLivePlan(tState, { mode: "on", today: "2026-12-07" });
  ok(basePlan && basePlan.version === 0 && basePlan.tuned === false, "on past the floor: the base version, nothing tuned");

  // S3 / S4: each input is judged once per 126 sessions, both halves.
  const evDays = sessions("2026-05-04", 130);
  const evRows = [];
  evDays.forEach((d, di) => {
    for (let j = 0; j < 10; j++) {
      const good = j - 5, bad = 4 - j;
      evRows.push({ d, et: "11:00", s: `E${j}`, side: "call", y5: good * 0.8 + Math.sin(j * 5 + di) * 2, sig: { good, bad } });
    }
  });
  const read = (rows, opts = { today: "2026-12-04" }) => Tn.inputEvidence(Tn.mergeInputDays([], rows), opts);
  const evTests = {}, evid = read(evRows, { tests: evTests, today: "2026-12-04" });
  eq(evid.good.proven, "up");
  eq(evid.bad.proven, "down");
  ok(evid.good.days === 130 && evid.good.h1 > 0 && evid.good.h2 > 0);
  ok(evid.good.t >= 3 && evid.good.q <= 0.1 && evid.bad.t <= -3, "a proven input carries its t and q");
  {
    const upToDay = (n) => evRows.filter((r) => r.d <= evDays[n - 1]);
    const e39 = read(upToDay(39)), e125 = read(upToDay(125));
    eq([e39.good.watch, e39.good.proven, e125.good.watch, e125.bad.watch, e125.good.proven], [null, null, "up", "down", null], "before 126 sessions a strong read is only watched");
    // The verdict stands, whatever the next sessions say, until 126 new ones are in.
    eq([evTests.good.on, evTests.good.n, evTests.good.verdict], ["2026-12-04", 1, "up"]);
    const flip = sessions("2026-12-07", 126).flatMap((d, di) => Array.from({ length: 10 }, (_, j) => ({ d, et: "11:00", s: `E${j}`, side: "call", y5: (5 - j) * 0.8 + Math.sin(j * 5 + di) * 2, sig: { good: j - 5, bad: 4 - j } })));
    const next = (n, today) => read([...evRows, ...flip.slice(0, n * 10)], { tests: evTests, today });
    const mid = next(125, "2027-05-28");
    eq([mid.good.proven, mid.good.days, mid.good.watch, evTests.good.n], ["up", 125, "down", 1], "125 sessions the other way: still up");
    const second = next(126, "2027-06-04");
    eq([second.good.proven, second.bad.proven, evTests.good.n, evTests.good.days], ["down", "up", 2, 126], "the second test reads the new sessions only");
    // The day-by-day log outlives the ledger's 90 run days.
    const log = Tn.mergeInputDays(Tn.mergeInputDays([], upToDay(100)), evRows.filter((r) => r.d > evDays[60]));
    eq(log, Tn.mergeInputDays([], evRows), "days the ledger dropped are kept as they were");
  }
  {
    // Four tries to earn a place: an input that never proved itself is done,
    // one that did is tested on for as long as it keeps passing.
    const all = sessions("2026-05-04", 126 * 6), tests = {};
    const days = all.map((d, i) => ({ d, ic: { luck: (Math.floor(i / 5) % 2 ? 1 : -1) * 0.1 + 0.01, real: 0.2 + 0.05 * Math.sin(i), late: i < 126 * 3 ? (Math.floor(i / 5) % 2 ? 0.1 : -0.1) : 0.2 + 0.05 * Math.sin(i) } }));
    let e = null;
    for (let k = 1; k <= 6; k++) e = Tn.inputEvidence(days.slice(0, 126 * k), { tests, today: all[126 * k - 1] });
    eq([tests.luck.n, tests.luck.verdict, e.luck.over, e.luck.proven, e.luck.watch], [4, null, true, null, null], "no fifth try");
    eq([tests.real.n, tests.real.verdict, e.real.over ?? false], [6, "up", false], "a proven input is still tested");
    eq([tests.late.n, tests.late.verdict], [6, "up"], "proven on its fourth try, tested on");
  }
  {
    // An average over the 0.03 line in both halves that swings from day to
    // day: the old rule called it proven, the t value does not.
    const shaky = [];
    evDays.forEach((d, di) => { for (let j = 0; j < 10; j++) shaky.push({ d, et: "11:00", s: `E${j}`, side: "call", y5: j, sig: { swing: (Math.floor(di / 5) % 5 < 3 ? 1 : -1) * (j - 5) } }); });
    const e = read(shaky).swing;
    ok(e.avg >= 0.03 && e.h1 > 0 && e.h2 > 0 && Math.abs(e.t) < 3, `fixture shape ${JSON.stringify(e)}`);
    eq(e.proven, null, "a large average with a small t is not proven");
  }
  {
    // Forty noise inputs, 130 sessions, the same one-in-ten false-find limit:
    // the check runs over every input together. (Many more, checked at every
    // step: scripts/pass-rule-smoke.mjs.)
    let seed = 11; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const noise = [];
    sessions("2026-05-04", 130).forEach((d) => { for (let j = 0; j < 40; j++) noise.push({ d, et: "11:00", s: `N${j}`, side: "call", y5: rnd() - 0.5, sig: Object.fromEntries(Array.from({ length: 40 }, (_, k) => [`k${k}`, rnd() - 0.5])) }); });
    const ev = Object.values(read(noise));
    eq(ev.length, 40);
    ok(ev.filter((x) => x.proven).length === 0, "none of forty noise inputs is proven");
  }
  let wts = {};
  const firstStep = Tn.proposeWeights(wts, evid);
  eq(firstStep.weights, { bad: 0, good: 1.1 }, "a proven input moves 0.1; one pointing the wrong way is muted");
  ok(firstStep.changes.every((c) => typeof c.why === "string" && c.why.length > 10));
  for (let i = 0; i < 20; i++) wts = Tn.proposeWeights(wts, evid).weights;
  ok(wts.good > 1.1 && wts.good <= Tn.W_MAX, `the weight settles under the cap (${wts.good})`);
  const target = Math.min(1.5, 1 + 5 * evid.good.avg * (130 / 190));
  ok(Math.abs(wts.good - Math.round(target * 100) / 100) <= 0.1, "it stops at the shrunk target");
  eq(Tn.proposeWeights({ good: 1.3 }, {}).weights, { good: 1.2 }, "no longer proven: eases back 0.1 a week");
  eq(Tn.proposeWeights({ bad: 0 }, { bad: { days: 45, avg: 0.01, h1: 0.01, h2: 0.0, proven: null } }).weights, { bad: 0.5 }, "a muted input that recovers comes back at 0.5");
  eq(Tn.proposeWeights({ bad: 0 }, { bad: { days: 45, avg: -0.01, h1: 0.01, h2: -0.02, proven: null } }).weights, { bad: 0 }, "still pointing the wrong way in one half: stays muted");
  eq(Tn.proposeWeights({}, evid, { pins: { good: 0 } }).weights.good, 0, "an approved setting wins");
  eq(Tn.proposeWeights({ good: 1.2 }, evid, { held: new Set(["good"]) }).weights.good, 1.2, "a held input stays where it is");

  // K4: the freeze.
  const cl = (n, outcome, pnl, day) => Array.from({ length: n }, (_, i) => ({ outcome, optionPnlPct: pnl, exitDate: `2026-12-${String(day + i).padStart(2, "0")}T20:00:00Z` }));
  eq(Tn.freezeRead(cl(6, "loss", -50, 10)).hit, "6 losses in a row");
  eq(Tn.freezeRead([...cl(5, "loss", -50, 10), ...cl(1, "win", 25, 20)]).hit, null);
  ok(/averaged/.test(Tn.freezeRead([...cl(8, "win", 25, 1), ...cl(12, "loss", -40, 9)].map((c, i) => ({ ...c, outcome: i % 3 ? "loss" : "win" }))).hit || ""), "20 trades averaging under -10% freezes");
  eq(Tn.freezeRead(cl(6, "loss", -50, 10), { since: "2026-12-14" }).streak, 2, "only trades since tuning went live count");
  eq(Tn.freezeRead([{ outcome: "loss", optionPnlPct: -50, counted: false, exitDate: "2026-12-10" }]).trades, 0, "uncounted closes are left out");

  // K2: the undo test on the same runs.
  const uDays = sessions("2026-12-07", 25);
  const mkU = (tunedNet, baseNet) => {
    const rows = [];
    uDays.forEach((d, i) => {
      rows.push({ d, et: "11:00", s: `T${i}`, side: "call", tot: 5, tot0: 3.5, cls: "pick", out: "pick:actionable", opt: { net: tunedNet, days: 1 } });
      rows.push({ d, et: "11:00", s: `B${i}`, side: "call", tot: 3.6, tot0: 4.6, cls: "below-bar", out: "below-bar", opt: { net: baseNet, days: 1 } });
    });
    return rows;
  };
  const vLive = { d: uDays[0], et: "11:00" };
  const uBad = Tn.undoRead(mkU(-30, 20), vLive);
  eq(uBad.status, "undo", JSON.stringify(uBad));
  eq(uBad.trades, 15);
  eq(Tn.undoRead(mkU(10, 12), vLive).status, "kept", "trailing by 2 points is kept");
  eq(Tn.undoRead(mkU(-30, 20).filter((r) => r.d <= uDays[9]), vLive).status, "watching", "under 15 decided trades it waits");
  eq(Tn.undoRead(mkU(-30, 20), null), null, "no tuned streak, no test");
  {
    // The test reads the NEWEST 15 decided trades of the streak.
    const early = mkU(-30, 20).filter((r) => r.d <= uDays[11]);
    const late = mkU(10, 12).filter((r) => r.d > uDays[11]);
    eq(Tn.undoRead([...early, ...late], vLive).status, "undo", "12 good days after 12 bad: the newest 15 still trail");
    const late2 = mkU(10, 12).filter((r) => r.d > uDays[8]);
    eq(Tn.undoRead([...mkU(-30, 20).filter((r) => r.d <= uDays[8]), ...late2], vLive).status, "kept", "16 good days: the newest 15 are all good");
    // A streak that began at 15:30 leaves that day's 11:00 run out.
    const mixed = [{ d: uDays[0], et: "11:00", s: "EARLY", side: "call", tot: 5, tot0: 5, cls: "pick", out: "pick:actionable", opt: { net: -90, days: 1 } }, ...mkU(10, 12).filter((r) => r.d > uDays[0])];
    eq(Tn.undoRead(mixed, { d: uDays[0], et: "15:30" }).avg, 10, "a run before the streak began is not one of its trades");
  }

  // A2: the Owner's clicks, validated before anything is stored.
  for (const bad of [{ act: "sell" }, { act: "approve" }, { act: "approve", target: "mute:../x" }, { act: "approve", target: "bar:9" }, { act: "restore", version: -1 }, { act: "restore", version: "x" }, { act: "restore", version: null }, { act: "restore", version: "" }, { act: "restore", version: false }, { act: "restore", version: true }, { act: "restore", version: [] }, { act: "restore", version: 1.5 }, { act: "restore" }, null]) {
    ok(Tn.applyLoopControlRequest(null, bad).error, `refused: ${JSON.stringify(bad)}`);
  }
  ok(Tn.applyLoopControlRequest(null, { act: "approve", target: "bar:3.5" }).ok);
  ok(Tn.applyLoopControlRequest(null, { act: "restore", version: "3" }).ok && Tn.applyLoopControlRequest(null, { act: "restore", version: 0 }).ok, "a version number or its digits");
  let ctl = Tn.emptyLoopControl();
  ctl = Tn.applyLoopControlRequest(ctl, { act: "approve", target: "ev-gate" }, { at: "2026-12-08T15:00:00Z", by: "owner" }).doc;
  ctl = Tn.applyLoopControlRequest(ctl, { act: "decline", target: "mute:rsiMomentum" }, { at: "2026-12-08T15:01:00Z", by: "owner" }).doc;
  const ms0 = Date.parse("2026-12-08T15:00:00Z");
  eq(ctl.actions.map((a) => a.seq), [ms0, ms0 + 60000], "numbered by the clock, so a reset file cannot restart below the bake's last number");
  eq(Tn.readLoopControlDoc(JSON.stringify({ seq: 9, actions: [{ seq: 3, act: "undo" }, { seq: 4, act: "approve", target: "nope" }, { act: "undo" }] })).actions.length, 1, "bad entries dropped");
  eq(Tn.readLoopControlDoc(Buffer.from(JSON.stringify(ctl))).seq, ms0 + 60000, "reads a byte body");
  {
    // A control file lost after the bake saw 57 clicks: the next click still lands.
    const lost = Tn.emptyTune();
    lost.lastSeq = 57;
    const fresh = Tn.applyLoopControlRequest(Tn.emptyLoopControl(), { act: "approve", target: "ev-gate" }, { at: "2026-12-20T15:00:00Z" }).doc;
    Tn.stepTune(lost, { mode: "shadow", today: "2026-12-21", rows: [], control: fresh });
    eq(lost.approvals["ev-gate"]?.state, "approved", "a click after a reset is applied");
  }
  let big = Tn.emptyLoopControl();
  for (let i = 0; i < Tn.ACTIONS_KEEP + 5; i++) big = Tn.applyLoopControlRequest(big, { act: "undo" }, { at: "2026-12-08T15:00:00Z" }).doc;
  eq(big.actions.length, Tn.ACTIONS_KEEP, "the action log is capped");

  // The weekly step end to end: shadow, on before the floor, live.
  const sh = Tn.emptyTune();
  let tv = Tn.stepTune(sh, { mode: "shadow", today: "2026-11-20", rows: evRows, weekly: true });
  ok(tv.mode === "shadow" && !tv.live && sh.versions.length === 1 && sh.current === 0, "shadow never makes a live version");
  eq(sh.shadow.settings.weights, { bad: 0, good: 1.1 }, "shadow keeps what it would apply");
  Tn.stepTune(sh, { mode: "shadow", today: "2026-11-27", rows: evRows, weekly: true });
  eq(sh.shadow.settings.weights.good, 1.2, "the shadow path builds week on week");
  const early = Tn.emptyTune();
  Tn.stepTune(early, { mode: "on", today: "2026-11-13", rows: evRows, weekly: true });
  ok(early.versions.length === 1 && early.shadow, "switched on before the floor date behaves like shadow");
  const tn = Tn.emptyTune();
  tv = Tn.stepTune(tn, { mode: "on", today: "2026-12-11", rows: evRows, weekly: true });
  ok(tv.live && tn.current === 1 && tn.versions[1].by === "loop", "live: the week's step becomes v1");
  eq(tn.versions[1].settings.weights, { bad: 0, good: 1.1 });
  ok(tn.liveSince === "2026-12-11");
  Tn.stepTune(tn, { mode: "on", today: "2026-12-12", rows: evRows, weekly: false });
  eq(tn.current, 1, "no weekly report, no self-made step");
  // An approval lands at the next build, by the Owner, without waiting for the week.
  tv = Tn.stepTune(tn, { mode: "on", today: "2026-12-14", rows: evRows, control: ctl });
  ok(tn.current === 2 && tn.versions.at(-1).by === "owner" && tn.versions.at(-1).settings.evGate === true, "the approved value gate is v2");
  eq(tn.approvals["mute:rsiMomentum"].state, "declined");
  eq(tn.lastSeq, ms0 + 60000);
  Tn.stepTune(tn, { mode: "on", today: "2026-12-15", rows: evRows, control: ctl });
  eq(tn.current, 2, "an action is applied once");
  // The Owner's undo: back to v1's settings, the gate held and its approval declined.
  ctl = Tn.applyLoopControlRequest(ctl, { act: "undo" }, { at: "2026-12-15T15:00:00Z", by: "owner" }).doc;
  Tn.stepTune(tn, { mode: "on", today: "2026-12-16", rows: evRows, control: ctl });
  ok(tn.current === 3 && tn.versions.at(-1).settings.evGate === false && Tn.sameSettings(tn.versions.at(-1).settings, tn.versions[1].settings), "undo restores the version before");
  eq(tn.approvals["ev-gate"].state, "declined");
  ok(tn.held["ev-gate"], "what the undone version changed is held");
  // Restore v2: the gate comes back and its approval follows.
  ctl = Tn.applyLoopControlRequest(ctl, { act: "restore", version: 2 }, { at: "2026-12-16T15:00:00Z", by: "owner" }).doc;
  Tn.stepTune(tn, { mode: "on", today: "2026-12-17", rows: evRows, control: ctl });
  ok(tn.current === 4 && tn.versions.at(-1).settings.evGate === true, "restore makes a new version with v2's settings");
  eq(tn.approvals["ev-gate"].state, "approved");
  Tn.stepTune(tn, { mode: "on", today: "2026-12-18", rows: evRows });
  eq(tn.current, 4, "a restored version stays put");
  // Undo of an undo brings back what the undo took away (it does not leave
  // a second version that the next step undoes again).
  {
    const uu = Tn.emptyTune();
    Tn.stepTune(uu, { mode: "on", today: "2026-12-11", rows: [] });
    let c2 = Tn.applyLoopControlRequest(Tn.emptyLoopControl(), { act: "approve", target: "ev-gate" }, { at: "2026-12-11T15:00:00Z" }).doc;
    Tn.stepTune(uu, { mode: "on", today: "2026-12-14", rows: [], control: c2 });
    eq([uu.current, uu.versions.at(-1).settings.evGate], [1, true]);
    c2 = Tn.applyLoopControlRequest(c2, { act: "undo" }, { at: "2026-12-14T15:00:00Z" }).doc;
    Tn.stepTune(uu, { mode: "on", today: "2026-12-15", rows: [], control: c2 });
    ok(uu.current === 2 && uu.versions.at(-1).undoOf === 1 && !uu.versions.at(-1).settings.evGate, "v2 undoes v1");
    c2 = Tn.applyLoopControlRequest(c2, { act: "undo" }, { at: "2026-12-15T15:00:00Z" }).doc;
    Tn.stepTune(uu, { mode: "on", today: "2026-12-16", rows: [], control: c2 });
    ok(uu.current === 3 && uu.versions.at(-1).settings.evGate === true && uu.versions.length === 4, "undoing v2 brings the gate back, in one version");
    eq(uu.approvals["ev-gate"].state, "approved", "and its approval");
    ok(!uu.held["ev-gate"], "and lifts its hold");
    Tn.stepTune(uu, { mode: "on", today: "2026-12-17", rows: [] });
    eq(uu.current, 3, "it stays");
    // Approving a second trade bar replaces the first; the newest click wins.
    let c3 = Tn.applyLoopControlRequest(c2, { act: "approve", target: "bar:5" }, { at: "2026-12-17T15:00:00Z" }).doc;
    c3 = Tn.applyLoopControlRequest(c3, { act: "approve", target: "bar:4.5" }, { at: "2026-12-17T15:01:00Z" }).doc;
    c3 = Tn.applyLoopControlRequest(c3, { act: "approve", target: "bar:5" }, { at: "2026-12-17T15:02:00Z" }).doc;
    Tn.stepTune(uu, { mode: "on", today: "2026-12-17", rows: [], control: c3 });
    eq(uu.versions.at(-1).settings.bar, 5, "the latest bar click wins");
    eq(Object.keys(uu.approvals).filter((k) => k.startsWith("bar:")), ["bar:5"], "only one bar stays approved");
  }
  // State round-trips.
  const tRound = Tn.parseTune(JSON.parse(JSON.stringify(tn)));
  eq(tRound.versions.map((v) => v.n), tn.versions.map((v) => v.n));
  eq(tRound.approvals, tn.approvals);
  eq(Tn.parseTune({ versions: [{ n: 3, settings: { weights: { x: 9 } } }], current: 3, approvals: { "../x": { state: "approved", d: "x" } } }).versions.map((v) => v.n), [0, 3], "the base version is always kept");
  eq(Tn.parseTune({ versions: [{ n: 1, settings: {}, check: { status: "watching", trades: "<img src=x>", need: 15 } }] }).versions[1].check, { status: "watching", need: 15 }, "a stored check keeps numbers only");
  eq(Tn.parseTune({ versions: [{ n: 1, settings: {}, check: { status: "<b>" } }] }).versions[1].check, null);
  // K2 end to end: a live version whose trades trail the base rules undoes itself.
  const au = Tn.emptyTune();
  Tn.stepTune(au, { mode: "on", today: "2026-12-07", rows: evRows, weekly: true });
  Tn.markVersionLive(au, au.current, uDays[0], "11:00");
  eq(au.streak, { d: uDays[0], et: "11:00" }, "the first run on tuned settings starts the streak");
  tv = Tn.stepTune(au, { mode: "on", today: uDays[24], rows: mkU(-30, 20) });
  ok(au.versions.at(-1).by === "auto-undo" && Tn.isBaseSettings(au.versions.at(-1).settings), "auto-undo goes back to the base settings");
  ok(au.held["w:good"] && au.held["w:bad"], "the undone weights are held for 60 sessions");
  eq(au.versions.find((v) => v.n === 1).check.status, "undo");
  eq(au.streak, null, "back on the base settings: the streak is over");
  Tn.markVersionLive(au, au.current, uDays[24], "11:00");
  eq(au.streak, null, "a run on base settings starts no streak");
  {
    // Weekly steps make new versions; the streak, and the test, span them.
    const ws = Tn.emptyTune();
    Tn.stepTune(ws, { mode: "on", today: "2026-12-07", rows: evRows, weekly: true });
    Tn.markVersionLive(ws, ws.current, uDays[0], "11:00");
    Tn.stepTune(ws, { mode: "on", today: uDays[5], rows: evRows, weekly: true });
    ok(ws.current === 2, "the next week's step is v2");
    Tn.markVersionLive(ws, ws.current, uDays[6], "11:00");
    eq(ws.streak, { d: uDays[0], et: "11:00" }, "v2 continues the streak");
    Tn.stepTune(ws, { mode: "on", today: uDays[24], rows: [...mkU(-30, 20), ...evRows] });
    ok(ws.versions.at(-1).by === "auto-undo" && Tn.isBaseSettings(ws.versions.at(-1).settings), "the test judged the streak, not only v2's own trades");
  }
  // K4 end to end: frozen, no self-made step, the Owner's approval still lands.
  const fz = Tn.emptyTune();
  Tn.stepTune(fz, { mode: "on", today: "2026-12-07", rows: [] });
  const fzCtl = Tn.applyLoopControlRequest(Tn.emptyLoopControl(), { act: "approve", target: "bar:5" }, { at: "2026-12-16T15:00:00Z" }).doc;
  tv = Tn.stepTune(fz, { mode: "on", today: "2026-12-18", rows: evRows, weekly: true, closed: cl(6, "loss", -50, 10), control: fzCtl });
  ok(tv.frozen && /6 losses/.test(tv.frozen.why), "six losses since going live freeze self-changes");
  ok(fz.versions.at(-1).by === "owner" && fz.versions.at(-1).settings.bar === 5 && !Object.keys(fz.versions.at(-1).settings.weights).length, "frozen: the weekly step is skipped, the Owner's approval applies");
  tv = Tn.stepTune(fz, { mode: "on", today: "2026-12-21", rows: evRows, closed: [...cl(6, "loss", -50, 10), ...cl(1, "win", 25, 20)] });
  eq(tv.frozen, null, "a win lifts the freeze");
  // What waits on the Owner.
  const wt = Tn.emptyTune();
  eq(Tn.waitingItems(wt, { modelRows: 100 }).length, 0, "nothing while the count model is learning");
  const ready = { ready: [{ id: "mute:bad", kind: "mute", label: "Mute bad", live: true, diff: 4 }, { id: "rule-off:x", kind: "rule-off", live: false }, { id: "ev-gate:", kind: "ev-gate", live: true, diff: 3 }] };
  eq(Tn.waitingItems(wt, { modelRows: 250, challengers: ready }).map((w) => w.id), ["ev-gate", "mute:bad"], "the value gate once the model has 200 rows, plus live challengers that passed");
  wt.approvals["mute:bad"] = { state: "declined", d: "2026-12-08" };
  eq(Tn.waitingItems(wt, { modelRows: 250, challengers: ready, dates: sessions("2026-12-08", 10), today: sessions("2026-12-08", 10).at(-1) }).map((w) => w.id), ["ev-gate"], "a decline is not offered again soon");
  eq(Tn.waitingItems(wt, { modelRows: 250, challengers: ready, dates: sessions("2026-12-08", 70), today: sessions("2026-12-08", 70).at(-1) }).map((w) => w.id), ["ev-gate", "mute:bad"], "after 60 sessions it is offered again");
  // The bake hook carries the block into the view; shadow by default.
  ok(view.tune && view.tune.mode === "shadow" && view.tune.live === false, "the fixture's view shows self-tuning in shadow");
  ok(state.tune && state.tune.versions.length === 1, "the fixture made no live version");

  // The engine overlay (scripts/build.mjs applyLoopTuning + structuralVeto).
  const B = await import("./build.mjs");
  const pillarsOf = (rsi, f) => ({ technicals: { score: rsi, signals: [{ key: "rsiMomentum", score: rsi }] }, fundamentals: { score: f, signals: [{ key: "guidance", score: f }] } });
  const prepared = { regimeBand: "neutral", scored: [
    { sym: "AAA", total: 5, side: "call", pillars: pillarsOf(2, 3), data: {} },
    { sym: "BBB", total: 1.5, side: "call", pillars: pillarsOf(2, 0), data: {} },
    { sym: "CCC", total: -6, side: "put", preRegimeTotal: -6, tradeScore: -6, pillars: pillarsOf(-1, -2), data: {} },
  ] };
  const same = B.applyLoopTuning(prepared, null);
  ok(same.prepared === prepared && same.baseTotals === null, "no plan: the rows are the same object (rollback drill)");
  // Band 5 calls lost after costs; band 6 puts made money.
  // Spread over 45 run days: since calibration v3 the model is learning until
  // it holds 40 run days, whatever its rows.
  const runDay = (i) => new Date(Date.UTC(2026, 9, 1 + (i % 45))).toISOString().slice(0, 10);
  const negRows = [
    ...Array.from({ length: 260 }, (_, i) => ({ d: runDay(i), tot: 5, tot0: 5, side: "call", mk: "neutral", y5: 1, opt: { res: "stop", net: -20 } })),
    ...Array.from({ length: 100 }, (_, i) => ({ d: runDay(i), tot: -6, tot0: -6, side: "put", mk: "neutral", y5: 1, opt: { res: "tp", net: 30 } })),
  ];
  const evModel = fitCalibration(negRows, { before: "2026-12-23", useBase: true });
  const plan = { version: 3, settings: Tn.cleanSettings({ weights: { rsiMomentum: 0 }, evGate: true }), model: evModel, tuned: true, frozen: false };
  const tuned = B.applyLoopTuning(prepared, plan, { mk: "neutral" });
  const byS = Object.fromEntries(tuned.prepared.scored.map((r) => [r.sym, r]));
  eq(byS.AAA.total, 3, "muting a +2 vote takes 2 points off");
  eq(byS.AAA.recommendation.tier, "no-trade", "the tier follows the tuned total");
  eq(byS.BBB.total, 0, "the side never flips: clamped at zero");
  eq(byS.CCC.total, -5, "a put loses its bearish vote");
  eq([byS.CCC.preRegimeTotal, byS.CCC.tradeScore], [-5, -5]);
  eq(tuned.baseTotals, { AAA: 5, BBB: 1.5, CCC: -6 }, "the untuned totals go to the ledger");
  eq(prepared.scored[0].total, 5, "the input rows are not changed");
  ok(byS.AAA.loopTune.evBlock === true && B.structuralVeto(byS.AAA, "call") === "loop-ev", "a negative stated value is vetoed when the gate is on");
  ok(B.structuralVeto(byS.CCC, "put") === null, "the band 6 puts made money, so no veto");
  ok(tuned.odds["AAA:call"] && tuned.odds["AAA:call"].v === 3 && tuned.odds["AAA:call"].ev < 0, "stated odds ride back for the cards");
  const offGate = B.applyLoopTuning(prepared, { ...plan, settings: Tn.cleanSettings({ weights: { rsiMomentum: 0 } }) }, { mk: "neutral" });
  ok(!offGate.prepared.scored.some((r) => r.loopTune.evBlock), "no gate without the Owner's OK");
  const learningPlan = { ...plan, model: fitCalibration(negRows.slice(0, 50), { before: "2026-12-23", useBase: true }) };
  ok(!B.applyLoopTuning(prepared, learningPlan, { mk: "neutral" }).prepared.scored.some((r) => r.loopTune.evBlock), "no gate while the model is learning");
  // A side exists only past the trade bar off the market path.
  eq([byS.AAA.side, byS.BBB.side, byS.CCC.side], [null, null, "put"], "the side follows the tuned tier off the market path");
  // An event play is reviewed on its untuned grade: tuning may lower it, never lift it.
  const evRow = { sym: "EVP", total: 5, side: "call", preRegimeTotal: 5, timing: { eventPlay: { ok: true } }, pillars: pillarsOf(2, 0), data: {} };
  const lift = B.applyLoopTuning({ scored: [evRow] }, { ...plan, settings: Tn.cleanSettings({ weights: { rsiMomentum: 1.5 } }) }, { mk: "neutral" });
  eq([lift.prepared.scored[0].total, lift.prepared.scored[0].preRegimeTotal, lift.moved], [5, 5, 0], "an event play is not lifted");
  const lower = B.applyLoopTuning({ scored: [evRow] }, { ...plan, settings: Tn.cleanSettings({ weights: { rsiMomentum: 0.5 } }) }, { mk: "neutral" });
  eq([lower.prepared.scored[0].total, lower.prepared.scored[0].preRegimeTotal], [4, 4], "an event play can be lowered");
  // The market path has no regime pillar, so its weight is left out there.
  const mkRow = { sym: "MKT", total: 5, side: "call", tradeScore: 5, marketAdjustment: { state: "risk-on" }, pillars: { ...pillarsOf(0, 0), regime: { score: 1 } }, data: {} };
  const rg = B.applyLoopTuning({ scored: [mkRow] }, { ...plan, settings: Tn.cleanSettings({ weights: { "P:rg": 0 } }) }, { mk: "neutral" });
  eq([rg.prepared.scored[0].total, rg.moved], [5, 0], "the regime weight is ignored on the market path");
  const offMk = B.applyLoopTuning({ scored: [{ ...mkRow, marketAdjustment: null }] }, { ...plan, settings: Tn.cleanSettings({ weights: { "P:rg": 0 } }) }, { mk: "neutral" });
  eq(offMk.prepared.scored[0].total, 4, "and applies off it");
  eq(rg.prepared.scored[0].side, "call", "the market path keeps its own side");
  }

  // ---- files ----------------------------------------------------------------------------
  const dir = await mkdtemp(resolve(tmpdir(), "stonks-self-loop-"));
  try {
    const info = await Loop.writeLoopFiles(dir, state, view);
    eq(info.rows, 500);
    ok(info.stateBytes > 0 && info.viewBytes > 0);
    ok(info.viewBytes < 120000, `the view stays small for the browser (${info.viewBytes} bytes)`);
    const loaded = await Loop.loadLoopState(dir);
    eq(loaded.error, undefined);
    eq(loaded.state.ledger.rows, state.ledger.rows, "the ledger round-trips");
    eq(loaded.state.history, state.history);
    eq(loaded.state.runs, 50);
    const fresh = await Loop.loadLoopState(resolve(dir, "missing"));
    eq(fresh.fresh, true, "a missing file is a fresh start");
    eq(fresh.state.ledger.rows, []);
    await writeFile(resolve(dir, Loop.LOOP_STATE_KEY), "not json");
    const bad = await Loop.loadLoopState(dir);
    ok(bad.error && bad.state === null && bad.skip === true, "a file that does not parse skips the loop, so 90 days of ledger are not replaced by an empty one");
    await rm(resolve(dir, Loop.LOOP_STATE_KEY));
    await mkdir(resolve(dir, Loop.LOOP_STATE_KEY));
    const unreadable = await Loop.loadLoopState(dir);
    eq(unreadable.skip, true, "a file that cannot be read skips the loop");
    eq(unreadable.state, null, "and leaves the stored copy alone");
  } finally { await rm(dir, { recursive: true, force: true }); }
  eq(Loop.parseLoopState("[]"), null);
  eq(Loop.parseLoopState(JSON.stringify({ runs: "x", history: [{ d: "2026-11-10" }, null, { x: 1 }] })).history.length, 1, "bad history rows dropped");

  // ---- kill switch -----------------------------------------------------------------------
  eq(Loop.loopEnabled({}), true);
  eq(Loop.loopEnabled({ LOOP: "0" }), false);
  eq(Loop.loopEnabled({ LOOP: "off" }), false);
  eq(Loop.loopEnabled({ LOOP: " FALSE " }), false);
  eq(Loop.loopEnabled({ LOOP: "1" }), true);
  eq(Loop.loopOnRun(null, {}).added, 0, "no state, no run hook");

  // ---- keys ------------------------------------------------------------------------------
  for (const key of [Loop.LOOP_STATE_KEY, Loop.LOOP_VIEW_KEY]) {
    eq(isPremiumKey(key), true, `${key} is private`);
    eq(isRoleRestrictedKey(key), true);
    eq(roleClaimForKey(key), ["tr", "tp"], "Owner claims required");
    ok(isBakeOwnedKey(key) && OPTIONAL_BAKE_KEYS.includes(key), `${key} is bake-owned and optional`);
    eq(isLocalOnlyKey(key), false);
    eq(isDynamicBakeKey(key), false, "never delete-staled");
  }
  // The Owner's self-tuning clicks: private, written only by the request-time action.
  eq(roleClaimForKey(Tn.LOOP_CONTROL_KEY), ["tr", "tp"], "the control file needs the Owner claims");
  ok(REQUEST_TIME_EXCLUSIVE_KEYS.has(Tn.LOOP_CONTROL_KEY) && !isBakeOwnedKey(Tn.LOOP_CONTROL_KEY), "no workflow pushes or deletes the control file");

  // ---- render ----------------------------------------------------------------------------
  const { renderHtml, renderAppJs, renderStylesCss } = await import("./build.mjs");
  const app = renderAppJs({});
  ok(/function loadSelfLoop\(/.test(app), "app.js carries the loop loader");
  ok(/'regime','loop'[^\]]*\]\.indexOf\(view\)/.test(app), "the Owner Lab view switch accepts the loop view");
  ok(/data-owner-loop-refresh/.test(app), "refresh button is bound");
  ok(/\['loop', 'Self-improving loop'\]/.test(app), "the Evidence board lists the loop lane");
  ok(/dataUrl\('picks-loop\.json'\)/.test(app), "reads the view file, not the large state file");
  ok(!/picks-loop-state\.json/.test(app), "the browser never asks for the state file");
  ok(/\.slp-kpis \{/.test(renderStylesCss()), "stylesheet carries the view");
  const tmp = await mkdtemp(resolve(tmpdir(), "stonks-self-loop-html-"));
  try {
    const dataDir = resolve(tmp, "data"); await mkdir(dataDir);
    const html = await renderHtml({ symbols: ["AAPL"], builtAt: "Nov 9, 2026", builtAtIso: "2026-11-09T16:10:00Z", narratives: [], sectorOverviews: {}, spots: {}, dataDir });
    ok(/id="owner-tab-loop"/.test(html), "Owner Lab tab");
    ok(/id="owner-panel-loop"[^>]*hidden/.test(html), "panel starts hidden");
    ok(/id="self-loop-root"/.test(html), "panel root");
    ok(html.indexOf('id="owner-panel-loop"') > html.indexOf('id="owner-panel-regime"'), "panel sits after the Regime Lab");
  } finally { await rm(tmp, { recursive: true, force: true }); }

  console.log(`self-loop smoke: ok (${checks} checks)`);
}

if (process.argv[1] && /self-loop-smoke\.mjs$/.test(process.argv[1])) await main();
