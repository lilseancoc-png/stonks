// The stock's recent story memory (2026-12-22, news read build;
// docs/news-pipeline.md "Better inputs, superseded facts and storylines").
//
// The bake reopens only the last four days of stored Alpaca stories, but a
// fact can be overturned weeks before the read repeats it: NVDA's CEO was
// reinstated on 2026-11-23 and every read through 2026-12-11 still said he had
// resigned. This keeps a short copy of each name's stories on the subjects
// that matter for that (leadership, probes, filings, export rules, tariffs,
// courts, regulators, deals, guidance) for MEMORY_DAYS days: headline, the
// start of the text, date, subjects. A few earlier days a bake are read once
// from Alpaca's free API until MEMORY_SEED_DAYS are in (no AI, no cost).
//
// Owner-only news-story-memory.json: bake-owned, read before the wipe,
// written after it. Pure helpers plus seedMemory (network through the client
// it is given).

import { newsSubjects, fetchNewsRange, etDateOf, etDayBounds, addDays, NEWS_ARCHIVE_START, NEWS_DAY_MAX_PAGES } from "./alpaca/news.mjs";
import { subjectsOf, isSeriousSubject } from "./news-subjects.mjs";
import { isAnalystNote, isRecapTitle, storyText } from "./news-read-inputs.mjs";
import { headlineStyle } from "./news-events.mjs";

export const STORY_MEMORY_KEY = "news-story-memory.json";
export const STORY_MEMORY_VERSION = 1;
export const MEMORY_DAYS = 60;
export const MEMORY_SEED_DAYS = 45;
export const MEMORY_PER_SYMBOL = 40;
export const MEMORY_TEXT_MAX = 240;
// Earlier days read per bake while the memory fills.
export const MEMORY_SEED_PER_BAKE = 6;

const DAY = 86400000;
const keepSubject = (id) => isSeriousSubject(id) || id === "tariff";

export function emptyMemory() { return { v: STORY_MEMORY_VERSION, updatedAt: null, seed: { oldest: null, done: false }, syms: {} }; }
export function readMemory(raw) {
  if (!raw || typeof raw !== "object" || raw.v !== STORY_MEMORY_VERSION || !raw.syms || typeof raw.syms !== "object") return emptyMemory();
  const syms = {};
  for (const [s, list] of Object.entries(raw.syms)) if (Array.isArray(list)) syms[s] = list.filter((r) => r && r.h && Number.isFinite(Date.parse(r.t || "")));
  return { ...emptyMemory(), ...raw, seed: { ...emptyMemory().seed, ...(raw.seed && typeof raw.seed === "object" ? raw.seed : {}) }, syms };
}

// A stored story as a memory row, or null when it is not worth keeping: an
// opinion piece, a "could / may" headline, a recap, or no subject that matters
// here. An analyst's note stays only on a serious subject: it often holds the
// figure a storyline argues over (the fact check leaves it out).
export function memoryRow(a) {
  if (!a?.h || !Number.isFinite(Date.parse(a.t || ""))) return null;
  if (headlineStyle(a.h) || isRecapTitle(a.h)) return null;
  const text = storyText(a, MEMORY_TEXT_MAX);
  // The headline decides; a headline that names no subject may still sit on
  // one its first lines state.
  let subj = subjectsOf(a.h);
  if (!subj.length) subj = subjectsOf(text, { max: 2 });
  subj = subj.filter(keepSubject);
  if (isAnalystNote(a.h)) subj = subj.filter(isSeriousSubject);
  if (!subj.length) return null;
  return { id: a.id ?? null, t: a.t, h: String(a.h).slice(0, 240), ...(text ? { x: text } : {}), src: a.src || null, s: subj };
}

function addRows(mem, articles, covered) {
  let added = 0;
  for (const a of Array.isArray(articles) ? articles : []) {
    const row = memoryRow(a);
    if (!row) continue;
    for (const sym of newsSubjects(a)) {
      if (covered && !covered.has(sym)) continue;
      const list = (mem.syms[sym] ||= []);
      const at = list.findIndex((r) => (row.id != null && r.id === row.id) || r.h === row.h);
      if (at >= 0) { list[at] = row; continue; }
      list.push(row); added++;
    }
  }
  return added;
}
export function pruneMemory(mem, nowMs = Date.now()) {
  const cut = nowMs - MEMORY_DAYS * DAY;
  for (const [s, list] of Object.entries(mem.syms)) {
    const kept = list.filter((r) => Date.parse(r.t) >= cut).sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, MEMORY_PER_SYMBOL);
    if (kept.length) mem.syms[s] = kept; else delete mem.syms[s];
  }
  return mem;
}

// The memory with these day files' stories added. `days`: Map date -> doc.
export function updateMemory(prior, days, { nowMs = Date.now(), symbols = null } = {}) {
  const mem = readMemory(prior);
  const covered = Array.isArray(symbols) ? new Set(symbols) : null;
  if (covered) for (const s of Object.keys(mem.syms)) if (!covered.has(s)) delete mem.syms[s];
  let added = 0;
  const dates = [];
  for (const [date, doc] of days instanceof Map ? days : []) { if (doc?.articles) { dates.push(date); added += addRows(mem, doc.articles, covered); } }
  dates.sort();
  // The day files are unbroken, so the first one is where the seeding starts.
  if (!mem.seed.oldest && dates.length) mem.seed = { ...mem.seed, oldest: dates[0] };
  mem.updatedAt = new Date(nowMs).toISOString();
  return { memory: pruneMemory(mem, nowMs), added };
}

// The next earlier days to read, newest first; empty once the seeding is done.
export function seedDates(mem, today, { perBake = MEMORY_SEED_PER_BAKE, seedDays = MEMORY_SEED_DAYS } = {}) {
  if (!mem || mem.seed?.done || !today) return [];
  const floor = [addDays(today, -seedDays), NEWS_ARCHIVE_START].sort().pop();
  const out = [];
  let d = addDays(mem.seed?.oldest || today, -1);
  while (out.length < perBake && d >= floor) { out.push(d); d = addDays(d, -1); }
  return out;
}
// Read the next few earlier days whole and add them. A day that did not come
// back complete stops the walk and is tried again next bake. Never throws.
export async function seedMemory(prior, client, { symbols = [], nowMs = Date.now(), budgetMs = 30000, perBake = MEMORY_SEED_PER_BAKE, seedDays = MEMORY_SEED_DAYS, clock = () => Date.now() } = {}) {
  const mem = readMemory(prior);
  const today = etDateOf(nowMs);
  const dates = seedDates(mem, today, { perBake, seedDays });
  const out = { memory: mem, days: 0, added: 0, error: null };
  const covered = new Set(symbols);
  const started = clock();
  if (!client?.ok) { out.error = "no Alpaca key"; return out; }
  for (const date of dates) {
    if (clock() - started > budgetMs) break;
    let got;
    try { got = await fetchNewsRange(client, { symbols, ...etDayBounds(date), maxPages: NEWS_DAY_MAX_PAGES }); } catch (err) { out.error = String(err?.message || err).split("\n")[0].slice(0, 160); break; }
    if (got.error || !got.done) { out.error = got.error || `${date} did not come back whole`; break; }
    out.added += addRows(mem, got.rows, covered);
    mem.seed = { ...mem.seed, oldest: date };
    out.days++;
  }
  if (!out.error && !seedDates(mem, today, { perBake: 1, seedDays }).length) mem.seed = { ...mem.seed, done: true };
  pruneMemory(mem, nowMs);
  return out;
}
