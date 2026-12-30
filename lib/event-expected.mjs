// Event cards: the move to expect (2026-12-30, build 41 of the owner's list,
// lib/event-desk.mjs, docs/news-pipeline.md "The move to expect"). Three
// things, all display and journal only:
//
//   1. `expected` on the Fed, CPI, jobs and core PCE cards: how big a day the
//      S&P 500 is priced for. Once the session before the event has closed it
//      is VIX1D, Cboe's one-day volatility index, turned into an average
//      absolute move. Before that VIX1D covers the wrong day, so it is the
//      average move on past release days since 2007, scaled by today's VIX
//      against the VIX on the evenings before those releases.
//   2. `releaseDays` on the core PCE card, which had no numbers: the S&P 500
//      on past release days since 2007.
//   3. A scorecard of expected against actual moves from the event journal.
//
// Measured before it was built (142 Fed, CPI and jobs days, May 2022 to
// December 2026): VIX1D said 0.99% on average and the S&P 500 moved 0.99%;
// 58% of days stayed inside it. It missed by 0.59 points a day, the fixed
// average the cards already show by 0.67, and the scaled average by 0.63.
// VIX1D is not clearly better than the scaled average (t 1.7).
//
// What it must never do: change `typical` or `scenarios` (the desk's
// suggestions and the reaction trade's stop read them), reach the written
// read (readInput leaves both fields out, so no paid read is written again
// because a number moved), or feed a suggestion, an engine, a grade or a
// pick. No AI. EVENTS_EXPECTED_MOVE=0 leaves the desk exactly as it was.
import { etClock, previousTradingDate, sessionForDate } from "./us-equity-calendar.mjs";

export function expectedMoveOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.EVENTS_EXPECTED_MOVE ?? "1").trim()); }

// A yearly volatility of 1 as the average absolute one-day move: the mean of
// |x| for a normal day is sqrt(2 / pi) of its standard deviation.
export const ONE_DAY = Math.sqrt(2 / Math.PI) / Math.sqrt(252);
export const EXPECTED_SINCE = "2007-01-01";
export const SCORECARD_MIN = 30;
const KINDS = Object.freeze({ fomc: "fomc", nfp: "jobs", "cpi-mom": "cpi", "core-pce-mom": "pce" });
// FRED's calendars also list days that were not the monthly report: annual
// revisions and corrections (checked against ALFRED on 2026-12-22).
const NOT_RELEASES = Object.freeze({
  jobs: ["2012-12-12", "2013-05-06", "2020-05-11", "2024-01-10", "2024-08-21"],
  pce: ["2009-08-05", "2009-08-17", "2009-08-20", "2011-08-08", "2013-08-08", "2025-12-23"],
});
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const r2 = (x) => (num(x) == null ? null : Math.round(x * 100) / 100);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const goodVol = (v) => num(v) != null && v >= 2 && v <= 250;

// Release days by study: the Fed's own list, and FRED's release calendars
// with the stray postings out. CPI's February seasonal-factor posting shares
// a month with the report, so CPI and jobs keep the month's last day, the
// rule Historical Data uses; core PCE can come out twice in one month.
export function releaseDaysOf(study, { releases = {}, fomc = [] } = {}) {
  const raw = study === "fomc" ? fomc : releases?.[study]?.dates;
  const drop = new Set(NOT_RELEASES[study] || []);
  const list = [...new Set((Array.isArray(raw) ? raw : []).filter((d) => DATE.test(d) && !drop.has(d)))].sort();
  if (study !== "cpi" && study !== "jobs") return list;
  return [...new Map(list.map((d) => [d.slice(0, 7), d])).values()];
}

// The newest session whose close is in.
export function lastClosedSession(nowMs) {
  const c = etClock(nowMs), s = sessionForDate(c.date);
  return s?.open && c.minute >= s.closeMinute ? c.date : previousTradingDate(c.date);
}
// The evening the card's VIX1D would come from, once it has passed.
function eveningBefore(card, nowMs) {
  const eve = KINDS[card?.kind] && DATE.test(card.date || "") ? previousTradingDate(card.date) : null;
  const closed = eve ? lastClosedSession(nowMs) : null;
  return eve && closed && eve <= closed ? eve : null;
}
export function vix1dEvenings(cards, nowMs) { return [...new Set((cards || []).map((c) => eveningBefore(c, nowMs)).filter(Boolean))].sort(); }

// Cboe's file: "MM/DD/YYYY,open,high,low,close".
export function vixCsvRows(text) {
  return String(text || "").split(/\r?\n/).map((line) => line.split(",")).map((c) => {
    const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(c[0] || "");
    return d ? [`${d[3]}-${d[1]}-${d[2]}`, Number(c[4])] : null;
  }).filter(Boolean);
}
// VIX1D closes by day for those evenings. Yahoo first: at 4:10 PM ET it
// already has the day, and Cboe's own file only comes out about 5:30 PM.
// `chart` is yahoo-finance2's.
export const VIX1D_CSV = "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX1D_History.csv";
export async function loadVix1d(evenings, { chart, fetchFn = globalThis.fetch, nowMs = Date.now(), timeoutMs = 10000 } = {}) {
  const out = { days: new Map(), source: null, error: null };
  if (!evenings?.length) return out;
  const missing = () => evenings.some((d) => !out.days.has(d));
  const add = (rows, source) => { for (const [d, v] of rows) if (evenings.includes(d) && !out.days.has(d) && goodVol(v)) { out.days.set(d, v); out.source = out.source || source; } };
  const say = (err) => { out.error = String(err?.message || err).split("\n")[0].slice(0, 120); };
  if (chart) {
    try {
      const got = await chart("^VIX1D", { period1: new Date(Date.parse(`${evenings[0]}T00:00:00Z`) - 4 * 86400000), period2: new Date(nowMs + 86400000), interval: "1d" }, { fetchOptions: { signal: AbortSignal.timeout(timeoutMs) } });
      add((got?.quotes || []).filter((q) => q?.date && q.close != null).map((q) => [etClock(new Date(q.date).getTime()).date, Number(q.close)]), "yahoo");
    } catch (err) { say(err); }
  }
  if (missing() && fetchFn) {
    try {
      const res = await fetchFn(VIX1D_CSV, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`Cboe HTTP ${res.status}`);
      add(vixCsvRows(await res.text()), "cboe");
    } catch (err) { say(err); }
  }
  if (!missing()) out.error = null;
  return out;
}

// S&P 500 close-to-close moves (%) and the VIX of the evening before each,
// from EXPECTED_SINCE on. bars [{ t, c }], vix [{ t, v }], oldest first.
function dailyMoves(bars, vix) {
  const at = new Map((vix || []).filter((r) => goodVol(r?.v)).map((r) => [r.t, r.v]));
  const list = (bars || []).filter((b) => b && DATE.test(b.t || "") && num(b.c) != null && b.c > 0);
  const out = new Map();
  for (let i = 1; i < list.length; i++) if (list[i].t >= EXPECTED_SINCE) out.set(list[i].t, { move: (list[i].c / list[i - 1].c - 1) * 100, vix: at.get(list[i - 1].t) ?? null });
  return out;
}
// The past average on `days`, scaled from the VIX before them to the VIX now.
function scaledAverage(days, moves, vix, through) {
  const rows = days.filter((d) => moves.get(d)?.vix != null).map((d) => ({ d, ...moves.get(d) }));
  const now = (vix || []).filter((r) => r.t <= through && goodVol(r.v)).at(-1);
  if (rows.length < 24 || !now) return null;
  const avg = mean(rows.map((r) => Math.abs(r.move))), avgVix = mean(rows.map((r) => r.vix));
  return { pct: r2(avg * now.v / avgVix), avgPct: r2(avg), days: rows.length, since: rows[0].d, vix: r2(now.v), avgVix: r2(avgVix), asOf: now.t };
}
function releaseDaysRead(days, moves, anyEvent) {
  const rows = days.filter((d) => moves.has(d)).map((d) => ({ date: d, pct: moves.get(d).move }));
  if (rows.length < 24) return null;
  const other = [...moves].filter(([d]) => d >= rows[0].date && !anyEvent.has(d)).map(([, m]) => Math.abs(m.move));
  return { n: rows.length, since: rows[0].date, meanAbsPct: r2(mean(rows.map((r) => Math.abs(r.pct)))), otherMeanAbsPct: r2(mean(other)), upPct: Math.round(rows.filter((r) => r.pct > 0).length / rows.length * 100), last: rows.slice(-4).reverse().map((r) => ({ date: r.date, spPct: r2(r.pct) })) };
}

// The cards with their new fields; nothing already on a card changes.
// `vix1d`: Map day -> close (loadVix1d). `prior`: the last build's cards, so
// one failed download on the report morning does not lose last evening's read.
export function withExpectedMoves(cards, { nowMs, bars, vix, releases, fomc, vix1d = new Map(), prior = [] } = {}) {
  const moves = dailyMoves(bars, vix);
  const days = Object.fromEntries(Object.values(KINDS).map((s) => [s, releaseDaysOf(s, { releases, fomc })]));
  const anyEvent = new Set(Object.values(days).flat());
  const today = etClock(nowMs).date;
  return (cards || []).map((card) => {
    const study = KINDS[card?.kind];
    if (!study) return card;
    // Past days only: once the event's own session has closed it is still on
    // the desk, and it must not count toward its own average.
    const past = days[study].filter((d) => d < card.date);
    // Never past the evening before: on a Fed day the 1:30 PM build must not
    // read a VIX that is already moving with the decision.
    const eve = previousTradingDate(card.date);
    const scaled = scaledAverage(past, moves, vix, eve && eve < today ? eve : today);
    const evening = eveningBefore(card, nowMs);
    const was = (prior || []).find((c) => c?.id === card.id)?.expected;
    const v = evening ? vix1d.get(evening) ?? (was?.basis === "vix1d" && was.asOf === evening ? was.vix1d : null) : null;
    const expected = goodVol(v) ? { pct: r2(v * ONE_DAY), basis: "vix1d", asOf: evening, vix1d: r2(v), ...(scaled ? { scaled } : {}) }
      : scaled ? { pct: scaled.pct, basis: "scaled", asOf: scaled.asOf, scaled } : null;
    const read = study === "pce" ? releaseDaysRead(past, moves, anyEvent) : null;
    return { ...card, ...(expected ? { expected } : {}), ...(read ? { releaseDays: read } : {}) };
  });
}

// Expected against actual, from the journal. Macro: the expected move frozen
// before the event against SPY that day. Earnings: the options' implied move
// against the stock's move after the print. againstFixed and againstScaled
// judge the same days by the fixed past average the desk showed before this,
// and by the scaled average on the days VIX1D was used.
export function expectedScorecard(entries = []) {
  const block = (rows) => (rows.length ? {
    n: rows.length, expectedPct: r2(mean(rows.map((r) => r.exp))), actualPct: r2(mean(rows.map((r) => r.act))),
    missPct: r2(mean(rows.map((r) => Math.abs(r.act - r.exp)))), insidePct: Math.round(rows.filter((r) => r.act <= r.exp).length / rows.length * 100),
  } : { n: 0 });
  const macro = [], earnings = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (KINDS[e?.kind]) {
      const x = e.predicted?.expected, act = num(e.moves?.SPY?.duringPct);
      if (num(x?.pct) > 0 && act != null) macro.push({ kind: e.kind, basis: x.basis, exp: x.pct, act: Math.abs(act), fixed: num(e.predicted.typicalAbsPct), scaled: num(x.scaledPct) });
    } else if (e?.kind === "earnings" && !e.noPrint && num(e.predicted?.impliedPct) > 0 && num(e.outcome?.movePct) != null) earnings.push({ exp: e.predicted.impliedPct, act: Math.abs(e.outcome.movePct) });
  }
  const by = (key, names) => Object.fromEntries(names.map((k) => [k, block(macro.filter((r) => r[key] === k))]).filter(([, b]) => b.n));
  const missOf = (rows, key) => r2(mean(rows.map((r) => Math.abs(r.act - r[key]))));
  const fixed = macro.filter((r) => r.fixed != null), both = macro.filter((r) => r.basis === "vix1d" && r.scaled != null);
  return {
    minN: SCORECARD_MIN,
    macro: { ...block(macro), byKind: by("kind", Object.keys(KINDS)), byBasis: by("basis", ["vix1d", "scaled"]),
      ...(fixed.length ? { againstFixed: { n: fixed.length, missPct: missOf(fixed, "exp"), fixedMissPct: missOf(fixed, "fixed") } } : {}),
      ...(both.length ? { againstScaled: { n: both.length, missPct: missOf(both, "exp"), scaledMissPct: missOf(both, "scaled") } } : {}) },
    earnings: block(earnings),
  };
}
