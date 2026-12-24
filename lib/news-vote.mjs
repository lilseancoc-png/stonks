// News counts for one session (2026-12-24, build 9; docs/top-picks.md "News
// counts for one session").
//
// The grade's News catalyst vote is one number a stock: +2 for a good tone,
// -3 for a bad one. Until now it stayed on for as long as the read kept that
// tone, up to days after the story was in the price. Now the vote counts until
// the close of the first regular session that opens after its clock starts.
//
// The clock starts at the LATER of
//   1. the build that first read the tone this way. A tone that was last seen
//      within one full session keeps its old start, so one neutral read in
//      between does not make an old story new;
//   2. the publication time of the newest event that points the same way, is
//      new (not a repeat), and has medium or high confidence and impact
//      (lib/news-events.mjs). So a fresh story beside old ones starts the
//      clock again, and a repeat of an old one does not.
// This is the rule the replay tested, written down before any price was read
// (project files: bench/event-tests/news-one-session-2026-12-23/README.md).
//
// What it never does: close an open trade. An open trade is judged as if the
// old vote still counted when that favors the trade (gradeForTrade,
// stillSupports): losing a point to the calendar is not news against it.
//
// Fails open: no state, an unknown calendar year or a tone the state has not
// seen means the vote counts, as before. The state rides the Owner-only
// news-events.json (`newsVote`), written by every full build.
//
// Pure. No network, no AI.
import { etClock, sessionForDate, nextTradingDate } from "./us-equity-calendar.mjs";

export const NEWS_VOTE_STATE_VERSION = 1;
// A story stamped a little after the build's own start is still a story.
const FUTURE_SLACK_MS = 2 * 3600000;
const DAY_MS = 86400000;
// The state keeps nothing a vote could still need after this.
const KEEP_MS = 21 * DAY_MS;

export function newsOneSessionEnabled(env = process.env) {
  return !/^(?:0|false|off|no)$/i.test(String(env?.NEWS_ONE_SESSION ?? "1").trim());
}

const DIR = { bullish: 1, bearish: -1 };
export const toneDirection = (tone) => DIR[tone] || 0;
const ms = (iso) => { const t = Date.parse(iso || ""); return Number.isFinite(t) ? t : null; };
const iso = (t) => (t == null ? null : new Date(t).toISOString());

// UTC ms of a New York wall-clock minute on a trading date.
function etMinuteMs(date, minute) {
  const noon = Date.parse(`${date}T12:00:00Z`);
  const behind = 720 - etClock(noon).minute; // 300 in winter, 240 in summer
  return Date.parse(`${date}T00:00:00Z`) + (minute + behind) * 60000;
}

// The close of the first regular session that opens at or after `t`.
// null when the calendar does not list the year.
export function firstFullSessionClose(t) {
  if (!Number.isFinite(t)) return null;
  let date = etClock(t).date, s = sessionForDate(date);
  if (!s) return null;
  if (!s.open || etMinuteMs(date, s.openMinute) < t) {
    date = nextTradingDate(date);
    s = date ? sessionForDate(date) : null;
    if (!s) return null;
  }
  return { date, closeMs: etMinuteMs(date, s.closeMinute) };
}

// Can this event start the clock?
export function startsNewsClock(e) {
  return !!e && e.novelty === "new" && Number(e.surprise) !== 0 && Number.isFinite(Number(e.surprise))
    && (e.confidence === "medium" || e.confidence === "high") && e.impact !== "low" && !e.superseded;
}

function newestStories(lists, now) {
  const out = { 1: null, [-1]: null };
  for (const list of lists) for (const e of Array.isArray(list) ? list : []) {
    if (!startsNewsClock(e)) continue;
    const at = ms(e.at || e.seenAt);
    if (at == null || at > now + FUTURE_SLACK_MS || at < now - KEEP_MS) continue;
    const dir = Number(e.surprise) > 0 ? 1 : -1, t = Math.min(at, now);
    if (out[dir] == null || t > out[dir]) out[dir] = t;
  }
  return out;
}

export function readNewsVoteState(raw) {
  const ok = raw && typeof raw === "object" && raw.v === NEWS_VOTE_STATE_VERSION && raw.syms && typeof raw.syms === "object";
  return ok ? raw : { v: NEWS_VOTE_STATE_VERSION, at: null, syms: {} };
}

// One build's step. `tones`: { SYM: "bullish" | "bearish" | "neutral" | null }
// as the grade reads them (currentNewsSentiment); `current`: { SYM: [event] }
// this build's events; `rows`: the event log. A stock the build did not cover
// keeps its row. Returns a new state.
export function stepNewsVotes(prior, { tones = {}, current = {}, rows = [], nowIso } = {}) {
  const prev = readNewsVoteState(prior), now = ms(nowIso);
  if (now == null) return prev;
  // The same build stepped twice, or an older build after a newer one.
  if (prev.at && ms(prev.at) >= now) return prev;
  const logged = {};
  for (const r of rows || []) if (r?.sym) (logged[r.sym] ||= []).push(r);
  const syms = {};
  // A stock this build did not cover keeps its clocks while they could matter.
  const recent = (r) => [r?.good?.last, r?.bad?.last].some((x) => ms(x) != null && now - ms(x) <= KEEP_MS);
  for (const [sym, r] of Object.entries(prev.syms)) if (!(sym in tones) && recent(r)) syms[sym] = r;
  for (const [sym, tone] of Object.entries(tones)) {
    const was = prev.syms[sym] || {}, dir = toneDirection(tone);
    const row = { d: dir };
    for (const [side, key] of [[1, "good"], [-1, "bad"]]) {
      let start = ms(was[key]?.start), last = ms(was[key]?.last);
      if (dir === side) {
        if (was.d !== side || start == null) {
          const until = last == null ? null : firstFullSessionClose(last);
          if (start == null || !until || now > until.closeMs) start = now;
        }
        last = now;
      }
      if (last != null && now - last <= KEEP_MS) row[key] = { start: iso(start), last: iso(last) };
    }
    const story = newestStories([current[sym], logged[sym]], now);
    if (story[1] != null) row.goodStory = iso(story[1]);
    if (story[-1] != null) row.badStory = iso(story[-1]);
    syms[sym] = row;
  }
  return { v: NEWS_VOTE_STATE_VERSION, at: iso(now), syms };
}

// Does this stock's vote still count at `nowMs`? null = no state for this
// tone, so it counts. Otherwise { since, by, session, spent }: when the clock
// started, by the "tone" or a "story", the session it counts through, and
// whether that session has closed.
export function newsVoteRead(state, sym, tone, nowMs) {
  const dir = toneDirection(tone), row = state?.syms?.[sym];
  if (!dir || !row || row.d !== dir || !Number.isFinite(nowMs)) return null;
  const start = ms(row[dir > 0 ? "good" : "bad"]?.start), story = ms(row[dir > 0 ? "goodStory" : "badStory"]);
  if (start == null) return null;
  const clock = story != null && story > start ? story : start;
  const until = firstFullSessionClose(clock);
  if (!until) return null;
  return { since: iso(clock), by: clock === start ? "tone" : "story", session: until.date, spent: nowMs > until.closeMs };
}

// The grade an OPEN trade is judged on. `g.oldNews` is set when a news vote
// has stopped counting: { score, total } with `total` the grade as it would
// read with that vote still in. The trade gets whichever is better for it.
export function gradeForTrade(g, isCall) {
  const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const total = num(g?.total), old = num(g?.oldNews?.total);
  if (total == null || old == null) return total;
  return isCall ? Math.max(total, old) : Math.min(total, old);
}

// The grade index as it would read with every old vote still in, for a log that
// holds an entry for as long as its grade stays over a bar (Leveraged ETFs).
// null when no vote has stopped counting.
export function gradesWithOldNews(grades) {
  const rows = Object.entries(grades || {});
  if (!rows.some(([, g]) => g?.oldNews)) return null;
  return Object.fromEntries(rows.map(([sym, g]) => [sym, g?.oldNews ? { ...g, total: g.oldNews.total } : g]));
}

// Does the old news vote still point the open trade's way?
export function stillSupports(g, isCall) {
  const s = Number(g?.oldNews?.score);
  return Number.isFinite(s) && s !== 0 && (s > 0) === !!isCall;
}
