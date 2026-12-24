// Every trade behind a flagged option contract (lib/flow-tape.mjs, build 53):
// the trade labels, the bought and sold count, the Alpaca requests, what a
// failed read does, and the vote read from it. No network.
// Run: node scripts/flow-tape-smoke.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  tradeKind, occSymbol, readTrades, readFlag, updateFlowTape, cleanFlowTape, emptyFlowTape, tapeCounts, tapeBudgetMs,
  FLOW_TAPE_KEY, FLOW_TAPE_VERSION, TRADES_PATH, PAGE_LIMIT, MAX_FAILS_IN_A_ROW, TAPE_BUDGET_MS, TAPE_OFF_HOURS_BUDGET_MS, THIN_SETTLE_MS,
} from "../lib/flow-tape.mjs";
import { signedFlowBySymbol, signedFlowVote, flowVotesBySymbol, flagKey, tapeSide, flowAllTradesOn, countablePrint, eligiblePrint, TAPE_SIDE_MIN } from "../lib/flow-direction.mjs";
import { flowRowKey, archiveFlow, archiveKey, mergeFlowDay, unpackArchive } from "../lib/data-archive.mjs";
import { createAlpacaClient } from "../lib/alpaca/client.mjs";
import { isPremiumKey, roleClaimForKey } from "../lib/premium-keys.mjs";
import { UNUSUAL_EXCLUSIVE_KEYS } from "../lib/data-ownership.mjs";
import { SOURCES, assessSource } from "../lib/source-health.mjs";
import { checkEngineFeeds } from "../lib/data-checks.mjs";

let n = 0;
const ok = async (name, fn) => { try { await fn(); n++; } catch (err) { console.error(`FAIL ${name}`); throw err; } };

const NOW = Date.parse("2027-01-07T20:05:00Z"); // Thursday 15:05 ET
const at = (hoursAgo) => new Date(NOW - hoursAgo * 3600000).toISOString();
const EXP = Date.parse("2027-02-19T00:00:00Z") / 1000;
const flag = (o = {}) => ({ scannedAt: at(1), symbol: "NVDA", side: "call", strike: 180, expSec: EXP, deltaVol: 1000, vol: 5000, premium: 500000, oi: 100, last: 5, delta: 0.5, spot: 180, dte: 43, tape: "ask", ...o });
const T = (p, s, c = "I") => ({ t: at(1.5), p, s, c, x: "C" });

await ok("labels: plain trades, packages (spreads, stock-tied, crosses), and the rest", () => {
  for (const c of ["I", "S", "a", "b", "e", "", " ", null, undefined, ["I"]]) assert.equal(tradeKind(c), "single", String(c));
  for (const c of [..."cdfghijlmknopqrs"]) assert.equal(tradeKind(c), "package", c);
  for (const c of ["t", "u", "v", "Z", "7", "A"]) assert.equal(tradeKind(c), "other", c);
  assert.equal(tradeKind("If"), "package", "any package label wins");
});

await ok("contract name: the exchange's own, class shares and odd strikes included", () => {
  assert.equal(occSymbol(flag()), "NVDA270219C00180000");
  assert.equal(occSymbol(flag({ symbol: "BRK-B", side: "put", strike: 482.5 })), "BRKB270219P00482500");
  for (const bad of [{ symbol: "" }, { strike: null }, { strike: 0 }, { expSec: null }, { side: "both" }]) assert.equal(occSymbol(flag(bad)), null, JSON.stringify(bad));
});

await ok("side: up from the last different price is a buy, down a sell, the same price keeps the last side", () => {
  // Oldest first. 1.00 sets the price; 1.05 x40 and its repeat x20 are buys; 1.02 x10 a sell.
  const r = readTrades([T(1, 5), T(1.05, 40), T(1.05, 20), T(1.02, 10)], 70);
  assert.deepEqual(r, { net: 0.714, single: 1, n: 3, total: 70 });
});

await ok("side: spreads and stock-tied trades count for nothing, and never set the price", () => {
  const r = readTrades([T(1, 10), T(3, 500, "f"), T(1.05, 30), T(0.5, 400, "n"), T(1.05, 70)], 1000);
  assert.equal(r.net, 1); assert.equal(r.single, 0.1); // 100 of the last 1,000; the first trade only sets the price
  assert.deepEqual(readTrades([T(3, 500, "f"), T(3.1, 500, "g")], 1000), { net: null, single: 0, n: 0, total: 1000 });
});

await ok("window: only the last trades that add up to the flagged volume, the ones before just set the price", () => {
  const list = [T(2, 900), T(1, 900), T(1.1, 60), T(1.2, 40)];
  assert.deepEqual(readTrades(list, 100), { net: 1, single: 1, n: 2, total: 100 });
  assert.equal(readTrades(list, 1000).net, -0.8); // reaches back into the 1.00 sale
  assert.deepEqual(readTrades([], 100), { net: null, single: 0, n: 0, total: 0 });
  assert.equal(readTrades([T(0, 5), T(1, 0), { p: "x" }], 10).total, 0, "junk rows are dropped");
});

// A stand-in for lib/alpaca/client.mjs: pages(params, call number) -> response.
const fake = (pages) => { const calls = []; return { ok: true, calls, stats: { get calls() { return calls.length; } }, scrub: (s) => String(s).replace("SECRET", "[hidden]"), data: async (path, params) => { calls.push({ path, ...params }); return pages(params, calls.length); } }; };
const page = (params, trades, token = null) => ({ status: 200, body: { trades: trades.length ? { [params.symbols]: trades } : {}, next_page_token: token }, error: null });
const good = (params) => page(params, [T(1.1, 600), T(1.05, 400), T(1, 50)]); // newest first: all bought

await ok("request: one contract, its own day, up to 15 minutes before the scan, newest first", async () => {
  const c = fake(good), e = flag();
  assert.deepEqual(await readFlag(c, e), { net: 1, single: 1, n: 2 });
  assert.equal(c.calls.length, 1, "stops as soon as the window and one earlier price are in");
  assert.deepEqual(c.calls[0], { path: TRADES_PATH, symbols: "NVDA270219C00180000", start: "2027-01-07T13:00:00Z", end: new Date(Date.parse(e.scannedAt) - 15 * 60000).toISOString(), limit: PAGE_LIMIT, sort: "desc", page_token: null });
});

await ok("request: follows the pages while the window is not whole, and stops when it is", async () => {
  const c = fake((p, i) => (i === 1 ? page(p, [T(1.1, 600)], "two") : i === 2 ? page(p, [T(1.1, 500)], "three") : page(p, [T(1, 10)], "four")));
  assert.deepEqual(await readFlag(c, flag()), { net: 1, single: 1, n: 2 });
  assert.deepEqual(c.calls.map((x) => x.page_token), [null, "two", "three"], "page three gives the earlier price; page four is never asked for");
});

await ok("request: too few trades, an error and a flag with no contract are never a side", async () => {
  assert.equal((await readFlag(fake((p) => page(p, [T(1, 400)])), flag())).thin, true);
  assert.equal((await readFlag(fake((p) => page(p, [])), flag())).thin, true);
  assert.deepEqual(await readFlag(fake(() => ({ status: 500, body: null, error: "HTTP 500" })), flag()), { error: "HTTP 500", status: 500 });
  assert.equal((await readFlag(fake(good), flag({ strike: null }))).skip, true);
  assert.equal((await readFlag(fake(good), flag({ deltaVol: 0 }))).skip, true);
});

await ok("scan: reads what is new, keeps what it has, drops what left the log", async () => {
  const a = flag(), b = flag({ strike: 190, scannedAt: at(3) }), gone = flag({ strike: 999 }), dead = flag({ strike: 200, dte: 0 });
  const kept = { net: -0.5, single: 0.8, n: 12, at: at(2) };
  const c = fake(good);
  const s = await updateFlowTape({ entries: [b, a, dead], prior: { version: FLOW_TAPE_VERSION, reads: { [flagKey(b)]: kept, [flagKey(gone)]: kept } }, client: c, nowMs: NOW });
  assert.deepEqual(Object.keys(s.reads).sort(), [flagKey(a), flagKey(b)].sort());
  assert.deepEqual(s.reads[flagKey(b)], kept, "a read is made once"); assert.equal(c.calls.length, 1);
  assert.deepEqual([s.health.ok, s.health.waiting, s.health.read, s.health.left, s.health.countable, s.health.settled, s.health.lastOkAt], [true, 1, 1, 0, 2, 2, new Date(NOW).toISOString()]);
  assert.deepEqual(tapeCounts(s, [a, b, dead]), { flags: 3, countable: 2, side: 2, even: 0, unread: 0 });
  // Only our own result is stored, never a trade.
  assert.deepEqual(Object.keys(s.reads[flagKey(a)]).sort(), ["at", "n", "net", "single"]);
});

await ok("Alpaca down: the scan goes on, the flags wait, the last good time stays", async () => {
  const entries = Array.from({ length: 10 }, (_, i) => flag({ strike: 100 + i }));
  const prior = { version: FLOW_TAPE_VERSION, reads: {}, health: { lastOkAt: at(20) } };
  const down = fake(() => ({ status: 503, body: null, error: "HTTP 503" }));
  const s = await updateFlowTape({ entries, prior, client: down, nowMs: NOW });
  assert.equal(down.calls.length, MAX_FAILS_IN_A_ROW); assert.deepEqual(s.reads, {});
  assert.deepEqual([s.health.ok, s.health.left, s.health.why, s.health.lastOkAt], [false, 10, "HTTP 503", at(20)]);
  const refused = fake(() => ({ status: 403, body: null, error: "HTTP 403" }));
  await updateFlowTape({ entries, prior, client: refused, nowMs: NOW }); assert.equal(refused.calls.length, 1, "a refused key is asked once");
  const broken = { ok: true, scrub: (x) => String(x).replace("SECRET", "[hidden]"), data: async () => { throw new Error("boom SECRET"); } };
  const t = await updateFlowTape({ entries, prior, client: broken, nowMs: NOW }); assert.equal(t.health.why, "boom [hidden]");
  // No key, switched off, or a damaged file: a state, never a throw.
  assert.equal((await updateFlowTape({ entries, prior: "junk", client: { ok: false }, nowMs: NOW })).health.why, "no Alpaca key");
  const off = fake(good); assert.equal((await updateFlowTape({ entries, prior, client: off, nowMs: NOW, on: false })).health.why, "switched off"); assert.equal(off.calls.length, 0);
  assert.equal((await updateFlowTape({ nowMs: NOW })).health.countable, 0);
  assert.deepEqual(cleanFlowTape({ version: 99, reads: { a: { net: 1, single: 1 } } }), emptyFlowTape());
  assert.deepEqual(Object.keys(cleanFlowTape({ version: FLOW_TAPE_VERSION, reads: { a: { net: 1, single: 1 }, b: { net: "x", single: 1 }, c: null, d: { net: null, single: 0 } } }).reads), ["a", "d"]);
});

await ok("time: a scan in the day stops at 45 seconds, newest flags first; one before the open or after the close may take four minutes", async () => {
  assert.equal(TAPE_BUDGET_MS, 45000); assert.equal(TAPE_OFF_HOURS_BUDGET_MS, 240000);
  for (const [min, want] of [[-30, 240000], [-1, 240000], [0, 45000], [60, 45000], [389, 45000], [390, 240000], [395, 240000], [null, 45000], [NaN, 45000]]) assert.equal(tapeBudgetMs(min), want, String(min));
  let ms = 0; const c = fake((p) => { ms += 20000; return good(p); });
  const entries = [5, 1, 3, 2, 4].map((h) => flag({ scannedAt: at(h) }));
  const s = await updateFlowTape({ entries, client: c, nowMs: NOW, clock: () => ms, maxMs: tapeBudgetMs(60) });
  assert.deepEqual(Object.keys(s.reads).map((k) => k.split("|")[0]), [at(1), at(2), at(3)]);
  assert.deepEqual([s.health.why, s.health.left, s.health.ok], ["time limit", 2, false]);
  // One huge contract can't run past it either.
  ms = 0; const slow = fake((p) => { ms += 20000; return page(p, [T(1, 10)], "more"); });
  const h = await updateFlowTape({ entries: [flag()], client: slow, nowMs: NOW, clock: () => ms, maxMs: 45000 });
  assert.equal(slow.calls.length, 3); assert.deepEqual([h.health.why, h.health.failed, Object.keys(h.reads).length], ["time limit", 0, 0]);
});

await ok("a contract Alpaca can't match waits a day, then settles with no side", async () => {
  const none = fake((p) => page(p, [])), fresh = flag(), old = flag({ scannedAt: new Date(NOW - THIN_SETTLE_MS - 60000).toISOString() });
  const s = await updateFlowTape({ entries: [fresh, old], client: none, nowMs: NOW });
  assert.equal(s.reads[flagKey(fresh)], undefined); assert.equal(s.reads[flagKey(old)].net, null); assert.equal(s.reads[flagKey(old)].thin, true);
  assert.deepEqual(tapeCounts(s, [fresh, old]), { flags: 2, countable: 2, side: 0, even: 1, unread: 1 });
});

const tapeFor = (pairs) => ({ version: FLOW_TAPE_VERSION, reads: Object.fromEntries(pairs.map(([e, net, single = 1]) => [flagKey(e), { net, single, n: 20 }])) });
const three = (o = {}) => [180, 185, 190].map((strike, i) => flag({ strike, scannedAt: at(1 + i), deltaVol: 2000, ...o }));

await ok("vote: the side is the hour's, not the last trade's, and packages take their weight with them", () => {
  const log = { entries: three() }; // every last trade at the ask
  const last = signedFlowBySymbol(log, NOW).NVDA, sold = signedFlowBySymbol(log, NOW, { tape: tapeFor(log.entries.map((e) => [e, -0.6, 0.5])) }).NVDA;
  assert.equal(last.balance, 1); assert.equal(sold.balance, -1); assert.equal(sold.src, "trades"); assert.equal(sold.unread, 0); assert.equal("src" in last, false);
  assert.ok(Math.abs(sold.bearUsd * 2 - last.bullUsd) <= 2, "half the hour was packages: half the weight");
  assert.equal(sold.today.bearPrem * 2, last.today.bullPrem);
  assert.equal(signedFlowVote(last).vote, 1); assert.equal(signedFlowVote(sold).vote, -1);
  // Puts bought are bearish, puts sold bullish.
  const puts = { entries: three({ side: "put", delta: -0.5 }) };
  assert.equal(signedFlowBySymbol(puts, NOW, { tape: tapeFor(puts.entries.map((e) => [e, 0.6])) }).NVDA.balance, -1);
});

await ok("vote: under a 10% lean, all packages, or no read is no side; no read is also said out loud", () => {
  assert.equal(TAPE_SIDE_MIN, 0.1);
  assert.deepEqual([0.1, 0.099, -0.1, -0.099, 0, null].map((net) => tapeSide({ net })), [1, 0, -1, 0, 0, 0]); assert.equal(tapeSide(null), 0);
  const log = { entries: three() }, [a, b] = log.entries;
  // Read but balanced, or nothing but packages: no vote, and not "unread".
  for (const reads of [log.entries.map((e) => [e, 0.05]), log.entries.map((e) => [e, null, 0])]) {
    const flat = signedFlowBySymbol(log, NOW, { tape: tapeFor(reads) }).NVDA;
    assert.deepEqual([flat.even, flat.unread, flat.n, flat.today.nBull, signedFlowVote(flat).ok], [3, 0, 0, 0, false]);
  }
  const none = signedFlowBySymbol(log, NOW, { tape: emptyFlowTape() }).NVDA;
  assert.deepEqual([none.unread, none.n, none.bullUsd, signedFlowVote(none).ok], [3, 0, 0, false]);
  const some = signedFlowBySymbol(log, NOW, { tape: tapeFor([[a, 0.5], [b, 0.5]]) }).NVDA;
  assert.deepEqual([some.unread, some.n, some.contracts, signedFlowVote(some).ok], [1, 2, 2, false], "two contracts are under the vote's floor of three");
});

await ok("which flags can count: the same rules as before, less the last trade's side", () => {
  const stale = flag({ tapeStale: true }), mid = flag({ tape: "mid" });
  for (const e of [stale, mid]) { assert.equal(eligiblePrint(e), false); assert.equal(countablePrint(e), true); }
  for (const bad of [{ dte: 0 }, { last: 0.05 }, { delta: null }, { delta: 0 }, { deltaVol: 0 }, { spot: null }, { side: null }]) assert.equal(countablePrint(flag(bad)), false, JSON.stringify(bad));
});

await ok("both versions are logged: ufn and ufb the last trade, uft and uftb every trade, only when the reads exist", () => {
  const log = { entries: three() };
  const v = flowVotesBySymbol(null, log, NOW, { tape: tapeFor(log.entries.map((e) => [e, -0.6])) }).NVDA;
  assert.deepEqual([v.ufn, v.ufb, v.uft, v.uftb], [1, 1, -1, -1]);
  assert.equal("uft" in flowVotesBySymbol(null, log, NOW).NVDA, false);
  const unread = flowVotesBySymbol(null, log, NOW, { tape: emptyFlowTape() }).NVDA;
  assert.deepEqual([unread.ufn, unread.uft, unread.uftb], [1, null, null], "an outage leaves a gap, not a zero");
});

await ok("switches: on by default, off with 0, and the older FLOW_SIGNED=0 wins either way", () => {
  assert.equal(flowAllTradesOn({}), true); for (const v of ["0", "off", "false", "no", " OFF "]) assert.equal(flowAllTradesOn({ FLOW_ALL_TRADES: v }), false, v);
  const code = `const C = await import(${JSON.stringify(new URL("../lib/top-picks-config.mjs", import.meta.url).href)}); console.log(JSON.stringify([C.PICKS_FLOW_SIGNED, C.PICKS_FLOW_ALL_TRADES]));`;
  for (const [signed, all, want] of [["1", "1", [true, true]], ["1", "0", [true, false]], ["0", "1", [false, false]], ["0", "0", [false, false]]]) {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, FLOW_SIGNED: signed, FLOW_ALL_TRADES: all }, encoding: "utf8" });
    assert.deepEqual(JSON.parse(r.stdout), want, `FLOW_SIGNED=${signed} FLOW_ALL_TRADES=${all} ${r.stderr.slice(-200)}`);
  }
});

await ok("archive: each flag keeps its read for good, and a later copy without one doesn't lose it", async () => {
  const e = flag(); assert.equal(flagKey(e), flowRowKey(e), "one key for the scan and the archive");
  const day = mergeFlowDay(null, [{ ...e, trades: { net: 0.4, single: 0.9, n: 7 } }], { date: "2027-01-07", nowIso: at(0) });
  const again = mergeFlowDay(day, [{ ...e, oiRead: "opened" }], { date: "2027-01-07", nowIso: at(0) });
  assert.deepEqual([again.entries[0].oiRead, again.entries[0].trades.net], ["opened", 0.4]);
  const objs = new Map(), store = { rawGet: async (k) => objs.get(k) ?? null, rawPut: async (k, v) => { objs.set(k, Buffer.from(v)); } };
  const read = { net: 0.4, single: 0.9, n: 7, at: at(0) }, stored = () => unpackArchive(objs.get(archiveKey("flow", "2027-01-07"))).entries[0];
  await archiveFlow(store, () => {}, { nowIso: at(0), flowLog: { entries: [e] }, flowTape: { reads: { [flagKey(e)]: read } } });
  assert.deepEqual(stored().trades, { net: 0.4, single: 0.9, n: 7 });
  await archiveFlow(store, () => {}, { nowIso: at(0), flowLog: { entries: [{ ...e, oiRead: "opened" }] } });
  assert.deepEqual([stored().oiRead, stored().trades.n], ["opened", 7]);
});

await ok("private: Owner only, written by the scan alone, and the data client only talks to Alpaca", async () => {
  assert.equal(isPremiumKey(FLOW_TAPE_KEY), true); assert.deepEqual(roleClaimForKey(FLOW_TAPE_KEY), ["tr", "tp"]); assert.ok(UNUSUAL_EXCLUSIVE_KEYS.includes(FLOW_TAPE_KEY));
  const urls = [], client = createAlpacaClient({ creds: { keyId: "PKTESTTESTTEST", secret: "s".repeat(40) }, minGapMs: 0, fetchImpl: async (u) => { urls.push(u); return { status: 200, headers: new Map(), text: async () => JSON.stringify({ trades: {}, next_page_token: null }) }; } });
  await readFlag(client, flag());
  const u = new URL(urls[0]); assert.equal(u.origin + u.pathname, "https://data.alpaca.markets/v1beta1/options/trades"); assert.equal(u.searchParams.get("sort"), "desc"); assert.equal(u.searchParams.has("page_token"), false);
});

await ok("workflow: both places that run the scan get the key, and the public commit never carries the file", () => {
  const yml = readFileSync(new URL("../.github/workflows/unusual-flow.yml", import.meta.url), "utf8");
  for (const name of ["Scan for unusual flow", "Ensure source revision is still current"]) {
    const step = yml.slice(yml.indexOf(`- name: ${name}`)); assert.match(step.slice(0, step.indexOf("- name:", 10)), /ALPACA_API_KEY: \$\{\{ secrets\.ALPACA_API_KEY \}\}/, name);
  }
  assert.doesNotMatch(yml, /data\/flow-tape\.json/);
  // The one log line prints counts, never a contract.
  const scan = readFileSync(new URL("./scan-unusual.mjs", import.meta.url), "utf8"), fn = scan.slice(scan.indexOf("async function runFlowTape"), scan.indexOf("async function main()"));
  assert.equal((fn.match(/console\.log/g) || []).length, 2); assert.doesNotMatch(fn, /symbol|strike|occ/i);
});

await ok("health: the source row and the option flow check both speak up when most flags are unread", () => {
  const def = SOURCES.find((s) => s.key === FLOW_TAPE_KEY);
  const state = (settled, countable, lastOkAt = at(0.1)) => assessSource(def, { version: 1, health: { settled, countable, lastOkAt } }, NOW).state;
  assert.equal(state(10, 10), "ok"); assert.equal(state(4, 10), "partial"); assert.equal(state(0, 0), "ok"); assert.equal(state(10, 10, at(40)), "aged");
  const unusual = { scannedAt: at(0), tickers: [{ symbol: "NVDA", contracts: [{ premium: 1, volume: 1, dte: 9, tape: "ask" }] }] };
  const feed = (flowReads) => checkEngineFeeds({ unusual, flowReads }, { today: "2027-01-07", builtAtIso: at(0), mode: "guard", universe: [], stocks: [] }).feeds.find((f) => f.id === "option-flow");
  assert.equal(feed(null).state, "ok"); assert.equal(feed({ countable: 20, unread: 9 }).state, "ok"); assert.equal(feed({ countable: 4, unread: 4 }).state, "ok", "too few to judge");
  const bad = feed({ countable: 20, unread: 10 }); assert.equal(bad.state, "warn"); assert.match(bad.detail, /10 of 20 flags/);
});

console.log(`${n} flow-tape checks passed`);
