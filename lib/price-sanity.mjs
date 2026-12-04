// Learned per-stock price checks (R3 of the ML and pattern-mining roadmap,
// 2026-12-04; doc https://claude.ai/artifact/RRWX8UTSjDwdhhKmWf2RdT).
//
// The fixed bar checks in lib/data-checks.mjs catch only the impossible: a
// close of zero, a close outside its day's range, a 50%+ day that undoes
// itself. Bad data inside those lines passed. These checks learn each
// name's own normal from its last year of bars and flag what that name
// does not do:
//   frozen      the same close for more sessions in a row than the name has
//               had in its last year (and at least 3)
//   copy        a whole bar (open, high, low, close) equal to the day before,
//               for a name that never repeats a bar; with the volume equal
//               too it is a copied row on any name
//   zero-volume no volume on a session, for a name that always trades
//   spike       a move of 6+ of the name's own daily standard deviations
//               (and 6%+, under the 50% the fixed check owns) that the next
//               session (or today's quote) undoes to within a quarter, while
//               the market was quiet that day and no two other names moved
//               half as far the same way (a bad print is one name's alone:
//               the regional banks on 2023-03-13 moved together and were real)
//   source-gap  Yahoo's close and Webull's close for the same session differ
//               by more than the name's usual gap between the two (4x its
//               median, at least 0.5%; 1% until 5 sessions are matched)
//
// Calibrated on the bench's 2006-2026 daily bars (2026-12-04), replayed one
// bake per session over the 151 names in the 2026-11-20 snapshot (covered
// stocks, funds and a few extras, 626,000 replayed bakes): spike 10 times in
// 20 years, none since 2022 (thin funds, a SPAC shell, UNG and UVXY days; the
// peers rule removed the 2023-03-13 regional banks), frozen 6 times since
// 2023, the learned copy rule 5 times since 2019, zero volume 5 times
// (2015-17). Intraday high/low spikes were tried and dropped: on this data
// they are real flash-crash prints (2010-05-06, 2015-08-24), not errors.
//
// Warnings only: nothing here takes a name away from the engines (the
// fixed checks still do). Pure. No network, no AI.

export const SANITY = Object.freeze({
  baselineBars: 250,     // bars a name's normal is learned from (about a year)
  minBaseline: 60,       // fewer = the learned rules skip that name
  inspect: 5,            // newest confirmed bars checked (the fixed checks' window)
  frozenMinRun: 3,       // the same close on 3+ sessions in a row at least
  spikeSigma: 6,         // in the name's own daily standard deviations
  spikeMin: 0.06,        // and at least a 6% move
  spikeMax: 0.5,         // 50%+ belongs to the fixed bad-print check
  spikeRevert: 0.25,     // the next close is back within 25% of the move
  marketQuiet: 0.25,     // the market's median move that day is under 25% of it
  marketQuietFloor: 0.01, // ...or under 1%
  peersMax: 1,           // other names moving half as far the same way that day; more = a real event
  gapFloor: 0.005,       // a Yahoo vs Webull gap below 0.5% is never flagged
  gapUnlearned: 0.01,    // 1% until the name has gapLearnMin older matches
  gapLearnMult: 4,       // else 4x its median gap
  gapLearnMin: 5,
  gapCap: 0.02,          // the learned line never goes past 2%
});

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const pctTxt = (r) => `${r > 0 ? "+" : ""}${(r * 100).toFixed(Math.abs(r) < 0.1 ? 1 : 0)}%`;
const median = (xs) => {
  const a = xs.filter(fin).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const sameBar = (a, b) => ["o", "h", "l", "c"].every((k) => fin(a[k]) && fin(b[k]) && a[k] === b[k]);

// A name's normal from `bars` (confirmed, oldest first): the robust daily
// standard deviation (1.4826 x the median absolute log return), the longest
// run of one close, how many bars repeat the bar before, and how many
// sessions had no volume (of those with a volume figure).
export function learnBaseline(bars) {
  const b = Array.isArray(bars) ? bars : [];
  const lr = [];
  let run = 1, longest = b.length ? 1 : 0, copies = 0, zero = 0, withVol = 0;
  for (let i = 0; i < b.length; i++) {
    if (fin(b[i].v)) { withVol++; if (b[i].v === 0) zero++; }
    if (i === 0) continue;
    const p = b[i - 1].c, c = b[i].c;
    if (fin(p) && fin(c) && p > 0 && c > 0) lr.push(Math.abs(Math.log(c / p)));
    run = fin(c) && c === p ? run + 1 : 1;
    if (run > longest) longest = run;
    if (sameBar(b[i], b[i - 1])) copies++;
  }
  const mad = median(lr);
  return { n: b.length, sigma: mad == null ? null : mad * 1.4826, longestRun: longest, copies, zeroVol: zero, withVol };
}

// Every learned problem in one name's newest bars. `bars`: confirmed daily
// bars ({ t, o, h, l, c, v }), oldest first. `spot`: today's quote (the
// "next close" for the newest bar's spike test). `market`: Map date ->
// the universe's median daily move; `marketToday`: the median move of
// today's quotes from the last closes. `webull`: Map date -> { close } from
// webull-closes.json, or null. Returns [{ kind, date, why }].
// `dayMoves`: Map date -> every name's move that day (for the peers test).
export function priceSanityIssues(bars, { spot = null, market = null, marketToday = null, webull = null, dayMoves = null } = {}) {
  const b = Array.isArray(bars) ? bars : [];
  const out = [];
  if (b.length < 2) return out;
  const start = Math.max(1, b.length - SANITY.inspect);
  const base = learnBaseline(b.slice(Math.max(0, start - SANITY.baselineBars), start));
  const learned = base.n >= SANITY.minBaseline;
  if (learned) {
    // Frozen: the run of one close that reaches into the window, reported
    // once at its newest bar.
    let run = 1;
    for (let i = 1; i < b.length; i++) {
      run = fin(b[i].c) && b[i].c === b[i - 1].c ? run + 1 : 1;
      const ends = i === b.length - 1 || b[i + 1].c !== b[i].c;
      const limit = Math.max(SANITY.frozenMinRun, base.longestRun + 1);
      if (i >= start && ends && run >= limit) out.push({ kind: "frozen", date: b[i].t, why: `the same close (${b[i].c}) on ${run} sessions in a row to ${b[i].t}; its longest run in the year before was ${base.longestRun}` });
    }
    for (let i = start; i < b.length; i++) {
      const prev = b[i - 1], bar = b[i];
      if (sameBar(bar, prev)) {
        const volToo = fin(bar.v) && fin(prev.v) && bar.v > 0 && bar.v === prev.v;
        if (volToo) out.push({ kind: "copy", date: bar.t, why: `the ${bar.t} bar is an exact copy of ${prev.t}, volume included (a copied row)` });
        else if (base.copies === 0) out.push({ kind: "copy", date: bar.t, why: `the ${bar.t} bar repeats ${prev.t}'s open, high, low and close; it did not do that once in the year before` });
      }
      if (bar.v === 0 && base.withVol >= SANITY.minBaseline && base.zeroVol === 0) out.push({ kind: "zero-volume", date: bar.t, why: `no volume on ${bar.t}; it traded every session in the year before` });
    }
    // Spike then revert, judged against the next close (today's quote for
    // the newest bar).
    if (fin(base.sigma) && base.sigma > 0) {
      for (let i = start; i < b.length; i++) {
        const p = b[i - 1].c, c = b[i].c;
        const last = i === b.length - 1;
        const next = last ? spot : b[i + 1].c;
        if (!(p > 0) || !(c > 0) || !(fin(next) && next > 0)) continue;
        const r = c / p - 1;
        if (Math.abs(r) >= SANITY.spikeMax || Math.abs(r) < Math.max(SANITY.spikeSigma * base.sigma, SANITY.spikeMin)) continue;
        const back = next / p - 1;
        if (Math.abs(back) > SANITY.spikeRevert * Math.abs(r) || Math.sign(next - c) === Math.sign(r)) continue;
        const m = market instanceof Map ? market.get(b[i].t) : null;
        if (fin(m) && Math.abs(m) > Math.max(SANITY.marketQuietFloor, SANITY.marketQuiet * Math.abs(r))) continue;
        if (last && fin(marketToday) && Math.abs(marketToday) > Math.max(SANITY.marketQuietFloor, SANITY.marketQuiet * Math.abs(r))) continue;
        const day = dayMoves instanceof Map ? dayMoves.get(b[i].t) : null;
        // The name itself is in the day's list, so "others" is the count less one.
        if (Array.isArray(day) && day.filter((x) => Math.sign(x) === Math.sign(r) && Math.abs(x) >= 0.5 * Math.abs(r)).length - 1 > SANITY.peersMax) continue;
        out.push({ kind: "spike", date: b[i].t, why: `a ${pctTxt(r)} close on ${b[i].t} (${(Math.abs(r) / base.sigma).toFixed(0)}x its usual daily move) that ${last ? "today's quote" : "the next session"} undid (back to ${pctTxt(back)}) while the market was quiet: likely a bad print` });
      }
    }
  }
  // Yahoo vs Webull: same-session closes. The usual gap is learned from the
  // matches before the window.
  if (webull instanceof Map && webull.size) {
    const gaps = [];
    for (let i = 0; i < start; i++) {
      const w = webull.get(b[i].t);
      // A split-sized ratio is a stored close from before a split, not the
      // usual gap between the two sources; it is left out of the median.
      if (w && w.close > 0 && b[i].c > 0 && !splitLike(b[i].c / w.close)) gaps.push(Math.abs(b[i].c / w.close - 1));
    }
    const med = gaps.length >= SANITY.gapLearnMin ? median(gaps) : null;
    const line = med == null ? SANITY.gapUnlearned : Math.min(SANITY.gapCap, Math.max(SANITY.gapFloor, SANITY.gapLearnMult * med));
    for (let i = start; i < b.length; i++) {
      const w = webull.get(b[i].t);
      if (!w || !(w.close > 0) || !(b[i].c > 0)) continue;
      const ratio = b[i].c / w.close, gap = Math.abs(ratio - 1);
      if (gap <= line) continue;
      const split = splitLike(ratio);
      out.push({ kind: "source-gap", date: b[i].t, why: `Yahoo's ${b[i].t} close is ${pctTxt(ratio - 1)} from Webull's (its usual gap is under ${(line * 100).toFixed(1)}%)${split ? `; the ratio looks like a ${split} stock split one source has not applied` : ""}` });
    }
  }
  return out;
}

// A ratio within 1% of a common split ratio, as "2-for-1" / "1-for-10".
export function splitLike(ratio) {
  if (!fin(ratio) || ratio <= 0) return null;
  for (const k of [2, 3, 4, 5, 8, 10, 15, 20, 1.5]) {
    if (Math.abs(ratio / k - 1) <= 0.01) return `1-for-${k}`.replace("1-for-1.5", "2-for-3");
    if (Math.abs(ratio * k - 1) <= 0.01) return `${k}-for-1`.replace("1.5-for-1", "3-for-2");
  }
  return null;
}

// Every name's daily move per date (Map date -> [moves]), from each name's
// confirmed bars.
export function dayMovesOf(barsByName) {
  const by = new Map();
  for (const bars of Object.values(barsByName || {})) {
    for (let i = 1; i < (bars || []).length; i++) {
      const p = bars[i - 1].c, c = bars[i].c;
      if (!(p > 0) || !(c > 0)) continue;
      const a = by.get(bars[i].t) || [];
      a.push(c / p - 1);
      by.set(bars[i].t, a);
    }
  }
  return by;
}

// The universe's median daily move per date (Map). A date needs 5+ names.
export function marketMoves(barsByName, dayMoves = null) {
  const out = new Map();
  for (const [d, xs] of dayMoves || dayMovesOf(barsByName)) if (xs.length >= 5) out.set(d, median(xs));
  return out;
}

export { median as medianOf };
