// Did this player play, and what did he do? One rule for grading a player
// pick from the stored box-score rows (2026-12-31).
//
// The NFL files arrive in pieces: a final score first, the stat rows hours
// later, the snap counts (the only sign of a player who was on the field and
// recorded nothing) later still. Best bets and its grade board read a missing
// row as "did not play" the moment a game was final and never looked again:
// 25 of 27 such NFL picks to Dec 20 had in fact played (18 of them one game
// whose rows had not landed). So a pick now waits, as the PrizePicks record
// (prop-record.mjs) has since Dec 13:
//   - `played: false` is a void at once.
//   - No stat rows stored for the game yet: wait, 3 days at most. All-zero
//     rows made from NFL snap counts do not count as stats: when the snap
//     counts land first, every player would read 0.
//   - NBA, MLB, soccer: once the game's rows are in, no row = did not play.
//   - NFL: no row = did not play only once the game's snap counts are in (or
//     3 days have passed); a player who played with the stat left blank
//     recorded 0 of it, counted once 3 days of corrections have passed.
//   - Soccer matches that went to extra time are left out (lines are for 90').
import { statValue } from './schema.mjs';

export const LATE_STATS_MS = 3 * 86400000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Which games have their stat rows, and which their NFL snap counts.
export function storedGames(rows) {
  const hasRows = new Set(), snaps = new Set();
  for (const r of rows || []) { const g = String(r.game_id); if (r.source !== 'snaps') hasRows.add(g); if (isNum(r.snaps)) snaps.add(g); }
  return { hasRows, snaps };
}

// { state: 'ok', value } | { state: 'void' } | { state: 'wait' }.
export function settledStat({ sport = null, game, row, stat, stored, now = Date.now() }) {
  const sp = sport || game?.sport || row?.sport || null, gid = String(game?.game_id);
  if (row?.played === false || (sp === 'soccer' && game?.extra_time === true)) return { state: 'void' };
  const late = !(now - Date.parse(game?.start_utc) <= LATE_STATS_MS); // no start time stored: nothing to wait for
  if (!stored.hasRows.has(gid)) return { state: late ? 'void' : 'wait' };
  const v = row ? statValue(row, stat) : null;
  if (isNum(v)) return { state: 'ok', value: v };
  if (sp !== 'nfl') return { state: 'void' };
  if (!row) return { state: late || stored.snaps.has(gid) ? 'void' : 'wait' };
  if (!late) return { state: 'wait' };
  const zeros = { ...row, stats: Object.fromEntries(Object.entries(row.stats || {}).map(([k, x]) => [k, isNum(x) ? x : 0])) };
  return { state: 'ok', value: statValue(zeros, stat) ?? 0 };
}
