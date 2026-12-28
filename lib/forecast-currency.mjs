// A company's own currencies in the Earnings Forecast (2026-12-28, build 32).
// Pure: no file, no network, no AI.
//
// A company that sells abroad reports in dollars, so its revenue growth moves
// when the currencies its customers pay in move. The history test's "Latest
// growth" rule repeats the newest growth rate, which already holds last
// quarter's currency move. This adds the difference between this quarter's
// move and last quarter's, each weighted by the company's own sales by place
// (the SEC split the site already downloads).
//
//   move(q)  = sum over currencies of  share x (average rate in q / average
//              rate in the same quarter a year earlier - 1)
//   shift    = move(target quarter) - move(latest reported quarter)
//   forecast = Latest growth + same quarter last year x shift
//
// The strength is fixed at 1 (a 1% currency move on all of a company's sales
// moves its revenue 1%), set before the test. Research on 495 US companies,
// 2009 to 2026: 1 point of currency move goes with 0.98 points of revenue.
// Hedges, which soften it for some companies, are not in any free data.
//
// Left alone: chip companies (they price in dollars; the rule did not help
// them), companies that do not report in dollars, and any company whose split
// is missing or does not add up. Those keep Latest growth unchanged.
import { finite, round, clamp } from './labs/stats.mjs';

export const CURRENCY_VERSION = 1;
export const CURRENCY_MAX_SHIFT = 0.15;    // the same cap as the drivers rule
export const CURRENCY_SPLITS_KEPT = 16;    // splits kept per company, newest first by period
const DAY = 86400000;

// Monthly average rates (Federal Reserve G.5 on FRED). `per` says whether the
// series is dollars per unit ('usd') or units per dollar ('unit').
export const CURRENCY_SERIES = Object.freeze({
  EUR: { id: 'EXUSEU', per: 'usd', label: 'Euro' },
  GBP: { id: 'EXUSUK', per: 'usd', label: 'British pound' },
  JPY: { id: 'EXJPUS', per: 'unit', label: 'Japanese yen' },
  CNY: { id: 'EXCHUS', per: 'unit', label: 'Chinese yuan' },
  CAD: { id: 'EXCAUS', per: 'unit', label: 'Canadian dollar' },
  MXN: { id: 'EXMXUS', per: 'unit', label: 'Mexican peso' },
  KRW: { id: 'EXKOUS', per: 'unit', label: 'Korean won' },
  INR: { id: 'EXINUS', per: 'unit', label: 'Indian rupee' },
  BRL: { id: 'EXBZUS', per: 'unit', label: 'Brazilian real' },
  TWD: { id: 'EXTAUS', per: 'unit', label: 'Taiwan dollar' },
  CHF: { id: 'EXSZUS', per: 'unit', label: 'Swiss franc' },
  AUD: { id: 'EXUSAL', per: 'usd', label: 'Australian dollar' },
  // Places with no currency named ("Other countries", "Non-US"): the broad
  // dollar, which the site already reads every day.
  BROAD: { id: 'DTWEXBGS', per: 'unit', label: 'All others (broad dollar)' },
});
export const CURRENCY_FRED_IDS = Object.freeze(Object.values(CURRENCY_SERIES).map((s) => s.id).filter((id) => id !== 'DTWEXBGS'));

// Country codes the SEC split uses. A dollar peg moves nothing.
const EURO = 'DE FR NL IE ES IT AT BE FI PT GR LU SK SI EE LV LT MT CY HR'.split(' ');
const PEGGED = 'HK AE SA QA BH OM JO PA PR EC SV'.split(' ');
const OF_CODE = { GB: 'GBP', UK: 'GBP', JP: 'JPY', CN: 'CNY', CA: 'CAD', MX: 'MXN', KR: 'KRW', IN: 'INR', BR: 'BRL', TW: 'TWD', CH: 'CHF', AU: 'AUD', ...Object.fromEntries(EURO.map((c) => [c, 'EUR'])) };
// Regions, by hand and fixed before the test: roughly how large companies'
// sales in each region split.
const REGION = {
  europe: { EUR: 0.75, GBP: 0.25 },
  asia: { CNY: 0.4, JPY: 0.25, KRW: 0.1, INR: 0.1, AUD: 0.1, TWD: 0.05 },
  latin: { MXN: 0.5, BRL: 0.5 },
  americasExUs: { CAD: 0.5, MXN: 0.25, BRL: 0.25 },
};
const NAMES = [
  [/\bchina|\bchinese|\bprc\b|mainland/, { CNY: 1 }], [/\bjapan/, { JPY: 1 }], [/\bkorea/, { KRW: 1 }], [/\bindia\b/, { INR: 1 }],
  [/\btaiwan/, { TWD: 1 }], [/\bbrazil/, { BRL: 1 }], [/\bmexico/, { MXN: 1 }], [/\bcanad/, { CAD: 1 }], [/\bswitzerland|\bswiss/, { CHF: 1 }],
  [/united kingdom|great britain|\bbritain|\bengland/, { GBP: 1 }], [/\baustralia\b/, { AUD: 1 }], [/\bhong kong/, {}],
  [/germany|france|netherlands|ireland|spain|italy|austria|belgium|finland|portugal|euro ?zone|euro ?area/, { EUR: 1 }],
];

// One line of the split: 'us' (United States, or North America, which is
// nearly all United States), 'all' (every sale outside the US in one line) or
// 'place' with its currency weights.
export function placeOf(name) {
  const raw = String(name || '').trim();
  if (/^[A-Z]{2}$/.test(raw)) {
    if (raw === 'US') return { kind: 'us', fx: {} };
    return { kind: 'place', fx: PEGGED.includes(raw) ? {} : { [OF_CODE[raw] || 'BROAD']: 1 } };
  }
  const n = raw.toLowerCase().replace(/[.,]/g, '').replace(/[-_/&]+/g, ' ').replace(/\s+/g, ' ');
  const without = /\b(exclud\w*|other than|outside|ex|non|except)\b/.test(n);
  if (/^(non us|non u s|non united states|international\w*|international markets|foreign\w*|foreign countries|outside (the )?(us|united states)|all other countries|total (international|foreign))$/.test(n)) return { kind: 'all', fx: { BROAD: 1 } };
  if (!without && /\b(united states|us|usa|domestic)\b/.test(n)) return { kind: 'us', fx: /canad/.test(n) ? { CAD: 0.08 } : {} };
  if (!without && /\bnorth america\b/.test(n)) return { kind: 'us', fx: { CAD: 0.08 } };
  if (/\bamericas?\b/.test(n) && !/latin|south|central/.test(n)) return without || /other/.test(n) ? { kind: 'place', fx: REGION.americasExUs } : { kind: 'us', fx: { CAD: 0.05, MXN: 0.05, BRL: 0.05 } };
  if (without) return { kind: 'place', fx: { BROAD: 1 } };
  for (const [re, fx] of NAMES) if (re.test(n)) return { kind: 'place', fx };
  if (/latin|south america|central america|\blacc\b|\blatam\b/.test(n)) return { kind: 'place', fx: REGION.latin };
  if (/asia|pacific|\bapac\b|\bapj\b|australasia/.test(n)) return { kind: 'place', fx: REGION.asia };
  if (/europ|\bemea\b/.test(n)) return { kind: 'place', fx: REGION.europe };
  return { kind: 'place', fx: { BROAD: 1 } };
}

const near = (a, b, tol = 0.01) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * tol);

// Chip names: they sell in dollars worldwide, and the rule did not help them.
export const isChipCompany = ({ sector = '', industry = '' } = {}) => /semiconductor/i.test(String(industry)) || /^semis?$/i.test(String(sector));

// A company's sales by currency from its reported split, as shares of the
// reported revenue of the same period (`total`, never the sum of the lines:
// some filings leave the US out, others print "outside the US" beside the
// places inside it). Null when the lines cannot be squared with the total.
export function currencySplit({ rows, total, end = null, filed = null } = {}) {
  if (!Array.isArray(rows) || !(finite(total) && total > 0)) return null;
  let lines = rows.filter((r) => r && finite(r.value) && r.value > 0).map((r) => ({ value: r.value, ...placeOf(r.name) }));
  if (!lines.length) return null;
  const sum = (xs) => xs.reduce((t, r) => t + r.value, 0);
  const places = lines.filter((r) => r.kind === 'place'), all = lines.filter((r) => r.kind === 'all'), us = lines.filter((r) => r.kind === 'us');
  // One "outside the US" line that is the total of the places beside it. When
  // the places cover only part of it, the rest stays with it.
  if (all.length === 1 && places.length && !near(sum(lines), total)) {
    const rest = all[0].value - sum(places);
    if (near(sum(places), all[0].value)) lines = [...us, ...places];
    else if (rest > 0 && (!us.length || near(sum(us) + all[0].value, total))) lines = [...us, ...places, { ...all[0], value: rest }];
  }
  const covered = sum(lines);
  if (covered > total * 1.01) return null;
  // The lines stop short of the total: with no US line the rest is the US;
  // with one, something is missing and the split is not used.
  if (!near(covered, total) && lines.some((r) => r.kind === 'us')) return null;
  const fx = {};
  let abroad = 0;
  for (const r of lines) {
    if (r.kind !== 'us') abroad += r.value / total;
    for (const [code, w] of Object.entries(r.fx)) fx[code] = (fx[code] || 0) + w * r.value / total;
  }
  for (const code of Object.keys(fx)) { fx[code] = round(fx[code], 4); if (!(fx[code] > 0)) delete fx[code]; }
  return { end, filed, abroad: round(Math.min(1, abroad), 4), fx };
}

// Splits kept per company, one per period end, oldest first, so each past
// forecast can use the split that was public on its day.
export function keepSplit(list, split) {
  const out = (Array.isArray(list) ? list : []).filter((s) => s && s.end && s.fx);
  if (!split?.end) return out;
  const at = out.findIndex((s) => s.end === split.end);
  if (at >= 0) out[at] = JSON.stringify(out[at]) === JSON.stringify(split) ? out[at] : { ...split, filed: out[at].filed && split.filed && out[at].filed < split.filed ? out[at].filed : split.filed };
  else out.push(split);
  return out.sort((a, b) => a.end.localeCompare(b.end)).slice(-CURRENCY_SPLITS_KEPT);
}
// The newest split filed by the day before the cutoff; before the first kept
// one, the oldest there is (the site has kept them only since December 2026).
export function splitAt(list, cutoffMs) {
  if (!Array.isArray(list) || !list.length) return null;
  const known = list.filter((s) => s.filed && Date.parse(s.filed) + DAY <= cutoffMs);
  return known.at(-1) || list[0];
}

// --- rates --------------------------------------------------------------------------
const monthIndex = (key) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;
const monthOfMs = (ms) => { const d = new Date(ms); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

// { CODE: Map(month number -> dollars per unit) } from the shared FRED cache.
export function currencyRates(fred) {
  const out = {};
  for (const [code, s] of Object.entries(CURRENCY_SERIES)) {
    const sums = new Map();
    for (const r of (fred ? fred(s.id) : null) || []) {
      const v = Number(r?.value), d = String(r?.date || '');
      if (!(v > 0) || !/^\d{4}-\d{2}/.test(d)) continue;
      const k = monthIndex(d), o = sums.get(k) || [0, 0];
      o[0] += v; o[1]++; sums.set(k, o);
    }
    if (sums.size) out[code] = new Map([...sums].map(([k, [t, n]]) => [k, s.per === 'usd' ? t / n : n / t]));
  }
  return out;
}

// The last month whose average is out at the cutoff (published on the first
// business days of the next month).
const lastMonthKnown = (cutoffMs) => monthOfMs(cutoffMs - 4 * DAY) - 1;
// A fiscal quarter's average rate: the three calendar months it mostly covers.
// A month that is not over yet uses the newest full month instead, and so does
// one the source has not posted yet (up to two months late).
function quarterRate(rates, code, endMonth, cutoffKnown) {
  const map = rates[code];
  if (!map) return null;
  let known = cutoffKnown;
  while (known > cutoffKnown - 2 && !map.has(known)) known--;
  let t = 0;
  for (let i = 0; i < 3; i++) {
    const v = map.get(Math.min(endMonth - i, known));
    if (!(v > 0)) return null;
    t += v;
  }
  return t / 3;
}
const moveOf = (rates, code, endMonth, known) => {
  const now = quarterRate(rates, code, endMonth, known), then = quarterRate(rates, code, endMonth - 12, known);
  return now && then ? now / then - 1 : null;
};

// The currency step for one forecast: null when a rate is missing.
// `parts` holds each currency's share and its move against a year earlier in
// the target quarter and in the quarter before it.
export function currencyShift({ rates, split, targetEnd, cutoffMs }) {
  if (!split || !rates || !Number.isFinite(cutoffMs)) return null;
  const endMs = Date.parse(targetEnd);
  if (!Number.isFinite(endMs)) return null;
  // A 52/53-week quarter can end a few days into the next month.
  const endMonth = monthOfMs(endMs - 15 * DAY), known = lastMonthKnown(cutoffMs);
  const parts = [];
  let now = 0, before = 0;
  for (const [code, share] of Object.entries(split.fx)) {
    const a = moveOf(rates, code, endMonth, known), b = moveOf(rates, code, endMonth - 3, known);
    if (a == null || b == null) return null;
    now += share * a; before += share * b;
    parts.push({ code, share, now: round(a, 4), before: round(b, 4) });
  }
  // Rounded to a tenth of a percent, so a frozen forecast changes only when a
  // new month's rates really move it.
  const shift = Math.round(clamp(now - before, -CURRENCY_MAX_SHIFT, CURRENCY_MAX_SHIFT) * 1000) / 1000;
  return { shift: shift === 0 ? 0 : shift, now: round(now, 4), before: round(before, 4), partial: known < endMonth, parts: parts.sort((x, y) => y.share - x.share) };
}
