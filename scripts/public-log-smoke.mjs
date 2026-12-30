// Picks stay out of the public build log and out of what a signed-out visitor
// is sent (2026-12-23, lib/public-log.mjs, lib/public-data-policy.mjs).
//   node scripts/public-log-smoke.mjs
// Made-up trades and themes; no network, no AI. It also reads the source of
// every script a GitHub workflow runs, so a new log line that prints a pick's
// name, side, tone or a theme's lists fails here.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { guardPublicLog, publicLogLine, publicLogOn, aiCallNamesStock, HIDDEN_NAME } from "../lib/public-log.mjs";
import { publicDataPayload } from "../lib/public-data-policy.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";

let passed = 0;
const ok = (name, fn) => { try { fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err.stack || err}`); process.exitCode = 1; } };
const root = new URL("../", import.meta.url), read = (p) => readFileSync(new URL(p, root), "utf8");
const names = new Set(["NVDA", "AMD", "QQQ", "NKE", "NOW", "V", "NVDL", "AAA"]);

ok("an Owner-only line loses the stock's name, whatever it says about it", () => {
  for (const line of [
    "    · Chip Export Friction [str 90, active, bearish, conf high] long=— short=AMD,NVDA",
    "    [ai] NKE pick-thesis claude-sonnet in=11325 cached=0 out=1401",
    "Top Picks web research: NVDA call answer had no search behind it",
    "  picks-accuracy: NVDA put left coverage",
    "[engines] extended-hours replay: mark REV-NVDA-call-20261222: no quote | mark MAC-QQQ-P: no quote",
    "  ✓ AMD — bullish (5 articles, 5 with body) · fundamentals strong",
    "  ✓ AMD fundamentals — strong (+3/-1)",
    "[levetf] NVDL dropped", "bearish $AAA ($10.00)", "  LEAPS expirations: NVDA +2, AMD +1", "Storyline read NVDA failed", "    ↻ narrative attempt 1/3 failed (Unexpected token, ...\"longs\":[\"NVDA\"...)",
  ]) {
    const said = publicLogLine(line, names);
    assert.ok(said.includes(HIDDEN_NAME), line); assert.doesNotMatch(said, /\b(?:NVDA|AMD|QQQ|NKE|NVDL|AAA)\b/, said);
  }
});

ok("ordinary lines stand as written", () => {
  for (const line of ["  ✓ NVDA — spot $171.20, 13 expirations", "  ↺ NVDA — reused judgment (headlines unchanged)", "    ⚠ NVDA fundamentals fetch failed: timeout", "  [calls] AMD Q3 summarized", "  ✓ NVDA — 18% bull / 18% bear (28 msgs/24h)", "    [ai] NVDA ticker-judgment claude-haiku in=8870", "Top Picks: 6 names, NOT one stock", ""])
    assert.equal(publicLogLine(line, names), line);
  assert.equal(publicLogLine("bullish NVDA", new Set()), "bullish NVDA"); assert.equal(publicLogLine("bearish at 4 PM ET", new Set(["PM", "ET"])), "bearish at 4 PM ET");
});

ok("the guard works only on a public log, counts, and lets go", () => {
  const said = [], out = { log: (...a) => said.push(a), info() {}, warn: (...a) => said.push(a), error: (...a) => said.push(a) }, plain = out.log;
  const home = guardPublicLog(names, { env: {}, out }); assert.equal(out.log, plain); assert.equal(home.hidden(), 0); assert.ok(!publicLogOn({}) && publicLogOn({ GITHUB_ACTIONS: "true" }));
  const g = guardPublicLog(names, { env: { GITHUB_ACTIONS: "true" }, out });
  const obj = { NVDA: 1 }; out.log("bullish NVDA", obj); out.warn("NVDA fetch failed"); out.error(new Error("storyline NVDA broke"));
  assert.deepEqual(said[0], [`bullish ${HIDDEN_NAME}`, obj]); assert.equal(said[1][0], "NVDA fetch failed"); assert.match(said[2][0], /storyline \(name hidden\) broke[\s\S]*at /);
  assert.equal(g.hidden(), 2); g.restore(); assert.equal(out.log, plain);
  assert.ok(!aiCallNamesStock("pick-thesis") && !aiCallNamesStock("storyline-read") && aiCallNamesStock("ticker-judgment"));
});

ok("no script a workflow runs prints a pick, a side, a tone or a theme's lists", () => {
  const flows = readdirSync(new URL(".github/workflows/", root)).filter((f) => /\.ya?ml$/.test(f)).map((f) => read(`.github/workflows/${f}`)).join("\n");
  const scripts = [...new Set([...flows.matchAll(/scripts\/[a-z0-9-]+\.mjs/g)].map((m) => m[0]))].filter((s) => !/-(?:smoke|browser)\.mjs$/.test(s));
  assert.ok(scripts.includes("scripts/build.mjs") && scripts.length > 10, `${scripts.length} scripts`);
  // Inside ${...} of a console line: a theme's lists, a tone, a verdict or a
  // stance; or a side beside a stock's name. scan-unusual prints the side of
  // public option flow, which every visitor can open.
  const owner = /\$\{[^}]*\b(?:longs|shorts)\.join|\$\{(?:news|take|judgment|ov|n|g|grade|bottomInfo)\.(?:sentiment|verdict|stance)\b/;
  const pick = /\$\{(?:e|p|r|t|pick|trade)\.(?:sym|symbol|tradeId|side)\b/;
  const bad = [];
  for (const s of scripts) read(s).split("\n").forEach((l, i) => {
    if (!/console\.(?:log|info|warn|error)\(|^\s*\(.*\? ` /.test(l)) return;
    if (owner.test(l) || pick.test(l)) bad.push(`${s}:${i + 1} ${l.trim().slice(0, 140)}`);
  });
  assert.deepEqual(bad, []);
  const build = read("scripts/build.mjs");
  assert.match(build, /async function main\(\) \{[\s\S]{0,300}guardPublicLog\(\[\.\.\.TICKERS/, "the bake runs behind the guard");
  assert.doesNotMatch(build, /Response excerpt/);
  // The Update checker reads "SyntaxError" in a build log as a crash, and a
  // theme answer that fails to parse is retried.
  assert.doesNotMatch(build, /narrative JSON parse failed[^\n]*parseErr\.name/);
});

ok("a signed-out visitor is sent no theme, tone, grade or pick", () => {
  const X = "OWNER-ONLY", theme = { name: X, sentiment: "bearish", longs: [X], shorts: [X] };
  for (const key of ["manifest-free.json", "trends.json", "trends-history.json"]) {
    const sent = publicDataPayload(key, { spots: { NVDA: 1 }, narratives: [theme], sectorOverviews: { Technology: { stance: X } }, recentlyEnded: [theme] });
    assert.doesNotMatch(JSON.stringify(sent), new RegExp(X), key); assert.deepEqual(sent.spots, { NVDA: 1 });
  }
  assert.doesNotMatch(JSON.stringify(publicDataPayload("NVDA.json", { autoPick: X, grade: X, news: { paragraph: X, sentiment: X }, fundamentals: { judgment: { verdict: X } } })), new RegExp(X));
  for (const key of ["trends.json", "picks-open.json", "picks-accuracy.json", "auto-picks.json", "stock-picks.json", "leveraged-etfs.json", "sector-rotation.json", "grades.json", "grades-daily.json", "engines.json", "news-storylines.json", "news-events.json", "pick-thesis-cache.json"]) assert.ok(isPremiumKey(key), `${key} is Owner-only`);
});
console.log(`public-log-smoke: ${passed} passed${process.exitCode ? " (with failures)" : ""}`);
