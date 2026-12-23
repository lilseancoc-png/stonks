// PropLine request budget smoke (lib/sports/propline-budget.mjs, 2026-12-22).
// Offline: the day's count decides what a scheduled scan leaves out, each
// sport's own requests are counted and kept per UTC day in the feed-health
// record, and loadPropSources leaves out the extra-books request when told
// to. Run by sports-props-smoke.
import assert from 'node:assert/strict';
import { budgetFor, partsAfterBudget, budgetLine, keyUsedToday, PROPLINE_BUDGET } from '../lib/sports/propline-budget.mjs';
import { foldFeedHealth, feedHealthView } from '../lib/sports/feed-health.mjs';
import { loadPropSources, loadPropSourcesWithRetry } from '../lib/sports/prop-sources.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const NOW = Date.parse('2026-12-22T21:00:00Z');
const DAY = '2026-12-22';
const rec = (bySport) => ({ schema_version: 1, sports: Object.fromEntries(Object.entries(bySport).map(([s, v]) => [s, {
  propline: { day: v.day || DAY, used: v.used, limit: v.limit ?? 1000 }, ...(v.spent != null ? { propline_spent: { day: v.day || DAY, n: v.spent } } : {}) }])) });

// ---- levels
ok(budgetFor(null, 'nba', { now: NOW }).level === 'ok' && budgetFor(null, 'nba', { now: NOW }).used === null, 'no record yet: every read');
ok(budgetFor(rec({ nba: { used: 500, spent: 120 } }), 'nba', { now: NOW }).level === 'ok', '50% of the day: every read');
const t = budgetFor(rec({ nba: { used: 760, spent: 150 }, nfl: { used: 740 } }), 'nfl', { now: NOW });
ok(t.level === 'tight' && t.drop.join() === 'extra_books' && t.used === 760, `75%+ (the highest sport's count, ${t.used}): no extra-books request`);
const low = budgetFor(rec({ nba: { used: 890 } }), 'nba', { now: NOW });
ok(low.level === 'low' && low.drop.includes('game_lines') && !low.drop.includes('lineups') && !low.skip_all, '88%+: no game lines either; the scan still reads');
ok(budgetFor(rec({ nba: { used: 890 } }), 'nba', { now: NOW, research: true }).skip_all, '88%+: the NBA research collector reads nothing');
ok(!budgetFor(rec({ nba: { used: 800 } }), 'nba', { now: NOW, research: true }).skip_all, 'the research collector still reads at 80%');
const stop = budgetFor(rec({ nba: { used: 960 } }), 'mlb', { now: NOW });
ok(stop.level === 'stop' && stop.drop.join() === 'extra_books,game_lines,lineups', '95%+: also no lineups');
ok(partsAfterBudget(['lines', 'injuries', 'reference', 'game_lines', 'lineups'], stop).join() === 'lines,injuries,reference', 'lines, injuries and player prices are never left out');
// A sport past its own share gives up its extra books only once the key is past 60%.
const over = budgetFor(rec({ nba: { used: 650, spent: 360 } }), 'nba', { now: NOW });
ok(over.over && over.allowance === 350 && over.level === 'tight' && over.drop.join() === 'extra_books', `NBA past its share (360 of 350) with the key at 65%: no extra books`);
ok(budgetFor(rec({ nba: { used: 550, spent: 360 } }), 'nba', { now: NOW }).level === 'ok', 'past its share with the key at 55%: other sports\u2019 room is free to use');
// Yesterday's counts do not count today; a limit header wins over the default.
ok(budgetFor(rec({ nba: { used: 990, spent: 500, day: '2026-12-21' } }), 'nba', { now: NOW }).level === 'ok', 'yesterday\u2019s count is not today\u2019s');
ok(keyUsedToday(rec({ nba: { used: 900, limit: 5000 } }), NOW).limit === 5000 && budgetFor(rec({ nba: { used: 900, limit: 5000 } }), 'nba', { now: NOW }).level === 'ok', 'a bigger limit from PropLine\u2019s header is used');
ok(budgetFor(rec({ nba: { used: 990 } }), 'nba', { now: NOW, env: { SPORTS_PROPLINE_BUDGET: '0' } }).level === 'off' && budgetFor(rec({ nba: { used: 990 } }), 'nba', { now: NOW, env: { SPORTS_PROPLINE_BUDGET: '0' } }).drop.length === 0, 'switch off: every read');
ok(Math.round(Object.values(PROPLINE_BUDGET.shares).reduce((a, b) => a + b, 0) * 100) === 90, 'the shares leave 10% for the board, the MCP and research');
ok(/PropLine budget tight \(key 760\/1000 today, nfl 0\/250\); left out extra_books/.test(budgetLine('nfl', t)), 'one log line, counts only: ' + budgetLine('nfl', t));

// ---- feed health keeps each sport's own requests per UTC day
{
  let r = foldFeedHealth(null, 'nba', { propline_quota: { used: 100, limit: 1000 }, propline_requests: 5, propline_budget: { level: 'ok', drop: [] } }, NOW);
  r = foldFeedHealth(r, 'nba', { propline_quota: { used: 110, limit: 1000 }, propline_requests: 4, propline_budget: { level: 'tight', drop: ['extra_books'] } }, NOW + 3600000);
  r = foldFeedHealth(r, 'nfl', { propline_quota: { used: 115, limit: 1000 }, propline_requests: 3 }, NOW + 3600000);
  ok(r.sports.nba.propline_spent.n === 9 && r.sports.nfl.propline_spent.n === 3, 'each scan\u2019s requests add up per sport');
  ok(r.sports.nba.propline_budget.level === 'tight' && r.sports.nba.propline_budget.drop[0] === 'extra_books', 'the newest budget level is kept');
  const next = foldFeedHealth(structuredClone(r), 'nba', { propline_quota: { used: 6, limit: 1000 }, propline_requests: 6 }, Date.parse('2026-12-23T00:10:00Z'));
  ok(next.sports.nba.propline_spent.n === 6 && next.sports.nba.propline_spent.day === '2026-12-23', 'a new UTC day starts at zero');
  ok(budgetFor(r, 'nba', { now: NOW + 3600000 }).spent === 9, 'the budget reads the sport\u2019s own count');
  const v = feedHealthView(r, NOW + 3600000);
  ok(v.propline_by_sport.nba.requests_today === 9 && v.propline_by_sport.nba.budget === 'tight' && v.propline_by_sport.nfl.requests_today === 3, 'the MCP data health read shows each sport\u2019s requests today and its budget level');
  const legacy = foldFeedHealth({ schema_version: 1, sports: { nba: { scanned_utc: new Date(NOW).toISOString(), states: {} } } }, 'nba', { propline_quota: { used: 50 } }, NOW);
  ok(legacy.sports.nba.propline_spent.n === 0, 'a record written before, or a load that sent nothing, counts 0');
}

// ---- loadPropSources counts its PropLine requests and can leave out the extra books
{
  const at = new Date(NOW - 60000).toISOString();
  const event = { id: 'e1', sport_key: 'basketball_nba', commence_time: new Date(NOW + 3 * 3600000).toISOString(), home_team: 'Boston Celtics', away_team: 'New York Knicks', bookmakers: [] };
  const calls = [];
  const fetcher = async (url) => {
    const u = String(url);
    if (!u.includes('prop-line')) { calls.push('other'); return new Response(JSON.stringify({ status: 'success', timestamp: at, injuries: [] })); }
    const books = new URL(u).searchParams.get('bookmakers') || '';
    calls.push(u.includes('/lineups') ? 'lineups' : u.includes('/injuries') ? 'official' : books.includes('prizepicks') ? 'lines' : books.includes('underdog') ? 'extra' : (new URL(u).searchParams.get('markets') || '').includes('spreads') ? 'games' : 'books');
    if (u.includes('/lineups')) return new Response(JSON.stringify({ data: [] }));
    if (u.includes('/injuries')) return new Response(JSON.stringify({ data: [] }));
    return new Response(JSON.stringify([event]), { headers: { 'x-daily-used': String(300 + calls.length), 'x-daily-limit': '1000' } });
  };
  const env = { PROPLINE_API_KEY: 'fixture-secret', SPORTS_NBA_OFFICIAL_INJURIES: '0' };
  const parts = ['lines', 'injuries', 'reference', 'game_lines', 'lineups'];
  const all = await loadPropSources({ sport: 'nba', now: NOW, env, fetchImpl: fetcher, parts });
  const sentAll = calls.filter((c) => c !== 'other');
  ok(all.propline_requests === sentAll.length && sentAll.includes('extra') && sentAll.includes('lineups'), `every PropLine request is counted (${all.propline_requests}: ${sentAll.join(',')})`);
  calls.length = 0;
  const tight = await loadPropSources({ sport: 'nba', now: NOW, env, fetchImpl: fetcher, parts, skip: ['extra_books'] });
  const sentTight = calls.filter((c) => c !== 'other');
  ok(!sentTight.includes('extra') && tight.propline_requests === sentAll.length - 1 && tight.skipped_reads?.[0] === 'extra_books', 'skip extra_books: one request fewer, and it says so');
  ok(tight.reference?.state === 'ok' && tight.lines?.state === 'ok' && !tight.reference?.extra_books, 'the player prices and lines still read; no extra-books note');
  calls.length = 0;
  const lowRead = await loadPropSources({ sport: 'nba', now: NOW, env, fetchImpl: fetcher, parts: partsAfterBudget(parts, { drop: ['extra_books', 'game_lines'] }), skip: ['extra_books'] });
  ok(!calls.includes('games') && lowRead.reference?.game_lines_state === 'skipped', 'low: no game-lines request; the game lines read as skipped');
  // The retry adds the second read's requests.
  let n = 0;
  const flaky = async (url) => { n++; if (String(url).includes('prizepicks') && n < 3) return new Response('', { status: 503 }); return fetcher(url); };
  calls.length = 0;
  const retried = await loadPropSourcesWithRetry({ sport: 'nba', parts: ['lines', 'injuries'], skip: ['extra_books'], waitMs: 0, sleep: async () => {},
    load: (args) => loadPropSources({ ...args, env, fetchImpl: flaky }) });
  ok(retried.retried.includes('lines') && retried.sources.propline_requests === 2, `a retried read counts both requests (${retried.sources.propline_requests})`);
  // Official injury report (PropLine's feed) counts too when it is on.
  calls.length = 0;
  const withOfficial = await loadPropSources({ sport: 'nba', now: NOW, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: fetcher, parts: ['injuries'] });
  ok(calls.includes('official') && withOfficial.propline_requests === 1, `the official injury report request is counted (${withOfficial.propline_requests}: ${calls.join(',')})`);
}

console.log(`sports PropLine budget smoke: ${passed} checks passed`);
