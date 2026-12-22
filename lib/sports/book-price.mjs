// The sportsbook's price for one owner line, next to the model's chance.
// NBA and (since 2026-11-13) NFL: the read-only PropLine feed carries
// reference sportsbooks for both (lib/sports/prop-sources.mjs; NFL books are
// fewer and untested until a live run). The price is the median of the books'
// no-vig chances (Shin method, lib/sports/nba-market.mjs) for exactly this
// line, or the range a book's nearby lines pin it to. When no book line pins
// it (the slip's line is past every book line), `overAt` (the model's over
// chance at any line) moves the nearest book line's price to the slip's line
// by the model's own step between the two lines: state `anchored`. Books set
// these prices with far more information than the stored box scores, so a
// wide gap between the model and the books is a reason to look again, not an
// edge. Pure: the caller loads the feed.
import { lineMatchesGame, reportFor, OUT, UNCERTAIN, restricted } from './props.mjs';
import { nbaMarketForProp, nbaName, VIG_METHOD } from './nba-market.mjs';
import { teamCode } from './prop-sources.mjs';

// How far the model and the book may differ before it is pointed out.
export const BOOK_GAP = 0.05;
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const SPORTS = new Set(['nba', 'nfl', 'mlb']);
// How far an anchored price may be moved: 2 units, or 20% of the book line.
export const ANCHOR_MAX = (line) => Math.max(2, 0.2 * line);
const median = (xs) => { const a = xs.slice().sort((x, y) => x - y), i = Math.floor(a.length / 2); return a.length ? (a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2) : null; };

// leg: { sport, player_name, stat, side, threshold }; game: the stored game.
// `overAt(threshold)`: optional, the model's over chance at any line.
export function bookPriceForLine(leg, game, reference, now, { overAt = null } = {}) {
  const no = (state, reason) => ({ state, reason, chance: null, low: null, high: null, book_count: 0, books: [], lines: [], vig_method: VIG_METHOD });
  if (!SPORTS.has(leg.sport)) return no('unavailable', leg.sport === 'soccer' ? 'Sportsbook player prices are not read for soccer (no two-way soccer player market in the feed).' : 'Sportsbook prices are read for NBA, NFL and MLB only.');
  if (!reference || reference.state !== 'ok') return no(reference?.state || 'unavailable', reference?.message || 'Sportsbook prices are unavailable right now.');
  if (!game || !(Date.parse(game.start_utc) > now)) return no('unavailable', 'Books are compared only before the game starts.');
  const key = nbaName(leg.player_name);
  const quotes = (reference.quotes || []).filter((q) => q.player_key === key && q.stat === leg.stat && lineMatchesGame(q, game, leg.sport));
  if (!quotes.length) return no('unavailable', 'No current sportsbook line for this player and stat.');
  // Every line the books post for this player and stat, so the owner sees
  // where the main line sits even when it is not the line on the slip.
  const byLine = new Map();
  for (const q of quotes) { if (!byLine.has(q.threshold)) byLine.set(q.threshold, []); byLine.get(q.threshold).push(q); }
  const lines = [...byLine].sort((a, b) => a[0] - b[0]).map(([threshold, qs]) => ({ threshold, over: r4(median(qs.map((q) => q.over_probability))), books: qs.length }));
  const ev = quotes[0];
  const m = nbaMarketForProp({ event_id: ev.event_id, home_team: ev.home_team, away_team: ev.away_team, start_utc: ev.start_utc,
    player_name: leg.player_name, stat: leg.stat, side: leg.side, threshold: leg.threshold }, reference.quotes, now, { historicalThreshold: true, sport: leg.sport });
  if (m.state === 'unavailable') {
    const a = anchoredPrice(leg, lines, overAt);
    if (!a) return { ...no('unavailable', m.reason), lines };
    return { state: 'anchored', reason: 'No book posts this line; the nearest book line, moved by the model’s step between the two lines.', method: 'book_anchored',
      chance: a.chance, low: null, high: null, book_count: a.anchor.books, books: [], anchor: a.anchor, lines, vig_method: VIG_METHOD };
  }
  // Exact: every book posts this line, median of their no-vig chances.
  // Mixed (2026-12-22): some books post another number. Each of those is
  // moved from its nearest posted line to the slip's line by the model's own
  // step, kept inside what that book's own lines pin it to, and the median is
  // taken over every book with a point (NFL books often post different
  // numbers, and 25 of 40 NFL lines had no book chance on Dec 16). Without a
  // model forecast only the books posting this exact line count, and only
  // when two or more do. Otherwise `low` / `high` bound it, as before.
  const pt = m.probability == null ? pointChance(leg, m, overAt) : null;
  return {
    state: m.state, reason: m.reason, method: pt ? pt.method : m.method,
    chance: pt ? pt.chance : m.probability, low: m.low, high: m.high, book_count: m.book_count,
    ...(pt ? { priced_books: pt.priced, moved_books: pt.moved } : {}),
    books: m.books.map((b, i) => ({ book: b.book, chance: b.probability ?? (pt?.points[i] ?? null), low: b.low, high: b.high, method: b.method === 'exact' ? 'exact' : pt?.points[i] != null ? 'moved_by_model_step' : b.method })),
    lines, vig_method: VIG_METHOD,
  };
}

// One chance for a line some books post at another number (bookPriceForLine).
// Strict wins as in nbaMarketForProp: More T is Over T+0.5 on a whole line.
export function pointChance(leg, m, overAt) {
  const t = Number(leg.threshold);
  if (!m?.books?.length || !Number.isFinite(t) || !['over', 'under'].includes(leg.side)) return null;
  const target = Number.isInteger(t) ? t + (leg.side === 'over' ? 0.5 : -0.5) : t;
  const model = typeof overAt === 'function' ? overAt : null;
  const mT = model ? overAt(target) : null;
  const ok = (x) => typeof x === 'number' && x >= 0 && x <= 1;
  let moved = 0;
  const points = m.books.map((b) => {
    if (b.method === 'exact' && ok(b.probability)) return b.probability;
    if (!model || !ok(mT)) return null;
    const q = [b.lower_quote, b.upper_quote].filter((x) => x && Number.isFinite(x.threshold) && ok(x.over_probability))
      .sort((x, y) => Math.abs(x.threshold - target) - Math.abs(y.threshold - target))[0];
    if (!q || Math.abs(q.threshold - target) > ANCHOR_MAX(q.threshold)) return null;
    const mL = overAt(q.threshold);
    if (!ok(mL)) return null;
    const over = Math.min(0.99, Math.max(0.01, q.over_probability + (mT - mL)));
    const c = leg.side === 'over' ? over : 1 - over;
    moved++;
    return r4(Math.min(b.high ?? 1, Math.max(b.low ?? 0, c)));
  });
  const got = points.filter((x) => x != null);
  if (got.length < 2) return null;
  return { chance: r4(median(got)), method: moved ? 'mixed_model_step' : 'exact_books_only', priced: got.length, moved, points };
}

// The slip's line priced from the nearest book line: the books' over chance
// there plus the model's change in over chance between the two lines. Pure
// model step on top of the market's level, so the gap to the model equals
// the gap at the nearest book line. Null when no book line is near enough.
export function anchoredPrice(leg, lines, overAt) {
  if (typeof overAt !== 'function') return null;
  const t = Number(leg.threshold);
  if (!Number.isFinite(t) || !['over', 'under'].includes(leg.side)) return null;
  // Strict wins: More T is Over T+0.5, Less T is Under T-0.5 on a whole line.
  const target = Number.isInteger(t) ? t + (leg.side === 'over' ? 0.5 : -0.5) : t;
  const near = (lines || []).filter((l) => l.over != null)
    .sort((a, b) => Math.abs(a.threshold - target) - Math.abs(b.threshold - target) || b.books - a.books)[0];
  if (!near || Math.abs(near.threshold - target) > ANCHOR_MAX(near.threshold)) return null;
  const mT = overAt(target), mL = overAt(near.threshold);
  if (!(mT >= 0 && mT <= 1) || !(mL >= 0 && mL <= 1)) return null;
  const over = Math.min(0.99, Math.max(0.01, near.over + (mT - mL)));
  return { chance: r4(leg.side === 'over' ? over : 1 - over),
    anchor: { threshold: near.threshold, book_over: near.over, books: near.books, model_step: r4(mT - mL) } };
}

// The model against the books: null when either is missing. `gap` is model
// minus book (exact prices) or the distance outside the books' range.
// The model chance must be a real number: `null >= 0 && null <= 1` is true in
// JavaScript, so a missing forecast used to price as 0% and read as a
// 50-point disagreement with the books (found 2026-12-07).
export function bookVsModel(book, modelChance) {
  if (typeof modelChance !== 'number' || !Number.isFinite(modelChance) || modelChance < 0 || modelChance > 1) return null;
  if (!book || !['supported', 'thin', 'anchored'].includes(book.state)) return null;
  let gap;
  if (book.chance != null) gap = modelChance - book.chance;
  else if (book.low != null && book.high != null) gap = modelChance > book.high ? modelChance - book.high : modelChance < book.low ? modelChance - book.low : 0;
  else return null;
  return { gap: r4(gap), disagrees: Math.abs(gap) >= BOOK_GAP, leans: gap > 0 ? 'model_higher' : gap < 0 ? 'book_higher' : 'same' };
}

// The latest injury report for one player and his team's absences. Reports
// come from ESPN (lib/sports/prop-sources.mjs) and are context only.
// NFL roster status codes (nflverse players.csv, refreshed every ingest).
const NFL_ROSTER_STATUS = { ACT: 'active roster', RES: 'injured reserve', PUP: 'physically unable to perform list', RSN: 'reserve/non-football injury',
  RSR: 'reserve list', DEV: 'practice squad', CUT: 'released', RLS: 'released', EXE: 'exempt list', INA: 'inactive', SUS: 'suspended',
  RET: 'retired', UFA: 'free agent', RFA: 'free agent', NWT: 'not with team', TRD: 'traded' };
export function nflRosterStatus(player) {
  const code = String(player?.status || '').toUpperCase();
  return code ? { code, label: NFL_ROSTER_STATUS[code] || code } : null;
}
// A player's line on the official NFL injury report (nflverse, stored as
// `nfl/injuries.json` by the daily ingest; game status Out / Doubtful /
// Questionable, practice participation). `week`: the upcoming game's week.
// State `not_yet`: the stored report is for another week, or the player's
// team has filed nothing for this week yet (teams file from the Wednesday
// before a Sunday game). Listed with no game status yet: `game_status` null
// (`listed` true); team filed and the player is not on it: 'not listed'.
export function officialNflReport(record, player, team, week = null) {
  if (!record || !Array.isArray(record.reports)) return null;
  const base = { week: record.week ?? null, source: record.source || 'NFL official injury report' };
  if (week != null && record.week !== week) return { state: 'not_yet', ...base };
  const own = record.reports.find((r) => r.player_id === player?.player_id);
  const teamListed = record.reports.some((r) => r.team === team);
  if (!own && !teamListed) return { state: 'not_yet', ...base };
  return { state: 'ok', ...base, listed: Boolean(own),
    game_status: own ? own.game_status || null : 'not listed', practice: own?.practice || null, injury: own?.injury || null,
    teammates_out: record.reports.filter((r) => r.team === team && r !== own && /^(out|doubtful)$/i.test(r.game_status || '')).map((r) => r.name).slice(0, 10) };
}
// `official`: { record, week } for NFL (the stored official report). Either
// report saying Out or Doubtful marks the player out; Questionable marks it
// unsure. The NFL roster status rides along: off the active roster (injured
// reserve, released, ...) marks him out; the practice squad marks him unsure
// (he plays only when elevated for the game).
export function availabilityFor(player, team, injuries, sport, official = null) {
  const extra = {};
  if (sport === 'nfl') {
    const roster = nflRosterStatus(player);
    if (roster) extra.roster_status = roster;
    const o = official ? officialNflReport(official.record, player, team, official.week ?? null) : null;
    if (o) extra.official = o;
  }
  // Soccer: no free league-wide injury report, so nothing is checked.
  if (injuries?.none) return { state: 'none', status: 'not checked', detail: injuries.message || null, teammates_out: [], teammates_unsure: [], ...extra };
  const officialOut = extra.official?.state === 'ok' && /^(out|doubtful)$/i.test(extra.official.game_status || '');
  const officialUnsure = extra.official?.state === 'ok' && /questionable/i.test(extra.official.game_status || '');
  const practiceSquad = extra.roster_status?.code === 'DEV';
  const offRoster = !!extra.roster_status && !['ACT', 'DEV'].includes(extra.roster_status.code);
  if (!injuries || injuries.state !== 'ok') {
    return { state: injuries?.state || 'unavailable', status: null, detail: null, teammates_out: [], teammates_unsure: [],
      ...(officialOut || offRoster ? { out: true } : officialUnsure || practiceSquad ? { unsure: true } : {}), ...extra };
  }
  const reports = injuries.reports || [];
  const own = reportFor(player, reports, team, sport);
  const onTeam = reports.filter((i) => teamCode(i.team, sport) === team && i !== own);
  return {
    state: 'ok', observed_utc: injuries.observed_utc || null,
    status: own ? own.status : 'not listed', detail: own?.detail || null,
    // NBA (2026-12-22): the status comes from the league's own report when
    // it listed him (nba_official), with ESPN's wording kept beside it.
    ...(own?.status_source === 'nba_official' ? { status_source: 'nba_official', ...(own.espn_status ? { espn_status: own.espn_status } : {}), ...(own.official_reason ? { official_reason: own.official_reason } : {}), ...(own.official_report_utc ? { official_report_utc: own.official_report_utc } : {}) } : {}),
    ...(injuries.official?.state === 'ok' ? { official_report: 'read' } : injuries.official ? { official_report: injuries.official.state } : {}),
    out: (own ? OUT.test(own.status) : false) || officialOut || offRoster,
    unsure: (own ? UNCERTAIN.test(own.status) || restricted(own.detail) : false) || officialUnsure || practiceSquad,
    teammates_out: onTeam.filter((i) => OUT.test(i.status)).map((i) => i.name).slice(0, 10),
    teammates_unsure: onTeam.filter((i) => UNCERTAIN.test(i.status)).map((i) => i.name).slice(0, 10),
    ...extra,
  };
}
