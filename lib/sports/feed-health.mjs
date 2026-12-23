// Sports feed health (audit 2026-12-13, SB-4): what each props scan's outside
// feeds answered, kept so Data Health can show it. Until now the states and
// PropLine's daily request count were only printed in the scan's log, so a
// feed that quietly stopped, or a free key nearing its 1,000 requests a day,
// showed nowhere on the site.
//
// One small record (`markets/feed-health.json`): per sport, the newest scan's
// time, each feed's state there and the last time it read ok, and PropLine's
// newest count of the key's requests that day (UTC; the count PropLine sends
// back, which falls when its day resets). States only, no lines, players or
// prices. Pure except recordFeedHealth / loadFeedHealth.

import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';

export const FEED_HEALTH_VERSION = 1;
// PropLine's free key: warn at 80% of the day's requests (800 of 1,000).
export const PROPLINE_QUOTA_WARN = 0.8;
// Scans run hourly 14:00 to 04:00 UTC, so a nine-hour overnight gap is
// normal; a scan older than this has stopped.
export const FEED_STALE_HOURS = 20;

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const STATE = /^[a-z_]{1,24}$/;
const st = (v) => (typeof v === 'string' && STATE.test(v) ? v : null);

// The feed states of one loadPropSources result (states only).
export function feedStates(sources) {
  const R = sources?.reference || null;
  const out = {
    lines: st(sources?.lines?.state),
    injuries: st(sources?.injuries?.state),
    book_prices: st(R?.state),
    game_lines: st(R?.game_lines_state),
    extra_books: st(R?.extra_books_state),
    pickem_apps: R?.pickem_apps ? st(R?.pickem_state) : null,
    kalshi_props: st(R?.kalshi?.state),
    lineups: st(sources?.lineups?.state),
    nba_official: st(sources?.injuries?.official?.state),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

export function foldFeedHealth(prior, sport, sources, now = Date.now()) {
  const rec = prior && typeof prior === 'object' && prior.sports && typeof prior.sports === 'object' ? prior : { schema_version: FEED_HEALTH_VERSION, sports: {} };
  const at = new Date(now).toISOString(), day = utcDay(now);
  const was = rec.sports[sport] && typeof rec.sports[sport] === 'object' ? rec.sports[sport] : {};
  const states = feedStates(sources);
  const lastOk = { ...(was.last_ok_utc || {}) };
  for (const [f, s] of Object.entries(states)) if (s === 'ok') lastOk[f] = at;
  const q = sources?.propline_quota;
  const used = Number.isFinite(q?.used) ? q.used : null, limit = Number.isFinite(q?.limit) ? q.limit : null;
  const propline = used == null ? (was.propline || null) : { day, used, limit: limit ?? null, at };
  // This sport's own PropLine requests today (its scans' counts, summed per
  // UTC day; lib/sports/propline-budget.mjs reads it), and the newest scan's
  // budget level and what it left out.
  const sent = Number.isFinite(sources?.propline_requests) ? sources.propline_requests : 0;
  const earlier = was.propline_spent && was.propline_spent.day === day && Number.isFinite(was.propline_spent.n) ? was.propline_spent.n : 0;
  const spent = { day, n: earlier + sent };
  const budget = sources?.propline_budget && typeof sources.propline_budget === 'object'
    ? { level: st(sources.propline_budget.level), drop: (sources.propline_budget.drop || []).map(st).filter(Boolean).slice(0, 4) } : null;
  rec.sports[sport] = { scanned_utc: at, states, last_ok_utc: lastOk, ...(propline ? { propline } : {}), propline_spent: spent, ...(budget?.level ? { propline_budget: budget } : {}) };
  rec.schema_version = FEED_HEALTH_VERSION;
  rec.updated_utc = at;
  return rec;
}

export async function recordFeedHealth(store, sport, sources, now = Date.now()) {
  const key = sportsKey('feed-health');
  const prior = await readSportsJson(store, key).catch(() => null);
  const rec = foldFeedHealth(prior, sport, sources, now);
  await writeSportsJson(store, key, rec);
  return rec.sports[sport];
}

export async function loadFeedHealth(store) {
  if (!store || typeof store.rawGet !== 'function') return null;
  return readSportsJson(store, sportsKey('feed-health')).catch(() => null);
}

// PropLine's count as a share of its limit, with the warning flag.
export function quotaView(p, now = Date.now()) {
  if (!p || !Number.isFinite(p.used)) return null;
  const today = p.day === utcDay(now);
  const limit = Number.isFinite(p.limit) && p.limit > 0 ? p.limit : null;
  const share = limit ? Math.round((p.used / limit) * 1000) / 1000 : null;
  return { day: p.day, today, used: p.used, limit, share, warn: today && share != null && share >= PROPLINE_QUOTA_WARN, at: p.at || null };
}

// Rows for Data Health: one per sport and feed, worst first.
export function feedHealthView(rec, now = Date.now()) {
  const rows = [];
  const bySport = {};
  let quota = null;
  for (const [sport, s] of Object.entries(rec?.sports || {})) {
    const age = now - Date.parse(s?.scanned_utc || '');
    const stale = !Number.isFinite(age) || age > FEED_STALE_HOURS * 3600000;
    for (const [feed, state] of Object.entries(s?.states || {})) {
      const quiet = ['skipped', 'off', 'not_configured'].includes(state);
      rows.push({ sport, feed, state: stale ? 'stale' : state, scanned_utc: s.scanned_utc || null, last_ok_utc: s.last_ok_utc?.[feed] || null, ok: !stale && (state === 'ok' || quiet) });
    }
    const q = quotaView(s?.propline, now);
    // PropLine counts one key's requests across sports: keep the highest.
    if (q && (!quota || (q.today && !quota.today) || (q.today === quota.today && q.used > quota.used))) quota = q;
    const spentToday = s?.propline_spent?.day === utcDay(now) ? s.propline_spent.n : 0;
    bySport[sport] = { requests_today: spentToday, ...(s?.propline_budget?.level ? { budget: s.propline_budget.level, left_out: s.propline_budget.drop || [] } : {}) };
  }
  rows.sort((a, b) => (a.ok === b.ok ? 0 : a.ok ? 1 : -1) || a.sport.localeCompare(b.sport) || a.feed.localeCompare(b.feed));
  return { updated_utc: rec?.updated_utc || null, rows, propline_quota: quota, propline_by_sport: bySport };
}
