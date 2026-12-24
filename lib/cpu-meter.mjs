// Server time meter (2026-12-24): how much CPU each part of the site uses on
// Vercel, so the free plan's 4 hours a month (Fluid Active CPU) is never used
// up by surprise again. Vercel paused the site for that on 2026-12-17 and its
// usage page is not readable from here.
//
// Every function's handler is wrapped in metered(part, handler). When a
// request ends, the CPU this instance used since the last one (cold start
// included) is added to that request's part. The totals go to one small
// private R2 object per instance and day, after the response is sent: on the
// first request, then after every half second of new CPU or five minutes.
// The Update Checker job adds the objects up (lib/server-time.mjs).
//
// It must never change an answer: a pass-through off Vercel, every error is
// swallowed, and CPU_METER=0 in the Vercel env turns it off. Nothing about a
// visitor is kept: only part names, counts and milliseconds.
export const CPU_METER_PREFIX = "_stonks/cpu-meter/v1/";
const FIRST_MS = 80, NEXT_MS = 500, MAX_AGE_MS = 5 * 60000, RETRY_MS = 60000, MAX_PARTS = 40;
const PART_RE = /^[a-z][a-z0-9 -]{0,30}$/;
const WAIT = Symbol.for("@vercel/request-context");
const NESTED = Symbol("cpu-metered");

const usedMs = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
const meterOn = (env) => !!(env.VERCEL || env.VERCEL_ENV) && env.CPU_METER !== "0";

export function createMeter({ env = process.env, cpu = usedMs, now = Date.now, loadStore = async () => (await import("./datastore.mjs")).store, id = null, waitUntil = (p) => globalThis[WAIT]?.get?.()?.waitUntil?.(p) } = {}) {
  let last = 0, savedAt = 0, failedAt = -RETRY_MS, everSaved = false, busy = false, day = null, name = id;
  let saved = Object.create(null), pending = Object.create(null);
  const add = (into, parts) => { for (const [part, [n, ms]] of Object.entries(parts)) { const row = into[part] || (into[part] = [0, 0]); row[0] += n; row[1] += ms; } return into; };

  async function save(at) {
    const today = new Date(at).toISOString().slice(0, 10), moved = pending;
    if (day !== today) { day = today; saved = Object.create(null); }
    pending = Object.create(null);
    try {
      const store = await loadStore();
      if (store?.backend !== "r2") return;
      const total = add(add(Object.create(null), saved), moved);
      name ||= `${at.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const body = { v: 1, env: env.VERCEL_ENV || null, at: new Date(at).toISOString(), parts: Object.fromEntries(Object.entries(total).map(([p, r]) => [p, [r[0], Math.round(r[1])]])) };
      await store.rawPut(`${CPU_METER_PREFIX}${today}/${name}.json`, Buffer.from(JSON.stringify(body)));
      saved = total; everSaved = true; savedAt = at;
    } catch (err) { add(pending, moved); failedAt = at; throw err; }
  }

  // Called once per finished request; returns the save's promise, if any.
  function record(part) {
    const total = cpu(), ms = Math.max(0, total - last);
    last = total;
    let key = PART_RE.test(part) ? part : "other";
    if (!pending[key] && !saved[key] && new Set([...Object.keys(pending), ...Object.keys(saved)]).size >= MAX_PARTS) key = "other";
    add(pending, { [key]: [1, ms] });
    const at = now(), waiting = Object.values(pending).reduce((t, r) => t + r[1], 0);
    if (busy || at - failedAt < RETRY_MS || waiting < (everSaved ? (at - savedAt >= MAX_AGE_MS ? 1 : NEXT_MS) : FIRST_MS)) return null;
    busy = true;
    return save(at).catch(() => {}).finally(() => { busy = false; });
  }

  // `part` is a name, or a function of the request that gives one.
  return function metered(part, handler) {
    return async function meteredHandler(req, res) {
      // A handler that calls another metered one is counted once.
      if (!meterOn(env) || !req || req[NESTED]) return handler(req, res);
      try { req[NESTED] = true; } catch { /* a frozen request is counted twice at worst */ }
      try { return await handler(req, res); }
      finally {
        try {
          const saving = record(String((typeof part === "function" ? part(req) : part) ?? "other"));
          if (saving) waitUntil(saving);
        } catch { /* the meter never breaks an answer */ }
      }
    };
  };
}

export const metered = createMeter();
