// Put the private store back from its Mac copy (2026-12-23, site-down
// protection, docs/site-down.md).
//
// The copy is the folder scripts/archive-export.mjs keeps: manifest.json with
// a SHA-256 for every file, raw/<store path> for the private `_stonks/`
// records and site/current/<key> for the site's data files. A restore reads
// that folder and writes a NEW, EMPTY place: another bucket or a local
// folder. It never writes over anything:
// - the target must hold no object at all, or only an unfinished restore of
//   this same copy (the marker RESTORE_STATE_KEY says so, `resume`); a file
//   there that differs from the copy, such as settings the Owner has saved
//   since, stops it;
// - a file whose bytes do not match the manifest is named and left out,
//   never written (the drive copy is tried first when there is one);
// - every file written is read back and its SHA-256 compared.
//
// What the copy does not hold and a restore cannot bring back: the Schwab
// sign-in (never exported), locks, old publications of the site data, and
// anything saved after the last copy.
//
// Pure file and store work: no network of its own, no AI.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { REQUEST_TIME_EXCLUSIVE_KEYS } from "./data-ownership.mjs";
import { DATA_GENERATION_PREFIX, DATA_PUBLICATION_POINTER_KEY } from "./datastore.mjs";
import { parseArchiveKey } from "./data-archive.mjs";
import { PRUNED_KEY, readPruned, isPruned } from "./data-archive-receipt.mjs";

export const RESTORE_STATE_KEY = "_stonks/restore/v1/state.json";
const COPY_MANIFEST = "manifest.json";
// One publication batch of site files held in memory at a time.
const BATCH_BYTES = 48 * 1048576;
const BATCH_FILES = 80;
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const refuse = (code, message) => Object.assign(new Error(message), { code });

async function pool(items, workers, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(Math.max(1, workers), items.length || 1) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// --- A folder that acts as a store -------------------------------------------
// The same four calls the R2 backend has, one file per object, so the restore
// (and the quarterly drill) runs the real publication code against an empty
// folder.
export function folderStore(dir) {
  const root = resolve(dir);
  const fileOf = (key) => {
    const file = resolve(root, ...String(key).split("/"));
    if (!String(key) || !file.startsWith(root + sep)) throw new Error("a store path may not leave its folder");
    return file;
  };
  async function walk(at, prefix, out) {
    let entries = [];
    try { entries = await readdir(at, { withFileTypes: true }); } catch (err) { if (err?.code === "ENOENT") return out; throw err; }
    for (const e of entries) {
      const key = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(at, e.name), key, out);
      else { const s = await stat(join(at, e.name)); out.push({ key, size: s.size, uploadedAt: s.mtime.toISOString() }); }
    }
    return out;
  }
  return {
    async get(key) { try { return await readFile(fileOf(key)); } catch (err) { if (err?.code === "ENOENT") return null; throw err; } },
    async put(key, body) {
      const file = fileOf(key);
      await mkdir(dirname(file), { recursive: true });
      // Written beside the target, then renamed, so a stopped run never
      // leaves half a file under the real name.
      const tmp = `${file}.part`;
      await writeFile(tmp, body);
      await rename(tmp, file);
    },
    async del(key) { await rm(fileOf(key), { force: true }); },
    async list(prefix = "") { return (await walk(root, "", [])).filter((o) => o.key.startsWith(prefix) && !o.key.endsWith(".part")).sort((a, b) => a.key < b.key ? -1 : 1); },
    hasToken: () => true,
    backend: "folder",
  };
}

// --- The copy ----------------------------------------------------------------
async function readCopyManifest(dir) {
  let m = null;
  try { m = JSON.parse(await readFile(join(dir, COPY_MANIFEST), "utf8")); }
  catch (err) { throw refuse("NO_COPY", `No readable ${COPY_MANIFEST} in ${dir} (${err?.code || "not valid JSON"}). Is this the copy folder?`); }
  if (!m?.objects || !Object.keys(m.objects).length) throw refuse("NO_COPY", `The ${COPY_MANIFEST} in ${dir} lists no files.`);
  return m;
}

// Bytes of one listed file, from the first folder whose copy matches the
// manifest's SHA-256. { body } or { why: "missing" | "damaged" }.
async function readListed(item) {
  let why = "missing";
  for (const root of item.roots) {
    const file = resolve(root, ...item.path.split("/"));
    if (!file.startsWith(resolve(root) + sep)) return { body: null, why: "damaged" };
    let buf = null;
    try { buf = await readFile(file); } catch { continue; }
    if (sha256(buf) === item.sha256) return { body: buf, why: null };
    why = "damaged";
  }
  return { body: null, why };
}

// What a restore of this copy would write. `drive` is the external drive's
// copy (scripts/archive-to-drive.mjs), which still holds the old dated files
// the Mac has cleared.
export async function planRestore({ from, drive = null }) {
  const manifest = await readCopyManifest(from);
  let driveObjects = {};
  if (drive) driveObjects = (await readCopyManifest(drive)).objects;
  const all = { ...Object.fromEntries(Object.entries(driveObjects).filter(([id]) => !manifest.objects[id])), ...manifest.objects };
  const itemOf = (id, o) => ({ id, kind: id.startsWith("site:") ? "site" : "raw", key: String(o.key), path: String(o.path), sha256: o.sha256, size: Number(o.size) || 0,
    pruned: !!o.pruned, gone: !!o.goneIso, roots: [...(o.pruned ? [] : [from]), ...(drive ? [drive] : [])] });
  // Archive days the store itself cleared once the Mac held them stay out of
  // the new store too: its own list of cleared days comes back with it.
  let cleared = readPruned(null);
  const tomb = manifest.objects["raw:" + PRUNED_KEY];
  if (tomb) { const got = await readListed(itemOf("raw:" + PRUNED_KEY, tomb)); if (got.body) cleared = readPruned(got.body.toString("utf8")); }
  const items = [], leftOut = { cleared: 0, onDriveOnly: 0 };
  for (const [id, o] of Object.entries(all)) {
    const day = id.startsWith("raw:") ? parseArchiveKey(o.key) : null;
    if (day && isPruned(cleared, day.kind, day.date)) { leftOut.cleared++; continue; }
    const item = itemOf(id, o);
    if (item.pruned && !drive) { leftOut.onDriveOnly++; continue; }
    items.push(item);
  }
  items.sort((a, b) => a.id < b.id ? -1 : 1);
  return { items, leftOut, copiedAtIso: manifest.updatedAtIso || null, gone: items.filter((i) => i.gone).length, bytes: items.reduce((n, i) => n + i.size, 0) };
}

// Read every listed file and check its SHA-256. Writes nothing.
export async function checkCopy({ from, drive = null, workers = 4 }) {
  const plan = await planRestore({ from, drive });
  const missing = [], damaged = [];
  let ok = 0;
  await pool(plan.items, workers, async (item) => {
    const got = await readListed(item);
    if (got.body) ok++;
    else (got.why === "damaged" ? damaged : missing).push(item.path);
  });
  return { files: plan.items.length, bytes: plan.bytes, ok, missing: missing.sort(), damaged: damaged.sort(), copiedAtIso: plan.copiedAtIso, leftOut: plan.leftOut, gone: plan.gone };
}

// --- The restore -------------------------------------------------------------
// `target` is a store from createStore() or withPublishedGenerations().
// Throws (code TARGET_NOT_EMPTY / TARGET_OTHER_RESTORE) before writing
// anything when the target is not empty. `dry` stops there: it says what
// would be written and writes nothing.
export async function restoreStore({ from, drive = null, target, resume = false, dry = false, nowIso = new Date().toISOString(), workers = 8, log = () => {} }) {
  const plan = await planRestore({ from, drive });
  // Site data files go through a publication; everything else, including the
  // small files the site writes on a click, sits at its own fixed path.
  const generational = (i) => i.kind === "site" && !REQUEST_TIME_EXCLUSIVE_KEYS.has(i.key);
  const direct = plan.items.filter((i) => !generational(i));
  const already = new Set();
  const held = await target.rawList("");
  if (held.length) {
    if (!resume) throw refuse("TARGET_NOT_EMPTY", `The target already holds ${held.length} file${held.length === 1 ? "" : "s"}. A restore writes only into an empty place.`);
    let state = null;
    try { const b = await target.rawGet(RESTORE_STATE_KEY); state = b == null ? null : JSON.parse(Buffer.from(b).toString("utf8")); } catch { /* not ours */ }
    const mine = new Set(plan.items.map((i) => i.key));
    const strange = held.filter((o) => o.key !== RESTORE_STATE_KEY && o.key !== DATA_PUBLICATION_POINTER_KEY && !o.key.startsWith(DATA_GENERATION_PREFIX) && !mine.has(o.key));
    // A build or a scan that has since published there means the place is in
    // use: its newest publication would no longer be this restore's.
    let owner = "restore";
    try { owner = (await target.getPublication({ fresh: true }))?.manifest?.owner ?? "restore"; } catch { owner = "unreadable"; }
    let changed = 0;
    const there = new Set(held.map((o) => o.key));
    await pool(direct.filter((i) => there.has(i.key)), workers, async (item) => {
      const b = await target.rawGet(item.key);
      if (b != null && sha256(Buffer.from(b)) === item.sha256) already.add(item); else changed++;
    });
    if (!state || state.finishedAtIso || state.copiedAtIso !== plan.copiedAtIso || strange.length || changed || owner !== "restore")
      throw refuse("TARGET_OTHER_RESTORE", "The target does not hold an unfinished restore of this same copy, so it cannot be continued.");
  }
  if (dry) return { dry: true, files: plan.items.length, bytes: plan.bytes, already: already.size, leftOut: plan.leftOut, gone: plan.gone, copiedAtIso: plan.copiedAtIso, complete: false };
  const state = { v: 1, startedAtIso: nowIso, copiedAtIso: plan.copiedAtIso, files: plan.items.length, finishedAtIso: null };
  const saveState = () => target.rawPut(RESTORE_STATE_KEY, Buffer.from(JSON.stringify(state)));
  await saveState();

  const missing = [], damaged = [], written = [...already];
  const load = async (item) => {
    const got = await readListed(item);
    if (!got.body) (got.why === "damaged" ? damaged : missing).push(item.path);
    return got.body;
  };
  // 1. Private records and the files the site writes on a click.
  await pool(direct.filter((i) => !already.has(i)), workers, async (item) => {
    const body = await load(item);
    if (!body) return;
    if (item.kind === "raw") await target.rawPut(item.key, body); else await target.put(item.key, body);
    written.push(item);
    if (written.length % 2000 === 0) log(`${written.length} files written`);
  });
  // 2. The site's data files, through the same publication step every build
  //    uses, a batch at a time.
  let batch = new Map(), batchItems = [], batchBytes = 0;
  const flush = async () => {
    if (!batch.size) return;
    await target.publishGeneration({ owner: "restore", updates: batch });
    written.push(...batchItems);
    batch = new Map(); batchItems = []; batchBytes = 0;
  };
  for (const item of plan.items.filter(generational)) {
    const body = await load(item);
    if (!body) continue;
    batch.set(item.key, body); batchItems.push(item); batchBytes += body.length;
    if (batchBytes >= BATCH_BYTES || batch.size >= BATCH_FILES) await flush();
  }
  await flush();
  log(`${written.length} files written, reading them back`);

  // 3. Read everything back.
  const mismatched = [];
  let verified = 0;
  await pool(written, workers, async (item) => {
    let back = null;
    try { back = item.kind === "raw" ? await target.rawGet(item.key) : await target.get(item.key); } catch { /* counted below */ }
    if (back != null && sha256(Buffer.from(back)) === item.sha256) verified++; else mismatched.push(item.path);
  });
  const wantSite = new Set(written.filter((i) => i.kind === "site").map((i) => i.key));
  const listed = await target.list("");
  const unexpected = listed.filter((o) => !wantSite.has(o.key)).length;
  const complete = !missing.length && !damaged.length && !mismatched.length && !unexpected && listed.length === wantSite.size;
  // The marker closes only when every file is there and right. Otherwise the
  // same restore can be continued, for example with the drive's copy.
  if (complete) { state.finishedAtIso = nowIso; await saveState(); }
  return { files: plan.items.length, bytes: plan.bytes, written: written.length, verified, missing: missing.sort(), damaged: damaged.sort(), mismatched: mismatched.sort(), unexpected,
    leftOut: plan.leftOut, gone: plan.gone, copiedAtIso: plan.copiedAtIso, complete };
}
