// Nightly AI analyst (2026-12-22, docs/nightly-analyst.md).
//
// Once each trading evening (the 19:00 ET transcripts job in daily.yml,
// scripts/nightly-analyst.mjs) the day's records go into one JSON "day pack":
// the strategy engines' track record, the Top Picks record, the Unified
// Signal forward record, the Webull paper mirror's fills, the data health
// checks and the AI spend. The pack is uploaded to Anthropic's Files API and
// one Sonnet run with the code execution tool reads it, computes its numbers
// with Python and writes a short private note: 3-5 findings and 3-5 charts
// (series it computed, drawn by the Owner page). Report only: nothing reads
// the note into a pick, a grade, a gate, an engine or a record.
//
// Cost: one run a night with its own cap (AI_ANALYST_MAX_USD, default $0.50)
// checked before every request, inside the site's daily AI budget
// (acquireAiSlot in build.mjs). Kill switch: Owner Settings
// AI_NIGHTLY_ANALYST. Public logs print counts and states only.
//
// Pure except runAnalyst, which takes fetchImpl so the smoke test can mock
// the API (scripts/nightly-analyst-smoke.mjs).
import { etClock, sessionForDate } from "./us-equity-calendar.mjs";
import { ledgerToTestTrades } from "./webull-mirror.mjs";
import { tradeUsd } from "./engines/record.mjs";
import { positionUsd } from "./engines/contracts.mjs";
import { NOT_COUNTED, isSharesTrade } from "./engines/config.mjs";

export const ANALYST_KEY = "nightly-analyst.json";
export const ANALYST_VERSION = 1;
export const ANALYST_CALL_TYPE = "nightly-analyst";
export const ANALYST_MODEL = "claude-sonnet-5-5";
// Haiku is allowed as a cheaper stand-in through AI_ANALYST_MODEL; nothing else.
const ANALYST_MODELS = Object.freeze(["claude-sonnet-5-5", "claude-haiku-5-5"]);
export const ANALYST_DEFAULT_MAX_USD = 0.5;
export const ANALYST_MIN_ROOM_USD = 0.1; // less than this left in the day's budget: skip the night
export const ANALYST_LIMITS = Object.freeze({
  windowDays: 30, // closed trades, Webull trades and AI spend looked at
  signalDays: 45, // Unified Signal rows (10-session returns need ~2 weeks to fill in)
  engineOpen: 300, engineClosed: 500, picksClosed: 200, webull: 400, signalRows: 6000,
  maxTurns: 4, // requests per run: the first plus up to three pause_turn continuations
  maxTokens: 24000, // thinking, code and the note together
  idleMs: 180_000, // the answer is streamed; this long with no data = a dead connection
  runMs: 15 * 60_000, // the whole run, inside the workflow step's 18 minutes
  retryMs: 30_000, // one wait before the run's single retry of a busy API
  fileTtlSec: 3600, // the uploaded pack expires by itself (the API's shortest), well after the longest run
  keepNotes: 14, keepRuns: 40,
  eveningMinute: 17 * 60, // runs only after 17:00 ET (the 19:00 slot; never the 09:00 one)
});
const API = "https://api.anthropic.com";
const API_VERSION = "2026-10-21";
const PACK_FILE = "mingstreet-day-pack.json";

// --- settings (Owner Settings: AI & cost) ---------------------------------------
export function analystSettings(env = process.env) {
  const on = !/^(?:0|false|off)$/i.test(String(env?.AI_NIGHTLY_ANALYST ?? "").trim());
  const rawCap = String(env?.AI_ANALYST_MAX_USD ?? "").trim();
  const cap = Number(rawCap);
  const maxUsd = rawCap !== "" && Number.isFinite(cap) && cap >= 0 ? Math.min(cap, 5) : ANALYST_DEFAULT_MAX_USD;
  const wanted = String(env?.AI_ANALYST_MODEL ?? "").trim();
  const model = ANALYST_MODELS.includes(wanted) ? wanted : ANALYST_MODEL;
  const provider = String(env?.AI_PROVIDER ?? "").trim().toLowerCase() || "gemini";
  return { on, maxUsd, model, provider, hasKey: Boolean(String(env?.ANTHROPIC_API_KEY ?? "").trim()) };
}

// The night's cap inside the Owners' budget for the US Eastern day. The site's
// own daily caps count by UTC day, and in winter 19:00 ET is already the next
// UTC day, so the ET day's spend (ai-usage.json etCost) is checked here too:
// the run may use what is left of the day's budget and never more than its own
// cap. A budget of 0 means no daily limit, as in the build.
export function nightlyCap({ maxUsd, budgetUsd, usage, date } = {}) {
  const own = Math.max(0, Number(maxUsd) || 0);
  const budget = Number(budgetUsd) || 0;
  const spentUsd = Math.max(0, Number(usage?.etCost?.[date]?.usd) || 0);
  const capUsd = budget > 0 ? Math.min(own, Math.max(0, budget - spentUsd)) : own;
  return { capUsd: Math.round(capUsd * 100) / 100, spentUsd, budgetUsd: budget, ok: capUsd >= Math.min(own, ANALYST_MIN_ROOM_USD) && capUsd > 0 };
}

// --- when it runs -----------------------------------------------------------------
// One note per ET trading day, after 17:00 ET. `force` skips the time,
// trading-day and once-a-day checks (a manual rerun), never the switch,
// the key or the cap. `stampOff` = the analyst is off on an evening it would
// have run: the file is stamped as off, so the page says so and the Update
// Checker never calls an analyst nobody wants late.
export function analystDecision({ nowMs = Date.now(), prior = null, settings, force = false } = {}) {
  const clock = etClock(nowMs);
  const date = clock.date;
  const session = sessionForDate(date);
  const evening = Boolean(session?.open) && clock.minute >= ANALYST_LIMITS.eveningMinute;
  const off = (why) => ({ run: false, date, why, stampOff: evening && prior?.lastRun?.date !== date });
  if (!settings?.on) return off("switched off in Owner Settings");
  if (settings.provider !== "claude") return off("the AI provider is not Claude, and only Claude can run code");
  if (!settings.hasKey) return off("no Claude key");
  if (!(settings.maxUsd > 0)) return off("the spending cap is $0");
  if (force) return { run: true, date, why: "forced" };
  if (!session) return { run: false, date, why: "date outside the market calendar" };
  if (!session.open) return { run: false, date, why: "not a trading day" };
  if (clock.minute < ANALYST_LIMITS.eveningMinute) return { run: false, date, why: "before 17:00 ET" };
  if (latestNote(prior)?.date === date) return { run: false, date, why: "already wrote tonight's note" };
  return { run: true, date, why: "evening run" };
}

// --- the day pack -----------------------------------------------------------------
const r4 = (v) => Math.round(v * 10000) / 10000;
const fin = (v) => typeof v === "number" && Number.isFinite(v);
const SECRET_FIELD = /order|account|client|broker|token|secret|key$/i;
// An order or account number inside a sentence (a broker's error text kept in
// a trade's note). Option symbols such as NVDA270115C00150000 are not ids.
const ID_TEXT = /\b(?:ms[a-z]{0,6}[0-9a-f]{12,}|\d{10,}|(?![A-Z]{1,6}\d{6}[CP]\d{8}\b)(?=[A-Za-z]*\d)[A-Za-z0-9]{20,})\b/g;
// Scalars of one record, plus the scalars of a few named nested objects
// (`contract_structure`, `regime_cell`), so the pack keeps a stable flat
// shape whatever the record grows. Arrays and other objects are left out.
export function flatRecord(obj, nested = [], maxStr = 160) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  const put = (k, v) => {
    if (SECRET_FIELD.test(k)) return;
    if (fin(v)) out[k] = r4(v);
    else if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string" && v) out[k] = v.replace(ID_TEXT, "[id]").slice(0, maxStr);
  };
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    if (typeof v !== "object") put(k, v);
    else if (!Array.isArray(v) && nested.includes(k)) for (const [k2, v2] of Object.entries(v)) if (v2 != null && typeof v2 !== "object") put(`${k}_${k2}`, v2);
  }
  return out;
}
const day = (v) => String(v || "").slice(0, 10);
const daysBefore = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const arr = (v) => (Array.isArray(v) ? v : []);
const newestFirst = (rows, field) => rows.slice().sort((a, b) => String(b?.[field] || "").localeCompare(String(a?.[field] || "")));

// `holds` says in words what the trade bought. `side` is only the direction, and
// a stock trade's contract still carries optionType "call", so without it the
// note can call bought stock "call options".
export function holdsOf(t) {
  if (isSharesTrade(t)) return "stock";
  const type = t?.contract?.optionType || (t?.contract ? t?.side : null);
  return type === "call" || type === "put" ? `${type} option` : null;
}
function engineRow(t) {
  const row = flatRecord(t, ["contract", "regime", "size"]);
  const holds = holdsOf(t);
  if (holds) row.holds = holds;
  if (holds === "stock") delete row.contract_optionType;
  const usd = tradeUsd(t);
  if (fin(usd)) row.pnlUsd = Math.round(usd);
  const size = t?.contract ? positionUsd(t.contract) : null;
  if (fin(size)) row.sizeUsd = Math.round(size);
  row.counted = !NOT_COUNTED.has(t?.status) && t?.outcome !== "void";
  return row;
}
function statsOf(s) { return s && typeof s === "object" && !Array.isArray(s) ? flatRecord(s, [], 80) : null; }

// files: the parsed JSON of each input (null when missing). Returns the pack
// and the counts the public log and the note carry.
export function buildDayPack(files = {}, { nowMs = Date.now() } = {}) {
  const L = ANALYST_LIMITS;
  const date = etClock(nowMs).date;
  const since = daysBefore(date, L.windowDays);
  const sigSince = daysBefore(date, L.signalDays);
  const missing = [];
  const pack = { v: ANALYST_VERSION, date, builtAtIso: new Date(nowMs).toISOString(), windowDays: L.windowDays };

  const er = files.engines;
  if (er && typeof er === "object") {
    const open = arr(er.open).slice(0, L.engineOpen).map(engineRow);
    const closed = newestFirst(arr(er.closed).filter((t) => day(t?.exitDate) >= since), "exitDate").slice(0, L.engineClosed).map(engineRow);
    pack.engines = { builtAtIso: er.builtAtIso || null, open, closed, closedAllTime: arr(er.closed).length };
  } else missing.push("engines-record.json");

  const pa = files.picks;
  if (pa && typeof pa === "object") {
    const open = arr(pa.open).slice(0, 60).map((t) => flatRecord(t, ["contract"]));
    const closed = newestFirst(arr(pa.closed).filter((t) => day(t?.exitDate) >= since), "exitDate").slice(0, L.picksClosed).map((t) => flatRecord(t, ["contract"]));
    pack.topPicks = { builtAtIso: pa.builtAtIso || null, open, closed, stats: statsOf(pa.stats), allTimeStats: statsOf(pa.allTimeStats) };
  } else missing.push("picks-accuracy.json");

  const us = files.signals;
  if (us && Array.isArray(us.rows)) {
    const rows = us.rows.filter((r) => Array.isArray(r) && day(r[0]) >= sigSince).slice(-L.signalRows);
    pack.unifiedSignal = { columns: ["date", "symbol", "status", "direction", "grade", "price", "ret", "spy", "excess"], horizonSessions: 10, rows };
  } else missing.push("unified-signal-record.json");

  const wl = files.webull;
  if (wl && typeof wl === "object" && wl.trades && typeof wl.trades === "object") {
    let rows = [];
    try { rows = ledgerToTestTrades(wl); } catch { rows = []; }
    const keep = rows.filter((r) => r?.state === "open" || !r?.closeFillIso || day(r.closeFillIso) >= since || day(r.engineExitIso) >= since);
    const acc = wl.account && typeof wl.account === "object" ? wl.account : {};
    pack.webull = {
      lastRunIso: wl.lastRunIso || null,
      account: { nav: fin(acc.nav) ? Math.round(acc.nav) : null, engineNav: fin(acc.engineNav) ? Math.round(acc.engineNav) : null, asOf: acc.asOf || null },
      trades: keep.slice(0, L.webull).map((r) => flatRecord(r)),
    };
  } else missing.push("webull-paper-ledger.json");

  const sh = files.health;
  const feeds = sh?.engineFeeds || files.brief?.desk?.dataChecks || null;
  if (sh && Array.isArray(sh.sources)) {
    pack.health = {
      builtAtIso: sh.builtAtIso || null,
      sources: sh.sources.slice(0, 120).map((s) => flatRecord(s, [], 200)),
      engineFeeds: feeds && Array.isArray(feeds.feeds) ? feeds.feeds.slice(0, 40).map((f) => flatRecord(f, [], 200)) : null,
    };
  } else missing.push("source-health.json");

  const ch = files.costs;
  if (ch && Array.isArray(ch.etDays)) {
    const days = ch.etDays.filter((d) => d?.d >= since).map((d) => ({
      d: d.d, usd: fin(d.usd) ? r4(d.usd) : null, calls: d.calls ?? null,
      byJob: Object.fromEntries(Object.entries(d.types || {}).map(([k, v]) => [k, fin(v?.usd) ? r4(v.usd) : null])),
    }));
    const today = files.usage?.etCost?.[date];
    if (today && !days.some((d) => d.d === date)) days.push({ d: date, usd: fin(today.usd) ? r4(today.usd) : null, calls: today.calls ?? null, byJob: Object.fromEntries(Object.entries(today.types || {}).map(([k, v]) => [k, fin(v?.usd) ? r4(v.usd) : null])) });
    const budget = Number(ch.config?.budgetPerTradingDay);
    pack.aiSpend = { budgetPerTradingDayUsd: Number.isFinite(budget) && budget > 0 ? budget : 6, days };
  } else missing.push("ai-cost-history.json");

  const eod = files.heatmap?.eodSummary;
  if (eod && typeof eod === "object") pack.market = flatRecord(eod, [], 300);

  pack.missing = missing;
  const counts = {
    engineOpen: pack.engines?.open.length ?? 0, engineClosed: pack.engines?.closed.length ?? 0,
    picksOpen: pack.topPicks?.open.length ?? 0, picksClosed: pack.topPicks?.closed.length ?? 0,
    signalRows: pack.unifiedSignal?.rows.length ?? 0, webullTrades: pack.webull?.trades.length ?? 0,
    sources: pack.health?.sources.length ?? 0, spendDays: pack.aiSpend?.days.length ?? 0, missing: missing.length,
  };
  return { pack, counts };
}

// The fields of each list, so the prompt can describe the file without
// sending its rows (the rows stay in the container, not in the prompt).
export function packShape(pack) {
  const lines = [];
  const fields = (rows) => { const s = new Set(); for (const r of rows.slice(0, 200)) if (r && typeof r === "object" && !Array.isArray(r)) for (const k of Object.keys(r)) s.add(k); return [...s].slice(0, 80); };
  const walk = (v, path) => {
    if (Array.isArray(v)) {
      const objs = v.filter((x) => x && typeof x === "object" && !Array.isArray(x));
      lines.push(`${path}: ${v.length} ${objs.length ? "rows; fields: " + fields(objs).join(", ") : "items"}`);
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) if (x && typeof x === "object") walk(x, path ? `${path}.${k}` : k);
    }
  };
  walk(pack, "");
  return lines.join("\n");
}

// --- the prompt ---------------------------------------------------------------------
export const ANALYST_SYSTEM = `You are the nightly analyst for Mingstreet, a private markets research site run by two owners. Each trading evening you read one JSON file of the day's records and write a short private note for the owners. Your note is a report: it never changes a trade, and you give no instruction to buy or sell anything.

The file is ${PACK_FILE}, uploaded into your container (if it is not in the working directory, find it with: find / -name ${PACK_FILE} 2>/dev/null | head -1). Load it with Python and compute every number you state from it. Never guess or round loosely; if the file cannot answer a question, say so.

What the file holds:
- date: today's trading date (US Eastern). windowDays: how far back the closed-trade lists go.
- engines: the strategy engines' paper track record. open: every open trade. closed: trades closed in the window, newest first. Fields: engine, setup, symbol, side (direction only: call = a bet the stock rises, put = a bet it falls), holds (what was bought: stock, call option or put option), entryDate, exitDate, status (why it closed), outcome (win, loss, void), optionPnlPct (percent on the option or the shares), pnlUsd (dollars at the trade's size), sizeUsd, counted (false = not counted in the record, such as a void or never-filled trade). Tags are short engine names (REV reversion, MAC macro, TEC technicals, FUN fundamentals, FLO flow, ERN earnings, DWN downside, TRD trend, MOM momentum, ROT rotation).
- topPicks: the flagship Top Picks record, scored as a percent per contract. open, closed (the window), stats (the current record), allTimeStats.
- unifiedSignal: the Unified Signal forward record. columns names each row's values; ret is the stock's return over the 10 sessions after the row's date, spy is SPY's over the same sessions, excess = ret - spy; null means not known yet.
- webull: the Webull paper account that copies the trades. account.nav is the account value. trades: each trade's paper fill against the engine's modeled price: fillOutcome (filled, partial, missed), entryDiffPct and exitDiffPct (fill against the model, percent), enginePnlPct and paperPnlPct, state, instrument (stock or option; side is direction only here too).
- health: data source health (state ok, warn, partial, review, fail) and the engines' feed checks.
- aiSpend: estimated AI spend per US Eastern day with the split by job. The owners' budget is budgetPerTradingDayUsd per trading day.
- market: today's numbers-only closing line, when present. missing: input files that were not there tonight.

What to write: 3 to 5 findings the owners should know tonight, most important first. Good findings are specific and backed by numbers: an engine or setup losing money in a pattern (same setup, side, stock or market), paper fills drifting from the record or orders missing, a signal that stopped working, a broken or stale data source and what it feeds, AI spend running hot. Compare today and this week with the whole window. Say what it means in plain words and what to look at next. Mark each finding act (needs a look soon), watch (keep an eye on it) or info.

Then 3 to 5 charts that back the findings: small sets of series you computed. Line charts use dates (YYYY-MM-DD) as x, up to 3 series and 30 points each; bar charts use category names as x, one series, up to 15 bars.

Say what was bought from holds or instrument, never from side: a side "call" trade that holds stock is a stock purchase, not a call option. Do not mix stock and option trades in one average without saying so.

Style: plain English, short sentences, a short gloss for any trading term, no markdown inside the JSON strings. Work quickly: about 8 code runs at most.

End your reply with exactly one JSON object in a \`\`\`json fenced block, in this shape:
{"headline": "one sentence, at most 140 characters", "summary": "2 to 4 sentences", "findings": [{"title": "at most 90 characters", "detail": "2 to 4 sentences with the numbers", "severity": "act|watch|info", "area": "engines|top-picks|signals|webull|data|ai-spend|other"}], "charts": [{"id": "short-id", "title": "...", "kind": "line|bar", "unit": "usd|pct|count|other", "note": "one sentence", "series": [{"name": "...", "points": [["2026-12-01", 12.5]]}]}]}
Round numbers to 2 decimals.`;

export function analystUserText(pack, shape = packShape(pack)) {
  return `Tonight's day pack (${PACK_FILE}) is attached, for ${pack.date}. Its lists and fields:\n${shape}\n${pack.missing?.length ? `Missing tonight: ${pack.missing.join(", ")}.\n` : ""}Write tonight's note.`;
}

// --- reading the answer ------------------------------------------------------------
const SEVERITIES = ["act", "watch", "info"];
const AREAS = ["engines", "top-picks", "signals", "webull", "data", "ai-spend", "other"];
const UNITS = ["usd", "pct", "count", "other"];
const clip = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
export function parseNote(text) {
  const s = String(text || "");
  const blocks = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]).reverse();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a >= 0 && b > a) blocks.push(s.slice(a, b + 1));
  for (const body of blocks) {
    try { const v = JSON.parse(body); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch { /* next */ }
  }
  return null;
}
function cleanChart(c) {
  if (!c || typeof c !== "object") return null;
  const kind = c.kind === "bar" ? "bar" : c.kind === "line" ? "line" : null;
  const title = clip(c.title, 120);
  if (!kind || !title) return null;
  const maxSeries = kind === "bar" ? 1 : 4, maxPts = kind === "bar" ? 20 : 120;
  const series = arr(c.series).slice(0, maxSeries).map((sr) => {
    const points = arr(sr?.points).map((p) => (Array.isArray(p) && p.length >= 2 && p[1] != null && p[1] !== "" ? [clip(String(p[0] ?? ""), 32), Number(p[1])] : null))
      .filter((p) => p && p[0] && Number.isFinite(p[1])).slice(0, maxPts).map(([x, y]) => [x, Math.round(y * 100) / 100]);
    return { name: clip(sr?.name, 60) || "Series", points };
  }).filter((sr) => sr.points.length >= (kind === "bar" ? 1 : 2));
  if (!series.length) return null;
  return {
    id: clip(String(c.id ?? ""), 40).replace(/[^a-z0-9-]/gi, "").toLowerCase() || "chart",
    title, kind, unit: UNITS.includes(c.unit) ? c.unit : "other", note: clip(c.note, 300), series,
  };
}
export function cleanNote(raw) {
  if (!raw || typeof raw !== "object") return null;
  const headline = clip(raw.headline, 200);
  const findings = arr(raw.findings).slice(0, 6).map((f) => ({
    title: clip(f?.title, 140), detail: clip(f?.detail, 900),
    severity: SEVERITIES.includes(f?.severity) ? f.severity : "info", area: AREAS.includes(f?.area) ? f.area : "other",
  })).filter((f) => f.title && f.detail);
  if (!headline || !findings.length) return null;
  return { headline, summary: clip(raw.summary, 1200), findings, charts: arr(raw.charts).slice(0, 5).map(cleanChart).filter(Boolean) };
}

// --- the run ------------------------------------------------------------------------
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
function headersOf(apiKey, workspaceId) {
  return { "anthropic-version": API_VERSION, authorization: "Bearer " + apiKey, ...(workspaceId ? { "anthropic-workspace-id": workspaceId } : {}) };
}
async function httpError(what, response) {
  const detail = await response.json().catch(() => ({}));
  const type = detail?.error?.type || "request_error";
  const accountLimit = response.status === 402 || type === "billing_error" || /credit balance|spend(?:ing)? limit/i.test(String(detail?.error?.message || ""));
  const err = new Error(`Claude ${what} HTTP ${response.status} (${type}${accountLimit ? ", account limit" : ""})`);
  err.status = response.status;
  err.accountLimit = accountLimit;
  err.retryable = !accountLimit && (response.status === 429 || response.status >= 500);
  return err;
}
function finalText(message) {
  const content = arr(message?.content);
  let last = -1;
  content.forEach((b, i) => { if (b && /tool_result$/.test(b.type || "")) last = i; });
  return content.slice(last + 1).filter((b) => b?.type === "text").map((b) => b.text || "").join("\n");
}
const codeRuns = (message) => arr(message?.content).filter((b) => b?.type === "server_tool_use").length;
// Files Claude's own code left in its output folder. The API saves each one to
// our Files storage with no expiry and lists it in that command's result.
export const madeFileIds = (message) => arr(message?.content)
  .filter((b) => /tool_result$/.test(b?.type || ""))
  .flatMap((b) => arr(b.content?.content).map((f) => f?.file_id))
  .filter((id) => typeof id === "string" && id);

// One streamed Messages answer, rebuilt into the message a plain request would
// return (a run takes minutes, longer than one plain request may stay open).
// `signal` ends it from outside; `idleMs` with no data ends it too. A stream
// that breaks throws with err.messageSoFar, so what it used is still booked.
export async function readMessageStream(body, { idleMs = ANALYST_LIMITS.idleMs, signal } = {}) {
  let message = null, done = false, buffer = "";
  const partial = new Map(); // block index -> streamed tool input JSON
  const apply = (e) => {
    const block = message?.content?.[e.index];
    if (e.type === "message_start") message = { ...e.message, content: [], usage: { ...(e.message?.usage || {}) } };
    else if (e.type === "content_block_start") { if (message) message.content[e.index] = { ...e.content_block }; }
    else if (e.type === "content_block_delta" && block) {
      const d = e.delta || {};
      if (d.type === "text_delta") block.text = (block.text || "") + d.text;
      else if (d.type === "input_json_delta") partial.set(e.index, (partial.get(e.index) || "") + d.partial_json);
      else if (d.type === "thinking_delta") block.thinking = (block.thinking || "") + d.thinking;
      else if (d.type === "signature_delta") block.signature = d.signature;
      else if (d.type === "citations_delta") block.citations = [...(block.citations || []), d.citation];
    } else if (e.type === "content_block_stop") {
      if (block && /tool_use$/.test(block.type || "")) {
        // A tool call cut off by the length limit leaves broken JSON; the stop reason says so.
        try { block.input = JSON.parse(partial.get(e.index) || "null") || block.input || {}; } catch { block.input = {}; }
      }
      partial.delete(e.index);
    } else if (e.type === "message_delta" && message) {
      // stop_reason, stop_details and container; usage counts are running totals.
      for (const [k, v] of Object.entries(e.delta || {})) if (v != null) message[k] = v;
      for (const [k, v] of Object.entries(e.usage || {})) if (v != null) message.usage[k] = v;
    } else if (e.type === "message_stop") done = true;
    else if (e.type === "error") {
      const err = new Error(`Claude stream error (${String(e.error?.type || "unknown").slice(0, 60)})`);
      err.retryable = !message;
      throw err;
    }
  };
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const next = () => new Promise((resolve, reject) => {
    const stop = () => fail(new Error("the run reached its time limit"));
    const timer = setTimeout(() => fail(new Error(`no data from Claude for ${Math.round(idleMs / 1000)} seconds`)), idleMs);
    const clear = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); };
    const fail = (err) => { clear(); reject(err); };
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
    reader.read().then((r) => { clear(); resolve(r); }, fail);
  });
  try {
    while (!done) {
      const { value, done: ended } = await next();
      buffer += ended ? decoder.decode() + "\n\n" : decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop();
      for (const ev of events) {
        const data = ev.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (!data) continue;
        let event;
        // Never JSON.parse's own message: it quotes the text, and `why` reaches the public log.
        try { event = JSON.parse(data); } catch { throw new Error("unreadable data in Claude's answer"); }
        apply(event);
      }
      if (ended && !done) throw new Error("the answer was cut off");
    }
    return message;
  } catch (err) {
    err.messageSoFar = message;
    throw err;
  } finally {
    reader.cancel().catch(() => {});
  }
}
// What a broken answer used: the last count the API sent, or, when that never
// came, about one token per 3 characters that arrived.
function usageSoFar(message) {
  const chars = arr(message?.content).reduce((n, b) => n + (b?.type === "text" ? (b.text || "").length : b?.input ? JSON.stringify(b.input).length : 0), 0);
  return { ...(message?.usage || {}), output_tokens: Math.max(Number(message?.usage?.output_tokens) || 0, Math.ceil(chars / 3)) };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// deps: { apiKey, workspaceId, fetchImpl, usageOf(model, usage) -> { estimatedUsd, ... },
//   beforeCall() (throws to refuse: the site's daily budget), onUsage(model, usage) }.
// Returns { status: "ok" | "failed" | "over-cap", note, usd, turns, codeRuns, why,
//   fileDeleted (null when nothing was uploaded),
//   filesMade, filesMadeDeleted (files Claude's code saved, and how many of them went) }.
export async function runAnalyst(pack, deps = {}) {
  const L = ANALYST_LIMITS;
  const { apiKey, workspaceId, fetchImpl = fetch, usageOf, beforeCall = async () => {}, onUsage = () => {} } = deps;
  const model = deps.model || ANALYST_MODEL;
  const maxUsd = Number.isFinite(deps.maxUsd) ? deps.maxUsd : ANALYST_DEFAULT_MAX_USD;
  const idleMs = deps.idleMs || L.idleMs;
  const deadline = AbortSignal.timeout(deps.runMs || L.runMs);
  const headers = headersOf(apiKey, workspaceId);
  const out = { status: "failed", note: null, usd: 0, turns: 0, codeRuns: 0, why: "", fileDeleted: null, filesMade: 0, filesMadeDeleted: 0 };
  let fileId = null;
  const made = new Set();
  const remove = async (id) => {
    try { return (await fetchImpl(`${API}/v1/files/${encodeURIComponent(id)}`, { method: "DELETE", headers, redirect: "error", signal: AbortSignal.timeout(20_000) })).ok; } catch { return false; }
  };
  try {
    const form = new FormData();
    // Files stay until they are deleted or reach an expiry set at upload, so a
    // delete that fails must not leave the pack there for good.
    form.append("expires_in_seconds", String(L.fileTtlSec));
    form.append("file", new Blob([JSON.stringify(pack)], { type: "application/json" }), PACK_FILE);
    const up = await fetchImpl(`${API}/v1/files`, { method: "POST", headers, body: form, redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!up.ok) throw await httpError("file upload", up);
    fileId = (await up.json())?.id;
    if (!fileId) throw new Error("file upload returned no id");
    // Sonnet 5.5 can decline a request; "default" fallbacks retry the
    // categories that have one (on Sonnet 5, same price). Haiku 5.5 has no
    // server-side fallback, so the field is sent only for Sonnet.
    const sonnet = /^claude-sonnet-/.test(model);
    const request = {
      model, max_tokens: L.maxTokens, stream: true, system: ANALYST_SYSTEM, output_config: { effort: "medium" },
      ...(sonnet ? { fallbacks: "default" } : {}),
      tools: [{ type: "code_execution_20260521", name: "code_execution" }],
      messages: [{ role: "user", content: [{ type: "text", text: analystUserText(pack) }, { type: "container_upload", file_id: fileId }] }],
    };
    const book = (raw) => {
      const usage = usageOf ? usageOf(model, raw) : { estimatedUsd: 0 };
      out.usd += Number(usage?.estimatedUsd) || 0;
      onUsage(model, usage);
    };
    const ask = async () => {
      await beforeCall();
      const res = await fetchImpl(`${API}/v1/messages`, {
        method: "POST", headers: { ...headers, "content-type": "application/json", ...(sonnet ? { "anthropic-beta": FALLBACK_BETA } : {}) }, body: JSON.stringify(request),
        redirect: "error", signal: deadline,
      });
      if (!res.ok) throw await httpError("messages", res);
      try { return await readMessageStream(res.body, { idleMs, signal: deadline }); } catch (err) {
        madeFileIds(err.messageSoFar).forEach((id) => made.add(id));
        if (err.messageSoFar) { out.turns += 1; out.codeRuns += codeRuns(err.messageSoFar); book(usageSoFar(err.messageSoFar)); }
        throw err;
      }
    };
    let message = null, retried = false;
    for (let turn = 0; turn < L.maxTurns; turn++) {
      if (out.usd >= maxUsd) { out.status = "over-cap"; out.why = `stopped at the $${maxUsd.toFixed(2)} cap`; return out; }
      try { message = await ask(); } catch (err) {
        // A busy API that answered nothing (so nothing was spent) gets one more try a night.
        if (retried || !err.retryable) throw err;
        retried = true;
        await wait(deps.retryMs ?? L.retryMs);
        message = await ask();
      }
      out.turns += 1;
      out.codeRuns += codeRuns(message);
      madeFileIds(message).forEach((id) => made.add(id));
      book(message?.usage || {});
      if (message?.stop_reason !== "pause_turn") break;
      request.messages.push({ role: "assistant", content: message.content });
      if (message.container?.id) request.container = message.container.id;
    }
    const stop = message?.stop_reason;
    if (stop === "pause_turn") { out.why = `still working after ${L.maxTurns} requests`; return out; }
    if (stop === "refusal") { out.why = "the model declined"; return out; }
    if (stop === "max_tokens") { out.why = "the answer ran past its length limit"; return out; }
    const note = cleanNote(parseNote(finalText(message)));
    if (!note) { out.why = "the answer had no usable note"; return out; }
    out.status = "ok"; out.note = note; out.why = "";
    return out;
  } catch (err) {
    out.why = deadline.aborted ? "the run reached its time limit" : String(err?.message || err).slice(0, 200);
    out.error = err;
    return out;
  } finally {
    // The run's log says how each went. The upload also expires within the
    // hour; a file Claude made does not, so its delete gets a second try.
    if (fileId) out.fileDeleted = await remove(fileId);
    made.delete(fileId);
    out.filesMade = made.size;
    out.filesMadeDeleted = (await Promise.all([...made].map(async (id) => (await remove(id)) || remove(id)))).filter(Boolean).length;
  }
}

// --- the saved file -------------------------------------------------------------------
export function parseAnalystFile(v) {
  if (!v || typeof v !== "object" || !Array.isArray(v.notes)) return null;
  return v;
}
export function latestNote(file) {
  return parseAnalystFile(file)?.notes?.[0] || null;
}
// One run into the saved file. A failed run keeps every earlier note and adds
// a line to the run log; the page shows the last good note with the failure.
export function mergeAnalystFile(prior, run, { date, nowMs = Date.now(), model = ANALYST_MODEL, counts = {} } = {}) {
  const L = ANALYST_LIMITS;
  const base = parseAnalystFile(prior) || { notes: [], runs: [] };
  const atIso = new Date(nowMs).toISOString();
  const usd = Math.round((Number(run?.usd) || 0) * 10000) / 10000;
  const status = ["ok", "over-cap", "off"].includes(run?.status) ? run.status : "failed";
  let notes = arr(base.notes);
  if (status === "ok" && run.note) {
    notes = [{ date, builtAtIso: atIso, model, usd, turns: run.turns || 0, codeRuns: run.codeRuns || 0, inputs: counts, ...run.note }, ...notes.filter((n) => n?.date !== date)].slice(0, L.keepNotes);
  }
  const line = { date, atIso, status, usd, turns: run?.turns || 0, ...(status === "ok" ? {} : { why: clip(run?.why || "", 200) }) };
  return {
    v: ANALYST_VERSION, builtAtIso: atIso,
    // "failed" when tonight's run did not land (the Update Checker reads it as
    // degraded), "off" while the analyst is switched off (not a fault); the
    // last good note stays in `notes`.
    status: status === "ok" || status === "off" ? status : "failed",
    lastRun: line,
    notes,
    runs: status === "off" ? arr(base.runs) : [line, ...arr(base.runs)].slice(0, L.keepRuns),
  };
}
