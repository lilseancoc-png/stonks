// One rule for "what did this series do between two dates?" (2026-12-10).
//
// The interactive charts (drag a range, read change / mean / median / mode),
// the engines and the Top Picks grader all describe a stretch of history the
// same way, so the math lives here once. Pure and DOM-free: every function
// takes rows of { t, v } (t an ISO date "YYYY-MM-DD" or month "YYYY-MM", v a
// finite number) and an optional from / to date.
//
// rangeStatsFactory is written in ES5 with no imports so the page can paste
// it into app.js with Function.toString() (the same way IV_RICHNESS is), and
// Node code uses the RANGE_STATS instance or the named exports below. Change
// the math here, never in a copy.
//
// Mode: a continuous series almost never repeats a value exactly, so the mode
// is the most common level after rounding every value to one step (auto: a
// round 1 / 2 / 2.5 / 5 x 10^k step that gives about 30 levels across the
// range, or opts.modeStep). A tie goes to the level nearest the median. The
// step is reported with the result so a reader can see what was rounded.
//
// Percentile of the latest value is the mid-rank percentile within the range
// (values below plus half the values equal, over n), the same convention as
// the IV percentile on the site.

export function rangeStatsFactory() {
  function num(v) { return typeof v === 'number' && isFinite(v); }
  function key(t) { var s = String(t == null ? '' : t); return s.length === 7 ? s + '-01' : s.slice(0, 10); }
  // Rows with a usable date and a finite value, oldest first.
  function cleanRows(rows) {
    var out = [];
    for (var i = 0; i < (rows || []).length; i++) {
      var r = rows[i];
      if (!r) continue;
      var t = r.t != null ? r.t : (r.time != null ? r.time : r.date);
      var v = r.v != null ? r.v : r.value;
      if (t == null || !num(v)) continue;
      out.push({ t: String(t), v: v });
    }
    out.sort(function (a, b) { return key(a.t) < key(b.t) ? -1 : key(a.t) > key(b.t) ? 1 : 0; });
    return out;
  }
  // Rows inside [from, to], both optional and inclusive. Month labels count
  // as the first of the month.
  function slice(rows, from, to) {
    var a = from ? key(from) : null, b = to ? key(to) : null, out = [];
    var list = cleanRows(rows);
    for (var i = 0; i < list.length; i++) {
      var k = key(list[i].t);
      if (a && k < a) continue;
      if (b && k > b) continue;
      out.push(list[i]);
    }
    return out;
  }
  function sortedValues(rows) { return rows.map(function (r) { return r.v; }).sort(function (x, y) { return x - y; }); }
  // Linear-interpolated quantile (q in 0..1) of an ascending array.
  function quantile(sorted, q) {
    if (!sorted.length) return null;
    if (sorted.length === 1) return sorted[0];
    var pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  function mean(values) {
    if (!values.length) return null;
    var s = 0;
    for (var i = 0; i < values.length; i++) s += values[i];
    return s / values.length;
  }
  function stdev(values, m) {
    if (values.length < 2) return null;
    var s = 0;
    for (var i = 0; i < values.length; i++) s += (values[i] - m) * (values[i] - m);
    return Math.sqrt(s / (values.length - 1));
  }
  // A round step (1, 2, 2.5 or 5 times a power of ten) near span / bins.
  function niceStep(span, bins) {
    if (!(span > 0)) return 1;
    var raw = span / (bins || 30), p = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10)), f = raw / p;
    var m = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return m * p;
  }
  function roundTo(v, step) {
    // Trim float noise from the ratio first, so a value half a step away
    // rounds up every time (5.85 / 0.1 is 58.49999999999999, which used to
    // round down while 5.75 rounded up).
    var q = Math.round(v / step * 1e6) / 1e6;
    var r = Math.round(q) * step;
    // Trim float noise (0.30000000000000004); -0 prints as 0.
    return Math.round(r * 1e9) / 1e9 || 0;
  }
  function modeOf(values, step, median) {
    if (!values.length) return null;
    var counts = {}, best = null, bestN = 0;
    for (var i = 0; i < values.length; i++) {
      var b = roundTo(values[i], step), k = String(b);
      counts[k] = (counts[k] || 0) + 1;
      var n = counts[k];
      if (n > bestN || (n === bestN && median != null && Math.abs(b - median) < Math.abs(best - median))) { best = b; bestN = n; }
    }
    return { value: best, step: step, count: bestN, share: bestN / values.length };
  }
  function percentileOf(sorted, v) {
    if (!sorted.length || !num(v)) return null;
    var below = 0, equal = 0;
    for (var i = 0; i < sorted.length; i++) { if (sorted[i] < v) below++; else if (sorted[i] === v) equal++; }
    return (below + equal / 2) / sorted.length * 100;
  }
  // Equal-width histogram over [min, max] with opts.bins bars.
  function histogram(sorted, bins) {
    if (!sorted.length) return [];
    var lo = sorted[0], hi = sorted[sorted.length - 1];
    if (hi === lo) return [{ lo: lo, hi: hi, n: sorted.length }];
    var k = Math.max(1, Math.min(bins || 24, sorted.length)), w = (hi - lo) / k, out = [];
    for (var i = 0; i < k; i++) out.push({ lo: lo + i * w, hi: i === k - 1 ? hi : lo + (i + 1) * w, n: 0 });
    for (var j = 0; j < sorted.length; j++) {
      var idx = Math.min(k - 1, Math.floor((sorted[j] - lo) / w));
      out[idx].n++;
    }
    return out;
  }
  function years(a, b) {
    var t0 = Date.parse(key(a) + 'T00:00:00Z'), t1 = Date.parse(key(b) + 'T00:00:00Z');
    return isFinite(t0) && isFinite(t1) ? (t1 - t0) / (365.2425 * 86400000) : null;
  }
  // stats(rows, { from, to, modeStep, bins, ratio })
  //   rows: [{ t, v }]; from / to: inclusive dates (optional).
  //   ratio: true for price-like series (all values above zero) to add the
  //   annualised rate of change; rates and spreads leave it off and read the
  //   change in points.
  function stats(rows, opts) {
    opts = opts || {};
    var list = slice(rows, opts.from, opts.to);
    if (!list.length) return { n: 0 };
    var sorted = sortedValues(list), vals = list.map(function (r) { return r.v; });
    var m = mean(vals), med = quantile(sorted, 0.5), sd = stdev(vals, m);
    var lo = list[0], hi = list[0];
    for (var i = 1; i < list.length; i++) { if (list[i].v < lo.v) lo = list[i]; if (list[i].v > hi.v) hi = list[i]; }
    var first = list[0], last = list[list.length - 1];
    var step = num(opts.modeStep) && opts.modeStep > 0 ? opts.modeStep : niceStep(hi.v - lo.v, 30);
    var above = 0;
    for (var j = 0; j < vals.length; j++) if (vals[j] > m) above++;
    var span = years(first.t, last.t);
    var change = last.v - first.v;
    var changePct = first.v !== 0 ? change / Math.abs(first.v) * 100 : null;
    var cagr = (opts.ratio && first.v > 0 && last.v > 0 && span && span >= 1) ? (Math.pow(last.v / first.v, 1 / span) - 1) * 100 : null;
    return {
      n: list.length,
      from: first.t, to: last.t, years: span,
      first: { t: first.t, v: first.v }, last: { t: last.t, v: last.v },
      change: change, changePct: changePct, cagr: cagr,
      mean: m, median: med, mode: modeOf(sorted, step, med), stdev: sd,
      min: { t: lo.t, v: lo.v }, max: { t: hi.t, v: hi.v },
      p10: quantile(sorted, 0.1), p25: quantile(sorted, 0.25), p75: quantile(sorted, 0.75), p90: quantile(sorted, 0.9),
      lastPercentile: percentileOf(sorted, last.v),
      lastZ: sd ? (last.v - m) / sd : null,
      aboveMeanShare: above / vals.length,
      histogram: histogram(sorted, opts.bins || 24)
    };
  }
  // Where a value sits in a series' history (or a slice of it): percentile,
  // z-score against the mean, and the distance from the median. For engines
  // and the grader: "the 10-year is at its 78th percentile since 1962".
  function standing(rows, value, opts) {
    opts = opts || {};
    var list = slice(rows, opts.from, opts.to);
    if (!list.length || !num(value)) return null;
    var sorted = sortedValues(list), vals = list.map(function (r) { return r.v; });
    var m = mean(vals), sd = stdev(vals, m), med = quantile(sorted, 0.5);
    return { n: list.length, from: list[0].t, to: list[list.length - 1].t, value: value, percentile: percentileOf(sorted, value), z: sd ? (value - m) / sd : null, mean: m, median: med, vsMedian: value - med };
  }
  return { cleanRows: cleanRows, slice: slice, stats: stats, standing: standing, quantile: quantile, mean: mean, stdev: stdev, modeOf: modeOf, niceStep: niceStep, percentileOf: percentileOf, histogram: histogram };
}

export const RANGE_STATS = rangeStatsFactory();
export const rangeStats = (rows, opts) => RANGE_STATS.stats(rows, opts);
export const rangeStanding = (rows, value, opts) => RANGE_STATS.standing(rows, value, opts);
export const sliceRows = (rows, from, to) => RANGE_STATS.slice(rows, from, to);
