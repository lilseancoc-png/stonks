// lib/mcp/sports-tools.mjs — the Owner Sports tools on the Mingstreet MCP.
//
// Same rules as every MCP tool: read-only, zero AI calls, Owner only. They
// call the exact functions the Sports pages call (lib/sports/http.mjs
// leagueView, lib/sports/journal.mjs evaluateEntry / journalView), so the same
// stored games, model and seed give the same answer on the site and here.
//
// The store they get (`ctx.sportsStore`, lib/mcp/read-only-store.mjs) can only
// read Sports game, player, model, status and journal records; it cannot read
// captured lines or anything outside the Sports prefix, and it cannot write.
// There is no save tool: sports_evaluate_entry returns a Pick Builder link
// that fills the entry on the site, where the owner checks it and saves it.
// A link never carries chances.
//
// sports_evaluate_entry and sports_get_player also read two live feeds the
// Owner prop board already reads (lib/sports/prop-sources.mjs, same
// two-minute cache): the ESPN injury report, and the sportsbooks' no-vig
// prices from the read-only PropLine feed (one request per league per two
// minutes at most; NFL since 2026-11-13). A feed that fails only leaves its part
// out. Since 2026-12-01 MLB and soccer picks also read their game context
// (lib/sports/game-context.mjs, ten-minute cache, no key): MLB's own Stats API
// schedule for the probable starters, batting orders and weather (one
// request), and for a soccer match starting within three hours ESPN's match
// summary for the posted lineups. Every pick also gets `why`
// (lib/sports/pick-why.mjs), and every entry `breakeven_multiplier`.
import { SPORTS, SIDES, OPERATORS, SPORTS_STATS, statIds, SOCCER_LEAGUE_IDS } from "../sports/schema.mjs";
import { sleeperOn, SLEEPER } from "../sports/sleeper.mjs";
import { absenceMatters, leagueView, recordLoader, teamAbsenceFor } from "../sports/http.mjs";
import { evaluateEntry, journalView, withBookCheck } from "../sports/journal.mjs";
import { gameLinesView, modelSummary, overChanceAt, startingOf, LINEUP_SPORTS } from "../sports/models.mjs";
import { ALLOWED_FOR, liveGameContext } from "../sports/game-context.mjs";
import { pickWhy } from "../sports/pick-why.mjs";
import { seasonFor, localDate } from "../sports/time.mjs";
import { loadPropSources } from "../sports/prop-sources.mjs";
import { bookPriceForLine, bookVsModel, availabilityFor, BOOK_GAP } from "../sports/book-price.mjs";
import { encodePrefill } from "../sports/prefill.mjs";
import { SPORTS_TIME_ZONES } from "../sports/time.mjs";
import { propRecordView, bookChance } from "../sports/prop-record.mjs";
import { nbaResearchSummary } from "../sports/nba-research.mjs";
import { storedSeasons, LEADER_WINDOWS, LOG_LIMIT } from "../sports/read.mjs";
import { lineMatchesGame } from "../sports/props.mjs";
import { soccerTeamByName } from "../sports/espn-soccer.mjs";
import { forecastGame, priceTeamBet, teamModelSummary, TEAM_MARKETS } from "../sports/team-model.mjs";
import { findTeamGame, winByLadder } from "../sports/team-bets.mjs";
import { venuePricesFor } from "../sports/venue-games.mjs";
import { payoutRecord, appendPayoutLog, payoutLogView } from "../sports/payout-log.mjs";
import { archivedPlayerLine, lineIcon, lineTypeOf, lineTypeCheck } from "../sports/line-types.mjs";
import { distributionsOn } from "../sports/distribution.mjs";
import { playerRangeSummaries } from "../sports/distribution-view.mjs";
// The swing tag reads his last 50 games, so the player read keeps 50 (2026-12-11).
const RANGE_GAMES = 50;
import { weatherTag } from "../sports/weather-splits.mjs";

export const OWNER = "owner";
export const ID = { type: "string", maxLength: 96, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$" };
export const SPORT = { type: "string", enum: [...SPORTS], description: "nba, nfl, mlb or soccer (EPL, LaLiga, Bundesliga, Serie A, Ligue 1, MLS and the Champions League in one feed; each game and player row carries its `league`)." };
export const STATS = [...new Set(SPORTS.flatMap((s) => statIds(s)))];
const MODELED = SPORTS.map((s) => s + ": " + statIds(s, { modeledOnly: true }).join(", ")).join("; ");
export const STAT_HELP = "Any stat id for the pick's league, combos included (e.g. NBA pra, pts_reb, reb_ast, fantasy; NFL rush_rec_yards; MLB hits_runs_rbis, hitter_fantasy, pitcher_fantasy; soccer goals_assists). Forecasts cover " + MODELED + "; other stats get history hit counts only.";
// sports_get_game keeps each player's averages small: the league's main stats
// unless the caller names others.
// Fields a long (25+) game log leaves out of each game to stay small.
const SLIM_DROP = new Set(["season_type", "position", "week"]);
const LONG_LOG_BYTES = 44_000;
const GAME_MEASURES = [["last5", "last5"], ["last10", "last10"], ["last20", "last20"], ["last50", "last50"], ["average", "average"], ["median", "median"], ["low", "low"], ["high", "high"], ["games", "stat_games"]];
const mainStats = (sport) => (sport === "nba" || sport === "soccer" ? ["minutes"] : []).concat(SPORTS_STATS[sport].filter((s) => s.group === "main").map((s) => s.id));

export const LIMITATIONS = [
  "NBA forecasts include team_context: each team's estimated offensive/defensive rating per 100 possessions, net rating and pace per 48 minutes, from up to 20 complete final box scores strictly before the forecast date. Efficiency and pace change the forecast only for stats that passed their incremental historical check; each reports applied and factor. These are box-score estimates, not official NBA ratings. They do not add a second adjustment to sportsbook probabilities.",
  "Private Owner research on stored box scores. Paper picks only: nothing is placed and no sportsbook or pick'em account is used; sportsbook prices come from a read-only odds feed.",
  "MLB: hitters' stats are forecast per plate appearance and pitchers' per batter faced. The game context comes from MLB's own schedule (probable starters, posted batting orders, weather) plus a park factor from stored finals; the opposing starter, park, weather and batting spot change a forecast only for stats where they beat leaving them out on later games (`mlb_context.*.applied`), else they are shown as context. A hitter missing from a posted batting order is flagged. Soccer: stats are per minute; there is no free soccer injury report, so availability comes from the posted lineup (about an hour before kickoff, read live for matches within three hours): starting or on the bench feeds the model's lineup input where it tested better, not in the squad is flagged. Rest days count only the stored competitions. Lines settle on the 90 minutes (extra time does not count).",
  "Breakeven multiplier (`evaluation.breakeven_multiplier`): the chance every pick hits (each pick's chance multiplied, or priced with the measured link for same-game picks) and 1 ÷ that chance. A payout at breakeven only gets the stake back on average, so it is not worth the risk; `worth_it_multiplier` adds a margin of safety (each pick at its most cautious chance, about 10% return left).",
  "The model reads one thing from the injury report: for NBA, regular teammates listed Out or Doubtful raise a player's forecast by a measured share of their minutes, for the stats where that beat no adjustment in testing. It also reads the game's spread and total (and, NFL, the player's recent snap share) only for the stats where that beat no adjustment in testing (`game_lines.applied`, `snap_trend.applied`). It does not read the player's own status, rest or news; those are shown beside it. Chances are the owner's to choose; the model's and the books' chances are labeled as theirs.",
];
export const DAY_MS = 86400000;
// Game-day weather in brief for sports_team_odds (lib/sports/weather-splits.mjs):
// the forecast, its tag, the weather-adjusted total and each team's record in
// the weather the forecast points at, beside its normal outdoor games.
function teamOddsWeather(w) {
  const keep = new Set(["normal", ...(w.focus || [])]);
  return { state: w.state, forecast: w.forecast || null, tag: weatherTag(w), weather_total: w.weather_total || null, alerts: (w.alerts || []).map((a) => a.event), focus: w.focus || [],
    ...(w.observed ? { observed: w.observed } : {}),
    teams: (w.teams || []).map((t) => ({ team: t.team, seasons: t.seasons, splits: Object.fromEntries(Object.entries(t.splits || {}).filter(([k]) => keep.has(k))) })), see: "sports_weather" };
}

// The live win-by record in brief for sports_team_odds: totals and the
// Kalshi comparison, without the per-game rows.
// Soccer: the model's frozen 1X2 chances against football-data's closing
// no-vig prices (lib/sports/soccer-market-check.mjs), totals only.
function closingOddsBrief(mc) {
  if (!mc) return { state: "not_run" };
  const { all = {} } = mc;
  return { state: mc.state, graded: mc.graded, model_brier: all.model?.brier ?? null, market_brier: all.market?.brier ?? null, brier_gap: all.brier_gap ?? null, t: all.t ?? null, score_mismatched: mc.score_check?.mismatched ?? 0, updated_utc: mc.updated_utc, see: "sports_get_model_check" };
}
function liveRecordBrief(r) {
  const { recent, ladder, ...rest } = r;
  return { ...rest, ladder, recent: (recent || []).slice(0, 5) };
}
// The Player page's splits as numbers for sports_get_player: averages over
// the played games returned, overall and by place, role, result, final
// margin, rest, the spread, season and opponent (the page's Vs teams,
// Seasons, Splits and Game script views).
function playerSplits(games, sport) {
  const played = (games || []).filter((g) => g.played);
  if (!played.length) return null;
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const val = (g, st) => (st === "minutes" ? g.minutes : g.stats?.[st]);
  const stats = mainStats(sport).filter((st) => played.some((g) => num(val(g, st)) && val(g, st) !== 0)).slice(0, 7);
  const r1 = (x) => Math.round(x * 10) / 10;
  const avg = (list) => Object.fromEntries(stats.map((st) => { const v = list.map((g) => val(g, st)).filter(num); return [st, v.length ? r1(v.reduce((a, b) => a + b, 0) / v.length) : null]; }));
  const block = (list) => (list.length ? { games: list.length, avg: avg(list) } : null);
  const scored = played.filter((g) => num(g.team_score) && num(g.opp_score)), m = (g) => g.team_score - g.opp_score;
  const C = { nfl: 8, mlb: 1, soccer: 1 }[sport] || 5, B = { nfl: 14, mlb: 5, soccer: 3 }[sport] || 15, r = (g) => g.rest_days;
  const record = (list) => { const w = list.filter((g) => num(g.team_score) && m(g) > 0).length, l = list.filter((g) => num(g.team_score) && m(g) < 0).length; return w + l ? w + "-" + l : null; };
  const byOpp = new Map();
  for (const g of played) { if (!byOpp.has(g.opponent)) byOpp.set(g.opponent, []); byOpp.get(g.opponent).push(g); }
  const seasons = [...new Set(played.map((g) => g.season))].sort((a, b) => b - a);
  return {
    stats, games_used: played.length,
    note: "Averages over the player's stored played games (the newest " + (games || []).length + "), not only the `games` returned. Small groups swing a lot.",
    all: block(played), home: block(played.filter((g) => g.home)), away: block(played.filter((g) => !g.home)),
    ...(sport === "nba" ? { started: block(played.filter((g) => g.starter === true)), bench: block(played.filter((g) => g.starter === false)) } : {}),
    team_won: block(scored.filter((g) => m(g) > 0)), team_lost: block(scored.filter((g) => m(g) < 0)),
    ["close_" + C + "_or_fewer"]: block(scored.filter((g) => Math.abs(m(g)) <= C)), ["blowout_" + B + "_plus"]: block(scored.filter((g) => Math.abs(m(g)) >= B)),
    favored: block(played.filter((g) => num(g.line_margin) && g.line_margin > 0)), underdog: block(played.filter((g) => num(g.line_margin) && g.line_margin < 0)),
    rest: sport === "nba" || sport === "mlb"
      ? { back_to_back: block(played.filter((g) => r(g) === 1)), one_day_off: block(played.filter((g) => r(g) === 2)), two_plus_days_off: block(played.filter((g) => r(g) >= 3)) }
      : { short_week_5_or_less: block(played.filter((g) => r(g) != null && r(g) <= 5)), normal_week_6_to_8: block(played.filter((g) => r(g) >= 6 && r(g) <= 8)), extra_rest_9_plus: block(played.filter((g) => r(g) >= 9)) },
    by_season: seasons.map((y) => { const list = played.filter((g) => g.season === y); return { season: y, games: list.length, avg: avg(list) }; }),
    by_opponent: [...byOpp].sort((a, b) => b[1].length - a[1].length || String(b[1][0].date).localeCompare(String(a[1][0].date))).slice(0, 15)
      .map(([opponent, list]) => ({ opponent, games: list.length, last_date: list[0].date, team_record: record(list), avg: avg(list) })),
  };
}
// How current and how clean the stored data is (the daily job's checks,
// lib/sports/ingest.mjs `integrity`).
// The source is a day or more behind: a finished game from before yesterday
// (ET-agnostic: dates over 36 hours old) still has no final score.
export function sourceBehind(integrity, now) {
  const f = integrity?.finals_behind;
  return !!(f?.games && /^\d{4}-\d{2}-\d{2}$/.test(f.oldest_date || '') && Date.parse(f.oldest_date + 'T12:00:00Z') < now - 1.5 * DAY_MS);
}
export function dataCheck(status, now) {
  if (!status) return null;
  const i = status.integrity || {};
  return {
    last_update_utc: status.last_success_utc || null, latest_game_date: status.latest_game_date || null, job_state: status.state || null,
    checked_utc: i.checked_utc || null, second_source: i.second_source ? { provider: i.second_source.provider, state: i.second_source.state, date: i.second_source.date || null,
      games_checked: i.second_source.games_checked ?? null, mismatched: i.second_source.mismatched ?? null, players_mismatched: i.second_source.players_mismatched ?? null } : null,
    ...(i.injury_report ? { official_injury_report_week: i.injury_report.week ?? null } : {}),
    notes: (i.warnings || []).slice(0, 6),
    // Finished games with no final score in the source (2026-12-05): the
    // job can run "ok" while its source has stopped updating.
    finals_behind: i.finals_behind ? { games: i.finals_behind.games ?? 0, oldest_date: i.finals_behind.oldest_date || null } : null,
    stale: !(Date.parse(status.last_success_utc) > now - 1.5 * DAY_MS) || sourceBehind(i, now),
  };
}
export const pct = (x) => (x == null ? "?" : Math.round(x * 1000) / 10 + "%");

// The live context for a set of legs: injuries and the sportsbook reference
// prices per league (NFL since 2026-11-13). Never throws.
// `gameLines`: also read the NBA books' game spreads, totals and moneylines
// (sports_team_odds only; a separate provider request).
// `leagues` (soccer): only the leagues the legs are in (one request each).
export async function liveSources(ctx, sports, { gameLines = false, leagues = null } = {}) {
  const load = ctx.loadPropSources || loadPropSources;
  const out = {};
  for (const sport of new Set(sports)) {
    try {
      out[sport] = await load({ sport, now: ctx.now(), env: ctx.env || {}, parts: ["injuries", "reference", ...(sport !== "nfl" && gameLines ? ["game_lines"] : [])], ...(sport === "soccer" && leagues ? { leagues } : {}) });
    } catch {
      out[sport] = { injuries: { state: "unavailable", reports: [] }, reference: null };
    }
  }
  return out;
}
// MLB / soccer game context for stored games about to start (one cached
// read; a failure leaves the stored context).
export async function liveContext(ctx, sport, games) {
  if (sport !== "mlb" && sport !== "soccer") return null;
  const read = ctx.liveGameContext || liveGameContext;
  try { return await read({ sport, games, now: ctx.now(), ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}) }); } catch { return null; }
}
export async function storedGamesFor(ctx, sport, ids) {
  const load = recordLoader(ctx.sportsStore), now = ctx.now();
  const current = seasonFor(sport, localDate(now, "America/New_York"));
  const out = [];
  for (const season of [current, current - 1, current + 1]) {
    const games = (await load("games", { sport, season }).catch(() => null))?.games || [];
    for (const g of games) if (ids.has(g.game_id)) out.push(g);
  }
  return out;
}
export const gameOf = (l) => {
  const [away, home] = String(l.matchup || "").split("@");
  return { start_utc: l.game_start_utc, home_team: home, away_team: away };
};

// The injury report notes for one player: ESPN's listing, and for NFL the
// official report (game status, practice) and roster status.
export function availabilityNotes(at, avail) {
  const notes = [];
  if (!avail) return notes;
  const who = at ? at + ": " : "";
  const espn = avail.state === "ok" && avail.status && avail.status !== "not listed";
  if (espn && (OUT_RE.test(avail.status) || UNSURE_RE.test(avail.status) || avail.unsure)) {
    notes.push(`INJURY: ${who}listed ${avail.status} on the latest ESPN report${avail.detail ? " (" + String(avail.detail).slice(0, 120) + ")" : ""}${avail.out ? "" : "; role may change"}.`);
  }
  const o = avail.official;
  if (o?.state === "ok" && o.game_status && o.game_status !== "not listed") notes.push(`OFFICIAL_REPORT: ${who}${o.game_status} on the NFL's week ${o.week} injury report${o.injury ? " (" + o.injury + ")" : ""}${o.practice ? "; practice: " + o.practice : ""}.`);
  else if (o?.state === "ok" && o.practice) notes.push(`OFFICIAL_REPORT: ${who}no game status on the week ${o.week} report yet; practice: ${o.practice}.`);
  const rs = avail.roster_status;
  if (rs && rs.code === "DEV") notes.push(`ROSTER: ${who}on the practice squad (DEV); he plays only if elevated for the game.`);
  else if (rs && rs.code !== "ACT") notes.push(`ROSTER: ${who}on the ${rs.label} (${rs.code}), not the active roster.`);
  return notes;
}
const OUT_RE = /^(out|doubtful|suspended|inactive|injured reserve|ir)$/i;
const UNSURE_RE = /questionable|game.time decision|day.to.day/i;

// Plain-language notes on one leg: the books against the model, the injury
// report, the early-season miss and how calls near this chance did before.
function legNotes(i, l, book, vs, avail) {
  const at = `Pick ${i + 1} (${l.player_name} ${l.side} ${l.threshold} ${l.stat})`;
  const notes = [];
  if (vs?.disagrees) {
    const bookText = (book.chance != null ? pct(book.chance) : `${pct(book.low)}-${pct(book.high)}`) +
      (book.state === "anchored" ? ` (moved from their ${book.anchor.threshold} line)` : "");
    notes.push(`BOOK_DISAGREES: ${at}: the model says ${pct(l.model.probability)}, the sportsbooks' no-vig price says ${bookText} (${book.book_count} book${book.book_count === 1 ? "" : "s"}). A gap of ${Math.round(BOOK_GAP * 100)}+ points usually means the books know something the box scores do not (injury, role, news); check before trusting the model.`);
  }
  notes.push(...availabilityNotes(at, avail));
  if (avail?.teammates_out?.length) {
    const t = l.model?.teammates_out;
    const how = l.sport !== "nba" ? `the ${l.sport.toUpperCase()} model does not adjust for this`
      : t?.applied ? `the model counts ${t.minutes} regular minutes out and raised its forecast ×${t.factor}`
      : t ? `the model counts ${t.minutes} regular minutes out, but found no reliable lift for this stat in testing, so the forecast is unchanged`
      : "none is a regular the model counts, so the forecast is unchanged";
    notes.push(`TEAMMATES_OUT: ${at}: ${avail.teammates_out.join(", ")} listed out or doubtful; ${how}.`);
  }
  const lu = LINEUP_SPORTS.includes(l.sport) ? l.model?.lineup : null;
  if (lu?.applied && lu.factor !== 1) {
    notes.push(`LINEUP: ${at}: ${lu.starting ? "starts" : "comes off the bench"} (started ${pct(lu.usual_start_share)} of the last 10 games); the model moved its forecast ×${lu.factor}.`);
  } else if (lu && lu.starting == null && lu.usual_start_share >= 0.8) {
    notes.push(`NO_LINEUP: ${at}: usually starts (${pct(lu.usual_start_share)} of the last 10 games) and no lineup was given; the forecast assumes the usual role. If the lineup is confirmed, pass starting: true or false and the model adjusts for it.`);
  }
  if (l.posted_lineup === "not_in_squad") notes.push(`NOT_IN_SQUAD: ${at}: not in the posted matchday squad; he is not expected to play.`);
  if (l.sport === "mlb" && l.mlb_inputs?.batting_spot === 0) notes.push(`NOT_IN_LINEUP: ${at}: his team's batting order is posted without him; he may not start.`);
  if (l.sport === "mlb" && !l.mlb_inputs?.opp_starter_id && Object.prototype.hasOwnProperty.call(ALLOWED_FOR, l.stat)) notes.push(`NO_PROBABLE_STARTER: ${at}: the other team has no probable starter posted yet; the forecast leaves the pitcher out.`);
  const es = l.model?.early_season;
  if (es && es.tested_miss != null && l.model?.mean > 0 && Math.abs(es.tested_miss) >= 0.05 * l.model.mean) {
    notes.push(`EARLY_SEASON: ${at}: ${es.games_this_season} game(s) this season; in testing, forecasts this early ran ${Math.abs(es.tested_miss)} ${es.tested_miss > 0 ? "high" : "low"} on average.`);
  }
  const t = l.model?.tested;
  if (t && Math.abs(t.said - t.hit) >= 0.05) notes.push(`MODEL_TESTED: ${at}: past calls near ${pct(t.said)} hit ${pct(t.hit)} (${t.games} games).`);
  const rl = l.model?.real_lines_check;
  if (rl?.trailing && rl.source === "prop_record") notes.push(`MODEL_CHANCE_HIDDEN: ${at}: on ${rl.n} graded issued picks the model's ${l.stat} chances scored Brier ${rl.model_brier}, worse than a coin flip (${rl.coin_flip_brier}), so its chance is not given. Use the books' price.`);
  else if (rl?.trailing) notes.push(`REAL_LINES: ${at}: on ${rl.n} real PrizePicks lines the model's ${l.stat} chances scored worse than a coin flip (Brier ${rl.model_brier} vs ${rl.coin_flip_brier})${rl.final ? "" : `; provisional until ${rl.final_at} lines`}. Lean on the books' price, not the model, for this stat.`);
  return notes;
}

export function sportsGate(ctx, fail) {
  if (!ctx.principal?.owner) fail("FORBIDDEN", "Owner sign-in required");
  if (ctx.env?.SPORTS_ENABLED === "0") fail("NOT_FOUND", "The Sports section is switched off");
  if (!ctx.sportsStore) fail("DATA_UNAVAILABLE", "Sports data is not available here");
}

// Sports errors that the owner can act on (a bad line, an unknown game) keep
// their message; anything else is a plain unavailable.
export async function guarded({ fail, ToolError }, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ToolError) throw err;
    if (err?.expose && err.status >= 400 && err.status < 500) fail(err.status === 404 ? "NOT_FOUND" : "INVALID_INPUT", String(err.message).slice(0, 200));
    if (err?.code === "RESOURCE_LIMIT") fail("RESOURCE_LIMIT", "A stored Sports record is too large to read");
    throw err;
  }
}

export function viewOrFail(view, fail, what) {
  if (!view || view.error === 404) fail("NOT_FOUND", `No stored ${what} with that id`);
  if (view.error) fail("INVALID_INPUT", `That ${what} id is not valid`);
  return view;
}

// One issued prop as a list row; the full pick (evidence, history, features,
// availability) comes back with sports_get_prop_record `prop_id`.
export function compactProp(p) {
  return {
    prop_id: p.prop_id, issued_utc: p.issued_utc, game_id: p.game_id, game_start_utc: p.game_start_utc ?? null,
    player_id: p.player_id, player_name: p.player_name ?? null, team: p.team ?? null, opponent: p.opponent ?? null,
    stat: p.stat, side: p.side, threshold: p.threshold, rank_score: p.rank_score ?? null, basis: p.basis ?? null, rules: p.rank_version ?? null,
    model_probability: typeof p.model?.probability === "number" ? p.model.probability : null,
    book_chance: bookChance(p), book_low: p.market?.state === "supported" && typeof p.market.low === "number" ? p.market.low : null, book_count: p.market?.book_count ?? null,
    result: p.result, actual: p.actual ?? null, game_status: p.game_status ?? null,
    closing_line: p.clv ? { line: p.clv.line, points: p.clv.points, beat: p.clv.beat, stale: p.clv.stale } : null,
    // NBA (2026-12-03): the stale-line flag at issue (lib/sports/stale-line.mjs).
    stale_line: p.stale_line ? { state: p.stale_line.state, favors: p.stale_line.favors ?? null, kind: p.stale_line.kind ?? null, reason: p.stale_line.reason ?? null } : null,
  };
}

// The shared envelope for every Sports tool (also lib/mcp/sports-more-tools.mjs).
export function sportsKit({ fail, envelope, boundedJson, ToolError }) {
  const g = { fail, ToolError };
  const loadStatus = async (ctx, sport) => recordLoader(ctx.sportsStore)("status", { sport }).catch(() => null);
  const asOf = (status) => ({ updatedAt: status?.last_success_utc || null });
  const done = (ctx, tool, source, status, results, warnings = [], limitations = [], { updatedAt, noStatus = false, maxItems, maxString } = {}) => {
    // maxItems: a list the caller asked to be longer than the usual 25.
    const bounded = boundedJson(results, { ...(maxItems ? { maxItems } : {}), ...(maxString ? { maxString } : {}) });
    return envelope(ctx, {
      tool, source, payload: updatedAt ? { updatedAt } : asOf(status), owner: true,
      warnings: [...warnings, ...(status || noStatus ? [] : ["NOT_CONNECTED: this league's data job has not written a status record yet."]),
        ...(status && !(Date.parse(status.last_success_utc) > ctx.now() - 1.5 * DAY_MS) ? [`STALE_DATA: the ${status.sport || "league"} data job last finished at ${status.last_success_utc || "an unknown time"}; recent games may be missing.`] : []),
        ...(status && sourceBehind(status.integrity, ctx.now()) ? [`SOURCE_BEHIND: ${status.integrity.finals_behind.games} finished ${status.sport || "league"} games have no final score yet (oldest ${status.integrity.finals_behind.oldest_date}); their stats are missing from logs and forecasts.`] : []),
        ...(bounded.reduced ? ["TRIMMED: long lists were shortened."] : [])],
      limitations: [...LIMITATIONS, ...limitations],
      results: bounded.value,
    });
  };

  return { g, loadStatus, done };
}

export function sportsTools({ fail, envelope, boundedJson, ToolError }) {
  const { g, loadStatus, done } = sportsKit({ fail, envelope, boundedJson, ToolError });

  return [
    {
      name: "sports_list_games",
      title: "Sports: today's and tomorrow's games",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: NBA, NFL, MLB or soccer games starting today and tomorrow (Pacific time unless a time zone is given), with game ids, teams, start times and status (soccer: `league`), each upcoming game's spread and total when stored (`game_lines`: NFL from the schedule, the other leagues from the sportsbooks' median the props scan records; MLB's expected margin comes from the moneyline, the run line kept apart), the team model's win chance for each (`team_win`; soccer adds `draw`), plus the next game when none are scheduled. Game ids feed sports_get_game, sports_team_odds and sports_evaluate_entry.",
      inputSchema: {
        type: "object",
        properties: { sport: SPORT, time_zone: { type: "string", enum: SPORTS_TIME_ZONES.map(([id]) => id), description: "Day boundary. Default America/Los_Angeles." } },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport);
        const view = await guarded(g, () => leagueView("board", { store: ctx.sportsStore, sport: args.sport, query: { tz: args.time_zone }, now: ctx.now() }));
        return done(ctx, "sports_list_games", { page: `/?tab=sports-${args.sport}` }, status, view);
      },
    },
    {
      name: "sports_find_players",
      title: "Sports: find a player",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: find NBA, NFL, MLB or soccer players by name (2+ letters; accents and punctuation ignored). Returns player ids, team and position. Use the id with sports_get_player and sports_evaluate_entry.",
      inputSchema: {
        type: "object",
        properties: { sport: SPORT, name: { type: "string", maxLength: 60, description: "Name or part of it, e.g. 'lebron' or 'j allen'." } },
        required: ["sport", "name"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport);
        const view = await guarded(g, () => leagueView("players", { store: ctx.sportsStore, sport: args.sport, query: { q: args.name }, now: ctx.now() }));
        return done(ctx, "sports_find_players", { page: `/?tab=sports-${args.sport}` }, status, view, view.players?.length ? [] : ["NO_MATCH: no stored player matches that name."]);
      },
    },
    {
      name: "sports_get_game",
      title: "Sports: one game",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: one stored game: teams, start, status or final score, and the players each team used in its last three games with their averages before the game: last5, last10, last20 and last50 (these two reach into last season), and this season's average, median, low, high and stat_games, each keyed by stat (the league's main stats, or the stats you name, combos included), plus each player's average against this opponent (vs_opp_avg, this season and last). `matchup` has both teams' records and scoring with league ranks, each stat scored and allowed overall and to each position group with ranks (1 = most scored, or FEWEST allowed: the toughest defense), league averages, and the stored meetings between the two teams. `weather` (outdoor NFL / MLB / soccer): the hourly tracked forecast and both teams' records in rain, snow, wind and cold games (sports_weather adds players).",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT, game_id: ID,
          stats: { type: "array", maxItems: 12, items: { type: "string", enum: ["minutes", ...STATS] }, description: "Optional stat ids to average (default: the league's main stats)." },
        },
        required: ["sport", "game_id"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport);
        const view = viewOrFail(await guarded(g, () => leagueView("game", { store: ctx.sportsStore, sport: args.sport, query: { id: args.game_id }, now: ctx.now(), env: ctx.env || process.env })), fail, "game");
        // The page's per-player chart values stay on the page; averages of the
        // asked-for stats are enough here.
        const known = new Set(["minutes", ...statIds(args.sport)]);
        const want = (args.stats?.length ? args.stats : mainStats(args.sport)).filter((st) => known.has(st));
        if (!want.length) fail("INVALID_INPUT", "None of those stats belong to " + args.sport);
        // One map per measure, keyed by stat (last5.points, average.pra, ...):
        // a stat-then-measure nesting sits deeper than the MCP's size limit
        // keeps, which turned every average into "{object with 7 keys}".
        const byMeasure = (summaries) => Object.fromEntries(GAME_MEASURES.map(([m, key]) => [key, Object.fromEntries(want.filter((st) => summaries?.[st]).map((st) => [st, summaries[st][m] ?? null]))]));
        const only = (o) => Object.fromEntries(want.filter((st) => o && st in o).map((st) => [st, o[st]]));
        const eachTeam = (o, fn) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, fn(v)]));
        const teams = eachTeam(view.teams, (v) => ({
          ...v,
          players: (v.players || []).map(({ recent, summaries, vs_opp, ...p }) => ({ ...p, ...byMeasure(summaries), vs_opp_games: vs_opp?.games || 0, vs_opp_avg: only(vs_opp?.values) })),
        }));
        const M = view.matchup;
        const matchup = M && {
          ...M,
          stats: eachTeam(M.stats, (x) => eachTeam(x, only)),
          allowed_by: eachTeam(M.allowed_by, (x) => eachTeam(x, only)),
          allowed_by_rank: eachTeam(M.allowed_by_rank, (x) => eachTeam(x, only)),
          league: { ...M.league, for: only(M.league.for), allowed: only(M.league.allowed), allowed_by: eachTeam(M.league.allowed_by, only) },
        };
        // Team bets in short (sports_team_odds has the full ladder and pricing).
        const TB = view.team_bets || {};
        const team_bets = TB.forecast ? { status: TB.status, expected: TB.forecast.expected, win: TB.forecast.win, mode: TB.forecast.mode, book: TB.forecast.book, see: "sports_team_odds" } : { status: TB.status || "not_fitted", see: "sports_team_odds" };
        return done(ctx, "sports_get_game", { page: `/?tab=sports-${args.sport}` }, status, { ...view, teams, matchup, team_bets, shown_stats: want });
      },
    },
    {
      name: "sports_team_odds",
      title: "Sports: team vs team odds",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the team game model for one NBA, NFL, MLB or soccer game: win chance (soccer three-way, `team: draw`, 90 minutes), win by X+ (`win_by_ladder`, 1-30), spread cover and totals, with fair odds. Pass `game_id`, or `team` (+ `opponent`). Price your own `bets` (market, team, line, side, optional American `price` for breakeven and EV per $1). `check`: held-out results per market. `book_chance`: books' no-vig chance. `teams`: ATS / O-U records, margins, rest, ratings. `margin_bands`: 50%/80% margin ranges; `ranges`: margin, total and each score (sd, p10-p90; NFL key margins). `kalshi`: Kalshi winner and win-by / run-line prices. `venues`: Kalshi, Polymarket US and Polymarket International (reference only) main lines after fees beside the model, best price per bet, `value`, `signals` (volume, moves, money moved; context); typed bets get `venue_prices`. `live_record`: frozen pre-game forecasts graded. `weather`: game weather. Soccer `closing_odds_check`: frozen 1X2 chances vs closing prices. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT, game_id: ID,
          team: { type: "string", pattern: "^[A-Za-z0-9]{2,9}$", description: "Team code (e.g. NBA bos, tor; NFL kc, buf; MLB nyy, lad; soccer codes as in sports_list_games) when no game_id is given: that team's next stored game (with `opponent`, their next meeting)." },
          opponent: { type: "string", pattern: "^[A-Za-z0-9]{2,9}$" },
          bets: {
            type: "array", maxItems: 12,
            items: {
              type: "object",
              properties: {
                market: { type: "string", enum: [...TEAM_MARKETS], description: "moneyline, spread (line −7.5 = favored by 7.5), win_by (line = points, e.g. 20 for 'win by 20+'), total, team_total." },
                team: { type: "string", maxLength: 9, description: "Team code, or home / away (soccer moneyline: also draw). Not needed for the game total." },
                line: { type: "number", minimum: -60, maximum: 400 },
                side: { type: "string", enum: ["over", "under"], description: "For total and team_total." },
                price: { type: "number", minimum: -100000, maximum: 100000, description: "Optional American odds, e.g. -110 or +450." },
              },
              required: ["market"],
              additionalProperties: false,
            },
          },
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport);
        const load = recordLoader(ctx.sportsStore);
        let gameId = args.game_id ? String(args.game_id).toLowerCase() : null;
        const warnings = [];
        if (!gameId) {
          if (!args.team) fail("INVALID_INPUT", "Pass game_id, or team (and opponent)");
          const seasons = storedSeasons(status, args.sport, ctx.now());
          const found = await guarded(g, () => findTeamGame({ load, sport: args.sport, seasons, team: args.team, opponent: args.opponent, nowMs: ctx.now() }));
          if (!found) fail("NOT_FOUND", "No upcoming stored game for " + String(args.team).toUpperCase() + (args.opponent ? " and " + String(args.opponent).toUpperCase() : ""));
          gameId = found.game_id;
          warnings.push(`GAME_FROM_SCHEDULE: using ${found.away_team} at ${found.home_team}, ${found.start_utc}. Check it is the game you mean.`);
        }
        // NBA: the books' live spread and total (and no-vig chances) when the
        // feed answers; else the stored archive.
        // Every league but the NFL (whose schedule carries the line): the
        // books' live spread, total and moneyline; soccer reads only the
        // game's own league.
        let soccerTeams = null, league = null;
        if (args.sport === "soccer") {
          soccerTeams = (await load("players", { sport: "soccer" }).catch(() => null))?.teams || null;
          const seasons = storedSeasons(status, "soccer", ctx.now());
          for (const y of seasons) { const g0 = ((await load("games", { sport: "soccer", season: y }).catch(() => null))?.games || []).find((x) => x.game_id === gameId); if (g0) { league = g0.league || null; break; } }
        }
        const live = args.sport !== "nfl" ? (await liveSources(ctx, [args.sport], { gameLines: true, leagues: league ? [league] : null }))[args.sport]?.reference : null;
        const toCodes = (x) => {
          if (!soccerTeams) return x;
          const home = soccerTeamByName(soccerTeams, x.home_team, x.league), away = soccerTeamByName(soccerTeams, x.away_team, x.league);
          return home && away ? { ...x, home_team: home, away_team: away } : null;
        };
        const liveLines = live?.game_lines?.length ? (game) => {
          const l = live.game_lines.map(toCodes).filter(Boolean).find((x) => lineMatchesGame(x, game, args.sport));
          return l && Number.isFinite(l.total) && Number.isFinite(l.home_margin) ? { total: l.total, home_margin: l.home_margin, source: "sportsbooks", books: l.books, observed_utc: l.observed_utc, ...(l.book ? { book: l.book } : {}),
            ...(l.margin_from ? { margin_from: l.margin_from } : {}), ...(l.run_line != null ? { run_line: l.run_line } : {}) } : null;
        } : null;
        const view = viewOrFail(await guarded(g, () => leagueView("game", { store: ctx.sportsStore, sport: args.sport, query: { id: gameId }, now: ctx.now(), liveLines, load, env: ctx.env || process.env })), fail, "game");
        const TB = view.team_bets || {};
        const game = view.game;
        const fc = TB.forecast || null;
        if (!fc) warnings.push(TB.status === "played" ? "PLAYED: this game is over; only the team numbers and the final score are shown." : `NO_FORECAST: the team model has no forecast for this game (${TB.status || "not fitted"}).`);
        // The read route's game view drops `sport`, which priceTeamBet needs
        // for the soccer draw (a draw is a loss on a home or away moneyline,
        // never a push) and for the away win chance. Put it back
        // (found 2026-12-07); the ladder gets it as its own argument.
        const gameForPricing = { ...game, sport: args.sport };
        const priced = fc ? (args.bets || []).map((b) => priceTeamBet(fc, gameForPricing, b)) : [];
        for (const [i, p] of priced.entries()) if (p.error) warnings.push(`BET_${i + 1}: ${p.error}`);
        // Kalshi / Polymarket prices for each typed bet, after fees (the props
        // scan's newest read, lib/sports/venue-games.mjs, 2026-12-10).
        const venueRec = fc ? await load("venue-games", { sport: args.sport }).catch(() => null) : null;
        const venueRow = venueRec?.games?.[gameId] || null;
        if (venueRow) priced.forEach((p, i) => { if (!p.error) p.venue_prices = venuePricesFor(venueRow, gameForPricing, args.bets[i]); });
        const mm = TB.venues?.signals?.money_moved || [];
        if (mm.length) warnings.push(`MONEY_MOVED: ${mm.length} prediction-market price move${mm.length === 1 ? "" : "s"} of 5+ points on real volume before this game (see venues.signals; context, graded in sports_line_moves venue_signals.record).`);
        if (TB.venues?.stale) warnings.push(`VENUE_STALE: the prediction-market prices were read ${TB.venues.as_of || "at an unknown time"}; they move before a game.`);
        const venueGaps = Object.values(TB.venues?.venues || {}).flatMap((v) => v.model_vs || []).filter((r) => r.tradable && Math.abs(r.gap) >= BOOK_GAP).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, 3);
        for (const r of venueGaps) warnings.push(`VENUE_DISAGREES: ${r.label} on ${r.venue}: model ${pct(r.model)}, venue ${pct(r.venue_chance)}.`);
        for (const k of TB.kalshi?.win_by || []) if (k.gap != null && Math.abs(k.gap) >= BOOK_GAP) warnings.push(`KALSHI_DISAGREES: ${String(k.team).toUpperCase()} by ${k.wins_by}: model ${pct(k.model)}, Kalshi ${pct(k.kalshi)}.`);
        if (TB.kalshi?.as_of && ctx.now() - Date.parse(TB.kalshi.as_of) > 18 * 3600000) warnings.push(`KALSHI_STALE: Kalshi prices were read ${TB.kalshi.as_of}; they move before a game.`);
        for (const p of [...priced, ...(TB.ladder || [])]) if (p.gap != null && Math.abs(p.gap) >= BOOK_GAP) warnings.push(`BOOK_DISAGREES: ${p.label}: model ${pct(p.chance)}, books ${pct(p.book_chance)} (no-vig).`);
        const check = TB.check?.markets ? Object.fromEntries(Object.entries(TB.check.markets).map(([k, v]) => [k, { status: v.status, n: v.n, ece: v.ece, ece_luck: v.ece_luck, slope: v.slope, brier: v.brier, baseline_brier: v.baseline?.baseline ?? null, baseline: v.baseline?.name ?? null }])) : null;
        if (check) for (const [k, v] of Object.entries(check)) if (v.status !== "validated") warnings.push(`NOT_VALIDATED: ${k} chances are ${v.status.replace("_", " ")} (${v.n} held-out results).`);
        if (fc?.mode === "market" && TB.check?.sd?.market?.borrowed) { const L = args.sport.toUpperCase(); warnings.push(`WIDTH_UNTESTED: ${L} games with a market line use the ratings' wider miss until about 200 archived ${L} lines exist, so these chances lean toward 50%.`); }
        if (args.sport !== "nfl" && fc && !fc.market) warnings.push("NO_MARKET_LINE: no sportsbook spread or total for this game yet; the chances come from the team ratings alone.");
        const strip = ({ pmf, ...rest }) => rest;
        const results = {
          game, game_lines: view.game_lines || null, status: TB.status,
          forecast: fc ? strip(fc) : null,
          ladder: (TB.ladder || []).map(({ market, label, line, side, chance, push, fair_american, book_chance, gap }) => ({ market, label, line, side, chance, push, fair_american, book_chance: book_chance ?? null, gap: gap ?? null })),
          win_by_ladder: fc ? winByLadder(fc, game) : null,
          margin_bands: TB.margin_bands || null,
          ...(TB.ranges ? { ranges: TB.ranges } : {}),
          kalshi: TB.kalshi || null,
          venues: TB.venues || null,
          live_record: status?.win_by_record ? liveRecordBrief(status.win_by_record) : null,
          ...(args.sport === "soccer" ? { closing_odds_check: closingOddsBrief((await load("market-check", {}).catch(() => null))?.summary) } : {}),
          bets: priced,
          ...(view.weather && view.weather.state !== "indoors" ? { weather: teamOddsWeather(view.weather) } : {}),
          teams: TB.teams || null, final: TB.final || null,
          check, model: TB.check ? { version: TB.check.version, fitted_utc: TB.check.fitted_utc, games: TB.check.games, blend: TB.check.blend, held_out: TB.check.held_out } : null,
          book_feed: args.sport !== "nfl" ? live?.game_lines_state || live?.state || "unavailable" : "nflverse schedule",
        };
        if (results.weather?.tag) warnings.push(`WEATHER: ${results.weather.tag.text}${results.weather.weather_total ? `; weather-adjusted total ${results.weather.weather_total.adjusted_total} (history read, not a pick)` : ""}. The team model leaves weather out; see sports_weather.`);
        if (results.closing_odds_check?.state === "market_better") warnings.push(`MARKET_BETTER: the closing 1X2 price has scored better than this model on ${results.closing_odds_check.graded} graded matches; lean on the books' win / draw / win chances.`);
        results.data_check = dataCheck(status, ctx.now());
        return done(ctx, "sports_team_odds", { page: `/?tab=sports-${args.sport}` }, status, results, warnings,
          ["Team bets cover full-game results only: no halves, quarters, first-to-score or player-led bets.", "A chance is a forecast for research, not a promise; markets are hard to beat and the ratings rarely add much to the books' own numbers."]);
      },
    },
    {
      name: "sports_get_player",
      title: "Sports: one player",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: one player's game log (newest first: score, rest, his team's spread and total; NFL snaps, depth flag, advanced columns), averages, next game and the forecast (mean, sd, 80% range, `range_tested` / `range_expected`, over chance at five lines, `player_width` at far lines, check status), `ranges` (last-20 spread, steady / swingy; see sports_distribution), injury report (NFL: official, roster status), `next_game_lines`, next five games (`upcoming`: opponent record, what it allows his position, his averages vs them, spread, total, win chance), `splits`, `data_check`, and the books' next-game lines (NBA, MLB; NFL where carried; not soccer) with the no-vig chance beside the model's. NFL adds `advanced` (shares, WOPR, aDOT, RACR, YAC, EPA, CPOE, sacks) and `depth_chart`. MLB adds `statcast` (last season's expected stats, context), `hands` (bats / throws) and, in `forecast.mlb_context`, the platoon matchup and plate umpire. Soccer: minutes, position, `league`. NFL / NBA `sleeper`: Sleeper news, adds.",
      inputSchema: {
        type: "object",
        properties: { sport: SPORT, player_id: ID, games: { type: "integer", minimum: 1, maximum: 100, description: "How many recent games to return (default 15, up to 100, across stored seasons). Past 25 each game keeps only its filled fields and the modeled stats (or `stats`)." },
          stats: { type: "array", maxItems: 12, items: { type: "string", enum: ["minutes", ...STATS] }, description: "Optional: keep only these stats in each logged game (a long log fits better)." },
          starting: { type: "boolean", description: "NBA and soccer: true / false when it is known (a confirmed lineup) whether he starts the next game; the model then adjusts for a usual starter coming off the bench or a bench player starting. Soccer reads the posted lineup itself within three hours of kickoff. Leave out when unknown." } },
        required: ["sport", "player_id"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport);
        let gameContext = null;
        const playerView = (absence) => guarded(g, () => leagueView("player", { store: ctx.sportsStore, sport: args.sport, query: { id: args.player_id, starting: args.starting }, now: ctx.now(), limit: Math.max(LOG_LIMIT, RANGE_GAMES, args.games || 0), absence, gameContext }));
        let view = viewOrFail(await playerView(null), fail, "player");
        const warnings = [];
        const next0 = view.next_game;
        // MLB / soccer: the next game's live context (probable starters,
        // batting orders, weather; soccer posted lineups), then the view again.
        if (next0 && Date.parse(next0.start_utc) > ctx.now() && (args.sport === "mlb" || args.sport === "soccer")) {
          gameContext = await liveContext(ctx, args.sport, [{ ...next0, status: next0.status || "scheduled" }]);
          if (gameContext?.state === "ok" && gameContext.games?.[next0.game_id]) view = viewOrFail(await playerView(null), fail, "player");
        }
        const next = view.next_game;
        const upcoming = next && Date.parse(next.start_utc) > ctx.now();
        const src = upcoming ? (await liveSources(ctx, [args.sport]))[args.sport] || {} : {};
        const team = upcoming ? (view.forecast ? (view.forecast.home ? next.home_team : next.away_team) : view.player?.team) : null;
        // Regular teammates listed out: NBA by the measured share of their
        // minutes (teammates out), NFL by their share of the team's targets
        // and carries (vacated, since 2026-11-20).
        if (upcoming && view.forecast && src.injuries?.state === "ok") {
          const absence = await guarded(g, () => teamAbsenceFor({ store: ctx.sportsStore, sport: args.sport, team, date: next.local_date, injuries: src.injuries, now: ctx.now(), exclude: view.player?.player_id || args.player_id }));
          if (absenceMatters(absence)) view = viewOrFail(await playerView(absence), fail, "player");
        }
        const n = args.games || 15;
        // A long log (past 25) or a stat list: each game keeps only what it
        // needs, so 50 to 100 games fit under the reply's size limit.
        const slim = n > 25, keep = args.stats?.length ? new Set(args.stats) : slim ? new Set(["minutes", ...(view.stats || [])]) : null;
        const gameRow = (x) => {
          if (!keep && !slim) return x;
          let stats = x.stats || {};
          if (keep) stats = Object.fromEntries(Object.entries(stats).filter(([k]) => keep.has(k)));
          const row = { ...x, stats };
          if (!slim) return row;
          const out = {};
          for (const [k, v] of Object.entries(row)) {
            if (v == null || SLIM_DROP.has(k)) continue;
            out[k] = k === "stats" ? Object.fromEntries(Object.entries(v).filter(([, y]) => y != null)) : v;
          }
          return out;
        };
        const results = { ...view, games: view.games.slice(0, n).map(gameRow), splits: playerSplits(view.games.slice(0, LOG_LIMIT), args.sport) };
        if (gameContext) results.game_context_feed = { state: gameContext.state, ...(gameContext.provider ? { provider: gameContext.provider } : {}), ...(gameContext.message ? { message: gameContext.message } : {}) };
        const mc = view.forecast?.mlb_context;
        if (args.sport === "mlb" && upcoming && mc) {
          if (mc.batting_spot === 0) warnings.push("NOT_IN_LINEUP: his team's batting order is posted without him; he may not start.");
          if (!mc.opposing_starter && !view.player?.pitcher && view.player?.position !== "P") warnings.push("NO_PROBABLE_STARTER: the other team has no probable starter posted yet; the forecast leaves the pitcher out.");
        }
        if (args.sport === "soccer" && upcoming && next?.lineups && team) {
          const side = next.home_team === team ? "home" : "away", l = next.lineups[side];
          const id = String(view.player?.player_id || args.player_id);
          if (l && !l.starters.includes(id) && !l.subs.includes(id)) warnings.push("NOT_IN_SQUAD: not in the posted matchday squad; he is not expected to play.");
        }
        if (upcoming) {
          const players = (await recordLoader(ctx.sportsStore)("players", { sport: args.sport }).catch(() => null))?.players || [];
          const person = players.find((p) => p.player_id === view.player?.player_id) || view.player;
          const official = args.sport === "nfl" ? { record: await recordLoader(ctx.sportsStore)("injuries", { sport: "nfl" }).catch(() => null), week: next.week ?? null } : null;
          results.availability = availabilityFor(person, team, src.injuries, args.sport, official);
          warnings.push(...availabilityNotes(null, results.availability));
          if (next.lines) results.next_game_lines = gameLinesView(next);
          if (src.reference) {
            const model = await recordLoader(ctx.sportsStore)("model", { sport: args.sport }).catch(() => null);
            const quotesFor = (stat) => bookPriceForLine({ sport: args.sport, player_name: view.player?.name, stat, side: "over", threshold: 0.5 }, next, src.reference, ctx.now()).lines;
            const stats = [...new Set((src.reference?.quotes || []).map((q) => q.stat))];
            const book_lines = [];
            for (const stat of stats) {
              for (const line of quotesFor(stat)) {
                const fc = view.forecast?.forecasts?.[stat];
                const model_over = fc?.status === "ok" ? overChanceAt(model, args.sport, stat, fc.mean, line.threshold, view.player?.player_id) : null;
                book_lines.push({ stat, threshold: line.threshold, book_over: line.over, books: line.books, model_over,
                  gap: model_over != null && line.over != null ? Math.round((model_over - line.over) * 10000) / 10000 : null });
              }
            }
            results.book_lines = book_lines;
            results.book_feed = src.reference?.state || "unavailable";
            for (const b of book_lines) if (b.gap != null && Math.abs(b.gap) >= BOOK_GAP) warnings.push(`BOOK_DISAGREES: ${b.stat} over ${b.threshold}: model ${pct(b.model_over)}, books ${pct(b.book_over)} (no-vig).`);
          }
        }
        if (results.player?.team && view.games[0] && view.games[0].team !== results.player.team && args.sport === "nfl") warnings.push(`TEAM_CHANGED: the roster file lists ${String(results.player.team).toUpperCase()}, but the last stored game was with ${String(view.games[0].team).toUpperCase()}; the forecast has no games with the new team yet.`);
        // NFL: a usual starter listed below the top of the newest depth chart
        // (dated within 10 days of the game; the forecast already adjusts).
        if (args.sport === "nfl" && upcoming) {
          const dc = Object.values(view.forecast?.forecasts || {}).map((f) => f?.depth_chart).find(Boolean);
          if (dc && dc.starter === false && dc.usual_start_share >= 0.5) warnings.push(`DEPTH_CHART: listed below the starter on the newest depth chart (${view.depth_chart?.as_of || "date unknown"}) after starting ${Math.round(dc.usual_start_share * 100)}% of his recent games.`);
        }
        // Sleeper (lib/sports/sleeper.mjs): fresh injury / practice / depth news.
        if (results.sleeper && !sleeperOn(ctx.env || process.env)) delete results.sleeper;
        const sn = (results.sleeper?.changes || []).filter((c) => ctx.now() - Date.parse(c.seen_utc) <= SLEEPER.recentHours * 3600000);
        if (sn.length) warnings.push(`SLEEPER_NEWS: ${sn.map((c) => c.kind + " " + (c.from ?? "none") + " -> " + (c.to ?? "none")).join("; ")} (Sleeper, last 48 hours).`);
        if (results.sleeper?.news_before_books?.length) warnings.push(`NEWS_BEFORE_BOOKS: ${results.sleeper.news_before_books.length} of his lines had not moved since that news when the scan looked (context only).`);
        // Probability ranges in short (2026-12-11): each modeled stat's last-20
        // spread, steady / swingy tag and the 80% range's tested record.
        if (distributionsOn(ctx.env || process.env)) results.ranges = playerRangeSummaries({ sport: args.sport, view, model: await recordLoader(ctx.sportsStore)("model", { sport: args.sport }).catch(() => null) });
        results.data_check = dataCheck(status, ctx.now());
        // Still too long for one reply: keep the newest games that fit.
        if (n > 25) {
          const all = results.games.length, size = () => Buffer.byteLength(JSON.stringify(results));
          while (results.games.length > 25 && size() > LONG_LOG_BYTES) results.games = results.games.slice(0, Math.max(25, Math.floor(results.games.length * 0.9)));
          if (results.games.length < all) warnings.push(`LONG_LOG: the newest ${results.games.length} of ${all} games fit in one reply; pass \`stats\` (fewer stats a game) to fit more.`);
        }
        return done(ctx, "sports_get_player", { page: `/?tab=sports-${args.sport}&player=${encodeURIComponent(view.player?.player_id || args.player_id)}` }, status, results, warnings, [], { maxItems: n > 25 ? n : undefined });
      },
    },
    {
      name: "sports_evaluate_entry",
      title: "Sports: check a pick'em entry",
      audience: OWNER,
      sports: true,
      payoutLog: true,
      description:
        "Owner Sports: check a 1-6 pick entry as the Pick Builder does. Picks: player lines (offer_type: standard, goblin 👺, demon 😈, or promo discount / guarantee) or game bets (kind team). Formats: power, flex, parlay; an entry `promo` (profit_boost, protected) is priced per outcome. Each pick: model chance, books' no-vig price (flag at 5+ points), promo lines' measured rate, and `why`. `evaluation.breakeven_multiplier`: chance all hit, 1 ÷ it, a safer multiplier. `parlay_check`: +EV or not and how far to trust it (at book and model chances, each pick's needed chance; plus_ev only on market or measured chances). Also `ev_check`. Pass `chance` only if the owner gave one; use_book_chances / use_model_chances copy one in. Returns `pick_builder_link` (no chances). An entry with a payout goes to the payout log (sports_get_payout_log): platform, payout, shape, each player with line and line type (checked against the stored normal line); never stakes or typed chances; `log_payout: false` skips it.",
      inputSchema: {
        type: "object",
        properties: {
          legs: {
            type: "array", minItems: 1, maxItems: 6,
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["player", "team"], description: "player (default): a player's stat line. team: a game bet." },
                sport: SPORT,
                player_id: ID,
                game_id: { ...ID, description: "The stored game id. Player picks may leave it out (the player's next scheduled game is used); game bets need it (sports_list_games)." },
                stat: { type: "string", enum: STATS, description: STAT_HELP },
                side: { type: "string", enum: [...SIDES], description: "over / under. Game bets: totals over / under; win_by over = yes, under = no." },
                threshold: { type: "number", minimum: 0, maximum: 1000, description: "Player picks: the line, a whole or half number (a Kalshi '25+' is over 24.5)." },
                market: { type: "string", enum: ["moneyline", "spread", "win_by", "total", "team_total"], description: "Game bets: moneyline (team wins), spread (team covers line; -5.5 = favored by 5.5), win_by (team wins by line or more), total (game total), team_total (team's points)." },
                team: { type: "string", pattern: "^[a-z0-9]{2,9}$", description: "Game bets except total: the team id (lowercase, as in sports_list_games). Soccer moneyline: `draw` bets on a draw after 90 minutes." },
                line: { type: "number", minimum: -60, maximum: 400, description: "Game bets: the spread, the win-by points (whole), or the total." },
                price: { type: "string", maxLength: 12, description: "Optional odds for this pick as shown by the app: American (-110, +150), decimal (1.91) or cents (62c). Used by parlay entries." },
                chance: { type: "number", minimum: 0.0001, maximum: 0.9999, description: "Optional owner's chance this pick wins (0-1). Never invent one." },
                offer_type: { type: "string", enum: ["standard", "goblin", "demon", "discount", "guarantee"], description: "Player picks: the line type on the slip. standard (default, normal line); goblin (the green 👺 icon: a lower line that pays less, More only); demon (the red 😈 icon: a higher line that pays more, More only); discount (a Taco / Flash Sale line below the normal line, More only; pass normal_line); guarantee (the 0.5 line, More only; pass normal_line when shown)." },
                normal_line: { type: "number", minimum: 0, maximum: 1000, description: "Promo lines: the player's normal line for the same stat, above the promo line." },
                starting: { type: "boolean", description: "NBA and soccer player picks: true / false only when it is known (a confirmed lineup or the owner said so) whether he starts; the model then adjusts for a usual starter coming off the bench or a bench player starting. Leave out when unknown." },
              },
              required: ["sport"],
              additionalProperties: false,
            },
          },
          operator: { type: "string", enum: [...OPERATORS] },
          format: { type: "string", enum: ["power", "flex", "parlay"], description: "power: every pick must hit; flex: pays with some misses; parlay: sportsbook or Kalshi odds (each pick's price, or one combined price in payouts as the decimal multiplier)." },
          stake: { type: "number", minimum: 0.01, maximum: 100000, description: "Paper stake in dollars." },
          payouts: { type: "object", maxProperties: 7, propertyNames: { pattern: "^[0-6]$" }, additionalProperties: { type: "number", minimum: 0, maximum: 100000 }, description: "Gross multiplier by number of picks that hit, e.g. {\"3\": 6} for a 3-pick power play paying 6×. A parlay without per-pick prices: {\"<picks>\": decimal odds of the whole parlay}." },
          use_model_chances: { type: "boolean", description: "Copy the model's chance into each pick without one (only if the owner asked)." },
          log_payout: { type: "boolean", description: "Default true: add this entry's payout and shape (no players, teams, lines or stakes) to the payout log. False skips it." },
          promo: {
            type: "object",
            description: "An entry promo as the app shows it. profit_boost: boost_pct (25 = +25% on the profit), optional max_boost dollars. protected: a net loss comes back as bonus credit; conversion = the share of $1 bonus that ends up as cash (0-1, 0.4 if unknown), optional max_bonus dollars.",
            properties: {
              type: { type: "string", enum: ["none", "profit_boost", "protected"] },
              boost_pct: { type: "number", minimum: 1, maximum: 500 },
              max_boost: { type: "number", minimum: 0.01, maximum: 100000 },
              conversion: { type: "number", minimum: 0, maximum: 1 },
              max_bonus: { type: "number", minimum: 0.01, maximum: 100000 },
            },
            required: ["type"],
            additionalProperties: false,
          },
          use_book_chances: { type: "boolean", description: "Copy the sportsbooks' no-vig chance into each pick without one (player lines where the books price them, NBA, NFL and MLB, including an anchored price; game bets at the market's own moneyline, spread or total), only if the owner asked. Applied before use_model_chances." },
        },
        required: ["legs"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const now = ctx.now();
        const load = recordLoader(ctx.sportsStore);
        const warnings = [];
        // Picks without a game id go to that player's next scheduled game.
        const legs = [];
        for (const [i, l] of args.legs.entries()) {
          if (l.kind === "team") {
            if (!l.game_id) fail("INVALID_INPUT", `Pick ${i + 1}: a game bet needs game_id (see sports_list_games)`);
            legs.push({ kind: "team", sport: l.sport, game_id: String(l.game_id).toLowerCase(), market: l.market, team: l.team ? String(l.team).toLowerCase() : null, side: l.side ?? null, line: l.line ?? null, price: l.price ?? null, probability: l.chance ?? null, probability_source: l.chance != null ? "owner" : null });
            continue;
          }
          if (!l.player_id || !l.stat || !l.side || l.threshold == null) fail("INVALID_INPUT", `Pick ${i + 1}: a player pick needs player_id, stat, side and threshold`);
          let game_id = l.game_id ? String(l.game_id).toLowerCase() : null;
          if (!game_id) {
            const view = viewOrFail(await guarded(g, () => leagueView("player", { store: ctx.sportsStore, sport: l.sport, query: { id: l.player_id }, now })), fail, "player");
            if (!view.next_game?.game_id) fail("NOT_FOUND", `Pick ${i + 1}: no scheduled game is stored for that player; pass game_id`);
            game_id = view.next_game.game_id;
            warnings.push(`GAME_FROM_SCHEDULE: pick ${i + 1} uses the player's next stored game (${view.next_game.away_team} at ${view.next_game.home_team}, ${view.next_game.start_utc}). Check it is the game on the slip.`);
          }
          legs.push({ sport: l.sport, player_id: String(l.player_id).toLowerCase(), game_id, stat: l.stat, side: l.side, threshold: l.threshold, ...(l.offer_type ? { offer_type: l.offer_type } : {}), ...(l.normal_line != null ? { normal_line: l.normal_line } : {}), ...(startingOf(l.starting) != null ? { starting: startingOf(l.starting) } : {}), price: l.price ?? null, probability: l.chance ?? null, probability_source: l.chance != null ? "owner" : null });
        }
        const body = { legs, operator: args.operator, format: args.format || "power", stake: args.stake, payouts: args.payouts || {}, ...(args.promo ? { promo: args.promo } : {}) };
        // Live context: injuries (NBA forecasts count regular teammates listed
        // out), and the books' price for NBA and NFL lines.
        // Soccer reads no player prices, so its leagues add no request here.
        const live = await liveSources(ctx, legs.map((l) => l.sport), { leagues: [] });
        const injuries = Object.fromEntries(Object.entries(live).map(([sp, v]) => [sp, v?.injuries || null]));
        // MLB / soccer game context (probable starters, batting orders,
        // weather; soccer posted lineups) for the games in the entry.
        const gameContext = {};
        for (const sport of new Set(legs.filter((l) => l.sport === "mlb" || l.sport === "soccer").map((l) => l.sport))) {
          const games = await storedGamesFor(ctx, sport, new Set(legs.filter((l) => l.sport === sport).map((l) => l.game_id)));
          const c = await liveContext(ctx, sport, games);
          if (c) gameContext[sport] = c;
        }
        let ev = await guarded(g, () => evaluateEntry({ load, body, now, injuries, gameContext }));
        const people = {};
        for (const sport of new Set(ev.legs.map((l) => l.sport))) people[sport] = (await load("players", { sport }).catch(() => null))?.players || [];
        const nflReport = ev.legs.some((l) => l.sport === "nfl") ? await load("injuries", { sport: "nfl" }).catch(() => null) : null;
        const weekOf = async (l) => {
          if (l.sport !== "nfl") return null;
          for (const season of [new Date(now).getUTCFullYear(), new Date(now).getUTCFullYear() - 1]) {
            const game = ((await load("games", { sport: "nfl", season }).catch(() => null))?.games || []).find((x) => x.game_id === l.game_id);
            if (game) return game.week ?? null;
          }
          return null;
        };
        const context = [], models = {};
        for (const l of ev.legs) {
          if (l.kind === "team") {
            // The books' no-vig chance for a game bet is the team model's
            // market read (push left out); as a win chance it carries the push.
            const bc = l.model?.status === "ok" && l.model.book_chance != null ? Math.round(l.model.book_chance * (1 - (l.model.push || 0)) * 10000) / 10000 : null;
            context.push({ book: { chance: bc, source: bc != null ? "game line" : null }, vs: null, availability: null });
            continue;
          }
          const src = live[l.sport] || {};
          // The model's over chance at any line, so a slip line no book posts
          // can be priced from the nearest book line (state `anchored`).
          if (!(l.sport in models)) models[l.sport] = await load("model", { sport: l.sport }).catch(() => null);
          const overAt = l.model?.status === "ok" && models[l.sport] ? (t) => overChanceAt(models[l.sport], l.sport, l.stat, l.model.mean, t, l.player_id) : null;
          const book = bookPriceForLine(l, gameOf(l), src.reference, now, { overAt });
          const player = people[l.sport].find((p) => p.player_id === l.player_id) || { name: l.player_name };
          const official = l.sport === "nfl" ? { record: nflReport, week: await weekOf(l) } : null;
          context.push({ book, vs: bookVsModel(book, l.model?.status === "ok" ? l.model.probability : null), availability: availabilityFor(player, l.team, src.injuries, l.sport, official) });
        }
        // Line types (Owner ask, 2026-12-02): each player pick's normal line
        // as the props scans stored it (the line archive), so a Goblin or
        // Demon can be told from a normal line and the log keeps the gap.
        const archives = new Map();
        const standardLines = [];
        for (const l of ev.legs) {
          const start = Date.parse(l.game_start_utc);
          if (l.kind === "team" || !Number.isFinite(start)) { standardLines.push(null); continue; }
          const date = localDate(start, "America/New_York"), key = l.sport + ":" + date;
          if (!archives.has(key)) archives.set(key, await load("lines", { sport: l.sport, date }).catch(() => null));
          standardLines.push(archivedPlayerLine(archives.get(key), l.game_id, l.player_id, l.stat)?.line ?? null);
        }
        let filled = legs;
        // A promo line takes its measured hit rate first: the books do not
        // post a 0.5 line, and the model's curve misses how often players
        // who play record none (lib/sports/promo.mjs).
        if (args.use_book_chances || args.use_model_chances) {
          filled = filled.map((l, i) => (l.probability == null && typeof ev.legs[i].promo_line?.chance === "number" ? { ...l, probability: ev.legs[i].promo_line.chance, probability_source: "measured" } : l));
        }
        if (args.use_book_chances) {
          filled = filled.map((l, i) => (l.probability == null && context[i].book.chance != null ? { ...l, probability: context[i].book.chance, probability_source: "book" } : l));
        }
        if (args.use_model_chances) {
          filled = filled.map((l, i) => (l.probability == null && ev.legs[i].model?.status === "ok" && typeof ev.legs[i].model.probability === "number" ? { ...l, probability: ev.legs[i].model.probability, probability_source: "model" } : l));
        }
        if (filled.some((l, i) => l !== legs[i])) ev = await guarded(g, () => evaluateEntry({ load, body: { ...body, legs: filled }, now, injuries, gameContext }));
        // The parlay check again with the books' chance per pick, so it can
        // reprice the entry at the market and compare.
        ev = await guarded(g, () => withBookCheck({ load, ev, book: context.map((c) => (typeof c.book?.chance === "number" ? c.book.chance : null)) }));
        if (args.use_book_chances || args.use_model_chances) {
          const missing = filled.filter((l) => l.probability == null).length;
          if (missing) warnings.push(`NO_CHANCE: ${missing} pick(s) have no ${args.use_book_chances ? "book or " : ""}model chance; the owner must enter those on the site.`);
        }
        ev.legs.forEach((l, i) => { if (l.kind !== "team") warnings.push(...legNotes(i, l, context[i].book, context[i].vs, context[i].availability)); });
        const playerSports = new Set(ev.legs.filter((l) => l.kind !== "team").map((l) => l.sport));
        const refStates = Object.entries(live).filter(([sport]) => playerSports.has(sport)).map(([, s]) => s.reference?.state).filter(Boolean);
        if (refStates.length && refStates.every((st) => st !== "ok")) warnings.push("NO_BOOK_PRICES: the sportsbook price feed is not available right now; the model's chance stands alone.");
        const link = `${ctx.origin || ""}/?tab=sports-pick-builder&entry=${encodePrefill({ operator: ev.operator, format: ev.format, stake: ev.stake, payouts: ev.payouts, legs: ev.legs, promo: ev.promo })}`;
        // The chance each pick needs: a parlay pick's own price, else the
        // entry's per-pick breakeven (null with no payout given).
        const needsAt = (l) => (ev.format === "parlay" && l.price > 1 ? Math.round(10000 / l.price) / 10000 : typeof ev.evaluation?.breakeven_per_pick === "number" ? ev.evaluation.breakeven_per_pick : null);
        const whyOf = ev.legs.map((l, i) => pickWhy(l, { book: context[i].book, vs: context[i].vs, availability: context[i].availability, needs: needsAt(l) }));
        const results = {
          pick_builder_link: link,
          operator: ev.operator, format: ev.format, stake: ev.stake, payouts: ev.payouts, promo: ev.promo || null,
          legs: ev.legs.map((l, i) => l.kind === "team" ? ({
            kind: "team", sport: l.sport, game_id: l.game_id, matchup: l.matchup, game_start_utc: l.game_start_utc, game_status: l.game_status,
            market: l.market, team: l.team, side: l.side, line: l.line, label: l.label,
            chance: l.probability, chance_source: l.probability_source, price: l.price, odds: l.odds,
            hit_history: l.history, recent: l.recent, model: l.model, game_lines: l.game_lines || null, book: context[i].book,
            why: whyOf[i],
          }) : ({
            kind: "player", price: l.price, odds: l.odds,
            sport: l.sport, player_id: l.player_id, player_name: l.player_name, team: l.team, opponent: l.opponent, game_id: l.game_id, matchup: l.matchup,
            game_start_utc: l.game_start_utc, game_status: l.game_status, stat: l.stat, side: l.side, threshold: l.threshold,
            ...(l.offer_type ? { offer_type: l.offer_type } : {}), ...(l.normal_line != null ? { normal_line: l.normal_line } : {}), ...(l.promo_line ? { promo_line: l.promo_line } : {}),
            line_type: lineTypeOf(l.offer_type), ...(lineIcon(l.offer_type) ? { line_icon: lineIcon(l.offer_type) } : {}),
            ...(standardLines[i] != null ? { stored_normal_line: standardLines[i] } : {}),
            chance: l.probability, chance_source: l.probability_source,
            // Not "history": the MCP's size limit drops any key by that name as a long series.
            hit_history: l.history, model: l.model, game_lines: l.game_lines || null,
            book: context[i].book, book_vs_model: context[i].vs, availability: context[i].availability,
            ...(l.mlb_inputs ? { game_context: { opposing_starter: l.mlb_inputs.opp_starter_id ? { id: l.mlb_inputs.opp_starter_id, name: l.mlb_inputs.opp_starter_name, starts: l.mlb_inputs.opp_starter?.starts ?? 0 } : null,
              park: l.mlb_inputs.venue ? { venue: l.mlb_inputs.venue, park_factor: l.mlb_inputs.park } : null, weather: l.mlb_inputs.weather, batting_spot: l.mlb_inputs.batting_spot } } : {}),
            ...(l.posted_lineup ? { posted_lineup: l.posted_lineup } : {}),
            ...(Number.isInteger(l.rest_days) ? { rest_days: l.rest_days } : {}),
            why: whyOf[i],
          })),
          same_game: ev.same_game,
          evaluation: ev.evaluation,
          started: ev.locked,
          warnings: ev.warnings,
        };
        // The good-or-bad read (evaluation.ev_check, lib/sports/payout.mjs
        // evCheck), the same one the Pick Builder shows above its numbers.
        // The multiplier this entry needs (always; the owner's slip may show none).
        const be = ev.evaluation?.breakeven_multiplier;
        if (be?.status === "needs_chances") warnings.push(`BREAKEVEN_UNKNOWN: ${be.explanation}`);
        else if (be?.breakeven_multiplier) warnings.push(`BREAKEVEN: ${be.explanation}`);
        if (Object.values(gameContext).some((c) => c?.state === "unavailable")) warnings.push("GAME_CONTEXT_UNAVAILABLE: the live MLB schedule or soccer lineup read failed; the stored probable starters, batting orders and weather (from the last data run) are used.");
        const evc = ev.evaluation?.ev_check;
        if (evc?.verdict === "negative_ev") warnings.push(`NEGATIVE_EV: ${evc.reason}`);
        else if (evc?.verdict === "unsure") warnings.push(`EV_UNSURE: ${evc.reason}`);
        // The parlay check's verdict when it says more than ev_check.
        const pc = ev.evaluation?.parlay_check;
        if (pc?.verdict === "plus_ev") warnings.push(`PLUS_EV: ${pc.summary}`);
        else if (pc?.verdict === "plus_ev_untested") warnings.push(`PLUS_EV_UNTESTED: ${pc.summary} Untested picks: ${pc.untested_model_picks.join(", ")}.`);
        else if (pc?.verdict === "plus_ev_books_disagree") warnings.push(`BOOKS_DISAGREE: ${pc.summary}`);
        else if (pc?.verdict === "plus_ev_unconfirmed") warnings.push(`PLUS_EV_UNCONFIRMED: ${pc.summary}`);
        ev.legs.forEach((l, i) => { if (l.promo_line && l.promo_line.chance == null) warnings.push(`PROMO_LINE_UNPRICED: pick ${i + 1} (${l.player_name}): ${l.promo_line.reason}.`); });
        if (ev.promo?.conversion_assumed) warnings.push(`PROMO_CONVERSION_ASSUMED: the protected-entry value uses ${ev.promo.conversion} per $1 of bonus credit; pass promo.conversion if the owner knows their own rate.`);
        ev.legs.forEach((l, i) => {
          if (l.kind === "team") return;
          const check = lineTypeCheck({ offer: l.offer_type, threshold: l.threshold, standard: standardLines[i] });
          const at = `pick ${i + 1} (${l.player_name || l.player_id})`, std = standardLines[i];
          if (check === "looks_goblin") warnings.push(`LINE_TYPE_CHECK: ${at} is ${l.threshold}, below the normal line ${std} the props scans stored; if the slip shows the 👺 Goblin icon, pass offer_type goblin (the payout differs).`);
          else if (check === "looks_demon") warnings.push(`LINE_TYPE_CHECK: ${at} is ${l.threshold}, above the normal line ${std} the props scans stored; if the slip shows the 😈 Demon icon, pass offer_type demon (the payout differs).`);
          else if (check === "goblin_not_lower") warnings.push(`LINE_TYPE_MISMATCH: ${at} is marked Goblin but ${l.threshold} is not below the stored normal line ${std}; check the line and its icon.`);
          else if (check === "demon_not_higher") warnings.push(`LINE_TYPE_MISMATCH: ${at} is marked Demon but ${l.threshold} is not above the stored normal line ${std}; check the line and its icon.`);
        });
        if (ev.locked) warnings.push("STARTED: a game in this entry has started; the site saves paper picks only before the games.");
        ev.legs.forEach((l, i) => { if (l.model?.reason === "team_changed") warnings.push(`TEAM_CHANGED: pick ${i + 1} (${l.player_name}): the player has moved teams since the last stored game, so the model has no measured role with the new team.`); });
        // The payout log (Owner ask, 2026-12-02): the platform's payout, the
        // entry's shape and each player pick with its line type; never stakes
        // or typed chances. Never fails the check.
        if (args.log_payout !== false) {
          const record = payoutRecord(ev, { now, book: context.map((c) => (typeof c.book?.chance === "number" ? c.book.chance : null)), standardLines });
          results.payout_log = record ? { state: await appendPayoutLog({ store: ctx.payoutLog, record, now, env: ctx.env || {} }), id: record.id, shape_key: record.shape_key, line_icons: record.structure.line_icons || null } : { state: "nothing_to_log", reason: "no payout or parlay odds given" };
        } else results.payout_log = { state: "skipped" };
        const sports = [...new Set(legs.map((l) => l.sport))];
        const status = await loadStatus(ctx, sports[0]);
        results.data_check = Object.fromEntries(await Promise.all(sports.map(async (sp) => [sp, dataCheck(await loadStatus(ctx, sp), now)])));
        return done(ctx, "sports_evaluate_entry", { page: "/?tab=sports-pick-builder", saves: false }, status, results, warnings, [
          "Payouts and odds must be exactly what the app shows for this entry. Same-game picks are priced only with measured links; otherwise no combined chance is given (the any-link range and the 'if unrelated' chance are).",
          "breakeven_per_pick assumes every pick has the same chance and they are independent. Sportsbook prices have the margin removed (Shin method) and are a market read, not a win guarantee.",
        ]);
      },
    },
    {
      name: "sports_get_prop_record",
      title: "Sports: prop picks record",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the win/bust record of the props the Sports pages issued (first pick per team before each game, lines and analysis frozen when issued): totals and win rate with its Wilson 95% range and the 2-pick power break-even, splits by stat, basis, rank, closing-line move, rule set (by_rules) and the books' chance at issue (by_book; NBA also by book count, repricing watch and by_stale_line, with or against a PrizePicks line the books moved away from), and the most recent picks as compact rows with their result and actual stat. NFL also returns `edge`: 'No edge' until the newest rules' picks (since 2026-11-30 chosen from the books' no-vig prices) have a range wholly above break-even. NBA also returns nba_research: how often the books' no-margin chance came true (calibration, closing value, books' closing chance on saved lines, the last pregame pair, paper results; a separate cohort, see its `cohort`). `freshness` (2026-12-13): last pick, last write and last scan, `stale` with why (warning STALE_RECORD); NBA `pass_log`: why each recent game had no pick pair (lineup, role, books, price, a feed down). Pass `prop_id` for one pick in full (its evidence, history and features). Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          recent: { type: "integer", minimum: 0, maximum: 50, description: "How many most recent picks to list (default 20)." },
          offset: { type: "integer", minimum: 0, maximum: 10000, description: "Skip this many of the newest picks (paging)." },
          prop_id: { ...ID, description: "One issued pick in full, by its prop_id from the list." },
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const load = recordLoader(ctx.sportsStore);
        const status = await loadStatus(ctx, args.sport);
        const seasons = storedSeasons(status, args.sport, ctx.now());
        // Dated by the record itself (the props scan writes it), not the league data run.
        const saved = await Promise.all(seasons.map((season) => load("prop-record", { sport: args.sport, season }).catch(() => null)));
        // The last write or, from 2026-12-13, the last scan that logged its passes (checked_utc).
        const updatedAt = saved.flatMap((r) => [r?.updated_utc, r?.checked_utc]).filter((t) => typeof t === "string" && Number.isFinite(Date.parse(t))).sort().pop() || null;
        const source = { page: `/?tab=sports-${args.sport}` };
        const limits = ["Win rate leaves out pushes, voids, NFL picks with no stat line (no_stats) and picks still waiting for stats. Operator reboot and payout rules are not modeled.",
          "win_range is the Wilson 95% range for the true win rate. breakeven is the rate a 2-pick power play at 3x needs (57.7%); verdict is above or below only when the whole range clears it, otherwise not_proven. Splits with few picks have wide ranges, and with many splits a few will look good by chance.",
          ...(args.sport === "nba" ? ["NBA: by_book_price / by_reprice_watch read the books as stored when each pick was issued (most picks were issued before books priced them). nba_research.last_pregame_pair is a separate cohort saved from 2026-11-30: the board's pair at the last capture with 3+ books within two hours of the tip."] : [])];
        if (args.prop_id) {
          // Page through the graded record until the pick turns up.
          for (let offset = 0; ; ) {
            const page = await guarded(g, () => propRecordView({ load, sport: args.sport, seasons, now: ctx.now(), all: true, offset }));
            const hit = page.records.find((r) => r.prop_id === args.prop_id);
            if (hit) return done(ctx, "sports_get_prop_record", source, status, { sport: args.sport, pick: hit }, [], limits, { updatedAt });
            if (page.next_offset == null) fail("NOT_FOUND", `No issued ${args.sport} pick with prop_id ${args.prop_id}`);
            offset = page.next_offset;
          }
        }
        const limit = args.recent ?? 20;
        const view = await guarded(g, () => propRecordView({ load, sport: args.sport, seasons, now: ctx.now(), offset: args.offset ?? 0, limit: Math.max(limit, 1) }));
        const { records, snapshot, ...rest } = view;
        const warnings = view.total ? [] : ["NO_PICKS: no props have been issued for this league yet."];
        // 2026-12-13 audit: a record that stopped changing said nothing.
        const fr = view.freshness;
        if (fr?.stale) {
          const top = Object.entries(view.pass_log?.by_reason || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => k + " " + v).join(", ");
          warnings.push("STALE_RECORD: " + fr.why + "." + (top ? " Games with no pick pair in the last " + view.pass_log.days + " days, by why: " + top + " (pass_log)." : ""));
        }
        // NFL (2026-11-30): the record's own verdict, the same text the site shows.
        if (view.edge?.state === "no_edge") warnings.push("NO_EDGE: " + view.edge.text);
        // NBA: the books'-chance check the record page shows (how often the
        // books' no-margin chance came true), without its per-game list.
        if (args.sport === "nba") {
          try {
            const { recent_games, ...research } = await guarded(g, () => nbaResearchSummary({ load, seasons, now: ctx.now() }));
            rest.nba_research = research;
          } catch { warnings.push("NBA_RESEARCH_UNAVAILABLE: the books'-chance check could not be read."); }
        }
        return done(ctx, "sports_get_prop_record", source, status, { ...rest, records: limit ? records.map(compactProp) : [] }, warnings, limits, { updatedAt });
      },
    },
    {
      name: "sports_get_league_stats",
      title: "Sports: player leaders and team stats",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the Leaders view (every player's per-game averages over the season or his last 50, 20, 10 or 5 games, sortable by any shown stat) or the Teams view (records, points for and against, each stat scored and allowed, by position group) for one stored season.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          view: { type: "string", enum: ["leaders", "teams"], description: "Default leaders." },
          window: { type: "string", enum: [...LEADER_WINDOWS], description: "Leaders only: season (default), last50, last20, last10 or last5 (each player's last N played games this season)." },
          sort_by: { type: "string", enum: STATS, description: "Leaders only: stat to rank by (default the league's first main stat)." },
          team: { type: "string", maxLength: 9, pattern: "^[A-Za-z0-9]{2,9}$", description: "Keep one team (e.g. lal): its players, or its row in the Teams view." },
          league: { type: "string", enum: [...SOCCER_LEAGUE_IDS], description: "Soccer only: one competition (eng.1 Premier League, esp.1 LaLiga, ger.1 Bundesliga, ita.1 Serie A, fra.1 Ligue 1, usa.1 MLS, uefa.champions); the Teams view is then that league's table." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "How many rows (default 25 players, or 8 teams)." },
          offset: { type: "integer", minimum: 0, maximum: 1000, description: "Skip this many rows (paging)." },
          min_games: { type: "integer", minimum: 0, maximum: 200, description: "Leaders only: keep players with at least this many games played." },
          season: { type: "integer", minimum: 1946, maximum: 2100, description: "Stored season (default the current one)." },
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport);
        const op = args.view === "teams" ? "teams" : "leaders";
        if (args.league && args.sport !== "soccer") fail("INVALID_INPUT", "league is for soccer only");
        const query = { window: args.window || "season", ...(args.season ? { season: String(args.season) } : {}), ...(args.league ? { league: args.league } : {}) };
        const view = await guarded(g, () => leagueView(op, { store: ctx.sportsStore, sport: args.sport, query, now: ctx.now() }));
        viewOrFail(view, fail, "season");
        // The page falls back to the newest stored season; a caller asking for
        // a specific one is told instead of silently getting another.
        if (args.season && view.season !== args.season) fail("NOT_FOUND", `Season ${args.season} is not stored for ${args.sport}. Stored: ${(view.seasons || []).join(", ") || "none"}`);
        let results = view;
        if (op === "leaders") {
          const stat = args.sort_by && (view.stats || []).includes(args.sort_by) ? args.sort_by : (view.stats || []).find((x) => x !== "minutes") || (view.stats || [])[0];
          if (args.sort_by && stat !== args.sort_by) fail("INVALID_INPUT", `"${args.sort_by}" is not a Leaders stat for ${args.sport}. Options: ${(view.stats || []).join(", ")}`);
          let players = (view.players || []).filter((p) => (!args.team || String(p.team).toLowerCase() === args.team.toLowerCase()) && (p.games ?? 0) >= (args.min_games ?? 0));
          players = players.sort((a, b) => (b.values?.[stat] ?? -Infinity) - (a.values?.[stat] ?? -Infinity));
          const offset = args.offset ?? 0, rows = players.slice(offset, offset + (args.limit ?? 25));
          results = { sport: view.sport, season: view.season, seasons: view.seasons, window: view.window, sorted_by: stat, stats: view.stats, teams: view.teams,
            total: players.length, offset, next_offset: offset + rows.length < players.length ? offset + rows.length : null, players: rows };
        } else {
          // Each team row carries every stat by position group, so page them.
          const all = (view.teams || []).filter((t) => !args.team || String(t.team).toLowerCase() === args.team.toLowerCase());
          const offset = args.offset ?? 0, rows = all.slice(offset, offset + (args.limit ?? 8));
          results = { ...view, total: all.length, offset, next_offset: offset + rows.length < all.length ? offset + rows.length : null, teams: rows };
        }
        return done(ctx, "sports_get_league_stats", { page: `/?tab=sports-${args.sport}` }, status, results);
      },
    },
    {
      name: "sports_get_model_check",
      title: "Sports: model check and paper results",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: how the stat model and same-game links scored on later games they never saw (validated or experimental, with the reason; research-only inputs such as MLB Statcast `xstats_*` show `would_apply`), the seasons fitted, the team game model's check per kind of bet (`team_model`: validated = 300+ held-out results, calibration error within 0.03 or luck, plus the blend toward the books), and the paper journal's totals and calibration on settled picks. NBA adds `stale_line` (how often the PrizePicks line was stale against the books; the rule stays off until 30+ decided stale-line picks clear 57.7%) and `referee_check` (context, not a model input). Soccer adds `market_check`: the frozen win / draw / win chances against football-data.co.uk's closing no-vig 1X2 prices on the same matches in the five big European leagues (paired three-way Brier and log loss; a verdict from 30 matches) and a score check. Per stat `player_width`: where a player's own width is used and its held-out score.",
      inputSchema: {
        type: "object",
        properties: { sport: SPORT },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const load = recordLoader(ctx.sportsStore);
        const status = await loadStatus(ctx, args.sport);
        const model = await guarded(g, () => load("model", { sport: args.sport }));
        const journal = await guarded(g, () => journalView({ load, now: ctx.now(), sub: ctx.principal.sub }));
        const summary = model ? modelSummary(model) : null;
        const teamModel = await load("team-model", { sport: args.sport }).catch(() => null);
        const tm = teamModel ? teamModelSummary(teamModel) : null;
        const mc = args.sport === "soccer" ? (await load("market-check", {}).catch(() => null))?.summary || null : null;
        const warnings = summary ? [] : ["NO_MODEL: the model has not been fitted yet; the next daily data run fits it."];
        if (mc?.state === "market_better") warnings.push(`MARKET_BETTER: on ${mc.graded} graded matches the closing price scored better than the soccer team model (Brier gap ${mc.all?.brier_gap}); treat the model's 1X2 chances as weaker than the books'.`);
        if (mc?.score_check?.mismatched) warnings.push(`SCORE_MISMATCH: ${mc.score_check.mismatched} stored soccer scores differ from football-data's.`);
        return done(ctx, "sports_get_model_check", { page: `/?tab=sports-${args.sport}` }, status, {
          sport: args.sport,
          model: summary ? { ...summary, line_proxy: model.line_proxy || null, scored: model.scored || null } : null,
          team_model: tm ? { ...tm, see: "sports_team_odds" } : { status: "not_fitted" },
          ...(args.sport === "soccer" ? { market_check: mc || { state: "not_run", note: "The data job has not read football-data's closing prices yet." } } : {}),
          journal: { note: "Paper journal, both leagues.", summary: journal.summary, calibration: journal.calibration },
        }, warnings);
      },
    },
  ];
}
