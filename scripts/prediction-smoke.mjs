#!/usr/bin/env node
// Smoke test for the prediction market odds tracker (lib/prediction/).
// Runs offline against a fake Kalshi + Polymarket API built from the venues'
// documented response shapes. node scripts/prediction-smoke.mjs
import assert from 'node:assert/strict';
import { classifyTheme, themeFor, linksFor, isFedHold, companyMatches, leaderTerms, titleSimilarity, THEME_CAPS, withoutDeadlines, isExcludedContract } from '../lib/prediction/catalog.mjs';
import { splitLevel, printStepOf } from '../lib/crowd/kalshi.mjs';
import { kalshiProb, polyQuote, kalshiCandleProb, createClient } from '../lib/prediction/venues.mjs';
import { kalshiCandidates, polyCandidates, pickFromEvent, selectContracts } from '../lib/prediction/select.mjs';
import { etCloseMs, etDate, mergeFine, dailyAt, setDaily, noteSnapshot, changeOver, dailySeries, hourlySeries } from '../lib/prediction/history.mjs';
import { analyzeReactions, bhAdjust, signFlipP, findJumps, mergeJumps, familyCut, corrP, tTwoSidedP } from '../lib/prediction/reactions.mjs';
import { ladderRead, actualFromSettled, settleConsensus, backfillConsensus, CONSENSUS_HISTORY_READ, snapshotConsensus, consensusRows, consensusTest, consensusPublic, expectedFromSnaps, readingCheck } from '../lib/prediction/consensus.mjs';
import { updatePredictionState, bakeMaxMs, BAKE_MAX_MS, BAKE_MAX_MS_DECISION, buildPredictionPublic, buildPredictionOwner, analyzePrediction, predictionShadow, fedNextDecision, provenSign, predictionContextFor, predictionGraderLines, pricesFromChains, PREDICTION_KEY, PREDICTION_OWNER_KEY, PREDICTION_STATE_KEY } from '../lib/prediction/index.mjs';
import { KALSHI_LIMIT, kalshiCost, kalshiFixesOn, kalshiPacer } from '../lib/kalshi-pace.mjs';
import { isPremiumKey } from '../lib/premium-keys.mjs';
import { OPTIONAL_BAKE_KEYS } from '../lib/data-ownership.mjs';

let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed += 1; };

// ---- catalog --------------------------------------------------------------
ok('sports are dropped', classifyTheme({ text: 'Who will win the Super Bowl?' }) === null);
ok('a Kalshi Sports category is dropped', classifyTheme({ text: 'Chiefs vs Bills', category: 'Sports' }) === null);
ok('a mention market is dropped', classifyTheme({ text: 'Will Powell say "recession" at the December press conference?' }) === null);
ok('a tweet market is dropped', classifyTheme({ text: 'How many times will Elon Musk tweet this week?' }) === null);
ok('Fed decision reads as fed', classifyTheme({ text: 'Fed decision in December? — 25 bps decrease' }) === 'fed');
ok('CPI reads as macro', classifyTheme({ text: 'CPI above 0.3% in November?' }) === 'macro');
ok('tariffs read as policy, not politics', classifyTheme({ text: 'Will Trump raise tariffs on China?' }) === 'policy');
ok('Ukraine ceasefire reads as geopolitics', classifyTheme({ text: 'Russia x Ukraine ceasefire in 2026?' }) === 'geopolitics');
ok('Senate control reads as politics', classifyTheme({ text: 'Which party will control the Senate after the 2026 midterms?' }) === 'politics');
ok('oil reads as commodities', classifyTheme({ text: 'Will WTI crude oil hit $100 in 2026?' }) === 'commodities');
ok('Bitcoin reads as crypto', classifyTheme({ text: 'Will Bitcoin reach $150,000 by December 31?' }) === 'crypto');
{
  const set = new Set(UNIVERSE.concat(['PYPL']));
  ok('a takeover question names a covered company: a company bet, not the economy', themeFor({ title: 'Will Stripe acquire any part of Paypal in 2026?', category: 'Finance' }, set) === 'company');
  ok('a takeover of a company the site does not cover is dropped', themeFor({ title: 'Will Lovable be acquired before 2027?', category: 'Finance' }, set) === null);
  ok('a covered company filed only by the venue category is a company bet', themeFor({ title: 'New NVIDIA CEO named by December 31, 2026?', category: 'Economy' }, set) === 'company');
  ok('the Strait of Hormuz reads as geopolitics', themeFor({ title: 'Strait of Hormuz traffic returns to normal by December 31?', category: 'Economy' }, set) === 'geopolitics');
  ok('a government stake reads as policy', themeFor({ title: 'Will the US federal government take a stake in Anduril Industries, Inc.?', category: 'Economy' }, set) === 'policy');
  ok('an economy question with no words of its own keeps the venue category', themeFor({ title: 'Will the US economy be overheating at the end of 2026?', category: 'Economy' }, set) === 'macro');
}
ok('a company question becomes a company bet', themeFor({ eventTitle: 'Will Jensen Huang return as CEO of Nvidia?' }, new Set(UNIVERSE)) === 'company');
ok('company terms match Nvidia, never a bare ambiguous ticker', companyMatches('Will Nvidia be the largest company?').includes('NVDA') && !companyMatches('Will the target rate be cut?').includes('TGT') && !companyMatches('Will he cost the party the seat?').includes('COST'));
ok('leader names from the Leadership collector', leaderTerms({ XYZ: { corporate: { people: [{ name: 'Jane Q. Doe', ceo: true }, { name: 'Bob Roe', ceo: false }] } } }).XYZ?.[0] === 'jane doe');
{
  const set = new Set(UNIVERSE);
  const cut = linksFor({ theme: 'fed', eventTitle: 'Fed decision in December', title: 'Will the Fed cut rates by 25 bps?', outcome: '25 bps decrease' }, set);
  const hold = linksFor({ theme: 'fed', eventTitle: 'Fed decision in December (rate cut?)', title: 'Will the Fed hold?', outcome: 'No change' }, set);
  ok('a cut outcome links SPY and TLT up', cut.find((l) => l.sym === 'TLT')?.sign === 1 && cut.find((l) => l.sym === 'SPY')?.sign === 1);
  ok('a no-change outcome is not read as a cut', !hold.some((l) => l.rule === 'fed-cut'));
  // Kalshi words its hold as a hike of nothing (2027-01-15).
  const kalshiFed = (title, outcome) => linksFor({ theme: 'fed', eventTitle: 'Fed decision in Jan 2027?', title, outcome }, set);
  const zero = ['Will the Federal Reserve Hike rates by 0bps at their January 2027 meeting?', 'Fed maintains rate'];
  ok("Kalshi's hold (a hike by 0bps) links no stock", kalshiFed(...zero).length === 0);
  ok('a real hike and a real cut keep their links', kalshiFed('Will the Federal Reserve Hike rates by 25bps at their January 2027 meeting?', 'Hike 25bps').find((l) => l.sym === 'SPY')?.sign === -1
    && kalshiFed('Will the Federal Reserve Cut rates by >25bps at their January 2027 meeting?', 'Cut >25bps').find((l) => l.sym === 'SPY')?.sign === 1);
  ok('a hold is told from a move by its own words', isFedHold('Hike rates by 0 bps') && isFedHold('Cut by 0 basis points') && !isFedHold('Hike by 0.25%') && !isFedHold('Hike by 50bps') && !isFedHold('Cut by 100bps'));
  // Contracts that count moves say a hold as a zero.
  const counts = [['Will the Fed cut rates 0 times?', 'Exactly 0 cuts'], ['Will there be exactly 0 Fed rate hikes in 2027?', 'Exactly 0'], ['Will no Fed rate cuts happen in 2027?', '0'], ['Will no Fed rate hikes happen in 2027?', '0'], ['Will the Fed cut rates 0 times at emergency meetings?', '0 cuts'], ['Will no Fed rate cuts happen in 2026?', '0 (0 bps)']];
  ok('a count of zero cuts or hikes links no stock', counts.every((c) => kalshiFed(...c).length === 0));
  const spy = (...c) => kalshiFed(...c).find((l) => l.sym === 'SPY')?.sign;
  ok('a count of one or more keeps its link', spy('Will the Fed cut rates 1 time?', 'Exactly 1 cut') === 1 && spy('Will the Fed cut rates 10 times?', 'Exactly 10 cuts') === 1 && spy('Will 10 Fed rate cuts happen in 2027?', '10 (250 bps)') === 1
    && spy('Will there be exactly 2 Fed rate hikes in 2027?', 'Exactly 2') === -1 && spy('Will the Fed cut rates more than 0 times?', 'More than 0 cuts') === 1 && spy('Will the Fed hike rates?', '>0 hikes') === -1);
  ok('a move of more than 0bps keeps its link', spy('Will the Fed cut by >0bps in March 2027?', 'Cut >0bps') === 1 && spy('Will the Fed cut by > 0 bps in March 2027?', 'Cut') === 1 && spy('Will the Fed hike by more than 0 bps in March 2027?', 'Hike') === -1 && spy('Will the Fed hike rates by at least 0 basis points?', 'Hike') === -1);
  ok('zero dissents on a real cut is still a cut', spy('Will the Federal Funds Rate Decision be 25bp cut AND dissents be 0 for Jan 2027?', 'Rate: 25bp cut, Dissents: 0') === 1);
  process.env.PREDICTION_KALSHI_FIXES = '0';
  ok('switched off, the hold carries the hike again', !kalshiFixesOn() && kalshiFed(...zero).find((l) => l.sym === 'SPY')?.rule === 'fed-hike');
  delete process.env.PREDICTION_KALSHI_FIXES;
  const tariff = linksFor({ theme: 'policy', title: 'Will the US raise tariffs on China above 60%?' }, set);
  ok('new tariffs link importers down', tariff.find((l) => l.sym === 'AAPL')?.sign === -1 && tariff.find((l) => l.sym === 'WMT')?.sign === -1);
  const ease = linksFor({ theme: 'policy', title: 'Will the Supreme Court strike down the tariffs?' }, set);
  ok('tariffs struck down link importers up', ease.find((l) => l.sym === 'AAPL')?.sign === 1 && !ease.some((l) => l.rule === 'tariff-up'));
  const peace = linksFor({ theme: 'geopolitics', title: 'Russia x Ukraine ceasefire in 2026?' }, set);
  ok('a ceasefire links oil down and stocks up', peace.find((l) => l.sym === 'USO')?.sign === -1 && peace.find((l) => l.sym === 'SPY')?.sign === 1);
  const btc = linksFor({ theme: 'crypto', title: 'Will Bitcoin reach $150,000 by December 31?' }, set);
  ok('Bitcoin higher links Robinhood up', btc.find((l) => l.sym === 'HOOD')?.sign === 1);
  const nv = linksFor({ theme: 'company', title: 'Will Jensen Huang step down as CEO of Nvidia?' }, set);
  ok('a company link has no declared sign', nv.find((l) => l.sym === 'NVDA')?.sign === 0);
  const off = linksFor({ theme: 'policy', title: 'Will the US raise tariffs on Mexico?' }, new Set(['SPY']));
  ok('links outside the covered universe are dropped', off.every((l) => l.sym === 'SPY'));
}
ok('the same question on both venues matches', titleSimilarity('Russia Ukraine ceasefire in 2026', 'Russia x Ukraine ceasefire in 2026?') >= 0.5);
ok('theme caps total about 160', Object.values(THEME_CAPS).reduce((a, b) => a + b, 0) === 160);

// ---- venues ---------------------------------------------------------------
ok('Kalshi mid from dollar fields', kalshiProb({ yes_bid_dollars: '0.40', yes_ask_dollars: '0.44' }) === 0.42);
ok('Kalshi wide book falls back to last', kalshiProb({ yes_bid_dollars: '0.01', yes_ask_dollars: '0.99', last_price_dollars: '0.30' }) === 0.3);
ok('Kalshi cents fallback', kalshiProb({ yes_bid: 40, yes_ask: 44 }) === 0.42);
ok('Kalshi candle with only a trade price', kalshiCandleProb({ price: { close_dollars: '0.61' }, yes_bid: {}, yes_ask: {} }) === 0.61);
{
  const q = polyQuote({ outcomes: '["Yes","No"]', outcomePrices: '["0.62","0.38"]', clobTokenIds: '["111","222"]', bestBid: 0.61, bestAsk: 0.63, volumeNum: 1e6 });
  ok('Polymarket yes price and yes token', q.prob === 0.62 && q.tokenId === '111');
  const done = polyQuote({ outcomes: '["Yes","No"]', outcomePrices: '["1","0"]', closed: true });
  ok('a resolved Polymarket market reads its result', done.result === 'yes' && done.status === 'settled');
}

import { NOW, iso, DAY, UNIVERSE, NO_WAIT, callLog, fakeFetch, crowdKalshi, polyEvents, kalshiEvents } from './prediction-fixture.mjs';

// ---- one bake -------------------------------------------------------------
const { state, status } = await updatePredictionState({ prior: null, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: fakeFetch, crowdKalshi, budget: 400, clientOptions: NO_WAIT });
const ids = Object.keys(state.contracts);
ok('Fed outcomes, tariff, ceasefire, House, Bitcoin and Nvidia contracts are tracked', ['K:KXFEDDECISION-26DEC-H0', 'K:KXFEDDECISION-26DEC-C25', 'K:KXTARIFFCN-26-T60', 'P:9001', 'P:9021', 'K:KXNVDACEO-26-JH'].every((id) => ids.includes(id)));
ok('sports and mention markets are never tracked', !ids.some((id) => /NFL|MENTION|9011/.test(id)));
ok('a ladder keeps the one level nearest 50%', ids.includes('K:KXBTCMAX-26DEC-120') && !ids.includes('K:KXBTCMAX-26DEC-100') && !ids.includes('K:KXBTCMAX-26DEC-150'));
ok('the 5% hike outcome is kept (priced at 3% or more)', ids.includes('K:KXFEDDECISION-26DEC-H25'));
ok('every call stays inside the budget', status.calls <= 400 && callLog.length === status.calls);
ok('new contracts are backfilled with hourly history', state.contracts['K:KXTARIFFCN-26-T60'].backfill.done && dailySeries(state.contracts['K:KXTARIFFCN-26-T60']).length > 150);
ok('backfilled days are exact 16:00 ET closes', dailyAt(state.contracts['P:9001'], '2026-11-12')?.q === 1);
ok('both venues read fresh', status.venues.kalshi.ok && status.venues.polymarket.ok);
// Settled "above 0.2" yes and "above 0.3" no: the published number was 0.3.
ok('the settled CPI ladders give the published number', state.consensus.events['KXCPI-26M1']?.actual === 0.3);
ok('CPI history guesses come from hourly prices', Number.isFinite(state.consensus.events['KXCPI-26M1']?.expected));
ok('the open CPI release keeps a guess snapshot', state.consensus.events['KXCPI-26DEC']?.snaps?.length === 1);
ok('the Fed decision keeps cut minus hike', Math.abs(state.consensus.events['KXFEDDECISION-26DEC'].snaps[0][2] - 0.4) < 0.02);

// A second bake the same day does not rediscover and stays cheap.
callLog.length = 0;
const second = await updatePredictionState({ prior: state, nowMs: NOW + 3600000, universe: UNIVERSE, chains: {}, fetchJson: fakeFetch, crowdKalshi, budget: 400, clientOptions: NO_WAIT });
ok('a later bake the same day skips discovery', !second.status.discovered && !callLog.some((u) => u.includes('/series?') || u.includes('/events?status=open')));
ok('a later bake refreshes tracked prices in batches', callLog.filter((u) => u.includes('/markets?tickers=')).length === 1 && callLog.filter((u) => u.includes('gamma-api.polymarket.com/markets?')).length === 1);
ok('a later bake uses few calls', second.status.calls <= 6);
ok('refreshed Kalshi prices are applied', second.state.contracts['K:KXTARIFFCN-26-T60'].last.p === 0.37);

// Polymarket leaves a closed market out of a by-id read unless closed=true is
// asked for: the bet is asked for once more and reads its result.
{
  const asks = [];
  const closedFetch = (url) => {
    const u = new URL(url);
    if (!(u.hostname.includes('gamma') && u.pathname === '/markets')) return fakeFetch(url);
    asks.push(url);
    const wantClosed = u.searchParams.get('closed') === 'true';
    return fakeFetch(url).then((rows) => rows.map((m) => (m.id === 9001 ? { ...m, closed: true, active: false, outcomePrices: '["0","1"]' } : m)).filter((m) => !!m.closed === wantClosed));
  };
  const done = await updatePredictionState({ prior: structuredClone(second.state), nowMs: NOW + 5400000, universe: UNIVERSE, chains: {}, fetchJson: closedFetch, crowdKalshi, budget: 400, clientOptions: NO_WAIT });
  const c = done.state.contracts['P:9001'];
  ok('a closed Polymarket bet is read and settled', c.status === 'settled' && c.result === 'no');
  ok('only the missing ids are asked for again, once', asks.length === 2 && /closed=true/.test(asks[1]) && /id=9001/.test(asks[1]) && !/id=9021/.test(asks[1]));
  const p = buildPredictionPublic(done.state, done.status, { nowMs: NOW + 5400000, crowdKalshi });
  ok('it leaves the open list and joins the resolved one', !p.themes.flatMap((t) => t.contracts).some((x) => x.id === 'P:9001' && x.status === 'open') && p.resolved.some((x) => x.id === 'P:9001'));

  // Decided long before its listed end: dated by Polymarket's own closing
  // time, not by the build that first reads it.
  const at = NOW + 5400000;
  const polyTime = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '46+00');
  const settle = async (over) => {
    const early = (url) => {
      const u = new URL(url);
      if (!(u.hostname.includes('gamma') && u.pathname === '/markets')) return fakeFetch(url);
      const wantClosed = u.searchParams.get('closed') === 'true';
      return fakeFetch(url).then((rows) => rows.map((m) => (m.id === 9001 ? { ...m, closed: true, active: false, outcomePrices: '["0","1"]', endDate: new Date(NOW + 400 * 86400000).toISOString(), ...over } : m)).filter((m) => !!m.closed === wantClosed));
    };
    const run = await updatePredictionState({ prior: structuredClone(second.state), nowMs: at, universe: UNIVERSE, chains: {}, fetchJson: early, crowdKalshi, budget: 400, clientOptions: NO_WAIT });
    return { c: run.state.contracts['P:9001'], pub: buildPredictionPublic(run.state, run.status, { nowMs: at, crowdKalshi }) };
  };
  const old = NOW - 36 * 86400000, recent = NOW - 5 * 86400000;
  const long = await settle({ closedTime: polyTime(old) });
  ok('a bet decided early is dated the day it closed', long.c.result === 'no' && Date.parse(long.c.resolvedAt) === old && long.c.closedAt === long.c.resolvedAt);
  ok('an old result stays out of the last 30 days', !long.pub.resolved.some((x) => x.id === 'P:9001'));
  const near = await settle({ closedTime: polyTime(recent) });
  ok('a recent early result is listed on its own day', near.pub.resolved.some((x) => x.id === 'P:9001' && x.resolvedAt === new Date(recent).toISOString()));
  for (const [name, closedTime] of [['missing', undefined], ['unreadable', 'soon'], ['future', polyTime(at + 86400000)]]) {
    const r = await settle({ closedTime });
    ok(`a ${name} closing time falls back to the build that read it`, r.c.result === 'no' && Date.parse(r.c.resolvedAt) === at);
  }
}

// A venue outage keeps the prior state, marks the venue and never throws.
const down = await updatePredictionState({ prior: second.state, nowMs: NOW + 7200000, universe: UNIVERSE, chains: {}, fetchJson: () => Promise.reject(new Error('fetch failed')), crowdKalshi: null, budget: 400, clientOptions: NO_WAIT });
ok('an outage keeps every contract', Object.keys(down.state.contracts).length === Object.keys(second.state.contracts).length);
ok('an outage marks both venues not fresh', !down.status.venues.kalshi.ok && !down.status.venues.polymarket.ok);

// ---- public payload -------------------------------------------------------
const pub = buildPredictionPublic(second.state, second.status, { nowMs: NOW + 3600000, crowdKalshi });
ok('public payload carries themes with contracts', pub.themes.find((t) => t.id === 'geopolitics').contracts.some((c) => c.id === 'P:9001'));
ok('public contracts carry a 30-day line and stock links', pub.themes.flatMap((t) => t.contracts).every((c) => c.spark.length === 30 && Array.isArray(c.links)));
ok('bySymbol lists NVDA', pub.bySymbol.NVDA?.some((x) => x.id === 'K:KXNVDACEO-26-JH'));
ok('the upcoming CPI release shows the market guess', pub.consensus.upcoming.some((u) => u.series === 'KXCPI' && Math.abs(u.expected - 0.3278) < 0.001));
ok('recent releases show guess and actual', pub.consensus.recent.length === 3 && pub.consensus.recent.every((x) => Number.isFinite(x.actual) && Number.isFinite(x.expected)));
ok('public payload is not an Owner key', !isPremiumKey(PREDICTION_KEY));
ok('owner and state payloads are Owner keys', isPremiumKey(PREDICTION_OWNER_KEY) && isPremiumKey(PREDICTION_STATE_KEY));
ok('all three keys are bake keys', [PREDICTION_KEY, PREDICTION_OWNER_KEY, PREDICTION_STATE_KEY].every((k) => OPTIONAL_BAKE_KEYS.includes(k)));
ok('the public payload has no test verdicts', !JSON.stringify(pub).includes('verdict'));
const ctx = predictionContextFor(pub, 'NVDA');
ok('scoring context lists linked odds', ctx?.contracts?.[0]?.id === 'K:KXNVDACEO-26-JH');
ok('grader lines mark an unknown direction with ?', predictionGraderLines(ctx).some((l) => l.includes('[?]')));

// ---- tests on synthetic data ----------------------------------------------
{
  const days = [];
  for (let t = Date.parse('2025-11-03T12:00:00Z'); days.length < 260; t += DAY) { const d = new Date(t); if (d.getUTCDay() && d.getUTCDay() < 6) days.push(d.toISOString().slice(0, 10)); }
  const rand = (() => { let a = 7; return () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; }; })();
  const spy = [], tlt = [], gld = [];
  let ps = 400, pt = 90, pg = 180;
  // Odds: jump ±12 points every 6 trading days; TLT moves +0.8% with each
  // up-jump of a "Fed cut" contract (declared +), GLD does nothing.
  const odds = new Map();
  let p = 0.4;
  for (let i = 0; i < days.length; i += 1) {
    let dir = 0;
    if (i > 0 && i % 6 === 0) { dir = p < 0.5 ? 1 : -1; p = Math.max(0.05, Math.min(0.95, p + dir * 0.12)); }
    else p = Math.max(0.05, Math.min(0.95, p + (rand() - 0.5) * 0.01));
    odds.set(days[i], p);
    ps *= 1 + (rand() - 0.5) * 0.01; pt *= 1 + (rand() - 0.5) * 0.004 + dir * 0.008; pg *= 1 + (rand() - 0.5) * 0.01;
    spy.push([days[i], ps]); tlt.push([days[i], pt]); gld.push([days[i], pg]);
  }
  const c = { id: 'X:1', links: [{ sym: 'TLT', sign: 1, rule: 'fed-cut' }, { sym: 'GLD', sign: 1, rule: 'gold-up' }], closeTime: iso(Date.parse('2026-12-01T00:00:00Z')) };
  for (const d of days) setDaily(c, d, odds.get(d), true);
  const an = analyzeReactions({ contracts: [c], prices: { SPY: spy, TLT: tlt, GLD: gld } });
  const tltF = an.families.find((f) => f.sym === 'TLT'), gldF = an.families.find((f) => f.sym === 'GLD');
  ok('jumps are found every six days', tltF.jumps.n >= 40);
  ok('a real same-day effect holds out of sample', tltF.jumps.verdict === 'holds' && tltF.jumps.same.mean > 0.5);
  ok('no effect reads no effect', gldF.jumps.verdict === 'no-effect');
  ok('the same-day day-level link is found', tltF.flow.same > 0.3);
  ok('a coarse day is never used', findJumps([0.1, 0.3], ['a', 'b']).length === 1 && analyzeReactions({ contracts: [{ id: 'Y', links: [{ sym: 'TLT', sign: 1, rule: 'x' }], d0: days[0], dv: days.map(() => 0.5), dq: '0'.repeat(days.length) }], prices: { SPY: spy, TLT: tlt } }).families.every((f) => f.jumps.n === 0 && f.flow.n === 0));
  ok('sign-flip p is small for a clear effect and large for noise', signFlipP([1, 1.2, 0.8, 1.1, 0.9, 1, 1.3, 0.7, 1, 1]) < 0.01 && signFlipP([1, -1, 0.5, -0.6, 0.2, -0.1, 0.3, -0.4]) > 0.2);
  const q = bhAdjust([0.01, 0.04, 0.03, null, 0.5]);
  ok('Benjamini-Hochberg keeps order and nulls', q[3] === null && q[0] <= q[1] && Math.abs(q[4] - 0.5) < 1e-9);
}
{
  // Audit 2026-11-16: one news day is one observation, and one date cut.
  const days = [];
  for (let t = Date.parse('2025-11-03T12:00:00Z'); days.length < 260; t += DAY) { const d = new Date(t); if (d.getUTCDay() && d.getUTCDay() < 6) days.push(d.toISOString().slice(0, 10)); }
  const spy = days.map((d, i) => [d, 400 * (1 + 0.001 * Math.sin(i))]);
  const tlt = days.map((d, i) => [d, 90 * (1 + 0.002 * Math.cos(i * 1.7))]);
  const mk = (id) => {
    const c = { id, links: [{ sym: 'TLT', sign: 1, rule: 'fed-cut' }] };
    let p = 0.4;
    for (let i = 0; i < days.length; i += 1) { if (i > 0 && i % 6 === 0) p = p < 0.5 ? p + 0.12 : p - 0.12; setDaily(c, days[i], p, true); }
    return c;
  };
  const one = analyzeReactions({ contracts: [mk('L:1')], prices: { SPY: spy, TLT: tlt } }).families[0];
  const five = analyzeReactions({ contracts: ['L:1', 'L:2', 'L:3', 'L:4', 'L:5'].map(mk), prices: { SPY: spy, TLT: tlt } }).families[0];
  ok('five ladder contracts jumping on the same days count once, not five times', five.jumps.n === one.jumps.n && five.flow.n === one.flow.n && five.runup.n === one.runup.n);
  ok('a family carries one fit/test date cut', typeof five.cut === 'string' && five.cut > days[0] && five.cut < days[days.length - 1]);
  const merged = mergeJumps([{ i: 10, date: 'd10', change: 12, dir: 1, id: 'a', same: 1 }, { i: 10, date: 'd10', change: 14, dir: 1, id: 'b', same: 1 }, { i: 12, date: 'd12', change: -11, dir: -1, id: 'c', same: 0 }, { i: 20, date: 'd20', change: 15, dir: 1, id: 'a', same: 0 }]);
  ok('same-day jumps average, and a jump two days later is the same story', merged.length === 2 && merged[0].change === 13 && merged[0].contracts === 2 && merged[1].date === 'd20');
  ok('one cut date across lists', familyCut([{ date: 'a' }, { date: 'b' }], [{ date: 'c' }], [{ date: 'a' }]) === 'c');
}
{
  const set = new Set(UNIVERSE);
  const rules = (title, theme) => new Set(linksFor({ title, theme }, set).map((l) => l.rule));
  ok('deadline wording is removed before rules read the text', withoutDeadlines('Will Trump raise tariffs before the end of 2026?').trim() === 'Will Trump raise tariffs before ?' && withoutDeadlines('Gold above $4,000 by year-end?') === 'Gold above $4,000 by ?');
  ok('"raise tariffs before the end of 2026" reads as higher tariffs, not eased', rules('Will Trump raise tariffs on China before the end of 2026?', 'policy').has('tariff-up') && !rules('Will Trump raise tariffs on China before the end of 2026?', 'policy').has('tariff-ease'));
  ok('"tariffs end by the end of March" still reads as eased', rules('Will tariffs on Canada end by the end of March?', 'policy').has('tariff-ease'));
  ok('"shutdown by year-end" is a shutdown; "shutdown ends" is not', rules('Government shutdown by year-end?', 'policy').has('shutdown') && rules('Will the shutdown last over 30 days?', 'policy').has('shutdown') && !rules('Will the government shutdown end before the end of November?', 'policy').has('shutdown'));
  ok('a gold card visa is not gold the metal', !rules('Will the Trump gold card launch in 2026?', 'policy').has('gold-up') && classifyTheme({ text: 'How many Trump gold cards will be sold?' }) !== 'commodities' && rules('Gold above $4,000 by the end of the year?', 'commodities').has('gold-up'));
}

// ---- consensus ------------------------------------------------------------
{
  const read = ladderRead([{ floor: 0.2, strikeType: 'greater', prob: 0.9 }, { floor: 0.3, strikeType: 'greater', prob: 0.5 }, { floor: 0.4, strikeType: 'greater', prob: 0.1 }]);
  ok('ladder median and 80% band', Math.abs(read.median - 0.3) < 1e-6 && Math.abs(read.lo - 0.2) < 1e-6 && Math.abs(read.hi - 0.4) < 1e-6);
  ok('actual from expiration value, scaled', actualFromSettled([{ expiration_value: '143000', result: 'yes' }], { scale: 1000 }) === 143);
  ok('actual from yes / no levels', actualFromSettled([{ strike_type: 'greater', floor_strike: 0.2, result: 'yes' }, { strike_type: 'greater', floor_strike: 0.3, result: 'no' }]) === 0.25);
  ok('expected value is the last guess 30+ minutes before the close', expectedFromSnaps({ closeTime: iso(NOW), snaps: [[NOW - 7200000, 0.3, 0.2, 0.4], [NOW - 600000, 0.35, 0.2, 0.4]] }).value === 0.3);
  const fake = { consensus: { events: {} } };
  for (let k = 0; k < 40; k += 1) fake.consensus.events[`E${k}`] = { series: 'KXCPI', kind: 'macro', closeTime: iso(Date.parse('2024-01-10T13:30:00Z') + k * 14 * DAY), expected: 0.3, actual: 0.3 + ((k % 5) - 2) * 0.1, snaps: [] };
  const rows = consensusRows(fake);
  ok('release surprises are standardized', rows.length === 40 && rows.every((x) => Number.isFinite(x.z)));
  const prices = { TLT: [], SPY: [] };
  for (const x of rows.slice().reverse()) {
    const d = x.release, prev = new Date(Date.parse(`${d}T12:00:00Z`) - DAY).toISOString().slice(0, 10);
    prices.TLT.push([prev, 100], [d, 100 * (1 - 0.004 * x.hawkZ)]);
    prices.SPY.push([prev, 400], [d, 400]);
  }
  for (const k of Object.keys(prices)) prices[k].sort((a, b) => a[0].localeCompare(b[0]));
  const tests = consensusTest(rows, prices);
  const tl = tests.find((t) => t.group === 'macro' && t.sym === 'TLT');
  ok('a hot print pushing bonds down holds', tl.verdict === 'holds' && tl.slope < 0);
}

// ---- shadow and owner payload ---------------------------------------------
{
  const chains = { SPY: { _bars: [] }, TLT: { _bars: [] }, NVDA: { _bars: [] } };
  for (let i = 0; i < 300; i += 1) {
    const d = new Date(Date.parse('2025-09-01T14:30:00Z') + i * DAY);
    if (!(d.getUTCDay() && d.getUTCDay() < 6)) continue;
    const t = d.toISOString();
    chains.SPY._bars.push({ t, c: 400 + i }); chains.TLT._bars.push({ t, c: 90 + Math.sin(i) }); chains.NVDA._bars.push({ t, c: 100 + i / 2 });
  }
  const prices = pricesFromChains(chains, Object.keys(chains));
  ok('prices come from the bake bars by date', prices.SPY.length > 150 && /^\d{4}-\d{2}-\d{2}$/.test(prices.SPY[0][0]));
  const an = analyzePrediction(second.state, { prices, nowMs: NOW + 3600000 });
  const owner = buildPredictionOwner(second.state, an, { nowMs: NOW + 3600000, openTrades: [{ id: 'NVDA-C-1', symbol: 'NVDA', side: 'call' }], pub, universe: UNIVERSE });
  ok('owner payload has families, a run-up list and alerts arrays', Array.isArray(owner.families) && Array.isArray(owner.runUp) && Array.isArray(owner.alerts));
  ok('owner run-up list includes the Nvidia contract', owner.runUp.some((x) => x.sym === 'NVDA' && x.id === 'K:KXNVDACEO-26-JH'));
  // A sign learned on the fit half is not acted on until a test passes.
  const fakeFam = (verdict) => new Map([['company|NVDA', { sign: 1, jumps: { verdict }, flow: { verdict: 'no-order' }, runup: { verdict: 'collecting' } }]]);
  const link = { sym: 'NVDA', sign: 0, rule: 'company' };
  ok('an untested learned sign stays pending', provenSign(link, fakeFam('no-effect')).sign === 0 && provenSign(link, fakeFam('no-effect')).pending === 1);
  ok('a learned sign that passed is used', provenSign(link, fakeFam('holds')).sign === 1 && provenSign(link, fakeFam('holds')).pending === null);
  ok('a declared sign is used as is', provenSign({ sym: 'TLT', sign: -1, rule: 'fed-hike' }, fakeFam('no-effect')).sign === -1);
  ok('alerts and run-up never read helps/hurts from an unproven sign', [...owner.alerts, ...owner.runUp].every((a) => !a.pending || a.sign === 0) && owner.alerts.filter((a) => a.pending).every((a) => a.reads === 'unknown'));
  const sh = predictionShadow(second.state, { universe: UNIVERSE, nowMs: NOW + 3600000 });
  ok('shadow counts linked contracts per name', sh.rows.NVDA.pmn >= 1 && sh.rows.TLT.pmn >= 1 && sh.rows.MSFT.pmn === 0);
  ok('the NVDA company link logs no pmo without a learned sign', sh.rows.NVDA.pmo === undefined);
  ok('market gauge: chance of a cut at the next meeting', Math.abs(sh.mkt.pmCut - 42) < 1.5);
}

// ---- history helpers ------------------------------------------------------
{
  ok('16:00 ET in winter is 21:00 UTC', etCloseMs('2026-12-01') === Date.parse('2026-12-01T21:00:00Z'));
  ok('16:00 ET in summer is 20:00 UTC', etCloseMs('2026-07-01') === Date.parse('2026-07-01T20:00:00Z'));
  const c = {};
  mergeFine(c, [[Date.parse('2026-11-10T20:00:00Z') / 1000, 0.4], [Date.parse('2026-11-10T21:30:00Z') / 1000, 0.6]], NOW);
  ok('the close is the last price at or before 16:00 ET', dailyAt(c, '2026-11-10').p === 0.4);
  const snap = {};
  noteSnapshot(snap, Date.parse('2026-11-12T21:15:00Z'), 0.55);
  noteSnapshot(snap, Date.parse('2026-11-12T15:15:00Z'), 0.45);
  ok('a 16:15 ET bake read counts as the close, a 10:15 ET one does not', dailyAt(snap, '2026-11-12').p === 0.55 && dailyAt(snap, '2026-11-12').q === 1);
  ok('7-day change in points', changeOver({ d0: '2026-11-06', dv: [0.4, null, null, null, null, null, null, null], dq: '1-------' }, 0.5, '2026-11-13', 7) === 10);
  ok('ET date helper', etDate(Date.parse('2026-11-14T03:00:00Z')) === '2026-11-13');
}
{
  const client = createClient({ fetchJson: () => Promise.resolve({}), budget: 2 });
  await client.get('a'); await client.get('b');
  let threw = false;
  try { await client.get('c'); } catch (e) { threw = !!e.budget; }
  ok('the client refuses calls past its budget', threw && client.calls === 2);
}
{
  const ev = { event_ticker: 'E', series_ticker: 'S', title: 'T', markets: [{ ticker: 'A', yes_sub_title: 'a', yes_bid_dollars: '0.6', yes_ask_dollars: '0.62' }, { ticker: 'B', yes_sub_title: 'b', yes_bid_dollars: '0.02', yes_ask_dollars: '0.03' }] };
  const cands = kalshiCandidates({ ...ev, mutually_exclusive: true });
  ok('an outcome under 3% is not kept', pickFromEvent(cands).map((c) => c.id).join() === 'K:A');
  ok('Polymarket candidates carry the yes token', polyCandidates(polyEvents[0])[0].tokenId === 'tok9001');
}

// ---- time limits: a venue that hangs must not hold up the build ------------
{
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hang = () => { let n = 0; const f = async (url, { timeoutMs } = {}) => { n += 1; await sleep(timeoutMs); throw new Error('The operation was aborted due to timeout'); }; f.count = () => n; return f; };
  // Every call times out: three per venue, then no more.
  const f1 = hang();
  const t1 = Date.now();
  const r1 = await updatePredictionState({ prior: null, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: f1, timeoutMs: 20, maxMs: 5000, clientOptions: NO_WAIT });
  ok('a venue that never answers gets three calls, then none', f1.count() === 6);
  ok('the run says why it stopped early', /kalshi not answering/.test(r1.status.stopped) && /polymarket not answering/.test(r1.status.stopped));
  ok('hanging venues cost well under a second at a 20 ms timeout', Date.now() - t1 < 1500);
  // The same with tracked contracts: none dropped, no history fill given up.
  const base = await updatePredictionState({ prior: null, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: fakeFetch, clientOptions: NO_WAIT });
  const kept = Object.keys(base.state.contracts).length;
  const f2 = hang();
  const r2 = await updatePredictionState({ prior: base.state, nowMs: NOW + 3600000, universe: UNIVERSE, chains: {}, fetchJson: f2, timeoutMs: 20, maxMs: 5000, clientOptions: NO_WAIT });
  ok('tracked contracts are all kept when both venues hang', kept > 0 && Object.keys(r2.state.contracts).length === kept);
  ok('a timeout never marks a history fill as given up', Object.values(r2.state.contracts).every((c) => !c.backfill?.partial || base.state.contracts[c.id]?.backfill?.partial));
  ok('prices stay on their last stored value', Object.values(r2.state.contracts).every((c) => c.last?.p === base.state.contracts[c.id]?.last?.p));
  // Slow but answering: the overall limit ends the reads.
  let n3 = 0;
  const slow = async () => { n3 += 1; await sleep(40); return { events: [], series: [], markets: [] }; };
  const t3 = Date.now();
  const r3 = await updatePredictionState({ prior: base.state, nowMs: NOW + 3600000, universe: UNIVERSE, chains: {}, fetchJson: slow, timeoutMs: 200, maxMs: 150, forceDiscover: true, clientOptions: NO_WAIT });
  ok('the overall time limit stops a slow run', r3.status.stopped === 'time limit' && Date.now() - t3 < 900 && n3 < 12);
  ok('the limit is shorter on a decision run and can be overridden', bakeMaxMs({ decisionRun: true, env: {} }) === BAKE_MAX_MS_DECISION && bakeMaxMs({ env: {} }) === BAKE_MAX_MS && BAKE_MAX_MS_DECISION < BAKE_MAX_MS && bakeMaxMs({ env: { PREDICTION_MAX_SECONDS: '30' } }) === 30000);
  // A 4xx is an answer: it never trips the breaker.
  let n4 = 0;
  const c4 = createClient({ fetchJson: async () => { n4 += 1; throw Object.assign(new Error('HTTP 404'), { status: 404 }); } });
  for (let i = 0; i < 6; i += 1) { try { await c4.get('https://gamma-api.polymarket.com/x'); } catch { /* expected */ } }
  ok('a 4xx answer does not stop calls to a venue', n4 === 6 && c4.stopped === null);
  // The limiter: never more than `concurrency` calls at once.
  let act = 0, peak = 0;
  const c5 = createClient({ fetchJson: async () => { act += 1; peak = Math.max(peak, act); await sleep(3); act -= 1; return {}; }, concurrency: 4 });
  await Promise.all(Array.from({ length: 40 }, (_, i) => c5.get(`https://gamma-api.polymarket.com/${i}`)));
  ok('never more than four calls run at once', peak === 4 && c5.active === 0);
}

// ---- Kalshi's allowance (2027-01-15) ---------------------------------------
// A clock of our own: `sleep` waits on it, `run` moves it to the next wake-up
// until the work is done, so minutes of pacing take no real time.
const ownClock = () => {
  let t = NOW, waiting = [];
  const settle = async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); };
  return {
    now: () => t,
    sleep: (ms) => new Promise((resolve) => { waiting.push({ at: t + Math.max(0, ms), resolve }); }),
    async run(work) {
      let done = false;
      const end = work.finally(() => { done = true; });
      end.catch(() => {});
      for (await settle(); !done; await settle()) {
        assert.ok(waiting.length, 'the work waits on something the test clock does not move');
        waiting.sort((a, b) => a.at - b.at);
        const next = waiting.shift();
        t = Math.max(t, next.at);
        next.resolve();
      }
      return end;
    },
  };
};
// Kalshi as measured: 600 points, 200 back a second, a 429 when short.
const kalshiServer = (clock, answer, { others = 0 } = {}) => {
  let left = KALSHI_LIMIT.points - others, at = clock.now();
  const seen = { asked: [], refused: 0 };
  const fetchJson = async (url) => {
    if (!url.includes('kalshi')) return answer(url);
    seen.asked.push(url);
    left = Math.min(KALSHI_LIMIT.points, left + ((clock.now() - at) / 1000) * KALSHI_LIMIT.perSec);
    at = clock.now();
    if (left < kalshiCost(url)) { seen.refused += 1; throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfterMs: 1000 }); }
    left -= kalshiCost(url);
    await clock.sleep(50);
    return answer(url);
  };
  return { fetchJson, seen };
};
{
  const K = 'https://api.elections.kalshi.com/trade-api/v2';
  ok('a price history costs half a list call', kalshiCost(`${K}/series/A/markets/B/candlesticks?x=1`) === 50 && kalshiCost(`${K}/events?limit=200`) === 100);
  // 40 list calls: none refused, and close to the two a second allowed.
  const clock = ownClock(), srv = kalshiServer(clock, () => ({}));
  const client = createClient({ fetchJson: srv.fetchJson, now: clock.now, sleep: clock.sleep });
  await clock.run(Promise.all(Array.from({ length: 40 }, () => client.get(`${K}/events`))));
  const took = (clock.now() - NOW) / 1000;
  ok('forty list calls stay inside the allowance', srv.seen.refused === 0 && srv.seen.asked.length === 40 && took > 17 && took < 22);
  // The same calls at the old pace are refused.
  const clock2 = ownClock(), srv2 = kalshiServer(clock2, () => ({}));
  const old = createClient({ fetchJson: srv2.fetchJson, now: clock2.now, sleep: clock2.sleep, kalshiPace: null });
  await clock2.run(Promise.allSettled(Array.from({ length: 40 }, () => old.get(`${K}/events`))));
  ok('the old pace was refused', srv2.seen.refused >= 2);
  // Another reader on the same address has used the points up.
  const clock3 = ownClock(), srv3 = kalshiServer(clock3, () => ({}), { others: 600 });
  const c3 = createClient({ fetchJson: srv3.fetchJson, now: clock3.now, sleep: clock3.sleep });
  const got = await clock3.run(Promise.allSettled(Array.from({ length: 12 }, () => c3.get(`${K}/events`))));
  ok('a refused start slows down and every call is answered', srv3.seen.refused >= 1 && got.every((r) => r.status === 'fulfilled') && c3.stopped === null);
  const p = kalshiPacer({ now: () => NOW, sleep: async () => {} });
  p.refused(); const once = p.perSec; p.refused(); p.refused();
  ok('a refusal halves the pace, never under one list call a second', once === 100 && p.perSec === 100 && kalshiPacer({ perSec: 400, now: () => NOW }).perSec === 400);
}
{
  // A list build: the core series, then every tracked price, then the long
  // list, so a stop on time costs new contracts and never a price.
  const base = await updatePredictionState({ prior: null, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: fakeFetch, clientOptions: NO_WAIT });
  const kind = (url) => (/series_ticker=/.test(url) ? 'core' : /\/markets\?tickers=/.test(url) ? 'prices' : /\/series\?/.test(url) ? 'categories' : /\/events\?/.test(url) && /kalshi/.test(url) ? 'list' : null);
  const run = async (maxMs = null) => {
    const clock = ownClock(), srv = kalshiServer(clock, fakeFetch);
    const r = await clock.run(updatePredictionState({ prior: structuredClone(base.state), nowMs: NOW + 3600000, universe: UNIVERSE, chains: {}, fetchJson: srv.fetchJson, forceDiscover: true, maxMs, clientOptions: { now: clock.now, sleep: clock.sleep } }));
    const order = srv.seen.asked.map(kind).filter(Boolean);
    return { ...r, order: order.filter((k, i) => k !== order[i - 1]), refused: srv.seen.refused, open: Object.values(r.state.contracts).filter((c) => c.venue === 'kalshi' && c.status === 'open').length };
  };
  const all = await run();
  ok('tracked prices come before the long list', all.order.slice(0, 4).join() === 'core,prices,categories,list' && all.refused === 0);
  const cut = await run(1500);
  ok('a list build cut short still prices every tracked contract', cut.status.stopped === 'time limit' && cut.open > 0 && cut.status.venues.kalshi.fresh === cut.open);
  process.env.PREDICTION_KALSHI_FIXES = '0';
  const off = await run();
  delete process.env.PREDICTION_KALSHI_FIXES;
  ok('switched off, the old order is back', off.order[0] === 'categories' && off.order[1] === 'core');
  const same = (r) => JSON.stringify(Object.values(r.state.contracts).map((c) => [c.id, c.status, c.last?.p, c.theme]).sort());
  ok('both ways track the same contracts at the same prices', same(all) === same(off));
}

// ---- rate limits and refused history reads (2026-11-16 builds) -------------
{
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const K = 'https://api.elections.kalshi.com/trade-api/v2/markets';
  const tooFast = () => Object.assign(new Error('HTTP 429'), { status: 429, retryAfterMs: 5 });
  // One 429, then an answer: retried once after a pause, two calls counted.
  let n1 = 0;
  const c1 = createClient({ fetchJson: async () => { n1 += 1; if (n1 === 1) throw tooFast(); return { ok: 1 }; }, minGapMs: {} });
  const got = await c1.get(K);
  ok('a 429 is retried once and the answer is kept', got.ok === 1 && n1 === 2 && c1.calls === 2 && c1.rateLimited.kalshi === 1);
  // Always 429: each call tries twice, ends transient, and three in a row leave the venue alone.
  let n2 = 0;
  const c2 = createClient({ fetchJson: async () => { n2 += 1; throw tooFast(); }, minGapMs: {} });
  const errs = [];
  for (let i = 0; i < 5; i += 1) { try { await c2.get(K); } catch (e) { errs.push(e); } }
  ok('a second 429 is marked for a later bake, not a wrong request', errs[0].transient === true && errs[0].rateLimited === true);
  ok('three rate-limited calls in a row stop that venue for the bake', n2 === 6 && /kalshi rate limit/.test(c2.stopped) && errs[4].budget === true);
  // Pacing: Kalshi calls start at least the gap apart; Polymarket is not paced.
  const starts = [];
  const c3 = createClient({ fetchJson: async () => { starts.push(Date.now()); return {}; }, minGapMs: { kalshi: 40 } });
  await Promise.all([1, 2, 3].map(() => c3.get(K)));
  ok('calls to Kalshi start at least the gap apart', starts.length === 3 && starts[2] - starts[0] >= 75);
  // The default fetch keeps a short reason from a JSON error body and the Retry-After header.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: "invalid filters: 'startTs' and 'endTs' interval is too long" }), headers: { get: (h) => (h === 'retry-after' ? '2' : null) } });
  try {
    let e5 = null;
    try { await createClient().get('https://data-api.polymarket.com/v2/prices-history?token_id=x'); } catch (e) { e5 = e; }
    ok('an error names the venue reason', e5?.status === 400 && /HTTP 400 \(invalid filters/.test(e5.message) && e5.retryAfterMs === 2000);
    globalThis.fetch = async () => ({ ok: false, status: 403, text: async () => '<!DOCTYPE html><html>blocked</html>', headers: { get: () => null } });
    try { await createClient().get('https://data-api.polymarket.com/x'); } catch (e) { e5 = e; }
    ok('an HTML error page adds nothing to the message', e5?.message === 'HTTP 403');
  } finally { globalThis.fetch = realFetch; }
  await sleep(1);
  // Polymarket's price history (the Data API since the CLOB's was retired on
  // 2026-12-11): one whole-life read, then 15-day pieces of 30-minute prices.
  const dayS = 86400;
  const nowS = Math.floor(NOW / 1000);
  const T0 = Date.parse('2026-11-12T20:30:00Z') / 1000; // 15:30 ET, a bucket's start
  const poly = (id, extra) => ({ id: `P:${id}`, venue: 'polymarket', marketId: String(id), tokenId: `tok${id}`, status: 'open', theme: 'macro', title: 'Q', addedAt: new Date(NOW - 2 * DAY).toISOString(), last: { p: 0.5 }, ...extra });
  const prior = {
    version: 1, discoveredDate: etDate(NOW), candidates: [], venues: {}, consensus: { events: {}, settledCheck: {} },
    contracts: {
      'P:1': poly(1, { openTime: new Date(NOW - 200 * DAY).toISOString() }),
      'P:2': poly(2, { addedAt: new Date(NOW - 9 * DAY).toISOString(), openTime: new Date(NOW - 20 * DAY).toISOString(), backfill: { done: true, errors: 1, lastError: 'HTTP 410 (CLOB price history has been retired)' } }),
      'P:3': poly(3, { openTime: new Date(NOW - 5 * DAY).toISOString() }),
    },
  };
  const urls = [];
  const point = (t, price, resolution_seconds = 1800) => ({ timestamp: t, price, resolution_seconds });
  const fetch6 = async (url) => {
    urls.push(url);
    const u = new URL(url), q = u.searchParams;
    if (u.pathname === '/v2/prices-history') {
      if (q.get('token_id') === 'tok3') throw Object.assign(new Error('HTTP 400'), { status: 400 });
      if (q.get('interval') === 'max') {
        // Two pages, oldest first.
        if (!q.get('cursor')) return { data: [point(nowS - 400 * dayS, 0.1, 43200)], pagination: { has_more: true, next_cursor: 'c 2' } };
        return { data: [point(nowS - 150 * dayS, 0.3, 43200)], pagination: { has_more: false, next_cursor: null } };
      }
      const start = Number(q.get('start')), end = Number(q.get('end'));
      const rows = [point(T0 - 3 * dayS, 0.41), point(T0, 0.45), point(T0 + 1800, 0.6), point(T0 + 4000, 1, 0)].filter((r) => r.timestamp >= start && r.timestamp < end);
      return { data: rows, pagination: { has_more: false, next_cursor: null } };
    }
    if (/gamma-api/.test(url)) return [];
    return { events: [], markets: [], series: [] };
  };
  const r6 = await updatePredictionState({ prior, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: fetch6, clientOptions: NO_WAIT });
  const hist = urls.filter((u) => /prices-history/.test(u)).map((u) => new URL(u));
  const ranges = hist.filter((u) => u.searchParams.has('start')).map((u) => Number(u.searchParams.get('end')) - Number(u.searchParams.get('start')));
  ok('Polymarket history is read from the Data API, never the retired CLOB path', hist.length > 0 && hist.every((u) => u.hostname === 'data-api.polymarket.com' && u.searchParams.has('token_id')) && !urls.some((u) => /clob\./.test(u)));
  ok('no history request is wider than 15 days', ranges.length >= 6 && Math.max(...ranges) <= 15 * dayS);
  const c6 = r6.state.contracts['P:1'];
  ok('an older market gets one whole-life read, page by page', hist.filter((u) => u.searchParams.get('token_id') === 'tok1' && u.searchParams.get('interval') === 'max').length === 2 && hist.some((u) => u.searchParams.get('cursor') === 'c 2') && c6.backfill?.done === true && !c6.backfill.partial);
  ok('the whole-life read keeps only the last year, as chart values', dailyAt(c6, etDate((nowS - 150 * dayS + 43200) * 1000 - 1000))?.p === 0.3 && dailyAt(c6, etDate((nowS - 150 * dayS + 43200) * 1000 - 1000)).q === 0 && !dailyAt(c6, etDate((nowS - 400 * dayS) * 1000)));
  ok('the 15:30 bucket is the 16:00 ET close; the bucket after it is not', dailyAt(c6, '2026-11-12')?.p === 0.45 && dailyAt(c6, '2026-11-12').q === 1);
  ok('a quiet market keeps its last price until the next trade', dailyAt(c6, '2026-11-10')?.p === 0.41 && dailyAt(c6, '2026-11-11')?.p === 0.41);
  ok('the payout a settled market ends with is not a price', !hourlySeries(c6).some(([, p]) => p === 1) && dailySeries(c6).every(([, p]) => p < 1));
  const c7 = r6.state.contracts['P:2'];
  ok('a fill that ended on the retired path is read again', hist.some((u) => u.searchParams.get('token_id') === 'tok2') && c7.backfill?.v2 === true && c7.backfill.done === true && !c7.backfill.lastError && dailyAt(c7, '2026-11-12')?.p === 0.45);
  const c8 = r6.state.contracts['P:3'];
  ok('a refused read is marked, and asked once more at most (the week top-up)', c8.backfill?.done === true && c8.backfill.partial === true && c8.topUpDate === etDate(NOW) && hist.filter((u) => u.searchParams.get('token_id') === 'tok3').length === 2);
  // A quiet market's missed closes: the stored close stands until the next trade.
  const gap = { ...poly(4), backfill: { done: true }, d0: '2026-11-05', dv: [0.35], dq: '1' };
  const r7 = await updatePredictionState({ prior: { ...prior, contracts: { 'P:4': gap } }, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: fetch6, clientOptions: NO_WAIT });
  const c9 = r7.state.contracts['P:4'];
  ok('missed closes are filled from the last week', dailyAt(c9, '2026-11-08')?.p === 0.35 && dailyAt(c9, '2026-11-11')?.p === 0.41 && dailyAt(c9, '2026-11-12')?.p === 0.45 && c9.topUpDate === etDate(NOW));
}

// ---- Kalshi discovery: core series first, a cut-short listing read again ----
{
  // The listing's second page is refused: discovery is tried again next build.
  const cutShort = (url) => {
    const u = new URL(url);
    if (u.hostname.includes('kalshi') && u.pathname.endsWith('/events') && u.searchParams.get('status') === 'open' && !u.searchParams.get('series_ticker')) {
      callLog.push(url);
      if (u.searchParams.get('cursor')) return Promise.reject(Object.assign(new Error('HTTP 400'), { status: 400 }));
      return Promise.resolve({ events: kalshiEvents, cursor: 'page2' });
    }
    return fakeFetch(url);
  };
  const before = callLog.length;
  const d1 = await updatePredictionState({ prior: null, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: cutShort, clientOptions: NO_WAIT });
  const calls = callLog.slice(before);
  const coreAt = calls.findIndex((u) => /series_ticker=KXFEDDECISION&status=open/.test(u));
  const listAt = calls.findIndex((u) => /\/events\?status=open/.test(u));
  ok('the core Kalshi series are read before the broad listing', coreAt >= 0 && listAt > coreAt);
  const fedIds = Object.keys(d1.state.contracts).filter((id) => id.startsWith('K:KXFEDDECISION-26DEC'));
  ok('an event found by both reads is kept once', fedIds.length === new Set(fedIds).size && fedIds.length >= 2);
  ok('a Kalshi listing cut short is not marked as read for the day', d1.state.discoveredDate !== etDate(NOW) && d1.state.discoveryTries?.n === 1);
  let dn = d1;
  const tryDates = [];
  for (let i = 1; i < 6; i += 1) {
    dn = await updatePredictionState({ prior: dn.state, nowMs: NOW + i * 600000, universe: UNIVERSE, chains: {}, fetchJson: cutShort, clientOptions: NO_WAIT });
    tryDates.push(dn.state.discoveredDate);
  }
  ok('after six tries in a day the cut-short listing stands', tryDates.slice(0, 4).every((d) => d !== etDate(NOW)) && tryDates[4] === etDate(NOW) && !dn.state.discoveryTries && !dn.state.kalshiListing);
  const full = await updatePredictionState({ prior: null, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: fakeFetch, clientOptions: NO_WAIT });
  ok('a complete listing is read once a day', full.state.discoveredDate === etDate(NOW) && !full.state.discoveryTries);
  // Source health sees refused reads and a list cut short (2026-12-22).
  ok('a cut-short list and its refused page are counted for source health', d1.status.venues.kalshi.cutShort === true && d1.status.venues.kalshi.errors >= 1);
  ok('a complete list is not flagged', !full.status.venues.kalshi.cutShort && full.status.venues.kalshi.errors === 0);
  const pubCut = buildPredictionPublic(d1.state, d1.status, { nowMs: NOW });
  ok('the public venue block carries the count and the flag', pubCut.venues.kalshi.cutShort === true && pubCut.venues.kalshi.errors >= 1 && /^kalshi: /.test(pubCut.venues.kalshi.firstError || ''));
  // A listing longer than the page cap goes on from its cursor next build
  // (same min_close_ts), and the day is read once the list ends.
  const longLog = [];
  const longList = (url) => {
    const u = new URL(url);
    if (u.hostname.includes('kalshi') && u.pathname.endsWith('/events') && u.searchParams.get('status') === 'open' && !u.searchParams.get('series_ticker')) {
      longLog.push(u);
      const at = Number((u.searchParams.get('cursor') || 'c0').slice(1));
      const next = at + 1;
      return Promise.resolve({ events: at === 0 ? kalshiEvents : [], cursor: next < 45 ? `c${next}` : '' });
    }
    return fakeFetch(url);
  };
  const r1 = await updatePredictionState({ prior: null, nowMs: NOW, universe: UNIVERSE, chains: {}, fetchJson: longList, clientOptions: NO_WAIT });
  const firstMin = longLog[0].searchParams.get('min_close_ts');
  ok('a listing past the page cap keeps its cursor for the next build', r1.state.kalshiListing?.cursor === 'c30' && r1.state.kalshiListing.pages === 30 && r1.state.discoveredDate !== etDate(NOW));
  const seen1 = longLog.length;
  const r2 = await updatePredictionState({ prior: r1.state, nowMs: NOW + 3600000, universe: UNIVERSE, chains: {}, fetchJson: longList, clientOptions: NO_WAIT });
  const resumed = longLog[seen1];
  ok('the next build goes on from that cursor with the same min_close_ts', resumed.searchParams.get('cursor') === 'c30' && resumed.searchParams.get('min_close_ts') === firstMin && longLog.length - seen1 === 15);
  ok('the day is read once the list ends', r2.state.discoveredDate === etDate(NOW) && !r2.state.kalshiListing && !r2.state.discoveryTries);
  ok('contracts found in the first part are kept', Object.keys(r2.state.contracts).some((id) => id.startsWith('K:KXFEDDECISION-')));
  // A stored cursor from another day is not used.
  const stale = JSON.parse(JSON.stringify(r1.state));
  stale.kalshiListing.date = '2000-01-01';
  const seen2 = longLog.length;
  await updatePredictionState({ prior: stale, nowMs: NOW + 3600000, universe: UNIVERSE, chains: {}, fetchJson: longList, clientOptions: NO_WAIT });
  ok('a cursor from another day is ignored', !longLog[seen2].searchParams.get('cursor'));
  // A cursor Kalshi refuses: start from the top in the same build.
  const refuseLog = [];
  const refuse = (url) => {
    const u = new URL(url);
    if (u.hostname.includes('kalshi') && u.pathname.endsWith('/events') && u.searchParams.get('status') === 'open' && !u.searchParams.get('series_ticker')) {
      refuseLog.push(u);
      if (u.searchParams.get('cursor') === 'c30') return Promise.reject(Object.assign(new Error('HTTP 400'), { status: 400 }));
    }
    return longList(url);
  };
  const r3 = await updatePredictionState({ prior: r1.state, nowMs: NOW + 3600000, universe: UNIVERSE, chains: {}, fetchJson: refuse, clientOptions: NO_WAIT });
  ok('a refused stored cursor reads the list from the top in the same build', refuseLog.length === 31 && !refuseLog[1].searchParams.get('cursor') && r3.state.kalshiListing?.cursor === 'c30' && r3.state.kalshiListing.pages === 30);
  // The Fed decision is kept even when the Fed topic list is full.
  const busy = {};
  for (let i = 0; i < 12; i += 1) busy[`P:f${i}`] = { id: `P:f${i}`, venue: 'polymarket', theme: 'fed', status: 'open' };
  const sel = selectContracts(busy, [kalshiCandidates(kalshiEvents[0])], { universe: new Set(UNIVERSE), nowMs: NOW });
  ok('the Kalshi Fed decision is kept past a full Fed topic list', sel.added.some((id) => id.startsWith('K:KXFEDDECISION-')));
}

// ---- every line of a company or economy question (2026-11-29) -------------
{
  const pm = (id, label, p, vol) => ({ id, question: `Will Jensen Huang rejoin NVIDIA by ${label}?`, groupItemTitle: label, outcomes: '["Yes","No"]', outcomePrices: JSON.stringify([String(p), String(1 - p)]), clobTokenIds: JSON.stringify([`tok${id}`, 'x']), bestBid: p - 0.01, bestAsk: p + 0.01, volumeNum: vol, volume24hr: vol / 10, endDate: iso(NOW + 400 * DAY), active: true, closed: false });
  const ladderEv = { id: 7001, slug: 'jensen-huang-rejoins-nvidia-by', title: 'Jensen Huang rejoins NVIDIA by...?', volume: 12e6, tags: [{ slug: 'business' }], markets: [
    pm(7101, 'November 30, 2026', 0.07, 5.8e6), pm(7102, 'December 31, 2026', 0.14, 5.6e6), pm(7103, 'March 31, 2027', 0.22, 190000), pm(7104, 'December 31, 2027', 0.31, 770000), pm(7105, 'December 31, 2028', 0.005, 60000),
  ] };
  const cands = polyCandidates(ladderEv);
  ok('a deadline list reads as a ladder', cands[0].kind === 'ladder');
  const uni = new Set(UNIVERSE);
  const c1 = {};
  const sel1 = selectContracts(c1, [polyCandidates(ladderEv)], { universe: uni, nowMs: NOW });
  ok('a company deadline ladder keeps every line priced 1% or more', ['P:7101', 'P:7102', 'P:7103', 'P:7104'].every((id) => sel1.added.includes(id)) && !sel1.added.includes('P:7105'));
  ok('the lead line has no rung mark and the others do', !c1['P:7104'].rung && c1['P:7101'].rung && c1['P:7102'].rung);
  // The lines ride in the pool, not the company topic list.
  const full = {};
  for (let i = 0; i < 29; i += 1) full[`P:c${i}`] = { id: `P:c${i}`, venue: 'polymarket', theme: 'company', status: 'open' };
  const sel2 = selectContracts(full, [polyCandidates(ladderEv)], { universe: uni, nowMs: NOW });
  ok('the lines of one question take one topic slot', sel2.added.length === 4 && Object.values(full).filter((c) => c.theme === 'company' && !c.rung).length === 30);
  // A ladder tracked the old way (one line) gains its other lines at the next discovery.
  const oneLine = () => ({ 'P:7104': { id: 'P:7104', venue: 'polymarket', theme: 'company', status: 'open', eventId: '7001', eventSlug: 'jensen-huang-rejoins-nvidia-by' } });
  const old = oneLine();
  const sel3 = selectContracts(old, [polyCandidates(ladderEv)], { universe: uni, nowMs: NOW });
  ok('a ladder tracked by one line gains the cheap near-dated line', sel3.added.includes('P:7101') && sel3.added.length === 3);
  // The pool has a ceiling.
  const pooled = oneLine();
  for (let i = 0; i < 80; i += 1) pooled[`P:r${i}`] = { id: `P:r${i}`, venue: 'polymarket', theme: 'macro', status: 'open', rung: true };
  const sel4 = selectContracts(pooled, [polyCandidates(ladderEv)], { universe: uni, nowMs: NOW });
  ok('no line is added once the pool is full', sel4.added.length === 0 && sel4.candidates.some((r) => r.why === 'line pool full'));
  // Crypto price ladders keep one line (checked on the full bake above too).
  const btc = { id: 7201, slug: 'btc-above', title: 'Bitcoin above ___ on Dec 31?', volume: 5e6, tags: [{ slug: 'crypto' }], markets: [
    { ...pm(7211, '100,000', 0.7, 900000), question: 'Will Bitcoin be above $100,000 on Dec 31?' },
    { ...pm(7212, '120,000', 0.45, 900000), question: 'Will Bitcoin be above $120,000 on Dec 31?' },
    { ...pm(7213, '150,000', 0.1, 900000), question: 'Will Bitcoin be above $150,000 on Dec 31?' },
  ] };
  const sel5 = selectContracts({}, [polyCandidates(btc)], { universe: uni, nowMs: NOW });
  ok('a crypto price ladder still keeps one line', sel5.added.length === 1 && sel5.added[0] === 'P:7212');
}

// The extra lines stay out of the shadow log, a stock's list and duplicate alerts.
{
  const d0 = new Date(NOW).toISOString();
  const mk = (id, p, ev, rung, prevP, kind = 'ladder') => ({ id, venue: 'polymarket', theme: 'company', status: 'open', kind, eventId: ev, title: `Line ${id}`, last: { p, at: d0 }, links: [{ sym: 'NVDA', sign: 0, rule: 'company' }], ...(rung ? { rung: true } : {}), hv: [prevP], h0: Math.floor((NOW - 3600000 * 26) / 3600000) * 3600, volume: 1e6, volume24h: 1e5 });
  const st = { contracts: { 'P:a': mk('P:a', 0.31, 'e1', false, 0.31), 'P:b': mk('P:b', 0.07, 'e1', true, 0.14), 'P:c': mk('P:c', 0.12, 'e1', true, 0.2) } };
  const sh = predictionShadow(st, { universe: ['NVDA'], nowMs: NOW });
  ok('a question with three lines counts once in the shadow log', sh.rows.NVDA.pmn === 1);
  const pub = buildPredictionPublic(st, null, { nowMs: NOW });
  ok('a stock lists one line per question', pub.bySymbol.NVDA.length === 1 && pub.bySymbol.NVDA[0].id === 'P:a');
  ok('the extra lines are marked on the page file', pub.themes.find((t) => t.id === 'company').contracts.filter((c) => c.rung).length === 2);
  const own = buildPredictionOwner(st, analyzePrediction(st, { nowMs: NOW }), { nowMs: NOW, openTrades: [{ id: 'T1', symbol: 'NVDA', side: 'call' }], universe: ['NVDA'] });
  ok('one alert per trade and question, the line that moved most', own.alerts.length === 1 && own.alerts[0].id === 'P:c' && !('_m' in own.alerts[0]));
  // A multi-outcome event keeps one alert per outcome (they can read opposite ways).
  const st2 = { contracts: { 'P:x': mk('P:x', 0.5, 'e2', false, 0.4, 'outcomes'), 'P:y': mk('P:y', 0.3, 'e2', false, 0.4, 'outcomes') } };
  const own2 = buildPredictionOwner(st2, analyzePrediction(st2, { nowMs: NOW }), { nowMs: NOW, openTrades: [{ id: 'T1', symbol: 'NVDA', side: 'call' }], universe: ['NVDA'] });
  ok('a multi-outcome event keeps an alert per outcome', own2.alerts.length === 2);
  // The run-up watch lists a question once per stock.
  const ru = own.runUp.filter((r) => r.sym === 'NVDA');
  ok('the run-up watch lists one line per question and stock', ru.length <= 1);
}

// Extra lines never use topic slots at a later discovery, and a settled lead is replaced.
{
  const mkEv = (id, title, mkts) => ({ id, slug: `ev-${id}`, title, volume: 12e6, tags: [{ slug: 'business' }], markets: mkts });
  const pm = (id, q, label, p, vol) => ({ id, question: q, groupItemTitle: label, outcomes: '["Yes","No"]', outcomePrices: JSON.stringify([String(p), String(1 - p)]), clobTokenIds: JSON.stringify([`tok${id}`, 'x']), bestBid: p - 0.01, bestAsk: p + 0.01, volumeNum: vol, volume24hr: vol / 10, endDate: iso(NOW + 400 * DAY), active: true, closed: false });
  const lad = mkEv(7301, 'Jensen Huang rejoins NVIDIA by...?', [7311, 7312, 7313, 7314].map((id, i) => pm(id, `Will Jensen Huang rejoin NVIDIA by ${2027 + i}?`, String(2027 + i), 0.1 + 0.15 * i, 2e6)));
  const uni = new Set(UNIVERSE);
  const st = {};
  for (let i = 0; i < 28; i += 1) st[`P:c${i}`] = { id: `P:c${i}`, venue: 'polymarket', theme: 'company', status: 'open' };
  selectContracts(st, [polyCandidates(lad)], { universe: uni, nowMs: NOW });
  ok('a four-line question took one company slot', Object.values(st).filter((c) => c.theme === 'company' && !c.rung).length === 29);
  const other = mkEv(7401, 'NVIDIA buys a chip startup?', [pm(7411, 'Will NVIDIA announce an acquisition of a chip startup?', 'Yes', 0.4, 2e6)]);
  const next = selectContracts(st, [polyCandidates(other)], { universe: uni, nowMs: NOW });
  ok('the next day a new company question still fits (lines use no topic slot)', next.added.includes('P:7411'));
  // The lead settles: the next discovery names a new lead (no rung mark).
  const lead = Object.values(st).find((c) => String(c.id).startsWith('P:731') && !c.rung);
  lead.status = 'settled';
  const more = mkEv(7301, lad.title, lad.markets.concat([pm(7315, 'Will Jensen Huang rejoin NVIDIA by 2031?', '2031', 0.5, 2e6)]));
  const st3 = Object.fromEntries(Object.entries(st).filter(([k]) => !k.startsWith('P:c')));
  selectContracts(st3, [polyCandidates(more)], { universe: uni, nowMs: NOW });
  ok('a settled lead is replaced by a new lead line', st3['P:7315'] && !st3['P:7315'].rung);
}

// ---- small-sample p-values --------------------------------------------------
{
  const near = (a, b, tol = 0.0006) => Math.abs(a - b) <= tol;
  ok('a correlation of 0.6 over 10 pairs reads p 0.067, not the normal tail 0.034', near(corrP(0.6, 10), 0.0667));
  ok('the t tail matches the table (2.228 on 10 df is 0.05)', near(tTwoSidedP(2.228, 10), 0.05));
  ok('with many pairs it meets the normal tail', near(tTwoSidedP(1.96, 1e6), 0.05));
  ok('no correlation reads p 1, and under four pairs reads none', near(corrP(0, 20), 1) && corrP(0.9, 3) === null);
}

// ---- audit 2026-11-16: gossip contracts, next-meeting Fed read -------------
{
  ok('a CEO affairs bet is dropped', classifyTheme({ text: 'Will 3 Jensen Huang affairs be reported by December 31?' }) === null);
  ok('a tracked affairs bet is flagged for removal', isExcludedContract({ title: 'Fourth Jensen Huang affair reported by December 31?', eventTitle: 'Jensen Huang affairs' }));
  ok('foreign affairs is not gossip', !isExcludedContract({ title: 'Will the Minister of Foreign Affairs of Japan resign in 2026?' }));
  // A search-ranking bet only names Google; it was linked to GOOGL (2026-11-20 audit).
  ok('a search-ranking bet is flagged for removal', isExcludedContract({ title: 'Will Lindsay Clancy be the #1 searched person on Google this year?' }));
  ok('a company bet that names Google stays', !isExcludedContract({ title: 'Will Google be fined by the EU in 2026?' }));
  const NOW2 = Date.parse('2026-11-16T21:00:00Z');
  const pm = (id, title, p, slug, close) => ({ id, venue: 'polymarket', theme: 'fed', status: 'open', title, eventSlug: slug, closeTime: close, last: { p } });
  const open = [
    pm('P:1', 'Will the Fed increase interest rates by 50+ bps after the December 2026 meeting?', 0.047, 'fed-dec', '2026-12-09T19:00:00Z'),
    pm('P:2', 'Will there be no change in Fed interest rates after the December 2026 meeting?', 0.031, 'fed-dec', '2026-12-09T19:00:00Z'),
    pm('P:3', 'Will the Fed increase interest rates by 25 bps after the December 2026 meeting?', 0.915, 'fed-dec', '2026-12-09T19:00:00Z'),
    pm('P:4', 'Will the Fed increase interest rates by 25 bps after the January 2027 meeting?', 0.625, 'fed-jan', '2027-01-28T19:00:00Z'),
    pm('P:5', 'Will the Fed Pause-Hike-Hike in the next three decisions (Oct-Dec-Jan)?', 0.63, 'fed-path', '2026-12-01T19:00:00Z'),
    pm('P:6', 'Will the Bank of Canada make no change to the target for the overnight rate at the December interest rate announcement?', 0.6, 'boc', '2026-12-08T19:00:00Z'),
  ];
  const f = fedNextDecision(open, NOW2);
  ok('Polymarket gives the next Fed meeting when Kalshi has none', f && f.venue === 'polymarket' && f.meeting === 'December 2026');
  ok('next-meeting hike sums the 25 and 50+ contracts', f && Math.abs(f.hike - 96.2) < 0.05 && Math.abs(f.hold - 3.1) < 0.05 && f.cut === 0);
  const kx = [{ id: 'K:KXFEDDECISION-26DEC-H25', venue: 'kalshi', theme: 'fed', status: 'open', series: 'KXFEDDECISION', eventTicker: 'KXFEDDECISION-26DEC', outcome: 'Hike 25bps', title: 'Fed decision', closeTime: '2026-12-09T19:00:00Z', last: { p: 0.9 } },
    { id: 'K:KXFEDDECISION-26DEC-C25', venue: 'kalshi', theme: 'fed', status: 'open', series: 'KXFEDDECISION', eventTicker: 'KXFEDDECISION-26DEC', outcome: 'Cut 25bps', title: 'Fed decision', closeTime: '2026-12-09T19:00:00Z', last: { p: 0.02 } }];
  const fk = fedNextDecision([...open, ...kx], NOW2);
  ok('Kalshi wins when its ladder is tracked', fk && fk.venue === 'kalshi' && fk.hike === 90 && fk.cut === 2);
  ok('no Fed contracts reads null', fedNextDecision([], NOW2) === null);
  // audit 2026-11-22: last trades summing past 100% are scaled back; the
  // Kalshi event title's trailing "?" leaves the meeting label.
  const kOver = [
    { id: 'K:A', venue: 'kalshi', theme: 'fed', series: 'KXFEDDECISION', eventTicker: 'KXFEDDECISION-26DEC', eventTitle: 'Fed decision in Dec 2026?', outcome: 'Hike 25bps', closeTime: '2026-12-09T19:00:00Z', last: { p: 0.91 } },
    { id: 'K:B', venue: 'kalshi', theme: 'fed', series: 'KXFEDDECISION', eventTicker: 'KXFEDDECISION-26DEC', eventTitle: 'Fed decision in Dec 2026?', outcome: 'Hold', closeTime: '2026-12-09T19:00:00Z', last: { p: 0.10 } },
  ];
  const fo = fedNextDecision(kOver, NOW2);
  ok('Fed odds over 100% are scaled to 100', fo && Math.abs(fo.hike + fo.hold + fo.cut - 100) < 0.2 && fo.hike > 89 && fo.hike < 91);
  ok('Fed meeting label drops the question mark', fo && fo.meeting === 'Dec 2026');
}

// audit 2026-12-04: a release that closed today and is not settled yet is
// read again at the next bake (the event desk's reaction idea needs it the
// same day); a settled one is not read again until tomorrow.
{
  const at = Date.parse('2026-12-10T15:00:00Z'); // 10:00 ET
  const st = { consensus: { events: { 'KXCPI-26NOV': { series: 'KXCPI', kind: 'macro', closeTime: '2026-12-10T13:29:00Z', snaps: [] } }, settledCheck: {} } };
  let settled = false, calls = 0;
  const client = { left: () => 100, noteError() {}, kalshi: async (path) => { calls += 1; return { events: settled && /KXCPI&/.test(path) ? [{ event_ticker: 'KXCPI-26NOV', title: 'CPI', markets: [{ close_time: '2026-12-10T13:29:00Z', expiration_value: '0.4', result: 'yes' }] }] : [] }; } };
  await settleConsensus(st, client, { nowMs: at });
  ok('an unsettled release closed today is read again later', st.consensus.settledCheck.KXCPI == null && st.consensus.settledCheck.KXPAYROLLS === '2026-12-10');
  const first = calls; settled = true;
  await settleConsensus(st, client, { nowMs: at + 3.5 * 3600000 });
  ok('the next bake reads only the waiting series and gets the actual', calls === first + 1 && st.consensus.events['KXCPI-26NOV'].actual === 0.4 && st.consensus.settledCheck.KXCPI === '2026-12-10');
}

// 2026-12-23: CPI and unemployment come out in tenths, so "above 0.3" pays from
// 0.4 and its price speaks for 0.35. Read at 0.3 the guess was half a step low.
{
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  ok('a level on a publishable number splits half a step from it', near(splitLevel(0.3, 'greater', 0.1), 0.35) && near(splitLevel(0.3, 'greater_or_equal', 0.1), 0.25) && near(splitLevel(0.3, 'less', 0.1), 0.25) && near(splitLevel(0.3, 'less_or_equal', 0.1), 0.35));
  ok('Kalshi levels such as 4.099999 and 0.2999 count as on the number, and negatives work', near(splitLevel(4.099999, 'greater', 0.1), 4.15) && near(splitLevel(-0.1, 'greater', 0.1), -0.05) && near(splitLevel(0, 'greater', 0.1), 0.05));
  ok('a level already between two numbers stays, and so does any level without a step', near(splitLevel(4.25, 'greater', 0.1), 4.25) && near(splitLevel(4.25, 'less', 0.1), 4.25) && splitLevel(143, 'greater') === 143 && splitLevel(null, 'greater', 0.1) === null);
  ok('only CPI, core CPI and unemployment have a step', ['KXCPI', 'KXCPICOREYOY', 'KXU3'].every((s) => printStepOf(s) === 0.1) && ['KXPAYROLLS', 'KXJOBLESSCLAIMS', 'KXINX', 'KXFEDDECISION', undefined].every((s) => printStepOf(s) === 0));

  const lad = [{ floor: 0.2, strikeType: 'greater', prob: 0.9 }, { floor: 0.3, strikeType: 'greater', prob: 0.5 }, { floor: 0.4, strikeType: 'greater', prob: 0.1 }];
  const read = ladderRead(lad, 0.1);
  ok('the stepped read moves the guess and its range up half a step', near(read.median, 0.35) && near(read.lo, 0.25) && near(read.hi, 0.45) && near(read.shift, 0.05) && ladderRead(lad).shift === undefined);
  const flat = [0.1, 0.2, 0.3, 0.4].map((f) => ({ floor: f, cap: null, strikeType: 'greater', prob: 0.3 }));
  ok('a ladder with no 50% crossing moves by the same half step', ladderRead(flat).median != null && near(ladderRead(flat, 0.1).median - ladderRead(flat).median, 0.05));

  const yes = (f) => ({ strike_type: 'greater', floor_strike: f, result: 'yes' }), no = (f) => ({ strike_type: 'greater', floor_strike: f, result: 'no' });
  ok('a settled ladder gives the published number', actualFromSettled([yes(0.3), no(0.4)], { series: 'KXCPI' }) === 0.4 && actualFromSettled([yes(0.3)], { series: 'KXCPI' }) === 0.4 && actualFromSettled([no(0.1)], { series: 'KXCPI' }) === 0.1);
  ok('a result Kalshi wrote as "Above 2.3%" is read from the ladder: 2.4', actualFromSettled([{ ...yes(2.3), expiration_value: 'Above 2.3%' }, { ...no(2.4), expiration_value: 'Above 2.3%' }], { series: 'KXCPICOREYOY' }) === 2.4);
  ok('payrolls keep the middle of the gap', actualFromSettled([{ strike_type: 'greater', floor_strike: 100000, result: 'yes' }, { strike_type: 'greater', floor_strike: 125000, result: 'no' }], { series: 'KXPAYROLLS', scale: 1000 }) === 112.5);

  // Stored guesses: one with no shift was read the old way and is corrected
  // where it is read, once; one with a shift is taken as it is.
  const old = expectedFromSnaps({ series: 'KXCPI', closeTime: iso(NOW), snaps: [[NOW - 7200000, 0.29, 0.2, 0.4]] });
  ok('an old stored guess is corrected when it is read', near(old.value, 0.34) && near(old.lo, 0.25) && near(old.hi, 0.45) && near(old.shift, 0.05));
  const fresh = expectedFromSnaps({ series: 'KXCPI', closeTime: iso(NOW), snaps: [[NOW - 7200000, 0.34, 0.25, null, 0.05]] });
  ok('a new stored guess is not moved twice', fresh.value === 0.34 && fresh.lo === 0.25 && fresh.hi === null);
  const pay = expectedFromSnaps({ series: 'KXPAYROLLS', closeTime: iso(NOW), snaps: [[NOW - 7200000, 120, 60, 180]] });
  ok('a payrolls guess is not moved', pay.value === 120 && pay.shift === 0);

  const day = (d) => `${d}T13:30:00Z`;
  const st = { consensus: { events: {
    A: { series: 'KXCPI', kind: 'macro', closeTime: day('2026-09-11'), expected: 0.29, expectedLo: 0.2, expectedHi: 0.38, actual: 0.4, snaps: [] },
    B: { series: 'KXCPI', kind: 'macro', closeTime: day('2026-08-12'), expected: 0.25, expectedLo: 0.16, expectedHi: 0.34, expectedShift: 0.05, actual: 0.2, snaps: [] },
    C: { series: 'KXCPI', kind: 'macro', closeTime: day('2026-07-14'), expected: 0.25, actual: 0.25, snaps: [] },
    P: { series: 'KXPAYROLLS', kind: 'macro', closeTime: day('2026-09-04'), expected: 120, actual: 143, snaps: [] },
    F: { series: 'KXFEDDECISION', kind: 'fed', closeTime: day('2026-09-16'), actual: 0, snaps: [[Date.parse(day('2026-09-15')), 0.4]] },
  } } };
  const rows = Object.fromEntries(consensusRows(st).map((x) => [x.event, x]));
  ok('the September CPI guess reads 0.34, with the old 0.29 beside it', near(rows.A.expected, 0.34) && near(rows.A.surprise, 0.06) && near(rows.A.hi, 0.43) && near(rows.A.old.expected, 0.29) && near(rows.A.old.surprise, 0.11) && Number.isFinite(rows.A.old.z));
  ok('a guess stored the new way stays, and its old reading is half a step under', near(rows.B.expected, 0.25) && near(rows.B.old.expected, 0.2) && near(rows.B.surprise, -0.05));
  ok('a stored result between two publishable numbers becomes the published one', rows.C.actual === 0.3 && near(rows.C.surprise, 0));
  ok('payrolls and the Fed have no second reading', rows.P.expected === 120 && !rows.P.old && !rows.F.old && rows.F.z === -1.6);
  const chk = readingCheck(Object.values(rows));
  ok('the Owner check compares both readings on the stepped releases only', chk.n === 3 && near(chk.now.avgMiss, 0.0033) && near(chk.old.avgMiss, 0.0533) && chk.now.insideN === 2 && chk.now.insidePct === 100 && chk.old.insidePct === 50);
  const pubRecent = consensusPublic(st, { rows: consensusRows(st), nowMs: NOW }).recent;
  ok('the public file carries the corrected guess and not the comparison', pubRecent.some((x) => near(x.expected, 0.34)) && pubRecent.every((x) => x.old === undefined));

  const snapState = { consensus: { events: {} } };
  snapshotConsensus(snapState, { nowMs: NOW, crowdKalshi: { series: { KXCPI: { ok: true, events: [{ eventTicker: 'KXCPI-27JAN', closeTime: iso(NOW + 5 * DAY), markets: lad.map((m) => ({ ...m, cap: null })) }] }, KXPAYROLLS: { ok: true, events: [{ eventTicker: 'KXPAYROLLS-27JAN', closeTime: iso(NOW + 5 * DAY), markets: [{ floor: 100, strikeType: 'greater', prob: 0.6 }, { floor: 125, strikeType: 'greater', prob: 0.4 }] }] } } } });
  const cpiSnap = snapState.consensus.events['KXCPI-27JAN'].snaps[0], paySnap = snapState.consensus.events['KXPAYROLLS-27JAN'].snaps[0];
  ok('each bake stores the corrected guess with its shift; payrolls store none', near(cpiSnap[1], 0.35) && near(cpiSnap[4], 0.05) && paySnap[1] === 112.5 && paySnap.length === 4);
}

// ---- Kalshi's archive sends dollars as text (2026-12-23) -------------------
{
  const near = (a, b) => Math.abs(a - b) < 5.1e-4;
  const arch = (bid, ask, px = null) => ({ yes_bid: { close: bid }, yes_ask: { close: ask }, price: { close: px } });
  ok('an archive candle is read as dollars, a bare number as cents', kalshiCandleProb(arch('0.5700', '0.6500', '0.6500')) === 0.61 && kalshiCandleProb(arch('0.9700', '1.0000')) === 0.985 && kalshiCandleProb(arch(57, 65)) === 0.61 && kalshiCandleProb(arch(null, null)) === null);

  // The February 2026 CPI ladder as Kalshi's archive sent it on 2026-12-23.
  const book = { '0.0': ['0.9700', '1.0000'], 0.1: ['0.9400', '0.9700'], 0.2: ['0.5700', '0.6500'], 0.3: ['0.1300', '0.1800'], 0.4: ['0.0000', '0.0300'], 0.5: ['0.0000', '0.0200'] };
  const close = '2026-03-11T12:29:00Z', at = Date.parse(close) / 1000 - 7200;
  const asked = [];
  const client = { left: () => 100, noteError: () => {}, kalshi: async (path) => {
    asked.push(path);
    if (!path.startsWith('/historical/')) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    const [bid, ask] = book[/-T(\d\.\d)\//.exec(path)[1]];
    return { candlesticks: [{ end_period_ts: at, ...arch(bid, ask) }] };
  } };
  const ev = (over) => ({ series: 'KXCPI', kind: 'macro', closeTime: close, actual: 0.3, snaps: [], strikes: Object.keys(book).map((l) => ({ t: `KXCPI-26FEB-T${l}`, f: Number(l), c: null, s: 'greater' })), ...over });
  const st = { consensus: { events: {
    BAD: ev({ expectedTried: true, expected: 0, expectedLo: null, expectedHi: null, expectedSource: 'history' }),
    NONE: ev({ expectedTried: true }),
    GOOD: ev({ expectedTried: true, expected: 0.21, expectedLo: 0.1, expectedHi: 0.33, expectedSource: 'history' }),
    LIVE: ev({ expectedTried: true, snaps: [[Date.parse(close) - 7200000, 0.22, null, null]] }),
  } } };
  await backfillConsensus(st, client, { maxCalls: 60 });
  const e = st.consensus.events;
  // 0.61 above 0.2 and 0.155 above 0.3: the middle sits at 0.224 on the ladder, 0.274 on the published step.
  ok('a guess read a hundred times too low is dropped and read again', near(e.BAD.expected, 0.2742) && near(e.BAD.expectedLo, 0.1659) && near(e.BAD.expectedHi, 0.3893) && e.BAD.historyRead === CONSENSUS_HISTORY_READ && near(e.NONE.expected, 0.2742));
  ok('a guess with a range, and one kept live, are left alone', e.GOOD.expected === 0.21 && e.GOOD.expectedShift === undefined && e.LIVE.expected === undefined);
  const before = asked.length;
  e.NONE.expectedLo = e.NONE.expectedHi = null;
  await backfillConsensus(st, client, { maxCalls: 60 });
  ok('each release is read again once only', before === 24 && asked.length === before);
}

console.log(`prediction-smoke: ${passed} checks passed`);
