// IV history keeps one sample per trading session (QC 2026-11-08): a forced
// weekend or holiday build re-prices the last session's chain, so its sample
// is dropped when the next build seeds the history. Since 2026-12-26 it also
// drops a one-session reading several times off its neighbours, and a skew no
// real quote gives. Pure; no network.
import assert from "node:assert/strict";
import { computeSkew25, ivHistorySessionDate, ivHistorySessionEntries, ivHistoryWithoutSpikes } from "./build.mjs";

assert.equal(ivHistorySessionDate("2026-11-06"), true, "a Friday session counts");
assert.equal(ivHistorySessionDate("2026-11-07"), false, "Saturday is not a session");
assert.equal(ivHistorySessionDate("2026-11-08"), false, "Sunday is not a session");
assert.equal(ivHistorySessionDate("2026-09-07"), false, "Labor Day is not a session");
assert.equal(ivHistorySessionDate("2026-11-27"), true, "an early-close day is still a session");
assert.equal(ivHistorySessionDate("2031-03-04"), true, "a year the NYSE table lacks falls back to weekdays (Tuesday)");
assert.equal(ivHistorySessionDate("2031-03-08"), false, "fallback still drops weekends");
assert.equal(ivHistorySessionDate("not-a-date"), false, "a bad date is dropped");

const kept = ivHistorySessionEntries([
  { date: "2026-09-04", iv: 0.31 },
  { date: "2026-09-05", iv: 0.31 },
  { date: "2026-09-07", iv: 0.31 },
  { date: "2026-09-08", iv: 0.33 },
  null,
  { iv: 0.4 },
]);
assert.deepEqual(kept.map((e) => e.date), ["2026-09-04", "2026-09-08"], "weekend, holiday and malformed rows are dropped in order");
assert.deepEqual(ivHistorySessionEntries(undefined), [], "missing history is empty");

// --- bad saved readings (2026-12-26) ---
const rows = (ivs) => ivs.map((iv, i) => ({ date: `2026-10-${String(5 + i).padStart(2, "0")}`, iv }));
const ivsOf = (list) => ivHistoryWithoutSpikes(list).map((e) => e.iv);
assert.deepEqual(ivsOf(rows([0.53, 0.40, 0.42, 2.6, 0.43, 0.46, 0.49])), [0.53, 0.40, 0.42, 0.43, 0.46, 0.49], "one session at 260% between weeks near 45% is dropped");
assert.deepEqual(ivsOf(rows([0.53, 0.50, 0.52, 0.12, 0.51, 0.52])), [0.53, 0.50, 0.52, 0.51, 0.52], "so is one far below its neighbours");
assert.deepEqual(ivsOf(rows([0.40, 0.42, 0.41, 1.3, 1.25, 1.1, 1.0])), [0.40, 0.42, 0.41, 1.3, 1.25, 1.1, 1.0], "a jump that lasts is real and stays");
assert.deepEqual(ivsOf(rows([0.40, 0.42, 0.41, 0.85, 0.42, 0.41])), [0.40, 0.42, 0.41, 0.85, 0.42, 0.41], "a one-day doubling (an earnings date) stays");
assert.deepEqual(ivsOf(rows([0.40, 0.42, 0.41, 2.6])), [0.40, 0.42, 0.41, 2.6], "the newest reading is never judged alone");
assert.deepEqual(ivsOf(rows([0.40, 0.42, 0.41, 2.6, 0.42])), [0.40, 0.42, 0.41, 2.6, 0.42], "nor with only one session after it");
assert.deepEqual(ivsOf(rows([0.20, 0.21, 0.20, 1.6, 0.60, 0.62])), [0.20, 0.21, 0.20, 1.6, 0.60, 0.62], "neighbours that disagree with each other decide nothing");
const skewed = ivHistoryWithoutSpikes([{ date: "2026-10-05", iv: 0.4, s: -2.95, t: 0, i7: 0.4 }, { date: "2026-10-06", iv: 0.4, s: -0.08, t: 0.01 }]);
assert.deepEqual(skewed, [{ date: "2026-10-05", iv: 0.4, t: 0, i7: 0.4 }, { date: "2026-10-06", iv: 0.4, s: -0.08, t: 0.01 }], "an impossible skew is removed, the rest of the day stays");
assert.deepEqual(ivHistoryWithoutSpikes(undefined), [], "missing history is empty");

// The same limit when the day's skew is read from the chain.
const exp = Math.floor(Date.now() / 1000 / 86400) * 86400 + 30 * 86400;
const row = (s, iv) => ({ s, b: 1, a: 1.05, l: 1.02, iv, oi: 500, v: 100 });
const chainOf = (callIv) => ({ spot: 100, chains: { [exp]: { c: [row(110, callIv)], p: [row(90, 0.45)] } } });
assert.ok(Math.abs(computeSkew25(chainOf(0.4)).skew25 - 0.05) < 1e-9, "a normal skew reads as before");
assert.equal(computeSkew25(chainOf(3.4)), null, "a call side at 340% against a put side at 45% gives no skew");

console.log("iv-history smoke passed");
