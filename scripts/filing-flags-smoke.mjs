#!/usr/bin/env node
// Offline checks for the filing red flags (lib/filing-flags.mjs): the filing
// list from a submissions file, the report reader's sentences (two are copied
// from real 10-Qs), the build step, what the site shows and what the valuation
// umbrella reads. Run: node scripts/filing-flags-smoke.mjs

import assert from "node:assert/strict";
import { scanReport, flagRowsOf, controlsSection, refreshFilingFlags, buildFilingFlags, filingFlagsFor, governanceFromFlags, legalPossibleRead, filingFlagsEnabled, sentencesOf, FILING_FLAGS_VERSION, FILING_FLAG_RULES, FILING_FLAGS_KEY } from "../lib/filing-flags.mjs";
import { readSubmissions } from "../lib/corporate-structure/collector.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";

let n = 0;
const jobs = [];
const ok = (name, fn) => jobs.push([name, fn]);
const NOW = Date.parse("2026-12-22T15:00:00Z");
const doc = (item, body, head = "Item 4. Controls and Procedures") => `<html><body><ix:header><ix:hidden>x</ix:hidden></ix:header>
<table><tr><td>${head}</td><td>54</td></tr><tr><td>Item 1. Legal Proceedings</td></tr></table>
<p>${item || "Revenue rose."}</p>
<div><span>${head}</span></div>${body}<p>PART II. OTHER INFORMATION</p><p>Item 1. Legal Proceedings</p><p>None.</p></body></html>`;
const p = (...x) => x.map((t) => `<p>${t}</p>`).join("");

const GOOD = p("Based on their evaluation as of July 26, 2026, the Company&#8217;s management, including our Chief Executive Officer and Chief Financial Officer, has concluded that our disclosure controls and procedures (as defined in Rule 13a-15(e) and Rule 15d-15(e) under the Securities Exchange Act of 1934, as amended) were effective to provide reasonable assurance.",
  "There were no changes in our internal control over financial reporting that have materially affected it.",
  "A control system, no matter how well designed and operated, can provide only reasonable, not absolute, assurance.");
// The sentence below is from a real 10-Q for the quarter to October 31, 2026.
const BAD = p("Based on this evaluation, management concluded that disclosure controls and procedures were not effective as of October 31, 2026 because of the previously disclosed material weaknesses in internal control over financial reporting: inadequate segregation of duties, insufficient accounting and reporting personnel, and limited formal written accounting and financial close procedures.",
  "A material weakness is a deficiency, or a combination of deficiencies, in internal control.",
  "The material weaknesses identified relate to our revenue process and have not been remediated.");

ok("controls effective reads as effective, with no quote", () => {
  const r = scanReport(doc("", GOOD));
  assert.equal(r.controls, "effective"); assert.equal(r.controlsQuote, null); assert.equal(r.goingConcern, false);
});
ok("controls not effective reads as such even when the weakness was 'previously disclosed'", () => {
  const r = scanReport(doc("", BAD));
  assert.equal(r.controls, "not-effective"); assert.match(r.controlsQuote, /^Based on this evaluation, management concluded/); assert.ok(r.controlsQuote.length <= 320);
  assert.match(r.weaknessQuote, /relate to our revenue process/);
});
ok("annual report wording: Item 9A, a split heading and ineffective internal control", () => {
  const body = p("Our Chief Executive Officer and Chief Financial Officer concluded that, due to the material weaknesses described below, our disclosure controls and procedures were, as of June 30, 2026, not effective.", "Management concluded that our internal control over financial reporting was ineffective.");
  assert.equal(scanReport(doc("", body, "Item 9A. Controls and Procedures")).controls, "not-effective");
  assert.equal(scanReport(`<p>Item 9A.</p><p>Controls and Procedures</p>${body}<p>Item 9B. Other Information</p>`).controls, "not-effective");
  assert.equal(scanReport(`<p>ITEM 15. CONTROLS AND PROCEDURES</p>${GOOD}<p>Item 16A. Audit committee financial expert</p>`).controls, "effective", "20-F");
});
ok("a risk factor's 'if our controls are not effective' is not a finding", () => {
  const risk = "If our internal control over financial reporting is not effective, investors could lose confidence. In the past, we concluded that our internal control over financial reporting was not effective, and it has since been remediated.";
  assert.equal(scanReport(doc(risk, GOOD)).controls, "effective");
  assert.equal(scanReport(`<p>${risk}</p>`).controls, "unclear");
});
ok("a fixed weakness named beside a clean conclusion stays effective", () => {
  const body = p("As of December 31, 2025, we had previously concluded that our disclosure controls and procedures were not effective.", "Management has concluded that our disclosure controls and procedures were effective as of September 30, 2026.");
  assert.equal(scanReport(doc("", body)).controls, "effective");
});
ok("no controls item: only a stated conclusion counts", () => {
  assert.equal(scanReport(p("Management concluded that the Firm's disclosure controls and procedures were effective.")).controls, "effective");
  assert.equal(scanReport(p("Amendment No. 1 adds Part III.")).controls, "unclear");
});
ok("going concern: stated doubt counts, the accounting policy line and an alleviated doubt do not", () => {
  // From a real 10-Q (October 31, 2026).
  assert.equal(scanReport(doc("These conditions raise substantial doubt about the Company&#8217;s ability to continue as a going concern within one year after the issuance of these financial statements.", BAD)).goingConcern, true);
  assert.equal(scanReport(doc("Management evaluates whether there are conditions or events that raise substantial doubt about the Company's ability to continue as a going concern.", GOOD)).goingConcern, false);
  assert.equal(scanReport(doc("Management's plans have been alleviated the substantial doubt about our ability to continue as a going concern.", GOOD)).goingConcern, false);
  assert.equal(scanReport(doc("Failure to refinance could raise substantial doubt about our ability to continue as a going concern.", GOOD)).goingConcern, false);
  assert.equal(scanReport(doc("The warrants were weighted between a going concern scenario and an IPO scenario.", GOOD)).goingConcern, false);
});
ok("legal losses called reasonably possible and possibly material: the statement counts, a denial, the policy line and tax lines do not", () => {
  const yes = (t) => assert.ok(legalPossibleRead([t]), t), no = (t) => assert.equal(legalPossibleRead([t]), null, t);
  yes("We believe fines or penalties from these investigations are reasonably possible and could be material to our results.");
  yes("We are not currently able to estimate the reasonably possible losses from this litigation, which could be material.");
  yes("It is reasonably possible that an adverse outcome in one or more of these proceedings could have a material adverse effect on our results in a period.");
  no("The amount of reasonably possible losses from legal proceedings would not have a material effect on our financial position.");
  no("There are other matters in which the Firm has determined a loss to be reasonably possible, but the Firm does not believe, based on current knowledge and after consultation with counsel, that such losses could have a material adverse effect on its statements from legal proceedings.");
  no("We disclose a claim when it is at least reasonably possible that a loss could be material.");
  no("It is reasonably possible that unrecognized tax benefits from audit settlements could change by a material amount.");
  no("Lawsuits could have a material adverse effect on our business.");
  const r = scanReport(doc("Fines or penalties are reasonably possible and could be material.", GOOD));
  assert.match(r.legalPossible, /could be material/); assert.equal(scanReport(doc("", GOOD)).legalPossible, null);
  const scans = { "0000000001-26-000900": { ...r, filed: "2026-11-20", form: "10-Q" } };
  const f = filingFlagsFor(company([["10-Q", "2026-11-20", "0000000001-26-000900", "q3.htm"]]), { scans }, { nowMs: NOW });
  assert.equal(f.legalPossible.filed, "2026-11-20"); assert.equal(f.level, "clear", "a warning about a loss is not a red flag");
});
ok("the contents page never wins over the item itself", () => {
  const s = controlsSection(["Item 4. Controls and Procedures", "54", "Item 1. Legal Proceedings", "x", "Item 4. Controls and Procedures", "Our disclosure controls were effective. ".repeat(5), "PART II"]);
  assert.match(s, /were effective/);
  assert.equal(sentencesOf("Acme Inc. was late. It filed in the U.S. on time.").length, 2);
});

const subs = (rows) => ({ cik: "1", name: "Acme", tickers: ["ACME"], filings: { recent: { form: rows.map((r) => r[0]), filingDate: rows.map((r) => r[1]), accessionNumber: rows.map((r, i) => r[2] || `0000000001-26-${String(i).padStart(6, "0")}`), primaryDocument: rows.map((r) => (r[3] === undefined ? "d.htm" : r[3])), items: rows.map((r) => r[4] || "") } } });
const ROWS = [["8-K", "2026-12-01", null, "a.htm", "4.01,9.01"], ["10-Q", "2026-11-20", "0000000001-26-000900", "q3.htm"], ["NT 10-Q", "2026-11-10", null, "nt.htm"], ["8-K", "2026-09-15", null, "b.htm", "4.02"], ["8-K", "2026-08-15", null, "c.htm", "2.02,9.01"], ["10-Q", "2026-08-09", "0000000001-26-000800", "q2.htm"], ["10-K", "2026-02-20", "0000000001-26-000100", "k.htm"], ["NT 10-K", "2024-03-01", null, "old.htm"]];
const company = (rows) => ({ symbol: "ACME", cik: "0000000001", sub: { at: "2026-12-22T14:00:00Z", ...readSubmissions(subs(rows), "0000000001", NOW) } });

ok("the filing list keeps late notices, auditor and withdrawn-statement 8-Ks and the newest reports, 400 days back", () => {
  const f = company(ROWS).sub.flags;
  assert.deepEqual(f.late.map((x) => x.form), ["NT 10-Q"]); assert.equal(f.auditor.length, 1); assert.equal(f.restated.length, 1);
  assert.deepEqual(f.reports.map((x) => x.file), ["q3.htm", "q2.htm", "k.htm"]);
  assert.deepEqual(flagRowsOf(null), { late: [], auditor: [], restated: [], reports: [] });
});

ok("the build step reads each newest report once, falls back when it is unclear, and never asks another host", async () => {
  const asked = [];
  const pages = { "q3.htm": p("Amendment only."), "q2.htm": doc("", BAD) };
  const fetchImpl = async (url) => { asked.push(url); const f = url.split("/").pop(); return { ok: !!pages[f], status: pages[f] ? 200 : 404, headers: new Headers(), text: async () => pages[f] || "" }; };
  const companies = { ACME: company(ROWS) };
  const one = await refreshFilingFlags({ companies, symbols: ["ACME", "NONE"], fetchImpl, gapMs: 0, nowMs: NOW });
  assert.equal(one.stats.read, 2); assert.equal(one.state.version, FILING_FLAGS_VERSION); assert.equal(one.stats.waiting, 0);
  assert.ok(asked.every((u) => u.startsWith("https://www.sec.gov/Archives/edgar/data/1/")));
  const two = await refreshFilingFlags({ prior: one.state, companies, symbols: ["ACME"], fetchImpl, gapMs: 0, nowMs: NOW });
  assert.equal(two.stats.requests, 0, "a read report is not read again");
  const b = buildFilingFlags(two.state, companies, ["ACME", "NONE"], { nowMs: NOW }).ACME;
  assert.equal(b.level, "serious"); assert.equal(b.weaknessOpen, true); assert.equal(b.report.form, "10-Q"); assert.equal(b.report.filed, "2026-08-09");
  assert.deepEqual(b.items.map((x) => x.kind), ["controls", "restated", "late", "auditor"]);
  assert.equal(b.items.find((x) => x.kind === "late").cured, "2026-11-20"); assert.equal(b.lateOpen, false);
  assert.match(b.items[0].link, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1\/000000000126000800\/q2\.htm$/);
  // A budget of one read: the rest waits for the next build.
  const cap = await refreshFilingFlags({ companies: { ACME: company(ROWS), BETA: { ...company(ROWS), symbol: "BETA" } }, symbols: ["ACME", "BETA"], fetchImpl, gapMs: 0, maxDocs: 1, nowMs: NOW });
  assert.equal(cap.stats.requests, 1); assert.equal(cap.stats.waiting, 2);
});
ok("a failed read is kept as failed and tried again a day later, three times at most", async () => {
  const companies = { ACME: company([["10-Q", "2026-11-20", "0000000001-26-000900", "q3.htm"]]) };
  const fetchImpl = async () => ({ ok: false, status: 503, headers: new Headers(), text: async () => "" });
  let prior = null, t = NOW;
  for (let i = 0; i < 5; i++) { const r = await refreshFilingFlags({ prior, companies, symbols: ["ACME"], fetchImpl, gapMs: 0, nowMs: t }); prior = r.state; t += 86400000; if (i >= 3) assert.equal(r.stats.requests, 0, `try ${i + 1}`); }
  const b = filingFlagsFor(companies.ACME, prior.docs.ACME, { nowMs: NOW });
  assert.equal(b.level, "unread"); assert.equal(b.controls, null);
});
ok("a version 1 read keeps its flag while its report waits for the new read, and after that read fails", async () => {
  const acc = "0000000001-26-000900";
  const companies = { ACME: company([["10-Q", "2026-11-20", acc, "q3.htm"]]) };
  const v1 = { version: 1, docs: { ACME: { at: "2026-12-01T00:00:00Z", scans: { [acc]: { form: "10-Q", filed: "2026-11-20", at: "2026-12-01T00:00:00Z", controls: "not-effective", controlsQuote: "Not effective.", goingConcern: false } } } } };
  const wait = await refreshFilingFlags({ prior: v1, companies, symbols: ["ACME"], fetchImpl: null, gapMs: 0, maxDocs: 0, nowMs: NOW });
  assert.equal(wait.stats.waiting, 1); assert.equal(filingFlagsFor(companies.ACME, wait.state.docs.ACME, { nowMs: NOW }).weaknessOpen, true);
  let prior = v1, asked = 0;
  const down = async () => { asked += 1; return { ok: false, status: 503, headers: new Headers(), text: async () => "" }; };
  for (let i = 0; i < 5; i++) prior = (await refreshFilingFlags({ prior, companies, symbols: ["ACME"], fetchImpl: down, gapMs: 0, nowMs: NOW + i * 86400000 })).state;
  assert.equal(asked, 3, "three tries at the new read, then it is left alone"); assert.equal(filingFlagsFor(companies.ACME, prior.docs.ACME, { nowMs: NOW }).weaknessOpen, true);
  const good = await refreshFilingFlags({ prior: v1, companies, symbols: ["ACME"], fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => doc("", p("Our disclosure controls and procedures were effective.")) }), gapMs: 0, nowMs: NOW });
  assert.equal(good.stats.read, 1); assert.notEqual(good.state.docs.ACME.scans[acc].legalPossible, undefined);
});
ok("levels: clear, watch, a report still late, and no list yet", () => {
  const scans = { "0000000001-26-000900": { controls: "effective", goingConcern: false, filed: "2026-11-20", form: "10-Q" } };
  const clean = [["10-Q", "2026-11-20", "0000000001-26-000900", "q3.htm"]];
  const clear = filingFlagsFor(company(clean), { scans }, { nowMs: NOW });
  assert.equal(clear.level, "clear"); assert.match(clear.read, /No red flags: its 10-Q filed 2026-11-20/); assert.deepEqual(clear.items, []);
  assert.equal(filingFlagsFor(company([...clean, ["8-K", "2026-10-01", null, "a.htm", "4.01"]]), { scans }, { nowMs: NOW }).level, "watch");
  const late = filingFlagsFor(company([["NT 10-K", "2026-12-15", null, "nt.htm"], ...clean]), { scans }, { nowMs: NOW });
  assert.equal(late.level, "serious"); assert.equal(late.lateOpen, true); assert.match(late.read, /10-K would be late/);
  assert.equal(filingFlagsFor({ cik: "1", sub: { at: "x" } }, null), null, "the Leadership state from before this change");
});
ok("the umbrella reads 0.9 points and capped odds; an auditor change alone keeps 0.25", () => {
  assert.equal(governanceFromFlags(null), null); assert.equal(governanceFromFlags({ items: [] }), null);
  const g = governanceFromFlags({ items: [{ kind: "controls", open: true, date: "2026-08-09", label: "x" }, { kind: "late", open: false, date: "2026-11-10", label: "y" }] });
  assert.equal(g.erp, FILING_FLAG_RULES.erp); assert.equal(g.odds, 8); assert.deepEqual(g.kinds, ["controls"]);
  assert.equal(governanceFromFlags({ items: [{ kind: "auditor", open: false, date: "2026-08-09", label: "x" }] }).erp, 0.25);
  const all = governanceFromFlags({ items: ["controls", "concern", "restated", "late", "auditor"].map((kind) => ({ kind, open: true, date: "2026-08-09", label: kind })) });
  assert.equal(all.odds, FILING_FLAG_RULES.oddsCap);
});
ok("the state is Owner-only, an optional build file, and has a switch", () => {
  assert.equal(isPremiumKey(FILING_FLAGS_KEY), true);
  assert.ok([...OPTIONAL_BAKE_KEYS].includes(FILING_FLAGS_KEY));
  const d = ownerSettingDef("FILING_FLAGS"); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build");
  assert.equal(filingFlagsEnabled({}), true); for (const v of ["0", "off", "false"]) assert.equal(filingFlagsEnabled({ FILING_FLAGS: v }), false);
});

let failed = 0;
for (const [name, fn] of jobs) {
  try { await fn(); n++; } catch (err) { failed++; console.error(`FAIL ${name}\n  ${err.message}`); }
}
console.log(`${n} filing red flag checks passed${failed ? `, ${failed} failed` : ""}`);
process.exit(failed ? 1 : 0);
