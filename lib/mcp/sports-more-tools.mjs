// lib/mcp/sports-more-tools.mjs — the second set of Owner Sports tools on the
// Mingstreet MCP (Owner ask, 2026-12-02: "build every tool we can"; picked
// from the MCP tools brainstorm of the same day).
//
// Same rules as lib/mcp/sports-tools.mjs: Owner only, zero AI calls, read
// through the Sports-records-only store, live feeds through the same cached
// readers the Sports pages use (lib/sports/prop-sources.mjs, two-minute
// cache; lib/sports/game-context.mjs). Nothing here places, saves or writes:
//   sports_get_board        every current PrizePicks line with the model's and the books' chance
//   sports_build_entry      the best entries for a payout table, from that board
//   sports_size_entry       a Kelly stake for an entry (pure arithmetic, no data read)
//   sports_get_entries      the paper journal: entries, results, calibration
//   sports_scan_team_odds   the slate's team bets where the model and the books part
//   sports_get_slate_news   injuries, lineups, probable starters and weather for the slate
//   sports_line_moves       PrizePicks lines that moved since they were first seen
//   sports_compare_players  two to four players side by side
//   sports_get_payout_log   how each platform prices entries (lib/sports/payout-log.mjs)
//   sports_safe_overs       every player on the day's slate: the over line he cleared in his last N games
//   sports_game_day         the day's full game report: odds, model, who is out, weather, moves, player overs
//   sports_weather          game-day weather (tracked hourly) and how teams and players did in past weather games (2026-12-11)
import { SPORTS, OPERATORS, statIds } from "../sports/schema.mjs";
import { leagueView, recordLoader } from "../sports/http.mjs";
import { evaluateEntry, journalView, withBookCheck } from "../sports/journal.mjs";
import { overChanceAt } from "../sports/models.mjs";
import { localDate, SPORTS_TIME_ZONES } from "../sports/time.mjs";
import { loadPropSources } from "../sports/prop-sources.mjs";
import { readMcpSlate, slateUsable, mcpSlateOn, servedFrom, savedWarning, boardFromSlate, safeOversFromSlate, gameDayFromSlate } from "../sports/mcp-slate.mjs";
import { bookPriceForLine, bookVsModel, BOOK_GAP } from "../sports/book-price.mjs";
import { encodePrefill } from "../sports/prefill.mjs";
import { storedSeasons, buildBoard, buildGame, leaguesAhead } from "../sports/read.mjs";
import { rankGameProps, starsWithoutLines } from "../sports/props.mjs";
import { unpackRows } from "../sports/rows.mjs";
import { archivedGameLine } from "../sports/line-archive.mjs";
import { loadLineHistory, seriesIn, gameLinesView, changesOf, gameBookSteps, LINE_HISTORY_START } from "../sports/line-history.mjs";
import { soccerTeamByName } from "../sports/espn-soccer.mjs";
import { poissonBinomial } from "../sports/payout.mjs";
import { payoutLogView, payoutLogOn } from "../sports/payout-log.mjs";
import { lineIcon } from "../sports/line-types.mjs";
import { gameSafeOvers, safeOverSentence, safeStats, statShort, SAFE_OVERS_VERSION, SAFE_WINDOWS as SAFE_SHOW } from "../sports/safe-overs.mjs";
import { gameDayCard, GAME_DAY_VERSION, SHARE_FOOTER } from "../sports/game-day.mjs";
import { aiNotesOn, loadNotes, noteFor, gameItem, AI_NOTES, AI_NOTE_LABEL } from "../sports/ai-notes.mjs";
import { nflWeather } from "../sports/weather.mjs";
import { weatherOn, WEATHER_SPORTS } from "../sports/weather-track.mjs";
import { gameWeatherView, weatherTag, SPLIT_RULES } from "../sports/weather-splits.mjs";
import { outlierPlayerBets, outlierTag, outlierBookOn } from "../sports/outlier-book.mjs";
import { appLinesFor } from "../sports/pickem-apps.mjs";
import NFL_WEATHER_TOTALS from "../sports/weather-nfl-totals.mjs";
import { lineMatchesGame } from "../sports/props.mjs";
import { daySignals, venueSignalsOn, VENUE_SIGNALS_RULES_TEXT } from "../sports/venue-signals.mjs";
import { sleeperGame, sleeperSummary, sleeperTag, sleeperOn, SLEEPER_SPORTS, SLEEPER_NOTE } from "../sports/sleeper.mjs";
import {
  sportsKit, sportsGate, guarded, viewOrFail, dataCheck, liveContext, storedGamesFor, pct,
  OWNER, ID, SPORT, STATS, DAY_MS,
} from "./sports-tools.mjs";

const r4 = (x) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);
const num = (x) => typeof x === "number" && Number.isFinite(x);
const PAYOUTS = { type: "object", maxProperties: 7, propertyNames: { pattern: "^[0-6]$" }, additionalProperties: { type: "number", minimum: 0, maximum: 100000 }, description: "Gross multiplier by number of picks that hit, exactly as the app shows, e.g. {\"3\": 6} for a 3-pick power play paying 6x, or {\"3\": 3, \"2\": 1} for a flex play." };
const CHANCE_SOURCE = { type: "string", enum: ["book_then_model", "book", "model"], description: "Which chance to use per pick: book_then_model (default: the sportsbooks' no-vig chance where they price the line, else the model), book (book-priced lines only), model." };
const MAX_GAMES = 14;

// The hourly props scan's saved copy of a heavy answer (lib/sports/mcp-slate.mjs,
// 2026-12-22): one store read, then `pick` takes what this call would show,
// or null when the copy does not fit the call (the tool then builds live).
// The status record is read live, so the data check stays current.
export const FRESH = { type: "boolean", description: "Read the feeds now instead of the hourly props scan's saved copy (slower)." };
export async function fromSavedSlate(ctx, sport, fresh, pick) {
  const env = ctx.env || process.env;
  if (fresh || !mcpSlateOn(env) || !ctx.sportsStore) return null;
  const now = ctx.now();
  const [rec, status] = await Promise.all([readMcpSlate(ctx.sportsStore, sport).catch(() => null), recordLoader(ctx.sportsStore)("status", { sport }).catch(() => null)]);
  if (!slateUsable(rec, { sport, now, env, status }).ok) return null;
  let data = null;
  try { data = pick(rec, now); } catch { data = null; }
  if (!data) return null;
  if ("status" in data) data.status = status;
  return { data, served: servedFrom(rec, now), warning: savedWarning(rec, now) };
}

// ---------------------------------------------------------------------------
// The slate's current lines, each with the model's and the books' chance.
// The same ranking code the Owner props board runs (rankGameProps), asked for
// every candidate (keepWeak), so nothing is hidden for scoring low. Reads one
// PrizePicks request and one sportsbook request per league (two-minute cache).
export async function slateBoard(ctx, sport, { hours = 36, maxGames = MAX_GAMES } = {}) {
  const now = ctx.now(), load = recordLoader(ctx.sportsStore);
  const [status, people, model] = await Promise.all([load("status", { sport }).catch(() => null), load("players", { sport }).catch(() => null), load("model", { sport }).catch(() => null)]);
  const seasons = storedSeasons(status, sport, now);
  const recs = await Promise.all(seasons.map(async (season) => ({ rows: await load("player-games", { sport, season }).catch(() => null), games: await load("games", { sport, season }).catch(() => null) })));
  const rows = recs.flatMap((r) => unpackRows(r.rows)), allGames = recs.flatMap((r) => r.games?.games || []);
  // `next` (the first game after the ones shown, any distance ahead) lets the
  // props scan's saved copy know whether it holds every game a later call
  // would show (lib/sports/mcp-slate.mjs).
  const later = allGames.filter((g) => g.status === "scheduled" && !g.time_tbd && Date.parse(g.start_utc) > now).sort((a, b) => a.start_utc.localeCompare(b.start_utc));
  const ahead = later.filter((g) => Date.parse(g.start_utc) < now + hours * 3600000).slice(0, maxGames);
  const next = later[ahead.length]?.start_utc || null;
  const leagues = sport === "soccer" ? await leaguesAhead({ load, sport, nowMs: now, hours: Math.max(hours, 1) }) : null;
  const read = ctx.loadPropSources || loadPropSources;
  let sources;
  try {
    sources = ahead.length ? await read({ sport, now, env: ctx.env || {}, parts: ["lines", "injuries", ...(sport === "soccer" ? [] : ["reference"])], ...(leagues ? { leagues } : {}) }) : null;
  } catch {
    sources = null;
  }
  const out = { status, games: [], candidates: [], stars_missing: [], sources: sources ? { lines: sources.lines?.state || "unavailable", injuries: sources.injuries?.state || "unavailable", books: sport === "soccer" ? "not_read" : sources.reference?.state || "unavailable",
    ...(sources.reference?.pickem_apps ? { pickem_apps: sources.reference.pickem_state || "skipped" } : {}) } : { lines: ahead.length ? "unavailable" : "no_games" } };
  Object.defineProperty(out, "injuries", { value: sources?.injuries || null });
  Object.defineProperty(out, "next_start_utc", { value: next });
  if (!sources || sources.lines?.state !== "ok") return out;
  const soccerCode = sport === "soccer" ? (line) => {
    const home = soccerTeamByName(people?.teams, line.home_team, line.league), away = soccerTeamByName(people?.teams, line.away_team, line.league);
    return home && away ? { ...line, home_team: home, away_team: away } : null;
  } : null;
  const lines = [...(sources.lines.lines || []), ...(sources.lines.goblin_lines || []), ...(sources.lines.demon_lines || [])].map((l) => (soccerCode ? soccerCode(l) : l)).filter(Boolean);
  const archive = new Map();
  // Sleeper's injury news and fantasy adds (lib/sports/sleeper.mjs): a tag per line.
  const sleeperRec = SLEEPER_SPORTS.includes(sport) && sleeperOn(ctx.env || process.env) ? await load("sleeper", { sport }).catch(() => null) : null;
  // Outlier books (lib/sports/outlier-book.mjs): one book far from the other
  // books while our model sides with them, from the day's line history.
  const histories = new Map();
  if (outlierBookOn(ctx.env || process.env)) {
    for (const d of new Set(ahead.map((g) => localDate(Date.parse(g.start_utc), "America/New_York")).filter((d) => d >= LINE_HISTORY_START))) {
      histories.set(d, await loadLineHistory(ctx.sportsStore, sport, d).catch(() => null));
    }
  }
  const outliers = new Map();
  const outlierFor = (g, c) => {
    const key = g.game_id + "|" + c.player_id + "|" + c.stat;
    if (!outliers.has(key)) {
      const s = histories.get(localDate(Date.parse(g.start_utc), "America/New_York"))?.series?.[key];
      let best = null;
      try { best = s ? outlierPlayerBets({ sport, s, stat: c.stat, model, now, playerId: c.player_id }).bets[0] || null : null; } catch { best = null; }
      outliers.set(key, best);
    }
    const best = outliers.get(key);
    return best ? { outlier_book: outlierTag(best, c) } : {};
  };
  for (const g of ahead) {
    let full = g;
    if (!g.lines && sport !== "nfl" && g.local_date) {
      if (!archive.has(g.local_date)) archive.set(g.local_date, await load("lines", { sport, date: g.local_date }).catch(() => null));
      const kept = archivedGameLine(archive.get(g.local_date), g.game_id);
      if (kept) full = { ...g, lines: kept };
    }
    const view = await buildGame({ load, sport, gameId: g.game_id, seasons, now, env: ctx.env || process.env }).catch(() => null);
    const wtag = view?.weather ? weatherTag(view.weather) : null;
    // keepQuestionable: questionable / day-to-day players stay on the board,
    // tagged `availability` (2026-12-11: a questionable star had no lines here).
    const ranked = rankGameProps({ sport, game: full, lines, injuries: sources.injuries, players: people?.players || [], rows, model, matchup: view?.matchup, allGames, now, includeCandidates: true, keepWeak: true, keepQuestionable: true, sleeper: sport === "nfl" ? sleeperRec : null });
    const flagged = (ranked.ranked_candidates || []).filter((c) => c.availability);
    const stars = ranked.state === "ready" || ranked.state === "limited" ? starsWithoutLines({ sport, game: full, rows, players: people?.players || [], ranked, lines, reports: sources.injuries?.reports || [] }) : [];
    out.stars_missing.push(...stars);
    out.games.push({ game_id: g.game_id, matchup: g.away_team + "@" + g.home_team, start_utc: g.start_utc, ...(g.league ? { league: g.league } : {}), state: ranked.state, message: ranked.message, candidates: (ranked.ranked_candidates || []).length, skipped: ranked.skipped,
      ...(flagged.length ? { questionable_lines: flagged.length, questionable_players: [...new Set(flagged.map((c) => c.player_name))] } : {}),
      ...(stars.length ? { stars_without_lines: stars.map((x) => ({ player_id: x.player_id, name: x.name, team: x.team, reason: x.reason, why: x.why })) } : {}), ...(wtag ? { weather: wtag } : {}) });
    for (const c of ranked.ranked_candidates || []) {
      const fc = c.model?.status === "ok" ? c.model : null;
      const overAt = fc && model ? (t) => overChanceAt(model, sport, c.stat, fc.mean, t, c.player_id) : null;
      const book = sport === "soccer" ? null : bookPriceForLine({ sport, player_name: c.player_name, stat: c.stat, side: c.side, threshold: c.threshold }, g, sources.reference, now, { overAt });
      const bookChance = book && num(book.chance) ? book.chance : null;
      const vs = book ? bookVsModel(book, fc ? fc.probability : null) : null;
      out.candidates.push({
        game_id: g.game_id, matchup: g.away_team + "@" + g.home_team, start_utc: g.start_utc, ...(g.league ? { league: g.league } : {}),
        player_id: c.player_id, player_name: c.player_name, team: c.team, opponent: c.opponent,
        stat: c.stat, side: c.side, threshold: c.threshold, offer_type: c.offer_type || "standard", ...(lineIcon(c.offer_type) ? { line_icon: lineIcon(c.offer_type) } : {}),
        model_chance: fc ? r4(fc.probability) : null, model_mean: fc ? fc.mean : null, model_quality: fc ? fc.quality : null,
        real_lines_trailing: !!fc?.real_lines_check?.trailing,
        // 2026-12-13: the live record scored this stat worse than a coin flip; no model chance.
        ...(fc?.chance_hidden ? { model_chance_hidden: fc.chance_hidden.note } : {}),
        book_chance: bookChance, book_state: book?.state || (sport === "soccer" ? "not_read" : "unavailable"), book_count: book?.book_count || 0,
        ...(book?.books?.length ? { book_names: book.books.map((b) => b.book) } : {}),
        model_minus_book_pts: vs ? r4(vs.gap * 100) : null,
        hit_last5: c.last5 ? c.last5.hits + "/" + c.last5.games : null, hit_last10: c.last10 ? c.last10.hits + "/" + c.last10.games : null, hit_last20: c.history ? c.history.hits + "/" + c.history.games : null, hit_last50: c.last50 ? c.last50.hits + "/" + c.last50.games : null,
        // His average over the same games (side-free), for the site's props board (2026-12-13).
        avg_last5: num(c.last5?.average) ? c.last5.average : null, avg_last10: num(c.last10?.average) ? c.last10.average : null, avg_last20: num(c.history?.average) ? c.history.average : null,
        ...(c.swing ? { swing: c.swing.tag } : {}),
        rank_score: c.rank_score, basis: c.basis,
        ...(c.availability ? { availability: c.availability } : {}),
        ...(sleeperRec ? ((t) => (t ? { sleeper: t } : {}))(sleeperTag(sleeperRec, c.player_id, { gameId: g.game_id, stat: c.stat, now })) : {}),
        ...(histories.size ? outlierFor(g, c) : {}),
        // Pick'em apps (Sleeper, Dabble, ParlayPlay, DraftKings Pick6) on the
        // same player and stat: line only, never a price (2026-12-11).
        ...((a) => (a.length ? { pickem_apps: a } : {}))(appLinesFor(sources.reference?.pickem_lines, { player_name: c.player_name, stat: c.stat, start_utc: g.start_utc, threshold: c.threshold })),
        ...(wtag ? { weather: wtag } : {}),
      });
    }
  }
  return out;
}

// Safe overs for one ET day's games (default: today's games not started yet).
// One PrizePicks + injury read per league (shared two-minute cache), only to
// show the posted line and skip players listed out.
export async function slateSafeOvers(ctx, sport, { date = null, window = 10, minHits = null, stats = null, team = null, maxGames = MAX_GAMES } = {}) {
  const now = ctx.now(), load = recordLoader(ctx.sportsStore);
  const [status, people, model] = await Promise.all([load("status", { sport }).catch(() => null), load("players", { sport }).catch(() => null), load("model", { sport }).catch(() => null)]);
  const seasons = storedSeasons(status, sport, now);
  const recs = await Promise.all(seasons.map(async (season) => ({ rows: await load("player-games", { sport, season }).catch(() => null), games: await load("games", { sport, season }).catch(() => null) })));
  const rows = recs.flatMap((r) => unpackRows(r.rows)), allGames = recs.flatMap((r) => r.games?.games || []);
  const day = date || localDate(now, "America/New_York");
  const etDay = (x) => x.local_date || localDate(Date.parse(x.start_utc), "America/New_York");
  const pool = allGames.filter((x) => x.status === "scheduled" && Date.parse(x.start_utc) > now && etDay(x) === day && (!team || x.home_team === team || x.away_team === team))
    .sort((a, b) => a.start_utc.localeCompare(b.start_utc));
  const games = pool.slice(0, maxGames);
  let sources = null;
  try {
    sources = games.length ? await (ctx.loadPropSources || loadPropSources)({ sport, now, env: ctx.env || {}, parts: ["lines", "injuries"] }) : null;
  } catch {
    sources = null;
  }
  const lines = sources?.lines?.state === "ok" ? [...(sources.lines.lines || []), ...(sources.lines.goblin_lines || [])] : [];
  const sleeper = sport === "nfl" && games.length && sleeperOn(ctx.env || process.env) ? await load("sleeper", { sport }).catch(() => null) : null;
  const out = games.map((game) => gameSafeOvers({ sport, game, players: people?.players || [], rows, model, allGames, injuries: sources?.injuries || null, lines, now, window, minHits, stats, sleeper }));
  const res = { status, day, games: out, sources: { lines: sources?.lines?.state || (games.length ? "unavailable" : "no_games"), injuries: sources?.injuries?.state || (games.length ? "unavailable" : "no_games") } };
  // The first game of the day after the ones shown (lib/sports/mcp-slate.mjs).
  Object.defineProperty(res, "next_start_utc", { value: pool[games.length]?.start_utc || null });
  return res;
}

// The full game-day report for one ET day's games not started yet
// (lib/sports/game-day.mjs). Reads, all cached and shared with the other tools:
// PrizePicks lines, the injury report, the books' game lines (not NFL: the
// schedule carries them), NBA lineups, the MLB / soccer live context, and one
// Open-Meteo forecast for the outdoor NFL games. Never throws on a feed.
export async function slateGameDay(ctx, sport, { date = null, team = null, gameId = null, window = 10, minHits = null, oversPerGame = 5, maxGames = MAX_GAMES } = {}) {
  const now = ctx.now(), load = recordLoader(ctx.sportsStore);
  const [status, people, model] = await Promise.all([load("status", { sport }).catch(() => null), load("players", { sport }).catch(() => null), load("model", { sport }).catch(() => null)]);
  const seasons = storedSeasons(status, sport, now);
  const recs = await Promise.all(seasons.map(async (season) => ({ rows: await load("player-games", { sport, season }).catch(() => null), games: await load("games", { sport, season }).catch(() => null) })));
  const rows = recs.flatMap((r) => unpackRows(r.rows)), allGames = recs.flatMap((r) => r.games?.games || []);
  const day = date || localDate(now, "America/New_York");
  const etDay = (x) => x.local_date || localDate(Date.parse(x.start_utc), "America/New_York");
  const pool = allGames.filter((x) => x.status === "scheduled" && Date.parse(x.start_utc) > now && etDay(x) === day && (!team || x.home_team === team || x.away_team === team) && (!gameId || x.game_id === gameId))
    .sort((a, b) => a.start_utc.localeCompare(b.start_utc) || a.game_id.localeCompare(b.game_id));
  const games = pool.slice(0, maxGames);
  const out = { status, day, games: [], sources: {} };
  // The first game of the day after the ones shown (lib/sports/mcp-slate.mjs).
  Object.defineProperty(out, "next_start_utc", { value: pool[games.length]?.start_utc || null });
  if (!games.length) return out;
  const leagues = sport === "soccer" ? [...new Set(games.map((x) => x.league).filter(Boolean))] : null;
  const parts = ["lines", "injuries", ...(sport !== "nfl" ? ["reference", "game_lines"] : []), ...(sport === "nba" ? ["lineups"] : [])];
  let src = null;
  try { src = await (ctx.loadPropSources || loadPropSources)({ sport, now, env: ctx.env || {}, parts, ...(leagues?.length ? { leagues } : {}) }); } catch { src = null; }
  const { teamCode } = await import("../sports/prop-sources.mjs");
  const reports = (src?.injuries?.reports || []).map((r) => ({ ...r, code: teamCode(r.team, sport) || r.team }));
  const soccerTeams = sport === "soccer" ? people?.teams || null : null;
  const toCodes = (x) => {
    if (!soccerTeams) return x;
    const home = soccerTeamByName(soccerTeams, x.home_team, x.league), away = soccerTeamByName(soccerTeams, x.away_team, x.league);
    return home && away ? { ...x, home_team: home, away_team: away } : null;
  };
  const gameLines = (src?.reference?.game_lines || []).map(toCodes).filter(Boolean);
  const liveLineOf = (game) => gameLines.find((x) => lineMatchesGame(x, game, sport)) || null;
  const liveLines = gameLines.length ? (game) => {
    const l = liveLineOf(game);
    return l && num(l.total) && num(l.home_margin) ? { total: l.total, home_margin: l.home_margin, source: "sportsbooks", books: l.books, observed_utc: l.observed_utc, ...(l.book ? { book: l.book } : {}),
      ...(l.margin_from ? { margin_from: l.margin_from } : {}), ...(l.run_line != null ? { run_line: l.run_line } : {}) } : null;
  } : null;
  const nflReport = sport === "nfl" ? await load("injuries", { sport: "nfl" }).catch(() => null) : null;
  const nflSleeper = sport === "nfl" && sleeperOn(ctx.env || process.env) ? await load("sleeper", { sport: "nfl" }).catch(() => null) : null;
  const stored = await storedGamesFor(ctx, sport, new Set(games.map((x) => x.game_id)));
  const live = await liveContext(ctx, sport, stored);
  // The hourly scan's tracked weather (lib/sports/weather-track.mjs) wins; the
  // one-off kickoff forecast is read only for NFL games it has not read yet.
  const wRec = WEATHER_SPORTS.includes(sport) && weatherOn(ctx.env || process.env) ? await load("weather", { sport }).catch(() => null) : null;
  const untracked = games.filter((x) => !wRec?.games?.[x.game_id]?.now);
  const wx = sport === "nfl" && untracked.length ? await (ctx.nflWeather || nflWeather)(untracked, { now }) : null;
  const hist = day >= LINE_HISTORY_START ? await loadLineHistory(ctx.sportsStore, sport, day).catch(() => null) : null;
  const lines = src?.lines?.state === "ok" ? [...(src.lines.lines || []), ...(src.lines.goblin_lines || [])] : [];
  for (const game of games) {
    const view = await leagueView("game", { store: ctx.sportsStore, sport, query: { id: game.game_id }, now, liveLines, load, env: ctx.env || process.env }).catch(() => null);
    const l = sport === "nfl" ? null : liveLineOf(game);
    const prices = sport === "nfl" ? game.lines?.prices || null : l?.book?.ml ? { home_ml: l.book.ml.home, away_ml: l.book.ml.away, ...(l.book.ml.draw != null ? { draw_ml: l.book.ml.draw } : {}) } : null;
    const oddsSource = sport === "nfl" ? (game.lines ? "nflverse schedule (consensus line)" : "none") : l ? "sportsbooks" : view?.team_bets?.forecast?.market ? "archived sportsbook line" : "none";
    const official = sport === "nfl" && nflReport ? Object.fromEntries([game.away_team, game.home_team].map((code) => [code, (nflReport.reports || []).filter((r) => r.team === code && r.game_status && r.game_status !== "not listed")])) : null;
    const overs = gameSafeOvers({ sport, game, players: people?.players || [], rows, model, allGames, injuries: src?.injuries || null, lines, now, window, minHits, matchup: view?.matchup || null, sleeper: nflSleeper });
    out.games.push(gameDayCard({
      sport, game: { ...game, ...(stored.find((y) => y.game_id === game.game_id) || {}) }, view, prices, oddsSource, books: l?.books ?? null, reports, official,
      lineups: sport === "nba" ? slateLineups(src?.lineups?.teams, game) : null, context: live?.games?.[game.game_id] || null,
      weather: wx?.games?.[game.game_id] || null, weatherResearch: NFL_WEATHER_TOTALS, overs,
      lineMoves: hist?.games?.[game.game_id] ? gameLinesView(hist.games[game.game_id]) : null, oversPerGame, window,
    }));
  }
  // The props scan's saved Haiku paragraph per game (lib/sports/ai-notes.mjs,
  // 2026-12-10): read only, no AI here. One written from an earlier read of
  // the feeds (within 3 hours) comes back marked stale.
  if (aiNotesOn(ctx.env || process.env)) {
    const notes = await loadNotes(load, sport);
    for (const c of out.games) { const n = noteFor(notes, gameItem(sport, c), { now, staleMs: AI_NOTES.staleHours * 3600e3 }); if (n) c.ai_note = n; }
  }
  out.sources = {
    lines: src?.lines?.state || "unavailable", injuries: src?.injuries?.state || "unavailable", injury_report_utc: src?.injuries?.observed_utc || null,
    ...(sport !== "nfl" ? { game_lines: src?.reference?.game_lines_state || src?.reference?.state || "unavailable" } : { game_lines: "nflverse schedule", official_report_week: nflReport?.week ?? null }),
    ...(sport === "nba" ? { lineups: src?.lineups?.state || "unavailable" } : {}),
    ...(sport === "mlb" || sport === "soccer" ? { game_context: live?.state || "stored" } : {}),
    ...(sport === "nfl" ? { weather: untracked.length ? wx?.state || "none" : "tracked" } : {}),
    ...(wRec ? { weather_tracked: games.length - untracked.length } : {}),
  };
  return out;
}

// The chance a pick gets for building and pricing, and where it came from.
function chanceOf(c, source) {
  if (source !== "model" && num(c.book_chance)) return { chance: c.book_chance, source: "book" };
  if (source !== "book" && num(c.model_chance) && !c.real_lines_trailing) return { chance: c.model_chance, source: "model" };
  return null;
}

// Expected return per $1 at independent chances (power / flex payout table).
function evIndependent(ps, payouts) {
  const dist = poissonBinomial(ps);
  return dist.reduce((a, p, k) => a + p * (payouts[k] || 0), 0) - 1;
}

// Best `top` combinations of `n` picks: a beam over the picks sorted by chance,
// one pick per player, one per game unless same-game picks are allowed.
export function bestCombos(pool, { n, payouts, allowSameGame = false, width = 400, top = 5 }) {
  const sorted = pool.slice().sort((a, b) => b.p - a.p).slice(0, 80);
  let beams = [{ idx: -1, picks: [], score: 1 }];
  for (let step = 0; step < n; step++) {
    const next = [];
    for (const b of beams) {
      const players = new Set(b.picks.map((x) => x.c.player_id)), games = new Set(b.picks.map((x) => x.c.game_id));
      for (let i = b.idx + 1; i < sorted.length; i++) {
        const x = sorted[i];
        if (players.has(x.c.player_id) || (!allowSameGame && games.has(x.c.game_id))) continue;
        next.push({ idx: i, picks: [...b.picks, x], score: b.score * x.p });
      }
    }
    next.sort((a, b) => b.score - a.score);
    beams = next.slice(0, width);
    if (!beams.length) return [];
  }
  return beams.map((b) => ({ picks: b.picks, ev: evIndependent(b.picks.map((x) => x.p), payouts) }))
    .sort((a, b) => b.ev - a.ev).slice(0, top);
}

// The PropLine NBA lineups that belong to one stored game (2026-12-03). The feed
// lists each team's most recent confirmed lineup, which before tonight's lineup
// is posted is the team's previous game; a team-only match showed yesterday's
// lineup as tonight's. A lineup counts only when it was updated from 12 hours
// before the start to 3 hours after it; when both teams have one from the same
// PropLine event, that event wins.
export function slateLineups(teams, game) {
  const start = Date.parse(game?.start_utc);
  const fits = (t) => { const u = Date.parse(t?.updated_utc); return Number.isFinite(u) && Number.isFinite(start) && u > start - 12 * 3600e3 && u <= start + 3 * 3600e3; };
  const of = (code) => (Array.isArray(teams) ? teams : []).filter((t) => t && t.team === code && fits(t))
    .sort((a, b) => Date.parse(b.updated_utc) - Date.parse(a.updated_utc));
  const away = of(game?.away_team), home = of(game?.home_team);
  const shared = away.find((a) => home.some((h) => h.event_id === a.event_id))?.event_id;
  const pick = (list) => (shared ? list.find((t) => t.event_id === shared) : list[0]) || null;
  return { [game?.away_team]: pick(away), [game?.home_team]: pick(home) };
}

// Kelly stake over a discrete set of outcomes [{ p, R }] (R = gross return per
// $1 staked). Maximises the expected log growth; 0 when the entry loses money.
export function kellyFraction(outcomes) {
  const ev = outcomes.reduce((a, o) => a + o.p * o.R, 0) - 1;
  if (!(ev > 0)) return { full: 0, ev: r4(ev), growth: 0 };
  const minR = Math.min(...outcomes.map((o) => o.R));
  const cap = minR < 1 ? Math.min(1, 1 / (1 - minR)) - 1e-9 : 1;
  const G = (f) => outcomes.reduce((a, o) => a + (o.p > 0 ? o.p * Math.log(1 + f * (o.R - 1)) : 0), 0);
  let lo = 0, hi = cap;
  for (let i = 0; i < 200; i++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    if (G(m1) < G(m2)) lo = m1; else hi = m2;
  }
  const f = (lo + hi) / 2;
  return { full: r4(f), ev: r4(ev), growth: r4(G(f)) };
}

function entryOutcomes({ format, payouts, chances, parlayOdds }) {
  const n = chances.length;
  if (format === "parlay") {
    const p = chances.reduce((a, b) => a * b, 1);
    return [{ p, R: parlayOdds }, { p: 1 - p, R: 0 }];
  }
  return poissonBinomial(chances).map((p, k) => ({ p, R: payouts[k] || 0, hits: k })).filter((o) => o.p > 0 || o.hits === n);
}

export function sportsMoreTools({ fail, envelope, boundedJson, ToolError }) {
  const { g, loadStatus, done } = sportsKit({ fail, envelope, boundedJson, ToolError });

  return [
    {
      name: "sports_get_board",
      title: "Sports: today's prop board",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: every current PrizePicks line for a slate (games within `hours`, default 36, at most 14 games) matched to stored players, each with the model's chance (and quality), the sportsbooks' no-vig chance where they price it (`anchored`: no book posts that exact line; NBA counts tight Kalshi ladders), the gap in points, his hit rate in his last 5 to 50 games with his team (hit_last5..hit_last50; `swing` steady/swingy) and the board's rank score. Sort by `best` (book chance, else model), `model`, `book`, `gap` or `rank`; filter by stat, side, team, player, min chance. `real_lines_trailing`: model no better than a coin flip on real lines. NFL / NBA: Sleeper news as `sleeper`. `outlier_book`: one book far off the rest, our model with the rest. `pickem_apps`: Sleeper, Dabble, ParlayPlay, Pick6 lines (never priced). Questionable players' lines carry `availability`; NBA `STAR_NO_LINES` names a top regular with no line. Feeds sports_build_entry and sports_evaluate_entry. Read-only (two-minute cache).",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          hours: { type: "number", minimum: 1, maximum: 72, description: "Games starting within this many hours. Default 36." },
          sort: { type: "string", enum: ["best", "model", "book", "gap", "rank"], description: "Default best." },
          stat: { type: "string", enum: STATS },
          side: { type: "string", enum: ["over", "under"] },
          team: { type: "string", pattern: "^[A-Za-z0-9]{2,9}$" },
          player_id: ID,
          min_chance: { type: "number", minimum: 0, maximum: 1, description: "Only lines whose best chance is at least this." },
          book_priced_only: { type: "boolean", description: "Only lines the sportsbooks price." },
          include_goblins: { type: "boolean", description: "NBA: include Goblin 👺 More lines, a lower line that pays less (default false)." },
          include_demons: { type: "boolean", description: "NBA: include Demon 😈 More lines, a higher line that pays more (default false)." },
          limit: { type: "integer", minimum: 1, maximum: 150, description: "Default 40." },
          fresh: FRESH,
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const saved = await fromSavedSlate(ctx, args.sport, args.fresh, (rec, now) => boardFromSlate(rec, { now, hours: args.hours || 36 }));
        const B = saved?.data || await guarded(g, () => slateBoard(ctx, args.sport, { hours: args.hours || 36 }));
        const team = args.team ? String(args.team).toLowerCase() : null;
        const best = (c) => (num(c.book_chance) ? c.book_chance : c.model_chance);
        let list = B.candidates.filter((c) => (!args.stat || c.stat === args.stat) && (!args.side || c.side === args.side) && (!team || c.team === team) &&
          (!args.player_id || c.player_id === String(args.player_id).toLowerCase()) && (args.include_goblins || c.offer_type !== "goblin") && (args.include_demons || c.offer_type !== "demon") &&
          (!args.book_priced_only || num(c.book_chance)) && (args.min_chance == null || best(c) >= args.min_chance));
        const key = { best, model: (c) => c.model_chance, book: (c) => c.book_chance, gap: (c) => c.model_minus_book_pts, rank: (c) => c.rank_score }[args.sort || "best"];
        list = list.sort((a, b) => (key(b) ?? -1e9) - (key(a) ?? -1e9));
        const warnings = saved ? [saved.warning] : [];
        if (B.sources.lines === "no_games") warnings.push(`NO_GAMES: no stored ${args.sport.toUpperCase()} game starts within ${args.hours || 36} hours.`);
        else if (B.sources.lines !== "ok") warnings.push("NO_LINES: the PrizePicks line feed is not available right now (" + B.sources.lines + ").");
        if (B.sources.injuries && B.sources.injuries !== "ok") warnings.push("NO_INJURY_REPORT: lines are ranked only once a current injury report is read; games wait until then.");
        if (args.sport !== "soccer" && B.sources.books && B.sources.books !== "ok") warnings.push("NO_BOOK_PRICES: the sportsbook price feed is not available; only the model's chance is shown.");
        if (args.sport === "nfl") warnings.push("NFL_MODEL: on real NFL PrizePicks lines the model scored worse than a coin flip; lean on the books' chance (the NFL board picks by the books).");
        const big = list.filter((c) => c.model_minus_book_pts != null && Math.abs(c.model_minus_book_pts) >= BOOK_GAP * 100).length;
        if (big) warnings.push(`BOOK_DISAGREES: on ${big} line(s) the model and the books are ${Math.round(BOOK_GAP * 100)}+ points apart; the books usually know something the box scores do not.`);
        const shaky = list.filter((c) => c.availability);
        if (shaky.length) warnings.push(`QUESTIONABLE: ${shaky.length} line(s) are on players listed questionable, day-to-day or on a minutes limit (${[...new Set(shaky.map((c) => c.player_name))].slice(0, 8).join(", ")}). They are shown with \`availability\`; the scan never issues one as a pick. Check the news before using one.`);
        for (const x of B.stars_missing.filter((x) => !team || x.team === team).slice(0, 6)) warnings.push(`STAR_NO_LINES: ${x.name} (${x.team.toUpperCase()}) has no line on the board: ${x.why}.`);
        const wxGames = B.games.filter((x) => x.weather);
        if (wxGames.length) warnings.push(`WEATHER: ${wxGames.map((x) => x.matchup.toUpperCase() + " (" + x.weather.text + ")").join("; ")}; those lines carry \`weather\`. Player forecasts do not read rain or snow; see sports_weather for past weather games.`);
        return done(ctx, "sports_get_board", { page: `/?tab=sports-${args.sport}` }, B.status, {
          sport: args.sport, sources: B.sources, ...(saved ? { served_from: saved.served } : {}), games: B.games, total_lines: list.length,
          ...(B.stars_missing.length ? { stars_without_lines: B.stars_missing } : {}),
          lines: list.slice(0, args.limit || 40),
          data_check: dataCheck(B.status, ctx.now()),
        }, warnings, ["Chances are for one pick on its own; an entry's chance comes from sports_evaluate_entry, which prices same-game picks with measured links.",
          saved ? "PrizePicks lines move; a line here is from the props scan's read (served_from.saved_utc); fresh: true reads the feed now." : "PrizePicks lines move; a line here is the feed's latest within ten minutes."]);
      },
    },
    {
      name: "sports_safe_overs",
      title: "Sports: safe overs for the day",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: every player on one day's slate (ET; default today, games not started) with the over line he cleared in his last `window` games (default 10) with his team, needing `min_hits` of them (default all): made 4+ threes in each of his last 10 gives over 3.5 threes. No posted line needed; check your app. Each line: how often he cleared it in his last 5, 10, 20 and 50 games, his typical game, the model's chance of the over and the PrizePicks line when posted; `also` lists his next three stats in one string each. A player's best line scores his last-50 clear rate (small samples discounted) times how close the line sits to his typical game, so a line far below it ranks low. `say` reads each in one sentence. Skips players listed out or doubtful; flags questionable. `all_lines` returns every stat in full. Research only: a line cleared every game is not a good price; check the odds' breakeven. Read-only: one PrizePicks and injury read (cached).",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "ET game date, YYYY-MM-DD. Default today." },
          window: { type: "integer", enum: [5, 10, 20], description: "Last N games with his team. Default 10." },
          min_hits: { type: "integer", minimum: 1, maximum: 20, description: "Games of the window he must clear. Default: all of them." },
          stat: { type: "string", enum: STATS },
          team: { type: "string", pattern: "^[A-Za-z0-9]{2,9}$" },
          player_id: ID,
          all_lines: { type: "boolean", description: "Every stat's safe line per player, not only the best one." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Players returned. Default 60." },
          offset: { type: "integer", minimum: 0, maximum: 1000, description: "Skip this many players (for the next page)." },
          fresh: FRESH,
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const window = args.window || 10;
        if (args.min_hits && args.min_hits > window) fail("INVALID_INPUT", "min_hits cannot be more than window");
        const team = args.team ? String(args.team).toLowerCase() : null;
        const stats = args.stat ? [args.stat] : null;
        if (args.stat && !safeStats(args.sport).includes(args.stat)) fail("INVALID_INPUT", `No safe over for ${args.stat}: main and combo stats only`);
        const saved = await fromSavedSlate(ctx, args.sport, args.fresh, (rec, now) => safeOversFromSlate(rec, { now, date: args.date || null, window, minHits: args.min_hits || null, stats, team }));
        const S = saved?.data || await guarded(g, () => slateSafeOvers(ctx, args.sport, { date: args.date || null, window, minHits: args.min_hits || null, stats, team }));
        const pid = args.player_id ? String(args.player_id).toLowerCase() : null;
        const players = S.games.flatMap((x) => x.players.map((p) => ({ ...p, matchup: x.matchup, start_utc: x.start_utc })))
          .filter((p) => (!pid || p.player_id === pid) && (!team || p.team === team))
          .sort((a, b) => b.best.score - a.best.score || a.player_id.localeCompare(b.player_id));
        // Compact: the reply stays under the MCP size limit with 60 players.
        const short = (l) => ({ stat: l.stat, line: l.line, typical: l.typical, cleared: l.cleared, model_chance: l.model_chance, ...(l.model_trailing ? { model_trailing: true } : {}),
          ...(l.prizepicks_line != null ? { prizepicks_line: l.prizepicks_line, cleared_prizepicks_line: l.cleared_prizepicks_line } : {}), ...(l.prizepicks_goblin != null ? { prizepicks_goblin: l.prizepicks_goblin } : {}), score: l.score });
        const view = (p) => ({
          player: p.name, player_id: p.player_id, team: p.team, opponent: p.opponent, status: p.status,
          ...(p.availability_risk ? { availability_risk: p.availability_risk } : {}),
          take: `over ${p.best.line} ${p.best.stat_label.toLowerCase()}`, say: safeOverSentence(p, p.best, { window }), best: short(p.best),
          // His other stats' safe lines, one short string each (best first),
          // so a book's posted line for any stat can be checked against it.
          also: p.lines.slice(1, args.all_lines ? undefined : 4).map((l) => `over ${l.line} ${statShort(args.sport, l.stat)} (${SAFE_SHOW.map((n) => l.cleared["last" + n]).join(", ")}${l.model_chance != null ? `; model ${Math.round(l.model_chance * 100)}%` : ""}${l.prizepicks_line != null ? `; PrizePicks ${l.prizepicks_line}` : ""})`),
          ...(args.all_lines ? { other_lines: p.lines.slice(1).map(short) } : {}),
        });
        const from = args.offset || 0, list = players.slice(from, from + (args.limit || 60)).map(view);
        const warnings = saved ? [saved.warning] : [];
        if (!S.games.length) warnings.push(`NO_GAMES: no ${args.sport.toUpperCase()} game left to start on ${S.day} (ET).`);
        if (players.length > from + list.length) warnings.push(`MORE_PLAYERS: ${players.length - from - list.length} more players; call again with offset ${from + list.length}.`);
        if (S.games.length && S.sources.injuries !== "ok") warnings.push("NO_INJURY_REPORT: the injury report could not be read (" + S.sources.injuries + "); players listed out are not skipped. Check who plays.");
        if (S.games.length && S.sources.lines !== "ok") warnings.push("NO_LINES: the PrizePicks feed is not available (" + S.sources.lines + "); posted lines are not shown.");
        if (list.some((x) => x.best.model_trailing)) warnings.push("REAL_LINES: some model chances are for stats that score no better than a coin flip on real PrizePicks lines; lean on the clear counts and the book's price.");
        warnings.push("NOT_A_PRICE: a line he cleared every game is usually posted, if at all, as a Goblin or alt line at a low payout; it is worth taking only if its chance beats the price's breakeven (-300 needs 75%, -500 needs 83%).");
        const skipped = {};
        for (const x of S.games) for (const [k, v] of Object.entries(x.skipped)) skipped[k] = (skipped[k] || 0) + v;
        return done(ctx, "sports_safe_overs", { page: `/?tab=sports-${args.sport}` }, S.status, {
          sport: args.sport, day: S.day, rule: { window, min_hits: args.min_hits || window, version: SAFE_OVERS_VERSION }, sources: S.sources, ...(saved ? { served_from: saved.served } : {}),
          games: S.games.map((x) => ({ game_id: x.game_id, matchup: x.matchup, start_utc: x.start_utc, players: x.players.length })),
          total_players: players.length, offset: from, next_offset: players.length > from + list.length ? from + list.length : null, skipped, players: list,
          data_check: dataCheck(S.status, ctx.now()),
        }, warnings, ["Clear counts use games with his current team only; a role change (trade, injury return, new starter) can make an old floor wrong.", "The model chance is for the safe line itself, from the same stat model as the board."], { maxItems: 100 });
      },
    },
    {
      name: "sports_game_day",
      title: "Sports: full game-day report",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the full pre-game report for one day's games (ET; default today, not started), each with its reasons: moneyline (posted American odds, the books' no-vig chance, the team model's chance), spread and total (books vs model), Kalshi's winner price, a `lean` only where the model beats the books by 3+ points on a market it passed its held-out check on (else it says no edge), who is out or questionable (ESPN; NFL also the official report; NBA confirmed lineups; MLB probable starters), weather (outdoor games: the hourly tracked forecast, NFL rain / snow / wind / cold vs totals since 2010, each team's record in that weather; NBA indoors), rest, form and ranks, opening-vs-now line moves, and the top `overs` players' safe over lines (cleared counts, model chance, posted PrizePicks line, the opponent's defense against his position). `text` per game and `share_text` are plain lines ready to paste. Research only. Read-only: cached feeds plus one weather read for untracked outdoor NFL games.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "ET game date, YYYY-MM-DD. Default today." },
          team: { type: "string", pattern: "^[A-Za-z0-9]{2,9}$" },
          game_id: ID,
          overs: { type: "integer", minimum: 0, maximum: 12, description: "Player overs per game. Default 5." },
          window: { type: "integer", enum: [5, 10, 20], description: "Last N games for the safe overs. Default 10." },
          limit: { type: "integer", minimum: 1, maximum: 14, description: "Games per reply. Default 4." },
          offset: { type: "integer", minimum: 0, maximum: 14 },
          text_only: { type: "boolean", description: "Return only the plain report (share_text) and the game list." },
          fresh: FRESH,
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const window = args.window || 10, oversPerGame = args.overs ?? 5;
        const gdArgs = { date: args.date || null, team: args.team ? String(args.team).toLowerCase() : null, gameId: args.game_id ? String(args.game_id).toLowerCase() : null, window, oversPerGame };
        const saved = await fromSavedSlate(ctx, args.sport, args.fresh, (rec, now) => gameDayFromSlate(rec, { now, ...gdArgs }));
        const G = saved?.data || await guarded(g, () => slateGameDay(ctx, args.sport, gdArgs));
        const from = args.offset || 0, lim = args.limit || 4;
        const page = G.games.slice(from, from + lim);
        const head = `${args.sport.toUpperCase()} game day, ${G.day} (ET): ${G.games.length} game${G.games.length === 1 ? "" : "s"}${G.games.length > page.length ? `, games ${from + 1}-${from + page.length} here` : ""}.`;
        const share_text = [head, ...page.map((c) => c.text + (c.ai_note && !c.ai_note.stale ? "\nIn short: " + c.ai_note.text : "")), SHARE_FOOTER].join("\n\n");
        const warnings = saved ? [saved.warning] : [];
        const staleNotes = page.filter((c) => c.ai_note?.stale).length;
        if (staleNotes) warnings.push(`AI_NOTE_STALE: ${staleNotes} game${staleNotes === 1 ? "'s" : "s'"} ai_note was written from an earlier read of the feeds (written_utc); the numbers in the report are newer.`);
        if (!G.games.length) warnings.push(`NO_GAMES: no ${args.sport.toUpperCase()} game left to start on ${G.day} (ET).`);
        if (G.games.length > from + page.length) warnings.push(`MORE_GAMES: ${G.games.length - from - page.length} more games; call again with offset ${from + page.length}.`);
        if (G.games.length && args.sport !== "soccer" && G.sources.injuries !== "ok") warnings.push("NO_INJURY_REPORT: the injury report could not be read (" + G.sources.injuries + "); players listed out are not removed. Check who plays.");
        if (G.games.length && args.sport !== "nfl" && G.sources.game_lines !== "ok") warnings.push("NO_BOOK_LINES: the sportsbook game-line feed answered " + G.sources.game_lines + "; odds come from archived lines or the team model alone.");
        else {
          const unpriced = page.filter((c) => !Object.entries(c.odds?.moneyline || {}).some(([k, v]) => k !== "check" && v?.american != null));
          if (unpriced.length) warnings.push("NO_BOOK_LINES: no posted moneyline for " + unpriced.map((c) => c.matchup).join(", ") + "; those odds are the team model's alone.");
        }
        if (args.sport === "nfl" && G.games.some((c) => c.weather?.where === "outdoors" && !c.weather?.tracked) && !["ok", "tracked"].includes(G.sources.weather)) warnings.push("NO_WEATHER: the kickoff forecast could not be read (" + G.sources.weather + "); check the weather for outdoor games.");
        const wet = page.filter((c) => c.weather?.tag);
        if (wet.length) warnings.push(`WEATHER: ${wet.map((c) => c.matchup + " (" + c.weather.tag.text + ")").join("; ")}. See sports_weather for each team\u2019s and player\u2019s past weather games.`);
        if (page.some((c) => c.player_overs.some((p) => p.line.model_chance == null))) warnings.push("NO_MODEL_CHANCE: some overs have no model chance (stat not modeled or model stale); rely on the clear counts.");
        warnings.push("NOT_A_PRICE: a chance is not a bet by itself; compare it with the price's breakeven (-110 needs 52.4%, -300 needs 75%). Lines move and players are scratched up to game time.");
        const games = G.games.map((c) => ({ game_id: c.game_id, matchup: c.matchup, start_et: c.start_et }));
        return done(ctx, "sports_game_day", { page: `/?tab=sports-${args.sport}` }, G.status, {
          sport: args.sport, day: G.day, version: GAME_DAY_VERSION, sources: G.sources, ...(saved ? { served_from: saved.served } : {}), games, total_games: G.games.length, offset: from,
          next_offset: G.games.length > from + page.length ? from + page.length : null,
          ...(args.text_only ? {} : { report: page.map(({ text, ...c }) => c) }),
          share_text,
          data_check: dataCheck(G.status, ctx.now()),
        }, warnings, ["A lean needs the model to beat the books by 3+ points on a market whose chances passed the held-out check; the books are usually the better forecaster.", "Safe overs use games with the player's current team only.", "Weather reasoning (NFL) is measured on nflverse game-time weather since 2010; a forecast can change.", "ai_note: " + AI_NOTE_LABEL], { maxItems: 60, maxString: 16000 });
      },
    },
    {
      name: "sports_weather",
      title: "Sports: game-day weather and weather splits",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: game-day weather for outdoor NFL, MLB and soccer games, and how teams and players did in past weather games. The hourly props scan tracks each outdoor game from 7 days out (MLB 3, soccer 4): rain chance and amount, snow, wind, gusts and temperature from an hour before to three after the start, from Open-Meteo (4 models) and the US National Weather Service; its alerts; Kalshi / Polymarket city weather markets as a whole-day check; then what fell. game_id: the read, its trend, a weather-adjusted NFL total (history read), both teams' splits (record, points, vs the closing total and spread in rain, snow, wind, cold vs normal outdoor games) and key players' averages by weather. team or player_id: their splits. None: tracked games, worst weather first. NFL adds the 2010-2026 table. Context only: no forecast reads rain or snow. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT, game_id: ID, player_id: ID,
          team: { type: "string", pattern: "^[A-Za-z0-9-]{1,12}$", description: "Our team code: that team's weather splits." },
          limit: { type: "integer", minimum: 1, maximum: 40, description: "Games in the slate list. Default 20." },
        },
        required: ["sport"], additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const status = await loadStatus(ctx, args.sport), env = ctx.env || process.env;
        const page = { page: `/?tab=sports-${args.sport}` };
        const query = { game: args.game_id || null, team: args.team || null, player: args.player_id || null };
        const view = await guarded(g, () => leagueView("weather", { store: ctx.sportsStore, sport: args.sport, query, now: ctx.now(), env }));
        if (view?.error) fail("INVALID_INPUT", "Check the game_id, team or player_id.");
        const warnings = [];
        if (view.state === "off") return done(ctx, "sports_weather", page, status, view, ["OFF: game-day weather is switched off (SPORTS_WEATHER)."]);
        if (view.state === "indoors") return done(ctx, "sports_weather", page, status, view, ["INDOORS: NBA games are played indoors."]);
        if (view.state === "not_found") return done(ctx, "sports_weather", page, status, view, ["NOT_FOUND: " + view.message]);
        const results = { ...view };
        if (Array.isArray(results.games)) { results.games = results.games.slice(0, args.limit || 20); if (view.games.length > results.games.length) warnings.push(`MORE_GAMES: ${view.games.length - results.games.length} more tracked games.`); }
        if (!view.as_of) warnings.push("NOT_TRACKED_YET: the hourly props scan writes the weather record on its next run for outdoor games inside their window.");
        if (view.weather?.state === "none") warnings.push("NO_FORECAST_YET: " + (view.weather.read?.[0] || "this game has no tracked read yet."));
        if (view.weather?.forecast?.agreement === "split") warnings.push("SOURCES_SPLIT: the weather sources disagree on rain for this game; read again closer to the start.");
        if (view.weather?.alerts?.length) warnings.push("ALERT: " + view.weather.alerts.map((a) => a.event).join(", ") + ".");
        const few = [...(view.teams || []), ...(view.team ? [view.team] : [])].some((t) => Object.values(t.splits || {}).some((x) => x.few));
        if (few) warnings.push(`FEW_GAMES: splits under ${SPLIT_RULES.fewGames} games are marked few; one team's weather games are a small sample.`);
        return done(ctx, "sports_weather", page, status, results, warnings,
          ["Splits are plain averages of past games in that weather, not adjusted for opponent, season or injuries; the 2010-2026 table is the measured read.", "NFL past weather is nflverse's kickoff weather; 2026 files carry no wind or temperature, so 2026 games count for rain and snow only.", "A weather-adjusted total is a history read, never a pick."],
          { updatedAt: view.as_of || null, maxItems: 40, maxString: 4000 });
      },
    },
    {
      name: "sports_build_entry",
      title: "Sports: build the best entry",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: from today's board (sports_get_board), the best 2-6 pick power or flex entries for the payout table the app shows, ranked by expected return. Each pick uses the books' no-vig chance where they price it, else the model's (`chance_source`); a model chance whose stat trails a coin flip on real PrizePicks lines is never used. One pick per player and, unless `allow_same_game`, per game. The top entries are then checked exactly as sports_evaluate_entry does (same-game links, ev_check, parlay_check at book and model chances, breakeven multiplier) and come back with a Pick Builder link. Nothing is saved or placed and nothing is added to the payout log (use sports_evaluate_entry on the entry you play).",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          picks: { type: "integer", minimum: 2, maximum: 6 },
          format: { type: "string", enum: ["power", "flex"] },
          payouts: PAYOUTS,
          operator: { type: "string", enum: [...OPERATORS] },
          stake: { type: "number", minimum: 0.01, maximum: 100000, description: "Paper stake for the dollar figures. Default 10." },
          chance_source: CHANCE_SOURCE,
          allow_same_game: { type: "boolean", description: "Allow two picks from one game (priced only with measured links). Default false." },
          stats: { type: "array", maxItems: 12, items: { type: "string", enum: STATS }, description: "Only these stats." },
          side: { type: "string", enum: ["over", "under"] },
          exclude_players: { type: "array", maxItems: 30, items: ID },
          include_goblins: { type: "boolean", description: "NBA: allow Goblin 👺 More lines (only if the app pays them at the same table)." },
          include_demons: { type: "boolean", description: "NBA: allow Demon 😈 More lines (only if the app pays them at the same table)." },
          min_chance: { type: "number", minimum: 0, maximum: 1, description: "Only picks at or above this chance." },
          hours: { type: "number", minimum: 1, maximum: 72 },
          top: { type: "integer", minimum: 1, maximum: 5, description: "How many entries to check exactly. Default 3." },
          fresh: FRESH,
        },
        required: ["sport", "picks", "format", "payouts"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const n = args.picks, payouts = Object.fromEntries(Object.entries(args.payouts).map(([k, v]) => [Number(k), v]));
        if (!(payouts[n] > 0)) fail("INVALID_INPUT", `payouts needs the ${n}-hit multiplier (e.g. {"${n}": ...})`);
        const source = args.chance_source || "book_then_model";
        const saved = await fromSavedSlate(ctx, args.sport, args.fresh, (rec, now) => boardFromSlate(rec, { now, hours: args.hours || 36 }));
        const B = saved?.data || await guarded(g, () => slateBoard(ctx, args.sport, { hours: args.hours || 36 }));
        const skip = new Set((args.exclude_players || []).map((x) => String(x).toLowerCase()));
        const pool = [], leftOut = new Set();
        for (const c of B.candidates) {
          if (c.availability) { leftOut.add(c.player_name); continue; }
          if (skip.has(c.player_id) || (args.stats?.length && !args.stats.includes(c.stat)) || (args.side && c.side !== args.side) || (c.offer_type === "goblin" ? !args.include_goblins : c.offer_type === "demon" ? !args.include_demons : c.offer_type !== "standard")) continue;
          const ch = chanceOf(c, source);
          if (!ch || (args.min_chance != null && ch.chance < args.min_chance)) continue;
          pool.push({ c, p: ch.chance, source: ch.source });
        }
        const warnings = saved ? [saved.warning] : [];
        if (B.sources.lines !== "ok") warnings.push("NO_LINES: the PrizePicks line feed is not available right now (" + B.sources.lines + ").");
        if (leftOut.size) warnings.push(`QUESTIONABLE_LEFT_OUT: lines on ${[...leftOut].slice(0, 8).join(", ")} (listed questionable or day-to-day) are on the board but not used here. Check one with sports_evaluate_entry once he is confirmed.`);
        const combos = bestCombos(pool, { n, payouts, allowSameGame: !!args.allow_same_game, top: Math.max(args.top || 3, 5) });
        if (!combos.length) {
          warnings.push(`NOT_ENOUGH_PICKS: ${pool.length} line(s) have a usable chance; ${n} from different ${args.allow_same_game ? "players" : "games"} are needed.`);
          return done(ctx, "sports_build_entry", { page: "/?tab=sports-pick-builder", saves: false }, B.status, { pool: pool.length, entries: [], sources: B.sources, ...(saved ? { served_from: saved.served } : {}) }, warnings);
        }
        const load = recordLoader(ctx.sportsStore), now = ctx.now();
        const injuries = B.injuries ? { [args.sport]: B.injuries } : null;
        const entries = [];
        for (const combo of combos.slice(0, args.top || 3)) {
          const legs = combo.picks.map((x) => ({ sport: args.sport, player_id: x.c.player_id, game_id: x.c.game_id, stat: x.c.stat, side: x.c.side, threshold: x.c.threshold,
            ...(x.c.offer_type !== "standard" ? { offer_type: x.c.offer_type } : {}), price: null, probability: x.p, probability_source: x.source }));
          const body = { legs, operator: args.operator || "prizepicks", format: args.format, stake: args.stake || 10, payouts: args.payouts };
          let ev = await guarded(g, () => evaluateEntry({ load, body, now, injuries }));
          ev = await guarded(g, () => withBookCheck({ load, ev, book: combo.picks.map((x) => x.c.book_chance) }));
          const E = ev.evaluation || {};
          entries.push({
            expected_roi_if_unrelated: r4(combo.ev),
            expected_roi: E.expected_roi ?? null, chance_all_hit: E.joint_probability ?? null, verdict: E.ev_check?.verdict || null, parlay_check: E.parlay_check?.verdict || null,
            breakeven_multiplier: E.breakeven_multiplier?.breakeven_multiplier ?? null, same_game: ev.same_game,
            picks: combo.picks.map((x) => ({ player_id: x.c.player_id, player_name: x.c.player_name, team: x.c.team, matchup: x.c.matchup, start_utc: x.c.start_utc, stat: x.c.stat, side: x.c.side, threshold: x.c.threshold, offer_type: x.c.offer_type, ...(x.c.line_icon ? { line_icon: x.c.line_icon } : {}),
              chance: x.p, chance_source: x.source, model_chance: x.c.model_chance, book_chance: x.c.book_chance })),
            summary: E.parlay_check?.summary || E.ev_check?.reason || null,
            pick_builder_link: `${ctx.origin || ""}/?tab=sports-pick-builder&entry=${encodePrefill({ operator: ev.operator, format: ev.format, stake: ev.stake, payouts: ev.payouts, legs: ev.legs.map(({ probability, probability_source, ...l }) => l) })}`,
          });
        }
        if (entries.every((e) => !(e.expected_roi > 0))) warnings.push("NO_PLUS_EV: none of the best entries returns more than it costs at these chances; the payout table is too thin for today's lines.");
        if (pool.some((x) => x.source === "model")) warnings.push("MODEL_CHANCES: some picks use the model's chance (no book price); parlay_check treats those as unconfirmed.");
        return done(ctx, "sports_build_entry", { page: "/?tab=sports-pick-builder", saves: false }, B.status, {
          sport: args.sport, format: args.format, picks: n, payouts: args.payouts, chance_source: source, pool: pool.length, entries, sources: B.sources, ...(saved ? { served_from: saved.served } : {}),
          method: "Beam search over the board's picks by chance (one per player" + (args.allow_same_game ? "" : ", one per game") + "), ranked by expected return if the picks were unrelated, then each top entry priced exactly by the Pick Builder's pricer.",
        }, warnings, ["The best entry by today's chances is still a bet against a platform that keeps a margin; the parlay check says how far the chances can be trusted."]);
      },
    },
    {
      name: "sports_size_entry",
      title: "Sports: how much to stake",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: a Kelly stake for a pick'em entry or parlay from each pick's chance and the payout table: full Kelly, the fraction you choose (default a quarter), the stake for your bankroll, expected return and growth, the chance of losing the stake, and the stake again with every chance shaded down `haircut` points (default 3) because chances are estimates. Treats picks as unrelated (use sports_evaluate_entry's chance all hit for same-game entries via `chance_all_hit`). Pure arithmetic; reads no data.",
      inputSchema: {
        type: "object",
        properties: {
          format: { type: "string", enum: ["power", "flex", "parlay"] },
          chances: { type: "array", minItems: 1, maxItems: 6, items: { type: "number", minimum: 0.0001, maximum: 0.9999 }, description: "Each pick's chance (0-1)." },
          chance_all_hit: { type: "number", minimum: 0.000001, maximum: 0.9999, description: "Power or parlay: the entry's chance all hit (e.g. from sports_evaluate_entry, which counts same-game links). Used instead of multiplying the chances." },
          payouts: PAYOUTS,
          parlay_odds: { type: "number", minimum: 1.01, maximum: 100000, description: "Parlay: the decimal odds of the whole parlay." },
          bankroll: { type: "number", minimum: 1, maximum: 10000000 },
          kelly_fraction: { type: "number", minimum: 0.01, maximum: 1, description: "Default 0.25 (quarter Kelly)." },
          haircut: { type: "number", minimum: 0, maximum: 0.2, description: "Chance shaded down per pick for the cautious stake. Default 0.03." },
        },
        required: ["format", "bankroll"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const frac = args.kelly_fraction ?? 0.25, cut = args.haircut ?? 0.03;
        const payouts = Object.fromEntries(Object.entries(args.payouts || {}).map(([k, v]) => [Number(k), v]));
        const chances = args.chances || [];
        if (!chances.length && args.chance_all_hit == null) fail("INVALID_INPUT", "Pass chances (each pick) or chance_all_hit");
        if (args.format === "flex" && !chances.length) fail("INVALID_INPUT", "A flex entry needs each pick's chance");
        if (args.format === "parlay" && !(args.parlay_odds > 1)) fail("INVALID_INPUT", "A parlay needs parlay_odds");
        const n = chances.length || Object.keys(payouts).map(Number).reduce((a, b) => Math.max(a, b), 0);
        if (args.format !== "parlay" && !(payouts[n] > 0)) fail("INVALID_INPUT", `payouts needs the ${n}-hit multiplier`);
        const outcomesAt = (shift) => {
          if (args.chance_all_hit != null && args.format !== "flex") {
            // Shade each pick: the all-hit chance's per-pick root, minus the haircut.
            const q = Math.pow(args.chance_all_hit, 1 / n), p = shift ? Math.pow(Math.max(0, q - shift), n) : args.chance_all_hit;
            const R = args.format === "parlay" ? args.parlay_odds : payouts[n];
            return [{ p, R, hits: n }, { p: 1 - p, R: 0 }];
          }
          return entryOutcomes({ format: args.format, payouts, chances: chances.map((c) => Math.max(0.0001, c - shift)), parlayOdds: args.parlay_odds });
        };
        const base = outcomesAt(0), safe = outcomesAt(cut);
        const k = kellyFraction(base), ks = kellyFraction(safe);
        const lose = base.filter((o) => o.R < 1).reduce((a, o) => a + o.p, 0);
        const stake = (f) => Math.round(args.bankroll * f * frac * 100) / 100;
        const warnings = [];
        if (!(k.ev > 0)) warnings.push("NO_EDGE: at these chances the entry loses money on average; Kelly stakes nothing.");
        else if (!(ks.ev > 0)) warnings.push(`THIN_EDGE: the edge is gone if each chance is ${Math.round(cut * 100)} points lower; the cautious stake is 0.`);
        return done(ctx, "sports_size_entry", { page: "/?tab=sports-pick-builder", saves: false }, null, {
          format: args.format, expected_return_per_dollar: k.ev, chance_lose_stake: r4(lose),
          kelly_full: k.full, kelly_fraction_used: frac, stake: stake(k.full), stake_share_of_bankroll: r4(k.full * frac),
          growth_per_entry_full_kelly: k.growth,
          cautious: { haircut_pts: cut * 100, expected_return_per_dollar: ks.ev, kelly_full: ks.full, stake: stake(ks.full) },
          outcomes: base.map((o) => ({ ...(o.hits != null ? { hits: o.hits } : {}), chance: r4(o.p), gross_multiplier: o.R })),
        }, warnings, ["Kelly assumes the chances are right; they are estimates, so most players stake a quarter or less of full Kelly.", "Picks are treated as unrelated unless chance_all_hit is passed."], { updatedAt: new Date(ctx.now()).toISOString(), noStatus: true });
      },
    },
    {
      name: "sports_get_entries",
      title: "Sports: saved paper entries",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the Pick Builder's paper journal (entries saved on the site): each entry's picks, payout, stake, settlement (pending / settled / review / withdrawn), the expected return when it was saved, plus totals (staked, returned, net, ROI, expected vs actual), normal vs promo entries, and how the chances held up on settled picks (the model's and the ones used). Filter by state, sport, operator or `mine`. Read-only: entries are saved and revised on the site.",
      inputSchema: {
        type: "object",
        properties: {
          state: { type: "string", enum: ["pending", "settled", "review", "withdrawn", "all"], description: "Default all." },
          sport: SPORT,
          operator: { type: "string", enum: [...OPERATORS] },
          mine: { type: "boolean", description: "Only entries this Owner saved." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 20, newest first." },
          offset: { type: "integer", minimum: 0, maximum: 5000 },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const load = recordLoader(ctx.sportsStore);
        const view = await guarded(g, () => journalView({ load, now: ctx.now(), sub: ctx.principal?.sub || null }));
        const list = view.entries.filter((e) => (!args.state || args.state === "all" || e.settlement?.state === args.state) && (!args.sport || (e.legs || []).some((l) => l.sport === args.sport)) &&
          (!args.operator || e.operator === args.operator) && (!args.mine || e.mine));
        const off = args.offset || 0, lim = args.limit || 20;
        const entries = list.slice(off, off + lim).map((e) => ({
          id: e.entry_id ?? null, saved_utc: e.created_utc ?? null, operator: e.operator, format: e.format, stake: e.stake, payouts: e.payouts, promo_kind: e.promo_kind || null, mine: !!e.mine,
          picks: (e.legs || []).map((l) => (l.kind === "team" ? { kind: "team", sport: l.sport, label: l.label, chance: l.probability ?? null, result: l.result ?? null }
            : { sport: l.sport, player_name: l.player_name, stat: l.stat, side: l.side, threshold: l.threshold, offer_type: l.offer_type || "standard", ...(lineIcon(l.offer_type) ? { line_icon: lineIcon(l.offer_type) } : {}), chance: l.probability ?? null, chance_source: l.probability_source ?? null, model_chance: l.model?.probability ?? null, actual: l.actual ?? null, result: l.result ?? null })),
          expected_roi: e.evaluation?.promo?.expected_roi_with ?? e.evaluation?.expected_roi ?? null, chance_all_hit: e.evaluation?.joint_probability ?? null,
          settlement: e.settlement ? { state: e.settlement.state, outcome: e.settlement.outcome ?? null, gross: e.settlement.gross ?? null, net: num(e.settlement.gross) ? Math.round((e.settlement.gross - e.stake) * 100) / 100 : null } : null,
        }));
        return done(ctx, "sports_get_entries", { page: "/?tab=sports-pick-builder" }, null, {
          total: list.length, offset: off, next_offset: off + lim < list.length ? off + lim : null,
          summary: view.summary, by_promo: view.by_promo, calibration: view.calibration, entries,
        }, list.length ? [] : ["NO_ENTRIES: no saved entries match."], ["Paper entries only: nothing here was placed with a real account."], { updatedAt: new Date(ctx.now()).toISOString(), noStatus: true });
      },
    },
    {
      name: "sports_scan_team_odds",
      title: "Sports: team odds across the slate",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: every game on the slate (starting within `hours`, default 36, at most 14) priced by the team game model beside the sportsbooks' no-vig chance (moneyline, spread, total) and Kalshi's winner and win-by prices: the bets where the model and the market are at least `min_gap` points apart (default 3), sorted by the gap, with each market's held-out check (validated or not). Use sports_team_odds for one game in full. Read-only: one sportsbook game-line read per league.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          hours: { type: "number", minimum: 1, maximum: 72 },
          min_gap: { type: "number", minimum: 0, maximum: 50, description: "Points between the model and the market. Default 3." },
          markets: { type: "array", items: { type: "string", enum: ["moneyline", "spread", "win_by", "total", "team_total"] }, maxItems: 5 },
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const now = ctx.now(), load = recordLoader(ctx.sportsStore), hours = args.hours || 36, gap = (args.min_gap ?? 3) / 100;
        const status = await loadStatus(ctx, args.sport);
        const seasons = storedSeasons(status, args.sport, now);
        const all = (await Promise.all(seasons.map((y) => load("games", { sport: args.sport, season: y }).catch(() => null)))).flatMap((r) => r?.games || []);
        const ahead = all.filter((x) => x.status === "scheduled" && Date.parse(x.start_utc) > now && Date.parse(x.start_utc) < now + hours * 3600000).sort((a, b) => a.start_utc.localeCompare(b.start_utc)).slice(0, MAX_GAMES);
        let live = null;
        if (args.sport !== "nfl" && ahead.length) {
          const leagues = args.sport === "soccer" ? [...new Set(ahead.map((x) => x.league).filter(Boolean))] : null;
          try { live = (await (ctx.loadPropSources || loadPropSources)({ sport: args.sport, now, env: ctx.env || {}, parts: ["reference", "game_lines"], ...(leagues ? { leagues } : {}) }))?.reference || null; } catch { live = null; }
        }
        const soccerTeams = args.sport === "soccer" ? (await load("players", { sport: "soccer" }).catch(() => null))?.teams || null : null;
        const toCodes = (x) => {
          if (!soccerTeams) return x;
          const home = soccerTeamByName(soccerTeams, x.home_team, x.league), away = soccerTeamByName(soccerTeams, x.away_team, x.league);
          return home && away ? { ...x, home_team: home, away_team: away } : null;
        };
        const { lineMatchesGame } = await import("../sports/props.mjs");
        const liveLines = live?.game_lines?.length ? (game) => {
          const l = live.game_lines.map(toCodes).filter(Boolean).find((x) => lineMatchesGame(x, game, args.sport));
          return l && num(l.total) && num(l.home_margin) ? { total: l.total, home_margin: l.home_margin, source: "sportsbooks", books: l.books, observed_utc: l.observed_utc, ...(l.book ? { book: l.book } : {}),
            ...(l.margin_from ? { margin_from: l.margin_from } : {}), ...(l.run_line != null ? { run_line: l.run_line } : {}) } : null;
        } : null;
        const want = args.markets?.length ? new Set(args.markets) : null;
        const found = [], games = [];
        let checks = null;
        for (const x of ahead) {
          const view = await leagueView("game", { store: ctx.sportsStore, sport: args.sport, query: { id: x.game_id }, now, liveLines, load, env: ctx.env || process.env }).catch(() => null);
          const TB = view?.team_bets || {};
          if (!checks && TB.check?.markets) checks = Object.fromEntries(Object.entries(TB.check.markets).map(([k, v]) => [k, v.status]));
          const matchup = x.away_team + "@" + x.home_team;
          games.push({ game_id: x.game_id, matchup, start_utc: x.start_utc, status: TB.status || "not_fitted", win: TB.forecast?.win || null, has_market_line: !!TB.forecast?.market });
          for (const p of TB.ladder || []) {
            if (p.book_chance == null || p.gap == null || Math.abs(p.gap) < gap || (want && !want.has(p.market))) continue;
            found.push({ game_id: x.game_id, matchup, start_utc: x.start_utc, source: "books", market: p.market, label: p.label, line: p.line ?? null, side: p.side ?? null, model: p.chance, market_chance: p.book_chance, gap_pts: r4(p.gap * 100), fair_american: p.fair_american ?? null, check: checks?.[p.market] || null });
          }
          for (const k of TB.kalshi?.win_by || []) {
            if (k.gap == null || Math.abs(k.gap) < gap || (want && !want.has("win_by"))) continue;
            found.push({ game_id: x.game_id, matchup, start_utc: x.start_utc, source: "kalshi", market: "win_by", label: String(k.team).toUpperCase() + " by " + k.wins_by + "+", model: k.model, market_chance: k.kalshi, gap_pts: r4(k.gap * 100), check: checks?.win_by || null });
          }
          // Prediction-market main lines after fees (lib/sports/venue-games.mjs, 2026-12-10).
          for (const v of Object.values(TB.venues?.venues || {})) for (const r of v.model_vs || []) {
            if (!r.tradable || Math.abs(r.gap) < gap || (want && !want.has(r.market))) continue;
            found.push({ game_id: x.game_id, matchup, start_utc: x.start_utc, source: r.venue, market: r.market, label: r.label, line: r.line, side: r.side, model: r.model, market_chance: r.venue_chance, gap_pts: r4(r.gap * 100), cost_after_fee: r.cost, ev_per_dollar: r.ev_per_dollar, check: checks?.[r.market] || null });
          }
        }
        found.sort((a, b) => Math.abs(b.gap_pts) - Math.abs(a.gap_pts));
        const warnings = [];
        if (!ahead.length) warnings.push(`NO_GAMES: no stored ${args.sport.toUpperCase()} game starts within ${hours} hours.`);
        if (args.sport !== "nfl" && ahead.length && !(live?.game_lines?.length)) warnings.push("NO_BOOK_LINES: the sportsbook game-line feed answered nothing; gaps come from archived lines only.");
        if (checks) for (const [k, v] of Object.entries(checks)) if (v !== "validated") warnings.push(`NOT_VALIDATED: ${k} chances are ${String(v).replace("_", " ")} on held-out games.`);
        return done(ctx, "sports_scan_team_odds", { page: `/?tab=sports-${args.sport}` }, status, { sport: args.sport, games, gaps: found.slice(0, 60), min_gap_pts: (args.min_gap ?? 3), data_check: dataCheck(status, now) }, warnings,
          ["A gap is where the model and the market disagree, not a promise of value: the books are usually the better forecaster.", "Full-game results only."]);
      },
    },
    {
      name: "sports_get_slate_news",
      title: "Sports: slate news",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: what changed for the slate's games (today and tomorrow): the latest ESPN injury report for the teams playing (out / doubtful / questionable), the NFL's official report and roster moves, NBA confirmed lineups when posted, MLB probable starters, batting orders and weather, soccer posted XIs (within three hours of kickoff), plus each game's spread, total and the team model's win chance. NFL / NBA `sleeper` (2026-12-10): Sleeper's injury, practice and depth listing, dated changes, most added / dropped in fantasy (24h) and `news_before_books` (lines that had not moved since the news; record in `sleeper.lags`). NFL / MLB / soccer `game_weather`: the hourly tracked forecast for outdoor games (2026-12-11). Read-only: the injury feed, NBA lineups and the MLB / ESPN game reads (cached).",
      inputSchema: {
        type: "object",
        properties: { sport: SPORT, time_zone: { type: "string", enum: SPORTS_TIME_ZONES.map(([id]) => id) }, team: { type: "string", pattern: "^[A-Za-z0-9]{2,9}$" } },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const now = ctx.now(), load = recordLoader(ctx.sportsStore);
        const status = await loadStatus(ctx, args.sport);
        const board = await guarded(g, () => buildBoard({ load, sport: args.sport, nowMs: now, tz: args.time_zone }));
        const team = args.team ? String(args.team).toLowerCase() : null;
        const games = board.games.filter((x) => !team || x.home_team === team || x.away_team === team);
        const teams = new Set(games.flatMap((x) => [x.home_team, x.away_team]));
        let src = null;
        try { src = await (ctx.loadPropSources || loadPropSources)({ sport: args.sport, now, env: ctx.env || {}, parts: ["injuries", ...(args.sport === "nba" ? ["lineups"] : [])] }); } catch { src = null; }
        const { teamCode } = await import("../sports/prop-sources.mjs");
        const reports = (src?.injuries?.reports || []).map((r) => ({ ...r, code: teamCode(r.team, args.sport) || r.team })).filter((r) => teams.has(r.code));
        const nflReport = args.sport === "nfl" ? await load("injuries", { sport: "nfl" }).catch(() => null) : null;
        const stored = await storedGamesFor(ctx, args.sport, new Set(games.map((x) => x.game_id)));
        const live = await liveContext(ctx, args.sport, stored);
        // Sleeper (lib/sports/sleeper.mjs): listing, changes, fantasy movers, news before books.
        const sleeperRec = SLEEPER_SPORTS.includes(args.sport) && sleeperOn(ctx.env || process.env) ? await load("sleeper", { sport: args.sport }).catch(() => null) : null;
        // Tracked game-day weather (lib/sports/weather-track.mjs, 2026-12-11).
        const wxRec = WEATHER_SPORTS.includes(args.sport) && weatherOn(ctx.env || process.env) ? await load("weather", { sport: args.sport }).catch(() => null) : null;
        const wxOf = (x, s) => {
          if (!wxRec?.games?.[x.game_id]) return null;
          const v = gameWeatherView({ sport: args.sport, game: { ...x, ...s }, rec: wxRec, now });
          const f = v?.forecast;
          return f ? { level: f.level, rain_chance: f.rain_chance, wind_mph: f.wind_mph, temp_f: f.temp_f, tag: weatherTag(v)?.text || null, alerts: (v.alerts || []).map((a) => a.event), read_at: v.read_at } : null;
        };
        const out = games.map((x) => {
          const s = stored.find((y) => y.game_id === x.game_id) || {};
          const c = live?.games?.[x.game_id] || {};
          return {
            game_id: x.game_id, matchup: x.away_team + "@" + x.home_team, start_utc: x.start_utc, status: x.status, ...(x.league ? { league: x.league } : {}),
            game_lines: x.game_lines || null, team_win: x.team_win || null,
            injuries: Object.fromEntries([x.away_team, x.home_team].map((code) => [code, reports.filter((r) => r.code === code).map((r) => ({ name: r.name, status: r.status, detail: r.detail ? String(r.detail).slice(0, 120) : null, report_utc: r.report_utc || null }))])),
            ...(args.sport === "nfl" && nflReport ? { official_report: Object.fromEntries([x.away_team, x.home_team].map((code) => [code, (nflReport.reports || []).filter((r) => r.team === code && r.game_status && r.game_status !== "not listed").map((r) => ({ name: r.name, position: r.position, game_status: r.game_status, injury: r.injury || null, practice: r.practice || null }))])) } : {}),
            ...(args.sport === "nba" ? { lineups: slateLineups(src?.lineups?.teams, x) } : {}),
            ...(args.sport === "mlb" ? { probables: c.probables || s.probables || null, batting_order: c.lineups || s.lineups || null, weather: c.weather || s.weather || null, venue: s.venue || null } : {}),
            ...(args.sport === "soccer" ? { lineups: c.lineups || s.lineups || null } : {}),
            ...(sleeperRec ? ((v) => (v ? { sleeper: v } : {}))(sleeperGame(sleeperRec, x, { now })) : {}),
            ...(wxRec ? ((v) => (v ? { game_weather: v } : {}))(wxOf(x, s)) : {}),
          };
        });
        const warnings = [];
        if (!games.length) warnings.push(`NO_GAMES: no ${args.sport.toUpperCase()} games today or tomorrow` + (board.next_game ? `; next is ${board.next_game.away_team} at ${board.next_game.home_team}, ${board.next_game.start_utc}.` : "."));
        if (args.sport !== "soccer" && src?.injuries?.state !== "ok") warnings.push("NO_INJURY_REPORT: the ESPN injury report could not be read or is stale (" + (src?.injuries?.state || "unavailable") + ").");
        if (args.sport === "soccer") warnings.push("NO_SOCCER_REPORT: there is no free soccer injury report; only posted lineups (about an hour before kickoff) say who plays.");
        const lagN = out.reduce((n, x) => n + (x.sleeper?.news_before_books?.length || 0), 0);
        if (lagN) warnings.push(`NEWS_BEFORE_BOOKS: ${lagN} line${lagN === 1 ? "" : "s"} had not moved since Sleeper's news (see games[].sleeper.news_before_books; context only, a line may already price it).`);
        if (SLEEPER_SPORTS.includes(args.sport) && sleeperOn(ctx.env || process.env) && !sleeperRec) warnings.push("NO_SLEEPER: the Sleeper record has not been written yet (the hourly props scan reads it).");
        if (live?.state === "unavailable") warnings.push("GAME_CONTEXT_UNAVAILABLE: the live MLB schedule or soccer lineup read failed; the stored context from the last data run is shown.");
        return done(ctx, "sports_get_slate_news", { page: `/?tab=sports-${args.sport}` }, status, {
          sport: args.sport, window: board.window, injury_report_utc: src?.injuries?.observed_utc || null, games: out, next_game: games.length ? null : board.next_game,
          ...(sleeperRec ? { sleeper: { ...sleeperSummary(sleeperRec), note: SLEEPER_NOTE } } : {}),
          data_check: dataCheck(status, now),
        }, warnings, ["Injury reports are ESPN's latest listing; a status can change up to tip-off or kickoff."]);
      },
    },
    {
      name: "sports_line_moves",
      title: "Sports: line moves and full line paths",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: how the lines moved on one game day (ET; default today). `moves`: PrizePicks main lines that moved since the scans first saw them (first and current line with times, the move, steps, the books' median move). With `player_id`, `game_id` or `full_path: true` also `paths` (since 2026-12-03): every PrizePicks step (time, old -> new, pulled / reposted; `exact` = provider's stamp), Goblin and Demon lines, each book's main line, odds and no-vig Over chance per step, the books' median, `extra_books` (Underdog, Polymarket US, Hard Rock; not in the median), `pickem_apps` (Sleeper, Dabble, ParlayPlay, Pick6 steps; null = pulled), `model` (forecast + last-10 avg) and the game's spread, total and win-chance path with `by_book`. `venue_signals` (2026-12-10): Kalshi / Polymarket game-line volume, open interest and moves; `money` = a chance moved 5+ points on 1,000+ traded, `thin` = on less, `line` = the line moved; `record` grades past moves against the closing chance. Context, never a pick. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Game day in US Eastern time. Default today." },
          player_id: ID,
          stat: { type: "string", enum: STATS },
          game_id: ID,
          min_move: { type: "number", minimum: 0, maximum: 100, description: "Default 0.5." },
          full_path: { type: "boolean", description: "Return every step (paths). On by default when player_id or game_id is given." },
          limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 50 (moves); paths return at most 25 series." },
        },
        required: ["sport"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const now = ctx.now(), load = recordLoader(ctx.sportsStore);
        const status = await loadStatus(ctx, args.sport);
        const date = args.date || localDate(now, "America/New_York");
        const file = await load("lines", { sport: args.sport, date }).catch(() => null);
        const people = new Map(((await load("players", { sport: args.sport }).catch(() => null))?.players || []).map((p) => [p.player_id, p]));
        const seasons = storedSeasons(status, args.sport, now);
        const gamesById = new Map((await Promise.all(seasons.map((y) => load("games", { sport: args.sport, season: y }).catch(() => null)))).flatMap((r) => r?.games || []).map((x) => [x.game_id, x]));
        const min = args.min_move ?? 0.5, pid = args.player_id ? String(args.player_id).toLowerCase() : null, gid = args.game_id ? String(args.game_id).toLowerCase() : null;
        const entries = Object.entries(file?.lines || {});
        // Every step the scans saw (lib/sports/line-history.mjs), from 2026-12-03.
        const hist = date >= LINE_HISTORY_START ? await loadLineHistory(ctx.sportsStore, args.sport, date) : null;
        const moved = [];
        for (const [k, v] of entries) {
          if (!Array.isArray(v)) continue;
          const [gameId, playerId, stat] = k.split("|");
          if ((pid && playerId !== pid) || (gid && gameId !== gid) || (args.stat && stat !== args.stat)) continue;
          const move = v[2] - v[0];
          if (!(Math.abs(move) >= min)) continue;
          const gm = gamesById.get(gameId), p = people.get(playerId);
          moved.push({ game_id: gameId, matchup: gm ? gm.away_team + "@" + gm.home_team : null, start_utc: gm?.start_utc || null, player_id: playerId, player_name: p?.name || null, team: p?.team || null,
            stat, first_line: v[0], first_seen_utc: v[1], line: v[2], line_since_utc: v[3], move: Math.round(move * 10) / 10, direction: move > 0 ? "up" : "down",
            ...(hist?.series?.[k] ? (() => { const h = hist.series[k], books = Object.keys(h.bk || {}); const sv = seriesIn({ series: { [k]: h } })[0];
              return { steps: changesOf(h.pp || []).length, books: books.length, books_median_move: sv?.summary?.books_median?.move ?? null }; })() : {}) });
        }
        const want = args.full_path ?? !!(pid || gid);
        const name = (id) => people.get(id)?.name || null;
        // Kalshi / Polymarket game-line volume and moves (venue-signals.mjs, 2026-12-10).
        const sigRec = !pid && venueSignalsOn(ctx.env || process.env) ? await load("venue-signals", { sport: args.sport }).catch(() => null) : null;
        const sigDay = sigRec ? daySignals(sigRec, { date, gameId: gid, now, sport: args.sport }) : null;
        const venueSignals = sigRec ? { ...(sigDay || { games: [], moves: [], money_moved: 0 }), record: sigRec.summary || null, rules: VENUE_SIGNALS_RULES_TEXT } : null;
        const paths = want && hist ? seriesIn(hist, { gameId: gid, playerId: pid, stat: args.stat || null }).slice(0, 25).map((x) => {
          const gm = gamesById.get(x.game_id);
          return { game_id: x.game_id, matchup: gm ? gm.away_team + "@" + gm.home_team : null, start_utc: gm?.start_utc || null, player_id: x.player_id, player_name: name(x.player_id), stat: x.stat,
            summary: x.summary, prizepicks_changes: changesOf(hist.series[x.game_id + "|" + x.player_id + "|" + x.stat]?.pp || []),
            prizepicks: x.prizepicks, goblin: x.goblin, demon: x.demon, books: x.books, books_median: x.books_median,
            ...(x.extra_books ? { extra_books: x.extra_books } : {}), ...(x.pickem_apps ? { pickem_apps: x.pickem_apps } : {}), ...(x.model ? { model: x.model } : {}) };
        }) : null;
        const gamePaths = want && hist ? Object.entries(hist.games || {}).filter(([g]) => (gid ? g === gid : paths?.some((x) => x.game_id === g))).map(([g, pts]) => {
          const gm = gamesById.get(g);
          const gb = hist.game_books?.[g];
          return { game_id: g, matchup: gm ? gm.away_team + "@" + gm.home_team : null, home_team: gm?.home_team || null, lines: gameLinesView(pts),
            ...(gb ? { by_book: Object.fromEntries(Object.entries(gb).map(([b, p]) => [b, gameBookSteps(p)])) } : {}) };
        }) : null;
        moved.sort((a, b) => Math.abs(b.move) - Math.abs(a.move) || String(a.player_name).localeCompare(String(b.player_name)));
        const warnings = [];
        if (!file) warnings.push(`NO_ARCHIVE: no PrizePicks lines are archived for ${args.sport.toUpperCase()} on ${date}.`);
        if (want && !hist) warnings.push(date < LINE_HISTORY_START ? `NO_LINE_HISTORY: the full line history starts on ${LINE_HISTORY_START}; earlier days keep only the first and latest line.` : `NO_LINE_HISTORY: no line steps are stored for ${args.sport.toUpperCase()} on ${date} yet.`);
        return done(ctx, "sports_line_moves", { page: `/?tab=sports-${args.sport}` }, status, {
          sport: args.sport, date, archived_lines: entries.length, moved: moved.length, archive_updated_utc: file?.updated_utc || null, history_updated_utc: hist?.updated_utc || null,
          moves: moved.slice(0, args.limit || 50),
          ...(paths ? { paths, game_paths: gamePaths } : {}),
          ...(venueSignals ? { venue_signals: venueSignals } : {}),
        }, warnings, ["moves: between the first and the latest PrizePicks line the scans saw. paths: every step since 2026-12-03, as often as the hourly scan (and the Owner's board) read the lines; a change between two scans is stamped at the provider's change time when it reports one (exact), else at the scan. A standard line that leaves the board while its game still has lines steps to null (pulled). A sportsbook step needs its line to move or its no-vig Over chance to move 3 points or more. home_margin > 0 = the home team favored."], { updatedAt: hist?.updated_utc || file?.updated_utc || status?.last_success_utc || null });
      },
    },
    {
      name: "sports_compare_players",
      title: "Sports: compare players",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: two to four players from one league side by side: team, position, next game, and per stat the average (current and last season), last 5, 10, 20 and 50 (these reach into older seasons), median and games; the model's forecast for the next game; and, when you pass `line` (stat, threshold), each player's model chance of going over it and how often he cleared it in his last 5, 10, 20 and 50 games. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          sport: SPORT,
          player_ids: { type: "array", minItems: 2, maxItems: 4, items: ID },
          stats: { type: "array", maxItems: 8, items: { type: "string", enum: ["minutes", ...STATS] }, description: "Default: the league's main stats." },
          line: { type: "object", properties: { stat: { type: "string", enum: STATS }, threshold: { type: "number", minimum: 0, maximum: 1000 } }, required: ["stat", "threshold"], additionalProperties: false },
        },
        required: ["sport", "player_ids"],
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const now = ctx.now(), load = recordLoader(ctx.sportsStore);
        const status = await loadStatus(ctx, args.sport);
        const model = args.line ? await load("model", { sport: args.sport }).catch(() => null) : null;
        const known = new Set(["minutes", ...statIds(args.sport)]);
        const players = [];
        for (const id of args.player_ids) {
          const view = viewOrFail(await guarded(g, () => leagueView("player", { store: ctx.sportsStore, sport: args.sport, query: { id }, now, limit: 80, load })), fail, "player");
          const want = (args.stats?.length ? args.stats : Object.keys(view.summaries || {}).slice(0, 8)).filter((st) => known.has(st));
          const fcs = view.forecast?.forecasts || {};
          const row = {
            player_id: view.player?.player_id || id, name: view.player?.name || null, team: view.player?.team || null, position: view.player?.position || null,
            next_game: view.next_game ? { game_id: view.next_game.game_id, matchup: view.next_game.away_team + "@" + view.next_game.home_team, start_utc: view.next_game.start_utc } : null,
            stats: Object.fromEntries(want.map((st) => { const s = view.summaries?.[st] || {}; return [st, { average: s.average ?? null, last5: s.last5 ?? null, last10: s.last10 ?? null, last20: s.last20 ?? null, last50: s.last50 ?? null, median: s.median ?? null, games: s.games ?? null }]; })),
            forecast: Object.fromEntries(want.filter((st) => fcs[st]?.status === "ok").map((st) => [st, { mean: fcs[st].mean, quality: fcs[st].quality }])),
          };
          if (args.line) {
            const st = args.line.stat, t = args.line.threshold, f = fcs[st];
            const played = (view.games || []).filter((x) => x.played && num(x.stats?.[st]));
            const hits = (k) => { const l = played.slice(0, k); return l.length ? l.filter((x) => x.stats[st] > t).length + "/" + l.length : null; };
            row.line = { stat: st, threshold: t, model_over: f?.status === "ok" && model ? r4(overChanceAt(model, args.sport, st, f.mean, t, view.player?.player_id ?? id)) : null, over_last5: hits(5), over_last10: hits(10), over_last20: hits(20), over_last50: hits(50) };
          }
          players.push(row);
        }
        return done(ctx, "sports_compare_players", { page: `/?tab=sports-${args.sport}` }, status, { sport: args.sport, players, data_check: dataCheck(status, now) });
      },
    },
    {
      name: "sports_get_payout_log",
      title: "Sports: how platforms price entries",
      audience: OWNER,
      sports: true,
      description: "Owner Sports: the payout log that sports_evaluate_entry fills (players, lines and line types; never stakes or typed chances): for each platform, format and entry shape (picks, line types, same-game, sports) the payout tables seen, the median top multiplier, the per-pick chance that payout implies, and where the books priced every pick the share of a fair price the platform paid (`median_paid_share_of_fair`; 1 minus it is the platform's take on the all-hit result) and the expected return at the books' chances. `line_types`: how 👺 Goblin and 😈 Demon picks change the top payout against all-normal entries, and how far those lines sat from the normal line. `breakeven_tables`: for every payout table seen (by platform, format, picks and Goblin / Demon mix), the per-pick chance to break even (flex payouts counted, and top payout alone) and the return per $1 at 50-65% a pick. Newest records list each pick (`picks_text`). Filter by operator, format, picks, sport, since (YYYY-MM-DD), player_id or line_type.",
      inputSchema: {
        type: "object",
        properties: {
          operator: { type: "string", enum: [...OPERATORS] },
          format: { type: "string", enum: ["power", "flex", "parlay"] },
          picks: { type: "integer", minimum: 1, maximum: 6 },
          sport: SPORT,
          since: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          player_id: { ...ID, description: "Only entries with this player." },
          line_type: { type: "string", enum: ["standard", "goblin", "demon", "discount", "guarantee"], description: "Only entries with a player pick of this line type (goblin 👺, demon 😈)." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Newest records to list. Default 20." },
          offset: { type: "integer", minimum: 0, maximum: 20000 },
        },
        additionalProperties: false,
      },
      async run(ctx, args) {
        sportsGate(ctx, fail);
        const log = await recordLoader(ctx.sportsStore)("payout-log").catch(() => null);
        const view = payoutLogView(log, { operator: args.operator, format: args.format, picks: args.picks, sport: args.sport, since: args.since, player_id: args.player_id, line_type: args.line_type, limit: args.limit || 20, offset: args.offset || 0 });
        const warnings = [];
        if (log && (log.records || []).some((x) => x.v === "payout-log-1")) warnings.push("OLDER_RECORDS: records from before 2026-12-02 keep no players or lines; they still count in the payout tables.");
        if (!log) warnings.push("EMPTY: nothing is logged yet; every sports_evaluate_entry with a payout adds a record.");
        if (!payoutLogOn(ctx.env || {})) warnings.push("LOG_OFF: SPORTS_PAYOUT_LOG is off, so new entries are not being logged.");
        // The log grows only when an entry is checked, so its newest record
        // being days old means no entry was checked, not a stopped feed
        // (sportsbook audit 2026-12-13, SB-8: it read STALE_SOURCE). Said
        // plainly instead, with the read time as the as-of.
        const recs = Array.isArray(log?.records) ? log.records : [];
        const newest = recs.map((r) => r?.logged_utc).filter(Boolean).sort().pop() || log?.updated_utc || null;
        if (newest && Date.parse(newest) < ctx.now() - 2 * DAY_MS) warnings.push(`QUIET: the newest record is from ${newest.slice(0, 10)}; the log grows only when sports_evaluate_entry checks an entry with a payout or a saved Pick Builder entry carries one.`);
        const unpriced = recs.filter((r) => r?.pricing && !(r.pricing.books_priced > 0)).length;
        if (unpriced) warnings.push(`NO_BOOK_CHANCES: ${unpriced} of ${recs.length} records have no book chance for any pick (the books had not posted, or had pulled, those lines when the entry was checked, or it was saved from the Pick Builder, which logs no book chances); they count in the payout tables but not in the platform take.`);
        return done(ctx, "sports_get_payout_log", { page: "/?tab=sports-pick-builder" }, null, view, warnings,
          ["The log holds only what was checked through the MCP, so it shows the entries the Owners looked at, not every payout a platform offers."], { updatedAt: new Date(ctx.now()).toISOString(), noStatus: true });
      },
    },
  ];
}
