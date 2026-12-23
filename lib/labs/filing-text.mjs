// Annual report text changes (Owner-only, no AI): how much a company rewrote
// the Risk Factors section of its newest annual report against the year
// before.
//
// Companies mostly copy last year's risk factors. A year where the section is
// rewritten, grows a lot, or gains new terms is a plain, countable sign that
// something changed. The lab reads the two newest annual reports (10-K, or
// 20-F for foreign filers) from SEC EDGAR, pulls the risk section out of each,
// and compares them word for word: no AI reads or summarizes anything.
//
// The filing list comes from the Leadership collector's stored submissions
// (`sub.annual`), so this adds no submissions download; it fetches only the
// two documents, once per new annual report, a few companies per build.
//
// Quarterly reports too (2026-12-22, look-ahead fix 7): a company that adds
// pages of new risks between annual reports says so in its 10-Q first. The
// newest 10-Q's risk section (Part II, Item 1A) is set against the last report
// that carried a full one. Most 10-Qs carry a line saying nothing material
// changed; that is an answer, not a failed read. The list of reports comes
// from the same stored submissions (`sub.flags.reports`).

import { finite, round, median } from "./stats.mjs";

// 2: dash-tolerant headings, headings split across lines or inline tags
// (audit, 2026-11-22); reports that failed under 1 are read again.
export const FILING_TEXT_VERSION = 2;
const SEC_HOSTS = new Set(["www.sec.gov"]);

export function archiveUrl(cik, acc, file) {
  const c = String(Number(String(cik).replace(/\D/g, "")));
  const a = String(acc).replace(/-/g, "");
  return `https://www.sec.gov/Archives/edgar/data/${c}/${a}/${String(file).split("/").map(encodeURIComponent).join("/")}`;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', mdash: "-", ndash: "-", bull: " " };
// Inline tags that some filers use to style single letters ("<span>I</span>TEM").
const INLINE_TAGS = /<\/?(span|font|b|i|u|small|strong|em|sup|sub|a)\b[^>]*>/gi;
// Filing HTML to plain lines: block tags end a line, everything else goes.
// `glueInline` drops inline tags without a space, the retry for headings
// whose letters sit in separate spans.
export function htmlToLines(html, { glueInline = false } = {}) {
  let s = String(html || "");
  s = s.replace(/<(script|style|ix:header)[\s\S]*?<\/\1>/gi, " ");
  if (glueInline) s = s.replace(INLINE_TAGS, "");
  s = s.replace(/<\/(p|div|li|tr|h[1-6]|table)>|<br\s*\/?>/gi, "\n");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c === 160 ? " " : c > 31 && c < 65536 ? String.fromCharCode(c) : " "; });
  s = s.replace(/&#x([0-9a-f]+);/gi, (_, n) => { const c = parseInt(n, 16); return c === 160 ? " " : c > 31 && c < 65536 ? String.fromCharCode(c) : " "; });
  s = s.replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? " ");
  return s.split("\n").map((l) => l.replace(/[ \t\r\f\v ]+/g, " ").trim()).filter(Boolean);
}

// The Risk Factors section as an array of lines. Annual reports name it
// "Item 1A. Risk Factors" (ending at Item 1B or Item 2); a 20-F has it under
// Item 3 as "D. Risk Factors" (ending at Item 4). The table of contents also
// matches, so the longest candidate wins.
export function riskSection(lines, form = "10-K", minWords = 800) {
  const foreign = /^20-F/i.test(form), quarterly = /^10-Q/i.test(form);
  const startRe = foreign ? /^(item\s*3\.?\s*)?d\.?\s*risk\s*factors\b/i : /^item\s*1a\s*\.?\s*[-:.]?\s*risk\s*factors\b/i;
  const endRe = foreign ? /^item\s*4\.?\s*[-:.]?\s*(information\s+on\s+the\s+company)?/i
    : quarterly ? /^(?:item\s*(?:1b|1c|2|3|4|5|6)\s*\.?\s*[-:.]?\s*(?:unregistered|issuer\s+purchases|purchases\s+of|repurchases|share\s+repurchases|defaults|mine\s+safety|other\s+information|exhibits|\(?removed|\(?reserved|unresolved|cybersecurity|properties)|signatures?$)/i
    : /^item\s*(1b|1c|2)\s*\.?\s*[-:.]?\s*(unresolved|cybersecurity|properties)/i;
  // Headings as tested: any dash reads as "-", and an "Item 1A." line on its
  // own takes the next line as its title (`skip` = lines the heading uses).
  const norm = (l) => String(l).replace(/[\u2010-\u2015\u2212]/g, "-");
  const heads = lines.map((l, i) => {
    const h = norm(l);
    if (/^item\s*\d+[a-z]?\s*\.?\s*[-:.]?$/i.test(h) && i + 1 < lines.length && lines[i + 1].length <= 80) return { h: `${h} ${norm(lines[i + 1])}`, skip: 2 };
    return { h, skip: 1 };
  });
  let best = null;
  for (let i = 0; i < lines.length; i++) {
    if (heads[i].h.length > 120 || !startRe.test(heads[i].h)) continue;
    const from = i + heads[i].skip;
    let end = -1;
    for (let j = from; j < lines.length; j++) if (heads[j].h.length <= 120 && endRe.test(heads[j].h) && (!foreign || /^item\s*4/i.test(heads[j].h))) { end = j; break; }
    if (end < 0) end = lines.length;
    const words = lines.slice(from, end).reduce((n, l) => n + l.split(" ").length, 0);
    if (!best || words > best.words) best = { from, to: end, words };
  }
  if (!best || best.words < minWords) return null;
  return lines.slice(best.from, best.to);
}

const STOP = new Set("the of and to in a our we or that for is may be on as are could by with us not which other if have these from an at any it its their such this will result can those including business also more would has future than financial operations results adversely affect affected material risks risk factors company companies products services there been were they some certain under into new due who do does should all no been was about over both each many subject ability significant materially addition well among related within additional time".split(" "));
const tokens = (text) => String(text).toLowerCase().replace(/[^a-z\s-]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));

function termCounts(lines) {
  const m = new Map();
  for (const l of lines) for (const w of tokens(l)) m.set(w, (m.get(w) || 0) + 1);
  return m;
}
export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const [w, c] of a) { const x = 1 + Math.log(c); na += x * x; const d = b.get(w); if (d) dot += x * (1 + Math.log(d)); }
  for (const c of b.values()) { const x = 1 + Math.log(c); nb += x * x; }
  return na && nb ? dot / Math.sqrt(na * nb) : null;
}

// Compare two risk sections (arrays of lines). A paragraph counts as kept
// when an earlier paragraph shares at least half its distinct words.
export function compareSections(prev, curr, { min = 8 } = {}) {
  const paras = (lines) => lines.filter((l) => l.split(" ").length >= 25).map((l) => ({ text: l, set: new Set(tokens(l)) }));
  const P = paras(prev), C = paras(curr);
  if (C.length < min || P.length < 8) return null;
  const overlap = (a, b) => { let n = 0; const [s, t] = a.size < b.size ? [a, b] : [b, a]; for (const w of s) if (t.has(w)) n++; return n / Math.max(1, Math.min(a.size, b.size)); };
  const exact = new Set(P.map((p) => p.text.toLowerCase().replace(/[^a-z]/g, "")));
  const novel = (from, against, exactSet) => from.filter((p) => {
    if (exactSet && exactSet.has(p.text.toLowerCase().replace(/[^a-z]/g, ""))) return false;
    for (const q of against) if (overlap(p.set, q.set) >= 0.5) return false;
    return true;
  });
  const added = novel(C, P, exact), removed = novel(P, C, new Set(C.map((p) => p.text.toLowerCase().replace(/[^a-z]/g, ""))));
  const a = termCounts(prev), b = termCounts(curr);
  const wordsOf = (lines) => lines.reduce((n, l) => n + l.split(" ").length, 0);
  const wp = wordsOf(prev), wc = wordsOf(curr);
  const fresh = [...b.entries()].filter(([w, c]) => c >= 3 && !a.has(w) && w.length >= 5).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([w]) => w);
  const gone = [...a.entries()].filter(([w, c]) => c >= 3 && !b.has(w) && w.length >= 5).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([w]) => w);
  return {
    sim: round(cosine(a, b), 4),
    added: added.length, removed: removed.length, paragraphs: C.length,
    addedShare: round(added.length / C.length, 3),
    words: wc, wordsChg: wp ? round((wc / wp - 1) * 100, 1) : null,
    newTerms: fresh, goneTerms: gone,
    sample: added.slice().sort((x, y) => y.text.length - x.text.length).slice(0, 2).map((p) => p.text.slice(0, 280)),
  };
}

// The risk section of one document: plain lines first, then once more with
// inline tags glued (headings styled letter by letter).
export function sectionOf(html, form, minWords = 800) {
  return riskSection(htmlToLines(html), form, minWords) || riskSection(htmlToLines(html, { glueInline: true }), form, minWords);
}

const countWords = (lines) => lines.reduce((n, l) => n + l.split(" ").length, 0);
// "There have been no material changes to our risk factors ..."
const NO_CHANGE = /\b(?:no|not\s+(?:been\s+)?any|not\s+(?:materially\s+)?changed?|without)\b[^.]{0,60}\b(?:material(?:ly)?\s+)?(?:changes?|changed|updates?|additions)\b|\bnot\s+applicable\b|\bnot\s+(?:required|materially\s+changed)\b/i;

// "Other than the risk factors listed below, there have been no material changes ..."
const CHANGES_ONLY = /\b(?:other\s+than|except\s+(?:for|as))\b[^.]{0,200}\b(?:no|not)\b[^.]{0,40}\bchange|\b(?:no|not)\b[^.]{0,40}\bchange[^.]{0,220}\b(?:other\s+than|except)\b/i;

async function secPage(url, { fetchImpl, userAgent, gapMs, maxBytes, run }) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !SEC_HOSTS.has(u.hostname)) throw new Error("Source host not permitted");
  await new Promise((r) => setTimeout(r, gapMs));
  run.requests++;
  const res = await fetchImpl(url, { headers: { "user-agent": userAgent, accept: "text/html,*/*" }, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`SEC HTTP ${res.status}`);
  const body = await res.text();
  if (body.length > maxBytes) throw new Error("document too large");
  if (/Request Rate Threshold Exceeded|Undeclared Automated Tool/i.test(body.slice(0, 4000))) throw new Error("SEC rate page");
  return body;
}

// Read a few companies' annual reports this build. `companies` is the
// Leadership collector state's `companies` map (symbol -> { cik, sub.annual }).
// Returns the updated per-symbol store; never throws.
export async function refreshFilingText({
  prior = null, companies = {}, symbols = [], fetchImpl = globalThis.fetch, userAgent = "Mingstreet research (mingstreet.app)",
  maxNames = 3, deadlineMs = 40_000, maxBytes = 30e6, gapMs = 200, nowMs = Date.now(), log = () => {},
} = {}) {
  const store = prior && typeof prior === "object" ? { ...prior } : {};
  const started = Date.now();
  const run = { at: new Date(nowMs).toISOString(), read: 0, requests: 0, errors: [] };
  for (const sym of Object.keys(store)) if (!symbols.includes(sym)) delete store[sym];
  const todo = symbols.map((sym) => ({ sym, c: companies[sym] }))
    .filter(({ sym, c }) => c?.cik && Array.isArray(c.sub?.annual) && c.sub.annual.length >= 2 && store[sym]?.acc !== c.sub.annual[0].acc
      && !(store[sym]?.failedAcc === c.sub.annual[0].acc && store[sym]?.v === FILING_TEXT_VERSION && nowMs - Date.parse(store[sym].at || 0) < 7 * 86400000))
    .sort((a, b) => String(store[a.sym]?.at || "").localeCompare(String(store[b.sym]?.at || "")) || a.sym.localeCompare(b.sym));
  const get = (url) => secPage(url, { fetchImpl, userAgent, gapMs, maxBytes, run });
  for (const { sym, c } of todo) {
    if (run.read >= maxNames || Date.now() - started > deadlineMs) break;
    const [now, before] = c.sub.annual;
    try {
      const a = sectionOf(await get(archiveUrl(c.cik, now.acc, now.file)), now.form);
      const b = sectionOf(await get(archiveUrl(c.cik, before.acc, before.file)), before.form);
      const cmp = a && b ? compareSections(b, a) : null;
      if (!cmp) { store[sym] = { failedAcc: now.acc, v: FILING_TEXT_VERSION, at: run.at, why: !a || !b ? "no risk section found" : "sections too short to compare" }; }
      else store[sym] = { acc: now.acc, prevAcc: before.acc, form: now.form, filed: now.filed, prevFiled: before.filed, at: run.at, ...cmp };
      run.read++;
    } catch (err) {
      run.errors.push({ sym, message: String(err?.message || err).slice(0, 120) });
      if (/rate page/.test(String(err?.message))) break;
      store[sym] = { ...(store[sym] || {}), failedAcc: now.acc, v: FILING_TEXT_VERSION, at: run.at, why: String(err?.message || err).slice(0, 80) };
    }
  }
  log(`[quant-labs] annual report text: ${run.read} compan${run.read === 1 ? "y" : "ies"} read, ${run.requests} request(s), ${todo.length - run.read} waiting${run.errors.length ? `, ${run.errors.length} error(s)` : ""}`);
  return { store, run, waiting: Math.max(0, todo.length - run.read) };
}

// The newest 10-Q of a few companies this build, the latest filed first.
// `companies` is the same map, read at `sub.flags.reports` (newest first).
// A row is one of: `mode: "same"` (it says nothing material changed),
// "short" (a short note of changes, quoted), "compared" (the whole section
// again: its length against the last whole one), or "partial" (it lists
// changes only, so its length says nothing about growth). New paragraphs are
// those in neither the last annual report nor a 10-Q since. Never throws.
export async function refreshQuarterText({
  prior = null, companies = {}, symbols = [], fetchImpl = globalThis.fetch, userAgent = "Mingstreet research (mingstreet.app)",
  maxNames = 4, deadlineMs = 25_000, maxBytes = 30e6, gapMs = 200, nowMs = Date.now(), log = () => {},
} = {}) {
  const store = prior && typeof prior === "object" ? { ...prior } : {};
  const started = Date.now(), at = new Date(nowMs).toISOString();
  const run = { at, read: 0, requests: 0, errors: [] };
  for (const sym of Object.keys(store)) if (!symbols.includes(sym)) delete store[sym];
  const todo = [];
  for (const sym of symbols) {
    const c = companies[sym], reports = (c?.sub?.flags?.reports || []).filter((r) => /^(?:10-Q|10-K|20-F)$/.test(r.form) && r.file && r.acc);
    const i = reports.findIndex((r) => r.form === "10-Q");
    if (!c?.cik || i < 0 || store[sym]?.acc === reports[i].acc) continue;
    const failed = store[sym]?.failedAcc === reports[i].acc && store[sym]?.v === FILING_TEXT_VERSION;
    if (failed && nowMs - Date.parse(store[sym].at || 0) < 7 * 86400000) continue;
    // The report list goes back 400 days, so in the weeks after a new annual
    // report the one before it can be missing: `sub.annual` still names it.
    const before = reports.slice(i + 1, i + 4);
    const older = before.some((r) => r.form !== "10-Q") ? null : (c.sub.annual || []).find((r) => r.acc && r.file && String(r.filed) < String(reports[i].filed));
    todo.push({ sym, cik: c.cik, now: reports[i], before: older ? [...before, older] : before, failed });
  }
  todo.sort((a, b) => Number(a.failed) - Number(b.failed) || String(b.now.filed).localeCompare(String(a.now.filed)) || a.sym.localeCompare(b.sym));
  const page = (cik, r) => secPage(archiveUrl(cik, r.acc, r.file), { fetchImpl, userAgent, gapMs, maxBytes, run });
  for (const { sym, cik, now, before } of todo) {
    if (run.read >= maxNames || Date.now() - started > deadlineMs) break;
    const fail = (why) => { store[sym] = { failedAcc: now.acc, v: FILING_TEXT_VERSION, at, why }; };
    try {
      const curr = sectionOf(await page(cik, now), now.form, 4);
      run.read++;
      if (!curr) { fail("no risk section found"); continue; }
      const words = countWords(curr), row = { acc: now.acc, form: now.form, filed: now.filed, at, words };
      if (words < 800) {
        const text = curr.join(" ").trim();
        store[sym] = NO_CHANGE.test(text) && words < 250 ? { ...row, mode: "same" } : { ...row, mode: "short", sample: [text.slice(0, 280)] };
        continue;
      }
      // Everything the company has said since its last annual report, that one
      // included: a paragraph is new only when none of them has it. Tried on
      // 65 real 10-Qs: against the last 10-Q alone, Alphabet's list of changes
      // showed 16 new paragraphs where one was new.
      const earlier = [];
      for (const r of before) { const sec = sectionOf(await page(cik, r), r.form); if (sec) earlier.push({ r, sec, words: countWords(sec) }); if (r.form !== "10-Q") break; }
      if (!earlier.length) { fail("no earlier full risk section to compare"); continue; }
      // A list of changes, or the whole section again? The annual report's
      // length tells, or the opening lines for one in between.
      const annual = earlier.find((e) => e.r.form !== "10-Q") || null;
      const listed = CHANGES_ONLY.test(curr.slice(0, 3).join(" "));
      const isList = (n) => (annual ? n < annual.words * 0.6 || (listed && n < annual.words * 0.9) : false);
      const partial = annual ? isList(words) : listed || words < earlier[0].words * 0.5;
      const base = partial ? annual || earlier[0] : earlier.find((e) => !annual || e === annual || !isList(e.words)) || earlier[0];
      const cmp = compareSections(base.sec, curr, { min: 1 }), all = compareSections(earlier.flatMap((e) => e.sec), curr, { min: 1 });
      if (!cmp || !all) { fail("sections too short to compare"); continue; }
      store[sym] = {
        ...row, mode: partial ? "partial" : "compared", prevAcc: base.r.acc, prevForm: base.r.form, prevFiled: base.r.filed, ...cmp,
        added: all.added, addedShare: all.addedShare, newTerms: all.newTerms, sample: all.sample,
        ...(partial ? { wordsChg: null, removed: null, sim: null, goneTerms: [] } : {}),
      };
    } catch (err) {
      run.errors.push({ sym, message: String(err?.message || err).slice(0, 120) });
      if (/rate page/.test(String(err?.message))) break;
      fail(String(err?.message || err).slice(0, 80));
    }
  }
  log(`[quant-labs] quarterly report text: ${run.read} read, ${run.requests} request(s), ${Math.max(0, todo.length - run.read)} waiting${run.errors.length ? `, ${run.errors.length} error(s)` : ""}`);
  return { store, run, waiting: Math.max(0, todo.length - run.read) };
}

// "Grew" = a quarter or more longer than the last whole risk section; "new
// risks" = five or more new paragraphs that are also a tenth of the section
// (or any five when the report lists changes only).
export const QUARTER_FLAGS = Object.freeze({ grewPct: 25, added: 5, addedShare: 0.1 });
export function buildQuarterLab(store, { symbols = [], waiting = null } = {}) {
  const rows = [], order = { grew: 0, new: 1 };
  for (const sym of symbols) {
    const r = store?.[sym];
    if (!r?.acc || !r.mode) continue;
    const enough = r.added >= QUARTER_FLAGS.added && (r.mode === "partial" || r.addedShare >= QUARTER_FLAGS.addedShare);
    const flag = r.mode === "compared" && finite(r.wordsChg) && r.wordsChg >= QUARTER_FLAGS.grewPct ? "grew" : enough ? "new" : null;
    rows.push({ s: sym, form: r.form, filed: r.filed, mode: r.mode, words: r.words, prevForm: r.prevForm || null, prevFiled: r.prevFiled || null, wordsChg: r.wordsChg ?? null, added: r.added ?? null, addedShare: r.addedShare ?? null, removed: r.removed ?? null, sim: r.sim ?? null, newTerms: r.newTerms || [], goneTerms: r.goneTerms || [], sample: r.sample || [], flag });
  }
  rows.sort((a, b) => (order[a.flag] ?? 2) - (order[b.flag] ?? 2) || (b.wordsChg ?? -1e9) - (a.wordsChg ?? -1e9) || (b.added ?? 0) - (a.added ?? 0) || String(b.filed).localeCompare(String(a.filed)));
  return {
    status: rows.length ? "ok" : "collecting", rows, read: rows.length, waiting,
    failed: symbols.filter((s) => store?.[s]?.failedAcc && !store[s].acc).map((s) => ({ s, why: store[s].why || null })).slice(0, 30),
    summary: { same: rows.filter((r) => r.mode === "same").length, grew: rows.filter((r) => r.flag === "grew").length, fresh: rows.filter((r) => r.flag === "new").length },
  };
}

// The page block.
export function buildFilingLab(store, { symbols = [], waiting = null, quarter = null, quarterWaiting = null } = {}) {
  const rows = [];
  for (const sym of symbols) {
    const r = store?.[sym];
    if (!r || !finite(r.sim)) continue;
    rows.push({ s: sym, form: r.form, filed: r.filed, prevFiled: r.prevFiled, sim: r.sim, addedShare: r.addedShare, added: r.added, removed: r.removed, words: r.words, wordsChg: r.wordsChg, newTerms: r.newTerms || [], goneTerms: r.goneTerms || [], sample: r.sample || [] });
  }
  const sims = rows.map((r) => r.sim);
  const med = sims.length ? median(sims) : null;
  // "Rewritten" = among the least similar fifth of the names read, and at
  // least a tenth of its paragraphs new.
  const cut = sims.length >= 10 ? sims.slice().sort((a, b) => a - b)[Math.floor(sims.length / 5)] : null;
  for (const r of rows) r.flag = cut != null && r.sim <= cut && r.addedShare >= 0.1 ? "rewritten" : r.addedShare <= 0.02 ? "copied" : null;
  rows.sort((a, b) => a.sim - b.sim);
  const failed = symbols.filter((s) => store?.[s]?.failedAcc && !finite(store?.[s]?.sim)).map((s) => ({ s, why: store[s].why || null }));
  return {
    v: FILING_TEXT_VERSION, status: rows.length ? "ok" : "collecting",
    rows, read: rows.length, waiting, failed: failed.slice(0, 30),
    ...(quarter ? { quarter: buildQuarterLab(quarter, { symbols, waiting: quarterWaiting }) } : {}),
    summary: { medianSim: round(med, 3), rewritten: rows.filter((r) => r.flag === "rewritten").length, copied: rows.filter((r) => r.flag === "copied").length },
  };
}
