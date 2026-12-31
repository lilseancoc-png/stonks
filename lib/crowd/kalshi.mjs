// P2 — Kalshi index close ranges and macro-release odds (public market data).
//
// GET https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=<S>
// &status=open&with_nested_markets=true returns open events with their
// markets (yes bid / ask / last in cents and *_dollars strings, strike_type
// less / greater / between with floor_strike / cap_strike, volume, open
// interest, close_time). No key for reads. One call per series each build;
// a range series yields an implied distribution over the buckets, a
// threshold series an implied probability per level and a median by
// interpolation. These are traded prices, not forecasts by the site.

import { fetchJson, finite, round, carried, errorText, upsertDated } from "./util.mjs";

export const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";
// Series tickers checked against the live API on 2026-11-09: the first
// build's KXU3MIN (unemployment), KXJOBLESS (claims) and KXQRECESS
// (recession) had no open events; KXU3, KXJOBLESSCLAIMS and KXRECSSNBER are
// the live series. `scale` turns raw strikes into the unit shown (payrolls
// and claims are quoted in people, shown in thousands). `binary` series are
// single yes/no markets (no strike). `step` is the unit a report is published
// in when it is as coarse as the ladder itself: CPI and unemployment come out
// in tenths, so "above 0.3%" pays from 0.4% (splitLevel below).
export const KALSHI_SERIES = Object.freeze([
  { ticker: "KXINX", label: "S&P 500 close", kind: "range", group: "index", unit: "pts", maxEvents: 2 },
  { ticker: "KXNASDAQ100", label: "Nasdaq-100 close", kind: "range", group: "index", unit: "pts", maxEvents: 2 },
  { ticker: "KXCPI", label: "CPI month over month", kind: "threshold", group: "macro", unit: "%", step: 0.1, maxEvents: 2 },
  { ticker: "KXCPICOREYOY", label: "Core CPI year over year", kind: "threshold", group: "macro", unit: "%", step: 0.1, maxEvents: 1 },
  { ticker: "KXPAYROLLS", label: "Nonfarm payrolls", kind: "threshold", group: "macro", unit: "k", scale: 1000, maxEvents: 2 },
  { ticker: "KXU3", label: "Unemployment rate", kind: "threshold", group: "macro", unit: "%", step: 0.1, maxEvents: 2 },
  { ticker: "KXJOBLESSCLAIMS", label: "Initial jobless claims", kind: "threshold", group: "macro", unit: "k", scale: 1000, maxEvents: 2 },
  { ticker: "KXRECSSNBER", label: "US recession (NBER)", kind: "binary", group: "macro", unit: "", maxEvents: 2 },
  { ticker: "KXNOTE10Y", label: "10-year Treasury yield", kind: "threshold", group: "rates", unit: "%", maxEvents: 2 },
]);
export const KALSHI_EVENTS_URL = (series) => `${KALSHI_BASE}/events?series_ticker=${encodeURIComponent(series)}&status=open&with_nested_markets=true&limit=20`;
export const KALSHI_HISTORY_KEEP = 120;
const MAX_MARKETS = 40;

export const printStepOf = (ticker) => KALSHI_SERIES.find((d) => d.ticker === ticker)?.step || 0;

// Where a contract's level splits the numbers that can be published. CPI comes
// out in tenths, so "above 0.3" pays on 0.4 and up and loses on 0.3: its price
// is the chance of more than 0.35, not of more than 0.3. Reading it at 0.3 put
// the market's guess half a step too low (2026-12-22 research: every one of
// the contracts whose level was the published number settled "no"). A level
// between two possible numbers (4.25) already sits on the split. No step
// (payrolls, claims, prices) = the level itself.
export function splitLevel(level, strikeType, step = 0) {
  if (!(step > 0) || !Number.isFinite(level)) return level;
  // Kalshi writes some levels as 4.099999, so a level this close to a step is on it.
  const eps = 1e-3;
  const n = level / step;
  const levelIsBelow = !/^(?:greater_or_equal|less)$/.test(String(strikeType || "greater"));
  return round((levelIsBelow ? Math.floor(n + eps) + 0.5 : Math.ceil(n - eps) - 0.5) * step, 4);
}

function cents(m, key) {
  const dollars = finite(m?.[`${key}_dollars`]);
  if (dollars != null) return round(dollars, 4);
  const c = finite(m?.[key]);
  return c != null ? round(c / 100, 4) : null;
}

export function compactMarket(m) {
  const yesBid = cents(m, "yes_bid");
  const yesAsk = cents(m, "yes_ask");
  const last = cents(m, "last_price");
  let mid = yesBid != null && yesAsk != null ? (yesBid + yesAsk) / 2 : (last ?? yesBid ?? yesAsk);
  // A one-sided book (bid 0 / ask 1) carries no information; fall back to last.
  if (yesBid != null && yesAsk != null && yesAsk - yesBid > 0.5 && last != null) mid = last;
  return {
    ticker: m?.ticker || null,
    title: String(m?.yes_sub_title || m?.subtitle || m?.title || "").trim() || null,
    strikeType: m?.strike_type || null,
    // Kalshi writes "7,700 or above" as 7699.9999; two decimals reads cleanly.
    floor: finite(m?.floor_strike) != null ? round(finite(m.floor_strike), 2) : null,
    cap: finite(m?.cap_strike) != null ? round(finite(m.cap_strike), 2) : null,
    yesBid, yesAsk, last,
    prob: mid != null ? round(mid, 4) : null,
    // Counts moved to fixed-point strings (volume_fp, open_interest_fp) with the
    // dollar-price change; the old integer fields read as missing (2026-11-09).
    volume: finite(m?.volume_fp ?? m?.volume),
    openInterest: finite(m?.open_interest_fp ?? m?.open_interest),
    closeTime: m?.close_time || null,
    status: m?.status || null,
  };
}

// An open tail holding this share of the odds makes the mean meaningless.
export const TAIL_HEAVY = 0.5;

// Implied distribution for a set of between/less/greater buckets.
export function rangeDistribution(markets) {
  const rows = markets.filter((m) => m.prob != null && (m.floor != null || m.cap != null));
  if (rows.length < 2) return null;
  const widths = rows.filter((m) => m.floor != null && m.cap != null).map((m) => m.cap - m.floor).filter((w) => w > 0);
  const typical = widths.length ? widths.sort((a, b) => a - b)[Math.floor(widths.length / 2)] : null;
  const total = rows.reduce((a, m) => a + m.prob, 0);
  if (!(total > 0)) return null;
  let mean = 0;
  let best = null;
  const buckets = rows.map((m) => {
    const p = m.prob / total;
    let mid;
    if (m.floor != null && m.cap != null) mid = (m.floor + m.cap) / 2;
    else if (m.floor != null) mid = m.floor + (typical || 0) / 2;
    else mid = m.cap - (typical || 0) / 2;
    mean += p * mid;
    // The open-ended tails gather every outcome past them, so they only count
    // as "most likely" when no bounded bucket is priced.
    const bounded = m.floor != null && m.cap != null;
    if (!best || (bounded && !best.bounded) || (bounded === best.bounded && p > best.p)) best = { p, floor: m.floor, cap: m.cap, title: m.title, bounded };
    return { title: m.title, floor: m.floor, cap: m.cap, prob: round(p, 4), rawProb: m.prob, volume: m.volume };
  }).sort((a, b) => (a.floor ?? -Infinity) - (b.floor ?? -Infinity));
  // Central 80% from the cumulative sum of the sorted buckets.
  let cum = 0;
  let lo = null;
  let hi = null;
  for (const b of buckets) {
    const before = cum;
    cum += b.prob;
    if (lo == null && cum >= 0.1) lo = b.floor ?? b.cap;
    if (hi == null && cum >= 0.9) hi = b.cap ?? b.floor;
    void before;
  }
  // When an open-ended tail holds most of the odds the ladder has drifted
  // away from the market (S&P near 6,940 with 98.5% in "7,224.99 or below"),
  // and a mean built from the tail's guessed midpoint is a made-up number.
  // Say "below X" / "above X" instead.
  let tail = null;
  for (const b of buckets) {
    if (b.prob < TAIL_HEAVY || (b.floor != null && b.cap != null)) continue;
    tail = b.floor == null ? { side: "below", level: b.cap, prob: b.prob, title: b.title } : { side: "above", level: b.floor, prob: b.prob, title: b.title };
  }
  return {
    impliedMean: tail ? null : round(mean, 1),
    tail,
    mostLikely: best ? { floor: best.floor, cap: best.cap, prob: round(best.p, 3), title: best.title } : null,
    band80: !tail && lo != null && hi != null ? [lo, hi] : null,
    overround: round(total, 3),
    buckets,
  };
}

// Threshold markets ("above X") sorted by level, with the median where the
// implied probability of being above crosses one half. `level` is the level
// in the contract's words; with a `step` each row also carries `at`, the point
// between two publishable numbers its price speaks for, and the median is read
// on those points.
export function thresholdLadder(markets, step = 0) {
  const rows = markets.filter((m) => m.prob != null && (m.floor != null || m.cap != null)).map((m) => {
    const level = m.floor ?? m.cap;
    // "greater": prob is P(x > level). "less": P(x < level) -> P(above) = 1 - p. "between": keep as a bucket.
    let above = null;
    const st = m.strikeType;
    if (st === "greater" || st === "greater_or_equal" || (st == null && m.floor != null && m.cap == null)) above = m.prob;
    else if (st === "less" || st === "less_or_equal" || (st == null && m.cap != null && m.floor == null)) above = 1 - m.prob;
    return { title: m.title, level, ...(step > 0 ? { at: splitLevel(level, st || (m.floor != null ? "greater" : "less"), step) } : {}), strikeType: m.strikeType, prob: m.prob, probAbove: above != null ? round(above, 4) : null, floor: m.floor, cap: m.cap, volume: m.volume };
  }).sort((a, b) => a.level - b.level);
  const ladder = rows.filter((r) => r.probAbove != null);
  const at = (r) => r.at ?? r.level;
  let median = null;
  for (let i = 1; i < ladder.length; i++) {
    const a = ladder[i - 1];
    const b = ladder[i];
    if (a.probAbove >= 0.5 && b.probAbove < 0.5) {
      const t = (a.probAbove - 0.5) / Math.max(1e-6, a.probAbove - b.probAbove);
      median = round(at(a) + t * (at(b) - at(a)), 3);
      break;
    }
  }
  if (median == null && ladder.length === 1) median = null;
  return { rows, median, levels: ladder.length };
}

export function buildKalshiSeries(def, events) {
  const list = (Array.isArray(events) ? events : []).map((ev) => {
    const scale = def.scale > 0 ? def.scale : 1;
    const markets = (Array.isArray(ev?.markets) ? ev.markets : []).map(compactMarket).filter((m) => m.ticker).slice(0, MAX_MARKETS)
      .map((m) => (scale === 1 ? m : { ...m, floor: m.floor != null ? round(m.floor / scale, 3) : null, cap: m.cap != null ? round(m.cap / scale, 3) : null }));
    const closeTimes = markets.map((m) => Date.parse(m.closeTime || "")).filter(Number.isFinite);
    return {
      eventTicker: ev?.event_ticker || null,
      title: String(ev?.title || "").trim() || null,
      subTitle: String(ev?.sub_title || "").trim() || null,
      closeTime: closeTimes.length ? new Date(Math.min(...closeTimes)).toISOString() : null,
      volume: markets.reduce((a, m) => a + (m.volume || 0), 0),
      openInterest: markets.reduce((a, m) => a + (m.openInterest || 0), 0),
      markets,
      ...(def.kind === "range" ? { distribution: rangeDistribution(markets) }
        : def.kind === "binary" ? { binary: markets[0]?.prob != null ? { prob: markets[0].prob, title: markets[0].title } : null }
          : { ladder: thresholdLadder(markets, def.step) }),
    };
  }).filter((ev) => ev.markets.length)
    .sort((a, b) => String(a.closeTime || "9").localeCompare(String(b.closeTime || "9")))
    .slice(0, def.maxEvents || 2);
  return list;
}

// A series may sit between releases this long (a monthly print's next event
// is usually listed within days of the last one settling); past that an empty
// answer reads as a failure again, so a renamed series cannot hide.
export const KALSHI_BETWEEN_MAX_DAYS = 40;

function lastCloseOf(series) {
  let best = Date.parse(series?.lastCloseTime || "");
  for (const ev of Array.isArray(series?.events) ? series.events : []) {
    const t = Date.parse(ev?.closeTime || "");
    if (Number.isFinite(t) && !(t <= best)) best = t;
  }
  return Number.isFinite(best) ? new Date(best).toISOString() : null;
}

export function betweenReleases(priorSeries, nowIso) {
  const last = Date.parse(lastCloseOf(priorSeries) || "");
  const now = Date.parse(nowIso);
  if (!Number.isFinite(last) || !Number.isFinite(now)) return false;
  return last <= now && now - last <= KALSHI_BETWEEN_MAX_DAYS * 86400000;
}

// A saved day is [date, value, volume]; one read on the step carries the step as
// a fourth item. A day without it was read at the contract's own level and moves
// up half a step, once. The mark sits on the day, not on the series, so a build
// that runs on older code in between cannot make a day move twice.
function historyOnStep(def, priorSeries) {
  const history = Array.isArray(priorSeries?.history) ? priorSeries.history.filter(Array.isArray) : [];
  if (!(def.step > 0)) return history;
  return history.map((row) => (row[3] > 0 ? row : [row[0], Number.isFinite(row[1]) ? round(row[1] + def.step / 2, 3) : row[1], row[2] ?? null, def.step]));
}

export async function fetchKalshi({ prior, nowIso = new Date().toISOString(), todayEt, fetchImpl = fetchJson, series = KALSHI_SERIES } = {}) {
  const base = prior && typeof prior === "object" ? prior : {};
  const out = {};
  const errors = [];
  let okCount = 0;
  for (const def of series) {
    const priorSeries = base.series?.[def.ticker] || null;
    try {
      const body = await fetchImpl(KALSHI_EVENTS_URL(def.ticker));
      const events = buildKalshiSeries(def, body?.events);
      if (!events.length) {
        // Between releases: the last event settled and Kalshi has not listed
        // the next one yet (KXU3 after the jobs report, 2026-12-04). The API
        // answered, so this is not a failure, and the settled event's odds
        // are not carried as if they were current.
        if (Array.isArray(body?.events) && betweenReleases(priorSeries, nowIso)) {
          out[def.ticker] = { ...def, ok: true, stale: false, between: true, lastCloseTime: lastCloseOf(priorSeries), fetchedAt: nowIso, headline: null, events: [], history: historyOnStep(def, priorSeries), note: "No open market: the last one settled and Kalshi has not listed the next release yet." };
          okCount++;
          continue;
        }
        throw new Error("no open events");
      }
      const lead = events[0];
      // A binary series headlines its furthest event (next year's recession
      // odds say more than this year's nearly settled one).
      const far = events[events.length - 1];
      const headline = def.kind === "range"
        ? { impliedMean: lead.distribution?.impliedMean ?? null, band80: lead.distribution?.band80 ?? null, mostLikely: lead.distribution?.mostLikely ?? null, tail: lead.distribution?.tail ?? null }
        : def.kind === "binary"
          ? { prob: far.binary?.prob ?? null, eventTicker: far.eventTicker, title: far.title }
          : { median: lead.ladder?.median ?? null, levels: lead.ladder?.levels ?? 0 };
      const histRow = [todayEt || nowIso.slice(0, 10), def.kind === "range" ? headline.impliedMean : def.kind === "binary" ? headline.prob : headline.median, (def.kind === "binary" ? far : lead).volume, ...(def.step > 0 ? [def.step] : [])];
      // No value (an S&P ladder whose odds sit in an open tail) keeps the
      // history as it was instead of logging a null day.
      const priorHistory = historyOnStep(def, priorSeries);
      const history = histRow[1] == null ? priorHistory : upsertDated(priorHistory, histRow, KALSHI_HISTORY_KEEP);
      out[def.ticker] = { ...def, ok: true, stale: false, fetchedAt: nowIso, headline, events, history };
      okCount++;
    } catch (err) {
      errors.push(`${def.ticker}: ${errorText(err)}`);
      out[def.ticker] = priorSeries ? { ...priorSeries, ok: false, stale: true, carriedForward: true, error: errorText(err) } : { ...def, ok: false, stale: true, error: errorText(err), events: [], history: [] };
    }
  }
  if (!okCount) return carried(base, errors[0] || "no series read", nowIso);
  return {
    ok: true, stale: false, carriedForward: false,
    error: errors.length ? `${errors.length} series failed: ${errors.join("; ")}` : null,
    fetchedAt: nowIso, fetchedDate: todayEt || null, asOf: nowIso,
    seriesOk: okCount, seriesTotal: series.length,
    series: out,
    note: "Prices on Kalshi's event contracts, read as implied probabilities (a 45-cent YES is a 45% market-implied chance). Thin markets carry wide bid/ask; volume is shown so a quiet market can be weighed accordingly.",
  };
}
