// Event-aware Top Picks (lib/event-play.mjs + its build.mjs wiring): the
// trade-through rules, the caps, the frozen tag on enrollment, the one
// post-event review and the post-shock time limit. Offline, no network.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  EVENT_PLAY_LIMITS, macroEventPlay, earningsEventPlay, ownEarningsRecord, shockLaneState,
  eventPlayCounts, eventPlayCapHit, eventPlayCountAdd, eventResolved, eventPlayExit,
} from '../lib/event-play.mjs';
import { topPicksMarket } from '../lib/top-picks-market.mjs';
import { entryPolicyFixture } from './entry-policy-smoke.mjs';
import { buildTopPicks, buildMacroCalendarAhead, computeEntryTiming, computeIvCostContribution, computeMacroEventRisk, computeMacroRegime, etDateKey, selectStrategy, PICKS_SINGLES_DEFAULT } from './build.mjs';
import { PPI_RULE_VERSION, isPpiReport, nearestMacroEvent, ppiOldRead, ppiWaitOn } from '../lib/ppi-wait.mjs';
import { buildPicksRunRecord } from '../lib/picks-run-archive.mjs';
import { applyOwnerControlsRequest, activeControls } from '../lib/owner-controls.mjs';
import { MARKET_READ_VERSION } from '../lib/market-analysis.mjs';
import { compactClosedForArchive } from '../lib/track-record-fills.mjs';
import { renderAppJs } from './render/app-js.mjs';

let checks = 0;
const check = async (name, fn) => { await fn(); checks++; console.log('PASS ' + name); };
const now = new Date().toISOString(), ms = Date.parse(now);
const DAY = 86400000;

await check('macro: the tape must agree with the side', () => {
  const er = { active: true, label: 'FOMC decision', date: '2026-11-10', sessionsOut: 1 };
  assert.equal(macroEventPlay({ side: 'call', regime: 'neutral', eventRisk: er }).ok, true);
  assert.equal(macroEventPlay({ side: 'call', regime: 'risk-on', eventRisk: er }).ok, true);
  assert.equal(macroEventPlay({ side: 'call', regime: 'risk-off', eventRisk: er }).ok, false);
  assert.equal(macroEventPlay({ side: 'put', regime: 'neutral', eventRisk: er }).ok, false);
  assert.equal(macroEventPlay({ side: 'put', regime: 'severe', eventRisk: er }).ok, true);
  assert.equal(macroEventPlay({ side: 'call', regime: 'neutral', eventRisk: er }).releaseEtMin, 840);
  assert.equal(macroEventPlay({ side: 'call', regime: 'neutral', eventRisk: { ...er, label: 'CPI' } }).releaseEtMin, 510);
  assert.equal(macroEventPlay({ side: 'call', regime: 'neutral', eventRisk: { active: false } }), null);
});

const hx = (moves, pre10Pct = 0.01, longRun = null) => ({
  events: moves.map((m, i) => ({ date: `2025-${String(i + 1).padStart(2, '0')}-15`, movePct: m })),
  longRun, next: { date: '2026-11-10', session: 'PM', pre10Pct },
});
await check('earnings: own record, season and run-in vote; thin records wait', () => {
  const up = hx([0.04, 0.03, -0.01, 0.05, 0.02]);
  assert.equal(earningsEventPlay({ side: 'call', earningsHx: up, season: { n: 30, negativeShare: 0.3 } }).ok, true);
  // Season selling prints cancels a good own record.
  assert.equal(earningsEventPlay({ side: 'call', earningsHx: up, season: { n: 30, negativeShare: 0.76 } }).ok, false);
  // A thin season does not count either way; own record alone carries it.
  assert.equal(earningsEventPlay({ side: 'call', earningsHx: up, season: { n: 3, negativeShare: 0.9 } }).ok, true);
  // Crowded run-in on the trade's side costs a vote.
  const crowded = earningsEventPlay({ side: 'call', earningsHx: hx([0.04, 0.03, -0.01, 0.05, 0.02], 0.09), season: { n: 30, negativeShare: 0.5 } });
  assert.equal(crowded.votes.runIn, -1); assert.equal(crowded.ok, false);
  // Own record against the side always waits, whatever the season says.
  assert.equal(earningsEventPlay({ side: 'put', earningsHx: up, season: { n: 30, negativeShare: 0.9 } }).ok, false);
  assert.equal(earningsEventPlay({ side: 'call', earningsHx: hx([0.04, 0.03]), season: null }).ok, false);
  // The long-run count wins when it has at least twice the minimum prints.
  const lr = ownEarningsRecord(hx([0.04, 0.03, 0.02, 0.01], 0, { n: 40, up: 12 }));
  assert.equal(lr.source, 'long-run'); assert.equal(lr.upShare, 0.3);
});

await check('shock lane needs a risk-off tape, the index axis at -2 and both indexes below the 20-day', () => {
  const mr = (state, score) => ({ state, axes: { indexes: { score } } });
  const below = { spy: { aboveSma20: false }, qqq: { aboveSma20: false } };
  assert.equal(shockLaneState(mr('severe-risk-off', -2), below).active, true);
  assert.equal(shockLaneState(mr('risk-off', -2), below).active, true);
  assert.equal(shockLaneState(mr('neutral', -2), below).active, false);
  assert.equal(shockLaneState(mr('risk-off', -1), below).active, false);
  assert.equal(shockLaneState(mr('risk-off', -2), { spy: { aboveSma20: false }, qqq: { aboveSma20: true } }).active, false);
});

await check('shock lane closes once the Bottom tracker reads a potential bottom or later', () => {
  const mr = { state: 'risk-off', axes: { indexes: { score: -2 } } };
  const below = { spy: { aboveSma20: false }, qqq: { aboveSma20: false } };
  for (const verdict of ['potential', 'emerging', 'confirmed']) {
    const s = shockLaneState(mr, below, { verdict });
    assert.equal(s.active, false, verdict);
    assert.equal(s.bottomHeld, verdict);
    assert.match(s.reason, /Bottom tracker/);
  }
  for (const verdict of ['stress', 'slowing', 'pullback', null]) assert.equal(shockLaneState(mr, below, { verdict }).active, true, String(verdict));
  assert.equal(shockLaneState(mr, below, null).active, true, 'no tracker read keeps the lane as before');
  assert.equal(shockLaneState({ state: 'neutral', axes: { indexes: { score: 0 } } }, below, { verdict: 'potential' }).bottomHeld, null, 'no break, nothing to hold');
});

await check('caps: per event, per week and post-shock puts at once', () => {
  const key = 'macro:FOMC decision:2026-11-10';
  const rows = [
    { entryDate: now, eventPlay: { kind: 'macro', key } },
    { entryDate: now, eventPlay: { kind: 'macro', key } },
  ];
  const c = eventPlayCounts(rows, now);
  assert.equal(eventPlayCapHit({ kind: 'macro', key }, c), 'event');
  assert.equal(eventPlayCapHit({ kind: 'macro', key: 'macro:CPI:2026-11-12' }, c), null);
  eventPlayCountAdd({ kind: 'earnings', key: 'earnings:X:1' }, c);
  eventPlayCountAdd({ kind: 'earnings', key: 'earnings:Y:1' }, c);
  assert.equal(c.week, EVENT_PLAY_LIMITS.perWeek);
  assert.equal(eventPlayCapHit({ kind: 'earnings', key: 'earnings:Z:1' }, c), 'week');
  // Closed rows count toward the week but not the per-event open count; old rows count for nothing.
  const c2 = eventPlayCounts([
    { entryDate: now, exitDate: now, status: 'hit-tp-prem', eventPlay: { kind: 'macro', key } },
    { entryDate: new Date(ms - 9 * DAY).toISOString(), eventPlay: { kind: 'shock', key: 'shock:x' } },
  ], now);
  assert.equal(c2.week, 1); assert.equal(c2.perKey[key], undefined); assert.equal(c2.shockOpen, 1);
  assert.equal(eventPlayCapHit({ kind: 'shock', key: 'shock:x' }, { ...c2, shockOpen: EVENT_PLAY_LIMITS.shockOpen }), 'shock');
});

await check('resolution: release times, AM vs PM prints', () => {
  assert.equal(eventResolved({ kind: 'macro', date: '2026-11-10', releaseEtMin: 840 }, '2026-11-10', 870), true);
  assert.equal(eventResolved({ kind: 'macro', date: '2026-11-10', releaseEtMin: 840 }, '2026-11-10', 660), false);
  assert.equal(eventResolved({ kind: 'macro', date: '2026-11-10', releaseEtMin: 510 }, '2026-11-10', 660), true);
  assert.equal(eventResolved({ kind: 'earnings', date: '2026-11-10', session: 'PM' }, '2026-11-10', 950), false);
  assert.equal(eventResolved({ kind: 'earnings', date: '2026-11-10', session: 'PM' }, '2026-11-11', 660), true);
  assert.equal(eventResolved({ kind: 'earnings', date: '2026-11-10', session: 'AM' }, '2026-11-10', 660), true);
  assert.equal(eventResolved({ kind: 'macro', date: '2026-11-10' }, '2026-11-09', 900), false);
});

await check('exits: one post-event review and the shock time limit', () => {
  const rec = (side, ep) => ({ side, eventPlay: ep });
  const ep = { kind: 'macro', date: '2026-11-10', releaseEtMin: 840 };
  assert.equal(eventPlayExit(rec('call', ep), { todayIso: '2026-11-09', gradeNow: 1 }), null, 'before the event, nothing happens');
  assert.equal(eventPlayExit(rec('call', ep), { todayIso: '2026-11-11', gradeNow: 3 }).status, 'event-review');
  assert.equal(eventPlayExit(rec('put', ep), { todayIso: '2026-11-11', gradeNow: -3 }).status, 'event-review');
  assert.deepEqual(eventPlayExit(rec('put', ep), { todayIso: '2026-11-11', gradeNow: -5 }).reviewed, { at: '2026-11-11', sideGrade: 5 });
  assert.equal(eventPlayExit(rec('call', { ...ep, reviewed: { at: '2026-11-11', sideGrade: 6 } }), { todayIso: '2026-11-12', gradeNow: 1 }), null, 'only one review');
  assert.equal(eventPlayExit(rec('call', ep), { todayIso: '2026-11-11', gradeNow: null }), null, 'no grade, no review yet');
  assert.equal(eventPlayExit(rec('put', { kind: 'shock' }), { heldSessions: 9 }), null);
  assert.equal(eventPlayExit(rec('put', { kind: 'shock' }), { heldSessions: 10 }).status, 'shock-time');
});

// --- Roster wiring -----------------------------------------------------------
const macro = (state = 'neutral') => ({ state, stress: 0, dataQuality: { sufficient: true }, axes: { indexes: { score: 0, available: true }, vix: { score: 0, available: true } },
  inputs: { indexes: { asOf: now, spy: { pctChange1d: 0 }, qqq: { pctChange1d: 0 } }, vix: { asOf: now, value: 18 } } });
const assess = () => topPicksMarket.assess({ macroRegime: macro(), asOf: now });
const { data, row, aiThesis } = entryPolicyFixture();
const eventDate = etDateKey(new Date(ms + DAY));
const fomc = { active: true, label: 'FOMC decision', date: eventDate, daysOut: 1, sessionsOut: 1, alwaysDefer: true };
const roster = (extra = {}) => buildTopPicks({ FIXTURE: data }, [], null, null, { macroRegime: macro(), eventRisk: fomc }, null, .045,
  { preScored: { scored: [structuredClone(row)], peerIndex: {}, regimeBand: 'neutral' }, marketAssessment: assess(), aiThesisMap: { 'FIXTURE:call': aiThesis }, builtAtIso: now, ...extra });

// Since 2026-11-07 a macro event no longer forces a spread (single options by
// default); PICKS_SINGLES_DEFAULT=0 restores the debit spread.
await check(`roster: a confirmed call trades through FOMC on a ${PICKS_SINGLES_DEFAULT ? 'single option' : 'debit spread'} and carries the tag`, () => {
  const p = roster();
  assert.equal(p[0].group, 'actionable');
  assert.equal(p[0].eventPlay.kind, 'macro');
  assert.equal(p[0].eventPlay.key, `macro:FOMC decision:${eventDate}`);
  assert.equal(p[0].strategy.type, PICKS_SINGLES_DEFAULT ? 'long' : 'debit');
  assert.equal(p[0].entryTiming.hardWait, null);
  assert.equal(p.rosterMeta.eventPlays.length, 1);
});

await check('roster: the per-event cap holds the third pick back as a wait', () => {
  const key = `macro:FOMC decision:${eventDate}`;
  const openPositions = ['AAA', 'BBB'].map((symbol) => ({ symbol, side: 'call', entryDate: now, eventPlay: { kind: 'macro', key } }));
  const p = roster({ openPositions });
  assert.equal(p.filter((x) => x.group === 'actionable').length, 0);
  assert.equal(p[0].entry.signal, 'wait-event-cap');
  assert.deepEqual(p.rosterMeta.eventCapped, ['FIXTURE']);
  assert(p.rosterMeta.turnedAway.some((t) => t.gate === 'event-cap'));
});

await check('roster: a call into FOMC against a risk-off tape keeps the event wait', () => {
  const p = buildTopPicks({ FIXTURE: data }, [], null, null, { macroRegime: macro('risk-off'), eventRisk: fomc }, null, .045,
    { preScored: { scored: [structuredClone(row)], peerIndex: {}, regimeBand: 'risk-off' }, marketAssessment: topPicksMarket.assess({ macroRegime: macro('risk-off'), asOf: now }), aiThesisMap: { 'FIXTURE:call': aiThesis }, builtAtIso: now });
  assert.equal(p.filter((x) => x.group === 'actionable').length, 0);
  assert(!p[0] || !p[0].eventPlay);
});

// --- Producer prices: no automatic wait (lib/ppi-wait.mjs) --------------------
// Wed Jan 13 2027: PPI on Thu Jan 14, CPI on Fri Jan 15 (made-up dates).
const ppiDay = '2027-01-13', ppiNow = new Date('2027-01-13T16:00:00Z');
const report = (subtype, date, title) => ({ subtype, date, title });
const PPI = report('ppi-mom', '2027-01-14', 'PPI (MoM)'), CPI = report('cpi-mom', '2027-01-15', 'CPI (MoM)');
const risk = (reports, ppiWait, meetings = []) => computeMacroEventRisk({}, meetings, reports, ppiDay, ppiNow, { ppiWait });

await check('producer prices: the switch is off by default and only 1 / on turns the wait back on', () => {
  for (const v of [undefined, '', '0', 'off', 'false']) assert.equal(ppiWaitOn({ PICKS_PPI_WAIT: v }), false);
  for (const v of ['1', 'on', ' TRUE ']) assert.equal(ppiWaitOn({ PICKS_PPI_WAIT: v }), true);
  assert.deepEqual(['ppi-mom', 'ppi-yoy', 'core-ppi-mom', 'ppi', 'cpi-mom', 'nfp', 'ppix', null].map(isPpiReport), [true, true, true, true, false, false, false, false]);
});

await check('producer prices: no event risk on their own, and the report the old rule named is kept', () => {
  const old = risk([PPI], true);
  assert.deepEqual([old.active, old.label, old.date, old.sessionsOut, 'ppi' in old], [true, 'PPI (MoM)', '2027-01-14', 1, false]);
  const now = risk([PPI], false);
  assert.equal(now.active, false);
  assert.deepEqual(now.ppi, { label: 'PPI (MoM)', date: '2027-01-14', daysOut: 1, sessionsOut: 1, topProb: null, alwaysDefer: true });
  assert.deepEqual(nearestMacroEvent(now), { ...now.ppi, active: true }, 'the other readers get the same event as before');
});

await check('producer prices: CPI, jobs and Fed waits stay, also when a producer price report comes first', () => {
  const jobs = report('nfp', '2027-01-15', 'Nonfarm Payrolls');
  for (const [ev, meetings] of [[CPI, []], [jobs, []], [null, [{ date: '2027-01-15' }]]]) {
    const alone = risk(ev ? [ev] : [], false, meetings);
    assert.equal(alone.active, true);
    assert.deepEqual(alone, risk(ev ? [ev] : [], true, meetings), 'without a producer price report both rules agree');
    const both = risk([PPI, ...(ev ? [ev] : [])], false, meetings);
    assert.deepEqual([both.active, both.date, both.sessionsOut, both.ppi.date], [true, '2027-01-15', 2, '2027-01-14']);
    assert.equal(risk([PPI, ...(ev ? [ev] : [])], true, meetings).date, '2027-01-14', 'the old rule stopped at the nearer report');
  }
  const cpiFirst = risk([report('cpi-mom', '2027-01-14', 'CPI (MoM)'), report('ppi-mom', '2027-01-15', 'PPI (MoM)')], false);
  assert.deepEqual([cpiFirst.date, 'ppi' in cpiFirst], ['2027-01-14', false], 'nothing to log when the old rule named the CPI report');
  assert.deepEqual(buildMacroCalendarAhead([], [PPI, CPI], ppiDay).map((e) => e.label), ['PPI', 'CPI'], 'the AI grader still sees both');
});

await check('producer prices: what the old rule would have done, per side and tape', () => {
  const er = risk([PPI], false);
  const read = (over = {}) => ppiOldRead({ eventRisk: er, side: 'call', regime: 'neutral', ...over });
  assert.deepEqual(read(), { version: PPI_RULE_VERSION, date: '2027-01-14', sessionsOut: 1, old: 'through' });
  assert.equal(read({ side: 'put' }).old, 'wait');
  assert.equal(read({ regime: 'risk-off' }).old, 'wait');
  assert.equal(read({ side: 'put', regime: 'severe' }).old, 'through');
  assert.equal(read({ fightsTape: true }).old, 'wait');
  assert.equal(read({ eventAware: false }).old, 'wait');
  assert.equal(read({ eventRisk: { ...er, ppi: { ...er.ppi, sessionsOut: 3 } } }), null, 'three sessions out the old rule did not wait');
  assert.equal(read({ eventRisk: risk([PPI, CPI], false) }), null, 'CPI in the same window waits under both rules');
  assert.equal(read({ eventRisk: risk([CPI], false) }), null);
  assert.equal(read({ eventRisk: null }), null);
});

await check('producer prices: the entry gate lets go, the grade and the structure choice do not move', () => {
  const er = risk([PPI], false), old = risk([PPI], true);
  const time = (eventRisk) => computeEntryTiming('call', data, data.spot, { eventRisk, regime: 'risk-off', topPicksPolicy: true });
  const held = time(old), free = time(er);
  assert.equal(held.hardWait, 'event');
  assert.equal(free.hardWait, null);
  assert.equal(free.eventPlay ?? null, null, 'no event tag, so no event cap and no review');
  assert.equal(free.ppiRule.old, 'wait');
  assert.equal('ppiRule' in held, false);
  assert.equal('ppiRule' in computeEntryTiming('call', data, data.spot, { eventRisk: er, regime: 'risk-off' }), false, 'only Top Picks logs it');
  // An inverted IV curve costs the grade half a point unless an event explains
  // it: a producer price report still does, as before.
  const inverted = { ...data, fundamentals: {}, ivRank: { pctile: 50, z: 0, iv: 0.3 }, ivSurface: { termZ: -3, termSlope: -0.1 } };
  const ivCost = (eventRisk) => computeIvCostContribution(inverted, null, { eventRisk, asOfIso: now });
  assert.equal(ivCost({ active: false }).termPenalty, -0.5);
  assert.equal(ivCost(old).termPenalty, 0);
  assert.deepEqual(ivCost(er), ivCost(old));
  // Very rich options sell a credit spread, but never into a scheduled report.
  const veryRich = { ...structuredClone(row), data: { ...data, ivRank: { pctile: 95, z: 2.5, iv: 0.6 }, ivSurface: null, technicals: { ...data.technicals, volRegime: { rv30: 0.4 } } } };
  const structure = (eventRisk) => selectStrategy(veryRich, 'call', { thesisTier: 'strong', eventRisk });
  assert.equal(structure({ active: false }).type, 'credit');
  assert.equal(structure(old).type, 'debit');
  assert.deepEqual(structure(er), structure(old));
});

await check('producer prices: the market tape reads the same Fed axis as before', () => {
  const tape = (eventRisk) => computeMacroRegime({ eventRisk }, null).axes.fed;
  const meetings = [{ date: '2027-01-15' }];
  assert.deepEqual(tape(risk([PPI], false, meetings)), tape(risk([PPI], true, meetings)));
  assert.equal(tape(risk([], false, meetings)).score, -1, 'a Fed decision on its own still leans the axis');
});

const ppiRisk = { active: false, ppi: { label: 'PPI (MoM)', date: eventDate, daysOut: 1, sessionsOut: 1, topProb: null, alwaysDefer: true } };
const ppiRoster = (eventRisk, state = 'risk-off') => buildTopPicks({ FIXTURE: data }, [], null, null, { macroRegime: macro(state), eventRisk }, null, .045,
  { preScored: { scored: [structuredClone(row)], peerIndex: {}, regimeBand: state }, marketAssessment: topPicksMarket.assess({ macroRegime: macro(state), asOf: now }), aiThesisMap: { 'FIXTURE:call': aiThesis }, builtAtIso: now });
const ppiBuilt = ppiRoster(ppiRisk, 'neutral');
await check('producer prices: the roster opens the pick, untagged, and says what the old rule would have done', () => {
  const p = ppiBuilt[0];
  assert.equal(p.group, 'actionable');
  assert.equal(p.eventPlay ?? null, null);
  assert.deepEqual(p.ppiRule, { version: PPI_RULE_VERSION, date: eventDate, sessionsOut: 1, old: 'through' });
  assert.deepEqual(ppiBuilt.rosterMeta.eventPlays, []);
  assert.deepEqual(ppiBuilt.rosterMeta.ppiWaitLifted, []);
  assert.deepEqual(ppiBuilt.rosterMeta.ppiRule, { version: PPI_RULE_VERSION, ...ppiRisk.ppi });
  assert.equal(roster().rosterMeta.ppiRule, null, 'nothing logged away from a producer price report');
  const archived = buildPicksRunRecord({ builtAtIso: now, scored: [{ sym: 'AAPL', side: 'call', total: row.total, data, timing: { state: 'go', ppiRule: p.ppiRule } }], picks: ppiBuilt });
  assert.equal(archived.rows[0].tm.ppi, 'through', 'the run archive keeps it per name');
});

await check('producer prices: a put on a neutral tape opens, and is listed as one the old rule would have held', () => {
  const mirrored = { ...data, _bars: data._bars.map((b) => ({ ...b, o: 1e4 / b.o, c: 1e4 / b.c, h: 1e4 / b.l, l: 1e4 / b.h })) };
  const putRow = { ...structuredClone(row), side: 'put', total: -12, data: mirrored, recommendation: { tier: 'strong-put', label: 'Strong Put', conviction: 'Very High' },
    pillars: Object.fromEntries(Object.entries(row.pillars).map(([k, v]) => [k, { score: -v.score, signals: v.signals.map((x) => ({ ...x, score: -x.score })) }])) };
  const run = (eventRisk) => buildTopPicks({ FIXTURE: mirrored }, [], null, null, { macroRegime: macro(), eventRisk }, null, .045,
    { preScored: { scored: [structuredClone(putRow)], peerIndex: {}, regimeBand: 'neutral' }, marketAssessment: assess(), aiThesisMap: { 'FIXTURE:put': aiThesis }, builtAtIso: now });
  const after = run(ppiRisk), before = run({ ...ppiRisk.ppi, active: true });
  assert.deepEqual([after[0]?.side, after[0]?.group, after[0]?.ppiRule?.old], ['put', 'actionable', 'wait']);
  assert.deepEqual(after.rosterMeta.ppiWaitLifted, ['FIXTURE']);
  assert.equal(before.filter((x) => x.group === 'actionable').length, 0, 'the old rule held it');
  assert.deepEqual(before.rosterMeta.ppiWaitLifted, []);
});

// --- Track record: enrollment tag, review exit, shock limit ------------------
const storage = await mkdtemp(join(tmpdir(), 'event-play-'));
try {
  await mkdir(join(storage, 'data'));
  let source = await readFile(new URL('./build.mjs', import.meta.url), 'utf8');
  source = source.replace(/^(import(?:\s*\{[^}]*\}|\s+[^\n;]+?)\s+from\s+|export\s*\{[^}]*\}\s*from\s+)(["'])([^"']+)\2/gm, (whole, prefix, quote, specifier) => specifier.startsWith('node:') ? whole : prefix + quote + (specifier.startsWith('.') ? new URL(specifier, new URL('./build.mjs', import.meta.url)).href : import.meta.resolve(specifier)) + quote);
  source = source.replace('const ROOT = resolve(__dirname, "..");', 'const ROOT = ' + JSON.stringify(storage) + ';');
  await writeFile(join(storage, 'engine.mjs'), source);
  const engine = await import(pathToFileURL(join(storage, 'engine.mjs')).href);
  const built = roster();
  const yesterday = etDateKey(new Date(ms - DAY));
  const picks = built.map((p) => ({ ...p, symbol: 'AAPL', eventPlay: { ...p.eventPlay, date: yesterday } }));
  await writeFile(join(storage, 'data/picks.json'), JSON.stringify({ builtAtIso: now, rosterMeta: built.rosterMeta, picks }));
  const chains = { AAPL: data, FIXTURE: data };
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] });
  const first = await engine.readPicksAccuracyState();
  await check('record: the event tag is frozen on enrollment with the new timing version', () => {
    assert.equal(first.open.length, 1);
    assert.equal(first.open[0].eventPlay.kind, 'macro');
    assert.equal(first.open[0].entryTimingVersion, 5);
    // The option-structure rule is stamped only while singles are the default.
    assert.equal(first.open[0].structurePolicyVersion, PICKS_SINGLES_DEFAULT ? '2026-11-singles-default' : undefined);
    // The credit vote after a long weekend: stamped on every trade, kept in the
    // archive, and named by a divider on the Track Record.
    assert.equal(first.open[0].marketReadVersion, MARKET_READ_VERSION);
    assert.equal(compactClosedForArchive(first.open[0]).marketReadVersion, MARKET_READ_VERSION);
    assert.equal(renderAppJs().split(`marketread: { '${MARKET_READ_VERSION}': { note:'`).length, 2);
  });
  await check('record: every trade carries the producer price rule, and one opened before the report what the old rule said', async () => {
    assert.equal(first.open[0].ppiRuleVersion, PPI_RULE_VERSION);
    assert.equal(first.open[0].ppiRule, undefined);
    const enroll = async (picksNow) => {
      await writeFile(join(storage, 'data/picks.json'), JSON.stringify({ builtAtIso: now, rosterMeta: ppiBuilt.rosterMeta, picks: picksNow }));
      await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] });
      return JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8')).open[0];
    };
    const opened = ppiBuilt.map((p) => ({ ...p, symbol: 'AAPL', ppiRule: { ...p.ppiRule, old: 'wait' } }));
    const trade = await enroll(opened);
    assert.deepEqual(trade.ppiRule, { version: PPI_RULE_VERSION, date: eventDate, sessionsOut: 1, old: 'wait' });
    assert.equal(trade.eventPlay, undefined);
    process.env.PICKS_PPI_WAIT = '1';
    const back = await enroll(opened);
    delete process.env.PICKS_PPI_WAIT;
    assert.deepEqual([back.ppiRuleVersion, back.ppiRule], [undefined, undefined], 'with the wait back on nothing is stamped');
  });
  const driverKeys = first.open[0].thesis?.driverKeys || [];
  const grade = (total) => ({ AAPL: { total, drivers: driverKeys.map((key) => ({ key, score: 1 })) } });
  const later = new Date(ms + 60000).toISOString();

  const passState = structuredClone(first);
  await engine.updatePicksAccuracyFile(chains, later, passState, grade(6), { enrollNewPicks: false });
  const passed = JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8'));
  await check('record: a grade still clearing 4 its way passes the review and is stamped', () => {
    assert.equal(passed.open.length, 1);
    assert.equal(passed.open[0].eventPlay.reviewed.sideGrade, 6);
  });

  const failState = structuredClone(first);
  await engine.updatePicksAccuracyFile(chains, later, failState, grade(2), { enrollNewPicks: false });
  const failed = JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8'));
  await check('record: a grade that faded below 4 after the event closes as event-review', () => {
    assert.equal(failed.open.length, 0);
    assert.equal(failed.closed[0].status, 'event-review');
  });

  const shockState = structuredClone(first);
  shockState.open[0].eventPlay = { kind: 'shock', key: 'shock:risk-off', date: etDateKey(new Date(ms - 20 * DAY)) };
  shockState.open[0].entryDate = new Date(ms - 20 * DAY).toISOString();
  // The fixture trade is a call; a real shock trade is a put, which keeps the
  // +25% / -50% rule, so take the call hold exit off it here.
  shockState.open[0].exitPolicy = engine.pickExitPolicy('long', 'put');
  await engine.updatePicksAccuracyFile(chains, later, shockState, grade(6), { enrollNewPicks: false });
  const shocked = JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8'));
  await check('record: a post-shock put closes at the 10-session limit', () => {
    assert.equal(shocked.open.length, 0);
    assert.equal(shocked.closed[0].status, 'shock-time');
  });

  // Market mode (lib/top-picks-mode.mjs): a held-back side never enrolls, and
  // an allowed trade carries the mode it opened under.
  const side = picks[0].side;
  const held = side === 'put' ? 'no-puts' : 'no-calls';
  const other = side === 'put' ? 'no-calls' : 'no-puts';
  await writeFile(join(storage, 'data/picks.json'), JSON.stringify({ builtAtIso: now, rosterMeta: { ...built.rosterMeta, marketMode: { mode: held } }, picks }));
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] });
  const heldState = JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8'));
  await check('record: a side held back by the market mode does not enroll', () => assert.equal(heldState.open.length, 0));
  await writeFile(join(storage, 'data/picks.json'), JSON.stringify({ builtAtIso: now, rosterMeta: { ...built.rosterMeta, marketMode: { mode: other } }, picks }));
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] });
  const otherState = JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8'));
  await check('record: an allowed trade enrolls and is stamped with the market mode', () => {
    assert.equal(otherState.open.length, 1);
    assert.equal(otherState.open[0].marketMode, other);
  });
  await check('record: a run with no market mode stamps none', () => assert.equal(first.open[0].marketMode, undefined));

  // Owner controls (lib/owner-controls.mjs): Stop and Avoid never enroll; a
  // watched or flagged trade is stamped; Avoid with "close" closes a trade
  // opened before it at the next run's mark, as the counted "owner-avoid".
  const ctl = (...acts) => { let d = null; for (const b of acts) d = applyOwnerControlsRequest(d, b, { at: new Date(ms - 1000).toISOString() }).doc; return activeControls(d, ms); };
  await writeFile(join(storage, 'data/picks.json'), JSON.stringify({ builtAtIso: now, rosterMeta: built.rosterMeta, picks }));
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] }, null, { ownerControls: ctl({ act: 'stop', confirm: true }) });
  await check('record: Stop new trades enrolls nothing', async () => assert.equal(JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8')).open.length, 0));
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] }, null, { ownerControls: ctl({ act: 'avoid', sym: 'AAPL' }) });
  await check('record: an avoided stock never enrolls', async () => assert.equal(JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8')).open.length, 0));
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] }, null, { ownerControls: ctl({ act: 'watch', sym: 'AAPL' }, { act: 'dial', level: 'safer' }) });
  await check('record: a trade under a control carries the stamp', async () => {
    const st = JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8'));
    assert.equal(st.open.length, 1);
    assert.deepEqual(st.open[0].ownerControls, { dial: 'safer', watch: true });
  });
  await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] }, null, { ownerControls: ctl() });
  await check('record: no control in force stamps nothing', async () => assert.equal(JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8')).open[0].ownerControls, undefined));
  // Who wrote the market stories: only Sonnet 5.6 stamps the trade.
  for (const [model, want] of [['claude-sonnet-5-6', engine.STORY_MODEL_VERSION], ['claude-sonnet-5-5', undefined], [null, undefined]]) {
    await engine.updatePicksAccuracyFile(chains, now, { open: [], closed: [] }, null, { storyModel: model });
    await check(`record: stories by ${model} ${want ? 'stamp' : 'do not stamp'} the trade`, async () => assert.equal(JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8')).open[0].storyModelVersion, want));
  }
  const avoidState = structuredClone(first);
  const after = new Date(ms + 120000).toISOString();
  let doc = applyOwnerControlsRequest(null, { act: 'avoid', sym: 'AAPL', close: true, confirm: true }, { at: new Date(ms + 60000).toISOString() }).doc;
  await engine.updatePicksAccuracyFile(chains, after, avoidState, grade(6), { enrollNewPicks: false, ownerControls: activeControls(doc, Date.parse(after)) });
  await check('record: Avoid with close shuts an open trade as owner-avoid', async () => {
    const st = JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8'));
    assert.equal(st.open.length, 0);
    assert.equal(st.closed[0].status, 'owner-avoid');
    assert.ok(['win', 'loss', 'flat', 'breakeven', 'scratch'].includes(st.closed[0].outcome) || typeof st.closed[0].outcome === 'string');
  });
  const keepState = structuredClone(first);
  doc = applyOwnerControlsRequest(null, { act: 'avoid', sym: 'AAPL' }, { at: new Date(ms + 60000).toISOString() }).doc;
  await engine.updatePicksAccuracyFile(chains, after, keepState, grade(6), { enrollNewPicks: false, ownerControls: activeControls(doc, Date.parse(after)) });
  await check('record: Avoid without close keeps the open trade', async () => assert.equal(JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8')).open.length, 1));
  const oldState = structuredClone(first);
  doc = applyOwnerControlsRequest(null, { act: 'avoid', sym: 'AAPL', close: true, confirm: true }, { at: new Date(ms - 3600000).toISOString() }).doc;
  await engine.updatePicksAccuracyFile(chains, after, oldState, grade(6), { enrollNewPicks: false, ownerControls: activeControls(doc, Date.parse(after)) });
  await check('record: Avoid closes only trades opened before it', async () => assert.equal(JSON.parse(await readFile(join(storage, 'data/picks-accuracy.json'), 'utf8')).open.length, 1));
} finally { await rm(storage, { recursive: true, force: true }); }

console.log(`${checks} event-play checks passed.`);
