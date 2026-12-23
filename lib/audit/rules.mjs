// The Owners' standing rules as audit checks (docs/audit-pipeline.md,
// "Standing rules"). Each rule has its words, where it came from and either
// its own check here or the checks elsewhere in the registry that already
// test it. Rules that cannot be tested by a script (judgment) point at the
// review.* check the mingstreet-audit skill runs. To add a rule the Owners
// state: add a row to STANDING_RULES (and a check here when a script can test
// it), then add the check id to lib/audit/checks.mjs through RULE_CHECKS.
// Read-only: nothing here writes, places an order or calls an AI model.
import { pass, warn, fail, skip, result, fromItems, arr, readText as readAny, trackedFiles } from "./util.mjs";
import { sourceRead } from "./touch.mjs";

// Reading a library file's code to test it books it to the check.
const readText = (path) => { sourceRead(path); return readAny(path); };

// The track-record epoch at the time the rule was written; bumping it wipes
// the stored record on the next bake, which the Owners never want.
export const TRACK_RECORD_EPOCH = "2026-08-08.top-picks-v3";
// Files that hold Top Picks call/put choices, trades or engine books. Every
// one must stay Owner-only.
export const CALL_PUT_KEYS = Object.freeze([
  "picks.json", "picks-open.json", "picks-accuracy.json", "auto-picks.json", "stock-picks.json",
  "engines.json", "engines-record.json", "engines-state.json", "leaps-picks.json", "leaps-paper.json",
  "sector-rotation.json", "leveraged-etfs.json", "picks-run-2026-01-02.json", "webull-paper-ledger.json",
  "engines-session.json", "trade-earned.json",
  "grades.json", "earnings-week-plan.json", "audit-report.json",
]);
// Code that builds engine trades, their data or their metrics; none of it may
// read the Owner's own hand-placed trades.
const ENGINE_SIDE = [/^lib\/engines\//, /^lib\/self-loop\//, /^lib\/track-record-/, /^lib\/trade-pop\.mjs$/, /^lib\/engines-history\.mjs$/, /^scripts\/engines-/];
const OWNER_TRADES_IMPORT = /(?:from\s+|import\s*\(\s*)["'][^"']*owner-trades(?:\.mjs)?["']/;

async function topPicksSix() {
  const src = await readText("lib/top-picks-config.mjs");
  const items = [];
  const m = src && /export const PICKS_COUNT = Number\(process\.env\.PICKS_COUNT \?\? (\d+)\)/.exec(src);
  items.push({ subject: "PICKS_COUNT", state: m && m[1] === "6" ? "pass" : "fail", detail: m ? `default ${m[1]}` : "not found" });
  try {
    const { TOP_PICKS_SLOTS } = await import("../top-picks-watchdog.mjs");
    const keys = TOP_PICKS_SLOTS.map((s) => s.key).join(",");
    items.push({ subject: "slots", state: keys === "11:00,15:30" ? "pass" : "fail", detail: `Top Picks runs at ${keys} ET` });
  } catch { items.push({ subject: "slots", state: "warn", detail: "could not read the watchdog slots" }); }
  return fromItems(items, "Top Picks ships at most six names, at 11:00 and 15:30 ET.", (bad) => `Top Picks rule broken: ${bad.map((b) => b.subject + " " + b.detail).join("; ")}.`);
}

async function trackRecordKept(ctx) {
  const src = await readText("scripts/build.mjs");
  const m = src && /export const PICKS_ACCURACY_RESET_EPOCH = "([^"]+)"/.exec(src);
  const items = [{ subject: "reset epoch", state: m && m[1] === TRACK_RECORD_EPOCH ? "pass" : "fail", detail: m ? (m[1] === TRACK_RECORD_EPOCH ? "unchanged" : `changed to ${m[1]} (the next bake wipes the record)`) : "not found" }];
  if (ctx.has.github) {
    try {
      const runs = arr((await ctx.github.get(`/repos/${ctx.github.repo}/actions/workflows/wipe-history.yml/runs?per_page=10`)).workflow_runs);
      const recent = runs.filter((r) => ctx.now - Date.parse(r.created_at) < 30 * 86400000);
      items.push({ subject: "wipe-history runs", state: recent.length ? "fail" : "pass", detail: `${recent.length} in the last 30 days` });
    } catch (e) { if (e?.status !== 404) items.push({ subject: "wipe-history runs", state: "warn", detail: "could not list runs" }); }
  }
  const ok = items.length > 1 ? "The Top Picks record has not been reset (epoch unchanged, no wipe run in 30 days)." : "The Top Picks reset epoch is unchanged (wipe runs not checked: no GitHub access).";
  return fromItems(items, ok, (bad) => `Track record rule: ${bad.map((b) => b.subject + " " + b.detail).join("; ")}.`);
}

async function callPutPrivate() {
  const { isPremiumKey, roleClaimForKey } = await import("../premium-keys.mjs");
  const items = CALL_PUT_KEYS.map((k) => {
    const claims = roleClaimForKey(k) || [];
    const ok = isPremiumKey(k) && claims.includes("tp") && claims.includes("tr");
    return { subject: k, state: ok ? "pass" : "fail", detail: ok ? "Owner-only" : "readable without the Owner session" };
  });
  return fromItems(items, `All ${items.length} call/put and trade files stay Owner-only.`, (bad) => `${bad.length} call/put or trade files are not Owner-only.`, { counts: { keys: items.length } });
}

async function ownerTradesIsolated() {
  const files = trackedFiles(["lib/*.mjs", "lib/**/*.mjs", "scripts/*.mjs"]).filter((f) => ENGINE_SIDE.some((re) => re.test(f)));
  const items = [];
  for (const f of files) {
    const src = await readText(f);
    if (src && OWNER_TRADES_IMPORT.test(src)) items.push({ subject: f, state: "fail", detail: "imports owner-trades" });
  }
  if (!files.length) return skip("No engine files found in this checkout.");
  if (!items.length) return pass(`None of ${files.length} engine, loop, record or chance-of-profit files reads the Owner's own trades.`, { counts: { files: files.length } });
  return result("fail", `${items.length} engine-side files read the Owner's own trades.`, { counts: { files: files.length, bad: items.length }, items });
}

async function neverTradeHolds(ctx) {
  const { NEVER_TRADE, isNeverTrade } = await import("../never-trade.mjs");
  const items = [];
  for (const sym of ["VIX", "UVXY", "VXX", "SVXY", "USO"]) if (!NEVER_TRADE.some((r) => r.sym === sym)) items.push({ subject: sym, state: "fail", detail: "missing from the never-trade list" });
  if (!isNeverTrade("UVXY  261218C00020000")) items.push({ subject: "option symbols", state: "fail", detail: "an option on a never-trade name is not refused" });
  if (ctx.has.store) {
    const [rec, acc] = await Promise.all([ctx.read("engines-record.json"), ctx.read("picks-accuracy.json")]);
    for (const t of [...arr(rec.payload?.open), ...arr(acc.payload?.open)]) {
      if (t && isNeverTrade(t.symbol)) items.push({ subject: t.symbol, state: "fail", detail: `open trade ${t.id || ""} on a never-trade name`.trim() });
    }
  }
  const counts = { listed: NEVER_TRADE.length, openOnList: items.filter((i) => /open trade/.test(i.detail)).length };
  if (!items.length) return pass(`The never-trade list holds (${NEVER_TRADE.length} names) and no open trade is on it.`, { counts });
  return result("fail", `${items.length} never-trade problems.`, { counts, items });
}

async function webullSandbox() {
  try {
    const { SANDBOX_HOSTS } = await import("../webull-client.mjs");
    const src = await readText("lib/webull-client.mjs");
    const items = [
      { subject: "hosts", state: SANDBOX_HOSTS.length === 1 && SANDBOX_HOSTS[0] === "api.sandbox.webull.com" ? "pass" : "fail", detail: SANDBOX_HOSTS.join(", ") },
      { subject: "refusal", state: src && /NOT_SANDBOX/.test(src) ? "pass" : "fail", detail: "the client refuses any other host" },
    ];
    return fromItems(items, "The Webull client talks to the paper (sandbox) host only.", () => "The Webull client could reach a live trading host.");
  } catch { return warn("Could not load the Webull client."); }
}

async function noBacktestPicks(ctx) {
  if (!ctx.has.github) return skip("No GitHub access in this run.");
  let flows;
  try { flows = arr((await ctx.github.get(`/repos/${ctx.github.repo}/actions/workflows?per_page=100`)).workflows); } catch { return warn("Could not list workflows."); }
  const bt = flows.filter((w) => /backtest-picks/i.test(`${w.path} ${w.name}`));
  const items = [];
  for (const w of bt) {
    try {
      const runs = arr((await ctx.github.get(`/repos/${ctx.github.repo}/actions/workflows/${w.id}/runs?per_page=10`)).workflow_runs).filter((r) => ctx.now - Date.parse(r.created_at) < 30 * 86400000);
      items.push({ subject: w.path, state: runs.length ? "fail" : "pass", detail: `${runs.length} runs in 30 days` });
    } catch { items.push({ subject: w.path, state: "warn", detail: "could not list runs" }); }
  }
  if (!items.length) return pass("No backtest-picks workflow exists, so none ran.", { counts: { workflows: 0 } });
  return fromItems(items, "The backtest-picks workflow has not run in 30 days.", () => "The backtest-picks workflow ran.", { counts: { workflows: bt.length } });
}

// One row per rule. `run` is this file's own check; `covered` names checks
// elsewhere in the registry; `review` names the skill's judgment check.
export const STANDING_RULES = Object.freeze([
  { id: "rules.top-picks-six", text: "Top Picks runs twice a day (11:00 and 15:30 ET) and ships at most six names.", source: "Owner, 2026-11-29", run: topPicksSix, covered: ["picks.roster", "picks.runs"], touches: ["lib/top-picks-config.mjs", "lib/top-picks-watchdog.mjs"] },
  { id: "rules.track-record-kept", text: "Never reset the Top Picks track record; a rule change gets a dated divider.", source: "Owner standing rule", run: trackRecordKept, covered: ["picks.track-record"], touches: ["scripts/build.mjs", ".github/workflows/wipe-history.yml"], where: "repo" },
  { id: "rules.calls-private", text: "Call and put recommendations, trades and engine books are never public.", source: "Owner standing rule", run: callPutPrivate, covered: ["data.access"], touches: ["lib/premium-keys.mjs"] },
  { id: "rules.owner-trades-isolated", text: "The Owners' own trades never change engine trades, engine data or engine metrics.", source: "Owner, 2026-11-29", run: ownerTradesIsolated, touches: ["lib/engines/**", "lib/self-loop/**", "lib/track-record-*.mjs", "lib/trade-pop.mjs", "scripts/engines-*.mjs"] },
  { id: "rules.never-trade", text: "VIX products (UVXY and the rest) and USO are read as gauges only and never traded.", source: "Owner, 2026-11-23", run: neverTradeHolds, covered: ["engines.rules"], touches: ["lib/never-trade.mjs"] },
  { id: "rules.webull-paper-only", text: "The Webull mirror trades the paper account only.", source: "Owner standing rule", run: webullSandbox, touches: ["lib/webull-client.mjs"] },
  { id: "rules.no-backtest-picks", text: "Never run the backtest-picks workflow.", source: "Owner standing rule", run: noBacktestPicks, where: "github" },
  { id: "rules.cost-check", text: "Every change that can move a pick or an engine states its AI cost before merge.", source: "Owner standing rule", covered: ["prs.merged:cost"] },
  { id: "rules.merge-windows", text: "No merge while a build runs: 08:30, 09:00, 10:00, 13:30, 16:10 and 19:00 ET for 15 minutes, 11:00 and 15:30 ET (the Top Picks runs) for 20.", source: "Owner standing rule (widened 2026-12-04)", covered: ["prs.merged:window"] },
  { id: "rules.changelog", text: "Every substantive change gets a dated CHANGELOG line in the same PR.", source: "CLAUDE.md", covered: ["prs.merged:changelog"] },
  { id: "rules.ai-budget", text: "AI spend stays within the Owners' daily budget ($6 a trading day since 2026-12-07, $4.50 from 2026-12-03, $4 from 2026-11-30); the budget is a ceiling, not a target.", source: "Owner, 2026-11-30, 2026-12-03 and 2026-12-07", covered: ["cost.ai"] },
  { id: "rules.data-fresh", text: "Every page's data is current, and nothing may silently block a data source.", source: "Owner standing rule", covered: ["data.freshness", "data.feeds", "data.source-health"] },
  { id: "rules.smoke-exit-codes", text: "A test passes only on exit code 0, never on its last printed line.", source: "Owner, 2026-11 (smoke exit codes)", covered: ["code.smokes", "code.browser"] },
  { id: "rules.owner-data-private", text: "Owner data refuses a visitor; the public repo, logs and comments carry no tickers, trades or findings.", source: "Owner standing rule", covered: ["data.access"], review: "review.prs" },
  { id: "rules.vercel-deploys", text: "Stay under Vercel Hobby's 100 deploys a day; batch pushes.", source: "Owner standing rule", covered: ["cost.vercel"] },
  { id: "rules.threads-deliver", text: "Each thread's merged PR does what the thread said it would.", source: "Owner, 2026-12-01", covered: ["prs.merged:after"], review: "review.threads" },
  { id: "rules.merge-checked", text: "A PR merges only with its checks green and a test changed beside library code (build, audit twice, then merge).", source: "Owner build rule, 2026-11-19", covered: ["prs.merged:ci", "prs.merged:tests"], review: "review.prs" },
  { id: "rules.self-audit", text: "Every thread audits its own work when it is done, roadmap and review threads included; a PR states that audit.", source: "Owner, 2026-12-01", covered: ["prs.merged:audit"], review: "review.threads" },
].map((r) => Object.freeze(r)));

// The rule rows that have a check of their own, for the registry.
export const RULE_CHECKS = STANDING_RULES.filter((r) => r.run);

// The rules table for the report: each rule's state is the worst of its own
// check and the checks that cover it (a missing or skipped check is "skip").
// A covering id "prs.merged:<column>" reads one column of the PR table (the
// cost check, merge window or CHANGELOG line) instead of the whole check.
export function rulesTable(results, prs = []) {
  const rank = { fail: 3, warn: 2, pass: 1, skip: 0 };
  const stateOf = (id) => {
    const [check, col] = id.split(":");
    const r = results[check];
    if (!r) return null;
    if (!col) return { state: r.state, finding: r.finding };
    if (r.state === "skip") return { state: "skip", finding: r.finding };
    const bad = arr(prs).filter((p) => p[col] === "warn" || p[col] === "fail");
    if (!bad.length && !arr(prs).some((p) => p[col] === "pass")) return { state: "skip", finding: "No merged PR is held to this rule yet." };
    return bad.length
      ? { state: "warn", finding: `${bad.length} of ${arr(prs).length} merged PRs: ${bad.slice(0, 8).map((p) => "#" + p.number).join(", ")}${bad.length > 8 ? " and more" : ""}.` }
      : { state: "pass", finding: "" };
  };
  return STANDING_RULES.map((r) => {
    const ids = [...(r.run ? [r.id] : []), ...arr(r.covered)];
    const got = ids.map((id) => [id, stateOf(id)]).filter(([, v]) => v);
    let state = "skip";
    for (const [, v] of got) if (rank[v.state] > rank[state]) state = v.state;
    const why = state === "pass" || state === "skip" ? "" : got.filter(([, v]) => v.state === state).map(([id, v]) => (id === r.id ? v.finding : `${id}: ${v.finding}`)).join(" ");
    return { id: r.id, text: r.text, source: r.source, checks: ids, review: r.review || null, state, finding: String(why || "").slice(0, 400) };
  });
}
