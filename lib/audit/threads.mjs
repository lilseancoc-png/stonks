// The thread and PR audit (docs/audit-pipeline.md, "Threads and PRs"): every
// pull request merged in the last two weeks, held to the Owners' merge rules
// (checks passed, CHANGELOG line, the AI cost check stated when a change can
// move a pick or an engine, no merge in a build window, a test beside
// library changes, the thread's own audit stated) and followed by the first Daily build after it. The PR's
// own summary lines ride along as its claimed outcome, so a Claude session
// (review.threads in the mingstreet-audit skill) can hold each thread's
// claim against what happened. Read-only GitHub REST reads; nothing is
// posted. The rows stay in the Owner-only report; the public log prints
// counts only.
import { pass, warn, skip, result, arr, worst, etClock, sessionForDate } from "./util.mjs";

export const PR_WINDOW_DAYS = 14;
export const PR_MAX = 60;
// Build windows, ET minutes of the day (no merge inside them). A merge while a
// job runs makes it refuse to publish ("source branch moved"), which throws
// away its AI spend: the Brief (08:30), transcripts (09:00, 19:00) and each
// Daily build (10:00, 11:00, 13:30, 15:30, 16:10). Builds take 8 to 13
// minutes, so each window is 15 minutes; the two Top Picks runs keep 20.
// Widened from the two Top Picks windows on 2026-12-04 (cost review).
export const MERGE_WINDOWS = Object.freeze([
  [510, 525], [540, 555], [600, 615], [660, 680], [810, 825], [930, 950], [970, 985], [1140, 1155],
]);
// Before the widening a merge was held only to the two Top Picks windows, so a
// PR is judged by the rule of its own day (#989 merged at 10:07 ET on 12-03).
export const MERGE_WINDOWS_WIDE_FROM = "2026-12-04T05:00:00Z"; // 2026-12-04 00:00 ET
export const MERGE_WINDOWS_BEFORE = Object.freeze([[660, 680], [930, 950]]);
// Files whose change can move a pick, an engine trade or the AI bill.
const PICK_OR_ENGINE = [/^lib\/top-picks-/, /^lib\/event-play\.mjs$/, /^lib\/engines\//, /^lib\/self-loop\//, /^lib\/macro-context\.mjs$/, /^lib\/news-/, /^lib\/grade-v2\.mjs$/, /^lib\/ai-/, /^lib\/owner-controls\.mjs$/, /^lib\/webull-mirror\.mjs$/, /^scripts\/build\.mjs$/, /^scripts\/regen-picks\.mjs$/, /^\.github\/workflows\/daily\.yml$/];
const COST_WORDS = /\b(?:AI )?cost(?: check)?\b|\$0\b|no (?:new )?AI call|zero AI/i;
const TEST_FILE = /^scripts\/[^/]*(?:smoke|browser|selftest|test)[^/]*\.mjs$|^test\//;
const LIB_CODE = /^(?:lib|api)\/.*\.(?:mjs|js)$/;
const GENERATED = new Set(["app.js", "index.html", "styles.css"]);
// Owner rule (2026-12-01): every thread audits its own work when it is done,
// roadmap and review threads included. A PR states that audit in its body: an
// "Audits" heading, "Audit 1 / 2", "audited twice", "audit pass", "self-audit",
// "two audits". A PR merged before the rule is not held to it.
export const SELF_AUDIT_FROM = "2026-12-01T05:00:00Z"; // 2026-12-01 00:00 ET
const AUDIT_WORDS = /^#+\s*(?:self[- ]?)?audits?\b|\baudit(?:s|ed)?\b[^\n]{0,40}?\b(?:pass(?:es|ed)?|twice|found|clean|fixed|[12]|one|two)\b|\b(?:two|second|first|self[- ]?|post[- ]work)\s*audits?\b/im;
export function statesAudit(text) { return AUDIT_WORDS.test(String(text || "")); }

export function inMergeWindow(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  const c = etClock(ms);
  if (!sessionForDate(c.date)?.open) return false;
  const min = c.minute;
  const windows = ms >= Date.parse(MERGE_WINDOWS_WIDE_FROM) ? MERGE_WINDOWS : MERGE_WINDOWS_BEFORE;
  return windows.some(([a, b]) => min >= a && min < b);
}

// The PR body's first summary lines (its claimed outcome), plain text, short.
export function claimsOf(body) {
  const lines = String(body || "").split(/\r?\n/).map((l) => l.trim());
  const out = [];
  let inSummary = false;
  for (const l of lines) {
    if (/^#+\s/.test(l)) { if (out.length) break; inSummary = /summary|what|why|change/i.test(l); continue; }
    if (/^🤖|^https:\/\/claude\.ai|^---$|^Co-Authored-By/i.test(l)) continue;
    if (!l) continue;
    if (inSummary || /^[-*]\s/.test(l) || !out.length) out.push(l.replace(/^[-*]\s+/, "").replace(/[*`_]/g, ""));
    if (out.join(" ").length > 400) break;
  }
  return out.slice(0, 5).join(" · ").slice(0, 400);
}

// One PR's rule checks from its files, body, checks and the next Daily build.
// changelogText: the CHANGELOG on main (root file plus the monthly archives).
// A PR whose number is there has its line even when a later PR wrote it.
export function assessPr(pr, { files = [], checks = null, afterMerge = null, changelogText = "" } = {}) {
  const names = files.map((f) => f.filename || f).filter(Boolean);
  const flags = {};
  flags.ci = checks == null ? { state: "skip", detail: "could not read" } : checks.bad ? { state: "warn", detail: `${checks.bad} of ${checks.total} checks failed` } : checks.total ? { state: "pass", detail: `${checks.total} checks passed` } : { state: "skip", detail: "no checks ran" };
  const substantive = names.some((f) => !GENERATED.has(f) && !/^research\//.test(f) && !/^docs\//.test(f) && f !== "CHANGELOG.md");
  const changelog = names.some((f) => f === "CHANGELOG.md" || /^docs\/changelog\//.test(f));
  const laterLine = !changelog && pr.number != null && new RegExp(`#${pr.number}(?!\\d)`).test(String(changelogText || ""));
  flags.changelog = !substantive ? { state: "pass", detail: "docs or data only" } : changelog ? { state: "pass", detail: "CHANGELOG updated" } : laterLine ? { state: "pass", detail: "CHANGELOG line written by a later PR" } : { state: "warn", detail: "no CHANGELOG line" };
  const moves = names.filter((f) => PICK_OR_ENGINE.some((re) => re.test(f)));
  flags.cost = !moves.length ? { state: "pass", detail: "touches no pick, engine or AI code" } : COST_WORDS.test(`${pr.title}\n${pr.body || ""}`) ? { state: "pass", detail: "cost check stated" } : { state: "warn", detail: `changes ${moves.length} pick/engine/AI file(s) with no cost check in the PR` };
  flags.window = inMergeWindow(pr.merged_at) ? { state: "warn", detail: "merged during a build window" } : { state: "pass", detail: "outside the build windows" };
  const lib = names.filter((f) => LIB_CODE.test(f));
  flags.tests = !lib.length ? { state: "pass", detail: "no library code" } : names.some((f) => TEST_FILE.test(f)) ? { state: "pass", detail: "tests changed with the code" } : { state: "warn", detail: `${lib.length} library file(s) changed with no test change` };
  flags.after = !afterMerge ? { state: "skip", detail: "no Daily build since" } : ["success", "skipped", "neutral"].includes(afterMerge.conclusion) ? { state: "pass", detail: `next Daily build ${afterMerge.conclusion}` } : { state: "warn", detail: `next Daily build ${afterMerge.conclusion || afterMerge.status} (check whether this PR caused it)`, run: afterMerge.id };
  flags.audit = !(Date.parse(pr.merged_at) >= Date.parse(SELF_AUDIT_FROM)) ? { state: "skip", detail: "merged before the self-audit rule (2026-12-01)" } : statesAudit(`${pr.title}\n${pr.body || ""}`) ? { state: "pass", detail: "own audit stated" } : { state: "warn", detail: "no audit of its own work stated in the PR" };
  const state = worst(Object.values(flags).map((f) => f.state), "pass");
  return {
    number: pr.number, title: String(pr.title || "").slice(0, 160), author: pr.user?.login || null,
    mergedAt: pr.merged_at, url: pr.html_url || null, files: names.length, state,
    ci: flags.ci.state, changelog: flags.changelog.state, cost: flags.cost.state, window: flags.window.state, tests: flags.tests.state, after: flags.after.state, audit: flags.audit.state,
    problems: Object.entries(flags).filter(([, f]) => f.state === "warn" || f.state === "fail").map(([k, f]) => `${k}: ${f.detail}`),
    claims: claimsOf(pr.body),
  };
}

function checksSummary(runs, status) {
  const list = arr(runs?.check_runs).filter((r) => r.status === "completed");
  const statuses = arr(status?.statuses);
  const bad = list.filter((r) => !["success", "neutral", "skipped"].includes(r.conclusion)).length + statuses.filter((s) => ["failure", "error"].includes(s.state)).length;
  return { total: list.length + statuses.length, bad };
}

export async function prsMerged(ctx) {
  if (!ctx.has.github) return skip("No GitHub access in this run.");
  const repo = ctx.github.repo;
  let pulls;
  try { pulls = arr(await ctx.github.get(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100`)); }
  catch { return warn("Could not list pull requests."); }
  const since = ctx.now - PR_WINDOW_DAYS * 86400000;
  const merged = pulls.filter((p) => p.merged_at && Date.parse(p.merged_at) >= since).sort((a, b) => Date.parse(b.merged_at) - Date.parse(a.merged_at)).slice(0, PR_MAX);
  if (!merged.length) return pass(`No pull request merged in the last ${PR_WINDOW_DAYS} days.`, { counts: { prs: 0 }, rows: [] });
  let daily = [];
  try { daily = arr((await ctx.github.get(`/repos/${repo}/actions/workflows/daily.yml/runs?branch=main&per_page=100`)).workflow_runs); } catch { daily = []; }
  let changelogText = "";
  try {
    const { readFileSync, readdirSync, existsSync } = await import("node:fs");
    const root = new URL("../../", import.meta.url);
    changelogText = readFileSync(new URL("CHANGELOG.md", root), "utf8");
    const dir = new URL("docs/changelog/", root);
    if (existsSync(dir)) for (const f of readdirSync(dir)) if (/\.md$/.test(f)) changelogText += "\n" + readFileSync(new URL(f, dir), "utf8");
  } catch { /* no CHANGELOG read: every PR is judged by its own files */ }
  const rows = [];
  for (const pr of merged) {
    let files = [], checks = null;
    try { files = arr(await ctx.github.get(`/repos/${repo}/pulls/${pr.number}/files?per_page=100`)); } catch { files = []; }
    try {
      const sha = pr.head?.sha;
      const [runs, status] = await Promise.all([ctx.github.get(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`), ctx.github.get(`/repos/${repo}/commits/${sha}/status`).catch(() => null)]);
      checks = checksSummary(runs, status);
    } catch { checks = null; }
    const mergedMs = Date.parse(pr.merged_at);
    const after = daily.filter((r) => r.status === "completed" && Date.parse(r.created_at) > mergedMs).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0] || null;
    rows.push(assessPr(pr, { files, checks, afterMerge: after, changelogText }));
  }
  const n = (k, st = "warn") => rows.filter((r) => r[k] === st).length;
  const counts = { prs: rows.length, flagged: rows.filter((r) => r.state !== "pass" && r.state !== "skip").length, noCostCheck: n("cost"), noChangelog: n("changelog"), inWindow: n("window"), ciFailed: n("ci"), noTests: n("tests"), dailyFailedAfter: n("after"), noAudit: n("audit") };
  const items = rows.filter((r) => r.state === "warn" || r.state === "fail").map((r) => ({ subject: `#${r.number}`, state: r.state, detail: r.problems.join("; ").slice(0, 400) }));
  const finding = items.length
    ? `${items.length} of ${rows.length} PRs merged in ${PR_WINDOW_DAYS} days broke a merge rule (${counts.noCostCheck} no cost check, ${counts.noChangelog} no CHANGELOG, ${counts.inWindow} in a build window, ${counts.ciFailed} failed checks, ${counts.noTests} no test change, ${counts.dailyFailedAfter} followed by a failed Daily build, ${counts.noAudit} no stated audit).`
    : `All ${rows.length} PRs merged in ${PR_WINDOW_DAYS} days kept the merge rules.`;
  return result(items.length ? "warn" : "pass", finding, { counts, items, rows });
}
