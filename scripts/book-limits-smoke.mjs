#!/usr/bin/env node
// Limits for the whole book (2027-01-13; docs/engines.md "Limits for the whole
// book"): the bad-day estimate and its score (lib/engines/bad-day.mjs), the
// daily loss stop's shared count (lib/engines/day-loss.mjs), the numbers and
// the Owner Settings switches. The two limits inside a run (stepBook) are
// tested in scripts/engines-smoke.mjs, which also runs this file.
// No network, no store, no AI. Run: node scripts/book-limits-smoke.mjs
import assert from "node:assert/strict";
import { BAD_DAY, dailyMoves, badDayReader, badDayWhy, dayResult, stepBadDay, badDayView } from "../lib/engines/bad-day.mjs";
import { dayStart, openDay, closeDay, signalDayPnl } from "../lib/engines/day-loss.mjs";
import { ENGINES, engineSwitches, engineSpecs, ENGINE_FIXES } from "../lib/engines/config.mjs";
import { newEngineState, adoptRules } from "../lib/engines/learn.mjs";
import { NAV, navPlan } from "../lib/engines/nav-sizing.mjs";
import { TECH_GROUPS } from "../lib/engines/hedge.mjs";
import { mirrorOpenGate, activeControls, accountLimits } from "../lib/owner-controls.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { addSessions } from "../lib/us-equity-calendar.mjs";

let passed = 0;
const ok = (name, fn) => { try { fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} ${a} vs ${b}`);

// ---- a made-up year ---------------------------------------------------------
const TODAY = "2026-12-22", YDAY = "2026-12-21", NOW = Date.parse("2026-12-22T16:00:00Z");
const sessions = []; for (let d = "2025-12-10"; d < TODAY; d = addSessions(d, 1)) sessions.push(d);
const N = sessions.length;
// Moves by day: a stock that follows SPY twice over, one that goes the other
// way, and one of its own. `last` sets how rough the final 30 days are.
function year(last = 1) {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  const px = { SPY: 500, UP2: 100, INV: 50, OWN: 80 }, bars = Object.fromEntries(Object.keys(px).map((s) => [s, []]));
  sessions.forEach((t, i) => {
    const k = i >= N - 30 ? last : 1, m = rnd() * 0.02 * k, own = rnd() * 0.02;
    const mv = { SPY: m, UP2: 2 * m, INV: -m, OWN: own };
    for (const s of Object.keys(px)) { if (i) px[s] *= 1 + mv[s]; bars[s].push({ t, o: px[s], h: px[s], l: px[s], c: px[s] }); }
  });
  return { bars, px };
}
const daysOf = (y, extra = null, through = YDAY) => dailyMoves({ symbols: Object.keys(y.bars), barsOf: (s) => y.bars[s], extra, through });
const lot = (symbol, shares, spot, o = {}) => ({ tradeId: `T-${symbol}-${shares}`, engine: "technicals", symbol, side: "shares", entrySpot: spot, lastSpot: spot, contract: { structure: "shares", shares, mid: spot }, ...o });
const readerOf = (y, o = {}) => badDayReader({ days: daysOf(y), nowMs: NOW, today: TODAY, spotOf: (s) => y.px[s], ...o });

ok("the numbers: 20% of the account for tech, 2% for the bad day, and the three groups", () => {
  assert.equal(NAV.techPct, 20); assert.equal(NAV.badDayPct, 2);
  const p = navPlan({ nav: 10000000 });
  assert.equal(p.caps.techUsd, 2000000); assert.equal(p.caps.badDayUsd, 200000); assert.equal(p.caps.themeUsd, 1000000, "each group keeps its own 10%");
  assert.deepEqual([...TECH_GROUPS], ["Mega-cap tech", "Semis & hardware", "Software & IT services"]);
});

ok("the larger of two: a rough last month raises the estimate, a calm one never lowers it", () => {
  const rough = year(3), calm = year(0.2), book = (y) => [lot("UP2", 1000, y.px.UP2)];
  const a = readerOf(rough).read(book(rough)), b = readerOf(calm).read(book(calm));
  assert.ok(a.ok && b.ok);
  assert.equal(a.by, "swings"); assert.ok(a.scale > 1.3, `scale ${a.scale}`); near(a.usd, a.replay * a.scale, 1e-6); assert.ok(a.usd > a.replay);
  assert.equal(b.by, "replay"); assert.ok(b.scale < 1); assert.equal(b.usd, b.replay, "never under the year's replay");
  assert.equal(a.trades, 1);
});

ok("no reading, and so no limit: no moves, old moves, too few days; an empty book is a zero", () => {
  const y = year();
  assert.match(badDayReader({ days: null, nowMs: NOW, today: TODAY }).why, /could not be read/);
  const old = badDayReader({ days: daysOf(y), nowMs: NOW, today: addSessions(TODAY, 2) });
  assert.equal(old.ok, false); assert.match(old.why, /newest daily moves are from/);
  assert.equal(badDayReader({ days: daysOf(y), nowMs: NOW, today: addSessions(TODAY, 1) }).ok, true, "two sessions old still reads");
  const short = { bars: Object.fromEntries(Object.entries(y.bars).map(([s, b]) => [s, b.slice(-40)])), px: y.px };
  assert.match(readerOf(short).why, /only \d+ days of moves/);
  const flat = readerOf(y).read([]);
  assert.equal(flat.ok, true); assert.equal(flat.usd, 0); assert.equal(badDayWhy(flat, 1, 100, { symbol: "UP2", side: "call" }), null);
});

ok("today's unfinished bar does not count as a day, and the sector funds' bars are read too", () => {
  const y = year();
  for (const s of Object.keys(y.bars)) y.bars[s].push({ t: TODAY, c: y.px[s] * 0.5 });
  const d = badDayReader({ days: daysOf(y), nowMs: NOW, today: TODAY });
  assert.equal(d.to, YDAY); assert.ok(d.bySym.SPY.every((m) => Math.abs(m) < 0.2), "the half-price bar is not in it");
  assert.equal(badDayReader({ days: daysOf(y, null, TODAY), nowMs: NOW, today: TODAY }).to, TODAY, "after the close it is");
  assert.ok(badDayReader({ days: daysOf(y, { XLE: y.bars.OWN }), nowMs: NOW, today: TODAY }).bySym.XLE);
});

ok("the whole book is read: Top Picks beside the engines, at the size Webull holds", () => {
  const y = year(), open = [lot("UP2", 1000, y.px.UP2)];
  const alone = readerOf(y).read(open).usd;
  const top = { symbol: "OWN", side: "call", entryDate: "2026-12-10", entrySpot: y.px.OWN, lastSpot: y.px.OWN, contract: { structure: "shares", shares: 5000, mid: y.px.OWN } };
  const both = readerOf(y, { flagship: [top] }).read(open);
  assert.equal(both.trades, 2); assert.notEqual(Math.round(both.usd), Math.round(alone));
  const half = readerOf(y, { held: { [open[0].tradeId]: { state: "filled", openQty: 500, filledQty: 500 } } }).read(open);
  near(half.usd / alone, 0.5, 0.01, "Webull holds half the shares");
});

ok("the limit: over 2% a new long is held back; a put on it, or a stock that rose on the bad days, is a hedge", () => {
  const y = year(), r = readerOf(y).read([lot("UP2", 1000, y.px.UP2)]);
  const lim = r.usd * 0.9, nav = lim / 0.02;
  const why = badDayWhy(r, lim, nav, { symbol: "UP2", side: "call" });
  assert.match(why, /^bad-day limit: a 1-in-20 bad day on the whole book is \$[\d,]+, 2\.2% of the account \(limit \$[\d,]+, 2%\)$/);
  assert.equal(badDayWhy(r, r.usd * 1.01, nav, { symbol: "UP2", side: "call" }), null, "under the limit");
  assert.equal(badDayWhy(r, null, nav, { symbol: "UP2", side: "call" }), null, "no account value");
  assert.equal(badDayWhy({ ok: false }, lim, nav, { symbol: "UP2", side: "call" }), null, "no estimate");
  assert.equal(badDayWhy(r, lim, nav, { symbol: "UP2", side: "put" }), null, "a put on what fell");
  assert.equal(badDayWhy(r, lim, nav, { symbol: "INV", side: "call" }), null, "a long that rose on those days");
  assert.ok(badDayWhy(r, lim, nav, { symbol: "INV", side: "put" }), "a put on what rose adds to it");
  assert.ok(badDayWhy(r, lim, nav, { symbol: "NOPE", side: "put" }), "no moves on file: not taken for a hedge");
  assert.ok(!BAD_DAY.engines.includes("reversion") && !BAD_DAY.engines.some((id) => ENGINES[id].core));
});

ok("the score: each day's trades run through the next session, misses counted beside the old reading's", () => {
  const y = year(), open = [lot("UP2", 1000, y.px.UP2)], day = (i) => sessions[i];
  // Yesterday's reading, scored today: the day's own estimate stands.
  const r = readerOf(y);
  const st0 = { pending: [{ date: day(N - 2), est: 10, replay: 5, nav: 1e7, pos: [{ y: "UP2", S: y.px.UP2, n: 1000 }] }], rows: [] };
  const mv = r.bySym.UP2[r.dates.indexOf(day(N - 1))];
  const st = stepBadDay(st0, { reader: r, open, today: TODAY, nav: 1e7 });
  assert.equal(st.rows.length, 1); assert.equal(st.rows[0].next, day(N - 1)); near(st.rows[0].pnl, 1000 * y.px.UP2 * mv, 1);
  assert.equal(st.rows[0].miss, st.rows[0].pnl < -10); assert.equal(st.rows[0].missReplay, st.rows[0].pnl < -5);
  assert.equal(st.pending.length, 1); assert.equal(st.pending[0].date, TODAY); assert.equal(st.pending[0].pos.length, 1);
  // A second run the same day writes over the first; nothing is scored twice.
  const st2 = stepBadDay(st, { reader: r, open: [...open, lot("OWN", 100, y.px.OWN)], today: TODAY, nav: 1e7 });
  assert.equal(st2.rows.length, 1); assert.equal(st2.pending.length, 1); assert.equal(st2.pending[0].pos.length, 2);
  // Kept as JSON and read back.
  assert.deepEqual(JSON.parse(JSON.stringify(st2)), st2);
  // A gap in the closes: the day is dropped, not scored on a later one.
  const gap = stepBadDay({ pending: [{ ...st0.pending[0], date: day(N - 3) }], rows: [] }, { reader: { ...r, dates: r.dates.filter((d) => d !== day(N - 2)) }, open, today: TODAY });
  assert.equal(gap.rows.length, 0); assert.ok(!gap.pending.some((p) => p.date === day(N - 3)));
  // No reading this run: what was kept stays, and the page says why.
  const none = stepBadDay(st2, { reader: { ok: false, why: "x" }, open, today: TODAY });
  assert.equal(none.rows.length, 1); assert.equal(none.last.ok, false); assert.equal(badDayView(none).why, "x");
  assert.equal(stepBadDay(null, { reader: r, open: [], today: TODAY }).pending.length, 0, "an empty book has nothing to score");
  // An option goes through its own pricing, and an unknown symbol moves with SPY.
  const call = { y: "UP2", S: 100, T: 0.1, l: [["c", 100, 1, 0.4]] };
  const up = r.bySym.UP2.findIndex((m) => m > 0.005), dn = r.bySym.UP2.findIndex((m) => m < -0.005);
  assert.ok(dayResult(r.BR, [call], r.bySym, up) > 0 && dayResult(r.BR, [call], r.bySym, dn) < 0);
  near(dayResult(r.BR, [{ y: "NEWCO", S: 10, n: 100 }], r.bySym, up), 1000 * r.bySym.SPY[up], 1e-6);
});

ok("the page's block: against the limit, and 20 misses in 250 days ask for another look", () => {
  const plan = navPlan({ nav: 10000000 }), last = { date: TODAY, ok: true, usd: 250000, replay: 200000, scale: 1.25, by: "swings", trades: 9, to: YDAY, sizes: "webull" };
  const rows = Array.from({ length: 300 }, (_, i) => ({ date: `d${i}`, next: `n${i}`, est: 100, replay: 80, pnl: i % 12 === 0 ? -120 : i % 12 === 1 ? -90 : 10, miss: i % 12 === 0, missReplay: i % 12 <= 1 }));
  const v = badDayView({ last, rows }, { on: true, plan, held: 3 });
  assert.equal(v.over, true); assert.equal(v.pct, 2.5); assert.equal(v.limitPct, 2); assert.equal(v.limitUsd, 200000); assert.equal(v.held, 3); assert.equal(v.why, null);
  assert.equal(v.score.days, 250); assert.equal(v.score.expected, 12.5); assert.equal(v.score.misses, rows.slice(-250).filter((r) => r.miss).length); assert.ok(v.score.misses >= 20); assert.ok(v.score.missesReplay > v.score.misses); assert.equal(v.score.review, true); assert.equal(v.score.recent.length, 5);
  const noNav = badDayView({ last, rows: [] });
  assert.equal(noNav.over, false); assert.match(noNav.why, /no account value/); assert.equal(noNav.score.days, 0);
  assert.equal(badDayView(null).ok, false);
});

// ---- the daily loss stop ----------------------------------------------------
const day0 = "2026-12-21", run = (d, t) => `${d}T${t}:00.000Z`;
const sh = (id, engine, entryDate, pct, o = {}) => ({ tradeId: id, engine, symbol: id, side: "shares", entryDate, optionPnlPct: pct, contract: { structure: "shares", shares: 100, mid: 100, qty: 1 }, ...o });
ok("one count: signal engines' closed and open results since the day's first marks; core and voided trades out", () => {
  const rec = { open: [sh("A", "technicals", run(day0, "16:00"), 1), sh("CORE", "momentum", run(day0, "16:00"), -50)], closed: [] };
  openDay(rec, day0); closeDay(rec);
  const a0 = rec.day.last.A; assert.equal(a0, 100, "$100 up on $10,000");
  // Next day, before the engines' first run: yesterday's last marks, nothing lost yet.
  assert.equal(signalDayPnl(rec, TODAY), 0);
  openDay(rec, TODAY);
  rec.open[0].optionPnlPct = -2; rec.open[1].optionPnlPct = -60;
  assert.equal(signalDayPnl(rec, TODAY), -300, "from +$100 to -$200; the core holding's fall is not in it");
  rec.closed.push(sh("B", "flow", run(TODAY, "15:00"), -5, { exitDate: run(TODAY, "18:00") }), sh("V", "flow", run(TODAY, "15:00"), -50, { exitDate: run(TODAY, "18:00"), outcome: "void" }), sh("OLD", "flow", run(day0, "15:00"), -50, { exitDate: run(day0, "18:00") }));
  assert.equal(signalDayPnl(rec, TODAY), -800);
  // A trade opened by the run in hand counts nothing until it has moved.
  rec.open.push(sh("NEW", "technicals", run(TODAY, "20:30"), -4));
  assert.equal(signalDayPnl(rec, TODAY), -1200); assert.equal(signalDayPnl(rec, TODAY, { enteredAt: run(TODAY, "20:30") }), -800);
  // The state file's old marks carry over the first run after the change.
  const old = { open: [sh("A", "technicals", run(day0, "16:00"), 1)], closed: [] };
  assert.deepEqual(dayStart(old, TODAY, { legacy: { date: TODAY, start: { A: 700 } } }), { A: 700 });
  assert.deepEqual(dayStart(old, TODAY), { A: 100 });
});
ok("the Webull side reads the engines' number: it stops signal and Top Picks buys, not the core engines' monthly ones", () => {
  const none = activeControls(null, NOW), isCore = (id) => !!ENGINES[id]?.core;
  const ledger = { trades: { x: { id: "x", symbol: "X", engine: "momentum", state: "closed", instrument: "stock", structure: "shares", fillPrice: 100, closeFillPrice: 50, filledQty: 1000, closedQty: 1000, engineEntryIso: "2026-11-02T16:00:00Z", closeFillIso: "2026-12-22T15:30:00Z" } } };
  const g = (lim, engineDay, e) => mirrorOpenGate(none, accountLimits({ ACCOUNT_LIMIT_DAY_LOSS_USD: String(lim) }), { nowMs: NOW, engineDay, isCore })(e, ledger, { engineEntryPrice: 1, requestedQty: 1 });
  assert.equal(g(1000, -900, { symbol: "N", engine: "flow" }), null, "the core holding's $50,000 close does not trip it");
  assert.match(g(900, -900, { symbol: "N", engine: "flow" }), /daily loss stop/);
  assert.match(g(900, -900, { symbol: "N" }), /daily loss stop/, "a Top Picks buy too");
  assert.equal(g(900, -900, { symbol: "N", engine: "momentum" }), null, "a core engine's monthly buy goes through");
  assert.equal(g(0, -900, { symbol: "N", engine: "flow" }), null, "off by default");
  assert.equal(g(1000, null, { symbol: "N", engine: "flow" }), null, "no record in hand: the engines' own closes at Webull, none here");
});

ok("switches: the bad-day limit on and the tech cap off by default (Owner, 2026-12-23), each its own switch; the loss stop stays off", () => {
  const sw = engineSwitches({}).fixes; assert.equal(sw.badDayLimit, true); assert.equal(sw.techCap, false);
  // Only a clear yes turns the cap on; an empty or odd value leaves it off, and only a clear no turns the limit off.
  for (const v of ["1", "on", "true"]) assert.equal(engineSwitches({ ENGINES_TECH_CAP: v }).fixes.techCap, true, v);
  for (const v of ["", "0", "off", "maybe", undefined]) { const f = engineSwitches({ ENGINES_TECH_CAP: v }).fixes; assert.equal(f.techCap, false, String(v)); assert.equal(f.badDayLimit, true); }
  assert.equal(engineSwitches({ ENGINES_BOOK_LIMIT: "off" }).fixes.badDayLimit, false);
  for (const [key, on] of [["ENGINES_TECH_CAP", false], ["ENGINES_BOOK_LIMIT", true]]) { const d = ownerSettingDef(key); assert.ok(d && d.kind === "switch" && d.default === on && d.scope === "build" && d.group === "Strategy engines", key); }
  // Both switches' help says what the tests found.
  assert.match(ownerSettingDef("ENGINES_TECH_CAP").help, /off by the Owner's choice/); assert.match(ownerSettingDef("ENGINES_TECH_CAP").help, /\$11,173 a year less.*less profit on 16 of 19/);
  assert.match(ownerSettingDef("ENGINES_BOOK_LIMIT").help, /not shown to cut losses dependably/);
  assert.equal(ownerSettingDef("ACCOUNT_LIMIT_DAY_LOSS_USD").default, 0); assert.equal(accountLimits({}).dayLossUsd, null); assert.equal(accountLimits({}).newPerDay, null);
  assert.deepEqual([...ENGINE_FIXES.find((f) => f.id === "badDayLimit").engines], [...BAD_DAY.engines]);
  const specs = engineSpecs({ techCap: false, badDayLimit: false });
  assert.equal(specs.technicals.techCap, false); assert.equal(specs.technicals.badDayLimit, false); assert.equal(specs.reversion.techCap, false);
  assert.equal(specs.reversion.badDayLimit, undefined, "Reversion was never under it"); assert.equal(specs.downside.badDayLimit, false);
  const chain = (r) => { const out = []; for (let x = r; x; x = x.before) out.push(x); return out; };
  for (const id of ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion", "downside"]) assert.equal(chain(ENGINES[id].rules).filter((x) => /^New rules \(limits for the whole book\)/.test(x.note || "")).length, 1, id);
  for (const id of ["trend", "momentum", "rotation"]) assert.ok(!chain(ENGINES[id].rules).some((x) => /limits for the whole book/.test(x.note || "")), id);
});

ok("as shipped: the step names the bad-day limit alone, and Reversion, which only the tech cap touches, sees no rules change", () => {
  const specsOf = (env) => { const s = engineSwitches(env); return engineSpecs(s.fixes, s.trials, s.inst, s.maxQty, s.putMaxQty, s.caps, s.leads); };
  const shipped = specsOf({}), capOn = specsOf({ ENGINES_TECH_CAP: "1" }), none = specsOf({ ENGINES_BOOK_LIMIT: "0" });
  for (const id of ["earnings", "macro", "technicals", "fundamentals", "flow", "downside"]) {
    const r = shipped[id].rules;
    assert.match(r.note, /^New rules \(limits for the whole book\): with sizes set from the account, no new buy while a 1-in-20 bad day/, id); assert.doesNotMatch(r.note, /tech/, id);
    assert.equal(r.date, "2027-01-13"); assert.equal(shipped[id].badDayLimit, undefined, id); assert.notEqual(shipped[id].techCap, true, id);
  }
  // The day it goes live: the engines under the limit log one change;
  // Reversion's rules number, key and record stay as they were.
  const before = (id) => ({ ...newEngineState(shipped[id]), rules: none[id].rules.n, rulesKey: none[id].rules.key });
  assert.equal(adoptRules(before("technicals"), shipped.technicals, "2027-01-13").kind, "rules");
  const rev = before("reversion"); assert.ok(!/booklimits/.test(rev.rulesKey));
  assert.equal(adoptRules(rev, shipped.reversion, "2027-01-13"), null); assert.equal(rev.rulesFrom, undefined); assert.equal(rev.log.length, 0);
  // Switching the cap on, then off again, is logged each time.
  assert.match(adoptRules(rev, capOn.reversion, "2027-02-01").text, /three tech groups/);
  assert.match(adoptRules(rev, shipped.reversion, "2027-02-02").text, /Tech cap: .* is switched off/);
});

console.log(`book limits smoke: ${passed} checks passed${process.exitCode ? " (with failures)" : ""}`);
