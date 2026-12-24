// News counts for one session (lib/news-vote.mjs, build 9): the session clock,
// what starts it again, the grade with and without an old vote, and the
// promise that an old vote never closes an open trade. Offline, no AI,
// synthetic data only. Run: node scripts/news-vote-smoke.mjs
// (news-pipeline-smoke runs it too).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { firstFullSessionClose, gradeForTrade, gradesWithOldNews, newsOneSessionEnabled, newsVoteRead, readNewsVoteState, startsNewsClock, stepNewsVotes, stillSupports } from "../lib/news-vote.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";
import { topPicksMarket } from "../lib/top-picks-market.mjs";
import { buildPicksRunRecord } from "../lib/picks-run-archive.mjs";
import { entryPolicyFixture } from "./entry-policy-smoke.mjs";
import { buildGradesIndex, buildLeveragedEtfPicks, buildTopPicks, reconcileLevEtfLog, scoreAllTickers, GRADE_MODEL_VERSION, NEWS_ONE_SESSION } from "./build.mjs";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (err) { console.error(`not ok - ${name}\n${err?.stack || err}`); process.exitCode = 1; }
}
const at = (iso) => Date.parse(iso);

// --- the clock ----------------------------------------------------------------

await test("the clock runs to the close of the first session that opens after it", () => {
  const close = (iso) => new Date(firstFullSessionClose(at(iso)).closeMs).toISOString();
  assert.equal(close("2026-12-22T13:00:00Z"), "2026-12-22T21:00:00.000Z", "8:00 AM: that day's close");
  assert.equal(close("2026-12-22T14:30:00Z"), "2026-12-22T21:00:00.000Z", "exactly at the open: that day");
  assert.equal(close("2026-12-22T16:00:00Z"), "2026-12-23T21:00:00.000Z", "11:00 AM: the next day's close");
  assert.equal(close("2026-12-23T22:00:00Z"), "2026-12-24T18:00:00.000Z", "Christmas Eve closes at 1:00 PM");
  assert.equal(close("2026-12-24T19:00:00Z"), "2026-12-28T21:00:00.000Z", "over the holiday and the weekend");
  assert.equal(close("2027-07-01T12:00:00Z"), "2027-07-01T20:00:00.000Z", "summer time");
  assert.equal(firstFullSessionClose(at("2035-01-03T12:00:00Z")), null, "an unlisted year is unknown");
  assert.equal(firstFullSessionClose(NaN), null);
});

const step = (st, nowIso, tone, { events = [], rows = [] } = {}) => stepNewsVotes(st, { tones: { AAA: tone }, current: { AAA: events }, rows, nowIso });
const spent = (st, tone, nowIso) => newsVoteRead(st, "AAA", tone, at(nowIso))?.spent;
const story = (o = {}) => ({ sym: "AAA", novelty: "new", surprise: 1, confidence: "medium", impact: "medium", at: "2026-12-16T15:00:00Z", ...o });

await test("a tone counts for one full session, then stops until something new", () => {
  let st = step(null, "2026-12-14T16:00:00Z", "bullish"); // Monday 11:00 AM
  assert.equal(spent(st, "bullish", "2026-12-14T16:00:00Z"), false);
  st = step(st, "2026-12-15T20:30:00Z", "bullish");
  assert.equal(spent(st, "bullish", "2026-12-15T20:30:00Z"), false, "Tuesday 3:30 PM: its first full session is still on");
  assert.equal(spent(st, "bullish", "2026-12-15T21:00:00Z"), false, "at the close itself");
  st = step(st, "2026-12-16T16:00:00Z", "bullish");
  const r = newsVoteRead(st, "AAA", "bullish", at("2026-12-16T16:00:00Z"));
  assert.deepEqual(r, { since: "2026-12-14T16:00:00.000Z", by: "tone", session: "2026-12-15", spent: true });
  // The other direction has its own clock and starts now.
  st = step(st, "2026-12-16T20:30:00Z", "bearish");
  assert.equal(spent(st, "bearish", "2026-12-16T20:30:00Z"), false);
  assert.equal(newsVoteRead(st, "AAA", "bullish", at("2026-12-16T20:30:00Z")), null, "not the tone the state saw: it counts");
});

await test("one neutral read in between does not make an old story new; a full session away does", () => {
  let st = step(null, "2026-12-14T16:00:00Z", "bullish");
  st = step(st, "2026-12-15T16:00:00Z", "bullish");
  st = step(st, "2026-12-15T20:30:00Z", "neutral");
  const back = step(st, "2026-12-16T16:00:00Z", "bullish");
  assert.equal(newsVoteRead(back, "AAA", "bullish", at("2026-12-16T16:00:00Z")).since, "2026-12-14T16:00:00.000Z", "last seen Tuesday, back before Wednesday's close: the old start");
  assert.equal(spent(back, "bullish", "2026-12-16T16:00:00Z"), true);
  st = step(st, "2026-12-16T20:30:00Z", null);
  st = step(st, "2026-12-17T16:00:00Z", "bullish");
  assert.equal(newsVoteRead(st, "AAA", "bullish", at("2026-12-17T16:00:00Z")).since, "2026-12-17T16:00:00.000Z", "gone through Wednesday's close: a new start");
});

await test("a fresh story the same way starts it again; nothing else does", () => {
  const old = step(step(null, "2026-12-14T16:00:00Z", "bullish"), "2026-12-16T16:00:00Z", "bullish");
  const now = "2026-12-16T20:30:00Z", withRow = (o) => step(old, now, "bullish", { rows: [story(o)] });
  const r = newsVoteRead(withRow({}), "AAA", "bullish", at(now));
  assert.deepEqual([r.spent, r.by, r.since, r.session], [false, "story", "2026-12-16T15:00:00.000Z", "2026-12-17"]);
  for (const o of [{ novelty: "repeat" }, { surprise: -2 }, { surprise: 0 }, { confidence: "low" }, { impact: "low" }, { superseded: true }, { at: "2026-12-20T15:00:00Z" }, { at: "bad" }, { sym: "BBB" }, { at: "2026-12-11T15:00:00Z" }])
    assert.equal(spent(withRow(o), "bullish", now), true, JSON.stringify(o));
  // This build's own events count too, one stamped minutes after the build began included.
  assert.equal(spent(step(old, now, "bullish", { events: [story({ at: "2026-12-16T20:40:00Z" })] }), "bullish", now), false);
  assert.equal(startsNewsClock({ ...story(), impact: undefined }), true, "no impact label: not ruled out");
  assert.equal(startsNewsClock(null), false);
});

await test("a missing, odd or older state never drops a vote", () => {
  for (const raw of [null, 5, {}, { v: 99, syms: { AAA: {} } }, { v: 1 }]) assert.deepEqual(readNewsVoteState(raw).syms, {});
  assert.equal(newsVoteRead(null, "AAA", "bullish", at("2026-12-16T16:00:00Z")), null);
  assert.equal(newsVoteRead(step(null, "2026-12-14T16:00:00Z", "bullish"), "AAA", "neutral", at("2026-12-18T16:00:00Z")), null);
  const st = step(null, "2026-12-14T16:00:00Z", "bullish");
  assert.equal(stepNewsVotes(st, { tones: { AAA: "bearish" }, nowIso: "2026-12-14T16:00:00Z" }), st, "the same build twice changes nothing");
  assert.equal(stepNewsVotes(st, { tones: {}, nowIso: "bad" }), st);
  const kept = stepNewsVotes(st, { tones: { BBB: "bullish" }, nowIso: "2026-12-15T16:00:00Z" });
  assert.deepEqual(kept.syms.AAA, st.syms.AAA, "a stock this build missed keeps its clock");
  assert.deepEqual(Object.keys(stepNewsVotes(kept, { tones: { BBB: "bullish" }, nowIso: "2027-01-15T16:00:00Z" }).syms), ["BBB"], "and a stock that left is dropped after three weeks");
  assert.deepEqual(JSON.parse(JSON.stringify(kept)), kept, "the state survives the file");
});

await test("switch, version tag and settings row", () => {
  assert.equal(newsOneSessionEnabled({}), true);
  for (const v of ["0", "false", "off", " no "]) assert.equal(newsOneSessionEnabled({ NEWS_ONE_SESSION: v }), false, v);
  const s = OWNER_SETTINGS.find((x) => x.key === "NEWS_ONE_SESSION");
  assert.ok(s && s.default === true && s.kind === "switch" && s.scope === "build" && s.picks === true);
  if (process.env.FLOW_SIGNED !== "0") assert.equal(/news-one-session/.test(GRADE_MODEL_VERSION), NEWS_ONE_SESSION);
});

// --- the grade ------------------------------------------------------------------

const now = new Date().toISOString(), nowMs = at(now);
const { data: fixture, row: fixtureRow, aiThesis } = entryPolicyFixture();
const withNews = (sentiment) => ({ ...fixture, news: { sentiment, builtAt: now, headlines: [{ title: "Acme wins a contract", publisher: "Reuters", publishedAt: now }] } });
// The tone first read eight days ago, and still there: always a full session old.
const oldState = (sentiment) => {
  let st = null;
  for (let d = 8; d >= 0; d -= 0.5) st = stepNewsVotes(st, { tones: { ONE: sentiment }, nowIso: new Date(nowMs - d * 86400000).toISOString() });
  return st;
};
const grade = (sentiment, newsVotes) => buildGradesIndex({ ONE: withNews(sentiment) }, [], null, null, null, null, { builtAtIso: now, newsVotes }).ONE;
const newsSig = (g) => g.pillars.narrative.signals.find((x) => x.key === "catalyst");

await test("an old vote leaves the grade, and the grade says so", () => {
  for (const [tone, points] of [["bullish", 2], ["bearish", -3]]) {
    const before = grade(tone, null), fresh = grade(tone, stepNewsVotes(null, { tones: { ONE: tone }, nowIso: now })), old = grade(tone, oldState(tone));
    assert.equal(newsSig(before).score, points);
    assert.deepEqual(fresh, before, "a fresh vote: the same grade in every field");
    if (!NEWS_ONE_SESSION) { assert.deepEqual(old, before, "switch off: the same grade in every field"); continue; }
    assert.equal(newsSig(old).score, 0); assert.equal(newsSig(old).value, tone);
    assert.match(newsSig(old).note, /full session \(\d{4}-\d\d-\d\d\), so it no longer counts/);
    assert.equal(old.pillars.narrative.score, before.pillars.narrative.score - points);
    assert.equal(old.oldNews.score, points);
    assert.equal(old.oldNews.total, before.total, "oldNews.total is the grade with the vote still in");
    assert.ok(!old.drivers.some((d) => d.key === "catalyst"));
    assert.equal(old.sentiment, tone, "the read itself is still shown");
    assert.ok(!("oldNews" in old.pillars.narrative) && !("oldNews" in before));
  }
});

await test("the run archive keeps the dropped vote, so the rule can be checked later", () => {
  if (!NEWS_ONE_SESSION) return;
  const scored = scoreAllTickers({ ONE: withNews("bearish") }, [], null, null, null, null, { builtAtIso: now, newsVotes: oldState("bearish") }).scored;
  const row = buildPicksRunRecord({ builtAtIso: now, scored, picks: [] }).rows[0];
  assert.equal(row.signals.catalyst, 0); assert.deepEqual(row.nx, [-3, scored[0].oldNews.total, scored[0].total]);
  // The run's own rows are scored again for the market side; the two grades here are not.
  const again = { ...scored[0], legacyTotal: scored[0].total, total: scored[0].total / 2 };
  assert.deepEqual(buildPicksRunRecord({ builtAtIso: now, scored: [again], picks: [] }).rows[0].nx, row.nx);
  const plain = buildPicksRunRecord({ builtAtIso: now, scored: scoreAllTickers({ ONE: withNews("bearish") }, [], null, null, null, null, { builtAtIso: now }).scored, picks: [] }).rows[0];
  assert.ok(!("nx" in plain));
});

// --- open trades -----------------------------------------------------------------

await test("an open trade is judged on whichever grade favors it", () => {
  const g = { total: 1, oldNews: { score: 2, total: 3 } };
  assert.equal(gradeForTrade(g, true), 3); assert.equal(gradeForTrade(g, false), 1);
  assert.equal(gradeForTrade({ total: 5 }, true), 5); assert.equal(gradeForTrade(null, true), null);
  assert.equal(gradeForTrade({ total: null, oldNews: { score: 2, total: 3 } }, true), null);
  assert.equal(stillSupports(g, true), true); assert.equal(stillSupports(g, false), false); assert.equal(stillSupports({ total: 1 }, true), false);
});

await test("the Leveraged ETF log keeps an open entry whose grade only lost an old vote", () => {
  const timing = { call: { state: "go", score: 3 } };
  const lev = (total, oldNews) => buildLeveragedEtfPicks({ NVDA: fixture }, { NVDA: { total, timing, drivers: [], ...(oldNews ? { oldNews } : {}) } }, now);
  const open = lev(8), etf = open.ideas.find((i) => i.kind === "single").etf;
  const quotes = { [etf]: { price: 50 } };
  const { log } = reconcileLevEtfLog(open, { open: [], closed: [] }, quotes, now);
  const mine = (l) => l.open.filter((e) => e.etf === etf).length;
  assert.equal(mine(log), 1);
  const bar = open.bars.single, faded = lev(bar - 1, { score: 2, total: bar + 1 });
  assert.ok(!faded.ideas.some((i) => i.etf === etf), "no new idea on old news");
  assert.equal(mine(reconcileLevEtfLog(faded, log, quotes, now).log), 1, "the open entry stays");
  assert.equal(mine(reconcileLevEtfLog(faded, { open: [], closed: [] }, quotes, now).log), 0, "and none opens");
  assert.equal(mine(reconcileLevEtfLog(lev(bar - 1), log, quotes, now).log), 0, "a grade that fell for another reason closes it");
  assert.deepEqual(lev(8, { score: 2, total: 10 }).stillPassing, open.stillPassing);
  assert.equal(gradesWithOldNews({ A: { total: 1 } }), null); assert.equal(gradesWithOldNews(null), null);
});

await test("a trade saved on the page is judged the same way", async () => {
  const page = await readFile(new URL("./render/app-js.mjs", import.meta.url), "utf8");
  const from = page.indexOf("function watchThesisHealth("), to = page.indexOf("\n  }\n", from) + 4;
  const health = new Function("picksGradesState", "watchSideOf", "picksLive", `${page.slice(from, to)}; return watchThesisHealth;`);
  const run = (g, side = "call") => {
    const h = health({ data: { minConviction: 4, grades: { ONE: g } } }, (x) => x, { quotes: {} })({ pick: { symbol: "ONE", side, thesisCard: { works: [{ key: "catalyst" }] } } });
    return [h.verdict, h.gradeNow, h.gradeFlip, h.driversActive];
  };
  assert.deepEqual(run({ total: 5, drivers: [], oldNews: { score: 2, total: 7 } }), ["mixed", 5, false, 1]);
  assert.deepEqual(run({ total: 5, drivers: [] }), ["broken", 5, false, 0]);
  assert.deepEqual(run({ total: -4, drivers: [], oldNews: { score: 2, total: -2 } }), ["mixed", -4, false, 1]);
  assert.deepEqual(run({ total: 4, drivers: [], oldNews: { score: -3, total: 1 } }, "put"), ["mixed", 4, false, 1]);
  assert.deepEqual(run({ total: -4, drivers: [], oldNews: { score: 2, total: -2 } }, "put"), ["broken", -4, false, 0]);
});

const storage = await mkdtemp(join(tmpdir(), "news-vote-"));
try {
  await mkdir(join(storage, "data"));
  let source = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
  source = source.replace(/^(import(?:\s*\{[^}]*\}|\s+[^\n;]+?)\s+from\s+|export\s*\{[^}]*\}\s*from\s+)(["'])([^"']+)\2/gm, (whole, prefix, quote, specifier) => specifier.startsWith("node:") ? whole : prefix + quote + (specifier.startsWith(".") ? new URL(specifier, new URL("./build.mjs", import.meta.url)).href : import.meta.resolve(specifier)) + quote);
  source = source.replace('const ROOT = resolve(__dirname, "..");', "const ROOT = " + JSON.stringify(storage) + ";");
  await writeFile(join(storage, "engine.mjs"), source);
  const engine = await import(pathToFileURL(join(storage, "engine.mjs")).href);
  const macro = { state: "neutral", stress: 0, dataQuality: { sufficient: true }, axes: { indexes: { score: 0, available: true }, vix: { score: 0, available: true } },
    inputs: { indexes: { asOf: now, spy: { pctChange1d: 0 }, qqq: { pctChange1d: 0 } }, vix: { asOf: now, value: 18 } } };
  const built = buildTopPicks({ FIXTURE: fixture }, [], null, null, { macroRegime: macro }, null, .045,
    { preScored: { scored: [structuredClone(fixtureRow)], peerIndex: {}, regimeBand: "neutral" }, marketAssessment: topPicksMarket.assess({ macroRegime: macro, asOf: now }), aiThesisMap: { "FIXTURE:call": aiThesis }, builtAtIso: now });
  await writeFile(join(storage, "data/picks.json"), JSON.stringify({ builtAtIso: now, rosterMeta: built.rosterMeta, picks: built.map((p) => ({ ...p, symbol: "AAPL" })) }));
  const chains = { AAPL: fixture };
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] });
  const first = await engine.readPicksAccuracyState();
  assert.equal(first.open.length, 1, "fixture enrolls");
  const later = new Date(nowMs + 60000).toISOString();
  // What one more run does to the open call, given today's grade of its stock.
  // New single calls hold for ten sessions and close early only on a flip;
  // every other trade also closes when all its reasons go quiet (`hold: false`).
  assert.ok(first.open[0].exitPolicy?.holdSessions, "the fixture call has the hold exit");
  const run = async (g, { keys = ["catalyst"], event = null, hold = false } = {}) => {
    const state = structuredClone(first), t = state.open[0];
    t.thesis = { ...(t.thesis || {}), driverKeys: keys, stopSpot: null };
    if (event) t.eventPlay = event;
    if (!hold) t.exitPolicy = engine.pickExitPolicy("long", "put");
    await engine.updatePicksAccuracyFile(chains, later, state, { AAPL: g }, { enrollNewPicks: false });
    const after = JSON.parse(await readFile(join(storage, "data/picks-accuracy.json"), "utf8"));
    return after.open[0] ? { open: true, ...after.open[0].thesisStatus } : { open: false, status: after.closed[0]?.status };
  };
  await test("a call opened on news stays open when that news has had its session", async () => {
    const r = await run({ total: 5, drivers: [], oldNews: { score: 2, total: 7 } });
    assert.equal(r.open, true); assert.notEqual(r.verdict, "broken"); assert.equal(r.driversActive, 1); assert.equal(r.gradeNow, 5, "the shown grade is today's");
    const two = await run({ total: 5, drivers: [], oldNews: { score: 2, total: 7 } }, { keys: ["catalyst", "epsGrowth"] });
    assert.equal(two.open, true, "also when its other reason has gone quiet, as before this rule");
  });
  await test("it still closes when the news is gone or has turned", async () => {
    assert.equal((await run({ total: 5, drivers: [] })).status, "thesis-broken");
    assert.equal((await run({ total: 2, drivers: [{ key: "catalyst", score: -3 }] })).status, "thesis-broken");
    assert.equal((await run({ total: 5, drivers: [], oldNews: { score: -3, total: 2 } })).status, "thesis-broken", "old bad news is no support for a call");
  });
  await test("a grade that crossed only because old news stopped counting is not a flip", async () => {
    const d = [{ key: "epsGrowth", score: 1 }], keys = ["epsGrowth"];
    assert.equal((await run({ total: -4, drivers: d, oldNews: { score: 2, total: -2 } }, { keys })).open, true);
    assert.equal((await run({ total: -6, drivers: d, oldNews: { score: 2, total: -4 } }, { keys })).status, "thesis-broken", "a real flip still closes it");
    for (const hold of [true, false]) {
      assert.equal((await run({ total: -4, drivers: d }, { keys, hold })).status, "thesis-broken");
      assert.equal((await run({ total: -4, drivers: d, oldNews: { score: 2, total: -2 } }, { keys, hold })).open, true);
    }
  });
  await test("the review after an event uses the same grade", async () => {
    const event = { kind: "macro", key: "macro:test", date: new Date(nowMs - 2 * 86400000).toISOString().slice(0, 10) };
    const d = [{ key: "epsGrowth", score: 1 }], keys = ["epsGrowth"];
    assert.equal((await run({ total: 3, drivers: d, oldNews: { score: 2, total: 5 } }, { keys, event })).open, true);
    assert.equal((await run({ total: 3, drivers: d }, { keys, event })).status, "event-review");
  });
} finally { await rm(storage, { recursive: true, force: true }); }

if (!process.exitCode) console.log(`news-vote smoke passed (${passed} tests)`);
