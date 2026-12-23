// Company storylines (2026-12-22, lib/news-storylines.mjs, the Open picks
// section and the MCP tool): node scripts/news-storylines-smoke.mjs   (also
// run by news-pipeline-smoke). No network, no AI.
import assert from "node:assert/strict";
import {
  storylineItems, threadSeverity, threadStatus, settlesMatter, buildStoryline, buildStorylines, readCandidates, readItems, storylineMessage, checkStorylineAnswer, applyRead,
  storylineReadPass, storylineDayUse, updateStorylineLog, measureStorylines, engineStorylines, readStorylines, storylineCounts, newsStorylinesOn, newsStorylinesAiOn,
  STORYLINE_AI, STORYLINE_PASS, STORYLINE_SCHEMA, STORYLINE_PROMPT, STORYLINE_RULES, STORYLINES_KEY,
} from "../lib/news-storylines.mjs";
import { memoryRow } from "../lib/news-story-memory.mjs";
import { storylineTools } from "../lib/mcp/storyline-tools.mjs";
import { storylinesClient, storylinesSection } from "./render/storylines-client.mjs";
import { AI_CALL_TYPE_LABELS } from "../lib/running-costs.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";

let passed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err.stack || err}`); process.exitCode = 1; } };
const today = "2026-12-16", nowMs = Date.parse(today + "T15:00:00Z"), at = (d) => new Date(nowMs - d * 86400000).toISOString();
const S = (d, h, s = "") => memoryRow({ id: h, h, s, body: "", t: at(d), src: "fiscal.ai" });
const E = (d, type, title, o = {}) => ({ sym: "NVDA", type, title, detail: title, impact: "high", surprise: -2, confidence: "high", at: at(d), src: { publisher: "Reuters", kind: "headline", tier: "wire" }, ...o });
const NVDA = [
  S(36, "Nvidia CEO Jensen Huang resigns amid export probe", "The board named an interim CEO."),
  S(23, "Nvidia reinstates Jensen Huang as CEO after board review"),
  S(14, "Nvidia delays 10-Q filing as audit committee reviews export sales"),
  S(5, "Commerce Department widens probe into Nvidia chip exports to China"),
  S(3, "Nvidia halts some China shipments after export curbs"),
  S(1, "Nvidia suspends China shipments; analyst sees up to 20% of revenue at risk", "DA Davidson's Gil Luria said up to 20% of revenue could be at risk, while the company put it near 1%. A hearing is set for January 14, 2027."),
];
const LOG = [E(4, "legal", "DOJ charges three over smuggled Nvidia chips")];
const build = (o = {}) => buildStorylines({ symbols: ["NVDA", "AAPL"], rows: LOG, memory: { NVDA, AAPL: [S(1, "Apple launches a new iPad")].filter(Boolean) }, names: { NVDA: "NVIDIA" }, nowMs, ...o });

await ok("the NVDA case: one storyline, joined across days, escalating and major", () => {
  const { lines, items } = build(); const l = lines.NVDA;
  assert.ok(l && !lines.AAPL, "a quiet name has none"); assert.equal(l.status, "escalating"); assert.equal(l.severity, 3); assert.equal(l.dir, -1);
  const by = Object.fromEntries(l.threads.map((t) => [t.subject, t]));
  assert.equal(by.probe.status, "escalating", "a charge on a probe already running"); assert.equal(by.export.status, "developing", "first seen days ago"); assert.equal(by.export.severity, 3); assert.ok(by.accounting); assert.equal(by.leadership?.status ?? "settled", "settled", "the CEO is back: settled or gone");
  assert.equal(l.name, "NVIDIA"); assert.ok(l.keys.length >= 5 && items.NVDA.length >= l.keys.length);
  assert.equal(new Set(items.NVDA.map((x) => `${x.subject}|${x.title}`)).size, items.NVDA.length, "one row per story and subject");
});

await ok("rules: severity, settled, quiet and developing", () => {
  const it = (d, o = {}) => ({ kind: "event", subject: "probe", at: at(d), title: "t" + d, impact: "medium", surprise: -1, ...o });
  assert.equal(threadSeverity([it(1)], "probe"), 1); assert.equal(threadSeverity([it(1), it(3), it(5)], "probe"), 2); assert.equal(threadSeverity([it(1, { impact: "high" })], "probe"), 2);
  assert.equal(threadSeverity([it(1, { hard: true })], "probe"), 3); assert.equal(threadSeverity([it(1, { impact: "high", surprise: -2 })], "probe"), 3);
  assert.equal(threadStatus([it(STORYLINE_RULES.quietDays + 1)], "probe", { nowMs }).status, "settled"); assert.equal(threadStatus([it(1)], "probe", { nowMs }).status, "developing", "first news is not an escalation");
  assert.equal(threadStatus([it(1, { impact: "high" }), it(9)], "probe", { nowMs }).status, "escalating");
  const end = it(1, { title: "Regulator closes probe", settles: true, surprise: 1 });
  assert.equal(threadStatus([end, it(9)], "probe", { nowMs }).status, "settled"); assert.notEqual(threadStatus([it(0.2, { impact: "high" }), end, it(9)], "probe", { nowMs }).status, "settled", "new bad news reopens it");
  for (const t of ["Nvidia settles patent suit", "SEC drops probe into Nvidia", "Judge dismisses case against Nvidia", "Nvidia completes acquisition of Arm", "Adobe and Figma terminate their merger", "SEC ends investigation into Coinbase", "FTC closes antitrust probe of Microsoft", "Court throws out lawsuit against Meta", "Judge approves Google settlement in privacy case", "Boeing closes $5 billion Spirit deal"]) assert.ok(settlesMatter(t), t);
  for (const t of ["Nvidia seeks to dismiss the case", "Nvidia may settle with the SEC", "Regulators could close the probe", "Judge refuses to dismiss case", "Shares closed lower after merger vote", "AMD drops as case against it proceeds", "Company ended talks as investigation widened", "Oil settles at $62", "Boeing to complete Spirit acquisition in January", "DOJ considers dropping case against Boeing"]) assert.ok(!settlesMatter(t), t);
});

await ok("items: superseded, off topic, opinion and low-confidence rows never count", () => {
  const rows = [E(1, "legal", "Nvidia sued over chips", { superseded: { at: at(0) } }), E(1, "legal", "Nvidia sued again", { offTopic: true }), E(1, "legal", "Nvidia sued thrice", { confidence: "low" }), E(1, "analyst", "Nvidia cut to sell"), E(1, "legal", "Nvidia sued by ex-staff")];
  assert.deepEqual([...new Set(storylineItems({ sym: "NVDA", rows, nowMs }).map((x) => x.title))], ["Nvidia sued by ex-staff"]);
  assert.equal(buildStoryline({ sym: "NVDA", items: [], nowMs }), null);
});

const answer = (o = {}) => ({ summary: "China shipments are halted; up to 20% of revenue may be at risk.", status: "escalating", severity: 3, statusItem: 1, statusQuote: "Nvidia suspends China shipments",
  numbers: [{ what: "revenue at risk", who: "Gil Luria, DA Davidson", value: "20%", item: 1, quote: "up to 20% of revenue could be at risk" }, { what: "revenue at risk", who: "the company", value: "1%", item: 1, quote: "the company put it near 1%" }],
  next: [{ date: "2027-01-14", what: "Hearing", item: 1, quote: "A hearing is set for January 14, 2027" }], ...o });
await ok("the model's answer: figures and dates only with a real quote that holds them", () => {
  const { lines, items } = build(); const l = lines.NVDA, list = readItems(l, items.NVDA);
  assert.match(list[0].title, /suspends China/); assert.ok(list.length <= STORYLINE_AI.items); assert.equal(new Set(list.map((x) => x.title)).size, list.length);
  const msg = storylineMessage(l, list, { today }); assert.match(msg, /1\. \[2026-12-15\]/); assert.match(msg, /Gil Luria/);
  const good = checkStorylineAnswer(answer(), list, l, { today }); assert.equal(good.dropped, 0); assert.equal(good.numbers.length, 2); assert.deepEqual(good.next.map((x) => x.date), ["2027-01-14"]); assert.equal(good.status, "escalating");
  const bad = checkStorylineAnswer(answer({ summary: "Up to 35% is at risk.", statusQuote: "Nvidia is in deep trouble now", numbers: [{ what: "x", who: "y", value: "9.5%", item: 1, quote: "up to 20% of revenue could be at risk" }, { what: "x", who: "y", value: "20%", item: 1, quote: "20% of all sales are gone" }, { what: "x", who: "y", value: "20%", item: 99, quote: "up to 20% of revenue could be at risk" }], next: [{ date: "2027-01-15", what: "Hearing", item: 1, quote: "A hearing is set for January 14, 2027" }, { date: "2026-01-14", what: "Hearing", item: 1, quote: "A hearing is set for January 14, 2027" }] }), list, l, { today });
  assert.equal(bad.numbers.length, 0); assert.equal(bad.next.length, 0); assert.equal(bad.summary, null); assert.equal(bad.status, undefined); assert.equal(bad.severity, undefined);
  assert.equal(checkStorylineAnswer(answer({ severity: 1 }), list, l, { today }).severity, 2, "one step at most from the rules");
});

await ok("a read ages out, and never overrides newer bad news", () => {
  const { lines, items } = build(); const l = lines.NVDA, list = readItems(l, items.NVDA);
  const settled = { ...l, read: checkStorylineAnswer(answer({ status: "settled", statusItem: list.length, statusQuote: "Nvidia CEO Jensen Huang resigns" }), list, l, { today }) };
  assert.equal(applyRead(settled, { today, nowMs }).status, "escalating", "bad news came after the item it quotes");
  const calm = { ...l, read: checkStorylineAnswer(answer({ status: "developing" }), list, l, { today }) };
  assert.equal(applyRead(calm, { today, nowMs }).status, "developing"); assert.equal(applyRead(calm, { today, nowMs }).by, "read");
  assert.equal(applyRead(calm, { today: "2026-12-26", nowMs }).status, "escalating", "after four days the rules decide again");
  assert.equal(applyRead(l, { today, nowMs }).status, l.rule.status);
});

const deps = (o = {}) => { const d = { calls: 0, used: [], client: { async generateContent(req) { d.calls++; d.req = req; if (o.fail) throw new Error("boom"); return { text: JSON.stringify(answer()), usageMetadata: { estimatedUsd: o.usd ?? 0.03 } }; } }, recordAiUsage: (u) => d.used.push(u) }; return d; };
await ok("the model pass: serious and new only, three a day, a spend cap, once a name a day", async () => {
  const b = build(); const itemsOf = (s) => b.items[s] || b.items.NVDA; const env = {};
  const five = Object.fromEntries(["A", "B", "C", "D", "E"].map((s) => [s, { ...b.lines.NVDA, sym: s }]));
  const d = deps(); const r = await storylineReadPass({ state: null, lines: five, itemsOf, today, env, deps: d, model: "m", held: new Set(["E"]) });
  assert.equal(r.calls, STORYLINE_AI.perDay); assert.equal(Object.keys(r.reads).length, 3); assert.ok(r.reads.E, "a held name goes first"); assert.equal(r.skipped, "daily cap"); assert.ok(d.used.every((u) => u.callType === "storyline-read"));
  assert.ok(d.req.config.systemInstruction === STORYLINE_PROMPT && d.req.config.responseSchema === STORYLINE_SCHEMA);
  const spent = { days: { [today]: { calls: 3, usd: 0.1 } } }; assert.equal((await storylineReadPass({ state: spent, lines: five, itemsOf, today, env, deps: deps(), model: "m" })).calls, 0); assert.deepEqual(storylineDayUse(spent, today), { calls: 3, usd: 0.1 });
  assert.equal((await storylineReadPass({ state: null, lines: five, itemsOf, today, env, deps: deps({ usd: STORYLINE_AI.usdDay }), model: "m" })).calls, 1, "the spend cap stops the second call");
  const read = { ...b.lines.NVDA, read: r.reads.A }; assert.deepEqual(readCandidates({ NVDA: read }, { today }), []); assert.deepEqual(readCandidates({ NVDA: read }, { today: "2026-12-17" }), [], "nothing new since");
  assert.deepEqual(readCandidates({ NVDA: { ...b.lines.NVDA, rule: { ...b.lines.NVDA.rule, severity: 1 } } }, { today }), []);
  assert.equal((await storylineReadPass({ state: null, lines: five, itemsOf, today, env: { NEWS_STORYLINES_AI: "0" }, deps: deps(), model: "m" })).skipped, "off"); assert.equal((await storylineReadPass({ state: null, lines: five, itemsOf, today, env, deps: null, model: "m" })).skipped, "no AI key");
  const broke = deps({ fail: true }); const e = await storylineReadPass({ state: null, lines: five, itemsOf, today, env, deps: broke, model: "m" }); assert.equal(e.error, "boom"); assert.equal(broke.calls, 1, "a hard failure ends the pass");
});

await ok("the log: a row when a story turns, once in two weeks, measured after the market and the sector", () => {
  const { lines } = build(); const args = { lines, today, nowIso: at(0) };
  const a = updateStorylineLog({ rows: [] }, args); assert.equal(a.added, 1); assert.equal(a.log.rows[0].status, "escalating");
  assert.equal(updateStorylineLog(a.log, { ...args, priorLines: lines }).added, 0); assert.equal(updateStorylineLog(a.log, { ...args, priorLines: { NVDA: { status: "developing" } } }).added, 0, "not twice in two weeks");
  assert.equal(updateStorylineLog({ rows: [] }, { ...args, lines: { NVDA: { ...lines.NVDA, status: "settled" } } }).added, 0, "first seen settled is history");
  const row = (i, res) => ({ id: "r" + i, sym: "X", seen: "2026-10-01", status: "escalating", severity: 3, dir: -1, m: { [STORYLINE_PASS.horizon]: { raw: res, res } } });
  assert.equal(measureStorylines({ rows: [] }).status, "waiting"); assert.equal(measureStorylines({ rows: [row(1, -2)] }).status, "collecting");
  // Judged once, when the escalations span 126 trading days (the one pass rule).
  const days = Array.from({ length: 200 }, (_, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10)), rowsTo = (n, res) => Array.from({ length: n }, (_, i) => ({ ...row(i, res(i)), seen: days[i] }));
  const good = (i) => (i % 2 ? -3 : -1), book = {}, on = (n, res, o = {}) => measureStorylines({ rows: rowsTo(n, res) }, { spyDates: days, verdicts: book, judge: true, today: days[n + 10], ...o });
  assert.equal(on(125, good).status, "watch"); assert.deepEqual(book, {}, "125 days are not 126"); assert.equal(on(126, good, { judge: false }).status, "watch"); assert.equal(on(126, good, { spyDates: null }).status, "watch"); assert.deepEqual(book, {});
  assert.equal(on(126, good).status, "pass"); assert.equal(book.storylines[0].on, days[136]); assert.equal(on(180, (i) => (i < 126 ? good(i) : 9)).status, "pass", "the verdict stands");
  const lost = {}, half = (i) => (i < 63 ? -3 : 1); assert.equal(on(126, half, { verdicts: lost }).status, "fail"); const later = on(180, (i) => (i <= 136 ? half(i) : good(i)), { verdicts: lost });
  assert.deepEqual([later.n, later.status, later.verdict.verdict, lost.storylines.length], [43, "watch", "fail", 1], "a second try reads only the days after the first verdict");
  assert.deepEqual(readStorylines({ v: 1, verdicts: book }).verdicts, book);
});

await ok("the engines' feed: only bad, escalating, severity 2 or 3, and only from a fresh file", () => {
  const { lines } = build(); const file = { v: 1, updatedAt: at(0), lines: { ...lines, AMD: { ...lines.NVDA, status: "developing" }, MU: { ...lines.NVDA, dir: 1 }, TSM: { ...lines.NVDA, severity: 1 } } };
  const f = engineStorylines(file, { nowMs }); assert.deepEqual(Object.keys(f), ["NVDA"]); assert.equal(f.NVDA.severity, 3); assert.ok(f.NVDA.label && f.NVDA.lastAt);
  assert.deepEqual(engineStorylines({ ...file, updatedAt: at(2) }, { nowMs }), {}); assert.deepEqual(engineStorylines(null, { nowMs }), {}); assert.equal(storylineCounts(file.lines).names, 4);
  assert.deepEqual(readStorylines({ v: 9 }).lines, {}); assert.ok(newsStorylinesOn({}) && newsStorylinesAiOn({}) && !newsStorylinesOn({ NEWS_STORYLINES: "0" }) && !newsStorylinesAiOn({ NEWS_STORYLINES: "off" }));
});

await ok("registry: Owner-only files, switches, a cost label", () => {
  for (const k of [STORYLINES_KEY, "news-story-memory.json"]) assert.ok(isPremiumKey(k), k);
  for (const k of ["NEWS_READ_STORIES", "NEWS_FACT_CHECK", "NEWS_STORYLINES", "NEWS_STORYLINES_AI", "ENGINES_STORYLINE_GATE"]) assert.equal(ownerSettingDef(k)?.default, true, k);
  assert.equal(ownerSettingDef("NEWS_STORIES_IN_TEXT")?.default, true, "the paragraph is Owner-only, so it states what the stored stories report");
  assert.equal(AI_CALL_TYPE_LABELS["storyline-read"], "Company storylines");
});

const fileNow = () => { const b = build(); const l = b.lines.NVDA; l.read = checkStorylineAnswer(answer(), readItems(l, b.items.NVDA), l, { today }); return { v: 1, updatedAt: at(0), lines: { NVDA: applyRead(l, { today, nowMs }) }, notes: { NVDA: { text: "A stored story says <b>20%</b> of sales is at risk.", at: at(0), tone: "bearish" } }, corrections: { NVDA: [{ id: "c", sym: "NVDA", fact: "Huang resigned", now: "Huang is back as CEO", by: { title: "Nvidia reinstates <Huang>", at: at(23) }, at: at(0) }] }, measure: measureStorylines({ rows: [] }) }; };
await ok("MCP get_storylines: Owner only, worst first, one company in full", async () => {
  const tool = storylineTools({ fail: (c, m) => { throw Object.assign(new Error(m), { code: c }); }, envelope: (_ctx, x) => x, readKey: async () => ({ payload: fileNow() }), normSymbol: (s) => s.toUpperCase() })[0];
  const ctx = (owner) => ({ principal: { owner }, now: () => nowMs });
  await assert.rejects(tool.run(ctx(false), {}), /Owner/);
  const all = await tool.run(ctx(true), {}); assert.equal(all.results.storylines.length, 1); const l = all.results.storylines[0]; assert.equal(l.status, "escalating"); assert.equal(l.read.numbers[0].figure, "20%"); assert.equal(l.read.next_dates[0].date, "2027-01-14"); assert.equal(all.results.overturned_facts.length, 1); assert.equal(all.results.kept_out_of_paragraph[0].symbol, "NVDA");
  const none = await tool.run(ctx(true), { symbol: "$aapl" }); assert.ok(none.warnings.some((w) => /^NONE/.test(w))); assert.equal(none.results.kept_out_of_paragraph.length, 0); assert.equal((await tool.run(ctx(true), { status: "settled" })).results.storylines.length, 0);
});

await ok("the page: text is escaped, the figures and dates show, a signed-out visitor sees nothing", async () => {
  const root = { innerHTML: "" }, handlers = {};
  const doc = { getElementById: () => root, addEventListener: (k, f) => { handlers[k] = f; }, querySelector: () => null };
  let owner = true; const f = fileNow(); f.lines.NVDA.title = "<img src=x onerror=1>";
  const c = storylinesClient({}, doc, { owner: () => owner, fetchData: async () => f }); c.load(); await new Promise((r) => setTimeout(r, 5));
  assert.match(root.innerHTML, /Major/); assert.match(root.innerHTML, /Getting worse/); assert.match(root.innerHTML, /<b>20%<\/b>/); assert.match(root.innerHTML, /Huang is back as CEO/); assert.doesNotMatch(root.innerHTML, /<img|<Huang>/); assert.match(root.innerHTML, /0 of 30 scored/); assert.match(root.innerHTML, /Kept out of the news paragraph[\s\S]*&lt;b&gt;20%/);
  handlers.click({ target: { closest: () => ({ getAttribute: () => "all" }) } }); assert.match(root.innerHTML, /aria-pressed="true">With settled/);
  f.notes = {}; handlers.click({ target: { closest: () => ({ getAttribute: () => "all" }) } }); assert.match(root.innerHTML, /Huang is back as CEO/); assert.doesNotMatch(root.innerHTML, /Kept out of the news paragraph/, "no notes (the default): no empty section");
  owner = false; c.load(); assert.equal(root.innerHTML, ""); assert.match(storylinesSection(), /data-owner-only/);
  assert.doesNotMatch(storylinesClient.toString(), /=>|\blet\b|\bconst\b|`/, "ES5 only");
});
console.log(`news-storylines-smoke: ${passed} passed${process.exitCode ? " (with failures)" : ""}`);
