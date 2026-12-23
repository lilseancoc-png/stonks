// What each trade really earned (lib/trade-earned.mjs). The one rule that
// matters: the parts add up to the trade's result, on every kind of trade the
// engines and Top Picks make. Also: each part catches the thing it is named
// for, no look-ahead, the two records are never changed, trades that can't be
// split say why, and the file stays Owner-only. Synthetic data, no network.
// Run: node scripts/trade-earned-smoke.mjs
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { bsPrice, yearsToExpiry } from "../lib/greeks.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { adjustedMovesAt } from "../lib/grade-research.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { pickTradeId } from "../lib/pick-trade-text.mjs";
import { sessionForDate } from "../lib/us-equity-calendar.mjs";
import {
  OPTION_PARTS, STOCK_PARTS, TRADE_EARNED_KEY, makeMover, pricesFromChains, runPrices,
  solveIv, splitOption, summarizeEarned, updateTradeEarned, verdictOf, weeklyT,
} from "../lib/trade-earned.mjs";

let checks = 0;
const ok = (v, msg) => { assert.ok(v, msg); checks++; };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const partsSum = (r) => Object.values(r.parts).reduce((a, b) => a + b, 0);

// --- A small market: SPY, a gold fund and 28 stocks in four sector groups ----
const GROUPS = ["Semis & hardware", "Financials", "Healthcare", "Consumer & media"];
const STOCKS = Array.from({ length: 28 }, (_, i) => `S${String(i).padStart(2, "0")}`);
const groupOf = (s) => (s === "SPY" || s === "GLD" ? "ETF" : STOCKS.includes(s) ? GROUPS[STOCKS.indexOf(s) % 4] : null);
const betaOf = (s) => 0.6 + (STOCKS.indexOf(s) % 7) * 0.2;
const days = [];
for (let ms = Date.parse("2026-08-03T12:00:00Z"); days.length < 90; ms += 86400000) { const d = new Date(ms).toISOString().slice(0, 10); if (sessionForDate(d)?.open) days.push(d); }
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const spyMoves = days.map(() => ({ gap: rand() * 0.012, day: rand() * 0.018 }));
// extra(sym, i): a move the stock makes on day i that SPY did not.
function market(extra = () => 0, upTo = days.length) {
  const chains = {};
  for (const sym of ["SPY", "GLD", ...STOCKS]) {
    const b = sym === "SPY" ? 1 : sym === "GLD" ? 0 : betaOf(sym);
    let c = 100;
    const bars = [];
    for (let i = 0; i < upTo; i++) {
      const o = c * (1 + b * spyMoves[i].gap);
      c = o * (1 + b * spyMoves[i].day + extra(sym, i));
      bars.push({ t: days[i], o, c });
    }
    chains[sym] = { _bars: bars, spot: c };
  }
  return chains;
}
const OPEN = "14:30:00.000Z", CLOSE = "20:30:00.000Z", NOW = `${days[89]}T22:00:00.000Z`;
const I0 = 70, I1 = 78, DIN = days[I0], DOUT = days[I1];
const px = (chains, s, i, leg = "c") => chains[s]._bars[i][leg];
const move = (chains, s, a = I0, b = I1, from = "o") => (px(chains, s, b) / px(chains, s, a, from) - 1) * 100;
const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;
const expiry = Date.parse("2027-01-15T00:00:00Z") / 1000;
const T = (iso, exp = expiry) => yearsToExpiry(exp, Date.parse(iso) / 1000);

function shareTrade(chains, s, over = {}) {
  const mid = px(chains, s, I0, "o"), exit = px(chains, s, I1);
  return { tradeId: `TEC:${s}-S`, engine: "technicals", setup: "breakout", symbol: s, side: "call", entryDate: `${DIN}T${OPEN}`, exitDate: `${DOUT}T${CLOSE}`, entrySpot: r2(mid), exitSpot: r2(exit), exitMid: r2(exit),
    status: "time", outcome: "win", optionPnlPct: r1((exit / mid - 1) * 100 - 0.1), contract: { structure: "shares", mid, shares: 30, costPct: 0.1 }, ...over };
}
function optionTrade(chains, s, side = "call", { iv0 = 0.4, iv1 = 0.4, half = 0.05, days1 = I1, over = {} } = {}) {
  const s0 = r2(px(chains, s, I0, "o")), s1 = r2(px(chains, s, days1)), K = Math.round(s0), inIso = `${DIN}T${OPEN}`, outIso = `${days[days1]}T${CLOSE}`;
  const mid = r2(bsPrice(side, s0, K, T(inIso), iv0)), exitMid = r2(bsPrice(side, s1, K, T(outIso), iv1));
  const entry = r2(mid + half), exit = r2(Math.max(0.01, exitMid - half));
  return { tradeId: `REV:${s}-${side}`, engine: "reversion", setup: "dip", symbol: s, side, entryDate: inIso, exitDate: outIso, entrySpot: s0, exitSpot: s1, exitMid, markSource: "chain", status: "time", outcome: "win",
    optionPnlPct: r1((exit / entry - 1) * 100), fill: { entry, exit, exitBasis: "bid" }, contract: { structure: "long", optionType: side, strike: K, expiry, mid, iv: iv0, qty: 4 }, ...over };
}
const run = (chains, engines, picks = null, prev = null, nowIso = NOW) => updateTradeEarned(prev, { engines, picks, chains, groupOf, nowIso });
const only = (res) => { assert.equal(res.file.rows.length, 1, JSON.stringify(res.file.skipped)); return res.file.rows[0]; };

// --- 1. Each stock part catches what it is named for -------------------------
{
  // Nothing but SPY moves the stocks: the pick itself earned nothing.
  const flat = market();
  const r = only(run(flat, { closed: [shareTrade(flat, "S05")] }));
  near(r.parts.market, betaOf("S05") * move(flat, "SPY"), 0.35, "market is beta x SPY");
  near(r.parts.left, 0, 0.35, "a stock that only follows SPY has nothing left");
  near(r.parts.cost, -0.1, 1e-9, "the share cost is its own part");
  // The same trade in a market where one thing more happens on day 74.
  const one = (hit) => { const m = market((s, i) => (i === 74 && hit(s) ? 0.05 : 0)); return only(run(m, { closed: [shareTrade(m, "S05")] })); };
  const own = one((s) => s === "S05"), sector = one((s) => groupOf(s) === groupOf("S05")), list = one((s) => groupOf(s) !== "ETF");
  near(own.parts.left - r.parts.left, 5, 0.4, "a move only this stock made is left for the pick");
  near(own.parts.list - r.parts.list, 0, 0.01, "its own move never counts as the list's (leave-one-out)");
  near(own.parts.sector - r.parts.sector, 0, 0.01, "nor as the sector's");
  near(sector.parts.sector + sector.parts.list - r.parts.sector - r.parts.list, 5, 0.4, "a move its whole sector made is not the pick's");
  near(sector.parts.left - r.parts.left, 0, 0.3, "a sector move leaves the pick at zero");
  near(list.parts.list - r.parts.list, 5, 0.4, "a move every list stock made is the list's");
  near(list.parts.sector - r.parts.sector, 0, 0.3, "and not the sector's");
}
// --- 2. No look-ahead: prices after the entry can't change the beta ----------
{
  const a = market(), b = market((s, i) => (i >= I0 && s === "S09" ? spyMoves[i].day * 3 : 0));
  const beta = (m) => only(run(m, { closed: [shareTrade(m, "S09")] })).beta;
  assert.equal(beta(a), beta(b)); checks++;
  // One yardstick: from a Friday close, "the pick itself" is the adjusted move
  // the grade, the shadow signals and the news log are scored on.
  const prices = pricesFromChains(b), D = days.findIndex((d, i) => i >= 66 && new Date(`${d}T12:00:00Z`).getUTCDay() === 5), sat = new Date(Date.parse(`${days[D]}T16:00:00Z`) + 86400000).toISOString();
  const theirs = adjustedMovesAt(days[D], prices, prices.SPY, Object.fromEntries(STOCKS.map((s) => [s, groupOf(s)])), 5, STOCKS), split = makeMover({ prices, groupOf });
  ok(theirs.size === 28, "the grade research scores all 28 stocks");
  for (const s of STOCKS) near(split(s, move(b, s, D, D + 5, "c"), sat, `${days[D + 5]}T${CLOSE}`).parts.left, theirs.get(s).residual, 1e-9, `${s}: the same number`);
  // Not even the entry day's own close, which comes after the entry.
  const big = [...days.keys()].slice(I0).reduce((x, i) => (Math.abs(spyMoves[i].day) > Math.abs(spyMoves[x].day) ? i : x), I0), late = market((s, i) => (i === big && s === "S09" ? 0.25 : 0));
  const on = (m, i) => only(run(m, { closed: [shareTrade(m, "GLD", { symbol: "S09", entryDate: `${days[i]}T${OPEN}`, exitDate: `${days[i + 2]}T${CLOSE}`, contract: { structure: "shares", mid: px(m, "S09", i, "o"), shares: 1, costPct: 0.1 }, optionPnlPct: r1((px(m, "S09", i + 2) / px(m, "S09", i, "o") - 1) * 100 - 0.1), exitMid: null })] })).beta;
  ok(big < 87 && on(late, big) === on(a, big) && Math.abs(on(late, big + 1) - on(a, big + 1)) > 0.05, "the beta stops at the close before the entry");
}
// --- 3. A fund is not one of our stocks --------------------------------------
{
  const m = market((s, i) => (s === "GLD" && i === 75 ? 0.03 : 0));
  const gld = only(run(m, { closed: [shareTrade(m, "GLD", { tradeId: "MAC:GLD", engine: "macro" })] }));
  ok(gld.etf && gld.parts.list === 0 && gld.parts.sector === 0, "a fund has no list or sector part");
  const spy = only(run(m, { closed: [shareTrade(m, "SPY", { tradeId: "TRD:SPY", engine: "trend" })] }));
  near(spy.parts.left, 0, 0.12, "SPY itself is all market");
}
// --- 4. Each option part catches what it is named for ------------------------
{
  const legs = [{ qty: 1, type: "call", strike: 100, expiry, iv: 0.4 }], t0 = Date.parse(`${DIN}T${OPEN}`) / 1000, day = 86400;
  const P = (S, t, iv) => bsPrice("call", S, 100, yearsToExpiry(expiry, t), iv);
  const at = (s1, t1, iv1) => splitOption({ legs, s0: 100, s1, t0Sec: t0, t1Sec: t1, mid0: P(100, t0, 0.4), mid1: P(s1, t1, iv1) });
  const time = at(100, t0 + 8 * day, 0.4), vol = at(100, t0, 0.5), stock = at(106, t0, 0.4), all = at(106, t0 + 8 * day, 0.31);
  ok(Math.abs(time.stock) < 1e-6 && Math.abs(time.vol) < 1e-6 && time.time < 0, "only time passed: all time decay");
  ok(Math.abs(vol.stock) < 1e-6 && Math.abs(vol.time) < 1e-6 && vol.vol > 0, "only volatility rose: all volatility");
  ok(Math.abs(stock.time) < 1e-6 && Math.abs(stock.vol) < 1e-6 && stock.stock > stock.delta * 6, "only the stock moved: all stock, and more than the entry delta (the curve)");
  near(all.stock + all.time + all.vol, P(106, t0 + 8 * day, 0.31) - P(100, t0, 0.4), 1e-9, "the three add up to the change in the option's price");
  near(solveIv("put", 90, 100, 0.2, bsPrice("put", 90, 100, 0.2, 0.37)), 0.37, 1e-6, "the volatility behind a price is found");
  assert.equal(solveIv("call", 120, 100, 0.2, 15), null, "a price under the option's worth now has none"); checks++;
}
// --- 5. The parts add up on every kind of trade ------------------------------
const m = market((s, i) => (i >= I0 && i % 3 === 0 ? ((STOCKS.indexOf(s) * 7) % 11 - 5) / 400 : 0));
const engineTrades = [];
for (const [i, s] of STOCKS.entries()) {
  engineTrades.push(shareTrade(m, s, { tradeId: `TEC:${s}-S`, trial: i % 9 === 0 }));
  engineTrades.push(optionTrade(m, s, i % 2 ? "put" : "call", { iv1: 0.3 + (i % 5) * 0.06, half: 0.02 + (i % 4) * 0.03 }));
}
{
  // A third of the shares sold on the way up, the rest at the end.
  const s = "S11", t = shareTrade(m, s, { tradeId: "TEC:S11-SCALE" }), mid = t.contract.mid, sold = px(m, s, 74), soldPct = r1((sold / mid - 1) * 100 - 0.1), rest = t.optionPnlPct;
  engineTrades.push({ ...t, scale: { at: `${days[74]}T${CLOSE}`, frac: 0.3333, of: 30, qty: 10, px: r2(sold), mid: r2(sold), spot: r2(sold), pnlPct: soldPct }, restPnlPct: rest, optionPnlPct: r1(0.3333 * soldPct + 0.6667 * rest) });
  // Half the contracts sold early.
  const o = optionTrade(m, "S14", "call"), e = optionTrade(m, "S14", "call", { days1: 73, iv1: 0.45 });
  engineTrades.push({ ...o, tradeId: "REV:S14-SCALE", scale: { at: e.exitDate, frac: 0.5, of: 4, qty: 2, px: e.fill.exit, mid: e.exitMid, spot: e.exitSpot, pnlPct: e.optionPnlPct }, restPnlPct: o.optionPnlPct, optionPnlPct: r1((e.optionPnlPct + o.optionPnlPct) / 2) });
  // A core holding cut twice by its monthly check.
  const c = shareTrade(m, "S20", { tradeId: "MOM:S20", engine: "momentum" }), cut = (i, qty) => ({ at: `${days[i]}T${CLOSE}`, qty, px: r2(px(m, "S20", i)), pnlPct: r1((px(m, "S20", i) / c.contract.mid - 1) * 100 - 0.1) });
  const p1 = cut(72, 6), p2 = cut(75, 9), frac = 0.5, blended = r2((6 * p1.pnlPct + 9 * p2.pnlPct) / 15);
  engineTrades.push({ ...c, scale: { at: p2.at, why: "resize", of: 30, qty: 15, frac, pnlPct: blended, parts: [p1, p2] }, restPnlPct: c.optionPnlPct, optionPnlPct: r1(frac * blended + frac * c.optionPnlPct) });
  // Before fills were kept, an option was booked at its mid; one runs to expiry.
  const old = optionTrade(m, "S16", "call"); delete old.fill;
  engineTrades.push({ ...old, tradeId: "REV:S16-OLD", optionPnlPct: r1((old.exitMid / old.contract.mid - 1) * 100) });
  const ex = Date.parse(`${DOUT}T00:00:00Z`) / 1000, g = "S18", s0 = r2(px(m, g, I0, "o")), s1 = r2(px(m, g, I1)), K = Math.floor(s0 * 0.97), mid0 = r2(bsPrice("call", s0, K, T(`${DIN}T${OPEN}`, ex), 0.5)), worth = Math.max(0.01, r2(s1 - K));
  engineTrades.push({ ...optionTrade(m, g), tradeId: "REV:S18-EXP", exitDate: `${DOUT}T21:05:00.000Z`, exitMid: worth, contract: { structure: "long", strike: K, expiry: ex, mid: mid0, iv: 0.5, qty: 1 }, fill: { entry: mid0, exit: worth }, optionPnlPct: r1((worth / mid0 - 1) * 100) });
}
// Top Picks: marked by the model on the record, at bid and ask in the real fill.
const quoteChain = (rows) => ({ [String(expiry)]: rows });
function pick(s, structure, { real = true, outIso = `${DOUT}T${CLOSE}`, i1 = I1, over = {} } = {}) {
  const side = structure === "put" || structure === "bear" ? "put" : "call", s0 = r2(px(m, s, I0, "o")), s1 = r2(px(m, s, i1)), inIso = `${DIN}T${OPEN}`, iv = 0.42, K = Math.round(s0);
  const price = (type, k, S, t, v) => bsPrice(type, S, k, T(t), v);
  const base = { symbol: s, side, entryDate: inIso, exitDate: outIso, entrySpot: s0, exitSpot: s1, status: "hit-tp-prem", outcome: "win", realFillPnlPct: null, realFillBasis: null };
  const legs = structure === "debit" ? [[1, "call", K], [-1, "call", K + 6]] : structure === "credit" ? [[-1, "put", K - 2], [1, "put", K - 8]] : [[1, side, K]];
  const full = legs.map(([qty, type, strike]) => { const p = r2(price(type, strike, s0, inIso, iv)); return { qty, type, strike, expiry, iv, bid: r2(p - 0.04), ask: r2(p + 0.04) }; });
  const mid0 = full.reduce((a, l) => a + l.qty * (l.bid + l.ask) / 2, 0), touch = full.reduce((a, l) => a + l.qty * (l.qty > 0 ? l.ask : l.bid), 0);
  const model1 = full.reduce((a, l) => a + l.qty * price(l.type, l.strike, s1, outIso, iv), 0), real1 = full.reduce((a, l) => a + l.qty * (price(l.type, l.strike, s1, outIso, 0.36) + (l.qty > 0 ? -0.05 : 0.05)), 0);
  const pct = (v, c) => r1(((v - c) / Math.abs(c)) * 100);
  const contract = structure === "debit" ? { structure: "debit_vertical", netDebit: r2(mid0), mid: r2(mid0), optionType: "call", expiry, legs: full }
    : structure === "credit" ? { structure: "credit_vertical", netCredit: r2(-mid0), mid: r2(-mid0), optionType: "put", expiry, legs: full }
      : { structure: "long", strike: K, expiry, iv, mid: r2(mid0), bid: full[0].bid, ask: full[0].ask };
  return { ...base, contract, optionPnlPct: pct(model1, r2(mid0)), ...(real ? { realFillPnlPct: pct(real1, touch), realFillBasis: "quote" } : {}), ...over };
}
const pickTrades = [pick("S01", "call"), pick("S02", "put"), pick("S03", "debit"), pick("S04", "credit"), pick("S06", "put"), pick("S07", "bear")];
// Closed on a model price, or no bid and ask kept: nothing real to split.
const modelPicks = [pick("S08", "call", { real: false }), pick("S09", "put", { over: { realFillBasis: "model" } }), pick("S13", "call", { over: { scaleOut: { pnlPct: 25, date: `${days[73]}T${CLOSE}` }, optionPnlPct: 18.3 } })];
const modelEngine = [optionTrade(m, "S15", "call", { over: { tradeId: "REV:S15-MODEL", markSource: "model" } })];
const archived = pick("S10", "call", { over: { archived: true } }); delete archived.contract.iv; archived.contract = { structure: "long", strike: archived.contract.strike, expiry, mid: archived.contract.mid, bid: archived.contract.bid, ask: archived.contract.ask };
{
  // Closed on this very run: the closing quote is in the chain.
  const s = "S12", last = pick(s, "call", { outIso: NOW, i1: 89 }), S = last.exitSpot, p = bsPrice("call", S, last.contract.strike, T(NOW), 0.36);
  m[s].spot = S; m[s].chains = quoteChain({ c: [{ s: last.contract.strike, b: p - 0.05, a: p + 0.05 }], p: [] });
  pickTrades.push(last);
}
{
  // Held to expiry: the spread is paid once, on the way in.
  const s = "S16", ex = Date.parse(`${DOUT}T00:00:00Z`) / 1000, s0 = r2(px(m, s, I0, "o")), s1 = r2(px(m, s, I1)), K = Math.floor(Math.min(s0, s1) * 0.96), mid = r2(bsPrice("call", s0, K, T(`${DIN}T${OPEN}`, ex), 0.42)), worth = r2(s1 - K), ask = r2(mid + 0.05);
  pickTrades.push({ ...pick(s, "call"), status: "expired", exitDate: `${DOUT}T21:05:00.000Z`, contract: { structure: "long", strike: K, expiry: ex, iv: 0.42, mid, bid: r2(mid - 0.05), ask }, optionPnlPct: r1((worth / mid - 1) * 100), realFillPnlPct: r1((worth / ask - 1) * 100), realFillBasis: "settle" });
}
const engines = { open: [{ ...shareTrade(m, "S21", { tradeId: "TEC:S21-OPEN" }), entryDate: NOW, exitDate: null }], closed: [...engineTrades, ...modelEngine] }, picks = { open: [], closed: [...pickTrades, ...modelPicks], archive: [archived] };
const before = JSON.stringify([engines, picks]);
const full = run(m, engines, picks);
{
  const all = [...engineTrades.map((t) => ["engine", t.tradeId, t.optionPnlPct]), ...[...pickTrades, archived].map((e) => ["picks", pickTradeId(e), e.realFillPnlPct])];
  assert.deepEqual(full.file.model, { engine: 1, picks: 3 }, "options closed on a model price are counted, not split"); checks++;
  assert.deepEqual(run(m, null, null, full.file).file.model, { engine: 1, picks: 3 }, "and the count stays when a record can't be read"); checks++;
  assert.deepEqual(full.file.skipped, [], "nothing set aside"); checks++;
  assert.equal(full.file.rows.length, all.length); checks++;
  for (const [book, id, result] of all) {
    const r = full.file.rows.find((x) => x.book === book && x.id === id);
    near(r.pnl, result, 1e-9, `${id}: the split is of the trade's own result`);
    near(partsSum(r), result, 1e-9, `${id}: the parts add up to it`);
    ok(r.gap == null, `${id}: with no gap in the record's own numbers (${r.gap})`);
    ok(Object.values(r.parts).every((v) => Number.isFinite(v)) && STOCK_PARTS.every((k) => k in r.parts), `${id}: every part is a number`);
    if (r.kind === "option") {
      ok(OPTION_PARTS.every((k) => k in r.parts) && Number.isFinite(r.shares), `${id}: time, volatility and cost are stored, and the same exposure in shares`);
      near(r.parts.market + r.parts.list + r.parts.sector + r.parts.left, r.lev * r.move, 0.3 + Math.abs(r.lev) * 0.01, `${id}: its stock parts are its entry delta in shares`);
    }
  }
  const of = (id) => full.file.rows.find((x) => x.id === id);
  ok(full.file.rows.filter((r) => r.book === "engine" && r.kind === "option" && r.id !== "REV:S16-OLD" && r.id !== "REV:S18-EXP").every((r) => r.parts.cost < 0), "crossing the spread costs money");
  ok(full.file.rows.filter((r) => r.kind === "option" && r.id.startsWith("REV")).every((r) => r.parts.time < 0), "a bought option loses to time");
  near(of("REV:S16-OLD").parts.cost, 0, 0.06, "a trade booked at its mid paid no spread");
  ok(of("MOM:S20").sales === 3 && of("TEC:S11-SCALE").sales === 2, "part sales are split at their own dates and prices");
  const put = full.file.rows.find((r) => r.symbol === "S02" && r.book === "picks"), id = (s) => full.file.rows.find((r) => r.symbol === s && r.book === "picks");
  ok(put.lev < 0 && Math.sign(put.parts.market) === -Math.sign(put.spy), "a put earns from the other side of the market");
  ok(put.record != null && put.px === "est", "a Top Pick keeps the record's own result beside the real fill");
  const live = id("S12");
  ok(live.px === "quote", "a pick closed on this run reads its closing quote");
  near(live.iv[1], 0.36, 0.01, "and finds the volatility it was sold at");
  near(live.parts.cost, (-0.09 / (pickTrades.at(-2).contract.ask)) * 100, 0.3, "and its true cost: half the spread in, half out");
  ok(id("S04").lev > 0, "a sold put spread is long the stock");
  near(id("S16").parts.cost, (-0.05 / pickTrades.at(-1).contract.ask) * 100, 0.06, "an option held to expiry pays the spread once");
  for (const r of full.file.rows.filter((x) => x.kind === "option")) near(r.shares, r.lev * r.move - Math.abs(r.lev) * 0.1, 0.01 + (Math.abs(r.lev) + Math.abs(r.move)) * 0.006, `${r.id}: the same exposure in shares, less 0.1% a round trip`);
  assert.equal(JSON.stringify([engines, picks]), before, "the two records are never changed"); checks++;
  // Run again: nothing new. A result corrected later is split again.
  assert.equal(run(m, engines, picks, full.file).added, 0); checks++;
  const fixed = structuredClone(engines); fixed.closed[0].optionPnlPct = r1(fixed.closed[0].optionPnlPct - 0.1);
  const again = run(m, fixed, picks, full.file);
  assert.equal(again.added, 1); checks++;
  near(partsSum(again.file.rows.find((r) => r.id === fixed.closed[0].tradeId)), fixed.closed[0].optionPnlPct, 1e-9, "the corrected result adds up");
}
// --- 6. The averages ---------------------------------------------------------
{
  const s = full.file.summary, calls = s.groups.find((g) => g.engine === "reversion" && g.group === "call"), rows = full.file.rows.filter((r) => r.engine === "reversion" && r.side === "call" && r.kind === "option");
  near(Object.values(calls.parts).reduce((a, b) => a + b, 0), calls.pnl, 0.05, "averages add up too");
  near(calls.vsShares.mean, rows.reduce((a, r) => a + r.pnl - r.shares, 0) / rows.length, 0.01, "option minus the same exposure in shares");
  ok(s.groups.every((g) => ["shares", "call", "put"].includes(g.group)), "calls, puts and shares are never mixed");
  ok(s.groups.some((g) => g.trial) && s.groups.filter((g) => g.book === "picks").every((g) => !g.engine), "paper trials and Top Picks stand apart");
  ok(s.groups.every((g) => g.verdict === "early"), "one entry week is never a verdict, however many trades");
  const week = (n, x) => ({ entryDate: `${new Date(Date.parse("2026-01-05T15:00:00Z") + n * 7 * 86400000).toISOString()}`, x });
  const lone = Array.from({ length: 40 }, (_, i) => week(i % 10, 1 + (i % 10) * 0.1)), t1 = weeklyT(lone, (r) => r.x);
  const doubled = weeklyT([...lone, ...lone], (r) => r.x);
  near(t1.t, doubled.t, 0.01, "copies of the same weeks add no evidence");
  const spread = lone.flatMap((r) => [0, 1, 2, 3].map((d) => ({ ...r, entryDate: new Date(Date.parse(r.entryDate) + d * 86400000).toISOString() })));
  ok(weeklyT(spread, (r) => r.x).weeks === 10, "nor do trades on other days of one week");
  near(weeklyT(spread, (r) => r.x).t, t1.t, 0.01, "so the t value stays put");
  assert.deepEqual([verdictOf({ n: 40, weeks: 10, t: 2.5 }), verdictOf({ n: 40, weeks: 10, t: 2.4 }), verdictOf({ n: 40, weeks: 10, t: -3 }), verdictOf({ n: 29, weeks: 10, t: 5 }), verdictOf({ n: 199, weeks: 30, t: -5 }, 200)], ["watch", "unproven", "behind", "early", "early"]); checks++;
  assert.deepEqual(summarizeEarned([]).groups, []); checks++;
}
// --- 7. Run prices: the market at the trade's own minute ---------------------
{
  // Bought at 11:00 on day 80, when SPY stood 1% over the prior close.
  const day = 80, at = (chains, i, k) => Object.fromEntries(Object.entries(chains).map(([s, c]) => [s, { ...c, _bars: c._bars.slice(0, i), spot: c._bars[i - 1].c * (1 + k * (s === "SPY" ? 0.01 : s === "GLD" ? 0 : 0.01 * betaOf(s))) }]));
  const inIso = `${days[day]}T16:00:00.000Z`, entry = at(m, day, 1);
  const open = { ...shareTrade(m, "S05", { tradeId: "TEC:S05-RUN" }), entryDate: inIso, exitDate: null, contract: { structure: "shares", mid: entry.S05.spot, shares: 10, costPct: 0.1 } };
  const first = run(entry, { open: [open], closed: [] }, null, null, inIso);
  assert.equal(first.file.runs.length, 1, "this run's prices are kept while a trade bought on them is open"); checks++;
  near(first.file.runs[0].r.SPY, 1.01, 1e-4, "as a ratio to the prior close");
  // Sold the same afternoon, SPY 2% up: the day has no finished bar yet.
  const outIso = `${days[day]}T20:30:00.000Z`, exit = at(m, day, 2), gone = { ...open, exitDate: outIso, exitSpot: exit.S05.spot, exitMid: exit.S05.spot, status: "time", outcome: "win", optionPnlPct: r1((exit.S05.spot / entry.S05.spot - 1) * 100 - 0.1) };
  const sold = run(exit, { open: [], closed: [gone] }, null, first.file, outIso), r = only(sold);
  ok(r.basis === "run", "both ends use run prices");
  near(r.spy, (1.02 / 1.01 - 1) * 100, 0.01, "so SPY's move is the move over the trade's own hours");
  assert.equal(sold.file.runs.length, 0, "the prices go once no open trade needs them"); checks++;
  // A 2-for-1 split between the two runs halves every stored close.
  const split = structuredClone(exit); for (const b of split.S07._bars) { b.c /= 2; b.o /= 2; } split.S07.spot /= 2;
  near(only(run(split, { open: [], closed: [gone] }, null, first.file, outIso)).parts.list, r.parts.list, 1e-9, "a peer's stock split changes nothing");
  // Without run prices the same trade waits for the day's bar.
  const late = run(exit, { open: [], closed: [gone] }, null, null, outIso.replace("20:30", "19:00"));
  ok(late.waiting === 1 && !late.file.rows.length && !late.file.skipped.length, "a trade with no price for its day waits");
  // Bought just after midnight ET with no run prices: the last close, not the open still to come.
  const night = shareTrade(m, "S05", { entryDate: `${days[I0]}T06:30:00.000Z`, contract: { structure: "shares", mid: px(m, "S05", I0 - 1), shares: 1, costPct: 0.1 }, optionPnlPct: r1(move(m, "S05", I0 - 1, I1, "c") - 0.1) });
  near(only(run(m, { closed: [night] })).spy, move(m, "SPY", I0 - 1, I1, "c"), 0.006, "an overnight buy is measured from the last close");
  // Today's half-made bar is in the chart: it is no close.
  const half = at(m, day + 1, 0), early = run(half, { open: [], closed: [gone] }, null, null, `${days[day]}T21:00:00.000Z`.replace("21:00", "18:00"));
  ok(half.SPY._bars.at(-1).t === days[day] && early.waiting === 1, "today's unfinished bar is not read as a close");
  // Too few list stocks with a price: no list to compare with yet.
  const thin = Object.fromEntries(Object.entries(m).filter(([s]) => s === "SPY" || STOCKS.indexOf(s) < 12));
  assert.deepEqual([thin, m].map((c) => run(c, { closed: [shareTrade(m, "S05")] }, null, null, `${days[80]}T22:00:00.000Z`).waiting), [1, 0], "a trade waits for enough of the list"); checks++;
  const old = { ...gone, entryDate: "2020-01-02T16:00:00.000Z", exitDate: "2020-01-03T16:00:00.000Z" };
  assert.match(run(exit, { closed: [old] }, null, null, NOW).file.skipped[0].why, /No daily prices/); checks++;
}
// --- 8. Trades that are not scored, or can't be split ------------------------
{
  const t = shareTrade(m, "S05");
  assert.equal(run(m, { closed: [{ ...t, outcome: "void" }, { ...t, status: "webull-missed" }, { ...t, optionPnlPct: null }] }).file.rows.length, 0, "a trade that does not count is not split"); checks++;
  const bad = { ...t, tradeId: "TEC:BAD", optionPnlPct: -52, exitSpot: 48, exitMid: 48 };
  const res = run(m, { closed: [bad, { ...optionTrade(m, "S06"), exitSpot: null }] });
  ok(res.file.skipped.length === 2 && /don't match the stock's chart/.test(res.file.skipped[0].why) && /lacks a price/.test(res.file.skipped[1].why), "a result that disagrees with the chart, or has no price, says why");
  assert.equal(run(m, { closed: [bad] }, null, res.file).file.skipped.length, 2, "and is not tried again"); checks++;
  const off = run(m, { closed: [{ ...t, exitMid: r2(t.exitMid * 1.03) }] });
  ok(only(off).gap > 2.5, "a record whose price and result disagree is flagged");
  // A paper trial and the engine's own trade in one stock at one run share an id.
  const twins = [t, { ...shareTrade(m, "S05", { trial: true, setup: "trial-setup" }), optionPnlPct: r1(t.optionPnlPct - 0.1) }], both = run(m, { closed: twins });
  assert.equal(twins[0].tradeId, twins[1].tradeId); checks++;
  assert.deepEqual(both.file.rows.map((r) => [!!r.trial, r.pnl]).sort(), twins.map((x) => [!!x.trial, x.optionPnlPct]).sort(), "a trial and a trade with the same id are both split"); checks++;
  assert.equal(run(m, { closed: twins }, null, both.file).added, 0, "and stay put on the next bake"); checks++;
  // Called off after it closed: its row goes, the rest stay.
  assert.deepEqual(run(m, { closed: [{ ...t, outcome: "void" }, twins[1]] }, null, both.file).file.rows.map((r) => !!r.trial), [true], "a trade the record stops counting leaves the averages"); checks++;
  assert.equal(run(m, { closed: [] }, null, both.file).file.rows.length, 2, "one the record only folds away stays"); checks++;
  const none = run({}, null, null, full.file);
  assert.equal(none.file.rows.length, full.file.rows.length, "a bake with no chains keeps every split"); checks++;
  ok(runPrices({}, pricesFromChains({}), NOW) === null && typeof makeMover === "function", "and saves no prices");
  assert.equal(updateTradeEarned(full.file, { engines, picks, chains: m, groupOf, nowIso: NOW, keep: 5 }).file.rows.length, 5); checks++;
  const few = { closed: engines.closed.map((x, i) => ({ ...x, exitDate: new Date(Date.parse(x.exitDate) + i * 1000).toISOString() })) }, held = updateTradeEarned(null, { engines: few, chains: m, groupOf, nowIso: NOW, keep: 5 });
  ok(held.added > 5 && updateTradeEarned(held.file, { engines: few, chains: m, groupOf, nowIso: NOW, keep: 5 }).added === 0, "a full file does not split its dropped trades again");
}
// --- 9. Owner-only, counts only, and it feeds nothing ------------------------
{
  ok(isPremiumKey(TRADE_EARNED_KEY), "the file is Owner-only");
  ok(OPTIONAL_BAKE_KEYS.includes(TRADE_EARNED_KEY), "the bake owns the key");
  const build = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
  const step = build.slice(build.indexOf("// What each trade really earned (lib/trade-earned.mjs, 2026-12-23)"), build.indexOf("// Grade-edge report and paper books."));
  ok(step.length > 200 && step.includes("tradeEarnedPrev"), "the bake step carries the prior file on a failure");
  ok(!/console\.\w+\([^)]*(symbol|tradeId|\.id\b)/.test(step), "the public build log prints counts only");
  ok((step.match(/writeFile\(/g) || []).length === 2 && !/writeFile\([^)]*(ENGINES_RECORD_KEY|PICKS_ACCURACY_FILE)/.test(step), "and writes neither record");
  const rest = build.replace(step, "").split("\n").filter((l) => /tradeEarned|TRADE_EARNED|trade-earned/.test(l) && !/^\s*\/\//.test(l));
  assert.deepEqual(rest.map((l) => l.trim().split(" ")[0]), ["import", "const"], "nothing else in the bake reads it"); checks++;
  const users = (await readdir(new URL("../lib/", import.meta.url), { recursive: true })).filter((f) => f.endsWith(".mjs") && f !== "trade-earned.mjs");
  const reads = [];
  for (const f of users) if (/trade-earned/.test(await readFile(new URL(`../lib/${f}`, import.meta.url), "utf8"))) reads.push(f);
  assert.deepEqual(reads.sort(), ["audit/rules.mjs", "data-archive.mjs", "data-ownership.mjs", "mcp/tools.mjs", "premium-keys.mjs"], "no engine, grade or pick code knows the file"); checks++;
}
console.log(`${checks} trade-earned checks passed. ${full.file.rows.length} trades of every kind add up to the hundredth.`);
