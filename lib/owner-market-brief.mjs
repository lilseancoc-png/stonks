// Read-only synthesis. Source desks own their signals, entry policy and timestamps.
import { BRIEF_ACCESS_POLICY_VERSION } from './public-data-policy.mjs';
import { unifiedSignalDisplayFactory } from './unified-signal-display.mjs';
import { ownerMarketBriefDisplayFactory } from './owner-market-brief-display.mjs';
import { etClock, sessionForDate } from './us-equity-calendar.mjs';
import { producerReportsFailure } from './producer-health.mjs';
import { fillLine, engineLimitHolds } from './owner-desk-state.mjs';
import { checksBriefLine } from './data-checks.mjs';
import { oppositeBriefLine } from './engines/opposite.mjs';
export const OWNER_BRIEF_KEY = 'owner-market-brief.json';
export const OWNER_BRIEF_VERSION = 1;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const dateAdd = (key, days) => new Date(Date.parse(key + 'T12:00:00Z') + days * DAY).toISOString().slice(0, 10);
// Market data does not age while the market is closed. A source window counts
// only open days: each closed ET date (weekend or exchange holiday) after the
// start date and up to the end adds a day, so the Friday 16:10 brief is still
// readable on Monday morning. Years the calendar does not list count every day.
export function openDayExpiry(start, hours) {
  const base = start + hours * HOUR, first = etClock(start).date;
  let end = base;
  for (let pass = 0; pass < 8; pass++) {
    const last = etClock(end).date;
    let closed = 0;
    for (let d = dateAdd(first, 1), i = 0; d <= last && i < 60; d = dateAdd(d, 1), i++) if (sessionForDate(d)?.open === false) closed++;
    const next = base + closed * DAY;
    if (next === end) break;
    end = next;
  }
  return end;
}
// The Owner brief is built only on market days. A weekend or holiday build
// (a forced run) leaves the last market-day brief in place.
export function ownerBriefRunsOn(ms) { return sessionForDate(etClock(ms).date)?.open !== false; }
const display = ownerMarketBriefDisplayFactory();
const unifiedDisplay = unifiedSignalDisplayFactory();
const record = v => v && typeof v === 'object' && !Array.isArray(v);
const records = v => Array.isArray(v) ? v.filter(record) : [];
const rows = v => Array.isArray(v) ? v : [];
const text = v => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 650) : '';
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
const stamp = v => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null;
const descriptor = (id, label, key, maxHours = 96, tab = id) => Object.freeze({ id, label, key, maxHours, tab });
// Every Owner destination has an explicit adapter or a shared-source explanation.
export const OWNER_BRIEF_SOURCES = Object.freeze([
  descriptor('market','Market analysis','market-analysis.json'),
  descriptor('risk','Risk analysis','market-analysis.json'),
  descriptor('unified-signal-engine','Unified Signal Engine','unified-signal.json'),
  descriptor('bottom-tracker','Bottom tracker','bottom-tracker.json'),
  descriptor('earnings-forecast','Earnings Forecast','earnings-forecast.json',192),
  descriptor('narratives','Market themes','trends.json'),
  descriptor('grade','Grades','grades.json'),
  descriptor('strategies','Strategy calculator','grades.json'),
  descriptor('picks','Top picks','picks.json'),
  descriptor('leaps','LEAPS','leaps-picks.json'),
  descriptor('stocks','Stock picks','stock-picks.json'),
  descriptor('rotation','Sector rotation','sector-rotation.json'),
  descriptor('levetf','Leveraged ETFs','leveraged-etfs.json'),
  descriptor('open-picks','Open picks','picks-open.json'),
  descriptor('track','Track record','picks-accuracy.json'),
  descriptor('quant','Owner Lab','quant.json'),
  descriptor('historical-data','Historical Data','historical-data.json',192),
  descriptor('party-tracker','Party tracker','party-tracker.json',192),
  // The 1971-2026 engine history test joined to today's market cell
  // (lib/engines-history.mjs, public file). Context only; it reads no engine
  // record and changes nothing.
  descriptor('engines-history','Engine history','engines-history.json',192,'engines'),
  descriptor('forced-liquidation','Forced Liquidation Tracker','forced-liquidation.json',192),
  descriptor('leverage-distress','Leverage distress','leverage-distress.json',48,'forced-liquidation'),
  // Public page with an Owner-only Stocks tab (lib/history-rhymes.mjs).
  descriptor('history-rhymes','Booms & busts','history-rhymes-owner.json',192),
]);
export function sourceStatus(payload, now, maxHours = 96) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status:'missing', asOf:null };
  const asOf = stamp(Object.hasOwn(payload,'asOf') ? payload.asOf : payload.generatedAtIso ?? payload.builtAtIso);
  const age = asOf ? now - Date.parse(asOf) : NaN;
  return { status: !Number.isFinite(age) ? 'undated' : age < -300000 ? 'future' : payload.stale === true || age >= maxHours * HOUR ? 'stale' : producerReportsFailure(payload) ? 'degraded' : 'available', asOf };
}
// Translate the published Calendar contract into the Brief's compact inputs.
export function ownerBriefCalendar(calendar, builtAtIso, releases = []) {
  const today = etClock(Date.parse(builtAtIso)).date;
  const events = records(calendar?.events).filter(e=>stamp(e.date) && e.date >= today && e.stale !== true);
  const earnings = events.filter(e=>e.type==='earnings' && text(e.symbol));
  const reports = events.filter(e=>e.type==='report');
  const next = records(calendar?.fomc?.meetings).filter(m=>stamp(m.date) && m.date>=today).sort((a,b)=>a.date.localeCompare(b.date))[0];
  return {
    todayEarnings:earnings.filter(e=>e.date===today).map(e=>({sym:e.symbol,session:e.session || 'TBD'})),
    upcomingEarn:earnings.filter(e=>e.date>today).sort((a,b)=>a.date.localeCompare(b.date)).slice(0,6).map(e=>({sym:e.symbol,date:e.date,session:e.session || 'TBD'})),
    todayReports:reports.filter(e=>e.date===today).map(e=>({title:e.title,subtype:e.subtype || null,actual:e.actual ?? null,consensus:e.consensus ?? null,previous:e.previous ?? null})),
    upcomingReports:reports.filter(e=>e.date>today).sort((a,b)=>a.date.localeCompare(b.date)).slice(0,5).map(e=>({title:e.title,date:e.date})),
    releases:records(releases),
    nextFomc:next ? {date:next.date,daysOut:Math.round((Date.parse(next.date)-Date.parse(today))/86400000)} : null,
  };
}
function supportedForecast(company, now) {
  const f = company.forecast;
  if (company.former || !['ready','partial'].includes(f?.status)) return false;
  const cutoff = stamp(f.cutoffAt);
  if (!cutoff || Date.parse(cutoff) > now || now-Date.parse(cutoff) >= 45*86400000) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.target?.end || '') || !stamp(f.target.end) || !/^[A-Z]{3}$/.test(f.currency || '')) return false;
  if (num(f.outputs?.revenue) === null && num(f.outputs?.eps) === null) return false;
  const resolved = records(company.evaluations).some(e=>e.runId===f.id && stamp(e.firstSeenAt || e.actualAvailableAt) && Date.parse(e.firstSeenAt || e.actualAvailableAt)<=now);
  const reported = rows(f.warnings).some(w=>typeof w==='string' && w.includes('later vendor reporting period'));
  return !resolved && !reported;
}
// The brief without the Webull paper account's fill counts, for readers that
// must never see broker data (the MCP: "It can't read Webull"). Drops
// desk.webull and the desk:webull finding wherever it is repeated (findings,
// priorities, changes) and re-picks the headline when it was that finding.
// desk.notAtWebull (trade IDs the account never bought, no sizes or prices) is
// kept only while the Owner Settings switch MCP_BOOK_EXPOSURE is on, the same
// switch as the sizes the MCP's book tools read.
export const BROKER_FINDING_IDS = new Set(['desk:webull']);
export function ownerBriefWithoutBroker(brief, { keepNotAtWebull = false } = {}) {
  if (!brief || typeof brief !== 'object') return brief;
  const out = { ...brief };
  const keep = (f) => !(f && typeof f === 'object' && (BROKER_FINDING_IDS.has(f.id) || f.title === 'Filled at Webull vs the record'));
  if (out.desk && typeof out.desk === 'object') { out.desk = { ...out.desk }; delete out.desk.webull; if (!keepNotAtWebull) delete out.desk.notAtWebull; }
  for (const k of ['findings', 'priorities', 'changes']) if (Array.isArray(out[k])) out[k] = out[k].filter(keep);
  if (out.headline === 'Filled at Webull vs the record') out.headline = (out.priorities || [])[0]?.title || 'Owner research needs fresh evidence';
  return out;
}
export function buildOwnerMarketBrief({ builtAtIso, payloads = {}, publicScan = null, publicCore = null, previous = null, desk = null } = {}) {
  const now = Date.parse(builtAtIso);
  if (!Number.isFinite(now)) throw new Error('Owner brief requires a valid timestamp');
  const coverage = OWNER_BRIEF_SOURCES.map(s => {
    const p = payloads[s.key];
    // These desks have a separate observation cutoff; rebuilding the envelope
    // cannot refresh the observations that produced their interpretation.
    const observationAt = s.id === 'historical-data' ? p?.sourceBuiltAtIso || p?.cutoff : p?.asOf;
    const status = sourceStatus(observationAt !== undefined ? {...p,asOf:observationAt} : p,now,s.maxHours);
    if (status.status === 'available' && s.id === 'unified-signal-engine' && !unifiedDisplay.valid(p)) status.status = 'invalid';
    const staleAt = status.status === 'available' ? new Date(openDayExpiry(Date.parse(status.asOf), s.maxHours)).toISOString() : null;
    return { ...s, ...status, staleAt, assembledAt:stamp(p?.builtAtIso), audience:'owner' };
  });
  const get = id => coverage.find(s => s.id === id)?.status === 'available' ? payloads[coverage.find(s => s.id === id).key] : null;
  const findings = [];
  const add = (id, title, detail, priority = 2, symbol = null) => {
    if (!text(detail)) return;
    const source = coverage.find(s => s.id === id);
    findings.push({ id: id + ':' + (symbol || findings.filter(f=>f.source===source.label).length), tab:source.tab, source:source.label, asOf:source.asOf, title:text(title), detail:text(detail), priority, symbol });
  };
  // The Owner's own desk (wave-1 integration, 2026-11-19): the Owner controls
  // in force, an account limit the last engine run hit, and how the Webull
  // paper account filled the record's recent trades. These are the Owner's
  // settings and broker state, not a research source, so they sit outside
  // the desk coverage count. `desk` comes from lib/owner-desk-state.mjs.
  const deskFinding = (key, tab, source, title, detail, priority) => {
    if (!text(detail)) return;
    findings.push({ id:'desk:' + key, tab, source, asOf:builtAtIso, title:text(title), detail:text(detail), priority, symbol:null });
  };
  const ctl = record(desk?.controls) ? desk.controls : null;
  const limitHolds = engineLimitHolds(payloads['engines.json'], now);
  if (ctl?.enabled === false) deskFinding('controls','engines','Owner controls','Owner controls are off','The Owner controls switch is off in Owner Settings, so nothing saved there applies: no stop, avoid list, watch list or risk dial. The account limits still apply.',2);
  else if (ctl) {
    const bits = [];
    if (rows(ctl.avoid).length) bits.push(`Avoiding ${rows(ctl.avoid).slice(0,8).map(text).join(', ')}${rows(ctl.close).length ? ` (open trades in ${rows(ctl.close).slice(0,8).map(text).join(', ')} close at the next 11:00 or 15:30 ET run)` : ''}.`);
    if (ctl.dial && ctl.dial !== 'normal') bits.push(`Risk dial ${ctl.dial === 'safer' ? 'Safer (engine trades at half size, entry bar +5, one new trade a run)' : 'Riskier (engine trades at 1.5x size inside the limits, entry bar -3)'}${stamp(ctl.dialUntil) ? ' until ' + etClock(Date.parse(ctl.dialUntil)).date : ''}; Top Picks keeps its own bar and size.`);
    if (rows(ctl.watch).length) bits.push(`Watching ${rows(ctl.watch).slice(0,8).map(text).join(', ')} closely (front of each queue; no bar lowered).`);
    if (records(ctl.catalysts).length) bits.push(`Catalyst${records(ctl.catalysts).length === 1 ? '' : 's'} flagged: ${records(ctl.catalysts).slice(0,3).map(k=>`${text(k.date)}${k.sym ? ' ' + text(k.sym) : ''} ${text(k.text)}`).join('; ')}.`);
    if (ctl.stop) deskFinding('controls','engines','Owner controls','New trades are stopped',`Stop new trades is on${stamp(ctl.stopAt) ? ' since ' + etClock(Date.parse(ctl.stopAt)).date : ''}. Top Picks, the strategy engines and the Webull paper mirror open nothing new; exits and stops keep running. The LEAPS, Leveraged ETFs and Sector rotation paper logs keep logging (they never trade). ${bits.join(' ')}`,1);
    else if (bits.length) deskFinding('controls','engines','Owner controls','Owner controls in force', bits.join(' '), rows(ctl.close).length ? 1 : 2);
  }
  if (limitHolds) deskFinding('limits','engines','Account limits','Account limit reached',`The last engine run held back ${limitHolds.n} trade${limitHolds.n === 1 ? '' : 's'} at an account limit (${text(limitHolds.first)}). Names: ${limitHolds.syms.join(', ')}. The same limits hold new Webull paper opens; change them in Owner Settings, Account limits.`,1);
  const wb = record(desk?.webull) ? desk.webull : null;
  if (wb) {
    const pl = fillLine(wb.picks), el = fillLine(wb.engines);
    const gap = (g) => num(g) === null ? '' : ` (fills ${g >= 0 ? '+' : ''}${g}% from the record price on average)`;
    if (pl || el) deskFinding('webull','track','Webull paper','Filled at Webull vs the record',[pl ? `Top Picks, last ${num(wb.days) ?? 7} days: ${pl}${gap(wb.gapPct?.picks)}.` : '', el ? `Strategy engines: ${el}${gap(wb.gapPct?.engines)}.` : '', 'The record books its own price either way; a missed or partial fill means the paper account holds less than the record.'].filter(Boolean).join(' '), (wb.picks?.missed || 0) + (wb.engines?.missed || 0) >= 3 ? 1 : 3);
  }
  // Policy and news on names the Owner holds (data integration, 2026-11-19):
  // a federal rule or notice tagged to an open Top Picks or engine trade, or
  // a news spike, from policy-news.json via heldPolicyNews. Context only.
  const pol = records(desk?.policy).filter(r => text(r.symbol));
  if (pol.length) {
    const line = r => {
      const bits = [];
      if (r.spike && num(r.spike.ratio) !== null) bits.push(`news ${num(r.spike.ratio)}x its usual volume${r.spike.src === 'alpaca' ? ' (Alpaca story count)' : ''}${num(r.spike.tone) !== null && Math.abs(r.spike.tone) >= 1 ? `, tone ${r.spike.tone < 0 ? 'darker' : 'brighter'} than its week` : ''}`);
      const docs = records(r.docs);
      if (docs.length) bits.push(docs.map(d => `${d.pending ? 'on the Federal Register public inspection list' : `Federal Register ${text(d.type).toLowerCase() || 'document'}${text(d.date) ? ' ' + text(d.date) : ''}`}${d.significant ? ' (significant)' : ''}: "${text(d.title).slice(0, 120)}"`).join('; '));
      return `${text(r.symbol)}: ${bits.join('; ')}.`;
    };
    deskFinding('policy','open-picks','Policy & news','News or a federal rule on a name you hold', pol.slice(0,6).map(line).join(' ') + ' Context only: the trade rules do not read it.', pol.some(r => records(r.docs).some(d => d.significant) || num(r.spike?.ratio) >= 4) ? 1 : 2);
  }
  // Corporate actions (Alpaca, 2026-12-10): splits, spin-offs, mergers and
  // name changes on the covered stocks within 30 days, and dividends on held
  // names going ex within 14, from alpaca.json via alpacaDesk. A split
  // changes the option contracts an open trade holds. Context only.
  const ca = records(desk?.corpActions).filter(r => text(r.symbol) && text(r.note));
  if (ca.length) {
    const big = ca.filter(r => r.type !== 'cash_dividend');
    const heldBig = big.some(r => r.held);
    const line = r => `${text(r.symbol)}${r.held ? ' (you hold it)' : ''}: ${text(r.note)}.`;
    deskFinding('corp-actions', 'open-picks', 'Corporate actions', heldBig ? 'Split, merger or spin-off on a name you hold' : big.length ? 'Split, merger or name change in the covered stocks' : 'Dividends ahead on names you hold', ca.slice(0, 6).map(line).join(' ') + ' From Alpaca. Context only: no trade rule reads it.', heldBig ? 1 : big.length ? 2 : 3);
  }
  // Busy stocks outside our coverage (Alpaca most-active list, 2026-12-10):
  // a lead for the universe list only.
  const mv = record(desk?.movers) ? desk.movers : null;
  const rep = records(mv?.repeatActives).filter(r => text(r.s) && num(r.days) !== null);
  if (rep.length) deskFinding('movers', 'market', 'Market movers', 'Busy stocks outside our coverage', `Among the whole US market's 50 most active stocks on many of the last ${num(rep[0].of) ?? 20} trading days: ${rep.slice(0, 8).map(r => `${text(r.s)} (${num(r.days)})`).join(', ')}. Not covered by the site; a lead for the universe list, nothing trades on it.`, 3);
  // Company credit (lib/company-credit.mjs, 2026-12-01): covered companies
  // whose own bond spread reads as a warning or distress, held names first.
  const crRows = records(desk?.credit).filter(r => text(r.symbol) && (r.level === 'warn' || r.level === 'distress'));
  if (crRows.length) {
    const line = r => `${text(r.symbol)}${r.held ? ' (you hold it)' : ''}: ${r.level === 'distress' ? 'distress' : 'warning'}, ${num(r.spreadBp) !== null ? Math.round(r.spreadBp) + 'bp over Treasuries' : 'spread unknown'}${num(r.chg20Bp) !== null ? `, ${r.chg20Bp >= 0 ? '+' : ''}${Math.round(r.chg20Bp)}bp in 20 days` : ''}${text(r.why) ? ` (${text(r.why)})` : ''}.`;
    const urgent = crRows.some(r => r.held || r.level === 'distress');
    deskFinding('credit', 'valuation-lab', 'Company credit', crRows.some(r => r.held) ? 'Credit stress on a name you hold' : 'Credit stress in the covered stocks', crRows.slice(0, 6).map(line).join(' ') + ' The strategy engines open no new long on a distress name and buy a warning name at half size; Top Picks opens no new call on a distress name (each rule has its own Owner Settings switch).', urgent ? 1 : 2);
  }
  // News against open trades (lib/news-positions.mjs, 2026-11-29): a new
  // event on a held name points against the trade (flag), the price agrees
  // (tighten, log only), or it is a buyout or a clear thesis killer (close).
  const np = record(desk?.newsPositions) ? desk.newsPositions : null;
  const npRows = records(np?.open).filter(r => text(r.symbol) && text(r.level));
  if (npRows.length) {
    const lvl = { flag: 'news against the trade', tighten: 'news against the trade, the price agrees', close: np.act ? 'closed on news' : 'would close on news (closing is off)' };
    const line = r => `${text(r.symbol)} (${r.src === 'engine' ? text(r.engine) || 'engine' : 'Top Picks'}): ${lvl[r.level] || r.level}${text(r.event?.title) ? ` — "${text(r.event.title).slice(0, 110)}"` : ''}.`;
    const closes = npRows.filter(r => r.level === 'close').length;
    deskFinding('news-positions', 'open-picks', 'News on open trades', closes ? 'News closed or would close a trade' : 'News against a trade you hold', npRows.slice(0, 6).map(line).join(' ') + ' Only a buyout, a clear thesis killer or, for a put, confirmed good news closes a trade; the rest is logged to see what it was worth.', closes ? 1 : 2);
  }
  // Big news, labeled and priced (lib/news-events.mjs reviewList,
  // 2026-11-29): high-impact or needs-review company events still in force,
  // each with whether the stock's move after SPY has taken it in yet.
  const nr = record(desk?.newsReview) ? desk.newsReview : null;
  const nrRows = records(nr?.items).filter(r => text(r.sym) && text(r.title));
  if (nrRows.length) {
    const pricedWord = { yes: 'priced in', partly: 'only partly priced in', no: 'not priced in yet', against: 'the stock went the other way', unclear: 'no move to read yet' };
    const line = r => `${text(r.sym)}: ${text(r.label).toLowerCase() || 'news'} (${num(r.surprise) > 0 ? 'good' : num(r.surprise) < 0 ? 'bad' : 'no direction'}${r.review ? ', needs review' : ''}) — "${text(r.title).slice(0, 110)}"${pricedWord[r.priced] ? `; ${pricedWord[r.priced]}` : ''}${r.conflict === 'leadership' ? '; the Leadership tab may not show it yet' : ''}.`;
    const urgent = nrRows.some(r => r.review && (r.priced === 'no' || r.priced === 'partly'));
    deskFinding('news-review', 'valuation-lab', 'Big news', urgent ? 'Big news the price has not taken in yet' : 'Big news to review', nrRows.slice(0, 6).map(line).join(' ') + ' Each one with a stated size can be tried in the Valuation lab; the strategy engines wait on big news against a new trade until the price has moved.', urgent ? 1 : 2);
  }
  // Automatic data checks (lib/data-checks.mjs, 2026-11-24): a feed the
  // engines read failed its coverage, value or freshness check this bake.
  const checks = record(desk?.dataChecks) && Array.isArray(desk.dataChecks.feeds) ? desk.dataChecks : null;
  const checksLine = checksBriefLine(checks);
  if (checksLine) deskFinding('data','update-checker','Data checks',checksLine.title,checksLine.detail,1);
  // Opposite-side tags (lib/engines/opposite.mjs, 2026-11-26, measure only):
  // engine trades on the other side of a stock another open trade holds.
  const oppLine = oppositeBriefLine(payloads['engines.json']?.opposites);
  if (oppLine) deskFinding('opposite','engines','Strategy engines','Trades on opposite sides of one stock',oppLine + ' Measure only; see Opposite sides on the Strategy engines page.',3);
  const market = get('market');
  const rawRegime = market?.macroRegime;
  const regime = rawRegime?.dataQuality?.sufficient !== false && ['risk-on','neutral','risk-off','severe-risk-off'].includes(rawRegime?.state) ? rawRegime : null;
  if (regime && regime.dataQuality?.sufficient !== false && regime.state !== 'insufficient-data') {
    const drivers = rows(regime.drivers).map(text).filter(Boolean).join(', ');
    add('market', 'Market posture · ' + (regime.state || 'unclassified'), [drivers ? drivers + '.' : '', regime.fragile ? 'Internals are fragile; index strength needs broader confirmation.' : '', sourceStatus(market.scenarioEngine,now).status === 'available' ? market.scenarioEngine?.decision?.note : ''].filter(Boolean).join(' '), 0);
  }
  // These are existing conditional paths; weights are deliberately not recast as odds.
  const scenarioEngine = market?.scenarioEngine;
  const scenarioStatus = sourceStatus(scenarioEngine, now);
  const scenarios = scenarioStatus.status === 'available' && scenarioEngine?.dataQuality?.sufficient !== false ? records(scenarioEngine.scenarios).slice(0,3).map(s => ({
    name:text(s.name), driver:text(s.driver), horizon:text(scenarioEngine.horizon) || '5–10 sessions',
    asOf:scenarioStatus.asOf, paths:records(s.paths).slice(0,3).map(p => ({ label:text(p.label), condition:text(p.condition), outcome:rows(p.reactions).map(text).filter(Boolean).join(' ') })),
  })).filter(s => s.paths.length) : [];
  const catalysts = (scenarioStatus.status === 'available' ? records(scenarioEngine?.catalysts) : []).filter(c => {
    const date = stamp(c.date); return date && c.date.slice(0,10) >= etClock(now).date && Date.parse(c.date) <= now + 14 * 86400000;
  }).slice(0,8).map(c => ({ title:text(c.label || c.title || c.name || c.type), date:c.date, source:'Market scenario calendar', tab:'calendar' }));
  const bottom = get('bottom-tracker');
  if (bottom?.verdict) add('bottom-tracker', 'Recovery checklist · ' + bottom.verdict, bottom.summary || bottom.method, ['potential','emerging','confirmed'].includes(bottom.verdict) ? 1 : 2);
  const themes = get('narratives');
  for (const theme of records(themes?.narratives).slice(0,3)) add('narratives', theme.name || theme.title || 'Active theme', theme.thesis || theme.summary || theme.description, 2);
  const grades = get('grade')?.grades;
  if (grades && typeof grades === 'object') add('grade','Grade coverage', `${Object.values(grades).filter(g=>g?.pillars).length} stored grades available. Use the linked breakdown to separate business quality, price structure, positioning and news; grade magnitude is not a win probability.`, 3);
  if (get('strategies')) add('strategies','Choose the vehicle after the thesis', 'The calculator uses your selected contract and assumptions. It adds no independent market signal; review liquidity, implied volatility and maximum loss for the chosen structure.', 4);
  const unified = get('unified-signal-engine');
  const decisions = records(unified?.decisions);
  const policyCurrent = !!unified && !unifiedDisplay.expired(unified,now);
  const ideas = decisions.filter(d => d.symbol && ['eligible','wait','watch','avoid'].includes(d.status)).slice(0,8).map(d => {
    const supporting = records(d.evidence).filter(e => e.effect === 'supports' && !e.unavailable).slice(0,3);
    const opposing = records(d.evidence).filter(e => e.effect === 'opposes' && !e.unavailable).slice(0,3);
    const plan = d.plan?.valid === true ? d.plan : null;
    const quoteExpiry = stamp(d.quote?.validUntil);
    const policyValidUntil = quoteExpiry ? new Date(Math.min(Date.parse(unified.validUntil),Date.parse(quoteExpiry))).toISOString() : null;
    const rowCurrent = policyCurrent && !!policyValidUntil && now < Date.parse(policyValidUntil) && unifiedDisplay.status(d,unified,now) === d.status;
    return { symbol:text(d.symbol), direction:text(d.direction), status:d.status, policyCurrent:rowCurrent, policyValidUntil, asOf:unified.builtAtIso,
      summary:text(d.summary), thesis:text(d.thesis?.summary), support:supporting.map(e=>text(e.title + ': ' + (e.detail || ''))),
      challenges:opposing.map(e=>text(e.title + ': ' + (e.detail || ''))), blocks:rows(d.blocks).map(text).filter(Boolean).slice(0,5),
      next:text(d.review?.next), invalidators:rows(d.review?.invalidators).map(text).filter(Boolean).slice(0,3),
      trigger:num(d.review?.trigger), target:num(plan?.target), invalidation:num(plan?.invalidation), currency:text(d.quote?.currency),
      horizon:text(unified.horizon?.label), investment:text(d.perspectives?.investment?.label), trading:text(d.perspectives?.trading?.label),
      changes:rows(d.changes?.items).map(text).filter(Boolean).slice(0,3),
      suggestion: d.status === 'avoid' ? 'Keep this off the entry shortlist while its existing blockers remain.' : !rowCurrent ? 'Reference research only. Refresh the decision desk before considering an entry.' : d.status !== 'eligible' ? 'Watch for the published confirmation conditions; the current desk has not qualified an entry.' : 'Review the existing qualified plan, current quote and account risk before considering it. This brief supplies no new approval.',
    };
  });
  if (unified) add('unified-signal-engine','Decision desk priorities', `${decisions.filter(d=>d.status==='eligible').length} ideas qualified at the source build; ${decisions.filter(d=>d.status==='wait').length} waiting. These are source-build states, not a current approval. Review each idea's quote and policy expiry before considering it.`, 1);
  for (const id of ['picks','leaps','stocks','rotation','levetf']) {
    const p = get(id); if (!p) continue;
    const listKey = id === 'levetf' ? 'ideas' : ['stocks','rotation'].includes(id) ? 'candidates' : 'picks';
    if (!Array.isArray(p[listKey])) { add(id,'Roster unavailable','The stored roster could not be read. Open the source after its next successful refresh.',3); continue; }
    const list = records(p[listKey]);
    const watchCount = records(p.watch).length;
    add(id, coverage.find(s=>s.id===id).label + ' roster', list.length ? `${list.length} published idea${list.length === 1 ? '' : 's'}${watchCount ? ` and ${watchCount} watch candidate${watchCount === 1 ? '' : 's'}` : ''}. ${list.slice(0,5).map(r=>text(r.symbol || r.sym || r.etf)).filter(Boolean).join(', ')}. These desks share research inputs; repeated names are not independent confirmation. Check the source for its own horizon and entry state.` : `No ideas in the current published roster${watchCount ? `; ${watchCount} watch candidates remain` : ''}. An empty roster does not establish a market direction.`, 3);
  }
  const open = get('open-picks');
  if (open) {
    const n = rows(open.open).length;
    if (n) add('open-picks','Review existing exposure first', `${n} open model position${n === 1 ? '' : 's'}. Review ${n === 1 ? 'its source plan and invalidation' : 'their source plans and invalidations'} before adding correlated exposure. Model positions do not establish your live holdings.`, 1);
    else add('open-picks','No open model positions','The model book is flat, so no existing model exposure overlaps a new idea. Model positions do not establish your live holdings.', 3);
  }
  const track = get('track');
  if (track) add('track','Outcome discipline', `${rows(track.closed).length} closed model records in this payload. Use the source's matching policy era, costs and sample definition before interpreting performance. Historical outcomes are not a success probability for today's idea.`, 3);
  const forecastSource = get('earnings-forecast');
  const forecast = forecastSource?.enabled === false ? null : forecastSource;
  const forecasts = records(forecast?.companies).filter(c=>supportedForecast(c,now)).slice(0,5).map(c => ({
    symbol:text(c.symbol), cutoffAt:c.forecast.cutoffAt, period:text(c.forecast.target?.end), currency:text(c.forecast.currency), status:c.forecast.status,
    revenue:num(c.forecast.outputs?.revenue), eps:num(c.forecast.outputs?.eps), warnings:rows(c.forecast.warnings).map(text).filter(Boolean).slice(0,3),
  }));
  if (forecast) add('earnings-forecast','Upcoming earnings assumptions', `${forecasts.length} supported company forecasts shown from ${rows(forecast.companies).length} covered records. Frozen cutoffs and target fiscal quarters remain attached. Unavailable, former, stale and awaiting-source forecasts do not supply numerical predictions here.`, 2);
  const liquidation = get('forced-liquidation');
  if (liquidation) add('forced-liquidation','Pledges and leverage', `${rows(liquidation.rows).length} disclosed research rows. ${liquidation.coverage?.scanHealthy === false ? 'Collection coverage is incomplete. ' : ''}Disclosed pledges and estimated thresholds are conditional risks; they do not prove a margin call or forced sale.`, 1);
  const leverage = get('leverage-distress');
  if (leverage) {
    const hf = leverage.hotFunds;
    if (rows(leverage.errors).length || sourceStatus(hf,now,48).status !== 'available' || num(hf?.counts?.pressure) === null || num(hf?.counts?.deleveraging) === null) add('leverage-distress','Leverage scan needs review','Collection errors or an old underlying fund scan prevent current fund-pressure highlights. Open the source for its coverage and last verified observations.',1);
    else add('leverage-distress','Fund pressure and rebalance context', `${num(hf.counts?.pressure) ?? 0} screened funds under pressure; ${num(hf.counts?.deleveraging) ?? 0} with deleveraging risk. These are inferred from delayed disclosed holdings, not observed forced sales. ETF rebalance estimates and selloff clusters remain source-specific conditional context.`,1);
  }
  const quant = get('quant');
  if (quant) {
    const screens = ['sigma','vrp','pairs','surface','ped'].map(k=>[k,records(quant[k]?.rows).length]).filter(([,n])=>n);
    if (num(quant.dispersion?.impliedCorr) !== null) screens.push(['dispersion proxy',1]);
    add('quant','Owner Lab research context', screens.length ? screens.map(([k,n])=>`${k}: ${n} observation${n === 1 ? '' : 's'}`).join(' · ') + '. Screens share prices and options inputs with the grade. Extremes alone do not establish a reversal.' : 'No populated research screens in the current snapshot.', 3);
  }
  const rhymes = get('history-rhymes');
  if (rhymes?.stage && num(rhymes.score) !== null) {
    const top = records(rhymes.highest).slice(0,3).map(r=>`${text(r.symbol)} ${num(r.pdPct) ?? '—'}%`).join(', ');
    const mkt = rhymes.marketStage?.label ? ` Whole market: ${text(rhymes.marketStage.label)}.` : '';
    add('history-rhymes','Buildout warning signs · ' + text(rhymes.stage.label), `${rhymes.score} of ${num(rhymes.total) ?? 6} AI buildout signs that came before the railroad, telecom and 2008 busts are showing${rhymes.mostLike?.name ? `; closest to ${text(rhymes.mostLike.name)}` : ''}.${mkt}${top ? ` Highest model five-year default chances: ${top}.` : ''} Equity-implied model, not market CDS quotes; a description of past patterns, not a timing call.${rhymes.stale ? ' This is the last good copy; the newest build could not rebuild it.' : ''}`, !rhymes.stale && (['late', 'bust'].includes(rhymes.stage.id) || ['late', 'bust'].includes(rhymes.marketStage?.id)) ? 1 : 3);
  }
  const historical = get('historical-data');
  if (historical) add('historical-data','Historical context', `${Object.keys(historical.indexes || {}).length} index histories. Historical analogs and seasonal paths are descriptive; revised data, overlapping samples and selection limit their forecasting value.`, 4);
  const enginesHistory = get('engines-history');
  if (enginesHistory?.enabled !== false && text(enginesHistory?.today?.line)) add('engines-history', "Today's regime fit · " + (text(enginesHistory.today.cell) || 'cell unknown'), enginesHistory.today.line, 4);
  if (get('party-tracker')) add('party-tracker','Political-cycle context','Historical party comparisons describe past returns. Small regime samples and economic confounders prevent a causal or directional prediction from party control alone.',4);
  // Explain the derived risk page rather than fabricate its browser-only live desk inputs.
  if (get('risk')) add('risk','Reconcile the risk desks','Risk analysis combines market, breadth, volume, overnight, gamma and seasonal desks in the browser. Review that live comparison for disagreement; this saved brief does not claim to reproduce its live vote.',2);
  const publicBrief = payloads['briefs.json']?.current;
  const publicState = sourceStatus(publicBrief,now,36);
  const publicRead = publicState.status === 'available' && stamp(publicBrief.generatedAtIso) && publicBrief.accessPolicyVersion === BRIEF_ACCESS_POLICY_VERSION && publicBrief.date === etClock(now).date && display.marketCardValid(publicBrief) ? structuredClone(publicBrief) : null;
  const publicSource = new Map(records(publicScan?.sources).map(s=>[s.label,s]));
  // Each public fact keeps its own source window. A short intraday window
  // (Volume, gamma) hides that fact when it lapses; it does not void the
  // whole Owner read for the evening.
  const factExpiry = label => { const s = publicSource.get(label); return stamp(s?.asOf) && num(s?.maxHours) !== null ? new Date(openDayExpiry(Date.parse(s.asOf),s.maxHours)).toISOString() : null; };
  const publicFacts = records(publicScan?.facts).map((f,i)=>({id:'public:'+i,tab:text(f.tab),source:text(f.source),title:'Public research',detail:text(f.text),asOf:null,validUntil:factExpiry(f.source),priority:3}));
  const publicCoverage = [...new Set([...rows(publicScan?.checked),...rows(publicScan?.coreChecked),...rows(publicScan?.missing)])].filter(label=>label!=='Narratives').map(label=>{
    const source=publicSource.get(label);
    const asOf=stamp(source?.asOf), maxHours=num(source?.maxHours);
    return {label,key:source?.key || null,status:source?.status || (rows(publicScan?.missing).includes(label)?'missing':'available'),audience:'public',asOf,maxHours,staleAt:asOf && maxHours !== null ? new Date(openDayExpiry(Date.parse(asOf),maxHours)).toISOString() : null};
  });
  const core = display.marketCardValid(publicCore) ? publicCore : {};
  const breadth = core.breadth && num(core.breadth.up) != null && num(core.breadth.down) != null ? core.breadth : null;
  if (regime && breadth) {
    const total = breadth.up + breadth.down + (num(breadth.flat) || 0);
    if (total > 0 && ((regime.state === 'risk-on' && breadth.down > breadth.up) || (['risk-off','severe-risk-off'].includes(regime.state) && breadth.up > breadth.down))) {
      add('risk','Market and breadth disagree', `The cross-asset regime reads ${regime.state}, while tracked breadth has ${breadth.up} advances and ${breadth.down} declines. Confirm participation and credit before extending the regime's direction to individual stocks.`,0);
    }
  }
  // Every window counts open market days only (openDayExpiry), so the last
  // brief before a weekend or holiday stays readable until the next market
  // day's builds replace it.
  const expiryTimes = coverage.filter(s=>s.status==='available').map(s=>Date.parse(s.staleAt));
  if (leverage && sourceStatus(leverage.hotFunds,now,48).status==='available') expiryTimes.push(openDayExpiry(Date.parse(sourceStatus(leverage.hotFunds,now,48).asOf),48));
  if(publicRead)expiryTimes.push(openDayExpiry(Date.parse(publicRead.generatedAtIso),36));
  if(scenarios.length)expiryTimes.push(openDayExpiry(Date.parse(scenarioStatus.asOf),96));
  for(const f of forecasts)expiryTimes.push(Date.parse(f.cutoffAt)+45*86400000);
  const validUntil = new Date(Math.min(openDayExpiry(now,24),...expiryTimes.filter(t=>t>now))).toISOString();
  const available = coverage.filter(s=>s.status==='available').length;
  findings.sort((a,b)=>a.priority-b.priority);
  const material = findings.filter(f=>f.priority<=1);
  const headline = material[0]?.title || 'Owner research needs fresh evidence';
  // What moved since the previous Owner brief: findings whose wording changed,
  // material findings that are new, and material findings that dropped out.
  const comparable = previous?.version === OWNER_BRIEF_VERSION && Date.parse(previous.builtAtIso) < now;
  const before = comparable ? records(previous.findings) : [];
  const changes = comparable ? [
    ...findings.filter(f=> { const b = before.find(p=>p.id===f.id); return b && (b.detail!==f.detail || b.title!==f.title); })
      .slice(0,6).map(f=>({kind:'changed',id:f.id,tab:f.tab,title:f.title,detail:f.detail})),
    ...findings.filter(f=>f.priority<=1 && !before.some(p=>p.id===f.id)).slice(0,3).map(f=>({kind:'new',id:f.id,tab:f.tab,title:f.title,detail:f.detail})),
    ...before.filter(p=>p.priority<=1 && typeof p.title==='string' && typeof p.tab==='string' && !findings.some(f=>f.id===p.id)).slice(0,3).map(p=>({kind:'dropped',id:typeof p.id==='string'?p.id:null,tab:p.tab,title:p.title,detail:typeof p.detail==='string'?p.detail:''})),
  ].slice(0,8) : [];
  const changesSince = comparable ? previous.builtAtIso : null;
  const report = { version:OWNER_BRIEF_VERSION, builtAtIso, date:etClock(now).date, validUntil,
    status:available ? 'ready':'insufficient-data', headline,
    summary: `${available} of ${coverage.length} Owner desks have usable dated snapshots. ${scenarios.length ? 'The scenario desk supplies conditional paths for the next several sessions.' : 'No fresh conditional market paths are available.'} ${ideas.length ? 'Review the shortlist alongside counterevidence and source entry restrictions.' : 'No usable decision shortlist is available.'}`,
    publicRead, publicCore: structuredClone(core),
    findings, publicFacts:publicFacts.slice(0,32), coverage:[...coverage,...publicCoverage],
    scenarios, catalysts, ideas, forecasts, changes, changesSince,
    desk: { controls: ctl, webull: wb, ...(Array.isArray(desk?.notAtWebull) ? { notAtWebull: desk.notAtWebull.filter(x=>typeof x==='string').slice(0,200) } : {}), limitHolds, policy: pol.slice(0,8), ...(record(desk?.recent) ? { recent: desk.recent } : {}), ...(ca.length ? { corpActions: ca.slice(0,8) } : {}), ...(nr ? { newsReview: { count: num(nr.count), needsReview: num(nr.needsReview) } } : {}), ...(checks ? { dataChecks: { mode: checks.mode, counts: checks.counts, failed: checks.feeds.filter(f=>f.state==='fail').map(f=>f.id) } } : {}) },
    priorities: material.slice(0,4),
    limits:['Conditional outcomes are research scenarios, not calibrated probabilities or price forecasts.', 'Owner desks often reuse the same prices, filings and rubric. Agreement is not independent confirmation.', 'Research timestamps and frozen forecast cutoffs are preserved. A newly assembled brief does not refresh its inputs.', 'This brief does not change grades, entry approvals, sizing, exits or broker orders. Live account fit is not assessed.'],
    methodology:'Curated from existing public and Owner research on each full site build. No additional provider requests or model calls.',
  };
  if (!display.valid(report)) throw new Error('Owner brief failed its serialized data contract');
  return report;
}
