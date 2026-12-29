// Better inputs for the per-stock news read (2026-12-22, owner: "Implement
// 1-3" of the narrative and sentiment research; docs/news-pipeline.md "Better
// inputs, superseded facts and storylines").
//
// The read used to see the five NEWEST headlines, whatever they were. On
// 2026-12-11 NVDA's five were a weekly market recap, an analyst's upside
// note, "5 reasons investors are freaking out", a price forecast for 2027 and
// a story about Broadcom, while stored company stories (the CEO's pay terms
// after his return, the review of its Taiwan deliveries) were only counted.
// Now:
//   - the name's stored Alpaca stories of the last STORY_DAYS days (summary
//     plus the start of the text) stand beside the public headlines;
//   - items are ranked by relevance first: the company is named in the
//     headline or summary, then other news, then opinion pieces, lists and
//     roundups; inside a tier material news, then newer news, leads;
//   - the read gets READ_SLOTS (8) items instead of five.
//
// The stored stories are Owner-only data ("public pages keep their sources",
// docs/alpaca.md), so a story row carries `stored: true` and nothing of it
// (title, link, publisher) goes on a public page: publicHeadlines() is the
// list the page shows. The paragraph written from them is Owner-only too
// (lib/public-data-policy.mjs drops it for signed-out visitors).
//
// NEWS_READ_STORIES=0 (Owner Settings) goes back to the five newest public
// headlines. Pure: no network, no AI, no file access.

import { sameStory, isRoundupTitle, sourceWeight } from "./news-feed.mjs";
import { newsDateIsCurrent } from "./news-policy.mjs";
import { newsSubjects } from "./alpaca/news.mjs";
import { headlineStyle } from "./news-events.mjs";
import { isResearchAdvert } from "./news-cleanup.mjs";

export const READ_SLOTS = 8;
export const READ_SLOTS_BEFORE = 5;
// How many days of stored stories the read may draw on (the day files the
// bake reopens, ALPACA_NEWS_HYDRATE_DAYS).
export const STORY_DAYS = 4;
export const STORY_TEXT_MAX = 700;
// At most this many analyst rating or price target notes in the read while
// anything else is left to show.
export const ANALYST_SLOTS = 2;

export function newsReadStoriesOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.NEWS_READ_STORIES ?? "1").trim()); }

const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trim() + "…" : t; };
const norm = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();

// Titles that recap a day or a list rather than report news on the company,
// beyond the News desk's own patterns (isRoundupTitle).
const RECAP_RE = /\b(?:(?:weekly|daily|morning|midday|closing|week'?s?) (?:market |stock )?(?:drivers|wrap|recap|round-?up|movers|bell|update|brief|digest)|market (?:wrap|recap|drivers|movers|today)|stocks? (?:making|on the move|to watch)|(?:stock|shares?) in 20\d\d|best,? base|\d+% (?:upside|downside)|price prediction|(?:biggest|top) (?:gainers|losers|movers)|what'?s (?:moving|happening))\b/i;
const ANALYST_RE = /\b(?:price target|target price|\bpt\b|(?:upgrades?|downgrades?|upgraded|downgraded|initiates?|reiterates?|maintains?|reaffirms?)\b[^.;]{0,60}\b(?:buy|sell|hold|neutral|overweight|underweight|outperform|underperform|equal[- ]?weight|coverage|rating)|analysts? (?:says?|sees?|rais\w+|cut\w*|lift\w*))\b/i;
export const isRecapTitle = (title) => RECAP_RE.test(String(title || "")) || isRoundupTitle(title);
// The first clause decides: "Nvidia halts China shipments; analyst sees 20% of
// revenue at risk" reports the halt.
export const isAnalystNote = (title) => ANALYST_RE.test(String(title || "").split(";")[0]);

// --- stored stories -----------------------------------------------------------

export function storyText(a, max = STORY_TEXT_MAX) {
  const s = String(a?.s || "").trim(), body = String(a?.body || "").trim();
  return clip(s && !body.startsWith(s.slice(0, 60)) ? `${s} ${body}` : body || s, max);
}
// A stored Alpaca story as a headline row. fiscal.ai writes short summaries
// of company releases and other outlets' reports, so it counts as an
// aggregator: an event built on it alone never closes a trade and never
// counts as a wire.
export function storyRow(a) {
  if (!a?.h || !Number.isFinite(Date.parse(a.t || ""))) return null;
  const body = storyText(a);
  return {
    title: a.h, publisher: a.src || "Alpaca news", publishedAt: a.t, link: a.url || null,
    body, contentKind: body ? "rss-summary" : "headline", bodyPublisher: a.src || "Alpaca news", bodyLink: null,
    sourceKind: "aggregator", stored: true, storyId: a.id ?? null,
  };
}
// SYM -> its stored stories of the last STORY_DAYS days, newest first. A
// story a bank only wrote (its price target on someone else) is not the
// bank's news (newsSubjects).
export function storiesBySymbol(days, { nowMs = Date.now(), maxDays = STORY_DAYS, perSymbol = 40 } = {}) {
  const out = new Map();
  const seen = new Set();
  const docs = days instanceof Map ? [...days.values()] : Array.isArray(days) ? days : [];
  for (const doc of docs) {
    for (const a of Array.isArray(doc?.articles) ? doc.articles : []) {
      if (!a || seen.has(a.id) || !newsDateIsCurrent(a.t, nowMs, maxDays)) continue;
      const subjects = newsSubjects(a);
      if (!subjects.length) continue;
      const row = storyRow(a);
      if (!row) continue;
      seen.add(a.id);
      for (const s of subjects) { if (!out.has(s)) out.set(s, []); out.get(s).push(row); }
    }
  }
  for (const [s, list] of out) {
    list.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || (Number(b.storyId) || 0) - (Number(a.storyId) || 0));
    if (list.length > perSymbol) out.set(s, list.slice(0, perSymbol));
  }
  return out;
}

// --- one slate ----------------------------------------------------------------

// The public headlines and the stored stories as one list. A stored story a
// public headline already covers lends that headline its longer text
// (`storedBody`) and is not listed twice; the public row stays the origin, so
// the page's sources never change to a stored one.
export function joinStories(headlines, stories) {
  const rows = (Array.isArray(headlines) ? headlines : []).filter((h) => h?.title).map((h) => ({ ...h }));
  const probe = (r) => ({ title: r.title, symbols: [], publishedMs: Date.parse(r.publishedAt || "") || null });
  const extra = [];
  for (const s of Array.isArray(stories) ? stories : []) {
    if (!s?.title) continue;
    const key = norm(s.title);
    const same = (r) => norm(r.title) === key || sameStory(probe(s), { ...probe(r), symbols: new Set() });
    const hit = rows.find(same);
    if (hit) {
      if (String(s.body || "").length > String(hit.body || "").length) {
        // What the page may still use of this headline: its own text.
        hit.own = { body: hit.body, contentKind: hit.contentKind, bodyPublisher: hit.bodyPublisher, bodyLink: hit.bodyLink };
        hit.body = s.body; hit.contentKind = s.contentKind; hit.bodyPublisher = s.publisher; hit.bodyLink = null; hit.storedBody = true;
      }
      const also = Array.isArray(hit.alsoIn) ? hit.alsoIn : [];
      if (!also.includes(s.publisher)) hit.alsoIn = [...also, s.publisher];
      continue;
    }
    if (extra.some(same)) continue;
    extra.push(s);
  }
  return [...rows, ...extra];
}

// --- relevance ----------------------------------------------------------------

// 0 the company is named in the headline or summary; 1 other news (it may
// matter, but nothing says it is about this company); 2 an opinion piece or
// analyst list about the company; 3 a roundup, list or opinion piece that is
// not about it; 4 an advert for a market research report, whoever it names
// (lib/news-cleanup.mjs, only with `adverts` on: the live read passes its
// switch, the news text test keeps the order it started with).
export function relevanceOf(row, { names = () => true, material = () => false, nowMs = Date.now(), adverts = false } = {}) {
  const title = String(row?.title || "");
  const safe = (t) => { try { return !!names(t); } catch { return false; } };
  const inTitle = safe(title);
  const inText = !inTitle && row?.body ? safe(String(row.body).slice(0, 500)) : false;
  const named = inTitle || inText;
  const style = headlineStyle(title);
  const last = style === "opinion" || isRecapTitle(title);
  const tier = adverts && isResearchAdvert(title) ? 4 : last ? (named ? 2 : 3) : named ? 0 : 1;
  const t = Date.parse(row?.publishedAt || "");
  const ageDays = Number.isFinite(t) ? Math.max(0, (nowMs - t) / 86400000) : 7;
  const analyst = isAnalystNote(title);
  // One day of age costs what a full step of source weight does; material
  // news keeps its place for about two days against routine news.
  const score = (!analyst && material(title) ? 2 : 0) + (inTitle ? 1 : 0) + (row?.body ? 0.5 : 0)
    + sourceWeight(row?.publisher, row?.sourceKind) - (analyst ? 1 : 0) - (style === "speculative" ? 1 : 0) - ageDays;
  return { tier, score, named, inTitle, analyst };
}

// The read's items: ranked by tier, then score, then newest; returned newest
// first, as the prompt says. `names(text)`: is this text about the company;
// `material(title)`: a development that can change the thesis; `adverts`:
// market report adverts go last.
export function pickReadRows(rows, { names, material, nowMs = Date.now(), slots = READ_SLOTS, adverts = false } = {}) {
  const ranked = (Array.isArray(rows) ? rows : [])
    .map((row, i) => ({ row, i, rel: relevanceOf(row, { names, material, nowMs, adverts }) }))
    .sort((a, b) => a.rel.tier - b.rel.tier || b.rel.score - a.rel.score
      || (Date.parse(b.row.publishedAt || "") || 0) - (Date.parse(a.row.publishedAt || "") || 0) || a.i - b.i);
  const picked = [], held = [];
  let notes = 0;
  for (const x of ranked) {
    if (picked.length >= slots) break;
    if (x.rel.analyst && x.rel.tier === 0 && notes >= ANALYST_SLOTS) { held.push(x); continue; }
    if (x.rel.analyst) notes++;
    picked.push(x);
  }
  for (const x of held) { if (picked.length >= slots) break; picked.push(x); }
  const newest = (a, b) => (Date.parse(b.publishedAt || "") || 0) - (Date.parse(a.publishedAt || "") || 0);
  return { rows: picked.map((x) => x.row).sort(newest), ranked: ranked.map((x) => ({ ...x.rel, row: x.row })) };
}

// The headlines the public page lists for the read: the public ones the read
// saw, filled up to `min` with the next most relevant public ones, newest
// first. A headline whose text came from a stored story gets its own text
// back (publicRow), so no stored text reaches the page, a catalyst's quoted
// evidence included.
export function publicRow(r) {
  if (!r?.storedBody) return r;
  const { own, storedBody: _s, body: _b, contentKind: _k, bodyPublisher: _p, bodyLink: _l, ...rest } = r;
  return { ...rest, ...(own || {}) };
}
export function publicHeadlines(picked, ranked, { min = READ_SLOTS_BEFORE } = {}) {
  const out = (picked || []).filter((r) => r && !r.stored);
  for (const x of ranked || []) {
    if (out.length >= min) break;
    if (x?.row && !x.row.stored && !out.includes(x.row)) out.push(x.row);
  }
  return out
    .map(publicRow)
    .sort((a, b) => (Date.parse(b.publishedAt || "") || 0) - (Date.parse(a.publishedAt || "") || 0));
}

// --- the read's cache ---------------------------------------------------------

// The rows the read's cache key is built from: the public headlines plus the
// name's stored stories, so a new story can cause a fresh read.
export function cacheRows(headlines, stories) {
  return [...(Array.isArray(headlines) ? headlines : []), ...(Array.isArray(stories) ? stories : []).map((s) => ({ title: s.title, publisher: s.publisher, publishedAt: s.publishedAt, body: s.body }))];
}
// Titles that may force a fresh read before the new-title limit is reached:
// all public ones (the rule before this build) and the stored ones that are
// not an analyst's rating or price target (those only count toward the limit:
// they come by the dozen and rarely change the read).
export function forcingTitles(headlines, stories) {
  return [...(Array.isArray(headlines) ? headlines : []).map((h) => h.title), ...(Array.isArray(stories) ? stories : []).filter((s) => !isAnalystNote(s.title) && !isRecapTitle(s.title) && !headlineStyle(s.title)).map((s) => s.title)];
}

// Appended to the read's shared instructions while the switch is on.
// Nothing per-ticker may appear here (the prompt cache).
export const READ_STORIES_PROMPT = `ARTICLE ORDER AND STORED STORIES.
- The articles were picked for relevance and are listed newest first. Base the paragraph and the sentiment on the ones that report news about this company; opinion pieces, lists and market roundups are background at most.
- An article marked "stored story" is a short company news summary without a public link. Weigh it like any other article, but never use it as a catalyst's sourceTitle: cite an article without that mark, or leave the catalyst out.`;
