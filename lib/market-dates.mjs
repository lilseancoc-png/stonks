// Market-structure dates for the Calendar and the .ics feed (2026-11-07).
//
// Rule-based dates that explain many "pin" and "flush" sessions:
//   - monthly options expiration (the third Friday; the Thursday before when
//     that Friday is an exchange holiday),
//   - quarterly "triple witching" (the March / June / September / December
//     expiration, when index futures and options expire together),
//   - the S&P 500 quarterly rebalance (takes effect after the close on the
//     same third Friday),
//   - the Nasdaq-100 annual reconstitution (after the close on the third
//     Friday of December),
//   - VIX options and futures expiration (the Wednesday 30 days before the
//     next month's third-Friday S&P 500 expiration; when that Friday is a
//     holiday, 30 days before the business day ahead of it),
//   - estimated IPO lockup ends (about 180 days after a sizable listing, the
//     next trading day when that lands on a closed day; an estimate, the
//     prospectus sets the real date),
//   - real share-unlock steps from a prospectus's lock-up release table
//     (LOCKUP_SCHEDULES, hand kept; 2026-12-22). A name in that table never
//     gets the 180-day estimate.
//
// Pure and deterministic: no network, no AI. Dates only resolve inside years
// lib/us-equity-calendar.mjs knows, so an unknown year yields nothing rather
// than a guessed session. Events carry type 'market' and never a `symbol`
// field (calendarEventsForUniverse would drop an IPO ticker outside the
// tracked universe); the listing's ticker rides in `ipoSymbol`.

import { sessionForDate } from "./us-equity-calendar.mjs";

export const MARKET_DATES_VERSION = 3;
// A listing must be at least this big for its lockup to matter to the tape.
export const LOCKUP_MIN_RAISED = 100e6;
export const LOCKUP_MIN_MCAP = 1e9;
export const LOCKUP_DAYS = 180;

const DAY_MS = 86400000;
const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// Third Friday of a month (1-based month).
export function thirdFriday(year, month) {
  const dow15 = new Date(Date.UTC(year, month - 1, 15)).getUTCDay();
  return iso(year, month, 15 + ((5 - dow15 + 7) % 7));
}

// The trading day on or before `date` (null for a year the calendar does not know).
export function onOrBeforeTradingDay(date) {
  let d = date;
  for (let i = 0; i < 7; i++) {
    const s = sessionForDate(d);
    if (!s) return null;
    if (s.open) return d;
    d = addDays(d, -1);
  }
  return null;
}

// The trading day on or after `date` (null for a year the calendar does not know).
export function onOrAfterTradingDay(date) {
  let d = date;
  for (let i = 0; i < 7; i++) {
    const s = sessionForDate(d);
    if (!s) return null;
    if (s.open) return d;
    d = addDays(d, 1);
  }
  return null;
}

// Monthly expiration session for a month: the third Friday, or the trading
// day before it when that Friday is a holiday (Juneteenth: 2026-06-19 and,
// observed, 2027-06-18).
export function monthlyExpiration(year, month) {
  return onOrBeforeTradingDay(thirdFriday(year, month));
}

// VIX expiration in a month: 30 days before the FOLLOWING month's S&P 500
// expiration (usually a Wednesday; Cboe counts back from the business day
// before the third Friday when that Friday is a holiday, so May 2026 and May
// 2027 expire on a Tuesday); the trading day before when that day is closed.
export function vixExpiration(year, month) {
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  const spx = monthlyExpiration(ny, nm);
  if (!spx) return null;
  return onOrBeforeTradingDay(addDays(spx, -30));
}

function event(kind, date, title, detail, importance, extra = {}) {
  return {
    type: "market",
    subtype: kind,
    date,
    title,
    detail,
    importance,
    source: extra.source || "Exchange rules",
    sourceKey: "market-dates",
    ...(extra.sourceUrl ? { sourceUrl: extra.sourceUrl } : {}),
    ...(extra.time ? { time: extra.time } : {}),
    ...(extra.ipoSymbol ? { ipoSymbol: extra.ipoSymbol } : {}),
    ...(extra.estimate ? { estimate: true } : {}),
    ...(extra.unlock ? { unlock: extra.unlock } : {}),
  };
}

// --- prospectus share-unlock tables (2026-12-22) ------------------------------
//
// Hand kept from a company's final prospectus (424B4) lock-up release table:
// each step says from when up to how many more locked shares may be sold.
// The counts are ceilings ("up to"); holders may sell less, and the
// underwriters may release shares early. Steps tied to a results release
// are dated from the calendar's earnings date for that period and carry
// `estimate: true` until then (the company can still move the date).
//
// Step kinds:
//   { day: N }                     the Nth calendar day after the prospectus
//                                  date (the next trading day if closed)
//   { after: P, fullTradingDay: N } the Nth full trading day after period P's
//                                  results (a release before the open counts
//                                  its own day as the first)
//   { after: P, day: N }           the Nth calendar day after P's results
//   orCloseOfDay: N                the earlier of the above and the session
//                                  after the close of the Nth day after the
//                                  prospectus date
//
// ANT (Anthropic): prospectus dated 2026-11-18, listed 2026-11-19, 980M
// Class A shares sold. The table was checked on 2026-12-22 against two
// reports that quote the 424B4's table (ValueAdd VC and Money365); the SEC
// copy itself is too long to read whole from the build sandbox. The four
// dated steps check out by arithmetic: Nov 18 + 27 = Dec 15, + 48 = Jan 5,
// + 62 = Jan 19, + 76 = Feb 2. Add a row only from a prospectus table.
export const LOCKUP_SCHEDULES_VERSION = 1;
export const LOCKUP_SCHEDULES = Object.freeze({
  ANT: Object.freeze({
    name: "Anthropic",
    prospectusDate: "2026-11-18",
    listed: "2026-11-19",
    ipoShares: 980e6,
    source: "Anthropic final prospectus (424B4), lock-up release table",
    sourceUrl: "https://www.sec.gov/Archives/edgar/data/2130357/000162828026074944/anthropicpbc-424b4.htm",
    checked: "2026-12-22",
    // A report date counts as that period's results only inside its window.
    results: Object.freeze({
      FY2026: Object.freeze(["2027-01-15", "2027-04-15"]),
      "Q1 2027": Object.freeze(["2027-04-16", "2027-07-15"]),
      "Q2 2027": Object.freeze(["2027-07-16", "2027-10-15"]),
      "Q3 2027": Object.freeze(["2027-10-16", "2028-01-31"]),
    }),
    steps: Object.freeze([
      { day: 1, shares: 315e6, rule: "the first trading day after the prospectus date" },
      { day: 27, shares: 303e6, rule: "the 27th day after the prospectus date" },
      { day: 48, shares: 303e6, rule: "the 48th day after the prospectus date" },
      { day: 62, shares: 353e6, rule: "the 62nd day after the prospectus date" },
      { day: 76, shares: 353e6, rule: "the 76th day after the prospectus date" },
      { after: "FY2026", fullTradingDay: 2, shares: 1.7e9, rule: "the second full trading day after the FY2026 results" },
      { after: "FY2026", day: 13, shares: 480e6, rule: "the 13th day after the FY2026 results" },
      { after: "FY2026", day: 27, shares: 480e6, rule: "the 27th day after the FY2026 results" },
      { after: "FY2026", day: 41, shares: 480e6, rule: "the 41st day after the FY2026 results" },
      { after: "FY2026", day: 55, shares: 480e6, rule: "the 55th day after the FY2026 results" },
      { after: "FY2026", day: 69, shares: 480e6, rule: "the 69th day after the FY2026 results" },
      { after: "Q1 2027", fullTradingDay: 2, orCloseOfDay: 180, shares: 3.0e9, rule: "the earlier of the second full trading day after the Q1 2027 results and the close of the 180th day" },
      { after: "Q1 2027", day: 34, shares: 447e6, rule: "the 34th day after the Q1 2027 results" },
      { after: "Q1 2027", day: 48, shares: 447e6, rule: "the 48th day after the Q1 2027 results" },
      { after: "Q1 2027", day: 62, shares: 447e6, rule: "the 62nd day after the Q1 2027 results" },
      { after: "Q1 2027", day: 76, shares: 447e6, rule: "the 76th day after the Q1 2027 results" },
      { after: "Q2 2027", fullTradingDay: 2, shares: 558e6, rule: "the second full trading day after the Q2 2027 results" },
      { after: "Q2 2027", day: 27, shares: 502e6, rule: "the 27th day after the Q2 2027 results" },
      { after: "Q2 2027", day: 41, shares: 502e6, rule: "the 41st day after the Q2 2027 results" },
      { after: "Q2 2027", day: 55, shares: 502e6, rule: "the 55th day after the Q2 2027 results" },
      { after: "Q2 2027", day: 69, shares: 502e6, rule: "the 69th day after the Q2 2027 results" },
      { after: "Q2 2027", day: 83, shares: 502e6, rule: "the 83rd day after the Q2 2027 results" },
      { after: "Q3 2027", fullTradingDay: 2, orCloseOfDay: 365, shares: 1.9e9, rule: "the earlier of the second full trading day after the Q3 2027 results and the close of the 365th day" },
    ].map((x) => Object.freeze(x))),
  }),
});

// The Nth full trading day after a results release on `date`. A release
// before the open (`session` AM) leaves that day's whole session after it,
// so the day itself counts as the first; otherwise counting starts the next
// session. Null for a year the exchange calendar does not know.
export function fullTradingDayAfter(date, session, n) {
  const first = sessionForDate(date);
  if (!first || !(n >= 1)) return null;
  let count = 0;
  let d = date;
  if (first.open && /^(?:AM|BMO)$/i.test(String(session || ""))) {
    count = 1;
    if (count === n) return d;
  }
  for (let i = 0; i < 40; i++) {
    d = addDays(d, 1);
    const s = sessionForDate(d);
    if (!s) return null;
    if (s.open && ++count === n) return d;
  }
  return null;
}

// The trading session after the close of `date` (or the next one open).
function sessionAfterClose(date) {
  const next = addDays(date, 1);
  return onOrAfterTradingDay(next);
}

const fmtShares = (n) => (n >= 1e9 ? `${(Math.round(n / 1e8) / 10).toString()}B` : `${Math.round(n / 1e6)}M`);
// How big an unlock is against the shares that could already trade before
// it (the listing plus every earlier step's ceiling): a tenth or more is
// high, 3% or more medium.
export function unlockImportance(pctOfFloat) {
  return pctOfFloat >= 10 ? "high" : pctOfFloat >= 3 ? "medium" : "low";
}

// Every step of a symbol's table with its date (null while the results date
// it hangs on is unknown). `results`: { date, session } of the company's
// next (or latest) report from the calendar; it is matched to a period by
// the period's window.
export function lockupStepsFor(symbol, { results = [] } = {}) {
  const sch = LOCKUP_SCHEDULES[symbol];
  if (!sch) return [];
  const reports = (Array.isArray(results) ? results : [results]).filter((r) => r && /^\d{4}-\d{2}-\d{2}$/.test(r.date || ""));
  const reportFor = (period) => {
    const w = sch.results?.[period];
    if (!w) return null;
    return reports.find((r) => r.date >= w[0] && r.date <= w[1]) || null;
  };
  let floatBefore = sch.ipoShares || 0;
  return sch.steps.map((st, i) => {
    let date = null, estimate = false, report = null, latest = false;
    if (st.after) {
      report = reportFor(st.after);
      if (report) {
        date = st.fullTradingDay ? fullTradingDayAfter(report.date, report.session, st.fullTradingDay) : onOrAfterTradingDay(addDays(report.date, st.day));
        estimate = true;
      }
      if (st.orCloseOfDay) {
        // "The earlier of": the day-N close is a fixed latest date. Used, it
        // is not an estimate, but it can still come earlier when the results
        // land first (`latest`).
        const cap = sessionAfterClose(addDays(sch.prospectusDate, st.orCloseOfDay));
        if (cap && (!date || cap < date)) { date = cap; estimate = false; latest = !report; }
      }
    } else {
      date = onOrAfterTradingDay(addDays(sch.prospectusDate, st.day));
    }
    const pctOfFloat = floatBefore > 0 ? Math.round((st.shares / floatBefore) * 1000) / 10 : null;
    const row = { n: i + 1, date, shares: st.shares, floatBefore, pctOfFloat, rule: st.rule, ...(st.after ? { after: st.after } : {}), ...(report ? { resultsDate: report.date, resultsSession: report.session || null } : {}), ...(estimate ? { estimate: true } : {}), ...(latest ? { latest: true } : {}) };
    floatBefore += st.shares;
    return row;
  });
}

function lockupEvents(symbol, inWindow, results) {
  const sch = LOCKUP_SCHEDULES[symbol];
  const out = [];
  for (const st of lockupStepsFor(symbol, { results })) {
    if (!inWindow(st.date)) continue;
    const pct = st.pctOfFloat;
    const sizeText = pct != null ? `, about ${pct}% of the ${fmtShares(st.floatBefore)} that could already trade` : "";
    out.push(event("lockup", st.date,
      `${symbol} share unlock: up to ${fmtShares(st.shares)} more shares may be sold`,
      `${sch.name} prospectus: from ${st.rule}${st.resultsDate ? ` (results on ${st.resultsDate}${st.estimate ? "; moves if that date moves" : ""})` : ""}${st.latest ? ` (no later than this; earlier if the ${st.after} results come first)` : ""}. Up to ${fmtShares(st.shares)} locked shares${sizeText}. A ceiling: holders may sell less.`,
      unlockImportance(pct ?? 0),
      { ipoSymbol: symbol, estimate: !!st.estimate, source: sch.source, sourceUrl: sch.sourceUrl,
        unlock: { step: st.n, shares: st.shares, floatBefore: st.floatBefore, pctOfFloat: pct, rule: st.rule, prospectus: true, checked: sch.checked } }));
  }
  return out;
}

// The engines' unlock gate feed (2026-12-22): for each name, the nearest
// prospectus unlock step on the calendar from today through `sessionsBefore`
// trading sessions ahead (0 = today). Only prospectus steps (never the
// 180-day estimate); the gate itself (lib/engines/config.mjs unlockBlock)
// acts on a tenth or more of the shares trading.
export function unlockGateFeed(events, todayIso, { sessionsBefore = 2 } = {}) {
  const today = String(todayIso || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return {};
  const out = {};
  for (const ev of Array.isArray(events) ? events : []) {
    if (ev?.type !== "market" || ev.subtype !== "lockup" || !ev.unlock?.prospectus || !ev.ipoSymbol) continue;
    if (!(ev.date >= today)) continue;
    let n = 0, d = today, ok = ev.date === today;
    while (!ok && n < sessionsBefore) {
      d = addDays(d, 1);
      const s = sessionForDate(d);
      if (!s) break;
      if (s.open) n += 1;
      if (d === ev.date) ok = true;
    }
    if (!ok) continue;
    const row = { date: ev.date, sessionsOut: ev.date === today ? 0 : n, shares: ev.unlock.shares ?? null, pctOfFloat: ev.unlock.pctOfFloat ?? null, importance: ev.importance || null, ...(ev.estimate ? { estimate: true } : {}) };
    const prior = out[ev.ipoSymbol];
    if (!prior || row.date < prior.date) out[ev.ipoSymbol] = row;
  }
  return out;
}

// Rows from ipo-credit.json's ipos.byQuarter[].items ({ date, symbol, name,
// raised, mcap }). Only sizable listings count; SPAC shells are skipped.
export function ipoListingsFrom(ipoCredit) {
  const out = [];
  for (const q of ipoCredit?.ipos?.byQuarter || []) {
    for (const it of Array.isArray(q?.items) ? q.items : []) {
      if (!it || !/^\d{4}-\d{2}-\d{2}$/.test(it.date || "") || !it.symbol) continue;
      if (it.spac || /acquisition corp|capital corp|spac/i.test(String(it.name || ""))) continue;
      out.push({ date: it.date, symbol: String(it.symbol).toUpperCase(), name: it.name || it.symbol, raised: Number(it.raised) || null, mcap: Number(it.mcap) || null });
    }
  }
  return out;
}

// All market-structure events whose date falls in [startMs, cutoffMs].
// `results`: { SYM: [{ date, session }] } report dates from the calendar,
// for the unlock steps that hang on a results release.
export function marketStructureCalendarEvents(startMs, cutoffMs, { ipos = [], results = {} } = {}) {
  if (!Number.isFinite(startMs) || !Number.isFinite(cutoffMs) || cutoffMs < startMs) return [];
  const startIso = new Date(startMs).toISOString().slice(0, 10);
  const endIso = new Date(cutoffMs).toISOString().slice(0, 10);
  const inWindow = (d) => d && d >= startIso && d <= endIso;
  const events = [];
  const first = new Date(startMs);
  let y = first.getUTCFullYear(), m = first.getUTCMonth() + 1;
  for (let i = 0; i < 26; i++) {
    const opex = monthlyExpiration(y, m);
    const vix = vixExpiration(y, m);
    // A month's VIX date can fall before its monthly expiration, so stop only
    // once both are past the window.
    if (opex && opex > endIso && (!vix || vix > endIso)) break;
    if (inWindow(opex)) {
      const quarterly = m % 3 === 0;
      const name = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
      if (quarterly) {
        events.push(event("witching", opex,
          `Quarterly options expiration ("triple witching")`,
          `Stock options, index options and index futures all expire. Volume runs heavy and prices can pin near big strikes into the close.`,
          "high", { time: "16:00 ET" }));
        events.push(event("sp-rebalance", opex,
          "S&P 500 quarterly rebalance takes effect after the close",
          "Index funds trade at the close to match new share counts and any additions or removals, announced about two weeks earlier.",
          "medium", { time: "16:00 ET", source: "S&P Dow Jones Indices", sourceUrl: "https://www.spglobal.com/spdji/en/governance/index-policies/" }));
        if (m === 12) {
          events.push(event("ndx-recon", opex,
            "Nasdaq-100 annual reconstitution takes effect after the close",
            "The yearly reset of the Nasdaq-100 list; names that join or leave see heavy closing trades.",
            "medium", { time: "16:00 ET", source: "Nasdaq", sourceUrl: "https://indexes.nasdaqomx.com/" }));
        }
      } else {
        events.push(event("opex", opex,
          `Monthly options expiration (${name})`,
          "The standard monthly stock and index options expire. Big open-interest strikes can pull prices toward them into the close.",
          "medium", { time: "16:00 ET" }));
      }
    }
    if (inWindow(vix)) {
      events.push(event("vix-expiry", vix,
        "VIX options and futures expire",
        "Settles on the morning S&P 500 option prices. Volatility hedges roll around this date.",
        "low", { time: "09:30 ET", source: "Cboe", sourceUrl: "https://www.cboe.com/tradable_products/vix/" }));
    }
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  // Real unlock steps first; a name with a prospectus table never gets the
  // 180-day estimate below.
  const seen = new Set(Object.keys(LOCKUP_SCHEDULES));
  for (const sym of Object.keys(LOCKUP_SCHEDULES)) events.push(...lockupEvents(sym, inWindow, results?.[sym] || []));
  for (const row of Array.isArray(ipos) ? ipos : []) {
    const big = (row.raised != null && row.raised >= LOCKUP_MIN_RAISED) || (row.mcap != null && row.mcap >= LOCKUP_MIN_MCAP);
    if (!big || seen.has(row.symbol)) continue;
    // Insiders may sell from day 180; a weekend or holiday pushes that to
    // the next session, never back to a day they still could not.
    const end = onOrAfterTradingDay(addDays(row.date, LOCKUP_DAYS));
    if (!inWindow(end)) continue;
    seen.add(row.symbol);
    events.push(event("lockup", end,
      `${row.symbol} IPO lockup likely ends (estimate)`,
      `${row.name || row.symbol} listed ${row.date}. Insiders usually may sell about ${LOCKUP_DAYS} days after an IPO; the prospectus sets the real date.`,
      "low", { ipoSymbol: row.symbol, estimate: true, source: "Estimated from the IPO date" }));
  }
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.subtype.localeCompare(b.subtype)));
  return events;
}
