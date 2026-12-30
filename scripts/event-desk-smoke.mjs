#!/usr/bin/env node
// Event desk build C smoke: cards, book dollars, the written read's number
// check, the journal and the file. Fake model, no AI or network call.
// Run: node scripts/event-desk-smoke.mjs
import assert from "node:assert/strict";
import {
  EVENT_DESK_LIMITS, eventDeskOn, eventDeskReadOn, eventStartMs, buildEventCards, bookEffect,
  numbersCheck, readInput, readHash, eventReadPass, eventMoves, updateEventJournal, journalSummary,
  buildEventDeskFile, dayUseOf,
} from "../lib/event-desk.mjs";
import {
  ONE_DAY, expectedMoveOn, releaseDaysOf, lastClosedSession, vix1dEvenings, loadVix1d, vixCsvRows, withExpectedMoves, expectedScorecard,
} from "../lib/event-expected.mjs";

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const NOW = "2026-12-07T15:00:00Z"; // Monday 10:00 ET
const calendar = { events: [
  { type: "report", subtype: "cpi-mom", date: "2026-12-10", time: "08:30 ET", title: "CPI (m/m)", consensus: "0.3%", previous: "0.2%", importance: "high" },
  { type: "report", subtype: "core-cpi-yoy", date: "2026-12-10", time: "08:30 ET", title: "Core CPI (y/y)" },
  { type: "fomc", date: "2026-12-16", time: "14:00 ET", title: "FOMC decision", importance: "high" },
  { type: "report", subtype: "nfp", date: "2026-12-04", time: "08:30 ET", title: "Payrolls (past)" },
  { type: "report", subtype: "nfp", date: "2027-01-08", time: "08:30 ET", title: "Payrolls (too far)" },
  { type: "report", subtype: "ppi-mom", date: "2026-12-11", time: "08:30 ET", title: "PPI (not a desk event)" },
] };
const odds = { consensus: {
  upcoming: [
    { series: "KXCPI", label: "CPI m/m", unit: "%", digits: 1, release: "2026-12-10", expected: 0.3, lo: 0.2, hi: 0.4, url: "https://kalshi.com/markets/kxcpi" },
    { series: "KXFEDDECISION", label: "Fed decision", release: "2026-12-16", cut: 0.72, hike: 0.01 },
  ],
  recent: [
    { series: "KXCPI", release: "2026-11-13", expected: 0.3, actual: 0.5, surprise: 0.2, z: 2, moves: { SPY: -1.2, QQQ: -1.6, TLT: -0.8 } },
    { series: "KXCPI", release: "2026-10-15", expected: 0.3, actual: 0.4, surprise: 0.1, z: 1, moves: { SPY: -0.6, QQQ: -0.9, TLT: -0.4 } },
    { series: "KXCPI", release: "2026-09-11", expected: 0.2, actual: 0.4, surprise: 0.2, z: 1.5, moves: { SPY: -0.9, QQQ: -1.1, TLT: -0.5 } },
    { series: "KXCPI", release: "2026-08-12", expected: 0.3, actual: 0.2, surprise: -0.1, z: -1, moves: { SPY: 0.7 } },
  ],
} };
const history = { events: { studies: { econ: { rows: [
  { id: "cpi", n: 280, since: "2003", meanAbsPct: 0.8, otherMeanAbsPct: 0.7, bigMovePct: 9 },
  { id: "fomc", n: 190, since: "1994", meanAbsPct: 0.9 },
] } } } };
const chains = {
  NVDA: { fundamentals: { name: "NVIDIA" }, earningsHx: {
    next: { date: "2026-12-09", session: "PM", impliedMovePct: 0.08, ivNow: 0.62, pre10Pct: 0.031 },
    longRun: { n: 30, since: "2019", avgAbsMovePct: 0.06, maxAbsMovePct: 0.16 },
    events: [
      { date: "2026-08-27", movePct: 0.05, surprisePct: 4, ivPre: 0.7, ivPost: 0.5 },
      { date: "2026-05-28", movePct: -0.07, surprisePct: -2, ivPre: 0.66, ivPost: 0.5 },
      { date: "2026-02-25", movePct: 0.09, surprisePct: 6, ivPre: 0.6, ivPost: 0.48 },
    ],
  } },
  MU: { earningsHx: { next: { date: "2026-12-30", session: "PM" }, events: [] } },
  AAPL: { earningsHx: { next: { date: "2026-12-08", session: "AM" }, events: [{ date: "2026-10-30", movePct: 0.02 }] } },
};

test("switches", () => {
  assert.equal(eventDeskOn({}), true);
  assert.equal(eventDeskOn({ EVENTS_DESK: "0" }), false);
  assert.equal(eventDeskReadOn({ EVENTS_DESK_READ: "off" }), false);
  assert.equal(eventDeskReadOn({ EVENTS_DESK: "0" }), false, "desk off turns the read off");
  assert.equal(eventDeskReadOn({ EVENTS_DESK: "1", EVENTS_DESK_READ: "1" }), true);
});

test("event start times follow ET daylight saving", () => {
  assert.equal(new Date(eventStartMs("2026-12-10", "08:30 ET")).toISOString(), "2026-12-10T13:30:00.000Z");
  assert.equal(new Date(eventStartMs("2026-07-15", "08:30 ET")).toISOString(), "2026-07-15T12:30:00.000Z");
  assert.equal(new Date(eventStartMs("2026-12-09", "PM")).toISOString(), "2026-12-09T21:00:00.000Z");
  assert.equal(new Date(eventStartMs("2026-12-09", "AM")).toISOString(), "2026-12-09T14:30:00.000Z");
  assert.equal(eventStartMs("bad", "AM"), null);
});

const cards = buildEventCards({ calendar, odds, history, chains, held: new Set(["NVDA", "MU"]), picks: new Set(["AAPL", "NVDA"]), nowIso: NOW });
const byId = Object.fromEntries(cards.map((c) => [c.id, c]));

test("cards: desk events inside two weeks only, in time order", () => {
  assert.deepEqual(cards.map((c) => c.id), ["earnings|2026-12-08|AAPL", "earnings|2026-12-09|NVDA", "cpi-mom|2026-12-10", "fomc|2026-12-16"]);
  assert.ok(!cards.some((c) => /nfp|ppi|core-cpi/.test(c.id)), "past, too far and non-desk rows left out");
  assert.ok(!byId["earnings|2026-12-30|MU"], "MU's print is past the window");
});

test("macro card: market guess, past reactions, scenarios from data", () => {
  const c = byId["cpi-mom|2026-12-10"];
  assert.equal(c.market.kind, "ladder");
  assert.deepEqual([c.market.expected, c.market.lo, c.market.hi], [0.3, 0.2, 0.4]);
  assert.equal(c.typical.meanAbsPct, 0.8);
  assert.equal(c.recent.length, 4);
  const sc = Object.fromEntries(c.scenarios.map((s) => [s.id, s.spyPct]));
  assert.equal(sc["typical-down"], -0.8);
  assert.equal(sc["typical-up"], 0.8);
  assert.equal(sc["big-down"], -1.6, "twice typical beats the largest recent 1.2");
  assert.equal(sc["above-guess"], -0.9, "3 hot prints averaged -0.9");
  assert.equal(sc["below-guess"], undefined, "one cool print is too few");
  const f = byId["fomc|2026-12-16"];
  assert.deepEqual([f.market.cutPct, f.market.hikePct], [72, 1]);
});

test("earnings card: implied vs past, IV drop, held / pick flags", () => {
  const c = byId["earnings|2026-12-09|NVDA"];
  assert.equal(c.impliedPct, 8);
  assert.equal(c.avgAbsPct, 6);
  assert.equal(c.maxAbsPct, 16);
  assert.equal(c.impliedVsPast, 1.33);
  assert.equal(c.priced, "rich");
  assert.equal(c.ivCrushPts, 16, "median of 20, 16, 12 points");
  assert.equal(c.held, true); assert.equal(c.pick, true);
  assert.equal(c.beat.n, 2); assert.equal(c.miss.avgMovePct, -7);
  assert.deepEqual(c.scenarios.map((s) => s.stockPct), [8, -8, -16, 16]);
  const a = byId["earnings|2026-12-08|AAPL"];
  assert.equal(a.impliedPct, null);
  assert.equal(a.scenarios[0].stockPct, 2, "no implied move: the average past move");
  assert.equal(a.held, false);
});

test("book dollars: beta for macro, one stock with IV drop for earnings", () => {
  const calls = [];
  const BR = { pnlOf: (p, move, t, ivAdd) => { calls.push([p.symbol, move, ivAdd]); return p.qty * 100 * move; } };
  const pos = [{ id: "a", symbol: "NVDA", src: "TEC", qty: 2 }, { id: "b", symbol: "AAPL", src: "REV", qty: 1 }];
  const cpi = bookEffect(byId["cpi-mom|2026-12-10"], { pos, betas: { NVDA: 2 }, BR });
  const down = cpi.find((r) => r.scenario === "typical-down");
  assert.equal(down.trades, 2);
  assert.equal(down.pnl_usd, Math.round(2 * 100 * -0.016 + 1 * 100 * -0.008));
  assert.ok(calls.some(([s, m, iv]) => s === "NVDA" && Math.abs(m + 0.016) < 1e-9 && Math.abs(iv - 0.008) < 1e-9), "fall adds IV");
  calls.length = 0;
  const nv = bookEffect(byId["earnings|2026-12-09|NVDA"], { pos, BR });
  assert.ok(nv.every((r) => r.trades === 1), "only the reporting stock");
  assert.ok(calls.every(([s, , iv]) => s === "NVDA" && Math.abs(iv + 0.16) < 1e-9), "IV falls by the stock's median drop");
  assert.equal(bookEffect(byId["cpi-mom|2026-12-10"], { pos, BR: null }), null);
});

test("number check: only numbers the card holds", () => {
  const c = byId["cpi-mom|2026-12-10"];
  assert.equal(numbersCheck("The market expects 0.3% with an 80% range of 0.2 to 0.4. Hot prints took SPY down 0.9% on average; a typical day is 0.8%.", c).ok, true);
  const bad = numbersCheck("A print of 0.65% could knock SPY down 2.5% into 2027.", c);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.bad, ["0.65", "2.5", "2027"]);
  assert.equal(numbersCheck("Since 2003 the S&P 500 moved 0.80% on average.", c).ok, true, "trailing zero allowed");
  assert.ok(!("startMs" in readInput(c)), "internal fields stay out");
  assert.equal(readHash(c), readHash({ ...c }));
});

function fakeDeps(reply, log = []) {
  return {
    client: { generateContent: async (req) => { log.push(req); if (reply instanceof Error) throw reply; return { text: JSON.stringify(reply), usageMetadata: { estimatedUsd: 0.04 } }; } },
    acquireAiSlot: async () => {}, recordAiUsage: (u) => log.push(["usage", u.callType]),
    aiModelForAttempt: (m) => m, classifyAiError: () => null, costOf: (m, u) => u.estimatedUsd,
  };
}

test("read pass: due cards only, bad numbers dropped, once a day", async () => {
  const log = [];
  const reply = { items: [
    { id: "cpi-mom|2026-12-10", text: "The market expects 0.3%, inside 0.2 to 0.4. Hot prints took SPY down 0.9% on average." },
    { id: "earnings|2026-12-09|NVDA", text: "Options price an 8% move against 6% on average, so NVDA could swing 12%." },
    { id: "fomc|2026-12-16", text: "not due" },
  ] };
  const r = await eventReadPass({ cards, prior: {}, today: "2026-12-07", nowIso: NOW, env: {}, deps: fakeDeps(reply, log), model: "claude-sonnet" });
  const sent = log.find((x) => x.contents)?.contents || "";
  assert.ok(!/fomc/.test(sent), "Fed decision is 9 days out, past the 4-day read window");
  assert.equal(r.calls, 1); assert.equal(r.usd, 0.04);
  assert.equal(r.kept, 1); assert.equal(r.dropped, 1);
  assert.ok(r.reads["cpi-mom|2026-12-10"].text);
  assert.match(r.reads["earnings|2026-12-09|NVDA"].dropped, /12/);
  assert.ok(!r.reads["fomc|2026-12-16"], "a card not asked is ignored");
  assert.ok(log.some((x) => Array.isArray(x) && x[1] === "event-desk-read"));
  const again = await eventReadPass({ cards, prior: r.reads, today: "2026-12-07", nowIso: NOW, env: {}, deps: fakeDeps(reply), model: "m" });
  assert.equal(again.calls, 1, "AAPL had no reply, so it is asked again");
  const log2 = [];
  const r3 = await eventReadPass({ cards: cards.filter((c) => c.id !== "earnings|2026-12-08|AAPL"), prior: r.reads, today: "2026-12-07", nowIso: NOW, env: {}, deps: fakeDeps(reply, log2), model: "m" });
  assert.equal(r3.calls, 0); assert.equal(r3.skipped, "nothing due"); assert.ok(r3.reads["cpi-mom|2026-12-10"].text, "kept");
  // The odds moved so the read's 0.3 is no longer on the card: stale, asked again.
  const moved = cards.filter((c) => c.id === "cpi-mom|2026-12-10").map((c) => ({ ...c, consensus: null, market: { ...c.market, expected: 0.5 }, recent: [], surprise: {}, scenarios: c.scenarios.filter((x) => x.id !== "above-guess") }));
  const log4 = [];
  const r4 = await eventReadPass({ cards: moved, prior: r.reads, today: "2026-12-07", nowIso: NOW, env: {}, deps: fakeDeps({ items: [] }, log4), model: "m", usdLeft: 0 });
  assert.equal(r4.reads["cpi-mom|2026-12-10"].stale, true, "marked stale");
  assert.equal(r4.skipped, "event desk spend cap", "it was due again");
  const r5 = await eventReadPass({ cards: moved.map((c) => ({ ...c, scenarios: c.scenarios.map((x) => ({ ...x, label: x.label + " " })) })), prior: { "cpi-mom|2026-12-10": { ...r.reads["cpi-mom|2026-12-10"], text: "A typical day is 0.8%." } }, today: "2026-12-07", nowIso: NOW, env: {}, deps: fakeDeps({ items: [] }), model: "m" });
  assert.equal(r5.skipped, "nothing due", "a changed card whose numbers still hold is not re-read the same day");
});

test("read pass: switch, key, spend cap and errors never throw", async () => {
  assert.equal((await eventReadPass({ cards, today: "d", nowIso: NOW, env: { EVENTS_DESK_READ: "0" }, deps: fakeDeps({}), model: "m" })).skipped, "off");
  assert.equal((await eventReadPass({ cards, today: "d", nowIso: NOW, env: {}, deps: null, model: "m" })).skipped, "no AI key");
  assert.equal((await eventReadPass({ cards, today: "d", nowIso: NOW, env: {}, deps: fakeDeps({}), model: "m", usdLeft: 0 })).skipped, "event desk spend cap");
  const err = await eventReadPass({ cards, today: "d", nowIso: NOW, env: {}, deps: fakeDeps(new Error("boom")), model: "m" });
  assert.equal(err.error, "boom"); assert.equal(err.kept, 0);
});

const bars = (start, closes) => closes.map((c, i) => ({ t: new Date(Date.parse(start + "T12:00:00Z") + i * 86400000).toISOString().slice(0, 10), c }));

test("moves: run-up, the event session, the day and the week after", () => {
  const b = bars("2026-12-01", [100, 101, 102, 103, 104, 105, 110, 111, 112, 113, 114, 115, 116]);
  const m = eventMoves(b, "2026-12-07");
  assert.equal(m.session, "2026-12-07");
  assert.equal(m.duringPct, r2(110 / 105 * 100 - 100));
  assert.equal(m.runUpPct, 5);
  assert.equal(m.after1Pct, r2(111 / 110 * 100 - 100));
  assert.equal(m.after5Pct, r2(115 / 110 * 100 - 100));
  const pm = eventMoves(b, "2026-12-06", { after: true });
  assert.equal(pm.session, "2026-12-07", "a PM print trades the next session");
  assert.equal(eventMoves(b, "2026-12-30"), null);
});
function r2(x) { return Math.round(x * 100) / 100; }

test("journal: freeze the forecast, then fill result and moves", () => {
  const reads = { "cpi-mom|2026-12-10": { text: "The market expects 0.3%." } };
  const j1 = updateEventJournal(null, { cards, reads, nowIso: NOW, todayEt: "2026-12-07" });
  assert.equal(j1.predicted, 4);
  const e = j1.entries.find((x) => x.id === "cpi-mom|2026-12-10");
  assert.equal(e.predicted.read, "The market expects 0.3%.");
  assert.deepEqual([e.predicted.market.lo, e.predicted.market.hi], [0.2, 0.4]);
  // Two weeks later: CPI came in at 0.5, NVDA moved 11% on a beat.
  const later = "2026-12-21T21:30:00Z";
  const odds2 = { consensus: { recent: [{ series: "KXCPI", release: "2026-12-10", expected: 0.3, actual: 0.5, surprise: 0.2, z: 2 }] } };
  const chains2 = { NVDA: { earningsHx: { events: [{ date: "2026-12-09", movePct: 0.11, surprisePct: 5 }] } } };
  const spy = bars("2026-12-01", [600, 601, 602, 603, 604, 605, 606, 607, 608, 609, 598, 597, 596, 595, 594, 593, 592, 591]);
  const nvda = bars("2026-12-01", Array.from({ length: 18 }, (_, i) => (i === 9 ? 222 : 200)));
  const j2 = updateEventJournal({ entries: j1.entries }, { cards: [], nowIso: later, todayEt: "2026-12-21", bars: { SPY: spy, QQQ: spy, TLT: spy, NVDA: nvda }, odds: odds2, chains: chains2 });
  const cpi = j2.entries.find((x) => x.id === "cpi-mom|2026-12-10");
  assert.deepEqual([cpi.outcome.actual, cpi.outcome.insideRange], [0.5, false]);
  assert.equal(cpi.moves.SPY.session, "2026-12-10");
  assert.equal(cpi.predicted.read, "The market expects 0.3%.", "the forecast is kept as it was");
  const nv = j2.entries.find((x) => x.id === "earnings|2026-12-09|NVDA");
  assert.equal(nv.outcome.movePct, 11); assert.equal(nv.outcome.beyondImplied, true);
  assert.equal(nv.moves.NVDA.session, "2026-12-10", "PM print: next session");
  const fed = j2.entries.find((x) => x.id === "fomc|2026-12-16");
  assert.ok(!fed.outcome, "no Fed result in the data, none made up");
  const s = journalSummary(j2.entries);
  assert.equal(s["cpi-mom"].insideRangePct, 0);
  assert.equal(s.earnings.beyondImpliedPct, 100);
  // A print that moved: no outcome 10 days on, marked and never measured.
  const moved = updateEventJournal({ entries: [{ id: "earnings|2026-12-02|MU", kind: "earnings", sym: "MU", date: "2026-12-02", time: "PM", predicted: {} }] },
    { nowIso: later, bars: { MU: nvda, SPY: spy }, chains: { MU: { earningsHx: { events: [] } } } });
  assert.equal(moved.entries[0].noPrint, true);
  assert.ok(!moved.entries[0].moves, "no moves for a date that was not the event");
  assert.equal(journalSummary(moved.entries).earnings, undefined);
  // Old entries roll off after 400 days.
  const old = updateEventJournal({ entries: [{ id: "x", kind: "cpi-mom", date: "2025-01-01" }] }, { nowIso: later });
  assert.equal(old.entries.length, 0);
  // The bake passes the saved file, whose list is `journal` (2026-12-11: the
  // journal had started empty every build, so nothing was ever measured).
  const saved = buildEventDeskFile({ prior: null, cards: [], reads: {}, journal: j1, nowIso: NOW, today: "2026-12-07" });
  assert.equal(saved.journal.length, j1.entries.length);
  const fromFile = updateEventJournal(saved, { cards: [], nowIso: later, todayEt: "2026-12-21", bars: { SPY: spy, QQQ: spy, TLT: spy, NVDA: nvda }, odds: odds2, chains: chains2 });
  assert.equal(fromFile.entries.length, j1.entries.length, "the saved journal is kept");
  assert.equal(fromFile.entries.find((x) => x.id === "cpi-mom|2026-12-10").outcome.actual, 0.5);
  assert.equal(journalSummary(fromFile.entries)["cpi-mom"].n, 1);
});

test("file: reads for live cards only, day spend adds up, 12 days kept", () => {
  const prior = { days: Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`2026-11-${String(10 + i).padStart(2, "0")}`, { usd: 0.01, calls: 1 }])) };
  prior.days["2026-12-07"] = { usd: 0.05, calls: 1 };
  const f = buildEventDeskFile({ prior, cards, reads: { "cpi-mom|2026-12-10": { text: "x" }, gone: { text: "y" } }, journal: { entries: [] }, nowIso: NOW, today: "2026-12-07", usd: 0.03, calls: 1 });
  assert.deepEqual(Object.keys(f.reads), ["cpi-mom|2026-12-10"]);
  assert.deepEqual(f.days["2026-12-07"], { usd: 0.08, calls: 2 });
  assert.equal(Object.keys(f.days).length, 12);
  assert.deepEqual(dayUseOf(f, "2026-12-07"), { usd: 0.08, calls: 2 });
  assert.equal(f.cards.length, cards.length);
  assert.ok(EVENT_DESK_LIMITS.maxReads <= 5);
});

// The move to expect (lib/event-expected.mjs).
const exp = (() => {
  // 30 monthly CPI, jobs and Fed days on a made-up index: 1% on a release
  // day, 0.5% on any other, VIX 20 the whole time and 30 today.
  const days = [], releases = { cpi: { dates: [] }, jobs: { dates: [] }, pce: { dates: ["2025-12-23"] } }, fomc = [];
  for (let ms = Date.parse("2024-01-02T00:00:00Z"); ms <= Date.parse("2026-12-04T00:00:00Z"); ms += 86400000) { const d = new Date(ms); if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10)); }
  for (const [n, list] of [[8, releases.cpi.dates], [4, releases.jobs.dates], [19, releases.pce.dates], [14, fomc]]) for (const m of new Set(days.map((d) => d.slice(0, 7)))) { const at = days.filter((d) => d.startsWith(m))[n]; if (at) list.push(at); }
  const event = new Set([...releases.cpi.dates, ...releases.jobs.dates, ...releases.pce.dates.slice(1), ...fomc]);
  let c = 1000;
  const bars = days.map((t) => ({ t, c: (c *= 1 + (event.has(t) ? 0.01 : 0.005)) }));
  return { days, releases, fomc, bars, vix: [...days.map((t) => ({ t, v: 20 })), { t: "2026-12-07", v: 30 }] };
})();
const pceCard = { id: "core-pce-mom|2026-12-23", kind: "core-pce-mom", label: "Core PCE", date: "2026-12-23", time: "08:30 ET", startMs: eventStartMs("2026-12-23", "08:30 ET"), typical: null, recent: [], scenarios: [] };
const withPce = [...cards, pceCard];
const at = (iso, more = {}) => Object.fromEntries(withExpectedMoves(withPce, { nowMs: Date.parse(iso), ...exp, ...more }).map((c) => [c.id, c]));

test("expected move: the past average scaled by the VIX until the evening before", () => {
  assert.equal(expectedMoveOn({}), true); assert.equal(expectedMoveOn({ EVENTS_EXPECTED_MOVE: "0" }), false);
  const c = at(NOW)["cpi-mom|2026-12-10"].expected;
  assert.equal(c.basis, "scaled"); assert.equal(c.pct, 1.5, "1% at VIX 20 is 1.5% at VIX 30");
  assert.deepEqual([c.asOf, c.scaled.avgPct, c.scaled.vix, c.scaled.avgVix], ["2026-12-07", 1, 30, 20]);
  assert.deepEqual(vix1dEvenings(withPce, Date.parse(NOW)), [], "no evening before has passed: no download");
  assert.deepEqual(at(NOW)["earnings|2026-12-09|NVDA"], byId["earnings|2026-12-09|NVDA"], "earnings cards untouched");
  assert.equal(at(NOW, { bars: [], vix: [] })["cpi-mom|2026-12-10"].expected, undefined, "no data, no number");
});

test("expected move: VIX1D from the evening before, and only that evening's", () => {
  const eve = "2026-12-09T21:10:00Z", vix1d = new Map([["2026-12-09", 15.85]]);
  assert.equal(lastClosedSession(Date.parse("2026-12-09T20:59:00Z")), "2026-12-08", "a minute before the close");
  assert.equal(lastClosedSession(Date.parse(eve)), "2026-12-09");
  assert.equal(lastClosedSession(Date.parse("2026-12-24T18:05:00Z")), "2026-12-24", "early close at 1:00 PM ET");
  assert.equal(lastClosedSession(Date.parse("2026-12-26T18:05:00Z")), "2026-12-24", "a weekend after a holiday");
  assert.deepEqual(vix1dEvenings(withPce, Date.parse(eve)), ["2026-12-09"]);
  const c = at(eve, { vix1d })["cpi-mom|2026-12-10"].expected;
  assert.deepEqual([c.basis, c.asOf, c.vix1d], ["vix1d", "2026-12-09", 15.85]);
  assert.equal(c.pct, 0.8, "15.85 a year is 1% a day, 0.8% on average"); assert.ok(Math.abs(ONE_DAY * 100 - 5.026) < 0.001);
  assert.equal(at(eve, { vix1d })["fomc|2026-12-16"].expected.basis, "scaled", "a later event waits for its own evening");
  // The Fed day itself: last evening's read stands until 2 PM, and a failed
  // download the next morning keeps it.
  const fedDay = "2026-12-16T18:30:00Z", fed = new Map([["2026-12-15", 20]]);
  const first = at("2026-12-15T21:10:00Z", { vix1d: fed })["fomc|2026-12-16"];
  assert.equal(at(fedDay, { vix1d: new Map(), prior: [first] })["fomc|2026-12-16"].expected.vix1d, 20);
  const lost = at(fedDay, { vix: [...exp.vix, { t: "2026-12-15", v: 20 }, { t: "2026-12-16", v: 40 }] })["fomc|2026-12-16"].expected;
  assert.deepEqual([lost.basis, lost.asOf, lost.pct], ["scaled", "2026-12-15", 1], "the VIX of the day itself is never read");
  assert.equal(at(eve, { vix1d: new Map([["2026-12-09", 900]]) })["cpi-mom|2026-12-10"].expected.basis, "scaled", "an impossible value is dropped");
});

test("expected move: nothing else on a card moves, and no paid read is bought", () => {
  const now = at("2026-12-09T21:10:00Z", { vix1d: new Map([["2026-12-09", 15.85]]) });
  for (const c of withPce) {
    const { expected, releaseDays, ...rest } = now[c.id];
    assert.deepEqual(rest, c);
    assert.equal(readHash(now[c.id]), readHash(c), "same read hash");
    assert.deepEqual(readInput(now[c.id]), readInput(c));
  }
  const p = now[pceCard.id];
  assert.equal(p.typical, null, "the core PCE card gets no typical move, so no suggestion can start from it");
  assert.deepEqual([p.releaseDays.meanAbsPct, p.releaseDays.otherMeanAbsPct, p.releaseDays.upPct, p.releaseDays.last.length], [1, 0.5, 100, 4]);
  assert.ok(Object.values(now).filter((c) => c.releaseDays).length === 1);
  // After the close the event's own day is in the bars and in the calendar.
  const after = { bars: [...exp.bars, { t: "2026-12-22", c: 1 }, { t: "2026-12-23", c: 9 }], releases: { ...exp.releases, pce: { dates: [...exp.releases.pce.dates, "2026-12-23"] } } };
  const q = at("2026-12-23T21:30:00Z", after)[pceCard.id];
  assert.deepEqual([q.releaseDays.n, q.releaseDays.last, q.expected.scaled.avgPct], [p.releaseDays.n, p.releaseDays.last, 1], "the event's own day never counts toward its past average");
});

test("release days: stray postings out, core PCE may come twice a month", () => {
  const r = { cpi: { dates: ["2025-02-07", "2025-02-12", "2025-03-12"] }, jobs: { dates: ["2024-08-02", "2024-08-21"] }, pce: { dates: ["2007-03-01", "2007-03-30", "2025-12-23", "bad"] } };
  assert.deepEqual(releaseDaysOf("cpi", { releases: r }), ["2025-02-12", "2025-03-12"]);
  assert.deepEqual(releaseDaysOf("jobs", { releases: r }), ["2024-08-02"]);
  assert.deepEqual(releaseDaysOf("pce", { releases: r }), ["2007-03-01", "2007-03-30"]);
  assert.deepEqual(releaseDaysOf("pce", {}), []);
});

test("VIX1D read: Yahoo first, Cboe as backup, a failure is only a note", async () => {
  const csv = "DATE,OPEN,HIGH,LOW,CLOSE\r\n12/08/2026,9,10,8,9.5\r\n12/09/2026,14,16,13,15.85\r\n";
  assert.deepEqual(vixCsvRows(csv), [["2026-12-08", 9.5], ["2026-12-09", 15.85]]);
  let cboe = 0;
  const fetchFn = async () => { cboe++; return { ok: true, text: async () => csv }; };
  const chart = async () => ({ quotes: [{ date: new Date("2026-12-09T14:30:00Z"), close: 15.8 }, { date: new Date("2026-12-08T14:30:00Z"), close: null }] });
  const none = await loadVix1d([], { chart: () => { throw new Error("called"); }, fetchFn });
  assert.equal(none.days.size, 0);
  const y = await loadVix1d(["2026-12-09"], { chart, fetchFn });
  assert.deepEqual([y.days.get("2026-12-09"), y.source, cboe], [15.8, "yahoo", 0]);
  const b = await loadVix1d(["2026-12-09"], { chart: async () => { throw new Error("Too Many Requests"); }, fetchFn });
  assert.deepEqual([b.days.get("2026-12-09"), b.source, b.error, cboe], [15.85, "cboe", null, 1]);
  const f = await loadVix1d(["2026-12-09"], { chart: async () => ({ quotes: [] }), fetchFn: async () => ({ ok: false, status: 503 }) });
  assert.deepEqual([f.days.size, f.error], [0, "Cboe HTTP 503"]);
});

test("scorecard: expected against actual, from what the journal froze", () => {
  const vix1d = new Map([["2026-12-09", 15.85]]);
  const j = updateEventJournal(null, { cards: Object.values(at("2026-12-09T21:10:00Z", { vix1d })), nowIso: "2026-12-09T21:10:00Z" });
  const cpi = j.entries.find((e) => e.kind === "cpi-mom");
  assert.deepEqual(cpi.predicted.expected, { pct: 0.8, basis: "vix1d", asOf: "2026-12-09", scaledPct: 1.5 });
  assert.equal(cpi.predicted.typicalAbsPct, 0.8);
  assert.ok(!("expected" in updateEventJournal(null, { cards, nowIso: NOW }).entries[0].predicted), "switch off: the journal is as it was");
  const s = expectedScorecard([
    { ...cpi, moves: { SPY: { duringPct: -0.5 } } },
    { kind: "fomc", predicted: { typicalAbsPct: 0.9, expected: { pct: 1, basis: "scaled", scaledPct: 1 } }, moves: { SPY: { duringPct: 1.6 } } },
    { kind: "nfp", predicted: { typicalAbsPct: 0.7 }, moves: { SPY: { duringPct: 3 } } },
    { kind: "nfp", predicted: { expected: { pct: 1, basis: "vix1d" } } },
    { kind: "earnings", predicted: { impliedPct: 8 }, outcome: { movePct: -11 } },
    { kind: "earnings", noPrint: true, predicted: { impliedPct: 8 }, outcome: { movePct: 1 } },
    { kind: "company", predicted: { expected: { pct: 1 } }, moves: { SPY: { duringPct: 1 } } },
  ]);
  assert.deepEqual([s.macro.n, s.macro.expectedPct, s.macro.actualPct, s.macro.missPct, s.macro.insidePct], [2, 0.9, 1.05, 0.45, 50]);
  assert.deepEqual(Object.keys(s.macro.byKind), ["fomc", "cpi-mom"]);
  assert.deepEqual(s.macro.againstFixed, { n: 2, missPct: 0.45, fixedMissPct: 0.5 });
  assert.deepEqual(s.macro.againstScaled, { n: 1, missPct: 0.3, scaledMissPct: 1 });
  assert.deepEqual([s.earnings.n, s.earnings.insidePct, s.earnings.missPct], [1, 0, 3]);
  assert.equal(expectedScorecard([]).macro.n, 0);
  const f = (scorecard) => buildEventDeskFile({ prior: null, cards: [], reads: {}, journal: { entries: [] }, nowIso: NOW, today: "2026-12-07", scorecard });
  assert.ok(!("scorecard" in f(null)), "switch off: no field"); assert.equal(f(s).scorecard, s);
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (err) { console.error(`  FAIL ${name}\n${err.stack}`); process.exitCode = 1; }
}
console.log(`event-desk-smoke: ${passed}/${tests.length} passed`);
if (passed !== tests.length) process.exit(1);
