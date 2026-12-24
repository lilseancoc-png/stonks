import { publishedTickerError } from '../lib/published-ticker-contract.mjs';
import { isStaleTickerCopy, STALE_COPY_MAX_DAYS } from '../lib/stale-ticker-copy.mjs';
// Publish-time proof that the workflow's owned outputs were produced by THIS
// run. This is ownership-aware: a full bake rebuilds pricing and decision
// artifacts, while unusual flow, OI and search interest keep their own cadence.
//
// Usage:
//   node scripts/verify-data-freshness.mjs --owner=bake
//   node scripts/verify-data-freshness.mjs --owner=unusual
//   node scripts/verify-data-freshness.mjs --owner=oi
//   node scripts/verify-data-freshness.mjs --owner=brief
//   node scripts/verify-data-freshness.mjs --owner=transcripts
//   node scripts/verify-data-freshness.mjs --owner=search-interest
//   node scripts/verify-data-freshness.mjs --owner=overnight
//   node scripts/verify-data-freshness.mjs --owner=analyst
//   node scripts/verify-data-freshness.mjs --self-test

import { appendFile, mkdtemp, mkdir, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from 'node:crypto';
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TICKERS } from "./build.mjs";
import {
  OPTIONAL_BAKE_KEYS,
  LEAPS_PAPER_KEY,
  LOCAL_ONLY_KEYS,
  PER_SYMBOL_HISTORY_PREFIXES,
  DELETE_STALE_ONLY_PREFIXES,
  REQUEST_TIME_EXCLUSIVE_KEYS,
  SCANNER_EXCLUSIVE_KEYS,
  bakeKeysToPublish,
  isBakeOwnedKey,
  isDeleteStaleOnlyKey,
  isEvidenceRecordKey,
  isUnifiedSignalArchiveKey,
  isAlpacaNewsDayKey,
  isRetainedRemoteBakeKey,
  isTickerDataKey,
  isOwnershipBookKey,
  OWNERSHIP_BOOK_PREFIX,
  OWNERSHIP_RETENTION_MAX_HOURS,
  perSymbolHistorySymbol,
} from "../lib/data-ownership.mjs";
import { isCurrentAiRejectionPublishKey } from "../lib/ai-rejections.mjs";
import { isCurrentPicksRunPublishKey } from "../lib/picks-run-archive.mjs";
import { unifiedSignalDisplayFactory } from "../lib/unified-signal-display.mjs";
import {
  MIN_IV_SUCCESS_RATE,
  MIN_TICKER_SUCCESS_RATE,
} from "../lib/freshness-policy.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DEFAULT_DATA_DIR = resolve(ROOT, "data");
const CLOCK_SLOP_MS = 5000;
// File mtimes come from the same runner clock as FRESHNESS_RUN_STARTED_AT. Do
// not apply the payload timestamp slop here: even a one-second allowance could
// let a just-hydrated prior-run file masquerade as this run's rewrite.
const FILE_MTIME_SLOP_MS = 0;
const FUTURE_SLOP_MS = 5 * 60000;
const STAMP_MATCH_MS = 1500;
// Must match scan-oi.mjs's publication guard. Keeping this verifier-side
// invariant explicit prevents a malformed or hand-produced scanner payload
// from bypassing the scanner's last-good-data protection.
const MIN_OI_SURFACED_COVERAGE_RATE = 0.25;
const MIN_OI_FETCH_SUCCESS_RATE = 0.5;

export const BAKE_STAMPED_FILES = [
  "auto-picks.json",
  "trends.json",
  "grades.json",
  "calendar.json",
  "heatmap.json",
  "correlations.json",
  "streaks.json",
  "market-analysis.json",
  "ma-tracker.json",
  "earnings-week.json",
  "earnings-week-plan.json",
  "stock-picks.json",
  "sector-rotation.json",
  "leveraged-etfs.json",
  "iv-trending.json",
  "quant.json",
  "historical-data.json",
  "historical-source-history.json",
  "party-tracker.json",
  "forced-liquidation.json",
  "leverage-distress.json",
  "news-feed.json",
  "pending-buyouts.json",
  "13f.json",
];
const SWING_DESK_STAMPED_FILES = new Set([
  "stock-picks.json",
  "sector-rotation.json",
  "leveraged-etfs.json",
]);

// Every static object the full bake is expected to leave behind. Some are
// current decision payloads, some are context/history, and some are caches;
// all must at least be valid JSON rewritten by the completed build. This is
// intentionally explicit: an added bake-owned key fails as unclassified until
// its freshness semantics are reviewed here.
import { BAKE_REQUIRED_REWRITTEN_FILES } from '../lib/publication-outputs.mjs';
export { BAKE_REQUIRED_REWRITTEN_FILES } from '../lib/publication-outputs.mjs';

const BAKE_STATIC_KEYS = new Set(BAKE_REQUIRED_REWRITTEN_FILES);
const OPTIONAL_BAKE_KEY_SET = new Set(OPTIONAL_BAKE_KEYS);

const CONTEXT_CAN_BE_EXPLICITLY_STALE = [
  "earnings-tracker.json",
  "earnings-calls.json",
  "ai-capex.json",
  "capital-raises.json",
  "central-bank-gold.json",
  "ram-prices.json",
  "accelerator-prices.json",
  "commodities.json",
  "ipo-credit.json",
  "pending-buyouts.json",
  "spillover-pairs.json",
];

function parseArgs(argv) {
  const out = {
    owner: null,
    dataDir: DEFAULT_DATA_DIR,
    runStartedAt: process.env.FRESHNESS_RUN_STARTED_AT || null,
    selfTest: false,
  };
  for (const arg of argv) {
    if (arg.startsWith("--owner=")) out.owner = arg.slice("--owner=".length);
    else if (arg.startsWith("--data-dir=")) out.dataDir = resolve(arg.slice("--data-dir=".length));
    else if (arg.startsWith("--run-started-at=")) out.runStartedAt = arg.slice("--run-started-at=".length);
    else if (arg === "--self-test") out.selfTest = true;
  }
  return out;
}

function validMs(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}

function etParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function etDateKey(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const row = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${row.year}-${row.month}-${row.day}`;
}

function isEtMarketWindow(date) {
  const parts = etParts(date);
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return minutes >= 9 * 60 && minutes <= 17 * 60;
}

async function readJson(dataDir, key) {
  return JSON.parse(await readFile(resolve(dataDir, key), "utf8"));
}

function stampOf(payload, paths = ["builtAtIso"]) {
  for (const path of paths) {
    let current = payload;
    for (const part of path.split(".")) current = current?.[part];
    if (validMs(current) != null) return current;
  }
  return null;
}

function makeReport(owner, dataDir, runStartedAt, now) {
  return {
    owner,
    dataDir,
    runStartedAt: runStartedAt.toISOString(),
    checkedAt: now.toISOString(),
    checks: [],
    warnings: [],
    errors: [],
    heldBack: [],
  };
}

function pass(report, message) {
  report.checks.push(message);
}

function warn(report, message) {
  report.warnings.push(message);
}

function fail(report, message) {
  report.errors.push(message);
}

function requireRunStamp(report, key, value, runStartedAt, now) {
  const ms = validMs(value);
  if (ms == null) {
    fail(report, `${key}: missing/invalid freshness timestamp`);
    return null;
  }
  if (ms < runStartedAt.getTime() - CLOCK_SLOP_MS) {
    fail(report, `${key}: timestamp ${value} predates this run (${runStartedAt.toISOString()})`);
  } else if (ms > now.getTime() + FUTURE_SLOP_MS) {
    fail(report, `${key}: timestamp ${value} is implausibly in the future`);
  } else {
    pass(report, `${key}: fresh at ${value}`);
  }
  return ms;
}

async function requireJson(report, dataDir, key) {
  try {
    const payload = await readJson(dataDir, key);
    pass(report, `${key}: valid JSON`);
    return payload;
  } catch (err) {
    fail(report, `${key}: missing or invalid JSON (${String(err?.message || err).split("\n")[0]})`);
    return null;
  }
}

async function localKeys(dataDir) {
  if (!existsSync(dataDir)) return [];
  const entries = await readdir(dataDir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const abs = resolve(entry.parentPath || entry.path, entry.name);
      return abs.slice(dataDir.length + 1).split(/[\\/]/).join("/");
    })
    .sort();
}

async function requireRewrittenJson(report, dataDir, key, runStartedAt) {
  const payload = await requireJson(report, dataDir, key);
  if (!payload) return null;
  try {
    const fileStat = await stat(resolve(dataDir, key));
    if (fileStat.mtimeMs < runStartedAt.getTime() - FILE_MTIME_SLOP_MS) {
      fail(report, `${key}: was not rewritten by this run`);
    } else {
      pass(report, `${key}: rewritten by this run`);
    }
  } catch (err) {
    fail(report, `${key}: cannot stat file (${String(err?.message || err).split("\n")[0]})`);
  }
  return payload;
}

function latestSnapshot(payload) {
  const rows = Array.isArray(payload?.snapshots) ? payload.snapshots : [];
  return rows.reduce((latest, row) => {
    const ms = validMs(row?.scannedAt);
    return ms != null && (!latest || ms > latest.ms) ? { row, ms } : latest;
  }, null);
}

async function requireCurrentHistorySnapshot(
  report,
  dataDir,
  key,
  runStartedAt,
  now,
  canonicalMs = null,
) {
  const payload = await requireJson(report, dataDir, key);
  if (!payload) return null;
  const latest = latestSnapshot(payload);
  const value = latest?.row?.scannedAt || null;
  const ms = requireRunStamp(report, `${key} latest snapshot`, value, runStartedAt, now);
  if (ms != null && canonicalMs != null && Math.abs(ms - canonicalMs) > STAMP_MATCH_MS) {
    fail(report, `${key}: latest snapshot does not match its current payload scan`);
  }
  return payload;
}

async function requireStampedFile(
  report,
  dataDir,
  key,
  canonicalMs,
  runStartedAt,
  now,
  paths = ["builtAtIso"],
) {
  const payload = await requireJson(report, dataDir, key);
  if (!payload) return null;
  if (payload.stale === true) {
    fail(report, `${key}: explicitly marked stale`);
  }
  const value = stampOf(payload, paths);
  const ms = requireRunStamp(report, key, value, runStartedAt, now);
  if (ms != null && canonicalMs != null && Math.abs(ms - canonicalMs) > STAMP_MATCH_MS) {
    fail(report, `${key}: ${value} does not match canonical bake ${new Date(canonicalMs).toISOString()}`);
  }
  return payload;
}

async function warnCadence(report, dataDir, key, paths, maxAgeMs, now) {
  try {
    const payload = await readJson(dataDir, key);
    const value = stampOf(payload, paths);
    const ms = validMs(value);
    if (ms == null) return warn(report, `${key}: no usable source timestamp`);
    const age = now.getTime() - ms;
    if (age < -FUTURE_SLOP_MS) warn(report, `${key}: source timestamp is in the future (${value})`);
    else if (age > maxAgeMs) warn(report, `${key}: outside cadence (${(age / 3600000).toFixed(1)}h old; ${value})`);
    else pass(report, `${key}: within cadence (${(age / 60000).toFixed(0)}m old)`);
  } catch {
    warn(report, `${key}: missing; this run cannot use its cross-cadence context`);
  }
}

// Verify the full reference graph before the root can point at uploaded parts.
// Retained parts preserve readers of an older root for one bounded grace window.
async function auditOwnershipBooks({ report, dataDir, runStartedAt, now }) {
  let root;
  try { root = await readJson(dataDir, '13f.json'); } catch { return new Set(); }
  const present = (await localKeys(dataDir)).filter(key => key.startsWith(OWNERSHIP_BOOK_PREFIX));
  const allowed = new Set(), current = new Set(), summaries = [], parsed = new Map();
  const error = message => fail(report, '13f.json ownership: ' + message);
  const finite = n => typeof n === 'number' && Number.isFinite(n);
  const validAmount = n => n == null || finite(n) && n >= 0;
  const isSummary = key => isOwnershipBookKey(key) && key.startsWith(OWNERSHIP_BOOK_PREFIX + 'summary-');
  const isDisclosure = key => isOwnershipBookKey(key) && key.startsWith(OWNERSHIP_BOOK_PREFIX + 'disclosures-');
  const retained = root.ownershipRetainedParts || [];
  if (!Array.isArray(retained)) error('retained part list must be an array');
  else for (const entry of retained) {
    const expires = validMs(entry?.expiresAtIso);
    if (!isOwnershipBookKey(entry?.key) || expires == null || expires <= now.getTime() || expires > now.getTime() + OWNERSHIP_RETENTION_MAX_HOURS * 3600000) {
      error('invalid, expired or unbounded retained part ' + String(entry?.key));
      continue;
    }
    if (allowed.has(entry.key)) error('duplicate retained part ' + entry.key);
    allowed.add(entry.key);
  }
  async function readPart(key) {
    if (parsed.has(key)) return parsed.get(key);
    parsed.set(key, null);
    if (!isOwnershipBookKey(key)) { error('invalid part reference ' + String(key)); return null; }
    try {
      const body = await readFile(resolve(dataDir, key));
      if (body.length > 750000) throw new Error('part exceeds 750000 bytes');
      const digest = createHash('sha256').update(body).digest('hex').slice(0, 24);
      if (!key.endsWith('-' + digest + '.json')) throw new Error('part content does not match its immutable name');
      const value = await requireRewrittenJson(report, dataDir, key, runStartedAt);
      if (value?.version !== 1 || !Array.isArray(value.rows)) throw new Error('invalid part schema');
      parsed.set(key, value);
      return value;
    } catch (err) { error(key + ': ' + err.message); return null; }
  }
  if (root.perFirm != null && (typeof root.perFirm !== 'object' || Array.isArray(root.perFirm))) error('perFirm must be an object');
  for (const [name, fund] of Object.entries(root.perFirm || {})) {
    if (!fund || fund.holdingsParts == null) continue; // Earlier top-20 payloads.
    if (!Array.isArray(fund.holdingsParts) || !Number.isInteger(fund.holdingsCount) || fund.holdingsCount < 0) {
      error(name + ': invalid holdings index'); continue;
    }
    const rows = [], seenParts = new Set();
    for (const key of fund.holdingsParts) {
      if (!isSummary(key)) { error(name + ': invalid summary reference ' + String(key)); continue; }
      if (seenParts.has(key)) { error(name + ': duplicate summary reference ' + key); continue; }
      seenParts.add(key); current.add(key); allowed.add(key);
      const part = await readPart(key);
      if (part) rows.push(...part.rows);
    }
    if (rows.length !== fund.holdingsCount) error(name + ': holdings count does not match summary files');
    const positions = new Set();
    for (const row of rows) {
      if (!row || typeof row.cusip !== 'string' || !row.cusip || !['stock','call','put','principal','other'].includes(row.type) || !finite(row.valueNow) || row.valueNow < 0 || !validAmount(row.sharesNow) || !validAmount(row.valuePrior) || !validAmount(row.sharesPrior) || !isDisclosure(row.disclosurePart) || !Number.isInteger(row.disclosureIndex) || row.disclosureIndex < 0 || !Number.isInteger(row.disclosureCount) || row.disclosureCount < 1) {
        error(name + ': invalid position summary'); continue;
      }
      const identity = [row.cusip, row.type, row.sharesType].join('|');
      if (positions.has(identity)) error(name + ': duplicate position ' + identity);
      positions.add(identity);
      current.add(row.disclosurePart); allowed.add(row.disclosurePart);
      summaries.push({ name, row });
    }
    const total = rows.reduce((sum, row) => sum + (finite(row?.valueNow) ? row.valueNow : 0), 0);
    if (finite(fund.reportedValue) && Math.abs(total - fund.reportedValue) > 0.01) error(name + ': reported total does not match positions');
  }
  // Read every explicitly retained part too. Retained summaries must retain
  // their own source parts, otherwise an older browser can open a broken row.
  for (const key of [...allowed]) {
    const part = await readPart(key);
    if (part && isSummary(key)) for (const row of part.rows) {
      if (!isDisclosure(row?.disclosurePart) || !allowed.has(row.disclosurePart)) error(key + ': source part is not in the current or retained graph');
    }
  }
  for (const { name, row } of summaries) {
    const part = await readPart(row.disclosurePart), details = part?.rows[row.disclosureIndex];
    if (!details || !Array.isArray(details.disclosures) || !Array.isArray(details.priorDisclosures) || details.disclosures.length + details.priorDisclosures.length !== row.disclosureCount) {
      error(name + ': missing or incomplete disclosure rows for ' + row.cusip); continue;
    }
    const raw = [...details.disclosures, ...details.priorDisclosures];
    if (raw.some(r => !r || r.cusip !== row.cusip || r.type !== row.type || !finite(r.value) || r.value < 0 || !validAmount(r.shares))) error(name + ': disclosure identity or value mismatch for ' + row.cusip);
    const value = details.disclosures.reduce((sum, r) => sum + (finite(r?.value) ? r.value : 0), 0);
    if (Math.abs(value - row.valueNow) > 0.01) error(name + ': disclosure values do not match summary for ' + row.cusip);
  }
  for (const key of present) {
    if (!isOwnershipBookKey(key)) error('malformed part name ' + key);
    else if (!allowed.has(key)) error('unreferenced part must be removed before publication: ' + key);
  }
  if (current.size || allowed.size) pass(report, `13f.json ownership graph checked (${current.size} current part(s), ${allowed.size - current.size} grace part(s))`);
  return allowed;
}

async function auditBake({ report, dataDir, runStartedAt, now, expectedSymbols }) {
  const refreshTopPicks = !/^(?:0|false)$/i.test(process.env.REFRESH_TOP_PICKS || "1");
  const refreshSwingDesks = !/^(?:0|false)$/i.test(process.env.REFRESH_SWING_DESKS || "1");
  const baseStampedFiles = refreshSwingDesks
    ? BAKE_STAMPED_FILES
    : BAKE_STAMPED_FILES.filter((key) => !SWING_DESK_STAMPED_FILES.has(key));
  const stampedFiles = refreshTopPicks
    ? [...baseStampedFiles, "picks.json", "picks-open.json"]
    : baseStampedFiles;
  const grades = await requireJson(report, dataDir, "grades.json");
  const canonicalValue = stampOf(grades);
  const canonicalMs = requireRunStamp(report, "grades.json", canonicalValue, runStartedAt, now);

  const present = expectedSymbols.filter((symbol) => existsSync(resolve(dataDir, `${symbol}.json`)));
  // A ticker that failed this run may keep its last-good page, marked
  // staleCopy, for display only (lib/stale-ticker-copy.mjs). It counts toward
  // neither coverage nor the grades match; it must be a valid published file,
  // carry the mark, and be no older than the kept-copy limit.
  const symbols = [];
  const staleCopies = [];
  for (const symbol of present) {
    let payload = null;
    try { payload = await readJson(dataDir, `${symbol}.json`); } catch { payload = null; }
    if (payload && isStaleTickerCopy(payload)) staleCopies.push({ symbol, payload });
    else symbols.push(symbol);
  }
  for (const { symbol, payload } of staleCopies) {
    const err = publishedTickerError(payload);
    const quoteMs = validMs(payload.quoteAsOf);
    if (err) fail(report, `${symbol}.json: kept stale copy is not a valid ticker file (${err})`);
    else if (quoteMs == null || now.getTime() - quoteMs > STALE_COPY_MAX_DAYS * 86400000) fail(report, `${symbol}.json: kept stale copy is older than ${STALE_COPY_MAX_DAYS} days`);
  }
  if (staleCopies.length) pass(report, `${staleCopies.length} ticker(s) kept their last-good page, marked stale: ${staleCopies.map((r) => r.symbol).join(", ")}`);
  const minimum = Math.ceil(expectedSymbols.length * MIN_TICKER_SUCCESS_RATE);
  if (symbols.length < minimum) fail(report, `ticker coverage ${symbols.length}/${expectedSymbols.length}; need at least ${minimum}`);
  else pass(report, `ticker coverage ${symbols.length}/${expectedSymbols.length}`);

  let validTickerFiles = 0;
  const quoteDates = [];
  const tickerQuoteRows = [];
  const marketStates = [];
  const tickerPayloads = new Map();
  for (const symbol of symbols) {
    const key = `${symbol}.json`;
    try {
      const path = resolve(dataDir, key);
      const [payload, fileStat] = await Promise.all([readJson(dataDir, key), stat(path)]);
      const tickerError=publishedTickerError(payload);
      if(tickerError)throw new Error(tickerError);
      if (fileStat.mtimeMs < runStartedAt.getTime() - FILE_MTIME_SLOP_MS) throw new Error("file was not rewritten this run");
      const quoteMs = validMs(payload.quoteAsOf);
      if (quoteMs == null) throw new Error("missing quoteAsOf provenance");
      quoteDates.push(quoteMs);
      tickerQuoteRows.push({ symbol, quoteMs });
      if (typeof payload.marketState === "string" && payload.marketState) marketStates.push(payload.marketState);
      else throw new Error("missing marketState provenance");
      tickerPayloads.set(symbol, payload);
      validTickerFiles += 1;
    } catch (err) {
      fail(report, `${key}: ${String(err?.message || err).split("\n")[0]}`);
    }
  }
  if (validTickerFiles === symbols.length) pass(report, `${validTickerFiles} ticker files passed schema + rewrite checks`);

  const regularCount = marketStates.filter((state) => state === "REGULAR").length;
  if (validTickerFiles > 0 && regularCount >= Math.ceil(validTickerFiles / 2)) {
    const currentEtDate = etDateKey(now);
    const staleQuotes = tickerQuoteRows.filter((row) => etDateKey(new Date(row.quoteMs)) !== currentEtDate);
    if (staleQuotes.length) {
      fail(
        report,
        `${staleQuotes.length} ticker quote(s) are not from the current ET session while the market is regular: ${staleQuotes.slice(0, 8).map((row) => row.symbol).join(", ")}${staleQuotes.length > 8 ? ", ..." : ""}`,
      );
    } else {
      pass(report, `all ${tickerQuoteRows.length} quotes are from the current ET session`);
    }
  } else {
    pass(report, `quote-session date check skipped outside regular trading (${regularCount}/${validTickerFiles} REGULAR)`);
  }

  const gradeCount = grades?.grades && typeof grades.grades === "object"
    ? Object.keys(grades.grades).length
    : 0;
  if (gradeCount !== symbols.length) fail(report, `grades.json covers ${gradeCount} names but ${symbols.length} ticker files were rebuilt`);
  else pass(report, `grades.json coverage matches ticker files (${gradeCount})`);

  // The AI chart-pattern vote was retired 2026-10-19. A published grade that
  // still carries it means an old scorer shipped.
  const chartPatternGrades = Object.entries(grades?.grades || {}).filter(([, row]) => {
    const signals = row?.pillars?.technicals?.signals;
    return Array.isArray(signals) && signals.some((signal) => signal?.key === "chartPattern");
  }).map(([symbol]) => symbol);
  if (chartPatternGrades.length) {
    fail(report, `retired chart-pattern signal still scored in grades.json: ${chartPatternGrades.slice(0, 5).join(", ")}`);
  } else if (gradeCount > 0) {
    pass(report, "grades.json carries no retired chart-pattern signal");
  }

  for (const key of stampedFiles) {
    if (key !== "grades.json") {
      await requireStampedFile(report, dataDir, key, canonicalMs, runStartedAt, now);
    }
  }
  if (!refreshTopPicks) {
    for (const key of ["picks.json", "picks-open.json"]) {
      await requireRewrittenJson(report, dataDir, key, runStartedAt);
    }
    pass(report, "Top Picks cadence is carry-forward for this bake");
  }
  if (!refreshSwingDesks) {
    for (const key of [
      "stock-picks.json",
      "sector-rotation.json",
      "sector-rotation-log.json",
      "leveraged-etfs.json",
      "leveraged-etfs-log.json",
    ]) {
      await requireRewrittenJson(report, dataDir, key, runStartedAt);
    }
    pass(report, "Swing-desk cadence is carry-forward for this bake");
  }

  // Prove that every static object the bake owns was recreated after the
  // destructive data/ wipe. Semantic stamps above remain the stronger proof
  // for decision payloads; this catches silent non-fatal skips that would
  // otherwise leave an older private-store object serving indefinitely.
  for (const key of BAKE_REQUIRED_REWRITTEN_FILES) {
    await requireRewrittenJson(report, dataDir, key, runStartedAt);
  }

  // IV ranks now participate in structure selection. Whenever a ticker ships
  // one, it must be tied to today's in-memory ATM-IV sample and match the
  // published iv-history series. Missing current IV is represented by omitting
  // ivRank, never by silently using yesterday's regime.
  let currentIvRanks = 0;
  let currentIvSamples = 0;
  for (const [symbol, payload] of tickerPayloads) {
    const key = `iv-history/${symbol}.json`;
    let history = null;
    try { history = await readJson(dataDir, key); } catch { /* counted in aggregate below */ }
    const latest = Array.isArray(history?.entries) ? history.entries.at(-1) : null;
    const latestIv = Number(latest?.iv);
    const capturedMs = validMs(latest?.capturedAtIso);
    const isCurrentSample = latest?.date === etDateKey(now) &&
      latestIv >= 0.02 && latestIv <= 5 &&
      capturedMs != null && capturedMs >= runStartedAt.getTime() - CLOCK_SLOP_MS;
    if (isCurrentSample) currentIvSamples += 1;

    if (payload?.ivRank) {
      currentIvRanks += 1;
      const asOf = payload.ivRank.asOf;
      if (asOf !== etDateKey(now)) {
        fail(report, `${symbol}.json: ivRank is not from the current ET date (${asOf || "missing"})`);
      } else if (!isCurrentSample) {
        fail(report, `${key}: current-run sample does not support the published ivRank`);
      } else if (Math.abs(latestIv - Number(payload.ivRank.iv)) > 0.0001) {
        fail(report, `${key}: latest IV does not match ${symbol}.json ivRank`);
      } else {
        pass(report, `${symbol}: current IV rank matches published history`);
      }
    }
  }
  const minimumIvSamples = Math.ceil(symbols.length * MIN_IV_SUCCESS_RATE);
  if (regularCount >= Math.ceil(validTickerFiles / 2)) {
    if (currentIvSamples < minimumIvSamples) {
      fail(report, `current decision-grade IV coverage ${currentIvSamples}/${symbols.length}; need at least ${minimumIvSamples} during regular trading`);
    } else {
      pass(report, `current decision-grade IV coverage ${currentIvSamples}/${symbols.length}`);
    }
  } else if (currentIvSamples < minimumIvSamples) {
    warn(report, `current decision-grade IV coverage is ${currentIvSamples}/${symbols.length} outside regular option trading; stale ranks remain excluded`);
  } else {
    pass(report, `current decision-grade IV coverage ${currentIvSamples}/${symbols.length}`);
  }
  pass(report, `${currentIvRanks} ticker(s) carry a statistically ranked current IV sample`);

  const macro = await requireJson(report, dataDir, "macro.json");
  if (macro) {
    if (macro.stale === true) fail(report, "macro.json: explicitly marked stale");
    requireRunStamp(report, "macro.json", stampOf(macro, ["asOf"]), runStartedAt, now);
    const macroLegs = ["twoY", "tenY", "thirtyY", "dxy", "vix"]
      .filter((key) => Number.isFinite(macro?.[key]?.value));
    if (macroLegs.length < 3) fail(report, `macro.json has only ${macroLegs.length}/5 live market legs`);
    else pass(report, `macro.json has ${macroLegs.length}/5 live market legs`);
  }

  for (const key of ["manifest.json", "manifest-free.json"]) {
    const sidecar = await requireJson(report, dataDir, key);
    if (!sidecar) continue;
    const dataMs = requireRunStamp(
      report,
      `${key} data provenance`,
      stampOf(sidecar, ["_meta.dataBuiltAtIso"]),
      runStartedAt,
      now,
    );
    requireRunStamp(
      report,
      `${key} render provenance`,
      stampOf(sidecar, ["_meta.renderedAtIso"]),
      runStartedAt,
      now,
    );
    if (dataMs != null && canonicalMs != null && Math.abs(dataMs - canonicalMs) > STAMP_MATCH_MS) {
      fail(report, `${key}: data provenance does not match canonical bake`);
    }
  }

  for (const key of CONTEXT_CAN_BE_EXPLICITLY_STALE) {
    try {
      const payload = await readJson(dataDir, key);
      if (payload?.stale === true) {
        warn(report, `${key}: explicitly stale context was re-evaluated and carried forward`);
      }
    } catch {
      // Required-file checks above already report absence/corruption.
    }
  }

  const expectedSet = new Set(expectedSymbols);
  const ownershipParts = await auditOwnershipBooks({ report, dataDir, runStartedAt, now });
  const unclassified = [];
  for (const key of await localKeys(dataDir)) {
    if (!isBakeOwnedKey(key)) continue;
    if (BAKE_STATIC_KEYS.has(key)) continue;
    if (isTickerDataKey(key) && expectedSet.has(key.slice(0, -5))) continue;
    if (key.startsWith(OWNERSHIP_BOOK_PREFIX)) {
      // The graph verifier reports malformed/unreferenced parts as errors.
      // Keep the namespace classified so valid referenced files are never
      // silently withheld while 13f.json is published.
      if (!ownershipParts.has(key)) fail(report, `${key}: outside the validated ownership publication graph`);
      continue;
    }
    // iv-history/ and fundamentals-history/ share one prefix list. A tracked
    // symbol is an allowed bake output. Valuation files also have to be
    // rewritten this run and carry a dated snapshot.
    const historySymbol = perSymbolHistorySymbol(key);
    if (historySymbol && expectedSet.has(historySymbol)) {
      if (key.startsWith("fundamentals-history/")) {
        const history = await requireRewrittenJson(report, dataDir, key, runStartedAt);
        const entries = Array.isArray(history?.entries) ? history.entries : null;
        if (history && (history.symbol !== historySymbol || !entries?.some((row) => typeof row?.date === "string"))) {
          fail(report, `${key}: fundamentals history is missing a dated snapshot for ${historySymbol}`);
        }
      }
      continue;
    }
    if (isDeleteStaleOnlyKey(key)) {
      fail(report, `${key}: retired bake path has no publication policy`);
      continue;
    }
    if (isRetainedRemoteBakeKey(key)) {
      await requireRewrittenJson(report, dataDir, key, runStartedAt);
      continue;
    }
    // Today's AI-rejection file and the latest pointer are bake-owned. They
    // are not required: the grader can be off. The backtest-local scorecard
    // is not bake-owned and is skipped above. Older
    // dated keys are not local after the wipe; if one is still on disk it
    // stays unclassified so this run does not republish the archive.
    if (isCurrentAiRejectionPublishKey(key, etDateKey(now))) continue;
    // Today's Top Picks run archive day file (lib/picks-run-archive.mjs). Not
    // required (PICKS_RUN_ARCHIVE=0, or a non-decision bake); when present it
    // must be this run's rewrite. An older day file stays unclassified.
    if (isCurrentPicksRunPublishKey(key, etDateKey(now))) {
      await requireRewrittenJson(report, dataDir, key, runStartedAt);
      continue;
    }
    // Alpaca news archive day files (lib/alpaca/news.mjs): the bake writes
    // the days it read this run (live window and backfill). Older reopened
    // days it did not touch were wiped and stay remote; any day file on disk
    // must be this run's rewrite.
    if (isAlpacaNewsDayKey(key)) {
      const day = await requireRewrittenJson(report, dataDir, key, runStartedAt);
      if (day && (day.source !== "alpaca" || !Array.isArray(day.articles) || `alpaca-news-${day.date}.json` !== key)) fail(report, `${key}: invalid Alpaca news day file`);
      continue;
    }
    if (isUnifiedSignalArchiveKey(key)) {
      const snapshot = await requireRewrittenJson(report, dataDir, key, runStartedAt);
      if (snapshot && (snapshot.snapshotKey !== key || !unifiedSignalDisplayFactory().valid(snapshot))) fail(report, `${key}: invalid unified decision snapshot`);
      if (snapshot) requireRunStamp(report, key, snapshot.builtAtIso, runStartedAt, now);
      continue;
    }
    if (key === "unified-signal.json") {
      const unified = await requireRewrittenJson(report, dataDir, key, runStartedAt);
      if (unified && !unifiedSignalDisplayFactory().valid(unified)) fail(report, `${key}: invalid unified decision view`);
      if (unified && refreshTopPicks) requireRunStamp(report, key, unified.builtAtIso, runStartedAt, now);
      continue;
    }
    // Today's evidence file and evidence-latest.json are bake-owned and
    // rewritten each run. History is consumed before the data/ wipe, so older
    // dated keys are not local here; remote generations retain the archive.
    if (isEvidenceRecordKey(key) || OPTIONAL_BAKE_KEY_SET.has(key) || key === LEAPS_PAPER_KEY) {
      // Optional LEAPS outputs appear only when their producer has work.
      // Every present optional file must have been rewritten by this run.
      await requireRewrittenJson(report, dataDir, key, runStartedAt);
      continue;
    }
    unclassified.push(key);
  }
  report.heldBack = unclassified;
  if (unclassified.length) {
    // Hold the unknown files out of this upload. Required payloads above
    // still fail the run. One new folder cannot block the rest of the tape.
    warn(report, `held back ${unclassified.length} unclassified bake-owned key(s); the rest of this run can still publish: ${unclassified.slice(0, 12).join(", ")}${unclassified.length > 12 ? ", ..." : ""}`);
  } else {
    pass(report, "every bake-owned local key has an explicit publication policy");
  }

  if (isEtMarketWindow(now)) {
    await warnCadence(report, dataDir, "unusual.json", ["scannedAt"], 90 * 60000, now);
    await warnCadence(report, dataDir, "volume-flags.json", ["scannedAt"], 90 * 60000, now);
  }
  await warnCadence(report, dataDir, "oi-tracker.json", ["scannedAt"], 12 * 3600000, now);
  await warnCadence(report, dataDir, "search-interest.json", ["builtAtIso"], 9 * 86400000, now);

  if (quoteDates.length) {
    const newest = Math.max(...quoteDates);
    const oldest = Math.min(...quoteDates);
    pass(report, `quote provenance spans ${new Date(oldest).toISOString()} to ${new Date(newest).toISOString()}`);
  }
}

async function auditUnusual({ report, dataDir, runStartedAt, now }) {
  for (const [key, paths] of [
    ["unusual.json", ["scannedAt"]],
    ["unusual-log.json", ["updatedAt"]],
    ["volume-flags.json", ["scannedAt"]],
    ["heatmap.json", ["refreshedAtIso"]],
    ["market-analysis.json", ["refreshedAtIso"]],
  ]) {
    await requireStampedFile(report, dataDir, key, null, runStartedAt, now, paths);
  }
  // The trades behind the flags (lib/flow-tape.mjs) come from Alpaca: a scan
  // that could not write them still publishes, with a warning.
  await warnCadence(report, dataDir, "flow-tape.json", ["updatedAt"], 90 * 60000, now);
  const unusualPayload = await requireJson(report, dataDir, "unusual.json");
  const volumePayload = await requireJson(report, dataDir, "volume-flags.json");
  await requireCurrentHistorySnapshot(
    report,
    dataDir,
    "unusual-history.json",
    runStartedAt,
    now,
    validMs(unusualPayload?.scannedAt),
  );
  await requireCurrentHistorySnapshot(
    report,
    dataDir,
    "volume-history.json",
    runStartedAt,
    now,
    validMs(volumePayload?.scannedAt),
  );
  const explanations = await requireRewrittenJson(
    report,
    dataDir,
    "flow-explanations.json",
    runStartedAt,
  );
  if (explanations?.mode !== "deterministic-v1") {
    fail(report, "flow-explanations.json: missing deterministic explanation provenance");
  }
  await requireRewrittenJson(report, dataDir, "ai-usage.json", runStartedAt);
  for (const key of ["manifest.json", "manifest-free.json"]) {
    await requireStampedFile(report, dataDir, key, null, runStartedAt, now, ["_meta.renderedAtIso"]);
  }
}

async function auditOi({ report, dataDir, runStartedAt, now }) {
  const tracker = await requireStampedFile(report, dataDir, "oi-tracker.json", null, runStartedAt, now, ["scannedAt"]);
  const history = await requireCurrentHistorySnapshot(
    report,
    dataDir,
    "oi-history.json",
    runStartedAt,
    now,
    validMs(tracker?.scannedAt),
  );

  if (tracker) {
    const rows = Array.isArray(tracker.tickers) ? tracker.tickers : null;
    const scanned = tracker?.summary?.scanned;
    const failed = tracker?.summary?.failed;
    const declaredCount = tracker?.summary?.tickerCount;
    if (!rows) {
      fail(report, "oi-tracker.json: tickers must be an array");
    } else if (!rows.length) {
      fail(report, "oi-tracker.json: no surfaced tickers; refusing an empty OI publication");
    } else {
      const invalidRows = rows.filter((row) =>
        !row?.symbol ||
        !(Number.isFinite(row?.spot) && row.spot > 0) ||
        !(Number.isFinite(row?.callOiTotal) && row.callOiTotal >= 0) ||
        !(Number.isFinite(row?.putOiTotal) && row.putOiTotal >= 0) ||
        row.callOiTotal + row.putOiTotal <= 0 ||
        !Array.isArray(row?.strikes) ||
        !row.strikes.length);
      if (invalidRows.length) {
        fail(report, `oi-tracker.json: ${invalidRows.length} surfaced ticker row(s) have no usable OI/strikes`);
      } else {
        pass(report, `oi-tracker.json: ${rows.length} surfaced ticker row(s) have usable OI`);
      }
      if (new Set(rows.map((row) => row?.symbol)).size !== rows.length) {
        fail(report, "oi-tracker.json: duplicate surfaced ticker symbols");
      }
    }

    if (!Number.isInteger(scanned) || scanned <= 0) {
      fail(report, "oi-tracker.json: summary.scanned must be a positive integer");
    }
    if (!Number.isInteger(failed) || failed < 0) {
      fail(report, "oi-tracker.json: summary.failed must be a non-negative integer");
    }
    if (rows && declaredCount !== rows.length) {
      fail(report, `oi-tracker.json: summary.tickerCount ${declaredCount} does not match ${rows.length} ticker row(s)`);
    }
    if (rows && Number.isInteger(scanned) && scanned > 0) {
      const coverage = rows.length / scanned;
      if (rows.length > scanned) {
        fail(report, `oi-tracker.json: surfaced ticker count ${rows.length} exceeds fetched count ${scanned}`);
      } else if (coverage < MIN_OI_SURFACED_COVERAGE_RATE) {
        fail(
          report,
          `oi-tracker.json: surfaced coverage ${(coverage * 100).toFixed(0)}% is below ${MIN_OI_SURFACED_COVERAGE_RATE * 100}%`,
        );
      } else {
        pass(report, `oi-tracker.json: surfaced coverage ${(coverage * 100).toFixed(0)}%`);
      }
    }
    if (Number.isInteger(scanned) && scanned > 0 && Number.isInteger(failed) && failed >= 0) {
      const attempted = scanned + failed;
      const successRate = scanned / attempted;
      if (successRate < MIN_OI_FETCH_SUCCESS_RATE) {
        fail(
          report,
          `oi-tracker.json: fetch success ${(successRate * 100).toFixed(0)}% is below ${MIN_OI_FETCH_SUCCESS_RATE * 100}%`,
        );
      } else {
        pass(report, `oi-tracker.json: fetch success ${(successRate * 100).toFixed(0)}%`);
      }
    }
  }

  if (history) {
    const current = latestSnapshot(history)?.row;
    const contracts = Array.isArray(current?.contracts) ? current.contracts : null;
    if (!contracts?.length) {
      fail(report, "oi-history.json: latest snapshot has no contracts");
    } else {
      const malformed = contracts.filter((contract) =>
        !contract?.symbol ||
        !["call", "put"].includes(contract?.side) ||
        !(Number.isFinite(contract?.strike) && contract.strike > 0) ||
        !(Number.isFinite(contract?.expSec) && contract.expSec > 0) ||
        !(Number.isFinite(contract?.oi) && contract.oi >= 0));
      if (malformed.length) {
        fail(report, `oi-history.json: latest snapshot has ${malformed.length} malformed contract row(s)`);
      } else {
        pass(report, `oi-history.json: latest snapshot has ${contracts.length} usable contract row(s)`);
      }
      if (Array.isArray(tracker?.tickers)) {
        const positiveOiSymbols = new Set(
          contracts.filter((contract) => contract?.oi > 0).map((contract) => contract.symbol),
        );
        const missing = tracker.tickers
          .map((row) => row?.symbol)
          .filter((symbol) => symbol && !positiveOiSymbols.has(symbol));
        if (missing.length) {
          fail(
            report,
            `oi-history.json: latest snapshot lacks positive-OI contracts for surfaced ticker(s): ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ", ..." : ""}`,
          );
        } else if (tracker.tickers.length) {
          pass(report, "oi-history.json: latest snapshot covers every surfaced ticker");
        }
      }
    }
  }
  for (const key of ["manifest.json", "manifest-free.json"]) {
    await requireStampedFile(report, dataDir, key, null, runStartedAt, now, ["_meta.renderedAtIso"]);
  }
}

async function auditSearchInterest({ report, dataDir, runStartedAt, now }) {
  for (const key of ["search-interest.json", "ram-prices.json", "accelerator-prices.json"]) {
    await requireStampedFile(report, dataDir, key, null, runStartedAt, now);
  }
}

// The pre-open overnight call must be today's, captured before the US open
// and stamped by this run. A --force test call is never publishable. The
// same owner's evening run (19:00 ET) publishes the after-hours earnings read
// instead, so the time of day picks the file.
async function auditOvernight({ report, dataDir, runStartedAt, now }) {
  if (Number(etParts(now).hour) % 24 >= 12) return auditAfterHoursRead({ report, dataDir, runStartedAt, now });
  const payload = await requireStampedFile(report, dataDir, "overnight-preopen.json", null, runStartedAt, now, ["builtAtIso"]);
  const call = payload?.call;
  if (!call || typeof call !== "object") return fail(report, "overnight-preopen.json: missing call");
  if (call.forced) fail(report, "overnight-preopen.json: a --force test call cannot be published");
  if (call.date !== etDateKey(now)) fail(report, `overnight-preopen.json: call is for ${call.date || "an unknown date"}, not ${etDateKey(now)}`);
  const capturedMs = validMs(call.capturedAtIso);
  const captured = capturedMs == null ? null : etParts(new Date(capturedMs));
  const capturedMin = captured ? Number(captured.hour) * 60 + Number(captured.minute) : null;
  if (capturedMin == null || capturedMin < 8 * 60 || capturedMin >= 9 * 60 + 30) {
    fail(report, `overnight-preopen.json: capturedAtIso ${call.capturedAtIso || "missing"} is not inside 08:00-09:29 ET`);
  }
  const tone = call.tone;
  if (!tone || !Array.isArray(tone.buckets) || tone.buckets.length !== 5) fail(report, "overnight-preopen.json: tone must carry five groups");
  else pass(report, `overnight-preopen.json: ${call.date} call ${tone.label} (${tone.present}/5 groups) captured ${call.capturedAtIso}`);
}

// The 19:00 ET after-hours earnings read: today's, taken 17:00-21:59 ET,
// stamped by this run, never a --force test read.
async function auditAfterHoursRead({ report, dataDir, runStartedAt, now }) {
  const key = "earnings-after-hours.json";
  const payload = await requireStampedFile(report, dataDir, key, null, runStartedAt, now, ["builtAtIso"]);
  if (!payload) return;
  const day = payload.latest;
  if (!day || typeof day !== "object") return fail(report, `${key}: missing latest entry`);
  if (day.forced) fail(report, `${key}: a --force test read cannot be published`);
  if (day.date !== etDateKey(now)) fail(report, `${key}: latest read is for ${day.date || "an unknown date"}, not ${etDateKey(now)}`);
  const capturedMs = validMs(day.capturedAtIso);
  const captured = capturedMs == null ? null : etParts(new Date(capturedMs));
  const capturedMin = captured ? Number(captured.hour) * 60 + Number(captured.minute) : null;
  if (capturedMin == null || capturedMin < 17 * 60 || capturedMin >= 22 * 60) {
    fail(report, `${key}: capturedAtIso ${day.capturedAtIso || "missing"} is not inside 17:00-21:59 ET`);
  }
  if (!Array.isArray(day.reporters)) return fail(report, `${key}: reporters must be a list`);
  if (!Array.isArray(payload.days) || !payload.days.some((d) => d?.date === day.date)) fail(report, `${key}: the latest read is not in the kept days`);
  pass(report, `${key}: ${day.date} read ${day.reporters.length} reporter(s), ${day.priced ?? 0} priced, captured ${day.capturedAtIso}`);
}

// The nightly AI analyst's file must be stamped by this run and carry
// today's run line (a failed run is still publishable: it keeps the last good
// note and says why tonight's did not land). Owner-only, never public.
async function auditAnalyst({ report, dataDir, runStartedAt, now }) {
  const payload = await requireStampedFile(report, dataDir, "nightly-analyst.json", null, runStartedAt, now, ["builtAtIso"]);
  if (!payload) return;
  const run = payload.lastRun;
  if (!run || typeof run !== "object") return fail(report, "nightly-analyst.json: missing lastRun");
  if (run.date !== etDateKey(now)) fail(report, `nightly-analyst.json: run is for ${run.date || "an unknown date"}, not ${etDateKey(now)}`);
  requireRunStamp(report, "nightly-analyst.json lastRun", run.atIso, runStartedAt, now);
  if (!Array.isArray(payload.notes)) return fail(report, "nightly-analyst.json: notes must be a list");
  if (run.status === "ok" && payload.notes[0]?.date !== run.date) fail(report, "nightly-analyst.json: an ok run must lead the notes");
  else pass(report, `nightly-analyst.json: ${run.date} run ${run.status}, ${payload.notes.length} note(s) kept`);
}

async function auditBrief({ report, dataDir, runStartedAt, now }) {
  const payload = await requireStampedFile(
    report,
    dataDir,
    "briefs.json",
    null,
    runStartedAt,
    now,
    ["builtAtIso"],
  );
  const current = payload?.current;
  if (!current || typeof current !== "object") {
    fail(report, "briefs.json: missing current morning brief");
  } else {
    const generatedMs = validMs(current.generatedAtIso);
    const generated = generatedMs == null ? null : new Date(generatedMs);
    if (current.date !== etDateKey(now)) {
      fail(report, `briefs.json: current brief is for ${current.date || "an unknown date"}, not ${etDateKey(now)}`);
    }
    if (current.kind !== "morning" || Number(current.etHour) !== 8) {
      fail(report, `briefs.json: expected an 08:xx ET morning brief, found ${current.kind || "unknown"} at ${current.etHour ?? "unknown"}`);
    }
    if (!generated || etDateKey(generated) !== etDateKey(now) || Number(etParts(generated).hour) !== 8) {
      fail(report, "briefs.json: generatedAtIso is not from today's 08:xx ET brief window");
    } else {
      pass(report, `briefs.json: current morning brief was minted at ${current.generatedAtIso}`);
    }
  }
  await requireRewrittenJson(report, dataDir, "ai-usage.json", runStartedAt);
}

async function auditTranscripts({ report, dataDir, runStartedAt, now }) {
  const payload = await requireStampedFile(
    report,
    dataDir,
    "earnings-calls.json",
    null,
    runStartedAt,
    now,
    ["builtAtIso"],
  );
  if (payload && typeof payload === "object") {
    const covered = payload.covered ?? Object.keys(payload.calls || {}).length;
    pass(report, `earnings-calls.json rewritten this run (${covered} covered)`);
  }
  await requireRewrittenJson(report, dataDir, "ai-usage.json", runStartedAt);
}

export async function auditFreshness({
  owner,
  dataDir = DEFAULT_DATA_DIR,
  runStartedAt = null,
  now = new Date(),
  expectedSymbols = TICKERS,
} = {}) {
  if (!["bake", "unusual", "oi", "brief", "search-interest", "transcripts", "overnight", "analyst"].includes(owner)) {
    throw new Error("owner must be bake|unusual|oi|brief|search-interest|transcripts|overnight|analyst");
  }
  const startMs = validMs(runStartedAt);
  if (startMs == null) {
    throw new Error("FRESHNESS_RUN_STARTED_AT (or --run-started-at) must be a valid ISO timestamp");
  }
  const start = new Date(startMs);
  const report = makeReport(owner, dataDir, start, now);
  if (owner === "bake") await auditBake({ report, dataDir, runStartedAt: start, now, expectedSymbols });
  else if (owner === "unusual") await auditUnusual({ report, dataDir, runStartedAt: start, now });
  else if (owner === "oi") await auditOi({ report, dataDir, runStartedAt: start, now });
  else if (owner === "brief") await auditBrief({ report, dataDir, runStartedAt: start, now });
  else if (owner === "transcripts") await auditTranscripts({ report, dataDir, runStartedAt: start, now });
  else if (owner === "overnight") await auditOvernight({ report, dataDir, runStartedAt: start, now });
  else if (owner === "analyst") await auditAnalyst({ report, dataDir, runStartedAt: start, now });
  else await auditSearchInterest({ report, dataDir, runStartedAt: start, now });
  return report;
}

function renderReport(report) {
  const status = report.errors.length ? "FAIL" : report.warnings.length ? "PASS WITH WARNINGS" : "PASS";
  return [
    `Data freshness: ${status} (${report.owner})`,
    `  ${report.checks.length} checks passed, ${report.warnings.length} warning(s), ${report.errors.length} error(s)`,
    ...report.warnings.map((message) => `  WARNING: ${message}`),
    ...report.errors.map((message) => `  ERROR: ${message}`),
  ].join("\n");
}

async function writeStepSummary(report) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (!path) return;
  const status = report.errors.length ? "FAIL" : report.warnings.length ? "PASS WITH WARNINGS" : "PASS";
  const body = [
    `### Data freshness: ${status}`,
    "",
    `Owner: \`${report.owner}\` · ${report.checks.length} checks · ${report.warnings.length} warnings · ${report.errors.length} errors`,
    "",
    ...report.warnings.map((message) => `- ⚠️ ${message}`),
    ...report.errors.map((message) => `- ❌ ${message}`),
    "",
  ].join("\n");
  await appendFile(path, body, "utf8");
}

async function assertBakeWriterContract() {
  const source = await readFile(resolve(ROOT, "scripts/build.mjs"), "utf8");
  const consts = new Map();
  for (const match of source.matchAll(/^(?:export )?const ([A-Z][A-Z0-9_]*) = "([^"]+)";/gm)) {
    consts.set(match[1], match[2]);
  }
  const files = new Set();
  const prefixes = new Set();
  for (const match of source.matchAll(/resolve\(\s*DATA_DIR\s*,\s*"([^"]+\.json)"\s*\)/g)) files.add(match[1]);
  for (const match of source.matchAll(/resolve\(\s*DATA_DIR\s*,\s*([A-Z][A-Z0-9_]*)\s*\)/g)) {
    const value = consts.get(match[1]);
    if (!value) continue;
    if (value.endsWith(".json")) files.add(value);
    else if (!value.includes(".")) prefixes.add(`${value}/`);
  }
  const allowedFiles = new Set([
    ...BAKE_REQUIRED_REWRITTEN_FILES,
    ...OPTIONAL_BAKE_KEYS,
    LEAPS_PAPER_KEY,
    ...LOCAL_ONLY_KEYS,
    ...REQUEST_TIME_EXCLUSIVE_KEYS,
    ...SCANNER_EXCLUSIVE_KEYS,
  ]);
  const allowedPrefixes = new Set([
    ...PER_SYMBOL_HISTORY_PREFIXES,
    ...DELETE_STALE_ONLY_PREFIXES,
    OWNERSHIP_BOOK_PREFIX,
  ]);
  const missingFiles = [...files].filter((file) => !allowedFiles.has(file)).sort();
  const missingPrefixes = [...prefixes].filter((prefix) => !allowedPrefixes.has(prefix)).sort();
  if (missingFiles.length || missingPrefixes.length) {
    throw new Error(`bake writer is missing a publication policy: files=${missingFiles.join(", ") || "none"}; dirs=${missingPrefixes.join(", ") || "none"}`);
  }
  if (!PER_SYMBOL_HISTORY_PREFIXES.includes("iv-history/") || !PER_SYMBOL_HISTORY_PREFIXES.includes("fundamentals-history/")) {
    throw new Error("per-symbol history policy dropped a required prefix");
  }
}

const UPLOAD_HOLDBACK_FILE = resolve(ROOT, "upload-holdback.json");

async function writeUploadHoldback(report) {
  if (report.owner !== "bake") return;
  const keys = Array.isArray(report.heldBack) ? report.heldBack : [];
  if (!keys.length) {
    await rm(UPLOAD_HOLDBACK_FILE, { force: true });
    return;
  }
  await writeFile(UPLOAD_HOLDBACK_FILE, JSON.stringify({ keys }, null, 2));
}

async function selfTest() {
  await assertBakeWriterContract();
  const dir = await mkdtemp(resolve(tmpdir(), "stonks-freshness-"));
  try {
    const start = new Date("2026-07-30T14:00:00.000Z");
    const stamp = "2026-07-30T14:02:00.000Z";
    const write = async (key, payload) => {
      const path = resolve(dir, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify(payload), "utf8");
    };
    await write("mtime-probe.json", {});
    await utimes(resolve(dir, "mtime-probe.json"), new Date(start.getTime() - 1), new Date(start.getTime() - 1));
    const mtimeProbe = makeReport("self-test", dir, start, new Date(stamp));
    await requireRewrittenJson(mtimeProbe, dir, "mtime-probe.json", start);
    if (!mtimeProbe.errors.some((message) => message.includes("was not rewritten"))) {
      throw new Error("self-test expected a pre-window mtime to fail without clock slop");
    }
    await rm(resolve(dir, "mtime-probe.json"));
    for (const key of BAKE_REQUIRED_REWRITTEN_FILES) await write(key, {});
    const ticker = {
      spot: 100,
      quoteAsOf: stamp,
      marketState: "REGULAR",
      technicals: {
        rsi: 50,
      },
      ivRank: { asOf: "2026-07-30", iv: 0.4, n: 20, pctile: 50, rank: 50 },
      chains: {},
      priceSeries: {
        t: Array.from({ length: 20 }, (_, index) => `2026-07-${String(index + 1).padStart(2, "0")}`),
        c: Array.from({ length: 20 }, (_, index) => 100 + index),
      },
    };
    ticker.chains = {
      1780000000: {
        c: [{ s: 100, b: 1, a: 1.1 }],
        p: [{ s: 100, b: 1, a: 1.1 }],
      },
    };
    await write("TEST.json", ticker);
    await write("iv-history/TEST.json", {
      symbol: "TEST",
      entries: [{ date: "2026-07-30", capturedAtIso: stamp, iv: 0.4 }],
    });
    await write("fundamentals-history/TEST.json", {
      symbol: "TEST",
      entries: [{ date: "2026-07-30", pe: 20 }],
    });
    for (const key of [...BAKE_STAMPED_FILES, "picks.json", "picks-open.json"]) {
      const payload = key === "grades.json"
        ? {
            builtAtIso: stamp,
            grades: {
              TEST: {
                pillars: {
                  technicals: {
                    signals: [{ key: "rsiMomentum", score: 0, available: true, value: "50" }],
                  },
                },
              },
            },
          }
        : key === "heatmap.json" || key === "market-analysis.json"
          ? { builtAtIso: stamp, refreshedAtIso: stamp }
          : { builtAtIso: stamp };
      await write(key, payload);
    }
    await write("macro.json", {
      asOf: stamp,
      twoY: { value: 4 },
      tenY: { value: 4 },
      dxy: { value: 100 },
      vix: { value: 20 },
    });
    await write("manifest.json", { _meta: { dataBuiltAtIso: stamp, renderedAtIso: stamp } });
    await write("manifest-free.json", { _meta: { dataBuiltAtIso: stamp, renderedAtIso: stamp } });
    const validOiTracker = {
      scannedAt: stamp,
      summary: { tickerCount: 1, flaggedCount: 0, scanned: 1, failed: 0 },
      tickers: [{
        symbol: "TEST",
        spot: 100,
        callOiTotal: 1200,
        putOiTotal: 800,
        strikes: [{ side: "call", strike: 105, expSec: 1780000000, oi: 1200 }],
      }],
    };
    const validOiHistory = {
      snapshots: [{
        scannedAt: stamp,
        contracts: [{ symbol: "TEST", side: "call", strike: 105, expSec: 1780000000, oi: 1200 }],
      }],
    };
    await write("oi-tracker.json", validOiTracker);
    await write("search-interest.json", { builtAtIso: stamp });
    await write("ram-prices.json", { builtAtIso: stamp });
    await write("accelerator-prices.json", { builtAtIso: stamp });
    await write("unusual.json", { scannedAt: stamp });
    await write("unusual-history.json", { snapshots: [{ scannedAt: stamp }] });
    await write("unusual-log.json", { updatedAt: stamp, entries: [] });
    await write("flow-tape.json", { version: 1, updatedAt: stamp, reads: {} });
    await write("volume-flags.json", { scannedAt: stamp });
    await write("volume-history.json", { snapshots: [{ scannedAt: stamp }] });
    await write("oi-history.json", validOiHistory);
    await write("flow-explanations.json", { updatedAt: stamp, mode: "deterministic-v1", entries: {} });

    const report = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (report.errors.length) throw new Error(renderReport(report));
    if (!report.checks.some((message) => message === "fundamentals-history/TEST.json: rewritten by this run")) {
      throw new Error("self-test expected fundamentals history to be classified when present");
    }

    // A failed ticker's kept last-good page (staleCopy, display only) is not
    // a rewrite failure, not coverage and not in the grades match; an
    // unmarked old file or a copy past the limit still fails.
    const oldStamp = "2026-07-28T19:00:00.000Z";
    await write("OLDCO.json", { ...ticker, quoteAsOf: oldStamp, staleCopy: { since: oldStamp, why: "fetch failed", keptAtIso: stamp } });
    await utimes(resolve(dir, "OLDCO.json"), new Date(start.getTime() - 86400000), new Date(start.getTime() - 86400000));
    const withStale = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST", "OLDCO"],
    });
    if (withStale.errors.some((message) => message.includes("OLDCO") || message.includes("grades.json covers"))) {
      throw new Error("self-test expected a kept stale copy to pass the per-ticker checks: " + renderReport(withStale));
    }
    if (!withStale.checks.some((message) => message.includes("kept their last-good page, marked stale: OLDCO"))) {
      throw new Error("self-test expected the kept stale copy to be reported");
    }
    if (!withStale.checks.some((message) => message === "grades.json coverage matches ticker files (1)")) {
      throw new Error("self-test expected the stale copy to stay out of the grades match");
    }
    await write("OLDCO.json", { ...ticker, quoteAsOf: "2026-07-20T19:00:00.000Z", staleCopy: { since: "2026-07-20T19:00:00.000Z", why: "fetch failed" } });
    const tooOld = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST", "OLDCO"],
    });
    if (!tooOld.errors.some((message) => message.includes("OLDCO.json: kept stale copy is older than"))) {
      throw new Error("self-test expected a stale copy past the limit to fail");
    }
    await write("OLDCO.json", { ...ticker, quoteAsOf: oldStamp });
    await utimes(resolve(dir, "OLDCO.json"), new Date(start.getTime() - 86400000), new Date(start.getTime() - 86400000));
    const unmarked = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST", "OLDCO"],
    });
    if (!unmarked.errors.some((message) => message.includes("OLDCO.json: file was not rewritten this run"))) {
      throw new Error("self-test expected an unmarked old ticker file to fail");
    }
    await rm(resolve(dir, "OLDCO.json"));

    await write("fundamentals-history/ROGUE.json", {
      symbol: "ROGUE",
      entries: [{ date: "2026-07-30", pe: 10 }],
    });
    const rogueFund = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!rogueFund.heldBack.includes("fundamentals-history/ROGUE.json")) {
      throw new Error("self-test expected an off-universe fundamentals history file to be held back");
    }
    if (rogueFund.errors.some((message) => message.includes("unclassified"))) {
      throw new Error("self-test expected an off-universe history file to leave the rest of the bake publishable");
    }
    await rm(resolve(dir, "fundamentals-history/ROGUE.json"));

    await write("fundamentals-history/TEST.json", { symbol: "TEST", entries: [] });
    const emptyFund = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!emptyFund.errors.some((message) => message.includes("fundamentals-history/TEST.json: fundamentals history is missing a dated snapshot"))) {
      throw new Error("self-test expected an empty fundamentals history to fail");
    }
    await write("fundamentals-history/TEST.json", {
      symbol: "TEST",
      entries: [{ date: "2026-07-30", pe: 20 }],
    });

    await write("leaps-picks.json", { builtAtIso: stamp, picks: [] });
    const withLeaps = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (withLeaps.errors.length) throw new Error(renderReport(withLeaps));
    if (!withLeaps.checks.some((message) => message.includes("leaps-picks.json: rewritten"))) {
      throw new Error("self-test expected an optional LEAPS payload to be classified when present");
    }
    await rm(resolve(dir, "leaps-picks.json"));
    const withoutLeaps = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (withoutLeaps.errors.length) throw new Error(renderReport(withoutLeaps));

    const priorRefreshTopPicks = process.env.REFRESH_TOP_PICKS;
    const priorRefreshSwingDesks = process.env.REFRESH_SWING_DESKS;
    process.env.REFRESH_TOP_PICKS = "0";
    process.env.REFRESH_SWING_DESKS = "0";
    await write("picks.json", { builtAtIso: "2026-07-29T15:30:00.000Z" });
    await write("picks-open.json", { builtAtIso: "2026-07-29T15:30:00.000Z", open: [] });
    await write("stock-picks.json", { builtAtIso: "2026-07-29T15:30:00.000Z" });
    await write("sector-rotation.json", { builtAtIso: "2026-07-29T15:30:00.000Z" });
    await write("leveraged-etfs.json", { builtAtIso: "2026-07-29T15:30:00.000Z" });
    const carryReport = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (priorRefreshTopPicks == null) delete process.env.REFRESH_TOP_PICKS;
    else process.env.REFRESH_TOP_PICKS = priorRefreshTopPicks;
    if (priorRefreshSwingDesks == null) delete process.env.REFRESH_SWING_DESKS;
    else process.env.REFRESH_SWING_DESKS = priorRefreshSwingDesks;
    if (carryReport.errors.length) throw new Error(renderReport(carryReport));
    await write("picks.json", { builtAtIso: stamp });
    await write("picks-open.json", { builtAtIso: stamp, open: [] });
    await write("stock-picks.json", { builtAtIso: stamp });
    await write("sector-rotation.json", { builtAtIso: stamp });
    await write("leveraged-etfs.json", { builtAtIso: stamp });

    await write("grades.json", {
      builtAtIso: stamp,
      grades: {
        TEST: {
          pillars: {
            technicals: {
              signals: [{ key: "chartPattern", score: 1, available: true, value: "Bull Flag" }],
            },
          },
        },
      },
    });
    const unsafeChart = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!unsafeChart.errors.some((message) => message.includes("retired chart-pattern signal"))) {
      throw new Error("self-test expected a retired chart-pattern grade signal to fail");
    }
    await write("grades.json", {
      builtAtIso: stamp,
      grades: {
        TEST: {
          pillars: {
            technicals: {
              signals: [{ key: "rsiMomentum", score: 0, available: true, value: "50" }],
            },
          },
        },
      },
    });
    for (const owner of ["unusual", "oi", "search-interest"]) {
      const ownerReport = await auditFreshness({
        owner,
        dataDir: dir,
        runStartedAt: start.toISOString(),
        now: new Date("2026-07-30T14:05:00.000Z"),
        expectedSymbols: ["TEST"],
      });
      if (ownerReport.errors.length) throw new Error(renderReport(ownerReport));
    }

    await write("oi-tracker.json", {
      scannedAt: stamp,
      summary: { tickerCount: 0, flaggedCount: 0, scanned: 12, failed: 0 },
      tickers: [],
    });
    await write("oi-history.json", { snapshots: [{ scannedAt: stamp, contracts: [] }] });
    const emptyOi = await auditFreshness({
      owner: "oi",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!emptyOi.errors.some((message) => message.includes("no surfaced tickers"))) {
      throw new Error("self-test expected an empty OI tracker to fail");
    }
    if (!emptyOi.errors.some((message) => message.includes("latest snapshot has no contracts"))) {
      throw new Error("self-test expected an empty OI history snapshot to fail");
    }

    await write("oi-tracker.json", {
      ...validOiTracker,
      summary: { ...validOiTracker.summary, scanned: 5 },
    });
    await write("oi-history.json", validOiHistory);
    const sparseOi = await auditFreshness({
      owner: "oi",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!sparseOi.errors.some((message) => message.includes("surfaced coverage"))) {
      throw new Error("self-test expected a systemically sparse OI tracker to fail");
    }
    await write("oi-tracker.json", validOiTracker);
    await write("oi-history.json", validOiHistory);

    const briefStart = new Date("2026-07-30T12:30:00.000Z");
    const briefStamp = "2026-07-30T12:32:00.000Z";
    await write("briefs.json", {
      builtAtIso: briefStamp,
      current: {
        kind: "morning",
        date: "2026-07-30",
        etHour: 8,
        generatedAtIso: briefStamp,
      },
    });
    await write("ai-usage.json", { updatedAt: briefStamp });
    const briefReport = await auditFreshness({
      owner: "brief",
      dataDir: dir,
      runStartedAt: briefStart.toISOString(),
      now: new Date("2026-07-30T12:35:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (briefReport.errors.length) throw new Error(renderReport(briefReport));
    await write("earnings-calls.json", {
      builtAtIso: briefStamp,
      updatedAt: briefStamp,
      universe: 1,
      covered: 0,
      calls: {},
    });
    const transcriptsReport = await auditFreshness({
      owner: "transcripts",
      dataDir: dir,
      runStartedAt: briefStart.toISOString(),
      now: new Date("2026-07-30T12:35:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (transcriptsReport.errors.length) throw new Error(renderReport(transcriptsReport));
    const overnightCall = (capturedAtIso, extra = {}) => ({
      builtAtIso: capturedAtIso,
      call: {
        date: "2026-07-30",
        capturedAtIso,
        tone: { label: "mixed", present: 4, buckets: [{}, {}, {}, {}, {}] },
        ...extra,
      },
    });
    const overnightStart = new Date("2026-07-30T13:15:00.000Z");
    const overnightOpts = { owner: "overnight", dataDir: dir, runStartedAt: overnightStart.toISOString(), now: new Date("2026-07-30T13:22:00.000Z"), expectedSymbols: ["TEST"] };
    await write("overnight-preopen.json", overnightCall("2026-07-30T13:20:00.000Z"));
    const overnightReport = await auditFreshness(overnightOpts);
    if (overnightReport.errors.length) throw new Error(renderReport(overnightReport));
    await write("overnight-preopen.json", overnightCall("2026-07-30T13:20:00.000Z", { forced: true }));
    if (!(await auditFreshness(overnightOpts)).errors.some((m) => m.includes("--force"))) {
      throw new Error("self-test expected a forced overnight call to fail");
    }
    await write("overnight-preopen.json", overnightCall("2026-07-30T13:20:00.000Z", { date: "2026-07-29" }));
    if (!(await auditFreshness(overnightOpts)).errors.some((m) => m.includes("not 2026-07-30"))) {
      throw new Error("self-test expected a prior-day overnight call to fail");
    }
    // The same owner's 19:00 ET run publishes the after-hours earnings read.
    const ahRead = (capturedAtIso, extra = {}) => {
      const latest = { date: "2026-07-30", capturedAtIso, session: "afterhours", reporters: [], priced: 0, pending: 0, indexes: [], ...extra };
      return { builtAtIso: capturedAtIso, latest, days: [latest] };
    };
    const ahStart = new Date("2026-07-30T23:00:00.000Z");
    const ahOpts = { owner: "overnight", dataDir: dir, runStartedAt: ahStart.toISOString(), now: new Date("2026-07-30T23:06:00.000Z"), expectedSymbols: ["TEST"] };
    await write("earnings-after-hours.json", ahRead("2026-07-30T23:04:00.000Z"));
    const ahReport = await auditFreshness(ahOpts);
    if (ahReport.errors.length) throw new Error(renderReport(ahReport));
    await write("earnings-after-hours.json", ahRead("2026-07-30T23:04:00.000Z", { forced: true }));
    if (!(await auditFreshness(ahOpts)).errors.some((m) => m.includes("--force"))) {
      throw new Error("self-test expected a forced after-hours read to fail");
    }
    await write("earnings-after-hours.json", ahRead("2026-07-30T19:30:00.000Z"));
    if (!(await auditFreshness(ahOpts)).errors.some((m) => m.includes("17:00-21:59"))) {
      throw new Error("self-test expected an after-hours read taken at 15:30 ET to fail");
    }
    const analystStart = new Date("2026-07-30T23:00:00.000Z");
    const analystOpts = { owner: "analyst", dataDir: dir, runStartedAt: analystStart.toISOString(), now: new Date("2026-07-30T23:20:00.000Z"), expectedSymbols: ["TEST"] };
    const analystFile = (atIso, date = "2026-07-30", status = "ok") => ({
      v: 1, builtAtIso: atIso, lastRun: { date, atIso, status, usd: 0.2, turns: 2 },
      notes: status === "ok" ? [{ date, headline: "h", findings: [] }] : [], runs: [],
    });
    await write("nightly-analyst.json", analystFile("2026-07-30T23:15:00.000Z"));
    const analystReport = await auditFreshness(analystOpts);
    if (analystReport.errors.length) throw new Error(renderReport(analystReport));
    await write("nightly-analyst.json", analystFile("2026-07-30T23:15:00.000Z", "2026-07-30", "failed"));
    if ((await auditFreshness(analystOpts)).errors.length) throw new Error("self-test expected a failed analyst run to stay publishable");
    await write("nightly-analyst.json", analystFile("2026-07-30T23:15:00.000Z", "2026-07-30", "off"));
    if ((await auditFreshness(analystOpts)).errors.length) throw new Error("self-test expected a switched-off analyst to stay publishable");
    await write("nightly-analyst.json", analystFile("2026-07-30T22:00:00.000Z"));
    if (!(await auditFreshness(analystOpts)).errors.some((m) => m.includes("predates this run"))) {
      throw new Error("self-test expected an analyst file from an earlier run to fail");
    }
    await write("nightly-analyst.json", analystFile("2026-07-30T23:15:00.000Z", "2026-07-29"));
    if (!(await auditFreshness(analystOpts)).errors.some((m) => m.includes("not 2026-07-30"))) {
      throw new Error("self-test expected a prior-day analyst run to fail");
    }
    await write("briefs.json", { builtAtIso: stamp });
    await write("ai-usage.json", {});

    const stale = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: "2026-07-30T15:00:00.000Z",
      now: new Date("2026-07-30T15:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!stale.errors.length) throw new Error("self-test expected stale fixture to fail");

    await write("oi-history.json", { snapshots: [{ scannedAt: "2026-07-30T13:00:00.000Z" }] });
    const staleOiHistory = await auditFreshness({
      owner: "oi",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!staleOiHistory.errors.some((message) => message.includes("oi-history.json latest snapshot"))) {
      throw new Error("self-test expected stale OI history to fail");
    }
    await write("oi-history.json", validOiHistory);

    await rm(resolve(dir, "briefs.json"));
    const missingRequired = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!missingRequired.errors.some((message) => message.startsWith("briefs.json:"))) {
      throw new Error("self-test expected a missing declared bake output to fail");
    }
    await write("briefs.json", {});

    await write("rogue-payload.json", { builtAtIso: stamp });
    const unclassified = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!unclassified.heldBack.includes("rogue-payload.json")) {
      throw new Error("self-test expected an unclassified bake-owned key to be held back");
    }
    if (unclassified.errors.some((message) => message.includes("unclassified"))) {
      throw new Error("self-test expected an unclassified extra file to leave the rest of the bake publishable");
    }
    const published = bakeKeysToPublish(
      ["grades.json", "AAPL.json", "fundamentals-history/AAPL.json", "rogue-payload.json", "transcripts/OLD.json"],
      unclassified.heldBack,
    );
    if (published.includes("rogue-payload.json") || !published.includes("grades.json") || !published.includes("AAPL.json")) {
      throw new Error("self-test expected held-back keys to stay out of the bake upload");
    }
    await rm(resolve(dir, "rogue-payload.json"));
    await write("transcripts/OLD.json", { builtAtIso: stamp });
    const retired = await auditFreshness({
      owner: "bake",
      dataDir: dir,
      runStartedAt: start.toISOString(),
      now: new Date("2026-07-30T14:05:00.000Z"),
      expectedSymbols: ["TEST"],
    });
    if (!retired.errors.some((message) => message.includes("transcripts/OLD.json: retired bake path"))) {
      throw new Error("self-test expected a retired transcripts path to fail the bake");
    }
    await rm(resolve(dir, "transcripts/OLD.json"));
    console.log("verify-data-freshness self-test passed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest) return selfTest();
  const report = await auditFreshness({
    owner: args.owner,
    dataDir: args.dataDir,
    runStartedAt: args.runStartedAt,
  });
  console.log(renderReport(report));
  await writeUploadHoldback(report);
  await writeStepSummary(report);
  if (process.env.GITHUB_ACTIONS) {
    for (const message of report.warnings) console.log(`::warning::${message}`);
    for (const message of report.errors) console.log(`::error::${message}`);
  }
  if (report.errors.length) process.exitCode = 1;
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
