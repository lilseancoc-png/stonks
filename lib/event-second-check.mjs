// Event desk build B (2026-12-03): a second check on every news event the
// rules (lib/news-events.mjs, labels v2) still call HIGH impact, because a
// high label can block an engine trade (the event gate), count in grade v2's
// long reading and sit on the Owner's review list.
//
// One model (the bake's "analysis" tier: Sonnet under Claude) reads each
// would-be-high event's own text and says high, medium or low under the same
// rubric as the answer key (research/events/label-answer-key.json). It can
// only ever LOWER a label, and only when:
//   1. it quotes, word for word, the part of the headline or detail its
//      verdict rests on, and code finds that quote in the text (a made-up or
//      paraphrased quote leaves the label as the rules set it); and
//   2. the check has passed the answer key: the same model and prompt are run
//      once on the 40 answer-key items, and it must get 80%+ of the scored
//      items right without lowering a single true high. Until then every
//      verdict is recorded (review list, MCP) but nothing changes.
// A filing-backed (hard) event is never sent. A verdict is kept per event, so
// an event is checked once. Caps: 40 events a day, EVENTS_AI_USD_DAY ($0.60)
// of estimated spend a day across the event desk; the bake's own AI caps also
// apply. EVENTS_SECOND_CHECK=0 turns it off; =record never applies verdicts.
//
// State lives in news-events.json (`secondCheck`), Owner-only, read before
// the wipe and written with the log.

import { normalizeNewsTitle } from "./news-feed.mjs";

export const SECOND_CHECK_VERSION = "sc1";
export const SECOND_CHECK_LIMITS = Object.freeze({
  perDay: 40, perCall: 20, usdDay: 0.60, keepDays: 70, maxVerdicts: 1500, minQuoteChars: 12, minQuoteWords: 3,
  passScore: 0.8, maxAttempts: 3,
});
// How far back an event may be and still be checked: the longest window any
// reader keeps a high label (grade v2's long reading for quarters-long
// events, the review list for the rest).
export const SECOND_CHECK_DAYS = Object.freeze({ quarters: 63, days: 7 });
const RANK = { high: 3, medium: 2, low: 1 };
const SKIP_TYPES = new Set(["macro"]);

const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);

// "off" | "record" | "on". Unset = on.
export function secondCheckMode(env = process.env) {
  const v = String(env?.EVENTS_SECOND_CHECK ?? "").trim().toLowerCase();
  if (/^(?:0|false|off|no)$/.test(v)) return "off";
  if (v === "record") return "record";
  return "on";
}
export function eventsUsdCap(env = process.env) {
  const v = Number(env?.EVENTS_AI_USD_DAY);
  return Number.isFinite(v) && v >= 0 && String(env?.EVENTS_AI_USD_DAY ?? "").trim() !== "" ? v : SECOND_CHECK_LIMITS.usdDay;
}

// The same key the review list, the engine gate and the log use.
export function eventKey(sym, e) {
  return `${sym}|${e?.type}|${normalizeNewsTitle(e?.title || "").slice(0, 120)}`;
}

export const SECOND_CHECK_RUBRIC = Object.freeze({
  high: "A company event reported as fact (filing, company, wire or a major outlet) that changes revenue, earnings or cash by 2%+ of a year's revenue or 1%+ of market value, or a major surprise: a guidance cut or raise, a regulator acting, a CEO leaving, a big deal or contract.",
  medium: "A real company event that matters, but is smaller than the high bar or its size is unclear.",
  low: "Not a real event for this company: an opinion piece, question, list or first-person pick; a forecast or long-range target; speculation (could, may, chatter, potential); a speech or politician's comment; follow-up coverage of an older event; off topic; or no clear direction.",
});

export const SECOND_CHECK_PROMPT = [
  "You are the second check on news event labels for a stock research desk.",
  "A rule-based labeler marked each event below HIGH impact. A high label can stop a trade from opening, so a wrong high costs money, and so does a missed one.",
  "For each event, decide whether HIGH is right, using only the text given (headline, the first reader's detail, and the listed fields). Do not use outside knowledge of what happened later.",
  "",
  "high: " + SECOND_CHECK_RUBRIC.high,
  "medium: " + SECOND_CHECK_RUBRIC.medium,
  "low: " + SECOND_CHECK_RUBRIC.low,
  "",
  "Money the company chose to spend or raise (buybacks, capex plans, debt sales) is not sized as a hit to revenue. A dollar figure that belongs to a forecast years away does not count toward the bar.",
  "If you are unsure, answer high: only a clear reason to lower should lower.",
  "",
  "Return, for every item, its i, your verdict (high, medium or low), one reason sentence (25 words at most), and quote: 5 to 25 words copied character for character from that item's headline or detail that your verdict rests on. Never paraphrase the quote; it is checked against the text.",
].join("\n");

export const SECOND_CHECK_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    items: {
      type: "array",
      maxItems: SECOND_CHECK_LIMITS.perCall,
      items: {
        type: "object",
        properties: {
          i: { type: "integer" },
          verdict: { type: "string", enum: ["high", "medium", "low"] },
          reason: { type: "string" },
          quote: { type: "string" },
        },
        required: ["i", "verdict", "reason", "quote"],
        propertyOrdering: ["i", "verdict", "reason", "quote"],
      },
    },
  },
  required: ["items"],
  propertyOrdering: ["items"],
});

// --- state -----------------------------------------------------------------------

export function emptySecondCheckState() {
  return { v: SECOND_CHECK_VERSION, verdicts: {}, days: {}, eval: null };
}
export function readSecondCheckState(raw) {
  if (!raw || typeof raw !== "object") return emptySecondCheckState();
  const base = emptySecondCheckState();
  // A new check version starts its verdicts and answer-key result over; the
  // daily spend carries (it is the same money).
  if (raw.v !== SECOND_CHECK_VERSION) return { ...base, days: raw.days && typeof raw.days === "object" ? raw.days : {} };
  return {
    ...base,
    verdicts: raw.verdicts && typeof raw.verdicts === "object" ? raw.verdicts : {},
    days: raw.days && typeof raw.days === "object" ? raw.days : {},
    eval: raw.eval && typeof raw.eval === "object" ? raw.eval : null,
  };
}
export function pruneSecondCheckState(state, today) {
  if (!today) return state;
  const cut = new Date(Date.parse(today + "T12:00:00Z") - SECOND_CHECK_LIMITS.keepDays * 86400000).toISOString().slice(0, 10);
  // Kept past the longest window an event is checked in (63 days), so an
  // event is never sent twice; the newest maxVerdicts at most.
  const verdicts = Object.fromEntries(Object.entries(state.verdicts || {}).filter(([, v]) => String(v?.on || "") >= cut)
    .sort((a, b) => String(b[1]?.on || "").localeCompare(String(a[1]?.on || ""))).slice(0, SECOND_CHECK_LIMITS.maxVerdicts));
  const days = Object.fromEntries(Object.entries(state.days || {}).filter(([d]) => d >= cut).slice(-12));
  return { ...state, verdicts, days };
}
export function dayUse(state, today) {
  const d = state?.days?.[today] || {};
  return { checked: d.checked || 0, usd: d.usd || 0, calls: d.calls || 0 };
}
function addDayUse(state, today, { checked = 0, usd = 0, calls = 0 }) {
  const d = (state.days[today] ||= { checked: 0, usd: 0, calls: 0 });
  d.checked += checked; d.calls += calls; d.usd = Math.round((d.usd + (num(usd) || 0)) * 1e6) / 1e6;
}
// Verdicts change labels only after the answer key passed for this version.
export function secondCheckGate(state, env = process.env) {
  const mode = secondCheckMode(env);
  const ev = state?.eval;
  const passed = !!(ev && ev.v === SECOND_CHECK_VERSION && ev.passed);
  return { mode, passed, apply: mode === "on" && passed };
}

// --- picking events ------------------------------------------------------------------

// The would-be-high events not checked yet: high after the rules, not a
// filing fact, not macro, not off topic or low confidence, inside the window
// a reader still uses. Newest first.
export function secondCheckCandidates({ current = {}, rows = [], nowIso, state = null } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const done = state?.verdicts || {};
  const seen = new Set();
  const out = [];
  const add = (sym, e) => {
    if (!sym || !e?.type || e.impact !== "high" || e.hard || e.offTopic || e.confidence === "low" || SKIP_TYPES.has(e.type)) return;
    const t = Date.parse(e.at || e.seenAt || "");
    const days = SECOND_CHECK_DAYS[e.horizon] ?? SECOND_CHECK_DAYS.days;
    if (!Number.isFinite(t) || t < nowMs - days * 86400000 || t > nowMs + 86400000) return;
    const key = eventKey(sym, e);
    if (seen.has(key) || done[key]) return;
    seen.add(key);
    out.push({ key, sym, t, e });
  };
  for (const [sym, list] of Object.entries(current || {})) for (const e of list || []) add(sym, e);
  for (const r of rows || []) add(r.sym, r);
  out.sort((a, b) => b.t - a.t);
  return out.map(({ key, sym, e }) => ({ key, sym, e }));
}

// --- the call ------------------------------------------------------------------------

function itemLine(i, it, names = {}) {
  const e = it.e || {};
  const src = e.src ? [e.src.kind, e.src.tier, e.src.publisher].filter(Boolean).join(", ") : null;
  const s = num(e.surprise);
  return {
    i, stock: it.sym + (names[it.sym] ? ` (${clip(names[it.sym], 60)})` : ""),
    type: e.type, surprise: s == null ? null : s, horizon: e.horizon || null, confidence: e.confidence || null,
    ...(src ? { source: src } : {}), ...(Number(e.alsoIn) > 0 ? { other_outlets: Number(e.alsoIn) } : {}),
    ...(e.hits ? { hits: e.hits } : {}), ...(e.amountUsdM ? { amount_usd_m: e.amountUsdM } : {}), ...(e.period ? { period: clip(e.period, 40) } : {}),
    headline: clip(e.title, 240), ...(e.detail ? { detail: clip(e.detail, 400) } : {}),
    ...(Array.isArray(e.why) && e.why.length ? { rules_said: e.why.slice(0, 3).map((w) => clip(w, 120)) } : {}),
  };
}
export function buildCheckMessage(items, names = {}) {
  return "Events (JSON, one per line):\n" + items.map((it, i) => JSON.stringify(itemLine(i, it, names))).join("\n");
}

const normQ = (s) => String(s ?? "")
  .toLowerCase()
  .replace(/[‘’‚′`´]/g, "'").replace(/[“”„″]/g, '"')
  .replace(/[–—−]/g, "-").replace(/…/g, "...")
  .replace(/\s+/g, " ").trim();
// The quote must be in the headline or the detail the model was shown (the
// same clipped text), long enough to mean something.
export function quoteVerified(quote, e) {
  let q = normQ(quote).replace(/^["']+|["']+$/g, "").replace(/[.,;:!?…]+$/g, "").replace(/\.\.\.$/, "").trim();
  if (q.length < SECOND_CHECK_LIMITS.minQuoteChars || q.split(" ").length < SECOND_CHECK_LIMITS.minQuoteWords) return false;
  const hay = [clip(e?.title, 240), e?.detail ? clip(e.detail, 400) : ""].map(normQ);
  return hay.some((h) => h && h.includes(q));
}

export function parseVerdicts(json, items, { model = null, on = null } = {}) {
  const out = new Map();
  const list = Array.isArray(json?.items) ? json.items : Array.isArray(json) ? json : [];
  for (const r of list) {
    const i = Number(r?.i);
    if (!Number.isInteger(i) || i < 0 || i >= items.length || out.has(i)) continue;
    const verdict = RANK[r?.verdict] ? r.verdict : null;
    if (!verdict) continue;
    out.set(i, {
      verdict, reason: clip(r.reason, 200), quote: clip(r.quote, 240),
      verified: quoteVerified(r.quote, items[i].e), v: SECOND_CHECK_VERSION,
      ...(model ? { model } : {}), ...(on ? { on } : {}),
    });
  }
  return out;
}

const replyText = (response) => (typeof response?.text === "string" ? response.text : (response?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join(""));
function parseJson(text) {
  const s = String(text || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  return JSON.parse(a >= 0 && b > a ? s.slice(a, b + 1) : s);
}

// One call for up to perCall items, with the bake's retry ladder. deps:
// { client, acquireAiSlot, recordAiUsage, aiModelForAttempt, classifyAiError,
//   costOf(model, usage) -> usd, thinking }. Returns { verdicts: Map, usd, model }.
export async function checkBatch(items, { deps, model, callType = "event-second-check", names = {}, on = null }) {
  const { client, acquireAiSlot, recordAiUsage, aiModelForAttempt, classifyAiError, costOf } = deps || {};
  if (!client?.generateContent) throw new Error("no AI client");
  const contents = buildCheckMessage(items, names);
  const maxAttempts = deps?.maxAttempts || SECOND_CHECK_LIMITS.maxAttempts;
  let lastErr = null, usd = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const m = aiModelForAttempt ? aiModelForAttempt(model, attempt) : model;
    try {
      if (acquireAiSlot) await acquireAiSlot();
      const response = await client.generateContent({
        model: m,
        config: {
          systemInstruction: SECOND_CHECK_PROMPT, temperature: 0, maxOutputTokens: 6000,
          responseMimeType: "application/json", responseSchema: SECOND_CHECK_SCHEMA,
          thinkingConfig: { thinkingBudget: deps?.thinking === false ? 0 : 1024 },
        },
        contents,
      });
      if (recordAiUsage) recordAiUsage({ model: m, callType, usage: response?.usageMetadata });
      const callUsd = typeof costOf === "function" ? num(costOf(m, response?.usageMetadata)) : num(response?.usageMetadata?.estimatedUsd);
      usd += callUsd || 0;
      const text = replyText(response);
      if (!text) throw new Error("empty AI response");
      return { verdicts: parseVerdicts(parseJson(text), items, { model: m, on }), usd, model: m };
    } catch (err) {
      lastErr = err;
      const wait = classifyAiError ? classifyAiError(err, attempt, m) : null;
      if (wait == null || attempt === maxAttempts - 1) break;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  const e = lastErr || new Error("no response from AI provider");
  e.usd = usd;
  throw e;
}

// --- applying -------------------------------------------------------------------------

// The event as the readers see it: lowered only when the gate is open, the
// verdict is below high and its quote was found. Otherwise the verdict rides
// along (applied: false) for the review list and the MCP.
// `model` (audit 2026-12-04): the model that passed the answer key. A verdict
// another model gave (the Gemini backup on a retry, under Claude) rides along
// but never lowers a label: only the model that passed the key may.
export function applySecondCheck(e, v, { apply = false, model = null } = {}) {
  if (!e || !v || e.impact !== "high" || e.hard) return e;
  const sameModel = !model || !v.model || v.model === model;
  const lowers = RANK[v.verdict] < RANK.high && v.verified && sameModel;
  const sc = { verdict: v.verdict, reason: v.reason, quote: v.quote, verified: !!v.verified, applied: !!(apply && lowers) };
  if (!sameModel) sc.otherModel = true;
  if (!sc.applied) return { ...e, secondCheck: sc };
  const note = `Second check: ${v.verdict} (${clip(v.reason, 120)})`;
  // `from` keeps what the rules said, so the stored log row keeps the rules'
  // label (news-events updateNewsEventLog) and turning the check off undoes it.
  return { ...e, impact: v.verdict, review: v.verdict === "medium" ? e.review : false, secondCheck: { ...sc, from: { impact: e.impact, review: !!e.review, why: Array.isArray(e.why) ? e.why : [] } }, why: [note, ...(Array.isArray(e.why) ? e.why : [])].slice(0, 4) };
}
export function applySecondChecks(list, state, { apply = false, sym = null } = {}) {
  if (!Array.isArray(list) || !state?.verdicts) return list;
  const model = state.eval && state.eval.v === SECOND_CHECK_VERSION ? state.eval.model || null : null;
  return list.map((e) => {
    const s = e?.sym || sym;
    const v = s ? state.verdicts[eventKey(s, e)] : null;
    return v ? applySecondCheck(e, v, { apply, model }) : e;
  });
}

// --- the answer key ---------------------------------------------------------------------

export function answerKeyItems(key) {
  return (Array.isArray(key?.items) ? key.items : []).map((x, idx) => ({
    key: `answer-key|${idx}`, sym: x.sym, truth: x.truth,
    e: { type: x.type, title: x.title, surprise: x.surprise, horizon: x.horizon, confidence: x.confidence, hits: x.hits, amountUsdM: x.amountUsdM, period: x.period, src: x.src || null, alsoIn: x.alsoIn, impact: "high" },
  }));
}
// Scored on high vs not high ("either" left out), lowering = a verified
// verdict below high (what would change a label).
export function scoreAnswerKey(items, verdicts) {
  let n = 0, correct = 0, highsLowered = 0, missing = 0;
  const rows = [];
  items.forEach((it, i) => {
    const v = verdicts.get(i);
    if (!v) missing++;
    const lowered = !!(v && RANK[v.verdict] < RANK.high && v.verified);
    rows.push({ sym: it.sym, truth: it.truth, verdict: v?.verdict || null, verified: !!v?.verified, lowered });
    if (it.truth === "either") return;
    n++;
    const ok = it.truth === "high" ? !lowered : lowered;
    if (ok) correct++;
    if (it.truth === "high" && lowered) highsLowered++;
  });
  const score = n ? Math.round((correct / n) * 1000) / 1000 : 0;
  // Every item must get a verdict: a check that skips items has not passed.
  const passed = n > 0 && missing === 0 && score >= SECOND_CHECK_LIMITS.passScore && highsLowered === 0;
  return { n, correct, score, highsLowered, missing, passed, rows };
}

// --- the pass ---------------------------------------------------------------------------

// One bake's second check. Returns the next state and counts; never throws.
// `answerKey`: the parsed answer key (null = no answer-key run).
export async function secondCheckPass({ current = {}, rows = [], nowIso, today, prior = null, env = process.env, deps = null, model = null, answerKey = null, names = {}, log = () => {} } = {}) {
  let state = pruneSecondCheckState(readSecondCheckState(prior), today);
  const mode = secondCheckMode(env);
  const out = { state, mode, checked: 0, lowered: 0, unverified: 0, usd: 0, calls: 0, evalRan: false, skipped: null, error: null };
  if (mode === "off") { out.skipped = "off"; return out; }
  if (!deps?.client || !model) { out.skipped = "no AI key"; return out; }
  const cap = eventsUsdCap(env);
  const spentToday = () => dayUse(state, today).usd + (typeof deps.otherUsdToday === "function" ? (num(deps.otherUsdToday()) || 0) : 0);
  // The answer key first, once per check version (two calls of 20).
  if (answerKey && !(state.eval && state.eval.v === SECOND_CHECK_VERSION && state.eval.n)) {
    const items = answerKeyItems(answerKey);
    if (items.length && spentToday() < cap) {
      const all = new Map();
      let usd = 0, calls = 0, error = null;
      for (let at = 0; at < items.length; at += SECOND_CHECK_LIMITS.perCall) {
        const part = items.slice(at, at + SECOND_CHECK_LIMITS.perCall);
        try {
          const r = await checkBatch(part, { deps, model, callType: "event-second-check-key", on: today });
          usd += r.usd; calls++;
          for (const [i, v] of r.verdicts) all.set(at + i, v);
        } catch (err) { usd += err?.usd || 0; calls++; error = String(err?.message || err).split("\n")[0].slice(0, 160); break; }
      }
      addDayUse(state, today, { usd, calls });
      out.usd += usd; out.calls += calls; out.evalRan = true;
      // An answer that skipped items is not a result: tried again next bake
      // (within the day's spend) rather than recorded as a fail.
      if (!error && all.size < items.length) error = `answered ${all.size} of ${items.length} answer-key items`;
      // One model must answer the whole key (audit 2026-12-04): a part the
      // backup model answered would let the pair pass on another model's work.
      const keyModels = new Set([...all.values()].map((v) => v.model).filter(Boolean));
      if (!error && keyModels.size > 1) error = `the answer key was answered by ${keyModels.size} models`;
      if (!error) {
        const sc = scoreAnswerKey(items, all);
        state.eval = { v: SECOND_CHECK_VERSION, at: nowIso, model: [...all.values()][0]?.model || model, keyVersion: answerKey.version || null, ...sc };
        log(`answer key: ${sc.correct}/${sc.n} right (${Math.round(sc.score * 100)}%), ${sc.highsLowered} true high(s) lowered, ${sc.missing} missing → ${sc.passed ? "passed, verdicts apply" : "not passed, verdicts recorded only"}`);
      } else {
        out.error = error;
        log(`answer key run failed (${error}); tried again next bake`);
      }
    }
  }
  const candidates = secondCheckCandidates({ current, rows, nowIso, state });
  const room = Math.max(0, SECOND_CHECK_LIMITS.perDay - dayUse(state, today).checked);
  const todo = candidates.slice(0, room);
  if (!todo.length) { out.skipped = candidates.length ? "daily cap" : "nothing to check"; }
  for (let at = 0; at < todo.length; at += SECOND_CHECK_LIMITS.perCall) {
    if (spentToday() >= cap) { out.skipped = `event desk spend cap $${cap.toFixed(2)}`; break; }
    const part = todo.slice(at, at + SECOND_CHECK_LIMITS.perCall);
    try {
      const r = await checkBatch(part, { deps, model, names, on: today });
      out.usd += r.usd; out.calls++;
      addDayUse(state, today, { usd: r.usd, calls: 1, checked: r.verdicts.size });
      // A verdict from a model other than the one that passed the answer key
      // (the backup on a retry) is not kept (audit 2026-12-04): it could never
      // apply, and keeping it would stop the event being checked again.
      const keyModel = state.eval && state.eval.v === SECOND_CHECK_VERSION && state.eval.passed ? state.eval.model || null : null;
      for (const [i, v] of r.verdicts) {
        if (keyModel && v.model && v.model !== keyModel) { out.otherModel = (out.otherModel || 0) + 1; continue; }
        state.verdicts[part[i].key] = v;
        out.checked++;
        if (RANK[v.verdict] < RANK.high) { if (v.verified) out.lowered++; else out.unverified++; }
      }
    } catch (err) {
      out.usd += err?.usd || 0; out.calls++;
      addDayUse(state, today, { usd: err?.usd || 0, calls: 1 });
      out.error = String(err?.message || err).split("\n")[0].slice(0, 160);
      break;
    }
  }
  out.state = state;
  return out;
}

// The summary the review list and the MCP carry (no verdict text).
export function secondCheckSummary(state, env = process.env, today = null) {
  const g = secondCheckGate(state, env);
  const ev = state?.eval && state.eval.v === SECOND_CHECK_VERSION ? state.eval : null;
  return {
    v: SECOND_CHECK_VERSION, mode: g.mode, applies: g.apply,
    answerKey: ev ? { at: ev.at, n: ev.n, correct: ev.correct, score: ev.score, highsLowered: ev.highsLowered, passed: !!ev.passed } : null,
    ...(today ? { today: dayUse(state, today) } : {}),
    verdicts: Object.keys(state?.verdicts || {}).length,
  };
}
