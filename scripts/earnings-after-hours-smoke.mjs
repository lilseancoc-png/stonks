// Smoke test: the 19:00 ET after-hours earnings read (lib/earnings-after-hours.mjs,
// scripts/earnings-after-hours.mjs). Offline: fixed quotes, a temp data dir for
// the script's out-of-window run. No network, no AI.
//   node scripts/earnings-after-hours-smoke.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EARNINGS_AFTER_HOURS_KEY, inAfterHoursWindow, afterHoursReporters,
  buildAfterHoursRead, mergeAfterHoursFile, stampAfterHoursReads,
} from "../lib/earnings-after-hours.mjs";
import { etClock, sessionForDate } from "../lib/us-equity-calendar.mjs";
import { OVERNIGHT_EXCLUSIVE_KEYS, keysForScannerOwner } from "../lib/data-ownership.mjs";
import { SOURCES } from "../lib/source-health.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// 1. The window: 17:00-21:59 ET on a trading day only.
const at = (iso) => { const c = etClock(Date.parse(iso)); return inAfterHoursWindow(c, sessionForDate(c.date)); };
ok(at("2026-12-22T00:04:00Z"), "Monday 2026-12-21 19:04 ET is inside the window");
ok(at("2026-12-23T00:04:00Z"), "Tuesday 2026-12-22 19:04 ET is inside the window");
ok(!at("2026-12-22T21:30:00Z"), "16:30 ET is before the window");
ok(!at("2026-12-23T03:05:00Z"), "22:05 ET is past the window");
ok(!at("2026-12-26T00:04:00Z"), "Christmas evening is no trading day");
ok(!at("2026-12-27T00:04:00Z"), "Saturday evening is no trading day");
ok(at("2026-12-25T00:04:00Z"), "the 12-24 half day still has an evening read");

// 2. Reporters: today's after-close (PM) and unconfirmed (TBD) reports only.
const today = "2026-12-22";
const chains = {
  AAA: { earningsHx: { next: { date: today, session: "PM", impliedMovePct: 0.065 }, events: [] } },
  BBB: { earningsHx: { next: { date: today, session: "AM", impliedMovePct: 0.04 }, events: [] } },
  CCC: { earningsHx: { next: null, events: [{ date: today, session: "PM", epsActual: 1.2, epsEstimate: 1, surprisePct: 20, impliedMovePct: 0.05 }] } },
  DDD: { earningsHx: { next: { date: today, session: "TBD" }, events: [] } },
  EEE: { earningsHx: { next: { date: "2026-12-23", session: "PM" }, events: [] } },
};
const reps = afterHoursReporters({ chains, todayEt: today });
eq(reps.map((r) => r.sym), ["AAA", "CCC", "DDD"], "after-close and unconfirmed reporters, sorted");
eq(reps.find((r) => r.sym === "AAA").impliedMovePct, 0.065, "implied move kept as the stored fraction");
eq(reps.find((r) => r.sym === "DDD").session, "TBD", "unconfirmed time stays TBD");

// 3. The read: percent moves from the post-market quote; stale quotes refused.
const close = new Date("2026-12-22T21:00:00Z"), post = new Date("2026-12-22T23:55:00Z");
const quotes = {
  AAA: { regularMarketPrice: 100, regularMarketTime: close, postMarketPrice: 91, postMarketChangePercent: -9, postMarketTime: post },
  CCC: { regularMarketPrice: 50, regularMarketTime: close, postMarketPrice: 52, postMarketTime: post },
  // DDD still carries yesterday's regular close: no after-hours move today.
  DDD: { regularMarketPrice: 20, regularMarketTime: new Date("2026-12-21T21:00:00Z"), postMarketPrice: 21, postMarketTime: post },
  SPY: { regularMarketPrice: 600, regularMarketTime: close, postMarketPrice: 601.2, postMarketChangePercent: 0.2, postMarketTime: post },
};
const entry = buildAfterHoursRead({ chains, quotes, todayEt: today, capturedAtIso: "2026-12-23T00:04:00.000Z" });
eq([entry.date, entry.session, entry.priced, entry.pending], [today, "afterhours", 2, 1], "two priced, one pending");
const aaa = entry.reporters.find((r) => r.sym === "AAA");
eq([aaa.chPct, aaa.price, aaa.vsImplied], [-9, 91, 1.38], "AAA -9% against ±6.5% priced");
eq(entry.reporters.find((r) => r.sym === "CCC").chPct, 4, "CCC move derived from the close when no percent is sent");
eq(entry.reporters.find((r) => r.sym === "CCC").surprisePct, 20, "EPS surprise carried");
eq(entry.reporters.find((r) => r.sym === "DDD").chPct, null, "a stale regular close gives no move");
eq(entry.indexes.map((i) => i.sym), ["SPY"], "index moves listed when quoted");
const empty = buildAfterHoursRead({ chains: {}, quotes: {}, todayEt: today, capturedAtIso: "2026-12-23T00:04:00.000Z" });
eq([empty.reporters.length, empty.priced, empty.pending], [0, 0, 0], "an evening with no reporters still makes an entry");

// 4. The rolling file: same-day entries replace, older days kept, cap.
let file = mergeAfterHoursFile(null, { date: "2026-12-21", reporters: [] }, { builtAtIso: "x" });
file = mergeAfterHoursFile(file, entry, { builtAtIso: "y" });
file = mergeAfterHoursFile(file, { ...entry, priced: 9 }, { builtAtIso: "z" });
eq(file.days.map((d) => d.date), ["2026-12-21", today], "a rerun replaces the same evening");
eq(file.latest.priced, 9, "latest is the newest read");
eq(mergeAfterHoursFile({ days: Array.from({ length: 5 }, (_, i) => ({ date: `2026-12-0${i + 1}` })) }, { date: "2026-12-09" }, { keepDays: 3 }).days.map((d) => d.date),
  ["2026-12-04", "2026-12-05", "2026-12-09"], "kept days are capped");

// 5. The bake's fold onto the earnings history.
const store = { tickers: {
  AAA: { events: [{ date: today, session: "PM" }] },
  CCC: { events: [{ date: today, session: "PM", ahMovePct: 0.01 }] },
  DDD: { events: [{ date: today }] },
} };
const forced = { ...entry, date: "2026-12-21", forced: true, reporters: [{ sym: "AAA", chPct: 5 }] };
const { stamped } = stampAfterHoursReads(store, { days: [forced, entry] });
eq(stamped, 1, "one new move stamped");
eq(store.tickers.AAA.events[0].ahMovePct, -0.09, "stored as a fraction like movePct");
eq(store.tickers.AAA.events[0].ahAtIso, "2026-12-23T00:04:00.000Z", "read time kept");
eq(store.tickers.CCC.events[0].ahMovePct, 0.01, "an existing stamp is never overwritten");
ok(store.tickers.DDD.events[0].ahMovePct === undefined, "no move, no stamp");
ok(!store.tickers.BBB, "never creates a ticker row");
eq(stampAfterHoursReads(store, { days: [entry] }).stamped, 0, "a second fold changes nothing");
eq(stampAfterHoursReads({ tickers: {} }, null).stamped, 0, "a missing file is a no-op");

// 6. Wiring: the job-owned key, the source health row.
ok(OVERNIGHT_EXCLUSIVE_KEYS.includes(EARNINGS_AFTER_HOURS_KEY), "the overnight job owns the file");
ok([...keysForScannerOwner("overnight")].includes(EARNINGS_AFTER_HOURS_KEY), "the overnight push carries it");
const row = SOURCES.find((s) => s.key === EARNINGS_AFTER_HOURS_KEY);
ok(row && row.path === "latest" && row.zeroOk && row.unchangedOk, "source health reads latest, quiet evenings are fine");

// 7. The script outside its window writes nothing and needs no network.
const run = spawnSync(process.execPath, [resolve(__dirname, "earnings-after-hours.mjs"), "--now=2026-12-22T15:00:00Z", "--marker=/nonexistent/dir/marker"], { encoding: "utf8", timeout: 60000 });
eq(run.status, 0, `out-of-window run exits 0 (${run.stderr})`);
ok(/outside 17:00-21:59 ET/.test(run.stdout), "out-of-window run says so");

console.log(`earnings-after-hours smoke: ${checks} checks passed`);
