// Extended-hours trading smoke test (2026-12-07, the 23/5 schedule).
// Covers lib/extended-hours.mjs (sessions, allowances, the extended quote),
// lib/engines-clock.mjs (the slot table and the next slot due) and
// lib/webull-session.mjs (the price-pass queue and its batched read).
// Offline: no fetch, no store, no Webull call. Run: node scripts/extended-hours-smoke.mjs

import {
  EXTENDED, EXTENDED_MODES, extendedMode, tradingSessionAt, extendedAllows,
  etWallMs, nextRegularCloseMs, outOfHoursEntry, extendedEntryOpen, extendedQuote,
} from "../lib/extended-hours.mjs";
import { ENGINE_SLOTS, MAX_WAIT_MIN, slotFitsSession, nextEngineSlot, slotTimeEt } from "../lib/engines-clock.mjs";
import {
  SESSION_QUEUE_KEY, SESSION_BATCHES_KEPT, emptySessionQueue, readSessionQueue,
  validBatch, addSessionBatch, clearAppliedBatches, fetchSessionQuotes, sessionSymbols, sessionPassRecord,
} from "../lib/webull-session.mjs";
import { stepSessionBook } from "../lib/engines/book.mjs";
import { sessionStepOptions } from "../lib/engines/index.mjs";
import { ENGINES } from "../lib/engines/config.mjs";

let checks = 0, failed = 0;
function ok(cond, what) {
  checks++;
  if (!cond) { failed++; console.error(`FAIL: ${what}`); }
}
function eq(got, want, what) { ok(got === want, `${what} (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`); }

// ---------------------------------------------------------------- sessions
// 2026-12-07 is a Monday; 2026-12-11 a Friday; 2026-12-12 a Saturday;
// 2026-12-24 a half day (13:00 ET close); 2026-12-25 a holiday.
const at = (date, minute) => etWallMs(date, minute);
ok(at("2026-12-07", 9 * 60 + 30) != null, "etWallMs resolves a regular open");
eq(tradingSessionAt(at("2026-12-07", 9 * 60 + 30)).id, "core", "09:30 ET is the regular session");
eq(tradingSessionAt(at("2026-12-07", 9 * 60 + 29)).id, "pre", "09:29 ET is pre-market");
eq(tradingSessionAt(at("2026-12-07", 15 * 60 + 59)).id, "core", "15:59 ET is still regular");
eq(tradingSessionAt(at("2026-12-07", 16 * 60)).id, "post", "16:00 ET is after-hours");
eq(tradingSessionAt(at("2026-12-07", 19 * 60 + 59)).id, "post", "19:59 ET is after-hours");
eq(tradingSessionAt(at("2026-12-07", 20 * 60)).id, "night", "20:00 ET is overnight");
eq(tradingSessionAt(at("2026-12-08", 3 * 60 + 59)).id, "night", "03:59 ET is overnight");
eq(tradingSessionAt(at("2026-12-08", 4 * 60)).id, "pre", "04:00 ET is pre-market");
eq(tradingSessionAt(at("2026-12-07", 20 * 60)).webull, "NIGHT", "overnight carries NIGHT");
eq(tradingSessionAt(at("2026-12-07", 17 * 60)).webull, "ALL", "after-hours carries ALL");
eq(tradingSessionAt(at("2026-12-07", 12 * 60)).webull, "CORE", "the regular session carries CORE");

// Friday night is closed (no trading day follows); Sunday night is overnight.
eq(tradingSessionAt(at("2026-12-11", 21 * 60)).id, "closed", "Friday 21:00 ET is closed");
eq(tradingSessionAt(at("2026-12-13", 21 * 60)).id, "night", "Sunday 21:00 ET is overnight");
eq(tradingSessionAt(at("2026-12-12", 12 * 60)).id, "closed", "Saturday midday is closed");
eq(tradingSessionAt(at("2026-12-25", 12 * 60)).id, "closed", "Christmas Day is closed");
// A half day closes at 13:00 ET, so after-hours ends at 17:00.
eq(tradingSessionAt(at("2026-12-24", 13 * 60 + 30)).id, "post", "13:30 ET on a half day is after-hours");
eq(tradingSessionAt(at("2026-12-24", 17 * 60 + 30)).id, "closed", "17:30 ET on a half day is closed");
eq(tradingSessionAt(at("2026-12-24", 12 * 60)).id, "core", "noon on a half day is still regular");

// ------------------------------------------------------------- the mode
eq(extendedMode({}), "entries", "no value means entries");
eq(extendedMode({ ENGINES_EXTENDED: "" }), "entries", "an empty value means entries");
eq(extendedMode({ ENGINES_EXTENDED: "exits" }), "exits", "exits is read");
eq(extendedMode({ ENGINES_EXTENDED: "EXITS" }), "exits", "the value is case-insensitive");
for (const off of ["0", "off", "false", "no"]) eq(extendedMode({ ENGINES_EXTENDED: off }), "off", `${off} means off`);
ok(EXTENDED_MODES.length === 3 && EXTENDED_MODES.includes("entries"), "three modes are listed");

// --------------------------------------------------------- what may go out
for (const mode of EXTENDED_MODES) ok(extendedAllows(mode, "core", "entry") && extendedAllows(mode, "core", "exit"), `the regular session always trades (${mode})`);
ok(extendedAllows("entries", "post", "entry"), "entries mode buys after hours");
ok(extendedAllows("entries", "pre", "entry"), "entries mode buys pre-market");
ok(!extendedAllows("entries", "night", "entry"), "nothing is bought overnight, even in entries mode");
ok(extendedAllows("entries", "night", "exit"), "overnight sells");
ok(extendedAllows("exits", "night", "exit") && extendedAllows("exits", "post", "exit"), "exits mode sells in every extended session");
ok(!extendedAllows("exits", "post", "entry") && !extendedAllows("exits", "pre", "entry"), "exits mode buys nothing");
for (const phase of ["entry", "exit"]) ok(!extendedAllows("off", "post", phase), `off mode places no ${phase} outside the regular session`);
ok(!extendedAllows("entries", "closed", "exit"), "a closed market trades nothing");

// -------------------------------------------- an entry opened after the close
const close1207 = nextRegularCloseMs(at("2026-12-07", 16 * 60 + 10));
ok(close1207 === at("2026-12-08", 16 * 60), "the next regular close after Monday's after-hours is Tuesday 16:00");
eq(nextRegularCloseMs(at("2026-12-07", 12 * 60)), at("2026-12-07", 16 * 60), "mid-session, the next close is today's");
eq(nextRegularCloseMs(at("2026-12-24", 10 * 60)), at("2026-12-24", 13 * 60), "a half day's close is 13:00 ET");
const afterCloseTrade = { engineEntryIso: new Date(at("2026-12-07", 16 * 60 + 10)).toISOString() };
const coreTrade = { engineEntryIso: new Date(at("2026-12-07", 11 * 60)).toISOString() };
ok(outOfHoursEntry(afterCloseTrade), "an after-close entry is out of hours");
ok(!outOfHoursEntry(coreTrade), "an in-session entry is not");
ok(!outOfHoursEntry({}), "a trade with no entry time is not out of hours");
ok(extendedEntryOpen(afterCloseTrade, at("2026-12-08", 9 * 60 + 45)), "an after-close entry is still open the next morning");
ok(!extendedEntryOpen(afterCloseTrade, at("2026-12-08", 16 * 60 + 1)), "it closes after the next regular close");
ok(!extendedEntryOpen(coreTrade, at("2026-12-07", 17 * 60)), "an in-session entry does not get the extra window");

// ------------------------------------------------------- the extended quote
const now = at("2026-12-07", 17 * 60);
const fresh = Math.floor((now - 60_000) / 1000); // seconds, one minute old
const post = extendedQuote({ bid: 10, ask: 10.04, quote_time: fresh, extend_hour_last_price: 10.02 }, "post", now);
ok(!post.why, "a good after-hours row prices");
eq(post.mid, 10.02, "the mid is the middle of the book");
eq(post.spot, 10.02, "the spot is the extended last price");
eq(post.source, "Webull extended-hours quote", "the source names the session");
ok(post.quoteAsOf.startsWith("20"), "the quote time is an ISO string");
// Seconds and milliseconds are both accepted.
const ms = extendedQuote({ bid: 10, ask: 10.04, quote_time: now - 60_000 }, "post", now);
ok(!ms.why, "a millisecond quote time prices too");
// Night reads the overnight block; the top-level book is the stale after-hours close.
const night = extendedQuote({ bid: 9, ask: 9.02, quote_time: fresh, ovn_bid: 10, ovn_ask: 10.04, ovn_quote_time: fresh, ovn_price: 10.01 }, "night", now);
eq(night.mid, 10.02, "overnight prices off ovn_bid / ovn_ask");
eq(night.source, "Webull overnight quote", "the overnight source is named");
eq(extendedQuote({ bid: 10, ask: 10.04, quote_time: fresh }, "night", now).why, "no two-sided quote", "no overnight book means no price");
// Refusals.
eq(extendedQuote(null, "post", now).why, "no snapshot", "a missing row is refused");
eq(extendedQuote({ bid: 0, ask: 10, quote_time: fresh }, "post", now).why, "no two-sided quote", "a one-sided book is refused");
eq(extendedQuote({ bid: 11, ask: 10, quote_time: fresh }, "post", now).why, "no two-sided quote", "a crossed book is refused");
eq(extendedQuote({ bid: 10, ask: 10.04 }, "post", now).why, "quote has no time", "a timeless quote is refused");
eq(extendedQuote({ bid: 10, ask: 10.04, quote_time: Math.floor((now - EXTENDED.maxQuoteAgeMs - 60_000) / 1000) }, "post", now).why, "quote stale", "a stale quote is refused");
eq(extendedQuote({ bid: 10, ask: 10.6, quote_time: fresh }, "post", now).why, "spread too wide", "a wide spread is refused");
ok(EXTENDED.maxQuoteAgeMs >= 15 * 60 * 1000, "the age limit allows for Webull paper's ~15 minute delay");

// ------------------------------------------------------------- the clock
ok(ENGINE_SLOTS.length === 14, "the table holds fourteen slots");
eq(ENGINE_SLOTS.filter((s) => s.what === "build").length, 2, "two of them are builds");
ok(ENGINE_SLOTS.every((s) => Number.isInteger(s.minute) && s.minute >= 0 && s.minute < 1440), "every slot minute is a time of day");
ok(ENGINE_SLOTS.every((s) => typeof s.label === "string" && s.label), "every slot is labelled");
ok(new Set(ENGINE_SLOTS.map((s) => s.minute)).size === ENGINE_SLOTS.length, "no slot minute is repeated");
ok(slotFitsSession("build", "core") && !slotFitsSession("build", "post") && !slotFitsSession("build", "night"), "a build slot runs only in the regular session");
ok(slotFitsSession("mirror", "post") && slotFitsSession("mirror", "night") && slotFitsSession("mirror", "pre"), "a mirror slot runs in the three extended sessions");
ok(!slotFitsSession("mirror", "core") && !slotFitsSession("mirror", "closed"), "a mirror slot does not run in the regular session or a closed market");
eq(slotTimeEt(16 * 60 + 30), "16:30 ET", "the log time reads as ET");
eq(slotTimeEt(0 + 30), "00:30 ET", "a half-past-midnight slot reads with its leading zero");

const slotAt = (date, minute) => nextEngineSlot(at(date, minute));
const s1 = slotAt("2026-12-07", 11 * 60 + 5);
eq(s1?.minute, 12 * 60, "after the 11:00 build the next slot is the midday build");
eq(s1?.what, "build", "and it is a build");
eq(slotAt("2026-12-07", 13 * 60 + 35)?.minute, 14 * 60 + 30, "after 13:30 the next slot is the afternoon build");
eq(slotAt("2026-12-07", 16 * 60 + 15)?.minute, 16 * 60 + 30, "after the 16:10 bake the next slot is the first after-hours pass");
eq(slotAt("2026-12-07", 16 * 60 + 15)?.what, "mirror", "and it is a mirror pass");
eq(slotAt("2026-12-07", 19 * 60 + 35)?.minute, 20 * 60 + 30, "after 19:30 the next slot is the first overnight pass");
// The overnight slots belong to the next ET date, which the table's own order
// does not say: this is what the first version of nextEngineSlot got wrong.
const overnight = slotAt("2026-12-07", 23 * 60);
eq(overnight?.minute, 30, "at 23:00 ET the next slot is 00:30 the next morning");
eq(overnight?.date, "2026-12-08", "and it is dated the next day");
eq(slotAt("2026-12-08", 2 * 60 + 35)?.minute, 4 * 60 + 30, "after 02:30 the next slot is the first pre-market pass");
eq(slotAt("2026-12-08", 8 * 60 + 5)?.minute, 9 * 60 + 15, "after 08:00 the next slot is the last pre-market pass");
// The gap from 09:15 to the midday build is longer than the wait window, so a
// run stops there and the 10:00 ET bake's own dispatch restarts the chain.
eq(slotAt("2026-12-08", 9 * 60 + 20), null, "nothing is waited for across the opening bake");
// Sunday evening starts the week; Friday evening and Saturday do not.
eq(slotAt("2026-12-13", 20 * 60 + 5)?.minute, 20 * 60 + 30, "Sunday night runs the overnight passes");
eq(slotAt("2026-12-11", 20 * 60 + 35), null, "Friday night waits for nothing");
eq(slotAt("2026-12-12", 12 * 60), null, "Saturday waits for nothing");
// A half day: after-hours ends at 17:00, so only the 16:30 pass fits.
eq(slotAt("2026-12-24", 16 * 60)?.minute, 16 * 60 + 30, "a half day still runs the 16:30 pass");
eq(slotAt("2026-12-24", 16 * 60 + 35), null, "and nothing after its early after-hours end");
const far = slotAt("2026-12-07", 11 * 60 + 5);
ok(far != null && far.waitMs > 0 && far.waitMs <= MAX_WAIT_MIN * 60000, "the wait is inside the window");
ok(far.atIso === new Date(far.at).toISOString(), "the slot carries its own ISO time");

// ------------------------------------------------------------- the queue
eq(SESSION_QUEUE_KEY, "engines-session.json", "the queue key is the request-time-exclusive one");
const empty = emptySessionQueue();
ok(Array.isArray(empty.batches) && empty.batches.length === 0, "an empty queue has no batch");
eq(readSessionQueue(null).batches.length, 0, "a missing body reads as empty");
eq(readSessionQueue("not json").batches.length, 0, "a broken body reads as empty");
eq(readSessionQueue(JSON.stringify({ batches: "nope" })).batches.length, 0, "a malformed body reads as empty");
const batch = { at: "2026-12-07T22:00:00.000Z", session: "post", quotes: { AAPL: { mid: 10, spot: 10 } } };
ok(validBatch(batch), "a good batch is valid");
ok(!validBatch({ ...batch, at: "nope" }), "a batch with no real time is invalid");
ok(!validBatch({ ...batch, quotes: { AAPL: { mid: 0 } } }), "a batch with a zero price is invalid");
ok(!validBatch({ ...batch, quotes: [] }), "an array of quotes is invalid");
ok(!validBatch(null), "nothing is not a batch");
const q1 = addSessionBatch(empty, batch);
eq(q1.batches.length, 1, "a batch is queued");
eq(addSessionBatch(q1, { ...batch, quotes: {} }).batches.length, 1, "an empty batch is not queued");
eq(addSessionBatch(q1, { at: "nope" }).batches.length, 1, "an invalid batch is not queued");
let many = emptySessionQueue();
for (let i = 0; i < SESSION_BATCHES_KEPT + 10; i++) many = addSessionBatch(many, { ...batch, at: new Date(Date.parse(batch.at) + i * 60000).toISOString() });
eq(many.batches.length, SESSION_BATCHES_KEPT, "the queue is bounded");
ok(Date.parse(many.batches.at(-1).at) > Date.parse(many.batches[0].at), "and keeps the newest");
const q2 = addSessionBatch(q1, { ...batch, at: "2026-12-08T02:00:00.000Z" });
eq(clearAppliedBatches(q2, "2026-12-07T23:00:00.000Z").batches.length, 1, "a bake clears the batches it applied");
eq(clearAppliedBatches(q2, "2026-12-08T03:00:00.000Z").batches.length, 0, "a later bake clears them all");
eq(clearAppliedBatches(q2, "nope").batches.length, 2, "an unreadable cut-off clears nothing");
eq(readSessionQueue(JSON.stringify(q2)).batches.length, 2, "a queue survives a round trip");

// -------------------------------------------------- which names are priced
const isShares = (t) => t.kind === "shares";
const isCore = (id) => id === "trend" || id === "momentum";
const record = { open: [
  { symbol: "aapl", kind: "shares", engine: "reversion" },
  { symbol: "AAPL", kind: "shares", engine: "macro" },
  { symbol: "MSFT", kind: "option", engine: "technicals" },
  { symbol: "SPY", kind: "shares", engine: "trend" },
  { kind: "shares", engine: "macro" },
] };
const syms = sessionSymbols(record, { isShares, isCore });
ok(syms.length === 1 && syms[0] === "AAPL", "only open signal-engine share names are priced, upper-cased and deduped");
eq(sessionSymbols({}, { isShares, isCore }).length, 0, "an empty record prices nothing");

// --------------------------------------------------------- the batched read
function fakeClient(rows, { fail = new Set() } = {}) {
  const calls = [];
  return {
    calls,
    async stockSnapshots(symbols, category) {
      calls.push({ symbols: [...symbols], category });
      if (fail.has(category)) throw new Error("boom");
      return { data: symbols.filter((s) => rows[s]?.category === category).map((s) => ({ symbol: s, ...rows[s].row })) };
    },
  };
}
const row = { bid: 10, ask: 10.04, quote_time: fresh, extend_hour_last_price: 10.02 };
const client = fakeClient({ AAPL: { category: "US_STOCK", row }, SPY: { category: "US_ETF", row } });
const read = await fetchSessionQuotes(client, ["AAPL", "SPY"], { nowMs: now, sessionId: "post" });
eq(Object.keys(read.quotes).sort().join(","), "AAPL,SPY", "both a stock and a fund price");
eq(read.quotes.AAPL.mid, 10.02, "the queued quote carries the mid");
ok(read.quotes.AAPL.source && read.quotes.AAPL.quoteAsOf, "and its source and time");
eq(Object.keys(read.skipped).length, 0, "nothing is skipped");
eq(read.calls, 2, "one call per category");
eq(client.calls[0].category, "US_STOCK", "stocks are asked first");
eq((await fetchSessionQuotes(client, [], { nowMs: now, sessionId: "post" })).calls, 0, "no names means no call");
eq((await fetchSessionQuotes(client, ["AAPL"], { nowMs: now, sessionId: "core" })).skipped.all, "not an extended-hours session", "the regular session is not priced here");
eq((await fetchSessionQuotes({}, ["AAPL"], { nowMs: now, sessionId: "post" })).skipped.all, "no snapshot endpoint", "a client with no snapshot endpoint says so");
const missing = await fetchSessionQuotes(fakeClient({}), ["ZZZZ"], { nowMs: now, sessionId: "post" });
ok(!!missing.skipped.ZZZZ, "a name in no snapshot is skipped with a reason");
eq(Object.keys(missing.quotes).length, 0, "and prices nothing");
const stale = await fetchSessionQuotes(fakeClient({ AAPL: { category: "US_STOCK", row: { bid: 10, ask: 10.04, quote_time: 1 } } }), ["AAPL"], { nowMs: now, sessionId: "post" });
eq(stale.skipped.AAPL, "quote stale", "a stale name is skipped with the quote's own reason");
const broke = await fetchSessionQuotes(fakeClient({ AAPL: { category: "US_STOCK", row } }, { fail: new Set(["US_STOCK"]) }), ["AAPL"], { nowMs: now, sessionId: "post" });
eq(broke.skipped.AAPL, "snapshot read failed", "a failed call is reported, not thrown");
let threw = false;
try { await fetchSessionQuotes({ async stockSnapshots() { const e = new Error("stop"); e.code = "RUN_BUDGET"; throw e; } }, ["AAPL"], { nowMs: now, sessionId: "post" }); }
catch (err) { threw = err?.code === "RUN_BUDGET"; }
ok(threw, "a run-budget stop is passed up");
const perCall = fakeClient(Object.fromEntries(["A", "B", "C"].map((s) => [s, { category: "US_STOCK", row }])));
await fetchSessionQuotes(perCall, ["A", "B", "C"], { nowMs: now, sessionId: "post", perCall: 2 });
ok(perCall.calls.filter((c) => c.category === "US_STOCK").every((c) => c.symbols.length <= 2), "names are read in batches of the given size");

// ---------------------------------------------------- one mirror run's record
// Audit 2026-12-07: a trade an earlier pass sold (queued, not yet folded in by
// a bake) must read as closed at the next pass even if its price came back,
// or the mirror would see it open again after selling it.
{
  const share = (sym, entry) => ({ engine: "reversion", tag: "REV", tradeId: `REV:${sym}-S`, symbol: sym, side: "call", setup: "capitulation",
    entryDate: "2026-12-07T15:30:00.000Z", contract: { structure: "shares", mid: entry, costPct: 0 }, exits: { stop: -5 }, optionPnlPct: 0 });
  const rec = { version: 1, builtAtIso: "2026-12-07T21:10:00.000Z", open: [share("AAA", 100), share("BBB", 50)], closed: [] };
  const before = JSON.stringify(rec);
  const t1 = "2026-12-07T21:30:00.000Z", t2 = "2026-12-07T22:30:00.000Z";
  const first = sessionPassRecord({ record: rec, queue: emptySessionQueue(), quotes: { AAA: { mid: 94, spot: 94 }, BBB: { mid: 50, spot: 50 } }, sessionId: "post", nowIso: t1, step: stepSessionBook });
  eq(first.closed, 1, "the first pass closes the trade past its stop");
  eq(first.queue.batches.length, 1, "and queues its prices for the bake");
  ok(first.record !== rec && first.record.closed.some((t) => t.symbol === "AAA" && t.status === "stop"), "on a copy of the record");
  eq(JSON.stringify(rec), before, "the stored record object is never changed");
  const second = sessionPassRecord({ record: rec, queue: first.queue, quotes: { AAA: { mid: 101, spot: 101 }, BBB: { mid: 50.5, spot: 50.5 } }, sessionId: "post", nowIso: t2, step: stepSessionBook });
  eq(second.pending, 1, "the next pass replays the queued close first");
  ok(second.record.closed.some((t) => t.symbol === "AAA") && !second.record.open.some((t) => t.symbol === "AAA"), "so a sold trade stays closed when its price comes back");
  eq(second.closed, 0, "nothing new closes");
  eq(second.queue, first.queue, "and the queue is left as it was");
  ok(second.record.open.some((t) => t.symbol === "BBB"), "an untouched trade stays open");
  const core = sessionPassRecord({ record: rec, queue: first.queue, step: stepSessionBook });
  ok(!core.record.open.some((t) => t.symbol === "AAA"), "a regular-session mirror run before the next bake also sees the close");
  const none = sessionPassRecord({ record: rec, queue: emptySessionQueue(), step: stepSessionBook });
  eq(none.record, rec, "with nothing queued and no quotes the record is passed through");
  const opts = sessionStepOptions({});
  eq(opts.specs.trend?.core, ENGINES.trend.core, "the bake replays with the live engine specs");
  ok(opts.allocator.mode && typeof opts.brake.enabled === "boolean", "and the run's Allocator mode and loser brake, so their records count these closes");
}

if (failed) { console.error(`extended hours smoke FAILED (${failed} of ${checks} checks)`); process.exit(1); }
console.log(`extended hours smoke passed (${checks} checks)`);
