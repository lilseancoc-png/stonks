// Event desk build C (2026-12-03): a card for each big scheduled event in
// the next two weeks (Fed decisions, CPI, the jobs report, core PCE, and the
// earnings of every stock the books hold or Top Picks names), and a small
// journal of each event once it has happened.
//
// Every number on a card comes from data the site already saves:
//   - the market's guess: Kalshi's ladder read (prediction-odds.json
//     `consensus.upcoming`: middle, central 80% range; Fed cut / hike odds);
//   - past reactions: the S&P 500's release-day moves since the 1990s
//     (historical-data.json, Pattern lab's econ study) and the recent
//     releases with their surprise and the SPY / QQQ / TLT moves that day
//     (prediction-odds.json `consensus.recent`);
//   - earnings: the stock's own stored prints (earningsHx: moves, the EPS
//     surprise, the straddle-implied move, the implied volatility before and
//     after each print).
// Company events (2026-12-22, lib/company-event-cards.mjs, kind "company"):
// hearings, rules, filing deadlines, court dates and the calendar's other
// dated events for held, Top Picks and watched names, each with the move the
// stocks' own option prices hold through that date.
// The move to expect (2026-12-30, lib/event-expected.mjs): `expected` on the
// macro cards, `releaseDays` on the core PCE card and the file's `scorecard`.
// Scenarios are code: typical and big moves from those records, never a
// direction the data does not show. Dollars on the book are worked out at
// read time by the MCP (`get_event_desk`, lib/mcp/book-tools.mjs) with the
// same math as Book risk and stress_book, because only the request side
// holds the Webull sizes.
//
// The only AI is an optional short written read per card (Sonnet, events
// within 4 days, once a day each), and code drops any read that uses a
// number the card does not hold. Owner-only (event-desk.json). EVENTS_DESK=0
// turns the desk off (prior file carried); EVENTS_DESK_READ=0 the read only.

export const EVENT_DESK_KEY = "event-desk.json";
export const EVENT_DESK_VERSION = 1;
export const EVENT_DESK_LIMITS = Object.freeze({
  daysAhead: 14, readDaysAhead: 4, maxCards: 24, maxReads: 5, recentReleases: 8, readWords: 90,
  journalKeepDays: 400, journalMax: 600, runUpSessions: 5,
});

const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const r1 = (x) => (num(x) == null ? null : Math.round(x * 10) / 10);
const r2 = (x) => (num(x) == null ? null : Math.round(x * 100) / 100);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const dayMs = 86400000;
const dayOf = (s) => String(s || "").slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(dayOf(b) + "T12:00:00Z") - Date.parse(dayOf(a) + "T12:00:00Z")) / dayMs);

export function eventDeskOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.EVENTS_DESK ?? "1").trim()); }
export function eventDeskReadOn(env = process.env) { return eventDeskOn(env) && !/^(?:0|false|off|no)$/i.test(String(env?.EVENTS_DESK_READ ?? "1").trim()); }

// The macro events a card is made for. `cal` = calendar.json row (type fomc,
// or a report subtype); `econ` = the Pattern lab econ study row; `series` =
// the Kalshi consensus series.
export const MACRO_KINDS = Object.freeze({
  fomc: { label: "Fed decision", econ: "fomc", series: "KXFEDDECISION", start: "14:00" },
  nfp: { label: "Jobs report", econ: "jobs", series: "KXPAYROLLS", also: ["unrate"], start: "08:30" },
  "cpi-mom": { label: "CPI", econ: "cpi", series: "KXCPI", also: ["core-cpi-yoy", "core-cpi-mom", "cpi-yoy"], start: "08:30" },
  "core-pce-mom": { label: "Core PCE", econ: null, series: null, start: "08:30" },
});
const KIND_OF_ROW = (row) => (row?.type === "fomc" ? "fomc" : row?.type === "report" && MACRO_KINDS[row.subtype] ? row.subtype : null);

// When the event can first move prices (ms): a macro release at its time ET,
// an AM print at the open, a PM print at the close, TBD at the close.
export function eventStartMs(date, time) {
  const d = dayOf(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const hm = /(\d{1,2}):(\d{2})/.exec(String(time || "")) || (time === "AM" ? [0, "09", "30"] : [0, "16", "00"]);
  // ET offset: -5 in winter, -4 in summer (US rule: second Sunday of March
  // to first Sunday of November).
  const y = Number(d.slice(0, 4));
  const sunday = (m, n) => { const first = new Date(Date.UTC(y, m, 1)); const off = (7 - first.getUTCDay()) % 7; return Date.UTC(y, m, 1 + off + 7 * (n - 1)); };
  const t = Date.parse(d + "T12:00:00Z");
  const dst = t >= sunday(2, 2) && t < sunday(10, 1);
  return Date.UTC(y, Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)), Number(hm[1]) + (dst ? 4 : 5), Number(hm[2]));
}

// --- cards ---------------------------------------------------------------------

function econRow(history, id) {
  const rows = history?.events?.studies?.econ?.rows;
  const r = Array.isArray(rows) ? rows.find((x) => x.id === id && !x.unavailable && x.n > 0) : null;
  return r ? { n: r.n, since: r.since || null, meanAbsPct: num(r.meanAbsPct), otherMeanAbsPct: num(r.otherMeanAbsPct), bigMovePct: num(r.bigMovePct), upPct: num(r.upPct), medianPct: num(r.medianPct), nextDayMeanAbsPct: num(r.nextDayMeanAbsPct) } : null;
}
function marketGuess(odds, kind, date) {
  const up = Array.isArray(odds?.consensus?.upcoming) ? odds.consensus.upcoming : [];
  const def = MACRO_KINDS[kind];
  if (!def?.series) return null;
  const near = (r) => Math.abs(daysBetween(r.release, date)) <= 1;
  if (kind === "fomc") {
    const f = up.find((r) => r.series === def.series && near(r));
    if (!f) return null;
    const cut = num(f.cut), hike = num(f.hike);
    return { kind: "fed", cutPct: cut == null ? null : r1(cut * (cut <= 1 ? 100 : 1)), hikePct: hike == null ? null : r1(hike * (hike <= 1 ? 100 : 1)), url: f.url || null };
  }
  const main = up.find((r) => r.series === def.series && near(r));
  if (!main) return null;
  return { kind: "ladder", label: main.label, unit: main.unit || "", digits: main.digits ?? 2, rangePct: 80, expected: num(main.expected), lo: num(main.lo), hi: num(main.hi), url: main.url || null };
}
function recentReleases(odds, kind) {
  const def = MACRO_KINDS[kind];
  const rows = Array.isArray(odds?.consensus?.recent) ? odds.consensus.recent : [];
  return rows.filter((r) => def?.series && r.series === def.series && num(r.actual) != null).slice(0, EVENT_DESK_LIMITS.recentReleases).map((r) => ({
    release: r.release, expected: num(r.expected), actual: num(r.actual), surprise: num(r.surprise), z: num(r.z),
    spyPct: num(r.moves?.SPY), qqqPct: num(r.moves?.QQQ), tltPct: num(r.moves?.TLT),
  }));
}
// SPY on releases that came in clearly above (z >= 1) or below (z <= -1)
// the market's guess. Shown only with 3+ of each; a side with fewer is null.
function surpriseSplit(recent) {
  const side = (f) => { const xs = recent.filter((r) => num(r.z) != null && f(r.z) && num(r.spyPct) != null).map((r) => r.spyPct); return xs.length >= 3 ? { n: xs.length, spyAvgPct: r2(mean(xs)) } : null; };
  return { above: side((z) => z >= 1), below: side((z) => z <= -1) };
}

function macroCard(row, { odds, history }) {
  const kind = KIND_OF_ROW(row);
  const def = MACRO_KINDS[kind];
  const typical = def.econ ? econRow(history, def.econ) : null;
  const recent = recentReleases(odds, kind);
  const split = surpriseSplit(recent);
  const worst = recent.map((r) => r.spyPct).filter((x) => num(x) != null);
  const scenarios = [];
  const m = typical?.meanAbsPct;
  if (num(m) != null && m > 0) {
    scenarios.push({ id: "typical-down", label: "S&P 500 falls a typical release-day move", spyPct: r2(-m), basis: `average absolute S&P 500 move on ${typical.n} past releases since ${typical.since}` });
    scenarios.push({ id: "typical-up", label: "S&P 500 rises a typical release-day move", spyPct: r2(m), basis: `average absolute S&P 500 move on ${typical.n} past releases since ${typical.since}` });
    const big = Math.max(2 * m, ...worst.map((x) => Math.abs(x)));
    scenarios.push({ id: "big-down", label: "A big down day", spyPct: r2(-big), basis: worst.length ? "twice the typical move or the largest recent release-day move, whichever is bigger" : "twice the typical move" });
  }
  if (split.above) scenarios.push({ id: "above-guess", label: "Comes in clearly above the market's guess", spyPct: split.above.spyAvgPct, basis: `SPY's average move on ${split.above.n} recent releases that did` });
  if (split.below) scenarios.push({ id: "below-guess", label: "Comes in clearly below the market's guess", spyPct: split.below.spyAvgPct, basis: `SPY's average move on ${split.below.n} recent releases that did` });
  return {
    id: `${kind}|${dayOf(row.date)}`, kind, label: def.label, date: dayOf(row.date), time: row.time || null, title: clip(row.title, 120),
    startMs: eventStartMs(row.date, row.time || def.start),
    consensus: row.consensus ?? null, previous: row.previous ?? null, actual: row.actual ?? null,
    market: marketGuess(odds, kind, row.date), typical, recent, surprise: split, scenarios,
  };
}

function earningsCard(sym, data, { held, pick }) {
  const hx = data?.earningsHx;
  const next = hx?.next;
  if (!next?.date) return null;
  const past = (Array.isArray(hx.events) ? hx.events : []).filter((e) => num(e.movePct) != null);
  const lr = hx.longRun || null;
  const avgAbs = num(lr?.avgAbsMovePct) ?? (past.length ? mean(past.map((e) => Math.abs(e.movePct))) : null);
  const maxAbs = num(lr?.maxAbsMovePct) ?? (past.length ? Math.max(...past.map((e) => Math.abs(e.movePct))) : null);
  const beat = past.filter((e) => num(e.surprisePct) != null && e.surprisePct > 0).map((e) => e.movePct);
  const miss = past.filter((e) => num(e.surprisePct) != null && e.surprisePct < 0).map((e) => e.movePct);
  const crush = past.filter((e) => num(e.ivPre) != null && num(e.ivPost) != null && e.ivPre > e.ivPost).map((e) => e.ivPre - e.ivPost);
  const implied = num(next.impliedMovePct);
  const pct = (x) => (num(x) == null ? null : r1(x * 100));
  const ratio = implied != null && avgAbs ? r2(implied / avgAbs) : null;
  const size = implied ?? avgAbs;
  const scenarios = [];
  if (num(size) != null && size > 0) {
    const basis = implied != null ? "the options' implied move" : "the average past move (no implied move stamped yet)";
    scenarios.push({ id: "up-implied", label: `${sym} jumps by ${implied != null ? "the implied" : "its average"} move`, stockPct: pct(size), basis });
    scenarios.push({ id: "down-implied", label: `${sym} drops by ${implied != null ? "the implied" : "its average"} move`, stockPct: pct(-size), basis });
  }
  if (num(maxAbs) != null && maxAbs > 0) {
    scenarios.push({ id: "down-largest", label: `${sym} repeats its largest move, down`, stockPct: pct(-maxAbs), basis: `largest absolute move in ${lr?.n || past.length} stored prints` });
    scenarios.push({ id: "up-largest", label: `${sym} repeats its largest move, up`, stockPct: pct(maxAbs), basis: `largest absolute move in ${lr?.n || past.length} stored prints` });
  }
  return {
    id: `earnings|${dayOf(next.date)}|${sym}`, kind: "earnings", label: `${sym} earnings`, sym, date: dayOf(next.date), time: next.session || "TBD",
    startMs: eventStartMs(next.date, next.session === "AM" ? "AM" : "PM"), held: !!held, pick: !!pick, name: data?.fundamentals?.name || null,
    impliedPct: pct(implied), avgAbsPct: pct(avgAbs), maxAbsPct: pct(maxAbs), n: lr?.n || past.length, since: lr?.since || null,
    impliedVsPast: ratio, priced: ratio == null ? null : ratio >= 1.3 ? "rich" : ratio <= 0.8 ? "cheap" : "normal",
    beat: beat.length ? { n: beat.length, avgMovePct: pct(mean(beat)) } : null, miss: miss.length ? { n: miss.length, avgMovePct: pct(mean(miss)) } : null,
    ivCrushPts: crush.length >= 2 ? r1(median(crush) * 100) : null, ivCrushN: crush.length,
    runUp10Pct: pct(next.pre10Pct), ivNowPct: num(next.ivNow) == null ? null : r1(next.ivNow * (next.ivNow <= 3 ? 100 : 1)),
    last: past.slice(-4).map((e) => ({ date: e.date, movePct: pct(e.movePct), surprisePct: r1(e.surprisePct) })),
    scenarios,
  };
}

// cards: macro events from calendar.json, earnings for held and Top Picks
// names. `chains`: { SYM: { earningsHx, fundamentals } }.
// `company`: ready cards from companyEventCards; they have their own cap, so
// they never push out a macro or earnings card. One with no date (a late
// report that can land any day) comes last.
export function buildEventCards({ calendar = null, odds = null, history = null, chains = {}, held = new Set(), picks = new Set(), company = [], nowIso, daysAhead = EVENT_DESK_LIMITS.daysAhead } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const endMs = nowMs + daysAhead * dayMs;
  const cards = [];
  const seen = new Set();
  for (const row of Array.isArray(calendar?.events) ? calendar.events : []) {
    const kind = KIND_OF_ROW(row);
    if (!kind) continue;
    const start = eventStartMs(row.date, row.time || MACRO_KINDS[kind].start);
    if (start == null || start < nowMs - 6 * 3600000 || start > endMs) continue;
    const id = `${kind}|${dayOf(row.date)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    cards.push(macroCard(row, { odds, history }));
  }
  for (const sym of new Set([...held, ...picks])) {
    const c = earningsCard(sym, chains[sym], { held: held.has(sym), pick: picks.has(sym) });
    if (!c || c.startMs == null || c.startMs < nowMs - 6 * 3600000 || c.startMs > endMs || seen.has(c.id)) continue;
    seen.add(c.id);
    cards.push(c);
  }
  const order = (a, b) => (a.startMs ?? 9e15) - (b.startMs ?? 9e15) || String(a.id).localeCompare(String(b.id));
  cards.sort(order);
  const own = (company || []).filter((c) => c?.id && !seen.has(c.id) && (c.startMs == null || (c.startMs >= nowMs - 6 * 3600000 && c.startMs <= endMs)));
  return [...cards.slice(0, EVENT_DESK_LIMITS.maxCards), ...own].sort(order);
}

// --- dollars on the book (read time, the MCP) ------------------------------------

// `pos`, `betas`, `BR` as computeBookExposure returns them (Book risk's own
// pnlOf). Macro: every stock moves by its beta times the S&P 500 move, IV
// by stress_book's rule (+1 point per 1% fall, -0.5 per 1% rise). Earnings:
// only that stock moves; its options lose the stock's median past IV drop
// after a print (10 points when fewer than two prints have one). A company
// event: each named stock moves by its own scenario move, IV unchanged.
export const EARNINGS_IV_DROP_DEFAULT_PTS = 10;
export function bookEffect(card, { pos = [], betas = null, BR, worst = 3 } = {}) {
  if (!BR?.pnlOf || !Array.isArray(pos)) return null;
  const out = [];
  for (const sc of card?.scenarios || []) {
    let total = 0;
    const bySrc = {}, rows = [];
    for (const p of pos) {
      let move = 0, ivAdd = 0;
      if (card.kind === "earnings") {
        if (p.symbol !== card.sym || num(sc.stockPct) == null) continue;
        move = sc.stockPct / 100;
        ivAdd = -((num(card.ivCrushPts) ?? EARNINGS_IV_DROP_DEFAULT_PTS) / 100);
      } else if (card.kind === "company") {
        if (num(sc.moves?.[p.symbol]) == null) continue;
        move = sc.moves[p.symbol] / 100;
      } else {
        if (num(sc.spyPct) == null) continue;
        move = (betas && betas[p.symbol] != null ? betas[p.symbol] : 1) * sc.spyPct / 100;
        ivAdd = (sc.spyPct < 0 ? -sc.spyPct : -sc.spyPct / 2) / 100;
      }
      const v = BR.pnlOf(p, move, 0, ivAdd);
      if (!Number.isFinite(v)) continue;
      total += v;
      bySrc[p.src] = (bySrc[p.src] || 0) + v;
      rows.push({ trade_id: p.id, symbol: p.symbol, made_by: p.src, stock_move_pct: r1(move * 100), pnl_usd: Math.round(v) });
    }
    rows.sort((a, b) => a.pnl_usd - b.pnl_usd);
    out.push({ scenario: sc.id, pnl_usd: Math.round(total), trades: rows.length, by_engine: Object.fromEntries(Object.entries(bySrc).map(([k, v]) => [k, Math.round(v)])), worst_trades: rows.slice(0, worst) });
  }
  return out;
}

// --- the written read (AI) --------------------------------------------------------

export const EVENT_READ_PROMPT = [
  "You write the short read on an event card for a stock research desk's owner.",
  "For each card, in at most 90 words of plain English: what the market already expects, what result would land outside the normal range, and what that has done to stocks before.",
  "A card of kind company is a hearing, a rule, a filing deadline, a court date or another dated company event: say what is scheduled, which stocks it touches, and the move their option prices hold by then (toDatePct; eventPct is the part priced for the event itself). Do not guess the outcome.",
  "Use only numbers that appear in the card, exactly as written (you may drop a trailing zero). Do not compute new numbers, do not round differently, do not add dates that are not on the card.",
  "Never recommend a trade, a call or a put. No headings, no lists.",
  "Return { items: [ { id, text } ] } with one item per card, ids copied exactly.",
].join("\n");
export const EVENT_READ_SCHEMA = Object.freeze({
  type: "object",
  properties: { items: { type: "array", maxItems: EVENT_DESK_LIMITS.maxReads, items: { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"], propertyOrdering: ["id", "text"] } } },
  required: ["items"], propertyOrdering: ["items"],
});

// What the model sees for one card: the facts only, no internal fields.
export function readInput(card) {
  // expected and releaseDays (lib/event-expected.mjs) are for the page and the
  // journal: they move with the VIX, and a read is written again when the
  // card it was written from changes.
  const { startMs, scenarios, expected, releaseDays, ...rest } = card;
  return { ...rest, scenarios: (scenarios || []).map(({ id, label, spyPct, stockPct, moves }) => ({ id, label, ...(spyPct != null ? { spyPct } : {}), ...(stockPct != null ? { stockPct } : {}), ...(moves ? { moves } : {}) })) };
}
function numbersIn(value, out = []) {
  if (typeof value === "number" && Number.isFinite(value)) out.push(value);
  else if (typeof value === "string") {
    // A date gives its year and day only: a read names the month in words,
    // so "12" from 2026-12-09 must not pass as a number on the card.
    const rest = value.replace(/\b(\d{4})-\d{2}-(\d{2})(?:T[\d:.]+Z?)?\b/g, (_, y, d) => { out.push(Number(y), Number(d)); return " "; });
    for (const m of rest.matchAll(/-?\d+(?:\.\d+)?/g)) out.push(Number(m[0]));
  }
  else if (Array.isArray(value)) for (const v of value) numbersIn(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) numbersIn(v, out);
  return out;
}
// Every number in the text must be one the card holds, as written: the
// same value at the text's own decimals (14.0 = 14; -1.2 and 1.2 both match
// 1.2 since the text may say "falls 1.2%"). Ordinal words are not numbers.
export function numbersCheck(text, card) {
  const allowed = numbersIn(readInput(card)).map((x) => Math.abs(x));
  const bad = [];
  for (const m of String(text || "").matchAll(/(?<![\w.])-?\d+(?:,\d{3})*(?:\.\d+)?/g)) {
    const raw = m[0].replace(/,/g, "");
    const v = Math.abs(Number(raw));
    const dec = (raw.split(".")[1] || "").length;
    const ok = allowed.some((a) => Math.abs(a - v) < 1e-9 || Math.abs(Number(a.toFixed(dec)) - v) < 1e-9 && Math.abs(a - v) < 0.5 * 10 ** -dec + 1e-9);
    if (!ok) bad.push(m[0]);
  }
  return { ok: bad.length === 0, bad };
}
export function readHash(card) {
  const s = JSON.stringify(readInput(card));
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const replyText = (response) => (typeof response?.text === "string" ? response.text : (response?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join(""));
function parseJson(text) {
  const s = String(text || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  return JSON.parse(a >= 0 && b > a ? s.slice(a, b + 1) : s);
}

// One call for the cards that need a read today. Returns the next reads map
// and the spend. deps as the second check's (client, acquireAiSlot,
// recordAiUsage, aiModelForAttempt, classifyAiError, costOf).
export async function eventReadPass({ cards = [], prior = {}, today, nowIso, env = process.env, deps = null, model = null, usdLeft = Infinity } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  // A carried read whose numbers the card no longer holds (the odds moved)
  // is marked stale until it is written again.
  const reads = {};
  for (const c of cards) {
    const p = prior?.[c.id];
    if (!p) continue;
    const { stale, ...rest } = p;
    reads[c.id] = p.text && p.hash !== readHash(c) && !numbersCheck(p.text, c).ok ? { ...rest, stale: true } : rest;
  }
  const out = { reads, usd: 0, calls: 0, asked: 0, kept: 0, dropped: 0, skipped: null, error: null };
  if (!eventDeskReadOn(env)) { out.skipped = "off"; return out; }
  const due = cards.filter((c) => c.startMs != null && c.startMs > nowMs && c.startMs - nowMs <= EVENT_DESK_LIMITS.readDaysAhead * dayMs)
    // Once per ET day per card; again the same day only when the card's
    // numbers moved away from the read's.
    .filter((c) => { const p = prior?.[c.id]; return !p || p.on !== today || (!p.text && p.hash !== readHash(c)) || !!reads[c.id]?.stale; })
    // Macro and earnings first when more cards are due than one call takes.
    .sort((a, b) => (a.kind === "company") - (b.kind === "company"))
    .slice(0, EVENT_DESK_LIMITS.maxReads);
  if (!due.length) { out.skipped = "nothing due"; return out; }
  if (!deps?.client || !model) { out.skipped = "no AI key"; return out; }
  if (!(usdLeft > 0)) { out.skipped = "event desk spend cap"; return out; }
  const { client, acquireAiSlot, recordAiUsage, aiModelForAttempt, classifyAiError, costOf } = deps;
  const contents = "Cards (JSON, one per line):\n" + due.map((c) => JSON.stringify(readInput(c))).join("\n");
  let response = null, m = model;
  for (let attempt = 0; attempt < 3; attempt++) {
    m = aiModelForAttempt ? aiModelForAttempt(model, attempt) : model;
    try {
      if (acquireAiSlot) await acquireAiSlot();
      response = await client.generateContent({ model: m, contents, config: { systemInstruction: EVENT_READ_PROMPT, temperature: 0.2, maxOutputTokens: 4000, responseMimeType: "application/json", responseSchema: EVENT_READ_SCHEMA, thinkingConfig: { thinkingBudget: 1024 } } });
      out.calls++;
      if (recordAiUsage) recordAiUsage({ model: m, callType: "event-desk-read", usage: response?.usageMetadata });
      out.usd += (typeof costOf === "function" ? num(costOf(m, response?.usageMetadata)) : num(response?.usageMetadata?.estimatedUsd)) || 0;
      break;
    } catch (err) {
      out.calls++;
      out.error = String(err?.message || err).split("\n")[0].slice(0, 160);
      const wait = classifyAiError ? classifyAiError(err, attempt, m) : null;
      if (wait == null || attempt === 2) return out;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  out.error = null;
  let items = [];
  try { items = parseJson(replyText(response))?.items || []; } catch (err) { out.error = "unreadable reply"; return out; }
  out.asked = due.length;
  const byId = new Map(due.map((c) => [c.id, c]));
  for (const it of Array.isArray(items) ? items : []) {
    const card = byId.get(it?.id);
    if (!card || typeof it.text !== "string") continue;
    const text = clip(it.text, 900);
    const words = text.split(/\s+/).length;
    const chk = numbersCheck(text, card);
    const ok = chk.ok && words <= EVENT_DESK_LIMITS.readWords + 15;
    reads[card.id] = { on: today, hash: readHash(card), model: m, ...(ok ? { text } : { dropped: chk.ok ? "too long" : `numbers not on the card: ${chk.bad.slice(0, 4).join(", ")}` }) };
    if (ok) out.kept++; else out.dropped++;
    byId.delete(card.id);
  }
  return out;
}

// --- the journal ------------------------------------------------------------------

// `bars`: { SYM: [{ t: 'YYYY-MM-DD', c }] } (SPY, QQQ, TLT and each earnings
// stock). The event session: a macro release's own date; an AM print's date;
// a PM or TBD print the next session.
function sessionIndex(list, date, after) {
  let i = list.findIndex((b) => b.t >= date);
  if (i < 0) return -1;
  if (after && list[i].t === date) i += 1;
  return i < list.length ? i : -1;
}
export function eventMoves(bars, date, { after = false } = {}) {
  const list = (Array.isArray(bars) ? bars : []).filter((b) => b && typeof b.t === "string" && num(b.c) != null && b.c > 0);
  const i = sessionIndex(list, date, after);
  if (i < 1) return null;
  const ch = (a, b) => (a >= 0 && b < list.length && b >= 0 ? r2((list[b].c / list[a].c - 1) * 100) : null);
  const k = EVENT_DESK_LIMITS.runUpSessions;
  return {
    session: list[i].t,
    runUpPct: i - 1 - k >= 0 ? ch(i - 1 - k, i - 1) : null,
    duringPct: ch(i - 1, i),
    after1Pct: i + 1 < list.length ? ch(i, i + 1) : null,
    after5Pct: i + 5 < list.length ? ch(i, i + 5) : null,
  };
}

// What the desk said before the event, kept as it stood at the last bake
// before the event's start.
function predictedOf(card, read) {
  return {
    market: card.market || null, consensus: card.consensus ?? null, typicalAbsPct: card.typical?.meanAbsPct ?? null,
    impliedPct: card.impliedPct ?? null, avgAbsPct: card.avgAbsPct ?? null, priced: card.priced ?? null,
    scenarios: (card.scenarios || []).map(({ id, spyPct, stockPct, moves }) => ({ id, ...(spyPct != null ? { spyPct } : {}), ...(stockPct != null ? { stockPct } : {}), ...(moves ? { moves } : {}) })),
    ...(card.implied?.length ? { implied: card.implied } : {}),
    ...(card.expected ? { expected: { pct: card.expected.pct, basis: card.expected.basis, asOf: card.expected.asOf, scaledPct: card.expected.scaled?.pct ?? null } } : {}),
    ...(read?.text ? { read: read.text } : {}),
  };
}

// `prior`: the last event-desk.json (its list is `journal`) or { entries }.
// Until 2026-12-11 the bake passed the file while this read only `entries`,
// so every build started an empty journal and no event was ever measured.
export function updateEventJournal(prior, { cards = [], reads = {}, nowIso, todayEt, bars = {}, odds = null, chains = {} } = {}) {
  const nowMs = Date.parse(nowIso || "") || Date.now();
  const kept = Array.isArray(prior?.entries) ? prior.entries : Array.isArray(prior?.journal) ? prior.journal : [];
  const byId = new Map(kept.filter((e) => e?.id).map((e) => [e.id, { ...e }]));
  let predicted = 0, filled = 0;
  // A company event that left the desk before its day was postponed or
  // cancelled: nothing to measure.
  const onDesk = new Set(cards.map((c) => c.id));
  for (const e of [...byId.values()]) {
    if (e.kind === "company" && !onDesk.has(e.id) && (eventStartMs(e.date, e.time || "09:30") ?? 0) > nowMs) byId.delete(e.id);
  }
  // 1. Before the event: freeze what we said (the latest bake before it wins).
  for (const c of cards) {
    if (c.startMs == null || c.startMs <= nowMs) continue;
    const e = byId.get(c.id) || { id: c.id, kind: c.kind, label: c.label, date: c.date, time: c.time, ...(c.sym ? { sym: c.sym } : {}), ...(c.kind === "company" ? { syms: c.syms, sub: c.sub, title: c.title } : {}), repeatable: true, held: !!c.held };
    e.predicted = predictedOf(c, reads[c.id]);
    e.predictedAt = nowIso;
    byId.set(c.id, e);
    predicted++;
  }
  // 2. After it: the result and the moves, filled as the closes come in.
  const recent = Array.isArray(odds?.consensus?.recent) ? odds.consensus.recent : [];
  for (const e of byId.values()) {
    const start = eventStartMs(e.date, e.kind === "earnings" ? (e.time === "AM" ? "AM" : "PM") : (e.time || (e.kind === "company" ? "09:30" : MACRO_KINDS[e.kind]?.start)));
    if (start == null || start > nowMs) continue;
    if (!e.outcome) {
      if (e.kind === "earnings") {
        const ev = (chains[e.sym]?.earningsHx?.events || []).find((x) => Math.abs(daysBetween(x.date, e.date)) <= 3 && num(x.movePct) != null);
        if (ev) e.outcome = { surprisePct: r1(ev.surprisePct), movePct: r1(ev.movePct * 100), beyondImplied: num(e.predicted?.impliedPct) != null ? Math.abs(ev.movePct * 100) > e.predicted.impliedPct : null };
      } else if (MACRO_KINDS[e.kind]?.series) {
        const r = recent.find((x) => x.series === MACRO_KINDS[e.kind].series && Math.abs(daysBetween(x.release, e.date)) <= 1 && num(x.actual) != null);
        if (r) {
          const m = e.predicted?.market;
          e.outcome = { actual: num(r.actual), expected: num(r.expected), surprise: num(r.surprise), z: num(r.z),
            ...(m?.kind === "ladder" && num(m.lo) != null && num(m.hi) != null ? { insideRange: r.actual >= m.lo && r.actual <= m.hi } : {}) };
        }
      }
      if (e.outcome) { filled++; delete e.noPrint; }
    }
    // An earnings date that moved: no print near it 10 days on. The entry is
    // kept with what the desk said, marked, and never measured (its date was
    // not the event).
    if (e.kind === "earnings" && !e.outcome) {
      if (nowMs - start > 10 * dayMs) e.noPrint = true;
      continue;
    }
    const syms = e.kind === "earnings" ? [e.sym, "SPY"] : e.kind === "company" ? [...(e.syms || []), "SPY"] : ["SPY", "QQQ", "TLT"];
    // A company event at or after the close moves the next session.
    const after = e.kind === "earnings" ? e.time !== "AM" : e.kind === "company" && String(e.time || "") >= "16:00";
    e.moves ||= {};
    for (const s of syms) {
      const have = e.moves[s];
      if (have && have.after5Pct != null) continue;
      const mv = eventMoves(bars[s], e.date, { after });
      if (mv) { e.moves[s] = mv; filled++; }
    }
  }
  const cut = new Date(nowMs - EVENT_DESK_LIMITS.journalKeepDays * dayMs).toISOString().slice(0, 10);
  const entries = [...byId.values()].filter((e) => e.date >= cut).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id))).slice(-EVENT_DESK_LIMITS.journalMax);
  return { entries, predicted, filled, todayEt };
}

// Per kind: how many events are in, how often the actual landed inside the
// market's 80% range, the average absolute SPY (or stock) move on the day,
// and how often an earnings move beat the implied move.
export function journalSummary(entries = []) {
  const out = {};
  for (const e of entries) {
    if ((!e.outcome && !e.moves) || e.noPrint) continue;
    const k = e.kind;
    const s = (out[k] ||= { n: 0, inRange: [], dayAbs: [], beyond: [] });
    s.n++;
    if (typeof e.outcome?.insideRange === "boolean") s.inRange.push(e.outcome.insideRange);
    if (typeof e.outcome?.beyondImplied === "boolean") s.beyond.push(e.outcome.beyondImplied);
    const mv = e.kind === "earnings" ? e.moves?.[e.sym] : e.kind === "company" ? e.moves?.[e.syms?.[0]] : e.moves?.SPY;
    if (num(mv?.duringPct) != null) s.dayAbs.push(Math.abs(mv.duringPct));
  }
  const share = (a) => (a.length ? Math.round(a.filter(Boolean).length / a.length * 100) : null);
  return Object.fromEntries(Object.entries(out).map(([k, s]) => [k, { n: s.n, insideRangePct: share(s.inRange), insideRangeN: s.inRange.length, beyondImpliedPct: share(s.beyond), beyondImpliedN: s.beyond.length, avgAbsDayMovePct: s.dayAbs.length ? r2(mean(s.dayAbs)) : null }]));
}

// --- the file -----------------------------------------------------------------------

// Share unlocks (2026-12-22): each prospectus unlock step on the calendar in
// the next two weeks, from the calendar's market rows (lib/market-dates.mjs
// LOCKUP_SCHEDULES). A list beside the cards, not a card: the desk's cards,
// journal and suggestions stay earnings and macro. `held` marks a name Top
// Picks or an engine holds. No AI; changes no trade.
export function unlockRows({ calendar = null, held = new Set(), picks = new Set(), nowIso, daysAhead = EVENT_DESK_LIMITS.daysAhead } = {}) {
  // The US Eastern day, so a bake after 7 PM ET does not read tomorrow.
  const nowD = new Date(Date.parse(nowIso || "") || Date.now());
  const today = nowD.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const end = new Date(Date.parse(`${today}T12:00:00Z`) + daysAhead * 864e5).toISOString().slice(0, 10);
  const rows = [];
  for (const ev of calendar?.events || []) {
    if (ev?.type !== "market" || ev.subtype !== "lockup" || !ev.unlock?.prospectus || !ev.ipoSymbol) continue;
    if (!(ev.date >= today && ev.date <= end)) continue;
    const u = ev.unlock;
    rows.push({
      sym: ev.ipoSymbol, date: ev.date,
      daysOut: Math.round((Date.parse(`${ev.date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5),
      shares: u.shares ?? null, floatBefore: u.floatBefore ?? null, pctOfFloat: u.pctOfFloat ?? null,
      importance: ev.importance || null, rule: u.rule || null, ...(ev.estimate ? { estimate: true } : {}),
      held: held.has(ev.ipoSymbol), picked: picks.has(ev.ipoSymbol),
      source: ev.source || null, sourceUrl: ev.sourceUrl || null,
    });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.sym.localeCompare(b.sym));
}

export function dayUseOf(prior, today) { const d = prior?.days?.[today] || {}; return { usd: d.usd || 0, calls: d.calls || 0 }; }
export function buildEventDeskFile({ prior = null, cards, reads, journal, nowIso, today, usd = 0, calls = 0, unlocks = [], scorecard = null }) {
  const days = { ...(prior?.days || {}) };
  const d = (days[today] ||= { usd: 0, calls: 0 });
  d.usd = Math.round(((d.usd || 0) + usd) * 1e6) / 1e6; d.calls = (d.calls || 0) + calls;
  const keep = Object.keys(days).sort().slice(-12);
  return {
    v: EVENT_DESK_VERSION, builtAtIso: nowIso, cards,
    reads: Object.fromEntries(Object.entries(reads || {}).filter(([id]) => cards.some((c) => c.id === id))),
    journal: journal.entries, summary: journalSummary(journal.entries),
    unlocks: Array.isArray(unlocks) ? unlocks : [],
    ...(scorecard ? { scorecard } : {}),
    days: Object.fromEntries(keep.map((k) => [k, days[k]])),
  };
}
