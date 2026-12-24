// Order flow signals (2026-12-22): option-to-stock volume
// (lib/option-stock-volume.mjs), the move-size read for dealer gamma
// (lib/shadow-move-size.mjs) and the read-only gamma-wall check
// (lib/engines/gamma-wall-check.mjs). Run by engines-smoke. No network.
import assert from "node:assert/strict";
import { addCandidates } from "../lib/self-loop/challengers.mjs";
import { optionVolumeTally, optionStockReads, lastFinishedSession, OS_KEYS, OS_WANT, fundCheck } from "../lib/option-stock-volume.mjs";
import { buildShadowSignals, SHADOW_KEYS, SHADOW_LABELS, SHADOW_SIGNAL_VERSION } from "../lib/shadow-signals.mjs";
import { buildShadowResearch, keyStatus, partialSpearman, SHADOW_PASS } from "../lib/shadow-research.mjs";
import { moveSizeRead, sizeStatus, usualMove, SIZE_KEYS, SIZE_WATCH } from "../lib/shadow-move-size.mjs";
import { gammaWallCheck, wallCases, WALL_CHECK_SESSIONS, WALL_CHECK_MIN } from "../lib/engines/gamma-wall-check.mjs";
import { publicChainFilePayload, SECTORS, TICKERS } from "./build.mjs";

let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log(`  ok ${name}`); };
const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const weekdays = (start, n) => { const out = []; for (const d = new Date(`${start}T12:00:00Z`); out.length < n; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10)); return out; };

// ---- option-to-stock volume --------------------------------------------------
const CLOSE = "2026-12-22T21:10:00.000Z"; // Tue 16:10 ET
const quote = (iso, shares) => ({ regularMarketTime: new Date(iso), regularMarketVolume: shares });
const row = (iso, volume) => ({ lastTradeDate: new Date(iso), volume });
ok("only contracts that traded that session count, over every strike handed in", () => {
  const t = optionVolumeTally(quote("2026-12-22T21:00:00Z", 1e6));
  t.add({ calls: [row("2026-12-22T19:00:00Z", 300), row("2026-12-18T19:00:00Z", 9000), { volume: 50 }], puts: [row("2026-12-22T15:00:00Z", 200), row("2026-12-22T15:00:00Z", 0)] });
  t.add({ calls: [row("2026-12-22T14:40:00Z", 100)] }); t.add(null);
  assert.deepEqual(t.total(), { day: "2026-12-22", contracts: 600, lines: 3, shares: 1e6 });
  assert.equal(optionVolumeTally(null).total(), null);
});
ok("the last finished session: today only from five minutes after the close, half days and holidays from the NYSE table", () => {
  const at = (iso) => lastFinishedSession(Date.parse(iso));
  assert.equal(at("2026-12-22T21:04:00Z"), "2026-12-21"); assert.equal(at("2026-12-22T21:05:00Z"), "2026-12-22");
  assert.equal(at("2026-12-22T16:00:00Z"), "2026-12-21"); assert.equal(at("2026-12-21T16:00:00Z"), "2026-12-18", "Monday reads Friday");
  assert.equal(at("2026-12-24T18:10:00Z"), "2026-12-24", "a 13:00 close"); assert.equal(at("2026-12-25T21:10:00Z"), "2026-12-24", "Christmas");
});
const chain = (contracts, shares, fetched = CLOSE, day = "2026-12-22") => ({ _optVol: { day, contracts, lines: 9, shares }, _fetchedAt: fetched });
// Logged days with their own day's read of 10% for AAA.
const logged = (dates, v = 10, over = {}) => dates.map((date) => ({ date, shadow: { osDay: date, keys: ["r21", "osr"], rows: { AAA: [1, v] }, ...over } }));
const before = weekdays("2026-11-30", 16); // ends Mon 2026-12-21
ok("after the close: contracts x 100 over shares, and against the stock's own average from 10 sessions on", () => {
  assert.equal(before.at(-1), "2026-12-21");
  const o = { nowMs: Date.parse(CLOSE), isFund: (s) => s === "SPY" };
  const r = optionStockReads({ AAA: chain(2000, 1e6), BBB: chain(500, 1e6), SPY: chain(9e5, 1e7), NOV: chain(0, 1e6), NOS: chain(5, null) }, logged(before), o);
  assert.equal(r.day, "2026-12-22"); assert.deepEqual(r.rows, { AAA: { osr: 20, osd: 100 }, BBB: { osr: 5 } }, "funds, no-volume and no-share names left out");
  assert.equal(optionStockReads({ AAA: chain(2000, 1e6) }, logged(before.slice(-9)), o).rows.AAA.osd, undefined, "nine sessions are not enough");
  // Only the newest 20 sessions, and only rows that hold their own day's read.
  const long = [...logged(weekdays("2026-10-01", 40), 90), ...logged(weekdays("2026-11-27", 17), 10)].filter((d, i, a) => a.findIndex((x) => x.date === d.date) === i);
  assert.ok(Number.isFinite(optionStockReads({ AAA: chain(2000, 1e6) }, long, o).rows.AAA.osd));
  const carried = [...logged(before), { date: "2026-12-20", shadow: { osDay: "2026-12-18", keys: ["osr"], rows: { AAA: [900] } } }];
  assert.equal(optionStockReads({ AAA: chain(2000, 1e6) }, carried, o).rows.AAA.osd, 100, "a value carried into the next day is not counted twice");
});
ok("during a session: the part day is never logged; the finished session comes from the log or a chain read after it ended", () => {
  const o = { nowMs: Date.parse("2026-12-22T16:00:00Z") };
  const r = optionStockReads({ AAA: chain(4000, 4e5, "2026-12-22T15:58:00Z") }, logged(before, 12), o);
  assert.equal(r.day, "2026-12-21"); assert.equal(r.rows.AAA.osr, 12, "yesterday's logged value, not today's part day");
  assert.equal(optionStockReads({ AAA: chain(4000, 4e5, "2026-12-22T15:58:00Z") }, [], o), null, "nothing logged, nothing made up");
  // A chain stamped with today's volume but read before the close is refused too.
  assert.equal(optionStockReads({ AAA: chain(4000, 4e5, "2026-12-22T20:59:00Z") }, [], { nowMs: Date.parse(CLOSE) }), null);
});
ok("the shadow block carries both keys, with the session they cover; the in-memory tally never reaches the public file", () => {
  assert.ok(SHADOW_SIGNAL_VERSION >= 12); { const at = SHADOW_KEYS.indexOf(OS_KEYS[0]); assert.deepEqual(SHADOW_KEYS.slice(at, at + OS_KEYS.length), OS_KEYS); } for (const k of OS_KEYS) assert.match(SHADOW_LABELS[k], /low = bullish/);
  const bars = Array.from({ length: 60 }, (_, i) => ({ c: 100 + i }));
  const b = buildShadowSignals({ AAA: { spot: 160, _bars: bars }, BBB: { spot: 50, _bars: bars } }, { builtAtIso: CLOSE, optionStock: { day: "2026-12-22", rows: { AAA: { osr: 20, osd: 100 } } } });
  assert.equal(b.osDay, "2026-12-22"); const os = (row) => OS_KEYS.map((k) => row[b.keys.indexOf(k)] ?? null); assert.deepEqual(os(b.rows.AAA), [20, 100]); assert.deepEqual(os(b.rows.BBB), [null, null]);
  assert.equal(buildShadowSignals({ AAA: { spot: 160, _bars: bars } }, { builtAtIso: CLOSE }).osDay, undefined);
  const pub = publicChainFilePayload({ symbol: "AAA", spot: 160, chains: {}, _bars: [], _optVol: { contracts: 5 }, _fetchedAt: CLOSE });
  assert.ok(!JSON.stringify(pub).includes("_optVol") && !("_fetchedAt" in pub));
  // The option flow reads (from Alpaca's trades since build 53) never reach the public file.
  const flow = publicChainFilePayload({ symbol: "AAA", spot: 160, chains: {}, _bars: [], signedFlow: { balance: 1, src: "trades" }, flowPersist: { balance: 1 }, flowPersistLegacy: { balance: 1 } });
  assert.ok(!/signedFlow|flowPersist/.test(JSON.stringify(flow)) && flow.spot === 160);
});

ok("O/S clears the bar only the way the idea said: low is bullish", () => {
  const read = (s) => ({ 10: { days: 126, ic: 0.05 * s, half1: 0.05 * s, half2: 0.04 * s, partial: 0.05 * s, t: 4 * s, p: 0.0001, q: 0.001 } });
  assert.equal(keyStatus(read(-1), { n: 40 }, SHADOW_PASS, OS_WANT), "pass"); assert.equal(keyStatus(read(1), { n: 40 }, SHADOW_PASS, OS_WANT), "fail");
  assert.equal(keyStatus(read(1), { n: 40 }), "pass", "a key with no stated side is judged as before");
  const r = rng(11), dates = weekdays("2026-08-03", 60), names = Array.from({ length: 24 }, (_, i) => `O${i}`), series = {};
  for (const s of ["SPY", ...names]) { let p = 100; series[s] = { dates, closes: dates.map(() => (p *= 1 + gauss(r) / 100)) }; }
  const days = dates.slice(0, 45).map((date) => ({ date, totals: Object.fromEntries(names.map((s) => [s, gauss(r)])), shadow: { v: 12, keys: ["vrp", "osr"], rows: Object.fromEntries(names.map((s) => [s, [gauss(r), 5 + r() * 20]])) } }));
  const out = buildShadowResearch({ days, series }), k = out.keys.find((x) => x.key === "osr");
  assert.equal(k.want, -1); assert.equal(k.events, null, "no event read: every value is over 0"); assert.ok(out.keys.find((x) => x.key === "vrp").events);
});

ok("the loop's paper test skips a size key and never tries O/S the wrong way round", () => {
  const read = (s) => ({ 10: { days: 60, ic: 0.06 * s, half1: 0.06 * s, half2: 0.05 * s } });
  const got = (k) => addCandidates({ keys: [k] }).map((c) => c.value);
  assert.deepEqual(got({ key: "osr", want: -1, read: read(-1) }), [-1]); assert.deepEqual(got({ key: "osr", want: -1, read: read(1) }), []);
  assert.deepEqual(got({ key: "vrp", read: read(1) }), [1]); assert.deepEqual(got({ key: "vrp", size: { days: 60 }, read: read(1) }), []);
});

// ---- the move-size read --------------------------------------------------------
// 40 names, 130 sessions. Each name's daily noise shrinks on days after a high
// gamma reading when `effect` is on; direction is a coin flip throughout.
function sizeWorld(effect, seed = 7, warm = 70, nDays = 60) {
  const r = rng(seed), dates = weekdays("2026-06-01", warm + nDays + 6), names = Array.from({ length: 40 }, (_, i) => `N${String(i).padStart(2, "0")}`);
  let mkt = 500; const gamma = {}, series = { SPY: { dates, closes: dates.map(() => (mkt *= 1 + (0.8 * gauss(r)) / 100)) } };
  for (const s of names) {
    const base = 0.8 + 2.4 * r(); let px = 100, g = 0; const closes = []; gamma[s] = [];
    for (let i = 0; i < dates.length; i++) {
      const prev = g; // yesterday's reading acts on today's move
      g = 0.9 * g + 0.45 * gauss(r);
      px *= 1 + (base * (effect ? Math.exp(-0.5 * prev) : 1) * gauss(r)) / 100;
      closes.push(px); gamma[s].push(Math.round(g * 1000) / 1000);
    }
    series[s] = { dates, closes };
  }
  const days = dates.slice(warm, warm + nDays).map((date, k) => ({ date, totals: Object.fromEntries(names.map((s) => [s, r() * 10 - 5])), shadow: { v: 12, keys: ["vrp", "gxn"], rows: Object.fromEntries(names.map((s) => [s, [Math.round(gauss(r) * 100) / 100, gamma[s][warm + k]]])) } }));
  return { days, series };
}
ok("size read: finds smaller moves after high gamma, and nothing in noise", () => {
  const on = buildShadowResearch(sizeWorld(true)), off = buildShadowResearch(sizeWorld(false));
  const a = on.keys.find((k) => k.key === "gxn"), b = off.keys.find((k) => k.key === "gxn");
  assert.equal(a.size.days, 60); assert.equal(a.size.names, 40); assert.ok(a.size.ic < -0.1 && a.size.t < -2.5 && a.size.partial < -0.02, JSON.stringify(a.size));
  assert.equal(a.status, "size-watch"); assert.equal(b.status, "size-collecting", JSON.stringify(b.size)); assert.equal(sizeStatus(b.size, -1, SIZE_WATCH), "no-help");
  assert.ok(a.size.daysApart >= 11 && a.size.daysApart <= 13, "one day in five");
  // It is not a direction test: it never counts among the keys that pass or fail that bar.
  assert.equal(on.counts.pass + on.counts.watch + on.counts.fail + on.counts.inconclusive + on.counts.collecting, on.keys.length - 1);
  assert.equal(on.keys.find((k) => k.key === "vrp").size, undefined);
  // Nor is it one of the tries the false-discovery check counts.
  assert.ok(on.keys.find((k) => k.key === "vrp").read["10"].q != null); assert.equal(a.read["10"].q, undefined);
});
ok("size read: funds are left out, so an index fund's small leftover move can't pass it", () => {
  // Ten index-like funds with high gamma that move with the market, in a world where gamma does nothing.
  const w = sizeWorld(false), r = rng(3), funds = Array.from({ length: 10 }, (_, i) => `F${i}`), { dates, closes } = w.series.SPY;
  for (const f of funds) w.series[f] = { dates, closes: closes.map((c) => c * (1 + 0.0002 * r())) };
  for (const d of w.days) for (const f of funds) { d.shadow.rows[f] = [0, 5 + r()]; d.totals[f] = 0; }
  const size = (sectors) => buildShadowResearch({ ...w, sectors }).keys.find((k) => k.key === "gxn").size;
  const all = size(null), stocks = size(Object.fromEntries(funds.map((f) => [f, "ETF"])));
  assert.equal(all.names, 50); assert.ok(all.ic < -0.2 && sizeStatus(all, -1, SIZE_WATCH) === "helps", JSON.stringify(all));
  assert.equal(stocks.names, 40); assert.ok(Math.abs(stocks.ic) < 0.05 && sizeStatus(stocks, -1, SIZE_WATCH) === "no-help", JSON.stringify(stocks));
  // Every covered fund counts as one, DRAM (filed under Semis) included.
  const isFund = fundCheck(SECTORS), funds2 = TICKERS.filter(isFund);
  for (const f of ["SPY", "TLT", "HYG", "KWEB", "EWY", "DRAM"]) assert.ok(funds2.includes(f), f);
  assert.ok(!funds2.includes("MU") && !funds2.includes("SPCX") && funds2.length < 20);
});
ok("size read: the status words, and nothing before 126 days", () => {
  const r = { days: 126, ic: -0.08, half1: -0.05, half2: -0.1, t: -3, partial: -0.05 };
  assert.equal(sizeStatus(r, -1), "helps"); assert.equal(sizeStatus({ ...r, days: 125 }, -1), "collecting"); assert.equal(sizeStatus({ ...r, days: 40, t: -2.6 }, -1, SIZE_WATCH), "helps"); assert.equal(sizeStatus({ ...r, t: -2.6 }, -1), "unclear");
  assert.equal(sizeStatus({ ...r, ic: 0.08, half1: 0.05, half2: 0.1, t: 3 }, -1), "no-help", "bigger moves are not the idea");
  assert.equal(sizeStatus({ ...r, half2: 0.01 }, -1), "no-help"); assert.equal(sizeStatus({ ...r, ic: -0.03 }, -1), "no-help");
  assert.equal(sizeStatus({ ...r, t: -2 }, -1), "unclear"); assert.equal(sizeStatus({ ...r, partial: 0.01 }, -1), "unclear", "option prices already say it");
  assert.equal(sizeStatus({ ...r, t: null }, -1), "unclear");
  assert.equal(moveSizeRead([], "osr", { movesOn: () => new Map() }), null); assert.deepEqual(Object.keys(SIZE_KEYS), ["gxn"]);
  assert.equal(buildShadowResearch({ days: [], series: {} }).keys.length, 0);
});
ok("size read: judged once, on 126 days, and the verdict stands", () => {
  // 40 names, 160 sessions of rows; the build with the 126th result judges.
  const w = sizeWorld(true, 7, 70, 160), book = {}, at = (n, judge = true) => buildShadowResearch({ days: w.days.slice(0, n), series: Object.fromEntries(Object.entries(w.series).map(([s, x]) => [s, { dates: x.dates.slice(0, 70 + n), closes: x.closes.slice(0, 70 + n) }])), verdicts: book, judge, today: w.days[n - 1].date }).keys.find((k) => k.key === "gxn");
  assert.equal(at(130).status, "size-watch"); assert.equal(book["size:gxn"], undefined);
  assert.equal(at(131).status, "size-helps"); const [v] = book["size:gxn"]; assert.equal(v.verdict, "pass"); assert.equal(v.on, w.days[130].date); assert.equal(v.days, 126); assert.ok(v.t <= -3);
  assert.equal(at(150).status, "size-helps"); assert.equal(book["size:gxn"].length, 1);
});
ok("size read: the usual move needs 20 sessions up to that day and never looks past it", () => {
  const dates = weekdays("2026-06-01", 40), closes = dates.map((_, i) => (i <= 25 ? 100 + (i % 2) : 100 + (i % 2) * 30)), stock = { dates, closes, index: new Map(dates.map((d, i) => [d, i])) };
  const u = usualMove(stock, dates[25]);
  assert.ok(u > 2 && u < 2.6, String(u)); assert.equal(usualMove(stock, dates[19]), null); assert.equal(usualMove(stock, "2026-06-06"), null);
  assert.ok(partialSpearman([]) == null && SHADOW_PASS.days === 126);
});

// ---- the gamma-wall check --------------------------------------------------------
// `n` names, flat but for one jump: +`up` ATRs on session `when` for the names in `jump`.
function wallWorld({ n = 30, sessions = 30, start = "2026-11-23", jump = [], up = 1, when = 12 } = {}) {
  const t = weekdays(start, sessions), P = {};
  for (let i = 0; i < n; i++) {
    const s = `W${String(i).padStart(2, "0")}`, c = t.map(() => 100), h = t.map((_, k) => (k === when && jump.includes(s) ? 100 + 2 * up : 100.5));
    P[s] = { S: { t, c, h }, atr: t.map(() => 2), n: t.length };
  }
  return { P, t };
}
ok("wall check: reached against the same distance on other stocks, once per stock per 7 sessions", () => {
  // Wall 1.5% up = 0.75 ATR; ten of thirty stocks jump 1 ATR on session 12.
  const jump = Array.from({ length: 10 }, (_, i) => `W${String(i).padStart(2, "0")}`), { P, t } = wallWorld({ jump });
  const day = (sym, i, wall = 101.5) => ({ sym, date: t[i], wall });
  const r = wallCases(P, [day("W00", 8), day("W00", 9), day("W00", 9), day("W20", 8), day("W01", 1), day("W02", 8, 99), day("W03", 8, 110), day("W04", 25)]);
  assert.deepEqual(r.cases.map((c) => [c.sym, c.hit]), [["W01", 0], ["W00", 1], ["W20", 0]], "jump at session 12 is outside session 1's window and inside session 8's");
  assert.equal(r.cases[1].k, 0.75); assert.equal(Math.round(r.cases[1].base * 29), 9, "nine of the other 29"); assert.equal(Math.round(r.cases[2].base * 29), 10); assert.equal(r.cases[0].base, 0);
  assert.equal(r.sameDay, 1, "the close was already over the wall"); assert.equal(r.waiting, 1); assert.equal(WALL_CHECK_SESSIONS, 7);
  assert.equal(wallCases(P, [day("W00", 9), day("W00", 16)]).cases.length, 2, "seven sessions later is a new case");
  assert.equal(wallCases(P, [day("W00", 8)], { isFund: (s) => s === "W00" }).cases.length, 0);
});
ok("wall check: the engine's own trades (real, shadow, closed shadow) and the logged days from the date the wall rule changed", () => {
  const { P, t } = wallWorld({ sessions: 30 });
  const tr = (symbol, i, over = {}) => ({ engine: "flow", setup: "gamma-wall", symbol, entryDate: `${t[i]}T16:00:00.000Z`, facts: { callWall: 101 }, ...over });
  const days = [["2026-11-20", 1.5], [t[2], 1.5], [t[3], 1.5], [t[12], 6], [t[13], -1], [t[14], null]].map(([date, cw]) => ({ date, shadow: { keys: ["r21", "cw"], rows: { W09: [0, cw] } } }));
  const w = gammaWallCheck({ P, days, record: { open: [tr("W00", 3)], closed: [tr("W01", 3), tr("W01", 3, { contract: { structure: "shares" } }), tr("W02", 3, { setup: "aggressive-flow" })] }, state: { engines: { flow: { shadow: { open: [tr("W03", 4)], closed: [tr("W04", 5, { facts: undefined, callWall: 101 }), tr("W05", 5, { facts: undefined })] } } } } });
  assert.equal(w.setup.n, 4, "an option and its shares twin are one signal; a trade with no wall is left out"); assert.equal(w.wide.n, 1);
  assert.equal(w.setup.read, "collecting"); assert.equal(w.setup.need, WALL_CHECK_MIN.setup); assert.equal(w.setup.reachedPct, 0); assert.equal(w.target, "atr");
  const empty = gammaWallCheck({}); assert.equal(empty.setup.n, 0); assert.equal(empty.wide.read, "collecting");
});
ok("wall check: an answer only with enough cases, and 'more often' only when walls really are reached more", () => {
  // 100+ cases over many starts. Pull: a stock under its wall always touches it; the rest rarely move that far.
  const make = (pull, seed) => {
    const r = rng(seed), t = weekdays("2026-11-23", 80), P = {}, days = [], names = Array.from({ length: 60 }, (_, i) => `P${i}`);
    for (const s of names) P[s] = { S: { t, c: t.map(() => 100), h: t.map(() => 100 + 2 * Math.abs(gauss(r)) * 0.35) }, atr: t.map(() => 2), n: t.length };
    for (let i = 0; i < 70; i += 7) {
      const near = names.filter(() => r() < 0.3), rows = {};
      for (const s of near) { rows[s] = [1.5]; if (pull) P[s].S.h[i + 3] = 101.6; }
      days.push({ date: t[i], shadow: { keys: ["cw"], rows } });
    }
    return gammaWallCheck({ P, days }).wide;
  };
  const yes = make(true, 3), no = make(false, 4);
  assert.ok(yes.n >= 100 && no.n >= 100); assert.equal(yes.read, "more-often", JSON.stringify(yes)); assert.equal(yes.reachedPct, 100); assert.equal(no.read, "no-more-often", JSON.stringify(no)); assert.ok(Math.abs(no.reachedPct - no.basePct) < 12);
});
console.log(`order flow signals smoke: ${passed} checks passed`);
