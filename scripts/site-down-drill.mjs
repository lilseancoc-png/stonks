#!/usr/bin/env node
// The quarterly practice drill for an outage or a lost store (2026-12-23,
// docs/site-down.md "Practice drill"). Run by
// .github/workflows/restore-drill.yml, or by hand with the store's R2_*
// variables set:
//   1. copy the whole private store into a new folder (the Mac copy's code),
//   2. restore that copy into a second, empty folder and compare every file,
//   3. break things on purpose and check each one is caught: a damaged file,
//      a missing file, a target that is not empty, the live store as target,
//   4. pretend the site is down (a local 402 page) and back on old code, and
//      check the mirror's trigger, the outage list and the return check.
// The live store is only ever read: it is wrapped so that any write throws.
// Public log: fixed words, counts and sizes, never a file name or a ticker.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runExport } from "./archive-export.mjs";
import { checkCopy, folderStore, restoreStore } from "../lib/store-restore.mjs";
import { createStore, withPublishedGenerations } from "../lib/datastore.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;

// Reads pass through; every other call throws.
export function readOnly(store) {
  const reads = new Set(["get", "list", "rawGet", "rawList", "getPublication", "hasToken", "backend"]);
  return new Proxy(store, { get(target, name) {
    if (reads.has(name) || typeof name === "symbol") return target[name];
    if (typeof target[name] !== "function") return undefined;
    return () => { throw Object.assign(new Error("the drill never writes to the live store"), { code: "READ_ONLY" }); };
  } });
}
const codeOf = async (promise) => { try { await promise; return null; } catch (err) { return err?.code || "error"; } };

// Run one of the site's own scripts in a child process with a made-up key.
function run(script, args, env, dir) {
  return new Promise((resolve) => {
    const outFile = join(dir, `out-${Math.random().toString(36).slice(2)}`);
    const child = spawn(process.execPath, [join(HERE, script), ...args], { env: { PATH: process.env.PATH, HOME: dir, GITHUB_ACTIONS: "1", GITHUB_OUTPUT: outFile, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (d) => { text += d; }); child.stderr.on("data", (d) => { text += d; });
    child.on("close", async (code) => resolve({ code, text, out: await readFile(outFile, "utf8").catch(() => "") }));
  });
}
async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}

export async function runDrill({ store, log = console.log, workers = 12, sample = 60 }) {
  const root = await mkdtemp(join(tmpdir(), "restore-drill-"));
  const checks = [];
  const check = (name, ok, detail = "") => { checks.push({ name, ok: !!ok }); log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); };
  const live = readOnly(store);
  try {
    // 1. The copy. A second pass picks up files a build replaced meanwhile.
    const copy = join(root, "copy"), restored = join(root, "restored");
    let bytes = 0, res = null, manifest = null, have = 0;
    for (let pass = 0; pass < 3; pass++) {
      res = await runExport({ store: live, dir: copy, keepDays: 0, nowIso: new Date().toISOString(), log: () => {}, workers, csv: false });
      bytes += res.bytes;
      manifest = JSON.parse(await readFile(join(copy, "manifest.json"), "utf8"));
      have = Object.values(manifest.objects).filter((o) => !o.goneIso).length;
      if (!res.failed && have >= res.listed) break;
    }
    check("every file in the store was copied", !res.failed && have > 0 && have >= res.listed, `${have} of ${res.listed} files, ${mb(bytes)}${res.failed ? `, ${res.failed} failed` : ""}`);

    // 2. The restore, into an empty folder.
    const target = withPublishedGenerations(folderStore(restored));
    const r = await restoreStore({ from: copy, target, workers });
    check("the copy was restored into an empty place", r.complete, `${r.written} of ${r.files} files written`);
    check("every restored file has the right checksum", r.verified === r.files && !r.mismatched.length && !r.unexpected, `${r.verified} of ${r.files}`);
    // Not only the restore's own word: read through a new store object.
    const fresh = withPublishedGenerations(folderStore(restored));
    const pub = await fresh.getPublication({ fresh: true });
    const site = await fresh.list("");
    const wantSite = Object.keys(manifest.objects).filter((id) => id.startsWith("site:")).length;
    check("the site's data files open from the restored place", !!pub && site.length === wantSite, `${site.length} of ${wantSite}`);

    // 3. Break it on purpose, on a small part of the copy.
    const part = join(root, "part"), some = Object.entries(manifest.objects).filter(([, o]) => o.size > 0).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / sample)) === 0);
    for (const [, o] of some) { await mkdir(dirname(join(part, o.path)), { recursive: true }); await copyFile(join(copy, o.path), join(part, o.path)); }
    await writeFile(join(part, "manifest.json"), JSON.stringify({ ...manifest, objects: Object.fromEntries(some) }));
    const [damaged, gone] = [some[0][1], some[Math.floor(some.length / 2)][1]];
    const buf = await readFile(join(part, damaged.path)); buf[Math.floor(buf.length / 2)] ^= 0xff; await writeFile(join(part, damaged.path), buf);
    await rm(join(part, gone.path));
    const c = await checkCopy({ from: part });
    check("a damaged file is found", c.damaged.length === 1 && c.damaged[0] === damaged.path);
    check("a missing file is found", c.missing.length === 1 && c.missing[0] === gone.path);
    const bad = withPublishedGenerations(folderStore(join(root, "bad")));
    const b = await restoreStore({ from: part, target: bad, workers });
    check("a restore from a broken copy says it is not complete", !b.complete && b.verified === some.length - 2);
    check("a restore into a place that is not empty is refused", await codeOf(restoreStore({ from: part, target: fresh })) === "TARGET_NOT_EMPTY");
    check("a restore into the live store is refused before any write", await codeOf(restoreStore({ from: part, target: live })) === "TARGET_NOT_EMPTY");

    // 4. The outage, against a pretend site on this machine.
    const fake = { R2_SECRET_ACCESS_KEY: "drill-not-a-key", WEBULL_MIRROR_STRICT: "1" };
    await withServer((q, a) => { a.writeHead(402, { "content-type": "text/plain" }); a.end("Payment required"); }, async (base) => {
      const t = await run("webull-mirror-trigger.mjs", [], { ...fake, WEBULL_MIRROR_URL: `${base}/api/auth/webull-mirror` }, root);
      check("a paused site turns the mirror job red and asks for the outage list", t.code === 1 && /unreachable=1/.test(t.out));
      const p = await run("webull-return-guard.mjs", ["page"], { WEBULL_MIRROR_URL: `${base}/x` }, root);
      check("a paused site does not count as old code", p.code === 0 && !/stale=1/.test(p.out));
    });
    const list = await run("outage-list.mjs", ["--counts", `--from-folder=${restored}`], {}, root);
    check("the outage list opens from the restored copy", list.code === 0 && /held trades need a look/.test(list.text));
    const page = (days) => `<div data-built-at="${new Date(Date.now() - days * 86400000).toISOString()}"></div>`;
    await writeFile(join(root, "repo.html"), page(0));
    for (const [days, want] of [[3, true], [0, false]]) await withServer((q, a) => { a.writeHead(200, { "content-type": "text/html" }); a.end(page(days)); }, async (base) => {
      const p = await run("webull-return-guard.mjs", ["page"], { WEBULL_MIRROR_URL: `${base}/x`, RETURN_GUARD_PAGE: join(root, "repo.html") }, root);
      check(want ? "a site back on old code is noticed" : "a site on current code is let through", p.code === 0 && /stale=1/.test(p.out) === want);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
  const failed = checks.filter((x) => !x.ok).length;
  log(failed ? `Drill: ${failed} of ${checks.length} checks FAILED.` : `Drill: all ${checks.length} checks passed.`);
  return { checks, failed };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const missing = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"].filter((k) => !process.env[k]);
    if (missing.length) { console.log(`Drill: missing ${missing.join(", ")}.`); process.exit(2); }
    const { failed } = await runDrill({ store: createStore() });
    if (failed) process.exitCode = 1;
  } catch (err) {
    // The message can name a private file, so the public log gets its kind.
    console.log(`Drill: stopped (${err?.code || err?.name || "error"}).`);
    process.exitCode = 1;
  }
}
