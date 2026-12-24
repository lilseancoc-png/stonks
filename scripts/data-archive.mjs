#!/usr/bin/env node
// Copy this run's data into the dated archive (lib/data-archive.mjs).
//
//   node scripts/data-archive.mjs --owner=bake     # after a Daily build, before its flush
//   node scripts/data-archive.mjs --owner=unusual  # after an unusual-flow scan
//   add --dry to read and report without writing
//   add --only=chains (a comma list of steps) to run only those steps: a
//   Daily build refused because main moved keeps its raw option chains this
//   way before it fails (2026-12-22); nothing else, no status file.
//
// Reads the local data/ folder the run just wrote; writes only under
// `_stonks/archive/v1/` (raw, never published) plus, for the bake, the
// Owner-only data/data-archive-status.json that the next flush publishes.
// Never fails its workflow on its own: every step logs and carries on, and the
// exit code is 0 unless the store could not be created at all. No AI, no
// market-data call. The log prints kinds, dates, counts and sizes only, never a
// ticker or a price (the repo is public).
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  archiveOn, archiveFlow, archiveGrades, archiveNews, archiveChains, archiveSignal, archiveBackups, archiveStatus,
  archiveKey, unpackArchive, isBackupLocalKey, BACKUP_RAW_KEYS, BACKUP_RAW_PREFIXES, BACKUP_RAW_PATTERN, ARCHIVE_PREFIX,
} from "../lib/data-archive.mjs";
import { archiveSiteAndStocks, archiveRuns } from "../lib/data-archive-site.mjs";
import { readPruned, guardCleared, clearWithReceipt, ensureReceiptToken, PRUNED_KEY } from "../lib/data-archive-receipt.mjs";
import { etClock } from "../lib/us-equity-calendar.mjs";
import { backfillGamma } from "../lib/gamma-history.mjs";

export const DATA_ARCHIVE_STATUS_KEY = "data-archive-status.json";
const TICKER_FILE = /^[A-Z][A-Z0-9.]{0,9}\.json$/;

async function readJson(dir, name) {
  try { return JSON.parse(await readFile(resolve(dir, name), "utf8")); } catch { return null; }
}

export async function runDataArchive({ store, dataDir, owner, nowIso = new Date().toISOString(), log = console.log, write = true, clearStartDate, only = null }) {
  const results = [];
  const keep = only && only.length ? new Set(only) : null;
  const step = async (name, fn) => {
    if (keep && !keep.has(name)) return;
    try { const r = await fn(); if (Array.isArray(r)) results.push(...r); }
    catch (err) { log(`archive ${name}: skipped (${String(err?.message || err).split("\n")[0]})`); results.push({ kind: name, state: "failed" }); }
  };
  // Days the Mac already holds and the store cleared are never written again.
  let pruned = readPruned(null);
  try { const b = await store.rawGet(PRUNED_KEY); if (b != null) pruned = readPruned(Buffer.from(b).toString("utf8")); } catch { /* none yet */ }
  const target = guardCleared(write ? store : dryStore(store, log), pruned, log);
  const flowLog = await readJson(dataDir, "unusual-log.json");
  const flowTape = await readJson(dataDir, "flow-tape.json");
  if (flowLog) await step("flow", () => archiveFlow(target, log, { nowIso, flowLog, flowTape }));
  if (owner === "bake") {
    const grades = await readJson(dataDir, "grades.json");
    if (grades) await step("grades", () => archiveGrades(target, log, { nowIso, grades }));
    const names = (await readdir(dataDir).catch(() => [])).filter((n) => TICKER_FILE.test(n));
    const perTicker = {};
    for (const n of names) { const j = await readJson(dataDir, n); if (j) perTicker[n.slice(0, -5)] = j; }
    const builtAtIso = grades?.builtAtIso || nowIso;
    await step("news", () => archiveNews(target, log, { nowIso, builtAtIso, perTicker }));
    // The kind that holds this build's chains (the close, or this build's
    // run in chains-intraday), so the stock copies can leave them out.
    let chainsIn = null;
    // The stocks whose chains this build archives (a stale copy is skipped).
    const chainSyms = new Set(Object.entries(perTicker).filter(([, d]) => d?.chains && !d?.staleCopy).map(([sym]) => sym));
    await step("chains", async () => {
      const r = await archiveChains(target, log, { nowIso, builtAtIso, perTicker });
      const hit = r.find((x) => x.state === "written" || x.state === "unchanged");
      chainsIn = hit ? hit.kind : null;
      return r;
    });
    // The dealer-gamma history (lib/gamma-history.mjs, 2026-12-22): recent
    // days logged before it existed are filled from the archived closes, once.
    // Here because this step has the store and runs before the flush.
    await step("gamma", async () => {
      const daily = await readJson(dataDir, "grades-daily.json");
      const filled = await backfillGamma(daily?.days, {
        today: etClock(Date.parse(nowIso)).date, barsOf: (sym) => perTicker[sym],
        loadChains: async (date) => { const b = await store.rawGet(archiveKey("chains", date)); return b == null ? null : unpackArchive(b); },
      });
      if (!filled.length) return;
      if (write) await writeFile(resolve(dataDir, "grades-daily.json"), JSON.stringify(daily), "utf8");
      log(`gamma history: ${filled.length} day(s) filled from the archived closes (${filled.join(", ")})`);
    });
    const unified = await readJson(dataDir, "unified-signal.json");
    if (unified) await step("unified-signal", () => archiveSignal(target, log, { nowIso, unified }));
    await step("backups", async () => {
      const localFiles = {};
      for (const n of (await readdir(dataDir).catch(() => [])).filter(isBackupLocalKey)) {
        try { localFiles[n] = await readFile(resolve(dataDir, n), "utf8"); } catch { /* skip */ }
      }
      const rawKeys = [...BACKUP_RAW_KEYS];
      for (const prefix of BACKUP_RAW_PREFIXES) {
        try { for (const o of await store.rawList(prefix)) rawKeys.push(o.key); } catch { /* prefix unreadable */ }
      }
      try { for (const o of await store.rawList("_stonks/sports/v1/")) if (BACKUP_RAW_PATTERN.test(o.key)) rawKeys.push(o.key); } catch { /* sports unreadable */ }
      // Since 2026-12-05 a backup leaves the store only once the Mac holds it
      // (the receipt step below), never by age alone (owner: "after my mac
      // downloads the data we can remove that site data next week").
      return archiveBackups(target, log, { nowIso, localFiles, rawKeys, prune: false });
    });
    // Every page's data at the end of the day, every stock's files, and the
    // decision files of this build (lib/data-archive-site.mjs). The stock
    // payloads drop their option chains only when this same build's chains
    // were just archived (the close, or this build's intraday run).
    for (const k of Object.keys(perTicker)) delete perTicker[k];
    await step("site", () => archiveSiteAndStocks(target, log, { dataDir, nowIso, builtAtIso, dropChains: chainsIn ? chainSyms : false, chainsIn }));
    await step("runs", () => archiveRuns(target, log, { dataDir, nowIso, builtAtIso }));
    // Clear what the Owner's Mac copy holds (its pasted receipt), once a day
    // is a week old (lib/data-archive-receipt.mjs). Never without a receipt.
    let clear = null;
    if (write) {
      await step("clear", async () => {
        // The token the weekly Mac copy sends its receipt with (made once).
        await ensureReceiptToken(store, nowIso).catch(() => null);
        const listing = await store.rawList(ARCHIVE_PREFIX);
        const r = await clearWithReceipt(store, log, { nowIso, today: etClock(Date.parse(nowIso)).date, listing, ...(clearStartDate !== undefined ? { startDate: clearStartDate } : {}) });
        pruned = r.pruned; clear = r.summary;
        return [];
      });
    }
    await step("status", async () => {
      const listing = await store.rawList(ARCHIVE_PREFIX);
      const status = archiveStatus(listing, { nowIso, pruned, clear });
      status.builtAtIso = builtAtIso; // the bake this run belongs to (Update Checker freshness)
      status.lastRun = { owner, atIso: nowIso, results: results.map((x) => ({ kind: x.kind, date: x.date || null, state: x.state, count: x.count ?? null, bytes: x.bytes ?? null })) };
      if (write) await writeFile(resolve(dataDir, DATA_ARCHIVE_STATUS_KEY), JSON.stringify(status), "utf8");
      log(`archive status: ${status.totals.objects} objects, ${(status.totals.bytes / 1024 / 1024).toFixed(1)} MB, ${status.totals.missing} missing trading days`);
      return [];
    });
  }
  return results;
}

// A store that reads from the real one and only reports writes.
function dryStore(store, log) {
  return { ...store, rawPut: async (key, body) => log(`(dry) would write ${key.replace(/\/[A-Z][^/]*$/, "/…")} ${body.length} B`), rawDel: async (key) => log(`(dry) would delete ${key}`) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const owner = (args.find((a) => a.startsWith("--owner=")) || "--owner=bake").slice(8);
  if (!["bake", "unusual"].includes(owner)) { console.error("usage: data-archive.mjs --owner=bake|unusual [--dry]"); process.exit(2); }
  if (!archiveOn()) { console.log("Data archive is off (DATA_ARCHIVE=0)."); process.exit(0); }
  let store;
  try { const { createStore } = await import("../lib/datastore.mjs"); store = createStore(); }
  catch (err) { console.error(`archive: no store (${String(err?.message || err).split("\n")[0]})`); process.exit(1); }
  if (typeof store.rawGet !== "function" || typeof store.rawPut !== "function") { console.log("archive: this store has no raw access; nothing to do."); process.exit(0); }
  const onlyArg = args.find((a) => a.startsWith("--only="));
  const only = onlyArg ? onlyArg.slice(7).split(",").map((x) => x.trim()).filter(Boolean) : null;
  const res = await runDataArchive({ store, dataDir: resolve(process.cwd(), "data"), owner, write: !args.includes("--dry"), only });
  const failed = res.filter((x) => x.state === "failed").length;
  console.log(`archive done: ${res.filter((x) => x.state === "written").length} written, ${res.filter((x) => x.state === "unchanged").length} unchanged, ${failed} failed`);
}
