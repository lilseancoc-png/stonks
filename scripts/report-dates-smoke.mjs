#!/usr/bin/env node
// When sources name different days for a stock's next report (2026-12-26,
// lib/report-dates.mjs; Owner Settings REPORT_DATE_CHECK). The earlier day is
// the one the rules keep away from, and a disputed day never opens a trade.
// Made-up stocks and dates only. No network, no store, no AI.
// Run: node scripts/report-dates-smoke.mjs (engines-smoke runs it too).
import assert from "node:assert/strict";
import { reportDateFeed, lastReportDate, disputedReport, chainsWithDisputedReports, REPORT_DATE_RULES } from "../lib/report-dates.mjs";
import { buildEngineViews, buildCloseViews } from "../lib/engines/index.mjs";
import { evalEarnings, evalReversion } from "../lib/engines/signals.mjs";
import { straddleTiming } from "../lib/engines/straddle.mjs";
import { earningsEventPlay } from "../lib/event-play.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { nextTradingDate } from "../lib/us-equity-calendar.mjs";

let n = 0;
const ok = (name, fn) => { try { fn(); n++; console.log(`  ✓ ${name}`); } catch (err) { process.exitCode = 1; console.log(`FAIL ${name}`); console.log(err?.stack || err); } };

const TODAY = "2026-11-18", NOW = Date.parse("2026-11-18T16:00:00Z");
const ctx = { todayEt: TODAY };

ok("feed: each source's coming day, soonest first, funds and past days left out", () => {
  const feed = reportDateFeed({
    todayEt: TODAY, symbols: ["AAA", "BBB", "FND"], isEtf: (s) => s === "FND",
    nasdaq: new Map([["AAA|2026-12-10", "AM"], ["AAA|2026-11-02", "PM"], ["ZZZ|2026-12-01", "AM"], ["FND|2026-12-01", "AM"], ["BBB|2026-12-03", "odd"]]),
    tastytrade: { AAA: { date: "2026-11-24", session: "PM" }, FND: { date: "2026-12-01", session: "AM" } },
    webull: { AAA: "2026-11-24", BBB: "not a date" },
  });
  assert.deepEqual(feed, {
    AAA: [{ date: "2026-11-24", session: "PM", source: "tastytrade" }, { date: "2026-11-24", session: "TBD", source: "webull" }, { date: "2026-12-10", session: "AM", source: "nasdaq" }],
    BBB: [{ date: "2026-12-03", session: "TBD", source: "nasdaq" }],
  });
  assert.deepEqual(reportDateFeed({ todayEt: "bad", symbols: ["AAA"], webull: { AAA: "2026-12-01" } }), {});
  assert.deepEqual(reportDateFeed({ todayEt: TODAY }), {});
});

ok("disputed: only a day two or more days earlier counts; later, same and next-day dates change nothing", () => {
  const main = { date: "2026-12-10", session: "PM" };
  const at = (date, session = "AM") => [{ date, session, source: "tastytrade" }];
  assert.deepEqual(disputedReport(main, at("2026-11-24"), ctx), { date: "2026-11-24", session: "AM", source: "tastytrade", main });
  assert.equal(disputedReport(main, at("2026-12-20"), ctx), null, "a later day elsewhere");
  assert.equal(disputedReport(main, at("2026-12-10"), ctx), null, "the same day");
  assert.equal(disputedReport(main, at("2026-12-09"), ctx), null, "one day apart is the same report");
  assert.equal(disputedReport(main, at("2026-12-08"), ctx).date, "2026-12-08", "two days apart is not");
  assert.equal(disputedReport(main, at("2026-11-17"), ctx), null, "the earlier day has passed");
  assert.equal(disputedReport(main, at(TODAY), ctx).date, TODAY, "today still counts");
  assert.equal(disputedReport({ date: "2026-11-10" }, at("2026-11-24"), ctx), null, "our own day has passed");
  assert.equal(disputedReport(null, at("2026-11-24"), ctx), null, "no date of ours: the backups fill it");
  assert.equal(disputedReport(main, null, ctx), null); assert.equal(disputedReport(main, [null, {}], ctx), null);
});

ok("disputed: a day right after the last report is that report, not the next one", () => {
  const main = { date: "2027-02-04", session: "PM" };
  const others = [{ date: "2026-11-20", session: "TBD", source: "webull" }, { date: "2027-01-28", session: "PM", source: "nasdaq" }];
  const last = lastReportDate(TODAY, [{ date: "2026-08-05", epsActual: 1 }], [{ date: "2026-11-12", epsActual: 2 }, { date: "2026-11-24", epsActual: 2 }, { date: "2026-11-17", epsEstimate: 2 }]);
  assert.equal(last, "2026-11-12", "only a report with its EPS on file, on or before today");
  assert.equal(disputedReport(main, others, { ...ctx, lastReport: last }).date, "2027-01-28", "skips the stale day and reads the next one");
  assert.equal(disputedReport(main, others, ctx).date, "2026-11-20", "with no report on file the soonest day stands");
  assert.equal(lastReportDate(TODAY, null, undefined, []), null);
  assert.ok(REPORT_DATE_RULES.minGapDays < 80, "a quarter apart is always allowed");
});

ok("Top Picks copy: the earlier day with its dispute, no implied move, and the shared chains untouched", () => {
  const chains = {
    AAA: { spot: 100, fundamentals: { nextEarningsDate: "2026-12-10", nextEarningsSession: "PM", nextEarningsSource: "yahoo" }, earningsHx: { events: [{ date: "2026-09-03", epsActual: 1 }], next: { date: "2026-12-10", session: "PM", daysUntil: 22, impliedMovePct: 7, ivPre: 0.5, pre10Pct: 0.02 } } },
    BBB: { spot: 50, fundamentals: { nextEarningsDate: "2026-12-10" } },
    CCC: { spot: 20, fundamentals: { nextEarningsDate: "2026-12-10", nextEarningsSession: "AM" } },
    DDD: { spot: 20 },
  };
  const before = JSON.stringify(chains);
  const feed = { AAA: [{ date: "2026-11-24", session: "AM", source: "tastytrade" }], BBB: [{ date: "2026-12-20", session: "AM", source: "nasdaq" }], CCC: [{ date: "2026-12-01", session: "TBD", source: "webull" }], DDD: [{ date: "2026-12-01", session: "TBD", source: "webull" }] };
  const out = chainsWithDisputedReports(chains, feed, TODAY, { nowMs: NOW });
  assert.equal(JSON.stringify(chains), before, "the shared chains are never changed");
  const f = out.chains.AAA.fundamentals, nx = out.chains.AAA.earningsHx.next;
  assert.equal(f.nextEarningsDate, "2026-11-24"); assert.equal(f.nextEarningsSession, "AM"); assert.equal(f.nextEarningsSource, "tastytrade-earlier");
  assert.equal(nx.date, "2026-11-24"); assert.equal(nx.daysUntil, 6); assert.equal(nx.impliedMovePct, null); assert.equal(nx.ivPre, null); assert.equal(nx.pre10Pct, 0.02);
  assert.deepEqual(nx.dispute, { date: "2026-12-10", session: "PM", source: "tastytrade" });
  assert.equal(out.chains.BBB, chains.BBB, "a later day elsewhere: the same object");
  assert.equal(out.chains.CCC.fundamentals.nextEarningsDate, "2026-12-01"); assert.equal(out.chains.CCC.earningsHx, undefined);
  assert.equal(out.chains.DDD, chains.DDD);
  assert.deepEqual(out.disputed.map((d) => d.symbol), ["AAA", "CCC"]);
  const same = chainsWithDisputedReports(chains, {}, TODAY, { nowMs: NOW });
  assert.equal(same.chains, chains, "nothing disputed: the very same map"); assert.deepEqual(same.disputed, []);
  assert.equal(chainsWithDisputedReports(chains, null, TODAY).chains, chains, "switched off");
});

ok("Top Picks: no earnings play on a disputed day; the same record opens one when the day is agreed", () => {
  const hx = { events: [0.04, 0.03, -0.01, 0.05, 0.02].map((m, i) => ({ date: `2025-0${i + 1}-15`, movePct: m })), next: { date: "2026-11-24", session: "PM", pre10Pct: 0.01 } };
  const season = { n: 30, negativeShare: 0.3 };
  assert.equal(earningsEventPlay({ side: "call", earningsHx: hx, season }).ok, true);
  const no = earningsEventPlay({ side: "call", earningsHx: { ...hx, next: { ...hx.next, dispute: { date: "2026-12-10" } } }, season });
  assert.equal(no.ok, false); assert.match(no.reason, /sources disagree on the report date \(also listed for 2026-12-10\)/);
});

// Engine views from a rising year of bars, one report on file in September.
const weekdays = (end, k) => { const out = [], d = new Date(end + "T12:00:00Z"); while (out.length < k) { if (d.getUTCDay() % 6) out.unshift(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1); } return out; };
const bars = weekdays("2026-11-17", 420).map((t, i) => { const c = 60 * Math.exp(i * 0.003) * (1 + 0.002 * Math.sin(i * 0.9)); return { t, o: c * 0.998, h: c * 1.008, l: c * 0.99, c, v: 1e6 }; });
const spot = bars.at(-1).c;
const rows = ["2025-09-11", "2025-12-11", "2026-03-12", "2026-06-11", "2026-09-10"].map((date) => ({ date, session: "PM", epsActual: 1.1, epsEstimate: 1, movePct: 0.02, pre10Pct: 0.02 }));
const engineInput = (nextDate, reportDates, extra = {}) => ({
  today: TODAY, nowMs: NOW, tickers: ["AAA"], barsOf: () => bars, chains: { AAA: { spot, chains: {}, earningsHx: { events: rows, next: { date: nextDate, session: "PM" } } } },
  earningsStore: { tickers: { AAA: { events: [...rows, { date: nextDate, session: "PM" }] } } }, reportDates, ...extra,
});
const NEAR = { AAA: [{ date: "2026-11-23", session: "PM", source: "nasdaq" }] };

ok("engine views: the earlier day drives the report rules, marked as a backup date with our own beside it", () => {
  const off = buildEngineViews(engineInput("2026-12-10", null));
  assert.equal(off.views.AAA.earn.next.date, "2026-12-10"); assert.deepEqual(off.health.earnDisputed, []);
  const on = buildEngineViews(engineInput("2026-12-10", NEAR));
  const nx = on.views.AAA.earn.next;
  assert.equal(nx.date, "2026-11-23"); assert.equal(nx.source, "nasdaq-backup"); assert.deepEqual(nx.dispute, { date: "2026-12-10", session: "PM" });
  assert.ok(nx.sessionsUntil < off.views.AAA.earn.next.sessionsUntil); assert.deepEqual(on.health.earnDisputed, ["AAA"]);
  assert.deepEqual(on.views.AAA.earn.last, off.views.AAA.earn.last, "the last report is unchanged");
  // Later elsewhere, or a day that is really the last report: our day stands.
  for (const other of ["2026-12-20", "2026-12-09"]) assert.deepEqual(buildEngineViews(engineInput("2026-12-10", { AAA: [{ date: other, session: "PM", source: "nasdaq" }] })).views.AAA.earn, off.views.AAA.earn);
});

ok("engines: a disputed day never opens a run-in or a straddle", () => {
  // Both days sit inside the run-in's window (4 to 9 sessions away), so only
  // the disagreement can stop it.
  const V = (reportDates) => { const v = buildEngineViews(engineInput("2026-12-01", reportDates)).views.AAA; v.live = { ...v.live, iv: { band: "normal" } }; return v; };
  const c = { date: TODAY, macroState: "neutral", regime: { cell: "up-calm" }, env: {} };
  const runIn = (v) => evalEarnings(v, c).filter((x) => x.setup === "run-in").length;
  const agreed = V(null), disputed = V({ AAA: [{ date: "2026-11-24", session: "PM", source: "nasdaq" }] });
  for (const v of [agreed, disputed]) assert.ok(v.earn.next.sessionsUntil >= 4 && v.earn.next.sessionsUntil <= 9);
  assert.equal(runIn(agreed), 1, "the agreed day opens the run-in"); assert.equal(runIn(disputed), 0, "the disputed one does not");
  assert.match(straddleTiming(disputed.earn, "2026-11-24").skip, /backup|sources disagree/);
  assert.match(straddleTiming({ next: { date: "2026-11-20", session: "PM", exitBy: "2026-11-20", dispute: { date: "2026-11-24" } } }, "2026-11-20").skip, /sources disagree/);
});

ok("close views: the earlier day counts for the next morning, and lets go once it has passed", () => {
  const mk = (disputedDate, today) => {
    const b = [...bars, { ...bars.at(-1), t: TODAY }], v = buildEngineViews(engineInput("2026-12-10", { AAA: [{ date: disputedDate, session: "PM", source: "nasdaq" }] }));
    return buildCloseViews({ today, views: v.views, chains: engineInput("2026-12-10", null).chains, barsOf: () => b, earningsStore: engineInput("2026-12-10", null).earningsStore }).AAA;
  };
  assert.equal(nextTradingDate(TODAY), "2026-11-19");
  assert.equal(mk("2026-11-20", TODAY).earn.next.date, "2026-11-20");
  assert.equal(mk(TODAY, TODAY).earn.next.date, "2026-12-10", "tonight's date has passed by the next morning");
});

ok("engines: Reversion buys a washout with the agreed day, and stands aside two sessions before the earlier one", () => {
  // Three hard down days at the end of a long rise.
  const wash = bars.map((x) => ({ ...x })), k = wash.length;
  for (let i = k - 3; i < k; i++) { const c = wash[k - 4].c * (1 - 0.035 * (i - k + 4)); wash[i] = { ...wash[i], o: c * 1.02, h: c * 1.025, l: c * 0.995, c }; }
  const c = { date: TODAY, macroState: "neutral", regime: { cell: "up-calm" }, env: {} };
  const run = (reportDates) => { const i = engineInput("2026-12-10", reportDates, { barsOf: () => wash }); i.chains.AAA.spot = wash.at(-1).c; const v = buildEngineViews(i).views.AAA; return { until: v.earn.next.sessionsUntil, n: evalReversion(v, c).length }; };
  assert.ok(run(null).n > 0, "the agreed day is far enough away");
  assert.deepEqual(run({ AAA: [{ date: "2026-11-20", session: "PM", source: "nasdaq" }] }), { until: 2, n: 0 });
});

ok("the switch: on by default, marked as pick-changing, with its warning", () => {
  const d = ownerSettingDef("REPORT_DATE_CHECK");
  assert.ok(d); assert.equal(d.default, true); assert.equal(d.picks, true); assert.equal(d.impact, "high"); assert.ok(d.warn);
});

console.log(process.exitCode ? "report-dates-smoke: FAILED" : `report-dates-smoke: ${n} checks passed`);
