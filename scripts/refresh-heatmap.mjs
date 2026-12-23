// Hourly refresh for data/heatmap.json.
//
// The daily build (scripts/build.mjs) bakes the full payload — names,
// sectors, industries, market caps, and the close-to-close % move. That
// % move goes stale within a single trading session, so this script runs
// hourly during US market hours, pulls live quotes for every ticker in
// one batched yahoo-finance2 call, and rewrites data/heatmap.json with
// fresh `ch` (regularMarketChangePercent), `sp` (regularMarketPrice), and
// longer-period returns re-marked from their existing historical baselines.
//
// Everything else — sector, industry, market cap, name — is preserved
// from the prior file. Market cap could be refreshed from the quote too
// (Yahoo returns it on most equities), but it doesn't move enough hour
// to hour to be worth the extra schema-handling complexity, and the
// nightly bake catches drift.
//
// If a quote is missing for a symbol (Yahoo flake, delisted, ticker
// renamed), that row keeps its prior `ch`/`sp` so the tile doesn't blank
// out. The next nightly bake fixes the stale row outright.
//
// Invoked by .github/workflows/heatmap.yml at the top of every market
// hour. Adds zero AI cost — quotes are a pure Yahoo call.

import { writeFile, readFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YahooFinance from "yahoo-finance2";
import { yahooClientWithBreaker } from "../lib/yahoo-session.mjs";
import { TICKERS, SECTORS, computeSectorRotation } from "./build.mjs";
import { cumFracExpected, etMinutesSinceOpen } from "../lib/volume-flags.mjs";
import { updatePremarketMovers } from "../lib/premarket-movers.mjs";
import { refreshWideIntraday, wideSymbols, unusualSymbols, WIDE_TIER_KEY } from "../lib/wide-tier.mjs";
import { SECTOR_GROUP_ORDER } from "../lib/sector-groups.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DATA_DIR = resolve(ROOT, "data");
const HEATMAP_FILE = "heatmap.json";
const VOLUME_FLAGS_FILE = "volume-flags.json";
const MARKET_ANALYSIS_FILE = "market-analysis.json";

// EOD recap — after the close, the day's per-sector aggregates (cap-weighted
// move, leaders, laggards) are stamped into heatmap.json as a numbers-only
// recap with a deterministic headline. No AI: the written closing story is
// the 16:10 ET Market brief, which reads this block (2026-10-26, replacing a
// separate Flash-Lite recap that could tell a different story ten minutes
// earlier).
// Only generate after the 16:00 ET closing bell — earlier refreshes are
// intra-session and don't yet represent "what happened today". The hourly
// cron's last fire of the day is 16:00 ET, which by the time the runner
// boots + Yahoo responds typically lands 16:01-16:05 ET (marketState=POST).
const EOD_TRIGGER_ET_HOUR = 16;
// Per-sector cap on leaders/laggards listed in the recap.
const EOD_SECTOR_PICKS = 3;

// Mirror the desktop-UA shim used in lib/yahoo.mjs and scripts/build.mjs
// so the consent-cookie + crumb handshake works from a GitHub runner.
const yahooRaw = new YahooFinance({
  suppressNotices: ["yahooSurvey"],
  validation: { logErrors: false },
  fetchOptions: {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    },
  },
});
// Lockout breaker (lib/yahoo-session.mjs): a failed crumb request no longer
// fails every later call in this run; after repeated crumb/429 errors it
// pauses, starts a fresh session and probes once.
const { client: yahooFinance } = yahooClientWithBreaker(yahooRaw, { label: "Yahoo", threshold: 2, pauseMs: 30_000 });

// yahoo-finance2's quote() can take a batch but starts to throttle past
// ~50–60 symbols per call. Splitting keeps each request comfortably below
// the throttle line and lets a partial failure (e.g. one bad symbol)
// drop just that chunk rather than the whole sweep.
const CHUNK_SIZE = 50;
const CHUNK_DELAY_MS = 250;

const QUOTE_FIELDS = [
  "regularMarketPrice",
  "regularMarketPreviousClose",
  "regularMarketChangePercent",
  "regularMarketVolume",
  "marketState",
  "marketCap",
  "preMarketPrice",
  "postMarketPrice",
  // The wide list keeps a stale row (no close for the latest session) out of
  // its counts until a quote dated after that row's last close arrives.
  "regularMarketTime",
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchQuotesChunked(symbols) {
  const out = {};
  for (let i = 0; i < symbols.length; i += CHUNK_SIZE) {
    const chunk = symbols.slice(i, i + CHUNK_SIZE);
    try {
      const r = await yahooFinance.quote(chunk, { fields: QUOTE_FIELDS });
      const list = Array.isArray(r) ? r : r ? [r] : [];
      for (const q of list) {
        if (!q || !q.symbol) continue;
        out[q.symbol] = q;
      }
    } catch (err) {
      console.warn(
        `[heatmap] chunk failed (${chunk[0]}…${chunk[chunk.length - 1]}): ${String(err?.message || err)}`,
      );
    }
    if (i + CHUNK_SIZE < symbols.length) await sleep(CHUNK_DELAY_MS);
  }
  return out;
}

// YYYY-MM-DD in America/New_York. Stable across DST shifts unlike a raw
// UTC slice. Used to date-stamp the EOD summary so we generate at most once
// per ET trading day and the morning daily build can decide whether to keep
// the prior session's recap.
function etDateKey(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    // 2-digit day so single-digit days zero-pad (2026-05-03, not 2026-05-3) and
    // these keys compare equal to the scanners'/volume-flags' ET date keys.
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}

function etHour(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York",
    hour: "2-digit", hour12: false,
  }).formatToParts(d);
  const h = parts.find((p) => p.type === "hour");
  return h ? Number(h.value) : -1;
}

// Aggregate the refreshed tickers into the shape the EOD prompt needs:
// per-sector cap-weighted avg %, top movers, top laggards, plus a tape-wide
// up/down/flat count. Sectors are sorted descending by cap-weighted move so
// the AI's narrative reads like a market-recap (winners first).
function computeEodSectorStats(tickers) {
  const sectorMap = new Map();
  let up = 0, down = 0, flat = 0;
  let totalCh = 0;
  let weightedCh = 0;
  let totalMc = 0;
  for (const t of tickers) {
    if (!isFinite(t.ch)) continue;
    if (t.ch > 0.05) up++;
    else if (t.ch < -0.05) down++;
    else flat++;
    totalCh += t.ch;
    if (isFinite(t.mc) && t.mc > 0) {
      weightedCh += t.ch * t.mc;
      totalMc += t.mc;
    }
    const key = t.s || "Other";
    if (!sectorMap.has(key)) sectorMap.set(key, []);
    sectorMap.get(key).push(t);
  }
  const sectors = [];
  for (const [name, rows] of sectorMap.entries()) {
    const sorted = rows.slice().sort((a, b) => b.ch - a.ch);
    let sumCh = 0, sumWeighted = 0, sumMc = 0;
    for (const r of sorted) {
      sumCh += r.ch;
      if (isFinite(r.mc) && r.mc > 0) {
        sumWeighted += r.ch * r.mc;
        sumMc += r.mc;
      }
    }
    const avg = sorted.length ? sumCh / sorted.length : 0;
    const avgWeighted = sumMc > 0 ? sumWeighted / sumMc : avg;
    // Bucket by sign so a small sector (≤ 2×EOD_SECTOR_PICKS tickers) doesn't
    // have the same names show up in both rows, and so a slightly-positive
    // ticker never gets rendered as a red laggard.
    const leaders = sorted.filter((r) => r.ch > 0).slice(0, EOD_SECTOR_PICKS).map((r) => ({ t: r.t, ch: r.ch }));
    const negatives = sorted.filter((r) => r.ch < 0);
    const laggards = negatives.slice(-EOD_SECTOR_PICKS).reverse().map((r) => ({ t: r.t, ch: r.ch }));
    sectors.push({
      name,
      count: sorted.length,
      avgChange: avg,
      avgChangeWeighted: avgWeighted,
      leaders,
      laggards,
    });
  }
  sectors.sort((a, b) => b.avgChangeWeighted - a.avgChangeWeighted);
  const stats = {
    up, down, flat,
    avgChange: tickers.length ? totalCh / tickers.length : 0,
    avgChangeWeighted: totalMc > 0 ? weightedCh / totalMc : 0,
  };
  return { stats, sectors };
}

function eodFmtPct(p) {
  return (p >= 0 ? "+" : "") + p.toFixed(2) + "%";
}

// Deterministic recap: the tape counts plus the strongest and weakest groups.
// Sector text stays empty; the heatmap shows each group's numbers and movers.
function buildEodSummary(dateKey, generatedAtIso, stats, sectors) {
  const ranked = sectors.filter((s) => Number.isFinite(s.avgChangeWeighted));
  const lead = ranked[0] || null;
  const lag = ranked.length > 1 ? ranked[ranked.length - 1] : null;
  const parts = [`${stats.up} up, ${stats.down} down${stats.flat ? `, ${stats.flat} flat` : ""}; cap-weighted ${eodFmtPct(stats.avgChangeWeighted)}.`];
  if (lead) parts.push(`Leading: ${lead.name} ${eodFmtPct(lead.avgChangeWeighted)}.`);
  if (lag) parts.push(`Lagging: ${lag.name} ${eodFmtPct(lag.avgChangeWeighted)}.`);
  return {
    date: dateKey,
    generatedAtIso,
    headline: parts.join(" "),
    stats: {
      up: stats.up,
      down: stats.down,
      flat: stats.flat,
      avgChange: Math.round(stats.avgChange * 100) / 100,
      avgChangeWeighted: Math.round(stats.avgChangeWeighted * 100) / 100,
    },
    sectors: sectors.map((s) => ({
      name: s.name,
      count: s.count,
      avgChange: Math.round(s.avgChange * 100) / 100,
      avgChangeWeighted: Math.round(s.avgChangeWeighted * 100) / 100,
      leaders: s.leaders.map((r) => ({ t: r.t, ch: Math.round(r.ch * 100) / 100 })),
      laggards: s.laggards.map((r) => ({ t: r.t, ch: Math.round(r.ch * 100) / 100 })),
      summary: "",
    })),
  };
}

async function readVolumeCurve() {
  try {
    const flags = JSON.parse(await readFile(resolve(DATA_DIR, VOLUME_FLAGS_FILE), "utf8"));
    return flags?.curve?.mode === "measured" && Array.isArray(flags.curve.knots)
      ? flags.curve.knots
      : null;
  } catch (_) {
    return null;
  }
}

async function main() {
  const path = resolve(DATA_DIR, HEATMAP_FILE);
  let prior;
  let priorMarketAnalysis = null;
  try {
    prior = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    console.error(
      `[heatmap] cannot read ${HEATMAP_FILE}: ${String(err?.message || err)}`,
    );
    console.error(
      `[heatmap] this script refreshes an existing payload — run a full daily build first.`,
    );
    process.exit(1);
  }
  try {
    priorMarketAnalysis = JSON.parse(
      await readFile(resolve(DATA_DIR, MARKET_ANALYSIS_FILE), "utf8"),
    );
  } catch (_) {
    priorMarketAnalysis = null;
  }
  // Rows come from the last full bake. A name dropped from coverage since then
  // leaves here, so the map never shows it while waiting for the next bake.
  const tracked = new Set(TICKERS);
  const priorTickers = (Array.isArray(prior?.tickers) ? prior.tickers : [])
    .filter((row) => tracked.has(row?.t));
  if (!priorTickers.length) {
    console.error(`[heatmap] prior ${HEATMAP_FILE} has no tickers — nothing to refresh.`);
    process.exit(1);
  }

  const symbols = priorTickers.map((t) => t.t);
  console.log(`[heatmap] refreshing ${symbols.length} tickers via batched Yahoo quote…`);
  const quotes = await fetchQuotesChunked(symbols);
  const hitCount = Object.keys(quotes).length;
  console.log(`[heatmap] got ${hitCount}/${symbols.length} live quotes`);

  let refreshed = 0;
  let stale = 0;
  const updateLongHorizonReturns = (perf, priorSpot, nextSpot) => {
    if (!perf || typeof perf !== "object" || !(priorSpot > 0) || !(nextSpot > 0)) return perf;
    const next = { ...perf };
    for (const period of ["1w", "1m", "3m", "ytd", "1y"]) {
      const priorReturn = Number(perf[period]);
      const factor = 1 + priorReturn / 100;
      if (!Number.isFinite(priorReturn) || !(factor > 0)) continue;
      const baseline = priorSpot / factor;
      next[period] = Math.round(((nextSpot / baseline) - 1) * 10000) / 100;
    }
    return next;
  };
  const scanNow = new Date();
  // The flow scan runs just before this in the same workflow and writes the
  // intraday volume curve it measured from past sessions. Use the same curve
  // so the map's relative volume agrees with the Volume page; without a
  // measured curve, cumFracExpected falls back to the fixed one.
  const volumeCurve = await readVolumeCurve();
  const nextTickers = priorTickers.map((row) => {
    const q = quotes[row.t];
    if (!q) {
      // No live quote (Yahoo flake, delisted, renamed): keep the prior row but
      // flag it stale so the UI can dim it instead of presenting an old % as if
      // it were current. The next nightly bake rewrites the row outright.
      stale++;
      return { ...row, stale: true };
    }
    const reg = Number(q.regularMarketPrice);
    const sp =
      reg ||
      Number(q.postMarketPrice) ||
      Number(q.preMarketPrice);
    // Yahoo's regularMarketChangePercent describes the regular session. When
    // spot has fallen back to a pre/post-market price, re-derive the % off
    // prevClose so sp and ch share one baseline — same rule as
    // lib/yahoo.mjs::fetchQuote and api/quotes.js.
    let ch = Number(q.regularMarketChangePercent);
    if (!(reg > 0) && sp > 0) {
      const prevClose = Number(q.regularMarketPreviousClose);
      ch = prevClose > 0 ? ((sp - prevClose) / prevClose) * 100 : NaN;
    }
    if (!isFinite(ch)) {
      // Quote arrived but carries no usable % change — flag stale like the
      // no-quote branch so the UI dims it, instead of presenting the old ch/sp
      // as current.
      stale++;
      return { ...row, stale: true };
    }
    refreshed++;
    const mc = Number(q.marketCap);
    const dayVolume = Number(q.regularMarketVolume);
    const avg20 = Number(row.av20);
    const qState = String(q.marketState || "");
    const expectedFrac = qState.startsWith("REGULAR")
      ? Math.max(0.05, cumFracExpected(etMinutesSinceOpen(scanNow), volumeCurve))
      : 1;
    const canRefreshRv = !qState.startsWith("PRE")
      && isFinite(dayVolume) && dayVolume > 0
      && isFinite(avg20) && avg20 > 0;
    const rv = canRefreshRv
      ? Math.round((dayVolume / (avg20 * expectedFrac)) * 100) / 100
      : row.rv;
    const nextSpot = isFinite(sp) && sp > 0 ? sp : row.sp;
    return {
      ...row,
      ch: Math.round(ch * 100) / 100,
      sp: nextSpot,
      mc: isFinite(mc) && mc > 0 ? mc : row.mc,
      rv,
      perf: updateLongHorizonReturns(row.perf, Number(row.sp), Number(nextSpot)),
      // Clear any stale flag a prior run set — JSON.stringify drops undefined.
      stale: undefined,
    };
  });

  // Pick the most common marketState across the batch as the headline
  // freshness label ("REGULAR" / "PRE" / "POST" / "CLOSED").
  const stateCounts = {};
  for (const q of Object.values(quotes)) {
    const s = q?.marketState;
    if (!s) continue;
    stateCounts[s] = (stateCounts[s] || 0) + 1;
  }
  const marketState = Object.keys(stateCounts).sort(
    (a, b) => stateCounts[b] - stateCounts[a],
  )[0] || null;

  const builtAtIso = scanNow.toISOString();
  const now = scanNow;
  const todayEt = etDateKey(now);
  const hourEt = etHour(now);

  // EOD recap: carry forward whatever the prior file had if it's still for
  // today's session; otherwise drop it. Then, if it's after the close and we
  // don't have today's recap yet, build one from the closing quotes.
  let eodSummary = prior?.eodSummary && prior.eodSummary.date === todayEt
    ? prior.eodSummary
    : null;
  // Fire after the close. The bare ET-hour gate can miss the day entirely if
  // the single ~16:00 ET run boots a touch early and reads hourEt=15, so we
  // also fire the moment the batch reports an after-hours (POST) marketState —
  // which only occurs once the 16:00 ET bell has rung on a trading day (PRE/
  // REGULAR precede it; CLOSED is deliberately NOT accepted so a holiday's
  // all-day CLOSED tape can't mint a recap for a session that never traded).
  // The !eodSummary + same-day carry-forward above still bound it to once/day.
  const isPostClose = typeof marketState === "string" && marketState.startsWith("POST");
  // An all-day CLOSED tape means the market never traded today (weekday holiday
  // — cron fires every weekday with no holiday calendar). Both the recap and the
  // breadth snapshot must be blocked, or they'd mint a recap describing the prior
  // session's stale quotes "as today" and log a phantom breadth day. The bare
  // hourEt>=16 branch bypassed the intended CLOSED exclusion; gate both branches.
  const marketClosed = typeof marketState === "string" && marketState.startsWith("CLOSED");
  const shouldGenerate =
    !eodSummary &&
    !marketClosed &&
    (hourEt >= EOD_TRIGGER_ET_HOUR || isPostClose);

  if (shouldGenerate) {
    const { stats, sectors } = computeEodSectorStats(nextTickers);
    if (!sectors.length) {
      console.warn(`[heatmap] no sectors to summarize — skipping EOD recap`);
    } else {
      eodSummary = buildEodSummary(todayEt, builtAtIso, stats, sectors);
      console.log(`[heatmap] EOD recap written — ${sectors.length} sectors (no AI)`);
    }
  } else if (eodSummary) {
    console.log(`[heatmap] reusing existing EOD recap from ${eodSummary.date}`);
  } else {
    console.log(marketClosed
      ? `[heatmap] skipping EOD recap (market closed today)`
      : `[heatmap] skipping EOD recap (ET hour=${hourEt} < ${EOD_TRIGGER_ET_HOUR})`);
  }

  // Sector rotation: snapshot today's CLOSING breadth once after the bell (the
  // first post-close run records it; later runs carry it forward), then
  // recompute the active rotation alerts. Same after-close gate as the EOD
  // recap, but no AI / API key needed — it's pure breadth arithmetic.
  const haveTodaysBreadth = (prior?.sectorRotation?.days || []).some(
    (d) => d && d.date === todayEt,
  );
  const recordRotation =
    !haveTodaysBreadth && !marketClosed && (hourEt >= EOD_TRIGGER_ET_HOUR || isPostClose);
  const sectorRotation = computeSectorRotation(
    nextTickers, prior?.sectorRotation, todayEt, { record: recordRotation },
  );
  if (recordRotation) {
    console.log(`[heatmap] recorded sector breadth for ${todayEt}`);
  }

  const payload = {
    builtAtIso,
    refreshedAtIso: builtAtIso,
    marketState,
    tickers: nextTickers,
    ...(eodSummary ? { eodSummary } : {}),
    ...(sectorRotation && sectorRotation.days.length ? { sectorRotation } : {}),
  };
  await mkdir(dirname(path), { recursive: true });
  const json = JSON.stringify(payload);
  await writeFile(path, json, "utf8");

  // Freeze the 09:00 ET leaders/laggards inside the premium Market Analysis
  // payload, then mark those SAME baskets through regular trading and the
  // first post-close refresh. Raw preMarketPrice is required here: heatmap
  // `ch` is the regular-session move and is not a premarket gap.
  const premarketMovers = updatePremarketMovers({
    prior: priorMarketAnalysis?.premarketMovers || null,
    quotes,
    tickerRows: nextTickers,
    date: todayEt,
    capturedAtIso: builtAtIso,
    marketState,
    sectorOf: (sym) => SECTORS[sym] || null,
  });
  const marketAnalysisPayload = {
    ...(priorMarketAnalysis && typeof priorMarketAnalysis === "object"
      ? priorMarketAnalysis
      : {}),
    refreshedAtIso: builtAtIso,
  };
  if (premarketMovers) marketAnalysisPayload.premarketMovers = premarketMovers;
  else delete marketAnalysisPayload.premarketMovers;
  await writeFile(
    resolve(DATA_DIR, MARKET_ANALYSIS_FILE),
    JSON.stringify(marketAnalysisPayload),
    "utf8",
  );
  console.log(
    `[heatmap] wrote ${HEATMAP_FILE} — ${refreshed} refreshed, ${stale} kept stale, marketState=${marketState || "—"}, eod=${eodSummary ? eodSummary.date : "—"}, rotation=${sectorRotation?.alerts?.length || 0} alert(s), movers=${premarketMovers?.summary?.state || "none"}, ${json.length} bytes`,
  );
  await refreshWideTier({ quotes, volumeCurve, scanNow });
}

// Wide tier (lib/wide-tier.mjs): re-mark the ~530-name wide heat map from the
// same kind of batched quote call. Names already quoted above are reused, so
// this adds about ten calls an hour. Skipped when the bake wrote the off stub
// (WIDE_TIER=0) or no file exists yet. Non-fatal: the heat map above is
// already written.
async function refreshWideTier({ quotes, volumeCurve, scanNow }) {
  try {
    const path = resolve(DATA_DIR, WIDE_TIER_KEY);
    let prior;
    try { prior = JSON.parse(await readFile(path, "utf8")); } catch { console.log("[wide] no wide-tier.json yet; the next full bake writes it"); return; }
    if (!prior || prior.enabled === false) { console.log("[wide] switched off; left as is"); return; }
    const symbols = wideSymbols(prior);
    const missing = symbols.filter((s) => !quotes[s]);
    const extra = missing.length ? await fetchQuotesChunked(missing) : {};
    const all = { ...quotes, ...extra };
    let unusual = null;
    try { unusual = JSON.parse(await readFile(resolve(DATA_DIR, "unusual.json"), "utf8")); } catch { unusual = null; }
    const expectedFrac = cumFracExpected(etMinutesSinceOpen(scanNow), volumeCurve);
    const out = refreshWideIntraday(prior, all, {
      nowIso: scanNow.toISOString(), expectedFrac,
      unusual: unusualSymbols(unusual, scanNow.getTime()),
      groupOrder: SECTOR_GROUP_ORDER.filter((g) => g !== "ETF"),
    });
    await writeFile(path, JSON.stringify(out.payload), "utf8");
    console.log(`[wide] wrote ${WIDE_TIER_KEY} — ${out.refreshed} refreshed, ${out.stale} kept, ${Math.ceil(missing.length / CHUNK_SIZE)} extra quote call(s)`);
  } catch (err) {
    console.warn(`[wide] refresh failed (prior file kept): ${String(err?.message || err)}`);
  }
}

main().catch((err) => {
  console.error(`[heatmap] fatal: ${String(err?.stack || err?.message || err)}`);
  process.exit(1);
});
