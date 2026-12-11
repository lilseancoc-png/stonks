// US interest rates since 1857, one row per month (2026-12-10).
//
// The Rates page's long chart and its range stats read this. Pure: the bake
// passes in the shared FRED cache it already keeps (historical-source-history
// .json; the daily series are averaged into months here) and the committed
// seed of months before those series begin (research/rates-history/
// long-rates-seed.json: the NBER Macrohistory series, discontinued and final,
// plus the early months of TB3MS and GS10). No AI and no download of its own;
// the four monthly FRED series it needs (TB3MS, GS10, AAA, BAA) ride the
// shared cache's once-a-day pass (SHARED_FRED_EXTRA).
//
// Each output line is spliced from dated segments, oldest first, and every
// segment names its source, so a reader can see that "the 10-year" before
// 1953 is a long-bond index and before 1919 a high-grade railroad bond index.
// A month a segment's sources do not cover is null, never filled in.

export const RATES_LONG_KEY = 'rates-long-history.json';
export const RATES_LONG_VERSION = 1;
// Committed months before the downloaded series begin (repo-relative).
export const RATES_LONG_SEED = 'research/rates-history/long-rates-seed.json';
export const RATES_LONG_START = '1857-01';
// FRED series this file needs from the shared cache that nothing else keeps.
export const RATES_LONG_FRED = Object.freeze(['TB3MS', 'GS10', 'AAA', 'BAA']);

const FRED_URL = (id) => `https://fred.stlouisfed.org/series/${id}`;

// key, label, short name, unit note, segments [{ from, to, ids, label, proxy }]
// ids are tried in order for each month (cache first, then the seed).
export const RATES_LONG_LINES = Object.freeze([
  { key: 'policy', label: 'Fed policy rate', short: 'Policy', show: true,
    about: 'The rate the Federal Reserve steers. The New York Fed discount rate until June 1954 (the Fed opened in November 1914), the effective federal funds rate after.',
    segments: [
      { from: '1914-11', to: '1954-06', ids: ['M13009USM156NNBR'], label: 'Discount rate, Federal Reserve Bank of New York (NBER Macrohistory)' },
      { from: '1954-07', to: null, ids: ['DFF'], label: 'Effective federal funds rate (monthly average of daily rates)' },
    ] },
  { key: 'short', label: '3-month rate', short: '3M',
    about: 'Short-term borrowing cost. New York commercial paper before 1934 (there were no regular Treasury bills), the 3-month Treasury bill after.',
    segments: [
      { from: '1857-01', to: '1933-12', ids: ['M13002US35620M156NNBR'], label: 'Commercial paper rates, New York (NBER Macrohistory)', proxy: true },
      // TB3MS is the bill's discount rate (secondary market), DGS3MO the
      // constant-maturity yield; DGS3MO runs 9-27 bp higher (2026), so a month
      // TB3MS has not posted yet is DGS3MO moved by their recent gap (bridge).
      { from: '1934-01', to: null, ids: ['TB3MS', 'DGS3MO'], label: '3-month Treasury bill', bridge: true },
    ] },
  { key: 'long', label: '10-year Treasury yield', short: '10Y', show: true,
    about: 'Long-term borrowing cost. High-grade railroad bonds before 1919 (the closest long, safe yield before a steady US government bond market), long-term government bonds 1919-1953, the 10-year Treasury after.',
    segments: [
      { from: '1857-01', to: '1918-12', ids: ['M13019USM156NNBR'], label: 'American railroad bond yields, high grade (Macaulay, NBER Macrohistory)', proxy: true },
      { from: '1919-01', to: '1941-09', ids: ['M1333AUSM156NNBR'], label: 'Long-term US government bond yields (NBER Macrohistory)', proxy: true },
      { from: '1941-10', to: '1953-03', ids: ['M1333BUSM156NNBR'], label: 'Long-term US government bond yields (NBER Macrohistory)', proxy: true },
      { from: '1953-04', to: '1961-12', ids: ['GS10'], label: '10-year Treasury, constant maturity (monthly)' },
      { from: '1962-01', to: null, ids: ['DGS10', 'GS10'], label: '10-year Treasury, constant maturity (monthly average of daily yields)' },
    ] },
  { key: 'twoY', label: '2-year Treasury yield', short: '2Y',
    about: 'The market’s read of the Fed over the next two years.',
    segments: [{ from: '1976-06', to: null, ids: ['DGS2'], label: '2-year Treasury, constant maturity (monthly average of daily yields)' }] },
  { key: 'mortgage', label: '30-year mortgage rate', short: 'Mortgage',
    about: 'Freddie Mac’s weekly survey average, averaged into months.',
    segments: [{ from: '1971-04', to: null, ids: ['MORTGAGE30US'], label: '30-year fixed mortgage rate (Freddie Mac survey)' }] },
  { key: 'aaa', label: 'Aaa corporate bond yield', short: 'Aaa',
    about: 'Moody’s seasoned Aaa corporate bonds.',
    segments: [{ from: '1919-01', to: null, ids: ['AAA'], label: 'Moody’s seasoned Aaa corporate bond yield' }] },
  { key: 'baa', label: 'Baa corporate bond yield', short: 'Baa',
    about: 'Moody’s seasoned Baa corporate bonds, the lowest investment grade.',
    segments: [{ from: '1919-01', to: null, ids: ['BAA'], label: 'Moody’s seasoned Baa corporate bond yield' }] },
  { key: 'inflation', label: 'Inflation (CPI, year over year)', short: 'CPI y/y',
    about: 'Consumer prices against the same month a year earlier.',
    derived: 'inflation',
    segments: [{ from: '1948-01', to: null, ids: ['CPIAUCSL'], label: 'Consumer price index, all items (BLS), 12-month change' }] },
  { key: 'real', label: 'Real 10-year yield (10-year minus inflation)', short: 'Real 10Y',
    about: 'The 10-year line minus the CPI line: what lenders earned after inflation. A rough read; markets price expected, not past, inflation.',
    derived: 'real' },
  { key: 'curve', label: 'Long minus short (10-year minus 3-month)', short: '10Y-3M',
    about: 'The 10-year line minus the 3-month line. Below zero is an inverted curve. Before 1934 both legs are stand-ins (railroad bonds, commercial paper).',
    derived: 'curve' },
]);

const count = (hit, id, where) => { const c = hit.get(id) || { fred: 0, seed: 0 }; c[where]++; hit.set(id, c); };
const round2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const monthKey = (t) => String(t || '').slice(0, 7);
export function monthIndex(month, start = RATES_LONG_START) {
  const [y, m] = month.split('-').map(Number), [y0, m0] = start.split('-').map(Number);
  return (y - y0) * 12 + (m - m0);
}
export function monthAt(index, start = RATES_LONG_START) {
  const [y0, m0] = start.split('-').map(Number), total = y0 * 12 + (m0 - 1) + index;
  return `${Math.floor(total / 12)}-${String(total % 12 + 1).padStart(2, '0')}`;
}

// The seed's run-length strings: "575,540,400*3,,..." in basis points.
export function decodeSeedSeries(entry) {
  const out = new Map();
  if (!entry || typeof entry.d !== 'string' || !/^\d{4}-\d{2}$/.test(entry.start || '')) return out;
  let i = 0;
  for (const part of entry.d.split(',')) {
    const [raw, times] = part.split('*');
    const n = times ? Number(times) : 1;
    const v = raw === '' ? null : Number(raw) / 100;
    for (let k = 0; k < n; k++, i++) if (v != null && Number.isFinite(v)) out.set(monthAt(i, entry.start), v);
  }
  return out;
}

// Daily / weekly / monthly FRED rows -> Map month -> average.
export function monthlyAverage(rows) {
  const sum = new Map();
  for (const r of rows || []) {
    const t = r?.t ?? r?.date, v = r?.v ?? r?.value;
    if (typeof t !== 'string' || !/^\d{4}-\d{2}/.test(t) || typeof v !== 'number' || !Number.isFinite(v)) continue;
    const k = monthKey(t), s = sum.get(k) || [0, 0];
    s[0] += v; s[1] += 1; sum.set(k, s);
  }
  const out = new Map();
  for (const [k, [s, n]] of sum) out.set(k, s / n);
  return out;
}

// USREC (monthly 0/1) -> [[firstMonth, lastMonth], ...].
export function recessionRanges(rows) {
  const months = [...monthlyAverage(rows)].sort(([a], [b]) => (a < b ? -1 : 1));
  const out = [];
  let open = null, prev = null;
  for (const [m, v] of months) {
    if (v >= 0.5) { if (!open) open = m; prev = m; }
    else if (open) { out.push([open, prev]); open = null; }
  }
  if (open) out.push([open, prev]);
  return out;
}

// fred: { id: rows } from the shared cache (rows [{ t, v }]).
// seed: the parsed long-rates-seed.json.
export function buildRatesLongHistory({ fred = {}, seed = null, builtAtIso = new Date().toISOString(), prior = null } = {}) {
  const today = builtAtIso.slice(0, 7);
  const sources = new Map();
  const seedSeries = seed?.series || {};
  const fromCache = new Map(), fromSeed = new Map();
  const ids = new Set();
  for (const line of RATES_LONG_LINES) for (const s of line.segments || []) s.ids.forEach((id) => ids.add(id));
  for (const id of ids) {
    if (Array.isArray(fred[id]) && fred[id].length) fromCache.set(id, monthlyAverage(fred[id]));
    if (seedSeries[id]) fromSeed.set(id, decodeSeedSeries(seedSeries[id]));
  }
  // The last month any source has, but never past the build's own month.
  let endMonth = RATES_LONG_START;
  for (const map of [...fromCache.values(), ...fromSeed.values()]) for (const k of map.keys()) if (k > endMonth && k <= today) endMonth = k;
  const months = monthIndex(endMonth) + 1;
  const lineValues = {}, lineMeta = {};
  const lookup = (id, m) => (fromCache.get(id)?.get(m) ?? fromSeed.get(id)?.get(m) ?? null);
  const origin = (id, m) => (fromCache.get(id)?.has(m) ? 'fred' : 'seed');
  // The average gap (main source minus stand-in) over the last three months
  // before month index i that have both; null when no month has both.
  const bridgeGap = (mainId, altId, i) => {
    const gaps = [];
    for (let j = i - 1; j >= 0 && gaps.length < 3 && j >= i - 24; j--) {
      const a = lookup(mainId, monthAt(j)), b = lookup(altId, monthAt(j));
      if (a != null && b != null) gaps.push(a - b);
    }
    return gaps.length ? gaps.reduce((x, y) => x + y, 0) / gaps.length : null;
  };
  for (const line of RATES_LONG_LINES) {
    if (line.derived === 'real' || line.derived === 'curve') continue;
    const values = new Array(months).fill(null);
    const used = [];
    for (const seg of line.segments) {
      const a = Math.max(0, monthIndex(seg.from)), b = seg.to ? Math.min(months - 1, monthIndex(seg.to)) : months - 1;
      const hit = new Map(), bridged = new Map();
      for (let i = a; i <= b; i++) {
        const m = monthAt(i);
        if (line.derived === 'inflation') {
          const now = lookup(seg.ids[0], m), ago = lookup(seg.ids[0], monthAt(i - 12));
          if (now != null && ago != null && ago > 0) { values[i] = round2((now / ago - 1) * 100); count(hit, seg.ids[0], origin(seg.ids[0], m)); }
          continue;
        }
        for (const id of seg.ids) {
          const v = lookup(id, m);
          if (v == null) continue;
          const gap = seg.bridge && id !== seg.ids[0] ? bridgeGap(seg.ids[0], id, i) : null;
          values[i] = round2(gap != null ? v + gap : v);
          count(hit, id, origin(id, m));
          if (gap != null) bridged.set(id, round2(gap * 100));
          break;
        }
      }
      // A segment's first and last covered months, by the source that filled them.
      let first = null, last = null;
      for (let i = a; i <= b; i++) if (values[i] != null) { if (first == null) first = i; last = i; }
      if (first == null) continue;
      used.push({ from: monthAt(first), to: monthAt(last), label: seg.label, proxy: !!seg.proxy,
        sources: [...hit.entries()].map(([id, c]) => ({ id, months: c.fred + c.seed, fromSeed: c.seed, url: FRED_URL(id), ...(bridged.has(id) ? { shiftedBp: bridged.get(id), shiftedTo: seg.ids[0] } : {}) })) });
    }
    lineValues[line.key] = values;
    lineMeta[line.key] = used;
  }
  const diff = (a, b) => (a || []).map((v, i) => (v != null && b?.[i] != null ? round2(v - b[i]) : null));
  lineValues.real = diff(lineValues.long, lineValues.inflation);
  lineValues.curve = diff(lineValues.long, lineValues.short);
  const series = RATES_LONG_LINES.map((line) => {
    const values = lineValues[line.key] || [];
    let first = -1, last = -1;
    values.forEach((v, i) => { if (v != null) { if (first < 0) first = i; last = i; } });
    if (first < 0) return null;
    return {
      key: line.key, label: line.label, short: line.short, show: !!line.show, about: line.about,
      first: monthAt(first), last: monthAt(last),
      // A month still in progress is a month-to-date average.
      partial: monthAt(last) === today,
      segments: line.derived === 'real' ? [{ from: monthAt(first), to: monthAt(last), label: '10-year line minus the CPI line', derived: true }]
        : line.derived === 'curve' ? [{ from: monthAt(first), to: monthAt(last), label: '10-year line minus the 3-month line', derived: true }]
        : lineMeta[line.key],
      values: values.slice(first, last + 1),
      offset: first,
    };
  }).filter(Boolean);
  if (!series.some((s) => s.key === 'long') || !series.some((s) => s.key === 'policy')) return prior ? { ...prior, stale: true } : null;
  return {
    version: RATES_LONG_VERSION,
    builtAtIso,
    start: RATES_LONG_START,
    end: endMonth,
    months,
    unit: 'percent',
    series,
    recessions: recessionRanges(fred.USREC || []),
    recessionSource: 'NBER business-cycle dates (USREC via FRED)',
    notes: [
      'Monthly averages. Daily and weekly series are averaged into months; the newest month can be a month-to-date average.',
      'Before 1953 the long-rate line is a stand-in (railroad bonds to 1918, long-term government bonds to 1953); before 1934 the 3-month line is New York commercial paper. Each segment lists its source.',
      'Free public data: FRED (Federal Reserve Bank of St. Louis), the NBER Macrohistory database, Moody’s, Freddie Mac and BLS via FRED.',
    ],
  };
}

// Rows [{ t: 'YYYY-MM', v }] for one line of the built file (range stats, MCP).
export function ratesLongRows(file, key) {
  const s = (file?.series || []).find((x) => x.key === key);
  if (!s) return [];
  const start = file.start || RATES_LONG_START;
  const out = [];
  s.values.forEach((v, i) => { if (v != null) out.push({ t: monthAt(s.offset + i, start), v }); });
  return out;
}
