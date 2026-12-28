// Offline checks for lib/shadow-research.mjs: a planted signal is found on the
// universe and after the grade, a grade-copy reads near zero after the grade,
// noise stays "collecting" or "fail", trades are read from entry snapshots,
// market gauges get a time-series read, and the evidence board carries it.
import { buildShadowResearch, eventRead, partialSpearman, keyStatus, tradeRead, eventTradeRead, gaugeValue, GAUGE_VALID_FROM_VERSION, KEY_VALID_FROM_DATE, shadowDays, SHADOW_PASS, SHADOW_WATCH } from "../lib/shadow-research.mjs";
import { adjustedMoveSource, bhQ, gradeRankIc, pOfT, tOfRho } from "../lib/ic-bar.mjs";
import { prepareSeries, residualMovesOn } from "../lib/grade-research.mjs";
import { buildShadowSignals, shadowValue, shadowMarketGauges, SHADOW_KEYS, SHADOW_SIGNAL_VERSION, SHADOW_LABELS, SHADOW_MARKET_LABELS, altDataGauges, resemblesGauges, insiderFromStructure } from "../lib/shadow-signals.mjs";
import { backfillGamma, GAMMA_MARKET_KEYS } from "../lib/gamma-history.mjs";
import { computeGexSummary } from "../lib/gex.mjs";
import { buildEntrySnapshot } from "../lib/trade-snapshot.mjs";
import { buildPicksRunRecord } from "../lib/picks-run-archive.mjs";
import { buildEvidenceBoard } from "../lib/evidence-board.mjs";

let failed = 0;
const ok = (name, cond) => { console.log(`${cond ? "✓" : "✗"} ${name}`); if (!cond) failed++; };

// ---- synthetic universe: 40 names, 120 sessions ----------------------------
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const N = 40, DAYS = 120;
const dates = [];
{ const d = new Date(Date.UTC(2026, 0, 5)); while (dates.length < DAYS) { if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); } }
const syms = Array.from({ length: N }, (_, i) => `S${String(i).padStart(2, "0")}`);
// Each day each name gets a hidden "quality" q; the planted key equals q plus
// noise and the next 10 sessions' return leans on q. The grade is independent
// noise except for the "copy" key, which equals the grade.
const quality = {}; // sym -> array per day
const series = {};
for (const s of syms) {
  quality[s] = Array.from({ length: DAYS }, () => rnd() * 2 - 1);
  const closes = [100];
  for (let i = 1; i < DAYS; i++) {
    // forward-looking drift: the return into day i leans on quality from ~10 days earlier
    const q = quality[s][Math.max(0, i - 10)];
    closes.push(closes[i - 1] * (1 + q * 0.008 + (rnd() - 0.5) * 0.01));
  }
  series[s] = { dates, closes };
}
series.SPY = { dates, closes: Array.from({ length: DAYS }, (_, i) => 400 + i * 0.3 + Math.sin(i / 7)) };
const keys = ["plant", "noise", "copy", "flat"];
const days = dates.slice(0, 100).map((date, i) => {
  const totals = {}, rows = {};
  for (const s of syms) {
    const grade = Math.round((rnd() * 10 - 5) * 10) / 10;
    totals[s] = grade;
    rows[s] = [quality[s][i] + (rnd() - 0.5) * 0.3, rnd() * 2 - 1, grade, 1];
  }
  return { date, totals, shadow: { v: 9, keys, rows, mkt: { g1: Math.sin(i / 5), g2: quality.S00[i] } } };
});
const closed = [];
for (let i = 0; i < 40; i++) {
  const side = i % 2 ? "put" : "call";
  const v = rnd() * 2 - 1;
  const pnl = (side === "put" ? -v : v) * 40 + (rnd() - 0.5) * 10;
  closed.push({ symbol: syms[i % N], side, outcome: pnl > 0 ? "win" : "loss", optionPnlPct: pnl, entrySnapshot: { v: 2, shadow: { plant: v, noise: rnd() * 2 - 1 } } });
}
closed.push({ symbol: "X", side: "call", outcome: "void", optionPnlPct: null, entrySnapshot: { shadow: { plant: 1 } } });

const res = buildShadowResearch({ days, series, closed });
const byKey = Object.fromEntries(res.keys.map((k) => [k.key, k]));
ok("every logged key is reported, the constant key included", res.keys.length === 4 && byKey.flat);
ok("shadow days counted with first and last date", res.days === 100 && res.first === dates[0] && res.last === dates[99]);
const plant10 = byKey.plant.read["10"];
ok("the planted key shows a clearly positive 10-day IC, t from non-overlapping days", plant10.ic > 0.15 && plant10.days >= 80 && plant10.t > 2 && plant10.nonOverlap.days >= 8);
ok("both halves agree for the planted key", plant10.half1 > 0 && plant10.half2 > 0);
ok("the planted key keeps its read after the grade", plant10.partial > 0.1);
ok("the non-overlapping sub-read is kept", plant10.nonOverlap && plant10.nonOverlap.days < plant10.days && plant10.nonOverlap.ic > 0);
ok("the grade copy reads about zero after the grade", Math.abs(byKey.copy.read["10"].partial ?? 0) < 0.05);
ok("the constant key has no rank read", byKey.flat.read["10"].ic == null && byKey.flat.read["10"].days === 0);
ok("noise is not passed", byKey.noise.status !== "pass");
ok("trade read: 40 decided trades, void left out, side-signed value tracks the P&L", byKey.plant.trades.n === 40 && byKey.plant.trades.ic > 0.5 && byKey.noise.trades.n === 40);
ok("the planted key is worth watching at 100 days, and nothing is decided yet", byKey.plant.status === "watch" && !byKey.plant.verdict && res.counts.watch === 1 && res.counts.pass === 0 && byKey.plant.test.n === 1 && byKey.plant.test.need === 126 && byKey.plant.test.days === plant10.days);
ok("decided trades with a snapshot counted", res.decidedTrades === 40 && res.pass.days === SHADOW_PASS.days);
const g = Object.fromEntries(res.gauges.map((x) => [x.key, x]));
ok("every read carries its own t, and the bar carries both new limits", plant10.partialT != null && byKey.plant.read["5"].t != null && byKey.plant.trades.t > 2 && g.g1.t != null && res.pass.t === 3 && res.watch.t === 2.5 && res.watch.days === 40 && res.pass.fdr === 0.1 && plant10.q <= 0.1);
ok("the report says which move it scored on and how many keys were judged together", res.move === "adjusted" && res.judged === 3);
ok("market gauges get a non-overlapping time-series read against SPY", g.g1 && g.g1.n >= 8 && typeof g.g1.rho === "number" && g.g2.latest != null && g.g2.latestDate === dates[99]);
ok("keyStatus: too few trades keeps collecting", keyStatus({ "10": { days: 130, ic: 0.1, half1: 0.1, half2: 0.1, partial: 0.1 } }, { n: 10 }) === "collecting");
ok("keyStatus: a sign flip between halves fails", keyStatus({ "10": { days: 130, ic: 0.05, half1: 0.1, half2: -0.02, partial: 0.05 } }, { n: 40 }) === "fail");
ok("keyStatus: a read the grade already explains is inconclusive", keyStatus({ "10": { days: 130, ic: 0.05, half1: 0.05, half2: 0.05, partial: 0.005 } }, { n: 40 }) === "inconclusive");
{
  const big = { days: 130, ic: 0.05, half1: 0.05, half2: 0.05, partial: 0.05 };
  ok("keyStatus: large and stable with a small t is not proven yet, not failed", keyStatus({ "10": { ...big, t: 1.9, q: 0.05 } }, { n: 40 }) === "inconclusive" && keyStatus({ "10": big }, { n: 40 }) === "inconclusive");
  ok("keyStatus: a t over the bar that the false-discovery check rejects is not proven", keyStatus({ "10": { ...big, t: 3.4, q: 0.3 } }, { n: 40 }) === "inconclusive");
  ok("keyStatus: both limits met passes, a t against the average does not", keyStatus({ "10": { ...big, t: 3.1, q: 0.08 } }, { n: 40 }) === "pass" && keyStatus({ "10": { ...big, t: -3.1, q: 0.08 } }, { n: 40 }) === "inconclusive");
  ok("keyStatus: t 2.5 to 3 clears only the watch bar, and 125 days are not 126", keyStatus({ "10": { ...big, t: 2.7, q: 0.08 } }, { n: 40 }) === "inconclusive" && keyStatus({ "10": { ...big, t: 2.7, q: 0.08 } }, { n: 40 }, SHADOW_WATCH) === "pass" && keyStatus({ "10": { ...big, days: 125, t: 4, q: 0.01 } }, { n: 40 }) === "collecting");
}
{
  // ---- the bar's own arithmetic (lib/ic-bar.mjs), against known values -----
  const near = (a, b, tol = 0.0005) => Math.abs(a - b) <= tol;
  ok("p of t: Student t, not the normal curve (t 2.262 on 10 dates is 5%)", near(pOfT(2.262, 10), 0.05) && near(pOfT(-2.262, 10), 0.05) && near(pOfT(3.182, 4), 0.05) && pOfT(null, 10) === null && pOfT(2, 1) === null);
  ok("Benjamini-Hochberg: the textbook step-up, blanks not counted as tests", JSON.stringify(bhQ([0.01, null, 0.04, 0.03, 0.5]).map((q) => (q == null ? null : Math.round(q * 1e4) / 1e4))) === JSON.stringify([0.04, null, 0.0533, 0.0533, 0.5]));
  ok("t of one rank correlation", near(tOfRho(0.5, 27), 2.8868) && tOfRho(1, 30) === null && tOfRho(0.5, 3) === null);
}
{
  // ---- the adjusted move: a key that only picks high-beta names in a rising
  // market. Raw returns pay it; the adjusted move does not. And the adjusted
  // map is the grade research's own.
  let sd = 3; const r = () => { sd = (sd * 1103515245 + 12345) & 0x7fffffff; return sd / 0x7fffffff - 0.5; };
  const T = 160, dts = Array.from({ length: T }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)), mkt = dts.map(() => 0.004 + r() * 0.012);
  const mk = (f) => { const c = [100]; for (let i = 1; i < T; i++) c.push(c[i - 1] * (1 + f(i))); return { dates: dts, closes: c }; };
  const beta = (j) => 0.4 + (j % 6) * 0.35, ser = { SPY: mk((i) => mkt[i]) }, sectors = {};
  for (let j = 0; j < 36; j++) { ser[`B${j}`] = mk((i) => beta(j) * mkt[i] + r() * 0.006); sectors[`B${j}`] = ["Semis", "Banks", "Software"][j % 3]; }
  const dd = dts.slice(70, 145).map((date) => ({ date, totals: Object.fromEntries(Array.from({ length: 36 }, (_, j) => [`B${j}`, r()])), shadow: { v: 9, keys: ["hb"], rows: Object.fromEntries(Array.from({ length: 36 }, (_, j) => [`B${j}`, [beta(j)]])) } }));
  const { SPY, ...noSpy } = ser;
  const raw = buildShadowResearch({ days: dd, series: noSpy, sectors }), adj = buildShadowResearch({ days: dd, series: ser, sectors });
  ok("a high-beta key looks strong on raw moves and like nothing on adjusted ones", raw.move === "raw" && adj.move === "adjusted" && raw.keys[0].read["10"].ic > 0.4 && Math.abs(adj.keys[0].read["10"].ic) < 0.12);
  const got = adjustedMoveSource({ series: ser, sectors }).at(dd[5].date, 10, Object.keys(dd[5].totals));
  const wantReady = residualMovesOn(dd[5].date, Object.fromEntries(Object.entries(ser).map(([k, v]) => [k, prepareSeries(v)])), prepareSeries(SPY), sectors, 10);
  ok("the adjusted move is the grade research's residual, name by name", got.size === 36 && wantReady.size === 36 && [...got].every(([s, m]) => Math.abs(m.residual - wantReady.get(s).residual) < 1e-9));
  ok("no SPY closes: no adjusted source", adjustedMoveSource({ series: noSpy }) === null);
  // Rank skill of the grade itself, from outcome rows.
  const keys = ["d", "et", "s", "side", "tot", "spot", "out", "ev", "mk", "r1", "r5", "r10", "r20"], rows = [];
  for (let i = 70; i < 145; i++) for (let j = 0; j < 36; j++) { const c = ser[`B${j}`].closes; rows.push([dts[i], "11:00", `B${j}`, "call", beta(j), c[i], null, null, null, null, null, (c[i + 10] / c[i] - 1) * 100, null]); }
  const rk = gradeRankIc({ keys, rows }, { series: ser, sectors });
  ok("the grade's rank skill: raw and adjusted side by side, each with a t", rk.raw.avg > 0.4 && Math.abs(rk.adjusted.avg) < 0.12 && rk.raw.t > 2 && rk.adjusted.runs === 75 && rk.adjusted.indep === 8 && gradeRankIc({ keys, rows }, { series: null }).adjusted === null && gradeRankIc(null, {}).raw === null);
  const dated = buildEvidenceBoard({ outcomes: { keys, rows }, closed: [], builtAtIso: "2026-12-10T16:00:00Z", today: "2026-12-10", rankIc: rk }).tests.find((x) => x.id === "early-look");
  ok("the dated direction tests show the raw t beside their correlation", dated.read && dated.read.t === rk.raw.t);
}
ok("partial Spearman of x with y given z=x is null (nothing left)", partialSpearman([{ x: 1, y: 2, z: 1 }, { x: 2, y: 1, z: 2 }, { x: 3, y: 5, z: 3 }, { x: 4, y: 4, z: 4 }]) === null);
ok("tradeRead ignores trades without the key", tradeRead([{ side: "call", outcome: "win", optionPnlPct: 5, entrySnapshot: { shadow: {} } }], "plant").n === 0);
ok("an empty input yields an empty, well-formed report", (() => { const r = buildShadowResearch({}); return r.days === 0 && r.keys.length === 0 && r.gauges.length === 0 && r.counts.pass === 0; })());

{
  // ---- hfp was wrong until its fund list was cleaned: older days and trades are
  // left out of the read, by date; the other keys keep every day (2027-01-06).
  const from = KEY_VALID_FROM_DATE.hfp, at = (n) => new Date(Date.parse(from + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  const day = (date) => ({ date, totals: { A: 1, B: 2 }, shadow: { v: 13, keys: ["fls", "hfp", "lrb"], rows: { A: [1, 2, 3], B: [4, 0, 6] }, mkt: { g: 1 } } });
  const raw = [day(at(-30)), day(at(-1)), day(at(0)), day(at(1))], copy = JSON.stringify(raw), got = shadowDays(raw);
  ok("days before the fix lose hfp and nothing else", got.length === 4 && got.slice(0, 2).every((d) => JSON.stringify(d.shadow) === JSON.stringify({ v: 13, keys: ["fls", "lrb"], rows: { A: [1, 3], B: [4, 6] }, mkt: { g: 1 } })));
  ok("the day of the fix and later days keep it, and the stored rows are not changed", got.slice(2).every((d) => d.shadow.keys.length === 3 && d.shadow.rows.A[1] === 2) && JSON.stringify(raw) === copy);
  const trade = (entryDate, kind) => ({ side: "call", outcome: "win", optionPnlPct: 5, entryDate, entrySnapshot: { shadow: { hfp: 2, fls: 1 } }, ...(kind ? { eventPlay: { kind } } : {}) });
  const trades = [trade(at(-1)), trade(at(0)), trade(at(3)), trade(undefined)], plays = [trade(at(-1), "earnings"), trade(at(2), "earnings")];
  ok("trades opened before the fix are left out for hfp only", tradeRead(trades, "hfp").n === 2 && tradeRead(trades, "fls").n === 4 && eventTradeRead(plays, "hfp").n === 1 && eventTradeRead(plays, "fls").n === 2);
  ok("the report counts only the days since the fix", buildShadowResearch({ days: raw }).keys.find((k) => k.key === "hfp").daysLogged === 2 && buildShadowResearch({ days: raw }).keys.find((k) => k.key === "fls").daysLogged === 4);
}

// ---- shadow v3 with crowd facts and the market gauges ----------------------
const bars = Array.from({ length: 60 }, (_, i) => ({ c: 100 + i, v: 1000 }));
const crowd = {
  etDate: "2026-11-09",
  rollup: [{ symbol: "AAA", shortPct: 55.5, shortZ20: 1.8, borrowFeePct: 6.25, redditMentions: 30, redditVsAvg7: 3.5, wikiRatio30: 2.1, watchersPct7d: 4, perpFundingAnnualPct: 35, perpVsClosePct: -2.5, redditMentionsPctile: 90, wikiRatio30Pctile: 80, watchersPct7dPctile: 70 },
    { symbol: "BBB", shortPct: 40, shortZ20: -0.2 }],
  putCall: { stats: { equity: { value: 0.72, avg20: 0.65, z250: 1.1, pct250: 84 }, total: { value: 1.05 } } },
  cot: { contracts: { ES: { groups: { levFund: { net: -150000, z3y: -1.4 }, assetMgr: { z3y: 0.9 } } }, NQ: { groups: { levFund: { z3y: 0.3 } } }, VX: { groups: { levFund: { net: -60000, z3y: -0.5 } } } } },
  marginDebt: { summary: { yoyPct: 18.2, momPct: 1.1, peak: { fromPeakPct: -2 } } },
  levFlows: { totals: { bullUsd5d: 1.2e9, bearUsd5d: -3e8 } },
  builtAtIso: "2026-11-09T16:10:00.000Z",
  kalshi: { series: { KXINX: { headline: { impliedMean: 7000, band80: [6790, 7140] }, events: [{ closeTime: "2026-11-13T21:00:00.000Z" }] }, KXRECSSNBER: { headline: { prob: 0.2 } } } },
  shortVolume: { market: { latest: ["2026-11-06", 47.3] } },
};
const chains = { AAA: { spot: 160, _bars: bars }, BBB: { spot: 50, _bars: bars } };
const sh = buildShadowSignals(chains, { builtAtIso: "2026-11-09T16:10:00Z", crowd });
ok("current-version keys carry the crowd keys and the rows use them", sh.v === SHADOW_SIGNAL_VERSION && sh.v >= 9 && sh.keys.length === SHADOW_KEYS.length && shadowValue(sh, "AAA", "sv") === 55.5 && shadowValue(sh, "AAA", "bf") === 6.25 && shadowValue(sh, "AAA", "pgp") === -2.5);
ok("attention is the mean percentile of the three attention reads", shadowValue(sh, "AAA", "att") === 80);
ok("a name without a crowd row leaves the crowd keys empty", shadowValue(sh, "BBB", "bf") == null && shadowValue(sh, "BBB", "sv") === 40);
ok("market gauges ride the block once", sh.mkt && sh.mkt.pc === 0.72 && sh.mkt.pcp === 84 && sh.mkt.cotEsZ === -1.4 && sh.mkt.mdYoy === 18.2 && sh.mkt.levBull5 === 1.2e9 && sh.mkt.kxWid === 2.44 && sh.mkt.kxRec === 20 && sh.mkt.svm === 47.3);
ok("no crowd payload: no gauges, rows unchanged", !("mkt" in buildShadowSignals(chains, { builtAtIso: "2026-11-09T16:10:00Z" })) && shadowMarketGauges(null) === null);
{
  const bb = buildShadowSignals(chains, { builtAtIso: "2026-11-09T16:10:00Z", defaultChance: { AAA: 12.345 }, buildout: { score: 4.5, credit: { baa: 1.51 } } });
  ok("booms & busts: epd per name and the sign score + Baa spread as gauges", shadowValue(bb, "AAA", "epd") === 12.35 && shadowValue(bb, "BBB", "epd") == null && bb.mkt.bsl === 4.5 && bb.mkt.baa === 1.51 && !("pc" in bb.mkt));
}
{
  // ---- version 5: borrow, leverage distress, insider, Alt Data, Resembles now
  const ch5 = { AAA: { spot: 160, _bars: bars, impliedBorrow: { ratePct: 3.456 } }, BBB: { spot: 50, _bars: bars }, CCC: { spot: 20, _bars: bars } };
  const forcedLiquidation = { rows: [
    { symbol: "AAA", current: true, pledge: { confirmed: true }, stress: { score: 40 } },
    { symbol: "AAA", current: true, pledge: { confirmed: true }, stress: { score: 55 } },
    { symbol: "BBB", current: true, pledge: { confirmed: false }, stress: { score: 90 } },
  ] };
  const leverageDistress = {
    hotFunds: { asOf: "2026-11-09T15:58:00Z", funds: [{ cik: "1" }], coverage: { bulk: { status: "ok" } }, stockLinks: [{ symbol: "AAA", stressedDaysOfVolume: 1.25 }] },
    rebalance: { asOf: "2026-11-09T15:58:00Z", rows: [{ underlying: "AAA", pctOfAdv: 4.5, side: "sell" }, { underlying: "BBB", pctOfAdv: 2, side: "buy" }] },
    clusters: { today: { date: "2026-11-09", names: [{ symbol: "CCC" }] } },
  };
  const structure = { companies: { AAA: { completeFrom: "2026-09-01", owners: { a: { tx: [{ date: "2026-11-01", code: "P" }] }, b: { tx: [{ date: "2026-11-02", code: "P" }, { date: "2026-10-30", code: "S" }] }, c: { tx: [{ date: "2026-11-03", code: "A" }] } } },
    BBB: { completeFrom: "2026-11-01", owners: { a: { tx: [{ date: "2026-11-05", code: "S" }] } } } } };
  const ins = insiderFromStructure(structure, "2026-11-09T16:10:00Z");
  ok("insider counts distinct open-market buyers and sellers, only on a fully covered window", ins.AAA.buyers === 2 && ins.AAA.sellers === 1 && !("BBB" in ins) && insiderFromStructure(null, "2026-11-09T16:10:00Z") === null);
  const extra = { ...altDataGauges({ accelerators: { summary: { focus: { change30dPct: 23.2 } } }, ram: { spot: { items: [{ m1Pct: 3.7 }, { m1Pct: 15.9 }, { m1Pct: -1 }] } }, aiCapex: { totals: { yoyPct: 64.7 } } }),
    ...resemblesGauges({ matches: [{ id: "war", study: "war" }, { id: "witching", study: "witching" }, { id: "crash", study: "crash" }], studies: { war: { summary: { d20: { medianPct: 1.5 } } }, crash: { summary: { d20: { medianPct: -2.5 } } } } }) };
  ok("alt-data and resembles gauges: GPU 30d, DRAM median, capex y/y, stress analogs only", extra.gpu30 === 23.2 && extra.dram30 === 3.7 && extra.cxYoy === 64.7 && extra.rnw === 2 && extra.rnf === -0.5);
  ok("stale alt data is left out", !("gpu30" in altDataGauges({ accelerators: { stale: true, summary: { focus: { change30dPct: 5 } } } })));
  const v5 = buildShadowSignals(ch5, { builtAtIso: "2026-11-09T16:10:00Z", forcedLiquidation, leverageDistress, insider: ins, marketExtra: extra });
  ok("v5: implied borrow, highest confirmed pledge stress, pressured hot-fund days", shadowValue(v5, "AAA", "ibr") === 3.46 && shadowValue(v5, "AAA", "fls") === 55 && shadowValue(v5, "BBB", "fls") == null && shadowValue(v5, "AAA", "hfp") === 1.25 && shadowValue(v5, "BBB", "hfp") === 0);
  ok("v5: signed rebalance, cluster hit flag, insider net", shadowValue(v5, "AAA", "lrb") === -4.5 && shadowValue(v5, "BBB", "lrb") === 2 && shadowValue(v5, "CCC", "lrb") == null && shadowValue(v5, "CCC", "csh") === 1 && shadowValue(v5, "AAA", "csh") === 0 && shadowValue(v5, "AAA", "ins") === 1 && shadowValue(v5, "BBB", "ins") == null);
  ok("v5: the extra gauges ride the market row", v5.mkt.gpu30 === 23.2 && v5.mkt.rnw === 2);
  const failedScreen = buildShadowSignals(ch5, { builtAtIso: "2026-11-09T16:10:00Z", leverageDistress: { hotFunds: { funds: [], coverage: { bulk: { status: "failed" } } } } });
  ok("v5: a failed 13F screen logs no hot-fund zeros", shadowValue(failedScreen, "BBB", "hfp") == null);
  // The collector failed and the bake carried the prior day's payload: the
  // daily reads are left out instead of logged as today's (the next day,
  // 2026-11-10, after 20:00 ET on the 9th is still the 9th in ET).
  const carried = buildShadowSignals(ch5, { builtAtIso: "2026-11-10T15:10:00Z", forcedLiquidation, leverageDistress });
  ok("v5: a carried prior-day leverage payload logs no hfp, lrb or csh", shadowValue(carried, "AAA", "hfp") == null && shadowValue(carried, "AAA", "lrb") == null && shadowValue(carried, "CCC", "csh") == null && shadowValue(carried, "AAA", "fls") === 55);
  const lateEt = buildShadowSignals(ch5, { builtAtIso: "2026-11-10T01:30:00Z", forcedLiquidation, leverageDistress });
  ok("v5: the same ET day counts even after midnight UTC", shadowValue(lateEt, "AAA", "lrb") === -4.5 && shadowValue(lateEt, "CCC", "csh") === 1);
  const dup = resemblesGauges({ matches: [{ id: "crash", study: "crash" }, { id: "vol", study: "crash" }, { id: "war", study: "war" }], studies: { crash: { summary: { d20: { medianPct: -4 } } }, war: { summary: { d20: { medianPct: 2 } } } } });
  ok("resembles: matches that share a study count it once in the forward median", dup.rnw === 3 && dup.rnf === -1);
  ok("resembles: the single-stock squeeze match is not a stress analog", resemblesGauges({ matches: [{ id: "squeeze", study: "squeeze" }], studies: { squeeze: { summary: { d20: { medianPct: 40 } } } } }).rnw === 0);
  const evt = eventTradeRead([
    { side: "call", outcome: "win", optionPnlPct: 30, eventPlay: { kind: "earnings" }, entrySnapshot: { shadow: { att: 80 } } },
    { side: "put", outcome: "loss", optionPnlPct: -50, eventPlay: { kind: "earnings" }, entrySnapshot: { shadow: { att: 90 } } },
    { side: "call", outcome: "loss", optionPnlPct: -50, eventPlay: { kind: "macro" }, entrySnapshot: { shadow: { att: 10 } } },
  ], "att");
  ok("earnings event-play read: side-signed means for winners and losers, macro plays left out", evt.n === 2 && evt.winMean === 80 && evt.lossMean === -90);
  const oldDay = { date: "2026-11-10", shadow: { v: 4, mkt: { levBull5: 0, pc: 0.6 } } }, newDay = { date: "2026-11-13", shadow: { v: 5, mkt: { levBull5: 5e8 } } };
  ok("gauge values logged before the fixing version are ignored", GAUGE_VALID_FROM_VERSION.levBull5 === 5 && gaugeValue(oldDay, "levBull5") === null && gaugeValue(oldDay, "pc") === 0.6 && gaugeValue(newDay, "levBull5") === 5e8);
}
{
  // ---- version 6: prediction-market odds (lib/prediction predictionShadow)
  const odds = { rows: { AAA: { pmn: 3, pmo: 12.345 }, BBB: { pmn: 0 } }, mkt: { pmCut: 64, pmPol: 2.1, pmJmp: 4 } };
  const v6 = buildShadowSignals(chains, { builtAtIso: "2026-11-09T16:10:00Z", odds, marketExtra: { rnw: 1 } });
  ok("v6: linked-contract count and signed odds move per name, zero kept as measured", shadowValue(v6, "AAA", "pmn") === 3 && shadowValue(v6, "AAA", "pmo") === 12.35 && shadowValue(v6, "BBB", "pmn") === 0 && shadowValue(v6, "BBB", "pmo") == null);
  ok("v6: cut odds, policy churn and jump count ride the market row beside the other extras", v6.mkt.pmCut === 64 && v6.mkt.pmPol === 2.1 && v6.mkt.pmJmp === 4 && v6.mkt.rnw === 1);
  const none = buildShadowSignals(chains, { builtAtIso: "2026-11-09T16:10:00Z" });
  ok("v6: no tracker run logs no odds keys", shadowValue(none, "AAA", "pmn") == null && !none.mkt);
}
{
  // ---- version 9: policy and news (lib/policy-news policyNewsShadow)
  const policyNews = { rows: { AAA: { frn: 2, nvr: 3.456, ntn: -1.234 }, BBB: { frn: 0 } }, mkt: { frp: 3, nvs: 5 } };
  const v8 = buildShadowSignals(chains, { builtAtIso: "2026-11-19T15:10:00Z", policyNews, marketExtra: { rnw: 2 } });
  ok("v8: Register count, news volume ratio and tone change per name, zero kept as measured", shadowValue(v8, "AAA", "frn") === 2 && shadowValue(v8, "AAA", "nvr") === 3.46 && shadowValue(v8, "AAA", "ntn") === -1.23 && shadowValue(v8, "BBB", "frn") === 0 && shadowValue(v8, "BBB", "nvr") == null);
  ok("v8: presidential documents and news spikes ride the market row beside the other extras", v8.mkt.frp === 3 && v8.mkt.nvs === 5 && v8.mkt.rnw === 2);
}
{
  // ---- version 10: dealer gamma (lib/gamma-history.mjs)
  const now = "2026-12-22T21:10:00Z", nowMs = Date.parse(now), sec = (d) => String(Date.parse(`${d}T00:00:00Z`) / 1000);
  const days60 = Array.from({ length: 60 }, (_, i) => ({ t: new Date(nowMs - (60 - i) * 86400000).toISOString().slice(0, 10), c: 100, v: 1e6 }));
  const near = (c, p) => ({ [sec("2026-12-24")]: { c: [{ s: 100, oi: c, iv: 0.3 }, { s: 110, oi: c, iv: 0.3 }], p: [{ s: 98, oi: p, iv: 0.3 }] } });
  const ch = { SPY: { spot: 100, _bars: days60, chains: near(50000, 9000) }, AAA: { spot: 100, _bars: days60, chains: near(100, 50000) }, NEW: { spot: 100, _bars: days60.slice(-5), chains: near(100, 100) } };
  const v10 = buildShadowSignals(ch, { builtAtIso: now });
  const whole = computeGexSummary(ch.AAA.chains, 100, { now: nowMs });
  ok("v10: net gamma as % of average dollar volume, signed", shadowValue(v10, "AAA", "gxn") < 0 && Math.abs(shadowValue(v10, "AAA", "gxn") - (whole.net / 1e8) * 100) < 0.006 && shadowValue(v10, "SPY", "gxn") > 0);
  ok("v10: too few sessions of volume = no per-stock value", shadowValue(v10, "NEW", "gxn") == null);
  const spy = computeGexSummary(ch.SPY.chains, 100, { now: nowMs });
  ok("v10: the SPY gauges carry net gamma in $ billions and the distance from the flip price", Math.abs(v10.mkt.gxSpy - spy.net / 1e9) < 0.006 && Math.abs(v10.mkt.gxfSpy - (100 / spy.flip - 1) * 100) < 0.006 && !("gxQqq" in v10.mkt));
  ok("v10: every gamma key has a label", !!SHADOW_LABELS.gxn && GAMMA_MARKET_KEYS.length === 6 && GAMMA_MARKET_KEYS.every((k) => SHADOW_MARKET_LABELS[k]));
  // The backfill gives an older day the same numbers from its archived close.
  const old = (date, extra = {}) => ({ date, totals: {}, shadow: { v: 9, keys: ["im21", "sv"], rows: { AAA: [1.5], SPY: [null, 40] }, mkt: { pc: 0.7 }, ...extra } });
  const logged = [old("2026-11-30"), old("2026-12-18"), old("2026-12-21"), old("2026-12-22")];
  const bars21 = { AAA: ch.AAA, SPY: ch.SPY };
  const asked = [];
  const archived = { "2026-12-21": { date: "2026-12-21", at: "2026-12-21T21:10:00Z", symbols: { AAA: ch.AAA, SPY: ch.SPY, GONE: { spot: null, chains: {} } } } };
  const load = async (d) => { asked.push(d); return archived[d] || null; };
  const filled = await backfillGamma(logged, { today: "2026-12-22", loadChains: load, barsOf: (s) => bars21[s] });
  const d21 = logged[2].shadow;
  ok("backfill: only recent earlier days are asked for, only archived ones filled", filled.join() === "2026-12-21" && asked.join() === "2026-12-18,2026-12-21" && logged[1].shadow.keys.length === 2);
  ok("backfill: the key and values are added and the old ones stay in place", d21.keys.join() === "im21,sv,gxn" && d21.rows.AAA[0] === 1.5 && d21.rows.AAA[1] === null && d21.rows.AAA[2] < 0 && d21.rows.SPY[1] === 40 && d21.mkt.pc === 0.7 && d21.mkt.gxSpy > 0);
  ok("backfill: a filled day is not read again", (await backfillGamma(logged, { today: "2026-12-22", loadChains: load, barsOf: (s) => bars21[s] })).length === 0 && asked.filter((d) => d === "2026-12-21").length === 1);
}
const snap = buildEntrySnapshot({ symbol: "AAA", pillars: {} }, chains.AAA, { shadow: sh });
ok("entry snapshot v2 copies the crowd keys and the market gauges", snap.v === 2 && snap.shadow.bf === 6.25 && snap.shadow.att === 80 && snap.mkt.pcp === 84);
const snapNoMkt = buildEntrySnapshot({ symbol: "AAA", pillars: {} }, chains.AAA, { shadow: sh, market: false });
ok("market=false leaves the gauges out", !("mkt" in snapNoMkt) && snapNoMkt.shadow.sv === 55.5);
const run = buildPicksRunRecord({ builtAtIso: "2026-11-09T16:10:00Z", scored: [{ sym: "AAA", total: 5, side: "call", pillars: {}, data: chains.AAA }], picks: { rosterMeta: {} }, shadow: sh });
ok("run archive rows carry the shadow row and the run carries the gauges once", run.rows[0].shadow.bf === 6.25 && !("mkt" in run.rows[0]) && run.mkt.pc === 0.72);
const board = buildEvidenceBoard({ closed: [], shadowDays: 100, builtAtIso: "2026-11-09T16:10:00Z", today: "2026-11-09", shadow: res });
const row = board.tests.find((t) => t.id === "shadow-signals");
ok("evidence board: the shadow test reads the research and the table rides the board", row.read.keys === 4 && row.read.watching.join() === "plant" && row.read.measured === 0 && row.verdict === null && row.status === "collecting" && row.progress.need === 136 && board.shadow.keys.length === 4);

// ---- judged once (2026-12-23, lib/pass-rule.mjs) ----------------------------
// 40 names, 340 sessions: "plant" works for the first 140 and stops, "late"
// does the opposite, "noise" never does. Run as the daily build runs it: the
// newest 160 logged days, one growing verdict book.
{
  const D = 340, dts = [];
  for (const d = new Date(Date.UTC(2026, 0, 5)); dts.length < D; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) dts.push(d.toISOString().slice(0, 10));
  const q = {}, w = {}, ser = { SPY: { dates: dts, closes: dts.map((_, i) => 400 + i * 0.3 + Math.sin(i / 7)) } };
  for (const s of syms) {
    const a = rnd() * 2 - 1, b = rnd() * 2 - 1;
    q[s] = dts.map(() => a + (rnd() - 0.5) * 0.4); w[s] = dts.map(() => b + (rnd() - 0.5) * 0.4);
    const c = [100];
    for (let i = 1; i < D; i++) { const j = Math.max(0, i - 10); c.push(c[i - 1] * (1 + (j < 140 ? q : w)[s][j] * 0.002 + (rnd() - 0.5) * 0.01)); }
    ser[s] = { dates: dts, closes: c };
  }
  const all = dts.map((date, i) => ({ date, totals: Object.fromEntries(syms.map((s) => [s, rnd() * 10 - 5])), shadow: { v: 9, keys: ["plant", "late", "noise"], rows: Object.fromEntries(syms.map((s) => [s, [q[s][i] + (rnd() - 0.5) * 0.3, w[s][i], rnd() * 2 - 1]])) } }));
  const trades = (from, n) => Array.from({ length: n }, (_, i) => ({ symbol: syms[i], side: "call", outcome: i % 2 ? "win" : "loss", optionPnlPct: i % 2 ? 40 : -40, entryDate: dts[from + i], entrySnapshot: { shadow: { plant: i % 2 ? 1 : -1, late: 0.5, noise: rnd() } } }));
  const decided = trades(5, 40), book = {};
  // The build on session i: closes up to that day, the newest 160 rows.
  const on = (i, o = {}) => buildShadowResearch({ days: all.slice(Math.max(0, i - 159), i + 1), closed: decided, verdicts: book, judge: true, today: dts[i], ...o,
    series: Object.fromEntries(Object.entries(ser).map(([s, x]) => [s, { dates: dts.slice(0, i + 1), closes: x.closes.slice(0, i + 1) }])) });
  const key = (r, k) => r.keys.find((x) => x.key === k);
  const early = on(134);
  ok("one day short of 126 results: watched, not judged", key(early, "plant").status === "watch" && key(early, "plant").test.days === 125 && !Object.keys(book).length);
  ok("a page rebuild, a build without SPY's closes and a key short of 30 trades never judge", key(on(135, { judge: false }), "plant").status === "watch" && !Object.keys(book).length
    && (() => { const { SPY, ...rest } = ser; const r = buildShadowResearch({ days: all.slice(0, 136), closed: decided, verdicts: book, judge: true, today: dts[135], series: rest }); return r.move === "raw" && !Object.keys(book).length; })()
    && key(on(135, { closed: decided.slice(0, 29) }), "plant").status === "collecting" && !Object.keys(book).length);
  const first = on(135);
  ok("on the day the 126 days are in, every key gets its one verdict", key(first, "plant").status === "pass" && first.counts.pass === 1 && book["shadow:plant"][0].on === dts[135] && book["shadow:plant"][0].days === 126 && book["shadow:plant"][0].t >= 3 && /^(fail|inconclusive)$/.test(book["shadow:late"][0].verdict) && book["shadow:noise"].length === 1);
  const kept = JSON.stringify(book), later = [on(136), on(200), on(260)];
  ok("the verdict stands: later builds never judge it again, even after the key stops working", JSON.stringify(book) === kept && later.every((r) => key(r, "plant").status === "pass") && Math.abs(key(later[2], "plant").read["10"].ic) < key(first, "plant").read["10"].ic / 2);
  ok("a second try counts only days and trades after the verdict", key(later[1], "late").test.n === 2 && key(later[1], "late").test.since === dts[135] && key(later[1], "late").test.days === 55 && key(later[1], "late").test.trades === 0 && key(later[1], "plant").test.over);
  decided.push(...trades(180, 40));
  const almost = key(on(270), "late").status, again = on(275), second = book["shadow:late"][1];
  ok("the second verdict lands 126 new days on", almost === "watch" && book["shadow:late"].length === 2 && second.on === dts[275] && second.verdict === "pass" && second.t >= 3 && second.days === 130 && second.trades === 40 && key(again, "late").status === "pass" && book["shadow:plant"].length === 1);
  const won = buildEvidenceBoard({ closed: [], shadowDays: 136, builtAtIso: `${dts[135]}T16:10:00Z`, today: dts[135], shadow: first }).tests.find((t) => t.id === "shadow-signals");
  ok("evidence board: the verdict is the judged keys', not the day's read", won.verdict === "pass" && won.read.passing.join() === "plant" && won.read.measured === 3);
}
const boardEmpty = buildEvidenceBoard({ closed: [], shadowDays: 12, builtAtIso: "2026-11-09T16:10:00Z", today: "2026-11-09" });
ok("evidence board without research keeps collecting", boardEmpty.tests.find((t) => t.id === "shadow-signals").status === "collecting" && boardEmpty.shadow === null);

// Event read for a sparse key (2026-12-04): two names fire, SPY flat.
{
  const dates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10));
  const ser = (step) => ({ dates, closes: dates.map((_, i) => 100 * (1 + step) ** i) });
  const series = { AAA: ser(0.01), BBB: ser(-0.01), SPY: ser(0) };
  const days = dates.slice(0, 25).map((date, i) => ({ date, totals: {}, shadow: { v: 6, keys: ["ufb"], rows: { AAA: [i % 2 === 0 ? 1 : null], BBB: [i === 0 ? -2 : null] } } }));
  const res = buildShadowResearch({ days, series, closed: [] });
  const k = res.keys.find((x) => x.key === "ufb");
  ok("sparse key: the daily rank read finds no days", k.read["10"].days === 0 && k.sparse === true);
  ok("sparse key: one event per name per 10 sessions", k.events.n === 3 + 1 && k.events.up === 3 && k.events.down === 1);
  ok("sparse key: both names went the key's way", k.events.hit === 1 && k.events.signedMean > 9 && k.events.enough === false);
  const flat = eventRead([], "ufb", {}, null);
  ok("no rows: an empty event read", flat.n === 0 && flat.signedMean === null);
}

if (failed) { console.error(`${failed} shadow research check(s) failed`); process.exit(1); }
console.log("shadow research smoke: ok");
