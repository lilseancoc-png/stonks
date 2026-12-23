// O4 — CFTC Commitments of Traders, Traders in Financial Futures (futures only).
//
// Socrata dataset gpe5-46if on publicreporting.cftc.gov: one row per contract
// per report: weekly (Tuesday positions, published Friday 15:30 ET) until
// 2026-12-08, twice a week since (Monday positions published Wednesday,
// Wednesday positions published Friday, both 15:30 ET). Dealer / asset
// manager / leveraged fund / other reportable / non-reportable long and short
// contracts plus open interest. One query covers the tracked contracts over
// three years; once per ET day, plus up to two re-reads after a 15:30 ET
// release; 160 weekly steps kept per contract (`weeklyReads`). Free, no key
// (anonymous Socrata reads are rate-limited but a few queries a day are fine).

import { fetchJson, finite, round, carried, errorText, fetchedToday, zScore, percentileRank, isoDay } from "./util.mjs";

export const COT_URL = "https://publicreporting.cftc.gov/resource/gpe5-46if.json";
export const COT_WEEKS = 160;

// CFTC contract market codes. A code miss leaves that contract out (the
// query also carries the names so the first live build can be checked).
export const COT_CONTRACTS = Object.freeze([
  { id: "ES", code: "13874A", label: "E-mini S&P 500", match: /E-MINI S&P 500/i, exclude: /CONSOLIDATED|MICRO/i },
  { id: "NQ", code: "209742", label: "E-mini Nasdaq-100", match: /NASDAQ MINI|E-MINI NASDAQ/i, exclude: /CONSOLIDATED|MICRO/i },
  { id: "RTY", code: "239742", label: "E-mini Russell 2000", match: /RUSSELL E-MINI|E-MINI RUSSELL/i, exclude: /CONSOLIDATED|MICRO/i },
  { id: "VX", code: "1170E1", label: "VIX futures", match: /VIX FUTURES/i, exclude: /MINI/i },
  { id: "ZN", code: "043602", label: "10-year T-note", match: /UST 10Y NOTE|10-YEAR U\.S\. TREASURY/i, exclude: /ULTRA/i },
  { id: "ZT", code: "042601", label: "2-year T-note", match: /UST 2Y NOTE|2-YEAR U\.S\. TREASURY/i },
  { id: "DX", code: "098662", label: "US Dollar Index", match: /U\.?S\.? DOLLAR INDEX/i },
  { id: "6J", code: "097741", label: "Japanese yen", match: /JAPANESE YEN/i },
  { id: "6E", code: "099741", label: "Euro FX", match: /EURO FX/i, exclude: /CONSOLIDATED|CROSS/i },
]);

function net(row, longKey, shortKey) {
  const l = finite(row?.[longKey]);
  const s = finite(row?.[shortKey]);
  return l == null || s == null ? null : l - s;
}

export function cotRowRead(row) {
  return {
    date: isoDay(row?.report_date_as_yyyy_mm_dd),
    openInterest: finite(row?.open_interest_all),
    dealer: net(row, "dealer_positions_long_all", "dealer_positions_short_all"),
    assetMgr: net(row, "asset_mgr_positions_long", "asset_mgr_positions_short"),
    levFund: net(row, "lev_money_positions_long", "lev_money_positions_short"),
    other: net(row, "other_rept_positions_long", "other_rept_positions_short"),
    nonReport: net(row, "nonrept_positions_long_all", "nonrept_positions_short_all"),
    levLong: finite(row?.lev_money_positions_long),
    levShort: finite(row?.lev_money_positions_short),
    amLong: finite(row?.asset_mgr_positions_long),
    amShort: finite(row?.asset_mgr_positions_short),
  };
}

// The newest report, then back in steps of about a week, oldest first. With two
// reports a week the row before the newest is only two or five days old, so
// counting rows would call a two-day change "w/w" and let the 160-row "3-year"
// window shrink to a year and a half. A step is at least 6 days because a
// holiday can pull a weekly report one day forward; weekly rows all pass, so
// the history before 2026-12-14 reads exactly as it did.
export const COT_STEP_DAYS = 6;
export function weeklyReads(reads) {
  const out = [];
  let next = Infinity;
  for (let i = reads.length - 1; i >= 0; i--) {
    const day = Date.parse(`${reads[i].date}T00:00:00Z`) / 86400000;
    if (!Number.isFinite(day) || day > next) continue;
    out.push(reads[i]);
    next = day - COT_STEP_DAYS;
  }
  return out.reverse();
}

export function buildCotContract(def, rows) {
  const reads = rows.map(cotRowRead).filter((r) => r.date && r.openInterest != null).sort((a, b) => a.date.localeCompare(b.date));
  // Collapse duplicate report dates (the dataset occasionally carries a corrected row).
  const byDate = new Map();
  for (const r of reads) byDate.set(r.date, r);
  const list = weeklyReads([...byDate.values()]).slice(-COT_WEEKS);
  if (!list.length) return null;
  const latest = list[list.length - 1];
  const prev = list[list.length - 2] || null;
  const levSeries = list.map((r) => r.levFund);
  const amSeries = list.map((r) => r.assetMgr);
  const pctOi = (v) => (v != null && latest.openInterest > 0 ? round((v / latest.openInterest) * 100, 1) : null);
  return {
    id: def.id,
    label: def.label,
    code: def.code,
    asOf: latest.date,
    openInterest: latest.openInterest,
    oiChange: prev ? latest.openInterest - prev.openInterest : null,
    groups: {
      dealer: { net: latest.dealer, change: prev ? latest.dealer - prev.dealer : null, pctOi: pctOi(latest.dealer) },
      assetMgr: { net: latest.assetMgr, change: prev ? latest.assetMgr - prev.assetMgr : null, pctOi: pctOi(latest.assetMgr), long: latest.amLong, short: latest.amShort, z3y: zScore(latest.assetMgr, amSeries.slice(0, -1)), pct3y: percentileRank(latest.assetMgr, amSeries.slice(0, -1)) },
      levFund: { net: latest.levFund, change: prev ? latest.levFund - prev.levFund : null, pctOi: pctOi(latest.levFund), long: latest.levLong, short: latest.levShort, z3y: zScore(latest.levFund, levSeries.slice(0, -1)), pct3y: percentileRank(latest.levFund, levSeries.slice(0, -1)) },
      other: { net: latest.other, change: prev ? latest.other - prev.other : null, pctOi: pctOi(latest.other) },
      nonReport: { net: latest.nonReport, change: prev ? latest.nonReport - prev.nonReport : null, pctOi: pctOi(latest.nonReport) },
    },
    // [date, levFundNet, assetMgrNet, dealerNet, openInterest]
    history: list.map((r) => [r.date, r.levFund, r.assetMgr, r.dealer, r.openInterest]),
  };
}

// A report lands at 15:30 ET on Wednesday (Monday's positions) and on Friday
// (Wednesday's positions); a holiday can push one to the next session. The
// once-a-day guard would keep a morning read until the next day, and over a
// weekend until Monday (review 2026-11-22). From 15:35 ET a read that lacks the
// report due by then is read again, until one taken at or after 16:05 ET: the
// 15:30 and 16:10 ET bakes both get a try, in case the dataset updates a few
// minutes late.
export const COT_RELEASE_ET_MINUTES = 15 * 60 + 35;
export const COT_REREAD_UNTIL_ET_MINUTES = 16 * 60 + 5;

function etParts(iso) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

// Days back from today to the positions day of the newest report due.
const COT_DUE_DAYS_BACK = Object.freeze({ Mon: 5, Tue: 6, Wed: 2, Thu: 3, Fri: 2 });

export function cotReleaseReread(base, todayEt, nowIso) {
  const now = etParts(nowIso);
  const back = COT_DUE_DAYS_BACK[now?.weekday];
  if (!back || now.date !== todayEt || now.minutes < COT_RELEASE_ET_MINUTES) return false;
  const due = new Date(Date.parse(`${todayEt}T12:00:00Z`) - back * 86400000).toISOString().slice(0, 10);
  if (typeof base?.asOf === "string" && base.asOf.slice(0, 10) >= due) return false;
  const was = etParts(base?.fetchedAt);
  return !was || was.date !== todayEt || was.minutes < COT_REREAD_UNTIL_ET_MINUTES;
}

export async function fetchCot({ prior, todayEt, nowIso = new Date().toISOString(), fetchImpl = fetchJson } = {}) {
  const base = prior && typeof prior === "object" ? prior : {};
  if (fetchedToday(base, todayEt) && !cotReleaseReread(base, todayEt, nowIso)) return { ...base, carriedForward: false };
  const since = new Date(Date.parse(`${todayEt}T00:00:00Z`) - (COT_WEEKS + 4) * 7 * 86400000).toISOString().slice(0, 10);
  const codes = COT_CONTRACTS.map((c) => `'${c.code}'`).join(",");
  const where = `report_date_as_yyyy_mm_dd >= '${since}T00:00:00.000' AND cftc_contract_market_code in(${codes})`;
  const select = [
    "report_date_as_yyyy_mm_dd", "market_and_exchange_names", "cftc_contract_market_code", "open_interest_all",
    "dealer_positions_long_all", "dealer_positions_short_all", "asset_mgr_positions_long", "asset_mgr_positions_short",
    "lev_money_positions_long", "lev_money_positions_short", "other_rept_positions_long", "other_rept_positions_short",
    "nonrept_positions_long_all", "nonrept_positions_short_all",
  ].join(",");
  const url = `${COT_URL}?$select=${encodeURIComponent(select)}&$where=${encodeURIComponent(where)}&$order=report_date_as_yyyy_mm_dd&$limit=5000`;
  try {
    const rows = await fetchImpl(url);
    if (!Array.isArray(rows) || !rows.length) throw new Error("no rows for the tracked contract codes");
    const contracts = {};
    const names = {};
    for (const def of COT_CONTRACTS) {
      let mine = rows.filter((r) => String(r?.cftc_contract_market_code || "").trim() === def.code);
      if (def.exclude) mine = mine.filter((r) => !def.exclude.test(String(r?.market_and_exchange_names || "")));
      if (!mine.length) continue;
      const built = buildCotContract(def, mine);
      if (built) {
        contracts[def.id] = built;
        names[def.id] = String(mine[mine.length - 1]?.market_and_exchange_names || "").trim();
      }
    }
    if (!Object.keys(contracts).length) throw new Error("rows returned but none matched a tracked contract");
    const asOf = Object.values(contracts).map((c) => c.asOf).sort().pop();
    return {
      ok: true, stale: false, carriedForward: false, error: null,
      fetchedAt: nowIso, fetchedDate: todayEt, asOf,
      names,
      contracts,
      note: "Two reports a week: Monday positions published Wednesday and Wednesday positions published Friday, both 15:30 ET. Changes are against the report about a week earlier. Leveraged funds are hedge funds and CTAs; asset managers are pension / mutual funds; dealers are the sell side taking the other side. Net = long minus short contracts.",
    };
  } catch (err) {
    return carried(base, errorText(err), nowIso);
  }
}
