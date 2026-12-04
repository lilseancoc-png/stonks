#!/usr/bin/env node
// Copy this run's data into the dated archive (lib/data-archive.mjs).
//
//   node scripts/data-archive.mjs --owner=bake     # after a Daily build, before its flush
//   node scripts/data-archive.mjs --owner=unusual  # after an unusual-flow scan
//   add --dry to read and report without writing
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
  isBackupLocalKey, BACKUP_RAW_KEYS, BACKUP_RAW_PREFIXES, BACKUP_RAW_PATTERN, ARCHIVE_PREFIX,
} from "../lib/data-archive.mjs";

export const DATA_ARCHIVE_STATUS_KEY = "data-archive-status.json";
const TICKER_FILE = /^[A-Z][A-Z0-9.]{0,9}\.json$/;

async function readJson(dir, name) {
  try { return JSON.parse(await readFile(resolve(dir, name), "utf8")); } catch { return null; }
}

export async function runDataArchive({ store, dataDir, owner, nowIso = new Date().toISOString(), log = console.log, write = true }) {
  const results = [];
  const step = async (name, fn) => {
    try { const r = await fn(); if (Array.isArray(r)) results.push(...r); }
    catch (err) { log(`archive ${name}: skipped (${String(err?.message || err).split("\n")[0]})`); results.push({ kind: name, state: "failed" }); }
  };
  const target = write ? store : dryStore(store, log);
  const flowLog = await readJson(dataDir, "unusual-log.json");
  if (flowLog) await step("flow", () => archiveFlow(target, log, { nowIso, flowLog }));
  if (owner === "bake") {
    const grades = await readJson(dataDir, "grades.json");
    if (grades) await step("grades", () => archiveGrades(target, log, { nowIso, grades }));
    const names = (await readdir(dataDir).catch(() => [])).filter((n) => TICKER_FILE.test(n));
    const perTicker = {};
    for (const n of names) { const j = await readJson(dataDir, n); if (j) perTicker[n.slice(0, -5)] = j; }
    const builtAtIso = grades?.builtAtIso || nowIso;
    await step("news", () => archiveNews(target, log, { nowIso, builtAtIso, perTicker }));
    await step("chains", () => archiveChains(target, log, { nowIso, builtAtIso, perTicker }));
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
      return archiveBackups(target, log, { nowIso, localFiles, rawKeys, prune: write });
    });
    await step("status", async () => {
      const listing = await store.rawList(ARCHIVE_PREFIX);
      const status = archiveStatus(listing, { nowIso });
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
  const res = await runDataArchive({ store, dataDir: resolve(process.cwd(), "data"), owner, write: !args.includes("--dry") });
  const failed = res.filter((x) => x.state === "failed").length;
  console.log(`archive done: ${res.filter((x) => x.state === "written").length} written, ${res.filter((x) => x.state === "unchanged").length} unchanged, ${failed} failed`);
}
