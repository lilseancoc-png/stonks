// Yahoo lockout breaker (2026-12-22).
//
// yahoo-finance2 3.x keeps ONE crumb request per process and caches the
// promise: when that request fails (a 429 from Yahoo's getcrumb endpoint),
// the rejected promise stays cached, so every later call that needs a crumb
// fails at once with the same "Failed to get crumb, status 429" until the
// process ends. That is how the 2026-12-17 16:10 ET bake lost all 83 names in
// 55 seconds: 249 errors = 83 names x 3 attempts, nearly all of them answered
// from the cache, not from Yahoo. (yahoo-finance2 4.x clears the promise on a
// failure; upgrading is a major version, so this clears it from our side.)
//
// The breaker sits around a client's data calls:
//   - after `threshold` lockout errors in a row (crumb failures or 429s) it
//     holds every Yahoo call for `pauseMs`, clears the cached crumb and
//     cookies (a fresh session), and lets ONE call through as a probe; the
//     rest wait for the probe and then go on. At most `maxPauses` pauses a
//     process.
//   - once the pauses are used up (or with maxPauses 0, the serverless
//     client), a crumb failure still clears the cached crumb, at most once
//     every `resetGapMs`, so later calls can get a new one instead of failing
//     from the cache for the rest of the process.
// No AI, no new request: the probe is the next call the caller was going to
// make anyway.

export const LOCKOUT_DEFAULTS = Object.freeze({
  threshold: 5,
  pauseMs: 180_000,
  maxPauses: 1,
  resetGapMs: 30_000,
});

// Data methods of the yahoo-finance2 client. Same list as
// withYahooCallTimeouts in lib/yahoo.mjs.
export const YAHOO_DATA_METHODS = Object.freeze(new Set([
  "chart", "quote", "quoteSummary", "search", "options", "fundamentalsTimeSeries",
  "historical", "insights", "recommendationsBySymbol", "trendingSymbols",
  "dailyGainers", "screener",
]));

const CRUMB_RE = /Failed to get crumb|Could not find crumb|No set-cookie header|Invalid Crumb|Invalid Cookie/i;
const RATE_RE = /\b429\b|Too Many Requests/i;

function messageOf(err) {
  return String(err?.message || err || "");
}

export function isYahooCrumbError(err) {
  return CRUMB_RE.test(messageOf(err));
}

export function isYahooLockoutError(err) {
  const msg = messageOf(err);
  return CRUMB_RE.test(msg) || RATE_RE.test(msg);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Clears yahoo-finance2's cached crumb and the client's cookies. The crumb
// cache is module-level in the library, so this resets every client in the
// process. Any failure here is swallowed: the breaker must never add an error
// of its own.
export function yahooSessionReset(client) {
  return async () => {
    try {
      const jar = client?._opts?.cookieJar;
      if (!jar) return false;
      const { getCrumbClear } = await import("yahoo-finance2/lib/getCrumb");
      await getCrumbClear(jar);
      return true;
    } catch {
      return false;
    }
  };
}

export function createYahooLockoutBreaker({
  reset = async () => false,
  threshold = LOCKOUT_DEFAULTS.threshold,
  pauseMs = LOCKOUT_DEFAULTS.pauseMs,
  maxPauses = LOCKOUT_DEFAULTS.maxPauses,
  resetGapMs = LOCKOUT_DEFAULTS.resetGapMs,
  sleep = defaultSleep,
  now = () => Date.now(),
  log = console.log,
  label = "Yahoo",
} = {}) {
  const limit = Math.max(1, Math.trunc(Number(threshold) || 1));
  const pausesAllowed = Math.max(0, Math.trunc(Number(maxPauses) || 0));
  const stats = { lockoutErrors: 0, pauses: 0, resets: 0, probes: 0, recovered: 0, stillLocked: 0 };
  let streak = 0;
  let paused = null; // promise while a pause runs
  let probing = false; // the pause is over and one call checks Yahoo
  let probeInFlight = null; // { done: promise, settle: fn }
  let needReset = false;
  let lastReset = -Infinity;

  async function resetSession(why) {
    lastReset = now();
    needReset = false;
    const ok = await reset();
    if (ok) stats.resets += 1;
    log(`  ${label}: ${ok ? "cleared the cached crumb and cookies" : "could not clear the cached crumb"} (${why}).`);
  }

  function startPause() {
    stats.pauses += 1;
    const secs = Math.round(pauseMs / 1000);
    log(`  ${label} lockout: ${streak} crumb or 429 errors in a row; holding every ${label} call ${secs} s, then a fresh session and one probe (pause ${stats.pauses} of ${pausesAllowed}).`);
    paused = (async () => {
      await sleep(pauseMs);
      await resetSession("after the lockout pause");
      streak = 0;
      probing = true;
      paused = null;
    })();
    return paused;
  }

  async function before() {
    for (;;) {
      if (paused) {
        await paused;
        continue;
      }
      if (probing) {
        if (probeInFlight) {
          await probeInFlight.done;
          continue;
        }
        let settle;
        const done = new Promise((resolve) => { settle = resolve; });
        probeInFlight = { done, settle };
        stats.probes += 1;
        return { probe: true };
      }
      if (needReset && now() - lastReset >= resetGapMs) {
        await resetSession("after a failed crumb request");
      }
      return { probe: false };
    }
  }

  function endProbe() {
    const p = probeInFlight;
    probeInFlight = null;
    probing = false;
    if (p) p.settle();
  }

  function success(ticket) {
    streak = 0;
    if (ticket?.probe) {
      stats.recovered += 1;
      log(`  ${label} answered again after the lockout pause.`);
      endProbe();
    }
  }

  function failure(err, ticket) {
    const lockout = isYahooLockoutError(err);
    if (lockout) {
      stats.lockoutErrors += 1;
      streak += 1;
    }
    if (isYahooCrumbError(err)) needReset = true;
    if (ticket?.probe) {
      if (lockout) {
        stats.stillLocked += 1;
        log(`  ${label} still refused the probe after the pause.`);
      }
      endProbe();
    }
    if (lockout && !paused && !probing && streak >= limit && stats.pauses < pausesAllowed) {
      startPause();
    }
  }

  return {
    before,
    success,
    failure,
    stats: () => ({ ...stats, streak, paused: !!paused }),
  };
}

// Wraps a yahoo-finance2 client (or a Proxy of one) so every data call passes
// through the breaker. Wrap OUTSIDE any per-call timeout, so a pause does not
// count against the call's own time limit. Non-data members pass through.
export function withYahooLockoutBreaker(client, breaker, methods = YAHOO_DATA_METHODS) {
  return new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (!methods.has(prop)) return value.bind(target);
      return async (...args) => {
        const ticket = await breaker.before();
        try {
          const result = await value.apply(target, args);
          breaker.success(ticket);
          return result;
        } catch (err) {
          breaker.failure(err, ticket);
          throw err;
        }
      };
    },
  });
}

// One call for the common case: a client with its own breaker. Returns the
// wrapped client and the breaker (for its stats). `raw` is the unwrapped
// client whose cookie jar is reset; it defaults to `client`.
export function yahooClientWithBreaker(client, opts = {}, raw = client) {
  const breaker = createYahooLockoutBreaker({ reset: yahooSessionReset(raw), ...opts });
  return { client: withYahooLockoutBreaker(client, breaker), breaker };
}
