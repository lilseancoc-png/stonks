// News log (2026-12-24, build 49, docs/news-log.md): one row a trading day on
// how far bad news reaches across the sector groups, how widely each stock's
// news is carried, and how the groups' stocks react to their own good and bad
// news. Report only: nothing reads it into a pick, a grade, a gate, an engine
// or an AI call. No AI, $0.
//
// THE PASS MARK, written down on 2026-12-23, before the first live row, and
// not to be moved (LOG_RULES below, docs/news-log.md "The pass mark"):
//   reach   when more sector groups have unusually heavy bad news, does SPY
//           swing more over the next five sessions than VIX and its own recent
//           swings already said (SWING_BASE, frozen)?
//   spread  when more outlets write about a stock, does it move more on its
//           own over the next five sessions than its recent moves said,
//           compared with the other stocks the same day?
//   Each is judged once, on its first 126 live days (lib/pass-rule.mjs): t 3
//   or more with both halves above zero is a pass, 2.5 is "watch", anything
//   else "fail". At most four tries, each on new days. A pass moves nothing by
//   itself: it goes to the Owner as a question.
//   The reaction columns are logged only: 126 days hold two separate
//   63-session readings, too few for any verdict.
// The log never prints an interim figure, only how many days are in.
//
// Pure: no network, no file access. scripts/news-log.mjs does the reading.
import { newsSubjects, newsFirmRole, NEWS_FIRM_NAMES, etMidnightMs } from "./alpaca/news.mjs";
import { headlineDirection } from "./news-policy.mjs";
import { sameStory } from "./news-feed.mjs";
import { sessionForDate, previousTradingDate, sessionsBetween, etClock } from "./us-equity-calendar.mjs";
import { PASS_RULE, parseVerdicts, testOf, recordVerdict } from "./pass-rule.mjs";
import { ols } from "./labs/stats.mjs";

export const NEWS_LOG_KEY = "_stonks/news-log/v1/log.json";
export const NEWS_LOG_VERSION = 1;
export const LOG_RULES = Object.freeze({
  markDate: "2026-12-23",   // the day the pass mark was written down
  window: 5,                // sessions of bad stories added up per group
  past: 250, minPast: 120,  // a group's own past the sum is compared with
  hitSd: 1,                 // "unusually heavy": this many sd above that past
  out: 5,                   // sessions of the outcome
  days: PASS_RULE.days, watchT: PASS_RULE.watchT, passT: PASS_RULE.passT,
  minStocks: 30,            // stocks a day needs before its spread is compared
  minAnswered: 0.6,         // share of stocks that must answer for a spread row
  reread: 5,                // sessions whose stored stories are read again
  staleSessions: 15,        // a day still missing an input after this is left out
  settleMinutes: 90,        // after the close before a session is logged
  feedMax: 100,             // rows one Google News answer holds
});

// The swings SPY's next five sessions usually have, given what is already
// known at the close: a fit of the log of the yearly swing rate on 9,306 days,
// 1990-01-02 to 2026-12-14 (S&P 500 closes and VIX, R2 0.54). Frozen, so the
// 126 days only have to answer one question.
export const SWING_BASE = Object.freeze({
  const: -4.31057, rv5: 0.05143, rv21: 0.0724, rv63: 0.07583, vix: 0.89356, r1: -0.01042, r5: -0.01389, r21: -0.01292, neg5: 0.03548,
});
// What the same rules gave on 2010-01 to 2020-06 headlines, written down beside
// the mark so July's figures can be read against it. `reach`: 42 of our stocks,
// swing per extra group. `spread`: how many headlines a stock had stands in
// for outlets (that history does not name them), three random lists of 70 S&P
// 500 stocks. `pass126`: share of its 126-day stretches that reached t 3.
export const NEWS_LOG_HISTORY = Object.freeze({
  reach: { effect: 0.059, t: 3.2, days: 2627, pass126: 0.02, right126: 0.84 },
  spread: { effect: 0.023, t: 7, days: 2515, pass126: 0.15, right126: null },
});

const fin = Number.isFinite;
const round = (x, k) => (fin(x) ? Math.round(x * 10 ** k) / 10 ** k : null);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function newsLogOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.NEWS_LOG ?? "1").trim()); }

// --- the clock --------------------------------------------------------------------

export function closeMs(date) {
  const s = sessionForDate(date);
  return s?.open ? etMidnightMs(date) + s.closeMinute * 60000 : null;
}
// The newest session that closed at least settleMinutes ago.
export function lastSession(nowMs, L = LOG_RULES) {
  let d = etClock(nowMs).date;
  if (!sessionForDate(d)?.open) d = previousTradingDate(d);
  for (let i = 0; d && i < 3; i++, d = previousTradingDate(d)) if (closeMs(d) + L.settleMinutes * 60000 <= nowMs) return d;
  return null;
}
// A session's stories: out after the close before it, up to its own close.
export function sessionWindow(date) {
  const prev = previousTradingDate(date);
  const from = prev ? closeMs(prev) : null, to = closeMs(date);
  return from != null && to != null ? { prev, from, to } : null;
}
// The ET dates whose day files hold that window.
export function windowDates(date) {
  const w = sessionWindow(date), out = [];
  if (!w) return out;
  for (let t = Date.parse(`${w.prev}T12:00:00Z`); ; t += 86400000) { const d = new Date(t).toISOString().slice(0, 10); if (d > date) break; out.push(d); }
  return out;
}
export function sessionsFrom(first, last) {
  const out = [];
  for (let d = last; d && d >= first; d = previousTradingDate(d)) out.push(d);
  return out.reverse();
}

// --- the stored stories: sector groups and reactions ---------------------------------

const BAD = new Set(["negative", "mixed"]);
// One session's story counts per group, from the saved headlines and the
// site's own word rules (headlineDirection), and each stock's net wording.
//   g: { group: [stories, bad, good] }   net: { SYM: good minus bad }
export function storyCounts(articles, date, groupOf) {
  const w = sessionWindow(date);
  const g = {}, net = {}, stocks = new Set(), seen = new Set();
  let n = 0;
  for (const a of articles || []) {
    const t = Date.parse(a?.t || "");
    if (!w || !(t > w.from && t <= w.to) || seen.has(a.id)) continue;
    seen.add(a.id);
    const subjects = newsSubjects(a).filter((s) => groupOf(s));
    if (!subjects.length) continue;
    n++;
    const dir = headlineDirection(a.h);
    for (const s of subjects) {
      const row = (g[groupOf(s)] ||= [0, 0, 0]);
      row[0]++;
      if (BAD.has(dir)) row[1]++;
      if (dir === "positive") row[2]++;
      net[s] = (net[s] || 0) + (dir === "positive" ? 1 : dir === "negative" ? -1 : 0);
      stocks.add(s);
    }
  }
  return { n, k: stocks.size, g, net };
}

const closeOn = (series, date) => { const i = series?.index?.get(date); return i == null ? null : { i, c: series.closes[i], p: i > 0 && series.dates[i - 1] === previousTradingDate(date) ? series.closes[i - 1] : null }; };
// Each stock's return that session, and the same less its group's average.
export function ownMoves(series, date, groupOf) {
  const ret = {}, own = {}, byGroup = new Map();
  for (const s of Object.keys(series)) {
    const g = groupOf(s), x = g ? closeOn(series[s], date) : null;
    if (!x?.p) continue;
    ret[s] = x.c / x.p - 1;
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(s);
  }
  for (const list of byGroup.values()) {
    if (list.length < 3) continue;
    const m = mean(list.map((s) => ret[s]));
    for (const s of list) own[s] = ret[s] - m;
  }
  return { ret, own };
}
// { group: [good stock-days, their moves added up in bp, bad stock-days, bp] };
// null until the day's closes are in.
export function reactions(net, own, groupOf) {
  if (!Object.keys(own).length) return null;
  const out = {};
  for (const [s, v] of Object.entries(net)) {
    if (!v || !fin(own[s])) continue;
    const row = (out[groupOf(s)] ||= [0, 0, 0, 0]);
    const at = v > 0 ? 0 : 2;
    row[at]++;
    row[at + 1] = round(row[at + 1] + own[s] * 1e4, 1);
  }
  return out;
}

// --- Google News: how widely and how fast ---------------------------------------------

// What headlines call the company, where its legal name says something else.
const BRANDS = Object.freeze({ GOOGL: "Google", TSM: "TSMC", AMD: "AMD", IBM: "IBM", DIS: "Disney", MU: "Micron", COST: "Costco", META: "Meta", HOOD: "Robinhood", UBER: "Uber", JPM: "JPMorgan", SCHW: "Schwab" });
const LEGAL = /[,.]?\s+(?:inc|incorporated|corp|corporation|company|co|ltd|limited|plc|n\.?v|s\.?a|a\/s|se|ag|holdings?|group|class [a-c]|common stock|ads|adr)\.?(?=$|[\s,(])/gi;
export function shortName(name) {
  const t = String(name || "").replace(/\([^)]*\)/g, " ").replace(/^the\s+/i, "").replace(LEGAL, " ").replace(/["“”]/g, "").replace(/\s+/g, " ").replace(/\s*(?:&|\band)\s*$/i, "").trim();
  return t.length >= 2 ? t.slice(0, 60) : null;
}
export const newsQuery = (sym, name, days = 2) => `${BRANDS[sym] || shortName(name) || sym} stock when:${days}d`;
// Is a headline about the stock? The site's own company-name test, plus the
// banks' everyday names; a bank quoted on another company is not its news.
export function aboutStock(sym, title, aboutSymbol = () => null) {
  if (newsFirmRole(sym, title)) return false;
  if ((NEWS_FIRM_NAMES[sym] || []).some((n) => new RegExp(`(?:^|[^A-Za-z])${n.replace(/\./g, "\\.")}(?![A-Za-z])`).test(String(title)))) return true;
  return aboutSymbol(title, sym);
}
// Days back the search must cover to reach the window's start.
export const queryDays = (date, nowMs) => Math.max(1, Math.ceil((nowMs - (sessionWindow(date)?.from ?? nowMs)) / 86400000));

const outletOf = (r) => String(r?.publisher || "").toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
// One stock's coverage in the window:
//   [outlets that wrote about it, headlines, outlets on its widest story,
//    minutes from that story's first copy to its third outlet or null,
//    1 when the answer was full]
export function coverageOf(rows, date, { about = () => null, max = LOG_RULES.feedMax } = {}) {
  const w = sessionWindow(date);
  const list = (rows || []).map((r) => ({ title: String(r?.title || ""), outlet: outletOf(r), publishedMs: Date.parse(r?.publishedAt || ""), symbols: [] }))
    .filter((r) => r.title && r.outlet && w && r.publishedMs > w.from && r.publishedMs <= w.to && about(r.title) !== false)
    .sort((a, b) => a.publishedMs - b.publishedMs || (a.outlet < b.outlet ? -1 : a.outlet > b.outlet ? 1 : 0));
  const stories = [];
  for (const r of list) {
    let st = stories.find((x) => sameStory(r, { title: x.title, symbols: new Set(), publishedMs: x.at }));
    if (!st) stories.push(st = { title: r.title, at: r.publishedMs, first: new Map() });
    if (!st.first.has(r.outlet)) st.first.set(r.outlet, r.publishedMs);
  }
  const widest = [...stories].sort((a, b) => b.first.size - a.first.size || a.at - b.at)[0];
  const third = widest ? [...widest.first.values()].sort((a, b) => a - b)[2] : null;
  return [new Set(list.map((r) => r.outlet)).size, list.length, widest?.first.size || 0, third != null ? Math.round((third - widest.at) / 60000) : null, (rows || []).length >= max ? 1 : 0];
}

// --- the log ----------------------------------------------------------------------------

export function emptyLog() {
  return { version: NEWS_LOG_VERSION, mark: LOG_RULES.markDate, start: null, updatedAt: null, rows: {}, verdicts: {} };
}
// A log that is there but will not read stops the run (throws): nothing is
// overwritten.
export function parseLog(raw) {
  if (raw == null || raw === "") return emptyLog();
  const j = JSON.parse(raw);
  if (!j || typeof j !== "object" || j.version !== NEWS_LOG_VERSION || !j.rows || typeof j.rows !== "object") throw new Error("news-log: unreadable log");
  const rows = Object.fromEntries(Object.entries(j.rows).filter(([d, r]) => DATE_RE.test(d) && r && typeof r === "object"));
  const start = DATE_RE.test(j.start || "") ? j.start : Object.keys(rows).filter((d) => rows[d].live).sort()[0] || null;
  return { ...emptyLog(), ...j, start, rows, verdicts: parseVerdicts(j.verdicts) };
}
export const rowsInOrder = (log) => Object.keys(log.rows).sort().map((d) => ({ d, ...log.rows[d] }));
// Which sessions the stored stories are read for tonight: every one not in the
// log yet, and the newest few again (late stories, late closes).
export function sessionsToRead(log, sessions, L = LOG_RULES) {
  const again = new Set(sessions.slice(-L.reread));
  return sessions.filter((d) => !log.rows[d]?.g || again.has(d));
}
// Is a session's row judged? Only from the first run's own session on
// (log.start, set once), whenever its stories come in. Every older row is the
// past each group is compared with, also one the first run could not read.
export const isLive = (log, date) => !!log.start && date >= log.start;
// Put one session's stories in.
export function putStories(log, date, counts, moves, { live = false } = {}) {
  const old = log.rows[date] || {};
  log.rows[date] = { ...old, ...(live || old.live ? { live: 1 } : {}), n: counts.n, k: counts.k, g: counts.g, m: moves ?? old.m ?? null };
}
// How many groups have unusually heavy bad news, per logged day (null until a
// group has minPast sums behind it).
export function groupsHit(log, L = LOG_RULES) {
  const rows = rowsInOrder(log).filter((r) => r.g);
  const groups = [...new Set(rows.flatMap((r) => Object.keys(r.g)))].sort();
  const hits = new Map(rows.map((r) => [r.d, null]));
  for (const g of groups) {
    const daily = rows.map((r) => r.g[g]?.[1] || 0);
    const sums = daily.map((_, i) => (i >= L.window - 1 ? daily.slice(i - L.window + 1, i + 1).reduce((s, x) => s + x, 0) : null));
    rows.forEach((r, i) => {
      const past = sums.slice(Math.max(0, i - L.past + 1), i + 1).filter((x) => x != null);
      if (past.length < L.minPast) return;
      const s = sd(past);
      hits.set(r.d, (hits.get(r.d) || 0) + (s > 0 && (sums[i] - mean(past)) / s >= L.hitSd ? 1 : 0));
    });
  }
  return hits;
}

// --- the two questions ---------------------------------------------------------------------

const logRet = (series, i) => Math.log(series.closes[i] / series.closes[i - 1]);
// How much more SPY swung over the next five sessions than SWING_BASE expected
// at that close (log points); null until those sessions are in.
export function swingSurprise(spy, date, vix, L = LOG_RULES) {
  const i = spy?.index?.get(date);
  if (i == null || i < 63 || i + L.out >= spy.closes.length || !(vix > 0)) return null;
  const r = (k) => logRet(spy, k);
  const last = (n) => Array.from({ length: n }, (_, k) => r(i - k));
  const yearly = (list) => Math.sqrt(mean(list.map((x) => x * x)) * 252);
  const add = (list) => list.reduce((s, x) => s + x, 0) * 100;
  const B = SWING_BASE;
  const expected = B.const + B.rv5 * Math.log(Math.max(0.02, yearly(last(5)))) + B.rv21 * Math.log(yearly(last(21))) + B.rv63 * Math.log(yearly(last(63))) + B.vix * Math.log(vix)
    + B.r1 * r(i) * 100 + B.r5 * add(last(5)) + B.r21 * add(last(21)) + B.neg5 * Math.sqrt(mean(last(5).map((x) => Math.min(0, x) ** 2))) * 100;
  const next = yearly(Array.from({ length: L.out }, (_, k) => r(i + 1 + k)));
  return next > 0 ? Math.log(next) - expected : null;
}
function ranks(xs) {
  const order = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(xs.length);
  for (let i = 0; i < order.length;) { let j = i; while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++; for (let k = i; k <= j; k++) out[order[k][1]] = (i + j) / 2 + 1; i = j + 1; }
  return out;
}
function correlation(a, b) {
  const ma = mean(a), mb = mean(b);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; }
  return aa > 1e-9 && bb > 1e-9 ? ab / Math.sqrt(aa * bb) : null;
}
// Every stock's own move (less its group's average) by session, once per read.
export function ownMoveTable(series, dates, groupOf) {
  return new Map(dates.map((d) => [d, ownMoves(series, d, groupOf)]));
}
// One day: rank correlation across stocks between how many outlets wrote about
// a stock and how much it moved on its own over the next five sessions, with
// the ranks of its recent own moves (63, 21 and 5 sessions, today's, and
// today's whole move) taken out of both. null with too few stocks.
export function spreadCorrelation(coverage, date, dates, table, L = LOG_RULES) {
  const at = dates.indexOf(date);
  if (at < 63 || at + L.out >= dates.length) return null;
  const X = [], y = [], x = [];
  for (const [s, c] of Object.entries(coverage || {})) {
    const own = (k) => table.get(dates[k])?.own[s];
    const back = Array.from({ length: 63 }, (_, k) => own(at - k)), next = Array.from({ length: L.out }, (_, k) => own(at + 1 + k));
    const ret = table.get(date)?.ret[s];
    if (!fin(c?.[0]) || !next.every(fin) || !back.slice(0, 21).every(fin) || !fin(ret)) continue;
    const past = back.filter(fin);
    if (past.length < 40) continue;
    const v63 = sd(past), v21 = sd(back.slice(0, 21)), v5 = Math.max(1e-4, sd(back.slice(0, 5)));
    if (!(v63 > 0) || !(v21 > 0)) continue;
    X.push([v63, v21, v5, Math.min(8, Math.abs(back[0]) / v63), Math.min(8, Math.abs(ret) / v63)]);
    y.push(Math.max(1e-4, Math.sqrt(mean(next.map((r) => r * r)))));
    x.push(c[0]);
  }
  const n = x.length;
  if (n < L.minStocks) return null;
  const cols = X[0].map((_, j) => ranks(X.map((r) => r[j])).map((r) => r / n));
  const Z = X.map((_, i) => cols.map((c) => c[i]));
  const fy = ols(Z, ranks(y)), fx = ols(Z, ranks(x));
  return fy && fx ? correlation(fx.resid, fy.resid) : null;
}

// The first 126 live days after `since` with everything in. A recent day still
// waiting for an input holds the ones after it back; an old one is left out.
function daysFor(rows, since, today, valueOf, L) {
  const out = [];
  for (const r of rows) {
    if (!r.live || (since && r.d <= since)) continue;
    const v = valueOf(r);
    if (v) out.push({ d: r.d, ...v });
    else if (sessionsBetween(r.d, today) <= L.staleSessions) break;
    if (out.length === L.days) break;
  }
  return out;
}
const verdictFrom = (t, halves, L) => (fin(t) && t >= L.passT && halves.every((h) => h > 0) ? "pass" : fin(t) && t >= L.watchT ? "watch" : "fail");
export function readReach(days, L = LOG_RULES) {
  const f = (q) => ols(q.map((x) => [x.x]), q.map((x) => x.y), { lags: 7 });
  const all = f(days), h = Math.floor(days.length / 2);
  const halves = [days.slice(0, h), days.slice(h)].map((q) => f(q)?.beta[0] ?? null);
  const t = all?.t[1] ?? null;
  return { verdict: verdictFrom(t, halves, L), effect: round(all?.beta[0], 4), t: round(t, 2), halves: halves.map((x) => round(x, 4)) };
}
export function readSpread(days, L = LOG_RULES) {
  const v = days.map((x) => x.y), h = Math.floor(v.length / 2);
  const t = ols(v.map(() => []), v, { lags: 5 })?.t[0] ?? null;
  const halves = [mean(v.slice(0, h)), mean(v.slice(h))];
  return { verdict: verdictFrom(t, halves, L), effect: round(mean(v), 4), t: round(t, 2), halves: halves.map((x) => round(x, 4)) };
}
// How many days each question has, and its verdict on the night the 126th is
// in. Writes into log.verdicts; never works a stored verdict out again.
export function judge(log, { series, groupOf, today }, L = LOG_RULES) {
  const rows = rowsInOrder(log), hits = groupsHit(log, L), spy = series.SPY;
  const dates = spy?.dates || [];
  let table = null;
  const out = {};
  for (const [id, valueOf, read] of [
    ["reach", (r) => { const x = hits.get(r.d), y = x == null ? null : swingSurprise(spy, r.d, r.vix, L); return y == null ? null : { x, y }; }, readReach],
    ["spread", (r) => { if (!r.s) return null; table ||= ownMoveTable(series, dates, groupOf); const y = spreadCorrelation(r.s, r.d, dates, table, L); return y == null ? null : { y }; }, readSpread],
  ]) {
    const test = testOf(log.verdicts, id);
    if (test.over) { out[id] = { days: L.days, last: test.last, over: true }; continue; }
    const days = daysFor(rows, test.since, today, valueOf, L);
    let given = null;
    if (days.length >= L.days) {
      const { verdict, ...figures } = read(days, L);
      given = recordVerdict(log.verdicts, id, today, verdict, { from: days[0].d, to: days.at(-1).d, days: days.length, ...figures });
    }
    out[id] = { days: days.length, try: test.n, last: test.last, given };
  }
  return out;
}

// --- the public log -----------------------------------------------------------------------

const median = (xs) => { const s = xs.filter(fin).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
// Counts only: the Actions log is public. No stock, no group name, and no
// interim figure for either question.
export function logLines(log, date, tests = {}, L = LOG_RULES) {
  const r = log.rows[date] || {}, all = rowsInOrder(log);
  const hit = groupsHit(log, L).get(date);
  const lines = [`news-log: ${date}: ${r.g ? `${r.n} stories on ${r.k} stocks` : "no saved stories yet"}, ${hit == null ? "sector groups not comparable yet" : `${hit} of ${new Set(all.flatMap((x) => Object.keys(x.g || {}))).size} sector groups with unusually heavy bad news`}; ${all.length} days logged, ${all.filter((x) => x.live).length} of them live`];
  const c = Object.values(r.s || {});
  if (c.length) lines.push(`news-log: outlets read for ${c.length} of ${r.asked ?? c.length} stocks, median ${median(c.map((x) => x[0]))} outlets and ${median(c.map((x) => x[1]))} headlines a stock, ${c.filter((x) => x[2] >= 3).length} with a story in 3+ outlets (median ${median(c.map((x) => x[3])) ?? "-"} min to the third), ${c.filter((x) => x[4]).length} answers full`);
  else lines.push(`news-log: no outlet counts for this day${fin(r.asked) ? ` (${r.answered ?? 0} of ${r.asked} answered)` : ""}`);
  for (const [id, label] of [["reach", "bad news across groups"], ["spread", "news carried by more outlets"]]) {
    const t = tests[id];
    if (!t) continue;
    const g = t.given;
    lines.push(g ? `news-log: verdict on ${label}: ${g.verdict} (t ${g.t}, ${g.days} days, ${g.from} to ${g.to})`
      : t.over ? `news-log: ${label}: finished (${t.last?.verdict} on ${t.last?.on})` : `news-log: ${label}: ${t.days} of ${L.days} days in`);
  }
  return lines;
}

// --- VIX ------------------------------------------------------------------------------------

// FRED ("YYYY-MM-DD,17.35") or Cboe ("MM/DD/YYYY,open,high,low,close").
export function parseVixCsv(text) {
  const out = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const c = line.split(",");
    const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(c[0] || "");
    const d = us ? `${us[3]}-${us[1]}-${us[2]}` : c[0];
    const v = Number(us ? c[4] : c[1]);
    if (DATE_RE.test(d) && v > 0) out.set(d, v);
  }
  return out;
}
export function putVix(log, vix) {
  let n = 0;
  for (const [d, r] of Object.entries(log.rows)) if (r.live && r.vix == null && vix.has(d)) { r.vix = vix.get(d); n++; }
  return n;
}
