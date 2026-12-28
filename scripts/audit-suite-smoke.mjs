#!/usr/bin/env node
// Offline test of the audit suite (lib/audit/, docs/audit-pipeline.md): the
// registry, selection, every store check on a made-up data folder (each must
// return a state, none may throw), the planted faults each check must catch,
// the report comparison, the public log (no subject and no finding text), and
// the in-page probe in a real browser when Playwright is installed.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { CHECKS, JUDGMENT, AREAS, PRESETS, selectChecks, judgmentFor } from "../lib/audit/checks.mjs";
import { createContext, dirStore } from "../lib/audit/context.mjs";
import { runChecks, buildReport, publicLines, compareReports, reportMarkdown } from "../lib/audit/report.mjs";
import { PAGE_PROBE_JS, REUSED_READ, reuseReads } from "../lib/audit/site.mjs";
import { STANDING_RULES, RULE_CHECKS, rulesTable } from "../lib/audit/rules.mjs";
import { assessPr, inMergeWindow, claimsOf, statesAudit } from "../lib/audit/threads.mjs";
import { normalizeDataKey, inCheck, createTouches, sourceRead, setTouchSink } from "../lib/audit/touch.mjs";
import { buildCoverage, endpointIdOf } from "../lib/audit/coverage.mjs";
import { failDetail } from "../lib/audit/util.mjs";
import { onTimeCheck, ON_TIME_WINDOWS, dataPopulation, picksTrackRecord } from "../lib/audit/store.mjs";

let failures = 0, passed = 0;
const t = async (name, fn) => { try { await fn(); passed++; } catch (e) { failures++; console.error(`FAIL ${name}: ${e.message}`); } };

// --- registry -------------------------------------------------------------
await t("registry has 77 scripted and 20 judgment checks with unique ids", () => {
  assert.equal(CHECKS.length, 77);
  assert.equal(JUDGMENT.length, 20);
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
  assert.equal(selectChecks({ preset: "full" }).length, 77);
  assert.ok(PRESETS.quick.includes("prs.merged") && RULE_CHECKS.every((r) => PRESETS.quick.includes(r.id)), "rules and PRs ride every quick run");
  assert.equal(selectChecks({ ids: ["rules"] }).length, RULE_CHECKS.length);
  assert.ok(selectChecks({ ids: ["engines"] }).every((c) => c.id.startsWith("engines.")));
  assert.equal(selectChecks({ ids: ["engines"] }).length, 5);
  assert.ok(selectChecks({ areas: ["risk"] }).some((c) => c.id === "risk.stress"));
  assert.throws(() => selectChecks({ ids: ["nope.check"] }));
  assert.throws(() => selectChecks({ preset: "nope" }));
  const sl = selectChecks({ preset: "since-last", changedFiles: ["lib/greeks.mjs"] }).map((c) => c.id);
  assert.ok(sl.includes("math.known-answers") && sl.includes("data.freshness") && !sl.includes("labels.events"));
  assert.equal(judgmentFor(selectChecks({ preset: "full" }), "deep").length, 20);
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
  // An event desk protect hedge is not an opposite bet; a pair the book netted is by design.
  { tradeId: "E3", engine: "flow", symbol: "ORCL", side: "call", entryDate: "2026-11-20", contract: { structure: "shares", shares: 10 } },
  { tradeId: "E4", engine: "earnings", symbol: "ORCL", side: "put", setup: "event-protect", eventDesk: { id: "x" }, entryDate: "2026-11-21", contract: { structure: "long", qty: 2 } },
  { tradeId: "E5", engine: "flow", symbol: "AMD", side: "call", entryDate: "2026-11-20", contract: { structure: "shares", shares: 10 } },
  { tradeId: "E6", engine: "fundamentals", symbol: "AMD", side: "put", entryDate: "2026-11-21", netted: { by: "flow", mult: 0.5 }, contract: { structure: "long", qty: 1 } },
], closed: [{ tradeId: "E0", engine: "technicals", symbol: "NVDA", side: "call", entryDate: "2026-11-10", exitDate: "2026-11-05", outcome: "loss", optionPnlPct: -40 }] });
await put("engines.json", { builtAtIso: iso(5), engines: [{ id: "technicals", open: [{}] }], scorecard: { rows: [{ id: "technicals", n: 40, avg: -9, winRate: 0.3 }] } });
await put("source-health.json", { builtAtIso: iso(5), sources: [{ id: "yahoo-chains", state: "ok" }, { id: "gdelt-news", state: "partial", streak: 3, review: true }, { id: "accelerator-prices", state: "ok", streak: 3, review: true }], engineFeeds: { feeds: [{ id: "bars", state: "ok" }, { id: "news", state: "fail", detail: "coverage 10%" }, { id: "crowd", state: "warn", why: ["old shape"] }] } });
await put("ai-cost-history.json", { days: [{ d: "2026-11-20", usd: 1.2, calls: 300 }, { d: "2026-11-23", usd: 6.6, calls: 900 }, { d: "2026-11-24", usd: 1.5, calls: 400 }] });
await put("quant-labs.json", { builtAt: iso(5), calibration: { sources: [{ id: "toppicks-pop", n: 60, verdict: "worse", brier: 0.3 }, { id: "picks-pop", n: 47, verdict: "worse" }, { id: "loop", n: 40, verdict: "good" }] }, registry: { rows: [{ id: "book-a", n: 50, verdict: "lucky", t: 2.1, tNeeded: 3 }], summary: { holds: 0, lucky: 1 } } });
await put("calendar.json", { builtAtIso: iso(5), events: [{ date: "2026-11-26", type: "earnings", symbol: "DE" }, { date: "2026-12-04", type: "macro", title: "Jobs report" }], coverage: {} });
await put("heatmap.json", { builtAtIso: iso(1), tickers: [{ t: "AAPL", sp: 200 }, { t: "MSFT", sp: 400 }] });
await put("AAPL.json", { spot: 230, priceSeries: bars(40, 200) });
await put("MSFT.json", { spot: 400, priceSeries: { ...bars(40, 400), c: [...bars(39, 400).c, -5] } });
await put("grades.json", { builtAtIso: iso(5), grades: { AAPL: { total: 3 } } });
await put("news-events.json", { v: 1, rows: [{ id: "a", sym: "AAPL", type: "guidance", surprise: 3, confidence: 0.9 }, { id: "b", sym: "MSFT", type: "deal", surprise: 1, impact: "high", confidence: 0.2 }], review: [] });
await put("owner-controls.json", { version: 1, log: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, at: iso(24 * (i % 20)), act: "avoid", text: "x" })) });
// The Update Checker's record: one run read under today's log rule, one kept from an older rule,
// and one engines-clock run cancelled by design (its cancel annotation is not a bug).
const { DIAGNOSTICS_VERSION } = await import("../lib/update-checker-diagnostics.mjs");
await put("_stonks/update-checker/status.json", { version: 1, checkedAt: iso(1), runs: [
  { id: 1, workflow: "daily.yml", runNumber: 1, createdAt: iso(2), diagnosticsVersion: DIAGNOSTICS_VERSION, logsChecked: true, diagnostics: { findings: [{ code: "ai-health" }] } },
  { id: 2, workflow: "audit.yml", runNumber: 2, createdAt: iso(3), diagnosticsVersion: DIAGNOSTICS_VERSION - 1, logsChecked: true, diagnostics: { findings: [{ code: "publication" }] } },
  { id: 3, workflow: "engines-clock.yml", runNumber: 3, conclusion: "cancelled", createdAt: iso(4), diagnosticsVersion: DIAGNOSTICS_VERSION, logsChecked: true, diagnostics: { findings: [{ code: "annotation" }] } },
] });
await put("_stonks/journal/v1/entries.json", { version: 1, entries: ["j0000001aaaaaaaa", "j0000002aaaaaaaa", "j0000003aaaaaaaa"].map((id) => ({ id, text: "call", call: { by: "2026-11-01" } })) });

const ctx = await createContext({ store: dirStore(dir), now: NOW, site: false, github: null, githubOk: false, previous: { finishedAt: iso(48), commit: "abc", results: { "picks.track-record": { state: "pass", counts: { closed: 40 } }, "cost.ai": { state: "fail" }, "ops.switches": { state: "warn" } } } });
ctx.tmp = dir;
const storeChecks = CHECKS.filter((c) => c.where === "store");
const results = await runChecks(ctx, storeChecks);
const storeTouches = ctx.touches.list();
const r = (id) => results[id];

await t("providers: a source ok now is not counted as bad three days running", () => {
  const items = r("providers.health").items;
  assert.equal(items.find((x) => x.subject === "Vast / CoreWeave / Runpod / Lambda").state, "pass");
  assert.equal(items.find((x) => x.subject === "GDELT Project").state, "fail");
});
await t("bugs.logs counts only findings made under the current log rule, not a clock run cancelled by design", () => {
  const b = r("bugs.logs");
  assert.equal(b.state, "warn");
  assert.deepEqual(b.items.map((x) => x.detail), ["ai-health"]);
});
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
  assert.equal(r("data.feeds").state, "fail"); assert.ok(has("data.feeds", /coverage 10%/), "the feed reason reaches the item"); assert.ok(has("data.feeds", /old shape/));
  assert.equal(r("data.source-health").state, "fail");
  assert.equal(r("data.bars").state, "fail"); assert.ok(has("data.bars", /MSFT/));
  assert.equal(r("forward.lookahead").state, "fail"); assert.ok(has("forward.lookahead", /E0/));
  assert.equal(r("forward.calibration").state, "fail");
  assert.equal(r("forward.calibration").items.find((i) => i.subject === "picks-pop").state, "warn", "an expected gap is a warn");
  assert.ok(/budget \$6/.test(r("cost.ai").finding), r("cost.ai").finding);
  assert.equal(r("bias.model-vs-real").state, "warn");
  assert.equal(r("bias.overfit").state, "warn");
  assert.equal(r("labels.events").state, "fail");
  assert.equal(r("engines.opposite-bets").state, "warn"); assert.ok(has("engines.opposite-bets", /AAPL/));
  assert.ok(!has("engines.opposite-bets", /ORCL/), "a protect hedge is not an opposite bet");
  assert.equal(r("engines.opposite-bets").items.find((i) => i.subject === "AMD")?.state, "pass", "a netted pair is by design");
  assert.equal(r("engines.opposite-bets").counts.netted, 1);
  assert.equal(r("engines.open-count").state, "fail");
  assert.equal(r("strategy.scorecard").state, "warn");
  assert.equal(r("psych.overrides").state, "warn");
  assert.equal(r("psych.journal").state, "warn");
  assert.equal(r("integrity.crosscheck").state, "warn"); assert.ok(has("integrity.crosscheck", /AAPL/));
});
// Two false alarms of 2026-12-22: neither state is a fault.
const folder = async (files, results = {}) => {
  const d = await mkdtemp(join(tmpdir(), "audit-case-"));
  try {
    for (const [k, v] of Object.entries(files)) await writeFile(join(d, k), JSON.stringify(v));
    const c = await createContext({ store: dirStore(d), now: NOW, site: false, github: null, githubOk: false, previous: { finishedAt: iso(48), commit: "abc", results } });
    return { population: await dataPopulation(c), record: files["picks-accuracy.json"] ? await picksTrackRecord(c) : null };
  } finally { await rm(d, { recursive: true, force: true }); }
};
await t("trades moved to the record's archive are not a shrinking record", async () => {
  const rec = (closedN, archiveN) => { const rows = closed.map((c) => { const { gradeModelVersion, ...x } = c; void gradeModelVersion; return x; }); return { builtAtIso: iso(5), open: [], closed: rows.slice(0, closedN), archive: rows.slice(closedN, closedN + archiveN), stats: {} }; };
  const prev = { "picks.track-record": { state: "pass", counts: { closed: 30 } } };
  const moved = (await folder({ "picks-accuracy.json": rec(20, 10) }, prev)).record;
  assert.ok(!moved.items?.some((i) => i.subject === "closed"), JSON.stringify(moved.items)); assert.equal(moved.counts.closed, 30); assert.equal(moved.counts.archived, 10);
  const lost = (await folder({ "picks-accuracy.json": rec(20, 9) }, prev)).record;
  assert.equal(lost.state, "fail"); assert.ok(lost.items.some((i) => /fell from 30 to 29/.test(i.detail)));
});
await t("an empty earnings board fails only when the calendar lists reports in its window", async () => {
  const day = (n) => new Date(NOW + n * 86400000).toISOString().slice(0, 10);
  const board = { builtAtIso: iso(5), from: day(0), to: day(10), rows: [] };
  const read = async (events) => (await folder({ "earnings-week.json": board, "calendar.json": { builtAtIso: iso(5), events } }, { "data.population": { state: "pass", counts: { "earnings-week.json:rows": 12 } } })).population.items.find((i) => i.subject === "earnings-week.json:rows");
  const ev = (symbol, n) => ({ type: "earnings", symbol, date: day(n) });
  assert.equal((await read([ev("NKE", 14), { type: "macro", date: day(3) }])).state, "pass");
  assert.equal((await read([ev("NKE", 3)])).state, "warn");
  const bad = await read([ev("NKE", 3), ev("MU", 5)]);
  assert.equal(bad.state, "fail"); assert.match(bad.detail, /calendar lists 2 covered reports/);
});
await t("site, GitHub and bench checks skip cleanly when unavailable", async () => {
  const other = CHECKS.filter((c) => ["site", "github"].includes(c.where));
  const res = await runChecks({ ...ctx, benchDir: null, has: { ...ctx.has, site: false, github: false } }, other);
  for (const c of other) assert.equal(res[c.id].state, c.id === "ops.workflows" ? res[c.id].state : "skip", `${c.id}: ${res[c.id].finding}`);
});

await t("ops.workflows: a backup that GitHub started outside its ET window did nothing", () => {
  // 2026-12-14 (Monday, EST = UTC-5), 11:00 PM ET: the watchdog's and the
  // close-bake fallback's windows for that day have ended.
  const now = Date.parse("2026-12-15T04:00:00Z");
  const run = (iso) => ({ created_at: iso, event: "schedule", conclusion: "success" });
  // On time Thursday and Friday (11:10 AM ET), 15 hours late for Monday, nothing on time.
  const wd = onTimeCheck("top-picks-watchdog.yml", [run("2026-12-11T16:10:00Z"), run("2026-12-10T16:10:00Z"), run("2026-12-15T07:00:00Z")], now);
  assert.deepEqual(wd.due, ["2026-12-14", "2026-12-11", "2026-12-10"]);
  assert.deepEqual(wd.missed, ["2026-12-14"], "a run the next morning is not inside the window");
  // Before Monday's window ends, Monday is not due yet: the last three due days are Thu, Fri and Wed.
  const early = onTimeCheck("top-picks-watchdog.yml", [run("2026-12-11T16:10:00Z"), run("2026-12-10T16:10:00Z"), run("2026-12-09T16:10:00Z")], Date.parse("2026-12-14T17:00:00Z"));
  assert.deepEqual(early.missed, []);
  // Saturday's late runs never count; the weekend is never due.
  const cb = onTimeCheck("close-bake-fallback.yml", [run("2026-12-12T11:52:08Z"), run("2026-12-14T21:25:00Z")], now);
  assert.deepEqual(cb.missed, ["2026-12-11", "2026-12-10"]);
  assert.equal(onTimeCheck("daily.yml", [], now), null, "only the windowed backups are checked");
  assert.deepEqual(Object.keys(ON_TIME_WINDOWS).sort(), ["close-bake-fallback.yml", "top-picks-watchdog.yml"]);
});

// --- standing rules and the PR audit ----------------------------------------
const ruleRes = await runChecks({ ...ctx, has: { ...ctx.has, github: false } }, CHECKS.filter((c) => c.rule));
await t("standing rules hold on this repo; an open never-trade trade fails", () => {
  for (const r of RULE_CHECKS) {
    const got = ruleRes[r.id];
    if (r.id === "rules.never-trade") { assert.equal(got.state, "fail"); assert.ok(got.items.some((i) => i.subject === "UVXY")); continue; }
    if (r.where === "github") { assert.equal(got.state, "skip", r.id); continue; }
    assert.equal(got.state, "pass", `${r.id}: ${got.finding}`);
  }
  assert.ok(STANDING_RULES.every((r) => r.text && r.source && (r.run || (r.covered || []).length)), "every rule has words, a source and a check");
  const known = new Set(CHECKS.map((c) => c.id));
  for (const r of STANDING_RULES) for (const id of r.covered || []) assert.ok(known.has(id.split(":")[0]), `${r.id} covered by unknown ${id}`);
});
await t("PR audit: merge windows, cost check, CHANGELOG, tests, next build", () => {
  assert.equal(inMergeWindow("2026-11-24T16:05:00Z"), true, "11:05 ET");
  assert.equal(inMergeWindow("2026-11-24T16:25:00Z"), false, "11:25 ET");
  assert.equal(inMergeWindow("2026-11-24T20:40:00Z"), true, "15:40 ET");
  assert.equal(inMergeWindow("2026-11-22T16:05:00Z"), false, "Sunday");
  // Widened 2026-12-04: every build, not only the Top Picks runs.
  assert.equal(inMergeWindow("2026-12-07T15:05:00Z"), true, "10:05 ET build");
  assert.equal(inMergeWindow("2026-12-07T15:20:00Z"), false, "10:20 ET");
  assert.equal(inMergeWindow("2026-12-07T18:40:00Z"), true, "13:40 ET build");
  assert.equal(inMergeWindow("2026-12-07T21:15:00Z"), true, "16:15 ET build");
  assert.equal(inMergeWindow("2026-12-08T00:10:00Z"), true, "19:10 ET transcripts");
  assert.equal(inMergeWindow("2026-12-07T17:00:00Z"), false, "12:00 ET");
  // A merge before the widening is held to the rule of its own day.
  assert.equal(inMergeWindow("2026-12-03T15:05:00Z"), false, "10:05 ET on 12-03: no window yet");
  assert.equal(inMergeWindow("2026-12-03T16:05:00Z"), true, "11:05 ET on 12-03");
  const pr = { number: 7, title: "Change the grader", body: "## Summary\n- Grader reads X\n- Adds Y\n\n## Test plan\n- ran", merged_at: "2026-11-24T16:05:00Z", user: { login: "x" } };
  const a = assessPr(pr, { files: ["lib/top-picks-config.mjs"], checks: { total: 2, bad: 1 }, afterMerge: { conclusion: "failure", status: "completed", id: 1 } });
  assert.equal(a.state, "warn");
  for (const k of ["ci", "changelog", "cost", "window", "tests", "after"]) assert.equal(a[k], "warn", k);
  assert.equal(a.claims, "Grader reads X · Adds Y");
  const ok = assessPr({ ...pr, body: pr.body + "\nAI cost: $0.", merged_at: "2026-11-24T18:00:00Z" }, { files: ["lib/top-picks-config.mjs", "scripts/picks-smoke.mjs", "CHANGELOG.md"], checks: { total: 2, bad: 0 }, afterMerge: { conclusion: "success" } });
  assert.equal(ok.state, "pass", ok.problems.join("; "));
  assert.equal(assessPr({ ...pr, merged_at: "2026-11-24T18:00:00Z" }, { files: ["docs/x.md"], checks: { total: 0, bad: 0 } }).changelog, "pass", "docs only needs no line");
  // A line a later PR wrote counts; #70 is not #7.
  assert.equal(assessPr(pr, { files: ["lib/x.mjs"], changelogText: "- Fix (#7, $0 AI)" }).changelog, "pass", "later line");
  assert.equal(assessPr(pr, { files: ["lib/x.mjs"], changelogText: "- Fix (#70)" }).changelog, "warn", "#70 is not #7");
  assert.equal(claimsOf("Plain first line.\n\n🤖 Generated"), "Plain first line.");
  assert.equal(a.audit, "skip", "merged before the self-audit rule");
  const late = { ...pr, merged_at: "2026-12-02T18:00:00Z" };
  assert.equal(assessPr(late, { files: ["docs/x.md"], checks: { total: 1, bad: 0 } }).audit, "warn", "no audit stated");
  assert.equal(assessPr({ ...late, body: late.body + "\n\n## Audits (two passes)\n- Audit 1 found X" }, { files: ["docs/x.md"], checks: { total: 1, bad: 0 } }).audit, "pass");
  for (const yes of ["Audited twice: engine isolation", "Audit 2: clean", "Self-audit done", "two audits passed", "## Audit\n- ok"]) assert.ok(statesAudit(yes), yes);
  for (const no of ["Follow-up to the news labeling audit (#948 shipped the structured events).", "owner-market-brief (+audit), owner-settings, picks-run-archive", "Adds the audit-report.json key"]) assert.ok(!statesAudit(no), no);
});
await t("rules table reads one PR column per rule", () => {
  const rows = rulesTable({ "prs.merged": { state: "warn", finding: "x" }, "cost.ai": { state: "pass", finding: "" } }, [{ number: 3, cost: "warn", window: "pass", changelog: "pass", ci: "pass", tests: "pass", after: "pass", audit: "warn" }]);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by["rules.cost-check"].state, "warn"); assert.ok(/#3/.test(by["rules.cost-check"].finding));
  assert.equal(by["rules.merge-windows"].state, "pass");
  assert.equal(by["rules.ai-budget"].state, "pass");
  assert.equal(by["rules.data-fresh"].state, "skip");
  assert.equal(by["rules.self-audit"].state, "warn"); assert.equal(by["rules.self-audit"].review, "review.threads");
  const early = rulesTable({ "prs.merged": { state: "pass", finding: "" } }, [{ number: 4, audit: "skip", cost: "pass" }]);
  assert.equal(early.find((r) => r.id === "rules.self-audit").state, "skip", "no PR held to the rule yet");
});

// --- report -----------------------------------------------------------------
const report = buildReport(ctx, { checks: storeChecks, results, preset: "custom", selection: {}, judgment: [], startedAt: iso(0.1), finishedAt: iso(0) });
await t("coverage: reads are booked to the check that made them", async () => {
  const feeds = storeTouches.find((x) => x.kind === "data" && x.id === "source-health.json");
  assert.ok(feeds && feeds.checks.includes("data.feeds"), "data.feeds read source-health.json");
  assert.ok(!storeTouches.some((x) => x.checks.includes("audit")), "no read outside a check");
  const tt = createTouches();
  await inCheck("x.one", async () => { await Promise.resolve(); tt.touch("data", "/data/NVDA.json"); tt.touch("endpoint", "/mcp?x=1"); });
  tt.touch("data", "outside.json");
  assert.deepEqual(tt.list().map((x) => `${x.kind}:${x.id}:${x.checks}`).sort(), ["data:<SYM>.json:x.one", "endpoint:/mcp:x.one"]);
  assert.equal(normalizeDataKey("picks-run-2026-11-30.json"), "picks-run-<date>.json");
  assert.equal(normalizeDataKey("transcript-BRK.B.json"), "transcript-<SYM>.json");
  assert.equal(normalizeDataKey("iv-history/{SYMBOL}.json"), "iv-history/<SYM>.json");
  assert.equal(normalizeDataKey("picks-run-{DATE}.json"), "picks-run-<date>.json");
  assert.equal(endpointIdOf("/.well-known/oauth-authorization-server"), "/api/auth/mcp-meta");
  assert.equal(endpointIdOf("/api/data/manifest.json"), "/api/data");
  assert.equal(endpointIdOf("/mcp/sports"), "/api/auth/mcp", "the Sports MCP address is the MCP function");
});
await t("coverage map: inventory, live and test touches, earlier runs, never", async () => {
  const at = "2026-12-01T02:00:00.000Z", before = "2026-11-28T02:00:00.000Z", stale = "2026-10-01T02:00:00.000Z";
  const touches = [
    { kind: "data", id: "picks.json", checks: ["picks.roster"] },
    { kind: "page", id: "heatmap", checks: ["labels.text"] },
    { kind: "endpoint", id: "/mcp", checks: ["ops.mcp"] },
    { kind: "test", id: "scripts/audit-suite-smoke.mjs", checks: ["code.smokes"] },
    { kind: "lib", id: "lib/webull-client.mjs", checks: ["rules.webull-paper-only"], via: { "rules.webull-paper-only": "source" } },
  ];
  const ranCode = { id: "engines.open-count", run: async () => { await import("../engines/config.mjs"); await import("../../scripts/x.mjs"); } };
  const skipped = { id: "store.only", run: async () => import("../never-trade.mjs") };
  const previous = { items: [
    { kind: "page", id: "calendar", by: { "labels.text": { at: before, via: "live" } } },
    { kind: "page", id: "news", by: { "labels.text": { at: stale, via: "live" } } },
    { kind: "page", id: "brief", by: { "retired.check": { at: before, via: "live" } } },
  ] };
  const cov = await buildCoverage({ touches, results: { "data.freshness": { state: "pass", items: [{ subject: "overnight", state: "pass" }] }, "engines.open-count": { state: "pass" }, "store.only": { state: "skip" } }, previous, finishedAt: at, registry: ["picks.roster", "labels.text", "ops.mcp", "code.smokes", "data.freshness"], checks: [ranCode, skipped] });
  const item = (kind, id) => cov.items.find((i) => i.kind === kind && i.id === id);
  for (const k of ["page", "lib", "data", "endpoint", "test"]) assert.ok(cov.totals[k].total > 0, k);
  assert.ok(cov.totals.page.total >= 60 && cov.totals.lib.total >= 300, "whole inventory");
  assert.equal(item("data", "picks.json").state, "now");
  assert.equal(item("page", "heatmap").by["labels.text"].via, "live");
  assert.equal(item("page", "overnight").by["data.freshness"].via, "result", "reported on by name");
  assert.equal(item("endpoint", "/api/auth/mcp").state, "now", "/mcp routes to the auth function");
  assert.equal(item("lib", "lib/audit/report.mjs").by["code.smokes"].via, "test", "the smoke imports it");
  assert.equal(item("lib", "lib/top-picks-config.mjs").state, "never", "not followed through build.mjs");
  assert.equal(item("lib", "lib/webull-client.mjs").by["rules.webull-paper-only"].via, "source", "its code was read");
  assert.equal(item("lib", "lib/engines/config.mjs").by["engines.open-count"].via, "code", "the check ran its code");
  assert.ok(!item("lib", "lib/never-trade.mjs").by["store.only"], "a skipped check ran nothing");
  // Inside a check scope a source read is booked, and a live touch wins.
  const tt = createTouches(); setTouchSink(tt.touch);
  await inCheck("x", async () => { sourceRead("lib/a.mjs"); sourceRead("scripts/b.mjs"); tt.touch("lib", "lib/a.mjs"); sourceRead("lib/c.mjs"); });
  setTouchSink(ctx.touches.touch);
  assert.deepEqual(tt.list().map((r) => `${r.id}:${r.via.x}`).sort(), ["lib/a.mjs:live", "lib/c.mjs:source"]);
  assert.equal(item("page", "calendar").state, "earlier", "kept from an earlier run");
  assert.equal(item("page", "news").state, "never", "older than 30 days dropped");
  assert.equal(item("page", "brief").state, "never", "retired check dropped");
  assert.ok(cov.untouched.some((u) => u.kind === "page" && u.id === "news"));
  assert.ok(cov.groups.length < 100, "the page reads every group in one call");
  assert.equal(cov.perCheck["picks.roster"].data, 1);
  const rep = buildReport({ ...ctx, registryIds: [] }, { checks: [], results: {}, coverage: cov, preset: "custom", selection: {}, judgment: [], startedAt: at, finishedAt: at });
  const lines = publicLines(rep).join("\n");
  assert.ok(/Coverage: page \d+\/\d+/.test(lines));
  assert.ok(!/heatmap|picks\.json|lib\//.test(lines), "the public log names nothing");
});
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
await t("overall totals, row times, old rows, rules and PRs ride the report", () => {
  ctx.registryIds = CHECKS.map((c) => c.id);
  const prev = { finishedAt: iso(72), commit: "abc", results: { "cost.ai": { id: "cost.ai", state: "warn", ranAt: iso(72) }, "gone.check": { id: "gone.check", state: "fail" } }, prs: [{ number: 9, title: "SECRET TITLE", state: "pass", cost: "pass", problems: [], claims: "c" }] };
  const fresh = { "picks.roster": results["picks.roster"], "prs.merged": { id: "prs.merged", state: "warn", finding: "1 of 1", counts: { prs: 1 }, rows: [{ number: 5, title: "SECRET TITLE", state: "warn", cost: "warn", problems: ["cost: none"], claims: "SECRET CLAIM" }] } };
  const rep = buildReport({ ...ctx, previous: prev }, { checks: [], results: fresh, preset: "quick", selection: {}, judgment: [], startedAt: iso(0.1), finishedAt: iso(0) });
  assert.ok(!rep.results["gone.check"], "a retired check is not carried");
  assert.equal(rep.overall.total, 3); assert.equal(rep.overall.carried, 1); assert.equal(rep.overall.old, 1); assert.equal(rep.overall.ranNow, 2);
  const row = rep.table.find((x) => x.id === "cost.ai");
  assert.ok(row.carried && row.old && row.ranAt === iso(72));
  assert.equal(rep.table.find((x) => x.id === "picks.roster").old, false);
  assert.equal(rep.prs[0].number, 5); assert.ok(!rep.results["prs.merged"].rows, "rows move to the report's prs list");
  assert.equal(rep.rules.find((x) => x.id === "rules.cost-check").state, "warn");
  assert.equal(rep.history[0].overallFail, rep.overall.fail);
  const pub = publicLines(rep).join("\n");
  assert.ok(!/SECRET/.test(pub), "PR titles and claims stay out of the public log");
  assert.ok(/All 3 checks/.test(pub));
  assert.ok(/## Merged PRs/.test(reportMarkdown(rep)) && /## Standing rules/.test(reportMarkdown(rep)));
  const keep = buildReport({ ...ctx, previous: rep }, { checks: [], results: { "picks.roster": results["picks.roster"] }, preset: "quick", selection: {}, judgment: [], startedAt: iso(0.1), finishedAt: iso(0) });
  assert.equal(keep.prs[0].number, 5, "a run without the PR check keeps the last PR list");
  delete ctx.registryIds;
});
await t("public lines carry no subject and no finding text", () => {
  const text = publicLines(report).join("\n");
  for (const bad of ["AAPL", "MSFT", "UVXY", "NVDA", "E0", "fell from", "never-trade", "2099"]) assert.ok(!text.includes(bad), `public log leaks ${bad}`);
  assert.ok(/^FAIL engines\.rules/m.test(text));
});
await t("the paper book's dollar sizes and the record's win rate stay out of the public log", async () => {
  const rep = { ran: ["risk.book", "risk.stress", "picks.track-record", "cost.ai"], results: {
    "risk.book": { state: "pass", counts: { trades: 41, netDeltaUsd: 123456, sp500Usd: -98765, grossUsd: 222333, decayDayUsd: -444, badDayUsd: -5555, opposite: 0 } },
    "risk.stress": { state: "warn", counts: { windows: 6, worstUsd: -77777 } },
    "picks.track-record": { state: "pass", counts: { open: 1, closed: 45, winRate: 0.654, gainPct: 3.21 } }, "cost.ai": { state: "pass", counts: { avg10: 2.8 } } },
    summary: { pass: 3, warn: 1, fail: 0, skip: 0 }, changes: { new: [], fixed: [] } };
  const text = publicLines(rep).join("\n");
  assert.ok(/risk\.book {2}trades=41 opposite=0$/m.test(text) && /risk\.stress {2}windows=6$/m.test(text) && /track-record {2}open=1 closed=45$/m.test(text) && /avg10=2\.8/.test(text), text);
  assert.ok(!/usd|rate=|pct|123456|98765|222333|77777|0\.654|3\.21/i.test(text), text);
  assert.ok(!/\b\w*(?:usd|pct|rate)=/i.test(publicLines(report).join("\n")), "nor in the full run");
  // A dollar count under another name would print: every `_usd` field of the
  // book and the stress total must go under a key that ends in Usd.
  const src = await readFile(new URL("../lib/audit/store.mjs", import.meta.url), "utf8");
  for (const m of src.matchAll(/([A-Za-z0-9_]+): (?:b\.[a-z0-9_]+_usd\b|worstLoss\b)/g)) assert.match(m[1], /Usd$/, m[0]);
});
await t("the record's average results stay out of the public log too", async () => {
  // The fixture's record has an average modeled and an average real result.
  assert.deepEqual(results["bias.model-vs-real"].counts, { modelPct: -3.3, realPct: -16.7, realFills: 30 });
  assert.ok(!("right" in results["psych.journal"].counts), "how many journal calls were right is said in the report only");
  const text = publicLines(report).join("\n");
  assert.match(text, /^\w+ +bias\.model-vs-real {2}realFills=30$/m);
  assert.ok(!/3\.3\b|16\.7\b|\bright=/.test(text), text);
  // A count that is not a whole number is an age or our AI spend; anything
  // else is a result, and its key must end in Usd, Pct or Rate.
  const src = await readFile(new URL("../lib/audit/store.mjs", import.meta.url), "utf8");
  const rounded = [...src.matchAll(/counts(?: = |: )\{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/([A-Za-z0-9_]+): round\(/g)].map((x) => x[1]));
  assert.ok(rounded.length >= 7, `found ${rounded.length}`);
  for (const k of rounded) assert.ok(/(?:Usd|Pct|Rate|Days|Hours|HoursAgo)$/.test(k) || k === "avg10", `${k} would print in the public log`);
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

// Public files are read once per run and handed to the later page loads
// (2026-12-24, server time); an error or a refusal is asked again each time.
await t("page loads share one read of each public file", async () => {
  for (const yes of ["/data/AAPL.json", "/api/auth/me?data=manifest-free.json", "/api/macro-live?tape=1"]) assert.ok(REUSED_READ.test(yes), yes);
  for (const no of ["/", "/app.js", "/api/auth/me", "/api/auth/login", "/mcp"]) assert.ok(!REUSED_READ.test(no), no);
  let pw;
  try { pw = await import(process.env.PLAYWRIGHT_MODULE || "playwright"); pw = pw.chromium ? pw : pw.default; } catch { console.log("skip: Playwright not installed, reuse not run in a browser"); return; }
  const { createServer } = await import("node:http");
  const hits = {};
  const server = createServer((req, res) => {
    hits[req.url] = (hits[req.url] || 0) + 1;
    const send = (status, type, cache, body, more = {}) => { res.writeHead(status, { "content-type": type, "cache-control": cache, ...more }); res.end(body); };
    if (req.url === "/data/a.json") return send(307, "text/plain", "public", "", { location: "/api/auth/me?data=a.json" });
    if (req.url === "/api/auth/me?data=a.json") return send(200, "application/json", "public, max-age=60", '{"n":7}');
    if (req.url === "/data/owner.json") return send(401, "application/json", "private, no-store", "{}");
    if (req.url === "/data/private.json") return send(200, "application/json", "private, no-store", "{}");
    if (req.url === "/api/broken") return send(502, "application/json", "no-store", "{}");
    if (req.url === "/api/auth/me") return send(200, "application/json", "public", "{}");
    return send(200, "text/html", "no-store", "<p>page</p>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`, kept = new Map();
  const browser = await pw.chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
  try {
    const seen = [];
    const load = async () => {
      const context = await browser.newContext({ serviceWorkers: "block" });
      await reuseReads(context, origin, kept);
      const page = await context.newPage(), statuses = [];
      page.on("response", (r) => statuses.push(`${r.status()} ${new URL(r.url()).pathname}`));
      await page.goto(origin + "/");
      seen.push(await page.evaluate(async () => {
        const got = {};
        for (const u of ["/data/a.json", "/data/owner.json", "/data/private.json", "/api/broken", "/api/auth/me"]) { const r = await fetch(u); got[u] = [r.status, await r.text()]; }
        return got;
      }));
      assert.ok(statuses.includes("401 /data/owner.json") && statuses.includes("502 /api/broken"), "the pass still sees refusals and server errors");
      await context.close();
    };
    await Promise.all([load(), load()]); await load();
    for (const got of seen) {
      assert.deepEqual(got["/data/a.json"], [200, '{"n":7}']);
      assert.deepEqual([got["/data/owner.json"][0], got["/api/broken"][0]], [401, 502]);
    }
    assert.equal(hits["/api/auth/me?data=a.json"], 1, "three page loads, one read of the public file");
    for (const u of ["/api/broken", "/data/owner.json", "/data/private.json"]) assert.ok(hits[u] >= 2, `${u} is not kept`);
    assert.equal(hits["/api/auth/me"], 3, "the sign-in check goes to the site every time");
  } finally { await browser.close(); server.close(); }
});

await t("a failed test keeps the assert message that the tail drops", () => {
  const out = ["node:internal/modules/run_main:123", "    triggerUncaughtException(", "    ^", "",
    "AssertionError [ERR_ASSERTION]: the print that reported this morning is marked Reported",
    "    at ok (file:///w/stonks/scripts/site-next-browser.mjs:147:30)", "    at file:///w/stonks/scripts/site-next-browser.mjs:176:7 {",
    "  generatedMessage: false,", "  code: 'ERR_ASSERTION',", "  actual: false,", "  expected: true,", "  operator: '==',", "  diff: 'simple'", "}", "", "Node.js v22.23.5"].join("\n");
  const d = failDetail(out);
  assert.match(d, /^AssertionError \[ERR_ASSERTION\]: the print that reported/);
  assert.match(d, /site-next-browser\.mjs:147/);
  assert.match(d, /Node\.js v22/);
  assert.equal(failDetail("TypeError: x is not a function\n  at y"), "TypeError: x is not a function\n  at y", "a short output is kept as is");
  assert.equal(failDetail("2 checks failed"), "2 checks failed", "no error line: the plain tail");
});

if (process.env.AUDIT_SMOKE_SHOW) for (const c of storeChecks) console.log(r(c.id).state.padEnd(5), c.id, "-", r(c.id).finding, process.env.AUDIT_SMOKE_SHOW === c.id ? JSON.stringify(r(c.id).items) : "");
await rm(dir, { recursive: true, force: true });
console.log(`${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
