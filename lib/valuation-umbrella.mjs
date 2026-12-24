// Valuation umbrella (2026-11-30, Owner-only, display only): the macro,
// policy and legal worries that sit over a stock's value, priced in with
// stated odds.
//
// The Valuation lab values a stock on the analysts' path with today's 10-year
// yield, and every policy, legal and rate-path dial starts at zero, so its
// headline is the value with every worry lifted. The umbrella adds seven
// factors on top of the lab's own inputs:
//
//   rates      Rates path: higher for longer / as priced / cuts come
//   financing  Financing squeeze: credit tightens / as now / credit eases
//   policy     Policy and export rules: tighter / as now / eased
//   legal      Legal and governance: a loss or a governance hit / as now / overhang lifts
//   demand     Demand and margins: demand breaks / intact / beats (the gate)
//   geo        Geopolitical tail (chip supply chain only): a Taiwan shock / none
//   trends     Trends in money and prices (2026-12-01, lib/valuation-trends.mjs):
//              go against it / stall / go its way. A year more of the
//              stock's trends (hyperscaler capex by role, its own money
//              raising, its sector's money flow, its price trend); the
//              market's rate, spread and bond-sale trends tilt the rates and
//              financing odds instead.
//
// Each factor has states that move the lab's inputs (and, for a legal loss,
// take cash off each share), and odds for each state. The bake sets the odds
// by written rules from data the build already has (Kalshi Fed odds, the
// 2-year yield over fed funds, CPI, the junk-bond spread, the Booms & busts
// credit read and AI buildout stage, Federal Register rules tagged to the
// stock, prediction-market lines linked to it, the labeled big news, the SEC
// revenue split and the SEC loss-contingency numbers). The Owner can change
// any odds on the page (kept on that device).
//
// From the values of every combination of states it gives:
//   clean    every factor as now: the lab's own value (the analysts' path)
//   today    the Mingstreet value: each combination weighted by its odds
//   lifted   every worry lifted with demand intact (the rebound case)
//   stress   every worry comes true
// with the step-by-step bridge from clean to today, the odds the price
// implies (for each factor alone and for all at once), the chance the value
// is above the price, what would change it, and the "why it is priced this
// way, where we sit against the analysts" read.
//
// One pure factory (valuationUmbrellaFactory, given the lab factory's object)
// is used by the bake, the page (pasted with toString(), so the factory keeps
// to plain ES5 with no backslashes, backticks or outside names, comments
// included) and the MCP value_stock tool. The Node helpers below the factory
// build each stock's exposures and odds, read the SEC loss-contingency
// frames once a week, and keep the daily Owner-only log for the three-month
// check. No AI. Changes no pick, grade, gate or engine. Kill switch
// VALUATION_UMBRELLA=0 (Owner Settings).

import { TOPIC_RULES } from "./policy-news/federal-register.mjs";
import { governanceFromFlags } from "./filing-flags.mjs";
import { TREND_RULES } from "./valuation-trends.mjs";
const TRENDS_FIN_CAP = TREND_RULES.finTrendCap;

export const VALUATION_UMBRELLA_KEY = "valuation-umbrella.json";
export const VALUATION_UMBRELLA_VERSION = 4;

export function valuationUmbrellaEnabled(env = process.env) {
  return !/^(?:0|false|off|no)$/i.test(String(env?.VALUATION_UMBRELLA ?? "1").trim());
}

export function valuationUmbrellaFactory(lab) {
  function fin(x) { return typeof x === "number" && isFinite(x); }
  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
  function r1(x) { return fin(x) ? Math.round(x * 10) / 10 : null; }
  function r2(x) { return fin(x) ? Math.round(x * 100) / 100 : null; }
  function copy(o) { var out = {}; for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k]; return out; }
  function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
  function money(x) { return fin(x) ? "$" + (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString("en-US") : x.toFixed(2)) : "n/a"; }
  function pct0(x) { return fin(x) ? Math.round(x) + "%" : "n/a"; }
  function signed(x) { return fin(x) ? (x > 0 ? "+" : "") + x.toFixed(1) + "%" : "n/a"; }

  // State ids are the same for every factor; the labels differ. "lifted" on
  // the demand factor is "beats"; the geopolitical tail has no lifted state.
  var STATES = ["worse", "now", "lifted"];
  var FACTORS = [
    { key: "rates", label: "Rates path", states: { worse: "Higher for longer (+50bp)", now: "As priced today", lifted: "Cuts come (-50bp)" },
      trigger: { worse: "Hot inflation prints or a hawkish Fed push the 10-year up half a point.", lifted: "Cooling inflation and Fed cuts take the 10-year down half a point." } },
    { key: "financing", label: "Financing squeeze", states: { worse: "Credit tightens", now: "Credit as now", lifted: "Credit eases" },
      trigger: { worse: "Junk-bond spreads widen, lenders pull back from debt-funded building, or the AI buildout shows more bust signs.", lifted: "Spreads tighten and debt markets reopen for the builders and their customers." } },
    { key: "policy", label: "Policy and export rules", states: { worse: "Rules tighten", now: "Rules as now", lifted: "Rules ease" },
      trigger: { worse: "New export curbs, tariffs or a regulation that cuts sales or adds cost.", lifted: "Licenses granted, a trade deal, or a rule rolled back." } },
    { key: "legal", label: "Legal and governance", states: { worse: "A loss or a governance hit", now: "As now", lifted: "Overhang lifts" },
      trigger: { worse: "A ruling, fine or settlement above the reserve, or a leadership or accounting problem.", lifted: "A settlement inside the reserve, a dismissal, or a clean leadership change." } },
    { key: "demand", label: "Demand and margins", states: { worse: "Demand breaks", now: "Intact (analysts' path)", lifted: "Beats" },
      trigger: { worse: "Orders or guidance cut, estimates revised down, margins squeezed.", lifted: "Guidance raised and estimates revised up with margins holding." } },
    { key: "geo", label: "Geopolitical tail", states: { worse: "Taiwan shock", now: "No shock", lifted: "No shock" },
      trigger: { worse: "A blockade or conflict around Taiwan stops chip supply.", lifted: "Tension fades (no change to the value: the tail is already small)." } },
    { key: "trends", label: "Trends in money and prices", states: { worse: "Trends go against it", now: "Trends stall", lifted: "Trends go its way" },
      trigger: { worse: "Another year of the trends that hurt it, or the ones that help it turn half back (see the trends card).", lifted: "Another year of the trends that help it, or the ones that hurt it turn half back (see the trends card)." } }
  ];
  var KEYS = FACTORS.map(function (f) { return f.key; });

  function factorDef(key) { for (var i = 0; i < FACTORS.length; i++) if (FACTORS[i].key === key) return FACTORS[i]; return null; }

  // Input changes for one factor in one state. d = the lab inputs the
  // umbrella starts from; x = the factor's exposure from the bake.
  function deltas(row, d, key, state, x) {
    var e = x || {}, add = {}, cash = 0;
    if (state === "now") return { add: add, cash: 0 };
    var f = row.facts || {};
    // The same US share the lab's policy dial uses (0.6 when unknown), so a
    // share of total revenue converts to the lab's share of foreign sales.
    var nonUs = fin(f.usShare) ? 1 - clamp(f.usShare, 0, 1) : 0.4;
    if (key === "rates") {
      if (state === "worse") { add.rateShiftBp = 50; add.creditSpread = 0.25; }
      else { add.rateShiftBp = -50; add.creditSpread = -0.25; }
    } else if (key === "financing") {
      var k = fin(e.exposure) ? clamp(e.exposure, 0, 1) : 0;
      if (state === "worse") { add.creditSpread = 1.5 * k; add.erp = 0.75 * k; if (e.demandLinked) { add.g1 = -3 * k; add.epsGrowth = -3 * k; } }
      else { add.creditSpread = -0.25 * k; add.erp = -0.25 * k; }
    } else if (key === "policy") {
      if (state === "worse") {
        if (fin(e.atRisk) && e.atRisk > 0 && nonUs >= 0.01) add.tradeHitPct = clamp(e.atRisk * 100 / nonUs, 0, 50);
        // A stated sales hit (a sized report, or the China line in the SEC
        // split) bigger than the lab's foreign-sales dial can carry: the rest
        // comes off first-year growth.
        if ((e.atRiskFrom === "news" || e.atRiskFrom === "china") && fin(e.atRisk)) {
          var left = e.atRisk * 100 - (add.tradeHitPct || 0) * nonUs;
          if (left >= 0.5) add.g1 = -Math.min(30, Math.round(left * 10) / 10);
        }
        if (fin(e.tariffPp) && e.tariffPp > 0) add.tariffPp = e.tariffPp;
        if (fin(e.ruleHitPct) && e.ruleHitPct > 0) add.epsShock = -e.ruleHitPct;
        if (e.erp) add.erp = e.erp;
      } else {
        if (fin(e.regain) && e.regain > 0) add.g1 = e.regain * 100;
        if (fin(e.ruleLiftPct) && e.ruleLiftPct > 0) add.epsShock = e.ruleLiftPct;
        if (e.erp) add.erp = -Math.min(0.15, e.erp);
      }
    } else if (key === "legal") {
      var sh = f.shares;
      if (state === "worse") {
        if (fin(e.worseUsd) && e.worseUsd > 0 && fin(sh) && sh > 0) cash = -e.worseUsd / sh;
        if (e.governance) add.erp = fin(e.governanceErp) ? e.governanceErp : 0.25;
      } else if (e.overhang) add.erp = -0.15;
    } else if (key === "demand") {
      if (state === "worse") {
        add.g1 = -Math.max(5, 0.6 * Math.max(d.g1, 0));
        add.epsGrowth = -Math.max(5, 0.6 * Math.max(d.epsGrowth, 0));
        add.epsShock = -clamp(10 + 0.5 * Math.max(0, d.g1 - 10), 10, 35);
        add.marginDrift = -3;
      } else { add.g1 = 3; add.epsGrowth = 3; add.marginDrift = 1; }
    } else if (key === "geo") {
      var gk = fin(e.exposure) ? clamp(e.exposure, 0, 1) : 0;
      if (state === "worse") { add.epsShock = -40 * gk; add.erp = 1.5 * gk; }
    } else if (key === "trends") {
      // e.moves = a year more of every trend; e.orient = +1 when that helps
      // the value. Going its way is the helpful direction in full; going
      // against it is the hurtful direction in full; a reversal counts half.
      // Turning back reverses e.reverseMoves only (raising money continues
      // or stops; it never becomes the opposite).
      var m = e.moves || {}, rv = e.reverseMoves || m, o = e.orient === -1 ? -1 : 1;
      var full = (state === "lifted") === (o > 0);
      var src = full ? m : rv;
      for (var tk in src) if (has(src, tk) && fin(src[tk])) add[tk] = full ? src[tk] : -0.5 * src[tk];
    }
    return { add: add, cash: cash };
  }

  // Odds as shares (0-1) for worse / now / lifted, from percents. Bad input
  // falls back to the bake's odds; the two named states never pass 95%.
  function oddsOf(o, fallback) {
    var w = o && fin(Number(o.worse)) ? Number(o.worse) : (fallback && fin(fallback.worse) ? fallback.worse : 0);
    var l = o && fin(Number(o.lifted)) ? Number(o.lifted) : (fallback && fin(fallback.lifted) ? fallback.lifted : 0);
    w = clamp(w, 0, 95); l = clamp(l, 0, 95);
    if (w + l > 95) { var s = 95 / (w + l); w = w * s; l = l * s; }
    return { worse: w / 100, now: 1 - (w + l) / 100, lifted: l / 100 };
  }

  // The factors that apply to this stock with their states and odds. A
  // factor with no exposure has only the "now" state. The odds argument overrides the
  // bake's odds per factor ({ rates: { worse: 30, lifted: 10 } }, percents).
  function setup(row, odds) {
    var u = row && row.umbrella ? row.umbrella : {};
    var ex = u.exposure || {}, base = u.odds || {}, why = u.why || {};
    var out = [];
    for (var i = 0; i < FACTORS.length; i++) {
      var F = FACTORS[i], x = ex[F.key] || {};
      var applies = x.applies !== false && has(ex, F.key);
      var states = !applies ? ["now"] : F.key === "geo" ? ["worse", "now"] : STATES;
      var o = applies ? oddsOf(odds && odds[F.key], base[F.key]) : { worse: 0, now: 1, lifted: 0 };
      if (F.key === "geo") { o.now = o.now + o.lifted; o.lifted = 0; }
      var p = [];
      for (var j = 0; j < states.length; j++) p.push(o[states[j]]);
      out.push({ key: F.key, label: F.label, applies: applies, states: states, p: p, odds: o, exposure: x, why: why[F.key] || [], note: x.note || null,
        changed: changedOdds(applies, odds && odds[F.key], base[F.key]) });
    }
    return out;
  }

  // An override counts as a change only when it lands on different odds
  // from the build's (a partial or equal override is not a change).
  function changedOdds(applies, o, b) {
    if (!applies || !o || typeof o !== "object") return false;
    var x = oddsOf(o, b), y = oddsOf(b, null);
    return Math.abs(x.worse - y.worse) > 1e-9 || Math.abs(x.lifted - y.lifted) > 1e-9;
  }

  // Every combination of states, valued once. Values do not depend on the
  // odds, so any odds can be re-weighted without valuing again.
  //
  // The analysts' target is one of the lab's methods and does not move with
  // our inputs, so left in the blend it would cushion every state (a 10%
  // weight takes a tenth off each move). Each combination is therefore
  // valued with the street weight at zero and the lab's own value is moved
  // by the same ratio: the clean value stays the lab's headline and every
  // other state moves as far as our own methods say.
  function enumerate(row, inputs, fs) {
    var d = lab.normalize(inputs), n = 1, radix = [], i;
    var labClean = lab.compute(row, d).value;
    var dn = copy(d); dn.weights = copy(d.weights); dn.weights.street = 0;
    var ownClean = lab.compute(row, dn).value;
    var scale = fin(labClean) && fin(ownClean) && ownClean > 0 ? labClean / ownClean : null;
    for (i = 0; i < fs.length; i++) { radix.push(fs[i].states.length); n *= fs[i].states.length; }
    var combos = [];
    for (var c = 0; c < n; c++) {
      var rest = c, idx = [], dd = copy(scale != null ? dn : d), cash = 0;
      for (i = 0; i < fs.length; i++) {
        var si = rest % radix[i]; rest = Math.floor(rest / radix[i]);
        idx.push(si);
        var st = fs[i].states[si];
        var dl = deltas(row, d, fs[i].key, st, fs[i].exposure);
        for (var k in dl.add) if (has(dl.add, k)) dd[k] = (fin(dd[k]) ? dd[k] : 0) + dl.add[k];
        cash += dl.cash;
      }
      var res = lab.compute(row, dd);
      var v = fin(res.value) ? (scale != null ? res.value * scale : res.value) + cash : null;
      if (fin(v) && v < 0) v = 0;
      combos.push({ idx: idx, value: v });
    }
    return { combos: combos, n: n };
  }

  // Probability-weighted value. pOf(i, si) gives the chance of state si of
  // factor i. Combinations without a value are left out and the rest scaled.
  function expect(fs, en, pOf) {
    var acc = 0, wsum = 0;
    for (var c = 0; c < en.combos.length; c++) {
      var cb = en.combos[c];
      if (!fin(cb.value)) continue;
      var w = 1;
      for (var i = 0; i < fs.length && w > 0; i++) w *= pOf(i, cb.idx[i]);
      if (w <= 0) continue;
      acc += w * cb.value; wsum += w;
    }
    return wsum > 0 ? acc / wsum : null;
  }
  function stateIndex(f, id) { for (var j = 0; j < f.states.length; j++) if (f.states[j] === id) return j; return -1; }
  function oneHot(f, id) { var j = stateIndex(f, id); if (j < 0) j = stateIndex(f, "now"); return function (si) { return si === j ? 1 : 0; }; }
  function atOdds(f) { return function (si) { return f.p[si]; }; }

  // The whole umbrella for one stock at the given lab inputs and odds.
  function evaluate(row, inputs, odds) {
    if (!row || !row.umbrella) return null;
    var fs = setup(row, odds);
    var en = enumerate(row, inputs, fs);
    var spot = row.spot;
    function E(pick) { return expect(fs, en, function (i, si) { return pick[i](si); }); }
    var nowP = fs.map(function (f) { return oneHot(f, "now"); });
    var oddsP = fs.map(function (f) { return atOdds(f); });
    var clean = E(nowP);
    var today = E(oddsP);
    var lifted = E(fs.map(function (f) { return oneHot(f, f.key === "demand" || f.key === "trends" ? "now" : "lifted"); }));
    var stress = E(fs.map(function (f) { return oneHot(f, "worse"); }));
    var best = E(fs.map(function (f) { return oneHot(f, "lifted"); }));
    // Bridge from clean to today: each factor's odds switched on in turn.
    var bridge = [], prev = clean, pick = nowP.slice();
    for (var i = 0; i < fs.length; i++) {
      if (!fs[i].applies) continue;
      pick[i] = oddsP[i];
      var cur = E(pick);
      bridge.push({ key: fs[i].key, label: fs[i].label, delta: fin(cur) && fin(prev) ? cur - prev : null });
      prev = cur;
    }
    // Each factor: its value if it alone resolves each way (the others at
    // their odds), and the chance of its worse state the price implies.
    var factors = [];
    for (var f = 0; f < fs.length; f++) {
      var F = fs[f], def = factorDef(F.key), alone = {};
      for (var s = 0; s < F.states.length; s++) {
        var pk = oddsP.slice(); pk[f] = oneHot(F, F.states[s]);
        alone[F.states[s]] = E(pk);
      }
      var implied = F.applies ? impliedFactor(fs, en, f, spot) : null;
      factors.push({
        key: F.key, label: F.label, applies: F.applies, changed: F.changed,
        states: F.states.map(function (id) { return { id: id, label: def.states[id], odds: r1(F.odds[id] * 100), value: r2(alone[id]) }; }),
        odds: { worse: r1(F.odds.worse * 100), now: r1(F.odds.now * 100), lifted: r1(F.odds.lifted * 100) },
        moveIfWorse: fin(alone.worse) && fin(today) ? r2(alone.worse - today) : null,
        moveIfLifted: fin(alone.lifted) && fin(today) ? r2(alone.lifted - today) : null,
        implied: implied, why: F.why, note: F.note, trigger: def.trigger,
        inputs: F.applies ? { worse: deltas(row, lab.normalize(inputs), F.key, "worse", F.exposure), lifted: F.key === "geo" ? null : deltas(row, lab.normalize(inputs), F.key, "lifted", F.exposure) } : null
      });
    }
    // All worries at once: the single chance t (every factor worse with
    // chance t, lifted otherwise; demand intact otherwise) that matches the
    // price. Compared with the average of our own worse odds.
    var together = impliedTogether(fs, en, spot);
    var ours = 0, nOn = 0;
    // Trends are left out: for a stock they help, "worse" is the chance they
    // turn back, not a worry like the others.
    for (var a = 0; a < fs.length; a++) if (fs[a].applies && fs[a].key !== "trends") { ours += fs[a].odds.worse; nOn++; }
    // The spread of outcomes across combinations.
    var dist = [], above = 0, tot = 0;
    for (var c = 0; c < en.combos.length; c++) {
      var cb = en.combos[c];
      if (!fin(cb.value)) continue;
      var w = 1;
      for (var q = 0; q < fs.length; q++) w *= fs[q].p[cb.idx[q]];
      if (w <= 0) continue;
      dist.push({ v: cb.value, w: w }); tot += w;
      if (fin(spot) && cb.value > spot) above += w;
    }
    dist.sort(function (x, y) { return x.v - y.v; });
    function wq(qq) { var run = 0; for (var z = 0; z < dist.length; z++) { run += dist[z].w; if (run >= qq * tot - 1e-12) return dist[z].v; } return dist.length ? dist[dist.length - 1].v : null; }
    return {
      symbol: row.symbol, spot: spot, clean: r2(clean), today: r2(today), lifted: r2(lifted), stress: r2(stress), best: r2(best),
      gapPct: fin(today) && fin(spot) && spot > 0 ? r1((today / spot - 1) * 100) : null,
      cleanGapPct: fin(clean) && fin(spot) && spot > 0 ? r1((clean / spot - 1) * 100) : null,
      umbrellaPct: fin(today) && fin(clean) && clean > 0 ? r1((today / clean - 1) * 100) : null,
      chanceAbove: tot > 0 && fin(spot) ? r1(above / tot * 100) : null,
      p10: r2(wq(0.1)), p50: r2(wq(0.5)), p90: r2(wq(0.9)),
      bridge: bridge.map(function (b) { return { key: b.key, label: b.label, delta: r2(b.delta) }; }),
      factors: factors,
      together: together, oursAvgWorse: nOn ? r1(ours / nOn * 100) : null,
      combos: en.n
    };
  }

  // The chance of one factor's worse state that makes the value equal the
  // price, the others held at their odds. Raising "worse" takes from "now"
  // and "lifted" in proportion. Null with a reason when no chance does it.
  function impliedFactor(fs, en, f, spot) {
    if (!(fin(spot) && spot > 0)) return null;
    var F = fs[f], wi = stateIndex(F, "worse");
    if (wi < 0) return null;
    var restBase = 1 - F.p[wi];
    function val(x) {
      return expect(fs, en, function (i, si) {
        if (i !== f) return fs[i].p[si];
        if (si === wi) return x;
        return restBase > 1e-9 ? F.p[si] / restBase * (1 - x) : (F.states[si] === "now" ? 1 - x : 0);
      });
    }
    var v0 = val(0), v1 = val(0.999);
    if (!fin(v0) || !fin(v1)) return null;
    if (spot >= v0) return { pct: null, why: "above", note: "Even with no chance of this worry, our value is below the price: the price needs better odds on the other factors." };
    if (spot <= v1) return { pct: null, why: "below", note: "Even if this worry is certain, our value is above the price: the price needs other worries too." };
    var lo = 0, hi = 0.999;
    for (var it = 0; it < 50; it++) { var m = (lo + hi) / 2; if (val(m) > spot) lo = m; else hi = m; if (hi - lo < 0.001) break; }
    return { pct: r1((lo + hi) / 2 * 100), why: "ok", note: null };
  }
  function impliedTogether(fs, en, spot) {
    if (!(fin(spot) && spot > 0)) return null;
    function val(t) {
      return expect(fs, en, function (i, si) {
        var F = fs[i];
        if (!F.applies) return 1;
        var id = F.states[si];
        if (id === "worse") return t;
        var other = F.key === "demand" || F.key === "geo" || F.key === "trends" ? "now" : "lifted";
        return id === other ? 1 - t : 0;
      });
    }
    var v0 = val(0), v1 = val(1);
    if (!fin(v0) || !fin(v1)) return null;
    if (spot >= v0) return { pct: null, why: "above", note: "The price is at or above the lifted case: it assumes every worry clears." };
    if (spot <= v1) return { pct: null, why: "below", note: "The price is at or below the stress case: it assumes every worry comes true." };
    var lo = 0, hi = 1;
    for (var it = 0; it < 50; it++) { var m = (lo + hi) / 2; if (val(m) > spot) lo = m; else hi = m; if (hi - lo < 0.001) break; }
    return { pct: r1((lo + hi) / 2 * 100), why: "ok", note: null };
  }

  // Why the stock is priced where it is, and where Mingstreet sits against
  // the market and the analysts. ev = evaluate(); imp = lab.implied() at the
  // same inputs; d = the lab inputs (for the analysts' growth).
  function whyPriced(row, ev, imp, d) {
    if (!ev) return null;
    var spot = row.spot, st = row.street || {}, lines = [], ladder = [];
    function add(label, v, kind) { if (fin(v) && v > 0) ladder.push({ label: label, value: r2(v), kind: kind }); }
    add("Stress (every worry)", ev.stress, "model");
    add("Market price", spot, "price");
    add("Mingstreet value", ev.today, "ours");
    add("Clean (no worries)", ev.clean, "model");
    add("Lifted (rebound case)", ev.lifted, "model");
    add("Analysts' low target", st.low, "street");
    add("Analysts' mean target", st.mean, "street");
    add("Analysts' high target", st.high, "street");
    ladder.sort(function (a, b) { return a.value - b.value; });
    // 1. The price against our value and the clean value.
    if (fin(ev.today) && fin(spot)) {
      var g = (ev.today / spot - 1) * 100;
      lines.push({ k: "price", text: "At " + money(spot) + " the stock trades " + (Math.abs(g) < 3 ? "close to" : g > 0 ? Math.abs(g).toFixed(0) + "% below" : Math.abs(g).toFixed(0) + "% above") + " our risk-weighted value of " + money(ev.today) + (fin(ev.clean) ? ", and " + signedWord((ev.clean / spot - 1) * 100) + " the clean value of " + money(ev.clean) + " (the analysts' path with no worries)." : ".") });
    }
    // 2. What the price implies about the worries.
    var tg = ev.together;
    if (tg && tg.why === "ok") lines.push({ k: "worry", text: "Read as worry, the price fits about a " + pct0(tg.pct) + " chance that each worry comes true at once; our odds average " + pct0(ev.oursAvgWorse) + ". " + (tg.pct > ev.oursAvgWorse + 5 ? "The market is more worried than we are." : tg.pct < ev.oursAvgWorse - 5 ? "The market is less worried than we are." : "The market and our odds roughly agree.") });
    else if (tg && tg.note) lines.push({ k: "worry", text: tg.note });
    // 3. The single factor that would explain the price on its own.
    var expl = [];
    for (var i = 0; i < ev.factors.length; i++) {
      var F = ev.factors[i];
      if (F.applies && F.implied && F.implied.why === "ok") expl.push(F);
    }
    expl.sort(function (a, b) { return Math.abs(b.implied.pct - b.odds.worse) - Math.abs(a.implied.pct - a.odds.worse); });
    if (expl.length) {
      var top = expl[0];
      lines.push({ k: "factor", text: "On its own, the price fits a " + pct0(top.implied.pct) + " chance of '" + lowerFirst(stateLabel(top, "worse")) + "' (" + top.label.toLowerCase() + "); we put it at " + pct0(top.odds.worse) + "." });
    }
    // 4. The biggest piece of the bridge.
    var big = null;
    for (var b = 0; b < ev.bridge.length; b++) if (fin(ev.bridge[b].delta) && (!big || Math.abs(ev.bridge[b].delta) > Math.abs(big.delta))) big = ev.bridge[b];
    if (big && fin(ev.clean) && ev.clean > 0 && Math.abs(big.delta) >= 0.005 * ev.clean) lines.push({ k: "bridge", text: big.label + " moves our value most: " + (big.delta < 0 ? "-" : "+") + money(Math.abs(big.delta)) + " a share against the clean value." });
    // 5. Growth the price implies against the analysts.
    if (imp && fin(imp.g1) && d && fin(d.g1)) lines.push({ k: "growth", text: "The price implies " + imp.g1.toFixed(1) + "% first-year revenue growth in the cash-flow model; the analysts' path uses " + d.g1.toFixed(1) + "%." });
    // 6. The analysts, and where we sit.
    var verdict = null;
    if (fin(st.mean) && st.mean > 0 && fin(spot)) {
      var up = (st.mean / spot - 1) * 100;
      var near = nearest(st.mean, [["clean", ev.clean], ["lifted", ev.lifted], ["risk-weighted", ev.today], ["stress", ev.stress]]);
      lines.push({ k: "street", text: "Analysts' mean target " + money(st.mean) + (fin(st.n) ? " from " + Math.round(st.n) + " analysts" : "") + (fin(st.low) && fin(st.high) ? " (range " + money(st.low) + " to " + money(st.high) + ")" : "") + " is " + signed(up) + " from the price and closest to our " + near + " case" + (near === "clean" || near === "lifted" ? ", so the street mostly prices the worries away." : ".") + (st.source === "webull-backup" ? " (Backup target from Webull.)" : "") });
      if (fin(ev.today)) {
        var lowS = Math.min(spot, st.mean), highS = Math.max(spot, st.mean);
        var pos = ev.today < lowS * 0.98 ? "below both" : ev.today > highS * 1.02 ? "above both" : "between";
        var vsStreet = (ev.today / st.mean - 1) * 100, vsPrice = (ev.today / spot - 1) * 100;
        verdict = { position: pos, vsPricePct: r1(vsPrice), vsStreetPct: r1(vsStreet),
          text: pos === "between" ? "We sit between the market and the analysts: " + signed(vsPrice) + " from the price, " + signed(vsStreet) + " from the street's mean target."
            : pos === "below both" ? "We sit below both the market and the analysts: " + signed(vsPrice) + " from the price, " + signed(vsStreet) + " from the street. Our odds on the worries are heavier than both."
            : "We sit above both the market and the analysts: " + signed(vsPrice) + " from the price, " + signed(vsStreet) + " from the street." };
      }
    } else if (fin(ev.today) && fin(spot)) {
      verdict = { position: ev.today > spot ? "above price" : "below price", vsPricePct: r1((ev.today / spot - 1) * 100), vsStreetPct: null, text: "No analyst target; we sit " + signed((ev.today / spot - 1) * 100) + " from the price." };
    }
    // 7. The options' one-year range, when the bake has it.
    var orr = row.optionsRange;
    if (orr && fin(orr.lo) && fin(orr.hi)) lines.push({ k: "options", text: "Option prices put about two in three one-year outcomes between " + money(orr.lo) + " and " + money(orr.hi) + "; our stress-to-lifted span is " + money(ev.stress) + " to " + money(ev.lifted) + "." });
    return { lines: lines, ladder: ladder, verdict: verdict };
  }
  function signedWord(g) { return Math.abs(g) < 3 ? "close to" : g > 0 ? Math.abs(g).toFixed(0) + "% below" : Math.abs(g).toFixed(0) + "% above"; }
  function lowerFirst(s) { s = String(s || ""); return s.charAt(0).toLowerCase() + s.slice(1); }
  function stateLabel(F, id) { for (var i = 0; i < F.states.length; i++) if (F.states[i].id === id) return F.states[i].label; return id; }
  function nearest(v, list) {
    var best = null, bd = Infinity;
    for (var i = 0; i < list.length; i++) { if (!fin(list[i][1])) continue; var dd = Math.abs(list[i][1] - v); if (dd < bd) { bd = dd; best = list[i][0]; } }
    return best || "clean";
  }

  // Short text of a state's input changes, for the page and the MCP.
  var INPUT_WORDS = { rateShiftBp: ["rates", "bp"], creditSpread: ["borrowing spread", "pt"], erp: ["risk premium", "pt"], g1: ["first-year growth", "pt"], epsGrowth: ["EPS growth", "pt"], epsShock: ["earnings", "%"], marginDrift: ["margin", "pt"], tradeHitPct: ["foreign sales lost", "%"], tariffPp: ["tariff cost", "pt of revenue"] };
  function describe(dl, row) {
    if (!dl) return "";
    var parts = [];
    for (var k in dl.add) {
      if (!has(dl.add, k) || !fin(dl.add[k]) || Math.abs(dl.add[k]) < 0.005) continue;
      var w = INPUT_WORDS[k] || [k, ""];
      var v = dl.add[k];
      parts.push(w[0] + " " + (v > 0 ? "+" : "-") + (Math.abs(v) >= 10 ? Math.round(Math.abs(v)) : Math.abs(v).toFixed(Math.abs(v) < 1 ? 2 : 1)) + (w[1] === "%" || w[1] === "bp" ? w[1] : " " + w[1]));
    }
    if (fin(dl.cash) && dl.cash < 0) parts.push(money(-dl.cash) + " a share in cash");
    return parts.join(", ");
  }

  return { FACTORS: FACTORS, KEYS: KEYS, STATES: STATES, deltas: deltas, setup: setup, evaluate: evaluate, whyPriced: whyPriced, describe: describe, oddsOf: oddsOf };
}

// ---------------------------------------------------------------------------
// Node side: exposures and odds per stock (rules, written down), the SEC
// loss-contingency read, the daily log and the three-month check.
// ---------------------------------------------------------------------------

const fnum = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const pos = (x) => (fnum(x) != null && x > 0 ? x : null);
const clampN = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round1 = (x) => (fnum(x) != null ? Math.round(x * 10) / 10 : null);
const round2 = (x) => (fnum(x) != null ? Math.round(x * 100) / 100 : null);
const round3 = (x) => (fnum(x) != null ? Math.round(x * 1000) / 1000 : null);
const DAY = 86400000;
const pctTxt = (x) => `${Math.round(x)}%`;
const usdTxt = (x) => (Math.abs(x) >= 1e9 ? `$${(x / 1e9).toFixed(1)}B` : `$${Math.round(x / 1e6)}M`);
const dayOf = (iso) => (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// Financing exposure by Booms & busts role: debt-funded builders most, then
// power, the chip suppliers (their customers borrow to buy), cash-funded
// builders and the software that rents the capacity.
export const FINANCING_ROLE_EXPOSURE = Object.freeze({ borrower: 1, power: 0.8, supplier: 0.7, spender: 0.35, user: 0.3 });
// Federal Register topics that are domestic rules (a profit hit, not lost
// foreign sales).
const RULE_TOPICS = new Set(["drug-pricing", "glp1", "vaccines", "medicare-advantage", "bank-capital", "cards", "crypto", "brokers", "space", "gig-work", "frontier-ai", "grid"]);
const POLICY_WORSE_RULES = new Set(["chip-curbs", "tariff-up"]);
const POLICY_EASE_RULES = new Set(["tariff-ease", "china-deal"]);

export function topicsOf(sym) {
  return TOPIC_RULES.filter((r) => r.tickers.includes(sym)).map((r) => r.id);
}

// Revenue shares by place from the SEC geographic split: the US (or the
// Americas), China with Hong Kong, and Taiwan. Null shares when the split
// has no such line.
export function geoShares(segments) {
  const slices = Array.isArray(segments?.geographic) ? segments.geographic.filter((s) => s && pos(s.value)) : [];
  if (slices.length < 2) return { us: null, china: null, taiwan: null, asia: null, lines: 0 };
  const total = slices.reduce((a, s) => a + s.value, 0);
  const name = (s) => String(s.name || "").toLowerCase().replace(/\./g, "");
  const share = (re, not = null) => {
    const v = slices.filter((s) => re.test(name(s)) && !(not && not.test(name(s)))).reduce((a, s) => a + s.value, 0);
    return total > 0 ? Math.round(Math.min(1, v / total) * 10000) / 10000 : null;
  };
  return {
    us: share(/\b(united states|us|usa|domestic|north america|americas)\b/, /\b(latin|south america|non-us|international|outside)\b/) || null,
    china: share(/\b(china|chinese|prc|hong kong|mainland)\b/, /\btaiwan\b/),
    taiwan: share(/\btaiwan\b/),
    asia: share(/\b(asia|asia-pacific|apac|china|chinese|prc|hong kong|mainland|macau|taiwan|japan|korea|singapore|malaysia|india|thailand|vietnam|indonesia|philippines)\b/, /\b(non-asia|outside|excluding|europe|emea|africa|americas|rest of (?:the )?world)\b/),
    lines: slices.length,
  };
}

// The policy ladder (2026-12-22, look-ahead fix 7): how much of a year's
// sales tighter export rules could reach, smallest claim to largest, each
// from a different source. One rule of thumb (China times 0.6) hid how far
// apart the honest answers are. Rungs with no number are left out.
//   company    the largest amount the company itself has stated
//   consensus  how much analysts have cut next fiscal year's sales
//   report     the largest amount in a labeled outside report
//   china      every customer billed in China and Hong Kong
//   rule       5%, only for a chip name whose split has no China line
//   asia       every customer billed in Asia: a ceiling, not a forecast
const COMPANY_SOURCE = /\b(8-K|6-K|10-Q|10-K|SEC (?:filing|EDGAR)|EDGAR|earnings call|conference call|investor relations|press release|(?:business|globe\s?news|pr news)\s?wire)\b/i;
const ownWords = (n) => COMPANY_SOURCE.test(String(n?.source || "")) || /^https:\/\/(?:www\.)?sec\.gov\//i.test(String(n?.link || ""));
export function policyLadder({ geo = {}, news = [], analysts = null, revenue = null, rule = null } = {}) {
  const out = [], rev = pos(revenue);
  const push = (id, label, share, from) => { if (fnum(share) != null && share >= 0.001) out.push({ id, label, share: round3(Math.min(1, share)), usd: rev ? Math.round(rev * share) : null, from }); };
  const own = revenueAtRisk(news.filter(ownWords), rev), outside = revenueAtRisk(news.filter((n) => !ownWords(n)), rev);
  if (own) push("company", "The company's own number", own.share, String(own.item.title || "").slice(0, 140));
  const cut90 = fnum(analysts?.nextSales90), cut30 = fnum(analysts?.nextSales30), cut = cut90 ?? cut30;
  if (cut != null && cut < 0) push("consensus", "What analysts have cut", -cut / 100, `next fiscal year's sales estimate, last ${cut90 != null ? 90 : 30} days`);
  if (outside) push("report", "Largest outside estimate", outside.share, String(outside.item.title || "").slice(0, 140));
  if (rule) push("rule", "Rule of thumb", rule, "no China line in the SEC split");
  if (geo.china > 0) push("china", "Every customer billed in China", geo.china, "SEC geographic split, with Hong Kong");
  if (geo.asia != null && geo.asia > (geo.china || 0) + 0.005) push("asia", "Every customer billed in Asia", geo.asia, "SEC geographic split; a ceiling, not a forecast");
  return out.sort((a, b) => a.share - b.share);
}

// Market-wide reads shared by every stock.
export function umbrellaContext({ macro = null, fedNext = null, historyRhymesOwner = null, predictionState = null, recessionOdds = null, nowMs = Date.now() } = {}) {
  const rates = macro?.macroContext?.factors?.rates?.detail || {};
  const infl = macro?.macroContext?.factors?.inflation?.detail || {};
  const credit = macro?.credit || {};
  // The Taiwan line: the open contract linked by the "taiwan" rule with the
  // most trading, its chance scaled to about a year.
  let taiwan = null;
  for (const c of Object.values(predictionState?.contracts || {})) {
    if (c?.status !== "open" || fnum(c.last?.p) == null) continue;
    if (!(c.links || []).some((l) => l.rule === "taiwan")) continue;
    const close = Date.parse(c.closeTime || "");
    const daysLeft = Number.isFinite(close) ? Math.round((close - nowMs) / DAY) : null;
    if (daysLeft != null && daysLeft < 30) continue;
    if (!taiwan || (Number(c.volume24h) || 0) > (taiwan.vol || 0)) taiwan = { p: c.last.p, daysLeft, title: displayTitleOf(c), url: c.url || null, vol: Number(c.volume24h) || 0 };
  }
  if (taiwan) {
    const yrs = taiwan.daysLeft != null ? Math.max(taiwan.daysLeft, 90) / 365 : 1;
    taiwan.pYear = round1((1 - Math.pow(1 - clampN(taiwan.p, 0, 0.99), 1 / yrs)) * 100);
    taiwan.pct = round1(taiwan.p * 100);
    delete taiwan.vol; delete taiwan.p;
  }
  return {
    fed: fedNext ? { cut: fnum(fedNext.cut), hike: fnum(fedNext.hike), hold: fnum(fedNext.hold), meeting: fedNext.meeting || null, venue: fedNext.venue || null } : null,
    pricedPts: fnum(rates.pricedPct), fedFunds: fnum(rates.fedFunds), twoY: fnum(rates.twoYear), ratesSource: rates.source || null,
    cpi: fnum(infl.cpiYoy),
    hyOas: fnum(credit.oas), hyOasChg5d: fnum(credit.oasChg5d), hyAsOf: credit.oasAsOf || credit.asOf || null,
    aiStage: historyRhymesOwner?.stage ? { id: historyRhymesOwner.stage.id, label: historyRhymesOwner.stage.label } : null,
    aiStageStale: !!historyRhymesOwner?.stale,
    recessionOdds: fnum(recessionOdds),
    taiwan,
  };
}

function displayTitleOf(c) {
  const t = [c?.eventTitle, c?.outcome && c.outcome !== c.eventTitle ? c.outcome : null].filter(Boolean).join(": ") || c?.title || "";
  return String(t).slice(0, 160);
}

// Linked open prediction lines for one stock, by rule.
export function linkedLines(predictionState, sym, nowMs = Date.now()) {
  const out = [];
  for (const c of Object.values(predictionState?.contracts || {})) {
    if (c?.status !== "open" || fnum(c.last?.p) == null) continue;
    const link = (c.links || []).find((l) => l.sym === sym);
    if (!link) continue;
    const close = Date.parse(c.closeTime || "");
    const daysLeft = Number.isFinite(close) ? Math.round((close - nowMs) / DAY) : null;
    if (daysLeft != null && (daysLeft < 0 || daysLeft > 800)) continue;
    out.push({ rule: link.rule, sign: link.sign, pct: round1(c.last.p * 100), title: displayTitleOf(c), url: c.url || null, daysLeft, theme: c.theme || null });
  }
  return out.sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

// Federal Register documents tagged to a stock in the last `days` days.
export function frDocsFor(policyNewsState, sym, nowMs = Date.now(), days = 90) {
  const since = new Date(nowMs - days * DAY).toISOString().slice(0, 10);
  return (policyNewsState?.fr?.docs || [])
    .filter((d) => Array.isArray(d?.tickers) && d.tickers.includes(sym) && (d.date || "") >= since)
    .map((d) => ({ date: d.date, title: String(d.title || "").slice(0, 200), type: d.type || null, url: d.url || null, why: (d.why?.[sym] || []).slice(0, 3), significant: !!d.significant }))
    .slice(0, 12);
}

// One stock's exposure to each factor, the rule-set odds (percents) and the
// evidence behind them.
export function umbrellaExposure({ row, ctx = {}, credit = null, docs = [], lines = [], legal = null, segments = null } = {}) {
  const sym = row.symbol;
  const exposure = {}, odds = {}, why = {};
  const news = Array.isArray(row.news) ? row.news : [];
  const newsLine = (n) => `${n.label || n.type}: ${String(n.title || "").slice(0, 140)}${n.at ? ` (${dayOf(n.at)})` : ""}${n.priced?.state ? `; priced in: ${n.priced.state}` : ""}`;
  const f = row.facts || {};
  const role = credit?.role || null;

  // Rates path: every stock (the discount rate); odds tilt with what the
  // Fed is priced to do and inflation.
  {
    let tilt = 0; const w = [];
    if (fnum(ctx.pricedPts) != null) {
      if (ctx.pricedPts >= 0.25) { tilt += 5; w.push(`The 2-year yield sits ${ctx.pricedPts.toFixed(2)} points over fed funds: markets price hikes over the next year (${ctx.ratesSource || "2Y vs fed funds"}).`); }
      else if (ctx.pricedPts <= -0.25) { tilt -= 5; w.push(`The 2-year yield sits ${Math.abs(ctx.pricedPts).toFixed(2)} points under fed funds: markets price cuts.`); }
      else w.push(`The 2-year yield is close to fed funds (${ctx.pricedPts >= 0 ? "+" : ""}${ctx.pricedPts.toFixed(2)} points): no big move priced.`);
    }
    if (ctx.fed) {
      const m = ctx.fed.meeting ? ` at the ${ctx.fed.meeting} meeting` : " at the next meeting";
      if (ctx.fed.hike >= 50) { tilt += 3; w.push(`${ctx.fed.venue === "polymarket" ? "Polymarket" : "Kalshi"} puts a hike${m} at ${pctTxt(ctx.fed.hike)}.`); }
      else if (ctx.fed.cut >= 50) { tilt -= 3; w.push(`${ctx.fed.venue === "polymarket" ? "Polymarket" : "Kalshi"} puts a cut${m} at ${pctTxt(ctx.fed.cut)}.`); }
      else if (fnum(ctx.fed.hold) != null) w.push(`Prediction markets lean to a hold${m} (${pctTxt(ctx.fed.hold)}).`);
    }
    if (fnum(ctx.cpi) != null) {
      if (ctx.cpi >= 3.5) { tilt += 5; w.push(`CPI is running ${ctx.cpi.toFixed(1)}% a year.`); }
      else if (ctx.cpi <= 2.5) { tilt -= 5; w.push(`CPI is down to ${ctx.cpi.toFixed(1)}% a year.`); }
    }
    const sens = row.sens?.rate10y;
    if (fnum(sens) != null) w.push(`Measured history${row.sens.beyondMarket ? " (beyond its move with the S&P 500)" : ""}: the stock moved ${sens >= 0 ? "+" : ""}${(sens * 10).toFixed(1)}% per +100bp on the 10-year${sens > 0 ? " (the wrong way for a discount rate; the model uses the discount-rate channel)" : ""}.`);
    // The rate trend (lib/valuation-trends.mjs): which way yields are moving,
    // not just where they are.
    const rt = ctx.trends?.rates;
    let tw = 0, tl = 0;
    if (rt && rt.tilt && (rt.tilt.worse || rt.tilt.lifted)) { tw = rt.tilt.worse || 0; tl = rt.tilt.lifted || 0; w.push(`Trend: ${rt.read}`); }
    else if (rt && rt.read && rt.dir !== "unknown") w.push(`Trend: ${rt.read}`);
    exposure.rates = { applies: true, measuredPer100bp: fnum(sens) != null ? round1(sens * 10) : null };
    odds.rates = { worse: clampN(25 + tilt + tw, 5, 60), lifted: clampN(25 - tilt + tl, 5, 60) };
    why.rates = w;
  }

  // Financing squeeze: the Booms & busts role and the stock's own leverage.
  {
    const w = [];
    const dToM = fnum(credit?.debtToMcapPct);
    let e = role && FINANCING_ROLE_EXPOSURE[role] != null ? FINANCING_ROLE_EXPOSURE[role] : row.financial ? 0.5 : dToM != null ? (dToM >= 50 ? 0.8 : dToM >= 20 ? 0.45 : 0.15) : 0.15;
    if (fnum(credit?.model?.pdPct) != null && credit.model.pdPct >= 5) e = Math.min(1, e + 0.2);
    const demandLinked = role === "supplier" || role === "power";
    if (role) w.push(`Booms & busts role: ${credit.roleLabel || role}${demandLinked ? " (its customers borrow to buy, so tighter credit also slows orders)" : ""}.`);
    if (dToM != null) w.push(`Debt is ${Math.round(dToM)}% of market value${fnum(credit?.model?.pdPct) != null ? `; model five-year default chance ${credit.model.pdPct.toFixed(1)}%` : ""}.`);
    let worse = 15, lifted = 15, fiveDay = 0;
    if (fnum(ctx.hyOas) != null) {
      if (ctx.hyOas >= 5) { worse += 20; w.push(`Junk-bond spread ${ctx.hyOas.toFixed(2)}%: stressed.`); }
      else if (ctx.hyOas >= 4) { worse += 10; w.push(`Junk-bond spread ${ctx.hyOas.toFixed(2)}%: elevated.`); }
      else w.push(`Junk-bond spread ${ctx.hyOas.toFixed(2)}%${fnum(ctx.hyOasChg5d) != null ? ` (${ctx.hyOasChg5d >= 0 ? "+" : ""}${ctx.hyOasChg5d.toFixed(2)} in 5 days)` : ""}.`);
      if (fnum(ctx.hyOasChg5d) != null && ctx.hyOasChg5d >= 0.25) { fiveDay = 8; w.push("Spreads widened a quarter point or more in five days."); }
      else if (fnum(ctx.hyOasChg5d) != null && ctx.hyOasChg5d <= -0.15 && ctx.hyOas < 3.5) { lifted += 8; worse -= 5; }
    }
    if (role && ctx.aiStage) {
      const id = ctx.aiStage.id;
      if (id === "bust") { worse += 15; w.push(`AI buildout stage: ${ctx.aiStage.label}${ctx.aiStageStale ? " (last good read)" : ""}.`); }
      else if (id === "late" || id === "strain") { worse += 8; w.push(`AI buildout stage: ${ctx.aiStage.label}.`); }
      else w.push(`AI buildout stage: ${ctx.aiStage.label}.`);
    }
    const flags = Array.isArray(credit?.flags) ? credit.flags : [];
    if (flags.length) { worse += Math.min(9, 3 * flags.length); w.push(`Credit flags: ${flags.slice(0, 3).join("; ")}.`); }
    // The company's own bonds (company credit, 2026-12-01): a spread that is
    // widening fast against the market is the lenders' own read of this name.
    const bond = row.bond;
    if (bond && fnum(bond.spreadBp) != null) {
      const lvl = bond.level || "ok";
      const chg = fnum(bond.chg20Bp);
      const chgTxt = chg != null ? ` (${chg >= 0 ? "+" : ""}${Math.round(chg)}bp in 20 days)` : "";
      w.push(`Its own bonds trade ${Math.round(bond.spreadBp)}bp over Treasuries${chgTxt}${bond.stale ? ", last good read" : ""}.`);
      if (lvl === "distress") { worse += 20; e = Math.min(1, e + 0.3); w.push("Its bond spread reads as distress."); }
      else if (lvl === "warn") { worse += 12; e = Math.min(1, e + 0.15); w.push("Its bond spread is widening hard against the market."); }
      else if (lvl === "watch" || bond.trend === "widening") { worse += 6; }
      else if (bond.trend === "tightening") { lifted += 5; }
    }
    // The market-wide credit trend (lib/valuation-trends.mjs): spreads over
    // 20 and 60 sessions and bond sales against a year earlier. Scaled by
    // how much tighter credit would bite this stock.
    // The trend tilts together are capped, and the larger of the five-day
    // rule and the spread trend counts, so one widening is not counted twice.
    let tW = 0, tL = 0;
    for (const tr of [ctx.trends?.spreads, ctx.trends?.issuance, ctx.trends?.raising]) {
      if (!tr || tr.dir === "unknown") continue;
      tW += tr.tilt?.worse || 0; tL += tr.tilt?.lifted || 0;
      w.push(`Trend: ${tr.read}`);
    }
    const cap = TRENDS_FIN_CAP;
    tW = clampN(tW, -cap[0], cap[0]); tL = clampN(tL, -cap[1], cap[1]);
    const k = 0.5 + 0.5 * clampN(e, 0, 1);
    worse += Math.max(fiveDay, Math.round(tW * k)) + (tW < 0 ? Math.round(tW * k) : 0);
    lifted += Math.round(tL * k);
    exposure.financing = { applies: true, exposure: round2(e), demandLinked, role, ...(bond && fnum(bond.spreadBp) != null ? { bondBp: Math.round(bond.spreadBp), bondLevel: bond.level || "ok" } : {}) };
    odds.financing = { worse: clampN(worse, 5, 70), lifted: clampN(lifted, 3, 40) };
    why.financing = w;
  }

  // Policy and export rules.
  {
    const w = [];
    const topics = topicsOf(sym);
    const geo = geoShares(segments);
    const us = fnum(f.usShare) ?? geo.us;
    const nonUs = us != null ? 1 - us : null;
    const exportName = topics.includes("chips-export");
    const tariffName = topics.includes("tariffs");
    const ruleTopics = topics.filter((t) => RULE_TOPICS.has(t));
    const adverse = lines.filter((l) => POLICY_WORSE_RULES.has(l.rule) && l.sign < 0);
    const easing = lines.filter((l) => POLICY_EASE_RULES.has(l.rule) && l.sign > 0);
    const companyLines = lines.filter((l) => l.rule === "company" && (l.theme === "policy" || l.theme === "politics" || l.theme === "company"));
    const reg = news.filter((n) => n.type === "regulatory");
    // A stated estimate of sales at risk (look-through, 2026-12-22): the
    // filed split says where customers are billed, not where the product ends
    // up, so a sized report can say more than the China line does.
    const sized = revenueAtRisk(news, f.revenue);
    const applies = exportName || tariffName || ruleTopics.length > 0 || docs.length > 0 || adverse.length > 0 || reg.length > 0 || !!sized || (nonUs != null && nonUs >= 0.3);
    if (applies) {
      const x = { applies: true, topics };
      if (exportName) {
        // A split with no China line says nothing about China (it can sit in
        // "Asia" or "Other"), so it is read like no split at all.
        const cn = geo.china > 0 ? geo.china : null;
        x.atRisk = cn ?? 0.05;
        x.atRiskFrom = cn != null ? "china" : "rule";
        x.regain = cn != null ? clampN(cn * 0.5, 0.02, 0.1) : 0.04;
        x.erp = 0.25;
        x.note = cn != null ? `China and Hong Kong were ${pctTxt(cn * 100)} of revenue in the SEC split. The worse case loses all of it; easing wins back half of it (as first-year growth).` : "No China line in the SEC split. Rule of thumb: tighter rules cost 5% of revenue; easing wins back 4 points of growth.";
      } else if (nonUs != null && nonUs >= 0.3 && !tariffName && !ruleTopics.length) {
        x.atRisk = nonUs * 0.05;
        x.note = `${pctTxt(nonUs * 100)} of revenue is outside the US. Rule of thumb: tighter rules cost a twentieth of it.`;
      }
      if (tariffName) { x.tariffPp = 0.75; x.regain = Math.max(x.regain || 0, 0.01); x.note = (x.note ? x.note + " " : "") + "Tariff exposure (imports): tighter rules add 0.75 points of revenue in cost; easing adds a point of growth."; }
      if (ruleTopics.length) { x.ruleHitPct = 5; x.ruleLiftPct = 2; x.note = (x.note ? x.note + " " : "") + `Domestic rules (${ruleTopics.join(", ")}): tighter rules cut earnings 5%; easing adds 2%.`; }
      if (!x.erp && docs.length >= 3) x.erp = 0.25;
      if (sized) {
        x.atRiskNews = round3(sized.share);
        x.atRiskRule = x.atRisk != null ? round3(x.atRisk) : null;
        const used = sized.share > (x.atRisk || 0);
        x.atRiskFrom = used ? "news" : x.atRiskFrom || "rule";
        x.atRisk = Math.max(x.atRisk || 0, sized.share);
        x.note = (x.note ? x.note + " " : "") + `A labeled report puts ${usdTxt(sized.usd)} of sales at risk, ${pctTxt(sized.share * 100)} of a year's revenue${sized.quarterly ? " (a quarter's amount taken four times)" : ""}; the worse case uses ${used ? "that, the larger number" : x.atRiskFrom === "china" ? "the China line, the larger number" : "the rule of thumb, the larger number"}.`;
      }
      if (exportName) x.note += " The SEC split shows where customers are billed, not where the product ends up.";
      const ladder = exportName || sized ? policyLadder({ geo, news, analysts: row.story?.analysts || null, revenue: f.revenue, rule: exportName && x.atRiskFrom === "rule" ? x.atRisk : null }) : [];
      if (ladder.length > 1) {
        const at = ladder.find((r) => Math.abs(r.share - x.atRisk) < 0.001);
        if (at) at.used = true;
        x.ladder = ladder;
      }
      exposure.policy = x;
      let worse = exportName || tariffName || ruleTopics.length ? 12 : 6, lifted = worse;
      if (docs.length) {
        worse += Math.min(10, 2 * docs.length);
        w.push(`Federal Register: ${docs.length} rule${docs.length === 1 ? "" : "s"} or notice${docs.length === 1 ? "" : "s"} tagged to it in 90 days; latest "${docs[0].title}" (${docs[0].date}).`);
      }
      let addW = 0, addL = 0;
      for (const l of adverse) { addW += Math.round(l.pct * 0.15); w.push(`Prediction market: "${l.title}" at ${pctTxt(l.pct)} (a hit for this stock).`); }
      for (const l of easing) { addL += Math.round(l.pct * 0.15); w.push(`Prediction market: "${l.title}" at ${pctTxt(l.pct)} (helps this stock).`); }
      for (const l of companyLines.slice(0, 2)) w.push(`Watch: "${l.title}" at ${pctTxt(l.pct)} (direction not set).`);
      worse += Math.min(20, addW); lifted += Math.min(20, addL);
      for (const n of reg.slice(0, 3)) {
        if (fnum(n.surprise) != null && n.surprise < 0) worse += 10;
        else if (fnum(n.surprise) != null && n.surprise > 0) lifted += 8;
        w.push(newsLine(n));
      }
      if (sized && sized.item.type !== "regulatory") { worse += 10; w.push(newsLine(sized.item)); }
      if (exportName && !docs.length && !adverse.length && !reg.length) w.push("On the chip export-rule list; nothing new tagged to it in 90 days.");
      odds.policy = { worse: clampN(worse, 3, 60), lifted: clampN(lifted, 3, 45) };
    } else {
      exposure.policy = { applies: false, topics, note: "No policy topic, rule, line or regulatory news tagged to it, and most sales are in the US." };
    }
    why.policy = w;
  }

  // Legal and governance: the SEC loss-contingency numbers and the labeled
  // legal and management news.
  {
    const w = [];
    const mcap = pos(f.marketCap);
    const legalNews = news.filter((n) => n.type === "legal");
    const mgmt = news.filter((n) => n.type === "management");
    // A late-filing notice is already in the red flags below; counting it as
    // legal news too would add the same fact twice.
    const lateFlagged = (row.filings?.items || []).some((i) => i.kind === "late" && i.open);
    const negLegal = legalNews.filter((n) => fnum(n.surprise) != null && n.surprise < 0 && !(n.hard === "late-filing" && lateFlagged));
    // Sales at risk are the policy factor's (revenueAtRisk), not a legal bill.
    const amountNews = Math.max(0, ...negLegal.filter((n) => !REVENUE_HITS.has(n.hits)).map((n) => (pos(n.amountUsdM) || 0) * 1e6));
    // The estimate of possible loss is usually stated beyond what is accrued;
    // the top of the range is the whole loss, so the reserve comes off it.
    const accrual = pos(legal?.accrualUsd) || 0;
    const possible = Math.max(pos(legal?.possibleHighUsd) || 0, Math.max(0, (pos(legal?.rangeMaxUsd) || 0) - accrual));
    // Its newest report calls legal losses reasonably possible and possibly
    // material without a size (lib/filing-flags.mjs): the same 1% of market
    // value that unsized bad legal news gets, before any bad news.
    const saidMaterial = !possible ? row.filings?.legalPossible || null : null;
    let worseUsd = Math.max(possible, accrual, amountNews, (negLegal.length || saidMaterial) && mcap ? 0.01 * mcap : 0);
    if (mcap) worseUsd = Math.min(worseUsd, 0.25 * mcap);
    // The company's own filings (lib/filing-flags.mjs): controls it calls not
    // effective, a report it filed late, statements it withdrew, a new auditor.
    const flagged = governanceFromFlags(row.filings);
    const governance = !!flagged || mgmt.some((n) => (fnum(n.surprise) != null && n.surprise < 0) || n.review);
    const governanceErp = flagged ? flagged.erp : governance ? 0.25 : null;
    const material = mcap && accrual >= 0.005 * mcap;
    const overhang = legalNews.length > 0 || !!material || !!saidMaterial;
    if (accrual || possible) w.push(`SEC filings (${legal.period || "latest quarter"}): ${accrual ? `legal reserve ${usdTxt(accrual)}` : "no reserve tagged"}${possible ? `; reasonably possible loss up to ${usdTxt(possible)}` : ""}${mcap && (accrual || possible) ? ` (${(Math.max(accrual, possible) / mcap * 100).toFixed(2)}% of market value)` : ""}.`);
    if (saidMaterial) w.push(`Its ${saidMaterial.form} filed ${saidMaterial.filed} calls legal losses reasonably possible and possibly material, with no size: "${String(saidMaterial.quote).slice(0, 220)}"`);
    if (flagged) w.push(...flagged.lines);
    for (const n of [...legalNews, ...mgmt].slice(0, 4)) w.push(newsLine(n));
    if (worseUsd > 0 || governance) {
      exposure.legal = { applies: true, worseUsd: Math.round(worseUsd), governance, ...(governance ? { governanceErp } : {}), ...(flagged ? { filingFlags: flagged.kinds } : {}), overhang, accrualUsd: accrual || null, possibleHighUsd: possible || null,
        note: worseUsd > 0 ? `Worse case: a loss of ${usdTxt(worseUsd)} beyond what is booked (the larger of the reasonably possible loss, the reserve again, a sized news item, or 1% of market value when bad legal news or the company's own warning of a material loss has no size).` : "Governance only: a higher risk premium in the worse case." };
      if (flagged) exposure.legal.note += ` Its own SEC filings carry ${flagged.kinds.length === 1 ? "a red flag" : `${flagged.kinds.length} red flags`}: the worse case adds ${governanceErp} points to the return investors ask for${governanceErp >= 0.9 ? " (about what companies with unfixed control problems have paid)" : ""}.`;
      let worse = 8, lifted = overhang ? 8 : 3;
      if (negLegal.length) worse += 15;
      if (legalNews.some((n) => n.review)) worse += 5;
      if (material) worse += 5;
      if (governance) worse += 10;
      if (flagged) worse += flagged.odds;
      if (legalNews.some((n) => fnum(n.surprise) != null && n.surprise > 0)) lifted += 10;
      odds.legal = { worse: clampN(worse, 3, 50), lifted: clampN(lifted, 2, 40) };
    } else {
      exposure.legal = { applies: false, note: legal ? "No legal reserve or possible-loss figure in its SEC filings and no legal or leadership news." : "No legal reserve figure read from SEC filings yet and no legal or leadership news." };
    }
    why.legal = w;
  }

  // Demand and margins (the gate): estimate revisions, guidance and earnings
  // news, the AI buildout stage for its roles, recession odds.
  {
    const w = [];
    let worse = 15, lifted = 15;
    // Next fiscal year's estimate when the site has it, this year's otherwise,
    // each named for the year it is (it used to call this year's "next-year").
    const revNext = fnum(row.context?.nextRevision30);
    const rev = revNext ?? fnum(row.context?.revision30);
    const revYear = revNext != null ? "Next fiscal year's" : "This fiscal year's";
    if (rev != null) {
      if (rev <= -3) { worse += 10; w.push(`${revYear} EPS estimate down ${Math.abs(rev).toFixed(1)}% in 30 days.`); }
      else if (rev <= -1) { worse += 5; w.push(`${revYear} EPS estimate down ${Math.abs(rev).toFixed(1)}% in 30 days.`); }
      else if (rev >= 3) { lifted += 8; worse -= 3; w.push(`${revYear} EPS estimate up ${rev.toFixed(1)}% in 30 days.`); }
      else w.push(`${revYear} EPS estimate ${rev >= 0 ? "up" : "down"} ${Math.abs(rev).toFixed(1)}% in 30 days.`);
    }
    for (const n of news.filter((x) => x.type === "guidance" || x.type === "earnings").slice(0, 3)) {
      if (fnum(n.surprise) != null && n.surprise < 0) worse += 10;
      else if (fnum(n.surprise) != null && n.surprise > 0) lifted += 6;
      w.push(newsLine(n));
    }
    if (role && ctx.aiStage && (role === "supplier" || role === "power" || role === "borrower")) {
      if (ctx.aiStage.id === "bust") { worse += 10; w.push(`AI buildout stage "${ctx.aiStage.label}": orders fall faster than the build slows (Booms & busts).`); }
      else if (ctx.aiStage.id === "late" || ctx.aiStage.id === "strain") { worse += 5; w.push(`AI buildout stage "${ctx.aiStage.label}".`); }
    }
    if (fnum(ctx.recessionOdds) != null) {
      const beta = fnum(row.sens?.marketBeta) ?? fnum(f.beta) ?? 1;
      const add = Math.round(ctx.recessionOdds * (beta >= 1.2 ? 0.3 : 0.2));
      worse += add;
      w.push(`Kalshi recession odds ${pctTxt(ctx.recessionOdds)}${beta >= 1.2 ? " and a high beta" : ""}.`);
    }
    const cc = row.concentration;
    if (cc && fnum(cc.top) != null && cc.top >= 0.1) {
      const many = (cc.customers || []).length > 1 && fnum(cc.topSum) != null;
      w.push(`${many ? `${cc.customers.length} customers were ${pctTxt(cc.topSum * 100)}` : `One customer was ${pctTxt(cc.top * 100)}`} of revenue in its ${cc.basis === "annual" ? "annual report" : "newest report"} (${cc.periodEnd})${many ? `, the largest ${pctTxt(cc.top * 100)}` : ""}: one of them ordering less would show. Not in the odds.`);
    }
    const fc = row.context?.forecast;
    if (fc && fnum(fc.epsYoy) != null) w.push(`Our Earnings Forecast: EPS ${fc.epsYoy >= 0 ? "+" : ""}${fc.epsYoy.toFixed(1)}% vs a year ago for the quarter to ${fc.quarterEnd || "next report"}.`);
    exposure.demand = { applies: true, note: "Demand breaks: first-year growth and EPS growth fall by at least 5 points (60% of today's), earnings take a 10-35% hit and margins lose 3 points. Beats: 3 points more growth, a point more margin." };
    odds.demand = { worse: clampN(worse, 5, 70), lifted: clampN(lifted, 3, 40) };
    why.demand = w;
  }

  // Geopolitical tail: the chip supply chain only.
  {
    const w = [];
    const geo = geoShares(segments);
    const taiwanLink = lines.some((l) => l.rule === "taiwan");
    let e = 0;
    if (sym === "TSM") e = 1;
    else if (taiwanLink) e = 0.6;
    else if (topicsOf(sym).includes("chips-export") && role === "supplier") e = 0.5;
    else if (geo.taiwan != null && geo.taiwan >= 0.1) e = 0.5;
    if (e > 0) {
      const t = ctx.taiwan;
      const p = t && fnum(t.pYear) != null ? clampN(t.pYear, 2, 20) : 3;
      if (t) w.push(`Prediction market: "${t.title}" at ${pctTxt(t.pct)}${t.daysLeft != null ? ` (closes in ${t.daysLeft} days; about ${t.pYear}% a year)` : ""}.`);
      else w.push("No open Taiwan line; a 3% yearly chance is assumed.");
      if (geo.taiwan != null) w.push(`Taiwan was ${pctTxt(geo.taiwan * 100)} of revenue in the SEC split (billing place, not always where chips end up).`);
      exposure.geo = { applies: true, exposure: e, note: `A shock cuts earnings ${Math.round(40 * e)}% and adds ${(1.5 * e).toFixed(1)} points of risk premium.` };
      odds.geo = { worse: p, lifted: 0 };
    } else exposure.geo = { applies: false, note: "Not in the chip supply chain the Taiwan lines link to." };
    why.geo = w;
  }
  // Trends in money and prices: the stock's own trend read (row.trends, from
  // lib/valuation-trends.mjs): hyperscaler capex by role, its own money
  // raising, its sector's money flow, its price trend.
  {
    const tr = row.trends;
    const w = [];
    for (const it of tr?.items || []) w.push(`${it.label}${fnum(it.effectPct) != null && it.effectPct !== 0 ? ` (${it.effectPct > 0 ? "+" : ""}${it.effectPct}% if it keeps going)` : ""}: ${it.read}`);
    if (tr && tr.applies && tr.odds) {
      exposure.trends = { applies: true, moves: tr.moves, reverseMoves: tr.reverseMoves || tr.moves, orient: tr.orient, effectPct: tr.effectPct, note: tr.note };
      odds.trends = { worse: tr.odds.worse, lifted: tr.odds.lifted };
    } else {
      exposure.trends = { applies: false, note: tr ? (tr.note || "No trend with a priced move for this stock.") : "Trend read off (VALUATION_TRENDS=0) or not built." };
    }
    why.trends = w;
  }
  return { v: VALUATION_UMBRELLA_VERSION, exposure, odds, why };
}

// Joins the umbrella onto every Valuation lab row (in place) and adds the
// baked summary at the default inputs. `lab` is the buildValuationLab()
// result; `labFactory` the valuationLabFactory() object.
export function attachUmbrella(labFile, labFactory, { chains = {}, ctx = {}, creditBySym = {}, policyNewsState = null, predictionState = null, legalBySym = {}, nowMs = Date.now() } = {}) {
  const U = valuationUmbrellaFactory(labFactory);
  let n = 0;
  for (const row of Object.values(labFile?.rows || {})) {
    const sym = row.symbol;
    try {
      row.umbrella = umbrellaExposure({
        row, ctx, credit: creditBySym[sym] || null,
        docs: frDocsFor(policyNewsState, sym, nowMs), lines: linkedLines(predictionState, sym, nowMs),
        legal: legalBySym[sym] || null, segments: chains[sym]?.fundamentals?.segments || null,
      });
      const def = labFactory.defaults(row);
      const ev = U.evaluate(row, def.inputs);
      if (ev) {
        // What each rung of the policy ladder would do to the value, the other
        // factors at their odds.
        const px = row.umbrella.exposure.policy;
        for (const rung of px?.ladder || []) {
          const at = U.evaluate({ ...row, umbrella: { ...row.umbrella, exposure: { ...row.umbrella.exposure, policy: { ...px, atRisk: rung.share, atRiskFrom: "news" } } } }, def.inputs);
          const v = at?.factors.find((x) => x.key === "policy")?.states.find((x) => x.id === "worse")?.value;
          if (fnum(v) != null) rung.value = round2(v);
        }
        row.umbrella.base = { clean: ev.clean, today: ev.today, lifted: ev.lifted, stress: ev.stress, gapPct: ev.gapPct, chanceAbove: ev.chanceAbove, impliedTogether: ev.together?.pct ?? null, oursAvgWorse: ev.oursAvgWorse };
        n++;
      }
    } catch (err) {
      row.umbrella = { v: VALUATION_UMBRELLA_VERSION, error: String(err?.message || err).split("\n")[0].slice(0, 200) };
    }
  }
  labFile.umbrella = {
    version: VALUATION_UMBRELLA_VERSION, count: n,
    ctx: { fed: ctx.fed || null, pricedPts: ctx.pricedPts ?? null, cpi: ctx.cpi ?? null, hyOas: ctx.hyOas ?? null, hyOasChg5d: ctx.hyOasChg5d ?? null, aiStage: ctx.aiStage || null, recessionOdds: ctx.recessionOdds ?? null, taiwan: ctx.taiwan || null,
      trendTilts: ctx.trends ? { rates: ctx.trends.rates?.tilt || null, spreads: ctx.trends.spreads?.tilt || null, issuance: ctx.trends.issuance?.tilt || null, raising: ctx.trends.raising?.tilt || null } : null },
    note: "Seven factors over each value: rates path, financing squeeze, policy and export rules, legal and governance, demand and margins, a geopolitical tail for the chip supply chain, and trends in money and prices. Odds are set by written rules from the build's own data (levels and, since 2026-12-01, which way they are moving) and can be changed on the page. Display only; nothing here changes a pick, a grade, a gate or an engine.",
  };
  return n;
}

// Sales a labeled news item puts at risk (2026-12-22, owner: "implement 1-4",
// look-through revenue): the largest stated amount among negative regulatory
// and legal items that hit revenue or guidance, as a share of a year's
// revenue. An amount for one quarter counts four times. Capped at half.
const REVENUE_HITS = new Set(["revenue", "guidance"]);
export function revenueAtRisk(news, revenue) {
  const rev = pos(revenue);
  if (!rev) return null;
  let best = null;
  for (const n of news || []) {
    if ((n?.type !== "regulatory" && n?.type !== "legal") || !REVENUE_HITS.has(n.hits) || !(fnum(n.surprise) < 0) || !pos(n.amountUsdM)) continue;
    const quarterly = /\bq[1-4]\b|\bquarter\b|\bthree months\b/i.test(String(n.period || ""));
    const usd = n.amountUsdM * 1e6 * (quarterly ? 4 : 1);
    if (!best || usd > best.usd) best = { usd, quarterly, item: n };
  }
  if (!best || best.usd / rev < 0.005) return null;
  return { ...best, share: Math.min(0.5, best.usd / rev) };
}

// ---- SEC loss contingencies (free XBRL frames, once a week) ---------------
// One frames call returns every filer's value for a concept at a quarter
// end, so three concepts over the two latest quarter ends cover the whole
// universe in at most six calls a week.
export const LEGAL_CONCEPTS = Object.freeze([
  { tag: "LossContingencyAccrualAtCarryingValue", key: "accrualUsd" },
  { tag: "LossContingencyEstimateOfPossibleLoss", key: "possibleHighUsd" },
  { tag: "LossContingencyRangeOfPossibleLossMaximum", key: "rangeMaxUsd" },
]);
export const LEGAL_REFRESH_DAYS = 7;

// The two most recent calendar quarter ends at least 50 days back (10-Qs
// are due 40-45 days after the quarter).
export function legalPeriods(nowMs = Date.now()) {
  const d = new Date(nowMs - 50 * DAY);
  let y = d.getUTCFullYear(), q = Math.floor(d.getUTCMonth() / 3); // the quarter before the one d is in
  if (q === 0) { y -= 1; q = 4; }
  const out = [];
  for (let i = 0; i < 2; i++) { out.push(`CY${y}Q${q}I`); q -= 1; if (q === 0) { y -= 1; q = 4; } }
  return out;
}

export function legalDue(state, nowMs = Date.now()) {
  const t = Date.parse(state?.legal?.fetchedAt || "");
  return !Number.isFinite(t) || nowMs - t >= LEGAL_REFRESH_DAYS * DAY;
}

// cikMap: Map(symbol -> CIK number), the whole SEC list; symbols: the
// covered names to keep (others are dropped so the state stays small).
// fetchJson(url) -> parsed JSON or throws.
export async function fetchLegalFrames({ cikMap, symbols = null, fetchJson, nowMs = Date.now(), maxCalls = 6 } = {}) {
  const keep = Array.isArray(symbols) && symbols.length ? new Set(symbols) : null;
  // One CIK can carry two share classes (GOOG and GOOGL): both get the row.
  const symByCik = new Map();
  for (const [sym, cik] of cikMap || []) if (cik != null && (!keep || keep.has(sym))) { const k = Number(cik); if (!symByCik.has(k)) symByCik.set(k, []); symByCik.get(k).push(sym); }
  const periods = legalPeriods(nowMs);
  const bySym = {}, errors = [];
  let calls = 0;
  // Latest period first; an older period fills only what the newer lacks.
  for (const period of periods) {
    for (const c of LEGAL_CONCEPTS) {
      if (calls >= maxCalls) break;
      calls++;
      try {
        const j = await fetchJson(`https://data.sec.gov/api/xbrl/frames/us-gaap/${c.tag}/USD/${period}.json`);
        for (const r of Array.isArray(j?.data) ? j.data : []) {
          const syms = symByCik.get(Number(r.cik));
          const v = fnum(r.val);
          if (!syms || v == null || v < 0) continue;
          for (const sym of syms) {
            const row = (bySym[sym] ||= { period: null, end: null });
            if (row[c.key] != null && row.period && row.period !== period) continue;
            row[c.key] = Math.max(row[c.key] || 0, v);
            if (!row.period) { row.period = period; row.end = dayOf(r.end) || null; }
          }
        }
      } catch (err) {
        errors.push(`${c.tag} ${period}: ${String(err?.message || err).split("\n")[0].slice(0, 120)}`);
      }
    }
  }
  return { fetchedAt: new Date(nowMs).toISOString(), periods, calls, errors, bySym };
}

// ---- Daily log and the three-month check ----------------------------------
export const UMBRELLA_LOG_KEEP_DAYS = 400;
export const UMBRELLA_CHECK_DAYS = 91;

// One row per stock per ET day (the day's last build wins): price, clean,
// risk-weighted, lifted, stress, the analysts' mean target and the
// all-at-once implied chance.
export function updateUmbrellaLog(state, labFile, { nowMs = Date.now() } = {}) {
  const s = state && typeof state === "object" ? state : {};
  s.version = VALUATION_UMBRELLA_VERSION;
  s.log ||= {};
  const date = etDay(nowMs);
  const rows = {};
  for (const row of Object.values(labFile?.rows || {})) {
    const b = row.umbrella?.base;
    if (!b || fnum(row.spot) == null) continue;
    rows[row.symbol] = [round2(row.spot), b.clean, b.today, b.lifted, b.stress, round2(row.street?.source === "webull-backup" ? null : row.street?.mean), b.impliedTogether];
  }
  if (Object.keys(rows).length) s.log[date] = { at: new Date(nowMs).toISOString(), v: VALUATION_UMBRELLA_VERSION, rows };
  const keepFrom = new Date(nowMs - UMBRELLA_LOG_KEEP_DAYS * DAY).toISOString().slice(0, 10);
  for (const d of Object.keys(s.log)) if (d < keepFrom) delete s.log[d];
  return s;
}

// For every logged day at least 91 days old, the price about 91 days later
// (the first logged day on or after) against each guess made that day:
// the Mingstreet value, the clean value, the analysts' mean target and "no
// change". Median absolute miss in percent, and how often the price moved
// the way the Mingstreet value pointed. Measurement only.
export function umbrellaCheck(state, { nowMs = Date.now() } = {}) {
  // Rows are split by the umbrella version they were logged under, so a
  // rule change (trends, version 2) is checked on its own.
  const dates = Object.keys(state?.log || {}).sort();
  if (!dates.length) return { status: "collecting", firstCheck: null, pairs: 0 };
  const firstCheck = new Date(Date.parse(`${dates[0]}T12:00:00Z`) + UMBRELLA_CHECK_DAYS * DAY).toISOString().slice(0, 10);
  const today = etDay(nowMs);
  const miss = { today: [], clean: [], street: [], flat: [] };
  const byV = {};
  let pairs = 0, dirN = 0, dirHit = 0;
  const from = new Set();
  for (const d0 of dates) {
    const target = new Date(Date.parse(`${d0}T12:00:00Z`) + UMBRELLA_CHECK_DAYS * DAY).toISOString().slice(0, 10);
    if (target > today) break;
    const d1 = dates.find((d) => d >= target);
    if (!d1) continue;
    const r0 = state.log[d0].rows || {}, r1 = state.log[d1].rows || {};
    for (const [sym, a] of Object.entries(r0)) {
      const p1 = fnum(r1[sym]?.[0]), p0 = fnum(a[0]);
      if (!(p1 > 0) || !(p0 > 0)) continue;
      pairs++; from.add(d0);
      const m = (g) => (fnum(g) != null && g > 0 ? Math.abs(g / p1 - 1) * 100 : null);
      const add = (k, g) => { const v = m(g); if (v != null) miss[k].push(v); };
      add("today", a[2]); add("clean", a[1]); add("street", a[5]); add("flat", p0);
      const vk = String(state.log[d0].v || 1);
      byV[vk] = byV[vk] || { pairs: 0, today: [], flat: [] };
      byV[vk].pairs++;
      { const v1 = m(a[2]); if (v1 != null) byV[vk].today.push(v1); const v2 = m(p0); if (v2 != null) byV[vk].flat.push(v2); }
      if (fnum(a[2]) != null && Math.abs(a[2] / p0 - 1) >= 0.03 && p1 !== p0) { dirN++; if (Math.sign(a[2] - p0) === Math.sign(p1 - p0)) dirHit++; }
    }
  }
  const med = (xs) => { if (!xs.length) return null; const s = [...xs].sort((x, y) => x - y); const k = Math.floor(s.length / 2); return round1(s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2); };
  if (!pairs) return { status: "collecting", firstCheck, pairs: 0, loggedDays: dates.length };
  return {
    status: "checked", firstCheck, pairs, days: from.size, loggedDays: dates.length,
    medianMissPct: { mingstreet: med(miss.today), clean: med(miss.clean), street: med(miss.street), noChange: med(miss.flat) },
    direction: dirN ? { n: dirN, hitPct: round1(dirHit / dirN * 100) } : null,
    byVersion: Object.fromEntries(Object.entries(byV).map(([vk, b]) => [vk, { pairs: b.pairs, medianMissPct: { mingstreet: med(b.today), noChange: med(b.flat) } }])),
  };
}
