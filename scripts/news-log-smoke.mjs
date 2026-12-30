// Smoke test for the news log (lib/news-log.mjs, docs/news-log.md). No
// network, no AI, made-up data only. Run: node scripts/news-log-smoke.mjs
// (news-pipeline-smoke runs it too).

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  NEWS_LOG_KEY, LOG_RULES, SWING_BASE, NEWS_LOG_HISTORY, newsLogOn, closeMs, lastSession, sessionWindow, windowDates, sessionsFrom, storyCounts, ownMoves, reactions,
  shortName, newsQuery, aboutStock, queryDays, coverageOf, emptyLog, parseLog, sessionsToRead, isLive, putStories, groupsHit, swingSurprise, ownMoveTable, spreadCorrelation,
  readReach, readSpread, judge, logLines, parseVixCsv, putVix,
} from "../lib/news-log.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (err) { console.error(`not ok - ${name}\n${err?.stack || err}`); process.exitCode = 1; }
}
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);
const et = (date, hhmm) => { const [h, m] = hhmm.split(":").map(Number); return new Date(closeMs(date) - (16 * 60 - h * 60 - m) * 60000).toISOString(); };
function noise(seed) { let a = seed >>> 0; const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()); }
const seriesOf = (dates, closes) => ({ dates, closes, index: new Map(dates.map((d, i) => [d, i])) });

await test("the pass mark is the one written down before the first live row", () => {
  assert.equal(LOG_RULES.markDate, "2026-12-23");
  assert.deepEqual([LOG_RULES.window, LOG_RULES.past, LOG_RULES.minPast, LOG_RULES.hitSd, LOG_RULES.out], [5, 250, 120, 1, 5]);
  assert.deepEqual([LOG_RULES.days, LOG_RULES.watchT, LOG_RULES.passT, LOG_RULES.minStocks, LOG_RULES.staleSessions], [126, 2.5, 3, 30, 15]);
  assert.deepEqual({ ...SWING_BASE }, { const: -4.31057, rv5: 0.05143, rv21: 0.0724, rv63: 0.07583, vix: 0.89356, r1: -0.01042, r5: -0.01389, r21: -0.01292, neg5: 0.03548 });
  assert.ok(NEWS_LOG_HISTORY.reach.t > 3 && NEWS_LOG_HISTORY.reach.pass126 < 0.05);
  const doc = readFileSync(join(ROOT, "docs/news-log.md"), "utf8");
  for (const words of ["Written down on 2026-12-23", "126", "t of 3", "both halves"]) assert.ok(doc.includes(words), `the doc states: ${words}`);
});

await test("report only: nothing on the site, in the picks or in the engines reads it", () => {
  const allowed = new Set(["lib/news-log.mjs", "lib/owner-settings.mjs", "scripts/news-log.mjs", "scripts/news-log-smoke.mjs", "scripts/news-pipeline-smoke.mjs"]);
  const readers = [];
  const walk = (dir) => { for (const f of readdirSync(join(ROOT, dir))) { const p = `${dir}/${f}`; if (f === "node_modules") continue; if (statSync(join(ROOT, p)).isDirectory()) walk(p); else if (/\.(?:mjs|js|cjs)$/.test(f) && !allowed.has(p) && /news-log(?:\.mjs|\/v1)|\bNEWS_LOG\b/.test(readFileSync(join(ROOT, p), "utf8"))) readers.push(p); } };
  for (const dir of ["lib", "scripts", "api"]) walk(dir);
  assert.deepEqual(readers, []);
  for (const f of ["lib/news-log.mjs", "scripts/news-log.mjs"]) assert.ok(!/insight-provider|acquireAiSlot|recordAiUsage|anthropic|generateContent/i.test(readFileSync(join(ROOT, f), "utf8")), `${f} makes no AI call`);
  assert.ok(NEWS_LOG_KEY.startsWith("_stonks/"), "a raw private record: never served");
  assert.equal(newsLogOn({}), true); assert.equal(newsLogOn({ NEWS_LOG: "0" }), false);
  const row = OWNER_SETTINGS.find((s) => s.key === "NEWS_LOG");
  assert.ok(row?.kind === "switch" && row.default === true && row.scope === "build" && !row.picks);
});

await test("the session and its story window: the close before it to its own close", () => {
  assert.equal(new Date(closeMs("2026-12-28")).toISOString(), "2026-12-28T21:00:00.000Z");
  assert.equal(new Date(closeMs("2026-12-24")).toISOString(), "2026-12-24T18:00:00.000Z", "early close at 13:00 ET");
  const w = sessionWindow("2026-12-28");
  assert.equal(w.prev, "2026-12-24"); assert.equal(w.from, closeMs("2026-12-24")); assert.equal(w.to, closeMs("2026-12-28"));
  assert.deepEqual(windowDates("2026-12-28"), ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28"]);
  assert.equal(lastSession(Date.parse("2026-12-29T00:05:00Z")), "2026-12-28", "19:05 ET");
  assert.equal(lastSession(Date.parse("2026-12-29T14:00:00Z")), "2026-12-28", "09:00 ET: yesterday's");
  assert.equal(lastSession(Date.parse("2026-12-28T21:30:00Z")), "2026-12-24", "too soon after the close");
  assert.equal(lastSession(Date.parse("2026-12-27T15:00:00Z")), "2026-12-24", "a Sunday");
  assert.deepEqual(sessionsFrom("2026-12-22", "2026-12-28"), ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28"]);
  assert.equal(queryDays("2026-12-29", Date.parse("2026-12-30T00:05:00Z")), 2);
  assert.equal(queryDays("2026-12-28", Date.parse("2026-12-29T00:05:00Z")), 5, "over the long weekend");
});

const groupOf = (s) => ({ A1: "Alpha", A2: "Alpha", A3: "Alpha", B1: "Beta", GS: "Beta" })[s] || null;
await test("story counts: in the window, on covered stocks, worded good or bad", () => {
  const d = "2026-12-29", a = (id, t, h, sym) => ({ id, t, h, sym });
  const c = storyCounts([
    a(1, et("2026-12-28", "15:59"), "Alpha One sued over patents", ["A1"]),          // before the window
    a(2, et("2026-12-28", "16:01"), "Alpha One sued over patents", ["A1"]),
    a(2, et("2026-12-28", "16:01"), "Alpha One sued over patents", ["A1"]),          // the same story again
    a(3, et(d, "09:00"), "Alpha Two beats estimates", ["A2"]),
    a(4, et(d, "10:00"), "Beta One names a finance chief", ["B1"]),
    a(5, et(d, "16:00"), "Alpha One downgraded", ["A1"]),
    a(6, et(d, "16:01"), "Alpha One downgraded again", ["A1"]),                      // after the close
    a(7, et(d, "11:00"), "Other company sued", ["ZZ"]),                              // not covered
    a(8, et(d, "11:00"), "Goldman Sachs Adjusts Price Target on Other to $5", ["GS"]), // only the analyst
  ], d, groupOf);
  assert.equal(c.n, 4); assert.equal(c.k, 3);
  assert.deepEqual(c.g, { Alpha: [3, 2, 1], Beta: [1, 0, 0] });
  assert.deepEqual(c.net, { A1: -2, A2: 1, B1: 0 });
});

await test("reactions: each stock's move less its group's, on its good and bad news days", () => {
  const dates = ["2026-12-28", "2026-12-29"], series = { A1: seriesOf(dates, [100, 97]), A2: seriesOf(dates, [100, 102]), A3: seriesOf(dates, [100, 101]), B1: seriesOf(dates, [50, 51]), SPY: seriesOf(dates, [10, 11]) };
  const { ret, own } = ownMoves(series, "2026-12-29", groupOf);
  near(ret.A1, -0.03); near(own.A1, -0.03); near(own.A2, 0.02); assert.equal(own.B1, undefined, "a group of one has no average to compare with"); assert.equal(ret.SPY, undefined);
  assert.deepEqual(reactions({ A1: -2, A2: 1, A3: 0, B1: 1 }, own, groupOf), { Alpha: [1, 200, 1, -300] });
  assert.equal(reactions({ A1: -2 }, ownMoves(series, "2026-12-30", groupOf).own, groupOf), null, "no closes yet");
  const gap = { A1: seriesOf(["2026-12-24", "2026-12-29"], [1, 2]) };
  assert.deepEqual(ownMoves(gap, "2026-12-29", groupOf).ret, {}, "a missing session is not a one-day move");
});

await test("the search and the coverage of one stock", () => {
  assert.equal(shortName("NVIDIA Corporation"), "NVIDIA"); assert.equal(shortName("Citigroup Inc."), "Citigroup"); assert.equal(shortName("The Goldman Sachs Group, Inc."), "Goldman Sachs");
  assert.equal(shortName("JPMorgan Chase & Co."), "JPMorgan Chase"); assert.equal(shortName("Eli Lilly and Company"), "Eli Lilly"); assert.equal(shortName(null), null);
  assert.equal(newsQuery("NVDA", "NVIDIA Corporation", 2), "NVIDIA stock when:2d"); assert.equal(newsQuery("GOOGL", "Alphabet Inc.", 5), "Google stock when:5d"); assert.equal(newsQuery("ZZZ", null, 2), "ZZZ stock when:2d");
  const site = (title, sym) => (sym === "C" ? /citigroup/i.test(title) : null);
  assert.equal(aboutStock("C", "Citi to cut 1,000 jobs", site), true); assert.equal(aboutStock("C", "Cities plan new Citizens bank rules", site), false);
  assert.equal(aboutStock("GS", "Goldman Sachs Adjusts Price Target on Other to $5", site), false, "quoted on another company"); assert.equal(aboutStock("ZZZ", "Anything", site), null);
  const d = "2026-12-29", r = (title, publisher, day, t) => ({ title, publisher, publishedAt: et(day, t) });
  const big = "Acme cuts its full year outlook after weak chip orders";
  const rows = [
    r(big, "Reuters", d, "09:00"), r(`${big} in China`, "CNBC", d, "09:20"), r(big, "The Reuters", d, "09:25"), r(big, "Yahoo Finance", d, "10:00"), r(big, "MSN", d, "11:00"),
    r(big, "Late Post", d, "15:30"),                                                  // over six hours later: another story
    r("Acme opens a plant in Ohio next spring", "Bloomberg", d, "12:00"),
    r("Nothing to do with it at all today", "Forbes", d, "12:00"), r(big, "AP", "2026-12-28", "12:00"),
  ];
  assert.deepEqual(coverageOf(rows, d, { about: (t) => (/Acme/.test(t) ? true : false) }), [6, 7, 4, 60, 0]);
  assert.deepEqual(coverageOf([], d), [0, 0, 0, null, 0]);
  assert.equal(coverageOf(rows, d, { max: 9 })[4], 1, "a full answer is marked");
});

// 200 sessions of made-up counts and prices.
const DATES = sessionsFrom("2026-06-01", "2027-10-29");
function logWith(badOf, { live = 0 } = {}) {
  const log = emptyLog();
  DATES.forEach((d, i) => putStories(log, d, { n: 10, k: 5, g: { Alpha: [6, badOf(i), 1], Beta: [4, 1, 1] } }, {}, { live: i >= live }));
  return log;
}
await test("unusually heavy: one sd above the group's own past, never before 120 sums", () => {
  const log = logWith((i) => (i % 2) + (i >= 200 && i < 205 ? 6 : 0));
  const hits = groupsHit(log);
  assert.equal(hits.get(DATES[122]), null); assert.equal(typeof hits.get(DATES[123]), "number", "119 sums, then 120");
  assert.equal(hits.get(DATES[204]), 1, "only the group with the burst"); assert.equal(hits.get(DATES[198]), 0, "a flat group never counts");
});

await test("what SPY was expected to swing, against a hand calculation", () => {
  const rnd = noise(3), closes = [100]; for (let i = 1; i < 90; i++) closes.push(closes[i - 1] * Math.exp(rnd() * 0.01));
  const dates = DATES.slice(0, 90), spy = seriesOf(dates, closes), i = 70, r = (k) => Math.log(closes[k] / closes[k - 1]);
  const back = (n) => Array.from({ length: n }, (_, k) => r(i - k)), rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length * 252), sum = (a) => a.reduce((s, x) => s + x, 0);
  const exp = -4.31057 + 0.05143 * Math.log(rms(back(5))) + 0.0724 * Math.log(rms(back(21))) + 0.07583 * Math.log(rms(back(63))) + 0.89356 * Math.log(18) - 0.01042 * r(i) * 100 - 0.01389 * sum(back(5)) * 100 - 0.01292 * sum(back(21)) * 100 + 0.03548 * Math.sqrt(sum(back(5).map((x) => Math.min(0, x) ** 2)) / 5) * 100;
  near(swingSurprise(spy, dates[i], 18), Math.log(rms([1, 2, 3, 4, 5].map((k) => r(i + k)))) - exp, 1e-12);
  assert.equal(swingSurprise(spy, dates[85], 18), null, "five sessions must follow"); assert.equal(swingSurprise(spy, dates[i], null), null); assert.equal(swingSurprise(spy, dates[40], 18), null);
});

// 40 stocks in two groups; `lift` ties the next five sessions' own moves to
// today's outlet count.
function market({ lift = 0, seed = 1 } = {}) {
  const syms = Array.from({ length: 40 }, (_, k) => `S${k}`), of = (s) => (s === "SPY" ? null : Number(s.slice(1)) % 2 ? "Alpha" : "Beta");
  const rnd = noise(seed), closes = Object.fromEntries([...syms, "SPY"].map((s) => [s, [100]])), counts = [];
  for (let i = 0; i < DATES.length; i++) {
    counts.push(syms.map(() => Math.round(Math.abs(rnd()) * 6)));
    if (!i) continue;
    const m = rnd() * 0.008;
    closes.SPY.push(closes.SPY[i - 1] * Math.exp(m));
    syms.forEach((s, k) => { let n = 0; for (let b = 1; b <= 5 && i - b >= 0; b++) n += counts[i - b][k]; closes[s].push(closes[s][i - 1] * Math.exp(m + rnd() * 0.012 * (1 + lift * (n / 5)))); });
  }
  const series = Object.fromEntries(Object.entries(closes).map(([s, c]) => [s, seriesOf(DATES, c)]));
  return { syms, of, series, cover: (i) => Object.fromEntries(syms.map((s, k) => [s, [counts[i][k], counts[i][k], 1, null, 0]])) };
}
await test("the stock comparison finds a planted link and not one that is not there", () => {
  for (const [lift, low, high] of [[0.25, 0.1, 1], [0, -0.05, 0.05]]) {
    const m = market({ lift }), table = ownMoveTable(m.series, DATES, m.of), ys = [];
    for (let i = 70; i < 300; i++) ys.push({ y: spreadCorrelation(m.cover(i), DATES[i], DATES, table) });
    const r = readSpread(ys);
    assert.ok(r.effect > low && r.effect < high, `lift ${lift}: ${r.effect}`); assert.equal(r.verdict, lift ? "pass" : "fail");
  }
  const m = market(), table = ownMoveTable(m.series, DATES, m.of);
  const few = Object.fromEntries(Object.entries(m.cover(100)).slice(0, 29));
  assert.equal(spreadCorrelation(few, DATES[100], DATES, table), null, "under 30 stocks"); assert.equal(spreadCorrelation(m.cover(50), DATES[50], DATES, table), null, "too little past");
});

await test("the verdict: t 3 with both halves above zero, 2.5 watches, a wrong-way result fails", () => {
  const rnd = noise(9), days = (b, half2 = b) => Array.from({ length: 126 }, (_, i) => { const x = i % 4; return { x, y: (i < 63 ? b : half2) * x + rnd() * 0.4 }; });
  assert.equal(readReach(days(0.3)).verdict, "pass"); assert.equal(readReach(days(-0.3)).verdict, "fail"); assert.equal(readReach(days(0)).verdict, "fail");
  assert.notEqual(readReach(days(0.9, -0.1)).verdict, "pass", "one half against it");
  assert.equal(readReach(Array.from({ length: 126 }, () => ({ x: 0, y: rnd() }))).verdict, "fail", "no day with a hit proves nothing");
});

await test("judged once on the first 126 live days, then only new days, never twice", () => {
  const m = market({ lift: 0.25 }), start = 130, log = logWith((i) => (i % 7 === 0 ? 3 : i % 3), { live: start });
  const night = (i) => { for (const [k, d] of DATES.entries()) if (k >= start && k <= i) { log.rows[d].s ||= m.cover(k); log.rows[d].vix ??= 17; } const cut = Object.fromEntries(Object.entries(m.series).map(([s, x]) => [s, seriesOf(x.dates.slice(0, i + 1), x.closes.slice(0, i + 1))])); return judge(log, { series: cut, groupOf: m.of, today: DATES[i] }); };
  let t = night(start + 125 + 4);
  assert.equal(t.reach.days, 125); assert.equal(t.spread.given, null); assert.deepEqual(log.verdicts, {}, "the 126th day still waits for its fifth session");
  t = night(start + 125 + 5);
  assert.equal(t.spread.given.verdict, "pass"); assert.equal(t.spread.given.from, DATES[start], "older rows are never judged"); assert.equal(t.spread.given.to, DATES[start + 125]); assert.equal(t.spread.given.days, 126);
  assert.equal(log.verdicts.reach.length, 1);
  const kept = JSON.stringify(log.verdicts);
  t = night(start + 125 + 20);
  assert.equal(JSON.stringify(log.verdicts), kept, "a stored verdict is never worked out again");
  assert.equal(t.spread.over, true, "a pass ends it");
  if (log.verdicts.reach[0].verdict !== "pass") assert.ok(t.reach.try === 2 && t.reach.days < 126, "the next try starts after the verdict");
});

await test("a gap: a recent day waits, an old one is left out", () => {
  const m = market(), log = logWith((i) => i % 3, { live: 130 });
  for (const [k, d] of DATES.entries()) if (k >= 130) log.rows[d].vix = 17;
  delete log.rows[DATES[140]].vix;
  const at = (i) => judge(log, { series: Object.fromEntries(Object.entries(m.series).map(([s, x]) => [s, seriesOf(x.dates.slice(0, i + 1), x.closes.slice(0, i + 1))])), groupOf: m.of, today: DATES[i] }).reach.days;
  assert.equal(at(150), 10, "held at the gap"); assert.equal(at(160), 25, "left out after 15 sessions");
});

await test("the record: what is read again, and a bad one stops the run", () => {
  const log = emptyLog();
  assert.deepEqual(sessionsToRead(log, DATES.slice(0, 10)), DATES.slice(0, 10));
  for (const d of DATES.slice(0, 10)) putStories(log, d, { n: 1, k: 1, g: {} }, {}, { live: false });
  assert.deepEqual(sessionsToRead(log, DATES.slice(0, 11)), DATES.slice(6, 11), "the newest five again");
  const next = DATES[10];
  assert.equal(isLive(log, next), false, "nothing is judged before a first run set the start");
  log.start = next; delete log.rows[DATES[3]];
  assert.ok(sessionsToRead(log, DATES.slice(0, 13)).includes(DATES[3]), "a day the first run could not read is tried again");
  assert.deepEqual([DATES[3], DATES[9], next, DATES[12]].map((d) => isLive(log, d)), [false, false, true, true], "read late or read again, a day before the start is never judged; a missed evening after it is");
  assert.equal(isLive(parseLog(JSON.stringify(log)), DATES[3]), false); assert.equal(parseLog(JSON.stringify(log)).start, next, "the start is kept");
  log.rows[DATES[9]].s = { A1: [1, 1, 1, null, 0] };
  putStories(log, DATES[9], { n: 2, k: 1, g: { Alpha: [2, 0, 0] } }, null, { live: true });
  assert.deepEqual(log.rows[DATES[9]], { n: 2, k: 1, g: { Alpha: [2, 0, 0] }, m: {}, s: { A1: [1, 1, 1, null, 0] }, live: 1 }, "outlets and reactions already in are kept");
  putStories(log, DATES[9], { n: 2, k: 1, g: {} }, {}, { live: false });
  assert.equal(log.rows[DATES[9]].live, 1, "a live row stays live");
  assert.deepEqual(parseLog(JSON.stringify(log)).rows, log.rows);
  assert.deepEqual(parseLog(null).rows, {});
  assert.throws(() => parseLog("{")); assert.throws(() => parseLog("{\"version\":9,\"rows\":{}}"), /unreadable/);
});

await test("VIX from FRED or Cboe, on live rows only", () => {
  const fred = parseVixCsv("observation_date,VIXCLS\n2026-12-28,17.35\n2026-12-29,.\n"), cboe = parseVixCsv("DATE,OPEN,HIGH,LOW,CLOSE\n12/28/2026,17.5,18.2,17.1,17.4\n");
  assert.deepEqual([...fred], [["2026-12-28", 17.35]]); assert.deepEqual([...cboe], [["2026-12-28", 17.4]]); assert.equal(parseVixCsv(null).size, 0);
  const log = emptyLog();
  putStories(log, "2026-12-28", { n: 0, k: 0, g: {} }, {}, { live: true }); putStories(log, "2026-12-24", { n: 0, k: 0, g: {} }, {}, {});
  assert.equal(putVix(log, new Map([["2026-12-24", 16], ["2026-12-28", 17]])), 1); assert.equal(log.rows["2026-12-28"].vix, 17); assert.equal(log.rows["2026-12-24"].vix, undefined);
});

await test("the public log: counts only, no stock, no group, no interim figure", () => {
  const log = logWith((i) => i % 3, { live: 150 }), d = DATES.at(-1);
  log.rows[d].s = { NVDA: [12, 40, 4, 35, 1], AAPL: [8, 20, 2, null, 0] }; log.rows[d].asked = 71;
  assert.ok(/no saved stories yet, sector groups not comparable yet/.test(logLines({ ...emptyLog(), rows: { [d]: { live: 1 } } }, d).join("\n")));
  const lines = logLines(log, d, { reach: { days: 40, try: 1 }, spread: { days: 38, try: 1 } }).join("\n");
  assert.ok(/40 of 126 days in/.test(lines) && /38 of 126/.test(lines) && /outlets read for 2 of 71 stocks, median 10 outlets/.test(lines), lines);
  assert.ok(!/NVDA|AAPL|Alpha|Beta|\bt -?\d/.test(lines), lines);
  assert.ok(/verdict on bad news across groups: watch \(t 2.7/.test(logLines(log, d, { reach: { given: { verdict: "watch", t: 2.7, days: 126, from: "a", to: "b" } } }).join("\n")));
});

console.log(`news-log-smoke: ${passed} checks passed${process.exitCode ? ", with failures" : ""}`);
