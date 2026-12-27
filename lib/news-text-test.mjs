// Fuller news text: a one-time test (build 20, 2026-12-23; docs/news-text-test.md).
//
// Does the per-stock news read call the next two sessions better when it has
// each story's text, or would the headline alone do as well? The live read
// already gets the text of stored stories (lib/news-read-inputs.mjs, #1110);
// this test reads the same saved stories twice, once with the titles only and
// once with the titles and their text, and scores both reads with the news
// read score's own rule (lib/news-read-score.mjs, #1133).
//
// What is read: the Alpaca stories saved from 2026-07-01 to 2026-12-18 (the
// model knows the world up to June 2026, so July on is fair), grouped by stock
// and by the close the story could not have moved ("slate": one stock, one
// reaction), keeping only stories that came out before that reaction's first
// session opened, so every read is made before the market reacted. At most 8
// stories a slate, picked by the live read's own ranking (pickReadRows). Both
// arms get the same stories in the same order with the live read's line
// format; the only difference is the SUMMARY line under each title. No price
// move is printed in either arm.
//
// The pass mark, written down before the first read (2026-12-23):
// - The outcome is the score's: the stock's move over the first two sessions
//   after the market and its sector, one per stock and reaction (the
//   strongest event), stories read before the reaction only.
// - A pair is a slate where both reads called a direction that the score can
//   grade. At least 300 pairs before any verdict ("too few" under that).
// - "text helps": the text read is right at least 3 points more often than
//   the headline read, the 95% range of that gap (paired bootstrap, 2,000
//   draws, fixed seed) is wholly above zero, and the gap is still zero or
//   more on the slates where no story title or text reports a price move.
// - "text hurts": the same the other way (3+ points worse, range wholly below
//   zero).
// - Anything else is "not shown": a small gap either way is not a yes or a no.
// No figure is printed before the test ends, and the stop rule never reads one.
//
// Money: at most $0.60 and 150 calls a night, $9 in all; a night is skipped
// when the day's AI spend is already $4.50 or more; it never passes the $5.50
// guard; it ends by 2027-01-12 with what it has. Report only: nothing reads
// its result into a pick, a grade, an engine or another AI call.
//
// The state is a raw private record (never synced, never served by /data):
// NEWS_TEXT_TEST_KEY. Public logs print counts, dollars and shares only.

import { NEWS_EVENTS_SCHEMA, NEWS_EVENTS_PROMPT, cleanNewsEvents, baseDateOf, reportsMove } from "./news-events.mjs";
import { scoredRows, onePerOutcome, agreement } from "./news-read-score.mjs";
import { storyRow, pickReadRows, READ_SLOTS } from "./news-read-inputs.mjs";
import { newsSubjects } from "./alpaca/news.mjs";
import { sourceTierOf } from "./news-feed.mjs";
import { indexOnOrBefore } from "./grade-research.mjs";

export const NEWS_TEXT_TEST_VERSION = 1;
export const NEWS_TEXT_TEST_KEY = "_stonks/news-text-test/v1/state.json";
export const NEWS_TEXT_TEST_CALL_TYPE = "news-text-test";
export const TEXT_TEST = Object.freeze({
  from: "2026-07-01", to: "2026-12-18",   // story dates (US Eastern), both ends in
  perSlate: READ_SLOTS,                   // stories a slate, as the live read
  perCall: 6,                             // slates in one request
  maxSlates: 5000,
  totalUsd: 9, nightUsd: 0.6, busyUsd: 4.5, guardUsd: 5.5, minRoomUsd: 0.05,
  nightCalls: 150, runMs: 10 * 60 * 1000, concurrency: 4, checkpointEvery: 10, maxTries: 3,
  endDate: "2027-01-12", earliestMinute: 18 * 60,   // the 19:00 ET job only
  minPairs: 300, minGain: 0.03, draws: 2000, seed: 20261223,
});

export function newsTextTestOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.NEWS_TEXT_TEST ?? "1").trim()); }

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r3 = (v) => (fin(v) ? Math.round(v * 1000) / 1000 : null);
const r4 = (v) => (fin(v) ? Math.round(v * 10000) / 10000 : null);
const arr = (v) => (Array.isArray(v) ? v : []);
const ET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function etOf(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return null;
  const p = Object.fromEntries(ET.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
}
// FNV-1a: a fixed, spread-out read order.
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
// A story text "reports a move" when one of its sentences does (the score's
// own title rule, sentence by sentence).
function textReportsMove(text) {
  return String(text || "").split(/(?<=[.!])\s+/).some((s) => reportsMove(s));
}

// --- the slates -----------------------------------------------------------------

// docs: Alpaca day files ({ articles }); spy: the SPY series ({ dates, index });
// symbols: the stocks that can be scored (a series, not a fund).
export function buildSlates(docs, { spy, symbols, from = TEXT_TEST.from, to = TEXT_TEST.to, perSlate = TEXT_TEST.perSlate, limit = TEXT_TEST.maxSlates } = {}) {
  const ok = symbols instanceof Set ? symbols : new Set(arr(symbols));
  const groups = new Map();
  const seen = new Set();
  let stories = 0;
  for (const doc of arr(docs)) {
    for (const a of arr(doc?.articles)) {
      if (!a || seen.has(a.id)) continue;
      const et = etOf(a.t);
      if (!et || et.date < from || et.date > to) continue;
      const row = storyRow(a);
      if (!row) continue;
      seen.add(a.id);
      const iso = baseDateOf(a.t);
      const i = iso && spy ? indexOnOrBefore(spy, iso) : null;
      if (i == null || i < 0 || i + 2 >= spy.dates.length) continue;
      const base = spy.dates[i], next = spy.dates[i + 1];
      // Before the reaction's first session opened.
      if (!(et.date < next || (et.date === next && et.mins < 9 * 60 + 30))) continue;
      for (const sym of newsSubjects(a)) {
        if (!ok.has(sym)) continue;
        const id = `${sym}|${base}`;
        if (!groups.has(id)) groups.set(id, { id, sym, base, rows: [] });
        groups.get(id).rows.push(row);
        stories++;
      }
    }
  }
  const out = [];
  for (const g of groups.values()) {
    const lastMs = Math.max(...g.rows.map((r) => Date.parse(r.publishedAt)));
    const picked = pickReadRows(g.rows, { names: () => true, material: () => false, nowMs: lastMs, slots: perSlate }).rows;
    const text = picked.filter((r) => r.body).length;
    // Without any text both reads see the same thing: nothing to test.
    if (!text) continue;
    const at = new Date(lastMs).toISOString();
    const mv = picked.some((r) => reportsMove(r.title) || textReportsMove(r.body)) ? 1 : 0;
    out.push({ id: g.id, sym: g.sym, base: g.base, at, rows: picked, text, mv, h: hash(g.id) });
  }
  out.sort((a, b) => a.h - b.h || (a.id < b.id ? -1 : 1));
  return { slates: out.slice(0, limit), found: out.length, stories, groups: groups.size };
}

// --- the request ------------------------------------------------------------------

export const TEXT_TEST_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    items: {
      type: "array",
      items: { type: "object", properties: { id: { type: "string" }, events: NEWS_EVENTS_SCHEMA }, required: ["id", "events"] },
    },
  },
  required: ["items"],
});

// The same for both reads and every call, so the prompt cache keeps matching.
export const TEXT_TEST_SYSTEM = `You read company news for a stock research site. Each request holds the news material of several stocks, each under its own id (S1, S2, ...). Read each stock on its own: material under one id says nothing about another. Return {"items": [...]} with one item {id, events} for every id in the request, in the same order, following the EVENTS FIELD rules below. This request has no sentiment field. No price move is printed on any line, so "priced" is "unclear".

${NEWS_EVENTS_PROMPT}`;

// One stock's block, in the live read's own line format. withText adds the
// SUMMARY line under each title that has one.
export function slateBlock(slate, key, withText) {
  const et = etOf(slate.at);
  const lines = [
    `=== ${key}`,
    `Today's date: ${et ? et.date : String(slate.at).slice(0, 10)}`,
    `Ticker: ${slate.sym}`,
    "Recent articles (newest first — article bodies, when present, are the strongest source; otherwise the title + publisher + date are the signal):",
  ];
  slate.rows.forEach((r, i) => {
    lines.push(`${i + 1}. [${r.publishedAt}] (${r.publisher} · ${sourceTierOf(r.publisher, r.sourceKind)}) ${r.title}`);
    if (withText && r.body) lines.push(`   SUMMARY (${r.bodyPublisher || r.publisher}): ${r.body}`);
  });
  return lines.join("\n");
}
export function batchMessage(batch, withText) {
  return batch.map((s, i) => slateBlock(s, `S${i + 1}`, withText)).join("\n\n");
}
// The rows a read had: the headline read never saw the text.
export function armRows(slate, withText) {
  return slate.rows.map((r) => (withText ? r : { ...r, body: null, contentKind: "headline" }));
}

function parseItems(text) {
  const s = String(text || "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { const j = JSON.parse(s.slice(a, b + 1)); return Array.isArray(j?.items) ? j.items : null; } catch { return null; }
}
// Compact event: [surprise, new?, type, confidence, at, title, offTopic?].
function compact(ev) { return [ev.surprise, ev.novelty === "new" ? 1 : 0, ev.type, ev.confidence, ev.at, String(ev.title || "").slice(0, 240), ev.offTopic ? 1 : 0]; }
// The model's answer for one batch -> id -> compact events, for the slates it
// answered (a missing or malformed item is read again another night).
export function readAnswer(text, batch, withText) {
  const items = parseItems(text);
  const out = new Map();
  if (!items) return out;
  batch.forEach((slate, i) => {
    const item = items.find((x) => String(x?.id || "").trim() === `S${i + 1}`);
    if (!item || !Array.isArray(item.events)) return;
    const { events } = cleanNewsEvents(item.events, { headlines: armRows(slate, withText), builtAtIso: slate.at });
    out.set(slate.id, events.map(compact));
  });
  return out;
}

// --- the state ------------------------------------------------------------------

export function emptyState() {
  return { v: NEWS_TEXT_TEST_VERSION, status: "running", startedAt: null, finished: null, config: null, spentUsd: 0, calls: 0, nights: [], tries: {}, slates: {}, result: null };
}
// A file that is there but will not read stops the test (throws): nothing is
// spent or overwritten.
export function parseState(raw) {
  if (raw == null || raw === "") return emptyState();
  const j = JSON.parse(raw);
  if (!j || typeof j !== "object" || j.v !== NEWS_TEXT_TEST_VERSION) throw new Error("news-text-test: unreadable state");
  return { ...emptyState(), ...j, nights: arr(j.nights), tries: j.tries && typeof j.tries === "object" ? j.tries : {}, slates: j.slates && typeof j.slates === "object" ? j.slates : {} };
}
// The larger of what the state says and what the AI cost ledger booked under
// this call type, US Eastern day by day.
export function spentSoFar(state, usage = null, history = null) {
  const byDay = new Map();
  const put = (d, usd) => { if (d && fin(usd)) byDay.set(d, Math.max(byDay.get(d) || 0, usd)); };
  for (const row of arr(history?.etDays)) put(row?.d, row?.types?.[NEWS_TEXT_TEST_CALL_TYPE]?.usd);
  for (const [d, row] of Object.entries(usage?.etCost || {})) put(d, row?.types?.[NEWS_TEXT_TEST_CALL_TYPE]?.usd);
  return Math.max(Number(state?.spentUsd) || 0, [...byDay.values()].reduce((a, b) => a + b, 0));
}
// Tonight's limit. daySpentUsd: the larger of the UTC day's and the US
// Eastern day's AI spend so far. 0 = skip the night.
export function roomTonight({ spentUsd = 0, daySpentUsd = 0, guardUsd } = {}, L = TEXT_TEST) {
  if (daySpentUsd >= L.busyUsd) return 0;
  const guard = Math.min(L.guardUsd, fin(guardUsd) && guardUsd > 0 ? guardUsd : L.guardUsd);
  const room = Math.min(L.nightUsd, L.totalUsd - spentUsd, guard - daySpentUsd);
  return room >= L.minRoomUsd ? r4(room) : 0;
}
export function pendingSlates(state, slates, L = TEXT_TEST) {
  return slates.filter((s) => !state.slates[s.id] && (state.tries[s.id] || 0) < L.maxTries);
}
// afterRun: the last night (the end date) ends the test once it has read.
export function whyFinished(state, { spentUsd = 0, date, pending = 1, afterRun = false } = {}, L = TEXT_TEST) {
  if (!pending) return "every slate read";
  if (L.totalUsd - spentUsd < L.minRoomUsd) return "the $9 budget is used up";
  if (date > L.endDate || (afterRun && date >= L.endDate)) return `the end date (${L.endDate})`;
  return null;
}

// Read the pending slates, both ways per batch, inside tonight's limits.
// ask({ message, withText }) -> { text, usd } (throws; err.stop ends the run).
// A batch counts only when both reads answered; a slate either read left out
// is tried again another night, up to maxTries.
export async function runReads(state, pending, { ask, roomUsd, nowMs = () => Date.now(), deadlineMs, onCheckpoint = null } = {}, L = TEXT_TEST) {
  const batches = [];
  for (let i = 0; i < pending.length; i += L.perCall) batches.push(pending.slice(i, i + L.perCall));
  const run = { usd: 0, calls: 0, batches: 0, read: 0, failed: 0, stopped: null };
  let next = 0, sinceCheckpoint = 0, inFlight = 0;
  // Each batch costs two calls; the estimate follows what batches cost, and
  // batches still in flight count against tonight's limit.
  let costPerBatch = 0.01;
  const worker = async () => {
    while (!run.stopped && next < batches.length) {
      if (run.calls + 2 > L.nightCalls) { run.stopped = `tonight's ${L.nightCalls} calls used`; break; }
      if (run.usd + costPerBatch * (inFlight + 1) > roomUsd) { run.stopped = "tonight's limit reached"; break; }
      if (nowMs() > deadlineMs) { run.stopped = "out of time"; break; }
      const batch = batches[next++];
      run.calls += 2;
      inFlight++;
      const got = await Promise.allSettled([ask({ message: batchMessage(batch, false), withText: false }), ask({ message: batchMessage(batch, true), withText: true })]);
      inFlight--;
      const usd = got.reduce((s, g) => s + (Number(g.status === "fulfilled" ? g.value?.usd : g.reason?.usd) || 0), 0);
      run.usd += usd;
      const bad = got.find((g) => g.status === "rejected");
      if (bad) {
        run.failed++;
        for (const s of batch) state.tries[s.id] = (state.tries[s.id] || 0) + 1;
        if (bad.reason?.stop) run.stopped = String(bad.reason?.message || bad.reason).split("\n")[0].slice(0, 120);
        continue;
      }
      const [a, b] = got.map((g) => g.value);
      run.batches++;
      costPerBatch = Math.max(costPerBatch * 0.8, usd * 1.5);
      const ha = readAnswer(a?.text, batch, false), tb = readAnswer(b?.text, batch, true);
      for (const s of batch) {
        if (ha.has(s.id) && tb.has(s.id)) {
          state.slates[s.id] = { s: s.sym, b: s.base, at: s.at, n: s.rows.length, tx: s.text, mv: s.mv, h: ha.get(s.id), t: tb.get(s.id) };
          delete state.tries[s.id];
          run.read++;
        } else state.tries[s.id] = (state.tries[s.id] || 0) + 1;
      }
      if (onCheckpoint && ++sinceCheckpoint >= L.checkpointEvery) { sinceCheckpoint = 0; await onCheckpoint(run); }
    }
  };
  await Promise.all(Array.from({ length: L.concurrency }, worker));
  return run;
}

// --- the score ------------------------------------------------------------------

function rowsOf(state, arm) {
  const out = [];
  for (const [id, sl] of Object.entries(state.slates)) {
    arr(sl[arm]).forEach((e, j) => {
      out.push({
        id: `${id}#${arm}${j}`, slate: id, sym: sl.s, at: e[4], title: e[5], src: { kind: "headline" },
        surprise: e[0], novelty: e[1] ? "new" : "repeat", type: e[2], confidence: e[3], offTopic: !!e[6], seenAt: sl.at,
      });
    });
  }
  return out;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// Paired gap (text right - headline right) with its 95% range.
export function pairedGap(diffs, { draws = TEXT_TEST.draws, seed = TEXT_TEST.seed } = {}) {
  const n = diffs.length;
  if (!n) return { n: 0, gain: null, lo: null, hi: null };
  const gain = diffs.reduce((s, x) => s + x, 0) / n;
  const rnd = mulberry32(seed);
  const means = [];
  for (let d = 0; d < draws; d++) { let s = 0; for (let i = 0; i < n; i++) s += diffs[Math.floor(rnd() * n)]; means.push(s / n); }
  means.sort((a, b) => a - b);
  return { n, gain: r3(gain), lo: r3(means[Math.floor(0.025 * draws)]), hi: r3(means[Math.ceil(0.975 * draws) - 1]) };
}
export function verdictOf({ n, gain, lo, hi, noMoveGain }, L = TEXT_TEST) {
  if (!n || n < L.minPairs) return "too few";
  if (lo > 0 && gain >= L.minGain && fin(noMoveGain) && noMoveGain >= 0) return "text helps";
  if (hi < 0 && gain <= -L.minGain) return "text hurts";
  return "not shown";
}
export function scoreTest(state, { series = {}, sectors = {} } = {}, L = TEXT_TEST) {
  const arm = (k) => onePerOutcome(scoredRows(rowsOf(state, k), { series, sectors }).filter((x) => x.blind));
  const head = arm("h"), text = arm("t");
  const key = (x) => `${x.sym}|${x.base}`;
  const hm = new Map(head.map((x) => [key(x), x])), tm = new Map(text.map((x) => [key(x), x]));
  const pairs = [...tm.keys()].filter((k) => hm.has(k)).sort().map((k) => {
    const h = hm.get(k), t = tm.get(k);
    return { k, h: h.d2 * h.sign > 0 ? 1 : 0, t: t.d2 * t.sign > 0 ? 1 : 0, mv: state.slates[t.row.slate]?.mv ? 1 : 0, same: h.sign === t.sign };
  });
  const all = pairedGap(pairs.map((p) => p.t - p.h), L);
  const noMove = pairedGap(pairs.filter((p) => !p.mv).map((p) => p.t - p.h), L);
  const share = (xs, f) => (xs.length ? r3(xs.filter(f).length / xs.length) : null);
  const ids = Object.keys(state.slates);
  const slates = ids.length;
  const hs = new Set(head.map((x) => x.row.slate)), ts = new Set(text.map((x) => x.row.slate));
  return {
    slates,
    pairs: all.n,
    headlineRight: share(pairs, (p) => p.h), textRight: share(pairs, (p) => p.t),
    sameDirection: share(pairs, (p) => p.same),
    gain: all.gain, lo: all.lo, hi: all.hi,
    noMove: { pairs: noMove.n, gain: noMove.gain, lo: noMove.lo, hi: noMove.hi },
    // How often each read made a call the score could grade, and each read's
    // own score (all its graded calls, not only the pairs).
    calls: { headline: share(ids, (id) => hs.has(id)), text: share(ids, (id) => ts.has(id)) },
    headline: agreement(head), text: agreement(text),
    verdict: verdictOf({ n: all.n, gain: all.gain, lo: all.lo, hi: all.hi, noMoveGain: noMove.gain }, L),
  };
}

// --- the night's record and the log --------------------------------------------------

export function finishNight(state, { date, nowMs = Date.now(), run = null, spentUsd = 0, why = null, pending = 0, found = 0, finished = null, result = null } = {}) {
  const next = { ...state, nights: [...state.nights] };
  if (!next.startedAt && run?.calls) next.startedAt = new Date(nowMs).toISOString();
  // spentUsd: spentSoFar before tonight's reads (never under the state's own).
  next.spentUsd = r4(Math.max(spentUsd, Number(state.spentUsd) || 0) + (run?.usd || 0));
  next.calls = (Number(state.calls) || 0) + (run?.calls || 0);
  next.nights.push({ d: date, read: run?.read || 0, calls: run?.calls || 0, usd: r4(run?.usd || 0), why: run?.stopped || why || null, pending, found });
  if (next.nights.length > 60) next.nights = next.nights.slice(-60);
  if (finished) { next.status = "done"; next.finished = finished; next.result = result; }
  return next;
}
// Counts, dollars and shares only: the Actions log is public. The figures
// appear once, when the test has ended.
export function logLines(state) {
  const night = state.nights[state.nights.length - 1] || {};
  const lines = [`news-text-test: ${Object.keys(state.slates).length} slates read in all, ${night.read || 0} tonight (${night.calls || 0} calls, $${(night.usd || 0).toFixed(2)}); $${(Number(state.spentUsd) || 0).toFixed(2)} of $${TEXT_TEST.totalUsd} spent; ${night.pending ?? 0} left${night.why ? `; stopped: ${night.why}` : ""}`];
  const r = state.result;
  if (state.status === "done" && r) {
    const pct = (x) => (fin(x) ? `${Math.round(x * 1000) / 10}%` : "-");
    const pts = (x) => (fin(x) ? `${x >= 0 ? "+" : ""}${Math.round(x * 1000) / 10} pts` : "-");
    lines.push(`news-text-test: finished (${state.finished}). Verdict: ${r.verdict}. ${r.pairs} pairs: headline read right ${pct(r.headlineRight)}, text read right ${pct(r.textRight)}, gap ${pts(r.gain)} (95% range ${pts(r.lo)} to ${pts(r.hi)}); without move reports ${r.noMove.pairs} pairs, gap ${pts(r.noMove.gain)}`);
    lines.push(`news-text-test: calls graded on ${pct(r.calls.headline)} of slates (headline) and ${pct(r.calls.text)} (text); headline read ${r.headline.n} graded, ${pct(r.headline.rate)} right (chance ${pct(r.headline.chance)}); text read ${r.text.n} graded, ${pct(r.text.rate)} right (chance ${pct(r.text.chance)})`);
  }
  return lines;
}
