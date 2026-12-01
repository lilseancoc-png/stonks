#!/usr/bin/env node
// The on-demand audit (docs/audit-pipeline.md): runs a preset, areas or
// single checks from lib/audit/checks.mjs and writes the Owner-only report.
// Read-only: no data write except the report itself, no order, no AI call.
//
//   node scripts/audit-suite.mjs                         quick preset
//   node scripts/audit-suite.mjs --preset full
//   node scripts/audit-suite.mjs --ids data.freshness,engines --areas risk
//   node scripts/audit-suite.mjs --preset since-last     checks touched since the last report
//   node scripts/audit-suite.mjs --list                  the registry
// Options: --data DIR (a hydrated data/ folder instead of R2), --no-site,
// --no-github, --origin URL, --previous FILE, --baseline SHA, --out FILE
// (private report JSON), --md FILE, --write-report (save audit-report.json to
// the store; R2 only), --public (print only ids, states and counts),
// --exit-zero (exit 0 even when a check fails), --trigger NAME (what started
// the run: manual, schedule or merge; shown in the report's history).
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECKS, JUDGMENT, AREAS, PRESETS, selectChecks, judgmentFor } from "../lib/audit/checks.mjs";
import { createContext, loadPrevious, AUDIT_REPORT_KEY } from "../lib/audit/context.mjs";
import { runChecks, buildReport, publicLines, reportMarkdown } from "../lib/audit/report.mjs";
import { git } from "../lib/audit/util.mjs";
import { buildCoverage } from "../lib/audit/coverage.mjs";

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null; };
const list = (n) => (opt(n) || "").split(",").map((s) => s.trim()).filter(Boolean);

if (flag("list")) {
  for (const c of CHECKS) console.log(`${c.id.padEnd(27)} ${c.where.padEnd(7)} ${c.areas.join(",").padEnd(28)} ${c.title}${c.quick ? "  [quick]" : ""}`);
  for (const j of JUDGMENT) console.log(`${j.id.padEnd(27)} ${"skill".padEnd(7)} ${j.areas.join(",").padEnd(28)} ${j.title}`);
  console.log(`\n${CHECKS.length} scripted + ${JUDGMENT.length} judgment checks. Presets: ${Object.keys(PRESETS).join(", ")}. Areas: ${Object.keys(AREAS).join(", ")}.`);
  process.exit(0);
}

const publicOnly = flag("public");
const say = (...a) => { if (!publicOnly) console.log(...a); };
const preset = opt("preset") || (!opt("ids") && !opt("areas") ? "quick" : null);
const tmp = await mkdtemp(join(tmpdir(), "stonks-audit-"));
const started = new Date().toISOString();
let code = 0;
try {
  const ctx = await createContext({
    dataDir: opt("data"), origin: opt("origin"), baseline: opt("baseline"),
    site: !flag("no-site"), githubOk: !flag("no-github"), quick: preset === "quick",
    tmp, filter: opt("filter") ? new RegExp(opt("filter")) : null,
    log: (m) => say(m),
  });
  ctx.tmp = tmp;
  ctx.filter = opt("filter") ? new RegExp(opt("filter")) : null;
  ctx.previous = await loadPrevious(ctx, opt("previous"));
  ctx.registryIds = CHECKS.map((c) => c.id);
  ctx.trigger = /^[a-z_-]{1,24}$/.test(opt("trigger") || "") ? opt("trigger") : null;
  if (!ctx.baseline && ctx.previous?.commit) ctx.baseline = ctx.previous.commit;
  let changed = null;
  if (preset === "since-last" && ctx.previous?.commit && !ctx.shallow) {
    const out = git(["diff", "--name-only", `${ctx.previous.commit}`, "HEAD"]);
    changed = out == null ? null : out.split("\n").filter(Boolean);
  }
  const checks = selectChecks({ preset, ids: list("ids"), areas: list("areas"), changedFiles: changed });
  const judgment = judgmentFor(checks, preset);
  say(`Audit: ${checks.length} checks (${preset || "custom"}); store ${ctx.has.store ? ctx.store.backend || "yes" : "no"}, site ${ctx.has.site ? ctx.origin : "off"}, GitHub ${ctx.has.github ? "yes" : "no"}, bench ${ctx.has.bench ? "yes" : "no"}.`);
  const results = await runChecks(ctx, checks, { onResult: (r) => say(`${r.state.toUpperCase().padEnd(4)} ${r.id}  ${r.finding}  (${Math.round(r.ms / 1000)} s)`) });
  const finishedAt = new Date().toISOString();
  let coverage = null;
  try { coverage = await buildCoverage({ touches: ctx.touches.list(), results, previous: ctx.previous?.coverage, finishedAt, registry: ctx.registryIds, checks }); }
  catch (e) { say(`Coverage map not built: ${String(e?.message || e).split("\n")[0].slice(0, 120)}`); }
  const report = buildReport(ctx, { checks, results, coverage, preset, selection: { ids: list("ids"), areas: list("areas"), changed: changed ? changed.length : null }, judgment, startedAt: started, finishedAt });
  if (publicOnly) publicLines(report).forEach((l) => console.log(l));
  else console.log("\n" + publicLines(report).at(-1));
  if (opt("out")) await writeFile(opt("out"), JSON.stringify(report, null, 1));
  if (opt("md")) await writeFile(opt("md"), reportMarkdown(report));
  if (flag("write-report")) {
    if (!ctx.store || ctx.store.backend !== "r2") console.log("No R2 store; report not saved.");
    else {
    await ctx.store.put(AUDIT_REPORT_KEY, Buffer.from(JSON.stringify(report)));
    const back = await ctx.store.get(AUDIT_REPORT_KEY);
    if (!back || JSON.parse(back.toString("utf8")).finishedAt !== report.finishedAt) throw new Error("The saved report did not read back.");
    console.log("Saved the Owner-only report.");
    }
  }
  if (report.summary.fail && !flag("exit-zero")) code = 1;
} catch (e) {
  console.error("The audit could not run: " + String(e?.message || e).split("\n")[0].slice(0, 200));
  code = 2;
} finally {
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
}
process.exit(code);
