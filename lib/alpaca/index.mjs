// Alpaca data on the site (2026-12-10, owner: "lets start integrating all our
// new API into our site features and data"). Free plan only (no paid plan,
// owner rule), GET only, no AI. Four parts, each with its own Owner Settings
// switch under the master ALPACA (Data & desks, Data sources):
//
//   ALPACA_NEWS          every story on the covered stocks with its full
//                        text, archived one Owner file per ET day
//                        (lib/alpaca/news.mjs), backfilled to 2026-04-29
//   ALPACA_NEWS_GATE     the engines' news gate reads Alpaca's story counts
//                        where GDELT has no read (lib/policy-news/
//                        alpaca-news.mjs); off keeps the counts, unread
//   ALPACA_MOVERS        the whole market's most active stocks and biggest
//                        movers (lib/alpaca/market.mjs)
//   ALPACA_CORP_ACTIONS  splits, dividends, spin-offs, mergers and name
//                        changes on the covered stocks, once an ET day
//
// One Owner key, alpaca.json (read before the wipe, written after it): the
// news cursor and backfill progress, the newest headlines, the movers and the
// corporate actions, and each part's health. The news counts live in
// policy-news.json `alpaca` beside GDELT and our own counts. A failed part
// keeps its prior block, marked stale; nothing here throws past its caller.
// Public pages keep their current sources.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createAlpacaClient, alpacaCredentials, alpacaOn } from "./client.mjs";
import {
  NEWS_ARCHIVE_START, NEWS_HYDRATE_DAYS, NEWS_OVERLAP_MS, NEWS_LIVE_MAX_PAGES, NEWS_DAY_MAX_PAGES,
  newsDayKey, newsDayDoc, cleanNewsDay, fetchNewsRange, bucketByEtDate, recentHeadlines,
  etDateOf, etMidnightMs, etDayBounds, addDays, mergeArticles,
} from "./news.mjs";
import { normalizeMovers, foldMoversHistory, fetchCorpActions } from "./market.mjs";
import { foldAlpacaCounts, spanCovers } from "../policy-news/alpaca-news.mjs";

export const ALPACA_STATE_KEY = "alpaca.json";
export const ALPACA_VERSION = 1;
// Backfill days a bake (fewer on a Top Picks run) and the time it may take.
export const BACKFILL_DAYS_PER_BAKE = 14;
export const BACKFILL_DAYS_DECISION = 4;
export const ALPACA_BUDGET_MS = 150000;
export const RECENT_KEEP = 80;

const off = (v) => /^(?:0|false|off|no)$/i.test(String(v ?? "").trim());

export function alpacaSwitches(env = process.env) {
  const master = alpacaOn(env);
  return {
    master,
    news: master && !off(env.ALPACA_NEWS),
    gate: master && !off(env.ALPACA_NEWS) && !off(env.ALPACA_NEWS_GATE),
    movers: master && !off(env.ALPACA_MOVERS),
    corp: master && !off(env.ALPACA_CORP_ACTIONS),
  };
}

export function emptyAlpaca() {
  return {
    version: ALPACA_VERSION, updatedAt: null,
    news: { cursor: null, backfill: { oldest: null, done: false, redo: [] }, recent: [], health: null, lastOkAt: null, stale: false },
    movers: { snap: null, history: [], health: null, lastOkAt: null, stale: false },
    corp: { items: [], date: null, health: null, lastOkAt: null, stale: false },
  };
}

export function cleanAlpaca(a) {
  const e = emptyAlpaca();
  if (!a || typeof a !== "object" || a.version !== ALPACA_VERSION) return e;
  const n = a.news && typeof a.news === "object" ? a.news : {};
  const m = a.movers && typeof a.movers === "object" ? a.movers : {};
  const c = a.corp && typeof a.corp === "object" ? a.corp : {};
  const bf = n.backfill && typeof n.backfill === "object" ? n.backfill : {};
  return {
    ...e, updatedAt: a.updatedAt || null,
    news: { ...e.news, ...n, backfill: { oldest: bf.oldest || null, done: bf.done === true, redo: Array.isArray(bf.redo) ? bf.redo.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : [] }, recent: Array.isArray(n.recent) ? n.recent : [] },
    movers: { ...e.movers, ...m, history: Array.isArray(m.history) ? m.history : [] },
    corp: { ...e.corp, ...c, items: Array.isArray(c.items) ? c.items : [] },
  };
}

// The day files the bake reopens: the last NEWS_HYDRATE_DAYS ET days.
export function hydratedNewsDates(nowMs = Date.now()) {
  const today = etDateOf(nowMs);
  return Array.from({ length: NEWS_HYDRATE_DAYS }, (_, i) => addDays(today, -i));
}

// Live window start: never earlier than the oldest reopened day (a day file
// the bake did not reopen must be read whole, by the backfill's redo list).
export function liveWindow(state, nowMs) {
  const today = etDateOf(nowMs);
  const floorDate = addDays(today, -(NEWS_HYDRATE_DAYS - 1));
  const floorMs = etMidnightMs(floorDate);
  const cursorMs = Date.parse(state.news.cursor || "");
  const first = !Number.isFinite(cursorMs);
  // First run: yesterday and today; the backfill takes the days before.
  const startMs = first ? etMidnightMs(addDays(today, -1)) : Math.max(cursorMs - NEWS_OVERLAP_MS, floorMs);
  const redo = [];
  if (!first && cursorMs - NEWS_OVERLAP_MS < floorMs) {
    // A gap older than the reopened days: read those days whole later.
    for (let d = etDateOf(cursorMs); d < floorDate; d = addDays(d, 1)) redo.push(d);
  }
  return { startMs, first, redo, floorDate };
}

// Run the due Alpaca reads. Returns { state, counts, days: Map(date -> doc),
// ran, why, calls }. `priorDays`: Map(date -> parsed day file) for the days
// the bake reopened. `priorCounts`: policy-news.json `alpaca`.
export async function updateAlpaca({ prior, priorDays = new Map(), priorCounts = null, nowMs = Date.now(), symbols = [], decisionRun = false, env = process.env, fetchImpl = globalThis.fetch, client = null, budgetMs = ALPACA_BUDGET_MS, log = () => {} } = {}) {
  const state = cleanAlpaca(prior);
  const sw = alpacaSwitches(env);
  const ran = { news: false, backfill: 0, movers: false, corp: false };
  const days = new Map();
  let counts = priorCounts;
  if (!sw.master) return { state, counts: priorCounts ? { ...priorCounts, gate: false } : priorCounts, days, ran, why: "switched off (ALPACA=0)", calls: 0 };
  const cl = client || createAlpacaClient({ env, fetchImpl });
  if (!cl.ok) return { state, counts, days, ran, why: "no Alpaca key (ALPACA_API_KEY)", calls: 0 };
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  const today = etDateOf(nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const allRows = [];
  const reads = [];

  // 1. News since the cursor (and the first run's two days).
  if (sw.news) {
    ran.news = true;
    const win = liveWindow(state, nowMs);
    const r = await fetchNewsRange(cl, { symbols, startMs: win.startMs, endMs: nowMs, maxPages: NEWS_LIVE_MAX_PAGES });
    if (r.error && !r.rows.length) {
      state.news.stale = true;
      state.news.health = { at: nowIso, ok: false, pages: r.pages, stories: 0, error: r.error };
    } else {
      const byDay = bucketByEtDate(r.rows);
      const cursorDay = win.first ? null : etDateOf(Date.parse(state.news.cursor));
      for (const [d, rows] of byDay) {
        const priorDoc = cleanNewsDay(priorDays.get(d), d);
        // A day older than the reopened window, or one an earlier read wrote
        // that did not come back (a missed download), cannot be merged
        // safely: writing it would drop its earlier stories. The redo list
        // reads it whole instead.
        if (!priorDoc && (d < win.floorDate || (cursorDay && d <= cursorDay))) { if (!state.news.backfill.redo.includes(d)) state.news.backfill.redo.push(d); continue; }
        days.set(d, newsDayDoc(d, rows, { prior: priorDoc, updatedAt: nowIso, complete: false }));
      }
      // A full pass reads [start, now]; a cut-short pass reads up to its last story.
      const through = r.done ? nowMs : Date.parse(r.lastT || "") || win.startMs;
      if (through > win.startMs) reads.push([win.startMs, through]);
      state.news.cursor = new Date(Math.max(win.startMs, through)).toISOString();
      for (const d of win.redo) if (!state.news.backfill.redo.includes(d)) state.news.backfill.redo.push(d);
      if (win.first && !state.news.backfill.oldest) state.news.backfill.oldest = addDays(today, -1);
      state.news.recent = recentHeadlines(mergeArticles(state.news.recent.map((x) => ({ ...x })), r.rows), { max: RECENT_KEEP });
      state.news.health = { at: nowIso, ok: !r.error, pages: r.pages, stories: r.rows.length, more: !r.done, ...(r.error ? { error: r.error } : {}) };
      state.news.lastOkAt = nowIso;
      state.news.stale = false;
      allRows.push(...r.rows);
    }

    // 2. Backfill: whole days, redo first, then back toward the archive start.
    const bf = state.news.backfill;
    const want = [];
    for (const d of bf.redo) if (want.length < 3) want.push(d);
    let cursor = bf.oldest ? addDays(bf.oldest, -1) : null;
    const cap = decisionRun ? BACKFILL_DAYS_DECISION : BACKFILL_DAYS_PER_BAKE;
    while (!bf.done && cursor && cursor >= NEWS_ARCHIVE_START && want.length < cap) { want.push(cursor); cursor = addDays(cursor, -1); }
    for (const d of want) {
      if (left() < 20000) break;
      const { startMs, endMs } = etDayBounds(d);
      const r = await fetchNewsRange(cl, { symbols, startMs, endMs, maxPages: NEWS_DAY_MAX_PAGES });
      if (r.error || !r.done) { log(`[alpaca] backfill ${d}: stopped (${r.error ? "error" : "page cap"})`); break; }
      const priorDoc = cleanNewsDay(priorDays.get(d), d);
      // A whole past day is complete; today is still filling.
      days.set(d, newsDayDoc(d, r.rows, { prior: priorDoc, updatedAt: nowIso, complete: d < today }));
      reads.push([startMs, endMs]);
      allRows.push(...r.rows);
      ran.backfill += 1;
      bf.redo = bf.redo.filter((x) => x !== d);
      if (!bf.oldest || d < bf.oldest) bf.oldest = d;
    }
    if (bf.oldest && bf.oldest <= NEWS_ARCHIVE_START) bf.done = true;
  }

  // 3. News counts for the engines (policy-news.json `alpaca`).
  if (sw.news) counts = foldAlpacaCounts(priorCounts, allRows, reads, { nowMs, symbols, gate: sw.gate });
  else if (priorCounts) counts = { ...priorCounts, gate: false };

  // A past day the live reads covered end to end (one unbroken read stretch
  // from its midnight to the next) is complete: say so in its file, so the
  // MCP does not warn on it. Only the reopened days can change.
  if (sw.news && counts?.spans?.length) {
    for (const d of hydratedNewsDates(nowMs)) {
      if (d >= today) continue;
      const doc = days.get(d) || cleanNewsDay(priorDays.get(d), d);
      if (!doc || doc.complete === true) continue;
      const { startMs, endMs } = etDayBounds(d);
      if (spanCovers(counts.spans, Math.floor(startMs / 1000), Math.floor(endMs / 1000))) days.set(d, { ...doc, complete: true, updatedAt: nowIso });
    }
  }

  // 4. Screeners, every bake.
  if (sw.movers && left() > 5000) {
    ran.movers = true;
    const [a, m] = [await cl.data("/v1beta1/screener/stocks/most-actives", { by: "volume", top: 50 }), await cl.data("/v1beta1/screener/stocks/movers", { top: 50 })];
    if (a.error && m.error) {
      state.movers.stale = true;
      state.movers.health = { at: nowIso, ok: false, error: a.error };
    } else {
      const snap = normalizeMovers(a.body, m.body, { covered: symbols, at: nowIso });
      state.movers.snap = snap;
      state.movers.history = foldMoversHistory(state.movers.history, snap, today);
      state.movers.health = { at: nowIso, ok: !a.error && !m.error, actives: snap.actives.length, gainers: snap.gainers.length, losers: snap.losers.length, ...(a.error || m.error ? { error: a.error || m.error } : {}) };
      state.movers.lastOkAt = nowIso;
      state.movers.stale = false;
    }
  }

  // 5. Corporate actions, once an ET day.
  if (sw.corp && state.corp.date !== today && left() > 5000) {
    ran.corp = true;
    const r = await fetchCorpActions(cl, { symbols, today });
    if (r.error) {
      state.corp.stale = true;
      state.corp.health = { at: nowIso, ok: false, error: r.error };
    } else {
      state.corp.items = r.rows;
      state.corp.date = today;
      const byType = {};
      for (const x of r.rows) byType[x.type] = (byType[x.type] || 0) + 1;
      state.corp.health = { at: nowIso, ok: true, pages: r.pages, items: r.rows.length, byType };
      state.corp.lastOkAt = nowIso;
      state.corp.stale = false;
    }
  }

  if (ran.news || ran.movers || ran.corp) state.updatedAt = nowIso;
  return { state, counts, days, ran, why: "read", calls: cl.stats.calls, stats: cl.stats, from: cl.from };
}

// --- files ---------------------------------------------------------------------
export async function readAlpacaPrior(dataDir) {
  try { return cleanAlpaca(JSON.parse(await readFile(resolve(dataDir, ALPACA_STATE_KEY), "utf8"))); } catch { return null; }
}
// The reopened day files, read before the wipe.
export async function readAlpacaNewsDays(dataDir, nowMs = Date.now()) {
  const out = new Map();
  for (const d of hydratedNewsDates(nowMs)) {
    try {
      const doc = cleanNewsDay(JSON.parse(await readFile(resolve(dataDir, newsDayKey(d)), "utf8")), d);
      if (doc) out.set(d, doc);
    } catch { /* not there */ }
  }
  return out;
}
export async function writeAlpacaFiles(dataDir, { state, days }) {
  const written = [];
  if (state) { await writeFile(resolve(dataDir, ALPACA_STATE_KEY), JSON.stringify(state), "utf8"); written.push(ALPACA_STATE_KEY); }
  for (const [d, doc] of days || []) {
    await writeFile(resolve(dataDir, newsDayKey(d)), JSON.stringify(doc), "utf8");
    written.push(newsDayKey(d));
  }
  return written;
}

// A compact summary for the build log, source health and the MCP.
export function alpacaSummary(state) {
  const s = cleanAlpaca(state);
  return {
    updatedAt: s.updatedAt,
    news: { lastOkAt: s.news.lastOkAt, stale: !!s.news.stale, cursor: s.news.cursor, backfill: s.news.backfill, health: s.news.health },
    movers: { lastOkAt: s.movers.lastOkAt, stale: !!s.movers.stale, days: s.movers.history.length, health: s.movers.health },
    corp: { lastOkAt: s.corp.lastOkAt, stale: !!s.corp.stale, date: s.corp.date, items: s.corp.items.length, health: s.corp.health },
  };
}

export { alpacaCredentials };
