// Completeness check of the saved Webull option data (2026-11-29, owner
// request: "everything we could know or want to know about the option is
// stored"). Pure: the caller (scripts/storage-inventory.mjs) reads the
// objects. Everything returned is counts, shares and medians: no ticker, no
// price, no contract (the workflow log is public and Webull's data is
// licensed non-display).
import { sessionForDate } from "../us-equity-calendar.mjs";
import { parseOcc, daysBetween } from "./options.mjs";

export const AUDIT_FIELDS = Object.freeze(["bid", "ask", "bid_size", "ask_size", "last", "open", "high", "low", "close", "pre_close", "volume", "oi", "iv",
  "delta", "gamma", "theta", "vega", "rho", "deal_amount", "spot", "under_close", "quote_time", "last_trade_time", "instrument_id", "cycle", "pp"]);
const DTE_BUCKETS = [[7, 14], [15, 30], [31, 60], [61, 120], [121, 400]];

const median = (xs) => { const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
const pct = (n, d) => (d ? Math.round(1000 * n / d) / 10 : null);

// Trading sessions from `from` to `to` (inclusive) that have no snapshot day.
export function missingSessions(days, from, to) {
  const have = new Set(days), out = [];
  for (let t = Date.parse(from + "T12:00:00Z"); t <= Date.parse(to + "T12:00:00Z"); t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (sessionForDate(d)?.open && !have.has(d)) out.push(d);
  }
  return out;
}

// docs: snapshot documents ({ date, underlying, rows, under? }) with their
// stored size as `_bytes`; registry: { expiry -> registry doc }; expired:
// [{ expiry, doc? , bytes }] (doc is the saved bar object when read);
// state: the runner cursor (for the gone lists). `lastSession` = the newest
// session that should have been saved.
export function auditWebullOptions({ docs = [], registry = {}, expired = [], state = null, lastSession = null } = {}) {
  const byDay = new Map();
  const fill = Object.fromEntries(AUDIT_FIELDS.map((f) => [f, 0]));
  let rows = 0, dupes = 0, crossed = 0, zeroBid = 0, ivMissingQuoted = 0, wide = 0, stale = 0, spotGap = [], v2 = 0;
  const dte = DTE_BUCKETS.map(() => 0);
  const perNameDay = [], perNameDayExpiries = [], strikeSpan = [], deltaWings = { lo: 0, hi: 0, n: 0 };
  const names = new Set();
  for (const doc of docs) {
    if (!doc?.date) continue;
    const d = byDay.get(doc.date) || { date: doc.date, names: 0, rows: 0, bytes: 0, wide: 0, stale: 0, v2: 0 };
    d.names++; d.bytes += doc._bytes || 0;
    if (doc.v >= 2) { d.v2++; v2++; }
    names.add(doc.underlying);
    const list = doc.rows || [];
    d.rows += list.length; rows += list.length;
    perNameDay.push(list.length);
    const seen = new Set(), byExp = new Map();
    for (const r of list) {
      if (seen.has(r.symbol)) dupes++; else seen.add(r.symbol);
      for (const f of AUDIT_FIELDS) if (r[f] != null) fill[f]++;
      if (r.bid != null && r.ask != null && r.ask < r.bid) crossed++;
      if (!(r.bid > 0)) zeroBid++;
      if (r.bid > 0 && r.ask > 0 && r.iv == null) ivMissingQuoted++;
      if (r.wide) { wide++; d.wide++; }
      if (r.stale) { stale++; d.stale++; }
      const days = daysBetween(doc.date, r.expiry || parseOcc(r.symbol)?.expiry);
      const b = DTE_BUCKETS.findIndex(([lo, hi]) => days >= lo && days <= hi);
      if (b >= 0) dte[b]++;
      (byExp.get(r.expiry) || byExp.set(r.expiry, []).get(r.expiry)).push(r);
    }
    perNameDayExpiries.push(byExp.size);
    const under = doc.under || null;
    if (under?.price > 0 && under?.close > 0) spotGap.push(Math.abs(under.price / under.close - 1) * 100);
    // In the 20-60 day window (the engines' and Top Picks' contracts): does
    // each expiry reach the 30-delta call and the 30-delta put (the wings a
    // spread or an out-of-the-money buy needs), and how wide is its strike span?
    for (const [exp, rs] of byExp) {
      const days = daysBetween(doc.date, exp);
      if (days < 20 || days > 60) continue;
      deltaWings.n++;
      const calls = rs.filter((r) => r.right === "C" && r.delta != null), puts = rs.filter((r) => r.right === "P" && r.delta != null);
      if (calls.some((r) => r.delta <= 0.3) ) deltaWings.hi++;
      if (puts.some((r) => r.delta >= -0.3)) deltaWings.lo++;
      const spot = doc.spot || under?.price;
      const ks = rs.map((r) => r.strike).filter((k) => k > 0);
      if (spot > 0 && ks.length) strikeSpan.push((Math.max(...ks) - Math.min(...ks)) / spot * 100);
    }
    byDay.set(doc.date, d);
  }
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  const from = days[0]?.date || null;
  const missing = from && lastSession ? missingSessions(days.map((d) => d.date), from, lastSession) : [];
  // Expired contracts: registry vs saved vs gone, bars per contract.
  const savedBy = new Map();
  const bars = [], lifeDays = [];
  let expiredBytes = 0;
  for (const e of expired) {
    savedBy.set(e.expiry, (savedBy.get(e.expiry) || 0) + 1);
    expiredBytes += e.bytes || 0;
    if (e.doc?.bars?.length) { bars.push(e.doc.bars.length); if (e.doc.first) lifeDays.push(daysBetween(e.doc.first, e.doc.expiry)); }
  }
  const gone = state?.jobs?.["option-expiry"]?.state?.gone || {};
  const expiries = [...new Set([...Object.keys(registry), ...savedBy.keys()])].sort();
  const exp = expiries.map((e) => {
    const reg = Object.keys(registry[e]?.contracts || {}).length;
    return { expiry: e, registered: reg, saved: savedBy.get(e) || 0, gone: (gone[e] || []).length, past: lastSession ? e <= lastSession : null };
  });
  const pastExp = exp.filter((x) => x.past);
  const savedPast = pastExp.reduce((a, x) => a + x.saved, 0), regPast = pastExp.reduce((a, x) => a + x.registered, 0);
  return {
    snapshots: {
      days: days.length, from, to: days[days.length - 1]?.date || null, missingSessions: missing, names: names.size, rows,
      rowsPerDayMedian: median(days.map((d) => d.rows)), namesPerDayMin: days.length ? Math.min(...days.map((d) => d.names)) : 0,
      bytesPerDayMedian: median(days.map((d) => d.bytes)), bytesPerRow: rows ? Math.round(days.reduce((a, d) => a + d.bytes, 0) / rows) : null,
      contractsPerNameDayMedian: median(perNameDay), contractsPerNameDayMin: perNameDay.length ? Math.min(...perNameDay) : null,
      expiriesPerNameDayMedian: median(perNameDayExpiries),
      dteShare: Object.fromEntries(DTE_BUCKETS.map(([lo, hi], i) => [`${lo}-${hi}`, pct(dte[i], rows)])),
      wing30Delta20to60: { expiries: deltaWings.n, withCallWingPct: pct(deltaWings.hi, deltaWings.n), withPutWingPct: pct(deltaWings.lo, deltaWings.n) },
      strikeSpanPctOfSpot20to60Median: median(strikeSpan) != null ? Math.round(median(strikeSpan) * 10) / 10 : null,
      fieldFillPct: Object.fromEntries(AUDIT_FIELDS.map((f) => [f, pct(fill[f], rows)])),
      quality: { duplicateRows: dupes, crossedMarkets: crossed, noBidPct: pct(zeroBid, rows), ivMissingWhenQuoted: ivMissingQuoted, widePct: pct(wide, rows), stalePct: pct(stale, rows),
        afterHoursSpotGapMedianPct: median(spotGap) != null ? Math.round(median(spotGap) * 100) / 100 : null, v2Docs: v2 },
      perDay: days.map((d) => ({ date: d.date, names: d.names, rows: d.rows, kb: Math.round(d.bytes / 1024), widePct: pct(d.wide, d.rows), v2: d.v2 })),
    },
    expired: {
      expiries: exp.length, contractsSaved: expired.length, bytes: expiredBytes, barsPerContractMedian: median(bars), lifeDaysMedian: median(lifeDays),
      pastRegistered: regPast, pastSaved: savedPast, pastGone: pastExp.reduce((a, x) => a + x.gone, 0),
      pastUnsaved: pastExp.reduce((a, x) => a + Math.max(0, x.registered - x.saved - x.gone), 0),
      perExpiry: exp.filter((x) => x.past),
    },
  };
}
