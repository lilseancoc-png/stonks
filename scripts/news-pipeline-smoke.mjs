#!/usr/bin/env node
// News pipeline + grade v2 smoke (2026-11-29). Offline, no network, no AI.
//   node scripts/news-pipeline-smoke.mjs
// Covers lib/news-events.mjs (event cleaning, the 8-K and call inputs, the
// log and its measurement), lib/news-positions.mjs (flag / tighten / close
// against open trades and the follow-up log), lib/news-feed.mjs (one story
// across sources, source tiers), the article-text rate on source health and
// lib/grade-v2.mjs (parts, chances, shadow append, refit, measurement).
import assert from "node:assert/strict";
import {
  NEWS_EVENTS_SCHEMA, NEWS_EVENTS_PROMPT, NEWS_EVENT_TYPES, newsEventsEnabled, cleanNewsEvents, filingHardEvents, filingsFor, callChangesFor,
  eventInputsBlock, eventInputsKey, moveSince, moveText, updateNewsEventLog, measureNewsEvents, newsEventsEvidenceTest, countedEvents,
} from "../lib/news-events.mjs";
import { checkNewsPositions, killerFor, topPickTrade, engineTrade, updateNewsPositionLog, newsPositionSummary, newsPositionActEnabled } from "../lib/news-positions.mjs";
import { mergeSameStories, sourceTierOf, sourceWeight } from "../lib/news-feed.mjs";
import {
  gradeV2Row, gradeV2Rows, gradeV2Parts, gradeV2Inputs, addGradeV2ToShadow, eventReading, fitGradeV2, measureGradeV2, gradeV2History,
  gradeV2EvidenceTest, gradeV2CalibrationSources, gradeV2Enabled, GRADE_V2_KEYS, GRADE_V2_PRIOR, GRADE_V2_FIT,
} from "../lib/grade-v2.mjs";
import { SHADOW_LABELS } from "../lib/shadow-signals.mjs";
import { buildEntrySnapshot } from "../lib/trade-snapshot.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const NOW = "2026-11-30T16:00:00.000Z";

// --- structured events --------------------------------------------------------------
test("schema and prompt: every field required, enums closed, off restores the old read", () => {
  const it = NEWS_EVENTS_SCHEMA.items;
  assert.deepEqual(it.required.slice().sort(), ["confidence", "horizon", "novelty", "priced", "role", "sourceTitle", "surprise", "type"]);
  assert.deepEqual(it.properties.type.enum, NEWS_EVENT_TYPES);
  assert.ok(/ALWAYS present/.test(NEWS_EVENTS_PROMPT));
  assert.equal(newsEventsEnabled({}), true);
  assert.equal(newsEventsEnabled({ NEWS_EVENTS: "0" }), false);
});

const headlines = [
  { title: "Acme cuts full-year revenue outlook on weak demand", publisher: "Reuters", publishedAt: "2026-11-30T12:00:00Z", body: "Acme lowered..." },
  { title: "Acme shares slide after guidance cut", publisher: "Yahoo Finance", publishedAt: "2026-11-30T13:00:00Z" },
];
const filings = [{ title: "Acme 8-K: Item 4.02 non-reliance on prior financial statements", publishedAt: "2026-11-29T21:00:00Z", items: ["4.02"], eventClass: "restatement", accession: "0001" }];

test("cleaning keeps supported events, drops invented ones, caps analyst surprise and headline-only confidence", () => {
  const raw = [
    { type: "guidance", novelty: "new", surprise: -2, horizon: "quarters", confidence: "high", priced: "partly", role: "none", sourceTitle: "Acme cuts full-year revenue outlook on weak demand" },
    { type: "analyst", novelty: "new", surprise: 2, horizon: "days", confidence: "high", priced: "no", role: "none", sourceTitle: "Acme shares slide after guidance cut" },
    { type: "deal", novelty: "new", surprise: 2, horizon: "days", confidence: "high", priced: "no", role: "target", sourceTitle: "Acme agrees to be bought by Globex" },
    { type: "made-up", novelty: "new", surprise: 1, horizon: "days", confidence: "high", priced: "no", role: "none", sourceTitle: "Acme shares slide after guidance cut" },
  ];
  const { events, dropped } = cleanNewsEvents(raw, { headlines, filings, builtAtIso: NOW });
  assert.equal(events.length, 2);
  assert.equal(dropped, 2);
  assert.equal(events[0].src.tier, "wire");
  assert.equal(events[0].confidence, "high");
  assert.equal(events[1].surprise, 1, "analyst notes capped at 1");
  assert.equal(events[1].confidence, "medium", "a headline with no body is at most medium");
  assert.equal(events[0].at, "2026-11-30T12:00:00Z");
});

test("8-K items: hard events, filings for a name, the input block and the cache key", () => {
  const hard = filingHardEvents(filings);
  assert.equal(hard.length, 1); assert.equal(hard[0].hard, "restatement"); assert.equal(hard[0].surprise, -2);
  const sec = [{ symbols: ["ACME"], title: "Acme 8-K: Item 2.02", publishedAt: "2026-11-29T20:00:00Z", facts: { items: ["2.02"], accession: "a1" } }, { symbols: ["OTHR"], title: "x", publishedAt: "2026-11-29T20:00:00Z" }];
  const f = filingsFor(sec, "ACME");
  assert.equal(f.length, 1); assert.deepEqual(f[0].items, ["2.02"]);
  const block = eventInputsBlock({ filings: f, call: null });
  assert.ok(block.includes("SEC 8-K filings") && block.includes("Item 2.02"));
  assert.notEqual(eventInputsKey({ filings: f }), eventInputsKey({ filings: [] }), "a new filing re-reads the name");
});

test("earnings-call changes: only a recent call with real changes", () => {
  const detail = { callDate: "2026-11-20", quarter: "Q3 2026", summary: { epsVerdict: "beat", mgmtTone: { label: "cautious" }, guidance: [{ metric: "Revenue", change: "Lowered", period: "FY26" }] }, prior: { epsVerdict: "beat", mgmtTone: "confident" } };
  const c = callChangesFor(detail, Date.parse(NOW));
  assert.ok(c && c.lines.some((l) => /guidance lowered/.test(l)) && c.lines.some((l) => /was confident/.test(l)));
  assert.equal(callChangesFor(detail, Date.parse("2027-06-01T00:00:00Z")), null, "an old call is not news");
});

test("move since the headline, shown on the read's line", () => {
  const bars = [{ t: "2026-11-27", c: 100 }, { t: "2026-11-28", c: 100 }];
  const m = moveSince("2026-11-28T15:00:00Z", { spot: 95, _bars: bars }, { spot: 101, _bars: bars });
  assert.ok(m && m.stock === -5 && m.spy === 1);
  assert.ok(moveText(m).includes("-5.0%"));
});

// A tiny market for the log's residual moves.
function series(days, drift) {
  const dates = [], closes = [];
  const start = Date.parse("2026-10-01T12:00:00Z");
  let k = 0;
  for (let i = 0; dates.length < days; i++) {
    const d = new Date(start + i * 86400000);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    dates.push(d.toISOString().slice(0, 10)); closes.push(100 * (1 + drift) ** k++);
  }
  return { dates, closes, index: new Map(dates.map((d, i) => [d, i])) };
}

test("event log: one row per event, residual moves fill once the closes exist, measurement waits for 30", () => {
  const ser = { SPY: series(60, 0.001) };
  for (let i = 0; i < 25; i++) ser[`S${i}`] = series(60, 0.001 + i * 0.0002);
  const sectors = Object.fromEntries(Object.keys(ser).map((s, i) => [s, i % 2 ? "Tech" : "Health"]));
  const ev = { type: "guidance", novelty: "new", surprise: 1, horizon: "quarters", confidence: "high", priced: "no", role: "none", title: "S3 raises outlook", src: { tier: "wire" }, at: "2026-10-06T12:00:00Z" };
  const u1 = updateNewsEventLog(null, { eventsBySym: { S3: [ev] }, builtAtIso: "2026-10-06T16:00:00Z", today: "2026-10-06", series: ser, sectors, spotOf: () => 100 });
  assert.equal(u1.added, 1);
  const u2 = updateNewsEventLog(u1.log, { eventsBySym: { S3: [ev] }, builtAtIso: "2026-10-07T16:00:00Z", today: "2026-10-07", series: ser, sectors, spotOf: () => 100 });
  assert.equal(u2.added, 0, "the same event is logged once");
  const row = u2.log.rows[0];
  assert.ok(row.m["1"] && row.m["5"] && row.m["10"] && row.m["20"], "every horizon filled from the seen date");
  const m = measureNewsEvents(u2.log, { spyDates: ser.SPY.dates });
  assert.equal(m.counted, 1);
  assert.equal(m.types.find((t) => t.type === "guidance").status, "collecting");
  const t = newsEventsEvidenceTest(m, {});
  assert.equal(t.id, "news-events"); assert.equal(t.lane, "signals"); assert.equal(t.status, "collecting");
  // A repeat the next session is the same cluster.
  const rows = [{ ...row }, { ...row, id: "x", seen: "2026-10-07" }];
  assert.equal(countedEvents(rows, { spyDates: ser.SPY.dates }).length, 1);
});

test("measurement: a type passes only with 30+, the same sign in both halves and BH q <= 0.10", () => {
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const d = new Date(Date.parse("2026-01-05T12:00:00Z") + i * 7 * 86400000).toISOString().slice(0, 10);
    rows.push({ id: `g${i}`, sym: `S${i % 9}`, seen: d, type: "guidance", novelty: "new", confidence: "high", surprise: 1, m: { 10: { raw: 2, res: 1.5 + (i % 3) * 0.1 } } });
    rows.push({ id: `p${i}`, sym: `S${i % 9}`, seen: d, type: "product", novelty: "new", confidence: "high", surprise: 1, m: { 10: { raw: 0, res: i < 20 ? 1 : -1 } } });
  }
  const m = measureNewsEvents({ rows });
  assert.equal(m.types.find((t) => t.type === "guidance").status, "pass");
  assert.equal(m.types.find((t) => t.type === "product").status, "fail");
});

// --- news against open trades ---------------------------------------------------------
const longTrade = { tradeId: "T1", src: "top-picks", engine: null, symbol: "ACME", long: true, option: true, entryAt: "2026-11-25T15:30:00Z", pnl: 10 };
const guideCut = { type: "guidance", novelty: "new", surprise: -2, horizon: "quarters", confidence: "high", priced: "partly", role: "none", title: "Acme cuts outlook", src: { tier: "wire" }, at: "2026-11-30T12:00:00Z" };

test("ladder: flag, tighten on a confirming move, close only for a confirmed thesis killer", () => {
  const flagOnly = checkNewsPositions({ trades: [longTrade], events: { ACME: [{ ...guideCut, surprise: -1, confidence: "medium" }] }, moves: () => ({ stock: -0.5, spy: 0 }), nowIso: NOW });
  assert.equal(flagOnly.rows[0].level, "flag"); assert.equal(flagOnly.closes.size, 0);
  const tighten = checkNewsPositions({ trades: [longTrade], events: { ACME: [{ ...guideCut, surprise: -1, confidence: "medium" }] }, moves: () => ({ stock: -4, spy: 0 }), nowIso: NOW });
  assert.equal(tighten.rows[0].level, "tighten"); assert.equal(tighten.closes.size, 0);
  const close = checkNewsPositions({ trades: [longTrade], events: { ACME: [guideCut] }, moves: () => ({ stock: -6, spy: -1 }), nowIso: NOW });
  assert.equal(close.rows[0].level, "close"); assert.equal(close.rows[0].rule, "guide-cut"); assert.ok(close.closes.has("T1"));
  const unconfirmed = checkNewsPositions({ trades: [longTrade], events: { ACME: [guideCut] }, moves: () => ({ stock: -1, spy: 0 }), nowIso: NOW });
  assert.equal(unconfirmed.rows[0].level, "flag", "a guidance cut the stock has not confirmed only flags");
  const off = checkNewsPositions({ trades: [longTrade], events: { ACME: [guideCut] }, moves: () => ({ stock: -6, spy: 0 }), nowIso: NOW, act: false });
  assert.equal(off.rows[0].level, "close"); assert.equal(off.rows[0].acted, false); assert.equal(off.closes.size, 0);
});

test("buyouts close option trades only; old, low-confidence and pre-entry news is skipped; aggregators cannot kill", () => {
  const buyout = { type: "deal", novelty: "new", surprise: 2, horizon: "days", confidence: "high", role: "target", title: "Globex to buy Acme", src: { tier: "wire" }, at: "2026-11-30T12:00:00Z" };
  assert.equal(killerFor(buyout, longTrade, null), "buyout");
  assert.equal(killerFor(buyout, { ...longTrade, option: false }, null), null);
  assert.equal(killerFor({ ...buyout, src: { tier: "aggregator" } }, longTrade, null), null);
  const shortTrade = { ...longTrade, tradeId: "T2", long: false };
  assert.equal(checkNewsPositions({ trades: [shortTrade], events: { ACME: [guideCut] }, moves: () => ({ stock: -6, spy: 0 }), nowIso: NOW }).rows.length, 0, "bad news is not against a put");
  const old = { ...guideCut, at: "2026-11-20T12:00:00Z" };
  assert.equal(checkNewsPositions({ trades: [longTrade], events: { ACME: [old] }, moves: () => null, nowIso: NOW }).rows.length, 0);
  const preEntry = { ...guideCut, at: "2026-11-24T12:00:00Z" };
  assert.equal(checkNewsPositions({ trades: [longTrade], events: { ACME: [preEntry] }, moves: () => null, nowIso: "2026-11-26T12:00:00Z" }).rows.length, 0);
  assert.equal(checkNewsPositions({ trades: [longTrade], events: { ACME: [{ ...guideCut, confidence: "low" }] }, moves: () => null, nowIso: NOW }).rows.length, 0);
  assert.equal(killerFor({ type: "legal", hard: "restatement", surprise: -2, confidence: "high", src: { tier: "official" } }, longTrade, null), "integrity");
});

test("trade shapes and the follow-up log", () => {
  assert.equal(topPickTrade({ symbol: "ACME", side: "put", entryDate: "x" }, () => "id1").tradeId, "id1");
  assert.equal(topPickTrade({ symbol: "ACME", side: "put" }, () => "id1").long, false);
  assert.equal(engineTrade({ symbol: "ACME", tradeId: "E1", side: "call", engine: "TEC" }, () => true).option, false);
  const chk = checkNewsPositions({ trades: [longTrade], events: { ACME: [{ ...guideCut, surprise: -1, confidence: "medium" }] }, moves: () => ({ stock: -4, spy: 0 }), nowIso: NOW });
  const l1 = updateNewsPositionLog(null, { rows: chk.rows, open: new Map([["T1", 10]]), nowIso: NOW }).log;
  const l2 = updateNewsPositionLog(l1, { rows: chk.rows, open: new Map([["T1", -30]]), nowIso: NOW }).log;
  assert.equal(l2.rows.length, 1);
  assert.equal(l2.rows[0].minAfter, -30); assert.equal(l2.rows[0].wouldStop, true);
  const l3 = updateNewsPositionLog(l2, { closed: new Map([["T1", { pnl: -40, status: "hit-stop" }]]), nowIso: NOW }).log;
  const sum = newsPositionSummary(l3, { act: true });
  assert.equal(sum.counts.tighten, 1); assert.equal(sum.afterTighten.n, 1); assert.equal(sum.open.length, 0);
  assert.equal(newsPositionActEnabled({ NEWS_POSITION_ACT: "0" }), false);
});

// --- one story across sources ------------------------------------------------------
test("one story from several sources: the wire leads, the longest text is kept, the rest are listed", () => {
  const rows = [
    { title: "Acme to cut 5,000 jobs in restructuring plan", publisher: "Yahoo Finance", publishedAt: "2026-11-30T12:10:00Z", body: "x".repeat(900), contentKind: "article" },
    { title: "Acme to cut 5,000 jobs in a restructuring plan", publisher: "Reuters", publishedAt: "2026-11-30T12:00:00Z", body: "short" },
    { title: "Globex launches a new chip line for data centers", publisher: "Reuters", publishedAt: "2026-11-30T12:00:00Z" },
  ];
  const out = mergeSameStories(rows);
  assert.equal(out.length, 2);
  const m = out.find((r) => /jobs/.test(r.title));
  assert.equal(m.publisher, "Reuters"); assert.equal(m.body.length, 900); assert.deepEqual(m.alsoIn, ["Yahoo Finance"]);
  assert.equal(sourceTierOf("Reuters"), "wire");
  assert.ok(sourceWeight("Reuters") > sourceWeight("Seeking Alpha"));
});

// --- grade v2 ------------------------------------------------------------------------
const pillars = {
  technicals: { signals: [{ key: "smaStack", score: 1 }, { key: "streak", score: 1 }, { key: "rsiMomentum", score: 1 }, { key: "srBreak", score: 2 }, { key: "rsiReading", score: 2 }] },
  fundamentals: { signals: [{ key: "fcf", score: 1 }, { key: "pe", score: -1 }, { key: "analystTarget", score: 1 }, { key: "guidance", score: 1 }, { key: "revGrowth", score: 2 }, { key: "epsGrowth", score: 1, available: false }] },
  mechanicals: { signals: [{ key: "unusualFlow", score: 1 }, { key: "oiSkew", score: 1 }] },
};

test("grade v2 parts: four trend votes become one capped reading, the reversal is apart, events are signed and dated", () => {
  const p = gradeV2Parts({ pillars, r21: 30, events: [], nowMs: Date.parse(NOW) });
  assert.equal(p.g2tr, 2, "1+1+1+2 capped at 2");
  assert.equal(p.g2rv, -1, "a 30% run reads -1");
  assert.equal(p.g2g, 2, "an unavailable signal is left out");
  assert.equal(p.g2ev, 0);
  assert.equal(gradeV2Parts({ pillars, r21: null }).g2rv, null);
  assert.equal(eventReading([guideCut], Date.parse(NOW)), -1, "-2 x high x partly priced");
  assert.equal(eventReading([{ ...guideCut, at: "2026-11-20T00:00:00Z" }], Date.parse(NOW)), 0, "an old event stops counting");
  assert.equal(eventReading([{ ...guideCut, type: "analyst" }]), 0, "analyst notes are not company events");
});

test("grade v2 chances follow the bench prior and stay bounded", () => {
  const r = gradeV2Row({ pillars, r21: -10, events: [] });
  assert.ok(r.g2u > 50 && r.g2u < 60, `up chance ${r.g2u}`);
  assert.ok(r.g2b > 45 && r.g2b < 55, `beat chance ${r.g2b}`);
  assert.equal(r.g2f, r2(r.g2tr + r.g2rv + r.g2fl + r.g2ev + r.g2op));
  assert.equal(GRADE_V2_PRIOR.up.length, 10);
  assert.equal(gradeV2Row({ pillars: {} }), null);
  assert.equal(gradeV2Enabled({ GRADE_V2: "0" }), false);
});
function r2(v) { return Math.round(v * 100) / 100; }

test("grade v2 rides the shadow block: grades-daily, the run archive and the entry snapshot", () => {
  const shadow = { v: 9, keys: ["r21", "vrp"], rows: { AAA: [5, 1.2] } };
  const inputs = gradeV2Inputs({ AAA: { pillars }, BBB: { pillars } }, { shadow, chains: { AAA: { _newsEvents: { list: [guideCut] } } }, nowMs: Date.parse(NOW) });
  assert.equal(inputs.find((x) => x.symbol === "AAA").r21, 5);
  assert.equal(inputs.find((x) => x.symbol === "BBB").events, null, "no read = no event part");
  addGradeV2ToShadow(shadow, gradeV2Rows(inputs));
  assert.equal(shadow.keys.length, 2 + GRADE_V2_KEYS.length);
  assert.equal(shadow.rows.AAA.length, shadow.keys.length);
  assert.equal(shadow.rows.AAA[0], 5, "existing keys untouched");
  assert.equal(shadow.rows.BBB[0], null);
  addGradeV2ToShadow(shadow, gradeV2Rows(inputs));
  assert.equal(shadow.keys.length, 2 + GRADE_V2_KEYS.length, "a second pass does not duplicate keys");
  for (const k of GRADE_V2_KEYS) assert.ok(SHADOW_LABELS[k], `${k} has a label`);
  const snap = buildEntrySnapshot({ symbol: "AAA", pillars }, null, { shadow });
  assert.ok(snap.shadow.g2b != null && snap.shadow.g2f != null);
  assert.ok(JSON.stringify(snap).length < 1200, "the entry snapshot stays small");
});

test("grade v2 refit: learning until enough rows, fitted after, no look-ahead, stays near the prior", () => {
  assert.equal(fitGradeV2([]).state, "learning");
  const hist = [];
  for (let d = 0; d < GRADE_V2_FIT.minDays + 5; d++) {
    const date = new Date(Date.parse("2026-09-01T12:00:00Z") + d * 86400000).toISOString().slice(0, 10);
    for (let i = 0; i < 70; i++) {
      const tr = (i % 5) - 2, rv = ((i * 7) % 3) - 1;
      hist.push({ date, sym: `S${i}`, grade: tr, parts: { g2tr: tr, g2rv: rv, g2fl: 0, g2ev: 0, g2op: 0, g2q: 0, g2r: 0, g2v: 0, g2g: 0, g2b: 50 + tr * 3, g2u: 55 }, ret: tr >= 0 ? 0.01 : -0.01, resid: tr > 0 ? 0.01 : -0.01 });
    }
  }
  const m = fitGradeV2(hist, { today: "2027-01-01" });
  assert.equal(m.state, "fitted");
  assert.ok(m.beat[1] > GRADE_V2_PRIOR.beat[1], "a trend that worked lifts its weight");
  assert.ok(Math.abs(m.beat[1]) < 2, "ridge keeps it near the prior");
  const early = fitGradeV2(hist, { today: "2026-09-10" });
  assert.equal(early.state, "learning", "only rows before today count");
  const meas = measureGradeV2(hist);
  assert.ok(meas.days >= GRADE_V2_FIT.minDays && meas.ic.all.v2 != null);
  const ev = gradeV2EvidenceTest(meas, { model: m });
  assert.equal(ev.id, "grade-v2"); assert.equal(ev.lane, "signals");
  assert.ok(["pass", "fail", "ready", "collecting", "waiting"].includes(ev.status));
  const cal = gradeV2CalibrationSources(hist);
  assert.equal(cal.length, 2); assert.ok(cal[0].rows.every((r) => r.p >= 0 && r.p <= 1 && (r.y === 0 || r.y === 1)));
});

test("grade v2 history reads stored rows with the shared residual rule", () => {
  const ser = { SPY: series(40, 0.001) };
  for (let i = 0; i < 25; i++) ser[`S${i}`] = series(40, 0.0005 * i);
  const shadow = { keys: ["g2tr", "g2b"], rows: Object.fromEntries(Object.keys(ser).filter((s) => s !== "SPY").map((s, i) => [s, [i % 3 - 1, 50]])) };
  const h = gradeV2History([{ date: ser.SPY.dates[2], totals: {}, shadow }], { series: ser, sectors: {} });
  assert.equal(h.length, 25);
  assert.ok(h.every((r) => Number.isFinite(r.resid)));
});

// --- keys are Owner-only and read before the wipe ----------------------------------
test("the two new files are Owner-only and read before the wipe", () => {
  for (const k of ["news-events.json", "news-positions.json"]) {
    assert.equal(isPremiumKey(k), true, `${k} is Owner-only`);
    assert.ok(OPTIONAL_BAKE_KEYS.includes(k) || OPTIONAL_BAKE_KEYS.has?.(k), `${k} is an optional bake key`);
  }
});

console.log(`news-pipeline-smoke: ${passed} passed`);
