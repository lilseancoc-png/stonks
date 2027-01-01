// Why a line is on the All picks page (2026-12-31, Owner ask: "we can expand
// or click to see an explanation as to why it's recommended").
//
// Each reason is [dir, text]: '+' speaks for the pick, '-' against it, '' is
// worth knowing and counts for neither. Written by the hourly props scan from
// stored records, in plain words: no AI call, no new request. The price itself
// (what it pays against the chance) is explained by the page from `fair` and
// `need`, so it always matches the place shown. A reason never moves a pick,
// a percent or a tag.
import { MODEL_SPECS, overChanceAt, realLinesCheck } from './models.mjs';
import { statValue } from './schema.mjs';
import { staleLineOf } from './stale-line.mjs';

export const WHY = Object.freeze({
  games: 10, minGames: 5,         // recent form: the last 10 with this team, at least 5
  formFor: 0.6, formAgainst: 0.4, // 6 of 10 speaks for a side, 4 of 10 against it
  kalshiGap: 0.02,                // Kalshi's traders this far past what the price needs
  moved: 0.02,                    // the sportsbooks' win chance moved this much
  same: 0.015,                    // our team model this close to the sportsbooks says the same
  max: 6,
});
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const pct = (x) => Math.round(x * 100) + '%';
const r1 = (v) => Math.round(v * 10) / 10;
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);
const gamesOf = (sport, n) => (sport === 'soccer' ? 'match' + (n === 1 ? '' : 'es') : 'game' + (n === 1 ? '' : 's'));

// The player's last games with this team, newest first, before this one.
export function recentGames(rows, { playerId, team = null, date }) {
  const mine = (rows || []).filter((r) => r && r.player_id === playerId && r.played && r.date < date).sort((a, b) => b.date.localeCompare(a.date));
  const now = team || mine[0]?.team, moved = mine.findIndex((r) => r.team !== now);
  return moved < 0 ? mine : mine.slice(0, moved);
}

export function formReason({ sport, rows, stat, side, line }) {
  const values = (rows || []).map((r) => statValue(r, stat)).filter(isNum).slice(0, WHY.games);
  const ties = values.filter((v) => v === line).length, n = values.length - ties;
  if (n < WHY.minGames) return null;
  const hits = values.filter((v) => (side === 'over' ? v > line : v < line)).length, rate = hits / n;
  const avg = r1(values.reduce((a, b) => a + b, 0) / values.length);
  return [rate >= WHY.formFor ? '+' : rate <= WHY.formAgainst ? '-' : '',
    `${side === 'over' ? 'Went over' : 'Stayed under'} ${line} in ${hits} of the last ${n} ${gamesOf(sport, n)}${ties ? ` (${ties} tie${ties === 1 ? '' : 's'} left out)` : ''}, averaging ${avg}.`];
}

// Too few games for a form line: say so, so a line never stands without a word
// about the player (a new signing, a player just back). Ties left too little:
// nothing is said.
export function fewGames({ sport, rows, stat }) {
  const n = (rows || []).filter((r) => isNum(statValue(r, stat))).length;
  if (n >= WHY.minGames) return null;
  return ['', n ? `We have only ${n} stored ${gamesOf(sport, n)} with this team, too few to judge recent form.` : `We have no stored ${gamesOf(sport, 2)} with this team, so there is no recent form to judge.`];
}

// A line with nothing else on record says that too: none opens without a word.
export const ONLY_PRICE = Object.freeze(['', 'We have nothing else on record for or against it, so the price is all there is to go on.']);

// `known`: every stored season was read, so a short list is the player's own.
// `s`: the line's stored series; `need`: what the price named first must win.
export function playerWhy({ sport, s, stat, side, line, model = null, playerId = null, rows = [], known = false, need = null, injury = null, weather = null, now = Date.now() }) {
  const out = [], form = formReason({ sport, rows, stat, side, line }) || (known ? fewGames({ sport, rows, stat }) : null);
  if (form) out.push(form);
  const mean = lastOf(s?.md)?.[1];
  if (isNum(mean) && MODEL_SPECS[sport]?.[stat]) {
    const over = overChanceAt(model, sport, stat, mean, line, playerId), chance = isNum(over) ? (side === 'over' ? over : 1 - over) : null;
    if (realLinesCheck(model?.evaluation?.[stat])) out.push(['', `Our model expects ${mean}. We do not count it here: on this stat it has done no better than a coin flip.`]);
    else if (chance != null) out.push([isNum(need) && chance >= need ? '+' : chance < 0.5 ? '-' : '', `Our model expects ${mean}, which makes this a ${pct(chance)} chance.`]);
  }
  const k = lastOf(s?.xb?.kalshi);
  if (k && k[1] === line && isNum(k[4])) {
    const c = side === 'over' ? k[4] : 1 - k[4];
    out.push([isNum(need) && c >= need + WHY.kalshiGap ? '+' : isNum(need) && c <= need - WHY.kalshiGap ? '-' : '', `Traders on Kalshi put it at ${pct(c)}.`]);
  }
  const st = lastOf(s?.pp)?.[1] === line ? staleLineOf(s, now) : null;
  if (st?.state === 'stale') out.push([st.favors === side ? '+' : '-', `The sportsbooks have moved toward the ${st.favors} since PrizePicks set its line.`]);
  if (injury) out.push(['-', `Listed as ${String(injury).toLowerCase()} on the injury report. Check the lineup before you bet.`]);
  if (weather) out.push(['', `Weather: ${weather}.`]);
  return out.slice(0, WHY.max);
}

// Wins in the team's last games, draws counted apart.
export function teamForm(all, team, { sport, before }) {
  const done = (all || []).filter((g) => g && g.status === 'final' && (g.home_team === team || g.away_team === team) && isNum(g.home_score) && isNum(g.away_score) && Date.parse(g.start_utc) < before)
    .sort((a, b) => b.start_utc.localeCompare(a.start_utc)).slice(0, WHY.games);
  if (done.length < WHY.minGames) return null;
  const margin = (g) => (g.home_team === team ? g.home_score - g.away_score : g.away_score - g.home_score);
  return { games: done.length, wins: done.filter((g) => margin(g) > 0).length, draws: done.filter((g) => margin(g) === 0).length, sport };
}

// `m`: the Best bets moneyline; `steps`: the game's stored line history
// ([time, total, margin, home win chance, draw chance]).
export function moneylineWhy({ sport, m, game, team, name, otherName, fair = null, all = [], steps = [], weather = null }) {
  const out = [], draw = team === 'draw', before = Date.parse(game.start_utc);
  if (m?.model && isNum(m.model.model)) {
    // Higher or lower, never the sportsbooks' own percent: the chance on the
    // line belongs to the place shown, and another place's can differ a little.
    const c = pct(m.model.model), gap = isNum(fair) ? m.model.model - fair : null, vs = gap == null ? '' : Math.abs(gap) < WHY.same ? ', about the same as the sportsbooks' : `, ${gap > 0 ? 'higher' : 'lower'} than the sportsbooks`;
    out.push(m.model.lean ? ['+', `Our team model gives ${draw ? 'the draw' : 'them'} ${c}${vs}.`]
      : ['', `Our team model gives ${draw ? 'the draw' : 'them'} ${c}${vs}. We do not count it here: ${m.model.validated && m.model.beats_market ? 'the two are too close to matter' : 'it has not beaten the sportsbooks’ own prices on past games'}.`]);
  }
  const winAt = (p) => (!p || !isNum(p[3]) ? null : draw ? (isNum(p[4]) ? p[4] : null) : team === game.home_team ? p[3] : 1 - p[3] - (isNum(p[4]) ? p[4] : 0));
  const seen = (steps || []).map(winAt).filter(isNum), first = seen[0], last = seen[seen.length - 1];
  if (seen.length > 1 && Math.abs(last - first) >= WHY.moved) out.push([last > first ? '+' : '-', `The sportsbooks moved ${last > first ? 'toward' : 'away from'} ${draw ? 'the draw' : 'them'}: ${last > first ? 'up' : 'down'} ${Math.round(Math.abs(last - first) * 100)} points since we first saw the game.`]);
  if (!draw) {
    const a = teamForm(all, team, { sport, before }), b = teamForm(all, team === game.home_team ? game.away_team : game.home_team, { sport, before });
    const said = (x) => `${x.wins} of their last ${x.games}${x.draws ? ` (${x.draws} drawn)` : ''}`;
    if (a) out.push(['', `${name || 'They'} won ${said(a)} ${gamesOf(sport, a.games)}.${b ? ` ${otherName || 'The other team'} won ${said(b)}.` : ''}`]);
  }
  if (weather) out.push(['', `Weather: ${weather}.`]);
  return out.slice(0, WHY.max);
}
