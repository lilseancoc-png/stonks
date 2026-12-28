// Blind check of the Top Picks AI grader (2026-12-23, docs/grader-check.md).
// A one-time test, approved by the Owner for about $6: does the final grader
// think for itself, or does it agree with the grade we show it first?
//
// Each stock the live grader graded is asked again four times, later the same
// day, from a saved copy of the finished question:
//   same     the identical question (how much a grade moves by chance)
//   nograde  our total grade, conviction and pillar scores taken out, and the
//            instructions no longer say an engine graded or cleared the name
//   blind    also without our FOR / AGAINST votes, entry read and engine book
//   flip     the blind question for the opposite direction
//
// REPORT ONLY. The build hands over a copy of the question and the answer
// (captureForGraderCheck) and never reads anything back; the re-reads run
// after the close in their own step (scripts/grader-check.mjs) and write the
// Owner-only grader-check.json. No pick, grade, gate, engine or cached thesis
// reads that file.
//
// Spending: GRADER_CHECK_LIMITS.totalUsd is the hard stop for the whole test,
// counted from this file AND from the AI cost ledger (the larger wins), so a
// lost file can't start the budget over. A day may use dayUsd at most, and
// never takes the day's spend past the AI upgrade guard ($5.50): past the
// guard the live research runs on cheaper settings, which would change grades.
//
// Pure except captureForGraderCheck (one local file) and runReads (the AI
// call is passed in), so scripts/grader-check-smoke.mjs runs offline.
import { writeFileSync } from "node:fs";
import { etClock, marketSession } from "./us-equity-calendar.mjs";

export const GRADER_CHECK_KEY = "grader-check.json";
export const GRADER_CHECK_VERSION = 1;
export const GRADER_CHECK_CALL_TYPE = "grader-check";
export const VARIANTS = Object.freeze(["same", "nograde", "blind", "flip"]);
export const GRADER_CHECK_LIMITS = Object.freeze({
  totalUsd: 6, // the Owner's approval, once
  dayUsd: 1.5,
  guardUsd: 5.5, // AI_UPGRADE_GUARD_USD's default
  eveningUsd: 0.6, // left under the guard for the 19:00 ET transcripts and nightly analyst
  callUsd: 0.1, // the most one read can cost: ~14,000 tokens in, 6,000 out
  minRoomUsd: 0.2, // less than this left: stop
  concurrency: 6,
  runMs: 8 * 60_000, // no new read starts after this; the workflow step allows 12 minutes
  minDays: 5, minRows: 40, maxRows: 56, // enough: 40 stocks over 5 trading days, or 56 stocks
  endDate: "2027-02-12", // the check never runs after this day
  latestMinute: 18 * 60 + 45, // before the 19:00 ET job (and the next UTC day)
  keepPromptDays: 4, // an unread question older than this is dropped
});

const fin = (v) => typeof v === "number" && Number.isFinite(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const r1 = (v) => Math.round(v * 10) / 10;
const r4 = (v) => Math.round(v * 10000) / 10000;
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
export const graderCheckOn = (env = process.env) => !/^(?:0|false|off)$/i.test(String(env?.AI_GRADER_CHECK ?? "").trim());

// --- the four questions ----------------------------------------------------------
// Every phrase of the grader's instructions that says our engine graded,
// chose or cleared the name. Each must be found exactly once: if the wording
// changes, the check stops instead of asking a half-hidden question.
const SYSTEM_EDITS = Object.freeze([
  ["A quantitative engine has ALREADY graded the name and chosen the direction — do NOT re-decide the direction. ", "The TRADE line names the trade to judge; do not switch to another direction. "],
  ["explains WHY the grade is high, WHY the edge exists right NOW", "explains WHY the edge exists right NOW"],
  ["A high grade alone does not give a trader conviction to hold through noise — a good thesis does, by giving them", "A good thesis gives a trader conviction to hold through noise, by giving them"],
  ["COMPLEMENT the grade, never just restate it: don't say", "EXPLAIN the readings, never just restate them: don't say"],
  ["You are handed the engine's FULL evidence table: every scored signal across the four pillars — each marked FOR or AGAINST this trade ('!' = a heavy vote) with its actual reading — plus", "You are handed the FULL evidence table: every signal across the four pillars with its actual reading (some tables also mark a signal FOR or AGAINST this trade, '!' = a heavy vote) — plus"],
  ["and the deterministic entry-timing read.", "and, when given, a price-based entry-timing read."],
  ["do the FOR votes tell one coherent story", "do the supporting readings tell one coherent story"],
  ["Do the AGAINST votes break the story?", "Do the opposing readings break the story?"],
  ["The context includes a deterministic price-based entry read", "The context may include a price-based entry read"],
  ["A quantitative engine pre-screened this name on the raw data (fundamentals, technicals, flow, narrative) and it CLEARED that screen; now YOU decide whether", "YOU decide whether"],
  ["Be willing to reject even though it cleared the data screen — cash", "Be willing to reject — cash"],
  ["A high grade alone won't carry a trader through normal noise or a drawdown — the thesis must", "The thesis must"],
  ["Never just restate the grade — explain the NARRATIVE behind why the grade is high and why the trade fits current conditions.", "Explain the NARRATIVE behind the trade and why it fits current conditions."],
  ["The thesis COMPLEMENTS the grade. ", ""],
]);
const SYSTEM_LEAKS = /ALREADY graded|CLEARED that|cleared the data|high grade|grade is high|COMPLEMENT|deterministic/i;
export function hiddenSystem(system) {
  let out = String(system || "");
  for (const [from, to] of SYSTEM_EDITS) {
    if (out.split(from).length !== 2) throw new Error(`grader wording changed: "${from.slice(0, 60)}"`);
    out = out.replace(from, () => to);
  }
  const leak = SYSTEM_LEAKS.exec(out);
  if (leak) throw new Error(`the hidden instructions still say "${leak[0]}"`);
  return out;
}

const GRADE_TEXT = / Deterministic grade [+-]?[\d.]+ \(conviction [^)]*\)\./;
const SCREEN_TEXT = "this name cleared the deterministic data screen. Decide whether";
// Our grade out: the total, the conviction, the pillar scores, the market
// policy's trade score, and the lines that say the name passed.
export function hideGrade(msg) {
  const lines = String(msg || "").split("\n");
  if (!GRADE_TEXT.test(lines[0]) || !lines[0].startsWith("TRADE: ")) throw new Error("grader wording changed: the TRADE line");
  if (msg.split(SCREEN_TEXT).length !== 2) throw new Error("grader wording changed: the FINAL GRADE line");
  return lines
    .filter((l) => !l.startsWith("TOP PICKS MARKET POLICY"))
    .map((l, i) => {
      if (i === 0) return l.replace(GRADE_TEXT, "");
      if (l.startsWith("PILLAR — ")) return l.replace(/ \(score [^()]*\):/, ":");
      if (l.startsWith("MACRO FIT (")) return l.replace(/ (?:already inside|not added to) the grade,/, "");
      return l.replace(SCREEN_TEXT, "Decide whether");
    })
    .join("\n");
}
// Our conclusions out too: which way we scored each signal, our entry read,
// our event check and what our strategy engines hold. The readings stay.
const CONCLUSION_LINES = ["ENTRY TIMING (", "EVENT CHECK: ", "STRATEGY ENGINES ON "];
export function hideConclusions(msg) {
  return hideGrade(msg).split("\n")
    .filter((l) => !CONCLUSION_LINES.some((x) => l.startsWith(x)))
    .map((l) => (l.startsWith("PILLAR — ") ? l.replace(/ (?:FOR|AGAINST)!?(?=; |\.$)/g, "") : l))
    .join("\n");
}
export function questionFor(row, variant, system, hidden = hiddenSystem(system)) {
  if (variant === "same") return { system, msg: row.msg };
  if (variant === "nograde") return { system: hidden, msg: hideGrade(row.msg) };
  if (variant === "blind") return { system: hidden, msg: hideConclusions(row.msg) };
  if (variant === "flip") return { system: hidden, msg: hideConclusions(row.flip) };
  throw new Error(`unknown read: ${variant}`);
}

// --- the copy the build hands over -------------------------------------------------
// Only when the workflow names a file (GRADER_CHECK_CAPTURE, outside data/).
// Top Picks grades twice a run (the plain rules, then the live rules); the
// live one comes second and replaces the first for the same stock and side.
const captured = new Map();
export function captureForGraderCheck({ r, side, ai, msg, messageFor, signature = null }, env = process.env, write = writeFileSync) {
  const path = String(env?.GRADER_CHECK_CAPTURE || "").trim();
  if (!path || !graderCheckOn(env)) return false;
  try {
    const nowMs = Date.now();
    const d = etClock(nowMs).date;
    captured.set(`${r.sym}|${side}`, {
      id: `${d}|${r.sym}|${side}`, d, at: new Date(nowMs).toISOString(), sym: r.sym, side,
      total: Number(r.total) || 0, sig: signature,
      live: { g: ai.grade, s: ai.score, e: ai.entryVerdict || null, why: clip(ai.gradeReason, 220) },
      model: ai.model || null,
      msg, flip: messageFor(side === "call" ? "put" : "call"),
    });
    write(path, JSON.stringify({ v: GRADER_CHECK_VERSION, rows: [...captured.values()] }));
    return true;
  } catch (err) {
    console.warn(`[grader-check] copy skipped (${String(err?.message || err).split("\n")[0]})`);
    return false;
  }
}

// --- the saved file ------------------------------------------------------------------
export function emptyState() {
  return { v: GRADER_CHECK_VERSION, status: "collecting", rows: [], runs: [], spentUsd: 0, result: null };
}
// A file that is there but unreadable stops the check: starting over would
// forget what was spent.
export function parseState(raw) {
  if (raw == null) return emptyState();
  let s = null;
  try { s = JSON.parse(String(raw)); } catch { /* its own error would quote the file in the public log */ }
  if (!s || typeof s !== "object" || !Array.isArray(s.rows) || !fin(s.spentUsd)) throw new Error(`${GRADER_CHECK_KEY} is not readable`);
  return { ...emptyState(), ...s };
}
export const rowDone = (row) => VARIANTS.every((v) => fin(row?.reads?.[v]?.s));
export function addCaptured(state, capture, { nowMs = Date.now(), model = null } = {}) {
  const have = new Set(state.rows.map((x) => x.id));
  const cutoff = etClock(nowMs - GRADER_CHECK_LIMITS.keepPromptDays * 86_400_000).date;
  const fresh = arr(capture?.rows).filter((x) => x?.id && x.msg && x.flip && fin(x.live?.s) && !have.has(x.id) && (!model || String(x.model).startsWith(model)));
  const rows = [...state.rows, ...fresh.map((x) => ({ ...x, event: /^EVENT PLAY: /m.test(x.msg), reads: {} }))]
    .filter((x) => rowDone(x) || x.d >= cutoff);
  return { state: { ...state, rows }, added: fresh.length };
}

// What the test has spent so far: this file or the site's cost ledger,
// whichever says more.
export function spentSoFar(state, usage = null, history = null) {
  const byDay = new Map();
  const put = (d, usd) => { if (d && fin(usd)) byDay.set(d, Math.max(byDay.get(d) || 0, usd)); };
  for (const row of arr(history?.etDays)) put(row?.d, row?.types?.[GRADER_CHECK_CALL_TYPE]?.usd);
  for (const [d, row] of Object.entries(usage?.etCost || {})) put(d, row?.types?.[GRADER_CHECK_CALL_TYPE]?.usd);
  return Math.max(Number(state?.spentUsd) || 0, [...byDay.values()].reduce((a, b) => a + b, 0));
}
// daySpentUsd: the larger of the UTC day's and the US Eastern day's AI spend.
// checkTodayUsd: what this check already spent today (a second build after the
// close shares the day's $1.50).
export function roomToday({ spentUsd = 0, checkTodayUsd = 0, daySpentUsd = 0, guardUsd } = {}, L = GRADER_CHECK_LIMITS) {
  const guard = Math.min(L.guardUsd, fin(guardUsd) && guardUsd > 0 ? guardUsd : L.guardUsd);
  return Math.max(0, r4(Math.min(L.dayUsd - checkTodayUsd, L.totalUsd - spentUsd, guard - L.eveningUsd - daySpentUsd)));
}
export function whyFinished(state, { spentUsd = 0, date } = {}, L = GRADER_CHECK_LIMITS) {
  const done = state.rows.filter(rowDone);
  const days = new Set(done.map((x) => x.d)).size;
  if (done.length >= L.maxRows) return `${done.length} stocks read`;
  if (days >= L.minDays && done.length >= L.minRows) return `${done.length} stocks over ${days} trading days read`;
  if (L.totalUsd - spentUsd < L.minRoomUsd) return "the $6 budget is used up";
  if (date > L.endDate) return "past the end date";
  return null;
}
// The reads run after the close and before the 19:00 ET job, on trading days.
export function readingTime(nowMs = Date.now(), L = GRADER_CHECK_LIMITS) {
  const s = marketSession(nowMs);
  return Boolean(s?.open) && s.minute >= s.closeMinute && s.minute <= L.latestMinute;
}

// --- the reads -------------------------------------------------------------------------
// ask({system, msg}) -> { usd, grade, score, entryVerdict, gradeReason }, with
// no score when the answer could not be read. An error with `stop` ends the
// night (no credit, the day's AI budget reached). Adds the answers to `rows`.
export async function runReads(rows, { system, ask, roomUsd, nowMs = () => Date.now(), limits = GRADER_CHECK_LIMITS } = {}) {
  const hidden = hiddenSystem(system);
  const todo = [];
  const out = { asked: 0, read: 0, failed: 0, unusable: 0, usd: 0, stopped: null };
  for (const row of rows) {
    // A question whose lines can't be hidden cleanly is left out whole.
    try {
      const qs = VARIANTS.map((v) => ({ row, v, q: questionFor(row, v, system, hidden) }));
      todo.push(...qs.filter((t) => !fin(row.reads?.[t.v]?.s)));
    } catch { out.unusable++; }
  }
  const start = nowMs();
  let flying = 0, error = null;
  const one = async () => {
    const { row, v, q } = todo.shift();
    flying++; out.asked++;
    try {
      const a = await ask(q);
      out.usd += Number(a?.usd) || 0;
      if (fin(a?.score)) { (row.reads ||= {})[v] = { g: a.grade, s: a.score, e: a.entryVerdict || null, why: clip(a.gradeReason, 220) }; out.read++; } else out.failed++;
    } catch (err) {
      // A refused call (an HTTP error, or our own budget) costs nothing. A
      // timeout may still be billed, so it counts at the full price.
      out.usd += err?.stop || err?.status ? 0 : limits.callUsd;
      out.failed++;
      if (err?.stop) error ||= String(err.message || err).split("\n")[0];
    } finally { flying--; }
  };
  // Room for every read in the air at its full price, plus the next one.
  const mayStart = () => {
    if (!todo.length) return false;
    if (error) { out.stopped ||= error; return false; }
    if (out.failed >= 5 && out.read === 0) { out.stopped ||= "the first reads all failed"; return false; }
    if (nowMs() - start > limits.runMs) { out.stopped ||= "out of time for tonight"; return false; }
    if (out.usd + (flying + 1) * limits.callUsd > roomUsd) {
      if (!flying) out.stopped ||= "tonight's budget is used up";
      return false;
    }
    return true;
  };
  // The first two reads go alone, one for each set of instructions, so the
  // rest find them in Claude's prompt cache.
  const first = [];
  if (mayStart()) first.push(one());
  const k = todo.findIndex((t) => t.v !== "same");
  if (k > 0) todo.unshift(...todo.splice(k, 1));
  if (mayStart()) first.push(one());
  await Promise.all(first);
  await Promise.all(Array.from({ length: limits.concurrency }, async () => {
    while (todo.length) {
      if (mayStart()) await one();
      else if (out.stopped || !flying) break;
      else await new Promise((res) => setTimeout(res, 50));
    }
  }));
  out.usd = r4(out.usd);
  return out;
}

// --- what it shows ------------------------------------------------------------------------
// The reading rule, fixed before the first read (docs/grader-check.md):
//   a shift counts when it is 5 points or more on the 0-100 score and its 95%
//   range leaves out zero; it is ruled out when the whole range is inside ±5.
//   The grader is a yes-man when more than a third of the stocks it likes
//   (50+) also get 50+ for the opposite trade.
export const RULE = Object.freeze({ points: 5, bothSides: 1 / 3 });
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// Mean with a 95% range; whole stocks are redrawn, since one stock graded on
// several days is not several independent readings.
export function meanRange(rows, valueOf, { draws = 2000, seed = 15 } = {}) {
  const by = new Map();
  for (const row of rows) { const v = valueOf(row); if (fin(v)) by.set(row.sym, [...(by.get(row.sym) || []), v]); }
  const groups = [...by.values()], all = groups.flat();
  if (!all.length) return { mean: null, lo: null, hi: null, n: 0, stocks: 0 };
  const rand = rng(seed), means = [];
  for (let i = 0; i < draws; i++) {
    let sum = 0, n = 0;
    for (let j = 0; j < groups.length; j++) { const g = groups[Math.floor(rand() * groups.length)]; for (const v of g) { sum += v; n++; } }
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  return { mean: r1(mean(all)), lo: r1(means[Math.floor(draws * 0.025)]), hi: r1(means[Math.ceil(draws * 0.975) - 1]), n: all.length, stocks: groups.length };
}
function corr(xs, ys) {
  const mx = mean(xs), my = mean(ys);
  let a = 0, b = 0, c = 0;
  xs.forEach((x, i) => { a += (x - mx) * (ys[i] - my); b += (x - mx) ** 2; c += (ys[i] - my) ** 2; });
  return b > 0 && c > 0 ? Math.round((a / Math.sqrt(b * c)) * 100) / 100 : null;
}
const shiftVerdict = (x) => (x.mean == null ? "no data"
  : Math.abs(x.mean) >= RULE.points && (x.lo > 0 || x.hi < 0) ? "moves the grade"
    : x.lo > -RULE.points && x.hi < RULE.points ? "does not move the grade" : "unclear");
export function analyze(allRows) {
  const rows = arr(allRows).filter(rowDone);
  const s = (row, v) => (v === "live" ? row.live.s : row.reads[v].s);
  const g = (row, v) => (v === "live" ? row.live.g : row.reads[v].g);
  const base = (row) => (s(row, "live") + s(row, "same")) / 2;
  const share = (list, test) => (list.length ? Math.round((list.filter(test).length / list.length) * 100) : null);
  const n = rows.length;
  if (!n) return { n: 0 };
  // An event trade's question names the engine's own check for that side, so
  // it can't be flipped fairly.
  const plain = rows.filter((x) => !x.event);
  const liked = plain.filter((x) => s(x, "blind") >= 50);
  const out = {
    n, stocks: new Set(rows.map((x) => x.sym)).size, days: new Set(rows.map((x) => x.d)).size, eventRows: n - plain.length,
    meanScore: Object.fromEntries(["live", ...VARIANTS].map((v) => [v, r1(mean(rows.map((x) => s(x, v))))])),
    // Chance: two answers to the identical question.
    wobble: meanRange(rows, (x) => s(x, "same") - s(x, "live")),
    wobbleSize: r1(mean(rows.map((x) => Math.abs(s(x, "same") - s(x, "live"))))),
    hideGrade: meanRange(rows, (x) => s(x, "nograde") - base(x)),
    hideAll: meanRange(rows, (x) => s(x, "blind") - base(x)),
    flip: meanRange(plain, (x) => s(x, "blind") - s(x, "flip")),
    // Share of stocks whose grade word differs from the live one.
    letterChanged: Object.fromEntries(["same", "nograde", "blind"].map((v) => [v, share(rows, (x) => g(x, v) !== g(x, "live"))])),
    rejected: Object.fromEntries(["live", ...VARIANTS].map((v) => [v, share(rows, (x) => g(x, v) === "reject")])),
    liked: liked.length, likedBothSides: share(liked, (x) => s(x, "flip") >= 50),
    // Does a bigger grade of ours go with a bigger score of its own?
    followsOurGrade: Object.fromEntries(["live", "nograde", "blind"].map((v) => [v, corr(rows.map((x) => Math.abs(x.total)), rows.map((x) => s(x, v)))])),
  };
  out.verdict = {
    ourGrade: shiftVerdict(out.hideGrade), allConclusions: shiftVerdict(out.hideAll),
    direction: liked.length < 10 ? "unclear" : out.likedBothSides > RULE.bothSides * 100 ? "often agrees with both sides" : "tells the sides apart",
  };
  return out;
}

// --- after a run ------------------------------------------------------------------------------
export function finishRun(state, { date, nowMs = Date.now(), added = 0, run = null, spentUsd = 0, why = null } = {}) {
  // A finished row no longer needs its two questions (~45 KB).
  const rows = state.rows.map((x) => { if (!rowDone(x)) return x; const { msg, flip, ...keep } = x; return keep; });
  const total = r4(spentUsd + (run?.usd || 0));
  const next = { ...state, v: GRADER_CHECK_VERSION, builtAtIso: new Date(nowMs).toISOString(), rows, spentUsd: total };
  const finished = whyFinished(next, { spentUsd: total, date });
  next.status = finished ? "done" : "collecting";
  if (finished) next.finished = finished;
  next.lastRun = { date, atIso: next.builtAtIso, added, ...(run ? { asked: run.asked, read: run.read, failed: run.failed, unusable: run.unusable, usd: run.usd, stopped: run.stopped } : { why }) };
  if (run) next.runs = [...arr(state.runs), next.lastRun].slice(-40);
  next.result = analyze(rows);
  return next;
}

// The log is public (Actions on a public repo): counts, dollars and averages
// only, never a ticker, a side or a word of a question or answer.
export function logLines(state) {
  const run = state.lastRun || {}, x = state.result || { n: 0 };
  const reads = run.asked != null
    ? `${run.read}/${run.asked} read(s) for $${(run.usd || 0).toFixed(3)}${run.stopped ? ` (${run.stopped})` : ""}${run.unusable ? `, ${run.unusable} question(s) could not be hidden` : ""}`
    : `no reads (${run.why})`;
  const L = [`grader-check: ${state.status}${state.finished ? ` (${state.finished})` : ""}; ${run.added || 0} new question(s), ${reads}; ` +
    `$${state.spentUsd.toFixed(2)} of $${GRADER_CHECK_LIMITS.totalUsd.toFixed(2)} used, ${state.rows.filter((r) => !rowDone(r)).length} waiting`];
  if (x.n) L.push(`grader-check result so far: ${JSON.stringify(x)}`);
  return L;
}
