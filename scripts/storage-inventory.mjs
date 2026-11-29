#!/usr/bin/env node
// What the private store holds and how fast it grows (2026-11-29, owner
// request), plus the completeness check of the saved Webull option data.
//
// Read-only on the store except one small report object per run
// (_stonks/storage-inventory/v1/<date>.json.gz, the history the growth
// numbers come from). Run weekly by .github/workflows/storage-inventory.yml;
// by hand: node --env-file=r2.env scripts/storage-inventory.mjs [--no-write] [--no-webull]
//
// The log prints folded key patterns, counts, sizes and shares only: no
// ticker, no price, no contract (the repo is public; Webull data is licensed
// non-display). The last line is `STORAGE_INVENTORY_JSON {...}`, which the
// storage tracker page reads.
import { summarizeListing, growth, mb } from "../lib/storage-inventory.mjs";
import { auditWebullOptions } from "../lib/webull-data/audit.mjs";
import { webullDataKeys, readGz, WEBULL_DATA_PREFIX } from "../lib/webull-data/store.mjs";
import { etClock, sessionForDate, previousTradingDate } from "../lib/us-equity-calendar.mjs";
import { gzipSync, gunzipSync } from "node:zlib";

export const INVENTORY_PREFIX = "_stonks/storage-inventory/v1/";
const args = process.argv.slice(2);
const has = (f) => args.includes(f);

async function mapLimit(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; try { out[k] = await fn(list[k], k); } catch { out[k] = null; } }
  }));
  return out;
}

// The newest session whose close the Webull runner should have saved by now
// (16:40 ET plus an hour of slack).
export function lastSavedSession(nowMs) {
  const c = etClock(nowMs), today = sessionForDate(c.date);
  if (today?.open && c.minute >= today.closeMinute + 100) return c.date;
  return previousTradingDate(c.date);
}

export async function runInventory(store, { nowMs = Date.now(), webull = true, write = true } = {}) {
  const atIso = new Date(nowMs).toISOString();
  const list = await store.rawList("");
  const summary = summarizeListing(list);
  // The previous report, for growth.
  const reports = list.filter((o) => o.key.startsWith(INVENTORY_PREFIX) && o.key.endsWith(".json.gz")).map((o) => o.key).sort();
  let prev = null;
  for (let i = reports.length - 1; i >= 0 && !prev; i--) {
    try { const b = await store.rawGet(reports[i]); const j = JSON.parse(gunzipSync(Buffer.from(b)).toString("utf8")); if (j?.atIso && j.atIso.slice(0, 10) < atIso.slice(0, 10)) prev = j; } catch { /* skip */ }
  }
  const out = { v: 1, atIso, objects: summary.objects, bytes: summary.bytes, areas: summary.areas, patterns: summary.patterns, generations: summary.generations,
    growth: prev ? growth(prev, summary, prev.atIso, atIso) : null, prevAtIso: prev?.atIso || null };
  // The live publication: what the site reads now. The rest of the
  // generations area is older copies kept about a day (gcGenerations) plus
  // small publication lists.
  try {
    const pub = typeof store.getPublication === "function" ? await store.getPublication() : null;
    const recs = Object.values(pub?.manifest?.objects || {});
    if (recs.length) out.live = { objects: recs.length, bytes: recs.reduce((a, r) => a + (Number(r.size) || 0), 0) };
  } catch { /* leave live out */ }
  if (webull) {
    const wb = list.filter((o) => o.key.startsWith(WEBULL_DATA_PREFIX));
    const snapKeys = wb.filter((o) => o.key.startsWith(webullDataKeys.snapshotsRoot()) && o.key.endsWith(".json.gz"));
    const regKeys = wb.filter((o) => o.key.startsWith(webullDataKeys.registryRoot()) && o.key.endsWith(".json.gz"));
    const expKeys = wb.filter((o) => o.key.startsWith(webullDataKeys.expiredRoot()) && o.key.endsWith(".json.gz"));
    const docs = (await mapLimit(snapKeys, 16, async (o) => { const d = await readGz(store, o.key); if (d) d._bytes = o.size; return d; })).filter(Boolean);
    const registry = {};
    await mapLimit(regKeys, 8, async (o) => { const d = await readGz(store, o.key); if (d?.expiry) registry[d.expiry] = d; });
    const expired = await mapLimit(expKeys, 24, async (o) => {
      const expiry = o.key.split("/").slice(-2)[0];
      let doc = null;
      try { doc = await readGz(store, o.key); } catch { doc = null; }
      return { expiry, bytes: o.size, doc: doc ? { bars: doc.bars, first: doc.first, expiry: doc.expiry } : null };
    });
    const state = await readGz(store, webullDataKeys.state()).catch(() => null);
    out.webullOptions = auditWebullOptions({ docs, registry, expired: expired.filter(Boolean), state, lastSession: lastSavedSession(nowMs) });
    out.webullOptions.bytes = wb.reduce((a, o) => a + (o.size || 0), 0);
    out.webullOptions.objects = wb.length;
  }
  if (write) await store.rawPut(`${INVENTORY_PREFIX}${atIso.slice(0, 10)}.json.gz`, gzipSync(Buffer.from(JSON.stringify(out))));
  return out;
}

export function printInventory(inv) {
  console.log(`Private store: ${inv.objects} objects, ${mb(inv.bytes)} MB (R2 free tier 10 GB).`);
  console.log(`Data generations: ${inv.generations.count} kept, ${mb(inv.generations.bytes)} MB (newest ${mb(inv.generations.newestBytes)} MB).`);
  if (inv.live) console.log(`Live site data (the current publication): ${inv.live.objects} files, ${mb(inv.live.bytes)} MB; older copies awaiting cleanup: ${mb(Math.max(0, inv.generations.bytes - inv.live.bytes))} MB.`);
  if (inv.growth) console.log(`Growth since ${inv.prevAtIso.slice(0, 10)}: ${mb(inv.growth.totalPerDayBytes)} MB a day.`);
  console.log("Areas (largest first):");
  for (const a of inv.areas.slice(0, 30)) console.log(`  ${mb(a.bytes).padStart(9)} MB  ${String(a.objects).padStart(7)} objects  ${a.k}`);
  const w = inv.webullOptions;
  if (w) {
    const s = w.snapshots, e = w.expired;
    console.log(`Webull option data: ${w.objects} objects, ${mb(w.bytes)} MB.`);
    console.log(`  snapshots: ${s.days} days ${s.from} to ${s.to}, missing sessions ${s.missingSessions.length ? s.missingSessions.join(", ") : "none"}, ${s.rows} rows, median ${s.rowsPerDayMedian} a day, ${s.bytesPerRow} bytes a row`);
    console.log(`  per name-day: median ${s.contractsPerNameDayMedian} contracts over ${s.expiriesPerNameDayMedian} expiries; 20-60 day expiries reaching the 30-delta call ${s.wing30Delta20to60.withCallWingPct}% / put ${s.wing30Delta20to60.withPutWingPct}%`);
    console.log(`  quality: duplicates ${s.quality.duplicateRows}, crossed ${s.quality.crossedMarkets}, no bid ${s.quality.noBidPct}%, wide ${s.quality.widePct}%, stale ${s.quality.stalePct}%, IV missing on quoted rows ${s.quality.ivMissingWhenQuoted}`);
    console.log(`  expired: ${e.contractsSaved} contracts saved over ${e.expiries} expiries, median ${e.barsPerContractMedian} daily bars (${e.lifeDaysMedian} days of life); past expiries: ${e.pastRegistered} registered, ${e.pastSaved} saved, ${e.pastGone} gone at Webull, ${e.pastUnsaved} not saved`);
  }
  console.log("STORAGE_INVENTORY_JSON " + JSON.stringify({ ...inv, patterns: inv.patterns.slice(0, 120) }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { createStore } = await import("../lib/datastore.mjs");
  const store = createStore();
  if (store.backend !== "r2") { console.error("storage-inventory: needs the R2_* store creds."); process.exit(1); }
  const inv = await runInventory(store, { webull: !has("--no-webull"), write: !has("--no-write") });
  printInventory(inv);
}
