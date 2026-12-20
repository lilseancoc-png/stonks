// The cross-request Sports record cache (lib/sports/read-cache.mjs,
// 2026-12-18): unchanged bytes reuse one frozen parsed copy, changed bytes
// are seen on the next read, stores never share entries, the size cap holds,
// and SPORTS_READ_CACHE=0 turns it off. The hourly read (SPORTS_READ_TTL_MS)
// is checked at the end; the byte checks run with it off. Last, the MCP's
// per-call read-only wrappers (2026-12-20): they share the wrapped store's
// cache, a key a wrapper refuses never comes from it, and a payout-log append
// through the MCP writer is seen by the next MCP read.
import assert from 'node:assert/strict';
import { cachedParse, deepFreeze, sportsReadCacheStats, sportsReadTtlMs, freshCached, CACHE_MAX_BYTES, DEFAULT_TTL_MS } from '../lib/sports/read-cache.mjs';
import { readSportsJsonShared, readSportsJson, writeSportsJson, sportsKey } from '../lib/sports/store.mjs';
import { recordLoader } from '../lib/sports/http.mjs';

process.env.SPORTS_READ_TTL_MS = '0';
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };

function fakeStore(initial = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(JSON.stringify(v))]));
  let reads = 0;
  return {
    backend: 'memory',
    rawGet: async (k) => { reads++; return data.has(k) ? Buffer.from(data.get(k)) : null; },
    rawPut: async (k, b) => { data.set(k, Buffer.from(b)); },
    reads: () => reads,
  };
}

const key = sportsKey('players', { sport: 'nba' });
const s1 = fakeStore({ [key]: { players: [{ id: 'a', name: 'A' }] } });

// Same bytes, same frozen object across loaders (requests).
const a = await recordLoader(s1)('players', { sport: 'nba' });
const b = await recordLoader(s1)('players', { sport: 'nba' });
ok(a === b, 'unchanged bytes reuse the parsed record across requests');
ok(Object.isFrozen(a) && Object.isFrozen(a.players) && Object.isFrozen(a.players[0]), 'the shared record is deep-frozen');
assert.throws(() => { a.players.push({}); }, TypeError); checks++;
ok(s1.reads() === 2, 'every read still asks the store (never stale)');

// A rewrite is seen on the next read.
await s1.rawPut(key, JSON.stringify({ players: [{ id: 'b', name: 'B' }] }));
const c = await recordLoader(s1)('players', { sport: 'nba' });
ok(c !== a && c.players[0].id === 'b', 'changed bytes are parsed again');

// readSportsJson (read-modify-write paths) still returns a fresh, editable object.
const fresh = await readSportsJson(s1, key);
ok(!Object.isFrozen(fresh) && fresh !== c, 'readSportsJson stays uncached and editable');
fresh.players.push({ id: 'x' });
ok((await readSportsJsonShared(s1, key)).players.length === 1, 'editing a fresh copy never touches the shared one');

// Stores do not share entries.
const s2 = fakeStore({ [key]: { players: [{ id: 'a', name: 'A' }] } });
const d = await recordLoader(s2)('players', { sport: 'nba' });
ok(d !== a, 'each store has its own cache');

// Missing records stay null.
ok((await recordLoader(s1)('model', { sport: 'nba' })) === null, 'a missing record is null');

// Kill switch.
const off = { SPORTS_READ_CACHE: '0' };
const buf = Buffer.from('{"x":1}');
const o1 = cachedParse(s1, 'k-off', buf, (x) => JSON.parse(x), { env: off });
const o2 = cachedParse(s1, 'k-off', buf, (x) => JSON.parse(x), { env: off });
ok(o1 !== o2 && !Object.isFrozen(o1), 'SPORTS_READ_CACHE=0 parses every time and does not freeze');

// Size cap: least recently used entries leave first.
const s3 = {};
const big = Buffer.alloc(1024, 32); // 1 KB of spaces around a value
const mk = (n) => Buffer.concat([Buffer.from(String(n)), big]);
const first = cachedParse(s3, 'k1', mk(1), (x) => JSON.parse(x), { maxBytes: 2500 });
cachedParse(s3, 'k2', mk(2), (x) => JSON.parse(x), { maxBytes: 2500 });
cachedParse(s3, 'k3', mk(3), (x) => JSON.parse(x), { maxBytes: 2500 });
const before = sportsReadCacheStats().misses;
cachedParse(s3, 'k1', mk(1), (x) => JSON.parse(x), { maxBytes: 2500 });
ok(sportsReadCacheStats().misses === before + 1, 'the oldest entry was evicted past the cap');
ok(first === 1 && CACHE_MAX_BYTES > 0, 'parsed primitives come back as is');

// deepFreeze leaves primitives alone and handles nesting.
ok(deepFreeze(5) === 5 && Object.isFrozen(deepFreeze({ a: [{ b: 1 }] }).a[0]), 'deepFreeze freezes nested values');

// Hourly read: within the TTL a read skips the store entirely.
ok(sportsReadTtlMs({ VERCEL: '1' }) === DEFAULT_TTL_MS && DEFAULT_TTL_MS === 3600000, 'on Vercel the default is one hour');
ok(sportsReadTtlMs({}) === 0, 'off Vercel (tests, local runs) bytes are checked on every read');
ok(sportsReadTtlMs({ SPORTS_READ_TTL_MS: '0' }) === 0 && sportsReadTtlMs({ SPORTS_READ_TTL_MS: 'x' }) === DEFAULT_TTL_MS, 'the TTL setting parses safely');
process.env.SPORTS_READ_TTL_MS = String(DEFAULT_TTL_MS);
const s4 = fakeStore({ [key]: { players: [{ id: 'a' }] } });
const h1 = await recordLoader(s4)('players', { sport: 'nba' });
const h2 = await recordLoader(s4)('players', { sport: 'nba' });
ok(h1 === h2 && s4.reads() === 1, 'a second read within the hour does not touch the store');
await s4.rawPut(key, JSON.stringify({ players: [{ id: 'z' }] }));
ok((await recordLoader(s4)('players', { sport: 'nba' })).players[0].id === 'a', 'an outside rewrite waits for the hour to pass');
ok(freshCached(s4, key, { now: Date.now() + DEFAULT_TTL_MS + 1 }) === undefined, 'past the hour the entry is not fresh');
await writeSportsJson(s4, key, { players: [{ id: 'w' }] });
ok((await recordLoader(s4)('players', { sport: 'nba' })).players[0].id === 'w', 'a write in this instance is seen at once');
ok(freshCached(s4, key, { env: { SPORTS_READ_CACHE: '0', SPORTS_READ_TTL_MS: '3600000' } }) === undefined, 'the kill switch also turns off the hourly read');
delete process.env.SPORTS_READ_TTL_MS;

// MCP wrappers: a new wrapper on every call still reuses the parsed record.
const { sportsReadOnlyStore, sportsPayoutLogWriter, PAYOUT_LOG_KEY } = await import('../lib/mcp/read-only-store.mjs');
const s5 = fakeStore({ [key]: { players: [{ id: 'm' }] } });
const hitsBefore = sportsReadCacheStats().hits;
const m1 = await recordLoader(sportsReadOnlyStore(s5))('players', { sport: 'nba' });
const m2 = await recordLoader(sportsReadOnlyStore(s5))('players', { sport: 'nba' });
ok(m1 === m2 && sportsReadCacheStats().hits === hitsBefore + 1, 'two MCP calls (two wrappers) reuse one parsed record');
ok((await recordLoader(s5)('players', { sport: 'nba' })) === m1, 'Sports pages and MCP calls in one instance share the cache');
ok(Object.isFrozen(m1) && Object.isFrozen(m1.players[0]), 'the shared record stays deep-frozen for MCP calls');
ok(s5.reads() === 3, 'with the hourly read off every MCP read still asks the store');

// The wrapper's read guard still runs, also within the hour: a key it
// refuses is never served from what the site path cached.
const hidden = sportsKey('players', { sport: 'nba' }).replace(/players\.json$/, 'research/2026/game-1.json');
for (const ttl of ['0', String(DEFAULT_TTL_MS)]) {
  process.env.SPORTS_READ_TTL_MS = ttl;
  const s = fakeStore({ [hidden]: { inputs: 1 } });
  ok((await readSportsJsonShared(s, hidden)).inputs === 1, `the site path reads and caches a key the MCP may not read (ttl ${ttl})`);
  await assert.rejects(readSportsJsonShared(sportsReadOnlyStore(s), hidden), (e) => e.code === 'READ_ONLY'); checks++;
  ok(freshCached(sportsReadOnlyStore(s), hidden) === undefined, `a refused key never comes from the shared cache (ttl ${ttl})`);
}

// Within the hour, a payout-log append through the MCP writer drops the
// cached log, so the next MCP read sees the new record.
process.env.SPORTS_READ_TTL_MS = String(DEFAULT_TTL_MS);
const s6 = Object.assign(fakeStore({ [PAYOUT_LOG_KEY]: { records: [{ id: 1 }] } }), { withLease: async (_name, fn) => fn() });
const l1 = await recordLoader(sportsReadOnlyStore(s6))('payout-log');
await writeSportsJson(sportsPayoutLogWriter(s6), PAYOUT_LOG_KEY, { records: [{ id: 1 }, { id: 2 }] });
const l2 = await recordLoader(sportsReadOnlyStore(s6))('payout-log');
ok(l1.records.length === 1 && l2.records.length === 2, 'a payout-log append is seen by the next MCP read');
ok((await recordLoader(sportsReadOnlyStore(s6))('payout-log')) === l2, 'and is cached again after that read');
delete process.env.SPORTS_READ_TTL_MS;

console.log(`Sports read cache smoke passed (${checks} checks).`);
