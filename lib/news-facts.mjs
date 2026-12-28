// Superseded facts (2026-12-22, news read build; docs/news-pipeline.md
// "Better inputs, superseded facts and storylines").
//
// The per-stock read carries old claims forward: its own last paragraph, the
// lines of the last call's brief and the events it logged. NVDA's CEO
// resigned on 2026-11-17 and was reinstated on 2026-11-23, and every read
// through 2026-12-11 still said he had resigned, because nothing newer on the
// subject was among its headlines. Now, before a read repeats such a claim:
//
//   1. rules pick the standing facts worth checking (a CEO, guidance, a deal,
//      a probe, an export rule ...) from the last read, the call brief and
//      the event log, and the newer stories and filings on the same subject
//      from this read's items and the story memory (lib/news-story-memory.mjs);
//   2. the read (the same AI call, no new one) says which facts a newer item
//      overturns, naming the fact and the item (`superseded` in its answer);
//   3. code checks each answer: the fact and the item were on the list, the
//      item is newer than the fact and reports news rather than opinion, and
//      the new version's words and numbers are in the item. Anything else is
//      dropped.
//
// A correction that holds is kept CORRECTION_DAYS days and shown to every
// later read, stale sentences are taken out of the paragraph, events that
// only repeat the old version are left out, and the old event in the log is
// marked superseded (left out of the review list, the engines' event gate,
// grade v2's long reading and the check on open trades).
//
// NEWS_FACT_CHECK=0 (Owner Settings) goes back to the read as it was.
// Pure: no network, no AI, no file access.

import { subjectsOf, eventSubjects, claimWords, claimOverlap } from "./news-subjects.mjs";
import { headlineStyle } from "./news-events.mjs";
import { isAnalystNote, isRecapTitle, newsReadStoriesOn } from "./news-read-inputs.mjs";
import { newsCleanupOn } from "./news-cleanup.mjs";

export const FACT_LIMITS = Object.freeze({ lastRead: 4, call: 4, events: 3, corrections: 2, facts: 9, itemsPerSubject: 3, items: 8, factChars: 200, itemChars: 200, superseded: 4 });
export const CORRECTION_DAYS = 120;
export const CORRECTIONS_PER_SYMBOL = 10;
export const FACT_EVENT_DAYS = 90;

export function newsFactCheckOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.NEWS_FACT_CHECK ?? "1").trim()); }
// Stamped on new Top Picks record trades (newsReadVersion) so the Track Record
// draws a divider where the news read behind the catalyst vote changed. Unset
// while every switch is off (the read as it was). "-titles": option price pages
// left out and market report adverts last (NEWS_TITLE_CLEANUP).
export function newsReadVersion(env = process.env) {
  const stories = newsReadStoriesOn(env), facts = newsFactCheckOn(env);
  const base = stories && facts ? "2026-12-22" : stories ? "2026-12-22-stories" : facts ? "2026-12-22-facts" : null;
  return newsCleanupOn(env) ? (base ? `${base}-titles` : "titles-only") : base;
}

const DAY = 86400000;
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trim() + "…" : t; };
const day = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };
const norm = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
// Subjects whose facts are worth checking: states that hold until something
// changes them. A reported quarter or a product launch does not become untrue.
const CHECKED = new Set(["leadership", "probe", "accounting", "export", "tariff", "legal", "regulatory", "deal", "guidance", "contract"]);
const checkedOf = (list) => (list || []).filter((s) => CHECKED.has(s));
// Words that mark an item as changing a state rather than talking about one.
export const CHANGE_RE = /\b(?:reinstat\w*|return(?:s|ed)?|resum\w+|withdr\w+|cancel\w*|terminat\w+|call(?:s|ed) off|scrap(?:s|ped)?|drop(?:s|ped)?|dismiss\w*|settle\w*|clear(?:s|ed)|lift(?:s|ed)?|revers\w+|appoint\w*|name[sd]?|replac\w+|resign\w*|step(?:s|ped) (?:down|aside)|complet\w+|clos(?:es|ed)|approv\w+|reject\w*|rais(?:es|ed)|cut(?:s)?|lower(?:s|ed)?|reaffirm\w*|suspend\w*|halt(?:s|ed)?|no longer|overturn\w*|den(?:y|ies|ied)|files? (?:delayed|overdue|late))\b/i;

// The sentences of a paragraph. A stop inside "Inc.", "U.S." or "No. 2" does
// not end one.
export function splitSentences(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const out = [];
  let from = 0;
  for (const m of t.matchAll(/[.!?]["')\]]?\s+(?=["'(]?[A-Z0-9])/g)) {
    const before = t.slice(from, m.index + 1);
    if (/\b(?:Inc|Corp|Co|Ltd|vs|No|Mr|Ms|Mrs|Dr|St|Jr|Sr|U\.S|U\.K|E\.U|J\.P|D\.A|[A-Z])\.$/.test(before)) continue;
    out.push(t.slice(from, m.index + m[0].length).trim());
    from = m.index + m[0].length;
  }
  if (from < t.length) out.push(t.slice(from).trim());
  return out.filter(Boolean);
}

// --- corrections --------------------------------------------------------------

export function readCorrections(raw) {
  const out = {};
  for (const [sym, list] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    const kept = (Array.isArray(list) ? list : []).filter((c) => c && c.fact && c.now && c.by?.title && Number.isFinite(Date.parse(c.by.at || "")));
    if (kept.length) out[sym] = kept;
  }
  return out;
}
export function pruneCorrections(map, nowMs = Date.now()) {
  const out = {};
  for (const [sym, list] of Object.entries(map || {})) {
    const kept = list.filter((c) => (Date.parse(c.at || "") || Date.parse(c.by.at)) >= nowMs - CORRECTION_DAYS * DAY)
      .sort((a, b) => String(b.at || "").localeCompare(String(a.at || ""))).slice(0, CORRECTIONS_PER_SYMBOL);
    if (kept.length) out[sym] = kept;
  }
  return out;
}
// A new correction replaces one that answered the same old claim, and one
// whose "now" it has overturned in turn (a CEO back, then gone again), so an
// outdated correction never argues with newer news.
export function addCorrections(list, fresh) {
  let out = Array.isArray(list) ? [...list] : [];
  for (const c of fresh || []) {
    out = out.filter((o) => {
      if (c.replaces && o.id === c.replaces) return false;
      const sameOld = claimOverlap(o.fact, c.fact);
      return !(sameOld.shared >= 2 && sameOld.share >= 0.8 && o.subject === c.subject);
    });
    out.unshift(c);
  }
  return out.slice(0, CORRECTIONS_PER_SYMBOL);
}

// Does this text still state the old version of a corrected fact? It must
// hold a word only the old version has ("resign", "interim"), enough of the
// old version's words, and none that only the new version has ("reinstat").
export function statesOldFact(text, corr) {
  const t = claimWords(text), f = claimWords(corr?.fact), n = claimWords(corr?.now);
  if (!t.size || !f.size) return false;
  const oldOnly = [...f].filter((w) => !n.has(w)), newOnly = [...n].filter((w) => !f.has(w) && !/^\d/.test(w) && !COMMON_NEW.has(w));
  if (!oldOnly.some((w) => t.has(w))) return false;
  if (newOnly.some((w) => t.has(w))) return false;
  const o = claimOverlap(t, f);
  // A text on another matter shares the company's name and a verb at most
  // ("raised its dividend" beside an old "raised its guidance").
  if (corr.subject && !subjectsOf(text).includes(corr.subject)) return o.shared >= 4 && o.share >= 0.6;
  return (o.shared >= 2 && o.share >= 0.6) || (o.shared >= 3 && o.share >= 0.4);
}
// Words a new version often adds that say nothing about the change itself.
const COMMON_NEW = new Set(["back", "now", "since", "nov", "dec", "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "novemb", "decemb", "januar", "februar", "march", "april", "june", "july", "august", "septem", "october", "still", "role", "posit", "board"]);

// Is this event or log row only the old version of a corrected fact? A
// headline published after the correcting story is new news and stays. A
// filing's title states no claim of its own, so its detail (the read's words)
// is what counts, whatever its date.
export function eventIsStale(e, corr) {
  const kind = e?.src?.kind || "headline";
  const at = Date.parse(e?.at || e?.seenAt || ""), byAt = Date.parse(corr?.by?.at || "");
  if (kind === "headline" && !(Number.isFinite(at) && Number.isFinite(byAt) && at <= byAt)) return false;
  if (kind === "call" && Number.isFinite(at) && Number.isFinite(byAt) && at > byAt) return false;
  if (kind === "filing") return !!e.detail && !statesOldFact(e.title, corr) && statesOldFact(e.detail, corr) && !(e.hard);
  return statesOldFact(e.detail || e.title, corr) || (kind === "headline" && statesOldFact(e.title, corr));
}
export function staleCorrectionFor(e, corrections) {
  return (Array.isArray(corrections) ? corrections : []).find((c) => (c.rowId && c.rowId === e?.id) || eventIsStale(e, c)) || null;
}
// This bake's events with the stale ones left out.
export function dropStaleEvents(events, corrections) {
  if (!Array.isArray(events) || !corrections?.length) return { events: events || [], dropped: 0 };
  const kept = events.filter((e) => !staleCorrectionFor(e, corrections));
  return { events: kept, dropped: events.length - kept.length };
}
// Log rows with the overturned ones marked (`superseded`: when and by what).
// Rows are copied, never changed; a marked row keeps its first mark.
export function markSuperseded(rows, corrections) {
  let marked = 0;
  const out = (Array.isArray(rows) ? rows : []).map((r) => {
    const list = corrections?.[r?.sym];
    if (!list?.length || r.superseded) return r;
    const c = staleCorrectionFor(r, list);
    if (!c) return r;
    marked++;
    return { ...r, superseded: { at: c.by.at, by: clip(c.by.title, 200), now: c.now } };
  });
  return { rows: out, marked };
}

// The paragraph without the sentences that still state an overturned fact.
// Never empties it (when nothing would be left the text stays as written)
// unless the caller has its own line for that (`mayEmpty`).
export function dropStaleSentences(paragraph, corrections, { mayEmpty = false } = {}) {
  if (!corrections?.length) return { text: paragraph, dropped: 0 };
  const parts = splitSentences(paragraph);
  const kept = parts.filter((s) => !corrections.some((c) => statesOldFact(s, c)));
  if ((!kept.length && !mayEmpty) || kept.length === parts.length) return { text: paragraph, dropped: 0 };
  return { text: kept.join(" "), dropped: parts.length - kept.length };
}

// --- what the read is asked ----------------------------------------------------

// The facts to check and the newer items to check them against, or null when
// no newer item shares a subject with any fact (then nothing is added to the
// message). `rows` are the read's own articles; `memory` the name's story
// memory; `eventRows` its log rows.
export function buildFactCheck({ sym, lastRead = null, call = null, filings = [], rows = [], eventRows = [], memory = [], corrections = [], nowMs = Date.now() } = {}) {
  const facts = [];
  const corrected = (text) => corrections.some((c) => statesOldFact(text, c));
  const known = (text) => facts.some((f) => { const o = claimOverlap(f.text, text); return o.shared >= 3 && o.share >= 0.75; });
  const add = (f, max) => {
    if (facts.filter((x) => x.kind === f.kind).length >= max || facts.length >= FACT_LIMITS.facts) return;
    const subjects = checkedOf(f.subjects || subjectsOf(f.text));
    if (!subjects.length || corrected(f.text) || known(f.text)) return;
    facts.push({ ...f, text: clip(f.text, FACT_LIMITS.factChars), subjects });
  };
  for (const c of corrections) add({ kind: "correction", text: c.now, at: c.by.at, subjects: [c.subject], ref: c.id || null }, FACT_LIMITS.corrections);
  if (lastRead?.paragraph && !lastRead.stale && !lastRead.fallback) {
    for (const s of splitSentences(lastRead.paragraph)) add({ kind: "read", text: s.replace(/^Since the last read,\s*/i, ""), at: lastRead.builtAt || null }, FACT_LIMITS.lastRead);
  }
  for (const l of [...(call?.extra || []), ...(call?.lines || [])]) {
    if (/^financial:/i.test(l)) continue;
    add({ kind: "call", text: String(l).replace(/^(?:summary|risk(?: \(also last call\))?|legal|capital): /i, ""), at: call.publishedAt || null }, FACT_LIMITS.call);
  }
  const cut = nowMs - FACT_EVENT_DAYS * DAY;
  const logged = (Array.isArray(eventRows) ? eventRows : [])
    .filter((r) => r && r.sym === sym && !r.superseded && !r.offTopic && r.confidence !== "low" && !r.style && (r.impact === "high" || r.review) && r.src?.kind !== "call" && (Date.parse(r.at || "") || 0) >= cut)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  for (const r of logged) add({ kind: "event", text: r.detail || r.title, at: r.at, subjects: eventSubjects(r), ref: r.id || null }, FACT_LIMITS.events);
  if (!facts.length) return null;

  // Items the facts can be checked against. The read's own articles and
  // filings are in the message already (cited by title); the memory adds the
  // ones it does not show.
  const shown = [];
  for (const h of rows) if (h?.title && !headlineStyle(h.title) && !isRecapTitle(h.title) && !isAnalystNote(h.title)) shown.push({ title: h.title, at: h.publishedAt || null, text: h.body || "", src: h.publisher || null, stored: !!(h.stored || h.storedBody), subjects: checkedOf(subjectsOf(`${h.title}. ${String(h.body || "").slice(0, 300)}`)) });
  for (const f of filings) if (f?.title) shown.push({ title: f.title, at: f.publishedAt || null, text: f.text || "", src: "SEC EDGAR", subjects: checkedOf(subjectsOf(`${f.title}. ${String(f.text || "").slice(0, 300)}`)) });
  const seen = new Set(shown.map((x) => norm(x.title)));
  const older = (Array.isArray(memory) ? memory : []).filter((m) => m?.h && !seen.has(norm(m.h)) && !isAnalystNote(m.h))
    .map((m) => ({ title: m.h, at: m.t, text: m.x || "", src: m.src || null, stored: true, subjects: checkedOf(m.s) }));
  const canAnswer = (f, x) => x.subjects.some((s) => f.subjects.includes(s)) && (f.kind === "read" || !Number.isFinite(Date.parse(f.at || "")) || Date.parse(x.at || "") > Date.parse(f.at));
  const score = (x) => (CHANGE_RE.test(x.title) ? 2 : 0) - (nowMs - (Date.parse(x.at || "") || nowMs - 60 * DAY)) / (15 * DAY);
  const usable = facts.filter((f) => shown.some((x) => canAnswer(f, x)) || older.some((x) => canAnswer(f, x)));
  if (!usable.length) return null;
  const items = [];
  const perSubject = new Map();
  for (const x of [...older].sort((a, b) => score(b) - score(a))) {
    if (items.length >= FACT_LIMITS.items) break;
    if (!usable.some((f) => canAnswer(f, x))) continue;
    const s = x.subjects[0];
    if ((perSubject.get(s) || 0) >= FACT_LIMITS.itemsPerSubject) continue;
    perSubject.set(s, (perSubject.get(s) || 0) + 1);
    items.push(x);
  }
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return {
    sym,
    facts: usable.map((f, i) => ({ id: `F${i + 1}`, ...f })),
    items: items.map((x, i) => ({ id: `N${i + 1}`, ...x })),
    shown,
  };
}

const FACT_FROM = { read: "last read", call: "earnings call", event: "logged event", correction: "corrected earlier" };
// The message block: standing facts, newer items, and corrections already
// made. "" when there is nothing to say.
// `markOwner`: name the corrections that rest on an Owner-only story
// (lib/news-public-text.mjs).
export function factCheckBlock(check, corrections = [], { markOwner = false } = {}) {
  let out = "";
  if (check) {
    out += "\n\nStanding facts (older claims about this company; each may be out of date):\n" +
      check.facts.map((f) => `  ${f.id} [${FACT_FROM[f.kind]}, ${day(f.at) || "date unknown"}] ${f.text}`).join("\n");
    if (check.items.length) out += "\nOther stories on the same subjects (besides the articles and filings above):\n" +
      check.items.map((x) => `  ${x.id} [${day(x.at) || "date unknown"}] ${clip(x.title, 200)}${x.text ? ` — ${clip(x.text, FACT_LIMITS.itemChars)}` : ""}`).join("\n");
  }
  if (corrections.length) out += "\n\nCorrected facts (already checked; the old version is no longer true):\n" +
    corrections.slice(0, 6).map((c) => `  - Old: ${clip(c.fact, 160)} Now: ${c.now} (${day(c.by.at)}${markOwner && c.by.stored ? ", owner-only" : ""})`).join("\n");
  return out;
}

// Notes on the call brief's lines that a correction overturns, so the read
// does not meet the old version unmarked. The cache key is computed from the
// call as it was, so a correction alone never causes a re-read.
export function annotateCall(call, corrections, { markOwner = false } = {}) {
  if (!call || !corrections?.length) return call;
  const mark = (l) => { const c = corrections.find((x) => statesOldFact(l, x) && Date.parse(x.by.at) > Date.parse(call.publishedAt || "")); return c ? `${l} [no longer true${markOwner && c.by.stored ? ", owner-only" : ""}: ${c.now}]` : l; };
  return { ...call, lines: (call.lines || []).map(mark), extra: (call.extra || []).map(mark) };
}

// Appended to the read's shared instructions while the switch is on.
// Nothing per-ticker may appear here (the prompt cache).
export const SUPERSEDED_PROMPT = `SUPERSEDED FIELD — array of the standing facts that a newer supplied item overturns. Each item is {fact, now, source}. The field is ALWAYS present; return [] when no fact is overturned or the message has no "Standing facts" block.
- fact: the label of one line in the "Standing facts" block (for example "F2").
- source: the label of the story that overturns it (for example "N1"), or the exact title of a supplied article or SEC filing.
- now: what is true now, in at most 20 plain words, using only what that item says.
- Only a direct contradiction or replacement counts: someone who had left is back, a deal was called off or closed, guidance was changed again, a ban was lifted. More detail, an opinion, a price move or a repeat of the same fact does not.
- Before you state any fact about who runs the company, its guidance, a deal, an investigation, a rule or a contract, check it against the newest supplied item on that subject. When two items disagree, the newer one is right.
- Never state an overturned fact as current anywhere in your answer: write what is true now, or leave it out. Treat "Corrected facts" the same way, unless a supplied item newer than the correction says it changed again. Do not list an event that only repeats an overturned fact.`;

export const SUPERSEDED_SCHEMA = Object.freeze({
  type: "array",
  maxItems: FACT_LIMITS.superseded,
  items: {
    type: "object",
    properties: { fact: { type: "string" }, now: { type: "string" }, source: { type: "string" } },
    required: ["fact", "now", "source"],
  },
});

// --- what the read answered ------------------------------------------------------

const NUM_RE = /\d[\d,]*(?:\.\d+)?/g;
export const numbersIn = (s) => (String(s || "").match(NUM_RE) || []).map((x) => x.replace(/,/g, "").replace(/\.0+$/, ""));

// The answers that hold, as corrections. See the header for the rules.
export function checkSuperseded(raw, check, { nowIso = new Date().toISOString() } = {}) {
  const out = { corrections: [], dropped: 0, reasons: [] };
  const list = Array.isArray(raw) ? raw.slice(0, FACT_LIMITS.superseded) : [];
  const drop = (why) => { out.dropped++; out.reasons.push(why); };
  const used = new Set();
  for (const r of list) {
    if (!check) { drop("nothing was asked"); continue; }
    const fact = check.facts.find((f) => f.id === String(r?.fact || "").trim().toUpperCase());
    if (!fact || used.has(fact.id)) { drop("no such fact"); continue; }
    const src = String(r?.source || "").trim();
    const item = check.items.find((x) => x.id === src.toUpperCase()) || [...check.shown, ...check.items].find((x) => norm(x.title) && norm(x.title) === norm(src));
    if (!item) { drop("no such item"); continue; }
    const now = clip(r?.now, 180);
    if (now.length < 8) { drop("no new version"); continue; }
    const itemAt = Date.parse(item.at || ""), factAt = Date.parse(fact.at || "");
    if (!Number.isFinite(itemAt)) { drop("undated item"); continue; }
    if (fact.kind !== "read" && Number.isFinite(factAt) && itemAt <= factAt) { drop("item not newer"); continue; }
    if (headlineStyle(item.title)) { drop("opinion or speculation"); continue; }
    if (!item.subjects.some((s) => fact.subjects.includes(s))) { drop("different subject"); continue; }
    const text = `${item.title}. ${item.text || ""}`;
    const same = claimOverlap(now, fact.text);
    if (same.share >= 0.95 && claimWords(now).size === claimWords(fact.text).size) { drop("same claim"); continue; }
    const hold = claimOverlap(now, text);
    if (hold.shared < 2 || hold.shared < Math.ceil(claimWords(now).size * 0.4)) { drop("not in the item"); continue; }
    const have = new Set([...numbersIn(text), ...numbersIn(fact.text), ...numbersIn(day(item.at))]);
    const dayNo = String(Number((day(item.at) || "").slice(8, 10)));
    if (numbersIn(now).some((x) => !have.has(x) && x !== dayNo)) { drop("a number not in the item"); continue; }
    used.add(fact.id);
    out.corrections.push({
      id: `${check.sym}|${day(nowIso)}|${fact.id}|${norm(fact.text).slice(0, 40)}`,
      sym: check.sym, subject: fact.subjects.find((s) => item.subjects.includes(s)), fact: fact.text, from: fact.kind, factAt: fact.at || null, now,
      by: { title: clip(item.title, 220), at: item.at, src: item.src || null, ...(item.stored ? { stored: true } : {}) }, at: nowIso,
      ...(fact.kind === "event" && fact.ref ? { rowId: fact.ref } : {}), ...(fact.kind === "correction" && fact.ref ? { replaces: fact.ref } : {}),
    });
  }
  return out;
}
