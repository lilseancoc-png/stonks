// Top Picks score bars (lib/score-bars.mjs): the steps add up to the score the
// page shows, puts are turned toward the trade, and the switch removes them.
// Invented symbols only.  node scripts/score-bars-smoke.mjs
import assert from "node:assert/strict";
import vm from "node:vm";
import { scoreBarsFactory } from "../lib/score-bars.mjs";
import { picksScoreBars } from "../lib/site-display.mjs";
import { topPicksMarket } from "../lib/top-picks-market.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { OWNER_PAGE_IDS } from "../lib/owner-access-policy.mjs";
import { renderAppJs } from "./render/app-js.mjs";
import { renderStylesCss } from "./render/styles-css.mjs";

// A pick the way build.mjs makes one: four pillars, option cost, then the market step.
export function samplePick(symbol, side, [fundamentals, technicals, mechanicals, narrative], ivCost, state = "neutral") {
  const four = fundamentals + technicals + mechanicals + narrative, pre = four + ivCost;
  const adjustment = topPicksMarket.score({ ready: true, state, base: topPicksMarket.anchors[state], confirmation: 0 }, { conviction: four, optionAdjusted: pre, side, exposure: 1, tradeFloor: 4, strongBar: 7 });
  const pillar = (score) => ({ score, signals: [] });
  return { symbol, side, total: adjustment.tradeScore, score: adjustment.tradeScore, tradeScore: adjustment.tradeScore, stockConviction: adjustment.stockConviction, optionAdjustedConviction: pre, marketAdjustment: adjustment,
    pillars: { fundamentals: pillar(fundamentals), technicals: pillar(technicals), mechanicals: pillar(mechanicals), narrative: pillar(narrative), timing: { ...pillar(1.5), executionOnly: true }, ivCost: pillar(ivCost) } };
}

export const samplePicks = [
  samplePick("AAA", "call", [2.4, 3.9, 0.3, 1.8], 0.6, "fragile"),
  samplePick("BBB", "put", [-1.7, -3.1, -1.5, -2], -0.2, "fragile"),
  samplePick("CCC", "call", [1.1, 4.5, -0.9, 0.9], 0.6, "fragile"),
  samplePick("DDD", "call", [2.9, 1.5, 0.2, 1.4], -1.2, "risk-off"),
  samplePick("EEE", "put", [0.8, -3.9, -0.8, -2.1], 0.4, "risk-off"),
];

if (process.argv[1]?.endsWith("score-bars-smoke.mjs")) {
  let n = 0;
  const ok = (v, m) => { assert.ok(v, m); n++; };
  const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
  const B = scoreBarsFactory();

  for (const p of samplePicks) {
    const r = B.read(p), sum = Object.values(r.parts).reduce((a, b) => a + b, 0);
    ok(Math.abs(sum - r.net) < 0.11, `${p.symbol}: the steps add up to the score (${sum.toFixed(2)} and ${r.net})`);
    eq([r.total, Math.abs(r.total) === r.net], [p.total, true], `${p.symbol}: the score is the page's own, turned toward the trade`);
    ok(Math.abs(r.up - r.down - sum) < 1e-9);
  }
  const put = B.read(samplePicks[1]), against = B.read(samplePicks[4]);
  ok(put.parts.technicals === 3.1 && put.down === B.read(samplePicks[1]).down, "a bearish read supports a put");
  ok(against.parts.fundamentals < 0 && against.parts.option < 0, "good fundamentals and a dear option work against a put");
  ok(B.read(samplePicks[3]).parts.market < 0, "a risk-off market takes from a call");
  ok(B.read({ ...samplePicks[0], side: "put" }).net > 0, "a record that keeps a put's strength above zero still reads left to right");
  eq(B.read({ symbol: "X", total: 5 }), null, "a pick without its parts draws nothing");
  eq([B.read({ symbol: "X", side: "call", pillars: {} }), B.read({ symbol: "X", side: "call", total: 6, pillars: { fundamentals: { signals: [] } } }), B.read(null)], [null, null, null], "no pillar scores, no bar");
  const old = B.read({ symbol: "OLD", side: "call", total: 6, pillars: { fundamentals: { score: 2 }, technicals: { score: 3 }, ivCost: { score: 0.5 } } });
  eq([old.parts.option, old.parts.market, old.parts.narrative], [0.5, 0.5, 0], "an older record: whatever is left over is the market step");

  const html = B.html(samplePicks);
  eq([...html.matchAll(/data-sb-open="([A-Z]+)"/g)].map((m) => m[1]), [...samplePicks].sort((a, b) => Math.abs(b.total) - Math.abs(a.total)).map((p) => p.symbol), "strongest first");
  ok(/Call or put <\/em>4</.test(html) && /Strong <\/em>7</.test(html) && /Dashed lines: 4 call or put, 7 strong/.test(html), "the page's own score lines");
  ok(!/Call or put|Dashed/.test(B.html([{ symbol: "OLD", side: "call", total: 6, pillars: { fundamentals: { score: 6 } } }])), "no lines when the record has none");
  eq(B.html([]), "", "no picks, no card");
  eq(B.html([{ symbol: "X", total: 1 }]), "");
  ok(!/NaN|undefined|Infinity|-0\.0/.test(html), "clean numbers");
  for (const m of html.matchAll(/(?:left|right|width):(-?[\d.]+)%/g)) assert.ok(Number(m[1]) >= 0 && Number(m[1]) <= 100.01, `inside the track: ${m[0]}`);
  for (const p of samplePicks) ok(html.includes(`<b>${p.total > 0 ? "+" : ""}${p.total.toFixed(1)}</b>`), `${p.symbol}: the table shows the page's score`);
  ok(!/<script|onerror/.test(B.html([{ ...samplePicks[0], symbol: '<script>"' }])), "symbols are escaped");
  ok(/ open><summary>/.test(B.html(samplePicks, true)) && !/ open><summary>/.test(html), "an opened table stays open");

  // Owner only, no request of its own, and a switch.
  ok(OWNER_PAGE_IDS.includes("picks"), "Top Picks is an Owner page");
  ok(!/fetch\(|localStorage|XMLHttpRequest/.test(scoreBarsFactory.toString()));
  const app = renderAppJs({}), css = renderStylesCss();
  const calls = [...app.matchAll(/SCORE_BARS\.html\(/g)].length;
  ok(calls === 1 && /var SCORE_BARS = \(function scoreBarsFactory/.test(app) && /\.score-bars \{/.test(css), "drawn in one place, on the Top Picks page");
  ok(picksScoreBars({}) && !picksScoreBars({ PICKS_SCORE_BARS: "0" }) && !picksScoreBars({ PICKS_SCORE_BARS: "off" }));
  eq([ownerSettingDef("PICKS_SCORE_BARS").scope, ownerSettingDef("PICKS_SCORE_BARS").default], ["build", true], "Owner Settings has the switch");
  const was = process.env.PICKS_SCORE_BARS;
  process.env.PICKS_SCORE_BARS = "0";
  const off = renderAppJs({}), offCss = renderStylesCss();
  if (was === undefined) delete process.env.PICKS_SCORE_BARS; else process.env.PICKS_SCORE_BARS = was;
  new vm.Script(off);
  ok(/var SCORE_BARS = null;/.test(off) && !/scoreBarsFactory/.test(off) && !/score-bars/.test(offCss), "off leaves no code and no style behind");
  console.log(`score-bars-smoke: ${n} checks passed`);
}
