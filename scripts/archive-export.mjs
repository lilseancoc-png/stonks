#!/usr/bin/env node
// Copy the private store to your Mac (2026-12-04, data storage audit fix 7).
//
//   node --env-file=$HOME/.mingstreet/r2-read.env scripts/archive-export.mjs
//   options: --to=DIR (default ~/Mingstreet-archive)  --keep-days=90
//            --no-site (skip the current site data)  --dry (list, write nothing)
//            --no-send (print the receipt only; do not send it to the site)
//
// Needs only a READ-ONLY R2 key (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET). It lists and reads; it never writes,
// deletes or publishes anything in the store. Safe to run any time, any
// number of times: only new or changed objects are downloaded.
//
// What lands in DIR:
//   raw/<store path>            every private record (dated archive, sports,
//                               Webull data, Owner records...), byte for byte
//   site/current/<key>          the site's current data files (latest only)
//   browse/<kind>/<YYYY>/<date>-<name>.csv   the dated archive as CSV
//   index.html                  open this: every day of every kind, with links
//   manifest.json               every file with its size and SHA-256
//   receipt.txt                 what this Mac now holds, for the site's Data
//                               archive page: paste it there and the site
//                               clears its copy of those days a week later
//
// Each download is checked: the file on disk must hash to the bytes received,
// and a .gz must open. A file that fails is removed and retried next run.
// The Mac keeps --keep-days of dated files; an older one is deleted from the
// Mac ONLY when scripts/archive-to-drive.mjs has copied and verified it on a
// drive. Nothing is ever deleted from the store.
import { mkdir, readFile, rename, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { parseArchiveKey, unpackArchive, ARCHIVE_PREFIX } from "../lib/data-archive.mjs";
import { archiveDayCsv, browseIndexHtml } from "../lib/archive-browse.mjs";
import { buildReceipt, RECEIPT_TOKEN_KEY, readReceiptToken } from "../lib/data-archive-receipt.mjs";

export const MANIFEST = "manifest.json";
// _stonks/schwab/: the Owner's sealed Schwab sign-in is never exported.
// _stonks/cpu-meter/: a week of small server time counters, not a record.
const SKIP_RAW = [/^_stonks\/generations\//, /^_stonks\/published\.json$/, /^_stonks\/leases?\//, /^_stonks\/schwab\//, /^_stonks\/cpu-meter\//];
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const safePath = (key) => String(key).split("/").filter((p) => p && p !== "." && p !== "..").join("/");

export async function readManifest(dir) {
  try { const m = JSON.parse(await readFile(join(dir, MANIFEST), "utf8")); if (m && m.objects) return m; } catch { /* first run */ }
  return { v: 1, updatedAtIso: null, objects: {}, days: [], raw: { objects: 0, bytes: 0 }, drive: null };
}

// Days (ET) between two YYYY-MM-DD dates.
const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);

// `workers` files are read at once (1 on the Mac; the restore drill,
// scripts/site-down-drill.mjs, uses more to copy the whole store quickly).
export async function runExport({ store, dir, keepDays = 90, site = true, dry = false, nowIso = new Date().toISOString(), log = console.log, workers = 1, csv = true }) {
  const m = await readManifest(dir);
  const todo = [];
  // 1. Private records, every path except publication internals.
  const rawList = (await store.rawList("_stonks/")).filter((o) => !SKIP_RAW.some((re) => re.test(o.key)));
  for (const o of rawList) todo.push({ id: "raw:" + o.key, key: o.key, size: Number(o.size) || 0, uploadedAt: o.uploadedAt || null, path: "raw/" + safePath(o.key), read: () => store.rawGet(o.key) });
  // 2. The current site data (logical keys of the live publication).
  if (site) {
    for (const o of await store.list("")) todo.push({ id: "site:" + o.key, key: o.key, size: Number(o.size) || 0, uploadedAt: o.uploadedAt || null, path: "site/current/" + safePath(o.key), read: () => store.get(o.key) });
  }
  // A file the store no longer lists stays in this copy, marked with the day
  // it was first missing, so a restore can say how many there are.
  if (!dry) {
    const listed = new Set(todo.map((t) => t.id));
    for (const [id, o] of Object.entries(m.objects)) {
      if (listed.has(id)) delete o.goneIso;
      else if (site || id.startsWith("raw:")) o.goneIso ||= nowIso;
    }
  }
  let copied = 0, same = 0, failed = 0, bytes = 0;
  const copyOne = async (t) => {
    const prev = m.objects[t.id];
    // Same size and upload time = same object. A key the store lists with no
    // upload time (the small request-time Owner files) is read again each run.
    if (prev && t.uploadedAt && prev.size === t.size && prev.uploadedAt === t.uploadedAt && (prev.pruned || prev.sha256)) { same++; return; }
    if (dry) { log(`(dry) would copy ${t.path} ${t.size} B`); return; }
    try {
      const body = await t.read();
      if (body == null) return;
      const buf = Buffer.from(body);
      const file = join(dir, t.path), part = `${file}.part`;
      await mkdir(dirname(file), { recursive: true });
      // Written beside the copy already here and swapped in only once checked,
      // so a failed download never costs the last good copy.
      let h;
      try {
        await writeFile(part, buf);
        // Verify: what is on disk hashes to what was received, and a gzip opens.
        const back = await readFile(part);
        h = sha256(buf);
        if (sha256(back) !== h) throw new Error("checksum mismatch on disk");
        if (/\.gz$/.test(t.path) || (buf[0] === 0x1f && buf[1] === 0x8b)) gunzipSync(back);
        await rename(part, file);
      } catch (err) { await rm(part, { force: true }).catch(() => {}); throw err; }
      m.objects[t.id] = { key: t.key, path: t.path, size: t.size, uploadedAt: t.uploadedAt, sha256: h, copiedAtIso: nowIso, onDrive: false };
      copied++; bytes += buf.length;
      // The dated archive also gets CSVs for browsing.
      const p = t.id.startsWith("raw:") ? parseArchiveKey(t.key) : null;
      if (p && csv) await writeDayCsv(dir, m, p, buf, t.path);
    } catch (err) {
      failed++;
      log(`copy failed: ${t.path} (${String(err?.message || err).split("\n")[0]})`);
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.floor(workers) || 1) }, async () => {
    while (next < todo.length) await copyOne(todo[next++]);
  }));
  // 3. Mac retention: dated files past keepDays, only once safe on a drive.
  let pruned = 0;
  if (!dry && keepDays > 0) {
    const today = nowIso.slice(0, 10);
    for (const [id, o] of Object.entries(m.objects)) {
      if (o.pruned || !o.onDrive) continue;
      const p = parseArchiveKey(o.key) || (/(\d{4}-\d{2}-\d{2})/.exec(o.key) ? { date: /(\d{4}-\d{2}-\d{2})/.exec(o.key)[1] } : null);
      if (!p || !id.startsWith("raw:") || daysBetween(p.date, today) <= keepDays) continue;
      await rm(join(dir, o.path), { force: true });
      for (const d of m.days.filter((x) => x.gz === o.path)) for (const c of d.csv || []) await rm(join(dir, c), { force: true });
      o.pruned = true; pruned++;
    }
  }
  if (dry) return { copied, same, failed, bytes, pruned, listed: todo.length };
  // The receipt: every dated archive file the store listed this run that this
  // Mac downloaded and checked (lib/data-archive-receipt.mjs).
  const held = rawList.filter((o) => parseArchiveKey(o.key)).map((o) => ({ o, mine: m.objects["raw:" + o.key] }))
    .filter(({ o, mine }) => mine?.sha256 && Number(mine.size) === Number(o.size)).map(({ mine }) => mine);
  const receipt = held.length ? buildReceipt(held.map((o) => ({ key: o.key, sha256: o.sha256 })), { atIso: nowIso }) : null;
  m.receipt = receipt ? { atIso: nowIso, files: held.length, text: receipt } : null;
  const rawObjs = Object.entries(m.objects).filter(([id, o]) => id.startsWith("raw:") && !o.key.startsWith(ARCHIVE_PREFIX) && !o.pruned);
  m.raw = { objects: rawObjs.length, bytes: rawObjs.reduce((a, [, o]) => a + (o.size || 0), 0) };
  m.updatedAtIso = nowIso;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, MANIFEST), JSON.stringify(m, null, 1));
  await writeFile(join(dir, "index.html"), browseIndexHtml({ ...m, days: m.days.filter((d) => !m.objects["raw:" + d.key]?.pruned) }));
  if (receipt) await writeFile(join(dir, "receipt.txt"), receipt);
  return { copied, same, failed, bytes, pruned, listed: todo.length, receipt };
}

// Send the receipt to the site (2026-12-05): the token is a private-store
// object this read-only key can read; the site checks it against its copy.
// Never throws; returns { sent, why }.
export async function sendReceipt({ store, receipt, url = process.env.MINGSTREET_URL || "https://mingstreet.app", fetchImpl = globalThis.fetch }) {
  if (!receipt) return { sent: false, why: "no receipt" };
  let tok = null;
  try { const b = await store.rawGet(RECEIPT_TOKEN_KEY); tok = b == null ? null : readReceiptToken(b); } catch { tok = null; }
  if (!tok) return { sent: false, why: "the site has not made its receipt token yet (the next Daily build, or opening the Data archive page, makes it)" };
  try {
    const r = await fetchImpl(`${String(url).replace(/\/+$/, "")}/api/auth/data-archive`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tok.token}` },
      body: JSON.stringify({ receipt }),
      signal: AbortSignal.timeout(30000),
    });
    if (r.ok) return { sent: true, why: null };
    let msg = "";
    try { msg = (await r.json())?.error || ""; } catch { /* no body */ }
    return { sent: false, why: `the site answered ${r.status}${msg ? `: ${msg}` : ""}` };
  } catch (err) {
    return { sent: false, why: `could not reach the site (${String(err?.message || err).split("\n")[0]})` };
  }
}

async function writeDayCsv(dir, m, p, buf, gzPath) {
  const key = gzPath.replace(/^raw\//, "");
  let day = null;
  try { day = unpackArchive(buf); } catch { /* unreadable: original kept, no CSV */ }
  const csv = [];
  let rows = null;
  for (const part of archiveDayCsv(day)) {
    const rel = `browse/${p.kind}/${p.date.slice(0, 4)}/${p.date}-${part.name}.csv`;
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), part.csv);
    csv.push(rel);
    rows = (rows || 0) + part.rows;
  }
  if (p.kind === "backups" && day?.files) rows = Object.keys(day.files).length;
  m.days = m.days.filter((d) => d.key !== key);
  m.days.push({ key, kind: p.kind, date: p.date, bytes: buf.length, rows, csv, gz: gzPath });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : dflt; };
  const dir = resolve(String(opt("to", join(homedir(), "Mingstreet-archive"))).replace(/^~(?=\/|$)/, homedir()));
  const keepDays = Number(opt("keep-days", 90));
  const missing = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"].filter((k) => !process.env[k]);
  if (missing.length) { console.error(`Missing ${missing.join(", ")}. Run with --env-file=$HOME/.mingstreet/r2-read.env`); process.exit(2); }
  const { createStore } = await import("../lib/datastore.mjs");
  const store = createStore();
  const started = Date.now();
  const res = await runExport({ store, dir, keepDays, site: !args.includes("--no-site"), dry: args.includes("--dry") });
  console.log(`Copied ${res.copied} new or changed files (${(res.bytes / 1048576).toFixed(1)} MB), ${res.same} already here, ${res.failed} failed, ${res.pruned} old files cleared (already on a drive). ${((Date.now() - started) / 1000).toFixed(0)} s.`);
  console.log(`Open ${join(dir, "index.html")}`);
  if (res.receipt && !args.includes("--no-send")) {
    const r = await sendReceipt({ store, receipt: res.receipt });
    if (r.sent) {
      const files = res.receipt.trim().split("\n").length - 1;
      console.log(`\nReceipt sent to the site (${files} days). The site clears its copy of these days once they are a week old; month-end backups stay.${res.failed ? " Files that failed this run are left out and stay on the site." : ""}`);
      res.receipt = null;
    } else {
      console.log(`\nThe receipt was not sent: ${r.why}.`);
    }
  }
  if (res.receipt) {
    // On a Mac, put the receipt on the clipboard too.
    let copiedToClipboard = false;
    if (process.platform === "darwin") {
      try { const { spawnSync } = await import("node:child_process"); copiedToClipboard = spawnSync("pbcopy", { input: res.receipt }).status === 0; } catch { /* no clipboard */ }
    }
    console.log(`\nReceipt${copiedToClipboard ? " (copied to the clipboard)" : ""}: paste it on the site's Data archive page (Owner · Admin) so the site can clear its copy of these days once they are a week old.${res.failed ? " Some files failed this run; those are left out and stay on the site." : ""}\n`);
    console.log(res.receipt);
  }
  if (res.failed) process.exitCode = 1;
}
