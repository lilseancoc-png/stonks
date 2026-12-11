#!/usr/bin/env node
// Alpaca history collector for the bench (2026-12-10). Mac only: no workflow
// runs it and the bake never imports it. Free plan, no AI. See docs/alpaca.md.
//
//   node scripts/alpaca-history.mjs stocks  --out DIR [--symbols AAPL,MSFT] [--from 2016-01] [--to YYYY-MM] [--session regular|all] [--max-calls N]
//   node scripts/alpaca-history.mjs options --out DIR [--records DIR] [--max-calls N]
//   node scripts/alpaca-history.mjs status  --out DIR
//
// The key: ALPACA_API_KEY (the key ID and secret as name=value lines, the
// same text as the GitHub secret), or ALPACA_KEY_ID + ALPACA_SECRET_KEY, in
// the environment or in ~/.mingstreet/alpaca.env. Nothing prints a key.
// `stocks` reads one-minute full-market bars (raw prices) for the covered
// stocks, a month per file; `options` reads daily bars of every contract a
// Top Picks or engine record trade held (records from --records, default
// ~/Mingstreet-archive/site/current, the Mac copy's current site files).
// Both stop and pick up where they left off; run them again to resume.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { createAlpacaClient, alpacaCredentials, splitAlpacaSecret } from "../lib/alpaca/client.mjs";
import { HISTORY_VERSION, STOCK_BARS_START, monthList, monthWindow, inRegularSession, stockBarRow, recordContracts, optionBarRow, contractDone, batches } from "../lib/alpaca/history.mjs";
import { writeRows } from "../lib/option-history/index.mjs";
import { researchUniverse } from "../lib/site-catalog/universe.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, dflt = null) => { const i = args.indexOf(`--${name}`); return i > 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : dflt; };
const home = (p) => (p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

function fail(msg) { console.error(`alpaca-history: ${msg}`); process.exit(1); }

if (!["stocks", "options", "status"].includes(cmd)) fail("usage: alpaca-history.mjs stocks|options|status --out DIR (see the file header)");
const out = path.resolve(home(opt("out") || ""));
if (!opt("out")) fail("--out DIR is required (a folder outside this repo, e.g. an external drive)");
const rel = path.relative(REPO, out);
if (!rel.startsWith("..") && !path.isAbsolute(rel)) fail("--out must be outside this git checkout: Alpaca's data is for personal use and is never committed");

// The key from the environment, else ~/.mingstreet/alpaca.env.
function loadEnv() {
  const env = { ...process.env };
  if (alpacaCredentials(env)) return env;
  const file = path.join(os.homedir(), ".mingstreet", "alpaca.env");
  if (!fs.existsSync(file)) return env;
  const text = fs.readFileSync(file, "utf8");
  const split = splitAlpacaSecret(text);
  if (split) { env.ALPACA_KEY_ID = split.keyId; env.ALPACA_SECRET_KEY = split.secret; }
  return env;
}

const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return dflt; } };
function writeJsonAtomic(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
  fs.renameSync(tmp, f);
}
function writeGzLines(f, rows) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, zlib.gzipSync(rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "")));
  fs.renameSync(tmp, f);
}

const stocksDir = path.join(out, "stocks-1min");
const optionsDir = path.join(out, "options-daily");
const stocksManifestFile = path.join(stocksDir, "manifest.json");
const optionsManifestFile = path.join(optionsDir, "manifest.json");

if (cmd === "status") {
  const sm = readJson(stocksManifestFile, null), om = readJson(optionsManifestFile, null);
  if (sm) {
    const syms = Object.entries(sm.symbols || {});
    const months = syms.reduce((s, [, v]) => s + Object.values(v.months || {}).filter((m) => m.complete).length, 0);
    const bars = syms.reduce((s, [, v]) => s + Object.values(v.months || {}).reduce((a, m) => a + (m.bars || 0), 0), 0);
    console.log(`stocks: ${syms.length} stocks, ${months} finished months, ${bars.toLocaleString("en-US")} bars, session ${sm.session}, updated ${sm.updatedAt}`);
  } else console.log("stocks: nothing collected yet");
  if (om) {
    const cs = Object.values(om.contracts || {});
    console.log(`options: ${cs.length} contracts, ${cs.filter((c) => c.done).length} read through expiry, ${cs.reduce((s, c) => s + (c.bars || 0), 0)} daily bars, updated ${om.updatedAt}`);
  } else console.log("options: nothing collected yet");
  process.exit(0);
}

const env = loadEnv();
const maxCalls = Math.max(1, Number(opt("max-calls", "20000")) || 20000);
const client = createAlpacaClient({ env, maxCalls, timeoutMs: 30000 });
if (!client.ok) fail("no Alpaca key: set ALPACA_API_KEY (or ALPACA_KEY_ID + ALPACA_SECRET_KEY), or write it to ~/.mingstreet/alpaca.env");
let stopping = false;
process.on("SIGINT", () => { stopping = true; console.log("\nstopping after this request; run again to resume"); });

async function pages(pathname, params, take) {
  let token = null, n = 0;
  do {
    const r = await client.data(pathname, { ...params, ...(token ? { page_token: token } : {}) });
    if (r.error) return { error: r.error, pages: n };
    take(r.body || {});
    token = r.body?.next_page_token || null;
    n += 1;
  } while (token && !stopping);
  return { error: stopping && token ? "stopped" : null, pages: n };
}

if (cmd === "stocks") {
  const session = opt("session", "regular") === "all" ? "all" : "regular";
  const symbols = (opt("symbols") ? opt("symbols").split(",") : researchUniverse).map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z][A-Z0-9.]{0,9}$/.test(s));
  const nowMs = Date.now();
  const to = opt("to", new Date(nowMs).toISOString().slice(0, 7));
  const months = monthList(opt("from", STOCK_BARS_START), to);
  const manifest = readJson(stocksManifestFile, null) || { version: HISTORY_VERSION, source: "Alpaca SIP (full market), raw prices", session, symbols: {} };
  if (manifest.session !== session) fail(`this folder holds ${manifest.session}-session bars; use another --out for --session ${session}`);
  let calls0 = client.stats.calls, wrote = 0, skipped = 0;
  console.log(`stocks: ${symbols.length} stocks x ${months.length} months, ${session} session -> ${stocksDir}`);
  outer: for (const month of months) {
    const win = monthWindow(month, nowMs);
    if (win.empty) continue;
    for (const sym of symbols) {
      if (stopping) break outer;
      const entry = manifest.symbols[sym]?.months?.[month];
      if (entry?.complete) { skipped += 1; continue; }
      const rows = [];
      const r = await pages("/v2/stocks/bars", { symbols: sym, timeframe: "1Min", start: win.start, end: win.end, feed: "sip", adjustment: "raw", limit: 10000, sort: "asc" }, (body) => {
        for (const b of body.bars?.[sym] || []) {
          const row = stockBarRow(b);
          if (row && (session === "all" || inRegularSession(row.t))) rows.push(row);
        }
      });
      if (r.error) {
        console.log(`${sym} ${month}: stopped (${/budget/.test(r.error) ? "call budget used" : r.error === "stopped" ? "stopped" : "request failed"})`);
        if (/budget/.test(r.error) || r.error === "stopped") break outer;
        continue;
      }
      writeGzLines(path.join(stocksDir, sym, `${month}.jsonl.gz`), rows);
      manifest.symbols[sym] = manifest.symbols[sym] || { months: {} };
      manifest.symbols[sym].months[month] = { bars: rows.length, complete: win.complete, at: new Date().toISOString() };
      wrote += 1;
      if (wrote % 25 === 0) { manifest.updatedAt = new Date().toISOString(); writeJsonAtomic(stocksManifestFile, manifest); console.log(`  ${month} ... ${wrote} files, ${client.stats.calls - calls0} calls`); }
    }
  }
  manifest.updatedAt = new Date().toISOString();
  writeJsonAtomic(stocksManifestFile, manifest);
  console.log(`stocks: wrote ${wrote} month files, ${skipped} already finished, ${client.stats.calls - calls0} calls${client.stats.rateLimited ? `, ${client.stats.rateLimited} rate-limit waits` : ""}`);
}

if (cmd === "options") {
  const recDir = path.resolve(home(opt("records", "~/Mingstreet-archive/site/current")));
  const records = ["picks-accuracy.json", "engines-record.json"].map((f) => readJson(path.join(recDir, f), null)).filter(Boolean);
  if (!records.length) fail(`no picks-accuracy.json or engines-record.json in ${recDir} (pass --records DIR)`);
  const contracts = recordContracts(records);
  const manifest = readJson(optionsManifestFile, null) || { version: HISTORY_VERSION, source: "Alpaca option daily bars (no quotes)", contracts: {} };
  const todo = contracts.filter((c) => !contractDone(c, manifest.contracts[c.occ]));
  console.log(`options: ${contracts.length} contracts in the records, ${todo.length} to read -> ${optionsDir}`);
  const calls0 = client.stats.calls;
  let bars = 0;
  for (const batch of batches(todo, 40)) {
    if (stopping) break;
    const from = batch.reduce((a, c) => (c.from < a ? c.from : a), batch[0].from);
    const to = batch.reduce((a, c) => (c.to > a ? c.to : a), batch[0].to);
    const byOcc = new Map(batch.map((c) => [c.occ, c]));
    const rows = [];
    const r = await pages("/v1beta1/options/bars", { symbols: batch.map((c) => c.occ).join(","), timeframe: "1Day", start: from, end: to, limit: 10000, sort: "asc" }, (body) => {
      for (const [occ, list] of Object.entries(body.bars || {})) {
        const c = byOcc.get(occ);
        if (!c) continue;
        for (const b of list || []) { const row = optionBarRow(c, b); if (row && row.date >= c.from && row.date <= c.to) rows.push(row); }
      }
    });
    if (r.error) { console.log(`options: a batch stopped (${/budget/.test(r.error) ? "call budget used" : r.error === "stopped" ? "stopped" : "request failed"})`); if (/budget/.test(r.error) || r.error === "stopped") break; continue; }
    writeRows(optionsDir, rows);
    bars += rows.length;
    const at = new Date().toISOString();
    for (const c of batch) {
      const n = rows.filter((x) => x.symbol === c.occ).length;
      manifest.contracts[c.occ] = { underlying: c.underlying, expiry: c.expiry, through: c.to, bars: n, done: c.to >= c.expiry, at };
    }
    manifest.updatedAt = at;
    writeJsonAtomic(optionsManifestFile, manifest);
  }
  console.log(`options: ${bars} daily bars written, ${client.stats.calls - calls0} calls`);
}
