// Was the news read right? (2026-12-22, owner: item 3 of the news assessment
// review.) Measurement only: no grade, gate, exit or pick reads this file.
//
// The event log (lib/news-events.mjs) already asks whether a kind of news
// moves a stock over the NEXT ten sessions. Nothing asked the simpler thing
// first: when the read called a story good or bad, did the market agree at
// the time? Two questions, from stored rows and daily closes, no AI:
//
//   1. Agreement. For each new event with a direction, the stock's move over
//      the first two sessions that could react to it (one session beside it),
//      with the market (beta x SPY) and the sector taken out: the same rows
//      the grade IC and the event log use (residualMovesOn). Right = the move
//      has the sign of the surprise. Compared with chance, which is the share
//      of ALL covered stocks that moved that way over the same two sessions.
//      Split by event type, source, confidence, impact, size, and whether the
//      read had the story's text or only its headline.
//   2. Big moves. Each covered stock's session with a move after the market
//      and sector of 4%+ and 2.5+ of its own daily moves: did the read have a
//      story for it, on the right side, rated above low? What it skipped,
//      underrated or got backwards is kept, with the headlines of that day,
//      as the list of candidates for the label answer key
//      (research/events/label-answer-key.json; a person adds them).
//
// One outcome counts once: several stories on one stock in one reaction
// window are scored as the strongest of them, in every split.
//
// Hindsight: the read is shown each headline's move since it came out, so a
// read made after the reaction can lean on the answer. `blind` is the share
// read before the first reaction session opened; that is the honest number.
//
// It rides news-events.json (`readScore`, Owner-only). Off with the event log
// (NEWS_EVENT_LOG=0) or by itself with NEWS_READ_SCORE=0.

import { normalizeNewsTitle } from "./news-feed.mjs";
import { baseDateOf, moveBaseDateOf, reportsMove, NEWS_EVENT_TYPES, NEWS_EVENT_LABELS } from "./news-events.mjs";
import { residualMovesOn, indexOnOrBefore } from "./grade-research.mjs";

export const NEWS_READ_SCORE_VERSION = 1;
export const READ_SCORE = Object.freeze({
  need: 60,          // independent outcomes before the overall verdict
  needSplit: 30,     // and before any split says more than "collecting"
  clearVols: 1,      // a "clear" reaction: at least one normal daily move
  bigPct: 4, bigVols: 2.5, sessions: 10, keep: 200, headlines: 5,
});
export function newsReadScoreEnabled(env = process.env) { return !/^(?:0|false|off)$/i.test(String(env?.NEWS_READ_SCORE ?? "1").trim()); }

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (v) => (fin(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (fin(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (fin(v) ? Math.round(v * 1000) / 1000 : null);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const CONF = { high: 3, medium: 2, low: 1 };

// Stamp each fresh event with whether the read had the story's text (an
// article body or a filing's own words; a call always comes with its lines)
// or only a headline. Read where the events are made, before they are logged.
export function markEventText(events, { headlines = [], filings = [] } = {}) {
  const withText = new Set([...headlines.filter((h) => h?.body), ...filings.filter((f) => f?.text)].map((x) => normalizeNewsTitle(x.title)));
  return (events || []).map((e) => (e?.src ? { ...e, src: { ...e.src, text: e.src.kind === "call" || withText.has(normalizeNewsTitle(e.title)) } } : e));
}

// --- the reaction -------------------------------------------------------------

const ET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function etOf(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return null;
  const p = Object.fromEntries(ET.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
}

// The normal daily move (%, 20 sessions) up to and including `date`.
export function dailyVolOn(s, date, n = 20) {
  const end = indexOnOrBefore(s, date);
  if (end == null || end < 6) return null;
  const rets = [];
  for (let i = end; i > 0 && rets.length < n; i--) rets.push((s.closes[i] / s.closes[i - 1] - 1) * 100);
  const m = mean(rets);
  const v = rets.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, rets.length - 1);
  return v > 0 ? Math.sqrt(v) : null;
}

// The last session's date the story could NOT have moved: the close its
// reaction is measured from. A title that reports a move is read from before
// that move (the same rule as eventMoveSince). `sessionOf(sym, date)` ->
// "AM" | "PM" | null corrects a call logged at midday whose report came out
// after that day's close.
export function reactionBase(row, series, { sessionOf = null } = {}) {
  const spy = series?.SPY, s = series?.[row?.sym];
  if (!spy?.dates?.length || !s) return null;
  let iso = row.src?.kind === "headline" && reportsMove(row.title)
    ? moveBaseDateOf(row.at, s.dates.map((t) => ({ t })))
    : baseDateOf(row.at);
  if (row.src?.kind === "call" && /T12:00:00(?:\.000)?Z$/.test(String(row.at || "")) && sessionOf?.(row.sym, String(row.at).slice(0, 10)) === "PM") iso = String(row.at).slice(0, 10);
  const i = iso ? indexOnOrBefore(spy, iso) : null;
  return i == null ? null : { base: spy.dates[i], next: spy.dates[i + 1] || null };
}

// One cross-section per base date and window, shared by every row of it, with
// the share of all stocks that rose after the market and sector (chance).
function crossSections(series, sectors) {
  const cache = new Map();
  return (base, h) => {
    const k = `${base}|${h}`;
    if (!cache.has(k)) {
      const map = residualMovesOn(base, series, series.SPY || null, sectors, h);
      const res = [...map.values()].map((x) => x.residual).filter(fin);
      cache.set(k, { map, up: res.length ? res.filter((x) => x > 0).length / res.length : null });
    }
    return cache.get(k);
  };
}

// The rows that can be scored, each with its reaction.
export function scoredRows(rows, { series = {}, sectors = {}, sessionOf = null } = {}) {
  const at = crossSections(series, sectors);
  const out = [];
  for (const r of rows || []) {
    if (!r?.surprise || r.novelty !== "new" || r.type === "macro" || r.offTopic || r.superseded) continue;
    const b = reactionBase(r, series, { sessionOf });
    if (!b) continue;
    const two = at(b.base, 2), one = at(b.base, 1);
    const d2 = two.map.get(r.sym)?.residual;
    if (!fin(d2)) continue;
    const sign = Math.sign(r.surprise);
    const seen = etOf(r.seenAt);
    out.push({
      row: r, sym: r.sym, base: b.base, sign, d2, d1: one.map.get(r.sym)?.residual ?? null,
      vol: dailyVolOn(series[r.sym], b.base),
      chance: two.up == null ? 0.5 : sign > 0 ? two.up : 1 - two.up,
      blind: !!(seen && b.next && (seen.date < b.next || (seen.date === b.next && seen.mins < 9 * 60 + 30))),
    });
  }
  return out;
}

// --- the figures --------------------------------------------------------------

const stronger = (a, b) => Math.abs(b.row.surprise) - Math.abs(a.row.surprise) || (CONF[b.row.confidence] || 0) - (CONF[a.row.confidence] || 0) || String(a.row.seenAt).localeCompare(String(b.row.seenAt)) || String(a.row.id).localeCompare(String(b.row.id));
export function onePerOutcome(list) {
  const best = new Map();
  for (const x of [...list].sort(stronger)) { const k = `${x.sym}|${x.base}`; if (!best.has(k)) best.set(k, x); }
  return [...best.values()];
}
// 95% range of a share (Wilson).
export function wilson(hits, n, z = 1.96) {
  if (!n) return [null, null];
  const p = hits / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - w) / d, (c + w) / d];
}
export function agreement(list, need = READ_SCORE.needSplit) {
  const xs = onePerOutcome(list);
  const n = xs.length;
  if (!n) return { n: 0, status: "waiting" };
  const right = xs.filter((x) => x.d2 * x.sign > 0).length;
  const [lo, hi] = wilson(right, n);
  const chance = mean(xs.map((x) => x.chance));
  const clear = xs.filter((x) => fin(x.vol) && Math.abs(x.d2) >= READ_SCORE.clearVols * x.vol);
  const day1 = xs.filter((x) => fin(x.d1));
  return {
    n, right, rate: r3(right / n), lo: r3(lo), hi: r3(hi), chance: r3(chance),
    move: r2(mean(xs.map((x) => x.d2 * x.sign))),
    day1: day1.length ? r3(day1.filter((x) => x.d1 * x.sign > 0).length / day1.length) : null,
    clear: { n: clear.length, rate: clear.length ? r3(clear.filter((x) => x.d2 * x.sign > 0).length / clear.length) : null },
    status: n < need ? "collecting" : lo > chance ? "better than chance" : hi < chance ? "worse than chance" : "no better than chance",
  };
}

const TIER_LABELS = { official: "Filings and earnings calls", wire: "Wires", publication: "Edited publications", release: "Company releases", analysis: "Analysis sites", aggregator: "Aggregators", unknown: "Other sites" };
export function agreementSplits(list) {
  const by = (id, label, keyOf, labelOf = (k) => k, order = null) => {
    const groups = new Map();
    for (const x of list) { const k = keyOf(x); if (k == null) continue; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
    const keys = order ? order.filter((k) => groups.has(k)) : [...groups.keys()].sort((a, b) => groups.get(b).length - groups.get(a).length);
    return { id, label, rows: keys.map((k) => ({ key: k, label: labelOf(k), ...agreement(groups.get(k)) })) };
  };
  return [
    by("type", "Kind of news", (x) => x.row.type, (k) => NEWS_EVENT_LABELS[k] || k, NEWS_EVENT_TYPES),
    by("tier", "Source", (x) => x.row.src?.tier || "unknown", (k) => TIER_LABELS[k] || k),
    by("confidence", "The read's confidence", (x) => x.row.confidence, (k) => k, ["high", "medium", "low"]),
    by("impact", "Impact label", (x) => x.row.impact || null, (k) => k, ["high", "medium", "low"]),
    by("size", "Size of the surprise", (x) => (Math.abs(x.row.surprise) >= 2 ? "major" : "ordinary"), (k) => k, ["major", "ordinary"]),
    by("side", "Direction", (x) => (x.sign > 0 ? "good" : "bad"), (k) => (k === "good" ? "Good news" : "Bad news"), ["good", "bad"]),
    // Rows logged before 2026-12-22 do not say which they were.
    by("text", "What the read had", (x) => (x.row.src?.text === true ? "text" : x.row.src?.text === false ? "headline" : null), (k) => (k === "text" ? "The story's text" : "The headline only"), ["text", "headline"]),
  ];
}

// --- big moves the read should have had ---------------------------------------

export const MISS_LABELS = Object.freeze({
  caught: "Had it, on the right side",
  underrated: "Had it on the right side but rated it low",
  "no-direction": "Had a story but called no direction",
  backwards: "Only had stories pointing the other way",
  skipped: "No story logged",
});
export function bigMoveVerdict(rows, sign) {
  if (!rows.length) return "skipped";
  const same = rows.filter((r) => Math.sign(r.surprise || 0) === sign);
  if (same.length) return same.some((r) => r.confidence !== "low" && r.impact !== "low" && !r.offTopic) ? "caught" : "underrated";
  return rows.some((r) => Math.sign(r.surprise || 0) === -sign) ? "backwards" : "no-direction";
}
// The last READ_SCORE.sessions completed sessions' big moves, merged into the
// prior list (a row keeps the headlines it was first seen with; its verdict is
// read again while it is in the window, since a story can be logged a day late).
export function bigMoves(rows, prior, { series = {}, sectors = {}, sessionOf = null, isFund = () => false, headlinesOf = () => [], since = null } = {}) {
  const spy = series.SPY;
  const byId = new Map((Array.isArray(prior) ? prior : []).filter((m) => m?.id).map((m) => [m.id, m]));
  if (spy?.dates?.length > 1) {
    const at = crossSections(series, sectors);
    const byBase = new Map();
    for (const r of rows || []) {
      if (r?.superseded) continue;
      const b = reactionBase(r, series, { sessionOf });
      if (b) { const k = `${r.sym}|${b.base}`; if (!byBase.has(k)) byBase.set(k, []); byBase.get(k).push(r); }
    }
    for (let i = Math.max(1, spy.dates.length - READ_SCORE.sessions); i < spy.dates.length; i++) {
      const base = spy.dates[i - 1], date = spy.dates[i];
      if (since && base < since) continue;
      for (const [sym, m] of at(base, 1).map) {
        const vol = dailyVolOn(series[sym], base);
        if (isFund(sym) || !fin(m.residual) || !fin(vol) || Math.abs(m.residual) < READ_SCORE.bigPct || Math.abs(m.residual) < READ_SCORE.bigVols * vol) continue;
        const id = `${sym}|${date}`, own = byBase.get(`${sym}|${base}`) || [];
        // A story is scored over two sessions, so one from the session before
        // answers for a move that comes on its second day.
        const had = own.length || i < 2 ? own : byBase.get(`${sym}|${spy.dates[i - 2]}`) || [];
        const old = byId.get(id);
        byId.set(id, {
          id, sym, date, res: r1(m.residual), raw: r1(m.ret), vols: r1(Math.abs(m.residual) / vol),
          verdict: bigMoveVerdict(had, Math.sign(m.residual)),
          events: [...had].sort((a, b) => Math.abs(b.surprise || 0) - Math.abs(a.surprise || 0)).slice(0, 3).map((e) => ({ title: String(e.title || "").slice(0, 160), type: e.type, surprise: e.surprise, confidence: e.confidence, ...(e.impact ? { impact: e.impact } : {}) })),
          headlines: old?.headlines?.length ? old.headlines : (headlinesOf(sym) || [])
            .filter((h) => { const d = etOf(h?.publishedAt); return d && h.title && d.date >= base && d.date <= date && !(d.date === base && d.mins < 16 * 60); })
            .slice(0, READ_SCORE.headlines).map((h) => ({ title: String(h.title).slice(0, 200), publisher: h.publisher || null, at: h.publishedAt })),
        });
      }
    }
  }
  const list = [...byId.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)) || Math.abs(b.res) - Math.abs(a.res)).slice(0, READ_SCORE.keep);
  const counts = Object.fromEntries(Object.keys(MISS_LABELS).map((k) => [k, list.filter((m) => m.verdict === k).length]));
  return { list, counts, n: list.length, caughtRate: list.length ? r3(counts.caught / list.length) : null };
}

// --- the whole score ------------------------------------------------------------

export function scoreNewsReads(log, { prior = null, series = {}, sectors = {}, sessionOf = null, isFund, headlinesOf, builtAtIso = null } = {}) {
  const rows = (Array.isArray(log?.rows) ? log.rows : []).filter((r) => r?.sym && r.at);
  const list = scoredRows(rows, { series, sectors, sessionOf });
  const first = rows.reduce((m, r) => (r.seen && (!m || r.seen < m) ? r.seen : m), null);
  return {
    v: NEWS_READ_SCORE_VERSION, updatedAt: builtAtIso,
    overall: agreement(list, READ_SCORE.need),
    blind: agreement(list.filter((x) => x.blind), READ_SCORE.need),
    splits: agreementSplits(list),
    bigMoves: bigMoves(rows, prior?.bigMoves?.list, { series, sectors, sessionOf, isFund, headlinesOf, since: first }),
    note: "How often the stock's first two sessions after a story, with the market and sector taken out, went the way the read said. Chance is the share of all covered stocks that moved that way over the same sessions. The read sees how far a stock has already moved, so \"read before the reaction\" is the fair figure. Measurement only.",
  };
}

// The Evidence board row ("News read accuracy"): counts and shares, no names.
export const NEWS_READ_SCORE_START = "2026-11-30";
export function newsReadEvidenceTest(score) {
  if (!score) return null;
  const fair = score.blind || { n: 0 }, all = score.overall || { n: 0 };
  const verdict = fair.n >= READ_SCORE.need ? { "better than chance": "pass", "worse than chance": "fail" }[fair.status] || "inconclusive" : null;
  return {
    id: "news-read", name: "News read accuracy", lane: "signals",
    question: "When the news read calls a story good or bad before the market has reacted, does the stock move that way over the next two sessions, after the market and its sector?",
    start: NEWS_READ_SCORE_START, due: null, projected: null,
    progress: { have: fair.n, need: READ_SCORE.need, unit: "stories read before the reaction" },
    read: {
      before: { n: fair.n, rate: fair.rate ?? null, chance: fair.chance ?? null }, all: { n: all.n, rate: all.rate ?? null, chance: all.chance ?? null },
      bigMoves: { n: score.bigMoves?.n || 0, caughtRate: score.bigMoves?.caughtRate ?? null },
    },
    rule: `${READ_SCORE.need}+ stories read before the first reaction session opened, one per stock and window, and a 95% range of the share right that sits above chance (the share of all covered stocks that moved that way). Measurement only: it changes no grade, gate or exit.`,
    status: verdict || (fair.n ? "collecting" : "waiting"), verdict,
  };
}
