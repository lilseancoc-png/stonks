// What prediction markets say a rented GPU will cost (2026-12-22, look-ahead
// fix 3). Polymarket and Kalshi list ladders on the hourly rent of a data
// center GPU (Ornn's index): "H200 average rental price in January 2027?" with
// lines at $5.00, $5.25 and so on. Rent is what buyers will pay for the chips'
// output, so where it is priced to go is a read on demand for NVIDIA and AMD.
// The site tracked the ladder and tied it to no stock; the link rules are in
// lib/prediction/catalog.mjs (gpu-rent-up, gpu-rent-down).
//
// The price a ladder stands for is where its chance of ending above crosses
// 50%. Ladders on two dates, or one ladder now and 30 days ago, give a
// direction. Only "ends above" ladders are read: a "will it touch" ladder
// prices the peak, not the level. Pure: the tracked contracts, no fetch, no AI.

import { GPU_RENT_CHIP_RE, isGpuRentText, gpuRentDirection } from "./prediction/catalog.mjs";
import { eventKeyOf } from "./prediction/select.mjs";
import { dailyAt, addDays, etDate } from "./prediction/history.mjs";

export const GPU_RENT_SYMBOLS = Object.freeze(["NVDA", "AMD"]);
export const GPU_RENT_FLAT_PCT = 5;
const DAY = 86400000;
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const strikeOf = (c) => { for (const t of [c?.outcome, c?.title]) { const m = /\$\s*(\d+(?:\.\d+)?)/.exec(String(t || "")); if (m) return Number(m[1]); } return null; };
const TOUCH_RE = /\bhits?\b|\breach(?:es)?\b|\btouch(?:es)?\b|[↑↓]/i;

// Where the chance of ending above crosses 50%. The lines are first made to
// fall as the price rises (each pair that does not is averaged).
export function crossing(lines) {
  const s = lines.filter((l) => l.k > 0 && l.p >= 0 && l.p <= 1).sort((a, b) => a.k - b.k).map((l) => ({ ks: [l.k], p: l.p }));
  const pooled = [];
  for (const l of s) {
    pooled.push({ ...l, n: 1 });
    while (pooled.length > 1 && pooled[pooled.length - 2].p < pooled[pooled.length - 1].p) {
      const b = pooled.pop(), a = pooled.pop();
      pooled.push({ ks: a.ks.concat(b.ks), p: (a.p * a.n + b.p * b.n) / (a.n + b.n), n: a.n + b.n });
    }
  }
  const pts = pooled.flatMap((x) => x.ks.map((k) => ({ k, p: x.p })));
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (a.p >= 0.5 && b.p <= 0.5) return a.p === b.p ? (a.k + b.k) / 2 : a.k + (b.k - a.k) * (a.p - 0.5) / (a.p - b.p);
  }
  return null;
}

// Every readable ladder: { chip, end, price, ago30, lines, url, venue, volume }.
export function gpuRentLadders(predictionState, { nowMs = Date.now() } = {}) {
  const groups = new Map();
  for (const c of Object.values(predictionState?.contracts || {})) {
    if (c?.status !== "open" || num(c.last?.p) == null) continue;
    const text = [c.eventTitle, c.title, c.outcome].filter(Boolean).join(" ");
    if (!isGpuRentText(text) || TOUCH_RE.test(text)) continue;
    const k = strikeOf(c), end = Date.parse(c.closeTime || ""), dir = gpuRentDirection(text);
    if (!k || !Number.isFinite(end) || end < nowMs || dir < 0) continue;
    const key = eventKeyOf(c) || c.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ c, k, end, text });
  }
  const today = etDate(nowMs), out = [];
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    const price = crossing(rows.map((r) => ({ k: r.k, p: r.c.last.p })));
    if (price == null) continue;
    const old = rows.map((r) => { let v = null; for (let b = 30; b <= 33 && !v; b++) v = dailyAt(r.c, addDays(today, -b)); return v ? { k: r.k, p: v.p } : null; }).filter(Boolean);
    const ago = old.length >= 2 ? crossing(old) : null;
    out.push({
      chip: GPU_RENT_CHIP_RE.exec(rows[0].text)[1].toUpperCase(), end: new Date(rows[0].end).toISOString().slice(0, 10), price: r2(price),
      ...(ago ? { ago30: r2(ago) } : {}), lines: rows.length, url: rows[0].c.url || null, venue: rows[0].c.venue,
      volume: Math.round(rows.reduce((a, r) => a + (num(r.c.volume) || 0), 0)),
    });
  }
  return out.sort((a, b) => a.chip.localeCompare(b.chip) || a.end.localeCompare(b.end) || b.volume - a.volume);
}

const month = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
// The one read shown: the chip with the most money on its ladders, its nearest
// ladder against its furthest one, or against itself 30 days ago. Null with
// nothing to compare.
export function gpuRentRead(predictionState, opts = {}) {
  const all = gpuRentLadders(predictionState, opts);
  if (!all.length) return null;
  const byChip = {};
  for (const l of all) (byChip[`${l.chip}|${l.venue}`] ||= []).push(l);
  const best = Object.values(byChip).sort((a, b) => b.reduce((s, x) => s + x.volume, 0) - a.reduce((s, x) => s + x.volume, 0))[0];
  const near = best[0], far = best[best.length - 1];
  const apart = Date.parse(far.end) - Date.parse(near.end) >= 25 * DAY;
  const ahead = apart ? r1((far.price / near.price - 1) * 100) : null;
  const month30 = near.ago30 ? r1((near.price / near.ago30 - 1) * 100) : null;
  if (ahead == null && month30 == null) return null;
  const word = (x) => (Math.abs(x) < GPU_RENT_FLAT_PCT ? "about flat" : x > 0 ? `up ${Math.round(x)}%` : `down ${Math.round(-x)}%`);
  const main = ahead ?? month30;
  const dir = Math.abs(main) < GPU_RENT_FLAT_PCT ? 0 : Math.sign(main);
  const who = near.venue === "polymarket" ? "Polymarket" : "Kalshi";
  return {
    chip: near.chip, venue: near.venue, near: { end: near.end, price: near.price }, ...(apart ? { far: { end: far.end, price: far.price } } : {}),
    aheadPct: ahead, month30Pct: month30, dir, url: near.url, ladders: best.length,
    line: `GPU demand, from ${who}: ${/^[AEFHILMNORSX]/.test(near.chip) ? "an" : "a"} ${near.chip} is priced to rent for $${near.price.toFixed(2)} an hour in ${month(near.end)}${apart ? ` and $${far.price.toFixed(2)} in ${month(far.end)} (${word(ahead)})` : ""}${month30 != null ? `; the ${month(near.end)} price is ${word(month30)} on 30 days ago` : ""}.`,
  };
}
