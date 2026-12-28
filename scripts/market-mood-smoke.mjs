// Smoke test for the market mood line (lib/market-mood.mjs). No network, no
// AI, made-up data only. Run: node scripts/market-mood-smoke.mjs
// (source-health-smoke runs it too).
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { MOOD_RULES, MOOD_GAUGES, MOOD_LEVELS, MOOD_ODDS, MOOD_SEED, MOOD_SEED_FROM, marketMoodOn, pairs, moodSources, gaugesOn, updateMoodRows, moodOn, levelOf, moodPayload } from "../lib/market-mood.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";
import { addSessions } from "../lib/us-equity-calendar.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); } catch (err) { console.error(`not ok - ${name}\n${err?.stack || err}`); process.exitCode = 1; }
}
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);
const daysFrom = (d, n) => { const out = [d]; while (out.length < n) out.push(addSessions(out.at(-1), 1)); return out; };

await test("display only: nothing that picks, grades, sizes or trades reads it", () => {
  const allowed = new Set(["lib/market-mood.mjs", "lib/owner-settings.mjs", "scripts/build.mjs", "scripts/market-mood-smoke.mjs", "scripts/market-mood-browser.mjs", "scripts/render/styles-css.mjs", "scripts/render/app-js.mjs"]);
  const readers = [];
  const walk = (dir) => { for (const f of readdirSync(join(ROOT, dir))) { if (f === "node_modules") continue; const p = `${dir}/${f}`; if (statSync(join(ROOT, p)).isDirectory()) walk(p); else if (/\.(?:mjs|js|cjs)$/.test(f) && !allowed.has(p) && /market-mood\.mjs|MARKET_MOOD|fear_?[gG]reed\??\.mood|fearGreedPage|marketMood\b/.test(readFileSync(join(ROOT, p), "utf8"))) readers.push(p); } };
  for (const dir of ["lib", "scripts", "api", "js"]) walk(dir);
  assert.deepEqual(readers, []);
  const build = readFileSync(join(ROOT, "scripts/build.mjs"), "utf8");
  assert.equal(build.match(/\bfearGreedPage\b/g).length, 3, "made once, given to the page and to its file, nothing else");
  assert.equal(build.match(/\bmarketMood\b/g).length, 7, "the mood itself goes nowhere but the log line and the page's copy");
  assert.ok(!/insight-provider|acquireAiSlot|anthropic|fetch\(/i.test(readFileSync(join(ROOT, "lib/market-mood.mjs"), "utf8")), "no AI, no download");
  assert.equal(marketMoodOn({}), true); assert.equal(marketMoodOn({ MARKET_MOOD: "0" }), false);
  const row = OWNER_SETTINGS.find((s) => s.key === "MARKET_MOOD");
  assert.ok(row?.kind === "switch" && row.default === true && row.scope === "build" && !row.picks);
});

await test("the odds and the starting averages are the measured ones", () => {
  assert.deepEqual(MOOD_LEVELS.map((l) => [l.name, l.upTo, l.fall, l.rise]), [["Calm", -0.67, 6, 3], ["Fairly calm", -0.39, 9, 6], ["Normal", -0.06, 13, 10], ["Uneasy", 0.43, 18, 17], ["Fearful", null, 26, 37]]);
  assert.deepEqual([MOOD_ODDS.days, MOOD_ODDS.fall, MOOD_ODDS.rise, MOOD_ODDS.within, MOOD_ODDS.move], [3809, 15, 15, 21, 5]);
  assert.equal(MOOD_SEED_FROM, "2023-12");
  for (const g of MOOD_GAUGES) {
    assert.equal(MOOD_SEED[g].length, 35, `${g}: Dec 2023 to Oct 2026`);
    for (const [n, s, q] of MOOD_SEED[g]) assert.ok(n >= 17 && n <= 23 && q >= (s * s) / n * 0.999, `${g}: ${n} ${s} ${q}`);
  }
  assert.deepEqual([-0.9, -0.67, -0.66, -0.39, -0.1, -0.06, 0, 0.43, 0.44, 3].map(levelOf), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
});

// Made-up closes for every session up to the last one.
const LAST = "2026-12-23", all = daysFrom("2026-08-17", 100).filter((d) => d <= LAST);
const series = (f, days = all) => days.map((d, i) => [d, f(i)]);
const raw = () => ({ vix: series(() => 18), vix3m: series(() => 20), putCall: series((i) => 0.5 + (i % 5) / 10), fearGreed: series(() => 40), hyg: series((i) => 80 - i * 0.05), ief: series(() => 95), baa: series(() => 1.6) });

await test("the five gauges, each with fear upwards", () => {
  const src = moodSources(raw()), g = gaugesOn(LAST, src), n = all.indexOf(LAST);
  near(g.ts, 0.9); near(g.pc, 0.7); near(g.fg, -40); near(g.baa, 1.6);
  near(g.hy, Math.log((80 - (n - 63) * 0.05) / (80 - n * 0.05)), 1e-5); assert.ok(g.hy > 0, "HYG falling behind is fear");
  assert.deepEqual(pairs([["2026-12-23T00:00:00Z", "1"], ["2026-12-22", 2], ["2026-12-23", 3], ["bad", 1], ["2026-12-21", 0], ["2026-12-20", null]]), [["2026-12-22", 2], ["2026-12-23", 3]]);
});

await test("an older value stands in for three sessions (six for the Baa spread), then the gauge is empty", () => {
  const cut = (days, k) => days.slice(0, k ? -k : undefined), r = raw();
  const on = (k) => gaugesOn(LAST, moodSources({ ...r, putCall: cut(r.putCall, k), fearGreed: cut(r.fearGreed, k), ief: cut(r.ief, k), baa: cut(r.baa, k) }));
  assert.ok(MOOD_GAUGES.every((g) => on(3)[g] != null));
  assert.deepEqual(MOOD_GAUGES.map((g) => on(4)[g] == null), [false, true, true, true, false]);
  assert.equal(on(7).baa, null);
  assert.equal(gaugesOn(LAST, moodSources({})).ts, null, "no source at all");
});

await test("the stored days: filled once, the newest ten worked out again, none lost", () => {
  const rows = updateMoodRows(undefined, moodSources(raw()), LAST);
  assert.equal(rows[0][0], MOOD_RULES.start); assert.equal(rows.at(-1)[0], LAST);
  assert.equal(rows.length, daysFrom(MOOD_RULES.start, 60).filter((d) => d <= LAST).length); assert.ok(!rows.some((r) => ["2026-11-26", "2026-12-20"].includes(r[0])), "no holiday, no weekend");
  const r2 = { ...raw(), vix: series(() => 30) }, again = updateMoodRows(rows, moodSources(r2), LAST);
  assert.deepEqual(again.map((r) => r[1]), rows.map((_, i) => (i >= rows.length - 10 ? 1.5 : 0.9)));
  assert.deepEqual(updateMoodRows(rows, moodSources({}), LAST), rows, "a build with every source down keeps what it had");
  const hole = rows.map((r, i) => (i === 5 ? [r[0], r[1], null, r[3], r[4], r[5]] : r));
  near(updateMoodRows(hole, moodSources(raw()), LAST)[5][2], 0.7, 1e-9);
  const next = updateMoodRows(rows, moodSources(raw()), "2026-12-24");
  assert.equal(next.length, rows.length + 1);
});

await test("each gauge against its 36 months, by hand", () => {
  const R = { ...MOOD_RULES, minDays: 40 }, days = daysFrom("2026-11-02", 40).filter((d) => d <= LAST);
  const rows = days.map((d, i) => [d, 0.9 + (i % 3) / 100, 0.6 + (i % 4) / 100, -40 - (i % 5), (i % 7) / 1000, 1.6 + (i % 2) / 100]);
  const seed = Object.fromEntries(MOOD_GAUGES.map((g, j) => [g, Array.from({ length: 35 }, () => [20, 20 * rows[0][j + 1], 20 * rows[0][j + 1] ** 2 + 0.01])]));
  const m = moodOn(rows, LAST, { seed, R });
  MOOD_GAUGES.forEach((g, j) => {
    // Dec 2026: the 35 seed months from Dec 2023, November's rows and December's to the day.
    let n = 0, s = 0, q = 0; for (const [a, b, c] of seed[g]) { n += a; s += b; q += c; } for (const r of rows) { n++; s += r[j + 1]; q += r[j + 1] ** 2; }
    near(m.z[g], (rows.at(-1)[j + 1] - s / n) / Math.sqrt((q - s * s / n) / (n - 1)), 1e-6);
  });
  near(m.score, MOOD_GAUGES.reduce((a, g) => a + m.z[g], 0) / 5);
  // A month later the first seed month has dropped out.
  const jan = [...rows, ["2027-01-04", 0.9, 0.6, -40, 0, 1.6]], spiked = { ...seed, ts: [[20, 20 * 9, 20 * 81], ...seed.ts.slice(1)] };
  near(moodOn(jan, "2027-01-04", { seed: spiked, R }).z.ts, moodOn(jan, "2027-01-04", { seed, R }).z.ts); assert.ok(Math.abs(moodOn(rows, LAST, { seed: spiked, R }).z.ts - m.z.ts) > 0.05);
  assert.equal(moodOn(rows, LAST, { seed: {}, R: { ...R, minDays: 252 } }).score, null, "too little past");
  const far = [...rows.slice(0, -1), [LAST, 99, 0.6, -40, 0, 1.6]];
  assert.equal(moodOn(far, LAST, { seed, R }).z.ts, 4, "clipped");
});

await test("what the page gets: the newest complete day, or nothing when it is old", () => {
  const rows = updateMoodRows([], moodSources(raw()), LAST), m = moodPayload(rows, LAST);
  assert.equal(m.day, LAST); assert.equal(m.levels.length, 5); assert.ok(m.level >= 0 && m.level <= 4); assert.equal(m.says, MOOD_LEVELS[m.level].says);
  assert.equal(m.gauges.find((g) => g.id === "fg").value, 40, "shown as CNN writes it"); assert.ok(m.gauges.every((g) => Number.isFinite(g.z)));
  const gap = (k) => rows.map((r, i) => (i >= rows.length - k ? [r[0], r[1], null, r[3], r[4], r[5]] : r));
  assert.equal(moodPayload(gap(1), LAST).day, "2026-12-22"); assert.equal(moodPayload(gap(5), LAST).day, rows.at(-6)[0]); assert.equal(moodPayload(gap(6), LAST), null);
  assert.equal(moodPayload([], LAST), null);
  for (const l of MOOD_LEVELS) assert.ok(!/\b(buy|sell|long|short|rebound|bottom|top)\b/i.test(l.says), l.says);
  assert.ok(/not say which way/.test(m.note) && /VIX alone/.test(m.note) && /Not used by any pick/.test(m.note));
});

await test("the page: the odds beside the word, the caveat, and hidden without a reading", () => {
  const js = readFileSync(join(ROOT, "scripts/render/app-js.mjs"), "utf8"), html = readFileSync(join(ROOT, "scripts/render/html.mjs"), "utf8");
  assert.ok(/id="mood-section" hidden/.test(html) && html.indexOf('id="mood-section"') < html.indexOf('id="fng-section"'));
  const fn = js.slice(js.indexOf("function renderMarketMood("), js.indexOf("var fngRendered = false;"));
  for (const words of ["fell 5% or more within a month", "rose 5% or more within a month", "not which way they go", "VIX alone gives nearly the same odds", "No pick, grade or trade uses this", "card.hidden = true"]) assert.ok(fn.includes(words), words);
});

console.log(`market-mood-smoke: ${passed} checks passed${process.exitCode ? ", with failures" : ""}`);
