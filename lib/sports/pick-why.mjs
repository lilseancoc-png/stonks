// Why a pick is good or bad to take (2026-12-01, owner ask: "can explain why a
// line is good or not good to take"), for every league. Pure: it reads only
// what the evaluation already holds for the pick (the model's forecast and
// its inputs, the hit history, the books' price, the injury listing, the
// game context) and says, input by input, whether it helps or hurts this
// side, and whether the forecast already counts it. Nothing here moves a
// chance; it explains the ones the evaluation gave.
//
// `needs`: the chance this pick needs to pay back its share of the entry
// (the entry's breakeven per pick, or a parlay pick's own price), or null.
import { ALLOWED_FOR } from './game-context.mjs';
import { tieWords } from './ties.mjs';

const pct = (p) => Math.round(p * 1000) / 10 + '%';
const sgn = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(Math.round(x * 100)) + '%';
const effectOf = (mult, side, band = 0.03) => {
  if (!Number.isFinite(mult) || Math.abs(mult - 1) < band) return 'neutral';
  return (mult > 1) === (side === 'over') ? 'helps' : 'hurts';
};
const upper = (s) => String(s || '').toUpperCase();

function hitRead(h) {
  const decided = (x) => (x ? x.games - (x.pushes || 0) : 0);
  const l10 = h?.last10, all = h?.all;
  if (!l10 || !(decided(l10) > 0)) return null;
  const rate = l10.hits / decided(l10);
  return { rate, text: `Cleared ${l10.hits} of the last ${decided(l10)}${all && decided(all) > decided(l10) ? ` (${all.hits} of ${decided(all)} in stored games)` : ''}.` };
}

export function pickWhy(leg, { book = null, vs = null, availability = null, needs = null } = {}) {
  const reasons = [];
  const add = (factor, effect, read, inForecast = null) => reasons.push({ factor, effect, read, ...(inForecast == null ? {} : { in_forecast: inForecast }) });
  if (leg.kind === 'team') return teamWhy(leg, { book, needs });
  const m = leg.model?.status === 'ok' ? leg.model : null;
  const side = leg.side;
  const chance = typeof leg.probability === 'number' ? leg.probability : m?.probability ?? null;
  const src = typeof leg.probability === 'number' ? leg.probability_source || 'owner' : m ? 'model' : null;

  if (m) {
    const gap = m.mean - leg.threshold;
    add('forecast', (side === 'over') === (gap > 0) ? 'helps' : gap === 0 ? 'neutral' : 'hurts',
      `Forecast ${m.mean} ${leg.stat} (80% range ${m.low}-${m.high}${typeof m.range_tested === 'number' ? `, held ${pct(m.range_tested)} of the time in testing${typeof m.range_expected === 'number' && Math.abs(m.range_expected - 0.8) >= 0.03 ? ` (the curve gave it ${pct(m.range_expected)}: whole-number ends)` : ''}` : ''}) against the ${leg.threshold} line: ${pct(m.probability)} for ${side} (${m.quality}${m.regular_role ? '' : ', smaller role than usual'}). Expected ${m.expected_opportunity} ${m.unit}.`, true);
  } else add('forecast', 'neutral', leg.model?.reason === 'stat' ? 'This stat has no forecast; only the hit history below.' : 'No model forecast for this pick (' + (leg.model?.reason || 'not enough games') + ').');

  const hr = hitRead(leg.history);
  if (hr) add('recent_form', hr.rate >= 0.6 ? 'helps' : hr.rate <= 0.4 ? 'hurts' : 'neutral', hr.text, m ? false : null);

  if (m && Number.isFinite(m.opponent_factor)) {
    const e = effectOf(m.opponent_factor, side);
    add('opponent', e, `${upper(leg.opponent)} ${m.opponent_factor >= 1 ? 'allows' : 'holds'} ${leg.stat} at ${sgn(m.opponent_factor - 1)} against the league for players like him.`, true);
  }
  if (m && Number.isFinite(m.location_factor) && Math.abs(m.location_factor - 1) >= 0.02) {
    const home = String(leg.matchup || '').split('@')[1] === leg.team;
    add('home_away', effectOf(m.location_factor, side, 0.02), `${home ? 'Home' : 'Away'}: ${sgn(m.location_factor - 1)} on ${leg.stat} in the league's ${home ? 'home' : 'road'} games.`, true);
  }
  const gl = m?.game_lines;
  if (gl && Number.isFinite(gl.team_total)) {
    add('game_lines', gl.applied && Number.isFinite(gl.factor) ? effectOf(gl.factor, side, 0.01) : 'neutral',
      `Game lines: ${upper(leg.team)} implied for ${gl.team_total} (total ${gl.total}, ${gl.team_margin > 0 ? 'favored by ' + gl.team_margin : gl.team_margin < 0 ? 'underdog by ' + Math.abs(gl.team_margin) : "pick'em"}). ${gl.applied ? 'In the forecast.' : 'Shown only: for this stat it did not beat leaving it out in testing.'}`, !!gl.applied);
  }
  const lu = m?.lineup;
  if (lu) {
    if (typeof lu.starting === 'boolean') add('lineup', lu.applied ? effectOf(lu.factor, side, 0.01) : (lu.starting ? 'neutral' : side === 'over' ? 'hurts' : 'helps'),
      `${lu.starting ? 'Starts' : 'Comes off the bench'}${lu.from ? ' (posted lineup)' : ''}; started ${lu.usual_start_share == null ? 'an unknown share' : pct(lu.usual_start_share)} of his last 10. ${lu.applied ? `Forecast ×${lu.factor}.` : 'No tested lineup adjustment for this stat yet.'}`, !!lu.applied);
    else if (lu.usual_start_share != null && lu.usual_start_share >= 0.8) add('lineup', 'neutral', `Usually starts (${pct(lu.usual_start_share)} of his last 10); the lineup is not posted, so the forecast assumes his usual role.`, false);
  }
  if (leg.posted_lineup === 'not_in_squad') add('lineup', 'hurts', 'Not in the posted matchday squad: he is not expected to play (the pick would likely void or lose).', false);
  else if (leg.posted_lineup === 'bench' && !lu) add('lineup', side === 'over' ? 'hurts' : 'helps', 'On the bench in the posted lineup: fewer minutes than a start.', false);

  if (m?.rest) add('rest', m.rest.applied ? effectOf(m.rest.factor, side, 0.01) : 'neutral',
    `${m.rest.days} days since the team's last game${m.rest.short_week || m.rest.short_rest ? ' (short turnaround)' : m.rest.bye || m.rest.long_break ? ' (long break)' : ''}. ${m.rest.applied ? `Forecast ×${m.rest.factor}.` : 'Not a tested adjustment for this stat.'}`, !!m.rest.applied);
  else if (Number.isInteger(leg.rest_days) && leg.sport !== 'nba') add('rest', 'neutral', `${leg.rest_days} days since the team's last stored game.`, false);
  if (m?.return_from_absence) add('return', m.return_from_absence.applied ? effectOf(m.return_from_absence.factor, side, 0.01) : 'neutral',
    `First game back after missing ${m.return_from_absence.games_missed} team games. ${m.return_from_absence.applied ? `Forecast ×${m.return_from_absence.factor}.` : 'Shown only.'}`, !!m.return_from_absence.applied);
  if (m?.teammates_out) add('teammates_out', m.teammates_out.applied ? effectOf(m.teammates_out.factor, side, 0.01) : 'neutral',
    `Teammates out: ${(m.teammates_out.players || []).join(', ') || m.teammates_out.minutes + ' regular minutes'}. ${m.teammates_out.applied ? `Forecast ×${m.teammates_out.factor}.` : 'No tested lift for this stat.'}`, !!m.teammates_out.applied);
  if (m?.redistributed) add('teammates_out', side === 'over' ? 'helps' : 'hurts',
    `${(m.redistributed.from || []).join(', ') || 'A teammate'} ruled out: about ${[m.redistributed.carries > 0 ? m.redistributed.carries + ' carries' : '', m.redistributed.targets > 0 ? m.redistributed.targets + ' targets' : ''].filter(Boolean).join(' and ')} added to his usual role. In the forecast.`, true);
  if (m?.starts_only) add('starts_only', 'neutral', `Projected only from his ${m.starts_only.games} games with ${m.starts_only.attempts} or more passes, because he is listed as the starter.`, true);
  if (m?.vacated) add('vacated', m.vacated.applied ? effectOf(m.vacated.factor, side, 0.01) : 'neutral',
    `Regulars out hold ${pct(m.vacated.targets_share)} of targets and ${pct(m.vacated.carries_share)} of carries. ${m.vacated.applied ? `Forecast ×${m.vacated.factor}.` : 'Shown only.'}`, !!m.vacated.applied);

  // NFL advanced inputs (sports-model-9): the depth chart, the air-yards
  // share trend and the quarterback's EPA per dropback.
  const dc = m?.depth_chart;
  if (dc && typeof dc.starter === 'boolean') add('depth_chart', dc.applied ? effectOf(dc.factor, side, 0.01) : 'neutral',
    `${dc.starter ? 'Listed as a starter' : 'Not listed as a starter'} on this week's depth chart; listed as one before ${dc.usual_start_share == null ? 'an unknown share' : pct(dc.usual_start_share)} of his last 4 games. ${dc.applied ? `Forecast ×${dc.factor}.` : 'Not a tested adjustment for this stat.'}`, !!dc.applied);
  const ai = m?.advanced_inputs || {};
  if (ai.air_trend) add('air_trend', ai.air_trend.applied ? effectOf(ai.air_trend.factor, side, 0.01) : 'neutral',
    `Air-yards share ${ai.air_trend.z >= 0 ? 'up' : 'down'} ${pct(Math.abs(ai.air_trend.z))} in his last 3 games against the 7 before. ${ai.air_trend.applied ? `Forecast ×${ai.air_trend.factor}.` : 'Shown only.'}`, !!ai.air_trend.applied);
  if (ai.qb_epa) add('qb_epa', ai.qb_epa.applied ? effectOf(ai.qb_epa.factor, side, 0.01) : 'neutral',
    `${ai.qb_epa.z >= 0 ? '+' : ''}${ai.qb_epa.z} EPA per dropback over his last 6 games. ${ai.qb_epa.applied ? `Forecast ×${ai.qb_epa.factor}.` : 'Shown only.'}`, !!ai.qb_epa.applied);

  // NBA shot inputs (sports-model-10): shots per minute, and points per
  // shot / three-point percentage against his long-run rate.
  const si = m?.shot_inputs || {};
  if (si.shot_trend) add('shot_trend', si.shot_trend.applied ? effectOf(si.shot_trend.factor, side, 0.01) : 'neutral',
    `Shots per minute ${si.shot_trend.z >= 0 ? 'up' : 'down'} ${pct(Math.abs(si.shot_trend.z))} in his last 5 games against the 35 before. ${si.shot_trend.applied ? `Forecast ×${si.shot_trend.factor}.` : 'Shown only.'}`, !!si.shot_trend.applied);
  for (const [name, what] of [['ts_regress', 'Points per shot'], ['three_pct_regress', 'Three-point percentage']]) {
    const f = si[name];
    if (f) add(name, f.applied ? effectOf(f.factor, side, 0.01) : 'neutral',
      `${what} over his last 40 games is ${pct(Math.abs(f.z))} ${f.z >= 0 ? 'below' : 'above'} his long-run rate (shrunk toward the league's), so it may move back ${f.z >= 0 ? 'up' : 'down'}. ${f.applied ? `Forecast ×${f.factor}.` : 'Shown only.'}`, !!f.applied);
  }

  // MLB game context: the opposing starter, the park, the weather, the spot.
  const mc = m?.mlb_context || {}, mi = leg.mlb_inputs || {};
  if (leg.sport === 'mlb') {
    const os = mc.opp_starter;
    const hitterStat = Object.prototype.hasOwnProperty.call(ALLOWED_FOR, leg.stat);
    if (os) add('opposing_starter', os.applied ? effectOf(os.factor, side, 0.01) : effectOf(1 + (os.z?.[0] || 0) * 0.3, side, 0.02),
      `Opposing starter ${os.name || 'listed'}: allows ${sgn(os.z?.[0] || 0)} against the league on what this stat needs over his last ${os.starts} starts. ${os.applied ? `Forecast ×${os.factor}.` : 'Not a tested adjustment for this stat yet.'}`, !!os.applied);
    else if (hitterStat && mi.opp_starter) add('opposing_starter', 'neutral', `Opposing starter ${mi.opp_starter_name || mi.opp_starter_id} (${mi.opp_starter.starts} stored starts): the model has no read on starters for this stat yet.`, false);
    else if (hitterStat && (mi.opp_starter_id || mi.opp_starter_name)) add('opposing_starter', 'neutral', `Opposing starter ${mi.opp_starter_name || mi.opp_starter_id}: too few stored starts to read.`, false);
    else if (hitterStat) add('opposing_starter', 'neutral', 'No probable starter posted yet for the other team.', false);
    const pk = mc.park;
    // Unfitted, the park's run level only reads for hitter counts and what a
    // pitcher allows; strikeouts, outs and walks are left neutral.
    if (pk) add('park', pk.applied ? effectOf(pk.factor, side, 0.01) : /strikeouts|outs|walks/.test(leg.stat) ? 'neutral' : effectOf(pk.park_factor, side, 0.04), `${pk.venue || 'This park'} plays at ${sgn((pk.park_factor || 1) - 1)} runs against these teams elsewhere. ${pk.applied ? `Forecast ×${pk.factor}.` : 'Shown only.'}`, !!pk.applied);
    const w = mc.weather || (mi.weather ? { ...mi.weather } : null);
    if (w) add('weather', mc.weather?.applied ? effectOf(mc.weather.factor, side, 0.01) : 'neutral',
      w.dome ? 'Roof closed or a dome: no weather effect.' : `${w.temp_f != null ? w.temp_f + '°F' : ''}${w.condition ? ', ' + w.condition.toLowerCase() : ''}${w.wind_mph ? `, wind ${w.wind_mph} mph ${w.wind === 'out' ? 'blowing out' : w.wind === 'in' ? 'blowing in' : 'across'}` : ''}. ${mc.weather?.applied ? `Forecast ×${mc.weather.factor}.` : 'Shown only.'}`, !!mc.weather?.applied);
    const spot = mi.batting_spot;
    if (spot === 0) add('batting_order', 'hurts', 'Not in the posted batting order: he may not start (a pinch-hit at most).', false);
    else if (Number.isInteger(spot)) add('batting_order', mc.batting_order?.applied ? effectOf(mc.batting_order.factor, side, 0.01) : spot <= 3 ? (side === 'over' ? 'helps' : 'hurts') : spot >= 7 ? (side === 'over' ? 'hurts' : 'helps') : 'neutral',
      `Bats ${spot}${spot === 1 ? 'st' : spot === 2 ? 'nd' : spot === 3 ? 'rd' : 'th'}: ${spot <= 3 ? 'more plate appearances than most' : spot >= 7 ? 'fewer plate appearances' : 'a middle-order share of plate appearances'}. ${mc.batting_order?.applied ? `Forecast ×${mc.batting_order.factor}.` : 'Shown only.'}`, !!mc.batting_order?.applied);
    // Platoon (sports-model-11): his batting side against the starter's hand.
    const pl = mc.platoon, hand = (h) => (h === 'L' ? 'left' : h === 'R' ? 'right' : h === 'S' ? 'both sides' : null);
    if (pl && pl.bats && pl.vs) add('platoon', pl.applied ? effectOf(pl.factor, side, 0.01) : 'neutral',
      pl.bats === 'S' ? `Switch hitter: he takes the platoon edge against any starter. ${pl.applied ? `Forecast ×${pl.factor}.` : 'Shown only.'}`
        : `Bats ${hand(pl.bats)} against a ${hand(pl.vs)}-handed starter: ${pl.bats !== pl.vs ? 'the platoon edge is his' : 'the platoon edge is the pitcher\'s'}. ${pl.applied ? `Forecast ×${pl.factor}.` : 'Shown only.'}`, !!pl.applied);
    // Plate umpire (sports-model-11): his strikeout / walk rates, shrunk.
    const um = mc.umpire;
    if (um && um.id) add('umpire', um.applied ? effectOf(um.factor, side, 0.01) : 'neutral',
      `Plate umpire ${um.name || um.id}${Number.isInteger(um.games) ? ` (${um.games} stored games)` : ''}: ${Array.isArray(um.z) && um.z[0] ? `calls ${sgn(Math.exp(um.z[0]) - 1)} on this stat's rate against the league, shrunk toward the league` : 'about the league rate on this stat'}. ${um.applied ? `Forecast ×${um.factor}.` : 'Shown only.'}`, !!um.applied);
  }

  if (book && book.chance != null) {
    const gap = m ? book.chance - m.probability : null;
    add('books', needs != null ? (book.chance >= needs ? 'helps' : 'hurts') : book.chance >= 0.5 ? 'helps' : 'hurts',
      `The sportsbooks' no-vig price says ${pct(book.chance)}${book.state === 'anchored' ? ' (moved from their nearest line)' : ''}${gap != null ? `; the model says ${pct(m.probability)}${vs?.disagrees ? ', a gap big enough to check the news' : ''}` : ''}.`);
  }
  const av = availability;
  if (av && av.state === 'ok' && av.status && av.status !== 'not listed') add('availability', av.out ? 'hurts' : 'neutral', `Injury report: ${av.status}${av.detail ? ' (' + String(av.detail).slice(0, 100) + ')' : ''}.`);
  else if (av && av.none) add('availability', 'neutral', 'No free injury report for this league: check the lineup before the game.');
  // His own width (sports-model-12): only when it moved this line's chance.
  const pw = m?.player_width;
  if (pw && typeof pw.over === 'number' && typeof pw.league_over === 'number' && pw.here !== 1) {
    const d = (side === 'under' ? -1 : 1) * (pw.over - pw.league_over);
    add('player_width', d > 0.005 ? 'helps' : d < -0.005 ? 'hurts' : 'neutral',
      `His results have swung ${pw.factor > 1 ? 'wider' : 'tighter'} than most around our forecasts (×${pw.factor} the league's spread over his last ${pw.games ?? 60} games), and this line is far from his forecast: ${pct(side === 'under' ? 1 - pw.over : pw.over)} for ${side} instead of ${pct(side === 'under' ? 1 - pw.league_over : pw.league_over)} at the league's spread.`, true);
  }
  if (m?.real_lines_check?.trailing) add('trust', 'hurts', m.real_lines_check.source === 'prop_record'
    ? `On ${m.real_lines_check.n} graded picks this stat's model chances scored worse than a coin flip, so the model's chance is not shown; lean on the books.`
    : `At real PrizePicks lines this stat's model chances have scored no better than a coin flip (${m.real_lines_check.n} lines); lean on the books.`);
  if (m?.tested && Math.abs(m.tested.said - m.tested.hit) >= 0.05) add('trust', m.tested.hit > m.tested.said ? 'helps' : 'hurts', `Past model calls near ${pct(m.tested.said)} hit ${pct(m.tested.hit)} (${m.tested.games} games).`);

  const helps = reasons.filter((r) => r.effect === 'helps').length, hurts = reasons.filter((r) => r.effect === 'hurts').length;
  const redFlag = reasons.some((r) => (r.factor === 'lineup' || r.factor === 'batting_order') && r.effect === 'hurts' && /not in the posted/i.test(r.read)) || (av && av.out);
  let lean, summary;
  if (chance == null) { lean = 'unknown'; summary = 'No chance for this pick yet, so only the inputs below can be read.'; }
  else {
    const bar = needs != null ? needs : 0.5;
    lean = redFlag ? 'avoid' : chance >= bar + 0.03 && helps >= hurts ? 'good' : chance >= bar ? 'thin' : 'bad';
    summary = (lean === 'avoid' ? 'Avoid for now: ' + (av?.out ? 'he is listed out.' : 'he is not in the posted lineup.') + ' '
      : '') + `${src === 'model' ? 'Model' : src === 'book' ? 'Books' : src === 'measured' ? 'Measured rate' : 'Your chance'} ${pct(chance)} for ${side} ${leg.threshold}` +
      (needs != null ? ` against ${pct(needs)} needed per pick` : '') + '. ' +
      (lean === 'good' ? 'Good to take at this payout.' : lean === 'thin' ? 'Only just clears what it needs: little room for error.' : lean === 'bad' ? (needs != null ? 'Below what it needs: a losing pick at this payout.' : 'Leans the other way.') : '') +
      ` ${helps} input${helps === 1 ? '' : 's'} help this side, ${hurts} hurt.`;
  }
  return { lean, summary: summary.trim(), helps, hurts, reasons };
}

function teamWhy(leg, { book, needs }) {
  const reasons = [];
  const m = leg.model?.status === 'ok' ? leg.model : null;
  const chance = typeof leg.probability === 'number' ? leg.probability : m?.probability ?? null;
  if (m) reasons.push({ factor: 'team_model', effect: chance != null && chance >= (needs ?? 0.5) ? 'helps' : 'hurts', read: `Team game model: ${pct(m.probability)} (${m.quality || 'experimental'}).` });
  const h = leg.history?.last10;
  if (h && h.games) reasons.push({ factor: 'recent_form', effect: h.hits / Math.max(1, h.games - (h.pushes || 0)) >= 0.6 ? 'helps' : h.hits / Math.max(1, h.games - (h.pushes || 0)) <= 0.4 ? 'hurts' : 'neutral', read: `This bet would have won ${h.hits} of the team's last ${h.games} games${h.pushes ? `, with ${tieWords(h.pushes)}` : ''}.` });
  if (book?.chance != null) reasons.push({ factor: 'books', effect: book.chance >= (needs ?? 0.5) ? 'helps' : 'hurts', read: `The market's no-vig price says ${pct(book.chance)}.` });
  const helps = reasons.filter((r) => r.effect === 'helps').length, hurts = reasons.filter((r) => r.effect === 'hurts').length;
  const bar = needs ?? 0.5;
  const lean = chance == null ? 'unknown' : chance >= bar + 0.03 ? 'good' : chance >= bar ? 'thin' : 'bad';
  return { lean, summary: chance == null ? 'No chance for this bet yet.' : `${pct(chance)} for ${leg.label || leg.market}${needs != null ? ` against ${pct(needs)} needed` : ''}.`, helps, hurts, reasons };
}
