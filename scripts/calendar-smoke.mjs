import {
  dedupeCalendarEvents,
  matchesMacroPrediction,
  predictionChipMatchesReport,
  macroReleaseSourceLabel,
  fetchTextCalendar,
  isExcludedFedCalendarReport,
  parseFederalReserveCalendarHtml,
  parseJacksonHoleSymposium,
  parseOfficialIcsCalendar,
  parseBlsScheduleListHtml,
  parseBlsScheduleCalendarHtml,
  parseEmploymentSituationHeadline,
  applyEmploymentPrintsToReports,
  jacksonHoleIsPast,
  seriesIdxForReferenceMonth,
  pickMacroPrediction,
  buildCalendarPayload,
  probsFromDelta,
  fedTargetRangeMidpoint,
} from "./build.mjs";
import { renderAppJs } from "./render/app-js.mjs";
import { decidedMoveBps, fedwatchAnchor } from "../lib/fedwatch-anchor.mjs";

let failures = 0;
function ok(label, condition) {
  if (condition) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}`); failures++; }
}

console.log("Calendar source coverage smoke");

const ics = `BEGIN:VCALENDAR
BEGIN:VEVENT
SUMMARY:Consumer Price Index
DTSTART;TZID=US-Eastern:20260911T083000
END:VEVENT
BEGIN:VEVENT
SUMMARY:GDP (Second Estimate) and Corporate Profits\, 2nd Quarter 2026
DTSTART:20260826T123000Z
END:VEVENT
END:VCALENDAR`;
const parsedIcs = parseOfficialIcsCalendar(ics, {
  sourceKey: "test",
  source: "Official test",
  sourceUrl: "https://example.com/calendar.ics",
});
ok("ICS parser keeps every VEVENT", parsedIcs.length === 2);
ok("local Eastern DTSTART remains 08:30 ET", parsedIcs[0]?.date === "2026-09-11" && parsedIcs[0]?.time === "08:30 ET");
ok("UTC DTSTART converts to the correct ET date/time", parsedIcs[1]?.date === "2026-08-26" && parsedIcs[1]?.time === "08:30 ET");
ok("folded/escaped commas are restored", /Profits, 2nd/.test(parsedIcs[1]?.title || ""));

const fedHtml = `
<div class="row cal-nojs__rowTitle"><h4 class="col-md-12">FOMC Meetings</h4></div>
<div class="row"><div class="panel"><div class="panel-body"><div class="row">
<div class="col-xs-2"><p>2:00 p.m.</p></div>
<div class="col-xs-7"><p>FOMC Minutes</p><p>Meeting of July 28-29</p></div>
<div class="col-xs-3"><p>19</p></div>
</div></div></div></div>
<div class="row cal-nojs__rowTitle"><h4 class="col-md-12">Statistical Releases</h4></div>
<div class="row"><div class="panel"><div class="panel-body"><div class="row">
<div class="col-xs-2"><p>9:15 a.m.</p></div>
<div class="col-xs-7"><p>G.17 - Industrial Production and Capacity Utilization</p></div>
<div class="col-xs-3"><p>18</p></div>
</div></div></div></div>
<div class="row"><div class="panel"><div class="panel-body"><div class="row">
<div class="col-xs-2"><p>1:00 p.m.</p></div>
<div class="col-xs-7"><p>CP - Commercial Paper</p></div>
<div class="col-xs-3"><p>18, 19, 20, 21</p></div>
</div></div></div></div>`;
const fedEvents = parseFederalReserveCalendarHtml(fedHtml, 2026, 7);
ok("Fed parser keeps minutes and decision-relevant statistical releases", fedEvents.length === 2);
ok("Fed minutes are classified as Fed", fedEvents[0]?.type === "fed" && fedEvents[0]?.date === "2026-08-19");
ok("Fed statistical releases are report rows", fedEvents[1]?.type === "report" && fedEvents[1]?.time === "09:15 ET");
ok("repetitive Fed report families are excluded", [
  "H6 - Money Stock Measures",
  "CP - Commercial Paper",
  "H8 - Assets and Liabilities",
  "H.10 - Foreign Exchange Rates",
  "H.15 - Selected Interest Rates",
  "G20 - Finance Companies",
  "H.4.1 - Factors Affecting Reserve Balances",
  "G5 - Foreign Exchange Rates",
  "G.19 - Consumer Credit",
  "H.15 - Selected Interest Rates",
].every(isExcludedFedCalendarReport));
ok("unlisted Fed reports remain eligible", [
  "G.17 - Industrial Production and Capacity Utilization",
].every((title) => !isExcludedFedCalendarReport(title)));

const jackson = parseJacksonHoleSymposium(`
  <p>The 2026 Jackson Hole Economic Policy Symposium will take place Aug. 27-29.
  This year's topic is &quot;Financial Innovation: Implications for Payments and Policy.&quot;</p>`);
ok("Jackson Hole begins Aug. 27", jackson?.date === "2026-08-27");
ok("Jackson Hole retains the Aug. 29 end date", jackson?.endDate === "2026-08-29");
ok("Jackson Hole is a Federal-policy event with official provenance", jackson?.type === "fed" && jackson?.source === "Kansas City Fed");

const appJs = renderAppJs({});
const calendarDisplayHelpers = appJs.match(/function calEventDateKeys\(e\)\{[\s\S]*?(?=\n  \/\/ Open a ticker's stock page)/)?.[0] || "";
ok("Calendar display helpers are emitted", !!calendarDisplayHelpers);
const display = new Function(`${calendarDisplayHelpers}\nreturn { calEventDateKeys, calEventPriorityCompare };`)();
ok("multi-day events paint every covered date", JSON.stringify(display.calEventDateKeys(jackson)) === JSON.stringify([
  "2026-08-27", "2026-08-28", "2026-08-29",
]));
const routinePrints = [
  { type: "report", date: "2026-08-27", title: "G.5A - Foreign Exchange Rates", importance: "low" },
  { type: "report", date: "2026-08-27", title: "G.17 - Industrial Production and Capacity Utilization", importance: "medium" },
  { type: "report", date: "2026-08-27", title: "Z.1 - Financial Accounts of the United States", importance: "medium" },
];
const prioritized = [...routinePrints, jackson].sort(display.calEventPriorityCompare);
ok("Jackson Hole outranks routine Fed prints", prioritized[0] === jackson);
ok("multi-day filter matching uses every covered date", /calEventDateKeys\(e\)\.indexOf\(selDay\) >= 0/.test(appJs));
const miniLabelSource = appJs.match(/function calMiniLabel\(e\)\{[\s\S]*?(?=\n  \/\/ Full hover)/)?.[0] || "";
const miniLabel = new Function("catalystCategoryLabel", "calendarTypeLabel", `${miniLabelSource}\nreturn calMiniLabel;`)(
  () => "Event", (type) => type === "fed" ? "Fed" : "Macro",
);
ok("Jackson Hole is named in the month cell", miniLabel(jackson) === "Jackson Hole");

const dayOffsetHelpers = appJs.match(/function calDaysFromToday\(dateStr, todayMs\)\{[\s\S]*?function calDaysFromEvent\(e, todayMs\)\{[\s\S]*?\n  \}/)?.[0] || "";
ok("span-aware calendar day offsets are emitted", !!dayOffsetHelpers);
const daysFrom = new Function(`${dayOffsetHelpers}\nreturn calDaysFromEvent;`)();
ok("Jackson Hole is current on day 2 of the symposium", daysFrom(jackson, Date.UTC(2026, 7, 28)) === 0);
ok("Jackson Hole is current on the last day", daysFrom(jackson, Date.UTC(2026, 7, 29)) === 0);
ok("Jackson Hole is one day out before it starts", daysFrom(jackson, Date.UTC(2026, 7, 26)) === 1);
ok("Jackson Hole is past after it ends", daysFrom(jackson, Date.UTC(2026, 7, 30)) === -1);
ok("briefing uses span-aware day offsets", /days: calDaysFromEvent\(e, todayMs\)/.test(appJs));
ok("briefing does not send readers to Market Analysis", !/data-cal-brief-go="market"/.test(appJs));
const excludedFedHelper = appJs.match(/function calIsExcludedFedReport\(title\)\{[\s\S]*?\n  \}/)?.[0] || "";
ok("Calendar load drops excluded Fed statistical prints", !!excludedFedHelper && /calIsExcludedFedReport\(e\.title\)/.test(appJs));
const isExcludedLive = new Function(`${excludedFedHelper}\nreturn calIsExcludedFedReport;`)();
ok("live H.15 filter matches ingest", isExcludedLive("H.15 - Selected Interest Rates") && isExcludedLive("CP - Commercial Paper"));
ok("live G.17 stays eligible", !isExcludedLive("G.17 - Industrial Production and Capacity Utilization"));

const deduped = dedupeCalendarEvents([
  { type: "report", subtype: "cpi-mom", date: "2026-09-11", title: "Inflation Rate MoM" },
  { type: "report", subtype: "official-bls-consumer-price-index", date: "2026-09-11", title: "Consumer Price Index", official: true },
  { type: "report", subtype: "official-bls-real-earnings", date: "2026-09-11", title: "Real Earnings", official: true },
]);
ok("official umbrella releases dedupe against richer detailed rows", deduped.length === 2 && !deduped.some((e) => e.title === "Consumer Price Index"));
ok("non-overlapping official releases remain", deduped.some((e) => e.title === "Real Earnings"));

const annualAugust = { title: "August Inflation US Annual", slug: "august-inflation-us-annual-1786474662954", endDate: "2026-09-11" };
const release = { subtype: "cpi-yoy", date: "2026-09-11" };
ok("August annual CPI matches September headline YoY release", matchesMacroPrediction(release, annualAugust));
for (const subtype of ["cpi-mom", "core-cpi-mom", "core-cpi-yoy", "ppi-mom"]) {
  ok(`${subtype} rejects headline annual CPI`, !matchesMacroPrediction({ ...release, subtype }, annualAugust));
}
ok("October release rejects August reference month", !matchesMacroPrediction({ ...release, date: "2026-10-14" }, annualAugust));
ok("PPI MoM rejects PPI YoY", !matchesMacroPrediction({ subtype: "ppi-mom", date: "2026-09-10" }, { title: "PPI YoY August 2026", endDate: "2026-09-10" }));
ok("December rejects full-year inflation maximum", !matchesMacroPrediction({ ...release, date: "2026-12-10" }, { title: "How high will inflation get in 2026", endDate: "2026-12-31" }));
ok("core monthly CPI exact match accepted", matchesMacroPrediction({ ...release, subtype: "core-cpi-mom" }, { title: "Core CPI monthly August 2026", endDate: "2026-09-11" }));
ok("wrong country rejected", !matchesMacroPrediction(release, { ...annualAugust, title: "Argentina August Inflation Annual" }));
ok("missing period and year rejected", !matchesMacroPrediction(release, { title: "Annual CPI" }));
ok("prior year rejected", !matchesMacroPrediction(release, { ...annualAugust, title: "August annual CPI 2025" }));
ok("closed CPI contract rejected", !matchesMacroPrediction(release, { ...annualAugust, closed: true }));
ok("inactive outcome rejected", !matchesMacroPrediction(release, annualAugust, { active: false }));
ok("FRED fallback credited with consensus provider", macroReleaseSourceLabel("FRED:CPIAUCSL", true, true) === "FRED · CPIAUCSL · ForexFactory");
ok("BLS actual provider retained", macroReleaseSourceLabel("BLS:CUUR0000SA0", true, false) === "BLS · CUUR0000SA0");
ok("empty ForexFactory row not credited", macroReleaseSourceLabel("BLS:CUUR0000SA0", true, false).includes("ForexFactory") === false);
ok("FF-only values do not claim BLS", macroReleaseSourceLabel(null, false, true) === "ForexFactory");

const livePpiChip = { label: "5.1%+", url: "https://polymarket.com/event/ppi-yoy-august-2026" };
const liveCpiChip = { label: "3.4%", url: "https://polymarket.com/event/august-inflation-us-annual-1786474662954" };
ok("live PPI YoY chip is dropped from PPI MoM", !predictionChipMatchesReport({ subtype: "ppi-mom", date: "2026-09-10" }, livePpiChip));
ok("live annual CPI chip stays on Inflation YoY", predictionChipMatchesReport({ subtype: "cpi-yoy", date: "2026-09-11" }, liveCpiChip));
ok("live annual CPI chip is dropped from Inflation MoM", !predictionChipMatchesReport({ subtype: "cpi-mom", date: "2026-09-11" }, liveCpiChip));
ok("live annual CPI chip is dropped from Core MoM", !predictionChipMatchesReport({ subtype: "core-cpi-mom", date: "2026-09-11" }, liveCpiChip));
ok("live annual CPI chip is dropped from Core YoY", !predictionChipMatchesReport({ subtype: "core-cpi-yoy", date: "2026-09-11" }, liveCpiChip));
ok("October CPI does not keep the August annual chip", !predictionChipMatchesReport({ subtype: "cpi-yoy", date: "2026-10-14" }, liveCpiChip));

// A distributional CPI market shows its MOST LIKELY bucket, not the busiest
// long shot (October 2026 showed "≤0.1% · 8%" on CPI MoM).
const octMonthly = {
  title: "October Inflation US Monthly", slug: "october-inflation-us-monthly", endDate: "2026-11-10",
  markets: [
    { groupItemTitle: "≤0.1%", outcomes: '["Yes","No"]', outcomePrices: '["0.075","0.925"]', volume: 11671 },
    { groupItemTitle: "0.2%", outcomes: '["Yes","No"]', outcomePrices: '["0.21","0.79"]', volume: 4200 },
    { groupItemTitle: "0.3%", outcomes: '["Yes","No"]', outcomePrices: '["0.46","0.54"]', volume: 3900 },
    { groupItemTitle: "≥0.4%", outcomes: '["Yes","No"]', outcomePrices: '["0.255","0.745"]', volume: 2100 },
  ],
};
const cpiMomChip = pickMacroPrediction({ subtype: "cpi-mom", date: "2026-11-10" }, [octMonthly]);
ok("CPI MoM chip shows the most likely bucket", cpiMomChip && cpiMomChip.label === "0.3%" && Math.abs(cpiMomChip.prob - 0.46) < 1e-9);
ok("CPI MoM chip keeps the bucket's own volume for the thin flag", cpiMomChip && cpiMomChip.vol === 3900);
ok("no matching market, no chip", pickMacroPrediction({ subtype: "cpi-mom", date: "2026-12-10" }, [octMonthly]) === null);

// A report that already printed shows its stored pre-print implied move, not
// the post-print straddle (MRNA's Nov 6 AM row read 1.3% after the open).
const printedChains = {
  MRNA: {
    fundamentals: { nextEarningsDate: "2026-11-06", nextEarningsSession: "AM" },
    earningsHx: { events: [{ date: "2026-11-06", session: "AM", impliedMovePct: 0.0812, movePct: 0.0132 }] },
  },
};
const mrnaRow = (iso) => (buildCalendarPayload(printedChains, [], iso, { sessionMap: new Map([["MRNA|2026-11-06", "AM"]]) }).events || [])
  .find((e) => e.type === "earnings" && e.symbol === "MRNA");
const afterPrint = mrnaRow("2026-11-06T21:12:00Z");
ok("printed AM report keeps the stored pre-print implied move", afterPrint && afterPrint.impliedMovePct === 0.0812);
const beforePrint = mrnaRow("2026-11-05T21:12:00Z");
ok("upcoming report never reads the stored stamp", beforePrint && beforePrint.impliedMovePct == null);

const jobsHeadline = "Payroll employment increases by 162,000 in August; unemployment rate unchanged at 4.1%";
const parsedJobs = parseEmploymentSituationHeadline(jobsHeadline);
ok("Employment Situation headline parses NFP", parsedJobs.nfp === "+162K");
ok("Employment Situation headline parses unemployment", parsedJobs.unrate === "4.1%");
ok("payroll decrease headline is signed", parseEmploymentSituationHeadline("Payroll employment decreases by 23,000 in July").nfp === "-23K");
const stamped = applyEmploymentPrintsToReports([
  { type: "report", subtype: "nfp", date: "2026-09-04", title: "Non-Farm Payroll", actual: null },
  { type: "report", subtype: "unrate", date: "2026-09-04", title: "Unemployment Rate", actual: "" },
  { type: "cpi", date: "2026-09-04", title: jobsHeadline, source: "BLS Employment Situation" },
]);
ok("headline stamps NFP Actual on print day", stamped[0].actual === "+162K");
ok("headline stamps Unemployment Actual on print day", stamped[1].actual === "4.1%");
ok("headline does not overwrite an existing Actual", applyEmploymentPrintsToReports([
  { type: "report", subtype: "nfp", date: "2026-09-04", title: "Non-Farm Payroll", actual: "+150K" },
  { type: "cpi", date: "2026-09-04", title: jobsHeadline },
])[0].actual === "+150K");

const payems = [
  { date: "2026-06-01", value: 159800 },
  { date: "2026-07-01", value: 159777 },
  { date: "2026-08-01", value: 159939 },
];
ok("reference month for a September jobs print is August", seriesIdxForReferenceMonth(payems, "2026-09-04") === 2);
ok("a past print without the new month does not pick July as Actual", seriesIdxForReferenceMonth(payems.slice(0, 2), "2026-09-04") === -1);

ok("Jackson Hole is past after the symposium ends", jacksonHoleIsPast(Date.UTC(2026, 8, 4)) === true);
ok("Jackson Hole is not past on the symposium's first day", jacksonHoleIsPast(Date.UTC(2026, 7, 27)) === false);

const blsList = `
<table class="release-list">
<tbody>
<tr class="release-list-even-row">
<td class="date-cell"><p>Friday, September 11, 2026</p></td>
<td class="time-cell"><p>08:30 AM</p></td>
<td class="desc-cell"><p><strong>Real Earnings</strong> for August 2026</p></td></tr>
<tr class="release-list-odd-row">
<td class="date-cell"><p>Monday, September 7, 2026</p></td>
<td class="time-cell"><p>&nbsp;</p></td>
<td class="desc-cell"><p><strong>Labor Day</strong></p></td></tr>
<tr class="release-list-even-row">
<td class="date-cell"><p>Wednesday, September 16, 2026</p></td>
<td class="time-cell"><p>08:30 AM</p></td>
<td class="desc-cell"><p><strong>U.S. Import and Export Price Indexes</strong> for August 2026</p></td></tr>
</tbody>
</table>`;
const blsListEvents = parseBlsScheduleListHtml(blsList, { sourceUrl: "https://www.bls.gov/schedule/2026/home.htm" });
ok("BLS list HTML keeps Real Earnings", blsListEvents.some((e) => e.title === "Real Earnings" && e.date === "2026-09-11" && e.time === "08:30 ET"));
ok("BLS list HTML keeps import/export prices", blsListEvents.some((e) => /Import and Export Price/.test(e.title) && e.date === "2026-09-16"));
ok("BLS list HTML skips holidays", !blsListEvents.some((e) => /Labor Day/.test(e.title)));

const blsGrid = `<h1>September 2026</h1>
<table class="release-calendar"><tr>
<td class="other-month" id="d0831"><p class="day">31</p><p>&nbsp;</p></td>
<td id="d0911"><p class="day">11</p><p><strong>Consumer Price Index<br></strong>August 2026<br>08:30 AM</p><p><strong>Real Earnings<br></strong>August 2026<br>08:30 AM</p></td>
</tr></table>`;
const blsGridEvents = parseBlsScheduleCalendarHtml(blsGrid, 2026);
ok("BLS month grid keeps same-day extras", blsGridEvents.some((e) => e.title === "Real Earnings" && e.date === "2026-09-11"));
ok("BLS month grid skips other-month cells", !blsGridEvents.some((e) => e.date === "2026-08-31"));
let calls = 0;
const recovered = await fetchTextCalendar("https://example.com/calendar", async () => {
  calls++;
  return calls === 1 ? { ok: false, status: 503 } : { ok: true, text: async () => "calendar" };
});
ok("official source retries transient failures", recovered === "calendar" && calls === 2);
calls = 0;
try { await fetchTextCalendar("https://example.com/calendar", async () => { calls++; return { ok: false, status: 404 }; }); } catch {}
ok("official source does not retry permanent missing URLs", calls === 1);
calls = 0;
try { await fetchTextCalendar("https://example.com/calendar", async () => { calls++; return { ok: false, status: 403 }; }); } catch {}
ok("official source does not retry bot-wall 403", calls === 1);

const liveChipHelper = appJs.match(/function calPredictionChipMatchesReport\(report, pred\)\{[\s\S]*?\n  \}/)?.[0] || "";
ok("Calendar load drops mismatched CPI/PPI chips", !!liveChipHelper && /calPredictionChipMatchesReport\(e, p\)/.test(appJs));
const liveChipMatch = new Function(`${liveChipHelper}\nreturn calPredictionChipMatchesReport;`)();
ok("live helper drops PPI YoY from PPI MoM", !liveChipMatch({ subtype: "ppi-mom", date: "2026-09-10" }, livePpiChip));
ok("live helper keeps annual CPI on YoY", liveChipMatch({ subtype: "cpi-yoy", date: "2026-09-11" }, liveCpiChip));
ok("live helper drops annual CPI from MoM", !liveChipMatch({ subtype: "cpi-mom", date: "2026-09-11" }, liveCpiChip));
const liveJobsHelper = appJs.match(/function calParseEmploymentHeadline\(title\)\{[\s\S]*?\n  \}/)?.[0] || "";
ok("Calendar load stamps Employment Situation Actuals", !!liveJobsHelper && /calApplyEmploymentPrints\(calendarState\.data\.events\)/.test(appJs));
const liveJobsParse = new Function(`${liveJobsHelper}\nreturn calParseEmploymentHeadline;`)();
ok("live helper parses the BLS jobs headline", liveJobsParse(jobsHeadline).nfp === "+162K" && liveJobsParse(jobsHeadline).unrate === "4.1%");

// FedWatch: a meeting priced past one 25 bps step reads 100% hike, with
// the 50 bps share beside it; the browser copy gives the same numbers.
{
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const p29 = probsFromDelta(0.29);
  ok("FedWatch +29 bps is a 100% hike", near(p29.hike, 1) && near(p29.hold, 0) && near(p29.cut, 0));
  ok("FedWatch +29 bps: 16% of it a 50 bps hike", near(p29.big, 0.16));
  ok("FedWatch +10 bps carries no 50 bps share", !("big" in probsFromDelta(0.10)) && near(probsFromDelta(0.10).hike, 0.4));
  const m40 = probsFromDelta(-0.40);
  ok("FedWatch -40 bps: 100% cut, 60% of it 50 bps", near(m40.cut, 1) && near(m40.big, 0.6));
  ok("FedWatch -60 bps: the 50 bps share stops at 100%", near(probsFromDelta(-0.60).big, 1));
  const js = renderAppJs({});
  const m = js.match(/function probsFromDeltaLive\(delta\)\{[\s\S]*?\n  \}/);
  ok("app.js carries probsFromDeltaLive", !!m);
  if (m) {
    const live = new Function(m[0] + "; return probsFromDeltaLive;")();
    const same = [0.29, 0.10, -0.40, -0.60, 0, 0.25].every((d) => JSON.stringify(live(d)) === JSON.stringify(probsFromDelta(d)));
    ok("browser FedWatch odds match the build's", same);
  }
  ok("FedWatch widget draws the 50 bps line", js.includes("Of which a 50 bps "));

  // The anchor after a decision the EFFR does not show yet (2026-12-11): on
  // 2026-12-10 the EFFR (3.89% for Dec 9) was the pre-hike rate, so January
  // read as a second, 50 bp hike. The anchor adds the decided move.
  const votes = { meetings: [
    { date: "2026-12-09", decision: "raise", decisionLabel: "25 bp hike" },
    { date: "2026-10-28", decision: "maintain", decisionLabel: "Hold" },
    { date: "2026-09-16", decision: "lower", decisionLabel: "50 bp cut" },
  ] };
  ok("decided move sizes", decidedMoveBps(votes.meetings[0]) === 25 && decidedMoveBps(votes.meetings[1]) === 0 && decidedMoveBps(votes.meetings[2]) === -50 && decidedMoveBps({ decision: "raise" }) === 25 && decidedMoveBps({}) === null);
  const mid = fedTargetRangeMidpoint(3.89);
  const a = fedwatchAnchor({ midpoint: mid, effrAsOf: "2026-12-09", voteHistory: votes, today: "2026-12-10" });
  ok("a decision on the EFFR's own date moves the anchor", near(mid, 3.875) && near(a.rate, 4.125) && a.pendingBps === 25 && a.pending.length === 1 && a.pending[0].date === "2026-12-09");
  ok("once the EFFR shows it, nothing is added", fedwatchAnchor({ midpoint: 4.125, effrAsOf: "2026-12-10", voteHistory: votes, today: "2026-12-11" }).rate === 4.125);
  ok("a meeting today is still upcoming, not added", fedwatchAnchor({ midpoint: 3.875, effrAsOf: "2026-12-08", voteHistory: votes, today: "2026-12-09" }).pendingBps === 0);
  ok("no vote history keeps the midpoint", fedwatchAnchor({ midpoint: 3.875, effrAsOf: "2026-12-09", voteHistory: null, today: "2026-12-10" }).rate === 3.875);
  // The site's 2026-12-10 numbers: futures put the post-January rate at
  // 4.325%. From the stale 3.875% anchor that read "100% hike, 80% of it
  // 50 bp"; from 4.125% it is an 80% chance of one 25 bp hike (Kalshi: 70%).
  const jan = probsFromDelta(4.325 - a.rate), janOld = probsFromDelta(4.325 - mid);
  ok("the corrected anchor reads January as an 80% hike, no 50 bp share", near(jan.hike, 0.8) && !("big" in jan) && janOld.hike === 1 && near(janOld.big, 0.8));
  // The browser recompute starts from fomc.anchor when the build sends one.
  const live = js.match(/function computeLiveFomcBuckets\(fomc, prices\)\{[\s\S]*?\n  \}/);
  ok("browser live recompute reads fomc.anchor", !!live && /fomc\.anchor/.test(live[0]));
  ok("FedWatch widget names the decision the EFFR does not show yet", js.includes("function fomcAnchorNoteHtml(anchor)") && js.includes("fomcAnchorNoteHtml(fomc.anchor)"));
}

// Importance on the report and FOMC rows (event desk, 2026-12-03): readers
// that keep only high rows (the MCP's event risk and position checks) used
// to lose the jobs report, CPI, PCE and the FOMC decision.
{
  const iso = "2026-12-03T15:00:00Z";
  const reportEvents = [
    { type: "report", subtype: "nfp", date: "2026-12-04", time: "08:30 ET", title: "Non-Farm Payroll" },
    { type: "report", subtype: "core-cpi-mom", date: "2026-12-10", time: "08:30 ET", title: "Core Inflation Rate MoM" },
    { type: "report", subtype: "jolts", date: "2026-12-08", time: "10:00 ET", title: "JOLTS Job Openings" },
    { type: "report", subtype: "nfp", date: "2026-12-05", time: "08:30 ET", title: "Ranked elsewhere", importance: "low" },
  ];
  const fomcMeetings = [{ date: "2026-12-09", label: "Dec 8–9, 2026" }];
  const rows = buildCalendarPayload({}, [], iso, { reportEvents, fomcMeetings }).events || [];
  const imp = (t) => rows.find((r) => r.title === t || String(r.title).startsWith(t))?.importance;
  ok("jobs report row is high", imp("Non-Farm Payroll") === "high");
  ok("core CPI row is high", imp("Core Inflation Rate MoM") === "high");
  ok("JOLTS row is medium", imp("JOLTS Job Openings") === "medium");
  ok("a row that already has an importance keeps it", imp("Ranked elsewhere") === "low");
  ok("FOMC decision row is high", imp("FOMC rate decision") === "high");
}
{
  const { censusImportance } = await import("../lib/calendar-sources.mjs");
  ok("Census: the quarterly financial report on retail trade is not high", censusImportance("Quarterly Financial Report--Retail Trade") === "medium");
  ok("Census: monthly retail sales, housing, durables and trade stay high", ["Advance Monthly Retail Trade", "New Residential Construction", "Advance Report on Durable Goods", "U.S. International Trade in Goods and Services"].every((t) => censusImportance(t) === "high"));
}

if (failures) {
  console.error(`\n${failures} calendar smoke assertion${failures === 1 ? "" : "s"} failed.`);
  process.exit(1);
}
console.log("\nCalendar smoke passed.");
