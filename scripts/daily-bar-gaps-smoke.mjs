// Daily bars Yahoo left out, filled from complete 30-minute sessions, and the
// early-close trim (lib/daily-bar-gaps.mjs). Offline. Run:
// node scripts/daily-bar-gaps-smoke.mjs (no npm script, so verify:risk-cost
// stays green).
import assert from "node:assert/strict";
import { fillDailyGaps, sessionsFromIntraday, trimEarlyClose } from "../lib/daily-bar-gaps.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };

// 30-minute bars for one ET date, 09:30 to the last half hour before `close`.
function day(date, { close = 960, base = 100, skip = [] } = {}) {
  const out = [];
  for (let m = 570, i = 0; m < close; m += 30, i++) {
    if (skip.includes(m)) continue;
    const hh = String(Math.floor(m / 60)).padStart(2, "0"), mm = String(m % 60).padStart(2, "0");
    out.push({ t: `${date} ${hh}:${mm}`, o: base + i, h: base + i + 2, l: base + i - 1, c: base + i + 1, v: 1000 });
  }
  return out;
}
const daily = (dates) => {
  const bars = dates.map((t, i) => ({ t, o: 90 + i, h: 92 + i, l: 89 + i, c: 91 + i, v: 5e6 }));
  bars.splitEvents = [{ date: "2026-11-20", numerator: 8, denominator: 1 }];
  return bars;
};

test("a session missing from the daily chart is rebuilt from a complete 30-minute session", () => {
  const d = daily(["2026-11-18", "2026-11-19", "2026-11-27"]);
  const intra = [...day("2026-11-19"), ...day("2026-11-20", { base: 80 }), ...day("2026-11-24", { base: 76 }), ...day("2026-11-27", { close: 780, base: 79 })];
  const { bars, filled } = fillDailyGaps(d, intra, { todayEt: "2026-11-28" });
  assert.deepEqual(filled, ["2026-11-20", "2026-11-24"]);
  assert.deepEqual(bars.map((b) => b.t), ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-24", "2026-11-27"]);
  const b = bars[2];
  assert.deepEqual(b, { o: 80, c: 93, h: 94, l: 79, v: 13000, t: "2026-11-20" }, "open of the first bar, close of the last, high/low of all, volume summed");
  assert.deepEqual(Object.keys(b).sort(), ["c", "h", "l", "o", "t", "v"], "same bar shape as Yahoo's");
  assert.deepEqual(bars.splitEvents, d.splitEvents, "the split list rides along");
  assert.equal(d.length, 3, "the input is not changed");
});

test("nothing is made up: today, incomplete sessions, closed days and dates before the window", () => {
  const d = daily(["2026-11-18", "2026-11-19"]);
  const intra = [
    ...day("2026-11-17"),                              // before the daily window
    ...day("2026-11-20", { skip: [600, 630] }),        // two bars missing
    ...day("2026-11-23").filter((b) => !b.t.endsWith("09:30")), // no opening bar
    ...day("2026-11-26"),                              // Thanksgiving, closed
    ...day("2026-11-24"),                              // today
  ];
  const r = fillDailyGaps(d, intra, { todayEt: "2026-11-24" });
  assert.deepEqual(r.filled, []);
  assert.equal(r.bars, d, "the same array when nothing is filled");
  const one = fillDailyGaps(d, day("2026-11-20", { skip: [720] }), { todayEt: "2026-11-24" });
  assert.deepEqual(one.filled, ["2026-11-20"], "one missing bar mid-session is still a session");
});

test("an existing daily bar always wins over the 30-minute rebuild", () => {
  const d = daily(["2026-11-18", "2026-11-19", "2026-11-20"]);
  const r = fillDailyGaps(d, day("2026-11-20", { base: 10 }), { todayEt: "2026-11-24" });
  assert.deepEqual(r.filled, []);
  assert.equal(r.bars[2].c, 93);
});

test("a rebuilt close more than 2x from the last daily close is left out (split not carried)", () => {
  const d = daily(["2026-11-18", "2026-11-19", "2026-11-27"]);
  const r = fillDailyGaps(d, [...day("2026-11-20", { base: 700 }), ...day("2026-11-24", { base: 76 })], { todayEt: "2026-11-28" });
  assert.deepEqual(r.filled, ["2026-11-24"]);
});

test("an early close: after-close rows are dropped, and the shorter session counts as complete", () => {
  const flatTail = ["13:00", "13:30", "14:00", "14:30", "15:00", "15:30"].map((hm) => ({ t: `2026-11-27 ${hm}`, o: 85, h: 85.3, l: 85, c: 85.1, v: 0 }));
  const intra = [...day("2026-11-27", { close: 780, base: 79 }), ...flatTail, ...day("2026-11-25")];
  const trimmed = trimEarlyClose(intra);
  assert.ok(trimmed.every((b) => !b.t.startsWith("2026-11-27") || b.t < "2026-11-27 13:00"));
  assert.equal(trimmed.filter((b) => b.t.startsWith("2026-11-25")).length, 13, "a full day is untouched");
  const s = sessionsFromIntraday(trimmed)["2026-11-27"];
  assert.equal(s.c, 86, "the close is the 12:30 bar's close, not a flat after-close row");
  assert.equal(trimEarlyClose(null), null);
});

console.log(`daily-bar-gaps-smoke: ${passed} passed`);
