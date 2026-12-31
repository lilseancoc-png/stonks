// A game that lands exactly on a whole-number line is a tie: PrizePicks takes
// that pick out and a sportsbook gives the stake back, so it is neither a hit
// nor a miss. Every count shown on Sports leaves ties out and says how many
// (2026-12-29); before, some pages counted them as misses.
//
// Display only. The props ranking (props.mjs `lowerRate`) and the saved counts
// keep `games` with ties in it, so no pick follows from this file.
// `c`: { hits, games, pushes }.
export const decidedGames = (c) => c.games - (c.pushes || 0);
export const tieWords = (n) => `${n} tie${n === 1 ? '' : 's'}`;
export const hitText = (c) => `${c.hits}/${decidedGames(c)}`;
export const tiesOut = (c) => (c.pushes ? ` (${tieWords(c.pushes)} left out)` : '');
// { last10: count } -> { hit_last10: '3/5', ties_last10: 5 } (ties only when there are any).
export function hitFields(counts, prefix = 'hit_') {
  const out = {};
  for (const [k, c] of Object.entries(counts)) {
    out[prefix + k] = c ? hitText(c) : null;
    if (c?.pushes) out['ties_' + k] = c.pushes;
  }
  return out;
}
