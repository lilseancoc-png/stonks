// Own currencies in the Earnings Forecast (lib/forecast-currency.mjs): reading
// a company's sales by place, turning it into currencies, the monthly rates,
// and the step added to Latest growth. Then the whole path: the history test
// adopts the rule only when it also beats Latest growth, companies it does not
// touch keep their forecasts, the switch puts everything back, and the text the
// Top Picks grader reads never changes. No network.
// Run: node scripts/forecast-currency-smoke.mjs
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { placeOf, currencySplit, keepSplit, splitAt, currencyRates, currencyShift, isChipCompany, CURRENCY_SERIES, CURRENCY_FRED_IDS, CURRENCY_MAX_SHIFT, CURRENCY_SPLITS_KEPT } from '../lib/forecast-currency.mjs';
import { companyOrigins, buildHistoryLab, growthRules, LAB_MODELS } from '../lib/earnings-forecast-lab.mjs';
import { selectCohort, FORECAST_KEY, makeObservation } from '../lib/earnings-forecast.mjs';
import { SHARED_FRED_IDS } from '../lib/historical-sources.mjs';
import { OWNER_SETTINGS } from '../lib/owner-settings.mjs';
import { isPremiumKey, roleClaimForKey } from '../lib/premium-keys.mjs';
import { buildValuationLab, valuationLabFactory } from '../lib/valuation-lab.mjs';
import { attachUmbrella } from '../lib/valuation-umbrella.mjs';
import { valuationFixture } from './valuation-lab-smoke.mjs';
import { prepareEarningsForecast, readForecastState } from './refresh-earnings-forecast.mjs';
import { graderContextBuilder, graderFullPictureBuilder, buildThesisUserMessage } from './build.mjs';
import { entryPolicyFixture } from './entry-policy-smoke.mjs';
import { historyUniverse, currencyFred, currencyScale } from './fixtures/earnings-forecast-history.mjs';

let checks = 0;
const ok = (cond, label) => { assert.ok(cond, label); checks++; };
const eq = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const DAY = 86400000, asOf = '2026-11-16T12:00:00.000Z';

// --- reading places ------------------------------------------------------------------
{
  const kind = (n) => placeOf(n).kind, codes = (n) => Object.keys(placeOf(n).fx).sort().join(',');
  for (const n of ['US', 'United States', 'U.S.', 'Domestic', 'US Canada', 'United States and Canada', 'North America', 'Americas']) eq(kind(n), 'us', n + ' is the US');
  for (const n of ['Non Us', 'Non-US', 'International', 'International Markets', 'Foreign Countries', 'Outside the United States']) { eq(kind(n), 'all', n + ' is every sale abroad'); eq(codes(n), 'BROAD', n + ' reads the broad dollar'); }
  for (const [n, c] of [['CN', 'CNY'], ['JP', 'JPY'], ['CA', 'CAD'], ['GB', 'GBP'], ['DE', 'EUR'], ['KR', 'KRW'], ['TW', 'TWD'], ['Greater China', 'CNY'], ['Japan', 'JPY'], ['Mexicoand Central America', 'MXN'], ['United Kingdom', 'GBP'], ['Other Countries', 'BROAD'], ['Rest Of World', 'BROAD'], ['Other', 'BROAD'], ['IL', 'BROAD']]) { eq(kind(n), 'place', n); eq(codes(n), c, n + ' reads ' + c); }
  eq(codes('HK'), '', 'a currency pegged to the dollar moves nothing');
  eq(codes('Europe'), 'EUR,GBP', 'Europe is euro and pound'); eq(codes('EMEA'), 'EUR,GBP', 'so is EMEA');
  eq(codes('Asia Pacific'), 'AUD,CNY,INR,JPY,KRW,TWD', 'Asia is a basket');
  eq(codes('Latin America'), 'BRL,MXN', 'Latin America is peso and real');
  eq(kind('Americas Excluding United States'), 'place', 'the Americas without the US is abroad'); eq(codes('Americas Excluding United States'), 'BRL,CAD,MXN', 'and is three currencies');
  eq(kind('Europe Excluding United Kingdom'), 'place', 'an exclusion is never read as the US');
  for (const n of ['Europe', 'Asia Pacific', 'Latin America', 'Americas Excluding United States']) ok(near(Object.values(placeOf(n).fx).reduce((a, b) => a + b, 0), 1), n + ' weights add to one');
  eq(placeOf(null).kind, 'place', 'a missing name does not throw');
}

// --- the split, on the shapes real filings use --------------------------------------------
{
  const rows = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
  const plain = currencySplit({ rows: rows({ US: 50, 'Non Us': 50 }), total: 100, end: '2026-09-30', filed: '2026-10-28' });
  eq([plain.abroad, plain.fx], [0.5, { BROAD: 0.5 }], 'US and outside the US');
  const beside = currencySplit({ rows: rows({ US: 45, 'Non Us': 37, CN: 18 }), total: 100 });
  eq([beside.abroad, beside.fx], [0.55, { BROAD: 0.37, CNY: 0.18 }], 'lines that add up are used as they are');
  const umbrella = currencySplit({ rows: rows({ 'Non Us': 38, Europe: 20, 'Rest Of World': 13, CN: 3, JP: 2 }), total: 100 });
  ok(near(umbrella.abroad, 0.38) && near(umbrella.fx.EUR, 0.15) && near(umbrella.fx.GBP, 0.05) && near(umbrella.fx.CNY, 0.03) && near(umbrella.fx.BROAD, 0.13), 'a total for abroad beside its parts is not counted twice, and the missing US is the rest');
  const partly = currencySplit({ rows: rows({ US: 60, 'Non Us': 40, CN: 10 }), total: 100 });
  eq([partly.abroad, partly.fx], [0.4, { CNY: 0.1, BROAD: 0.3 }], 'one country named inside the total for abroad leaves the rest with it');
  const noUs = currencySplit({ rows: rows({ 'Mexicoand Central America': 8, CN: 4, Other: 4, CA: 3 }), total: 100 });
  ok(near(noUs.abroad, 0.19) && noUs.fx.MXN === 0.08 && noUs.fx.CAD === 0.03, 'a filing that leaves the US out');
  eq(currencySplit({ rows: rows({ US: 50, CN: 10 }), total: 100 }), null, 'with a US line and a hole, nothing is guessed');
  eq(currencySplit({ rows: rows({ US: 90, Europe: 40 }), total: 100 }), null, 'lines above the total are not used');
  eq(currencySplit({ rows: rows({ US: 50, 'Non Us': 50 }), total: null }), null, 'no reported total, no split');
  eq(currencySplit({ rows: [], total: 100 }), null, 'no lines, no split'); eq(currencySplit(), null, 'nothing at all');
  ok(isChipCompany({ industry: 'Semiconductors' }) && isChipCompany({ industry: 'Semiconductor Equipment & Materials' }) && isChipCompany({ sector: 'Semis' }) && !isChipCompany({ sector: 'Mega-cap tech', industry: 'Consumer Electronics' }) && !isChipCompany(), 'chip companies are told apart');
}

// --- the kept splits ------------------------------------------------------------------------
{
  const s = (end, filed, v = 0.5) => ({ end, filed, abroad: v, fx: { BROAD: v } });
  let list = keepSplit(undefined, s('2026-09-30', '2026-10-28'));
  list = keepSplit(list, s('2026-09-30', '2026-10-28')); eq(list.length, 1, 'the same split is kept once');
  list = keepSplit(list, s('2026-09-30', '2026-11-20', 0.6)); eq([list.length, list[0].abroad, list[0].filed], [1, 0.6, '2026-10-28'], 'a corrected split replaces it and keeps the first filing date');
  list = keepSplit(list, s('2026-12-31', '2027-01-28', 0.7)); eq(list.map((x) => x.end), ['2026-09-30', '2026-12-31'], 'a new period joins, oldest first');
  eq(splitAt(list, Date.parse('2027-01-28T12:00:00Z')).abroad, 0.6, 'a split filed today is not known yet');
  eq(splitAt(list, Date.parse('2027-02-01T12:00:00Z')).abroad, 0.7, 'and is once the filing day is over');
  eq(splitAt(list, Date.parse('2019-01-01T00:00:00Z')).abroad, 0.6, 'before the first kept split, the oldest one stands in');
  eq(splitAt([], 0), null, 'no splits'); eq(splitAt(undefined, 0), null, 'no list');
  let many = []; for (let i = 0; i < 30; i++) many = keepSplit(many, s(new Date(Date.UTC(2020, i * 3 + 3, 0)).toISOString().slice(0, 10), '2030-01-01'));
  eq(many.length, CURRENCY_SPLITS_KEPT, 'the list is capped'); eq(keepSplit(many, null).length, CURRENCY_SPLITS_KEPT, 'no new split leaves it alone');
}

// --- rates and the step ------------------------------------------------------------------------
{
  const months = (from, vals) => vals.map((value, i) => ({ date: new Date(Date.UTC(2023, from + i, 1)).toISOString().slice(0, 10), value }));
  // Euro: flat through September 2024, 10% up from October. Yen quoted per dollar: a rise is a weaker yen.
  const eur = Array(21).fill(1).concat(Array(6).fill(1.1)), jpy = Array(21).fill(100).concat(Array(6).fill(125));
  const series = { EXUSEU: months(0, eur), EXJPUS: months(0, jpy), DTWEXBGS: months(0, Array(27).fill(120)) }, fred = (id) => series[id];
  const rates = currencyRates(fred), at = (end, cutoff, fx, r = rates) => currencyShift({ rates: r, split: { fx }, targetEnd: end, cutoffMs: Date.parse(cutoff) });
  ok(near(rates.EUR.get(2024 * 12 + 9), 1.1) && near(rates.JPY.get(2024 * 12 + 9), 1 / 125), 'every rate reads as dollars per unit');
  const q4 = at('2024-12-31', '2025-01-25T00:00:00Z', { EUR: 0.5 });
  ok(near(q4.shift, 0.05) && near(q4.now, 0.05) && near(q4.before, 0) && !q4.partial, 'half the sales in a currency up 10% adds 5% of revenue');
  ok(near(at('2024-12-31', '2025-01-25T00:00:00Z', { JPY: 0.5 }).shift, -0.1), 'a yen that lost a fifth takes away');
  ok(at('2024-12-31', '2025-01-25T00:00:00Z', { BROAD: 0.6 }).shift === 0, 'no move, no step');
  ok(near(at('2025-01-04', '2025-01-25T00:00:00Z', { EUR: 0.5 }).shift, 0.05), 'a 53-week quarter ending in January reads the same three months');
  // The quarter is still running: only full months are known, the newest carries on.
  const early = at('2024-12-31', '2024-11-10T00:00:00Z', { EUR: 0.5 });
  ok(early.partial && near(early.shift, 0.05), 'October stands in for November and December');
  ok(at('2024-12-31', '2024-11-02T00:00:00Z', { EUR: 0.5 }).shift === 0, 'on November 2 the October average is not out yet');
  const poisoned = currencyRates((id) => (series[id] || []).map((r) => (r.date >= '2024-11-01' ? { ...r, value: r.value * 9 } : r)));
  eq(at('2024-12-31', '2024-11-10T00:00:00Z', { EUR: 0.5 }, poisoned), early, 'months after the cutoff cannot change it');
  const late = currencyRates((id) => (series[id] || []).filter((r) => r.date <= '2024-11-01'));
  ok(near(at('2024-12-31', '2025-01-25T00:00:00Z', { EUR: 0.5 }, late).shift, 0.05), 'a month the source has not posted uses the one before');
  const dead = currencyRates((id) => (series[id] || []).filter((r) => r.date <= '2024-08-01'));
  eq(at('2024-12-31', '2025-01-25T00:00:00Z', { EUR: 0.5 }, dead), null, 'a series that stopped gives no step');
  eq(at('2024-12-31', '2025-01-25T00:00:00Z', { EUR: 0.5, CNY: 0.1 }), null, 'one missing currency gives no step rather than a partial one');
  eq(at('2023-12-31', '2024-01-25T00:00:00Z', { EUR: 0.5 }), null, 'no year-ago rate, no step');
  eq(currencyShift({ rates, split: null, targetEnd: '2024-12-31', cutoffMs: 1 }), null, 'no split, no step');
  eq(at('bad', '2025-01-25T00:00:00Z', { EUR: 0.5 }), null, 'a bad date gives none');
  const wild = currencyRates(() => months(0, Array(21).fill(1).concat(Array(6).fill(3))));
  eq(at('2024-12-31', '2025-01-25T00:00:00Z', { EUR: 1 }, wild).shift, CURRENCY_MAX_SHIFT, 'the step is capped');
  eq(currencyRates(null), {}, 'no cache, no rates');
  ok(CURRENCY_FRED_IDS.length === 12 && [...CURRENCY_FRED_IDS, CURRENCY_SERIES.BROAD.id].every((id) => SHARED_FRED_IDS.includes(id)), 'every rate it reads is in the shared daily cache');
}

// --- the history test ------------------------------------------------------------------------------
// H00 to H07 sell 60% abroad and their reported dollars carry the currency
// move; H08 to H11 sell at home. Growth itself drifts, so Latest growth wins.
const fred = currencyFred(), abroad = (c) => (c < 8 ? { eur: 0.4, jpy: 0.2 } : null);
const planted = historyUniverse({ shock: 0.005, scale: currencyScale(fred, abroad) });
const split = { end: '2026-06-30', filed: '2026-08-01', abroad: 0.6, fx: { EUR: 0.4, JPY: 0.2 } };
const splits = Object.fromEntries(Object.keys(planted).filter((_, i) => i < 8).map((s) => [s, [split]]));
const originsOf = (uni) => Object.fromEntries(Object.entries(uni).map(([s, obs]) => [s, companyOrigins(s, obs, asOf)]));
const origins = originsOf(planted), prior = { winner: { id: 'latest', label: 'Latest growth', since: '2026-10-01T00:00:00.000Z', held: false } };
{
  const lab = buildHistoryLab({ origins, fred, asOf, prior, currency: { splits } }), s = lab.summary, m = s.models.find((x) => x.id === 'currency');
  ok(s.trials === 5 && s.tBar > buildHistoryLab({ origins, fred, asOf }).summary.tBar, 'one more rule tried raises the bar');
  ok(m.vsLatest.companies === 8 && m.vsLatest.pass && m.vsLatest.firstHalf > 0 && m.vsLatest.secondHalf > 0 && m.vsLatest.withStep < m.vsLatest.latest && m.vsCurrent.pass, 'a planted currency effect beats Latest growth on the companies it touches');
  eq([lab.winner.id, lab.winner.over.id, lab.winner.over.since], ['currency', 'latest', prior.winner.since], 'it takes over from Latest growth, which stays underneath with its own start date');
  ok(/On the 8 companies it touches/.test(s.read) && !/undefined|NaN/.test(s.read) && s.limits.some((x) => /sales by place/.test(x)), 'the verdict and the limits say what it did');
  const known = (sym) => { const o = planted[sym].filter((x) => x.metric === 'revenue').sort((a, b) => a.end.localeCompare(b.end)); return o.map((x) => ({ end: x.end, metrics: { revenue: { value: x.value } } })); };
  const live = (l, sym) => l.liveRevenue({ symbol: sym, known: known(sym), targetEnd: '2026-09-30', baseRevenue: known(sym).at(-4).metrics.revenue.value, cutoffAt: asOf });
  const g = growthRules(known('H00'), '2026-09-30'), x = lab.liveCurrency({ symbol: 'H00', known: known('H00'), targetEnd: '2026-09-30', cutoffAt: asOf });
  ok(live(lab, 'H00').id === 'currency' && near(live(lab, 'H00').revenue, g.latest + g.seasonal * x.shift, 1) && near(x.amount, g.seasonal * x.shift, 1) && x.shift !== 0, 'the live forecast is Latest growth plus the step');
  const before = buildHistoryLab({ origins, fred, asOf, prior });
  eq(live(lab, 'H09'), live(before, 'H09'), 'a company it does not touch gets exactly the forecast it had, under the same rule name');
  eq(lab.liveCurrency({ symbol: 'H09', known: known('H09'), targetEnd: '2026-09-30', cutoffAt: asOf }), null, 'and shows no currency step');
  // Switch off, or no rates yet: byte for byte the test from before the rule.
  eq(JSON.stringify(buildHistoryLab({ origins, fred, asOf, prior, currency: null })), JSON.stringify(before), 'off is the old test');
  eq(JSON.stringify(buildHistoryLab({ origins, fred: (id) => (id.startsWith('EX') ? [] : fred(id)), asOf, prior, currency: { splits } })), JSON.stringify(before), 'so is a build whose rates are not cached yet');
  eq(JSON.stringify(buildHistoryLab({ origins, fred, asOf, prior, currency: { splits: {} } })), JSON.stringify(before), 'and one with no usable split');
  ok(before.summary.models.length === LAB_MODELS.length - 1 && !before.summary.models.some((r) => r.id === 'currency') && !('currencyNames' in before.summary), 'the rule is not even listed then');
  // Turned off after it was in use: the rule under it carries on.
  const back = buildHistoryLab({ origins, fred, asOf: '2026-11-17T12:00:00.000Z', prior: { winner: lab.winner } });
  eq([back.winner.id, back.winner.since], ['latest', prior.winner.since], 'switching it off brings Latest growth back with its original start date');
  const again = buildHistoryLab({ origins, fred, asOf: '2026-11-17T12:00:00.000Z', prior: { winner: lab.winner }, currency: { splits } });
  eq([again.winner.id, again.winner.since, again.winner.over.since], ['currency', asOf, prior.winner.since], 'left on, it keeps its start date and the rule under it');
}
{
  // The same companies and splits, but nothing planted: currencies are noise.
  const plain = originsOf(historyUniverse({ shock: 0.005 }));
  const lab = buildHistoryLab({ origins: plain, fred, asOf, prior, currency: { splits } }), m = lab.summary.models.find((x) => x.id === 'currency');
  ok(!m.vsLatest.pass && !m.vsCurrent.pass && lab.winner.id === 'latest' && lab.winner.since === prior.winner.since, 'with no currency effect it does not pass, even though it still beats the current rule, and Latest growth stays');
  ok(m.vsCurrent.t > lab.summary.tBar, 'beating the current rule alone was not enough');
  const fell = buildHistoryLab({ origins: plain, fred, asOf, prior: { winner: { id: 'currency', label: 'x', since: asOf, over: prior.winner } }, currency: { splits } });
  eq([fell.winner.id, fell.winner.since], ['latest', prior.winner.since], 'in use but now behind Latest growth, it steps back to it');
  // No rule was in use and Latest growth does not pass either: nothing is adopted.
  const steady = buildHistoryLab({ origins: originsOf(historyUniverse({ mode: 'steady' })), fred, asOf, currency: { splits } });
  ok(steady.winner === null && steady.summary.inUse === 'base', 'steady growth still keeps the current rule');
}

// --- through the build step, and the Top Picks grader ------------------------------------------------
{
  const dir = await mkdtemp(resolve(tmpdir(), 'forecast-currency-')), symbols = Object.keys(planted);
  const state = await readForecastState(dir);
  const chains = Object.fromEntries(symbols.map((s, i) => [s, { fundamentals: { marketCap: 1000 - i, name: s } }]));
  state.cohort = selectCohort(chains, symbols, {}, asOf);
  for (const [i, s] of symbols.entries()) {
    state.observations[s] = planted[s];
    const total = planted[s].find((o) => o.metric === 'revenue' && o.end === '2026-06-30').value;
    // H00-H07 and the chip name H10 print Germany and Japan; H08, H09 only the US; H11's lines do not add up.
    const parts = i < 8 || i === 10 ? { US: 0.4, DE: 0.4, JP: 0.2 } : i === 11 ? { US: 0.4, DE: 0.1 } : { US: 1 };
    state.mix[s] = { product: null, filed: '2026-08-01', accession: 'a', geographic: { currency: 'USD', period: { periodType: 'quarter', currentPeriod: { endDate: '2026-06-30' } }, rows: Object.entries(parts).map(([name, w]) => ({ name, value: total * w, previousValue: null })) } };
  }
  state.lab = { winner: prior.winner, origins: {} };
  const industries = { H10: 'Semiconductors' };
  const run = (extra = {}, previous = state) => prepareEarningsForecast({ previous, chains, universe: symbols, sectors: {}, cikMap: new Map(), now: () => asOf, fred, industries, fetchImpl: () => { throw Error('no provider in this test'); }, ...extra });
  const on = await run(), off = await run({ currencyStep: false }), noWinner = await run({ promoteWinner: false });
  const get = (r, s) => r.payload.companies.find((c) => c.symbol === s);
  eq([on.payload.historyTest.winner.id, off.payload.historyTest.winner.id], ['currency', 'latest'], 'the build step adopts it, and the switch leaves it out');
  eq(Object.keys(on.state.currencySplits).sort(), symbols.filter((_, i) => i < 10), 'splits are kept for every company whose lines add up, not for chips');
  eq(on.state.currencySplits.H00, [{ end: '2026-06-30', filed: '2026-08-01', abroad: 0.6, fx: { EUR: 0.4, JPY: 0.2 } }], 'and hold shares, not money');
  ok(get(on, 'H00').forecast.history.id === 'currency' && get(on, 'H00').forecast.outputs.revenue !== get(off, 'H00').forecast.outputs.revenue && get(on, 'H00').currencyStep.inUse, 'a company abroad is forecast with the step');
  const step = get(on, 'H00').currencyStep;
  ok(near(get(on, 'H00').forecast.outputs.revenue - get(off, 'H00').forecast.outputs.revenue, step.amount, 1) && step.parts.length === 2, 'the page shows exactly what the step added');
  for (const s of ['H10', 'H11']) { ok(!get(on, s).currencyStep && get(on, s).forecast.history.id === 'latest', s + ' is left alone'); eq(get(on, s).forecast.inputKey, get(off, s).forecast.inputKey, s + ' keeps its frozen forecast'); }
  ok(get(on, 'H08').currencyStep.shift === 0 && get(on, 'H08').currencyStep.abroad === 0 && near(get(on, 'H08').forecast.outputs.revenue, get(off, 'H08').forecast.outputs.revenue, 1), 'a company that sells only at home gets no step');
  ok(!('currencyStep' in get(off, 'H00')) && !('currencySplits' in off.state) && !off.payload.methodology.some((m) => /Own currencies/.test(m)) && on.payload.methodology.some((m) => /Own currencies/.test(m)), 'off leaves no trace on the page or in the state');
  ok(!get(noWinner, 'H00').currencyStep.inUse && get(noWinner, 'H00').forecast.history === null, 'with the winner switch off the step is shown as not used');
  const second = await run({}, on.state);
  eq(second.state.runs.length, on.state.runs.length, 'a second build with nothing new freezes no new forecast');
  eq(second.payload.historyTest.winner, on.payload.historyTest.winner, 'and keeps the winner');
  const reverted = await run({ currencyStep: false }, on.state);
  ok(symbols.every((s) => get(reverted, s).forecast.inputKey === get(off, s).forecast.inputKey && !get(reverted, s).currencyStep), 'turning it off brings every earlier forecast back');
  ok(on.payload.cost.requestsThisRun === 0 && on.payload.cost.newAiCalls === 0, 'no download and no AI call');

  // The grader's text: identical with the rule on, off, and with no winner at all.
  const { data, row } = entryPolicyFixture();
  const message = (r, s, side) => { const x = structuredClone(row); x.data = { ...data, earningsHx: { events: [], next: { date: '2026-11-20', daysUntil: 4, session: 'PM' } } }; return buildThesisUserMessage(x, side, null, graderContextBuilder({ earningsForecast: r.payload })(s)); };
  let compared = 0;
  for (const s of symbols) for (const side of ['call', 'put']) {
    const text = message(on, s, side);
    ok(/SITE EARNINGS FORECAST/.test(text), s + ': the grader is given a forecast');
    ok(text === message(off, s, side) && text === message(noWinner, s, side), s + ' ' + side + ': the grader reads the same words with the rule on and off');
    compared++;
  }
  eq(compared, symbols.length * 2, 'every company, both sides');
  // And over time: new rates freeze extra forecasts with the rule on, then a
  // quarter is reported and scored. What the base rule learns from its own
  // results, and so the grader's text, must not see any of it.
  const later = (days) => new Date(Date.parse(asOf) + days * 86400000).toISOString();
  const withResult = (st, [from, start, end], day) => { const x = structuredClone(st), filed = later(day - 1).slice(0, 10), seen = later(day); for (const s of symbols) x.observations[s].push(...x.observations[s].filter((o) => o.end === from).map((o) => makeObservation({ ...o, id: undefined, start, end, value: o.metric === 'dilutedShares' ? o.value : o.value * 1.03, accession: end + s, filed, availableAt: seen, firstSeenAt: seen }))); return x; };
  const walk = async (opts) => {
    const at = (day, st) => run({ ...opts, now: () => later(day) }, st), one = await at(0, state);
    const two = await at(45, withResult(one.state, ['2026-06-30', '2026-07-01', '2026-09-30'], 37)), three = await at(52, two.state);
    return [one, two, three, await at(86, withResult(three.state, ['2026-09-30', '2026-10-01', '2026-12-31'], 80))];
  };
  const onWalk = await walk({}), offWalk = await walk({ currencyStep: false }), noneWalk = await walk({ promoteWinner: false });
  ok(onWalk[2].state.runs.length > onWalk[1].state.runs.length && offWalk[2].state.runs.length === offWalk[1].state.runs.length, 'a new month of rates freezes extra forecasts only with the rule on');
  ok(onWalk[3].state.evaluations.length > offWalk[3].state.evaluations.length && offWalk[3].state.evaluations.length > offWalk[1].state.evaluations.length, 'two quarters are reported and scored, the extra forecasts too');
  onWalk.forEach((r, i) => { for (const s of symbols) for (const side of ['call', 'put']) ok(message(r, s, side) === message(offWalk[i], s, side) && message(r, s, side) === message(noneWalk[i], s, side) && /SITE EARNINGS FORECAST/.test(message(r, s, side)), `${s} ${side}, step ${i + 1}: the grader reads the same words over time`); });
  // The other way in: the grader also reads the previous Valuation lab file,
  // whose rows carry our forecast. The whole path is run here (rows, umbrella,
  // the grader's block) with today's forecast and one far away from it.
  const fx = valuationFixture(), far = structuredClone(fx.earningsForecast);
  for (const c of far.companies) for (const k of ['revenue', 'eps', 'netIncome']) if (c.forecast?.outputs?.[k] != null) c.forecast.outputs[k] *= 1.4;
  const at = '2026-11-30T16:00:00Z', lab = (earningsForecast) => {
    const file = buildValuationLab({ chains: fx.chains, symbols: Object.keys(fx.chains), sectors: fx.sectors, industries: {}, bands: fx.bands, scenarioEngine: fx.scenarioEngine, grades: fx.grades, earningsForecast, builtAtIso: at });
    attachUmbrella(file, valuationLabFactory(), { chains: fx.chains, ctx: { recessionOdds: 30 }, nowMs: Date.parse(at) });
    return file;
  };
  const plainLab = lab(fx.earningsForecast), moved = lab(far), names = Object.keys(plainLab.rows);
  ok(names.some((s) => JSON.stringify(plainLab.rows[s]) !== JSON.stringify(moved.rows[s])), 'the forecast does reach the Valuation lab file');
  const block = (file, s, side) => graderFullPictureBuilder({ builtAtIso: at, graderInputs: { valuation: { rows: file.rows, builtAtIso: at } } }, [], { news: false, valuation: true, market: false, engines: false, history: false, memory: false })({ sym: s, data: fx.chains[s] }, side);
  let blocks = 0;
  for (const s of names) for (const side of ['call', 'put']) { const text = block(plainLab, s, side); if (/VALUATION ON/.test(text)) blocks++; ok(text === block(moved, s, side), s + ' ' + side + ': the valuation lines the grader reads do not move with the forecast'); }
  ok(blocks > 0 && names.some((s) => /umbrella value/.test(block(plainLab, s, 'call'))), 'with real valuation and umbrella lines to compare');
}

// --- switch and access -------------------------------------------------------------------------------------
{
  const setting = OWNER_SETTINGS.find((s) => s.key === 'EARNINGS_FORECAST_CURRENCY');
  ok(setting && setting.scope === 'build' && setting.kind === 'switch' && setting.default === true && !/[—]/.test(setting.label + setting.help), 'its own switch in Owner Settings, on by default');
  ok(isPremiumKey(FORECAST_KEY) && roleClaimForKey(FORECAST_KEY).length === 2, 'the page file stays Owner-only');
}
console.log(`forecast-currency smoke: ok (${checks} checks)`);
