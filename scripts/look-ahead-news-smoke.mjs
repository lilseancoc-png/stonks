#!/usr/bin/env node
// Look-ahead fixes 1 and 4 (2026-12-22): what a filing really says, serious
// news, one count per story, and priced in against the stock's own group.
// Offline, no AI.  node scripts/look-ahead-news-smoke.mjs  (also run by
// news-pipeline-smoke). The NVIDIA case is the fixture: titles are shortened,
// the filings' words are paraphrased, prices are made up.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  applyFilingRead, applyFilingReads, accessionOf, seriousNews, relabelEvent, impactOf, assignStories, onePerStory, reviewList, engineEvents, longEvents, storyEventsFor,
  pricedCheck, pricedMoveText, filingHardEvents, eventLabelsV3On, EVENT_LABELS_VERSION, eventInputsBlock, eventInputsKey, cleanNewsEvents,
} from "../lib/news-events.mjs";
import { makeStoryMoves, storyMovesOn, MARKET_ONLY_TYPES } from "../lib/story-move.mjs";
import { newsGraderLines } from "../lib/grader-context.mjs";
import { eventBlock, engineSpecs } from "../lib/engines/config.mjs";
import { inputNotes } from "../lib/engines/index.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const NOW = "2026-12-11T21:00:00Z";
const link = (acc) => `https://www.sec.gov/Archives/edgar/data/1045810/${acc.replace(/-/g, "")}/x.htm`;
const filing = (acc, at, items, over = {}) => ({ type: "management", surprise: -2, horizon: "quarters", confidence: "high", novelty: "new", title: `NVIDIA 8-K ${acc}`, detail: "Huang resigns as CEO", hits: "none", at, src: { kind: "filing", tier: "official", publisher: "SEC EDGAR", items, link: link(acc) }, ...over });
const news = (type, title, at, over = {}) => ({ type, surprise: -1, horizon: "quarters", confidence: "high", novelty: "new", title, detail: null, hits: "none", at, src: { kind: "news", tier: "wire", publisher: "Reuters" }, ...over });

test("a pay filing is never a resignation, and a reinstatement is never an exit", () => {
  const pay = applyFilingRead(filing("0001045810-26-000100", "2026-12-09T21:10:00Z", ["5.02"]), "pay");
  assert.equal(pay.surprise, 0);
  assert.match(pay.detail, /pay only/i);
  assert.equal(pay.readSaid.surprise, -2, "what the read said is kept");
  assert.notEqual(relabelEvent(pay).impact, "high");
  const back = applyFilingRead(filing("0001045810-26-000090", "2026-11-23T21:10:00Z", ["5.02"]), "reinstate");
  assert.equal(back.surprise, 0);
  assert.match(back.detail, /reinstated/);
  // A real exit, an unclear filing and another item stay as read.
  for (const k of ["depart", "change", "unclear", null]) assert.equal(applyFilingRead(filing("0001045810-26-000080", "2026-11-12T21:10:00Z", ["5.02"]), k).surprise, -2, String(k));
  assert.equal(applyFilingRead(filing("0001045810-26-000080", "2026-11-12T21:10:00Z", ["2.02"]), "pay").surprise, -2, "not a 5.02 filing");
  // The read got it right: nothing to correct.
  const right = filing("0001045810-26-000090", "2026-11-23T21:10:00Z", ["5.02"], { surprise: 1, detail: "Huang reinstated as CEO" });
  assert.equal(applyFilingRead(right, "reinstate"), right);
});

test("stored rows are corrected by accession, and only filing rows", () => {
  const rows = [{ sym: "NVDA", ...filing("0001045810-26-000100", "2026-12-09T21:10:00Z", ["5.02"]) }, { sym: "NVDA", ...news("management", "Huang resigns", "2026-11-12T21:10:00Z") }];
  assert.equal(accessionOf(rows[0]), "0001045810-26-000100");
  const out = applyFilingReads(rows, (acc, sym) => (sym === "NVDA" && acc === "0001045810-26-000100" ? "pay" : null));
  assert.equal(out[0].surprise, 0);
  assert.equal(out[1], rows[1]);
  assert.equal(rows[0].surprise, -2, "the stored row is not changed");
});

test("the read's input carries the filing's sentence and re-reads only on a new read", () => {
  const f = { title: "NVIDIA: Executive pay only (Item 5.02)", publishedAt: "2026-12-09T21:10:00Z", accession: "a-1", items: ["5.02"] };
  const lead = { kind: "pay", line: "The board approved retention awards." };
  assert.match(eventInputsBlock({ filings: [{ ...f, leadership: lead }] }), /The filing says: "The board approved retention awards\."/);
  assert.notEqual(eventInputsKey({ filings: [f] }), eventInputsKey({ filings: [{ ...f, leadership: lead }] }));
  const { events } = cleanNewsEvents([{ type: "management", surprise: -2, horizon: "quarters", confidence: "high", source: f.title, detail: "CEO resigns" }], { filings: [{ ...f, leadership: lead }], builtAtIso: NOW });
  if (events.length) assert.equal(events[0].surprise, 0, "the fresh read is corrected too");
});

test("serious news: charges, a late filing and could-be-material read high; the rest does not", () => {
  const hi = [
    news("legal", "DOJ charges Nvidia chief Jensen Huang over export licences", NOW),
    news("legal", "Nvidia CEO indicted", NOW),
    news("legal", "Nvidia tells SEC its 10-Q will be late", NOW),
    news("regulatory", "Nvidia says losses could be material", NOW),
    news("legal", "Supermicro delays annual report", NOW),
  ];
  for (const e of hi) { assert.ok(seriousNews(e), e.title); const im = impactOf({ ...e, confidence: "medium", horizon: "days" }); assert.equal(im.level, "high", e.title); assert.equal(im.review, true); }
  const no = [
    news("legal", "Judge dismisses criminal charges against Nvidia executive", NOW),
    news("legal", "Former employee charged with stealing Nvidia chip designs", NOW),
    news("legal", "Nvidia says the outcome will not be material", NOW),
    news("product", "Nvidia charged ahead with a new chip", NOW, { surprise: 1 }),
    news("legal", "Nvidia settles patent suit", NOW),
  ];
  for (const e of no) assert.equal(seriousNews(e), null, e.title);
  assert.equal(impactOf({ ...hi[0], confidence: "low" }).level, "medium", "never on a low-confidence read");
  assert.equal(impactOf(hi[0], null, { v3: false }).why.some((w) => /Criminal/.test(w)), false, "switch off");
});

test("a late-filing notice is a hard legal event at -1", () => {
  const [e] = filingHardEvents([{ title: "NVIDIA tells the SEC its 10-Q will be late (Form NT 10-Q)", publishedAt: "2026-12-04T22:00:00Z", eventClass: "late-filing", items: [] }], { builtAtIso: NOW });
  assert.equal(e.hard, "late-filing"); assert.equal(e.type, "legal"); assert.equal(e.surprise, -1); assert.equal(e.impact, "high"); assert.equal(e.review, true);
});

const call = (type, detail, over = {}) => ({ type, surprise: -1, horizon: "quarters", confidence: "high", novelty: "new", title: "Earnings call Q3 2027", detail, hits: "none", at: "2026-11-17T12:00:00Z", src: { kind: "call", tier: "official", publisher: "Company call" }, ...over });
test("one call, one filing, one article: one story", () => {
  const list = assignStories([
    call("guidance", "Q4 sales guide cut"), call("legal", "DOJ probe"), call("regulatory", "China rules"),
    news("earnings", "Nvidia tops Q3 estimates", "2026-11-18T01:00:00Z"),
    filing("0001045810-26-000080", "2026-11-12T21:10:00Z", ["5.02"]), news("management", "Jensen Huang resigns from Nvidia", "2026-11-12T22:00:00Z"),
    news("legal", "Export charges filed against Nvidia chief executive", "2026-12-01T14:00:00Z"), news("legal", "Nvidia chief executive faces export charges filed by prosecutors", "2026-12-02T14:00:00Z"),
    news("legal", "Nvidia sued by shareholders over disclosures", "2026-12-02T15:00:00Z"),
  ]);
  const s = list.map((e) => e.story);
  assert.equal(new Set(s.slice(0, 4)).size, 1, "the call and its earnings headline");
  assert.equal(s[4], s[5], "the filing and the headline about it");
  assert.equal(s[6], s[7], "two outlets on the charges");
  assert.notEqual(s[7], s[8], "a different suit");
  assert.equal(list[7].firstAt, "2026-12-01T14:00:00.000Z", "dated from the first report");
  assert.equal(onePerStory(list).length, 4);
});

test("review list, engine gate and grader count a story once", () => {
  const cur = { NVDA: [
    news("legal", "Export charges filed against Nvidia chief executive", "2026-12-09T14:00:00Z", { impact: "high", review: true }),
    news("legal", "Nvidia chief executive faces export charges filed by prosecutors", "2026-12-10T14:00:00Z", { impact: "high", review: true }),
  ] };
  const rv = reviewList({ current: cur, nowIso: NOW, stories: true });
  assert.equal(rv.count, 1); assert.equal(rv.items[0].also.length, 1); assert.equal(rv.bySym.NVDA.length, 1);
  assert.equal(reviewList({ current: cur, nowIso: NOW, stories: false }).count, 2);
  assert.equal(engineEvents({ current: cur, nowIso: NOW, stories: true }).NVDA.length, 1);
  assert.equal(engineEvents({ current: cur, nowIso: NOW, stories: false }).NVDA.length, 2);
  // The first report can be a logged row the fresh read no longer has.
  const told = storyEventsFor("NVDA", cur.NVDA.slice(1), [{ sym: "NVDA", ...cur.NVDA[0] }], { stories: true });
  assert.equal(told.length, 1); assert.equal(told[0].firstAt, "2026-12-09T14:00:00.000Z");
  assert.ok(Array.isArray(longEvents({ rows: [], nowIso: NOW }).NVDA || []));
});

// --- the move ------------------------------------------------------------------
const days = []; for (let t = Date.parse("2026-01-05T00:00:00Z"); t <= Date.parse("2026-12-11T00:00:00Z"); t += 86400000) { const d = new Date(t); if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10)); }
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const mkt = days.map(() => rnd() * 1.6), grp = days.map(() => rnd() * 2), own = days.map(() => rnd() * 2);
const k = days.indexOf("2026-12-09");
for (let i = k; i < days.length; i++) own[i] = 0; // no noise of its own once the story breaks
const chain = (rets, spot = null) => { let c = 100; const bars = days.map((t, i) => ({ t, c: (c *= 1 + rets[i] / 100) })); return { _bars: bars, spot: spot ?? bars[bars.length - 1].c }; };
const build = (jump) => {
  const spy = chain(mkt), smh = chain(mkt.map((m, i) => 1.2 * m + grp[i] + (i === k ? jump.group : 0)));
  const nv = chain(mkt.map((m, i) => 1.5 * m + 1.1 * grp[i] + own[i] + (i === k ? 1.1 * jump.group + jump.own : 0)));
  return { SPY: spy, SMH: smh, NVDA: nv };
};
const movesOf = (data, over = {}) => makeStoryMoves({ dataOf: (s) => data[s], spy: data.SPY, groupOf: () => ({ label: "Semis", etf: "SMH", members: [] }), env: {}, ...over });
const ev = { type: "product", surprise: 1, title: "Nvidia wins order", at: "2026-12-09T15:00:00Z" };

test("the group's move is not the stock's own news", () => {
  const m = movesOf(build({ group: 8, own: 0 }))("NVDA", ev);
  assert.ok(m, "a move"); assert.equal(m.vs, "SMH"); assert.equal(m.base, "2026-12-08");
  assert.ok(m.stock > 6, `the stock rose with its group: ${m.stock}`);
  assert.ok(Math.abs(m.own) < 1, `its own part is small: ${m.own}`);
  assert.notEqual(pricedCheck(ev, m).state, "yes");
  const o = movesOf(build({ group: 0, own: 8 }))("NVDA", ev);
  assert.ok(o.own > 5, `its own news shows: ${o.own}`);
  assert.equal(pricedCheck(ev, o).state, "yes");
  assert.equal(pricedCheck({ ...ev, surprise: -1 }, o).state, "against");
});

test("a government story is read after the market only", () => {
  assert.ok(MARKET_ONLY_TYPES.has("regulatory"));
  const m = movesOf(build({ group: -8, own: 0 }))("NVDA", { ...ev, type: "regulatory", surprise: -1 });
  assert.equal(m.vs, "the market"); assert.ok(m.own < -5, String(m.own));
  assert.equal(pricedCheck({ ...ev, type: "regulatory", surprise: -1 }, m).state, "yes");
});

test("a story starts at its first report; a call after the close at that day's close", () => {
  const data = build({ group: 0, own: 8 });
  const late = movesOf(data)("NVDA", { ...ev, at: "2026-12-11T15:00:00Z", firstAt: "2026-12-09T15:00:00Z" });
  assert.equal(late.base, "2026-12-08");
  const callEv = { type: "earnings", surprise: 1, title: "Earnings call", at: "2026-12-08T12:00:00Z", src: { kind: "call" } };
  assert.equal(movesOf(data, { sessionOf: () => "PM" })("NVDA", callEv).base, "2026-12-08");
  assert.equal(movesOf(data, { sessionOf: () => "AM" })("NVDA", callEv).base, "2026-12-07");
  // Stamped after the close (the news thread's change): the same base.
  assert.equal(movesOf(data)("NVDA", { ...callEv, at: "2026-12-08T21:05:00Z" }).base, "2026-12-08");
});

test("time does not price a story in: the bar grows, a held reaction counts", () => {
  const near = pricedCheck({ surprise: 1 }, { stock: 3, spy: 0, own: 3, react: 1, sessions: 40, ownVol: 2, vs: "SMH" });
  assert.equal(near.state, "partly", "a 3-point drift over 40 sessions is not a full reaction");
  assert.ok(near.needPct > 8);
  assert.equal(pricedCheck({ surprise: 1 }, { stock: 3, spy: 0, own: 1.5, react: 2.5, sessions: 10, ownVol: 2, vs: "SMH" }).state, "yes", "made in two sessions and mostly held");
  assert.equal(pricedCheck({ surprise: 1 }, { stock: 3, spy: 1 }, 2).ownPct, undefined, "no split: the old rule");
});

test("switches and words", () => {
  assert.equal(EVENT_LABELS_VERSION, "el3");
  assert.equal(eventLabelsV3On({}), true); assert.equal(eventLabelsV3On({ EVENT_LABELS_V3: "0" }), false); assert.equal(eventLabelsV3On({ EVENT_LABELS_V2: "0" }), false);
  assert.equal(storyMovesOn({ EVENT_PRICED_GROUP: "off" }), false);
  const off = movesOf(build({ group: 8, own: 0 }), { env: { EVENT_PRICED_GROUP: "0" } })("NVDA", ev);
  assert.equal(off.own, undefined);
  assert.equal(pricedMoveText({ ownPct: -3.2, vs: "SMH" }), "-3.2% against SMH");
  assert.equal(pricedMoveText({ ownPct: 1, vs: "the market" }), "+1.0% after the market");
  const whole = pricedCheck({ surprise: 1 }, { stock: 8.4, spy: 0.2, group: 8, own: 0.4, react: 0.4, sessions: 1, ownVol: 2, vs: "SMH" });
  assert.equal(whole.state, "no");
  assert.equal(pricedMoveText(whole), "+0.4% against SMH, which moved +8.0%", "a story that moved the whole group says so");
  assert.equal(pricedCheck({ surprise: 1 }, { stock: 1, spy: 0, group: 0.5, own: 0.5, sessions: 1, ownVol: 2, vs: "SMH" }).groupPct, undefined);
  assert.equal(pricedMoveText({ afterSpyPct: 1 }), "+1.0% after SPY");
});

test("the grader line and the engine gate say what was taken off", () => {
  const e = { ...news("legal", "Nvidia chief executive charged over exports", "2026-12-10T14:00:00Z"), impact: "high", firstAt: "2026-12-01T14:00:00Z" };
  const L = newsGraderLines({ sym: "NVDA" }, "call", { events: [e], moveOf: () => ({ stock: -3, spy: 1, own: -0.4, react: -0.4, sessions: 2, ownVol: 2, vs: "SMH" }), volPct: 2, nowMs: Date.parse(NOW) });
  assert.match(L[0], /-0\.4% against SMH since the story broke 2026-12-01/);
  assert.doesNotMatch(L[0], /1\.5 daily moves/);
  assert.equal(L.length, 2, "a call against unpriced bad news is asked about");
  assert.match(eventBlock([{ type: "legal", surprise: -2, label: "Legal", title: "Charged", priced: "no", ownPct: -0.4, vs: "SMH", at: NOW }], "long"), /stock -0\.4% against SMH since blocks new longs/);
  assert.match(eventBlock([{ type: "legal", surprise: -2, label: "Legal", title: "Charged", priced: "no", afterSpyPct: -1, at: NOW }], "long"), /-1% after SPY since/);
});

test("the engines' change list gets one dated line, once, and again when the switch changes", () => {
  const state = {}, specs = engineSpecs();
  const first = inputNotes(state, specs, {});
  assert.deepEqual(first.map((c) => c.engine).sort(), Object.entries(specs).filter(([, x]) => !x.core && x.eventGate !== false).map(([id]) => id).sort());
  assert.ok(first.length >= 7 && first.every((c) => c.kind === "input" && /after the market and its group/.test(c.text)));
  assert.deepEqual(inputNotes(state, specs, {}), [], "logged once");
  assert.match(inputNotes(state, specs, { EVENT_PRICED_GROUP: "0" })[0].text, /back to judging/);
  assert.deepEqual(inputNotes({}, specs, { EVENT_PRICED_GROUP: "0" }), [], "never on: nothing to say");
});

// The grader reads "priced in" against the group, so new trades carry a tag.
await (async () => {
  const { PICKS_GRADER_CONTEXT_VERSION } = await import("../lib/top-picks-config.mjs");
  assert.match(PICKS_GRADER_CONTEXT_VERSION, /^2027-01-06-full:.*\bgroup,gaps(,nofunds)?$/);
  const app = await readFile(new URL("./render/app-js.mjs", import.meta.url), "utf8");
  assert.ok(app.includes(`'${PICKS_GRADER_CONTEXT_VERSION}': {`), "the Track Record has a note for this exact stamp");
  passed++;
})();

console.log(`look-ahead-news-smoke: ${passed} passed`);
