// Server time in the last 30 days, from the meter's records
// (lib/cpu-meter.mjs), and a warning before the free plan runs out. Runs in
// the Update Checker job on GitHub, so it costs the site nothing.
//
// Vercel's free plan gives 4 hours of Fluid Active CPU per rolling 30 days
// and pauses the project at the limit. Vercel's usage page read 3 h 38 min on
// 2026-12-23, 9:40 PM ET; the site had been paused since Dec 17 and the
// number had fallen from 4 h over those six days, so old days do drop out.
// Those 218 minutes are spread over Nov 23 to Dec 16 below, rising from 3.6
// minutes a day (what dropped out per paused day), until they leave the
// window in mid January.
//
// This is an estimate: middleware and part of the runtime's own start are
// billed but not visible to a function, so measured time gets a fifth more
// (MARGIN), and a day with no record counts as UNMETERED_MIN.
import { CPU_METER_PREFIX } from "./cpu-meter.mjs";
import { etDay } from "./update-checker-alarm.mjs";

export const SERVER_TIME_VERSION = 1;
export const SERVER_TIME = Object.freeze({
  limitMin: 240, windowDays: 30, margin: 1.2, unmeteredMin: 4,
  // Warn when the pace of the last three full days reaches the limit within
  // this many days, when little is left, or when one day is far too heavy.
  aheadDays: 7, leftMin: 15, dayMin: 10, keepObjectDays: 7,
  baseline: Object.freeze({ from: "2026-11-24", days: 24, minutes: 218, firstDay: 3.6, readOn: "2026-12-24" }),
});
const DAY = 86400000;
const KEY_RE = /^_stonks\/cpu-meter\/v1\/(\d{4}-\d{2}-\d{2})\/[a-z0-9-]{3,40}\.json$/;
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const plus = (day, n) => dayOf(Date.parse(day + "T00:00:00Z") + n * DAY);
const between = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
const round1 = (n) => Math.round(n * 10) / 10;

// One day's objects added up. A broken object is skipped.
export function sumMeterDay(bodies) {
  const parts = Object.create(null); let ms = 0, starts = 0, requests = 0, previewMs = 0;
  for (const b of bodies) {
    if (!b || b.v !== 1 || !b.parts || typeof b.parts !== "object") continue;
    starts++;
    for (const [part, r] of Object.entries(b.parts)) {
      const n = Number(r?.[0]), t = Number(r?.[1]);
      if (!(n >= 0) || !(t >= 0)) continue;
      const row = parts[part] || (parts[part] = [0, 0]);
      row[0] += n; row[1] += t; requests += n; ms += t;
      if (b.env && b.env !== "production") previewMs += t;
    }
  }
  return { ms, starts, requests, previewMs, parts };
}

function baselineMin(day) {
  const b = SERVER_TIME.baseline, i = between(b.from, day);
  if (i < 0 || i >= b.days) return 0;
  const step = (b.minutes - b.days * b.firstDay) / (b.days * (b.days - 1) / 2);
  return b.firstDay + i * step;
}

export function serverTimeEstimate(days, nowIso) {
  const cfg = SERVER_TIME, today = dayOf(Date.parse(nowIso));
  const metered = Object.keys(days || {}).sort(), first = metered[0] || null;
  const minutesOn = (day, pace) => {
    if (day > today) return pace;
    const row = days?.[day], min = row ? row.ms / 60000 * cfg.margin : 0;
    if (day < cfg.baseline.readOn) return baselineMin(day);
    return !row || day === first ? Math.max(min, cfg.unmeteredMin) : min;
  };
  const full = [1, 2, 3].map((n) => plus(today, -n)).filter((d) => d >= cfg.baseline.readOn);
  const pace = full.length ? full.reduce((t, d) => t + minutesOn(d), 0) / full.length : cfg.unmeteredMin;
  // Looking ahead, today counts as a full day of at least that pace.
  const usedOn = (end) => { let t = 0; for (let i = 0; i < cfg.windowDays; i++) { const d = plus(end, -i), min = minutesOn(d, pace); t += d === today && end > today ? Math.max(min, pace) : min; } return t; };
  const used = usedOn(today);
  let reach = null;
  for (let k = 0; k <= cfg.aheadDays && reach == null; k++) if (usedOn(plus(today, k)) >= cfg.limitMin) reach = plus(today, k);
  const heavy = [today, plus(today, -1)].map((d) => ({ day: d, min: days?.[d] ? days[d].ms / 60000 * cfg.margin : 0 })).find((d) => d.min >= cfg.dayMin) || null;
  const left = Math.max(0, cfg.limitMin - used);
  const why = reach ? "reach" : left < cfg.leftMin ? "left" : heavy ? "heavy" : null;
  return { usedMin: round1(used), leftMin: round1(left), limitMin: cfg.limitMin, paceMin: round1(pace), todayMin: round1(minutesOn(today)), reach, heavy: heavy ? { day: heavy.day, min: round1(heavy.min) } : null, why, meteredSince: first };
}

const hm = (min) => { const m = Math.round(min), h = Math.floor(m / 60); return !h ? `${m} min` : m % 60 ? `${h} h ${m % 60} min` : `${h} h`; };
// What the meter itself recorded today, before any allowance: says at a glance
// whether its files reach the store.
export function measuredToday(st) {
  const row = st?.days?.[dayOf(Date.parse(st?.checkedAt || 0))];
  return row?.requests ? `Measured today (UTC): ${row.requests} calls on ${row.starts} server starts, ${round1(row.ms / 60000)} min.` : "The meter has no record for today (UTC) yet.";
}
export function serverTimeLine(st) {
  const e = st?.estimate; if (!e) return "";
  const base = `Server time: about ${hm(e.usedMin)} of the free ${hm(e.limitMin)} in the last 30 days, ${e.todayMin} min today, about ${e.paceMin} min a day (estimate).`;
  if (e.why === "reach") return `${base} At this pace the free time runs out around ${e.reach}, and Vercel would pause the site.`;
  if (e.why === "left") return `${base} Only about ${hm(e.leftMin)} is left before Vercel pauses the site.`;
  if (e.why === "heavy") return `${base} ${e.heavy.day} alone used ${e.heavy.min} min, far more than normal.`;
  return base;
}

// Reads the new objects, freezes older days and says whether this run should
// end red (once per ET day while there is something to warn about).
export async function collectServerTime({ store, previous = null, now }) {
  const was = previous?.version === SERVER_TIME_VERSION ? previous : null;
  const days = { ...(was?.days || {}) }, today = dayOf(Date.parse(now)), byDay = new Map(), old = [];
  for (const o of await store.rawList(CPU_METER_PREFIX)) {
    const day = KEY_RE.exec(o?.key || "")?.[1];
    if (!day || day > plus(today, 1)) continue;
    if (day < plus(today, -SERVER_TIME.keepObjectDays)) old.push(o.key);
    else if (day >= plus(today, -1) || !days[day]) byDay.set(day, [...(byDay.get(day) || []), o.key]);
  }
  for (const [day, keys] of byDay) {
    const bodies = [];
    for (let i = 0; i < keys.length; i += 16) bodies.push(...await Promise.all(keys.slice(i, i + 16).map(async (k) => { try { const b = await store.rawGet(k); return b ? JSON.parse(b.toString("utf8")) : null; } catch { return null; } })));
    days[day] = sumMeterDay(bodies);
  }
  for (const day of Object.keys(days)) if (day < plus(today, -(SERVER_TIME.windowDays + 1))) delete days[day];
  // The meter's own objects, once their day is added up and a week old.
  for (const key of old) if (days[KEY_RE.exec(key)[1]]) await store.rawDel(key).catch(() => {});
  const estimate = serverTimeEstimate(days, now), etToday = etDay(now);
  const fail = !!estimate.why && was?.lastAlertDay !== etToday;
  return { version: SERVER_TIME_VERSION, checkedAt: now, days, estimate, fail, lastAlertDay: fail ? etToday : was?.lastAlertDay || null, lastAlertAt: fail ? now : was?.lastAlertAt || null };
}

// What the Update Checker page shows: the estimate and today's largest parts.
export function serverTimeForPage(st) {
  if (st?.version !== SERVER_TIME_VERSION || !st.estimate) return null;
  const last = Object.keys(st.days || {}).sort().slice(-7), parts = Object.create(null);
  let ms = 0;
  for (const d of last) for (const [p, r] of Object.entries(st.days[d].parts || {})) { const row = parts[p] || (parts[p] = [0, 0]); row[0] += r[0]; row[1] += r[1]; ms += r[1]; }
  const top = Object.entries(parts).sort((a, b) => b[1][1] - a[1][1]).slice(0, 8).map(([part, r]) => ({ part, requests: r[0], min: round1(r[1] / 60000), share: ms ? Math.round(r[1] / ms * 100) : 0 }));
  return { ...st.estimate, line: serverTimeLine(st), checkedAt: st.checkedAt, days: last.length, parts: top };
}
