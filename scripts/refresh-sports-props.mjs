#!/usr/bin/env node
// Background publication of the same pregame pair the Owner game board uses.
// Private R2 only. Public workflow logs contain counts, never lines or keys.
import { store } from '../lib/datastore.mjs';
import { recordLoader } from '../lib/sports/http.mjs';
import { loadPropSourcesWithRetry, proplineKeys } from '../lib/sports/prop-sources.mjs';
import { recommendationsView } from '../lib/sports/props.mjs';
import { capturePropPicks } from '../lib/sports/prop-record.mjs';
import { captureNBAResearch } from '../lib/sports/nba-research.mjs';
import { nbaPassSummary } from '../lib/sports/nba-selection.mjs';
import { archiveLines } from '../lib/sports/line-archive.mjs';
import { recordLineHistory } from '../lib/sports/line-history.mjs';
import { attachStaleLines } from '../lib/sports/stale-line.mjs';
import { attachOutlierBooks } from '../lib/sports/outlier-book.mjs';
import { boardRecord, boardSavable, writeSavedBoard, savedBoardLine } from '../lib/sports/saved-board.mjs';
import { kalshiPropsLine } from '../lib/sports/kalshi-props.mjs';
import { pickemCountsLine } from '../lib/sports/pickem-apps.mjs';
import { OWNER_SETTINGS_KEY, runtimeEnvOverrides } from '../lib/owner-settings.mjs';
import { leaguesAhead, gamesAhead, scheduledGamesAhead, storedSeasons } from '../lib/sports/read.mjs';
import { updateSignals, gradeSignals, venueSignalsLine, venueSignalsOn } from '../lib/sports/venue-signals.mjs';
import { readVenueGames, venueGamesLine, mergeVenueRows, venueGamesOn, VENUE_RULES, pmUsFeeRate } from '../lib/sports/venue-games.mjs';
import { readVenueProps, venuePropsLine, venuePropsOn } from '../lib/sports/venue-props.mjs';
import { fetchJson } from '../lib/sports/prop-sources.mjs';
import { KALSHI_BASE } from '../lib/sports/win-by.mjs';
import { pacedFetch } from '../lib/crowd/util.mjs';
import { sportsKey, readSportsJson, writeSportsJson } from '../lib/sports/store.mjs';
import { readSleeper, checkNewsBeforeBooks, sleeperLine, sleeperOn, lagDates, SLEEPER_SPORTS } from '../lib/sports/sleeper.mjs';
import { loadLineHistory } from '../lib/sports/line-history.mjs';
import { recordFeedHealth, quotaView, loadFeedHealth } from '../lib/sports/feed-health.mjs';
import { budgetFor, partsAfterBudget, budgetLine } from '../lib/sports/propline-budget.mjs';
import { freezeBestBets, bestBetsOn, bestBetsView, nbaRankedPlayers } from '../lib/sports/best-bets.mjs';
import { freezeDistributions } from '../lib/sports/distribution-record.mjs';
import { distributionsOn } from '../lib/sports/distribution.mjs';
import { trackWeather, weatherTrackLine, weatherOn, WEATHER_SPORTS, WEATHER_RULES } from '../lib/sports/weather-track.mjs';
import { aiNotesOn, writeNotes, notesLine } from '../lib/sports/ai-notes.mjs';
import { bestBetItems, pickItems, sleeperItems, studyItems, gameItems, applySleeperNotes, playerNames, teamNamer } from '../lib/sports/ai-notes-collect.mjs';
import { slateGameDay, slateBoard, slateSafeOvers } from '../lib/mcp/sports-more-tools.mjs';
import { buildMcpSlate, writeMcpSlate, mcpSlateLine, mcpSlateOn } from '../lib/sports/mcp-slate.mjs';
import { buildAllPicks, writeAllPicks, allPicksLine, allPicksOn, isBest } from '../lib/sports/all-picks.mjs';
import { updateAllPicksRecord, recordLine } from '../lib/sports/all-picks-record.mjs';
if (!process.env.PROPLINE_API_KEY) throw new Error('PROPLINE_API_KEY is required');
if (store.backend !== 'r2') throw new Error('The prop record requires R2');
await (await import('../lib/site-storage.mjs')).requireSportsStorage(store);
// The Owner Settings switch "Sports line history" (a site switch): read
// once from the store; an env value already set wins. Never blocks the run.
// Same for "Kalshi NBA player props", "Sports stale-line flag" and
// "Looser NBA price check", and since 2026-12-10 "Kalshi and Polymarket game lines"
// and "Kalshi and Polymarket player props", and "Prediction-market signals",
// "Sleeper injury news" and "Sports best-bets summary", and since 2026-12-11
// "Sports probability ranges", "Sports player width (far lines)" and "Sports game-day weather".
const SITE_KEYS = ['SPORTS_LINE_HISTORY', 'SPORTS_CLOSING_PRICES', 'SPORTS_LOW_LINE_SPREAD', 'SPORTS_KALSHI_PROPS', 'SPORTS_STALE_LINE', 'SPORTS_NBA_LOOSE_FLOOR', 'SPORTS_NBA_LINEUP_FALLBACK', 'SPORTS_NBA_OFFICIAL_INJURIES', 'SPORTS_UNDERDOG', 'SPORTS_PICKEM_APPS', 'SPORTS_PM_GAMES', 'SPORTS_PM_PROPS', 'SPORTS_PM_SIGNALS', 'SPORTS_SLEEPER', 'SPORTS_WEATHER', 'SPORTS_BEST_BETS', 'SPORTS_OUTLIER_BOOK', 'SPORTS_AI_NOTES', 'SPORTS_DISTRIBUTIONS', 'SPORTS_PLAYER_WIDTH', 'SPORTS_NFL_QB_STARTS', 'SPORTS_NFL_FILL_IN', 'SPORTS_ROSTERS', 'SPORTS_SAVED_BOARD', 'SPORTS_MCP_SLATE', 'SPORTS_ALL_PICKS', 'SPORTS_PROPLINE_BUDGET'];
if (SITE_KEYS.some((k) => process.env[k] == null)) {
  try {
    const o = runtimeEnvOverrides(await store.get(OWNER_SETTINGS_KEY));
    for (const k of SITE_KEYS) if (process.env[k] == null && o[k]) process.env[k] = o[k];
  } catch { console.log('sports site switches: owner settings unreadable; on by default'); }
}
let failed = false;
// The closing prices' part of the line-history log line (counts only).
const closingLine = (h) => (h?.closing_rows == null ? '' : h.closing_failed ? '; closing prices not written' : `; ${h.closing_rows} closing prices kept`);
const requested = process.argv.find((s) => s.startsWith('--sport='))?.slice(8);
// --no-game-lines: skip the NBA books' game spread/total request (the
// NBA research collector; the board falls back to the archived line the
// hourly props scan wrote, so the request budget stays where it was).
const gameLines = !process.argv.includes('--no-game-lines');
const ALL = ['nba', 'nfl', 'mlb', 'soccer'];
if (requested && !ALL.includes(requested)) throw new Error('sport must be one of ' + ALL.join(', '));
// Sleeper (2026-12-10, lib/sports/sleeper.mjs): the players file once a day
// and the fantasy adds / drops once an hour, free and keyless, then the
// news-before-books check against the line history this scan just wrote.
// NFL and NBA only; never throws, never fails the run (counts only in the log).
async function readSleeperFor(sport) {
  const load = recordLoader(store), nowMs = Date.now();
  const prior = await load('sleeper', { sport }).catch(() => null);
  const people = await load('players', { sport }).catch(() => null);
  const rec = await readSleeper({ sport, prior, players: people?.players || [], fetchJson: (url, max) => fetchJson(url, {}, fetch, max), now: nowMs });
  if (rec.state !== 'ok') return sleeperLine(rec);
  const games = await scheduledGamesAhead({ load, sport, nowMs, hours: 48 });
  const files = new Map(await Promise.all(lagDates(nowMs).map(async (d) => [d, await loadLineHistory(store, sport, d)])));
  const lag = checkNewsBeforeBooks(rec, { files, games, now: nowMs });
  if (rec.changed || lag.flagged || lag.updated || lag.closed) {
    const { state, changed, partial, ...keep } = rec;
    await writeSportsJson(store, sportsKey('sleeper', { sport }), { schema_version: 1, ...keep, state });
  }
  return sleeperLine(rec, lag);
}
// Game-day weather (lib/sports/weather-track.mjs, 2026-12-11, Owner: "make
// sure we track the rain too", "add multiple sources if possible"): every
// outdoor NFL, MLB and soccer game in the sport's window, from Open-Meteo's
// four forecasts, the Weather Service (US) and the nearest city's Kalshi /
// Polymarket weather markets, then what fell after the game and the grading.
// Free, keyless, no AI; never throws into the run (counts only in the log).
async function readWeatherFor(sport) {
  const load = recordLoader(store), nowMs = Date.now();
  const prior = await load('weather', { sport }).catch(() => null);
  const upcoming = await scheduledGamesAhead({ load, sport, nowMs, hours: WEATHER_RULES.hoursAhead[sport] || 72 });
  const tracked = new Set(Object.keys(prior?.games || {}));
  if (!upcoming.length && !tracked.size) return 'weather: no outdoor game ahead or waiting for its result; nothing read';
  let recent = [];
  if (tracked.size) {
    const status = await load('status', { sport }).catch(() => null);
    recent = (await Promise.all(storedSeasons(status, sport, nowMs).slice(-2).map((season) => load('games', { sport, season }).catch(() => null))))
      .flatMap((r) => r?.games || []).filter((g) => tracked.has(g.game_id));
  }
  const { rec, stats } = await trackWeather({ sport, upcoming, recent, prior, fetchImpl: fetch, now: nowMs });
  await writeSportsJson(store, sportsKey('weather', { sport }), rec);
  return weatherTrackLine(stats);
}
// Reason paragraphs (lib/sports/ai-notes.mjs, 2026-12-10, Owner: "we can use
// haiku reason paragraph on best bets and for any other use case"): Claude
// Haiku writes a short paragraph from the numbers each best bet, issued pick,
// game-day card, book study and Sleeper flag already shows, only when those
// numbers changed. The private Sports ledger enforces SPORTS_AI_MAX_USD.
let notesClient;
async function notesSetup() {
  if (notesClient !== undefined) return notesClient;
  notesClient = null;
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  try { const { createInsightClient } = await import('./insight-provider.mjs'); notesClient = createInsightClient(30000, 'claude'); } catch { notesClient = null; }
  return notesClient;
}
async function notesFor(sport, { summary, sources }) {
  const client = await notesSetup();
  if (!client) return 'reason paragraphs: no ANTHROPIC_API_KEY; template reasons only';
  const load = recordLoader(store), nowMs = Date.now();
  const people = await load('players', { sport }).catch(() => null);
  const names = playerNames(people);
  const sleeperRec = SLEEPER_SPORTS.includes(sport) && sleeperOn() ? await load('sleeper', { sport }).catch(() => null) : null;
  const items = [
    ...(await pickItems({ load, sport, now: nowMs })),
    ...sleeperItems(sport, sleeperRec, names),
    ...studyItems(sport, await load('book-study', { sport }).catch(() => null), nowMs),
    // The game-day report needs this scan's feeds (no second PropLine read).
    ...(sources ? await gameItems({ slateGameDay, ctx: { now: () => nowMs, sportsStore: store, env: process.env, loadPropSources: async () => sources }, sport }) : []),
    ...bestBetItems(sport, summary),
  ];
  const r = await writeNotes({ store, sport, items, client, now: nowMs, deadline: Date.now() + 75000, teamName: teamNamer(sport, people) });
  // The flags carry their paragraph in sleeper.json itself. A fresh,
  // editable copy: `load` returns the shared deep-frozen record
  // (lib/sports/read-cache.mjs), and the same object again for the same key.
  if (sleeperRec && r.notes) {
    const fresh = await readSportsJson(store, sportsKey('sleeper', { sport })).catch(() => null);
    if (fresh && applySleeperNotes(fresh, r.notes, sport, names)) await writeSportsJson(store, sportsKey('sleeper', { sport }), fresh);
  }
  return notesLine(r);
}
// Our own failure reasons, safe for a public log (no lines, names or keys).
// Kalshi, Polymarket US and Polymarket International game lines (2026-12-10,
// lib/sports/venue-games.mjs) and their player-prop ladders (venue-props.mjs):
// free public reads, no key, for the stored games of the next 48 hours,
// written to <sport>/venue-games.json and <sport>/venue-props.json. Never throws.
async function readVenues(sport) {
  const load = recordLoader(store), nowMs = Date.now();
  const games = await scheduledGamesAhead({ load, sport, nowMs, hours: VENUE_RULES.hoursAhead });
  const teams = sport === 'soccer' && games.length ? (await load('players', { sport }).catch(() => null))?.teams || null : null;
  // Kalshi refuses a burst of reads (HTTP 429): checked Dec 31, 2026, 7 of a
  // soccer scan's 38 reads were refused, so 7 of 28 game-line series were
  // missing. Both readers share one paced queue with a retry, as the crowd
  // reads do (lib/crowd/util.mjs): all 28 arrive, in about 19 seconds.
  const fetchAny = (url) => fetchJson(url, {}, fetch, 24 * 1024 * 1024), fetchKalshi = pacedFetch(fetchAny, { gapMs: 400 });
  const fetchOne = (url) => (String(url).startsWith(KALSHI_BASE) ? fetchKalshi(url) : fetchAny(url));
  const [rec, props] = await Promise.all([
    venueGamesOn() ? readVenueGames({ sport, games, teams, now: nowMs, fetchJson: fetchOne }) : null,
    venuePropsOn() ? readVenueProps({ sport, games, teams, now: nowMs, fetchJson: fetchOne }) : null,
  ]);
  if (rec?.state === 'ok') await writeSportsJson(store, sportsKey('venue-games', { sport }), { schema_version: 1, ...rec });
  if (props?.state === 'ok') await writeSportsJson(store, sportsKey('venue-props', { sport }), { schema_version: 1, ...props });
  // Market signals (venue-signals.mjs): one dated point per game and venue
  // when something changed, then grade the moves of games now final. A
  // failure here never touches the venue records above.
  let signals = null;
  if (venueSignalsOn()) {
    try {
      const prior = await load('venue-signals', { sport }).catch(() => null);
      const next = updateSignals(prior, rec?.state === 'ok' ? rec : null, nowMs);
      const status = await load('status', { sport }).catch(() => null);
      const finals = (await Promise.all(storedSeasons(status, sport, nowMs).slice(-2).map((season) => load('games', { sport, season }).catch(() => null))))
        .flatMap((r) => r?.games || []).filter((g) => g.status === 'final');
      const graded = gradeSignals(next, finals, { now: nowMs, sport });
      // Nothing yet and nothing to keep (an empty league): no write.
      if (prior || Object.keys(next.series).length || next.entries.length) await writeSportsJson(store, sportsKey('venue-signals', { sport }), { schema_version: 1, ...next });
      signals = { line: venueSignalsLine(next, graded) };
    } catch { signals = { line: 'prediction-market signals unavailable (unexpected error)' }; }
  }
  return { rec, props, signals };
}
const SAFE_REASONS = new Set(['a current feed is unavailable',
  'a current feed is unavailable; NBA outage evidence retained', 'NBA reference feed unavailable; outage evidence retained', 'recording is unavailable or busy']);
for (const sport of requested ? [requested] : ALL) {
  let feeds = '';
  // The prediction markets come first, apart from PropLine: a skipped or
  // failed PropLine read still records them. The NBA research collector
  // (--no-game-lines) leaves them to the hourly scan.
  let nbaBoard = null;
  let venueRec = null, ladders = null, venueRecorded = false, injuriesRead = null, sourcesRead = null, bestSummary = null, viewRead = null;
  if (gameLines && (venueGamesOn() || venuePropsOn())) {
    try {
      const v = await readVenues(sport);
      venueRec = v.rec; ladders = v.props?.state === 'ok' ? v.props : null;
      if (v.rec) console.log(`${sport}: ${venueGamesLine(v.rec)}`);
      if (v.props) console.log(`${sport}: ${venuePropsLine(v.props)}`);
      if (v.signals) console.log(`${sport}: ${v.signals.line}`);
    } catch { console.log(`${sport}: prediction markets unavailable (unexpected error)`); }
  }
  try {
    // MLB and soccer (2026-12-01) read PropLine only when a stored game
    // starts within 36 hours; soccer asks only for the leagues playing then
    // (one request per league per feed), so the off-season costs nothing.
    // Soccer skips the sportsbook player prices here (books post few soccer
    // player prices); the page reads them on demand. Worst case a day: MLB
    // 3 requests x 15 runs, soccer 6 leagues x 2 x 15, about 225 more.
    let leagues = null;
    if (sport === 'mlb' || sport === 'soccer') {
      const load = recordLoader(store), nowMs = Date.now();
      const near = await gamesAhead({ load, sport, nowMs, hours: 36 });
      if (sport === 'soccer') leagues = (await leaguesAhead({ load, sport, nowMs, hours: 36 })) || [];
      if (!near || (leagues && !leagues.length)) { console.log(`${sport}: no game in the next 36 hours; no line request`); continue; }
      // 2026-12-08: games inside the window only in a competition the line
      // feed does not carry (the Champions League) used to read as "a current
      // feed is unavailable" and fail every run of a midweek UCL slate. No
      // feed league playing = nothing to read, like an empty week; a real
      // feed outage in a covered league still fails the run.
      if (leagues && !proplineKeys(sport, leagues).length) { console.log(`${sport}: ${leagues.length} competition(s) in the next 36 hours, none on the line feed (${leagues.join(', ')}); no line request`); continue; }
    }
    // 'reference' is asked for soccer too (2026-12-03): soccer has no player
    // price read, so it costs no request, but the game spreads / totals /
    // moneylines read only rides with it (loadPropSources' gameLinesJob).
    // Leaving it out meant no soccer game line was ever archived.
    const pmRate = venueRec?.state === 'ok' ? pmUsFeeRate(venueRec) : null;
    // PropLine request budget (2026-12-22, lib/sports/propline-budget.mjs):
    // the day's count from the last scans decides which display-only reads
    // this one leaves out; the NBA research collector reads nothing once the
    // key is low. Lines, injuries and player prices always read.
    const budget = budgetFor(await loadFeedHealth(store).catch(() => null), sport, { research: !gameLines });
    if (budget.level !== 'ok' && budget.level !== 'off') console.log(budgetLine(sport, budget));
    if (budget.skip_all) continue;
    const wanted = ['lines', 'injuries', 'reference', ...(gameLines ? ['game_lines'] : []), ...(sport === 'nba' ? ['lineups'] : [])];
    const { now, sources, retried } = await loadPropSourcesWithRetry({ sport, ...(leagues ? { leagues } : {}), ...(pmRate != null ? { feeRates: { polymarket_us: pmRate } } : {}),
      parts: partsAfterBudget(wanted, budget), ...(budget.drop.includes('extra_books') ? { skip: ['extra_books'] } : {}) });
    sources.propline_budget = { level: budget.level, drop: budget.drop };
    if (retried) console.log(`${sport}: a feed was down, read once more after a short wait (${retried.trim()})`);
    if (sources?.injuries?.state === 'ok') injuriesRead = sources.injuries;
    sourcesRead = sources;
    // Feed states only ("ok", "stale", "rate_limited", "unavailable", ...),
    // plus the provider's HTTP status number for a failed sportsbook read.
    const code = (s) => (s ? ` (http ${s})` : '');
    const kind = (k) => (k ? ` (${k})` : '');
    // The book reads' counts (counts only), on the failure line and, since
    // 2026-12-11, on a good run too (they used to print only when a feed failed):
    // the book grid's extra books' own read (2026-12-10: its state; a failed one
    // never fails the run), lines per extra book and per pick'em app in that read
    // (2026-12-11), a books read split in halves after going over its size cap,
    // and PropLine's own count of today's requests.
    // NFL's game lines (read since 2026-12-13) print here on every run too
    // (2026-12-14): the NFL feeds line below has no game-lines field, so a
    // failed NFL game read showed only as "unavailable" in Data Health.
    const nflGameLines = sport === 'nfl' && sources.reference?.game_lines_state ? ` game_lines=${sources.reference.game_lines_state}${code(sources.reference.game_lines_http_status)}${kind(sources.reference.game_lines_fail_kind)}` : '';
    const bookReads = nflGameLines + (sources.reference?.extra_books_state ? ` extra_books=${sources.reference.extra_books_state}${code(sources.reference.extra_books_http_status)}${kind(sources.reference.extra_books_fail_kind)}` : '')
      + (sources.reference?.extra_lines_seen && Object.keys(sources.reference.extra_lines_seen).length ? ` extra_lines=${pickemCountsLine(sources.reference.extra_lines_seen)}` : '')
      + (sources.reference?.pickem_seen ? ` pickem=${pickemCountsLine(sources.reference.pickem_seen)}` : '')
      + (sources.split_reads?.length ? ` split_reads=${sources.split_reads.join('+')}` : '')
      + (sources.propline_quota ? ` propline_today=${sources.propline_quota.used}${sources.propline_quota.limit ? '/' + sources.propline_quota.limit : ''}` : '')
      + (Number.isFinite(sources.propline_requests) ? ` propline_sent=${sources.propline_requests}` : '') + ` budget=${budget.level}`;
    feeds = `${retried} lines=${sources.lines?.state || '?'}${code(sources.lines?.http_status)} injuries=${sources.injuries?.state || '?'}` + (sport === 'nba'
      || sport === 'mlb' || sport === 'soccer'
      ? ` reference=${sources.reference?.state || '?'}${code(sources.reference?.http_status)}${kind(sources.reference?.fail_kind)} game_lines=${sources.reference?.game_lines_state || '?'}${code(sources.reference?.game_lines_http_status)}${kind(sources.reference?.game_lines_fail_kind)}`
      // NFL book prices (2026-11-13): state, priced lines and distinct books
      // (counts only), so the scheduled run shows whether the feed carries them.
      : ` reference=${sources.reference?.state || '?'}${code(sources.reference?.http_status)}${kind(sources.reference?.fail_kind)} book_lines=${sources.reference?.quotes?.length || 0} books=${new Set((sources.reference?.quotes || []).map((q) => q.book)).size}`)
      // Kalshi NBA player ladders (2026-12-03): counts per series only.
      + (sport === 'nba' && sources.reference?.kalshi ? ' ' + kalshiPropsLine(sources.reference.kalshi) : '')
      + bookReads;
    if (sport === 'nba') {
      const q = sources.reference?.quotes || [];
      feeds += ` book_lines=${q.length} books=${new Set(q.map((x) => x.book)).size} lineups=${sources.lineups?.state || '?'} confirmed_teams=${sources.lineups?.teams?.length || 0}`;
      // The NBA's official injury report (2026-12-22, nba-market-6): state,
      // source and counts only (no player names in the public log).
      const o = sources.injuries?.official;
      if (o) feeds += ` official=${o.state}:${o.source}${o.source === 'nba_pdf' ? ` propline_injuries=${o.propline_state || '?'}${code(o.propline_http_status)}${kind(o.propline_fail_kind)} probes=${o.probes ?? 0}` : ''}`
        + (o.state === 'ok' ? ` official_players=${o.players ?? 0} matched=${o.matched ?? 0} changed=${o.changed ?? 0} added=${o.added ?? 0}${o.not_submitted?.length ? ` not_submitted=${o.not_submitted.length}` : ''}` : '');
      // The same read on every scan, not only in a failed run's message
      // (2026-12-22: the first live scan after #1111 could not show it).
      console.log(`nba: official injury report ${o ? `${o.state} from ${o.source || '?'}${o.state === 'ok' ? `; ${o.players ?? 0} players, ${o.matched ?? 0} matched, ${o.changed ?? 0} changed, ${o.added ?? 0} added${o.not_submitted?.length ? `, ${o.not_submitted.length} teams not submitted` : ''}` : ''}` : 'not read (switch off or no injury read)'}`);
    }
    // Feed states and PropLine's count for Data Health (audit 2026-12-13,
    // SB-4), written before a failed feed can end the run. Never fails it.
    try {
      const fh = await recordFeedHealth(store, sport, sources, Date.now());
      const q = quotaView(fh?.propline);
      if (q?.warn) console.log(`${sport}: PropLine requests today ${q.used} of ${q.limit}, over ${Math.round(q.share * 100)}% of the free daily allowance`);
    } catch (err) { console.log(`${sport}: feed health not recorded (${String(err?.message || err).slice(0, 80)})`); }
    const feedsOk = sources.lines.state === 'ok' && sources.injuries.state === 'ok';
    if (!feedsOk && sport !== 'nba') throw new Error('a current feed is unavailable');
    const view = await recommendationsView({ load: recordLoader(store), sport, now, tz: 'America/Los_Angeles', sources });
    viewRead = view;
    // Every matched pregame line, for the model check's real-line score
    // (counts only in the log).
    const archived = await archiveLines({ store, sport, lines: view.line_index, gameLines: view.game_line_index || [], now });
    console.log(`${sport}: line archive ${archived.state}; ${archived.added} new lines, ${archived.moved} moved, ${archived.games || 0} game spreads/totals`);
    // Each venue's main line joins the books' game rows as an extra book.
    if (venueRec?.state === 'ok') {
      if (Array.isArray(view.game_book_index)) mergeVenueRows(view.game_book_index, venueRec, sport);
      else Object.defineProperty(view, 'game_book_index', { value: mergeVenueRows([], venueRec, sport) });
      venueRecorded = true;
    }
    // Every step of every line (lib/sports/line-history.mjs; counts only).
    // `closing`: each book's exact price at this read too (closing-prices.mjs).
    const history = await recordLineHistory({ store, sport, view, sources, now, ladders, closing: true, clock: Date.now });
    console.log(`${sport}: line history ${history.state}; ${history.steps} steps in ${history.files} day file(s)${closingLine(history)}`);
    if (bookReads) console.log(`${sport}: book reads;${bookReads}`);
    // Stale-line flags on the picks, from that history (lib/sports/stale-line.mjs; counts only).
    const stale = await attachStaleLines({ store, sport, view, now });
    console.log(`${sport}: stale lines ${stale.state}; ${stale.flagged ?? 0} flagged (${stale.with ?? 0} with, ${stale.against ?? 0} against), rule ${stale.rule || 'off'}, ${stale.dropped ?? 0} dropped`);
    // How the feed's lines were tied to stored players (counts only).
    const m = view.matching || {};
    console.log(`${sport}: lines matched by id ${m.id || 0}, by name ${m.name || 0}, by name variant ${m.variant || 0}; ${m.unmatched_players || 0} player names not matched`);
    let evidence = null;
    if (sport === 'nba') {
      // The research evidence and the props record are separate files under
      // separate leases. Since 2026-11-17 (Owner choice) a research capture
      // that fails or finds another collector busy no longer stops the props
      // record: the run notes it as a warning and records the props anyway.
      evidence = await captureNBAResearch({ store, view, now, clock: Date.now });
      if (evidence.state === 'busy') console.log('nba: another collector is recording evidence; recording the props anyway');
      else if (evidence.state !== 'ok') {
        // Which step stopped and a fixed error label (researchFailure), so the
        // run says why without printing keys or provider text.
        const f = evidence.failure;
        console.log(`::warning::nba: research recording failed${f ? ` (research=${f.step}/${f.kind})` : ''}; recording the props anyway`);
      } else if (evidence.skipped) console.log(`::warning::nba: research capture left out for ${evidence.skipped} game(s) (research=${evidence.failure?.step}/${evidence.failure?.kind}); the other games were saved`);
    }
    // A feed the picks need is down: no pick can be recorded, but the pass log
    // (2026-12-13) notes it per game, so the record says why (best effort).
    const blocked = !feedsOk ? (sources.lines.state !== 'ok' ? 'lines_unavailable' : 'injuries_unavailable') : sport === 'nba' && sources.reference?.state !== 'ok' ? 'reference_unavailable' : null;
    if (blocked && sport === 'nba') {
      const logged = await capturePropPicks({ store, view, clock: Date.now, blocked });
      console.log(`nba: pass log ${logged.state}; every game blocked: ${blocked}`);
    }
    if (!feedsOk) throw new Error('a current feed is unavailable; NBA outage evidence retained');
    if (sport === 'nba' && sources.reference?.state !== 'ok') throw new Error('NBA reference feed unavailable; outage evidence retained');
    const result = await capturePropPicks({ store, view, lines: sources.lines.lines, clock: Date.now });
    if (result.state === 'busy') { console.log(`${sport}: another scan is recording picks; existing records preserved`); continue; }
    if (result.state !== 'ok') throw new Error('recording is unavailable or busy');
    // The board the props page serves until the Owner presses Refresh
    // (lib/sports/saved-board.mjs, 2026-12-22): this scan's own view (the
    // page's default Pacific window, with the stale-line flags above), on a
    // copy tagged with the outlier-book bets the page used to add on every
    // open, so the record above is unchanged. Best effort: a failed save
    // leaves the page building the board live, as before. Full scans only
    // (the NBA research collector reads no game lines).
    if (gameLines && boardSavable(view, { sport, now })) {
      try {
        const board = JSON.parse(JSON.stringify(view));
        await attachOutlierBooks({ store, sport, view: board, model: view.model || null, now });
        const rec = boardRecord(board, { sport, now, tracking: result, researchTracking: evidence });
        // The same scan ranks today's player lines just below. Save once.
        if (sport === 'nba') nbaBoard = rec;
        else console.log(savedBoardLine(sport, rec, await writeSavedBoard(store, sport, rec)));
      } catch (err) { console.log(`${sport}: saved board not written (${String(err?.message || err).split('\n')[0].slice(0, 80)})`); }
    }
    if (sport === 'nba') console.log(`nba: ${view.games.filter((g) => g.state === 'pass').length} games passed; tracking history covers ${view.sources.tracking.games} games`);
    // Why games got no pick (2026-12-04): the furthest check any standard
    // line reached per game, plus every line's failed check (counts only).
    if (sport === 'nba' && view.sources.lineups) {
      const w = nbaPassSummary(view.games), L = view.sources.lineups;
      const fmt = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ');
      console.log(`nba: pick checks: ${w.checked} games checked, ${w.picked} with a pair, ${w.limited} with one pick, ${w.waiting} waiting, ${w.no_lines} with no checked line; games stopped at: ${fmt(w.games)}; lines failing: ${fmt(w.lines)}; lineup feed ${L.state} (${L.teams} teams confirmed; lines with no lineup role: ${fmt(L.miss || {}) || 'none'}); rules ${view.rank_version}; games with no pair but a priced line for both teams: above 50% ${w.both_teams['50']}, above 45% ${w.both_teams['45']}`);
    }
    // NFL book picks (2026-11-30): how many games have a line priced by 3+
    // books, and how many book lines the feed carried (counts only).
    const booked = sport === 'nfl' && view.rank_version?.startsWith('nfl-market-')
      ? `; ${view.games.filter((g) => g.picks?.length).length} with a book-priced pick (reference=${sources.reference?.state || '?'}${code(sources.reference?.http_status)}${kind(sources.reference?.fail_kind)} book_lines=${sources.reference?.quotes?.length || 0})` : '';
    console.log(`${sport}: ${view.games.length} games checked; ${result.added} pregame props recorded; ${result.closings || 0} closing lines noted${booked}`);
  } catch (err) {
    failed = true;
    const reason = SAFE_REASONS.has(err?.message) ? err.message : `unexpected ${err?.name || 'error'}`;
    console.error(`${sport}: prop refresh failed (${reason};${feeds || ' feeds not read'}); existing record preserved`);
  } finally {
    // No PropLine view this run (no game in its window, or a failed read):
    // the venues' rows still go into the line history on their own.
    if (venueRec?.state === 'ok' && !venueRecorded) {
      const h = await recordLineHistory({ store, sport, view: { game_book_index: mergeVenueRows([], venueRec, sport) }, sources: {}, now: Date.parse(venueRec.fetched_utc) || Date.now(), closing: true, clock: Date.now }).catch(() => null);
      console.log(`${sport}: prediction-market line history ${h?.state || 'unavailable'}; ${h?.steps ?? 0} steps${closingLine(h)}`);
    }
    if (gameLines && SLEEPER_SPORTS.includes(sport) && sleeperOn()) {
      const line = await readSleeperFor(sport).catch((err) => 'sleeper: unavailable (' + String(err?.message || 'error').split('\n')[0].slice(0, 80) + ')');
      console.log(`${sport}: ${line}`);
    }
    // Game-day weather before best bets, so its tags read this scan's copy.
    if (gameLines && WEATHER_SPORTS.includes(sport) && weatherOn()) {
      const line = await readWeatherFor(sport).catch((err) => 'weather: unavailable (' + String(err?.message || 'error').split('\n')[0].slice(0, 80) + ')');
      console.log(`${sport}: ${line}`);
    }
    // The day's best-bets summary (lib/sports/best-bets.mjs, 2026-12-10),
    // ranked from the line history just written: the first copy after 10 AM
    // ET and the newest copy of each game before it starts are frozen for
    // grading. No new request, no AI. Counts only in the log.
    if (gameLines && bestBetsOn()) {
      const b = await freezeBestBets({ store, load: recordLoader(store), sport, now: Date.now(), injuries: injuriesRead });
      bestSummary = b.summary || null;
      console.log(`${sport}: best bets ${b.state}${b.state === 'ok' ? `; ${b.picks} picks, ${b.games} game copies${b.first ? ', first copy of the day' : ''}` : ''}${injuriesRead ? '' : ' (no injury report)'}`);
    }
    if (nbaBoard) {
      nbaBoard.view.rankings = nbaRankedPlayers(bestSummary);
      try { console.log(savedBoardLine(sport, nbaBoard, await writeSavedBoard(store, sport, nbaBoard))); }
      catch { console.log('nba: saved board not written'); }
    }
    // Probability ranges kept score (lib/sports/distribution-record.mjs,
    // 2026-12-11): the model's and the market's curve for every player stat
    // of today's games not started yet, from the line history just written;
    // the last copy before each game is graded by the data job. No new
    // request, no AI. Counts only in the log.
    if (gameLines && distributionsOn()) {
      const d = await freezeDistributions({ store, load: recordLoader(store), sport, now: Date.now() });
      console.log(`${sport}: probability ranges ${d.state}${d.state === 'ok' ? `; ${d.games} games priced, ${d.changed} copies changed` : ''}`);
    }
    if (gameLines && aiNotesOn()) {
      const line = await notesFor(sport, { summary: bestSummary, sources: sourcesRead }).catch(() => 'reason paragraphs unavailable (unexpected error)');
      console.log(`${sport}: ${line}`);
    }
    // The All picks page's record (lib/sports/all-picks.mjs, 2026-12-31): the
    // board's picks and the Best bets just ranked, one line each with every
    // place that takes the bet and the best one first. Only after a current
    // line read, so a skipped scan keeps the older copy with its own time.
    // Then the best picks' own score (all-picks-record.mjs, 2027-01-01): each
    // is kept at its first listing and graded after its game, on every scan,
    // also one that read no lines. No new request, no AI. Counts only in the log.
    if (gameLines && allPicksOn()) {
      const why = (err) => String(err?.message || err).split('\n')[0].slice(0, 80);
      let rec = null;
      if (sourcesRead?.lines?.state === 'ok') {
        try { rec = await buildAllPicks({ sport, now: Date.now(), store, load: recordLoader(store), view: viewRead, injuries: injuriesRead }); }
        catch (err) { console.log(`${sport}: all picks not built (${why(err)})`); }
      }
      try {
        const kept = await updateAllPicksRecord({ store, load: recordLoader(store), sport, rec, best: isBest, now: Date.now() });
        if (rec) rec.record = kept.summary;
        console.log(recordLine(sport, kept));
      } catch (err) { console.log(`${sport}: best picks record not updated (${why(err)})`); }
      if (rec) {
        try { console.log(allPicksLine(sport, rec, await writeAllPicks(store, sport, rec))); }
        catch (err) { console.log(`${sport}: all picks not written (${why(err)})`); }
      }
    }
    // The heavy Owner MCP answers (board, safe overs, game day, best bets),
    // built once from this scan's feed read with the tools' own code and
    // saved for the MCP and the Props board tab (lib/sports/mcp-slate.mjs,
    // 2026-12-22). After the reason paragraphs, so game day carries them.
    // No new request, no AI. Counts only in the log.
    if (gameLines && sourcesRead && mcpSlateOn()) {
      try {
        const rec = await buildMcpSlate({ sport, now: Date.now(), store, env: process.env, sources: sourcesRead, builders: { slateBoard, slateSafeOvers, slateGameDay, bestBetsView, recordLoader } });
        console.log(mcpSlateLine(sport, rec, await writeMcpSlate(store, sport, rec)));
      } catch (err) { console.log(`${sport}: saved MCP slate not written (${String(err?.message || err).split('\n')[0].slice(0, 80)})`); }
    }
  }
}
if (failed) process.exitCode = 1;
