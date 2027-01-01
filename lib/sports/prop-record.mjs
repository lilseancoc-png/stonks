// The first issued pair per game is the benchmark. Live shortlist changes
// never replace a saved line, score or thesis. Only pregame snapshots count.
import { createHash } from 'node:crypto';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { seasonFor, localDate } from './time.mjs';
import { unpackRows } from './rows.mjs';
import { statValue } from './schema.mjs';
import { fresh, LINE_MAX_AGE_MS } from './prop-sources.mjs';
import { NBA_QUOTE_AGE_MS } from './nba-market.mjs';
import { foldName } from './read.mjs';
import { wilsonRange, perPickBreakeven } from './payout.mjs';
import { staleSide } from './stale-line.mjs';
import { aiNotesOn, loadNotes, noteFor, pickItem } from './ai-notes.mjs';
import { isNbaSelectiveVersion, nbaGamePassEntry } from './nba-selection.mjs';

const POLICY = 'first_pair_per_game';
const MAX_PICKS = 10000; // one NBA season is about 3,000 incl. playoffs; seven soccer competitions can pass 5,000 (raised 2026-12-04)
const NFL_NO_STATS_MS = 3 * 24 * 3600 * 1000; // stat corrections land within a few days
export const PROP_RECORD_PAGE_LIMIT = 250;
export const PROP_RECORD_PAGE_BYTES = 1024 * 1024;
// Closing line value (2026-11-08): every pregame scan also notes the current
// PrizePicks line for each saved, not-yet-started pick; the last one seen
// before the start is the closing line. The saved line never changes. A
// closing line seen more than this long before the start (the scans stopped
// early) is kept but left out of the closing-line statistics.
export const CLOSING_LEAD_MAX_SECONDS = 4 * 3600;
function fail(status, message) { throw Object.assign(new Error(message), { status, expose: true }); }
// The current line for a saved pick: same event, stat and player (provider id
// when both sides have one, else the folded name); same side preferred, the
// other side otherwise (PrizePicks posts one main line for both).
export function closingLineFor(pick, lines) {
  if (!pick || !Array.isArray(lines)) return null;
  const name = foldName(pick.player_name || '');
  const same = (l) => l && l.event_id === pick.event_id && l.stat === pick.stat && typeof l.threshold === 'number' && Number.isFinite(l.threshold) &&
    (pick.provider_player_id && l.provider_player_id ? l.provider_player_id === pick.provider_player_id : foldName(l.player_name || '') === name);
  const hits = lines.filter(same);
  if (!hits.length) return null;
  return hits.find((l) => l.side === pick.side) || hits[0];
}
// How the line moved for the pick, from its saved closing line: points in
// the pick's favor (an over wants the closing line above the saved line, an
// under below) and whether the pick beat the close.
export function closingValue(pick) {
  const c = pick?.closing;
  if (!c || typeof c.threshold !== 'number' || typeof pick.threshold !== 'number') return null;
  const points = (Math.round(((pick.side === 'over' ? 1 : -1) * (c.threshold - pick.threshold)) * 2) / 2) || 0;
  const lead = Number.isFinite(c.lead_seconds) ? c.lead_seconds : null;
  return { line: c.threshold, points, beat: points > 0 ? true : points < 0 ? false : null, observed_utc: c.observed_utc, lead_seconds: lead, stale: lead == null || lead > CLOSING_LEAD_MAX_SECONDS };
}
function noteClosing(saved, lines, nowMs) {
  let changed = 0;
  for (const p of saved) {
    const kickoff = Date.parse(p.game_start_utc);
    if (!(kickoff > nowMs)) continue;
    const line = closingLineFor(p, lines);
    if (!line || !(Date.parse(line.observed_utc) <= nowMs + 60000)) continue;
    const lead = Math.round((kickoff - Date.parse(line.observed_utc)) / 1000);
    if (!(lead >= 0)) continue;
    const prev = p.closing;
    if (prev && prev.threshold === line.threshold && prev.observed_utc === line.observed_utc) continue;
    if (prev && Date.parse(prev.observed_utc) > Date.parse(line.observed_utc)) continue;
    p.closing = { threshold: line.threshold, side: line.side, observed_utc: line.observed_utc, recorded_utc: new Date(nowMs).toISOString(), lead_seconds: lead };
    changed++;
  }
  return changed;
}
// A saved pick's id: the same line for the same player in the same game.
export const propIdOf = (sport, p) => createHash('sha256').update([sport, p.game_id, p.player_id, p.stat, p.side, p.threshold].join('|')).digest('hex').slice(0, 24);
// The pass log (2026-12-13 audit: the NBA selective rules issued no pick in 68
// games and the record only said so by not changing). Each NBA scan under the
// selective rules keeps, per upcoming game, why it had no pick (or no pair):
// the latest check (nbaGamePassEntry), how many scans saw each reason and when
// it was first and last checked. `blocked` (a feed the run needs was down, so
// no pick could be recorded) logs that as every game's reason. The record's
// `checked_utc` is the last scan that wrote the log, so a record with no new
// pick still shows the scan ran. Games older than PASS_LOG_DAYS drop out.
export const PASS_LOG_DAYS = 45;
export function notePasses(prior, view, now, blocked = null) {
  const passes = { ...(prior || {}) };
  let touched = 0;
  for (const game of view.games || []) {
    if (!(Date.parse(game.start_utc) > now)) continue;
    const entry = blocked ? { state: 'blocked', picks: game.picks?.length || 0, reason: blocked, lines: {}, candidates: 0, opportunity: { picks: 0, reason: blocked } } : nbaGamePassEntry(game);
    if (!entry) continue;
    const old = passes[game.game_id];
    const reasons = { ...(old?.reasons || {}) };
    const key = entry.reason || 'picked';
    reasons[key] = (reasons[key] || 0) + 1;
    passes[game.game_id] = { start_utc: game.start_utc, home_team: game.home_team, away_team: game.away_team, rules: view.rank_version,
      first_utc: old?.first_utc || new Date(now).toISOString(), last_utc: new Date(now).toISOString(), scans: (old?.scans || 0) + 1, reasons, last: entry };
    touched++;
  }
  for (const [id, g] of Object.entries(passes)) if (!(now - Date.parse(g.start_utc) < PASS_LOG_DAYS * 86400000)) delete passes[id];
  return { passes, touched };
}
export async function capturePropPicks({ store, view, lines = null, now = Date.now(), clock = () => now, blocked = null }) {
  if (store.backend !== 'r2' || typeof store.withLease !== 'function') return { state: 'unavailable', message: 'The prop record needs the private R2 store.' };
  const groups = new Map();
  const nbaAlpha = view.sport === 'nba' && String(view.rank_version || '').startsWith('nba-market-');
  const lineAge = nbaAlpha ? NBA_QUOTE_AGE_MS : LINE_MAX_AGE_MS;
  const currentLines = Array.isArray(lines) ? lines.filter((l) => l && fresh(l.observed_utc, now, lineAge)) : null;
  const passLog = view.sport === 'nba' && isNbaSelectiveVersion(view.rank_version);
  for (const game of view.games || []) {
    if (!(Date.parse(game.start_utc) > now)) continue;
    const season = game.season ?? seasonFor(view.sport, localDate(Date.parse(game.start_utc), 'America/New_York'));
    const list = groups.get(season) || [];
    if (blocked) { if (passLog) groups.set(season, list); continue; }
    for (const p of game.picks || []) if (typeof p.team === 'string' && [game.home_team, game.away_team].includes(p.team) && fresh(p.observed_utc, now, lineAge)) list.push({ ...p, season, game_start_utc: game.start_utc, ...(nbaAlpha ? { analysis_expires_utc: game.expires_utc || view.expires_utc } : {}) });
    // A season with no new pick still gets its closing lines noted.
    if (list.length || (currentLines && currentLines.length) || passLog) groups.set(season, list);
  }
  let added = 0, closings = 0;
  try {
    for (const [season, incoming] of groups) {
      const key = sportsKey('prop-record', { sport: view.sport, season });
      const leased = await store.withLease('sports-props-' + view.sport + '-' + season, async (guard) => {
        // A corrupt existing record is an error, never an invitation to reset it.
        const prior = await readSportsJson(store, key);
        if (prior && (!Array.isArray(prior.picks) || prior.policy !== POLICY)) throw new Error('invalid prop record');
        if (!prior && !incoming.length && !passLog) return;
        const picks = (prior?.picks || []).map((p) => ({ ...p }));
        const byGame = new Map();
        for (const p of picks) { const list = byGame.get(p.game_id) || []; list.push(p); byGame.set(p.game_id, list); }
        let count = 0;
        for (const p of incoming) {
          const issuedNow = clock();
          const kickoff = Math.min(Date.parse(p.game_start_utc), Date.parse(p.start_utc || p.game_start_utc));
          if (!(kickoff > issuedNow) || !fresh(p.observed_utc, issuedNow, lineAge) || nbaAlpha && !(Date.parse(p.analysis_expires_utc) > issuedNow)) continue;
          const saved = byGame.get(p.game_id) || [];
          if (saved.length >= 2 || (nbaAlpha && saved.length && saved[0].rank_version !== view.rank_version) || saved.some((s) => s.player_id === p.player_id || s.team === p.team)) continue;
          if (picks.length >= MAX_PICKS) throw new Error('prop record full');
          const id = propIdOf(view.sport, p);
          const pick = { ...p, prop_id: id, slot: saved.length + 1, issued_utc: new Date(issuedNow).toISOString(), rank_version: view.rank_version,
            injury_report_utc: view.sources.injuries.observed_utc, line_provider: view.sources.lines.provider,
            // nba-market-6 (2026-12-22): whether the NBA's official report was
            // laid over ESPN's when the pick was issued, and its time.
            ...(view.sources.injuries.official ? { injury_source: view.sources.injuries.official.state === 'ok' ? 'espn+nba_official' : 'espn',
              ...(view.sources.injuries.official.state === 'ok' && view.sources.injuries.official.report_utc ? { official_report_utc: view.sources.injuries.official.report_utc } : {}) } : {}),
            availability: (view.games.find((g) => g.game_id === p.game_id)?.availability || []).map(({ name, team, status, report_utc, status_source }) => ({ name, team, status, report_utc, ...(status_source ? { status_source } : {}) })) };
          picks.push(pick); saved.push(pick); byGame.set(p.game_id, saved); count++;
        }
        const noted = currentLines && !blocked ? noteClosing(picks, currentLines, clock()) : 0;
        // Only this season's games go in this season's log.
        const seasonView = passLog ? { ...view, games: (view.games || []).filter((g) => (g.season ?? seasonFor(view.sport, localDate(Date.parse(g.start_utc), 'America/New_York'))) === season) } : null;
        const log = passLog ? notePasses(prior?.passes, seasonView, now, blocked) : null;
        if (count || noted || log?.touched) {
          guard();
          // updated_utc stays the last pick or closing line written; checked_utc is the last scan.
          const updated = count || noted || !prior?.updated_utc ? new Date(now).toISOString() : prior.updated_utc;
          await writeSportsJson(store, key, { schema_version: 1, sport: view.sport, season, policy: POLICY, updated_utc: updated,
            ...(passLog ? { checked_utc: new Date(now).toISOString(), passes: log.passes } : prior?.passes ? { checked_utc: prior.checked_utc, passes: prior.passes } : {}), picks });
        }
        added += count; closings += noted;
      });
      if (leased?.busy) return { state: 'busy', message: 'Another scan is recording picks; refresh in a moment.', added, closings };
    }
    return { state: 'ok', policy: POLICY, added, closings };
  } catch { return { state: 'unavailable', added, closings, message: 'The prop record could not be saved. These live rankings are not confirmed recorded.' }; }
}

// The win rate a pick needs for the most common entry, a two-pick power
// play paying 3x, to pay back its stake on average (1/sqrt(3) = 57.7%).
// "above" or "below" only when the whole Wilson 95% range clears that bar;
// otherwise the record has not shown it either way yet. Display only.
export const RECORD_BREAKEVEN = Object.freeze({ entry: '2-pick power play at 3x', rate: perPickBreakeven('power', { 2: 3 }, 2) });
export function breakevenCheck(wins, graded) {
  const range = graded ? wilsonRange(wins, graded) : null;
  const verdict = !range ? null : range.low > RECORD_BREAKEVEN.rate ? 'above' : range.high < RECORD_BREAKEVEN.rate ? 'below' : 'not_proven';
  return { ...RECORD_BREAKEVEN, verdict };
}

// The model's chance saved on a pick: shown, or (2026-12-13) kept hidden
// because the stat's live record trailed a coin flip, so it is still scored.
export const modelChance = (p) => typeof p?.model?.probability === 'number' ? p.model.probability : typeof p?.model?.hidden_probability === 'number' ? p.model.hidden_probability : null;
function summary(picks) {
  const count = (s) => picks.filter((p) => p.result === s).length;
  const wins = count('win'), losses = count('loss'), graded = wins + losses;
  const modeled = picks.filter((p) => ['win', 'loss'].includes(p.result) && typeof modelChance(p) === 'number');
  return { picks: picks.length, wins, losses, pushes: count('push'), voids: count('void'), no_stats: count('no_stats'), pending: picks.filter((p) => ['pending', 'awaiting_stats'].includes(p.result)).length,
    win_rate: graded ? wins / graded : null,
    win_range: graded ? wilsonRange(wins, graded) : null,
    breakeven: breakevenCheck(wins, graded),
    model_check: { samples: modeled.length, brier: modeled.length ? modeled.reduce((a, p) => a + (modelChance(p) - (p.result === 'win' ? 1 : 0)) ** 2, 0) / modeled.length : null },
    ...(picks.some((p) => bookChance(p) != null) ? { book_check: bookCheck(picks) } : {}),
    closing_line: closingSummary(picks) };
}
// The books' no-vig chance saved on a pick (NFL from 2026-11-30, NBA market
// picks): the exact median when every book posts the line, else the middle
// of the range the books' nearby lines pin it to, else the lower bound.
export function bookChance(p) {
  const m = p?.market;
  if (!m || m.state !== 'supported' || typeof m.low !== 'number') return null;
  if (typeof m.probability === 'number') return m.probability;
  return typeof m.high === 'number' && m.high < 1 ? (m.low + m.high) / 2 : m.low;
}
function bookCheck(picks) {
  const rows = picks.filter((p) => ['win', 'loss'].includes(p.result) && bookChance(p) != null);
  const won = rows.filter((p) => p.result === 'win').length;
  return { samples: rows.length, mean_chance: rows.length ? rows.reduce((a, p) => a + bookChance(p), 0) / rows.length : null,
    hit_rate: rows.length ? won / rows.length : null,
    brier: rows.length ? rows.reduce((a, p) => a + (bookChance(p) - (p.result === 'win' ? 1 : 0)) ** 2, 0) / rows.length : null };
}
// Which bucket a pick's lowest book chance falls in, against the break-even.
export function bookBand(p) {
  const low = p?.market?.state === 'supported' ? p.market.low : null;
  if (typeof low !== 'number') return 'no book price';
  return low >= RECORD_BREAKEVEN.rate ? 'books at or above break-even' : low >= 0.5 ? 'books 50% to break-even' : 'books under 50%';
}
// The NFL label (2026-11-30): "No edge" until the picks made under the
// newest rules have a 95% range wholly above the 2-pick power break-even:
// "Ahead so far" from PROP_AHEAD_MIN decided picks, "Edge shown" only from
// PROP_EDGE_MIN (since 2026-12-29; it was 30). The record is read again after
// every game day, so a short lucky run would otherwise read as an edge. The
// same two bars as the best bets' record. One reading for the site and the
// MCP; display only, it changes no pick.
export const PROP_AHEAD_MIN = 30;
export const PROP_EDGE_MIN = 300;
export function propEdge(picks) {
  const tally = (list) => {
    const wins = list.filter((p) => p.result === 'win').length, losses = list.filter((p) => p.result === 'loss').length, graded = wins + losses;
    return { picks: list.length, wins, losses, graded, win_rate: graded ? wins / graded : null, win_range: graded ? wilsonRange(wins, graded) : null, verdict: breakevenCheck(wins, graded).verdict };
  };
  const newest = picks.reduce((a, p) => (!a || p.issued_utc > a.issued_utc ? p : a), null);
  const rules = newest?.rank_version || null;
  const mine = picks.filter((p) => p.rank_version === rules);
  const since = mine.reduce((a, p) => (!a || p.issued_utc < a ? p.issued_utc : a), null);
  const overall = tally(picks), current = tally(mine);
  const state = current.verdict !== 'above' || current.graded < PROP_AHEAD_MIN ? 'no_edge' : current.graded < PROP_EDGE_MIN ? 'ahead' : 'edge';
  const label = { edge: 'Edge shown', ahead: 'Ahead so far', no_edge: 'No edge' }[state];
  const pct = (x) => Math.round(x * 100) + '%', be = (RECORD_BREAKEVEN.rate * 100).toFixed(1) + '%';
  const said = (t) => t.graded ? t.wins + ' of ' + t.graded + ' decided picks won (' + pct(t.win_rate) + ', likely range ' + pct(t.win_range.low) + ' to ' + pct(t.win_range.high) + ')' : 'no decided picks yet';
  const verdict = (t) => t.verdict === 'above' ? 'the whole range is above the ' + be + ' break-even' : t.verdict === 'below' ? 'the whole range is below the ' + be + ' break-even' : 'not proven against the ' + be + ' break-even';
  const booksNow = String(rules || '').startsWith('nfl-market-');
  const text = label + (state === 'ahead' ? ', not proven: ' : ': ') + (current.picks === overall.picks
    ? said(overall) + (overall.graded ? '; ' + verdict(overall) + ' a ' + RECORD_BREAKEVEN.entry + ' needs.' : '.')
    : 'all saved picks: ' + said(overall) + (overall.graded ? ', ' + verdict(overall) : '') + '. Since ' + String(since).slice(0, 10) + ' ' + (booksNow ? 'the picks follow the sportsbooks\u2019 prices' : 'the picks follow new rules') + ': ' + said(current) + (current.graded ? ', ' + verdict(current) : '') + '.');
  return { state, label, rules, since, entry: RECORD_BREAKEVEN.entry, breakeven: RECORD_BREAKEVEN.rate, min_decided: PROP_EDGE_MIN, overall, current,
    text: text + (current.verdict !== 'above' || state === 'edge' ? '' : ' Luck alone can do this over a short run; an edge needs ' + PROP_EDGE_MIN + ' decided picks.') };
}
// Closing line value over a list: how often the saved line beat the last
// pregame line, the average move in the pick's favor, a half-point histogram,
// and the win rate when the line moved for us against when it moved against.
function closingSummary(picks) {
  const rows = picks.filter((p) => p.clv && !p.clv.stale);
  const beat = rows.filter((p) => p.clv.beat === true).length, worse = rows.filter((p) => p.clv.beat === false).length;
  const hist = {};
  for (const p of rows) { const b = Math.max(-3, Math.min(3, p.clv.points)); const k = (b > 0 ? '+' : '') + b.toFixed(1); hist[k] = (hist[k] || 0) + 1; }
  const rate = (list) => { const w = list.filter((p) => p.result === 'win').length, l = list.filter((p) => p.result === 'loss').length; return w + l ? { n: w + l, win_rate: w / (w + l) } : { n: 0, win_rate: null }; };
  const leads = rows.map((p) => p.clv.lead_seconds).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return { n: rows.length, too_early: picks.filter((p) => p.clv && p.clv.stale).length, beat, worse, unchanged: rows.length - beat - worse, beat_rate: beat + worse ? beat / (beat + worse) : null,
    average_points: rows.length ? Math.round(rows.reduce((a, p) => a + p.clv.points, 0) / rows.length * 100) / 100 : null,
    median_lead_seconds: leads.length ? leads[Math.floor(leads.length / 2)] : null,
    histogram: hist, when_beat: rate(rows.filter((p) => p.clv.beat === true)), when_worse: rate(rows.filter((p) => p.clv.beat === false)), when_unchanged: rate(rows.filter((p) => p.clv.beat === null)),
    note: 'The closing line is the last PrizePicks line a pregame scan saw for the same player and stat (scans run through the day). Points are in the pick\u2019s favor: an over wants the line to move up after the pick, an under down. A closing line seen more than four hours before the start is kept on the pick but left out of these counts. A moving line is evidence the pick was early, not proof of profit.' };
}

// How current the record is (2026-12-13 audit: the NBA record sat at its
// 2026-11-29 write for two weeks and nothing said so). `as_of` is the newest
// of the last write (a pick or a closing line) and the last scan that logged
// its passes; `stale` when that, or the last issued pick, is older than
// STALE_DAYS for the sport (NBA plays nightly; NFL weekly). Display only.
export const STALE_DAYS = Object.freeze({ nba: 2, mlb: 2, soccer: 4, nfl: 8 });
export function recordFreshness(sport, picks, metas, now) {
  const newest = (xs) => xs.filter((t) => typeof t === 'string' && Number.isFinite(Date.parse(t))).sort().pop() || null;
  const updated = newest(metas.map((m) => m.updated_utc)), checked = newest(metas.map((m) => m.checked_utc));
  const lastPick = newest(picks.map((p) => p.issued_utc));
  const asOf = newest([updated, checked]);
  const days = (t) => t ? Math.round((now - Date.parse(t)) / 864e5 * 10) / 10 : null;
  const limit = STALE_DAYS[sport] ?? 4;
  const why = [];
  if (asOf && days(asOf) > limit) why.push('no scan has written the record for ' + days(asOf) + ' days');
  if (lastPick && days(lastPick) > limit) why.push('no pick issued for ' + days(lastPick) + ' days' + (checked && days(checked) <= limit ? ' though scans ran (see pass_log)' : ''));
  return { as_of: asOf, updated_utc: updated, checked_utc: checked, last_pick_utc: lastPick, days_since_pick: days(lastPick), stale_after_days: limit, stale: why.length > 0, ...(why.length ? { why: why.join('; ') } : {}) };
}
// The pass log over the last 14 days: games checked, with a pick pair, and by
// the reason each game ended at on its last scan, plus the latest 30 games.
export function passLogView(metas, now, days = 14) {
  const games = metas.flatMap((m) => Object.entries(m.passes || {}).map(([game_id, g]) => ({ game_id, ...g })))
    .filter((g) => now - Date.parse(g.start_utc) < days * 864e5).sort((a, b) => b.start_utc.localeCompare(a.start_utc) || a.game_id.localeCompare(b.game_id));
  const by = {}, opp = {};
  let paired = 0, fallback = 0;
  for (const g of games) {
    const r = g.last?.reason;
    if (r == null) paired++; else by[r] = (by[r] || 0) + 1;
    const o = g.last?.opportunity?.reason;
    if (o != null) opp[o] = (opp[o] || 0) + 1;
    if (g.last?.fallback_lines) fallback++;
  }
  return { days, games: games.length, with_pair: paired, by_reason: by, opportunity_by_reason: opp, games_with_fallback_lines: fallback,
    recent: games.slice(0, 30).map((g) => ({ game_id: g.game_id, start_utc: g.start_utc, matchup: g.away_team + ' @ ' + g.home_team, rules: g.rules, scans: g.scans, reason: g.last?.reason ?? null,
      picks: g.last?.picks ?? 0, lines: g.last?.lines || {}, reasons_seen: g.reasons, opportunity: g.last?.opportunity?.reason ?? null, ...(g.last?.fallback_lines ? { fallback_lines: g.last.fallback_lines } : {}), last_utc: g.last_utc })),
    note: 'Why each game had no pick pair, on the last scan before it started: lineup_unconfirmed (no confirmed lineup and, under nba-market-5, no feed-level miss the injury report could stand in for), role_uncertain (a teammate questionable or a role flag), insufficient_books (under 3 books priced the line), market_neutral (the lowest book at or under the floor), no_lines (no standard line reached the checks), waiting (no current injury report), or a feed the scan needed was down (blocked). reasons_seen counts every scan of the game.' };
}

// Book coverage when the pick was issued: 3+ books (supported), 1-2 (thin),
// none. Picks from before the NBA market version carry no market block.
export function bookPriceBucket(p) {
  const st = p.market?.state;
  return st === 'supported' ? '3+ books' : st === 'thin' ? '1-2 books' : 'no book price';
}
// A played NFL row with its blank stats read as 0 (see propRecordView).
function blanksAsZero(row) {
  return { ...row, stats: Object.fromEntries(Object.entries(row.stats || {}).map(([k, v]) => [k, typeof v === 'number' && Number.isFinite(v) ? v : 0])) };
}

export async function propRecordView({ load, sport, seasons, now = Date.now(), all = false, offset = 0, limit = all ? PROP_RECORD_PAGE_LIMIT : 100, asOf, snapshot }) {
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_PICKS * seasons.length || !Number.isInteger(limit) || limit < 1 || limit > PROP_RECORD_PAGE_LIMIT) fail(400, 'Invalid prop record page');
  const asOfMs = asOf == null ? now : Date.parse(asOf);
  if (!Number.isFinite(asOfMs) || asOfMs > now + 60000) fail(400, 'Invalid prop record snapshot time');
  const metas = [];
  const records = await Promise.all(seasons.map(async (season) => {
    const [record, schedule, box] = await Promise.all([load('prop-record', { sport, season }), load('games', { sport, season }), load('player-games', { sport, season })]);
    if (record) metas.push({ updated_utc: record.updated_utc || null, checked_utc: record.checked_utc || null, passes: record.passes || null });
    const games = new Map((schedule?.games || []).map((g) => [g.game_id, g]));
    const rows = unpackRows(box), index = new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r]));
    const hasRows = new Set(rows.map((r) => r.game_id));
    const teamRows = new Set(rows.filter((r) => r.team).map((r) => r.game_id + '|' + r.team));
    // NFL games whose snap counts are stored (any row carries `snaps`).
    const snapGames = new Set(rows.filter((r) => Number.isFinite(r.snaps)).map((r) => r.game_id));
    return (record?.picks || []).map((p) => {
      const game = games.get(p.game_id), row = index.get(p.game_id + '|' + p.player_id);
      let result = 'pending', actual = null, zeroFilled = false;
      if (['canceled', 'postponed'].includes(game?.status)) result = 'void';
      else if (game?.status === 'final') {
        // Soccer lines count the 90 minutes only: a match that went to extra
        // time has extra-time stats in its box score, so it is left out of
        // the win rate.
        if (sport === 'soccer' && game.extra_time === true) result = 'no_stats';
        else if (row?.played === false) result = 'void';
        else if (row?.played && (actual = statValue(row, p.stat)) != null) result = actual === p.threshold ? 'push' : (p.side === 'over' ? actual > p.threshold : actual < p.threshold) ? 'win' : 'loss';
        // NFL (2026-12-13 audit): nflverse leaves a column blank when he had
        // none of that stat, so a player who played (a stat row, or offensive
        // snaps) with no number for the pick's stat recorded 0 of it. Graded
        // with blanks as 0 (a combo keeps its parts that are present) once
        // three days of corrections have passed; before this it waited as
        // "awaiting stats" for good.
        else if (sport === 'nfl' && row?.played && now - Date.parse(game.start_utc) > NFL_NO_STATS_MS) {
          actual = statValue(blanksAsZero(row), p.stat) ?? 0; zeroFilled = true;
          result = actual === p.threshold ? 'push' : (p.side === 'over' ? actual > p.threshold : actual < p.threshold) ? 'win' : 'loss';
        }
        // NBA box scores list only the players who got on the floor, so no
        // row once his team's rows for the game are stored means he did not
        // play: void. Until 2026-12-11 picks under the nba-market rules were
        // left out of this and waited as "awaiting stats" for good.
        else if (sport === 'nba' && !row && (p.team ? teamRows.has(p.game_id + '|' + p.team) : hasRows.has(p.game_id))) result = 'void';
        // MLB and soccer box scores list everyone who appeared (soccer also
        // the unused substitutes), so no row once the game is stored means
        // he did not play.
        else if ((sport === 'mlb' || sport === 'soccer') && !row && hasRows.has(p.game_id)) result = 'void';
        // NFL files leave out a player with no stat, so a missing row can mean
        // the player sat or played and recorded none. Once the game's rows
        // are stored and three days of corrections have passed, it stops
        // waiting and is left out of the win rate, like a void.
        // 2026-12-13: with the game's snap counts stored and no row for him
        // (no stat and no offensive snap) he did not play: void. Without
        // snap counts it stays no_stats (unknown; also out of the win rate).
        else if (sport === 'nfl' && !row && hasRows.has(p.game_id) && now - Date.parse(game.start_utc) > NFL_NO_STATS_MS) result = snapGames.has(p.game_id) ? 'void' : 'no_stats';
        else result = 'awaiting_stats';
      }
      return { ...p, actual, result, ...(zeroFilled ? { actual_from: 'played_no_stat_line' } : {}), game_status: game?.status || 'unknown', clv: closingValue(p) };
    });
  }));
  const picks = records.flat().filter((p) => Date.parse(p.issued_utc) <= asOfMs).sort((a, b) =>
    b.issued_utc.localeCompare(a.issued_utc) || a.game_id.localeCompare(b.game_id) || a.slot - b.slot || String(a.prop_id).localeCompare(String(b.prop_id)));
  // A late pregame write or a box-score correction between pages must not
  // silently splice different datasets into the downloaded research file.
  const version = createHash('sha256').update(JSON.stringify(picks.map((p) => [p.prop_id, p.issued_utc, p.stat, p.side, p.threshold, p.rank_score, p.rank_version, p.result, p.actual, p.game_status, p.model?.probability, p.closing?.threshold ?? null]))).digest('hex').slice(0, 24);
  if (snapshot != null && snapshot !== version) fail(409, 'The prop record changed while downloading. Please retry the download.');
  const page = []; let pageBytes = 0;
  for (const p of picks.slice(offset, offset + limit)) {
    const bytes = Buffer.byteLength(JSON.stringify(p)) + 1;
    if (bytes > PROP_RECORD_PAGE_BYTES) fail(413, 'A saved prop exceeds the research download size limit');
    if (pageBytes + bytes > PROP_RECORD_PAGE_BYTES) break;
    page.push(p); pageBytes += bytes;
  }
  // The props scan's saved Haiku paragraph per issued pick (lib/sports/ai-notes.mjs,
  // 2026-12-10); read only, never part of the snapshot hash above.
  if (aiNotesOn()) {
    const notes = await loadNotes(load, sport);
    if (notes) for (const p of page) { const n = noteFor(notes, pickItem(sport, p)); if (n) p.ai_note = n; }
  }
  const splitBy = (key) => Object.fromEntries([...new Set(picks.map(key))].sort().map((value) => [value, summary(picks.filter((p) => key(p) === value))]));
  return { sport, generated_utc: new Date(now).toISOString(), as_of: new Date(asOfMs).toISOString(), snapshot: version,
    offset, page_size: page.length, next_offset: offset + page.length < picks.length ? offset + page.length : null,
    policy: POLICY, seasons, summary: summary(picks),
    by_stat: splitBy((p) => p.stat), by_basis: splitBy((p) => p.basis), by_rank: splitBy((p) => String(Math.floor(p.rank_score / 10) * 10) + '–' + String(Math.floor(p.rank_score / 10) * 10 + 9)),
    by_line_move: splitBy((p) => !p.clv || p.clv.stale ? 'no closing line' : p.clv.beat === true ? 'moved for us' : p.clv.beat === false ? 'moved against' : 'unchanged'),
    // Each rule set apart (the record is never reset), and the books' chance
    // at issue against the break-even (NFL from 2026-11-30).
    by_rules: splitBy((p) => p.rank_version || 'unknown'), by_book: splitBy(bookBand),
    // Stale-line flag at issue (2026-12-03, lib/sports/stale-line.mjs): with /
    // against a line the books moved away from, apart, fresh, no read.
    by_stale_line: splitBy(staleSide),
    ...(sport === 'nfl' ? { edge: propEdge(picks) } : {}),
    // NBA (2026-11-30): what the books said when the pick was issued. Every
    // saved NBA pick keeps its market block, so these cover the whole record.
    ...(sport === 'nba' ? {
      by_book_price: splitBy(bookPriceBucket),
      by_reprice_watch: splitBy((p) => p.market?.state !== 'supported' ? 'no 3-book price' : p.market.movement?.watch === true ? 'books moved after PrizePicks' : 'no repricing watch'),
    } : {}),
    freshness: recordFreshness(sport, picks, metas, now),
    ...(metas.some((m) => m.passes) ? { pass_log: passLogView(metas, now) } : {}),
    cohort: 'Prop record: the first issued pick per team before each game under every rule set the board has used (props-rank-*, nba-market-*), saved by the props scan and the Owner board.',
    total: picks.length, records: page,
    note: 'First issued picks before each game; original lines and analysis stay fixed. From props-rank-3, pairs require one player from each team; earlier versions retain their original selections. Wins/losses use final stored stats. Win rate excludes pushes, voids, NFL picks with no stat line three days after the game, and pending stats. NFL (from 2026-12-13): a player who played with a blank for the pick stat is graded at 0; one with no stat row and no offensive snap (with the game snap counts stored) is a void; no_stats is left only when the snap counts are missing. Operator-specific reboot and payout rules are not modeled.' };
}
