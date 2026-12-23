#!/usr/bin/env node
// Event desk build D smoke: the five suggestion kinds, their spreads from a
// saved chain, the log, the score and the per-kind record. No AI or network.
// Run: node scripts/event-suggest-smoke.mjs
import assert from "node:assert/strict";
import { buildEventCards } from "../lib/event-desk.mjs";
import { SUGGEST_LIMITS, suggestOn, exitMsAfter, expiryFor, legMid, buildSuggestions, updateSuggestLog, suggestRecord, statusOf, suggestView } from "../lib/event-suggest.mjs";

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const NOW = "2026-12-08T16:00:00Z"; // Tue 11:00 ET
const EXP = Date.parse("2026-12-24T00:00:00Z") / 1000; // exit day Dec 22
const EXP_NEAR = Date.parse("2026-12-11T00:00:00Z") / 1000; // exits before the sale
// A chain with strikes every 5 around `spot`, IV-ish prices, a 4% spread.
function chainFor(spot, { exps = [EXP_NEAR, EXP], iv = 0.6 } = {}) {
  const out = {};
  for (const e of exps) {
    const rows = (type) => {
      const list = [];
      for (let K = Math.round(spot * 0.6 / 5) * 5; K <= spot * 1.4; K += 5) {
        const intr = Math.max(0, type === "c" ? spot - K : K - spot);
        const tv = spot * iv * 0.12 * Math.exp(-((K - spot) ** 2) / (2 * (spot * 0.15) ** 2));
        const mid = intr + tv;
        if (mid < 0.1) continue;
        list.push({ s: K, b: Math.round(mid * 0.98 * 100) / 100, a: Math.round(mid * 1.02 * 100) / 100, oi: 500, v: 50 });
      }
      return list;
    };
    out[e] = { c: rows("c"), p: rows("p") };
  }
  return { spot, chains: out };
}
const chains = { NVDA: chainFor(200), ADBE: chainFor(400), SPY: chainFor(600, { iv: 0.2 }), UVXY: chainFor(30) };
const hx = (implied, avg, max, n = 8) => ({ next: { date: "2026-12-09", session: "PM", impliedMovePct: implied }, longRun: { n, avgAbsMovePct: avg, maxAbsMovePct: max }, events: [] });
chains.NVDA.earningsHx = hx(0.08, 0.06, 0.16);
chains.ADBE.earningsHx = hx(0.096, 0.064, 0.139);
chains.UVXY.earningsHx = hx(0.2, 0.1, 0.3);
chains.AAPL = { earningsHx: { next: { date: "2026-12-10", session: "AM", impliedMovePct: 0.03 }, longRun: { n: 8, avgAbsMovePct: 0.045, maxAbsMovePct: 0.09 }, events: [] } };
const calendar = { events: [{ type: "report", subtype: "cpi-mom", date: "2026-12-10", time: "08:30 ET", title: "CPI" }] };
const history = { events: { studies: { econ: { rows: [{ id: "cpi", n: 280, since: "2003", meanAbsPct: 0.8, otherMeanAbsPct: 0.7 }] } } } };
const cards = buildEventCards({ calendar, history, chains, held: new Set(["NVDA", "UVXY"]), picks: new Set(["ADBE", "AAPL"]), nowIso: NOW });
const nowMs = Date.parse(NOW);

test("switch and exit times", () => {
  assert.equal(suggestOn({}), true);
  assert.equal(suggestOn({ EVENTS_SUGGEST: "0" }), false);
  const pm = exitMsAfter(Date.parse("2026-12-09T21:00:00Z"));
  assert.equal(new Date(pm).toISOString(), "2026-12-10T16:00:00.000Z", "PM print: next session's 11:00 ET");
  const am = exitMsAfter(Date.parse("2026-12-10T13:30:00Z"));
  assert.equal(new Date(am).toISOString(), "2026-12-10T16:00:00.000Z", "08:30 release: same day's 11:00 ET");
  const fri = exitMsAfter(Date.parse("2026-12-11T21:00:00Z"));
  assert.equal(new Date(fri).toISOString(), "2026-12-14T16:00:00.000Z", "Friday PM: Monday");
  assert.equal(expiryFor(chains.NVDA, "2026-12-10", nowMs), EXP, "skips an expiry whose exit comes first");
});

const book = { bySym: { NVDA: { netDeltaUsd: 60000, worst: { scenario: "down-largest", pnlUsd: -15000 } } } };
const sugg = buildSuggestions({ cards, chains, book, nowIso: NOW, riskUsd: 10000 });
const byId = Object.fromEntries(sugg.map((s) => [s.id, s]));

test("protect: bought puts the Earnings engine trades, sized to the position and one budget", () => {
  const p = byId["protect|earnings|2026-12-09|NVDA"];
  assert.ok(p, Object.keys(byId).join(", "));
  assert.equal(p.spread.structure, "long put");
  assert.equal(p.vehicle, "option"); assert.equal(p.placedBy, "earnings");
  const [buy] = p.spread.legs;
  assert.equal(p.spread.legs.length, 1, "one bought leg: nothing sold");
  assert.equal(buy.strike, 200); assert.equal(buy.qty, 1);
  assert.equal(p.spread.debit, buy.ask, "pay the ask");
  assert.equal(p.spread.maxLoss, Math.round(buy.ask * 100 * 100) / 100);
  assert.equal(p.trade.hedgeQty, 6, "$60K of NVDA at $200 = 300 shares = 6 puts at a 0.5 delta");
  assert.equal(p.qty, Math.min(6, Math.floor(10000 / (buy.ask * 100))), "at most one budget of premium");
  assert.deepEqual([p.trade.vehicle, p.trade.optionType, p.trade.strike, p.trade.expiry], ["option", "put", 200, EXP]);
  assert.equal(p.visibility.ok, true, p.visibility.why);
  assert.equal(p.exitDay, "2026-12-10");
  // A held name with shares: the trim is shown as a hand alternative.
  const withShares = buildSuggestions({ cards, chains, book: { bySym: { NVDA: { ...book.bySym.NVDA, sharesHeld: 250 } } }, nowIso: NOW }).find((s) => s.kind === "protect");
  assert.match(withShares.alt, /trim NVDA shares .*250/);
  // Too little on file: shown, but no visibility, so no engine trades it.
  const thin = { ...chains, NVDA: { ...chains.NVDA, earningsHx: hx(0.08, 0.06, 0.16, 4) } };
  const thinCards = buildEventCards({ calendar, history, chains: thin, held: new Set(["NVDA"]), picks: new Set(), nowIso: NOW });
  const tp = buildSuggestions({ cards: thinCards, chains: thin, book, nowIso: NOW }).find((s) => s.kind === "protect");
  assert.equal(tp?.visibility.ok, false, JSON.stringify(tp?.visibility));
  assert.ok(!buildSuggestions({ cards, chains, book: { bySym: { NVDA: { netDeltaUsd: 60000, worst: { pnlUsd: -5000 } } } }, nowIso: NOW }).some((s) => s.kind === "protect"), "a loss under one budget: nothing");
  const short = buildSuggestions({ cards, chains, book: { bySym: { NVDA: { netDeltaUsd: -40000, worst: { scenario: "up-largest", pnlUsd: -20000 } } } }, nowIso: NOW }).find((s) => s.kind === "protect");
  assert.equal(short.spread.structure, "long call", "a short book is protected with bought calls");
});

test("rich-sale: an iron condor with bought wings, never uncapped", () => {
  const r = byId["rich-sale|earnings|2026-12-09|ADBE"];
  assert.ok(r);
  const legs = r.spread.legs;
  assert.equal(legs.length, 4);
  const [lp, sp, sc, lc] = legs;
  assert.ok(lp.qty === 1 && sp.qty === -1 && sc.qty === -1 && lc.qty === 1, "two sold legs, two bought");
  assert.ok(lp.strike < sp.strike && sc.strike < lc.strike);
  assert.ok(sp.strike < 400 * (1 - 0.096) && sc.strike > 400 * (1 + 0.096), "shorts past the implied move");
  assert.ok(r.spread.credit > 0 && r.spread.maxLoss === Math.round((r.spread.width - r.spread.credit) * 100 * 100) / 100);
  assert.ok(byId["rich-sale|earnings|2026-12-09|NVDA"], "NVDA 8% vs 6% = 1.33x is rich too");
});

test("cheap shown, stand-aside, never-trade", () => {
  assert.ok(byId["cheap|earnings|2026-12-10|AAPL"]?.show);
  assert.ok(!byId["stand-aside|earnings|2026-12-09|NVDA"], "held names: protect, not stand aside");
  assert.ok(byId["stand-aside|earnings|2026-12-09|ADBE"], "a pick with a 9.6% move");
  assert.ok(byId["stand-aside|cpi-mom|2026-12-10"], "CPI days 0.8% vs 0.7%");
  assert.ok(!sugg.some((s) => s.sym === "UVXY" && s.spread), "never-trade names get no spread");
  const paused = buildSuggestions({ cards, chains, book, nowIso: NOW, status: { "rich-sale": "paused", protect: "paused" } });
  assert.ok(!paused.some((s) => s.kind === "rich-sale" || s.kind === "protect"));
  const far = buildSuggestions({ cards, chains, book, nowIso: "2026-12-01T16:00:00Z" });
  assert.equal(far.length, 0, "nothing more than 3 days out");
});

test("after: a SPY reaction trade (shares or a bought option) only when past surprises went one way", () => {
  const relNow = "2026-12-10T15:00:00Z";
  const journal = [{ id: "cpi-mom|2026-12-10", kind: "cpi-mom", label: "CPI", date: "2026-12-10", time: "08:30 ET", outcome: { z: 1.8 }, predicted: { typicalAbsPct: 0.8 } }];
  const recent = (moves) => ({ consensus: { recent: moves.map((m, i) => ({ series: "KXCPI", release: `2026-0${i + 1}-12`, z: 1.5, moves: { SPY: m } })) } });
  const s = buildSuggestions({ journal, odds: recent([-1, -0.5, -0.8, 0.2, -1.1]), chains, nowIso: relNow });
  const a = s.find((x) => x.kind === "after");
  assert.ok(a, JSON.stringify(s).slice(0, 300));
  assert.equal(a.dir, "down"); assert.equal(a.spread.structure, "long put", "down: a bought put, never short stock");
  assert.equal(a.vehicle, "option"); assert.equal(a.placedBy, "macro"); assert.equal(a.visibility.ok, true);
  // Up: a call while SPY's options are normal, shares when they are rich.
  const upOdds = { consensus: { recent: [1, 0.5, 0.8, 0.9].map((m, i) => ({ series: "KXCPI", release: `2026-0${i + 1}-12`, z: 1.5, moves: { SPY: m } })) } };
  const callUp = buildSuggestions({ journal, odds: upOdds, chains, nowIso: relNow }).find((x) => x.kind === "after");
  assert.equal(callUp.dir, "up"); assert.equal(callUp.spread.structure, "long call");
  const rich = { ...chains, SPY: { ...chains.SPY, ivRank: { pctile: 92, iv: 0.22 }, technicals: { volRegime: { rv30: 0.15 } } } };
  const sharesUp = buildSuggestions({ journal, odds: upOdds, chains: rich, nowIso: relNow, riskUsd: 10000 }).find((x) => x.kind === "after");
  assert.equal(sharesUp.vehicle, "shares"); assert.equal(sharesUp.spread, undefined);
  assert.equal(sharesUp.shares.stopPct, 1.6, "two typical 0.8% release-day moves");
  assert.equal(sharesUp.shares.qty, Math.floor(Math.min(250000, 10000 / 0.016) / 600), "one budget to the stop, under the $250,000 cap");
  assert.equal(sharesUp.trade.vehicle, "shares");
  const richDown = buildSuggestions({ journal, odds: recent([-1, -0.5, -0.8, 0.2, -1.1]), chains: rich, nowIso: relNow }).find((x) => x.kind === "after");
  assert.equal(richDown.spread.structure, "long put", "rich options never make a short-stock trade");
  // Shares scored at the stock price less 0.05% each way.
  const sl = updateSuggestLog(null, { suggestions: [sharesUp], chains: rich, nowIso: relNow });
  const scoredS = updateSuggestLog({ log: sl.log }, { chains: { SPY: { ...rich.SPY, spot: 606 } }, nowIso: "2026-12-11T16:05:00Z" });
  const xs = scoredS.log[0].score;
  const n = sharesUp.shares.qty;
  assert.equal(xs.pnlUsd, Math.round((606 * 0.9995 - 600 * 1.0005) * n * 100) / 100);
  assert.ok(xs.positive && xs.pnlMidUsd > xs.pnlUsd);
  assert.ok(!buildSuggestions({ journal, odds: recent([-1, 0.5, -0.8, 0.2, -1.1]), chains, nowIso: relNow }).some((x) => x.kind === "after"), "3 of 5 is not mostly");
  assert.ok(!buildSuggestions({ journal, odds: recent([-1, -0.5, -0.8]), chains, nowIso: relNow }).some((x) => x.kind === "after"), "fewer than 4");
  assert.ok(!buildSuggestions({ journal, odds: recent([-1, -0.5, -0.8, -0.2]), chains, nowIso: "2026-12-11T15:00:00Z" }).some((x) => x.kind === "after"), "release day only");
});

test("log: latest pre-event price, approval freezes it, scored at exit", () => {
  const l1 = updateSuggestLog(null, { suggestions: sugg, chains, nowIso: NOW });
  assert.equal(l1.added, sugg.length);
  const id = "rich-sale|earnings|2026-12-09|ADBE";
  // The next bake: prices moved; approved, so the shown spread stays.
  const moved = { ...chains, ADBE: chainFor(410) };
  const sugg2 = buildSuggestions({ cards, chains: moved, book, nowIso: "2026-12-09T15:00:00Z" });
  const l2 = updateSuggestLog({ log: l1.log }, { suggestions: sugg2, chains: moved, nowIso: "2026-12-09T15:00:00Z", decisions: { [id]: { act: "approve", at: "x" } } });
  const x = l2.log.find((r) => r.id === id);
  assert.deepEqual(x.spread, l1.log.find((r) => r.id === id).spread, "approved: frozen");
  assert.equal(x.decision.act, "approve");
  // No decisions file read: the approval stays and the price stays frozen.
  const l2b = updateSuggestLog({ log: l2.log }, { suggestions: sugg2, chains: moved, nowIso: "2026-12-09T15:05:00Z", decisions: null });
  assert.equal(l2b.log.find((r) => r.id === id).decision.act, "approve", "no file: kept");
  assert.deepEqual(l2b.log.find((r) => r.id === id).spread, x.spread, "no file: still frozen");
  // Undo (cleared in the file): the mark goes.
  const l2c = updateSuggestLog({ log: l2.log }, { suggestions: [], chains: moved, nowIso: "2026-12-09T15:05:00Z", decisions: {} });
  assert.equal(l2c.log.find((r) => r.id === id).decision, undefined, "undo clears the mark");
  const other = l2.log.find((r) => r.id === "stand-aside|earnings|2026-12-09|ADBE");
  assert.equal(other.entryAt, "2026-12-09T15:00:00Z");
  // Exit: Dec 10 11:00 ET. ADBE fell 3% (inside the condor): the condor makes money.
  const after = { ...chains, ADBE: chainFor(388, { iv: 0.3 }), NVDA: chainFor(170, { iv: 0.3 }) };
  const journal = [{ id: "earnings|2026-12-09|ADBE", kind: "earnings", sym: "ADBE", moves: { ADBE: { duringPct: -3 } } }, { id: "cpi-mom|2026-12-10", kind: "cpi-mom", moves: { SPY: { duringPct: -1.1 } } }];
  const l3 = updateSuggestLog({ log: l2.log }, { suggestions: [], chains: after, journal, nowIso: "2026-12-10T16:10:00Z" });
  const ic = l3.log.find((r) => r.id === id);
  assert.ok(ic.score.positive && ic.score.pnlUsd > 0, JSON.stringify(ic.score));
  assert.ok(ic.score.pnlMidUsd > ic.score.pnlUsd, "the exit pays the bid/ask too: below the mid exit");
  const pr = l3.log.find((r) => r.kind === "protect");
  assert.ok(pr.score.pnlUsd > 0, "NVDA fell 15%: the put spread paid");
  // Scored as a hedge too (owner, 2026-12-04): the held position lost, the
  // puts covered part of it.
  assert.ok(pr.score.hedge && pr.score.hedge.against && pr.score.hedge.stockPnlUsd < 0, JSON.stringify(pr.score.hedge));
  assert.ok(Math.abs(pr.score.hedge.hedgedPnlUsd - (pr.score.hedge.stockPnlUsd + pr.score.pnlUsd)) < 0.02);
  assert.ok(l3.record.protect.hedge.against === 1 && l3.record.protect.hedge.coveredPct > 0);
  const sa = l3.log.find((r) => r.id === "stand-aside|earnings|2026-12-09|ADBE");
  assert.deepEqual([sa.score.movePct, sa.score.positive], [-3, false], "a 3% move against 9.6% priced");
  const cpiSa = l3.log.find((r) => r.id === "stand-aside|cpi-mom|2026-12-10");
  assert.equal(cpiSa.score.positive, true, "1.1% against 0.8% typical");
  assert.equal(l3.record["rich-sale"].approved, 1);
  // A leg missing from the chain: unpriced after 3 days, never a made-up mark.
  const gone = updateSuggestLog({ log: l1.log.filter((r) => r.kind === "protect") }, { chains: { NVDA: { spot: 1, chains: {} } }, nowIso: "2026-12-14T16:10:00Z" });
  assert.equal(gone.log[0].score.unpriced, true);
  assert.equal(legMid({ chains: {} }, { expiry: EXP, type: "call", strike: 1 }), null);
});

test("record: proving under 20, paused when the average is negative", () => {
  const mk = (k, pct, i) => ({ id: `${k}|${i}`, kind: k, firstSeen: "2026-12-01", score: { pnlPctRisk: pct, positive: pct > 0 } });
  const log = [...Array.from({ length: 20 }, (_, i) => mk("rich-sale", i % 3 ? -20 : 10, i)), ...Array.from({ length: 5 }, (_, i) => mk("protect", 30, i)), ...Array.from({ length: 20 }, (_, i) => mk("after", 5, i))];
  const rec = suggestRecord(log);
  assert.equal(rec["rich-sale"].status, "paused");
  assert.equal(rec.protect.status, "proving");
  assert.equal(rec.after.status, "positive");
  assert.equal(rec.cheap.status, "shown");
  assert.deepEqual(statusOf(rec)["rich-sale"], "paused");
  // A protect is a hedge: a small average loss (insurance) keeps it on; it
  // pauses only when its puts lose more than half their price on average.
  assert.equal(suggestRecord(Array.from({ length: 20 }, (_, i) => mk("protect", i % 4 ? -40 : 60, i))).protect.status, "positive", "costs about a quarter of its price: kept");
  assert.equal(suggestRecord(Array.from({ length: 20 }, (_, i) => mk("protect", -70, i))).protect.status, "paused", "loses 70% of its price: paused");
  assert.equal(SUGGEST_LIMITS.protectMaxCostPct, 50);
  const v = suggestView(sugg, { log: [], record: rec });
  assert.equal(v.live.length, sugg.length);
  assert.ok(SUGGEST_LIMITS.proveN === 20);
  // A vehicle pauses on its own record.
  const mixed = [...Array.from({ length: 20 }, (_, i) => ({ ...mk("after", -10, `s${i}`), vehicle: "shares" })), ...Array.from({ length: 20 }, (_, i) => ({ ...mk("after", 30, `o${i}`), vehicle: "option" }))];
  const st = statusOf(suggestRecord(mixed));
  assert.equal(st.after, "positive"); assert.equal(st["after:shares"], "paused"); assert.equal(st["after:option"], "positive");
  const v2 = suggestView(sugg, { log: [], record: rec }, { trades: { [sugg[0].id]: { tradeId: "ERN:X" } }, mode: "auto" });
  assert.equal(v2.live[0].engineTrade.tradeId, "ERN:X"); assert.equal(v2.engineMode, "auto");
  // A kind an engine only logs is marked, so the page offers no Approve; the rest are not.
  assert.ok(v2.live.every((x) => !("logOnly" in x)));
  const v3 = suggestView([{ id: "after|CPI", kind: "after" }, { id: "protect|MU", kind: "protect" }], { log: [], record: rec }, { logOnly: ["after"] });
  assert.deepEqual(v3.live.map((x) => x.logOnly === true), [true, false]);
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (err) { console.error(`  FAIL ${name}\n${err.stack}`); process.exitCode = 1; }
}
console.log(`event-suggest-smoke: ${passed}/${tests.length} passed`);
if (passed !== tests.length) process.exit(1);
