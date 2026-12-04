#!/usr/bin/env node
// Copy the Mac archive to an external drive and check every file
// (2026-12-04, data storage audit fix 7).
//
//   node scripts/archive-to-drive.mjs --to="/Volumes/YOUR DRIVE/Mingstreet-archive"
//   options: --from=DIR (default ~/Mingstreet-archive)  --dry
//
// Copies every file the Mac manifest lists that the drive lacks or holds
// with a different checksum, then reads each copy back and compares its
// SHA-256 with the manifest. Only a file that matches is marked "on drive"
// in the Mac manifest; the next Mac copy may then clear it after 90 days.
// The drive keeps its own manifest.json and index.html, which list every day
// ever copied, so the drive is browsable on its own. Never deletes anything
// on the drive. No network, no store access.
import { mkdir, readFile, writeFile, copyFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { readManifest, MANIFEST } from "./archive-export.mjs";
import { browseIndexHtml } from "../lib/archive-browse.mjs";

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
async function fileSha(p) { try { return sha256(await readFile(p)); } catch { return null; } }

export async function runDriveCopy({ from, to, dry = false, nowIso = new Date().toISOString(), log = console.log }) {
  const src = await readManifest(from);
  const dst = await readManifest(to);
  let copied = 0, same = 0, failed = 0, bytes = 0;
  for (const [id, o] of Object.entries(src.objects)) {
    if (o.pruned) continue;
    const target = join(to, o.path);
    const have = dst.objects[id];
    if (have?.sha256 === o.sha256 && (await fileSha(target)) === o.sha256) { if (!o.onDrive && !dry) o.onDrive = true; same++; continue; }
    if (dry) { log(`(dry) would copy ${o.path}`); continue; }
    try {
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(from, o.path), target);
      if ((await fileSha(target)) !== o.sha256) throw new Error("checksum mismatch on the drive");
      dst.objects[id] = { ...o, onDrive: true, driveCopiedAtIso: nowIso };
      o.onDrive = true; copied++; bytes += o.size || 0;
    } catch (err) {
      failed++; log(`drive copy failed: ${o.path} (${String(err?.message || err).split("\n")[0]})`);
    }
  }
  // CSVs and the day list: the drive's list keeps every day it ever held.
  for (const d of src.days || []) {
    if (dry) continue;
    for (const c of d.csv || []) {
      try { await mkdir(dirname(join(to, c)), { recursive: true }); await copyFile(join(from, c), join(to, c)); } catch { /* the CSV can be rebuilt from the .gz */ }
    }
    dst.days = (dst.days || []).filter((x) => x.key !== d.key);
    dst.days.push(d);
  }
  if (dry) return { copied, same, failed, bytes };
  dst.updatedAtIso = nowIso;
  dst.raw = src.raw;
  dst.drive = { copiedAtIso: nowIso, target: "this drive" };
  src.drive = { copiedAtIso: nowIso, target: to };
  await writeFile(join(to, MANIFEST), JSON.stringify(dst, null, 1));
  await writeFile(join(to, "index.html"), browseIndexHtml(dst));
  await writeFile(join(from, MANIFEST), JSON.stringify(src, null, 1));
  await writeFile(join(from, "index.html"), browseIndexHtml({ ...src, days: src.days.filter((d) => !src.objects["raw:" + d.key]?.pruned) }));
  return { copied, same, failed, bytes };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : dflt; };
  const home = (p) => resolve(String(p).replace(/^~(?=\/|$)/, homedir()));
  const from = home(opt("from", join(homedir(), "Mingstreet-archive")));
  const toArg = opt("to", null);
  if (!toArg) { console.error('usage: archive-to-drive.mjs --to="/Volumes/YOUR DRIVE/Mingstreet-archive" [--from=DIR] [--dry]'); process.exit(2); }
  const to = home(toArg);
  try { await stat(dirname(to)); } catch { console.error(`The drive folder ${dirname(to)} is not there. Is the drive plugged in?`); process.exit(2); }
  const res = await runDriveCopy({ from, to, dry: args.includes("--dry") });
  console.log(`Copied ${res.copied} files (${(res.bytes / 1048576).toFixed(1)} MB) and checked each one; ${res.same} were already on the drive; ${res.failed} failed.`);
  if (res.failed) process.exitCode = 1;
  else console.log(`Open ${join(to, "index.html")}`);
}
