// PropLine request budget per sport (Sports research item 6, 2026-12-22).
//
// The free PropLine key allows 1,000 requests a UTC day across every sport,
// the Owner's board, the MCP and the NBA research collector. On 2026-12-11 the
// key reached about 750; on 2026-12-21 (NBA, NFL and soccer, scans every 30
// minutes in the evening) about 315. MLB adds one more sport from late March,
// so each scheduled scan now reads the day's count before it asks for
// anything and leaves out the reads that only feed displays once the key runs
// short:
//
//   ok     under 75% of the day's limit: every read, as before
//   tight  75%+ (or the sport past its own share once the key is past 60%):
//          no extra-books request (Underdog, Polymarket US, Hard Rock and the
//          pick'em apps; book grid and line history only, never a pick)
//   low    88%+: also no game spreads / totals / moneylines (best bets and the
//          team panels keep the last archived line), and the NBA research
//          collector reads nothing
//   stop   95%+: also no NBA lineups (picks fall back to the injury report,
//          marked lineup-unconfirmed: no starting role, no confirmed-inactive
//          skip); PrizePicks lines, the sportsbook player prices and injuries
//          still read
//
// The rest of the day (5% at the top, and each sport's unused share) stays
// for the Owner's board and the MCP. The day's count is PropLine's own
// (X-Daily-Used, the highest any sport saw on its last scan that UTC day), so
// it lags by one scan; each sport's own count is the requests its scans made
// (`propline_requests`, kept in markets/feed-health.json). Pure: no request,
// no AI. Switch: Owner Settings site switch SPORTS_PROPLINE_BUDGET (off =
// every read, as before).

export const PROPLINE_BUDGET_VERSION = 'propline-budget-1';
export const PROPLINE_BUDGET = Object.freeze({
  // The free key's daily requests when PropLine sends no limit header.
  limit: 1000,
  // Each sport's share of the day; the rest (10%) is for Owner pages, the
  // MCP and the NBA research collector. A share is a soft line: a sport past
  // it only gives up its extra-books read, and only once the key is past
  // `overShareAt`.
  shares: Object.freeze({ nba: 0.35, nfl: 0.25, mlb: 0.2, soccer: 0.1 }),
  overShareAt: 0.6,
  // Highest first. `drop` names loadPropSources parts (plus 'extra_books').
  levels: Object.freeze([
    Object.freeze({ level: 'stop', at: 0.95, drop: Object.freeze(['extra_books', 'game_lines', 'lineups']) }),
    Object.freeze({ level: 'low', at: 0.88, drop: Object.freeze(['extra_books', 'game_lines']) }),
    Object.freeze({ level: 'tight', at: 0.75, drop: Object.freeze(['extra_books']) }),
  ]),
  // The NBA research collector (research only) reads nothing from `low` up.
  researchStopAt: 'low',
});

const RANK = { ok: 0, tight: 1, low: 2, stop: 3 };
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const r3 = (x) => Math.round(x * 1000) / 1000;

export const budgetOn = (env = process.env) => String(env?.SPORTS_PROPLINE_BUDGET ?? '1') !== '0';

// The key's count today from the feed-health record: the highest any sport
// saw on its last scan this UTC day (PropLine counts one key across sports).
export function keyUsedToday(rec, now = Date.now()) {
  const day = utcDay(now);
  let used = null, limit = null;
  for (const s of Object.values(rec?.sports || {})) {
    const p = s?.propline;
    if (!p || p.day !== day || !Number.isFinite(p.used)) continue;
    if (used == null || p.used > used) used = p.used;
    if (Number.isFinite(p.limit) && p.limit > 0) limit = p.limit;
  }
  return { day, used, limit: limit || PROPLINE_BUDGET.limit };
}

// This sport's own requests today (its scans' counts, summed per UTC day).
export function sportSpentToday(rec, sport, now = Date.now()) {
  const s = rec?.sports?.[sport]?.propline_spent;
  return s && s.day === utcDay(now) && Number.isFinite(s.n) ? s.n : 0;
}

// What one scheduled read of `sport` may ask for now. `research` = the NBA
// research collector (reads nothing from `researchStopAt` up).
export function budgetFor(rec, sport, { now = Date.now(), env = process.env, research = false } = {}) {
  const { day, used, limit } = keyUsedToday(rec, now);
  const share = used == null ? 0 : used / limit;
  const spent = sportSpentToday(rec, sport, now);
  const allowance = Math.round(limit * (PROPLINE_BUDGET.shares[sport] ?? 0.1));
  const over = spent >= allowance;
  const base = { version: PROPLINE_BUDGET_VERSION, day, used, limit, share: r3(share), spent, allowance, over };
  if (!budgetOn(env)) return { ...base, level: 'off', drop: [], skip_all: false };
  let level = 'ok', drop = [];
  for (const L of PROPLINE_BUDGET.levels) if (share >= L.at) { level = L.level; drop = [...L.drop]; break; }
  if (level === 'ok' && over && share >= PROPLINE_BUDGET.overShareAt) { level = 'tight'; drop = ['extra_books']; }
  const skipAll = !!research && RANK[level] >= RANK[PROPLINE_BUDGET.researchStopAt];
  return { ...base, level, drop, skip_all: skipAll };
}

// The parts a scan asks for once the budget's drops are taken out. Lines,
// injuries and the sportsbook player prices are never dropped.
export function partsAfterBudget(parts, budget) {
  const drop = new Set(budget?.drop || []);
  return parts.filter((p) => !drop.has(p));
}

// One short line for the scan log (counts only).
export function budgetLine(sport, b) {
  if (!b) return '';
  const used = b.used == null ? 'no count yet' : `${b.used}/${b.limit}`;
  return `${sport}: PropLine budget ${b.level} (key ${used} today, ${sport} ${b.spent}/${b.allowance})`
    + (b.skip_all ? '; research read skipped' : b.drop.length ? `; left out ${b.drop.join(', ')}` : '');
}
