// League ingestion: provider files → Sports records in the private store.
// Run daily by .github/workflows/sports-data.yml through
// scripts/sports-ingest.mjs, once per league. Each league keeps its current
// and previous season. A finished season is fetched once and then left
// alone. A bad upstream file never replaces good stored data: the run records
// the failure in the status record and keeps what was there.
//
// An adapter (lib/sports/nflverse.mjs, lib/sports/hoopr.mjs) supplies:
//   sport, source, version
//   modelHistory                       older finished seasons kept for the
//                                      stat model only (pages show two)
//   teamHistory                        optional: more older seasons of games
//                                      (not stored) for the team game model
//                                      only, read from the same schedule
//                                      download (NFL games.csv has every year)
//   games(fetchText, seasons)          → Map(season → games), or throws
//   rows(fetchText, season, games)     → { rows, rejected } or null when not published yet
//   players(fetchText, rowsBySeason, current, { people, stored, now }) →
//     { players, notes, integrity, warnings } (the last three optional)
//     `people` holds player records the adapter returned from refreshed
//     seasons (newest season wins); `stored` holds the last players record.
//   rows() may also return `notes` and `integrity` (counts for the status
//     record's integrity block, e.g. NFL games added from snap counts).
//   extras(fetchText, current, notes)  optional → { injuries } records to write
//   check(fetchText, { rowsBySeason, gamesBySeason, players, current, now, refreshed })
//     optional → integrity counts and warnings (e.g. NBA box score vs final
//     score). `refreshed`: the seasons re-read this run (a finished season
//     kept as stored was checked when it was read). Never throws into the
//     run; a failure is noted.
//
// Each provider file is downloaded at most once per run (the NFL players
// file is read by both the snap counts and the players step).
import { SPORTS_SCHEMA_VERSION } from './schema.mjs';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { seasonFor, localDate } from './time.mjs';
import { packRows, unpackRows } from './rows.mjs';
import { buildModel, modelSummary, liveRecordChecks, liveRecordCheck, LIVE_RECORD_RULE } from './models.mjs';
import { propRecordView } from './prop-record.mjs';
import { buildTeamModel, teamModelSummary, teamJointRecords } from './team-model.mjs';
import { fitJoint, GAME_STATS } from './joint.mjs';
import { loadRealLines, withGameLines } from './line-archive.mjs';
import { loadMirrorLines } from './mirror-seed.mjs';
import { readKalshiGames, updateWinByRecord, winByRecordSummary } from './win-by.mjs';
import { refreshMarketCheck, marketCheckSummary, marketCheckOn } from './soccer-market-check.mjs';
import { staleLineOn, updateStaleLineRecord } from './stale-line.mjs';
import { bestBetsOn, updateBestBetsRecord } from './best-bets.mjs';
import { updateDistributionRecord, trustedWidthStats, loadDistributionRecord, playerWidthLosing } from './distribution-record.mjs';
import { distributionsOn } from './distribution.mjs';

const SHRINK_GUARD = 0.8; // a refreshed season may not lose more than 20% of its stored rows

// `keep(url)` false: not held in memory (soccer match summaries, ~430 KB
// each, are read once and dropped).
function once(fetchText, keep = () => true) {
  const seen = new Map();
  return (url) => {
    if (!keep(url)) return Promise.resolve().then(() => fetchText(url));
    if (!seen.has(url)) seen.set(url, Promise.resolve().then(() => fetchText(url)));
    return seen.get(url);
  };
}

// `kalshi`: also read Kalshi's open game-winner and win-by markets (free
// public API, at most two pages per series: 4 for NBA / NFL / MLB, 14 for
// soccer's seven competitions; scripts/sports-ingest.mjs turns it on
// unless SPORTS_KALSHI=0). The live win-by record runs either way.
// `marketCheck`: soccer only, football-data.co.uk's closing 1X2 prices and
// scores against the frozen forecasts (lib/sports/soccer-market-check.mjs;
// off with SPORTS_MARKET_CHECK=0).
// A game counts as overdue for its final score 6 hours after its start.
export const FINALS_BEHIND_MS = 6 * 3600e3;

// History-only seasons (2026-12-07): `archiveHistory` older finished seasons
// beyond the model's, newest first. One new season a run keeps a run short.
export const ARCHIVE_PER_RUN = 1;
export function archiveSeasonsFor(adapter, current) {
  return Array.from({ length: adapter.archiveHistory || 0 }, (_, i) => current - 2 - (adapter.modelHistory || 0) - i);
}

export async function ingestLeague({ adapter, store, fetchText: fetchRaw, now = Date.now(), log = () => {}, dryRun = false, kalshi = false, marketCheck = true }) {
  const sport = adapter.sport;
  const fetchText = once(fetchRaw, adapter.cacheUrl);
  const integrity = { checked_utc: new Date(now).toISOString(), seasons: {}, warnings: [] };
  const nowIso = new Date(now).toISOString();
  const statusKey = sportsKey('status', { sport });
  const base = { schema_version: SPORTS_SCHEMA_VERSION, sport, source: adapter.source, adapter_version: adapter.version };
  const prior = await readSportsJson(store, statusKey).catch(() => null);
  const current = seasonFor(sport, localDate(now, 'America/New_York'));
  const seasons = [current - 1, current];
  const history = Array.from({ length: adapter.modelHistory || 0 }, (_, i) => current - 2 - i).reverse();
  const notes = [];
  const writes = [];
  let invalid = false;
  try {
    const storedPlayers = await readSportsJson(store, sportsKey('players', { sport })).catch(() => null);
    // Shared with the adapter: soccer's team code registry (kept in the
    // players record) and its per-run match summary budget.
    const ctx = { teams: storedPlayers?.teams && typeof storedPlayers.teams === 'object' ? { ...storedPlayers.teams } : {},
      budget: adapter.rowBudget ? { left: adapter.rowBudget } : null, now,
      storedPlayers: Array.isArray(storedPlayers?.players) ? storedPlayers.players : [] };
    const gamesBySeason = await adapter.games(fetchText, [...history, ...seasons], notes, ctx);
    const counts = { games: 0, player_games: 0, players: 0 };
    const rowsBySeason = new Map(), people = new Map(), refreshed = new Set();
    const stored = new Map((Array.isArray(storedPlayers?.players) ? storedPlayers.players : []).map((p) => [p.player_id, p]));
    // An adapter that reads rows incrementally (soccer) fills the current
    // season first.
    for (const season of adapter.newestFirst ? [...seasons].reverse() : seasons) {
      const seasonGames = gamesBySeason.get(season) || [];
      // Postponed games are replayed under a new id, so they do not hold a season open.
      // A season with games filled from a backup source (NBA.com, box_source)
      // stays open, so the main source's own rows replace them later.
      let complete = seasonGames.length > 0 && seasonGames.every((g) => ['final', 'canceled', 'postponed'].includes(g.status)) && !seasonGames.some((g) => g.box_source);
      const storedGames = await readSportsJson(store, sportsKey('games', { sport, season })).catch(() => null);
      const storedRows = await readSportsJson(store, sportsKey('player-games', { sport, season })).catch(() => null);
      const fresh = season === current || !storedRows || !storedGames || storedRows.adapter_version !== adapter.version || storedRows.complete !== true
        // A stored game the adapter now leaves out (soccer's All-Star games).
        || (ctx.leftOut?.size > 0 && (storedGames.games || []).some((g) => ctx.leftOut.has(g.game_id)));
      if (!fresh) {
        log(`${sport} ${season}: finished season already stored, kept as is`);
        const kept = unpackRows(storedRows);
        rowsBySeason.set(season, kept);
        counts.games += (storedGames.games || []).length;
        counts.player_games += kept.length;
        continue;
      }
      if (!seasonGames.length) {
        if (season === current) { notes.push(`no ${season} schedule published yet`); rowsBySeason.set(season, []); continue; }
        throw new Error(`${adapter.source} has no ${season} games`);
      }
      const keptRows = storedRows && storedRows.adapter_version === adapter.version ? unpackRows(storedRows) : [];
      const out = await adapter.rows(fetchText, season, seasonGames, { ...ctx, stored: keptRows });
      let rows = [];
      if (out == null) {
        if (season !== current) throw new Error(`${adapter.source} player stats for ${season} are unavailable`);
        notes.push(`no ${season} player stats published yet`);
      } else {
        // A row for a game that is not final yet (a file read mid-game, or a
        // schedule that has not caught up) would show a partial stat line in
        // logs and averages. It waits for the next run.
        const finals = new Set(seasonGames.filter((g) => g.status === 'final').map((g) => g.game_id));
        rows = out.rows.filter((r) => finals.has(r.game_id));
        if (rows.length < out.rows.length) log(`${sport} ${season}: ${out.rows.length - rows.length} player games held back until their game is final`);
        for (const p of out.people || []) people.set(p.player_id, p);
        if (out.rejected.length) { invalid = true; notes.push(`${season}: ${out.rejected.length} player rows failed validation and were skipped`); }
        notes.push(...(out.notes || []));
        if (out.integrity) integrity.seasons[season] = out.integrity;
        // Rows still to read (soccer's capped backfill): not complete yet.
        if (out.partial) complete = false;
        refreshed.add(season);
      }
      const before = Array.isArray(storedRows?.rows) ? storedRows.rows.length : 0;
      if (before > 50 && rows.length < before * SHRINK_GUARD) {
        throw new Error(`${season} player stats shrank from ${before} to ${rows.length} rows; kept the stored copy`);
      }
      const envelope = { ...base, season, generated_utc: nowIso, complete };
      writes.push([sportsKey('games', { sport, season }), { ...envelope, games: seasonGames }]);
      writes.push([sportsKey('player-games', { sport, season }), { ...envelope, ...packRows(rows) }]);
      rowsBySeason.set(season, rows);
      counts.games += seasonGames.length;
      counts.player_games += rows.length;
      log(`${sport} ${season}: ${seasonGames.length} games, ${rows.length} player games${complete ? ' (season finished)' : ''}`);
    }
    // Finals the sources are behind on (2026-12-05): current-season games
    // that started over 6 hours ago and are still not final in what was just
    // read. The job running is not enough: in Dec 2026 hoopR stopped
    // updating for days while every run finished "ok".
    {
      const cur = gamesBySeason.get(current) || [];
      const behind = cur.filter((g) => !['final', 'canceled', 'postponed'].includes(g.status) && !g.time_tbd &&
        Date.parse(g.start_utc) < now - FINALS_BEHIND_MS && Date.parse(g.start_utc) > now - 30 * 86400e3);
      const oldest = behind.map((g) => g.local_date || String(g.start_utc).slice(0, 10)).sort()[0] || null;
      integrity.finals_behind = { games: behind.length, oldest_date: oldest };
      if (behind.length) integrity.warnings.push(`${behind.length} finished games have no final score yet (oldest ${oldest})`);
    }
    // Older finished seasons for the model: fetched once, then left alone. A
    // miss here is noted and never fails the run.
    const modelRows = [], modelSeasons = [], missingHistory = [];
    for (const season of history) {
      try {
        const storedGames = await readSportsJson(store, sportsKey('games', { sport, season })).catch(() => null);
        const storedRows = await readSportsJson(store, sportsKey('player-games', { sport, season })).catch(() => null);
        if (storedGames && storedRows && storedRows.adapter_version === adapter.version && storedRows.complete === true) {
          modelRows.push(...unpackRows(storedRows));
          modelSeasons.push(season);
          continue;
        }
        const seasonGames = gamesBySeason.get(season) || [];
        if (!seasonGames.length || !seasonGames.every((g) => ['final', 'canceled', 'postponed'].includes(g.status))) throw new Error('schedule is not finished');
        const out = await adapter.rows(fetchText, season, seasonGames, { ...ctx, stored: [] });
        if (!out?.rows?.length) throw new Error('no player stats');
        if (out.partial) throw new Error('player stats not fully read yet');
        if (out.rejected.length) notes.push(`${season}: ${out.rejected.length} player rows failed validation and were skipped`);
        if (out.integrity) integrity.seasons[season] = out.integrity;
        notes.push(...(out.notes || []));
        refreshed.add(season);
        const envelope = { ...base, season, generated_utc: nowIso, complete: true };
        writes.push([sportsKey('games', { sport, season }), { ...envelope, games: seasonGames }]);
        writes.push([sportsKey('player-games', { sport, season }), { ...envelope, ...packRows(out.rows) }]);
        modelRows.push(...out.rows);
        modelSeasons.push(season);
        log(`${sport} ${season}: ${seasonGames.length} games, ${out.rows.length} player games (kept for the model)`);
      } catch (err) {
        missingHistory.push(season);
        log(`${sport} ${season}: history for the model unavailable (${String(err?.message || err).slice(0, 80)})`);
      }
    }
    if (missingHistory.length) notes.push('older seasons for the model are unavailable: ' + missingHistory.join(', '));
    // Older finished seasons kept for history only (2026-12-07): player logs,
    // averages, hit counts and matchups read them; the model never does.
    // Fetched once each, at most ARCHIVE_PER_RUN a run, through the same
    // checks as any season; then left alone.
    const archiveSeasons = [], archiveWaiting = [];
    let archiveLeft = ARCHIVE_PER_RUN;
    for (const season of archiveSeasonsFor(adapter, current)) {
      try {
        const storedGames = await readSportsJson(store, sportsKey('games', { sport, season })).catch(() => null);
        const storedRows = await readSportsJson(store, sportsKey('player-games', { sport, season })).catch(() => null);
        if (storedGames && storedRows && storedRows.adapter_version === adapter.version && storedRows.complete === true) { archiveSeasons.push(season); continue; }
        if (archiveLeft <= 0) { archiveWaiting.push(season); continue; }
        archiveLeft -= 1;
        // No live fill-ins (NBA.com) for a season long finished.
        const actx = { ...ctx, now: undefined, stored: [] };
        const seasonGames = (await adapter.games(fetchText, [season], [], actx)).get(season) || [];
        if (!seasonGames.length || !seasonGames.every((g) => ['final', 'canceled', 'postponed'].includes(g.status))) throw new Error('schedule is not finished');
        const out = await adapter.rows(fetchText, season, seasonGames, actx);
        if (!out?.rows?.length) throw new Error('no player stats');
        if (out.partial) throw new Error('player stats not fully read yet');
        const finals = new Set(seasonGames.filter((g) => g.status === 'final').map((g) => g.game_id));
        const rows = out.rows.filter((r) => finals.has(r.game_id));
        const off = out.integrity?.box_points_off ?? out.integrity?.box_runs_off ?? 0;
        integrity.archive = { ...(integrity.archive || {}), [season]: { games: seasonGames.length, player_games: rows.length, rejected: out.rejected.length, ...(out.integrity || {}) } };
        if (out.rejected.length) notes.push(`${season} (history): ${out.rejected.length} player rows failed validation and were skipped`);
        if (off) integrity.warnings.push(`${season} (history): ${off} games whose player totals differ from the final score`);
        const envelope = { ...base, season, generated_utc: nowIso, complete: true, history_only: true };
        writes.push([sportsKey('games', { sport, season }), { ...envelope, games: seasonGames }]);
        // Names of this season's players: the players file keeps only the
        // current seasons' players, so a retired one would read as an id.
        const ids = new Set(rows.map((r) => r.player_id));
        const names = {};
        for (const p of [...(out.people || []), ...(out.names || [])]) if (p?.player_id && ids.has(p.player_id) && p.name && !names[p.player_id]) names[p.player_id] = String(p.name).slice(0, 80);
        writes.push([sportsKey('player-games', { sport, season }), { ...envelope, names, ...packRows(rows) }]);
        archiveSeasons.push(season);
        log(`${sport} ${season}: ${seasonGames.length} games, ${rows.length} player games, ${off} box totals off (kept for history only)`);
      } catch (err) {
        archiveWaiting.push(season);
        log(`${sport} ${season}: history season unavailable (${String(err?.message || err).slice(0, 80)})`);
      }
    }
    if (archiveWaiting.length) notes.push('older history seasons still to read: ' + archiveWaiting.join(', '));
    const { players, notes: playerNotes = [], integrity: rosterCounts = null, warnings: rosterWarnings = [] } = await adapter.players(fetchText, rowsBySeason, current, { people, stored, now });
    Object.assign(integrity, rosterCounts || {});
    integrity.warnings.push(...rosterWarnings);
    const keepIds = new Set([...rowsBySeason.values()].flat().map((r) => r.player_id));
    const known = new Set(players.map((p) => p.player_id));
    const unmatched = [...keepIds].filter((id) => !known.has(id)).length;
    if (unmatched) { invalid = true; notes.push(`${unmatched} players in the game logs are missing from the players file`); }
    notes.push(...playerNotes);
    counts.players = players.length;
    writes.push([sportsKey('players', { sport }), { ...base, generated_utc: nowIso, players, ...(Object.keys(ctx.teams).length ? { teams: ctx.teams } : {}) }]);
    // Extra records (the NFL official injury report). A miss is noted only.
    if (adapter.extras) {
      try {
        const extra = await adapter.extras(fetchText, current, notes);
        if (extra?.injuries) {
          writes.push([sportsKey('injuries', { sport }), { ...base, generated_utc: nowIso, ...extra.injuries }]);
          integrity.injury_report = { week: extra.injuries.week ?? null, players: extra.injuries.reports?.length || 0 };
        }
      } catch (err) { notes.push('extra records unavailable'); log(`${sport} extras failed: ${String(err?.message || err).slice(0, 80)}`); }
    }
    // Cross-checks (NBA box points vs the final score, a second source).
    if (adapter.check) {
      try {
        const checked = await adapter.check(fetchText, { rowsBySeason, gamesBySeason, players, current, now, log, refreshed });
        if (checked) { const { warnings = [], ...rest } = checked; Object.assign(integrity, rest); integrity.warnings.push(...warnings); }
      } catch (err) { integrity.warnings.push('cross-check unavailable'); log(`${sport} cross-check failed: ${String(err?.message || err).slice(0, 80)}`); }
    }
    // Records an adapter keeps beside the games (the NBA referees log) and
    // checks to attach to the model. A miss is noted only.
    let attach = null, research = null;
    if (adapter.records) {
      try {
        const out = await adapter.records(fetchText, { gamesBySeason, rowsBySeason, current, now, log,
          read: (kind) => readSportsJson(store, sportsKey(kind, { sport })).catch(() => null) });
        for (const [kind, value] of out?.writes || []) writes.push([sportsKey(kind, { sport }), { ...base, generated_utc: nowIso, ...value }]);
        if (out?.integrity) Object.assign(integrity, out.integrity);
        attach = out?.model || null;
        research = out?.research || null;
      } catch (err) { notes.push('extra records unavailable'); log(`${sport} records failed: ${String(err?.message || err).slice(0, 80)}`); }
    }
    // Stale-line flags (lib/sports/stale-line.mjs): grade the flagged lines
    // in the line history of finished game days and the rule from the issued
    // picks. Best effort: a miss is noted only.
    let staleCheck = null;
    if (staleLineOn()) {
      try {
        const propPicks = (await Promise.all(seasons.map((season) => readSportsJson(store, sportsKey('prop-record', { sport, season })).catch(() => null)))).flatMap((r) => (Array.isArray(r?.picks) ? r.picks : []));
        const prior = await readSportsJson(store, sportsKey('stale-lines', { sport })).catch(() => null);
        const out = await updateStaleLineRecord({ store, sport, games: [...gamesBySeason.values()].flat(), rows: [...rowsBySeason.values()].flat(), prior, propPicks, now });
        writes.push([sportsKey('stale-lines', { sport }), { ...base, ...out.record }]);
        staleCheck = out.check;
        integrity.stale_lines = { dates_read: out.run.dates_read, dates_unreadable: out.run.dates_unreadable, graded: out.run.graded, kept: out.run.entries, rule: out.check.rule.state };
      } catch (err) { notes.push('stale-line grading unavailable'); log(`${sport} stale lines failed: ${String(err?.message || err).slice(0, 80)}`); }
    }
    // Refit the stat forecasts on the same rows. A failure keeps the stored
    // model and is noted; the game data still lands.
    let model = null;
    try {
      const allRows = [...modelRows, ...[...rowsBySeason.values()].flat()];
      // Real PrizePicks lines (issued props + the line archive) to score the
      // check at; a failed read only means the check has none this run.
      const finalDates = [...new Set(allRows.map((r) => r.date).filter(Boolean))];
      // Game spreads and totals for the model's game-lines check: the
      // schedule's own (NFL), or the ones the NBA props scan archived (read
      // from the same archive files).
      const archivedGameLines = new Map();
      const lines = [
        ...(await loadRealLines({ store, sport, dates: finalDates, seasons: [...modelSeasons, ...seasons], gameLines: archivedGameLines }).catch(() => [])),
        // The public PrizePicks mirror seed (committed, read from the checkout).
        ...(await loadMirrorLines(sport)),
      ];
      const allGames = withGameLines([...gamesBySeason.values()].flat(), archivedGameLines);
      // Player width (sports-model-12): a stat the live record scores worse
      // with his own width is refit without it (the stored record, so one run
      // behind; nothing when the record is off or unread).
      const playerWidthBlocked = distributionsOn() ? playerWidthLosing((await loadDistributionRecord(store, sport))?.summary) : {};
      model = buildModel({ sport, rows: allRows, now, lines, games: allGames, research, playerWidthBlocked });
      if (attach) Object.assign(model, attach);
      if (staleCheck) model.stale_line = staleCheck;
      // The live record check (2026-12-13, models.mjs liveRecordChecks): each
      // stat's Brier on the prop record's graded picks, from the stored
      // record (one run behind). Past LIVE_RECORD_RULE the stat's chance is
      // hidden everywhere. Best effort: a miss leaves the stats as they were.
      try {
        const load = (kind, opts = {}) => readSportsJson(store, sportsKey(kind, { sport, ...opts }));
        const rec = await propRecordView({ load, sport, seasons, now, limit: 1 });
        const live = liveRecordChecks(rec.by_stat, new Date(now).toISOString());
        for (const [stat, lr] of Object.entries(live)) if (model.evaluation?.[stat]) model.evaluation[stat].live_record = lr;
        const hidden = Object.keys(live).filter((stat) => liveRecordCheck(model.evaluation?.[stat]));
        if (hidden.length) log(`${sport} model chance hidden (live record Brier over ${LIVE_RECORD_RULE.brier} on ${LIVE_RECORD_RULE.min}+ picks): ${hidden.join(', ')}`);
      } catch (err) { notes.push('live record check unavailable'); log(`${sport} live record check failed: ${String(err?.message || err).slice(0, 80)}`); }
      model.seasons = [...modelSeasons, ...seasons.filter((x) => rowsBySeason.has(x))];
      writes.push([sportsKey('model', { sport }), { ...base, ...model }]);
      for (const [stat, ev] of Object.entries(model.evaluation)) log(`${sport} model ${stat}: ${ev.status}, ${ev.test?.n ?? 0} holdout games, ${ev.real_lines?.n ?? 0} at real lines` + (ev.player_width?.applied ? `, own width ${ev.player_width.sides.join('+')}` : ''));
    } catch (err) {
      notes.push('model refit failed; kept the stored model');
      log(`${sport} model refit failed: ${String(err?.message || err).slice(0, 120)}`);
    }
    // Book accuracy (lib/sports/book-accuracy.mjs, 2026-12-09): freeze each
    // book's last pre-game line and our model from the line history, grade
    // them against the final stat lines, and refresh the weekly pricing
    // study. Reads only stored records; best effort, a miss is noted only.
    if (bookStudyOn()) {
      try {
        const accModel = model || await readSportsJson(store, sportsKey('model', { sport })).catch(() => null);
        const allGames = [...gamesBySeason.values()].flat();
        const prior = await loadBookAccuracy(store, sport);
        const acc = await updateBookAccuracy({ store, sport, games: allGames, rows: [...rowsBySeason.values()].flat(), model: accModel, prior, now });
        writes.push([sportsKey('book-accuracy', { sport }), { ...base, ...acc.record }]);
        integrity.book_accuracy = { ...acc.run, recal_stats: Object.keys(acc.record.recal || {}).length };
        const priorStudy = await loadBookStudy(store, sport);
        if (studyDue(priorStudy, now)) {
          const study = await bookStudy({ store, sport, games: allGames, model: accModel, now });
          writes.push([sportsKey('book-study', { sport }), { ...base, ...study }]);
          integrity.book_study = { files: study.files, series: study.series, books: study.books.length };
        }
      } catch (err) { notes.push('book accuracy unavailable'); log(`${sport} book accuracy failed: ${String(err?.message || err).slice(0, 80)}`); }
    }
    // Best bets (lib/sports/best-bets.mjs, 2026-12-10): grade the summaries
    // the props scan froze (first copy of the day, last copy before each
    // game) against the final stat lines and scores. Best effort.
    if (bestBetsOn()) {
      try {
        const bb = await updateBestBetsRecord({ store, sport, games: [...gamesBySeason.values()].flat(), rows: [...rowsBySeason.values()].flat(), now, model });
        if (bb.state === 'ok' && (bb.added || bb.filled || bb.regraded || bb.board_added)) writes.push([sportsKey('best-bets-record', { sport }), { ...base, ...bb.record }]);
        const sm = bb.record?.summary;
        integrity.best_bets = { state: bb.state, added: bb.added, graded: bb.record?.entries?.length || 0, verdict: sm?.edge === 'proven' ? 'proven' : 'no_edge',
          board_games_added: bb.board_added || 0, board_grades: sm?.board?.player?.grade_order?.state || 'none', board_ranks: sm?.board?.player?.rank_order?.state || 'none',
          closing_files: bb.closing_files || 0, closing_reads: (bb.record?.entries || []).filter((e) => e.clv).length, closing_exact: (bb.record?.entries || []).filter((e) => e.clv?.exact).length };
        log(`${sport} best bets: ${bb.state}, ${bb.added} newly graded, ${bb.regraded ? bb.regraded + ' late stats graded again, ' : ''}${integrity.best_bets.graded} kept, ${integrity.best_bets.verdict}; grade board: ${bb.board_added || 0} games graded, player grades ${integrity.best_bets.board_grades}, ranks ${integrity.best_bets.board_ranks}; closing line: ${integrity.best_bets.closing_files} line-history files read, ${integrity.best_bets.closing_reads} entries with a read, ${integrity.best_bets.closing_exact} at an exact closing price${bb.filled ? `; ${bb.filled} older entries given their price` : ''}`);
      } catch (err) { notes.push('best-bets grading unavailable'); log(`${sport} best bets failed: ${String(err?.message || err).slice(0, 80)}`); }
    }
    // Probability ranges (lib/sports/distribution-record.mjs, 2026-12-11):
    // grade the model and market curves the props scan froze before each
    // game against the final stat lines. A record only; best effort.
    if (distributionsOn()) {
      try {
        const dr = await updateDistributionRecord({ store, sport, games: [...gamesBySeason.values()].flat(), rows: [...rowsBySeason.values()].flat(), now });
        if (dr.state === 'ok' && dr.changed) writes.push([sportsKey('distribution-record', { sport }), { ...base, ...dr.record }]);
        const all = dr.record?.summary?.all;
        integrity.distributions = { state: dr.state, added: dr.added || 0, voided: dr.voided || 0, waiting: dr.waiting || 0, graded: dr.record?.rows?.length || 0, lines: all?.lines?.model?.lines || 0,
          width_trusted: trustedWidthStats(dr.record?.summary), player_width_losing: Object.keys(playerWidthLosing(dr.record?.summary)) };
        log(`${sport} probability ranges: ${dr.state}, ${integrity.distributions.added} newly graded (${integrity.distributions.voided} did not play), ${integrity.distributions.graded} kept, ${integrity.distributions.lines} lines scored`);
      } catch (err) { notes.push('probability-range grading unavailable'); log(`${sport} probability ranges failed: ${String(err?.message || err).slice(0, 80)}`); }
    }
    // The team game model (win, win by X, spread, totals): every stored
    // season's games, NBA spreads and totals from the line archive, plus the
    // adapter's extra history seasons. A failure keeps the stored one.
    let teamModel = null, winBy = null;
    try {
      const extraSeasons = Array.from({ length: adapter.teamHistory || 0 }, (_, i) => current - 2 - (adapter.modelHistory || 0) - i).reverse();
      const extraGames = extraSeasons.length ? [...(await adapter.games(fetchText, extraSeasons, [], ctx)).values()].flat() : [];
      const archived = new Map();
      if (sport === 'nba') {
        // Finals for the fit, and the next two days' games for the frozen
        // win-by forecasts (the props scan archives each day's lines).
        const soon = (g) => g.status === 'scheduled' && Date.parse(g.start_utc) > now && Date.parse(g.start_utc) < now + 2 * 86400000;
        const dates = [...new Set([...gamesBySeason.values()].flat().filter((g) => (g.status === 'final' || soon(g)) && g.local_date).map((g) => g.local_date))];
        await loadRealLines({ store, sport, dates, seasons: [], gameLines: archived }).catch(() => []);
      }
      const teamGames = withGameLines([...extraGames, ...[...gamesBySeason.values()].flat()], archived);
      teamModel = buildTeamModel({ sport, games: teamGames, now });
      writes.push([sportsKey('team-model', { sport }), { ...base, ...teamModel }]);
      // Same-game links between game bets and player lines: refit the
      // player links with each game's team numbers beside them.
      if (model?.joint_records && teamModel.status === 'ok') {
        const splits = Object.values(model.evaluation || {}).map((e) => e.split_date).filter(Boolean).sort();
        const split = splits.length ? splits[Math.floor(splits.length / 2)] : null;
        const joint = fitJoint([...model.joint_records, ...teamJointRecords({ sport, games: teamGames, model: teamModel, split })]);
        model.joint = joint;
        const key = sportsKey('model', { sport });
        const at = writes.findIndex(([k]) => k === key);
        if (at >= 0) writes[at] = [key, { ...writes[at][1], joint }];
        const teamPairs = Object.values(joint.pairs).filter((p) => p.stats.some((x) => GAME_STATS.includes(x)));
        log(`${sport} same-game links with game bets: ${teamPairs.length} measured, ${teamPairs.filter((p) => p.status === 'validated').length} validated`);
      }
      // The live win-by record: freeze the next 48 hours' forecasts (with
      // Kalshi's prices when read), grade the finished ones.
      try {
        const curGames = teamGames.filter((g) => g.season === current);
        const kg = kalshi ? await readKalshiGames({ fetchText, sport, games: curGames, teams: sport === 'soccer' ? ctx.teams : null, now, log }) : null;
        if (kg?.ok) writes.push([sportsKey('kalshi-games', { sport }), { ...base, ...kg }]);
        const priorRec = await readSportsJson(store, sportsKey('win-by-record', { sport, season: current })).catch(() => null);
        const rec = updateWinByRecord(priorRec, { sport, season: current, games: curGames, model: teamModel, now, kalshi: kg, allGames: teamGames });
        writes.push([sportsKey('win-by-record', { sport, season: current }), { ...base, ...rec }]);
        winBy = winByRecordSummary(rec);
        log(`${sport} win-by record: ${rec.last_run.frozen} forecasts frozen, ${rec.last_run.graded} graded this run, ${winBy?.graded ?? 0} graded in all`);
        // Soccer: the same frozen forecasts against football-data's closing
        // 1X2 prices and final scores (five reads a day at most).
        if (sport === 'soccer' && marketCheck && marketCheckOn()) {
          try {
            const priorMc = await readSportsJson(store, sportsKey('market-check', { sport })).catch(() => null);
            const mc = await refreshMarketCheck(fetchText, { stored: priorMc, season: current, entries: rec.entries, games: curGames, teams: ctx.teams, now });
            const mcSum = marketCheckSummary(mc.record, rec.entries);
            writes.push([sportsKey('market-check', { sport }), { ...base, ...mc.record, summary: mcSum }]);
            integrity.market_check = { ...mc.counts, state: mcSum?.state || 'collecting', matched: mcSum?.graded ?? 0, score_mismatched: mcSum?.score_check?.mismatched ?? 0 };
            if (mcSum?.score_check?.mismatched) integrity.warnings.push(`${mcSum.score_check.mismatched} soccer scores differ from football-data`);
            log(`soccer market check: read ${mc.counts.read} of ${mc.counts.requested} league files, ${mc.counts.matched_new} new matches, ${mcSum?.graded ?? 0} graded (${mcSum?.state || 'collecting'})`);
          } catch (err) {
            notes.push('soccer market check failed');
            log(`soccer market check failed: ${String(err?.message || err).slice(0, 120)}`);
          }
        }
      } catch (err) {
        notes.push('win-by record update failed');
        log(`${sport} win-by record failed: ${String(err?.message || err).slice(0, 120)}`);
      }
      const tm = teamModelSummary(teamModel);
      log(`${sport} team model: ${tm.status}, ${tm.games ?? 0} games${tm.markets ? '; ' + Object.entries(tm.markets).map(([k, v]) => `${k} ${v.status} (${v.n})`).join(', ') : ''}`);
    } catch (err) {
      notes.push('team model refit failed; kept the stored one');
      log(`${sport} team model refit failed: ${String(err?.message || err).slice(0, 120)}`);
    }
    const dates = [...rowsBySeason.values()].flat().map((r) => r.date).filter(Boolean).sort();
    const status = {
      ...base,
      state: invalid || notes.some((n) => /failed validation/.test(n)) ? 'degraded' : 'ok',
      last_success_utc: nowIso, last_attempt_utc: nowIso,
      seasons: seasons.filter((s) => rowsBySeason.has(s)),
      history_seasons: [...archiveSeasons, ...modelSeasons].sort((a, b) => b - a),
      latest_game_date: dates.length ? dates[dates.length - 1] : null,
      counts, message: notes.length ? notes.join('; ').slice(0, 300) : null,
      integrity,
      model: model ? modelSummary(model) : prior?.model || null,
      team_model: teamModel ? teamModelSummary(teamModel) : prior?.team_model || null,
      win_by_record: winBy || prior?.win_by_record || null,
    };
    // Data first, status last: a reader never sees a status for files that
    // were not written.
    if (!dryRun) {
      for (const [key, value] of writes) await writeSportsJson(store, key, value);
      await writeSportsJson(store, statusKey, status);
    }
    log(`${sport} status: ${status.state}; ${counts.games} games, ${counts.player_games} player games, ${counts.players} players, latest game ${status.latest_game_date || 'none'}${dryRun ? ' (dry run, nothing written)' : ''}`);
    log(`${sport} integrity: ${integrityLine(integrity)}`);
    return { status, model, writes: writes.map(([key, value]) => ({ key, bytes: Buffer.byteLength(JSON.stringify(value)) })) };
  } catch (err) {
    const message = String(err?.message || err).slice(0, 300);
    const failed = {
      ...base, state: 'failed', last_success_utc: prior?.last_success_utc || null, last_attempt_utc: nowIso,
      seasons: Array.isArray(prior?.seasons) ? prior.seasons : [], latest_game_date: prior?.latest_game_date || null,
      counts: prior?.counts || null, message, integrity: prior?.integrity || null, model: prior?.model || null, team_model: prior?.team_model || null, win_by_record: prior?.win_by_record || null,
    };
    if (!dryRun) await writeSportsJson(store, statusKey, failed).catch(() => {});
    throw Object.assign(new Error(message), { status: failed });
  }
}

// Counts only, for the public workflow log.
export function integrityLine(integrity) {
  const parts = [];
  for (const [season, i] of Object.entries(integrity?.seasons || {})) {
    const bits = Object.entries(i).filter(([, v]) => typeof v === 'number' || typeof v === 'boolean').map(([k, v]) => `${k}=${v}`);
    if (bits.length) parts.push(`${season}: ${bits.join(' ')}`);
    const f = i.nba_com_fill;
    if (f) parts.push(`${season} NBA.com fill: ${f.finals} of ${f.due} overdue finals (schedule ${f.schedule}), ${f.games ?? 0} box scores, ${f.rows ?? 0} rows, ${f.new_ids ?? 0} new player ids, ${f.failed ?? 0} failed`);
  }
  if (integrity?.injury_report) parts.push(`injury report week ${integrity.injury_report.week ?? '?'}: ${integrity.injury_report.players} players`);
  const r = integrity?.rosters;
  if (r) parts.push(`rosters from ${r.source}: read ${r.read ?? r.players_read ?? 0} of ${r.of}, ${r.listed ?? 0} listed, ${r.moved ?? 0} moved, ${r.no_team ?? 0} on no team, ${r.kept ?? 0} kept from before${r.unclear ? `, ${r.unclear} unclear` : ''}`);
  if (integrity?.officials) parts.push(`referees logged ${integrity.officials.games_logged} games (${integrity.officials.logged} new), test ${integrity.officials.pass ? 'passed' : 'not passed'}`);
  if (integrity?.statcast) parts.push(`Statcast read ${integrity.statcast.read} of ${integrity.statcast.requested} files (${integrity.statcast.kept} seasons kept): ${integrity.statcast.batters} batter and ${integrity.statcast.pitchers} pitcher lines`);
  if (integrity?.market_check) parts.push(`soccer closing-odds check ${integrity.market_check.state}: ${integrity.market_check.matched ?? 0} matches graded`);
  if (integrity?.stale_lines) parts.push(`stale lines graded ${integrity.stale_lines.graded} (${integrity.stale_lines.kept} kept), rule ${integrity.stale_lines.rule}`);
  if (integrity?.finals_behind?.games) parts.push(`${integrity.finals_behind.games} finished games without a final score (oldest ${integrity.finals_behind.oldest_date})`);
  if (integrity?.box_scores) parts.push(`box scores checked ${integrity.box_scores.games_checked}, off ${integrity.box_scores.mismatched}`);
  const ss = integrity?.second_source;
  if (ss) parts.push(`NBA.com ${ss.state}${ss.games_checked != null ? `: ${ss.games_checked} games, ${ss.mismatched} scores off, ${ss.players_checked} player lines checked, ${ss.players_mismatched} off, ${ss.players_missing ?? 0} missing` : ''}`);
  if (integrity?.warnings?.length) parts.push(`${integrity.warnings.length} warnings`);
  return parts.join('; ') || 'nothing to report';
}
import { bookStudyOn, updateBookAccuracy, bookStudy, studyDue, loadBookAccuracy, loadBookStudy } from './book-accuracy.mjs';
