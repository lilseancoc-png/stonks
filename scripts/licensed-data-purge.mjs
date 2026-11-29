#!/usr/bin/env node
// Delete a licensed data folder (2026-11-29; ThetaData's agreement: every row
// deleted within 30 days of the subscription ending). Only a folder with the
// LICENSED.json marker written by scripts/thetadata-options-import.mjs is
// touched. Dry run by default; --apply deletes the folder and leaves a small
// PURGED.json receipt beside it (no data, just what was removed and when).
//
//   node scripts/licensed-data-purge.mjs --dir ~/MingStreet-Webull/thetadata-LICENSED          # dry run
//   node scripts/licensed-data-purge.mjs --dir ~/MingStreet-Webull/thetadata-LICENSED --apply
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const dir = flag("--dir") ? path.resolve(flag("--dir")) : null;
if (!dir) { console.error("usage: --dir DIR [--apply]"); process.exit(2); }
const markerFile = path.join(dir, "LICENSED.json");
if (!fs.existsSync(markerFile)) { console.error("licensed-data-purge: no LICENSED.json in that folder; nothing touched."); process.exit(2); }
const marker = JSON.parse(fs.readFileSync(markerFile, "utf8"));
let files = 0, bytes = 0;
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { files++; bytes += fs.statSync(p).size; } } };
walk(dir);
const today = new Date().toISOString().slice(0, 10);
console.log(`licensed-data-purge: ${marker.source} folder, ${files} files, ${(bytes / 1048576).toFixed(1)} MB, delete by ${marker.deleteBy}${marker.deleteBy < today ? " (PAST DUE)" : ""}`);
if (!args.includes("--apply")) { console.log("  dry run; add --apply to delete."); process.exit(0); }
fs.rmSync(dir, { recursive: true, force: true });
const receipt = path.join(path.dirname(dir), `${path.basename(dir)}.PURGED.json`);
fs.writeFileSync(receipt, JSON.stringify({ purgedIso: new Date().toISOString(), source: marker.source, deleteBy: marker.deleteBy, files, bytes, names: marker.names?.length || 0, from: marker.from, to: marker.to }, null, 2));
console.log(`  deleted. Receipt: ${receipt}`);
