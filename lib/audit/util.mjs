// Shared helpers for the audit suite (lib/audit/, docs/audit-pipeline.md).
// Read-only: nothing here writes data, places an order or calls an AI model.
import { spawn, execFileSync } from "node:child_process";
import { scriptRan } from "./touch.mjs";
import { readFile, readdir, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { etClock, sessionForDate, previousTradingDate } from "../us-equity-calendar.mjs";

export const ROOT = resolve(new URL("../../", import.meta.url).pathname);
export const SECRET_ENV_RE = /TOKEN|SECRET|API_KEY|PASSWORD|R2_|BLOB_|WEBULL_|DISCORD_|GEMINI_|ANTHROPIC_|CLAUDE_/;
export const STATES = Object.freeze(["pass", "warn", "fail", "skip"]);
export const STATE_RANK = Object.freeze({ fail: 3, warn: 2, pass: 1, skip: 0 });

export const num = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
export const round = (v, d = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
export const arr = (v) => (Array.isArray(v) ? v : []);
export const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
export const etDate = (ms) => etClock(ms).date;

// The worst state of a list ("skip" never outranks a real result).
export function worst(states, fallback = "pass") {
  let best = null;
  for (const s of states) if (s && (best == null || STATE_RANK[s] > STATE_RANK[best])) best = s;
  return best || fallback;
}

// A result. Items carry the subject (a file, page, ticker or trade id) and
// stay in the Owner-only report; the public log never prints them.
// `rows` is an optional table a check hands the report (prs.merged).
export function result(state, finding, { counts = null, items = null, detail = null, rows = null } = {}) {
  return { state, finding: String(finding || ""), ...(counts ? { counts } : {}), ...(items && items.length ? { items: items.slice(0, 200) } : {}), ...(detail ? { detail } : {}), ...(Array.isArray(rows) ? { rows: rows.slice(0, 60) } : {}) };
}
export const pass = (finding, extra) => result("pass", finding, extra);
export const warn = (finding, extra) => result("warn", finding, extra);
export const fail = (finding, extra) => result("fail", finding, extra);
export const skip = (finding, extra) => result("skip", finding, extra);
// One state from items: fail if any item fails, else warn if any warns.
export function fromItems(items, okText, badText, extra = {}) {
  const st = worst(items.map((i) => i.state), "pass");
  return result(st, st === "pass" ? okText : badText(items.filter((i) => i.state !== "pass")), { ...extra, items });
}

export async function pool(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); }
  }));
  return out;
}

// Child process with a hard timeout. Secrets are stripped unless keepEnv.
export function runCommand(cmd, args, { cwd = ROOT, timeoutMs = 240000, env = {}, keepEnv = false, maxBytes = 4 * 1024 * 1024 } = {}) {
  const base = keepEnv ? { ...process.env } : Object.fromEntries(Object.entries(process.env).filter(([k]) => !SECRET_ENV_RE.test(k)));
  return new Promise((done) => {
    const started = Date.now(), chunks = [];
    let size = 0, timedOut = false;
    let child;
    try { child = spawn(cmd, args, { cwd, env: { ...base, ...env }, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (err) { done({ code: -1, out: String(err.message), timedOut: false, ms: 0 }); return; }
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    const take = (c) => { if (size < maxBytes) { chunks.push(c); size += c.length; } };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (err) => take(Buffer.from(String(err.message))));
    child.on("close", (code, signal) => { clearTimeout(timer); done({ code: code ?? -1, signal, timedOut, ms: Date.now() - started, out: Buffer.concat(chunks).toString("utf8") }); });
  });
}
export const nodeScript = (args, opts) => { scriptRan(args); return runCommand(process.execPath, args, opts); };
// Last lines of a command's output, for the private report only.
export const tail = (text, n = 6) => String(text || "").trim().split("\n").slice(-n).join("\n").slice(-900);
// A failed test's detail: the thrown error's own line (an assert's message, and
// where it was thrown) ahead of the tail, which on its own keeps only the end
// of a printed AssertionError and drops which check failed.
export function failDetail(text, n = 6) {
  const out = String(text || "");
  const end = tail(out, n);
  const m = out.match(/^[ \t]*(?:[A-Z]\w*)?Error(?: \[[A-Z_]+\])?:[^\n]*/m);
  if (!m) return end;
  const line = m[0].trim().slice(0, 300);
  if (end.includes(line)) return end;
  const at = out.slice(m.index).match(/^[ \t]+at [^\n]*scripts\/[^\n]*/m);
  return [line, at ? at[0].trim().slice(0, 200) : null, end].filter(Boolean).join("\n");
}

export function git(args, cwd = ROOT) {
  try { return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; }
}
export const headCommit = () => git(["rev-parse", "HEAD"]);
export const isShallow = () => git(["rev-parse", "--is-shallow-repository"]) === "true";

export async function readText(path) { try { return await readFile(resolve(ROOT, path), "utf8"); } catch { return null; } }
export async function listFiles(dir, re = /./) {
  try { return (await readdir(resolve(ROOT, dir))).filter((f) => re.test(f)).sort(); } catch { return []; }
}
export async function exists(path) { try { await stat(resolve(ROOT, path)); return true; } catch { return false; } }
// Tracked source files (git), for repo scans.
export function trackedFiles(globs = ["*.mjs", "*.js"]) {
  const out = git(["ls-files", "-z", "--", ...globs]);
  return out ? out.split("\0").filter(Boolean) : [];
}

// The last N trading sessions ending on or before the ET date of `ms`.
export function lastSessions(ms, n) {
  let d = etDate(ms);
  const out = [];
  if (!sessionForDate(d)?.open) d = previousTradingDate(d);
  while (d && out.length < n) { out.push(d); d = previousTradingDate(d); }
  return out;
}
export { etClock, sessionForDate, previousTradingDate, join };
