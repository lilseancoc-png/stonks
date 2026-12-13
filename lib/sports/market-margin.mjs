// The expected home margin a game's stored market lines imply. Pure.
//
// Soccer (2026-12-13): a posted goal handicap (almost always -0.5 or +0.5)
// is a line, not the expected goal difference: Arsenal -0.5 at 4/6 means
// about a 60% win chance, yet read as a mean margin of 0.5 it gave 49%.
// When the books' three-way no-vig chances are stored (lines.book.home_win
// and away_win), the margin comes from them instead, on the same normal
// curve prop-sources uses for soccer games without a handicap (home wins when
// the difference passes +0.5, away when it is below -0.5). The stored line
// stays as it is for anything that prices the spread itself.
import { invNorm } from './normal.mjs';

const isProb = (v) => Number.isFinite(v) && v > 0.02 && v < 0.98;

// Goal difference implied by three-way home and away win chances, or null.
export function marginFromThreeWay(pH, pA) {
  if (!isProb(pH) || !isProb(pA) || pH + pA >= 0.98) return null;
  const z1 = invNorm(1 - pH), z2 = invNorm(pA), sd = 1 / (z1 - z2);
  return sd > 0 && sd < 5 ? Math.round((0.5 - sd * z1) * 100) / 100 : null;
}

// lines.home_margin, except for a soccer handicap with three-way chances.
export function marketMargin(game) {
  const l = game?.lines;
  if (!l || !Number.isFinite(l.home_margin)) return null;
  if (game.sport === 'soccer' && l.margin_from !== 'moneyline' && l.book) {
    const m = marginFromThreeWay(Number(l.book.home_win), Number(l.book.away_win));
    if (m != null) return m;
  }
  return l.home_margin;
}
