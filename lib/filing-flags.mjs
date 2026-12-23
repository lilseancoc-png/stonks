// Reporting red flags from a company's own SEC filings (2026-12-22, owner:
// "implement 1-4", item 2 of the fundamentals research). Rules only, no AI.
//
// Five signs, all from SEC EDGAR:
//   late       a Form 12b-25 notice (NT 10-Q, NT 10-K, NT 20-F): the company
//              told the SEC it will miss a report's due date
//   restated   8-K item 4.02: past financial statements can no longer be
//              relied on
//   auditor    8-K item 4.01: the auditor changed
//   controls   the newest 10-Q / 10-K / 20-F says its disclosure controls or
//              its internal control over financial reporting are not effective
//              (a material weakness that has not been fixed yet)
//   (not a flag) the newest report calls legal losses or fines reasonably
//              possible and possibly material (`legalPossible`, look-ahead fix
//              7): the umbrella's worse case then takes 1% of market value
//              when no filing or story gives a size
//   concern    the newest report says there is substantial doubt about its
//              ability to continue as a going concern
//
// The filing list comes from the Leadership collector's stored submissions
// (`sub.flags`, lib/corporate-structure/collector.mjs), so this adds no
// submissions download. The only new download is the newest quarterly or annual
// report itself, once per new report, a few companies a build.
//
// Shown on the stock page, the Valuation lab and the MCP, and read by the
// valuation umbrella's legal and governance factor. It blocks nothing and is
// not in a grade. FILING_FLAGS=0 stops the reads and attaches nothing.

import { archiveUrl, htmlToLines } from "./labs/filing-text.mjs";

export const FILING_FLAGS_KEY = "filing-flags-state.json";
// Raise it when the reading rules change: every stored report is read again.
// 2: also reads whether legal losses are called possible and possibly material.
export const FILING_FLAGS_VERSION = 2;
export const FILING_FLAGS_LOOKBACK_DAYS = 400;
const DAY = 86400000;
const SEC_HOST = "www.sec.gov";
const PERIODIC = /^(10-K|10-Q|20-F|40-F|10-KT|10-QT)(\/A)?$/;
const LATE = /^NT[ -](10-K|10-Q|20-F)(\/A)?$/;

export const filingFlagsEnabled = (env = process.env) => !/^(?:0|off|false|no)$/i.test(String(env.FILING_FLAGS ?? "").trim());

// ── The filing list ──────────────────────────────────────────────────────────
// `rows` = [{ form, filed, acc, file, items }] from the submissions file,
// newest first or not. Kept small: it rides the Leadership state.
export function flagRowsOf(rows, nowMs = Date.now()) {
  const within = (x, days) => x?.filed && nowMs - Date.parse(x.filed) <= days * DAY;
  const newest = (list) => [...list].sort((a, b) => String(b.filed).localeCompare(String(a.filed)));
  const slim = (x, extra = {}) => ({ form: x.form, filed: x.filed, acc: x.acc, file: x.file || null, ...extra });
  const list = (rows || []).filter((x) => x && x.form && x.acc && within(x, FILING_FLAGS_LOOKBACK_DAYS));
  return {
    late: newest(list.filter((x) => LATE.test(x.form))).slice(0, 4).map((x) => slim(x)),
    auditor: newest(list.filter((x) => /^8-K/.test(x.form) && /\b4\.01\b/.test(x.items || ""))).slice(0, 3).map((x) => slim(x)),
    restated: newest(list.filter((x) => /^8-K/.test(x.form) && /\b4\.02\b/.test(x.items || ""))).slice(0, 3).map((x) => slim(x)),
    reports: newest(list.filter((x) => PERIODIC.test(x.form) && x.file)).slice(0, 6).map((x) => slim(x)),
  };
}

// ── Reading a report ─────────────────────────────────────────────────────────
const ABBREV = /\b(Inc|Corp|Co|Ltd|No|Mr|Ms|Mrs|Dr|vs|St|Jr|Sr|U\.S|N\.V|S\.A|Rule|Sec)\.(?=\s)/g;
export function sentencesOf(text) {
  return String(text || "").replace(ABBREV, "$1").split(/(?<=[.!?])["')\]”’]*\s+(?=["'(“]?[A-Z])/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}
const SUBJECT = /\b(disclosure controls|internal controls? over financial reporting|internal control system|our controls)\b/i;
const NOT_EFFECTIVE = /\b(?:was|were|is|are|been|be)(?:,[^,.;]{0,50},)?\s+not\b(?!\s+only)[^.;,]{0,40}\beffective\b|\b(?:was|were|is|are)\s+ineffective\b|\bnot\s+(?:operating|designed)\s+effectively\b|\bdid\s+not\s+maintain\s+effective\b/i;
const EFFECTIVE = /\b(?:was|were|is|are)\b[^.;]{0,60}\beffective\b|\bmaintained,?\s+(?:in\s+all\s+material\s+respects,?\s+)?effective\b/i;
// A risk factor's "if our controls are not effective" is not a finding.
const HYPOTHETICAL = /\b(if|may|might|could|would|unless|whether|should|cannot assure|no assurance|cannot guarantee|in the event|fail(?:s|ure)? to|unable to)\b/i;
// A sentence about an earlier conclusion ("we previously concluded ... were
// not effective"). "Previously disclosed material weaknesses" is NOT past: it
// is how an open weakness is usually named.
const PAST = /\b(previously\s+(?:concluded|reported|determined|assessed)|had\s+(?:previously\s+)?concluded|in\s+prior\s+(?:periods?|years?|quarters?)|in\s+the\s+past|since\s+been\s+remediated)\b/i;
const CONCERN = /\bsubstantial\s+doubt\b[^.]{0,160}\bgoing\s+concern\b/i;
const CONCERN_VERB = /\b(raises?|raised|cast(?:s)?|creates?|there\s+is|there\s+was|exists?|existed|indicates?|has|have|do(?:es)?\s+not\s+alleviate|not\s+been\s+alleviated)\b/i;
const CONCERN_NO = /\b(whether|if|could|may|might|would|evaluat\w+|assess\w*|did\s+not\s+(?:identify|raise)|do(?:es)?\s+not\s+raise|not\s+raise|no\s+(?:conditions|events|substantial\s+doubt|such)|not\s+exist|(?:has|have|had|is|are|was|were)\s+(?:been\s+)?alleviated|no\s+longer)\b/i;
const quote = (s, max = 320) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length <= max ? t : `${t.slice(0, max - 3).replace(/\s+\S*$/, "")}...`; };

// Legal losses called reasonably possible and possibly material, with no size.
const LOSS_POSSIBLE = /\breasonably\s+possible\b/i;
const LOSS_LEGAL = /\b(legal|litigation|lawsuits?|proceedings?|investigations?|settlements?|judgments?|claims?|fines?|penalt(?:y|ies)|forfeitures?|contingenc(?:y|ies))\b/i;
const LOSS_MATERIAL = /\b(?:could|may|might|would)\b[^.;]{0,60}\bmaterial(?:ly)?\b/i;
const LOSS_NOT = /\b(?:not|nor|no|neither|unlikely|remote|without)\b[^.;]{0,90}\bmaterial|\b(?:do|does|did)\s+not\s+(?:currently\s+)?(?:believe|expect|anticipate)\b[^.;]{0,240}\bmaterial|\bimmaterial\b/i;
const LOSS_OTHER = /\b(unrecognized tax|tax (?:benefits?|positions?)|goodwill|impairment|valuation allowance|credit loss(?:es)?|loan loss(?:es)?|use of estimates)\b/i;
// The accounting policy itself ("we disclose a loss when it is reasonably
// possible"), not a statement about a case.
const LOSS_POLICY = /\b(?:if|when|whether|unless|where)\b[^.;]{0,140}\breasonably\s+possible\b/i;
// "not able to estimate the loss, which could be material" is not a denial.
const UNABLE = /\bnot\s+(?:(?:currently|yet|presently|reasonably)\s+)*(?:able|possible|feasible)\s+to\s+(?:reasonably\s+)?(?:estimate|determine|predict|quantify)\b/gi;
export function legalPossibleRead(sentences) {
  const s = sentences.find((x) => LOSS_POSSIBLE.test(x) && LOSS_LEGAL.test(x) && LOSS_MATERIAL.test(x) && !LOSS_POLICY.test(x) && !LOSS_NOT.test(x.replace(UNABLE, "unable to estimate")) && !LOSS_OTHER.test(x));
  return s ? quote(s) : null;
}

const HEAD = /^(?:part\s+i+\s*[-,.:]?\s*)?item\s*(?:4|9a|15)(?:\s*\(?t\)?)?\s*[-.:]*\s*(?:disclosure\s+)?controls\s+and\s+procedures/i;
const HEAD_ITEM = /^(?:part\s+i+\s*[-,.:]?\s*)?item\s*(?:4|9a|15)(?:\s*\(?t\)?)?\s*[-.:]*$/i;
const NEXT_ITEM = /^(?:part\s+i+\b|item\s*\d+[a-z]?\s*[-.:(]?)/i;
// The Controls and Procedures item. The contents page matches too, so the
// longest candidate wins; null when no heading is found.
export function controlsSection(lines) {
  const norm = (l) => String(l).replace(/[‐-―−]/g, "-");
  let best = null;
  for (let i = 0; i < lines.length; i++) {
    const h = norm(lines[i]);
    let from = -1;
    if (h.length <= 200 && HEAD.test(h)) from = h.length > 60 ? i : i + 1;
    else if (HEAD_ITEM.test(h) && /^(?:disclosure\s+)?controls\s+and\s+procedures/i.test(norm(lines[i + 1] || ""))) from = i + 2;
    if (from < 0) continue;
    let end = Math.min(lines.length, from + 160);
    for (let j = Math.max(from, i + 1); j < end; j++) if (lines[j].length <= 160 && NEXT_ITEM.test(norm(lines[j]))) { end = j; break; }
    const text = lines.slice(from, end).join(" ");
    if (!best || text.length > best.length) best = text;
  }
  return best && best.length >= 120 ? best.slice(0, 40000) : null;
}

// One verdict on the controls from a list of sentences.
function controlsRead(sentences, { strict }) {
  const about = sentences.filter((s) => SUBJECT.test(s));
  const definite = (s) => !HYPOTHETICAL.test(s.replace(/\bmay\s+\d/gi, " ")) || /\bconclud(?:ed|es)\b/i.test(s);
  const bad = about.filter((s) => NOT_EFFECTIVE.test(s) && definite(s) && !PAST.test(s) && (!strict || /\bconclud(?:ed|es)\b/i.test(s)));
  const good = about.filter((s) => EFFECTIVE.test(s) && !NOT_EFFECTIVE.test(s) && definite(s) && (!strict || /\bconclud(?:ed|es)\b/i.test(s)));
  if (bad.length) return { controls: "not-effective", controlsQuote: quote(bad[0]) };
  if (good.length) return { controls: "effective", controlsQuote: null };
  return { controls: "unclear", controlsQuote: null };
}

// A report's HTML (or plain text) -> { controls, controlsQuote, weaknessQuote, goingConcern, concernQuote, legalPossible }.
export function scanReport(html) {
  const lines = htmlToLines(html);
  const section = controlsSection(lines);
  const all = lines.join(" ");
  let c = section ? controlsRead(sentencesOf(section), { strict: false }) : { controls: "unclear", controlsQuote: null };
  // No readable section (a bank's cross-reference, an unusual heading): the
  // whole report, but only a sentence that states management's conclusion.
  const allSentences = sentencesOf(all);
  if (c.controls === "unclear") c = controlsRead(allSentences, { strict: true });
  let weaknessQuote = null;
  if (c.controls === "not-effective") {
    const w = sentencesOf(section || all).find((s) => /\bmaterial weakness(?:es)?\b/i.test(s) && s !== c.controlsQuote && !/\bmaterial weakness is (?:a|defined)\b/i.test(s) && !HYPOTHETICAL.test(s) && /\b(identif\w+|exist\w*|related? to|continue\w*|not (?:yet )?(?:been )?remediated|did not)\b/i.test(s));
    weaknessQuote = w ? quote(w) : null;
  }
  const doubt = allSentences.find((s) => CONCERN.test(s) && CONCERN_VERB.test(s) && !CONCERN_NO.test(s) && /\b(our|its|the\s+(?:company|group|registrant|partnership)(?:['’]s)?|we)\b/i.test(s));
  return { ...c, weaknessQuote, goingConcern: !!doubt, concernQuote: doubt ? quote(doubt) : null, legalPossible: legalPossibleRead(allSentences), chars: all.length };
}

// ── The build step ───────────────────────────────────────────────────────────
// `companies` = the Leadership state's `companies` (symbol -> { cik, sub.flags }).
// Reads the newest report of a few companies, oldest read first; a report whose
// controls sentence is not found (a 10-K/A, a 40-F wrapper) falls back to the one
// before it. Never throws. Returns { state, stats }.
export async function refreshFilingFlags({
  prior = null, companies = {}, symbols = [], fetchImpl = globalThis.fetch, userAgent = "Mingstreet research (mingstreet.app)",
  maxDocs = 12, deadlineMs = 60_000, maxBytes = 40e6, gapMs = 200, nowMs = Date.now(),
} = {}) {
  // Version 1 reads stay in use until each report is read again for the loss
  // sentence, so no red flag disappears while the list is worked through.
  const priorDocs = (prior?.version === FILING_FLAGS_VERSION || prior?.version === 1) && prior.docs && typeof prior.docs === "object" ? prior.docs : {};
  const docs = {};
  for (const s of symbols) if (priorDocs[s]) docs[s] = { ...priorDocs[s], scans: { ...(priorDocs[s].scans || {}) } };
  const started = Date.now();
  const at = new Date(nowMs).toISOString();
  const stats = { covered: 0, read: 0, waiting: 0, requests: 0, errors: [] };
  const wanted = (sym) => {
    const reports = companies[sym]?.sub?.flags?.reports || [];
    const scans = docs[sym]?.scans || {};
    for (const r of reports.slice(0, 3)) {
      const s = scans[r.acc];
      if (!s) return r;
      if (s.failed) { if (s.failed < 3 && nowMs - Date.parse(s.at || 0) >= 20 * 3600000) return r; continue; }
      if (s.legalPossible === undefined && (s.reread || 0) < 3) return r;
      if (s.controls !== "unclear") return null;
    }
    return null;
  };
  const get = async (url) => {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== SEC_HOST) throw new Error("Source host not permitted");
    if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
    stats.requests++;
    const res = await fetchImpl(url, { headers: { "user-agent": userAgent, accept: "text/html,*/*" }, signal: AbortSignal.timeout(25_000) });
    if (!res.ok) throw new Error(`SEC HTTP ${res.status}`);
    if (Number(res.headers?.get?.("content-length")) > maxBytes) throw new Error("document too large");
    const body = await res.text();
    if (body.length > maxBytes) throw new Error("document too large");
    if (/Request Rate Threshold Exceeded|Undeclared Automated Tool/i.test(body.slice(0, 4000))) throw new Error("SEC rate page");
    return body;
  };
  const queue = symbols.filter((s) => companies[s]?.cik && companies[s]?.sub?.flags);
  stats.covered = queue.length;
  queue.sort((a, b) => String(docs[a]?.at || "").localeCompare(String(docs[b]?.at || "")) || a.localeCompare(b));
  outer: for (const sym of queue) {
    for (let tries = 0; tries < 2; tries++) {
      const r = wanted(sym);
      if (!r) break;
      if (stats.requests >= maxDocs || Date.now() - started > deadlineMs) { break outer; }
      docs[sym] ||= { scans: {} };
      docs[sym].at = at;
      try {
        const scan = scanReport(await get(archiveUrl(companies[sym].cik, r.acc, r.file)));
        docs[sym].scans[r.acc] = { form: r.form, filed: r.filed, at, ...scan };
        stats.read++;
      } catch (err) {
        const message = String(err?.message || err).slice(0, 80);
        stats.errors.push(message);
        if (/rate page/.test(message)) break outer;
        const before = docs[sym].scans[r.acc];
        // A good earlier read stays when only the second look failed.
        if (before && !before.failed) { docs[sym].scans[r.acc] = { ...before, reread: (before.reread || 0) + 1 }; break; }
        docs[sym].scans[r.acc] = { form: r.form, filed: r.filed, at, failed: (before?.failed || 0) + 1, why: message };
        break;
      }
    }
    // Keep only reads of reports still in the filing list.
    if (docs[sym]) {
      const live = new Set((companies[sym].sub.flags.reports || []).map((r) => r.acc));
      for (const acc of Object.keys(docs[sym].scans)) if (!live.has(acc)) delete docs[sym].scans[acc];
    }
  }
  stats.waiting = queue.filter((s) => wanted(s)).length;
  // For the source health row: companies tried so far and how many have a good
  // read. A run whose every download failed keeps the last good time.
  const good = (d) => Object.values(d.scans || {}).some((s) => !s.failed);
  const tried = Object.values(docs).filter((d) => Object.keys(d.scans || {}).length);
  const down = stats.requests > 0 && stats.read === 0;
  const health = {
    tried: tried.length, read: tried.filter(good).length, covered: stats.covered, waiting: stats.waiting,
    status: down ? "unavailable" : "ok", lastOkAt: down || !stats.covered ? prior?.health?.lastOkAt || null : at,
  };
  return { state: { version: FILING_FLAGS_VERSION, at, docs, health }, stats };
}

// ── What the site shows ──────────────────────────────────────────────────────
const kindOf = (form) => String(form || "").replace(/^NT[ -]/, "").replace(/\/A$/, "");
const daysSince = (d, nowMs) => Math.floor((nowMs - Date.parse(`${d}T12:00:00Z`)) / DAY);

// One company's flags: { asOf, level, read, items: [{ kind, label, open, date,
// form, link, quote }], controls, weaknessOpen, goingConcern, lateOpen }.
// level: serious (controls not effective, going concern, statements withdrawn
// in the last year, or a report still late), watch (a late report since filed,
// or an auditor change, in the last year), clear, or unread.
export function filingFlagsFor(company, doc, { nowMs = Date.now() } = {}) {
  const f = company?.sub?.flags;
  if (!f) return null;
  const link = (r) => (r.file ? archiveUrl(company.cik, r.acc, r.file) : null);
  const items = [];
  const scans = doc?.scans || {};
  let scanned = null, newest = null;
  for (const r of f.reports || []) {
    const s = scans[r.acc];
    if (!s || s.failed) continue;
    newest ||= { r, s };
    if (s.controls !== "unclear") { scanned = { r, s }; break; }
  }
  const weaknessOpen = scanned?.s.controls === "not-effective";
  if (weaknessOpen) items.push({ kind: "controls", label: "Says its reporting controls are not effective", open: true, date: scanned.r.filed, form: scanned.r.form, link: link(scanned.r), quote: scanned.s.controlsQuote || null, detail: scanned.s.weaknessQuote || null });
  const concern = newest?.s.goingConcern ? newest : null;
  if (concern) items.push({ kind: "concern", label: "Says there is substantial doubt it can keep going", open: true, date: concern.r.filed, form: concern.r.form, link: link(concern.r), quote: concern.s.concernQuote || null });
  for (const r of f.restated || []) if (daysSince(r.filed, nowMs) <= 365) items.push({ kind: "restated", label: "Past financial statements can no longer be relied on (8-K item 4.02)", open: daysSince(r.filed, nowMs) <= 180, date: r.filed, form: r.form, link: link(r) });
  let lateOpen = false;
  for (const r of f.late || []) {
    if (daysSince(r.filed, nowMs) > 365) continue;
    const want = kindOf(r.form);
    // Cured by a report of the same kind filed on or after the notice.
    const cure = (f.reports || []).filter((x) => kindOf(x.form) === want && !/\/A$/.test(x.form) && x.filed >= r.filed).sort((a, b) => a.filed.localeCompare(b.filed))[0] || null;
    // A notice older than 120 days with no report in the list: unknown, not open.
    const open = !cure && daysSince(r.filed, nowMs) <= 120;
    if (open) lateOpen = true;
    items.push({ kind: "late", label: `Told the SEC its ${want} would be late (${r.form})`, open, date: r.filed, form: r.form, link: link(r), cured: cure ? cure.filed : null });
  }
  for (const r of f.auditor || []) if (daysSince(r.filed, nowMs) <= 365) items.push({ kind: "auditor", label: "Changed its auditor (8-K item 4.01)", open: false, date: r.filed, form: r.form, link: link(r) });
  const serious = weaknessOpen || !!concern || lateOpen || items.some((x) => x.kind === "restated");
  const level = serious ? "serious" : items.length ? "watch" : scanned ? "clear" : "unread";
  const src = scanned || newest;
  const read = level === "clear" ? `No red flags: its ${src.r.form} filed ${src.r.filed} says its controls are effective.`
    : level === "unread" ? "No late-filing notice, auditor change or withdrawn statements in a year; its newest report has not been read yet."
      : `${items.map((x) => x.label.replace(/ \(.*\)$/, "") + (x.kind === "late" && x.cured ? ` (filed ${x.cured})` : "")).filter((x, i, a) => a.indexOf(x) === i).join("; ")}.`;
  return {
    asOf: src?.r.filed || null, listAsOf: company.sub?.at || null, level, read, items,
    controls: scanned?.s.controls || null, weaknessOpen, goingConcern: !!concern, lateOpen,
    legalPossible: newest?.s.legalPossible ? { quote: newest.s.legalPossible, form: newest.r.form, filed: newest.r.filed, link: link(newest.r) } : null,
    report: src ? { form: src.r.form, filed: src.r.filed, link: link(src.r) } : null,
  };
}

export function buildFilingFlags(state, companies, symbols, { nowMs = Date.now() } = {}) {
  const out = {};
  for (const sym of symbols || []) {
    const b = filingFlagsFor(companies?.[sym], state?.docs?.[sym], { nowMs });
    if (b) out[sym] = b;
  }
  return out;
}

// What the umbrella's legal and governance factor adds (lib/valuation-umbrella.mjs).
// Companies that report a material weakness have paid about 0.9 points more for
// equity capital, and it comes back down once they fix it (Ashbaugh-Skaife,
// Collins, Kinney and LaFond, 2009, Journal of Accounting Research). Odds are
// rules, not measured.
export const FILING_FLAG_RULES = Object.freeze({
  erp: 0.9, odds: Object.freeze({ controls: 8, concern: 10, restated: 8, late: 6, auditor: 4 }), oddsCap: 20,
});
export function governanceFromFlags(flags) {
  if (!flags || !Array.isArray(flags.items) || !flags.items.length) return null;
  const kinds = [...new Set(flags.items.filter((x) => x.open || x.kind === "auditor" || x.kind === "restated").map((x) => x.kind))];
  if (!kinds.length) return null;
  const strong = kinds.some((k) => k !== "auditor");
  const odds = Math.min(FILING_FLAG_RULES.oddsCap, kinds.reduce((n, k) => n + (FILING_FLAG_RULES.odds[k] || 0), 0));
  return { erp: strong ? FILING_FLAG_RULES.erp : 0.25, odds, kinds, lines: flags.items.filter((x) => kinds.includes(x.kind)).slice(0, 4).map((x) => `SEC filing ${x.date}: ${x.label}.`) };
}
