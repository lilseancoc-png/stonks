#!/usr/bin/env node
// Checks scripts/scan-on-current-main.sh on throwaway git repos: a current
// main passes untouched, a moved main re-runs the scan once on the new code
// with a fresh data pull and freshness window, a second move refuses, changed
// dependencies reinstall, and a bad owner is refused. No network.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, "scan-on-current-main.sh");
let failures = 0;
let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) { failures++; console.error(`FAIL: ${msg}`); } };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const roots = [];

// A fake scanner that logs its own version and owner to the run log. When
// MOVE_AGAIN is set it pushes another commit to the remote mid-run.
function fakeScript(name, version) {
  return `import { appendFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
appendFileSync(process.env.RUN_LOG, ${JSON.stringify(name)} + " v${version} " + process.argv.slice(2).join(" ") + " fresh=" + (process.env.FRESHNESS_RUN_STARTED_AT || "") + " data=" + existsSync("data/scan-output.json") + "\\n");
if (${JSON.stringify(name)} === "sync-data.mjs") { mkdirSync("data", { recursive: true }); writeFileSync("data/pulled.json", "{}"); }
if (${JSON.stringify(name)}.startsWith("scan-")) { mkdirSync("data", { recursive: true }); writeFileSync("data/scan-output.json", "{}"); }
if (process.env.MOVE_AGAIN && ${JSON.stringify(name)}.startsWith("scan-")) {
  execFileSync("git", ["-C", process.env.OTHER_CLONE, "commit", "-q", "--allow-empty", "-m", "another merge"]);
  execFileSync("git", ["-C", process.env.OTHER_CLONE, "push", "-q", "origin", "HEAD:main"]);
}
`;
}

function writeScripts(dir, version) {
  mkdirSync(join(dir, "scripts"), { recursive: true });
  for (const n of ["scan-unusual.mjs", "scan-oi.mjs", "refresh-heatmap.mjs", "regen-static.mjs", "sync-data.mjs"]) {
    writeFileSync(join(dir, "scripts", n), fakeScript(n, version));
  }
  copyFileSync(SCRIPT, join(dir, "scripts", "scan-on-current-main.sh"));
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "scan-main-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  const work = join(root, "work");
  git(root, "clone", "-q", remote, work);
  for (const d of [work]) { git(d, "config", "user.email", "t@example.invalid"); git(d, "config", "user.name", "t"); }
  writeScripts(work, 1);
  writeFileSync(join(work, ".gitignore"), "/data/\n");
  writeFileSync(join(work, "package.json"), '{"name":"x","version":"1.0.0"}\n');
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "v1");
  git(work, "push", "-q", "origin", "HEAD:main");
  const other = join(root, "other");
  git(root, "clone", "-q", remote, other);
  git(other, "config", "user.email", "t@example.invalid"); git(other, "config", "user.name", "t");
  // A fake npm on PATH that only logs that it ran.
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash\necho "npm $*" >> "$RUN_LOG"\n`);
  chmodSync(join(bin, "npm"), 0o755);
  return { root, work, other, bin, log: join(root, "run.log"), env: join(root, "github.env") };
}

function landNewCommit(t, { version, deps = false }) {
  git(t.other, "pull", "-q", "origin", "main");
  writeScripts(t.other, version);
  if (deps) writeFileSync(join(t.other, "package.json"), `{"name":"x","version":"1.0.${version}"}\n`);
  git(t.other, "add", "-A");
  git(t.other, "commit", "-q", "-m", `v${version}`);
  git(t.other, "push", "-q", "origin", "HEAD:main");
}

function run(t, owner, extraEnv = {}) {
  writeFileSync(t.log, "");
  writeFileSync(t.env, "");
  const r = spawnSync("bash", ["scripts/scan-on-current-main.sh", owner], {
    cwd: t.work,
    encoding: "utf8",
    env: { ...process.env, PATH: `${t.bin}:${process.env.PATH}`, RUN_LOG: t.log, GITHUB_ENV: t.env, GITHUB_REF_NAME: "main", OTHER_CLONE: t.other, PRIVATE_DATA_ENABLED: "1", FRESHNESS_RUN_STARTED_AT: "2000-01-01T00:00:00.000Z", ...extraEnv },
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}`, log: readFileSync(t.log, "utf8"), ghEnv: readFileSync(t.env, "utf8") };
}

// 1. main did not move: nothing runs.
{
  const t = setup();
  mkdirSync(join(t.work, "data"));
  writeFileSync(join(t.work, "data", "scan-output.json"), "{}");
  const r = run(t, "unusual");
  ok(r.code === 0, `current main passes (exit ${r.code})`);
  ok(r.log === "", "current main runs no scan");
  ok(r.ghEnv === "", "current main leaves the freshness window alone");
  ok(existsSync(join(t.work, "data", "scan-output.json")), "current main keeps the scan's data");
}

// 2. main moved: re-run once on the new code with a fresh pull and window.
{
  const t = setup();
  mkdirSync(join(t.work, "data"));
  writeFileSync(join(t.work, "data", "scan-output.json"), "{}");
  landNewCommit(t, { version: 2 });
  const r = run(t, "unusual");
  ok(r.code === 0, `moved main re-runs and passes (exit ${r.code}): ${r.out}`);
  ok(git(t.work, "rev-parse", "HEAD") === git(t.other, "rev-parse", "HEAD"), "work tree now on the new main");
  const lines = r.log.trim().split("\n");
  ok(lines[0]?.startsWith("sync-data.mjs v2 pull --owner=unusual") && lines[0].includes("data=false"), `data pulled again from an empty folder first: ${lines[0]}`);
  ok(lines.some((l) => l.startsWith("scan-unusual.mjs v2")), "flow scan re-ran on the new code");
  ok(lines.some((l) => l.startsWith("refresh-heatmap.mjs v2")), "heatmap refresh re-ran");
  ok(lines.some((l) => l.startsWith("regen-static.mjs v2")), "pages rendered on the new code");
  ok(!lines.some((l) => l.startsWith("scan-oi")), "OI scan not run for the flow owner");
  ok(!r.log.includes("npm "), "no reinstall when dependencies did not change");
  const fresh = /FRESHNESS_RUN_STARTED_AT=(\S+)/.exec(r.ghEnv)?.[1];
  ok(fresh && fresh > "2020-01-01", `new freshness window written for later steps (${fresh})`);
  ok(lines.find((l) => l.startsWith("scan-unusual"))?.includes(`fresh=${fresh}`), "re-run sees the new freshness window");
  ok(r.out.includes("Running the scan again"), "log says the scan ran again");
}

// 3. OI owner, dependencies changed: reinstall, then the OI scan.
{
  const t = setup();
  landNewCommit(t, { version: 3, deps: true });
  const r = run(t, "oi");
  ok(r.code === 0, `OI re-run passes (exit ${r.code}): ${r.out}`);
  const lines = r.log.trim().split("\n");
  ok(lines[0] === "npm ci --no-audit --no-fund", `dependencies reinstalled first: ${lines[0]}`);
  ok(lines.some((l) => l.startsWith("sync-data.mjs v3 pull --owner=oi")), "OI data pulled again");
  ok(lines.some((l) => l.startsWith("scan-oi.mjs v3")), "OI scan re-ran on the new code");
  ok(!lines.some((l) => l.startsWith("scan-unusual") || l.startsWith("refresh-heatmap")), "flow steps not run for OI");
}

// 4. main moves again during the re-run: refuse.
{
  const t = setup();
  landNewCommit(t, { version: 4 });
  const r = run(t, "unusual", { MOVE_AGAIN: "1" });
  ok(r.code === 1, `second move refuses (exit ${r.code})`);
  ok(r.out.includes("moved again during the re-run"), "second move says why");
}

// 5. Legacy mode (no private store): no pull, still re-runs.
{
  const t = setup();
  landNewCommit(t, { version: 5 });
  const r = run(t, "oi", { PRIVATE_DATA_ENABLED: "" });
  ok(r.code === 0, `legacy re-run passes (exit ${r.code})`);
  ok(!r.log.includes("sync-data.mjs"), "legacy mode pulls nothing");
  ok(r.log.includes("scan-oi.mjs v5"), "legacy mode re-runs the scan");
}

// 6. Unknown owner.
{
  const t = setup();
  const r = run(t, "bake");
  ok(r.code === 2, `unknown owner refused (exit ${r.code})`);
}

for (const r of roots) rmSync(r, { recursive: true, force: true });
if (failures) { console.error(`scan-on-current-main smoke: ${failures} of ${checks} checks failed`); process.exit(1); }
console.log(`scan-on-current-main smoke: ${checks} checks passed`);
