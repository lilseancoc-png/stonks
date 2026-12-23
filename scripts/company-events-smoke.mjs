#!/usr/bin/env node
// Company events on the event desk (fix 5 of the look-ahead review): the
// hearing readers, the cards, the book effect, the journal. No network.
// Run: node scripts/company-events-smoke.mjs
import assert from "node:assert/strict";
import { parseSenateHearings, normalizeMeeting, tagHearing, updateHearings, etParts, clockOf, congressOf, SENATE_HEARINGS_URL } from "../lib/congress-hearings.mjs";
import { companyEventCards, companyEvents, filingEvent, COMPANY_EVENT_LIMITS } from "../lib/company-event-cards.mjs";
import { eventStartMs, buildEventCards, bookEffect, readInput, numbersCheck, updateEventJournal, journalSummary, eventReadPass } from "../lib/event-desk.mjs";
import { buildSuggestions } from "../lib/event-suggest.mjs";
import { normalizeDoc, tagDoc, datesAhead } from "../lib/policy-news/federal-register.mjs";
import { foldFederalRegister } from "../lib/policy-news/index.mjs";
import { expiryCurve } from "../lib/option-odds.mjs";

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`  ok  ${name}`); };
const TODAY = "2027-01-04", NOW = Date.parse("2027-01-04T15:00:00Z");
const covered = new Set(["NVDA", "AMD", "AAPL", "LLY", "NVO", "JPM"]);

const senateXml = `<?xml version="1.0"?><css_meetings_scheduled>
<meeting><cmte_code>SSBK00</cmte_code><committee>Banking, Housing, and Urban Affairs</committee><date>13-JAN-2027</date><date_iso_8601>2027-01-13</date_iso_8601><time>10:00 AM</time><room>SD-538</room><matter>Hearings to examine export controls on advanced semiconductors &amp; the People&#8217;s Republic of China.</matter></meeting>
<meeting><cmte_code>SSAF00</cmte_code><committee>Agriculture, Nutrition, and Forestry</committee><date>14-JAN-2027</date><time>9:30 AM</time><matter>Hearings to examine rural broadband.</matter></meeting>
</css_meetings_scheduled>`;

await test("Senate schedule: rows, entities, both date forms; an empty schedule is no rows", () => {
  const rows = parseSenateHearings(senateXml);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].date, rows[0].time, rows[1].date, rows[1].time], ["2027-01-13", "10:00", "2027-01-14", "09:30"]);
  assert.match(rows[0].title, /semiconductors & the People’s Republic/);
  assert.deepEqual(parseSenateHearings("<css_meetings_scheduled><meeting><matter>No committee hearings scheduled</matter></meeting></css_meetings_scheduled>"), []);
  assert.equal(parseSenateHearings("<html>blocked</html>"), null);
});

await test("House meeting: ET time, midnight means no time, cancelled is dropped, tagged by witness company", () => {
  const m = { eventId: 119001, chamber: "House", congress: 120, type: "Hearing", title: "Oversight of the Department of Commerce", meetingStatus: "Scheduled", date: "2027-01-12T15:00:00Z", committees: [{ name: "House Foreign Affairs Committee" }], witnesses: [{ name: "Ms. A", position: "Vice President", organization: "NVIDIA" }] };
  const r = normalizeMeeting(m);
  assert.deepEqual([r.date, r.time, r.url], ["2027-01-12", "10:00", "https://www.congress.gov/event/120th-congress/house-event/119001"]);
  assert.deepEqual(tagHearing({ ...r, title: "Oversight of trade policy" }, covered).tickers, ["NVDA"]);
  assert.equal(normalizeMeeting({ ...m, meetingStatus: "Postponed" }), null);
  assert.deepEqual(etParts("2027-01-12T00:00:00Z"), { date: "2027-01-12", time: null });
  // The Commerce Secretary's own hearing (December 2026): no chip word in the
  // title, still about the chip makers. A deputy's budget hearing is not.
  assert.deepEqual(tagHearing(normalizeMeeting({ ...m, witnesses: [] }), covered).why, { AMD: ["head:bis"], NVDA: ["head:bis"] });
  const budget = { ...m, title: "The fiscal year 2028 budget", witnesses: [{ name: "X", position: "Deputy Assistant Secretary", organization: "U.S. Department of Commerce" }] };
  assert.equal(tagHearing(normalizeMeeting(budget), covered), null);
  assert.deepEqual(tagHearing(normalizeMeeting({ ...budget, witnesses: [{ name: "X", position: "Secretary", organization: "U.S. Department of Commerce" }] }), covered).tickers, ["AMD", "NVDA"]);
  assert.deepEqual(tagHearing(normalizeMeeting({ ...budget, witnesses: [{ name: "X", position: "VP, Policy", organization: "Apple Inc." }] }), covered).why, { AAPL: ["name"] });
  assert.deepEqual([clockOf("2:30 PM"), clockOf("12:15 a.m."), clockOf("TBD")], ["14:30", "00:15", null]);
  assert.deepEqual([congressOf("2026-12-22"), congressOf("2027-01-04")], [119, 120]);
});

const res = (body, status = 200) => ({ ok: status === 200, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
await test("the day's read: no key reads the Senate only; a key adds the House and never leaks", async () => {
  const urls = [];
  const a = await updateHearings({ nowMs: NOW, today: TODAY, covered, env: {}, fetchImpl: async (u) => { urls.push(u); return res(senateXml); } });
  assert.deepEqual([urls, a.state.health.house, a.state.rows.length, a.state.lastOkDate], [[SENATE_HEARINGS_URL], "no key", 1, TODAY]);
  assert.deepEqual(a.state.rows[0].tickers, ["AMD", "NVDA"]);
  const again = await updateHearings({ prior: a.state, nowMs: NOW, today: TODAY, covered, env: {}, fetchImpl: async () => { throw new Error("no request expected"); } });
  assert.equal(again.ran, false);
  const calls = [];
  const api = async (u) => {
    calls.push(u);
    if (/committee-meeting\/120\/senate\?/.test(u)) return res("SECRETKEY refused", 403);
    if (/committee-meeting\/120\/house\?/.test(u)) return res({ committeeMeetings: [{ eventId: "1", updateDate: "2027-01-03T00:00:00Z" }, { eventId: "2", updateDate: "2026-09-01T00:00:00Z" }] });
    if (/house\/1\?/.test(u)) return res({ committeeMeeting: { eventId: "1", chamber: "House", title: "Chips and semiconductors", date: "2027-01-08T15:00:00Z", meetingStatus: "Scheduled" } });
    if (u === SENATE_HEARINGS_URL) return res(senateXml);
    throw new Error(`unexpected ${u}`);
  };
  const b = await updateHearings({ prior: a.state, nowMs: NOW + 864e5, today: "2027-01-05", covered, env: { CONGRESS_API_KEY: "SECRETKEY" }, fetchImpl: api });
  assert.equal(b.state.rows.length, 2);
  assert.ok(!calls.some((u) => /house\/2\?/.test(u)), "an old meeting is not read");
  assert.ok(!JSON.stringify(b.state).includes("SECRETKEY"));
  // Next day: the unchanged meeting is not read again.
  calls.length = 0;
  await updateHearings({ prior: b.state, nowMs: NOW + 2 * 864e5, today: "2027-01-06", covered, env: { CONGRESS_API_KEY: "SECRETKEY" }, fetchImpl: api });
  assert.ok(!calls.some((u) => /house\/1\?/.test(u)));
  const down = await updateHearings({ prior: b.state, nowMs: NOW + 3 * 864e5, today: "2027-01-07", covered, env: {}, fetchImpl: async () => res("down", 503) });
  assert.deepEqual([down.state.stale, down.state.rows.length, down.state.lastOkDate], [true, 2, "2027-01-05"]);
});

const rule = { ...normalizeDoc({ document_number: "2026-77", type: "Rule", title: "Export Controls on Advanced Computing Integrated Circuits", abstract: "", publication_date: "2026-11-10", agencies: [{ slug: "industry-and-security-bureau", name: "Industry and Security Bureau" }], significant: true, effective_on: "2027-01-11", comments_close_on: "2027-01-05" }) };
Object.assign(rule, tagDoc(rule, covered));
await test("Federal Register: the dates ahead, and a rule is kept until it takes effect", () => {
  assert.deepEqual(datesAhead(rule, TODAY).map((x) => x.what), ["comments", "effective"]);
  assert.equal(foldFederalRegister([rule], { docs: [] }, TODAY).length, 1, "55 days old, still ahead");
  assert.equal(foldFederalRegister([rule], { docs: [] }, "2027-01-12").length, 0);
  const faa = { ...rule, id: "x", why: { NVDA: ["agency:bis"], AMD: ["agency:bis"] } };
  assert.equal(foldFederalRegister([faa], { docs: [] }, TODAY).length, 0, "an agency-only tag is not worth keeping");
});

await test("filing deadlines: due soon, already in, year end, late notice open, past its extra days, cured", () => {
  const f = { reports: [{ form: "10-Q", filed: "2026-08-28" }, { form: "10-Q", filed: "2026-05-29" }], late: [] };
  const due = filingEvent("ABC", { flags: f, quarterEnd: "2026-11-28", fyeMonth: 2, today: TODAY });
  assert.deepEqual([due.date, due.label], ["2027-01-07", "ABC 10-Q due"]);
  assert.equal(filingEvent("ABC", { flags: { ...f, reports: [{ form: "10-Q", filed: "2026-12-20" }, ...f.reports] }, quarterEnd: "2026-11-28", fyeMonth: 2, today: TODAY }), null);
  assert.equal(filingEvent("ABC", { flags: f, quarterEnd: "2026-11-07", fyeMonth: 10, today: TODAY }).label, "ABC 10-K due");
  assert.equal(filingEvent("TSM", { flags: { reports: [{ form: "20-F", filed: "2026-04-10" }] }, quarterEnd: "2026-11-28", today: TODAY }), null, "a foreign filer has no 10-Q");
  const late = { reports: f.reports, late: [{ form: "NT 10-Q", filed: "2026-12-04" }] };
  const open = filingEvent("NVDA", { flags: late, today: TODAY });
  assert.deepEqual([open.date, open.label], [null, "NVDA 10-Q still not filed"]);
  assert.match(open.title, /2026-12-09/);
  assert.equal(filingEvent("NVDA", { flags: late, today: "2026-12-06" }).date, "2026-12-09");
  assert.equal(filingEvent("NVDA", { flags: { ...late, reports: [{ form: "10-Q", filed: "2026-12-30" }, ...f.reports] }, today: TODAY }), null);
});

// A simple chain: a flat 60% implied volatility at two expiries.
const N = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
const curve = (days, vol = 0.6, S = 100) => {
  const expSec = Math.floor(NOW / 1000 / 86400) * 86400 + days * 86400, T = (days + 0.25) / 365.25, rows = { c: [], p: [] };
  for (let K = 50; K <= 160; K += 2.5) {
    const d1 = (Math.log(S / K) + (0.04 + vol * vol / 2) * T) / (vol * Math.sqrt(T)), d2 = d1 - vol * Math.sqrt(T);
    const c = S * N(d1) - K * Math.exp(-0.04 * T) * N(d2), p = c - S + K * Math.exp(-0.04 * T);
    for (const [k, v] of [["c", c], ["p", p]]) if (v > 0.02) rows[k].push({ s: K, b: v * 0.99, a: v * 1.01, l: v, iv: vol, oi: 500, v: 100 });
  }
  return expiryCurve(rows, { spot: S, expSec, nowSec: NOW / 1000, r: 0.04 });
};
const curves = { NVDA: [curve(11), curve(39)], AMD: [curve(11, 0.5), curve(39, 0.5)] };
const hearing = { id: "s-1", chamber: "Senate", date: "2027-01-13", time: "10:00", title: "Export controls on advanced semiconductors", committee: "Senate Banking", witnesses: [], tickers: ["AMD", "NVDA"], why: { AMD: ["topic:chips-export"], NVDA: ["topic:chips-export"] }, url: "https://www.senate.gov/x" };
const base = {
  held: new Set(["NVDA"]), picks: new Set(["LLY"]), watch: new Set(["AMD"]), nowMs: NOW, today: TODAY, curvesOf: (s) => curves[s] || null, startMsOf: eventStartMs,
  hearings: [hearing], docs: [rule], companies: { NVDA: { sub: { flags: { reports: [], late: [{ form: "NT 10-Q", filed: "2026-12-04" }] } } } },
  calendar: { events: [
    { type: "catalyst", symbol: "NVDA", date: "2027-01-12", category: "court", title: "Arraignment in the export case", confidence: "high", sourceTitle: "Reuters", sourceUrl: "https://www.reuters.com/x" },
    { type: "catalyst", symbol: "AAPL", date: "2027-01-12", category: "launch", title: "Not a name on the books" },
    { type: "catalyst", symbol: "LLY", date: "2027-02-20", category: "fda", title: "Too far" },
    { type: "earnings", symbol: "NVDA", date: "2027-01-12" },
  ] },
};
const cards = companyEventCards(base);
await test("cards: only held, Top Picks and watched names, one per event, the option move through the date", () => {
  assert.deepEqual(cards.map((c) => c.sub).sort(), ["court", "filing", "hearing", "rule"]);
  const h = cards.find((c) => c.sub === "hearing");
  assert.deepEqual([h.syms, h.held, h.pick, h.watch, h.sym], [["AMD", "NVDA"], true, false, true, undefined]);
  assert.equal(h.implied.find((x) => x.sym === "NVDA").through, "2027-01-15");
  const mv = h.implied.find((x) => x.sym === "NVDA").toDatePct;
  assert.ok(mv > 7 && mv < 9.5, `about 0.6 x sqrt(11/365) x 0.8 = 8.4%, got ${mv}`);
  assert.equal(h.scenarios[0].moves.NVDA, -(h.implied.find((x) => x.sym === "NVDA").eventPct ?? mv));
  const late = cards.find((c) => c.sub === "filing");
  assert.deepEqual([late.date, late.startMs, late.implied.length, late.scenarios.length], [null, null, 0, 0]);
  assert.deepEqual([cards.find((c) => c.sub === "rule").date, cards.find((c) => c.sub === "rule").label], ["2027-01-11", "Rule takes effect"]);
  assert.ok(companyEventCards({ ...base, held: new Set(), picks: new Set(), watch: new Set() }).length === 0);
});
await test("an event after the bell on an expiry day is read from the next expiry", () => {
  const at = (time) => companyEventCards({ ...base, hearings: [], docs: [], companies: {}, calendar: { events: [{ type: "catalyst", symbol: "NVDA", date: "2027-01-15", time, category: "conference", title: "Keynote", confidence: "high" }] } })[0].implied[0].through;
  assert.deepEqual([at("10:00 ET"), at(undefined), at("16:00 ET"), at("17:30 ET")], ["2027-01-15", "2027-01-15", "2027-02-12", "2027-02-12"]);
});
await test("caps: at most four of a kind, the ones naming the company first", () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ ...hearing, id: `h${i}`, date: `2027-01-${String(5 + i).padStart(2, "0")}`, ...(i === 8 ? { why: { NVDA: ["name"], AMD: [] } } : {}) }));
  const out = companyEventCards({ ...base, hearings: many });
  const hs = out.filter((c) => c.sub === "hearing");
  assert.equal(hs.length, COMPANY_EVENT_LIMITS.perKind.hearing);
  assert.ok(hs.some((c) => c.id.includes("h8")));
  assert.equal(companyEvents({ focus: new Set(["NVDA"]), today: TODAY, hearings: many }).length, 9);
});

const all = buildEventCards({ calendar: { events: [{ type: "fomc", date: "2027-01-06", time: "14:00 ET" }] }, chains: {}, company: cards, nowIso: new Date(NOW).toISOString() });
await test("desk: sorted with the macro cards, the any-day card last", () => {
  assert.equal(all.length, 5);
  assert.equal(all[all.length - 1].sub, "filing");
  assert.ok(all.findIndex((c) => c.kind === "fomc") < all.findIndex((c) => c.sub === "court"));
});
await test("book: each named stock moves by its own size, nothing else moves; no trade idea comes from a company card", () => {
  const BR = { pnlOf: (p, move, _d, iv) => p.usd * move + iv * 1e6 };
  const h = all.find((c) => c.sub === "hearing");
  const eff = bookEffect(h, { pos: [{ id: "1", symbol: "NVDA", src: "e", usd: 10000 }, { id: "2", symbol: "JPM", src: "e", usd: 10000 }], BR });
  assert.equal(eff[0].trades, 1);
  assert.equal(eff[0].pnl_usd, Math.round(10000 * h.scenarios[0].moves.NVDA / 100));
  const near = { ...h, startMs: NOW + 3600e3 };
  assert.deepEqual(buildSuggestions({ cards: [near], chains: {}, book: null, journal: [], odds: null, nowIso: new Date(NOW).toISOString(), riskUsd: 10000, status: {} }), []);
});
await test("written read: the numbers a company card holds pass, others fail; macro cards go first", async () => {
  const h = all.find((c) => c.sub === "hearing");
  const mv = h.implied[0].toDatePct;
  assert.equal(numbersCheck(`Options price a move of ${mv}% by then.`, h).ok, true);
  assert.equal(numbersCheck("Options price a move of 33% by then.", h).ok, false);
  assert.ok(!("startMs" in readInput(h)));
  let seen = null;
  const five = Array.from({ length: 6 }, (_, i) => ({ ...h, id: `company|x${i}`, startMs: NOW + 1000 }));
  await eventReadPass({ cards: [...five, { id: "fomc|2027-01-05", kind: "fomc", label: "Fed decision", startMs: NOW + 5000, scenarios: [] }], today: TODAY, nowIso: new Date(NOW).toISOString(), env: {}, model: "m", deps: { client: { generateContent: async (r) => { seen = r.contents; return { text: '{"items":[]}' }; } } } });
  assert.ok(seen.includes("fomc|2027-01-05") && seen.split("\n").length === 6);
});
await test("journal: what was said, then each stock's move; a postponed event is dropped", () => {
  const j1 = updateEventJournal(null, { cards: all, nowIso: new Date(NOW).toISOString(), todayEt: TODAY });
  const id = all.find((c) => c.sub === "hearing").id;
  assert.ok(j1.entries.find((e) => e.id === id).predicted.implied.length === 2);
  assert.ok(!j1.entries.some((e) => e.sub === "filing"), "a card with no date is not journaled");
  const day = (i) => new Date(Date.parse("2027-01-04T12:00:00Z") + i * 864e5).toISOString().slice(0, 10);
  const bars = { NVDA: Array.from({ length: 20 }, (_, i) => ({ t: day(i), c: i < 9 ? 100 : 108 })), SPY: Array.from({ length: 20 }, (_, i) => ({ t: day(i), c: 600 })) };
  const j2 = updateEventJournal({ entries: j1.entries }, { cards: [], nowIso: "2027-01-22T22:00:00Z", todayEt: "2027-01-22", bars });
  const e = j2.entries.find((x) => x.id === id);
  assert.equal(e.moves.NVDA.duringPct, 8);
  assert.equal(e.outcome, undefined);
  assert.ok(journalSummary(j2.entries).company.n >= 1);
  const j3 = updateEventJournal({ entries: j1.entries }, { cards: all.filter((c) => c.id !== id), nowIso: new Date(NOW + 864e5).toISOString(), todayEt: "2027-01-05" });
  assert.ok(!j3.entries.some((x) => x.id === id));
});
console.log(`company-events-smoke: ${passed} passed`);
