// The audit check registry: every scripted check's id, areas, where it runs,
// the files whose change makes it worth re-running (since-last), and the
// function. The judgment checks (review.*) are listed for the
// mingstreet-audit skill; the script never runs them. Spec:
// docs/audit-pipeline.md.
import * as R from "./repo.mjs";
import * as S from "./store.mjs";
import * as W from "./site.mjs";
import * as M from "./math.mjs";
import * as G from "./github.mjs";
import { prsMerged } from "./threads.mjs";
import { RULE_CHECKS } from "./rules.mjs";
import { nodeScript, tail, pass, fail, skip } from "./util.mjs";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export const AREAS = Object.freeze({
  ui: "UI", qol: "QoL", sorting: "Sorting", "cross-platform": "Cross platform", labeling: "Data labeling",
  integration: "Data integration", stack: "Data stack", providers: "Data providers", integrity: "Data integrity",
  structure: "Data structure", code: "Code review", logic: "Logic", math: "Math formulas", forward: "Forward looking",
  biases: "Biases", psychology: "Psychology", risk: "Risk analysis", strategies: "Strategies", testing: "Testing",
  cost: "Cost checks", bugs: "Bugs", implementation: "Implementation", improvements: "Site improvements", audits: "Audits", rules: "Standing rules",
});

async function uiLayout(ctx) {
  const env = ctx.playwright ? { PLAYWRIGHT_MODULE: ctx.playwright } : {};
  if (!ctx.playwright && !existsSync(resolve(ctx.root, "node_modules/playwright"))) return skip("Playwright is not installed (set PLAYWRIGHT_MODULE)");
  // Reuse the browser suite's run when it already ran in this audit.
  const suite = ctx.memo.get("suite:browser");
  if (suite) {
    const { rows } = await suite;
    const row = rows.find((r) => /layout-check-browser/.test(r.subject));
    if (row) return row.state === "pass" ? pass("Every page holds its layout at phone and desktop width, light and dark (synthetic data).") : fail("The layout check fails.", { detail: row.detail });
  }
  const r = await nodeScript(["scripts/layout-check-browser.mjs"], { timeoutMs: 900000, env });
  if (r.code === 0) return pass("Every page holds its layout at phone and desktop width, light and dark (synthetic data).");
  return fail("The layout check fails.", { detail: tail(r.out, 10) });
}

const D = (id, title, areas, where, run, touches = [], extra = {}) => Object.freeze({ id, title, areas, where, run, touches, ...extra });
const LIB = ["lib/**", "scripts/**", "api/**"];
const RENDER = ["scripts/render/**", "app.js", "index.html", "styles.css", "js/**", "i18n/**"];
const PICKS = ["lib/top-picks-*.mjs", "lib/event-play.mjs", "scripts/build.mjs", "lib/track-record-*.mjs", "lib/self-loop/**"];
const ENG = ["lib/engines/**", "lib/webull-*.mjs", "lib/owner-controls.mjs"];

export const CHECKS = Object.freeze([
  // --- code and tests (repo) ---
  D("code.syntax", "Every JavaScript file parses", ["testing", "code"], "repo", R.codeSyntax, ["**/*.mjs", "**/*.js"]),
  D("code.smokes", "Every unit and smoke test passes", ["testing", "code"], "repo", R.codeSmokes, LIB, { slow: true }),
  D("code.browser", "Every browser test passes", ["testing", "ui"], "repo", R.codeBrowser, [...RENDER, ...LIB], { slow: true }),
  D("code.owner-scope", "Owner-scope fingerprints match", ["implementation", "code"], "repo", R.codeOwnerScope, LIB),
  D("code.picks-isolation", "Top Picks unchanged by unrelated work", ["implementation", "logic"], "repo", R.codePicksIsolation, LIB),
  D("code.risk-cost", "No new AI, network or cost surface", ["cost", "code"], "repo", R.codeRiskCost, ["**"]),
  D("code.vercel-bundle", "Deployed functions ship every file they read", ["implementation", "bugs"], "repo", R.codeVercelBundle, ["api/**", "lib/**", ".vercelignore"]),
  D("code.catalog", "Site catalog and site map match the pages", ["implementation", "structure"], "repo", R.codeCatalog, ["scripts/render/site-map.mjs", "lib/site-catalog/**"]),
  D("code.i18n", "Translations keep every slot", ["ui", "labeling"], "repo", R.codeI18n, ["i18n/**"]),
  D("code.deps", "No known critical dependency advisory", ["code", "risk"], "repo", R.codeDeps, ["package.json", "package-lock.json"]),
  D("code.docs-drift", "CLAUDE.md numbers match the code", ["implementation", "audits"], "repo", R.codeDocsDrift, ["CLAUDE.md", "lib/**", "scripts/build.mjs"]),
  D("code.duplicates", "Duplicated math and rules still match", ["math", "code"], "repo", R.codeDuplicates, ["lib/**", "scripts/render/**", "api/**"]),
  D("code.dead", "No new unused settings, env names or exports", ["code", "implementation"], "repo", R.codeDead, ["lib/**", ".github/**"]),
  D("test.gaps", "No new library file without a test", ["testing"], "repo", R.testGaps, ["lib/**", "scripts/*-smoke.mjs"]),
  D("logic.contradictions", "Settings, caps and defaults agree", ["logic"], "repo", R.logicContradictions, ["lib/owner-settings.mjs", "lib/engines/config.mjs", "lib/top-picks-config.mjs"]),
  D("data.writers", "Each data key has one owner", ["stack", "integrity"], "repo", R.dataWriters, ["lib/data-ownership.mjs", "scripts/sync-data.mjs"]),
  D("math.known-answers", "Formulas reproduce textbook answers", ["math", "testing"], "repo", M.mathKnownAnswers, ["lib/greeks.mjs", "scripts/render/app-js.mjs", "lib/labs/**", "lib/track-record-stats.mjs", "lib/iv-richness.mjs"]),
  // --- data (store) ---
  D("data.freshness", "Every page's data is current", ["stack", "bugs"], "store", S.dataFreshness, [], { quick: true }),
  D("data.feeds", "Engine data feeds read ok", ["integration", "stack"], "store", S.dataFeeds, [], { quick: true }),
  D("data.source-health", "Every source ok, none bad three days", ["providers", "integrity"], "store", S.dataSourceHealth),
  D("data.population", "Payload row counts hold", ["stack", "integrity"], "store", S.dataPopulation),
  D("data.producer-errors", "No producer reports an error", ["integrity", "bugs"], "store", S.dataProducerErrors),
  D("data.bars", "Price bars are believable and current", ["integrity"], "store", S.dataBars),
  D("data.history-quality", "Long history passes its quality checks", ["structure", "integrity"], "store", S.dataHistoryQuality),
  D("data.storage", "Storage size and growth", ["stack", "cost"], "store", S.dataStorage),
  D("data.structure", "Main files keep shape and size", ["structure"], "store", S.dataStructure),
  D("data.integration", "Every source reaches a page and is stored", ["integration"], "store", async (ctx) => {
    const repoItems = await R.dataIntegrationRepo(ctx), b = await S.dataIntegrationStore(ctx);
    const unread = repoItems.filter((i) => i.state !== "pass");
    const items = [...unread, ...(b.items || []).filter((i) => i.state !== "pass")];
    const st = b.state === "fail" ? "fail" : unread.length || b.state === "warn" ? "warn" : "pass";
    const finding = `${unread.length ? `${unread.length} of ${repoItems.length} sources are read by no page, MCP dataset or engine.` : `All ${repoItems.length} sources reach a page, the MCP or an engine.`}${b.state === "skip" ? "" : " " + b.finding}`;
    return { state: st, finding, items, counts: { sources: repoItems.length, unread: unread.length, ...(b.counts || {}) } };
  }, ["lib/source-health.mjs", "lib/site-catalog/**", "lib/mcp/tools.mjs"]),
  D("providers.health", "Each data provider answers", ["providers"], "store", S.providersHealth),
  D("integrity.crosscheck", "The same number agrees across files", ["integrity"], "store", S.integrityCrosscheck),
  D("math.recompute", "Stored figures match a recompute", ["math", "integrity"], "store", S.mathRecompute, PICKS),
  // --- engines and picks ---
  D("engines.rules", "Engine trades keep caps and lists", ["strategies", "logic", "risk"], "store", S.enginesRules, ENG),
  D("engines.open-count", "Open trade counts agree", ["strategies", "integrity"], "store", S.enginesOpenCount, ENG, { quick: true }),
  D("engines.webull", "Webull mirror holds what the record holds", ["strategies", "integration"], "store", S.enginesWebull, ENG),
  D("engines.opposite-bets", "No stock held on both sides", ["risk", "strategies"], "store", S.enginesOppositeBets),
  D("engines.bench", "Bench known-answer and look-ahead checks", ["testing", "forward", "strategies"], "bench", M.enginesBench, ["lib/engines/**", "scripts/engines-backtest.mjs"], { slow: true }),
  D("picks.runs", "Today's Top Picks runs published", ["strategies", "bugs"], "github", S.picksRuns, [], { quick: true }),
  D("picks.roster", "The roster keeps its rules", ["strategies", "logic"], "store", S.picksRoster, PICKS),
  D("picks.track-record", "The record never shrinks; rule notes exist", ["strategies", "integrity"], "store", S.picksTrackRecord, PICKS),
  D("picks.grade-cache", "No pick reuses an old grade", ["strategies", "cost"], "store", S.picksGradeCache, PICKS),
  // --- labels and site (live site) ---
  D("labels.events", "News event labels are valid", ["labeling"], "store", S.labelsEvents, ["lib/news-events.mjs"]),
  D("labels.text", "No raw undefined / NaN on public pages", ["labeling", "ui", "bugs"], "site", W.labelsText, RENDER),
  D("labels.units", "No doubled or broken units", ["labeling", "ui"], "site", W.labelsUnits, RENDER),
  D("ui.layout", "Every page holds its layout (synthetic data)", ["ui", "cross-platform"], "repo", uiLayout, RENDER, { slow: true }),
  D("ui.sorting", "Sorted tables read in order", ["sorting", "ui"], "site", W.uiSorting, RENDER),
  D("ui.qol", "Titles, named controls, alt text, load time", ["qol", "ui"], "site", W.uiQol, RENDER),
  D("ui.cross-platform", "Desktop, phone and Safari widths", ["cross-platform", "ui"], "site", W.uiCrossPlatform, RENDER),
  D("bugs.console", "Public pages throw no errors", ["bugs", "ui"], "site", W.bugsConsole, RENDER),
  D("data.access", "Owner data refuses a visitor", ["risk", "integrity"], "site", W.dataAccess, ["lib/premium-keys.mjs", "api/**", "middleware.js"]),
  D("ops.mcp", "Live endpoints and the MCP answer", ["cross-platform", "bugs"], "site", W.opsMcp, ["api/**", "lib/mcp/**"]),
  // --- cost and ops ---
  D("cost.ai", "AI spend within the daily budget (Owner Settings, $4.50)", ["cost"], "store", S.costAi, [], { quick: true }),
  D("cost.vercel", "Deploys within Vercel's daily cap", ["cost"], "github", G.costVercel),
  D("ops.workflows", "Every workflow's latest run passed", ["bugs", "audits"], "github", S.opsWorkflows, [], { quick: true }),
  D("ops.issues", "No alert issue open", ["bugs", "audits"], "github", G.opsIssues, [], { quick: true }),
  D("ops.branches", "No stale pull requests", ["audits"], "github", G.opsBranches),
  D("ops.switches", "Owner settings off their defaults", ["audits", "logic"], "store", S.opsSwitches),
  D("bugs.logs", "No error lines in workflow logs", ["bugs"], "store", S.bugsLogs),
  // --- forward, bias, psychology, risk, strategy ---
  D("forward.lookahead", "No trade sees data after its entry", ["forward", "biases"], "store", S.forwardLookahead, [...PICKS, ...ENG]),
  D("forward.calendar", "The next two weeks are dated", ["forward"], "store", S.forwardCalendar),
  D("forward.calibration", "Stated chances grade honestly", ["forward", "math"], "store", S.forwardCalibration),
  D("bias.side", "No side loses beyond chance", ["biases"], "store", S.biasSide),
  D("bias.model-vs-real", "Modeled P&L vs real fills", ["biases", "strategies"], "store", S.biasModelVsReal),
  D("bias.overfit", "No book good only by luck", ["biases"], "store", S.biasOverfit),
  D("bias.survivorship", "Dropped names are not counted", ["biases"], "store", S.biasSurvivorship),
  D("psych.overrides", "Owner controls not changed in a hurry", ["psychology"], "store", S.psychOverrides),
  D("psych.journal", "Journal calls get marked", ["psychology"], "store", S.psychJournal),
  D("psych.reactive", "No rule change straight after losses", ["psychology", "logic"], "repo", S.psychReactive),
  D("risk.book", "The paper book's exposure", ["risk"], "store", S.riskBook),
  D("risk.stress", "Past sell-offs at today's exposure", ["risk"], "store", S.riskStress),
  D("strategy.scorecard", "No engine loses on 30+ closes", ["strategies"], "store", S.strategyScorecard),
  // --- threads and the Owners' standing rules (lib/audit/threads.mjs, rules.mjs) ---
  D("prs.merged", "Merged PRs kept the merge rules", ["audits", "code", "cost"], "github", prsMerged, [], { quick: true, light: true }),
  ...RULE_CHECKS.map((r) => D(r.id, r.text, ["rules", "audits"], r.where || "repo", r.run, r.touches || [], { quick: true, light: true, rule: true })),
]);

// Judgment checks: run by the mingstreet-audit skill, never by the script.
export const JUDGMENT = Object.freeze([
  ["review.ui", "Owner pages and public pages look right", ["ui", "qol", "sorting", "cross-platform"]],
  ["review.labels", "Labels and units read correctly", ["labeling"]],
  ["review.stack", "Data stack design and integration", ["stack", "integration", "structure"]],
  ["review.providers", "Provider reliability and alternatives", ["providers"]],
  ["review.sources", "Numbers match their outside sources", ["integrity"]],
  ["review.prs", "Recent merged PRs for bugs", ["code", "logic", "bugs"]],
  ["review.threads", "Each thread's work does what the thread said, and the thread audited it when done", ["audits", "rules"]],
  ["review.code", "Code quality and test coverage", ["code", "testing", "implementation"]],
  ["review.logic", "Engine and pick logic is sound", ["logic"]],
  ["review.math", "Formulas match their intent", ["math"]],
  ["review.news", "Upcoming events the book is exposed to", ["forward"]],
  ["review.biases", "Biases in picks and tests", ["biases"]],
  ["review.psychology", "Decision habits", ["psychology"]],
  ["review.risk", "Book risk read", ["risk"]],
  ["review.strategies", "Strategy performance and fixes", ["strategies"]],
  ["review.theses", "Top Picks theses hold up", ["strategies"]],
  ["review.cost", "Cost against value", ["cost"]],
  ["review.improvements", "Site improvement ideas", ["improvements"]],
  ["review.followups", "Earlier findings followed up", ["audits"]],
  ["review.audit", "Audit of this audit", ["audits"]],
].map(([id, title, areas]) => Object.freeze({ id, title, areas, where: "judgment" })));

export const PRESETS = Object.freeze({
  quick: CHECKS.filter((c) => c.quick).map((c) => c.id),
  full: CHECKS.map((c) => c.id),
  deep: CHECKS.map((c) => c.id),
  "since-last": null,
});

// A glob as a regex: ** any path, * any name part.
const globRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$");

// Selection from a preset, areas, id prefixes or exact ids (comma lists).
// changedFiles is used only for since-last.
export function selectChecks({ preset = null, ids = [], areas = [], changedFiles = null } = {}) {
  const want = new Set();
  const all = CHECKS.map((c) => c.id);
  if (preset && preset !== "since-last") {
    if (!PRESETS[preset]) throw new Error(`Unknown preset "${preset}". Presets: ${Object.keys(PRESETS).join(", ")}`);
    PRESETS[preset].forEach((id) => want.add(id));
  }
  if (preset === "since-last") {
    PRESETS.quick.forEach((id) => want.add(id));
    if (changedFiles == null) all.forEach((id) => want.add(id));
    else for (const c of CHECKS) if (c.touches.some((g) => changedFiles.some((f) => globRe(g).test(f)))) want.add(c.id);
  }
  for (const a of areas) {
    if (!AREAS[a]) throw new Error(`Unknown area "${a}". Areas: ${Object.keys(AREAS).join(", ")}`);
    CHECKS.filter((c) => c.areas.includes(a)).forEach((c) => want.add(c.id));
  }
  for (const raw of ids) {
    const id = raw.trim(); if (!id) continue;
    if (id.startsWith("review.")) continue; // judgment: the skill runs these
    const exact = all.includes(id), group = all.filter((x) => x.startsWith(id.replace(/\.?\*?$/, "") + "."));
    if (!exact && !group.length) throw new Error(`Unknown check "${id}".`);
    (exact ? [id] : group).forEach((x) => want.add(x));
  }
  if (!want.size) PRESETS.quick.forEach((id) => want.add(id));
  return CHECKS.filter((c) => want.has(c.id));
}
export const judgmentFor = (selected, preset) => (preset === "deep" ? JUDGMENT : JUDGMENT.filter((j) => j.areas.some((a) => selected.some((c) => c.areas.includes(a)))));
