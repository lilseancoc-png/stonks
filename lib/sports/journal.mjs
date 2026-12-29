// Pick Builder service: check a 1-6 pick entry against stored games and
// player history, price it with the entered payout (lib/sports/payout.mjs),
// save it as a paper entry, and settle saved entries from final stats.
// Saved entries and captured lines are append-only records in R2:
//   journal/entries.json      { events: [entry | settle | withdraw] }
//   markets/observations.json { observations: [...] }
// A leg's chance is always chosen by the owner: typed in, or copied on
// purpose from the history hit rate, the stat model (lib/sports/models.mjs),
// the books or a promo line's measured rate (lib/sports/promo.mjs). Nothing
// here fills one in. Every evaluation carries `parlay_check`
// (lib/sports/parlay-check.mjs).
import { createHash, randomBytes } from 'node:crypto';
import { SPORTS, SIDES, OPERATORS, statIds, statValue, validId, marketSeriesKey, SPORTS_SCHEMA_VERSION } from './schema.mjs';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { unpackRows } from './rows.mjs';
import { seasonFor, localDate } from './time.mjs';
import { forecastStat, gameEnvironment, gamesMissed, positionGroup, startingOf, teamFinalDates, teamRestDays, LINEUP_SPORTS } from './models.mjs';
import { mlbInputs, opposingStarter, soccerRole, withLiveContext } from './game-context.mjs';
import { currentTeam, teamAbsence } from './props.mjs';
import { archivedGameLine } from './line-archive.mjs';
import { availabilityFor } from './book-price.mjs';
import { FORMATS, MIN_LEGS, MAX_LEGS, payoutProblems, sameGameGroups, legResult, settleFromLegs, outcomeOf, perPickBreakeven, wilsonRange, evCheck } from './payout.mjs';
import { evaluateOutcomes } from './entry-price.mjs';
import { legKind, cleanTeamLeg, teamLegLabel, teamBetOf, teamLegResult, latentOf, parsePrice, fairOdds, neverBothWin } from './bets.mjs';
import { forecastGame, priceTeamBet, restDaysFor, teamModelSummary } from './team-model.mjs';
import { cleanPromo, promoChance, promoLineProblem, promoReturn, PROMO_LINES } from './promo.mjs';
import { parlayCheck } from './parlay-check.mjs';
import { liveDepthFlag } from './nfl-advanced.mjs';
import { sleeperOn } from './sleeper.mjs';
import { payoutRecord, appendPayoutLog } from './payout-log.mjs';

export const JOURNAL_LIMIT = 5000;
export const OBSERVATION_LIMIT = 20000;
// When the live record fills, its oldest items move to an archive record
// (2026-12-04) instead of the save failing; readers put the archive first.
// A tenth of the limit moves at once so the next saves do not each move one.
export const JOURNAL_ARCHIVE_LIMIT = 60000;
export const OBSERVATION_ARCHIVE_LIMIT = 200000;
export const ARCHIVE_MOVE_SHARE = 0.1;
// 'book': the sportsbooks' no-vig chance, copied on purpose (the MCP's
// use_book_chances); like the others it is the owner's choice. 'measured'
// (2026-11-20): a promo line's measured rate (lib/sports/promo.mjs).
export const PROB_SOURCES = Object.freeze(['owner', 'history', 'model', 'book', 'measured']);
// Player-pick offers: the normal line, an NBA Goblin, and the two promo
// lines (a Taco / Flash Sale discount, a 0.5 Guarantee), any sport.
// Goblin (a lower line) and Demon (a higher line) are PrizePicks line types,
// More only, in every sport (lib/sports/line-types.mjs).
const OFFER_TYPES = Object.freeze(['standard', 'goblin', 'demon', ...PROMO_LINES]);
const ENTRY_ID_RE = /^pe_[a-f0-9]{18}$/;
const round2 = (x) => Math.round(x * 100) / 100;

// Saved entries carry this tag, not the Discord id, so the record shows which
// owner saved an entry without storing who they are.
export function ownerTag(sub) {
  return createHash('sha256').update('sports-owner:' + String(sub || '')).digest('hex').slice(0, 12);
}

// A request the owner can fix. `expose` lets the route return the message.
function fail(status, message) { throw Object.assign(new Error(message), { status, expose: true }); }

// Older stored seasons the hit history reads at most (NFL keeps six:
// three for the model, three for history only).
const HISTORY_SEASONS_MAX = 6;

// History hit counts for one line: how often the player cleared it. Context
// only, never a forecast: last 5 / 10 / 20 / 50 / every stored game. `range` is
// the Wilson 95% range of the hit rate over the decided games (pushes left
// out): 7 of 10 reads as anywhere from about 40% to 89%.
export function hitHistory(rows, stat, side, threshold) {
  const played = rows.filter((r) => r.played && statValue(r, stat) != null).sort((a, b) => b.date.localeCompare(a.date));
  const count = (list) => {
    const res = list.map((r) => legResult(statValue(r, stat), side, threshold));
    const hits = res.filter((x) => x === 'win').length, pushes = res.filter((x) => x === 'push').length;
    return { hits, pushes, games: list.length, range: wilsonRange(hits, list.length - pushes) };
  };
  return { last5: count(played.slice(0, 5)), last10: count(played.slice(0, 10)), last20: count(played.slice(0, 20)), last50: count(played.slice(0, 50)), all: count(played) };
}

// A typed price for one pick (parlays): American, decimal or cents, stored
// as the decimal multiplier.
function cleanPrice(raw, at) {
  if (raw == null || raw === '') return null;
  const p = parsePrice(raw);
  if (!p) fail(400, at + 'the odds must look like −110, +150, 1.91 or 62¢');
  return p.decimal;
}

function cleanChance(raw, at) {
  let probability = null, probability_source = null;
  if (raw.probability != null && raw.probability !== '') {
    probability = Math.round(Number(raw.probability) * 10000) / 10000;
    if (!(probability > 0 && probability < 1)) fail(400, at + 'the chance must be between 0% and 100%');
    probability_source = PROB_SOURCES.includes(raw.probability_source) ? raw.probability_source : 'owner';
  }
  return { probability, probability_source };
}

// A game bet (lib/sports/bets.mjs): who wins, the spread, win by X or more,
// the game total or a team total.
function cleanTeamPick(raw, at) {
  const sport = raw.sport, game_id = String(raw.game_id || '').toLowerCase();
  if (!SPORTS.includes(sport)) fail(400, at + 'sport must be one of ' + SPORTS.join(', '));
  if (!validId(game_id)) fail(400, at + 'the game is required');
  const t = cleanTeamLeg(raw);
  if (t.error) fail(400, at + t.error);
  return { kind: 'team', sport, game_id, market: t.market, team: t.team, side: t.side, line: t.line, ...cleanChance(raw, at), price: cleanPrice(raw.price, at) };
}

function cleanLeg(raw, i) {
  const at = 'Pick ' + (i + 1) + ': ';
  if (!raw || typeof raw !== 'object') fail(400, at + 'must be an object');
  if (raw.kind === 'team') return cleanTeamPick(raw, at);
  if (raw.kind != null && raw.kind !== 'player') fail(400, at + 'kind must be player or team');
  const sport = raw.sport, stat = raw.stat, side = raw.side;
  const player_id = String(raw.player_id || '').toLowerCase(), game_id = String(raw.game_id || '').toLowerCase();
  const threshold = Number(raw.threshold);
  if (!SPORTS.includes(sport)) fail(400, at + 'sport must be one of ' + SPORTS.join(', '));
  if (!validId(player_id) || !validId(game_id)) fail(400, at + 'player and game are required');
  if (!statIds(sport).includes(stat)) fail(400, at + 'that stat is not available');
  if (!SIDES.includes(side)) fail(400, at + 'choose over or under');
  if (!(raw.threshold !== '' && raw.threshold != null && Number.isFinite(threshold) && threshold >= 0 && threshold <= 1000 && Math.round(threshold * 2) === threshold * 2)) fail(400, at + 'the line must be a whole or half number');
  // NBA and soccer: whether the player starts this game, when the owner knows
  // it (the model's lineup input); left out when unknown.
  const starting = LINEUP_SPORTS.includes(sport) ? startingOf(raw.starting) : null;
  const offer = raw.offer_type == null || raw.offer_type === '' ? null : raw.offer_type;
  if (offer != null && !OFFER_TYPES.includes(offer)) fail(400, at + 'invalid offer type');
  if ((offer === 'goblin' || offer === 'demon') && side !== 'over') fail(400, at + (offer === 'goblin' ? 'Goblin' : 'Demon') + ' offers require More');
  // A promo line keeps the normal line beside it (what the line was before
  // the discount), so the entry can be priced both ways.
  const normal_line = PROMO_LINES.includes(offer) && raw.normal_line != null && raw.normal_line !== '' ? Number(raw.normal_line) : null;
  const promoErr = PROMO_LINES.includes(offer) ? promoLineProblem(offer, side, threshold, normal_line) : null;
  if (promoErr) fail(400, at + promoErr);
  return { kind: 'player', sport, player_id, game_id, stat, side, threshold, ...(offer ? { offer_type: offer } : {}), ...(normal_line != null ? { normal_line } : {}), ...(starting == null ? {} : { starting }), ...cleanChance(raw, at), price: cleanPrice(raw.price, at) };
}

// Two picks that cannot sit in one entry: the same pick twice, or two that
// can never both win (over 30.5 and under 25.5 points; LAL and BOS to win).
// Over / under the same number at different lines is a range and is allowed.
function clashOf(a, b) {
  if (a.sport !== b.sport || a.game_id !== b.game_id || legKind(a) !== legKind(b)) return null;
  if (legKind(a) === 'player') {
    if (a.player_id !== b.player_id || a.stat !== b.stat) return null;
    if (a.side === b.side) return a.threshold === b.threshold ? 'The same pick is in the entry twice' : 'The same player and stat on the same side twice; keep one line';
    const over = a.side === 'over' ? a : b, under = a.side === 'over' ? b : a;
    // Counts land on integers; the weighted NBA fantasy score lands on
    // tenths. Look for a possible winning value strictly between the lines.
    const scale = a.stat === 'fantasy' ? 10 : 1;
    return Math.floor(over.threshold * scale) + 1 > Math.ceil(under.threshold * scale) - 1 ? 'Over and under on the same player and stat cancel out' : null;
  }
  if (a.market === b.market && a.team === b.team && a.side === b.side && a.line === b.line) return 'The same pick is in the entry twice';
  if (a.market === 'moneyline' && b.market === 'moneyline') return 'Both teams to win cancel out';
  if (neverBothWin(a, b)) return teamLegLabel(a) + ' and ' + teamLegLabel(b) + ' can never both win';
  return null;
}

// The picks are always checked strictly. The payout part is strict only when
// saving: a draft without a payout yet still gets its history and warnings.
function cleanEntry(body, { strict }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Send the entry as JSON');
  const legs = Array.isArray(body.legs) ? body.legs.map(cleanLeg) : fail(400, 'legs must be a list');
  if (legs.length < MIN_LEGS || legs.length > MAX_LEGS) fail(400, 'An entry has 1 to 6 picks');
  for (let i = 0; i < legs.length; i++) for (let j = i + 1; j < legs.length; j++) { const c = clashOf(legs[i], legs[j]); if (c) fail(400, c); }
  const problems = [];
  const operator = OPERATORS.includes(body.operator) ? body.operator : (problems.push('Choose the app: PrizePicks, Underdog, Betr, a sportsbook, Kalshi, Polymarket or other'), null);
  const format = FORMATS.includes(body.format) ? body.format : (problems.push('Choose power, flex or parlay'), 'power');
  const stake = Number(body.stake);
  if (!(stake >= 0.01 && stake <= 100000)) problems.push('The paper stake must be at least $0.01 and at most $100,000');
  const payouts = {};
  if (body.payouts && typeof body.payouts === 'object' && !Array.isArray(body.payouts)) {
    for (const [k, v] of Object.entries(body.payouts)) if (v !== '' && v != null) payouts[k] = Number(v);
  }
  // A parlay: each pick's odds multiplied when every pick has them, else the
  // one price typed for the whole parlay (payouts[n], decimal).
  let prices = null;
  if (format === 'parlay') {
    if (legs.every((l) => l.price > 1)) {
      prices = legs.map((l) => l.price);
      for (const k of Object.keys(payouts)) delete payouts[k];
      payouts[legs.length] = Math.round(prices.reduce((a, b) => a * b, 1) * 10000) / 10000;
    } else if (payouts[legs.length] != null && !(payouts[legs.length] > 1)) problems.push('the parlay odds must pay more than the stake');
  } else legs.forEach((l) => { l.price = null; });
  problems.push(...payoutProblems(format, legs.length, payouts));
  // An entry promo (profit boost, protected play): checked like the payout.
  const { promo, problems: promoProblems } = cleanPromo(body.promo);
  problems.push(...promoProblems);
  if (strict && problems.length) fail(400, problems[0]);
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  return { legs, operator, format, stake: stake > 0 ? round2(stake) : null, payouts, prices, promo, note, problems };
}

// The model's read of one leg, kept small because saved entries carry it.
function legModel(model, leg, before, team, opponent, home, season, absence = null, env = null, missed = null, restDays = null, mlb = null, liveStarting = null, depth = null) {
  const starting = typeof leg.starting === 'boolean' ? leg.starting : typeof liveStarting === 'boolean' ? liveStarting : null;
  if (!opponent || !team) return { status: 'not_calculated', reason: 'team' };
  const history = before.slice().sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
  // Moved teams since the last stored game: the role there is not measured.
  if (history[0] && history[0].team !== team) return { status: 'not_calculated', reason: 'team_changed' };
  const fc = forecastStat({ sport: leg.sport, stat: leg.stat, history, home, opponent, group: positionGroup(leg.sport, history[0]?.position), model, side: leg.side, threshold: leg.threshold, season, absent: absence?.minutes || 0, env, starting,
    missed, vacated: absence?.vacated || null, restDays, mlb, depth, redistributed: absence?.redistributed?.[leg.player_id] || null });
  if (fc.status !== 'ok') return { status: fc.status, reason: fc.reason || null };
  const { status, quality, regular_role, model_version, as_of_date, mean, low, high, expected_opportunity, unit, probability, push, sensitivity, games, tested, early_season, teammates_out, game_lines, lineup, real_lines_check, team_context, return_from_absence, vacated, rest, mlb_context, opponent_factor, location_factor, depth_chart, advanced_inputs, player_width, chance_hidden, redistributed, starts_only } = fc;
  return { status, quality, regular_role, model_version, as_of_date, mean, low, high, expected_opportunity, unit, probability, push, sensitivity, games, tested: tested || null, early_season: early_season || null,
    real_lines_check: real_lines_check || null, opponent_factor, location_factor,
    ...(mlb_context ? { mlb_context } : {}),
    ...(team_context ? { team_context } : {}),
    ...(return_from_absence ? { return_from_absence } : {}),
    ...(rest ? { rest } : {}),
    ...(depth_chart ? { depth_chart } : {}),
    ...(advanced_inputs ? { advanced_inputs } : {}),
    ...(player_width ? { player_width } : {}),
    // Why no chance is shown, work handed on by a ruled-out teammate and a
    // quarterback read from his starts only (2026-12-29).
    ...(chance_hidden ? { chance_hidden: { n: chance_hidden.n, note: chance_hidden.note } } : {}),
    ...(redistributed ? { redistributed } : {}),
    ...(starts_only ? { starts_only } : {}),
    ...(vacated ? { vacated: { ...vacated, players: (absence?.players || []).map((p) => p.name) } } : {}),
    teammates_out: teammates_out ? { ...teammates_out, players: absence.players.map((p) => p.name) } : null,
    game_lines: game_lines ? { total: game_lines.total, team_total: game_lines.team_total, team_margin: game_lines.team_margin, applied: !!game_lines.applied, factor: game_lines.factor ?? 1 } : null,
    lineup: lineup ? { starting: lineup.starting, usual_start_share: lineup.usual_start_share, factor: lineup.factor, applied: !!lineup.applied,
      ...(typeof leg.starting !== 'boolean' && typeof liveStarting === 'boolean' ? { from: 'posted lineup' } : {}) } : null };
}

// Fill each leg from stored records: the game (teams, start), the player
// (name, team), history hit counts and the model's chance. A leg that cannot
// be matched is an error.
// `injuries`: { nba, nfl: { state, reports } } from the live ESPN feed, when
// the caller has it (the site and the MCP); each leg then shows the player's
// listing and NBA forecasts count regular teammates listed out. Without it
// the forecast assumes everyone usual plays.
// A team pick's own numbers before its game: this season's finals for the
// team (or both teams, for a game total) as values against the pick's line,
// newest first, and the hit counts in the player picks' shape.
function teamPickHistory(leg, game, allGames) {
  const finals = allGames.filter((g) => g.status === 'final' && Number.isInteger(g.home_score) && Number.isInteger(g.away_score) && g.season === game.season && g.local_date < game.local_date && g.game_id !== game.game_id)
    .sort((a, b) => b.start_utc.localeCompare(a.start_utc));
  const teams = leg.market === 'total' || leg.team === 'draw' ? [game.home_team, game.away_team] : [leg.team];
  const rows = [];
  for (const g of finals) {
    const t = teams.find((x) => x === g.home_team || x === g.away_team);
    if (!t) continue;
    const home = g.home_team === t, opp = home ? g.away_team : g.home_team;
    const margin = home ? g.home_score - g.away_score : g.away_score - g.home_score;
    const value = leg.market === 'total' ? g.home_score + g.away_score : leg.market === 'team_total' ? (home ? g.home_score : g.away_score) : margin;
    rows.push({ date: g.local_date, opponent: opp, home, value, result: teamLegResult(leg.team === 'draw' ? leg : { ...leg, team: t }, g) });
  }
  const count = (list) => {
    const hits = list.filter((r) => r.result === 'win').length, pushes = list.filter((r) => r.result === 'push').length;
    return { hits, pushes, games: list.length, range: wilsonRange(hits, list.length - pushes) };
  };
  // The line each value is read against, for the small chart.
  const chart = leg.market === 'moneyline' ? { side: 'over', threshold: 0 } : leg.market === 'spread' ? { side: 'over', threshold: -leg.line }
    : leg.market === 'win_by' ? { side: leg.side, threshold: leg.line - 0.5 } : { side: leg.side, threshold: leg.line };
  return { history: { last5: count(rows.slice(0, 5)), last10: count(rows.slice(0, 10)), last20: count(rows.slice(0, 20)), last50: count(rows.slice(0, 50)), all: count(rows) }, recent: rows.slice(0, 10).map(({ result, ...r }) => r), chart };
}

async function findGame(load, leg, nowMs) {
  const current = seasonFor(leg.sport, localDate(nowMs, 'America/New_York'));
  for (const s of [current, current - 1, current + 1]) {
    const rec = await load('games', { sport: leg.sport, season: s });
    const game = (rec?.games || []).find((g) => g.game_id === leg.game_id) || null;
    if (game) return { game, season: s, games: rec.games };
  }
  return { game: null, season: null, games: [] };
}

// A game bet: the stored game, the team game model's chance (win, push and
// lose, the books' no-vig chance where it is the market's own line) and the
// team's results this season against the same line.
async function enrichTeamLeg(load, leg, nowMs) {
  let { game, games } = await findGame(load, leg, nowMs);
  if (!game) fail(400, 'A pick refers to a game that is not stored');
  if (leg.market !== 'total' && leg.team !== 'draw' && leg.team !== game.home_team && leg.team !== game.away_team) fail(400, teamLegLabel(leg) + ': that team is not in this game');
  if (!game.lines && leg.sport !== 'nfl') {
    const lines = archivedGameLine(await load('lines', { sport: leg.sport, date: game.local_date }).catch(() => null), game.game_id);
    if (lines) game = { ...game, lines };
  }
  const model = await load('team-model', { sport: leg.sport }).catch(() => null);
  let read;
  if (!model || model.status !== 'ok') read = { status: 'not_calculated', reason: 'no_model' };
  else if (game.status !== 'scheduled') read = { status: 'not_calculated', reason: 'started' };
  else {
    const fc = forecastGame(model, game, { rest: restDaysFor(games, game) });
    const r = fc ? priceTeamBet(fc, game, teamBetOf(leg)) : null;
    if (!r || r.error) read = { status: 'not_calculated', reason: fc ? 'bet' : 'team' };
    else {
      const check = teamModelSummary(model)?.markets?.[leg.market] || null;
      read = {
        status: 'ok', kind: 'team', model_version: model.version, fitted_utc: model.fitted_utc, mode: fc.mode, early: fc.early,
        // probability: the chance the pick WINS (a push is its own chance).
        probability: r.win, push: r.push, loss: r.lose, chance_no_push: r.chance, fair_american: r.fair_american,
        book_chance: r.book_chance ?? null, gap: r.gap ?? null,
        quality: check?.status === 'validated' ? 'validated' : 'experimental', check: check ? { status: check.status, n: check.n, ece: check.ece } : null,
        expected: fc.expected, market: fc.market, win: fc.win,
      };
    }
  }
  const pre = teamPickHistory(leg, game, games);
  const team = leg.team;
  return {
    ...leg, label: teamLegLabel(leg),
    team, opponent: team && team !== 'draw' ? (team === game.home_team ? game.away_team : game.home_team) : null,
    game_start_utc: game.start_utc, game_status: game.status,
    matchup: game.away_team + '@' + game.home_team, home_team: game.home_team, away_team: game.away_team,
    team_in_game: true,
    history: pre.history, recent: pre.recent, chart: pre.chart,
    model: read,
    push: read.status === 'ok' ? read.push : 0,
    latent: latentOf(leg, game),
    ...(game.lines && Number.isFinite(game.lines.total) ? { game_lines: { total: game.lines.total, home_margin: game.lines.home_margin } } : {}),
  };
}

// `gameContext`: { mlb, soccer } live context (lib/sports/game-context.mjs
// liveGameContext) laid over the stored games: MLB probable starters, batting
// orders and weather; soccer posted lineups.
async function enrichLegs(load, legs, nowMs, injuries = null, gameContext = null) {
  const out = [];
  for (const leg of legs) {
    if (legKind(leg) === 'team') { out.push(await enrichTeamLeg(load, leg, nowMs)); continue; }
    const current = seasonFor(leg.sport, localDate(nowMs, 'America/New_York'));
    let game = null, season = null;
    for (const s of [current, current - 1, current + 1]) {
      const rec = await load('games', { sport: leg.sport, season: s });
      game = (rec?.games || []).find((g) => g.game_id === leg.game_id) || null;
      if (game) { season = s; break; }
    }
    if (!game) fail(400, 'A pick refers to a game that is not stored');
    game = withLiveContext(game, gameContext?.[leg.sport]);
    const playersRec = await load('players', { sport: leg.sport });
    const player = (playersRec?.players || []).find((p) => p.player_id === leg.player_id);
    if (!player) fail(400, 'A pick refers to a player that is not stored');
    const rows = [], all = [];
    // NBA: teammates out by minutes; NFL (2026-11-20): regulars' targets and
    // carries out (the model's vacated input).
    const report = injuries?.[leg.sport]?.state === 'ok' ? injuries[leg.sport] : null;
    for (const s of [season - 1, season]) {
      const rec = await load('player-games', { sport: leg.sport, season: s });
      if (report) { const every = unpackRows(rec); all.push(...every); rows.push(...every.filter((r) => r.player_id === leg.player_id)); }
      else rows.push(...unpackRows(rec, { playerId: leg.player_id }));
    }
    const before = rows.filter((r) => r.date < game.local_date);
    // The older seasons the job keeps (model and history-only), for the hit
    // history only (the model reads `before`), so the 50-game and
    // all-stored counts reach as far back as the store does.
    const older = [];
    for (let s = season - 2; s >= season - 1 - HISTORY_SEASONS_MAX; s--) {
      const rec = await Promise.resolve().then(() => load('player-games', { sport: leg.sport, season: s })).catch(() => null);
      if (!rec) break;
      older.push(...unpackRows(rec, { playerId: leg.player_id }));
    }
    const historyRows = older.length ? before.concat(older) : before;
    const last = before.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
    // An upcoming game: the player's team now (NFL roster file, NBA latest
    // box score); a past game: the team of his last game before it.
    const team = (game.status === 'scheduled' ? currentTeam(player, last ? [last] : [], leg.sport) : null) || last?.team || player.team || null;
    // Spread and total: stored (NFL) or the props scan's archive (NBA).
    if (!game.lines && leg.sport !== 'nfl') {
      const lines = archivedGameLine(await load('lines', { sport: leg.sport, date: game.local_date }).catch(() => null), game.game_id);
      if (lines) game = { ...game, lines };
    }
    const opponent = team === game.home_team ? game.away_team : team === game.away_team ? game.home_team : null;
    const model = await load('model', { sport: leg.sport }).catch(() => null);
    const absence = report && opponent ? teamAbsence({ sport: leg.sport, team, date: game.local_date, reports: report.reports || [], players: playersRec?.players || [], rows: all, exclude: leg.player_id }) : null;
    // Return from absence: his team's finished games since his last game.
    const seasonGames = (await Promise.all([season - 1, season].map((s) => load('games', { sport: leg.sport, season: s }).catch(() => null)))).flatMap((r) => r?.games || []);
    const finalDates = teamFinalDates(seasonGames, team);
    const history = before.slice().sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
    // MLB: the opposing probable starter's starts, the park, the weather and
    // the batting spot. Soccer: the posted lineup, when it is out.
    let mlb = null;
    if (leg.sport === 'mlb' && team) {
      const oppId = opposingStarter(game, team);
      const pitcherRows = [];
      if (oppId) for (const s of [season - 1, season]) pitcherRows.push(...unpackRows(await load('player-games', { sport: 'mlb', season: s }).catch(() => null), { playerId: oppId }));
      mlb = mlbInputs({ game, team, playerId: leg.player_id, games: seasonGames, pitcherRows, players: playersRec?.players || [] });
    }
    const liveRole = leg.sport === 'soccer' && team ? soccerRole(game.lineups, team, game, leg.player_id) : null;
    const read = legModel(model, leg, before, team, opponent, team === game.home_team, season, absence, gameEnvironment(game, team), gamesMissed(history, team, game.local_date, finalDates), teamRestDays(finalDates, game.local_date),
      mlb, typeof liveRole === 'boolean' ? liveRole : null, leg.sport === 'nfl' ? liveDepthFlag(player, game.local_date, sleeperOn() ? await load('sleeper', { sport: 'nfl' }).catch(() => null) : null) : null);
    // A promo line's measured rate (discount: real lines cleared that much
    // lower; guarantee: players forecast alike who recorded at least one).
    const promoLine = PROMO_LINES.includes(leg.offer_type)
      ? promoChance({ tables: model?.promo_tables, stat: leg.stat, offer: leg.offer_type, threshold: leg.threshold, normalLine: leg.normal_line ?? null, forecastMean: read.status === 'ok' ? read.mean : null })
      : null;
    // "from model" / "measured" only when the chance is that number.
    const same = (x) => typeof x === 'number' && Math.abs(x - leg.probability) < 0.00005;
    const source = (leg.probability_source === 'model' && !(read.status === 'ok' && same(read.probability))) || (leg.probability_source === 'measured' && !same(promoLine?.chance)) ? 'owner' : leg.probability_source;
    out.push({
      ...leg,
      probability_source: source,
      player_name: player.name, team, opponent,
      game_start_utc: game.start_utc, game_status: game.status,
      matchup: game.away_team + '@' + game.home_team,
      team_in_game: opponent != null,
      history: hitHistory(historyRows, leg.stat, leg.side, leg.threshold),
      // The last ten played values before this game, newest first, for the
      // Pick Builder's small chart. Not saved with the entry.
      recent: before.filter((r) => r.played && statValue(r, leg.stat) != null).sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id))
        .slice(0, 10).map((r) => ({ date: r.date, opponent: r.opponent, home: r.home, value: statValue(r, leg.stat) })),
      model: read,
      ...(promoLine ? { promo_line: promoLine } : {}),
      // The player's listing on the ESPN report the caller read (and, NFL,
      // the stored official report and roster status). Not saved.
      ...(injuries?.[leg.sport] ? { availability: availabilityFor(player, team, injuries[leg.sport], leg.sport,
        leg.sport === 'nfl' ? { record: await load('injuries', { sport: 'nfl' }).catch(() => null), week: game.week ?? null } : null) } : {}),
      ...(game.lines && gameEnvironment(game, team) ? { game_lines: gameEnvironment(game, team) } : {}),
      // Game context for the "why" read (not saved): MLB inputs, the
      // soccer posted-lineup role ('out' = not in the matchday squad), rest.
      ...(mlb ? { mlb_inputs: mlb } : {}),
      ...(liveRole != null ? { posted_lineup: liveRole === 'out' ? 'not_in_squad' : liveRole ? 'starting' : 'bench' } : {}),
      rest_days: teamRestDays(finalDates, game.local_date),
      // The chance a whole-number line lands exactly (the model's), for
      // parlays, where a push drops the pick. Not saved.
      push: read.status === 'ok' && read.push > 0 ? read.push : 0,
    });
    out[out.length - 1].latent = latentOf(out[out.length - 1], game);
  }
  return out;
}

const breakevenOf = (format, payouts, n) => (format !== 'flex' && payouts[n] > 0 ? Math.round(1e6 / payouts[n]) / 1e6 : null);
const perPickOf = (entry, n) => (entry.problems.length ? null : perPickBreakeven(entry.format, entry.payouts, n));

// Every pick has a chance: price the whole entry (lib/sports/entry-price.mjs).
// Same-game picks use the measured links when every pair has one, else the
// entry is left unpriced with the reason and what holds under any link.
async function priceEntry(load, entry, legs, groups) {
  const joints = {}, asOf = {}, versions = {};
  for (const sport of new Set(groups.map((g) => legs[g.legs[0]].sport))) {
    const model = await load('model', { sport }).catch(() => null);
    joints[sport] = model?.joint || null;
    asOf[sport] = model?.as_of_date || null;
    versions[sport] = model?.model_version || null;
  }
  return evaluateOutcomes({ legs, groups, joints, asOf, versions, stake: entry.stake, format: entry.format, payouts: entry.payouts, prices: entry.prices, promo: entry.promo || null });
}

// The same entry with every promo line moved back to its normal line, at the
// measured rate for a normal line of that size (the clearance table's own
// at-the-line rate), and no entry promo: what the promo lines added. Null
// when no promo line has a normal line and a measured rate.
async function normalLinesValue(load, entry, legs, groups) {
  const moved = [];
  const back = legs.map((l, i) => {
    const at = l.promo_line?.at_normal_line;
    if (!PROMO_LINES.includes(l.offer_type) || !(l.normal_line > l.threshold) || at == null) return l;
    moved.push({ pick: i + 1, line: l.normal_line, chance: at });
    return { ...l, threshold: l.normal_line, probability: at, push: 0 };
  });
  if (!moved.length) return null;
  const value = await priceEntry(load, { ...entry, promo: null }, back, groups);
  return typeof value.expected_roi === 'number' ? { expected_roi: value.expected_roi, chance_all_hit: value.joint_probability ?? null, picks: moved } : null;
}

// The same entry with every pick at one source's chance: `chances[i]` per
// pick, null when any pick has none there. Pushes stay the forecast's, no
// larger than the new chance leaves room for.
async function altValue(load, entry, legs, groups, chances) {
  if (!Array.isArray(chances) || chances.length !== legs.length || chances.some((p) => !(p > 0 && p < 1))) return null;
  const moved = legs.map((l, i) => {
    const p = Math.round(chances[i] * 10000) / 10000;
    return { ...l, probability: p, push: Math.min(l.model?.push ?? l.push ?? 0, Math.round((1 - p) * 10000) / 10000) };
  });
  const value = await priceEntry(load, entry, moved, groups);
  return typeof value.expected_roi === 'number' ? value : null;
}

// The parlay check for an evaluated entry (lib/sports/parlay-check.mjs),
// with the same entry repriced at the books' and at the model's chances.
// `book`: the books' no-vig chance per pick, or null (the MCP reads it; the
// page has none).
async function checkParlay({ load, entry, legs, groups, evaluation, book = null }) {
  const priced = typeof evaluation.expected_roi === 'number';
  const bookChances = Array.isArray(book) && book.length === legs.length ? book.map((p) => (p > 0 && p < 1 ? p : null)) : null;
  const alt = !priced ? {} : {
    book: bookChances ? await altValue(load, entry, legs, groups, bookChances) : null,
    model: await altValue(load, entry, legs, groups, legs.map((l) => (l.model?.status === 'ok' ? l.model.probability : null))),
  };
  return parlayCheck({ evaluation, legs, format: entry.format, payouts: entry.payouts, prices: entry.prices, stake: entry.stake,
    promo: entry.promo, book: bookChances, alt, promoLines: evaluation.at_normal_lines || null });
}

// The multiplier this entry needs (2026-12-01, owner ask: "when I don't show
// any multiplier, work out the breakeven multiplier I would need"): the
// chance every pick hits, priced the way the entry is (same-game picks with
// their measured links), and
//   breakeven_multiplier   1 ÷ that chance: below it the entry loses money
//                          on average, at it the entry only breaks even.
//   worth_it_multiplier    the margin of safety: 1.10 ÷ the cautious chance,
//                          where each pick takes the lowest of its chances
//                          (the books', the model's, the model at its
//                          tested hit rate; 3 points off when it has only one
//                          source) and same-game links their low end. At or
//                          above it the entry still makes about 10% if the
//                          chances run a little high.
// Chances per pick: the owner's, else the books' no-vig price, else a promo
// line's measured rate, else the model's. Never invented: a pick with none
// leaves the block `needs_chances`. Payout-free, so it also answers before
// any payout is typed; when one is, `offered` says where it sits.
export const SAFETY_EDGE = 0.10;
export const SINGLE_SOURCE_HAIRCUT = 0.03;
const x2 = (m) => (Number.isFinite(m) && m > 0 ? Math.round(m * 100) / 100 : null);
const p1 = (p) => (Math.round(p * 1000) / 10).toFixed(1) + '%';
export async function breakevenMultiplier({ load, ev, book = null }) {
  const legs = ev?.legs || [];
  const n = legs.length;
  if (!n) return null;
  const bookAt = (i) => (Array.isArray(book) && book[i] > 0 && book[i] < 1 ? book[i] : null);
  const modelAt = (l) => (l.model?.status === 'ok' && l.model.probability > 0 && l.model.probability < 1 ? l.model.probability : null);
  const picks = legs.map((l, i) => {
    const measured = typeof l.promo_line?.chance === 'number' ? l.promo_line.chance : null;
    const [chance, source] = typeof l.probability === 'number' ? [l.probability, l.probability_source || 'owner']
      : bookAt(i) != null ? [bookAt(i), 'book'] : measured != null ? [measured, 'measured'] : modelAt(l) != null ? [modelAt(l), 'model'] : [null, null];
    // The cautious chance: the lowest the sources give, the model also at
    // its tested hit rate; one source alone takes a few points off.
    const t = l.model?.tested, shift = t && t.games >= 30 ? (Number.isFinite(t.shift) ? t.shift : t.hit - t.said) : null;
    const others = [bookAt(i), modelAt(l), modelAt(l) != null && Number.isFinite(shift) ? modelAt(l) + shift : null, measured].filter((x) => x != null && x > 0 && x < 1);
    const distinct = new Set([chance, ...others].filter((x) => x != null).map((x) => Math.round(x * 1000)));
    const low = chance == null ? null : Math.min(chance, ...others);
    const cautious = low == null ? null : Math.max(0.0001, distinct.size > 1 ? low : low - SINGLE_SOURCE_HAIRCUT);
    return { pick: i + 1, label: legKind(l) === 'team' ? l.label : `${l.player_name} ${l.side} ${l.threshold} ${l.stat}`, chance, source, cautious: cautious == null ? null : Math.round(cautious * 10000) / 10000 };
  });
  const missing = picks.filter((p) => p.chance == null).map((p) => p.pick);
  if (missing.length) return { status: 'needs_chances', missing_picks: missing, picks,
    explanation: `No chance for pick${missing.length > 1 ? 's' : ''} ${missing.join(', ')} (no model forecast or book price): give a chance to work out the multiplier.` };
  const groups = ev.same_game || [];
  const entry = { stake: 1, format: 'power', payouts: { [n]: 1 }, prices: null, promo: null };
  const at = (key) => legs.map((l, i) => ({ ...l, probability: picks[i][key], push: Math.min(l.push || 0, Math.round((1 - picks[i][key]) * 10000) / 10000) }));
  const main = await priceEntry(load, entry, at('chance'), groups);
  const careful = await priceEntry(load, entry, at('cautious'), groups);
  const indep = picks.reduce((a, p) => a * p.chance, 1);
  const linked = main.status === 'joint_estimate';
  const unpriced = main.status === 'not_calculated';
  // Same-game picks with no measured link: the "if unrelated" chance, labeled.
  const chance = unpriced ? indep : main.joint_probability;
  const cautiousAll = Math.min(unpriced ? picks.reduce((a, p) => a * p.cautious, 1) : careful.joint_probability, linked && main.range ? main.range.low : 1, chance);
  // A parlay hands back the pushed leg instead of losing it (entry-price.mjs
  // valueOutcomes), so the chance of no loss with a push returns the stake:
  // breakeven M solves chance·M + push = 1 (fixed 2026-12-13: it was 1 ÷
  // chance, a little high whenever a leg can push). Power and flex count a
  // push as a miss, so they keep 1 ÷ chance.
  const parlayPush = ev.format === 'parlay' && !unpriced ? Math.max(0, main.push_chance || 0) : 0;
  const parlayPushCareful = ev.format === 'parlay' && !unpriced ? Math.max(0, careful.push_chance || 0) : 0;
  const need = (ret, c, push) => x2((ret - push) / c);
  const breakeven = need(1, chance, parlayPush), worth = need(1 + SAFETY_EDGE, cautiousAll, parlayPushCareful);
  const offeredRaw = ev.format === 'parlay' && Array.isArray(ev.prices) && ev.prices.every((d) => d > 1) ? ev.prices.reduce((a, b) => a * b, 1) : ev.payouts?.[n] > 0 ? ev.payouts[n] : null;
  const offered = offeredRaw != null ? Math.round(offeredRaw * 1000) / 1000 : null;
  const math = picks.map((p) => p1(p.chance)).join(' × ') + (n > 1 ? ' = ' + p1(indep) + (linked ? ' if the picks were unrelated; priced together with the same-game link it is ' + p1(chance) : unpriced ? ' (treated as unrelated: no measured link for the same-game picks yet)' : '') : '');
  const explanation = `${n === 1 ? 'The pick hits' : n === 2 ? 'Both picks hit' : 'All ' + n + ' picks hit'} about ${p1(chance)} of the time (${math}). ` +
    `Breakeven multiplier: ${parlayPush > 0 ? '(1 − ' + p1(parlayPush) + ' push with no loss, stake back) ÷ ' + (chance).toFixed(4) : '1 ÷ ' + (chance).toFixed(4)} = ${breakeven}x. Below ${breakeven}x this entry loses money on average; at ${breakeven}x it only breaks even, so it is not worth the risk. ` +
    `Margin of safety: ${worth}x or more (the chances can easily be a few points high: at the cautious ${p1(cautiousAll)}, ${picks.map((p) => p1(p.cautious)).join(' × ')}${linked || unpriced ? ' before the link' : ''}, that multiplier still returns about ${Math.round(SAFETY_EDGE * 100)}%).` +
    (offered != null ? ` This entry pays ${offered}x: ${offered >= worth ? 'above the margin-of-safety multiplier.' : offered >= breakeven ? 'above breakeven but under the margin of safety, so a thin edge.' : 'under breakeven, so it loses money on average.'}` : '') +
    (ev.format === 'flex' ? ' Flex pays some money with misses too; these multipliers are for the all-hit payout alone (a power play).' : '') +
    (picks.some((p) => p.source === 'model') ? ' Model chances are estimates; where the books price a pick, theirs is usually the better read.' : '');
  return {
    status: unpriced ? 'if_unrelated' : linked ? 'linked' : 'independent',
    chance_all_hit: Math.round(chance * 10000) / 10000,
    breakeven_multiplier: breakeven,
    worth_it_multiplier: worth,
    cautious_chance_all_hit: Math.round(cautiousAll * 10000) / 10000,
    multiplier_for_return: { plus_10pct: need(1.1, chance, parlayPush), plus_25pct: need(1.25, chance, parlayPush) },
    ...(linked || unpriced ? { if_unrelated: { chance_all_hit: Math.round(indep * 10000) / 10000, breakeven_multiplier: x2(1 / indep) } } : {}),
    ...(linked && main.range ? { link_range: { chance_low: main.range.low, chance_high: main.range.high, breakeven_low: x2(1 / main.range.high), breakeven_high: x2(1 / main.range.low) } } : {}),
    ...(main.push_chance > 0 ? { push_chance: main.push_chance } : {}),
    offered_multiplier: offered,
    verdict: offered == null ? 'no_payout_given' : offered >= worth ? 'worth_it' : offered >= breakeven ? 'thin_edge' : 'below_breakeven',
    picks,
    explanation,
  };
}

// The parlay check again for an evaluateEntry result, once the books'
// chances per pick are known (the MCP reads them after evaluating).
export async function withBookCheck({ load, ev, book }) {
  if (!ev?.evaluation) return ev;
  const entry = { stake: ev.stake, format: ev.format, payouts: ev.payouts, prices: ev.prices, promo: ev.promo || null };
  ev.evaluation.parlay_check = await checkParlay({ load, entry, legs: ev.legs, groups: ev.same_game || [], evaluation: ev.evaluation, book });
  ev.evaluation.breakeven_multiplier = await breakevenMultiplier({ load, ev, book });
  return ev;
}

// The same entry priced at the hit rates the model's past calls near each
// chance actually had: every player pick whose chance is the model's own
// moves by its holdout miss at that chance (`model.tested.shift`, read off
// the reliability curve, models.mjs curveMiss; the pick's own bin needs 30+
// held-out games). Owner, book and history chances, and game bets, stay as
// entered. Null when no chance moves by half a point or more.
async function testedValue(load, entry, legs, groups) {
  const picks = [];
  const moved = legs.map((l, i) => {
    const t = l.model?.tested;
    if (l.probability_source !== 'model' || legKind(l) === 'team' || !t || !(t.games >= 30)) return l;
    // The curve's miss at this exact chance; a saved entry from before
    // 2026-11-13 has only its bin's.
    const shift = Number.isFinite(t.shift) ? t.shift : t.hit - t.said;
    if (!(Math.abs(shift) >= 0.005)) return l;
    const probability = Math.round(Math.min(0.9999, Math.max(0.0001, l.probability + shift)) * 10000) / 10000;
    picks.push({ pick: i + 1, chance: l.probability, tested: probability });
    return { ...l, probability, push: Math.min(l.push || 0, Math.round((1 - probability) * 10000) / 10000) };
  });
  if (!picks.length) return null;
  const value = await priceEntry(load, entry, moved, groups);
  return typeof value.expected_roi === 'number' ? { expected_roi: value.expected_roi, picks } : null;
}

// Each pick's fair odds at the chance used and, with a typed price, its edge
// (expected profit per $1 on that pick alone).
function legOdds(l) {
  const p = l.probability, d = l.price;
  const pushP = l.push || 0;
  return {
    fair: p != null ? fairOdds(p + pushP > 0 && pushP > 0 ? p / (1 - pushP) : p) : null,
    price: d > 1 ? { decimal: d, ...(fairOdds(1 / d) ? { american: fairOdds(1 / d).american, cents: fairOdds(1 / d).cents } : {}) } : null,
    edge: p != null && d > 1 ? Math.round((p * d + pushP - 1) * 10000) / 10000 : null,
  };
}

// Read-only: what the entry looks like and what it is worth. Same-game legs
// are priced only with measured links; a missing payout, chance or link is
// reported, never filled in.
// `book`: per pick, the sportsbooks' no-vig chance (the MCP reads it; the
// page has none) for the parlay check. `alt`: the same entry priced at
// other sources' chances ({ book, model }), from the MCP.
export async function evaluateEntry({ load, body, now = Date.now(), strict = false, injuries = null, book = null, gameContext = null }) {
  const entry = cleanEntry(body, { strict });
  const legs = await enrichLegs(load, entry.legs, now, injuries, gameContext);
  // The owner chooses the win chance. Use the same feasible push mass as
  // the outcome pricer, while retaining the unmodified forecast in model.
  for (const leg of legs) if (leg.probability != null) leg.push = Math.min(leg.push, Math.round((1 - leg.probability) * 10000) / 10000);
  const groups = sameGameGroups(legs);
  const n = legs.length;
  const breakeven = breakevenOf(entry.format, entry.payouts, n), perPick = perPickOf(entry, n);
  let evaluation;
  if (entry.problems.length) evaluation = { status: 'needs_payout', problems: entry.problems, breakeven_probability: breakeven, breakeven_per_pick: null };
  else if (legs.some((l) => l.probability == null)) evaluation = { status: 'needs_probabilities', method: null, breakeven_probability: breakeven, breakeven_per_pick: perPick };
  else evaluation = { ...(await priceEntry(load, entry, legs, groups)), breakeven_probability: breakeven, breakeven_per_pick: perPick };
  legs.forEach((l) => { l.odds = legOdds(l); });
  evaluation.ev_check = evCheck({ evaluation, format: entry.format, stake: entry.stake, legs,
    tested: typeof evaluation.expected_roi === 'number' ? await testedValue(load, entry, legs, groups) : null });
  // Promo lines priced back at their normal lines, and the parlay check
  // (lib/sports/parlay-check.mjs): every pick's needed chance and trust.
  const promoLines = typeof evaluation.expected_roi === 'number' ? await normalLinesValue(load, entry, legs, groups) : null;
  if (promoLines) evaluation.at_normal_lines = promoLines;
  evaluation.parlay_check = await checkParlay({ load, entry, legs, groups, evaluation, book });
  evaluation.breakeven_multiplier = await breakevenMultiplier({ load, ev: { ...entry, legs, same_game: groups }, book });
  const started =legs.filter((l) => Date.parse(l.game_start_utc) <= now).map((l) => l.game_id);
  const { problems, ...rest } = entry;
  const warnings = legs.filter((l) => !l.team_in_game).map((l) => l.player_name + ' is not on either team in this game by the stored logs');
  return {
    ...rest, legs, same_game: groups, evaluation,
    locked: started.length > 0,
    warnings,
  };
}

function journalEvents(rec) { return Array.isArray(rec?.events) ? rec.events : []; }
const JOURNAL_ARCHIVE = { get key() { return sportsKey('journal-archive'); }, limit: JOURNAL_ARCHIVE_LIMIT };

// Every journal event, the archive's first (oldest), then the live record's.
export async function allJournalEvents(load) {
  const [old, live] = await Promise.all([load('journal-archive').catch(() => null), load('journal')]);
  const seen = new Set(), out = [];
  for (const e of [...journalEvents(old), ...journalEvents(live)]) {
    const k = `${e?.type}|${e?.at}|${e?.entry?.entry_id || e?.entry_id || ''}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push(e);
  }
  return out;
}

// Pure: which items stay in the live record and which move to the archive.
export function rollOver(list, items, limit, archiveLen, archiveLimit) {
  if (list.length + items.length <= limit) return { keep: [...list, ...items], move: [] };
  const n = Math.min(list.length, list.length + items.length - limit + Math.ceil(limit * ARCHIVE_MOVE_SHARE));
  if (archiveLen + n > archiveLimit) return null;
  return { keep: [...list.slice(n), ...items], move: list.slice(0, n) };
}

async function appendUnderLease(store, name, key, field, items, limit, archive = null) {
  if (store.backend !== 'r2' || typeof store.withLease !== 'function') fail(503, 'Saving needs the R2 store');
  let leased;
  try {
    leased = await store.withLease(name, async (guard) => {
      const rec = (await readSportsJson(store, key)) || { schema_version: SPORTS_SCHEMA_VERSION, [field]: [] };
      let list = Array.isArray(rec[field]) ? rec[field] : [];
      if (list.length + items.length > limit) {
        if (!archive) fail(507, 'The Sports journal is full; archive older entries first');
        const old = (await readSportsJson(store, archive.key)) || { schema_version: SPORTS_SCHEMA_VERSION, [field]: [] };
        const oldList = Array.isArray(old[field]) ? old[field] : [];
        const split = rollOver(list, items, limit, oldList.length, archive.limit);
        if (!split) fail(507, 'The Sports journal and its archive are full');
        guard();
        // The archive is written first: a failure after it leaves an item in
        // both records (readers keep the first copy), never in neither.
        await writeSportsJson(store, archive.key, { ...old, schema_version: SPORTS_SCHEMA_VERSION, [field]: [...oldList, ...split.move], updated_utc: new Date().toISOString() });
        list = split.keep;
      } else list.push(...items);
      guard();
      await writeSportsJson(store, key, { ...rec, schema_version: SPORTS_SCHEMA_VERSION, [field]: list, updated_utc: new Date().toISOString() });
    });
  } catch (err) {
    if (err?.code === 'LEASE_CONFLICT') fail(409, 'Another save is in progress; try again in a moment');
    if (err?.code === 'LEASE_UNSUPPORTED') fail(503, 'Saving needs the R2 store');
    throw err;
  }
  if (leased?.busy) fail(409, 'Another save is in progress; try again in a moment');
}

// Save a paper entry. Every game must still be ahead (a paper pick saved
// after kickoff is not a pre-game decision). Each leg is also recorded as a
// captured line for the line history.
export async function saveEntry({ store, load, body, now = Date.now(), sub, injuries = null }) {
  const ev = await evaluateEntry({ load, body, now, strict: true, injuries });
  if (ev.locked) fail(409, 'A game in this entry has started; paper picks are saved before the games');
  const nowIso = new Date(now).toISOString();
  const entry = {
    entry_id: 'pe_' + randomBytes(9).toString('hex'),
    created_utc: nowIso, by: ownerTag(sub),
    operator: ev.operator, format: ev.format, stake: ev.stake, payouts: ev.payouts, note: ev.note,
    ...(ev.prices ? { prices: ev.prices } : {}),
    // The promo, so promo results can be read apart from normal ones.
    ...(ev.promo ? { promo: ev.promo } : {}), promo_kind: promoKindOf(ev),
    legs: ev.legs.map(({ team_in_game, game_status, recent, availability, game_lines, latent, chart, mlb_inputs, posted_lineup, rest_days, why, ...l }) => l),
    // The parlay check is rebuilt from the rest; only its verdict is kept.
    same_game: ev.same_game, evaluation: { ...ev.evaluation, breakeven_multiplier: undefined, parlay_check: ev.evaluation.parlay_check ? { verdict: ev.evaluation.parlay_check.verdict, trust: ev.evaluation.parlay_check.trust } : null }, payout_version: 1,
  };
  // Line history: player lines only (a game bet has no player series).
  // Goblin and Demon thresholds are separate offers, not a movement of the
  // standard line. Promo lines (discount, guarantee) are not the normal line either.
  const observations = ev.legs.filter((l) => legKind(l) === 'player' && l.offer_type !== 'goblin' && l.offer_type !== 'demon' && !PROMO_LINES.includes(l.offer_type)).map((l) => ({
    market_series: marketSeriesKey({ operator: ev.operator, sport: l.sport, game_id: l.game_id, player_id: l.player_id, stat: l.stat }),
    operator: ev.operator, sport: l.sport, game_id: l.game_id, player_id: l.player_id, stat: l.stat, period: 'full_game',
    side: l.side, threshold: l.threshold, observed_at: nowIso, source: 'manual', entry_id: entry.entry_id,
  }));
  await appendUnderLease(store, 'sports-journal', sportsKey('journal'), 'events', [{ type: 'entry', at: nowIso, entry }], JOURNAL_LIMIT, JOURNAL_ARCHIVE);
  // The entry is the record; a missed line capture is logged, not fatal.
  if (observations.length) await appendUnderLease(store, 'sports-observations', sportsKey('observations'), 'observations', observations, OBSERVATION_LIMIT, { key: sportsKey('observations-archive'), limit: OBSERVATION_ARCHIVE_LIMIT })
    .catch((err) => console.error('[sports] line capture skipped:', err?.message || err));
  // The payout log (2026-12-04): a saved entry with a payout is one more
  // payout table, like an MCP check. Never fails the save.
  await logSavedPayout(store, ev, entry, now).catch(() => null);
  return entry;
}

// The payout log's record for a saved entry, tagged with a short hash of the
// entry id (never the id itself) so the journal backfill can skip it.
export const entryRef = (id) => 'je_' + createHash('sha256').update(String(id)).digest('hex').slice(0, 12);
async function logSavedPayout(store, ev, entry, now, env = process.env) {
  const record = payoutRecord(ev, { now });
  if (!record) return 'nothing';
  record.source = 'pick-builder';
  record.entry_ref = entryRef(entry.entry_id);
  return appendPayoutLog({ store, record, now, env });
}

// One pass over the saved journal: every entry with a payout that the log
// does not hold yet (by entry_ref) is logged as of its save time. Run by the
// sports data job; cheap once caught up (one read of each record, no writes).
export async function backfillPayoutLog({ store, load, env = process.env, max = 200 }) {
  const log = await readSportsJson(store, sportsKey('payout-log')).catch(() => null);
  const have = new Set((log?.records || []).map((r) => r.entry_ref).filter(Boolean));
  const events = await allJournalEvents(load);
  let logged = 0, skipped = 0;
  for (const e of events) {
    if (logged >= max) break;
    if (e.type !== 'entry' || !e.entry?.entry_id) continue;
    const ref = entryRef(e.entry.entry_id);
    if (have.has(ref)) { skipped++; continue; }
    const at = Date.parse(e.entry.created_utc || e.at);
    const state = await logSavedPayout(store, e.entry, e.entry, Number.isFinite(at) ? at : Date.now(), env);
    if (state === 'logged') { logged++; have.add(ref); } else skipped++;
  }
  return { logged, skipped };
}

// Whether any player row of this game is stored (packed or plain records).
function gameHasRows(rec, gameId) {
  if (!rec || !Array.isArray(rec.rows)) return false;
  const gi = Array.isArray(rec.columns) ? rec.columns.indexOf('game_id') : -1;
  return rec.rows.some((a) => (Array.isArray(a) ? a[gi] : a?.game_id) === gameId);
}

// Settle each leg from stored final stats. Once a game's NBA box score is
// stored, a missing row means the player did not dress (void); until then
// the leg stays open. NFL: since adapter 2 a player who took offensive
// snaps but recorded no stat has a stored all-zero row (from the snap
// counts), so such a leg settles; a missing NFL row stays open for the owner.
async function settleEntry(load, entry, now) {
  const legs = [];
  for (const leg of entry.legs) {
    const season = seasonFor(leg.sport, (leg.game_start_utc || '').slice(0, 10) || localDate(now, 'America/New_York'));
    const games = await load('games', { sport: leg.sport, season }).catch(() => null);
    const game = (games?.games || []).find((g) => g.game_id === leg.game_id);
    if (legKind(leg) === 'team') {
      // A game bet settles from the final score; a canceled or postponed game voids it.
      let result = null, actual = null;
      if (game?.status === 'final') {
        result = teamLegResult(leg, game);
        const margin = game.home_score - game.away_score;
        actual = leg.market === 'total' ? game.home_score + game.away_score : leg.market === 'team_total' ? (leg.team === game.home_team ? game.home_score : game.away_score) : (leg.team === game.home_team ? margin : -margin);
      } else if (game?.status === 'canceled' || game?.status === 'postponed') result = 'void';
      legs.push({ ...leg, actual, result, game_status: game?.status || 'unknown' });
      continue;
    }
    const pgRec = await load('player-games', { sport: leg.sport, season }).catch(() => null);
    const row = unpackRows(pgRec, { playerId: leg.player_id }).find((r) => r.game_id === leg.game_id);
    let result = null, actual = null;
    if (game?.status === 'final' || game?.status === 'canceled' || game?.status === 'postponed') {
      // Soccer lines count the 90 minutes only; a match that went to extra
      // time has extra-time stats in its box score, so the leg stays open
      // for the owner to settle by hand.
      if (game.status === 'final' && game.extra_time === true && leg.sport === 'soccer') result = null;
      else if (game.status !== 'final' || (row && row.played === false)) result = 'void';
      else if (row) { actual = statValue(row, leg.stat); result = legResult(actual, leg.side, leg.threshold); }
      else result = leg.sport === 'nba' && gameHasRows(pgRec, leg.game_id) ? 'void' : null;
    }
    legs.push({ ...leg, actual, result, game_status: game?.status || 'unknown' });
  }
  const settlement = settleFromLegs({ stake: entry.stake, format: entry.format, payouts: entry.payouts, prices: entry.prices || null, results: legs.map((l) => l.result) });
  // A profit boost pays more cash on a win; the app's own payout (typed in
  // as a manual settlement) already includes it.
  if (entry.promo?.type === 'profit_boost' && settlement.state === 'settled' && entry.stake > 0) {
    const boosted = round2(promoReturn(entry.promo, settlement.gross / entry.stake, entry.stake) * entry.stake);
    if (boosted !== settlement.gross) Object.assign(settlement, { gross: boosted, net: round2(boosted - entry.stake), outcome: outcomeOf(boosted, entry.stake), boost_cash: round2(boosted - settlement.gross) });
  }
  return { legs, settlement };
}

// What kind of entry this was, for reading promo results apart: its entry
// promo, else its first promo line, else normal.
export function promoKindOf(entry) {
  if (entry?.promo?.type) return entry.promo.type;
  const line = (entry?.legs || []).find((l) => PROMO_LINES.includes(l.offer_type));
  return line ? line.offer_type : 'normal';
}

// A protected play's net loss comes back as Bonus Lineup credit, not cash:
// its face value and its value at the owner's conversion rate, kept apart
// from the cash result.
function withBonus(entry, settlement) {
  if (entry.promo?.type !== 'protected' || settlement.state !== 'settled' || !(entry.stake > 0) || !(settlement.gross < entry.stake)) return settlement;
  let face = entry.stake - settlement.gross;
  if (entry.promo.max_bonus > 0) face = Math.min(face, entry.promo.max_bonus);
  return { ...settlement, bonus: { face: round2(face), value: round2(face * entry.promo.conversion), conversion: entry.promo.conversion } };
}

function applyRevisions(entry, computed, manual, withdrawn) {
  let settlement = computed;
  const m = manual.get(entry.entry_id);
  if (m) settlement = { state: 'settled', outcome: outcomeOf(m.gross, entry.stake), gross: m.gross, net: round2(m.gross - entry.stake), manual: true, note: m.note };
  if (withdrawn.has(entry.entry_id)) settlement = { state: 'withdrawn' };
  return withBonus(entry, settlement);
}

function revisionMaps(events) {
  const manual = new Map(), withdrawn = new Set();
  for (const e of events) {
    if (e.type === 'settle') manual.set(e.entry_id, e);
    if (e.type === 'withdraw') withdrawn.add(e.entry_id);
  }
  return { manual, withdrawn };
}

const allStarted = (entry, now) => entry.legs.every((l) => Date.parse(l.game_start_utc) <= now);
const anyStarted = (entry, now) => entry.legs.some((l) => Date.parse(l.game_start_utc) <= now);

// What the owner may still change. Withdraw is for an entry saved by mistake,
// before any game starts. A typed-in payout is for pushes, voids and missing
// stats once every game has started; it never overrides an entry the final
// stats already settled.
function allowedActions(entry, settlement, now, me) {
  if (entry.by !== me || settlement.state === 'withdrawn') return [];
  const out = [];
  if (!anyStarted(entry, now)) out.push('withdraw');
  if (allStarted(entry, now) && (settlement.state === 'pending' || settlement.state === 'review' || settlement.manual)) out.push('settle');
  return out;
}

// Owner records what the app paid (for pushes and voids) or withdraws an entry.
export async function reviseEntry({ store, load, body, now = Date.now(), sub }) {
  const id = String(body?.entry_id || '');
  if (!ENTRY_ID_RE.test(id)) fail(400, 'entry_id is required');
  const events = await allJournalEvents(load);
  const saved = events.find((e) => e.type === 'entry' && e.entry?.entry_id === id)?.entry;
  if (!saved) fail(404, 'No saved entry with that id');
  const me = ownerTag(sub);
  if (saved.by !== me) fail(403, 'Only the owner who saved this entry can change it');
  const { manual, withdrawn } = revisionMaps(events);
  const { settlement: computed } = await settleEntry(load, saved, now);
  const allowed = allowedActions(saved, applyRevisions(saved, computed, manual, withdrawn), now, me);
  const at = new Date(now).toISOString();
  let event;
  if (body.action === 'settle') {
    if (!allowed.includes('settle')) fail(409, withdrawn.has(id) ? 'This entry was withdrawn' : !allStarted(saved, now) ? 'Enter the payout after every game has started' : 'The final stats already settled this entry');
    const gross = Number(body.gross);
    if (!(body.gross !== '' && body.gross != null && gross >= 0 && gross <= 1e7)) fail(400, 'Enter the total the app paid back, from $0');
    event = { type: 'settle', at, by: me, entry_id: id, gross: round2(gross), note: typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '' };
  } else if (body.action === 'withdraw') {
    if (!allowed.includes('withdraw')) fail(409, withdrawn.has(id) ? 'This entry was already withdrawn' : 'A game has started; the entry stays in the record');
    event = { type: 'withdraw', at, by: me, entry_id: id };
  } else fail(400, 'action must be settle or withdraw');
  await appendUnderLease(store, 'sports-journal', sportsKey('journal'), 'events', [event], JOURNAL_LIMIT, JOURNAL_ARCHIVE);
  return event;
}

const decided = (p, push) => (typeof p === 'number' && push > 0 && push < 1 ? Math.min(0.9999, p / (1 - push)) : p);
export function chanceCheck(legs, chanceOf) {
  const pairs = legs.map((l) => [chanceOf(l), l.result === 'win' ? 1 : 0]).filter(([p]) => typeof p === 'number' && p > 0 && p < 1);
  if (!pairs.length) return { picks: 0, mean_chance: null, hit_rate: null, brier: null };
  const avg = (f) => Math.round((pairs.reduce((a, x) => a + f(x), 0) / pairs.length) * 10000) / 10000;
  return { picks: pairs.length, mean_chance: avg(([p]) => p), hit_rate: avg(([, y]) => y), brier: avg(([p, y]) => (p - y) ** 2) };
}

// Every saved entry, newest first, with its legs settled from stored final
// stats. A typed-in payout overrides the computed result; the latest one wins.
export async function journalView({ load, now = Date.now(), sub }) {
  const events = await allJournalEvents(load);
  const me = ownerTag(sub);
  const { manual, withdrawn } = revisionMaps(events);
  const entries = events.filter((e) => e.type === 'entry' && e.entry).map((e) => e.entry);
  const out = [];
  for (const entry of entries.slice().reverse()) {
    const { legs, settlement: computed } = await settleEntry(load, entry, now);
    const settlement = applyRevisions(entry, computed, manual, withdrawn);
    out.push({ ...entry, legs, settlement, mine: entry.by === me, actions: allowedActions(entry, settlement, now, me) });
  }
  const live = out.filter((e) => e.settlement.state !== 'withdrawn');
  const summarize = (list) => {
    const settled = list.filter((e) => e.settlement.state === 'settled');
    const staked = settled.reduce((a, e) => a + e.stake, 0), returned = settled.reduce((a, e) => a + e.settlement.gross, 0);
    const bonus = settled.reduce((a, e) => a + (e.settlement.bonus?.value || 0), 0);
    // What the owner expected: with the promo where the entry had one.
    const expectedOf = (e) => (typeof e.evaluation?.promo?.expected_net_with === 'number' ? e.evaluation.promo.expected_net_with : e.evaluation?.expected_net);
    const expected = settled.filter((e) => typeof expectedOf(e) === 'number');
    return {
      entries: list.length,
      settled: settled.length,
      pending: list.filter((e) => e.settlement.state === 'pending').length,
      review: list.filter((e) => e.settlement.state === 'review').length,
      wins: settled.filter((e) => e.settlement.outcome === 'win').length,
      staked: round2(staked),
      returned: round2(returned),
      net: round2(returned - staked),
      roi: staked ? Math.round(((returned - staked) / staked) * 10000) / 10000 : null,
      ...(bonus ? { bonus_value: round2(bonus), net_with_bonus: round2(returned + bonus - staked) } : {}),
      priced_settled: expected.length,
      expected_net_settled: expected.length ? round2(expected.reduce((a, e) => a + expectedOf(e), 0)) : null,
    };
  };
  const graded = live.flatMap((e) => e.legs).filter((l) => l.result === 'win' || l.result === 'loss');
  const kinds = [...new Set(live.map((e) => e.promo_kind || promoKindOf(e)))];
  const promoEntries = live.filter((e) => (e.promo_kind || promoKindOf(e)) !== 'normal');
  return {
    entries: out,
    summary: summarize(live),
    // Promo entries read apart from normal ones (2026-11-20), and each kind.
    by_promo: {
      normal: summarize(live.filter((e) => (e.promo_kind || promoKindOf(e)) === 'normal')),
      promo: summarize(promoEntries),
      kinds: Object.fromEntries(kinds.filter((k) => k !== 'normal').map((k) => [k, summarize(live.filter((e) => (e.promo_kind || promoKindOf(e)) === k))])),
    },
    // How the chances held up on settled picks (pushes and voids left out):
    // the model's chance where one was shown, and the chance actually used.
    // A pick's chance counts a push as not winning; with pushes left out of
    // the results, it is read as the chance of winning when it does not push.
    calibration: {
      model: chanceCheck(graded, (l) => (l.model?.status === 'ok' ? decided(l.model.probability, l.model.push) : null)),
      used: chanceCheck(graded, (l) => decided(l.probability, l.push)),
      // Promo lines: the measured rate against what happened.
      promo_lines: chanceCheck(graded.filter((l) => PROMO_LINES.includes(l.offer_type)), (l) => (typeof l.promo_line?.chance === 'number' ? l.promo_line.chance : null)),
    },
  };
}
