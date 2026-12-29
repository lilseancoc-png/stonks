#!/usr/bin/env node
// Owner Sports data job. Downloads free public game data and writes JSON
// records under `_stonks/sports/v1/` in the private store. Run daily by
// .github/workflows/sports-data.yml; never touches data/ or the repo.
//
//   node scripts/sports-ingest.mjs --sport=nfl              # needs R2_* env
//   node scripts/sports-ingest.mjs --sport=nba --dry-run    # fetch + check, write nothing
//   node scripts/sports-ingest.mjs --sport=mlb              # also soccer (2026-12-01)
//   node scripts/sports-ingest.mjs --sport=nfl --source-dir=DIR --dry-run
//       reads the provider files (same file names as the release URLs) from
//       DIR instead of the network (offline checks)
//
// Logs carry counts and status only; the workflow log is public.
import { readFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { LEAGUE_SOURCES } from '../lib/sports/leagues.mjs';
import { refreshNBATracking } from '../lib/sports/nba-tracking.mjs';
import { loadFeedHealth } from '../lib/sports/feed-health.mjs';
import { budgetFor } from '../lib/sports/propline-budget.mjs';
import { marketCheckOn } from '../lib/sports/soccer-market-check.mjs';

const MAX_BYTES = 80 * 1024 * 1024;
// nflverse's dated depth charts (2025 on) grow all season: 83 MB by
// 2026-12-02, about 0.2 MB a day. They get their own, higher ceiling.
const MAX_BYTES_DEPTH = 300 * 1024 * 1024;
export const maxBytesFor = (url) => (/\/depth_charts\//.test(url) ? MAX_BYTES_DEPTH : MAX_BYTES);
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
  if (!m) throw new Error('unknown argument ' + a);
  return [m[1], m[2] ?? true];
}));

// NBA.com's public box-score files (cdn.nba.com, the cross-check) refuse a
// request that does not look like its own site's page reading them, so those
// get a browser's headers with nba.com as the page; everything else keeps the
// plain research User-Agent.
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
export function headersFor(url) {
  const host = new URL(url).hostname;
  if (host === 'cdn.nba.com' || host.endsWith('.nba.com')) {
    return { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9', Referer: 'https://www.nba.com/', Origin: 'https://www.nba.com' };
  }
  return { 'User-Agent': 'stonks-sports-research (private, non-commercial)' };
}
export async function fetchText(url, { attempts = 3, fetchImpl = fetch } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchImpl(url, { redirect: 'follow', headers: headersFor(url), signal: AbortSignal.timeout(90000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${basename(new URL(url).pathname)}`);
      const len = Number(res.headers.get('content-length') || 0), ceiling = maxBytesFor(url);
      if (len > ceiling) throw new Error('download is larger than the size ceiling');
      const text = await res.text();
      if (text.length > ceiling) throw new Error('download is larger than the size ceiling');
      return text;
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
    }
  }
  throw lastErr;
}

function localFetcher(dir) {
  return async (url) => {
    const name = basename(new URL(url).pathname);
    try { return await readFile(resolve(dir, name), 'utf8'); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  };
}

async function main() {
  const sport = args.sport;
  const adapter = LEAGUE_SOURCES[sport];
  if (!adapter) throw new Error('--sport must be one of ' + Object.keys(LEAGUE_SOURCES).join(', '));
  const dryRun = args['dry-run'] === true;
  let store;
  if (dryRun) {
    // Dry runs never need credentials: reads come back empty, writes are refused.
    store = { rawGet: async () => null, rawPut: async () => { throw new Error('dry run must not write'); }, backend: 'dry-run' };
  } else {
    store = (await import('../lib/datastore.mjs')).store;
    await (await import('../lib/site-storage.mjs')).requireSportsStorage(store);
    if (store.backend !== 'r2') throw new Error('Sports records need the R2 store (set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET)');
    // The Owner Settings site switches that reach this job ("Sports line
    // history", "Sports stale-line flag", "Soccer closing-odds check", and
    // since 2026-12-11 "Sports probability ranges", since 2026-12-28 "Sports
    // closing prices" and "NFL low receiving-yards lines"): read
    // once; an env value already set wins; an unreadable file leaves them on.
    const SITE_KEYS = ['SPORTS_LINE_HISTORY', 'SPORTS_STALE_LINE', 'SPORTS_MARKET_CHECK', 'SPORTS_BOOK_STUDY', 'SPORTS_PM_FUTURES', 'SPORTS_BEST_BETS', 'SPORTS_DISTRIBUTIONS', 'SPORTS_PROPLINE_BUDGET', 'SPORTS_CLOSING_PRICES', 'SPORTS_LOW_LINE_SPREAD'];
    if (SITE_KEYS.some((k) => process.env[k] == null)) {
      try {
        const { runtimeEnvOverrides, OWNER_SETTINGS_KEY } = await import('../lib/owner-settings.mjs');
        const o = runtimeEnvOverrides(await store.get(OWNER_SETTINGS_KEY));
        for (const k of SITE_KEYS) if (process.env[k] == null && o[k]) process.env[k] = o[k];
      } catch { console.log('sports site switches: owner settings unreadable; on by default'); }
    }
  }
  const fetcher = args['source-dir'] ? localFetcher(String(args['source-dir'])) : (url) => fetchText(url);
  // Kalshi's game-winner and win-by markets (free public API); SPORTS_KALSHI=0
  // skips them. Never read from an offline source directory.
  const kalshi = process.env.SPORTS_KALSHI !== '0' && !args['source-dir'];
  const marketCheck = marketCheckOn(process.env) && !args['source-dir'];
  const result = await ingestLeague({ adapter, store, fetchText: fetcher, log: (m) => console.log(m), dryRun, kalshi, marketCheck });
  if (sport === 'nba' && !args['source-dir'] && !dryRun) {
    try {
      // PropLine request budget (2026-12-22): one request per new final game,
      // so a short day reads 12 games at most from `low` and none at `stop`
      // (the rest wait for the next run; the record keeps what it has).
      const budget = budgetFor(await loadFeedHealth(store).catch(() => null), 'nba');
      const cap = budget.level === 'stop' ? 0 : budget.level === 'low' ? 12 : null;
      if (cap === 0) console.log(`NBA player tracking: skipped, PropLine budget ${budget.level} (key ${budget.used}/${budget.limit} today)`);
      else {
        const tracking = await refreshNBATracking({ store, apiKey: process.env.PROPLINE_API_KEY, ...(cap != null ? { limit: cap } : {}) });
        console.log('NBA player tracking:', JSON.stringify(tracking) + (cap != null ? ` (PropLine budget ${budget.level}: ${cap} games at most)` : ''));
      }
    } catch (err) {
      console.log('::warning::NBA player tracking refresh unavailable' + (Number.isInteger(err?.status) ? ' (HTTP ' + err.status + ')' : ''));
    }
  }
  // Saved Pick Builder entries the payout log does not hold yet (2026-12-04).
  if (!dryRun && sport === 'nba') {
    try {
      const { backfillPayoutLog } = await import('../lib/sports/journal.mjs');
      const { sportsKey, readSportsJson } = await import('../lib/sports/store.mjs');
      const load = (kind, opts) => readSportsJson(store, sportsKey(kind, opts));
      console.log('payout log from saved entries:', JSON.stringify(await backfillPayoutLog({ store, load })));
    } catch (err) { console.log('payout log backfill skipped: ' + String(err?.message || err).split('\n')[0]); }
  }
  // Kalshi and Polymarket US futures (2026-12-10, lib/sports/venue-futures.mjs):
  // champion, conference, division, awards, playoffs and win totals, read
  // once a run from the free public APIs; never from an offline directory.
  if (!args['source-dir']) {
    try {
      const { readVenueFutures, venueFuturesLine, venueFuturesOn } = await import('../lib/sports/venue-futures.mjs');
      if (venueFuturesOn()) {
        const { sportsKey, readSportsJson, writeSportsJson } = await import('../lib/sports/store.mjs');
        const { fetchJson } = await import('../lib/sports/prop-sources.mjs');
        const prior = await readSportsJson(store, sportsKey('venue-futures', { sport })).catch(() => null);
        const teams = sport === 'soccer' ? (await readSportsJson(store, sportsKey('players', { sport })).catch(() => null))?.teams || null : null;
        const rec = await readVenueFutures({ sport, teams, prior, fetchJson: (url) => fetchJson(url, {}, fetch, 24 * 1024 * 1024) });
        console.log(venueFuturesLine(rec));
        if (rec.state === 'ok' && !dryRun) await writeSportsJson(store, sportsKey('venue-futures', { sport }), { schema_version: 1, ...rec });
      } else console.log('prediction-market futures off');
    } catch (err) { console.log('prediction-market futures skipped: ' + String(err?.message || err).split('\n')[0].slice(0, 120)); }
  }
  for (const w of result.writes) console.log(`${dryRun ? 'would write' : 'wrote'} ${w.key.replace(/^_stonks\/sports\/v1\//, '')} (${Math.round(w.bytes / 1024)} KB)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('sports ingest failed:', err?.message || err);
    process.exit(1);
  });
}
