#!/usr/bin/env node
// Stale-line flag (lib/sports/stale-line.mjs): the flag on one history
// series, the board pass (flag, rule off / on), the data job's grading and the
// rule, the prop record split and the model check block. Offline, fake store.
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { staleLineOf, staleSide, staleRule, attachStaleLines, updateStaleLineRecord, staleLineOn, STALE_LINE, STALE_LINE_VERSION } from '../lib/sports/stale-line.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { propRecordView } from '../lib/sports/prop-record.mjs';
import { modelSummary } from '../lib/sports/models.mjs';
import { readFileSync } from 'node:fs';
import { runtimeEnvOverrides } from '../lib/owner-settings.mjs';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// One series: PrizePicks set 24.5 at 15:00; books at 24.5 then moved to 26.
const T = (hm) => '2026-12-03T' + hm + 'Z';
const bk = (steps) => steps.map(([t, line, p]) => [T(t), line, -110, -110, p]);
const moved = { pp: [[T('15:00'), 24.5]], bk: { dk: bk([['14:50', 24.5, 0.5], ['17:00', 26, 0.5]]), fd: bk([['14:55', 24.5, 0.5], ['17:10', 25.5, 0.5]]) } };
let f = staleLineOf(moved);
eq([f.state, f.kind, f.favors, f.books_line, f.books_line_then, f.then_from], ['stale', 'line', 'over', 25.8, 24.5, 'pp_set'], 'books moved 1+ past PrizePicks: stale, favors Over');
eq(staleLineOf(moved, Date.parse(T('16:00'))).state, 'fresh', 'as of before the move: fresh');
// Books already 2 points off when PrizePicks set its line, and stayed: apart.
const apart = { pp: [[T('15:00'), 24.5]], bk: { dk: bk([['14:50', 22.5, 0.5]]), fd: bk([['14:55', 22.5, 0.5]]) } };
f = staleLineOf(apart);
eq([f.state, f.favors, f.kind ?? null], ['apart', 'under', null], 'a standing gap is apart, not stale');
// Same line, the no-vig Over chance moved 0.50 → 0.62: stale by price.
const priced = { pp: [[T('15:00'), 24.5]], bk: { dk: bk([['14:50', 24.5, 0.5], ['17:00', 24.5, 0.62]]), fd: bk([['14:50', 24.5, 0.5], ['17:00', 24.5, 0.61]]) } };
f = staleLineOf(priced);
eq([f.state, f.kind, f.favors], ['stale', 'price', 'over'], 'a price move on the same line');
eq(staleLineOf({ ...priced, bk: { dk: bk([['14:50', 24.5, 0.5], ['17:00', 24.5, 0.55]]), fd: bk([['14:50', 24.5, 0.5], ['17:00', 24.5, 0.55]]) } }).state, 'fresh', 'a small price move is fresh');
eq(staleLineOf({ pp: moved.pp, bk: { dk: moved.bk.dk } }).state, 'unknown', 'one book is too few');
eq(staleLineOf({ pp: [[T('15:00'), 24.5], [T('16:00'), null]], bk: moved.bk }), null, 'a pulled line reads nothing');
// The history starts after PrizePicks set its line: the first steps seen.
f = staleLineOf({ pp: [[T('12:00'), 24.5]], bk: moved.bk });
eq([f.state, f.then_from], ['stale', 'first_seen'], 'books first seen after PrizePicks set its line');
// 2026-12-22 (stale-line-2): a thin exchange quote (both prices known, more
// than 10 points of margin) is not one of "the books".
{
  const wide = (t, line, p) => [T(t), line, -300, -150, p]; // 75% + 60% = 35 points of margin
  const thin = { pp: [[T('15:00'), 24.5]], bk: { dk: bk([['14:50', 24.5, 0.5], ['17:00', 24.5, 0.5]]), fd: bk([['14:55', 24.5, 0.5], ['17:10', 24.5, 0.5]]), maluach: [[T('14:50'), 24.5, -110, -110, 0.5], wide('17:20', 27.5, 0.7)] } };
  const t = staleLineOf(thin);
  eq([t.state, t.books_line, t.books], ['fresh', 24.5, 2], 'a book whose newest step is too wide is left out, so it does not move the books');
  ok(STALE_LINE_VERSION === 'stale-line-2' && STALE_LINE.maxHold === 0.10, 'version stale-line-2 with a 10-point margin cut');
  const onlyWide = { pp: [[T('15:00'), 24.5]], bk: { dk: [wide('14:50', 26.5, 0.6)], fd: bk([['14:55', 24.5, 0.5]]) } };
  eq(staleLineOf(onlyWide).state, 'unknown', 'a book with only wide steps does not count toward the 2 books');
  const oneSided = { pp: [[T('15:00'), 24.5]], bk: { dk: [[T('14:50'), 24.5, -110, null, 0.5], [T('17:00'), 26, -110, null, 0.5]], fd: bk([['14:55', 24.5, 0.5], ['17:10', 25.5, 0.5]]) } };
  eq(staleLineOf(oneSided).state, 'stale', 'a step with one price is kept (no margin to read)');
}
eq(staleSide({ side: 'over', stale_line: { state: 'stale', favors: 'over' } }), 'with', 'with');
eq(staleSide({ side: 'under', stale_line: { state: 'stale', favors: 'over' } }), 'against', 'against');
eq(staleSide({ side: 'under', stale_line: { state: 'apart' } }), 'apart', 'apart');
eq(staleSide({ side: 'under' }), 'no read', 'no flag');
ok(staleLineOn({}) && !staleLineOn({ SPORTS_STALE_LINE: '0' }) && !staleLineOn({ SPORTS_LINE_HISTORY: '0' }), 'kill switch, and off with line history off');

// The rule: off below 30 decided picks or with the range under break-even.
const picks = (w, l, side = 'over') => [...Array(w).fill('win'), ...Array(l).fill('loss')].map((result) => ({ side, result, stale_line: { state: 'stale', favors: 'over' } }));
eq(staleRule(picks(20, 5)).state, 'off', 'under 30 decided: off');
eq(staleRule(picks(40, 30)).state, 'off', 'range under break-even: off');
const on = staleRule(picks(70, 15));
ok(on.state === 'on' && on.with.graded === 85 && /dropped/.test(on.text), 'a clear record turns it on');
eq(staleRule([...picks(70, 15), ...picks(3, 5, 'under')]).against.graded, 8, 'picks against counted apart');

// Store and history files.
function fakeStore() {
  const objects = new Map();
  return { objects, backend: 'r2', rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); } };
}
const st = fakeStore();
const DATE = '2026-12-03', START = '2026-12-04T00:30:00Z';
const file = { version: 1, sport: 'nba', date: DATE, series: { 'g1|p1|points': moved, 'g1|p2|points': apart, 'g1|p3|rebounds': { pp: [[T('15:00'), 8.5]], bk: { dk: bk([['14:50', 8.5, 0.5]]), fd: bk([['14:50', 8.5, 0.5]]) } } }, games: {} };
await st.rawPut(sportsKey('line-history', { sport: 'nba', date: DATE }), gzipSync(Buffer.from(JSON.stringify(file))));

// Board pass, rule off: every pick flagged, nothing dropped.
const pick = (o) => ({ game_id: 'g1', start_utc: START, stat: 'points', threshold: 24.5, ...o });
const view = () => ({ games: [{ game_id: 'g1', start_utc: START, picks: [pick({ player_id: 'p1', side: 'under' }), pick({ player_id: 'p2', side: 'under' }), pick({ player_id: 'p1', side: 'over', threshold: 25.5 }), pick({ player_id: 'p3', stat: 'rebounds', threshold: 8.5, side: 'over' }), pick({ player_id: 'p9', side: 'over' })] }] });
const NOW = Date.parse(T('18:00'));
let v = view();
let c = await attachStaleLines({ store: st, sport: 'nba', view: v, now: NOW, env: {} });
const ps = v.games[0].picks;
eq([c.state, c.rule, c.flagged, c.against, c.dropped], ['ok', 'off', 1, 1, 0], 'rule off: flagged, kept');
eq(ps.map((p) => p.stale_line.state), ['stale', 'apart', 'unknown', 'fresh', 'unknown'], 'each pick carries its flag');
eq([ps[2].stale_line.reason, ps[4].stale_line.reason], ['line_changed', 'no_series'], 'a different threshold or no series says why');
eq(ps[0].stale_line.version, STALE_LINE_VERSION, 'versioned');
ok(v.stale_lines && /Tracked/.test(v.stale_lines.note), 'the view says what it is');
eq((await attachStaleLines({ store: st, sport: 'nba', view: view(), now: NOW, env: { SPORTS_STALE_LINE: '0' } })).state, 'off', 'kill switch: no flag');
v = view();
await attachStaleLines({ store: fakeStore(), sport: 'nba', view: v, now: NOW, env: {} });
eq(v.games[0].picks[0].stale_line.reason, 'no_history', 'no history file: unknown');

// Data job: grade the flagged lines and the issued picks; rule record.
const games = [{ game_id: 'g1', status: 'final', local_date: DATE, start_utc: START }];
const rows = [{ game_id: 'g1', player_id: 'p1', played: true, stats: { points: 28 } }, { game_id: 'g1', player_id: 'p2', played: true, stats: { points: 20 } }];
v = view();
await attachStaleLines({ store: st, sport: 'nba', view: v, now: NOW, env: {} });
const issued = v.games[0].picks.filter((p) => p.player_id === 'p1' && p.threshold === 24.5);
const out = await updateStaleLineRecord({ store: st, sport: 'nba', games, rows, prior: null, propPicks: issued, now: Date.parse('2026-12-05T15:00:00Z') });
eq(out.record.entries.map((e) => [e[2], e[4], e[5], e[9], e[10]]), [['p1', 'stale', 'over', 28, 'win'], ['p2', 'apart', 'under', 20, 'win']], 'flagged lines graded on the side the books favored');
eq([out.check.summary.stale.wins, out.check.summary.apart.wins, out.check.summary.stale_line_kind.n, out.check.summary.stale_price_kind.n], [1, 1, 1, 0], 'summary by kind');
eq([out.check.rule.state, out.check.rule.against.graded, out.check.rule.against.losses], ['off', 1, 1], 'the issued pick against the stale line lost; rule off');
eq(out.record.graded_dates, [DATE, '2026-12-04'], 'each finished date is marked graded (a day with no games too)');
const again = await updateStaleLineRecord({ store: st, sport: 'nba', games, rows, prior: out.record, propPicks: issued, now: Date.parse('2026-12-05T15:00:00Z') });
eq([again.run.dates_read, again.record.entries.length], [0, 2], 'a graded date is not read again; entries kept');
const oldRules = await updateStaleLineRecord({ store: st, sport: 'nba', games, rows, prior: { ...out.record, version: 'stale-line-1' }, propPicks: issued, now: Date.parse('2026-12-05T15:00:00Z') });
eq([oldRules.run.dates_read > 0, oldRules.record.version, oldRules.record.entries.length], [true, STALE_LINE_VERSION, 2], 'a record graded under stale-line-1 is graded again under the new rule');
const oldFlags = await updateStaleLineRecord({ store: st, sport: 'nba', games, rows, prior: out.record, propPicks: issued.map((p) => ({ ...p, stale_line: { ...p.stale_line, version: 'stale-line-1' } })), now: Date.parse('2026-12-05T15:00:00Z') });
eq([oldFlags.check.rule.against.graded, oldFlags.check.rule.with.graded], [0, 0], 'issued picks flagged under stale-line-1 do not count toward the rule');
// A day with a game still to finish waits (up to 3 days).
// A failed read of the file (not a missing one) leaves the day for the next run.
const down = { ...st, rawGet: async () => { throw new Error('HTTP 503'); } };
const miss = await updateStaleLineRecord({ store: down, sport: 'nba', games, rows, prior: null, propPicks: [], now: Date.parse('2026-12-05T15:00:00Z') });
ok(miss.run.dates_read === 0 && miss.run.dates_unreadable > 0 && !miss.record.graded_dates.length, 'an unreadable line file is not a graded day');
const wait = await updateStaleLineRecord({ store: st, sport: 'nba', games: [{ ...games[0], status: 'scheduled' }], rows, prior: null, propPicks: [], now: Date.parse('2026-12-04T15:00:00Z') });
eq([wait.record.graded_dates.length, wait.record.entries.length], [0, 0], 'unfinished day waits');

// Late stats (2026-12-31): a final game with no rows yet keeps its day open; 4 days on it is closed.
const lateRows = (now) => updateStaleLineRecord({ store: st, sport: 'nba', games, rows: [], prior: null, propPicks: [], now: Date.parse(now) });
const l1 = await lateRows('2026-12-04T15:00:00Z'), l2 = await lateRows('2026-12-09T15:00:00Z');
eq([l1.record.graded_dates.includes(DATE), l1.record.entries.length], [false, 0], 'final but no stats yet: the day stays open, nothing is a void');
ok(l2.record.graded_dates.includes(DATE) && l2.record.entries.length === 2 && l2.record.entries.every((e) => e[10] === 'void'), 'after 3 days it is closed as a void');

// Rule on: a pick against a stale line is dropped.
await st.rawPut(sportsKey('stale-lines', { sport: 'nba' }), JSON.stringify({ rule: on }));
v = view();
c = await attachStaleLines({ store: st, sport: 'nba', view: v, now: NOW, env: {} });
eq([c.rule, c.dropped, v.games[0].picks.length, v.games[0].skipped.against_stale_line], ['on', 1, 4, 1], 'rule on: the pick against is dropped and counted');

// The prop record splits by it; the model check carries counts only.
const recPicks = ps.map((p, i) => ({ ...p, prop_id: 'x' + i, slot: i, issued_utc: T('17:30'), rank_score: 60, rank_version: 'nba-1' }));
const load = async (kind) => (kind === 'prop-record' ? { picks: recPicks } : kind === 'games' ? { games } : null);
const rec = await propRecordView({ load, sport: 'nba', seasons: [2025], now: Date.parse('2026-12-05T15:00:00Z') });
eq(Object.keys(rec.by_stale_line).sort(), ['against', 'apart', 'fresh', 'no read'], 'prop record splits by_stale_line');
const s = modelSummary({ model_version: 'x', evaluation: {}, stale_line: out.check });
eq(Object.keys(s.stale_line).sort(), ['lines', 'rule', 'version'], 'model check block');
eq(Object.keys(s.stale_line.lines).sort(), ['apart', 'stale', 'stale_line_kind', 'stale_price_kind'], 'counts by kind');
ok(!('stale_line' in modelSummary({ model_version: 'x', evaluation: {} })), 'no record, no block');
ok(STALE_LINE.ruleMin === 30, 'rule needs 30 decided');

// The Owner Settings site switch reaches the board and the hourly scan.
eq(runtimeEnvOverrides({ values: { SPORTS_STALE_LINE: false } }), { SPORTS_STALE_LINE: '0' }, 'Owner Settings switch');
ok(/const SITE_SWITCH_KEYS = \[[^\]]*"SPORTS_STALE_LINE"/.test(readFileSync(new URL('../sports/api/auth/[action].js', import.meta.url), 'utf8')), 'board reads the site switch');
ok(/SPORTS_STALE_LINE/.test(readFileSync(new URL('./refresh-sports-props.mjs', import.meta.url), 'utf8')), 'hourly scan reads it');

console.log(`sports-stale-line-smoke: ${n} checks passed`);
