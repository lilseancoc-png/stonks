// Kalshi's contracts on company results (2026-12-28, build 32): revenue, EPS
// and guidance, saved every day beside what analysts expect. Owner-only and
// context only: nothing here reaches a grade, a pick, an engine, the odds
// tracker's own contracts or the AI. No AI call.
//
// Where the prices come from: the tracker already downloads Kalshi's whole
// list of open events once a day (updatePredictionState). `harvestListing`
// looks through that same list, so the saver costs no extra call. After the
// Top Picks step, on builds that do not run Top Picks, `readMissing` makes at
// most DIRECT_CALLS slow reads: how contracts that left the list came out, and
// companies reporting within ten days that a full list did not show.
//
// One event is a ladder: "above $13.26 billion", "above $13.32 billion", ...
// Each step's price is the market's chance of landing above it, so the ladder
// gives a middle (50%) and the range between its 75% and 25% points.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createClient, kalshiQuote, KALSHI_MIN_GAP_MS, PREDICTION_USER_AGENT } from './venues.mjs';
import { etDate, daysBetween } from './history.mjs';
import { round } from '../crowd/util.mjs';

export const EARNINGS_ODDS_KEY = 'earnings-odds.json';
export const EARNINGS_ODDS_STATE_KEY = 'earnings-odds-state.json';
export const EARNINGS_ODDS_VERSION = 1;
export const DIRECT_CALLS = 20;            // slow reads a build, after Top Picks
export const DIRECT_GAP_MS = 2000;         // one at a time, this far apart
export const DIRECT_MAX_MS = 75000;
export const REPORT_WINDOW_DAYS = 10;
export const THIN_VOLUME = 1000;           // contracts traded across the ladder
export const THIN_SPREAD = 0.1;            // average gap between bid and ask
// Every step is kept for the newest days; older days keep the middle, the
// range and the analysts (the dated archive holds each day's full copy).
const DAYS_KEPT = 140, STEP_DAYS = 10, SETTLED_DAYS_KEPT = 5, SETTLED_KEPT = 600, LOST_AFTER_DAYS = 75;

// Six digits are plenty for a level read between two steps.
const level = (v) => (v == null ? null : Number(v.toPrecision(6)));
const num = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };
const KINDS = { REV: 'revenue', EPS: 'eps', GUIDREV: 'guidance-revenue', GUIDREVA: 'guidance-revenue', GUIDCAPEX: 'guidance-capex', GUIDCAPEXA: 'guidance-capex', GUIDEBITDA: 'guidance-ebitda' };
const SERIES = /^KX([A-Z]+?)(GUIDREVA|GUIDREV|GUIDCAPEXA|GUIDCAPEX|GUIDEBITDA|REV|EPS)$/;
const ALIAS = { BRKB: 'BRK.B' };
export const isGuidance = (kind) => String(kind).startsWith('guidance');

// "KXNFLXREV" -> { symbol, kind, annual }; null for product lines (iPhone
// sales) and companies outside `universe`.
export function earningsSeries(ticker, universe = null) {
  const m = SERIES.exec(String(ticker || ''));
  if (!m) return null;
  const symbol = ALIAS[m[1]] || m[1];
  if (universe && !universe.has(symbol)) return null;
  return { symbol, kind: KINDS[m[2]], annual: /A$/.test(m[2]) };
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
export function periodOf(event, market, annual = false) {
  const words = `${event?.sub_title || ''} ${event?.title || ''}`;
  const year = annual || /\d{2}FY$/.test(String(event?.event_ticker || '')) || /\b(?:fiscal|FY)\s*\d{4}\b/i.test(words);
  const q = /\b(Q[1-4])\s+(\d{4})\b/.exec(words), fy = /\b(\d{4})\b/.exec(words);
  const d = /fiscal period end date:\s*([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})/i.exec(String(market?.rules_secondary || ''));
  const month = d ? MONTHS[d[1].toLowerCase()] : null;
  return { type: year ? 'year' : 'quarter', label: !year && q ? `${q[1]} ${q[2]}` : fy ? `FY ${fy[1]}` : null, end: month ? `${d[3]}-${String(month).padStart(2, '0')}-${String(d[2]).padStart(2, '0')}` : null };
}

// Profit per share is GAAP or adjusted, and the two can be far apart; the
// series title says which one settles the contract.
const basisOf = (kind, title) => (kind !== 'eps' ? null : /non-?gaap|adjusted|core/i.test(title || '') ? 'adjusted' : /gaap/i.test(title || '') ? 'GAAP' : null);

// One step's chance: the middle of bid and ask when both are there and no more
// than 20 points apart. A last trade can be weeks old here, so it is not used.
const stepChance = (q) => (q.bid != null && q.ask != null && q.ask > 0 && q.ask >= q.bid && q.ask - q.bid <= 0.2001 ? (q.bid + q.ask) / 2 : null);

// The ladder as chances that never rise with the step (neighbours that cross
// are averaged), then the level each chance falls on.
export function ladderRead(steps) {
  const xs = steps.filter((s) => s.p != null).sort((a, b) => a.k - b.k);
  const out = { mid: null, lo: null, hi: null, bound: null };
  if (xs.length < 3) return out;
  const pools = [];
  for (const s of xs) {
    pools.push({ p: s.p, n: 1 });
    while (pools.length > 1 && pools.at(-1).p > pools.at(-2).p) { const b = pools.pop(), a = pools.pop(); pools.push({ p: (a.p * a.n + b.p * b.n) / (a.n + b.n), n: a.n + b.n }); }
  }
  const ps = pools.flatMap((x) => Array(x.n).fill(x.p));
  const at = (chance) => {
    if (ps[0] < chance || ps.at(-1) > chance) return null;
    for (let i = 1; i < ps.length; i++) if (ps[i] <= chance) return ps[i - 1] === ps[i] ? xs[i].k : xs[i - 1].k + (xs[i].k - xs[i - 1].k) * (ps[i - 1] - chance) / (ps[i - 1] - ps[i]);
    return null;
  };
  out.mid = at(0.5); out.lo = at(0.75); out.hi = at(0.25);
  if (out.mid == null) out.bound = ps[0] < 0.5 ? { side: 'below', k: xs[0].k } : { side: 'above', k: xs.at(-1).k };
  return out;
}

// One Kalshi event as a ladder. Null when it is not a set of "above" steps.
export function readLadder(event, { symbol, kind, annual = false, title = '' } = {}) {
  const markets = Array.isArray(event?.markets) ? event.markets : [];
  const steps = [];
  let noData = null, volume = 0, openInterest = 0, spread = 0, quoted = 0;
  for (const m of markets) {
    const q = kalshiQuote(m), k = num(m?.floor_strike);
    volume += q.volume || 0; openInterest += q.openInterest || 0;
    if (/^greater/.test(String(m?.strike_type || '')) && k != null) {
      if (q.status !== 'open') continue;
      steps.push({ k, p: stepChance(q) });
      if (q.bid != null && q.ask != null && q.ask > 0) { spread += q.ask - q.bid; quoted++; }
    } else if (/^no data$/i.test(String(m?.yes_sub_title || '').trim())) noData = stepChance(q);
  }
  if (!steps.length) return null;
  steps.sort((a, b) => a.k - b.k);
  // A guidance contract also resolves No when the company gives no guidance at
  // all, so its chances only read as a ladder when Kalshi prices that too.
  const guide = isGuidance(kind);
  const read = guide && noData == null ? { mid: null, lo: null, hi: null, bound: null } : ladderRead(guide ? steps.map((s) => ({ k: s.k, p: s.p == null ? null : Math.min(1, s.p / Math.max(0.05, 1 - noData)) })) : steps);
  const first = markets.find((m) => m?.rules_secondary) || markets[0];
  const line = /line labeled\s+[“"]([^”"]{2,80})[”"]/.exec(String(first?.rules_secondary || ''))?.[1] || null;
  return {
    event: String(event.event_ticker), symbol, kind, title: String(event.title || '').slice(0, 140), period: periodOf(event, first, annual), basis: basisOf(kind, title), line,
    steps: steps.map((s) => ({ k: s.k, p: round(s.p, 3) })), ...read, volume: Math.round(volume), openInterest: Math.round(openInterest),
    spread: quoted ? round(spread / quoted, 3) : null, thin: volume < THIN_VOLUME || !quoted || spread / quoted > THIN_SPREAD,
    closeTime: first?.close_time || null,
  };
}

// --- state -------------------------------------------------------------------------
export const emptyEarningsOdds = () => ({ version: EARNINGS_ODDS_VERSION, series: {}, events: {}, listed: null, tried: null });
const readJson = async (dir, key) => { try { return JSON.parse(await readFile(resolve(dir, key), 'utf8')); } catch { return null; } };
export async function readEarningsOddsPrior(dataDir) {
  const [state, page] = await Promise.all([readJson(dataDir, EARNINGS_ODDS_STATE_KEY), readJson(dataDir, EARNINGS_ODDS_KEY)]);
  return { state: state?.version === EARNINGS_ODDS_VERSION && state.events ? state : null, page };
}
export async function writeEarningsOdds(dataDir, { state, page }) {
  if (state) await writeFile(resolve(dataDir, EARNINGS_ODDS_STATE_KEY), JSON.stringify(state), 'utf8');
  if (page) await writeFile(resolve(dataDir, EARNINGS_ODDS_KEY), JSON.stringify(page), 'utf8');
}

// One row per event per ET day; a second look the same day replaces that row.
function keep(state, ladder, nowMs) {
  const d = etDate(nowMs), old = state.events[ladder.event];
  if (old?.result) return;
  const { event, steps, mid, lo, hi, bound, volume, openInterest, spread, thin, ...head } = ladder;
  const ev = { ...(old || { firstSeen: d }), ...head, seen: d, days: old?.days || [] };
  const row = { d, at: new Date(nowMs).toISOString(), mid: level(mid), lo: level(lo), hi: level(hi), ...(bound ? { bound } : {}), v: volume, oi: openInterest, sp: spread, thin, steps: steps.map((s) => [s.k, s.p]) };
  const at = ev.days.findIndex((r) => r.d === d);
  if (at >= 0) ev.days[at] = { ...(ev.days[at].an != null ? { an: ev.days[at].an } : {}), ...row }; else ev.days.push(row);
  ev.days = ev.days.slice(-DAYS_KEPT);
  for (const r of ev.days.slice(0, -STEP_DAYS)) delete r.steps;
  state.events[event] = ev;
}

// The day's Kalshi list as the tracker read it (`events` with their markets,
// `series` its ticker -> { title } map). One day's list can be read over
// several builds, so this only ever adds.
export function harvestListing(state, { events = [], series = null, universe = [], date = null, complete = false, nowMs = Date.now() } = {}) {
  const set = new Set(universe);
  let kept = 0;
  if (series?.size) {
    const found = {};
    for (const [ticker, info] of series) if (earningsSeries(ticker, set)) found[ticker] = String(info?.title || '').slice(0, 90);
    // Added to what earlier lists named: a day when one of Kalshi's category
    // reads failed must not drop half the companies.
    state.series = { ...Object.fromEntries(Object.entries(state.series).filter(([t]) => earningsSeries(t, set))), ...found };
  }
  for (const ev of events) {
    const s = earningsSeries(ev?.series_ticker, set);
    if (!s) continue;
    const ladder = readLadder(ev, { ...s, title: state.series[ev.series_ticker] || '' });
    if (ladder) { keep(state, ladder, nowMs); kept++; }
  }
  state.listed = { date: date || etDate(nowMs), complete: !!complete || (state.listed?.date === date && !!state.listed.complete) };
  return kept;
}

// How an event came out: the number every settled step carries.
export function resultOf(event) {
  const markets = Array.isArray(event?.markets) ? event.markets : [];
  const done = markets.filter((m) => ['yes', 'no'].includes(String(m?.result || '').toLowerCase()));
  if (!done.length || done.length < markets.length) return null;
  const values = [...new Set(done.map((m) => String(m.expiration_value ?? '').trim()).filter(Boolean))];
  const closed = done.map((m) => m.close_time).filter((t) => Number.isFinite(Date.parse(t))).sort()[0] || null;
  return { value: values.length === 1 ? num(values[0].replace(/[$,]/g, '')) : null, closedAt: closed };
}
function settle(ev, result, nowMs) {
  ev.result = { ...result, readAt: new Date(nowMs).toISOString() };
  // The last look on a day before the contract closed: a look on the day
  // itself can already hold the news of a morning report.
  const day = result.closedAt ? etDate(Date.parse(result.closedAt)) : etDate(nowMs);
  ev.last = ev.days.filter((r) => r.d < day).at(-1) || null;
  ev.days = ev.days.filter((r) => r.d < day).slice(-SETTLED_DAYS_KEPT);
}

// What the slow reads would ask for, most useful first. A company counts as
// missed only once the day's list was read to its end.
export function missingReads(state, { nextReports = {}, nowMs = Date.now() } = {}) {
  const today = etDate(nowMs), tried = new Set(state.tried?.date === today ? state.tried.keys : []), out = [];
  if (state.listed?.date !== today || !state.listed.complete) return out;
  for (const [event, ev] of Object.entries(state.events)) if (!ev.result && ev.seen < today && !tried.has(event)) out.push({ key: event, path: `/events/${encodeURIComponent(event)}?with_nested_markets=true` });
  const seen = new Set(Object.values(state.events).filter((ev) => ev.seen === today).map((ev) => ev.symbol + '|' + ev.kind));
  const near = [];
  for (const [ticker, title] of Object.entries(state.series)) {
    const s = earningsSeries(ticker), in_ = s && nextReports[s.symbol] ? daysBetween(today, nextReports[s.symbol]) : null;
    if (in_ == null || in_ < 0 || in_ > REPORT_WINDOW_DAYS || tried.has(ticker) || seen.has(s.symbol + '|' + s.kind)) continue;
    near.push({ in_, key: ticker, series: { ...s, title }, path: `/events?series_ticker=${encodeURIComponent(ticker)}&status=open&with_nested_markets=true&limit=10` });
  }
  return [...out, ...near.sort((a, b) => a.in_ - b.in_ || a.key.localeCompare(b.key)).map(({ in_, ...r }) => r)];
}

async function plainFetchJson(url, { timeoutMs = 8000 } = {}) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': PREDICTION_USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

// The slow reads: one at a time, two seconds apart, at most DIRECT_CALLS, and
// none after the first "too many requests" answer.
export async function readMissing(state, { nextReports = {}, nowMs = Date.now(), fetchJson = plainFetchJson, clientOptions = {} } = {}) {
  const jobs = missingReads(state, { nextReports, nowMs }), out = { wanted: jobs.length, calls: 0, settled: 0, found: 0, stopped: null };
  if (!jobs.length) return out;
  let refused = false;
  const once = async (url, opts) => {
    if (refused) throw Object.assign(new Error('stopped after a rate limit'), { budget: true });
    try { return await fetchJson(url, opts); } catch (err) { if (err?.status === 429) refused = true; throw err; }
  };
  const client = createClient({ fetchJson: once, budget: DIRECT_CALLS, concurrency: 1, maxMs: DIRECT_MAX_MS, minGapMs: { kalshi: Math.max(DIRECT_GAP_MS, KALSHI_MIN_GAP_MS), polymarket: 0 }, rateWaitMs: 0, rateWaitMaxMs: 0, ...clientOptions });
  const today = etDate(nowMs);
  if (state.tried?.date !== today) state.tried = { date: today, keys: [] };
  for (const job of jobs) {
    if (refused || client.left() < 1) break;
    let body;
    try { body = await client.kalshi(job.path); } catch (err) {
      if (err?.status === 404) { state.tried.keys.push(job.key); continue; }
      if (refused || err?.budget) break;
      continue;
    }
    state.tried.keys.push(job.key);
    if (job.series) {
      for (const ev of Array.isArray(body?.events) ? body.events : []) { const l = readLadder(ev, job.series); if (l) { keep(state, l, nowMs); out.found++; } }
      continue;
    }
    const event = body?.event ? { ...body.event, markets: Array.isArray(body.event.markets) && body.event.markets.length ? body.event.markets : body.markets } : null;
    const result = event ? resultOf(event) : null;
    if (result) { settle(state.events[job.key], result, nowMs); out.settled++; continue; }
    const old = state.events[job.key], ladder = event ? readLadder(event, { symbol: old.symbol, kind: old.kind, annual: old.period?.type === 'year', title: old.basis || '' }) : null;
    if (ladder) { keep(state, { ...ladder, basis: old.basis }, nowMs); out.found++; }
  }
  out.calls = client.calls; out.stopped = refused ? 'rate limit' : client.stopped;
  return out;
}

// --- analysts ------------------------------------------------------------------------
// The analysts' average for the same period, from the estimates the build
// already holds. EPS estimates are adjusted profit, so they are shown beside a
// GAAP contract with a note and never scored against it.
export function analystFor(ev, fundamentals) {
  if (!ev?.period?.end || !['revenue', 'eps'].includes(ev.kind)) return null;
  const rows = ev.kind === 'revenue' ? fundamentals?.revenueForwardEstimates : fundamentals?.epsForwardEstimates;
  const want = ev.period.type === 'year' ? /y$/ : /q$/;
  let best = null;
  for (const r of Array.isArray(rows) ? rows : []) {
    const value = num(r?.value), gap = r?.date ? Math.abs(daysBetween(String(r.date).slice(0, 10), ev.period.end)) : NaN;
    if (value == null || !want.test(String(r.period || '')) || !(gap <= 16) || (ev.kind === 'revenue' && !(value > 0))) continue;
    if (!best || gap < best.gap) best = { gap, value };
  }
  return best ? best.value : null;
}

const missOf = (guess, actual) => (guess == null || !(Math.abs(actual) > 0) ? null : Math.min(1, Math.abs(guess - actual) / Math.abs(actual)));
const average = (xs) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 4) : null);

// The page file. Writes today's analyst figure onto each event's row, drops
// what is long gone, and scores settled quarters.
export function buildEarningsOdds(state, { chains = {}, nowMs = Date.now(), nowIso = new Date(nowMs).toISOString() } = {}) {
  const today = etDate(nowMs), companies = {}, settled = [];
  for (const [id, ev] of Object.entries(state.events)) if (!ev.result && daysBetween(ev.seen, today) > LOST_AFTER_DAYS) delete state.events[id];
  const done = Object.entries(state.events).filter(([, ev]) => ev.result).sort((a, b) => String(b[1].result.closedAt || b[1].result.readAt).localeCompare(String(a[1].result.closedAt || a[1].result.readAt)));
  for (const [id] of done.slice(SETTLED_KEPT)) delete state.events[id];
  for (const [event, ev] of Object.entries(state.events)) {
    const fundamentals = chains?.[ev.symbol]?.fundamentals;
    if (ev.result) {
      if (!ev.last || isGuidance(ev.kind) || ev.result.value == null) continue;
      const kalshi = missOf(ev.last.mid, ev.result.value), analysts = ev.kind === 'revenue' ? missOf(ev.last.an, ev.result.value) : null;
      settled.push({ event, symbol: ev.symbol, kind: ev.kind, period: ev.period, basis: ev.basis, day: ev.last.d, kalshi: ev.last.mid, analysts: ev.last.an ?? null, actual: ev.result.value, closedAt: ev.result.closedAt, kalshiMiss: round(kalshi, 4), analystsMiss: round(analysts, 4), thin: !!ev.last.thin });
      continue;
    }
    const row = ev.days.at(-1);
    if (!row) continue;
    if (row.d === today) { const an = analystFor(ev, fundamentals); if (an != null) row.an = an; }
    const past = ev.days.filter((r) => r.mid != null && daysBetween(r.d, row.d) >= 7).at(-1);
    (companies[ev.symbol] ||= []).push({
      event, kind: ev.kind, title: ev.title, period: ev.period, basis: ev.basis, line: ev.line, asOf: row.at, mid: row.mid, lo: row.lo, hi: row.hi, ...(row.bound ? { bound: row.bound } : {}),
      steps: row.steps.map(([k, p]) => ({ k, p })), volume: row.v, openInterest: row.oi, spread: row.sp, thin: !!row.thin, analysts: row.an ?? null,
      weekAgo: past && row.mid != null ? { day: past.d, mid: past.mid } : null, firstSeen: ev.firstSeen,
      url: 'https://kalshi.com/markets/' + event.split('-')[0].toLowerCase(),
    });
  }
  const order = ['revenue', 'eps', 'guidance-revenue', 'guidance-capex', 'guidance-ebitda'];
  for (const list of Object.values(companies)) list.sort((a, b) => String(a.period.end || '9').localeCompare(String(b.period.end || '9')) || order.indexOf(a.kind) - order.indexOf(b.kind) || a.event.localeCompare(b.event));
  settled.sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)));
  const scoreOf = (rows) => { const both = rows.filter((r) => r.kalshiMiss != null && r.analystsMiss != null); return { n: both.length, kalshi: average(both.map((r) => r.kalshiMiss)), analysts: average(both.map((r) => r.analystsMiss)), kalshiCloser: both.filter((r) => r.kalshiMiss < r.analystsMiss).length }; };
  const revenue = settled.filter((r) => r.kind === 'revenue');
  return {
    version: EARNINGS_ODDS_VERSION, builtAtIso: nowIso, listed: state.listed, seriesCount: Object.keys(state.series).length,
    counts: { companies: Object.keys(companies).length, events: Object.values(companies).reduce((n, l) => n + l.length, 0), settled: settled.length },
    companies, settled: settled.slice(0, 200),
    score: { revenue: scoreOf(revenue), revenueTraded: scoreOf(revenue.filter((r) => !r.thin)), eps: { n: settled.filter((r) => r.kind === 'eps' && r.kalshiMiss != null).length, kalshi: average(settled.filter((r) => r.kind === 'eps' && r.kalshiMiss != null).map((r) => r.kalshiMiss)) } },
    limits: [
      'Context only: these prices do not move a grade, a pick, an engine trade or the forecast.',
      `A ladder is marked thin when fewer than ${THIN_VOLUME.toLocaleString('en-US')} contracts have traded across it or the average gap between bid and ask is wider than ${Math.round(THIN_SPREAD * 100)} cents.`,
      'Kalshi settles profit per share on the GAAP figure; analysts forecast adjusted profit, so the two are not the same number and are not scored against each other.',
      'A guidance contract also pays nothing when the company gives no guidance, so its prices are shown as they are, without a middle.',
      'Scores compare the last look on a day before the contract closed with the number Kalshi settled on.',
    ],
  };
}
