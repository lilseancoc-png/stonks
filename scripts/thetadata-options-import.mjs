#!/usr/bin/env node
// Turn a ThetaData option download into the shared option-history rows
// (2026-11-29, owner request; lib/option-history/index.mjs).
//
// Manual and research-only, run on the Mac where Theta Terminal saved its
// files. ThetaData's subscriber agreement is personal internal use, no
// redistribution, and every row must be deleted within 30 days of the
// subscription ending. So:
//   - the output folder must be outside every git checkout (refused otherwise)
//     and is never copied to the private store, data/ or the site;
//   - it gets a LICENSED.json marker with the delete-by date, which the
//     storage tracker shows and scripts/licensed-data-purge.mjs reads;
//   - only aggregate results built from it are ever kept.
// The rows are the same shape as the DoltHub pull and the Webull saver's
// export, so historyReader(<out>) and scripts/engines-real-prices.mjs read it
// unchanged.
//
// Input: a folder of Terminal files (CSV or JSON; end-of-day quote, end-of-day
// Greeks and open-interest files, any mix, any nesting). Files for the same
// contract and date are merged (mergeThetaRows).
//
//   node scripts/thetadata-options-import.mjs --in ~/ThetaData/raw --out ~/MingStreet-Webull/thetadata-LICENSED \
//        --delete-by 2027-01-28 [--symbols AAPL,SPY] [--dry-run]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { normalizeThetaRow, mergeThetaRows, parseCsv, writeRows, THETADATA_SOURCE_NOTE } from "../lib/option-history/index.mjs";

const args = process.argv.slice(2);
const flag = (name, def = null) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : def; };
const has = (name) => args.includes(name);

export const LICENSED_MARKER = "LICENSED.json";

// True when `dir` (or its nearest existing parent) sits inside a git work tree.
export function insideGitCheckout(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d)) { const up = path.dirname(d); if (up === d) break; d = up; }
  for (let p = d; ; p = path.dirname(p)) {
    if (fs.existsSync(path.join(p, ".git"))) return true;
    if (path.dirname(p) === p) break;
  }
  try { execFileSync("git", ["-C", d, "rev-parse", "--is-inside-work-tree"], { stdio: "pipe" }); return true; } catch { return false; }
}

function* filesUnder(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* filesUnder(p);
    else if (/\.(csv|json)$/i.test(e.name)) yield p;
  }
}

export function rowsOfFile(file, text) {
  if (/\.csv$/i.test(file)) return parseCsv(text);
  const j = JSON.parse(text);
  // Terminal JSON: { header: { format: [...] }, response: [[...], ...] } (v2)
  // or a plain list of objects / { response: [{...}] } (v3).
  const fmt = j?.header?.format;
  const resp = Array.isArray(j) ? j : Array.isArray(j?.response) ? j.response : Array.isArray(j?.data) ? j.data : [];
  if (Array.isArray(fmt)) return resp.map((a) => Object.fromEntries(fmt.map((h, i) => [h, Array.isArray(a) ? a[i] : null])));
  return resp;
}

async function main() {
  const inDir = flag("--in"), outDir = flag("--out"), deleteBy = flag("--delete-by");
  const only = flag("--symbols") ? new Set(flag("--symbols").toUpperCase().split(",").map((s) => s.trim()).filter(Boolean)) : null;
  if (!inDir || !outDir || !/^\d{4}-\d{2}-\d{2}$/.test(deleteBy || "")) {
    console.error("usage: --in DIR --out DIR --delete-by YYYY-MM-DD [--symbols A,B] [--dry-run]");
    process.exit(2);
  }
  if (insideGitCheckout(outDir)) {
    console.error("thetadata-options-import: the output folder is inside a git checkout; licensed rows must stay outside every repo.");
    process.exit(2);
  }
  const parts = [];
  let files = 0, bad = 0;
  for (const f of filesUnder(path.resolve(inDir))) {
    files++;
    let rows;
    try { rows = rowsOfFile(f, fs.readFileSync(f, "utf8")); } catch { bad++; continue; }
    for (const r of rows) { const n = normalizeThetaRow(r); if (n && (!only || only.has(n.underlying))) parts.push(n); }
  }
  const rows = mergeThetaRows(parts);
  const names = new Set(rows.map((r) => r.underlying));
  const dates = rows.map((r) => r.date).sort();
  const filled = (k) => rows.length ? Math.round(100 * rows.filter((r) => r[k] != null).length / rows.length) : 0;
  console.log(`thetadata-options-import: ${files} files (${bad} unreadable), ${parts.length} partial rows -> ${rows.length} rows, ${names.size} names, ${dates[0] || "none"} to ${dates[dates.length - 1] || "none"}`);
  console.log(`  filled: bid/ask ${filled("bid")}%, iv ${filled("iv")}%, delta ${filled("delta")}%, oi ${filled("oi")}%, spot ${filled("spot")}%, volume ${filled("volume")}%`);
  if (has("--dry-run")) return;
  fs.mkdirSync(outDir, { recursive: true });
  const written = writeRows(outDir, rows);
  const markerFile = path.join(outDir, LICENSED_MARKER);
  const prior = fs.existsSync(markerFile) ? JSON.parse(fs.readFileSync(markerFile, "utf8")) : null;
  const marker = { licensed: true, source: "thetadata", note: THETADATA_SOURCE_NOTE, deleteBy: prior?.deleteBy && prior.deleteBy < deleteBy ? prior.deleteBy : deleteBy,
    firstImportIso: prior?.firstImportIso || new Date().toISOString(), lastImportIso: new Date().toISOString(),
    names: [...new Set([...(prior?.names || []), ...names])].sort(), from: [prior?.from, dates[0]].filter(Boolean).sort()[0] || null,
    to: [prior?.to, dates[dates.length - 1]].filter(Boolean).sort().pop() || null };
  fs.writeFileSync(markerFile, JSON.stringify(marker, null, 2));
  console.log(`  wrote ${written} rows to ${outDir} (delete by ${marker.deleteBy}; scripts/licensed-data-purge.mjs --dir ${outDir} --apply)`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
