// Run the daily Webull data runner on this machine instead of through the
// Vercel action (2026-12-22, data collection review item 7).
//
// The saver used to run only inside /api/auth/webull-data, so when the Vercel
// site was paused (HTTP 402 from 2026-12-17) every day's option snapshots and
// expiry bars were lost. With the Webull paper keys set as GitHub Actions
// secrets, scripts/webull-data-trigger.mjs runs the same runner
// (lib/webull-data/runner.mjs) on the GitHub runner, under the same store
// lease, with the same switches (Vercel-style env plus the Owner Settings
// "Live site" switches saved in owner-settings.json).
//
// Webull has not been tested from GitHub's runner addresses, so one cheap
// stock-snapshot call goes first. If Webull refuses it (sign-in, permission or
// network), nothing in the day's state is touched and the trigger falls back
// to the Vercel pings. A run whose every call fails also hands over to Vercel.
// Read-only: the client's data calls refuse any trading or account path.
// Logs carry counts and fixed labels only.

import { STOCK_SNAPSHOT_PATH } from "./options.mjs";

const OFF = new Set(["0", "off", "false", "no"]);
export const envOn = (v) => !OFF.has(String(v ?? "").trim().toLowerCase());
const trimEnv = (env, k) => String(env?.[k] ?? "").trim();

// "auto" (default): local when the keys are here, Vercel when not or when
// Webull refuses this machine. "github": local only. "vercel": the old pings.
export function runnerMode(env = process.env) {
  const v = trimEnv(env, "WEBULL_DATA_RUNNER").toLowerCase();
  return v === "github" || v === "vercel" ? v : "auto";
}

export function localKeys(env = process.env) {
  const appKey = trimEnv(env, "WEBULL_APP_KEY"), appSecret = trimEnv(env, "WEBULL_APP_SECRET");
  if (!appKey || !appSecret) return null;
  return { appKey, appSecret, accessToken: trimEnv(env, "WEBULL_ACCESS_TOKEN") || null };
}

export function hasStoreEnv(env = process.env) {
  return ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"].every((k) => trimEnv(env, k));
}

// The same switches the Vercel action reads: each job's own key plus the
// master and option-saver keys, on unless the env or the saved Owner Settings
// "Live site" switch turns it off.
export function runnerSwitches(jobs, env = process.env, overrides = {}) {
  const read = (k) => envOn(Object.prototype.hasOwnProperty.call(overrides, k) ? overrides[k] : env[k]);
  const switches = { WEBULL_DATA: read("WEBULL_DATA"), WEBULL_OPTION_SAVER: read("WEBULL_OPTION_SAVER") };
  for (const j of jobs || []) if (!(j.switchKey in switches)) switches[j.switchKey] = read(j.switchKey);
  return switches;
}

export function runnerOptions(env = process.env, backfill = "") {
  return {
    maxContracts: trimEnv(env, "WEBULL_OPTION_MAX_CONTRACTS"), strikeBand: trimEnv(env, "WEBULL_OPTION_STRIKE_BAND"),
    minDte: trimEnv(env, "WEBULL_OPTION_MIN_DTE"), maxDte: trimEnv(env, "WEBULL_OPTION_MAX_DTE"),
    backfill: ["0", "1"].includes(String(backfill)) ? String(backfill) : "",
  };
}

// Whether an error means Webull will not serve this machine at all (as
// opposed to one bad symbol): sign-in, permission, IP and network failures.
export function refusedError(err) {
  if (!err) return false;
  if (err.code === "NETWORK" || err.code === "NO_CREDENTIALS") return true;
  const s = Number(err.status);
  if (s === 401 || s === 403 || s === 407 || s === 451) return true;
  return /(^|[^a-z])ip([^a-z]|$)|whitelist|allow_?list|forbidden|unauthori[sz]ed|signature/i.test(String(err.code || ""));
}

// One stock-snapshot call before the runner touches the day's state.
export async function probeWebull(client) {
  try {
    await client.get(STOCK_SNAPSHOT_PATH, { category: "US_STOCK", symbols: "AAPL" });
    return { ok: true };
  } catch (err) {
    return { ok: false, refused: refusedError(err), status: Number.isFinite(Number(err?.status)) ? Number(err.status) : null, code: err?.code ? String(err.code).slice(0, 40) : null };
  }
}

// Loop the runner until the day is done, the deadline passes or Webull stops
// answering. Returns { done, steps, failures, last, handOver }: handOver is a
// short reason when the Vercel path should take the rest.
export async function runLocalLoop({ runStep, deadline, nowFn = Date.now, sleep, log = () => {}, fmtCounts = () => "" }) {
  let steps = 0, failures = 0, last = null, done = false, handOver = null, worked = 0;
  while (nowFn() < deadline) {
    steps++;
    let out;
    try {
      out = await runStep();
    } catch (err) {
      failures++;
      log(`Webull data (GitHub runner): step ${steps} failed (${err?.name || "error"}${err?.code ? `, ${String(err.code).slice(0, 40)}` : ""}${err?.status ? `, status ${err.status}` : ""}).`);
      if (refusedError(err) && worked === 0) { handOver = "Webull refused the GitHub runner"; break; }
      if (failures >= 5) break;
      await sleep(15000);
      continue;
    }
    if (out?.busy) { await sleep(Math.max(2000, Math.min(60000, Number(out.retryAfterMs) || 15000))); continue; }
    const body = out?.result;
    if (body?.ran === false) { log(`Webull data (GitHub runner): not run (${String(body.reason || "unknown").slice(0, 60)}).`); done = body.more !== true; if (done) break; await sleep(15000); continue; }
    failures = 0;
    last = body;
    const calls = Number(body?.counts?.calls) || 0, errors = Number(body?.counts?.errors) || 0;
    if (calls - errors > 0) worked += calls - errors;
    // Every call failing before any worked: Webull is not serving this machine.
    if (worked === 0 && calls >= 5 && errors >= calls) { handOver = "every Webull call failed on the GitHub runner"; break; }
    if (steps % 5 === 1) log(`Webull data (GitHub runner): step ${steps}, ${body?.date || "?"} ${body?.phase || ""}: ${fmtCounts(body?.counts)}.`);
    if (body?.more === false) { done = true; break; }
    await sleep(Math.max(1000, Math.min(60000, Number(body?.waitMs) || 1000)));
  }
  return { done, steps, failures, last, handOver };
}
