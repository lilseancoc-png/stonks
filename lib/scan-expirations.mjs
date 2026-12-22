// Which option expirations the open-interest and unusual-flow scanners read,
// and which ones the gamma read adds (2026-12-22).
//
// Both scanners used to take the first two expirations on the list, meaning
// "this Friday and next Friday". Since the Monday and Wednesday expirations
// that began in January 2026 (and the daily ones on the big ETFs), the first
// two are often thin dailies: on Dec 11, 2026 NVDA's were Dec 14 and Dec 16
// with 277,582 contracts open, while the Dec 18 monthly held 2,186,578. The
// scan expirations are now chosen by date:
//   1. the next two week-end expirations (the last one listed in its week:
//      Friday, or Thursday when Friday is a holiday), and
//   2. the next standard monthly (the week of the month's third Friday) when
//      it is not one of those two and is at most MONTHLY_MAX_DAYS away.
// A stock with Friday expirations only keeps the same two as before, plus
// the monthly. Pure; no network.
//
// The browser gamma read (computeGex in scripts/render/app-js.mjs) carries a
// copy of the monthly rule: change both together.
import { expiryCloseEpochSec } from "./greeks.mjs";

const DAY_MS = 24 * 3600 * 1000;
export const SCAN_WEEK_ENDS = 2;
export const MONTHLY_MAX_DAYS = 45;

// Epoch ms at 00:00 UTC of an expiration given as a Date, epoch seconds or
// ISO text (Yahoo dates its expirations at 00:00 UTC). NaN when unreadable.
function dayMs(exp) {
  const ms = exp instanceof Date ? exp.getTime() : typeof exp === "number" ? exp * 1000 : Date.parse(exp);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / DAY_MS) * DAY_MS : NaN;
}
const fridayOf = (ms) => ms + (5 - new Date(ms).getUTCDay()) * DAY_MS;

// True for an expiration in the week of its month's third Friday. The caller
// must also know it is the last expiration of that week (weekEnds).
export function inMonthlyWeek(exp) {
  const ms = dayMs(exp);
  if (!Number.isFinite(ms)) return false;
  const friday = new Date(fridayOf(ms)).getUTCDate();
  return friday >= 15 && friday <= 21;
}

// The last listed expiration of each week, oldest first.
export function weekEnds(exps) {
  const byWeek = new Map();
  for (const exp of exps || []) {
    const ms = dayMs(exp);
    if (!Number.isFinite(ms)) continue;
    const week = fridayOf(ms), cur = byWeek.get(week);
    if (!cur || dayMs(cur) < ms) byWeek.set(week, exp);
  }
  return [...byWeek.values()].sort((a, b) => dayMs(a) - dayMs(b));
}

// The first standard monthly among `exps` within MONTHLY_MAX_DAYS, or null.
export function nextMonthly(exps, nowMs = Date.now()) {
  return weekEnds(exps).find((exp) => inMonthlyWeek(exp) && dayMs(exp) - nowMs <= MONTHLY_MAX_DAYS * DAY_MS) ?? null;
}

// Expirations that have not settled yet (16:00 New York time on their day).
export function liveExpirations(exps, nowMs = Date.now()) {
  return (exps || []).filter((exp) => {
    const ms = dayMs(exp);
    return Number.isFinite(ms) && expiryCloseEpochSec(ms / 1000) * 1000 > nowMs;
  });
}

// The scanners' expirations, oldest first, from the list Yahoo returns.
export function pickScanExpirations(exps, nowMs = Date.now()) {
  const live = liveExpirations(exps, nowMs);
  const picks = weekEnds(live).slice(0, SCAN_WEEK_ENDS);
  const monthly = nextMonthly(live, nowMs);
  if (monthly && !picks.includes(monthly)) picks.push(monthly);
  return picks.sort((a, b) => dayMs(a) - dayMs(b));
}
