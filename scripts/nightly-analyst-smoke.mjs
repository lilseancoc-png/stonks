// Nightly AI analyst (lib/nightly-analyst.mjs, docs/nightly-analyst.md):
// when it runs, what goes in the day pack (and what never does), reading the
// answer, the request loop against a fake API, the spending cap, the saved
// file and the wiring. Offline: no network, no AI call.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import {
  ANALYST_KEY, ANALYST_CALL_TYPE, ANALYST_MODEL, ANALYST_LIMITS, analystSettings, analystDecision, flatRecord,
  buildDayPack, holdsOf, ANALYST_SYSTEM, packShape, analystUserText, parseNote, cleanNote, runAnalyst, mergeAnalystFile, parseAnalystFile, latestNote, nightlyCap, readMessageStream,
} from "../lib/nightly-analyst.mjs";
import { isPremiumKey, roleClaimForKey } from "../lib/premium-keys.mjs";
import { OWNER_PAGE_IDS } from "../lib/owner-access-policy.mjs";
import { keysForScannerOwner, SCANNER_EXCLUSIVE_KEYS, isBakeOwnedKey } from "../lib/data-ownership.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { AI_CALL_TYPE_LABELS } from "../lib/running-costs.mjs";
import { producerReportsFailure } from "../lib/producer-health.mjs";
import { inspectFeature, UPDATE_FEATURES } from "../lib/update-checker.mjs";
import { nightlyAnalystClient, nightlyAnalystSection } from "./render/nightly-analyst-client.mjs";

let checks = 0;
const ok = (v, m) => { assert(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ENV = { AI_PROVIDER: "claude", ANTHROPIC_API_KEY: "test-key" };
const EVENING = Date.parse("2026-12-22T00:10:00Z"); // Mon Dec 21, 19:10 ET

// --- settings and when it runs --------------------------------------------------
eq(analystSettings(ENV), { on: true, maxUsd: 0.5, model: "claude-sonnet-5-5", provider: "claude", hasKey: true }, "defaults");
for (const v of ["0", "false", "off"]) eq(analystSettings({ ...ENV, AI_NIGHTLY_ANALYST: v }).on, false, `switch ${v}`);
eq(analystSettings({ ...ENV, AI_ANALYST_MAX_USD: "0.2" }).maxUsd, 0.2, "cap from the setting");
eq(analystSettings({ ...ENV, AI_ANALYST_MAX_USD: "0" }).maxUsd, 0, "0 is a real cap");
eq(analystSettings({ ...ENV, AI_ANALYST_MODEL: "claude-opus-5-5" }).model, ANALYST_MODEL, "a dearer model is not picked up");
const settings = analystSettings(ENV);
const decide = (over = {}) => analystDecision({ nowMs: EVENING, settings, ...over });
eq([decide().run, decide().date], [true, "2026-12-21"], "runs on a trading evening");
eq(decide({ nowMs: Date.parse("2026-12-21T14:05:00Z") }).run, false, "the 09:00 ET run skips");
eq(decide({ nowMs: Date.parse("2026-12-20T00:10:00Z") }).run, false, "Saturday skips");
eq(decide({ nowMs: Date.parse("2026-12-26T00:10:00Z") }).run, false, "Christmas Day skips");
eq(decide({ nowMs: Date.parse("2026-12-25T00:10:00Z") }).run, true, "a half day (Dec 24) runs");
eq(decide({ prior: { notes: [{ date: "2026-12-21" }], runs: [] } }).run, false, "one note a night");
eq(decide({ prior: { notes: [{ date: "2026-12-18" }], runs: [] } }).run, true, "an older note does not stop tonight's");
for (const env of [{ ...ENV, AI_NIGHTLY_ANALYST: "0" }, { ...ENV, AI_PROVIDER: "" }, { ...ENV, ANTHROPIC_API_KEY: "" }, { ...ENV, AI_ANALYST_MAX_USD: "0" }]) {
  eq(decide({ settings: analystSettings(env), force: true }).run, false, "force never skips the switch, provider, key or cap");
}
const offAt = (nowMs, prior = null) => analystDecision({ nowMs, prior, settings: analystSettings({ ...ENV, AI_NIGHTLY_ANALYST: "0" }) }).stampOff;
eq([offAt(EVENING), offAt(Date.parse("2026-12-21T14:05:00Z")), offAt(Date.parse("2026-12-20T00:10:00Z"))], [true, false, false], "switched off: the file is stamped on a trading evening only");
eq(offAt(EVENING, { notes: [], runs: [], lastRun: { date: "2026-12-21", status: "ok" } }), false, "and never over a run that already happened tonight");

// The day's budget: the site's caps count by UTC day, and 19:00 ET is the next
// UTC day in winter, so the Eastern day's own spend is what decides.
const day = (usd) => ({ dates: {}, etCost: { "2026-12-21": { usd } } });
const cap = (usd, over = {}) => nightlyCap({ maxUsd: 0.5, budgetUsd: 6, usage: day(usd), date: "2026-12-21", ...over });
eq([cap(3).capUsd, cap(3).ok], [0.5, true], "a normal day leaves the full cap");
eq([cap(5.7).capUsd, cap(5.7).ok], [0.3, true], "a hot day leaves only what is left of $6");
eq([cap(5.95).ok, cap(6.4).ok], [false, false], "no room, no run");
eq([cap(9, { budgetUsd: 0 }).capUsd, cap(9, { budgetUsd: 0 }).ok], [0.5, true], "a budget of 0 means no daily limit, as in the build");
eq([cap(1, { maxUsd: 0.05 }).ok, cap(1, { maxUsd: 0 }).ok], [true, false], "a small Owner cap still runs, 0 does not");

// --- the day pack ----------------------------------------------------------------
const files = {
  engines: {
    builtAtIso: "2026-12-21T21:15:00Z",
    open: [{ id: "REV-1", engine: "REV", setup: "oversold-bounce", symbol: "AAPL", side: "call", status: "open", outcome: "open", entryDate: "2026-12-18", optionPnlPct: 12.34567, brokerOrderId: "SECRET-1", contract: { structure: "single", qty: 2, premium: 3.1, accountId: "SECRET-2" } }],
    closed: [
      { id: "FLO-1", engine: "FLO", symbol: "NVDA", side: "put", status: "stop", outcome: "loss", entryDate: "2026-12-10", exitDate: "2026-12-21", optionPnlPct: -50, contract: { structure: "single", qty: 1, premium: 4 } },
      { id: "TEC-1", engine: "TEC", symbol: "MSFT", side: "call", status: "webull-missed", outcome: "void", entryDate: "2026-12-10", exitDate: "2026-12-19", optionPnlPct: 5 },
      { id: "OLD-1", engine: "TEC", symbol: "MSFT", side: "call", status: "target", outcome: "win", entryDate: "2026-09-10", exitDate: "2026-09-20", optionPnlPct: 20 },
    ],
  },
  picks: { builtAtIso: "2026-12-21T20:40:00Z", open: [], closed: [{ symbol: "QQQ", side: "put", exitDate: "2026-12-15", optionPnlPct: 25, status: "take-profit" }], stats: { wins: 3, losses: 2 }, allTimeStats: { wins: 30 } },
  signals: { rows: [["2026-12-20", "AAPL", "ready", "call", 7, 250, null, null, null], ["2026-01-02", "AAPL", "ready", "call", 7, 200, 1, 1, 0]] },
  webull: { lastRunIso: "2026-12-21T21:00:00Z", account: { nav: 9990000.4, engineNav: 9980000, asOf: "2026-12-21", accountNumber: "SECRET-3" }, trades: { a: { tradeId: "REV-1", engine: "REV", symbol: "AAPL", side: "call", structure: "single", state: "open", fillPrice: 3.2, engineEntryPrice: 3.1, entryAttempts: [{ phase: "entry", n: 1, status: "FILLED", clientOrderId: "SECRET-4", brokerOrderId: "SECRET-5", sentIso: "2026-12-18T16:00:00Z" }] } } },
  health: { builtAtIso: "2026-12-21T21:15:00Z", sources: [{ id: "yahoo", state: "ok" }], engineFeeds: { feeds: [{ id: "bars", state: "ok" }] } },
  costs: { etDays: [{ d: "2026-12-18", usd: 3.1, calls: 600, types: { narratives: { usd: 1 } } }], config: { budgetPerTradingDay: 6 } },
  usage: { etCost: { "2026-12-21": { usd: 2.75, calls: 500, types: { "pick-thesis": { usd: 0.4 } } } } },
  heatmap: { eodSummary: { up: 60, down: 20, line: "Up day" } },
};
const { pack, counts } = buildDayPack(files, { nowMs: EVENING });
eq(pack.date, "2026-12-21", "the ET date, not UTC");
eq([counts.engineOpen, counts.engineClosed, counts.picksClosed, counts.signalRows, counts.webullTrades, counts.spendDays, counts.missing], [1, 2, 1, 1, 1, 2, 0], "counts, inside the window");
eq(pack.engines.closedAllTime, 3, "the full closed count is kept");
ok(!JSON.stringify(pack).includes("SECRET"), "no order, account or broker id reaches the pack");
eq(pack.engines.closed.map((t) => t.counted), [true, false], "void trades are marked not counted");
eq(pack.engines.open[0].contract_structure, "single", "the contract is flattened");
eq(pack.engines.open[0].optionPnlPct, 12.3457, "rounded");
// A bullish stock trade is stored with side "call" and optionType "call" too.
// Made-up symbols and round numbers.
const vehicles = buildDayPack({ engines: { open: [
  { symbol: "AAA", side: "call", instrument: "shares", contract: { structure: "shares", optionType: "call", shares: 10, mid: 100, usd: 1000 } },
  { symbol: "BBB", side: "call", contract: { structure: "long", optionType: "call", strike: 100, qty: 1 } },
  { symbol: "CCC", side: "put", contract: { structure: "long", optionType: "put", strike: 100, qty: 1 } },
], closed: [] } }, { nowMs: EVENING }).pack.engines.open;
eq(vehicles.map((t) => t.holds), ["stock", "call option", "put option"], "each engine trade says what it bought");
eq(vehicles.map((t) => t.contract_optionType ?? null), [null, "call", "put"], "a stock trade carries no option type");
eq([holdsOf({ side: "call" }), holdsOf(null)], [null, null], "nothing known, nothing claimed");
ok(/side \(direction only/.test(ANALYST_SYSTEM) && /never from side/.test(ANALYST_SYSTEM), "the prompt says side is only the direction");
eq(pack.aiSpend.days.map((d) => [d.d, d.usd]), [["2026-12-18", 3.1], ["2026-12-21", 2.75]], "today's live spend joins the history");
eq(pack.aiSpend.budgetPerTradingDayUsd, 6, "the Owners' budget");
eq(pack.webull.account.nav, 9990000, "account value rounded to a dollar");
const empty = buildDayPack({}, { nowMs: EVENING });
eq(empty.counts.missing, 6, "every missing file is named");
ok(!empty.pack.engines && !empty.pack.topPicks, "no records, no lists");
eq(flatRecord({ orderPrefix: "x", clientId: 1, apiKey: "k", accessToken: "t", ok: true }), { ok: true }, "secret-looking fields drop");
const orderId = "mstec" + "3fa9".repeat(6), idText = flatRecord({ note: `Order ${orderId} for 123456789012 (O9S2KQ0N0H8R0JD0AB12CD34EF) refused`, contract: "GOOGL270115C00150000", tradeId: "TEC:AAPL-C-12/08/2026-15:30", iso: "2026-12-08T15:30:12.123Z" });
eq(idText, { note: "Order [id] for [id] ([id]) refused", contract: "GOOGL270115C00150000", tradeId: "TEC:AAPL-C-12/08/2026-15:30", iso: "2026-12-08T15:30:12.123Z" }, "an order or account number inside a sentence is masked; contracts, trade ids and times are kept");
const shape = packShape(pack);
ok(/engines\.closed: 2 rows; fields: /.test(shape) && !shape.includes("FLO-1"), "the prompt describes the file without its rows");
ok(!analystUserText(pack).includes("AAPL"), "no row values in the prompt text");

// --- reading the answer ------------------------------------------------------------
const NOTE = {
  headline: "Flow puts gave back $400 today", summary: "Two closes. One loss.",
  findings: [{ title: "Flow put stopped", detail: "NVDA put lost 50%.", severity: "act", area: "engines" }, { title: "x", detail: "y", severity: "loud", area: "moon" }],
  charts: [
    { id: "Spend!", title: "AI spend", kind: "line", unit: "usd", note: "Under budget.", series: [{ name: "Spend", points: [["2026-12-18", 3.1], ["2026-12-21", 2.754], ["2026-12-22", null]] }] },
    { id: "by-engine", title: "By engine", kind: "bar", unit: "usd", series: [{ name: "P&L", points: [["FLO", -400], ["REV", 120]] }, { name: "extra", points: [["a", 1]] }] },
    { id: "bad", title: "Pie", kind: "pie", series: [] },
  ],
};
const answer = "Here is the note.\n```json\n" + JSON.stringify(NOTE) + "\n```";
const clean = cleanNote(parseNote(answer));
eq(clean.findings.map((f) => [f.severity, f.area]), [["act", "engines"], ["info", "other"]], "unknown severity and area fall back");
eq(clean.charts.map((c) => c.id), ["spend", "by-engine"], "an unknown chart kind is dropped");
eq(clean.charts[0].series[0].points, [["2026-12-18", 3.1], ["2026-12-21", 2.75]], "an empty point is dropped, never drawn as 0");
eq(clean.charts[1].series.length, 1, "bars take one series");
eq(cleanNote(parseNote("no json here")), null, "no JSON, no note");
eq(cleanNote({ headline: "h", findings: [] }), null, "no findings, no note");

// --- the run, against a fake API -----------------------------------------------------
function fakeApi(replies, { deleteStatus = 200, refuseOnce = "" } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    if (init.method === "DELETE") {
      if (!deleteStatus) throw new TypeError("fetch failed");
      if (refuseOnce && String(url).endsWith(refuseOnce)) { refuseOnce = ""; return new Response("{}", { status: 500 }); }
      return new Response("{}", { status: deleteStatus });
    }
    if (String(url).endsWith("/v1/files")) return Response.json({ id: "file_1" });
    const r = replies.shift();
    if (r.httpStatus) return Response.json(r.body, { status: r.httpStatus });
    return new Response(r instanceof ReadableStream ? r : sse(r.events || eventsOf(r), r.size), { headers: { "content-type": "text/event-stream" } });
  };
  return { calls, fetchImpl };
}
// A finished message as the events the API streams for it (platform docs,
// "Streaming messages"): text and tool input in pieces, results whole, usage
// as running totals, a ping and an event type we do not know.
function eventsOf(m) {
  const ev = [{ type: "message_start", message: { id: "m", role: "assistant", model: ANALYST_MODEL, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }, { type: "ping" }];
  (m.content || []).forEach((b, index) => {
    const start = { ...b }, deltas = [];
    if (b.type === "text") { start.text = ""; for (let i = 0; i < b.text.length; i += 40) deltas.push({ type: "text_delta", text: b.text.slice(i, i + 40) }); }
    if (b.type === "server_tool_use") { delete start.input; const j = JSON.stringify(b.input || {}); deltas.push({ type: "input_json_delta", partial_json: "" }, { type: "input_json_delta", partial_json: j.slice(0, 5) }, { type: "input_json_delta", partial_json: j.slice(5) }); }
    if (b.type === "thinking") { start.thinking = ""; delete start.signature; deltas.push({ type: "thinking_delta", thinking: b.thinking }, { type: "signature_delta", signature: b.signature }); }
    ev.push({ type: "content_block_start", index, content_block: start }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index });
  });
  ev.push({ type: "some_new_event" }, { type: "message_delta", delta: { stop_reason: m.stop_reason, stop_sequence: null, ...(m.container ? { container: m.container } : {}) }, usage: m.usage }, { type: "message_stop" });
  return ev;
}
function sse(events, size = 97) {
  const bytes = new TextEncoder().encode(events.map((e) => (typeof e === "string" ? e : `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)).join(""));
  let at = 0;
  return new ReadableStream({ pull(c) { if (at >= bytes.length) return c.close(); c.enqueue(bytes.slice(at, at += size)); } });
}
{
  const whole = { stop_reason: "pause_turn", container: { id: "c", expires_at: "x" }, usage: { input_tokens: 900, output_tokens: 70, output_tokens_details: { thinking_tokens: 20 } }, content: [
    { type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: "Caf\u00e9 \u2192 5%\n\ndone" },
    { type: "server_tool_use", id: "s", name: "bash_code_execution", input: { command: "python3 a.py\n\necho \"\u00e9\"" } },
    { type: "bash_code_execution_tool_result", tool_use_id: "s", content: { type: "bash_code_execution_result", stdout: "1\n\n2", return_code: 0, content: [] } } ] };
  for (const size of [1, 7, 5000]) {
    const got = await readMessageStream(sse(eventsOf(whole), size));
    eq([got.content, got.stop_reason, got.container, got.usage], [whole.content, "pause_turn", whole.container, whole.usage], `a streamed answer is rebuilt exactly (${size}-byte pieces)`);
  }
}
const usageOf = (_m, u) => ({ estimatedUsd: u.usd, ...u });
const final = { stop_reason: "end_turn", usage: { usd: 0.1 }, content: [{ type: "text", text: "working" }, { type: "server_tool_use", id: "s2", name: "bash_code_execution" }, { type: "bash_code_execution_tool_result", tool_use_id: "s2" }, { type: "text", text: answer }] };
const paused = { stop_reason: "pause_turn", container: { id: "cont_1" }, usage: { usd: 0.15 }, content: [{ type: "server_tool_use", id: "s1", name: "bash_code_execution" }] };
{
  const api = fakeApi([paused, final]);
  let slots = 0; const booked = [];
  const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: api.fetchImpl, usageOf, beforeCall: async () => { slots++; }, onUsage: (m, u) => booked.push([m, u.usd]) });
  eq([run.status, run.turns, run.codeRuns, Math.round(run.usd * 100)], ["ok", 2, 2, 25], "a paused turn resumes and lands");
  eq(run.note.headline, NOTE.headline, "the note is read from the last text");
  eq([slots, booked.length], [2, 2], "every request takes a budget slot and books its cost");
  const [up, first, second, del] = api.calls;
  ok(up.url.endsWith("/v1/files") && up.body instanceof FormData, "the pack is uploaded as a file");
  eq(first.body.messages[0].content.at(-1), { type: "container_upload", file_id: "file_1" }, "and mounted in the container");
  ok(!JSON.stringify(first.body).includes("NVDA"), "rows never go in the prompt");
  eq([first.body.model, first.body.fallbacks, first.headers["anthropic-beta"]], [ANALYST_MODEL, "default", "server-side-fallback-2026-07-01"], "Sonnet with a refusal fallback");
  ok(first.body.stream === true && first.body.max_tokens === ANALYST_LIMITS.maxTokens, "the answer is streamed: a run takes longer than one plain request may stay open");
  eq(second.body.messages[1].content[0].input, {}, "a tool call goes back with its input");
  ok(!("thinking" in first.body) && !("temperature" in first.body), "no field Sonnet 5.5 refuses");
  eq([second.body.container, second.body.messages.length, second.body.messages[1].role], ["cont_1", 2, "assistant"], "the resume keeps the container and the paused turn");
  eq([del.method, del.url.endsWith("/v1/files/file_1")], ["DELETE", true], "the uploaded file is deleted after the run");
  eq([up.body.get("expires_in_seconds"), run.fileDeleted], ["3600", true], "it also expires by itself after an hour, and the run says it was deleted");
  ok(ANALYST_LIMITS.fileTtlSec * 1000 > ANALYST_LIMITS.runMs + 60_000 && ANALYST_LIMITS.fileTtlSec >= 3600, "the expiry outlives the longest run and is one the API takes");
}
for (const deleteStatus of [500, 0]) {
  const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: fakeApi([final], { deleteStatus }).fetchImpl, usageOf });
  eq([run.status, run.fileDeleted], ["ok", false], "a delete that fails keeps the note and is reported");
}
// Files Claude's own code saved: listed in the command's result, no expiry.
{
  const saved = (...ids) => ({ type: "bash_code_execution_tool_result", tool_use_id: "s1", content: { type: "bash_code_execution_result", stdout: "", return_code: 0, content: ids.map((file_id) => ({ type: "bash_code_execution_output", file_id })) } });
  const failedCode = { type: "bash_code_execution_tool_result", tool_use_id: "s9", content: { type: "bash_code_execution_tool_result_error", error_code: "unavailable" } };
  const p2 = { ...paused, content: [...paused.content, saved("file_a", "file_b"), failedCode] }, f2 = { ...final, content: [saved("file_b", "file_1", "file_c"), ...final.content] };
  const deletes = (api) => api.calls.filter((c) => c.method === "DELETE").map((c) => c.url.split("/").pop()).sort();
  const go = (api, extra = {}) => runAnalyst(pack, { apiKey: "k", fetchImpl: api.fetchImpl, usageOf, ...extra });
  let api = fakeApi([p2, f2]), run = await go(api);
  eq([run.status, run.fileDeleted, run.filesMade, run.filesMadeDeleted], ["ok", true, 3, 3], "files Claude made in any request are deleted and counted");
  eq(deletes(api), ["file_1", "file_a", "file_b", "file_c"], "each once, the upload not counted as one of them");
  api = fakeApi([p2, f2], { refuseOnce: "file_b" }); run = await go(api);
  eq([run.filesMadeDeleted, deletes(api).filter((id) => id === "file_b").length], [3, 2], "a refused delete gets a second try");
  run = await go(fakeApi([p2, f2], { deleteStatus: 500 }));
  eq([run.status, run.fileDeleted, run.filesMade, run.filesMadeDeleted], ["ok", false, 3, 0], "deletes that keep failing are reported and keep the note");
  api = fakeApi([{ ...p2, usage: { usd: 0.6 } }]); run = await go(api, { maxUsd: 0.5 });
  eq([run.status, run.filesMadeDeleted], ["over-cap", 2], "a run stopped at the cap still cleans up");
  api = fakeApi([{ events: eventsOf(p2).slice(0, -2) }]); run = await go(api);
  eq([run.status, deletes(api)], ["failed", ["file_1", "file_a", "file_b"]], "so does an answer that was cut off");
  run = await go(fakeApi([paused, final]));
  eq([run.filesMade, run.filesMadeDeleted], [0, 0], "a normal run made none");
}
{
  const api = fakeApi([final]);
  await runAnalyst(pack, { apiKey: "k", model: "claude-haiku-5-5", fetchImpl: api.fetchImpl, usageOf });
  ok(!("fallbacks" in api.calls[1].body) && !api.calls[1].headers["anthropic-beta"], "Haiku has no server-side fallback, so none is sent");
}
{
  const api = fakeApi([{ ...paused, usage: { usd: 0.6 } }, final]);
  const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: api.fetchImpl, usageOf, maxUsd: 0.5 });
  eq([run.status, run.turns, run.note], ["over-cap", 1, null], "the cap stops the next request");
  eq(api.calls.at(-1).method, "DELETE", "and still cleans up");
}
for (const [reply, why] of [
  [{ ...final, stop_reason: "refusal", content: [] }, /declined/], [{ ...final, stop_reason: "max_tokens" }, /length limit/],
  [{ ...final, content: [{ type: "text", text: "sorry" }] }, /no usable note/],
  [{ httpStatus: 402, body: { error: { type: "billing_error", message: "private words" } } }, /HTTP 402 \(billing_error, account limit\)$/],
]) {
  const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: fakeApi([reply]).fetchImpl, usageOf });
  ok(run.status === "failed" && why.test(run.why), `failure is named: ${why}`);
}
{
  const api = fakeApi([final]);
  const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: api.fetchImpl, usageOf, beforeCall: async () => { throw new Error("AI daily dollar cap exceeded"); } });
  eq([run.status, api.calls.filter((c) => c.url.endsWith("/v1/messages")).length], ["failed", 0], "the site's daily budget stops it before it spends");
}
// A busy API gets one more try a night; an error that cost something does not.
const busy = { httpStatus: 529, body: { error: { type: "overloaded_error" } } };
{
  const api = fakeApi([busy, final]); let slots = 0;
  const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: api.fetchImpl, usageOf, retryMs: 1, beforeCall: async () => { slots++; } });
  eq([run.status, run.turns, slots], ["ok", 1, 2], "a busy API is asked once more");
  const twice = await runAnalyst(pack, { apiKey: "k", fetchImpl: fakeApi([busy, busy, final]).fetchImpl, usageOf, retryMs: 1 });
  eq([twice.status, twice.why], ["failed", "Claude messages HTTP 529 (overloaded_error)"], "and only once");
}
{
  // Streams that break: named, never retried once an answer began, and booked.
  const begun = eventsOf(final).slice(0, 6), words = { input_tokens: 0, output_tokens: 0 };
  for (const [events, why] of [
    [[...begun, { type: "error", error: { type: "overloaded_error", message: "private words" } }], "Claude stream error (overloaded_error)"],
    [begun, "the answer was cut off"], [[...begun, "data: {private words\n\n"], "unreadable data in Claude's answer"],
  ]) {
    const api = fakeApi([{ events }, final]); const booked = [];
    const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: api.fetchImpl, usageOf: (_m, u) => { Object.assign(words, u); return { estimatedUsd: 0.05 }; }, onUsage: (m, u) => booked.push(u), retryMs: 1 });
    eq([run.status, run.why, run.usd, booked.length, api.calls.filter((c) => c.url.endsWith("/messages")).length], ["failed", why, 0.05, 1, 1], `a broken stream is named and booked: ${why}`);
    ok(words.input_tokens === 10 && words.output_tokens > 1, "with the tokens that arrived");
  }
  const silent = () => new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"ping"}\n\n')); } });
  const idle = await runAnalyst(pack, { apiKey: "k", fetchImpl: fakeApi([silent()]).fetchImpl, usageOf, idleMs: 20 });
  ok(idle.status === "failed" && /^no data from Claude/.test(idle.why), "a dead connection ends the run");
  const late = await runAnalyst(pack, { apiKey: "k", fetchImpl: fakeApi([silent()]).fetchImpl, usageOf, runMs: 20 });
  eq([late.status, late.why], ["failed", "the run reached its time limit"], "so does the run's own time limit");
  const cut = { events: eventsOf({ stop_reason: "max_tokens", usage: { usd: 0.1 }, content: [{ type: "server_tool_use", id: "s", name: "bash_code_execution", input: { command: "python3 long.py" } }] }).filter((e) => !/long\.py/.test(e.delta?.partial_json || "")) };
  ok(/length limit/.test((await runAnalyst(pack, { apiKey: "k", fetchImpl: fakeApi([cut]).fetchImpl, usageOf })).why), "a tool call cut off by the length limit is named as that");
}
{
  const forever = fakeApi(Array.from({ length: 9 }, () => ({ ...paused, usage: { usd: 0.01 } })));
  const run = await runAnalyst(pack, { apiKey: "k", fetchImpl: forever.fetchImpl, usageOf });
  eq([run.status, run.turns], ["failed", ANALYST_LIMITS.maxTurns], "it never loops past its request limit");
}

// --- the saved file -----------------------------------------------------------------
const good = { status: "ok", note: clean, usd: 0.25, turns: 2, codeRuns: 2 };
const first = mergeAnalystFile(null, good, { date: "2026-12-18", nowMs: EVENING - 3 * 86400e3, counts });
const failed = mergeAnalystFile(first, { status: "failed", usd: 0.1, turns: 1, why: "the model declined" }, { date: "2026-12-21", nowMs: EVENING });
eq([failed.status, failed.lastRun.status, failed.notes.length, latestNote(failed).date], ["failed", "failed", 1, "2026-12-18"], "a failed night keeps the last note");
const again = mergeAnalystFile(failed, good, { date: "2026-12-21", nowMs: EVENING });
eq([again.status, again.notes.map((n) => n.date), again.runs.length], ["ok", ["2026-12-21", "2026-12-18"], 3], "newest first, every run logged");
const offFile = mergeAnalystFile(again, { status: "off", why: "switched off in Owner Settings" }, { date: "2026-12-22", nowMs: EVENING + 86400e3 });
eq([offFile.status, offFile.lastRun.status, offFile.notes.length, offFile.runs.length, producerReportsFailure(offFile), producerReportsFailure(failed)], ["off", "off", 2, 3, false, true], "switched off keeps the notes, adds no run and is not a fault");
const classify = (file) => inspectFeature(UPDATE_FEATURES.find((f) => f.id === "nightly-analyst"), file, Date.parse(file.builtAtIso) + 3600e3).status;
eq([classify(offFile), classify(failed)], ["available", "degraded"], "the Update Checker reads it that way");
let many = again;
for (let i = 1; i <= 50; i++) many = mergeAnalystFile(many, good, { date: `2027-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, nowMs: EVENING + i * 86400e3 });
eq([many.notes.length, many.runs.length], [ANALYST_LIMITS.keepNotes, ANALYST_LIMITS.keepRuns], "history is bounded");
eq(parseAnalystFile({ foo: 1 }), null, "a bad file reads as none");

// --- wiring ----------------------------------------------------------------------------
ok(isPremiumKey(ANALYST_KEY), "Owner-only file"); eq(roleClaimForKey(ANALYST_KEY), ["tr", "tp"], "both Owner claims");
ok(OWNER_PAGE_IDS.includes("nightly-analyst"), "Owner-only page");
ok(SCANNER_EXCLUSIVE_KEYS.has(ANALYST_KEY) && !isBakeOwnedKey(ANALYST_KEY), "the bake never pushes or deletes it");
eq(keysForScannerOwner("analyst"), [ANALYST_KEY, "ai-usage.json", "ai-cost-history.json"], "it publishes its note and the AI ledger only");
eq([ownerSettingDef("AI_NIGHTLY_ANALYST").default, ownerSettingDef("AI_ANALYST_MAX_USD").default], [true, 0.5], "both settings exist");
ok(AI_CALL_TYPE_LABELS[ANALYST_CALL_TYPE], "Running costs names the spend");
const yml = readFileSync(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
ok(/id: analyst\n\s+if: \$\{\{ vars\.PRIVATE_DATA_ENABLED == '1' && steps\.transcripts_flush\.outcome == 'success' \}\}\n\s+continue-on-error: true/.test(yml), "runs after the transcript flush and never fails the job");
ok(yml.indexOf("--owner=analyst\n") < yml.indexOf("push --owner=analyst"), "the note is checked before it is pushed");
const script = readFileSync(new URL("./nightly-analyst.mjs", import.meta.url), "utf8");
ok(ANALYST_LIMITS.runMs + ANALYST_LIMITS.retryMs + 60_000 < 18 * 60_000 && /timeout-minutes: 18/.test(yml), "the run's own limit fits inside its workflow step");
ok(!/console\.\w+\([^;]*(?:headline|\.title|\.detail|\.summary)/.test(script), "the public log never prints the note's words");

// --- the page ------------------------------------------------------------------------------
const src = nightlyAnalystClient.toString();
ok(!src.includes("\\") && !src.includes("`"), "the pasted page code has no backslash or backtick");
ok(/id="nightly-analyst-root"/.test(nightlyAnalystSection()), "page section");
async function draw(file, { owner = true, error = null } = {}) {
  const root = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
  let asked = 0;
  const lines = [];
  const client = vm.runInNewContext(`(${src})`, { Date, String, Number, Math, isFinite, Object, Array })({}, { getElementById: () => root }, {
    owner: () => owner, fetchData: async () => { asked++; if (error) throw error; return file; },
    lineSvgHtml: (o) => { lines.push(o); return "<svg></svg>"; }, lineLegendHtml: () => "",
  });
  client.load(); await new Promise((r) => setTimeout(r, 5));
  return { html: root.innerHTML, asked, lines };
}
{
  const evil = structuredClone(again); evil.notes[0].headline = "<img src=x onerror=alert(1)>";
  const page = await draw(evil);
  ok(!page.html.includes("<img") && page.html.includes("&lt;img"), "AI text is escaped");
  ok(page.html.includes("Needs a look") && page.html.includes("data-ch-tip="), "findings and tap-friendly bars");
  eq([...page.lines[0].series[0].values], [3.1, 2.75], "the line chart draws the saved points");
  ok(page.html.includes("Dec 18") && page.html.includes("Recent runs"), "earlier notes and the run log");
  ok((await draw(failed)).html.includes("did not finish (the model declined)"), "a failed night says so above the last note");
  const offPage = (await draw(offFile)).html;
  ok(offPage.includes("The nightly run is off (switched off in Owner Settings). Showing the last note.") && !offPage.includes("did not finish"), "switched off is said plainly");
  ok((await draw({ notes: [], runs: [] })).html.includes("No note yet"), "empty state");
  ok((await draw(null, { error: { status: 404 } })).html.includes("No note yet"), "before the first run");
  eq((await draw(again, { owner: false })).asked, 0, "a visitor never requests the file");
}
console.log(`nightly-analyst smoke passed (${checks} checks)`);
