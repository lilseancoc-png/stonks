// After-hours earnings read at 19:00 ET (lib/earnings-after-hours.mjs,
// 2026-12-22, data collection review item 8).
//
// Runs in the 19:00 ET transcript dispatch of daily.yml. Finds the day's
// after-close reporters in the baked per-ticker files, takes one batched
// Yahoo quote read of them (plus SPY / QQQ / IWM), and upserts the evening's
// entry into data/earnings-after-hours.json. The next bake stamps each move
// onto its print in the earnings history. Free Yahoo data only; no AI.
//
// Usage: node scripts/earnings-after-hours.mjs [--force] [--now=ISO] [--marker=FILE]
//   --force   run outside 17:00-21:59 ET on a trading day (testing only; the
//             entry is marked forced, the freshness check refuses it and the
//             bake never stamps it)
//   --marker  a file to create once the read is written, so the workflow
//             checks and pushes only a fresh read (the hydrated copy of the
//             file is already on disk before this runs)

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isStaleTickerCopy } from "../lib/stale-ticker-copy.mjs";
import { etClock, sessionForDate } from "../lib/us-equity-calendar.mjs";
import { BRIEF_EXT_INDEX_SYMS } from "../lib/brief-extended-hours.mjs";
import {
  EARNINGS_AFTER_HOURS_KEY, AFTER_HOURS_WINDOW_ET, inAfterHoursWindow,
  afterHoursReporters, buildAfterHoursRead, mergeAfterHoursFile,
} from "../lib/earnings-after-hours.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(__dirname, "..", "data");

async function readJson(name) {
  try { return JSON.parse(await readFile(resolve(DATA_DIR, name), "utf8")); } catch { return null; }
}

async function readChains(tickers) {
  const out = {};
  let names = [];
  try { names = await readdir(DATA_DIR); } catch { return out; }
  for (const sym of tickers) {
    if (!names.includes(`${sym}.json`)) continue;
    const d = await readJson(`${sym}.json`);
    if (d && !isStaleTickerCopy(d)) out[sym] = d;
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const nowArg = args.find((a) => a.startsWith("--now="));
  const markerArg = args.find((a) => a.startsWith("--marker="));
  const nowMs = nowArg ? Date.parse(nowArg.slice(6)) : Date.now();
  if (!Number.isFinite(nowMs)) throw new Error("invalid --now");
  const clock = etClock(nowMs);
  const session = sessionForDate(clock.date);
  const inWindow = inAfterHoursWindow(clock, session);
  if (!force && !inWindow) {
    const from = `${Math.floor(AFTER_HOURS_WINDOW_ET.fromMin / 60)}:00`, to = `${Math.floor(AFTER_HOURS_WINDOW_ET.toMin / 60) - 1}:59`;
    console.log(`after-hours earnings read: ${new Date(nowMs).toISOString()} is outside ${from}-${to} ET on a trading day; nothing written.`);
    return;
  }
  // build.mjs is imported only past the window check (it is large).
  const { fetchBriefExtendedQuotes, TICKERS } = await import("./build.mjs");
  const chains = await readChains(TICKERS);
  const reporters = afterHoursReporters({ chains, todayEt: clock.date });
  let quotes = {};
  if (reporters.length) {
    quotes = await fetchBriefExtendedQuotes([...reporters.map((r) => r.sym), ...BRIEF_EXT_INDEX_SYMS.map(([s]) => s)]);
  }
  const capturedAtIso = new Date(nowMs).toISOString();
  const entry = buildAfterHoursRead({ chains, quotes, todayEt: clock.date, capturedAtIso });
  if (force && !inWindow) entry.forced = true;
  const prior = await readJson(EARNINGS_AFTER_HOURS_KEY);
  const file = mergeAfterHoursFile(prior, entry, { builtAtIso: new Date().toISOString() });
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(resolve(DATA_DIR, EARNINGS_AFTER_HOURS_KEY), JSON.stringify(file), "utf8");
  if (markerArg) await writeFile(resolve(markerArg.slice(9)), capturedAtIso, "utf8");
  // Public log: counts only. Reporters with no price at all usually mean the
  // quote call failed; say so, so the run log shows it.
  if (entry.reporters.length && !entry.priced) console.log(`::warning::after-hours earnings read: no after-hours price for any of ${entry.reporters.length} reporter(s).`);
  console.log(`after-hours earnings read ${clock.date}: ${entry.reporters.length} after-close reporter(s), ${entry.priced} priced, ${entry.pending} with no after-hours print yet; ${Object.keys(chains).length} names read, ${file.days.length} evening(s) kept.`);
}

const isEntryPoint = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isEntryPoint) {
  main().catch((err) => {
    console.error(`after-hours earnings read failed: ${String(err?.message || err).split("\n")[0]}`);
    process.exit(1);
  });
}
