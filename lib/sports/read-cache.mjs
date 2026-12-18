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

export const CACHE_MAX_BYTES = 96 * 1024 * 1024;
export const ENTRY_MAX_BYTES = 24 * 1024 * 1024;

const caches = new WeakMap(); // store object -> Map(key -> { bytes, value })
const stats = { hits: 0, misses: 0, bypass: 0 };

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
export function cachedParse(store, key, bytes, parse, { env = process.env, maxBytes = CACHE_MAX_BYTES } = {}) {
  if (!sportsReadCacheOn(env) || !store || typeof store !== 'object' || bytes.length > ENTRY_MAX_BYTES) {
    stats.bypass++;
    return parse(bytes);
  }
  const c = cacheFor(store);
  const hit = c.map.get(key);
  if (hit && hit.bytes.length === bytes.length && hit.bytes.equals(bytes)) {
    // Refresh its place in the least-recently-used order.
    c.map.delete(key); c.map.set(key, hit);
    stats.hits++;
    return hit.value;
  }
  stats.misses++;
  const value = deepFreeze(parse(bytes));
  if (hit) { c.map.delete(key); c.bytes -= hit.bytes.length; }
  const kept = Buffer.from(bytes); // own copy: the caller's buffer may be reused
  c.map.set(key, { bytes: kept, value });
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
