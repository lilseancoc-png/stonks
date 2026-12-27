// Company storylines (2026-12-22, news read build; docs/news-pipeline.md
// "Better inputs, superseded facts and storylines").
//
// The site logged news one event at a time, so nothing held the running story:
// for NVDA, a CEO exit and return, the probes, a late quarterly report and the
// halted China shipments, and the argument over whether 1%, 9.5% or 20% of
// revenue is at risk. This keeps ONE storyline per company:
//
//   threads   its events and stories joined across days by subject (CEO and
//             leadership, investigations, export rules ...), each with a
//             status (developing, escalating, settled), a severity (1 to 3)
//             and its latest items;
//   numbers   the figures people argue over, each with who says it, the
//             words it comes from and the story;
//   next      the dated checkpoints ahead.
//
// Threads, status and severity are rules ($0, every name, every bake). The
// analysis model (Sonnet) reads only a name with a serious open storyline and
// something new in it, at most AI.perDay (3) names a day and AI.usdDay a day.
// Code checks its answer: a number or a date is kept only when the quote is
// word for word in the item and holds that number or date; it may change the
// rules' status only with a quote that is really there, and the severity by
// one step at most.
//
// Used by: the Open picks page (Owner), the MCP (get_storylines) and the
// engines' storyline gate (lib/engines/config.mjs storyBlock). It does
// NOT feed the per-stock read or the grade: every storyline that starts to
// escalate is logged with the stock's move after the market and the sector,
// against a bar written before the first row (STORYLINE_PASS); the grade may
// use it only after that passes and the Owner says yes.
//
// Switches (Owner Settings): NEWS_STORYLINES (all of it), NEWS_STORYLINES_AI
// (the model's read), ENGINES_STORYLINE_GATE (the gate).
// Owner-only news-storylines.json: bake-owned, read before the wipe, written
// after it. Pure except storylineReadPass (one model call through its deps).

import { eventSubjects, isSeriousSubject, subjectLabel } from "./news-subjects.mjs";
import { headlineStyle } from "./news-events.mjs";
import { headlineDirection } from "./news-policy.mjs";
import { isAnalystNote, isRecapTitle } from "./news-read-inputs.mjs";
import { residualMovesOn } from "./grade-research.mjs";
import { PASS_RULE, parseVerdicts, recordVerdict, testOf } from "./pass-rule.mjs";

export const STORYLINES_KEY = "news-storylines.json";
export const STORYLINES_VERSION = 1;
// How far back an item may still belong to a thread, how long a thread stays
// open with nothing new, and how long a settled one stays listed.
export const STORYLINE_RULES = Object.freeze({ itemDays: 45, quietDays: 21, settledDays: 14, escalateDays: 5, maxItems: 6, maxThreads: 5, gateHours: 30 });
export const STORYLINE_AI = Object.freeze({ perDay: 3, usdDay: 0.30, minSeverity: 2, freshDays: 4, items: 14, itemChars: 420, maxNumbers: 6, maxNext: 4, minQuoteWords: 3, minQuoteChars: 12, maxAttempts: 3, version: "sl1" });
export const STORYLINE_HORIZONS = Object.freeze([1, 5, 10, 20]);
// Written 2026-12-22, before the first row was logged, at a t of -2. Since
// 2026-12-23 the one pass rule (lib/pass-rule.mjs): a t of -3, judged once,
// when the escalations span 126 trading days; -2.5 before that is "watch".
export const STORYLINE_PASS = Object.freeze({ n: 30, horizon: 10, t: -PASS_RULE.passT, watchT: -PASS_RULE.watchT, days: PASS_RULE.days });
export const STORYLINE_LOG_KEEP_DAYS = 400;
// One log row per name and status inside this many calendar days.
export const STORYLINE_CLUSTER_DAYS = 14;

// What the status rests on, in words: the story that ended or worsened the
// matter, or the count of bad-news items (threads carry it as `why`). When
// the model's read set the status, the story its status quotes. Null while a
// matter is only open. Shared by the MCP and copied by the page.
export function statusWhy(line) {
  if (!line) return null;
  if (line.rule && line.status !== line.rule.status) return line.read?.statusTitle || null;
  return (line.threads || []).find((t) => t.subject === line.lead)?.why || null;
}
export const STATUS_LABEL = Object.freeze({ escalating: "Escalating", developing: "Developing", settled: "Settled" });
export const SEVERITY_LABEL = Object.freeze({ 1: "Minor", 2: "Serious", 3: "Major" });

const isOff = (v) => /^(?:0|false|off|no)$/i.test(String(v ?? "1").trim());
export function newsStorylinesOn(env = process.env) { return !isOff(env?.NEWS_STORYLINES); }
export function newsStorylinesAiOn(env = process.env) { return newsStorylinesOn(env) && !isOff(env?.NEWS_STORYLINES_AI); }

const DAY = 86400000;
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const fin = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (fin(v) ? Math.round(v * 100) / 100 : null);
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trim() + "…" : t; };
const norm = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const dayOf = (v) => { const t = typeof v === "number" ? v : Date.parse(v || ""); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };
const addDay = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10);

// `notes`: what the news text leaves out (lib/news-public-text.mjs; empty by default).
export function emptyStorylines() { return { v: STORYLINES_VERSION, updatedAt: null, lines: {}, corrections: {}, notes: {}, days: {}, log: { rows: [] }, measure: null }; }
export function readStorylines(raw) {
  if (!raw || typeof raw !== "object" || raw.v !== STORYLINES_VERSION) return emptyStorylines();
  const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
  return { ...emptyStorylines(), ...raw, lines: obj(raw.lines), corrections: obj(raw.corrections), notes: obj(raw.notes), days: obj(raw.days), verdicts: parseVerdicts(raw.verdicts), log: { rows: Array.isArray(raw.log?.rows) ? raw.log.rows.filter((r) => r && r.id && r.sym && r.seen) : [] } };
}

// --- items ----------------------------------------------------------------------

// Words that say a matter ended. "Seeks dismissal", "may settle" do not.
// Up to n words between a verb and its object, none of them one that starts a
// new clause ("closed lower after merger vote", "drops as case proceeds").
const GAP = (n) => `(?:(?!(?:as|after|with|on|in|by|amid|while|when|over|before|despite|and|but|to|for|lower|higher|down|up|talks)\\b)\\S+ ){0,${n}}`;
const MATTER = "(?:probe|investigation|inquiry|charges?|lawsuits?|case|suit|claims?)", DEAL = "(?:acquisition|merger|deal|sale|purchase|takeover|divestiture|spin-?off)";
const SETTLED_RE = new RegExp(`\\b(?:settle[sd] ${GAP(4)}${MATTER}|settle[sd] with|(?:reach(?:es|ed)|approv(?:es|ed)) ${GAP(4)}settlement|dismiss(?:es|ed)|w(?:ins|on) ${GAP(1)}dismissal|(?:throws|threw|tosses|tossed) out ${GAP(4)}${MATTER}|(?:ends|ended|clos(?:es|ed)|drop(?:s|ped)) ${GAP(4)}${MATTER}|cleared (?:of|by)|clos(?:es|ed) ${GAP(4)}${DEAL}|drop(?:s|ped) ${GAP(3)}bid|(?<!\\bto )complet(?:es?|ed) ${GAP(6)}(?:${DEAL}|review|investigation)|call(?:s|ed) off|(?<!\\bto )terminat(?:es?|ed) ${GAP(4)}(?:merger|deal|agreement|bid)|withdr(?:aws|ew) ${GAP(2)}(?:bid|offer)|lift(?:s|ed) ${GAP(4)}(?:ban|curbs?|restrictions?|halt|suspension)|reinstat(?:es|ed|ement)|regain(?:s|ed) compliance|fil(?:es|ed) ${GAP(1)}(?:delayed|overdue|late) (?:10-?[qk]|quarterly report|annual report)|resolv(?:es|ed))\\b`, "i");
const NOT_YET_RE = /\b(?:seeks?|asks?|motion|request(?:s|ed)?|wants?|may|might|could|would|urges?|expects?|plans?|aims?|unless|refus\w+|fail\w*|not)\b[^.;]{0,40}\b(?:settle|dismiss|clear|clos|drop|complet|terminat|withdr|lift|reinstat|resolv)/i;
export const settlesMatter = (text) => { const t = String(text || ""); return SETTLED_RE.test(t) && !NOT_YET_RE.test(t); };
const IMPACT = { high: 3, medium: 2, low: 1 };
// Bad news by its words alone, on the subjects where a plain keyword rule
// (headlineDirection) has no word for it.
const BAD_RE = /\b(?:investigat\w+|probes?|subpoena\w*|indict\w*|charges|sues?|sued|lawsuits?|fraud|halt(?:s|ed)?|suspend(?:s|ed)?|ban(?:s|ned)|curbs?|delay(?:s|ed)?|restat\w+|resign(?:s|ed)?|oust\w*|fin(?:es|ed)|penalt\w+|delist\w*|smuggl\w+|cut(?:s)? (?:\w+ ){0,3}(?:guidance|forecast|outlook)|warn(?:s|ed)?|widen(?:s|ed)?|expand(?:s|ed)? (?:\w+ ){0,2}(?:probe|investigation)|reject(?:s|ed)?|block(?:s|ed)?)\b/i;
function storyDirection(title) {
  if (settlesMatter(title)) return 0;
  const d = headlineDirection(title);
  if (d === "negative") return -1;
  if (d === "positive") return 1;
  return d === "unclear" && BAD_RE.test(title) ? -1 : 0;
}

// One name's items, newest first: its events (the log and this bake's reads)
// and its remembered stories, each on its first two subjects, one row per
// story and subject.
export function storylineItems({ sym, rows = [], current = [], memory = [], nowMs = Date.now(), itemDays = STORYLINE_RULES.itemDays } = {}) {
  const cut = nowMs - itemDays * DAY;
  const out = [];
  const seen = new Map();
  const put = (it) => {
    const t = Date.parse(it.at || "");
    if (!Number.isFinite(t) || t < cut || t > nowMs + DAY / 4) return;
    const k = `${it.subject}|${norm(it.title).slice(0, 120)}`;
    const old = seen.get(k);
    if (old) { if (it.kind === "event" && old.kind === "story") Object.assign(old, { ...it, text: old.text || it.text }); return; }
    seen.set(k, it); out.push(it);
  };
  for (const e of [...(Array.isArray(current) ? current : []), ...(Array.isArray(rows) ? rows.filter((r) => r?.sym === sym) : [])]) {
    if (!e?.type || !e.title || e.superseded || e.offTopic || e.confidence === "low" || (e.style && !e.hard) || e.type === "analyst" || e.type === "macro") continue;
    const text = e.src?.kind === "call" ? e.detail : `${e.detail ? `${e.detail}. ` : ""}${e.title}`;
    const subjects = eventSubjects(e).slice(0, 2);
    if (!subjects.length || !text) continue;
    for (const subject of subjects) put({ kind: "event", subject, at: e.at || e.seenAt, title: clip(e.src?.kind === "call" ? `${String(e.title).split(" — ")[0]}: ${e.detail || ""}` : e.title, 220), text: clip(e.detail, 200) || null, impact: IMPACT[e.impact] ? e.impact : "low", surprise: num(e.surprise) || 0, hard: !!e.hard, src: e.src?.publisher || null, tier: e.src?.tier || null, settles: settlesMatter(`${e.title}. ${e.detail || ""}`) });
  }
  for (const m of Array.isArray(memory) ? memory : []) {
    if (!m?.h || !Array.isArray(m.s) || !m.s.length || isRecapTitle(m.h) || headlineStyle(m.h)) continue;
    // An analyst's note is somebody's view, not a turn in the story: it is
    // kept on a serious subject for the figures it argues, and counts for
    // nothing (no direction, no day, no settling).
    const note = isAnalystNote(m.h);
    for (const subject of m.s.slice(0, 2)) {
      if (note && !isSeriousSubject(subject)) continue;
      put({ kind: "story", subject, at: m.t, title: clip(m.h, 220), text: m.x || null, dir: note ? 0 : storyDirection(m.h), src: m.src || null, settles: !note && settlesMatter(m.h), ...(note ? { note: true } : {}) });
    }
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
const dirOf = (it) => (it.kind === "event" ? Math.sign(it.surprise || 0) : it.dir || 0);
const isBad = (it) => dirOf(it) < 0;

// --- rules: threads, status, severity ---------------------------------------------

const daysOf = (items) => new Set(items.filter((x) => !x.note).map((x) => dayOf(x.at))).size;
// 3 major: a major surprise or a hard filing, or a high-impact event that has
// run on for three or more days. 2 serious: a high-impact event, a medium one
// that has run on, or a serious subject in the news on four or more days.
// 1 minor: the rest.
export function threadSeverity(items, subject) {
  const ev = items.filter((x) => x.kind === "event");
  const high = ev.filter((x) => x.impact === "high" && x.surprise), n = daysOf(items);
  if (ev.some((x) => x.hard) || high.some((x) => Math.abs(x.surprise) >= 2) || (high.length && n >= 3)) return 3;
  if (high.length || (ev.some((x) => x.impact === "medium" && x.surprise) && n >= 3) || (isSeriousSubject(subject) && n >= 4)) return 2;
  return 1;
}
// settled: the newest word on the matter says it ended, or nothing new for
// quietDays. escalating: fresh bad news (escalateDays) on a matter that was
// already running, or bad news coming faster than before, or a step up in
// severity since the last build on fresh bad news. developing: the rest.
export function threadStatus(items, subject, { nowMs = Date.now(), prior = null } = {}) {
  const newest = items[0];
  if (!newest) return { status: "settled", why: "nothing on file" };
  const age = (it) => (nowMs - Date.parse(it.at)) / DAY;
  if (age(newest) >= STORYLINE_RULES.quietDays) return { status: "settled", why: `nothing new for ${Math.floor(age(newest))} days` };
  const end = items.find((x) => x.settles);
  if (end && !items.some((x) => isBad(x) && Date.parse(x.at) > Date.parse(end.at))) return { status: "settled", why: clip(end.title, 160) };
  const w = STORYLINE_RULES.escalateDays;
  const fresh = items.filter((x) => isBad(x) && age(x) <= w);
  if (fresh.length) {
    const firstFresh = Math.min(...fresh.map((x) => Date.parse(x.at)));
    const running = items.some((x) => Date.parse(x.at) <= firstFresh - 0.75 * DAY);
    const strong = fresh.filter((x) => x.kind === "event" && (x.impact === "high" || x.impact === "medium"));
    const before = items.filter((x) => isBad(x) && age(x) > w && age(x) <= 2 * w).length;
    if (running && strong.some((x) => x.impact === "high")) return { status: "escalating", why: clip(strong.find((x) => x.impact === "high").title, 160) };
    if (running && isSeriousSubject(subject) && fresh.length >= 3 && fresh.length > before && daysOf(fresh) >= 2) return { status: "escalating", why: `${fresh.length} bad-news items in ${w} days, ${before} in the ${w} before` };
    if (prior && prior.severity && threadSeverity(items, subject) > prior.severity && strong.length) return { status: "escalating", why: clip(strong[0].title, 160) };
  }
  return { status: "developing", why: null };
}
function threadDirection(items, nowMs) {
  let s = 0;
  for (const it of items) {
    const age = (nowMs - Date.parse(it.at)) / DAY;
    if (age > STORYLINE_RULES.quietDays) continue;
    s += dirOf(it) * (it.kind === "event" ? (IMPACT[it.impact] || 1) : 0.5) * (age <= 7 ? 1 : 0.5);
  }
  return s <= -1 ? -1 : s >= 1 ? 1 : 0;
}
const opens = (items, subject) => (isSeriousSubject(subject)
  ? items.some((x) => x.kind === "event" && x.impact !== "low") || daysOf(items) >= 2
  : items.some((x) => x.kind === "event" && x.impact === "high"));
const STATUS_RANK = { escalating: 2, developing: 1, settled: 0 };

const itemKey = (it) => `${it.subject}|${dayOf(it.at)}|${norm(it.title).slice(0, 60)}`;
// One company's storyline from its items, or null when it has none. `prior`
// is its line from the last build (kept: when each thread opened, the model's
// last read).
export function buildStoryline({ sym, name = null, items = [], prior = null, nowMs = Date.now() } = {}) {
  const by = new Map();
  for (const it of items) { if (!by.has(it.subject)) by.set(it.subject, []); by.get(it.subject).push(it); }
  const threads = [];
  // Once a name has a storyline, one plain story on another serious subject
  // is part of it too (the late quarterly report beside the probe).
  const has = [...by].some(([s, l]) => opens(l, s));
  for (const [subject, list] of by) {
    if (!(opens(list, subject) || (has && isSeriousSubject(subject) && list.some((x) => !x.note)))) continue;
    const was = (prior?.threads || []).find((t) => t.subject === subject) || null;
    const { status, why } = threadStatus(list, subject, { nowMs, prior: was });
    const lastAt = list[0].at, firstAt = list[list.length - 1].at;
    if (status === "settled" && nowMs - Date.parse(lastAt) > (STORYLINE_RULES.quietDays + STORYLINE_RULES.settledDays) * DAY) continue;
    // Listed for a while after it ends, then gone.
    const ended = status === "settled" ? list.find((x) => x.settles) : null;
    if (ended && nowMs - Date.parse(ended.at) > STORYLINE_RULES.settledDays * DAY) continue;
    const openedAt = was?.openedAt && Date.parse(was.openedAt) < Date.parse(firstAt) && was.status !== "settled" ? was.openedAt : firstAt;
    threads.push({
      subject, label: subjectLabel(subject), status, severity: threadSeverity(list, subject), dir: threadDirection(list, nowMs),
      openedAt, lastAt, count: list.length, days: daysOf(list), ...(why ? { why } : {}),
      items: list.slice(0, STORYLINE_RULES.maxItems).map((x) => ({ at: x.at, title: x.title, ...(x.src ? { src: x.src } : {}), kind: x.kind, ...(x.kind === "event" ? { impact: x.impact, surprise: x.surprise } : {}), dir: dirOf(x) })),
    });
  }
  if (!threads.length) return null;
  threads.sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status] || b.severity - a.severity || String(b.lastAt).localeCompare(String(a.lastAt)));
  const open = threads.filter((t) => t.status !== "settled");
  // The lead is the worst open thread that is still moving: a minor thread
  // that escalates does not outrank a major one that develops.
  const lead = [...open].sort((a, b) => (b.severity * 2 + STATUS_RANK[b.status]) - (a.severity * 2 + STATUS_RANK[a.status]) || String(b.lastAt).localeCompare(String(a.lastAt)))[0] || threads[0];
  const escal = open.filter((t) => t.status === "escalating" && t.severity >= 2);
  const status = !open.length ? "settled" : escal.length || lead.status === "escalating" ? "escalating" : "developing";
  const severity = Math.max(...(open.length ? open : threads).map((t) => t.severity));
  const main = escal[0] || lead;
  const kept = threads.slice(0, STORYLINE_RULES.maxThreads);
  const key = items.filter((x) => kept.some((t) => t.subject === x.subject)).slice(0, 40).map(itemKey);
  return {
    sym, ...(name ? { name } : {}), status, severity, dir: main.dir, lead: main.subject, label: main.label,
    title: clip(main.items[0]?.title, 200),
    openedAt: kept.map((t) => t.openedAt).sort()[0], lastAt: kept.map((t) => t.lastAt).sort().pop(),
    rule: { status, severity, dir: main.dir }, threads: kept, keys: key,
    ...(prior?.read ? { read: prior.read } : {}),
  };
}

// --- the model's read ----------------------------------------------------------------

export const STORYLINE_PROMPT = [
  "You keep the running storyline of one company for a stock research desk.",
  "You get the company's open threads (each with the rules' status and severity) and its dated items, newest first. Use only those items. Never add a fact, number, name or date from memory.",
  "",
  "Return:",
  "- summary: 2 to 3 plain sentences (60 words at most): what the story is now, what changed last, and what is still open. When a newer item overturns an older one, write only the newer version.",
  "- status: escalating (getting worse or bigger in the last few days), developing (open, no clear turn) or settled (the main matter has ended).",
  "- severity: 3 when it could change the company's outlook or cost several percent of revenue, 2 when it is serious but bounded, 1 when it is minor.",
  "- statusItem and statusQuote: the number of the item your status rests on, and 4 to 25 words copied from it character for character.",
  "- numbers: the figures people are debating or that size the problem (revenue at risk, a fine, a guided figure, a share of sales), at most 6, most important first. Each has what (what the figure measures, 12 words at most), who (who states it), value (the figure as written), item, and quote (4 to 30 words copied character for character from that item, with the figure in it). When two sides give different figures for the same thing, list both.",
  "- next: dated checkpoints still ahead (a hearing, a filing deadline, a decision, a report), at most 4. Each has date (YYYY-MM-DD), what, item, and quote (copied character for character, with the date in it). Leave out anything without an exact day.",
  "Return empty lists when the items hold no such figure or date. Every quote is checked against the item; a figure or date whose quote is not found is thrown away.",
].join("\n");
export const STORYLINE_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    summary: { type: "string" },
    status: { type: "string", enum: ["escalating", "developing", "settled"] },
    severity: { type: "integer" },
    statusItem: { type: "integer" },
    statusQuote: { type: "string" },
    numbers: { type: "array", maxItems: STORYLINE_AI.maxNumbers, items: { type: "object", properties: { what: { type: "string" }, who: { type: "string" }, value: { type: "string" }, item: { type: "integer" }, quote: { type: "string" } }, required: ["what", "who", "value", "item", "quote"], propertyOrdering: ["what", "who", "value", "item", "quote"] } },
    next: { type: "array", maxItems: STORYLINE_AI.maxNext, items: { type: "object", properties: { date: { type: "string" }, what: { type: "string" }, item: { type: "integer" }, quote: { type: "string" } }, required: ["date", "what", "item", "quote"], propertyOrdering: ["date", "what", "item", "quote"] } },
  },
  required: ["summary", "status", "severity", "statusItem", "statusQuote", "numbers", "next"],
  propertyOrdering: ["summary", "status", "severity", "statusItem", "statusQuote", "numbers", "next"],
});

// Names worth a read now: a serious storyline that is still open, with
// something the last read did not see, and not read today yet. Escalating
// first, then severity, then a held name, then how much is new.
export function readCandidates(lines, { today, held = null } = {}) {
  const out = [];
  for (const [sym, l] of Object.entries(lines || {})) {
    if (!l || l.rule.status === "settled" || l.rule.severity < STORYLINE_AI.minSeverity) continue;
    if (l.read?.on === today) continue;
    const had = new Set(l.read?.keys || []);
    const fresh = (l.keys || []).filter((k) => !had.has(k)).length;
    if (!fresh) continue;
    out.push({ sym, fresh, line: l, held: !!held?.has?.(sym) });
  }
  return out.sort((a, b) => STATUS_RANK[b.line.rule.status] - STATUS_RANK[a.line.rule.status] || b.line.rule.severity - a.line.rule.severity || (b.held - a.held) || b.fresh - a.fresh || String(b.line.lastAt).localeCompare(String(a.line.lastAt)) || a.sym.localeCompare(b.sym));
}
// The items the model sees: the kept threads' newest, spread across threads
// so one busy subject does not crowd out the rest, newest first.
export function readItems(line, items, max = STORYLINE_AI.items) {
  const kept = new Set((line?.threads || []).filter((t) => t.status !== "settled" || (line.threads || []).length <= 3).map((t) => t.subject));
  const lanes = [...kept].map((s) => items.filter((x) => x.subject === s));
  const out = [];
  const seen = new Set();
  for (let i = 0; out.length < max && lanes.some((l) => l[i]); i++) for (const l of lanes) {
    if (!l[i] || out.length >= max || seen.has(norm(l[i].title))) continue;
    seen.add(norm(l[i].title)); out.push(l[i]);
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
const itemText = (it) => clip(`${it.title}${it.text && !norm(it.title).includes(norm(it.text)) ? `. ${it.text}` : ""}`, STORYLINE_AI.itemChars);
export function storylineMessage(line, items, { today, corrections = [] } = {}) {
  const threads = (line.threads || []).map((t) => `  - ${t.label}: ${t.status}, severity ${t.severity}, open since ${dayOf(t.openedAt)}, ${t.count} item(s)`).join("\n");
  const list = items.map((it, i) => `  ${i + 1}. [${dayOf(it.at)}] (${subjectLabel(it.subject)}${it.src ? ` · ${it.src}` : ""}) ${itemText(it)}`).join("\n");
  const fixed = corrections.length ? `\nCorrected facts (the old version is no longer true):\n${corrections.slice(0, 5).map((c) => `  - Old: ${clip(c.fact, 140)} Now: ${c.now} (${dayOf(c.by.at)})`).join("\n")}` : "";
  const last = line.read?.summary ? `\nYour last summary (${line.read.on}): ${line.read.summary}` : "";
  return `Today: ${today}\nCompany: ${line.name ? `${line.name} (${line.sym})` : line.sym}\nThreads (rules):\n${threads}\nItems (newest first):\n${list}${fixed}${last}`;
}

const normQ = (s) => String(s ?? "").toLowerCase().replace(/[‘’‚′`´]/g, "'").replace(/[“”„″]/g, '"').replace(/[–—−]/g, "-").replace(/…/g, "...").replace(/\s+/g, " ").trim();
function quoteIn(quote, it) {
  const q = normQ(quote).replace(/^["']+|["']+$/g, "").replace(/[.,;:!?]+$/g, "").trim();
  if (q.length < STORYLINE_AI.minQuoteChars || q.split(" ").length < STORYLINE_AI.minQuoteWords) return null;
  return normQ(itemText(it)).includes(q) ? q : null;
}
const digits = (s) => (String(s || "").match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => x.replace(/,/g, "").replace(/\.0+$/, ""));
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
// Does the quote state this very day: the ISO date, or the month's name (or
// its short form) next to the day's number, and no other year?
function quoteHasDate(q, date) {
  if (q.includes(date)) return true;
  const [y, m, d] = date.split("-").map(Number);
  const mon = MONTHS[m - 1];
  const re = new RegExp(`\\b(?:${mon}|${mon.slice(0, 3)}|${mon.slice(0, 4)})\\.?\\s+${d}(?:st|nd|rd|th)?\\b|\\b${d}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${mon}|${mon.slice(0, 3)})\\b`);
  if (!re.test(q)) return false;
  const years = (q.match(/\b20\d\d\b/g) || []).map(Number);
  return !years.length || years.includes(y);
}
// The model's answer with everything code could not find in the items taken out.
export function checkStorylineAnswer(json, items, line, { today, model = null } = {}) {
  const at = (i) => items[Number(i) - 1] || null;
  const out = { summary: clip(json?.summary, 480), numbers: [], next: [], dropped: 0 };
  // A summary may use only figures the items hold.
  const all = new Set(items.flatMap((it) => [...digits(itemText(it)), ...digits(dayOf(it.at)), String(Number(dayOf(it.at).slice(8, 10)))]));
  if (out.summary && digits(out.summary).some((d) => !all.has(d))) { out.summary = null; out.dropped++; }
  for (const n of Array.isArray(json?.numbers) ? json.numbers.slice(0, STORYLINE_AI.maxNumbers) : []) {
    const it = at(n?.item), q = it ? quoteIn(n?.quote, it) : null, want = digits(n?.value);
    const have = q ? new Set(digits(q)) : null;
    if (!q || !want.length || want.some((d) => !have.has(d))) { out.dropped++; continue; }
    out.numbers.push({ what: clip(n.what, 100), who: clip(n.who, 60) || null, value: clip(n.value, 40), quote: clip(n.quote, 260), at: it.at, title: it.title, src: it.src || null });
  }
  for (const n of Array.isArray(json?.next) ? json.next.slice(0, STORYLINE_AI.maxNext) : []) {
    const it = at(n?.item), q = it ? quoteIn(n?.quote, it) : null, d = String(n?.date || "");
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(d) && dayOf(d + "T12:00:00Z") === d && d >= today && d <= addDay(today, 400);
    if (!q || !ok || !quoteHasDate(q, d)) { out.dropped++; continue; }
    out.next.push({ date: d, what: clip(n.what, 120), quote: clip(n.quote, 260), at: it.at, title: it.title, src: it.src || null });
  }
  out.next.sort((a, b) => a.date.localeCompare(b.date));
  // The status counts only with a quote that is there.
  const st = at(json?.statusItem), sq = st ? quoteIn(json?.statusQuote, st) : null;
  const status = STATUS_LABEL[json?.status] ? json.status : null;
  const sev = Number.isInteger(num(json?.severity)) ? Math.max(1, Math.min(3, num(json.severity))) : null;
  if (status && sq) { out.status = status; out.statusQuote = clip(json.statusQuote, 200); out.statusAt = st.at; out.statusTitle = st.title; }
  else if (status) out.dropped++;
  if (sev && sq) out.severity = Math.max(line.rule.severity - 1, Math.min(line.rule.severity + 1, sev));
  return { ...out, on: today, model, v: STORYLINE_AI.version, keys: line.keys || [] };
}

// The line with its model read taken into account. The read counts while it
// is at most freshDays old; it may call a storyline escalating only when the
// rules see bad news from the last escalateDays, and never calls one settled
// while bad news came in after the item it quotes. An older read keeps its
// numbers and dates but no longer sets the status.
export function applyRead(line, { today, nowMs = Date.now() } = {}) {
  if (!line) return line;
  const out = { ...line, ...line.rule };
  const rd = line.read;
  if (!rd || rd.v !== STORYLINE_AI.version) return out;
  const age = (Date.parse(today + "T12:00:00Z") - Date.parse(rd.on + "T12:00:00Z")) / DAY;
  if (!(age >= 0 && age <= STORYLINE_AI.freshDays)) return out;
  const all = (line.threads || []).flatMap((t) => t.items);
  const bad = all.filter((x) => x.dir < 0).map((x) => Date.parse(x.at));
  if (rd.severity) out.severity = Math.max(line.rule.severity - 1, Math.min(line.rule.severity + 1, rd.severity));
  if (rd.status === "escalating") { if (bad.some((t) => nowMs - t <= STORYLINE_RULES.escalateDays * DAY) && line.rule.status !== "settled") out.status = "escalating"; }
  else if (rd.status) {
    // Bad news after the read's own item: the rules decide again.
    const since = Date.parse(rd.statusAt || "");
    if (!bad.some((t) => Number.isFinite(since) && t > since + 0.5 * DAY)) out.status = rd.status;
  }
  if (out.status !== line.rule.status || out.severity !== line.rule.severity) out.by = "read";
  return out;
}

export function storylineDayUse(state, today) { const d = state?.days?.[today] || {}; return { calls: num(d.calls) || 0, usd: num(d.usd) || 0 }; }

const replyText = (r) => (typeof r?.text === "string" ? r.text : (r?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join(""));
function parseJson(text) {
  const s = String(text || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  return JSON.parse(a >= 0 && b > a ? s.slice(a, b + 1) : s);
}
// The day's model reads: up to what is left of perDay and usdDay. deps as in
// lib/event-second-check.mjs checkBatch. Returns the reads by name and what
// they cost; never throws.
export async function storylineReadPass({ state, lines, itemsOf, today, held = null, corrections = {}, env = process.env, deps = null, model = null } = {}) {
  const out = { reads: {}, calls: 0, usd: 0, kept: 0, dropped: 0, skipped: null, error: null };
  if (!newsStorylinesAiOn(env)) { out.skipped = "off"; return out; }
  if (!deps?.client?.generateContent || !model) { out.skipped = "no AI key"; return out; }
  const used = storylineDayUse(state, today);
  const todo = readCandidates(lines, { today, held });
  if (!todo.length) { out.skipped = "nothing new"; return out; }
  for (const c of todo) {
    if (used.calls + out.calls >= STORYLINE_AI.perDay) { out.skipped = "daily cap"; break; }
    if (used.usd + out.usd >= STORYLINE_AI.usdDay) { out.skipped = "daily spend cap"; break; }
    const items = readItems(c.line, itemsOf(c.sym) || []);
    if (!items.length) continue;
    const contents = storylineMessage(c.line, items, { today, corrections: corrections[c.sym] || [] });
    out.calls++;
    let err = null;
    for (let attempt = 0; attempt < STORYLINE_AI.maxAttempts; attempt++) {
      const m = deps.aiModelForAttempt ? deps.aiModelForAttempt(model, attempt) : model;
      try {
        if (deps.acquireAiSlot) await deps.acquireAiSlot();
        const response = await deps.client.generateContent({
          model: m,
          config: { systemInstruction: STORYLINE_PROMPT, temperature: 0.2, maxOutputTokens: 4000, responseMimeType: "application/json", responseSchema: STORYLINE_SCHEMA, thinkingConfig: { thinkingBudget: 1024 } },
          contents,
        });
        if (deps.recordAiUsage) deps.recordAiUsage({ model: m, callType: "storyline-read", symbol: c.sym, usage: response?.usageMetadata });
        out.usd += (typeof deps.costOf === "function" ? num(deps.costOf(m, response?.usageMetadata)) : num(response?.usageMetadata?.estimatedUsd)) || 0;
        const text = replyText(response);
        if (!text) throw new Error("empty AI response");
        const read = checkStorylineAnswer(parseJson(text), items, c.line, { today, model: m });
        out.reads[c.sym] = read; out.kept++; out.dropped += read.dropped; err = null;
        break;
      } catch (e) {
        err = e;
        const wait = deps.classifyAiError ? deps.classifyAiError(e, attempt, m) : null;
        if (wait == null || attempt === STORYLINE_AI.maxAttempts - 1) break;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    if (err) { out.error = String(err?.message || err).split("\n")[0].slice(0, 160); break; }
  }
  return out;
}

// --- the log and its test ----------------------------------------------------------------

// A row the day a storyline starts to escalate on bad news, and the day it
// settles; then the stock's move after the market and its sector 1, 5, 10 and
// 20 sessions on.
export function updateStorylineLog(log, { lines = {}, priorLines = {}, today, nowIso, series = null, sectors = {} } = {}) {
  let rows = (log?.rows || []).map((r) => ({ ...r }));
  let added = 0, filled = 0;
  for (const [sym, l] of Object.entries(lines || {})) {
    const was = priorLines?.[sym]?.status || null;
    if (l.status === was || !(l.status === "escalating" || l.status === "settled")) continue;
    // A line first seen settled is history, not a change.
    if (l.status === "settled" && !was) continue;
    if (rows.some((r) => r.sym === sym && r.status === l.status && r.seen >= addDay(today, -STORYLINE_CLUSTER_DAYS))) continue;
    rows.push({ id: `${sym}|${l.status}|${today}`, sym, seen: today, seenAt: nowIso, status: l.status, from: was, severity: l.severity, dir: l.dir, subject: l.lead, title: clip(l.title, 160), by: l.by || "rules", m: {} });
    added++;
  }
  if (series?.SPY) {
    const cache = new Map();
    for (const row of rows) for (const h of STORYLINE_HORIZONS) {
      const k = String(h);
      if (row.m?.[k]) continue;
      const ck = `${row.seen}|${h}`;
      if (!cache.has(ck)) cache.set(ck, residualMovesOn(row.seen, series, series.SPY, sectors, h));
      const got = cache.get(ck)?.get(row.sym);
      if (got) { (row.m ||= {})[k] = { raw: r2(got.ret), res: r2(got.residual) }; filled++; }
    }
  }
  const cut = addDay(today, -STORYLINE_LOG_KEEP_DAYS);
  rows = rows.filter((r) => r.seen >= cut).sort((a, b) => a.seen.localeCompare(b.seen) || a.id.localeCompare(b.id));
  return { log: { rows }, added, filled };
}
// The bar for any grade use (docs/news-pipeline.md): 30+ storylines that
// started to escalate on bad news at severity 2 or 3, the stock under its
// market and sector move over the next 10 sessions in both halves of the
// record, and a t value of -3 or lower. `verdicts` is the file's stored verdict
// book; with `judge` (the bake) the verdict is written into it, once, on the
// build whose escalations span the 126 trading days in `spyDates`. A second
// try reads only escalations after the first verdict.
export function measureStorylines(log, { pass = STORYLINE_PASS, spyDates = null, verdicts = null, judge = false, today = null } = {}) {
  const book = verdicts || {}, test = testOf(book, "storylines"), since = test.over ? null : test.since;
  const rows = (log?.rows || []).filter((r) => r.status === "escalating" && r.dir < 0 && r.severity >= 2 && (!since || r.seen > since));
  const done = rows.filter((r) => num(r.m?.[String(pass.horizon)]?.res) != null);
  const vals = done.map((r) => num(r.m[String(pass.horizon)].res));
  const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  const half = Math.floor(vals.length / 2), m = mean(vals), a = mean(vals.slice(0, half)), b = mean(vals.slice(half));
  let t = null;
  if (vals.length >= 3) { const v = vals.reduce((s, x) => s + (x - m) ** 2, 0) / (vals.length - 1); t = v > 0 ? m / Math.sqrt(v / vals.length) : null; }
  // Trading days from the first counted escalation to the last.
  const days = done.length && Array.isArray(spyDates) ? spyDates.filter((d) => d >= done[0].seen && d <= done.at(-1).seen).length : 0;
  const clears = (bar) => vals.length >= pass.n && a < 0 && b < 0 && t != null && t <= bar;
  if (judge && today && vals.length >= pass.n && days >= pass.days) recordVerdict(book, "storylines", today, clears(pass.t) ? "pass" : "fail", { days, n: vals.length, mean: r2(m), t: r2(t) });
  const now = testOf(book, "storylines");
  const status = !now.over && now.n === test.n && clears(pass.watchT) ? "watch" : now.last?.verdict || (rows.length ? "collecting" : "waiting");
  return { pass: { ...pass }, logged: (log?.rows || []).length, escalations: rows.length, n: vals.length, days, mean: r2(m), firstHalf: r2(a), secondHalf: r2(b), t: r2(t), status, ...(now.last ? { verdict: now.last } : {}),
    rule: `${pass.n}+ storylines that began to escalate on bad news (severity 2 or 3); the stock's next ${pass.horizon} sessions after the market and the sector below zero on average in both halves of the record; t value ${pass.t} or lower. Judged once, when they span ${pass.days} trading days. Measurement only: the grade does not read storylines until this passes and the Owner says yes.` };
}

// --- one build -------------------------------------------------------------------------

// Every name's storyline from this build's data. Returns the lines (rules
// only; the model's last read rides along) and each name's items.
export function buildStorylines({ symbols = [], prior = null, rows = [], currentBySym = {}, memory = {}, names = {}, nowMs = Date.now() } = {}) {
  const was = readStorylines(prior).lines;
  const lines = {}, items = {};
  const bySym = new Map();
  for (const r of rows || []) { if (!r?.sym) continue; if (!bySym.has(r.sym)) bySym.set(r.sym, []); bySym.get(r.sym).push(r); }
  for (const sym of symbols) {
    items[sym] = storylineItems({ sym, rows: bySym.get(sym) || [], current: currentBySym[sym] || [], memory: memory[sym] || [], nowMs });
    const l = buildStoryline({ sym, name: names[sym] || null, items: items[sym], prior: was[sym] || null, nowMs });
    if (l) lines[sym] = l;
  }
  return { lines, items };
}

// What the engines' storyline gate reads: names whose storyline is escalating
// on bad news at severity 2 or 3. Empty when the build is older than
// gateHours, so an old file never holds a trade back.
export function engineStorylines(file, { nowMs = Date.now() } = {}) {
  const st = readStorylines(file);
  const at = Date.parse(st.updatedAt || "");
  if (!Number.isFinite(at) || nowMs - at > STORYLINE_RULES.gateHours * 3600000) return {};
  const out = {};
  for (const [sym, l] of Object.entries(st.lines)) {
    if (l?.status !== "escalating" || !(l.dir < 0) || !(l.severity >= 2)) continue;
    out[sym] = { status: l.status, severity: l.severity, dir: l.dir, label: l.label, title: clip(l.title, 120), lastAt: l.lastAt };
  }
  return out;
}
export function storylineCounts(lines) {
  const list = Object.values(lines || {});
  return { names: list.length, escalating: list.filter((l) => l.status === "escalating").length, developing: list.filter((l) => l.status === "developing").length, settled: list.filter((l) => l.status === "settled").length, serious: list.filter((l) => l.status !== "settled" && l.severity >= 2).length };
}
