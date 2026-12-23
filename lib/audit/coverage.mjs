// The coverage map (docs/audit-pipeline.md, "Coverage map"): every page,
// library file, data file, live endpoint and test, with the checks that
// touched it and when. A touch is one of:
//   live   - the check read it in this run (a store read, a site request, a
//            page load, a test it ran);
//   test   - a test the check ran reaches it (imports the file, opens the
//            page with ?tab=, calls the endpoint, names the data file);
//   result - the check reported on it by name.
// Touches from earlier runs are kept for 30 days, so a quick run does not
// hide what the full run covered. Read-only; no network.
import { KINDS, normalizeDataKey, normalizeEndpoint } from "./touch.mjs";
import { importGraph, isTest } from "./repo.mjs";
import { trackedFiles, readText, pool, arr, obj } from "./util.mjs";

export const COVERAGE_KEEP_DAYS = 30;
export const KIND_LABEL = Object.freeze({ page: "Pages", lib: "Library files", data: "Data files", endpoint: "Endpoints", test: "Tests" });

// /mcp and the OAuth paths are routed into api/auth/[action].js.
export function endpointIdOf(path) {
  const p = normalizeEndpoint(path);
  // /mcp/sports (2026-12-23) is the same function, with ?scope=sports.
  if (p === "/mcp" || p === "/mcp/sports") return "/api/auth/mcp";
  if (/^\/\.well-known\/(mcp|oauth)/.test(p)) return "/api/auth/mcp-meta";
  if (/^\/oauth\//.test(p)) return "/api/auth/mcp-oauth";
  if (p === "/data/*") return "/api/data";
  return p;
}

// Example key for a normalized family, to ask premium-keys whether it is
// Owner-only.
const sampleKey = (k) => k.replace(/<SYM>/g, "AAPL").replace(/<date>/g, "2026-01-02").replace(/<id>/g, "0123456789abcdef");

// How a check touched an item, strongest first: read or requested it, ran
// its code, read its code, a test it ran reaches it, named it in a result.
export const VIA_RANK = Object.freeze({ live: 5, code: 4, source: 3, test: 2, result: 1 });

export async function inventory() {
  const items = [];
  const add = (kind, id, group, extra = {}) => items.push({ kind, id, group, ...extra });
  // Pages: the site map, with the Owner flag.
  const { SITE_SECTIONS } = await import("../../scripts/render/site-map.mjs");
  const { OWNER_PAGE_IDS, SPORTS_PAGE_IDS } = await import("../owner-access-policy.mjs");
  const owner = new Set([...OWNER_PAGE_IDS, ...SPORTS_PAGE_IDS]);
  for (const s of SITE_SECTIONS) for (const it of arr(s.items)) add("page", it.id, s.label, { owner: owner.has(it.id), label: it.label });
  // Library files.
  for (const f of [...new Set(trackedFiles(["lib/*.mjs", "lib/**/*.mjs"]))]) add("lib", f, f.split("/").length > 2 ? f.split("/").slice(0, 2).join("/") : "lib (top level)");
  // Data files: every key the ownership, health, access and catalog lists name.
  const own = await import("../data-ownership.mjs");
  const { SOURCES } = await import("../source-health.mjs");
  const premium = await import("../premium-keys.mjs");
  const { UPDATE_FEATURES } = await import("../update-checker-catalog.mjs");
  const { SOURCE_KEYS } = await import("../site-catalog/feature-sources.mjs");
  const { FEATURE_DATASETS } = await import("../mcp/tools.mjs").catch(() => ({ FEATURE_DATASETS: {} }));
  const asList = (v) => (v instanceof Set ? [...v] : Array.isArray(v) ? v : Object.keys(obj(v)));
  const keys = new Set([
    ...own.OPTIONAL_BAKE_KEYS, ...own.REQUEST_TIME_EXCLUSIVE_KEYS, ...own.SCANNER_EXCLUSIVE_KEYS,
    ...arr(SOURCES).map((s) => s.key), ...asList(premium.PREMIUM_KEYS),
    ...arr(UPDATE_FEATURES).flatMap((f) => [f.key, ...arr(f.also)]),
    ...Object.values(obj(SOURCE_KEYS)).flat(), ...Object.values(obj(FEATURE_DATASETS)).flatMap((d) => Object.values(obj(d))),
    // Families of per-stock and per-day files.
    "AAPL.json", "transcript-AAPL.json", "picks-run-2026-01-02.json", ...arr(own.PER_SYMBOL_HISTORY_PREFIXES).map((p) => `${p}AAPL.json`),
  ].filter((k) => typeof k === "string" && /\.json(\.gz)?$/.test(k) && !k.includes("*")).map(normalizeDataKey));
  for (const k of [...keys].sort()) add("data", k, dataGroup(k, premium));
  // Endpoints: the deployed API files, each Owner site action, the site shell.
  const ignored = ((await readText(".vercelignore")) || "").split("\n").map((l) => l.trim()).filter((l) => /^api\//.test(l));
  for (const f of new Set(trackedFiles(["api/*.js"]))) if (!ignored.includes(f) && !f.slice(4).includes("/")) add("endpoint", "/" + f.replace(/\.js$/, ""), "API functions");
  add("endpoint", "/api/data", "API functions", { label: "Data reader (/data/*)" });
  const auth = (await readText("api/auth/[action].js")) || "";
  for (const a of new Set([...auth.matchAll(/case "([a-z0-9-]+)":/g)].map((m) => m[1]))) add("endpoint", `/api/auth/${a}`, "Site actions (/api/auth)");
  add("endpoint", "/", "Site", { label: "Site shell" });
  // Tests.
  for (const f of trackedFiles(["scripts/*.mjs"]).filter(isTest)) add("test", f, /-browser\.mjs$/.test(f) ? "Browser tests" : "Smoke and unit tests");
  return items;
}

function dataGroup(k, premium) {
  if (k.startsWith("_stonks/")) return "Internal records (_stonks/)";
  try { return premium.isPremiumKey(sampleKey(k)) ? "Owner-only files" : "Public files"; } catch { return "Other files"; }
}

// Test helpers a test's imports are followed through (fixtures, harnesses).
const HELPER = /^scripts\/(?!build\.mjs$|render\/)[^]*\.m?js$/;
// What each test reaches, read from its text and the import graph.
async function testReach(tests, inv) {
  const files = trackedFiles(["*.mjs", "*.js"]).filter((f) => !f.startsWith("js/vendor/"));
  const graph = await importGraph(files);
  const pages = inv.filter((i) => i.kind === "page").map((i) => i.id);
  const endpoints = inv.filter((i) => i.kind === "endpoint").map((i) => i.id);
  const dataKeys = inv.filter((i) => i.kind === "data" && !i.id.includes("<")).map((i) => i.id);
  const out = new Map();
  await pool(tests, 8, async (t) => {
    const reach = { lib: new Set(), page: new Set(), endpoint: new Set(), data: new Set() };
    // The files the test itself imports, through its own helpers (fixtures),
    // but not on through a library file or the bake: a test that loads
    // build.mjs does not test all 300 files build.mjs imports.
    // A library file in a subfolder is followed into its own folder's parts
    // (lib/mcp/tools.mjs -> lib/mcp/sports-tools.mjs), never out of it.
    const dirOf = (f) => f.slice(0, f.lastIndexOf("/"));
    const seen = new Set(), stack = [t];
    while (stack.length) {
      const f = stack.pop(); if (seen.has(f)) continue; seen.add(f);
      const sub = /^lib\/[^/]+\//.test(f);
      if (f !== t && !HELPER.test(f) && !sub) continue;
      for (const d of graph.get(f) || []) if (!sub || dirOf(d) === dirOf(f)) stack.push(d);
    }
    for (const f of seen) {
      if (f.startsWith("lib/")) reach.lib.add(f);
      if (/^api\/[^/]+\.js$/.test(f)) reach.endpoint.add("/" + f.replace(/\.js$/, ""));
    }
    const text = (await readText(t)) || "";
    for (const p of pages) if (new RegExp(`[?&]tab=${p.replace(/[-]/g, "\\-")}(?![\\w-])|page-pane-${p}(?![\\w-])`).test(text)) reach.page.add(p);
    for (const e of endpoints) {
      const a = e.startsWith("/api/auth/") ? e.slice("/api/auth/".length) : null;
      if (text.includes(e) || (a && new RegExp(`action[:=]\\s*["'\`]?${a.replace(/[-]/g, "\\-")}(?![\\w-])`).test(text))) reach.endpoint.add(e);
    }
    for (const k of dataKeys) if (text.includes(k)) reach.data.add(k);
    out.set(t, reach);
  });
  return out;
}

// Build the map. touches: [{kind, id, checks}] from this run; results: this
// run's check results; previous: the last report's coverage.
// The library modules a check's own code imports and runs (dynamic
// imports in its run function), booked only when the check did not skip.
export function codeUseOf(run) {
  const out = new Set();
  for (const m of String(run || "").matchAll(/import\(\s*["'`]\.\.\/((?!\.\.\/)[^"'`]+\.mjs)["'`]\s*\)/g)) out.add(`lib/${m[1]}`);
  return [...out];
}

export async function buildCoverage({ touches = [], results = {}, previous = null, finishedAt, registry = [], checks = [] } = {}) {
  const inv = await inventory();
  const byKey = new Map(inv.map((i) => [`${i.kind}\u0000${i.id}`, { ...i, by: {} }]));
  const note = (kind, id, check, via) => {
    const k = `${kind}\u0000${id}`;
    let it = byKey.get(k);
    if (!it) {
      // Only data files and scripts can turn up outside the inventory (a key
      // no list names, a script that is not a *-smoke/-browser test).
      if (kind !== "data" && kind !== "test") return;
      it = { kind, id, group: kind === "data" ? "Read this run, not in any list" : "Other scripts run", by: {} };
      byKey.set(k, it);
    }
    const cur = it.by[check];
    if (!cur || cur.at !== finishedAt || (VIA_RANK[via] || 0) > (VIA_RANK[cur.via] || 0)) it.by[check] = { at: finishedAt, via };
  };
  // 1. Live touches.
  const ranTests = new Map(); // test -> Set(check)
  for (const t of arr(touches)) {
    const id = t.kind === "endpoint" ? endpointIdOf(t.id) : t.id;
    for (const c of arr(t.checks)) note(t.kind, id, c, t.via?.[c] === "source" ? "source" : "live");
    if (t.kind === "test") ranTests.set(t.id, new Set([...(ranTests.get(t.id) || []), ...arr(t.checks)]));
  }
  // 1b. Library code a check ran itself.
  for (const c of arr(checks)) {
    const r = obj(results)[c?.id];
    if (!r || r.state === "skip" || r.carried) continue;
    for (const f of codeUseOf(c.run)) note("lib", f, c.id, "code");
  }
  // 2. What the tests that ran reach.
  const reach = await testReach([...ranTests.keys()].filter((t) => byKey.has(`test\u0000${t}`)), inv);
  for (const [t, r] of reach) for (const c of ranTests.get(t)) for (const kind of ["lib", "page", "endpoint", "data"]) for (const id of r[kind]) note(kind, id, c, "test");
  // 3. Items a check reported on by name.
  const pageIds = new Set(inv.filter((i) => i.kind === "page").map((i) => i.id));
  for (const [cid, r] of Object.entries(obj(results))) {
    if (r.state === "skip") continue;
    for (const it of arr(r.items)) {
      const s = String(it.subject || "").replace(/ @.*$/, "");
      if (pageIds.has(s)) note("page", s, cid, "result");
      else if (/^lib\/.*\.mjs$/.test(s) && byKey.has(`lib\u0000${s}`)) note("lib", s, cid, "result");
      else if (/\.json(\.gz)?$/.test(s) && byKey.has(`data\u0000${normalizeDataKey(s)}`)) note("data", normalizeDataKey(s), cid, "result");
    }
  }
  // 4. Earlier runs, kept 30 days, for checks still in the registry.
  const known = new Set(arr(registry));
  const cutoff = Date.parse(finishedAt) - COVERAGE_KEEP_DAYS * 86400000;
  for (const p of arr(previous?.items)) {
    const it = byKey.get(`${p.kind}\u0000${p.id}`);
    if (!it) continue;
    for (const [c, v] of Object.entries(obj(p.by))) {
      if (it.by[c] || (known.size && !known.has(c)) || !(Date.parse(v?.at) >= cutoff)) continue;
      it.by[c] = { at: v.at, via: v.via };
    }
  }
  return summarizeCoverage([...byKey.values()], finishedAt);
}

export function summarizeCoverage(items, finishedAt) {
  const rows = items.map((i) => {
    const checks = Object.keys(i.by).sort();
    const ats = checks.map((c) => i.by[c].at).filter(Boolean).sort();
    const now = checks.some((c) => i.by[c].at === finishedAt);
    return { ...i, checks: checks.length, last: ats.at(-1) || null, state: now ? "now" : checks.length ? "earlier" : "never" };
  }).sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || String(a.group).localeCompare(String(b.group)) || String(a.id).localeCompare(String(b.id)));
  const totals = {};
  for (const k of KINDS) {
    const r = rows.filter((x) => x.kind === k);
    totals[k] = { total: r.length, touched: r.filter((x) => x.state !== "never").length, now: r.filter((x) => x.state === "now").length };
  }
  // One row per kind and group, for the page (well under the MCP's 100).
  const groups = [];
  const gkey = (r) => `${r.kind}\u0000${r.group}`;
  for (const k of new Set(rows.map(gkey))) {
    const g = rows.filter((r) => gkey(r) === k);
    const counts = {};
    for (const r of g) for (const c of Object.keys(r.by)) counts[c] = (counts[c] || 0) + 1;
    const never = g.filter((r) => r.state === "never");
    groups.push({
      kind: g[0].kind, kindLabel: KIND_LABEL[g[0].kind], group: g[0].group, total: g.length,
      touched: g.length - never.length, now: g.filter((r) => r.state === "now").length,
      // Touched directly (read, requested, run or read as code by a check,
      // or named in a result), not only reached through a test.
      direct: g.filter((r) => Object.values(r.by).some((v) => v.via !== "test")).length,
      checks: Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c]) => c),
      never: never.slice(0, 40).map((r) => r.label || r.id).join(", ") + (never.length > 40 ? ` and ${never.length - 40} more` : ""),
    });
  }
  // Per check: how many of each kind it touched in this run.
  const perCheck = {};
  for (const r of rows) for (const [c, v] of Object.entries(r.by)) {
    if (v.at !== finishedAt) continue;
    const pc = (perCheck[c] ||= Object.fromEntries(KINDS.map((k) => [k, 0])));
    pc[r.kind]++;
  }
  const untouched = rows.filter((r) => r.state === "never").map((r) => ({ kind: r.kind, kindLabel: KIND_LABEL[r.kind], group: r.group, id: r.id, label: r.label || r.id, owner: !!r.owner }));
  return {
    at: finishedAt, keepDays: COVERAGE_KEEP_DAYS, totals, groups, perCheck, untouched,
    // Full list (each item's checks with when and how); the page reads
    // `groups` and `untouched`, a Claude session reads this.
    items: rows.map((r) => ({ kind: r.kind, id: r.id, group: r.group, ...(r.owner ? { owner: true } : {}), state: r.state, last: r.last, by: r.by })),
  };
}
