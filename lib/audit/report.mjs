// Running the selected checks and shaping the report: new / still open /
// fixed against the previous report, the public log lines (ids, states and
// numeric counts only) and a Markdown copy for the Owner. Spec:
// docs/audit-pipeline.md.
import { STATES, STATE_RANK, worst } from "./util.mjs";
import { rulesTable } from "./rules.mjs";
import { inCheck } from "./touch.mjs";

export const AUDIT_REPORT_VERSION = 2;
// A carried result older than this is marked old on the page.
export const OLD_RESULT_HOURS = 36;
export const HISTORY_KEEP = 30;
const PER_CHECK_MS = { default: 10 * 60000, slow: 45 * 60000 };

function withTimeout(p, ms) {
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`timed out after ${Math.round(ms / 60000)} min`)), ms); })]).finally(() => clearTimeout(timer));
}

// Runs each check once; repo checks that start child processes run one at a
// time, everything else three at a time. A check that throws is a "fail"
// whose finding names the error class only (never a payload or secret).
export async function runChecks(ctx, checks, { onResult = () => {} } = {}) {
  const results = {};
  const one = async (c) => {
    const started = Date.now();
    let r;
    try { r = await withTimeout(inCheck(c.id, () => Promise.resolve().then(() => c.run(ctx))), c.slow ? PER_CHECK_MS.slow : PER_CHECK_MS.default); }
    catch (e) { r = { state: "fail", finding: `The check itself failed: ${String(e?.message || e).split("\n")[0].slice(0, 160)}` }; }
    if (!r || !STATES.includes(r.state)) r = { state: "fail", finding: "The check returned no result." };
    results[c.id] = { id: c.id, title: c.title, areas: c.areas, where: c.where, ...r, ms: Date.now() - started };
    onResult(results[c.id]);
  };
  const heavy = checks.filter((c) => (c.where === "repo" || c.where === "bench") && !c.light);
  const light = checks.filter((c) => !heavy.includes(c));
  const lane = async (list, n) => { let i = 0; await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) await one(list[i++]); })); };
  await Promise.all([lane(heavy, 1), lane(light, 3)]);
  return results;
}

const arr = (v) => (Array.isArray(v) ? v : []);
const isOpen = (r) => r && (r.state === "fail" || r.state === "warn");
// Compare with the previous report: a check that is warn/fail now and was
// pass/skip/absent before is new; warn/fail both times is still open (with
// days open); warn/fail before and pass now is fixed.
export function compareReports(results, previous) {
  const prev = previous?.results || {};
  const out = { new: [], stillOpen: [], fixed: [], worse: [], better: [] };
  for (const [id, r] of Object.entries(results)) {
    const p = prev[id];
    if (isOpen(r) && !isOpen(p)) out.new.push(id);
    else if (isOpen(r) && isOpen(p)) {
      out.stillOpen.push(id);
      if (STATE_RANK[r.state] > STATE_RANK[p.state]) out.worse.push(id);
      if (STATE_RANK[r.state] < STATE_RANK[p.state]) out.better.push(id);
    } else if (!isOpen(r) && isOpen(p) && r.state === "pass") out.fixed.push(id);
  }
  return out;
}
// When each open check was first seen open (carried across reports).
export function openSince(results, previous, nowIso) {
  const since = {};
  for (const [id, r] of Object.entries(results)) {
    if (!isOpen(r)) continue;
    since[id] = isOpen(previous?.results?.[id]) ? previous?.openSince?.[id] || previous?.finishedAt || nowIso : nowIso;
  }
  return since;
}

export function summarize(results) {
  const s = { pass: 0, warn: 0, fail: 0, skip: 0, total: 0 };
  for (const r of Object.values(results)) { s[r.state]++; s.total++; }
  s.state = worst(Object.values(results).map((r) => r.state), "pass");
  return s;
}

export function buildReport(ctx, { checks, results, coverage = null, preset, selection, judgment, startedAt, finishedAt }) {
  const previous = ctx.previous;
  const changes = compareReports(results, previous);
  const summary = summarize(results);
  // A narrow run keeps the previous results of checks it did not run, marked
  // with when they ran, so the report always shows the latest of each.
  const carried = {};
  for (const [id, r] of Object.entries(previous?.results || {})) if (!results[id]) carried[id] = { ...r, carried: true, ranAt: r.ranAt || previous.finishedAt };
  const fresh = Object.fromEntries(Object.entries(results).map(([id, r]) => [id, { ...r, ranAt: finishedAt }]));
  const openSinceMap = openSince(results, previous, finishedAt);
  // Checks retired from the registry are not carried forward.
  const known = new Set(ctx.registryIds || []);
  if (known.size) for (const id of Object.keys(carried)) if (!known.has(id)) delete carried[id];
  const all = { ...carried, ...fresh };
  const nowMs = Date.parse(finishedAt);
  const isOld = (r) => !!r.carried && Number.isFinite(Date.parse(r.ranAt)) && nowMs - Date.parse(r.ranAt) > OLD_RESULT_HOURS * 3600000;
  // Overall: the newest result of every check, whichever run it came from.
  const overall = { ...summarize(all), ranNow: Object.keys(fresh).length, carried: Object.keys(carried).length, old: Object.values(all).filter(isOld).length, registry: known.size || Object.keys(all).length };
  const row = { at: finishedAt, preset, commit: ctx.commit, ...summary, new: changes.new.length, fixed: changes.fixed.length, trigger: ctx.trigger || null,
    overallFail: overall.fail, overallWarn: overall.warn, overallPass: overall.pass, overallTotal: overall.total };
  const history = [row, ...(Array.isArray(previous?.history) ? previous.history : [])].slice(0, HISTORY_KEEP);
  const prs = arr(fresh["prs.merged"]?.rows ?? (previous?.prs || []));
  for (const id of Object.keys(all)) if (all[id].rows) { all[id] = { ...all[id] }; delete all[id].rows; }
  // What each check touched: this run's counts, else the counts from the run
  // it last ran in.
  const prevTouched = Object.fromEntries(arr(previous?.table).map((r) => [r.id, r.touched || null]));
  const touchedOf = (r) => (r.carried ? prevTouched[r.id] || null : coverage?.perCheck?.[r.id] || null);
  const cov = coverage || (previous?.coverage ? { ...previous.coverage, carried: true } : null);
  return {
    v: AUDIT_REPORT_VERSION, startedAt, finishedAt, commit: ctx.commit, baseline: ctx.baseline, preset, selection,
    origin: ctx.origin, has: ctx.has, summary, overall, changes, openSince: openSinceMap,
    judgment: judgment.map((j) => ({ id: j.id, title: j.title, areas: j.areas })),
    results: all,
    // One flat row per check (newest of each), so a reader that lists arrays
    // but caps object keys (the MCP, the report page) sees all of them.
    table: Object.values(all).map((r) => ({
      id: r.id, title: r.title, group: String(r.id || "").split(".")[0], where: r.where, state: r.state,
      finding: r.finding || "", items: Array.isArray(r.items) ? r.items.filter((i) => i.state === "fail" || i.state === "warn").length : 0,
      carried: !!r.carried, ranAt: r.ranAt || null, old: isOld(r), touched: touchedOf(r),
      openSince: (r.state === "fail" || r.state === "warn") ? openSinceMap?.[r.id] || previous?.openSince?.[r.id] || null : null,
    })),
    // The Owners' standing rules, each with the worst state of its checks.
    rules: rulesTable(all, prs),
    // Every PR merged in the last two weeks against the merge rules, with its
    // claimed outcome (from the newest prs.merged run).
    prs,
    // Every page, library file, data file, endpoint and test, with the checks
    // that touched it (lib/audit/coverage.mjs).
    coverage: cov,
    ran: checks.map((c) => c.id),
    history,
  };
}

// Public log: id, state and numeric counts only. No finding text, no items,
// and no dollar size of the paper book or rate of the Owner-only record: a
// value whose key ends in Usd, Pct or Rate stays in the Owner's report
// (2026-12-23).
const OWNER_VALUE = /(?:usd|pct|rate)$/i;
export function publicLines(report) {
  const lines = [];
  for (const id of report.ran) {
    const r = report.results[id];
    const counts = Object.entries(r.counts || {}).filter(([k, v]) => /^[A-Za-z0-9_]+$/.test(k) && !OWNER_VALUE.test(k) && (typeof v === "number" || typeof v === "boolean")).map(([k, v]) => `${k}=${v}`).join(" ");
    lines.push(`${r.state.toUpperCase().padEnd(4)} ${id}${counts ? "  " + counts : ""}`);
  }
  const s = report.summary;
  lines.push(`Audit ${report.preset || "custom"}: ${s.pass} pass, ${s.warn} warn, ${s.fail} fail, ${s.skip} skip; ${report.changes.new.length} new, ${report.changes.fixed.length} fixed.`);
  const o = report.overall;
  const t = report.coverage?.totals;
  if (t && !report.coverage.carried) lines.push(`Coverage: ${Object.entries(t).map(([k, v]) => `${k} ${v.touched}/${v.total} (${v.now} this run)`).join(", ")}.`);
  if (o) lines.push(`All ${o.total} checks (newest result of each): ${o.pass} pass, ${o.warn} warn, ${o.fail} fail, ${o.skip} skip; ${o.carried} carried from earlier runs, ${o.old} older than ${OLD_RESULT_HOURS} hours.`);
  return lines;
}

const md = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
export function reportMarkdown(report, { items = 8 } = {}) {
  const s = report.summary, c = report.changes;
  const out = [`# Audit ${report.preset || "custom"} — ${report.finishedAt.slice(0, 16).replace("T", " ")} UTC`, "",
    `${s.pass} pass, ${s.warn} warn, ${s.fail} fail, ${s.skip} skip. New: ${c.new.join(", ") || "none"}. Fixed: ${c.fixed.join(", ") || "none"}.`, "",
    `Commit ${String(report.commit || "").slice(0, 7)}; ran ${report.ran.length} checks.`, ""];
  const order = (a, b) => STATE_RANK[b.state] - STATE_RANK[a.state] || a.id.localeCompare(b.id);
  const rows = report.ran.map((id) => report.results[id]).sort(order);
  for (const st of ["fail", "warn", "pass", "skip"]) {
    const list = rows.filter((r) => r.state === st);
    if (!list.length) continue;
    out.push(`## ${st[0].toUpperCase() + st.slice(1)} (${list.length})`, "");
    for (const r of list) {
      const since = report.openSince?.[r.id];
      out.push(`- **${r.id}** — ${md(r.finding)}${since && since !== report.finishedAt ? ` _(open since ${since.slice(0, 10)})_` : c.new.includes(r.id) ? " _(new)_" : ""}`);
      if (st === "fail" || st === "warn") for (const it of (r.items || []).filter((i) => i.state !== "pass").slice(0, items)) out.push(`  - ${md(it.subject)}: ${md(it.detail)}`);
    }
    out.push("");
  }
  if (report.overall) { const o = report.overall; out.splice(3, 0, `All ${o.total} checks (newest result of each): ${o.pass} pass, ${o.warn} warn, ${o.fail} fail, ${o.skip} skip; ${o.carried} carried, ${o.old} older than ${OLD_RESULT_HOURS} hours.`, ""); }
  if (report.rules?.length) {
    out.push("## Standing rules", "");
    for (const r of report.rules) out.push(`- ${r.state.toUpperCase()} **${r.id}** — ${md(r.text)} _(${md(r.source)}; ${r.checks.join(", ") || r.review || "judgment"})_${r.finding ? ` ${md(r.finding)}` : ""}`);
    out.push("");
  }
  if (report.prs?.length) {
    out.push("## Merged PRs (last two weeks)", "", "| PR | Merged | Result | Problems | Claimed outcome |", "|---|---|---|---|---|");
    for (const p of report.prs) out.push(`| #${p.number} ${md(p.title)} | ${String(p.mergedAt || "").slice(0, 16).replace("T", " ")} | ${p.state} | ${md(p.problems.join("; "))} | ${md(p.claims)} |`);
    out.push("");
  }
  if (report.judgment?.length) out.push("## Judgment checks for the skill", "", ...report.judgment.map((j) => `- ${j.id} — ${j.title}`), "");
  return out.join("\n");
}
