// What a check can reach: the clone (always), the private store (R2 or a
// hydrated data/ folder), the public site over HTTP, GitHub's API and the
// project's bench folder. Every reader is read-only and cached per run.
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { execFile } from "node:child_process";
import { ROOT, headCommit, isShallow } from "./util.mjs";
import { createTouches, touchingStore, setTouchSink } from "./touch.mjs";

export const AUDIT_REPORT_KEY = "audit-report.json";
export const DEFAULT_ORIGIN = "https://mingstreet.app";
export const DEFAULT_REPO = "lilseancoc-png/stonks";
export const DEFAULT_BENCH = "/mnt/project-files/bench/bench";

function parse(buf) {
  if (buf == null) return { payload: null, error: null, bytes: 0 };
  try { return { payload: JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)), error: null, bytes: buf.length }; }
  catch { return { payload: null, error: "invalid", bytes: buf.length }; }
}

// A store-like reader over a folder laid out like data/ (keys are paths).
export function dirStore(dir) {
  const path = (key) => resolve(dir, key);
  return {
    backend: "dir",
    async get(key) { try { return await readFile(path(key)); } catch (err) { if (err.code === "ENOENT") return null; throw err; } },
    async rawGet(key) { try { return await readFile(path(key)); } catch (err) { if (err.code === "ENOENT") return null; throw err; } },
    async rawList(prefix) {
      const base = path(prefix.replace(/[^/]*$/, ""));
      try { return (await readdir(base)).map((f) => ({ key: join(prefix.replace(/[^/]*$/, ""), f) })).filter((e) => e.key.startsWith(prefix)); } catch { return []; }
    },
  };
}

export async function openStore({ dataDir = null } = {}) {
  if (dataDir) return dirStore(dataDir);
  const env = process.env;
  if (!(env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET)) return null;
  const { createStore } = await import("../datastore.mjs");
  return createStore();
}

export function githubClient({ token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "", repo = process.env.GITHUB_REPOSITORY || DEFAULT_REPO, api = process.env.GITHUB_API_URL || "https://api.github.com", useCli = true } = {}) {
  const viaCli = (path) => new Promise((done, failed) => {
    execFile("gh", ["api", path.replace(/^\//, "")], { maxBuffer: 32 * 1024 * 1024, timeout: 30000 }, (err, out, errOut) => {
      if (err) failed(Object.assign(new Error(`gh api ${path.split("?")[0]} failed`), { status: /HTTP 404|Not Found/.test(String(errOut) + String(out)) ? 404 : null })); else { try { done(JSON.parse(out)); } catch { failed(new Error("bad JSON")); } }
    });
  });
  async function get(path) {
    if (!token) {
      if (!useCli) throw new Error("no GitHub token");
      return viaCli(path);
    }
    const res = await fetch(`${api.replace(/\/$/, "")}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 401 && useCli) return viaCli(path);
    if (!res.ok) throw Object.assign(new Error(`GET ${path.split("?")[0]} -> HTTP ${res.status}`), { status: res.status });
    return res.json();
  }
  return { repo, get, hasToken: !!token };
}

// Build the run context. Each `has` flag says whether a kind of check can run.
export async function createContext(opts = {}) {
  const now = opts.now ?? Date.now();
  // Every read is booked to the check that made it (the coverage map).
  const touches = createTouches();
  setTouchSink(touches.touch);
  const store = touchingStore(opts.store !== undefined ? opts.store : await openStore({ dataDir: opts.dataDir }), touches.touch);
  const cache = new Map();
  const read = async (key) => {
    touches.touch("data", key);
    if (!store) return { payload: null, error: "no-store", bytes: 0 };
    if (!cache.has(key)) cache.set(key, (async () => { try { return parse(await store.get(key)); } catch { return { payload: null, error: "unavailable", bytes: 0 }; } })());
    return cache.get(key);
  };
  const readRaw = async (key) => {
    touches.touch("data", key);
    if (!store || typeof store.rawGet !== "function") return { payload: null, error: "no-store", bytes: 0 };
    const k = "raw:" + key;
    if (!cache.has(k)) cache.set(k, (async () => {
      try {
        let buf = await store.rawGet(key);
        if (buf && key.endsWith(".gz")) buf = (await import("node:zlib")).gunzipSync(buf);
        return parse(buf);
      } catch { return { payload: null, error: "unavailable", bytes: 0 }; }
    })());
    return cache.get(k);
  };
  const benchDir = opts.benchDir ?? (existsSync(DEFAULT_BENCH) ? DEFAULT_BENCH : null);
  const github = opts.github !== undefined ? opts.github : githubClient();
  const origin = (opts.origin || DEFAULT_ORIGIN).replace(/\/$/, "");
  const rawFetchSite = opts.fetchSite || (async (path, init = {}) => fetch(origin + path, { redirect: "manual", ...init, signal: AbortSignal.timeout(init.timeoutMs || 20000) }));
  const fetchSite = (path, init) => {
    const p = String(path || "");
    if (/^\/(api\/)?data\//.test(p)) touches.touch("data", p); else touches.touch("endpoint", p);
    return rawFetchSite(path, init);
  };
  const site = opts.site !== false;
  return {
    root: ROOT, now, nowIso: new Date(now).toISOString(),
    commit: opts.commit ?? headCommit(), shallow: opts.shallow ?? isShallow(),
    store, read, readRaw,
    github, origin, fetchSite, benchDir,
    previous: opts.previous ?? null,
    baseline: opts.baseline ?? opts.previous?.commit ?? null,
    playwright: opts.playwright ?? process.env.PLAYWRIGHT_MODULE ?? null,
    has: {
      repo: true,
      store: !!store,
      site,
      github: !!github && opts.githubOk !== false,
      bench: !!benchDir,
      owner: false,
    },
    memo: new Map(),
    touches,
    touch: touches.touch,
    quick: !!opts.quick,
    log: opts.log || (() => {}),
  };
}

// One shared computation per run (the site page pass, the book positions).
export function memo(ctx, key, fn) {
  if (!ctx.memo.has(key)) ctx.memo.set(key, Promise.resolve().then(fn));
  return ctx.memo.get(key);
}

export async function loadPrevious(ctx, file = null) {
  if (file) { try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; } }
  const r = await ctx.read(AUDIT_REPORT_KEY);
  return r.payload || null;
}
