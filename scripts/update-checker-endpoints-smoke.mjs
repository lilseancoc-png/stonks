#!/usr/bin/env node
// Smoke test for the Update Checker's live endpoint probes
// (lib/update-checker-endpoints.mjs, 2026-11-20).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ENDPOINT_PROBES, FUNCTION_PROBE_EVERY_MS, judgeProbe, probeEndpoints, downEndpoints } from "../lib/update-checker-endpoints.mjs";
import { assessWorkflows } from "../lib/update-checker.mjs";
import { nextSiteAlarm, carrySiteAlarm, siteAlarmLine, etDay, SITE_ALARM_RUNS } from "../lib/update-checker-alarm.mjs";

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

await ok("probes are signed-out GETs of our own site, none that calls a provider", () => {
  assert.ok(ENDPOINT_PROBES.length >= 5);
  for (const p of ENDPOINT_PROBES) {
    assert.match(p.path, /^\//);
    // /mcp/sports is the MCP server's second address: a signed-out GET gets
    // 405 before any sign-in check or store read, like /mcp.
    if (p.path === "/mcp/sports") continue;
    assert.doesNotMatch(p.path, /quote|chain|contract|fed-|macro-live|webull|sports|top-picks/, p.path);
  }
  assert.ok(ENDPOINT_PROBES.some((p) => p.path === "/.well-known/mcp.json"), "covers the MCP card (the #840 crash)");
  assert.ok(ENDPOINT_PROBES.some((p) => p.path === "/mcp"));
  assert.ok(ENDPOINT_PROBES.some((p) => p.path === "/mcp/sports"), "covers the Sports MCP address (2026-12-23)");
});

await ok("verdicts", () => {
  const json = { expect: "json" }, up = { expect: "up" }, page = { expect: "page" };
  assert.equal(judgeProbe(json, 500, "A server error has occurred\n\nFUNCTION_INVOCATION_FAILED").status, "down");
  assert.match(judgeProbe(json, 500, "FUNCTION_INVOCATION_FAILED").detail, /crashed on Vercel/);
  assert.equal(judgeProbe(json, 200, "{\"name\":\"x\"}").status, "up");
  assert.equal(judgeProbe(json, 200, "<html>").status, "down");
  assert.equal(judgeProbe(json, 404, "{}").status, "down");
  assert.equal(judgeProbe(up, 401, "{\"error\":\"auth required\"}").status, "up", "signed out on an Owner endpoint is healthy");
  assert.equal(judgeProbe(up, 503, "").status, "down");
  assert.equal(judgeProbe(page, 200, "<html>").status, "up");
  assert.equal(judgeProbe(page, 308, "").status, "down");
  assert.equal(judgeProbe(up, NaN, "").status, "unreachable");
  // A paused Vercel project answers 402 on every path (2026-12-17); the
  // signed-out probes used to call that healthy.
  for (const p of [json, up, page]) assert.equal(judgeProbe(p, 402, "DEPLOYMENT_DISABLED").status, "down");
  assert.match(judgeProbe(up, 402, "").detail, /Vercel paused the site/);
});

await ok("site-down alarm: two probe runs in a row, at most one red run per ET day", () => {
  assert.equal(SITE_ALARM_RUNS, 2);
  assert.equal(etDay("2026-12-23T04:30:00.000Z"), "2026-12-22", "11:30 PM ET is still the earlier ET day");
  assert.equal(etDay("2026-12-23T05:30:00.000Z"), "2026-12-23");
  const probe = (at, status) => ({ checkedAt: at, rows: [
    { id: "home", label: "Home page", status: status === 402 ? "down" : status === "net" ? "unreachable" : "up", httpStatus: status === "net" ? null : status, detail: "HTTP " + status + "." },
    { id: "mcp", label: "MCP server", status: status === 402 ? "down" : status === "net" ? "unreachable" : "up", httpStatus: status === "net" ? null : status, detail: "x" },
  ] });
  let a = nextSiteAlarm(null, probe("2026-12-22T17:17:00Z", 402), "2026-12-22T17:17:00Z");
  assert.deepEqual([a.state, a.streak, a.fail, a.paused], ["down", 1, false, true]);
  assert.equal(siteAlarmLine(a).includes("Vercel has paused the site (HTTP 402)"), true);
  assert.doesNotMatch(siteAlarmLine(a), /token|secret|cookie/i);
  a = nextSiteAlarm(a, probe("2026-12-22T18:17:00Z", 402), "2026-12-22T18:17:00Z");
  assert.deepEqual([a.streak, a.fail, a.lastAlertDay], [2, true, "2026-12-22"]);
  assert.equal(a.downSince, "2026-12-22T17:17:00Z", "the outage start is kept");
  a = nextSiteAlarm(a, probe("2026-12-22T19:17:00Z", 402), "2026-12-22T19:17:00Z");
  assert.equal(a.fail, false, "same ET day: no second alert");
  const held = nextSiteAlarm(a, probe("2026-12-22T20:17:00Z", "net"), "2026-12-22T20:17:00Z");
  assert.deepEqual([held.state, held.streak, held.fail], ["down", 3, false], "no answer at all changes nothing");
  assert.equal(nextSiteAlarm(a, null, "2026-12-22T20:17:00Z").streak, 3, "a probe that threw changes nothing");
  const c = carrySiteAlarm({ ...a, fail: true }, "2026-12-22T19:47:00Z");
  assert.equal(c.fail, false, "a run without probes never fails on the alarm");
  assert.equal(carrySiteAlarm(null, "x"), null);
  a = nextSiteAlarm(a, probe("2026-12-23T14:17:00Z", 402), "2026-12-23T14:17:00Z");
  assert.equal(a.fail, true, "a new ET day sends one more alert");
  a = nextSiteAlarm(a, probe("2026-12-23T15:17:00Z", 200), "2026-12-23T15:17:00Z");
  assert.deepEqual([a.state, a.streak, a.fail, a.recoveredAt, a.downSince], ["up", 0, false, "2026-12-23T15:17:00Z", null]);
  assert.equal(siteAlarmLine(a), "");
  const blip = nextSiteAlarm(a, probe("2026-12-23T16:17:00Z", 402), "2026-12-23T16:17:00Z");
  assert.equal(blip.fail, false, "one bad hour after a recovery is not an alert");
  const crash = nextSiteAlarm(null, { checkedAt: "t", rows: [{ id: "mcp-card", label: "MCP server card", status: "down", httpStatus: 500, detail: "HTTP 500." }] }, "2026-12-23T16:17:00Z");
  assert.equal(crash.paused, false);assert.match(siteAlarmLine(crash), /the live site is failing/);
});

await ok("probeEndpoints sends no credentials and survives network errors", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    assert.equal(init.method, "GET");
    assert.equal(init.headers.cookie, undefined);
    assert.equal(init.headers.authorization, undefined);
    if (url.endsWith("/.well-known/mcp.json")) return { status: 500, text: async () => "FUNCTION_INVOCATION_FAILED" };
    if (url.endsWith("/mcp")) throw new Error("network down");
    if (url.endsWith("/.well-known/oauth-authorization-server")) return { status: 200, text: async () => "{}" };
    if (url.endsWith("/")) return { status: 200, text: async () => "<html>" };
    return { status: 401, text: async () => "{\"error\":\"auth required\"}" };
  };
  const r = await probeEndpoints({ fetchImpl, now: () => "2026-11-21T12:00:00.000Z" });
  assert.equal(seen.length, ENDPOINT_PROBES.length);
  assert.ok(seen.every((s) => s.url.startsWith("https://mingstreet.app/")));
  assert.equal(r.down, 1);
  assert.equal(r.unreachable, 1);
  assert.deepEqual(downEndpoints(r).map((x) => x.id), ["mcp-card"]);
});

await ok("home every hour, the functions every three (2026-12-24)", async () => {
  assert.deepEqual(ENDPOINT_PROBES.filter((p) => !p.wakes).map((p) => p.id), ["home"], "only the static home page is free to ask");
  assert.ok(FUNCTION_PROBE_EVERY_MS > 2 * 3600000 && FUNCTION_PROBE_EVERY_MS < 3 * 3600000);
  const t0 = Date.parse("2026-12-24T12:17:00Z"), all = ENDPOINT_PROBES.length;
  let hits = [], bad = {};
  const fetchImpl = async (url) => { const p = url.replace("https://mingstreet.app", ""); hits.push(p); const s = bad[p] || bad["*"] || (p.startsWith("/api") ? 401 : 200); return { status: s, text: async () => "{}" }; };
  const run = async (min, previous) => { hits = []; const at = new Date(t0 + min * 60000).toISOString(); return probeEndpoints({ fetchImpl, now: () => at, previous }); };
  let r = await run(0, null);
  assert.equal(hits.length, all, "no earlier check: everything is asked");
  const first = r.checkedAt;
  for (const min of [60, 125]) {
    r = await run(min, r);
    assert.deepEqual(hits, ["/"], "then only the home page");
    assert.equal(r.rows.length, all);
    assert.ok(r.rows.slice(1).every((x) => x.carried && x.checkedAt === first && x.status === "up"), "the function rows keep their own time");
    assert.ok(!r.rows[0].carried && r.rows[0].checkedAt === r.checkedAt);
  }
  r = await run(175, r);
  assert.equal(hits.length, all, "three hours on (a drifting run counts): all again");
  assert.ok(r.rows.every((x) => !x.carried && x.checkedAt === r.checkedAt));
  // A crashing function is asked again an hour later, so the alarm confirms it.
  bad = { "/mcp": 500 };
  r = await run(350, r);
  let a = nextSiteAlarm(null, r, r.checkedAt);
  assert.deepEqual([a.state, a.streak], ["down", 1]);
  r = await run(410, r);
  assert.deepEqual(hits, ["/", "/mcp"], "only the failed one and the home page");
  a = nextSiteAlarm(a, r, r.checkedAt);
  assert.deepEqual([a.streak, a.fail], [2, true], "an hour after it was first seen");
  bad = {};
  r = await run(470, r);
  assert.equal(nextSiteAlarm(a, r, r.checkedAt).state, "up", "and it clears the same way");
  // The whole site paused: the home page sees it within the hour, and every row is asked.
  bad = { "*": 402 };
  r = await run(530, r);
  assert.equal(r.down, all, "a paused site is reported whole");
  // Kept rows are no evidence: with no answer from the home page the alarm holds.
  const quiet = { checkedAt: "x", rows: [{ id: "home", status: "unreachable" }, { id: "mcp", status: "up", carried: true }] };
  assert.equal(nextSiteAlarm(a, quiet, new Date(t0).toISOString()).state, "down");
  bad = {};
  // An older report's rows have no time of their own: the report's time counts.
  r = await run(60, { checkedAt: new Date(t0).toISOString(), rows: ENDPOINT_PROBES.map((p) => ({ id: p.id, path: p.path, status: "up" })) });
  assert.equal(r.rows[1].checkedAt, new Date(t0).toISOString());
});

await ok("a failing endpoint turns the monitor to 'endpoint', naming it", () => {
  // Saturday: no full-build slot is expected, so only the probes decide.
  const at = "2026-11-21T12:00:00.000Z", now = Date.parse(at);
  // One successful full build after Friday's last slot, so the build side is
  // healthy and only the probes decide.
  const build = { id: 1, attempt: 1, workflow: "daily.yml", name: "Daily build", status: "completed", conclusion: "success", fullBuild: true, buildConclusion: "success", siteBuild: "success", publication: "success", createdAt: "2026-11-20T21:30:00.000Z", startedAt: "2026-11-20T21:30:00.000Z", updatedAt: "2026-11-20T21:50:00.000Z", logsChecked: true, diagnostics: { findings: [] } };
  const base = { version: 1, checkedAt: at, runs: [build] };
  const down = { ...base, endpoints: { checkedAt: at, rows: [{ id: "mcp-card", label: "MCP server card", path: "/.well-known/mcp.json", status: "down", detail: "HTTP 500 (the function crashed on Vercel)." }] } };
  const m = assessWorkflows(down, now);
  assert.equal(m.status, "endpoint");
  assert.match(m.detail, /MCP server card \(HTTP 500 \(the function crashed on Vercel\)\)/);
  assert.equal(m.endpoints.rows.length, 1);
  const healthy = { ...base, endpoints: { checkedAt: at, rows: [{ id: "mcp-card", label: "MCP server card", status: "up", detail: "HTTP 200." }, { id: "mcp", label: "MCP server", status: "unreachable", detail: "No answer from the site." }] } };
  assert.notEqual(assessWorkflows(healthy, now).status, "endpoint", "unreachable alone does not escalate");
  assert.notEqual(assessWorkflows(base, now).status, "endpoint", "older reports without probes are unchanged");
  assert.equal(assessWorkflows(base, now).siteAlarm, null);
  assert.equal(assessWorkflows({ ...down, siteAlarm: { version: 1, state: "down", streak: 2 } }, now).siteAlarm.streak, 2, "the alarm reaches the page and the audit");
});

await ok("the workflow asks the live site from the hourly run and a run started by hand only", () => {
  const yml = readFileSync(new URL("../.github/workflows/update-checker.yml", import.meta.url), "utf8");
  const rule = yml.match(/PROBE_SITE: \$\{\{ (.+) \}\}/)[1].replace(/github\.event\.schedule/g, "schedule").replace(/github\.event_name/g, "event").replace(/==/g, "===");
  const asks = new Function("event", "schedule", "return " + rule);
  assert.deepEqual([["schedule", "17 * * * *"], ["schedule", "47 * * * *"], ["workflow_run"], ["workflow_dispatch"]].map((a) => asks(...a)), ["1", "0", "0", "1"]);
});

console.log(`update-checker endpoints smoke: ${passed} passed`);
