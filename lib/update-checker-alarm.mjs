// Site-down alarm for the Update Checker (2026-12-22).
//
// Why: Vercel paused mingstreet.app on 2026-12-17 (every path answered
// HTTP 402 DEPLOYMENT_DISABLED) and nothing told anyone for days. The hourly
// probe saw it, but it only wrote "down" into the stored report, which is
// read through the site that was down, and the Update checker job stayed
// green. This rule turns the probe result into a red Update checker run,
// which is what makes GitHub send a failure email.
//
// Rules (pure, no fetch, no AI):
// - only a run that asked the site (the :17 run, or any run once the last
//   answers are an hour old) moves the alarm; the other runs carry it forward
//   and never fail on it;
// - the site counts as down when any probe row is "down" (HTTP 402 or 500+,
//   or a JSON / page probe that did not answer 200);
// - the home page is asked every hour and the functions every three; a
//   function row that failed is asked again at the next hourly check;
// - two probe runs in a row must see it down, SITE_ALARM_GAP_MS or more
//   apart (about an hour), so one blip does not send an email;
// - while it stays down the job fails at most once per US Eastern day, so
//   a long pause sends one email a day, not one an hour;
// - probes that got no answer at all (the runner's own network) leave the
//   alarm where it was.
import { downEndpoints } from "./update-checker-endpoints.mjs";

export const SITE_ALARM_VERSION = 1;
export const SITE_ALARM_RUNS = 2;
// A second look sooner than this after the last counted one adds nothing to
// the count: a late run can ask minutes before the :17 run does.
export const SITE_ALARM_GAP_MS = 45 * 60000;

const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export function etDay(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? ET_DAY.format(new Date(t)) : null;
}

function rowOf(r) {
  return { id: String(r.id || ""), label: String(r.label || r.id || ""), httpStatus: Number.isFinite(r.httpStatus) ? r.httpStatus : null, detail: String(r.detail || "") };
}

// The alarm after one probe run. `prev` is the alarm the last report saved
// (or null), `endpoints` the probe result (probeEndpoints), `nowIso` the
// report's checkedAt. The result is saved as report.siteAlarm; `fail` says
// whether this run should end red.
export function nextSiteAlarm(prev, endpoints, nowIso) {
  const was = prev && typeof prev === "object" && prev.version === SITE_ALARM_VERSION ? prev : null;
  const base = {
    version: SITE_ALARM_VERSION,
    state: was?.state || "unknown",
    streak: was?.streak || 0,
    downSince: was?.downSince || null,
    countedAt: was?.countedAt || null,
    paused: !!was?.paused,
    rows: Array.isArray(was?.rows) ? was.rows : [],
    lastAlertDay: was?.lastAlertDay || null,
    lastAlertAt: was?.lastAlertAt || null,
    recoveredAt: was?.recoveredAt || null,
    checkedAt: nowIso,
    fail: false,
  };
  // Rows kept from an earlier check (`carried`) are not evidence either.
  const rows = Array.isArray(endpoints?.rows) ? endpoints.rows.filter((r) => !r?.carried) : null;
  // The probe itself threw, or every probe got no answer: no new evidence.
  if (!rows || !rows.length || rows.every((r) => r?.status === "unreachable")) return base;
  const down = downEndpoints(endpoints);
  if (!down.length) {
    return { ...base, state: "up", streak: 0, downSince: null, countedAt: null, paused: false, rows: [], recoveredAt: was?.state === "down" ? nowIso : base.recoveredAt };
  }
  const before = was?.state === "down" ? was.streak || 0 : 0;
  const soon = before > 0 && Date.parse(nowIso) - Date.parse(was.countedAt) < SITE_ALARM_GAP_MS;
  const streak = soon ? before : before + 1;
  const day = etDay(nowIso);
  const fail = streak >= SITE_ALARM_RUNS && !!day && base.lastAlertDay !== day;
  return {
    ...base,
    state: "down",
    streak,
    downSince: was?.state === "down" && was.downSince ? was.downSince : endpoints.checkedAt || nowIso,
    countedAt: soon ? was.countedAt : nowIso,
    paused: down.some((r) => r.httpStatus === 402),
    rows: down.map(rowOf),
    lastAlertDay: fail ? day : base.lastAlertDay,
    lastAlertAt: fail ? nowIso : base.lastAlertAt,
    fail,
  };
}

// A run that did not probe keeps the saved alarm and never fails on it.
export function carrySiteAlarm(prev, nowIso) {
  if (!prev || typeof prev !== "object" || prev.version !== SITE_ALARM_VERSION) return null;
  return { ...prev, fail: false, carriedAt: nowIso };
}

// One plain line for the job log and step summary: labels and HTTP codes
// only (the repository is public).
export function siteAlarmLine(alarm) {
  if (!alarm || alarm.state !== "down") return "";
  const what = alarm.paused ? "Vercel has paused the site (HTTP 402)" : "the live site is failing";
  const names = (alarm.rows || []).map((r) => r.label + (r.httpStatus ? " " + r.httpStatus : "")).join(", ");
  return "Site down: " + what + " on " + alarm.streak + " hourly checks in a row, since " + alarm.downSince + ". Failing: " + names + ".";
}
