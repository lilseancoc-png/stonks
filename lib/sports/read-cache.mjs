// Cross-request cache of parsed Sports records (2026-12-18).
//
// Why: Vercel bills Fluid Active CPU, and the free plan allows 4 CPU-hours a
// month. Every Sports page view, tab click and Sports MCP call read its
// records fresh and ran JSON.parse on them (a season of player games is
// megabytes), so the same unchanged bytes were parsed again on every
// request. A warm Fluid instance serves many requests, so this keeps the
// parsed copy and reuses it while the stored bytes are unchanged.
//
// Never stale: every read still fetches the record's bytes from the store
// and reuses the parsed copy only when they are byte-for-byte the same
// (Buffer.equals, a memory compare far cheaper than a parse). A job that
// rewrites a record is seen on the very next read.
//
// Shared objects: a cached record is handed to many requests, so it is
// deep-frozen. Code that edits a loaded record in place fails loudly instead
// of quietly changing the copy other requests see. Read-modify-write paths
// (ingest, journal, line history) keep calling readSportsJson, which always
// returns a fresh, unfrozen object; only recordLoader (read-only views and
// MCP reads) uses this cache.
//
// Bounded: at most CACHE_MAX_BYTES of source bytes per store (least recently
// used first out), records over ENTRY_MAX_BYTES are parsed and not kept.
// Kill switch: SPORTS_READ_CACHE=0.
//
// Hourly read (owner's call, 2026-12-18): within SPORTS_READ_TTL_MS (default
// one hour) of the last fetch, a read-only view reuses the cached record
// without fetching it from the store at all, so Sports pages and MCP reads may
// show data up to an hour old. A write through writeSportsJson in the same
// instance drops its key at once. SPORTS_READ_TTL_MS=0 goes back to checking
// the bytes on every read. The hour applies on Vercel (VERCEL=1) or when
// SPORTS_READ_TTL_MS is set; local runs and tests keep checking bytes,
// since tests rewrite records directly and read them back at once.
//
// MCP wrappers (2026-12-20): the MCP builds a new read-only wrapper around the
// datastore on every call (lib/mcp/read-only-store.mjs), and a cache keyed by
// the wrapper never hit, so every MCP Sports call parsed its records again.
// A wrapper registered with shareReadCache uses the cache of the store it
// wraps (one cache per instance, shared with the Sports pages, which run in
// the same function), but only for the keys the wrapper itself may read: a
// key it refuses never touches the shared cache, so its read guard still runs.

export const CACHE_MAX_BYTES = 96 * 1024 * 1024;
export const ENTRY_MAX_BYTES = 24 * 1024 * 1024;
export const DEFAULT_TTL_MS = 60 * 60 * 1000;

export function sportsReadTtlMs(env = process.env) {
  const raw = env?.SPORTS_READ_TTL_MS;
  if (raw == null || raw === '') return String(env?.VERCEL ?? '') === '1' ? DEFAULT_TTL_MS : 0;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_TTL_MS;
}

// The cached value when it was fetched within the TTL, else undefined.
export function freshCached(store, key, { env = process.env, now = Date.now() } = {}) {
  if (!sportsReadCacheOn(env) || !store || typeof store !== 'object') return undefined;
  const ttl = sportsReadTtlMs(env);
  if (!(ttl > 0)) return undefined;
  const owner = cacheOwner(store, key);
  if (!owner) return undefined;
  const c = caches.get(owner);
  const hit = c?.map.get(key);
  if (!hit || !(now - hit.fetchedAt < ttl)) return undefined;
  c.map.delete(key); c.map.set(key, hit);
  stats.fresh++;
  return hit.value;
}

// Drop one key (after a write in this instance).
export function forgetCached(store, key) {
  const owner = store && typeof store === 'object' ? cacheOwner(store, key) : null;
  const c = owner ? caches.get(owner) : null;
  const hit = c?.map.get(key);
  if (!hit) return;
  c.map.delete(key);
  c.bytes -= hit.bytes.length;
}

const caches = new WeakMap(); // store object -> Map(key -> { bytes, value })
const stats = { hits: 0, misses: 0, bypass: 0, fresh: 0 };
const shared = new WeakMap(); // wrapper -> { store, allows(key) } (shareReadCache)

// Let a read-only wrapper use the cache of the store it wraps, for the keys
// allows(key) accepts (the same keys the wrapper's rawGet lets through).
// Returns the wrapper. The link stays private to this module, so nothing
// can reach the wrapped store through it.
export function shareReadCache(wrapper, store, allows) {
  if (!wrapper || typeof wrapper !== 'object' || !store || typeof store !== 'object' || wrapper === store || typeof allows !== 'function') return wrapper;
  const inner = shared.get(store);
  shared.set(wrapper, { store: inner ? inner.store : store, allows: inner ? (k) => allows(k) && inner.allows(k) : allows });
  return wrapper;
}

// The object whose cache serves this key: the wrapped store for a registered
// wrapper and a key it may read, null for a key it refuses, else the store.
function cacheOwner(store, key) {
  const link = shared.get(store);
  if (!link) return store;
  return link.allows(key) ? link.store : null;
}

export function sportsReadCacheOn(env = process.env) {
  return String(env?.SPORTS_READ_CACHE ?? '1') !== '0';
}

export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) deepFreeze(value[i]);
  } else {
    for (const k of Object.keys(value)) deepFreeze(value[k]);
  }
  return value;
}

function cacheFor(store) {
  let c = caches.get(store);
  if (!c) { c = { map: new Map(), bytes: 0 }; caches.set(store, c); }
  return c;
}

function evict(c, maxBytes) {
  for (const [k, e] of c.map) {
    if (c.bytes <= maxBytes) break;
    c.map.delete(k);
    c.bytes -= e.bytes.length;
  }
}

// parse(bytes) -> value. Returns the shared frozen value when the bytes match
// the cached copy, otherwise parses, freezes, keeps and returns it.
export function cachedParse(store, key, bytes, parse, { env = process.env, maxBytes = CACHE_MAX_BYTES, now = Date.now() } = {}) {
  const owner = store && typeof store === 'object' ? cacheOwner(store, key) : null;
  if (!sportsReadCacheOn(env) || !owner || bytes.length > ENTRY_MAX_BYTES) {
    stats.bypass++;
    return parse(bytes);
  }
  const c = cacheFor(owner);
  const hit = c.map.get(key);
  if (hit && hit.bytes.length === bytes.length && hit.bytes.equals(bytes)) {
    // Refresh its place in the least-recently-used order.
    c.map.delete(key); c.map.set(key, hit);
    hit.fetchedAt = now;
    stats.hits++;
    return hit.value;
  }
  stats.misses++;
  const value = deepFreeze(parse(bytes));
  if (hit) { c.map.delete(key); c.bytes -= hit.bytes.length; }
  const kept = Buffer.from(bytes); // own copy: the caller's buffer may be reused
  c.map.set(key, { bytes: kept, value, fetchedAt: now });
  c.bytes += kept.length;
  evict(c, maxBytes);
  return value;
}

export function sportsReadCacheStats() {
  return { ...stats };
}

export function clearSportsReadCache(store) {
  if (store) caches.delete(store);
}
