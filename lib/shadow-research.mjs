// Shadow-signal research: measures every logged-not-scored candidate input
// (lib/shadow-signals.mjs) in the bake, so the Owner Lab Evidence tab shows
// the table every day without a hand-run script. (The hand-run
// scripts/diagnose-grade-ic.mjs prints an older version on raw returns.)
//
// Three reads per key:
//   1. Universe rank IC: on each grades-daily row that carries a shadow block,
//      the Spearman rank correlation between the key's value and each name's
//      adjusted move over the next 5 and 10 sessions: the stock's return
//      (own bars, close to close) less its own beta x SPY's, less its sector
//      peers' average. It is the move the grade research scores the grade on
//      (lib/ic-bar.mjs; raw returns until 2026-12-22, which paid a key for
//      picking high-beta names in a rising market). Days need
//      RESEARCH_MIN_NAMES names with both. The read is the mean over every
//      day; the t-statistic uses non-overlapping days only.
//   2. After the grade: the partial rank correlation of the key with the
//      same move once the grade total is held fixed, so a key that only
//      repeats what the grade already knows reads near zero.
//   3. On real trades: the decided Top Picks trades that froze the key in
//      their entry snapshot (lib/trade-snapshot.mjs), the value signed to the
//      trade's side (a put flips it), against the option P&L.
// The pass bar agreed on 2026-11-09 (docs/top-picks.md, "Crowd signals"):
// 40+ shadow days and 30+ decided trades, 10-day rank IC of 0.03 or more with
// the same sign in both halves of the sample, and a partial IC after the
// grade of the same sign at 0.02 or more. Since 2026-12-22 it also needs a
// t value of 2.5 or more either way on the non-overlapping days, and to
// survive a 10% false-discovery check over every key measured (in a
// simulation the old bar passed about four in ten keys that were pure
// noise). A key that clears it is a candidate for promotion, decided by the
// owners; nothing here promotes.
//
// The market-wide gauges (shadow block `mkt`) get one time-series read each:
// the rank correlation between the gauge on a day and SPY's forward 10-session
// return over non-overlapping days. Reported with its count; no pass bar,
// because 130 days of daily rows cannot judge a slow positioning gauge.
//
// Pure, no network, no AI, no writes. Owner-only output (grade-research.json
// and evidence-board.json).

import { spearman, forwardReturn, indexOnOrBefore, nonOverlappingDates, prepareSeries, RESEARCH_MIN_NAMES } from "./grade-research.mjs";
import { IC_BAR, adjustedMoveSource, bhQ, pOfT, provenIc, tOfRho } from "./ic-bar.mjs";
import { SIZE_KEYS, SIZE_HORIZON, moveSizeRead } from "./shadow-move-size.mjs";
import { OS_KEYS, OS_WANT, fundCheck } from "./option-stock-volume.mjs";
import { SHADOW_LABELS, SHADOW_MARKET_LABELS, SHADOW_CROWD_KEYS, SHADOW_DISTRESS_KEYS, SHADOW_ODDS_KEYS, SHADOW_FLOW_KEYS, SHADOW_WEBULL_KEYS, SHADOW_POLICY_KEYS } from "./shadow-signals.mjs";

export const SHADOW_RESEARCH_VERSION = 2;
export const SHADOW_HORIZONS = Object.freeze([5, 10]);
// Gauges logged as a fake 0 before their feed was fixed: values in a shadow
// block older than the fixing version are ignored (the leveraged-ETF flow
// totals summed nothing to $0 while Yahoo sent no share counts, versions 3-4;
// the net-asset fallback ships with version 5).
export const GAUGE_VALID_FROM_VERSION = Object.freeze({ levBull5: 5, levBear5: 5 });
export const gaugeValue = (d, g) => (GAUGE_VALID_FROM_VERSION[g] && !(Number(d.shadow?.v) >= GAUGE_VALID_FROM_VERSION[g]) ? null : num(d.shadow?.mkt?.[g]));

export const SHADOW_PASS = Object.freeze({ days: 40, trades: 30, ic: 0.03, partial: 0.02, horizon: 10, t: IC_BAR.t, fdr: IC_BAR.fdr });

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
const r4 = (v) => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function tStat(xs) {
  if (xs.length < 3) return null;
  const m = mean(xs);
  const v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return v > 0 ? m / Math.sqrt(v / xs.length) : null;
}
const sign = (v) => (v == null ? 0 : v > 0 ? 1 : v < 0 ? -1 : 0);

// Partial Spearman of x with y, holding z fixed: the rank correlations of the
// three pairs, combined the usual way. null when either control correlation
// is (nearly) perfect.
export function partialSpearman(rows) {
  const rxy = spearman(rows.map((r) => [r.x, r.y]));
  const rxz = spearman(rows.map((r) => [r.x, r.z]));
  const ryz = spearman(rows.map((r) => [r.y, r.z]));
  if (rxy == null || rxz == null || ryz == null) return null;
  const den = (1 - rxz * rxz) * (1 - ryz * ryz);
  if (!(den > 1e-9)) return null;
  return (rxy - rxz * ryz) / Math.sqrt(den);
}

function prepared(series) {
  const out = {};
  for (const [symbol, raw] of Object.entries(series || {})) {
    const next = raw?.dates && raw?.closes && raw?.index ? raw : prepareSeries(raw);
    if (next?.dates?.length >= 2) out[symbol] = next;
  }
  return out;
}

// Rows with a shadow block, oldest first, one per date.
export function shadowDays(days) {
  const seen = new Set();
  return [...(days || [])]
    .filter((d) => d?.date && d.shadow && Array.isArray(d.shadow.keys) && d.shadow.rows && typeof d.shadow.rows === "object")
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .filter((d) => (seen.has(d.date) ? false : (seen.add(d.date), true)))
    .map((d) => ({ date: String(d.date).slice(0, 10), totals: d.totals || {}, shadow: d.shadow }));
}

// Every name a day logged or graded: the day's peer group for the adjusted
// move, the same names the grade research uses.
const namesOf = (day) => [...new Set([...Object.keys(day.totals || {}), ...Object.keys(day.shadow.rows)])];

// `moves` is the adjusted-move source, or null when there is no SPY series:
// the raw return is then the only read there is, and the report says so.
function dayStat(day, key, series, horizon, moves = null) {
  const ki = day.shadow.keys.indexOf(key);
  if (ki < 0) return null;
  const rows = [];
  const adjusted = moves ? moves.at(day.date, horizon, namesOf(day)) : null;
  for (const [sym, vals] of Object.entries(day.shadow.rows)) {
    const x = Array.isArray(vals) ? num(vals[ki]) : null;
    const g = num(day.totals?.[sym]);
    const stock = series[sym];
    if (x == null || !stock) continue;
    const y = adjusted ? adjusted.get(sym)?.residual ?? null : forwardReturn(stock, day.date, horizon, 0)?.ret ?? null;
    if (y == null) continue;
    rows.push({ x, y, z: g });
  }
  if (rows.length < RESEARCH_MIN_NAMES) return null;
  const distinct = new Set(rows.map((r) => r.x)).size;
  if (distinct < 3) return null; // a constant (or near-constant) key has no rank
  const ic = spearman(rows.map((r) => [r.x, r.y]));
  const withGrade = rows.filter((r) => r.z != null);
  const partial = withGrade.length >= RESEARCH_MIN_NAMES ? partialSpearman(withGrade) : null;
  return ic == null ? null : { date: day.date, n: rows.length, ic, partial };
}

// One key at one horizon. Every shadow day gives one cross-sectional IC; the
// mean over all days is the read (overlapping windows do not bias a mean of
// cross-sectional correlations), the halves split those days in date order,
// and the t-statistic comes from the non-overlapping days only, since the
// overlapping ICs share sessions and would overstate it.
function summarize(stats, nonOverlapSet) {
  const all = stats.slice();
  const ics = all.map((s) => s.ic);
  const partials = all.map((s) => s.partial).filter((v) => v != null);
  const half = Math.floor(all.length / 2);
  const h1 = all.slice(0, half).map((s) => s.ic), h2 = all.slice(half).map((s) => s.ic);
  const no = all.filter((s) => nonOverlapSet.has(s.date));
  const noIcs = no.map((s) => s.ic);
  const noPartials = no.map((s) => s.partial).filter((v) => v != null);
  const t = tStat(noIcs);
  return {
    days: all.length,
    ic: r4(mean(ics)),
    t: r3(t),
    p: r4(pOfT(t, noIcs.length)),
    positiveShare: ics.length ? r3(ics.filter((v) => v > 0).length / ics.length) : null,
    half1: h1.length ? r4(mean(h1)) : null,
    half2: h2.length ? r4(mean(h2)) : null,
    partial: partials.length ? r4(mean(partials)) : null,
    partialT: r3(tStat(noPartials)),
    names: all.length ? Math.round(mean(all.map((s) => s.n))) : 0,
    nonOverlap: { days: no.length, ic: r4(mean(noIcs)) },
  };
}

// Decided Top Picks trades whose entry snapshot froze the key: the value
// signed to the trade side against the option P&L (%), as a rank correlation.
export function tradeRead(closed, key) {
  const pairs = [];
  for (const t of Array.isArray(closed) ? closed : []) {
    if (!t || t.outcome === "void" || t.counted === false) continue;
    if (t.outcome !== "win" && t.outcome !== "loss") continue;
    const v = num(t.entrySnapshot?.shadow?.[key]);
    const pnl = num(t.optionPnlPct);
    if (v == null || pnl == null || (t.side !== "call" && t.side !== "put")) continue;
    pairs.push([t.side === "put" ? -v : v, pnl]);
  }
  const ic = pairs.length >= 3 ? spearman(pairs) : null;
  return { n: pairs.length, ic: r4(ic), t: r3(tOfRho(ic, pairs.length)) };
}

// The same read on decided earnings event plays only (record eventPlay.kind
// "earnings", lib/event-play.mjs): earnings is where crowding should matter
// most, so each key also shows the side-signed mean among winners and
// losers. Reported with its count; no pass bar (event plays are rare).
export function eventTradeRead(closed, key) {
  const pairs = [], wins = [], losses = [];
  for (const t of Array.isArray(closed) ? closed : []) {
    if (!t || t.outcome === "void" || t.counted === false || t.eventPlay?.kind !== "earnings") continue;
    if (t.outcome !== "win" && t.outcome !== "loss") continue;
    const v = num(t.entrySnapshot?.shadow?.[key]);
    const pnl = num(t.optionPnlPct);
    if (v == null || (t.side !== "call" && t.side !== "put")) continue;
    const signed = t.side === "put" ? -v : v;
    (t.outcome === "win" ? wins : losses).push(signed);
    if (pnl != null) pairs.push([signed, pnl]);
  }
  const ic = pairs.length >= 3 ? spearman(pairs) : null;
  return { n: wins.length + losses.length, ic: r4(ic), t: r3(tOfRho(ic, pairs.length)), winMean: r3(mean(wins)), lossMean: r3(mean(losses)) };
}

// Event read (2026-12-04): a sparse key (a buyout rumor, a fresh 13D, a
// pledge, a flow flag) fires on a few names a day, so the daily rank read
// above never gets RESEARCH_MIN_NAMES names with 3 distinct values and the
// key stayed "collecting" forever. Here every name-day where the key is set
// and not 0 is one event: its adjusted move over the horizon (its return
// minus SPY's on a day with too few names for a peer group), signed by the
// key's sign (a negative value bets down). One event per name
// per horizon window (no overlapping windows of one name). Reported with its
// count, the mean signed excess return, the share that went the key's way and
// a t-statistic; the same 40-day / 30-trade pass bar still decides promotion.
export const EVENT_MIN = 30;
export function eventRead(rows, key, series, spySeries, horizon = SHADOW_PASS.horizon, moves = null) {
  const lastExit = new Map();
  const signed = [], up = [], down = [];
  for (const d of rows) {
    const ki = d.shadow.keys.indexOf(key);
    if (ki < 0) continue;
    const adjusted = moves ? moves.at(d.date, horizon, namesOf(d)) : null;
    for (const [sym, vals] of Object.entries(d.shadow.rows)) {
      const x = Array.isArray(vals) ? num(vals[ki]) : null;
      if (x == null || x === 0) continue;
      const stock = series[sym];
      if (!stock) continue;
      const base = indexOnOrBefore(stock, d.date);
      if (base == null || (lastExit.has(sym) && base < lastExit.get(sym))) continue;
      const fwd = forwardReturn(stock, d.date, horizon, 0);
      const mkt = spySeries ? forwardReturn(spySeries, d.date, horizon, 0) : null;
      if (!fwd || (spySeries && !mkt)) continue;
      const excess = adjusted?.size ? adjusted.get(sym)?.residual ?? null : fwd.ret - (mkt ? mkt.ret : 0);
      if (excess == null) continue;
      lastExit.set(sym, fwd.exit);
      signed.push(Math.sign(x) * excess);
      (x > 0 ? up : down).push(excess);
    }
  }
  return {
    horizon, n: signed.length, up: up.length, down: down.length,
    signedMean: r3(mean(signed)), hit: signed.length ? r3(signed.filter((v) => v > 0).length / signed.length) : null,
    t: r3(tStat(signed)), upMean: r3(mean(up)), downMean: r3(mean(down)),
    enough: signed.length >= EVENT_MIN,
  };
}

// pass / fail / inconclusive once there is enough to read. A key that is big
// enough and stable but not yet proven (t or the false-discovery check) is
// inconclusive, not failed: more days can still settle it.
// want: the sign an idea named before it was logged (-1: low is bullish). A
// key that works the other way round fails it instead of clearing the bar.
export function keyStatus(read, trades, pass = SHADOW_PASS, want = null) {
  const h = read?.[String(pass.horizon)] || null;
  if (!h || h.days < pass.days || !trades || trades.n < pass.trades) return "collecting";
  if (h.ic == null) return "inconclusive";
  const s = sign(h.ic);
  const stable = sign(h.half1) === s && sign(h.half2) === s;
  const partialOk = h.partial != null && sign(h.partial) === s && Math.abs(h.partial) >= pass.partial;
  if (Math.abs(h.ic) < pass.ic || !stable || (want && s !== want)) return "fail";
  if (partialOk && provenIc(h, pass)) return "pass";
  return "inconclusive";
}

export function buildShadowResearch({ days = [], series = {}, closed = [], sectors = null, spy = "SPY", horizons = SHADOW_HORIZONS, pass = SHADOW_PASS } = {}) {
  const ser = prepared(series);
  const spySeries = ser[spy] || null;
  const moves = adjustedMoveSource({ series: ser, sectors, spy });
  const rows = shadowDays(days);
  const keys = [...new Set(rows.flatMap((d) => d.shadow.keys))];
  const out = [];
  for (const key of keys) {
    const read = {};
    for (const h of horizons) {
      const stats = rows.map((d) => dayStat(d, key, ser, h, moves)).filter(Boolean);
      const dates = stats.map((s) => s.date);
      const nonOverlap = new Set(nonOverlappingDates(dates, spySeries, h));
      read[String(h)] = summarize(stats, nonOverlap);
    }
    const trades = tradeRead(closed, key);
    const eventTrades = eventTradeRead(closed, key);
    const daysWith = rows.filter((d) => {
      const ki = d.shadow.keys.indexOf(key);
      return ki >= 0 && Object.values(d.shadow.rows).some((v) => Array.isArray(v) && v[ki] != null);
    }).length;
    // The event read bets up on every value over 0. Option-to-stock volume is
    // always over 0 and low is its bullish side, so it has no event read.
    const want = OS_KEYS.includes(key) ? OS_WANT : null;
    const events = want ? null : eventRead(rows, key, ser, spySeries, pass.horizon, moves);
    // Sparse: the daily rank read found under half as many days as the key
    // was logged, so the event read is the one to look at.
    const sparse = (read[String(pass.horizon)]?.days || 0) < Math.max(1, Math.floor(daysWith / 2));
    out.push({
      key, label: SHADOW_LABELS[key] || key, events, sparse, crowd: SHADOW_CROWD_KEYS.includes(key), distress: SHADOW_DISTRESS_KEYS.includes(key), odds: SHADOW_ODDS_KEYS.includes(key), flow: SHADOW_FLOW_KEYS.includes(key), webull: SHADOW_WEBULL_KEYS.includes(key), policy: SHADOW_POLICY_KEYS.includes(key),
      daysLogged: daysWith, read, trades, eventTrades, ...(want ? { want } : {}), status: "collecting",
    });
    // A size key (dealer gamma, 2026-12-22) says how far a stock moves, not
    // which way: it is judged on that (lib/shadow-move-size.mjs) and never
    // passes or fails the direction bar. Its direction columns stay as they
    // are, for information.
    if (SIZE_KEYS[key]) {
      out[out.length - 1].size = moveSizeRead(rows, key, {
        series: ser, movesOn: (d) => moves?.at(d.date, SIZE_HORIZON, namesOf(d)),
        isFund: fundCheck(sectors), nonOverlap: (dates) => nonOverlappingDates(dates, spySeries, SIZE_HORIZON), partialOf: partialSpearman,
      });
    }
  }
  // The false-discovery check runs over every key with enough days to be
  // judged, whatever it reads, and only then does a key get its status. A size
  // key is not judged on direction, so it is not one of the tries.
  const judged = out.filter((k) => !SIZE_KEYS[k.key]).map((k) => k.read[String(pass.horizon)]).filter((r) => r && r.days >= pass.days && r.p != null);
  bhQ(judged.map((r) => r.p)).forEach((q, i) => { judged[i].q = r4(q); });
  for (const k of out) k.status = SIZE_KEYS[k.key] ? `size-${k.size?.status || "collecting"}` : keyStatus(k.read, k.trades, pass, k.want);
  // Market gauges vs SPY's forward 10-session return, non-overlapping days.
  const gauges = [];
  const gaugeKeys = [...new Set(rows.flatMap((d) => Object.keys(d.shadow.mkt || {})))];
  if (spySeries) {
    const dates = rows.filter((d) => d.shadow.mkt).map((d) => d.date);
    const nonOverlap = new Set(nonOverlappingDates(dates, spySeries, pass.horizon));
    for (const g of gaugeKeys) {
      const pairs = [];
      for (const d of rows) {
        if (!nonOverlap.has(d.date)) continue;
        const v = gaugeValue(d, g);
        const fwd = forwardReturn(spySeries, d.date, pass.horizon, 0);
        if (v == null || !fwd) continue;
        pairs.push([v, fwd.ret]);
      }
      const latest = [...rows].reverse().find((d) => gaugeValue(d, g) != null);
      const rho = pairs.length >= 8 ? spearman(pairs) : null;
      gauges.push({ key: g, label: SHADOW_MARKET_LABELS[g] || g, n: pairs.length, rho: r4(rho), t: r3(tOfRho(rho, pairs.length)), latest: latest ? gaugeValue(latest, g) : null, latestDate: latest?.date || null });
    }
  }
  const decidedTrades = (Array.isArray(closed) ? closed : []).filter((t) => t && (t.outcome === "win" || t.outcome === "loss") && t.counted !== false && t.entrySnapshot?.shadow).length;
  return {
    v: SHADOW_RESEARCH_VERSION,
    days: rows.length,
    first: rows[0]?.date || null,
    last: rows[rows.length - 1]?.date || null,
    decidedTrades,
    pass: { ...pass },
    move: moves ? "adjusted" : "raw",
    judged: judged.length,
    horizons: [...horizons],
    keys: out,
    gauges,
    counts: {
      pass: out.filter((k) => k.status === "pass").length,
      fail: out.filter((k) => k.status === "fail").length,
      inconclusive: out.filter((k) => k.status === "inconclusive").length,
      collecting: out.filter((k) => k.status === "collecting").length,
    },
    note: "Rank correlations of each logged candidate with the move left after beta and sector are taken out, on the whole universe, alone and with the grade held fixed, plus the same key on decided trades. Measurement only: nothing here scores, gates or promotes.",
  };
}
