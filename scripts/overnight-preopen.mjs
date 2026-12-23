// Pre-open overnight call (overnight review, 2026-10-26).
//
// Runs before the US open, in the 09:00 ET transcript dispatch of daily.yml
// (it usually reads at about 09:05 ET). Reads every
// overnight input from the prior US close to now, scores it with the shared
// scorer (lib/overnight-tone.mjs) and writes data/overnight-preopen.json. The
// next bake folds it into the saved, graded log (data/overnight-log.json).
// Free Yahoo data only; no AI calls.
//
// Usage: node scripts/overnight-preopen.mjs [--force] [--now=ISO]
//   --force  run outside the 08:00-09:29 ET weekday window (testing only; the
//            entry is marked forced and the bake never uses it as the day's call)

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { isStaleTickerCopy } from "../lib/stale-ticker-copy.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YahooFinance from "yahoo-finance2";
import { yahooClientWithBreaker } from "../lib/yahoo-session.mjs";
import { fetchOvernightSeries } from "../lib/overnight-fetch.mjs";
import { buildOvernightCall, etParts } from "../lib/overnight-inputs.mjs";
import { OVERNIGHT_PREOPEN_KEY, OVERNIGHT_LOG_KEY } from "../lib/overnight-log.mjs";
import { buildBriefExtendedHours } from "../lib/brief-extended-hours.mjs";
import { fetchBriefExtendedQuotes, TICKERS } from "./build.mjs";
import { fetchPerps } from "../lib/crowd/perps.mjs";
import { fetchKalshiPerps } from "../lib/crowd/kalshi-perps.mjs";
import { refClosesFromChains } from "../lib/crowd/index.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(__dirname, "..", "data");
export const PREOPEN_WINDOW_ET = { fromMin: 8 * 60, toMin: 9 * 60 + 30 };

export function inPreopenWindow(ms) {
  const p = etParts(ms);
  if (p.weekday === "Sat" || p.weekday === "Sun") return false;
  return p.minutes >= PREOPEN_WINDOW_ET.fromMin && p.minutes < PREOPEN_WINDOW_ET.toMin;
}

async function readJson(name) {
  try { return JSON.parse(await readFile(resolve(DATA_DIR, name), "utf8")); } catch { return null; }
}

async function readChains() {
  const out = {};
  let names = [];
  try { names = await readdir(DATA_DIR); } catch { return out; }
  for (const sym of TICKERS) {
    if (!names.includes(`${sym}.json`)) continue;
    const d = await readJson(`${sym}.json`);
    if (d && !isStaleTickerCopy(d)) out[sym] = d; // a kept stale copy is display only
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const nowArg = args.find((a) => a.startsWith("--now="));
  const nowMs = nowArg ? Date.parse(nowArg.slice(6)) : Date.now();
  if (!Number.isFinite(nowMs)) throw new Error("invalid --now");
  if (!force && !inPreopenWindow(nowMs)) {
    console.log(`overnight pre-open: ${new Date(nowMs).toISOString()} is outside 08:00-09:29 ET on a weekday; nothing written.`);
    return;
  }
  const callDate = etParts(nowMs).date;
  // Lockout breaker (lib/yahoo-session.mjs): pause, fresh session, one probe.
  const { client: yahooFinance } = yahooClientWithBreaker(new YahooFinance({
    suppressNotices: ["yahooSurvey"],
    validation: { logErrors: false },
    fetchOptions: { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36" } },
  }), { label: "Yahoo", pauseMs: 60_000 });
  const { series, failed } = await fetchOvernightSeries(yahooFinance, { nowMs, intradayDays: 6 });
  const calendar = await readJson("calendar.json");
  const log = await readJson(OVERNIGHT_LOG_KEY);
  // Pre-market movers and earnings around the bell across the covered names.
  let premarket = null;
  try {
    const chains = await readChains();
    const quotes = await fetchBriefExtendedQuotes(Object.keys(chains));
    const ext = buildBriefExtendedHours({ kind: "morning", quotes, chains, todayEt: callDate, asOfIso: new Date(nowMs).toISOString() });
    if (ext) premarket = { movers: ext.movers, earnings: ext.earnings.filter((e) => e.chPct != null).slice(0, 6) };
  } catch (err) {
    console.log(`    ⚠ pre-market movers skipped: ${String(err?.message || err).split("\n")[0]}`);
  }
  const call = buildOvernightCall({
    series, callDate, cutoffMs: nowMs, calendar, stats: log?.stats || null,
    capturedAtIso: new Date(nowMs).toISOString(), reconstructed: false, premarket,
  });
  if (!call) throw new Error("overnight pre-open: no prior US session in SPY history; nothing written");
  if (force && !inPreopenWindow(nowMs)) call.forced = true;
  call.fetchFailures = failed.length;
  // Where the 24/7 stock perps (Hyperliquid HIP-3, lib/crowd/perps.mjs) have
  // each covered name against its last US close before the bell. One public
  // read, no key; the bake copies it into crowd.json as `perps.preopen`.
  let perps = null;
  let kalshiPerps = null;
  let chainsForPerps = null;
  try {
    chainsForPerps = await readChains();
    const syms = Object.keys(chainsForPerps);
    const got = await fetchPerps({ prior: null, symbols: syms, refCloses: refClosesFromChains(chainsForPerps, syms), nowIso: new Date(nowMs).toISOString() });
    if (got?.ok) {
      perps = {
        asOf: got.asOf,
        covered: got.covered,
        bySymbol: Object.fromEntries(Object.entries(got.bySymbol).map(([sym, r]) => [sym, { markPx: r.markPx, refClose: r.refClose ?? null, vsRefClosePct: r.vsRefClosePct ?? null, fundingAnnualPct: r.fundingAnnualPct ?? null, oiUsd: r.oiUsd ?? null, dex: r.dex, isIndex: !!r.isIndex }])),
      };
    } else {
      console.log(`    ⚠ pre-open perps skipped: ${got?.error || "no data"}`);
    }
  } catch (err) {
    console.log(`    ⚠ pre-open perps skipped: ${String(err?.message || err).split("\n")[0]}`);
  }
  // The same 09:00 ET read for Kalshi's stock perps (lib/crowd/kalshi-perps.mjs,
  // two public reads, no key); the bake copies it into crowd.json as
  // `kalshiPerps.preopen`. CROWD_KALSHI_PERPS=0 skips it.
  if (chainsForPerps && !/^(?:0|false|off|no)$/i.test(String(process.env.CROWD_KALSHI_PERPS ?? "").trim())) {
    try {
      const syms = Object.keys(chainsForPerps);
      const got = await fetchKalshiPerps({ prior: null, symbols: syms, refCloses: refClosesFromChains(chainsForPerps, syms), nowIso: new Date(nowMs).toISOString() });
      if (got?.ok) {
        kalshiPerps = {
          asOf: got.asOf,
          covered: got.covered,
          bySymbol: Object.fromEntries(Object.entries(got.bySymbol).map(([sym, r]) => [sym, { markPx: r.markPx, refClose: r.refClose ?? null, vsRefClosePct: r.vsRefClosePct ?? null, fundingPct: r.fundingPct ?? null, oiUsd: r.oiUsd ?? null, ticker: r.ticker, isIndex: !!r.isIndex }])),
        };
      } else {
        console.log(`    ⚠ pre-open Kalshi perps skipped: ${got?.error || "no data"}`);
      }
    } catch (err) {
      console.log(`    ⚠ pre-open Kalshi perps skipped: ${String(err?.message || err).split("\n")[0]}`);
    }
  }
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(resolve(DATA_DIR, OVERNIGHT_PREOPEN_KEY), JSON.stringify({ builtAtIso: new Date().toISOString(), call, ...(perps ? { perps } : {}), ...(kalshiPerps ? { kalshiPerps } : {}) }), "utf8");
  const t = call.tone;
  console.log(`overnight pre-open ${callDate}: ${t.label} (score ${t.score}, ${t.present}/5 groups), gap call ${t.gap.call} ${t.gap.movePct ?? ""}%, session ${call.session.call}; ${t.excluded.length} stale input(s); ${call.events.length} event flag(s)`);
}

const isEntryPoint = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isEntryPoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
