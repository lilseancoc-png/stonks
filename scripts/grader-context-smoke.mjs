// Smoke test for the AI grader's full-picture blocks (lib/grader-context.mjs)
// and their wiring in scripts/build.mjs. Offline, no AI, no network.
// Run: node scripts/grader-context-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  graderNewsEvents, newsGraderLines, valuationGraderLines, marketGraderLines, enginesGraderLines, graderContextBlock,
  GRADER_NEWS_MAX,
} from "../lib/grader-context.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const NOW = Date.parse("2026-12-01T16:00:00Z");
const iso = (daysAgo) => new Date(NOW - daysAgo * 86400000).toISOString();
const r = { sym: "ABC", data: { spot: 100 } };

// ---- news ----
const ev = (o) => ({ type: "guidance", surprise: -2, horizon: "days", confidence: "high", impact: "high", title: "ABC cuts its outlook", at: iso(1), ...o });
t("news: picks only in-force, on-topic, material events", () => {
  const list = [
    ev({}),
    ev({ title: "old one", at: iso(9) }),                                 // days event past 7 days
    ev({ title: "lasting", horizon: "quarters", at: iso(40) }),           // quarters event inside 90 days
    ev({ title: "low conf", confidence: "low" }),
    ev({ title: "off topic", offTopic: true }),
    ev({ title: "other type", type: "other" }),
    ev({ title: "low impact", impact: "low", review: false }),
    ev({ title: "flagged", impact: "low", review: true, surprise: 0 }),
  ];
  const got = graderNewsEvents(list, { nowMs: NOW }).map((e) => e.title);
  assert.deepEqual(got.sort(), ["ABC cuts its outlook", "flagged", "lasting"].sort());
});
t("news: capped and deduplicated", () => {
  const list = Array.from({ length: 9 }, (_, i) => ev({ title: `event ${i}` })).concat([ev({ title: "event 0" })]);
  assert.equal(graderNewsEvents(list, { nowMs: NOW }).length, GRADER_NEWS_MAX);
});
t("news: priced-in check and the against-the-trade line", () => {
  // stock -1% after SPY flat; surprise -2 needs 2 x 1.5 x vol(2%) = 6%: not priced.
  const L = newsGraderLines(r, "call", { events: [ev({})], moveOf: () => ({ stock: -1, spy: 0 }), volPct: 2, nowMs: NOW });
  assert.equal(L.length, 2);
  assert.match(L[0], /^NEWS EVENTS ON ABC/);
  assert.match(L[0], /not priced in yet/);
  assert.match(L[0], /context|facts, not a vote/);
  assert.match(L[1], /A call here runs against bad news/);
  // A put on the same bad news: no warning line.
  assert.equal(newsGraderLines(r, "put", { events: [ev({})], moveOf: () => ({ stock: -1, spy: 0 }), volPct: 2, nowMs: NOW }).length, 1);
  // Already priced (stock -8% after SPY): no warning on the call either.
  const P = newsGraderLines(r, "call", { events: [ev({})], moveOf: () => ({ stock: -8, spy: 0 }), volPct: 2, nowMs: NOW });
  assert.equal(P.length, 1);
  assert.match(P[0], /priced in/);
});
t("news: older lasting events from the log, no duplicates", () => {
  const long = [{ type: "contract", surprise: 1, at: iso(20), title: "ABC wins a big order", priced: "partly" }, { type: "guidance", surprise: -2, at: iso(1), title: "ABC cuts its outlook", priced: "no" }];
  const L = newsGraderLines(r, "put", { events: [ev({})], long, nowMs: NOW });
  assert.match(L[0], /earlier, lasting: Contract or order/);
  assert.equal((L[0].match(/ABC cuts its outlook/g) || []).length, 1);
});
t("news: nothing in force = no block", () => {
  assert.deepEqual(newsGraderLines(r, "call", { events: [], long: [], nowMs: NOW }), []);
});

// ---- valuation ----
const row = { symbol: "ABC", umbrella: { base: { clean: 130, today: 120, lifted: 140, stress: 80, chanceAbove: 62 }, odds: { rates: { worse: 30, lifted: 20 }, legal: { worse: 10, lifted: 5 }, geo: { worse: 40, lifted: 0 } }, exposure: { rates: { applies: true }, geo: { applies: false } } } };
t("valuation: values against today's price, worries by odds", () => {
  const L = valuationGraderLines(r, "call", { row, calc: { value: 110, street: 125, used: ["dcf", "peers"], impliedG1: 14.2, inputG1: 9 }, asOf: "2026-11-30T21:10:00Z", spot: 100 });
  assert.equal(L.length, 1);
  assert.match(L[0], /^VALUATION ON ABC/);
  assert.match(L[0], /blended value \$110 \(\+10\.0% vs \$100/);
  assert.match(L[0], /analysts' average target \$125/);
  assert.match(L[0], /implies 14\.2% first-year revenue growth against 9\.0%/);
  assert.match(L[0], /umbrella value \$120/);
  assert.match(L[0], /rates higher for longer 30%/);
  assert.doesNotMatch(L[0], /Taiwan/, "a worry that does not apply is left out");
  assert.doesNotMatch(L[0], /a legal or governance hit/, "a worry under 15% is left out");
  assert.match(L[0], /not as its direction/);
});
t("valuation: a call far above value asks for a catalyst; a put does not", () => {
  const calc = { value: 60, used: ["dcf"] };
  assert.match(valuationGraderLines(r, "call", { calc, spot: 100 })[0], /a call is paying up/);
  assert.doesNotMatch(valuationGraderLines(r, "put", { calc, spot: 100 })[0], /paying up/);
  assert.match(valuationGraderLines(r, "put", { calc: { value: 150 }, spot: 100 })[0], /models call cheap/);
});
t("valuation: no row and no value = no block", () => {
  assert.deepEqual(valuationGraderLines(r, "call", {}), []);
  assert.deepEqual(valuationGraderLines(r, "call", { row: { umbrella: { error: "x" } }, calc: null, spot: 100 }), []);
});

// ---- market ----
t("market: cell, Bottom tracker and fall odds", () => {
  const L = marketGraderLines("call", {
    regime: { cell: "chop-stressed", cellLabel: "Choppy, stressed", era: "elevated", transition: false, daysSinceSwitch: 4 },
    risk: { bt: "stress", f10_3: 0.21, f10_6: 0.33, f20_12: 0.12, oa: "2026-11-28", dec: 0, low6: 0.5 },
  });
  assert.equal(L.length, 1);
  assert.match(L[0], /Choppy, stressed \(elevated volatility era, 4 sessions/);
  assert.match(L[0], /mostly cash/);
  assert.match(L[0], /not proven/);
  assert.match(L[0], /no bottom signs yet/);
  assert.match(L[0], /3 months 21%/);
  assert.doesNotMatch(L[0], /low holding/, "the low-holds odds only inside a decline");
  assert.deepEqual(marketGraderLines("put", {}), []);
});

// ---- engines ----
t("engines: same and opposite side, closes, rank", () => {
  const open = [
    { symbol: "ABC", engine: "reversion", setup: "oversold-bounce", side: "call", entryDate: iso(3), optionPnlPct: 4.2, contract: { structure: "shares" } },
    { symbol: "ABC", engine: "technicals", setup: "breakdown", side: "put", entryDate: iso(2) },
    { symbol: "ABC", engine: "macro", side: "put", shadow: true },
    { symbol: "XYZ", engine: "flow", side: "call" },
  ];
  const closed = [
    { symbol: "ABC", outcome: "win", exitDate: iso(5) }, { symbol: "ABC", outcome: "loss", exitDate: iso(10) },
    { symbol: "ABC", outcome: "void", exitDate: iso(5) }, { symbol: "ABC", outcome: "win", exitDate: iso(45) },
  ];
  const rank = { n: 78, rows: { ABC: { rank: 5, zone: "top" } } };
  const L = enginesGraderLines(r, "call", { open, closed, rank, nameOf: (id) => id.toUpperCase(), isShares: (x) => x.contract?.structure === "shares", nowMs: NOW });
  assert.equal(L.length, 1);
  assert.match(L[0], /REVERSION oversold-bounce long shares/);
  assert.match(L[0], /1 on this trade's side, 1 opposite/);
  assert.match(L[0], /1 win, 1 loss/);
  assert.match(L[0], /rank 5 of 78/);
  assert.doesNotMatch(L[0], /MACRO|XYZ/, "shadow trades and other names are left out");
  assert.match(L[0], /not a vote/);
  assert.deepEqual(enginesGraderLines({ sym: "QQQ" }, "call", { open, closed, rank, nowMs: NOW }), []);
});

t("block join", () => {
  assert.equal(graderContextBlock([]), "");
  assert.equal(graderContextBlock(["A", "", null, "B"]), "\nA\nB");
});

// ---- wiring in build.mjs ----
t("build.mjs: blocks reach the prompt and the cache signature", () => {
  const src = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
  assert.match(src, /fullPicture\(r, tradeSide\) \+\n\s+\(PICKS_ODDS_GRADER \? oddsGraderBlock\(r\) : ""\)/, "after the crowd lines, before the odds");
  assert.match(src, /typeof context\?\.fullPicture === "function" \? context\.fullPicture\(r, side\) : ""/, "hashed into thesisCacheSig");
  assert.match(src, /graderInputs: \(\(\) => \{/, "main passes the inputs");
  assert.match(src, /const valuationLabPrev = PICKS_GRADER_VALUATION \? await readPriorDataJson\(VALUATION_LAB_KEY\) : null;/, "prior valuation read");
  assert.ok(src.indexOf("const valuationLabPrev =") < src.indexOf("const totalChainBytes = await writeChainFiles("), "the prior valuation file is read before the wipe");
  assert.match(src, /graderContext: PICKS_GRADER_CONTEXT_VERSION/, "new trades carry the stamp");
});

console.log(`grader-context-smoke: ${n} passed`);
