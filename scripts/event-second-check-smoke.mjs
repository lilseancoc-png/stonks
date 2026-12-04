#!/usr/bin/env node
// Event second check smoke (event desk build B, 2026-12-03). Offline: the
// model is a fake client, so no AI call and no network.
//   node scripts/event-second-check-smoke.mjs   (also run by event-labels-smoke)
// Covers lib/event-second-check.mjs (switch, quote check, picking events,
// the call and its parse, the answer-key gate, daily caps, lower-only
// applying, state) and the readers that act on a verdict (engine gate, long
// reading, review list, killerFor, grader context, Owner Settings).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  SECOND_CHECK_VERSION, SECOND_CHECK_LIMITS, secondCheckMode, eventsUsdCap, eventKey, quoteVerified, secondCheckCandidates,
  buildCheckMessage, parseVerdicts, checkBatch, applySecondCheck, applySecondChecks, answerKeyItems, scoreAnswerKey,
  secondCheckPass, secondCheckGate, readSecondCheckState, pruneSecondCheckState, secondCheckSummary, dayUse,
} from "../lib/event-second-check.mjs";
import { engineEvents, longEvents, reviewList, updateNewsEventLog } from "../lib/news-events.mjs";
import { killerFor } from "../lib/news-positions.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const here = dirname(fileURLToPath(import.meta.url));
const NOW = "2026-12-03T21:14:40.769Z";
const TODAY = "2026-12-03";
const key = JSON.parse(readFileSync(resolve(here, "../research/events/label-answer-key.json"), "utf8"));

// A fake client: `answer(items)` returns the verdict list for one call's items.
function fakeClient(answer, { usd = 0.01, fail = 0 } = {}) {
  const calls = [];
  let failures = fail;
  return {
    calls,
    async generateContent(req) {
      calls.push(req);
      if (failures > 0) { failures--; const e = new Error("Claude HTTP 529 (overloaded_error)"); e.status = 529; throw e; }
      const lines = String(req.contents).split("\n").slice(1).map((l) => JSON.parse(l));
      return { text: JSON.stringify({ items: answer(lines) }), usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, estimatedUsd: usd } };
    },
  };
}
const depsOf = (client, extra = {}) => {
  const used = [];
  return { used, client, recordAiUsage: (u) => used.push(u), classifyAiError: () => 0, aiModelForAttempt: (m) => m, ...extra };
};
const ev = (over = {}) => ({
  type: "guidance", title: "Acme cuts full-year revenue outlook after weak quarter", detail: "Acme lowered its 2026 revenue forecast to $4.1B from $4.6B.",
  surprise: -2, horizon: "quarters", confidence: "high", impact: "high", at: "2026-12-03T14:00:00Z", src: { kind: "news", tier: "wire", publisher: "Reuters" }, ...over,
});
// The answer key's truth, as a perfect checker would give it (quote = the
// first five words of the headline, so it is found).
const firstWords = (t, n = 5) => String(t).split(/\s+/).slice(0, n).join(" ");
const truthful = (byTitle) => (lines) => lines.map((l) => {
  const truth = byTitle.get(`${l.stock}|${l.type}|${l.headline}`);
  return { i: l.i, verdict: truth === "not-high" ? "low" : "high", reason: "per the rubric", quote: firstWords(l.headline) };
});
// Keyed by stock, type and headline: two answer-key events can share a
// headline (one article, two events).
const titleTruth = new Map(key.items.map((it) => [`${it.sym}|${it.type}|${it.title.length > 240 ? it.title.slice(0, 239) + "…" : it.title}`, it.truth]));

test("switch: on by default, record, off; the event desk's daily spend", () => {
  assert.equal(secondCheckMode({}), "on");
  assert.equal(secondCheckMode({ EVENTS_SECOND_CHECK: "on" }), "on");
  assert.equal(secondCheckMode({ EVENTS_SECOND_CHECK: "record" }), "record");
  for (const v of ["0", "false", "off", " OFF "]) assert.equal(secondCheckMode({ EVENTS_SECOND_CHECK: v }), "off", v);
  assert.equal(eventsUsdCap({}), 0.6);
  assert.equal(eventsUsdCap({ EVENTS_AI_USD_DAY: "0.25" }), 0.25);
  assert.equal(eventsUsdCap({ EVENTS_AI_USD_DAY: "0" }), 0);
  assert.equal(eventsUsdCap({ EVENTS_AI_USD_DAY: "" }), 0.6);
  assert.equal(eventsUsdCap({ EVENTS_AI_USD_DAY: "junk" }), 0.6);
});

test("quote check: word for word from the headline or detail, long enough", () => {
  const e = ev();
  assert.equal(quoteVerified("cuts full-year revenue outlook", e), true);
  assert.equal(quoteVerified("  Cuts Full-Year Revenue Outlook. ", e), true, "case, spaces and end punctuation");
  assert.equal(quoteVerified("“cuts full-year revenue outlook”", e), true, "curly quotes around it");
  assert.equal(quoteVerified("lowered its 2026 revenue forecast", e), true, "from the detail");
  assert.equal(quoteVerified("cuts revenue outlook", e), false, "words left out = paraphrase");
  assert.equal(quoteVerified("Acme slashes guidance", e), false, "not in the text");
  assert.equal(quoteVerified("Acme cuts", e), false, "too short");
  assert.equal(quoteVerified("", e), false);
  const curly = ev({ title: "Nike’s CEO isn’t leaving, company says" });
  assert.equal(quoteVerified("Nike's CEO isn't leaving", curly), true, "straight vs curly apostrophes");
});

test("picking events: high after the rules, not hard / macro / low confidence / off topic, inside the window, not yet checked, newest first", () => {
  const rows = [
    { sym: "A", ...ev({ at: "2026-12-01T14:00:00Z" }) },
    { sym: "B", ...ev({ impact: "medium" }) },
    { sym: "C", ...ev({ hard: "8-K 2.02" }) },
    { sym: "D", ...ev({ type: "macro" }) },
    { sym: "E", ...ev({ confidence: "low" }) },
    { sym: "F", ...ev({ offTopic: true }) },
    { sym: "G", ...ev({ horizon: "days", at: "2026-11-20T14:00:00Z" }) },
    { sym: "H", ...ev({ horizon: "quarters", at: "2026-11-20T14:00:00Z" }) },
    { sym: "I", ...ev({ horizon: "quarters", at: "2026-09-01T14:00:00Z" }) },
  ];
  const current = { A: [ev({ at: "2026-12-01T14:00:00Z" })], J: [ev({ at: "2026-12-03T20:00:00Z", title: "Jay Corp wins $2B Army contract" })] };
  const got = secondCheckCandidates({ current, rows, nowIso: NOW });
  assert.deepEqual(got.map((x) => x.sym), ["J", "A", "H"], "dedup A, newest first; G past 7 days; I past 63");
  const state = { verdicts: { [eventKey("J", current.J[0])]: { verdict: "high" } } };
  assert.deepEqual(secondCheckCandidates({ current, rows, nowIso: NOW, state }).map((x) => x.sym), ["A", "H"], "a checked event is not sent again");
});

test("the call: one message per batch, the analysis prompt and schema, usage booked, verdicts parsed and quotes checked", async () => {
  const items = [{ key: "a", sym: "ACME", e: ev() }, { key: "b", sym: "BETA", e: ev({ title: "Why Beta could fall 30% next year?", detail: null }) }];
  const client = fakeClient(() => [
    { i: 0, verdict: "high", reason: "a real guidance cut", quote: "cuts full-year revenue outlook" },
    { i: 1, verdict: "low", reason: "a question headline", quote: "Why Beta could fall 30%" },
    { i: 1, verdict: "medium", reason: "duplicate ignored", quote: "x" },
    { i: 7, verdict: "low", reason: "out of range", quote: "x" },
    { i: 0, verdict: "huge", reason: "bad verdict", quote: "x" },
  ]);
  const deps = depsOf(client);
  const r = await checkBatch(items, { deps, model: "claude-sonnet-5-5", names: { ACME: "Acme Corp" }, on: TODAY });
  assert.equal(client.calls.length, 1);
  const req = client.calls[0];
  assert.equal(req.model, "claude-sonnet-5-5");
  assert.ok(/second check/i.test(req.config.systemInstruction));
  assert.ok(req.config.responseSchema?.properties?.items);
  assert.equal(req.config.temperature, 0);
  assert.ok(req.contents.includes('"stock":"ACME (Acme Corp)"'));
  assert.equal(deps.used.length, 1);
  assert.equal(deps.used[0].callType, "event-second-check");
  assert.equal(r.usd, 0.01);
  assert.equal(r.verdicts.size, 2);
  assert.deepEqual({ ...r.verdicts.get(1), reason: undefined }, { verdict: "low", reason: undefined, quote: "Why Beta could fall 30%", verified: true, v: SECOND_CHECK_VERSION, model: "claude-sonnet-5-5", on: TODAY });
  assert.equal(r.verdicts.get(0).verdict, "high");
  // A passing API error is retried; a hard failure throws with the spend so far.
  const flaky = fakeClient(() => [{ i: 0, verdict: "high", reason: "r", quote: "cuts full-year revenue outlook" }], { fail: 1 });
  const r2 = await checkBatch(items.slice(0, 1), { deps: depsOf(flaky), model: "m" });
  assert.equal(flaky.calls.length, 2);
  assert.equal(r2.verdicts.size, 1);
  const dead = fakeClient(() => [], { fail: 9 });
  await assert.rejects(checkBatch(items, { deps: depsOf(dead), model: "m" }));
  assert.equal(dead.calls.length, SECOND_CHECK_LIMITS.maxAttempts);
});

test("applying: lowers only with a verified quote and an open gate; never raises; never a filing fact", () => {
  const e = ev();
  const low = { verdict: "low", reason: "opinion", quote: "q", verified: true };
  assert.equal(applySecondCheck(e, low, { apply: false }).impact, "high", "gate closed: recorded only");
  assert.equal(applySecondCheck(e, low, { apply: false }).secondCheck.applied, false);
  const out = applySecondCheck(e, low, { apply: true });
  assert.equal(out.impact, "low");
  assert.equal(out.secondCheck.applied, true);
  assert.ok(/^Second check: low/.test(out.why[0]));
  assert.equal(applySecondCheck(e, { ...low, verified: false }, { apply: true }).impact, "high", "quote not found: no change");
  assert.equal(applySecondCheck(e, { ...low, verdict: "high" }, { apply: true }).impact, "high");
  assert.equal(applySecondCheck({ ...e, impact: "medium" }, { ...low, verdict: "high" }, { apply: true }).impact, "medium", "never raises");
  assert.equal(applySecondCheck({ ...e, hard: "restatement" }, low, { apply: true }).impact, "high", "filing facts stay");
  assert.equal(applySecondCheck(e, { ...low, verdict: "medium" }, { apply: true }).impact, "medium");
  const state = { verdicts: { [eventKey("ACME", e)]: low } };
  assert.equal(applySecondChecks([e], state, { apply: true, sym: "ACME" })[0].impact, "low");
  assert.equal(applySecondChecks([{ ...e, sym: "ACME" }], state, { apply: true })[0].impact, "low", "rows carry sym");
  assert.equal(applySecondChecks([e], state, { apply: true, sym: "OTHER" })[0].impact, "high", "keyed by stock");
  // Audit 2026-12-04: only the model that passed the answer key lowers a label.
  const other = { ...low, model: "backup-model" };
  const keyed = applySecondCheck(e, other, { apply: true, model: "key-model" });
  assert.equal(keyed.impact, "high", "another model's verdict rides along only");
  assert.equal(keyed.secondCheck.otherModel, true);
  assert.equal(applySecondCheck(e, { ...low, model: "key-model" }, { apply: true, model: "key-model" }).impact, "low", "the key's own model applies");
  const st2 = { verdicts: { [eventKey("ACME", e)]: other }, eval: { v: SECOND_CHECK_VERSION, model: "key-model", passed: true } };
  assert.equal(applySecondChecks([e], st2, { apply: true, sym: "ACME" })[0].impact, "high", "the state's key model gates the readers");
});

test("answer key: a checker that follows the rubric passes; lowering one true high fails it", () => {
  const items = answerKeyItems(key);
  assert.equal(items.length, key.items.length);
  const perfect = new Map(items.map((it, i) => [i, { verdict: it.truth === "not-high" ? "low" : "high", verified: true }]));
  const sc = scoreAnswerKey(items, perfect);
  assert.equal(sc.score, 1);
  assert.equal(sc.passed, true);
  const hi = items.findIndex((it) => it.truth === "high");
  const bad = new Map(perfect); bad.set(hi, { verdict: "medium", verified: true });
  const sb = scoreAnswerKey(items, bad);
  assert.equal(sb.highsLowered, 1);
  assert.equal(sb.passed, false, "a true high lowered fails even at 97%");
  // Unverified lowers count as keeping high, so they score wrong on not-high items.
  const lazy = new Map(items.map((it, i) => [i, { verdict: "low", verified: false }]));
  const sl = scoreAnswerKey(items, lazy);
  assert.equal(sl.highsLowered, 0);
  assert.ok(sl.score < 0.2);
  assert.equal(sl.passed, false);
  const missing = new Map(perfect); missing.delete(0);
  assert.equal(scoreAnswerKey(items, missing).passed, false, "every item needs a verdict");
});

test("a bake: answer key first (two calls), then today's events; verdicts apply only after it passes", async () => {
  const current = { ACME: [ev()], BETA: [ev({ title: "Why Beta could fall 30% next year?", detail: null, type: "analyst" })] };
  const answer = (lines) => lines.map((l) => {
    if (titleTruth.has(`${l.stock}|${l.type}|${l.headline}`)) return truthful(titleTruth)([l])[0];
    if (/Why Beta/.test(l.headline)) return { i: l.i, verdict: "low", reason: "a question", quote: "Why Beta could fall 30%" };
    return { i: l.i, verdict: "high", reason: "real cut", quote: "cuts full-year revenue outlook" };
  });
  const client = fakeClient(answer, { usd: 0.02 });
  const deps = depsOf(client);
  const r = await secondCheckPass({ current, rows: [], nowIso: NOW, today: TODAY, prior: null, env: {}, deps, model: "claude-sonnet-5-5", answerKey: key });
  assert.equal(r.evalRan, true);
  assert.equal(client.calls.length, 3, "2 answer-key calls + 1 for today's events");
  assert.deepEqual(deps.used.map((u) => u.callType), ["event-second-check-key", "event-second-check-key", "event-second-check"]);
  assert.equal(r.state.eval.passed, true);
  assert.equal(r.checked, 2);
  assert.equal(r.lowered, 1);
  assert.equal(dayUse(r.state, TODAY).checked, 2);
  assert.ok(Math.abs(dayUse(r.state, TODAY).usd - 0.06) < 1e-9);
  const g = secondCheckGate(r.state, {});
  assert.equal(g.apply, true);
  assert.equal(secondCheckGate(r.state, { EVENTS_SECOND_CHECK: "record" }).apply, false, "record only never applies");
  const applied = applySecondChecks(current.BETA, r.state, { apply: g.apply, sym: "BETA" });
  assert.equal(applied[0].impact, "low");
  assert.equal(applySecondChecks(current.ACME, r.state, { apply: g.apply, sym: "ACME" })[0].impact, "high");
  // Next bake the same day: nothing new, no call, no answer-key rerun.
  const client2 = fakeClient(answer);
  const r2 = await secondCheckPass({ current, rows: [], nowIso: NOW, today: TODAY, prior: r.state, env: {}, deps: depsOf(client2), model: "m", answerKey: key });
  assert.equal(client2.calls.length, 0);
  assert.equal(r2.skipped, "nothing to check");
  // The summary the review list carries.
  const sum = secondCheckSummary(r.state, {}, TODAY);
  assert.equal(sum.applies, true);
  assert.equal(sum.answerKey.passed, true);
  assert.equal(sum.today.checked, 2);
});

test("a checker that fails the answer key only records", async () => {
  const lowerAll = (lines) => lines.map((l) => ({ i: l.i, verdict: "low", reason: "r", quote: firstWords(l.headline) }));
  const r = await secondCheckPass({ current: { ACME: [ev()] }, nowIso: NOW, today: TODAY, env: {}, deps: depsOf(fakeClient(lowerAll)), model: "m", answerKey: key });
  assert.equal(r.state.eval.passed, false);
  assert.ok(r.state.eval.highsLowered > 0);
  assert.equal(secondCheckGate(r.state, {}).apply, false);
  assert.equal(applySecondChecks([ev()], r.state, { apply: secondCheckGate(r.state, {}).apply, sym: "ACME" })[0].impact, "high");
  assert.equal(applySecondChecks([ev()], r.state, { apply: false, sym: "ACME" })[0].secondCheck.verdict, "low", "still shown");
});

test("caps: 40 events a day; the event desk's daily spend; a failed answer-key run is tried again", async () => {
  const many = {};
  for (let i = 0; i < 50; i++) many["S" + i] = [ev({ title: `Stock ${i} cuts full-year revenue outlook`, at: new Date(Date.parse(NOW) - i * 60000).toISOString() })];
  const keepAll = (lines) => lines.map((l) => ({ i: l.i, verdict: "high", reason: "r", quote: firstWords(l.headline) }));
  const c1 = fakeClient(keepAll, { usd: 0.001 });
  const r = await secondCheckPass({ current: many, nowIso: NOW, today: TODAY, env: {}, deps: depsOf(c1), model: "m", answerKey: null });
  assert.equal(r.checked, 40);
  assert.equal(c1.calls.length, 2, "20 per call");
  const c2 = fakeClient(keepAll);
  const r2 = await secondCheckPass({ current: many, nowIso: NOW, today: TODAY, prior: r.state, env: {}, deps: depsOf(c2), model: "m" });
  assert.equal(c2.calls.length, 0);
  assert.equal(r2.skipped, "daily cap");
  // Next day the rest go.
  const c3 = fakeClient(keepAll);
  const r3 = await secondCheckPass({ current: many, nowIso: "2026-12-04T15:00:00Z", today: "2026-12-04", prior: r2.state, env: {}, deps: depsOf(c3), model: "m" });
  assert.equal(r3.checked, 10);
  // Spend cap: a $0.30 call against a $0.25 cap stops after the first call.
  const pricey = fakeClient(keepAll, { usd: 0.3 });
  const r4 = await secondCheckPass({ current: many, nowIso: NOW, today: TODAY, env: { EVENTS_AI_USD_DAY: "0.25" }, deps: depsOf(pricey), model: "m" });
  assert.equal(pricey.calls.length, 1);
  assert.ok(/spend cap/.test(r4.skipped));
  const zero = fakeClient(keepAll);
  await secondCheckPass({ current: many, nowIso: NOW, today: TODAY, env: { EVENTS_AI_USD_DAY: "0" }, deps: depsOf(zero), model: "m", answerKey: key });
  assert.equal(zero.calls.length, 0, "$0 = no event desk AI, answer key included");
  // Off, or no key: nothing sent.
  const off = fakeClient(keepAll);
  assert.equal((await secondCheckPass({ current: many, nowIso: NOW, today: TODAY, env: { EVENTS_SECOND_CHECK: "0" }, deps: depsOf(off), model: "m" })).skipped, "off");
  assert.equal(off.calls.length, 0);
  assert.equal((await secondCheckPass({ current: many, nowIso: NOW, today: TODAY, env: {}, deps: null, model: "m" })).skipped, "no AI key");
  // A dead API: the pass returns the error, keeps prior verdicts, never throws.
  const dead = fakeClient(keepAll, { fail: 99 });
  const r5 = await secondCheckPass({ current: many, nowIso: NOW, today: TODAY, prior: r.state, env: {}, deps: depsOf(dead), model: "m", answerKey: key });
  assert.ok(r5.error);
  assert.equal(r5.state.eval, null, "answer key not marked as run");
  assert.equal(Object.keys(r5.state.verdicts).length, 40);
});

test("state: a new check version starts over; old verdicts and days drop after 70 days", () => {
  const raw = { v: "sc0", verdicts: { a: { on: TODAY } }, days: { [TODAY]: { checked: 3, usd: 0.1 } }, eval: { v: "sc0", passed: true } };
  const s = readSecondCheckState(raw);
  assert.deepEqual(s.verdicts, {});
  assert.equal(s.eval, null);
  assert.equal(dayUse(s, TODAY).usd, 0.1, "the day's spend carries");
  const p = pruneSecondCheckState({ v: SECOND_CHECK_VERSION, verdicts: { a: { on: "2026-09-20" }, b: { on: "2026-10-01" } }, days: { "2026-09-20": {}, "2026-10-01": {} }, eval: null }, TODAY);
  assert.deepEqual(Object.keys(p.verdicts), ["b"]);
  assert.deepEqual(Object.keys(p.days), ["2026-10-01"]);
  assert.equal(secondCheckGate(readSecondCheckState(null), {}).apply, false);
});

test("readers: a lowered event leaves the engine gate and the long reading; the review list shows the verdict; low never closes a trade", () => {
  const e = { sym: "ACME", ...ev({ at: "2026-12-02T14:00:00Z" }) };
  const longE = { sym: "ACME", ...ev({ at: "2026-11-20T14:00:00Z", title: "Acme loses Pentagon contract worth $1.2B" }) };
  const state = { verdicts: { [eventKey("ACME", e)]: { verdict: "medium", reason: "r", quote: "q", verified: true }, [eventKey("ACME", longE)]: { verdict: "low", reason: "r", quote: "q", verified: true } } };
  const before = engineEvents({ rows: [e], nowIso: NOW });
  assert.equal(before.ACME?.length, 1);
  const rows = applySecondChecks([e, longE], state, { apply: true });
  assert.equal(Object.keys(engineEvents({ rows, nowIso: NOW })).length, 0);
  assert.equal(Object.keys(longEvents({ rows: [longE], nowIso: NOW })).length, 1);
  assert.equal(Object.keys(longEvents({ rows, nowIso: NOW })).length, 0);
  const recorded = applySecondChecks([e], state, { apply: false });
  assert.equal(engineEvents({ rows: recorded, nowIso: NOW }).ACME.length, 1, "recorded only: the gate still reads it");
  const rl = reviewList({ rows: recorded, nowIso: NOW });
  assert.equal(rl.items[0].secondCheck.verdict, "medium");
  assert.equal(rl.items[0].secondCheck.applied, false);
  assert.equal(rl.items[0].secondCheck.from, undefined, "the review list leaves out the rules' copy");
  // The log stores what the rules said; the check is applied again on read.
  const lowered = applySecondChecks([ev()], { verdicts: { [eventKey("ACME", ev())]: { verdict: "low", reason: "r", quote: "q", verified: true } } }, { apply: true, sym: "ACME" })[0];
  assert.equal(lowered.impact, "low");
  const logged = updateNewsEventLog(null, { eventsBySym: { ACME: [lowered] }, builtAtIso: NOW, today: TODAY }).log.rows[0];
  assert.equal(logged.impact, "high");
  assert.ok(!(logged.why || []).some((w) => /^Second check/.test(w)));
  const trade = { long: true, option: true };
  const cut = { ...ev({ surprise: -1, novelty: "new" }), src: { kind: "news", tier: "wire" } };
  const move = { stock: -5, spy: 0 };
  assert.equal(killerFor(cut, trade, move), "guide-cut");
  assert.equal(killerFor({ ...cut, secondCheck: { verdict: "low", applied: true } }, trade, move), null);
  assert.equal(killerFor({ ...cut, secondCheck: { verdict: "medium", applied: true } }, trade, move), "guide-cut", "medium can still close");
  assert.equal(killerFor({ ...cut, secondCheck: { verdict: "low", applied: false } }, trade, move), "guide-cut", "recorded only");
});

test("message: compact JSON lines with the fields the rubric needs, no extra text", () => {
  const msg = buildCheckMessage([{ sym: "ACME", e: ev({ amountUsdM: 500, period: "FY2026", hits: "revenue", why: ["Guidance cut", "x"] }) }], { ACME: "Acme" });
  const line = JSON.parse(msg.split("\n")[1]);
  assert.equal(line.i, 0);
  assert.equal(line.amount_usd_m, 500);
  assert.equal(line.source, "news, wire, Reuters");
  assert.deepEqual(line.rules_said, ["Guidance cut", "x"]);
  const parsed = parseVerdicts({ items: [{ i: 0, verdict: "medium", reason: "small", quote: "cuts full-year revenue outlook" }] }, [{ e: ev() }]);
  assert.equal(parsed.get(0).verified, true);
});

test("an answer-key run that skips items is not recorded; the next bake tries again", async () => {
  const half = (lines) => lines.slice(0, 10).map((l) => ({ i: l.i, verdict: "high", reason: "r", quote: firstWords(l.headline) }));
  const r = await secondCheckPass({ current: {}, nowIso: NOW, today: TODAY, env: {}, deps: depsOf(fakeClient(half)), model: "m", answerKey: key });
  assert.equal(r.state.eval, null);
  assert.ok(/answered 20 of 40/.test(r.error), r.error);
  const c = fakeClient(truthful(titleTruth));
  const r2 = await secondCheckPass({ current: {}, nowIso: NOW, today: TODAY, prior: r.state, env: {}, deps: depsOf(c), model: "m", answerKey: key });
  assert.equal(c.calls.length, 2);
  assert.equal(r2.state.eval.passed, true);
});

test("Owner Settings: the second check is a three-way choice (on by default), the daily spend a number", () => {
  const sc = OWNER_SETTINGS.find((d) => d.key === "EVENTS_SECOND_CHECK");
  assert.ok(sc);
  assert.equal(sc.kind, "choice");
  assert.equal(sc.default, "on");
  assert.deepEqual(sc.options.map((o) => o[0]), ["on", "record", "off"]);
  assert.equal(sc.picks, true);
  const usd = OWNER_SETTINGS.find((d) => d.key === "EVENTS_AI_USD_DAY");
  assert.equal(usd.kind, "number");
  assert.equal(usd.default, 0.6);
});

for (const [name, fn] of tests) { await fn(); passed++; console.log(`ok - ${name}`); }
console.log(`event-second-check-smoke: ${passed} passed`);
