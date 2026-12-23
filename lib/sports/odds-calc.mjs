// The free-form odds and EV calculator (owner ask 2026-12-13: "I can do
// calculations for EV, make my parlays and moneylines and get accurate
// information"). Pure, deterministic and self-contained: no imports and no
// outside names, because the Pick Builder page bundles this factory with
// Function.toString (scripts/render/app-js.mjs) and the smoke test
// (scripts/sports-odds-calc-smoke.mjs) imports it in Node. One set of inputs
// always gives one answer on both.
//
// What it answers, all from numbers the owner types (nothing is read):
//   odds        one price in every format (American, decimal, cents, implied
//               chance), strictly read: American needs 100 or more, so -50 or
//               +80 is refused instead of guessed.
//   noVig       the fair chances inside a market's prices (two-way or more):
//               the book's hold, then Shin (the site's method), proportional,
//               additive and power, so the owner sees how much the method moves
//               a long shot.
//   bet         one bet (a moneyline, spread, total or prop) at a price and the
//               owner's chance, with an optional push chance: breakeven, edge,
//               expected profit, fair odds and the Kelly stake.
//   parlay      2 to 12 legs at their own prices: the combined price, the
//               chance all win, the expected profit with pushes dropping a leg,
//               the book's hold on the parlay, Kelly; an optional profit boost.
//   pickem      a power or flex payout table and each pick's chance: the chance
//               of each number of hits, expected profit, the per-pick
//               breakeven, Kelly.
// Every chance is the owner's (or a no-vig chance they copied in). The legs of
// a parlay or a pick'em entry are treated as unrelated: same-game picks move
// together, and the Pick Builder above prices those with measured links.
export function oddsCalcFactory() {
  const VERSION = 1;
  const MAX_DECIMAL = 1001;
  const MAX_PARLAY_LEGS = 12;
  const MAX_PICKEM_LEGS = 8;
  const r = (x, d) => (x == null || !Number.isFinite(x) ? null : Math.round(x * Math.pow(10, d)) / Math.pow(10, d));

  // American odds for a decimal multiplier. Even money is +100 (and -100).
  function americanOf(d) {
    if (!(d > 1)) return null;
    return d >= 2 ? Math.round((d - 1) * 100) : -Math.round(100 / (d - 1));
  }
  function fromDecimal(d, typed) {
    if (!(d > 1) || !(d <= MAX_DECIMAL)) return { error: 'Those odds are out of range (they must pay more than the stake, at most 1000 to 1).' };
    return { decimal: r(d, 4), american: americanOf(d), implied: r(1 / d, 6), cents: r(100 / d, 2), profit_per_dollar: r(d - 1, 4), typed: typed };
  }

  // One typed price. `as`: 'auto' (default), 'american', 'decimal', 'cents' or
  // 'implied'. Auto reads a sign as American, a trailing c or ¢ as cents, a
  // trailing % as an implied chance, a number from 100 up as American (+150)
  // and a number above 1 and below 100 as decimal (2.5). A number between 0
  // and 1 is ambiguous (a chance or cents?) and is read as a chance.
  function parseOdds(raw, as) {
    const mode = as || 'auto';
    if (raw == null || String(raw).trim() === '') return { error: 'Type the odds.' };
    const s = String(raw).trim().replace(/[−–—]/g, '-').replace(/\s+/g, '').toLowerCase();
    let m;
    const american = (sign, a) => {
      if (!(a >= 100)) return { error: 'American odds are 100 or more (−110, +150). For a chance, add % (55%); for decimal odds, choose Decimal.' };
      if (!(a <= 100000)) return { error: 'Those odds are out of range.' };
      return fromDecimal(sign === '-' ? 1 + 100 / a : 1 + a / 100, 'american');
    };
    if (mode === 'american') {
      if (!(m = /^([+-]?)(\d+(?:\.\d+)?)$/.exec(s))) return { error: 'Type American odds like −110 or +150.' };
      return american(m[1] || '+', Number(m[2]));
    }
    if (mode === 'decimal') {
      if (!/^\d*\.?\d+$/.test(s)) return { error: 'Type decimal odds like 1.91 or 2.50.' };
      return fromDecimal(Number(s), 'decimal');
    }
    if (mode === 'cents' || mode === 'implied') {
      if (!(m = /^(\d*\.?\d+)(c|¢|cents?|%)?$/.exec(s))) return { error: mode === 'cents' ? 'Type a price in cents like 62 or 62¢.' : 'Type a chance like 55 or 55%.' };
      let v = Number(m[1]);
      if (v > 0 && v < 1 && !m[2]) v *= 100;
      if (!(v > 0 && v < 100)) return { error: mode === 'cents' ? 'Cents are between 0 and 100.' : 'A chance is between 0% and 100%.' };
      return fromDecimal(100 / v, mode);
    }
    if ((m = /^(\d*\.?\d+)%$/.exec(s))) {
      const v = Number(m[1]);
      return v > 0 && v < 100 ? fromDecimal(100 / v, 'implied') : { error: 'A chance is between 0% and 100%.' };
    }
    if ((m = /^(\d*\.?\d+)(c|¢|cents?)$/.exec(s))) {
      const v = Number(m[1]);
      return v > 0 && v < 100 ? fromDecimal(100 / v, 'cents') : { error: 'Cents are between 0 and 100.' };
    }
    if ((m = /^([+-])(\d+(?:\.\d+)?)$/.exec(s))) return american(m[1], Number(m[2]));
    if (!/^\d*\.?\d+$/.test(s)) return { error: 'Type odds like −110, +150, 1.91, 62¢ or 55%.' };
    const x = Number(s);
    if (x > 0 && x < 1) return fromDecimal(1 / x, 'implied');
    if (x > 1 && x < 100) return fromDecimal(x, 'decimal');
    if (x >= 100) return american('+', x);
    return { error: x === 1 ? 'Decimal odds of 1.00 pay nothing.' : 'Type odds like −110, +150, 1.91, 62¢ or 55%.' };
  }

  // A chance typed as 55, 55% or 0.55. Returns a number in (0, 1) or null.
  function parseChance(raw) {
    if (raw == null) return null;
    if (typeof raw === 'number') return raw > 0 && raw < 1 ? raw : raw >= 1 && raw < 100 ? raw / 100 : null;
    const s = String(raw).trim().replace(/\s+/g, '');
    if (s === '') return null;
    const m = /^(\d*\.?\d+)(%)?$/.exec(s);
    if (!m) return null;
    const v = Number(m[1]);
    if (m[2]) return v > 0 && v < 100 ? v / 100 : null;
    return v > 0 && v < 1 ? v : v >= 1 && v < 100 ? v / 100 : null;
  }

  // Fair price of a chance in every format.
  function fairOdds(p) {
    if (!(p > 0 && p < 1)) return null;
    const d = 1 / p;
    return { decimal: r(d, 4), american: americanOf(d), cents: r(p * 100, 2) };
  }

  // ---- No-vig ---------------------------------------------------------------
  // `implied`: each outcome's raw price chance (1 / decimal). Shin's z solves
  // Σ p_i = 1 (the same equation as lib/sports/nba-market.mjs).
  function shin(implied) {
    const total = implied.reduce((a, b) => a + b, 0);
    if (!(total > 1)) return implied.map((p) => p / total);
    const at = (z) => implied.map((p) => (Math.sqrt(z * z + (4 * (1 - z) * p * p) / total) - z) / (2 * (1 - z)));
    let lo = 0, hi = 0.5;
    for (let i = 0; i < 100; i++) {
      const mid = (lo + hi) / 2, sum = at(mid).reduce((a, b) => a + b, 0);
      if (sum > 1) lo = mid; else hi = mid;
    }
    const z = (lo + hi) / 2;
    return at(z);
  }
  function powerMethod(implied) {
    const total = implied.reduce((a, b) => a + b, 0);
    if (!(total > 1)) return implied.map((p) => p / total);
    // Σ π_i^k = 1, k > 1.
    let lo = 1, hi = 50;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2, sum = implied.reduce((a, p) => a + Math.pow(p, mid), 0);
      if (sum > 1) lo = mid; else hi = mid;
    }
    const k = (lo + hi) / 2;
    return implied.map((p) => Math.pow(p, k));
  }
  // prices: 2 to 20 typed prices for every outcome of ONE market (both sides
  // of a moneyline, a total's over and under, or a three-way soccer market).
  function noVig(prices, as) {
    const list = (prices || []).filter((x) => x != null && String(x).trim() !== '');
    if (list.length < 2) return { error: 'Type the price of every side of the market (at least two).' };
    if (list.length > 20) return { error: 'At most 20 outcomes.' };
    const parsed = list.map((x) => parseOdds(x, as));
    const bad = parsed.findIndex((p) => p.error);
    if (bad >= 0) return { error: 'Side ' + (bad + 1) + ': ' + parsed[bad].error };
    const implied = parsed.map((p) => 1 / p.decimal);
    const total = implied.reduce((a, b) => a + b, 0);
    if (!(total >= 1)) return { error: 'These prices add up to less than 100% (' + r(total * 100, 2) + '%): that is an arbitrage or a typo, not one market. Check that every side is from the same book and line.', overround: r(total, 6) };
    const n = implied.length;
    const methods = {
      shin: shin(implied),
      proportional: implied.map((p) => p / total),
      additive: implied.map((p) => p - (total - 1) / n),
      power: powerMethod(implied),
    };
    if (methods.additive.some((p) => !(p > 0))) methods.additive = null;
    const sides = parsed.map((p, i) => ({
      side: i + 1, typed: String(list[i]), decimal: p.decimal, american: p.american, implied: r(implied[i], 6),
      fair: r(methods.shin[i], 6), fair_odds: fairOdds(methods.shin[i]),
      proportional: r(methods.proportional[i], 6), additive: methods.additive ? r(methods.additive[i], 6) : null, power: r(methods.power[i], 6),
    }));
    return {
      version: VERSION, method: 'shin', overround: r(total, 6), hold: r(1 - 1 / total, 6), vig_pts: r((total - 1) * 100, 3),
      sides,
      note: 'Fair chances take the book’s margin out of its own prices. Shin (used across the site) moves a little more of the margin onto the long shot than the proportional method does. They are the market’s read, not a guarantee.',
    };
  }

  // ---- Kelly ------------------------------------------------------------------
  // rows: [[chance, gross multiplier R]], the chances adding to 1. The stake
  // share f in [0, 1) that maximizes Σ p·ln(1 + f(R − 1)); 0 when the expected
  // return is not above 0. Exact for any number of outcomes (flex, pushes).
  function kelly(rows) {
    const ev = rows.reduce((a, [p, R]) => a + p * R, 0) - 1;
    if (!(ev > 0)) return 0;
    const g = (f) => rows.reduce((a, [p, R]) => a + (p > 0 ? (p * (R - 1)) / (1 + f * (R - 1)) : 0), 0);
    const losesAll = rows.some(([p, R]) => p > 0 && R === 0);
    let lo = 0, hi = losesAll ? 1 - 1e-12 : 1;
    if (!losesAll && g(1) >= 0) return 1;
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (g(mid) > 0) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  }
  function growth(rows, f) {
    return rows.reduce((a, [p, R]) => a + (p > 0 ? p * Math.log(Math.max(1e-300, 1 + f * (R - 1))) : 0), 0);
  }
  function sizing(rows, { bankroll = null, kellyFraction = 0.25 } = {}) {
    const full = kelly(rows);
    const frac = kellyFraction > 0 && kellyFraction <= 1 ? kellyFraction : 0.25;
    const used = full * frac;
    return {
      kelly_full: r(full, 6), kelly_fraction: frac, stake_share: r(used, 6),
      stake: bankroll > 0 ? r(bankroll * used, 2) : null,
      growth_per_bet: r(growth(rows, used), 6),
    };
  }

  // ---- One bet ------------------------------------------------------------------
  // price: typed odds; chance: the owner's chance it WINS; push: the chance it
  // lands exactly on a whole-number line (stake back), 0 by default. Breakeven
  // is the win chance where the expected profit is 0: (1 − push) ÷ decimal.
  function bet({ price, as, chance, push, stake, bankroll, kellyFraction } = {}) {
    const o = parseOdds(price, as);
    if (o.error) return { error: o.error };
    const pP = push == null || push === '' ? 0 : parseChance(push);
    if (push != null && push !== '' && pP == null) return { error: 'Type the push chance like 3 or 3%.', odds: o };
    const pushP = pP || 0;
    const out = { version: VERSION, odds: o, push: r(pushP, 6), breakeven: r((1 - pushP) / o.decimal, 6), breakeven_if_decided: r(1 / o.decimal, 6) };
    const p = parseChance(chance);
    if (chance != null && chance !== '' && p == null) return Object.assign(out, { error: 'Type your chance like 55 or 55%.' });
    if (p == null) return out;
    if (p + pushP > 1 + 1e-9) return Object.assign(out, { error: 'Your win chance and the push chance add up to more than 100%.' });
    const lose = Math.max(0, 1 - p - pushP);
    const profit = p * (o.decimal - 1) - lose;
    const S = stake > 0 ? stake : 1;
    const rows = [[p, o.decimal], [pushP, 1], [lose, 0]].filter(([q]) => q > 0);
    const decided = pushP > 0 ? p / (1 - pushP) : p;
    return Object.assign(out, {
      chance: r(p, 6), lose: r(lose, 6), chance_if_decided: r(decided, 6),
      fair_odds: fairOdds(decided),
      edge_pts: r((p - out.breakeven) * 100, 3),
      ev_per_dollar: r(profit, 6), expected_profit: r(profit * S, 2), stake: r(S, 2),
      verdict: Math.abs(profit) < 0.0005 ? 'break_even' : profit > 0 ? 'positive_ev' : 'negative_ev',
      sizing: sizing(rows, { bankroll, kellyFraction }),
    });
  }

  // ---- Parlay ------------------------------------------------------------------
  // legs: [{ price, as, chance, push }]. A loss loses the parlay; a push drops
  // that leg (its odds become 1), as sportsbooks settle it. boost: a profit
  // boost in percent (25 = +25% on the profit), optional max_boost dollars.
  // Chances are optional: with none, only the price and the book's implied
  // chance; with every leg's, the expected profit and Kelly.
  function parlay({ legs, stake, bankroll, kellyFraction, boost, maxBoost } = {}) {
    const L = (legs || []).filter((l) => l && l.price != null && String(l.price).trim() !== '');
    if (L.length < 2) return { error: 'A parlay needs at least two legs with odds.' };
    if (L.length > MAX_PARLAY_LEGS) return { error: 'At most ' + MAX_PARLAY_LEGS + ' legs.' };
    const S = stake > 0 ? stake : 1;
    const parsed = [];
    for (let i = 0; i < L.length; i++) {
      const o = parseOdds(L[i].price, L[i].as);
      if (o.error) return { error: 'Leg ' + (i + 1) + ': ' + o.error };
      const hasChance = L[i].chance != null && String(L[i].chance).trim() !== '';
      const p = hasChance ? parseChance(L[i].chance) : null;
      if (hasChance && p == null) return { error: 'Leg ' + (i + 1) + ': type the chance like 55 or 55%.' };
      const hasPush = L[i].push != null && String(L[i].push).trim() !== '';
      const q = hasPush ? parseChance(L[i].push) : 0;
      if (hasPush && q == null) return { error: 'Leg ' + (i + 1) + ': type the push chance like 3 or 3%.' };
      if (p != null && p + q > 1 + 1e-9) return { error: 'Leg ' + (i + 1) + ': the win and push chances add up to more than 100%.' };
      parsed.push({ odds: o, chance: p, push: q || 0 });
    }
    const dec = parsed.reduce((a, l) => a * l.odds.decimal, 1);
    const b = boost == null || boost === '' ? 0 : Number(boost);
    if (!(b >= 0 && b <= 500)) return { error: 'A profit boost is 0% to 500%.' };
    const cap = maxBoost > 0 ? maxBoost : null;
    const boosted = (R) => {
      if (!(b > 0) || !(R > 1)) return R;
      let extra = (R - 1) * (b / 100);
      if (cap) extra = Math.min(extra, cap / S);
      return R + extra;
    };
    const top = boosted(dec);
    if (!(top <= MAX_DECIMAL * 1000)) return { error: 'That parlay price is out of range.' };
    const out = {
      version: VERSION, legs: parsed.map((l, i) => ({ leg: i + 1, decimal: l.odds.decimal, american: l.odds.american, implied: l.odds.implied, chance: l.chance != null ? r(l.chance, 6) : null, push: r(l.push, 6), edge: l.chance != null ? r(l.chance * l.odds.decimal + l.push - 1, 6) : null })),
      decimal: r(dec, 4), american: americanOf(dec), implied: r(1 / dec, 6),
      boosted_decimal: b > 0 ? r(top, 4) : null, boosted_american: b > 0 ? americanOf(top) : null,
      stake: r(S, 2), to_win: r(S * (top - 1), 2), payout: r(S * top, 2),
    };
    if (parsed.some((l) => l.chance == null)) return Object.assign(out, { status: 'needs_chances', note: 'Add a chance to every leg for the expected profit.' });
    // Every combination of win / push / lose for unrelated legs (at most 3^12).
    const rows = new Map();
    let allWin = 1, noLoss = 1;
    parsed.forEach((l) => { allWin *= l.chance; noLoss *= l.chance + l.push; });
    const rec = (i, p, mult, pushed) => {
      if (!(p > 0)) return;
      if (i === parsed.length) {
        const R = pushed === parsed.length ? 1 : boosted(mult);
        const k = r(R, 9);
        rows.set(k, (rows.get(k) || 0) + p);
        return;
      }
      const l = parsed[i];
      rec(i + 1, p * l.chance, mult * l.odds.decimal, pushed);
      if (l.push > 0) rec(i + 1, p * l.push, mult, pushed + 1);
    };
    rec(0, 1, 1, 0);
    const lose = Math.max(0, 1 - noLoss);
    if (lose > 0) rows.set(0, (rows.get(0) || 0) + lose);
    const list = [...rows].map(([R, p]) => [p, R]);
    const gross = list.reduce((a, [p, R]) => a + p * R, 0);
    // The odds at which this parlay breaks even: each leg's own fair price
    // (a push gives the stake back, so (1 - push) / win), multiplied. With no
    // push chance this is 1 / the chance all win.
    const fairDec = parsed.reduce((a, l) => a * (l.chance > 0 ? (1 - l.push) / l.chance : Infinity), 1);
    return Object.assign(out, {
      status: 'priced', method: 'independent',
      chance_all_win: r(allWin, 6), chance_some_push: r(noLoss - allWin, 6), chance_lose: r(lose, 6),
      fair_decimal: r(fairDec, 4), fair_american: americanOf(fairDec),
      // What the book keeps on this parlay at these chances: 1 − its expected
      // gross per $1 (a negative hold is the owner's edge).
      hold_at_chances: r(1 - gross, 6),
      ev_per_dollar: r(gross - 1, 6), expected_profit: r((gross - 1) * S, 2),
      verdict: Math.abs(gross - 1) < 0.0005 ? 'break_even' : gross > 1 ? 'positive_ev' : 'negative_ev',
      sizing: sizing(list, { bankroll, kellyFraction }),
      note: 'Legs are treated as unrelated. Legs from one game move together; the Pick Builder above prices those with measured links, and books reprice same-game parlays themselves.',
    });
  }

  // ---- Pick'em ------------------------------------------------------------------
  // P(exactly k of the picks win), unrelated picks.
  function hitDistribution(ps) {
    let dist = [1];
    for (const p of ps) {
      const next = new Array(dist.length + 1).fill(0);
      for (let k = 0; k < dist.length; k++) { next[k] += dist[k] * (1 - p); next[k + 1] += dist[k] * p; }
      dist = next;
    }
    return dist;
  }
  // payouts: { "<hits>": gross multiplier } as the app shows (stake included).
  // format power: pays only when every pick hits; flex: the table as typed.
  // chances: each pick's chance (a push counts as a miss here, as the payout
  // table does; the app's own rule for a push or a void settles the entry).
  function pickem({ format, payouts, chances, stake, bankroll, kellyFraction } = {}) {
    const fmt = format === 'flex' ? 'flex' : 'power';
    const ps = (chances || []).map(parseChance);
    const n = ps.length;
    if (n < 2 || n > MAX_PICKEM_LEGS) return { error: 'A pick’em entry has 2 to ' + MAX_PICKEM_LEGS + ' picks.' };
    const table = {};
    for (const [k, v] of Object.entries(payouts || {})) {
      if (v == null || String(v).trim() === '') continue;
      const kk = Number(k), m = Number(v);
      if (!Number.isInteger(kk) || kk < 0 || kk > n) return { error: 'Payout rows are for 0 to ' + n + ' hits.' };
      if (!(m >= 0 && m <= 100000)) return { error: 'A payout is a multiplier from 0 to 100000.' };
      if (fmt === 'power' && kk !== n && m > 0) return { error: 'A power play pays only when every pick hits; choose Flex for a table with fewer hits.' };
      table[kk] = m;
    }
    if (!(table[n] > 0)) return { error: 'Type the payout for all ' + n + ' picks hitting.' };
    const S = stake > 0 ? stake : 1;
    const valueAt = (p) => hitDistribution(new Array(n).fill(p)).reduce((a, q, k) => a + q * (table[k] || 0), 0);
    let perPick = null;
    if (valueAt(1) >= 1) {
      if (valueAt(0) >= 1) perPick = 0;
      else { let lo = 0, hi = 1; for (let i = 0; i < 100; i++) { const mid = (lo + hi) / 2; if (valueAt(mid) >= 1) hi = mid; else lo = mid; } perPick = hi; }
    }
    const out = { version: VERSION, format: fmt, picks: n, payouts: table, stake: r(S, 2), breakeven_per_pick: r(perPick, 6), breakeven_all_hit: fmt === 'power' ? r(1 / table[n], 6) : null };
    const bad = ps.findIndex((p) => p == null);
    if (bad >= 0) return Object.assign(out, { status: 'needs_chances', note: 'Add a chance to every pick (55 or 55%) for the expected profit.' });
    const dist = hitDistribution(ps);
    const rowsMap = new Map();
    dist.forEach((q, k) => { const R = table[k] || 0; rowsMap.set(R, (rowsMap.get(R) || 0) + q); });
    const rows = [...rowsMap].map(([R, q]) => [q, R]);
    const gross = rows.reduce((a, [q, R]) => a + q * R, 0);
    return Object.assign(out, {
      status: 'priced', method: 'independent',
      distribution: dist.map((q, k) => ({ hits: k, chance: r(q, 6), pays: table[k] || 0 })),
      chance_all_hit: r(dist[n], 6), chance_lose_stake: r(rows.filter(([, R]) => R < 1).reduce((a, [q]) => a + q, 0), 6),
      ev_per_dollar: r(gross - 1, 6), expected_profit: r((gross - 1) * S, 2),
      verdict: Math.abs(gross - 1) < 0.0005 ? 'break_even' : gross > 1 ? 'positive_ev' : 'negative_ev',
      short_picks: ps.map((p, i) => (perPick != null && p < perPick ? i + 1 : null)).filter((x) => x != null),
      sizing: sizing(rows, { bankroll, kellyFraction }),
      note: 'Picks are treated as unrelated; a push counts as a miss, as the payout table does. Picks from one game move together: the Pick Builder above prices those with measured links.',
    });
  }

  return { VERSION, MAX_PARLAY_LEGS, MAX_PICKEM_LEGS, parseOdds, parseChance, fairOdds, americanOf, noVig, shin, kelly, bet, parlay, pickem, hitDistribution };
}
