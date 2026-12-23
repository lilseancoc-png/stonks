// When the site comes back after an outage (2026-12-23, site-down
// protection, docs/site-down.md "When the site returns").
//
// Un-pausing Vercel serves the last deploy it made, which can be days old.
// The mirror that copies trades into the Webull paper account runs from that
// deploy, so its first run back would use the old rules on trades opened
// during the outage. So the GitHub jobs wait for a new deploy first
// (scripts/webull-return-guard.mjs), but only when the site answers with a
// page built a day or more before this checkout (pageIsStale) AND the mirror
// has missed at least one whole trading day (missedSessions). Anything
// unknown means no wait.
//
// Pure: no fetch, no store, no clock of its own.
import { etClock, sessionForDate, previousTradingDate, sessionsBetween } from "./us-equity-calendar.mjs";

export const DEFAULT_MIRROR_URL = "https://mingstreet.app/api/auth/webull-mirror";
export const STALE_PAGE_MS = 24 * 3600000;

// The mirror's address: the default, or the repo variable WEBULL_MIRROR_URL
// (a second copy of the site, docs/site-down.md). The call carries the
// mirror's sign-in token, so only https is accepted, or this machine itself
// for tests. A bad value throws instead of falling back quietly.
export function mirrorUrl(value) {
  const text = String(value || "").trim();
  if (!text) return new URL(DEFAULT_MIRROR_URL);
  let url = null;
  try { url = new URL(text); } catch { /* refused below */ }
  const local = url && ["127.0.0.1", "localhost"].includes(url.hostname);
  if (!url || url.username || url.password || !(url.protocol === "https:" || url.protocol === "http:" && local)) throw new Error("WEBULL_MIRROR_URL must be a full https address");
  return url;
}

// Did the site itself fail to answer the mirror's call? The mirror always
// answers in JSON, so an error page without it came from the host (a paused
// site's 402, a gateway error). A call that ran out of time is not counted:
// the mirror may still be working on it.
export const siteDown = ({ ok = false, json = false, error = null }) => error ? error !== "TimeoutError" : !ok && !json;

// The build time a page carries (scripts/render/html.mjs, the freshness
// banner). Null when it has none.
export function pageBuiltAt(html) {
  const m = /data-built-at="([^"]+)"/.exec(String(html || ""));
  const ms = m ? Date.parse(m[1]) : NaN;
  return Number.isFinite(ms) ? ms : null;
}
export const pageIsStale = (servedMs, repoMs) => servedMs != null && repoMs != null && repoMs - servedMs >= STALE_PAGE_MS;

export function lastCompletedSession(nowMs) {
  const clock = etClock(nowMs), s = sessionForDate(clock.date);
  if (!s) return null;
  return s.open && clock.minute >= s.closeMinute ? clock.date : previousTradingDate(clock.date);
}
// Whole trading days that ended after the day of the mirror's last run.
export function missedSessions(lastRunIso, nowMs) {
  const at = Date.parse(lastRunIso || ""), done = lastCompletedSession(nowMs);
  if (!Number.isFinite(at) || !done) return 0;
  return sessionsBetween(etClock(at).date, done);
}
