import { fetchCompanyCalendar } from "../lib/company-events.mjs";
import { ipoListingsFrom } from "../lib/market-dates.mjs";
import { fedwatchAnchor } from "../lib/fedwatch-anchor.mjs";
// One-shot helper to regenerate data/calendar.json with the extended
// schema (earnings AM/PM session, structured macro reports, FOMC widget
// data, CME FedWatch snapshots) without re-running the full Yahoo +
// Gemini pipeline. Reads the existing per-ticker chain JSON files to
// pick up nextEarningsDate / nextEarningsSession, then calls the new
// fetchers in scripts/build.mjs for the rest.
//
// Usage: node scripts/regen-calendar.mjs

import { readdir, readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = resolve(ROOT, "data");

// Re-import the build module to reuse its fetchers and payload builder.
const build = await import("./build.mjs");

async function loadChains() {
  const files = await readdir(DATA_DIR);
  const chains = {};
  for (const file of files) {
    if (!/^[A-Z][A-Z0-9.\-]*\.json$/.test(file)) continue;
    if (file === "calendar.json" || file === "picks.json" || file === "trends.json" ||
        file === "fedwatch-history.json" || file === "ai-usage.json" ||
        file === "trends-history.json" || file === "streaks.json") continue;
    try {
      const raw = await readFile(resolve(DATA_DIR, file), "utf8");
      const data = JSON.parse(raw);
      const sym = file.replace(/\.json$/, "");
      if (build.TICKERS.includes(sym)) chains[sym] = data;
    } catch (_) { /* skip malformed */ }
  }
  return chains;
}

async function main() {
  const chains = await loadChains();
  console.log(`loaded ${Object.keys(chains).length} ticker chains`);
  if (!Object.keys(chains).length) throw new Error("No current-universe ticker inputs. Hydrate data before regenerating the calendar.");
  const macroHistory = await build.readMacroHistory();

  const calendarToday = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const todayMs = Date.parse(calendarToday + "T00:00:00Z");
  // Rest-of-year horizon, shared with build.mjs so regen matches the full bake.
  const cutoffMs = build.calendarCutoffMs(todayMs);
  const calDays = Math.round((cutoffMs - todayMs) / 86400000);

  console.log("Fetching complete official BLS / BEA / Federal Reserve calendars…");
  const officialCalendar = await build.fetchOfficialCalendarEvents(todayMs, cutoffMs);
  console.log(`  · ${officialCalendar.events.length} official event rows`);

  console.log("Fetching macro report releases (BLS)…");
  const reportEvents = await build.fetchMacroReleases(todayMs, cutoffMs, Date.now(), { officialCalendar });
  console.log(`  · ${reportEvents.length} report rows`);

  console.log("Fetching effective Fed Funds rate (NY Fed EFFR)…");
  const fedRate = await build.fetchEffectiveFedFundsRate();
  if (fedRate) console.log(`  · ${fedRate.rate}% as of ${fedRate.asOf}`);
  else console.log("  · unavailable");

  console.log("Snapshotting CME FedWatch probabilities…");
  const fedwatchHistory = await build.readFedwatchHistory();
  if (!fedwatchHistory.meetings) fedwatchHistory.meetings = {};
  // Mirror build.mjs main(): when NY Fed + FRED:DFF both flake (common on CI runner IPs),
  // fall back to the last known Fed Funds rate (≤14d old) so FedWatch still
  // has a pre-meeting anchor and this regen produces the same calendar.json
  // the full build would. Without it, a regen on a FRED-blocked day blanked
  // the rate and computed FedWatch with no anchor.
  let effectiveFedRate = fedRate;
  if (!effectiveFedRate && fedwatchHistory.lastKnownFedRate) {
    const last = fedwatchHistory.lastKnownFedRate;
    const lastMs = Date.parse(last.capturedAt || last.asOf || "");
    const ageDays = Number.isFinite(lastMs) ? (Date.now() - lastMs) / 86400000 : Infinity;
    if (ageDays <= 14 && Number.isFinite(last.rate)) {
      effectiveFedRate = { rate: last.rate, asOf: last.asOf, source: "Fed Funds (cached)" };
      console.log(`  · using cached Fed Funds rate ${last.rate}% from ${last.capturedAt || last.asOf} (${ageDays.toFixed(1)}d old)`);
    }
  }
  // Use the live-merged FOMC schedule (not just the hardcoded baseline) so a
  // meeting the Fed calendar added or shifted beyond the baseline is included,
  // matching build.mjs.
  const liveFomc = await build.fetchFomcSchedule();
  const allFomcMeetings = build.mergeFomcMeetings(liveFomc, build.FOMC_MEETINGS_BASELINE);
  const priorCalendar = await build.readPriorCalendar();
  const fomcVoteHistoryPromise = build.fetchFomcVoteHistory(
    allFomcMeetings,
    priorCalendar?.fomc?.voteHistory || null,
    todayMs,
  ).catch(() => priorCalendar?.fomc?.voteHistory || null);
  const upcomingMeetings = allFomcMeetings.filter((m) => {
    const ms = Date.UTC(
      Number(m.date.slice(0, 4)),
      Number(m.date.slice(5, 7)) - 1,
      Number(m.date.slice(8, 10)),
    );
    return ms >= todayMs;
  });
  const todayIso = new Date(todayMs).toISOString().slice(0, 10);
  // Persist today's fresh Fed rate so a future outage can anchor from it
  // (only when we got a fresh reading, not when we just reused the cache).
  if (fedRate && Number.isFinite(fedRate.rate)) {
    fedwatchHistory.lastKnownFedRate = { rate: fedRate.rate, asOf: fedRate.asOf, capturedAt: todayIso };
  }
  // Anchor at the FOMC target-range midpoint, exactly as build.mjs main() does
  // — passing raw EFFR here skewed the regen path's hike/cut probabilities a
  // few points off the bake's (and CME's) and polluted fedwatch-history.json
  // with snapshots computed against a different base.
  // Plus any decided move the EFFR does not show yet (lib/fedwatch-anchor.mjs).
  const fedwatchAnchorRead = fedwatchAnchor({
    midpoint: build.fedTargetRangeMidpoint(effectiveFedRate?.rate),
    effrAsOf: effectiveFedRate?.asOf,
    voteHistory: await fomcVoteHistoryPromise,
    today: todayIso,
  });
  const snapshot = await build.fetchFedwatchSnapshot(upcomingMeetings, fedwatchAnchorRead.rate);
  let snapshotCount = 0;
  for (const [meetingDate, buckets] of Object.entries(snapshot)) {
    if (!buckets?.now) continue;
    if (!fedwatchHistory.meetings[meetingDate]) fedwatchHistory.meetings[meetingDate] = {};
    fedwatchHistory.meetings[meetingDate][todayIso] = buckets.now;
    snapshotCount++;
  }
  // Drop past meetings + cap per-meeting snapshots before writing, exactly as
  // build.mjs main() does — otherwise the regen path lets fedwatch-history.json
  // grow unbounded and diverge from the bounded artifact the full build emits.
  build.pruneFedwatchHistory(fedwatchHistory, todayIso);
  await build.writeFedwatchHistory(fedwatchHistory);
  console.log(`  · ${snapshotCount} meeting snapshots`);

  const fedwatch = {};
  for (const m of upcomingMeetings) {
    const fresh = snapshot[m.date];
    if (fresh && (fresh.now || fresh.day || fresh.week || fresh.month)) {
      fedwatch[m.date] = fresh;
    } else {
      fedwatch[m.date] = build.pickFedwatchBuckets(fedwatchHistory, m.date, todayIso);
    }
  }

  console.log("Fetching earnings AM/PM sessions + near-term completeness sweep (Nasdaq)…");
  // Only fetch the dates curated tickers actually report on across the window
  // (mirrors build.mjs main()) rather than walking every weekday for months.
  const earnSessionDates = Array.from(new Set(
    build.upcomingEarningsList(chains, todayIso, calDays).map((e) => e.date),
  ));
  const sessionMap = await build.fetchNasdaqEarningsSessions(todayMs, calDays, earnSessionDates);
  console.log(`  · ${sessionMap.size} session entries`);

  const companyCalendar = await fetchCompanyCalendar({symbols:build.TICKERS,startMs:todayMs,cutoffMs,prior:priorCalendar?.companyCalendar});

  console.log("Fetching prediction markets (Kalshi + Polymarket)…");
  let predictionMarkets = { fomc: {}, reports: {}, earnings: {} };
  try {
    const earningsEvents = build.upcomingEarningsList(chains, todayIso);
    predictionMarkets = await build.fetchPredictionMarkets(upcomingMeetings, reportEvents, earningsEvents);
  } catch (e) {
    console.log(`  ⚠ prediction markets skipped: ${e?.message || e}`);
  }
  // Mirror the build: roll today's FOMC odds into prediction-history.json and
  // attach the Δ/sparkline trend. regen never wipes data/, so read/write direct.
  try {
    const ph = await build.readPredictionHistory();
    build.appendPredictionHistory(ph, predictionMarkets.fomc, todayIso);
    build.prunePredictionHistory(ph, todayIso);
    await build.writePredictionHistory(ph);
    predictionMarkets.fomc = build.attachPredictionTrends(predictionMarkets.fomc, ph, todayIso);
  } catch (e) {
    console.log(`  ⚠ prediction history skipped: ${e?.message || e}`);
  }

  // Read existing macro headlines so calendar continues to surface them.
  let macroHeadlines = [];
  try {
    const trendsRaw = await readFile(resolve(DATA_DIR, "trends.json"), "utf8");
    const trends = JSON.parse(trendsRaw);
    if (Array.isArray(trends.macroHeadlines)) macroHeadlines = trends.macroHeadlines;
  } catch (_) { /* no trends.json yet — ok */ }

  // IPO listings for the estimated lockup-end dates (lib/market-dates.mjs).
  let ipoListings = [];
  try {
    ipoListings = ipoListingsFrom(JSON.parse(await readFile(resolve(DATA_DIR, "ipo-credit.json"), "utf8")));
  } catch (_) { /* no ipo-credit.json yet — ok */ }

  const fomcVoteHistory = await fomcVoteHistoryPromise;
  const info = await build.writeCalendarFile(chains, macroHeadlines, new Date().toISOString(), {
    reportEvents,
    fomcMeetings: upcomingMeetings,
    fedRate: effectiveFedRate ?? fedRate,
    fedwatchAnchor: Number.isFinite(fedwatchAnchorRead.rate) ? fedwatchAnchorRead : null,
    fedwatch,
    fedwatchHistory,
    fomcVoteHistory,
    macroHistory,
    sessionMap,
    officialCalendar,
    ipoListings,
    companyCalendar,
    predictionMarkets,
    priorCalendar,
  });
  console.log(`wrote data/calendar.json — ${info.count} events, ${info.bytes} bytes`);
}

main().catch((e) => { console.error(e); process.exit(1); });
