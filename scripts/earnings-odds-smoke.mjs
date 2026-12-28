#!/usr/bin/env node
// Kalshi's contracts on company results (lib/prediction/earnings-odds.mjs).
// Offline: every answer is made up here. Checks the reading of a ladder, that
// the saver only adds, how slowly and how rarely it asks, what it does when
// Kalshi refuses, the score, that both files stay Owner-only, and that the
// odds tracker, its shadow inputs and the grader's lines are the same with
// and without it.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as odds from '../lib/prediction/earnings-odds.mjs';
import { updatePredictionState, buildPredictionPublic, buildPredictionOwner, predictionShadow, predictionContextFor, predictionGraderLines } from '../lib/prediction/index.mjs';
import { NOW as TRACKER_NOW, UNIVERSE, fakeFetch, crowdKalshi } from './prediction-fixture.mjs';
import { isPremiumKey } from '../lib/premium-keys.mjs';
import { isBakeOwnedKey, OPTIONAL_BAKE_KEYS } from '../lib/data-ownership.mjs';
import { OWNER_SETTINGS } from '../lib/owner-settings.mjs';

let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks++; };
const same = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };
const near = (a, b, tol, message) => { assert.ok(a != null && Math.abs(a - b) <= tol, `${message} (${a} vs ${b})`); checks++; };

const NOW = Date.parse('2027-01-11T15:00:00Z'), DAY = 86400000; // Monday 10:00 ET
const market = (event, k, bid, ask, extra = {}) => ({
  ticker: `${event}-${k}`, event_ticker: event, strike_type: 'greater', floor_strike: k, yes_sub_title: `Above ${k}`,
  yes_bid_dollars: bid.toFixed(4), yes_ask_dollars: ask.toFixed(4), volume_fp: '500.00', open_interest_fp: '200.00', status: 'active', result: '',
  close_time: '2027-03-31T14:00:00Z', expiration_value: '', rules_secondary: 'Use the line labeled “Revenues” in the statement of operations. Netflix fiscal period end date: Dec 31, 2026.', ...extra,
});
const ladder = (event, series, rows, extra = {}, mExtra = {}) => ({ event_ticker: event, series_ticker: series, title: 'Netflix total revenue in Q4 2026', sub_title: 'Q4 2026', markets: rows.map(([k, b, a]) => market(event, k, b, a, mExtra)), ...extra });
const nflx = ladder('KXNFLXREV-26Q4', 'KXNFLXREV', [[13.2e9, 0.92, 0.96], [13.4e9, 0.68, 0.72], [13.5e9, 0.38, 0.42], [13.6e9, 0.08, 0.12]]);
const guide = ladder('KXNFLXGUIDREV-27Q1', 'KXNFLXGUIDREV', [[13.7e9, 0.5, 0.54], [13.8e9, 0.4, 0.44], [13.9e9, 0.2, 0.24]], { title: 'Netflix revenue guidance for Q1 2027', sub_title: 'Q1 2027' });
const nke = ladder('KXNKEREV-27Q3', 'KXNKEREV', [[1e10, 0.8, 0.84], [1.1e10, 0.5, 0.54], [1.2e10, 0.1, 0.14]], { title: 'Nike total revenue in Q3 2027' });
const SERIES = new Map([['KXNFLXREV', { title: 'Netflix total revenue' }], ['KXNFLXEPS', { title: 'Netflix GAAP diluted EPS' }], ['KXNFLXGUIDREV', { title: 'Netflix revenue guidance' }], ['KXAAPLREV', { title: 'Apple total revenue' }], ['KXAAPLIPHONEREV', { title: 'iPhone revenue' }], ['KXNKEREV', { title: 'Nike total revenue' }], ['KXCPI', { title: 'CPI' }]]);
const COVERED = ['NFLX', 'AAPL', 'BRK.B'];

// --- names and periods ---
same(odds.earningsSeries('KXNFLXREV'), { symbol: 'NFLX', kind: 'revenue', annual: false }, 'a revenue series names its company');
same(odds.earningsSeries('KXBRKBEPS').symbol, 'BRK.B', 'class shares use the site’s ticker');
same(odds.earningsSeries('KXMETAGUIDCAPEXA'), { symbol: 'META', kind: 'guidance-capex', annual: true }, 'an annual guidance series');
same(odds.earningsSeries('KXAAPLIPHONEREV', new Set(COVERED)), null, 'a product line is not the company');
same(odds.earningsSeries('KXNKEREV', new Set(COVERED)), null, 'a company the site does not cover is left out');
same(odds.earningsSeries('KXFEDDECISION'), null, 'other series are left out');
same(odds.periodOf(nflx, nflx.markets[0]), { type: 'quarter', label: 'Q4 2026', end: '2026-12-31' }, 'the fiscal period and its end come from the contract');

// --- the ladder ---
{
  const r = odds.readLadder(nflx, { symbol: 'NFLX', kind: 'revenue', title: 'Netflix total revenue' });
  near(r.mid, 13.4e9 + 0.1e9 * (0.2 / 0.3), 1e6, 'the middle is where the chance crosses 50%');
  near(r.lo, 13.2e9 + 0.2e9 * (0.19 / 0.24), 1e6, 'low end: 75% chance of more'); near(r.hi, 13.5e9 + 0.1e9 * 0.5, 1e6, 'high end: 25% chance of more');
  ok(!r.thin && r.volume === 2000 && r.line === 'Revenues', '2,000 contracts and 4-cent gaps are not thin; the settled line is named');
  const cross = odds.ladderRead([{ k: 1, p: 0.6 }, { k: 2, p: 0.7 }, { k: 3, p: 0.35 }, { k: 4, p: 0.1 }]);
  near(cross.mid, 2.5, 1e-9, 'steps that cross are averaged (65%, 65%), so chances never rise');
  same(odds.ladderRead([{ k: 1, p: 0.4 }, { k: 2, p: 0.3 }, { k: 3, p: 0.1 }]).bound, { side: 'below', k: 1 }, 'no step at 50%: only "below" is said');
  same(odds.ladderRead([{ k: 1, p: 0.9 }, { k: 2, p: 0.8 }, { k: 3, p: 0.7 }]).bound, { side: 'above', k: 3 }, 'and "above" on the other side');
  same(odds.ladderRead([{ k: 1, p: 0.9 }, { k: 2, p: 0.1 }]).mid, null, 'two steps are not a ladder');
  const wide = odds.readLadder(ladder('KXNFLXREV-26Q4', 'KXNFLXREV', [[1, 0.1, 0.9], [2, 0.05, 0.8], [3, 0.01, 0.7]]), { symbol: 'NFLX', kind: 'revenue' });
  ok(wide.mid === null && wide.thin && wide.steps.every((s) => s.p === null), 'gaps wider than 20 cents give no chance, no middle, and read as thin');
  const quiet = odds.readLadder({ ...nflx, markets: nflx.markets.map((m) => ({ ...m, volume_fp: '3.00' })) }, { symbol: 'NFLX', kind: 'revenue' });
  ok(quiet.mid && quiet.thin, 'few contracts traded: the middle shows, marked thin');
  same(odds.readLadder({ event_ticker: 'X', markets: [{ yes_sub_title: 'Yes' }] }, { symbol: 'NFLX', kind: 'revenue' }), null, 'an event without steps is no ladder');
  const g = odds.readLadder(guide, { symbol: 'NFLX', kind: 'guidance-revenue', title: '' });
  ok(g.mid === null && g.bound === null && g.steps.length === 3, 'guidance keeps its steps but claims no middle');
  const eps = odds.readLadder(nflx, { symbol: 'NFLX', kind: 'eps', title: 'Netflix GAAP diluted EPS' });
  same(eps.basis, 'GAAP', 'profit per share says which basis settles it');
  same(odds.readLadder(nflx, { symbol: 'A', kind: 'eps', title: 'Non-GAAP EPS' }).basis, 'adjusted', '"non-GAAP" is adjusted, not GAAP');
}

// --- saving: from the tracker's own list, adding only ---
const state = odds.emptyEarningsOdds();
same(odds.harvestListing(state, { events: [nflx, nke, { event_ticker: 'KXCPI-1', series_ticker: 'KXCPI', markets: [] }], series: SERIES, universe: COVERED, date: '2027-01-11', complete: false, nowMs: NOW }), 1, 'only covered companies’ ladders are kept');
same(Object.keys(state.series), ['KXNFLXREV', 'KXNFLXEPS', 'KXNFLXGUIDREV', 'KXAAPLREV'], 'the series list keeps covered companies only');
same(odds.missingReads(state, { nextReports: { AAPL: '2027-01-14' }, nowMs: NOW }), [], 'nothing counts as missed until the day’s list was read to its end');
odds.harvestListing(state, { events: [guide], series: SERIES, universe: COVERED, date: '2027-01-11', complete: true, nowMs: NOW + 3600000 });
same(Object.keys(state.events), ['KXNFLXREV-26Q4', 'KXNFLXGUIDREV-27Q1'], 'a later part of the day’s list adds to the earlier part');
ok(state.listed.complete, 'and the day is complete');
odds.harvestListing(state, { events: [], series: new Map(), universe: COVERED, date: '2027-01-11', complete: false, nowMs: NOW + 7200000 });
ok(state.listed.complete && Object.keys(state.series).length === 4 && Object.keys(state.events).length === 2, 'an empty answer takes nothing away');
odds.harvestListing(state, { events: [nflx], series: SERIES, universe: COVERED, date: '2027-01-11', complete: true, nowMs: NOW + 9000000 });
same(state.events['KXNFLXREV-26Q4'].days.length, 1, 'one row a day');
{
  const s = structuredClone(state);
  odds.harvestListing(s, { events: [], series: new Map([['KXAAPLREV', { title: 'Apple total revenue' }]]), universe: COVERED, date: '2027-01-12', complete: true, nowMs: NOW + DAY });
  same(Object.keys(s.series).length, 4, 'a day when half of the series list failed keeps the names already known');
  odds.harvestListing(s, { events: [], series: SERIES, universe: ['AAPL'], date: '2027-01-13', complete: true, nowMs: NOW + 2 * DAY });
  same(Object.keys(s.series), ['KXAAPLREV'], 'a company the site stops covering is dropped');
  const long = odds.emptyEarningsOdds();
  for (let i = 0; i < 160; i++) odds.harvestListing(long, { events: [nflx], series: SERIES, universe: COVERED, date: 'x' + i, complete: true, nowMs: NOW - (160 - i) * DAY });
  const days = long.events['KXNFLXREV-26Q4'].days;
  same([days.length, days.filter((r) => r.steps).length, days[0].mid === days.at(-1).mid], [140, 10, true], 'at most 140 days, every step for the newest ten, the middle for all');
  ok(JSON.stringify(long).length < 40000, `a season of one ladder stays small (${JSON.stringify(long).length} characters)`);
}

// --- the slow reads ---
const reports = { AAPL: '2027-01-14', NFLX: '2027-01-20' };
{
  const jobs = odds.missingReads(state, { nextReports: reports, nowMs: NOW + 9000000 });
  same(jobs.map((j) => j.key), ['KXAAPLREV', 'KXNFLXEPS'], 'series the list did not show, for reports within ten days, soonest first');
  same(odds.missingReads(state, { nextReports: { AAPL: '2027-01-22' }, nowMs: NOW }), [], 'eleven days away is not asked');
  same(odds.missingReads(state, { nextReports: { AAPL: '2027-01-08' }, nowMs: NOW }), [], 'nor a report already out');
  const s = structuredClone(state), urls = [], starts = [];
  const out = await odds.readMissing(s, { nextReports: reports, nowMs: NOW, clientOptions: { minGapMs: { kalshi: 40 } }, fetchJson: async (url) => { urls.push(url); starts.push(Date.now()); return { events: [] }; } });
  same([out.calls, urls.length, out.stopped], [2, 2, null], 'two series, two calls');
  ok(starts[1] - starts[0] >= 38, 'calls keep the gap between them');
  ok(urls.every((u) => u.startsWith('https://') && /kalshi\.com\/trade-api\/v2\/events\?series_ticker=KX/.test(u)), 'the public events address');
  same((await odds.readMissing(s, { nextReports: reports, nowMs: NOW, fetchJson: async () => { throw Error('should not be asked again'); } })).calls, 0, 'a series asked once is not asked again that day');
}
ok(odds.DIRECT_CALLS === 20 && odds.DIRECT_GAP_MS >= 2000, 'at most 20 reads, two seconds apart, as agreed with the tracker’s owner');
{
  // Forty companies due: the cap holds. Real clock gaps are shortened here.
  const many = odds.emptyEarningsOdds(), next = {}, universe = [];
  for (let i = 0; i < 40; i++) { const sym = 'A' + String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)); universe.push(sym); next[sym] = '2027-01-13'; many.series[`KX${sym}REV`] = 'x'; }
  many.listed = { date: '2027-01-11', complete: true };
  let n = 0, active = 0, peak = 0;
  const answer = async () => { n++; active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 1)); active--; return { events: [] }; };
  const out = await odds.readMissing(structuredClone(many), { nextReports: next, nowMs: NOW, fetchJson: answer, clientOptions: { minGapMs: { kalshi: 0 } } });
  same([n, out.calls, peak], [20, 20, 1], 'never more than 20 calls a build, one at a time');
  n = 0;
  const refused = structuredClone(many);
  const stop = await odds.readMissing(refused, { nextReports: next, nowMs: NOW, fetchJson: async () => { n++; if (n === 3) throw Object.assign(new Error('HTTP 429'), { status: 429 }); return { events: [] }; }, clientOptions: { minGapMs: { kalshi: 0 } } });
  same([n, stop.stopped, refused.tried.keys.length], [3, 'rate limit', 2], 'the first "too many requests" ends the reads, with no retry');
  let down = 0;
  const failed = await odds.readMissing(structuredClone(many), { nextReports: next, nowMs: NOW, fetchJson: async () => { down++; throw new Error('fetch failed'); }, clientOptions: { minGapMs: { kalshi: 0 } } });
  ok(down <= 20 && failed.settled === 0, 'a venue that is down costs at most the cap and throws nothing');
}

// --- results and the score ---
const chains = { NFLX: { fundamentals: { revenueForwardEstimates: [{ period: '0q', date: '2026-12-31', value: 13.4e9 }, { period: '+1q', date: '2027-03-31', value: 14e9 }, { period: '0y', date: '2026-12-31', value: 50e9 }], epsForwardEstimates: [{ period: '0q', date: '2026-12-31', value: 0.8 }] } } };
{
  const s = structuredClone(state);
  const page = odds.buildEarningsOdds(s, { chains, nowMs: NOW + 9000000 });
  const rev = page.companies.NFLX.find((x) => x.kind === 'revenue');
  same([rev.analysts, rev.url, rev.weekAgo], [13.4e9, 'https://kalshi.com/markets/kxnflxrev', null], 'the analysts’ figure for the same quarter, and a working address');
  same(page.counts, { companies: 1, events: 2, settled: 0 }, 'counts');
  ok(page.limits.length >= 5 && page.score.revenue.n === 0 && page.score.revenue.kalshi === null, 'no score before a result');
  // Jan 20: a look on the report day itself, then the result the day after.
  odds.harvestListing(s, { events: [ladder('KXNFLXREV-26Q4', 'KXNFLXREV', [[13.2e9, 0.94, 0.98], [13.4e9, 0.8, 0.84], [13.5e9, 0.48, 0.52], [13.6e9, 0.1, 0.14]])], series: SERIES, universe: COVERED, date: '2027-01-19', complete: true, nowMs: NOW + 8 * DAY });
  const later = odds.buildEarningsOdds(s, { chains, nowMs: NOW + 8 * DAY }).companies.NFLX.find((x) => x.kind === 'revenue');
  same([later.mid, later.weekAgo.day], [13.5e9, '2027-01-11'], 'the change over a week names the older day');
  odds.harvestListing(s, { events: [ladder('KXNFLXREV-26Q4', 'KXNFLXREV', [[13.2e9, 0.97, 0.99], [13.4e9, 0.97, 0.99], [13.5e9, 0.97, 0.99], [13.6e9, 0.01, 0.03]])], series: SERIES, universe: COVERED, date: '2027-01-20', complete: true, nowMs: NOW + 9 * DAY });
  odds.harvestListing(s, { events: [], series: SERIES, universe: COVERED, date: '2027-01-21', complete: true, nowMs: NOW + 10 * DAY });
  const jobs = odds.missingReads(s, { nowMs: NOW + 10 * DAY });
  ok(jobs.some((j) => j.key === 'KXNFLXREV-26Q4' && j.path.startsWith('/events/KXNFLXREV-26Q4?')), 'a ladder that left the list is asked for its result');
  const settled = { event: { ...nflx, markets: nflx.markets.map((m) => ({ ...m, status: 'finalized', result: m.floor_strike < 13.55e9 ? 'yes' : 'no', expiration_value: '13550000000', close_time: '2027-01-20T21:05:00Z' })) } };
  const out = await odds.readMissing(s, { nowMs: NOW + 10 * DAY, clientOptions: { minGapMs: { kalshi: 0 } }, fetchJson: async (url) => { if (url.includes('KXNFLXREV-26Q4')) return settled; throw Object.assign(new Error('HTTP 404'), { status: 404 }); } });
  same(out.settled, 1, 'and its result is read');
  const end = odds.buildEarningsOdds(s, { chains, nowMs: NOW + 10 * DAY }), row = end.settled[0];
  same([row.day, row.kalshi, row.analysts, row.actual], ['2027-01-19', 13.5e9, 13.4e9, 13.55e9], 'scored on the last look the day before it closed, never the report day');
  near(row.kalshiMiss, 0.05 / 13.55, 1e-4, 'Kalshi’s miss'); near(row.analystsMiss, 0.15 / 13.55, 1e-4, 'the analysts’ miss');
  same([end.score.revenue.n, end.score.revenue.kalshiCloser, end.companies.NFLX.some((x) => x.kind === 'revenue')], [1, 1, false], 'one quarter scored, and it leaves the open list');
  const again = structuredClone(s); odds.harvestListing(again, { events: [nflx], series: SERIES, universe: COVERED, date: '2027-01-21', complete: true, nowMs: NOW + 10 * DAY });
  same(again.events['KXNFLXREV-26Q4'].result.value, 13.55e9, 'a settled ladder is never reopened');
  same(odds.resultOf({ markets: [{ result: 'yes' }, { result: '' }] }), null, 'half-settled is not settled');
  same(odds.resultOf({ markets: [{ result: 'yes', expiration_value: '1' }, { result: 'no', expiration_value: '2' }] }).value, null, 'two different numbers give no number');
  same(odds.analystFor({ kind: 'eps', period: { type: 'quarter', end: '2026-12-31' } }, chains.NFLX.fundamentals), 0.8, 'the adjusted profit forecast is shown for profit contracts');
  same(odds.analystFor({ kind: 'revenue', period: { type: 'quarter', end: '2026-06-30' } }, chains.NFLX.fundamentals), null, 'another quarter’s forecast is never borrowed');
  same(odds.analystFor({ kind: 'revenue', period: { type: 'year', end: '2026-12-31' } }, chains.NFLX.fundamentals), 50e9, 'a full-year contract takes the full-year forecast');
  // GAAP profit is never scored against adjusted forecasts.
  const eps = structuredClone(state); eps.events = { E: { symbol: 'NFLX', kind: 'eps', period: { type: 'quarter', end: '2026-12-31', label: 'Q4 2026' }, basis: 'GAAP', seen: '2027-01-19', firstSeen: '2027-01-11', days: [], last: { d: '2027-01-19', mid: 0.7, an: 0.8 }, result: { value: 0.75, closedAt: '2027-01-20T21:05:00Z' } } };
  const e = odds.buildEarningsOdds(eps, { nowMs: NOW + 10 * DAY });
  same([e.settled[0].analystsMiss, e.score.eps.n, e.score.revenue.n], [null, 1, 0], 'profit contracts get no analyst score');
  const lost = structuredClone(state); odds.buildEarningsOdds(lost, { nowMs: NOW + 80 * DAY });
  same(Object.keys(lost.events), [], 'a ladder never seen again and never settled is dropped after 75 days');
}

// --- files ---
{
  const dir = await mkdtemp(join(tmpdir(), 'earnings-odds-'));
  try {
    same(await odds.readEarningsOddsPrior(dir), { state: null, page: null }, 'no files yet');
    const page = odds.buildEarningsOdds(structuredClone(state), { chains, nowMs: NOW });
    await odds.writeEarningsOdds(dir, { state, page });
    const back = await odds.readEarningsOddsPrior(dir);
    same(back.state, JSON.parse(JSON.stringify(state)), 'the state comes back as written');
    same(JSON.parse(await readFile(join(dir, 'earnings-odds.json'), 'utf8')).counts, page.counts, 'and the page file');
    await odds.writeEarningsOdds(dir, { state: null, page: null });
    ok((await odds.readEarningsOddsPrior(dir)).state, 'writing nothing keeps the files');
  } finally { await rm(dir, { recursive: true, force: true }); }
}
for (const key of [odds.EARNINGS_ODDS_KEY, odds.EARNINGS_ODDS_STATE_KEY]) {
  ok(isPremiumKey(key), `${key} is Owner-only`);
  ok(isBakeOwnedKey(key) && OPTIONAL_BAKE_KEYS.includes(key), `${key} belongs to the build`);
}
ok(OWNER_SETTINGS.some((s) => s.key === 'KALSHI_EARNINGS' && s.kind === 'switch' && s.default === true && s.scope === 'build'), 'its own switch');

// --- the odds tracker is untouched ---
{
  // The tracker's fake venue, with earnings events and series added to it.
  const calls = [];
  const withEarnings = async (url) => {
    calls.push(url);
    const body = structuredClone(await fakeFetch(url)), u = new URL(url);
    if (u.hostname.includes('kalshi') && u.pathname.endsWith('/events') && !u.searchParams.get('series_ticker') && Array.isArray(body.events)) body.events.push(ladder('KXAAPLREV-27Q1', 'KXAAPLREV', [[1.5e11, 0.8, 0.84], [1.55e11, 0.6, 0.64], [1.6e11, 0.2, 0.24]]));
    if (u.hostname.includes('kalshi') && u.pathname.endsWith('/series') && u.searchParams.get('category') === 'Companies') body.series.push({ ticker: 'KXAAPLREV', title: 'Apple total revenue', category: 'Companies' });
    return body;
  };
  const run = (extra) => updatePredictionState({ prior: null, nowMs: TRACKER_NOW, universe: UNIVERSE, chains: {}, fetchJson: withEarnings, crowdKalshi, budget: 400, ...extra });
  const plain = await run({}), plainCalls = calls.splice(0);
  let got = null;
  const mine = odds.emptyEarningsOdds();
  const heard = await run({ onKalshiListing: (list) => { got = list; odds.harvestListing(mine, { ...list, universe: UNIVERSE }); } }), heardCalls = calls.splice(0);
  ok(got.events.length > 0 && mine.events['KXAAPLREV-27Q1']?.symbol === 'AAPL' && mine.listed.date === got.date, 'the saver sees the tracker’s own list');
  same(heardCalls, plainCalls, 'the same calls in the same order: no extra call to Kalshi');
  same(JSON.stringify(heard), JSON.stringify(plain), 'and the tracker’s whole state is the same, byte for byte');
  const thrown = await run({ onKalshiListing: () => { throw new Error('boom'); } });
  same(JSON.stringify(thrown), JSON.stringify(plain), 'a failure in the saver changes nothing in the tracker');
  const outputs = (r) => { const pub = buildPredictionPublic(r.state, r.status, { nowMs: TRACKER_NOW, crowdKalshi }); return JSON.stringify([pub, buildPredictionOwner(r.state, null, { nowMs: TRACKER_NOW, pub, universe: UNIVERSE })]); };
  same(outputs(heard), outputs(plain), 'its public and Owner files are the same');
  same(JSON.stringify(predictionShadow(heard.state, { universe: UNIVERSE, nowMs: TRACKER_NOW })), JSON.stringify(predictionShadow(plain.state, { universe: UNIVERSE, nowMs: TRACKER_NOW })), 'the same logged inputs for every company');
  const lines = (r) => { const pub = buildPredictionPublic(r.state, r.status, { nowMs: TRACKER_NOW, crowdKalshi }); return UNIVERSE.map((sym) => predictionGraderLines(predictionContextFor(pub, sym))); };
  ok(lines(plain).some((l) => l.length), 'some company has grader lines to compare');
  same(lines(heard), lines(plain), 'and the same prediction lines for the Top Picks grader');
}

// --- the build keeps it out of everything that decides ---
{
  const build = await readFile(new URL('./build.mjs', import.meta.url), 'utf8');
  const uses = build.split('\n').filter((l) => /earningsOdds|EarningsOdds|readMissing|harvestListing|earnings-odds/.test(l) && !/^\s*\/\//.test(l));
  ok(uses.length > 0 && uses.length <= 22, `the build names the saver only where it reads, saves and logs (${uses.length} lines)`);
  ok(/REFRESH_TOP_PICKS \|\| "1"\)\) \{\s*const nextReports/.test(build) && /rateLimited > 0\)/.test(build), 'slow reads wait for a build without Top Picks and a tracker that was not refused');
  ok(build.indexOf('await readMissing(earningsOddsState') > build.indexOf('buildTopPicks(') , 'and come after the Top Picks step');
  const log = uses.filter((l) => /console\.(log|warn)/.test(l)).join('\n');
  ok(!/symbol|companies\)\.|Object\.keys\(page\.companies/.test(log), 'the public build log names no company');
}
console.log(`earnings-odds-smoke: ${checks} checks passed`);
