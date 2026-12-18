// The cross-request Sports record cache (lib/sports/read-cache.mjs,
// 2026-12-18): unchanged bytes reuse one frozen parsed copy, changed bytes
// are seen on the next read, stores never share entries, the size cap holds,
// and SPORTS_READ_CACHE=0 turns it off.
import assert from 'node:assert/strict';
import { cachedParse, deepFreeze, sportsReadCacheStats, CACHE_MAX_BYTES } from '../lib/sports/read-cache.mjs';
import { readSportsJsonShared, readSportsJson, sportsKey } from '../lib/sports/store.mjs';
import { recordLoader } from '../lib/sports/http.mjs';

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

console.log(`Sports read cache smoke passed (${checks} checks).`);
