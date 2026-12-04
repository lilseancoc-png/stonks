// Checks that read GitHub's API (read-only): alert issues, stale branches and
// pull requests, and production deploys against Vercel Hobby's daily cap.
import { pass, warn, skip, result, fromItems, arr, etDate, git } from "./util.mjs";

const needGithub = (ctx) => (ctx.has.github ? null : skip("No GitHub access in this run."));
export const ALERT_LABELS = ["ai-health", "data-health", "top-picks-run", "stale-prs"];

export async function opsIssues(ctx) {
  const no = needGithub(ctx); if (no) return no;
  const items = [];
  for (const label of ALERT_LABELS) {
    try {
      const list = arr(await ctx.github.get(`/repos/${ctx.github.repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=20`)).filter((i) => !i.pull_request);
      for (const i of list) {
        const days = (ctx.now - Date.parse(i.created_at)) / 86400000;
        items.push({ subject: `#${i.number} ${label}`, state: label === "stale-prs" ? "warn" : days > 2 ? "fail" : "warn", detail: `open ${Math.round(days * 10) / 10} days` });
      }
    } catch { items.push({ subject: label, state: "warn", detail: "could not list issues" }); }
  }
  if (items.length && items.every((i) => i.detail === "could not list issues")) return warn("Could not read GitHub issues.");
  if (!items.length) return pass("No alert issue is open (AI health, data health, Top Picks runs, stale PRs).", { counts: { open: 0 } });
  return fromItems(items, "", (bad) => `${bad.length} alert issue(s) open.`, { counts: { open: items.length } });
}

export async function opsBranches(ctx) {
  const no = needGithub(ctx); if (no) return no;
  const { planStalePrs } = await import("../stale-prs.mjs");
  let pulls = [];
  try { pulls = arr(await ctx.github.get(`/repos/${ctx.github.repo}/pulls?state=open&per_page=100`)); } catch { return warn("Could not list pull requests."); }
  let plan = null;
  try { plan = planStalePrs(pulls, ctx.now); } catch { plan = null; }
  const stale = arr(plan?.stale || plan?.pulls || plan?.listed);
  const items = stale.length ? stale.map((p) => ({ subject: `#${p.number}`, state: "warn", detail: `${p.days ?? p.ageDays ?? "?"} days without activity${p.draft ? " (draft)" : ""}` })) : [];
  // Remote branches with no open pull request and no commit in 30 days.
  let oldBranches = 0;
  const out = git(["for-each-ref", "--format=%(refname:short)|%(committerdate:iso-strict)", "refs/remotes/origin"]);
  // A single-branch clone (a Claude session) sees only main: say so rather than
  // reporting "0 old branches" for a repository that may hold hundreds.
  const seen = out ? out.split("\n").filter((l) => !/^origin(\/(main|HEAD))?\|/.test(l)).length : 0;
  if (seen === 0) {
    if (!items.length) return pass(`${pulls.length} open pull requests, none stale; old branches not counted (this checkout lists no other remote branches).`, { counts: { openPrs: pulls.length, stalePrs: 0, oldBranches: null } });
    return result("warn", `${items.length} stale pull request(s); old branches not counted (this checkout lists no other remote branches).`, { counts: { openPrs: pulls.length, stalePrs: items.length, oldBranches: null }, items });
  }
  if (out) {
    const open = new Set(pulls.map((p) => p.head?.ref));
    for (const line of out.split("\n")) {
      const [ref, date] = line.split("|");
      const name = ref.replace(/^origin\//, "");
      if (["main", "HEAD", "origin"].includes(name) || /^backup\//.test(name) || open.has(name)) continue;
      if (ctx.now - Date.parse(date) > 30 * 86400000) oldBranches++;
    }
  }
  const counts = { openPrs: pulls.length, stalePrs: items.length, oldBranches };
  if (oldBranches > 40) items.push({ subject: "branches", state: "warn", detail: `${oldBranches} branches with no open PR and no commit in 30 days` });
  if (!items.length) return pass(`${pulls.length} open pull requests, none stale; ${oldBranches} old branches.`, { counts });
  return result("warn", `${items.length} stale pull request(s) or branch pile-up.`, { counts, items });
}

export const VERCEL_DAILY_DEPLOYS = 100;
export async function costVercel(ctx) {
  const no = needGithub(ctx); if (no) return no;
  let deps = [];
  try { deps = arr(await ctx.github.get(`/repos/${ctx.github.repo}/deployments?per_page=100`)); } catch { return warn("Could not list deployments."); }
  const today = etDate(ctx.now), since = ctx.now - 86400000;
  const last24 = deps.filter((d) => Date.parse(d.created_at) >= since);
  const prod = last24.filter((d) => /production/i.test(d.environment || ""));
  const todayN = deps.filter((d) => etDate(Date.parse(d.created_at)) === today).length;
  const counts = { last24h: last24.length, production24h: prod.length, todayEt: todayN, cap: VERCEL_DAILY_DEPLOYS };
  const full = last24.length >= 100;
  const state = last24.length >= VERCEL_DAILY_DEPLOYS * 0.8 ? "warn" : "pass";
  return result(state, `${full ? "100+" : last24.length} deployments in 24 hours (${prod.length} production) against Vercel Hobby's ${VERCEL_DAILY_DEPLOYS} a day.`, { counts });
}
