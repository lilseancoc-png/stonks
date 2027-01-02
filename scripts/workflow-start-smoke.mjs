// Starting one workflow from another (lib/workflow-start.mjs) and the engines
// clock that uses it. Offline: a made-up GitHub, no real wait in the unit
// cases. Run by workflow-schedule-smoke.mjs.

import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { START_WAITS_MS, startWorkflow, startedSince } from "../lib/workflow-start.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const T0 = Date.parse("2026-12-31T11:30:00Z");
const TITLE = "Engine build 12:00 ET";
const run = (secondsAfter, over = {}) => ({ event: "workflow_dispatch", created_at: new Date(T0 + secondsAfter * 1000).toISOString(), display_title: TITLE, ...over });

// answers: one per ask (a status, or "none" for no answer). lists: one pair per
// look, [filtered list, plain list]; a number is an HTTP failure.
async function scene({ answers, lists = [], ...opts }) {
  const asks = [], waits = [], lines = [];
  let looks = 0, reads = 0;
  const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    if (init.method === "POST") {
      asks.push(JSON.parse(init.body));
      const a = answers[asks.length - 1];
      if (a === "none") throw new Error("The operation was aborted due to timeout");
      return reply(a, a === 204 ? null : { message: "Failed to run workflow dispatch" });
    }
    const pair = lists[looks] || [[], []];
    if (++reads % 2 === 0) looks += 1;
    const list = pair[url.includes("event=workflow_dispatch") ? 0 : 1];
    return typeof list === "number" ? reply(list, {}) : reply(200, { workflow_runs: list });
  };
  const out = await startWorkflow({
    repo: "o/r", token: "secret-token", workflow: "webull-mirror.yml", inputs: { follow_ups: "2" },
    fetchImpl, sleep: async (ms) => { waits.push(ms); }, now: () => T0, log: (l) => lines.push(l), ...opts,
  });
  assert(!lines.join("\n").includes("secret-token"), "the log never holds the token");
  return { ...out, asked: asks.length, asks, waits, looks, lines };
}

// A normal start: one ask, no wait, no look.
let s = await scene({ answers: [204] });
assert.deepEqual([s.ok, s.asked, s.waits.length, s.looks], [true, 1, 0, 0]);
assert.deepEqual(s.asks[0], { ref: "main", inputs: { follow_ups: "2" } });

// The morning of 2026-12-31: HTTP 500 and no run. Asked again, started.
s = await scene({ answers: [500, 204] });
assert.deepEqual([s.ok, s.asked, s.found], [true, 2, false]);
assert.deepEqual(s.waits, [START_WAITS_MS[0]]);
assert.deepEqual(s.asks[1], s.asks[0], "the second ask is the same as the first");

// No answer at all is asked again too; a refusal is not.
assert.equal((await scene({ answers: ["none", 204] })).asked, 2);
for (const status of [403, 404, 422]) {
  s = await scene({ answers: [status] });
  assert.deepEqual([s.ok, s.asked, s.waits.length], [false, 1, 0], `HTTP ${status} is final`);
}

// HTTP 500 but the run did start: found in either list, never started twice.
for (const pair of [[[run(1)], []], [[], [run(1)]], [500, [run(1)]]]) {
  for (const once of [false, true]) {
    s = await scene({ answers: [500], lists: [pair], once, title: TITLE });
    assert.deepEqual([s.ok, s.asked, s.found], [true, 1, true], "a run that started is not started again");
  }
}
// It shows up only at the second look, after a second failure.
s = await scene({ answers: [500, 500], lists: [[[], []], [[], [run(20)]]] });
assert.deepEqual([s.ok, s.asked, s.found], [true, 2, true]);

// What does not count as this start: an older run, another title, a cron run.
assert.equal(startedSince([run(-11)], T0), false);
assert.equal(startedSince([run(-5)], T0), true, "a small clock difference still counts");
assert.equal(startedSince([run(2, { display_title: "Daily build" })], T0, TITLE), false);
assert.equal(startedSince([run(2, { event: "schedule" })], T0), false);
assert.equal(startedSince(null, T0), false);
assert.equal(startedSince([null, {}], T0), false);

// The list can't be read: a Webull pass is asked for again, an engine build
// waits until both lists say no.
s = await scene({ answers: [500, 204], lists: [[500, []]] });
assert.deepEqual([s.ok, s.asked], [true, 2]);
s = await scene({ answers: [500, 204], lists: [[500, []], [[], []]], once: true });
assert.deepEqual([s.ok, s.asked, s.waits.length], [true, 2, 2]);
s = await scene({ answers: [500], lists: [[500, 500], [500, 500]], once: true });
assert.deepEqual([s.ok, s.asked], [false, 1]);

// GitHub stays down: three asks, about a minute, a warning, and no throw.
s = await scene({ answers: [500, 502, "none"] });
assert.deepEqual([s.ok, s.asked, s.waits.length], [false, 3, 2]);
assert.match(s.lines.at(-1), /^::warning::.*webull-mirror\.yml was not started \(asked 3 times\)/);
assert(START_WAITS_MS.reduce((a, b) => a + b, 0) <= 90000, "the retries never hold a build for long");

// ------------------------------------------ the real clock, against a local GitHub
async function clock(nowIso) {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { got.push([req.method, req.url.split("/").at(-2), JSON.parse(body || "null")]); res.writeHead(204).end(); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const child = spawn(process.execPath, [join(root, "scripts/engines-clock.mjs"), "--now", nowIso], {
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t", GITHUB_REF_NAME: "main", GITHUB_API_URL: `http://127.0.0.1:${server.address().port}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (c) => { log += c; });
  const code = await new Promise((r) => child.on("close", r));
  server.close();
  assert.equal(code, 0, log);
  return got;
}
const [build, pass] = await Promise.all([clock("2026-12-30T16:59:59.500Z"), clock("2026-12-31T11:29:59.500Z")]);
assert.deepEqual(build, [
  ["POST", "daily.yml", { ref: "main", inputs: { engine_slot: "true", reason: TITLE } }],
  ["POST", "engines-clock.yml", { ref: "main", inputs: {} }],
], "the midday build, then the next clock run");
assert.deepEqual(pass, [
  ["POST", "webull-mirror.yml", { ref: "main", inputs: { follow_ups: "2" } }],
  ["POST", "engines-clock.yml", { ref: "main", inputs: {} }],
], "the 6:30 AM ET pass, then the next clock run");
// The build is found by its title, so daily.yml must show the reason as one.
assert.match(readFileSync(join(root, ".github/workflows/daily.yml"), "utf8"), /^run-name: \$\{\{ inputs\.reason \|\| 'Daily build' \}\}$/m);

// The clock's checkout holds only the files it names: every import must be there.
const named = readFileSync(join(root, ".github/workflows/engines-clock.yml"), "utf8").match(/sparse-checkout: \|\n([\s\S]*?)\n\s+sparse-checkout-cone-mode/)[1].split("\n").map((l) => l.trim());
const need = new Set(), queue = ["scripts/engines-clock.mjs"];
while (queue.length) {
  const file = queue.pop();
  if (need.has(file)) continue;
  need.add(file);
  for (const m of readFileSync(join(root, file), "utf8").matchAll(/^import [^;]*?from "(\.[^"]+)"/gm)) queue.push(normalize(join(dirname(file), m[1])));
}
assert.deepEqual([...need].filter((f) => !named.includes(f)), [], "the clock's checkout misses a file it imports");

console.log("workflow-start smoke passed");
