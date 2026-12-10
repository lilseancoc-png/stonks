// Smoke test for the range stats library (lib/range-stats.mjs), the rate
// history since 1857 (lib/rates-long-history.mjs) and the chart code that
// pastes them into app.js (2026-12-10). Offline: synthetic FRED rows plus the
// committed seed. Run: node scripts/rates-long-history-smoke.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RANGE_STATS, rangeStats, rangeStanding, sliceRows, rangeStatsFactory } from '../lib/range-stats.mjs';
import { buildRatesLongHistory, ratesLongRows, decodeSeedSeries, monthIndex, monthAt, recessionRanges, RATES_LONG_SEED, RATES_LONG_KEY } from '../lib/rates-long-history.mjs';
import { renderRangeStatsJs } from './render/range-stats-js.mjs';
import { renderRatesLongJs } from './render/rates-long-client.mjs';
import { OPTIONAL_BAKE_KEYS } from '../lib/data-ownership.mjs';
import { SHARED_FRED_EXTRA } from '../lib/historical-sources.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const near = (a, b, eps = 1e-9, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ` ${a} vs ${b}`);

// 1. Range stats on a small hand-checked series.
const rows = [
  { t: '2001-01', v: 6 }, { t: '2001-02', v: 5 }, { t: '2001-03', v: 1 },
  { t: '2001-04', v: 1 }, { t: '2001-05', v: 1.02 }, { t: '2001-06', v: 3 },
  { t: '2001-07', v: null }, { t: 'bad', v: NaN },
];
const st = rangeStats(rows);
assert.equal(st.n, 6, 'drops null / NaN rows');
assert.equal(st.first.v, 6); assert.equal(st.last.v, 3);
near(st.change, -3); near(st.changePct, -50);
near(st.mean, (6 + 5 + 1 + 1 + 1.02 + 3) / 6);
near(st.median, (1.02 + 3) / 2);
assert.equal(st.min.v, 1); assert.equal(st.min.t, '2001-03', 'low keeps the first date');
assert.equal(st.max.t, '2001-01');
assert.ok(st.mode && Math.abs(st.mode.value - 1) < st.mode.step, 'mode sits on the 1% cluster');
assert.equal(st.mode.count, 3);
assert.ok(st.histogram.length > 1 && st.histogram.reduce((s, b) => s + b.n, 0) === 6, 'histogram counts every reading');
assert.ok(st.p10 <= st.p25 && st.p25 <= st.median && st.median <= st.p75 && st.p75 <= st.p90, 'quantiles ordered');
// Range edges are inclusive; month labels count as the first.
assert.equal(sliceRows(rows, '2001-02', '2001-04').length, 3);
assert.equal(rangeStats(rows, { from: '2001-02-01', to: '2001-04-30' }).n, 3);
assert.equal(rangeStats(rows, { from: '2030-01' }).n, 0, 'empty range is n 0, not a throw');
// Percentile of a value inside the range (mid-rank).
near(rangeStanding(rows, 3).percentile, 3.5 / 6 * 100, 1e-9, 'mid-rank percentile');
// CAGR only for ratio series over a year or more.
const px = [{ t: '2000-01-01', v: 100 }, { t: '2010-01-01', v: 200 }];
assert.equal(rangeStats(px).cagr, null);
near(rangeStats(px, { ratio: true }).cagr, (Math.pow(2, 1 / 10) - 1) * 100, 0.05);
// The factory is self-contained ES5 (pasted into app.js with toString()).
const src = rangeStatsFactory.toString();
assert.ok(!/=>|\blet\b|\bconst\b|`/.test(src), 'range stats factory stays ES5');
const copy = new Function('return (' + src + ')();')();
near(copy.stats(rows).mean, st.mean);

// 2. Seed decodes to the month counts it claims.
const seed = JSON.parse(readFileSync(resolve(ROOT, RATES_LONG_SEED), 'utf8'));
for (const [id, entry] of Object.entries(seed.series || {})) {
  const dec = [...decodeSeedSeries(entry)].map(([t, v]) => ({ t, v }));
  assert.ok(dec.length > 100, id + ' has history');
  assert.ok(dec.every((r) => /^\d{4}-\d{2}$/.test(r.t) && Number.isFinite(r.v) && r.v > -5 && r.v < 30), id + ' values are sane percents');
  if (entry.months != null) assert.equal(dec.length, entry.months, id + ' month count');
}
assert.equal(monthAt(monthIndex('1913-12')), '1913-12');

// 3. Build from the seed plus synthetic modern FRED rows.
const daily = (id, from, to, v) => {
  const out = [];
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 7)) out.push({ t: d.toISOString().slice(0, 10), v: typeof v === 'function' ? v(d) : v });
  return out;
};
const fred = {
  DFF: daily('DFF', '1954-07-01', '2026-11-25', (d) => (d.getUTCFullYear() >= 2009 && d.getUTCFullYear() <= 2015 ? 0.1 : 4)),
  DGS10: daily('DGS10', '1962-01-02', '2026-11-25', 4.5),
  DGS3MO: daily('DGS3MO', '1981-09-01', '2026-11-25', 4),
  DGS2: daily('DGS2', '1976-06-01', '2026-11-25', 4.2),
  USREC: [{ t: '2007-11-01', v: 0 }, { t: '2007-12-01', v: 1 }, { t: '2009-06-01', v: 1 }, { t: '2009-07-01', v: 0 }],
};
const file = buildRatesLongHistory({ fred, seed, builtAtIso: '2026-12-10T15:00:00Z' });
assert.ok(file && file.series.length >= 3, 'builds lines');
assert.equal(file.start, '1857-01');
const policy = ratesLongRows(file, 'policy');
assert.equal(policy[0].t, '1914-11', 'policy line starts with the New York Fed discount rate');
assert.ok(policy.some((r) => r.t === '2012-06' && Math.abs(r.v - 0.1) < 1e-6), 'DFF months averaged in');
const long = ratesLongRows(file, 'long');
assert.equal(long[0].t, '1857-01', '10-year line reaches 1857 through its stand-ins');
const longSeries = file.series.find((s) => s.key === 'long');
assert.ok(longSeries.segments.some((g) => g.proxy), 'stand-in segments are labeled');
assert.deepEqual(recessionRanges(fred.USREC), [['2007-12', '2009-06']]);
assert.ok(file.recessions.some((r) => r[0] === '2007-12'));
const zero = rangeStats(policy, { from: '2009', to: '2015-12' });
near(zero.median, 0.1, 1e-6, 'zero-rate years median');
// No policy or long line at all keeps the prior copy (marked stale).
const prior = { ...file };
const fallback = buildRatesLongHistory({ fred: {}, seed: null, prior });
assert.ok(fallback === null || fallback.stale === true, 'no data writes nothing new');

// 4. Wiring: chart code pastes the library, the key is a bake key, FRED ids are refreshed.
const js = renderRangeStatsJs() + renderRatesLongJs();
assert.ok(js.includes('var RANGE_STATS = (function rangeStatsFactory'), 'range stats pasted from the library');
assert.ok(js.includes("dataUrl('rates-long-history.json')"));
new Function('escapeHtml', 'chHoverAttr', 'dataUrl', 'CHART_KIT', 'document', js);
assert.ok(OPTIONAL_BAKE_KEYS.includes(RATES_LONG_KEY), 'rates-long-history.json is an optional bake key');
const ids = new Set(SHARED_FRED_EXTRA.map((e) => e.id || e[0] || e));
for (const id of ['TB3MS', 'GS10', 'AAA', 'BAA']) assert.ok([...ids].some((x) => String(x) === id || (x && x.id === id)), id + ' is refreshed in the shared FRED cache');
const css = readFileSync(resolve(ROOT, 'scripts/render/stock-page-css.mjs'), 'utf8');
for (const cls of ['.ck-stats-bar', '.ck-st-sel', '.ck-st-shade', '.rl-chip']) assert.ok(css.includes(cls), cls + ' styled');
assert.ok(RANGE_STATS.niceStep(10, 30) > 0);
console.log('rates-long-history smoke passed: range stats, seed, build, wiring');
