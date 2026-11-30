// Our own news counts (2026-11-30, audit fix): a stand-in for GDELT's news
// volume and tone when GDELT has no fresh read for a stock. GDELT refuses
// most requests from GitHub's shared runners (HTTP 429), so from 2026-11-25
// it read 0 of 66 stocks and the engines' news gate saw nothing.
//
// Every bake already fetches each covered stock's newest headlines (Yahoo and
// Google News RSS, lib news rows in scripts/build.mjs). This module keeps
// every story it has seen for eight days, one entry per story (the
// normalized title as the key, the earliest publish time), and reads the
// same numbers GDELT gives:
//
//   vol24     stories published in the last 24 hours
//   base      stories a day over the six 24-hour spans before, counting only
//             spans in which (or at whose end) a bake ran, so a weekend or a
//             missed day is left out, not read as a quiet day
//   baseDays  how many of those six spans had a bake
//   ratio     vol24 / base; none with fewer than OWN_MIN_BASE_DAYS spans or a
//             base under one story a day (the same rule as GDELT)
//   tone24 / toneBase
//             the headlines' wording (lib/news-policy.mjs headlineDirection:
//             +1 positive, -1 negative, 0 mixed or unclear), averaged and
//             multiplied by OWN_TONE_SCALE, read only on a spike (ratio 2+
//             and OWN_SPIKE_MIN stories). A change of one point is a 0.4
//             swing in the net share of positive over negative headlines,
//             which is what the news gate's one-point tone bar asks of GDELT.
//
// The bake only fetches the newest headlines per stock, so a busy stock's
// count is capped per bake; the cap is the same every day, so the ratio
// still compares like with like. The counts start when this ships and give
// a ratio from about the fifth trading day.
//
// Used only where GDELT has no read from today or yesterday for that stock,
// and only for the engines (policyNewsShadow with { fallback: true }); the
// shadow log keeps GDELT's numbers alone so its research stays one source.
// Pure, no network, no AI.
import { headlineDirection } from "../news-policy.mjs";
import { normalizeNewsTitle } from "../news-feed.mjs";

export const OWN_KEEP_DAYS = 8;
export const OWN_MIN_BASE_DAYS = 4;
export const OWN_SPIKE_RATIO = 2;
export const OWN_SPIKE_MIN = 5;
export const OWN_TONE_SCALE = 2.5;
export const OWN_RUNS_KEEP = 80;

const DAY = 86400000;
const r2 = (v) => Math.round(v * 100) / 100 + 0;

// A short, stable key for a story title (FNV-1a, base 36).
export function storyKey(title) {
  const s = normalizeNewsTitle(title);
  if (!s) return null;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

const dirOf = (title) => { const d = headlineDirection(title); return d === "positive" ? 1 : d === "negative" ? -1 : 0; };

export function emptyOwnNews() { return { runs: [], seen: {} }; }

export function cleanOwnNews(o) {
  const e = emptyOwnNews();
  if (!o || typeof o !== "object") return e;
  return {
    runs: Array.isArray(o.runs) ? o.runs.filter((t) => Number.isFinite(t)) : [],
    seen: o.seen && typeof o.seen === "object" ? o.seen : {},
  };
}

// Fold this bake's headline rows ({ symbol, title, publishedAt }) into the
// kept stories. Stories older than OWN_KEEP_DAYS leave; a story seen again
// keeps its earliest time. A row with no usable publish time is dated now.
export function foldOwnNews(prior, rows, { nowMs = Date.now(), symbols = null } = {}) {
  const o = cleanOwnNews(prior);
  const nowS = Math.floor(nowMs / 1000);
  const cutS = nowS - OWN_KEEP_DAYS * 86400;
  const want = symbols ? new Set(symbols) : null;
  const maps = {};
  for (const [sym, list] of Object.entries(o.seen)) {
    if (want && !want.has(sym)) continue;
    const m = new Map();
    for (const e of Array.isArray(list) ? list : []) if (Array.isArray(e) && e[0] && Number.isFinite(e[1]) && e[1] >= cutS) m.set(e[0], e);
    maps[sym] = m;
  }
  for (const r of rows || []) {
    const sym = String(r?.symbol || "").toUpperCase();
    if (!sym || (want && !want.has(sym))) continue;
    const k = storyKey(r.title);
    if (!k) continue;
    const pub = Date.parse(r.publishedAt || "");
    let t = Number.isFinite(pub) && pub <= nowMs + 3600000 ? Math.floor(pub / 1000) : nowS;
    if (t > nowS) t = nowS;
    if (t < cutS) continue;
    const m = maps[sym] || (maps[sym] = new Map());
    const old = m.get(k);
    if (!old || t < old[1]) m.set(k, [k, t, dirOf(r.title)]);
  }
  const seen = {};
  for (const [sym, m] of Object.entries(maps)) if (m.size) seen[sym] = [...m.values()].sort((a, b) => a[1] - b[1]);
  const runs = [...o.runs.filter((t) => t >= cutS && t < nowS), nowS].slice(-OWN_RUNS_KEEP);
  return { runs, seen };
}

// The GDELT-shaped read for one stock at nowMs.
export function ownNewsRead(own, sym, nowMs = Date.now()) {
  const o = cleanOwnNews(own);
  const end = nowMs, cut = end - DAY, start = cut - 6 * DAY;
  const covered = new Set();
  for (const t of o.runs) {
    const ms = t * 1000;
    // A bake sees stories published before it, so a span counts when a bake
    // ran inside it or right at its end: (start, cut].
    if (ms > start && ms <= cut) covered.add(Math.min(5, Math.floor((cut - ms) / DAY)));
  }
  let vol24 = 0, prior = 0, d24 = 0, dBase = 0;
  for (const e of Array.isArray(o.seen[sym]) ? o.seen[sym] : []) {
    const ms = e[1] * 1000, dir = Number(e[2]) || 0;
    if (ms >= cut && ms <= end) { vol24 += 1; d24 += dir; }
    else if (ms >= start && ms < cut && covered.has(Math.floor((cut - 1 - ms) / DAY))) { prior += 1; dBase += dir; }
  }
  const baseDays = covered.size;
  const base = baseDays ? prior / baseDays : 0;
  const ratio = baseDays >= OWN_MIN_BASE_DAYS && base >= 1 ? r2(vol24 / base) : null;
  const row = { vol24, base: r2(base), ratio, baseDays, src: "own" };
  if (ratio != null && ratio >= OWN_SPIKE_RATIO && vol24 >= OWN_SPIKE_MIN) {
    row.tone24 = r2((d24 / vol24) * OWN_TONE_SCALE);
    row.toneBase = r2((prior ? dBase / prior : 0) * OWN_TONE_SCALE);
  }
  return row;
}

// How many stocks have enough bakes behind them for a read, and how many of
// those have a ratio. `ready` is false until OWN_MIN_BASE_DAYS spans had a bake.
export function ownNewsCoverage(own, symbols = [], nowMs = Date.now()) {
  let withRatio = 0, baseDays = 0;
  for (const s of symbols) {
    const r = ownNewsRead(own, s, nowMs);
    baseDays = Math.max(baseDays, r.baseDays);
    if (r.ratio != null) withRatio += 1;
  }
  const ready = baseDays >= OWN_MIN_BASE_DAYS;
  return { ready, baseDays, fresh: ready ? symbols.length : 0, withRatio, of: symbols.length };
}
