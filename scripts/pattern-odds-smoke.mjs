#!/usr/bin/env node
// Smoke test for Pattern lab's trend age and big days (lib/pattern-trend-age.mjs)
// and the Owner irregularity radar (lib/irregularity-radar.mjs). No network.
//   node scripts/pattern-odds-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trendRuns, trendAgeCounts, ageRowFor, currentTrendAges, dayStateOf, dayStates, bigDayOdds, buildPatternOdds, patternOddsEnabled } from "../lib/pattern-trend-age.mjs";
import { buildIrregularityRadar, irregularityRadarEnabled, IRREGULARITY_RADAR_KEY } from "../lib/irregularity-radar.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// A business-day calendar from 2020-01-01.
function cal(n) {
  const out = [];
  let d = Date.parse("2020-01-01T12:00:00Z");
  while (out.length < n) { const w = new Date(d).getUTCDay(); if (w && w !== 6) out.push(new Date(d).toISOString().slice(0, 10)); d += 86400000; }
  return out;
}
// Deterministic noise.
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

// ---- trend runs -------------------------------------------------------------
{
  // 60 flat sessions at 100, 40 rising, 40 falling, 40 rising.
  const t = cal(180);
  const c = [];
  for (let i = 0; i < 60; i++) c.push(100 + (i % 2 ? 0.01 : -0.01));
  for (let i = 0; i < 40; i++) c.push(c[c.length - 1] * 1.01);
  for (let i = 0; i < 40; i++) c.push(c[c.length - 1] * 0.985);
  for (let i = 0; i < 40; i++) c.push(c[c.length - 1] * 1.012);
  const bars = t.map((d, i) => ({ t: d, c: c[i] }));
  const { runs, open } = trendRuns(bars);
  ok(runs.length >= 2, "finished runs found");
  ok(runs[0].leftCensored === true && runs.slice(1).every((r) => !r.leftCensored), "only the first run is left-censored");
  ok(open && open.dir === 1, "open run is up at the end");
  // The run length counts start through the next run's start.
  for (let k = 0; k + 1 < runs.length; k++) eq(runs[k].end, runs[k + 1].start, "runs chain end to start");
  const down = runs.filter((r) => r.dir === -1 && !r.leftCensored);
  ok(down.length === 1 && down[0].len > 30 && down[0].len < 60, "the 40-session fall is one down run");
  ok(open.age > 5 && open.age < 40 && open.leftCensored === false, "the last rise is the open run's age");
  // Too short: no runs.
  eq(trendRuns(bars.slice(0, 30)).runs.length, 0, "under 50 closes gives no runs");
  ok(trendRuns(bars.slice(0, 30)).open === null, "under 50 closes gives no open run");
}
// Odds counting by age.
{
  const runs = [{ dir: 1, len: 30 }, { dir: 1, len: 10 }, { dir: 1, len: 50 }, { dir: -1, len: 8 }, { dir: -1, len: 40 }];
  const t = trendAgeCounts(runs, { ages: [5, 10, 20, 40], ahead: 20 });
  eq(t.up.runs, 3, "three up runs");
  eq(t.up.ages[0], { age: 5, n: 3, lasted: 2, pct: 66.7 }, "age 5: 3 alive, 30 and 50 reach 25");
  eq(t.up.ages[1], { age: 10, n: 3, lasted: 2, pct: 66.7 }, "age 10: 30 and 50 reach 30");
  eq(t.up.ages[2], { age: 20, n: 2, lasted: 1, pct: 50 }, "age 20: only 50 reaches 40");
  eq(t.up.medianLen, 30, "median of 10, 30, 50");
  eq(t.down.ages[3], { age: 40, n: 1, lasted: 0, pct: 0 }, "down age 40: 1 alive, none lasts");
  eq(ageRowFor(t, 1, 33)?.age, 20, "a 33-session trend reads the 20 row");
  eq(ageRowFor(t, 1, 4), null, "a 4-session trend reads no row");
}
// The committed research table: shape and the probe's headline numbers.
{
  const table = JSON.parse(readFileSync(new URL("../research/pattern-lab/trend-age.json", import.meta.url), "utf8"));
  eq(table.halves.length, 2, "two halves");
  for (const h of table.halves) for (const d of ["up", "down"]) {
    ok(h.table[d].runs > 10000, `${h.label} ${d}: over 10,000 runs`);
    ok(h.table[d].ages.every((a) => a.n > 0 && a.pct >= 0 && a.pct <= 100), `${h.label} ${d}: every age has a count`);
  }
  // Roadmap probe p9: up-trends 68-70% at age 5-20 in both halves.
  for (const h of table.halves) for (const a of h.table.up.ages.filter((x) => x.age <= 20)) ok(a.pct >= 67 && a.pct <= 71.5, `up ${h.label} age ${a.age}: ${a.pct}% in the probe's 68-70% band`);
  // Down-trends fade with age: 40-60 below age 5 in both halves.
  for (const h of table.halves) ok(h.table.down.ages.find((x) => x.age === 40).pct < h.table.down.ages.find((x) => x.age === 5).pct, `down ${h.label}: age 40 below age 5`);
  // Current reads.
  const t = cal(300);
  const bars = t.map((d, i) => ({ t: d, c: 100 * Math.pow(1.002, i) }));
  const cur = currentTrendAges({ AAA: bars, SPY: bars }, table, { isFund: (s) => s === "SPY" });
  eq(cur.length, 1, "funds are left out");
  eq(cur[0].dir, "up", "steady rise is an up-trend");
  ok(cur[0].ageAtLeast === true, "a trend running since the start is marked at least");
  eq(cur[0].odds.length, 2, "odds from both halves");
  ok(cur[0].odds.every((o) => o.age === 150), "a 250-session trend reads the 150 row");
}

// ---- big days ---------------------------------------------------------------
{
  eq(dayStateOf(-2), "bigDown", "-2 is big down");
  eq(dayStateOf(-1.5), "bigDown", "-1.5 is big down (right-closed, as pandas.cut)");
  eq(dayStateOf(-1.4), "down", "-1.4 is down");
  eq(dayStateOf(0), "flat", "0 is flat");
  eq(dayStateOf(1.5), "up", "+1.5 is up (right-closed)");
  eq(dayStateOf(1.6), "bigUp", "+1.6 is big up");
  eq(dayStateOf(NaN), null, "NaN has no state");
  const t = cal(800);
  const r = rng(7);
  let c = 100;
  const bars = t.map((d) => { c *= 1 + (r() - 0.5) * 0.02; return { t: d, c }; });
  const days = dayStates(bars);
  eq(days.length, 800 - 1 - 20, "a state from the 21st return on");
  // z uses the 20 returns before the day, sample standard deviation.
  {
    const rets = []; for (let i = 1; i < bars.length; i++) rets.push(bars[i].c / bars[i - 1].c - 1);
    const prior = rets.slice(0, 20), m = prior.reduce((a, x) => a + x, 0) / 20;
    const sd = Math.sqrt(prior.reduce((a, x) => a + (x - m) ** 2, 0) / 19);
    ok(Math.abs(days[0].z - rets[20] / sd) < 1e-12, "z matches the probe's rolling(20).std().shift(1)");
  }
  const b = bigDayOdds(bars);
  eq(b.halves.length, 2, "two halves");
  const total = b.halves.reduce((a, h) => a + h.all.n, 0);
  eq(total, days.length - 1, "every day but the last has a next day");
  for (const h of b.halves) eq(h.states.reduce((a, s) => a + s.n, 0), h.all.n, "states add up to all days");
  ok(b.today && b.today.date === t[t.length - 1], "today is the last session");
  ok(bigDayOdds(bars.slice(0, 100)).unavailable, "short history is unavailable");
  const off = buildPatternOdds({ enabled: false });
  ok(off.off === true, "switch off says so");
  ok(patternOddsEnabled({ PATTERN_LAB_ODDS: "0" }) === false && patternOddsEnabled({}) === true, "PATTERN_LAB_ODDS switch");
  const none = buildPatternOdds({ research: null, indexBars: { SPY: bars, QQQ: bars } });
  ok(none.trendAge.unavailable && !none.bigDays.symbols.SPY.unavailable, "missing table leaves big days working");
}

// ---- irregularity radar -----------------------------------------------------
{
  const t = cal(260);
  const r = rng(11);
  const syms = ["A1", "A2", "A3", "A4", "A5", "B1", "B2", "B3", "B4", "B5", "FND"];
  const group = (s) => (s.startsWith("A") ? "Tech" : s.startsWith("B") ? "Energy" : "Fund");
  const mk = [], ga = [], gb = [];
  for (let i = 0; i < t.length; i++) { mk.push((r() - 0.5) * 0.02); ga.push((r() - 0.5) * 0.01); gb.push((r() - 0.5) * 0.01); }
  const bars = {};
  for (const s of syms) {
    let c = 50, rows = [];
    for (let i = 0; i < t.length; i++) {
      let ret = mk[i] + (s.startsWith("A") ? ga[i] : gb[i]) + (r() - 0.5) * 0.01;
      // A1 and A2 move together closely, then break apart in the last 5 sessions.
      if (s === "A2") ret = rows.length ? (bars.A1?.[i]?.ret ?? ret) : ret;
      let v = 1e6 * (0.9 + r() * 0.2);
      if (s === "B3" && i === t.length - 2) { ret = -0.15; v = 5e6; } // a stock-only shock on big volume
      if (s === "B4" && i === t.length - 1) v = 4e6; // volume only
      if (s === "A2" && i >= t.length - 5) ret = (bars.A1[i].ret) + 0.012; // A2 runs ahead of A1
      c *= 1 + ret;
      rows.push({ t: t[i], c, v, ret });
    }
    bars[s] = rows;
  }
  const news = [{ sym: "B3", at: t[t.length - 3] + "T13:00:00Z", type: "guidance", title: "B3 cuts outlook", impact: "high", surprise: -2, src: { kind: "headline", publisher: "Wire" } }];
  const out = buildIrregularityRadar({ barsBySym: bars, groupOf: group, isFund: (s) => s === "FND", news, earningsBySym: { B4: [t[t.length - 1]] }, builtAtIso: t[t.length - 1] + "T21:00:00Z" });
  eq(out.asOf, t[t.length - 1], "as of the last session");
  eq(out.counts.stocks, 10, "ten stocks, the fund apart");
  const shock = out.shocks.find((x) => x.symbol === "B3");
  ok(shock && shock.date === t[t.length - 2] && shock.zSector < -4 && shock.zMarket < -4, "B3's -15% day is a stock-only shock");
  ok(shock.explained && shock.news[0].title === "B3 cuts outlook", "the shock links the news the day before");
  ok(out.shocks.every((x) => Math.max(Math.abs(x.zSector), Math.abs(x.zMarket)) >= 4 && Math.min(Math.abs(x.zSector), Math.abs(x.zMarket)) >= 3 && Math.sign(x.zSector) === Math.sign(x.zMarket)), "every shock is 4+ on one measure, 3+ on the other, same sign");
  const v4 = out.volume.find((x) => x.symbol === "B4");
  ok(v4 && v4.volRatio >= 3 && v4.earnings === t[t.length - 1] && v4.explained, "B4's 4x day is listed with its earnings date");
  ok(out.volume.find((x) => x.symbol === "B3" && x.date === t[t.length - 2]), "B3's shock day is also a volume day");
  const pair = out.pairs.find((p) => (p.a === "A1" && p.b === "A2") || (p.a === "A2" && p.b === "A1"));
  ok(pair && pair.corr >= 0.5 && Math.abs(pair.z) >= 3 && /A2 ahead of A1|A1 behind A2/.test(pair.read), "A1 / A2 broke apart with A2 ahead");
  const per = new Map(); for (const p of out.pairs) for (const x of [p.a, p.b]) per.set(x, (per.get(x) || 0) + 1);
  ok([...per.values()].every((n) => n <= 2), "a stock shows in at most two listed pairs");
  ok(out.pairs.every((p) => p.a !== "FND" && p.b !== "FND"), "funds are never in a pair");
  ok(out.shocks.every((x) => x.symbol !== "FND"), "funds are never a shock");
  // Funds still count for volume; no AI, no network fields.
  ok(typeof out.ruleText.shocks === "string" && out.note.includes("no AI"), "rules and note are written");
  ok(irregularityRadarEnabled({ IRREGULARITY_RADAR: "0" }) === false && irregularityRadarEnabled({}) === true, "IRREGULARITY_RADAR switch");
  // Empty input does not throw.
  const empty = buildIrregularityRadar({});
  eq(empty.counts.shocks, 0, "empty input has no shocks");
}

// ---- wiring -----------------------------------------------------------------
ok(isPremiumKey(IRREGULARITY_RADAR_KEY), "the radar file is Owner-only");
ok(OPTIONAL_BAKE_KEYS.includes(IRREGULARITY_RADAR_KEY), "the radar file is an optional bake key");
ok(!isPremiumKey("pattern-recognition.json"), "Pattern lab stays public");
for (const k of ["PATTERN_LAB_ODDS", "IRREGULARITY_RADAR"]) ok(OWNER_SETTINGS.some((s) => s.key === k && s.scope === "build" && s.default === true), `${k} is an Owner Settings build switch`);

console.log(`pattern odds + irregularity radar smoke passed (${checks} checks)`);
