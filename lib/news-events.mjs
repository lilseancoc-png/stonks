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

import { normalizeNewsTitle, titleTokens } from "./news-feed.mjs";
import { residualMovesOn, prepareSeries } from "./grade-research.mjs";
import { sourceTierOf } from "./news-feed.mjs";
import { PASS_RULE, recordVerdict, testOf } from "./pass-rule.mjs";

// ne2 (2026-11-29, labeling audit): size fields (detail, hits, amountUsdM,
// period), a fuller earnings-call block, novelty dated by rule for calls and
// filings, an impact level and a needs-review flag on every event.
export const NEWS_EVENTS_VERSION = "ne2";
export const NEWS_EVENT_LOG_KEY = "news-events.json";
export const NEWS_EVENT_LOG_VERSION = 2;
export const NEWS_EVENT_TYPES = Object.freeze(["earnings", "guidance", "contract", "regulatory", "legal", "management", "deal", "product", "analyst", "macro", "other"]);
export const NEWS_EVENT_LABELS = Object.freeze({
  earnings: "Earnings results", guidance: "Guidance change", contract: "Contract or order", regulatory: "Regulator or government",
  legal: "Legal or investigation", management: "Management change", deal: "Deal (merger, sale, stake)", product: "Product, approval or recall",
  analyst: "Analyst note or opinion", macro: "Industry or economy", other: "Other",
});
export const NEWS_EVENT_HORIZONS = Object.freeze([1, 5, 10, 20]);
// What an event changes, as the read states it (size fields, ne2).
export const NEWS_EVENT_HITS = Object.freeze(["revenue", "eps", "margin", "cash", "guidance", "none"]);
export const NEWS_EVENT_MAX = 6;
// Log rows kept (2026-12-23). Every row stays whole for 90 days, the longest any
// reader looks back (the big-news list, the fact check). After that only the
// rows a measure can score stay, up to 400 days and without the text no measure
// reads: a type is judged on 126 trading days (lib/pass-rule.mjs). Until then
// the log was cut at its newest 6,000 rows, which at the live rate (about 266 a
// trading day) is 22 trading days, so no type could ever have been judged. The
// cap is now only a guard on the file's size: past it the oldest rows no
// measure can score go first.
export const NEWS_EVENT_DETAIL_DAYS = 90;
export const NEWS_EVENT_KEEP_DAYS = 400;
export const NEWS_EVENT_MAX_ROWS = 40000;
// Two items of one type on one name inside this many sessions are one
// cluster: only the first counts in the measurement (follow-up coverage of
// the same event would otherwise be counted again).
export const NEWS_EVENT_CLUSTER_SESSIONS = 3;
// The pass bar, written 2026-11-29 before the first event was logged (brief
// item 2): per type 30+ counted events, the 10-session residual mean (signed by
// the surprise) the same sign in both halves, and a Benjamini-Hochberg q of
// 0.10 or less across the types that have 30+. Since 2026-12-23, before any
// type had 30, each type is judged once by the one pass rule
// (lib/pass-rule.mjs): 126 trading days after its first event, with a t of 3 or
// more. Before that day the same bar at t 2.5 is "watch".
export const NEWS_EVENT_PASS = Object.freeze({ n: 30, horizon: 10, q: 0.10, days: PASS_RULE.days, t: PASS_RULE.passT, watchT: PASS_RULE.watchT });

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
      detail: { type: "string" },
      hits: { type: "string", enum: [...NEWS_EVENT_HITS] },
      amountUsdM: { type: "number" },
      period: { type: "string" },
      sourceTitle: { type: "string" },
    },
    required: ["type", "novelty", "surprise", "horizon", "confidence", "priced", "role", "detail", "hits", "amountUsdM", "period", "sourceTitle"],
  },
});

// Appended to the per-stock instructions (before GENERAL RULES). Nothing
// per-ticker may appear here: the block is shared by every call of a pass so
// the provider's prompt cache keeps matching.
export const NEWS_EVENTS_PROMPT = `EVENTS FIELD — array of the distinct company events in the supplied material (headlines, SEC filings and the earnings-call lines), at most ${NEWS_EVENT_MAX}, most material first. Each item is {type, novelty, surprise, horizon, confidence, priced, role, detail, hits, amountUsdM, period, sourceTitle}. The field is ALWAYS present; return [] when the material holds no company event.
- One item per real-world event: several headlines or a filing about the same event are ONE item.
- type: earnings (a reported quarter), guidance (a forecast raised, cut, set or withdrawn, or a pre-announcement), contract (an order, award, or customer win or loss), regulatory (an action by a regulator, government or agency, including a trading halt), legal (a lawsuit, ruling, settlement, investigation, charge, restatement or accounting problem), management (a CEO, CFO or board change), deal (a merger, acquisition, sale, spin-off, stake, offering or buyback), product (a launch, approval, recall or outage), analyst (a rating or price-target change, or an opinion piece), macro (an industry or economy story that names the company), other.
- novelty: "new" when the event first appears in the last two days of material; "repeat" when it is follow-up coverage of an older event.
- surprise: a whole number from -2 to 2 — how far the event moves the company's outlook against what was expected (-2 a major negative surprise, -1 negative, 0 as expected or no clear direction, 1 positive, 2 a major positive surprise). Analyst notes and opinion pieces are at most 1 either way.
- horizon: "days" when the effect should play out within about two weeks; "quarters" when it changes the business over quarters.
- confidence: how sure the supplied text makes the type and the surprise (high, medium, low). A headline with no body is at most medium.
- priced: read the "stock since" move printed on the item's line: "yes" when the stock already moved clearly in the surprise's direction since the item, "partly" when it moved some of the way, "no" when it has not moved or moved the other way, "unclear" when no move is printed or the surprise is 0.
- role: for a deal, "target" when this company is being bought, "buyer" when it is buying; otherwise "none".
- detail: what happened in at most 15 plain words, with the key number if the material gives one (e.g. "No more H20 sales to China; about $10B of yearly revenue lost").
- hits: what the event changes most: revenue, eps, margin, cash (a charge, fine, deal payment or buyback), guidance, or none.
- amountUsdM: the dollar size the material states, in millions of US dollars, as a positive number (a $10B loss is 10000, a $2.4B quarter of sales is 2400); 0 when the material gives no dollar figure. Never estimate one.
- period: the period that amount covers as the material says it ("Q4 FY27", "a year", "one-time"); "" when none.
- sourceTitle: copied exactly from one supplied headline title, SEC filing line, or earnings-call line (an earnings-call line is quoted from its start, e.g. "Earnings call Q3 2027 — risk: ..."). Never invent one.
- A headline marked "may be about another company" is about this company only if its text says so; otherwise leave it out or use type macro.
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
// The close the move is read from: that day's when the item came out at or
// after the 16:00 ET close, else the session before (New York time, so the
// same rule holds in winter and summer).
const ET_PARTS = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function etPartsOf(publishedAt) {
  const ms = Date.parse(publishedAt || "");
  if (!Number.isFinite(ms)) return null;
  const p = Object.fromEntries(ET_PARTS.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
}
const dayBefore = (iso) => new Date(Date.parse(iso + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
export function baseDateOf(publishedAt) {
  const p = etPartsOf(publishedAt);
  if (!p) return null;
  return p.mins >= 16 * 60 ? p.iso : dayBefore(p.iso);
}
// An article that reports a move ("Soars 7%", "shares fall 6% as ...")
// came out after the move it reports (event desk, 2026-12-03). Its move is
// read from the close before the session that moved: the publish day's
// session from 09:30 ET on, the session before when it came out before the
// open. Bars decide which days were sessions.
export function moveBaseDateOf(publishedAt, bars) {
  const p = etPartsOf(publishedAt);
  if (!p) return null;
  const dates = bars.map((b) => day(b.t)).filter(Boolean);
  const onOrBefore = (d) => { let out = null; for (const x of dates) { if (x > d) break; out = x; } return out; };
  const before = (d) => { let out = null; for (const x of dates) { if (x >= d) break; out = x; } return out; };
  const moved = p.mins >= 9 * 60 + 30 ? onOrBefore(p.iso) : before(p.iso);
  if (!moved) return null;
  return before(moved);
}
// The stock's and SPY's % move from the close before the item to the spot.
// `opts.fromPrior`: the item reports a move that already happened (see
// moveBaseDateOf); the base is the close before that move.
export function moveSince(publishedAt, data, spyData, opts = {}) {
  const bars = barsOf(data);
  const base = opts?.fromPrior ? moveBaseDateOf(publishedAt, bars) : baseDateOf(publishedAt);
  const spot = num(data?.spot);
  if (!base || !(spot > 0)) return null;
  const c0 = closeOnOrBefore(bars, base);
  if (!(c0 > 0)) return null;
  const out = { stock: r2((spot / c0 - 1) * 100) };
  const s1 = num(spyData?.spot), s0 = closeOnOrBefore(barsOf(spyData), base);
  if (s1 > 0 && s0 > 0) out.spy = r2((s1 / s0 - 1) * 100);
  if (opts?.fromPrior) out.fromPrior = true;
  return out;
}
// The move for one event (or headline): from before the reported move when
// the title reports one and the v2 labels are on, else as before.
export function eventMoveSince(ev, data, spyData, env = process.env) {
  const fromPrior = eventLabelsV2On(env) && reportsMove(ev?.title);
  return moveSince(ev?.at ?? ev?.publishedAt, data, spyData, { fromPrior });
}
// The close a story is read from, for lib/story-move.mjs: the same rule as
// moveSince (that day's close after 16:00 ET, else the one before; the close
// before the move for a headline that reports one). `bars` = [{ t, c }].
export function storyBaseDate(ev, bars, env = process.env) {
  const at = ev?.at ?? ev?.publishedAt;
  return eventLabelsV2On(env) && reportsMove(ev?.title) ? moveBaseDateOf(at, bars) : baseDateOf(at);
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
    .map((e) => ({ title: clip(e.title, 200), publishedAt: e.publishedAt || null, items: e.facts?.items || [], eventClass: e.facts?.eventClass || null, accession: e.facts?.accession || null, link: e.link || null, ...(e.facts?.leadership ? { leadership: e.facts.leadership } : {}) }));
}

// What changed on the latest earnings call against the one before, from the
// stored brief (transcript-<SYM>.json, its `prior` block), plus the brief's
// own summary, risks, legal and key financial lines (ne2: the NVDA Nov 17
// call's CEO exit and the end of its China sales sat in those sections and
// never reached the read). Only a call in the last 100 days counts as news.
// Lines are short and deterministic; each starts with the call heading so an
// event can quote it as its source.
export const CALL_MAX_AGE_DAYS = 100;
export const CALL_LINE_CHARS = 170;
const strOf = (x) => (typeof x === "string" ? x : x && typeof x === "object" ? x.text || x.risk || x.label || x.detail || "" : "");
// 16:05 New York time on `date`, as UTC (winter 21:05Z, summer 20:05Z).
export function afterCloseIso(date) {
  const summer = `${date}T20:05:00Z`;
  return etPartsOf(summer)?.mins >= 16 * 60 ? summer : `${date}T21:05:00Z`;
}
// Whether a call's report came out after the close on the call day itself
// ("PM"), before the open or by day ("AM"), or null when nothing says. The
// stored earnings session for that date first, else the time SEC accepted the
// results 8-K (Item 2.02) that day. A report after one close with the call the
// next morning has no print on the call date, so it stays null: the close
// before the call day is already the one before the report.
export function callSessionOf(callDate, { events = [], filings = [] } = {}) {
  const d = day(callDate);
  if (!d) return null;
  const ev = (Array.isArray(events) ? events : []).find((e) => day(e?.date) === d);
  if (ev?.session === "PM" || ev?.session === "AM") return ev.session;
  const res = (Array.isArray(filings) ? filings : []).filter((f) => f?.items?.includes("2.02")).map((f) => etPartsOf(f.publishedAt)).find((p) => p?.iso === d);
  return res ? (res.mins >= 16 * 60 ? "PM" : "AM") : null;
}
export function callChangesFor(detail, nowMs = Date.now(), { session = null } = {}) {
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
  // The brief's own words (ne2). The prior call's risks are left out so a
  // risk repeated from the last call is marked as such.
  const priorRisks = new Set((p?.risks || []).map((r) => normalizeNewsTitle(strOf(r))).filter(Boolean));
  const extra = [];
  for (const x of (s.execSummary || []).slice(0, 4)) { const t = strOf(x); if (t) extra.push(`summary: ${clip(t, CALL_LINE_CHARS)}`); }
  for (const x of (s.risks || []).slice(0, 4)) { const t = strOf(x); if (t) extra.push(`risk${priorRisks.has(normalizeNewsTitle(t)) ? " (also last call)" : ""}: ${clip(t, CALL_LINE_CHARS)}`); }
  for (const x of (s.legal || []).slice(0, 3)) { const t = strOf(x); if (t) extra.push(`legal: ${clip(t, CALL_LINE_CHARS)}`); }
  for (const f of (s.financials || []).slice(0, 4)) if (f && f.label && f.value) extra.push(`financial: ${clip(f.label, 50)} ${clip(f.value, 40)}${f.context ? ` (${clip(f.context, 70)})` : ""}`);
  for (const x of (s.capitalAllocation || []).slice(0, 2)) { const t = strOf(x); if (t) extra.push(`capital: ${clip(t, CALL_LINE_CHARS)}`); }
  if (!lines.length && !extra.length) return null;
  // When the brief was written: a brief made days after the call makes the
  // call old news by the time the read sees it (eventNovelty below).
  const briefAt = [detail.generatedAtIso, detail.published].map((v) => (Number.isFinite(Date.parse(v || "")) ? new Date(Date.parse(v)).toISOString() : null)).find(Boolean) || null;
  // Dated at midday of the call day, so the move is read from the close
  // before it: a call before the open reacts that same day. A report after
  // the close (session "PM", 2026-12-22) is dated just after that day's close:
  // the session before it had not seen the news. callDate never changes (the
  // re-read key uses it).
  const publishedAt = session === "PM" ? afterCloseIso(callDate) : callDate + "T12:00:00Z";
  return { title: head, callDate, publishedAt, ...(session === "PM" || session === "AM" ? { session } : {}), briefAt, lines: lines.slice(0, 6), extra: extra.slice(0, 14), source: detail.source || null };
}

// The per-stock block added to the user message, and the signature part the
// read's cache adds (a new filing or call re-reads the name).
// A filing's own words under its line (lib/filing-release-text.mjs; never in
// the key below, so a late or failed download re-reads nothing).
const filingTextLines = (f) => (f?.text ? `\n     ${f.textKind === "release" ? "Its press release" : "The filing's own text"}, trimmed (quote the filing line above as the source):\n` + String(f.text).split("\n").map((l) => `     | ${l}`).join("\n") : "");
export function eventInputsBlock({ filings = [], call = null } = {}) {
  let out = "";
  if (filings.length) {
    out += `\n\nSEC 8-K filings (official company filings, last 7 days; newest first):\n` +
      // A 5.02 filing carries what it says (read by rules, lib/corporate-structure/
      // eightk.mjs), so the item label alone is never read as a resignation.
      filings.map((f, i) => `  ${i + 1}. [${f.publishedAt || "unknown date"}] ${f.title}${f.leadership?.line ? `\n     The filing says: "${clip(f.leadership.line, 260)}"` : ""}${filingTextLines(f)}`).join("\n");
  }
  if (call) {
    out += `\n\nEarnings call lines (${call.callDate}) — the latest call against the one before:\n  ${call.title}: ${call.lines.join("; ") || "(no change lines)"}`;
    if (call.extra?.length) out += `\n  From the call brief:\n` + call.extra.map((l) => `  ${call.title} — ${l}`).join("\n");
  }
  return out;
}
export function eventInputsKey({ filings = [], call = null } = {}) {
  const f = filings.map((x) => `${x.accession || x.title}${x.leadership?.kind ? `:${x.leadership.kind}` : ""}`).join(",");
  const c = call ? `${call.callDate}:${call.lines.join("|")}${call.extra?.length ? "|" + call.extra.join("|") : ""}` : "";
  return `${NEWS_EVENTS_VERSION}|${f}|${c}`;
}

// --- cleaning the model's answer --------------------------------------------

const PRICED = ["yes", "partly", "no", "unclear"];
// Novelty by rule for calls and filings (ne2): the event date is known, so
// "new" means it happened in the last NEWS_EVENT_NEW_DAYS days, whatever the
// read said. A call brief written days after the call no longer depends on the
// model's guess. Headlines keep the read's own call.
export const NEWS_EVENT_NEW_DAYS = 3;
export function eventNovelty(kind, at, nowIso, given) {
  if (kind !== "call" && kind !== "filing") return given;
  const t = Date.parse(at || ""), now = Date.parse(nowIso || "");
  if (!Number.isFinite(t) || !Number.isFinite(now)) return given;
  return now - t <= NEWS_EVENT_NEW_DAYS * 86400000 + 6 * 3600000 ? "new" : "repeat";
}
// Validate the model's events against what it was given. An event whose
// sourceTitle matches no supplied headline, filing or call line is dropped
// (the same rule as the catalysts), as is anything outside the enums.
// `isAbout(headline)` (optional) says whether a headline is about this
// company: an event built on one that is not (and not typed macro) is kept
// but marked offTopic at low confidence, so it never counts, flags or closes.
export function cleanNewsEvents(raw, { headlines = [], filings = [], call = null, builtAtIso = null, isAbout = null, refs = null } = {}) {
  const list = Array.isArray(raw) ? raw : [];
  const index = new Map();
  for (const h of headlines) {
    const k = normalizeNewsTitle(h?.title);
    let about = null;
    if (typeof isAbout === "function") { try { about = isAbout(h); } catch { about = null; } }
    if (k && !index.has(k)) index.set(k, { kind: "headline", publishedAt: h.publishedAt || null, publisher: h.publisher || null, tier: sourceTierOf(h.publisher, h.sourceKind), alsoIn: Array.isArray(h.alsoIn) ? h.alsoIn.length : 0, body: !!h.body, link: h.link || null, about });
  }
  for (const f of filings) {
    const k = normalizeNewsTitle(f?.title);
    if (k && !index.has(k)) index.set(k, { kind: "filing", publishedAt: f.publishedAt || null, publisher: "SEC EDGAR", tier: "official", items: f.items || [], eventClass: f.eventClass || null, body: true, link: f.link || null, leadership: f.leadership?.kind || null });
  }
  if (call) {
    const k = normalizeNewsTitle(call.title);
    if (k) index.set(k, { kind: "call", publishedAt: call.publishedAt, publisher: call.source || "earnings call", tier: "official", body: true, briefAt: call.briefAt || null });
  }
  const nowIso = builtAtIso || new Date().toISOString();
  const out = [];
  let dropped = 0;
  const seen = new Set();
  for (const e of list) {
    const type = NEWS_EVENT_TYPES.includes(e?.type) ? e.type : null;
    const surprise = Number.isInteger(Number(e?.surprise)) ? Math.max(-2, Math.min(2, Number(e.surprise))) : null;
    const novelty0 = e?.novelty === "new" || e?.novelty === "repeat" ? e.novelty : null;
    const horizon = e?.horizon === "days" || e?.horizon === "quarters" ? e.horizon : null;
    const confidence = ["high", "medium", "low"].includes(e?.confidence) ? e.confidence : null;
    const title = String(e?.sourceTitle || "").trim();
    let src = index.get(normalizeNewsTitle(title)) || null;
    // A call line may be quoted with its detail after the heading.
    if (!src && call && normalizeNewsTitle(title).startsWith(normalizeNewsTitle(call.title))) src = index.get(normalizeNewsTitle(call.title));
    if (!type || surprise == null || !novelty0 || !horizon || !confidence || !src) { dropped++; continue; }
    const key = `${type}|${normalizeNewsTitle(title)}`;
    if (seen.has(key)) { dropped++; continue; }
    seen.add(key);
    // Analyst notes are capped at 1 either way (the instructions say so).
    const s = type === "analyst" ? Math.max(-1, Math.min(1, surprise)) : surprise;
    // A headline with no body is at most medium.
    let conf = src.kind === "headline" && !src.body && confidence === "high" ? "medium" : confidence;
    const offTopic = src.kind === "headline" && src.about === false && type !== "macro";
    if (offTopic) conf = "low";
    const at = src.publishedAt || builtAtIso || null;
    const amt = num(e?.amountUsdM);
    const ev = {
      type, novelty: eventNovelty(src.kind, at, nowIso, novelty0), surprise: s, horizon, confidence: conf,
      priced: PRICED.includes(e?.priced) ? e.priced : "unclear",
      role: type === "deal" && (e?.role === "target" || e?.role === "buyer") ? e.role : "none",
      title: clip(title, 240),
      detail: clip(e?.detail, 140) || null,
      hits: NEWS_EVENT_HITS.includes(e?.hits) ? e.hits : "none",
      amountUsdM: amt != null && amt > 0 && amt <= 5e6 ? Math.round(amt) : null,
      period: clip(e?.period, 30) || null,
      src: { kind: src.kind, tier: src.tier, publisher: src.publisher, ...(src.alsoIn ? { alsoIn: src.alsoIn } : {}), ...(src.items ? { items: src.items } : {}), ...(src.eventClass ? { eventClass: src.eventClass } : {}), ...(src.link ? { link: src.link } : {}), ...(src.briefAt ? { briefAt: src.briefAt } : {}) },
      at,
      ...(offTopic ? { offTopic: true } : {}),
    };
    const read = applyFilingRead(ev, src.leadership);
    out.push(eventLabelsV2On() ? relabelEvent(read, refs, { v2: true }) : withImpact(read, refs, { v2: false }));
    if (out.length >= NEWS_EVENT_MAX) break;
  }
  return { events: out, dropped };
}

// What a 5.02 filing really says, against what the read made of it
// (2026-12-22). The read used to see only the item label ("Director or officer
// change, or executive pay"), and guessed: NVIDIA's Nov 23 reinstatement and
// its Dec 9 pay filing were both logged as "Huang resigns", -2, and the second
// one held the engines off the stock for two weeks. `kind` is the filing's own
// read by rules (eightk.mjs leadershipRead). A pay filing is never a
// leadership change; a filing that only brings someone in is never an exit.
// Only a contradiction is corrected; everything else stays as read.
const EXIT_RE = /\b(?:resign\w*|step(?:s|ped|ping)? down|depart\w*|oust\w*|fired|leav(?:es|ing)|left|exits?|exited|retir\w*|terminated|removed|replaced)\b/i;
const RETURN_RE = /\b(?:reinstat\w*|return\w*|rejoin\w*|back as|appoint\w*|named|elect\w*|promot\w*|joins?)\b/i;
export function applyFilingRead(e, kind) {
  if (!e || !kind || kind === "unclear" || e.src?.kind !== "filing") return e;
  const items = e.src.items || [];
  if (items.length && !items.includes("5.02")) return e;
  const said = String(e.detail || "");
  const exit = EXIT_RE.test(said) && !RETURN_RE.test(said);
  if (kind === "pay") {
    if (e.type !== "management" && !exit) return e;
    if (e.type === "management" && !e.surprise && !exit) return { ...e, horizon: "days", filingRead: kind };
    return { ...e, type: "management", surprise: 0, horizon: "days", detail: "Executive pay only: nobody joins or leaves", hits: "none", filingRead: kind, readSaid: { surprise: e.surprise, detail: e.detail || null } };
  }
  if ((kind === "reinstate" || kind === "appoint") && exit) {
    return { ...e, surprise: 0, detail: kind === "reinstate" ? "An officer or director was reinstated" : "An officer or director was appointed", filingRead: kind, readSaid: { surprise: e.surprise, detail: e.detail || null } };
  }
  return e;
}
// The filing's accession number, from its SEC link.
export function accessionOf(e) {
  const m = /\/(\d{10})-?(\d{2})-?(\d{6})\//.exec(String(e?.src?.link || e?.link || ""));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
// The same correction over stored rows: `kindOf(accession, sym)` gives the
// filing's read. The stored log is never changed; this is applied on reading.
export function applyFilingReads(rows, kindOf) {
  if (!Array.isArray(rows) || typeof kindOf !== "function") return Array.isArray(rows) ? rows : [];
  return rows.map((r) => (r?.src?.kind === "filing" ? applyFilingRead(r, kindOf(accessionOf(r), r.sym)) : r));
}

// Deterministic events straight from 8-K item numbers that the read may not
// list on its own (no AI): a restatement (4.02), bankruptcy (1.03) or change
// of control (5.01). They carry surprise 0 (direction unknown without the
// text) except bankruptcy and restatement, which are -2.
// ne2: four more items are serious enough that someone should read the
// filing (REVIEW_FILING_ITEMS). They carry surprise 0 and needs-review: they
// never count in the measurement, flag a trade or close one; they only reach
// the review list.
// 2026-12-22: a late-filing notice (Form 12b-25: NT 10-Q, NT 10-K, NT 20-F)
// is one of them. NVIDIA's Dec 4 notice, the first sign its controls had
// failed, never reached the read; it carries -1 (bad news, size unknown).
const HARD_FILING = { restatement: { type: "legal", surprise: -2 }, bankruptcy: { type: "legal", surprise: -2 }, control: { type: "deal", surprise: 0 }, "late-filing": { type: "legal", surprise: -1, detail: "Told the SEC a report will be late" } };
export const REVIEW_FILING_ITEMS = Object.freeze({
  "1.05": { type: "legal", label: "Cybersecurity incident" },
  "2.06": { type: "earnings", label: "Asset impairment" },
  "4.01": { type: "legal", label: "Auditor change" },
  "3.01": { type: "regulatory", label: "Delisting or listing-rule notice" },
});
export function filingHardEvents(filings = [], { builtAtIso = null, refs = null } = {}) {
  const out = [];
  const nowIso = builtAtIso || new Date().toISOString();
  for (const f of filings) {
    const h = HARD_FILING[f?.eventClass];
    const base = { novelty: eventNovelty("filing", f?.publishedAt, nowIso, "new"), horizon: "quarters", confidence: "high", priced: "unclear", role: "none", title: clip(f?.title, 240), detail: null, hits: "none", amountUsdM: null, period: null, src: { kind: "filing", tier: "official", publisher: "SEC EDGAR", items: f?.items || [], eventClass: f?.eventClass || null, ...(f?.link ? { link: f.link } : {}) }, at: f?.publishedAt || null };
    if (h) { out.push(withImpact({ ...base, type: h.type, surprise: h.surprise, hard: f.eventClass, ...(h.detail ? { detail: h.detail } : {}) }, refs)); continue; }
    const item = (f?.items || []).find((i) => REVIEW_FILING_ITEMS[i]);
    if (item) out.push(withImpact({ ...base, type: REVIEW_FILING_ITEMS[item].type, surprise: 0, reviewItem: item }, refs));
  }
  return out;
}

// --- impact level and needs-review flag (ne2, rules only, no AI) -------------
//
// The read's surprise says which way and how far an event moves the outlook;
// it does not say how big the event is. The impact level adds size:
//   high    a major surprise (-2 / +2) at medium or high confidence; a hard
//           8-K item; a quarters-long legal, regulatory, management, guidance
//           or deal event with a direction; or a stated dollar amount of 2%+
//           of a year's revenue or 1%+ of market value.
//   medium  any other event with a direction, or a stated amount of 0.5%+ of
//           revenue or 0.25%+ of market value.
//   low     the rest, and anything at low confidence or off topic.
// Needs review: a high event that lasts quarters or hits revenue, EPS,
// margin or guidance; a hard or serious 8-K item; a deal worth 10%+ of the
// company's market value; a quarters-long management change (the Leadership
// tab is built from filings and may not show it yet). `refs` = the stock's
// { revenue, marketCap } in US dollars, from the fundamentals snapshot.
export const IMPACT_RULES = Object.freeze({ revHigh: 0.02, capHigh: 0.01, revMedium: 0.005, capMedium: 0.0025, dealReview: 0.10 });
const LASTING = new Set(["legal", "regulatory", "management", "guidance", "deal"]);
const pctTxt = (x) => (x >= 0.095 ? Math.round(x * 100) + "%" : (Math.round(x * 1000) / 10) + "%");

// --- event labels v2 (event desk build A, 2026-12-03; rules only, no AI) ------
//
// The ne2 labels marked opinion pieces as high-impact company events ("Can
// Target Stock Fall 30%?" as a regulatory action, "Worst CEOs of 2026" as a
// management change), sized forecasts and analysts' long-range targets as if
// money had changed hands ("AWS could hit $1 trillion by 2032"), and made
// every quarters-long legal, regulatory, management, guidance or deal story
// with a direction high, however thin the source. v2, all deterministic:
//   - an opinion headline (a question, a list, a first-person pick, "the case
//     to buy", an analysis or preview) keeps its surprise at -1..+1 and is at
//     most medium; its dollar figure is not counted;
//   - a speculative headline ("could", "might", "may", market chatter, a
//     rumor) is at most medium; its dollar figure is not counted;
//   - a dollar figure counts only for a company event type (contract, deal,
//     legal, regulatory, earnings, guidance, product), never for a target two
//     or more years out; its share of revenue only when the event hits
//     revenue, guidance, EPS or margin;
//   - an event with no direction (surprise 0) is at most medium unless it is
//     a hard 8-K item;
//   - a quarters-long regulatory, legal or deal story with a surprise of 1
//     is high only from a filing, the earnings call, an official or wire
//     source, or a story more than one outlet carried, read at high
//     confidence (guidance and leadership changes come from the company, so
//     one outlet is enough).
// Every v2 rule only lowers a label; none raises one. EVENT_LABELS_V2=0 (Owner
// Settings, build) goes back to the ne2 rules, including the priced-in bar
// and the move base below.
//
// v3 (2026-12-22, look-ahead fixes 1 and 4) adds the one thing v2 missed: bad
// news that is serious whatever number the read gave it. Criminal charges, a
// late SEC filing and a company's own words that a loss could be material read
// high (NVIDIA's charges and its late 10-Q were both logged medium). It also
// counts every headline, filing line or call line about one event as one story
// (storyKeyOf). EVENT_LABELS_V3=0 goes back to v2.
export const EVENT_LABELS_VERSION = "el3";
export function eventLabelsV3On(env = process.env) { return eventLabelsV2On(env) && !/^(?:0|false|off)$/i.test(String(env?.EVENT_LABELS_V3 ?? "1").trim()); }
export function eventLabelsV2On(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.EVENT_LABELS_V2 ?? "1").trim()); }

const OPINION_RES = [
  /\?/,
  /^(?:why|what|how|can|could|should|is|are|will|would|does|do|did|has|have|which|where|when)\b/i,
  /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:reasons?|takeaways?|things|stocks?|ways|signs|charts?|questions|lessons|picks|names|numbers)\b/i,
  /\b(?:best|worst|top)\s+(?!buy\b)(?:\d+\s+)?(?:[a-z]+\s+)?(?:stocks?|ceos?|picks?|performers?|buys?|ideas?|investments?)\b/i,
  /\b(?:i'd|i’d|i'm|i’m|i am|i would|i will|i'll|i’ll|i think|i own|i'm buying|my (?:top|favorite|pick|portfolio))\b/i,
  /\b(?:the (?:bull|bear) case|the case (?:for|against|to)|buy the (?:stock|dip)|(?:buy|sell|hold) (?:now|today)\b|time to (?:buy|sell)|is it time|here'?s why|here’s why|here is why|should you|a (?:screaming |no-brainer )?buy\b|missing the bigger picture|long-term investors|dividend stocks? (?:i|to)|stocks? to (?:buy|watch|own|hold|avoid)|(?:no-brainer|must-own|millionaire-maker)|down \d+(?:\.\d+)?% since)/i,
  /\b(?:analysis|takeaways|preview|what to expect|explained|commentary|deep dive|stock of the (?:day|week))\b/i,
];
// could / might / may count only when nobody is quoted saying it: "Apple says
// tariffs could cost $900 million" is the company sizing a hit.
const ATTRIBUTED_RE = /\b(?:says|said|warns|warned|expects|expected|estimates|estimated|tells|told|forecasts|guides)\b/i;
const MODAL_RES = [
  /\b(?:could|might)\b/i,
  // "may" as a verb, not the month ("in May", "May 5").
  /(?<!\b(?:in|since|of|by|until|through|on|early|late|mid|from|last|next|this)\s)\bmay\b(?!\s+\d)/i,
];
const SPECULATIVE_RES = [
  /\b(?:market chatter|rumou?rs?|rumou?red|speculation|unconfirmed|possibly)\b/i,
  // "a potential fine", "possible sale"; not "blockbuster potential".
  /\b(?:potential|possible)\s+(?:eu\s+|us\s+|u\.s\.\s+|record\s+)?(?:fines?|deals?|sales?|mergers?|acquisitions?|bids?|bans?|probes?|lawsuits?|tariffs?|strikes?|breakups?|spin-?offs?|takeovers?|buyouts?|penalt(?:y|ies)|charges?|layoffs?|cuts?|delays?|investigations?)\b/i,
];
// "opinion", "speculative" or null, from the headline alone. Only for
// headlines: a filing or the earnings call is the company speaking.
export function headlineStyle(title) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (OPINION_RES.some((re) => re.test(t))) return "opinion";
  if (SPECULATIVE_RES.some((re) => re.test(t))) return "speculative";
  if (!ATTRIBUTED_RE.test(t) && MODAL_RES.some((re) => re.test(t))) return "speculative";
  return null;
}
// A title that reports a price move that already happened.
const MOVE_VERB = "(?:soar|surge|jump|rall(?:y|ies|ied)|climb|spike|pop|gain|rise|rose|leap|rocket|skyrocket|plunge|tumble|sink|sank|slump|drop|fall|fell|slide|slid|crater|tank|sag|slip|dive|plummet|retreat|sell(?:s)? off|edge(?:s)? (?:higher|lower)|trade(?:s)? (?:higher|lower)|(?:is |are )?(?:up|down))";
const MOVE_RE = new RegExp(`\\b${MOVE_VERB}\\w*\\b[^.]{0,40}?\\d+(?:\\.\\d+)?\\s?%|\\b(?:shares|stock|stocks)\\s+(?:${MOVE_VERB})\\w*\\b|\\b${MOVE_VERB}\\w*\\s+(?:higher|lower)\\b`, "i");
// A company number that rose or fell is not a price move (audit 2026-12-04):
// "Nvidia revenue jumps 62%", "Tesla profit falls 40%" and "Oracle backlog
// rises 30%" read as moves, so the event's move was read from a session too
// early (the earnings day's own pre-report session counted as reaction). A
// move verb right after one of these words counts only when the title also
// names shares or the stock moving.
const METRIC_BEFORE_RE = /\b(?:revenues?|sales|profits?|earnings|(?:net )?income|eps|backlog|margins?|orders|deliveries|shipments|users|subscribers|subscriptions|bookings|guidance|outlook|forecasts?|dividends?|costs?|spending|capex|demand|volumes?|traffic|production|output|ebitda|arr|growth|loss(?:es)?|inventor(?:y|ies)|(?:price )?targets?|estimates?|cash flow|deposits|downloads|payrolls|jobs|unemployment|inflation|cpi|yields?|rates?)\s*$/i;
const MOVE_RE_ALL = new RegExp(MOVE_RE.source, "gi");
export function reportsMove(title) {
  const t = String(title || "");
  if (t.includes("?")) return false;
  for (const m of t.matchAll(MOVE_RE_ALL)) {
    if (/^(?:shares|stocks?)\s/i.test(m[0])) return true;
    if (!METRIC_BEFORE_RE.test(t.slice(0, m.index))) return true;
  }
  return false;
}

const MONEY_TYPES = new Set(["contract", "deal", "legal", "regulatory", "earnings", "guidance", "product"]);
const REV_HITS = new Set(["revenue", "guidance", "eps", "margin"]);
const yearOf = (iso) => { const y = Number(String(iso || "").slice(0, 4)); return y > 1990 && y < 2200 ? y : null; };
// A dollar figure for a year two or more years after the item ("by 2032").
function farOffAmount(e) {
  const y0 = yearOf(e?.at) || new Date().getUTCFullYear();
  const text = `${e?.period || ""} ${e?.title || ""} ${e?.detail || ""}`;
  const years = [...text.matchAll(/\b(?:FY\s?)?(20\d\d)\b/gi)].map((m) => Number(m[1]));
  const fy = [...String(e?.period || "").matchAll(/\bFY\s?(\d\d)\b/gi)].map((m) => 2000 + Number(m[1]));
  return [...years, ...fy].some((y) => y >= y0 + 2);
}
// Guidance and leadership changes come from the company itself, so one
// outlet's report is enough; a regulator's, court's or deal story with
// surprise 1 needs a filing, the call, an official or wire source, or a
// second outlet (speeches, hearings, lawsuits moving a step, talks).
const NEEDS_BACKING = new Set(["regulatory", "legal", "deal"]);
const corroborated = (e) => {
  if (!NEEDS_BACKING.has(e?.type)) return true;
  const src = e?.src || {};
  return src.kind === "filing" || src.kind === "call" || src.tier === "official" || src.tier === "wire" || num(src.alsoIn) >= 1;
};

// Bad news that is serious on its face (labels v3): the reason, or null. Only
// legal, regulatory and accounting news with no good direction, never an
// opinion or a guess (the caller checks the style and the confidence).
const CRIMINAL_RE = /\b(?:indict(?:ed|s|ments?)|criminal(?:ly)?\s+(?:charge[sd]?|complaint|case|probe|investigation|information|inquiry)|charged\s+(?:with|by|in|over)|(?:is|are|was|were|been|gets?|being)\s+charged|(?:doj|justice department|prosecutors?|grand jury|u\.?s\.? attorney|feds|u\.?s\.?)\s+(?:\w+\s+)?charge[sd]?\b(?!\s+(?:more|less|fees?|tariffs?|dut))|charges?\s+(?:against|filed)|(?:files?|filed|brings?|brought|unseals?|unsealed)\s+(?:\w+\s+){0,2}charges|felony|felonies|pleads?\s+guilty|pleaded\s+guilty|convicted|arrest(?:ed|s)?)\b/i;
const RELIEF_RE = /\b(?:dismiss(?:ed|es|al)?|dropp(?:ed|ing)|drops|acquitt(?:ed|al)|cleared|not guilty|overturn(?:ed|s)?|no charges|won'?t (?:be )?charge|declin(?:es|ed) to (?:prosecute|charge))\b/i;
// Someone outside the company's leadership ("former employee charged").
const OUTSIDER_RE = /\b(?:employees?|engineers?|customers?|analysts?|traders?|contractors?|hackers?|drivers?|m[ae]n|wom[ae]n|workers?|smugglers?|resellers?|users?)\b/i;
const INSIDER_RE = /\b(?:ceo|cfo|coo|chief|chair(?:man|woman)?|president|directors?|board|founders?|co-?founders?|executives?|company|spouse|wife|husband)\b/i;
const LATE_RE = /\b(?:late|delay(?:s|ed|ing)?|postpone[sd]?|miss(?:es|ed)?)\b[^.;]{0,50}\b(?:10-?[qk]|quarterly report|annual report)\b|\b(?:10-?[qk]|quarterly report|annual report)\b[^.;]{0,30}\b(?:late|delay(?:s|ed)?)\b|\bNT\s?10-?[qk]\b|\blate[- ]filing\b/i;
const MATERIAL_RE = /\b(?:could|may|might|would)\b[^.;]{0,70}\bmaterial(?:ly)?\b|\bmaterial(?:ly)?\s+(?:adverse|loss(?:es)?|weakness(?:es)?|affect(?:ed)?|harm(?:ed)?|hurt)\b|\breasonably\s+possible\b[^.;]{0,50}\bloss(?:es)?\b|\bno\s+longer\s+be\s+relied\b/i;
const SERIOUS_TYPES = new Set(["legal", "regulatory", "earnings", "management", "other"]);
export function seriousNews(e) {
  if (!e || !SERIOUS_TYPES.has(e.type) || (num(e.surprise) || 0) > 0) return null;
  const text = `${e.title || ""}. ${e.detail || ""}`;
  if (LATE_RE.test(text)) return "A late SEC filing";
  if (e.type !== "legal" && e.type !== "regulatory") return null;
  if (CRIMINAL_RE.test(text) && !RELIEF_RE.test(text) && !(OUTSIDER_RE.test(text) && !INSIDER_RE.test(text))) return "Criminal charges or a criminal case";
  if (MATERIAL_RE.test(text) && !/\b(?:not|no|nor)\b[^.;]{0,30}\bmaterial/i.test(text)) return "The company or a filing says the loss could be material";
  return null;
}

function impactOfV1(e, refs = null) {
  const why = [];
  const s = num(e?.surprise) || 0;
  const conf = e?.confidence;
  const rev = num(refs?.revenue), cap = num(refs?.marketCap);
  const usd = num(e?.amountUsdM) ? e.amountUsdM * 1e6 : null;
  const shareRev = usd && rev > 0 ? usd / rev : null;
  const shareCap = usd && cap > 0 ? usd / cap : null;
  let level = s ? "medium" : "low";
  if (e?.offTopic) return { level: "low", review: false, why: ["Headline may be about another company"] };
  if (Math.abs(s) >= 2 && conf !== "low") { level = "high"; why.push(s < 0 ? "Major negative surprise" : "Major positive surprise"); }
  if (e?.hard) { level = "high"; why.push(`8-K: ${e.hard}`); }
  if (s && e?.horizon === "quarters" && LASTING.has(e?.type) && conf !== "low") { level = "high"; why.push("Changes the business over quarters"); }
  if (shareRev != null && shareRev >= IMPACT_RULES.revHigh || shareCap != null && shareCap >= IMPACT_RULES.capHigh) level = "high";
  else if (level === "low" && (shareRev != null && shareRev >= IMPACT_RULES.revMedium || shareCap != null && shareCap >= IMPACT_RULES.capMedium)) level = "medium";
  if (shareRev != null && shareRev >= IMPACT_RULES.revMedium) why.push(`About ${pctTxt(shareRev)} of a year's revenue`);
  else if (shareCap != null && shareCap >= IMPACT_RULES.capMedium) why.push(`About ${pctTxt(shareCap)} of market value`);
  if (conf === "low") { level = level === "high" ? "medium" : level; why.push("Low confidence"); }
  let review = false;
  if (level === "high" && (e?.horizon === "quarters" || ["revenue", "eps", "margin", "guidance"].includes(e?.hits))) review = true;
  if (e?.hard) review = true;
  if (e?.reviewItem) { review = true; level = level === "low" ? "medium" : level; why.push(`8-K item ${e.reviewItem}: ${REVIEW_FILING_ITEMS[e.reviewItem]?.label || "serious item"}; read the filing`); }
  if (e?.type === "deal" && shareCap != null && shareCap >= IMPACT_RULES.dealReview) { review = true; why.push("Deal size is large next to the company"); }
  if (e?.type === "management" && e?.horizon === "quarters" && conf !== "low") { review = true; why.push("Leadership change: the Leadership tab may not show it yet"); }
  if (conf === "low") review = false;
  return { level, review, why: why.slice(0, 4) };
}

function impactOfV2(e, refs = null, v3 = true) {
  if (e?.offTopic) return { level: "low", review: false, why: ["Headline may be about another company"] };
  const why = [];
  const s = num(e?.surprise) || 0;
  const conf = e?.confidence;
  const style = e?.style || null;
  const rev = num(refs?.revenue), cap = num(refs?.marketCap);
  let usd = num(e?.amountUsdM) ? e.amountUsdM * 1e6 : null;
  let amountNote = null;
  if (usd) {
    if (style) { usd = null; amountNote = "Dollar figure in an opinion or speculative headline: not counted"; }
    else if (!MONEY_TYPES.has(e?.type)) { usd = null; amountNote = "Dollar figure in an analyst note or industry story: not counted"; }
    else if (farOffAmount(e)) { usd = null; amountNote = "Dollar figure for a year two or more years out: not counted"; }
  }
  const shareRev = usd && rev > 0 && (REV_HITS.has(e?.hits) || e?.type === "contract" || e?.type === "earnings") ? usd / rev : null;
  // Cash the company spends by choice (a buyback, a build-out, a loan it
  // raises: hits "cash" with good news) is sized for medium, never high: the
  // money changes the balance sheet, not the outlook. A fine or charge
  // (cash with bad news) is sized as before.
  const spendCap = e?.hits === "cash" && s > 0;
  if (usd && spendCap) amountNote = "Money the company chose to spend or raise: sized for medium at most";
  const shareCap = usd && cap > 0 ? usd / cap : null;
  let level = s ? "medium" : "low";
  if (Math.abs(s) >= 2 && conf !== "low") { level = "high"; why.push(s < 0 ? "Major negative surprise" : "Major positive surprise"); }
  if (e?.hard) { level = "high"; why.push(e.hard === "late-filing" ? "Late-filing notice to the SEC" : `8-K: ${e.hard}`); }
  const serious = v3 && !style && conf !== "low" && !e?.hard ? seriousNews(e) : null;
  if (serious) { level = "high"; why.push(serious); }
  if (s && e?.horizon === "quarters" && LASTING.has(e?.type) && conf !== "low") {
    if (Math.abs(s) >= 2 || (conf === "high" && corroborated(e))) { level = "high"; why.push("Changes the business over quarters"); }
    else why.push(conf === "high" ? "Lasts quarters, but one outlet's story: medium until a filing, wire or second outlet backs it" : "Lasts quarters, read at medium confidence: medium");
  }
  if (!spendCap && (shareRev != null && shareRev >= IMPACT_RULES.revHigh || shareCap != null && shareCap >= IMPACT_RULES.capHigh)) level = "high";
  else if (level === "low" && (shareRev != null && shareRev >= IMPACT_RULES.revMedium || shareCap != null && shareCap >= IMPACT_RULES.capMedium)) level = "medium";
  if (shareRev != null && shareRev >= IMPACT_RULES.revMedium) why.push(`About ${pctTxt(shareRev)} of a year's revenue`);
  else if (shareCap != null && shareCap >= IMPACT_RULES.capMedium) why.push(`About ${pctTxt(shareCap)} of market value`);
  if (amountNote) why.push(amountNote);
  // Caps, each only lowers the level.
  if (!s && !e?.hard && !serious && level === "high") { level = "medium"; why.push("No clear direction: at most medium"); }
  if (style === "opinion" && !e?.hard && level === "high") level = "medium";
  if (style === "speculative" && !e?.hard && level === "high") level = "medium";
  if (style === "opinion") why.unshift("Opinion or question headline: at most medium");
  else if (style === "speculative") why.unshift("Speculative headline (could, may, chatter): at most medium");
  if (conf === "low") { level = level === "high" ? "medium" : level; why.push("Low confidence"); }
  let review = false;
  if (level === "high" && (e?.horizon === "quarters" || REV_HITS.has(e?.hits))) review = true;
  if (e?.hard || serious) review = true;
  if (e?.reviewItem) { review = true; level = level === "low" ? "medium" : level; why.push(`8-K item ${e.reviewItem}: ${REVIEW_FILING_ITEMS[e.reviewItem]?.label || "serious item"}; read the filing`); }
  if (e?.type === "deal" && !style && shareCap != null && shareCap >= IMPACT_RULES.dealReview) { review = true; why.push("Deal size is large next to the company"); }
  if (e?.type === "management" && !style && e?.horizon === "quarters" && conf !== "low") { review = true; why.push("Leadership change: the Leadership tab may not show it yet"); }
  if (conf === "low") review = false;
  return { level, review, why: why.slice(0, 4) };
}

// Impact level and needs-review flag. `opts.v2` (default: EVENT_LABELS_V2,
// on unless 0) and `opts.v3` (EVENT_LABELS_V3) pick the rules.
export function impactOf(e, refs = null, opts = {}) {
  const v2 = opts.v2 ?? eventLabelsV2On(opts.env);
  return v2 ? impactOfV2(e, refs, opts.v3 ?? eventLabelsV3On(opts.env)) : impactOfV1(e, refs);
}
export function withImpact(e, refs = null, opts = {}) {
  const im = impactOf(e, refs, opts);
  const { why: _w, ...rest } = e || {};
  return { ...rest, impact: im.level, review: im.review, ...(im.why.length ? { why: im.why } : {}) };
}
// The v2 label of one event or log row, from its own fields: the headline
// style, the opinion surprise cap, then impact. Never changes the stored row
// (the log keeps what was logged; this is applied where events are read).
// With v2 off an event the v2 rules labeled goes back to the ne2 rules (its
// style dropped, the read's surprise restored, impact by the ne2 rules); any
// other event comes back as it was stored.
export function relabelEvent(e, refs = null, opts = {}) {
  const v2 = opts.v2 ?? eventLabelsV2On(opts.env);
  if (!e || typeof e !== "object") return e;
  if (!v2) {
    if (!e.labels && !e.style && e.surpriseRead == null) return e;
    const { style: _s, surpriseRead, labels: _l, reportsMove: _m, ...rest } = e;
    return withImpact({ ...rest, surprise: surpriseRead ?? e.surprise }, refs, { v2: false });
  }
  const style = e.src?.kind === "headline" || (!e.src && e.title) ? headlineStyle(e.title) : null;
  let surprise = e.surprise;
  const s = num(surprise);
  const out = { ...e };
  delete out.style;
  if (style) out.style = style;
  if (style === "opinion" && s != null && Math.abs(s) > 1) { out.surpriseRead = s; surprise = Math.sign(s); }
  out.surprise = surprise;
  if (reportsMove(e.title)) out.reportsMove = true;
  const v3 = opts.v3 ?? eventLabelsV3On(opts.env);
  out.labels = v3 ? EVENT_LABELS_VERSION : "el2";
  return withImpact(out, refs, { v2: true, v3 });
}
// relabelEvent over a list; `refsOf(sym)` gives each row's { revenue,
// marketCap } (rows carry `sym`), `refs` one name's.
export function relabelEvents(list, { refs = null, refsOf = null, v2, env } = {}) {
  const on = v2 ?? eventLabelsV2On(env);
  if (!Array.isArray(list)) return [];
  return list.map((e) => relabelEvent(e, typeof refsOf === "function" && e?.sym ? refsOf(e.sym) : refs, { v2: on }));
}

// --- one story, one count (labels v3, 2026-12-22) ------------------------------
//
// One earnings call wrote 24 of NVIDIA's 64 logged items: every risk, number
// and quote line became its own event, and each was counted. A story is one
// real-world event: every item from one filing, every item from one earnings
// call (and the earnings and guidance headlines around it), every type one
// article was split into, and headlines of one type within three days that
// share most of their words. The first report dates the story, so its move is
// read from there and not from the latest follow-up.
const STORY_DAYS = 3;
const near = (a, b, days = STORY_DAYS) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= days * 86400000;
function overlapOf(a, b) {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size < 4) return 0;
  let n = 0;
  for (const w of small) if (big.has(w)) n++;
  return n / small.size;
}
// Give every event of ONE name its story: { ...e, story, firstAt }. Order kept.
export function assignStories(list) {
  const rows = (Array.isArray(list) ? list : []).map((e) => ({ e, t: Date.parse(e?.at || e?.seenAt || ""), key: null }));
  const calls = [], exits = [], lates = [];
  for (const r of rows) {
    const { e, t } = r;
    if (e?.src?.kind === "call") { r.key = `call:${day(e.at) || "x"}`; calls.push({ key: r.key, t }); }
    else if (e?.src?.kind === "filing") {
      r.key = `filing:${accessionOf(e) || `${day(e.at)}:${normalizeNewsTitle(e.title).slice(0, 60)}`}`;
      if (e.hard === "late-filing") lates.push({ key: r.key, t });
      else if ((e.src.items || []).includes("5.02")) exits.push({ key: r.key, t });
      else if ((e.src.items || []).includes("2.02")) calls.push({ key: r.key, t });
    }
  }
  const heads = [];
  for (const r of [...rows].sort((a, b) => (a.t || 0) - (b.t || 0))) {
    if (r.key || !r.e) continue;
    const title = normalizeNewsTitle(r.e.title);
    const text = `${r.e.title || ""} ${r.e.detail || ""}`;
    const join = (xs) => xs.find((x) => near(x.t, r.t))?.key || null;
    r.key = heads.find((h) => h.title === title && near(h.t, r.t, 7))?.key
      || ((r.e.type === "earnings" || r.e.type === "guidance") ? join(calls) : null)
      || (r.e.type === "management" ? join(exits) : null)
      || (LATE_RE.test(text) ? join(lates) : null);
    if (!r.key) {
      const words = titleTokens(r.e.title), said = titleTokens(r.e.detail || "");
      const same = heads.find((h) => h.type === r.e.type && near(h.t, r.t) && (overlapOf(h.words, words) >= 0.6 || overlapOf(h.said, said) >= 0.7));
      r.key = same?.key || `news:${day(r.e.at) || "x"}:${title.slice(0, 60)}`;
      r.words = words; r.said = said;
    }
    heads.push({ key: r.key, title, type: r.e.type, t: r.t, words: r.words || titleTokens(r.e.title), said: r.said || titleTokens(r.e.detail || "") });
  }
  const first = new Map();
  for (const r of rows) if (r.key && Number.isFinite(r.t) && !(first.get(r.key) <= r.t)) first.set(r.key, r.t);
  return rows.map((r) => (r.e && r.key ? { ...r.e, story: r.key, ...(first.has(r.key) ? { firstAt: new Date(first.get(r.key)).toISOString() } : {}) } : r.e));
}
const LEVEL = { high: 3, medium: 2, low: 1 };
// Which of two items speaks for their story: the higher impact, the bigger
// surprise, the one with a dollar size, the newer one.
export function storyLeadFirst(a, b) {
  return (LEVEL[b.impact] || 0) - (LEVEL[a.impact] || 0)
    || Math.abs(num(b.surprise) || 0) - Math.abs(num(a.surprise) || 0)
    || (b.amountUsdM ? 1 : 0) - (a.amountUsdM ? 1 : 0)
    || String(b.at || "").localeCompare(String(a.at || ""));
}
// One item per story (or per `keyOf`), the lead kept whole, `items` = how many
// were merged into it.
export function onePerStory(list, keyOf = (e) => e.story) {
  const groups = new Map();
  for (const e of list || []) { const k = keyOf(e) || e; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  return [...groups.values()].map((g) => { const [lead, ...rest] = [...g].sort(storyLeadFirst); return rest.length ? { ...lead, items: g.length, also: rest } : lead; });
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

// A row a measure can score: a new item with a direction (countedEvents below;
// lib/news-read-score.mjs also reads the low-confidence ones).
export const eventCanScore = (r) => r?.novelty === "new" && !!r.surprise;
function slimEventRow(r) {
  const { detail, hits, amountUsdM, period, why, reviewItem, spot, src, ...rest } = r;
  return { ...rest, src: { kind: src?.kind, tier: src?.tier, ...(typeof src?.text === "boolean" ? { text: src.text } : {}) } };
}
// What stays in the log, newest last (the NEWS_EVENT_DETAIL_DAYS note above).
export function trimEventRows(list, today, { detailDays = NEWS_EVENT_DETAIL_DAYS, keepDays = NEWS_EVENT_KEEP_DAYS, maxRows = NEWS_EVENT_MAX_ROWS } = {}) {
  const back = (n) => (today ? new Date(Date.parse(today + "T12:00:00Z") - n * 86400000).toISOString().slice(0, 10) : "");
  const whole = back(detailDays), oldest = back(keepDays);
  let rows = (list || []).filter((r) => r.seen >= whole || (r.seen >= oldest && eventCanScore(r)));
  rows.sort((a, b) => String(a.seen).localeCompare(String(b.seen)) || String(a.id).localeCompare(String(b.id)));
  let over = rows.length - maxRows;
  if (over > 0) rows = rows.filter((r) => eventCanScore(r) || over-- <= 0).slice(-maxRows);
  return rows.map((r) => (r.seen < whole ? slimEventRow(r) : r));
}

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
    for (const raw of events || []) {
      // A label the event desk's second check lowered is stored as the rules
      // set it (lib/event-second-check.mjs); the check applies it again on read.
      const from = raw?.secondCheck?.applied ? raw.secondCheck.from : null;
      const e = from ? { ...raw, impact: from.impact, review: from.review, why: from.why } : raw;
      const id = rowId(sym, e);
      if (byId.has(id)) continue;
      const row = {
        id, sym, seen: today, seenAt: builtAtIso, at: e.at || builtAtIso,
        type: e.type, novelty: e.novelty, surprise: e.surprise, horizon: e.horizon, confidence: e.confidence, priced: e.priced, role: e.role,
        title: e.title, src: e.src, ...(e.hard ? { hard: e.hard } : {}),
        ...(e.detail ? { detail: e.detail } : {}), ...(e.hits && e.hits !== "none" ? { hits: e.hits } : {}),
        ...(e.amountUsdM ? { amountUsdM: e.amountUsdM } : {}), ...(e.period ? { period: e.period } : {}),
        ...(e.impact ? { impact: e.impact } : {}), ...(e.review ? { review: true } : {}), ...(e.why ? { why: e.why } : {}),
        ...(e.reviewItem ? { reviewItem: e.reviewItem } : {}), ...(e.offTopic ? { offTopic: true } : {}),
        ...(e.filingRead ? { filingRead: e.filingRead } : {}),
        ...(e.style ? { style: e.style } : {}), ...(e.surpriseRead != null ? { surpriseRead: e.surpriseRead } : {}), ...(e.labels ? { labels: e.labels } : {}),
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
  const rows = trimEventRows(log.rows, today);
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
// `verdicts` is the stored verdict book; with `judge` (the daily build) a type
// whose 126 days are up gets its verdict written into it.
export function measureNewsEvents(log, { pass = NEWS_EVENT_PASS, spyDates = null, verdicts = null, judge = false, today = null } = {}) {
  const book = verdicts || {};
  const rows = readNewsEventLog(log).rows;
  const counted = countedEvents(rows, { horizon: pass.horizon, spyDates });
  const types = [];
  for (const type of NEWS_EVENT_TYPES) {
    const test = testOf(book, `news:${type}`), since = test.over ? null : test.since;
    const xs = counted.filter((r) => r.type === type && (!since || String(r.seen).slice(0, 10) > since));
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
      // Trading days from the type's first counted event to its last.
      days: xs.length && Array.isArray(spyDates) ? spyDates.filter((d) => d >= String(xs[0].seen).slice(0, 10) && d <= String(xs.at(-1).seen).slice(0, 10)).length : 0,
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
  const says = (t, bar) => (!t.sameSign ? "fail" : t.q != null && t.q <= pass.q && Math.abs(t.t) >= bar ? "pass" : "inconclusive");
  for (const t of types) {
    const id = `news:${t.type}`, was = testOf(book, id);
    if (judge && today && t.n >= pass.n && t.days >= pass.days) recordVerdict(book, id, today, says(t, pass.t), { days: t.days, n: t.n, mean: t.mean, t: t.t, q: t.q });
    const now = testOf(book, id);
    if (now.last) t.verdict = now.last;
    t.status = !now.over && now.n === was.n && t.n >= pass.n && says(t, pass.watchT) === "pass" ? "watch" : now.last?.verdict || (t.n ? "collecting" : "waiting");
    // A passing type whose signed move is negative means the stock went the
    // other way from the surprise: still a measured effect, said plainly.
    if (t.status === "pass") t.direction = t.verdict.mean > 0 ? "with the surprise" : "against the surprise";
  }
  const counts = { pass: 0, watch: 0, fail: 0, inconclusive: 0, collecting: 0, waiting: 0 };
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
  const measured = measure.types.filter((t) => t.verdict).length;
  const watching = measure.types.filter((t) => t.status === "watch").map((t) => t.type);
  const verdict = measured ? (passing.length ? "pass" : failing.length === measured ? "fail" : "inconclusive") : null;
  // The busiest type is judged when it has both its events and its days.
  const reach = (n, need) => (today && projectDate ? projectDate({ have: n, need, since: measure.first || NEWS_EVENTS_START, today }) : null);
  const byEvents = reach(have, measure.pass.n), byDays = reach(best?.days || 0, measure.pass.days);
  return {
    id: "news-events", name: "News events", lane: "signals",
    question: "Does each kind of news event (guidance, deals, legal, analyst notes and the rest) move the stock over the next 10 sessions, after the market and the sector, in the direction the news read says?",
    start: NEWS_EVENTS_START, due: null,
    projected: byEvents && byDays ? (byEvents > byDays ? byEvents : byDays) : null,
    progress: { have, need: measure.pass.n, unit: "counted events of the busiest type" },
    read: { logged: measure.logged, counted: measure.counted, passing, watching, failing, types: measure.types.filter((t) => t.n).map((t) => ({ type: t.type, n: t.n, mean: t.mean, q: t.q ?? null, status: t.status })) },
    rule: "Per event type: 30+ counted events (new, medium or high confidence, a direction, first of a 3-session cluster), the 10-session residual move signed by the surprise the same sign in both halves, a t value of 3 or more, and a Benjamini-Hochberg q of 0.10 or less across the types. Each type is judged once, 126 trading days after its first event. A type that passes feeds the grade only after the Owner says yes.",
    status: verdict || (have > 0 ? "collecting" : "waiting"), verdict,
  };
}

// --- priced in? (ne2, rules only) ------------------------------------------------
//
// Whether the market has already moved on an event: the stock's move after
// SPY since the event, in the surprise's direction, against what a surprise
// that size usually moves a stock of this volatility (1.5 daily moves per
// point of surprise, at least 2% a point). "yes" at the full move, "partly"
// at half of it, "against" when it moved half that far the other way, else
// "no". No surprise, or no move to read, is "unclear". The read's own
// `priced` field stays beside it; this one is the number the engines and
// the Valuation lab use.
export const PRICED_RULE = Object.freeze({ perPoint: 1.5, floorPct: 2 });
// v2 (event desk, 2026-12-03): one daily move per surprise point (floor
// 1.5%). At 1.5 a +1 news day on a stock that moves 5% a day needed 7.5%
// after SPY before it read "yes", more than most single-day reactions to a
// +1 event; a -2 event needed three daily moves. EVENT_LABELS_V2=0 goes back.
export const PRICED_RULE_V2 = Object.freeze({ perPoint: 1.0, floorPct: 1.5 });
export function dailyVolPct(data, n = 20) {
  const bars = barsOf(data).slice(-(n + 1));
  if (bars.length < 6) return null;
  const rets = [];
  for (let i = 1; i < bars.length; i++) rets.push((bars[i].c / bars[i - 1].c - 1) * 100);
  const m = rets.reduce((a, b) => a + b, 0) / rets.length;
  const v = rets.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, rets.length - 1);
  return v > 0 ? Math.sqrt(v) : null;
}
// v3 (2026-12-22, look-ahead fix 4): with a story move from lib/story-move.mjs
// the check reads the stock's OWN move since the story's first report (after
// the market and its group) against its own usual daily move, one per surprise
// point, floor 1%. The bar grows with the square root of the time past the
// first two sessions, since any stock drifts; a full reaction in those two
// sessions counts as taken in while at least half of it has held.
// `afterSpyPct` stays for the readers that show it; `ownPct` and `vs` are the
// numbers the state comes from.
export const PRICED_RULE_V3 = Object.freeze({ perPoint: 1.0, floorPct: 1.0, reactSessions: 2 });
export const PRICED_GROUP_SHOW_PCT = 2;
export function pricedCheck(ev, move, volPct, opts = {}) {
  const rule = (opts.v2 ?? eventLabelsV2On(opts.env)) ? PRICED_RULE_V2 : PRICED_RULE;
  const s = num(ev?.surprise) || 0;
  // The group's own move is kept beside it: a story that moves the whole group
  // leaves little of the stock's own, and "not priced in" alone would read as
  // if nothing had happened.
  const own = move && fin(move.own) ? { ownPct: move.own, vs: move.vs || "the market", ...(fin(move.group) && Math.abs(move.group) >= PRICED_GROUP_SHOW_PCT ? { groupPct: move.group } : {}) } : null;
  if (!s || !move || !fin(move.stock)) return { state: "unclear", afterSpyPct: move && fin(move.stock) ? r2(move.stock - (fin(move.spy) ? move.spy : 0)) : null, needPct: null, ...(own || {}) };
  const ex = move.stock - (fin(move.spy) ? move.spy : 0);
  if (own) {
    const v = fin(move.ownVol) && move.ownVol > 0 ? move.ownVol : fin(volPct) && volPct > 0 ? volPct : PRICED_RULE_V3.floorPct;
    const base = Math.max(PRICED_RULE_V3.floorPct, PRICED_RULE_V3.perPoint * v) * Math.abs(s);
    const need3 = base * Math.max(1, Math.sqrt((num(move.sessions) || 1) / PRICED_RULE_V3.reactSessions));
    const now = move.own * Math.sign(s), react = (fin(move.react) ? move.react : move.own) * Math.sign(s);
    const st = now >= need3 || (react >= base && now >= base / 2) ? "yes"
      : now <= -need3 / 2 ? "against"
        : now >= need3 / 2 || react >= base / 2 ? "partly" : "no";
    return { state: st, afterSpyPct: r2(ex), needPct: r2(need3), ...own, ...(fin(move.react) && move.react !== move.own ? { reactPct: move.react } : {}) };
  }
  const per = Math.max(rule.floorPct, rule.perPoint * (fin(volPct) && volPct > 0 ? volPct : rule.floorPct / rule.perPoint));
  const need = per * Math.abs(s);
  const dir = ex * Math.sign(s);
  const state = dir >= need ? "yes" : dir >= need / 2 ? "partly" : dir <= -need / 2 ? "against" : "no";
  return { state, afterSpyPct: r2(ex), needPct: r2(need) };
}
// The move the check read, in words: "-3.2% against SMH" (with ", which moved
// +8.0%" when the whole group moved) or "-3.2% after SPY".
export function pricedMoveText(p) {
  if (p && fin(p.ownPct)) return `${fmtPct(p.ownPct)} ${p.vs === "the market" ? "after the market" : `against ${p.vs}${fin(p.groupPct) ? `, which moved ${fmtPct(p.groupPct)}` : ""}`}`;
  return p && fin(p.afterSpyPct) ? `${fmtPct(p.afterSpyPct)} after SPY` : null;
}

// --- the review list (ne2) --------------------------------------------------------
//
// High-impact and needs-review events still in force: an event that plays out
// over days stays NEWS_REVIEW_DAYS_SHORT days, one that lasts quarters
// NEWS_REVIEW_DAYS_LONG days. From this bake's reads plus the log. Owner-only
// (news-events.json `review`, the Owner brief, the Valuation lab).
// `moveOf(sym, ev)` -> { stock, spy } and `volOf(sym)` -> daily move % add the
// priced-in check; `corporate` (SYM -> the Leadership view) adds the
// leadership conflict check.
export const NEWS_REVIEW_DAYS_SHORT = 7;
export const NEWS_REVIEW_DAYS_LONG = 90;
export const NEWS_REVIEW_MAX = 40;
const IMPACT_RANK = { high: 3, medium: 2, low: 1 };
// Stories across this bake's reads and the log together, so a fresh read and
// the row it was logged as are one story with one first report.
function storiesFor(current, rows, on) {
  if (!on) return { current, rows };
  const bySym = new Map();
  const put = (sym, e, from) => { if (!sym || !e) return; if (!bySym.has(sym)) bySym.set(sym, []); bySym.get(sym).push({ e, from }); };
  for (const [sym, list] of Object.entries(current || {})) for (const e of list || []) put(sym, e, "current");
  for (const r of rows || []) put(r?.sym, r, "rows");
  const out = { current: {}, rows: [] };
  for (const [sym, list] of bySym) {
    const told = assignStories(list.map((x) => x.e));
    list.forEach((x, i) => { if (x.from === "current") (out.current[sym] ||= []).push(told[i]); else out.rows.push(told[i]); });
  }
  return out;
}
// One name's fresh events with their stories, dated by the log too (the first
// report may be a row from two weeks ago), one per story and direction.
export function storyEventsFor(sym, list, rows = [], { stories = eventLabelsV3On() } = {}) {
  if (!stories) return Array.isArray(list) ? list : [];
  const told = storiesFor({ [sym]: list || [] }, (rows || []).filter((r) => r?.sym === sym), true).current[sym] || [];
  return onePerStory(told, (e) => `${e.story}|${Math.sign(num(e.surprise) || 0)}`).map(({ also, ...e }) => e);
}
export function reviewList({ current = {}, rows = [], nowIso, corporate = {}, moveOf = null, volOf = null, stories = eventLabelsV3On() } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const byKey = new Map();
  ({ current, rows } = storiesFor(current, rows, stories));
  const add = (sym, e) => {
    if (!sym || !e?.type || e.offTopic || e.confidence === "low") return;
    if (!(e.impact === "high" || e.review)) return;
    const t = Date.parse(e.at || e.seenAt || "");
    if (!Number.isFinite(t)) return;
    const keepDays = e.horizon === "quarters" ? NEWS_REVIEW_DAYS_LONG : NEWS_REVIEW_DAYS_SHORT;
    if (t < nowMs - keepDays * 86400000 || t > nowMs + 86400000) return;
    const k = `${sym}|${e.type}|${normalizeNewsTitle(e.title).slice(0, 120)}`;
    if (byKey.has(k)) return;
    let priced = null;
    if (typeof moveOf === "function") {
      try { priced = pricedCheck(e, moveOf(sym, e), typeof volOf === "function" ? volOf(sym) : null); } catch { priced = null; }
    }
    byKey.set(k, {
      sym, type: e.type, label: NEWS_EVENT_LABELS[e.type] || e.type, surprise: e.surprise, horizon: e.horizon, confidence: e.confidence,
      impact: e.impact || "medium", review: !!e.review, why: Array.isArray(e.why) ? e.why.slice(0, 4) : [],
      title: e.title, detail: e.detail || null, hits: e.hits || null, amountUsdM: e.amountUsdM || null, period: e.period || null,
      at: e.at || null, src: e.src ? { kind: e.src.kind, tier: e.src.tier, publisher: e.src.publisher, ...(e.src.link ? { link: e.src.link } : {}) } : null,
      readPriced: e.priced || null, ...(priced ? { priced } : {}), ...(e.style ? { style: e.style } : {}), ...(e.surpriseRead != null ? { surpriseRead: e.surpriseRead } : {}),
      ...(e.hard ? { hard: e.hard } : {}), ...(e.reviewItem ? { reviewItem: e.reviewItem } : {}),
      ...(e.secondCheck ? { secondCheck: (({ from, ...sc }) => sc)(e.secondCheck) } : {}),
      ...(e.story ? { story: e.story, firstAt: e.firstAt || null } : {}), ...(e.filingRead ? { filingRead: e.filingRead } : {}),
    });
  };
  for (const [sym, list] of Object.entries(current || {})) for (const e of list || []) add(sym, e);
  for (const r of rows || []) add(r.sym, r);
  const items = [...byKey.values()];
  // Leadership check: a management change the read found on or after the
  // date the Leadership tab's roles come from (the proxy or the filing sweep).
  for (const it of items) {
    if (it.type !== "management") continue;
    const c = corporate?.[it.sym];
    const asOf = c?.source?.doc?.filed || c?.asOf || null;
    if (asOf && day(it.at) && day(it.at) >= String(asOf).slice(0, 10)) {
      it.review = true;
      it.conflict = { what: "leadership", asOf: String(asOf).slice(0, 10) };
      const note = `Leadership tab roles are from filings as of ${String(asOf).slice(0, 10)} and may not show this change`;
      it.why = [...it.why.filter((w) => !/^Leadership change/.test(w)), note].slice(0, 4);
    }
  }
  const order = (a, b) => (b.review - a.review) || (IMPACT_RANK[b.impact] - IMPACT_RANK[a.impact]) || String(b.at).localeCompare(String(a.at));
  items.sort(order);
  if (!stories) {
    const list = items.slice(0, NEWS_REVIEW_MAX);
    const bySym = {};
    for (const it of list) (bySym[it.sym] ||= []).push(it);
    return { asOf: new Date(nowMs).toISOString(), count: list.length, needsReview: list.filter((x) => x.review).length, items: list, bySym };
  }
  // One row per story, the other items of it named under it (labels v3). A
  // name's own list (the Valuation lab) keeps one item per story and type, so
  // a call's guidance cut and its legal risk both reach the value, each once.
  const list = onePerStory(items, (e) => `${e.sym}|${e.story}`)
    .map(({ also, ...it }) => ({ ...it, review: it.review || (also || []).some((x) => x.review), ...(also ? { also: also.slice(0, 6).map((x) => ({ type: x.type, label: x.label, surprise: x.surprise, impact: x.impact, title: clip(x.title, 160), ...(x.detail ? { detail: x.detail } : {}) })) } : {}) }))
    .sort(order).slice(0, NEWS_REVIEW_MAX);
  const bySym = {};
  for (const { also, ...it } of onePerStory(items, (e) => `${e.sym}|${e.story}|${e.type}`).sort(order)) (bySym[it.sym] ||= []).push(it);
  return { asOf: new Date(nowMs).toISOString(), count: list.length, needsReview: list.filter((x) => x.review).length, items: list, bySym };
}

// A Valuation lab input change that matches an event, offered as a one-click
// environment (never applied by itself). Only when the read gave a dollar
// amount and the stock's revenue is known: the amount as a share of a year's
// revenue moves first-year growth (revenue or guidance hits) or the earnings
// surprise input (EPS or margin hits, at twice the revenue share: lost sales
// carry most of their margin), signed by the surprise. Null when nothing fits.
export function valuationPreset(it, refs = null) {
  const rev = num(refs?.revenue);
  const s = Math.sign(num(it?.surprise) || 0);
  if (!it || !s || !(it.amountUsdM > 0) || !(rev > 0)) return null;
  const pct = (it.amountUsdM * 1e6 / rev) * 100;
  if (!(pct >= 0.5)) return null;
  const half = (x) => Math.round(x * 2) / 2;
  const share = Math.round(pct * 10) / 10;
  if (it.hits === "revenue" || it.hits === "guidance") {
    const v = Math.max(-30, Math.min(30, half(s * pct)));
    return { add: { g1: v }, note: `First-year revenue growth ${v >= 0 ? "+" : ""}${v} points: the stated $${fmtUsdM(it.amountUsdM)} is about ${share}% of a year's revenue.` };
  }
  if (it.hits === "eps" || it.hits === "margin") {
    const v = Math.max(-60, Math.min(60, half(s * pct * 2)));
    return { add: { epsShock: v }, note: `Earnings surprise ${v >= 0 ? "+" : ""}${v}%: the stated $${fmtUsdM(it.amountUsdM)} is about ${share}% of a year's revenue, taken at about twice that share of earnings.` };
  }
  return null;
}
function fmtUsdM(m) { return m >= 1000 ? (Math.round(m / 100) / 10) + "B" : Math.round(m) + "M"; }

// The events the strategy engines' event gate reads (lib/engines/config.mjs
// eventBlock): per name, the high-impact company events with a direction
// from the last 14 days (quarters-long ones) or 3 days (the rest), each with
// its priced-in check. Analyst notes, industry stories and "other" are left
// out; so is anything off topic or at low confidence.
export const ENGINE_EVENT_DAYS = Object.freeze({ days: 3, quarters: 14 });
const ENGINE_EVENT_SKIP = new Set(["analyst", "macro", "other"]);
export function engineEvents({ current = {}, rows = [], nowIso, moveOf = null, volOf = null, stories = eventLabelsV3On() } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const out = {};
  const seen = new Set();
  ({ current, rows } = storiesFor(current, rows, stories));
  const add = (sym, e) => {
    if (!sym || !e?.type || e.offTopic || e.confidence === "low" || ENGINE_EVENT_SKIP.has(e.type) || e.impact !== "high" || !num(e.surprise) || (e.style && !e.hard)) return;
    const t = Date.parse(e.at || e.seenAt || "");
    const days = ENGINE_EVENT_DAYS[e.horizon] ?? ENGINE_EVENT_DAYS.days;
    if (!Number.isFinite(t) || t < nowMs - days * 86400000 || t > nowMs + 86400000) return;
    const k = `${sym}|${e.type}|${normalizeNewsTitle(e.title).slice(0, 120)}`;
    if (seen.has(k)) return;
    seen.add(k);
    let priced = { state: "unclear", afterSpyPct: null, needPct: null };
    if (typeof moveOf === "function") { try { priced = pricedCheck(e, moveOf(sym, e), typeof volOf === "function" ? volOf(sym) : null); } catch { /* unclear */ } }
    (out[sym] ||= []).push({ type: e.type, label: NEWS_EVENT_LABELS[e.type] || e.type, surprise: num(e.surprise), horizon: e.horizon, at: e.at || null, title: clip(e.title, 120), priced: priced.state, afterSpyPct: priced.afterSpyPct, needPct: priced.needPct,
      ...(fin(priced.ownPct) ? { ownPct: priced.ownPct, vs: priced.vs, ...(fin(priced.groupPct) ? { groupPct: priced.groupPct } : {}) } : {}), ...(e.story ? { story: e.story, impact: e.impact, amountUsdM: e.amountUsdM || null } : {}) });
  };
  for (const [sym, list] of Object.entries(current || {})) for (const e of list || []) add(sym, e);
  for (const r of rows || []) add(r.sym, r);
  // One item per story and direction (labels v3): a call with good and bad
  // news still counts on both sides, but never the same news six times.
  if (stories) for (const sym of Object.keys(out)) out[sym] = onePerStory(out[sym], (e) => `${e.story}|${Math.sign(e.surprise)}`).map(({ also, impact, amountUsdM, ...e }) => e);
  return out;
}

// News that lasts (grade v2's long reading, 2026-11-29): high-impact company
// events the read said change the business over quarters, older than
// `minDays` and inside `maxDays`, from the event log, each with its priced-in
// state today. A short-horizon event stops counting after a few days; one of
// these keeps a smaller part of its say for about a quarter.
export const NEWS_LONG_DAYS = Object.freeze({ min: 3, max: 63 });
export function longEvents({ rows = [], nowIso, moveOf = null, volOf = null, minDays = NEWS_LONG_DAYS.min, maxDays = NEWS_LONG_DAYS.max, stories = eventLabelsV3On() } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const out = {};
  const seen = new Set();
  ({ rows } = storiesFor({}, rows, stories));
  for (const e of rows || []) {
    const sym = e?.sym;
    if (!sym || !e.type || e.offTopic || e.confidence === "low" || ENGINE_EVENT_SKIP.has(e.type) || e.horizon !== "quarters" || e.impact !== "high" || !num(e.surprise) || (e.style && !e.hard)) continue;
    const t = Date.parse(e.at || e.seenAt || "");
    if (!Number.isFinite(t) || t > nowMs - minDays * 86400000 || t < nowMs - maxDays * 86400000) continue;
    const k = `${sym}|${e.type}|${normalizeNewsTitle(e.title).slice(0, 120)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    let priced = "unclear";
    if (typeof moveOf === "function") { try { priced = pricedCheck(e, moveOf(sym, e), typeof volOf === "function" ? volOf(sym) : null).state; } catch { /* unclear */ } }
    (out[sym] ||= []).push({ type: e.type, surprise: num(e.surprise), confidence: e.confidence, at: e.at || null, title: clip(e.title, 120), priced, ...(e.story ? { story: e.story } : {}) });
  }
  // One item per story and direction (labels v3).
  if (stories) for (const sym of Object.keys(out)) out[sym] = onePerStory(out[sym], (e) => `${e.story}|${Math.sign(e.surprise)}`).map(({ also, ...e }) => e);
  return out;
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
