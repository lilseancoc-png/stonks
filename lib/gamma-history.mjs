// The daily dealer-gamma history (2026-12-22, from the market mechanics
// report). The site worked out net gamma at each build and kept none of it, so
// it could not be tested. Each grades-daily row's shadow block now carries:
//
//   gxn          each stock's net gamma: the $ hedging trade a 1% move calls
//                for, in % of its 20-session average dollar volume, signed by
//                the usual convention (dealers long calls, short puts; + means
//                they trade against the move, - with it)
//   gxSpy .. Iwm the same for SPY, QQQ and IWM as market gauges, in $ billions
//   gxfSpy ..    how far the fund sits above (+) or below (-) the price where
//                net gamma turns, %
//
// The dealer side is a convention, not a measurement: open interest does not
// say who holds which side. Logged and tested (lib/shadow-research.mjs), never
// scored. backfillGamma fills recent days logged before this existed from the
// archived closing chains (lib/data-archive.mjs `chains`). Pure; no network.
import { computeGexSummary } from "./gex.mjs";

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
export const GAMMA_KEY = "gxn";
const INDEXES = { SPY: "Spy", QQQ: "Qqq", IWM: "Iwm" };
export const GAMMA_MARKET_KEYS = Object.keys(INDEXES).flatMap((s) => [`gx${INDEXES[s]}`, `gxf${INDEXES[s]}`]);
export const GAMMA_BACKFILL_DAYS = 14;
const ADV_SESSIONS = 20, ADV_MIN = 10;

// Average dollar volume of the sessions before `date`, from a build's daily
// bars or a stored file's price series; null when too few are on file.
export function avgDollarVolume(data, date) {
  const ps = data?.priceSeries;
  const bars = Array.isArray(data?._bars) && data._bars.length ? data._bars
    : Array.isArray(ps?.t) ? ps.t.map((t, i) => ({ t, c: ps.c?.[i], v: ps.v?.[i] })) : [];
  const used = bars.filter((b) => b?.t && String(b.t).slice(0, 10) < date && num(b.c) > 0 && num(b.v) > 0).slice(-ADV_SESSIONS);
  return used.length < ADV_MIN ? null : used.reduce((a, b) => a + b.c * b.v, 0) / used.length;
}

// One day's reads. entries: { SYM: { chains, spot } }; barsOf(sym) returns the
// name's bars or price series. Returns { rows: { SYM: gxn }, mkt }.
export function gammaReads(entries, { date, nowMs, barsOf = (s) => entries[s] }) {
  const rows = {}, mkt = {};
  for (const [sym, d] of Object.entries(entries || {})) {
    const spot = num(d?.spot), tag = INDEXES[sym];
    const g = d?.chains && spot > 0 ? computeGexSummary(d.chains, spot, { now: nowMs, flip: !!tag }) : null;
    if (!g) continue;
    const adv = avgDollarVolume(barsOf(sym), date);
    if (adv > 0) rows[sym] = r2((g.net / adv) * 100);
    if (!tag) continue;
    mkt[`gx${tag}`] = r2(g.net / 1e9);
    if (g.flip > 0) mkt[`gxf${tag}`] = r2((spot / g.flip - 1) * 100);
  }
  return { rows, mkt };
}

// Add the reads to logged days that lack them, newest GAMMA_BACKFILL_DAYS
// calendar days only, from the archived close of each day. loadChains(date)
// resolves to that day's archive object or null (already cleared to the Mac).
// Changes `days` in place; returns the dates filled.
export async function backfillGamma(days, { today, loadChains, barsOf }) {
  const from = new Date(Date.parse(`${today}T12:00:00Z`) - GAMMA_BACKFILL_DAYS * 86400000).toISOString().slice(0, 10), filled = [];
  for (const d of days || []) {
    const sh = d?.shadow;
    if (!sh?.rows || !Array.isArray(sh.keys) || sh.keys.includes(GAMMA_KEY) || d.date < from || d.date >= today) continue;
    const day = await loadChains(d.date);
    if (!day?.symbols || !Number.isFinite(Date.parse(day.at))) continue;
    const reads = gammaReads(day.symbols, { date: d.date, nowMs: Date.parse(day.at), barsOf });
    if (!Object.keys(reads.rows).length) continue;
    const width = sh.keys.length;
    sh.keys = [...sh.keys, GAMMA_KEY];
    for (const [sym, row] of Object.entries(sh.rows)) sh.rows[sym] = [...Array.from({ length: width }, (_, i) => row[i] ?? null), reads.rows[sym] ?? null];
    sh.mkt = { ...(sh.mkt || {}), ...reads.mkt };
    filled.push(d.date);
  }
  return filled;
}
