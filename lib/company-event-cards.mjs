// Dated company events for the event desk (2026-12-22, owner: "implement
// 1-8", fix 5 of the look-ahead review). The desk had cards for the Fed, the
// big economic releases and earnings only. This adds the other dates the
// market can see coming for the stocks the Owner cares about (open trades,
// Top Picks and the watch list):
//
//   hearing  a Congress hearing whose title or witnesses touch the stock
//            (lib/congress-hearings.mjs)
//   rule     a Federal Register rule about the stock that takes effect, or
//            whose comment period closes (lib/policy-news/federal-register.mjs)
//   filing   a quarterly or annual report that is due, or already late
//            (SEC filing list, lib/filing-flags.mjs)
//   court    a court date from the cited news (calendar.json)
//   event    the calendar's other dated company events (launches, FDA dates,
//            conferences, deal votes)
//
// Each card carries the move the stock's own option prices hold through that
// date (lib/option-odds.mjs eventMove): how far the options price the stock to
// have moved by then on average, and, when an expiry sits close to the event,
// the extra move priced for the event itself. It is a size, never a
// direction. Rules only: no AI, no request. COMPANY_EVENT_CARDS=0 = no cards.
import { eventMove } from "./option-odds.mjs";
import { datesAhead } from "./policy-news/federal-register.mjs";

export const COMPANY_EVENT_LIMITS = Object.freeze({ max: 10, perKind: Object.freeze({ hearing: 4, rule: 3, filing: 4, court: 4, event: 4 }), syms: 6, dueDaysAhead: 7, lateDays: 120 });
export const companyEventCardsOn = (env = process.env) => !/^(?:0|false|off|no)$/i.test(String(env?.COMPANY_EVENT_CARDS ?? "1").trim());

const DAY = 86400000;
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const isIso = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
// A weekend due date moves to Monday (holidays are not checked: the card says
// "about").
const onWeekday = (iso) => { const d = new Date(`${iso}T12:00:00Z`).getUTCDay(); return d === 6 ? addDays(iso, 2) : d === 0 ? addDays(iso, 1) : iso; };

// Days a large company has to file after the period ends (SEC Forms 10-Q and
// 10-K, large accelerated filers), and the extra calendar days a late-filing
// notice buys (Rule 12b-25).
export const FILING_DAYS = Object.freeze({ "10-Q": 40, "10-K": 60 });
export const GRACE_DAYS = Object.freeze({ "10-Q": 5, "10-K": 15, "20-F": 15 });

// The filing cards of one stock. `flags`: the filing list ({ late, reports }
// from corporate-structure's `sub.flags`); `quarterEnd`: the newest quarter
// its results cover; `fyeMonth`: the month its fiscal year ends.
export function filingEvent(sym, { flags = null, quarterEnd = null, fyeMonth = null, today } = {}) {
  if (!flags) return null;
  const base = (f) => String(f || "").replace(/^NT[ -]/, "").replace(/\/A$/, "");
  const reports = (flags.reports || []).filter((r) => r?.filed && !/\/A$/.test(r.form || ""));
  for (const n of flags.late || []) {
    const form = base(n.form);
    if (!isIso(n.filed) || (Date.parse(today) - Date.parse(n.filed)) / DAY > COMPANY_EVENT_LIMITS.lateDays) continue;
    if (reports.some((r) => base(r.form) === form && r.filed >= n.filed)) continue;
    const grace = addDays(n.filed, GRACE_DAYS[form] ?? 5);
    const past = grace < today;
    return {
      sub: "filing", id: `filing|late|${sym}|${n.filed}`, syms: [sym], date: past ? null : grace, late: true,
      label: past ? `${sym} ${form} still not filed` : `${sym} late ${form} due`,
      title: past ? `${sym} told the SEC on ${n.filed} its ${form} would be late. The extra days ran out about ${grace} and no report is in, so it can land any day.` : `${sym} told the SEC on ${n.filed} its ${form} would be late. The extra days run out about ${grace}.`,
      source: "SEC filing list", confidence: "high",
    };
  }
  if (!isIso(quarterEnd) || !reports.some((r) => base(r.form) === "10-Q")) return null;
  // Quarters sit three months apart, so an end within one month of the fiscal
  // year's end month is the year end (52 and 53 week years slide a few days).
  const gap = num(fyeMonth) == null ? 6 : Math.abs(Number(quarterEnd.slice(5, 7)) - fyeMonth) % 12;
  const form = Math.min(gap, 12 - gap) <= 1 ? "10-K" : "10-Q";
  const due = onWeekday(addDays(quarterEnd, FILING_DAYS[form]));
  if (due < today || due > addDays(today, COMPANY_EVENT_LIMITS.dueDaysAhead)) return null;
  if (reports.some((r) => r.filed > addDays(quarterEnd, 5))) return null;
  return {
    sub: "filing", id: `filing|due|${sym}|${quarterEnd}`, syms: [sym], date: due, label: `${sym} ${form} due`,
    title: `The ${form} for the period that ended ${quarterEnd} is due about ${due} and is not in yet.`,
    source: "SEC filing list", confidence: "medium",
  };
}

const CAL_LABEL = { fda: "FDA date", contract: "contract", launch: "launch", trial: "trial result", merger: "deal date", investor: "investor event", guidance: "guidance", conference: "conference" };

// Every candidate event of the focus stocks inside the window, before the
// option moves: [{ sub, id, label, title, syms, others, date, time, source,
// url, confidence }]. `focus`: Set of symbols.
export function companyEvents({ focus, today, daysAhead = 14, hearings = [], docs = [], calendar = null, companies = null, fundamentals = {} } = {}) {
  const end = addDays(today, daysAhead);
  const inWindow = (d) => isIso(d) && d >= today && d <= end;
  const split = (tickers) => { const all = [...new Set(tickers || [])]; return { syms: all.filter((s) => focus.has(s)), others: all.filter((s) => !focus.has(s)).length }; };
  // A company named in the document comes before one a topic word reached.
  const named = (why, s) => (why?.[s] || []).includes("name");
  const out = [];
  for (const h of hearings || []) {
    if (!inWindow(h?.date)) continue;
    const t = split(h.tickers);
    if (!t.syms.length) continue;
    const w = (h.witnesses || []).map((x) => x.name).filter(Boolean).slice(0, 3);
    out.push({ sub: "hearing", id: `hearing|${h.date}|${slug(h.id)}`, syms: t.syms.sort((a, b) => named(h.why, b) - named(h.why, a) || a.localeCompare(b)), others: t.others, direct: t.syms.some((s) => named(h.why, s)), date: h.date, time: h.time || null, label: `${h.chamber} hearing`, title: clip(h.title, 220), who: clip(h.committee, 120), ...(w.length ? { witnesses: w } : {}), source: "Congress schedule", url: h.url || null, confidence: "high" });
  }
  for (const d of docs || []) {
    if (!["Rule", "Proposed Rule", "Presidential Document"].includes(d?.type)) continue;
    // The agency alone tags far too much for a card (every FAA directive).
    const direct = (d.tickers || []).filter((s) => (d.why?.[s] || []).some((w) => !String(w).startsWith("agency:")));
    const t = split(direct);
    // The day it takes effect matters more than the day comments close.
    const ahead = datesAhead(d, today).filter((x) => inWindow(x.date));
    const next = ahead.find((x) => x.what === "effective") || ahead[0];
    if (!t.syms.length || !next) continue;
    out.push({ sub: "rule", id: `rule|${next.date}|${slug(d.id)}`, syms: t.syms.sort((a, b) => named(d.why, b) - named(d.why, a) || a.localeCompare(b)), others: t.others, direct: t.syms.some((s) => named(d.why, s)), weight: (d.significant ? 2 : 0) + (next.what === "effective" ? 1 : 0), date: next.date, label: next.what === "effective" ? "Rule takes effect" : "Rule comments close", title: clip(d.title, 220), who: clip((d.agencies || []).join(", "), 120), source: "Federal Register", url: d.url || null, confidence: "high" });
  }
  for (const sym of focus) {
    const f = fundamentals[sym] || {};
    const e = filingEvent(sym, { flags: companies?.[sym]?.sub?.flags || null, quarterEnd: f.totalDebtAsOf || null, fyeMonth: f.fiscalYearEndMonth ?? null, today });
    if (e && (e.date == null || inWindow(e.date))) out.push({ ...e, direct: true });
  }
  for (const r of Array.isArray(calendar?.events) ? calendar.events : []) {
    if (r?.type !== "catalyst" || !focus.has(r.symbol) || !inWindow(r.date) || r.issuerStatus === "cancelled" || r.confidence === "low") continue;
    const court = r.category === "court";
    out.push({ sub: court ? "court" : "event", id: `${court ? "court" : "event"}|${r.date}|${r.symbol}|${slug(r.title)}`, syms: [r.symbol], direct: true, date: r.date, time: /^\d{1,2}:\d{2}/.exec(String(r.time || ""))?.[0] || null, label: court ? `${r.symbol} court date` : `${r.symbol} ${CAL_LABEL[r.category] || "event"}`, title: clip(r.title, 220), source: r.official ? "Company schedule" : `News${r.sourceTitle ? `: ${clip(r.sourceTitle, 80)}` : ""}`, url: /^https:\/\//.test(r.sourceUrl || "") ? r.sourceUrl : null, confidence: r.confidence || "medium" });
  }
  return out;
}

// The cards. `curvesOf(sym)`: that stock's expiry curves (oddsCurves).
// `startMsOf(date, time)`: the desk's own clock (eventStartMs).
export function companyEventCards({ held = new Set(), picks = new Set(), watch = new Set(), nowMs = Date.now(), today, daysAhead = 14, curvesOf = () => null, startMsOf, hearings, docs, calendar, companies, fundamentals } = {}) {
  const focus = new Set([...held, ...picks, ...watch]);
  if (!focus.size) return [];
  const seen = new Set(), counts = {};
  const events = companyEvents({ focus, today, daysAhead, hearings, docs, calendar, companies, fundamentals })
    .filter((e) => !seen.has(e.id) && seen.add(e.id))
    // Which to keep when there are too many: one that names the company, then
    // the heavier rule, then the sooner date.
    .sort((a, b) => (b.direct === true) - (a.direct === true) || (b.weight || 0) - (a.weight || 0) || String(a.date || "").localeCompare(String(b.date || "")) || a.id.localeCompare(b.id))
    .filter((e) => (counts[e.sub] = (counts[e.sub] || 0) + 1) <= COMPANY_EVENT_LIMITS.perKind[e.sub])
    .slice(0, COMPANY_EVENT_LIMITS.max);
  return events.map((e) => {
    const { weight, direct, ...rest } = e;
    // A date with no hour counts from the open, so the day's move is inside.
    const startMs = e.date ? startMsOf(e.date, e.time || "09:30") : null;
    const syms = e.syms.slice(0, COMPANY_EVENT_LIMITS.syms);
    const implied = [];
    for (const s of syms) {
      const mv = e.date ? eventMove(curvesOf(s), e.date, { nowSec: nowMs / 1000, atSec: startMs == null ? null : startMs / 1000 }) : null;
      if (mv && num(mv.toDatePct) > 0) implied.push({ sym: s, through: mv.through, toDatePct: mv.toDatePct, ...(num(mv.eventPct) != null ? { eventPct: mv.eventPct } : {}) });
    }
    const moves = (sign) => Object.fromEntries(implied.map((m) => [m.sym, Math.round(sign * (m.eventPct ?? m.toDatePct) * 10) / 10]));
    const basis = implied.some((m) => m.eventPct != null) ? "the extra move option prices hold for the event where an expiry shows it, else the average move they hold by then" : "the average move option prices hold by then";
    const who = syms.length === 1 ? syms[0] : "These stocks";
    return {
      ...rest, id: `company|${e.id}`, kind: "company", syms, ...(syms.length === 1 ? { sym: syms[0] } : {}), others: e.syms.length + (e.others || 0) - syms.length || undefined,
      time: e.time || null, startMs, held: e.syms.some((s) => held.has(s)), pick: e.syms.some((s) => picks.has(s)), watch: e.syms.some((s) => watch.has(s)),
      implied,
      scenarios: implied.length ? [
        { id: "implied-down", label: `${who} fall${syms.length === 1 ? "s" : ""} by the priced move`, moves: moves(-1), basis },
        { id: "implied-up", label: `${who} rise${syms.length === 1 ? "s" : ""} by the priced move`, moves: moves(1), basis },
      ] : [],
    };
  });
}
