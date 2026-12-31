// Single-stat forecasts for the Owner Sports section (roadmap V4 §5.1, 5.2,
// 5.5). Deterministic and AI-free: the same stored games always give the same
// numbers. One model shape for every modeled stat (MODEL_SPECS: 12 NBA, 9
// NFL since sports-model-3, 2026-11-11):
//
//   expected stat = expected opportunity × rate per opportunity
//                   × opponent factor × home / away factor
//                   × teammates-out lift (NBA, where it tested better)
//                   × game factors (sports-model-4, 2026-11-11: the game's
//                     spread and total, NFL snap-share trend; since
//                     sports-model-5 the NBA lineup when it is given;
//                     sports-model-6 team efficiency and matchup pace; per
//                     stat, only where they tested better; GAME_FACTORS below)
//
//   NBA, every stat           opportunity = minutes
//   NFL passing yards, completions, attempts      = pass attempts (QBs)
//   NFL receptions, receiving yards               = targets (WR, TE, RB)
//   NFL rushing yards, carries                    = carries (RB, QB)
//   NFL rush + rec yards = carries + targets; pass + rush yards = attempts + carries
//
// Combos (PRA, rush + receiving yards, ...) are modeled as their own stat
// from the summed values (statValue), not by adding two forecasts.
//
// Opportunity is the player's recent games, recency weighted and pulled
// toward his own longer average. Rate is recency weighted and shrunk toward
// the league rate for his position group. The opponent factor is what that
// team allowed in its recent games against the league average, shrunk hard
// by sample size. A straight-line correction fitted on past forecasts then
// pulls the mean back where past forecasts ran high or low. The spread is a
// straight line too (variance = a + b × expected stat, fitted on past
// misses). Counts follow a negative binomial with that variance; passing
// yards (and pass + rush yards), which are not skewed like a count, follow a
// normal curve; rushing and receiving yards are skewed and stay negative
// binomial (both measured on real seasons). So thresholds get exact win /
// loss / push chances.
//
// Those chances can go through one recalibration step (Platt scaling: the
// log-odds of each over chance are stretched or squeezed by a fitted line,
// sigmoid(a + b × log-odds)), applied to the over chance at every whole
// number so over, under and push still add up to one. It is fitted on the
// holdout below and USED ONLY when it beats the raw chances there on both
// scores, cross-fitted. On the 2026-11-11 data it did not for any stat (the
// NBA points calls at 60-70% that hit 55% came mostly from the first games
// of the new season, where forecasts ran high; see `early_season`), so no
// chance changed; the check reruns with every refit.
//
// buildModel walks the stored seasons day by day and forecasts every game
// from data before that day only. The earlier 60% of days fit the spread and
// the correction; the later 40% are an untouched holdout scored against two
// simple baselines (last-10 hit rate and the plain average). The
// recalibration is fitted on that holdout and checked by cross-fitting: fit
// on its earlier half, score the later half, and the other way round, so no
// scored game helped fit its own correction. The holdout also measures how
// far forecasts ran off in a player's first games of a season, when most of
// his history is last season (`early_season`); forecasts in that spot carry
// the measured miss. Only games where
// the player had a regular role going in are scored, because those are the
// players lines are posted for. The holdout uses the player's last-10
// average rounded to a half point as a stand-in line. Where a real
// PrizePicks line is stored for a held-out game (the issued props record,
// and from 2026-11-11 the line archive, lib/sports/line-archive.mjs), the
// same forecast is also scored at that line (`real_lines`); once 300 are
// scored the model must beat the last-10 hit rate and a coin flip there too.
//
// Teammates out (NBA): when regulars (15+ average minutes, played 3 of their
// last 5) are missing, a player's forecast rises by beta × minutes missing /
// 240. Beta is fitted on the earlier days and kept only where it beat no
// adjustment on the holdout on both scores (`teammates_out`); NFL showed no
// consistent lift and is not adjusted. In the check, who was missing comes
// from the box scores; live it comes from the ESPN injury report.
//
// Game factors (since 2026-11-11, GAME_FACTORS): the game spread and total
// (the team's implied points and expected margin), the NFL snap-share trend,
// and any research-only factor passed in. Each is fitted on the earlier games
// that have it and KEPT ONLY when it beats leaving it out on the later ones,
// on both Brier score and log loss, by more than one standard error
// (`factors` in each stat's check). Games without the input are forecast as
// before. Weather was tested the same way and left out (docs/sports/README.md).
// Since sports-model-7 (2026-11-20) two more: `return` (the first game back
// after missing 2+ of his team's games) and, NFL, `vacated` (the share of the
// team's targets and carries held by regulars who are not playing). Both
// passed on two separate holdouts (scripts/sports-factor-research.mjs), and
// NFL `rest` (a short week of 5 days or less, or 12+ days off) did for
// completions and attempts. NBA rest, rest against the opponent, time zones
// crossed and same-position absences were tested there too and are not used.
// sports-model-8 (2026-12-01): MLB `opp_starter`, `park`, `weather` and
// `batting_order`, soccer `lineup` and `rest` join as candidates, checked the
// same way at each refit (GAME_FACTORS below; lib/sports/game-context.mjs).
// NBA and NFL forecasts are unchanged.
// sports-model-9 (2026-12-03): three NFL inputs from the files nflverse
// publishes beside the box score, each kept only for the stats where it
// passed two holdouts and did not do worse at real PrizePicks lines
// (scripts/sports-nfl-research.mjs, research/sports/nfl-advanced/latest.json;
// FACTOR_STATS below): `air_trend` (his air-yards share, last 3 games
// against the 7 before; receptions), `qb_epa` (EPA per dropback, last 6
// games; completions) and `depth_start` (listed as a starter on this week's
// depth chart against how often he was in his last 4 games; receptions,
// carries, rush + receiving yards). Next Gen Stats separation and YAC over
// expected, PFR broken tackles and drops, FTN blitz rates, target / WOPR
// trends, aDOT, RACR, CPOE, sack rate and referee crews were tested the same
// way and are not used.
// sports-model-10 (2026-12-03): three NBA shot inputs from his own earlier
// field goal, three-point and free throw attempts (lib/sports/nba-shots.mjs),
// kept the same way: `shot_trend` (shots per minute, last 5 games against
// the 35 before; points and the points combos), `ts_regress` (points per
// shot over 40 games against his long-run rate shrunk to the league's; the
// same stats) and `three_pct_regress` (three-point percentage, the same
// way; threes). Threes attempted per minute passed one holdout only and is
// not used (scripts/sports-nba-research.mjs, research/sports/nba-shots/).
//
// The tuning (no shrink of minutes / attempts / targets toward the group
// mean, a pull toward the player's own longer average, hard opponent shrink,
// the normal curve for passing yards) was chosen on real seasons:
// NBA 2023-26 and NFL 2022-26. docs/sports/README.md has the numbers.
//
// sports-model-12 (2026-12-11, probability ranges Phase 3): each player's own
// width. His last 60 scored misses against the model, each over the curve's
// variance and taken relative to the league's, pulled toward the league with
// a shrink chosen on the training days (25, 60 or 150 games), give him a
// width factor (0.75-1.35x). It changes the chance only at lines away from
// his projection (none within half a spread, all of it from one spread out)
// and only on the side (above / below the projection) where that stat beat
// the league width on the holdout at lines one spread out: 300+ lines, better
// Brier and log loss, a gain bigger than two standard errors, and no loss by
// more than the noise at the stand-in and real PrizePicks lines. Stored as
// context.player_width; read through playerWidthOf (switch
// SPORTS_PLAYER_WIDTH=0 turns it off everywhere at once).
//
// sports-model-13 (2026-12-29 projection check): a quarterback this week's
// depth chart lists as the starter is projected only from the games he threw
// 10 or more passes in (quarterbackGames below). Before, a backup who took
// over was averaged with the games he sat or mopped up in: over 73 games this
// season (his 2nd to 4th start in a row) the site said 154 passing yards
// against a line of 209 and an actual 222. Read when a forecast is made only:
// the fit and its check still read every stored game. Fitting on starts too
// was replayed on both seasons and did a little worse (passing yards, listed
// starters: 2026 missed by 61.0 against 62.0, 2025 by 57.2 against 57.5),
// because it lowered every other quarterback. Switch SPORTS_NFL_QB_STARTS=0.
//
// The same scored forecasts also measure how picks from one game move
// together (lib/sports/joint.mjs); buildModel stores those links as `joint`.
import { normCdf, invNorm } from './normal.mjs';
import { marketMargin } from './market-margin.mjs';
import { fitJoint } from './joint.mjs';
import { statValue } from './schema.mjs';
import { nbaTeamGames, addNBATeamGames, nbaTeamSnapshot, nbaTeamMatchup } from './nba-team-context.mjs';
import { clearanceTable, zeroTable, PROMO_VERSION } from './promo.mjs';
import { advancedZ } from './nfl-advanced.mjs';
import { SHOT_FACTORS, shotZ } from './nba-shots.mjs';
import { oppStarterZ, weatherZ, battingOrderZ, starterSums, leagueStarterRates, parkFactors, battingSpot, SOCCER_REST, rhpShare, platoonZ, handOf, gameRatesById, leagueUmpRates, umpireZ, UMPIRE_STATS } from './game-context.mjs';

export { normCdf };
export const SPORTS_MODEL_VERSION = 'sports-model-13';
export const MODEL_SPECS = Object.freeze({
  nba: Object.freeze({
    points: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    rebounds: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    assists: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    threes: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    steals: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    blocks: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    turnovers: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    pra: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    pts_reb: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    pts_ast: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    reb_ast: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
    blk_stl: { opportunity: 'minutes', unit: 'minutes', groups: null, dist: 'nb', roleMin: 20, oppWindow: 10, oppHalfLife: 5, rateWindow: 40, rateHalfLife: 20, priorUnits: 60 },
  }),
  nfl: Object.freeze({
    passing_yards: { opportunity: 'attempts', unit: 'pass attempts', groups: ['QB'], dist: 'normal', roleMin: 20, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 40 },
    receptions: { opportunity: 'targets', unit: 'targets', groups: ['WR', 'TE', 'RB'], dist: 'nb', roleMin: 3, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 12 },
    rushing_yards: { opportunity: 'carries', unit: 'carries', groups: ['RB', 'QB'], dist: 'nb', roleMin: 6, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 30 },
    receiving_yards: { opportunity: 'targets', unit: 'targets', groups: ['WR', 'TE', 'RB'], dist: 'nb', roleMin: 3, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 12 },
    rush_rec_yards: { opportunity: ['carries', 'targets'], unit: 'carries + targets', groups: ['RB', 'WR', 'TE'], dist: 'nb', roleMin: 6, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 30 },
    pass_rush_yards: { opportunity: ['attempts', 'carries'], unit: 'pass attempts + carries', groups: ['QB'], dist: 'normal', roleMin: 20, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 40 },
    completions: { opportunity: 'attempts', unit: 'pass attempts', groups: ['QB'], dist: 'nb', roleMin: 20, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 40 },
    attempts: { opportunity: 'attempts', unit: 'pass attempts', groups: ['QB'], dist: 'nb', roleMin: 20, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 40 },
    carries: { opportunity: 'carries', unit: 'carries', groups: ['RB', 'QB'], dist: 'nb', roleMin: 6, oppWindow: 8, oppHalfLife: 4, rateWindow: 24, rateHalfLife: 10, priorUnits: 30 },
  }),
  // MLB (2026-12-01): hitters run on plate appearances, pitchers on batters
  // faced. Hitting rates settle slowly (hundreds of plate appearances), so
  // long windows and a heavy prior. Outs and pitch counts vary less than a
  // count model assumes: a normal curve.
  mlb: (() => {
    const hit = { opportunity: 'plate_appearances', unit: 'plate appearances', groups: null, dist: 'nb', roleMin: 3, oppWindow: 15, oppHalfLife: 7, rateWindow: 110, rateHalfLife: 60, priorUnits: 150 };
    const pitch = { opportunity: 'batters_faced', unit: 'batters faced', groups: null, dist: 'nb', roleMin: 15, oppWindow: 6, oppHalfLife: 3, rateWindow: 40, rateHalfLife: 20, priorUnits: 150 };
    const steady = { ...pitch, dist: 'normal' };
    // In the catalog's order (lib/sports/schema.mjs), which the smoke test checks.
    const kind = { hits: hit, total_bases: hit, runs: hit, rbis: hit, batter_strikeouts: hit, walks: hit, pitcher_strikeouts: pitch, pitching_outs: steady,
      hits_allowed: pitch, earned_runs: pitch, walks_allowed: pitch, hits_runs_rbis: hit, pitches_thrown: steady };
    return Object.freeze(Object.fromEntries(Object.entries(kind).map(([st, spec]) => [st, { ...spec }])));
  })(),
  // Soccer (2026-12-01): every stat runs on minutes; saves for goalkeepers
  // only, the rest for outfield players.
  soccer: (() => {
    const field = { opportunity: 'minutes', unit: 'minutes', groups: ['D', 'M', 'F'], dist: 'nb', roleMin: 45, oppWindow: 8, oppHalfLife: 4, rateWindow: 30, rateHalfLife: 15, priorUnits: 600 };
    const keeper = { ...field, groups: ['G'] };
    const kind = { shots: field, shots_on_target: field, goals: field, assists: field, saves: keeper, fouls: field, fouls_drawn: field, goals_assists: field };
    return Object.freeze(Object.fromEntries(Object.entries(kind).map(([st, spec]) => [st, { ...spec }])));
  })(),
});
const TEAM_WINDOW = { nba: 25, nfl: 12, mlb: 40, soccer: 15 };
const TEAM_SHRINK = { nba: 30, nfl: 20, mlb: 60, soccer: 20 };
const OWN_PRIOR = 2;            // opportunity: pull toward the player's own longer average
export const MIN_GAMES = 5;     // fewer stored games: no forecast (the check uses the same bar)
// Fewer games than this in the season (with last season's behind them): an
// early-season forecast. NBA 8 of 82, NFL 3 of 17, MLB 15 of 162, soccer
// 4 of about 38.
export const EARLY_GAMES = Object.freeze({ nba: 8, nfl: 3, mlb: 15, soccer: 4 });
const TRAIN_SHARE = 0.6;
const BINS = 10;
const Z90 = 1.2815515655446004;

const round = (x, d = 4) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function positionGroup(sport, position) {
  const p = String(position || '').toUpperCase();
  if (sport === 'nba') return p.includes('C') ? 'C' : p.includes('F') ? 'F' : 'G';
  // MLB: one pool per stat (only hitters bat, only pitchers pitch, and a
  // two-way player's rows sort themselves by which line they hold).
  if (sport === 'mlb') return 'all';
  if (sport === 'soccer') return ['G', 'D', 'M', 'F'].includes(p) ? p : 'other';
  if (p === 'FB') return 'RB';
  return ['QB', 'WR', 'TE', 'RB'].includes(p) ? p : 'other';
}

// Opportunity: NBA minutes; in NFL one stored count or the sum of several
// (rush + receiving yards run on carries + targets).
function opportunityOf(sport, spec, row) {
  if (sport === 'nba' || spec.opportunity === 'minutes') return row.minutes;
  if (!Array.isArray(spec.opportunity)) return row.stats?.[spec.opportunity];
  let sum = 0;
  for (const k of spec.opportunity) { const v = row.stats?.[k]; if (typeof v !== 'number' || !Number.isFinite(v)) return null; sum += v; }
  return sum;
}
// A stat's value in a row: stored, or a combo summed from its parts.
const valueOf = (row, stat) => statValue(row, stat);
// A game that can teach the model: the player played and both numbers exist.
export function usableRow(sport, stat, row) {
  const spec = MODEL_SPECS[sport]?.[stat];
  if (!spec || !row || !row.played) return false;
  const v = valueOf(row, stat), o = opportunityOf(sport, spec, row);
  return typeof v === 'number' && Number.isFinite(v) && typeof o === 'number' && Number.isFinite(o) && o >= 0;
}

// ---- Negative binomial (Poisson when r is Infinity) ---------------------------
export function nbCdf(mu, r, k) {
  if (k < 0) return 0;
  if (!(mu > 0)) return 1;
  const poisson = !Number.isFinite(r);
  const lq = poisson ? 0 : Math.log(mu / (r + mu));
  let logp = poisson ? -mu : r * Math.log(r / (r + mu));
  let cdf = 0;
  for (let i = 0; i <= k; i++) {
    cdf += Math.exp(logp);
    if (cdf >= 1 - 1e-12) return 1;
    logp += poisson ? Math.log(mu / (i + 1)) : Math.log((i + r) / (i + 1)) + lq;
  }
  return Math.min(1, cdf);
}
export function nbPmf(mu, r, k) {
  return k < 0 ? 0 : nbCdf(mu, r, k) - nbCdf(mu, r, k - 1);
}
export function nbQuantile(mu, r, q) {
  if (!(mu > 0)) return 0;
  const poisson = !Number.isFinite(r);
  const lq = poisson ? 0 : Math.log(mu / (r + mu));
  let logp = poisson ? -mu : r * Math.log(r / (r + mu));
  let cdf = 0;
  for (let i = 0; i < 100000; i++) {
    cdf += Math.exp(logp);
    if (cdf >= q) return i;
    logp += poisson ? Math.log(mu / (i + 1)) : Math.log((i + r) / (i + 1)) + lq;
  }
  return Infinity;
}

// The spread rule: variance = a + b × expected stat, fitted on past
// forecasts (fitSpread). For a count the negative binomial with that
// variance is used (a Poisson when the variance is not above the mean).
export function varianceOf(spread, mu) {
  return Math.max(0.05, (spread?.a ?? 0) + (spread?.b ?? 1) * mu, 0.3 * mu);
}
export function nbSizeOf(spread, mu) {
  const v = varianceOf(spread, mu);
  return v > mu * 1.0001 ? (mu * mu) / (v - mu) : Infinity;
}

// P(stat <= k) for a whole number k, for either curve. The normal curve
// treats each whole number as the half-point band around it.
export function cdfAt(dist, mu, spread, k) {
  if (dist !== 'normal') return nbCdf(mu, nbSizeOf(spread, mu), k);
  if (!(mu > 0)) return k >= 0 ? 1 : 0;
  return normCdf((k + 0.5 - mu) / Math.sqrt(varianceOf(spread, mu)));
}

// ---- Recalibration -------------------------------------------------------------
// Platt scaling on the over chance: sigmoid(a + b × log-odds). b below 1
// pulls far-from-even chances back toward 50%; a shifts every line the same
// way. { a: 0, b: 1 } (or no calibration) changes nothing.
const CAL_MIN = 200;
const logit = (p) => { const q = Math.min(1 - 1e-6, Math.max(1e-6, p)); return Math.log(q / (1 - q)); };
export function calibrate(cal, p) {
  if (!cal || !(p > 0 && p < 1) || (cal.a === 0 && cal.b === 1)) return p;
  return 1 / (1 + Math.exp(-(cal.a + cal.b * logit(p))));
}
// Logistic fit of the outcome on the log-odds of the stated chance (Newton
// steps, a light pull toward no change). Under CAL_MIN games: no change.
export function fitCalibration(ps, ys) {
  const n = ps.length;
  if (n < CAL_MIN) return { a: 0, b: 1, n };
  const xs = ps.map(logit);
  let a = 0, b = 1;
  const ridge = 1;
  for (let it = 0; it < 50; it++) {
    let g0 = -ridge * a, g1 = -ridge * (b - 1), h00 = ridge, h01 = 0, h11 = ridge;
    for (let i = 0; i < n; i++) {
      const p = 1 / (1 + Math.exp(-(a + b * xs[i]))), w = p * (1 - p), r = ys[i] - p;
      g0 += r; g1 += r * xs[i]; h00 += w; h01 += w * xs[i]; h11 += w * xs[i] * xs[i];
    }
    const det = h00 * h11 - h01 * h01;
    if (!(det > 0)) break;
    const da = (h11 * g0 - h01 * g1) / det, db = (h00 * g1 - h01 * g0) / det;
    a += da; b += db;
    if (Math.abs(da) < 1e-9 && Math.abs(db) < 1e-9) break;
  }
  return { a: round(Math.min(0.5, Math.max(-0.5, a)), 4), b: round(Math.min(1.5, Math.max(0.5, b)), 4), n };
}
// P(stat <= k) after recalibrating the over chance at k.
export function calibratedCdf(dist, mu, spread, k, cal) {
  const raw = cdfAt(dist, mu, spread, k);
  return cal ? 1 - calibrate(cal, 1 - raw) : raw;
}

export function quantileOf(dist, mu, spread, q, cal = null) {
  if (cal && !(cal.a === 0 && cal.b === 1)) {
    // Smallest whole number whose recalibrated chance of at-or-below reaches q.
    const top = Math.ceil(mu + 12 * Math.sqrt(varianceOf(spread, mu))) + 10;
    for (let k = 0; k <= top; k++) if (calibratedCdf(dist, mu, spread, k, cal) >= q) return k;
    return top;
  }
  if (dist !== 'normal') return nbQuantile(mu, nbSizeOf(spread, mu), q);
  // The 10th and 90th keep their exact constant; any other percentile
  // (the 50% / 90% ranges, lib/sports/distribution.mjs) reads invNorm.
  const z = q === 0.1 ? -Z90 : q === 0.9 ? Z90 : q > 0 && q < 1 ? invNorm(q) : null;
  if (z == null) throw new Error('a percentile must be between 0 and 1');
  return Math.max(0, Math.round(mu + z * Math.sqrt(varianceOf(spread, mu))));
}

// Several percentiles of one curve in one pass (the range check and the
// probability ranges, 2026-12-11): the same answers as quantileOf for each
// q (the same running sum as nbCdf), without re-adding the curve per step.
export function quantilesOf(dist, mu, spread, qs, cal = null) {
  const recal = cal && !(cal.a === 0 && cal.b === 1);
  if (dist === 'normal' && !recal) return qs.map((q) => quantileOf(dist, mu, spread, q));
  const out = qs.map(() => null);
  const need = qs.map((q, i) => [q, i]).sort((a, b) => a[0] - b[0]);
  let j = 0;
  const top = recal ? Math.ceil(mu + 12 * Math.sqrt(varianceOf(spread, mu))) + 10 : Infinity;
  const take = (k, c) => { while (j < need.length && c >= need[j][0]) { out[need[j][1]] = k; j++; } };
  if (dist === 'normal') {
    for (let k = 0; k <= top && j < need.length; k++) take(k, calibratedCdf(dist, mu, spread, k, cal));
  } else if (!(mu > 0)) {
    // nbCdf reads 1 at every k: everything at 0.
    return qs.map(() => 0);
  } else {
    const r = nbSizeOf(spread, mu), poisson = !Number.isFinite(r);
    const lq = poisson ? 0 : Math.log(mu / (r + mu));
    let logp = poisson ? -mu : r * Math.log(r / (r + mu)), cdf = 0, done = false;
    for (let k = 0; k <= Math.min(top, 100000) && j < need.length; k++) {
      if (!done) { cdf += Math.exp(logp); if (cdf >= 1 - 1e-12) done = true; }
      const c = done ? 1 : Math.min(1, cdf);
      take(k, recal ? 1 - calibrate(cal, 1 - c) : c);
      logp += poisson ? Math.log(mu / (k + 1)) : Math.log((k + r) / (k + 1)) + lq;
    }
  }
  for (const [, i] of need.slice(j)) out[i] = recal ? top : Infinity;
  return out;
}

// Win / loss / push for one side of a line (V4 §5.2). Half lines never push.
// `cal`: the fitted recalibration (model.context.calibration[stat]); left
// out, the raw curve.
// `pw`: the player's own width (playerWidthOf); left out, the league width.
export function lineChances(mu, spread, side, threshold, dist = 'nb', cal = null, pw = null) {
  const t = Number(threshold);
  if (pw) spread = widenedSpread(spread, mu, widthAt(pw, mu, Math.sqrt(varianceOf(spread, mu)), t));
  const whole = Number.isInteger(t);
  const atOrBelow = calibratedCdf(dist, mu, spread, Math.floor(t), cal);
  const push = whole ? atOrBelow - calibratedCdf(dist, mu, spread, t - 1, cal) : 0;
  const over = 1 - atOrBelow, under = atOrBelow - push;
  return side === 'under' ? { win: under, loss: over, push } : { win: over, loss: under, push };
}

// ---- Player width (sports-model-12, 2026-12-11) ---------------------------------------
// games: the misses each factor reads; shrinks: the pulls toward the league
// tried on the training days; min / max: the factor's bounds; near / full:
// where the factor starts and reaches full strength, in league spreads from
// the projection; capZ2: one game's largest squared miss (in spreads²);
// lines: held-out lines a side needs; se: how many standard errors the gain
// must clear (two, not the factors' one: 2 sides x 21 stats are checked at
// once, and on a made-up league with no real player differences one
// standard error let a side through); posted: stand-in or real lines whose
// chance moved, needed before the guard at those lines counts.
export const PLAYER_WIDTH = Object.freeze({ games: 60, shrinks: Object.freeze([25, 60, 150]), min: 0.75, max: 1.35, near: 0.5, full: 1, capZ2: 16, lines: 300, posted: 100, se: 2 });
export const playerWidthOn = (env = process.env) => String(env?.SPORTS_PLAYER_WIDTH ?? '').trim() !== '0';
// His width for one stat, or null (switched off, the stat did not pass, or
// no factor stored for him): { factor, games, sides }.
export function playerWidthOf(model, stat, playerId, env = process.env) {
  const pw = model?.context?.player_width?.[stat];
  if (!pw || !Array.isArray(pw.sides) || !pw.sides.length || playerId == null || !playerWidthOn(env)) return null;
  const e = pw.players?.[String(playerId)];
  if (!Array.isArray(e) || !(e[0] > 0) || e[0] === 1) return null;
  return { factor: e[0], games: e[1] ?? null, sides: pw.sides };
}
// The spread multiplier at line t: 1 within half a spread of the projection
// or on a side the stat did not pass, the full factor from one spread out, a
// straight ramp between (the ramp keeps every chance ladder in order for any
// factor below 2).
export function widthAt(pw, mu, sd, t) {
  if (!pw || !(pw.factor > 0) || pw.factor === 1 || !(sd > 0) || !Number.isFinite(t) || !Number.isFinite(mu)) return 1;
  const side = t > mu ? 'above' : t < mu ? 'below' : null;
  if (!side || !pw.sides?.includes(side)) return 1;
  const w = Math.min(1, Math.max(0, (Math.abs(t - mu) / sd - PLAYER_WIDTH.near) / (PLAYER_WIDTH.full - PLAYER_WIDTH.near)));
  return 1 + (pw.factor - 1) * w;
}
// A spread rule whose variance at this mean is m² times the rule's.
export function widenedSpread(spread, mu, m) {
  return m === 1 || !(m > 0) ? spread : { a: varianceOf(spread, mu) * m * m, b: 0 };
}
// His factor from the sum of his squared misses (each over its curve's
// variance), how many, the league's average of the same, and the shrink.
export function widthFactor(sumZ2, n, league, shrink) {
  if (!(n > 0) || !(league > 0)) return 1;
  return Math.min(PLAYER_WIDTH.max, Math.max(PLAYER_WIDTH.min, Math.sqrt((sumZ2 / league + shrink) / (n + shrink))));
}
// The model's over chance at a line with his width, and with the league's
// when the two differ: what the pages show beside each other.
export function playerWidthNote(pw, mu, spread, threshold, dist, cal) {
  if (!pw) return null;
  const t = Number(threshold), m = widthAt(pw, mu, Math.sqrt(varianceOf(spread, mu)), t);
  if (m === 1) return { factor: pw.factor, games: pw.games, sides: pw.sides, here: 1 };
  return { factor: pw.factor, games: pw.games, sides: pw.sides, here: round(m, 3),
    league_over: round(lineChances(mu, spread, 'over', t, dist, cal).win), over: round(lineChances(mu, spread, 'over', t, dist, cal, pw).win) };
}

// Straight-line correction x ≈ a + b·mu, by least squares on past forecasts.
// The slope stays in 0.6-1.2 so a short sample cannot flip or flatten it.
export function fitCorrection(pairs) {
  if (pairs.length < 30) return { a: 0, b: 1 };
  const n = pairs.length, mx = pairs.reduce((s, [m]) => s + m, 0) / n, my = pairs.reduce((s, [, x]) => s + x, 0) / n;
  let sxy = 0, sxx = 0;
  for (const [m, x] of pairs) { sxy += (m - mx) * (x - my); sxx += (m - mx) ** 2; }
  const b = Math.min(1.2, Math.max(0.6, sxx > 0 ? sxy / sxx : 1));
  return { a: my - b * mx, b };
}
const corrected = (c, mu) => Math.max(0.05, (c?.a ?? 0) + (c?.b ?? 1) * mu);

// Least squares of the squared miss on the forecast: variance = a + b·mu.
// The slope never goes below zero; too few pairs keep a Poisson-like rule.
export function fitSpread(pairs) {
  if (pairs.length < 30) return { a: 0, b: 1 };
  const n = pairs.length, mx = pairs.reduce((s, [m]) => s + m, 0) / n;
  const e2 = pairs.map(([m, x]) => (x - m) ** 2), my = e2.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0;
  pairs.forEach(([m], i) => { sxy += (m - mx) * (e2[i] - my); sxx += (m - mx) ** 2; });
  const b = Math.max(0, sxx > 0 ? sxy / sxx : 0);
  return { a: round(my - b * mx, 4), b: round(b, 4) };
}

// ---- League state, built up one day at a time ------------------------------------
function newState(sport) {
  const stats = Object.keys(MODEL_SPECS[sport]);
  return {
    sport,
    groups: Object.fromEntries(stats.map((s) => [s, {}])),
    teams: Object.fromEntries(stats.map((s) => [s, {}])),
    loc: Object.fromEntries(stats.map((s) => [s, { homeSum: 0, homeN: 0, awaySum: 0, awayN: 0 }])),
  };
}
function addDay(state, rows) {
  const { sport } = state;
  for (const stat of Object.keys(MODEL_SPECS[sport])) {
    const spec = MODEL_SPECS[sport][stat];
    const teamGame = new Map();
    for (const r of rows) {
      if (!usableRow(sport, stat, r)) continue;
      const g = positionGroup(sport, r.position);
      const acc = state.groups[stat][g] || (state.groups[stat][g] = { opp: 0, stat: 0, n: 0 });
      acc.opp += opportunityOf(sport, spec, r); acc.stat += valueOf(r, stat); acc.n += 1;
      const key = r.game_id + '|' + r.team;
      const t = teamGame.get(key) || { total: 0, opponent: r.opponent, home: r.home };
      t.total += valueOf(r, stat);
      teamGame.set(key, t);
    }
    for (const t of teamGame.values()) {
      const list = state.teams[stat][t.opponent] || (state.teams[stat][t.opponent] = []);
      list.push(t.total);
      if (list.length > TEAM_WINDOW[sport]) list.shift();
      const loc = state.loc[stat];
      if (t.home) { loc.homeSum += t.total; loc.homeN += 1; } else { loc.awaySum += t.total; loc.awayN += 1; }
    }
  }
}
// The compact, point-in-time numbers a forecast needs.
function contextOf(state, spread = {}, correction = {}, calibration = {}, absence = {}, factors = {}, playerWidth = {}) {
  const { sport } = state, out = { groups: {}, teams: {}, location: {}, spread: {}, correction: {}, calibration: {}, absence: {}, factors: {}, player_width: {} };
  for (const stat of Object.keys(MODEL_SPECS[sport])) {
    const groups = {};
    let all = { opp: 0, stat: 0, n: 0 };
    for (const [g, a] of Object.entries(state.groups[stat]).sort((x, y) => x[0].localeCompare(y[0]))) {
      if (!a.n) continue;
      groups[g] = { opp_mean: round(a.opp / a.n), rate: a.opp > 0 ? round(a.stat / a.opp, 5) : 0, n: a.n };
      all = { opp: all.opp + a.opp, stat: all.stat + a.stat, n: all.n + a.n };
    }
    if (all.n) groups.all = { opp_mean: round(all.opp / all.n), rate: all.opp > 0 ? round(all.stat / all.opp, 5) : 0, n: all.n };
    out.groups[stat] = groups;
    const loc = state.loc[stat], n = loc.homeN + loc.awayN;
    const league = n ? (loc.homeSum + loc.awaySum) / n : null;
    out.location[stat] = league ? { home: round(loc.homeN ? loc.homeSum / loc.homeN / league : 1), away: round(loc.awayN ? loc.awaySum / loc.awayN / league : 1) } : { home: 1, away: 1 };
    const teams = {};
    for (const [team, list] of Object.entries(state.teams[stat]).sort((x, y) => x[0].localeCompare(y[0]))) {
      if (!league || !list.length) continue;
      const raw = mean(list) / league;
      teams[team] = { factor: round(1 + (raw - 1) * (list.length / (list.length + TEAM_SHRINK[sport]))), games: list.length };
    }
    out.teams[stat] = teams;
    out.spread[stat] = spread[stat] ?? null;
    out.correction[stat] = correction[stat] ? { a: round(correction[stat].a), b: round(correction[stat].b) } : { a: 0, b: 1 };
    out.calibration[stat] = calibration[stat] ? { a: calibration[stat].a, b: calibration[stat].b } : { a: 0, b: 1 };
    out.absence[stat] = { beta: absence[stat]?.beta || 0 };
    // Only factors the check kept carry betas; the scale is kept either way
    // so pages can show the inputs.
    out.factors[stat] = factors[stat] || {};
    // Player width (sports-model-12): only the stats that passed carry it.
    if (playerWidth[stat]) out.player_width[stat] = playerWidth[stat];
  }
  return out;
}

// ---- One forecast ------------------------------------------------------------------
// `history`: the player's earlier games, newest first. Returns the mean and
// its parts, or why there is no forecast.
// ---- Teammates out (NBA, since 2026-11-11) ------------------------------------------
// When regulars miss a game, the players left take on their minutes and
// shots. A regular, for one team and date: his latest game row is with that
// team within the last 12 days, he played in 3 of his last 5 rows, and he
// averaged 15+ minutes over his last 10 games played. `absent` is the sum of
// those averages for the regulars who do not play, and each stat's forecast
// rises by beta × absent / 240 (240 = a team's minutes in a game). Beta is
// fitted on past games and used only when it beat no adjustment on the
// holdout (see buildModel). In the check, who was out comes from the box
// score; on the pages and the MCP it comes from the injury report (Out or
// Doubtful), so a late scratch is not known in advance.
export const ABSENCE = Object.freeze({ windowDays: 12, minMinutes: 15, teamMinutes: 240 });
const DAY_MS = 86400000;
// A player's average minutes as a regular of `team` before `date`, else 0.
// `rows`: his game rows, newest first, all before that date.
export function regularMinutes(rows, team, date) {
  const last = rows?.[0];
  if (!last || last.team !== team) return 0;
  const gap = Date.parse(date + 'T12:00:00Z') - Date.parse(last.date + 'T12:00:00Z');
  if (!(gap > 0) || gap > ABSENCE.windowDays * DAY_MS) return 0;
  if (rows.slice(0, 5).filter((r) => r.played).length < 3) return 0;
  const minutes = rows.slice(0, 10).filter((r) => r.played && typeof r.minutes === 'number').map((r) => r.minutes);
  const avg = minutes.length ? minutes.reduce((a, b) => a + b, 0) / minutes.length : 0;
  return avg >= ABSENCE.minMinutes ? avg : 0;
}
// The minutes a team loses for one game: regulars among `outRows` (each a
// player's game rows, newest first, before the game). Callers pass the rows
// of teammates the injury report lists as Out or Doubtful.
export function absentMinutes(outRows, team, date) {
  let sum = 0;
  for (const rows of outRows || []) sum += regularMinutes(rows, team, date);
  return round(sum, 1) || 0;
}
// Every team playing that day: minutes of regulars without a played row.
function absentMinutesByTeam(date, dayRows, histories) {
  const teams = new Set(dayRows.map((r) => r.team));
  const playing = new Set(dayRows.filter((r) => r.played).map((r) => r.team + '|' + r.player_id));
  const out = new Map();
  for (const [pid, h] of histories) {
    const last = h.list[h.list.length - 1];
    if (!last || !teams.has(last.team) || playing.has(last.team + '|' + pid)) continue;
    const m = regularMinutes(h.list.slice(-10).reverse(), last.team, date);
    if (m) out.set(last.team, (out.get(last.team) || 0) + m);
  }
  return out;
}
// NFL, in the check: each playing team's vacated shares on `date` from the
// regulars with no row that day (VACATED). `teamGameList`: team -> game ids
// in order; `teamGameVolume`: team|game -> { targets, carries }.
function vacatedByTeamOn(date, dayRows, histories, teamGameList, teamGameVolume) {
  const teams = new Set(dayRows.map((r) => r.team));
  const playing = new Set(dayRows.map((r) => r.team + '|' + r.player_id));
  const recent = new Map(), out = new Map(), gone = new Map();
  for (const t of teams) recent.set(t, (teamGameList.get(t) || []).slice(-VACATED.games).reverse());
  for (const [pid, h] of histories) {
    const last = h.list[h.list.length - 1];
    if (!last || !teams.has(last.team) || playing.has(last.team + '|' + pid)) continue;
    const v = regularVolume(h.list.slice(-12).reverse(), last.team, date, recent.get(last.team));
    if (v) { const l = gone.get(last.team) || []; l.push(v); gone.set(last.team, l); }
  }
  for (const t of teams) {
    const ids = recent.get(t);
    if (!ids.length) continue;
    let targets = 0, carries = 0;
    for (const id of ids) { const v = teamGameVolume.get(t + '|' + id); if (v) { targets += v.targets; carries += v.carries; } }
    const shares = vacatedShares(gone.get(t) || [], { targets: targets / ids.length, carries: carries / ids.length });
    if (shares) out.set(t, shares);
  }
  return out;
}
export function absenceFactor(context, stat, absent) {
  const beta = context?.absence?.[stat]?.beta || 0;
  return absent > 0 && beta > 0 ? 1 + beta * Math.min(absent, 120) / ABSENCE.teamMinutes : 1;
}
// Least squares of the miss on the absent share, through the origin:
// x ≈ mu × (1 + beta × share). Held to 0..1.
function fitAbsence(recs, muOf) {
  let sxy = 0, sxx = 0;
  for (const r of recs) {
    const z = Math.min(r.absent || 0, 120) / ABSENCE.teamMinutes, m = muOf(r);
    if (!(z > 0)) continue;
    sxy += z * (r.x - m); sxx += z * z * m;
  }
  return sxx > 0 ? round(Math.max(0, Math.min(1, sxy / sxx)), 4) : 0;
}

// ---- Game factors (since 2026-11-11) ------------------------------------------------
// A factor turns one game's inputs into a few numbers z (0 = nothing
// unusual) and moves the forecast by 1 + Σ beta × z (held to 0.5-1.6). The
// betas are fitted on earlier games by weighted least squares (fitFactor) and
// a factor is used only where it beat leaving it out on the later games that
// have it, on both scores, by more than one standard error (buildModel).
//
//   game_lines   the team's implied points (total ± margin, halved) against
//                the league average, and its expected margin. NFL: the
//                schedule's spread and total (closing numbers for past
//                games). NBA: the consensus the props scan archives from
//                sportsbook prices, so it can only be checked once enough
//                archived games exist.
//   snap_trend   NFL: the player's last two snap shares against his last
//                eight (a role that is growing or shrinking).
//   lineup       NBA (sports-model-5, 2026-11-13): whether the player starts
//                tonight against how often he started his last 10 played
//                games: (1 if coming off the bench, else 0) - (1 - start
//                share). A usual starter moved to the bench reads +1, a usual
//                bench player promoted to start -1, the usual role 0. In the
//                check it comes from the box score; live only when the owner
//                or the AI client says who starts (`starting`), otherwise the
//                forecast is unchanged.
// NBA team efficiency and pace are incremental to the existing opponent,
// location, absence and game-line adjustments, fitted separately per stat.
// Net rating is displayed, not added as another collinear input.
// MLB and soccer (2026-12-01): the game's lines and the first game back.
// Later the same day (owner ask: MLB and soccer as deep as NBA / NFL), each
// checked the same way (lib/sports/game-context.mjs):
//   opp_starter    MLB hitters: the opposing starter's last 10 starts allowed
//                  per batter faced for the matching pitching stat, over the
//                  league's (MLB schedule's probable pitcher; in the check,
//                  who started).
//   park           MLB: the ballpark's runs per game over the home team's on
//                  the road, from earlier finals.
//   weather        MLB: temperature and wind out / in (a dome reads 0).
//   batting_order  MLB hitters: the spot in the posted lineup.
//   lineup         soccer: starting against the usual role, as for the NBA.
//   rest           soccer: 3 or fewer days since the last match, or 10+.
// sports-model-11 (2026-12-03): MLB `platoon` (the hitter's batting side
// against the opposing starter's throwing hand, hitter stats only) and
// `umpire` (the plate umpire's strikeout / walk rates, strikeout and walk
// stats only), each kept per stat only where the check passes it.
export const GAME_FACTORS = Object.freeze({ nba: Object.freeze(['game_lines', 'lineup', 'team_efficiency', 'team_pace', 'return', 'shot_trend', 'ts_regress', 'three_pct_regress']), nfl: Object.freeze(['game_lines', 'snap_trend', 'return', 'vacated', 'rest', 'air_trend', 'qb_epa', 'depth_start']),
  mlb: Object.freeze(['game_lines', 'opp_starter', 'park', 'weather', 'batting_order', 'platoon', 'umpire']), soccer: Object.freeze(['game_lines', 'return', 'lineup', 'rest']) });
// A factor listed here is tested and served only for these stats (the ones
// where the offline research passed it); one not listed runs for every stat.
export const FACTOR_STATS = Object.freeze({
  // NBA tracking research inputs (lib/sports/nba-tracking.mjs): checked in
  // the data job's model check, never served.
  nba: Object.freeze({ track_reb: Object.freeze(['rebounds']), track_ast: Object.freeze(['assists']),
    // Shot inputs (lib/sports/nba-shots.mjs): passed two holdouts and the
    // real-line check for these stats (scripts/sports-nba-research.mjs,
    // aggregates in research/sports/nba-shots/latest.json).
    shot_trend: Object.freeze(['points', 'pra', 'pts_reb', 'pts_ast']), ts_regress: Object.freeze(['points', 'pra', 'pts_reb', 'pts_ast']),
    three_pct_regress: Object.freeze(['threes']) }),
  nfl: Object.freeze({ air_trend: Object.freeze(['receptions']), qb_epa: Object.freeze(['completions']),
    depth_start: Object.freeze(['receptions', 'carries', 'rush_rec_yards']) }),
  // MLB: the platoon edge is a hitter's; the umpire moves strikeouts and walks.
  mlb: Object.freeze({ platoon: Object.freeze(['hits', 'total_bases', 'home_runs', 'runs', 'rbis', 'hits_runs_rbis', 'batter_strikeouts', 'walks']),
    umpire: Object.freeze(Object.keys(UMPIRE_STATS)),
    // Statcast research inputs (lib/sports/mlb-statcast.mjs): checked in the
    // data job's model check, never served until a holdout passes them.
    xstats_bat: Object.freeze(['hits', 'total_bases', 'home_runs', 'runs', 'rbis', 'hits_runs_rbis', 'batter_strikeouts', 'walks']),
    xstats_opp: Object.freeze(['hits', 'total_bases', 'home_runs', 'runs', 'rbis', 'hits_runs_rbis', 'batter_strikeouts', 'walks']),
    xstats_pitch: Object.freeze(['pitcher_strikeouts', 'pitching_outs', 'hits_allowed', 'earned_runs', 'walks_allowed']) }),
});
const factorFor = (sport, name, stat) => !FACTOR_STATS[sport]?.[name] || FACTOR_STATS[sport][name].includes(stat);
// NFL depth chart: his depth-chart starter flag for this game (1 / 0, or a
// boolean) against how often he was listed as a starter before his last 4
// played games (rows carry `depth_starter` since nflverse adapter 4). Null
// without this week's flag or with fewer than 3 flagged games.
export function depthStartZ(depth, history) {
  const now = depth === true || depth === 1 ? 1 : depth === false || depth === 0 ? 0 : null;
  if (now == null) return null;
  const prior = [];
  for (const r of history || []) {
    if (!r.played) continue;
    if (typeof r.depth_starter === 'number') prior.push(r.depth_starter);
    if (prior.length >= 4) break;
  }
  if (prior.length < 3) return null;
  return [round(now - prior.reduce((a, v) => a + v, 0) / prior.length, 3)];
}
// Share of his last 4 played games he was listed as a depth-chart starter.
export function depthStartShare(history) {
  const z = depthStartZ(0, history);
  return z ? round(-z[0], 3) : null;
}
// Sports whose forecasts take whether the player starts (`starting`).
export const LINEUP_SPORTS = Object.freeze(['nba', 'soccer']);
// Sports whose forecasts take the days since the team's last game.
const REST_SPORTS = ['nfl', 'soccer'];
const MARGIN_SCALE = { nba: 10, nfl: 7, mlb: 2, soccer: 1 };
const FACTOR_MIN = 200;   // games with the input needed on each side of the check
// The team's side of a game's spread and total, or null.
export function gameEnvironment(game, team) {
  const l = game?.lines;
  if (!l || !Number.isFinite(l.total) || !Number.isFinite(l.home_margin) || !team) return null;
  const home = team === game.home_team;
  if (!home && team !== game.away_team) return null;
  // The expected margin, not the posted line: for soccer a ±0.5 goal
  // handicap is no mean (market-margin.mjs).
  const m = marketMargin(game);
  const margin = home ? m : -m;
  return { total: l.total, team_margin: margin, team_total: round((l.total + margin) / 2, 2), source: l.source || null };
}
// The spread and total shown with a game: who is favored and each team's
// implied total ((total ± margin) / 2).
export function gameLinesView(game) {
  const l = game?.lines;
  if (!l || !Number.isFinite(l.total) || !Number.isFinite(l.home_margin)) return null;
  const home = gameEnvironment(game, game.home_team), away = gameEnvironment(game, game.away_team);
  return { total: l.total, home_margin: l.home_margin, favorite: l.home_margin > 0 ? game.home_team : l.home_margin < 0 ? game.away_team : null,
    home_team_total: home?.team_total ?? null, away_team_total: away?.team_total ?? null, source: l.source || null,
    ...(l.margin_from ? { margin_from: l.margin_from } : {}), ...(Number.isFinite(l.run_line) ? { run_line: l.run_line } : {}),
    ...(l.books ? { books: l.books } : {}), ...(l.observed_utc ? { observed_utc: l.observed_utc } : {}) };
}

// The player's snap share over his last eight played games (newest first),
// the same eight games the model's check looks back on; games without a snap
// count are skipped, not replaced by older ones.
export function snapTrend(history) {
  const shares = [];
  let seen = 0;
  for (const r of history || []) {
    if (!r.played) continue;
    if (++seen > 8) break;
    if (typeof r.snap_pct === 'number' && Number.isFinite(r.snap_pct)) shares.push(r.snap_pct);
  }
  if (shares.length < 4) return null;
  const long = mean(shares), recent = mean(shares.slice(0, 2));
  return long > 0.05 ? { recent: round(recent, 3), long: round(long, 3), change: round(Math.max(-0.6, Math.min(0.6, recent / long - 1)), 3) } : null;
}
// Return from absence (sports-model-7): how many of his team's finished
// games the player missed since his last played game, or null when he has
// none with this team in the last 60 days. `finalDates`: the team's finished
// game dates, sorted (teamFinalDates). The check and every live forecast
// count from the stored schedule the same way.
export const RETURN = Object.freeze({ missed: 2, windowDays: 60 });
export function teamFinalDates(games, team) {
  return (Array.isArray(games) ? games : []).filter((g) => g && g.status === 'final' && g.local_date && (g.home_team === team || g.away_team === team))
    .map((g) => g.local_date).sort();
}
export function gamesMissed(history, team, date, finalDates) {
  const last = (history || []).find((r) => r.played);
  if (!last || !team || !date || last.team !== team || !(last.date < date) || !Array.isArray(finalDates)) return null;
  if (Date.parse(date + 'T12:00:00Z') - Date.parse(last.date + 'T12:00:00Z') > RETURN.windowDays * DAY_MS) return null;
  let n = 0;
  for (const d of finalDates) if (d > last.date && d < date) n++;
  return n;
}
// Rest (NFL, sports-model-7): days since the team's last finished game before
// `date`, from the same sorted final dates, or null when there is none within
// 30 days (the offseason). A short week is 5 days or less, a bye 12+.
export const REST = Object.freeze({ short: 5, bye: 12, maxDays: 30 });
export function teamRestDays(finalDates, date) {
  if (!Array.isArray(finalDates) || !date) return null;
  let last = null;
  for (const d of finalDates) if (d < date && (last == null || d > last)) last = d;
  if (!last) return null;
  const days = Math.round((Date.parse(date + 'T12:00:00Z') - Date.parse(last + 'T12:00:00Z')) / DAY_MS);
  return days > 0 && days <= REST.maxDays ? days : null;
}
// Vacated volume (NFL, sports-model-7): regulars (played 3 of the team's last
// 4 games, averaging 3+ targets or 5+ carries there, last game within 21
// days) who are not playing, as a share of the team's targets and carries per
// game over those 4 games. In the check "not playing" is no row for the game;
// live it is the injury report's Out or Doubtful.
export const VACATED = Object.freeze({ games: 4, played: 3, targets: 3, carries: 5, windowDays: 21, cap: 0.6 });
// The team's last 4 game ids before `date`, from its stored rows.
export function teamRecentGames(rows, team, date) {
  const seen = new Map();
  for (const r of rows || []) if (r.team === team && r.date < date && !seen.has(r.game_id)) seen.set(r.game_id, r.date);
  return [...seen].sort((a, b) => b[1].localeCompare(a[1]) || b[0].localeCompare(a[0])).slice(0, VACATED.games).map(([id]) => id);
}
// A player's regular volume for `team` (rows newest first), or null.
export function regularVolume(rows, team, date, gameIds) {
  const last = rows?.[0];
  if (!last || last.team !== team || !(last.date < date) || !gameIds?.length) return null;
  if (Date.parse(date + 'T12:00:00Z') - Date.parse(last.date + 'T12:00:00Z') > VACATED.windowDays * DAY_MS) return null;
  const ids = new Set(gameIds);
  const played = rows.filter((r) => r.played && ids.has(r.game_id));
  if (played.length < VACATED.played) return null;
  const avg = (k) => played.reduce((a, r) => a + (r.stats?.[k] || 0), 0) / played.length;
  const targets = avg('targets'), carries = avg('carries');
  return targets >= VACATED.targets || carries >= VACATED.carries ? { targets: round(targets, 2), carries: round(carries, 2) } : null;
}
// The team's targets and carries per game over `gameIds`, from every row.
export function teamVolume(rows, team, gameIds) {
  if (!gameIds?.length) return null;
  const ids = new Set(gameIds);
  let targets = 0, carries = 0;
  for (const r of rows || []) if (r.team === team && ids.has(r.game_id)) { targets += r.stats?.targets || 0; carries += r.stats?.carries || 0; }
  return { targets: targets / gameIds.length, carries: carries / gameIds.length };
}
// [target share, carry share] of the regulars out, each held to 0.6.
export function vacatedShares(out, volume) {
  if (!volume || !(volume.targets > 0) || !(volume.carries > 0)) return null;
  const t = (out || []).reduce((a, v) => a + (v.targets || 0), 0), c = (out || []).reduce((a, v) => a + (v.carries || 0), 0);
  return [round(Math.min(VACATED.cap, t / volume.targets), 4), round(Math.min(VACATED.cap, c / volume.carries), 4)];
}
// Whether a player starts: true / false from a boolean or yes / no; anything
// else is unknown (null). Shared by the Pick Builder, the player route and the MCP.
export function startingOf(v) {
  if (v === true || v === 'yes' || v === 'true' || v === 1 || v === '1') return true;
  if (v === false || v === 'no' || v === 'false' || v === 0 || v === '0') return false;
  return null;
}
// How often the player started his last 10 played games (newest first), or
// null with fewer than 5 of them carrying a starter flag.
export function startShare(history) {
  let seen = 0, flagged = 0, started = 0;
  for (const r of history || []) {
    if (!r.played) continue;
    if (++seen > 10) break;
    if (typeof r.starter !== 'boolean') continue;
    flagged += 1;
    if (r.starter) started += 1;
  }
  return flagged >= 5 ? round(started / flagged, 3) : null;
}
// z for one factor from what the game and the history give; null = no input.
// `inputs`: { env (gameEnvironment), history (newest first), starting
// (true / false / null: does he start this game), extra (research) }.
export function factorInputs(name, sport, inputs, scale = {}) {
  if (name === 'game_lines') {
    const env = inputs.env, avg = scale.avg_team_total;
    if (!env || !(avg > 0)) return null;
    return [env.team_total / avg - 1, env.team_margin / MARGIN_SCALE[sport]];
  }
  if (name === 'snap_trend') {
    if (sport !== 'nfl') return null;
    const t = snapTrend(inputs.history);
    return t ? [t.change] : null;
  }
  if (name === 'lineup') {
    if (!LINEUP_SPORTS.includes(sport) || typeof inputs.starting !== 'boolean') return null;
    const share = startShare(inputs.history);
    return share == null ? null : [(inputs.starting ? 0 : 1) - (1 - share)];
  }
  if (name === 'team_efficiency' || name === 'team_pace') {
    const t = sport === 'nba' ? inputs.teamContext : null;
    if (!t) return null;
    // A player's historical production already includes his normal team
    // environment. Learn only the residual improvement, not a hand-set lift.
    if (name === 'team_pace') return [t.expected_pace / t.own.pace - 1];
    const avg = t.league.rating;
    return [t.own.offensive_rating / avg - 1, t.opposing.defensive_rating / avg - 1,
      t.own.defensive_rating / avg - 1, t.opposing.offensive_rating / avg - 1];
  }
  if (name === 'return') return Number.isInteger(inputs.missed) && inputs.missed >= 0 ? [inputs.missed >= RETURN.missed ? 1 : 0] : null;
  // NFL only; NBA rest stays a research input (inputs.extra).
  if (name === 'rest' && sport === 'nfl') return Number.isInteger(inputs.restDays) && inputs.restDays > 0 ? [inputs.restDays <= REST.short ? 1 : 0, inputs.restDays >= REST.bye ? 1 : 0] : null;
  if (name === 'rest' && sport === 'soccer') return Number.isInteger(inputs.restDays) && inputs.restDays > 0 ? [inputs.restDays <= SOCCER_REST.short ? 1 : 0, inputs.restDays >= SOCCER_REST.long ? 1 : 0] : null;
  // MLB game context (inputs.mlb: { opp_starter, park, weather, batting_spot }).
  if (sport === 'mlb' && name === 'opp_starter') return oppStarterZ(inputs.stat, inputs.mlb?.opp_starter, scale.league_per_bf);
  if (sport === 'mlb' && name === 'park') return Number.isFinite(inputs.mlb?.park) ? [Math.round((inputs.mlb.park - 1) * 1000) / 1000] : null;
  if (sport === 'mlb' && name === 'weather') return weatherZ(inputs.mlb?.weather);
  if (sport === 'mlb' && name === 'batting_order') return battingOrderZ(inputs.mlb?.batting_spot);
  if (sport === 'mlb' && name === 'platoon') return platoonZ(inputs.mlb?.platoon, scale.rhp_share);
  // The umpire's sums come with the inputs in the check (walk-forward) and
  // from the fitted table live (scale.umps, as of the refit).
  if (sport === 'mlb' && name === 'umpire') {
    const u = inputs.mlb?.umpire;
    const sums = u && Number.isFinite(u.bf) ? u : (u?.id && scale.umps ? scale.umps[u.id] : null);
    return umpireZ(inputs.stat, sums, scale.league_ump);
  }
  if (name === 'vacated') {
    const v = sport === 'nfl' ? inputs.vacated : null;
    return Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) ? v : null;
  }
  if (sport === 'nfl' && (name === 'air_trend' || name === 'qb_epa')) return advancedZ(name, inputs.advHistory || inputs.history);
  if (sport === 'nfl' && name === 'depth_start') return depthStartZ(inputs.depth, inputs.advHistory || inputs.history);
  // NBA shot inputs read up to his last 160 played games (newest first).
  if (sport === 'nba' && SHOT_FACTORS[name]) return shotZ(name, inputs.shotHistory || inputs.history);
  const research = inputs.extra?.[name];
  return Array.isArray(research) && research.every(Number.isFinite) ? research : null;
}
// The last `n` played rows of an oldest-first list, newest first.
function lastPlayed(list, n) {
  const out = [];
  for (let i = list.length - 1; i >= 0 && out.length < n; i--) if (list[i].played) out.push(list[i]);
  return out;
}
const factorMult = (betas, z) => {
  if (!z || !betas) return 1;
  let s = 1;
  z.forEach((v, i) => { s += (betas[i] || 0) * v; });
  return Math.max(0.5, Math.min(1.6, s));
};
// Weighted least squares of the miss on mu × z (weights 1 / mu, as for a
// count): x - mu ≈ mu × Σ beta_k z_k. Each beta held to ±3.
export function fitFactor(recs, muOf, zOf) {
  const rows = recs.map((r) => ({ m: muOf(r), x: r.x, z: zOf(r) })).filter((r) => r.z && r.m > 0);
  const k = rows[0]?.z.length || 0;
  if (!k || rows.length < 30) return null;
  const A = Array.from({ length: k }, () => new Array(k).fill(0)), b = new Array(k).fill(0);
  for (const { m, x, z } of rows) {
    for (let i = 0; i < k; i++) {
      b[i] += (x - m) * z[i];
      for (let j = 0; j < k; j++) A[i][j] += m * z[i] * z[j];
    }
  }
  for (let i = 0; i < k; i++) A[i][i] += 1e-6 * rows.length; // keeps a flat input from blowing up
  // Gaussian elimination (up to four team-efficiency inputs).
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r2 = c + 1; r2 < k; r2++) if (Math.abs(M[r2][c]) > Math.abs(M[piv][c])) piv = r2;
    [M[c], M[piv]] = [M[piv], M[c]];
    if (!(Math.abs(M[c][c]) > 1e-12)) return null;
    for (let r2 = 0; r2 < k; r2++) {
      if (r2 === c) continue;
      const f = M[r2][c] / M[c][c];
      for (let j = c; j <= k; j++) M[r2][j] -= f * M[c][j];
    }
  }
  return M.map((row, i) => round(Math.max(-3, Math.min(3, row[k] / row[i])), 4));
}

// `extraOpportunity` (NFL, 2026-12-13): carries / targets per game a ruled-out
// teammate's absence hands him (props.mjs redistributeVolume), added to his
// expected opportunity for the stat's own unit.
export function extraOpportunity(sport, stat, redistributed) {
  const spec = MODEL_SPECS[sport]?.[stat];
  if (sport !== 'nfl' || !spec || !redistributed) return 0;
  const keys = Array.isArray(spec.opportunity) ? spec.opportunity : [spec.opportunity];
  return keys.reduce((a, k) => a + (Number.isFinite(redistributed[k]) && redistributed[k] > 0 ? redistributed[k] : 0), 0);
}
// The listed starting quarterback's own games as the passer (sports-model-13).
// `attempts`: passes that make a game count; `minGames`: how many such games
// it takes for this stat. Fewer (or not listed as the starter, too few stored
// games for any forecast, or switched off): null, and every stored game
// counts as before.
export const QB_STARTS = Object.freeze({ attempts: 10, minGames: 2 });
export const qbStartsOn = (env = process.env) => String(env?.SPORTS_NFL_QB_STARTS ?? '').trim() !== '0';
export function quarterbackGames({ sport, stat, group, depth, history, env = process.env }) {
  if (sport !== 'nfl' || group !== 'QB' || !(depth === true || depth === 1) || !qbStartsOn(env)) return null;
  const usable = (list) => list.filter((r) => usableRow(sport, stat, r)).length;
  const starts = (history || []).filter((r) => r?.played && (r.stats?.attempts || 0) >= QB_STARTS.attempts);
  return usable(starts) >= QB_STARTS.minGames && usable(history) >= MIN_GAMES ? starts : null;
}
export function forecastMean({ sport, stat, history, home, opponent, group, context, absent = 0, env = null, starting = null, missed = null, vacated = null, restDays = null, mlb = null, depth = null, extraOpp = 0, minGames = MIN_GAMES }) {
  const spec = MODEL_SPECS[sport]?.[stat];
  if (!spec) return { status: 'not_calculated', reason: 'stat' };
  if (spec.groups && !spec.groups.includes(group)) return { status: 'not_calculated', reason: 'position' };
  const rows = history.filter((r) => usableRow(sport, stat, r));
  if (rows.length < minGames) return { status: 'not_calculated', reason: 'too_few_games', games: rows.length };
  const g = context?.groups?.[stat]?.[group] || context?.groups?.[stat]?.all;
  if (!g) return { status: 'not_calculated', reason: 'no_model' };
  let ow = 0, oo = 0;
  rows.slice(0, spec.oppWindow).forEach((r, i) => { const w = 0.5 ** (i / spec.oppHalfLife); ow += w; oo += w * opportunityOf(sport, spec, r); });
  const longer = mean(rows.slice(0, spec.rateWindow).map((r) => opportunityOf(sport, spec, r)));
  const expectedOpp = (oo + OWN_PRIOR * longer) / (ow + OWN_PRIOR) + (extraOpp > 0 ? extraOpp : 0);
  let ro = 0, rs = 0;
  rows.slice(0, spec.rateWindow).forEach((r, i) => { const w = 0.5 ** (i / spec.rateHalfLife); ro += w * opportunityOf(sport, spec, r); rs += w * valueOf(r, stat); });
  const rate = (rs + spec.priorUnits * g.rate) / (ro + spec.priorUnits);
  const opponentFactor = (opponent && context.teams?.[stat]?.[opponent]?.factor) || 1;
  const locationFactor = context.location?.[stat]?.[home ? 'home' : 'away'] || 1;
  const raw = expectedOpp * rate * opponentFactor * locationFactor;
  const absence = absenceFactor(context, stat, absent);
  // Game factors kept by the check (context.factors[stat][name].betas).
  const factors = {};
  const teamContext = sport === 'nba' ? nbaTeamMatchup(context.nba_team_context, rows[0]?.team, opponent) : null;
  let factor = 1;
  for (const name of GAME_FACTORS[sport] || []) {
    if (!factorFor(sport, name, stat)) continue;
    const f = context.factors?.[stat]?.[name];
    const z = factorInputs(name, sport, { stat, env, history, starting, teamContext, missed, vacated, restDays, mlb, depth }, f || {});
    if (!z) continue;
    const m = f?.betas ? factorMult(f.betas, z) : 1;
    factors[name] = { z: z.map((v) => round(v, 3)), factor: round(m, 3), applied: Boolean(f?.betas) };
    factor *= m;
  }
  return {
    status: 'ok', raw_mean: raw, mean: corrected(context.correction?.[stat], raw) * absence * factor, absence_factor: absence, game_factor: factor, factors, team_context: teamContext,
    expected_opportunity: expectedOpp, regular_role: expectedOpp >= spec.roleMin, rate, opponent_factor: opponentFactor, location_factor: locationFactor,
    games: rows.length, unit: spec.unit,
  };
}

// The forecast the pages show for one player, stat and game. With a side and
// threshold it adds that line's chances; `lines: true` adds the chance of the
// over at the half lines around the forecast (the player page, before a line
// is typed in).
// Early season: fewer than EARLY_GAMES[sport] usable games in the game's season,
// with earlier seasons behind them. `season` is the game's season (the
// newest history row's when left out).
export function earlySeason(sport, stat, history, season) {
  const rows = history.filter((r) => usableRow(sport, stat, r));
  const s = season ?? rows[0]?.season;
  if (s == null) return false;
  const current = rows.filter((r) => r.season === s).length;
  return current < (EARLY_GAMES[sport] ?? 0) && rows.some((r) => r.season != null && r.season < s);
}
// How far the holdout hit rate ran from the stated chance at this exact
// chance, read off the reliability curve: straight lines between the centres
// of neighbouring bins with 30+ games, the end bins' miss beyond them. A
// bin's own miss jumps at its edges (a 59.9% call took the 50-60% bin's
// miss, a 60.0% call the 60-70% bin's), so the Pick Builder's tested-rate
// check reads this instead (2026-11-13).
export function curveMiss(bins, p) {
  const pts = (Array.isArray(bins) ? bins : []).filter((x) => x && x.n >= 30 && Number.isFinite(x.mean_p) && Number.isFinite(x.hit_rate))
    .map((x) => [x.mean_p, x.hit_rate]).sort((a, b) => a[0] - b[0]);
  if (!pts.length || !(p >= 0 && p <= 1)) return null;
  if (p <= pts[0][0]) return pts[0][1] - pts[0][0];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    if (p <= x1) return x1 > x0 ? y0 + ((p - x0) / (x1 - x0)) * (y1 - y0) - p : y1 - x1;
  }
  const [xl, yl] = pts[pts.length - 1];
  return yl - xl;
}
// How past calls near this chance did on the holdout: the reliability bin
// the over chance falls in, turned to this pick's side, and `shift`, the
// curve's miss at this chance (curveMiss) on this pick's side.
function testedAt(ev, overChance, side) {
  const bins = ev?.test?.reliability;
  if (!Array.isArray(bins) || !(overChance >= 0 && overChance <= 1)) return null;
  const b = bins.find((x) => overChance >= x.lo && (overChance < x.hi || (x.hi >= 1 && overChance <= 1)));
  if (!b || b.n < 30) return null;
  const flip = (v) => (side === 'under' ? round(1 - v) : v);
  const miss = curveMiss(bins, overChance);
  return { said: flip(b.mean_p), hit: flip(b.hit_rate), games: b.n, shift: miss == null ? null : round(side === 'under' ? -miss : miss) };
}

// `absent`: minutes of regular teammates listed out for this game
// (absentMinutes below); NBA only, 0 when nobody is out or nothing is known.
// `env`: the team's side of the game spread and total (gameEnvironment), or
// null when none is posted. `starting`: NBA, true / false when it is known
// whether the player starts this game, else null (no lineup adjustment).
// `mlb`: MLB game context, { opp_starter (starterSums of the opposing
// probable starter), park (factor), weather (parseWeather), batting_spot }.
export function forecastStat({ sport, stat, history, home, opponent, group, model, side, threshold, lines = false, season = null, absent = 0, env = null, starting = null, missed = null, vacated = null, restDays = null, mlb = null, depth = null, redistributed = null }) {
  if (!model?.context) return { status: 'not_calculated', reason: 'no_model' };
  // A teammate's carries / targets handed to him replace the team-level
  // vacated factor for this stat (not counted twice).
  // A quarterback listed as the starter: his own starts only, which already
  // hold a starter's carries, so nothing is handed to him on top.
  const starts = quarterbackGames({ sport, stat, group, depth, history });
  const handed = extraOpportunity(sport, stat, redistributed), extraOpp = starts ? 0 : handed;
  const fc = forecastMean({ sport, stat, history: starts || history, ...(starts ? { minGames: QB_STARTS.minGames } : {}), home, opponent, group, context: model.context, absent: sport === 'nba' ? absent : 0, env, starting: LINEUP_SPORTS.includes(sport) && typeof starting === 'boolean' ? starting : null,
    missed: Number.isInteger(missed) ? missed : null, vacated: sport === 'nfl' && !(handed > 0) ? vacated : null, restDays: REST_SPORTS.includes(sport) && Number.isInteger(restDays) ? restDays : null, extraOpp,
    mlb: sport === 'mlb' && mlb && typeof mlb === 'object' ? mlb : null, depth: sport === 'nfl' && (typeof depth === 'boolean' || depth === 0 || depth === 1) ? depth : null });
  if (fc.status !== 'ok') return fc;
  const spread = model.context.spread?.[stat];
  if (!spread || !Number.isFinite(spread.a) || !Number.isFinite(spread.b)) return { status: 'not_calculated', reason: 'no_model' };
  const dist = MODEL_SPECS[sport][stat].dist;
  // Models fitted before recalibration have none: the raw curve.
  const cal = model.context.calibration?.[stat] || null;
  // His own width (sports-model-12): changes the chance only at lines away
  // from the projection, on the sides this stat passed; null otherwise.
  const pw = playerWidthOf(model, stat, history.find((r) => r?.player_id != null)?.player_id);
  // The check covers regular-role games only, so a smaller role is never
  // shown as validated.
  const quality = fc.regular_role && model.evaluation?.[stat]?.status === 'validated' ? 'validated' : 'experimental';
  const out = {
    status: 'ok', quality, regular_role: fc.regular_role, model_version: model.model_version, as_of_date: model.as_of_date || null,
    mean: round(fc.mean, 2), low: quantileOf(dist, fc.mean, spread, 0.1, cal), high: quantileOf(dist, fc.mean, spread, 0.9, cal),
    // The curve's spread at this mean, and how often the 80% range (low to
    // high) held on the holdout (2026-12-11; null before a refit measures it).
    sd: round(Math.sqrt(varianceOf(spread, fc.mean)), 2), range_tested: model.evaluation?.[stat]?.test?.ranges?.r80 ?? null, range_expected: model.evaluation?.[stat]?.test?.ranges?.expected?.r80 ?? null,
    expected_opportunity: round(fc.expected_opportunity, 1), unit: fc.unit, rate: round(fc.rate, 4),
    opponent_factor: round(fc.opponent_factor, 3), location_factor: round(fc.location_factor, 3), games: fc.games,
  };
  if (sport === 'nba' && absent > 0) out.teammates_out = { minutes: round(absent, 1), factor: round(fc.absence_factor, 3), applied: fc.absence_factor !== 1 };
  if (env) out.game_lines = { total: env.total, team_total: env.team_total, team_margin: env.team_margin, source: env.source,
    factor: fc.factors.game_lines?.factor ?? 1, applied: Boolean(fc.factors.game_lines?.applied) };
  if (LINEUP_SPORTS.includes(sport)) {
    const share = startShare(history);
    out.lineup = { starting: typeof starting === 'boolean' ? starting : null, usual_start_share: share,
      factor: fc.factors.lineup?.factor ?? 1, applied: Boolean(fc.factors.lineup?.applied) };
  }
  if (sport === 'nba') {
    // Preserve the serialized forecast shape when replaying older models.
    if (fc.team_context) out.team_context = { ...fc.team_context,
      efficiency: fc.factors.team_efficiency || { factor: 1, applied: false },
      pace_adjustment: fc.factors.team_pace || { factor: 1, applied: false } };
  }
  // Shown only when they say something: the first game back, or volume out.
  if (fc.factors.return?.z[0] === 1) out.return_from_absence = { games_missed: missed, factor: fc.factors.return.factor, applied: fc.factors.return.applied };
  if (starts && starts.length < history.filter((r) => r?.played).length) out.starts_only = { games: fc.games, attempts: QB_STARTS.attempts };
  if (extraOpp > 0) out.redistributed = { added: round(extraOpp, 2), carries: redistributed.carries || 0, targets: redistributed.targets || 0, from: redistributed.from || [] };
  if (fc.factors.vacated && (fc.factors.vacated.z[0] > 0 || fc.factors.vacated.z[1] > 0)) out.vacated = { targets_share: fc.factors.vacated.z[0], carries_share: fc.factors.vacated.z[1], factor: fc.factors.vacated.factor, applied: fc.factors.vacated.applied };
  if (fc.factors.rest && (fc.factors.rest.z[0] === 1 || fc.factors.rest.z[1] === 1)) out.rest = { days: restDays, short_week: fc.factors.rest.z[0] === 1, bye: fc.factors.rest.z[1] === 1, factor: fc.factors.rest.factor, applied: fc.factors.rest.applied,
    ...(sport === 'soccer' ? { short_rest: fc.factors.rest.z[0] === 1, long_break: fc.factors.rest.z[1] === 1 } : {}) };
  // MLB game context: each read, its factor and whether the check kept it.
  if (sport === 'mlb') {
    const f = (n) => fc.factors[n] ? { z: fc.factors[n].z, factor: fc.factors[n].factor, applied: fc.factors[n].applied } : null;
    const ctx = {};
    if (f('opp_starter')) ctx.opp_starter = { ...f('opp_starter'), id: mlb?.opp_starter?.id ?? null, name: mlb?.opp_starter?.name ?? null, starts: mlb?.opp_starter?.starts ?? null, batters_faced: mlb?.opp_starter?.bf ?? null };
    if (f('park')) ctx.park = { ...f('park'), park_factor: mlb?.park ?? null, venue: mlb?.venue ?? null };
    if (f('weather')) ctx.weather = { ...f('weather'), ...(mlb?.weather || {}) };
    if (f('batting_order')) ctx.batting_order = { ...f('batting_order'), spot: mlb?.batting_spot ?? null };
    if (f('platoon')) ctx.platoon = { ...f('platoon'), bats: mlb?.platoon?.bats ?? null, vs: mlb?.platoon?.vs ?? null, edge: mlb?.platoon?.bats !== mlb?.platoon?.vs };
    // A switch hitter has no platoon factor (he takes the edge either way): shown only.
    else if (mlb?.platoon?.bats === 'S' && mlb?.platoon?.vs && FACTOR_STATS.mlb.platoon.includes(stat)) ctx.platoon = { z: null, factor: 1, applied: false, bats: 'S', vs: mlb.platoon.vs, edge: true };
    if (f('umpire')) {
      const u = mlb?.umpire, t = u?.id ? model.context.factors?.[stat]?.umpire?.umps?.[u.id] : null;
      ctx.umpire = { ...f('umpire'), id: u?.id ?? null, name: u?.name ?? null, games: t?.games ?? null };
    }
    if (Object.keys(ctx).length) out.mlb_context = ctx;
  }
  // NBA shot inputs (sports-model-10): shown whenever they read, with
  // whether the check kept them for this stat.
  if (sport === 'nba') for (const name of Object.keys(SHOT_FACTORS)) if (fc.factors[name]) (out.shot_inputs ||= {})[name] = { z: fc.factors[name].z[0], factor: fc.factors[name].factor, applied: fc.factors[name].applied };
  // NFL advanced inputs (sports-model-9): shown whenever they read, with
  // whether the check kept them for this stat.
  if (sport === 'nfl') {
    if (fc.factors.depth_start || (typeof depth === 'boolean' || depth === 0 || depth === 1) && factorFor(sport, 'depth_start', stat)) {
      const f = fc.factors.depth_start;
      out.depth_chart = { starter: depth === true || depth === 1 ? true : depth === false || depth === 0 ? false : null, usual_start_share: depthStartShare(history),
        factor: f?.factor ?? 1, applied: Boolean(f?.applied) };
    }
    for (const name of ['air_trend', 'qb_epa']) if (fc.factors[name]) (out.advanced_inputs ||= {})[name] = { z: fc.factors[name].z[0], factor: fc.factors[name].factor, applied: fc.factors[name].applied };
  }
  if (fc.factors.snap_trend) {
    const t = snapTrend(starts || history);
    out.snap_trend = { recent: t?.recent ?? null, longer: t?.long ?? null, factor: fc.factors.snap_trend.factor, applied: fc.factors.snap_trend.applied };
  }
  const ev = model.evaluation?.[stat];
  const rlc = realLinesCheck(ev);
  if (rlc) out.real_lines_check = rlc;
  if (earlySeason(sport, stat, history, season)) {
    const s = season ?? history.find((h) => usableRow(sport, stat, h))?.season;
    const es = ev?.early_season;
    out.early_season = { games_this_season: history.filter((r) => usableRow(sport, stat, r) && r.season === s).length,
      tested_games: es?.n ?? 0, tested_miss: es?.n >= 30 ? es.bias : null };
  }
  const hidden = rlc?.source === 'prop_record' ? rlc : null;
  if (hidden) out.chance_hidden = { reason: 'live_record', n: hidden.n, brier: hidden.model_brier, rule: LIVE_RECORD_RULE,
    note: `Our chance for this stat is not shown: on ${hidden.n} graded picks it scored Brier ${hidden.model_brier.toFixed(3)}, worse than a coin flip (${LIVE_RECORD_RULE.brier}). Use the books' chance.` };
  if (side && threshold != null && threshold !== '' && hidden) {
    // Kept only so the prop record keeps scoring it; never shown or ranked.
    out.probability = null; out.push = null; out.loss = null; out.sensitivity = null; out.tested = null;
    out.hidden_probability = round(lineChances(fc.mean, spread, side, threshold, dist, cal, pw).win);
  } else if (side && threshold != null && threshold !== '') {
    const ch = lineChances(fc.mean, spread, side, threshold, dist, cal, pw);
    out.probability = round(ch.win); out.push = round(ch.push); out.loss = round(ch.loss);
    if (pw) out.player_width = playerWidthNote(pw, fc.mean, spread, threshold, dist, cal);
    // How calls near this chance did on the holdout (the over chance's bin).
    out.tested = testedAt(ev, side === 'over' ? ch.win : ch.loss, side);
    // V4 §5.5: the same line if the minutes / attempts / targets run 10% lower or higher.
    const at = (k) => round(lineChances(corrected(model.context.correction?.[stat], fc.raw_mean * k) * fc.absence_factor * fc.game_factor, spread, side, threshold, dist, cal, pw).win);
    out.sensitivity = { opportunity_down_10: at(0.9), opportunity_up_10: at(1.1) };
  }
  if (lines) out.lines = hidden ? null : lineTable(fc.mean, spread, dist, 5, cal, pw);
  if (pw && !out.player_width && !hidden) out.player_width = { factor: pw.factor, games: pw.games, sides: pw.sides };
  out.recalibrated = Boolean(cal && !(cal.a === 0 && cal.b === 1));
  return out;
}

// The model's over chance at any line, from a forecast's mean (the MCP sets
// it beside each sportsbook line). Null when the stat is not modeled.
// `playerId` (sports-model-12): his own width at lines away from the
// projection, where the stat passed; left out, the league width.
export function overChanceAt(model, sport, stat, mu, threshold, playerId = null) {
  const spec = MODEL_SPECS[sport]?.[stat], spread = model?.context?.spread?.[stat];
  if (!spec || !spread || !(mu > 0) || !Number.isFinite(Number(threshold))) return null;
  // A stat the live record scores worse than a coin flip gives no chance (2026-12-13).
  if (chanceHidden(model, stat)) return null;
  return round(lineChances(mu, spread, 'over', threshold, spec.dist, model.context.calibration?.[stat] || null, playerWidthOf(model, stat, playerId)).win);
}

export function lineTable(mu, spread, dist = 'nb', count = 5, cal = null, pw = null) {
  const step = mu >= 60 ? 10 : 1;
  const start = Math.max(0.5, Math.floor(mu) + 0.5 - Math.floor(count / 2) * step);
  return Array.from({ length: count }, (_, i) => start + i * step).map((t) => ({ threshold: t, over: round(lineChances(mu, spread, 'over', t, dist, cal, pw).win) }));
}

// One side of the player-width check, as the status card shows it.
const widthSide = (x) => (x?.lines ? { lines: x.lines, brier_with: x.with?.brier ?? null, brier_without: x.without?.brier ?? null, gain: x.gain?.brier ?? null, se: x.gain?.se ?? null, pass: Boolean(x.pass) } : null);
// The few numbers the status card shows for each stat.
export function modelSummary(model) {
  if (!model || typeof model !== 'object') return null;
  const stats = {};
  for (const [stat, ev] of Object.entries(model.evaluation || {})) {
    stats[stat] = {
      status: ev.status === 'validated' ? 'validated' : 'experimental',
      reason: ev.reason || null,
      test_n: ev.test?.n ?? 0,
      split_date: ev.split_date || null,
      brier: ev.test?.brier || null,
      ece: ev.test?.ece ?? null,
      over_rate: ev.test?.over_rate ?? null,
      recalibration: ev.calibration ? { applied: Boolean(ev.calibration.applied), a: ev.calibration.a, b: ev.calibration.b, why: ev.calibration.why || null } : null,
      early_season: ev.early_season || null,
      teammates_out: ev.teammates_out ? { applied: Boolean(ev.teammates_out.applied), beta: ev.teammates_out.beta, why: ev.teammates_out.why || null } : null,
      factors: ev.factors ? Object.fromEntries(Object.entries(ev.factors).map(([k, f]) => [k, { applied: Boolean(f.applied), games: f.games ?? 0, test: f.test ?? 0,
        brier_with: f.with?.brier ?? null, brier_without: f.without?.brier ?? null, why: f.why || null,
        ...(f.research_only ? { research_only: true, would_apply: Boolean(f.would_apply) } : {}) }])) : null,
      player_width: ev.player_width ? { applied: Boolean(ev.player_width.applied), sides: ev.player_width.sides || [], shrink_games: ev.player_width.shrink_games ?? null,
        above: widthSide(ev.player_width.above), below: widthSide(ev.player_width.below), why: ev.player_width.why || null,
        players: Object.keys(model.context?.player_width?.[stat]?.players || {}).length } : null,
      real_lines: ev.real_lines ? { n: ev.real_lines.n || 0, provided: ev.real_lines.provided || 0, enough: Boolean(ev.real_lines.enough),
        brier: ev.real_lines.brier || null, over_rate: ev.real_lines.over_rate ?? null, ece: ev.real_lines.ece ?? null, note: ev.real_lines.note || null,
        trailing: Boolean(realLinesCheck(ev)) } : null,
      // The prop record's graded picks (2026-12-13): chance hidden past LIVE_RECORD_RULE.
      live_record: ev.live_record ? { ...ev.live_record, chance_hidden: Boolean(liveRecordCheck(ev)), rule: LIVE_RECORD_RULE } : null,
      // Reliability bins for the calibration chart: what the model said (p)
      // against how often it happened (y) on the held-out games.
      reliability: Array.isArray(ev.test?.reliability)
        ? ev.test.reliability.filter((b) => b && b.n > 0).map((b) => ({ p: b.mean_p, y: b.hit_rate, n: b.n }))
        : [],
    };
  }
  const links = Object.entries(model.joint?.pairs || {}).map(([key, p]) => ({
    key, stats: p.stats, relation: p.relation, link: p.link, status: p.status, reason: p.reason || null,
    test_pairs: p.test?.pairs ?? 0, brier: p.test?.brier || null, both_cleared: p.test?.both_cleared || null,
  }));
  // NBA referee test (lib/sports/nba-officials.mjs): counts and t values only.
  const ref = model.referee_check;
  const refPart = (x) => (x ? { n: x.n ?? 0, r: x.r ?? null, t: x.t ?? null, halves: (x.halves || []).map((h) => ({ n: h.n ?? 0, t: h.t ?? null })), pass: Boolean(x.pass) } : null);
  const referee_check = ref ? { state: ref.state || null, games_logged: ref.games_logged ?? 0, scored: ref.scored ?? 0, pass: Boolean(ref.pass),
    fta: refPart(ref.fta), points: refPart(ref.points), rule: ref.rule || null, note: ref.note || null } : null;
  // Stale-line tracking (lib/sports/stale-line.mjs): win counts and ranges only.
  const sl = model.stale_line;
  const tallyOf = (x) => (x ? { n: x.n ?? 0, wins: x.wins ?? 0, losses: x.losses ?? 0, graded: x.graded ?? 0, win_rate: x.win_rate ?? null, win_range: x.win_range || null } : null);
  const stale_line = sl ? { version: sl.version || null,
    lines: Object.fromEntries(Object.entries(sl.summary || {}).map(([k, v]) => [k, tallyOf(v)])),
    rule: sl.rule ? { state: sl.rule.state || 'off', min_decided: sl.rule.min_decided ?? null, breakeven: sl.rule.breakeven ?? null, with: tallyOf(sl.rule.with), against: tallyOf(sl.rule.against), text: sl.rule.text || null } : null } : null;
  return { model_version: model.model_version, as_of_date: model.as_of_date || null, generated_utc: model.generated_utc || null, seasons: Array.isArray(model.seasons) ? model.seasons : [], stats, links,
    ...(referee_check ? { referee_check } : {}), ...(stale_line ? { stale_line } : {}) };
}

// ---- Build and check the model over the stored seasons ------------------------------
function brier(ps, ys) { return mean(ps.map((p, i) => (p - ys[i]) ** 2)); }
function logLoss(ps, ys) { return mean(ps.map((p, i) => { const q = Math.min(1 - 1e-4, Math.max(1e-4, p)); return -(ys[i] ? Math.log(q) : Math.log(1 - q)); })); }
function reliability(ps, ys) {
  const bins = Array.from({ length: BINS }, (_, i) => ({ lo: i / BINS, hi: (i + 1) / BINS, n: 0, p: 0, y: 0 }));
  ps.forEach((p, i) => { const b = bins[Math.min(BINS - 1, Math.floor(p * BINS))]; b.n += 1; b.p += p; b.y += ys[i]; });
  const out = bins.filter((b) => b.n).map((b) => ({ lo: b.lo, hi: b.hi, n: b.n, mean_p: round(b.p / b.n), hit_rate: round(b.y / b.n) }));
  const ece = ps.length ? out.reduce((a, b) => a + (b.n / ps.length) * Math.abs(b.mean_p - b.hit_rate), 0) : null;
  return { bins: out, ece: round(ece) };
}

// ---- Real lines (fix 4, since 2026-11-11) ------------------------------------------
// PrizePicks lines the site stored (the issued props record, and from
// 2026-11-11 every main line the props scan sees, `<sport>/lines/<date>.json`)
// let the holdout be scored at the line that was really posted instead of
// the last-10 stand-in. Baselines: the player's last-10 hit rate at that
// line (smoothed) and an even 50%. The model must beat both once 300 real
// lines are scored, or it is not validated.
const REAL_MIN = 300;
// From 100 real lines a stat whose chances score no better than a coin flip
// there is flagged (provisional; the 300-line gate above is the final test).
// Read at forecast time from the stored check, so it needs no refit.
export const REAL_WARN_MIN = 100;
// A stat past LIVE_RECORD_RULE is named first (2026-12-29): one that failed
// both checks used to come back as `real_lines` only, so its chance was not
// hidden (NFL receptions, receiving yards and carries).
export function realLinesCheck(ev) {
  const hidden = liveRecordCheck(ev);
  if (hidden) return hidden;
  const rl = ev?.real_lines, b = rl?.brier;
  if (!rl || !(rl.n >= REAL_WARN_MIN) || !Number.isFinite(b?.model) || !Number.isFinite(b?.even) || b.model < b.even) return null;
  return { trailing: true, source: 'real_lines', n: rl.n, model_brier: b.model, coin_flip_brier: b.even, last10_brier: b.last10_hit_rate ?? null, ece: rl.ece ?? null,
    final: rl.n >= REAL_MIN, final_at: REAL_MIN };
}
// The live record check (2026-12-13 audit: the NFL props record's model
// chances scored Brier 0.290 on 110 graded picks, worse than a coin flip's
// 0.25; rushing yards 0.377). The data job copies each stat's Brier from the
// prop record's graded picks (by_stat.model_check) onto the model as
// evaluation[stat].live_record (liveRecordChecks; one run behind). A stat
// past LIVE_RECORD_RULE trails: forecastStat stops giving its chance
// (probability null, chance_hidden; the chance is kept as hidden_probability
// so the record keeps scoring it and the stat can come back), overChanceAt
// returns null, and everything that leans on the books when the model trails
// (realLinesCheck consumers) does so. The forecast's mean and range stay.
export const LIVE_RECORD_RULE = Object.freeze({ min: 30, brier: 0.25 });
export function liveRecordCheck(ev) {
  const lr = ev?.live_record;
  if (!lr || !(lr.n >= LIVE_RECORD_RULE.min) || !(lr.brier > LIVE_RECORD_RULE.brier)) return null;
  return { trailing: true, source: 'prop_record', n: lr.n, model_brier: lr.brier, coin_flip_brier: LIVE_RECORD_RULE.brier, last10_brier: null, ece: null,
    final: true, final_at: LIVE_RECORD_RULE.min, as_of: lr.as_of || null };
}
// `byStat`: propRecordView's by_stat. Returns { stat: { n, brier, as_of } }.
export function liveRecordChecks(byStat, asOf = null) {
  const out = {};
  for (const [stat, s] of Object.entries(byStat || {})) {
    const mc = s?.model_check;
    if (mc?.samples > 0 && Number.isFinite(mc.brier)) out[stat] = { n: mc.samples, brier: round(mc.brier, 4), as_of: asOf };
  }
  return out;
}
export const chanceHidden = (model, stat) => liveRecordCheck(model?.evaluation?.[stat]);
function realProvided(realLines, stat) {
  let n = 0;
  for (const l of realLines.values()) if (l.stat === stat) n++;
  return n;
}
function scoreRealLines({ test, half, muOf, sModel, dist, cal, provided }) {
  const ps = [], ys = [], l10 = [], dates = [], sources = { issued: 0, archive: 0, mirror: 0 };
  test.forEach((r, i) => {
    if (r.real == null || r.x === r.real) return;
    const c = cal ? cal[half[i] ? 1 : 0] : null;
    const ch = lineChances(muOf(r), sModel, 'over', r.real, dist, c);
    const decided = ch.win + ch.loss;
    if (!(decided > 0)) return;
    ps.push(ch.win / decided); ys.push(r.x > r.real ? 1 : 0); dates.push(r.date);
    const prior = (r.last10 || []).filter((v) => v !== r.real);
    l10.push((prior.filter((v) => v > r.real).length + 1) / (prior.length + 2));
    sources[r.real_source === 'archive' || r.real_source === 'mirror' ? r.real_source : 'issued'] += 1;
  });
  const n = ps.length;
  if (!n) return { n: 0, provided, not_scored: provided, note: provided ? 'no stored line matched a held-out regular-role game yet' : 'no real lines stored yet' };
  const even = ps.map(() => 0.5), rel = reliability(ps, ys);
  return {
    n, provided, not_scored: Math.max(0, provided - n), from: dates.reduce((a, b) => (a < b ? a : b)), to: dates.reduce((a, b) => (a > b ? a : b)), sources,
    over_rate: round(mean(ys)),
    brier: { model: round(brier(ps, ys)), last10_hit_rate: round(brier(l10, ys)), even: round(brier(even, ys)) },
    log_loss: { model: round(logLoss(ps, ys)), last10_hit_rate: round(logLoss(l10, ys)), even: round(logLoss(even, ys)) },
    ece: rel.ece, reliability: rel.bins,
    enough: n >= REAL_MIN,
  };
}

// `games`: the stored game records (their `lines` feed the game-lines
// factor). `research`: { names, inputs(row, game) → { name: z } } adds
// factors that are checked the same way but never served (offline tests);
// `research.off` leaves the served factors out (to measure them);
// `research.serve` folds named research factors in as if served;
// `research.drop` leaves named served factors out (so the research script
// can test them as candidates against the model without them).
// The ranges the pages show, as [low percentile, high percentile]: an outcome
// counts as inside when it lands on or between the two ends (whole numbers).
export const RANGE_LEVELS = Object.freeze({ r50: [0.25, 0.75], r80: [0.1, 0.9], r90: [0.05, 0.95] });
// The curve's own chance of landing on or between two whole numbers. On a
// count with a small mean the ends take whole steps, so a 25th-75th range can
// carry well over half the curve (steals 0-1): judge a range by this, not by
// its name.
export function rangeChance(dist, mu, spread, lo, hi, cal = null) {
  const F = (k) => (k < 0 ? 0 : calibratedCdf(dist, mu, spread, k, cal));
  return Math.max(0, (Number.isFinite(hi) ? F(hi) : 1) - (lo > 0 ? F(lo - 1) : 0));
}
// held: the share of held-out games inside each range; expected: the average
// chance the curve itself gave those ranges on the same games. A curve whose
// spread is right holds about as often as it expected.
export function rangeCoverage(recs, at, spread, dist) {
  if (!recs.length || !spread) return null;
  const inside = { r50: 0, r80: 0, r90: 0 }, said = { r50: 0, r80: 0, r90: 0 }, levels = Object.entries(RANGE_LEVELS), qs = levels.flatMap(([, v]) => v);
  recs.forEach((r, i) => {
    const { mu, cal } = at(r, i), q = quantilesOf(dist, mu, spread, qs, cal);
    levels.forEach(([k], j) => {
      if (r.x >= q[2 * j] && r.x <= q[2 * j + 1]) inside[k]++;
      said[k] += rangeChance(dist, mu, spread, q[2 * j], q[2 * j + 1], cal);
    });
  });
  const n = recs.length;
  return { n, r50: round(inside.r50 / n, 3), r80: round(inside.r80 / n, 3), r90: round(inside.r90 / n, 3),
    expected: { r50: round(said.r50 / n, 3), r80: round(said.r80 / n, 3), r90: round(said.r90 / n, 3) } };
}

// ---- Player width check (sports-model-12) ------------------------------------------
// Each record's squared miss over its curve's variance (capped), and for each
// record the sum and count of the same player's earlier-dated ones (his last
// PLAYER_WIDTH.games): walk-forward, a game never reads its own result.
function missesZ2(recs, muFn, spreadOf, dist) {
  return recs.map((r) => {
    const m = muFn(r);
    if (!(m > 0)) return null;
    // The normal curve treats each whole number as the band around it: its
    // miss is taken from the middle, as the curve sees it.
    const v = varianceOf(spreadOf, m);
    return Math.min(PLAYER_WIDTH.capZ2, (r.x - m) ** 2 / v);
  });
}
function priorMisses(recs, z2) {
  const out = new Array(recs.length), byPlayer = new Map();
  for (let i = 0; i < recs.length;) {
    const d = recs[i].date;
    let j = i;
    while (j < recs.length && recs[j].date === d) j++;
    for (let q = i; q < j; q++) { const h = byPlayer.get(recs[q].player_id); out[q] = h ? [h.sum, h.list.length] : [0, 0]; }
    for (let q = i; q < j; q++) {
      if (z2[q] == null) continue;
      const h = byPlayer.get(recs[q].player_id) || { list: [], sum: 0 };
      h.list.push(z2[q]); h.sum += z2[q];
      if (h.list.length > PLAYER_WIDTH.games) h.sum -= h.list.shift();
      byPlayer.set(recs[q].player_id, h);
    }
    i = j;
  }
  return out;
}
const meanOf = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
// The lines one spread out: the nearest half line at or past projection ± sd.
const farLine = (mu, sd, side) => (side === 'above' ? Math.ceil(mu + sd - 0.5) + 0.5 : Math.floor(mu - sd + 0.5) - 0.5);
// Brier / log loss of two sets of chances on the same lines, and the Brier
// gain per line with its standard error (lines on one date counted together).
function pairScore(p0, p1, ys, dates) {
  const n = ys.length;
  if (!n) return { lines: 0, raw: { b0: 0, b1: 0, l0: 0, l1: 0, g: 0, se: 0 } };
  const byDay = new Map();
  let g = 0, changed = 0;
  for (let i = 0; i < n; i++) { const d = (p0[i] - ys[i]) ** 2 - (p1[i] - ys[i]) ** 2; g += d; byDay.set(dates[i], (byDay.get(dates[i]) || 0) + d); if (Math.abs(p1[i] - p0[i]) > 1e-9) changed++; }
  const se = Math.sqrt([...byDay.values()].reduce((a, v) => a + v * v, 0)) / n;
  return { lines: n, changed, without: { brier: round(brier(p0, ys)), log_loss: round(logLoss(p0, ys)) }, with: { brier: round(brier(p1, ys)), log_loss: round(logLoss(p1, ys)) },
    gain: { brier: round(g / n, 5), se: round(se, 5) }, raw: { b0: brier(p0, ys), b1: brier(p1, ys), l0: logLoss(p0, ys), l1: logLoss(p1, ys), g: g / n, se } };
}
const overAt = (dist, mu, spread, t, cal, m = 1) => 1 - calibratedCdf(dist, mu, widenedSpread(spread, mu, m), Math.floor(t), cal);
// The check: the shrink is chosen on the training days (far-line Brier, both
// sides), then each side is scored on the held-out days at the lines one
// spread out, and the sides that pass are checked once more at the stand-in
// and real lines (no loss by more than the noise). `blocked`: why the live
// record says to stop (lib/sports/distribution-record.mjs), or null.
function playerWidthCheck({ recs, split, test, half, muOf, sModel, dist, cal, blocked = null }) {
  const train = recs.filter((r) => r.date < split);
  const z2 = missesZ2(recs, muOf, sModel, dist);
  const league = meanOf(z2.filter((_, i) => recs[i].date < split));
  if (!(league > 0) || test.length < PLAYER_WIDTH.lines) return { applied: false, sides: [], why: 'fewer than ' + PLAYER_WIDTH.lines + ' held-out games' };
  const prior = priorMisses(recs, z2);
  const idx = new Map(recs.map((r, i) => [r, i]));
  // Shrink: the lowest training-day Brier at the far lines, both sides.
  let shrink = PLAYER_WIDTH.shrinks[1], best = Infinity;
  for (const k of PLAYER_WIDTH.shrinks) {
    let sum = 0;
    for (const r of train) {
      const [s, n] = prior[idx.get(r)];
      if (!n) continue;
      const mu = muOf(r), sd = Math.sqrt(varianceOf(sModel, mu)), g = widthFactor(s, n, league, k);
      for (const side of ['above', 'below']) {
        const t = farLine(mu, sd, side);
        if (t < 0) continue;
        sum += (overAt(dist, mu, sModel, t, null, g) - (r.x > t ? 1 : 0)) ** 2;
      }
    }
    if (sum < best) { best = sum; shrink = k; }
  }
  const pwOf = (r, sides) => { const [s, n] = prior[idx.get(r)]; return n ? { factor: widthFactor(s, n, league, shrink), sides } : null; };
  const calOf = (i) => (cal ? cal[half[i] ? 1 : 0] : null);
  // Each side at its far lines.
  const sides = {};
  for (const side of ['above', 'below']) {
    const p0 = [], p1 = [], ys = [], dates = [];
    test.forEach((r, i) => {
      const mu = muOf(r), sd = Math.sqrt(varianceOf(sModel, mu)), t = farLine(mu, sd, side);
      if (!(mu > 0) || t < 0) return;
      const pw = pwOf(r, [side]), c = calOf(i);
      p0.push(overAt(dist, mu, sModel, t, c)); p1.push(overAt(dist, mu, sModel, t, c, widthAt(pw, mu, sd, t)));
      ys.push(r.x > t ? 1 : 0); dates.push(r.date);
    });
    const { raw, ...sc } = pairScore(p0, p1, ys, dates);
    const pass = sc.lines >= PLAYER_WIDTH.lines && raw.b1 < raw.b0 && raw.l1 < raw.l0 && raw.g > PLAYER_WIDTH.se * raw.se;
    sides[side] = { ...sc, pass };
  }
  let passing = ['above', 'below'].filter((s) => sides[s].pass);
  // The guard at the lines really bet: the served rule (passing sides only).
  const posted = {};
  if (passing.length) {
    for (const kind of ['stand_in', 'real']) {
      const p0 = [], p1 = [], ys = [], dates = [];
      test.forEach((r, i) => {
        const t = kind === 'stand_in' ? r.line : r.real;
        if (t == null || (kind === 'real' && r.x === r.real)) return;
        const mu = muOf(r), sd = Math.sqrt(varianceOf(sModel, mu)), c = calOf(i);
        if (!(mu > 0)) return;
        const m = widthAt(pwOf(r, passing), mu, sd, t);
        const ch0 = lineChances(mu, sModel, 'over', t, dist, c), ch1 = lineChances(mu, widenedSpread(sModel, mu, m), 'over', t, dist, c);
        const d0 = ch0.win + ch0.loss, d1 = ch1.win + ch1.loss;
        if (!(d0 > 0 && d1 > 0)) return;
        p0.push(ch0.win / d0); p1.push(ch1.win / d1); ys.push(r.x > t ? 1 : 0); dates.push(r.date);
      });
      const { raw, ...sc } = pairScore(p0, p1, ys, dates);
      // Judged only once enough of those lines moved at all (most sit near
      // the projection, where the width changes nothing).
      const counted = (sc.changed || 0) >= PLAYER_WIDTH.posted;
      posted[kind] = { ...sc, counted, loses: counted && raw.g < -raw.se };
    }
  }
  const lost = passing.length && (posted.stand_in?.loses || posted.real?.loses);
  if (lost) passing = [];
  if (blocked && passing.length) passing = [];
  const why = blocked ? 'off: ' + blocked
    : lost ? 'beat the league width one spread out but lost at the posted lines by more than the noise; not used'
    : passing.length ? 'beat the league width on the held-out days one spread ' + (passing.length === 2 ? 'above and below' : passing[0]) + ' the projection by more than twice the noise'
    : 'did not beat the league width one spread out by more than twice the noise; not used';
  return { applied: passing.length > 0, sides: passing, shrink_games: shrink, bounds: [PLAYER_WIDTH.min, PLAYER_WIDTH.max], league_miss: round(league, 4),
    above: sides.above, below: sides.below, ...(Object.keys(posted).length ? { posted } : {}), ...(blocked ? { blocked } : {}), why };
}
// What later forecasts read: every player's factor from his last 60 scored
// games against the served model (its corrected mean and spread rule).
function playerWidthServed(recs, fullMu, spreadOf, dist, check) {
  const z2 = missesZ2(recs, fullMu, spreadOf, dist), league = meanOf(z2);
  if (!(league > 0)) return null;
  const last = new Map();
  recs.forEach((r, i) => { if (z2[i] == null) return; const h = last.get(r.player_id) || { list: [], sum: 0 }; h.list.push(z2[i]); h.sum += z2[i]; if (h.list.length > PLAYER_WIDTH.games) h.sum -= h.list.shift(); last.set(r.player_id, h); });
  const players = {};
  for (const [pid, h] of [...last].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
    const f = round(widthFactor(h.sum, h.list.length, league, check.shrink_games), 3);
    if (f !== 1) players[pid] = [f, h.list.length];
  }
  return { sides: check.sides, shrink_games: check.shrink_games, league_miss: round(league, 4), players };
}

export function buildModel({ sport, rows, now = Date.now(), includeJoint = true, lines = [], games = [], research = null, playerWidthBlocked = {} }) {
  const stats = Object.keys(MODEL_SPECS[sport]);
  const gameMap = new Map((Array.isArray(games) ? games : []).map((g) => [g.game_id, g]));
  const dropped = (name) => Boolean(research?.drop?.includes(name));
  const factorNames = [...(research?.off ? [] : (GAME_FACTORS[sport] || []).filter((n) => !dropped(n))), ...(research?.names || [])];
  // The league's average implied team points, over the games with lines.
  const lined = [...gameMap.values()].filter((g) => g.lines && Number.isFinite(g.lines.total));
  const scale = { avg_team_total: lined.length ? round(mean(lined.map((g) => g.lines.total / 2)), 3) : null };
  // MLB: the league's starters' rates allowed per batter faced, each game's
  // park factor from the games before it, and who started for each team.
  const mlbParks = sport === 'mlb' ? parkFactors([...gameMap.values()]) : null;
  const startedBy = new Map();
  // Platoon: the league's share of right-handed starts and each pitcher's
  // hand. Umpire: each game's strikeout / walk rates and the plate umpire's
  // totals before each game (walk-forward), plus his totals at the refit.
  const throwsBy = new Map(), umpBefore = new Map();
  if (sport === 'mlb') {
    scale.league_per_bf = leagueStarterRates(rows);
    for (const r of rows) if (r && r.starter === true && (r.stats?.batters_faced ?? 0) > 0) startedBy.set(r.game_id + '|' + r.team, r.player_id);
    scale.rhp_share = rhpShare(rows);
    for (const r of rows) { const h = handOf(r?.throws); if (h === 'L' || h === 'R') throwsBy.set(r.player_id, h); }
    const rates = gameRatesById(rows);
    scale.league_ump = leagueUmpRates(rates);
    const totals = new Map();
    const finals = [...gameMap.values()].filter((g) => g.status === 'final' && g.plate_umpire?.id && rates.has(g.game_id)).sort((a, b) => a.local_date.localeCompare(b.local_date));
    for (let i = 0; i < finals.length;) {
      const d = finals[i].local_date, day = [];
      while (i < finals.length && finals[i].local_date === d) day.push(finals[i++]);
      for (const g of day) { const t = totals.get(g.plate_umpire.id); umpBefore.set(g.game_id, t ? { ...t } : { games: 0, bf: 0, k: 0, bb: 0 }); }
      for (const g of day) {
        const r = rates.get(g.game_id), t = totals.get(g.plate_umpire.id) || { games: 0, bf: 0, k: 0, bb: 0 };
        totals.set(g.plate_umpire.id, { games: t.games + 1, bf: t.bf + r.bf, k: t.k + r.k, bb: t.bb + r.bb });
      }
    }
    scale.umps = totals.size ? Object.fromEntries([...totals].map(([id, t]) => [id, t])) : null;
  }
  const sorted = rows.filter((r) => r && r.date).slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.game_id).localeCompare(String(b.game_id)) || String(a.player_id).localeCompare(String(b.player_id)));
  const days = new Map();
  for (const r of sorted) { if (!days.has(r.date)) days.set(r.date, []); days.get(r.date).push(r); }
  const state = newState(sport);
  const teamState = new Map(), teamDays = new Map();
  if (sport === 'nba') for (const r of nbaTeamGames(sorted, games)) {
    const list = teamDays.get(r.date) || []; list.push(r); teamDays.set(r.date, list);
  }
  const histories = new Map();
  // Return from absence: each team's finished game dates (the schedule).
  const finals = new Map();
  for (const g of gameMap.values()) {
    if (g.status !== 'final' || !g.local_date) continue;
    for (const t of [g.home_team, g.away_team]) { const l = finals.get(t) || []; l.push(g.local_date); finals.set(t, l); }
  }
  for (const l of finals.values()) l.sort();
  // Vacated volume (NFL): each team's games in order and their targets and
  // carries, from the rows added so far.
  const teamGameList = new Map(), teamGameVolume = new Map();
  const records = Object.fromEntries(stats.map((s) => [s, []]));
  // Real lines to score (fix 4): one per game, player and stat. The line
  // archive wins, then the issued props record, then the public PrizePicks
  // mirror seed (2026-11-20, lib/sports/mirror-seed.mjs).
  const realLines = new Map(), rank = { archive: 3, issued: 2, mirror: 1 };
  for (const l of Array.isArray(lines) ? lines : []) {
    if (!l || !MODEL_SPECS[sport]?.[l.stat] || typeof l.threshold !== 'number' || !Number.isFinite(l.threshold)) continue;
    const key = l.game_id + '|' + l.player_id + '|' + l.stat;
    const prior = realLines.get(key);
    if (!prior || (rank[l.source] || 2) > (rank[prior.source] || 2)) realLines.set(key, l);
  }
  // Every real line where the player played, with what he recorded: the
  // promo clearance tables (lib/sports/promo.mjs). Outcomes only, no model.
  const realPairs = Object.fromEntries(stats.map((s) => [s, []]));
  for (const [date, dayRows] of days) {
    const context = contextOf(state);
    const teamSnapshot = sport === 'nba' ? nbaTeamSnapshot(teamState, date) : null;
    const absent = sport === 'nba' ? absentMinutesByTeam(date, dayRows, histories) : null;
    const vacatedByTeam = sport === 'nfl' ? vacatedByTeamOn(date, dayRows, histories, teamGameList, teamGameVolume) : null;
    for (const row of dayRows) {
      if (realLines.size && row.played) for (const stat of stats) {
        const real = realLines.get(row.game_id + '|' + row.player_id + '|' + stat);
        const v = real ? valueOf(row, stat) : null;
        if (real && typeof v === 'number' && Number.isFinite(v)) realPairs[stat].push([real.threshold, v]);
      }
      const hist = histories.get(row.player_id);
      if (!hist) continue;
      // One game's factor inputs, shared by every stat's record.
      const game = gameMap.get(row.game_id);
      const recentPlayed = lastPlayed(hist.list, 10);
      // MLB: the opposing starter's starts before this game (who actually
      // started; live forecasts read the probable starter).
      let mlb = null;
      if (sport === 'mlb') {
        const oppId = startedBy.get(row.game_id + '|' + row.opponent);
        const oppHist = oppId && oppId !== row.player_id ? histories.get(oppId) : null;
        mlb = { opp_starter: oppHist ? starterSums(oppHist.list, date) : null, park: mlbParks.byGame.get(row.game_id) ?? null,
          weather: game?.weather || null, batting_spot: battingSpot(game, row.team, row.player_id),
          platoon: { bats: row.bats || null, vs: oppId ? throwsBy.get(oppId) || null : null },
          umpire: umpBefore.get(row.game_id) || null };
      }
      const inputs = { env: gameEnvironment(game, row.team), history: recentPlayed, starting: typeof row.starter === 'boolean' ? row.starter : null,
        advHistory: sport === 'nfl' ? lastPlayed(hist.list, 24) : null, shotHistory: sport === 'nba' ? lastPlayed(hist.list, 160) : null, depth: typeof row.depth_starter === 'number' ? row.depth_starter : null,
        teamContext: nbaTeamMatchup(teamSnapshot, row.team, row.opponent), extra: research?.inputs?.(row, game) || null,
        missed: gamesMissed(recentPlayed, row.team, date, finals.get(row.team) || []), vacated: vacatedByTeam?.get(row.team) ?? null,
        restDays: REST_SPORTS.includes(sport) ? teamRestDays(finals.get(row.team), date) : null, mlb };
      const fz = Object.fromEntries(factorNames.map((n) => [n, factorInputs(n, sport, inputs, scale)]));
      // Inputs that differ by stat (the opposing starter's matching rate).
      const statFz = (stat) => (sport !== 'mlb' ? fz : { ...fz,
        ...(factorNames.includes('opp_starter') ? { opp_starter: factorInputs('opp_starter', sport, { ...inputs, stat }, scale) } : {}),
        ...(factorNames.includes('umpire') ? { umpire: factorInputs('umpire', sport, { ...inputs, stat }, scale) } : {}) });
      for (const stat of stats) {
        if (!usableRow(sport, stat, row)) continue;
        const prior = hist.list.filter((r) => usableRow(sport, stat, r));
        if (prior.length < MIN_GAMES) continue;
        const recent = prior.slice(-60).reverse();
        const fc = forecastMean({ sport, stat, history: recent, home: row.home, opponent: row.opponent, group: positionGroup(sport, row.position || recent[0].position), context });
        if (fc.status !== 'ok' || !fc.regular_role) continue;
        const last10 = recent.slice(0, 10).map((r) => valueOf(r, stat));
        const avg10 = mean(last10), line = Math.floor(avg10) + 0.5;
        const real = realLines.get(row.game_id + '|' + row.player_id + '|' + stat);
        records[stat].push({
          date, game_id: row.game_id, team: row.team, player_id: row.player_id, mu: fc.raw_mean, x: valueOf(row, stat), line, avg10,
          early: earlySeason(sport, stat, recent, row.season),
          avgAll: mean(prior.map((r) => valueOf(r, stat))), hits10: last10.filter((v) => v > line).length, n10: last10.length,
          absent: absent?.get(row.team) || 0, fz: statFz(stat),
          ...(real ? { real: real.threshold, real_source: real.source, last10 } : {}),
        });
      }
    }
    addDay(state, dayRows);
    if (sport === 'nba') addNBATeamGames(teamState, teamDays.get(date) || []);
    for (const row of dayRows) {
      const h = histories.get(row.player_id) || { list: [] };
      h.list.push(row);
      if (h.list.length > 120) h.list.shift();
      histories.set(row.player_id, h);
      if (sport === 'nfl') {
        const k = row.team + '|' + row.game_id;
        let v = teamGameVolume.get(k);
        if (!v) {
          v = { targets: 0, carries: 0 }; teamGameVolume.set(k, v);
          const list = teamGameList.get(row.team) || []; list.push(row.game_id); teamGameList.set(row.team, list);
        }
        v.targets += row.stats?.targets || 0; v.carries += row.stats?.carries || 0;
      }
    }
  }
  const evaluation = {}, spread = {}, correction = {}, calibration = {}, absence = {}, factors = {}, zScores = [], promoTables = {}, playerWidth = {};
  const zOf = (r) => Math.min(r.absent || 0, 120) / ABSENCE.teamMinutes;
  for (const stat of stats) {
    const recs = records[stat], dist = MODEL_SPECS[sport][stat].dist;
    // What later forecasts use: fitted on every scored game.
    correction[stat] = fitCorrection(recs.map((r) => [r.mu, r.x]));
    const dates = [...new Set(recs.map((r) => r.date))].sort();
    const enough = dates.length >= 4;
    // The check: fit on the earlier days only, score the later days.
    const split = enough ? dates[Math.floor(dates.length * TRAIN_SHARE)] : null;
    const train = enough ? recs.filter((r) => r.date < split) : [], test = enough ? recs.filter((r) => r.date >= split) : [];
    const cTrain = fitCorrection(train.map((r) => [r.mu, r.x]));
    const muBase = (r) => corrected(cTrain, r.mu);
    const ys = test.map((r) => (r.x > r.line ? 1 : 0));
    // Teammates out (NBA): fitted on the earlier days, kept only when it
    // beats no adjustment on the later days on both scores.
    let muOf = muBase, absenceCheck = null, beta = 0;
    if (sport === 'nba' && enough) {
      const bTrain = fitAbsence(train, muBase);
      const adj = (r) => muBase(r) * (1 + bTrain * zOf(r));
      const s0 = fitSpread(train.map((r) => [muBase(r), r.x])), s1 = fitSpread(train.map((r) => [adj(r), r.x]));
      const p0 = test.map((r) => 1 - cdfAt(dist, muBase(r), s0, Math.floor(r.line)));
      const p1 = test.map((r) => 1 - cdfAt(dist, adj(r), s1, Math.floor(r.line)));
      const without = { brier: round(brier(p0, ys)), log_loss: round(logLoss(p0, ys)) }, withIt = { brier: round(brier(p1, ys)), log_loss: round(logLoss(p1, ys)) };
      const used = bTrain > 0 && withIt.brier < without.brier && withIt.log_loss < without.log_loss;
      if (used) { muOf = adj; beta = fitAbsence(recs, (r) => corrected(correction[stat], r.mu)); }
      absenceCheck = { applied: used, beta, beta_check: bTrain, games_with_absences: round(test.filter((r) => r.absent > 0).length / Math.max(1, test.length), 3), without, with: withIt,
        why: used ? 'raised the forecast when regulars were out and beat no adjustment on the holdout' : bTrain > 0 ? 'did not beat no adjustment on the holdout; not used' : 'no lift measured; not used' };
    }
    absence[stat] = { beta };
    // Game factors, one at a time on top of what is kept so far. Each is
    // fitted on the earlier dates among the games that have its input and
    // scored on the later ones. In the main check below a kept factor moves
    // the training days and the games on or after its own split, never a
    // scored game that helped fit it.
    let fullMu = (r) => corrected(correction[stat], r.mu) * (1 + beta * zOf(r));
    const factorChecks = {};
    factors[stat] = {};
    for (const name of factorNames) {
      if (!factorFor(sport, name, stat)) continue;
      const fzOf = (r) => r.fz?.[name] || null;
      const has = recs.filter(fzOf);
      const fDates = [...new Set(has.map((r) => r.date))].sort();
      const fSplit = fDates.length >= 4 ? fDates[Math.floor(fDates.length * TRAIN_SHARE)] : null;
      const fTrain = fSplit ? has.filter((r) => r.date < fSplit) : [], fTest = fSplit ? has.filter((r) => r.date >= fSplit) : [];
      // `research.serve`: research names treated as served for this run (the
      // research script's real-line check), never by the data job.
      const served = ((GAME_FACTORS[sport] || []).includes(name) && !dropped(name)) || Boolean(research?.serve?.includes(name));
      if (served) factors[stat][name] = name === 'game_lines' ? { betas: null, avg_team_total: scale.avg_team_total }
        : name === 'opp_starter' ? { betas: null, league_per_bf: scale.league_per_bf || null }
        : name === 'platoon' ? { betas: null, rhp_share: scale.rhp_share ?? null }
        : name === 'umpire' ? { betas: null, league_ump: scale.league_ump || null, umps: scale.umps || null } : { betas: null };
      if (fTrain.length < FACTOR_MIN || fTest.length < FACTOR_MIN) {
        factorChecks[name] = { applied: false, games: has.length, why: `fewer than ${FACTOR_MIN} games with this input on each side of the check yet` };
        continue;
      }
      const bTrain = fitFactor(fTrain, muOf, fzOf);
      if (!bTrain) { factorChecks[name] = { applied: false, games: has.length, why: 'no lift measured; not used' }; continue; }
      const adj = (r) => muOf(r) * factorMult(bTrain, fzOf(r));
      const s0 = fitSpread(fTrain.map((r) => [muOf(r), r.x])), s1 = fitSpread(fTrain.map((r) => [adj(r), r.x]));
      const yT = fTest.map((r) => (r.x > r.line ? 1 : 0));
      const p0 = fTest.map((r) => 1 - cdfAt(dist, muOf(r), s0, Math.floor(r.line)));
      const p1 = fTest.map((r) => 1 - cdfAt(dist, adj(r), s1, Math.floor(r.line)));
      const without = { brier: round(brier(p0, yT)), log_loss: round(logLoss(p0, yT)) }, withIt = { brier: round(brier(p1, yT)), log_loss: round(logLoss(p1, yT)) };
      // How sure the gain is: the Brier gain per game and its standard
      // error, with games on one date counted together (they share news).
      // A factor is kept only when it beats leaving it out on both scores
      // AND its gain is larger than that standard error (not noise).
      const byDay = new Map();
      fTest.forEach((r, i) => byDay.set(r.date, (byDay.get(r.date) || 0) + (p0[i] - yT[i]) ** 2 - (p1[i] - yT[i]) ** 2));
      const gain = { brier: round(mean(fTest.map((_, i) => (p0[i] - yT[i]) ** 2 - (p1[i] - yT[i]) ** 2)), 5),
        se: round(Math.sqrt([...byDay.values()].reduce((a, v) => a + v * v, 0)) / fTest.length, 5) };
      const beats = brier(p1, yT) < brier(p0, yT) && logLoss(p1, yT) < logLoss(p0, yT); // unrounded
      const used = beats && gain.brier > gain.se;
      let betas = null;
      if (used) betas = fitFactor(has, fullMu, fzOf) || bTrain;
      // A research-only factor is reported, never folded into the served model.
      if (used && served) {
        const prior = muOf, priorFull = fullMu, kept = betas;
        muOf = (r) => ((r.date < (split || '') || r.date >= fSplit) && fzOf(r) ? prior(r) * factorMult(bTrain, fzOf(r)) : prior(r));
        fullMu = (r) => priorFull(r) * factorMult(kept, fzOf(r));
        factors[stat][name].betas = kept;
      }
      factorChecks[name] = { applied: used && served, ...(served ? {} : { research_only: true, would_apply: used }), betas: betas || null, betas_check: bTrain,
        games: has.length, train: fTrain.length, test: fTest.length, split_date: fSplit, without, with: withIt, gain,
        why: used ? 'beat leaving it out on the later games by more than the noise' + (served ? '' : ' (research only, not served)')
          : beats ? 'gain on the later games was within the noise; not used' : 'did not beat leaving it out on the later games; not used' };
    }
    spread[stat] = fitSpread(recs.map((r) => [fullMu(r), r.x]));
    // Promo tables: real lines cleared lower down, and how often players
    // forecast alike recorded none (with the model curve's own chance of 0).
    {
      const clearance = clearanceTable(realPairs[stat]);
      const zero = zeroTable(recs.map((r) => { const m = fullMu(r); return [m, r.x, m > 0 ? cdfAt(dist, m, spread[stat], 0) : null]; }));
      if (clearance || zero) promoTables[stat] = { ...(clearance ? { clearance } : {}), ...(zero ? { zero } : {}) };
    }
    // Where each result fell on its forecast's curve, as a normal score
    // (the middle of its step, so whole-number stats are not pushed to an
    // edge). These measure the same-game links.
    const score = (m, s, r) => invNorm((cdfAt(dist, m, s, r.x - 1) + cdfAt(dist, m, s, r.x)) / 2);
    const out = recs.map((r) => ({ stat, game_id: r.game_id, team: r.team, player_id: r.player_id, z: score(fullMu(r), spread[stat], r) }));
    zScores.push(...out);
    if (!enough) { calibration[stat] = { a: 0, b: 1 }; evaluation[stat] = { status: 'experimental', reason: 'not enough past games to check yet', forecasts: recs.length, test: null }; continue; }
    const sModel = fitSpread(train.map((r) => [muOf(r), r.x])), sAvg = fitSpread(train.map((r) => [r.avgAll, r.x]));
    const pRaw = test.map((r) => 1 - cdfAt(dist, muOf(r), sModel, Math.floor(r.line)));
    // The recalibration: fitted on the whole holdout, checked cross-fitted on
    // its two halves (by date) so each scored game is predicted by a fit that
    // never saw it, and used only when that check beats the raw chances on
    // both Brier score and log loss.
    const fitted = fitCalibration(pRaw, ys);
    const testDates = [...new Set(test.map((r) => r.date))];
    const mid = testDates[Math.floor(testDates.length / 2)];
    const half = test.map((r) => r.date < mid);
    const fitOn = (inFirst) => fitCalibration(pRaw.filter((_, i) => half[i] === inFirst), ys.filter((_, i) => half[i] === inFirst));
    const calFirst = fitOn(true), calSecond = fitOn(false);
    const pCross = pRaw.map((p, i) => calibrate(half[i] ? calSecond : calFirst, p));
    const cross = { brier: round(brier(pCross, ys)), log_loss: round(logLoss(pCross, ys)), ece: reliability(pCross, ys).ece };
    const raw = { brier: round(brier(pRaw, ys)), log_loss: round(logLoss(pRaw, ys)), ece: reliability(pRaw, ys).ece };
    const changes = !(fitted.a === 0 && fitted.b === 1);
    // Compared unrounded: a 4-decimal tie must not decide it (2026-11-11).
    const applied = changes && calFirst.n >= 200 && calSecond.n >= 200
      && brier(pCross, ys) < brier(pRaw, ys) && logLoss(pCross, ys) < logLoss(pRaw, ys);
    calibration[stat] = applied ? { a: fitted.a, b: fitted.b } : { a: 0, b: 1 };
    const pModel = applied ? pCross : pRaw;
    // Early-season forecasts on the holdout: how far the mean ran off.
    const early = test.filter((r) => r.early);
    const earlySeasonCheck = { n: early.length, bias: early.length ? round(mean(early.map((r) => muOf(r) - r.x)), 2) : null };
    const pAvg = test.map((r) => 1 - cdfAt(dist, r.avgAll, sAvg, Math.floor(r.line)));
    const pLast10 = test.map((r) => (r.hits10 + 1) / (r.n10 + 2));
    recs.forEach((r, i) => { if (r.date < split) out[i].zTrain = score(muOf(r), sModel, r); });
    let ti = 0;
    recs.forEach((r, i) => { if (r.date >= split) { out[i].pTest = pModel[ti]; out[i].y = ys[ti]; ti++; } });
    const rel = reliability(pModel, ys);
    const scores = { model: round(brier(pModel, ys)), last10_hit_rate: round(brier(pLast10, ys)), plain_average: round(brier(pAvg, ys)) };
    // Real lines (fix 4): the same held-out forecasts, scored at the line
    // PrizePicks actually posted. Pushes on whole-number lines are left out.
    const realCheck = scoreRealLines({ test, half, muOf, sModel, dist, cal: applied ? [calFirst, calSecond] : null, provided: realProvided(realLines, stat) });
    // How often the shown ranges held (2026-12-11, lib/sports/distribution.mjs):
    // the share of held-out games inside the 50%, 80% (the "80% range" the
    // pages show) and 90% ranges, read off the same curve and recalibration
    // the held-out chances used (each half by the fit that never saw it).
    const rangeCheck = rangeCoverage(test, (r, i) => ({ mu: muOf(r), cal: applied ? (half[i] ? calSecond : calFirst) : null }), sModel, dist);
    // Each player's own width (sports-model-12): checked on the same held-out
    // forecasts, served only for the sides that passed.
    const widthCheck = playerWidthCheck({ recs, split, test, half, muOf, sModel, dist, cal: applied ? [calFirst, calSecond] : null, blocked: playerWidthBlocked?.[stat] || null });
    if (widthCheck.applied) playerWidth[stat] = playerWidthServed(recs, fullMu, spread[stat], dist, widthCheck);
    let validated = test.length >= 300 && scores.model < scores.last10_hit_rate && scores.model < scores.plain_average && rel.ece <= 0.03;
    let reason = validated ? null : test.length < 300 ? 'fewer than 300 holdout games' : rel.ece > 0.03 ? 'chances were off by more than 3 points on average' : 'did not beat both simple baselines';
    if (validated && realCheck.n >= REAL_MIN && !(realCheck.brier.model < realCheck.brier.last10_hit_rate && realCheck.brier.model < realCheck.brier.even)) {
      validated = false; reason = 'did not beat both simple baselines on real PrizePicks lines';
    }
    evaluation[stat] = {
      status: validated ? 'validated' : 'experimental',
      reason,
      forecasts: recs.length,
      split_date: split,
      calibration: { method: 'platt', applied, a: fitted.a, b: fitted.b, fitted_on: fitted.n, cross_fit: cross, raw,
        why: applied ? 'beat the raw chances on the holdout, cross-fitted' : changes ? 'did not beat the raw chances on the holdout, cross-fitted; raw chances kept' : 'too few holdout games to fit' },
      ...(absenceCheck ? { teammates_out: absenceCheck } : {}),
      factors: factorChecks,
      early_season: earlySeasonCheck,
      real_lines: realCheck,
      player_width: widthCheck,
      train: { n: train.length, from: train[0]?.date || null },
      test: {
        n: test.length, to: test[test.length - 1]?.date || null,
        over_rate: round(mean(ys)),
        brier: scores,
        log_loss: { model: round(logLoss(pModel, ys)), last10_hit_rate: round(logLoss(pLast10, ys)), plain_average: round(logLoss(pAvg, ys)) },
        mae: { model: round(mean(test.map((r) => Math.abs(muOf(r) - r.x))), 2), last10_average: round(mean(test.map((r) => Math.abs(r.avg10 - r.x))), 2), plain_average: round(mean(test.map((r) => Math.abs(r.avgAll - r.x))), 2) },
        ece: rel.ece, reliability: rel.bins,
        ...(rangeCheck ? { ranges: rangeCheck } : {}),
      },
    };
  }
  const result = {
    sport, model_version: SPORTS_MODEL_VERSION,
    generated_utc: new Date(now).toISOString(),
    as_of_date: sorted.length ? sorted[sorted.length - 1].date : null,
    line_proxy: 'the player’s last-10 average rounded to a half point; real PrizePicks lines are scored separately as they are stored (real_lines)',
    scored: 'regular-role games only (' + stats.map((st) => MODEL_SPECS[sport][st].roleMin + '+ expected ' + MODEL_SPECS[sport][st].unit).filter((v, i, a) => a.indexOf(v) === i).join('; ') + ')',
    context: contextOf(state, spread, correction, calibration, absence, factors, playerWidth),
    evaluation,
    joint: includeJoint ? fitJoint(zScores) : null,
    // Measured promo-line rates (lib/sports/promo.mjs promoChance).
    promo_tables: { version: PROMO_VERSION, real_lines: Object.fromEntries(stats.map((st) => [st, realPairs[st].length])), ...promoTables },
  };
  if (sport === 'nba' && sorted.length) {
    const nextDate = new Date(Date.parse(result.as_of_date + 'T00:00Z') + 86400000).toISOString().slice(0, 10);
    result.context.nba_team_context = nbaTeamSnapshot(teamState, nextDate);
  }
  // The scored forecasts' normal scores, kept off the stored record (not
  // enumerable): the data job refits the links with the team game numbers
  // beside them (lib/sports/team-model.mjs teamJointRecords).
  if (includeJoint) Object.defineProperty(result, 'joint_records', { value: zScores, enumerable: false });
  return result;
}

