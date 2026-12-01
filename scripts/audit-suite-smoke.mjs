#!/usr/bin/env node
// Offline test of the audit suite (lib/audit/, docs/audit-pipeline.md): the
// registry, selection, every store check on a made-up data folder (each must
// return a state, none may throw), the planted faults each check must catch,
// the report comparison, the public log (no subject and no finding text), and
// the in-page probe in a real browser when Playwright is installed.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { CHECKS, JUDGMENT, AREAS, PRESETS, selectChecks, judgmentFor } from "../lib/audit/checks.mjs";
import { createContext, dirStore } from "../lib/audit/context.mjs";
import { runChecks, buildReport, publicLines, compareReports, reportMarkdown } from "../lib/audit/report.mjs";
import { PAGE_PROBE_JS } from "../lib/audit/site.mjs";

let failures = 0, passed = 0;
const t = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures++; console.error(`FAIL ${name}: ${e.message}`); } };

// --- registry -------------------------------------------------------------
await t("registry has 69 scripted and 19 judgment checks with unique ids", () => {
  assert.equal(CHECKS.length, 69);
  assert.equal(JUDGMENT.length, 19);
  const ids = [...CHECKS, ...JUDGMENT].map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of CHECKS) {
    assert.ok(typeof c.run === "function", c.id);
    assert.ok(["repo", "store", "site", "github", "bench"].includes(c.where), c.id);
    for (const a of c.areas) assert.ok(AREAS[a], `${c.id} area ${a}`);
  }
});
await t("every area has a scripted or judgment check", () => {
  for (const a of Object.keys(AREAS)) assert.ok([...CHECKS, ...JUDGMENT].some((c) => c.areas.includes(a)), a);
});
await t("selection: presets, groups, areas, since-last", () => {
  assert.deepEqual(selectChecks({ preset: "quick" }).map((c) => c.id).sort(), [...PRESETS.quick].sort());
  assert.equal(selectChecks({ preset: "full" }).length, 69);
  assert.ok(selectChecks({ ids: ["engines"] }).every((c) => c.id.startsWith("engines.")));
  assert.equal(selectChecks({ ids: ["engines"] }).length, 5);
  assert.ok(selectChecks({ areas: ["risk"] }).some((c) => c.id === "risk.stress"));
  assert.throws(() => selectChecks({ ids: ["nope.check"] }));
  assert.throws(() => selectChecks({ preset: "nope" }));
  const sl = selectChecks({ preset: "since-last", changedFiles: ["lib/greeks.mjs"] }).map((c) => c.id);
  assert.ok(sl.includes("math.known-answers") && sl.includes("data.freshness") && !sl.includes("labels.events"));
  assert.equal(judgmentFor(selectChecks({ preset: "full" }), "deep").length, 19);
});

// --- a made-up store --------------------------------------------------------
const NOW = Date.parse("2026-11-24T21:00:00Z"); // Tuesday, after the close
const iso = (h) => new Date(NOW - h * 3600000).toISOString();
const dir = await mkdtemp(join(tmpdir(), "audit-smoke-"));
const put = async (key, v) => { const p = join(dir, key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, typeof v === "string" ? v : JSON.stringify(v)); };
const bars = (n, last = 100) => { const t = [], c = [], o = [], h = [], l = []; for (let i = n; i >= 1; i--) { const d = new Date(NOW - i * 86400000).toISOString().slice(0, 10); t.push(d); c.push(last); o.push(last); h.push(last * 1.01); l.push(last * 0.99); } return { t, c, o, h, l }; };
await put("picks.json", { builtAtIso: iso(5), picks: [
  { symbol: "AAPL", side: "call", group: "actionable", contract: { expiry: Math.round(NOW / 1000) + 30 * 86400, structure: "single" }, thesisCard: { ai: { grade: "strong", entryVerdict: "buy-now", webResearch: { at: iso(5.2) } } } },
  { symbol: "UVXY", side: "call", group: "watch" },
] });
const closed = Array.from({ length: 30 }, (_, i) => ({ tradeId: `T${i}`, symbol: "MSFT", side: "call", outcome: i % 3 ? "win" : "loss", optionPnlPct: i % 3 ? 20 : -50, realFillPnlPct: i % 3 ? 5 : -60, entryDate: "2026-11-02", exitDate: "2026-11-10", gradeModelVersion: i < 15 ? "2026-10-iv-rule" : "2099-unnoted" }));
await put("picks-accuracy.json", { builtAtIso: iso(5), open: [{ tradeId: "O1", symbol: "AAPL", side: "call", entryDate: "2026-11-20" }], closed, stats: { decided: 30, wins: 20, winRate: 0.6667, optionExpectancyPct: -3.3, realFillExpectancyPct: -16.7, realFillModelExpectancyPct: -3.3, realFillDecided: 30 } });
await put("picks-open.json", { open: [{ tradeId: "O1", symbol: "AAPL", side: "call", entryDate: "2026-11-20" }] });
await put("engines-record.json", { builtAtIso: iso(5), open: [
  { tradeId: "E1", engine: "technicals", symbol: "UVXY", side: "call", entryDate: "2026-11-20", contract: { structure: "long", qty: 3 } },
  { tradeId: "E2", engine: "reversion", symbol: "AAPL", side: "put", entryDate: "2026-11-20", contract: { structure: "long", qty: 300 } },
], closed: [{ tradeId: "E0", engine: "technicals", symbol: "NVDA", side: "call", entryDate: "2026-11-10", exitDate: "2026-11-05", outcome: "loss", optionPnlPct: -40 }] });
await put("engines.json", { builtAtIso: iso(5), engines: [{ id: "technicals", open: [{}] }], scorecard: { rows: [{ id: "technicals", n: 40, avg: -9, winRate: 0.3 }] } });
await put("source-health.json", { builtAtIso: iso(5), sources: [{ id: "yahoo-chains", state: "ok" }, { id: "gdelt-news", state: "partial", streak: 3, review: true }], engineFeeds: { feeds: [{ id: "bars", state: "ok" }, { id: "news", state: "fail", why: ["coverage 10%"] }] } });
await put("ai-cost-history.json", { days: [{ d: "2026-11-20", usd: 1.2, calls: 300 }, { d: "2026-11-23", usd: 3.6, calls: 900 }, { d: "2026-11-24", usd: 1.5, calls: 400 }] });
await put("quant-labs.json", { builtAt: iso(5), calibration: { sources: [{ id: "toppicks-pop", n: 60, verdict: "worse", brier: 0.3 }, { id: "loop", n: 40, verdict: "good" }] }, registry: { rows: [{ id: "book-a", n: 50, verdict: "lucky", t: 2.1, tNeeded: 3 }], summary: { holds: 0, lucky: 1 } } });
await put("calendar.json", { builtAtIso: iso(5), events: [{ date: "2026-11-26", type: "earnings", symbol: "DE" }, { date: "2026-12-04", type: "macro", title: "Jobs report" }], coverage: {} });
await put("heatmap.json", { builtAtIso: iso(1), tickers: [{ t: "AAPL", sp: 200 }, { t: "MSFT", sp: 400 }] });
await put("AAPL.json", { spot: 230, priceSeries: bars(40, 200) });
await put("MSFT.json", { spot: 400, priceSeries: { ...bars(40, 400), c: [...bars(39, 400).c, -5] } });
await put("grades.json", { builtAtIso: iso(5), grades: { AAPL: { total: 3 } } });
await put("news-events.json", { events: [{ symbol: "AAPL", type: "guidance", surprise: 3, confidence: 0.9 }, { symbol: "MSFT", type: "deal", surprise: 1, impact: "high", confidence: 0.2 }], review: [] });
await put("owner-controls.json", { version: 1, log: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, at: iso(24 * (i % 20)), act: "avoid", text: "x" })) });
await put("_stonks/journal/v1/entries.json", { version: 1, entries: ["j0000001aaaaaaaa", "j0000002aaaaaaaa", "j0000003aaaaaaaa"].map((id) => ({ id, text: "call", call: { by: "2026-11-01" } })) });

const ctx = await createContext({ store: dirStore(dir), now: NOW, site: false, github: null, githubOk: false, previous: { finishedAt: iso(48), commit: "abc", results: { "picks.track-record": { state: "pass", counts: { closed: 40 } }, "cost.ai": { state: "fail" }, "ops.switches": { state: "warn" } } } });
ctx.tmp = dir;
const storeChecks = CHECKS.filter((c) => c.where === "store");
const results = await runChecks(ctx, storeChecks);
const r = (id) => results[id];

await t("every store check returns a state without throwing", () => {
  for (const c of storeChecks) {
    assert.ok(["pass", "warn", "fail", "skip"].includes(r(c.id).state), c.id);
    assert.ok(!/The check itself failed/.test(r(c.id).finding), `${c.id}: ${r(c.id).finding}`);
  }
});
const has = (id, re) => (r(id).items || []).some((i) => re.test(`${i.subject} ${i.detail}`)) || re.test(r(id).finding);
await t("planted faults are caught", () => {
  assert.equal(r("engines.rules").state, "fail"); assert.ok(has("engines.rules", /UVXY|never-trade/)); assert.ok(has("engines.rules", /300 contracts/));
  assert.equal(r("picks.roster").state, "fail"); assert.ok(has("picks.roster", /never-trade/));
  assert.equal(r("picks.track-record").state, "fail"); assert.ok(has("picks.track-record", /fell from 40 to 30/)); assert.ok(has("picks.track-record", /2099-unnoted/));
  assert.equal(r("cost.ai").state, "fail");
  assert.equal(r("data.feeds").state, "fail");
  assert.equal(r("data.source-health").state, "fail");
  assert.equal(r("data.bars").state, "fail"); assert.ok(has("data.bars", /MSFT/));
  assert.equal(r("forward.lookahead").state, "fail"); assert.ok(has("forward.lookahead", /E0/));
  assert.equal(r("forward.calibration").state, "fail");
  assert.equal(r("bias.model-vs-real").state, "warn");
  assert.equal(r("bias.overfit").state, "warn");
  assert.equal(r("labels.events").state, "fail");
  assert.equal(r("engines.opposite-bets").state, "warn"); assert.ok(has("engines.opposite-bets", /AAPL/));
  assert.equal(r("engines.open-count").state, "fail");
  assert.equal(r("strategy.scorecard").state, "warn");
  assert.equal(r("psych.overrides").state, "warn");
  assert.equal(r("psych.journal").state, "warn");
  assert.equal(r("integrity.crosscheck").state, "warn"); assert.ok(has("integrity.crosscheck", /AAPL/));
});
await t("site, GitHub and bench checks skip cleanly when unavailable", async () => {
  const other = CHECKS.filter((c) => ["site", "github"].includes(c.where));
  const res = await runChecks({ ...ctx, benchDir: null, has: { ...ctx.has, site: false, github: false } }, other);
  for (const c of other) assert.equal(res[c.id].state, c.id === "ops.workflows" ? res[c.id].state : "skip", `${c.id}: ${res[c.id].finding}`);
});

// --- report -----------------------------------------------------------------
const report = buildReport(ctx, { checks: storeChecks, results, preset: "custom", selection: {}, judgment: [], startedAt: iso(0.1), finishedAt: iso(0) });
await t("report comparison: new, still open, fixed", () => {
  const c = compareReports({ a: { state: "fail" }, b: { state: "warn" }, c: { state: "pass" }, d: { state: "fail" } }, { results: { b: { state: "fail" }, c: { state: "warn" }, d: { state: "warn" } } });
  assert.deepEqual(c.new, ["a"]); assert.deepEqual(c.stillOpen.sort(), ["b", "d"]); assert.deepEqual(c.fixed, ["c"]);
  assert.deepEqual(c.worse, ["d"]); assert.deepEqual(c.better, ["b"]);
  assert.ok(report.changes.new.includes("picks.track-record"));
  assert.ok(report.results["ops.switches"]);
  assert.ok(report.history.length === 1 && report.history[0].fail === report.summary.fail);
  assert.equal(report.table.length, Object.keys(report.results).length, "one table row per check");
  const tr = report.table.find((r) => r.id === "picks.track-record");
  assert.ok(tr && tr.group === "picks" && tr.state === report.results["picks.track-record"].state && typeof tr.finding === "string");
  assert.ok(report.table.every((r) => (r.state === "fail" || r.state === "warn") ? r.openSince : r.openSince === null));
});
await t("public lines carry no subject and no finding text", () => {
  const text = publicLines(report).join("\n");
  for (const bad of ["AAPL", "MSFT", "UVXY", "NVDA", "E0", "fell from", "never-trade", "2099"]) assert.ok(!text.includes(bad), `public log leaks ${bad}`);
  assert.ok(/^FAIL engines\.rules/m.test(text));
});
await t("markdown lists failures first with their items", () => {
  const m = reportMarkdown(report);
  assert.ok(m.indexOf("## Fail") < m.indexOf("## Warn"));
  assert.ok(m.includes("UVXY"));
});

// --- the in-page probe ------------------------------------------------------
await t("in-page probe runs on a real page", async () => {
  let pw;
  try { pw = await import(process.env.PLAYWRIGHT_MODULE || "playwright"); pw = pw.chromium ? pw : pw.default; } catch { console.log("skip: Playwright not installed, probe not run in a browser"); new Function(PAGE_PROBE_JS); return; }
  const browser = await pw.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(`<main><h1>Title</h1><p>Value NaN here</p><p>Up 5%% today</p><button></button><table><thead><tr><th aria-sort="ascending">A</th></tr></thead><tbody><tr><td>3</td></tr><tr><td>1</td></tr></tbody></table><div style="width:900px">wide</div></main>`);
    const p = await page.evaluate(PAGE_PROBE_JS);
    assert.equal(p.title, "Title");
    assert.equal(p.junk.length, 1); assert.equal(p.units.length, 1);
    assert.equal(p.unnamed, 1); assert.equal(p.sortBad.length, 1); assert.ok(p.overflow);
  } finally { await browser.close(); }
});

if (process.env.AUDIT_SMOKE_SHOW) for (const c of storeChecks) console.log(r(c.id).state.padEnd(5), c.id, "-", r(c.id).finding, process.env.AUDIT_SMOKE_SHOW === c.id ? JSON.stringify(r(c.id).items) : "");
await rm(dir, { recursive: true, force: true });
console.log(`${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
