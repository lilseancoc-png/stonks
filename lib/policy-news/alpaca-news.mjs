// Alpaca news counts (2026-12-10): the engines' second stand-in for GDELT's
// news volume and tone, between GDELT and our own headline counts.
//
// GDELT refuses GitHub's runners, so since 2026-11-25 the news gate has read
// our own Yahoo / Google News headline counts (own-news.mjs), which are
// capped per bake. Alpaca's news feed (lib/alpaca/news.mjs) is complete for
// the covered stocks: every story, with the time it was published, and a
// backfill to 2026-04-29, so the six-day base exists from the first day.
// It is one source (fiscal.ai), so its counts are lower than GDELT's (median
// about 6 stories a week a stock, probe 2026-12-10).
//
// Stored in policy-news.json `alpaca`: { seen: { SYM: [[id, tSec, dir]] },
// spans: [[fromSec, toSec]] (the stretches the feed was read end to end),
// gate: bool }. Kept 8 days. The same numbers as GDELT and own-news:
//   vol24     stories in the last 24 hours
//   base      stories a day over the six days before
//   ratio     vol24 / base; none unless the whole seven days were read and
//             the base is at least one story a day (the GDELT / own rule)
//   tone24 / toneBase   the headlines' wording (headlineDirection, x2.5),
//             only on a spike (ratio 2+ and 5+ stories), as own-news reads it
// A day the feed was not read leaves the stock with no read, never a quiet
// day. `gate: false` (ALPACA_NEWS_GATE=0) keeps the counts and stops the
// engines from reading them. Pure, no network, no AI.
import { headlineDirection } from "../news-policy.mjs";
import { OWN_MIN_BASE_DAYS, OWN_SPIKE_RATIO, OWN_SPIKE_MIN, OWN_TONE_SCALE } from "./own-news.mjs";
import { newsSubjects } from "../alpaca/news.mjs";

export const ALPACA_COUNT_KEEP_DAYS = 8;
export const ALPACA_SPAN_MAX = 40;
// A read needs a fetch this recent (the feed is read every bake).
export const ALPACA_FRESH_HOURS = 30;
const DAY = 86400000;
const r2 = (v) => Math.round(v * 100) / 100 + 0;
const dirOf = (title) => { const d = headlineDirection(title); return d === "positive" ? 1 : d === "negative" ? -1 : 0; };

export function emptyAlpacaCounts() { return { seen: {}, spans: [], gate: true }; }

export function cleanAlpacaCounts(a) {
  const e = emptyAlpacaCounts();
  if (!a || typeof a !== "object") return e;
  return {
    seen: a.seen && typeof a.seen === "object" ? a.seen : {},
    spans: Array.isArray(a.spans) ? a.spans.filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && s[1] >= s[0]) : [],
    gate: a.gate !== false,
  };
}

// Merge [from, to] (seconds) into the spans; drop spans that ended before
// the keep window. Touching or overlapping spans join (60 s slack).
export function addSpan(spans, fromS, toS, nowS) {
  const cut = nowS - (ALPACA_COUNT_KEEP_DAYS + 2) * 86400;
  const list = [...(spans || []), [Math.floor(fromS), Math.floor(toS)]]
    .filter((s) => s[1] >= cut && s[1] >= s[0]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const s of list) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1] + 60) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out.slice(-ALPACA_SPAN_MAX);
}

// Is [fromS, toS] inside one span?
export function spanCovers(spans, fromS, toS) {
  return (spans || []).some((s) => s[0] <= fromS + 60 && s[1] >= toS - 60);
}

// Fold stored article rows ({ id, t, h, sym }) into the counts. `reads`:
// the [fromMs, toMs] stretches this bake read end to end.
export function foldAlpacaCounts(prior, rows, reads = [], { nowMs = Date.now(), symbols = null, gate = true } = {}) {
  const c = cleanAlpacaCounts(prior);
  const nowS = Math.floor(nowMs / 1000);
  const cutS = nowS - ALPACA_COUNT_KEEP_DAYS * 86400;
  const want = symbols ? new Set(symbols) : null;
  const maps = {};
  for (const [sym, list] of Object.entries(c.seen)) {
    if (want && !want.has(sym)) continue;
    const m = new Map();
    for (const e of Array.isArray(list) ? list : []) if (Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) && e[1] >= cutS) m.set(e[0], e);
    maps[sym] = m;
  }
  for (const a of rows || []) {
    const t = Math.floor(Date.parse(a?.t || "") / 1000);
    if (!Number.isFinite(t) || t < cutS || t > nowS + 3600 || !Number.isFinite(a.id)) continue;
    // A firm tagged only as the analyst, holder or adviser on another
    // company's story is not counted as news on the firm (newsSubjects).
    for (const sym of newsSubjects(a)) {
      if (want && !want.has(sym)) continue;
      const m = maps[sym] || (maps[sym] = new Map());
      m.set(a.id, [a.id, t, dirOf(a.h)]);
    }
  }
  const seen = {};
  for (const [sym, m] of Object.entries(maps)) if (m.size) seen[sym] = [...m.values()].sort((x, y) => x[1] - y[1]);
  let spans = c.spans;
  for (const [f, t] of reads || []) if (Number.isFinite(f) && Number.isFinite(t) && t >= f) spans = addSpan(spans, f / 1000, t / 1000, nowS);
  if (!(reads || []).length) spans = addSpan(spans, 0, 0, nowS); // prune only
  return { seen, spans, gate: gate !== false };
}

// The newest moment the feed was read up to (ms), or null.
export function alpacaReadThrough(counts) {
  const c = cleanAlpacaCounts(counts);
  const ends = c.spans.map((s) => s[1]);
  return ends.length ? Math.max(...ends) * 1000 : null;
}

// The GDELT-shaped read for one stock at nowMs. ratio null = no read.
export function alpacaNewsRead(counts, sym, nowMs = Date.now()) {
  const c = cleanAlpacaCounts(counts);
  const through = alpacaReadThrough(c);
  const fresh = through != null && nowMs - through <= ALPACA_FRESH_HOURS * 3600000;
  // The window ends at the last read (a bake reads before it uses the counts).
  const end = fresh ? Math.min(nowMs, through) : nowMs;
  const cut = end - DAY, start = cut - 6 * DAY;
  const whole = fresh && spanCovers(c.spans, start / 1000, end / 1000);
  let vol24 = 0, prior = 0, d24 = 0, dBase = 0;
  for (const e of Array.isArray(c.seen[sym]) ? c.seen[sym] : []) {
    const ms = e[1] * 1000, dir = Number(e[2]) || 0;
    if (ms >= cut && ms <= end) { vol24 += 1; d24 += dir; }
    else if (ms >= start && ms < cut) { prior += 1; dBase += dir; }
  }
  const baseDays = whole ? 6 : 0;
  const base = baseDays ? prior / baseDays : 0;
  const ratio = baseDays >= OWN_MIN_BASE_DAYS && base >= 1 ? r2(vol24 / base) : null;
  const row = { vol24, base: r2(base), ratio, baseDays, src: "alpaca" };
  if (ratio != null && ratio >= OWN_SPIKE_RATIO && vol24 >= OWN_SPIKE_MIN) {
    row.tone24 = r2((d24 / vol24) * OWN_TONE_SCALE);
    row.toneBase = r2((prior ? dBase / prior : 0) * OWN_TONE_SCALE);
  }
  return row;
}

// How many stocks have a read. ready: the seven days are covered and fresh.
export function alpacaNewsCoverage(counts, symbols = [], nowMs = Date.now()) {
  const c = cleanAlpacaCounts(counts);
  let withRatio = 0, ready = false, names = 0;
  for (const s of symbols) {
    const r = alpacaNewsRead(c, s, nowMs);
    if (r.baseDays >= OWN_MIN_BASE_DAYS) ready = true;
    if (r.ratio != null) withRatio += 1;
    if (Array.isArray(c.seen[s]) && c.seen[s].length) names += 1;
  }
  const through = alpacaReadThrough(c);
  return { ready, gate: c.gate, names, withRatio, of: symbols.length, readThrough: through ? new Date(through).toISOString() : null };
}
