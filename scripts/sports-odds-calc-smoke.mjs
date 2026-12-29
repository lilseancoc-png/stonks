// Smoke test for the Odds & EV calculator (lib/sports/odds-calc.mjs) and the
// 2026-12-13 push fixes in the parlay check and the breakeven multiplier.
// Every number is checked against math written out separately here (closed
// forms and brute-force enumeration), not against the module's own helpers.
import assert from 'node:assert/strict';
import { oddsCalcFactory } from '../lib/sports/odds-calc.mjs';
import { parsePrice } from '../lib/sports/bets.mjs';
import { shinProbabilities } from '../lib/sports/nba-market.mjs';
import { valueOutcomes } from '../lib/sports/entry-price.mjs';
import { parlayCheck } from '../lib/sports/parlay-check.mjs';
import { breakevenMultiplier } from '../lib/sports/journal.mjs';
import { sportsFactory } from './render/sports-client.mjs';
import { readFileSync } from 'node:fs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const near = (a, b, m, tol = 1e-5) => { assert.ok(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b}`); checks++; };
const C = oddsCalcFactory();

// ---- Odds ------------------------------------------------------------------
near(C.parseOdds('-110').decimal, 1 + 100 / 110, '-110', 1e-4);
near(C.parseOdds('+150').decimal, 2.5, '+150');
eq(C.parseOdds('+150').american, 150);
eq(C.parseOdds('1.5').american, -200, 'decimal 1.5 is -200');
near(C.parseOdds('55%').implied, 0.55, '55% implied');
near(C.parseOdds('62c').cents, 62, '62c', 0.01);
eq(C.parseOdds('2', 'american').error != null, true, 'American 2 is refused, not read as +200 or decimal');
near(C.parseOdds('2', 'decimal').decimal, 2, 'decimal 2 when asked');
near(C.parseOdds('40', 'cents').decimal, 2.5, '40 cents');
for (const bad of ['-50', '+80', '1', '0', 'abc', '', '-100.5x']) ok(C.parseOdds(bad).error, 'refused: ' + bad);
for (const raw of ['-110', '+150', '150', '−200', '1.91', '62¢', '62c', '.62', '0.5', '7', '7.0', '+600', '14¢', '99c', 'abc', '-50', '', '1001', '100000', '+100000', '-100', '+100']) {
  const a = parsePrice(raw), b = C.parseOdds(raw);
  eq(b.error ? null : b.decimal, a ? a.decimal : null, 'the calculator and the site read ' + JSON.stringify(raw) + ' the same');
}
eq([C.parseChance('55'), C.parseChance('55%'), C.parseChance('0.55'), C.parseChance('100'), C.parseChance('x')], [0.55, 0.55, 0.55, null, null], 'chances');

// ---- No-vig -------------------------------------------------------------------
{
  const nv = C.noVig(['-110', '-110']);
  near(nv.sides[0].fair, 0.5, 'a -110/-110 market is 50/50');
  near(nv.hold, 1 - 1 / (2 * 110 / 210), 'hold of -110/-110 is 4.55%');
  for (const m of [['-350', '+280'], ['+120', '+240', '+210'], ['-1000', '+600'], ['1.5', '2.9']]) {
    const r = C.noVig(m), imp = m.map((x) => 1 / parsePrice(x).decimal), s = shinProbabilities(imp);
    r.sides.forEach((side, i) => near(side.fair, s[i], 'Shin matches the site for ' + m.join('/'), 1e-6));
    near(r.sides.reduce((a, x) => a + x.fair, 0), 1, 'fair chances add to 1');
    near(r.sides.reduce((a, x) => a + x.power, 0), 1, 'power chances add to 1', 1e-5);
    const tot = imp.reduce((a, b) => a + b, 0);
    r.sides.forEach((side, i) => near(side.proportional, imp[i] / tot, 'proportional', 1e-6));
  }
  const fav = C.noVig(['-1000', '+600']).sides;
  ok(fav[1].fair < fav[1].proportional, 'Shin gives the long shot less than the proportional method');
  ok(C.noVig(['+110', '+110']).error, 'prices under 100% are refused as an arbitrage or typo');
  ok(C.noVig(['-110']).error, 'one side is not a market');
}

// ---- One bet ----------------------------------------------------------------------
{
  const d = 1 + 100 / 110;
  const r = C.bet({ price: '-110', chance: '55%', stake: 10 });
  near(r.ev_per_dollar, 0.55 * (d - 1) - 0.45, 'EV of -110 at 55%');
  near(r.expected_profit, Math.round(10 * (0.55 * (d - 1) - 0.45) * 100) / 100, 'profit on $10', 1e-9);
  near(r.breakeven, 1 / d, 'breakeven 52.38%');
  const b = d - 1, kel = (b * 0.55 - 0.45) / b;
  near(r.sizing.kelly_full, kel, 'binary Kelly (bp − q) ÷ b');
  near(r.sizing.stake_share, kel * 0.25, 'quarter Kelly by default');
  // With a push: the same game check the MCP made (OKC −4, 51.73% win, 3.11% push).
  const p = C.bet({ price: '-110', chance: 0.5173, push: 0.0311 });
  near(p.breakeven, (1 - 0.0311) / d, 'push-aware breakeven (1 − push) ÷ d');
  near(p.ev_per_dollar, 0.5173 * (d - 1) - (1 - 0.5173 - 0.0311), 'EV with a push');
  ok(p.ev_per_dollar > 0 && p.edge_pts > 0, 'the push leg is +EV and above its breakeven');
  const lose = 1 - 0.5173 - 0.0311, kp = (0.5173 * (d - 1) - lose) / ((d - 1) * (0.5173 + lose));
  near(p.sizing.kelly_full, kp, 'Kelly with a push (p·b − q) ÷ (b·(p + q))');
  eq(C.bet({ price: '+200', chance: 0.2 }).sizing.kelly_full, 0, 'no Kelly stake without an edge');
  ok(C.bet({ price: '-110', chance: 0.7, push: 0.4 }).error, 'win + push over 100% is refused');
  eq(C.bet({ price: '-110' }).chance, undefined, 'odds alone give the conversions only');
  eq(C.bet({ price: '+100', chance: 0.5 }).verdict, 'break_even');
}

// ---- Kelly solver against a brute-force grid ---------------------------------------
{
  const rows = [[0.3, 4], [0.2, 1], [0.1, 0.4], [0.4, 0]];
  const f = C.kelly(rows);
  const G = (x) => rows.reduce((a, [p, R]) => a + p * Math.log(1 + x * (R - 1)), 0);
  let best = 0, bestG = -Infinity;
  for (let x = 0; x < 0.999; x += 0.0001) { const g = G(x); if (g > bestG) { bestG = g; best = x; } }
  near(f, best, 'multi-outcome Kelly is the growth maximum', 2e-4);
}

// ---- Parlay against brute force and the site's pricer -------------------------------
{
  const legs = [{ price: '-350', chance: 0.74 }, { price: '-110', chance: 0.5173, push: 0.0311 }, { price: '1.25', chance: 0.7955 }];
  const r = C.parlay({ legs, stake: 10 });
  const ds = legs.map((l) => parsePrice(l.price).decimal), ps = [0.74, 0.5173, 0.7955], qs = [0, 0.0311, 0];
  // Brute force: every win/push/lose combination.
  let gross = 0, allWin = 1;
  for (let a = 0; a < 27; a++) {
    const code = [a % 3, Math.floor(a / 3) % 3, Math.floor(a / 9)];
    let pr = 1, R = 1, lost = false, pushes = 0;
    code.forEach((c, i) => { if (c === 2) { pr *= ps[i]; R *= ds[i]; } else if (c === 1) { pr *= qs[i]; pushes++; } else { pr *= 1 - ps[i] - qs[i]; lost = true; } });
    gross += pr * (lost ? 0 : R);
  }
  ps.forEach((p) => { allWin *= p; });
  near(r.ev_per_dollar, gross - 1, 'parlay EV matches brute force');
  near(r.ev_per_dollar, -0.0363, 'and the site’s evaluation of the same parlay (−3.6%)', 1e-4);
  near(r.chance_all_win, allWin, 'chance all win');
  near(r.decimal, ds.reduce((a, b) => a * b, 1), 'combined odds', 1e-3);
  // The site's pricer, fed the same independent outcomes.
  const outcomes = [];
  for (let a = 0; a < 27; a++) {
    const code = [a % 3, Math.floor(a / 3) % 3, Math.floor(a / 9)];
    let pr = 1; code.forEach((c, i) => { pr *= c === 2 ? ps[i] : c === 1 ? qs[i] : 1 - ps[i] - qs[i]; });
    if (pr > 0) outcomes.push([code.join(''), pr]);
  }
  const site = valueOutcomes({ outcomes, n: 3, stake: 1, format: 'parlay', payouts: {}, prices: ds });
  near(r.ev_per_dollar, site.expected_roi, 'the calculator and the site’s pricer agree', 1e-4);
  eq(r.sizing.kelly_full, 0, 'no Kelly stake on a −EV parlay');
  // Boost: +50% on the profit, capped.
  const bst = C.parlay({ legs: [{ price: '+100', chance: 0.5 }, { price: '+100', chance: 0.5 }], stake: 10, boost: 50 });
  near(bst.boosted_decimal, 1 + 3 * 1.5, 'boost lifts the profit by 50%');
  near(bst.ev_per_dollar, 0.25 * 5.5 - 1, 'boosted EV');
  const cap = C.parlay({ legs: [{ price: '+100', chance: 0.5 }, { price: '+100', chance: 0.5 }], stake: 10, boost: 50, maxBoost: 5 });
  near(cap.boosted_decimal, 4 + 0.5, 'boost cap $5 on $10 adds 0.5×');
  eq(C.parlay({ legs: [{ price: '-110' }, { price: '+120' }] }).status, 'needs_chances', 'odds alone give the price only');
  // Fair odds with a push (2026-12-22): priced at them, the parlay breaks even.
  const half = (price) => C.parlay({ legs: [{ price, chance: 0.5, push: 0.05 }, { price, chance: 0.5, push: 0.05 }], stake: 10 });
  near(half('+100').fair_decimal, 1.9 * 1.9, 'fair odds multiply each leg’s own (1 − push) ÷ win');
  eq(half('+100').fair_american, 261, 'two 50% legs that push 5% are fair at +261, not +300');
  near(half('1.9').ev_per_dollar, 0, 'and at that price the expected return is zero');
  near(C.parlay({ legs: [{ price: '+100', chance: 0.5 }, { price: '+100', chance: 0.4 }], stake: 10 }).fair_decimal, 5, 'no push: still 1 ÷ the chance both win');
  ok(C.parlay({ legs: [{ price: '-110' }] }).error, 'one leg is not a parlay');
}

// ---- Pick'em against brute force ---------------------------------------------------
{
  const ps = [0.6, 0.58, 0.62];
  const dist = [0, 0, 0, 0];
  for (let m = 0; m < 8; m++) { let pr = 1, k = 0; ps.forEach((p, i) => { const hit = (m >> i) & 1; pr *= hit ? p : 1 - p; k += hit; }); dist[k] += pr; }
  const pw = C.pickem({ format: 'power', payouts: { 3: 6 }, chances: ps });
  near(pw.ev_per_dollar, dist[3] * 6 - 1, 'power EV');
  near(pw.breakeven_per_pick, Math.pow(1 / 6, 1 / 3), 'power per-pick breakeven is the cube root of 1/6');
  near(pw.sizing.kelly_full, (dist[3] * 6 - 1) / 5, 'power Kelly (pR − 1) ÷ (R − 1)');
  const fx = C.pickem({ format: 'flex', payouts: { 2: 1, 3: 3 }, chances: ps });
  near(fx.ev_per_dollar, dist[2] * 1 + dist[3] * 3 - 1, 'flex EV');
  near(fx.breakeven_per_pick, Math.sqrt(1 / 3), 'flex 3-pick breakeven solves 3p² = 1');
  ok(C.pickem({ format: 'power', payouts: { 2: 1, 3: 6 }, chances: ps }).error, 'a power play pays only all-hit');
  eq(C.pickem({ format: 'power', payouts: { 3: 6 }, chances: [0.6, '', 0.5] }).status, 'needs_chances');
}

// ---- Parlay check: the push fix ---------------------------------------------------------
{
  const legs = [{ probability: 0.74, push: 0 }, { probability: 0.5173, push: 0.0311 }, { probability: 0.7955, push: 0 }];
  const d = 1 + 100 / 110;
  const priced = parlayCheck({ evaluation: { expected_roi: -0.036 }, legs, format: 'parlay', payouts: {}, prices: [1.2857, d, 1.25], stake: 10 });
  near(priced.picks[1].needs, (1 - 0.0311) / d, 'a priced leg with a push needs (1 − push) ÷ odds', 1e-4);
  ok(priced.picks[1].gap_pts > 0 && !priced.short_picks.includes(2), 'the +EV spread leg is no longer marked short');
  // One price for the whole parlay: at the needed chance the entry breaks even.
  const two = [{ probability: 0.6, push: 0.05 }, { probability: 0.55, push: 0.04 }];
  const one = parlayCheck({ evaluation: { expected_roi: 0 }, legs: two, format: 'parlay', payouts: { 2: 3.5 }, stake: 10 });
  const ev = (p0) => { // brute force, one price 3.5, push with no loss = stake back
    const P = [p0, 0.55], Q = [0.05, 0.04]; let g = 0;
    for (let a = 0; a < 9; a++) { const c = [a % 3, Math.floor(a / 3)]; let pr = 1, lost = false, all = true;
      c.forEach((x, i) => { if (x === 2) pr *= P[i]; else if (x === 1) { pr *= Q[i]; all = false; } else { pr *= 1 - P[i] - Q[i]; lost = true; all = false; } });
      g += pr * (lost ? 0 : all ? 3.5 : 1); }
    return g - 1;
  };
  near(ev(one.picks[0].needs), 0, 'a one-price parlay leg’s needed chance breaks the entry even, pushes counted', 1e-3);
  // Power and flex: a push is a miss, as before.
  const pw = parlayCheck({ evaluation: { expected_roi: 0 }, legs: [{ probability: 0.6, push: 0.05 }, { probability: 0.6, push: 0 }], format: 'power', payouts: { 2: 3 }, stake: 10 });
  near(pw.picks[0].needs, 1 / (3 * 0.6), 'power needs 1 ÷ (payout × other chance)', 1e-4);
}

// ---- Breakeven multiplier: a parlay hands the pushed leg back ----------------------------
{
  const legs = [0.74, 0.5173, 0.7955].map((p, i) => ({ kind: 'team', label: 'Bet ' + (i + 1), probability: p, probability_source: 'owner', push: i === 1 ? 0.0311 : 0 }));
  const all = 0.74 * 0.5173 * 0.7955, push = 0.74 * 0.0311 * 0.7955;
  const par = await breakevenMultiplier({ load: async () => null, ev: { legs, format: 'parlay', prices: [1.2857, 1.9091, 1.25], same_game: [] } });
  near(par.breakeven_multiplier, Math.round(((1 - push) / all) * 100) / 100, 'parlay breakeven is (1 − push with no loss) ÷ chance all win', 1e-9);
  ok(/push with no loss/.test(par.explanation), 'and the explanation says so');
  const pw = await breakevenMultiplier({ load: async () => null, ev: { legs, format: 'power', payouts: { 3: 3 }, same_game: [] } });
  near(pw.breakeven_multiplier, Math.round((1 / all) * 100) / 100, 'a power play still counts a push as a miss: 1 ÷ chance', 1e-9);
}

// ---- The page ---------------------------------------------------------------------------
{
  const page = sportsFactory({}, { addEventListener() {}, getElementById() { return null; } }, { oddsCalc: C, hover: (pts) => ' data-hover="' + pts.length + '"' });
  const html = page.calcHtml();
  ok(html.includes('Odds &amp; EV calculator') && html.includes('data-sp-calc-tab="parlay"') && html.includes('data-sp-calc="bet.price"'), 'the Pick Builder shows the calculator');
  page.calcSet('bet.price', '-110'); page.calcSet('bet.chance', '55');
  ok(/Positive expected value/.test(page.calcOutHtml()) && /\+5\.00% of the stake/.test(page.calcOutHtml()), 'a typed bet shows its EV: ' + page.calcOutHtml().slice(0, 80));
  ok(!page.calcSet('bet.__proto__', 'x') && !page.calcSet('nope.x', 'y') && !page.calcSet('parlay.legs.__proto__', 'x') && !page.calcSet('parlay.legs.9.price', 'x') && !page.calcSet('constructor.x', 'y'), 'unknown paths are ignored');
  page.calcSet('bet.chance', '50');
  ok(/2\.4 pts below breakeven/.test(page.calcOutHtml()), 'a short bet reads below breakeven');
  page.calcSet('bet.chance', '55');
  page.calc.tab = 'pickem'; page.calc.pickem.payouts = { 3: 6 }; page.calc.pickem.chances = ['60', '58', '62'];
  const pk = page.calcOutHtml();
  ok(pk.includes('data-hover="4"') && pk.includes('3 hit 21.6%'), 'the pick’em hit chart uses the shared hover with each bar');
  eq(sportsFactory({}, { addEventListener() {}, getElementById() { return null; } }, {}).calcHtml(), '', 'no calculator without the math module');
  const app = readFileSync(new URL('../sports/render.mjs', import.meta.url), 'utf8');
  ok(/oddsCalc: \(\$\{oddsCalcFactory\.toString\(\)\}\)\(\)/.test(app), 'app.js bundles the same factory');
  ok(!/\bimport\b/.test(oddsCalcFactory.toString()) && !/require\(/.test(oddsCalcFactory.toString()), 'the factory is self-contained for bundling');
}

console.log(`sports odds calculator smoke: ${checks} checks passed`);
