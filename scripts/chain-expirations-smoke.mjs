// Settled same-day expirations stay out of the baked chain and the browser
// gamma read (QC of builds #473-#522). Yahoo keeps today's expiration listed
// after the 16:00 ET close; the 16:10 ET bake used to ship that dead chain.
// Pure; no network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { liveExpirationDates } from "./build.mjs";
import { computeGexSummary, gexExpirations } from "../lib/gex.mjs";
import { inMonthlyWeek, liveExpirations, nextMonthly, pickScanExpirations, weekEnds } from "../lib/scan-expirations.mjs";

const day = (iso) => new Date(`${iso}T00:00:00Z`);
const listed = [day("2026-11-06"), day("2026-11-09"), day("2026-11-13")];
const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

// Friday 2026-11-06: 15:59 ET keeps today's expiration, 16:10 ET drops it.
assert.deepEqual(liveExpirationDates(listed, sec("2026-11-06T20:59:00Z")).map((d) => d.toISOString().slice(0, 10)),
  ["2026-11-06", "2026-11-09", "2026-11-13"], "before the close today's expiration is live");
assert.deepEqual(liveExpirationDates(listed, sec("2026-11-06T21:10:00Z")).map((d) => d.toISOString().slice(0, 10)),
  ["2026-11-09", "2026-11-13"], "after the 16:00 ET close today's expiration is dropped");
// Daylight time: the close is 20:00Z.
assert.deepEqual(liveExpirationDates([day("2026-07-10"), day("2026-07-17")], sec("2026-07-10T20:05:00Z")).map((d) => d.toISOString().slice(0, 10)),
  ["2026-07-17"], "under daylight time the close is 20:00Z");
assert.deepEqual(liveExpirationDates([null, "x", day("2026-11-13")], sec("2026-11-06T21:10:00Z")).length, 1, "bad rows are skipped");
assert.deepEqual(liveExpirationDates(undefined), []);

// Server GEX already drops a settled expiration; the browser copy must use the
// same close-time test, not a rounded day count.
const row = (s, oi) => ({ s, b: 1, a: 1.1, l: 1, iv: 0.3, oi, v: 0 });
const chains = {
  [sec("2026-11-06T00:00:00Z")]: { c: [row(100, 900000)], p: [] },
  [sec("2026-11-13T00:00:00Z")]: { c: [row(110, 10)], p: [row(90, 10)] },
};
const after = computeGexSummary(chains, 100, { now: Date.parse("2026-11-06T21:10:00Z") });
assert.notEqual(after.callWall?.strike, 100, "the settled 0DTE strike is not a wall after the close");

const appJs = await readFile(new URL("./render/app-js.mjs", import.meta.url), "utf8");
const gexStart = appJs.indexOf("function computeGex(entry, spot)");
assert.ok(gexStart > 0, "browser computeGex exists");
const gexBody = appJs.slice(gexStart, gexStart + 1500);
assert.match(gexBody, /chainExpiryCloseEpochSec\(sec\) \* 1000 > now/, "browser GEX drops an expiration at its close, like lib/gex.mjs");
assert.doesNotMatch(gexBody, /if \(dte < 0\) continue;/, "the rounded-day test is gone");

const build = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
assert.match(build, /const expirations = liveExpirationDates\(allExp\)\.slice\(0, MAX_EXPIRATIONS\);/,
  "the bake slices MAX_EXPIRATIONS from live expirations only");

// The scanners pick by date (lib/scan-expirations.mjs), not the first two on
// the list. NVDA as listed on Friday Dec 11, 2026 after the close: Monday,
// Wednesday and Friday expirations, then Fridays, then monthlies.
const iso = (list) => list.map((d) => (typeof d === "number" ? new Date(d * 1000) : d).toISOString().slice(0, 10));
const at = (s) => Date.parse(s);
const nvda = ["2026-12-11", "2026-12-14", "2026-12-16", "2026-12-18", "2026-12-21", "2026-12-23", "2026-12-24", "2026-12-28",
  "2026-12-30", "2026-12-31", "2027-01-08", "2027-01-15", "2027-01-22", "2027-02-19", "2027-03-19"].map(day);
const fridays = ["2026-12-18", "2026-12-24", "2026-12-31", "2027-01-08", "2027-01-15", "2027-02-19"].map(day);
assert.deepEqual(iso(pickScanExpirations(nvda, at("2026-12-11T22:00:00Z"))), ["2026-12-18", "2026-12-24"],
  "week ends only: the Dec 18 monthly and Christmas week's Thursday, never the Dec 14 / Dec 16 dailies");
assert.deepEqual(iso(pickScanExpirations(nvda, at("2026-12-22T15:00:00Z"))), ["2026-12-24", "2026-12-31", "2027-01-15"],
  "between monthlies the next one is read as well (New Year's week ends on Thursday)");
assert.deepEqual(iso(pickScanExpirations(fridays, at("2026-12-14T15:00:00Z"))), ["2026-12-18", "2026-12-24"],
  "a stock with Friday expirations only keeps the same two while one is the monthly");
assert.deepEqual(iso(pickScanExpirations(["2026-12-18", "2027-01-15", "2027-02-19"].map(day), at("2026-12-14T15:00:00Z"))),
  ["2026-12-18", "2027-01-15"], "monthlies only: the first two, as before");
assert.deepEqual(iso(pickScanExpirations(nvda, at("2026-12-18T20:59:00Z"))), ["2026-12-18", "2026-12-24", ], "Friday before the close keeps today's expiration");
assert.deepEqual(iso(pickScanExpirations(nvda, at("2026-12-18T21:10:00Z"))), ["2026-12-24", "2026-12-31", "2027-01-15"], "after the close it is gone");
assert.deepEqual(iso(pickScanExpirations(nvda, at("2026-12-18T00:00:00Z"))), iso(pickScanExpirations(nvda, at("2026-12-18T20:00:00Z"))),
  "the flow scan picks as of the start of the day, so its set holds through the 16:00 ET scan");
assert.deepEqual(pickScanExpirations(undefined), []);
assert.deepEqual(liveExpirations([null, "x", day("2026-11-13")], at("2026-11-06T21:10:00Z")).length, 1, "bad rows are skipped");
assert.deepEqual([inMonthlyWeek("2027-01-15"), inMonthlyWeek("2027-01-22"), inMonthlyWeek("2025-04-17"), inMonthlyWeek("2026-12-14")], [true, false, true, true],
  "a Thursday before Good Friday is the monthly; a Monday in the monthly week is caught by weekEnds");
assert.deepEqual(iso(weekEnds(nvda).slice(0, 4)), ["2026-12-11", "2026-12-18", "2026-12-24", "2026-12-31"]);
assert.equal(nextMonthly([day("2027-03-19")], at("2026-12-22T15:00:00Z")), null, "a monthly three months away is not the next one");

// Gamma: the nearest eight expirations, plus the next monthly when they stop
// short of it. Dec 11 NVDA: eight reached Dec 31, not Jan 15.
const secs = nvda.map((d) => d.getTime() / 1000);
const dec22 = at("2026-12-22T15:00:00Z"), live22 = secs.filter((s) => s * 1000 > dec22);
assert.deepEqual(iso(gexExpirations(live22, dec22)), ["2026-12-23", "2026-12-24", "2026-12-28", "2026-12-30", "2026-12-31", "2027-01-08", "2027-01-15", "2027-01-22"],
  "eight that include the monthly stay eight");
const spy = ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-04", "2027-01-05", "2027-01-08", "2027-01-15"]
  .map((d) => day(d).getTime() / 1000);
assert.deepEqual(iso(gexExpirations(spy, dec22)).slice(-2), ["2027-01-04", "2027-01-15"], "daily expirations: the next monthly is added");
const monthlyChains = Object.fromEntries(spy.map((s) => [s, { c: [row(105, 10)], p: [row(95, 10)] }]));
monthlyChains[spy.at(-1)] = { c: [row(110, 500000)], p: [] };
assert.equal(computeGexSummary(monthlyChains, 100, { now: dec22 }).callWall.strike, 110, "the monthly's big strike is the gamma wall");
// The browser copy of the monthly rule gives the same answer.
const fnSrc = appJs.slice(appJs.indexOf("function gexNextMonthly(secs, now){"), appJs.indexOf("// Pure: builds the full strike"));
const browserMonthly = new Function(`var GEX_MONTHLY_MAX_DAYS = 45; ${fnSrc}; return gexNextMonthly;`)();
for (const [list, now] of [[secs, at("2026-12-11T15:00:00Z")], [live22, dec22], [spy, dec22], [[secs.at(-1)], dec22], [[], dec22]]) {
  assert.equal(browserMonthly(list, now), nextMonthly(list, now), "browser and server agree on the next monthly");
}

// Both scanners use the picker.
for (const f of ["scan-oi", "scan-unusual"]) {
  const src = await readFile(new URL(`./${f}.mjs`, import.meta.url), "utf8");
  assert.match(src, /const expirations = pickScanExpirations\(expirationDates/, `${f} picks its expirations by date`);
}

console.log("chain-expirations smoke ok");
