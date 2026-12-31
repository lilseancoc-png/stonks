// "What is driving this stock" (lib/stock-drivers.mjs, 2026-12-28): the exact
// split, the leader and its 10-session rule, results days, estimates, the
// names given to a re-pricing and the daily record. $0, no network.
//   node scripts/stock-drivers-smoke.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import {
  biggestDays, buildStockDrivers, closeRows, confidenceOf, distanceParts, DRIVER_RULES, driversLogCheck, estimateGaps, estimateSeries, ESTIMATE_SEED_PATH, holdLabels,
  leaderOf, peersThatDecide, resultsRows, SIGNED_DEALS, splitDays, stockDriversOn, storiesFor, undoSplits, updateDriversLog, wholeParts, withEstimates,
} from "../lib/stock-drivers.mjs";
import { DRIVER_GROUPS, DRIVER_GROUP_OF, DRIVER_SKIP, driverGroupOf } from "../lib/stock-driver-groups.mjs";
import { DAYS, gauss, madeUpDrivers, N, rnd, walk } from "./fixtures/stock-drivers.mjs";

let checks = 0;
const t = async (name, fn) => { await fn(); checks++; console.log(`  ok  ${name}`); };
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);
// A small made-up market: SPY, a group of four peers, and stocks whose driver
// is known because it was put there.
const r = rnd(7);
const mkt = Array.from({ length: N }, () => 0.0003 + 0.007 * gauss(r));
const grp = Array.from({ length: N }, () => 0.008 * gauss(r));
const peer = () => mkt.map((m, i) => m + grp[i] + 0.004 * gauss(r));
const P = { SPY: walk(mkt), CRWD: walk(peer()), PANW: walk(peer()), FTNT: walk(peer()), OKTA: walk(peer()) };
const quiet = () => mkt.map((m, i) => 1.1 * m + grp[i] + 0.002 * gauss(r));
const build = (stocks, extra = {}) => buildStockDrivers({ stocks, spy: P.SPY, barsOf: (s) => P[s], deals: {}, ...extra });
const stock = (moves, more = {}) => ({ sym: "ZS", name: "Test", bars: walk(moves), events: [], ...more });

await t("the four parts add up to the site's own distance from its plain 200-day average", () => {
  const m = quiet(); m[470] += 0.2;
  const f = build([stock(m)]).file.stocks.ZS, bars = walk(m), last = bars.slice(-200);
  const avg = last.reduce((a, b) => a + b.c, 0) / 200, gap = (bars.at(-1).c / avg - 1) * 100;
  near(f.gap, gap, 0.06); near(f.avg, avg, 0.006);
  near(f.parts.reduce((a, v) => a + v, 0), f.gap, 0.21);
  // The page rounds the distance it is given, so a 4.46 stored as 4.5 must not show parts for 4 above a total of 5.
  for (let k = 0; k < 60; k++) { const q = quiet(); q[495] += k * 0.0013; const x = build([stock(q)]).file.stocks.ZS; assert.equal(x.whole.reduce((a, v) => a + v, 0), Math.round(x.gap) + 0); }
  assert.equal(f.whole.reduce((a, v) => a + v, 0), Math.round(f.gap), "the whole numbers shown add up too");
  // Before rounding, on every day.
  const d = splitDays({ rows: closeRows(bars), spy: closeRows(P.SPY), peers: [P.CRWD, P.PANW, P.FTNT, P.OKTA].map(closeRows) });
  const cum = [d.market, d.group, d.own].map((a) => { const c = new Float64Array(a.length); for (let i = 1; i < a.length; i++) c[i] = c[i - 1] + a[i]; return c; });
  for (const i of [199, 300, 499]) { const x = distanceParts({ rows: d.rows, cum, i }); near(x.parts.reduce((a, v) => a + v, 0), x.gap, 1e-9); }
});

await t("a planted driver is the one named, and dated from the first day it led", () => {
  const own = quiet(); own[470] += 0.35;                                   // one jump on its own
  const a = build([stock(own)]).file.stocks.ZS;
  assert.equal(a.label, "Re-priced"); assert.equal(a.since, DAYS[470]);
  const b = build([stock(own, { events: [{ date: DAYS[470], session: "AM" }] })]).file.stocks.ZS;
  assert.equal(b.label, "Fundamentals"); assert.equal(b.last, DAYS[470]);
  const saved = { ...P }, g = grp.map((x, i) => x + (i >= 470 ? 0.012 : 0));   // the whole group runs
  for (const s of ["CRWD", "PANW", "FTNT", "OKTA"]) P[s] = walk(mkt.map((m, i) => m + g[i] + 0.002 * gauss(r)));
  const c = build([stock(mkt.map((m, i) => 1.1 * m + g[i] + 0.002 * gauss(r)))]).file.stocks.ZS;
  Object.assign(P, saved);
  assert.equal(c.label, "Sector"); assert.equal(c.confidence, "High");
  const down = mkt.map((m, i) => m - (i >= 440 ? 0.012 : 0)), spy = P.SPY;     // a market fall
  P.SPY = walk(down); const old = { ...P };
  for (const s of ["CRWD", "PANW", "FTNT", "OKTA"]) P[s] = walk(down.map((m, i) => m + grp[i]));
  const e = build([stock(down.map((m, i) => 1.1 * m + grp[i] + 0.002 * gauss(r)))]).file.stocks.ZS;
  Object.assign(P, old); P.SPY = spy; for (const s of Object.keys(saved)) P[s] = saved[s];
  assert.equal(e.label, "Market"); assert.ok(e.gap < 0 && e.parts[0] < 0);
});

await t("the leader needs 40% and 10 points of room", () => {
  assert.equal(leaderOf([10, 1, 1, 1]).lead, 0);
  assert.equal(leaderOf([-10, 1, 1, 1]).lead, 0, "size counts, not sign");
  assert.equal(leaderOf([5, 4.5, 0.2, 0.2]).lead, 4, "too close");
  assert.equal(leaderOf([3.9, 2.1, 2, 2]).lead, 4, "under 40%");
  assert.equal(leaderOf([0, 0, 0, 0]).lead, 4);
});

await t("a new driver must lead 10 sessions in a row; the change is dated from the first", () => {
  const a = holdLabels([...Array(20).fill(0), ...Array(9).fill(1), 0, ...Array(12).fill(1), 2, 2, 2]);
  assert.deepEqual(a.segs, [{ d: 0, i: 0 }, { d: 1, i: 30 }]);
  assert.equal(a.known[38], 0, "not known until the 10th session"); assert.equal(a.known[39], 1);
  assert.deepEqual(a.pending, { d: 2, i: 42, run: 3 });
  // Labels known on a day never change when later days arrive.
  const seq = Array.from({ length: 300 }, () => (r() < 0.9 ? 0 : 0)).map((_, i) => Math.floor(i / 37) % 3);
  const full = holdLabels(seq).known;
  for (const n of [50, 120, 222]) assert.deepEqual(holdLabels(seq.slice(0, n)).known, full.slice(0, n));
});

await t("the past is never rewritten by tomorrow's prices", () => {
  const m = quiet(); m[430] += 0.25;
  const long = build([stock(m)]).file.stocks.ZS, short = build([{ ...stock(m), bars: walk(m).slice(0, 490) }]);
  // Same day, seen on that day and 10 sessions later.
  assert.deepEqual(Object.keys(short.days), [DAYS[489]]);
  assert.equal(long.since, short.file.stocks.ZS.since);
  near(short.file.stocks.ZS.gap, (() => { const b = walk(m).slice(290, 490); return (b.at(-1).c / (b.reduce((a, x) => a + x.c, 0) / 200) - 1) * 100; })(), 0.06);
});

await t("results days: before the open is that day, after the close the next, unknown is the busier day", () => {
  const rows = DAYS.slice(0, 10).map((d, i) => ({ t: d, c: 10, v: i === 4 ? 900 : 100 }));
  const on = (e, deal) => [...resultsRows(rows, [e], deal).flag].map((v, i) => (v ? i : null)).filter((v) => v != null);
  assert.deepEqual(on({ date: DAYS[3], session: "AM" }), [3, 4]);
  assert.deepEqual(on({ date: DAYS[3], session: "PM" }), [4, 5]);
  assert.deepEqual(on({ date: DAYS[3], session: "TBD" }), [4, 5]);
  assert.deepEqual(on({ date: DAYS[4], session: "TBD" }), [4, 5]);
  assert.deepEqual(on({ date: DAYS[9], session: "PM" }), [], "tonight's report has not traded yet");
  assert.deepEqual(on({ date: "2020-01-02" }), []);
  // From the day a takeover is signed, a report is not what moves the price.
  assert.deepEqual(on({ date: DAYS[3], session: "AM" }, DAYS[3]), [], "results published with the offer");
  assert.deepEqual(on({ date: DAYS[2], session: "PM" }, DAYS[4]), [3], "the evening before: only the day before the offer");
  assert.deepEqual(on({ date: DAYS[3], session: "AM" }, DAYS[5]), [3, 4], "well before the offer");
  assert.equal(resultsRows(rows, [{ date: DAYS[3], session: "AM" }], DAYS[3]).last.date, DAYS[3], "the date itself is still known");
});

await t("estimates explain the own move only in its direction and never past it", () => {
  assert.deepEqual(withEstimates([1, 2, 0, 10], 4), [1, 2, 4, 6]);
  assert.deepEqual(withEstimates([1, 2, 0, 10], 40), [1, 2, 10, 0]);
  assert.deepEqual(withEstimates([1, 2, 0, 10], -4), [1, 2, 0, 10]);
  assert.deepEqual(withEstimates([1, 2, 3, 10], 4), [1, 2, 4, 9], "results days already showed 3 of the 4");
  assert.deepEqual(withEstimates([1, 2, -3, 10], 4), [1, 2, 1, 6]);
  assert.deepEqual(withEstimates([1, 2, 3, 10], null), [1, 2, 3, 10]);
});

await t("estimate history: seed joined to the site's rows, splits undone, zero and gaps left out", () => {
  const seed = { dates: ["2026-12-13", "2026-12-20"], rows: { AA: { "2027-01": { i: 0, x: [-100, 0] } } } };
  const s = estimateSeries({ sym: "AA", seed, archive: [{ d: "2026-12-22", y: ["2027-01-31", 2, 1], n: null }, { d: "2026-12-24", y: ["2027-01-31", 2.2, 1], n: null }] })["2027-01"];
  near(s[0].x, Math.log(2) - 0.1); near(s[1].d === "2026-12-20" ? s[1].x : NaN, Math.log(2)); near(s[3].x, Math.log(2.2));
  assert.equal(estimateSeries({ sym: "AA", archive: [{ d: "2026-12-22", y: ["2027-01-31", -1, 1] }] })["2027-01"][0].x, null);
  const late = estimateSeries({ sym: "AA", seed, archive: [{ d: "2027-03-01", y: ["2027-01-31", 2, 1] }] })["2027-01"];
  assert.equal(late.length, 1, "a gap is not joined");
  const sp = undoSplits([{ d: "2026-11-15", x: 3 }, { d: "2026-11-22", x: 3 - Math.log(8) }], [{ date: "2026-11-20", numerator: 8, denominator: 1 }]);
  near(sp[0].x, sp[1].x);
  const cut = undoSplits([{ d: "2026-11-15", x: 3 }, { d: "2026-11-22", x: 1 }], []); near(cut[0].x, 3, 0, "a real cut stays");
  // 200 flat days, then +10% for the last 50: today is above its own average.
  const list = [{ d: DAYS[0], x: 1 }, { d: DAYS[450], x: 1.1 }];
  const g = estimateGaps({ days: DAYS, series: { "2027-12": list }, from: 400 });
  near(g[499], 0.1 - 0.1 * 50 / 200, 1e-9); near(g[440], 0, 1e-12); assert.equal(g[100], null);
  assert.equal(estimateGaps({ days: DAYS, series: { "2027-12": [{ d: DAYS[0], x: 1 }, { d: DAYS[450], x: 3 }] }, from: 400 })[499], null, "a jump that size is not a revision");
  assert.equal(estimateGaps({ days: DAYS, series: { "2027-12": [{ d: DAYS[420], x: 1 }] }, from: 400 })[499], null, "too little history");
});

await t("saved stories are listed as possibilities, and never become the driver's name", () => {
  const rows = DAYS.slice(0, 300).map((d) => ({ t: d, c: 100 })), own = new Float64Array(300); own[250] = -0.2; own[120] = -0.02;
  const line = (o = {}) => ({ threads: [{ subject: "export", label: "Export rules", status: "developing", severity: 3, dir: -1, openedAt: `${DAYS[248]}T12:00:00Z`, lastAt: `${DAYS[290]}T12:00:00Z`, items: [{ title: "Good news", dir: 1, impact: "high" }, { title: "Small", dir: -1, impact: "low" }, { title: "Headline", dir: -1, impact: "high" }], ...o }] });
  const at = (l, part = -20) => storiesFor({ line: l, rows, own, i: 299, part })[0] || null;
  assert.equal(at(line()).label, "Export rules"); assert.ok(at(line()).share > 90);
  assert.equal(at(line()).title, "Headline", "the biggest headline that points the same way");
  assert.equal(at(line({ openedAt: `${DAYS[260]}T12:00:00Z` })), null, "opened after the move");
  assert.equal(at(line({ dir: 1 })), null, "points the other way"); assert.equal(at(line({ dir: 0 })), null, "points no way");
  assert.equal(at(line({ status: "settled" })), null); assert.equal(at(line({ severity: 1 })), null);
  for (const subject of ["results", "guidance", "deal"]) assert.equal(at(line({ subject })), null, subject);
  assert.equal(at(null), null); assert.equal(at(line({ dir: 1 }), 20), null, "the move since then went the other way");
  // On a stock: listed with how much came after it opened, and the label stays
  // "Re-priced" (the one stock this ever named, it named wrongly).
  const m = quiet(); m[440] -= 0.25; m[470] -= 0.1;
  const on = (d) => build([stock(m, { storyline: line({ openedAt: `${DAYS[d]}T12:00:00Z` }) })]).file.stocks.ZS;
  for (const d of [435, 460]) { assert.equal(on(d).label, "Re-priced"); assert.notEqual(on(d).confidence, "High"); assert.equal(on(d).stories[0].label, "Export rules"); }
  assert.ok(on(435).stories[0].share > 90); assert.ok(on(460).stories[0].share < 50);
  // Its biggest days, by how much of today's distance each explains, without results days.
  assert.deepEqual(on(435).big.slice(0, 2).map((x) => x.d), [DAYS[440], DAYS[470]]); assert.ok(on(435).big[0].pct < -20 && on(435).big[0].pct > -25);
  assert.ok(!build([stock(m, { events: [{ date: DAYS[470], session: "AM" }] })]).file.stocks.ZS.big?.some((x) => x.d === DAYS[470]));
  assert.deepEqual(biggestDays({ rows, own, i: 299, part: 20 }), [], "no day went that way"); assert.deepEqual(biggestDays({ rows, own, i: 299, part: null }), []);
});

await t("a signed deal sets the label from its date", () => {
  const m = quiet(); m[480] += 0.3;
  const x = build([stock(m)], { deals: { ZS: { since: DAYS[485], by: "AAA", text: "x" } } }).file.stocks.ZS;
  assert.equal(x.label, "Deal"); assert.equal(x.since, DAYS[485]); assert.equal(x.confidence, "High"); assert.ok(!x.pending);
  assert.equal(build([stock(m)], { deals: { ZS: { since: "2099-01-01" } } }).file.stocks.ZS.label, "Re-priced", "not signed yet");
  for (const d of Object.values(SIGNED_DEALS)) assert.ok(d.source && d.since && d.by);
  // Results on the day of the offer: the jump stays with the stock (the deal), never with fundamentals.
  const j = quiet(); j[485] += 0.3; const ev = [{ date: DAYS[485], session: "AM" }], deals = { ZS: { since: DAYS[485], by: "AAA", text: "x" } };
  const signed = build([stock(j, { events: ev })], { deals }).file.stocks.ZS, not = build([stock(j, { events: ev })], { deals: {} }).file.stocks.ZS;
  assert.ok(signed.parts[3] > 20 && Math.abs(signed.parts[2]) < 1, String(signed.parts)); assert.ok(not.parts[2] > 20 && Math.abs(not.parts[3]) < 1, String(not.parts));
  assert.equal(signed.last, DAYS[485]);
});

await t("a peer list a day behind never becomes the stock's own move", () => {
  const m = quiet(), cut = { ...P };
  for (const s of ["CRWD", "PANW", "FTNT", "OKTA"]) P[s] = P[s].slice(0, -1);
  const x = build([stock(m)]);
  Object.assign(P, cut);
  assert.equal(x.file.stocks.ZS.asOf, DAYS[498]);
  // Peers gone for good: read against the market alone, still adds up.
  const y = buildStockDrivers({ stocks: [stock(m)], spy: P.SPY, barsOf: () => null, deals: {} }).file.stocks.ZS;
  assert.equal(y.asOf, DAYS[499]); assert.equal(y.parts[1], 0); near(y.parts.reduce((a, v) => a + v, 0), y.gap, 0.21);
});

await t("new listings, funds and broken data are left out, not guessed", () => {
  const m = quiet();
  const f = build([stock(m), { sym: "SPCX", bars: walk(m).slice(-120) }, { sym: DRIVER_SKIP[0], bars: walk(m) }, { sym: "NVDA", bars: [{ t: "x", c: "?" }] }]).file;
  assert.deepEqual(Object.keys(f.stocks), ["ZS"]);
  assert.deepEqual(f.skipped.map((s) => [s.s, s.why, s.have]), [["SPCX", "new", 120], ["NVDA", "new", 0]]);
  assert.equal(buildStockDrivers({ stocks: [stock(m)], spy: [], barsOf: () => null }), null);
  assert.equal(build([]), null);
});

await t("confidence is plain and never high for a re-pricing, whose reason is not known", () => {
  const c = (o) => confidenceOf({ held: 1, plain: 1, share: 0.7, second: 0.1, ...o });
  assert.equal(c(), "High"); assert.equal(c({ held: 3, plain: 3 }), "Medium");
  assert.equal(c({ share: 0.45 }), "Low"); assert.equal(c({ plain: 2 }), "Low"); assert.equal(c({ held: 4, plain: 4 }), "No lead"); assert.equal(c({ second: 0.3 }), "Medium"); assert.equal(c({ decides: 1 }), "Low");
});

await t("a peer that alone decides the answer is named, and one that does not is not", () => {
  // The stock follows A. B is only the market with its own noise, so without A
  // the same rise has no group to explain it.
  const g = grp.map((x, i) => x + (i >= 440 ? 0.012 : 0)), rows = closeRows(walk(mkt.map((m, i) => m + g[i] + 0.001 * gauss(r)))), spy = closeRows(P.SPY);
  const A = { s: "A", rows: closeRows(walk(mkt.map((m, i) => m + g[i] + 0.001 * gauss(r)))) }, B = { s: "B", rows: closeRows(walk(mkt.map((m) => m + 0.002 * gauss(r)))) }, A2 = { s: "A2", rows: closeRows(walk(mkt.map((m, i) => m + g[i] + 0.001 * gauss(r)))) }, A3 = { ...A2, s: "A3" };
  const o = { rows, spy, flag: new Uint8Array(rows.length), rel: null, lead: 1, i: rows.length - 1 };
  assert.deepEqual(peersThatDecide({ ...o, peers: [A, B] }), ["A"]);
  assert.deepEqual(peersThatDecide({ ...o, peers: [A, A2, A3] }), []);
  assert.deepEqual(peersThatDecide({ ...o, peers: [A] }), [], "one peer, such as a fund, has nothing to compare with");
});

await t("whole numbers keep the total", () => {
  for (let k = 0; k < 500; k++) { const p = [0, 0, 0, 0].map(() => (r() - 0.5) * 60), s = p.reduce((a, v) => a + v, 0), w = wholeParts(p, s); assert.equal(w.reduce((a, v) => a + v, 0), Math.round(s) + 0); w.forEach((v, i) => assert.ok(Math.abs(v - p[i]) < 1.01)); }
});

await t("the daily record: first write wins, late stocks join their day, old days drop off", () => {
  const day = (d, v = 1, s = "ZS") => ({ [d]: { [s]: [v, v, 1, 2, 3, 4, ""] } });
  const a = updateDriversLog(null, day("2026-12-28")); assert.equal(a.added, 1); assert.equal(a.log.start, "2026-12-28");
  const b = updateDriversLog(a.log, day("2026-12-28", 3)); assert.equal(b.added, 0); assert.equal(b.log.days["2026-12-28"].s.ZS[0], 1, "never rewritten");
  const j = updateDriversLog(a.log, { ...day("2026-12-28", 2, "MU"), ...day("2026-12-29", 2) }); assert.equal(j.added, 2);
  assert.deepEqual(Object.keys(j.log.days["2026-12-28"].s), ["ZS", "MU"]);
  assert.equal(updateDriversLog(a.log, day("2026-12-18")).added, 0, "an old gap stays a gap");
  assert.equal(updateDriversLog(a.log, null).added, 0); assert.equal(updateDriversLog(a.log, { "2026-12-29": {} }).added, 0);
  assert.deepEqual([Object.keys(a.log.days), Object.keys(a.log.days["2026-12-28"].s)], [["2026-12-28"], ["ZS"]], "the input is not changed");
  const c = updateDriversLog(j.log, day("2026-12-30", 1), { keep: 2 });
  assert.deepEqual(Object.keys(c.log.days), ["2026-12-29", "2026-12-30"]); assert.equal(c.log.start, "2026-12-28");
  assert.deepEqual([driversLogCheck(c.log).sessions, driversLogCheck(c.log).changes, driversLogCheck(null).sessions], [2, 1, 0]);
  // A real build: every stock lands on its own last session.
  const m = quiet(), x = build([stock(m)]); assert.deepEqual(Object.keys(x.days), [DAYS[499]]); assert.equal(x.days[DAYS[499]].ZS.length, 7);
});

await t("every covered stock has a group, and every peer has prices on the site", async () => {
  const src = fs.readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
  const tickers = [...src.match(/export const TICKERS = \[([\s\S]*?)\n\];/)[1].replace(/\/\/.*$/gm, "").matchAll(/"([A-Z.]+)"/g)].map((m) => m[1]);
  assert.ok(tickers.length > 70);
  const { WIDE_EXTRAS } = await import("../lib/wide-tier.mjs");
  const funds = new Set(["SPY", "QQQ", "IWM", "SMH", "UVXY", "TLT", "USO", "GLD", "SLV", "KWEB", "EWY", "HYG", ...DRIVER_SKIP]);
  for (const s of tickers) if (!funds.has(s)) assert.ok(DRIVER_GROUP_OF[s], `${s} needs a group in lib/stock-driver-groups.mjs`);
  for (const [s, k] of Object.entries(DRIVER_GROUP_OF)) { assert.ok(tickers.includes(s), `${s} is not covered`); assert.ok(DRIVER_GROUPS[k], k); const g = driverGroupOf(s); assert.ok(!g.peers.includes(s)); assert.ok(g.fund || g.peers.length >= 2, `${s} has too few peers`); }
  assert.ok(WIDE_EXTRAS.includes("ASTS"));
  assert.deepEqual(driverGroupOf("ZZZ", { label: "Its sector", members: ["ZZZ", "A", "B"] }).peers, ["A", "B"]); assert.equal(driverGroupOf("ZZZ"), null);
});

await t("the estimate file is credited, sound and small", () => {
  const f = JSON.parse(fs.readFileSync(new URL(`../${ESTIMATE_SEED_PATH}`, import.meta.url), "utf8"));
  assert.match(f.license, /ShareAlike 4\.0/); assert.match(f.source, /post-no-preference/);
  assert.ok(Object.keys(f.rows).length > 60); assert.deepEqual([...f.dates].sort(), f.dates);
  for (const [s, y] of Object.entries(f.rows)) for (const [k, v] of Object.entries(y)) { assert.match(k, /^20\d\d-\d\d$/); assert.ok(v.i >= 0 && v.i + v.x.length <= f.dates.length, `${s} ${k}`); assert.ok(v.x.every((x) => x === null || Number.isInteger(x))); }
});

await t("the page's file: every stock whole, small, and the page only draws it", async () => {
  const { file } = madeUpDrivers();
  assert.deepEqual(["CSCO", "NKE", "ZS", "NVDA"].map((s) => file.stocks[s].label), ["Re-priced", "Fundamentals", "Deal", "Re-priced"]);
  assert.equal(file.counts.reduce((a, v) => a + v, 0), Object.keys(file.stocks).length);
  for (const [s, x] of Object.entries(file.stocks)) {
    const n = x.line.p.length, D = x.line.dates || file.dates;
    assert.equal(n, 252, s); assert.equal(D.length, n); assert.equal(D.at(-1), x.asOf); assert.equal(x.line.ai.at(-1), n - 1); assert.equal(x.line.ai.length, x.line.a.length);
    assert.equal(x.line.segs[0].i, 0); for (let i = 1; i < x.line.segs.length; i++) assert.ok(x.line.segs[i].i > x.line.segs[i - 1].i && x.line.segs[i].d !== undefined);
    assert.ok(!/NaN|undefined/.test(JSON.stringify(x))); assert.ok(x.moves.every((v) => v >= 0 && v <= 100));
    if (x.since) assert.equal(x.since, D[x.line.segs.at(-1).i]);
  }
  const { renderAppJs } = await import("./render/app-js.mjs"); const app = renderAppJs();
  assert.match(app, /function drvMountStock/); assert.match(app, /'stock-drivers'/);
  const { OWNER_PAGE_IDS } = await import("../lib/owner-access-policy.mjs"), { isPremiumKey } = await import("../lib/premium-keys.mjs"), { OPTIONAL_BAKE_KEYS } = await import("../lib/data-ownership.mjs"), { isBackupLocalKey } = await import("../lib/data-archive.mjs");
  assert.ok(OWNER_PAGE_IDS.includes("stock-drivers"), "the page is private");
  for (const k of ["stock-drivers.json", "stock-drivers-log.json"]) { assert.ok(isPremiumKey(k), `${k} is Owner only`); assert.ok(OPTIONAL_BAKE_KEYS.includes(k)); }
  assert.ok(isBackupLocalKey("stock-drivers-log.json"), "the record is backed up");
});

await t("the build step: files, switch, failure, and a public log without a single stock name", async () => {
  const { mkdtemp, readFile, readdir, rm, writeFile } = await import("node:fs/promises"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const { writeStockDriverFiles, readStockDriversLog } = await import("./build.mjs");
  const { bars } = madeUpDrivers(), dir = await mkdtemp(join(tmpdir(), "drivers-")), said = [], real = [console.log, console.warn];
  const chains = Object.fromEntries(["SPY", "NVDA", "CSCO", "NKE", "ZS", "WMT", "CRWD", "PANW", "FTNT", "OKTA"].map((s) => [s, { marketState: "REGULAR", _patternBars: [...bars[s], { t: "2026-12-28", c: 1, v: 1 }], fundamentals: { name: s }, earningsHx: { events: [], next: { date: "2027-02-01" } }, ivRank: { iv: 0.4, mean: 0.5 } }]));
  const run = async (o = {}) => { console.log = console.warn = (m) => said.push(String(m)); try { return await writeStockDriverFiles({ chains, builtAtIso: "2026-12-28T16:00:00Z", dataDir: dir, env: {}, ...o }); } finally { [console.log, console.warn] = real; } };
  const read = async (k) => JSON.parse(await readFile(join(dir, k), "utf8"));
  try {
    await run();
    const f = await read("stock-drivers.json"), log = await read("stock-drivers-log.json");
    assert.equal(f.asOf, DAYS[499], "today's unfinished session is left out"); assert.equal(Object.keys(f.stocks).length, 9);
    assert.equal(f.stocks.NVDA.iv.x, 0.8); assert.equal(f.stocks.NVDA.next, "2027-02-01");
    assert.deepEqual(Object.keys(log.days), [DAYS[499]]); assert.equal(f.log.sessions, 1);
    // Later the same day: the page file is new, the record is not touched.
    await rm(join(dir, "stock-drivers-log.json")); await run({ priorLog: log });
    assert.deepEqual(await readdir(dir), ["stock-drivers.json"], "no new row, no write");
    // A record that is there but can't be read is never written over: the page
    // is still new and says so. None at all is a first run and starts one.
    assert.equal(await readStockDriversLog(dir), null);
    for (const bad of ["", "{\"days\":{\"2026-12-23\":", "null", "[]", "{\"v\":1}", "{\"days\":[]}"]) {
      await writeFile(join(dir, "stock-drivers-log.json"), bad);
      const prior = await readStockDriversLog(dir); assert.equal(prior, false, bad);
      const out = await run({ priorLog: prior }); assert.equal(Object.keys(out.file.stocks).length, 9);
      assert.equal(await readFile(join(dir, "stock-drivers-log.json"), "utf8"), bad); assert.deepEqual((await read("stock-drivers.json")).log, { unreadable: true });
    }
    await writeFile(join(dir, "stock-drivers-log.json"), JSON.stringify(log)); assert.deepEqual(await readStockDriversLog(dir), log);
    await rm(join(dir, "stock-drivers-log.json"));
    // Off: the page says so and the record stays where it is.
    await run({ env: { STOCK_DRIVERS: "0" }, priorLog: log }); assert.equal((await read("stock-drivers.json")).off, true); assert.equal((await readdir(dir)).length, 1);
    // Nothing usable, or broken input: no throw and the stored copy stays.
    await writeFile(join(dir, "stock-drivers.json"), "{\"kept\":1}");
    assert.equal(await run({ chains: {} }), null); assert.equal(await run({ chains: { NVDA: null, SPY: { _patternBars: "x" } } }), null); assert.equal((await read("stock-drivers.json")).kept, 1);
    assert.ok(said.length >= 5);
    for (const line of said) assert.ok(!/\b(?:NVDA|CSCO|NKE|ZS|WMT|CRWD|PANW|FTNT|OKTA)\b/.test(line), `a stock is named in a public log: ${line}`);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

await t("switch, rules and no way into a pick", () => {
  assert.ok(stockDriversOn({})); assert.ok(!stockDriversOn({ STOCK_DRIVERS: "0" })); assert.ok(!stockDriversOn({ STOCK_DRIVERS: "off" }));
  assert.equal(DRIVER_RULES.window, 200); assert.equal(DRIVER_RULES.hold, 10);
  // Research only: nothing that grades, picks or trades may read it.
  const root = new URL("../", import.meta.url).pathname, bad = [];
  const scan = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = `${dir}/${e.name}`; if (e.isDirectory()) scan(p); else if (/\.m?js$/.test(e.name) && /stock-drivers?(?:-groups)?\.mjs|stock-drivers\.json/.test(fs.readFileSync(p, "utf8"))) bad.push(p.slice(root.length)); } };
  scan(`${root}lib/engines`);
  for (const f of ["top-picks.mjs", "news-vote.mjs", "price-explain.mjs"]) if (fs.existsSync(`${root}lib/${f}`) && /stock-driver/.test(fs.readFileSync(`${root}lib/${f}`, "utf8"))) bad.push(f);
  assert.deepEqual(bad, []);
});

console.log(`stock-drivers smoke: ${checks} checks passed`);
process.exit(0); // build.mjs keeps handles open
