// How big a price move is, for the line history and every check that asks
// "has this book moved since" (2026-12-28, build 57). No imports, so the
// modules that read the steps can share it.

// A book step without a line move needs the Over chance to move this much:
// 1 point since 2026-12-31; 3 points before.
export const BOOK_PRICE_STEP = 0.01;
export const COARSE_PRICE_STEP = 0.03;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// A move smaller than the step (one exactly the step's size counts as a
// move; the tolerance keeps rounding such as 0.29 - 0.28 from hiding it).
export const within = (a, b, step) => Math.abs(a - b) < step - 1e-9;

// When a book last really moved: its line changed or its chance moved 3
// points from the last such move. In a file written before 2026-12-31 that is
// the last step's time. With 1-point steps it is about the time the old steps
// gave, not always the same one (usually a little earlier, when prices move
// fast), and it keeps stale risk, the lagging pick'em apps and news before
// books reading a real move, not a one-point drift. Player steps: line at 1, chance at 4. Game steps: lines
// at 1 and 3, chances at 2, 4 and 5, prices from 9 to 12.
const MOVE_AT = Object.freeze({ player: { same: [1], near: [4] }, game: { same: [1, 3, 9, 10, 11, 12], near: [2, 4, 5] } });
export function movedAt(pts, kind = 'player') {
  const { same, near } = MOVE_AT[kind];
  let kept = null;
  for (const p of pts || []) {
    const still = kept && same.every((i) => (kept[i] ?? null) === (p[i] ?? null))
      && near.every((i) => (kept[i] == null && p[i] == null) || (isNum(kept[i]) && isNum(p[i]) && within(kept[i], p[i], COARSE_PRICE_STEP)));
    if (!still) kept = p;
  }
  return kept ? kept[0] : null;
}
