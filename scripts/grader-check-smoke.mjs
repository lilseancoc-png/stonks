// Blind check of the AI grader (lib/grader-check.mjs, docs/grader-check.md):
// the live question and request stay as they were, the copy the build hands
// over, what each re-read hides, the money limits, how the result is read, the
// public log and the wiring. Offline: every AI answer here is made up.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The grader's provider is read when build.mjs loads, so set it first.
Object.assign(process.env, { AI_PROVIDER: "claude", ANTHROPIC_API_KEY: "test-key", AI_GEMINI_FALLBACK: "", OPENAI_API_KEY: "", PICKS_AI_SKIP_WHEN_NONE_READY: "0" });
delete process.env.GRADER_CHECK_CAPTURE;
delete process.env.AI_GRADER_CHECK;
const B = await import("./build.mjs");
const G = await import("../lib/grader-check.mjs");
const { isPremiumKey } = await import("../lib/premium-keys.mjs");
const { keysForScannerOwner, isBakeOwnedKey, SCANNER_OWNERS } = await import("../lib/data-ownership.mjs");
const { ownerSettingDef } = await import("../lib/owner-settings.mjs");
const { AI_CALL_TYPE_LABELS } = await import("../lib/running-costs.mjs");
const { enginesGraderLines } = await import("../lib/grader-context.mjs");

let checks = 0;
const ok = (v, m) => { assert(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const L = G.GRADER_CHECK_LIMITS;

// --- a realistic question, from the live builder ---------------------------------
const row = {
  sym: "MSGX", total: 8.5, side: "call", recommendation: { tier: "Strong Call" },
  pillars: {
    technicals: { score: 3, signals: [{ label: "MACD", score: 1, value: "hist 0.4", available: true }, { label: "20-day trend", score: 2, value: "up", available: true }] },
    fundamentals: { score: 3, signals: [{ label: "EPS growth", score: 2, value: "+15%", available: true }] },
    narrative: { score: -1, signals: [{ label: "News catalyst", score: -3, value: "bearish", available: true }] },
  },
  marketAdjustment: { version: "v1", stockConviction: 8.5, optionAdjustedConviction: 8.5, multiplier: 1, tradeScore: 8.5, marketAsOf: "2026-12-22", reasons: ["tape calm"], eligible: true },
  macroFit: { inGrade: true, kindLabel: "Software", points: 0.4, parts: [] },
  drivers: [], timing: { state: "go", eventReads: [{ kind: "earnings", ok: false, reason: "calls fell after its last two reports" }] },
  data: { spot: 100, fundamentals: { name: "Example Tech", fiftyTwoWeekHigh: 120, fiftyTwoWeekLow: 60, trailingPE: 31 }, technicals: { rsi: 61, sma: { sma20: 98, sma50: 95, sma100: 90 } }, news: {} },
};
const RESEARCH = "\n\nWEB RESEARCH (live web search, run moments ago):\nExample Tech won a contract.";
const ENGINE = { open: [{ symbol: "MSGX", side: "call", engine: "reversion", setup: "dip", entryDate: "2026-12-21" }] };
const messageFor = (side) => [B.buildThesisUserMessage(row, side, null), ...B.macroGraderLines(row, side), ...enginesGraderLines(row, side, ENGINE)].join("\n") + RESEARCH;
const msg = messageFor("call");
for (const part of ["Deterministic grade +8.5 (conviction Strong Call).", "(score +3)", "MACD (hist 0.4) FOR;", "News catalyst (bearish) AGAINST!.", "TOP PICKS MARKET POLICY", "already inside the grade", "ENTRY TIMING (deterministic", "EVENT CHECK: ", "STRATEGY ENGINES ON MSGX", "cleared the deterministic data screen"]) {
  ok(msg.includes(part), `the live question still says "${part}"`);
}

// --- what each re-read hides --------------------------------------------------------
const system = B.THESIS_SYSTEM;
const question = (variant, r = { msg, flip: messageFor("put") }) => G.questionFor(r, variant, system);
eq(question("same"), { system, msg }, "same: the identical question");
const lines = (s) => s.split("\n");
const noGrade = question("nograde").msg;
ok(!/Deterministic grade|conviction|\(score |MARKET POLICY|the grade,|cleared the/i.test(noGrade), "nograde: no total, tier, pillar score, policy score or 'cleared'");
ok(noGrade.includes("MACD (hist 0.4) FOR;") && noGrade.includes("ENTRY TIMING (") && noGrade.includes("STRATEGY ENGINES ON "), "nograde: our votes and reads stay");
ok(noGrade.startsWith("TRADE: BULLISH on MSGX (Example Tech) — a 1–2 week CALL options idea.\n"), "nograde: the trade itself stays");
ok(noGrade.includes("learned from 2008-2026 sector history, at most ±1.5"), "nograde: the macro line still reads as a sentence");
eq(lines(msg).length - lines(noGrade).length, 1, "nograde: one line goes (the policy score)");
eq(lines(noGrade).filter((l) => !lines(msg).includes(l)).map((l) => l.split(/[:(]/)[0].trim()), ["TRADE", "PILLAR — Technicals", "PILLAR — Fundamentals", "PILLAR — Narrative / sentiment", "FINAL GRADE + ENTRY CALL", "MACRO FIT"], "nograde: only these lines are reworded");

const blind = question("blind").msg;
ok(!/ (?:FOR|AGAINST)!?(?=[;.])|ENTRY TIMING|EVENT CHECK|STRATEGY ENGINES/.test(blind), "blind: no votes, entry read, event check or engine book");
ok(blind.includes("PILLAR — Technicals (trend/momentum): MACD (hist 0.4); 20-day trend (up).") && blind.includes("News catalyst (bearish).") && blind.includes("SMA $98.00") && blind.includes(RESEARCH.trim()), "blind: every reading and the research stay");
eq(lines(noGrade).length - lines(blind).length, 3, "blind: three more lines go");

const flip = question("flip").msg;
ok(flip.startsWith("TRADE: BEARISH on MSGX (Example Tech) — a 1–2 week PUT options idea.\n") && flip.includes("as a 1–2 week bearish trade"), "flip: asks for the opposite trade");
eq(lines(flip).filter((l) => !lines(blind).includes(l)).length, lines(blind).filter((l) => !lines(flip).includes(l)).length, "flip: the same lines, worded for the other side");
ok(!/BULLISH|a CALL|bullish trade/.test(flip), "flip: nothing left from the original side in the site's own lines");

const hidden = question("blind").system;
eq([question("nograde").system, question("flip").system], [hidden, hidden], "one set of instructions for every hidden read");
ok(!/ALREADY graded|CLEARED that|cleared the data|high grade|grade is high|COMPLEMENT|deterministic/i.test(hidden), "the hidden instructions never say an engine graded or cleared the name");
ok(hidden.includes("you are the FINAL GRADER") && hidden.includes("strong ≈ 75–100") && hidden.length > system.length * 0.9, "the task and the scale stay");
assert.throws(() => G.hiddenSystem(system.replace("Be willing to reject even though it cleared", "Reject when it cleared")), /grader wording changed/); checks++;
assert.throws(() => G.hiddenSystem(`${system} The grade is high.`), /still say/); checks++;
assert.throws(() => G.hideGrade(msg.replace("Deterministic grade", "Our grade")), /TRADE line/); checks++;
assert.throws(() => G.hideGrade(msg.replace("cleared the deterministic data screen", "passed")), /FINAL GRADE line/); checks++;

// --- the live call is unchanged, with and without the copy ---------------------------
const request = B.thesisGraderRequest("claude-sonnet-5-5", "Q");
eq([request.model, request.contents, request.config.systemInstruction, request.config.temperature, request.config.maxOutputTokens, request.config.responseMimeType, request.config.thinkingConfig, request.cacheSystem],
  ["claude-sonnet-5-5", "Q", system, 0.45, 6000, "application/json", { thinkingBudget: 1024 }, true], "the live request: same model, instructions and settings as before");
const dir = mkdtempSync(join(tmpdir(), "grader-check-"));
const capturePath = join(dir, "capture.json");
const realFetch = globalThis.fetch;
const realLog = console.log;
const ANSWER = { summary: "s", setup: "a", catalyst: "b", outlook: "c", macroSupport: "neutral", invalidation: ["x"], entryVerdict: "wait", grade: "moderate", score: 61, gradeReason: "fine" };
async function liveRun(capture) {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    ok(String(url).startsWith("https://api.anthropic.com/"), "only the fake Claude API is asked");
    const body = JSON.parse(init.body);
    sent.push(body);
    return new Response(JSON.stringify({ model: body.model, stop_reason: "end_turn", content: [{ type: "text", text: body.tools ? "" : JSON.stringify(ANSWER) }], usage: { input_tokens: 9000, output_tokens: 1200 } }), { status: 200 });
  };
  if (capture) process.env.GRADER_CHECK_CAPTURE = capturePath; else delete process.env.GRADER_CHECK_CAPTURE;
  console.log = () => {};
  try {
    const out = await B.generateAiTheses({ scored: [{ ...structuredClone(row), total: 9, marketAdjustment: null }], regimeBand: "neutral" }, null);
    return { out, grade: sent.filter((b) => !b.tools) };
  } finally { globalThis.fetch = realFetch; console.log = realLog; delete process.env.GRADER_CHECK_CAPTURE; }
}
const off = await liveRun(false);
ok(!existsSync(capturePath), "no copy unless the workflow asks for one");
const on = await liveRun(true);
eq([on.grade.length, on.grade], [1, off.grade], "the copy changes nothing in the live call");
const strip = (o) => JSON.parse(JSON.stringify(o.map, (k, v) => (k === "at" ? undefined : v)));
eq(strip(on.out), strip(off.out), "nor in the live grade");
const capture = JSON.parse(readFileSync(capturePath, "utf8"));
eq(capture.rows.length, 1, "one question copied");
const [copied] = capture.rows;
eq([copied.sym, copied.side, copied.total, copied.live, copied.model, copied.sig], ["MSGX", "call", 9, { g: "moderate", s: 61, e: "wait", why: "fine" }, "claude-sonnet-5-5", B.thesisInstructionSignature()], "with its live answer");
eq(copied.msg, on.grade[0].messages[0].content, "word for word what the grader was asked");
ok(copied.flip.startsWith("TRADE: BEARISH on MSGX") && copied.msg.startsWith("TRADE: BULLISH on MSGX"), "and the same question for the opposite trade");
const env = { GRADER_CHECK_CAPTURE: "x" };
const one = { r: row, side: "call", ai: { ...ANSWER, model: "claude-sonnet-5-5" }, msg, messageFor };
eq(G.captureForGraderCheck(one, { ...env, AI_GRADER_CHECK: "0" }, () => { throw new Error("wrote"); }), false, "switched off: no copy");
const realWarn = console.warn;
let warned = "";
console.warn = (m) => { warned = m; };
eq(G.captureForGraderCheck(one, env, () => { throw new Error("disk full"); }), false, "a failed copy never reaches the build");
console.warn = realWarn;
ok(warned.includes("disk full") && !warned.includes("MSGX"), "and its warning names no stock");
rmSync(dir, { recursive: true });

// --- the saved file ---------------------------------------------------------------------
eq(G.parseState(null).status, "collecting", "no file yet: a fresh start");
for (const bad of ["{", "null", "{}", '{"rows":[]}', '{"rows":[{"sym":"MSGX"']) { assert.throws(() => G.parseState(bad), /^Error: grader-check\.json is not readable$/, bad); checks++; }
const NOW = Date.parse("2026-12-28T21:25:00Z"); // Mon Dec 28, 16:25 ET
const mk = (i, over = {}) => ({ id: `d|S${i}`, d: "2026-12-28", sym: `S${i}`, side: "call", total: 7 + (i % 5), sig: "sig", model: "claude-sonnet-5-5", live: { g: "moderate", s: 60, e: "wait", why: "" }, msg, flip: messageFor("put"), ...over });
let added = G.addCaptured(G.emptyState(), { rows: [mk(1), mk(2), mk(3, { model: "gemini-3.6-flash" }), mk(4, { live: { g: "strong" } }), mk(5, { flip: "" })] }, { nowMs: NOW, model: "claude-sonnet-5-5" });
eq([added.added, added.state.rows.map((x) => x.sym)], [2, ["S1", "S2"]], "only whole questions the current model graded");
eq(G.addCaptured(added.state, { rows: [mk(1, { live: { g: "weak", s: 30 } })] }, { nowMs: NOW }).added, 0, "a stock counts once a day and side");
eq(G.addCaptured(added.state, null, { nowMs: NOW + 5 * 86_400_000 }).state.rows.length, 0, "an unread question is dropped after four days");
ok(G.addCaptured(G.emptyState(), { rows: [mk(1, { msg: `${msg}\nEVENT PLAY: entering through CPI — ok.` })] }, { nowMs: NOW }).state.rows[0].event, "an event trade is marked");

// --- when and how much -------------------------------------------------------------------
eq(["2026-12-28T16:20:00Z", "2026-12-28T20:59:00Z", "2026-12-28T21:15:00Z", "2026-12-28T23:50:00Z", "2026-12-26T21:15:00Z", "2026-12-25T21:15:00Z", "2026-12-24T18:30:00Z"].map((t) => G.readingTime(Date.parse(t))),
  [false, false, true, false, false, false, true], "reads: after the close and before the 19:00 ET job, trading days, half days after 13:00");
const type = (usd) => ({ types: { "grader-check": { calls: 1, usd } } });
eq(G.spentSoFar({ spentUsd: 1 }, { etCost: { "2026-12-28": type(0.9), "2026-12-29": type(0.8) } }, { etDays: [{ d: "2026-12-24", ...type(0.5) }, { d: "2026-12-28", ...type(0.9) }] }).toFixed(2), "2.20", "the ledger wins when it says more, each day once");
eq(G.spentSoFar({ spentUsd: 3 }, null, null), 3, "the file wins when it says more");
eq(G.roomToday({ spentUsd: 0, daySpentUsd: 2.5 }), 1.5, "a normal day: $1.50");
eq(G.roomToday({ spentUsd: 1.1, checkTodayUsd: 1.1, daySpentUsd: 2.5 }).toFixed(2), "0.40", "a second build after the close shares the day's $1.50");
eq(G.roomToday({ spentUsd: 5.4, daySpentUsd: 2.5 }).toFixed(2), "0.60", "near the end: what is left of $6");
eq(G.roomToday({ spentUsd: 0, daySpentUsd: 4.2 }).toFixed(2), "0.70", "a busy day: what is left under the guard, less the evening's share");
eq([G.roomToday({ daySpentUsd: 5.2 }), G.roomToday({ spentUsd: 6.2, daySpentUsd: 1 }), G.roomToday({ daySpentUsd: 4.5, guardUsd: 5 })], [0, 0, 0], "no room, no reads; a lower Owner guard counts");
eq(G.roomToday({ daySpentUsd: 5, guardUsd: 50 }), 0, "a higher or missing Owner guard never raises the limit");

const fast = { ...L, runMs: 1e9 };
const answer = (usd, s = 60) => ({ usd, grade: "moderate", score: s, entryVerdict: "wait", gradeReason: "r" });
const fresh = (n, from = 0) => Array.from({ length: n }, (_, i) => mk(from + i, { reads: {} }));
// Every read costing the most it can: the night's limit still holds.
for (const [roomUsd, usd] of [[1.5, 0.1], [0.65, 0.1], [1.5, 0.027], [0.2, 0.1], [0.05, 0.1]]) {
  let flying = 0, most = 0;
  const run = await G.runReads(fresh(12), { system, roomUsd, limits: fast, ask: async () => { flying++; most = Math.max(most, flying); await new Promise((r) => setTimeout(r, 1)); flying--; return answer(usd); } });
  ok(run.usd <= roomUsd + 1e-9 && most <= L.concurrency, `$${roomUsd} a night at $${usd} a read: $${run.usd} spent`);
  if (roomUsd === 0.05) eq(run.asked, 0, "no room for one read: none is asked");
}
// Timeouts may be billed: each counts at the full price, and a dead night stops.
const dead = await G.runReads(fresh(12), { system, roomUsd: 1.5, limits: fast, ask: async () => { throw new Error("The operation timed out"); } });
ok(dead.read === 0 && dead.usd <= 1.5 && dead.asked < 12 && dead.stopped === "the first reads all failed", "timeouts count at the full price and end the night");
const broke = await G.runReads(fresh(12), { system, roomUsd: 1.5, limits: fast, ask: async () => { throw Object.assign(new Error("Claude HTTP 402 (billing_error)"), { status: 402, stop: true }); } });
ok(broke.asked <= 2 && broke.usd === 0 && /402/.test(broke.stopped), "no credit: stop at once, nothing charged");
let clock = 0;
const slow = await G.runReads(fresh(12), { system, roomUsd: 1.5, nowMs: () => clock, ask: async () => { clock += 100_000; return answer(0.02); } });
ok(slow.asked < 48 && slow.stopped === "out of time for tonight", "a slow night stops before the step's time limit");
const odd = await G.runReads([mk(1, { reads: {}, msg: msg.replace("Deterministic grade", "Our grade") }), ...fresh(1, 1)], { system, roomUsd: 1.5, limits: fast, ask: async () => answer(0.02) });
eq([odd.unusable, odd.asked], [1, 4], "a question that can't be hidden cleanly is left out whole; the others go on");
await assert.rejects(G.runReads(fresh(1), { system: `${system} The grade is high.`, roomUsd: 1.5, ask: async () => { throw new Error("asked"); } }), /still say/); checks++;
// A read that failed is asked again another night; finished ones are not.
const half = fresh(1);
let calls = 0;
await G.runReads(half, { system, roomUsd: 1.5, limits: fast, ask: async () => { calls++; return calls === 3 ? { usd: 0.02 } : answer(0.02); } });
eq([calls, G.rowDone(half[0]), Object.keys(half[0].reads).length], [4, false, 3], "an unreadable answer is not an answer");
await G.runReads(half, { system, roomUsd: 1.5, limits: fast, ask: async () => { calls++; return answer(0.02); } });
eq([calls, G.rowDone(half[0])], [5, true], "only the missing read is asked again");
const asked = [];
await G.runReads(fresh(3), { system, roomUsd: 1.5, limits: fast, ask: async (q) => { asked.push(q.system === system ? "live" : "hidden"); return answer(0.02); } });
eq([asked.slice(0, 2), asked.filter((x) => x === "live").length, asked.length], [["live", "hidden"], 3, 12], "four reads a stock; one of each kind first, to fill the prompt cache");

// The whole test at the highest price, night after night: never past $6.
let state = G.emptyState(), ledger = { etCost: {} }, nights = 0, date;
for (let i = 0; i < 40 && state.status !== "done"; i++) {
  const nowMs = NOW + i * 86_400_000;
  date = new Date(nowMs).toISOString().slice(0, 10);
  const add = G.addCaptured(state, { rows: fresh(10, i * 10).map((x) => ({ ...x, id: `${date}|${x.sym}`, d: date })) }, { nowMs });
  const spentUsd = G.spentSoFar(state, ledger, null);
  const run = await G.runReads(add.state.rows.filter((x) => !G.rowDone(x)), { system, roomUsd: G.roomToday({ spentUsd, daySpentUsd: 2.5 }), limits: fast, ask: async () => answer(0.1) });
  ledger.etCost[date] = type(run.usd);
  if (i === 1) state = G.finishRun({ ...add.state, spentUsd: 0 }, { date, nowMs, added: add.added, run, spentUsd: 0 }); // a lost total
  else state = G.finishRun(add.state, { date, nowMs, added: add.added, run, spentUsd });
  nights++;
}
const paid = Object.values(ledger.etCost).reduce((a, x) => a + x.types["grader-check"].usd, 0);
ok(state.status === "done" && paid <= 6 && paid > 5.5 && nights <= 6, `the most expensive case stops itself: $${paid.toFixed(2)} in ${nights} nights`);
ok(state.rows.filter(G.rowDone).every((x) => !x.msg && !x.flip) && state.runs.length === nights, "finished rows drop their questions");

// --- when it is done --------------------------------------------------------------------------
const reads = (s, n, b, f, g = {}) => ({ same: { g: g.same || "moderate", s }, nograde: { g: g.nograde || "moderate", s: n }, blind: { g: g.blind || "moderate", s: b }, flip: { g: g.flip || "weak", s: f } });
const book = (n, days, f) => Array.from({ length: n }, (_, i) => { const x = f(i); return { id: `${i}`, d: `2026-12-${10 + (i % days)}`, sym: `Q${i % 30}`, side: "call", total: 7 + (i % 6), live: { g: "moderate", s: x.live ?? 65 }, reads: x.reads }; });
const steady = (i) => ({ live: 65 + (i % 3), reads: reads(66 - (i % 3), 65 + ((i % 5) - 2), 64 + ((i % 5) - 2), 25 + (i % 4)) });
const fin = (n, days, over = {}) => G.whyFinished({ rows: book(n, days, steady) }, { spentUsd: 2, date: "2026-12-30", ...over });
eq([fin(39, 5), fin(40, 4), Boolean(fin(40, 5)), Boolean(fin(56, 3))], [null, null, true, true], "40 stocks over 5 days, or 56 stocks");
eq([fin(5, 2, { spentUsd: 5.85 }), fin(5, 2, { date: "2027-02-13" })], ["the $6 budget is used up", "past the end date"], "or no money, or the end date");
eq(G.finishRun({ ...G.emptyState(), rows: book(40, 5, steady) }, { date: "2026-12-30", why: "x" }).status, "done", "finishing marks the file done");

// --- how the result is read ---------------------------------------------------------------------
const own = G.analyze(book(45, 5, steady));
eq(own.verdict, { ourGrade: "does not move the grade", allConclusions: "does not move the grade", direction: "tells the sides apart" }, "a grader with its own mind");
const yes = G.analyze(book(45, 5, (i) => ({ live: 78, reads: reads(77 + (i % 3), 60 + (i % 7), 52 + (i % 7), 55 + (i % 5), { same: "strong", nograde: "moderate", blind: "moderate", flip: "moderate" }) })));
eq(yes.verdict, { ourGrade: "moves the grade", allConclusions: "moves the grade", direction: "often agrees with both sides" }, "a yes-man");
ok(yes.hideGrade.mean < -10 && yes.hideGrade.hi < 0 && yes.likedBothSides === 100 && yes.flip.mean < 5, "and by how much");
const noisy = G.analyze(book(12, 3, (i) => ({ live: 60, reads: reads(60, i % 2 ? 30 : 85, i % 2 ? 80 : 35, 20) })));
eq([noisy.verdict.ourGrade, noisy.verdict.direction], ["unclear", "unclear"], "too few or too noisy: no verdict");
eq(G.meanRange([{ sym: "A", v: 1 }, { sym: "A", v: 1 }, { sym: "B", v: 4 }], (x) => x.v), { mean: 2, lo: 1, hi: 4, n: 3, stocks: 2 }, "the range redraws whole stocks");
eq(G.analyze(book(20, 4, steady).map((x, i) => ({ ...x, event: i < 5 }))).flip.n, 15, "event trades stay out of the flipped comparison");
eq([G.analyze([]), G.analyze(fresh(3))], [{ n: 0 }, { n: 0 }], "nothing finished, no result");

// --- the public log -------------------------------------------------------------------------------
const log = G.logLines(G.finishRun({ ...G.emptyState(), rows: [...book(41, 5, steady), ...fresh(2)] }, { date: "2026-12-30", added: 3, run: { asked: 4, read: 4, failed: 0, usd: 0.11, stopped: null }, spentUsd: 1 })).join("\n");
ok(/done \(41 stocks over 5 trading days read\); 3 new question\(s\), 4\/4 read\(s\) for \$0\.110; \$1\.11 of \$6\.00 used, 2 waiting/.test(log) && log.includes('"verdict"'), "says what happened and the averages");
ok(!/\bQ\d|\bS\d|MSGX|Example|"side"|\bcalls?\b|\bputs?\b|bullish|bearish/i.test(log), "never a ticker, a side or a question");

// --- the wiring -------------------------------------------------------------------------------------
const KEY = G.GRADER_CHECK_KEY;
ok(isPremiumKey(KEY) && !isBakeOwnedKey(KEY) && SCANNER_OWNERS.includes("grader-check"), "an Owner-only file no build pushes");
eq(keysForScannerOwner("grader-check"), [KEY, "ai-usage.json", "ai-cost-history.json"], "pushed with the AI cost ledger, nothing else");
const setting = ownerSettingDef("AI_GRADER_CHECK");
ok(setting?.scope === "build" && setting.default === true && setting.kind === "switch" && !setting.picks, "a switch in Owner Settings that is not a Top Picks rule");
eq([undefined, "1", "0", "off", "false"].map((v) => G.graderCheckOn({ AI_GRADER_CHECK: v })), [true, true, false, false, false], "and it works");
ok(AI_CALL_TYPE_LABELS[G.GRADER_CHECK_CALL_TYPE], "its spend has a name on the Running costs page");
const daily = readFileSync(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
const at = (s) => { const i = daily.indexOf(s); ok(i > 0 && daily.indexOf(s, i + 1) < 0, `daily.yml has one "${s}"`); return i; };
ok(at("- name: Blind check of the AI grader") > at("- name: Commit verified private-store build") && at("push --owner=grader-check") > at("run: node scripts/grader-check.mjs"), "the check runs after the data and the site are published");
const step = daily.slice(daily.indexOf("- name: Blind check of the AI grader"));
ok(/steps\.flush\.outcome == 'success'/.test(step) && step.split("continue-on-error: true").length === 3 && /timeout-minutes: 12/.test(step), "only after a good flush, and it can't fail the build");
eq(daily.split("grader-check-capture.json").length - 1, 2, "the build and the step name the same file, outside data/");
// Report only: nothing on the live side reads the file or the module's results.
const readers = ["lib", "scripts", "api"].flatMap((d) => readdirSync(new URL(`../${d}/`, import.meta.url), { recursive: true }).filter((f) => /\.m?js$/.test(f)).map((f) => `${d}/${f}`))
  .filter((f) => /grader-check(?:\.json|\.mjs)|GRADER_CHECK_KEY/.test(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"))).sort();
eq(readers, ["lib/data-ownership.mjs", "lib/grader-check.mjs", "lib/owner-settings.mjs", "lib/premium-keys.mjs", "scripts/build.mjs", "scripts/grader-check-smoke.mjs", "scripts/grader-check.mjs"], "only these files know about it");
const build = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
eq([build.split("captureForGraderCheck").length - 1, build.includes(KEY)], [2, false], "the build only hands a copy over");

console.log(`grader-check smoke: ${checks} checks passed`);
