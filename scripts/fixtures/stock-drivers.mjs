// A made-up market for the driver tests: SPY, four cybersecurity peers and a
// few stocks whose driver is known because it was put there. No real price.
import { buildStockDrivers, updateDriversLog, driversLogCheck } from "../../lib/stock-drivers.mjs";

export const rnd = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; };
export const gauss = (r) => { let s = 0; for (let i = 0; i < 12; i++) s += r(); return s - 6; };
export const N = 500;
export const DAYS = (() => { const out = []; for (let d = Date.UTC(2025, 0, 2); out.length < N; d += 86400000) { const w = new Date(d).getUTCDay(); if (w && w < 6) out.push(new Date(d).toISOString().slice(0, 10)); } return out; })();
export const walk = (moves, p0 = 100) => { let p = p0; return DAYS.slice(0, moves.length).map((day, i) => { p *= Math.exp(moves[i]); return { t: day, c: p, v: 1000 }; }); };

export function madeUpDrivers() {
  const r = rnd(11), each = (f) => Array.from({ length: N }, (_, i) => f(i));
  const mkt = each(() => 0.0004 + 0.006 * gauss(r)), grp = each((i) => 0.006 * gauss(r) + (i >= 440 ? 0.006 : 0));
  const bars = { SPY: walk(mkt, 500) };
  for (const s of ["CRWD", "PANW", "FTNT", "OKTA"]) bars[s] = walk(mkt.map((m, i) => m + grp[i] + 0.004 * gauss(r)));
  const own = (jump) => walk(mkt.map((m, i) => 1.1 * m + 0.008 * gauss(r) + (jump[i] || 0)), 80);
  bars.NVDA = own({ 455: -0.3 }); bars.CSCO = own({ 462: 0.3 }); bars.NKE = own({ 470: -0.28 }); bars.ZS = own({ 480: 0.3 }); bars.WMT = own({});
  const story = { threads: [{ subject: "contract", label: "Contracts and customers", status: "developing", severity: 3, dir: 1, openedAt: `${DAYS[460]}T12:00:00Z`, lastAt: `${DAYS[490]}T12:00:00Z`, items: [{ title: "A <b>big</b> customer signs", dir: 1, impact: "high", at: DAYS[461] }] }] };
  const stocks = ["NVDA", "CSCO", "NKE", "ZS", "WMT", "CRWD", "PANW", "FTNT", "OKTA"].map((sym) => ({ sym, name: `${sym} test`, bars: bars[sym], events: sym === "NKE" ? [{ date: DAYS[470], session: "AM" }] : [], next: "2027-02-03", iv: { now: 40, usual: 36 }, storyline: sym === "CSCO" ? story : null }));
  stocks.push({ sym: "SPCX", name: "SPCX test", bars: bars.WMT.slice(-120), events: [] });
  const out = buildStockDrivers({ stocks, spy: bars.SPY, barsOf: (s) => bars[s] || null, builtAt: "2026-12-28T14:00:00Z", dateFixes: {}, deals: { ZS: { since: DAYS[480], by: "CRWD", text: "A made-up offer in shares", source: "test" } } });
  out.file.log = driversLogCheck(updateDriversLog(null, out.days).log);
  return { ...out, bars };
}
