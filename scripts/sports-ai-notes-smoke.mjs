// Sports reason paragraphs smoke (lib/sports/ai-notes.mjs, 2026-12-10).
// Offline: a stub Haiku client and an in-memory store. Checks the facts
// builders, the facts check (a made-up number or name is thrown away), the
// spend caps (Sports' own and the site's), the writer, the readers (best bets,
// issued picks, board, book study, game day, Sleeper) and the wiring (switch,
// scan, workflow, MCP reader).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AI_NOTES, AI_NOTES_MODEL, aiNotesOn, notesMaxUsd, roundPcts, noteHash, bestBetItem, pickItem, gameItem, studyItem, sleeperItem,
  promptFor, SYSTEM_PROMPT, checkNote, noteFor, attachBestBetNotes, attachPickNotes, prune, siteUsdOn, spendGate, addSpend, writeNotes, notesLine, errorKind,
} from '../lib/sports/ai-notes.mjs';
import { bestBetItems, pickItems, sleeperItems, studyItems, gameItems, applySleeperNotes, playerNames, teamNamer } from '../lib/sports/ai-notes-collect.mjs';
import { propIdOf } from '../lib/sports/prop-record.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { recordLoader } from '../lib/sports/http.mjs';
import { sportsReadOnlyStore } from '../lib/mcp/read-only-store.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-10T20:00:00Z'); // 3 PM ET

// ---- switch, cap and rounding
ok(aiNotesOn({}) && !aiNotesOn({ SPORTS_AI_NOTES: '0' }) && aiNotesOn({ SPORTS_AI_NOTES: '1' }), 'switch');
ok(notesMaxUsd({}) === 0.25 && notesMaxUsd({ SPORTS_AI_MAX_USD: '0.1' }) === 0.1 && notesMaxUsd({ SPORTS_AI_MAX_USD: '9' }) === 2 && notesMaxUsd({ SPORTS_AI_MAX_USD: 'x' }) === 0.25 && notesMaxUsd({ SPORTS_AI_MAX_USD: '0' }) === 0, 'Sports cap: default $0.25, at most $2, 0 = no calls');
ok(roundPcts('chance 61.4% vs 57.7% bar, 49.6% low') === 'chance 61% vs 57.7% bar, 50% low', 'whole percents, the 57.7% bar kept');
ok(AI_NOTES_MODEL === 'claude-haiku-5-5', 'Haiku');
ok(/Never add a number, a name/.test(SYSTEM_PROMPT) && /No advice/.test(SYSTEM_PROMPT), 'the prompt forbids new facts and advice');

// ---- facts builders
const bet = { list: 'player', game_id: 'g1', label: 'Alpha One More than 20.5 points', matchup: 'NY @ BOS', tier: 'clears', rank: 1,
  why: ['Lowest of 3 books: 61.4% for More than 20.5 (median 62.2%).', 'PrizePicks has not moved since the books rose to 22.5.'], injury: { status: 'Questionable' } };
const bi = bestBetItem('nba', bet);
ok(bi.kind === 'best' && bi.facts.some((f) => /61% for More than 20\.5/.test(f)) && bi.facts.some((f) => /Questionable/.test(f)), 'best-bet facts: reasons rounded, injury');
ok(bestBetItem('nba', { ...bet, rank: 7 }).key === bi.key && noteHash('best', bestBetItem('nba', { ...bet, rank: 7 }).facts) === noteHash('best', bi.facts), 'rank is not in the facts (no rewrite when a game above starts)');
ok(noteHash('best', bestBetItem('nba', { ...bet, why: ['Lowest of 3 books: 61.2% for More than 20.5 (median 62.4%).', bet.why[1]] }).facts) === noteHash('best', bi.facts), 'a 0.2-point move keeps the paragraph');
ok(noteHash('best', bestBetItem('nba', { ...bet, why: ['Lowest of 3 books: 64% for More than 20.5.', bet.why[1]] }).facts) !== noteHash('best', bi.facts), 'a real move rewrites it');
ok(bestBetItem('nba', {}) === null, 'no label = no item');

const pick = { game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', threshold: 20.5, player_name: 'Alpha One', team: 'bos', opponent: 'ny',
  model: { probability: 0.584, mean: 22.1 }, market: { probability: 0.613, low: 0.6, book_count: 3 }, history: { games: 20, hits: 13 }, last10: { games: 10, hits: 7 },
  evidence: [{ label: 'Minutes', text: 'Played 34.2 minutes a game over his last 10.' }], game_start_utc: '2026-12-11T00:30:00Z' };
pick.prop_id = propIdOf('nba', pick);
const pi = pickItem('nba', pick);
ok(pi.key === 'pick:' + pick.prop_id && pi.facts.some((f) => /58%/.test(f)) && pi.facts.some((f) => /61%, lowest 60% from 3 book/.test(f)) && pi.facts.some((f) => /13 of his last 20/.test(f)), 'pick facts');
ok(propIdOf('nba', pick) === propIdOf('nba', { ...pick, model: null }) && propIdOf('nba', pick).length === 24, 'prop id from game, player, stat, side and line only');

const card = { game_id: 'g1', text: 'NY @ BOS | 7:30 PM ET\nBOS -150, NY +130: books 58.4% BOS.\nOut: Beta Two (NY).' };
const gi = gameItem('nba', card);
ok(gi.key === 'game:g1' && gi.facts.length === 4 && gi.facts[2] === 'BOS -150, NY +130: books 58% BOS.', 'game facts: one per report line, rounded');
ok(gameItem('nba', { game_id: 'g1' }) === null, 'no text = no item');

const study = { generated_utc: '2026-12-09T13:20:00Z', window_days: 28, series: 4000, files: 7, books: [
  { book: 'draftkings', name: 'DraftKings', series: 1800, median_hold: 0.046, avg_distance_from_consensus: 0.31, outlier_share: 0.04, moved_lines: 300, moved_first: 90 },
  { book: 'underdog', name: 'Underdog', kind: 'pickem', series: 900, median_hold: 0.081 }],
  prizepicks: { median_gap_to_consensus: 0.5, off_by_1_or_more: 0.18, series: 1500, goblin_median_below_line: 3, demon_median_above_line: 2.5 } };
const si = studyItem('nba', study);
ok(si.key === 'study' && si.facts.some((f) => /DraftKings: 1800 lines, median margin 5%/.test(f)) && si.facts.some((f) => /pick’em app/.test(f)) && si.facts.some((f) => /18% of 1500/.test(f)), 'study facts');
ok(studyItems('nba', study, NOW).length === 1 && studyItems('nba', { ...study, generated_utc: '2026-11-20T00:00:00Z' }, NOW).length === 0 && studyItem('nba', { books: [] }) === null, 'an old or empty study gets none');

const lag = { key: 'g1|p1|points|injury', player_id: 'p1', stat: 'points', pp_line: 20.5, books_line: 21.5, role: 'self', pp_lag: true, books_lag: false,
  news: { name: 'Alpha One', kind: 'injury', from: null, to: 'Questionable' }, after: { books_moved_utc: '2026-12-10T19:00:00Z', books_line: 19.5 } };
const names = playerNames({ players: [{ player_id: 'p1', name: 'Alpha One' }] });
const li = sleeperItem('nba', lag, names);
ok(li.kind === 'sleeper' && li.facts.some((f) => /changed from none to Questionable/.test(f)) && li.facts.some((f) => /PrizePicks had not moved/.test(f)) && li.facts.some((f) => /books moved to 19\.5/.test(f)), 'Sleeper facts');
ok(sleeperItems('nba', { lags: [lag, { ...lag, key: 'x', closed: true }] }, names).length === 1, 'closed flags get none');
ok(/Facts:\n- Sport: NBA\./.test(promptFor(bi)) && /ranked best-bets list/.test(promptFor(bi)), 'prompt carries the facts as a list');

// ---- the facts check
ok(checkNote('Alpha One clears the bar: the lowest of 3 books gives 61% against the 57.7% break-even, and PrizePicks has not moved since the books rose to 22.5. He is Questionable.', bi.facts).ok, 'a paragraph from the facts passes');
ok(checkNote('The books give 61% and his season average is 27.3.', bi.facts).why === 'number', 'a made-up number is thrown away');
ok(checkNote('The books give 61%, and Jayson Tatum is out tonight.', bi.facts).why === 'name', 'a made-up name is thrown away');
ok(checkNote('- 61% from the books', bi.facts).why === 'shape' && checkNote('x'.repeat(800), bi.facts).why === 'length' && !checkNote('', bi.facts).ok, 'lists, long text and empty text are thrown away');
ok(checkNote('The books give 61.4% here.', bi.facts).ok === false, 'an unrounded percent is not in the facts');

// ---- reading a saved paragraph
const at = new Date(NOW - 3600e3).toISOString();
const rec = { notes: { [bi.key]: { kind: 'best', hash: noteHash('best', bi.facts), text: 'Best paragraph.', at, model: AI_NOTES_MODEL } } };
ok(noteFor(rec, bi)?.text === 'Best paragraph.' && !noteFor(rec, bi).stale, 'matching facts: shown');
const moved = bestBetItem('nba', { ...bet, why: ['Lowest of 3 books: 66% for More than 20.5.'] });
ok(noteFor(rec, moved) === null && noteFor(rec, moved, { now: NOW, staleMs: 3 * 3600e3 })?.stale === true && noteFor(rec, moved, { now: NOW + 5 * 3600e3, staleMs: 3 * 3600e3 }) === null, 'moved facts: hidden, or marked stale inside the window');
const view = { sport: 'nba', lists: { player: [{ ...bet }], moneyline: [{ list: 'moneyline', game_id: 'g1', label: 'BOS moneyline', why: ['x'] }] } };
ok(attachBestBetNotes(view, rec) === 1 && view.lists.player[0].ai_note.text === 'Best paragraph.' && view.ai_notes.state === 'on' && view.ai_notes.attached === 1 && view.ai_notes.items === 2 && view.ai_notes.label, 'best bets attach');
const off = { sport: 'nba', lists: { player: [{ ...bet }] } };
ok(attachBestBetNotes(off, rec, { env: { SPORTS_AI_NOTES: '0' } }) === 0 && !off.lists.player[0].ai_note && off.ai_notes.state === 'off', 'switch off: nothing shown');
const none = { sport: 'nba', lists: { player: [{ ...bet }] } };
ok(attachBestBetNotes(none, null) === 0 && none.ai_notes.state === 'none_yet', 'no record yet');
const prec = { notes: { [pi.key]: { kind: 'pick', hash: noteHash('pick', pi.facts), text: 'Pick paragraph.', at, model: AI_NOTES_MODEL } } };
const makeBoard = () => ({ sport: 'nba', games: [{ game_id: 'g1', picks: [{ ...pick, prop_id: undefined }, { ...pick, model: { probability: 0.7, mean: 25 }, prop_id: undefined }] }] });
const board = makeBoard();
ok(attachPickNotes(board, prec, { now: NOW }) === 2 && !board.games[0].picks[0].ai_note.stale && board.games[0].picks[1].ai_note.stale === true, 'board: same pick by id, a recomputed one marked stale');
const expiry = Date.parse(at) + 36 * 3600e3;
const atExpiry = makeBoard();
ok(attachPickNotes(atExpiry, prec, { now: expiry }) === 2 && atExpiry.games[0].picks[1].ai_note.stale === true, 'board: changed note still marked stale at the cutoff');
const expired = makeBoard();
ok(attachPickNotes(expired, prec, { now: expiry + 1 }) === 1 && expired.games[0].picks[1].ai_note === undefined, 'board: after the cutoff, only the matching note is shown');

// ---- pruning and spend
const old = { notes: { a: { kind: 'best', at: new Date(NOW - 3 * 86400e3).toISOString() }, b: { kind: 'pick', at: new Date(NOW - 3 * 86400e3).toISOString() }, c: { kind: 'game', at: 'bad' } } };
prune(old, NOW);
ok(!old.notes.a && old.notes.b && !old.notes.c, 'best bets kept 2 days, picks 21, unreadable dates dropped');
const usage = { dates: { '2026-12-10': { claude: { 'claude-haiku-5-5': { estimatedUsd: 1.2 }, 'claude-sonnet-5-5': { estimatedUsd: 2.3 } }, gemini: { 'gemini-3.6-flash': { tokens: 5 } } } } };
ok(Math.abs(siteUsdOn(usage, '2026-12-10') - 3.5) < 1e-9 && siteUsdOn(usage, '2026-12-09') === 0 && siteUsdOn(null, 'x') === 0, 'site spend read from ai-usage.json');
let g = spendGate({ ledger: null, siteUsage: usage, siteCap: 6, maxUsd: 0.25, now: NOW });
ok(g.room(0) && g.room(0.25) === false && g.room(0.2) && g.et === '2026-12-10', 'Sports cap holds');
g = spendGate({ ledger: null, siteUsage: { dates: { '2026-12-10': { c: { m: { estimatedUsd: 5.9995 } } } } }, siteCap: 6, maxUsd: 0.25, now: NOW });
ok(!g.room(0), 'site budget nearly spent: no call');
g = spendGate({ ledger: { days: { '2026-12-10': { usd: 0.25 } }, utc: {} }, siteUsage: null, siteCap: 6, maxUsd: 0.25, now: NOW });
ok(!g.room(0), 'Sports spent its day: no call');
ok(!spendGate({ ledger: null, siteUsage: null, siteCap: Infinity, maxUsd: 0, now: NOW }).room(0), '$0 cap = no call');
const L = addSpend(null, { et: '2026-12-10', utc: '2026-12-10', usd: 0.0004, calls: 2, kept: 1, rejected: 1, failed: 0, byKind: { best: 1 }, now: NOW });
addSpend(L, { et: '2026-12-10', utc: '2026-12-10', usd: 0.0002, calls: 1, kept: 1, rejected: 0, failed: 0, byKind: { best: 1 }, now: NOW });
addSpend(L, { et: '2026-09-01', utc: '2026-09-01', usd: 0.1, calls: 1, kept: 1, rejected: 0, failed: 0, byKind: {}, now: NOW });
ok(L.days['2026-12-10'].usd === 0.0006 && L.days['2026-12-10'].calls === 3 && L.days['2026-12-10'].by_kind.best === 2 && L.utc['2026-12-10'] === 0.0006 && !L.days['2026-09-01'], 'ledger adds up and keeps 60 days');

// ---- the writer
const objects = new Map();
const mem = { backend: 'r2', rawGet: async (k) => objects.get(k) ?? null, rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); },
  withLease: async (name, fn) => { mem.leases = (mem.leases || []).concat(name); return { busy: false, result: await fn(() => {}) }; } };
const calls = [];
const client = (reply) => ({ generateContent: async (req) => { calls.push(req); return { text: typeof reply === 'function' ? reply(req) : reply, usageMetadata: { estimatedUsd: 0.0002 } }; } });
const good = 'The lowest of 3 books gives 61%, above the 57.7% break-even.';
const items = [bi, pi, gi, si, li];
const factsFor = (req) => items.find((it) => req.contents.includes(it.facts[1])) || bi;
ok((await writeNotes({ store: mem, sport: 'nba', items, client: null })).state === 'no_key' && (await writeNotes({ store: mem, sport: 'nba', items, client: client(good), env: { SPORTS_AI_NOTES: '0' } })).state === 'off' && (await writeNotes({ store: { ...mem, backend: 'dry-run' }, sport: 'nba', items, client: client(good) })).state === 'skipped' && calls.length === 0, 'off, no key, not R2: no call');
// Each item answered from its own facts (the first number in them), the game card with a made-up name.
const reply = (req) => { const it = factsFor(req); if (it.kind === 'game') return 'Jayson Tatum is out.'; const n = (it.facts.join(' ').match(/\d+(?:\.\d+)?/) || ['3'])[0]; return `The report shows ${n} here.`; };
let r = await writeNotes({ store: mem, sport: 'nba', items: [...items, bi], client: client(reply), env: {}, now: NOW, siteUsage: usage, siteCap: 6 });
ok(r.state === 'ok' && r.items === 5 && r.wanted === 5 && calls.length === 6 && r.written === 4 && r.rejected === 1 && r.failed === 0, 'writes each item once; the made-up name is asked for once more, then rejected');
ok(r.why.name === 2 && r.saved === 0 && calls.some((c) => /An earlier paragraph for this was thrown away: it used the name "Tatum"/.test(c.contents)), 'the second ask names what was wrong');
ok(calls.every((c) => c.model === 'claude-haiku-5-5' && c.config.systemInstruction === SYSTEM_PROMPT && c.config.maxOutputTokens === 300), 'Haiku, the system prompt, 300 tokens');
const saved = JSON.parse(objects.get(sportsKey('ai-notes', { sport: 'nba' })));
ok(Object.keys(saved.notes).length === 4 && !saved.notes['game:g1'] && saved.notes[bi.key].hash === noteHash('best', bi.facts), 'saved under nba/ai-notes.json');
const ledger = JSON.parse(objects.get(sportsKey('ai-notes-usage')));
ok(ledger.days['2026-12-10'].calls === 6 && ledger.days['2026-12-10'].usd === 0.0012 && ledger.days['2026-12-10'].why.name === 2 && ledger.days['2026-12-10'].kept === 4 && ledger.days['2026-12-10'].rejected === 1, 'ledger: calls, dollars, kept, rejected and why');
ok(r.usd === 0.0012 && r.spent_today === 0.0012 && r.cap === 0.25 && mem.leases.includes('sports-ai-notes'), 'run spend and the lease');
const line = notesLine(r);
ok(/^reason paragraphs ok; 5 items/.test(line) && /thrown away: name 2/.test(line) && !/Alpha|BOS|draftkings|Tatum/i.test(line), 'public log line: counts, reasons and dollars only');
calls.length = 0;
r = await writeNotes({ store: mem, sport: 'nba', items, client: client(reply), env: {}, now: NOW + 60e3, siteUsage: usage, siteCap: 6 });
ok(r.fresh === 4 && r.wanted === 1 && calls.length === 2, 'unchanged facts: no new call (only the rejected one is tried again)');
await writeNotes({ store: mem, sport: 'nba', items, client: client(reply), env: {}, now: NOW + 120e3, siteUsage: usage, siteCap: 6 });
calls.length = 0;
r = await writeNotes({ store: mem, sport: 'nba', items, client: client(reply), env: {}, now: NOW + 180e3, siteUsage: usage, siteCap: 6 });
ok(r.wanted === 0 && r.given_up === 1 && calls.length === 0 && /1 given up until their facts change/.test(notesLine(r)), 'after three scans the same facts are not tried again');
// The second ask can rescue a paragraph.
const store2 = new Map();
const mem2 = { ...mem, rawGet: async (k) => store2.get(k) ?? null, rawPut: async (k, v) => { store2.set(k, Buffer.from(v)); } };
let asked = 0;
r = await writeNotes({ store: mem2, sport: 'nba', items: [bi], client: client(() => (asked++ ? good : 'The gap is 3.3 points.')), env: {}, now: NOW });
ok(asked === 2 && r.written === 1 && r.saved === 1 && r.rejected === 0 && r.why.number === 1 && JSON.parse(store2.get(sportsKey('ai-notes', { sport: 'nba' }))).notes[bi.key].text === good, 'a worked-out number: asked again, then kept');
// Full team names: offered in the prompt, allowed by the check, outside the hash.
const nfl = bestBetItem('nfl', { ...bet, matchup: 'KC @ BUF' });
const fullName = teamNamer('nfl');
calls.length = 0;
r = await writeNotes({ store: mem2, sport: 'nfl', items: [nfl], client: client('The Kansas City Chiefs visit Buffalo and 3 books give 61%.'), env: {}, now: NOW, teamName: fullName });
ok(r.written === 1 && calls.length === 1 && /Team names you may use: KC = Kansas City Chiefs; BUF = Buffalo Bills\./.test(calls[0].contents) && !nfl.facts.join().includes('Chiefs'), 'team names offered and allowed');
ok(checkNote('The Kansas City Chiefs visit.', nfl.facts).why === 'name' && checkNote('In Buffalo the Chiefs give 61%.', nfl.facts, [['kc', fullName('kc')], ['buf', fullName('buf')]]).ok, 'a name nobody offered is still rejected');
const sixers = [['phi', teamNamer('nba')('phi')]];
ok(checkNote('The Philadelphia 76ers give 61%.', [...bi.facts], sixers).ok && checkNote('He scored 76 of them.', [...bi.facts], sixers).why === 'number', 'the 76 in 76ers is a name, not a number');
ok(checkNote("On Wednesday the Packers face the Bills, and Jacobs' last 10 games lean over 71.5.", ['Josh Jacobs Over 71.5 rush + rec yards', 'GB @ BUF | Wed Dec 23, 8:15 PM ET', 'last 10 games: 7 of 10'], [['gb', 'Green Bay Packers'], ['buf', 'Buffalo Bills']]).ok, "a weekday the facts shorten and a name ending in s' both pass");
ok(!checkNote('The game moved to Sunday.', ['GB @ BUF | Wed Dec 23, 8:15 PM ET']).ok, 'a weekday the facts do not hold still fails');
ok(teamNamer('soccer', { teams: { 1: { code: 'ars', name: 'Arsenal' } } })('ARS') === 'Arsenal' && teamNamer('soccer', null)('ars') === null, 'soccer clubs come from the players record');
calls.length = 0;
r = await writeNotes({ store: mem, sport: 'nba', items: [moved], client: client('The books give 66% here.'), env: {}, now: NOW, siteUsage: usage, siteCap: 6 });
ok(r.written === 1 && calls.length === 1, 'changed facts: written again');
calls.length = 0;
r = await writeNotes({ store: mem, sport: 'nfl', items: [bestBetItem('nfl', bet)], client: client(good), env: {}, now: NOW, siteUsage: { dates: { '2026-12-10': { c: { m: { estimatedUsd: 6 } } } } }, siteCap: 6 });
ok(r.state === 'ok' && r.capped === 1 && calls.length === 0, 'the site budget spent: nothing called');
r = await writeNotes({ store: mem, sport: 'nfl', items: [bestBetItem('nfl', bet)], client: client(good), env: { SPORTS_AI_MAX_USD: '0' }, now: NOW });
ok(r.capped === 1 && calls.length === 0, 'Sports cap 0: nothing called');
const many = Array.from({ length: 40 }, (_, i) => bestBetItem('mlb', { ...bet, label: 'Player ' + i + ' More than 1.5 hits' }));
r = await writeNotes({ store: mem, sport: 'mlb', items: many, client: client('Fine here.'), env: {}, now: NOW });
ok(r.written === 30 && r.capped === 10 && calls.length === 30, '30 calls a run at most');
calls.length = 0;
const boom = { generateContent: async () => { throw new Error('529 overloaded'); } };
r = await writeNotes({ store: mem, sport: 'soccer', items: [bestBetItem('soccer', bet)], client: boom, env: {}, now: NOW });
ok(r.state === 'ok' && r.failed === 1 && r.written === 0 && r.errors.error === undefined && r.errors.Error === 1 && /1 failed \(Error 1\)/.test(notesLine(r)), 'a failed call is counted by kind, never thrown');
ok(errorKind({ status: 429, message: 'secret' }) === 'HTTP 429' && errorKind(new DOMException('x', 'TimeoutError')) === 'timeout' && errorKind({ name: 'bad name 1' }) === 'error', 'the kind of a failure never carries its message');
ok(/unavailable \(TypeError\)/.test(notesLine({ state: 'unavailable', error: 'TypeError' })), 'a crashed pass says what kind of error it was');
ok((await writeNotes({ store: { ...mem, withLease: async () => ({ busy: true }) }, sport: 'nba', items: [moved], client: client('x'), env: {}, now: NOW })).state === 'busy', 'lease busy');
ok((await writeNotes({ store: { ...mem, rawGet: async () => { throw new Error('down'); } }, sport: 'nba', items, client: client('x'), env: {}, now: NOW })).state, 'a store failure does not throw');

// ---- collectors
const load = recordLoader(mem);
objects.set(sportsKey('status', { sport: 'nba' }), Buffer.from(JSON.stringify({ seasons: [2026] })));
objects.set(sportsKey('prop-record', { sport: 'nba', season: 2026 }), Buffer.from(JSON.stringify({ picks: [pick, { ...pick, prop_id: 'old', game_start_utc: '2026-12-09T00:30:00Z' }, { ...pick, prop_id: 'far', game_start_utc: '2026-12-14T00:30:00Z' }] })));
const pitems = await pickItems({ load: recordLoader(mem), sport: 'nba', now: NOW });
ok(pitems.length === 1 && pitems[0].key === pi.key, 'issued picks: only games within 36 hours');
ok(bestBetItems('nba', { lists: { player: Array.from({ length: 15 }, (_, i) => ({ ...bet, label: 'L' + i })), total: [{ list: 'total', game_id: 'g1', label: 'Over 220.5', why: [] }] } }).length === 11, 'best bets: 10 player lines + the totals');
ok((await gameItems({ slateGameDay: async () => ({ games: [card, { game_id: 'g2' }] }), ctx: {}, sport: 'nba' })).length === 1 && (await gameItems({ slateGameDay: async () => { throw new Error('x'); }, ctx: {}, sport: 'nba' })).length === 0
  && (await gameItems({ slateGameDay: () => new Promise(() => {}), ctx: {}, sport: 'nba', ms: 20 })).length === 0, 'game day: cards, errors and a slow build');
const slRec = { lags: [JSON.parse(JSON.stringify(lag)), { ...lag, key: 'closed', closed: true }] };
const slNotes = { notes: { [li.key]: { hash: noteHash('sleeper', li.facts), text: 'Sleeper paragraph.', at, model: AI_NOTES_MODEL } } };
ok(applySleeperNotes(slRec, slNotes, 'nba', names) === 1 && slRec.lags[0].ai_note.text === 'Sleeper paragraph.' && !slRec.lags[1].ai_note && applySleeperNotes(slRec, slNotes, 'nba', names) === 0, 'Sleeper flag gets its paragraph once');
slRec.lags[0].after = { pp_moved_utc: 'x', pp_line: 19.5 };
ok(applySleeperNotes(slRec, slNotes, 'nba', names) === 1 && !slRec.lags[0].ai_note, 'the flag moved on: the paragraph comes off');
void load;

// ---- the MCP may read the paragraphs (and the book study it summarizes), never write
const ro = sportsReadOnlyStore({ backend: 'r2', rawGet: async () => null });
for (const k of [sportsKey('ai-notes', { sport: 'nba' }), sportsKey('book-study', { sport: 'nba' }), sportsKey('book-accuracy', { sport: 'nfl' })]) ok((await ro.rawGet(k)) === null, 'MCP reads ' + k.split('/').slice(-2).join('/'));
await assert.rejects(() => ro.rawGet(sportsKey('ai-notes-usage')));
await assert.rejects(() => ro.rawPut(sportsKey('ai-notes', { sport: 'nba' }), '{}'));
passed += 2;

// ---- wiring
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_AI_NOTES", scope: "site"/.test(settings) && /SPORTS_AI_NOTES: "0"/.test(settings) && /"SPORTS_AI_NOTES"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch');
const scan = read('./refresh-sports-props.mjs');
// The scan's loader hands back deep-frozen shared records (read-cache.mjs,
// 2026-12-18): the paragraphs go onto a fresh copy of sleeper.json, never the
// loaded one (on Dec 18 every NBA and NFL pass failed on this).
ok(/const fresh = await readSportsJson\(store, sportsKey\('sleeper'/.test(scan) && !/const fresh = await load\('sleeper'/.test(scan), 'the props scan edits a fresh copy of sleeper.json, not the shared frozen one');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_AI_NOTES'/.test(scan) && /writeNotes\(/.test(scan) && /applySleeperNotes\(/.test(scan) && /notesLine\(/.test(scan), 'the props scan writes the paragraphs');
const wf = read('../.github/workflows/sports-props.yml');
ok(/ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}/.test(wf) && /SPORTS_AI_MAX_USD/.test(wf), 'workflow passes the key and the cap');
ok(/ai_note/.test(read('../lib/mcp/sports-more-tools.mjs')) && /ai_note/.test(read('../lib/mcp/sports-books-tools.mjs')) && !/generateContent|createInsightClient/.test(read('../lib/mcp/sports-more-tools.mjs') + read('../lib/mcp/sports-books-tools.mjs') + read('../lib/sports/http.mjs')), 'the MCP and the route only read saved text');
ok(/aiNoteHtml/.test(read('../scripts/render/sports-client.mjs')) && /\.sp-ai-note/.test(read('../scripts/render/sports-css.mjs')), 'the page shows them');

console.log(`sports-ai-notes smoke: ${passed} checks passed`);
await import('./sports-distribution-smoke.mjs');
