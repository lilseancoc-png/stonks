// When sources name different days for a stock's next report (2026-12-26).
// Our main date is Yahoo's, cross-checked with Nasdaq. Nasdaq's own calendar,
// tastytrade and Webull each name one too, and on 2026-12-24 they disagreed
// for ten stocks; for two of them another source had the report earlier than
// we did, so the rules that stay out of a report were counting to the later
// day.
//
// No source is picked as right. While another source has the report earlier,
// the earlier day is the one the Top Picks run and the strategy engines keep
// away from; when it passes with no report, the next one takes over. A
// disputed day only ever holds trades back: it never opens one (the engines'
// run-in and straddle setups, and the Top Picks earnings play, skip it).
//
// Pure. No network, no AI. Owner Settings REPORT_DATE_CHECK.

export const REPORT_DATE_RULES = Object.freeze({
  // Dates this close are the same report (time zone, or an evening release
  // dated the next morning).
  sameReportDays: 1,
  // A company does not report twice inside this many days: another source's
  // date this soon after the last report is that report under a wrong date.
  minGapDays: 45,
});

const DAY = 86400000;
const dayOf = (x) => { const s = String(x ?? "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s + "T12:00:00Z")) ? s : null; };
const daysFrom = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY);
const sessionOf = (s) => (s === "AM" || s === "PM" ? s : "TBD");

// What the other sources say: { SYM: [{ date, session, source }] }, upcoming
// days only, soonest first.
//   nasdaq: Map "SYM|YYYY-MM-DD" -> "AM" | "PM" | "TBD" (fetchNasdaqEarningsSessions)
//   tastytrade: { SYM: { date, session } } (tastyEarningsMap)
//   webull: { SYM: "YYYY-MM-DD" } (earningsBackupMap)
export function reportDateFeed({ todayEt, symbols = [], nasdaq = null, tastytrade = null, webull = null, isEtf = () => false } = {}) {
  const today = dayOf(todayEt), out = {};
  if (!today) return out;
  const want = new Set(symbols.filter((s) => !isEtf(s)));
  const add = (sym, date, session, source) => {
    const d = dayOf(date);
    if (!d || d < today || !want.has(sym)) return;
    (out[sym] ||= []).push({ date: d, session: sessionOf(session), source });
  };
  if (nasdaq && typeof nasdaq.entries === "function") {
    for (const [key, session] of nasdaq.entries()) {
      const at = String(key).lastIndexOf("|");
      if (at > 0) add(String(key).slice(0, at), String(key).slice(at + 1), session, "nasdaq");
    }
  }
  for (const [sym, r] of Object.entries(tastytrade || {})) add(sym, r?.date, r?.session, "tastytrade");
  for (const [sym, date] of Object.entries(webull || {})) add(sym, date, null, "webull");
  // A known time of day first when two sources share a day.
  for (const sym of Object.keys(out)) out[sym].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.session === "TBD") - (b.session === "TBD")));
  return out;
}

// The newest report that is out (its EPS is on file), from any event lists.
export function lastReportDate(todayEt, ...lists) {
  let last = null;
  for (const list of lists) for (const e of Array.isArray(list) ? list : []) {
    const d = dayOf(e?.date);
    if (d && d <= todayEt && e.epsActual != null && Number.isFinite(Number(e.epsActual)) && (!last || d > last)) last = d;
  }
  return last;
}

// The earlier day another source has for the same coming report, or null when
// nobody has one. main: { date, session } (ours; with no date of our own there
// is nothing to disagree with, and the backups fill that case).
// Returns { date, session, source, main: { date, session } }.
export function disputedReport(main, others, { todayEt, lastReport = null } = {}) {
  const ours = dayOf(main?.date), today = dayOf(todayEt);
  if (!ours || !today || ours < today) return null;
  for (const o of Array.isArray(others) ? others : []) {
    const d = dayOf(o?.date);
    if (!d || d < today || daysFrom(d, ours) <= REPORT_DATE_RULES.sameReportDays) continue;
    if (lastReport && daysFrom(lastReport, d) < REPORT_DATE_RULES.minGapDays) continue;
    return { date: d, session: sessionOf(o.session), source: o.source || "other", main: { date: ours, session: sessionOf(main.session) } };
  }
  return null;
}

// Every other day another source names for the same coming report, earlier or
// later, one row a day, soonest first. Only for saying so (the MCP's earnings
// tool); the trade rules read disputedReport, which cares about earlier ones.
export function otherReportDates(main, others, { todayEt, lastReport = null } = {}) {
  const ours = dayOf(main?.date), today = dayOf(todayEt);
  if (!ours || !today || ours < today) return [];
  const byDay = new Map();
  for (const o of Array.isArray(others) ? others : []) {
    const d = dayOf(o?.date);
    if (!d || d < today || Math.abs(daysFrom(d, ours)) <= REPORT_DATE_RULES.sameReportDays) continue;
    // Too soon after the last report, or a full quarter away: another report.
    if (lastReport && daysFrom(lastReport, d) < REPORT_DATE_RULES.minGapDays) continue;
    if (Math.abs(daysFrom(ours, d)) >= REPORT_DATE_RULES.minGapDays) continue;
    const at = byDay.get(d) || { date: d, session: sessionOf(o.session), sources: [] };
    if (at.session === "TBD") at.session = sessionOf(o.session);
    if (o.source && !at.sources.includes(o.source)) at.sources.push(o.source);
    byDay.set(d, at);
  }
  return [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// Top Picks' copy-on-write view of chains: a stock whose report another source
// has earlier reads that day, marked `dispute`, with no implied move (options
// were not priced for that day). Only those stocks are new objects, so nothing
// public, which keeps reading `chains`, sees another source's date.
export function chainsWithDisputedReports(chains, feed, todayEt, { nowMs = Date.now() } = {}) {
  const disputed = [];
  let out = null;
  for (const [sym, others] of Object.entries(feed || {})) {
    const data = chains?.[sym], f = data?.fundamentals;
    if (!f) continue;
    const d = disputedReport({ date: f.nextEarningsDate, session: f.nextEarningsSession }, others, { todayEt, lastReport: lastReportDate(todayEt, data.earningsHx?.events) });
    if (!d) continue;
    const dispute = { date: d.main.date, session: d.main.session, source: d.source };
    const until = Math.max(0, Math.round((Date.parse(d.date + "T21:00:00Z") - nowMs) / DAY));
    out ||= { ...chains };
    out[sym] = {
      ...data,
      fundamentals: { ...f, nextEarningsDate: d.date, nextEarningsSession: d.session, nextEarningsSource: `${d.source}-earlier` },
      ...(data.earningsHx ? { earningsHx: { ...data.earningsHx, next: { ...(data.earningsHx.next || {}), date: d.date, session: d.session, daysUntil: until, impliedMovePct: null, ivPre: null, dispute } } } : {}),
    };
    disputed.push({ symbol: sym, date: d.date, main: d.main.date, source: d.source });
  }
  return { chains: out || chains, disputed };
}
