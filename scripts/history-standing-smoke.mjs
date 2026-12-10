// History standing (2026-12-10, lib/history-standing.mjs): where today's
// market readings sit in their own 1-year / 10-year / full history, the
// engines' log-only `hist` tag and the AI grader's HISTORY line. Checks the
// windows, coverage, staleness, the stamp, the line, the switches and that no
// decision code reads the tag. No network.
// Run: node scripts/history-standing-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildHistoryStanding, historyStamp, historyGraderLines, historyTagCounts, historyTagsEnabled,
  historyRows, yoyRows, HISTORY_SERIES, HISTORY_WINDOWS,
} from "../lib/history-standing.mjs";
import { rangeStanding } from "../lib/range-stats.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

// Business-day rows from `from` to `to` with value f(i, date).
function daily(from, to, f) {
  const out = []; let i = 0;
  for (let d = Date.parse(from + "T12:00:00Z"); d <= Date.parse(to + "T12:00:00Z"); d += 86400000) {
    const day = new Date(d).getUTCDay(); if (day === 0 || day === 6) continue;
    const t = new Date(d).toISOString().slice(0, 10);
    out.push({ t, v: f(i++, t) });
  }
  return out;
}
const TODAY = "2026-12-10";

// --- row shapes ---------------------------------------------------------------
eq(historyRows([{ date: "2026-01-02", value: 1 }, { t: "2026-01-01", v: 2 }, { date: "2026-01-03", score: 40 }, { t: "bad", v: 1 }, { t: "2026-01-04", v: "x" }]).map((r) => r.t), ["2026-01-01", "2026-01-02", "2026-01-03"], "mixed shapes cleaned and sorted");
const cpi = []; for (let y = 2020; y <= 2026; y++) for (let m = 1; m <= 12; m++) cpi.push({ t: `${y}-${String(m).padStart(2, "0")}-01`, v: 100 * Math.pow(1.03, y - 2020 + (m - 1) / 12) });
const yy = yoyRows(cpi);
ok(yy.length === cpi.length - 12 && Math.abs(yy[0].v - 3) < 1e-9, "CPI level becomes year-over-year %");

// --- windows and coverage ---------------------------------------------------
// 10-year yield since 1962 rising slowly; fed funds only 3 years; VIX stale.
const y10 = daily("1962-01-02", TODAY, (i) => 2 + (i % 2000) / 1000);
const short = daily("2023-12-01", TODAY, (i) => 5 - i / 1000);
const stale = daily("1990-01-02", "2026-11-01", (i) => 15 + (i % 30));
const st = buildHistoryStanding({ today: TODAY, series: { DGS10: y10, DFF: short, VIX: stale, CPIAUCSL: cpi } });
const r10 = st.rows.find((r) => r.key === "y10");
ok(r10 && r10.windows.y1 && r10.windows.y10 && r10.windows.all, "a long series gets all three windows");
eq(r10.since, "1962-01-02", "since = first row");
const want = rangeStanding(y10, y10[y10.length - 1].v, { to: TODAY });
eq(r10.windows.all.p, Math.round(want.percentile), "full-history percentile is range-stats' rangeStanding");
const rff = st.rows.find((r) => r.key === "ff");
ok(rff && rff.windows.y1 && rff.windows.y10 === null && rff.windows.all === null, "a 3-year series reports no 10-year or full number");
ok(!st.rows.some((r) => r.key === "vix") && st.skipped.some((s) => s.key === "vix" && /stale/.test(s.why)), "a stale series is skipped with a reason");
ok(st.rows.some((r) => r.key === "cpi"), "CPI inflation placed from the level series");
ok(!st.rows.some((r) => r.key === "baa"), "a series with no rows is simply absent");
const future = buildHistoryStanding({ today: "2026-11-30", series: { DGS10: y10 } }).rows[0];
ok(future.date <= "2026-11-30", "rows after today are ignored");

// --- stamp ---------------------------------------------------------------------
const stamp = historyStamp(st);
ok(stamp.v === 1 && Array.isArray(stamp.y10) && stamp.y10.length === HISTORY_WINDOWS.length, "stamp holds one percentile per window");
eq(stamp.ff.slice(1), [null, null], "uncovered windows stamp null");
ok(JSON.stringify(historyStamp(buildHistoryStanding({ today: TODAY, series: Object.fromEntries(HISTORY_SERIES.map((d) => [d.id, d.yoy ? cpi : y10])) }))).length < 260, "a full stamp stays small");
ok(historyStamp(null) === null && historyStamp({ rows: [] }) === null, "nothing in, nothing stamped");

// --- grader line -----------------------------------------------------------------
const [line] = historyGraderLines(st, "call");
ok(/^HISTORY \(/.test(line) && /10-year Treasury yield/.test(line) && /since 1962/.test(line), "the line names the series and how far back");
ok(/Fed funds rate [\d.]+% \(1y \d+(st|nd|rd|th)\)/.test(line), "a short series shows only its 1-year percentile");
ok(/call's 1-2 week hold/.test(line) && /not a signal with a tested edge/.test(line), "the line says it is context, for the trade's side");
ok(/put's/.test(historyGraderLines(st, "put")[0]), "put side wording");
eq(historyGraderLines({ rows: [] }, "call"), [], "no rows, no line");
ok(!/2-year Treasury/.test(historyGraderLines(buildHistoryStanding({ today: TODAY, series: { DGS2: y10 } }), "call").join("")), "series not marked for the grader stay out of the line");

// --- counts and switches ------------------------------------------------------
const counts = historyTagCounts({ open: [{ hist: stamp }], closed: [{ hist: stamp, exitDate: TODAY, outcome: "win" }, { hist: stamp, exitDate: TODAY, outcome: "void" }, { exitDate: TODAY }] });
eq([counts.tagged, counts.closed, counts.ready], [3, 1, false], "tag counts skip void closes and untagged trades");
ok(historyTagsEnabled({}) && !historyTagsEnabled({ ENGINES_HISTORY_TAGS: "0" }) && !historyTagsEnabled({ ENGINES_HISTORY_TAGS: "off" }), "ENGINES_HISTORY_TAGS: on unless 0/off");
for (const k of ["ENGINES_HISTORY_TAGS", "PICKS_GRADER_HISTORY"]) ok(OWNER_SETTINGS.some((d) => d.key === k && d.default === true), `${k} is an Owner Settings switch, on by default`);
ok(OWNER_SETTINGS.find((d) => d.key === "PICKS_GRADER_HISTORY").impact === "high", "the grader switch is marked big impact");

// --- wiring: stamped after the book, never read by a decision ----------------
const idx = src("lib/engines/index.mjs");
ok(idx.indexOf("t.hist = { ...histTag }") > idx.indexOf("const out = stepBook(state, record, stepInput)"), "history tags are written after the book step");
for (const f of ["lib/engines/book.mjs", "lib/engines/signals.mjs", "lib/engines/learn.mjs", "lib/engines/allocator.mjs", "lib/engines/contracts.mjs", "lib/engines/macro.mjs", "lib/webull-mirror.mjs", "lib/trade-instructions.mjs"]) {
  ok(!/historyNow|history-standing|historyStamp|\.hist\??\.(y10|y2|ff|crv|baa|hy|nfci|usd|cpi|vix|fg)\b/.test(src(f)), `${f} reads no history tag`);
}
const build = src("scripts/build.mjs");
ok(/historyNow: historyStandingNow,/.test(build) && /gi\.history = historyStandingNow/.test(build), "the bake hands the standing to the engines and the grader");
ok(/on\.history && gi\.history/.test(build), "the grader line sits behind its switch");
ok(/"history"\]\.join/.test(src("lib/top-picks-config.mjs")), "the grader context stamp names the history line (Track Record divider)");
ok(src("scripts/render/app-js.mjs").includes("2026-12-10-full:crowd,news,valuation,market,engines,chart,history"), "the Track Record has a note for the new grader context");
ok(!/fetch\(|gemini|generateContent|recordAiUsage/i.test(src("lib/history-standing.mjs")), "no network or AI in the module");

console.log(`history-standing-smoke: ${n} checks pass`);
