// Structured news events (2026-11-29, owner build "news pipeline and grade v2").
//
// The per-stock AI read (attachTickerJudgments in scripts/build.mjs) used to
// end in one sentiment word, which the grade turns into one vote. The same
// call now also returns each new item as an EVENT: what kind of event, whether
// it is new, how big a surprise, over what horizon, how sure the read is, and
// whether the stock already moved. No new AI call: the events ride the
// existing per-stock request (its schema and instructions grow; see
// eventsPromptSection / NEWS_EVENTS_SCHEMA). Inputs the read did not see
// before: the name's SEC 8-K filings of the last week (lib/sec-filing-news.mjs)
// and what changed on its latest earnings call against the one before
// (transcript-<SYM>.json `prior`), plus the stock's move since each item.
//
// The events never score. They are logged (Owner-only news-events.json) with
// what the stock did 1, 5, 10 and 20 sessions later after the market (beta x
// SPY) and the sector are taken out, reusing the grade research's residual
// code (lib/grade-research.mjs residualMovesOn; no second outcome tracker).
// Each event type is measured against a bar written before the first event
// was logged (NEWS_EVENT_PASS); nothing feeds the grade until a type passes
// and the Owner says yes.
//
// Switches (Owner Settings, build): NEWS_EVENTS=0 sends the per-stock read
// exactly as before (old instructions and schema, so the read's cache keeps
// matching); NEWS_EVENT_LOG=0 stops new log rows and carries the file.
//
// Pure: no network, no AI, no file access. The bake does the reads and writes.

import { normalizeNewsTitle } from "./news-feed.mjs";
import { residualMovesOn, prepareSeries } from "./grade-research.mjs";
import { sourceTierOf } from "./news-feed.mjs";

export const NEWS_EVENTS_VERSION = "ne1";
export const NEWS_EVENT_LOG_KEY = "news-events.json";
export const NEWS_EVENT_LOG_VERSION = 1;
export const NEWS_EVENT_TYPES = Object.freeze(["earnings", "guidance", "contract", "regulatory", "legal", "management", "deal", "product", "analyst", "macro", "other"]);
export const NEWS_EVENT_LABELS = Object.freeze({
  earnings: "Earnings results", guidance: "Guidance change", contract: "Contract or order", regulatory: "Regulator or government",
  legal: "Legal or investigation", management: "Management change", deal: "Deal (merger, sale, stake)", product: "Product, approval or recall",
  analyst: "Analyst note or opinion", macro: "Industry or economy", other: "Other",
});
export const NEWS_EVENT_HORIZONS = Object.freeze([1, 5, 10, 20]);
export const NEWS_EVENT_MAX = 6;
// Log rows kept: a year of sessions is plenty for the 20-session outcome and
// the per-type read; the cap bounds the file (~80 names x a few events a week).
export const NEWS_EVENT_KEEP_DAYS = 400;
export const NEWS_EVENT_MAX_ROWS = 6000;
// Two items of one type on one name inside this many sessions are one
// cluster: only the first counts in the measurement (follow-up coverage of
// the same event would otherwise be counted again).
export const NEWS_EVENT_CLUSTER_SESSIONS = 3;
// The pass bar, written 2026-11-29 before the first event was logged (brief
// item 2): per type 30+ counted events, the 10-session residual mean (signed by
// the surprise) the same sign in both halves, and a Benjamini-Hochberg q of
// 0.10 or less across the types that have 30+.
export const NEWS_EVENT_PASS = Object.freeze({ n: 30, horizon: 10, q: 0.10 });

export function newsEventsEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.NEWS_EVENTS ?? "1").trim()); }
export function newsEventLogEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.NEWS_EVENT_LOG ?? "1").trim()); }

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (v) => (fin(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (fin(v) ? Math.round(v * 10000) / 10000 : null);
const day = (v) => { const s = String(v || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trim() + "…" : t; };

// --- the schema and instructions the per-stock read gets --------------------

export const NEWS_EVENTS_SCHEMA = Object.freeze({
  type: "array",
  maxItems: NEWS_EVENT_MAX,
  items: {
    type: "object",
    properties: {
      type: { type: "string", enum: [...NEWS_EVENT_TYPES] },
      novelty: { type: "string", enum: ["new", "repeat"] },
      surprise: { type: "integer" },
      horizon: { type: "string", enum: ["days", "quarters"] },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
      priced: { type: "string", enum: ["yes", "partly", "no", "unclear"] },
      role: { type: "string", enum: ["target", "buyer", "none"] },
      sourceTitle: { type: "string" },
    },
    required: ["type", "novelty", "surprise", "horizon", "confidence", "priced", "role", "sourceTitle"],
  },
});

// Appended to the per-stock instructions (before GENERAL RULES). Nothing
// per-ticker may appear here: the block is shared by every call of a pass so
// the provider's prompt cache keeps matching.
export const NEWS_EVENTS_PROMPT = `EVENTS FIELD — array of the distinct company events in the supplied material (headlines, SEC filings and the earnings-call lines), at most ${NEWS_EVENT_MAX}, most material first. Each item is {type, novelty, surprise, horizon, confidence, priced, role, sourceTitle}. The field is ALWAYS present; return [] when the material holds no company event.
- One item per real-world event: several headlines or a filing about the same event are ONE item.
- type: earnings (a reported quarter), guidance (a forecast raised, cut, set or withdrawn, or a pre-announcement), contract (an order, award, or customer win or loss), regulatory (an action by a regulator, government or agency, including a trading halt), legal (a lawsuit, ruling, settlement, investigation, charge, restatement or accounting problem), management (a CEO, CFO or board change), deal (a merger, acquisition, sale, spin-off, stake, offering or buyback), product (a launch, approval, recall or outage), analyst (a rating or price-target change, or an opinion piece), macro (an industry or economy story that names the company), other.
- novelty: "new" when the event first appears in the last two days of material; "repeat" when it is follow-up coverage of an older event.
- surprise: a whole number from -2 to 2 — how far the event moves the company's outlook against what was expected (-2 a major negative surprise, -1 negative, 0 as expected or no clear direction, 1 positive, 2 a major positive surprise). Analyst notes and opinion pieces are at most 1 either way.
- horizon: "days" when the effect should play out within about two weeks; "quarters" when it changes the business over quarters.
- confidence: how sure the supplied text makes the type and the surprise (high, medium, low). A headline with no body is at most medium.
- priced: read the "stock since" move printed on the item's line: "yes" when the stock already moved clearly in the surprise's direction since the item, "partly" when it moved some of the way, "no" when it has not moved or moved the other way, "unclear" when no move is printed or the surprise is 0.
- role: for a deal, "target" when this company is being bought, "buyer" when it is buying; otherwise "none".
- sourceTitle: copied exactly from one supplied headline title, SEC filing line, or earnings-call line. Never invent one.
- Events are separate from sentiment: keep the news sentiment rule above unchanged.`;

// --- inputs ------------------------------------------------------------------

// The close on or before `date` from bars ({t, c}) sorted ascending.
function closeOnOrBefore(bars, date) {
  let out = null;
  for (const b of bars) {
    const t = day(b?.t);
    if (!t || t > date) break;
    if (num(b.c) > 0) out = num(b.c);
  }
  return out;
}
function barsOf(data) {
  const b = data?._bars;
  if (Array.isArray(b) && b.length) return b.filter((x) => day(x?.t) && num(x?.c) > 0).sort((a, c) => (day(a.t) < day(c.t) ? -1 : 1));
  const ps = data?.priceSeries;
  if (ps && Array.isArray(ps.t) && Array.isArray(ps.c)) return ps.t.map((t, i) => ({ t, c: ps.c[i] })).filter((x) => day(x.t) && num(x.c) > 0).sort((a, c) => (day(a.t) < day(c.t) ? -1 : 1));
  return [];
}
// The base date for "since the item": the session close before it. An item
// published after about 16:00 ET (20:00 UTC) counts from that day's close.
function baseDateOf(publishedAt) {
  const ms = Date.parse(publishedAt || "");
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const iso = d.toISOString().slice(0, 10);
  if (d.getUTCHours() >= 20) return iso;
  return new Date(Date.parse(iso + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
}
// The stock's and SPY's % move from the close before the item to the spot.
export function moveSince(publishedAt, data, spyData) {
  const base = baseDateOf(publishedAt);
  const spot = num(data?.spot);
  if (!base || !(spot > 0)) return null;
  const c0 = closeOnOrBefore(barsOf(data), base);
  if (!(c0 > 0)) return null;
  const out = { stock: r2((spot / c0 - 1) * 100) };
  const s1 = num(spyData?.spot), s0 = closeOnOrBefore(barsOf(spyData), base);
  if (s1 > 0 && s0 > 0) out.spy = r2((s1 / s0 - 1) * 100);
  return out;
}
const fmtPct = (v) => (fin(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%` : null);
export function moveText(m) {
  if (!m || !fin(m.stock)) return "";
  return ` · stock since: ${fmtPct(m.stock)}${fin(m.spy) ? ` (SPY ${fmtPct(m.spy)})` : ""}`;
}

// 8-K filings for one name from the SEC source state (newest first, last
// seven days, the source already drops routine items).
export function filingsFor(secEvents, symbol, { limit = 4 } = {}) {
  return (Array.isArray(secEvents) ? secEvents : [])
    .filter((e) => e && e.symbols?.[0] === symbol && e.title)
    .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
    .slice(0, limit)
    .map((e) => ({ title: clip(e.title, 200), publishedAt: e.publishedAt || null, items: e.facts?.items || [], eventClass: e.facts?.eventClass || null, accession: e.facts?.accession || null, link: e.link || null }));
}

// What changed on the latest earnings call against the one before, from the
// stored brief (transcript-<SYM>.json, its `prior` block). Only a call in the
// last 100 days counts as news. Lines are short and deterministic.
export const CALL_MAX_AGE_DAYS = 100;
export function callChangesFor(detail, nowMs = Date.now()) {
  if (!detail || typeof detail !== "object" || !detail.summary) return null;
  const callDate = day(detail.callDate);
  if (!callDate) return null;
  const age = (nowMs - Date.parse(callDate + "T12:00:00Z")) / 86400000;
  if (!(age >= -1 && age <= CALL_MAX_AGE_DAYS)) return null;
  const s = detail.summary || {}, p = detail.prior || null;
  const label = (t) => (t && typeof t === "object" ? t.label || null : t || null);
  const head = `Earnings call ${detail.quarter || callDate}`;
  const lines = [];
  if (s.epsVerdict) lines.push(`EPS ${s.epsVerdict}${p?.epsVerdict ? ` (last call: ${p.epsVerdict})` : ""}`);
  const tone = label(s.mgmtTone);
  if (tone) lines.push(`management tone ${tone}${p?.mgmtTone && p.mgmtTone !== tone ? ` (was ${p.mgmtTone})` : ""}`);
  const changed = (s.guidance || []).filter((g) => g && g.metric && /raised|lowered|cut|withdrawn|new|initiated/i.test(String(g.change || ""))).slice(0, 4);
  for (const g of changed) lines.push(`guidance ${String(g.change).toLowerCase()}: ${clip(g.metric, 60)}${g.period ? ` (${clip(g.period, 20)})` : ""}${g.value ? ` ${clip(g.value, 40)}` : ""}`);
  if (!lines.length) return null;
  return { title: head, callDate, publishedAt: callDate + "T21:00:00Z", lines: lines.slice(0, 6), source: detail.source || null };
}

// The per-stock block added to the user message, and the signature part the
// read's cache adds (a new filing or call re-reads the name).
export function eventInputsBlock({ filings = [], call = null } = {}) {
  let out = "";
  if (filings.length) {
    out += `\n\nSEC 8-K filings (official company filings, last 7 days; newest first):\n` +
      filings.map((f, i) => `  ${i + 1}. [${f.publishedAt || "unknown date"}] ${f.title}`).join("\n");
  }
  if (call) {
    out += `\n\nEarnings call lines (${call.callDate}) — the latest call against the one before:\n  ${call.title}: ${call.lines.join("; ")}`;
  }
  return out;
}
export function eventInputsKey({ filings = [], call = null } = {}) {
  const f = filings.map((x) => x.accession || x.title).join(",");
  const c = call ? `${call.callDate}:${call.lines.join("|")}` : "";
  return `${NEWS_EVENTS_VERSION}|${f}|${c}`;
}

// --- cleaning the model's answer --------------------------------------------

const PRICED = ["yes", "partly", "no", "unclear"];
// Validate the model's events against what it was given. An event whose
// sourceTitle matches no supplied headline, filing or call line is dropped
// (the same rule as the catalysts), as is anything outside the enums.
export function cleanNewsEvents(raw, { headlines = [], filings = [], call = null, builtAtIso = null } = {}) {
  const list = Array.isArray(raw) ? raw : [];
  const index = new Map();
  for (const h of headlines) {
    const k = normalizeNewsTitle(h?.title);
    if (k && !index.has(k)) index.set(k, { kind: "headline", publishedAt: h.publishedAt || null, publisher: h.publisher || null, tier: sourceTierOf(h.publisher, h.sourceKind), alsoIn: Array.isArray(h.alsoIn) ? h.alsoIn.length : 0, body: !!h.body });
  }
  for (const f of filings) {
    const k = normalizeNewsTitle(f?.title);
    if (k && !index.has(k)) index.set(k, { kind: "filing", publishedAt: f.publishedAt || null, publisher: "SEC EDGAR", tier: "official", items: f.items || [], eventClass: f.eventClass || null, body: true });
  }
  if (call) {
    const k = normalizeNewsTitle(call.title);
    if (k) index.set(k, { kind: "call", publishedAt: call.publishedAt, publisher: call.source || "earnings call", tier: "official", body: true });
  }
  const out = [];
  let dropped = 0;
  const seen = new Set();
  for (const e of list) {
    const type = NEWS_EVENT_TYPES.includes(e?.type) ? e.type : null;
    const surprise = Number.isInteger(Number(e?.surprise)) ? Math.max(-2, Math.min(2, Number(e.surprise))) : null;
    const novelty = e?.novelty === "new" || e?.novelty === "repeat" ? e.novelty : null;
    const horizon = e?.horizon === "days" || e?.horizon === "quarters" ? e.horizon : null;
    const confidence = ["high", "medium", "low"].includes(e?.confidence) ? e.confidence : null;
    const title = String(e?.sourceTitle || "").trim();
    let src = index.get(normalizeNewsTitle(title)) || null;
    // A call line may be quoted with its detail after the heading.
    if (!src && call && normalizeNewsTitle(title).startsWith(normalizeNewsTitle(call.title))) src = index.get(normalizeNewsTitle(call.title));
    if (!type || surprise == null || !novelty || !horizon || !confidence || !src) { dropped++; continue; }
    const key = `${type}|${normalizeNewsTitle(title)}`;
    if (seen.has(key)) { dropped++; continue; }
    seen.add(key);
    // Analyst notes are capped at 1 either way (the instructions say so).
    const s = type === "analyst" ? Math.max(-1, Math.min(1, surprise)) : surprise;
    // A headline with no body is at most medium.
    const conf = src.kind === "headline" && !src.body && confidence === "high" ? "medium" : confidence;
    out.push({
      type, novelty, surprise: s, horizon, confidence: conf,
      priced: PRICED.includes(e?.priced) ? e.priced : "unclear",
      role: type === "deal" && (e?.role === "target" || e?.role === "buyer") ? e.role : "none",
      title: clip(title, 160),
      src: { kind: src.kind, tier: src.tier, publisher: src.publisher, ...(src.alsoIn ? { alsoIn: src.alsoIn } : {}), ...(src.items ? { items: src.items } : {}), ...(src.eventClass ? { eventClass: src.eventClass } : {}) },
      at: src.publishedAt || builtAtIso || null,
    });
    if (out.length >= NEWS_EVENT_MAX) break;
  }
  return { events: out, dropped };
}

// Deterministic events straight from 8-K item numbers that the read may not
// list on its own (no AI): a restatement (4.02), bankruptcy (1.03) or change
// of control (5.01). They carry surprise 0 (direction unknown without the
// text) except bankruptcy and restatement, which are -2.
const HARD_FILING = { restatement: { type: "legal", surprise: -2 }, bankruptcy: { type: "legal", surprise: -2 }, control: { type: "deal", surprise: 0 } };
export function filingHardEvents(filings = []) {
  const out = [];
  for (const f of filings) {
    const h = HARD_FILING[f?.eventClass];
    if (!h) continue;
    out.push({ type: h.type, novelty: "new", surprise: h.surprise, horizon: "quarters", confidence: "high", priced: "unclear", role: "none", title: clip(f.title, 160), src: { kind: "filing", tier: "official", publisher: "SEC EDGAR", items: f.items || [], eventClass: f.eventClass }, at: f.publishedAt || null, hard: f.eventClass });
  }
  return out;
}

// --- the log -----------------------------------------------------------------

export function emptyNewsEventLog() {
  return { v: NEWS_EVENT_LOG_VERSION, updatedAt: null, rows: [], coverage: null };
}
export function readNewsEventLog(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.rows)) return emptyNewsEventLog();
  return { ...emptyNewsEventLog(), ...raw, rows: raw.rows.filter((r) => r && r.sym && r.type && r.id) };
}
const rowId = (sym, e) => `${sym}|${e.type}|${normalizeNewsTitle(e.title).slice(0, 120)}`;

// Add this bake's events (one row per symbol + type + source title, first
// sighting kept) and fill each row's moves once the closes exist.
// `eventsBySym`: { SYM: [event...] } from this bake's fresh reads only (a
// reused read repeats events already logged). `series`: seriesFromChains
// output; `sectors`: symbol -> sector label; `spotOf(sym)`.
export function updateNewsEventLog(prior, { eventsBySym = {}, builtAtIso, today, series = {}, sectors = {}, spotOf = () => null, coverage = null } = {}) {
  const log = readNewsEventLog(prior);
  const byId = new Map(log.rows.map((r) => [r.id, r]));
  let added = 0;
  for (const [sym, events] of Object.entries(eventsBySym || {})) {
    for (const e of events || []) {
      const id = rowId(sym, e);
      if (byId.has(id)) continue;
      const row = {
        id, sym, seen: today, seenAt: builtAtIso, at: e.at || builtAtIso,
        type: e.type, novelty: e.novelty, surprise: e.surprise, horizon: e.horizon, confidence: e.confidence, priced: e.priced, role: e.role,
        title: e.title, src: e.src, ...(e.hard ? { hard: e.hard } : {}),
        spot: r2(num(spotOf(sym))), m: {},
      };
      byId.set(id, row);
      log.rows.push(row);
      added++;
    }
  }
  // Residual moves (beta x SPY out, sector demeaned) from the seen date's
  // close; one cross-section per date and horizon, shared by that date's rows.
  const cache = new Map();
  let filled = 0;
  for (const row of log.rows) {
    for (const h of NEWS_EVENT_HORIZONS) {
      const k = String(h);
      if (row.m?.[k]) continue;
      const ck = `${row.seen}|${h}`;
      if (!cache.has(ck)) cache.set(ck, residualMovesOn(row.seen, series, series.SPY || null, sectors, h));
      const got = cache.get(ck)?.get(row.sym);
      if (got) { (row.m ||= {})[k] = { raw: r2(got.ret), res: r2(got.residual) }; filled++; }
    }
  }
  // Keep a year, newest last; the cap drops the oldest.
  const cutoff = today ? new Date(Date.parse(today + "T12:00:00Z") - NEWS_EVENT_KEEP_DAYS * 86400000).toISOString().slice(0, 10) : null;
  let rows = log.rows.filter((r) => !cutoff || r.seen >= cutoff);
  rows.sort((a, b) => String(a.seen).localeCompare(String(b.seen)) || String(a.id).localeCompare(String(b.id)));
  if (rows.length > NEWS_EVENT_MAX_ROWS) rows = rows.slice(-NEWS_EVENT_MAX_ROWS);
  return { log: { ...log, v: NEWS_EVENT_LOG_VERSION, updatedAt: builtAtIso, rows, coverage: coverage || log.coverage || null }, added, filled };
}

// --- the measurement ------------------------------------------------------------

function sessionGap(a, b, cal) {
  if (!cal) return Math.abs((Date.parse(b) - Date.parse(a)) / 86400000) * 5 / 7;
  const ia = cal.get(a), ib = cal.get(b);
  return ia != null && ib != null ? Math.abs(ib - ia) : Math.abs((Date.parse(b) - Date.parse(a)) / 86400000) * 5 / 7;
}
// Normal-approximation two-sided p from a t value (n is 30+ wherever a p is used).
function pTwoSided(t) {
  if (!fin(t)) return null;
  const z = Math.abs(t);
  // Abramowitz-Stegun 26.2.17
  const k = 1 / (1 + 0.2316419 * z);
  const d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * k * (0.3193815 + k * (-0.3565638 + k * (1.781478 + k * (-1.821256 + k * 1.330274))));
  return Math.min(1, 2 * p);
}
const meanOf = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
function tOf(xs) {
  if (xs.length < 3) return null;
  const m = meanOf(xs);
  const v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return v > 0 ? m / Math.sqrt(v / xs.length) : null;
}
// The rows that count: new, medium or high confidence, a direction
// (surprise not 0), the outcome at the pass horizon, first of its cluster.
export function countedEvents(rows, { horizon = NEWS_EVENT_PASS.horizon, spyDates = null } = {}) {
  const cal = Array.isArray(spyDates) ? new Map(spyDates.map((d, i) => [d, i])) : null;
  const last = new Map();
  const out = [];
  for (const r of [...rows].sort((a, b) => String(a.seen).localeCompare(String(b.seen)))) {
    if (r.novelty !== "new" || r.confidence === "low" || !r.surprise) continue;
    const ck = `${r.sym}|${r.type}`;
    const prev = last.get(ck);
    if (prev && sessionGap(prev, r.seen, cal) < NEWS_EVENT_CLUSTER_SESSIONS) continue;
    last.set(ck, r.seen);
    const res = num(r.m?.[String(horizon)]?.res);
    if (res == null) continue;
    out.push({ ...r, signed: res * Math.sign(r.surprise) });
  }
  return out;
}
export function measureNewsEvents(log, { pass = NEWS_EVENT_PASS, spyDates = null } = {}) {
  const rows = readNewsEventLog(log).rows;
  const counted = countedEvents(rows, { horizon: pass.horizon, spyDates });
  const types = [];
  for (const type of NEWS_EVENT_TYPES) {
    const xs = counted.filter((r) => r.type === type);
    const vals = xs.map((r) => r.signed);
    const half = Math.floor(vals.length / 2);
    const first = vals.slice(0, half), second = vals.slice(half);
    const m = meanOf(vals), m1 = meanOf(first), m2 = meanOf(second);
    const t = tOf(vals);
    types.push({
      type, label: NEWS_EVENT_LABELS[type], logged: rows.filter((r) => r.type === type).length, n: vals.length,
      mean: r2(m), firstHalf: r2(m1), secondHalf: r2(m2), t: r2(t), p: vals.length >= pass.n ? r4(pTwoSided(t)) : null,
      // The raw move beside it (market and sector left in), for context.
      rawMean: r2(meanOf(xs.map((r) => num(r.m?.[String(pass.horizon)]?.raw) * Math.sign(r.surprise)).filter(fin))),
      sameSign: m1 != null && m2 != null && Math.sign(m1) === Math.sign(m2) && Math.sign(m1) !== 0,
    });
  }
  // Benjamini-Hochberg over the types with a p.
  const tested = types.filter((t) => t.p != null).sort((a, b) => a.p - b.p);
  const mN = tested.length;
  let running = 1;
  for (let i = mN - 1; i >= 0; i--) {
    running = Math.min(running, (tested[i].p * mN) / (i + 1));
    tested[i].q = r4(running);
  }
  for (const t of types) {
    if (t.n < pass.n) t.status = t.n ? "collecting" : "waiting";
    else if (!t.sameSign) t.status = "fail";
    else if (t.q != null && t.q <= pass.q) t.status = "pass";
    else t.status = "inconclusive";
    // A passing type whose signed move is negative means the stock went the
    // other way from the surprise: still a measured effect, said plainly.
    if (t.status === "pass") t.direction = t.mean > 0 ? "with the surprise" : "against the surprise";
  }
  const counts = { pass: 0, fail: 0, inconclusive: 0, collecting: 0, waiting: 0 };
  for (const t of types) counts[t.status]++;
  return {
    v: NEWS_EVENT_LOG_VERSION, pass: { ...pass }, logged: rows.length, counted: counted.length,
    first: rows[0]?.seen || null, last: rows[rows.length - 1]?.seen || null,
    withOutcome: rows.filter((r) => r.m?.[String(pass.horizon)]).length,
    types, counts,
    note: "Each event type's stock move over the next 10 sessions with the market (beta x SPY) and the sector taken out, signed by the surprise the read gave. Measurement only: no event type feeds the grade until it passes and the Owner says yes.",
  };
}

// The Evidence board row ("News events").
export const NEWS_EVENTS_START = "2026-11-30";
export function newsEventsEvidenceTest(measure, { today = null, projectDate = null } = {}) {
  if (!measure) return null;
  const best = [...measure.types].sort((a, b) => b.n - a.n)[0] || null;
  const have = best?.n || 0;
  const passing = measure.types.filter((t) => t.status === "pass").map((t) => t.type);
  const failing = measure.types.filter((t) => t.status === "fail").map((t) => t.type);
  const measured = measure.types.filter((t) => t.n >= measure.pass.n).length;
  const verdict = measured ? (passing.length ? "pass" : failing.length === measured ? "fail" : "inconclusive") : null;
  return {
    id: "news-events", name: "News events", lane: "signals",
    question: "Does each kind of news event (guidance, deals, legal, analyst notes and the rest) move the stock over the next 10 sessions, after the market and the sector, in the direction the news read says?",
    start: NEWS_EVENTS_START, due: null,
    projected: today && projectDate ? projectDate({ have, need: measure.pass.n, since: measure.first || NEWS_EVENTS_START, today }) : null,
    progress: { have, need: measure.pass.n, unit: "counted events of the busiest type" },
    read: { logged: measure.logged, counted: measure.counted, passing, failing, types: measure.types.filter((t) => t.n).map((t) => ({ type: t.type, n: t.n, mean: t.mean, q: t.q ?? null, status: t.status })) },
    rule: "Per event type: 30+ counted events (new, medium or high confidence, a direction, first of a 3-session cluster), the 10-session residual move signed by the surprise the same sign in both halves, and a Benjamini-Hochberg q of 0.10 or less across the types. A type that passes feeds the grade only after the Owner says yes.",
    status: verdict || (have >= measure.pass.n ? "ready" : have > 0 ? "collecting" : "waiting"), verdict,
  };
}

// --- per-name summary for other parts (grade v2, position checks, data check) ----

// The events that still matter today for one name: new or repeat, not low
// confidence, seen in the last `days` calendar days.
export function liveEventsFor(rows, sym, { today, days = 7 } = {}) {
  if (!today) return [];
  const cut = new Date(Date.parse(today + "T12:00:00Z") - days * 86400000).toISOString().slice(0, 10);
  return (rows || []).filter((r) => r.sym === sym && r.seen >= cut && r.confidence !== "low");
}

// The data check's input (lib/data-checks.mjs "news-events"): how many names
// got an event read this bake, fresh or reused, and how many events the
// cleaner dropped as unsupported or out of range.
export function eventCoverage({ names = 0, read = 0, fresh = 0, events = 0, dropped = 0, failed = 0, at = null } = {}) {
  return { names, read, fresh, events, dropped, failed, at };
}

// Helper for tests and the bench: prepare a {dates, closes} map.
export function seriesMap(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) out[k] = prepareSeries(v);
  return out;
}
