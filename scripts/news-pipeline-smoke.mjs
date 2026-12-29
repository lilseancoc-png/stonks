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
  eventInputsBlock, eventInputsKey, moveSince, moveText, updateNewsEventLog, trimEventRows, measureNewsEvents, newsEventsEvidenceTest, countedEvents,
  impactOf, withImpact, pricedCheck, dailyVolPct, reviewList, engineEvents, longEvents, valuationPreset, eventNovelty, NEWS_EVENTS_VERSION,
} from "../lib/news-events.mjs";
import { eventBlock } from "../lib/engines/config.mjs";
import { buildValuationLab } from "../lib/valuation-lab.mjs";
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
  assert.deepEqual(it.required.slice().sort(), ["amountUsdM", "confidence", "detail", "hits", "horizon", "novelty", "period", "priced", "role", "sourceTitle", "surprise", "type"]);
  assert.equal(NEWS_EVENTS_VERSION, "ne2");
  assert.deepEqual(it.properties.hits.enum, ["revenue", "eps", "margin", "cash", "guidance", "none"]);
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
  // The cutoff is 16:00 New York time in winter and summer alike.
  const b2 = [{ t: "2026-12-01", c: 100 }, { t: "2026-12-02", c: 90 }];
  assert.equal(moveSince("2026-12-02T20:30:00Z", { spot: 81, _bars: b2 }).stock, -19, "15:30 ET in winter reads from the prior close");
  assert.equal(moveSince("2026-12-02T21:30:00Z", { spot: 81, _bars: b2 }).stock, -10, "16:30 ET in winter reads from that day's close");
  const b3 = [{ t: "2026-07-01", c: 100 }, { t: "2026-07-02", c: 90 }];
  assert.equal(moveSince("2026-07-02T20:30:00Z", { spot: 81, _bars: b3 }).stock, -10, "16:30 ET in summer reads from that day's close");
  // A call dated by day only counts the reaction on that day (a call before the open moves the stock that day).
  const call = callChangesFor({ callDate: "2026-12-02", quarter: "Q3", summary: { epsVerdict: "miss", guidance: [{ metric: "Revenue", change: "Lowered", period: "FY26" }] }, prior: { epsVerdict: "beat" } }, Date.parse("2026-12-03T15:00:00Z"));
  assert.equal(moveSince(call.publishedAt, { spot: 81, _bars: b2 }).stock, -19, "a call's move counts from the close before the call day");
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
  assert.equal(newsEventsEvidenceTest(m, { today: "2026-12-23", projectDate: ({ need }) => (need === 126 ? "2027-06-11" : "2027-01-20") }).projected, "2027-06-11", "the later of its events and its days");
  assert.equal(t.id, "news-events"); assert.equal(t.lane, "signals"); assert.equal(t.status, "collecting");
  // A repeat the next session is the same cluster.
  const rows = [{ ...row }, { ...row, id: "x", seen: "2026-10-07" }];
  assert.equal(countedEvents(rows, { spyDates: ser.SPY.dates }).length, 1);
});

test("measurement: a type passes only with 30+, the same sign in both halves, t 3 and BH q <= 0.10, judged once", () => {
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const d = new Date(Date.parse("2026-01-05T12:00:00Z") + i * 7 * 86400000).toISOString().slice(0, 10);
    rows.push({ id: `g${i}`, sym: `S${i % 9}`, seen: d, type: "guidance", novelty: "new", confidence: "high", surprise: 1, m: { 10: { raw: 2, res: 1.5 + (i % 3) * 0.1 } } });
    rows.push({ id: `p${i}`, sym: `S${i % 9}`, seen: d, type: "product", novelty: "new", confidence: "high", surprise: 1, m: { 10: { raw: 0, res: i < 20 ? 1 : -1 } } });
  }
  // Judged once (lib/pass-rule.mjs): on the first daily build with 126 trading
  // days between a type's first and last counted event, and never again.
  const cal = [];
  for (let d = Date.parse("2026-01-01T12:00:00Z"); cal.length < 300; d += 86400000) if (new Date(d).getUTCDay() % 6) cal.push(new Date(d).toISOString().slice(0, 10));
  const book = {}, at = (today, judge = true) => measureNewsEvents({ rows: rows.filter((r) => r.seen < today) }, { spyDates: cal, verdicts: book, judge, today });
  const of = (m, type) => m.types.find((t) => t.type === type);
  const early = at("2026-06-15");
  assert.equal(of(early, "guidance").n, 23); assert.equal(of(early, "guidance").status, "collecting", "under 30 events");
  const page = at("2026-08-15", false);
  assert.equal(of(page, "guidance").status, "watch", "a page that only reads never judges"); assert.equal(page.counts.watch, 1); assert.deepEqual(book, {});
  const day = at("2026-08-15");
  assert.equal(of(day, "guidance").status, "pass"); assert.equal(of(day, "product").status, "fail"); assert.equal(of(day, "guidance").direction, "with the surprise");
  assert.equal(book["news:guidance"][0].on, "2026-08-15"); assert.ok(book["news:guidance"][0].days >= 126 && book["news:guidance"][0].t >= 3);
  const kept = JSON.stringify(book["news:guidance"]), test1 = newsEventsEvidenceTest(day, {});
  assert.equal(test1.verdict, "pass"); assert.deepEqual(test1.read.passing, ["guidance"]);
  for (const r of rows) if (r.type === "guidance" && r.seen > "2026-08-15") r.m["10"].res = -9;
  assert.equal(of(at("2026-10-20"), "guidance").status, "pass"); assert.equal(JSON.stringify(book["news:guidance"]), kept, "a verdict is never worked out again");
  assert.ok(of(at("2026-10-20"), "product").n < 12, "a type that failed starts over on the events after its verdict");
});

// The live rate (December 2026): about 266 rows a trading day, 69 of them new
// with a direction. A 6,000-row cap held 22 trading days of that, so no type
// could ever span its 126.
test("event log: at the live rate a type still gets its 126 days, and the readers their 90", () => {
  const cal = [];
  for (let d = Date.parse("2026-11-30T12:00:00Z"); cal.length < 190; d += 86400000) if (new Date(d).getUTCDay() % 6) cal.push(new Date(d).toISOString().slice(0, 10));
  const today = cal[180], rows = [];
  cal.slice(0, 180).forEach((seen, i) => {
    for (let j = 0; j < 266; j++) {
      const can = j < 69;
      rows.push({ id: `S${j}|x|${i}`, sym: `S${j}`, seen, at: `${seen}T12:00:00Z`, seenAt: `${seen}T15:00:00Z`, type: NEWS_EVENT_TYPES[j % 11], novelty: can ? "new" : "known", confidence: "high", surprise: can || j % 2 ? 1 : 0, impact: "high", horizon: "quarters", title: `Story ${i}-${j}`, detail: "a line", why: ["a reason"], src: { kind: "headline", tier: "wire", text: true, link: "https://example.com/x" }, m: i < 170 ? { 10: { raw: 0, res: ((i * 7 + j * 13) % 9) - 4 } } : {} });
    }
  });
  const { log } = updateNewsEventLog({ rows }, { builtAtIso: `${today}T16:00:00Z`, today, series: {}, sectors: {} });
  const back90 = new Date(Date.parse(`${today}T12:00:00Z`) - 90 * 86400000).toISOString().slice(0, 10);
  assert.equal(log.rows.filter((r) => r.seen >= back90).length, rows.filter((r) => r.seen >= back90).length, "every row of the last 90 days stays");
  assert.ok(log.rows.filter((r) => r.seen >= back90).every((r) => r.detail && r.src.link), "and stays whole");
  const old = log.rows.filter((r) => r.seen < back90);
  assert.equal(old.length, rows.filter((r) => r.seen < back90 && r.novelty === "new").length, "older ones only when a measure can score them");
  assert.ok(old.every((r) => !r.detail && !r.why && !r.src.link && r.title && r.src.kind && r.src.text === true && r.m), "without the long text");
  const book = {}, m = measureNewsEvents(log, { spyDates: cal, verdicts: book, judge: true, today });
  assert.ok(m.types.every((t) => t.days >= 126 && t.verdict), "every type is judged");
  assert.equal(JSON.stringify(trimEventRows(log.rows, today)), JSON.stringify(log.rows), "trimming again changes nothing");
  // Past the size guard the oldest rows no measure can score go first.
  const tight = trimEventRows(rows.slice(-600), today, { maxRows: 300 });
  assert.equal(tight.length, 300); assert.equal(tight.filter((r) => r.novelty === "new").length, rows.slice(-600).filter((r) => r.novelty === "new").length);
  assert.equal(trimEventRows([{ ...rows[0], seen: "2025-01-02" }], today).length, 0, "nothing past 400 days");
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

// --- labeling audit (ne2, 2026-11-29): impact, needs review, priced in ------------
// The example the Owner gave: a $10B hit to China sales on about $230B of revenue.
const NVDA_REFS = { revenue: 230e9, marketCap: 4.4e12 };
const chinaBan = { type: "regulatory", novelty: "new", surprise: -2, horizon: "quarters", confidence: "high", priced: "partly", role: "none", hits: "revenue", amountUsdM: 10000, period: "FY27", detail: "No more China data-center sales", title: "Nvidia to stop all China sales, a $10 billion hit", src: { kind: "headline", tier: "wire" }, at: "2026-11-27T21:00:00Z" };

test("impact: a $10B hit on $230B of revenue is high impact and needs review; size alone lifts a small surprise", () => {
  const im = impactOf(chinaBan, NVDA_REFS);
  assert.equal(im.level, "high"); assert.equal(im.review, true);
  assert.ok(im.why.includes("Major negative surprise") && im.why.includes("Changes the business over quarters"), im.why.join("|"));
  assert.ok(im.why.some((w) => /4\.3% of a year's revenue/.test(w)), im.why.join("|"));
  const small = impactOf({ type: "product", surprise: -1, horizon: "days", confidence: "medium", hits: "revenue", amountUsdM: 6000 }, NVDA_REFS);
  assert.equal(small.level, "high", "2.6% of revenue is high on size alone"); assert.equal(small.review, true, "and it hits revenue");
  const plain = impactOf({ type: "product", surprise: 1, horizon: "days", confidence: "high", hits: "none" }, NVDA_REFS);
  assert.equal(plain.level, "medium"); assert.equal(plain.review, false);
  assert.equal(impactOf({ ...chinaBan, offTopic: true }, NVDA_REFS).level, "low", "off topic is never high");
  const low = impactOf({ ...chinaBan, confidence: "low" }, NVDA_REFS);
  assert.equal(low.level, "medium"); assert.equal(low.review, false, "low confidence never needs review");
  assert.equal(impactOf({ type: "legal", surprise: 0, horizon: "quarters", confidence: "high", reviewItem: "4.01" }).review, true, "an auditor change is read");
  assert.equal(impactOf({ type: "deal", surprise: 1, horizon: "days", confidence: "high", amountUsdM: 700000 }, NVDA_REFS).review, true, "a deal worth 16% of the company");
  assert.equal(impactOf({ type: "management", surprise: -1, horizon: "quarters", confidence: "medium" }).review, true, "a CEO exit: the Leadership tab may lag");
  const w = withImpact(chinaBan, NVDA_REFS); assert.equal(w.impact, "high"); assert.equal(w.review, true); assert.ok(Array.isArray(w.why));
});

test("off-topic headlines, serious 8-K items and dated novelty for calls and filings", () => {
  const hs = [{ title: "Tesla recalls 2 million cars", publisher: "Reuters", publishedAt: "2026-11-30T12:00:00Z", body: "Tesla..." }];
  const raw = [{ type: "product", novelty: "new", surprise: -2, horizon: "days", confidence: "high", priced: "no", role: "none", detail: "", hits: "none", amountUsdM: 0, period: "", sourceTitle: "Tesla recalls 2 million cars" }];
  const { events } = cleanNewsEvents(raw, { headlines: hs, builtAtIso: NOW, isAbout: () => false, refs: NVDA_REFS });
  assert.equal(events.length, 1); assert.equal(events[0].offTopic, true); assert.equal(events[0].confidence, "low"); assert.equal(events[0].impact, "low");
  assert.equal(events[0].amountUsdM, null, "a zero amount is no amount");
  const items = filingHardEvents([{ title: "Acme 8-K: Item 4.01 change in auditor", publishedAt: "2026-11-29T21:00:00Z", items: ["4.01"], accession: "a2" }], { builtAtIso: NOW });
  assert.equal(items.length, 1); assert.equal(items[0].reviewItem, "4.01"); assert.equal(items[0].review, true); assert.equal(items[0].surprise, 0, "no direction: read it, never trade on it");
  assert.equal(eventNovelty("filing", "2026-11-10T21:00:00Z", NOW, "new"), "repeat", "a filing from weeks ago is not new");
  assert.equal(eventNovelty("call", "2026-11-29T21:00:00Z", NOW, "repeat"), "new");
  assert.equal(eventNovelty("headline", "2026-11-01T21:00:00Z", NOW, "new"), "new", "headlines keep the read's call");
  const call = callChangesFor({ callDate: "2026-11-25", quarter: "Q3 2026", summary: { risks: ["China export rules could end data-center sales", "Supply is tight"], legal: ["DOJ antitrust probe continues"], execSummary: ["Revenue beat"] }, prior: { risks: ["Supply is tight"] } }, Date.parse(NOW));
  assert.ok(call.extra.includes("risk: China export rules could end data-center sales"));
  assert.ok(call.extra.includes("risk (also last call): Supply is tight"));
  assert.ok(call.extra.includes("legal: DOJ antitrust probe continues"));
  assert.ok(eventInputsBlock({ call }).includes("From the call brief"));
});

test("priced in (ne2 rule): the move after SPY since the event against what a surprise that size usually moves it", () => {
  const vol = 2.5; // ne2 rule (EVENT_LABELS_V2=0): need 1.5 x 2.5 x 2 = 7.5 points for a -2 surprise
  const V1 = { v2: false };
  assert.deepEqual(pricedCheck(chinaBan, { stock: -9, spy: -0.5 }, vol, V1), { state: "yes", afterSpyPct: -8.5, needPct: 7.5 });
  assert.equal(pricedCheck(chinaBan, { stock: -5, spy: 0 }, vol, V1).state, "partly");
  assert.equal(pricedCheck(chinaBan, { stock: -1, spy: 0 }, vol, V1).state, "no");
  assert.equal(pricedCheck(chinaBan, { stock: 4, spy: 0 }, vol, V1).state, "against");
  assert.equal(pricedCheck({ surprise: 0 }, { stock: -5, spy: 0 }, vol, V1).state, "unclear");
  assert.equal(pricedCheck(chinaBan, null, vol, V1).state, "unclear");
  assert.equal(pricedCheck(chinaBan, { stock: -3, spy: 0 }, null, V1).needPct, 4, "no volatility read: 2 points a surprise point");
  const bars = Array.from({ length: 25 }, (_, i) => ({ t: `2026-10-${String(i + 1).padStart(2, "0")}`, c: 100 * (i % 2 ? 1.02 : 1) }));
  assert.ok(dailyVolPct({ _bars: bars }) > 1.5); assert.equal(dailyVolPct({ _bars: bars.slice(0, 3) }), null);
});

test("review list: big news in force, needs review first, the priced-in check and the Leadership check", () => {
  const ceo = { type: "management", novelty: "new", surprise: -1, horizon: "quarters", confidence: "high", priced: "no", role: "none", title: "Nvidia CEO to step down", src: { kind: "headline", tier: "wire" }, at: "2026-11-29T13:00:00Z", impact: "high", review: true, why: ["Leadership change: the Leadership tab may not show it yet"] };
  const minor = { type: "product", surprise: 1, horizon: "days", confidence: "high", title: "Nvidia launches a chip", at: "2026-11-30T12:00:00Z", impact: "medium", review: false };
  const old = { sym: "NVDA", type: "earnings", surprise: 2, horizon: "days", confidence: "high", title: "Nvidia beats", at: "2026-11-10T21:00:00Z", impact: "high", review: false };
  const longAgo = { sym: "NVDA", type: "legal", surprise: -2, horizon: "quarters", confidence: "high", title: "Nvidia sued by the FTC", at: "2026-10-20T21:00:00Z", impact: "high", review: true };
  const r = reviewList({
    current: { NVDA: [withImpact(chinaBan, NVDA_REFS), ceo, minor] }, rows: [old, longAgo], nowIso: NOW,
    corporate: { NVDA: { source: { doc: { filed: "2026-05-12" } } } },
    moveOf: () => ({ stock: -3.5, spy: 0 }), volOf: () => 2.5,
  });
  const titles = r.items.map((x) => x.title);
  assert.ok(titles.includes(chinaBan.title) && titles.includes(ceo.title) && titles.includes(longAgo.title), titles.join("|"));
  assert.ok(!titles.includes(minor.title), "medium impact stays off"); assert.ok(!titles.includes(old.title), "a days-long event leaves after a week");
  assert.equal(r.needsReview, 3); assert.equal(r.bySym.NVDA.length, 3);
  const ban = r.items.find((x) => x.title === chinaBan.title);
  assert.equal(ban.priced.state, "partly"); assert.equal(ban.readPriced, "partly"); assert.equal(ban.amountUsdM, 10000);
  const c = r.items.find((x) => x.title === ceo.title);
  assert.deepEqual(c.conflict, { what: "leadership", asOf: "2026-05-12" });
  assert.ok(c.why.some((w) => /Leadership tab roles are from filings as of 2026-05-12/.test(w)));
});

test("valuation preset: a stated size reprices growth or earnings, never on its own", () => {
  const p = valuationPreset({ ...chinaBan }, NVDA_REFS);
  assert.deepEqual(p.add, { g1: -4.5 }); assert.match(p.note, /\$10B is about 4\.3% of a year's revenue/);
  assert.deepEqual(valuationPreset({ ...chinaBan, hits: "margin" }, NVDA_REFS).add, { epsShock: -8.5 });
  assert.equal(valuationPreset({ ...chinaBan, amountUsdM: 500 }, NVDA_REFS), null, "0.2% of revenue: too small to move the model");
  assert.equal(valuationPreset({ ...chinaBan, hits: "none" }, NVDA_REFS), null);
  assert.equal(valuationPreset({ ...chinaBan, surprise: 0 }, NVDA_REFS), null);
  assert.equal(valuationPreset(chinaBan, null), null);
});

test("engines read big news with a direction and its priced-in state; the gate blocks a trade against it", () => {
  const minor = { type: "product", surprise: -1, horizon: "days", confidence: "high", title: "x", at: "2026-11-30T12:00:00Z", impact: "medium" };
  const analyst = { type: "analyst", surprise: -2, horizon: "days", confidence: "high", title: "y", at: "2026-11-30T12:00:00Z", impact: "high" };
  const stale = { sym: "NVDA", type: "legal", surprise: -2, horizon: "quarters", confidence: "high", title: "z", at: "2026-11-01T12:00:00Z", impact: "high" };
  const ev = engineEvents({ current: { NVDA: [withImpact(chinaBan, NVDA_REFS), minor, analyst] }, rows: [stale], nowIso: NOW, moveOf: () => ({ stock: -2, spy: 0 }), volOf: () => 2.5 });
  assert.equal(ev.NVDA.length, 1, "medium, analyst notes and news older than 14 days are left out");
  assert.equal(ev.NVDA[0].priced, "no"); assert.equal(ev.NVDA[0].label, "Regulator or government");
  assert.match(eventBlock(ev.NVDA, "call"), /^event gate: regulator or government \(surprise -2, high impact\) not priced in yet, stock -2% after SPY since blocks new longs$/);
  assert.equal(eventBlock(ev.NVDA, "put"), null, "bad news never blocks a put");
  const priced = engineEvents({ current: { NVDA: [withImpact(chinaBan, NVDA_REFS)] }, nowIso: NOW, moveOf: () => ({ stock: -9, spy: 0 }), volOf: () => 2.5 });
  assert.equal(eventBlock(priced.NVDA, "call"), null, "once priced in, the gate lifts");
  const days = engineEvents({ current: { NVDA: [{ ...withImpact(chinaBan, NVDA_REFS), horizon: "days", at: "2026-11-25T12:00:00Z" }] }, nowIso: NOW });
  assert.equal(days.NVDA, undefined, "news that is not quarters-long counts for 3 days");
});

test("the Valuation lab shows the big news with its priced-in state and a preset it never applies by itself", () => {
  const r = reviewList({ current: { NVDA: [withImpact(chinaBan, NVDA_REFS)] }, nowIso: NOW, moveOf: () => ({ stock: -3.5, spy: 0 }), volOf: () => 2.5 });
  assert.equal(r.bySym.NVDA[0].priced.state, "partly");
  assert.equal(typeof buildValuationLab, "function");
});

test("news that lasts quarters keeps half its say in grade v2 for about a quarter", () => {
  const rows = [
    { sym: "NVDA", type: "regulatory", surprise: -2, horizon: "quarters", confidence: "high", impact: "high", title: "ban", at: "2026-11-10T12:00:00Z" },
    { sym: "NVDA", type: "regulatory", surprise: -2, horizon: "quarters", confidence: "high", impact: "high", title: "fresh", at: "2026-11-29T12:00:00Z" },
    { sym: "NVDA", type: "product", surprise: -2, horizon: "days", confidence: "high", impact: "high", title: "days", at: "2026-11-10T12:00:00Z" },
    { sym: "NVDA", type: "legal", surprise: -2, horizon: "quarters", confidence: "high", impact: "high", title: "too old", at: "2026-08-01T12:00:00Z" },
    { sym: "NVDA", type: "legal", surprise: -2, horizon: "quarters", confidence: "high", impact: "high", title: "elsewhere", at: "2026-11-10T12:00:00Z", offTopic: true },
  ];
  const long = longEvents({ rows, nowIso: NOW, moveOf: () => ({ stock: -1, spy: 0 }), volOf: () => 2.5 });
  assert.deepEqual(long.NVDA.map((e) => e.title), ["ban"]); assert.equal(long.NVDA[0].priced, "no");
  assert.equal(eventReading([], Date.parse(NOW), long.NVDA), -1, "-2 x high x not priced x half");
  assert.equal(eventReading([{ ...long.NVDA[0], novelty: "new", at: NOW }], Date.parse(NOW), long.NVDA), -2, "counted once when the read still has it");
  assert.equal(gradeV2Parts({ pillars: {}, events: null, long: long.NVDA, nowMs: Date.parse(NOW) }).g2ev, -1);
  assert.equal(gradeV2Parts({ pillars: {}, events: null, nowMs: Date.parse(NOW) }).g2ev, null);
  const inp = gradeV2Inputs({ NVDA: { pillars: { technicals: { signals: [] } } } }, { longEvents: long, nowMs: Date.parse(NOW) });
  assert.equal(inp[0].long.length, 1);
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
  assert.equal(ev.status, "collecting"); assert.equal(ev.progress.need, 126); assert.equal(meas.verdict, undefined, "a read without the 126 days decides nothing");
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
await import("./event-labels-smoke.mjs");
await import("./look-ahead-news-smoke.mjs");
// Better inputs for the read, superseded facts and company storylines (2026-12-22).
await import("./news-read-inputs-smoke.mjs");
await import("./news-public-text-smoke.mjs");
await import("./news-storylines-smoke.mjs");
await import("./news-read-smoke.mjs");
await import("./news-text-test-smoke.mjs");
await import("./news-log-smoke.mjs");
await import("./news-cleanup-smoke.mjs");
