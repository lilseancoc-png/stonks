// Published NYSE closures, verified 2026-10-22. Refuse unknown years instead
// of guessing a trading session for order/expiry controls.
// https://www.nyse.com/trade/hours-calendars
const CLOSED = {
  2026: "01-01 01-19 02-16 04-03 05-25 06-19 07-03 09-07 11-26 12-25",
  2027: "01-01 01-18 02-15 03-26 05-31 06-18 07-05 09-06 11-25 12-24",
  2028: "01-17 02-21 04-14 05-29 06-19 07-04 09-04 11-23 12-25",
};
const EARLY = new Set(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);
const ET = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function etClock(ms) {
  const p = Object.fromEntries(ET.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
export function sessionForDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return null;
  const year = Number(date.slice(0, 4)), holidays = CLOSED[year];
  if (!holidays) return null;
  const d = new Date(date + "T12:00:00Z");
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== date) return null;
  const open = d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !holidays.split(" ").includes(date.slice(5));
  return { date, open, openMinute: 570, closeMinute: EARLY.has(date) ? 780 : 960 };
}
// Names for the closures above, from the month/day (the table stays the
// one list of dates). "(obs.)" marks a holiday moved off a weekend.
function closureName(date) {
  const m = Number(date.slice(5, 7)), d = Number(date.slice(8, 10)), md = date.slice(5);
  if (m === 1 && d === 1) return "New Year\u2019s Day";
  if (m === 1) return "MLK Jr. Day";
  if (m === 2) return "Presidents\u2019 Day";
  if (m === 3 || m === 4) return "Good Friday";
  if (m === 5) return "Memorial Day";
  if (m === 6) return md === "06-19" ? "Juneteenth" : "Juneteenth (obs.)";
  if (m === 7) return md === "07-04" ? "Independence Day" : "Independence Day (obs.)";
  if (m === 9) return "Labor Day";
  if (m === 11) return "Thanksgiving";
  if (m === 12 && d >= 24) return md === "12-25" ? "Christmas" : "Christmas (obs.)";
  return "Market holiday";
}
function earlyName(date) {
  const md = date.slice(5);
  if (md.startsWith("11-")) return "day after Thanksgiving";
  if (md === "12-24") return "Christmas Eve";
  if (md === "07-03") return "day before Independence Day";
  return "early close";
}
// Every listed full closure and 13:00 ET early close, named, for the
// browser's market-status badge and next-update line (app-js.mjs embeds
// this, so the page and the workflows read one table).
export function closureTables() {
  const holidays = {}, halfDays = {};
  for (const [year, list] of Object.entries(CLOSED)) {
    for (const md of list.split(" ")) holidays[`${year}-${md}`] = closureName(`${year}-${md}`);
  }
  for (const date of [...EARLY].sort()) halfDays[date] = earlyName(date);
  return { holidays, halfDays };
}
export const previousTradingDate = (date) => stepTradingDate(date, -1);
export const nextTradingDate = (date) => stepTradingDate(date, 1);
function stepTradingDate(date, step) {
  const d = new Date(date + "T12:00:00Z");
  if (!Number.isFinite(d.getTime())) return null;
  for (let i = 0; i < 12; i++) {
    d.setUTCDate(d.getUTCDate() + step);
    const key = d.toISOString().slice(0, 10), s = sessionForDate(key);
    if (!s) return null;
    if (s.open) return key;
  }
  return null;
}
// Session counting for the engines, the trade chances and the position
// check. A listed year reads the closures above; a year past the table falls
// back to weekdays (the old count), so the history test's early years and
// far-dated expiries still count. Dates are YYYY-MM-DD (time of day ignored).
const CLOSED_DAYS = new Set(Object.entries(CLOSED).flatMap(([year, list]) => list.split(" ").map((md) => `${year}-${md}`)));
const DAY_MS = 86400000;
function sessionDay(ms) {
  const d = new Date(ms), wd = d.getUTCDay();
  return wd !== 0 && wd !== 6 && !CLOSED_DAYS.has(d.toISOString().slice(0, 10));
}
const noonMs = (date) => Date.parse(String(date).slice(0, 10) + "T12:00:00Z");
// Trading sessions after `from`, up to and including `to`; 0 when `to` is
// not later.
export function sessionsBetween(from, to) {
  const a = noonMs(from), b = noonMs(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  let n = 0;
  for (let t = a + DAY_MS; t <= b; t += DAY_MS) if (sessionDay(t)) n++;
  return n;
}
// The date `n` trading sessions after `date` (null for a bad date).
export function addSessions(date, n) {
  let t = noonMs(date), left = Math.max(0, Math.floor(Number(n) || 0));
  if (!Number.isFinite(t)) return null;
  while (left > 0) { t += DAY_MS; if (sessionDay(t)) left--; }
  return new Date(t).toISOString().slice(0, 10);
}
export function marketSession(ms) {
  const clock = etClock(ms), s = sessionForDate(clock.date);
  return { ...clock, known: !!s, open: !!s?.open, closeMinute: s?.closeMinute ?? null,
    trading: !!s?.open && clock.minute >= s.openMinute && clock.minute < s.closeMinute };
}
// Midday options (2026-12-22, ENGINES_OPTION_MIDDAY): is it still the morning
// of a full trading day, before OPTION_MIDDAY_MINUTE (12:00 ET)? Option
// spreads are about a third wider at 10:00 ET and a tenth wider at 11:00 than
// from 12:00 on. A 13:00 ET half day has no afternoon runs, so it never waits.
export const OPTION_MIDDAY_MINUTE = 12 * 60;
export function optionMorning(ms) {
  const clock = etClock(ms), s = sessionForDate(clock.date);
  return !!s?.open && s.closeMinute >= 960 && clock.minute < OPTION_MIDDAY_MINUTE;
}
export function expiryControl(trade, nowMs) {
  const clock = etClock(nowMs);
  const dates = (trade.legs || []).map((l) => {
    // Without verified last-trading metadata, start two sessions before the
    // expiration date. This also leaves a full session for AM-settled products.
    const finalDate = l.lastTradingDate || previousTradingDate(l.expiry);
    return finalDate && previousTradingDate(finalDate);
  });
  if (!dates.length || dates.some((d) => !d)) return { known: false, due: true, expired: false };
  const closeDate = dates.sort()[0], session = sessionForDate(closeDate);
  const expiry = (trade.legs || []).map((l) => l.expiry).sort()[0];
  const expSession = sessionForDate(expiry);
  return { known: true, closeDate, closeMinute: session.closeMinute - 90,
    // Build-driven execution must start with the first mirror on this date,
    // rather than waiting for an afternoon minute with no scheduled trigger.
    due: clock.date >= closeDate,
    expired: clock.date > expiry || (clock.date === expiry && clock.minute >= (expSession?.closeMinute ?? 960)) };
}
