// Holding facts that only a stored Alpaca story reports out of the news
// paragraph (2026-12-22, news read build; docs/news-pipeline.md "Facts only
// Alpaca reports"). OFF by default (NEWS_STORIES_IN_TEXT is on): the paragraph
// and the fundamentals fields the read writes are Owner-only today.
// lib/public-data-policy.mjs drops `news` and every `judgment` from what a
// signed-out visitor is sent, so stating such a fact there publishes nothing,
// and the Top Picks grader and the market themes read that paragraph.
//
// NEWS_STORIES_IN_TEXT=0 (Owner Settings) is for the day that text is ever
// shown to the public. The stored stories (lib/news-read-inputs.mjs) and the
// facts corrected by them (lib/news-facts.mjs) are Owner-only data, so then:
//
//   1. the read is told to keep a fact only those stories report out of the
//      public fields and to put it in `news.ownerNote`;
//   2. code checks what it wrote: a sentence with a figure, a name, a change
//      or a claim that a stored story has and no public source has is moved to
//      the Owner note.
//
// The check compares words, so it is a second line behind the instruction, not
// a proof: a fact reworded from top to bottom can pass it, and a harmless
// sentence can be held back. The tone, the events and everything Owner-only
// still use the stored stories in full.
//
// The note rides the read's cache entry and is published in the Owner file
// news-storylines.json (`notes`), never in a public one.
//
// Pure: no network, no AI, no file access.

import { claimWords, claimOverlap, subjectsOf } from "./news-subjects.mjs";
import { CHANGE_RE, numbersIn, splitSentences } from "./news-facts.mjs";
import { publicRow } from "./news-read-inputs.mjs";

export const OWNER_NOTE_MAX = 600;
export const OWNER_NOTE_DAYS = 2;
// Shown when every sentence was held back.
export const NOTHING_PUBLIC = "The public headlines in this read carry no company news beyond the list below.";

export function newsStoriesInText(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.NEWS_STORIES_IN_TEXT ?? "1").trim()); }

// Appended to the read's shared instructions while the public text is kept
// apart. Nothing per-ticker may appear here (the prompt cache).
export const PUBLIC_TEXT_PROMPT = `PUBLIC TEXT AND OWNER NOTE. The news paragraph and every fundamentals field are shown to the public. Owner-only sources are not public: articles marked "stored story", the stories labeled N1, N2 and so on, and corrected facts marked "owner-only".
- A fact that only an owner-only source reports must not be stated or hinted at in the paragraph or a fundamentals field, in any wording. Put it in news.ownerNote: at most 60 plain words, "" when there is none.
- A fact that a public article, an SEC filing, the earnings call lines or the fundamentals snapshot also reports may be stated, as that public source tells it.
- When an owner-only source overturns an older fact, leave the older fact out of the paragraph and put what is true now in ownerNote.
- The sentiment and the events use every source.`;

const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trim() + "…" : t; };
const wordsOf = (...texts) => { const out = new Set(); for (const t of texts) for (const w of claimWords(t)) out.add(w); return out; };
// Words that say how a stock or a business is doing in general. They are in
// every story, so sharing them proves nothing about where a sentence is from.
const GENERIC = wordsOf(
  "analyst analysts business businesses chip chips cost costs customer customers demand executive expected expects firm fiscal future growth growing help helped high higher industry investor investors investment",
  "later likely long low lower main major market markets month months more most near news next number numbers operations outlook overall percent performance plan plans potential pressure price prices product products profit profits",
  "quarterly recent recently remain remains report reported reports results revenue revenues risk risks sales sector segment service services share short should strength strong supply target technology term trading weak weakness week weeks while",
  "around because before both but can could during each even first full given half including its key less make makes may might much new now off only other out own per put seen set show shows since some still such them there these through time today two under until use uses very way well what when where who with within without would yet",
);
const CASED = wordsOf("January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday Street Wall Nasdaq CEO CFO COO EPS ETF Inc Corp Company American");

// `publicTexts`: what the read was given that is public (or was given before
// the stored stories joined). `privateTexts`: the stored stories and the
// corrections they made. `about`: the company's symbol and name.
export function textCorpus({ publicTexts = [], privateTexts = [], about = "" } = {}) {
  const side = (list) => {
    const texts = list.map((t) => String(t || "").trim()).filter(Boolean), nums = new Set(), subjects = new Set(), lower = wordsOf(texts.join(" ").replace(/\b[A-Z][\w'-]*/g, " "));
    for (const t of texts) {
      // A figure may be rounded on its way into the text ("$11.05B", "$11 billion").
      for (const n of numbersIn(t)) { nums.add(n); if (/\./.test(n)) nums.add(String(Math.round(Number(n)))); }
      for (const s of subjectsOf(t, { max: 6 })) subjects.add(s);
    }
    return { items: texts.map((t) => claimWords(t)), words: wordsOf(...texts), lower, nums, subjects };
  };
  return { pub: side(publicTexts), priv: side(privateTexts), about: wordsOf(about) };
}

// Subjects a sentence may touch without a source on them: results, products and
// funding come up in any read of the fundamentals.
const LOOSE_SUBJECTS = new Set(["results", "product", "capital"]);
const smallCount = (s, n) => /^\d{1,2}$/.test(n) && Number(n) <= 12 && !new RegExp(`[$€£]\\s?${n}\\b|\\b${n}\\s?(?:%|percent|billion|million|bn\\b)`, "i").test(s);
const isYear = (n) => /^20[1-4]\d$/.test(n);

// Why this sentence belongs in the Owner note, or null when a public source
// covers it (or no stored story has anything to do with it).
export function heldBackReason(sentence, corpus) {
  const { pub, priv, about } = corpus;
  if (!priv.items.length) return null;
  const s = String(sentence || "");
  for (const n of numbersIn(s)) if (priv.nums.has(n) && !pub.nums.has(n) && !isYear(n) && !smallCount(s, n)) return "figure";
  // Names: the paragraph is in sentence case, so a capital inside it is one. The
  // first word counts when the stored stories never write it in lower case.
  const [first] = claimWords(s.trim().split(/\s+/)[0]);
  if (first && priv.words.has(first) && !pub.words.has(first) && !priv.lower.has(first) && !CASED.has(first) && !GENERIC.has(first) && !about.has(first)) return "name";
  for (const m of s.matchAll(/(?<=[a-z0-9,;:)'"’] ["'(]?)[A-Z][A-Za-z&.-]{2,}/g)) {
    const [w] = claimWords(m[0]);
    if (w && priv.words.has(w) && !pub.words.has(w) && !CASED.has(w) && !about.has(w)) return "name";
  }
  // A matter only the stored stories are about.
  const subjects = subjectsOf(s, { max: 6 });
  if (subjects.some((x) => priv.subjects.has(x) && !pub.subjects.has(x) && !LOOSE_SUBJECTS.has(x))) return "subject";
  const words = new Set([...claimWords(s)].filter((w) => !about.has(w) && !GENERIC.has(w)));
  const only = [...words].filter((w) => priv.words.has(w) && !pub.words.has(w));
  let best = 0;
  for (const item of priv.items) best = Math.max(best, claimOverlap(words, new Set([...item].filter((w) => !about.has(w) && !GENERIC.has(w)))).shared);
  // A change of state ("was reinstated", "has returned") that no public source
  // words that way, on a subject a stored story is about.
  const change = s.match(new RegExp(CHANGE_RE.source, "gi")) || [];
  if (best >= 1 && subjects.some((x) => priv.subjects.has(x)) && change.some((c) => { const w = [...claimWords(c)]; return w.length && w.every((x) => !pub.words.has(x)); })) return "change";
  if (!only.length) return null;
  let known = 0;
  for (const item of pub.items) { let n = 0; for (const w of words) if (item.has(w)) n++; known = Math.max(known, n); }
  return best >= 2 && best > known ? "claim" : null;
}

// A sentence that leans on the one before it goes with it.
const LEANS_RE = /^(?:this|that|these|those|it|its|he|she|they|his|her|their|the (?:move|change|decision|news|deal|return|probe|halt|ruling)|such|both|as a result|in turn)\b/i;

export function splitPublicText(text, corpus) {
  const kept = [], held = [];
  let last = false;
  for (const s of splitSentences(text)) {
    last = !!heldBackReason(s, corpus) || (last && LEANS_RE.test(s));
    (last ? held : kept).push(s);
  }
  return { text: kept.join(" "), held };
}

// The read's inputs, split into what is public and what is Owner-only.
// `headlines` are the rows the read was given, `publicRows` every public
// headline of the name, `context` the message's other blocks (fundamentals,
// filings and call lines, the last read), all as before the stored stories.
export function readCorpus({ headlines = [], publicRows = [], context = [], check = null, corrections = [], about = "" } = {}) {
  const line = (r) => `${r.title}. ${r.body || ""}`;
  const seen = (headlines || []).filter(Boolean);
  const stored = (corrections || []).filter((c) => c?.by?.stored);
  return textCorpus({
    about,
    publicTexts: [...seen.filter((r) => !r.stored).map(publicRow), ...(publicRows || []).map(publicRow)].map(line)
      .concat(context, (corrections || []).filter((c) => c && !c.by?.stored).map((c) => c.now)),
    privateTexts: [...seen.filter((r) => r.stored || r.storedBody).map(line), ...(check?.items || []).map((x) => `${x.title}. ${x.text || ""}`), ...stored.map((c) => c.now)],
  });
}

// The read's public fields with the held-back sentences taken out, and the
// Owner note: the read's own, then what was held back.
export function keepPublic({ paragraph = "", ownerNote = "", judgment = null } = {}, corpus) {
  const main = splitPublicText(paragraph, corpus);
  const held = [...main.held];
  let j = judgment;
  if (judgment) {
    const text = (v) => { const r = splitPublicText(v, corpus); held.push(...r.held); return r.text; };
    const list = (v) => (v || []).filter((x) => { if (!heldBackReason(x, corpus)) return true; held.push(x); return false; });
    j = { ...judgment, summary: text(judgment.summary), earningsRecap: text(judgment.earningsRecap), positives: list(judgment.positives), negatives: list(judgment.negatives) };
  }
  const note = clip(ownerNote, OWNER_NOTE_MAX);
  // A held-back sentence the note already tells is not told twice.
  const more = held.filter((s) => { const o = claimOverlap(s, note); return !(o.shared >= 3 && o.share >= 0.7); });
  return {
    paragraph: main.text || (String(paragraph).trim() ? NOTHING_PUBLIC : ""), judgment: j,
    ownerNote: clip([note, ...more].filter(Boolean).join(" "), OWNER_NOTE_MAX), held: held.length,
  };
}

// The notes for the Owner file, from the read's cache: current reads only.
export function ownerNotes(cache, { nowMs = Date.now(), days = OWNER_NOTE_DAYS } = {}) {
  const out = {};
  for (const [sym, e] of Object.entries(cache && typeof cache === "object" ? cache : {})) {
    const at = Date.parse(e?.news?.builtAt || "");
    if (e?.ownerNote && Number.isFinite(at) && nowMs - at <= days * 86400000) out[sym] = { text: clip(e.ownerNote, OWNER_NOTE_MAX), at: e.news.builtAt, tone: e.news.sentiment || null };
  }
  return out;
}
