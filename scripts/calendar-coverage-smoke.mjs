import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildReleaseSchedule, fetchMacroReleases, computeMacroEventRisk, buildMacroCalendarAhead, buildCalendarPayload, TICKERS, SECTORS, upcomingEarningsList, dedupeCalendarEvents, fetchNasdaqEarningsSessions, fetchOfficialCalendarEvents, matchForexFactoryEventSubtype, parseFomcCalendarHtml, FOMC_MEETINGS_BASELINE, mergeFomcMeetings, blsPublishedScheduleEvents, blsScheduleGapEvents } from './build.mjs';
import { parseCensusCalendar, parseIsmCalendar, supplementalWeeklyReports, marketSessionCalendarEvents } from '../lib/calendar-sources.mjs';
import { calendarHealth } from '../lib/calendar-policy.mjs';
import { renderAppJs } from './render/app-js.mjs';

const built = '2026-10-28T01:00:00Z'; // Still October 27 in New York.
const start = Date.parse('2026-10-27'), end = Date.parse('2026-12-31');
const catalyst = { date: '2026-11-03', title: 'Developer conference', category: 'launch', evidenceVersion: 2,
  dateEvidence: 'Will host the developer conference on November 3', sourceTitle: 'Dated conference announcement',
  sourceUrl: 'https://example.com/event', sourcePublishedAt: '2026-10-26T12:00:00Z' };
const chains = { AAPL: { fundamentals: { nextEarningsDate: '2026-10-27' }, catalysts: [catalyst] },
  MSFT: { fundamentals: { nextEarningsDate: '2026-11-02' }, catalysts: [catalyst] },
  RDDT: { fundamentals: { nextEarningsDate: '2026-11-03' }, catalysts: [catalyst] },
  SPY: { fundamentals: { nextEarningsDate: '2026-11-03' } } };
const official = { type: 'report', subtype: 'official-bls-jolts', title: 'Job Openings and Labor Turnover',
  date: '2026-11-05', time: '10:00 ET', source: 'BLS', sourceKey: 'bls', official: true, sourceUrl: 'https://www.bls.gov/schedule/' };
const sessions = new Map([['MSFT|2026-11-04', 'PM'], ['RDDT|2026-11-03', 'PM'], ['SPY|2026-11-03', 'AM']]);
sessions.coverage = { status: 'partial', requested: 3, succeeded: 2, failedDates: ['2026-11-03'] };
const reports = [{ type: 'report', subtype: 'jolts', title: 'JOLTS Job Openings', date: '2026-11-03', actual: 'bad old date', consensus: 'old', previous: '7M' }];
reports.sourceStatus = { forexFactory: 'unavailable' };
const data = buildCalendarPayload(chains, [
  { title: 'Future publication is not a scheduled event', publishedAt: '2026-11-06T12:00:00Z' },
  { title: 'Fed announcement today', publisher: 'Federal Reserve', publishedAt: '2026-10-27T14:00:00Z', link: 'https://www.federalreserve.gov/' },
], built, { companyCalendar:{events:[],status:{}}, sessionMap: sessions, reportEvents: reports, officialCalendar: { events: [official], status: { bls: true, bea: false } } });
assert(data.events.some(e => e.symbol === 'AAPL' && e.date === '2026-10-27'), 'ET date retains today after UTC midnight');
assert(!data.events.some(e => e.symbol === 'RDDT' || e.symbol === 'SPY'), 'removed tickers and ETF earnings excluded');
assert.equal(data.coverage.earningsUniverse, TICKERS.filter(s => SECTORS[s] !== 'ETF').length);
assert(data.coverage.earningsMissing.includes('NVDA'));
assert(data.coverage.tickerInputsMissing.includes('NVDA'));
const reviewed = buildCalendarPayload({AAPL:{news:{builtAt:built},catalysts:[]}, MSFT:{news:{builtAt:built,fallback:true},catalysts:[]}}, [], built, {});
assert.equal(reviewed.coverage.catalystReview.reviewed, 1, 'successful empty extraction is distinguished from missing or fallback news');
assert(reviewed.coverage.catalystReview.missing.includes('MSFT'));

assert.equal(data.events.filter(e => e.type === 'catalyst').length, 2, 'same event title is kept for both companies');
assert.equal(data.events.find(e => e.type === 'catalyst').sourceUrl, catalyst.sourceUrl);
assert(buildCalendarPayload({AAPL:{catalysts:[{...catalyst,date:'2026-10-27'}]}}, [], built, {}).events.some(e => e.type === 'catalyst'), 'ET-day catalysts survive UTC midnight');
assert(data.events.some(e => e.date === '2026-11-03' && e.sourceKey === 'fec-2026'));
assert.equal(data.events.find(e => e.symbol === 'MSFT' && e.type === 'earnings').date, '2026-11-04');
const jolts = data.events.find(e => e.subtype === 'jolts');
assert.equal(jolts.date, '2026-11-05', 'published date supersedes cadence');
assert.equal(jolts.actual, null, 'figures tied to displaced date are cleared');
assert.equal(jolts.consensus, null);
assert.equal(data.events.filter(e => /JOLTS|Job Openings/.test(e.title)).length, 1);
assert(!data.events.some(e => /Future publication/.test(e.title)));
assert(data.events.some(e => e.observed && e.title === 'Fed announcement today'));
assert.equal(calendarHealth(data, Date.parse(built)).warnings.length, 3);
assert(calendarHealth(data, Date.parse('2026-11-06')).warnings.some(s => /refresh/.test(s)));
assert.deepEqual(upcomingEarningsList(chains, '2026-10-27').map(e => e.symbol), ['AAPL', 'MSFT']);
assert.equal(upcomingEarningsList({ AAPL: { fundamentals: { nextEarningsDate: '2026-02-31' } } }, '2026-02-01').length, 0);
assert.equal(dedupeCalendarEvents([{ type: 'catalyst', date: catalyst.date, title: catalyst.title, symbol: 'AAPL' }, { type: 'catalyst', date: catalyst.date, title: catalyst.title, symbol: 'MSFT' }]).length, 2);
{ // One release two publishers list jointly (Census period column, BEA period in the title) is one row (2026-12-11).
  const trade = (o) => ({ type: 'report', official: true, date: '2027-01-07', time: '08:30 ET', ...o });
  const rows = dedupeCalendarEvents([
    trade({ title: 'U.S. International Trade in Goods and Services', referencePeriod: 'November 2026', sourceKey: 'census-2027' }),
    trade({ title: 'U.S. International Trade in Goods and Services, November 2026', sourceKey: 'bea' }),
    trade({ title: 'U.S. International Trade in Goods and Services, October 2026', sourceKey: 'bea' }),
    trade({ title: 'Construction Spending', referencePeriod: 'November 2026', sourceKey: 'census-2027' }),
    trade({ title: 'U.S. International Trade in Goods and Services, November 2026', sourceKey: 'bea', date: '2027-01-08' }),
    trade({ title: 'Real Earnings', sourceKey: 'bls' }), trade({ title: 'Monthly Wholesale Trade', referencePeriod: 'November 2026', sourceKey: 'census-2027' }),
  ]);
  assert.equal(rows.filter(e => /International Trade/.test(e.title) && e.date === '2027-01-07').length, 2, 'same day + same period = one row; another period stays');
  assert.equal(rows.find(e => /International Trade/.test(e.title) && e.date === '2027-01-07').sourceKey, 'census-2027', 'the first listing is kept');
  assert.equal(rows.length, 6, 'other releases, days and rows with no period are untouched');
}
assert.equal(buildCalendarPayload({ AAPL: { catalysts: [{ date: catalyst.date, title: 'Unsupported legacy event' }] } }, [], built, {companyCalendar:{events:[],status:{}}}).events.filter(e => e.type === 'catalyst').length, 0);

const census = parseCensusCalendar(`<table><tr><td>Advance Monthly Sales for Retail and Food Services</td><td sorttable_customkey="199901010830">November 17, 2026</td><td>8:30 AM</td><td>October 2026</td></tr><tr><td>Suspended release</td><td sorttable_customkey="202611180830">Suspended</td><td>8:30 AM</td><td>October 2026</td></tr></table>`, 2026);
assert.equal(census.length, 1); assert.equal(census[0].date, '2026-11-17'); assert.equal(census[0].time, '08:30 ET');
const ism = parseIsmCalendar('<table><tr><th>July 2026</th><td>1</td><td>6<sup>**</sup></td></tr><tr><th>November 2026</th><td>2</td><td>4</td></tr></table>');
assert.equal(ism.find(e => e.date === '2026-07-06').subtype, 'ism-services');
assert.equal(ism.length, 4);
const weekly = supplementalWeeklyReports([
  { country: 'USD', title: 'Unemployment Claims', date: '2026-10-29T08:30:00-04:00', forecast: '200K', actual: 'invented future value' },
  { country: 'USD', title: 'ADP Employment Change', date: '2026-11-04T08:15:00-05:00' },
  { country: 'EUR', title: 'Retail Sales', date: '2026-10-29T08:30:00-04:00' },
  { country: 'USD', title: 'Unemployment Claims', date: '2026-10-29' },
], start, end, Date.parse(built));
assert.equal(weekly.length, 2); assert.equal(weekly[0].time, '08:30 ET'); assert.equal(weekly[0].actual, null);
assert.equal(weekly[1].time, '08:15 ET');
assert.equal(matchForexFactoryEventSubtype('ADP Non-Farm Employment Change'), null);
assert.equal(matchForexFactoryEventSubtype('Non-Farm Employment Change'), 'nfp');
assert.equal(matchForexFactoryEventSubtype('Core PPI m/m'), null);
assert.equal(matchForexFactoryEventSubtype('PPI y/y'), null);
assert.equal(matchForexFactoryEventSubtype('PPI m/m'), 'ppi-mom');
const adpCalendar = buildCalendarPayload({}, [], built, {
  reportEvents: [{ type:'report', subtype:'weekly-adp', title:'ADP Non-Farm Employment Change', date:'2026-11-04', sourceKey:'forex-factory' }],
  officialCalendar: { events: [{...official,title:'Employment Situation',date:'2026-11-06'}], status:{bls:true} },
});
assert.equal(adpCalendar.events.find(e => e.subtype === 'weekly-adp').date, '2026-11-04', 'ADP cannot be moved onto the official payroll date');
assert(adpCalendar.events.some(e => e.official && e.title === 'Employment Situation'), 'ADP cannot suppress the official payroll release');
const catchup = dedupeCalendarEvents([
  {type:'report',title:'Durable Goods Orders MoM',subtype:'durable-goods-mom',date:'2026-11-04'},
  ...['August 2026','September 2026'].map(referencePeriod=>({type:'report',title:'Advance Report on Durable Goods',date:'2026-11-04',official:true,referencePeriod})),
]);
assert.equal(catchup.length, 3, 'catch-up releases for different reference periods remain visible');

const market = marketSessionCalendarEvents(start, end);
assert(market.some(e => e.date === '2026-11-26' && /closed/.test(e.title)));
assert(market.some(e => e.date === '2026-11-27' && e.time === '13:00 ET'));
assert(!market.some(e => e.date === '2026-11-11'), 'Veterans Day does not close NYSE');
const recoveredTicker = buildCalendarPayload({}, [], built, { sessionMap: new Map([['NVDA|2026-11-03', 'PM']]) });
assert(recoveredTicker.events.some(e => e.symbol === 'NVDA'), 'Nasdaq recovers a tracked stock even when its chain failed');
const recoveredReports = buildCalendarPayload({}, [], built, {
  reportEvents: [{ type: 'report', subtype: 'weekly-claims', title: 'Unemployment Claims', date: '2026-11-05' }],
  priorCalendar: { events: [{ type: 'report', subtype: 'cpi-mom', title: 'Inflation Rate MoM', date: '2026-11-10', previous: '+0.2%' }],
    reportHistory: { 'cpi-mom': { points: [{ m: '2026-09', v: 0.2 }] } } },
});
assert(recoveredReports.events.some(e => e.subtype === 'cpi-mom' && e.stale), 'weekly success does not suppress monthly salvage');
assert(recoveredReports.reportHistory['cpi-mom']);
assert.deepEqual(recoveredReports.coverage.staleReportSubtypes, ['cpi-mom']);
const conflictingPrior = buildCalendarPayload({}, [], built, {
  officialCalendar: { events: [official], status: { bls: true } },
  priorCalendar: { events: [{ type: 'report', subtype: 'jolts', title: 'JOLTS Job Openings', date: '2026-11-03' }] },
});
assert(!conflictingPrior.events.some(e => e.subtype === 'jolts'), 'stale baseline cannot override a changed official date');

// Exercise network adapters against controlled failures, including HTTP 200
// block pages. No real network calls or output artifact mutations in this suite.
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async url => ({ ok: true, status: 200, json: async () => String(url).includes('2026-10-28') ? {} : { data: { rows: [] } } });
  const map = await fetchNasdaqEarningsSessions(Date.parse('2026-10-28'), 2, []);
  assert.equal(map.coverage.status, 'partial'); assert.deepEqual(map.coverage.failedDates, ['2026-10-28']);
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '<html>Access denied</html>' });
  const calendars = await fetchOfficialCalendarEvents(start, Date.parse('2026-10-31'),{nowMs:Date.parse(built)});
  assert.equal(calendars.status.bea, false); assert.equal(calendars.status.bls, false);
  assert.equal(calendars.status['fed-board-2026-10'], false);
  assert.equal(calendars.status['census-2026'], false); assert.equal(calendars.status['ism-2026'], false);
  const yearEnd = await fetchOfficialCalendarEvents(start, end,{nowMs:Date.parse(built)});
  assert(yearEnd.events.some(e => e.subtype === 'ism-services' && e.date === '2026-11-04' && e.scheduleFallback && !e.stale), 'blocked ISM source uses its recently verified published dates');
  const priorIsm = {type:'report',subtype:'ism-services',title:'ISM Services PMI',date:'2026-11-05',official:true,sourceKey:'ism-2026'};
  const priorPreferred = buildCalendarPayload({}, [], built, {officialCalendar:yearEnd,priorCalendar:{events:[priorIsm]}});
  assert(!priorPreferred.events.some(e => e.subtype === 'ism-services' && e.date === '2026-11-04'), 'last successful publisher date supersedes an older static baseline');
  assert(priorPreferred.events.some(e => e.subtype === 'ism-services' && e.date === '2026-11-05' && e.stale));

} finally { globalThis.fetch = originalFetch; }
// The Fed's FOMC page moved to div rows (2026-12-04); the live read had found 0 meetings.
{
  const div = (cls, txt) => `<div class="${cls} col-xs-5 col-sm-3">${txt}</div>`;
  const year = (y, rows) => `<h4><a id="4${y}">${y} FOMC Meetings</a></h4><div class="row">` + rows.map(([m, d]) => div('fomc-meeting__month', `<strong>${m}</strong>`) + '<div class="col-xs-12">' + div('fomc-meeting__date', d) + '</div>').join('') + '</div>';
  const html = '<p>intro</p>' + year(2026, [['January', '27-28'], ['March', '17-18*'], ['April', '28-29'], ['June', '16-17*'], ['July', '28-29'], ['September', '15-16*'], ['October', '27-28'], ['December', '8-9*']])
    + year(2025, [['January', '28-29'], ['August', '22 (notation vote)'], ['October', '9 (unscheduled)'], ['December', '9-10*']])
    + '<h4>2024 FOMC Meetings</h4><table><tr><td>January</td><td>30-31</td></tr></table>'
    + year(2027, [['Apr/May', '30-1'], ['Dec/Jan', '31-1'], ['July', '31-1'], ['October', '26-27 (Monetary Policy Strategy Meeting)'], ['March', '3 (conference call)']]) + '<footer>x</footer>';
  const rows = parseFomcCalendarHtml(html);
  const base2026 = FOMC_MEETINGS_BASELINE.filter(m => m.date.startsWith('2026'));
  for (const m of base2026) assert.deepEqual(rows.find(r => r.date === m.date), m, 'live 2026 row matches the baseline: ' + m.date);
  assert(rows.some(r => r.date === '2025-12-10' && r.label === 'Dec 9–10, 2025'));
  assert(!rows.some(r => r.date === '2025-08-22' || r.date === '2025-10-09'), 'notation votes and unscheduled meetings are skipped');
  assert(!rows.some(r => r.date < FOMC_MEETINGS_BASELINE[0].date), 'years before the baseline are dropped');
  assert.deepEqual(rows.find(r => r.date === '2027-05-01'), { date: '2027-05-01', label: 'Apr 30–May 1, 2027' });
  assert.deepEqual(rows.find(r => r.date === '2028-01-01'), { date: '2028-01-01', label: 'Dec 31–Jan 1, 2028' });
  assert(rows.some(r => r.date === '2027-08-01'), 'one month with wrapping days ends next month');
  assert(rows.some(r => r.date === '2027-10-27' && r.label === 'Oct 26–27, 2027'), 'a meeting with a note is kept');
  assert(!rows.some(r => r.date === '2027-03-03'), 'a conference call is skipped');
  assert.equal(rows.length, base2026.length + 2 + 4);
  // A year listed in full replaces the baseline's year: a moved meeting leaves no stale twin.
  const live2027 = ['01-27','03-17','04-28','06-09','07-28','09-15','10-27','11-17'].map(d => ({ date: '2027-' + d, label: 'x' }));
  const merged = mergeFomcMeetings(live2027, FOMC_MEETINGS_BASELINE);
  assert(!merged.some(m => m.date === '2027-12-08') && merged.some(m => m.date === '2027-11-17'));
  assert.equal(merged.filter(m => m.date.startsWith('2026')).length, 8, 'years the page does not list keep the baseline');
  const partial = mergeFomcMeetings(live2027.slice(0, 3), FOMC_MEETINGS_BASELINE);
  assert.equal(partial.filter(m => m.date.startsWith('2027')).length, 8, 'a partial live year keeps the baseline rows');
  assert(FOMC_MEETINGS_BASELINE.some(m => m.date === '2027-11-17') && !FOMC_MEETINGS_BASELINE.some(m => m.date === '2027-12-08'), 'baseline carries the moved 2027 meeting');
  const legacy = '<h4>2026 FOMC Meetings</h4><table><tr><td><strong>January</strong></td><td>27-28</td></tr></table><footer></footer>';
  assert.deepEqual(parseFomcCalendarHtml(legacy), [{ date: '2026-01-28', label: 'Jan 27–28, 2026' }], 'the old table layout still reads');
  assert.deepEqual(parseFomcCalendarHtml(''), []);
}
// BLS refuses GitHub runners: its checked schedule stands in for 30 days
// (2026-12-10; move these dates with BLS_SCHEDULE_VERIFIED_AT, last 2026-12-22).
{
  const rows = blsPublishedScheduleEvents(Date.parse('2026-12-22T18:00:00Z'));
  assert(rows.length >= 30 && rows.every(e => e.sourceKey === 'bls' && e.official && e.scheduleFallback && !e.stale && e.scheduleVerifiedAt));
  const cpi = rows.find(e => e.date === '2026-12-10' && /Consumer Price Index/.test(e.title));
  assert.equal(cpi?.time, '08:30 ET'); assert.equal(cpi?.importance, 'high'); assert.equal(cpi?.title, 'Consumer Price Index');
  assert(rows.some(e => e.date === '2027-01-08' && e.title === 'Employment Situation'));
  assert(blsPublishedScheduleEvents(Date.parse('2027-01-22T18:00:00Z')).every(e => e.stale), 'past 30 days the table is stale');
  const healthAt = (fallback, now) => calendarHealth({ builtAtIso: new Date(now).toISOString(), events: [], coverage: { officialSources: { bls: false }, officialFallbacks: fallback ? { bls: fallback } : {} } }, now);
  const fb = { kind: 'published-schedule', verifiedAt: '2026-12-22', validThrough: '2027-02-19' };
  assert.equal(healthAt(fb, Date.parse('2026-12-22T18:00:00Z')).warnings.length, 0, 'a checked BLS schedule covers the blocked feed');
  assert.equal(healthAt(fb, Date.parse('2027-01-22T18:00:00Z')).warnings.length, 1, 'an old check warns again');
  assert.equal(healthAt(null, Date.parse('2026-12-22T18:00:00Z')).warnings.length, 1, 'no fallback still warns');
}
// BLS's ICS file answers again but stops at the end of its year (2026-12-30
// on 2026-12-11): January's jobs report and JOLTS come from the checked table,
// not an estimate on New Year's Day (calendar of 2026-12-10).
{
  const nowMs = Date.parse('2026-12-22T15:00:00Z'); // the December rows below are made up for the test
  const ev = (d, t, s) => `BEGIN:VEVENT\nSUMMARY:${s}\nDTSTART;TZID=US-Eastern:${d.replace(/-/g, '')}T${t}00\nEND:VEVENT`;
  const ics = ['BEGIN:VCALENDAR', ev('2026-12-29', '0830', 'Producer Price Index'), ev('2026-12-28', '0830', 'U.S. Import and Export Price Indexes'),
    ev('2026-12-30', '1000', 'Metropolitan Area Employment and Unemployment (Monthly)'), 'END:VCALENDAR'].join('\n');
  assert.deepEqual(blsScheduleGapEvents([], nowMs), { after: null, rows: [] }, 'an empty live read fills nothing here');
  const gap = blsScheduleGapEvents([{ date: '2026-12-29' }, { date: '2026-12-30' }], nowMs);
  assert.equal(gap.after, '2026-12-30'); assert(gap.rows.length && gap.rows.every(e => e.date > '2026-12-30' && !e.stale));
  assert.deepEqual(blsScheduleGapEvents([{ date: '2026-12-30' }], Date.parse('2027-01-22T18:00:00Z')).rows, [], 'an old table fills nothing');
  const originalFetch = globalThis.fetch;
  let official;
  try {
    globalThis.fetch = async url => /bls\.gov\/schedule\/news_release\/bls\.ics/.test(String(url))
      ? { ok: true, status: 200, text: async () => ics } : { ok: false, status: 404, text: async () => '' };
    official = await fetchOfficialCalendarEvents(Date.parse('2026-12-22'), Date.parse('2027-01-10'), { nowMs });
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(official.status.bls, true, 'the live read still counts as the source');
  assert.equal(official.fallbacks.bls?.kind, 'published-schedule-gap'); assert.equal(official.fallbacks.bls?.after, '2026-12-30');
  assert(official.events.some(e => e.date === '2026-12-28' && e.sourceKey === 'bls' && !e.scheduleFallback), 'live rows are kept as they are');
  assert(official.events.some(e => e.date === '2027-01-08' && e.title === 'Employment Situation' && e.scheduleFallback));
  assert(!official.events.some(e => e.sourceKey === 'bls' && e.scheduleFallback && e.date <= '2026-12-30'), 'the table never doubles a month the live file covers');
  const cal = buildCalendarPayload({}, [], new Date(nowMs).toISOString(), {
    officialCalendar: official,
    reportEvents: [
      { type: 'report', subtype: 'nfp', title: 'Non-Farm Payroll', date: '2027-01-01', time: '08:30 ET', previous: '-6K', source: 'BLS · CES0000000001' },
      { type: 'report', subtype: 'unrate', title: 'Unemployment Rate', date: '2027-01-01', time: '08:30 ET', previous: '4.0%', source: 'BLS · LNS14000000' },
      { type: 'report', subtype: 'jolts', title: 'JOLTS Job Openings', date: '2027-01-05', time: '10:00 ET', previous: '7.74M', source: 'BLS · JTS000000000000000JOL' },
      { type: 'report', subtype: 'ppi-mom', title: 'PPI MoM', date: '2026-12-28', time: '08:30 ET', previous: '+0.3%', source: 'BLS · WPSFD4' },
    ],
  });
  // PPI ranks high like the official row it replaces, so the MCP's event
  // risk and position checks (high only by default) list it (2026-12-11).
  const ppi = cal.events.filter(e => e.subtype === 'ppi-mom');
  assert.equal(ppi.length, 1); assert.equal(ppi[0].date, '2026-12-29'); assert.equal(ppi[0].importance, 'high');
  assert(!cal.events.some(e => e.sourceKey === 'bls' && /producer price/i.test(e.title)), 'the official PPI row is not listed twice');
  for (const subtype of ['nfp', 'unrate']) {
    const row = cal.events.find(e => e.subtype === subtype);
    assert.equal(row?.date, '2027-01-08', subtype + ' moves to the dated jobs report'); assert(!row.scheduleEstimated); assert.equal(row.scheduleSource, 'BLS');
  }
  const jolts = cal.events.find(e => e.subtype === 'jolts');
  assert.equal(jolts?.date, '2027-01-05'); assert(!jolts.scheduleEstimated, 'JOLTS is dated, not estimated');
  assert.doesNotMatch(calendarHealth(cal, nowMs).warnings.join(' '), /BLS/, 'a working BLS feed raises no BLS warning');
}
// The rows Top Picks' event wait, its AI grader and the Brief read carry the
// official dates too (2026-12-22): January 2027's jobs report is January 8,
// not the first Friday, which is New Year's Day.
{
  const row = (date, title, extra = {}) => ({ type: 'report', official: true, sourceKey: 'bls', title, date, ...extra });
  const at = (iso, events) => buildReleaseSchedule(new Date(iso), events);
  const month = (list, m) => list.filter(d => d.startsWith(m));
  const plain = at('2026-12-22T15:00:00Z');
  assert.deepEqual(month(plain.empSit, '2027-01'), ['2027-01-08'], 'January 2027 comes from the checked BLS table');
  assert.deepEqual(month(plain.empSit, '2026-07'), ['2026-07-02'], 'a July 3 holiday still pulls the report to Thursday');
  assert.deepEqual(['2010', '2016', '2021'].map(y => month(at(y + '-02-01T15:00:00Z').empSit, y + '-01')[0]), ['2010-01-08', '2016-01-08', '2021-01-08'],
    'a New Year\'s Day Friday moves the report a week');
  const live = at('2027-03-02T15:00:00Z', [
    row('2027-04-07', 'Employment Situation'), row('2027-04-20', 'State Employment and Unemployment (Monthly)'),
    row('2027-04-21', 'State Job Openings and Labor Turnover Survey'), row('2027-05-13', 'Employment Situation'), row('2027-05-14', 'Employment Situation'),
    row('2027-06-01', 'ISM Manufacturing PMI', { subtype: 'ism-mfg', scheduleEstimated: true }), row('2027-06-24', 'Employment Situation', { official: false }),
  ]);
  assert.deepEqual(month(live.empSit, '2027-04'), ['2027-04-07'], 'the live official date replaces the rule');
  assert.deepEqual(month(live.jolts, '2027-04'), ['2027-04-06'], 'a state report never moves the national one');
  assert.deepEqual(month(live.empSit, '2027-05'), ['2027-05-07'], 'two official dates in one month decide nothing');
  assert.deepEqual(month(live.empSit, '2027-06'), ['2027-06-04'], 'an unofficial row decides nothing');
  assert.equal(live.empSit.length, 24, 'still one jobs report a month');
  const veterans = [row('2027-03-18', 'Employment Situation of Veterans (Annual)')];
  assert.deepEqual(month(at('2027-03-10T15:00:00Z', veterans).empSit, '2027-03'), ['2027-03-05'], 'the yearly veterans report never moves the jobs report');

  const originalFetch = globalThis.fetch;
  let reports;
  try {
    globalThis.fetch = async url => /api\.bls\.gov/.test(String(url))
      ? { ok: true, status: 200, json: async () => ({ status: 'REQUEST_SUCCEEDED', Results: { series: [{ data: [
        { year: '2026', period: 'M11', value: '101' }, { year: '2026', period: 'M10', value: '100' }] }] } }) }
      : { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    reports = await fetchMacroReleases(Date.parse('2026-12-22'), Date.parse('2027-01-31'), Date.parse('2026-12-22T15:00:00Z'),
      { officialCalendar: Promise.resolve({ events: [row('2027-01-08', 'Employment Situation')] }) });
  } finally { globalThis.fetch = originalFetch; }
  assert.deepEqual([...new Set(reports.filter(r => r.subtype === 'nfp' || r.subtype === 'unrate').map(r => r.date))], ['2027-01-08']);
  const risk = day => computeMacroEventRisk({}, [], reports.filter(r => r.date >= day), day, new Date(day + 'T16:00:00Z'));
  for (const day of ['2026-12-29', '2026-12-30', '2026-12-31']) assert.notEqual(risk(day).date, '2027-01-01', day + ' does not wait for New Year\'s Day');
  for (const day of ['2027-01-06', '2027-01-07']) {
    assert.equal(risk(day).active, true, day + ' waits for the jobs report');
    assert.equal(risk(day).date, '2027-01-08');
  }
  assert.equal(buildMacroCalendarAhead([], reports, '2026-12-29').find(e => /payroll|jobs|unemployment/i.test(e.label))?.date, '2027-01-08', 'the AI grader sees the same date');
}
new vm.Script(renderAppJs()); // Check the generated program, not just its template.
console.log('Calendar coverage smoke passed: universe, dates, citations, missing feeds, report matching, market sessions and generated browser program.');
