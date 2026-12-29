// Repo checks: run anywhere from a clone, no secrets, no network (code.deps
// asks npm's advisory database). See docs/audit-pipeline.md.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { pageSwitchesOff } from "../page-settings.mjs";
import {
  ROOT, nodeScript, runCommand, tail, failDetail, pool, git, readText, listFiles, trackedFiles,
  pass, warn, fail, skip, result, fromItems, worst, num,
} from "./util.mjs";

// Commands from scripts/audit-checks.mjs (the existing discovery of every
// test and verify command). Never run: claude-live-smoke needs a live key.
const NEVER_RUN = /claude-live-smoke/;
async function listedCommands(mode) {
  const r = await nodeScript(["scripts/audit-checks.mjs", `--${mode}`, "--list"], { timeoutMs: 60000 });
  if (r.code !== 0) throw new Error(`audit-checks --list failed: ${tail(r.out, 2)}`);
  return JSON.parse(r.out.slice(r.out.indexOf("{"))).checks;
}
const label = (c) => [...Object.entries(c.extraEnv || {}).map(([k, v]) => `${k}=${v}`), ...c.args].join(" ");

// Run a command list in parallel, judged by exit code only (some smokes print
// "N passed" and still exit 1). Results are cached so a later check reuses them.
async function runSuite(ctx, mode, { parallel, timeoutMs, retryTimeoutMs = timeoutMs, env = {} }) {
  const key = "suite:" + mode;
  if (ctx.memo.has(key)) return ctx.memo.get(key);
  const p = (async () => {
    let checks = await listedCommands(mode);
    const skipped = [];
    checks = checks.filter((c) => {
      const l = label(c);
      if (NEVER_RUN.test(l)) { skipped.push({ subject: l, why: "needs a live API key" }); return false; }
      if (ctx.shallow && /audit-fix-proof/.test(l)) { skipped.push({ subject: l, why: "needs full git history" }); return false; }
      return true;
    });
    if (ctx.filter) checks = checks.filter((c) => ctx.filter.test(label(c)));
    const once = async (c, ms) => {
      const r = await nodeScript(c.args, { timeoutMs: ms, env: { NODE_OPTIONS: "--unhandled-rejections=strict", ...c.extraEnv, ...env } });
      return { subject: label(c), state: r.code === 0 && !r.timedOut ? "pass" : "fail", ms: r.ms, detail: r.code === 0 ? null : (r.timedOut ? `timed out after ${Math.round(ms / 1000)} s` : failDetail(r.out)) };
    };
    const rows = await pool(checks, parallel, (c) => once(c, timeoutMs));
    // A test that fails while others run beside it gets one more run on its own,
    // so a busy runner (timeouts, timing asserts) is not reported as a broken test.
    if (parallel > 1) {
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].state !== "fail") continue;
        const again = await once(checks[i], retryTimeoutMs);
        if (again.state === "pass") rows[i] = { ...again, state: "flaky", detail: `failed with tests running ${parallel} at a time (${String(rows[i].detail || "").split("\n").pop().slice(0, 120)}), passed alone` };
        else rows[i] = { ...again, detail: again.detail };
      }
    }
    return { rows, skipped };
  })();
  ctx.memo.set(key, p);
  return p;
}
// Book every test file a suite ran to the current check (the coverage map).
const scriptOf = (label) => String(label || "").split(" ").find((a) => /\.m?js$/.test(a)) || null;
function touchTests(ctx, rows) { for (const r of rows) { const f = scriptOf(r.subject); if (f) ctx.touch?.("test", f); } }
function suiteResult({ rows, skipped }, what) {
  const failed = rows.filter((r) => r.state === "fail");
  const flaky = rows.filter((r) => r.state === "flaky");
  const slow = rows.filter((r) => r.ms > 120000).map((r) => r.subject.split(" ").pop());
  const counts = { commands: rows.length, passed: rows.length - failed.length - flaky.length, failed: failed.length, flaky: flaky.length, skipped: skipped.length };
  const items = [...failed, ...flaky.map((r) => ({ ...r, state: "warn" })), ...skipped.map((s) => ({ subject: s.subject, state: "skip", detail: s.why }))];
  const names = (list) => `${list.slice(0, 4).map((f) => f.subject.split("/").pop()).join(", ")}${list.length > 4 ? "…" : ""}`;
  const finding = failed.length
    ? `${failed.length} of ${rows.length} ${what} failed: ${names(failed)}${flaky.length ? `; ${flaky.length} more passed only on a second run alone` : ""}`
    : flaky.length
      ? `${rows.length - flaky.length} ${what} passed; ${flaky.length} passed only on a second run alone: ${names(flaky)}`
      : `${rows.length} ${what} passed${skipped.length ? `, ${skipped.length} skipped` : ""}${slow.length ? `; slow: ${slow.slice(0, 3).join(", ")}` : ""}`;
  return result(failed.length ? "fail" : flaky.length ? "warn" : "pass", finding, { counts, items });
}

export async function codeSyntax(ctx) {
  const r = await nodeScript(["scripts/audit-checks.mjs", "--syntax"], { timeoutMs: 600000, env: { AUDIT_OUTPUT: resolve(ctx.tmp, "syntax") } });
  const bad = (r.out.match(/^\d+\/\d+ FAIL .*$/gm) || []).map((l) => l.replace(/^\d+\/\d+ FAIL /, "").replace(/ \(\d+ms\)$/, ""));
  const total = /"total":\s*(\d+)/.exec(r.out)?.[1];
  if (r.code === 0) return pass(`${total || "All"} JavaScript files parse`, { counts: { files: num(total) } });
  return fail(`${bad.length || "Some"} file(s) do not parse`, { counts: { files: num(total), failed: bad.length }, items: bad.map((b) => ({ subject: b, state: "fail" })) });
}

export async function codeSmokes(ctx) {
  const suite = await runSuite(ctx, "unit", { parallel: 6, timeoutMs: 240000 });
  touchTests(ctx, suite.rows);
  return suiteResult(suite, "test commands");
}

// Pull requests never regenerate app.js / styles.css; the next scheduled build
// does. Between a render merge and that build the shipped files trail their
// renderer, and browser tests of the newest page code fail on the old files.
// Returns the stale file names (empty when both match), or null when unreadable.
export async function shippedRenderLag() {
  try {
    const [app, css] = await Promise.all(["app.js", "styles.css"].map((f) => readFile(resolve(ROOT, f), "utf8")));
    const { renderAppJs } = await import("../../scripts/render/app-js.mjs");
    const { renderStylesCss } = await import("../../scripts/render/styles-css.mjs");
    // A page switch the Owner turned off is not a stale file: compare with it off.
    const off = pageSwitchesOff({ "app.js": app, "styles.css": css }).filter((key) => !process.env[key]);
    try {
      for (const key of off) process.env[key] = "0";
      return [renderAppJs() !== app && "app.js", renderStylesCss() !== css && "styles.css"].filter(Boolean);
    } finally { for (const key of off) delete process.env[key]; }
  } catch { return null; }
}

export async function codeBrowser(ctx) {
  if (!ctx.playwright && !existsSync(resolve(ROOT, "node_modules/playwright"))) return skip("Playwright is not installed (set PLAYWRIGHT_MODULE)");
  const env = ctx.playwright ? { PLAYWRIGHT_MODULE: ctx.playwright } : {};
  const suite = await runSuite(ctx, "browser", { parallel: 3, timeoutMs: 420000, retryTimeoutMs: 900000, env });
  touchTests(ctx, suite.rows);
  const res = suiteResult(suite, "browser test commands");
  if (res.state !== "fail") return res;
  // Failures while the shipped files trail their renderer are expected until
  // the next build: report them as a warning that names the reason, so a real
  // break still shows as a fail once the build has regenerated the files.
  const stale = await shippedRenderLag();
  if (!stale?.length) return res;
  const note = `shipped ${stale.join(" and ")} trail${stale.length > 1 ? "" : "s"} the renderer; the next build regenerates ${stale.length > 1 ? "them" : "it"}, then re-check`;
  return result("warn", `${res.finding} (${note})`, { counts: { ...res.counts, staleShipped: stale.length }, items: res.items.map((i) => (i.state === "fail" ? { ...i, state: "warn" } : i)) });
}

// One script, judged by exit code.
function scriptCheck(args, okText, badText, { timeoutMs = 240000, env = {}, skipWhen = null } = {}) {
  return async (ctx) => {
    const why = skipWhen && skipWhen(ctx);
    if (why) return skip(why);
    const r = await nodeScript(typeof args === "function" ? args(ctx) : args, { timeoutMs, env });
    if (r.code === 0 && !r.timedOut) return pass(okText(r));
    return fail(badText(r), { detail: tail(r.out, 12) });
  };
}

export const codeOwnerScope = scriptCheck(["scripts/owner-scope-smoke.mjs"],
  () => "Producer, storage, grading and broker files match their saved fingerprints",
  () => "A fingerprinted file changed without its owner-scope update (run owner-scope-smoke --update after a deliberate change)");

export const codePicksIsolation = scriptCheck((ctx) => ["scripts/top-picks-isolation-check.mjs", ...(ctx.baseline ? [ctx.baseline] : [])],
  () => "Top Picks output unchanged against the baseline",
  () => "Top Picks output moved against the baseline",
  { timeoutMs: 300000, skipWhen: (ctx) => ctx.shallow && !ctx.baseline ? "Shallow clone with no baseline commit" : null });

export async function codeRiskCost(ctx) {
  const args = ["scripts/risk-cost-check.mjs", ...(ctx.baseline ? [ctx.baseline] : [])];
  const r = await nodeScript(args, { timeoutMs: 180000 });
  if (/skip/i.test(r.out) && r.code === 0 && !ctx.baseline) return skip("No baseline in this clone");
  if (r.code === 0) return pass(ctx.baseline ? `No new AI or network call sites, workflows, functions or dependencies since ${ctx.baseline.slice(0, 7)}` : "No new cost surface against main");
  return warn(`Cost surface changed since ${ctx.baseline ? ctx.baseline.slice(0, 7) : "the branch point"}: review before merge`, { detail: tail(r.out, 14) });
}

export const codeVercelBundle = scriptCheck(["scripts/vercel-bundle-check.mjs"],
  () => "Every deployed function packs the files it reads", () => "A deployed function reads a file Vercel will not pack");

export async function codeCatalog() {
  const items = [];
  for (const [args, what] of [[["scripts/site-catalog.mjs", "--check"], "site catalog"], [["scripts/site-map-smoke.mjs"], "site map"]]) {
    const r = await nodeScript(args, { timeoutMs: 120000 });
    items.push({ subject: what, state: r.code === 0 ? "pass" : "fail", detail: r.code === 0 ? null : failDetail(r.out, 6) });
  }
  return fromItems(items, "Site catalog, site map and MCP feature list agree", (bad) => `${bad.map((b) => b.subject).join(" and ")} out of step (run node scripts/site-catalog.mjs)`);
}

export const codeI18n = scriptCheck(["scripts/i18n-build.mjs", "--check"],
  () => "Every translation slot matches its English key", () => "Translation slots no longer match their English keys");

export async function codeDeps() {
  const r = await runCommand("npm", ["audit", "--json", "--omit=dev"], { timeoutMs: 120000 });
  let meta;
  try { meta = JSON.parse(r.out.slice(r.out.indexOf("{"))).metadata?.vulnerabilities; } catch { meta = null; }
  if (!meta) return skip("npm audit did not answer (offline?)");
  const counts = { critical: meta.critical || 0, high: meta.high || 0, moderate: meta.moderate || 0, low: meta.low || 0 };
  const line = `${counts.critical} critical, ${counts.high} high, ${counts.moderate} moderate`;
  return result(counts.critical ? "fail" : counts.high ? "warn" : "pass", `Known vulnerable packages: ${line}`, { counts });
}

// Facts CLAUDE.md states that code can contradict. Each reads both sides.
const WORDS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40 };
const ONES = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
// "twenty-seven" -> 27; a plain word through WORDS; anything else as written.
const wordNum = (w) => { if (!w) return null; const [a, b] = String(w).toLowerCase().split("-"); return b && WORDS[a] && ONES[b] ? WORDS[a] + ONES[b] : WORDS[a] ?? ONES[a] ?? w; };
export async function codeDocsDrift() {
  const doc = (await readText("CLAUDE.md")) || "";
  const items = [];
  const claim = (subject, docValue, codeValue, note = "") => items.push({
    subject, state: docValue == null ? "warn" : String(docValue) === String(codeValue) ? "pass" : "warn",
    detail: docValue == null ? `CLAUDE.md does not state it (code: ${codeValue})${note}` : `CLAUDE.md ${docValue}, code ${codeValue}${note}`,
  });
  const { OWNER_PAGE_IDS, SPORTS_PAGE_IDS } = await import("../owner-access-policy.mjs");
  const ownerWord = /most research is public, while ([\w-]+) internal destinations are Owner-only/.exec(doc)?.[1];
  claim("Owner page count", wordNum(ownerWord), OWNER_PAGE_IDS.filter((id) => !SPORTS_PAGE_IDS.includes(id)).length, " (Sports pages left out)");
  const { researchUniverse } = await import("../site-catalog/universe.mjs");
  claim("Covered symbol count", /curated (\d+)-symbol list/.exec(doc)?.[1] ?? null, researchUniverse.length);
  const { OWNER_SETTINGS } = await import("../owner-settings.mjs");
  const dflt = (k) => OWNER_SETTINGS.find((d) => d.key === k)?.default;
  const range = /each order moved inside the Owner's stock order range at the engine price \(\$([\d,]+) to \$([\d,]+)/.exec(doc);
  claim("Webull stock order range", range ? `${range[1]}-${range[2]}` : null, `${dflt("WEBULL_STOCK_MIN_USD").toLocaleString("en-US")}-${dflt("WEBULL_STOCK_MAX_USD").toLocaleString("en-US")}`);
  const build = (await readText("scripts/build.mjs")) || "";
  const codeMax = /AI_THESIS_CACHE_MAX_MINUTES \?\? (\d+)/.exec(build)?.[1];
  const codeSwing = /AI_THESIS_MIN_REFRESH_MINUTES \?\? (\d+)/.exec(build)?.[1];
  claim("Top Picks grade cache, exact reuse (minutes)", /Reuse expires\s+after (\d+) minutes by default/.exec(doc)?.[1] ?? null, codeMax);
  claim("Top Picks grade cache, stable-guard reuse (minutes)", doc.includes("AI_THESIS_MIN_REFRESH_MINUTES") ? codeSwing : null, codeSwing, " (CLAUDE.md says scheduled builds always refresh)");
  const { FEEDS } = await import("../data-checks.mjs");
  const feedWord = /checks the ([\w-]+) feeds the strategy engines read/.exec(doc)?.[1];
  claim("Engine feeds data-checked", wordNum(feedWord), FEEDS.length);
  const fnCap = /under Vercel Hobby's (\d+)-function limit/.exec(doc)?.[1] ?? null;
  const fns = await deployedFunctions();
  items.push({ subject: "Vercel functions vs the cap", state: fns.length <= Number(fnCap || 12) ? "pass" : "fail", detail: `${fns.length} deployed of ${fnCap || 12}` });
  return fromItems(items, "CLAUDE.md agrees with code on every checked fact", (bad) => `${bad.length} CLAUDE.md fact(s) disagree with code: ${bad.map((b) => b.subject).join("; ")}`);
}

// api/ files Vercel deploys (.vercelignore leaves the dormant ones out).
export async function deployedFunctions() {
  const ignore = ((await readText(".vercelignore")) || "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  return trackedFiles(["api/*.js", "api/**/*.js"]).filter((f) => !ignore.includes(f) && !f.split("/").some((p) => p.startsWith("_")));
}

// Copies of one rule that must match (CLAUDE.md "Math is duplicated on purpose").
export async function codeDuplicates(ctx) {
  const items = [];
  const read = async (p) => (await readText(p)) || "";
  const [build, yahoo, appjs, greeks, quotes] = await Promise.all(["scripts/build.mjs", "lib/yahoo.mjs", "scripts/render/app-js.mjs", "lib/greeks.mjs", "api/quotes.js"].map(read));
  const band = (t) => num(/const STRIKE_BAND = ([\d.]+)/.exec(t)?.[1]);
  items.push({ subject: "STRIKE_BAND build.mjs vs lib/yahoo.mjs", state: band(build) != null && band(build) === band(yahoo) ? "pass" : "fail", detail: `${band(build)} vs ${band(yahoo)}` });
  const fnBody = (t, name) => { const i = t.search(new RegExp(`function ${name}\\s*\\(`)); return i < 0 ? "" : t.slice(i, i + 700); };
  const consts = (t) => (t.match(/\d+\.\d{4,}/g) || []).sort().join(",");
  const a = consts(fnBody(appjs, "ncdf")), b = consts(fnBody(greeks, "ncdf"));
  items.push({ subject: "ncdf constants app.js vs lib/greeks.mjs", state: a && a === b ? "pass" : "fail", detail: a === b ? "same" : `${a} vs ${b}` });
  // Both quote routes take their move from one helper, and that helper measures
  // a pre-market price from the last close, not from two closes back (2026-12-18:
  // the old check only tested that the two routes agreed, so it passed while both
  // counted yesterday's move twice).
  const usesMove = /export function yahooQuoteMove\(/.test(yahoo) && /yahooQuoteMove\(q\)/.test(yahoo.slice(yahoo.indexOf("export async function fetchQuote"))) && /yahooQuoteMove\(q\)/.test(quotes);
  let baseState = "fail", baseDetail = null;
  try {
    const { yahooQuoteMove } = await import(pathToFileURL(resolve(ROOT, "lib/yahoo.mjs")).href);
    const pre = yahooQuoteMove({ marketState: "PRE", regularMarketPrice: 110, regularMarketPreviousClose: 100, preMarketPrice: 121 });
    const post = yahooQuoteMove({ marketState: "POST", regularMarketPrice: 110, regularMarketPreviousClose: 100, postMarketPrice: 121 });
    const near = (a, b) => a != null && Math.abs(a - b) < 1e-9;
    baseState = near(pre.prevClose, 110) && near(pre.changePct, 10) && near(post.prevClose, 100) && near(post.changePct, 21) ? "pass" : "fail";
    baseDetail = baseState === "pass" ? null : `pre ${pre.prevClose}/${pre.changePct}, post ${post.prevClose}/${post.changePct}`;
  } catch (err) { baseDetail = String(err?.message || err).slice(0, 80); }
  items.push({ subject: "Pre/post spot change baseline lib/yahoo.mjs vs api/quotes.js", state: usesMove && baseState === "pass" ? "pass" : "fail",
    detail: !usesMove ? "a quote route does not use yahooQuoteMove" : baseDetail });
  // Pair smokes that compare a page copy with its server rule.
  const pairs = ["iv-richness-smoke", "pattern-recognition-smoke", "sports-team-smoke", "sports-pick-smoke", "gamma-squeeze-smoke", "views-smoke"];
  for (const p of pairs) {
    if (!existsSync(resolve(ROOT, `scripts/${p}.mjs`))) continue;
    const r = await nodeScript([`scripts/${p}.mjs`], { timeoutMs: 180000 });
    items.push({ subject: p, state: r.code === 0 ? "pass" : "fail", detail: r.code === 0 ? null : tail(r.out, 4) });
  }
  return fromItems(items, `${items.length} duplicated rules and pair tests agree`, (bad) => `${bad.length} duplicated rule(s) drifted: ${bad.map((x) => x.subject).join("; ")}`);
}

// Import graph of the repo's own modules (relative imports only).
export async function importGraph(files) {
  const graph = new Map();
  await pool(files, 16, async (f) => {
    const text = (await readText(f)) || "";
    const deps = new Set();
    for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g)) {
      deps.add(relative(ROOT, resolve(ROOT, dirname(f), m[1])));
    }
    for (const m of text.matchAll(/new URL\(\s*["'](\.{1,2}\/[^"']+\.m?js)["']/g)) deps.add(relative(ROOT, resolve(ROOT, dirname(f), m[1])));
    graph.set(f, [...deps]);
  });
  return graph;
}
export const isTest = (f) => /^scripts\/.*(-smoke|-browser|-selftest)\.mjs$/.test(f);

// Env vars a workflow or Owner Settings sets that no code reads; lib exports
// nothing imports.
export async function codeDead(ctx) {
  const files = trackedFiles(["*.mjs", "*.js"]).filter((f) => !f.startsWith("js/vendor/") && f !== "app.js");
  const texts = new Map(await pool(files, 16, async (f) => [f, (await readText(f)) || ""]));
  const all = [...texts.values()].join("\n");
  const items = [];
  // 1. Workflow env names nobody reads.
  const native = /^(GH_TOKEN|GITHUB_|RUNNER_|R2_|CI$|NODE_|HOME$|PATH$|TZ$|PLAYWRIGHT_)/;
  for (const wf of await listFiles(".github/workflows", /\.yml$/)) {
    const yml = (await readText(`.github/workflows/${wf}`)) || "";
    for (const m of yml.matchAll(/^\s+([A-Z][A-Z0-9_]{2,}):\s*\$\{\{/gm)) {
      const name = m[1];
      if (native.test(name)) continue;
      const usedInYml = new RegExp(`\\$\\{?${name}\\b|env\\.${name}\\b`).test(yml.replace(m[0], ""));
      if (!usedInYml && !new RegExp(`\\b${name}\\b`).test(all)) items.push({ subject: `${wf}: ${name}`, state: "warn", detail: "set by the workflow, read by no code" });
    }
  }
  // 2. Owner Settings keys no code reads (outside the catalog and its tests).
  const { OWNER_SETTINGS } = await import("../owner-settings.mjs");
  const others = [...texts].filter(([f]) => f !== "lib/owner-settings.mjs" && !isTest(f)).map(([, t]) => t).join("\n");
  for (const d of OWNER_SETTINGS) if (!others.includes(d.key)) items.push({ subject: `Owner Setting ${d.key}`, state: "warn", detail: "in the catalog, read by no code" });
  // 3. lib exports nothing else mentions (informational).
  const unused = [];
  for (const [f, t] of texts) {
    if (!f.startsWith("lib/")) continue;
    for (const m of t.matchAll(/^export (?:async )?(?:function|const|class) ([A-Za-z_$][\w$]*)/gm)) {
      const name = m[1], re = new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`);
      let used = false;
      for (const [g, u] of texts) { if (g !== f && re.test(u)) { used = true; break; } }
      if (!used) unused.push(`${f}: ${name}`);
    }
  }
  const prevUnused = ctx.previous?.results?.["code.dead"]?.counts?.unusedExports;
  const grew = prevUnused != null && unused.length > prevUnused;
  if (grew) items.push({ subject: "Unused lib exports", state: "warn", detail: `${unused.length}, up from ${prevUnused}` });
  const st = worst(items.map((i) => i.state), "pass");
  return result(st, `${items.filter((i) => i.subject.includes(": ") && !i.subject.startsWith("Owner")).length} unread workflow env names, ${items.filter((i) => i.subject.startsWith("Owner Setting")).length} unread Owner Settings, ${unused.length} lib exports nothing imports`,
    { counts: { unusedExports: unused.length }, items: [...items, ...unused.slice(0, 120).map((u) => ({ subject: u, state: "pass", detail: "export not imported elsewhere" }))] });
}

// Libraries no test reaches, and tests no CI step runs.
export async function testGaps(ctx) {
  const files = trackedFiles(["*.mjs", "*.js"]).filter((f) => !f.startsWith("js/vendor/"));
  const graph = await importGraph(files);
  const seen = new Set(), stack = files.filter(isTest);
  while (stack.length) { const f = stack.pop(); if (seen.has(f)) continue; seen.add(f); for (const d of graph.get(f) || []) stack.push(d); }
  const libs = files.filter((f) => f.startsWith("lib/") && f.endsWith(".mjs"));
  const untested = libs.filter((f) => !seen.has(f));
  // Tests that no workflow step or npm script runs.
  const pkg = JSON.parse((await readText("package.json")) || "{}");
  const ran = [JSON.stringify(pkg.scripts || {}), ...(await Promise.all((await listFiles(".github/workflows", /\.yml$/)).map((w) => readText(`.github/workflows/${w}`))))].join("\n");
  const tests = files.filter(isTest);
  const notInCi = tests.filter((t) => !ran.includes(t.replace(/^scripts\//, "")));
  const prev = ctx.previous?.results?.["test.gaps"]?.counts;
  const grew = prev && (untested.length > prev.untestedLibs);
  return result(grew ? "warn" : "pass",
    `${untested.length} of ${libs.length} lib modules reached by no test; ${notInCi.length} of ${tests.length} tests run by no npm script or workflow${grew ? ` (untested libs up from ${prev.untestedLibs})` : ""}`,
    { counts: { untestedLibs: untested.length, libs: libs.length, testsNotInCi: notInCi.length, tests: tests.length },
      items: [...untested.map((f) => ({ subject: f, state: "pass", detail: "no test imports it" })), ...notInCi.slice(0, 60).map((f) => ({ subject: f, state: "pass", detail: "no npm script or workflow runs it" }))] });
}

// A setting with two values, or caps that cannot all hold.
export async function logicContradictions() {
  const { OWNER_SETTINGS } = await import("../owner-settings.mjs");
  const by = Object.fromEntries(OWNER_SETTINGS.map((d) => [d.key, d]));
  const items = [];
  for (const d of OWNER_SETTINGS) {
    if (d.kind === "number" && Number.isFinite(d.default) && (d.min != null && d.default < d.min || d.max != null && d.default > d.max)) items.push({ subject: d.key, state: "fail", detail: `default ${d.default} outside ${d.min}-${d.max}` });
  }
  const le = (a, b) => { if (by[a] && by[b] && Number(by[a].default) > Number(by[b].default) && Number(by[b].default) !== 0) items.push({ subject: `${a} <= ${b}`, state: "fail", detail: `${by[a].default} > ${by[b].default}` }); };
  le("WEBULL_STOCK_MIN_USD", "WEBULL_STOCK_MAX_USD");
  le("ENGINES_SHARES_MAX_USD", "ACCOUNT_LIMIT_SHARES_USD");
  le("WEBULL_STOCK_MAX_USD", "ACCOUNT_LIMIT_SHARES_USD");
  le("ENGINES_PUT_MAX_QTY", "ENGINES_MAX_QTY");
  le("WEBULL_PICKS_PUT_MAX_QTY", "WEBULL_PICKS_MAX_QTY");
  le("ENGINES_PUT_MAX_PREMIUM_USD", "ENGINES_MAX_PREMIUM_USD");
  le("WEBULL_PICKS_PUT_MAX_PREMIUM_USD", "WEBULL_PICKS_MAX_PREMIUM_USD");
  // Code defaults that read the same env var: `!== "0"` is default on,
  // `=== "1"` default off; `Number(process.env.X ?? N)` a number default.
  const files = trackedFiles(["lib/*.mjs", "lib/**/*.mjs", "scripts/build.mjs", "api/**/*.js"]);
  const code = (await Promise.all(files.map((f) => readText(f).then((t) => [f, t || ""]))));
  for (const d of OWNER_SETTINGS) {
    const k = d.key.replace(/[^A-Z0-9_]/g, "");
    for (const [f, t] of code) {
      if (f === "lib/owner-settings.mjs") continue;
      if (d.kind === "switch") {
        if (d.default === true && new RegExp(`env\\.${k}\\s*===\\s*["']1["']`).test(t) && !new RegExp(`env\\.${k}\\s*!==\\s*["']0["']`).test(t)) items.push({ subject: d.key, state: "warn", detail: `${f} treats it as off unless "1", the setting defaults to on` });
        if (d.default === false && new RegExp(`env\\.${k}\\s*!==\\s*["']0["']`).test(t)) items.push({ subject: d.key, state: "warn", detail: `${f} treats it as on unless "0", the setting defaults to off` });
      } else if (d.kind === "number" && Number.isFinite(d.default)) {
        for (const m of t.matchAll(new RegExp(`env\\.${k}\\s*(?:\\?\\?|\\|\\|)\\s*["']?(-?\\d+(?:\\.\\d+)?)`, "g"))) {
          if (Number(m[1]) !== Number(d.default)) items.push({ subject: d.key, state: "warn", detail: `${f} defaults to ${m[1]}, the setting to ${d.default}` });
        }
      }
    }
  }
  return fromItems(items, `${OWNER_SETTINGS.length} Owner Settings: defaults in range, caps consistent, code defaults agree`, (bad) => `${bad.length} setting or cap contradiction(s): ${bad.slice(0, 4).map((b) => b.subject).join("; ")}`);
}

// Two writers for one file; a carried key nothing reads.
export async function dataWriters() {
  const own = await import("../data-ownership.mjs");
  const items = [];
  const overlap = (a, b, what) => { const x = [...a].filter((k) => b.has(k)); if (x.length) items.push({ subject: what, state: "fail", detail: x.join(", ") }); };
  overlap(own.REQUEST_TIME_EXCLUSIVE_KEYS, own.SCANNER_EXCLUSIVE_KEYS, "request-time keys also scanner-exclusive");
  overlap(new Set(own.OPTIONAL_BAKE_KEYS), own.REQUEST_TIME_EXCLUSIVE_KEYS, "bake keys also request-time");
  const exclusive = new Map();
  for (const o of own.SCANNER_OWNERS) for (const k of own.keysForScannerOwner(o)) {
    if (!own.SCANNER_EXCLUSIVE_KEYS.has(k)) continue;
    if (exclusive.has(k) && exclusive.get(k) !== o) items.push({ subject: k, state: "fail", detail: `exclusive to both ${exclusive.get(k)} and ${o}` });
    exclusive.set(k, o);
  }
  for (const k of own.REQUEST_TIME_EXCLUSIVE_KEYS) if (own.isBakeOwnedKey(k)) items.push({ subject: k, state: "fail", detail: "request-time key also counted as bake-owned" });
  const code = (await Promise.all(trackedFiles(["lib/*.mjs", "lib/**/*.mjs", "scripts/*.mjs", "api/**/*.js"]).filter((f) => f !== "lib/data-ownership.mjs" && !isTest(f)).map((f) => readText(f)))).join("\n");
  for (const k of own.OPTIONAL_BAKE_KEYS) if (!code.includes(k)) items.push({ subject: k, state: "warn", detail: "carried bake key that no code names (read before the wipe?)" });
  return fromItems(items, "One writer per file; every carried bake key is read by code", (bad) => `${bad.length} ownership problem(s): ${bad.slice(0, 3).map((b) => b.subject).join("; ")}`,
    { counts: { requestTime: own.REQUEST_TIME_EXCLUSIVE_KEYS.size, scannerExclusive: own.SCANNER_EXCLUSIVE_KEYS.size, optionalBake: own.OPTIONAL_BAKE_KEYS.length } });
}

// The data feeds (source-health rows and engine feeds) with no page, MCP
// dataset or engine reading them.
export async function dataIntegrationRepo() {
  const { SOURCES } = await import("../source-health.mjs");
  const { SOURCE_KEYS } = await import("../site-catalog/feature-sources.mjs");
  const { FEATURE_DATASETS } = await import("../mcp/tools.mjs");
  const served = new Set([...Object.values(SOURCE_KEYS), ...Object.values(FEATURE_DATASETS).flatMap((d) => Object.values(d))]);
  const render = (await Promise.all(trackedFiles(["scripts/render/*.mjs", "js/*.js"]).map((f) => readText(f)))).join("\n");
  const engines = (await Promise.all(trackedFiles(["lib/engines/*.mjs"]).map((f) => readText(f)))).join("\n");
  // A source the bake reads to make other outputs (the risk-free rate, the
  // long-history cache) counts as integrated. Lists of keys are not readers.
  const LISTS = /^(lib\/(source-health|data-ownership|premium-keys|update-checker-catalog|public-data-policy)\.mjs|lib\/audit\/|scripts\/.*-(smoke|browser)\.mjs)/;
  const code = (await Promise.all(trackedFiles(["lib/**/*.mjs", "scripts/*.mjs"]).filter((f) => !LISTS.test(f)).map((f) => readText(f)))).join("\n");
  const items = [];
  for (const s of SOURCES) {
    const key = s.key;
    // ".synthetic" rows are fetch steps inside the bake, not stored files.
    if (/\.synthetic$/.test(key)) { items.push({ subject: `${s.id} (${key})`, state: "pass", detail: "a fetch step inside the bake, not a stored file" }); continue; }
    const reached = served.has(key) || render.includes(key) || engines.includes(key) || key === "manifest.json";
    const used = !reached && code.split(key).length > 2;
    items.push({ subject: `${s.id} (${key})`, state: reached || used ? "pass" : "warn", detail: reached ? null : used ? "read by the bake to make other outputs" : "no page, MCP dataset, engine or bake step reads this file" });
  }
  return items;
}

// Rule changes made right after a losing streak (git log + track record).
export async function ruleChanges(ctx, days = 45) {
  if (ctx.shallow) return null;
  const since = new Date(ctx.now - days * 86400000).toISOString().slice(0, 10);
  const out = git(["log", `--since=${since}`, "--name-only", "--format=@@%H|%cI|%s", "--", "lib/top-picks-config.mjs", "lib/top-picks-caps.mjs", "lib/engines/config.mjs", "lib/engines/signals.mjs", "lib/event-play.mjs"]);
  if (out == null) return null;
  return out.split("@@").filter((b) => b.trim()).map((b) => {
    const [head, ...files] = b.split("\n");
    const [sha, at, ...s] = head.split("|");
    return { sha, at, date: at, subject: s.join("|"), files: files.map((f) => f.trim()).filter(Boolean) };
  });
}
