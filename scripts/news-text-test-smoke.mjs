// Smoke test for the one-time fuller news text test (lib/news-text-test.mjs,
// docs/news-text-test.md). No network, no AI, synthetic data only.
// Run: node scripts/news-text-test-smoke.mjs (news-pipeline-smoke runs it too)

import assert from "node:assert/strict";
import {
  TEXT_TEST, TEXT_TEST_SYSTEM, TEXT_TEST_SCHEMA, NEWS_TEXT_TEST_KEY, NEWS_TEXT_TEST_CALL_TYPE, newsTextTestOn,
  buildSlates, slateBlock, batchMessage, armRows, readAnswer, emptyState, parseState, spentSoFar, roomTonight,
  pendingSlates, whyFinished, runReads, pairedGap, verdictOf, scoreTest, finishNight, logLines,
} from "../lib/news-text-test.mjs";
import { NEWS_EVENTS_PROMPT } from "../lib/news-events.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (err) { console.error(`not ok - ${name}\n${err?.stack || err}`); process.exitCode = 1; }
}

// 40 stocks (S1..S40) and SPY over 60 weekdays from 2026-10-01; `shock(sym, i)`
// is that day's own move (%).
function market(shock = () => 0) {
  const dates = [];
  for (let t = Date.parse("2026-10-01T12:00:00Z"); dates.length < 60; t += 86400000) { const d = new Date(t).getUTCDay(); if (d && d < 6) dates.push(new Date(t).toISOString().slice(0, 10)); }
  const out = {};
  for (let k = 0; k <= 40; k++) {
    const sym = k ? `S${k}` : "SPY";
    let c = 100;
    const closes = dates.map((_, i) => (c *= 1 + (0.4 * Math.sin(i * 1.7) + (k ? 0.3 * Math.sin(i * 2.3 + k) : 0) + (k ? shock(sym, i) : 0)) / 100));
    out[sym] = { dates, closes, index: new Map(dates.map((d, i) => [d, i])) };
  }
  return out;
}
const sectors = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`S${i + 1}`, i % 2 ? "Tech" : "Health"]));
const symbols = new Set(Object.keys(sectors));
let nextId = 1;
const story = (sym, t, h, body = "Acme said orders rose and it raised its outlook for the year.", over = {}) => ({ id: nextId++, t, h, s: "", body, src: "Benzinga", url: null, sym: [sym], ...over });
const T = { from: "2026-10-01", to: "2026-12-31" };

await test("the pass mark and limits are the ones written down before the first read", () => {
  assert.equal(TEXT_TEST.from, "2026-07-01"); assert.equal(TEXT_TEST.to, "2026-12-18");
  assert.equal(TEXT_TEST.minPairs, 300); assert.equal(TEXT_TEST.minGain, 0.03);
  assert.equal(TEXT_TEST.draws, 2000); assert.equal(TEXT_TEST.seed, 20261223);
  assert.equal(TEXT_TEST.totalUsd, 9); assert.equal(TEXT_TEST.nightUsd, 0.6); assert.equal(TEXT_TEST.nightCalls, 150);
  assert.equal(TEXT_TEST.busyUsd, 4.5); assert.equal(TEXT_TEST.concurrency, 4); assert.equal(TEXT_TEST.guardUsd, 5.5); assert.equal(TEXT_TEST.endDate, "2027-01-12");
  assert.ok(NEWS_TEXT_TEST_KEY.startsWith("_stonks/"), "a raw private record: never synced or served");
  assert.equal(NEWS_TEXT_TEST_CALL_TYPE, "news-text-test");
  assert.equal(newsTextTestOn({}), true); assert.equal(newsTextTestOn({ NEWS_TEXT_TEST: "0" }), false);
  const row = OWNER_SETTINGS.find((s) => s.key === "NEWS_TEXT_TEST");
  assert.ok(row && row.kind === "switch" && row.default === true, "an Owner Settings switch");
});

await test("slates: one stock, one reaction, stories before that reaction's first session only", () => {
  const spy = market().SPY;
  const docs = [{ articles: [
    story("S1", "2026-11-03T22:00:00Z", "Acme wins a large order"),                  // Tue 17:00 ET -> reacts Wed
    story("S1", "2026-11-04T12:30:00Z", "Acme raises its outlook"),                  // Wed 07:30 ET -> same reaction
    story("S1", "2026-11-04T16:00:00Z", "Acme shares climb on the order"),          // Wed 11:00 ET, in the session: left out
    story("S2", "2026-11-07T15:00:00Z", "Beta names a new CEO"),                     // Sat 10:00 ET -> reacts Mon
    story("S3", "2026-11-04T12:00:00Z", "Gamma launches a product", ""),             // no text: nothing to test
    story("XLF", "2026-11-04T12:00:00Z", "Fund story"),                              // not a stock in the test
    story("S4", "2026-06-15T12:00:00Z", "Too early"),                                // outside the dates
  ] }];
  const { slates, found } = buildSlates(docs, { spy, symbols, ...T });
  assert.equal(found, 2);
  const s1 = slates.find((s) => s.sym === "S1");
  assert.equal(s1.base, "2026-11-03"); assert.equal(s1.rows.length, 2);
  assert.equal(s1.at, "2026-11-04T12:30:00.000Z", "the read is made after its newest story");
  assert.equal(s1.rows[0].title, "Acme raises its outlook", "newest first");
  const s2 = slates.find((s) => s.sym === "S2");
  assert.equal(s2.base, "2026-11-06", "a weekend story reacts on Monday, from Friday's close");
  // The same story twice is read once; at most 8 a slate; a fixed order.
  const many = Array.from({ length: 12 }, (_, i) => story("S5", `2026-11-05T${String(10 + (i % 3)).padStart(2, "0")}:${String(i).padStart(2, "0")}:00Z`, `Epsilon item ${i}`));
  const again = buildSlates([{ articles: [...many, many[0]] }, { articles: [many[1]] }], { spy, symbols, ...T });
  assert.equal(again.slates[0].rows.length, TEXT_TEST.perSlate);
  assert.deepEqual(buildSlates(docs, { spy, symbols, ...T }).slates.map((s) => s.id), slates.map((s) => s.id));
  assert.equal(buildSlates(docs, { spy, symbols, ...T, limit: 1 }).slates.length, 1);
  // A story whose text reports a price move marks its slate.
  const mv = buildSlates([{ articles: [story("S6", "2026-11-05T12:00:00Z", "Zeta signs a deal", "Zeta signed a supply deal. Shares jumped 6% in early trading.")] }], { spy, symbols, ...T });
  assert.equal(mv.slates[0].mv, 1); assert.equal(s1.mv, 0);
});

await test("both reads see the same stories in the live line format; only the text line differs", () => {
  const spy = market().SPY;
  const { slates } = buildSlates([{ articles: [story("S1", "2026-11-03T22:00:00Z", "Acme wins a large order"), story("S1", "2026-11-04T12:30:00Z", "Acme raises its outlook")] }], { spy, symbols, ...T });
  const head = slateBlock(slates[0], "S1", false), text = slateBlock(slates[0], "S1", true);
  assert.match(head, /^=== S1\nToday's date: 2026-11-04\nTicker: S1\nRecent articles \(newest first/);
  assert.match(head, /1\. \[2026-11-04T12:30:00Z\] \(Benzinga · aggregator\) Acme raises its outlook/);
  assert.equal(head.includes("SUMMARY"), false);
  assert.equal(text.split("\n").filter((l) => l.startsWith("   SUMMARY (Benzinga): ")).length, 2);
  assert.deepEqual(text.split("\n").filter((l) => !l.startsWith("   SUMMARY")), head.split("\n"));
  assert.equal(armRows(slates[0], false).every((r) => !r.body), true);
  assert.equal(batchMessage([slates[0], slates[0]], false).includes("=== S2"), true);
  assert.ok(TEXT_TEST_SYSTEM.endsWith(NEWS_EVENTS_PROMPT), "the live read's event rules, word for word");
  assert.ok(TEXT_TEST_SCHEMA.properties.items.items.properties.events);
  assert.equal(/[A-Z]{2,5}\|20\d\d/.test(TEXT_TEST_SYSTEM), false, "no stock in the shared instructions");
});

await test("answers are tied to their slate and to a supplied title", () => {
  const spy = market().SPY;
  const { slates } = buildSlates([{ articles: [story("S1", "2026-11-03T22:00:00Z", "Acme wins a large order"), story("S2", "2026-11-03T22:00:00Z", "Beta loses a customer")] }], { spy, symbols, ...T });
  const batch = slates.slice().sort((a, b) => a.sym.localeCompare(b.sym));
  const ev = (sourceTitle, surprise, confidence = "high") => ({ type: "contract", novelty: "new", surprise, horizon: "days", confidence, priced: "unclear", role: "none", detail: "x", hits: "revenue", amountUsdM: 0, period: "", sourceTitle });
  const answer = JSON.stringify({ items: [{ id: "S1", events: [ev("Acme wins a large order", 1), ev("Not a supplied title", 2)] }, { id: "S2", events: [ev("Beta loses a customer", -1)] }] });
  const head = readAnswer(answer, batch, false), text = readAnswer("```json\n" + answer + "\n```", batch, true);
  assert.equal(head.get(batch[0].id).length, 1, "an invented title is dropped");
  assert.equal(head.get(batch[0].id)[0][3], "medium", "a headline alone is at most medium");
  assert.equal(text.get(batch[0].id)[0][3], "high", "with the text it may be high");
  assert.equal(head.get(batch[1].id)[0][0], -1);
  assert.equal(readAnswer(JSON.stringify({ items: [{ id: "S1", events: [] }] }), batch, true).has(batch[1].id), false, "a missing id is read again");
  assert.equal(readAnswer("not json", batch, true).size, 0);
});

await test("the state reads back, and a broken record stops the test", () => {
  assert.deepEqual(parseState(null), emptyState());
  const s = { ...emptyState(), spentUsd: 1.2, slates: { "S1|2026-11-03": { s: "S1" } } };
  assert.equal(parseState(JSON.stringify(s)).spentUsd, 1.2);
  assert.throws(() => parseState("{oops"));
  assert.throws(() => parseState(JSON.stringify({ v: 99 })));
});

await test("money: the ledger counts, a busy day skips the night, the guard and the $9 hold", () => {
  const usage = { etCost: { "2026-12-28": { usd: 3, types: { "news-text-test": { usd: 0.4 } } } } };
  const history = { etDays: [{ d: "2026-12-27", types: { "news-text-test": { usd: 0.5 } } }, { d: "2026-12-28", types: { "news-text-test": { usd: 0.3 } } }] };
  assert.equal(spentSoFar({ spentUsd: 0.2 }, usage, history), 0.9);
  assert.equal(spentSoFar({ spentUsd: 2 }, usage, history), 2);
  assert.equal(roomTonight({ spentUsd: 1, daySpentUsd: 3 }), 0.6);
  assert.equal(roomTonight({ spentUsd: 1, daySpentUsd: 4.5 }), 0, "a busy day: skip");
  assert.equal(roomTonight({ spentUsd: 8.8, daySpentUsd: 1 }), 0.2);
  assert.equal(roomTonight({ spentUsd: 8.97, daySpentUsd: 1 }), 0, "under 5 cents left: nothing");
  assert.equal(roomTonight({ spentUsd: 0, daySpentUsd: 4, guardUsd: 4.2 }), 0.2, "a lower guard binds");
  assert.equal(whyFinished(emptyState(), { spentUsd: 1, date: "2027-01-05", pending: 0 }), "every slate read");
  assert.equal(whyFinished(emptyState(), { spentUsd: 8.99, date: "2027-01-05", pending: 5 }), "the $9 budget is used up");
  assert.equal(whyFinished(emptyState(), { spentUsd: 1, date: "2027-01-13", pending: 5 }), "the end date (2027-01-12)");
  assert.equal(whyFinished(emptyState(), { spentUsd: 1, date: "2027-01-12", pending: 5 }), null, "the last night still reads");
  assert.equal(whyFinished(emptyState(), { spentUsd: 1, date: "2027-01-12", pending: 5, afterRun: true }), "the end date (2027-01-12)", "and ends once it has");
  assert.equal(whyFinished(emptyState(), { spentUsd: 1, date: "2027-01-11", pending: 5, afterRun: true }), null);
});

await test("a night's reads keep to the calls, the money and the time, and a pair needs both answers", async () => {
  const spy = market().SPY;
  const arts = [];
  for (let k = 1; k <= 30; k++) arts.push(story(`S${k}`, "2026-11-03T22:00:00Z", `Company ${k} wins an order`));
  const { slates } = buildSlates([{ articles: arts }], { spy, symbols, ...T });
  assert.equal(slates.length, 30);
  const answerFor = (message) => JSON.stringify({ items: [...message.matchAll(/=== (S\d+)\n[^]*?\n1\. \[[^\]]+\] \([^)]+\) ([^\n]+)/g)].map((m) => ({ id: m[1], events: [{ type: "contract", novelty: "new", surprise: 1, horizon: "days", confidence: "high", priced: "unclear", role: "none", detail: "x", hits: "revenue", amountUsdM: 0, period: "", sourceTitle: m[2] }] })) });
  // Calls: 4 a night allows 2 batches of 6.
  let state = emptyState();
  let calls = 0;
  const ask = async ({ message }) => { calls++; return { text: answerFor(message), usd: 0.002 }; };
  const run = await runReads(state, pendingSlates(state, slates), { ask, roomUsd: 1, deadlineMs: Date.now() + 60000 }, { ...TEXT_TEST, nightCalls: 4, concurrency: 1 });
  assert.equal(calls, 4); assert.equal(run.read, 12); assert.match(run.stopped, /4 calls/);
  assert.equal(Object.keys(state.slates).length, 12);
  assert.equal(pendingSlates(state, slates).length, 18);
  // Money: the limit stops new batches.
  state = emptyState(); calls = 0;
  const dear = async ({ message }) => { calls++; return { text: answerFor(message), usd: 0.05 }; };
  const r2 = await runReads(state, slates, { ask: dear, roomUsd: 0.25, deadlineMs: Date.now() + 60000 }, { ...TEXT_TEST, concurrency: 1 });
  assert.ok(r2.usd <= 0.25 + 1e-9, `spent ${r2.usd}`); assert.equal(r2.stopped, "tonight's limit reached");
  // Time.
  state = emptyState();
  const r3 = await runReads(state, slates, { ask, roomUsd: 1, deadlineMs: Date.now() - 1 });
  assert.equal(r3.calls, 0); assert.equal(r3.stopped, "out of time");
  // One read fails: the batch counts for neither, its slates are tried again,
  // up to three times; a stop error ends the night.
  state = emptyState();
  let n = 0;
  const flaky = async ({ message, withText }) => { n++; if (withText) throw Object.assign(new Error("busy"), {}); return { text: answerFor(message), usd: 0.001 }; };
  const r4 = await runReads(state, slates.slice(0, 6), { ask: flaky, roomUsd: 1, deadlineMs: Date.now() + 60000 });
  assert.equal(r4.read, 0); assert.equal(r4.failed, 1); assert.equal(state.tries[slates[0].id], 1);
  assert.ok(r4.usd > 0, "the answered half is still counted");
  state.tries[slates[0].id] = 3;
  assert.equal(pendingSlates(state, slates.slice(0, 6)).length, 5);
  const stop = async () => { throw Object.assign(new Error("AI daily cap exceeded"), { stop: true }); };
  const r5 = await runReads(emptyState(), slates, { ask: stop, roomUsd: 1, deadlineMs: Date.now() + 60000 });
  assert.match(r5.stopped, /cap exceeded/); assert.ok(r5.calls <= 2 * TEXT_TEST.concurrency);
  // Checkpoints.
  let saved = 0;
  await runReads(emptyState(), slates, { ask, roomUsd: 1, deadlineMs: Date.now() + 60000, onCheckpoint: async () => { saved++; } }, { ...TEXT_TEST, concurrency: 1, checkpointEvery: 2 });
  assert.equal(saved, 2, "5 batches, a checkpoint every 2");
});

await test("the paired gap and the verdict follow the written pass mark", () => {
  const a = pairedGap([1, 0, -1, 1, 1, 0, 0, 1]);
  assert.deepEqual(a, pairedGap([1, 0, -1, 1, 1, 0, 0, 1]), "fixed seed: the same range every time");
  assert.ok(a.lo <= a.gain && a.gain <= a.hi);
  assert.equal(pairedGap([]).n, 0);
  assert.equal(verdictOf({ n: 299, gain: 0.2, lo: 0.1, hi: 0.3, noMoveGain: 0.2 }), "too few");
  assert.equal(verdictOf({ n: 300, gain: 0.05, lo: 0.01, hi: 0.09, noMoveGain: 0.02 }), "text helps");
  assert.equal(verdictOf({ n: 300, gain: 0.05, lo: 0.01, hi: 0.09, noMoveGain: -0.01 }), "not shown", "the gain must survive without move reports");
  assert.equal(verdictOf({ n: 900, gain: 0.025, lo: 0.002, hi: 0.05, noMoveGain: 0.02 }), "not shown", "a small gap is not a yes");
  assert.equal(verdictOf({ n: 300, gain: 0.05, lo: -0.01, hi: 0.1, noMoveGain: 0.05 }), "not shown");
  assert.equal(verdictOf({ n: 300, gain: -0.05, lo: -0.09, hi: -0.01, noMoveGain: -0.05 }), "text hurts");
  assert.equal(verdictOf({ n: 900, gain: -0.02, lo: -0.04, hi: -0.001, noMoveGain: -0.02 }), "not shown", "a small loss is not a no");
});

await test("the score: the text read right where the headline read is wrong shows as a gain", () => {
  const series0 = market();
  const d = series0.SPY.dates, i = d.indexOf("2026-11-04");
  // S1..S10 rise 5% on the day after their story; S11..S20 fall 5%.
  const series = market((s, k) => (k === i ? (Number(s.slice(1)) <= 10 ? 5 : Number(s.slice(1)) <= 20 ? -5 : 0) : 0));
  const state = emptyState();
  const e = (sym, surprise) => [surprise, 1, "contract", "high", "2026-11-03T22:00:00Z", `${sym} news`, 0];
  for (let k = 1; k <= 20; k++) {
    const sym = `S${k}`, good = k <= 10 ? 1 : -1;
    // The text read is always right; the headline read is right on half.
    state.slates[`${sym}|2026-11-03`] = { s: sym, b: "2026-11-03", at: "2026-11-03T22:00:00Z", n: 1, tx: 1, mv: k === 1 ? 1 : 0, h: [e(sym, k % 2 ? good : -good)], t: [e(sym, good)] };
  }
  state.slates["S21|2026-11-03"] = { s: "S21", b: "2026-11-03", at: "2026-11-03T22:00:00Z", n: 1, tx: 1, mv: 0, h: [], t: [e("S21", 1)] };
  const r = scoreTest(state, { series, sectors });
  assert.equal(r.slates, 21); assert.equal(r.pairs, 20, "a slate one read did not call is not a pair");
  assert.equal(r.textRight, 1); assert.equal(r.headlineRight, 0.5); assert.equal(r.gain, 0.5);
  assert.equal(r.noMove.pairs, 19);
  assert.equal(r.verdict, "too few");
  assert.equal(r.calls.text, 1); assert.ok(Math.abs(r.calls.headline - 20 / 21) < 0.001);
  assert.equal(r.text.n, 21); assert.equal(r.headline.n, 20);
  // A read made after the reaction opened is not scored.
  const late = { ...state, slates: { "S1|2026-11-03": { ...state.slates["S1|2026-11-03"], at: "2026-11-04T16:00:00Z" } } };
  assert.equal(scoreTest(late, { series, sectors }).pairs, 0);
});

await test("the log prints counts and shares only, and the figures only at the end", () => {
  const state = { ...emptyState(), slates: { "S1|2026-11-03": { s: "S1" }, "NVDA|2026-11-03": { s: "NVDA" } } };
  const night = finishNight(state, { date: "2027-01-05", run: { usd: 0.31, calls: 120, read: 300 }, spentUsd: 1.1, pending: 2000, found: 4000 });
  assert.equal(night.spentUsd, 1.41); assert.equal(night.calls, 120); assert.equal(night.status, "running");
  const mid = logLines(night).join("\n");
  assert.equal(/NVDA|S1\b/.test(mid), false, "no ticker in the public log");
  assert.equal(/right|gap|Verdict/.test(mid), false, "no figure before the end");
  const result = { verdict: "not shown", pairs: 812, headlineRight: 0.55, textRight: 0.57, gain: 0.02, lo: -0.01, hi: 0.05, noMove: { pairs: 700, gain: 0.01 }, calls: { headline: 0.4, text: 0.45 }, headline: { n: 900, rate: 0.55, chance: 0.5 }, text: { n: 990, rate: 0.57, chance: 0.5 } };
  const done = finishNight(night, { date: "2027-01-12", spentUsd: 4.2, finished: "the end date (2027-01-12)", result });
  assert.equal(done.status, "done"); assert.equal(done.nights.length, 2);
  const end = logLines(done).join("\n");
  assert.match(end, /Verdict: not shown\. 812 pairs: headline read right 55%, text read right 57%, gap \+2 pts \(95% range -1 pts to \+5 pts\)/);
  assert.equal(/NVDA|S1\b/.test(end), false);
});

console.log(`news-text-test smoke: ${passed} passed`);
