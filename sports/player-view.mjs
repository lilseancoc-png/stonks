// Card view of a Sports player page (2026-12-28): an optional second layout
// beside today's tabs ("Classic", still the default). One screen holds the
// slate's players, one stat with its line, the last games as bars, hit rates,
// every book's price, and what the opponent allows.
//
// sportsFactory (sports-client.mjs) receives this function through
// options.cardView and calls it with its own helpers (H), so it is pasted into
// app.js with Function.toString(): keep it self-contained. It makes no request
// of its own kind: the saved props board (`lines`), the stored line history
// (`book-grid`) and the Team stats table (`teams`), each read only while this
// view is open and kept for the visit. No AI, no pick, no saved record; the
// choice of view lives in localStorage on this device.
export function sportsCardViewFactory(host, doc, H) {
  // NBA has a page of its own as "Classic" (sports/nba.mjs), so its choice is
  // kept apart: Card view picked for another sport never replaces that page.
  const keyOf = (lg) => 'stonks-sports-player-view' + (lg === 'nba' ? '-nba' : '');
  const VIEWS = [['classic', 'Classic'], ['card', 'Card view']];
  const SIDES = [['over', 'Over'], ['under', 'Under']];
  const PANELS = [['opponent', 'Opponent'], ['forecast', 'Forecast'], ['games', 'Last games']];
  const FRESH_MS = 300000;
  const { escape, team, label, unitWord, isNum, gv, f1, fv, state, league } = H;
  const modes = {};
  let chartW = 0;

  function on(lg) {
    const key = keyOf(lg);
    if (!modes[key]) { try { modes[key] = host.localStorage.getItem(key) === 'card' ? 'card' : 'classic'; } catch (_) { modes[key] = 'classic'; } }
    return modes[key] === 'card';
  }
  function setMode(next, lg) {
    const key = keyOf(lg);
    modes[key] = next === 'card' ? 'card' : 'classic';
    try { host.localStorage.setItem(key, modes[key]); } catch (_) {}
  }
  // Drawn on every player page: once one is open, "Player cards" has nothing
  // left to open when the lines arrive.
  function toggleHtml(lg) {
    want = null;
    return H.seg('data-sp-pview', VIEWS, on(lg) ? 'card' : 'classic', 'Player page layout');
  }
  // Above the NBA page, whose own header is left as it is.
  function switchHtml(lg) { return '<div class="sp-cv-switch">' + toggleHtml(lg) + '</div>'; }

  // Kept while moving from player to player: the side, the span of games and
  // the open panel. The typed line, season and team belong to one player.
  function own(lg) {
    const L = league(lg);
    if (!L.cv) L.cv = { id: null, stat: null, side: 'over', win: 'l10', panel: 'opponent', line: '', season: null, opp: null, group: null, books: null, teams: {}, strip: { top: 0, left: 0 } };
    if (L.cv.id !== L.playerId) Object.assign(L.cv, { id: L.playerId, line: '', season: null, opp: null, group: null });
    return L.cv;
  }

  // ---- What is shown -------------------------------------------------------
  const played = (P, st) => P.games.filter((g) => g.played && isNum(gv(g, st)));
  // His main stats first, then the rest he has recorded; one he never records
  // (a tight end's passing yards) is left out.
  function statsOf(P, lg) {
    const key = H.keyStats(P, lg), all = P.stats.concat(P.context_stats || []);
    return key.concat(all.filter((st) => key.indexOf(st) < 0)).filter((st) => st !== 'minutes' && P.games.some((g) => g.played && isNum(gv(g, st)) && gv(g, st) !== 0));
  }
  function statOf(P, lg) {
    const list = statsOf(P, lg), C = own(lg);
    return C.stat && list.indexOf(C.stat) >= 0 ? C.stat : list[0] || null;
  }
  // The next game's stored book lines for one stat (book-grid), else null.
  function gridOf(lg, P, st) {
    const B = own(lg).books, G = P.next_game;
    if (!B || B.id !== league(lg).playerId || !B.grid || !G) return null;
    return (B.grid.players || []).find((x) => x.stat === st && x.game_id === G.game_id) || null;
  }
  // Lines posted for a stat now: { line: [names] }, PrizePicks first. A line a
  // book has taken down is not offered.
  function postedOf(lg, P, st) {
    const out = [], X = gridOf(lg, P, st), G = P.next_game, D = league(lg).lines.data;
    const add = (line, name) => {
      if (!isNum(line)) return;
      const row = out.find((x) => x.line === line);
      if (!row) out.push({ line, names: [name] }); else if (row.names.indexOf(name) < 0) row.names.push(name);
    };
    const row = G && D && D.state === 'ok' ? (D.rows || []).find((r) => r.p === league(lg).playerId && r.s === st && r.g === G.game_id && (r.k || 'standard') === 'standard') : null;
    if (X && X.prizepicks) add(X.prizepicks.line, 'PrizePicks');
    else if (row) add(row.l, 'PrizePicks');
    if (X) (X.books || []).filter((b) => b.left_out !== 'not_seen').forEach((b) => add(b.line, b.name || H.bookName(b.book)));
    return out;
  }
  // The line the page compares with: typed, else PrizePicks', else the line
  // most books post, else the half point next to his average (marked so).
  function lineOf(lg, P, st) {
    const C = own(lg), typed = C.line === '' || st !== statOf(P, lg) ? NaN : Number(C.line);
    if (isNum(typed) && typed >= 0 && typed <= 1000) return { line: typed, from: 'typed' };
    const list = postedOf(lg, P, st);
    if (list.length) return { line: (list.find((x) => x.names[0] === 'PrizePicks') || list.slice().sort((a, b) => b.names.length - a.names.length)[0]).line, from: 'posted' };
    const recent = played(P, st).slice(0, 10).map((g) => gv(g, st));
    if (!recent.length) return { line: null, from: 'none' };
    return { line: Math.floor(H.avgOf(recent)) + 0.5, from: 'average' };
  }
  function windowsOf(P, lg, st) {
    const list = played(P, st), S = H.latestSeason(P), G = P.next_game;
    const season = (y) => list.filter((g) => g.season === y && !(lg === 'nba' && g.season_type === 'CUP'));
    const opp = nextOpp(P);
    return [[ 'season', H.seasonLabel(lg, S), season(S)], ['last', H.seasonLabel(lg, S - 1), season(S - 1)],
      ...(G && opp ? [['opp', 'vs ' + String(opp).toUpperCase(), list.filter((g) => g.opponent === opp)]] : []),
      ['l5', 'Last 5', list.slice(0, 5)], ['l10', 'Last 10', list.slice(0, 10)], ['l20', 'Last 20', list.slice(0, 20)]]
      .map(([id, name, games]) => ({ id, name, games }));
  }
  // Same count as every Sports page: games past the line on the chosen side, of
  // the games that did not land exactly on it. The tip names the ties.
  function hitsOf(games, st, side, line) {
    const vals = games.map((g) => gv(g, st)), ties = vals.filter((v) => v === line).length;
    return { n: vals.length - ties, games: vals.length, ties, hits: vals.filter((v) => (side === 'over' ? v > line : v < line)).length };
  }
  const tiesWord = (h) => (h.ties ? h.ties + ' landed exactly on the line and ' + (h.ties === 1 ? 'is' : 'are') + ' not counted' : '');
  const rateOf = (h) => (h.n ? h.hits / h.n : null);
  const pctOf = (r) => (r == null ? 'N/A' : Math.round(r * 100) + '%');
  const toneOf = (r) => (r == null ? '' : r >= 0.6 ? ' is-good' : r <= 0.4 ? ' is-bad' : '');

  // The count behind a stat that can share its axis (catches of targets); any
  // other volume (yards on carries) is written under the bars instead.
  const SAME_UNIT = { receptions: 'targets', completions: 'attempts', threes: 'three_attempts', field_goals_made: 'field_goals_attempted', free_throws_made: 'free_throws_attempted', hits: 'at_bats', shots_on_target: 'shots' };
  function volumeOf(P, lg, st) {
    const has = (v) => v && v !== st && P.games.some((g) => g.played && isNum(gv(g, v)) && gv(g, v) > 0);
    if (has(SAME_UNIT[st])) return { stat: SAME_UNIT[st], onAxis: true };
    const v = H.opportunityStat(lg, st);
    return has(v) ? { stat: v, onAxis: false } : null;
  }

  // ---- The opponent: ranks from the Team stats table ------------------------
  // Position groups as the server counts them (positionGroup, lib/sports/models.mjs).
  function groupOf(P, lg) {
    const O = ((P.upcoming || [])[0] || {}).opponent_team;
    if (O && O.group) return O.group;
    const p = String(P.player.position || (P.games[0] || {}).position || '').toUpperCase();
    if (lg === 'nba') return p.indexOf('C') >= 0 ? 'C' : p.indexOf('F') >= 0 ? 'F' : 'G';
    if (lg === 'nfl') return p === 'FB' ? 'RB' : ['QB', 'RB', 'WR', 'TE'].indexOf(p) >= 0 ? p : 'all';
    return lg === 'soccer' && ['G', 'D', 'M', 'F'].indexOf(p) >= 0 ? p : 'all';
  }
  function nextOpp(P) {
    const G = P.next_game, U = (P.upcoming || [])[0];
    if (!G) return null;
    if (U && U.game_id === G.game_id) return U.opponent;
    const mine = P.forecast ? (P.forecast.home ? G.home_team : G.away_team) : P.player.team;
    return G.home_team === mine ? G.away_team : G.home_team;
  }
  // The season the opponent's numbers come from: this one, or last season's
  // while the server still reads that one (few games played).
  function seasonOf(P, lg) {
    const O = ((P.upcoming || [])[0] || {}).opponent_team;
    return own(lg).season || (O && O.season) || H.latestSeason(P);
  }
  const allowedBy = (t, group, st) => (group === 'all' ? t.against : (t.against_by || {})[group] || {})[st];
  // 1st = fewest allowed, ties share a place, as everywhere on the site.
  // Soccer clubs are placed inside their own league. The server sends the places
  // (`allowed_places`, from exact averages: the ones here are rounded, so two
  // teams can look level); a table without them is counted here.
  // `what`: 'points' for points allowed, or [position group, stat].
  function placeOf(D, code, what) {
    const T = D && (D.teams || []).find((t) => t.team === code);
    if (!T) return null;
    const get = what === 'points' ? (t) => t.points_against : (t) => allowedBy(t, what[0], what[1]), v = get(T);
    if (!isNum(v)) return null;
    const A = T.allowed_places, sent = A && (what === 'points' ? A.points : (A[what[0]] || [])[(D.stats || []).indexOf(what[1])]);
    const vals = D.teams.filter((t) => t.games > 0 && (!T.league || t.league === T.league)).map(get).filter(isNum);
    return { v, rank: isNum(sent) ? sent : 1 + vals.filter((x) => x < v).length, of: vals.length, avg: H.avgOf(vals), games: T.games };
  }
  const zoneOf = (p) => (!p || p.of < 6 ? 'mid' : p.rank <= p.of / 3 ? 'tough' : p.rank > (p.of * 2) / 3 ? 'soft' : 'mid');
  const ZONE_WORD = { tough: 'Tough matchup', mid: 'Average matchup', soft: 'Soft matchup' };
  const teamsKey = (season) => String(season || '') + '||';
  const teamsData = (lg, season) => { const T = own(lg).teams[season]; return T ? T.data : null; };

  // ---- Requests (each once while fresh; a failed one waits for Try again) ---
  function loadBooks(page, lg) {
    const L = league(lg), C = own(lg), id = L.playerId, B = C.books;
    // Lines are stored by the game's date in New York: one day is read.
    const G = L.player.next_game, date = G && ((!G.time_tbd && H.etDate(G.start_utc)) || G.local_date);
    if (!id || !date || (B && B.id === id && (B.pending || B.err || (B.grid && Date.now() - B.at < FRESH_MS)))) return;
    const mine = C.books = { id, grid: B && B.id === id ? B.grid : null, err: null, pending: true, at: Date.now() };
    H.api('book-grid', { sport: lg, player: id, date }).then((d) => { mine.grid = d; }, (err) => { mine.err = err; })
      .then(() => { mine.pending = false; if (C.books === mine) refresh(page, lg); });
  }
  function loadTeams(page, lg, season) {
    const L = league(lg), C = own(lg);
    if (!season || C.teams[season]) return;
    const kept = L.teams.cache[teamsKey(season)];
    if (kept) { C.teams[season] = { data: kept }; return; }
    const mine = C.teams[season] = { data: null, err: null, pending: true };
    H.api('teams', { sport: lg, season }).then((d) => { mine.data = d; L.teams.cache[teamsKey(season)] = d; }, (err) => { mine.err = err; })
      .then(() => { mine.pending = false; refresh(page, lg); });
  }
  // What the open player needs. A season is read only when it is on screen:
  // the opponent's, and those of the games drawn as bars.
  function need(page, lg) {
    const L = league(lg), P = L.player;
    if (!on(lg) || !L.playerId) return;
    const N = L.lines;
    if (!N.pending && !N.err && !N.data) H.loadLines(page, lg);
    if (!P) return;
    loadBooks(page, lg);
    const st = statOf(P, lg), seasons = [seasonOf(P, lg)];
    if (st) shownGames(P, lg, st).filter((_, i) => i < 20).forEach((g) => { if (seasons.indexOf(g.season) < 0) seasons.push(g.season); });
    seasons.forEach((y) => loadTeams(page, lg, y));
  }
  // The chosen span, else the last 10 (a player with no next game has no "vs").
  const spanOf = (P, lg, st) => { const W = windowsOf(P, lg, st); return W.find((w) => w.id === own(lg).win) || W.find((w) => w.id === 'l10'); };
  const shownGames = (P, lg, st) => spanOf(P, lg, st).games;

  // ---- Pieces ----------------------------------------------------------------
  const initials = (name) => String(name || '').split(/[\s-]+/).filter((w) => w && !/^(jr|sr|ii|iii|iv)\.?$/i.test(w)).map((w) => w[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase();
  const shortName = (name) => { const w = String(name || '').trim().split(/\s+/); return w.length < 2 ? w.join('') : w[0][0] + '. ' + w.slice(1).join(' '); };
  const avatar = (name, code) => '<span class="sp-cv-av" aria-hidden="true">' + escape(initials(name)) + (code ? '<i>' + team(code) + '</i>' : '') + '</span>';

  // Everyone with a posted line on the saved props board, game by game.
  function stripList(lg) {
    const D = league(lg).lines.data;
    if (!D || D.state !== 'ok') return [];
    const by = new Map();
    (D.rows || []).forEach((r) => {
      if (!r.p) return;
      if (!by.has(r.p)) by.set(r.p, { id: r.p, name: r.n, team: r.t, game: r.g, start: r.start || '', lines: 0 });
      by.get(r.p).lines++;
    });
    return [...by.values()].sort((a, b) => String(a.start).localeCompare(String(b.start)) || String(a.game).localeCompare(String(b.game)) || String(a.team).localeCompare(String(b.team)) || b.lines - a.lines || String(a.name).localeCompare(String(b.name)));
  }
  function stripHtml(lg) {
    const list = stripList(lg), L = league(lg), games = new Map(((L.lines.data || {}).games || []).map((g) => [g.game_id, g]));
    if (!list.length) return '';
    let game = null;
    return list.map((p) => {
      const G = games.get(p.game);
      const head = p.game === game ? '' : '<span class="sp-cv-sg">' + (G ? team(G.away_team) + ' @ ' + team(G.home_team) : 'Game') + '</span>';
      game = p.game;
      return head + '<button type="button" data-sp-cv-player="' + escape(p.id) + '"' + (p.id === L.playerId ? ' aria-current="true"' : '') + ' title="' + escape(p.name + ', ' + String(p.team || '').toUpperCase() + ': ' + p.lines + ' posted line' + (p.lines === 1 ? '' : 's')) + '">' +
        (H.photo(lg, { player_id: p.id, name: p.name }) || avatar(p.name, null)) + '<span class="sp-cv-sn"><b>' + escape(shortName(p.name)) + '</b><small>' + team(p.team) + '</small></span></button>';
    }).join('');
  }

  function tilesHtml(P, lg) {
    const st = statOf(P, lg);
    if (!st) return '';
    const W = spanOf(P, lg, st), games = W.games;
    const V = volumeOf(P, lg, st), F = P.forecast && (P.forecast.forecasts || {})[st], ln = lineOf(lg, P, st).line;
    const tile = (t, v, sub) => '<div class="sp-cv-tile"><span>' + escape(t) + '</span><b>' + escape(v) + '</b><small>' + sub + '</small></div>';
    let h = tile('Average', games.length ? f1(H.avgOf(games.map((g) => gv(g, st)))) : '—', escape(W.name + ' · ' + H.gamesN(games.length)));
    if (V) {
      const vals = games.map((g) => gv(g, V.stat)).filter(isNum);
      const share = V.stat === 'targets' ? games.map((g) => (g.advanced || {}).target_share).filter(isNum) : [];
      h += tile('Avg ' + label(V.stat).toLowerCase(), vals.length ? f1(H.avgOf(vals)) : '—', share.length ? H.pct0(H.avgOf(share)) + ' of the team’s targets' : 'a game');
    }
    if (F && F.status === 'ok') {
      const at = (F.lines || []).find((x) => x.threshold === ln);
      // A player who is out gets no forecast here: the number assumes he plays.
      const A = P.availability || {}, off = A.roster_status && !['ACT', 'DEV'].includes(A.roster_status.code);
      const said = [A.status, (A.official || {}).game_status].filter(Boolean).join(' '), doubtful = !off && /doubtful/i.test(said) && !/\bout\b|reserve|suspended|inactive/i.test(said);
      if (A.out) h += tile('Our forecast', doubtful ? 'Doubtful' : 'Out', escape(f1(Number(F.mean))) + ' if he plays');
      else h += tile('Our forecast', f1(Number(F.mean)), (at && isNum(at.over) ? 'Over ' + escape(fv(ln)) + ': ' + H.pct0(at.over) + ' · ' : F.chance_hidden ? 'chance not shown · ' : '') + escape(F.quality === 'validated' ? 'tested' : String(F.quality || 'experimental').replace(/_/g, ' ')));
    }
    return h;
  }

  function tabsHtml(P, lg) {
    const cur = statOf(P, lg), C = own(lg);
    return statsOf(P, lg).map((st) => {
      const X = lineOf(lg, P, st), real = X.from === 'posted' || X.from === 'typed';
      const h = real ? hitsOf(played(P, st).slice(0, 10), st, C.side, X.line) : null, r = h ? rateOf(h) : null;
      return '<button type="button" data-sp-cv-stat="' + escape(st) + '" aria-pressed="' + (st === cur ? 'true' : 'false') + '"><span>' + escape(label(st)) + '</span>' +
        (real ? '<small class="sp-cv-pct' + toneOf(r) + '" title="' + escape((C.side === 'over' ? 'Over ' : 'Under ') + fv(X.line) + ' in ' + h.hits + ' of his last ' + h.games + (h.ties ? '. ' + tiesWord(h) : '')) + '">' + pctOf(r) + '</small>' : '<small class="sp-muted">no line</small>') + '</button>';
    }).join('');
  }

  function gameLineHtml(P, lg) {
    const G = P.next_game, U = (P.upcoming || [])[0], same = U && G && U.game_id === G.game_id;
    if (!G) return '<p class="sp-cv-game sp-muted">No upcoming game stored for the player’s team.</p>';
    const home = same ? U.home : P.forecast ? P.forecast.home : G.home_team === P.player.team, l = same ? U.lines : null;
    const bits = ['<b>' + (home ? 'Home vs ' : 'Away at ') + team(nextOpp(P)) + '</b>', escape(G.time_tbd ? H.fmtDay(G.local_date) + ', time TBD' : H.fmtWhen(G.start_utc, H.zone()))];
    if (l && isNum(l.total)) bits.push('Total ' + escape(fv(l.total)));
    if (l && isNum(l.team_margin)) bits.push('Spread ' + team(P.player.team) + ' ' + (l.team_margin > 0 ? '−' + escape(fv(l.team_margin)) : l.team_margin < 0 ? '+' + escape(fv(-l.team_margin)) : 'pick’em'));
    if (same && isNum(U.win_chance)) bits.push('Win chance ' + H.pct0(U.win_chance));
    return '<p class="sp-cv-game">' + bits.join('<span aria-hidden="true"> · </span>') + '</p>';
  }

  const FROM_WORD = { typed: 'Your own line.', posted: '', none: '', average: 'No line is posted for this stat, so this one sits next to his average.' };
  function linesHtml(P, lg) {
    const st = statOf(P, lg), C = own(lg);
    if (!st) return '';
    const X = lineOf(lg, P, st), list = postedOf(lg, P, st).slice().sort((a, b) => a.line - b.line);
    return '<div class="sp-cv-pick">' + H.seg('data-sp-cv-side', SIDES, C.side, 'Side') +
      '<div class="sp-cv-step"><button type="button" class="sp-btn" data-sp-cv-step="-1" aria-label="Lower the line by 1">−</button>' +
      '<label><span class="sr-only">Line for ' + escape(label(st)) + '</span><input type="number" min="0" max="1000" step="0.5" inputmode="decimal" data-sp-cv-line value="' + escape(X.line == null ? '' : X.line) + '"></label>' +
      '<button type="button" class="sp-btn" data-sp-cv-step="1" aria-label="Raise the line by 1">+</button></div><b class="sp-cv-what">' + escape(label(st)) + '</b></div>' +
      (list.length ? '<div class="sp-cv-chips" role="group" aria-label="Posted lines">' + list.map((x) => '<button type="button" data-sp-cv-use="' + escape(x.line) + '" aria-pressed="' + (x.line === X.line ? 'true' : 'false') + '" title="' + escape(x.names.join(', ')) + '"><b>' + escape(fv(x.line)) + '</b> <small>' +
        escape(x.names[0] + (x.names.length > 1 ? ' +' + (x.names.length - 1) : '')) + '</small></button>').join('') + '</div>' : '') +
      '<p class="sp-cv-from sp-muted" data-sp-part="cv-from">' + escape(FROM_WORD[X.from]) + '</p>';
  }

  // Bars for the shown games, oldest on the left: green where the chosen side
  // hit, red where it missed. The outlined box behind a bar is the volume on
  // the same axis; the number on top is the opponent's place that season.
  function chartHtml(P, lg) {
    const st = statOf(P, lg), C = own(lg);
    if (!st) return H.emptyBox('No stats stored yet for this player.');
    const w = spanOf(P, lg, st), games = w.games.slice(0, 200).reverse();
    if (!games.length) return H.emptyBox('No stored games for “' + w.name + '”.', 'Choose another span below.');
    const ln = lineOf(lg, P, st).line, V = volumeOf(P, lg, st), group = groupOf(P, lg), n = games.length;
    const vals = games.map((g) => gv(g, st)), avg = H.avgOf(vals), box = V && V.onAxis ? games.map((g) => gv(g, V.stat)) : [];
    const f = H.frame(chartW), narrow = f.narrow;
    let hi = Math.max(...vals, ...box.filter(isNum), avg, isNum(ln) ? ln : 0), lo = Math.min(0, ...vals);
    if (!(hi > lo)) hi = lo + 1;
    hi += (hi - lo) * 0.08;
    // Margins only as wide as the numbers in them, so a phone keeps its bars.
    f.L = 12 + 7 * Math.max(...H.axisTicks(lo, hi, narrow ? 4 : 6).map((t) => String(fv(t)).length));
    f.R = 9 + 7 * Math.max(f1(avg).length, ln == null ? 0 : String(fv(ln)).length);
    const slotFor = (x) => (f.W - f.L - f.R) / n >= x;
    const showRank = slotFor(20), showOpp = slotFor(23), showDate = slotFor(44), showVol = V && !V.onAxis && slotFor(20);
    f.T = showRank ? 28 : 16; f.B = 20 + (showDate ? 13 : 0) + (showVol ? 14 : 0); f.H = (narrow ? 180 : 200) + f.T + f.B;
    const ax = H.yAxis(f, lo, hi), y = ax.y, slot = (f.W - f.L - f.R) / n, bw = Math.max(2, Math.min(46, slot * 0.7));
    let bars = '', text = '', ranked = 0;
    const pts = games.map((g, i) => {
      const v = vals[i], cx = f.L + slot * (i + 0.5), y0 = y(0), yv = y(v), top = Math.min(y0, yv), h = Math.max(1.5, Math.abs(yv - y0));
      const hit = ln == null || v === ln ? null : C.side === 'over' ? v > ln : v < ln, cls = hit == null ? 'is-at' : hit ? 'is-over' : 'is-under';
      const vol = V ? gv(g, V.stat) : null, x = (cx - bw / 2).toFixed(1);
      if (V && V.onAxis && isNum(vol) && vol > 0) bars += '<rect class="sp-cv-box" x="' + x + '" y="' + y(vol).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + (y0 - y(vol)).toFixed(1) + '" rx="3"/>';
      bars += '<rect class="sp-bar ' + cls + '" x="' + x + '" y="' + (v === 0 ? y0 - 1.5 : top).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3"/>';
      if (slot >= 16) {
        const inside = v > 0 && h >= 20 && bw >= String(fv(v)).length * 7.5;
        text += '<text class="' + (inside ? 'sp-cv-in' : 'sp-ch-val sp-cv-out') + '" x="' + cx.toFixed(1) + '" y="' + (inside ? top + 14 : v >= 0 ? top - 4 : top + h + 11).toFixed(1) + '" text-anchor="middle">' + escape(fv(v)) + '</text>';
      }
      const D = teamsData(lg, g.season), R = placeOf(D, g.opponent, [group, st]);
      if (R) ranked++;
      if (showRank && R) text += '<text class="sp-cv-rk is-' + zoneOf(R) + '" x="' + cx.toFixed(1) + '" y="14" text-anchor="middle">' + R.rank + '</text>';
      const base = f.H - f.B;
      if (showOpp) text += '<text class="sp-ch-axis' + (slot < 27 ? ' sp-cv-tight' : '') + '" x="' + cx.toFixed(1) + '" y="' + (base + 14) + '" text-anchor="middle">' + (g.home || slot < 40 ? '' : '@') + (slot < 44 ? team(String(g.opponent || '').slice(0, 3)) : team(g.opponent)) + '</text>';
      if (showDate) text += '<text class="sp-ch-axis sp-ch-sub" x="' + cx.toFixed(1) + '" y="' + (base + 27) + '" text-anchor="middle">' + escape(H.shortDate(g.date)) + '</text>';
      if (showVol && isNum(vol)) text += '<text class="sp-ch-axis sp-cv-vol" x="' + cx.toFixed(1) + '" y="' + (f.H - 4) + '" text-anchor="middle">' + escape(fv(vol)) + '</text>';
      return { x: cx, y: Math.min(yv, y0), label: H.fmtDay(g.date) + ' ' + String(g.date).slice(0, 4) + (g.home ? ' vs ' : ' @ ') + String(g.opponent || '').toUpperCase() + '\n' + fv(v) + ' ' + unitWord(st) +
        (hit == null ? (ln == null ? '' : ' · on the line ' + fv(ln)) : ' · ' + (v > ln ? 'over ' : 'under ') + fv(ln)) + (isNum(vol) ? '\n' + fv(vol) + ' ' + (H.UNIT_MANY[V.stat] || label(V.stat).toLowerCase()) : '') +
        (R ? '\nAllowed ' + H.ord(R.rank) + ' fewest of ' + R.of + ' that season' : '') };
    });
    if (!showOpp) {
      // As many dates as fit side by side, first and last game included.
      const k = Math.max(2, Math.min(6, Math.floor((f.W - f.L - f.R) / 92)));
      for (let j = 0; j < k; j++) {
        const i = Math.round((j * (n - 1)) / (k - 1)), g = games[i], cx = f.L + slot * (i + 0.5);
        text += '<text class="sp-ch-axis" x="' + cx.toFixed(1) + '" y="' + (f.H - f.B + 14) + '" text-anchor="' + (j === 0 ? 'start' : j === k - 1 ? 'end' : 'middle') + '">' + escape(H.shortDate(g.date) + '/' + String(g.date).slice(2, 4)) + '</text>';
      }
    }
    const h = hitsOf(w.games, st, C.side, ln), who = groupWord(lg, group);
    const svg = H.svgOpen(f, label(st) + ', ' + w.name + ': ' + (ln == null ? '' : (C.side === 'over' ? 'over ' : 'under ') + fv(ln) + ' in ' + h.hits + ' of ' + h.n + ' games, ' + (h.ties ? tiesWord(h) + ', ' : '')) + 'average ' + f1(avg), H.hoverAttr(pts)) + ax.grid +
      bars + H.refLines(f, y, { avg, line: ln }) + text + '</svg>';
    return '<div class="sp-ch-wrap">' + svg + '</div><p class="sp-ch-legend">' +
      (ln == null ? '' : '<span><i class="sp-swatch is-over"></i>' + (C.side === 'over' ? 'Over ' : 'Under ') + escape(fv(ln)) + '</span><span><i class="sp-swatch is-under"></i>Missed</span>') +
      (V && V.onAxis ? '<span><i class="sp-cv-key"></i>' + escape(label(V.stat)) + '</span>' : '') + '<span><i class="sp-key-line sp-key-avg"></i>Average ' + escape(f1(avg)) + '</span>' +
      (ln == null ? '' : '<span><i class="sp-key-line sp-key-ref"></i>Line ' + escape(fv(ln)) + '</span>') + (showVol ? '<span>Bottom row: ' + escape(label(V.stat).toLowerCase()) + '</span>' : '') +
      (showRank && ranked ? '<span class="sp-cv-top">Top row: opponent’s place at allowing this' + escape(who ? ' ' + who : '') + ' that season, 1st = fewest: <b class="sp-cv-t is-tough">tough</b> to <b class="sp-cv-t is-soft">soft</b></span>' : '') + '</p>';
  }
  const groupWord = (lg, g) => (g === 'all' ? '' : 'to ' + H.groupName(lg, g).toLowerCase());

  function winsHtml(P, lg) {
    const st = statOf(P, lg), C = own(lg);
    if (!st) return '';
    const ln = lineOf(lg, P, st).line, W = windowsOf(P, lg, st), cur = spanOf(P, lg, st).id;
    return '<div class="sp-cv-wins" role="group" aria-label="Hit rates; choose the games in the chart">' + W.map((w) => {
      const h = ln == null ? { n: w.games.length, games: w.games.length, hits: 0, ties: 0 } : hitsOf(w.games, st, C.side, ln), r = ln == null ? null : rateOf(h);
      return '<button type="button" data-sp-cv-win="' + w.id + '" aria-pressed="' + (w.id === cur ? 'true' : 'false') + '"' + (h.games ? '' : ' disabled') + (h.ties ? ' title="' + tiesWord(h) + '"' : '') + '><span>' + escape(w.name) + '</span> <small>' + (h.games ? h.hits + '/' + h.n : 'no games') + '</small> <b class="sp-cv-pct' + toneOf(r) + '">' + pctOf(r) + '</b></button>';
    }).join('') + '</div>';
  }

  function oddsHtml(P, lg) {
    const st = statOf(P, lg), B = own(lg).books;
    if (!st || !P.next_game) return '';
    if (!B || (B.pending && !B.grid)) return '<p class="sp-loading">Loading every book’s line…</p>';
    if (B.err) return H.errorBox(B.err, 'cv-books');
    if (B.grid.state === 'off') return '<p class="sp-muted">' + escape(B.grid.message) + '</p>';
    const X = gridOf(lg, P, st), ln = lineOf(lg, P, st).line;
    const books = X ? (X.books || []).filter((b) => b.left_out !== 'not_seen' && isNum(b.line)) : [], gone = X ? (X.books || []).filter((b) => b.left_out === 'not_seen') : [];
    const row = (side, line, price) => '<span><small>' + side + '</small> ' + escape(fv(line)) + ' <b>' + escape(price) + '</b></span>';
    const card = (name, line, over, under, tip) => '<button type="button" class="sp-cv-book" data-sp-cv-use="' + escape(line) + '" aria-pressed="' + (line === ln ? 'true' : 'false') + '" title="' + escape(tip) + '"><b>' + escape(name) + '</b>' + row('O', line, over) + row('U', line, under) + '</button>';
    const list = (X && X.prizepicks && isNum(X.prizepicks.line) ? [card('PrizePicks', X.prizepicks.line, 'pick’em', 'pick’em', 'PrizePicks posts a line, not a price')] : [])
      .concat(books.map((b) => card(b.name || H.bookName(b.book), b.line, H.lhOdds(b.over_price), H.lhOdds(b.under_price), 'Line last changed ' + (b.observed_utc ? H.fmtWhen(b.observed_utc, H.zone()) : 'at an unknown time'))));
    const K = X && X.consensus, at = B.grid.updated_utc;
    return '<h5>Odds' + (at ? ' <small class="sp-muted">as of ' + escape(H.fmtWhen(at, H.zone())) + '</small>' : '') + '</h5>' +
      (list.length ? '<div class="sp-cv-books">' + list.join('') + '</div>' : '<p class="sp-muted">No book lines are stored for this stat in his next game yet.</p>') +
      (K && K.books && isNum(K.over_at_line) ? '<p class="sp-cv-fair">The books’ fair chance of Over ' + escape(fv(K.line)) + ' is <b>' + H.pct0(K.over_at_line) + '</b> (' + K.books + ' book' + (K.books === 1 ? '' : 's') + ', their margin removed).</p>' : '') +
      (list.length ? '<p class="sp-note">Prices as posted; an exchange’s fee is not taken out.' + (gone.length ? ' Taken down since: ' + escape(gone.map((b) => b.name || H.bookName(b.book)).join(', ')) + '.' : '') + ' Choose a book to compare with its line.</p>' : '');
  }

  // ---- Right panel -----------------------------------------------------------
  const PITCHING = ['pitcher_strikeouts', 'pitching_outs', 'hits_allowed', 'earned_runs', 'walks_allowed', 'pitcher_fantasy', 'pitches_thrown', 'batters_faced', 'home_runs_allowed', 'pitcher_wins', 'quality_starts'];
  const NFL_SECTIONS = [['Receiving', ['receptions', 'receiving_yards', 'receiving_tds', 'targets']], ['Rushing', ['rushing_yards', 'carries', 'rushing_tds']], ['Passing', ['passing_yards', 'completions', 'attempts', 'passing_tds', 'interceptions']], ['Combined', ['touchdowns', 'rush_rec_yards', 'pass_rush_yards']]];
  const NFL_FOR = { QB: ['Passing', 'Rushing', 'Combined'], RB: ['Rushing', 'Receiving', 'Combined'], WR: ['Receiving', 'Combined'], TE: ['Receiving', 'Combined'] };
  // The sections that say something about this player: a pitcher's lines for a
  // pitcher, a keeper's saves for a keeper, no passing yards for a receiver.
  function sectionsOf(P, lg, D, group) {
    const some = (st) => (D.teams || []).some((t) => allowedBy(t, group, st) > 0);
    const has = (list) => list.filter((st) => D.stats.indexOf(st) >= 0 && some(st));
    if (lg === 'nfl') return NFL_SECTIONS.filter(([n]) => group === 'all' || NFL_FOR[group].indexOf(n) >= 0).map(([n, l]) => [n, has(group === 'WR' || group === 'TE' ? l.filter((st) => st !== 'pass_rush_yards') : l)]).filter(([, l]) => l.length);
    let list = D.stats;
    if (lg === 'mlb') {
      const pitch = (st) => PITCHING.indexOf(st) >= 0, pitcher = pitch(H.keyStats(P, lg)[0]);
      list = list.filter((st) => pitch(st) === pitcher);
    }
    return H.STAT_SETS.map(([g, n]) => [n, has(list.filter((st) => H.statGroup(st) === g))]).filter(([, l]) => l.length);
  }
  function opponentHtml(P, lg) {
    const C = own(lg), season = seasonOf(P, lg), T = C.teams[season], opp = C.opp || nextOpp(P);
    if (T && T.err) return H.errorBox(T.err, 'cv-teams');
    if (!season) return '<p class="sp-muted">No games are stored for this player yet.</p>';
    if (!T || !T.data) return '<p class="sp-loading">Loading what each team allows…</p>';
    const D = T.data, group = C.group || groupOf(P, lg), st = statOf(P, lg), codes = (D.teams || []).filter((t) => t.games > 0).map((t) => t.team).sort();
    const pick = H.selectHtml('data-sp-cv-opp', 'Team', (opp ? [] : [['', 'Choose a team']]).concat(codes.map((c) => [c, c.toUpperCase() + (c === nextOpp(P) ? ' (next)' : '')])), opp || '') +
      H.selectHtml('data-sp-cv-season', 'Season', (D.seasons || [season]).map((y) => [y, H.seasonLabel(lg, y)]), season);
    const chips = (D.groups || []).length ? H.seg('data-sp-cv-group', [['all', 'All']].concat(D.groups.map((g) => [g, g])), group, 'Position') : '';
    const team0 = (D.teams || []).find((t) => t.team === opp);
    const head = '<div class="sp-cv-tools">' + pick + '</div>' + chips;
    if (!team0 || !(team0.games > 0)) return head + '<p class="sp-muted">' + (opp ? team(opp) + ' has no stored games in ' + escape(H.seasonLabel(lg, season)) + '. Choose another season.' : 'Choose a team to see what it allows.') + '</p>';
    const place = (s) => placeOf(D, opp, [group, s]);
    const secs = sectionsOf(P, lg, D, group).map(([n, l]) => [n, l.map((s) => [s, place(s)]).filter(([, p]) => p)]);
    const flat = secs.reduce((a, [, l]) => a.concat(l), []);
    if (!flat.length) return head + '<p class="sp-muted">Nothing stored for this position.</p>';
    // Yes / no stats and ones a team allows less than once in three games say
    // little about a matchup, so they are never the softest or toughest spot.
    const usual = flat.filter(([s, p]) => p.avg >= 1 / 3 && !/^(double|triple)_double$/.test(s));
    const by = (usual.length ? usual : flat).slice().sort((a, b) => a[1].rank - b[1].rank), low = by[0], high = by[by.length - 1], pts = placeOf(D, opp, 'points'), mine = st ? place(st) : null;
    const of = flat[0][1].of, third = Math.floor(of / 3), who = groupWord(lg, group);
    const card = (t, name, p, z) => '<div class="sp-cv-spot is-' + z + '"><span>' + escape(t) + '</span><b>' + escape(name) + '</b><small>' + escape(H.ord(p.rank) + ' of ' + p.of + ' · ' + f1(p.v) + ' a game') + '</small></div>';
    const line = ([s, p]) => {
      const z = zoneOf(p), half = p.of > 1 ? ((p.rank - (p.of + 1) / 2) / ((p.of - 1) / 2)) * 50 : 0, stats = statsOf(P, lg);
      const tip = label(s) + ' allowed ' + (who || 'in all') + ': ' + f1(p.v) + ' a game\n' + H.ord(p.rank) + ' fewest of ' + p.of + ' · league average ' + f1(p.avg);
      return '<tr' + (s === st ? ' class="is-on"' : '') + '><th scope="row">' + (stats.indexOf(s) >= 0 ? '<button type="button" class="sp-link" data-sp-cv-stat="' + escape(s) + '" title="Show his ' + escape(label(s).toLowerCase()) + ' in the chart">' + escape(label(s)) + '</button>' : escape(label(s))) + '</th><td class="sp-n">' + escape(f1(p.v)) + '</td>' +
        '<td class="sp-cv-div"' + H.tipAttr(tip, true) + '><span class="sp-cv-track"><i class="is-' + z + '" style="' + (half < 0 ? 'right:50%' : 'left:50%') + ';width:' + Math.max(1.5, Math.abs(half)).toFixed(1) + '%"></i></span></td>' +
        '<td class="sp-n sp-cv-rank is-' + z + '">' + escape(H.ord(p.rank)) + '<small>avg ' + escape(f1(p.avg)) + '</small></td></tr>';
    };
    // The section with the charted stat comes first; a long list folds the rest.
    const tables = (all) => {
      const has = (x) => x[0].some(([s]) => s === st), list = all.filter(has).concat(all.filter((x) => !has(x)));
      const table = (l) => '<table class="sp-table sp-cv-table" data-nosort>' + l.map((x) => x[1]).join('') + '</table>', rest = list.slice(1), more = rest.reduce((n, x) => n + x[0].length, 0);
      if (flat.length <= 10 || !rest.length) return table(list);
      return table(list.slice(0, 1)) + '<details class="sp-cv-more"' + (C.more ? ' open' : '') + '><summary data-sp-cv-more>' + more + ' more stats</summary>' + table(rest) + '</details>';
    };
    return head + '<div class="sp-cv-oh"><h4>' + team(opp) + (lg === 'nfl' ? ' defense allows' : ' allows') + '</h4>' + (mine ? '<span class="sp-cv-badge is-' + zoneOf(mine) + '">' + ZONE_WORD[zoneOf(mine)] + '</span>' : '') + '</div>' +
      '<p class="sp-muted sp-cv-sub">' + (mine ? escape(label(st) + (who ? ' ' + who : '') + ': ' + H.ord(mine.rank) + ' fewest of ' + mine.of + ' teams') + ' · ' : '') + escape(H.seasonLabel(lg, season) + ', ' + H.gamesN(team0.games)) + '</p>' +
      '<div class="sp-cv-spots">' + card('Softest spot', label(high[0]), high[1], zoneOf(high[1])) + card('Toughest spot', label(low[0]), low[1], zoneOf(low[1])) + (pts ? card(H.scoreWord(lg) + ' allowed', f1(pts.v) + ' a game', pts, zoneOf(pts)).replace(' · ' + escape(f1(pts.v)) + ' a game', '') : '') + '</div>' +
      (of >= 6 ? '<p class="sp-cv-legend"><span class="is-tough">Tough: 1st to ' + escape(H.ord(third)) + '</span><span class="is-mid">Middle</span><span class="is-soft">Soft: ' + escape(H.ord(Math.floor((of * 2) / 3) + 1)) + ' to ' + escape(H.ord(of)) + '</span></p>' : '') +
      tables(secs.filter(([, l]) => l.length).map(([n, l]) => [l, '<tbody><tr class="sp-cv-sec"><th scope="colgroup" colspan="2">' + escape(n) + ' <small>per game</small></th><td class="sp-cv-ends"><span>tougher</span><span>softer</span></td><td class="sp-n">Place</td></tr>' + l.map(line).join('') + '</tbody>'])) +
      '<p class="sp-note">1st = allows the fewest' + (lg === 'soccer' && team0.league ? ' in its league' : '') + '. From stored box scores' + (group === 'all' ? '' : ', counted by each opposing player’s position') + '.</p>';
  }
  function sideHtml(P, lg) {
    const C = own(lg), v = C.panel;
    return H.seg('data-sp-cv-panel', PANELS, v, 'Right panel') + '<div class="sp-cv-pbody">' + (v === 'forecast' ? H.forecastBlockHtml(P, lg) + H.advancedHtml(P, lg) : v === 'games' ? H.recentGamesHtml(P, lg) : opponentHtml(P, lg)) + '</div>' +
      '<p class="sp-note">Line moves, every book’s table, all charts and the pick form are in <button type="button" class="sp-link" data-sp-pview="classic">Classic</button>.</p>';
  }

  // ---- The page -----------------------------------------------------------------
  const PARTS = { 'cv-tiles': tilesHtml, 'cv-stats': tabsHtml, 'cv-lines': linesHtml, 'cv-chart': chartHtml, 'cv-wins': winsHtml, 'cv-odds': oddsHtml, 'cv-side': sideHtml };
  function html(lg, back, listed) {
    const L = league(lg), P = L.player, page = 'sports-' + lg, strip = stripHtml(lg), S = own(lg).strip, old = H.part(page, 'cv-strip');
    if (old) { S.top = old.scrollTop; S.left = old.scrollLeft; }
    const box = (name, cls, tag) => '<' + (tag || 'div') + ' class="' + cls + '" data-sp-part="' + name + '">' + PARTS[name](P, lg) + '</' + (tag || 'div') + '>';
    const body = L.playerErr ? '<div class="sp-cv-main">' + H.errorBox(L.playerErr, 'player') + '</div>' : !P ? '<div class="sp-cv-main"><p class="sp-loading">Loading the player…</p></div>'
      : '<div class="sp-cv-head"><div class="sp-cv-who">' + (H.photo(lg, P.player, 'nb-hero') || avatar(P.player.name, P.player.team)) + '<div><h3 class="sp-pp-name">' + escape(P.player.name) + '</h3><p class="sp-muted">' + [P.player.position, P.player.team ? String(P.player.team).toUpperCase() : null].filter(Boolean).map(escape).join(' · ') + listed + '</p></div></div>' + box('cv-tiles', 'sp-cv-tiles') + '</div>' +
        '<div class="sp-cv-main">' + box('cv-stats', 'sp-cv-stats') + gameLineHtml(P, lg) + box('cv-lines', 'sp-cv-lines') + box('cv-chart', 'sp-cv-chart') + box('cv-wins', 'sp-cv-winbox') + box('cv-odds', 'sp-cv-odds') + '</div>' + box('cv-side', 'sp-cv-side', 'aside');
    return '<div class="sp-panel sp-ppage sp-cv' + (strip ? ' has-strip' : '') + '" data-sp-panel="player">' + back + '<div class="sp-cv-grid"><div class="sp-cv-strip" role="navigation" data-sp-part="cv-strip" aria-label="Players with posted lines"' + (strip ? '' : ' hidden') + '>' + strip + '</div>' + body + '</div></div>';
  }
  // Redraw one part and keep the reader's place: focus on the same control and
  // the sideways scroll of the stat row.
  function put(page, name, markup) {
    const el = H.part(page, name);
    if (!el) return;
    const act = el.contains(doc.activeElement) ? doc.activeElement : null, left = el.scrollLeft;
    const attr = act && [...act.attributes].find((a) => a.name.indexOf('data-sp-') === 0 && a.name !== 'data-sp-part');
    if (el.innerHTML === markup) return;
    el.innerHTML = markup;
    el.scrollLeft = left;
    if (attr) { const again = [...el.querySelectorAll('[' + attr.name + ']')].find((x) => x.getAttribute(attr.name) === attr.value); if (again) { if (attr.name === 'data-sp-cv-line') { again.value = ''; again.value = act.value; } again.focus({ preventScroll: true }); } }
  }
  function refresh(page, lg, skip) {
    const L = league(lg);
    if (!on(lg) || state.page !== page || !L.playerId || !L.player || !H.part(page, 'cv-chart')) return;
    Object.keys(PARTS).forEach((name) => { if (name !== skip) put(page, name, PARTS[name](L.player, lg)); });
    if (skip === 'cv-lines') put(page, 'cv-from', escape(FROM_WORD[lineOf(lg, L.player, statOf(L.player, lg)).from]));
    fit(page);
  }
  // The strip once the saved props board is in.
  function linesReady(page, lg) {
    if (want === lg && !league(lg).playerId) { want = null; openFirst(page, lg); return; }
    if (!on(lg) || state.page !== page || !league(lg).playerId) return;
    const el = H.part(page, 'cv-strip'), strip = stripHtml(lg);
    if (el) { put(page, 'cv-strip', strip); el.hidden = !strip; const card = el.closest('.sp-cv'); if (card) card.classList.toggle('has-strip', !!strip); }
    showCurrent(page, lg);
    refresh(page, lg);
  }
  function showCurrent(page, lg) {
    const el = H.part(page, 'cv-strip'), b = el && el.querySelector('[aria-current="true"]'), S = own(lg).strip;
    if (!el) return;
    el.scrollTop = S.top; el.scrollLeft = S.left;
    if (!b) return;
    const box = el.getBoundingClientRect(), r = b.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom) el.scrollTop += r.top - box.top - box.height / 3;
    if (r.left < box.left || r.right > box.right) el.scrollLeft += r.left - box.left - box.width / 3;
  }
  // Called after each paint of the player page and on resize (fitCharts): the
  // chart is drawn at the width of its box.
  function fit(page) {
    const lg = H.leagueOf(page);
    if (!lg || !on(lg) || !league(lg).playerId) return;
    const el = H.part(page, 'cv-chart'), w = el ? el.clientWidth : 0;
    if (w > 0 && Math.abs(w - chartW) >= 16) { chartW = w; put(page, 'cv-chart', chartHtml(league(lg).player, lg)); }
  }
  function painted(page) {
    const lg = H.leagueOf(page);
    if (!lg || !on(lg) || !league(lg).playerId) return;
    showCurrent(page, lg);
    fit(page);
    need(page, lg);
  }

  // ---- Controls -------------------------------------------------------------------
  function redraw(page, lg, skip) { refresh(page, lg, skip); need(page, lg); }
  function setLine(page, lg, v) {
    own(lg).line = String(v);
    redraw(page, lg);
  }
  function click(page, lg, t) {
    const L = league(lg), C = own(lg), hit = (a) => t.closest('[data-sp-cv-' + a + ']'), val = (b, a) => b.getAttribute('data-sp-cv-' + a);
    let b;
    if ((b = t.closest('[data-sp-pview]'))) {
      setMode(b.getAttribute('data-sp-pview'), lg);
      H.repaintPlayer(page, lg);
      H.focusIn(page, ':is(.sp-pp-top, .sp-cv-switch) [data-sp-pview="' + (on(lg) ? 'card' : 'classic') + '"]');
      return true;
    }
    if (t.closest('[data-sp-cv-open]')) { openFirst(page, lg); return true; }
    if ((b = hit('player'))) { const id = val(b, 'player'); if (id !== L.playerId) H.openPlayer(page, lg, id, 'strip'); return true; }
    if (!L.player) return false;
    if ((b = hit('stat'))) { C.stat = val(b, 'stat'); C.line = ''; redraw(page, lg); return true; }
    if ((b = hit('side'))) { C.side = val(b, 'side') === 'under' ? 'under' : 'over'; redraw(page, lg); return true; }
    if ((b = hit('use'))) { setLine(page, lg, val(b, 'use')); return true; }
    if ((b = hit('step'))) { const x = lineOf(lg, L.player, statOf(L.player, lg)).line; setLine(page, lg, Math.max(0, Math.min(1000, (x == null ? 0.5 : x) + Number(val(b, 'step'))))); return true; }
    if ((b = hit('win'))) { C.win = val(b, 'win'); redraw(page, lg); return true; }
    if ((b = hit('panel'))) { C.panel = val(b, 'panel'); redraw(page, lg); return true; }
    if ((b = hit('more'))) { C.more = !b.parentNode.open; return true; }
    if ((b = hit('group'))) { C.group = val(b, 'group'); redraw(page, lg); return true; }
    return false;
  }
  function change(page, lg, t) {
    const C = own(lg);
    if (t.matches('[data-sp-cv-season]')) { C.season = Number(t.value); redraw(page, lg); return true; }
    if (t.matches('[data-sp-cv-opp]')) { C.opp = t.value || null; redraw(page, lg); return true; }
    return false;
  }
  let timer = null;
  function input(page, lg, t) {
    if (!t.matches('[data-sp-cv-line]')) return false;
    own(lg).line = t.value;
    host.clearTimeout(timer);
    timer = host.setTimeout(() => redraw(page, lg, 'cv-lines'), 150);
    return true;
  }
  function retry(page, lg, what) {
    const C = own(lg);
    if (what === 'cv-books') C.books = null;
    else if (what === 'cv-teams') C.teams = {};
    else return false;
    redraw(page, lg);
    return true;
  }

  // The league page's way in: Card view on the first player with a posted line.
  function entryHtml() { return '<button type="button" class="sp-btn sp-cv-entry" data-sp-cv-open>Player cards</button><p class="sp-cv-say sp-muted" data-sp-part="cv-say" aria-live="polite"></p>'; }
  let want = null;
  function openFirst(page, lg) {
    const N = league(lg).lines, say = (text) => { const el = H.part(page, 'cv-say'); if (el) el.textContent = text; };
    if (state.page !== page || league(lg).playerId) return;
    if (N.pending || (!N.data && !N.err)) {
      say('Finding players with posted lines…');
      want = lg;
      if (!N.pending) H.loadLines(page, lg);
      return;
    }
    const first = stripList(lg)[0], failed = N.err;
    if (!first) { if (failed) N.err = null; say(failed ? 'The players could not be loaded. Try again.' : 'No player lines are posted yet. Open any player, then choose Card view.'); return; }
    say('');
    setMode('card', lg);
    H.openPlayer(page, lg, first.id);
  }

  return { on, html, toggleHtml, switchHtml, entryHtml, fit, painted, click, change, input, retry, linesReady,
    test: { setMode, own, lineOf, postedOf, windowsOf, hitsOf, placeOf, zoneOf, stripList, volumeOf, statsOf, groupOf, sectionsOf, chartHtml, opponentHtml, oddsHtml, winsHtml, tabsHtml, tilesHtml, sideHtml } };
}
