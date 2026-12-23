// Offline checks for the Yahoo lockout breaker (lib/yahoo-session.mjs).
// No network: the library check feeds yahoo-finance2's own crumb code a fake
// fetch, and the breaker checks use a fake client and a fake clock.
// Run: node scripts/yahoo-lockout-smoke.mjs
import assert from "node:assert/strict";
import getCrumb, { getCrumbClear } from "yahoo-finance2/lib/getCrumb";
import { ExtendedCookieJar } from "yahoo-finance2/lib/cookieJar";
import {
  createYahooLockoutBreaker,
  withYahooLockoutBreaker,
  yahooSessionReset,
  isYahooCrumbError,
  isYahooLockoutError,
} from "../lib/yahoo-session.mjs";
import { withYahooRetry } from "../lib/yahoo-retry.mjs";

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err?.stack || err}`);
  }
}

const CRUMB_429 = "Failed to get crumb, status 429, statusText: Too Many Requests";

console.log("yahoo-lockout-smoke");

// 1. The library: one failed crumb request is cached for the process, and
// getCrumbClear (what the breaker calls) lets the next call fetch again.
await check("yahoo-finance2 caches a failed crumb; clearing it fetches again", async () => {
  const jar = new ExtendedCookieJar();
  let crumbCalls = 0;
  let refuse = true;
  const fakeFetch = async (url) => {
    if (String(url).includes("/v1/test/getcrumb")) {
      crumbCalls += 1;
      return refuse
        ? new Response("", { status: 429, statusText: "Too Many Requests" })
        : new Response("crumb-ok", { status: 200 });
    }
    return new Response("<html></html>", {
      status: 200,
      headers: { "set-cookie": "A3=d=fake; Domain=.yahoo.com; Path=/; Max-Age=3600; Secure" },
    });
  };
  const logger = { debug() {}, info() {}, warn() {}, error() {}, dir() {} };
  const notices = { show() {} };
  const opts = { headers: {} };
  await getCrumbClear(jar);
  await assert.rejects(() => getCrumb(jar, fakeFetch, opts, logger, notices), /status 429/);
  assert.equal(crumbCalls, 1);
  refuse = false;
  let second = null;
  try { second = await getCrumb(jar, fakeFetch, opts, logger, notices); } catch (err) { second = err; }
  if (second instanceof Error) {
    assert.equal(crumbCalls, 1, "the failed request was served from the cache");
    console.log("       (library still caches the failed crumb: the breaker's reset is needed)");
  } else {
    console.log("       (this library version retries a failed crumb by itself)");
  }
  await getCrumbClear(jar);
  const crumb = await getCrumb(jar, fakeFetch, opts, logger, notices);
  assert.equal(crumb, "crumb-ok");
  await getCrumbClear(jar);
});

await check("yahooSessionReset clears through a client's cookie jar", async () => {
  const jar = new ExtendedCookieJar();
  const reset = yahooSessionReset({ _opts: { cookieJar: jar } });
  assert.equal(await reset(), true);
  assert.equal(await yahooSessionReset({})(), false);
});

await check("error classes", async () => {
  assert.ok(isYahooCrumbError(new Error(CRUMB_429)));
  assert.ok(isYahooLockoutError(new Error(CRUMB_429)));
  assert.ok(isYahooLockoutError(new Error("HTTP 429 Too Many Requests")));
  assert.ok(!isYahooCrumbError(new Error("HTTP 429 Too Many Requests")));
  assert.ok(!isYahooLockoutError(new Error("No live expirations for ANT")));
  assert.ok(!isYahooLockoutError(new Error("yahoo options timed out after 30000ms")));
});

// A fake client: every call fails with a crumb 429 until `healed`.
function fakeClient() {
  const state = { healed: false, calls: 0, resets: 0 };
  const client = {
    _opts: {},
    async options(sym) {
      state.calls += 1;
      await Promise.resolve();
      if (!state.healed) throw new Error(CRUMB_429);
      return { sym };
    },
    async quote(sym) {
      state.calls += 1;
      if (!state.healed) throw new Error(CRUMB_429);
      return { sym };
    },
    plain() { return "passes through"; },
  };
  return { client, state };
}

await check("a lockout pauses once, resets, probes, and every name comes back", async () => {
  const { client, state } = fakeClient();
  const sleeps = [];
  const lines = [];
  const breaker = createYahooLockoutBreaker({
    reset: async () => { state.resets += 1; state.healed = true; return true; },
    sleep: async (ms) => { sleeps.push(ms); await Promise.resolve(); },
    log: (l) => lines.push(l),
  });
  const yf = withYahooLockoutBreaker(client, breaker);
  assert.equal(yf.plain(), "passes through");
  const names = Array.from({ length: 83 }, (_, i) => `T${i}`);
  let cursor = 0;
  const got = [];
  async function worker() {
    for (;;) {
      const i = cursor++;
      if (i >= names.length) return;
      const r = await withYahooRetry(() => yf.options(names[i]), {
        attempts: 3, backoffMs: [1, 3], sleep: async () => {}, log: () => {}, label: names[i],
      }).catch(() => null);
      if (r) got.push(r.sym);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  const st = breaker.stats();
  assert.equal(got.length, 83, `every name fetched (got ${got.length})`);
  assert.equal(st.pauses, 1);
  assert.equal(state.resets, 1);
  assert.equal(st.probes, 1);
  assert.equal(st.recovered, 1);
  assert.deepEqual(sleeps.filter((ms) => ms === 180_000).length, 1);
  assert.ok(lines.some((l) => /holding every Yahoo call 180 s/.test(l)));
});

await check("the probe goes alone: others wait until it answers", async () => {
  const order = [];
  let releaseProbe;
  const probeGate = new Promise((r) => { releaseProbe = r; });
  let n = 0;
  const client = {
    async quote(sym) {
      n += 1;
      if (n <= 5) throw new Error(CRUMB_429);
      order.push(`start ${sym}`);
      if (sym === "P") await probeGate;
      order.push(`end ${sym}`);
      return sym;
    },
  };
  const breaker = createYahooLockoutBreaker({ sleep: async () => {}, log: () => {} });
  const yf = withYahooLockoutBreaker(client, breaker);
  for (let i = 0; i < 5; i++) await yf.quote("x").catch(() => {});
  assert.equal(breaker.stats().pauses, 1);
  const p = yf.quote("P");
  const a = yf.quote("A");
  const b = yf.quote("B");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(order, ["start P"], "A and B wait for the probe");
  releaseProbe();
  assert.deepEqual(await Promise.all([p, a, b]), ["P", "A", "B"]);
  assert.equal(order[1], "end P");
});

await check("a refused probe uses no second pause; the run goes on", async () => {
  const { client, state } = fakeClient();
  const breaker = createYahooLockoutBreaker({
    reset: async () => { state.resets += 1; return true; },
    sleep: async () => {},
    log: () => {},
    resetGapMs: 0,
  });
  const yf = withYahooLockoutBreaker(client, breaker);
  for (let i = 0; i < 20; i++) await yf.quote(`T${i}`).catch(() => {});
  const st = breaker.stats();
  assert.equal(st.pauses, 1);
  assert.equal(st.stillLocked, 1);
  assert.ok(state.calls >= 20, "calls still go out");
  assert.ok(st.resets >= 2, "spent mode still clears the cached crumb");
});

await check("non-lockout errors never pause", async () => {
  const client = { async quote() { throw new Error("No live expirations for ZZZ"); } };
  const breaker = createYahooLockoutBreaker({ sleep: async () => { throw new Error("should not sleep"); }, log: () => {} });
  const yf = withYahooLockoutBreaker(client, breaker);
  for (let i = 0; i < 12; i++) await yf.quote("ZZZ").catch(() => {});
  assert.equal(breaker.stats().pauses, 0);
  assert.equal(breaker.stats().lockoutErrors, 0);
});

await check("serverless mode (maxPauses 0): reset at most once per gap, no waiting", async () => {
  let t = 0;
  const { client, state } = fakeClient();
  const breaker = createYahooLockoutBreaker({
    reset: async () => { state.resets += 1; state.healed = true; return true; },
    maxPauses: 0,
    resetGapMs: 30_000,
    now: () => t,
    sleep: async () => { throw new Error("should not sleep"); },
    log: () => {},
  });
  const yf = withYahooLockoutBreaker(client, breaker);
  t = 100_000;
  await assert.rejects(() => yf.quote("A"));
  assert.equal(state.resets, 0);
  const r = await yf.quote("B");
  assert.equal(r.sym, "B");
  assert.equal(state.resets, 1);
  state.healed = false;
  await assert.rejects(() => yf.quote("C"));
  t += 5_000;
  await assert.rejects(() => yf.quote("D"), undefined, "inside the gap: no second reset");
  assert.equal(state.resets, 1);
  t += 30_000;
  await yf.quote("E").catch(() => {});
  assert.equal(state.resets, 2);
});

await check("a pause is not counted against a per-call timeout wrapped inside", async () => {
  const { withYahooCallTimeouts } = await import("../lib/yahoo.mjs");
  let healed = false;
  let n = 0;
  const raw = {
    async quote(s) {
      n += 1;
      if (!healed) throw new Error(CRUMB_429);
      return s;
    },
  };
  const timed = withYahooCallTimeouts(raw, 50);
  const breaker = createYahooLockoutBreaker({
    reset: async () => { healed = true; return true; },
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 120))),
    log: () => {},
  });
  const yf = withYahooLockoutBreaker(timed, breaker);
  for (let i = 0; i < 5; i++) await yf.quote("x").catch(() => {});
  assert.equal(await yf.quote("after"), "after");
  assert.equal(n, 6);
});

if (failures) {
  console.error(`yahoo-lockout-smoke: ${failures} failed`);
  process.exit(1);
}
console.log("yahoo-lockout-smoke: all passed");
