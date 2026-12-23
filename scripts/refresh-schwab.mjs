// scripts/refresh-schwab.mjs — the daily Schwab market data read (2026-12-13,
// lib/schwab.mjs, docs/schwab.md).
//
// Runs in daily.yml just before "Build site", in its own step: it is the only
// bake step that holds both the private store's keys (to read the encrypted
// Schwab sign-in) and the Schwab app keys. It writes data/schwab.json (Owner
// only): real-time quotes for every covered name, the biggest movers of the
// S&P 500, Nasdaq and Dow, and today's market hours. build.mjs reads the file
// back, marks it stale if this step did not run, and keeps it with the bake.
//
// Market data only: no account, no order. The log is public: it prints
// counts and the sign-in's state, never a key, a token or a price.
// Always exits 0 (a Schwab problem must never stop the build).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  SCHWAB_FILE_KEY, parseSchwabCredentials, schwabEnabled, schwabOffPayload, loadSchwabToken, saveSchwabToken,
  createSchwabClient, refreshSchwabMarket,
} from "../lib/schwab.mjs";
import { researchUniverse } from "../lib/site-catalog/universe.mjs";

// This workflow run (GitHub Actions), or null off Actions.
export const schwabRunId = (env = process.env) => (env.GITHUB_RUN_ID ? `${env.GITHUB_RUN_ID}.${env.GITHUB_RUN_ATTEMPT || "1"}` : null);

const DATA_DIR = resolve(process.env.DATA_DIR || "data");
const out = resolve(DATA_DIR, SCHWAB_FILE_KEY);

async function readPrior() {
  try { return JSON.parse(await readFile(out, "utf8")); } catch { return null; }
}
async function write(payload) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(out, JSON.stringify(payload), "utf8");
}

export async function runSchwabRead({ env = process.env, store = null, fetchImpl, nowMs = Date.now(), symbols = researchUniverse, log = console.log, prior = undefined, paceMs } = {}) {
  const before = prior === undefined ? await readPrior() : prior;
  if (!schwabEnabled(env)) { log("[schwab] off (SCHWAB=0)"); return schwabOffPayload(nowMs, "off"); }
  const creds = parseSchwabCredentials(env);
  if (!creds) { log("[schwab] no app key set; skipped"); return schwabOffPayload(nowMs, "no app key"); }
  let s = store;
  if (!s) {
    try { s = (await import("../lib/datastore.mjs")).store; }
    catch { log("[schwab] private store not reachable; prior file kept"); return before; }
  }
  let tok;
  try { tok = await loadSchwabToken({ store: s, creds, nowMs }); }
  catch { log("[schwab] sign-in record not readable; prior file kept"); return before; }
  const st = tok.status;
  if (st.state === "expiring") log(`[schwab] sign-in runs out in ${st.hoursLeft} hours; sign in again at /api/auth/schwab-login`);
  if (!tok.refreshToken) log(`[schwab] not signed in (${st.state}); quotes carried, nothing read`);
  const client = tok.refreshToken
    ? createSchwabClient({
      creds, refreshToken: tok.refreshToken, env, maxCalls: 30, ...(fetchImpl ? { fetchImpl } : {}), ...(paceMs != null ? { paceMs } : {}),
      // Schwab normally returns the same refresh token; keep a new one if it
      // does not, without moving the 7-day end.
      // Only over the same sign-in: never over a newer one or after a forget.
      // A rotation needs the stored sign-in's issuedAt; without it nothing is written.
      // A date that does not parse counts as missing (audit round 3).
      onRotate: (next) => Number.isFinite(Date.parse(tok.record?.issuedAt || "")) && saveSchwabToken({ store: s, creds, refreshToken: next, issuedAtMs: Date.parse(tok.record.issuedAt), refreshExpiresAtMs: Date.parse(tok.record.refreshExpiresAt) || null, onlyIfIssuedAt: tok.record.issuedAt, by: typeof tok.record.by === "string" ? tok.record.by : null }),
    })
    : null;
  const res = await refreshSchwabMarket({ symbols, prior: before && !before.off ? before : null, client, status: st, nowMs });
  // Which workflow run wrote the file: build.mjs keeps it fresh only for its
  // own run (a file from an earlier run is marked stale).
  const runId = schwabRunId(env);
  if (runId) res.payload.runId = runId;
  log(`[schwab] ${res.stats.fresh}/${res.stats.of} quotes read, ${res.stats.carried} carried; movers for ${Object.keys(res.payload.movers || {}).filter((k) => k !== "asOf").length} index(es); ${res.stats.calls} call(s)${res.payload.error ? `; ${res.payload.error}` : ""}`);
  if (client?.stats?.errors?.length) log(`[schwab] first error: ${client.stats.errors[0]}`);
  return res.payload;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const payload = await runSchwabRead();
    if (payload) await write(payload);
  } catch (err) {
    console.warn(`[schwab] skipped (${err?.code || "error"}); prior file kept`);
  }
}
