// Bundled into app.js (Function.toString). The Owner Sports section: NBA,
// NFL and Pick Builder pages. Everything is read from and saved through the
// gated /api/auth/me?sports=... route; no stored record is written into the
// page or browser storage. The browser keeps display preferences (time zone and game section)
// in localStorage and the unsaved Pick Builder
// draft the owner is typing (sessionStorage, gone when the tab closes).
export function sportsFactory(host, doc, options) {
  const TZ_KEY = 'stonks-sports-tz-v1';
  const DRAFT_KEY = 'stonks-sports-draft-v1';
  const GAME_SECTIONS = [['all', 'All sections'], ['players', 'Player tables'], ['matchup', 'Matchup & conditions'], ['markets', 'Bets & markets']];
  function savedGameSection(lg) {
    try {
      const value = host.localStorage.getItem('stonks-sports-game-section-' + lg);
      return GAME_SECTIONS.some(([key]) => key === value) ? value : 'all';
    } catch (_) { return 'all'; }
  }
  const BUILDER = 'sports-pick-builder';
  const MAX_PICKS = 6;
  const LOG_ROWS = 40;
  const OPERATOR_NAMES = { prizepicks: 'PrizePicks', underdog: 'Underdog', betr: 'Betr', sportsbook: 'Sportsbook', kalshi: 'Kalshi', polymarket: 'Polymarket', other: 'Other app' };
  // Apps that price each bet with odds (a parlay), not a pick'em payout table.
  const ODDS_APPS = ['sportsbook', 'kalshi', 'polymarket'];
  const state = { status: null, pending: null, error: null, page: null, bound: {}, leagues: {}, draft: null };
  const pb = {
    evaluation: null, evalErr: null, evalSeq: 0, evalTimer: null, saving: false, msg: null, prefill: null,
    journal: null, journalErr: null, journalAll: false, settleOpen: null, confirmWithdraw: null, revising: null, reviseErr: null,
    add: { mode: 'player', sport: 'nba', query: '', results: null, searchErr: null, playerId: null, player: null, playerErr: null, msg: null,
      board: null, boardErr: null, boardSeq: 0, gameId: null, game: null, gameErr: null, gb: null, gbMsg: null },
  };
  let cards = null;
  // The NBA player page is a workspace of its own (nbaView): it stays the
  // default there, with the card view's switch above it, outside its header.
  const cardsFor = (lg) => (lg ? cards : null);
  const ownPage = (lg) => lg === 'nba' && !!nbaView;
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  // The props scan's saved Claude Haiku paragraph (lib/sports/ai-notes.mjs,
  // 2026-12-10): plain words over the numbers shown beside it.
  const aiNoteHtml = (n, cls) => (n && n.text ? '<p class="sp-ai-note' + (cls ? ' ' + cls : '') + '" title="AI-written summary of the numbers shown here (Claude Haiku). The numbers and reasons are the source; check them.">' +
    '<span class="sp-tag">' + (n.stale ? 'AI summary, earlier numbers' : 'AI summary') + '</span> ' + escape(n.text) + '</p>' : '');
  const LEAGUE_PAGES = { 'sports-nba': 'nba', 'sports-nfl': 'nfl', 'sports-mlb': 'mlb', 'sports-soccer': 'soccer' };
  const leagueOf = (page) => LEAGUE_PAGES[page] || null;
  const LEAGUE_NAMES = { nba: 'NBA', nfl: 'NFL', mlb: 'MLB', soccer: 'soccer' };
  // A team code, a team name the search also takes (soccer has no names on the
  // board) and a stat that exist in that league, for the search boxes' hints.
  const SEARCH_EXAMPLE = { nba: ['BOS or Celtics', 'PRA', 'BOS'], nfl: ['KC or Chiefs', 'receptions', 'KC'], mlb: ['BOS or Red Sox', 'strikeouts', 'BOS'], soccer: ['ARS', 'shots', 'ARS'] };
  const leagueName = (lg) => LEAGUE_NAMES[lg] || String(lg || '').toUpperCase();
  // NBA and soccer seasons cross the new year (2025–26); NFL and MLB are
  // named by the year they start.
  const crossYear = (lg) => lg === 'nba' || lg === 'soccer';
  // Leagues with minutes in the box score (shown as a Min column).
  const hasMinutes = (lg) => lg === 'nba' || lg === 'soccer';
  // Soccer competitions (lib/sports/schema.mjs SOCCER_LEAGUES), passed in.
  const COMPETITIONS = (options && options.soccerLeagues) || [];
  const compName = (id) => (COMPETITIONS.find((c) => c.id === id) || {}).label || id || '';
  const compShort = (id) => (COMPETITIONS.find((c) => c.id === id) || {}).short || id || '';
  const root = (page) => doc.getElementById(page + '-root');
  const part = (page, name) => root(page)?.querySelector('[data-sp-part="' + name + '"]') || null;
  // Stat names, short column heads and groups come from the one catalog in
  // lib/sports/schema.mjs (SPORTS_STATS), passed in by app-js.mjs.
  const CATALOG = (options && options.statCatalog) || {};
  const STAT_SETS = [['main', 'Main'], ['combo', 'Combos'], ['more', 'More']];
  const STAT_LABELS = { minutes: 'Minutes', team_margin: 'Team margin', team_points: 'Team points', game_total: 'Game total' }, SHORT = { minutes: 'Min' }, STAT_GROUP = { minutes: 'main' };
  Object.keys(CATALOG).forEach((lg) => (CATALOG[lg] || []).forEach((st) => { STAT_LABELS[st.id] = st.label; SHORT[st.id] = st.short; STAT_GROUP[st.id] = st.group; }));
  const statGroup = (st) => STAT_GROUP[st] || 'more';
  const inSet = (st, set) => set === 'all' || statGroup(st) === set;
  const SET_CHOICES = STAT_SETS.concat([['all', 'All']]);
  const label = (st) => STAT_LABELS[st] || st;
  const lgOf = (src) => (src && src.sport) || '';
  const team = (t) => escape(String(t || '').toUpperCase());
  const num = (v) => (v == null ? '—' : escape(String(v)));
  const league = (lg) => state.leagues[lg] || (state.leagues[lg] = {
    board: null, boardErr: null, game: null, gameId: null, gameErr: null, results: null, query: '', player: null, playerId: null, playerErr: null,
    props: null, propsErr: null, propsSeq: 0, boardSeq: 0, propsPending: false, propsTimer: null, propsMsg: '', propsNote: '', record: null, recordErr: null, recordSeq: 0, futures: null, futuresErr: null, futuresSeq: 0, best: null, bestErr: null, bestSeq: 0,
    recordExportPending: false, recordExportErr: null, nbaPairs: {}, slateChecks: {}, slateDrafts: {}, nbaStatPicker: 'all',
    view: 'games', gameSection: savedGameSection(lg), viewOrder: savedViewOrder(lg), gameStat: '', logAll: false, logSet: 'main',
    chart: { stat: null, n: 10, kind: 'bars', line: '' },
    leaders: { data: null, err: null, key: null, cache: {}, season: null, window: 'season', sort: null, dir: 'desc', team: '', group: '', min: null, all: false, mode: 'table', set: 'main', comp: '', q: '' },
    lines: { data: null, err: null, seq: 0, pending: false, order: {}, q: '', stat: null, game: '', side: 'over', sort: 'book', dir: 'desc', offer: 'all', all: false },
    teams: { data: null, err: null, key: null, cache: {}, season: null, comp: '', stat: null, side: 'against', sort: 'win_pct', dir: 'desc', mode: 'table' },
  });

  const nbaView = options?.nbaWorkspace?.({ escape, label, league, api,
    time: iso => fmtWhen(iso, zone()), season: y => seasonLabel('nba', y) });
  const plays = options?.nbaPlays?.({ escape, label, playerLink, league, hitDistribution:options.oddsCalc.hitDistribution, add:addNBAPlays });
  let nbaControls;
  function playerLink(lg, p, quote, size) {
    const nba = lg === 'nba' && nbaView;
    const attrs = nba && quote ? ' data-nb-stat="' + escape(quote.stat) + '" data-nb-quote="' + escape(quote.threshold) + '" data-nb-side="' + escape(quote.side) + '"' : '';
    return '<button type="button" class="sp-link" data-sp-player="' + escape(p.player_id) + '"' + attrs + '>' +
      (nba ? nba.photo(p, size) : '') + escape(p.name || p.player_name) + '</button>';
  }

  function savedZone() {
    try { return host.localStorage.getItem(TZ_KEY) || ''; } catch (_) { return ''; }
  }
  function saveZone(tz) {
    try { host.localStorage.setItem(TZ_KEY, tz); } catch (_) {}
  }
  function fmtDay(dateStr) {
    try {
      const [y, m, d] = dateStr.split('-').map(Number);
      return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d, 12)));
    } catch (_) { return dateStr; }
  }
  function fmtWhen(iso, tz) {
    if (!iso) return '—';
    try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso)); }
    catch (_) { return iso; }
  }
  function fmtTime(iso, tz) {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso)); }
    catch (_) { return iso; }
  }
  function fmtClock(iso, tz) {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(iso)); }
    catch (_) { return iso; }
  }
  function zone() { return state.status?.window?.time_zone || savedZone() || 'America/Los_Angeles'; }

  // The one request path. A body makes it a POST (Pick Builder); a refused
  // request carries the server's own short reason as err.detail.
  function api(op, params, body, binary, started = Date.now()) {
    let url = '/api/auth/me?sports=' + encodeURIComponent(op);
    Object.keys(params || {}).forEach((k) => { if (params[k] != null && params[k] !== '') url += '&' + k + '=' + encodeURIComponent(params[k]); });
    const init = { credentials: 'same-origin', cache: 'no-store' };
    if (body) { init.method = 'POST'; init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(body); }
    return host.fetch(url, init).then((res) => {
      if (binary && res.ok) { if (!res.headers.get('content-type')?.includes('application/gzip')) throw new Error('Unexpected research download'); return res.blob(); }
      return res.json().catch(() => null).then((data) => {
      const reason = data && typeof data.error === 'string' ? data.error : '';
      // A same-origin write check also returns 403. It does not end a session.
      if (res.status === 401 || (res.status === 403 && reason === 'Sports is unavailable for this session')) {
        options.onSessionExpired?.();
        throw Object.assign(new Error('signed-out'), { code: 'auth' });
      }
      if (res.status === 202 && data?.ticket) {
        if (Date.now() - started >= 240000) throw new Error('Refresh timed out');
        return new Promise(resolve => host.setTimeout(resolve, Math.min(8000, Math.max(3000, Number(data.retry_ms) || 5000))))
          .then(() => api('refresh-result', {ticket:data.ticket}, null, false, started));
      }
      if (res.status === 404 && !body) throw Object.assign(new Error('not found'), { code: 'missing' });
      if (!res.ok) throw Object.assign(new Error(reason || 'HTTP ' + res.status), { status: res.status, detail: reason });
      if (!data || data.schema_version !== 1) throw new Error('Unexpected Sports response');
      return data;
    }); });
  }

  function fetchStatus(force) {
    if (state.pending) return state.pending;
    if (state.status && !force) return Promise.resolve(state.status);
    const tz = savedZone();
    state.error = null;
    state.pending = api('status', { tz }).then((data) => {
      if (!data.window || !data.sources) throw new Error('Unexpected Sports response');
      state.status = data;
      return data;
    }).catch((err) => { state.error = err; throw err; })
      .finally(() => { state.pending = null; });
    return state.pending;
  }

  function zonePicker(s) {
    const current = s.window.time_zone;
    const zones = s.time_zones.slice();
    if (!zones.some((z) => z.id === current)) zones.push({ id: current, label: current });
    return '<label class="sp-zone">Day boundary <select data-sp-zone>' +
      zones.map((z) => '<option value="' + escape(z.id) + '"' + (z.id === current ? ' selected' : '') + '>' + escape(z.label) + ' time</option>').join('') +
      '</select></label>';
  }

  function dayStrip(s, extra) {
    const w = s.window;
    return '<div class="sp-days" role="group" aria-label="Active days">' +
      '<span class="sp-day"><b>Today</b> ' + escape(fmtDay(w.today)) + '</span>' +
      '<span class="sp-day"><b>Tomorrow</b> ' + escape(fmtDay(w.tomorrow)) + '</span>' +
      zonePicker(s) + (extra || '') + '</div>';
  }

  // Keep freshness visible on each tab; provider and model details live in Data sources.
  const DATA_STATE_TEXT = { ok: 'Up to date', degraded: 'Partly updated', failed: 'Last update failed', unknown: 'Unknown', not_connected: 'Not connected yet' };
  function dataChip(src, tz) {
    if (!src) return '';
    const connected = src.state !== 'not_connected';
    const parts = [escape(DATA_STATE_TEXT[src.state] || 'Unknown')];
    if (src.seasons && src.seasons.length) {
      const seasons = escape(src.seasons.map((y) => (crossYear(lgOf(src)) ? y + '–' + String(y + 1).slice(2) : y)).join(', ')) + ' seasons';
      if (lgOf(src) === 'nba' && nbaView) parts[0] += '<span class="nb-long"> · ' + seasons + '</span>';
      else parts.push(seasons);
    }
    if (src.latest_game_date) parts.push('latest game ' + escape(fmtDay(src.latest_game_date)));
    const behind = src.finals_behind && src.finals_behind.games > 0 && src.finals_behind.oldest_date && Date.parse(src.finals_behind.oldest_date + 'T12:00:00Z') < Date.now() - 1.5 * 864e5;
    if (behind) parts.push(escape(src.finals_behind.games + ' finished games missing'));
    // The PrizePicks line scan runs apart from the games job (2026-12-23):
    // name it when it is old or its line feed did not answer.
    const scan = src.lines_scan, scanOff = !!(scan && (scan.stale || (scan.lines && ['ok', 'skipped', 'off', 'not_configured'].indexOf(scan.lines) < 0)));
    if (scan && scanOff) parts.push(escape(scan.stale ? 'PrizePicks lines last read ' + fmtWhen(scan.scanned_utc, tz) : 'PrizePicks lines did not load in the last scan'));
    const title = (connected ? 'Last good update ' + fmtWhen(src.last_success_utc, tz) : 'Not connected yet') + (scan ? '. Last line scan ' + fmtWhen(scan.scanned_utc, tz) + (scan.lines_ok_utc ? ', last good lines ' + fmtWhen(scan.lines_ok_utc, tz) : '') : '');
    return '<span class="sp-data-chip sp-state-' + escape((behind || scanOff) && src.state === 'ok' ? 'degraded' : src.state) + '" title="' + escape(title) + '"><i aria-hidden="true"></i>' + parts.join(' · ') + '</span>';
  }

  function sourceCard(src, tz) {
    const connected = src.state !== 'not_connected';
    const stateText = { ok: 'Up to date', degraded: 'Partly updated', failed: 'Last update failed', unknown: 'Unknown', not_connected: 'Not connected yet' }[src.state] || 'Unknown';
    const counts = src.counts && typeof src.counts === 'object' ? src.counts : null;
    const rows = [
      ['Source', '<a href="' + escape(src.url) + '" target="_blank" rel="noopener noreferrer">' + escape(src.provider) + '</a>'],
      ['Status', '<span class="sp-state sp-state-' + escape(src.state) + '">' + escape(stateText) + '</span>'],
      ['Last good update', connected ? escape(fmtWhen(src.last_success_utc, tz)) : '—'],
      ['Seasons stored', src.seasons && src.seasons.length ? escape(src.seasons.map((y) => (crossYear(lgOf(src)) ? y + '–' + String(y + 1).slice(2) : y)).join(', ')) : '—'],
    ];
    if (src.latest_game_date) rows.push(['Latest game stored', escape(fmtDay(src.latest_game_date))]);
    if (src.finals_behind && src.finals_behind.games > 0) rows.push(['Finished games without a final score', escape(src.finals_behind.games + (src.finals_behind.oldest_date ? ' (oldest ' + fmtDay(src.finals_behind.oldest_date) + ')' : ''))]);
    if (counts && Number.isFinite(counts.player_games)) rows.push(['Stored', escape(Number(counts.games || 0).toLocaleString('en-US') + ' games, ' + Number(counts.player_games).toLocaleString('en-US') + ' player games')]);
    rows.push(['Refresh', escape(src.refresh)], ['Terms', escape(src.license)]);
    return '<details class="sp-source sp-source-fold"' + (src.state === 'ok' ? '' : ' open') + '><summary><h3>Data source</h3></summary><dl>' + rows.map((r) => '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>').join('') + '</dl>' +
      (src.message ? '<p class="sp-note">' + escape(src.message) + '</p>' : '') + '</details>';
  }

  // Calibration (reliability) chart: each dot is a band of forecasts, placed
  // at what the model said (across) against how often it happened (up). On
  // the diagonal = honest chances; dot size = games in the band.
  function reliabilitySvg(bins, name) {
    const pts = (bins || []).filter((b) => b && b.n > 0 && Number.isFinite(b.p) && Number.isFinite(b.y));
    if (pts.length < 2) return '';
    const S = 132, P = 16;
    const x = (v) => P + v * (S - 2 * P), y = (v) => S - P - v * (S - 2 * P);
    const maxN = Math.max(...pts.map((b) => b.n));
    const p1 = (v) => Math.round(v * 100) + '%';
    const hov = pts.map((b) => ({ x: x(b.p), y: y(b.y), label: 'Model said ' + p1(b.p) + '\nHappened ' + p1(b.y) + '\n' + Number(b.n).toLocaleString('en-US') + ' games' }));
    const grid = [0, 0.5, 1].map((t) => '<line class="sp-ch-grid" x1="' + x(0) + '" x2="' + x(1) + '" y1="' + y(t) + '" y2="' + y(t) + '"/>').join('');
    const dots = pts.map((b) => {
      const r = 2.5 + 4.5 * Math.sqrt(b.n / maxN);
      const off = Math.abs(b.p - b.y);
      return '<circle class="sp-rel-dot' + (off > 0.05 ? ' is-off' : '') + '" cx="' + x(b.p).toFixed(1) + '" cy="' + y(b.y).toFixed(1) + '" r="' + r.toFixed(1) + '"/>';
    }).join('');
    return '<figure class="sp-rel"><svg class="sp-rel-svg" viewBox="0 0 ' + S + ' ' + S + '" width="' + S + '" height="' + S + '" role="img" aria-label="' + escape(name + ' calibration: ' + pts.map((b) => 'said ' + p1(b.p) + ', happened ' + p1(b.y)).join('; ')) + '"' + hoverAttr(hov) + '>' +
      grid + '<line class="sp-rel-diag" x1="' + x(0) + '" y1="' + y(0) + '" x2="' + x(1) + '" y2="' + y(1) + '"/>' + dots +
      '<text class="sp-ch-axis" x="' + x(0) + '" y="' + (S - 3) + '">0%</text><text class="sp-ch-axis" x="' + x(1) + '" y="' + (S - 3) + '" text-anchor="end">Said 100%</text>' +
      '<text class="sp-ch-axis" x="2" y="' + (y(1) + 3) + '">100%</text></svg><figcaption>Dots on the line: the chances were honest.</figcaption></figure>';
  }
  const MODEL_STATUS = { validated: 'Passed the check', experimental: 'Experimental' };
  const qualityBadge = (q) => '<span class="sp-q sp-q-' + escape(q) + '">' + escape(MODEL_STATUS[q] || q) + '</span>';
  // The same held-out games scored at the PrizePicks line really posted
  // (stored from 2026-11-11 on). Counts toward passing at 300+.
  // A stat whose chances score no better than a coin flip at 100+ real lines
  // (realLinesCheck in lib/sports/models.mjs; provisional before 300).
  function trailsCoinFlip(r) {
    const B = (r && r.brier) || {};
    return !!(r && (r.trailing || (r.n >= 100 && B.model != null && B.even != null && B.model >= B.even)));
  }
  // Each player's own width (sports-model-12): where it is on, and the
  // held-out score one spread out on each side.
  function playerWidthHtml(w) {
    if (!w) return '';
    const sideTxt = (s) => (s === 'above' ? 'above' : 'below');
    const score = (k) => { const x = w[k]; return x && x.lines ? sideTxt(k) + ' (' + Number(x.lines).toLocaleString('en-US') + ' lines, Brier ' + escape(x.brier_without) + ' → ' + escape(x.brier_with) + (x.pass ? ', passed' : '') + ')' : ''; };
    const parts = ['above', 'below'].map(score).filter(Boolean).join('; ');
    return '<span class="sp-muted" data-sp-player-width>Player width: ' + (w.applied ? 'on for lines ' + escape(w.sides.map(sideTxt).join(' and ')) + ' the forecast, one spread out (' + num(w.players) + ' players)' : 'off; ' + escape(w.why || 'not checked yet')) + (parts ? '. One spread out: ' + parts : '') + '.</span>';
  }
  function realLinesHtml(r, b3) {
    if (!r || !r.n) return '';
    const B = r.brier || {};
    return '<span>At real PrizePicks lines: ' + Number(r.n).toLocaleString('en-US') + ' game' + (r.n === 1 ? '' : 's') + (r.enough ? '' : ' (counts toward passing at 300)') +
      '. Score: model <b>' + b3(B.model) + '</b>, last-10 hit rate ' + b3(B.last10_hit_rate) + ', coin flip ' + b3(B.even) + '.</span>' +
      (trailsCoinFlip(r) ? '<span class="sp-model-warn">Warning: no better than a coin flip at real lines so far. Lean on the books’ price for this stat.</span>' : '');
  }
  // The game inputs each stat may use (sports-model-4; lineup since
  // sports-model-5): on only where they beat leaving them out on later games.
  const FACTOR_NAME = { game_lines: 'Game spread and total', snap_trend: 'Snap share trend', lineup: 'Starting or off the bench (when the lineup is given)', team_efficiency: 'Team offensive and defensive efficiency', team_pace: 'Matchup pace' };
  function factorsHtml(f, b3) {
    if (!f) return '';
    return Object.keys(f).filter((k) => FACTOR_NAME[k]).map((k) => {
      const x = f[k];
      return '<span class="sp-muted">' + FACTOR_NAME[k] + ': ' + (x.applied ? 'on. It beat leaving it out on later games' + (x.brier_with != null && x.brier_without != null ? ' (' + x.brier_with.toFixed(4) + ' with, ' + x.brier_without.toFixed(4) + ' without)' : '')
        : 'off; ' + escape(String(x.why || 'not tested yet').replace(/; not used$/, ''))) + '.</span>';
    }).join('');
  }
  function modelCard(src) {
    const M = src.model;
    if (!M) return src.state === 'not_connected' ? '' : '<div class="sp-source sp-model"><h3>Model check</h3><p class="sp-muted">The forecasts have not been fitted yet; the next daily data run fits them.</p></div>';
    const b3 = (x) => (x == null ? '—' : x.toFixed(3));
    // One folded row per stat: the verdict and score in the summary, the
    // detail and calibration chart inside (a dozen stats per league).
    const rows = Object.keys(M.stats).map((st) => {
      const v = M.stats[st], B = v.brier || {};
      const best = [B.last10_hit_rate, B.plain_average].filter((x) => x != null);
      const score = v.test_n && B.model != null ? '<span class="sp-model-score">' + b3(B.model) + (best.length ? ' <span class="sp-muted">vs ' + b3(Math.min(...best)) + '</span>' : '') + '</span>' : '';
      return '<li><details class="sp-model-stat" data-sp-model-stat="' + escape(st) + '"><summary><span class="sp-model-name">' + escape(label(st)) + '</span><span class="sp-model-verdict">' + score + qualityBadge(v.status) + (trailsCoinFlip(v.real_lines) ? ' <span class="sp-model-warn" title="No better than a coin flip at real PrizePicks lines so far">trails a coin flip</span>' : '') + '</span></summary><div class="sp-model-body">' +
        (v.test_n ? '<span>' + Number(v.test_n).toLocaleString('en-US') + ' later games held out' + (v.split_date ? ' (from ' + escape(fmtDay(v.split_date)) + ' ' + escape(v.split_date.slice(0, 4)) + ')' : '') +
          '. Score (lower is better): model <b>' + b3(B.model) + '</b>, last-10 hit rate ' + b3(B.last10_hit_rate) + ', plain average ' + b3(B.plain_average) +
          '. Chances off by ' + (v.ece == null ? '—' : (v.ece * 100).toFixed(1) + ' points') + ' on average.</span>' : '<span class="sp-muted">' + escape(v.reason || 'Not enough past games to check yet.') + '</span>') +
        (v.status !== 'validated' && v.test_n && v.reason ? '<span class="sp-muted">Why experimental: ' + escape(v.reason) + '.</span>' : '') +
        (v.recalibration ? '<span class="sp-muted">Recalibration: ' + (v.recalibration.applied ? 'on (it beat the raw chances on held-out games)' : 'off; ' + escape(v.recalibration.why || 'raw chances kept')) + '.</span>' : '') +
        (v.early_season && v.early_season.n >= 30 && v.early_season.bias != null ? '<span class="sp-muted">First games of a season (' + Number(v.early_season.n).toLocaleString('en-US') + ' held out): forecasts ran ' + escape(Math.abs(v.early_season.bias)) + (v.early_season.bias > 0 ? ' high' : ' low') + ' on average.</span>' : '') +
        (v.teammates_out ? '<span class="sp-muted">Teammates out: ' + (v.teammates_out.applied ? 'on. The forecast rises when regulars are listed Out or Doubtful (it beat no adjustment on held-out games)' : 'off; ' + escape(v.teammates_out.why || 'no lift measured')) + '.</span>' : '') +
        factorsHtml(v.factors, b3) +
        playerWidthHtml(v.player_width) +
        realLinesHtml(v.real_lines, b3) +
        reliabilitySvg(v.reliability, label(st)) + '</div></details></li>';
    }).join('');
    const passed = Object.values(M.stats).filter((v) => v.status === 'validated').length, total = Object.keys(M.stats).length;
    const links = (M.links || []).filter((l) => l.test_pairs > 0 || l.status === 'validated');
    const linksPassed = links.filter((l) => l.status === 'validated').length;
    // Same-game links: a count up front, the list folded (NBA measures 200+).
    const linkRows = links.length ? '<details class="sp-model-links"><summary>Same-game links: ' + linksPassed + ' of ' + links.length + ' passed</summary><ul class="sp-model-list">' + links.map((l) => {
      const bc = l.both_cleared || {};
      return '<li><div class="sp-model-head"><b>' + escape(linkName(l.stats, l.relation)) + '</b>' + qualityBadge(l.status) + '</div><span>Link ' + signedLink(l.link) + '. ' +
        (l.test_pairs ? Number(l.test_pairs).toLocaleString('en-US') + ' later pairs: both cleared ' + pct(bc.observed) + ', link said ' + pct(bc.copula) + ', unrelated said ' + pct(bc.independent) + '.' : '') + '</span>' +
        (l.status !== 'validated' && l.reason ? '<span class="sp-muted">Why experimental: ' + escape(l.reason) + '.</span>' : '') + '</li>';
    }).join('') + '</ul></details>' : '';
    return '<div class="sp-source sp-model"><h3>Model check</h3><p class="sp-model-tally">' + passed + ' of ' + total + ' stats passed. Tap a stat for its check; the score is the model’s against the better simple baseline (lower is better).</p><ul class="sp-model-list">' + rows + '</ul>' + linkRows +
      '<p class="sp-note">Each stat is forecast from games before the day it was played, then scored on the later games it never saw. To pass it needs 300+ games, a better score than both simple baselines, and chances off by 3 points or less. The check uses the player’s last-10 average as a stand-in line; since November 11, 2026 every PrizePicks line the props scan sees is also stored, and once 300 held-out games have a real line the model must beat both baselines there too. Fitted on ' +
      escape((M.seasons || []).map((y) => (crossYear(lgOf(src)) ? y + '–' + String(y + 1).slice(2) : y)).join(', ') || 'stored seasons') + ' · ' + escape(M.model_version) + '.</p></div>';
  }

  function statList(stats) {
    return '<div class="sp-stats"><h3>Stats</h3>' + STAT_SETS.map(([g, name]) => {
      const list = stats.filter((st) => st.group === g);
      return list.length ? '<p class="sp-label">' + escape(name) + '</p><ul>' + list.map((st) =>
        '<li class="' + (st.model ? 'sp-on' : '') + '">' + escape(st.label) + (st.model ? ' <span>forecast</span>' : '') + '</li>').join('') + '</ul>' : '';
    }).join('') + '<p class="sp-note">Every stat has averages, charts, hit rates and the Pick Builder. The marked ones also get a model forecast; the rest are history only.</p></div>';
  }

  function emptyBox(title, text) {
    return '<div class="sp-empty"><b>' + escape(title) + '</b>' + (text ? '<p>' + text + '</p>' : '') + '</div>';
  }
  function errorBox(err, retry) {
    if (err && err.code === 'auth') return emptyBox('Your Owner session has ended.', '<a href="/welcome.html">Sign in again</a>');
    return emptyBox('This could not be loaded.', '<button type="button" class="sp-retry" data-sp-retry="' + escape(retry) + '">Try again</button>');
  }

  // ---- Games board -------------------------------------------------------
  function gameStatus(g, tz) {
    if (g.status === 'final') {
      const homeWon = g.home_score > g.away_score, awayWon = g.away_score > g.home_score;
      return '<span class="sp-final">Final' + (g.extra_time ? ' <abbr title="After extra time; bets settle on the 90-minute score">AET</abbr>' : '') + ' <b class="' + (awayWon ? 'sp-win' : '') + '">' + num(g.away_score) + '</b>–<b class="' + (homeWon ? 'sp-win' : '') + '">' + num(g.home_score) + '</b></span>';
    }
    if (g.status === 'postponed' || g.status === 'canceled') return '<span class="sp-muted">' + (g.status === 'postponed' ? 'Postponed' : 'Canceled') + '</span>';
    if (Date.parse(g.start_utc) <= Date.now()) return '<span class="sp-muted">Started · result after the next refresh</span>';
    const week = g.week != null ? (g.season_type === 'POST' ? 'Playoffs' : 'Week ' + escape(g.week)) : '';
    return '<span class="sp-muted">' + [week, boardLines(g.game_lines, g), teamWinHtml(g)].filter(Boolean).join(' · ') + '</span>';
  }
  // "SEA −6.5 · O/U 40.5" on an upcoming game's row.
  function boardLines(gl, g) {
    if (!gl || !isFinite(gl.total)) return '';
    const src = 'sportsbooks’ median';
    // MLB: the run line (who gives 1.5) and total; the expected margin comes
    // from the moneyline and is shown in the game's Team bets instead.
    if (gl.margin_from === 'moneyline') {
      const rl = isFinite(gl.run_line) && gl.run_line !== 0 ? team(gl.run_line > 0 ? (g || {}).home_team : (g || {}).away_team) + ' −' + escape(Math.abs(gl.run_line)) + ' · ' : '';
      return '<span class="sp-glines" title="' + escape((rl ? 'Run line and total' : 'Total') + ' (' + src + ')') + '">' + rl + 'O/U ' + escape(gl.total) + '</span>';
    }
    const m = Math.abs(gl.home_margin);
    return '<span class="sp-glines" title="Spread and total (' + escape(gl.source === 'nflverse' ? 'nflverse' : 'sportsbooks’ median') + ')">' + (gl.favorite ? team(gl.favorite) + ' −' + escape(m) : 'PK') + ' · O/U ' + escape(gl.total) + '</span>';
  }
  const nbaPct = (p) => p == null ? '—' : (p * 100).toFixed(1) + '%';
  // NFL picks chosen from the sportsbooks' prices (2026-11-30) and the record's
  // own verdict on them (lib/sports/prop-record.mjs propEdge).
  const bookPicks = (P) => !!P && String(P.rank_version || '').indexOf('nfl-market-') === 0;
  const edgeBar = (P) => P && P.edge && typeof P.edge.breakeven === 'number' ? P.edge.breakeven : 0.57735;
  function edgeHtml(E) {
    if (!E || !E.text) return '';
    const rest = String(E.text).replace(/^(No edge|Ahead so far, not proven|Edge shown): /, '');
    return '<p class="sp-edge" role="note" data-sp-edge="' + escape(E.state) + '"><b>' + escape(E.label) + (E.state === 'ahead' ? ', not proven' : '') + '.</b> ' + escape(rest.charAt(0).toUpperCase() + rest.slice(1)) + '</p>';
  }
  // The 2-pick power play at 3x needs 57.7% a pick (1/sqrt(3); the same bar
  // as RECORD_BREAKEVEN in lib/sports/prop-record.mjs). Shown beside the
  // books' lowest chance; it never changes which picks are issued.
  const PLAYABLE_RATE = 0.57735;
  const playableTag = (m) => !m || m.low == null ? '' : m.low >= PLAYABLE_RATE
    ? ' <span class="sp-be-tag is-ok" title="Even the lowest book has this at or above the 57.7% a 2-pick power play at 3x needs">clears 57.7%</span>'
    : ' <span class="sp-be-tag" title="The lowest book has this below the 57.7% a 2-pick power play at 3x needs (5- and 6-pick flex need about 54%)">below 57.7%</span>';
  function nbaComparisonHtml(p) {
    const M = p.market, R = p.role;
    if (!M) return '';
    const american = (n) => n > 0 ? '+' + n : String(n);
    const rows = (M.books || []).map((b) => { const q = b.lower_quote, opposite = b.upper_quote;
      return '<tr><td>' + escape(b.book) + '</td><td>' + num(q.threshold) + (opposite && opposite.threshold !== q.threshold ? '–' + num(opposite.threshold) : '') + '</td><td>' + escape(american(q.sides.over.price)) + ' / ' + escape(american(q.sides.under.price)) + '</td><td>' + (b.method === 'exact' ? '' : '≥') + nbaPct(b.low) + '</td><td>' + escape(fmtTime(q.observed_utc, zone())) + (q.sides.over.book_updated_at ? '<br>Book: ' + escape(fmtTime(q.sides.over.book_updated_at, zone())) : '') + '</td></tr>'; }).join('');
    return '<h4>Sportsbook comparison</h4><p class="sp-note">' + escape(M.reason || M.note) + '</p>' +
      (M.movement?.watch ? '<p class="sp-note"><b>Repricing watch:</b> ' + M.movement.later_operators + ' reference operators changed their price after this PrizePicks selection. ' + escape(M.movement.note) + '</p>' : '') +
      (rows ? '<div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Book</th><th>Ref. line</th><th>More / Less price</th><th>Fair ' + (p.side === 'over' ? 'More' : 'Less') + '</th><th>Received</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '') +
      (R?.projected_minutes != null ? '<h4>Minutes & role scenario</h4><p>' + num(R.projected_minutes) + ' minutes; historical range ' + num(R.minutes_range.low) + '–' + num(R.minutes_range.high) + '. Scenario ' + escape(label(p.stat).toLowerCase()) + ': ' + num(R.scenario_stat_mean) + '.</p><p class="sp-note">Usage ' + num(R.usage_pct) + '% · possessions proxy: team ' + num(R.possessions_proxy?.team) + ', opponent ' + num(R.possessions_proxy?.opponent) + '.</p><p class="sp-note">' + escape(R.note) + ' Starting lineup unconfirmed.</p>' +
        R.absence_splits.map((a) => '<p class="sp-note">' + escape(a.name) + ' out: ' + a.observed_without_games + ' measured DNP games; ' + num(a.without_minutes) + ' player minutes in that split.</p>').join('') : '');
  }
  function nbaPairHtml(G, P) {
    const L = league('nba'), d = L.nbaPairs[G.game_id] || (L.nbaPairs[G.game_id] = { value: '', seq: 0 });
    if (d.snapshot !== G.research_snapshot_id) { d.snapshot = G.research_snapshot_id; d.result = null; d.error = null; d.seq++; d.pending = false; }
    const S = d.result?.screen || G.pair, enabled = P.research_tracking?.state === 'ok' && G.research_snapshot_id && G.picks.length === 2 && Date.parse(G.research_expires_utc || G.expires_utc || P.expires_utc) > Date.now() && Date.parse(G.start_utc) > Date.now();
    const stateName = S?.state === 'positive_screen' ? 'Experimental screen passes' : S?.state === 'payout_needed' ? 'Research pair · payout needed' : 'Pass · no verified edge';
    return '<section class="sp-nba-pair" data-sp-pair-game="' + escape(G.game_id) + '"><h4>' + stateName + '</h4><p class="sp-note">' + escape(S?.reason || 'Not enough market evidence.') + '</p>' +
      (S?.low != null ? '<p>Pair estimate range: <b>' + nbaPct(S.low) + '–' + nbaPct(S.high) + '</b>. ' + (S.method === 'copula_sensitivity' ? 'Includes measured same-game links.' : 'Uses bounds without assuming independent outcomes.') + '</p>' : '') +
      '<p class="sp-note">Market estimates and role scenarios are experimental. Quote ranges are not confidence intervals. Enter the actual total payout shown for these two players; no payout is assumed.</p>' +
      '<label>Actual 2-pick total payout (×) <input type="number" min="1.01" max="100" step="0.01" inputmode="decimal" data-sp-nba-payout="' + escape(G.game_id) + '" placeholder="e.g. 3" value="' + escape(d.value) + '"></label>' +
      '<p><button type="button" class="sp-btn" data-sp-nba-evaluate="' + escape(G.game_id) + '"' + (!enabled || d.pending ? ' disabled' : '') + '>Evaluate pair</button> <button type="button" class="sp-btn" data-sp-nba-save="' + escape(G.game_id) + '"' + (!enabled || d.pending || G.paper_pair_saved || d.result?.saved ? ' disabled' : '') + '>Save paper pair</button></p>' +
      '<div data-sp-pair-result role="status">' + (d.error ? '<p>' + escape(d.error) + '</p>' : d.result ? '<p>Entered payout ' + num(S.payout_multiplier) + '×; break-even ' + nbaPct(S.breakeven_probability) + '. Estimated net return: ' + nbaPct(S.return_per_unit.low) + ' to ' + nbaPct(S.return_per_unit.high) + '.</p>' : '') +
      (G.paper_pair_saved || d.result?.saved ? '<p>Paper pair saved' + (G.paper_pair_payout != null ? ' at ' + num(G.paper_pair_payout) + '×' : '') + '. Its original players, line and entered payout stay fixed.</p>' : '') + '</div>' +
      (!enabled ? '<p class="sp-note">' + escape(P.research_tracking?.message || 'Complete evidence is not ready for pair evaluation.') + '</p>' : '<p><button type="button" class="sp-link" data-sp-nba-export="' + escape(G.game_id) + '" data-sp-nba-season="' + G.season + '">Download complete research</button></p>') + '</section>';
  }
  function evaluateNBAPair(page, gameId, save) {
    const L = league('nba'), G = L.props?.games.find((g) => g.game_id === gameId), d = L.nbaPairs[gameId];
    if (!G || !d || d.pending || Date.parse(G.research_expires_utc || G.expires_utc || L.props.expires_utc) <= Date.now()) return;
    const snapshot = G.research_snapshot_id, seq = ++d.seq; d.pending = true; d.error = null;
    const repaint = () => { if (state.page === page && L.view === 'games') paint(page, 'board', boardHtml('nba')); };
    repaint();
    api('nba-pair', null, { sport: 'nba', game_id: gameId, season: G.season, snapshot_id: snapshot, payout_multiplier: d.value === '' ? null : Number(d.value), save })
      .then((data) => { if (d.seq === seq && L.props?.games.find((g) => g.game_id === gameId)?.research_snapshot_id === snapshot) { d.result = data; if (data.saved) { G.paper_pair_saved = true; G.paper_pair_payout = data.entry?.payout_multiplier; L.record = null; } } },
        (err) => { if (d.seq === seq) d.error = err.detail || 'Pair evaluation could not be completed.'; })
      .then(() => { if (d.seq === seq) { d.pending = false; repaint(); } });
  }
  async function exportNBAResearch(page, gameId, season) {
    const L = league('nba');
    try {
      const blob = await api('nba-research', { sport: 'nba', id: gameId, season }, null, true);
      if (!options.owner()) return;
      const url = host.URL.createObjectURL(blob), a = doc.createElement('a'); a.href = url; a.download = 'nba-research-' + gameId + '.json.gz'; a.click(); host.setTimeout(() => host.URL.revokeObjectURL(url), 1000);
    } catch (err) { L.propsMsg = err.message; L.recordExportErr = err.message; if (state.page === page) paint(page, 'view', viewHtml('nba')); }
  }
  function propsHeader(lg) {
    const L = league(lg), P = L.props;
    const refresh = '<button type="button" class="sp-link" data-sp-props-refresh data-own-feedback' + (L.propsPending ? ' disabled aria-busy="true"' : '') + '>' + (L.propsPending ? 'Refreshing lines & injuries…' : 'Refresh lines & injuries') + '</button>' +
      (L.propsNote && !L.propsPending ? ' <span class="sp-note" role="status">' + escape(L.propsNote) + '</span>' : '');
    if (L.propsErr) return '<div class="sp-props-status">' + (P ? 'Refresh failed. Previous analysis is shown with its original deadlines. ' : 'The prop analysis could not be loaded. ') + refresh + '</div>';
    if (!P) return '<div class="sp-props-status">Checking PrizePicks lines and player availability… ' + refresh + '</div>';
    if (P.state === 'needs_refresh') return '<div class="sp-props-status" data-sp-needs-refresh><p>' + escape(P.message) + '</p>' + refresh + '</div>';
    const S = P.sources;
    const books = lg === 'nfl' && bookPicks(P);
    const selective = lg === 'nba' && !!S.lineups;
    const picker = selective ? '<div class="sp-actions" role="group" aria-label="NBA prop picker">' +
      [['all', 'All props'], ['opportunity', 'Rebounds & assists']].map(([id, title]) =>
        '<button type="button" class="sp-btn" data-sp-stat-picker="' + id + '" aria-pressed="' + (L.nbaStatPicker === id) + '">' + title + '</button>').join(' ') + '</div>' : '';
    return '<div class="sp-props-status"><b>' + (lg === 'nba' ? 'NBA prop picker' : books ? 'Best NFL prop per team, priced by the sportsbooks' : 'Best 2 player props per game') + '</b>' + (lg === 'nfl' ? edgeHtml(P.edge) : '') + '<p>' +
      (S.lines.state === 'ok' ? escape(S.lines.count + ' standard' + (lg === 'nba' ? ' + ' + (S.lines.goblin_count || 0) + ' 👺 Goblin' + (S.lines.demon_count != null ? ' + ' + S.lines.demon_count + ' 😈 Demon' : '') : '') + ' selections checked · lines read ' + fmtClock(S.lines.fetched_utc || P.generated_utc, zone())) : escape(S.lines.message || 'Line feed unavailable.')) + '</p>' +
      (lg === 'nba' ? refresh + savedNoteHtml(lg, P) + (P.note ? '<p class="sp-note">' + escape(P.note) + '</p>' : '') +
        '<details class="nb-method"><summary>Sources &amp; method</summary>' : '') +
      '<p><a href="https://prop-line.com/odds-api/book/prizepicks" target="_blank" rel="noopener noreferrer">PrizePicks via PropLine</a>' + (S.injuries.none ? ' · no free injury report for this league, so availability is not checked' : ' · <a href="https://www.espn.com/' + lg + '/injuries" target="_blank" rel="noopener noreferrer">ESPN injuries</a>' +
      (S.injuries.observed_utc ? ' · report ' + escape(fmtTime(S.injuries.observed_utc, zone())) : ' · injury report unavailable')) + '</p>' +
      (lg === 'nba' ? '<p class="sp-note">' + escape(S.reference?.state === 'ok' ? S.reference.count + ' fresh two-way reference quotes checked. At least three operators are needed per prop.' : S.reference?.message || 'Sportsbook comparisons unavailable; research only.') + '</p>' : refresh + savedNoteHtml(lg, P) + (P.note ? '<p class="sp-note">' + escape(P.note) + '</p>' : '')) +
      (books ? '<p class="sp-note">' + escape(S.reference?.state === 'ok' ? S.reference.count + ' fresh sportsbook quotes checked. A pick needs its line priced by at least three books.' : S.reference?.message || 'Sportsbook prices are unavailable; NFL picks wait for them.') + '</p>' : '') +
      (selective ? '<p class="sp-note">' + (S.lineups.state === 'ok' ? S.lineups.teams + ' confirmed team lineups' : 'Confirmed lineup feed unavailable') + ' · tracking history from ' + (S.tracking?.games || 0) + ' games.</p>' : '') +
      '<p class="sp-note">' + (selective ? 'The picker can pass when lineup, role or market evidence is insufficient. ' : lg === 'nba' ? 'NBA candidates compare PrizePicks with sportsbook prices and current role context. The estimates are experimental. ' : books ? 'Each team\u2019s pick is the PrizePicks line whose lowest no-vig chance across at least three sportsbooks is highest. Recent form, the model and the matchup are shown under Why this pick but do not choose it; on real PrizePicks lines the NFL model scored worse than a coin flip. ' : 'Ranks combine recent form, workload, opponent defense, splits, rest and availability. A rank score is not a win chance. ') + (lg === 'nba' ? 'The daily pair compares players across games, with two different teams. Per-game alternatives are below. Looks for a newer board every 2 minutes while visible; Refresh lines & injuries reads the feeds now.' : 'Each pair needs one player from each team; uncovered slots stay open. Looks for a newer board every 2 minutes while this page is visible; Refresh lines & injuries reads the feeds now.') + '</p>' +
      (lg === 'nba' && P.tracking?.state !== 'ok' ? '</details>' : '') +
      '<p class="sp-note">' + escape(P.tracking?.state === 'ok' ? 'Track record saves the first pair per game. Live rankings can change; the recorded lines and reasoning stay fixed.' : P.tracking?.message || 'Recording status unavailable.') + ' <button type="button" class="sp-link" data-sp-view="record">View prop track record</button></p>' +
      (lg === 'nba' && P.tracking?.state === 'ok' ? '</details>' : '') +
      picker + (L.propsMsg ? '<p role="status" data-sp-props-msg>' + escape(L.propsMsg) + ' <button type="button" class="sp-link" data-sp-goto="' + BUILDER + '">Open Pick Builder</button></p>' : '') + '</div>';
  }
  // The saved board (lib/sports/saved-board.mjs): when and by what it was
  // built. Only Refresh reads the feeds again.
  function savedAgo(P) { return Math.max(0, Math.round((Date.now() - Date.parse(P.saved.saved_utc)) / 60000)); }
  function savedNoteHtml(lg, P) {
    if (!P.saved) return '';
    const ago = lnAgo(savedAgo(P));
    return '<p class="sp-note" data-sp-saved>Board from ' + (P.saved.by === 'page' ? 'the last refresh' : 'the props scan') + ' at ' + escape(fmtClock(P.saved.saved_utc, zone())) + ' (' + ago + '). Refresh lines & injuries reads the feeds now' +
      (P.saved.old ? '. Lines, injuries and lineups may have changed since, so adding a pick waits for a refresh.' : lg === 'nba' && P.saved.picks_expired ? '; NBA prices on these picks are older than five minutes, so adding one waits for a refresh.' : '.') + '</p>';
  }
  function nbaSlateRow(day, id) {
    const S = league('nba').props?.slates?.find((s) => s.day === day);
    return id ? S?.pairs?.find((r) => r.pair_id === id) : S;
  }
  function nbaSlateExpired(R) {
    return !R || Date.parse(R.expires_utc) <= Date.now() || R.picks.some((p) => {
      const g = league('nba').board?.games.find((g) => g.game_id === p.game_id);
      return !g || g.status !== 'scheduled' || g.time_tbd || Math.min(Date.parse(g.start_utc), Date.parse(p.start_utc)) <= Date.now();
    });
  }
  function nbaPayoutState(id) { const L = league('nba'); return L.slateChecks[id] || (L.slateChecks[id] = {}); }
  function nbaSlateDraft(day) { const L = league('nba'); return L.slateDrafts[day] || (L.slateDrafts[day] = { ids: ['', ''], search: ['', ''], value: '' }); }
  function nbaOfferLabel(p) { return p.player_name + ' · ' + (p.side === 'over' ? 'More' : 'Less') + ' ' + num(p.threshold) + ' ' + label(p.stat) + ' · ' + (OFFER_TEXT[p.offer_type] ? (LINE_ICON[p.offer_type] ? LINE_ICON[p.offer_type] + ' ' : '') + OFFER_TEXT[p.offer_type] : 'Standard') + ' · ' + team(p.team) + ' vs ' + team(p.opponent); }
  function nbaSlateOptions(day, i) {
    const S = nbaSlateRow(day), d = nbaSlateDraft(day), query = d.search[i].toLowerCase();
    const offers = S?.offers || [], selected = offers.find((p) => p.offer_id === d.ids[i]);
    const matches = offers.filter((p) => nbaOfferLabel(p).toLowerCase().includes(query)).slice(0, 60);
    if (selected && !matches.includes(selected)) matches.unshift(selected);
    return '<option value="">Choose a line</option>' + matches.map((p) => '<option value="' + p.offer_id + '"' + (p.offer_id === d.ids[i] ? ' selected' : '') + '>' + escape(nbaOfferLabel(p)) + '</option>').join('');
  }
  function nbaSlateEV(R) {
    const d = nbaPayoutState(R.pair_id), P = R.pair, changed = d.value != null && Number(d.value) !== R.payout?.multiplier;
    if (changed) return 'Payout edited. Check it to recalculate expected value.';
    if (!R.payout || Date.parse(R.payout.expires_utc) <= Date.now()) return 'Payout needed — enter the total return shown for these exact two picks.';
    if (nbaSlateExpired(R)) return 'Inputs expired. Previous estimate shown; refresh before using this pair.';
    const E = P.return_per_unit;
    return 'Expected net per $1: ' + signedMoney(E.low) + ' to ' + signedMoney(E.high) + (E.central != null ? ' · central ' + signedMoney(E.central) : '') + '. Break-even ' + nbaPct(P.breakeven_probability) + '. ' +
      (P.state === 'positive_screen' ? 'Passes the experimental value check.' : P.reason);
  }
  function nbaSlatePayoutHtml(day, R) {
    if (!R.pair_id) return '';
    const d = nbaPayoutState(R.pair_id), value = d.value ?? R.payout?.multiplier ?? '';
    return '<div data-sp-slate-check="' + R.pair_id + '"><label>Actual 2-pick Power payout (× total return) <input type="number" min="1.01" max="100" step="0.01" inputmode="decimal" data-sp-slate-payout="' + R.pair_id + '" value="' + escape(value) + '" placeholder="Payout ×"></label> ' +
      '<button type="button" class="sp-btn" data-sp-slate-check-payout="' + R.pair_id + '" data-sp-slate-day="' + day + '"' + (nbaSlateExpired(R) || d.pending ? ' disabled' : '') + '>' + (d.pending ? 'Checking…' : 'Check payout & rank') + '</button>' +
      '<p class="sp-note" data-sp-slate-ev role="status">' + escape(d.error || nbaSlateEV(R)) + '</p></div>';
  }
  function addNBAPlays(picks, payouts, expires) {
    const d = draft(), games = league('nba').board?.games || [];
    if (payouts && d.legs.length) return 'Your draft already has picks. Save or clear it before opening this Flex entry.';
    if (d.legs.length + picks.length > MAX_PICKS) return 'The entry already has six picks.';
    if (picks.some(p => d.legs.some(l => l.sport === 'nba' && l.game_id === p.game_id && l.player_id === p.player_id && l.stat === p.stat)))
      return 'That player and stat are already in Pick Builder.';
    const legs = picks.map(p => {
      const g = games.find(game => game.game_id === p.game_id);
      return { sport:'nba', player_id:p.player_id, player_name:p.player_name, team:p.team, game_id:g.game_id,
        matchup:g.away_team + '@' + g.home_team, game_start_utc:g.start_utc, stat:p.stat, side:p.side,
        threshold:p.threshold, offer_type:'standard', probability:p.low, probability_source:'book' };
    });
    if (!d.legs.length) { d.operator = 'prizepicks'; d.format = payouts ? 'flex' : 'power'; delete d.promo; }
    d.legs.push(...legs);
    d.payouts = payouts || {};
    delete d.payout_quote;
    if (payouts) d.payout_quote = { signature:payoutSignature(d), expires_utc:new Date(expires).toISOString() };
    pb.evaluation = null;
    saveDraft();
    if (payouts) options.go(BUILDER);
  }
  function nbaSlateHtml(day) {
    const S = nbaSlateRow(day), focused = day.startsWith('opportunity_');
    if (!S) return '';
    const stale = nbaSlateExpired(S), P = S.pair, D = nbaSlateDraft(day);
    const primary = S.pairs?.find((r) => r.pair_id === S.pair_id) || S;
    const others = (S.pairs || []).filter((r) => r.pair_id !== S.pair_id);
    const best = S.selection_mode === 'expected_value' && !stale;
    return '<section class="sp-nba-pair sp-slate" data-sp-slate="' + day + '"><h4>' + (focused ? 'Rebounds &amp; assists picker' + (best ? ' · best checked value' : '') :
      best ? 'Best value among checked pairs' : 'Best two-player pair across the slate') + '</h4>' +
      (focused ? '<p class="sp-note">Uses rebound chances and potential assists, conversion rates, and confirmed playing roles. The tracking model and sportsbook comparison must favor the same side.</p>' : '') +
      '<p class="sp-note">' + S.eligible_count + ' eligible lines · ' + (S.payout_checked_count || 0) + (S.payout_checked_count === 1 ? ' pair has a current app payout' : ' pairs have current app payouts') + '</p>' +
      (S.picks.length === 2 ? S.picks.map((p) => '<article class="sp-slate-prop"><p><b>' + (p.player_id ? playerLink('nba', p, p) : escape(p.player_name)) + ' · ' + (p.side === 'over' ? 'More' : 'Less') + ' than ' + num(p.threshold) + ' ' + escape(label(p.stat).toLowerCase()) + '</b> ' + (OFFER_TEXT[p.offer_type] ? lineBadge(p.offer_type) : '<span class="sp-muted">Standard</span>') + '<br>' + team(p.team) + ' vs ' + team(p.opponent) + ' · ' + escape(fmtTime(p.game_start_utc || p.start_utc, zone())) + ' · market ≥' + nbaPct(p.market.low) + playableTag(p.market) + '</p>' + aiNoteHtml(p.ai_note) + '<details><summary>Why this pick</summary>' + nbaComparisonHtml(p) + '<dl>' + p.evidence.map((e) => '<dt>' + escape(e.label) + '</dt><dd>' + escape(e.text) + '</dd>').join('') + '</dl></details></article>').join('') +
        '<p>Chance both hit: <b>' + nbaPct(P.low) + '–' + nbaPct(P.high) + '</b>' + (P.probability != null ? ' · central ' + nbaPct(P.probability) : '') + '. ' + (P.method === 'independent_games' ? 'Different games; assumes independent outcomes.' : P.method === 'copula_sensitivity' ? 'Same game; includes measured links.' : 'Same game; uses bounds without assuming independence.') + '</p>' +
        '<p class="sp-note">' + escape(P.state === 'pass' ? 'Research only: ' + P.reason : S.payout ? 'Uses your confirmed ' + S.payout.multiplier + '× total payout.' : 'Check the exact payout before using this pair.') + ' Estimates are experimental, not a proven win rate.</p>' +
        (stale ? '<p role="status">' + (league('nba').props?.saved ? 'These prices have run out. Press Refresh lines & injuries before adding this pair.' : 'Updating lines & injuries. Previous pair shown; wait for fresh inputs before adding.') + '</p>' : '') + nbaSlatePayoutHtml(day, primary) +
        '<button type="button" class="sp-btn" data-sp-slate-add="' + day + '"' + (stale ? ' disabled' : '') + '>Add both to Pick Builder</button><p class="sp-note">Only an empty entry can carry over a checked payout. Save in Pick Builder to track this pair separately.</p>' :
        '<p role="status">Pass. ' + (focused ? 'Fewer than two players from different teams cleared the lineup, market and tracking checks.' : 'Fewer than two players from different teams cleared the lineup and market checks.') + '</p>') +
      (others.length ? '<details><summary>Compare more pairs (' + others.length + ')</summary>' + others.map((R) => '<section class="sp-nba-pair" data-sp-slate-alternative="' + R.pair_id + '"><p>' + R.picks.map((p) => '<b>' + escape(nbaOfferLabel(p)) + '</b>').join('<br>') + '</p><p>Both hit: ' + nbaPct(R.pair.low) + '–' + nbaPct(R.pair.high) + (R.pair.probability != null ? ' · central ' + nbaPct(R.pair.probability) : '') + '</p>' + nbaSlatePayoutHtml(day, R) + '<button type="button" class="sp-btn" data-sp-slate-add="' + day + '" data-sp-slate-pair-id="' + R.pair_id + '"' + (nbaSlateExpired(R) ? ' disabled' : '') + '>Add both to Pick Builder</button></section>').join('') + '</details>' : '') +
      (S.offers?.length ? '<details><summary>Compare your own two-player pair</summary><p class="sp-note">Search all supported offers for this day. Enter the exact two-pick Power payout shown by PrizePicks.</p>' + [0, 1].map((i) => '<label>Player ' + (i + 1) + '<input type="search" data-sp-slate-search="' + day + '-' + i + '" placeholder="Search player, stat or Goblin" value="' + escape(D.search[i]) + '"><select data-sp-slate-offer="' + day + '-' + i + '">' + nbaSlateOptions(day, i) + '</select></label>').join('') + '<label>Actual total payout (×) <input type="number" min="1.01" max="100" step="0.01" data-sp-slate-custom-payout="' + day + '" value="' + escape(D.value) + '"></label><button type="button" class="sp-btn" data-sp-slate-custom-check="' + day + '"' + (D.pending ? ' disabled' : '') + '>Check payout & compare</button><p role="status">' + escape(D.error || '') + '</p></details>' : '') +
      '<details><summary>Payout rules</summary><p class="sp-note">Use the total PrizePicks payout for this exact pair. Goblin payouts vary. Estimates count both picks winning and exclude refunds. A new quote is required after five minutes, at tipoff or if either selection changes.</p></details></section>';
  }
  function checkNBASlatePayout(page, day, id) {
    const R = nbaSlateRow(day, id), D = id ? nbaPayoutState(id) : nbaSlateDraft(day);
    if (D.pending) return;
    const ids = id ? R?.offer_ids : D.ids, raw = D.value ?? R?.payout?.multiplier;
    if (!ids || ids.length !== 2 || ids.some((v) => !v) || ids[0] === ids[1] || !(Number(raw) > 1 && Number(raw) <= 100)) {
      D.error = 'Choose two players and enter the actual total payout, greater than 1× and at most 100×.'; paint(page, 'board', boardHtml('nba')); return;
    }
    D.pending = true; D.error = null;
    paint(page, 'board', boardHtml('nba'));
    api('nba-slate-payout', null, { sport: 'nba', tz: zone(), offer_ids: ids, payout_multiplier: Number(raw) }).then((reply) => {
      D.pending = false;
      const L = league('nba');
      L.propsMsg = 'Payout confirmed for this exact pair.';
      if (reply.board) {
        const seq = ++L.propsSeq;
        host.clearTimeout(L.propsTimer);
        L.props = reply.board; L.propsErr = null;
        finishProps(page, 'nba', L, seq, false);
      } else { // during a rolling deployment with the previous server
        if (L.props) L.props.poll_after_utc = null;
        loadProps(page, 'nba', false);
      }
    }, (err) => { D.pending = false; D.error = err.detail || err.message || 'Payout could not be checked.'; if (state.page === page) paint(page, 'board', boardHtml('nba')); });
  }
  function propsForGame(lg, g) {
    const L = league(lg), P = L.props;
    if (g.status !== 'scheduled' || Date.parse(g.start_utc) <= Date.now()) return '';
    if (L.propsErr && !P) return '<p class="sp-prop-empty">Prop analysis unavailable.</p>';
    if (!P) return '<p class="sp-prop-empty">Checking props…</p>';
    if (P.state === 'needs_refresh') return '';
    if (lg !== 'nba' && Date.parse(P.expires_utc) <= Date.now()) return '<p class="sp-prop-empty">This analysis expired. Refresh lines and injuries.</p>';
    const game = P.games.find((v) => v.game_id === g.game_id);
    if (!game) return '<p class="sp-prop-empty">No analysis for this game yet.</p>';
    const focused = lg === 'nba' && L.nbaStatPicker === 'opportunity';
    const G = focused ? { availability: game.availability, ...(game.opportunity || { picks: [], message: game.message }) } : game;
    const stale = Date.parse(G.expires_utc || P.expires_utc) <= Date.now();
    const books = lg === 'nfl' && bookPicks(P);
    const picks = (G.picks || []).map((p, i) => '<article class="sp-prop"><div class="sp-prop-title"><span class="sp-prop-number">' + (i + 1) + '</span><div>' + playerLink(lg, p, p) +
      '<strong>' + (p.side === 'over' ? 'More' : 'Less') + ' than ' + num(p.threshold) + ' ' + escape(label(p.stat).toLowerCase()) + '</strong></div><span class="sp-prop-score">' + ((lg === 'nba' || books) && p.market?.low != null ? (books ? 'Books ≥' : 'Market ≥') + nbaPct(p.market.low) + (lg === 'nba' ? playableTag(p.market) : '') : 'Rank ' + num(p.rank_score) + '/100') + '<small>' + (lg === 'nba' ? (p.market?.book_count || 0) + ' books · estimate' : books ? (p.market?.book_count || 0) + ' books · ' + (p.market?.low >= edgeBar(P) ? 'at or above' : 'under') + ' ' + nbaPct(edgeBar(P)) + ' break-even' : p.basis === 'model_and_history' ? 'Model + history' : 'History only') + '</small>' + (lg === 'nfl' && P.edge && P.edge.state !== 'edge' ? '<span class="sp-badge sp-badge-review" title="' + escape(P.edge.text) + '">' + (P.edge.state === 'ahead' ? 'Not proven' : 'No edge') + '</span>' : '') + '</span></div>' +
      '<p class="sp-note">' + team(p.team) + ' vs ' + team(p.opponent) + ' · cleared ' + hitText(p.last10) + ' last 10' + tiesText(p.last10.pushes) + ' · line checked ' + escape(fmtTime(p.observed_utc, zone())) + (p.swing ? ' ' + swingBadge(p.swing, 'with this team') : '') + '</p>' + sleeperTagHtml(p) + outlierTagHtml(p) +
      aiNoteHtml(p.ai_note) + '<details><summary>Why this pick</summary>' + (lg === 'nba' || books ? nbaComparisonHtml(p) : '') + '<dl>' + p.evidence.map((e) => '<dt>' + escape(e.label) + '</dt><dd>' + escape(e.text) + '</dd>').join('') + '</dl><p class="sp-note">History through ' + escape(p.latest_game_date) + '. ' + (books ? 'The books\u2019 price chose this pick; the model and history are context. ' : '') + (p.model ? 'Model through ' + escape(p.model.as_of_date) + '.' : 'This stat has no current fitted forecast; the rank uses historical evidence.') + '</p></details>' +
      '<button type="button" class="sp-btn" data-sp-prop-add="' + escape(g.game_id) + '" data-sp-prop-index="' + i + '"' + (stale ? ' disabled' : '') + '>Add to Pick Builder</button></article>').join('');
    const availability = (G.availability || []).length ? '<details class="sp-prop-injuries"><summary>Players in / out & injury reports (' + G.availability.length + ')</summary><ul>' + G.availability.map((p) => '<li><b>' + escape(p.name) + '</b> · ' + team(p.team) + ' · ' + escape(p.status) + '<p>' + escape(p.detail) + (p.report_utc ? ' (' + escape(fmtWhen(p.report_utc, zone())) + ')' : '') + '</p></li>').join('') + '</ul></details>' : '';
    return '<div class="sp-props">' + (stale ? '<p class="sp-prop-empty">' + (P.saved ? 'Prices checked at ' + escape(fmtClock(P.saved.saved_utc, zone())) + '. Refresh lines & injuries to check them again; adding or evaluating waits for that.' : 'Updating lines & injuries. Previous analysis shown; adding or evaluating waits for fresh inputs.') + '</p>' : '') + (game.weather ? '<p class="sp-note sp-wx-board">Weather: ' + wxTagHtml(game.weather) + ' Open the game for the forecast and how both teams and their players did in games like it.</p>' : '') + picks + (lg === 'nba' && plays ? plays.more(g,G.picks || []) : '') + (lg === 'nba' && !focused ? nbaPairHtml(G, P) : '') + (G.message ? '<p class="sp-prop-empty">' + escape(G.message) + '</p>' : '') + availability +
      (picks ? '<p class="sp-note">Individual picks. Same-game outcomes are linked; use Pick Builder to evaluate an entry with its actual payout.</p>' : '') + '</div>';
  }
  function gameRow(g, tz, selected, lg) {
    return '<li><button type="button" class="sp-game' + (selected ? ' is-on' : '') + '" data-sp-game="' + escape(g.game_id) + '" aria-pressed="' + (selected ? 'true' : 'false') + '">' +
      '<span class="sp-time">' + (g.time_tbd ? 'Time TBD' : escape(fmtTime(g.start_utc, tz))) + '</span>' +
      '<span class="sp-match">' + (g.league ? '<span class="sp-comp" title="' + escape(compName(g.league)) + '">' + escape(compShort(g.league)) + '</span> ' : '') + (lg === 'nba' && nbaView ? nbaView.logo(g.away_team) : '') + team(g.away_team) + ' <i>at</i> ' + (lg === 'nba' && nbaView ? nbaView.logo(g.home_team) : '') + team(g.home_team) + '</span>' +
      '<span class="sp-gstat">' + gameStatus(g, tz) + '</span></button>' + propsForGame(lg, g) + '</li>';
  }
  const matchesBoardTeam = (g, teams) => !teams || teams.some(t => t === fold(g.away_team) || t === fold(g.home_team));
  function boardHtml(lg) {
    const L = league(lg), tz = zone();
    if (L.boardErr) return errorBox(L.boardErr, 'board');
    if (!L.board) return '<p class="sp-loading">Loading games…</p>';
    const games = L.board.games || [];
    if (!games.length) {
      const next = L.board.next_game;
      return emptyBox('No ' + leagueName(lg) + ' games today or tomorrow.', next ? 'Next game: ' + team(next.away_team) + ' at ' + team(next.home_team) + ', ' + escape(fmtWhen(next.start_utc, tz)) + '.' : 'No later games are stored yet.');
    }
    const groups = [['today', 'Today'], ['tomorrow', 'Tomorrow']];
    const tf = boardTeams(lg, L.query), keep = g => matchesBoardTeam(g, tf);
    const filterNote = tf ? '<p class="sp-note">Showing games with ' + tf.map((t) => team(t)).join(', ') + '. <button type="button" class="sp-link" data-sp-search-clear>Show every game</button></p>' : '';
    const ranked = lg === 'nba' && nbaView ? '<div data-sp-part="ranked-players">' + nbaView.board(games.filter(keep), etDateOf(Date.now())) + '</div>' : '';
    return ranked + propsHeader(lg) + filterNote + groups.map(([day, name]) => {
      const list = games.filter((g) => g.day === day && keep(g));
      return '<div class="sp-day-group"><h4>' + name + ' <span>' + escape(fmtDay(L.board.window[day])) + '</span></h4>' +
        (lg === 'nba' && list.length ? ((!tf && plays?.flex(day)) || '') + nbaSlateHtml(L.nbaStatPicker === 'opportunity' ? 'opportunity_' + day : day) : '') + (list.length ? '<ul class="sp-games">' + list.map((g) => gameRow(g, tz, g.game_id === L.gameId, lg)).join('') + '</ul>' : '<p class="sp-muted sp-none">No games.</p>') + '</div>';
    }).join('');
  }

  // ---- One game ----------------------------------------------------------
  function gamePanelHtml(lg) {
    const L = league(lg);
    if (!L.gameId) return '';
    if (L.gameErr) return errorBox(L.gameErr, 'game');
    if (!L.game) return '<p class="sp-loading">Loading players…</p>';
    const g = L.game.game;
    const all = (L.game.stats || []).concat(L.game.context_stats || []);
    const pick = all.indexOf(L.gameStat) >= 0 ? L.gameStat : '';
    const teams = [g.away_team, g.home_team].map((t) => {
      const info = L.game.teams[t] || { players: [] };
      const opp = t === g.home_team ? g.away_team : g.home_team;
      // Every NBA player's main stat is points: name it once in the team
      // heading instead of a column, so the table fits beside the board.
      const mains = info.players.map((p) => p.main_stat).filter((st, i, a) => a.indexOf(st) === i);
      const one = !pick && mains.length === 1 ? mains[0] : '';
      const statCol = !pick && !one;
      const rows = info.players.map((p) => {
        const st = pick || p.main_stat, s = p.summaries[st] || {}, vs = p.vs_opp;
        const vsCell = vs && vs.values && vs.values[st] != null
          ? '<td class="sp-n" title="' + escape(label(st) + ' against ' + String(opp).toUpperCase() + ', ' + vs.games + ' game' + (vs.games === 1 ? '' : 's') + ' this season and last') + '">' + num(vs.values[st]) + ' <small class="sp-muted">' + vs.games + 'g</small></td>'
          : '<td class="sp-n sp-muted">—</td>';
        return '<tr><td class="sp-pl">' + playerLink(lg, p) + (p.new_team ? ' <span class="sp-muted">new to the team</span>' : p.out_last_game ? ' <span class="sp-out">out last game</span>' : '') + '</td><td>' + escape(p.position || '') + '</td>' +
          (statCol ? '<td>' + escape(SHORT[st] || st) + '</td>' : '') + '<td class="sp-spark-cell">' + sparkSvg((p.recent || {})[st], p.name + ' · ' + label(st), st, (p.recent_games || []).filter((g) => isNum(g.stats[st]))) + '</td>' +
          '<td class="sp-n">' + num(s.last5) + '</td><td class="sp-n">' + num(s.last10) + '</td><td class="sp-n">' + num(s.average) + '</td>' + vsCell + '<td class="sp-n">' + num(s.high) + '</td><td class="sp-n">' + num(s.games) + '</td></tr>';
      }).join('');
      return '<div class="sp-team"><h5>' + team(t) + (t === g.home_team ? ' <span>home</span>' : '') + (one && rows ? ' <span>· ' + escape(label(one).toLowerCase()) + '</span>' : '') + '</h5>' +
        (rows ? '<div class="sp-table-wrap"><table class="sp-table sp-game-table" data-ts-key="sp-game-' + escape(lg) + '"><thead><tr><th>Player</th><th>Pos</th>' + (statCol ? '<th>Stat</th>' : '') + '<th data-nosort>Last 10 games</th><th class="sp-n">Last 5</th><th class="sp-n">Last 10</th><th class="sp-n">Season</th><th class="sp-n" title="Average against ' + team(opp) + ' this season and last, with games played">vs ' + team(opp) + '</th><th class="sp-n">High</th><th class="sp-n" title="Games played this season before this game">GP</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
          : '<p class="sp-muted">No player games stored for this team this season.</p>') + '</div>';
    }).join('');
    const sections = {
      players: '<div class="sp-teams">' + teams + '</div><p class="sp-note">Season averages before this matchup. Bars show up to ten games, oldest first. Green is above the displayed average and red is below. Hover over or tap a bar for its game and recorded line.</p>',
      matchup: matchupHtml(lg, pick) + sleeperGameHtml(lg) + weatherGameHtml(lg),
      markets: teamBetsHtml(lg) + '<div data-sp-part="game-lines">' + gameLinesHtml(lg) + '</div><div data-sp-part="game-books">' + gameBooksHtml(lg) + '</div>',
    };
    return '<div class="sp-panel" data-sp-panel="game"><div class="sp-panel-head"><h4>' + team(g.away_team) + ' at ' + team(g.home_team) + '</h4>' +
      '<button type="button" class="sp-close" data-sp-close="game" aria-label="Close game">×</button></div>' +
      '<div class="sp-ctl">' + selectHtml('data-sp-game-section', 'Show', GAME_SECTIONS, L.gameSection) +
      statSelectHtml('data-sp-game-stat', 'Stat', all, pick, [['', 'Each player’s main stat']]) + '</div>' +
      Object.entries(sections).map(([key, html]) => '<section data-sp-game-group="' + key + '"' +
        (L.gameSection === 'all' || L.gameSection === key ? '' : ' hidden') + '>' + html +
        '<p class="sp-muted sp-sec-empty">Nothing to show for this game yet.</p></section>').join('') + '</div>';
  }

  // ---- Matchup: the two teams side by side ----------------------------------
  const ord = (n) => { const k = n % 100, e = k >= 11 && k <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'; return n + e; };
  // Default stats when the game panel shows each player's main stat.
  // (NBA points are already in the rows from final scores.)
  const MATCHUP_STATS = { nba: ['rebounds', 'assists', 'threes'], nfl: ['passing_yards', 'rushing_yards', 'receiving_yards'], mlb: ['hits', 'total_bases', 'pitcher_strikeouts'], soccer: ['shots', 'shots_on_target', 'saves'] };
  // What a team scores: points, runs or goals.
  const SCORE_WORD = { mlb: 'Runs', soccer: 'Goals' };
  const scoreWord = (lg) => SCORE_WORD[lg] || 'Points';
  const GROUP_STAT = { QB: 'passing_yards', RB: 'rushing_yards', WR: 'receiving_yards', TE: 'receiving_yards' };
  const SOCCER_GROUP_STAT = { G: 'saves', D: 'shots', M: 'shots', F: 'shots' };
  function matchupHtml(lg, pick) {
    const M = L_matchup(lg), g = league(lg).game.game;
    if (!M) return '';
    const pair = [g.away_team, g.home_team], N = M.teams_ranked || 0;
    const rk = (r, what) => (r == null || !N ? '' : ' <small class="sp-rank" title="' + escape(what + ': ' + ord(r) + ' of ' + N + ' teams') + '">' + ord(r) + '</small>');
    const tag = (r) => (r == null || N < 6 ? '' : r <= Math.ceil(N / 5) ? ' <span class="sp-tag sp-tag-tough">tough</span>' : r > N - Math.ceil(N / 5) ? ' <span class="sp-tag sp-tag-soft">soft</span>' : '');
    const T = (t) => M.teams[t] || null;
    const cell = (t, fn) => '<td class="sp-n">' + (T(t) ? fn(T(t), t) : '<span class="sp-muted">—</span>') + '</td>';
    const signed = (v) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '±') + escape(Math.abs(v).toFixed(1)));
    const nw = (v) => '<span class="sp-nw">' + escape(v) + '</span>';
    const rec = (x) => nw(x.wins + '-' + x.losses + (x.ties ? '-' + x.ties : ''));
    const stats = pick ? [pick].filter((st) => st !== 'minutes') : MATCHUP_STATS[lg] || [];
    const S = (t) => M.stats[t] || {};
    const rows = [
      ['Record', (x) => rec(x) + rk(x.rank.win_pct, 'Win share')],
      // Records break only at the dot on a narrow screen, never inside "2-1".
      ['Home · away', (x) => nw(x.home) + ' · ' + nw(x.away)],
      ['Last 10 · streak', (x) => nw(x.last10) + ' · ' + nw(x.streak || '—')],
      [scoreWord(lg) + ' per game', (x) => escape(f1(x.points_for)) + rk(x.rank.points_for, scoreWord(lg) + ' scored per game (1st = most)')],
      ['Allowed per game', (x) => escape(f1(x.points_against)) + rk(x.rank.points_against, scoreWord(lg) + ' allowed per game (1st = fewest)')],
      [lg === 'mlb' ? 'Run difference' : lg === 'soccer' ? 'Goal difference' : 'Point difference', (x) => '<span class="' + (x.diff > 0 ? 'sp-pos' : x.diff < 0 ? 'sp-neg' : '') + '">' + signed(x.diff) + '</span>' + rk(x.rank.diff, 'Point difference per game')],
    ].map(([name, fn]) => '<tr><th scope="row">' + escape(name) + '</th>' + pair.map((t) => cell(t, fn)).join('') + '</tr>').join('') +
      stats.map((st) => '<tr><th scope="row">' + escape(label(st)) + (st === 'points' ? ' per game (box scores)' : ' per game') + '</th>' + pair.map((t) => cell(t, () => escape(f1(S(t).for && S(t).for[st])) + rk(S(t).for_rank && S(t).for_rank[st], label(st) + ' per game (1st = most)'))).join('') + '</tr>' +
        '<tr><th scope="row">' + escape(label(st)) + ' allowed</th>' + pair.map((t) => cell(t, () => escape(f1(S(t).allowed && S(t).allowed[st])) + rk(S(t).allowed_rank && S(t).allowed_rank[st], label(st) + ' allowed per game (1st = fewest)'))).join('') + '</tr>').join('');
    const compare = '<div class="sp-table-wrap"><table class="sp-table sp-mx-table" data-nosort><thead><tr><th>Before this game</th>' + pair.map((t) => '<th class="sp-n">' + team(t) + (t === g.home_team ? ' <span class="sp-muted">home</span>' : '') + '</th>').join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    // What each defense allows to each position group, for the chosen stat
    // (or each group's usual stat), with its rank and the league average.
    const groups = Object.keys(M.allowed_by[pair[0]] || M.allowed_by[pair[1]] || {});
    const gStat = (grp) => pick && pick !== 'minutes' ? pick : lg === 'nfl' ? GROUP_STAT[grp] || 'receiving_yards' : lg === 'soccer' ? SOCCER_GROUP_STAT[grp] || 'shots' : 'points';
    const dvp = groups.length ? '<h6>What each defense allows by position</h6><div class="sp-table-wrap"><table class="sp-table sp-mx-table" data-nosort><thead><tr><th>Position</th>' +
      pair.map((t) => '<th class="sp-n">' + team(t) + ' allows</th>').join('') + '<th class="sp-n">League</th></tr></thead><tbody>' +
      groups.map((grp) => {
        const st = gStat(grp);
        return '<tr><th scope="row">' + escape(groupName(lg, grp)) + (pick ? '' : ' <small class="sp-muted">' + escape(SHORT[st] || st) + '</small>') + '</th>' +
          pair.map((t) => { const v = ((M.allowed_by[t] || {})[grp] || {})[st], r = ((M.allowed_by_rank[t] || {})[grp] || {})[st]; return '<td class="sp-n">' + escape(f1(v)) + rk(r, label(st) + ' allowed to ' + groupName(lg, grp).toLowerCase() + ' (1st = fewest)') + tag(r) + '</td>'; }).join('') +
          '<td class="sp-n sp-muted">' + escape(f1(((M.league.allowed_by || {})[grp] || {})[st])) + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '';
    const MS = M.meeting_summary || {}, list = M.meetings || [];
    const lead = MS.games ? (MS.wins[pair[0]] === MS.wins[pair[1]] ? 'Even at ' + MS.wins[pair[0]] + '-' + MS.wins[pair[1]] : team(MS.wins[pair[0]] > MS.wins[pair[1]] ? pair[0] : pair[1]) + ' leads ' + Math.max(MS.wins[pair[0]], MS.wins[pair[1]]) + '-' + Math.min(MS.wins[pair[0]], MS.wins[pair[1]])) + (MS.ties ? ' with ' + MS.ties + ' tie' + (MS.ties === 1 ? '' : 's') : '') + ' · average total ' + escape(f1(MS.avg_total)) : '';
    const meetings = '<h6>Recent meetings</h6>' + (list.length
      ? '<p class="sp-muted">' + lead + ' (last ' + list.length + ' stored).</p><ul class="sp-meetings">' + list.map((m) => {
          const hw = m.home_score > m.away_score, aw = m.away_score > m.home_score;
          return '<li><span class="sp-muted">' + escape(fmtDay(m.date)) + ' ' + escape(String(m.date).slice(0, 4)) + (m.season_type === 'POST' ? ' · playoffs' : '') + '</span> <span class="' + (aw ? 'sp-win' : '') + '">' + team(m.away_team) + ' ' + num(m.away_score) + '</span> @ <span class="' + (hw ? 'sp-win' : '') + '">' + team(m.home_team) + ' ' + num(m.home_score) + '</span></li>';
        }).join('') + '</ul>'
      : '<p class="sp-muted">No meetings between these teams in the stored seasons.</p>');
    const none = !T(pair[0]) && !T(pair[1]);
    // The game's spread and total (NFL: nflverse; NBA: the sportsbooks'
    // median, recorded by the props scan) and each side's implied total.
    const GL = league(lg).game.game_lines;
    const linesLine = GL ? '<p class="sp-muted">' + (GL.margin_from === 'moneyline' ? (GL.favorite ? team(GL.favorite) + ' expected to win by ' + escape(f1(Math.abs(GL.home_margin))) + ' (from the moneyline)' : 'Even') + (isFinite(GL.run_line) && GL.run_line ? ' · run line ' + team(GL.run_line > 0 ? pair[1] : pair[0]) + ' −' + escape(Math.abs(GL.run_line)) : '') : GL.favorite ? team(GL.favorite) + ' favored by ' + escape(f1(Math.abs(GL.home_margin))) : 'Pick’em') + ' · total ' + escape(f1(GL.total)) +
      ' · implied ' + team(pair[0]) + ' ' + escape(f1(GL.away_team_total)) + ', ' + team(pair[1]) + ' ' + escape(f1(GL.home_team_total)) +
      ' <small>(' + escape(GL.source === 'sportsbooks' ? 'sportsbooks’ median' + (GL.books ? ', ' + GL.books + ' books' : '') : GL.source === 'nflverse' ? 'nflverse' : GL.source || 'stored') + ')</small></p>' : '';
    return '<details class="sp-matchup" open><summary>Matchup</summary>' + linesLine +
      (none ? '<p class="sp-muted">Neither team has a final game stored this season before this one.</p>' : compare + dvp) + meetings +
      '<p class="sp-note">This season before this game. Ranks are among ' + N + ' teams: 1st is the best record, the most scored and the fewest allowed, so a “soft” defense (bottom fifth) gives up the most. Stat totals are summed over each side’s players' + (lg === 'nfl' ? '; a player on the field with no stat counts as zero' : '') + '.</p></details>';
  }
  const L_matchup = (lg) => (league(lg).game && league(lg).game.matchup) || null;

  // ---- Team bets: the team game model (lib/sports/team-model.mjs) -----------
  // Win, win by X+, spread, game total and team totals for one game. The
  // checker prices any line in the page from the forecast's whole-number
  // distributions (the same math as priceTeamBet on the server), beside the
  // books' no-vig chance where stored and how each kind of bet held up on
  // held-out games.
  const TB_MARKETS = [['moneyline', 'To win'], ['win_by', 'Win by X+'], ['spread', 'Spread'], ['total', 'Game total'], ['team_total', 'Team total']];
  const TB_NAME = { moneyline: 'To win', win_by: 'Win by X+', spread: 'Spread', total: 'Game total', team_total: 'Team total' };
  const TB_STATUS = { validated: 'Passed the check', not_validated: 'Did not pass', learning: 'Learning', no_data: 'Not checked yet' };
  const tbState = (lg) => { const L = league(lg); return L.tb || (L.tb = { market: 'win_by', team: '', line: '', side: 'over', price: '' }); };
  const amText = (a) => (a == null || !Number.isFinite(a) ? '—' : a > 0 ? '+' + a : '−' + Math.abs(a));
  const fairOdds = (p) => (p > 0 && p < 1 ? amText(p >= 0.5 ? -Math.round((100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p)) : '—');
  const pct0 = (p) => (p == null ? '—' : Math.round(p * 100) + '%');
  // A typed price, the page's copy of parsePrice in lib/sports/bets.mjs
  // (sports-pick-smoke compares them): American (−110, +150), decimal (1.91)
  // or Kalshi cents (62¢, .62). Returns { decimal, american, cents } or null.
  function priceOf(raw) {
    if (raw == null || raw === '') return null;
    const s = String(raw).trim().replace(/[−–]/g, '-').replace(/\s+/g, '').toLowerCase();
    let m, d = null;
    if ((m = /^(\d{1,2}(?:\.\d+)?)(?:c|¢|cents?)$/.exec(s))) { const c = Number(m[1]); d = c > 0 && c < 100 ? 100 / c : null; }
    else if ((m = /^([+-])(\d{3,6}(?:\.\d+)?)$/.exec(s))) { const a = Number(m[2]); d = a >= 100 && a <= 100000 ? (m[1] === '+' ? 1 + a / 100 : 1 + 100 / a) : null; }
    else if (/^\d*\.?\d+$/.test(s)) {
      const x = Number(s);
      d = x > 0 && x < 1 ? 1 / x : x > 1 && x < 100 ? x : x >= 100 && x <= 100000 ? 1 + x / 100 : null;
    }
    if (!(d > 1 && d <= 1001)) return null;
    return { decimal: Math.round(d * 10000) / 10000, american: d >= 2 ? Math.round((d - 1) * 100) : -Math.round(100 / (d - 1)), cents: Math.round(1000 / d) / 10 };
  }
  // A decimal price as text the price box reads back the same: 100 and up
  // with no sign would read as American, so those go as +American.
  const decimalText = (d) => (d >= 100 ? '+' + Math.round((d - 1) * 100) : String(d));
  // One price in all three ways: "−110 · 1.91 · 52.4¢".
  function oddsText(o) {
    if (!o || !(o.decimal > 1)) return '—';
    const cents = o.cents != null ? o.cents : Math.round(1000 / o.decimal) / 10;
    const am = o.american != null ? o.american : (o.decimal >= 2 ? Math.round((o.decimal - 1) * 100) : -Math.round(100 / (o.decimal - 1)));
    return amText(am) + ' · ' + Number(o.decimal).toFixed(2) + ' · ' + cents + '¢';
  }
  // A game bet's short name, as teamLegLabel in lib/sports/bets.mjs.
  function teamPickLabel(l) {
    const T = String(l.team || '').toUpperCase(), n = (x) => (x < 0 ? '−' : '') + Math.abs(x);
    if (l.market === 'moneyline') return l.team === 'draw' ? 'Draw' : T + ' to win';
    if (l.market === 'spread') return T + ' ' + (Number(l.line) === 0 ? 'pick’em' : (l.line > 0 ? '+' : '') + n(Number(l.line)));
    if (l.market === 'win_by') return T + (l.side === 'under' ? ' not to win by ' : ' to win by ') + l.line + '+';
    if (l.market === 'total') return 'Game total ' + sideWord(l.side) + ' ' + l.line;
    if (l.market === 'team_total') return T + ' team total ' + sideWord(l.side) + ' ' + l.line;
    return 'Game bet';
  }
  const isTeamPick = (l) => !!l && l.kind === 'team';
  // Two game bets no final score lets both win: the page's copy of
  // neverBothWin in lib/sports/bets.mjs (sports-pick-smoke compares them).
  function winSpan(l) {
    const L = Number(l.line), INF = Infinity;
    if (l.market === 'moneyline') return l.team === 'draw' ? [0, 0] : [1, INF];
    if (l.market === 'spread') return [Math.floor(-L) + 1, INF];
    if (l.market === 'win_by') return l.side === 'under' ? [-INF, L - 1] : [L, INF];
    if (l.market === 'total' || l.market === 'team_total') return l.side === 'under' ? [-INF, Math.ceil(L) - 1] : [Math.floor(L) + 1, INF];
    return null;
  }
  function neverBoth(a, b) {
    if (!isTeamPick(a) || !isTeamPick(b) || a.sport !== b.sport || a.game_id !== b.game_id) return false;
    const MM = ['moneyline', 'spread', 'win_by'], ma = MM.indexOf(a.market) >= 0, mb = MM.indexOf(b.market) >= 0;
    if (ma !== mb) return false;
    if (!ma && (a.market !== b.market || (a.market === 'team_total' && a.team !== b.team))) return false;
    const A = winSpan(a);
    let B = winSpan(b);
    if (!A || !B) return false;
    // A draw reads the margin from neither side (0 either way).
    if (ma && a.team !== b.team && a.team !== 'draw' && b.team !== 'draw') B = [-B[1], -B[0]];
    return Math.max(A[0], B[0]) > Math.min(A[1], B[1]);
  }
  // Kalshi names a player line by the count it needs: over 24.5 is "25+".
  const milestone = (side, t) => (side === 'over' && Number.isFinite(Number(t)) && Math.round(Number(t) * 2) % 2 !== 0 ? Math.ceil(Number(t)) + '+' : null);
  const halfUp = (x) => Math.round(x - 0.5) + 0.5;
  function tbCheckText(m) {
    if (!m || !m.n) return 'Not enough held-out games with this kind of bet yet.';
    return Number(m.n).toLocaleString('en-US') + ' held-out games: chances off by ' + (m.ece == null ? '—' : (m.ece * 100).toFixed(1) + ' points') + ' on average' +
      (m.ece_luck != null ? ' (luck alone allows ' + (m.ece_luck * 100).toFixed(1) + ')' : '') + '.';
  }
  function tbBadge(m) {
    const st = m && m.status;
    return '<span class="sp-q' + (st === 'validated' ? ' sp-q-validated' : '') + '" title="' + escape(tbCheckText(m)) + '">' + escape(TB_STATUS[st] || 'Not checked yet') + '</span>';
  }
  function tbChances(pmf, line) {
    let over = 0, push = 0, under = 0;
    for (let i = 0; i < pmf.p.length; i++) {
      const k = pmf.start + i;
      if (k > line + 1e-9) over += pmf.p[i]; else if (Math.abs(k - line) < 1e-9) push += pmf.p[i]; else under += pmf.p[i];
    }
    const s = over + push + under || 1;
    return { over: over / s, push: push / s, under: under / s };
  }
  // The line the checker uses when the box is empty: the books' spread or
  // total when stored, else the model's own number on the half point.
  function tbDefaultLine(fc, g, s, lg) {
    const home = s.team === g.home_team;
    // A median across books can be a quarter point. The entry accepts whole
    // and half lines, so use the nearest half without changing the consensus.
    const marketLine = x => Math.round(x * 2) / 2;
    if (s.market === 'win_by') return lg === 'nfl' ? 7 : lg === 'mlb' || lg === 'soccer' ? 2 : 10;
    if (s.market === 'spread') { const m = fc.market ? marketLine(fc.market.home_margin) : halfUp(fc.expected.home_margin); return home ? -m : m; }
    if (s.market === 'total') return fc.market ? marketLine(fc.market.total) : halfUp(fc.expected.total);
    if (s.market === 'team_total') return halfUp(home ? fc.expected.home_points : fc.expected.away_points);
    return null;
  }
  // Soccer forecasts carry a draw chance; its moneyline then takes 'draw'.
  function tbDraws(fc) { return !!(fc && fc.win && fc.win.draw != null); }
  function tbTeamChoices(g, fc, market) {
    return [[g.away_team, String(g.away_team).toUpperCase()], [g.home_team, String(g.home_team).toUpperCase() + ' (home)']].concat(tbDraws(fc) && market === 'moneyline' ? [['draw', 'Draw']] : []);
  }
  function tbLineText(lg, market) {
    const unit = lg === 'mlb' ? 'runs' : lg === 'soccer' ? 'goals' : 'points';
    return { win_by: 'By at least (' + unit + ')', spread: lg === 'soccer' ? 'Handicap (−0.5 = favored)' : lg === 'mlb' ? 'Run line (−1.5 = favored)' : 'Spread (−7.5 = favored)', total: 'Total ' + unit, team_total: 'Team ' + unit }[market];
  }
  function tbPrice(fc, g, b) {
    const P = fc.pmf;
    // Soccer's moneyline is three-way: a draw is its own bet and loses the others.
    const draws = !!(fc.win && fc.win.draw != null);
    const who = b.market === 'total' ? null : b.team === g.home_team ? 'home' : b.team === g.away_team ? 'away' : draws && b.market === 'moneyline' && b.team === 'draw' ? 'draw' : null;
    if (b.market !== 'total' && !who) return { error: 'Pick a team.' };
    const line = b.line == null || b.line === '' ? null : Number(b.line);
    const T = who ? String(who === 'home' ? g.home_team : g.away_team).toUpperCase() : '';
    let win, push = 0, lose, text;
    // A winner chance mixed with the books' moneyline (fc.win_mix, 2026-12-13)
    // prices the moneyline from fc.win, as priceTeamBet does.
    const W = fc.win_mix && fc.win ? fc.win : null;
    if (b.market === 'moneyline' && W) {
      if (who === 'draw') { win = W.draw != null ? W.draw : W.tie; lose = 1 - win; text = 'Draw'; }
      else { win = W[who]; push = draws ? 0 : W.tie; lose = 1 - win - push; text = T + ' to win'; }
    } else if (b.market === 'moneyline' && who === 'draw') {
      const c = tbChances(P.margin, 0);
      win = c.push; lose = 1 - c.push; text = 'Draw';
    } else if (b.market === 'moneyline') {
      const c = tbChances(P.margin, 0);
      win = who === 'home' ? c.over : c.under; lose = (who === 'home' ? c.under : c.over) + (draws ? c.push : 0); push = draws ? 0 : c.push; text = T + ' to win';
    } else if (b.market === 'win_by') {
      if (!(line >= 1 && line <= 60)) return { error: 'Type the points, from 1 to 60.' };
      const X = Math.ceil(line), c = tbChances(P.margin, (who === 'home' ? 1 : -1) * (X - 0.5));
      win = who === 'home' ? c.over : c.under; lose = 1 - win; text = T + ' to win by ' + X + ' or more';
    } else if (b.market === 'spread') {
      if (!(Number.isFinite(line) && Math.abs(line) <= 60)) return { error: 'Type the spread, like −7.5 or +3.' };
      const c = tbChances(P.margin, who === 'home' ? -line : line);
      win = who === 'home' ? c.over : c.under; push = c.push; lose = who === 'home' ? c.under : c.over;
      text = T + ' ' + (line > 0 ? '+' + line : line < 0 ? '−' + Math.abs(line) : 'pick’em');
    } else {
      if (!(line > 0 && line <= 400)) return { error: 'Type the total.' };
      const c = tbChances(b.market === 'total' ? P.total : P[who], line), over = b.side !== 'under';
      win = over ? c.over : c.under; push = c.push; lose = over ? c.under : c.over;
      text = (b.market === 'total' ? 'Game total ' : T + ' team total ') + (over ? 'over ' : 'under ') + line;
    }
    const out = { text, line, win, push, lose, chance: win + lose > 0 ? win / (win + lose) : 0 };
    const B = fc.book, M = fc.market;
    if (B && b.market === 'moneyline' && who === 'draw') { if (B.draw != null) out.book = B.draw; }
    else if (B && b.market === 'moneyline' && draws) { const v = who === 'home' ? B.home_win : B.away_win; if (v != null) out.book = v; }
    else if (B && b.market === 'moneyline' && B.home_win != null) out.book = who === 'home' ? B.home_win : 1 - B.home_win;
    else if (B && M && b.market === 'spread' && B.home_cover != null && Math.abs((who === 'home' ? -line : line) - M.home_margin) < 1e-9) out.book = who === 'home' ? B.home_cover : 1 - B.home_cover;
    else if (B && M && b.market === 'total' && B.over != null && Math.abs(line - M.total) < 1e-9) out.book = b.side === 'under' ? 1 - B.over : B.over;
    // The price as American, decimal or cents (priceOf).
    const raw = String(b.price == null ? '' : b.price).trim();
    if (raw !== '') {
      const o = priceOf(raw);
      if (!o) out.priceErr = 'Type odds like −110, +150, 1.91 or 62¢.';
      else { out.price = o.american; out.priceText = oddsText(o); out.breakeven = 1 / o.decimal; out.ev = win * (o.decimal - 1) - lose; }
    }
    return out;
  }
  function tbResultHtml(lg) {
    const G = league(lg).game, TB = G && G.team_bets, fc = TB && TB.forecast;
    if (!fc || !fc.pmf) return '';
    const g = G.game, s = tbState(lg);
    const def = tbDefaultLine(fc, g, s, lg);
    const r = tbPrice(fc, g, { market: s.market, team: s.team, side: s.side, price: s.price, line: s.line === '' ? def : s.line });
    if (r.error) return '<p class="sp-muted">' + escape(r.error) + '</p>';
    const check = ((TB.check || {}).markets || {})[s.market];
    const parts = ['<p class="sp-tb-big"><span>' + escape(r.text) + '</span> <b>' + pct(r.chance) + '</b> <small>fair odds ' + escape(fairOdds(r.chance)) + '</small> ' + tbBadge(check) + '</p>'];
    if (r.push > 0.001) parts.push('<p class="sp-muted">Lands exactly on ' + escape(fv(Math.abs(r.line))) + ' (a push, stake back) ' + pct(r.push) + ' of the time; the chance above leaves pushes out.</p>');
    if (r.book != null) {
      const gap = r.chance - r.book;
      parts.push('<p class="sp-muted">Books, no vig: <b>' + pct(r.book) + '</b>. The model is ' + (Math.abs(gap) < 0.005 ? 'level with them' : escape((Math.abs(gap) * 100).toFixed(1)) + ' points ' + (gap > 0 ? 'higher' : 'lower')) + '.' +
        (Math.abs(gap) >= 0.05 ? ' <span class="sp-model-warn">A gap this big usually means news the model cannot see (injuries, rest). Check before trusting either.</span>' : '') + '</p>');
    }
    if (r.priceErr) parts.push('<p class="sp-muted">' + escape(r.priceErr) + '</p>');
    else if (r.price != null) {
      const edge = r.chance - r.breakeven;
      parts.push('<p class="sp-tb-ev">At ' + escape(r.priceText) + ' you need <b>' + pct(r.breakeven) + '</b> to break even. By this model: ' +
        '<b class="' + (r.ev > 0 ? 'sp-pos' : r.ev < 0 ? 'sp-neg' : '') + '">' + (r.ev >= 0 ? '+' : '−') + '$' + escape(Math.abs(r.ev * 100).toFixed(2)) + ' per $100</b> on average' +
        (Math.abs(edge) < 0.02 ? ', inside the model’s usual error, so call it even.' : edge > 0 ? '.' : '; the price is not good enough.') +
        (edge > 0 && !(check && check.status === 'validated') ? ' <span class="sp-model-warn">This kind of bet has not passed the check, so this return is rough; a big edge here usually means the model is missing something.</span>' : '') + '</p>');
    }
    return parts.join('');
  }
  function tbFormHtml(lg) {
    const G = league(lg).game, TB = G.team_bets, fc = TB.forecast, g = G.game, s = tbState(lg);
    if (s.team !== g.home_team && s.team !== g.away_team && !(s.team === 'draw' && s.market === 'moneyline' && tbDraws(fc))) s.team = fc.win.home >= fc.win.away ? g.home_team : g.away_team;
    const opt = (v, t, cur) => '<option value="' + escape(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + escape(t) + '</option>';
    const sel = (key, opts, cur, text) => '<label class="sp-field"><span>' + escape(text) + '</span><select data-sp-tb="' + key + '">' + opts.map(([v, t]) => opt(v, t, cur)).join('') + '</select></label>';
    const lineText = tbLineText(lg, s.market);
    const def = tbDefaultLine(fc, g, s, lg);
    return '<div class="sp-tb-form">' + sel('market', TB_MARKETS, s.market, 'Bet') +
      (s.market !== 'total' ? sel('team', tbTeamChoices(g, fc, s.market), s.team, tbDraws(fc) && s.market === 'moneyline' ? 'Result' : 'Team') : '') +
      (s.market === 'total' || s.market === 'team_total' ? sel('side', [['over', 'Over'], ['under', 'Under']], s.side, 'Side') : '') +
      (lineText ? '<label class="sp-field"><span>' + escape(lineText) + '</span><input type="number" step="0.5"' + (s.market === 'spread' ? '' : ' inputmode="decimal"') + ' data-sp-tb="line" value="' + escape(s.line) + '" placeholder="' + escape(def == null ? '' : fv(def)) + '"></label>' : '') +
      '<label class="sp-field"><span>Odds offered (optional)</span><input type="text" maxlength="12" autocomplete="off" spellcheck="false" data-sp-tb="price" value="' + escape(s.price) + '" placeholder="−110" aria-label="Odds offered: American, decimal or cents"></label>' +
      (g.status === 'scheduled' && !(Date.parse(g.start_utc) <= Date.now()) ? '<button type="button" class="sp-btn" data-sp-tb-add>Add to Pick Builder</button>' : '') + '</div>' +
      '<p class="sp-pick-msg" data-sp-part="tb-msg" aria-live="polite"></p>' +
      '<div class="sp-tb-result" data-sp-part="tb-result" aria-live="polite">' + tbResultHtml(lg) + '</div>';
  }
  // Chance of winning by at least 1..30 points, one line per team, with the
  // books' spread marked.
  // How far the win-by chart runs: 30 points, MLB 10 runs, soccer 5 goals.
  const WIN_BY_MAX = { mlb: 10, soccer: 5 };
  function tbWinBySvg(fc, g, K, lg) {
    // A narrower drawing on phones keeps the labels readable.
    const nar = narrowScreen(), N = WIN_BY_MAX[lg] || 30, W = nar ? 360 : 640, H = nar ? 200 : 210, L = 40, R = nar ? 10 : 16, T = 12, B = 30;
    const P = fc.pmf.margin, iw = W - L - R, ih = H - T - B;
    const atLeast = (sign, x) => { let s = 0, all = 0; for (let i = 0; i < P.p.length; i++) { all += P.p[i]; if (sign * (P.start + i) >= x) s += P.p[i]; } return all > 0 ? s / all : 0; };
    const x = (v) => L + ((v - 1) / (N - 1)) * iw, y = (p) => T + (1 - p) * ih;
    const grid = [0, 0.25, 0.5, 0.75, 1].map((t) => '<line class="sp-ch-grid' + (t === 0 ? ' is-zero' : '') + '" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(t).toFixed(1) + '" y2="' + y(t).toFixed(1) + '"/><text class="sp-ch-axis" x="' + (L - 6) + '" y="' + (y(t) + 3.5).toFixed(1) + '" text-anchor="end">' + Math.round(t * 100) + '%</text>').join('');
    const xt = (N <= 10 ? Array.from({ length: N }, (_, i) => i + 1).filter((v) => !nar || N <= 5 || v % 3 === 1) : nar ? [1, 10, 20, 30] : [1, 5, 10, 15, 20, 25, 30]).map((v) => '<text class="sp-ch-axis" x="' + x(v).toFixed(1) + '" y="' + (H - B + 14) + '" text-anchor="middle">' + v + '+</text>').join('');
    const hov = [];
    const lines = [[g.away_team, -1, 'is-away'], [g.home_team, 1, 'is-home']].map(([t, sign, cls]) => {
      const pts = [];
      for (let v = 1; v <= N; v++) { const p = atLeast(sign, v); pts.push([x(v), y(p)]); hov.push({ x: x(v), y: y(p), label: String(t).toUpperCase() + ' by ' + v + '+: ' + pct(p) + '\nFair odds ' + fairOdds(p) }); }
      return '<polyline class="sp-tb-line ' + cls + '" points="' + pts.map((q) => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join(' ') + '"/>';
    }).join('');
    // Kalshi's own "wins by over N.5" prices as dots on the same axes.
    const kd = (K && K.win_by || []).filter((r) => { const v = parseInt(r.wins_by, 10); return v >= 1 && v <= N && r.kalshi != null; }).map((r) => {
      const v = parseInt(r.wins_by, 10), cls = r.team === g.home_team ? 'is-home' : 'is-away';
      hov.push({ x: x(v), y: y(r.kalshi), label: String(r.team).toUpperCase() + ' by ' + v + '+ on Kalshi: ' + pct(r.kalshi) + '\nModel ' + pct(r.model) });
      return '<circle class="sp-tb-kdot ' + cls + '" cx="' + x(v).toFixed(1) + '" cy="' + y(r.kalshi).toFixed(1) + '" r="3.6"/>';
    }).join('');
    let mark = '';
    const m = fc.market ? Math.abs(fc.market.home_margin) : null;
    if (m != null && m >= 1 && m <= N) mark = '<line class="sp-ch-ref" x1="' + x(m).toFixed(1) + '" x2="' + x(m).toFixed(1) + '" y1="' + T + '" y2="' + (H - B) + '"/><text class="sp-ch-axis" x="' + (x(m) + 4).toFixed(1) + '" y="' + (T + 10) + '">' + (fc.market.margin_from === 'moneyline' ? 'books ' : 'spread ') + escape(fv(m)) + '</text>';
    return '<svg class="sp-ch sp-tb-ch" viewBox="0 0 ' + W + ' ' + H + '" style="max-width:' + W + 'px" role="img" aria-label="' + escape('Chance each team wins by at least 1 to ' + N + ' ' + (lg === 'mlb' ? 'runs' : lg === 'soccer' ? 'goals' : 'points')) + '"' + hoverAttr(hov) + '>' + grid + mark + lines + kd + xt +
      '<text class="sp-ch-axis" x="' + (W - R) + '" y="' + (H - 3) + '" text-anchor="end">wins by at least →</text></svg>' +
      '<p class="sp-ch-legend"><span><i class="sp-key-line sp-tb-key is-away"></i>' + team(g.away_team) + '</span><span><i class="sp-key-line sp-tb-key is-home"></i>' + team(g.home_team) + ' (home)</span>' + (mark ? '<span><i class="sp-key-line sp-key-ref"></i>Books’ spread</span>' : '') + (kd ? '<span><i class="sp-tb-kkey"></i>Kalshi price</span>' : '') + '</p>';
  }
  // Winning margin bands: each team's chance to win by 1-5, 6-10, … (NFL
  // 1-6, 7-13, …), the most likely result and the middle 50% / 80% ranges.
  function tbBandsHtml(TB, g) {
    const M = TB.margin_bands;
    if (!M) return '';
    const H = M.bands[g.home_team] || [], A = M.bands[g.away_team] || [];
    const hm = (v) => (v === 0 ? 'even' : team(v > 0 ? g.home_team : g.away_team) + ' by ' + Math.abs(v));
    const row = (i) => '<tr><td>' + escape(H[i].label) + ' points</td><td class="sp-n"><b>' + pct(A[i].chance) + '</b> <small class="sp-muted">' + escape(fairOdds(A[i].chance)) + '</small></td><td class="sp-n"><b>' + pct(H[i].chance) + '</b> <small class="sp-muted">' + escape(fairOdds(H[i].chance)) + '</small></td></tr>';
    const ML = M.most_likely || {};
    return '<div class="sp-table-wrap"><table class="sp-table sp-tb-table sp-tb-bands" data-nosort><thead><tr><th>Wins by</th><th class="sp-n">' + team(g.away_team) + '</th><th class="sp-n">' + team(g.home_team) + ' <span class="sp-muted">home</span></th></tr></thead><tbody>' +
      H.map((_, i) => row(i)).join('') + (M.tie > 0.0005 ? '<tr><td>Tie</td><td class="sp-n" colspan="2">' + pct(M.tie) + '</td></tr>' : '') + '</tbody></table></div>' +
      '<p class="sp-muted sp-tb-range">Most likely single result: ' + (ML.team ? team(ML.team) + ' by ' + escape(ML.by) : 'a tie') + ' (' + pct(ML.chance) + '). Middle half of outcomes: ' + hm(M.range50.low) + ' to ' + hm(M.range50.high) + '; 8 in 10: ' + hm(M.range80.low) + ' to ' + hm(M.range80.high) + '.</p>';
  }
  // Score ranges (lib/sports/distribution.mjs, 2026-12-11): the margin, the
  // total and each team's score as the middle 50% and 8 in 10 of outcomes.
  function tbRangesHtml(TB, g, lg) {
    const R = TB.ranges;
    if (!R || !R.total) return '';
    const sg = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v);
    const row = (name, x, signed) => (x ? '<tr><td>' + name + '</td><td class="sp-n"><b>' + escape(signed ? sg(Math.round(x.mean * 10) / 10) : f1(x.mean)) + '</b></td><td class="sp-n">' + escape(f1(x.sd)) + '</td><td class="sp-n">' + escape(signed ? sg(x.p25) + ' to ' + sg(x.p75) : x.p25 + '–' + x.p75) + '</td><td class="sp-n">' + escape(signed ? sg(x.p10) + ' to ' + sg(x.p90) : x.p10 + '–' + x.p90) + '</td></tr>' : '');
    const keys = (R.key_margins || []).length ? '<p class="sp-muted">Lands exactly on ' + R.key_margins.map((k) => escape(k.margin) + ' (either team): ' + pct(k.either_team)).join(' · ') + '.</p>' : '';
    return '<div class="sp-table-wrap"><table class="sp-table sp-tb-table" data-nosort><thead><tr><th></th><th class="sp-n">Expected</th><th class="sp-n" title="Standard deviation of the model’s curve">SD</th><th class="sp-n">Middle 50%</th><th class="sp-n">8 in 10</th></tr></thead><tbody>' +
      row('Total', R.total) + row(team(g.away_team) + ' score', R.away) + row(team(g.home_team) + ' score', R.home) + row(team(g.home_team) + ' margin', R.margin, true) + '</tbody></table></div>' + keys +
      '<p class="sp-muted">' + escape(R.note || '') + '</p>';
  }
  // Kalshi's own prices for this game beside the model's.
  function tbKalshiHtml(TB, g) {
    const K = TB.kalshi;
    if (!K) return '';
    const age = K.as_of ? Math.round((Date.now() - Date.parse(K.as_of)) / 3600000) : null;
    const rows = [];
    if (K.winner) for (const t of [g.away_team, g.home_team]) { const w = K.winner[t]; if (w && w.kalshi != null) rows.push(['To win', t, w.kalshi, w.model]); }
    if (K.winner && K.winner.draw && K.winner.draw.kalshi != null) rows.push(['Draw (90 minutes)', '', K.winner.draw.kalshi, K.winner.draw.model]);
    for (const r of K.win_by || []) rows.push(['Wins by ' + r.wins_by, r.team, r.kalshi, r.model]);
    if (!rows.length) return '';
    const gapCell = (k, m) => { const d = m - k; return '<span class="' + (Math.abs(d) >= 0.05 ? 'sp-model-warn' : 'sp-muted') + '">' + (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(Math.round(d * 1000) / 10).toFixed(1) + '</span>'; };
    return '<div class="sp-table-wrap"><table class="sp-table sp-tb-table sp-tb-kalshi" data-nosort><thead><tr><th>Kalshi market</th><th>Team</th><th class="sp-n">Kalshi</th><th class="sp-n">Model</th><th class="sp-n" title="Model minus Kalshi, in points">Gap</th></tr></thead><tbody>' +
      rows.map(([what, t, k, m]) => '<tr><td>' + escape(what) + '</td><td>' + team(t) + '</td><td class="sp-n"><b>' + pct(k) + '</b></td><td class="sp-n">' + pct(m) + '</td><td class="sp-n">' + gapCell(k, m) + '</td></tr>').join('') + '</tbody></table></div>' +
      '<p class="sp-muted">Kalshi’s mid price (between bid and ask) from the data run ' + (age == null ? '' : age < 1 ? 'under an hour ago' : age + ' hour' + (age === 1 ? '' : 's') + ' ago') + '; the winner prices (and a soccer draw) are scaled to add to 100%. A gap of 5+ points is marked. <a href="' + escape(K.url) + '" target="_blank" rel="noopener">Kalshi</a></p>';
  }
  // Kalshi and Polymarket game lines after each venue's fee (venue-games.mjs,
  // 2026-12-10): each venue's main moneyline, spread and total beside the
  // model, then the best price across venues and the model's best value.
  function tbVenuesHtml(TB) {
    const V = TB.venues;
    if (!V || !V.venues) return '';
    const age = V.as_of ? Math.round((Date.now() - Date.parse(V.as_of)) / 60000) : null;
    const cents = (c) => (c == null ? '–' : Math.round(c * 1000) / 10 + '¢');
    const amer = (a) => (a == null ? '' : ' <span class="sp-muted">(' + (a > 0 ? '+' : '') + a + ')</span>');
    const gapCell = (d) => '<span class="' + (Math.abs(d) >= 0.05 ? 'sp-model-warn' : 'sp-muted') + '">' + (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(Math.round(d * 1000) / 10).toFixed(1) + '</span>';
    const evCell = (e) => '<span class="' + (e > 0 ? 'sp-pos' : 'sp-muted') + '">' + (e > 0 ? '+' : e < 0 ? '−' : '') + Math.abs(Math.round(e * 1000) / 10).toFixed(1) + '%</span>';
    const row = (r, name) => '<tr><td>' + escape(name) + '</td><td>' + escape(r.label) + '</td><td class="sp-n"><b>' + cents(r.cost) + '</b>' + amer(r.american) + '</td><td class="sp-n">' + pct(r.venue_chance) + '</td><td class="sp-n">' + pct(r.model) + '</td><td class="sp-n">' + gapCell(r.gap) + '</td><td class="sp-n">' + evCell(r.ev_per_dollar) + '</td></tr>';
    const head = '<thead><tr><th>Venue</th><th>Bet</th><th class="sp-n" title="What a $1 payout costs, after the venue fee">Cost</th><th class="sp-n" title="Mid price, between bid and ask">Venue</th><th class="sp-n">Model</th><th class="sp-n" title="Model minus venue, in points">Gap</th><th class="sp-n" title="The model’s expected return per $1 at the cost after fee">Exp. return</th></tr></thead>';
    const body = [];
    const notes = [];
    Object.keys(V.venues).forEach((k) => {
      const v = V.venues[k];
      const name = v.name + (v.tradable ? '' : ' (reference)');
      (v.model_vs || []).forEach((r) => body.push(row(r, name)));
      if (v.note) notes.push(escape(v.name) + ': ' + escape(v.note));
    });
    if (!body.length) return '';
    let html = '<div class="sp-table-wrap"><table class="sp-table sp-tb-table sp-tb-venues" data-nosort>' + head + '<tbody>' + body.join('') + '</tbody></table></div>';
    if ((V.best_prices || []).length) html += '<p class="sp-muted"><b>Best price for the same bet:</b> ' + V.best_prices.map((r) => escape(r.label) + ' ' + cents(r.cost) + ' on ' + escape((V.venues[r.venue] || {}).name || r.venue)).join('; ') + '.</p>';
    if ((V.value || []).length) html += '<p class="sp-muted"><b>Model rates above its cost:</b> ' + V.value.map((r) => escape(r.label) + ' on ' + escape((V.venues[r.venue] || {}).name || r.venue) + ' at ' + cents(r.cost) + ' (' + evCell(r.ev_per_dollar) + ')').join('; ') + '. Context only, never a pick.</p>';
    const links = Object.keys(V.venues).map((k) => '<a href="' + escape(V.venues[k].url) + '" target="_blank" rel="noopener">' + escape(V.venues[k].name) + '</a>').join(' · ');
    html += '<p class="sp-muted">Main lines only (the full ladders are in the MCP). Cost is a $1 payout after the venue’s fee, from tight contracts only (10¢ or less wide); read ' + (age == null ? '' : age < 60 ? age + ' minutes ago' : Math.round(age / 60) + ' hours ago') + (V.stale ? ', <span class="sp-model-warn">older than 3 hours</span>' : '') + '. ' + notes.join(' ') + ' ' + links + '</p>';
    return html + tbSignalsHtml(V.signals);
  }
  // Money in each venue's game lines and how their prices moved (the props
  // scan's dated points, lib/sports/venue-signals.mjs, 2026-12-10).
  function tbSignalsHtml(S) {
    if (!S || !S.venues) return '';
    const big = (n) => (n == null ? '–' : n >= 1e6 ? (Math.round(n / 1e5) / 10) + 'M' : n >= 1e4 ? Math.round(n / 1000) + 'K' : Math.round(n).toLocaleString('en-US'));
    const vols = Object.keys(S.venues).map((k) => {
      const v = S.venues[k];
      return '<b>' + escape(v.name) + '</b> ' + (v.volume == null ? 'no volume reported' : big(v.volume) + ' traded' + (v.volume_24h != null ? ' (' + big(v.volume_24h) + ' in 24h)' : '') + (v.open_interest != null ? ', ' + big(v.open_interest) + ' open' : ''));
    });
    const up = (t) => String(t || '').toUpperCase();
    const sideName = (m) => (m.side === 'home' ? up(S.home) : m.side === 'away' ? up(S.away) : m.side === 'away_or_draw' ? up(S.away) + ' or draw' : m.side === 'over' ? 'Over' : 'Under') || m.side;
    const mkt = { moneyline: 'to win', spread: 'spread', total: 'total' };
    const FL = { money: 'Money moved', thin: 'Thin move', price: 'Price move', line: 'Line moved' };
    const moves = (S.moves || []).filter((m) => m.flag !== 'price' || (S.moves || []).length < 6).slice(0, 8).map((m) => {
      const who = escape(((S.venues[m.venue] || {}).name) || m.venue);
      const when = m.window === 'recent' ? 'last 3 hours' : 'since first read';
      if (m.flag === 'line') return '<li>' + FL.line + ': ' + who + ', ' + mkt[m.market] + ' ' + m.from_line + ' → ' + m.to_line + ' <span class="sp-muted">(' + when + ')</span></li>';
      return '<li><span class="' + (m.flag === 'money' ? 'sp-model-warn' : 'sp-muted') + '">' + FL[m.flag] + '</span>: ' + who + ', ' + escape(sideName(m)) + ' ' + mkt[m.market] + (m.line != null && m.market !== 'moneyline' ? ' ' + m.line : '') + ' ' + pct(m.from) + ' → ' + pct(m.to) +
        (m.volume_added != null ? ' on ' + big(m.volume_added) + ' traded' : '') + ' <span class="sp-muted">(' + when + ')</span></li>';
    });
    return '<p class="sp-muted"><b>Money in these lines:</b> ' + vols.join('; ') + '.</p>' + (moves.length ? '<ul class="sp-muted">' + moves.join('') + '</ul>' : '') +
      '<p class="sp-muted">' + escape(S.rules || '') + '</p>';
  }
  function tbLadderHtml(TB, lg) {
    const fc = TB.forecast, rows = TB.ladder || [];
    const checks = (TB.check || {}).markets || {};
    const mid = fc.market ? fc.market.total : null;
    const isMain = (r) => r.market === 'moneyline' || r.market === 'spread' || (r.market === 'total' && (mid == null ? false : Math.abs(r.line - mid) < 1e-9));
    const row = (r) => {
      const gap = r.book_chance != null ? r.chance - r.book_chance : null;
      return '<tr><td>' + escape(r.label) + '</td><td class="sp-n"><b>' + pct(r.chance) + '</b>' + (r.push > 0.001 ? ' <small class="sp-muted" title="Lands on the number: stake back">push ' + pct(r.push) + '</small>' : '') + '</td><td class="sp-n">' + escape(amText(r.fair_american)) + '</td>' +
        '<td class="sp-n">' + (r.book_chance != null ? pct(r.book_chance) + (Math.abs(gap) >= 0.05 ? ' <span class="sp-model-warn" title="Model and books differ by 5+ points">gap</span>' : '') : '<span class="sp-muted">—</span>') + '</td><td>' + tbBadge(checks[r.market]) + '</td></tr>';
    };
    const head = '<thead><tr><th>Bet</th><th class="sp-n">Model chance</th><th class="sp-n" title="American odds that break even at the model’s chance">Fair odds</th><th class="sp-n" title="The books’ chance with their margin removed (Shin’s method)">Books</th><th>Check</th></tr></thead>';
    const main = rows.filter(isMain), more = rows.filter((r) => !isMain(r));
    return '<div class="sp-table-wrap"><table class="sp-table sp-tb-table" data-nosort>' + head + '<tbody>' + main.map(row).join('') + '</tbody></table></div>' +
      (more.length ? '<details class="sp-tb-more"><summary>More lines: win by, other totals and team totals (' + more.length + ')</summary><div class="sp-table-wrap"><table class="sp-table sp-tb-table" data-nosort>' + head + '<tbody>' + more.map(row).join('') + '</tbody></table></div></details>' : '');
  }
  // The team numbers behind the forecast, the two teams side by side.
  function marginSpark(vals, who, unit) {
    const v = (vals || []).filter(isNum).slice().reverse();
    if (!v.length) return '<span class="sp-muted">—</span>';
    const W = 74, H = 22, slot = W / 10, top = Math.max(1, ...v.map(Math.abs));
    const mid = H / 2, sc = (H / 2 - 1) / top;
    const u = unit || 'points';
    const hov = v.map((x, i) => ({ x: W - (v.length - i) * slot + slot / 2, y: mid - x * sc,
      label: (who ? String(who).toUpperCase() + ' · ' : '') + 'game ' + (i + 1) + ' of ' + v.length + ' (oldest first)\n' + (x > 0 ? 'Won by ' + x : x < 0 ? 'Lost by ' + Math.abs(x) : 'Tied') + (x ? ' ' + (Math.abs(x) === 1 ? u.replace(/s$/, '') : u) : '') }));
    return '<svg class="sp-spark" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + escape('Last ' + v.length + ' margins, oldest to newest: ' + v.map((x) => (x > 0 ? '+' : '') + x).join(', ')) + '"' + hoverAttr(hov) + '>' +
      v.map((x, i) => '<rect class="sp-bar ' + (x > 0 ? 'is-over' : x < 0 ? 'is-under' : 'is-at') + '" x="' + (W - (v.length - i) * slot + 1).toFixed(1) + '" y="' + (x >= 0 ? mid - x * sc : mid).toFixed(1) + '" width="' + (slot - 2).toFixed(1) + '" height="' + Math.max(1, Math.abs(x) * sc).toFixed(1) + '"/>').join('') +
      '<line class="sp-ch-avg" x1="0" x2="' + W + '" y1="' + mid + '" y2="' + mid + '"/></svg>';
  }
  function tbTeamsHtml(TB, g, lg) {
    const pair = [g.away_team, g.home_team];
    const X = (t) => TB.teams && TB.teams[t] || {};
    if (!pair.some((t) => X(t).results || X(t).rating)) return '<p class="sp-muted">Neither team has a final game stored this season before this one.</p>';
    const sg = (v) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '±') + escape(Math.abs(v).toFixed(1)));
    const col = (v, good) => (v == null ? '' : (good ? v > 0 : v < 0) ? 'sp-pos' : (good ? v < 0 : v > 0) ? 'sp-neg' : '');
    const rk = (r, n, what) => (r == null || !n ? '' : ' <small class="sp-rank" title="' + escape(what + ': ' + ord(r) + ' of ' + n + ' teams') + '">' + ord(r) + '</small>');
    const nw = (v) => '<span class="sp-nw">' + escape(v == null ? '—' : v) + '</span>';
    const R0 = X(pair[0]).results || X(pair[1]).results || {};
    const C = R0.close_points || (lg === 'nfl' ? 8 : 5), B = R0.big_points || (lg === 'nfl' ? 14 : 15), U = lg === 'mlb' ? 'runs' : lg === 'soccer' ? 'goals' : 'points';
    const rows = [
      ['Team rating', (t) => { const r = X(t).rating; return r ? '<span class="' + col(r.net, true) + '">' + sg(r.net) + '</span>' + rk(r.net_rank, r.teams, 'Team rating') : '—'; }, 'Points better than an average team, from every game this season and last (older games count less)'],
      ['Scores · allows vs average', (t) => { const r = X(t).rating; return r ? '<span class="' + col(r.offense, true) + '">' + sg(r.offense) + '</span> · <span class="' + col(r.defense, false) + '">' + sg(r.defense) + '</span>' : '—'; }, 'Points scored and allowed per game against an average team'],
      ['Against the spread', (t) => nw(X(t).results && X(t).results.ats), 'Covered, failed, pushed, in games with a stored spread'],
      ['Beat the spread by', (t) => { const r = X(t).results; return r && r.vs_line != null ? '<span class="' + col(r.vs_line, true) + '">' + sg(r.vs_line) + '</span>' : '—'; }, 'Average margin minus the expected margin'],
      ['Over · under', (t) => nw(X(t).results && X(t).results.over_under), 'Game total over, under, pushed against the stored total'],
      ['As favorite · underdog', (t) => { const r = X(t).results; return r ? nw(r.as_favorite || '—') + ' · ' + nw(r.as_underdog || '—') : '—'; }, 'Win-loss record when the books favored the team, and when they did not'],
      ['Average margin', (t) => { const r = X(t).results; return r ? '<span class="' + col(r.avg_margin, true) + '">' + sg(r.avg_margin) + '</span>' : '—'; }],
      ['Home · away margin', (t) => { const r = X(t).results; return r ? sg(r.home_margin) + ' · ' + sg(r.away_margin) : '—'; }],
      ['Close games (' + C + ' or fewer)', (t) => nw(X(t).results && X(t).results.close), 'Won-lost in games decided by ' + C + ' ' + (C === 1 ? U.slice(0, -1) : U) + ' or fewer'],
      ['Won · lost by ' + B + '+', (t) => { const r = X(t).results; return r ? r.big_wins + ' · ' + r.big_losses : '—'; }],
      ['Average game total', (t) => escape(f1(X(t).results && X(t).results.avg_total))],
      ['Last 10 margins', (t) => marginSpark(X(t).results && X(t).results.last10, t, U), 'Oldest to newest; green won, red lost'],
      ['Rest before this game', (t) => (X(t).rest_days == null ? '—' : escape(X(t).rest_days) + ' day' + (X(t).rest_days === 1 ? '' : 's')), 'Days since the team’s previous game'],
    ];
    if (lg === 'nba') rows.push(
      ['Pace (possessions)', (t) => escape(f1(X(t).pace && X(t).pace.possessions)), 'Field goal tries + 0.44 × free throw tries − offensive rebounds + turnovers, per game (box scores)'],
      ['Points per 100 · allowed', (t) => { const p = X(t).pace; return p ? escape(f1(p.offense_per_100)) + ' · ' + escape(f1(p.defense_per_100)) : '—'; }, 'Per 100 possessions, so fast and slow teams compare fairly'],
    );
    return '<div class="sp-table-wrap"><table class="sp-table sp-mx-table" data-nosort><thead><tr><th>This season before this game</th>' + pair.map((t) => '<th class="sp-n">' + team(t) + (t === g.home_team ? ' <span class="sp-muted">home</span>' : '') + '</th>').join('') + '</tr></thead><tbody>' +
      rows.map(([name, fn, tip]) => '<tr><th scope="row"' + (tip ? ' title="' + escape(tip) + '"' : '') + '>' + escape(name) + '</th>' + pair.map((t) => '<td class="sp-n">' + fn(t) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  function teamBetsHtml(lg) {
    const G = league(lg).game, TB = G && G.team_bets;
    if (!TB) return '';
    const g = G.game, check = TB.check || {};
    const open = (body) => '<details class="sp-tb" open><summary>Team bets</summary>' + body + '</details>';
    if (TB.status === 'not_fitted' || TB.status === 'not_enough_games') return open('<p class="sp-muted">The team model has not been fitted yet; the next daily data run fits it.</p>');
    const teamsBlock = '<h6>Team numbers</h6>' + tbTeamsHtml(TB, g, lg);
    if (TB.status === 'played') {
      const F = TB.final, GL = G.game_lines;
      let settle = '';
      if (F && GL && isFinite(GL.home_margin) && isFinite(GL.total)) {
        const cover = F.margin - GL.home_margin, fav = GL.favorite;
        settle = ' Against the books: ' + (fav ? team(fav) + ' −' + escape(fv(Math.abs(GL.home_margin))) + ' ' + (cover === 0 ? 'pushed' : (fav === g.home_team ? cover > 0 : cover < 0) ? 'covered' : 'did not cover') : 'pick’em') +
          '; the total went ' + (F.total > GL.total ? 'over' : F.total < GL.total ? 'under' : 'right on') + ' ' + escape(fv(GL.total)) + '.';
      }
      return open(F ? '<p class="sp-tb-lead">Final: ' + team(g.away_team) + ' ' + num(F.away_score) + ', ' + team(g.home_team) + ' ' + num(F.home_score) + ' (' + (F.margin === 0 ? (lg === 'soccer' ? 'draw' : 'tie') : team(F.margin > 0 ? g.home_team : g.away_team) + ' by ' + Math.abs(F.margin)) + ', total ' + F.total + ').' + settle + '</p>' + teamsBlock : teamsBlock);
    }
    if (TB.status !== 'ok' || !TB.forecast) return open('<p class="sp-muted">No forecast for this game: one of the teams has no rated games yet.</p>' + teamsBlock);
    const fc = TB.forecast, E = fc.expected, BL = fc.blend || {};
    const pairText = '<p class="sp-tb-lead"><b>' + team(g.away_team) + ' ' + pct0(fc.win.away) + '</b> · <b>' + team(g.home_team) + ' ' + pct0(fc.win.home) + '</b> to win' + (fc.win.draw != null ? ' · draw ' + pct0(fc.win.draw) : fc.win.tie > 0.001 ? ' · tie ' + pct(fc.win.tie) : '') +
      '. Expected ' + team(g.away_team) + ' ' + escape(f1(E.away_points)) + ', ' + team(g.home_team) + ' ' + escape(f1(E.home_points)) + ' (' + (Math.abs(E.home_margin) < 0.05 ? 'even' : team(E.home_margin > 0 ? g.home_team : g.away_team) + ' by ' + escape(f1(Math.abs(E.home_margin)))) + ', total ' + escape(f1(E.total)) + ').</p>';
    const how = fc.mode === 'market'
      ? 'Starts from the ' + (fc.market && fc.market.source === 'nflverse' ? 'closing' : 'sportsbooks’') + ' spread and total' + (BL.margin > 0 || BL.total > 0
        ? ', moved ' + Math.round((BL.margin || 0) * 100) + '% (margin) and ' + Math.round((BL.total || 0) * 100) + '% (total) toward the team ratings' + (BL.tested ? ', the share that helped on earlier games.' : '; a small default, not yet tested (needs 200+ lined games).')
        : '; on earlier games the team ratings added nothing to them, so the books’ numbers stand.')
      : 'No spread or total is stored for this game yet, so this comes from the team ratings alone.';
    const ro = fc.ratings_only || {};
    const notes = [
      how + ' Team ratings alone say ' + (Math.abs(ro.margin) < 0.05 ? 'even' : team(ro.margin > 0 ? g.home_team : g.away_team) + ' by ' + escape(f1(Math.abs(ro.margin)))) + ', total ' + escape(f1(ro.total)) + '.',
      fc.rest && (fc.rest.home != null || fc.rest.away != null) ? 'Rest: ' + team(g.away_team) + ' ' + (fc.rest.away == null ? 'first game of the season' : fc.rest.away + ' day' + (fc.rest.away === 1 ? '' : 's')) + ', ' + team(g.home_team) + ' ' + (fc.rest.home == null ? 'first game of the season' : fc.rest.home + ' day' + (fc.rest.home === 1 ? '' : 's')) + (fc.rest_edge && check.params && check.params.rest ? '; the rest edge is counted (it helped on earlier games).' : '.') : '',
      fc.early ? '<span class="sp-model-warn">Early in the season: few games this year, so the ranges are widened.</span>' : '',
      fc.mode === 'market' && check.sd && check.sd.market && check.sd.market.borrowed ? 'How far results land from the books’ lines has not been measured for ' + leagueName(lg) + ' yet (the line archive is new), so the ratings’ wider spread is used and chances lean toward 50%.' : '',
    ].filter(Boolean).map((t) => '<p class="sp-muted">' + t + '</p>').join('');
    return open(pairText + notes +
      '<h6>Check a bet</h6><div data-sp-part="tb-form">' + tbFormHtml(lg) + '</div>' +
      '<h6>Win by X or more</h6>' + tbWinBySvg(fc, g, TB.kalshi, lg) +
      (TB.margin_bands ? '<h6>Winning margin</h6>' + tbBandsHtml(TB, g) : '') +
      (TB.ranges ? '<h6>Score ranges</h6>' + tbRangesHtml(TB, g, lg) : '') +
      (TB.kalshi ? '<h6>Kalshi vs the model</h6>' + tbKalshiHtml(TB, g) : '') +
      (TB.venues ? '<h6>Kalshi and Polymarket vs the model</h6>' + tbVenuesHtml(TB) : '') +
      '<h6>Lines</h6>' + tbLadderHtml(TB, lg) + teamsBlock +
      '<p class="sp-note">A forecast, not a promise. The model rates each team’s offense and defense from final scores (this season and last), adds home edge, and turns the expected margin and total into chances for every whole-number result, with the shape learned from past games (NBA has no ties; NFL lands on 3 and 7 more often). “Passed the check” means 300+ held-out games and chances off by 3 points or less (or no more than luck allows). Injuries and rest decisions are not in the data; the books’ line usually knows about them, which is why the model starts from it. Nothing is placed.</p>');
  }
  // Team model's win chance on a board row.
  function teamWinHtml(g) {
    const w = g.team_win;
    if (!w || !(w.home >= 0) || !(w.away >= 0)) return '';
    const fav = w.home >= w.away ? g.home_team : g.away_team, p = Math.max(w.home, w.away);
    // Soccer: the three outcomes, away / draw / home.
    if (w.draw != null) return '<span class="sp-twin" title="Team model’s chance: away win, draw, home win (90 minutes)">' + team(g.away_team) + ' ' + Math.round(w.away * 100) + '% · Draw ' + Math.round(w.draw * 100) + '% · ' + team(g.home_team) + ' ' + Math.round(w.home * 100) + '%</span>';
    return '<span class="sp-twin" title="Team model’s chance to win">' + team(fav) + ' ' + Math.round(p * 100) + '%</span>';
  }
  // The team model's check in the side card: one folded row per kind of bet.
  function teamModelCard(src) {
    const T = src.team_model;
    if (!T) return '';
    if (T.status !== 'ok') return '<div class="sp-source sp-model sp-tmodel"><h3>Team bets check</h3><p class="sp-muted">The team model has not been fitted yet; the next daily data run fits it.</p></div>';
    const names = { moneyline: 'Who wins', spread: 'Spread', win_by: 'Win by X+', total: 'Game total', team_total: 'Team totals' };
    const keys = Object.keys(names).filter((k) => T.markets[k]);
    const passed = keys.filter((k) => T.markets[k].status === 'validated').length;
    const rows = keys.map((k) => {
      const m = T.markets[k], B = m.baseline;
      return '<li><details class="sp-model-stat"><summary><span class="sp-model-name">' + escape(names[k]) + '</span><span class="sp-model-verdict">' + tbBadge(m) + '</span></summary><div class="sp-model-body">' +
        '<span>' + escape(tbCheckText(m)) + (m.slope != null ? ' Calibration slope ' + escape(m.slope.toFixed(2)) + ' (1 is ideal; above 1 means the chances were too timid).' : '') + '</span>' +
        (B && B.n ? '<span class="sp-muted">Score on ' + Number(B.n).toLocaleString('en-US') + ' games (lower is better): model ' + escape(B.model == null ? '—' : B.model.toFixed(4)) + ', ' + escape(B.name || 'baseline') + ' ' + escape(B.baseline == null ? '—' : B.baseline.toFixed(4)) + '.</span>' : '') +
        reliabilitySvg(m.reliability, names[k]) + '</div></details></li>';
    }).join('');
    const H = T.held_out, MM = (H && H.mean_miss) || {};
    return '<div class="sp-source sp-model sp-tmodel"><h3>Team bets check</h3><p class="sp-model-tally">' + passed + ' of ' + keys.length + ' kinds of bet passed.</p><ul class="sp-model-list">' + rows + '</ul>' +
      '<p class="sp-note">Fitted on earlier seasons, then scored on ' + (H ? Number(H.games).toLocaleString('en-US') + ' later games' + (H.from ? ' from ' + escape(fmtDay(H.from)) + ' ' + escape(H.from.slice(0, 4)) : '') : 'later games') + ' it never saw' +
      (MM.margin != null ? '. Margins missed by ' + escape(f1(MM.margin)) + ' points on average' + (MM.market_margin != null ? ' (the books’ spread: ' + escape(f1(MM.market_margin)) + ')' : '') : '') +
      (MM.total != null ? ', totals by ' + escape(f1(MM.total)) + (MM.market_total != null ? ' (books: ' + escape(f1(MM.market_total)) + ')' : '') : '') + '. ' +
      (T.blend && T.blend.tested ? 'Ratings blended into the books’ numbers at ' + Math.round((T.blend.margin || 0) * 100) + '% (margin) and ' + Math.round((T.blend.total || 0) * 100) + '% (total), the share that helped.' : 'The blend toward ratings is a small untested default until 200+ games have a stored line.') +
      ' · ' + escape(T.version) + '.</p>' + liveRecordHtml(src.win_by_record) + '</div>';
  }
  // The live win-by record: forecasts frozen before each game, graded after.
  function liveRecordHtml(R) {
    if (!R) return '';
    if (!R.graded) return '<h4 class="sp-live-h">Live record</h4><p class="sp-muted">Forecasts are frozen before each game and graded after the final. ' + (R.pending ? R.pending + ' frozen so far, ' : '') + 'none graded yet.</p>';
    const W = R.winner || {}, B = R.bands || {}, G = R.ranges || {}, KA = R.kalshi;
    const verdict = R.status === 'beats_chance' ? 'Beating chance so far.' : R.status === 'no_edge' ? 'No edge over chance yet.' : 'Still collecting (100 games for a first read).';
    const b3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '—');
    const kLine = KA && KA.winner && KA.winner.n ? ' Kalshi on the same ' + KA.winner.n + ' games: model ' + b3(KA.winner.model_brier) + ', Kalshi ' + b3(KA.winner.kalshi_brier) + (KA.win_by && KA.win_by.n ? '; win-by markets (' + KA.win_by.n + '): model ' + b3(KA.win_by.model_brier) + ', Kalshi ' + b3(KA.win_by.kalshi_brier) : '') + ' (lower is better).' : '';
    const ladder = (R.ladder || []).filter((r) => r.n).map((r) => '<tr><td>' + escape(r.wins_by) + '</td><td class="sp-n">' + pct(r.model) + '</td><td class="sp-n">' + pct(r.actual) + '</td></tr>').join('');
    return '<h4 class="sp-live-h">Live record</h4><p class="sp-model-tally">' + R.graded + ' games graded since ' + escape(fmtDay(R.since)) + '. ' + escape(verdict) + '</p>' +
      '<p class="sp-muted">Favorite won ' + pct(W.favorite_won) + ' (model said ' + pct(W.favorite_chance) + '); win Brier ' + b3(W.brier) + ' vs 0.250 for a coin. Chance on the band that happened ' + pct(B.chance_on_actual) + ' (even split ' + pct(B.even_split) + '). Finals inside the 50% range ' + pct(G.in50) + ', the 80% range ' + pct(G.in80) + '. Margin missed by ' + escape(f1(R.margin_miss)) + (R.line_miss != null ? ' (books’ spread ' + escape(f1(R.line_miss)) + ')' : '') + '.' + escape(kLine) + '</p>' +
      (ladder ? '<details class="sp-model-stat"><summary><span class="sp-model-name">Win by X+: said vs happened</span></summary><div class="sp-model-body"><table class="sp-table sp-tb-table" data-nosort><thead><tr><th>Wins by</th><th class="sp-n">Model said</th><th class="sp-n">Happened</th></tr></thead><tbody>' + ladder + '</tbody></table></div></details>' : '');
  }

  // ---- Player search and game log ---------------------------------------
  function resultsHtml(lg) {
    const L = league(lg);
    if (L.searchErr) return errorBox(L.searchErr, 'search');
    if (!L.results) return '';
    if (!L.results.players.length) return boardTeams(lg, L.query) ? '' : '<p class="sp-muted">No stored player matches “' + escape(L.query) + '”.</p>';
    return '<ul class="sp-results">' + L.results.players.map((p) =>
      '<li>' + playerLink(lg, p) + ' <span class="sp-muted">' +
      escape([p.position, p.team ? String(p.team).toUpperCase() : null, p.last_season].filter(Boolean).join(' · ')) + '</span></li>').join('') + '</ul>';
  }
  // The averages table and game log, limited to one stat set (Main, Combos,
  // More or All). Repainted alone when the set or "show all" changes.
  function playerTablesHtml(lg) {
    const L = league(lg), P = L.player;
    if (!P) return '';
    const cols = P.stats.concat(P.context_stats).filter((st) => inSet(st, L.logSet));
    const summary = seg('data-sp-logset', SET_CHOICES, L.logSet, 'Stats shown in the averages and game log') + '<div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Stat</th><th class="sp-n">Last 5</th><th class="sp-n">Last 10</th><th class="sp-n">Last 20</th><th class="sp-n">Last 50</th><th class="sp-n" title="Average over this season and last. Older games count only in Last 20 and Last 50.">This and last season</th><th class="sp-n">Median</th><th class="sp-n">Low – high</th><th class="sp-n">Games</th></tr></thead><tbody>' +
      cols.map((st) => {
        const s = P.summaries[st] || {};
        return '<tr' + (P.stats.indexOf(st) >= 0 ? ' class="sp-key"' : '') + '><td>' + escape(label(st)) + '</td><td class="sp-n">' + num(s.last5) + '</td><td class="sp-n">' + num(s.last10) + '</td><td class="sp-n">' + num(s.last20) + '</td><td class="sp-n">' + num(s.last50) + '</td><td class="sp-n">' + num(s.average) +
          '</td><td class="sp-n">' + num(s.median) + '</td><td class="sp-n">' + (s.games ? num(s.low) + ' – ' + num(s.high) : '—') + '</td><td class="sp-n">' + num(s.games) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    const logCols = cols.filter((st) => st !== 'minutes');
    const logGames = L.logAll ? P.games : P.games.slice(0, LOG_ROWS);
    // NFL: offensive snaps and the share of the team's snaps (nflverse).
    const snapsCol = lg === 'nfl' && P.games.some((r) => r.snaps != null);
    const snapText = (r) => r.snaps == null ? '—' : num(r.snaps) + (r.snap_pct != null ? ' <span class="sp-muted">' + Math.round(r.snap_pct * 100) + '%</span>' : '');
    const log = P.games.length ? '<div class="sp-table-wrap"><table class="sp-table sp-log"><thead><tr><th>Date</th><th>Game</th>' + (hasMinutes(lg) ? '<th class="sp-n">Min</th>' : '') + (snapsCol ? '<th class="sp-n" title="Offensive snaps and share of the team\'s snaps">Snaps</th>' : '') +
      logCols.map((st) => '<th class="sp-n" title="' + escape(label(st)) + '">' + escape(SHORT[st] || st) + '</th>').join('') + '</tr></thead><tbody>' +
      logGames.map((r) => '<tr' + (r.played ? '' : ' class="sp-dnp"') + '><td>' + escape(fmtDay(r.date)) + ' <span class="sp-muted">' + escape(String(r.date).slice(0, 4)) + '</span></td><td>' + (r.home ? 'vs ' : '@ ') + team(r.opponent) +
        (r.week != null ? ' <span class="sp-muted">' + (r.season_type === 'POST' ? 'playoffs' : 'wk ' + escape(r.week)) + '</span>' : '') + (resultHtml(r) ? ' ' + resultHtml(r) : '') + (r.played ? '' : ' <span class="sp-muted">did not play' + (r.dnp_reason ? ': ' + escape(String(r.dnp_reason).toLowerCase()) : '') + '</span>') + '</td>' +
        (hasMinutes(lg) ? '<td class="sp-n">' + num(r.minutes) + '</td>' : '') + (snapsCol ? '<td class="sp-n">' + snapText(r) + '</td>' : '') +
        logCols.map((st) => '<td class="sp-n">' + num(r.stats[st]) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' +
      (P.games.length > logGames.length ? '<button type="button" class="sp-btn sp-more" data-sp-logall>Show all ' + P.games.length + ' games</button>' : '')
      : '<p class="sp-muted">No games stored for this player.</p>';
    return summary + '<h5>Game log' + (P.total_games > logGames.length ? ' (latest ' + logGames.length + ' of ' + P.total_games + ')' : '') + '</h5>' + log;
  }
  // No forecast for any stat: one line per reason, not one per stat (there
  // are a dozen modeled stats, usually all missing for the same reason).
  function fcNoneHtml(stats, F, lg) {
    const groups = new Map();
    for (const st of stats) {
      const why = modelReason(F.forecasts[st] || {}, lg);
      if (!groups.has(why)) groups.set(why, []);
      groups.get(why).push(label(st));
    }
    const items = [...groups].map(([why, names]) => '<li><b>' + escape(groups.size === 1 && names.length > 2 ? 'All ' + names.length + ' modeled stats' : names.join(', ')) + '</b> <span class="sp-muted">' + escape(why) + '</span></li>');
    return '<ul class="sp-fc-none">' + items.join('') + '</ul>';
  }
  // The player's listing on the latest ESPN injury report for the next game,
  // and the regular teammates listed out (NBA forecasts count their minutes).
  function availHtml(P) {
    const a = P.availability, F = P.forecast;
    if (!a) return '';
    // NFL: the official injury report and roster status the daily job stores,
    // shown even when ESPN's report cannot be read.
    const nfl = officialHtml(a);
    if (a.state !== 'ok') return '<p class="sp-avail' + (nfl && (a.out || a.unsure) ? ' sp-model-warn' : ' sp-muted') + '">' + (nfl ? 'ESPN injury report' : 'Injury report') + ': ' + (a.state === 'stale' ? 'the latest copy is out of date' : 'not available right now') + '.' + nfl + '</p>';
    // NBA since 2026-12-22: the league's own report wins where it lists him.
    const nbaReport = a.official_report === 'read';
    const own = a.status === 'not listed' ? 'Not listed on the latest ESPN injury report' + (nbaReport ? " or the NBA's official report" : '')
      : a.status_source === 'nba_official' ? 'Listed <b>' + escape(a.status) + "</b> on the NBA's official injury report" + (a.official_reason || a.detail ? ' (' + escape(a.official_reason || a.detail) + ')' : '') + (a.espn_status && a.espn_status !== a.status ? '; ESPN: ' + escape(a.espn_status) : '')
      : 'Listed <b>' + escape(a.status) + '</b> on the ESPN injury report' + (a.detail ? ' (' + escape(a.detail) + ')' : '');
    // NBA entries carry usual minutes; NFL entries targets and carries.
    const withMin = F && F.teammates_out && F.teammates_out.length;
    const nflOut = withMin && F.teammates_out.every((p) => p.minutes == null);
    const names = withMin ? F.teammates_out.map((p) => escape(p.name) + (nflOut ? ' (' + f1(p.targets) + ' targets, ' + f1(p.carries) + ' carries)' : ' (' + num(p.minutes) + ' min)')) : (a.teammates_out || []).map(escape);
    const tm = names.length ? ' Teammates listed out: ' + names.join(', ') + (withMin ? (nflOut ? ' a game as regulars.' : ', usual minutes a game.') : '.') : '';
    return '<p class="sp-avail' + (a.out || a.unsure ? ' sp-model-warn' : ' sp-muted') + '">' + own + '.' + nfl + tm + '</p>';
  }
  // Sleeper (free fantasy API): who is listed, practice, depth, fantasy adds,
  // and lines where the news came before PrizePicks or the books moved.
  // Context only; it never changes a pick.
  const SLEEPER_LINK = '<a href="https://sleeper.com" target="_blank" rel="noopener">Sleeper</a>';
  function slKind(k) { return { injury: 'injury', practice: 'practice', depth: 'depth chart', team: 'team', status: 'status' }[k] || escape(k || ''); }
  function slVal(v) { return v == null || v === '' ? 'none' : escape(String(v)); }
  function sleeperTagHtml(p) {
    const t = p && p.sleeper;
    if (!t) return '';
    const bits = [];
    if (t.injury) bits.push('<b>' + escape(t.injury) + '</b>');
    if (t.practice) bits.push('practice ' + escape(t.practice));
    if (t.depth) bits.push('depth ' + escape(t.depth));
    if (t.adds_24h || t.drops_24h) bits.push('fantasy +' + num(t.adds_24h || 0) + ' / −' + num(t.drops_24h || 0) + ' in 24h');
    if (t.change) bits.push(slKind(t.change.kind) + ': ' + slVal(t.change.from) + ' → ' + slVal(t.change.to));
    const lag = t.news_before_books;
    const warn = lag ? ' <span class="sp-badge sp-badge-review" title="Sleeper had news on ' + escape(lag.about) + ' before ' + (lag.pp_lag && lag.books_lag ? 'PrizePicks and the books' : lag.pp_lag ? 'PrizePicks' : 'the books') + ' moved this line">News before line moved</span>' : '';
    return bits.length || warn ? '<p class="sp-note sp-sleeper-tag">Sleeper: ' + bits.join(' · ') + warn + '</p>' : '';
  }
  // One book far from the other books on this player and stat while our
  // model sides with them (lib/sports/outlier-book.mjs, 2026-12-11).
  function outlierTagHtml(p) {
    const t = p && p.outlier_book;
    if (!t) return '';
    const where = (t.side === 'over' ? 'More' : 'Less') + ' than ' + num(t.line) + ' at ' + escape(t.book_name || t.book || '');
    const odds = t.price_kind === 'pickem' ? pct(t.chance) + ' vs ' + pct(t.need) + ' needed' : bbAm(t.price) + ' · ' + pct(t.chance) + ' at the consensus';
    const side = t.same_side === false ? ' <span class="sp-badge sp-badge-review" title="The outlier bet points the other way from this pick">Other side</span>' : '';
    const check = t.tier === 'check_line' ? ' <span class="sp-badge sp-badge-review" title="That book has not moved this line for 2+ hours while the others did">Check the line</span>' : '';
    return '<p class="sp-note sp-outlier-tag">Outlier book: ' + where + ' · other ' + num(t.others) + ' books land near ' + num(t.consensus) + (t.model_mean != null ? ' · model ' + num(t.model_mean) : '') + ' · ' + odds + side + check + '</p>';
  }
  function sleeperChangesHtml(list) {
    return '<ul>' + list.map((c) => '<li>' + (c.name ? '<b>' + escape(c.name) + '</b> · ' : '') + slKind(c.kind) + ': ' + slVal(c.from) + ' → ' + slVal(c.to) + ' <small class="sp-muted">' + escape(fmtWhen(c.news_utc || c.seen_utc, zone())) + '</small></li>').join('') + '</ul>';
  }
  function sleeperLagsHtml(list) {
    return '<ul>' + list.map((L) => {
      const n = L.news || {}, A = L.after || {};
      const behind = [L.pp_lag ? 'PrizePicks line ' + num(L.pp_line) + ' not moved' : '', L.books_lag ? 'books' + (L.books_line != null ? ' ' + num(L.books_line) : '') + ' not moved' : ''].filter(Boolean).join(', ');
      const later = A.pp_moved_utc ? '; PrizePicks moved to ' + num(A.pp_line) + ' at ' + escape(fmtWhen(A.pp_moved_utc, zone())) : A.pulled ? '; PrizePicks pulled it' : '';
      return '<li><b>' + escape(label(L.stat || '')) + '</b>' + (L.role === 'teammate' ? ' (teammate news: ' + escape(n.name || '') + ')' : '') + ': ' + slKind(n.kind) + ' → ' + slVal(n.to) +
        ' at ' + escape(fmtWhen(n.news_utc || L.flagged_utc, zone())) + (behind ? '; ' + behind : '') + later + aiNoteHtml(L.ai_note) + '</li>';
    }).join('') + '</ul>';
  }
  function sleeperPlayerHtml(P) {
    const S = P && P.sleeper;
    if (!S) return '';
    if (S.state !== 'ok') return '<p class="sp-muted sp-sleeper">' + SLEEPER_LINK + ': this player is not matched to a Sleeper listing.</p>';
    const parts = [S.inj ? 'listed <b>' + escape(S.inj) + '</b>' + (S.part ? ' (' + escape(S.part) + ')' : '') + (S.inj_start ? ' since ' + escape(S.inj_start) : '') : 'not listed injured'];
    if (S.practice) parts.push('practice: ' + escape(S.practice) + (S.practice_desc ? ' (' + escape(S.practice_desc) + ')' : ''));
    if (S.depth_pos && S.depth_order != null) parts.push('depth chart ' + escape(S.depth_pos) + num(S.depth_order));
    if (S.trending) parts.push('fantasy adds ' + num(S.trending.adds_24h) + ', drops ' + num(S.trending.drops_24h) + ' in 24h');
    if (S.news_utc) parts.push('news ' + escape(fmtWhen(S.news_utc, zone())));
    return '<div class="sp-sleeper' + (S.news_before_books ? ' sp-model-warn' : '') + '"><p>' + SLEEPER_LINK + ': ' + parts.join(' · ') + '.' + (S.notes ? ' <span class="sp-muted">' + escape(S.notes) + '</span>' : '') + '</p>' +
      (S.news_before_books ? '<p><b>News before the line moved</b></p>' + sleeperLagsHtml(S.news_before_books) : '') +
      (S.changes ? '<details><summary>Sleeper changes (' + S.changes.length + ')</summary>' + sleeperChangesHtml(S.changes) + '</details>' : '') + '</div>';
  }
  function sleeperGameHtml(lg) {
    const G = league(lg).game, S = G && G.sleeper;
    if (!S) return '';
    const g = G.game;
    const teamsHtml = [g.away_team, g.home_team].map((t) => {
      const list = (S.listed && S.listed[t]) || [];
      return '<div><h6>' + team(t) + ' (' + list.length + ' listed)</h6>' + (list.length ? '<ul>' + list.map((p) => '<li>' + (p.player_id ? '<button type="button" class="sp-link" data-sp-player="' + escape(p.player_id) + '">' + escape(p.name) + '</button>' : escape(p.name)) +
        (p.pos ? ' · ' + escape(p.pos) : '') + ' · <b>' + escape(p.inj || 'no status') + '</b>' + (p.part ? ' (' + escape(p.part) + ')' : '') + (p.practice ? ' · practice ' + escape(p.practice) : '') + '</li>').join('') + '</ul>' : '<p class="sp-muted">Nobody listed.</p>') + '</div>';
    }).join('');
    const lags = S.news_before_books || [], changes = S.changes || [], movers = S.trending || [];
    return '<details class="sp-tb sp-sleeper"' + (lags.length ? ' open' : '') + '><summary>Sleeper news' + (lags.length ? ' · ' + lags.length + ' line' + (lags.length === 1 ? '' : 's') + ' behind the news' : '') + '</summary>' +
      (lags.length ? '<h6>News before the line moved</h6>' + sleeperLagsHtml(lags) : '') +
      '<div class="sp-sleeper-teams">' + teamsHtml + '</div>' +
      (changes.length ? '<h6>Changes in the last 48 hours</h6>' + sleeperChangesHtml(changes) : '') +
      (movers.length ? '<h6>Fantasy adds and drops, last 24 hours</h6><ul>' + movers.map((m) => '<li>' + escape(m.name) + ' · ' + team(m.team) + ' · +' + num(m.adds_24h) + ' / −' + num(m.drops_24h) + '</li>').join('') + '</ul>' : '') +
      '<p class="sp-note">From ' + SLEEPER_LINK + '’s free API' + (S.players_read_utc ? ', players read ' + escape(fmtWhen(S.players_read_utc, zone())) : '') + '. ' + escape(S.note || '') + '</p></details>';
  }
  // ---- Game-day weather (lib/sports/weather-splits.mjs, 2026-12-11) --------
  // The hourly scan's forecast for outdoor games (Open-Meteo models plus the
  // Weather Service), how rain, snow, wind and cold games went for both teams
  // and their players, and the measured NFL history. Context only.
  const WX_ORDER = ['normal', 'rain', 'snow', 'wind', 'wind_out', 'wind_in', 'cold', 'hot', 'indoors'];
  const wxSigned = (v) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v) : '—');
  const wxPct = (v) => (isNum(v) ? Math.round(v) + '%' : '—');
  function wxTagHtml(t) {
    return t && t.text ? '<span class="sp-tag sp-tag-wx" title="Game-day weather">' + escape(t.text) + '</span>' : '';
  }
  function wxForecastHtml(W) {
    const f = W.forecast;
    if (!f) return '';
    const bits = [(f.condition ? escape(f.condition) + ', ' : '') + wxPct(f.rain_chance) + ' chance of rain' + (isNum(f.precip_in) && f.precip_in > 0 ? ' (' + num(f.precip_in) + ' in)' : '')];
    if (isNum(f.snow_in) && f.snow_in > 0) bits.push('snow ' + num(f.snow_in) + ' in');
    if (isNum(f.wind_mph)) bits.push('wind ' + num(f.wind_mph) + ' mph' + (isNum(f.gust_mph) ? ', gusts ' + num(f.gust_mph) : ''));
    if (isNum(f.temp_f)) bits.push(num(f.temp_f) + '°F' + (isNum(f.feels_f) && f.feels_f !== f.temp_f ? ' (feels ' + num(f.feels_f) + '°F)' : ''));
    const src = (W.sources || []).map((s) => escape(s.label) + ' ' + wxPct(s.rain_chance)).join(' · ');
    return '<p><b>At game time:</b> ' + bits.join(' · ') + '.' + (src ? ' <span class="sp-muted">Rain chance by source: ' + src + (f.agreement ? ' (' + escape(f.agreement) + ')' : '') + '.</span>' : '') + '</p>';
  }
  function wxTeamsHtml(teams, focus) {
    if (!teams || !teams.length) return '';
    const keys = WX_ORDER.filter((k) => teams.some((t) => t.splits && t.splits[k]));
    if (!keys.length) return '';
    const rows = [];
    teams.forEach((t) => keys.forEach((k) => {
      const s = t.splits && t.splits[k];
      if (!s) return;
      const hit = (focus || []).indexOf(k) >= 0;
      rows.push('<tr' + (hit ? ' class="sp-wx-focus"' : '') + '><td>' + team(t.team) + '</td><td>' + escape(s.label || k) + (s.few ? ' <small class="sp-muted">few</small>' : '') + '</td><td class="sp-n">' + num(s.games) + '</td><td class="sp-n">' + num(s.record) + '</td>' +
        '<td class="sp-n">' + num(s.points_for) + '</td><td class="sp-n">' + num(s.points_against) + '</td><td class="sp-n">' + escape(wxSigned(s.vs_closing_total)) + '</td><td class="sp-n">' + num(s.over_under) + '</td><td class="sp-n">' + num(s.ats) + '</td></tr>');
    }));
    return '<h6>How both teams did by weather' + (teams[0] && teams[0].seasons ? ' <small class="sp-muted">' + escape(teams[0].seasons) + '</small>' : '') + '</h6>' +
      '<div class="sp-table-wrap"><table class="sp-table sp-wx-table" data-nosort><thead><tr><th>Team</th><th>Games</th><th class="sp-n">N</th><th class="sp-n">W-L</th><th class="sp-n" title="Points (runs, goals) scored a game">For</th><th class="sp-n">Against</th><th class="sp-n" title="Final total minus the closing total, games with a posted total">Vs total</th><th class="sp-n">O-U</th><th class="sp-n" title="Against the closing spread">ATS</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>' +
      (teams[0] && teams[0].note ? '<p class="sp-note">' + escape(teams[0].note) + '</p>' : '');
  }
  function wxPlayerRowsHtml(p, keys) {
    const stats = (p.stats || []).slice(0, 4);
    return keys.filter((k) => p.splits && p.splits[k]).map((k) => {
      const s = p.splits[k];
      return '<tr><td>' + escape(s.label || k) + (s.few ? ' <small class="sp-muted">few</small>' : '') + '</td><td class="sp-n">' + num(s.games) + '</td>' +
        stats.map((st) => '<td class="sp-n">' + num(s.avg && s.avg[st]) + (s.vs_normal && isNum(s.vs_normal[st]) ? ' <small class="' + (s.vs_normal[st] < 0 ? 'sp-neg' : 'sp-pos') + '">' + escape(wxSigned(s.vs_normal[st])) + '</small>' : '') + '</td>').join('') + '</tr>';
    }).join('');
  }
  function wxPlayerTableHtml(p, keys) {
    const stats = (p.stats || []).slice(0, 4);
    const body = wxPlayerRowsHtml(p, keys);
    if (!body) return '<p class="sp-muted">No stored games of that kind.</p>';
    return '<div class="sp-table-wrap"><table class="sp-table sp-wx-table" data-nosort><thead><tr><th>Games</th><th class="sp-n">N</th>' + stats.map((st) => '<th class="sp-n" title="' + escape(label(st)) + ' a game; small: against his normal outdoor games">' + escape(SHORT[st] || st) + '</th>').join('') + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }
  function wxGamePlayersHtml(lg) {
    const L = league(lg), X = L.gwx;
    if (!X || X.id !== L.gameId) return '';
    if (X.err) return errorBox(X.err, 'game-weather');
    if (!X.data) return '<p class="sp-loading">Loading players’ weather games…</p>';
    const D = X.data, focus = (D.focus && D.focus.length) ? D.focus : ['rain', 'wind', 'cold'];
    const keys = ['normal'].concat(focus);
    const teams = Object.keys(D.players || {});
    if (!teams.length) return '<p class="sp-muted">No current players to compare.</p>';
    return '<h6>Key players in games like this one</h6><p class="sp-muted">Each player’s average in his normal outdoor games, then in ' + escape(focus.map((k) => (k === 'wind' ? 'windy' : k)).join(', ')) + ' games; small numbers are the gap to normal.</p>' +
      teams.map((t) => '<div class="sp-wx-team"><h6>' + team(t) + '</h6>' + D.players[t].map((p) => '<details class="sp-wx-player"><summary>' + escape(p.name) + ' <span class="sp-muted">' + escape(p.position || '') + (p.seasons ? ' · ' + escape(p.seasons) : '') + '</span></summary>' + wxPlayerTableHtml(p, keys) + '<p><button type="button" class="sp-link" data-sp-wx-player="' + escape(p.player_id) + '">Open ' + escape(p.name) + '’s page</button></p></details>').join('') + '</div>').join('');
  }
  function weatherGameHtml(lg) {
    const L = league(lg), G = L.game, W = G && G.weather;
    if (!W || W.state === 'indoors') return '';
    const f = W.forecast;
    const head = W.state === 'graded' ? 'after the game' : W.state === 'none' ? 'not read yet' : f ? [f.flags && f.flags.snow ? 'snow' : f.flags && f.flags.wet ? 'rain ' + wxPct(f.rain_chance) : isNum(f.rain_chance) && f.rain_chance >= 30 ? 'rain chance ' + wxPct(f.rain_chance) : '', f.flags && f.flags.windy ? 'wind ' + num(f.wind_mph) + ' mph' : '', f.flags && f.flags.cold ? num(isNum(f.feels_f) ? f.feels_f : f.temp_f) + '°F' : ''].filter(Boolean).join(', ') || 'nothing notable' : '';
    const alerts = (W.alerts || []).length ? '<ul class="sp-wx-alerts">' + W.alerts.map((a) => { const h = String(a.headline || ''), same = h.indexOf(a.event || '') === 0; return '<li><b>' + escape(a.event) + '</b>' + (same ? escape(h.slice(String(a.event || '').length)) : (h ? ' · ' + escape(h) : '')) + (a.ends && !/until/i.test(h) ? ' <small class="sp-muted">until ' + escape(fmtWhen(a.ends, zone())) + '</small>' : '') + '</li>'; }).join('') + '</ul>' : '';
    const wt = W.weather_total ? '<p><b>Weather-adjusted total:</b> ' + num(W.weather_total.adjusted_total) + ' against the closing ' + num(W.weather_total.closing_total) + ' <span class="sp-muted">(' + escape(W.weather_total.note || 'a history read, not a pick') + ')</span></p>' : '';
    // The forecast, alerts and adjusted total are drawn above, and the note below says weather stays out of the forecasts.
    const shown = ['Game window', 'Weather Service alert', 'Weather-adjusted total', 'Player and team forecasts'];
    const lines = (W.read || []).filter((x) => !shown.some((w) => String(x).indexOf(w) === 0));
    const read = lines.length ? '<ul class="sp-wx-read">' + lines.map((x) => '<li>' + escape(x) + '</li>').join('') + '</ul>' : '';
    const links = W.links ? '<p class="sp-note">' + [W.links.weather_service ? '<a href="' + escape(W.links.weather_service) + '" target="_blank" rel="noopener">Weather Service forecast</a>' : '', W.links.windy ? '<a href="' + escape(W.links.windy) + '" target="_blank" rel="noopener">Windy</a>' : ''].filter(Boolean).join(' · ') +
      (W.read_at ? ' · read ' + escape(fmtWhen(W.read_at, zone())) : '') + (W.trend && W.trend.changes ? ' · forecast changed ' + num(W.trend.changes) + ' time' + (W.trend.changes === 1 ? '' : 's') : '') + '</p>' : '';
    const loud = W.state === 'ok' && head && head !== 'nothing notable';
    return '<details class="sp-matchup sp-wx"' + (loud || (W.alerts || []).length ? ' open' : '') + '><summary>Weather' + (head ? ' · ' + escape(head) : '') + ((W.alerts || []).length ? ' · ' + escape(W.alerts[0].event) : '') + '</summary>' +
      wxForecastHtml(W) + alerts + wt + read + wxTeamsHtml(W.teams, W.focus) + '<div data-sp-part="game-weather">' + wxGamePlayersHtml(lg) + '</div>' + links +
      '<p class="sp-note">No forecast reads this rain or snow forecast (MLB’s player model reads only ballpark temperature and wind); this is context. Forecasts: Open-Meteo models and the National Weather Service, read hourly from a week before (MLB 3 days, soccer 4).</p></details>';
  }
  function loadGameWeather(page, lg, id) {
    const L = league(lg);
    L.gwx = { id, data: null, err: null };
    api('weather', { sport: lg, game: id }).then((data) => { if (L.gwx && L.gwx.id === id) L.gwx.data = data; }, (err) => { if (L.gwx && L.gwx.id === id) L.gwx.err = err; })
      .then(() => { if (state.page === page && L.gameId === id) paint(page, 'game-weather', wxGamePlayersHtml(lg)); });
  }
  function loadPlayerWeather(page, lg) {
    const L = league(lg), id = L.playerId;
    if (!id || (L.pwx && L.pwx.id === id && (L.pwx.pending || L.pwx.data))) return;
    L.pwx = { id, data: null, err: null, pending: true };
    api('weather', { sport: lg, player: id }).then((data) => { if (L.pwx && L.pwx.id === id) L.pwx.data = data; }, (err) => { if (L.pwx && L.pwx.id === id) L.pwx.err = err; })
      .then(() => { if (L.pwx && L.pwx.id === id) L.pwx.pending = false; if (state.page === page && L.playerId === id && L.ptab === 'weather') paint(page, 'ptab', playerTabHtml(lg, 'weather')); });
  }
  function weatherTabHtml(lg) {
    const L = league(lg), X = L.pwx;
    if (!X || X.id !== L.playerId || X.pending) return '<p class="sp-loading">Loading his weather games…</p>';
    if (X.err) return errorBox(X.err, 'player-weather');
    const D = X.data;
    if (D.state === 'off' || D.state === 'indoors') return '<p class="sp-muted">' + escape(D.message || '') + '</p>';
    if (D.state === 'not_found' || !D.player) return '<p class="sp-muted">No stored games to sort by weather.</p>';
    const P = D.player, keys = WX_ORDER.filter((k) => P.splits && P.splits[k]);
    if (!keys.length) return '<p class="sp-muted">None of his stored games has a weather read yet.</p>';
    const M = D.measured;
    const R = M && M.stats && M.stats.rain;
    const hist = R && R.pass_yds && R.rush_yds ? '<p class="sp-note">Across the league since ' + escape(M.from) + ', in ' + num(R.pass_yds.n) + ' rain games both teams together threw for about ' + num(Math.round(Math.abs(R.pass_yds.mean))) + ' fewer yards and ran for about ' + num(Math.round(Math.abs(R.rush_yds.mean))) + ' more than their season averages.</p>' : '';
    return '<h5>' + escape(P.name) + ' by weather' + (P.seasons ? ' <small class="sp-muted">' + escape(P.seasons) + '</small>' : '') + '</h5>' + wxPlayerTableHtml(P, keys) +
      '<p class="sp-note">Averages in games he played; small numbers are the gap to his normal outdoor games. ' + escape(P.note || '') + ' Splits of under 3 games are marked few. The model’s forecast does not read rain or snow (MLB’s reads ballpark temperature and wind where that tested better).</p>' + hist;
  }
  // The official NFL report line and roster status (empty for NBA).
  function officialHtml(a) {
    const o = a && a.official;
    const off = o && o.state === 'ok' ? ' Official NFL report, week ' + escape(o.week) + ': ' + (o.game_status ? '<b>' + escape(o.game_status) + '</b>' : 'no game status yet') +
      (o.injury ? ' (' + escape(o.injury) + ')' : '') + (o.practice ? '; practice: ' + escape(o.practice) : '') + '.'
      : o && o.state === 'not_yet' ? ' Official NFL report: not filed for this game yet.' : '';
    const rs = a && a.roster_status;
    const roster = rs && rs.code !== 'ACT' ? ' Roster: <b>' + escape(rs.label) + '</b>' + (rs.code === 'DEV' ? ' (plays only if elevated for the game)' : '') + '.' : '';
    return off + roster;
  }
  // The next game's spread and total from this player's side, the NFL snap
  // share trend, and which forecasts use them (sports-model-4).
  function fcInputsHtml(P) {
    const F = P.forecast, g = F && F.game_lines;
    const fcs = P.stats.map((st) => [st, F && F.forecasts[st]]).filter(([, f]) => f && f.status === 'ok');
    const usedBy = (key) => fcs.filter(([, f]) => f[key] && f[key].applied).map(([st]) => label(st));
    const parts = [];
    if (g) {
      const m = Math.abs(g.team_margin), used = usedBy('game_lines');
      parts.push((g.team_margin > 0 ? 'Favored by ' + escape(f1(m)) : g.team_margin < 0 ? 'Underdog by ' + escape(f1(m)) : 'Pick’em') + ' · game total ' + escape(f1(g.total)) + ' · implied team total ' + escape(f1(g.team_total)) +
        ' <small>(' + escape(g.source === 'sportsbooks' || g.source === 'archive' ? 'sportsbooks’ median' : g.source === 'nflverse' ? 'nflverse' : g.source || 'stored') + ')</small>. ' +
        (used.length ? 'Used in the forecast for ' + escape(used.join(', ')) + '.' : 'Shown only; not used in these forecasts.'));
    }
    const snap = fcs.map(([, f]) => f.snap_trend).find((t) => t && t.recent != null);
    if (snap) {
      const used = usedBy('snap_trend');
      parts.push('Snap share: last 2 games ' + Math.round(snap.recent * 100) + '%, last 8 ' + Math.round(snap.longer * 100) + '%. ' + (used.length ? 'Used for ' + escape(used.join(', ')) + '.' : 'Shown only.'));
    }
    // First game back after missing 2+ of his team's games (sports-model-7).
    const back = fcs.map(([, f]) => f.return_from_absence).find(Boolean);
    if (back) {
      const used = usedBy('return_from_absence');
      const moves = fcs.filter(([, f]) => f.return_from_absence && f.return_from_absence.applied).map(([, f]) => f.return_from_absence.factor);
      const way = moves.every((x) => x < 1) ? 'lowered' : moves.every((x) => x > 1) ? 'raised' : 'adjusted';
      parts.push('First game back after missing ' + escape(back.games_missed) + ' of the team’s games. ' + (used.length ? 'Forecast ' + way + ' for ' + escape(used.join(', ')) + ' (measured on held-out games).' : 'Shown only; no change passed the model check for these stats.'));
    }
    // NFL: targets and carries of regulars listed out (sports-model-7).
    const vac = fcs.map(([, f]) => f.vacated).find(Boolean);
    if (vac) {
      const used = usedBy('vacated');
      parts.push('Regulars listed out hold ' + Math.round(vac.targets_share * 100) + '% of the team’s targets and ' + Math.round(vac.carries_share * 100) + '% of its carries. ' + (used.length ? 'Used for ' + escape(used.join(', ')) + '.' : 'Shown only; no change passed the model check for these stats.'));
    }
    // NFL: a ruled-out teammate's carries and targets handed to him, and a
    // starting quarterback read from his own starts (2026-12-29).
    const RD = fcs.filter(([, f]) => f.redistributed);
    if (RD.length) {
      const r = RD.map(([, f]) => f.redistributed).sort((a, b) => b.added - a.added)[0];
      parts.push('<span data-sp-handed>' + handedText(r) + ' Used for ' + escape(RD.map(([st]) => label(st)).join(', ')) + '.</span>');
    }
    const so = fcs.map(([, f]) => f.starts_only).find(Boolean);
    if (so) parts.push('<span data-sp-starts-only>' + startsText(so) + '</span>');
    // NFL: a short week or 12+ days off since the last game (sports-model-7).
    const rest = fcs.map(([, f]) => f.rest).find(Boolean);
    if (rest) {
      const used = usedBy('rest');
      parts.push((rest.short_week ? 'Short week' : 'Rested') + ' (' + escape(rest.days) + ' days since the last game). ' + (used.length ? 'Used for ' + escape(used.join(', ')) + '.' : 'Shown only; no change passed the model check for these stats.'));
    }
    const tc = fcs.map(([, f]) => f.team_context).find(Boolean);
    if (tc) {
      const used = fcs.filter(([, f]) => f.team_context?.efficiency?.applied || f.team_context?.pace_adjustment?.applied).map(([st]) => label(st));
      parts.push(teamContextText(tc) + ' ' + (used.length ? 'Used for ' + escape(used.join(', ')) + '.' : 'Shown as context; no adjustment passed the model check.'));
    }
    return parts.length ? '<p class="sp-muted sp-fc-inputs">' + parts.join(' ') + '</p>' : '';
  }
  function handedText(r) {
    const work = [r.carries > 0 ? f1(r.carries) + ' carries' : '', r.targets > 0 ? f1(r.targets) + ' targets' : ''].filter(Boolean).join(' and ');
    return escape((r.from || []).join(', ') || 'A teammate') + ' ruled out: about ' + escape(work) + ' of that work added to his usual role.';
  }
  function startsText(s) {
    return 'Listed as the starter, so his passing and rushing are projected only from games where he threw ' + escape(s.attempts) + ' or more passes (' + escape(s.games) + ' of them).';
  }
  function teamContextText(t) {
    const ratings = (x) => 'offense ' + escape(f1(x.offensive_rating)) + ', defense ' + escape(f1(x.defensive_rating)) + ', net ' + escape(f1(x.net_rating));
    return 'Team ratings: ' + escape(t.team.toUpperCase()) + ' ' + ratings(t.own) + '; ' + escape(t.opponent.toUpperCase()) + ' ' + ratings(t.opposing) +
      ' per 100 estimated possessions (lower defense is better). Pace ' + escape(f1(t.own.pace)) + ' / ' + escape(f1(t.opposing.pace)) + ', matchup ' + escape(f1(t.expected_pace)) +
      ' per 48 minutes. Last ' + escape(t.own.games) + ' / ' + escape(t.opposing.games) + ' complete games, pulled toward league average; through ' + escape(t.as_of_date) + '.';
  }
  // ---- Player page -----------------------------------------------------------
  // Clicking a player opens the player's page in place of the board (the address
  // carries ?player=, so the browser's Back button and shared links work): a
  // header with this season's numbers and the next game, then tabs.
  const PTABS = [['overview', 'Overview'], ['upcoming', 'Upcoming games'], ['charts', 'Charts'], ['range', 'Range'], ['lines', 'Line moves'], ['books', 'Books'], ['log', 'Game log'], ['opponents', 'Vs teams'], ['weather', 'Weather'], ['seasons', 'Seasons'], ['pick', 'Add a pick']];
  // The NBA plays indoors: no Weather tab.
  const ptabsFor = (lg) => (lg === 'nba' ? PTABS.filter(([k]) => k !== 'weather') : PTABS);
  const BACK_TO = { games: 'games', 'best-bets': 'rankings', players: 'player stats', teams: 'team stats', record: 'prop track record' };
  const KEY_BY_GROUP = {
    nba: ['points', 'rebounds', 'assists', 'threes', 'steals', 'blocks'],
    QB: ['passing_yards', 'passing_tds', 'completions', 'interceptions', 'rushing_yards'],
    RB: ['rushing_yards', 'carries', 'rushing_tds', 'receptions', 'receiving_yards'],
    WR: ['receptions', 'targets', 'receiving_yards', 'receiving_tds', 'rush_rec_yards'],
    TE: ['receptions', 'targets', 'receiving_yards', 'receiving_tds', 'rush_rec_yards'],
    mlbHit: ['hits', 'total_bases', 'runs', 'rbis', 'home_runs', 'walks', 'batter_strikeouts'],
    mlbPitch: ['pitcher_strikeouts', 'pitching_outs', 'hits_allowed', 'earned_runs', 'walks_allowed', 'pitches_thrown'],
    socG: ['saves', 'goals_conceded', 'fouls'],
    socOut: ['shots', 'shots_on_target', 'goals', 'assists', 'fouls', 'fouls_drawn'],
  };
  const MLB_PITCHER_POS = { P: 1, SP: 1, RP: 1 };
  const nflGroup = (pos) => { const p = String(pos || '').toUpperCase(); return p === 'QB' ? 'QB' : p === 'RB' || p === 'FB' || p === 'HB' ? 'RB' : p === 'TE' ? 'TE' : 'WR'; };
  function keyStats(P, lg) {
    const pos = String(P.player.position || (P.games[0] || {}).position || '').toUpperCase();
    // A two-way MLB player (pitches and hits) gets both lists, his main role first.
    // Both roles this log (Shohei Ohtani): three of each first, so the tiles show both.
    const both = lg === 'mlb' && P.games.some((g) => isNum(gv(g, 'plate_appearances')) && gv(g, 'plate_appearances') > 0) && P.games.some((g) => isNum(gv(g, 'batters_faced')) && gv(g, 'batters_faced') > 0);
    const H = KEY_BY_GROUP.mlbHit, Pi = KEY_BY_GROUP.mlbPitch;
    const pref = lg === 'nba' ? KEY_BY_GROUP.nba
      : both ? (MLB_PITCHER_POS[pos] ? Pi.slice(0, 3).concat(H.slice(0, 3), Pi.slice(3), H.slice(3)) : H.slice(0, 3).concat(Pi.slice(0, 3), H.slice(3), Pi.slice(3)))
      : lg === 'mlb' ? (MLB_PITCHER_POS[pos] ? Pi.concat(H) : H.concat(Pi))
      : lg === 'soccer' ? (pos === 'G' ? KEY_BY_GROUP.socG : KEY_BY_GROUP.socOut)
      : KEY_BY_GROUP[nflGroup(pos)];
    return pref.filter((st) => P.games.some((g) => g.played && isNum(gv(g, st))));
  }
  const playedGames = (P) => P.games.filter((g) => g.played);
  const latestSeason = (P) => (P.games.length ? P.games[0].season : null);
  const avgStat = (list, st) => avgOf(list.map((g) => gv(g, st)).filter(isNum));
  const resultHtml = (g) => (isNum(g.team_score) && isNum(g.opp_score)
    ? '<span class="sp-res ' + (g.team_score > g.opp_score ? 'is-w' : g.team_score < g.opp_score ? 'is-l' : '') + '">' + (g.team_score > g.opp_score ? 'W' : g.team_score < g.opp_score ? 'L' : 'T') + ' ' + g.team_score + '–' + g.opp_score + '</span>' : '');
  const rankTip = (r, n, what) => (r == null || !n ? '' : ' <small class="sp-rank" title="' + escape(what + ': ' + ord(r) + ' of ' + n + ' teams (1st = fewest)') + '">' + ord(r) + '</small>');
  const toughTag = (r, n) => (r == null || n < 6 ? '' : r <= Math.ceil(n / 5) ? ' <span class="sp-tag sp-tag-tough">tough</span>' : r > n - Math.ceil(n / 5) ? ' <span class="sp-tag sp-tag-soft">soft</span>' : '');
  function linesText(l) {
    if (!l) return '—';
    return (l.team_margin > 0 ? '−' + escape(fv(l.team_margin)) : l.team_margin < 0 ? '+' + escape(fv(-l.team_margin)) : 'PK') + ' · ' + escape(fv(l.total));
  }
  function playerTilesHtml(P, lg) {
    const season = latestSeason(P), list = playedGames(P).filter((g) => g.season === season);
    if (!list.length) return '';
    // The NBA Cup final does not count toward season totals (as on the
    // Player stats table); the last 5 and the bars keep every game played.
    const seasonList = list.filter((g) => !isCupFinal(lg, g)), cupOut = list.length - seasonList.length;
    const stats = keyStats(P, lg).slice(0, lg === 'nba' || lg === 'mlb' ? 6 : 5).concat(hasMinutes(lg) && list.some((g) => isNum(g.minutes)) ? ['minutes'] : []);
    return '<div class="sp-pp-tiles">' + stats.map((st) => {
      const a = avgStat(seasonList, st), l5 = avgStat(list.slice(0, 5), st), d = l5 != null && a != null ? l5 - a : null;
      const games = list.filter((g) => isNum(gv(g, st))).slice(0, 10);
      const recent = games.map((g) => gv(g, st));
      return '<div class="sp-pp-tile"><span class="sp-pp-tl">' + escape(label(st)) + '</span><b>' + escape(f1(a)) + '</b><span class="sp-pp-sub">Last 5 ' + escape(f1(l5)) +
        (d != null && Math.abs(d) >= 0.05 ? ' <small class="' + (d > 0 ? 'sp-pos' : 'sp-neg') + '">' + (d > 0 ? '▲' : '▼') + escape(f1(Math.abs(d))) + '</small>' : '') + '</span>' +
        // His last-20 spread and steady / swingy tag (probability ranges, 2026-12-11; the Range tab has the rest).
        ((R) => (R && (isNum(R.last20 && R.last20.sd) || (R.swing && R.swing.tag)) ? '<span class="sp-pp-sub">' + (isNum(R.last20 && R.last20.sd) ? 'SD ' + escape(f1(R.last20.sd)) + ' ' : '') + swingBadge(R.swing) + '</span>' : ''))(P.ranges && P.ranges[st]) +
        sparkSvg(recent, label(st), st, games) + '</div>';
    }).join('') + '</div><p class="sp-note sp-pp-note">' + escape(seasonLabel(lg, season)) + ' season averages over ' + seasonList.length + ' game' + (seasonList.length === 1 ? '' : 's') + ' played' + (cupOut ? ' (the NBA Cup final left out, as in the NBA’s season totals)' : '') + '. Bars: the last 10, green above their average.</p>';
  }
  function nextGameBoxHtml(P, lg) {
    const G = P.next_game, U = (P.upcoming || [])[0];
    if (!G) return '<div class="sp-pp-next"><span class="sp-muted">No upcoming game stored for the player’s team.</span></div>';
    const same = U && U.game_id === G.game_id;
    const team0 = P.forecast ? (P.forecast.home ? G.home_team : G.away_team) : P.player.team;
    const home = same ? U.home : G.home_team === team0;
    const opp = same ? U.opponent : home ? G.away_team : G.home_team;
    const chips = [];
    if (same && isNum(U.win_chance)) chips.push('Team win chance ' + pct0(U.win_chance));
    if (same && U.lines) chips.push(U.lines.team_margin > 0 ? 'Favored by ' + escape(fv(U.lines.team_margin)) : U.lines.team_margin < 0 ? 'Underdog by ' + escape(fv(-U.lines.team_margin)) : 'Pick’em');
    if (same && U.opponent_team) chips.push(team(opp) + ' ' + escape(U.opponent_team.record) + (U.opponent_team.last_season ? ' last season' : ''));
    if (same && U.vs) { const st = keyStats(P, lg)[0]; if (st) chips.push('Averages ' + escape(f1(U.vs.values[st])) + ' ' + escape(unitWord(st)) + ' vs ' + team(opp) + ' (' + U.vs.games + 'g)'); }
    return '<div class="sp-pp-next"><span class="sp-pp-tl">Next game</span><b>' + (home ? 'vs ' : '@ ') + team(opp) + '</b> <span class="sp-muted">' + escape(G.time_tbd ? fmtDay(G.local_date) + ' · time TBD' : fmtWhen(G.start_utc, zone())) + '</span>' +
      (chips.length ? '<span class="sp-pp-chips">' + chips.map((c) => '<span>' + c + '</span>').join('') + '</span>' : '') + '</div>';
  }
  // The model forecast for the next game (the table the old player panel had).
  function forecastBlockHtml(P, lg) {
    const F = P.forecast, G = P.next_game;
    if (!G) return '';
    if (!F) return '<h5>Model forecast for the next game</h5>' + availHtml(P) + sleeperPlayerHtml(P) + '<p class="sp-muted">The model has not been fitted yet.</p>';
    // Stats the model does not cover for this position share one row
    // instead of repeating the same sentence on each.
    const offPos = P.stats.filter((st) => (F.forecasts[st] || {}).reason === 'position');
    const fr = P.stats.map((st) => {
      const f = F.forecasts[st] || {};
      if (f.reason === 'position') return '';
      if (f.status !== 'ok') return '<tr><td>' + escape(label(st)) + '</td><td colspan="3" class="sp-muted sp-wrap">' + escape(modelReason(f, lg)) + '</td></tr>';
      return '<tr><td>' + escape(label(st)) + ' ' + qualityBadge(f.quality) + '</td><td class="sp-n"><b>' + escape(Number(f.mean).toFixed(1)) + '</b></td><td class="sp-n">' + escape(f.low) + ' – ' + escape(f.high) + (typeof f.range_tested === 'number' ? '<small class="sp-range-held" title="How often the 80% range held on games the model was not fitted on, against the chance the curve gave it there (whole-number ends can carry more than 80%)">held ' + pct(f.range_tested) + (typeof f.range_expected === 'number' ? ' of ' + pct(f.range_expected) + ' expected' : '') + '</small>' : '') + '</td><td class="sp-lines">' +
        (f.lines || []).map((x) => '<span>' + escape(x.threshold) + ' <b>' + pct(x.over) + '</b></span>').join('') +
        (f.chance_hidden ? '<small class="sp-muted" data-sp-chance-hidden title="' + escape(f.chance_hidden.note) + '">not shown: over ' + escape(f.chance_hidden.n) + ' graded picks it did worse than a coin flip</small>' : '') +
        (f.player_width ? '<small class="sp-muted" data-sp-own-width title="Chances at lines far from his forecast (from half a spread out, fully from one spread) use how widely his own results have swung around our forecasts over his last ' + escape(f.player_width.games) + ' games">own width ×' + escape(f.player_width.factor) + ' ' + escape(f.player_width.sides.join(' / ')) + '</small>' : '') + '</td></tr>';
    }).join('');
    const offNote = offPos.length ? '<p class="sp-muted sp-fc-off">Not modeled for this player: ' + escape(offPos.map(label).join(', ')) + '. ' +
      escape(modelReason({ reason: 'position' }, lg).replace(/^Model: /, '').replace(/^./, (c) => c.toUpperCase())) + '</p>' : '';
    const any = P.stats.map((st) => F.forecasts[st]).find((f) => f && f.status === 'ok');
    // With no forecast at all, a plain list reads better than a table of
    // empty columns (and does not run off a phone screen).
    const table = any ? '<div class="sp-table-wrap"><table class="sp-table sp-fc" data-nosort><thead><tr><th>Stat</th><th class="sp-n">Expected</th><th class="sp-n">80% range</th><th>Chance of the over at each line</th></tr></thead><tbody>' + fr + '</tbody></table></div>' + offNote
      : fcNoneHtml(P.stats, F, lg);
    return '<h5>Model forecast for the next game</h5><p class="sp-muted sp-fc-game">' + (F.home ? 'vs ' : '@ ') + team(F.opponent) + ' · ' + escape(fmtWhen(G.start_utc, zone())) + '</p>' + availHtml(P) + sleeperPlayerHtml(P) + fcInputsHtml(P) + table +
      (any ? '<p class="sp-note">Built from ' + escape(any.games) + ' stored games: about ' + escape(any.expected_opportunity) + ' ' + escape(any.unit) + ' expected' + (any.regular_role ? '' : ' (a smaller role than the check covers, so it stays experimental)') +
        ', opponent factor ' + escape(any.opponent_factor) + ', ' + (F.home ? 'home' : 'away') + '. Model fitted on games through ' + escape(any.as_of_date ? fmtDay(any.as_of_date) + ' ' + any.as_of_date.slice(0, 4) : '—') + '. A forecast, not a promise: ' +
        (lg === 'nba' ? 'rest and role changes are not in the data; regular teammates listed out are counted for the stats where that helped in testing.'
          : lg === 'mlb' ? 'the opposing starter, the ballpark, his spot in the batting order and the game’s moneyline and total count only for the stats where that helped in testing, and only once each is posted. Injuries are not in the data.'
          : lg === 'soccer' ? 'until the line-ups are posted it allows for him not starting, so a regular starter can read about a fifth too low; once posted, the line-up counts for the stats where that helped in testing, as do the game’s odds and a first game back. Injuries are not in the data (there is no free injury report).'
          : 'it assumes he plays his usual role: his own injury does not lower it. Work a ruled-out teammate leaves, the game’s spread and total, days of rest and his recent snap share count only for the stats where that helped in testing.') + '</p>' : '');
  }
  // NFL advanced read-out (nflverse adapter 4): last 4 games and the season,
  // plus the newest depth chart. Only the figures the player carries.
  const ADV_ROWS = [['target_share', 'Target share', 'pct'], ['air_yards_share', 'Air-yards share', 'pct'], ['wopr', 'WOPR', 'n'], ['adot', 'Avg depth of target', 'n'],
    ['racr', 'Receiving yards per air yard (RACR)', 'n'], ['yac_per_catch', 'Yards after catch per catch', 'n'], ['receiving_epa_per_target', 'EPA per target', 'n'],
    ['rushing_epa_per_carry', 'EPA per carry', 'n'], ['cpoe', 'Completion % over expected', 'n'], ['passing_epa_per_dropback', 'EPA per dropback', 'n'],
    ['sack_rate', 'Sack rate', 'pct'], ['passing_adot', 'Passing depth per attempt', 'n'], ['first_downs_per_game', 'First downs per game', 'n']];
  function advancedHtml(P, lg) {
    if (lg !== 'nfl') return '';
    const A = P.advanced, D = P.depth_chart;
    const fmt = (v, k) => (isNum(v) ? (k === 'pct' ? (Math.round(v * 1000) / 10).toFixed(1) + '%' : (Math.round(v * 100) / 100).toFixed(2)) : '—');
    const rows = A ? ADV_ROWS.filter(([k]) => isNum(A.last && A.last[k]) || isNum(A.season && A.season[k])) : [];
    const dc = D && typeof D.starter === 'boolean' ? '<p class="sp-note">Depth chart' + (D.as_of ? ' (' + escape(D.as_of) + ')' : '') + ': ' + (D.starter ? 'listed as a starter.' : 'listed behind the starter.') + '</p>' : '';
    if (!rows.length) return dc;
    return '<h5>Advanced (nflverse)</h5><div class="sp-table-wrap"><table class="sp-table sp-log" data-nosort><thead><tr><th></th><th class="sp-n">Last ' + num(A.last ? A.last.games : 0) + '</th><th class="sp-n">Season</th></tr></thead><tbody>' +
      rows.map(([k, t, kind]) => '<tr><td>' + escape(t) + '</td><td class="sp-n">' + fmt(A.last && A.last[k], kind) + '</td><td class="sp-n">' + fmt(A.season && A.season[k], kind) + '</td></tr>').join('') + '</tbody></table></div>' + dc;
  }
  function recentGamesHtml(P, lg) {
    const list = P.games.slice(0, 6), ks = keyStats(P, lg).slice(0, 5);
    if (!list.length) return '';
    return '<h5>Last games</h5><div class="sp-table-wrap"><table class="sp-table sp-log" data-nosort><thead><tr><th>Date</th><th>Game</th><th>Result</th>' + (hasMinutes(lg) ? '<th class="sp-n">Min</th>' : '') +
      ks.map((st) => '<th class="sp-n" title="' + escape(label(st)) + '">' + escape(SHORT[st] || st) + '</th>').join('') + '</tr></thead><tbody>' +
      list.map((g) => '<tr' + (g.played ? '' : ' class="sp-dnp"') + '><td>' + escape(fmtDay(g.date)) + '</td><td>' + (g.home ? 'vs ' : '@ ') + team(g.opponent) + (g.played ? '' : ' <span class="sp-muted">did not play</span>') + '</td><td>' + resultHtml(g) + '</td>' +
        (hasMinutes(lg) ? '<td class="sp-n">' + num(g.minutes) + '</td>' : '') + ks.map((st) => '<td class="sp-n"' + (lg === 'nba' ? ' data-stat="' + escape(SHORT[st] || st) + '"' : '') + '>' + (g.played ? num(gv(g, st)) : '—') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  function upcomingHtml(P, lg) {
    const U = P.upcoming || [];
    if (!U.length) return '<p class="sp-muted">No upcoming games stored for the player’s team.</p>';
    const ks = keyStats(P, lg).slice(0, 3);
    const first = U.find((u) => u.opponent_team), O0 = first && first.opponent_team;
    const gst = O0 ? Object.keys(O0.allowed) : [];
    const grp = O0 ? groupName(lg, O0.group) : '';
    const head = '<tr><th>Game</th><th class="sp-n" title="Days since each team’s previous game">Rest</th><th class="sp-n" title="The player’s team spread (− = favored) and the game total">Spread · total</th><th class="sp-n" title="Team model’s chance the player’s team wins">Team win</th>' +
      '<th class="sp-n">Opponent</th><th class="sp-n" title="Points the opponent allows per game, rank (1st = fewest)">Allows</th>' +
      gst.map((st) => '<th class="sp-n" title="' + escape(label(st) + ' the opponent allows per game to ' + String(grp).toLowerCase() + ' (1st = fewest)') + '">' + escape(SHORT[st] || st) + ' to ' + escape(O0.group) + '</th>').join('') +
      '<th class="sp-n">Average vs them</th><th data-nosort></th></tr>';
    const rows = U.map((u) => {
      const O = u.opponent_team;
      return '<tr><td><b>' + (u.home ? 'vs ' : '@ ') + team(u.opponent) + '</b> <small class="sp-muted sp-nw">' + escape(u.time_tbd ? fmtDay(u.local_date) + ' · TBD' : fmtWhen(u.start_utc, zone())) + (u.week != null ? ' · wk ' + escape(u.week) : '') + '</small></td>' +
        '<td class="sp-n">' + (u.rest_days == null ? '—' : escape(u.rest_days) + 'd') + (u.opponent_rest_days != null ? ' <small class="sp-muted">opp ' + escape(u.opponent_rest_days) + 'd</small>' : '') + '</td>' +
        '<td class="sp-n">' + linesText(u.lines) + '</td><td class="sp-n">' + (isNum(u.win_chance) ? '<b>' + pct0(u.win_chance) + '</b>' : '—') + '</td>' +
        '<td class="sp-n">' + (O ? '<span class="sp-nw">' + escape(O.record) + '</span> <small class="sp-muted">' + (O.last_season ? escape(seasonLabel(lg, O.season)) : 'L10 ' + escape(O.last10)) + '</small>' : '—') + '</td>' +
        '<td class="sp-n">' + (O ? escape(f1(O.points_against)) + rankTip(O.points_against_rank, O.teams, scoreWord(lg) + ' allowed') : '—') + '</td>' +
        gst.map((st) => '<td class="sp-n">' + (O && O.allowed[st] != null ? escape(f1(O.allowed[st])) + rankTip(O.allowed_rank[st], O.teams, label(st) + ' allowed to ' + String(grp).toLowerCase()) + toughTag(O.allowed_rank[st], O.teams) : '—') + '</td>').join('') +
        '<td class="sp-n">' + (u.vs ? ks.map((st) => escape(SHORT[st] || st) + ' ' + escape(f1(u.vs.values[st]))).join(' · ') + ' <small class="sp-muted">' + u.vs.games + 'g</small>' : '<span class="sp-muted">never</span>') + '</td>' +
        '<td><button type="button" class="sp-link" data-sp-pp-game="' + escape(u.game_id) + '">Open game</button></td></tr>';
    }).join('');
    return '<div class="sp-table-wrap"><table class="sp-table sp-mx-table sp-pp-up" data-nosort><thead>' + head + '</thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="sp-note">The team’s next ' + U.length + ' stored game' + (U.length === 1 ? '' : 's') + '. Opponent numbers are this season so far (last season’s, labeled, for a team that has not played yet); ranks are among ' + (O0 ? O0.teams : 'all') + ' teams, 1st = fewest allowed, so a “soft” defense (bottom fifth) gives up the most to ' + escape(String(grp).toLowerCase() || 'the position') + '. ' +
      'Spreads and totals appear once stored (NBA: about a day before the game). Average vs them covers every stored game against that team. “Open game” shows both teams, the matchup and team bets.</p>';
  }
  function opponentsHtml(P, lg) {
    const list = playedGames(P), ks = keyStats(P, lg).slice(0, 4);
    if (!list.length) return '<p class="sp-muted">No played games stored.</p>';
    const all = Object.fromEntries(ks.map((st) => [st, avgStat(list, st)]));
    const by = new Map();
    list.forEach((g) => { if (!by.has(g.opponent)) by.set(g.opponent, []); by.get(g.opponent).push(g); });
    const rows = [...by].sort((a, b) => b[1].length - a[1].length || b[1][0].date.localeCompare(a[1][0].date)).map(([o, gs]) => {
      const w = gs.filter((g) => isNum(g.team_score) && g.team_score > g.opp_score).length, l = gs.filter((g) => isNum(g.team_score) && g.team_score < g.opp_score).length;
      return '<tr><td>' + team(o) + '</td><td class="sp-n">' + gs.length + '</td>' + ks.map((st) => { const a = avgStat(gs, st); return '<td class="sp-n"><span class="' + (a == null || all[st] == null ? '' : a > all[st] ? 'sp-pos' : a < all[st] ? 'sp-neg' : '') + '">' + escape(f1(a)) + '</span></td>'; }).join('') +
        '<td class="sp-n"><span class="sp-nw">' + (w + l ? w + '-' + l : '—') + '</span></td><td class="sp-n">' + escape(fmtDay(gs[0].date)) + ' <small class="sp-muted">' + escape(String(gs[0].date).slice(0, 4)) + '</small></td></tr>';
    }).join('');
    return '<div class="sp-table-wrap"><table class="sp-table sp-pp-opp"><thead><tr><th>Opponent</th><th class="sp-n">Games</th>' + ks.map((st) => '<th class="sp-n" title="' + escape(label(st)) + '">' + escape(SHORT[st] || st) + '</th>').join('') + '<th class="sp-n" title="The team’s record in those games">Team W-L</th><th class="sp-n">Last met</th></tr></thead><tbody>' +
      '<tr class="sp-key"><td>All teams</td><td class="sp-n">' + list.length + '</td>' + ks.map((st) => '<td class="sp-n">' + escape(f1(all[st])) + '</td>').join('') + '<td></td><td></td></tr>' + rows + '</tbody></table></div>' +
      '<p class="sp-note">Averages against each team in the ' + list.length + ' played games stored here' + (P.total_games > P.games.length ? ' (the newest ' + P.games.length + ' of ' + P.total_games + ')' : '') + '; green above the overall average, red below. One or two games against a team say little. Select a column to sort.</p>';
  }
  function seasonsHtml(P, lg) {
    const ks = keyStats(P, lg).slice(0, 5), seasons = [...new Set(P.games.map((g) => g.season))].sort((a, b) => b - a);
    if (!seasons.length) return '<p class="sp-muted">No games stored.</p>';
    const rows = seasons.map((y) => {
      const gs = P.games.filter((g) => g.season === y && !isCupFinal(lg, g)), pl = gs.filter((g) => g.played);
      const home = pl.filter((g) => g.home), away = pl.filter((g) => !g.home), st0 = ks[0];
      return '<tr><td>' + escape(seasonLabel(lg, y)) + '</td><td class="sp-n">' + pl.length + (gs.length > pl.length ? ' <small class="sp-muted">+' + (gs.length - pl.length) + ' missed</small>' : '') + '</td>' +
        (hasMinutes(lg) ? '<td class="sp-n">' + escape(f1(avgStat(pl, 'minutes'))) + '</td>' : '') + ks.map((st) => '<td class="sp-n">' + escape(f1(avgStat(pl, st))) + '</td>').join('') +
        (st0 ? '<td class="sp-n">' + escape(f1(avgStat(home, st0))) + ' · ' + escape(f1(avgStat(away, st0))) + '</td>' : '') + '</tr>';
    }).join('');
    return '<div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Season</th><th class="sp-n">Games</th>' + (hasMinutes(lg) ? '<th class="sp-n">Min</th>' : '') + ks.map((st) => '<th class="sp-n" title="' + escape(label(st)) + '">' + escape(SHORT[st] || st) + '</th>').join('') +
      (ks[0] ? '<th class="sp-n" title="' + escape(label(ks[0]) + ' at home and away') + '">' + escape(SHORT[ks[0]] || ks[0]) + ' home · away</th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="sp-note">Per-game averages in the games stored here' + (P.total_games > P.games.length ? ' (the newest ' + P.games.length + ' of ' + P.total_games + ', so the oldest season may be partial)' : '') + '. Playoff games count in their season' + (P.games.some((g) => isCupFinal(lg, g)) ? '; the NBA Cup final is left out, as in the NBA’s season totals' : '') + '.</p>';
  }
  function playerTabHtml(lg, tab) {
    const L = league(lg), P = L.player;
    if (tab === 'upcoming') return upcomingHtml(P, lg);
    if (tab === 'charts') return chartStats(P).length ? '<div class="sp-charts" data-sp-part="chart">' + chartHtml(lg) + '</div>' : '<p class="sp-muted">No stored games to chart.</p>';
    if (tab === 'log') return '<h5>Averages over ' + num(P.total_games) + ' stored game' + (P.total_games === 1 ? '' : 's') + '</h5><div data-sp-part="logset">' + playerTablesHtml(lg) + '</div>' +
      '<p class="sp-note">' + (lg === 'nba' || lg === 'soccer'
        ? 'Games the player missed' + (lg === 'soccer' ? ' or sat on the bench' : '') + ' are listed as did not play and left out of the averages.'
        : lg === 'mlb' ? 'Only games the player appeared in are listed.'
        : 'Games where the player was on the field but recorded no stat are counted as zero (from the snap counts); games he did not play are not listed.') + '</p>';
    if (tab === 'lines') return linesTabHtml(lg);
    if (tab === 'books') return booksTabHtml(lg);
    if (tab === 'range') return rangeTabHtml(lg);
    if (tab === 'opponents') return opponentsHtml(P, lg);
    if (tab === 'weather') return weatherTabHtml(lg);
    if (tab === 'seasons') return seasonsHtml(P, lg);
    if (tab === 'pick') return pickFormHtml(lg, P, 'league');
    const summary = forecastBlockHtml(P, lg) + advancedHtml(P, lg) + recentGamesHtml(P, lg);
    if (lg !== 'nba' || !nbaView) return summary;
    return '<div class="nb-overview">' + nbaView.overview() + '</div><div class="nb-more">' + playerTilesHtml(P, lg) + summary + '</div>';
  }
  // The word beside the name (2026-12-29): the injury list's, or the NFL
  // roster's when he is off the active roster, or that he is on no team.
  // Nothing when he is not listed, or listed only as active.
  function listedHtml(P) {
    const a = P && P.availability, rs = a && a.roster_status;
    const said = a && a.state === 'ok' && a.status && !/^(not listed|active|available)$/i.test(a.status) ? a.status : '';
    const off = rs && ['ACT', 'DEV'].indexOf(rs.code) < 0 ? rs.label.charAt(0).toUpperCase() + rs.label.slice(1) : '';
    const word = off && !/^(out|injured reserve|ir|pup|suspended|reserve)$/i.test(said) ? off : said || (P && P.player && P.player.on_roster === false ? 'Not on a roster now' : '');
    return word ? ' <span class="sp-out">' + escape(word) + '</span>' : '';
  }
  function playerPanelHtml(lg) {
    const L = league(lg);
    if (!L.playerId) return '';
    const back = '<div class="sp-pp-top"><button type="button" class="sp-back" data-sp-close="player">← Back to ' + escape(BACK_TO[L.view] || 'games') + '</button>' + (cardsFor(lg) && (!ownPage(lg) || cards.on(lg)) ? cards.toggleHtml(lg) : '') + '</div>';
    if (cardsFor(lg) && cards.on(lg)) return cards.html(lg, back, listedHtml(L.player));
    const above = ownPage(lg) && cardsFor(lg) ? cards.switchHtml(lg) : '';
    if (L.playerErr) return above + '<div class="sp-panel sp-ppage" data-sp-panel="player">' + back + errorBox(L.playerErr, 'player') + '</div>';
    if (!L.player) return above + '<div class="sp-panel sp-ppage" data-sp-panel="player">' + back + '<p class="sp-loading">Loading the player…</p></div>';
    const TABS = ptabsFor(lg), P = L.player, tab = TABS.some(([k]) => k === L.ptab) ? L.ptab : 'overview';
    const meta = [P.player.position, P.player.team ? String(P.player.team).toUpperCase() : null].filter(Boolean).join(' · ');
    const listed = listedHtml(P);
    const nba = lg === 'nba' && nbaView;
    const heading = nba ? nba.header(P, back, listed) : back +
      '<div class="sp-pp-head"><div class="sp-pp-who"><h3 class="sp-pp-name">' + escape(P.player.name) + '</h3><p class="sp-muted">' + escape(meta) + listed + '</p></div>' + nextGameBoxHtml(P, lg) + '</div>' +
      playerTilesHtml(P, lg);
    return above + '<div class="sp-panel sp-ppage" data-sp-panel="player">' + heading +
      '<div class="sp-ptabs" role="tablist" aria-label="Player page">' + TABS.map(([k, t]) =>
        '<button type="button" role="tab" data-sp-ptab="' + k + '" aria-selected="' + (k === tab ? 'true' : 'false') + '" tabindex="' + (k === tab ? '0' : '-1') + '"' +
        (nba ? ' aria-label="' + escape(t) + '">' + nba.tabLabel(t) : '>' + escape(t)) + '</button>').join('') + '</div>' +
      '<div class="sp-ptab-body" role="tabpanel" aria-label="' + escape((TABS.find(([k]) => k === tab) || TABS[0])[1]) + '" data-sp-part="ptab">' + playerTabHtml(lg, tab) + '</div>' + (nba ? '</div></div>' : '') + '</div>';
  }

  // ---- Books (lib/sports/book-grid.mjs, 2026-12-09) ------------------------
  // Every book's newest line for the player (from the stored line history),
  // where each expects him to land, the books' consensus, PrizePicks' line
  // against it and our model beside it; then how each source did for him.
  function loadPlayerBooks(page, lg) {
    const L = league(lg), id = L.playerId;
    if (!id || (L.pb && L.pb.id === id && (L.pb.pending || (L.pb.grid && Date.now() - L.pb.at < 300000)))) return;
    L.pb = { id, grid: null, acc: null, err: null, pending: true, at: Date.now() };
    Promise.all([api('book-grid', { sport: lg, player: id }), api('book-accuracy', { sport: lg, player: id }).catch(() => null)])
      .then(([grid, acc]) => { if (L.pb && L.pb.id === id) { L.pb.grid = grid; L.pb.acc = acc; } }, (err) => { if (L.pb && L.pb.id === id) L.pb.err = err; })
      .then(() => { if (L.pb && L.pb.id === id) L.pb.pending = false; if (state.page === page && L.playerId === id && L.ptab === 'books') paint(page, 'ptab', playerTabHtml(lg, 'books')); });
  }
  const BOOK_KIND = { pickem: 'pick’em app', prediction_market: 'prediction market', exchange: 'exchange' };
  const bkSigned = (v) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(Math.round(v * 100) / 100) : '—');
  // A pick'em app's line (Sleeper, Dabble, ParlayPlay, DraftKings Pick6;
  // lib/sports/pickem-apps.mjs, 2026-12-11): its own line, Sleeper's
  // multipliers or the app's prices, its own lean, against the books.
  // Never counted in the consensus.
  const appSide = (a, side) => {
    const m = a[side + '_multiplier'], p = a[side + '_price'];
    if (isNum(m)) return m.toFixed(2) + '×';
    if (isNum(p)) return lhOdds(p);
    return a.offered === 'both' || a.offered === side ? 'flat' : '—';
  };
  function appRowHtml(a) {
    const notes = [isNum(a.over_lean) ? 'app leans Over ' + lhPct(a.over_lean) + (a.lean_kind === 'unconfirmed' ? ' (unconfirmed)' : '') : '',
      isNum(a.consensus_over) ? 'books Over ' + lhPct(a.consensus_over) : '', (a.alt_rungs || []).length ? (a.alt_rungs.length + ' other line' + (a.alt_rungs.length === 1 ? '' : 's')) : ''].filter(Boolean).join(' · ');
    return '<tr' + (a.outlier ? ' class="sp-bk-out"' : '') + '><td>' + escape(a.name || bookName(a.book)) + ' <small class="sp-muted">pick’em app, line only</small></td><td class="sp-n">' + escape(fv(a.line)) + '</td>' +
      '<td class="sp-n">' + escape(appSide(a, 'over')) + '</td><td class="sp-n">' + escape(appSide(a, 'under')) + '</td><td colspan="2" class="sp-muted">' + escape(notes) + '</td>' +
      '<td class="sp-n">' + escape(fv(a.line)) + '</td><td class="sp-n">' + escape(bkSigned(a.vs_consensus)) + (a.outlier ? ' <small class="sp-out">' + escape(a.outlier) + '</small>' : '') +
      (a.outlier_unconfirmed ? ' <small class="sp-muted" title="This app’s line has not changed for 2+ hours while the books moved; it may no longer be up.">unconfirmed</small>' : a.line_checked === false ? ' <small class="sp-muted" title="The feed sends no last-seen time for this app’s line.">not rechecked</small>' : '') + '</td></tr>';
  }
  function bookGridTableHtml(x) {
    const rows = (x.books || []).map((b) => '<tr' + (b.outlier ? ' class="sp-bk-out"' : '') + '><td>' + escape(b.name || bookName(b.book)) + (b.kind && b.kind !== 'sportsbook' ? ' <small class="sp-muted">' + escape(BOOK_KIND[b.kind] || b.kind) + '</small>' : '') + '</td>' +
      '<td class="sp-n">' + escape(fv(b.line)) + '</td><td class="sp-n">' + escape(lhOdds(b.over_price)) + '</td><td class="sp-n">' + escape(lhOdds(b.under_price)) + '</td>' +
      '<td class="sp-n">' + escape(isNum(b.hold) ? (Math.round(b.hold * 1000) / 10).toFixed(1) + '%' : '—') + '</td><td class="sp-n">' + escape(lhPct(b.over_no_vig)) + '</td>' +
      '<td class="sp-n"><b>' + escape(isNum(b.landing) ? b.landing.toFixed(1) : '—') + '</b></td><td class="sp-n">' + escape(bkSigned(b.vs_consensus)) + (b.outlier ? ' <small class="sp-out">' + escape(b.outlier) + '</small>' : '') + '</td></tr>').join('');
    const C = x.consensus || {}, pp = x.prizepicks, M = x.model;
    const foot = '<tr class="sp-bk-cons"><td>Books consensus (' + num(C.books || 0) + ')</td><td class="sp-n">' + escape(fv(C.line)) + '</td><td></td><td></td><td></td><td class="sp-n">' + escape(lhPct(C.over_at_line)) + '</td><td class="sp-n"><b>' + escape(isNum(C.landing) ? C.landing.toFixed(1) : '—') + '</b></td><td class="sp-n">' + escape(C.range ? C.range.low.toFixed(1) + '–' + C.range.high.toFixed(1) : '') + '</td></tr>' +
      (pp ? '<tr><td>PrizePicks <small class="sp-muted">line only</small></td><td class="sp-n">' + escape(fv(pp.line)) + '</td><td colspan="3" class="sp-muted">' + escape(isNum(pp.consensus_over) ? 'books put the Over at ' + lhPct(pp.consensus_over) : '') + '</td><td></td><td class="sp-n">' + escape(fv(pp.line)) + '</td><td class="sp-n">' + escape(bkSigned(pp.vs_consensus)) + '</td></tr>' : '') +
      (x.pickem_apps || []).map(appRowHtml).join('') +
      (M ? '<tr><td>Our model' + (M.quality && M.quality !== 'validated' ? ' <small class="sp-muted">' + escape(M.quality) + '</small>' : '') + '</td><td colspan="5" class="sp-muted">' + escape(isNum(x.last10_avg) ? 'last 10 average ' + x.last10_avg.toFixed(1) : '') + (isNum(M.recalibrated_mean) ? ' · recalibrated ' + M.recalibrated_mean.toFixed(1) : '') + '</td><td class="sp-n"><b>' + escape(M.mean.toFixed(1)) + '</b></td><td class="sp-n">' + escape(bkSigned(M.minus_consensus)) + '</td></tr>' : '');
    return '<div class="sp-table-wrap"><table class="sp-table sp-bk-table" data-nosort><thead><tr><th>Book</th><th class="sp-n">Line</th><th class="sp-n">Over</th><th class="sp-n">Under</th><th class="sp-n" title="The book’s margin: both sides’ implied chances minus 1">Hold</th><th class="sp-n" title="The book’s Over chance with its margin taken out">No-vig Over</th><th class="sp-n" title="Where the book expects him to land: its line moved by its price">Lands at</th><th class="sp-n">Vs books</th></tr></thead><tbody>' + rows + foot + '</tbody></table></div>' +
      (x.check_why ? '<div class="sp-bk-why"><b>Check why: our model ' + escape(x.check_why.model.toFixed(1)) + ', the books ' + escape(x.check_why.consensus.toFixed(1)) + ', his last 10 ' + escape(isNum(x.check_why.last10_avg) ? x.check_why.last10_avg.toFixed(1) : '—') + '.</b><ul>' + x.check_why.reasons.map((r) => '<li>' + escape(r) + '</li>').join('') + '</ul><p class="sp-note">' + escape(x.check_why.note) + '</p></div>' : '');
  }
  function booksTabHtml(lg) {
    const L = league(lg), B = L.pb;
    if (!B || B.id !== L.playerId || B.pending) return '<p class="sp-loading">Loading every book’s line…</p>';
    if (B.err) return errorBox(B.err, 'player-books');
    const G = B.grid;
    if (G.state === 'off') return '<p class="sp-muted">' + escape(G.message) + '</p>';
    const list = (G.players || []).slice().sort((a, b) => STAT_ORDER_OF(lg, a.stat) - STAT_ORDER_OF(lg, b.stat) || String(b.date).localeCompare(String(a.date)));
    const grids = list.length ? list.map((x) => '<h5>' + escape(label(x.stat)) + ' <small class="sp-muted">' + escape(x.date) + '</small></h5>' + bookGridTableHtml(x)).join('')
      : '<p class="sp-muted">No book lines are stored for his next game yet. The hourly scan records them once the books post his lines.</p>';
    const A = B.acc, sb = A && A.state === 'ok' ? (A.scoreboard || []).filter((r) => r.n >= 3) : [];
    const acc = sb.length ? '<h5>How each source did for him <small class="sp-muted">' + num(A.rows) + ' graded line' + (A.rows === 1 ? '' : 's') + '</small></h5><div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Source</th><th class="sp-n">Lines</th><th class="sp-n" title="Average miss against the result">Miss</th><th class="sp-n" title="Average of (number − result): below 0 = too low">Lean</th></tr></thead><tbody>' +
      sb.map((r) => '<tr><td>' + escape(r.name) + '</td><td class="sp-n">' + num(r.n) + '</td><td class="sp-n">' + escape(isNum(r.mae) ? r.mae.toFixed(2) : '—') + '</td><td class="sp-n">' + escape(bkSigned(r.bias)) + '</td></tr>').join('') + '</tbody></table></div>' +
      ((A.suggestions || []).length ? '<div class="sp-bk-why">' + A.suggestions.map((x) => '<p>' + escape(label(x.stat) + ': ' + x.suggestion) + '</p>').join('') + '</div>' : '') : '';
    return grids + acc + '<p class="sp-note">' + escape(G.note) + ' Graded results start with games from ' + escape(G.since) + '; a recalibration is only suggested after the same big miss in 3+ of his last 10 graded games, and nothing changes the picks.</p>';
  }
  // ---- Range (lib/sports/distribution.mjs, 2026-12-11) ----------------------
  // How one stat has spread out over his games, our model's curve with the
  // ranges it was tested on, and the market's curve (the books' consensus
  // with a width from a ladder, the books' own lines or the league), from
  // stored records: no new request.
  // His modeled stats, his position's key stats first (as the tiles), leaving
  // out one he never records (a tight end's passing yards).
  function rangeStatsOf(P, lg) {
    const F = (P.forecast && P.forecast.forecasts) || {}, modeled = P.stats || [], key = keyStats(P, lg);
    const active = (st) => (F[st] && F[st].status === 'ok') || (P.games || []).some((g) => g.played && isNum(gv(g, st)) && gv(g, st) > 0);
    return key.filter((st) => modeled.includes(st)).concat(modeled.filter((st) => !key.includes(st))).filter(active);
  }
  function loadPlayerRange(page, lg) {
    const L = league(lg), id = L.playerId, P = L.player;
    if (!id || !P) return;
    const stats = rangeStatsOf(P, lg), stat = L.prStat && stats.includes(L.prStat) ? L.prStat : stats[0];
    if (!stat) return;
    L.prStat = stat;
    if (L.pr && L.pr.id === id && L.pr.stat === stat && (L.pr.pending || (L.pr.data && Date.now() - L.pr.at < 300000))) return;
    const mine = () => L.pr && L.pr.id === id && L.pr.stat === stat;
    L.pr = { id, stat, data: null, err: null, pending: true, at: Date.now() };
    api('distribution', { sport: lg, player: id, stat }).then((data) => { if (mine()) L.pr.data = data; }, (err) => { if (mine()) L.pr.err = err; })
      .then(() => { if (mine()) L.pr.pending = false; if (state.page === page && L.playerId === id && L.ptab === 'range' && mine()) paint(page, 'ptab', playerTabHtml(lg, 'range')); });
  }
  const RANGE_TAG = { steady: 'Steady', usual: 'Usual swing', swingy: 'Swingy' };
  const RANGE_VERDICT = { too_narrow: 'held less often than it says', too_wide: 'held more often than it says', about_right: 'about right' };
  const pctW = (v) => (isNum(v) ? Math.round(v * 100) + '%' : '—');
  const gamesN = (n) => n + (n === 1 ? ' game' : ' games');
  function swingBadge(sw, what) {
    if (!sw || !sw.tag) return '';
    const why = (sw.tag === 'steady' ? 'Steadier' : sw.tag === 'swingy' ? 'Swingier' : 'About as swingy') + ' than usual for a player with his average' + (isNum(sw.ratio) ? ': his games spread ' + sw.ratio.toFixed(2) + '× the usual' : '') + ', over his last ' + sw.games + ' games' + (what ? ' ' + what : '') + '.';
    return '<span class="sp-swing is-' + escape(sw.tag) + '" title="' + escape(why) + '">' + escape(RANGE_TAG[sw.tag] || sw.tag) + '</span>';
  }
  // The chart: his last games as bars (share of games at each value), our
  // model's curve as a line and the market's as a dashed line, with the
  // PrizePicks line marked. All on the same whole-number bands.
  function rangeSvg(D) {
    const C = D.chart;
    if (!C || !C.past.length) return '';
    const f = frame(), n = C.past.length, pc = (a) => (a || []).map((v) => v * 100);
    const past = pc(C.past), model = C.model ? pc(C.model) : null, market = C.market ? pc(C.market) : null;
    const top = Math.max(1, ...past, ...(model || []), ...(market || []));
    const { y, grid } = yAxis(f, 0, top * 1.12);
    const iw = f.W - f.L - f.R, bw = iw / n;
    const xc = (i) => f.L + (i + 0.5) * bw;
    const xv = (v) => f.L + ((v + 0.5 - C.start) / C.step) * bw;
    const pp = (D.posted || []).find((x) => x.kind === 'prizepicks');
    const ref = pp ? pp.line : null;
    const binLabel = (i) => { const a = C.start + i * C.step; return C.step === 1 ? fv(a) : fv(a) + '–' + fv(a + C.step - 1); };
    const cls = (i) => { const a = C.start + i * C.step; return ref == null ? 'is-at' : a > ref ? 'is-over' : a + C.step - 1 < ref ? 'is-under' : 'is-at'; };
    let bars = '', xl = '';
    const hov = [], every = Math.ceil(n / (f.narrow ? 8 : 16));
    past.forEach((v, i) => {
      if (v > 0) bars += '<rect class="sp-bar ' + cls(i) + '" x="' + (f.L + i * bw + 1).toFixed(1) + '" y="' + y(v).toFixed(1) + '" width="' + Math.max(1, bw - 2).toFixed(1) + '" height="' + (y(0) - y(v)).toFixed(1) + '" rx="1.5"/>';
      if (i % every === 0) xl += '<text class="sp-ch-axis" x="' + xc(i).toFixed(1) + '" y="' + (f.H - f.B + 14) + '" text-anchor="middle">' + escape(fv(C.start + i * C.step)) + '</text>';
      hov.push({ x: xc(i), y: y(Math.max(v, model ? model[i] : 0, market ? market[i] : 0)), label: binLabel(i) + ' ' + unitWord(D.stat) + '\n' + Math.round(v) + '% of his last ' + gamesN(C.games) +
        (model ? '\nOur model ' + model[i].toFixed(1) + '%' : '') + (market ? '\nMarket ' + market[i].toFixed(1) + '%' : '') });
    });
    const poly = (a, c) => (a ? '<polyline class="' + c + '" points="' + a.map((v, i) => xc(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ') + '"/>' : '');
    const vline = ref != null && xv(ref) >= f.L && xv(ref) <= f.W - f.R ? '<line class="sp-ch-ref" x1="' + xv(ref).toFixed(1) + '" x2="' + xv(ref).toFixed(1) + '" y1="' + f.T + '" y2="' + (f.H - f.B) + '"/><text class="sp-ch-tag sp-ch-tag-ref" x="' + (xv(ref) + 4).toFixed(1) + '" y="' + (f.T + 10) + '">PrizePicks ' + escape(fv(ref)) + '</text>' : '';
    return svgOpen(f, label(D.stat) + ': his last ' + gamesN(C.games) + ' against our model’s and the market’s curves', hoverAttr(hov)) + grid + bars + poly(model, 'sp-rg-model') + poly(market, 'sp-rg-market') + vline + xl +
      '<text class="sp-ch-axis" x="' + (f.L - 6) + '" y="' + (f.T - 3) + '" text-anchor="end">%</text></svg>' +
      '<p class="sp-ch-legend"><span><i class="sp-swatch is-at"></i>His last ' + gamesN(C.games) + '</span>' + (model ? '<span><i class="sp-key-line sp-key-model"></i>Our model</span>' : '') + (market ? '<span><i class="sp-key-line sp-key-market"></i>Market (' + escape(rangeSource(D.market)) + ')</span>' : '') + (vline ? '<span><i class="sp-key-line sp-key-ref"></i>PrizePicks line</span>' : '') + '</p>';
  }
  function rangeSource(M) {
    if (!M) return '';
    return M.source === 'kalshi' ? 'width from Kalshi’s ladder' : M.source === 'polymarket' ? 'width from Polymarket’s ladder' : M.source === 'books_fit' ? 'width fitted across the books’ lines' : M.source === 'league' ? 'usual width at that number' : M.source;
  }
  function rangeTabHtml(lg) {
    const L = league(lg), P = L.player, stats = rangeStatsOf(P, lg);
    if (!stats.length) return '<p class="sp-muted">No stored games to measure yet.</p>';
    const cur = L.prStat && stats.includes(L.prStat) ? L.prStat : stats[0];
    const picker = '<div class="sp-ch-controls">' + seg('data-sp-pr-stat', stats.map((st) => [st, SHORT[st] || label(st)]), cur, 'Stat') + '</div>';
    const R = L.pr;
    if (!R || R.id !== L.playerId || R.stat !== cur || R.pending) return picker + '<p class="sp-loading">Measuring his range…</p>';
    if (R.err) return picker + errorBox(R.err, 'player-range');
    const D = R.data;
    if (D.state === 'off') return '<p class="sp-muted">' + escape(D.message) + '</p>';
    if (D.state !== 'ok') return picker + '<p class="sp-muted">No range for this stat.</p>';
    const W = D.past || {}, M = D.model, K = D.market, unit = unitWord(D.stat);
    const w20 = W.last20 || W.last10 || W.last5;
    const lead = w20 && w20.games ? '<p class="sp-tb-lead">' + (w20.games === 1 ? 'His only stored game: <b>' + escape(f1(w20.mean)) + '</b> ' : 'Last ' + w20.games + ' games: averaged <b>' + escape(f1(w20.mean)) + '</b> ') + escape(unit) +
      (isNum(w20.p10) ? ', 8 in 10 between <b>' + escape(fv(w20.p10)) + '</b> and <b>' + escape(fv(w20.p90)) + '</b> (standard deviation ' + escape(f1(w20.sd)) + ', ' + pctW(w20.cv) + ' of his average)' : '') + '. ' + swingBadge(D.swing) + '</p>' : '';
    const range = (r) => (r ? escape(fv(r.low)) + '–' + escape(fv(r.high)) : '—');
    const mk = (a, b) => (K && isNum(K.percentiles[a]) ? escape(fv(K.percentiles[a])) + '–' + escape(fv(K.percentiles[b])) : '—');
    const held = (r) => (r && isNum(r.held) ? '<b>' + pctW(r.held) + '</b>' + (isNum(r.expected) ? ' <small class="sp-muted">of ' + pctW(r.expected) + '</small>' : '') + ' <small class="sp-muted">' + escape(RANGE_VERDICT[r.verdict] || '') + '</small>' : '<span class="sp-muted">not measured yet</span>');
    const ranges = M || K ? '<h5>Ranges for his next game</h5><div class="sp-table-wrap"><table class="sp-table" data-nosort><thead><tr><th>Percentiles</th><th class="sp-n">Our model</th><th class="sp-n" title="The curve’s own chance of landing on or between the two whole numbers: on a low count it is more than the percentiles’ gap">Its chance</th><th class="sp-n" title="How often the range held on games the model was not fitted on, of the chance the curve gave it there">Held in testing</th><th class="sp-n">Market</th></tr></thead><tbody>' +
      [['25th–75th', 'r50', 'p25', 'p75'], ['10th–90th', 'r80', 'p10', 'p90'], ['5th–95th', 'r90', 'p5', 'p95']].map(([t, k, a, b]) => '<tr><td>' + t + '</td><td class="sp-n">' + (M ? range(M.ranges[k]) : '—') + '</td><td class="sp-n">' + (M ? pctW(M.ranges[k].chance) : '—') + '</td><td class="sp-n">' + (M ? held(M.ranges[k]) : '—') + '</td><td class="sp-n">' + mk(a, b) + '</td></tr>').join('') +
      '<tr class="sp-bk-cons"><td>Center</td><td class="sp-n">' + (M ? escape(f1(M.mean)) + ' <small class="sp-muted">sd ' + escape(f1(M.sd)) + '</small>' : '—') + '</td><td></td><td></td><td class="sp-n">' + (K ? escape(f1(K.center)) + ' <small class="sp-muted">sd ' + escape(f1(K.sd)) + '</small>' : '—') + '</td></tr></tbody></table></div>' +
      '<p class="sp-note">' + (M ? 'Our model: the forecast’s whole curve' + (M.recalibrated ? ' after its recalibration' : '') + (isNum(M.ranges_tested_on) ? '; “held” is the share of ' + num(M.ranges_tested_on) + ' held-out games that landed inside, against the chance the curve gave the range on those games' : '') + '. ' : '') +
        (K ? 'Market: centered where ' + (K.center_source === 'books_consensus' ? num(K.books) + ' book' + (K.books === 1 ? '' : 's') + ' expect him to land' : 'the ' + escape(K.center_source) + ' ladder centers') + ', ' + escape(rangeSource(K)) + '.' +
          (K.candidate_width ? ' A ' + escape(rangeSource(K.candidate_width)) + ' (sd ' + escape(f1(K.candidate_width.sd)) + ') is graded against it and takes over only after scoring better on 300+ games.' : '') : 'No market curve: no book or PrizePicks line for his next game is stored yet.') +
        (D.compare && isNum(D.compare.model_minus_market) ? ' Our model sits ' + escape(f1(Math.abs(D.compare.model_minus_market))) + ' ' + (D.compare.model_minus_market >= 0 ? 'above' : 'below') + ' the market' + (isNum(D.compare.width_ratio) ? '; the market’s curve is ' + escape(D.compare.width_ratio.toFixed(2)) + '× as wide' : '') + '.' : '') + '</p>' : '';
    const WIN = [['last5', 'Last 5'], ['last10', 'Last 10'], ['last20', 'Last 20'], ['last50', 'Last 50'], ['season', 'This season']].filter(([k]) => W[k] && W[k].games);
    const windows = WIN.length ? '<h5>How his games spread out</h5><div class="sp-table-wrap"><table class="sp-table" data-nosort><thead><tr><th>Games</th><th class="sp-n">n</th><th class="sp-n">Avg</th><th class="sp-n">Median</th><th class="sp-n" title="Standard deviation: how far a typical game lands from his average">SD</th><th class="sp-n" title="Standard deviation as a share of the average">CV</th><th class="sp-n" title="8 in 10 of these games landed between">10th–90th</th><th class="sp-n" title="Above 0: rare big games pull the average up; below 0: rare low games pull it down">Skew</th><th class="sp-n" title="Games at 125%+ of his average">Boom</th><th class="sp-n" title="Games at 75% or less of his average">Bust</th></tr></thead><tbody>' +
      WIN.map(([k, t]) => { const x = W[k]; return '<tr><td>' + t + '</td><td class="sp-n">' + num(x.games) + '</td><td class="sp-n">' + escape(f1(x.mean)) + '</td><td class="sp-n">' + escape(fv(x.median)) + '</td><td class="sp-n">' + escape(isNum(x.sd) ? f1(x.sd) : '—') + '</td><td class="sp-n">' + pctW(x.cv) + '</td><td class="sp-n">' + escape(isNum(x.p10) ? fv(x.p10) + '–' + fv(x.p90) : '—') + '</td><td class="sp-n">' + escape(isNum(x.skew) ? x.skew.toFixed(2) : '—') + '</td><td class="sp-n">' + pctW(x.boom) + '</td><td class="sp-n">' + pctW(x.bust) + '</td></tr>'; }).join('') +
      '</tbody></table></div>' + (D.per36 && D.per36.last20 && D.per36.last20.games ? '<p class="sp-note">Per 36 minutes (games of 10+ minutes): last ' + num(D.per36.last20.games) + ' average ' + escape(f1(D.per36.last20.mean)) + (isNum(D.per36.last20.sd) ? ', sd ' + escape(f1(D.per36.last20.sd)) : '') + (D.per36.season && D.per36.season.games ? '; all stored games ' + escape(f1(D.per36.season.mean)) + (isNum(D.per36.season.sd) ? ', sd ' + escape(f1(D.per36.season.sd)) : '') : '') + '. A spread that shrinks per minute comes from his playing time, not his scoring rate.</p>' : '') : '';
    const LG = D.ladder || { rows: [], games: {} }, cols = [['last10', 'Last 10'], ['last20', 'Last 20'], ['last50', 'Last 50'], ['season', 'Season']].filter(([k]) => LG.games && LG.games[k]);
    const ladder = LG.rows.length ? '<h5>Over each line</h5><div class="sp-table-wrap"><table class="sp-table" data-nosort><thead><tr><th class="sp-n">Line</th><th>Posted by</th>' + cols.map(([k, t]) => '<th class="sp-n">' + t + ' <small class="sp-muted">' + num(LG.games[k]) + '</small></th>').join('') + '<th class="sp-n">Our model</th><th class="sp-n">Market</th></tr></thead><tbody>' +
      LG.rows.map((r) => '<tr' + (r.posted ? ' class="sp-rg-posted"' : '') + '><td class="sp-n"><b>' + escape(fv(r.line)) + '</b></td><td>' + escape((r.posted || []).map((x) => (x === 'prizepicks' ? 'PrizePicks' : x === 'goblin' ? 'Goblin' : x === 'demon' ? 'Demon' : bookName(x))).join(', ')) + '</td>' +
        cols.map(([k]) => { const t = (r.pushes || {})[k]; return '<td class="sp-n"' + (t ? ' title="' + tiesTip(t) + '"' : '') + '>' + pctW(r.over[k]) + (t ? ' <small class="sp-muted">' + tiesN(t) + '</small>' : '') + '</td>'; }).join('') + '<td class="sp-n">' + pctW(r.model_over) + (isNum(r.model_league_over) ? ' <small class="sp-muted" title="At the league’s usual width">' + pctW(r.model_league_over) + '</small>' : '') + '</td><td class="sp-n">' + pctW(r.market_over) + '</td></tr>').join('') + '</tbody></table></div>' +
      '<p class="sp-note">Share of games over each line; a game that landed exactly on a whole line is a tie and is left out. Posted lines are the newest the hourly scan stored for his next game.' +
        (M && M.player_width ? ' Our model uses his own width at lines far from the forecast (' + escape(M.player_width.sides.join(' and ')) + ', ×' + escape(M.player_width.factor) + ' over his last ' + escape(M.player_width.games) + ' games); the small number beside it is the chance at the league’s usual width.' : '') + '</p>' :
      '<h5>Over each line</h5><p class="sp-muted">Shows once he has 5+ stored games or a posted line for his next game.</p>';
    return picker + lead + rangeSvg(D) + ranges + windows + ladder + '<p class="sp-note">' + escape((D.notes || []).join(' ')) + '</p>';
  }
  function loadGameBooks(page, lg, id, startUtc) {
    const L = league(lg), date = etDateOf(startUtc);
    if (!date || date < LH_START) { L.gbk = { id, none: true }; return; }
    L.gbk = { id, data: null, err: null, moves: null };
    // The moneyline's moves through the day (probability ranges, 2026-12-11); a miss only leaves it out.
    const moves = api('distribution', { sport: lg, game: id }).catch(() => null);
    Promise.all([api('book-grid', { sport: lg, game: id, date, sort: 'spread' }), moves]).then(([data, mv]) => { if (L.gbk && L.gbk.id === id) { L.gbk.data = data; L.gbk.moves = mv && mv.state === 'ok' ? mv.moneyline : null; } }, (err) => { if (L.gbk && L.gbk.id === id) L.gbk.err = err; })
      .then(() => { if (state.page === page && L.gameId === id) paint(page, 'game-books', gameBooksHtml(lg)); });
  }
  function gameBooksHtml(lg) {
    const L = league(lg), G = L.gbk;
    if (!G || G.id !== L.gameId || G.none) return '';
    const open = (body) => '<details class="sp-matchup sp-bk-game"><summary>Books</summary>' + body + '</details>';
    if (G.err) return open(errorBox(G.err, 'game-books'));
    if (!G.data) return open('<p class="sp-loading">Loading every book’s line…</p>');
    const D = G.data;
    if (D.state === 'off') return '';
    const g = L.game && L.game.game, home = g ? String(g.home_team).toUpperCase() : 'Home', away = g ? String(g.away_team).toUpperCase() : 'Away';
    const GB = D.games && D.games[0];
    const gameTable = GB && GB.books.length ? '<h5>Game lines by book</h5><div class="sp-table-wrap"><table class="sp-table" data-nosort><thead><tr><th>Book</th><th class="sp-n">Total</th><th class="sp-n">Over (no-vig)</th><th class="sp-n">' + escape(home) + (lg === 'mlb' ? ' run line' : ' margin') + '</th><th class="sp-n">' + escape(home) + ' ML</th><th class="sp-n">' + escape(away) + ' ML</th><th class="sp-n">' + escape(home) + ' win</th></tr></thead><tbody>' +
      GB.books.map((b) => '<tr><td>' + escape(b.name || bookName(b.book)) + '</td><td class="sp-n">' + escape(fv(b.total)) + (isNum(b.total_vs_median) && b.total_vs_median ? ' <small class="sp-muted">' + escape(bkSigned(b.total_vs_median)) + '</small>' : '') + '</td><td class="sp-n">' + escape(lhPct(b.over)) + '</td><td class="sp-n">' + escape(fv(b.home_margin)) + '</td><td class="sp-n">' + escape(lhOdds(b.ml && b.ml.home)) + '</td><td class="sp-n">' + escape(lhOdds(b.ml && b.ml.away)) + '</td><td class="sp-n">' + escape(lhPct(b.home_win)) + '</td></tr>').join('') +
      '<tr class="sp-bk-cons"><td>Median</td><td class="sp-n">' + escape(fv(GB.consensus.total)) + '</td><td class="sp-n">' + escape(lhPct(GB.consensus.over)) + '</td><td class="sp-n">' + escape(fv(GB.consensus.home_margin)) + '</td><td class="sp-n">' + escape(GB.best_moneyline.home ? 'best ' + lhOdds(GB.best_moneyline.home.price) : '') + '</td><td class="sp-n">' + escape(GB.best_moneyline.away ? 'best ' + lhOdds(GB.best_moneyline.away.price) : '') + '</td><td class="sp-n">' + escape(lhPct(GB.consensus.home_win)) + '</td></tr></tbody></table></div>' : '';
    const names = {};
    if (L.game && L.game.teams) Object.keys(L.game.teams).forEach((t) => (L.game.teams[t].players || []).forEach((p) => { names[p.player_id] = p.name; }));
    const ps = (D.players || []).filter((x) => (x.consensus.books || 0) >= 2).slice(0, 30);
    const players = ps.length ? '<h5>Player lines: where the books expect each to land</h5><div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Player</th><th>Stat</th><th class="sp-n">Books</th><th class="sp-n">Low–high</th><th class="sp-n">Consensus</th><th class="sp-n">PrizePicks</th><th class="sp-n">Model</th><th class="sp-n">Last 10</th></tr></thead><tbody>' +
      ps.map((x) => '<tr' + (x.check_why ? ' class="sp-bk-out"' : '') + '><td><button type="button" class="sp-link" data-sp-bk-player="' + escape(x.player_id) + '">' + escape(names[x.player_id] || x.player_id) + '</button></td><td>' + escape(SHORT[x.stat] || label(x.stat)) + '</td><td class="sp-n">' + num(x.consensus.books) + '</td><td class="sp-n">' + escape(x.consensus.range ? x.consensus.range.low.toFixed(1) + '–' + x.consensus.range.high.toFixed(1) : '—') + '</td><td class="sp-n"><b>' + escape(isNum(x.consensus.landing) ? x.consensus.landing.toFixed(1) : '—') + '</b></td><td class="sp-n">' + escape(x.prizepicks ? fv(x.prizepicks.line) : '—') + '</td><td class="sp-n">' + escape(x.model ? x.model.mean.toFixed(1) : '—') + (x.check_why ? ' <small class="sp-out">check why</small>' : '') + '</td><td class="sp-n">' + escape(isNum(x.last10_avg) ? x.last10_avg.toFixed(1) : '—') + '</td></tr>').join('') + '</tbody></table></div>' : '';
    const MV = G.moves, hw = MV && MV.home_win, bk = MV && MV.books;
    const moves = hw || bk ? '<h5>Moneyline through the day</h5><p class="sp-muted">' + (hw ? escape(home) + ' win chance (the books’ median, margin removed) opened ' + lhPct(hw.open) + ', now ' + lhPct(hw.now) + ' (high ' + lhPct(hw.high) + ', low ' + lhPct(hw.low) + ', ' + num(hw.steps) + ' reading' + (hw.steps === 1 ? '' : 's') + '). ' : '') +
      (bk ? 'The ' + num(bk.count) + ' book' + (bk.count === 1 ? '' : 's') + ' now range ' + lhPct(bk.home_win_low) + ' (' + escape(bookName(bk.lowest)) + ') to ' + lhPct(bk.home_win_high) + ' (' + escape(bookName(bk.highest)) + '), ' + num(bk.price_changes) + ' price change' + (bk.price_changes === 1 ? '' : 's') + ' so far.' : '') + '</p>' : '';
    if (!gameTable && !players && !moves) return open('<p class="sp-muted">No book lines are stored for this game yet.</p>');
    return open(gameTable + moves + players + '<p class="sp-note">' + escape(D.note) + ' A row marked check why: our model sits 15%+ from the books and his last 10 games side with the books; open the player’s Books tab for the reasons.</p>');
  }

  // ---- Line moves (lib/sports/line-history.mjs, 2026-12-03) ----------------
  // Every step the hourly props scan saw for a player's lines: PrizePicks
  // (standard, Goblin, Demon) next to each sportsbook's main line and odds,
  // so the owner can see when the line setters moved a player and how far.
  const BOOK_NAMES = { draftkings: 'DraftKings', fanduel: 'FanDuel', betmgm: 'BetMGM', pinnacle: 'Pinnacle', betrivers: 'BetRivers', fanatics: 'Fanatics', bovada: 'Bovada', unibet: 'Unibet',
    novig: 'Novig', prophetx: 'ProphetX', hardrock: 'Hard Rock', underdog: 'Underdog', kalshi: 'Kalshi', polymarket_us: 'Polymarket US', polymarket_intl: 'Polymarket Intl', caesars: 'Caesars', espnbet: 'ESPN BET', betonline: 'BetOnline', mybookie: 'MyBookie',
    sleeper: 'Sleeper', dabble: 'Dabble', parlayplay: 'ParlayPlay', pick6: 'DraftKings Pick6' };
  const bookName = (b) => BOOK_NAMES[b] || String(b || '');
  const lhOdds = (v) => (typeof v === 'number' && isFinite(v) ? (v > 0 ? '+' + v : v < 0 ? '−' + Math.abs(v) : 'even') : '—');
  const lhPct = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) + '%' : '—');
  const LH_START = '2026-12-03';
  function etDateOf(iso) {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso)); } catch (_) { return ''; }
  }
  function lhWhen(iso) {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: zone(), weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)); } catch (_) { return iso; }
  }
  const signed1 = (v) => (typeof v === 'number' && isFinite(v) ? (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(Math.round(v * 10) / 10) : '—');
  function moveHtml(v) {
    if (!(typeof v === 'number' && isFinite(v)) || v === 0) return '<span class="sp-muted">' + (v === 0 ? 'no move' : '—') + '</span>';
    return '<span class="' + (v > 0 ? 'sp-pos' : 'sp-neg') + '">' + (v > 0 ? '▲ ' : '▼ ') + escape(signed1(v)) + '</span>';
  }
  function loadPlayerLines(page, lg) {
    const L = league(lg), id = L.playerId;
    // Kept while the player stays open; read again after five minutes (the
    // props scan runs hourly, the Owner's board more often).
    if (!id || (L.lh && L.lh.id === id && (L.lh.pending || (L.lh.data && Date.now() - L.lh.at < 300000)))) return;
    const keep = L.lh && L.lh.id === id ? L.lh : null;
    L.lh = { id, data: null, err: null, pending: true, at: Date.now(), pick: keep ? keep.pick : null, stat: keep ? keep.stat : null };
    const request = L.lh;
    api('line-history', { sport: lg, player: id, days: 10 }).then(data => { request.data = data; }, err => { request.err = err; })
      .then(() => {
        request.pending = false;
        if (L.lh !== request || state.page !== page || L.playerId !== id || !L.player) return;
        if (L.ptab === 'lines') { fitLines(page); paint(page, 'ptab', playerTabHtml(lg, 'lines')); }
        if (lg === 'nba' && L.ptab === 'overview') nbaControls?.refresh();
      });
  }
  function loadGameLines(page, lg, id, startUtc) {
    const L = league(lg), date = etDateOf(startUtc);
    if (!date || date < LH_START) { L.glh = { id, data: null, err: null, none: true }; return; }
    L.glh = { id, data: null, err: null };
    api('line-history', { sport: lg, game: id, date }).then((data) => { if (L.glh && L.glh.id === id) L.glh.data = data; }, (err) => { if (L.glh && L.glh.id === id) L.glh.err = err; })
      .then(() => { if (state.page === page && L.gameId === id) paint(page, 'game-lines', gameLinesHtml(lg)); });
  }
  // Changes in a step list ([{ time_utc, line }]), client copy of changesOf.
  function lhChanges(pts, at) {
    const out = [];
    let prev;
    (pts || []).forEach((p) => { const v = at(p); if (prev !== undefined && v !== prev) out.push({ p, from: prev, to: v }); prev = v; });
    return out;
  }
  // A step chart: each series holds [{ t (ms), v }]; v null = off the board.
  function stepChartSvg(series, opts) {
    const f = frame(opts.width), all = [];
    series.forEach((s) => s.pts.forEach((p) => { if (isNum(p.v)) all.push(p); }));
    (opts.bands || []).forEach((b) => b.pts.forEach((p) => { if (isNum(p.lo)) all.push({ t: p.t, v: p.lo }, { t: p.t, v: p.hi }); }));
    if (!all.length) return '';
    // A pulled step (null) still sets the time range, so the line ends there.
    const times = all.map((p) => p.t).concat(...series.map((s) => s.pts.map((p) => p.t)));
    const t0 = Math.min(...times), tLast = Math.max(...times);
    const t1 = Math.max(tLast + 30 * 60000, Math.min(opts.end || 0, tLast + 18 * 3600000));
    const [lo, hi] = opts.range || tightRange(all.map((p) => p.v));
    const { y, grid } = yAxis(f, lo, hi);
    const x = (t) => f.L + ((t - t0) / Math.max(1, t1 - t0)) * (f.W - f.L - f.R);
    const path = (pts) => {
      let d = '', on = false;
      pts.forEach((p, i) => {
        const nx = i + 1 < pts.length ? pts[i + 1].t : t1;
        if (!isNum(p.v)) { on = false; return; }
        d += (on ? 'V' + y(p.v).toFixed(1) : 'M' + x(p.t).toFixed(1) + ' ' + y(p.v).toFixed(1)) + 'H' + x(nx).toFixed(1);
        on = true;
      });
      return d;
    };
    const ticks = [];
    // Hour ticks, about one per 90 px so the labels never touch.
    const span = t1 - t0, room = Math.max(2, Math.floor((f.W - f.L - f.R) / 90));
    const stepH = [1, 2, 3, 4, 6, 12, 24, 48].find((h) => span / (h * 3600000) <= room) || 72;
    for (let t = Math.ceil(t0 / (stepH * 3600000)) * stepH * 3600000; t <= t1 && ticks.length < 12; t += stepH * 3600000) ticks.push(t);
    const xl = ticks.map((t) => '<text class="sp-ch-axis" x="' + x(t).toFixed(1) + '" y="' + (f.H - f.B + 14) + '" text-anchor="middle">' + escape(lhWhen(new Date(t).toISOString()).replace(/:00/, '')) + '</text>').join('');
    const bands = (opts.bands || []).map((b) => {
      // One shape per stretch with a line up: a point with no value is a gap.
      const runs = [[]];
      b.pts.forEach((p, i) => { if (isNum(p.lo)) runs[runs.length - 1].push({ lo: p.lo, hi: p.hi, t: p.t, nx: i + 1 < b.pts.length ? b.pts[i + 1].t : t1 }); else runs.push([]); });
      const d = runs.filter((r) => r.length).map((r) => r.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p.hi).toFixed(1) + 'L' + x(p.nx).toFixed(1) + ' ' + y(p.hi).toFixed(1)).join('') +
        r.slice().reverse().map((p) => 'L' + x(p.nx).toFixed(1) + ' ' + y(p.lo).toFixed(1) + 'L' + x(p.t).toFixed(1) + ' ' + y(p.lo).toFixed(1)).join('') + 'Z').join('');
      return d ? '<path class="' + b.cls + '" d="' + d + '"/>' : '';
    }).join('');
    const lines = series.map((s) => '<path class="' + s.cls + '" d="' + path(s.pts) + '"/>').join('');
    const hov = [];
    const dots = series.filter((s) => s.dots).map((s) => lhChanges(s.pts, (p) => p.v).map((c) => {
      const p = c.p;
      hov.push({ x: x(p.t), y: isNum(p.v) ? y(p.v) : y(c.from), label: s.name + ' · ' + lhWhen(new Date(p.t).toISOString()) + '\n' + (isNum(c.from) ? fv(c.from) : 'off') + ' → ' + (isNum(c.to) ? fv(c.to) : 'pulled') + (p.tip ? '\n' + p.tip : '') });
      if (!isNum(p.v)) return '<text class="sp-ch-sub" x="' + x(p.t).toFixed(1) + '" y="' + (y(c.from) - 6).toFixed(1) + '" text-anchor="middle">pulled</text>';
      const mv = isNum(c.from) ? c.to - c.from : null;
      return '<circle class="' + s.dotCls + '" cx="' + x(p.t).toFixed(1) + '" cy="' + y(p.v).toFixed(1) + '" r="3.6"/>' +
        (mv != null && opts.labels ? '<text class="sp-ch-val" x="' + x(p.t).toFixed(1) + '" y="' + (y(p.v) + (mv > 0 ? -7 : 14)).toFixed(1) + '" text-anchor="middle">' + escape(signed1(mv)) + '</text>' : '');
    }).join('')).join('');
    (opts.bands || []).filter((b) => b.name).forEach((b) => b.pts.forEach((p) => { if (isNum(p.lo)) hov.push({ x: x(p.t), y: y(p.hi), label: b.name + ' · ' + lhWhen(new Date(p.t).toISOString()) + '\n' + (p.lo === p.hi ? 'All books at ' + fv(p.lo) : 'Lowest ' + fv(p.lo) + ' · highest ' + fv(p.hi)) }); }));
    series.filter((s) => s.hover).forEach((s) => s.pts.forEach((p) => { if (isNum(p.v)) hov.push({ x: x(p.t), y: y(p.v), label: s.name + ' · ' + lhWhen(new Date(p.t).toISOString()) + '\n' + (opts.fmt ? opts.fmt(p.v) : fv(p.v)) + (p.tip ? '\n' + p.tip : '') }); }));
    const start = opts.start && opts.start > t0 && opts.start <= t1 ? '<line class="sp-ch-avg" x1="' + x(opts.start).toFixed(1) + '" x2="' + x(opts.start).toFixed(1) + '" y1="' + f.T + '" y2="' + (f.H - f.B) + '"/><text class="sp-ch-sub" x="' + (x(opts.start) - 4).toFixed(1) + '" y="' + (f.T + 10) + '" text-anchor="end">start</text>' : '';
    const fmtY = !opts.fmt ? grid : axisTicks(lo, hi, f.narrow ? 4 : 6).map((t) => '<line class="sp-ch-grid" x1="' + f.L + '" x2="' + (f.W - f.R) + '" y1="' + y(t).toFixed(1) + '" y2="' + y(t).toFixed(1) + '"/>' +
      '<text class="sp-ch-axis" x="' + (f.L - 6) + '" y="' + (y(t) + 3.5).toFixed(1) + '" text-anchor="end">' + escape(opts.fmt(t)) + '</text>').join('');
    return svgOpen(f, opts.label, hoverAttr(hov.sort((a, b) => a.x - b.x))) + fmtY + bands + lines + start + dots + xl + '</svg>';
  }
  const lhMs = (iso) => Date.parse(iso);
  function lhPlotSeries(S) {
    const out = [], bookPts = S.books || {}, names = Object.keys(bookPts);
    // Books' range: after each book step, the lowest and highest latest line.
    // A book that pulled its line (null) leaves the range until it posts again.
    const ev = [];
    names.forEach((b) => bookPts[b].forEach((p) => ev.push({ b, p })));
    ev.sort((a, c) => lhMs(a.p.time_utc) - lhMs(c.p.time_utc));
    const latest = {}, band = [];
    ev.forEach((e) => { if (isNum(e.p.line)) latest[e.b] = e.p.line; else delete latest[e.b]; const v = Object.keys(latest).map((k) => latest[k]); const row = { t: lhMs(e.p.time_utc), lo: v.length ? Math.min(...v) : null, hi: v.length ? Math.max(...v) : null }; if (band.length && band[band.length - 1].t === row.t) band[band.length - 1] = row; else band.push(row); });
    if (S.goblin && S.goblin.length) out.push({ name: 'Goblin 👺', cls: 'sp-lh-goblin', dotCls: 'sp-lh-dot-goblin', dots: true, pts: S.goblin.map((p) => ({ t: lhMs(p.time_utc), v: p.lines.length ? Math.max(...p.lines) : null, tip: p.lines.length > 1 ? 'all Goblin lines: ' + p.lines.join(', ') : '' })) });
    if (S.demon && S.demon.length) out.push({ name: 'Demon 😈', cls: 'sp-lh-demon', dotCls: 'sp-lh-dot-demon', dots: true, pts: S.demon.map((p) => ({ t: lhMs(p.time_utc), v: p.lines.length ? Math.min(...p.lines) : null, tip: p.lines.length > 1 ? 'all Demon lines: ' + p.lines.join(', ') : '' })) });
    if (S.books_median && S.books_median.length) out.push({ name: 'Books’ median', cls: 'sp-lh-books', dotCls: 'sp-lh-dot-books', dots: true, pts: S.books_median.map((p) => ({ t: lhMs(p.time_utc), v: p.line, tip: p.books + ' book' + (p.books === 1 ? '' : 's') + ' · Over ' + lhPct(p.over_no_vig) })) });
    if (S.prizepicks && S.prizepicks.length) out.push({ name: 'PrizePicks', cls: 'sp-lh-pp', dotCls: 'sp-lh-dot-pp', dots: true, pts: S.prizepicks.map((p) => ({ t: lhMs(p.time_utc), v: p.line, tip: p.exact ? 'time from PrizePicks' : 'seen by the hourly scan' })) });
    return { series: out, band: band.length ? [{ cls: 'sp-lh-band', name: 'Books’ range', pts: band }] : [] };
  }
  function lhOddsSvg(S) {
    const names = Object.keys(S.books || {});
    if (!names.length) return '';
    const series = names.map((b) => ({ name: bookName(b), cls: 'sp-lh-book1', hover: true, pts: S.books[b].map((p) => ({ t: lhMs(p.time_utc), v: p.over_no_vig, tip: 'line ' + fv(p.line) + ' · Over ' + lhOdds(p.over) + ' / Under ' + lhOdds(p.under) })) }));
    if (S.books_median.length) series.push({ name: 'Books’ median', cls: 'sp-lh-books', hover: true, pts: S.books_median.map((p) => ({ t: lhMs(p.time_utc), v: p.over_no_vig, tip: 'median line ' + fv(p.line) })) });
    const vals = series.flatMap((s) => s.pts.map((p) => p.v)).filter(isNum);
    const lo = Math.max(0, Math.min(0.4, Math.min(...vals) - 0.05)), hi = Math.min(1, Math.max(0.6, Math.max(...vals) + 0.05));
    return stepChartSvg(series, { label: 'Sportsbooks’ no-vig chance of the Over over time', range: [lo, hi], fmt: (v) => Math.round(v * 100) + '%' });
  }
  // Every change, newest first, from every source.
  function lhChangeRows(S) {
    const rows = [];
    lhChanges(S.prizepicks, (p) => p.line).forEach((c) => rows.push({ t: c.p.time_utc, src: 'PrizePicks', from: c.from, to: c.to, exact: c.p.exact }));
    [['goblin', 'Goblin 👺'], ['demon', 'Demon 😈']].forEach(([k, name]) => lhChanges(S[k], (p) => p.lines.join(', ')).forEach((c) => rows.push({ t: c.p.time_utc, src: name, fromTxt: c.from || 'none', toTxt: c.to || 'none' })));
    Object.keys(S.books || {}).forEach((b) => {
      const pts = S.books[b];
      pts.forEach((p, i) => { if (!i) return; const q = pts[i - 1]; rows.push({ t: p.time_utc, src: bookName(b), from: q.line, to: p.line, over: p.over, under: p.under, pFrom: q.over_no_vig, pTo: p.over_no_vig, exact: p.exact }); });
    });
    return rows.sort((a, b) => lhMs(b.t) - lhMs(a.t));
  }
  function lhChangesTable(S) {
    const rows = lhChangeRows(S);
    if (!rows.length) return '<p class="sp-muted">No line has moved yet. The first lines seen are on the chart; every later change will be listed here.</p>';
    return '<div class="sp-table-wrap"><table class="sp-table sp-lh-table" data-ts-key="sp-line-moves"><thead><tr><th>When</th><th>Source</th><th class="sp-n">Line</th><th class="sp-n">Move</th><th class="sp-n" title="American odds after the change, Over / Under">Odds</th><th class="sp-n" title="The book’s chance of the Over with its margin removed">Over chance</th></tr></thead><tbody>' +
      rows.slice(0, 200).map((r) => {
        const moved = isNum(r.from) && isNum(r.to) ? r.to - r.from : null;
        const line = r.fromTxt != null ? escape(r.fromTxt) + ' → ' + escape(r.toTxt) : (isNum(r.from) ? fv(r.from) : 'off') + ' → ' + (isNum(r.to) ? fv(r.to) : 'pulled');
        return '<tr><td data-sort="' + lhMs(r.t) + '">' + escape(lhWhen(r.t)) + (r.exact ? '' : ' <small class="sp-muted" title="Seen by the hourly scan; the change happened at or before this time">scan</small>') + '</td><td>' + escape(r.src) + '</td><td class="sp-n">' + line + '</td>' +
          '<td class="sp-n">' + (moved == null ? (r.to == null && r.fromTxt == null ? '<span class="sp-neg">pulled</span>' : r.from == null && r.fromTxt == null ? '<span class="sp-muted">reposted</span>' : '—') : moved === 0 ? '<span class="sp-muted">price only</span>' : moveHtml(moved)) + '</td>' +
          '<td class="sp-n">' + (r.over != null ? escape(lhOdds(r.over)) + ' / ' + escape(lhOdds(r.under)) : '<span class="sp-muted">—</span>') + '</td>' +
          '<td class="sp-n">' + (isNum(r.pTo) ? escape(lhPct(r.pFrom)) + ' → ' + escape(lhPct(r.pTo)) : '<span class="sp-muted">—</span>') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function lhSummaryHtml(S) {
    const s = S.summary || {}, pp = s.prizepicks, bk = s.books_median, po = s.books_over_no_vig;
    const cell = (name, a, b, mv, fmt) => '<div><dt>' + escape(name) + '</dt><dd>' + escape(fmt(a)) + ' → ' + escape(fmt(b)) + ' <small class="' + (mv > 0 ? 'sp-pos' : mv < 0 ? 'sp-neg' : '') + '">' + escape(mv ? signed1(mv) : 'no move') + '</small></dd></div>';
    return '<dl class="sp-facts">' + (pp ? cell(pp.pulled ? 'PrizePicks (now pulled)' : 'PrizePicks', pp.first, pp.pulled ? pp.last_line : pp.latest, pp.move, fv) : '') +
      (bk ? cell('Books’ median (' + s.books + ')', bk.first, bk.latest, bk.move, fv) : '') +
      (po ? '<div><dt>Books’ Over chance</dt><dd>' + escape(lhPct(po.first)) + ' → ' + escape(lhPct(po.latest)) + ' <small class="' + (po.move > 0 ? 'sp-pos' : po.move < 0 ? 'sp-neg' : '') + '">' + escape(po.move ? signed1(Math.round(po.move * 100)) + ' pts' : 'no move') + '</small></dd></div>' : '') +
      '<div><dt>Changes</dt><dd>' + num(s.changes) + '</dd></div></dl>';
  }
  function lhSeriesHtml(S, start) {
    const plot = lhPlotSeries(S);
    const chart = stepChartSvg(plot.series, { label: 'How the ' + label(S.stat).toLowerCase() + ' line moved over time', bands: plot.band, labels: true, start, end: start });
    const legend = '<p class="sp-ch-legend"><span><i class="sp-key-line sp-lh-key-pp"></i>PrizePicks</span>' + (S.books_median.length ? '<span><i class="sp-key-line sp-lh-key-books"></i>Books’ median</span><span><i class="sp-swatch sp-lh-key-band"></i>Range across books</span>' : '') +
      (S.goblin.length ? '<span><i class="sp-key-line sp-lh-key-goblin"></i>Goblin 👺</span>' : '') + (S.demon.length ? '<span><i class="sp-key-line sp-lh-key-demon"></i>Demon 😈</span>' : '') + '</p>';
    const odds = lhOddsSvg(S);
    return lhSummaryHtml(S) + '<div class="sp-ch-wrap">' + legend + chart + '</div>' +
      (odds ? '<h6>Sportsbooks’ chance of the Over (margin removed)</h6><div class="sp-ch-wrap">' + odds + '</div><p class="sp-note">A book can reprice a player without moving his line: the Over chance rising means the books think he is more likely to clear the same number. Thin lines are single books; the bold line is their median.</p>' : '') +
      '<h6>Every change</h6>' + lhChangesTable(S);
  }
  // Draw the line charts at the width of the tab body.
  function fitLines(page) {
    const el = part(page, 'ptab'), w = el ? el.clientWidth : 0;
    if (w > 0) chartW = w;
  }
  function linesTabHtml(lg) {
    const L = league(lg), H = L.lh, P = L.player;
    if (!H || H.id !== L.playerId || H.pending) return '<p class="sp-loading">Loading the line history…</p>';
    if (H.err) return errorBox(H.err, 'player-lines');
    const all = (H.data && H.data.series) || [];
    const intro = '<p class="sp-note">Every change the hourly props scan (9:37 AM to 11:37 PM ET) saw in this player’s lines, from ' + escape(fmtDay(LH_START)) + ': PrizePicks next to each sportsbook’s main line and odds. A time marked “scan” is when the scan saw the change; it happened at or before then. Unmarked times are the provider’s own change time.</p>';
    if (!all.length) return intro + '<p class="sp-muted">No lines stored for this player in the last 10 days yet. Lines are recorded when PrizePicks posts him and the props scan matches the name.</p>';
    const games = [];
    all.forEach((s) => { if (!games.some((g) => g.game_id === s.game_id)) games.push({ game_id: s.game_id, date: s.date }); });
    games.sort((a, b) => b.date.localeCompare(a.date));
    const gsel = games.some((g) => g.game_id === H.pick) ? H.pick : games[0].game_id;
    const inGame = all.filter((s) => s.game_id === gsel);
    const main = inGame.slice().sort((a, b) => (b.summary.changes - a.summary.changes) || (STAT_ORDER_OF(lg, a.stat) - STAT_ORDER_OF(lg, b.stat)));
    const ssel = inGame.some((s) => s.stat === H.stat) ? H.stat : main[0].stat;
    const S = inGame.find((s) => s.stat === ssel);
    const gameOf = (g) => { const ng = P && P.next_game && P.next_game.game_id === g.game_id ? P.next_game : null; return ng ? (String(ng.away_team).toUpperCase() + ' @ ' + String(ng.home_team).toUpperCase() + ', ' + fmtDay(g.date)) : fmtDay(g.date); };
    const gchips = games.length > 1 ? '<div class="sp-seg" role="group" aria-label="Game">' + games.map((g) => '<button type="button" data-sp-lh-game="' + escape(g.game_id) + '" aria-pressed="' + (g.game_id === gsel ? 'true' : 'false') + '">' + escape(gameOf(g)) + '</button>').join('') + '</div>' : '<p class="sp-muted">' + escape(gameOf(games[0])) + '</p>';
    const schips = '<div class="sp-seg sp-lh-stats" role="group" aria-label="Stat">' + inGame.map((s) => '<button type="button" data-sp-lh-stat="' + escape(s.stat) + '" aria-pressed="' + (s.stat === ssel ? 'true' : 'false') + '">' + escape(SHORT[s.stat] || label(s.stat)) + (s.summary.changes ? ' <small>' + s.summary.changes + '</small>' : '') + '</button>').join('') + '</div>';
    const start = P && P.next_game && P.next_game.game_id === gsel ? lhMs(P.next_game.start_utc) : null;
    return intro + gchips + schips + lhSeriesHtml(S, start);
  }
  const STAT_ORDER_OF = (lg, st) => { const i = ((CATALOG[lg] || []).map((x) => x.id)).indexOf(st); return i < 0 ? 999 : i; };
  // The game panel's Line moves: the spread and total path and every player
  // whose PrizePicks or sportsbook line moved.
  function gameLinesHtml(lg) {
    const L = league(lg), G = L.glh;
    if (!G || G.id !== L.gameId) return '';
    // Keep the reader's open or closed choice for this game across repaints
    // (data loading, a resize).
    const was = part('sports-' + lg, 'game-lines')?.querySelector('details.sp-lh-game');
    const keepOpen = !was || was.getAttribute('data-sp-glh-game') !== String(G.id) || was.open;
    const open = (body) => '<details class="sp-matchup sp-lh-game" data-sp-glh-game="' + escape(G.id) + '"' + (keepOpen ? ' open' : '') + '><summary>Line moves</summary>' + body + '</details>';
    if (G.none) return '';
    if (G.err) return open(errorBox(G.err, 'game-lines'));
    if (!G.data) return open('<p class="sp-loading">Loading the line history…</p>');
    const D = G.data, g = L.game && L.game.game, gl = (D.games[0] && D.games[0].lines) || [];
    const names = {};
    if (L.game && L.game.teams) Object.keys(L.game.teams).forEach((t) => (L.game.teams[t].players || []).forEach((p) => { names[p.player_id] = p.name; }));
    const start = g ? lhMs(g.start_utc) : null;
    let charts = '';
    if (gl.length) {
      const home = g ? String(g.home_team).toUpperCase() : 'home';
      const panel = part('sports-' + lg, 'game-lines');
      const measured = panel?.querySelector('.sp-ch-wrap')?.clientWidth;
      const room = (panel?.clientWidth || part('sports-' + lg, 'game')?.clientWidth || host.innerWidth || 720) - 32;
      const width = measured || (room >= 1218 ? (room - 18) / 2 : room);
      // Each chart's text alternative names where the line opened, where it
      // is now and how often it moved, since the move sizes are drawn on the
      // chart only when it is wide and not crowded (and in the readout).
      const said = (vals) => { const v = vals.filter(isNum), moves = v.filter((x, i) => i && x !== v[i - 1]).length;
        return v.length ? ': opened at ' + fv(v[0]) + ', latest ' + fv(v[v.length - 1]) + ', ' + moves + ' move' + (moves === 1 ? '' : 's') : ''; };
      const showMoves = (vals) => width >= 560 && vals.filter((x, i) => i && isNum(x) && x !== vals[i - 1]).length <= 12;
      const totals = gl.map((p) => p.total), margins = gl.map((p) => p.home_margin);
      charts = '<div class="sp-lh-pair"><div class="sp-ch-wrap"><h6>Game total</h6>' + stepChartSvg([{ name: 'Total', cls: 'sp-lh-books', dotCls: 'sp-lh-dot-books', dots: true, hover: true, pts: gl.map((p) => ({ t: lhMs(p.time_utc), v: p.total })) }], { width, label: 'Game total over time' + said(totals), labels: showMoves(totals), start, end: start }) + '</div>' +
        '<div class="sp-ch-wrap"><h6>' + escape(home) + ' expected margin</h6>' + stepChartSvg([{ name: home + ' margin', cls: 'sp-lh-pp', dotCls: 'sp-lh-dot-pp', dots: true, hover: true, pts: gl.map((p) => ({ t: lhMs(p.time_utc), v: p.home_margin, tip: isNum(p.home_win) ? home + ' win ' + lhPct(p.home_win) : '' })) }], { width, label: home + ' expected margin over time' + said(margins), labels: showMoves(margins), start, end: start }) + '</div></div>';
    }
    const moved = D.series.filter((s) => s.summary.changes > 0);
    const rows = moved.slice(0, 40).map((s) => {
      const pp = s.summary.prizepicks, bk = s.summary.books_median, po = s.summary.books_over_no_vig;
      const last = lhChangeRows(s)[0];
      return '<tr><td><button type="button" class="sp-link" data-sp-lh-player="' + escape(s.player_id) + '" data-sp-lh-player-stat="' + escape(s.stat) + '">' + escape(names[s.player_id] || s.player_id) + '</button></td><td>' + escape(SHORT[s.stat] || label(s.stat)) + '</td>' +
        '<td class="sp-n">' + (pp ? fv(pp.first) + ' → ' + fv(pp.pulled ? pp.last_line : pp.latest) + ' ' + moveHtml(pp.move) + (pp.pulled ? ' <small class="sp-neg">pulled</small>' : '') : '<span class="sp-muted">—</span>') + '</td>' +
        '<td class="sp-n">' + (bk ? fv(bk.first) + ' → ' + fv(bk.latest) + ' ' + moveHtml(bk.move) : '<span class="sp-muted">—</span>') + '</td>' +
        '<td class="sp-n">' + (po ? escape(lhPct(po.first)) + ' → ' + escape(lhPct(po.latest)) : '<span class="sp-muted">—</span>') + '</td>' +
        '<td class="sp-n">' + s.summary.changes + '</td><td data-sort="' + (last ? lhMs(last.t) : 0) + '">' + (last ? escape(lhWhen(last.t)) : '—') + '</td></tr>';
    }).join('');
    const table = moved.length ? '<div class="sp-table-wrap"><table class="sp-table sp-lh-table" data-ts-key="sp-game-line-moves"><thead><tr><th>Player</th><th>Stat</th><th class="sp-n">PrizePicks</th><th class="sp-n">Books’ median</th><th class="sp-n">Books’ Over chance</th><th class="sp-n">Changes</th><th>Last change</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      (moved.length > 40 ? '<p class="sp-muted">The 40 biggest movers of ' + moved.length + '.</p>' : '')
      : '<p class="sp-muted">No player line has moved yet' + (D.series.length ? ' (' + D.series.length + ' lines watched)' : '') + '.</p>';
    return open(charts + '<h6>Player lines that moved</h6>' + table + '<p class="sp-note">From the hourly props scan, since ' + escape(fmtDay(LH_START)) + '. Select a name to see every change on the player’s Line moves tab.</p>');
  }

  // ---- Charts --------------------------------------------------------------
  // Drawn as plain SVG and HTML (the page has no chart library). Hover and
  // tap readouts use the site's shared engine when the page passes it in
  // (options.hover). Every chart reads only the player's stored games.
  const hoverAttr = (pts) => (options.hover ? options.hover(pts) : '');
  // HTML bars (no SVG) get the same readout through data-ch-tip: hover, tap
  // or keyboard focus shows the label ('\n' = a line break). focusable adds
  // tabindex for a row with nothing else to focus.
  const tipAttr = (text, focusable) => (options.hover ? ' data-ch-tip="' + escape(text) + '"' + (focusable ? ' tabindex="0"' : '') : '');
  const narrowScreen = () => (host.innerWidth || 1024) < 560;
  const gv = (g, st) => (st === 'minutes' ? g.minutes : g.stats ? g.stats[st] : null);
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const avgOf = (xs) => (xs.length ? sum(xs) / xs.length : null);
  const sdOf = (xs) => { const m = avgOf(xs); return xs.length > 1 ? Math.sqrt(sum(xs.map((x) => (x - m) * (x - m))) / (xs.length - 1)) : 0; };
  const medianOf = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
  const f1 = (v) => (isNum(v) ? (Math.round(v * 10) / 10).toFixed(1) : '—');
  const fv = (v) => (isNum(v) ? (Number.isInteger(v) ? String(v) : (Math.round(v * 10) / 10).toFixed(1)) : '—');
  // The NBA Cup final counts in no season total, as on NBA.com and Player stats.
  const isCupFinal = (lg, g) => lg === 'nba' && g.season_type === 'CUP';
  // A game exactly on a whole-number line is a tie (the pick comes out or the
  // stake comes back): every count leaves it out and names it (2026-12-29).
  const hitText = (x) => x.hits + '/' + (x.games - (x.pushes || 0));
  const tiesN = (n) => n + (n === 1 ? ' tie' : ' ties');
  const tiesText = (n) => (n ? ' <span class="sp-muted">(' + tiesN(n) + ')</span>' : '');
  const tiesTip = (n) => n + ' landed exactly on the line, not counted';
  const sideCls = (v, ref) => (ref == null ? 'is-at' : v > ref ? 'is-over' : v < ref ? 'is-under' : 'is-at');
  const unitWord = (st) => ({ threes: 'threes', touchdowns: 'TDs', fantasy: 'fantasy points' })[st] || (statGroup(st) === 'combo' ? SHORT[st] : label(st).toLowerCase());
  const seasonLabel = (lg, y) => (crossYear(lg) ? y + '–' + String(y + 1).slice(2) : String(y));
  function niceStep(raw, steps) {
    if (!(raw > 0) || !Number.isFinite(raw)) return 1;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    for (const s of steps || [1, 2, 2.5, 5, 10]) if (s * mag >= raw - 1e-9) return s * mag;
    return 10 * mag;
  }
  function axisTicks(lo, hi, target) {
    const step = niceStep((hi - lo) / Math.max(1, target - 1));
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9 && out.length < 12; v += step) out.push(Math.round(v * 1000) / 1000);
    return out;
  }
  // A line or dot chart does not need zero on its axis: pad the data range
  // and stop at zero only when the data is near it.
  function tightRange(xs) {
    let lo = Math.min(...xs), hi = Math.max(...xs);
    const pad = Math.max((hi - lo) * 0.12, Math.abs(hi) * 0.04, 0.5);
    lo -= pad; hi += pad;
    if (Math.min(...xs) >= 0 && lo < 0) lo = 0;
    return [lo, hi];
  }
  // Charts are drawn at the width of their box (measured after each paint,
  // fitCharts below), so they fill the card instead of stopping at 720 px.
  let chartW = 0;
  function frame(width = chartW) {
    const narrow = width > 0 ? width < 560 : narrowScreen();
    const W = width > 0 ? Math.round(Math.max(240, Math.min(1800, width))) : narrow ? 360 : 720;
    return { narrow, W, H: narrow ? 230 : W >= 900 ? 280 : 260, L: 38, R: 46, T: 14, B: 36 };
  }
  function fitCharts(page) {
    const lg = leagueOf(page);
    if (cardsFor(lg)) cards.fit(page);
    const el = lg && league(lg).player ? part(page, 'chart-body') : null;
    const w = el ? el.clientWidth : 0;
    if (!(w > 0) || Math.abs(w - chartW) < 16) return;
    chartW = w;
    el.innerHTML = chartBodyHtml(lg);
  }
  const svgOpen = (f, label, extra) => '<svg class="sp-ch" viewBox="0 0 ' + f.W + ' ' + f.H + '" style="max-width:' + f.W + 'px" role="img" aria-label="' + escape(label) + '"' + (extra || '') + '>';
  function yAxis(f, lo, hi) {
    const ih = f.H - f.T - f.B;
    const y = (v) => f.T + ((hi - v) / (hi - lo)) * ih;
    const grid = axisTicks(lo, hi, f.narrow ? 4 : 6).map((t) => '<line class="sp-ch-grid' + (t === 0 ? ' is-zero' : '') + '" x1="' + f.L + '" x2="' + (f.W - f.R) + '" y1="' + y(t).toFixed(1) + '" y2="' + y(t).toFixed(1) + '"/>' +
      '<text class="sp-ch-axis" x="' + (f.L - 6) + '" y="' + (y(t) + 3.5).toFixed(1) + '" text-anchor="end">' + escape(fv(t)) + '</text>').join('');
    return { y, grid };
  }
  // The average (dashed) and the typed line (solid) across the plot, each
  // with its value in the right-hand margin.
  function refLines(f, y, D) {
    const x2 = f.W - f.R;
    const tags = [];
    let h = '';
    if (isNum(D.avg)) { h += '<line class="sp-ch-avg" x1="' + f.L + '" x2="' + x2 + '" y1="' + y(D.avg).toFixed(1) + '" y2="' + y(D.avg).toFixed(1) + '"/>'; tags.push(['sp-ch-tag-avg', y(D.avg), f1(D.avg)]); }
    if (isNum(D.line)) { h += '<line class="sp-ch-ref" x1="' + f.L + '" x2="' + x2 + '" y1="' + y(D.line).toFixed(1) + '" y2="' + y(D.line).toFixed(1) + '"/>'; tags.push(['sp-ch-tag-ref', y(D.line), fv(D.line)]); }
    if (tags.length === 2 && Math.abs(tags[0][1] - tags[1][1]) < 12) {
      const up = tags[0][1] <= tags[1][1] ? 0 : 1;
      tags[up][1] -= 6; tags[1 - up][1] += 6;
    }
    return h + tags.map((t) => '<text class="sp-ch-tag ' + t[0] + '" x="' + (x2 + 4) + '" y="' + (t[1] + 3.5).toFixed(1) + '">' + escape(t[2]) + '</text>').join('');
  }
  function legendHtml(D, extra) {
    const over = isNum(D.line) ? 'Over ' + fv(D.line) : 'Above the average', under = isNum(D.line) ? 'Under' : 'Below';
    return '<p class="sp-ch-legend"><span><i class="sp-swatch is-over"></i>' + escape(over) + '</span><span><i class="sp-swatch is-under"></i>' + escape(under) + '</span>' +
      '<span><i class="sp-key-line sp-key-avg"></i>Average ' + escape(f1(D.avg)) + '</span>' +
      (isNum(D.line) ? '<span><i class="sp-key-line sp-key-ref"></i>Line ' + escape(fv(D.line)) + '</span>' : '') + (extra || '') + '</p>';
  }
  function tipText(D, it) {
    const hist = it.g && !D.noPropLine ? historicalLine(it.g, D.stat, it.v) : '';
    const word = isNum(D.line) ? (it.v > D.line ? 'over' : it.v < D.line ? 'under' : 'on') + ' the comparison line ' + fv(D.line) : (it.v > D.avg ? 'above' : it.v < D.avg ? 'below' : 'on') + ' the average ' + f1(D.avg);
    return it.when + '\n' + fv(it.v) + ' ' + (D.unitText || unitWord(D.stat)) + ' · ' + word +
      (hist ? '\n' + hist : '');
  }

  // Bars: one per game, oldest on the left. Green above the average (or the
  // typed line), red below.
  function barsSvg(D) {
    const f = frame(), n = D.items.length, vals = D.vals;
    let lo = Math.min(0, ...vals), hi = Math.max(...vals, D.avg, isNum(D.line) ? D.line : -Infinity);
    if (!(hi > lo)) hi = lo + 1;
    hi += (hi - lo) * 0.12;
    const { y, grid } = yAxis(f, lo, hi);
    const iw = f.W - f.L - f.R, slot = iw / n, bw = Math.max(2, Math.min(44, slot * 0.68));
    const showVals = n <= (f.narrow ? 10 : 20), showOpp = n <= (f.narrow ? 10 : 20), showDate = !f.narrow && n <= 12;
    // Opponent labels: one row when they fit their slot, two staggered rows
    // when they do not, and only every other one when even that is tight.
    const labelW = Math.max(...D.items.map((it) => ((it.home ? '' : '@') + String(it.opp || '')).length)) * 6.4 + 6;
    const oppRows = labelW <= slot ? 1 : 2, oppEvery = labelW <= slot * 2 ? 1 : Math.ceil(labelW / (slot * 2));
    let bars = '', vl = '', xl = '';
    const hov = [];
    D.items.forEach((it, i) => {
      const cx = f.L + slot * (i + 0.5), y0 = y(0), yv = y(it.v);
      const top = Math.min(y0, yv), h = Math.max(1.5, Math.abs(yv - y0));
      bars += '<rect class="sp-bar ' + sideCls(it.v, D.ref) + '" x="' + (cx - bw / 2).toFixed(1) + '" y="' + (it.v === 0 ? y0 - 1.5 : top).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2"/>';
      if (showVals) vl += '<text class="sp-ch-val" x="' + cx.toFixed(1) + '" y="' + (it.v >= 0 ? top - 4 : top + h + 11).toFixed(1) + '" text-anchor="middle">' + escape(fv(it.v)) + '</text>';
      const row = oppRows === 2 ? Math.floor(i / oppEvery) % 2 : 0; // the shown labels alternate rows
      if (showOpp && i % oppEvery === 0) xl += '<text class="sp-ch-axis" x="' + cx.toFixed(1) + '" y="' + (f.H - f.B + 14 + row * 12) + '" text-anchor="middle">' + (it.home ? '' : '@') + team(it.opp) + '</text>';
      if (showDate && oppRows === 1) xl += '<text class="sp-ch-axis sp-ch-sub" x="' + cx.toFixed(1) + '" y="' + (f.H - f.B + 27) + '" text-anchor="middle">' + escape(shortDate(it.date)) + '</text>';
      hov.push({ x: cx, y: Math.min(yv, y0), label: tipText(D, it) });
    });
    if (!showOpp) xl = dateTicks(f, D.items, (i) => f.L + slot * (i + 0.5));
    return svgOpen(f, label(D.stat) + ' by game, ' + n + ' games, average ' + f1(D.avg), hoverAttr(hov)) + grid + bars + refLines(f, y, D) + vl + xl + '</svg>';
  }
  function shortDate(d) { const p = String(d).split('-'); return Number(p[1]) + '/' + Number(p[2]); }
  function dateTicks(f, items, xOf) {
    const n = items.length, idx = [...new Set([0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1])];
    return idx.map((i) => '<text class="sp-ch-axis" x="' + xOf(i).toFixed(1) + '" y="' + (f.H - f.B + 14) + '" text-anchor="' + (i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle') + '">' + escape(shortDate(items[i].date) + '/' + String(items[i].date).slice(2, 4)) + '</text>').join('');
  }

  // Trend: the game-by-game line, a five-game moving average and the reference.
  function trendSvg(D) {
    const f = frame(), n = D.items.length, vals = D.vals, rolls = D.items.map((it) => it.roll);
    const [lo, hi] = tightRange(vals.concat(rolls, [D.avg], isNum(D.line) ? [D.line] : []));
    const { y, grid } = yAxis(f, lo, hi);
    const iw = f.W - f.L - f.R;
    const x = (i) => (n === 1 ? f.L + iw / 2 : f.L + (i * iw) / (n - 1));
    const line = D.items.map((it, i) => x(i).toFixed(1) + ',' + y(it.v).toFixed(1)).join(' ');
    const roll = D.items.map((it, i) => x(i).toFixed(1) + ',' + y(it.roll).toFixed(1)).join(' ');
    const r = n > 40 ? 2.5 : 3.5;
    const dots = D.items.map((it, i) => '<circle class="sp-dot ' + sideCls(it.v, D.ref) + '" cx="' + x(i).toFixed(1) + '" cy="' + y(it.v).toFixed(1) + '" r="' + r + '"/>').join('');
    const hov = D.items.map((it, i) => ({ x: x(i), y: y(it.v), label: tipText(D, it) + '\n5-game average ' + f1(it.roll) }));
    return svgOpen(f, label(D.stat) + ' trend over ' + n + ' games', hoverAttr(hov)) + grid + refLines(f, y, D) +
      (n > 1 ? '<polyline class="sp-ch-roll" points="' + roll + '"/><polyline class="sp-ch-line" points="' + line + '"/>' : '') + dots + dateTicks(f, D.items, x) + '</svg>';
  }

  // Spread: how many games landed in each range of values.
  function spreadSvg(D) {
    const f = frame(), vals = D.vals;
    const mn = Math.min(...vals), mx = Math.max(...vals);
    const whole = vals.every((v) => Number.isInteger(v));
    let step = niceStep((mx - mn) / (f.narrow ? 6 : 9), [1, 2, 5, 10]);
    if (whole) step = Math.max(1, Math.round(step));
    const start = Math.floor(mn / step) * step;
    const bins = [];
    for (let b = start; b <= mx + 1e-9 && bins.length < 40; b += step) bins.push({ b, n: 0 });
    vals.forEach((v) => { const k = Math.min(bins.length - 1, Math.floor((v - start) / step + 1e-9)); bins[k].n++; });
    const end = start + bins.length * step, top = Math.max(...bins.map((x) => x.n));
    const { y, grid } = yAxis(f, 0, top + Math.max(1, top * 0.15));
    const iw = f.W - f.L - f.R, bw = iw / bins.length;
    const xv = (v) => f.L + ((v - start) / (end - start)) * iw;
    const range = (b) => (whole ? (step === 1 ? fv(b) : fv(b) + '–' + fv(b + step - 1)) : fv(b) + ' to ' + fv(b + step));
    const cls = (b) => (D.ref == null ? 'is-at' : b + (whole ? step - 1 : step) < D.ref ? 'is-under' : b > D.ref ? 'is-over' : 'is-at');
    const every = bins.length > (f.narrow ? 7 : 12) ? 2 : 1;
    let h = '';
    const hov = [];
    bins.forEach((x, i) => {
      const x0 = f.L + i * bw, yy = y(x.n);
      if (x.n) h += '<rect class="sp-bar ' + cls(x.b) + '" x="' + (x0 + 1.5).toFixed(1) + '" y="' + yy.toFixed(1) + '" width="' + Math.max(1, bw - 3).toFixed(1) + '" height="' + (y(0) - yy).toFixed(1) + '" rx="2"/>';
      if (i % every === 0) h += '<text class="sp-ch-axis" x="' + (x0 + bw / 2).toFixed(1) + '" y="' + (f.H - f.B + 14) + '" text-anchor="middle">' + escape(fv(x.b)) + '</text>';
      hov.push({ x: x0 + bw / 2, y: yy, label: range(x.b) + ' ' + unitWord(D.stat) + '\n' + x.n + ' of ' + vals.length + ' games (' + Math.round((x.n / vals.length) * 100) + '%)' });
    });
    const vline = (v, c) => (isNum(v) && v >= start && v <= end ? '<line class="' + c + '" x1="' + xv(v).toFixed(1) + '" x2="' + xv(v).toFixed(1) + '" y1="' + f.T + '" y2="' + (f.H - f.B) + '"/>' : '');
    return svgOpen(f, label(D.stat) + ': how often each range happened', hoverAttr(hov)) + grid + h + vline(D.avg, 'sp-ch-avg') + vline(D.line, 'sp-ch-ref') + '</svg>';
  }

  // The stat against the playing time (NBA) or the volume behind it (NFL).
  const OPPORTUNITY = { passing_yards: 'attempts', completions: 'attempts', passing_tds: 'attempts', interceptions: 'attempts', receptions: 'targets', receiving_yards: 'targets', receiving_tds: 'targets', rushing_yards: 'carries', rushing_tds: 'carries' };
  const UNIT_ONE = { minutes: 'minute', attempts: 'pass attempt', targets: 'target', carries: 'carry', plate_appearances: 'plate appearance', batters_faced: 'batter faced' };
  const UNIT_MANY = { minutes: 'minutes', attempts: 'pass attempts', targets: 'targets', carries: 'carries', plate_appearances: 'plate appearances', batters_faced: 'batters faced' };
  // MLB: hitting stats run on plate appearances, pitching stats on batters
  // faced (as the model does); a yes/no stat such as a pitcher win has none.
  const MLB_PITCH_STATS = { pitcher_strikeouts: 1, pitching_outs: 1, hits_allowed: 1, earned_runs: 1, walks_allowed: 1, pitches_thrown: 1, home_runs_allowed: 1 };
  const MLB_NO_VOLUME = { plate_appearances: 1, batters_faced: 1, at_bats: 1, pitcher_wins: 1, quality_starts: 1, pitcher_fantasy: 1 };
  function opportunityStat(lg, stat) {
    if (hasMinutes(lg)) return stat === 'minutes' ? null : 'minutes';
    if (lg === 'mlb') return MLB_NO_VOLUME[stat] ? null : MLB_PITCH_STATS[stat] ? 'batters_faced' : 'plate_appearances';
    return OPPORTUNITY[stat] || null;
  }
  const perMinutes = (lg) => (lg === 'soccer' ? 90 : 36);
  function volumeSvg(D, lg) {
    const os = opportunityStat(lg, D.stat);
    const pts = D.items.map((it) => ({ it, x: gv(it.g, os) })).filter((p) => isNum(p.x));
    if (pts.length < 3) return '<p class="sp-muted">Too few games with ' + escape(label(os).toLowerCase()) + ' to draw this.</p>';
    const f = frame(), xs = pts.map((p) => p.x), ys = pts.map((p) => p.it.v);
    let xlo = Math.max(0, Math.min(...xs) * 0.9), xhi = Math.max(...xs) * 1.05;
    if (!(xhi > xlo)) xhi = xlo + 1;
    const [lo, hi] = tightRange(ys.concat([D.avg], isNum(D.line) ? [D.line] : []));
    const { y, grid } = yAxis(f, lo, hi);
    const iw = f.W - f.L - f.R;
    const x = (v) => f.L + ((v - xlo) / (xhi - xlo)) * iw;
    const sx = sum(xs), rate = sx > 0 ? sum(ys) / sx : null;
    const xt = axisTicks(xlo, xhi, f.narrow ? 4 : 6).map((t) => '<text class="sp-ch-axis" x="' + x(t).toFixed(1) + '" y="' + (f.H - f.B + 14) + '" text-anchor="middle">' + escape(fv(t)) + '</text>').join('');
    // The rate line, drawn only where it stays inside the plot.
    let fit = '';
    if (rate != null && rate > 0) {
      const a = Math.max(xlo, lo / rate), b = Math.min(xhi, hi / rate);
      if (b > a) fit = '<line class="sp-ch-fit" x1="' + x(a).toFixed(1) + '" y1="' + y(rate * a).toFixed(1) + '" x2="' + x(b).toFixed(1) + '" y2="' + y(rate * b).toFixed(1) + '"/>';
    }
    const dots = pts.map((p) => '<circle class="sp-dot ' + sideCls(p.it.v, D.ref) + '" cx="' + x(p.x).toFixed(1) + '" cy="' + y(p.it.v).toFixed(1) + '" r="4"/>').join('');
    const unit = UNIT_MANY[os];
    const hov = pts.map((p) => ({ x: x(p.x), y: y(p.it.v), label: p.it.when + '\n' + fv(p.x) + ' ' + unit + ' · ' + fv(p.it.v) + ' ' + unitWord(D.stat) }));
    const svg = svgOpen(f, label(D.stat) + ' against ' + label(os).toLowerCase(), ' data-ch-xy' + hoverAttr(hov)) + grid + refLines(f, y, D) + fit + dots + xt +
      '<text class="sp-ch-axis" x="' + (f.W - f.R) + '" y="' + (f.H - 4) + '" text-anchor="end">' + escape(label(os)) + ' →</text></svg>';
    const per = rate != null ? '<p class="sp-note">' + escape(rate < 10 ? rate.toFixed(2) : f1(rate)) + ' ' + escape(unitWord(D.stat)) + ' per ' + escape(UNIT_ONE[os]) +
      ' over these games (the dotted line). ' + escape(hasMinutes(lg) ? 'Playing time' : 'Volume') + ' averaged ' + escape(f1(avgOf(xs))) + ' ' + escape(unit) + '. The stat model works the same way: expected ' + escape(unit) + ' times a rate.</p>' : '';
    return svg + per;
  }

  // Hit rates: how often the player cleared each line, in the games shown.
  function hitsHtml(D) {
    const vals = D.vals, n = vals.length;
    const s = Math.max(1, Math.round(niceStep(Math.max(0.5, sdOf(vals) / 4), [1, 2, 5, 10])));
    const center = Math.round((D.ref ?? D.avg) / s) * s;
    let lines = [];
    for (let k = -7; k <= 7; k++) { const t = center + k * s - 0.5; if (t > 0) lines.push(t); }
    if (isNum(D.line) && !lines.includes(D.line)) lines.push(D.line);
    lines = [...new Set(lines)].sort((a, b) => a - b);
    // Keep one line where every game cleared and one where none did.
    const overAt = (t) => vals.filter((v) => v > t).length;
    while (lines.length > 3 && overAt(lines[1]) === n && lines[1] !== D.line && lines[0] !== D.line) lines.shift();
    while (lines.length > 3 && overAt(lines[lines.length - 2]) === 0 && lines[lines.length - 2] !== D.line && lines[lines.length - 1] !== D.line) lines.pop();
    const near = lines.reduce((best, t) => (Math.abs(t - D.avg) < Math.abs(best - D.avg) ? t : best), lines[0]);
    const rows = lines.map((t) => {
      const over = vals.filter((v) => v > t).length, under = vals.filter((v) => v < t).length, push = n - over - under;
      // A game on the line is a tie: named, and left out of the share.
      const of = n - push, po = of ? (over / of) * 100 : 0, pu = of ? (under / of) * 100 : 0;
      const tip = 'Over ' + fv(t) + ' ' + unitWord(D.stat) + (t === D.line ? ' (your line)' : '') + '\nOver in ' + over + ' of ' + of + ' games (' + Math.round(po) + '%)\nUnder in ' + under + ' (' + Math.round(pu) + '%)' + (push ? '\n' + tiesTip(push) : '');
      return '<li class="sp-hit' + (t === D.line ? ' is-line' : '') + '"' + tipAttr(tip, true) + '><span class="sp-hit-t">Over ' + escape(fv(t)) + (t === near ? ' <small>near avg</small>' : '') + '</span>' +
        '<span class="sp-hit-bar" role="img" aria-label="' + over + ' over, ' + under + ' under' + (push ? ', ' + push + ' on the line' : '') + '"><i class="is-over" style="width:' + po.toFixed(1) + '%"></i><i class="is-under" style="width:' + pu.toFixed(1) + '%"></i></span>' +
        '<span class="sp-hit-n"><b>' + over + '/' + of + '</b> ' + (of ? Math.round(po) + '%' : '—') + (push ? ' <small class="sp-ties">' + tiesN(push) + '</small>' : '') + '</span></li>';
    }).join('');
    return '<ul class="sp-hits">' + rows + '</ul><p class="sp-note">Share of these ' + n + ' games above each line (green) and below it (red); a game that landed exactly on a line is a tie and is left out of its share. What happened, not a forecast.</p>';
  }

  // Splits: the same games grouped by place, role, rest, opponent and season.
  // The split bars shared by Splits and Game script: one block per group,
  // one bar per row (the average of the games in it), the reference marked.
  function splitBlocksHtml(D, it, groups) {
    const built = groups.map(([name, defs, ranked]) => {
      const rows = defs.map(([lab, fn]) => { const v = it.filter(fn).map((x) => x.v); return { lab, n: v.length, avg: avgOf(v), over: D.ref == null ? 0 : v.filter((a) => a > D.ref).length, ties: isNum(D.line) ? v.filter((a) => a === D.line).length : 0 }; }).filter((x) => x.n);
      if (ranked) rows.sort((a, b) => b.avg - a.avg || b.n - a.n);
      return [name, rows];
    });
    const max = Math.max(D.ref || 0, ...built.flatMap((g) => g[1].map((x) => x.avg))) || 1;
    const refPct = isNum(D.ref) ? Math.max(0, Math.min(100, (D.ref / max) * 100)) : null;
    const word = isNum(D.line) ? 'over ' + fv(D.line) : 'above avg';
    const refName = isNum(D.line) ? 'line ' + fv(D.line) : 'average ' + f1(D.ref);
    const splitTip = (name, x) => x.lab + ' · ' + name + '\nAverage ' + f1(x.avg) + ' ' + unitWord(D.stat) + ' over ' + x.n + ' game' + (x.n === 1 ? '' : 's') +
      (isNum(D.ref) ? '\n' + signed1(x.avg - D.ref) + ' against the ' + refName + '\n' + x.over + ' of ' + (x.n - x.ties) + ' ' + word + (x.ties ? ', ' + tiesTip(x.ties) : '') : '');
    return built.filter((g) => g[1].length).map(([name, rows]) => '<div class="sp-split"><h6>' + escape(name) + '</h6><ul>' + rows.map((x) =>
      '<li' + tipAttr(splitTip(name, x), true) + '><span class="sp-split-name">' + escape(x.lab) + '</span><span class="sp-split-track"><i class="sp-split-bar ' + sideCls(x.avg, D.ref) + '" style="width:' + Math.max(1, (Math.max(0, x.avg) / max) * 100).toFixed(1) + '%"></i>' +
      (refPct != null ? '<i class="sp-split-ref" style="left:' + refPct.toFixed(1) + '%"></i>' : '') + '</span>' +
      '<span class="sp-split-val"><b>' + escape(f1(x.avg)) + '</b> <small>' + x.n + ' g · ' + x.over + ' ' + escape(word) + '</small>' + (x.ties ? ' <small class="sp-ties">' + tiesN(x.ties) + '</small>' : '') + '</span></li>').join('') + '</ul></div>').join('');
  }
  function splitsHtml(D, lg) {
    const it = D.items;
    const groups = [['Home or away', [['Home', (x) => x.home], ['Away', (x) => !x.home]]]];
    if (hasMinutes(lg) && it.some((x) => x.g.starter === true) && it.some((x) => x.g.starter === false)) groups.push(['Role', [['Started', (x) => x.g.starter === true], ['Off the bench', (x) => x.g.starter === false]]]);
    const r = (x) => x.g.rest_days;
    groups.push(['Rest before the game', lg === 'nba' || lg === 'mlb'
      ? [[lg === 'mlb' ? 'Played the day before' : 'Back-to-back', (x) => r(x) === 1], ['One day off', (x) => r(x) === 2], ['Two or more days off', (x) => r(x) >= 3]]
      : lg === 'soccer'
      ? [['Three days or less', (x) => r(x) != null && r(x) <= 3], ['Four to six days', (x) => r(x) >= 4 && r(x) <= 6], ['A week or more', (x) => r(x) >= 7]]
      : [['Short week (5 days or less)', (x) => r(x) != null && r(x) <= 5], ['Normal week (6–8 days)', (x) => r(x) >= 6 && r(x) <= 8], ['Extra rest (9+ days)', (x) => r(x) >= 9]]]);
    const opps = [...new Set(it.map((x) => x.opp))];
    groups.push(['Opponent', opps.map((o) => ['vs ' + String(o).toUpperCase(), (x) => x.opp === o]), true]);
    const seasons = [...new Set(it.map((x) => x.g.season))];
    if (seasons.length > 1) groups.push(['Season', seasons.sort().map((s) => [seasonLabel(lg, s), (x) => x.g.season === s && !isCupFinal(lg, x.g)])]);
    return splitBlocksHtml(D, it, groups) +
      '<p class="sp-note">Average in each group of the games shown; the thin mark is ' + (isNum(D.line) ? 'the line' : 'the average of all of them') + '. Small groups swing a lot.' +
      (lg === 'nba' ? ' Rest counts days since the team’s previous game; a back-to-back is the second of two days in a row.' + (seasons.length > 1 && it.some((x) => isCupFinal(lg, x.g)) ? ' The Season group leaves out the NBA Cup final.' : '') : ' Rest is days since the team’s previous game.') + '</p>';
  }

  // Game script: the same games grouped by how the team's game went (final
  // score, and the spread and total where the game file stores them).
  function scriptHtml(D, lg) {
    const it = D.items.filter((x) => isNum(x.g.team_score) && isNum(x.g.opp_score));
    if (it.length < 3) return '<p class="sp-muted">Too few games with a stored final score to split.</p>';
    const C = lg === 'nfl' ? 8 : lg === 'mlb' || lg === 'soccer' ? 1 : 5, B = lg === 'nfl' ? 14 : lg === 'mlb' ? 5 : lg === 'soccer' ? 3 : 15;
    const m = (x) => x.g.team_score - x.g.opp_score, pw = lg === 'mlb' ? 'runs' : lg === 'soccer' ? 'goals' : 'points';
    const ts = medianOf(it.map((x) => x.g.team_score)), tot = medianOf(it.map((x) => x.g.team_score + x.g.opp_score));
    const groups = [
      ['Result', [['Team won', (x) => m(x) > 0], ['Team lost', (x) => m(x) < 0]].concat(lg === 'soccer' ? [['Draw', (x) => m(x) === 0]] : [])],
      ['Final margin', [['Close (' + C + ' or fewer)', (x) => Math.abs(m(x)) <= C], ['In between', (x) => Math.abs(m(x)) > C && Math.abs(m(x)) < B], ['Won by ' + B + '+', (x) => m(x) >= B], ['Lost by ' + B + '+', (x) => m(x) <= -B]]],
      ['Team ' + pw, [['Team scored ' + fv(ts) + '+', (x) => x.g.team_score >= ts], ['Team scored under ' + fv(ts), (x) => x.g.team_score < ts]]],
      ['Game total', [['High-scoring (' + fv(tot) + '+)', (x) => x.g.team_score + x.g.opp_score >= tot], ['Low-scoring (under ' + fv(tot) + ')', (x) => x.g.team_score + x.g.opp_score < tot]]],
    ];
    const lined = it.filter((x) => isNum(x.g.line_margin) && isNum(x.g.line_total));
    if (lined.length >= 3) {
      const lt = medianOf(lined.map((x) => x.g.line_total));
      groups.push([lg === 'mlb' || lg === 'soccer' ? 'Favorite before the game' : 'Spread before the game', [['Team favored', (x) => isNum(x.g.line_margin) && x.g.line_margin > 0], ['Team underdog', (x) => isNum(x.g.line_margin) && x.g.line_margin < 0]]]);
      groups.push(['Expected total', [['Total ' + fv(lt) + '+', (x) => isNum(x.g.line_total) && x.g.line_total >= lt], ['Total under ' + fv(lt), (x) => isNum(x.g.line_total) && x.g.line_total < lt]]]);
    }
    return splitBlocksHtml(D, it, groups) +
      '<p class="sp-note">Average in each group of the ' + it.length + ' games shown with a final score; the thin mark is ' + (isNum(D.line) ? 'the line' : 'the average of all of them') + '. ' + (lg === 'nba' ? 'Blowouts often cut starters’ minutes. ' : lg === 'nfl' ? 'Blowouts often cut starters’ snaps; a trailing team throws more. ' : lg === 'soccer' ? 'A team that leads early often sits deeper and substitutes its forwards. ' : 'A lopsided game can bring an early pitching change and late substitutes. ') +
      (lined.length >= 3 ? (lg === 'nfl' ? 'The spread and total are the closing numbers from the schedule.' : 'The favorite and total are the stored pre-game numbers.') : lg === 'nba' ? 'NBA spreads are stored only since November 2026, so the favored / underdog split appears once enough games have one.' : '') + ' Small groups swing a lot.</p>';
  }

  // Two stats: each game as a dot, this stat up the side and a second stat
  // across, with how closely they moved together.
  const PAIR_DEFAULT = { points: 'assists', rebounds: 'points', assists: 'points', threes: 'points', steals: 'points', blocks: 'rebounds', minutes: 'points',
    passing_yards: 'rushing_yards', completions: 'passing_yards', rushing_yards: 'receiving_yards', receptions: 'receiving_yards', receiving_yards: 'receptions', carries: 'rushing_yards', targets: 'receptions' };
  function pairStat(P, C, stat) {
    const list = chartStats(P).filter((s) => s !== stat);
    if (C.stat2 && list.indexOf(C.stat2) >= 0) return C.stat2;
    const d = PAIR_DEFAULT[stat];
    return d && list.indexOf(d) >= 0 ? d : list[0] || null;
  }
  function pearson(xs, ys) {
    const mx = avgOf(xs), my = avgOf(ys);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < xs.length; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
    return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
  }
  function pairHtml(D, lg) {
    const L = league(lg), P = L.player, s2 = pairStat(P, L.chart, D.stat);
    if (!s2) return '<p class="sp-muted">No second stat to compare.</p>';
    const sel = '<div class="sp-ch-controls">' + statSelectHtml('data-sp-chart-stat2', 'Against', chartStats(P).filter((s) => s !== D.stat), s2) + '</div>';
    const pts = D.items.map((it) => ({ it, x: gv(it.g, s2) })).filter((p) => isNum(p.x));
    if (pts.length < 4) return sel + '<p class="sp-muted">Too few games with both stats.</p>';
    const f = frame(), xs = pts.map((p) => p.x), ys = pts.map((p) => p.it.v);
    const [xlo, xhi] = tightRange(xs), [lo, hi] = tightRange(ys.concat([D.avg], isNum(D.line) ? [D.line] : []));
    const { y, grid } = yAxis(f, lo, hi);
    const iw = f.W - f.L - f.R, x = (v) => f.L + ((v - xlo) / (xhi - xlo || 1)) * iw;
    const ax = avgOf(xs);
    const xt = axisTicks(xlo, xhi, f.narrow ? 4 : 6).map((t) => '<text class="sp-ch-axis" x="' + x(t).toFixed(1) + '" y="' + (f.H - f.B + 14) + '" text-anchor="middle">' + escape(fv(t)) + '</text>').join('');
    const vline = '<line class="sp-ch-avg" x1="' + x(ax).toFixed(1) + '" x2="' + x(ax).toFixed(1) + '" y1="' + f.T + '" y2="' + (f.H - f.B) + '"/>';
    const dots = pts.map((p) => '<circle class="sp-dot ' + sideCls(p.it.v, D.ref) + '" cx="' + x(p.x).toFixed(1) + '" cy="' + y(p.it.v).toFixed(1) + '" r="4"/>').join('');
    const hov = pts.map((p) => ({ x: x(p.x), y: y(p.it.v), label: p.it.when + '\n' + fv(p.it.v) + ' ' + unitWord(D.stat) + ' · ' + fv(p.x) + ' ' + unitWord(s2) }));
    const svg = svgOpen(f, label(D.stat) + ' against ' + label(s2).toLowerCase(), ' data-ch-xy' + hoverAttr(hov)) + grid + refLines(f, y, D) + vline + dots + xt +
      '<text class="sp-ch-axis" x="' + (f.W - f.R) + '" y="' + (f.H - 4) + '" text-anchor="end">' + escape(label(s2)) + ' →</text></svg>';
    const r = pearson(xs, ys), n = pts.length;
    const upY = ys.filter((v) => v > D.ref).length, upX = xs.filter((v) => v > ax).length, both = pts.filter((p) => p.it.v > D.ref && p.x > ax).length;
    const word = r == null ? 'no read' : Math.abs(r) < 0.15 ? 'little link: one says almost nothing about the other' : r > 0 ? (r >= 0.5 ? 'a strong link: high games came together' : 'some link: they tended to rise together') : (r <= -0.5 ? 'a strong opposite link: when one ran high the other ran low' : 'some opposite link: one tended to rise when the other fell');
    return sel + legendHtml(D, '<span><i class="sp-key-line sp-key-avg"></i>' + escape(label(s2)) + ' average ' + escape(f1(ax)) + '</span>') + svg +
      '<p class="sp-note">Correlation <b>' + (r == null ? '—' : escape(r.toFixed(2))) + '</b> over ' + n + ' games, ' + escape(word) + '. ' +
      escape(label(D.stat)) + ' ' + (isNum(D.line) ? 'over ' + escape(fv(D.line)) : 'above average') + ' and ' + escape(label(s2).toLowerCase()) + ' above average together in <b>' + both + '</b> of ' + n + '; unrelated stats would do that about ' + escape(f1((upY * upX) / n)) + ' times. ' +
      'Useful for combos and two picks on one player; the Pick Builder prices same-player pairs only with links it has measured.</p>';
  }

  // Rate: the stat per 36 minutes (NBA) or per target, carry or pass attempt
  // (NFL), game by game, to tell a bigger role from better play.
  function rateHtml(D, lg) {
    const os = opportunityStat(lg, D.stat);
    if (!os) return '<p class="sp-muted">No volume stat for ' + escape(label(D.stat).toLowerCase()) + '.</p>';
    const per = hasMinutes(lg) ? perMinutes(lg) : 1;
    const raw = D.items.map((it) => { const o = gv(it.g, os); return isNum(o) && o > 0 ? { it, o } : null; }).filter(Boolean);
    if (raw.length < 3) return '<p class="sp-muted">Too few games with ' + escape(label(os).toLowerCase()) + ' to draw this.</p>';
    const unit = hasMinutes(lg) ? 'per ' + perMinutes(lg) + ' min' : 'per ' + UNIT_ONE[os];
    const items = raw.map((p, i) => {
      const w = raw.slice(Math.max(0, i - 4), i + 1);
      return { g: p.it.g, v: Math.round((p.it.v / p.o) * per * 100) / 100, home: p.it.home, opp: p.it.opp, date: p.it.date, when: p.it.when + ' · ' + fv(p.it.v) + ' in ' + fv(p.o) + ' ' + UNIT_MANY[os], roll: (sum(w.map((q) => q.it.v)) / sum(w.map((q) => q.o))) * per };
    });
    const vals = items.map((x) => x.v), overall = (sum(raw.map((p) => p.it.v)) / sum(raw.map((p) => p.o))) * per;
    // A rate is not comparable with a full-game PrizePicks line, so the rate
    // chart's readout leaves the recorded line out (noPropLine).
    const R = { stat: D.stat, unitText: unitWord(D.stat) + ' ' + unit, items, vals, avg: overall, line: null, ref: overall, noPropLine: true };
    const l5 = raw.slice(-5), rate5 = (sum(l5.map((p) => p.it.v)) / sum(l5.map((p) => p.o))) * per;
    const vol = avgOf(raw.map((p) => p.o)), vol5 = avgOf(l5.map((p) => p.o));
    return legendHtml(R, '<span><i class="sp-key-line sp-key-roll"></i>5-game rate</span>') + trendSvg(R) +
      '<p class="sp-note">' + escape(fv(Math.round(overall * 100) / 100)) + ' ' + escape(unitWord(D.stat)) + ' ' + escape(unit) + ' over these ' + raw.length + ' games; last 5: ' + escape(fv(Math.round(rate5 * 100) / 100)) + '. ' +
      escape(label(os)) + ' averaged ' + escape(f1(vol)) + ', last 5: ' + escape(f1(vol5)) + '. A higher stat with the same rate means a bigger role; a higher rate with the same ' + escape(UNIT_MANY[os]) + ' means more done with it.</p>';
  }

  function factsHtml(D) {
    const v = D.vals, n = v.length;
    const ref = isNum(D.line) ? D.line : D.avg;
    const over = v.filter((x) => x > ref).length;
    const ties = isNum(D.line) ? v.filter((x) => x === D.line).length : 0, of = n - ties;
    const recent = D.items.slice(-5).map((x) => x.v);
    const facts = [
      ['Games', n + (D.missed ? ' <small>+' + D.missed + ' missed</small>' : '')],
      ['Average', escape(f1(D.avg))], ['Median', escape(fv(medianOf(v)))],
      ['Low – high', escape(fv(Math.min(...v))) + '–' + escape(fv(Math.max(...v)))], ['Std dev', escape(f1(sdOf(v)))],
      [isNum(D.line) ? 'Over ' + escape(fv(D.line)) : 'Above avg', over + ' of ' + of + ' <small>' + (of ? Math.round((over / of) * 100) + '%' : '—') + (ties ? ' · ' + tiesN(ties) : '') + '</small>'],
    ];
    // The current run of games over (or under) the reference, newest back,
    // and the longest run over it in the games shown.
    let run = 0, dir = 0, best = 0, cur = 0;
    for (let i = n - 1; i >= 0; i--) { const d = v[i] > ref ? 1 : v[i] < ref ? -1 : 0; if (!d || (dir && d !== dir)) break; dir = d; run++; }
    v.forEach((x) => { cur = x > ref ? cur + 1 : 0; best = Math.max(best, cur); });
    facts.push(['Streak', run ? run + ' ' + (dir > 0 ? 'over' : 'under') + ' <small>longest over ' + best + '</small>' : '— <small>longest over ' + best + '</small>']);
    if (n > 5) { const r5 = avgOf(recent), d = r5 - D.avg; facts.push(['Last 5', escape(f1(r5)) + ' <small class="' + (d > 0 ? 'sp-pos' : d < 0 ? 'sp-neg' : '') + '">' + (d > 0 ? '+' : d < 0 ? '−' : '±') + escape(f1(Math.abs(d))) + '</small>']); }
    return '<dl class="sp-facts">' + facts.map((x) => '<div><dt>' + x[0] + '</dt><dd>' + x[1] + '</dd></div>').join('') + '</dl>';
  }

  const WINDOWS = [[5, 'Last 5'], [10, 'Last 10'], [20, 'Last 20'], ['season', 'Season'], ['all', 'All']];
  const KINDS = [['bars', 'Bars'], ['trend', 'Trend'], ['hits', 'Hit rates'], ['spread', 'Spread'], ['volume', 'Volume'], ['rate', 'Rate'], ['splits', 'Splits'], ['script', 'Game script'], ['pair', 'Two stats']];
  const NEEDS_VOLUME = { volume: 1, rate: 1 };
  function chartStats(P) {
    return P.stats.concat(P.context_stats).filter((st) => P.games.some((g) => g.played && isNum(gv(g, st))));
  }
  function chartStat(P, C, lg) {
    const list = chartStats(P);
    if (C.stat && list.indexOf(C.stat) >= 0) return C.stat;
    const pos = String(P.player.position || '').toUpperCase();
    const pref = lg === 'nfl' ? (pos === 'QB' ? 'passing_yards' : pos === 'RB' ? 'rushing_yards' : 'receptions')
      : lg === 'mlb' ? (MLB_PITCHER_POS[pos] ? 'pitcher_strikeouts' : 'hits') : lg === 'soccer' ? (pos === 'G' ? 'saves' : 'shots') : 'points';
    return list.indexOf(pref) >= 0 ? pref : list[0] || null;
  }
  function chartData(P, lg) {
    const C = league(lg).chart, stat = chartStat(P, C, lg);
    if (!stat) return null;
    const all = P.games;
    const played = all.filter((g) => g.played && isNum(gv(g, stat)));
    const latest = all.length ? all[0].season : null;
    const list = C.n === 'season' ? played.filter((g) => g.season === latest && !isCupFinal(lg, g)) : C.n === 'all' ? played : played.slice(0, C.n);
    const items = list.map((g) => {
      const i = played.indexOf(g), w = played.slice(i, i + 5).map((x) => gv(x, stat));
      return { g, v: gv(g, stat), home: g.home, opp: g.opponent, date: g.date, when: fmtDay(g.date) + ' ' + String(g.date).slice(0, 4) + ' · ' + (g.home ? 'vs ' : '@ ') + String(g.opponent).toUpperCase(), roll: avgOf(w) };
    }).reverse();
    const vals = items.map((x) => x.v), avg = avgOf(vals);
    const raw = String(C.line == null ? '' : C.line).trim(), num = Number(raw);
    const line = raw !== '' && Number.isFinite(num) && num >= 0 ? num : null;
    const oldest = list.length ? list[list.length - 1].date : null;
    return { stat, items, vals, avg, line, ref: line != null ? line : avg, missed: oldest ? all.filter((g) => !g.played && g.date >= oldest).length : 0, available: played.length };
  }
  function chartBodyHtml(lg) {
    const L = league(lg), P = L.player, D = chartData(P, lg);
    if (!D) return '';
    if (!D.items.length) return '<p class="sp-muted">No games with ' + escape(label(D.stat).toLowerCase()) + ' in this window.</p>';
    const kind = NEEDS_VOLUME[L.chart.kind] && !opportunityStat(lg, D.stat) ? 'bars' : L.chart.kind;
    const short = typeof L.chart.n === 'number' && D.items.length < L.chart.n ? '<p class="sp-note">Only ' + D.items.length + ' stored game' + (D.items.length === 1 ? '' : 's') + ' with this stat.</p>'
      : L.chart.n === 'season' && P.games.some((g) => g.played && g.season === P.games[0].season && isCupFinal(lg, g)) ? '<p class="sp-note">The season leaves out the NBA Cup final, as the NBA’s season totals do.</p>' : '';
    let body;
    if (kind === 'trend') body = legendHtml(D, '<span><i class="sp-key-line sp-key-roll"></i>5-game average</span>') + trendSvg(D);
    else if (kind === 'hits') body = hitsHtml(D);
    else if (kind === 'spread') body = legendHtml(D, '<span>Bar height: games</span>') + spreadSvg(D);
    else if (kind === 'volume') body = legendHtml(D, '<span><i class="sp-key-line sp-key-fit"></i>Rate</span>') + volumeSvg(D, lg);
    else if (kind === 'splits') body = splitsHtml(D, lg);
    else if (kind === 'script') body = scriptHtml(D, lg);
    else if (kind === 'pair') body = pairHtml(D, lg);
    else if (kind === 'rate') body = rateHtml(D, lg);
    else body = legendHtml(D) + barsSvg(D);
    return '<div class="sp-ch-wrap">' + body + '</div>' + factsHtml(D) + short;
  }
  function seg(attr, list, current, aria, disabled, tabLabel) {
    return '<div class="sp-seg" role="group" aria-label="' + escape(aria) + '">' + list.map(([v, t]) => {
      const off = disabled && disabled(v);
      return '<button type="button" ' + attr + '="' + escape(v) + '" aria-pressed="' + (String(v) === String(current) ? 'true' : 'false') + '"' + (off ? ' disabled title="' + escape(off) + '"' : '') +
        (tabLabel ? ' aria-label="' + escape(t) + '">' + tabLabel(t) : '>' + escape(t)) + '</button>';
    }).join('') + '</div>';
  }
  function chartHtml(lg) {
    const L = league(lg), P = L.player, C = L.chart;
    const stats = chartStats(P);
    if (!stats.length) return '';
    const stat = chartStat(P, C, lg), os = opportunityStat(lg, stat);
    const kinds = KINDS.map(([k, t]) => [k, k === 'volume' ? (hasMinutes(lg) ? 'Vs minutes' : os ? 'Vs ' + label(os).toLowerCase() : 'Vs volume') : k === 'rate' ? (hasMinutes(lg) ? 'Per ' + perMinutes(lg) + ' min' : os ? 'Per ' + UNIT_ONE[os] : 'Rate') : t]);
    return '<div class="sp-ch-controls">' + statSelectHtml('data-sp-chart-stat', 'Stat', stats, stat) +
      '<label class="sp-field sp-line-field"><span>Compare to a line</span><input type="number" min="0" max="1000" step="0.5" inputmode="decimal" placeholder="Average" data-sp-chart-line value="' + escape(C.line) + '"></label></div>' +
      seg('data-sp-chart-n', WINDOWS, C.n, 'Games shown') +
      seg('data-sp-chart-kind', kinds, NEEDS_VOLUME[C.kind] && !os ? 'bars' : C.kind, 'Chart', (k) => (NEEDS_VOLUME[k] && !os ? 'No volume stat for ' + label(stat).toLowerCase() : '')) +
      '<div data-sp-part="chart-body">' + chartBodyHtml(lg) + '</div>';
  }

  // The pregame PrizePicks line the archive kept for this game (since
  // 2026-11-11). Games the page did not look up carry no prop_lines and get
  // no note; looked-up games with no line say so.
  function historicalLine(game, stat, value) {
    if (!game || !game.prop_lines) return '';
    const line = game.prop_lines[stat];
    if (!isNum(line)) return 'No pregame PrizePicks line recorded';
    return 'Last recorded PrizePicks line ' + fv(line) + ' · ' +
      (value === line ? 'on the line' : fv(Math.abs(value - line)) + (value > line ? ' over' : ' under'));
  }

  // A small ten-game bar chart for a table row, coloured against the row's
  // own average of those games.
  function sparkSvg(vals, what, stat, games) {
    const points = (vals || []).map((value, i) => ({ value, game: games[i] })).filter((p) => isNum(p.value)).reverse();
    if (!points.length) return '<span class="sp-muted">—</span>';
    const v = points.map((p) => p.value), a = avgOf(v), W = 144, H = 44, slot = W / 10;
    const lo = Math.min(0, ...v), hi = Math.max(...v, a, 1);
    const y = (x) => 2 + ((hi - x) / (hi - lo)) * (H - 4);
    const hov = [], said = [];
    const bars = points.map(({ value, game }, i) => {
      const cx = W - (points.length - i - 0.5) * slot, top = Math.min(y(value), y(0));
      const when = game ? fmtDay(game.date) + ' ' + String(game.date).slice(0, 4) + ' · ' +
        (game.home ? 'vs ' : '@ ') + String(game.opponent).toUpperCase() : 'Game ' + (i + 1);
      const hist = historicalLine(game, stat, value);
      const tip = when + '\n' + what + ' · ' + fv(value) + (hist ? '\n' + hist : '') + '\nChart average ' + f1(a);
      hov.push({ x: cx, y: top, label: tip });
      said.push(when + ': ' + fv(value) + (hist ? ' (' + hist + ')' : ''));
      return '<rect class="sp-bar ' + sideCls(value, a) + '" x="' + (cx - slot / 2 + 1.5).toFixed(1) + '" y="' + top.toFixed(1) +
        '" width="' + (slot - 3).toFixed(1) + '" height="' + Math.max(1.5, Math.abs(y(value) - y(0))).toFixed(1) + '"/>';
    }).join('');
    return '<svg class="sp-spark" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' +
      escape(what + ', oldest to newest: ' + said.join('; ') + '. Average ' + f1(a)) + '"' + hoverAttr(hov) + '>' + bars +
      '<line class="sp-ch-avg" x1="0" x2="' + W + '" y1="' + y(a).toFixed(1) + '" y2="' + y(a).toFixed(1) + '"/></svg>';
  }

  // ---- Player and team stats views ------------------------------------------
  const VIEWS_LIST = [['games', 'Games'], ['lines', 'Props board'], ['best-bets', 'Best bets'], ['players', 'Player stats'], ['teams', 'Team stats'], ['futures', 'Futures'], ['record', 'Prop track record'], ['sources', 'Data sources']];
  function viewTab(lg, key) {
    return lg === 'nba' && key === 'best-bets' ? [key, 'Rankings'] : VIEWS_LIST.find(([id]) => id === key);
  }
  function savedViewOrder(lg) {
    const keys = VIEWS_LIST.map(([key]) => key);
    try {
      const saved = JSON.parse(host.localStorage.getItem('stonks-sports-tabs-' + lg));
      if (Array.isArray(saved)) return [...new Set(saved.filter((key) => keys.includes(key)).concat(keys))];
    } catch (_) {}
    return keys;
  }

  function leagueNav(lg, editing = !!part('sports-' + lg, 'league-nav')?.querySelector('details.sp-nav-edit')?.open, said = '') {
    const L = league(lg);
    const tabs = L.viewOrder.map((key) => viewTab(lg, key));
    const move = (key, title, step, disabled) => '<button type="button" class="sp-btn" data-sp-move-tab="' + key +
      '" data-step="' + step + '" aria-label="Move ' + title + (step < 0 ? ' earlier' : ' later') + '"' +
      (disabled ? ' disabled' : '') + '>' + (step < 0 ? '↑' : '↓') + '</button>';
    return seg('data-sp-view', tabs, L.view, 'View', null, lg === 'nba' && nbaView?.tabLabel) + '<details class="sp-nav-edit"' + (editing ? ' open' : '') +
      '><summary' + (lg === 'nba' && nbaView ? ' title="Choose or arrange views"' : '') + '>Arrange tabs</summary><ol>' + tabs.map(([key, title], i) =>
        '<li>' + (lg === 'nba' && nbaView ? '<button type="button" class="nb-short" data-nb-view="' + key + '">' + title + '</button><span class="nb-long">' + title + '</span>' : '<span>' + title + '</span>') + move(key, title, -1, i === 0) + move(key, title, 1, i === tabs.length - 1) + '</li>'
      ).join('') + '</ol><p class="sr-only" aria-live="polite">' + escape(said) + '</p></details>';
  }

  function sortTh(attr, key, text, cur, dir, title, cls) {
    const on = cur === key;
    return '<th class="' + (cls || 'sp-n') + '" aria-sort="' + (on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none') + '"><button type="button" class="sp-th' + (on ? ' is-on' : '') + '" ' + attr + '="' + escape(key) + '"' + (title ? ' title="' + escape(title) + '"' : '') + '>' + escape(text) + '<i aria-hidden="true">' + (on ? (dir === 'asc' ? '▲' : '▼') : '') + '</i></button></th>';
  }
  function sortList(list, get, dir) {
    return list.map((x, i) => ({ x, i, v: get(x) })).sort((a, b) => {
      const ma = a.v == null || a.v === '' || (typeof a.v === 'number' && !Number.isFinite(a.v)), mb = b.v == null || b.v === '' || (typeof b.v === 'number' && !Number.isFinite(b.v));
      if (ma || mb) return ma && mb ? a.i - b.i : ma ? 1 : -1;
      const c = typeof a.v === 'string' ? a.v.localeCompare(b.v) : a.v - b.v;
      return (dir === 'asc' ? c : -c) || a.i - b.i;
    }).map((o) => o.x);
  }
  function selectHtml(attr, labelText, opts, current) {
    return '<label class="sp-field"><span>' + escape(labelText) + '</span><select ' + attr + '>' + opts.map(([v, t]) => '<option value="' + escape(v) + '"' + (String(v) === String(current) ? ' selected' : '') + '>' + escape(t) + '</option>').join('') + '</select></label>';
  }
  // A stat picker grouped as Main / Combos / More. `lead` adds plain options
  // before the groups (the game panel's "each player's main stat").
  function statSelectHtml(attr, labelText, stats, current, lead) {
    const opt = (v, t) => '<option value="' + escape(v) + '"' + (String(v) === String(current) ? ' selected' : '') + '>' + escape(t) + '</option>';
    const groups = STAT_SETS.map(([g, name]) => {
      const list = stats.filter((st) => statGroup(st) === g);
      return list.length ? '<optgroup label="' + escape(name) + '">' + list.map((st) => opt(st, label(st))).join('') + '</optgroup>' : '';
    }).join('');
    return '<label class="sp-field"><span>' + escape(labelText) + '</span><select ' + attr + '>' + (lead || []).map(([v, t]) => opt(v, t)).join('') + groups + '</select></label>';
  }
  const MIN_GAMES = [1, 2, 3, 5, 10, 20, 40];
  function defaultMinGames(lg, players) {
    const top = Math.max(0, ...players.map((p) => p.games));
    const want = lg === 'nfl' ? (top >= 8 ? 4 : top >= 4 ? 2 : 1) : (top >= 20 ? 10 : top >= 8 ? 5 : top >= 3 ? 2 : 1);
    return want;
  }
  const GROUP_NAMES = { G: 'Guards', F: 'Forwards', C: 'Centers', QB: 'Quarterbacks', RB: 'Running backs', WR: 'Wide receivers', TE: 'Tight ends' };
  const SOCCER_GROUP_NAMES = { G: 'Goalkeepers', D: 'Defenders', M: 'Midfielders', F: 'Forwards' };
  function groupName(lg, g) { return (lg === 'soccer' ? SOCCER_GROUP_NAMES[g] : GROUP_NAMES[g]) || g; }

  function leadersView(lg) {
    const Q = league(lg).leaders, D = Q.data;
    if (Q.err) return errorBox(Q.err, 'leaders');
    if (!D) return '<p class="sp-loading">Loading player stats…</p>';
    if (Q.min == null) Q.min = defaultMinGames(lg, D.players);
    if (!Q.sort) Q.sort = D.stats.filter((st) => st !== 'minutes')[0];
    const controls = '<div class="sp-ctl"><label class="sp-field sp-field-q"><span>Find</span><input type="search" data-sp-lead-q autocomplete="off" spellcheck="false" placeholder="Player or team" value="' + escape(Q.q || '') + '"></label>' +
      (D.seasons.length > 1 ? selectHtml('data-sp-lead-season', 'Season', D.seasons.map((y) => [y, seasonLabel(lg, y)]), D.season) : '') +
      compSelectHtml(lg, 'data-sp-lead-comp', Q.comp, true) +
      selectHtml('data-sp-lead-team', 'Team', [['', 'All teams']].concat(D.teams.map((t) => [t, String(t).toUpperCase()])), Q.team) +
      selectHtml('data-sp-lead-group', 'Position', [['', 'All positions']].concat(D.groups.map((g) => [g, groupName(lg, g)])), Q.group) +
      selectHtml('data-sp-lead-min', 'Played at least', MIN_GAMES.map((m) => [m, m + ' game' + (m === 1 ? '' : 's')]), Q.min) +
      statSelectHtml('data-sp-lead-sort', 'Rank by', D.stats, D.stats.indexOf(Q.sort) >= 0 ? Q.sort : D.stats[0]) +
      '</div>' + seg('data-sp-lead-window', [['season', 'Whole season'], ['last50', 'Last 50'], ['last20', 'Last 20'], ['last10', 'Last 10'], ['last5', 'Last 5']], D.window, 'Games counted') +
      seg('data-sp-lead-mode', [['table', 'Table'], ['chart', 'Chart']], Q.mode, 'Show as') +
      (Q.mode === 'table' ? seg('data-sp-lead-set', SET_CHOICES, Q.set, 'Stat columns') : '');
    return '<h3>Player stats <span class="sp-muted">' + escape(seasonLabel(lg, D.season)) + '</span></h3>' + controls + '<div data-sp-part="lead-body">' + leadersBody(lg) + '</div>';
  }
  // The Player stats search (2026-12-13): every word must appear in the
  // player's name, team code or position, accents ignored. The # column keeps
  // each player's rank in the full table.
  function leadMatch(p, q) {
    const toks = tokens(q);
    if (!toks.length) return true;
    const hay = fold([p.name, p.team, p.position, p.group].join(' '));
    return toks.every((t) => hay.indexOf(t) >= 0);
  }
  function leadersBody(lg) {
    const Q = league(lg).leaders, D = Q.data;
    if (!D) return '';
    const rows = D.players.filter((p) => (!Q.team || p.team === Q.team) && (!Q.group || p.group === Q.group) && p.games >= Q.min);
    if (!rows.length) return emptyBox('No players match.', escape(D.players.length ? 'Lower the games played or clear a filter.' : 'No games are stored for this season yet.'));
    const per = D.window === 'season' ? 'per game this season' : 'per game over each player’s last ' + String(D.window).replace('last', '') + ' games this season';
    if (Q.mode === 'chart') {
      const st = Q.sort, ranked = sortList(rows, (p) => p.values[st], 'desc').filter((p) => isNum(p.values[st])).map((p, i) => [p, i + 1]);
      const list = ranked.filter(([p]) => leadMatch(p, Q.q)).slice(0, 20).map(([p]) => p), rankOf = new Map(ranked.map(([p, n]) => [p, n]));
      if (!list.length) return Q.q && ranked.length ? emptyBox('No players match “' + escape(Q.q) + '”.', 'Check the spelling or clear a filter.') : emptyBox('No ' + label(st).toLowerCase() + ' stored for these players.');
      const vals = rows.map((p) => p.values[st]).filter(isNum), a = avgOf(vals), max = Math.max(...list.map((p) => p.values[st]), a, 0) || 1;
      return '<p class="sp-ch-legend"><span><i class="sp-swatch is-over"></i>Above the average of all ' + vals.length + ' players shown</span><span><i class="sp-swatch is-under"></i>Below</span><span><i class="sp-key-line sp-key-avg"></i>Average ' + escape(f1(a)) + '</span></p>' +
        '<ol class="sp-hbars">' + list.map((p) => '<li' + tipAttr(p.name + ' · ' + String(p.team || '').toUpperCase() + (p.position ? ' · ' + p.position : '') + '\n' + label(st) + ' ' + f1(p.values[st]) + ' ' + per +
          '\n' + signed1(p.values[st] - a) + ' against the average of ' + vals.length + ' players (' + f1(a) + ')\n#' + rankOf.get(p) + ' of ' + ranked.length + ' · ' + p.games + ' game' + (p.games === 1 ? '' : 's') + ' played' + (p.missed ? ', ' + p.missed + ' missed' : '')) + '><span class="sp-hb-rank">' + rankOf.get(p) + '</span><span class="sp-hb-name">' + playerLink(lg, p) + ' <small>' + team(p.team) + ' · ' + escape(p.position || '') + '</small></span>' +
          '<span class="sp-hb-track"><i class="sp-hb-bar ' + sideCls(p.values[st], a) + '" style="width:' + ((Math.max(0, p.values[st]) / max) * 100).toFixed(1) + '%"></i><i class="sp-split-ref" style="left:' + Math.max(0, Math.min(100, (a / max) * 100)).toFixed(1) + '%"></i></span>' +
          '<span class="sp-hb-val">' + escape(f1(p.values[st])) + '</span></li>').join('') + '</ol>' +
        '<p class="sp-note">' + (Q.q ? 'Players matching “' + escape(Q.q) + '”, numbered by their rank' : 'Top 20') + ' by ' + escape(label(st).toLowerCase()) + ', ' + escape(per) + '. Select a name for charts and the game log.</p>';
    }
    const sorted = Q.sort === 'name' || Q.sort === 'team' ? sortList(rows, (p) => (Q.sort === 'name' ? p.name : p.team), Q.dir) : Q.sort === 'games' ? sortList(rows, (p) => p.games, Q.dir) : sortList(rows, (p) => p.values[Q.sort], Q.dir);
    const ranked = sorted.map((p, i) => [p, i + 1]).filter(([p]) => leadMatch(p, Q.q));
    if (!ranked.length) return emptyBox('No players match “' + escape(Q.q) + '”.', 'Check the spelling, or clear the team, position or games filter.');
    const shown = Q.all ? ranked : ranked.slice(0, 50);
    const th = (k, t, title, cls) => sortTh('data-sp-lsort', k, t, Q.sort, Q.dir, title, cls);
    const cols = D.stats.filter((st) => st === 'minutes').concat(D.stats.filter((st) => st !== 'minutes')).filter((st) => inSet(st, Q.set) || st === Q.sort);
    return '<div class="sp-table-wrap"><table class="sp-table sp-lead" data-nosort><thead><tr><th class="sp-n">#</th>' + th('name', 'Player', null, 'sp-l') + th('team', 'Team', null, 'sp-l') + '<th>Pos</th>' + th('games', 'GP', 'Games played this season') +
      cols.map((st) => th(st, SHORT[st] || st, label(st))).join('') + '</tr></thead><tbody>' +
      shown.map(([p, n]) => '<tr><td class="sp-n sp-muted">' + n + '</td><td>' + playerLink(lg, p) + '</td><td>' + team(p.team) + '</td><td>' + escape(p.position || '') + '</td>' +
        '<td class="sp-n">' + p.games + (p.missed ? ' <small class="sp-muted" title="Games missed">+' + p.missed + '</small>' : '') + '</td>' + cols.map((st) => '<td class="sp-n' + (st === Q.sort ? ' is-sorted' : '') + '">' + escape(f1(p.values[st])) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>' +
      (ranked.length > shown.length ? '<button type="button" class="sp-btn sp-more" data-sp-lead-all>Show all ' + ranked.length + ' players</button>' : '') +
      '<p class="sp-note">Averages ' + escape(per) + '; missed games are left out (+N). Select a column to sort, a name for charts and the game log.</p>';
  }

  // Soccer: one competition at a time, or every stored one. Team stats list
  // clubs by their domestic league, so the Champions League is offered only
  // for player stats.
  function compSelectHtml(lg, attr, value, cups) {
    if (lg !== 'soccer' || !COMPETITIONS.length) return '';
    const list = COMPETITIONS.filter((c) => cups || c.id !== 'uefa.champions');
    return selectHtml(attr, 'Competition', [['', 'All competitions']].concat(list.map((c) => [c.id, c.label])), value || '');
  }
  function teamsView(lg) {
    const Q = league(lg).teams, D = Q.data;
    if (Q.err) return errorBox(Q.err, 'teams');
    if (!D) return '<p class="sp-loading">Loading team stats…</p>';
    if (!Q.stat || D.stats.indexOf(Q.stat) < 0) Q.stat = D.stats[0];
    const sides = [['for', 'Scored by the team'], ['against', 'Allowed to opponents']].concat(D.groups.map((g) => ['to:' + g, 'Allowed to ' + groupName(lg, g).toLowerCase()]));
    const controls = '<div class="sp-ctl">' +
      (D.seasons.length > 1 ? selectHtml('data-sp-team-season', 'Season', D.seasons.map((y) => [y, seasonLabel(lg, y)]), D.season) : '') +
      compSelectHtml(lg, 'data-sp-team-comp', Q.comp, false) +
      statSelectHtml('data-sp-team-stat', 'Stat', D.stats, Q.stat) +
      (Q.mode === 'chart' ? selectHtml('data-sp-team-side', 'Show', sides, Q.side) : '') +
      '</div>' + seg('data-sp-team-mode', [['table', 'Table'], ['chart', 'Chart']], Q.mode, 'Show as');
    return '<h3>Team stats <span class="sp-muted">' + escape(seasonLabel(lg, D.season)) + '</span></h3>' + controls + '<div data-sp-part="team-body">' + teamsBody(lg) + '</div>';
  }
  function teamValue(t, key, st) {
    if (key === 'team') return t.team;
    if (key === 'diff') return t.points_for != null && t.points_against != null ? t.points_for - t.points_against : null;
    if (key === 'for') return t.for[st];
    if (key === 'against') return t.against[st];
    if (key.indexOf('to:') === 0) return (t.against_by[key.slice(3)] || {})[st];
    return t[key];
  }
  function teamsBody(lg) {
    const Q = league(lg).teams, D = Q.data;
    if (!D) return '';
    if (!D.teams.length) return emptyBox('No team games stored for this season yet.');
    const st = Q.stat, s = SHORT[st] || st;
    if (Q.mode === 'chart') {
      const side = Q.side, list = sortList(D.teams, (t) => teamValue(t, side, st), 'desc').filter((t) => isNum(teamValue(t, side, st)));
      if (!list.length) return emptyBox('No ' + label(st).toLowerCase() + ' stored for this season.');
      const vals = list.map((t) => teamValue(t, side, st)), a = avgOf(vals), max = Math.max(...vals, a, 0) || 1;
      const what = side === 'for' ? 'scored per game' : side === 'against' ? 'allowed per game' : 'allowed to ' + groupName(lg, side.slice(3)).toLowerCase() + ' per game';
      return '<p class="sp-ch-legend"><span><i class="sp-swatch is-over"></i>Above the league average</span><span><i class="sp-swatch is-under"></i>Below</span><span><i class="sp-key-line sp-key-avg"></i>Average ' + escape(f1(a)) + '</span></p>' +
        '<ol class="sp-hbars">' + list.map((t, i) => '<li' + tipAttr(String(t.team || '').toUpperCase() + ' · ' + t.wins + '-' + t.losses + (t.ties ? '-' + t.ties : '') + '\n' + label(st) + ' ' + what + ': ' + f1(teamValue(t, side, st)) +
          '\n' + signed1(teamValue(t, side, st) - a) + ' against the league average (' + f1(a) + ')\n#' + (i + 1) + ' of ' + list.length + ' teams') + '><span class="sp-hb-rank">' + (i + 1) + '</span><span class="sp-hb-name"><button type="button" class="sp-link" data-sp-team-pick="' + escape(t.team) + '">' + team(t.team) + '</button> <small>' + escape(t.wins + '-' + t.losses + (t.ties ? '-' + t.ties : '')) + '</small></span>' +
          '<span class="sp-hb-track"><i class="sp-hb-bar ' + sideCls(teamValue(t, side, st), a) + '" style="width:' + ((Math.max(0, teamValue(t, side, st)) / max) * 100).toFixed(1) + '%"></i><i class="sp-split-ref" style="left:' + Math.max(0, Math.min(100, (a / max) * 100)).toFixed(1) + '%"></i></span>' +
          '<span class="sp-hb-val">' + escape(f1(teamValue(t, side, st))) + '</span></li>').join('') + '</ol>' +
        '<p class="sp-note">' + escape(label(st)) + ' ' + escape(what) + ', summed over each team’s players.' + (side === 'for' ? '' : ' Higher means the defense gives up more, which favors overs against it.') + ' Select a team to see its players.</p>';
    }
    const th = (k, t, title, cls) => sortTh('data-sp-tsort', k, t, Q.sort, Q.dir, title, cls);
    const sorted = sortList(D.teams, (t) => teamValue(t, Q.sort, st), Q.dir);
    // Runs for MLB, goals for soccer, points otherwise (Dec 16 check, 2026-12-23).
    const sw = scoreWord(lg), short = sw === 'Points' ? 'Pts' : sw;
    return '<div class="sp-table-wrap"><table class="sp-table sp-teamtable" data-nosort><thead><tr>' + th('team', 'Team', null, 'sp-l') + '<th>Record</th>' + th('win_pct', 'Win %') + '<th>Home</th><th>Away</th><th>Last 10</th><th>Streak</th>' +
      th('points_for', short + '/g', sw + ' scored per game (final scores)') + th('points_against', 'Opp/g', sw + ' allowed per game (final scores)') + th('diff', 'Diff', sw.slice(0, -1) + ' difference per game') +
      th('for', s + ' for', label(st) + ' by the team per game') + th('against', s + ' allowed', label(st) + ' allowed per game') +
      D.groups.map((g) => th('to:' + g, 'to ' + g, label(st) + ' allowed to ' + groupName(lg, g).toLowerCase() + ' per game')).join('') + '</tr></thead><tbody>' +
      sorted.map((t) => {
        const diff = teamValue(t, 'diff');
        return '<tr><td><button type="button" class="sp-link" data-sp-team-pick="' + escape(t.team) + '">' + team(t.team) + '</button></td><td>' + escape(t.wins + '-' + t.losses + (t.ties ? '-' + t.ties : '')) + '</td>' +
          '<td class="sp-n">' + (t.win_pct == null ? '—' : escape(t.win_pct.toFixed(3).replace(/^0/, ''))) + '</td><td>' + escape(t.home) + '</td><td>' + escape(t.away) + '</td><td>' + escape(t.last10) + '</td><td>' + escape(t.streak || '—') + '</td>' +
          '<td class="sp-n">' + escape(f1(t.points_for)) + '</td><td class="sp-n">' + escape(f1(t.points_against)) + '</td><td class="sp-n ' + (diff > 0 ? 'sp-pos' : diff < 0 ? 'sp-neg' : '') + '">' + (diff == null ? '—' : (diff > 0 ? '+' : diff < 0 ? '−' : '') + escape(f1(Math.abs(diff)))) + '</td>' +
          '<td class="sp-n">' + escape(f1(t.for[st])) + '</td><td class="sp-n">' + escape(f1(t.against[st])) + '</td>' + D.groups.map((g) => '<td class="sp-n">' + escape(f1((t.against_by[g] || {})[st])) + '</td>').join('') + '</tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="sp-note">Records and ' + sw.toLowerCase() + ' from final scores. Stat columns are per game, summed over each side’s players' + (lg === 'nfl' ? ' (a player on the field with no stat counts as zero)' : '') + '. “to G” is what opponents at that position put up. Select a column to sort, a team to see its players.</p>';
  }

  // ---- Props board (2026-12-13) -------------------------------------------
  // Every current PrizePicks line on the slate (lib/sports/lines-board.mjs),
  // laid out the way the books and pick'em apps lay props out: a tab per stat
  // in their usual order, a search over players, teams, games and stats, and
  // sorts by line, recent results against the line and the two chances. Read
  // on demand; nothing here is saved and no pick is made.
  const LN_SORTS = [['book', 'Game time, then highest line'], ['perf', 'Performance (last 10 past the line)'], ['margin', 'Last-10 average past the line'],
    ['model', 'Model chance'], ['books', 'Books’ chance'], ['line', 'Line'], ['l5', 'Last 5 past the line'], ['l20', 'Last 20 past the line'], ['avg', 'Last-10 average'], ['time', 'Start time'], ['name', 'Player name']];
  const LN_ROWS = 100;
  const LN_OFFERS = [['all', 'All lines'], ['standard', 'Standard'], ['goblin', 'Goblin (lower line)'], ['demon', 'Demon (higher line)']];
  const PLAIN = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ə: 'e', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };
  const fold = (s) => String(s == null ? '' : s).replace(/[øæœßəłđðþı]/gi, (c) => PLAIN[c.toLowerCase()] || c).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const tokens = (q) => fold(q).replace(/[^a-z0-9@.+ ]+/g, ' ').split(/\s+/).filter(Boolean);
  // h: [hits, games that did not tie, ties]. The sort keeps counting a tie as a
  // game: 3 of 3 with seven ties says less than 9 of 10.
  const hitRate = (h) => { const n = h ? h[1] + (h[2] || 0) : 0; return n > 0 ? h[0] / n : null; };
  function lnMargin(r, side) { const a = r.av && r.av[10]; return isNum(a) ? (side === 'over' ? a - r.l : r.l - a) : null; }
  // The value a sort ranks by; an array ranks key by key (performance).
  function lnKey(r, sort, side, start) {
    const s = r[side] || {};
    if (sort === 'perf') return [hitRate(s.h10), hitRate(s.h20), lnMargin(r, side)];
    if (sort === 'margin') return lnMargin(r, side);
    if (sort === 'model') return s.mc;
    if (sort === 'books') return s.bn ? s.bc : null;
    if (sort === 'line') return r.l;
    if (sort === 'l5') return hitRate(s.h5);
    if (sort === 'l20') return hitRate(s.h20);
    if (sort === 'avg') return r.av && r.av[10];
    if (sort === 'time') return Date.parse(start) || null;
    if (sort === 'name') return fold(r.n);
    return null;
  }
  const missing = (v) => v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v));
  function lnCompare(a, b) {
    if (Array.isArray(a)) { for (let i = 0; i < a.length; i++) { const c = lnCompare(a[i], b[i]); if (c) return c; } return 0; }
    if (missing(a) || missing(b)) return missing(a) && missing(b) ? 0 : missing(a) ? -1 : 1;
    return typeof a === 'string' ? a.localeCompare(b) : a - b;
  }
  // Rows with no value for the sort go last whichever way it runs. "book" is
  // the apps' own layout: game by start time, then the highest line first.
  function lnSorted(rows, N, games) {
    const startOf = (r) => (games.get(r.g) || {}).start_utc || r.start;
    if (N.sort === 'book') {
      return rows.map((r, i) => ({ r, i, t: Date.parse(startOf(r)) || 0 })).sort((a, b) => a.t - b.t || String(a.r.g).localeCompare(String(b.r.g)) ||
        (a.r.s === b.r.s ? 0 : (N.order[a.r.s] ?? 99) - (N.order[b.r.s] ?? 99)) || b.r.l - a.r.l || fold(a.r.n).localeCompare(fold(b.r.n)) || a.i - b.i).map((o) => o.r);
    }
    const lead = (v) => (Array.isArray(v) ? v[0] : v);
    return rows.map((r, i) => ({ r, i, v: lnKey(r, N.sort, N.side, startOf(r)) })).sort((a, b) => {
      const ma = missing(lead(a.v)), mb = missing(lead(b.v));
      if (ma || mb) return ma && mb ? a.i - b.i : ma ? 1 : -1;
      const c = lnCompare(a.v, b.v);
      return (N.dir === 'asc' ? c : -c) || a.i - b.i;
    }).map((o) => o.r);
  }
  function lnHay(r, D, games) {
    if (r._h) return r._h;
    const names = D.team_names || {}, g = games.get(r.g) || {};
    return (r._h = fold([r.n, r.t, r.o, names[r.t], names[r.o], g.matchup, g.away_team && g.home_team ? g.away_team + ' at ' + g.home_team : '', label(r.s), SHORT[r.s], r.k].join(' | ')));
  }
  // fresh: Refresh lines reads the feeds now; a plain open takes the hourly
  // props scan's saved board when it fits (lib/sports/mcp-slate.mjs).
  function loadLines(page, lg, fresh) {
    const N = league(lg).lines, seq = ++N.seq;
    N.err = null; N.pending = true;
    if (league(lg).view === 'lines') paint(page, 'ln-refresh', lnRefreshHtml(N));
    api('lines', fresh ? { sport: lg, refresh: 1 } : { sport: lg }).then((data) => {
      if (seq !== N.seq) return;
      // Lines the Owner just refreshed stay up until a newer saved board is
      // in, for up to 90 minutes: a plain open can only get a saved one.
      if (!fresh && N.data && N.data.state === 'ok' && !N.data.saved && Date.parse(N.data.generated_utc) > Date.now() - 90 * 60000 && !(Date.parse(data.generated_utc) > Date.parse(N.data.generated_utc) && data.state === 'ok')) { N.data.checked_utc = data.checked_utc; return; }
      N.data = data; N.order = {};
      (data.stat_order || []).forEach((st, i) => { N.order[st] = i; });
      if (!N.stat || (N.stat !== 'all' && (data.stats || []).indexOf(N.stat) < 0)) N.stat = (data.stats || [])[0] || 'all';
      if (N.game && !(data.games || []).some((g) => g.game_id === N.game)) N.game = '';
    }, (err) => { if (seq === N.seq) N.err = err; })
      .then(() => { if (seq === N.seq) { N.pending = false; if (state.page === page && league(lg).view === 'lines') paint(page, 'view', viewHtml(lg)); if (cardsFor(lg)) cards.linesReady(page, lg); } });
  }
  function lnAgo(n) { return n < 1 ? 'just now' : n === 1 ? '1 min ago' : n < 120 ? n + ' min ago' : Math.round(n / 60) + ' hours ago'; }
  function lnRefreshHtml(N) {
    return '<button type="button" class="sp-btn" data-sp-ln-refresh' + (N.pending ? ' disabled' : '') + '>' + (N.pending ? 'Reading lines…' : 'Refresh lines') + '</button>';
  }
  function linesView(lg) {
    const N = league(lg).lines, D = N.data;
    if (N.err && !D) return errorBox(N.err, 'lines');
    if (!D) return '<h3>Props board</h3><p class="sp-loading">Reading every line on the slate…</p>';
    const tz = zone();
    const games = (D.games || []).filter((g) => g.lines > 0);
    const hasAlt = (D.rows || []).some((r) => r.k !== 'standard');
    const nba = lg === 'nba' && nbaView;
    const controls = '<div class="sp-board-tools"><h3>Props board <span class="sp-muted">' + escape(String(D.rows.length)) + ' lines</span></h3>' +
      '<div class="sp-search"><label class="sp-find"><span>Search players, teams or stats</span><input type="search" data-sp-ln-q autocomplete="off" spellcheck="false" placeholder="' + (nba ? 'Search players, teams or stats' : 'Name, team (' + SEARCH_EXAMPLE[lg][0] + ') or stat (' + SEARCH_EXAMPLE[lg][1] + ')') + '" value="' + escape(N.q) + '"></label></div></div>' +
      (nba ? '<div class="nb-line-tools"><button type="button" class="sp-btn" data-nb-filters aria-expanded="false">Filters</button>' : '') +
      '<div class="sp-ctl">' + selectHtml('data-sp-ln-game', 'Game', [['', 'All games (' + games.length + ')']].concat(games.map((g) => [g.game_id, String(g.away_team || '').toUpperCase() + ' at ' + String(g.home_team || '').toUpperCase() + ' · ' + fmtTime(g.start_utc, tz)])), N.game) +
      (hasAlt ? selectHtml('data-sp-ln-offer', 'Line type', LN_OFFERS, N.offer) : '') +
      selectHtml('data-sp-ln-sort', 'Sort by', LN_SORTS, N.sort) + '<span data-sp-part="ln-refresh">' + lnRefreshHtml(N) + '</span></div>' +
      seg('data-sp-ln-side', [['over', 'More'], ['under', 'Less']], N.side, 'Side for the hit rates and chances') + (nba ? '</div>' : '');
    return controls + '<div data-sp-part="ln-body" aria-live="polite">' + linesBody(lg) + '</div>';
  }
  function linesBody(lg) {
    const N = league(lg).lines, D = N.data;
    if (!D) return '';
    const tz = zone();
    const errNote = N.err ? '<p class="sp-note sp-bad">The newest read failed; the lines below are from ' + escape(fmtTime(D.generated_utc, tz)) + '. Use Refresh lines to try again.</p>' : '';
    if (D.state !== 'ok' && !(D.rows || []).length) return emptyBox(D.state === 'no_games' ? 'No ' + leagueName(lg) + ' games coming up.' : D.state === 'needs_refresh' ? 'No saved board yet.' : 'Lines are not available right now.', escape(D.message || 'Try Refresh lines in a minute.'));
    const games = new Map((D.games || []).map((g) => [g.game_id, g]));
    const toks = tokens(N.q);
    const base = D.rows.filter((r) => (!N.game || r.g === N.game) && (N.offer === 'all' || r.k === N.offer) && (!toks.length || toks.every((t) => lnHay(r, D, games).indexOf(t) >= 0)));
    const counts = {};
    base.forEach((r) => { counts[r.s] = (counts[r.s] || 0) + 1; });
    let stat = N.stat || 'all', note = '';
    if (stat !== 'all' && !counts[stat] && base.length) { note = '<p class="sp-note">No ' + escape(label(stat).toLowerCase()) + ' lines match, so every stat is shown.</p>'; stat = 'all'; }
    const choices = [['all', 'All (' + base.length + ')']].concat(D.stats.filter((st) => counts[st]).map((st) => [st, (SHORT[st] || label(st)) + ' (' + counts[st] + ')']));
    const quick = [['all', 'All'], ['points', 'Pts'], ['rebounds', 'Reb'], ['assists', 'Ast'], ['pra', 'PRA']].filter(([k]) => k === 'all' || counts[k]);
    const tabs = seg('data-sp-ln-stat', choices, stat, 'Stat') + (lg === 'nba' && nbaView
      ? nbaView.quickTabs('Stat', quick, stat, selectHtml('data-nb-ln-stat', 'Stat', choices, stat),
        quick.some(([k]) => k === stat) ? 'Other' : (SHORT[stat] || label(stat))) : '');
    const rows = stat === 'all' ? base : base.filter((r) => r.s === stat);
    if (!rows.length) return tabs + emptyBox('No lines match.', toks.length ? 'Clear the search or pick another game.' : 'Pick another game or line type.');
    const sorted = lnSorted(rows, N, games), shown = N.all ? sorted : sorted.slice(0, LN_ROWS);
    const side = N.side, sideWord = side === 'over' ? 'More' : 'Less';
    const th = (k, t, title, cls) => sortTh('data-sp-lnsort', k, t, N.sort, N.dir, title, cls);
    const hitCell = (h, key) => '<td class="sp-n' + (N.sort === key ? ' is-sorted' : '') + '"' + (h ? ' title="' + escape(sideWord + ' than the line in ' + h[0] + ' of ' + h[1] + ' games' + (h[1] ? ' (' + Math.round((h[0] / h[1]) * 100) + '%)' : '') + (h[2] ? '. ' + tiesTip(h[2]) : '')) + '"' : '') + '>' + (h ? escape(h[0] + '/' + h[1]) + (h[2] ? ' <small class="sp-muted sp-ln-time">' + tiesN(h[2]) + '</small>' : '') : '—') + '</td>';
    const body = shown.map((r, i) => {
      const s = r[side] || {}, g = games.get(r.g) || {}, m = lnMargin(r, side);
      const tag = r.k === 'goblin' ? ' <span class="sp-tag" title="Goblin: a lower line that pays less">Goblin</span>' : r.k === 'demon' ? ' <span class="sp-tag" title="Demon: a higher line that pays more">Demon</span>' : '';
      const q = r.q ? ' <span class="sp-out" title="On the injury report">' + escape(r.q.status || 'Questionable') + '</span>' : '';
      return '<tr><td class="sp-n sp-muted">' + (i + 1) + '</td><td class="sp-pl">' + playerLink(lg, { player_id: r.p, name: r.n }, { stat: r.s, threshold: r.l, side }) + q + '</td>' +
        '<td>' + team(r.t) + ' <i class="sp-muted">vs</i> ' + team(r.o) + '<small class="sp-muted sp-ln-time">' + escape(fmtTime(g.start_utc || r.start, tz)) + '</small></td>' +
        '<td>' + escape(SHORT[r.s] || label(r.s)) + '</td><td class="sp-n' + (N.sort === 'line' || N.sort === 'book' ? ' is-sorted' : '') + '">' + escape(String(r.l)) + tag + '</td>' +
        hitCell(s.h5, 'l5') + hitCell(s.h10, 'perf') + hitCell(s.h20, 'l20') +
        '<td class="sp-n' + (N.sort === 'avg' ? ' is-sorted' : '') + '">' + escape(f1(r.av && r.av[10])) + '</td>' +
        '<td class="sp-n ' + (m > 0 ? 'sp-pos' : m < 0 ? 'sp-neg' : '') + (N.sort === 'margin' ? ' is-sorted' : '') + '">' + (m == null ? '—' : (m > 0 ? '+' : m < 0 ? '−' : '') + escape(f1(Math.abs(m)))) + '</td>' +
        '<td class="sp-n' + (N.sort === 'model' ? ' is-sorted' : '') + '">' + (s.mc == null ? '—' : escape(pct(s.mc))) + '</td>' +
        '<td class="sp-n' + (N.sort === 'books' ? ' is-sorted' : '') + '"' + (s.bn ? ' title="' + escape(sideWord + ' chance from ' + s.bn + ' sportsbook' + (s.bn === 1 ? '' : 's') + ' with the vig removed') + '"' : '') + '>' + (s.bn && s.bc != null ? escape(pct(s.bc)) + ' <small class="sp-muted">' + s.bn + '</small>' : '—') + '</td></tr>';
    }).join('');
    const missingStars = (D.stars_missing || []).filter((x) => !N.game || x.game_id === N.game);
    return tabs + errNote + note + '<div class="sp-table-wrap"><table class="sp-table sp-ln-table" data-nosort><thead><tr><th class="sp-n">#</th>' + th('name', 'Player', null, 'sp-l') + th('time', 'Game', 'Sort by start time', 'sp-l') + '<th>Stat</th>' + th('line', 'Line') +
      th('l5', 'L5', sideWord + ' than the line, last 5 games') + th('perf', 'L10', sideWord + ' than the line, last 10 games (the performance sort)') + th('l20', 'L20', sideWord + ' than the line, last 20 games') +
      th('avg', 'L10 avg', 'Average over the last 10 games') + th('margin', '+/− line', 'Last-10 average past the line on the ' + sideWord + ' side') +
      th('model', 'Model', 'Mingstreet’s model chance of ' + sideWord) + th('books', 'Books', 'Sportsbooks’ chance of ' + sideWord + ', vig removed, with the number of books') + '</tr></thead><tbody>' + body + '</tbody></table></div>' +
      (sorted.length > shown.length ? '<button type="button" class="sp-btn sp-more" data-sp-ln-all>Show all ' + sorted.length + ' lines</button>' : '') +
      '<p class="sp-note">PrizePicks lines read ' + escape(fmtTime(D.generated_utc, tz)) + (D.saved ? ' by the hourly props scan (' + escape(lnAgo(D.saved.age_minutes)) + '; Refresh lines reads them now)' : '') + (D.truncated ? ', first ' + D.rows.length + ' of ' + D.truncated : '') + '. Hit counts, the model and the books are for the ' + sideWord + ' side; switch to see the other. ' +
      'Performance ranks by how often the player went past this line in the last 10 games, then the last 20, then how far the last-10 average sits past the line. A game that landed exactly on the line is a tie: the counts leave it out and name it, and the sort still counts it as a game. Nothing here is a pick; open a player for the full picture.</p>' +
      (missingStars.length ? '<details class="sp-prop-injuries"><summary>Regular players with no line yet (' + missingStars.length + ')</summary><ul>' + missingStars.map((x) => '<li><b>' + escape(x.name) + '</b> · ' + team(x.team) + (x.why ? '<p>' + escape(x.why) + '</p>' : '') + '</li>').join('') + '</ul></details>' : '');
  }

  function gamesView(lg) {
    return '<div class="sp-board-tools"><h3>Games</h3><div class="sp-search"><label class="sp-find"><span>Find a game or player</span><input type="search" data-sp-search autocomplete="off" spellcheck="false" placeholder="' + (lg === 'nba' ? 'Search players or teams' : 'Player name, or a team code like ' + SEARCH_EXAMPLE[lg][2]) + '" value="' + escape(league(lg).query) + '"></label>' +
      '<div data-sp-part="results" aria-live="polite">' + resultsHtml(lg) + '</div></div></div><div data-sp-part="board" aria-live="polite">' + boardHtml(lg) + '</div><div data-sp-part="game">' + gamePanelHtml(lg) + '</div>';
  }
  function viewHtml(lg) {
    const v = league(lg).view;
    if (v === 'sources') return sourcesHtml(state.status, lg);
    return v === 'lines' ? linesView(lg) : v === 'record' ? propRecordHtml(lg) : v === 'futures' ? futuresHtml(lg) : v === 'best-bets' ? bestBetsHtml(lg) : v === 'players' ? leadersView(lg) : v === 'teams' ? teamsView(lg) : gamesView(lg);
  }
  // Kalshi / Polymarket US season markets (the data job's newest read,
  // lib/sports/venue-futures.mjs, 2026-12-10): each market's top outcomes with
  // both venues' fair chance, the cost after fees and the 1-day / 7-day moves.
  function futuresHtml(lg) {
    const L = league(lg), F = L.futures;
    if (L.futuresErr) return errorBox(L.futuresErr, 'futures');
    if (!F) return '<p class="sp-loading">Loading futures…</p>';
    if (F.state === 'off') return emptyBox('Futures are switched off.', escape(F.message || ''));
    if (F.state !== 'ok' || !(F.markets || []).length) return emptyBox('No futures read yet.', 'The Sports data job reads Kalshi and Polymarket US twice a day.');
    const vName = { kalshi: 'Kalshi', polymarket_us: 'Polymarket US' };
    const cents = (c) => (c == null ? '–' : Math.round(c * 1000) / 10 + '¢');
    const mv = (d) => (d == null ? '<span class="sp-muted">–</span>' : '<span class="' + (d > 0 ? 'sp-pos' : d < 0 ? 'sp-neg' : 'sp-muted') + '">' + (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(Math.round(d * 1000) / 10).toFixed(1) + '</span>');
    const venues = [];
    F.markets.forEach((m) => Object.keys(m.venues || {}).forEach((v) => { if (venues.indexOf(v) < 0) venues.push(v); }));
    const head = '<thead><tr><th>Outcome</th><th class="sp-n" title="Fair chance: the venues\u2019 average; in a one-winner market each venue\u2019s chances add up to 100%">Chance</th>' +
      venues.map((v) => '<th class="sp-n" title="Fair chance on this venue; cost of a $1 payout after its fee">' + escape(vName[v] || v) + '</th>').join('') +
      '<th class="sp-n" title="Change in points over 1 day">1d</th><th class="sp-n" title="Change in points over 7 days">7d</th></tr></thead>';
    const blocks = F.markets.map((m) => {
      const rows = (m.outcomes || []).map((r) => '<tr><td><b>' + escape(r.name) + '</b>' + (r.line != null ? ' <span class="sp-muted">' + escape(String(r.line)) + '</span>' : '') + '</td><td class="sp-n"><b>' + (r.chance_pct == null ? '–' : r.chance_pct.toFixed(1) + '%') + '</b></td>' +
        venues.map((v) => { const x = (r.venues || {})[v]; return '<td class="sp-n">' + (x ? (x.chance != null ? pct(x.chance) : pct(x.mid)) + ' <span class="sp-muted">' + cents(x.cost_after_fee) + (x.wide ? ', wide' : '') + '</span>' : '<span class="sp-muted">–</span>') + '</td>'; }).join('') +
        '<td class="sp-n">' + mv(r.move_1d) + '</td><td class="sp-n">' + mv(r.move_7d) + '</td></tr>').join('');
      const over = Object.keys(m.venues || {}).filter((v) => m.venues[v].overround_pct != null).map((v) => escape(vName[v] || v) + ' book ' + (100 + m.venues[v].overround_pct).toFixed(0) + '%').join(', ');
      const links = Object.keys(m.venues || {}).filter((v) => m.venues[v].url).map((v) => '<a href="' + escape(m.venues[v].url) + '" target="_blank" rel="noopener">' + escape(vName[v] || v) + '</a>').join(' · ');
      return '<details class="sp-fut"' + (m === F.markets[0] ? ' open' : '') + '><summary><b>' + escape(m.label) + '</b>' + (m.outcomes && m.outcomes[0] ? ' <span class="sp-muted">' + escape(m.outcomes[0].name) + ' ' + (m.outcomes[0].chance_pct == null ? '' : m.outcomes[0].chance_pct.toFixed(0) + '%') + '</span>' : '') + '</summary>' +
        '<div class="sp-table-wrap"><table class="sp-table" data-nosort>' + head + '<tbody>' + rows + '</tbody></table></div>' +
        '<p class="sp-muted">' + (m.one_winner ? 'One winner: each chance sits between its bid and ask, and they add up to 100%' + (over ? ' (middle prices: ' + over + ')' : '') + '. ' : 'Not scaled (several can come true). ') + links + '</p></details>';
    }).join('');
    const age = F.age_hours == null ? '' : F.age_hours < 1 ? 'under an hour ago' : Math.round(F.age_hours) + ' hours ago';
    return '<h3>Futures <span class="sp-muted">Kalshi and Polymarket US</span></h3>' + blocks +
      '<p class="sp-muted">Read ' + age + (F.stale ? ', <span class="sp-model-warn">older than 36 hours</span>' : '') + ' by the Sports data job. Cost is a $1 payout after the venue\u2019s fee. Context only: never a pick or a model input. All outcomes are in the MCP\u2019s sports_futures.</p>';
  }
  // The day's best bets (route op best-bets, lib/sports/best-bets.mjs,
  // 2026-12-10): every list ranked with its reasons, from the line history
  // and stored records. Research, never a pick; the honest edge label stays.
  const BB_LISTS = [['player', 'PrizePicks lines', 'Led by the lowest of 3+ books’ no-vig chance at PrizePicks’ line; break-even for a 2-pick Power play is 57.7%.'],
    ['moneyline', 'Moneylines', 'Best price at the books, Kalshi or Polymarket US (after the fee) against the books’ no-vig fair chance.'],
    ['goblin', 'Goblin lines', 'Over only, at the Goblin line, from where the books expect the player to land. Goblins pay less; check the app.'],
    ['demon', 'Demon lines', 'Over only, at the Demon line. Demons pay more and hit less; check the app.'],
    ['book_prop', 'Sportsbook player props', 'Each book’s price against the other books’ fair chance on the same line.'],
    ['spread', 'Spreads', 'Best line against the books’ consensus, at that book’s own price where it is stored; where none is, -110 is assumed and the bet is tagged Price assumed.'],
    ['total', 'Totals', 'Best line against the books’ consensus, at that book’s own price where it is stored; where none is, -110 is assumed and the bet is tagged Price assumed.'],
    ['outlier_book', 'Outlier-book bets', 'One book far from the other 3+ books’ consensus while our model sides with the consensus: the bet toward the consensus at that book. Check the book first: a line this far off is often old or reacting to news.']];
  const BB_TIER = { clears: ['Clears break-even', 'sp-tag-soft'], best_of_today: ['Best of today', ''], better_than_fair: ['Better than fair', 'sp-tag-soft'], model_lean: ['Model lean', ''], best_price: ['Best price', ''], price_assumed: ['Price assumed', ''], check_line: ['Check the line', 'sp-tag-tough'] };
  function bbAm(p) { return p == null ? '' : (p > 0 ? '+' : '') + Math.round(p); }
  const rankings = options?.nbaRankings?.({ escape, pct, odds: bbAm, playerLink, logo: nbaView.logo, quickTabs: nbaView.quickTabs,
    aiNoteHtml, time: iso => fmtTime(iso, zone()), selectHtml, lists: BB_LISTS, tiers: BB_TIER });
  function bestBetsHtml(lg) {
    const L = league(lg), B = L.best;
    if (L.bestErr) return errorBox(L.bestErr, 'best-bets');
    if (!B) return '<p class="sp-loading">Loading rankings…</p>';
    if (B.state === 'off') return emptyBox('The best-bets summary is switched off.', escape(B.message || ''));
    // 2026-12-23: a day with no game left offers the next day with games
    // (NFL from Tuesday to Thursday); a later day offers the way back.
    const back = L.bestDate ? ' <button type="button" class="sp-retry" data-sp-bb-day="">Back to today</button>' : '';
    if (!B.games) return emptyBox(L.bestDate ? 'No game left on ' + fmtDay(L.bestDate) + '.' : 'No game left today.', 'The summary ranks games that have not started.') +
      (B.next_day ? '<p><button type="button" class="sp-retry" data-sp-bb-day="' + escape(B.next_day) + '">Open ' + escape(fmtDay(B.next_day)) + '’s list</button>' + back + '</p>' : back ? '<p>' + back.trim() + '</p>' : '');
    const R = B.record;
    const rec = R ? '<p class="sp-bb-record"><b>Track record:</b> ' + escape(R.verdict || '') + (R.graded ? ' ' + R.graded + ' frozen picks graded so far.' : '') + (R.outlier_book && R.outlier_book.verdict ? ' ' + escape(R.outlier_book.verdict) + (R.outlier_book.chance_check && R.outlier_book.chance_check.note ? ' ' + escape(R.outlier_book.chance_check.note) : '') : '') + (R.closing && R.closing.note && R.closing.by_list && Object.keys(R.closing.by_list).length ? ' ' + escape(R.closing.note) : '') + '</p>'
      : '<p class="sp-bb-record"><b>Track record:</b> nothing graded yet. The props scan freezes the first copy after 10 AM ET and the last before each game; the data job grades them after the games.</p>';
    const warn = [];
    if (B.injuries && B.injuries !== 'ok') warn.push('The injury report could not be read, so Out players may still be listed.');
    if (B.venues && !B.venues.fresh) warn.push('Kalshi and Polymarket prices are over 2 hours old and are left out of the ranking.');
    const warnings = warn.length ? '<p class="sp-model-warn">' + warn.map(escape).join(' ') + '</p>' : '';
    if (lg === 'nba' && rankings) return rankings.render(B, L.bestList, back, rec, warnings);
    const tz = zone();
    const item = (p, i) => {
      const t = BB_TIER[p.tier] || null;
      const num = p.list === 'player' || p.list === 'goblin' || p.list === 'demon' ? (p.chance != null ? pct(p.chance) + ' books' + (p.push != null ? ' if no tie (tie ' + pct(p.push) + ')' : '') : '')
        : p.list === 'outlier_book' ? (p.price_kind === 'pickem' ? pct(p.chance) + ' vs ' + pct(p.need) + ' needed' : bbAm(p.price) + (p.price_assumed ? ' (assumed)' : '') + ' · ' + pct(p.chance)) + ' at ' + escape(p.book_name || p.book || '')
        : (bbAm(p.price) ? bbAm(p.price) + (p.price_assumed ? ' (assumed)' : '') + ' at ' + escape(p.book_name || p.book || '') : '');
      const why = (p.why || []);
      return '<li class="sp-bb-item"><div class="sp-bb-head"><span class="sp-bb-n">' + (i + 1) + '</span><b>' + escape(p.label) + '</b>' +
        (t ? '<span class="sp-tag ' + t[1] + '">' + t[0] + '</span>' : '') +
        (p.injury && p.injury.status ? '<span class="sp-tag sp-tag-tough">' + escape(p.injury.status) + '</span>' : '') + wxTagHtml(p.weather) +
        '<span class="sp-bb-num">' + num + '</span></div>' +
        '<div class="sp-muted sp-bb-sub">' + escape(p.matchup || '') + (p.start_utc ? ' · ' + escape(fmtTime(p.start_utc, tz)) : '') + '</div>' +
        (p.ai_note ? aiNoteHtml(p.ai_note, 'sp-bb-why') : why.length ? '<p class="sp-bb-why">' + escape(why[0]) + '</p>' : '') +
        (p.ai_note ? (why.length ? '<details class="sp-bb-more"><summary>Every reason</summary><ul>' + why.map((w) => '<li>' + escape(w) + '</li>').join('') + '</ul></details>' : '')
          : why.length > 1 ? '<details class="sp-bb-more"><summary>Why, in full</summary><ul>' + why.slice(1).map((w) => '<li>' + escape(w) + '</li>').join('') + '</ul></details>' : '') + '</li>';
    };
    const blocks = BB_LISTS.map(([k, title, note]) => {
      const list = (B.lists && B.lists[k]) || [];
      return '<section class="sp-bb-list" data-sp-bb-group="' + escape(k) + '"' +
        (L.bestList && L.bestList !== 'all' && L.bestList !== k ? ' hidden' : '') + '><h4>' + escape(title) + ' <span class="sp-muted">' + list.length + '</span></h4><p class="sp-muted">' + escape(note) + '</p>' +
        (list.length ? '<ol class="sp-bb-ol">' + list.map(item).join('') + '</ol>' : '<p class="sp-muted">Nothing to rank yet' + (B.line_history === 'ok' ? '.' : ': no lines stored for today yet (the hourly scan writes them from 9:37 AM ET).') + '</p>') + '</section>';
    }).join('');
    return '<h3>Best bets <span class="sp-muted">' + escape(B.date || '') + '</span>' + back + '</h3>' +
      '<p class="sp-bb-headline">' + escape(B.headline || '') + '</p>' + rec +
      warnings +
      '<p><button type="button" class="sp-retry" data-sp-bb-copy>Copy summary</button> <span class="sp-muted" data-sp-bb-copied aria-live="polite"></span></p>' +
      selectHtml('data-sp-bb-list', 'Show picks', [['all', 'All categories']].concat(BB_LISTS.map(([key, title]) => [key, title])), L.bestList || 'all') +
      '<div class="sp-bb-grid">' + blocks + '</div>' +
      '<p class="sp-muted">Ranked ' + escape(fmtTime(B.generated_utc, tz)) + ' from the hourly scan’s lines and stored stats. Chances are the books’ own (margin removed), not ours. Research only, not a guarantee: no list has a proven edge until its graded record says so. The MCP’s sports_best_bets has every list in full.</p>';
  }
  function loadBestBets(page, lg) {
    const L = league(lg), seq = ++L.bestSeq; L.bestErr = null;
    api('best-bets', L.bestDate ? { sport: lg, date: L.bestDate } : { sport: lg }).then((data) => {
      if (seq === L.bestSeq) L.best = data;
    }, (err) => { if (seq === L.bestSeq) L.bestErr = err; }).then(() => {
      if (seq !== L.bestSeq || state.page !== page) return;
      if (L.view === 'best-bets') paint(page, 'view', viewHtml(lg));
      // A slow Rankings request can finish after returning to Games.
      else if (lg === 'nba' && nbaView && L.view === 'games' && !L.bestErr && L.board?.games && !L.bestDate) {
        const teams = boardTeams(lg, L.query);
        const games = L.board.games.filter(g => matchesBoardTeam(g, teams));
        paint(page, 'ranked-players', nbaView.board(games, etDateOf(Date.now())));
      }
    });
  }
  function loadFutures(page, lg) {
    const L = league(lg), seq = ++L.futuresSeq; L.futuresErr = null;
    api('futures', { sport: lg }).then((data) => { if (seq === L.futuresSeq) L.futures = data; }, (err) => { if (seq === L.futuresSeq) L.futuresErr = err; }).then(() => { if (seq === L.futuresSeq && state.page === page && L.view === 'futures') paint(page, 'view', viewHtml(lg)); });
  }
  function propRecordHtml(lg) {
    const L = league(lg), R = L.record;
    if (L.recordErr) return errorBox(L.recordErr, 'props-record');
    if (!R) return '<p class="sp-loading">Loading the prop track record…</p>';
    const S = R.summary, results = { win: 'Win', loss: 'Bust', push: 'Push', void: 'Void', no_stats: 'No stat line', pending: 'Pending', awaiting_stats: 'Waiting for stats' };
    const CL = S.closing_line || null;
    const rangeText = (r) => r ? (r.low * 100).toFixed(1) + '–' + (r.high * 100).toFixed(1) + '%' : '—';
    const BE = S.breakeven || null, beVerdict = { above: 'record above', below: 'record below', not_proven: 'not proven' };
    const metrics = [['Wins', S.wins], ['Busts', S.losses], ['Win rate', S.win_rate == null ? '—' : (S.win_rate * 100).toFixed(1) + '%'], ['95% range', rangeText(S.win_range)],
      ['Break-even', BE && BE.rate != null ? (BE.rate * 100).toFixed(1) + '%' + (BE.verdict ? ' · ' + beVerdict[BE.verdict] : '') : '—'], ['Pushes / voids', S.pushes + ' / ' + (S.voids + (S.no_stats || 0))], ['Pending', S.pending],
      ['Beat the close', CL && CL.beat_rate != null ? (CL.beat_rate * 100).toFixed(0) + '% of ' + (CL.beat + CL.worse) : '—']];
    const clvCell = (p) => !p.clv ? '<td class="sp-n sp-muted">—</td>' : '<td class="sp-n">' + num(p.threshold) + ' → ' + num(p.clv.line) + (p.clv.points ? ' <span class="' + (p.clv.points > 0 ? 'sp-pos' : 'sp-neg') + '">(' + (p.clv.points > 0 ? '+' : '') + p.clv.points.toFixed(1) + ')</span>' : ' <span class="sp-muted">(same)</span>') + '</td>';
    const rows = R.records.map((p) => '<tr><td>' + escape(fmtWhen(p.game_start_utc, zone())) + '</td><td><b>' + escape(p.player_name) + '</b><br>' + (p.side === 'over' ? 'More' : 'Less') + ' ' + num(p.threshold) + ' ' + escape(label(p.stat)) + '</td>' + clvCell(p) +
      '<td class="sp-n">' + num(p.actual) + '</td><td class="' + (p.result === 'win' ? 'sp-pos' : p.result === 'loss' ? 'sp-neg' : '') + '">' + escape(results[p.result] || p.result) + '</td><td class="sp-n">' + num(p.rank_score) + '</td><td><details><summary>Saved analysis</summary><p>' + escape(p.basis === 'history_only' ? 'History only' : 'Model + history') + ' · ' + escape(p.rank_version || '') + '</p>' +
      '<p>Issued ' + escape(fmtWhen(p.issued_utc, zone())) + ' · line observed ' + escape(fmtWhen(p.observed_utc, zone())) + '</p>' + (lg === 'nba' && p.market ? nbaComparisonHtml(p) : '') + aiNoteHtml(p.ai_note) + p.evidence.map((e) => '<p><b>' + escape(e.label) + ':</b> ' + escape(e.text) + '</p>').join('') + '</details></td></tr>').join('');
    const splitRows = (o, name) => Object.entries(o || {}).map(([k, s]) => '<tr><td>' + escape(name(k)) + '</td><td class="sp-n">' + s.wins + '</td><td class="sp-n">' + s.losses + '</td><td class="sp-n">' + (s.win_rate == null ? '—' : (s.win_rate * 100).toFixed(1) + '%') + '</td><td class="sp-n sp-muted">' + rangeText(s.win_range) + '</td></tr>').join('');
    const breakdown = splitRows(R.by_stat, label);
    const splitTable = (title, first, body) => body ? '<h4>' + escape(title) + '</h4><div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>' + escape(first) + '</th><th>Wins</th><th>Busts</th><th>Win rate</th><th title="Wilson 95% range for the true win rate">Likely range</th></tr></thead><tbody>' + body + '</tbody></table></div>' : '';
    const ruleName = (v) => v === 'nba-market-6' ? 'Confirmed roles or injury report with the NBA official report, lowest book above 45% (' + v + ')' : v === 'nba-market-5' ? 'Confirmed roles or injury report, lowest book above 45% (' + v + ')' : v === 'nba-market-4' ? 'Confirmed roles, lowest book above 45% (' + v + ')' : (v === 'nba-market-2' || v === 'nba-market-3') ? 'Confirmed roles and sportsbook prices (' + v + ')' : v.indexOf('nfl-market-') === 0 ? 'Sportsbook prices (' + v + ')' : v.indexOf('nba-market-') === 0 ? 'Sportsbook comparison (' + v + ')' : 'Rank score (' + v + ')';
    const BC = S.book_check || null;
    // Only worth showing once a pick carries the books' price.
    const bookSplit = R.by_book && Object.keys(R.by_book).some((k) => k !== 'no book price') ? splitTable('Results by the books\u2019 chance at issue', 'Lowest book chance', splitRows(R.by_book, (k) => k === 'books at or above break-even' ? 'At or above ' + (BE ? (BE.rate * 100).toFixed(1) + '%' : 'break-even') : k === 'books 50% to break-even' ? '50% to ' + (BE ? (BE.rate * 100).toFixed(1) + '%' : 'break-even') : k === 'books under 50%' ? 'Under 50%' : 'No book price (older picks)')) : '';
    // Freshness and the NBA pass log (2026-12-13 audit: the NBA record sat for
    // two weeks with no pick and nothing said why).
    const FR = R.freshness || null, PL = R.pass_log || null;
    const passWhy = { lineup_unconfirmed: 'No confirmed lineup', role_uncertain: 'Role uncertain', insufficient_books: 'Under 3 books', market_neutral: 'Books not above the floor', no_lines: 'No checked line', waiting: 'Waiting for injury report', reference_unavailable: 'Book feed down', lines_unavailable: 'PrizePicks feed down', injuries_unavailable: 'Injury feed down' };
    const freshHtml = FR && FR.stale ? '<p class="sp-note" role="status"><b>Record not current:</b> ' + escape(FR.why) + '. Last pick ' + escape(FR.last_pick_utc ? fmtWhen(FR.last_pick_utc, zone()) : '—') + (FR.checked_utc ? ' · last scan ' + escape(fmtWhen(FR.checked_utc, zone())) : '') + '.</p>' : '';
    const passHtml = PL && PL.games ? '<h4>Why games had no pick pair (last ' + PL.days + ' days)</h4><p class="sp-note">' + escape(PL.games + ' games checked, ' + PL.with_pair + ' with a pair. ' + Object.entries(PL.by_reason).map(([k, v]) => (passWhy[k] || k) + ': ' + v).join(' · ') + (PL.games_with_fallback_lines ? ' · injury report stood in for the lineup in ' + PL.games_with_fallback_lines + ' games' : '')) + '</p>' : '';
    return '<section class="sp-prop-record"><h3>Prop track record</h3>' + freshHtml + (lg === 'nfl' ? edgeHtml(R.edge) : '') + (lg === 'nba' ? nbaResearchStatsHtml(R.nba_research) : '') + '<dl class="sp-facts">' + metrics.map(([k, v]) => '<div><dt>' + escape(k) + '</dt><dd>' + escape(v) + '</dd></div>').join('') + '</dl>' +
      '<p class="sp-note">' + (BE && BE.rate != null ? escape('95% range: where the true win rate plausibly sits given this many picks. Break-even: the win rate a ' + BE.entry + ' needs to pay back on average; the record clears it only when the whole range is above it. ') : '') + escape(R.note) + '</p><p><button type="button" class="sp-link" data-sp-record-refresh>Refresh results</button> · <button type="button" class="sp-link" data-sp-record-export' + (L.recordExportPending ? ' disabled' : '') + '>' + (L.recordExportPending ? 'Preparing download…' : 'Download all research data (JSON)') + '</button></p>' +
      (L.recordExportErr ? '<p class="sp-note" role="alert">' + escape(L.recordExportErr) + '</p>' : '') +
      (rows ? '<div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Game time</th><th>Original pick</th><th title="Saved line → last pregame line seen; points in the pick\u2019s favor">Line → close</th><th>Actual</th><th>Result</th><th>Rank</th><th>Evidence</th></tr></thead><tbody>' + rows + '</tbody></table></div><p class="sp-note">Showing ' + R.records.length + ' of ' + R.total + ' saved props. The download includes every saved line, analysis and current result.</p>' : emptyBox('No issued props yet.', 'The next successful pregame scan records each game’s first pair automatically.')) +
      (breakdown ? '<h4>Results by stat</h4><div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Stat</th><th>Wins</th><th>Busts</th><th>Win rate</th><th title="Wilson 95% range for the true win rate">Likely range</th></tr></thead><tbody>' + breakdown + '</tbody></table></div><p class="sp-note">The likely range is where the true win rate plausibly sits given this many picks. Small splits have wide ranges, and with many splits a few will look strong by chance.</p>' : '') +
      passHtml + (R.by_rules && Object.keys(R.by_rules).length > 1 ? splitTable('Results by rule set', 'Rules', splitRows(R.by_rules, ruleName)) + '<p class="sp-note">The record is never reset; each rule set is counted apart.</p>' : '') + bookSplit +
      closingLineHtml(CL, R.by_line_move) +
      (BC && BC.samples ? '<p class="sp-note">Books\u2019 chance check: the books gave the decided picks ' + nbaPct(BC.mean_chance) + ' on average and ' + nbaPct(BC.hit_rate) + ' came true across ' + BC.samples + ' picks (Brier ' + BC.brier.toFixed(3) + ').</p>' : '') +
      (lg === 'nba' ? bookSplitsHtml(R, rangeText) : '') +
      '<p class="sp-note">Model-only Brier score (lower is better): ' + (S.model_check.brier == null ? 'not enough resolved modeled picks' : S.model_check.brier.toFixed(3) + ' across ' + S.model_check.samples + ' picks') + '. Rank scores are not treated as probabilities. Results update when the daily data job stores final box scores.</p></section>';
  }
  // NBA (2026-11-30): the record split by what the books said when each pick
  // was issued (lib/sports/prop-record.mjs by_book_price /
  // by_reprice_watch; the break-even split is by_book). Display only; nothing here changes which picks issue.
  function bookSplitsHtml(R, rangeText) {
    const groups = [['Books that priced the pick', R.by_book_price], ['Books repricing after PrizePicks', R.by_reprice_watch]].filter(([, g]) => g && Object.keys(g).length);
    if (!groups.length) return '';
    const rows = groups.map(([title, g]) => '<tr class="sp-split-head"><th colspan="5" class="sp-l">' + escape(title) + '</th></tr>' + Object.entries(g).map(([k, s]) => '<tr><td>' + escape(k.charAt(0).toUpperCase() + k.slice(1)) + '</td><td class="sp-n">' + s.wins + '</td><td class="sp-n">' + s.losses + '</td><td class="sp-n">' + (s.win_rate == null ? '—' : (s.win_rate * 100).toFixed(1) + '%') + '</td><td class="sp-n sp-muted">' + rangeText(s.win_range) + '</td></tr>').join('')).join('');
    return '<h4>Results by what the books said</h4><div class="sp-table-wrap"><table class="sp-table" data-nosort><thead><tr><th>Group</th><th>Wins</th><th>Busts</th><th>Win rate</th><th title="Wilson 95% range for the true win rate">Likely range</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="sp-note">Read from each pick as it was saved: how many sportsbooks priced it and whether 2+ books changed their price after PrizePicks last moved the line. Many picks were saved before the books posted prices, so they show no book price.</p>';
  }
  function nbaResearchStatsHtml(R) {
    if (!R) return '';
    const C = R.closing_value, P = R.paper, O = R.opportunities, CC = R.closing_chance, LP = R.last_pregame_pair;
    const mins = (s) => s == null ? '—' : Math.round(s / 60) + ' min';
    // "1 win", not "1 wins" (Dec 16 check, 2026-12-23).
    const wl = (w, l) => w + (w === 1 ? ' win / ' : ' wins / ') + l + (l === 1 ? ' bust' : ' busts');
    const opportunity = O ? '<h4>Rebounds &amp; assists · first issued per game</h4><p>' +
      wl(O.wins, O.losses) + ' · ' + nbaPct(O.hit_rate) + ' hit rate' +
      (O.win_range ? ' (95% range ' + nbaPct(O.win_range.low) + '–' + nbaPct(O.win_range.high) + ')' : '') + '.' +
      ' At least one pick in ' + O.games_with_pick + ' of ' + O.games + ' final games captured. Both legs won in ' +
      O.both_win + ' of ' + O.pairs + ' graded pairs.</p>' : '';
    const bins = R.calibration.bins.map((b) => '<tr><td>' + b.bin + '–' + (b.bin + 9) + '%</td><td>' + b.n + '</td><td>' + nbaPct(b.predicted) + '</td><td>' + nbaPct(b.observed) + '</td><td>' + (b.status === 'insufficient_sample' ? 'Small sample' : 'Descriptive') + '</td></tr>').join('');
    return '<section class="sp-nba-research">' + opportunity + '<h4>NBA research · prospective record</h4><p class="sp-note">' + (R.cohort ? escape(R.cohort) + ' ' : '') + 'All research picks are counted, including pass games. Paper entries and positive screens are measured separately below.</p><p>' + R.games + ' games · ' + R.captures + ' recorded snapshots · ' + wl(R.wins, R.losses) + ' · ' + R.pending + ' pending.</p>' +
      '<p>Both props won: ' + R.both_win + '/' + R.resolved_pairs + ' (' + nbaPct(R.both_win_rate) + '). Market calibration: ' + R.calibration.n + ' exact-price samples; Brier ' + num(R.calibration.brier) + '.</p>' +
      '<p>Closing comparison: ' + C.n + ' samples; average probability change ' + (C.average_probability_change == null ? '—' : (C.average_probability_change * 100).toFixed(2) + ' points') + (C.median_lead_seconds != null ? '; median ' + mins(C.median_lead_seconds) + ' before the tip' : '') + '. ' + escape(C.note) + '</p>' +
      (CC && !CC.n ? '<p>Books\u2019 closing chance on our saved lines: no settled pick has a 3+ book price within two hours of the tip yet' + (CC.too_early ? ' (' + CC.too_early + ' left out, last price more than two hours early)' : '') + '.</p>' : '') +
      (CC && CC.n ? '<p>Books\u2019 closing chance on our saved lines: ' + CC.n + ' settled picks' + (CC.average_probability != null ? '; average ' + nbaPct(CC.average_probability) + ' (' + CC.exact_n + ' exact prices)' : '') + '; came true ' + nbaPct(CC.observed.win_rate) + '. Lowest book at 57.7% or better: ' + CC.clears_breakeven.n + ' picks' + (CC.clears_breakeven.share != null ? ' (' + nbaPct(CC.clears_breakeven.share) + ')' : '') + ', won ' + nbaPct(CC.clears_breakeven.win_rate) + '. Median ' + mins(CC.median_lead_seconds) + ' before the tip' + (CC.too_early ? '; ' + CC.too_early + ' left out, last price more than two hours early' : '') + '.</p><p class="sp-note">' + escape(CC.note) + '</p>' : '') +
      (LP && !LP.counted_games ? '<p>Last pregame pair (books priced): none settled yet' + (LP.too_early ? '; ' + LP.too_early + ' games left out, last book-priced pair more than two hours early' : '') + '. Saved from 2026-11-30 for games with 3+ books on both picks.</p>' : '') +
      (LP && LP.counted_games ? '<p>Last pregame pair (books priced): ' + LP.counted_games + ' games, ' + wl(LP.wins, LP.losses) + (LP.win_rate != null ? ' (' + nbaPct(LP.win_rate) + (LP.win_range ? ', range ' + nbaPct(LP.win_range.low) + '–' + nbaPct(LP.win_range.high) : '') + ')' : '') + '; both won ' + LP.both_win + '/' + LP.resolved_pairs + '; ' + LP.pending + ' pending. Books\u2019 average lowest chance ' + nbaPct(LP.average_market_low) + '; playable picks ' + LP.playable.wins + '-' + LP.playable.losses + '. Median ' + mins(LP.median_lead_seconds) + ' before the tip' + (LP.too_early ? '; ' + LP.too_early + ' games left out, last book-priced pair more than two hours early' : '') + '.</p><p class="sp-note">' + escape(LP.note) + '</p>' : '') +
      '<p>Paper pairs: ' + P.saved + ' saved, ' + P.resolved + ' resolved; ' + num(P.net_units) + ' net units, ROI ' + nbaPct(P.roi) + '. ' + P.excluded_push_void + ' excluded for push/void settlement.</p>' +
      Object.entries(R.paper_by_screen || {}).map(([k, s]) => '<p class="sp-note">' + escape(k === 'positive_screen' ? 'Positive screens' : 'Pass screens saved for research') + ': ' + s.saved + ' saved, ' + s.resolved + ' resolved; ROI ' + nbaPct(s.roi) + '.</p>').join('') +
      '<p class="sp-note">' + escape(R.note) + '</p>' + (bins ? '<details><summary>Calibration by market probability</summary>' + reliabilitySvg(R.calibration.bins.map((b) => ({ p: b.predicted, y: b.observed, n: b.n })), 'Market probability') + '<div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Bin</th><th>Samples</th><th>Predicted</th><th>Observed</th><th>Status</th></tr></thead><tbody>' + bins + '</tbody></table></div></details>' : '') +
      '<details><summary>Paper pairs & complete game research</summary><ul>' + R.recent_games.map((g) => '<li>' + escape(fmtWhen(g.start_utc, zone())) + (g.paper ? '<p>' + escape(g.paper.players.join(' + ')) + ' · ' + num(g.paper.payout) + '× · ' + escape(({ win: 'Won', loss: 'Lost', pending: 'Pending', excluded: 'Push/void · excluded from ROI' })[g.paper.result]) + '</p>' : '') + ' <button type="button" class="sp-link" data-sp-nba-export="' + escape(g.game_id) + '" data-sp-nba-season="' + g.season + '">Download game research</button></li>').join('') + '</ul></details></section>';
  }
  // Closing line value (lib/sports/prop-record.mjs closingSummary): how often
  // the saved line beat the last pregame line, the half-point histogram of the
  // move in the pick's favor, and the win rate split by which way it moved.
  function closingLineHtml(CL, byMove) {
    if (!CL || !CL.n) return '<p class="sp-note">Closing lines appear once a pregame scan has seen a saved pick\u2019s line again before the start.</p>';
    const keys = Object.keys(CL.histogram || {}).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    let hist = '';
    if (keys.length >= 2) {
      const W = 300, H = 96, P = 14, bw = Math.max(6, Math.min(26, (W - 2 * P) / ((keys[keys.length - 1] - keys[0]) / 0.5 + 1) - 3));
      const maxN = Math.max(...keys.map((k) => CL.histogram[(k > 0 ? '+' : '') + k.toFixed(1)] || 0));
      const x = (k) => P + (k - keys[0]) / Math.max(0.5, keys[keys.length - 1] - keys[0]) * (W - 2 * P - bw);
      const bars = keys.map((k) => { const n = CL.histogram[(k > 0 ? '+' : '') + k.toFixed(1)] || 0, h = n / maxN * (H - 2 * P - 10);
        return '<rect class="sp-clv-bar' + (k > 0 ? ' is-for' : k < 0 ? ' is-against' : '') + '" x="' + x(k).toFixed(1) + '" y="' + (H - P - 10 - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '"/>'; }).join('');
      const hov = keys.map((k) => ({ x: x(k) + bw / 2, y: H - P - 10 - (CL.histogram[(k > 0 ? '+' : '') + k.toFixed(1)] || 0) / maxN * (H - 2 * P - 10), label: (k > 0 ? '+' : '') + k.toFixed(1) + ' pts\n' + (CL.histogram[(k > 0 ? '+' : '') + k.toFixed(1)] || 0) + ' picks' }));
      hist = '<figure class="sp-clv"><svg class="sp-clv-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="Closing line value histogram"' + hoverAttr(hov) + '>' + bars +
        '<text class="sp-ch-axis" x="' + P + '" y="' + (H - 2) + '">' + (keys[0] > 0 ? '+' : '') + keys[0].toFixed(1) + '</text><text class="sp-ch-axis" x="' + (W - P) + '" y="' + (H - 2) + '" text-anchor="end">' + (keys[keys.length - 1] > 0 ? '+' : '') + keys[keys.length - 1].toFixed(1) + ' pts</text></svg>' +
        '<figcaption>Line move in the pick\u2019s favor, half-point bins (clamped at ±3).</figcaption></figure>';
    }
    const split = [['Moved for us', CL.when_beat], ['Unchanged', CL.when_unchanged], ['Moved against', CL.when_worse]].filter(([, r]) => r && r.n);
    let bars = '';
    if (split.length >= 2) {
      bars = '<ul class="sp-clv-split">' + split.map(([k, r]) => '<li' + tipAttr('Line ' + k.toLowerCase() + '\nWon ' + (r.win_rate * 100).toFixed(1) + '% of ' + r.n + ' decided pick' + (r.n === 1 ? '' : 's') + '\n' + Math.round(r.win_rate * r.n) + ' won, ' + (r.n - Math.round(r.win_rate * r.n)) + ' lost', true) + '><span>' + escape(k) + ' <small>' + r.n + '</small></span><span class="sp-clv-track"><i style="width:' + Math.round(r.win_rate * 100) + '%"></i></span><b>' + (r.win_rate * 100).toFixed(0) + '%</b></li>').join('') + '</ul>';
    }
    const lead = CL.median_lead_seconds == null ? '' : ' The closing line was typically seen ' + (CL.median_lead_seconds < 90 ? CL.median_lead_seconds + ' seconds' : Math.round(CL.median_lead_seconds / 60) + ' minutes') + ' before the start.';
    return '<section class="sp-clv-section"><h4>Closing line value</h4><p>' + CL.n + ' picks with a closing line: the saved line beat the close on ' + CL.beat + ', lost to it on ' + CL.worse + ' and matched it on ' + CL.unchanged +
      (CL.average_points != null ? '; average move ' + (CL.average_points > 0 ? '+' : '') + CL.average_points.toFixed(2) + ' points in the pick\u2019s favor' : '') + '.' + escape(lead) + '</p>' +
      '<div class="sp-clv-charts">' + hist + (bars ? '<div><p class="sp-label">Win rate by line move</p>' + bars + '</div>' : '') + '</div>' +
      '<p class="sp-note">' + escape(CL.note) + '</p></section>';
  }
  function loadPropRecord(page, lg) {
    const L = league(lg), seq = ++L.recordSeq; L.recordErr = null;
    api('props-record', { sport: lg }).then((data) => { if (seq === L.recordSeq) L.record = data; }, (err) => { if (seq === L.recordSeq) L.recordErr = err; }).then(() => { if (seq === L.recordSeq && state.page === page && L.view === 'record') paint(page, 'view', viewHtml(lg)); });
  }
  async function exportPropRecord(page, lg) {
    const L = league(lg);
    if (L.recordExportPending) return;
    const repaint = () => { if (state.page === page && L.view === 'record') paint(page, 'view', viewHtml(lg)); };
    L.recordExportPending = true; L.recordExportErr = null; repaint();
    try {
      const records = []; let offset = 0, first = null;
      do {
        const data = await api('props-record', { sport: lg, download: '1', offset, as_of: first?.as_of, snapshot: first?.snapshot });
        if (!first) first = data;
        if (!Array.isArray(data.records) || data.offset !== offset || data.snapshot !== first.snapshot || data.total !== first.total || data.next_offset != null && !(data.next_offset > offset)) throw new Error('Incomplete prop record');
        records.push(...data.records); offset = data.next_offset;
        if (records.length > first.total || records.length > 10000) throw new Error('Unexpected prop record size');
      } while (offset != null);
      if (records.length !== first.total || !options.owner()) throw new Error('Incomplete prop record');
      const { offset: _offset, page_size: _size, next_offset: _next, ...metadata } = first;
      const url = host.URL.createObjectURL(new host.Blob([JSON.stringify({ ...metadata, exported_utc: new Date().toISOString(), records }, null, 2)], { type: 'application/json' }));
      const a = doc.createElement('a'); a.href = url; a.download = lg + '-prop-record.json'; a.click();
      host.setTimeout(() => host.URL.revokeObjectURL(url), 1000);
    } catch (err) { L.recordExportErr = err.detail || 'The full prop record could not be downloaded. Please try again.'; }
    finally { L.recordExportPending = false; repaint(); }
  }

  function sourcesHtml(s, lg) {
    const src = s.sources[lg];
    return '<div class="sp-sources">' + sourceCard(src, s.window.time_zone) + statList(s.stats[lg] || []) +
      modelCard(src) + teamModelCard(src) + '</div>';
  }

  function leagueHtml(s, lg) {
    const src = s.sources[lg], tz = s.window.time_zone;
    const name = leagueName(lg);
    const connected = src.state !== 'not_connected';
    const board = connected
      ? '<div class="sp-league-nav" data-sp-part="league-nav">' + leagueNav(lg) + '</div>' + (cardsFor(lg) ? cards.entryHtml() : '') + '<div data-sp-part="view">' + viewHtml(lg) + '</div>'
      : '<h3>Games</h3>' + emptyBox('No ' + name + ' games loaded yet.', escape(lg === 'nfl'
        ? 'The daily nflverse job has not written its first records yet.'
        : lg === 'mlb' ? 'The daily MLB Stats API job has not written its first records yet.'
        : lg === 'soccer' ? 'The daily ESPN soccer job has not written its first records yet.'
        : 'The daily hoopR job has not written its first records yet.'));
    const player = connected ? '<div class="sp-player-row" data-sp-part="player">' + playerPanelHtml(lg) + '</div>' : '';
    return dayStrip(s, dataChip(src, tz)) + '<div class="sp-grid"><div class="sp-board">' + board + '</div>' +
      (connected ? '' : sourcesHtml(s, lg)) + player + '</div>' +
      '<p class="sp-foot">Private research for the two owners. PrizePicks lines come from PropLine; ' + (lg === 'soccer' ? 'there is no free injury report for soccer.' : lg === 'mlb' ? 'player availability comes from ESPN when its injury report answers.' : 'player availability comes from ESPN.') + ' Nothing is placed and no AI model is called by this page.</p>';
  }

  // ---- Pick Builder: draft ---------------------------------------------------
  function blankDraft(keep) {
    return { legs: [], operator: (keep && keep.operator) || 'prizepicks', format: (keep && keep.format) || 'power', stake: keep && keep.stake > 0 ? keep.stake : 10, payouts: {}, parlayPrice: '', note: '' };
  }
  function draft() {
    if (state.draft) return state.draft;
    let d = null;
    try { d = JSON.parse(host.sessionStorage.getItem(DRAFT_KEY) || 'null'); } catch (_) {}
    state.draft = d && Array.isArray(d.legs) ? Object.assign(blankDraft(), d, { legs: d.legs.slice(0, MAX_PICKS), payouts: d.payouts && typeof d.payouts === 'object' ? d.payouts : {} }) : blankDraft();
    return state.draft;
  }
  function saveDraft() {
    validateCarriedPayout();
    try { host.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft())); } catch (_) {}
  }
  // A pick was taken out of the entry (or the entry was saved or cleared): the
  // "Added…" and "entry is full" notes on the league pages and the add forms
  // no longer hold, so they go, on pages painted earlier too.
  function dropAddedNotes() {
    Object.keys(state.leagues).forEach((k) => { state.leagues[k].propsMsg = ''; });
    pb.add.gbMsg = null;
    Object.keys(LEAGUE_PAGES).concat(BUILDER).forEach((page) => {
      const el = root(page);
      if (!el) return;
      el.querySelectorAll('[data-sp-props-msg]').forEach((n) => n.remove());
      el.querySelectorAll('[data-sp-pick-msg],[data-sp-part="tb-msg"],[data-sp-gb-msg]').forEach((n) => { n.textContent = ''; });
    });
  }
  function payoutSignature(d) {
    return JSON.stringify([d.operator, d.format, d.legs.map((l) => [l.sport, l.game_id, l.player_id, l.stat, l.side, l.threshold, l.offer_type || 'standard']).sort()]);
  }
  function validateCarriedPayout() {
    const d = draft(), q = d.payout_quote;
    if (q && (q.signature !== payoutSignature(d) || Date.parse(q.expires_utc) <= Date.now())) {
      d.payouts = {}; delete d.payout_quote;
      pb.evaluation = null;
      paint(BUILDER, 'payouts', payoutsHtml());
    }
  }
  // A shared link (?entry=...) from Claude or ChatGPT replaces the draft once,
  // then leaves the address bar. It never carries chances.
  function applyPrefill() {
    let raw = null;
    try { raw = new URLSearchParams(host.location.search).get('entry'); } catch (_) {}
    if (!raw) return;
    try {
      const u = new URL(host.location.href);
      u.searchParams.delete('entry');
      host.history.replaceState(host.history.state, '', u.pathname + u.search + u.hash);
    } catch (_) {}
    const decoded = options.decodePrefill ? options.decodePrefill(raw) : null;
    if (!decoded) { pb.prefill = 'bad'; return; }
    const d = blankDraft(draft());
    if (decoded.operator) d.operator = decoded.operator;
    d.format = decoded.format;
    if (decoded.stake) d.stake = decoded.stake;
    d.payouts = decoded.payouts;
    d.legs = decoded.legs.map((l) => Object.assign({}, l, { probability: null, probability_source: null, price: l.price > 1 ? decimalText(l.price) : '' },
      l.kind === 'team' ? { label: teamPickLabel(l) } : {}));
    if (d.format === 'parlay' && !d.legs.every((l) => priceOf(l.price)) && d.payouts[d.legs.length] > 1) d.parlayPrice = decimalText(d.payouts[d.legs.length]);
    const P = decoded.promo;
    d.promo = P ? Object.assign({ type: P.type }, P.boost_pct != null ? { boost_pct: P.boost_pct } : {}, P.max_boost != null ? { max_boost: P.max_boost } : {},
      P.conversion != null ? { conversion: Math.round(P.conversion * 1000) / 10 } : {}, P.max_bonus != null ? { max_bonus: P.max_bonus } : {}) : null;
    state.draft = d;
    saveDraft();
    pb.prefill = 'ok'; pb.evaluation = null; pb.msg = null;
  }
  function draftBody() {
    validateCarriedPayout();
    const d = draft(), n = d.legs.length, payouts = {};
    const parlay = d.format === 'parlay';
    if (parlay) {
      // Each pick's odds multiplied (the server does it) or one typed price.
      const one = priceOf(d.parlayPrice);
      if (!d.legs.every((l) => priceOf(l.price)) && one) payouts[n] = one.decimal;
    } else Object.keys(d.payouts || {}).forEach((k) => {
      const v = d.payouts[k];
      if (v === '' || v == null) return;
      if (d.format === 'power' ? Number(k) === n : Number(k) <= n) payouts[k] = Number(v);
    });
    const price = (l) => { const o = parlay ? priceOf(l.price) : null; return o ? o.decimal : null; };
    return {
      legs: d.legs.map((l) => isTeamPick(l)
        ? { kind: 'team', sport: l.sport, game_id: l.game_id, market: l.market, team: l.team, side: l.side, line: l.line, probability: l.probability, probability_source: l.probability_source, price: price(l) }
        : Object.assign({ sport: l.sport, player_id: l.player_id, game_id: l.game_id, stat: l.stat, side: l.side, threshold: l.threshold, probability: l.probability, probability_source: l.probability_source, price: price(l) },
          l.sport === 'nba' && typeof l.starting === 'boolean' ? { starting: l.starting } : {}, l.offer_type ? { offer_type: l.offer_type } : {},
          (l.offer_type === 'discount' || l.offer_type === 'guarantee') && l.normal_line != null && l.normal_line !== '' ? { normal_line: Number(l.normal_line) } : {})),
      operator: d.operator, format: d.format, stake: d.stake, payouts, note: d.note, promo: promoBody(d.promo),
    };
  }
  // The entry promo as the server takes it (the bonus conversion is typed
  // in cents per $1 of bonus, sent as 0 to 1).
  function promoBody(P) {
    if (!P || (P.type !== 'profit_boost' && P.type !== 'protected')) return null;
    const has = (k) => P[k] !== '' && P[k] != null;
    if (P.type === 'profit_boost') return Object.assign({ type: 'profit_boost', boost_pct: has('boost_pct') ? P.boost_pct : null }, has('max_boost') ? { max_boost: P.max_boost } : {});
    return Object.assign({ type: 'protected' }, has('conversion') ? { conversion: P.conversion / 100 } : {}, has('max_bonus') ? { max_bonus: P.max_bonus } : {});
  }
  function roiText(r) { return r == null ? '—' : (r > 0 ? '+' : r < 0 ? '−' : '') + (Math.abs(r) * 100).toFixed(1) + '%'; }
  function money(v) { return (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(2); }
  function signedMoney(v) { return (v > 0 ? '+$' : v < 0 ? '−$' : '$') + Math.abs(v).toFixed(2); }
  function pct(p) { return p == null ? '—' : (p * 100).toFixed(p > 0 && p < 0.1 ? 2 : 1) + '%'; }
  function joinList(xs) { return xs.length < 2 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]; }
  function sideWord(side) { return side === 'under' ? 'under' : 'over'; }
  function matchupText(m) { const p = String(m || '').split('@'); return p.length === 2 ? team(p[0]) + ' at ' + team(p[1]) : escape(m || ''); }

  // ---- Pick Builder: adding a pick -------------------------------------------
  // One form for both places a pick starts: a player on the NBA / NFL page, or
  // the Pick Builder's own player search. A pick attaches to the team's next
  // stored game that has not started.
  const lineHint = (v) => (typeof v === 'number' && v >= 0 ? String(Math.floor(v) + 0.5) : '24.5');
  function pickFormHtml(sport, P, where) {
    const g = P.next_game, name = P.player.name;
    if (!g) return '<p class="sp-muted">No upcoming game is stored for ' + escape(name) + '’s team yet, so a pick cannot be attached.</p>';
    const stats = (CATALOG[sport] || []).map((st) => st.id);
    // Start on the player's main stat (rushing yards for a running back),
    // the same one the charts open on, not the first stat in the list.
    const main = P.stats && P.games ? chartStat(P, {}, sport) : null;
    const first = stats.indexOf(main) >= 0 ? main : stats[0];
    // The line box hints a line near the player's last-10 average of the
    // chosen stat (not 24.5 for a quarterback's passing yards).
    const avgs = {};
    stats.forEach((st) => { const s = P.summaries && P.summaries[st], v = s ? (s.last10 != null ? s.last10 : s.average) : null; if (isNum(v)) avgs[st] = Math.round(v * 10) / 10; });
    return '<div class="sp-pickform" data-sp-pickform="' + escape(where) + '" data-sp-avgs="' + escape(JSON.stringify(avgs)) + '">' +
      '<p class="sp-pick-game">Next game: ' + team(g.away_team) + ' at ' + team(g.home_team) + ' · ' + (g.time_tbd ? escape(fmtDay(g.local_date)) + ', time TBD' : escape(fmtWhen(g.start_utc, zone()))) + '</p>' +
      '<div class="sp-pick-row">' +
      statSelectHtml('name="stat"', 'Stat', stats, first) +
      '<label class="sp-field"><span>Side</span><select name="side"><option value="over">Over</option><option value="under">Under</option></select></label>' +
      '<label class="sp-field sp-line-field"><span>Line</span><input name="line" type="number" min="0" max="1000" step="0.5" inputmode="decimal" placeholder="' + escape(lineHint(avgs[first])) + '"></label>' +
      '<button type="button" class="sp-btn" data-sp-addpick>' + (where === 'league' ? 'Add to Pick Builder' : 'Add to entry') + '</button></div>' +
      '<p class="sp-pick-msg" data-sp-pick-msg aria-live="polite"></p></div>';
  }
  function addPickFrom(form, P, sport) {
    const msg = form.querySelector('[data-sp-pick-msg]');
    const say = (html, bad) => { if (msg) { msg.innerHTML = html; msg.className = 'sp-pick-msg' + (bad ? ' sp-bad' : ''); } };
    const g = P && P.next_game;
    if (!g) return false;
    const stat = form.querySelector('[name="stat"]').value, side = form.querySelector('[name="side"]').value;
    const lineRaw = form.querySelector('[name="line"]').value, line = Number(lineRaw);
    if (lineRaw === '' || !Number.isFinite(line) || line < 0 || line > 1000 || Math.round(line * 2) !== line * 2) { say('Enter the line as a whole or half number, like 24.5.', true); return false; }
    const d = draft();
    if (d.legs.length >= MAX_PICKS) { say('An entry has at most 6 picks.', true); return false; }
    const clash = d.legs.find((l) => l.sport === sport && l.game_id === g.game_id && l.player_id === P.player.player_id && l.stat === stat);
    if (clash) { say('That player and stat is already in the entry.', true); return false; }
    d.legs.push({
      sport, player_id: P.player.player_id, player_name: P.player.name, team: P.player.team || null,
      game_id: g.game_id, matchup: g.away_team + '@' + g.home_team, game_start_utc: g.start_utc,
      stat, side, threshold: line, probability: null, probability_source: null,
    });
    d.payouts = {};
    saveDraft();
    form.querySelector('[name="line"]').value = '';
    const n = d.legs.length;
    say(where(form) === 'league'
      ? 'Added. The entry has ' + n + ' pick' + (n === 1 ? '' : 's') + '. <button type="button" class="sp-link" data-sp-goto="' + BUILDER + '">Open Pick Builder</button>'
      : 'Added as pick ' + n + '.');
    return true;
  }
  function where(form) { return form.getAttribute('data-sp-pickform'); }

  function addHtml() {
    const A = pb.add;
    const modes = '<div class="sp-seg" role="group" aria-label="Kind of pick">' + [['player', 'Player line'], ['game', 'Game bet']].map(([v, t]) =>
      '<button type="button" class="sp-seg-btn" data-sp-add-mode="' + v + '" aria-pressed="' + (A.mode === v ? 'true' : 'false') + '">' + t + '</button>').join('') + '</div>';
    const sport = '<label class="sp-field"><span>League</span><select data-sp-add-sport>' + ['nba', 'nfl', 'mlb', 'soccer'].map((x) => '<option value="' + x + '"' + (A.sport === x ? ' selected' : '') + '>' + (x === 'soccer' ? 'Soccer' : leagueName(x)) + '</option>').join('') + '</select></label>';
    if (A.mode === 'game') {
      return '<div class="sp-add">' + modes + '<div class="sp-add-row">' + sport + '</div>' +
        '<p class="sp-muted sp-add-hint">Who wins, the spread, win by X or more, the game total or one team’s points.</p>' +
        '<div data-sp-part="gb-add" aria-live="polite">' + gameAddHtml() + '</div></div>';
    }
    return '<div class="sp-add">' + modes + '<div class="sp-add-row">' + sport +
      '<label class="sp-find"><span>Player</span><input type="search" data-sp-add-search autocomplete="off" spellcheck="false" placeholder="Name, at least 2 letters" value="' + escape(A.query) + '"></label></div>' +
      '<div data-sp-part="add-results" aria-live="polite">' + addResultsHtml() + '</div>' +
      '<div data-sp-part="add-form">' + addFormHtml() + '</div></div>';
  }
  // ---- Pick Builder: adding a game bet ---------------------------------------
  // On a stored game that has not started. The model's chance shows as the
  // bet is typed (tbPrice, the page's copy of priceTeamBet).
  const gbState = () => pb.add.gb || (pb.add.gb = { market: 'moneyline', team: '', side: 'over', line: '' });
  function gameChoices() {
    const A = pb.add, B = A.board, now = Date.now();
    if (!B || B.sport !== A.sport) return [];
    const list = (B.games || []).slice();
    if (B.next_game && !list.some((g) => g.game_id === B.next_game.game_id)) list.push(B.next_game);
    return list.filter((g) => g.status === 'scheduled' && !(Date.parse(g.start_utc) <= now));
  }
  function loadAddBoard() {
    const A = pb.add, sport = A.sport, seq = ++A.boardSeq;
    A.boardErr = null;
    api('board', { sport, tz: zone() }).then((data) => { if (seq === A.boardSeq) A.board = Object.assign({ sport }, data); }, (err) => { if (seq === A.boardSeq) A.boardErr = err; })
      .then(() => { if (state.page === BUILDER && seq === A.boardSeq && A.mode === 'game') paint(BUILDER, 'gb-add', gameAddHtml()); });
  }
  function gameAddHtml() {
    const A = pb.add;
    if (A.boardErr) return errorBox(A.boardErr, 'add-board');
    if (!A.board || A.board.sport !== A.sport) return '<p class="sp-loading">Loading games…</p>';
    const games = gameChoices();
    if (!games.length) return '<p class="sp-muted">No ' + escape(leagueName(A.sport)) + ' game that has not started is stored yet.</p>';
    const opt = (g) => '<option value="' + escape(g.game_id) + '"' + (g.game_id === A.gameId ? ' selected' : '') + '>' + escape(String(g.away_team).toUpperCase() + ' at ' + String(g.home_team).toUpperCase() + ' · ' + (g.time_tbd ? fmtDay(g.local_date) + ', time TBD' : fmtWhen(g.start_utc, zone()))) + '</option>';
    return '<div class="sp-add-row"><label class="sp-field sp-gb-game"><span>Game</span><select data-sp-gb-game><option value="">Choose a game</option>' + games.map(opt).join('') + '</select></label></div>' +
      '<div data-sp-part="gb-form">' + gbFormHtml() + '</div>';
  }
  function gbFormHtml() {
    const A = pb.add;
    if (!A.gameId) return '';
    if (A.gameErr) return errorBox(A.gameErr, 'add-game');
    if (!A.game || A.game.game.game_id !== A.gameId) return '<p class="sp-loading">Loading the game…</p>';
    const g = A.game.game, fc = A.game.team_bets && A.game.team_bets.forecast, s = gbState();
    if (s.team !== g.home_team && s.team !== g.away_team && !(s.team === 'draw' && s.market === 'moneyline' && tbDraws(fc))) s.team = fc && fc.win && fc.win.away > fc.win.home ? g.away_team : g.home_team;
    const opt = (v, t, cur) => '<option value="' + escape(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + escape(t) + '</option>';
    const sel = (key, opts, cur, text) => '<label class="sp-field"><span>' + escape(text) + '</span><select data-sp-gb="' + key + '">' + opts.map(([v, t]) => opt(v, t, cur)).join('') + '</select></label>';
    const lineText = tbLineText(A.sport, s.market);
    const def = fc ? tbDefaultLine(fc, g, s, A.sport) : null;
    return '<div class="sp-tb-form">' + sel('market', TB_MARKETS, s.market, 'Bet') +
      (s.market !== 'total' ? sel('team', tbTeamChoices(g, fc, s.market), s.team, tbDraws(fc) && s.market === 'moneyline' ? 'Result' : 'Team') : '') +
      (s.market === 'total' || s.market === 'team_total' ? sel('side', [['over', 'Over'], ['under', 'Under']], s.side, 'Side') : s.market === 'win_by' ? sel('side', [['over', 'Yes'], ['under', 'No']], s.side, 'Wins by that much') : '') +
      (lineText ? '<label class="sp-field"><span>' + escape(lineText) + '</span><input type="number" step="' + (s.market === 'win_by' ? '1' : '0.5') + '"' + (s.market === 'spread' ? '' : ' inputmode="decimal"') + ' data-sp-gb="line" value="' + escape(s.line) + '" placeholder="' + escape(def == null ? '' : fv(def)) + '"></label>' : '') +
      '<button type="button" class="sp-btn" data-sp-gb-add>Add to entry</button></div>' +
      '<div class="sp-tb-result" data-sp-part="gb-result" aria-live="polite">' + gbResultHtml() + '</div>';
  }
  // The bet as typed, with an empty line read as the placeholder (the books'
  // line, else the model's number).
  function gbBet() {
    const A = pb.add, G = A.game, s = gbState();
    if (!G) return null;
    const g = G.game, fc = G.team_bets && G.team_bets.forecast;
    const def = fc ? tbDefaultLine(fc, g, s, A.sport) : null;
    const line = s.market === 'moneyline' ? null : s.line === '' ? def : Number(s.line);
    return { market: s.market, team: s.market === 'total' ? null : s.team, side: s.market === 'moneyline' || s.market === 'spread' ? 'over' : s.side, line };
  }
  function gbProblem(b) {
    if (b.market === 'moneyline') return null;
    const x = Number(b.line);
    if (b.line == null || !Number.isFinite(x)) return 'Type the line.';
    if (b.market === 'win_by') return Number.isInteger(x) && x >= 1 && x <= 60 ? null : 'Win by takes whole points from 1 to 60.';
    if (Math.round(x * 2) !== x * 2) return 'Use a whole or half number, like 7.5.';
    if (b.market === 'spread') return Math.abs(x) <= 60 ? null : 'The spread runs from −60 to 60.';
    return x > 0 && x <= 400 ? null : 'Type a total above 0.';
  }
  function gbResultHtml() {
    const A = pb.add, G = A.game, b = gbBet();
    if (!G || !b) return '';
    const msg = A.gbMsg ? '<p class="sp-pick-msg' + (A.gbMsg.bad ? ' sp-bad' : '') + '" data-sp-gb-msg>' + A.gbMsg.html + '</p>' : '';
    const bad = gbProblem(b);
    if (bad) return '<p class="sp-muted">' + escape(bad) + '</p>' + msg;
    const fc = G.team_bets && G.team_bets.forecast;
    if (!fc || !fc.pmf) return '<p class="sp-muted">' + escape(teamPickLabel(b)) + ': the team model has no forecast for this game, so type your own chance after adding it.</p>' + msg;
    const r = tbPrice(fc, G.game, Object.assign({}, b, { price: '' }));
    if (r.error) return '<p class="sp-muted">' + escape(r.error) + '</p>' + msg;
    const no = b.market === 'win_by' && b.side === 'under';
    const win = no ? r.lose : r.win, chance = no ? 1 - r.chance : r.chance;
    const check = ((G.team_bets.check || {}).markets || {})[b.market];
    return '<p class="sp-tb-big"><span>' + escape(teamPickLabel(b)) + '</span> <b>' + pct(win) + '</b> <small>fair odds ' + escape(fairOdds(chance)) + '</small> ' + tbBadge(check) + '</p>' +
      (r.push > 0.001 ? '<p class="sp-muted">Push (stake back) ' + pct(r.push) + ' of the time.</p>' : '') +
      (r.book != null && !no ? '<p class="sp-muted">Books, no vig: ' + pct(r.book) + '.</p>' : '') + msg;
  }
  function gbOpenGame(id) {
    const A = pb.add, sport = A.sport;
    A.gameId = id || null; A.game = null; A.gameErr = null; A.gbMsg = null;
    if (A.gb) A.gb.line = '';
    paint(BUILDER, 'gb-form', gbFormHtml());
    if (!id) return;
    api('game', { sport, id }).then((data) => { if (A.gameId === id) A.game = data; }, (err) => { if (A.gameId === id) A.gameErr = err; })
      .then(() => { if (state.page === BUILDER && A.gameId === id) paint(BUILDER, 'gb-form', gbFormHtml()); });
  }
  // Adds a game bet to the draft. Returns an error message, or null.
  function addTeamPick(sport, g, b) {
    const d = draft();
    if (!g || g.status !== 'scheduled' || Date.parse(g.start_utc) <= Date.now()) return 'This game has started.';
    if (d.legs.length >= MAX_PICKS) return 'An entry has at most 6 picks.';
    const bad = gbProblem(b);
    if (bad) return bad;
    const leg = { kind: 'team', sport, game_id: g.game_id, market: b.market, team: b.market === 'total' ? null : b.team, side: b.side, line: b.market === 'moneyline' ? null : Number(b.line),
      matchup: g.away_team + '@' + g.home_team, game_start_utc: g.start_utc, probability: null, probability_source: null, price: '' };
    leg.label = teamPickLabel(leg);
    const same = d.legs.find((l) => isTeamPick(l) && l.game_id === leg.game_id && l.market === leg.market && (l.team || null) === leg.team && l.side === leg.side && Number(l.line) === Number(leg.line));
    if (same) return 'That bet is already in the entry.';
    if (leg.market === 'moneyline' && d.legs.some((l) => isTeamPick(l) && l.game_id === leg.game_id && l.market === 'moneyline')) return 'Both teams to win cancel out.';
    const clash = d.legs.find((l) => neverBoth(l, leg));
    if (clash) return leg.label + ' and ' + (clash.label || teamPickLabel(clash)) + ' can never both win.';
    d.legs.push(leg);
    d.payouts = {};
    saveDraft();
    return null;
  }
  function gbAdd() {
    const A = pb.add, G = A.game, b = gbBet();
    if (!G || !b) return;
    const err = addTeamPick(A.sport, G.game, b);
    A.gbMsg = err ? { bad: true, html: escape(err) } : { html: 'Added as pick ' + draft().legs.length + '.' };
    if (!err) { pb.msg = null; pb.prefill = null; paintEntry(); scheduleEval(0); }
    paint(BUILDER, 'gb-result', gbResultHtml());
  }
  function addResultsHtml() {
    const A = pb.add;
    if (A.searchErr) return errorBox(A.searchErr, 'add-search');
    if (!A.results) return '';
    if (!A.results.players.length) return '<p class="sp-muted">No stored player matches “' + escape(A.query) + '”.</p>';
    return '<ul class="sp-results">' + A.results.players.map((p) =>
      '<li><button type="button" class="sp-link" data-sp-add-player="' + escape(p.player_id) + '">' + escape(p.name) + '</button> <span class="sp-muted">' +
      escape([p.position, p.team ? String(p.team).toUpperCase() : null].filter(Boolean).join(' · ')) + '</span></li>').join('') + '</ul>';
  }
  function addFormHtml() {
    const A = pb.add;
    if (!A.playerId) return '';
    if (A.playerErr) return errorBox(A.playerErr, 'add-player');
    if (!A.player) return '<p class="sp-loading">Loading player…</p>';
    return '<div class="sp-add-pick"><h4>' + escape(A.player.player.name) + ' <span>' + escape([A.player.player.position, A.player.player.team ? String(A.player.player.team).toUpperCase() : null].filter(Boolean).join(' · ')) + '</span></h4>' +
      pickFormHtml(A.sport, A.player, 'builder') + '</div>';
  }
  let addTimer = null;
  function addSearch(q) {
    const A = pb.add;
    A.query = q;
    host.clearTimeout(addTimer);
    if (q.trim().length < 2) { A.results = null; A.searchErr = null; paint(BUILDER, 'add-results', ''); return; }
    const sport = A.sport;
    addTimer = host.setTimeout(() => {
      api('players', { sport, q }).then((data) => { if (A.query === q && A.sport === sport) { A.results = data; A.searchErr = null; } }, (err) => { if (A.query === q) A.searchErr = err; })
        .then(() => { if (state.page === BUILDER && A.query === q) paint(BUILDER, 'add-results', addResultsHtml()); });
    }, 250);
  }
  function addOpenPlayer(id) {
    const A = pb.add, sport = A.sport;
    A.playerId = id; A.player = null; A.playerErr = null; A.results = null;
    paint(BUILDER, 'add-results', ''); paint(BUILDER, 'add-form', addFormHtml());
    api('player', { sport, id }).then((data) => { if (A.playerId === id) A.player = data; }, (err) => { if (A.playerId === id) A.playerErr = err; })
      .then(() => { if (state.page === BUILDER && A.playerId === id) paint(BUILDER, 'add-form', addFormHtml()); });
  }

  // ---- Pick Builder: the entry ---------------------------------------------------
  function evalLeg(i) {
    const ev = pb.evaluation, l = draft().legs[i], e = ev && ev.legs && ev.legs[i];
    if (!e || !l || e.game_id !== l.game_id || e.side !== l.side) return null;
    if (isTeamPick(l)) return e.kind === 'team' && e.market === l.market && (e.team || null) === (l.team || null) && (e.line == null ? l.line == null || l.line === '' : Number(e.line) === Number(l.line)) ? e : null;
    return e.kind !== 'team' && e.player_id === l.player_id && e.stat === l.stat && Number(e.threshold) === Number(l.threshold) ? e : null;
  }
  // A history rate can be copied only from 5+ games and only when it is not
  // 0% or 100%: a tiny or one-sided sample is shown, never offered as a chance.
  // It is the share of ALL the games that won, ties included: the entry's price
  // reads it as the chance to win, and a tie does not win.
  const MIN_RATE_GAMES = 5;
  function rateOf(c) {
    if (!c || c.games < MIN_RATE_GAMES || c.hits === 0 || c.hits === c.games) return null;
    return Math.min(99, Math.max(1, Math.round((c.hits / c.games) * 100)));
  }
  const rateTip = (c) => (c.pushes ? ' title="Won ' + c.hits + ' of all ' + c.games + ' games: a tie does not win"' : '');
  function modelReason(m, lg) {
    const r = m && m.reason;
    if (r === 'too_few_games') return 'Model: fewer than 5 stored games with this stat.';
    if (r === 'position') return 'Model: ' + (lg === 'nfl' ? 'passing yards are modeled for quarterbacks, receptions for receivers, tight ends and running backs.' : lg === 'soccer' ? 'saves are modeled for goalkeepers, the other stats for outfield players.' : 'not modeled for this player.');
    if (r === 'team') return 'Model: the player is not on either team in this game by the stored logs.';
    if (r === 'no_model') return 'Model: not fitted yet.';
    if (r === 'stat') return 'Model: no forecast for this stat; history only.';
    return 'Model: no forecast for this pick.';
  }
  function modelLineHtml(i, e) {
    const m = e.model;
    if (!m || m.status !== 'ok') return '<span class="sp-model-line sp-muted">' + escape(modelReason(m, e.sport)) + '</span>';
    // 2026-12-13: a stat the live record scores worse than a coin flip shows no model chance.
    if (m.chance_hidden) return '<span class="sp-model-line sp-muted">Model: forecast ' + escape(m.mean) + '. ' + escape(m.chance_hidden.note) + '</span>';
    const S = m.sensitivity || {};
    const push = m.push > 0 ? ' · push ' + pct(m.push) : '';
    return '<span class="sp-model-line">Model: <b>' + pct(m.probability) + '</b> ' + sideWord(e.side) + ' ' + escape(e.threshold) + push + ' ' + qualityBadge(m.quality) +
      ' · expects ' + escape(Number(m.mean).toFixed(1)) + ' (80% range ' + escape(m.low) + '–' + escape(m.high) + ') on ' + escape(m.expected_opportunity) + ' ' + escape(m.unit) +
      ' · ' + escape(m.unit) + ' 10% lower: ' + pct(S.opportunity_down_10) + ', 10% higher: ' + pct(S.opportunity_up_10) + '</span>' +
      modelCheckNoteHtml(m) +
      (m.probability > 0.005 && m.probability < 0.995 ? '<span class="sp-hist-use"><button type="button" class="sp-chip" data-sp-usemodel="' + i + '" data-prob="' + escape(m.probability) + '">Use ' + Math.round(m.probability * 100) + '% (model)</button></span>' : '');
  }
  // How calls near this chance did in testing, and the early-season miss.
  // Shown only when they say something: a gap of 5+ points, or a miss of 5%+
  // of the forecast.
  function modelCheckNoteHtml(m) {
    const out = [];
    const t = m.tested;
    if (t && Math.abs(t.said - t.hit) >= 0.05) out.push('In testing, calls near ' + pct(t.said) + ' hit ' + pct(t.hit) + ' (' + t.games + ' games).');
    const rl = m.real_lines_check;
    if (rl && rl.trailing) out.push('At ' + rl.n + ' real PrizePicks lines this stat’s chances scored no better than a coin flip (' + escape(rl.model_brier) + ' vs ' + escape(rl.coin_flip_brier) + (rl.final ? '' : ', provisional') + '); lean on the books’ price.');
    const es = m.early_season;
    if (es && es.tested_miss != null && m.mean > 0 && Math.abs(es.tested_miss) >= 0.05 * m.mean) {
      out.push('Early season (' + es.games_this_season + ' game' + (es.games_this_season === 1 ? '' : 's') + ' this year): forecasts this early ran ' + escape(Math.abs(es.tested_miss)) + (es.tested_miss > 0 ? ' high' : ' low') + ' on average.');
    }
    return out.length ? '<span class="sp-model-line sp-model-warn">' + out.join(' ') + '</span>' : '';
  }
  // The pick's last ten games against its own line: green would have won,
  // red would have lost (for an under, a game below the line is a win).
  function legChartHtml(e, what) {
    const r = (e.recent || []).slice().reverse();
    if (r.length < 2) return '';
    const t = Number(e.threshold), W = 200, H = 44, slot = W / 10, n = r.length;
    const vals = r.map((x) => x.value);
    const lo = Math.min(0, t, ...vals) * 1.08, hi = Math.max(...vals, t, 1) * 1.08;
    const y = (v) => 2 + ((hi - v) / (hi - lo)) * (H - 4);
    const res = (v) => (v === t ? 'is-at' : (e.side === 'under' ? v < t : v > t) ? 'is-over' : 'is-under');
    const word = { 'is-at': 'push', 'is-over': 'would have won', 'is-under': 'would have lost' };
    const hov = [];
    const bars = r.map((x, i) => {
      const cx = W - (n - i - 0.5) * slot, top = Math.min(y(x.value), y(0));
      hov.push({ x: cx, y: top, label: fmtDay(x.date) + ' ' + String(x.date).slice(0, 4) + ' · ' + (x.home ? 'vs ' : '@ ') + String(x.opponent).toUpperCase() + '\n' + fv(x.value) + ' ' + label(e.stat || '').toLowerCase() + ' · ' + sideWord(e.side) + ' ' + fv(t) + ' · ' + word[res(x.value)] });
      return '<rect class="sp-bar ' + res(x.value) + '" x="' + (cx - slot / 2 + 2).toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + (slot - 4).toFixed(1) + '" height="' + Math.max(1.5, Math.abs(y(x.value) - y(0))).toFixed(1) + '" rx="1.5"/>';
    }).join('');
    const won = r.filter((x) => res(x.value) === 'is-over').length, tied = r.filter((x) => x.value === t).length;
    return '<span class="sp-leg-chart"><svg class="sp-legspark" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + escape('Last ' + n + ' games, oldest first: ' + vals.join(', ') + '; line ' + fv(t)) + '"' + hoverAttr(hov) + '>' + bars +
      '<line class="sp-ch-ref" x1="0" x2="' + W + '" y1="' + y(t).toFixed(1) + '" y2="' + y(t).toFixed(1) + '"/></svg>' +
      '<small>' + (what ? escape(what) + ': ' : 'Last ' + n + ' against ' + escape(sideWord(e.side)) + ' ' + escape(fv(t)) + ': ') + '<b>' + won + ' of ' + (n - tied) + '</b> would have won (green)' + (tied ? ', ' + tiesN(tied) + ' left out' : '') + '.</small></span>';
  }
  // Last 20 / last 50 only when there are more games than the smaller window
  // (an older saved entry has neither).
  function deeper(h) {
    const c = (name, x) => name + ' <b>' + hitText(x) + '</b>' + tiesText(x.pushes);
    return (h.last20 && h.last20.games > 10 ? ' · ' + c('last 20', h.last20) : '') + (h.last50 && h.last50.games > 20 ? ' · ' + c('last 50', h.last50) : '');
  }
  function histHtml(i) {
    const e = evalLeg(i);
    if (!e) return pb.evalErr ? '' : '<span class="sp-muted">Checking history…</span>';
    if (e.kind === 'team') return teamHistHtml(i, e);
    const h = e.history;
    if (!h.all.games) return '<span class="sp-muted">No stored games before this one.</span>' + promoLineHtml(i, e) + modelLineHtml(i, e) + legAvailHtml(e);
    // The 95% range of the hit rate (decided games only) as a hover note.
    const c = (name, x) => name + ' <b' + (x.range ? ' title="' + escape('Likely true rate ' + pct(x.range.low) + ' to ' + pct(x.range.high) + ' (95% range from ' + (x.games - x.pushes) + ' decided games)') + '"' : '') + '>' + hitText(x) + '</b>' + tiesText(x.pushes);
    const rangeAll = h.all.range && h.all.games >= 5 ? '<span class="sp-muted sp-hist-range">All stored: likely ' + pct(h.all.range.low) + '–' + pct(h.all.range.high) + ' (95% range; few games make it wide).</span>' : '';
    const use = (key, name) => { const r = rateOf(h[key]); return r == null ? '' : '<button type="button" class="sp-chip" data-sp-usehist="' + i + '" data-rate="' + r + '"' + rateTip(h[key]) + '>Use ' + r + '% (' + name + ')</button>'; };
    const uses = use('last10', 'last 10') + use('all', 'all stored');
    return legChartHtml(e) + '<span class="sp-hist-line">Cleared ' + sideWord(e.side) + ' ' + escape(e.threshold) + ' before this game: ' + c('last 5', h.last5) + ' · ' + c('last 10', h.last10) + deeper(h) + ' · ' + c('all stored', h.all) + '</span>' + rangeAll +
      (uses ? '<span class="sp-hist-use">' + uses + '</span>' : h.all.games < MIN_RATE_GAMES ? '<span class="sp-muted">Too few games to copy a rate.</span>' : '') + promoLineHtml(i, e) + modelLineHtml(i, e) + legAvailHtml(e);
  }
  // A promo line's measured hit rate (lib/sports/promo.mjs): how often real
  // lines that much lower were cleared, or how often players with this
  // forecast who played recorded none. The model's curve is beside it.
  function promoLineHtml(i, e) {
    const P = e.promo_line;
    if (!P) return '';
    if (P.chance == null) return '<span class="sp-model-line sp-muted">Promo line: ' + escape(P.reason || 'no measured rate yet') + '.</span>';
    const stat = escape(label(e.stat).toLowerCase());
    const what = e.offer_type === 'guarantee'
      ? 'players with a forecast like this who played recorded at least one ' + stat + ' <b>' + pct(P.chance) + '</b> of the time' + (P.model_zero_rate != null ? ' (the model’s curve says ' + pct(1 - P.model_zero_rate) + ')' : '') +
        (P.at_normal_line != null ? '; a normal line this size clears ' + pct(P.at_normal_line) : '')
      : 'real ' + stat + ' lines like this one cleared ' + escape(P.discount_pct) + '% lower <b>' + pct(P.chance) + '</b> of the time, against ' + pct(P.at_normal_line) + ' at the line itself';
    const range = P.range ? ' (likely ' + pct(P.range.low) + '–' + pct(P.range.high) + ', ' + Number(P.n).toLocaleString('en-US') + ' games)' : '';
    return '<span class="sp-model-line">Measured: ' + what + range + '. It describes past lines, not this player’s matchup.</span>' +
      (P.chance > 0 && P.chance < 1 ? '<span class="sp-hist-use"><button type="button" class="sp-chip" data-sp-usemeasured="' + i + '" data-prob="' + escape(P.chance) + '">Use ' + chanceText(P.chance) + '% (measured)</button></span>' : '');
  }
  // The injury report for one pick (NBA, when the report could be read) and
  // the teammates-out lift in its forecast.
  function legAvailHtml(e) {
    const a = e.availability, m = e.model && e.model.status === 'ok' ? e.model : null, out = [];
    if (a && (a.out || a.unsure)) {
      // ESPN's listing and, NFL, the official report or roster status: say
      // which one flagged the player (ESPN may list him as not listed).
      const espn = a.state === 'ok' && a.status && a.status !== 'not listed' ? 'ESPN lists ' + escape(a.status) + (a.detail ? ' (' + escape(a.detail) + ')' : '') + '.' : '';
      const why = [espn, officialHtml(a).trim()].filter(Boolean).join(' ');
      out.push('<span class="sp-model-line sp-model-warn">Injury report: ' + (why || 'listed.') + ' ' + (a.out ? 'If the player does not play, most apps remove the pick.' : 'Check again before the game.') + '</span>');
    }
    const pw = m && m.player_width;
    if (pw && pw.here !== 1 && isNum(pw.over) && isNum(pw.league_over)) {
      const under = e.side === 'under', mine = under ? 1 - pw.over : pw.over, lg = under ? 1 - pw.league_over : pw.league_over;
      out.push('<span class="sp-model-line" data-sp-leg-width>Far from his forecast: his results swing \u00d7' + escape(pw.factor) + ' the league’s spread around our forecasts (last ' + escape(pw.games) + ' games), so ' + pct(mine) + ' instead of ' + pct(lg) + '.</span>');
    }
    if (m && m.teammates_out && m.teammates_out.applied) out.push('<span class="sp-model-line">Regular teammates listed out (about ' + num(Math.round(m.teammates_out.minutes)) + ' usual minutes): the forecast is raised \u00d7' + escape(m.teammates_out.factor) + '.</span>');
    if (m && m.return_from_absence) out.push('<span class="sp-model-line">First game back after missing ' + escape(m.return_from_absence.games_missed) + ' of the team’s games' + (m.return_from_absence.applied ? ': the forecast is moved \u00d7' + escape(m.return_from_absence.factor) + '.' : '. Shown only; no change passed the model check for this stat.') + '</span>');
    if (m && m.rest) out.push('<span class="sp-model-line">' + (m.rest.short_week ? 'Short week' : 'Rested') + ' (' + escape(m.rest.days) + ' days since the last game)' + (m.rest.applied ? ': the forecast is moved \u00d7' + escape(m.rest.factor) + '.' : '. Shown only; no change passed the model check for this stat.') + '</span>');
    if (m && m.vacated) out.push('<span class="sp-model-line">Regulars listed out' + (m.vacated.players && m.vacated.players.length ? ' (' + m.vacated.players.map(escape).join(', ') + ')' : '') + ' hold ' + Math.round(m.vacated.targets_share * 100) + '% of the team’s targets and ' + Math.round(m.vacated.carries_share * 100) + '% of its carries' + (m.vacated.applied ? ': the forecast is moved \u00d7' + escape(m.vacated.factor) + '.' : '. Shown only; no change passed the model check for this stat.') + '</span>');
    if (m && m.redistributed) out.push('<span class="sp-model-line" data-sp-handed>' + handedText(m.redistributed) + '</span>');
    if (m && m.starts_only) out.push('<span class="sp-model-line" data-sp-starts-only>' + startsText(m.starts_only) + '</span>');
    const lu = m && m.lineup;
    if (lu && lu.applied && lu.factor !== 1) out.push('<span class="sp-model-line">' + (lu.starting ? 'Starts tonight' : 'Comes off the bench tonight') + (lu.usual_start_share != null ? ' (started ' + Math.round(lu.usual_start_share * 100) + '% of the last 10 games)' : '') + ': the forecast is moved \u00d7' + escape(lu.factor) + '.</span>');
    else if (lu && lu.starting == null && lu.usual_start_share >= 0.8) out.push('<span class="sp-model-line">Usually starts (' + Math.round(lu.usual_start_share * 100) + '% of the last 10 games). The forecast assumes the usual role; if the lineup shows this player coming off the bench, set Starting to “Off the bench”.</span>');
    if (m && m.game_lines) out.push('<span class="sp-model-line">Game total ' + escape(m.game_lines.total) + ', this team’s implied total ' + escape(m.game_lines.team_total) +
      (m.game_lines.applied ? ' (in the forecast).' : ' (shown only; not used for this stat’s forecast).') + '</span>');
    if (m && m.team_context) {
      const t = m.team_context, applied = [];
      if (t.efficiency?.applied) applied.push('efficiency ×' + escape(t.efficiency.factor));
      if (t.pace_adjustment?.applied) applied.push('pace ×' + escape(t.pace_adjustment.factor));
      out.push('<span class="sp-model-line">' + teamContextText(t) + ' ' + (applied.length ? 'Forecast adjustment: ' + applied.join(', ') + '.' : 'Context only; no adjustment passed the model check.') + '</span>');
    }
    return out.join('');
  }
  const SOURCE_TEXT = { history: 'from history', model: 'from model', book: 'from books', measured: 'measured', owner: 'typed' };
  // A chance as the box shows it: whole percents, one decimal near 0 or 100
  // (a Guarantee line at 99.6%).
  function chanceText(p) { const v = p * 100; if (v >= 1 && v <= 99) return String(Math.round(v)); const t = Math.round(v * 10) / 10; return String(t % 1 ? t.toFixed(1) : t); }
  // The chance box and, for a parlay, the pick's own odds.
  function legChanceHtml(l, i) {
    const parlay = draft().format === 'parlay';
    return '<label class="sp-chance"><span>Your chance</span><input data-sp-leg-chance type="number" min="0.1" max="99.9" step="0.1" inputmode="decimal" value="' + (l.probability != null ? chanceText(l.probability) : '') + '" aria-label="Your chance for pick ' + (i + 1) + ', percent"><i>%</i></label>' +
      '<span class="sp-src" data-sp-src>' + (SOURCE_TEXT[l.probability_source] || (l.probability != null ? 'typed' : '')) + '</span>' +
      (parlay ? '<label class="sp-field sp-price-field"><span>Odds</span><input data-sp-leg-price type="text" maxlength="12" autocomplete="off" spellcheck="false" value="' + escape(l.price || '') + '" placeholder="−110" aria-label="Odds for pick ' + (i + 1) + ': American, decimal or cents"></label>' +
        '<span class="sp-price-note" data-sp-price-note="' + i + '">' + legPriceNoteHtml(i) + '</span>' : '');
  }
  // What a typed price means: its three forms, and against the chance used,
  // the pick's fair odds and edge (from the last check).
  function legPriceNoteHtml(i) {
    const l = draft().legs[i];
    if (!l || l.price == null || l.price === '') return '';
    const o = priceOf(l.price);
    if (!o) return '<span class="sp-bad">Type odds like −110, +150, 1.91 or 62¢.</span>';
    const e = evalLeg(i), O = e && e.odds;
    let out = oddsText(o);
    if (O && O.edge != null && O.price && Math.abs(O.price.decimal - o.decimal) < 1e-3) {
      out += ' · fair ' + escape(amText(O.fair && O.fair.american)) + ' · edge <b class="' + (O.edge > 0 ? 'sp-pos' : O.edge < 0 ? 'sp-neg' : '') + '">' + (O.edge > 0 ? '+' : O.edge < 0 ? '−' : '') + (Math.abs(O.edge) * 100).toFixed(1) + '%</b>';
    }
    return out;
  }
  function legHtml(l, i) {
    if (isTeamPick(l)) return teamLegHtml(l, i);
    const nameShown = l.player_name || l.player_id, ms = milestone(l.side, l.threshold);
    return '<li class="sp-leg" data-sp-leg="' + i + '"><div class="sp-leg-head"><span class="sp-leg-name"><i>' + (i + 1) + '</i>' + escape(nameShown) +
      (l.team ? ' <span>' + team(l.team) + '</span>' : '') + (OFFER_TEXT[l.offer_type] ? ' ' + lineBadge(l.offer_type) : '') + '</span>' +
      '<button type="button" class="sp-close" data-sp-remove="' + i + '" aria-label="Remove pick ' + (i + 1) + '">×</button></div>' +
      '<p class="sp-leg-game">' + escape(l.sport === 'soccer' ? 'Soccer' : leagueName(l.sport)) + ' · ' + (l.matchup ? matchupText(l.matchup) : 'game ' + escape(l.game_id)) + (l.game_start_utc ? ' · ' + escape(fmtWhen(l.game_start_utc, zone())) : '') + '</p>' +
      '<div class="sp-leg-line"><span class="sp-leg-stat">' + escape(label(l.stat)) + '</span>' +
      '<select data-sp-leg-side aria-label="Over or under for pick ' + (i + 1) + '"><option value="over"' + (l.side === 'over' ? ' selected' : '') + '>Over</option><option value="under"' + (l.side === 'under' ? ' selected' : '') + (OFFER_TEXT[l.offer_type] ? ' disabled' : '') + '>Under</option></select>' +
      '<input data-sp-leg-line type="number" min="0" max="1000" step="0.5" inputmode="decimal" value="' + escape(l.threshold) + '" aria-label="Line for pick ' + (i + 1) + '">' +
      '<span class="sp-ms" data-sp-ms title="How Kalshi names this line">' + (ms ? escape(ms) : '') + '</span>' +
      legChanceHtml(l, i) + legStartHtml(l, i) + legOfferHtml(l, i) + '</div>' +
      '<div class="sp-hist" data-sp-hist="' + i + '">' + histHtml(i) + '</div></li>';
  }
  // The pick's line type: normal, a Goblin (the green icon: a lower line
  // that pays less) or a Demon (the red icon: a higher line that pays more),
  // both More only, or a promo line (a discounted Taco / Flash Sale line, or
  // the 0.5 Guarantee) with the player's normal line, so the measured rate
  // and the comparison can be read. Same labels and icons as
  // lib/sports/line-types.mjs.
  const OFFER_TEXT = { goblin: 'Goblin', demon: 'Demon', discount: 'Discount', guarantee: 'Guarantee' };
  const LINE_ICON = { goblin: '👺', demon: '😈' };
  const LINE_TIP = { goblin: 'Goblin: a lower line that pays less (More only)', demon: 'Demon: a higher line that pays more (More only)', discount: 'Discount: a promo line below the normal line', guarantee: 'Guarantee: the 0.5 promo line' };
  function lineBadge(offer) {
    if (!OFFER_TEXT[offer]) return '';
    return '<span class="sp-lt sp-lt-' + offer + '" title="' + LINE_TIP[offer] + '">' + (LINE_ICON[offer] ? '<span class="sp-lt-icon" aria-hidden="true">' + LINE_ICON[offer] + '</span>' : '') + OFFER_TEXT[offer] + '</span>';
  }
  function legOfferHtml(l, i) {
    const cur = l.offer_type || 'standard';
    const opt = (v, t) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + t + '</option>';
    const promoLine = cur === 'discount' || cur === 'guarantee';
    return '<label class="sp-field sp-start-field"><span>Line</span><select data-sp-leg-offer aria-label="Line type for pick ' + (i + 1) + '">' +
      opt('standard', 'Normal') + opt('goblin', '👺 Goblin (lower line)') + opt('demon', '😈 Demon (higher line)') + opt('discount', 'Discount (Taco, Flash Sale)') + opt('guarantee', 'Guarantee (0.5)') + '</select></label>' +
      (promoLine ? '<label class="sp-field sp-start-field"><span>Normal line</span><input data-sp-leg-normal type="number" min="0" max="1000" step="0.5" inputmode="decimal" value="' + escape(l.normal_line == null ? '' : l.normal_line) + '" aria-label="Normal line for pick ' + (i + 1) + '"></label>' : '');
  }
  // NBA: whether the player starts tonight, when known (the model's lineup
  // input). Unknown leaves the forecast on his usual role.
  function legStartHtml(l, i) {
    if (l.sport !== 'nba') return '';
    const cur = l.starting === true ? 'yes' : l.starting === false ? 'no' : '';
    const opt = (v, t) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + t + '</option>';
    return '<label class="sp-field sp-start-field"><span>Starting</span><select data-sp-leg-start aria-label="Does pick ' + (i + 1) + '’s player start tonight">' +
      opt('', 'Not known') + opt('yes', 'Starts') + opt('no', 'Off the bench') + '</select></label>';
  }
  // A game bet in the entry: the bet, its line and side, the chance and the
  // team's own record against the same line this season.
  function teamLegHtml(l, i) {
    const m = l.market, opt = (v, t, cur) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + t + '</option>';
    const side = m === 'total' || m === 'team_total'
      ? '<select data-sp-leg-side aria-label="Over or under for pick ' + (i + 1) + '">' + opt('over', 'Over', l.side) + opt('under', 'Under', l.side) + '</select>'
      : m === 'win_by' ? '<select data-sp-leg-side aria-label="Yes or no for pick ' + (i + 1) + '">' + opt('over', 'Yes', l.side) + opt('under', 'No', l.side) + '</select>' : '';
    const step = m === 'win_by' ? '1' : '0.5', min = m === 'spread' ? '-60' : m === 'win_by' ? '1' : '0.5', max = m === 'total' || m === 'team_total' ? '400' : '60';
    // No decimal keypad for a spread: phones' decimal pads have no minus sign.
    const line = m === 'moneyline' ? '' : '<input data-sp-leg-tline type="number" min="' + min + '" max="' + max + '" step="' + step + '"' + (m === 'spread' ? '' : ' inputmode="decimal"') + ' value="' + escape(l.line) + '" aria-label="' + (m === 'spread' ? 'Spread' : m === 'win_by' ? 'Points' : 'Line') + ' for pick ' + (i + 1) + '">';
    return '<li class="sp-leg sp-leg-team" data-sp-leg="' + i + '"><div class="sp-leg-head"><span class="sp-leg-name"><i>' + (i + 1) + '</i><span data-sp-tlabel>' + escape(l.label || teamPickLabel(l)) + '</span>' + (m === 'moneyline' ? '' : ' <span>' + escape(TB_NAME[m] || 'Game bet') + '</span>') + '</span>' +
      '<button type="button" class="sp-close" data-sp-remove="' + i + '" aria-label="Remove pick ' + (i + 1) + '">×</button></div>' +
      '<p class="sp-leg-game">' + escape(l.sport === 'soccer' ? 'Soccer' : leagueName(l.sport)) + ' · ' + (l.matchup ? matchupText(l.matchup) : 'game ' + escape(l.game_id)) + (l.game_start_utc ? ' · ' + escape(fmtWhen(l.game_start_utc, zone())) : '') + '</p>' +
      '<div class="sp-leg-line"><span class="sp-leg-stat">' + escape(m === 'spread' ? 'Spread' : m === 'win_by' ? 'Win by' : m === 'moneyline' ? 'Winner' : 'Points') + '</span>' + side + line +
      legChanceHtml(l, i) + '</div>' +
      '<div class="sp-hist" data-sp-hist="' + i + '">' + histHtml(i) + '</div></li>';
  }
  const TEAM_REASON = { no_model: 'the team game model is not fitted yet', started: 'the game has started', bet: 'this bet cannot be priced', team: 'no forecast for this game' };
  function teamHistHtml(i, e) {
    const l = draft().legs[i], h = e.history, m = e.model, T = String(l.team || '').toUpperCase();
    const subject = l.market === 'total' ? 'Both teams’ last ' + (e.recent || []).length + ' game totals' : l.market === 'team_total' ? T + '’s last ' + (e.recent || []).length + ' scores' : T + '’s last ' + (e.recent || []).length + ' margins';
    const chart = e.chart ? legChartHtml({ recent: e.recent, threshold: e.chart.threshold, side: e.chart.side }, subject) : '';
    const c = (name, x) => name + ' <b>' + hitText(x) + '</b>' + tiesText(x.pushes);
    const hist = h && h.all.games ? '<span class="sp-hist-line">This bet in ' + (l.market === 'total' ? 'their' : T + '’s') + ' games this season: ' + c('last 5', h.last5) + ' · ' + c('last 10', h.last10) + deeper(h) + ' · ' + c('all', h.all) + '</span>' : '<span class="sp-muted">No finished games this season yet.</span>';
    const r10 = h ? rateOf(h.last10) : null, rAll = h ? rateOf(h.all) : null;
    const uses = (r10 != null ? '<button type="button" class="sp-chip" data-sp-usehist="' + i + '" data-rate="' + r10 + '"' + rateTip(h.last10) + '>Use ' + r10 + '% (last 10)</button>' : '') +
      (rAll != null ? '<button type="button" class="sp-chip" data-sp-usehist="' + i + '" data-rate="' + rAll + '"' + rateTip(h.all) + '>Use ' + rAll + '% (season)</button>' : '');
    let model;
    if (!m || m.status !== 'ok') model = '<span class="sp-model-line sp-muted">Model: ' + escape(TEAM_REASON[m && m.reason] || 'no forecast for this bet') + '.</span>';
    else {
      const bookWin = m.book_chance != null ? m.book_chance * (1 - (m.push || 0)) : null;
      model = '<span class="sp-model-line">Model: <b>' + pct(m.probability) + '</b> wins' + (m.push > 0.001 ? ' · push ' + pct(m.push) + ' (stake back)' : '') + ' · fair odds ' + escape(amText(m.fair_american)) + ' ' + tbBadge(m.check) +
        (m.expected ? ' · expects ' + team(e.away_team) + ' ' + escape(Number(m.expected.away_points).toFixed(1)) + ', ' + team(e.home_team) + ' ' + escape(Number(m.expected.home_points).toFixed(1)) : '') + '</span>' +
        (m.book_chance != null ? '<span class="sp-model-line">Books, no vig: <b>' + pct(m.book_chance) + '</b>' + (m.push > 0.001 ? ' (pushes left out)' : '') +
          (m.gap != null && Math.abs(m.gap) >= 0.05 ? ' <span class="sp-model-warn">The model is ' + (Math.abs(m.gap) * 100).toFixed(1) + ' points ' + (m.gap > 0 ? 'higher' : 'lower') + '; a gap this big usually means news the model cannot see.</span>' : '') + '</span>' : '') +
        '<span class="sp-hist-use">' + (m.probability > 0.005 && m.probability < 0.995 ? '<button type="button" class="sp-chip" data-sp-usemodel="' + i + '" data-prob="' + escape(m.probability) + '">Use ' + Math.round(m.probability * 100) + '% (model)</button>' : '') +
        (bookWin > 0.005 && bookWin < 0.995 ? '<button type="button" class="sp-chip" data-sp-usebook="' + i + '" data-prob="' + escape(Math.round(bookWin * 10000) / 10000) + '">Use ' + Math.round(bookWin * 100) + '% (books)</button>' : '') + '</span>';
    }
    return chart + hist + (uses ? '<span class="sp-hist-use">' + uses + '</span>' : '') + model;
  }
  function legsHtml() {
    const d = draft();
    const banner = pb.prefill === 'ok' ? '<p class="sp-banner">Filled in from a shared link. Check every pick, line and payout against your app before saving.</p>'
      : pb.prefill === 'bad' ? '<p class="sp-banner sp-bad">The shared link could not be read, so nothing was filled in.</p>' : '';
    if (!d.legs.length) return banner + emptyBox('No picks yet.', 'Add 1 to 6 player lines or game bets above, or from the NBA and NFL pages.');
    return banner + '<ol class="sp-legs">' + d.legs.map(legHtml).join('') + '</ol>' + '<div data-sp-part="use-all">' + useAllHtml() + '</div>' +
      '<p class="sp-note">History rates show how often the player (or, for a game bet, the team) cleared this line in stored games; they ignore minutes, opponent and role. Game bets are priced by the team game model, whose check is on the NBA and NFL pages. The model reads minutes or targets, the opponent and home or away, and is checked on past games (see the Model check on the NBA and NFL pages). A pick whose player is listed Out, Doubtful or Questionable on the latest ESPN injury report says so, and for NBA the model counts regular teammates listed out; neither reads news. NBA picks take a confirmed lineup only when you set Starting (a usual starter coming off the bench is forecast lower). The chance you enter is yours.</p>';
  }
  function useAllHtml() {
    const d = draft(), ready = d.legs.filter((l, i) => { const e = evalLeg(i); return e && e.model && e.model.status === 'ok'; }).length;
    return ready > 1 ? '<button type="button" class="sp-btn" data-sp-usemodel-all>Use the model’s chance for ' + (ready === d.legs.length ? 'every pick' : 'the ' + ready + ' picks it covers') + '</button>' : '';
  }
  function settingsHtml() {
    const d = draft();
    const opt = (v, text, cur) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + text + '</option>';
    return '<div class="sp-settings">' +
      '<label class="sp-field"><span>App</span><select data-sp-operator>' + Object.keys(OPERATOR_NAMES).map((k) => opt(k, OPERATOR_NAMES[k], d.operator)).join('') + '</select></label>' +
      '<label class="sp-field"><span>Entry type</span><select data-sp-format>' + opt('power', 'Power: every pick must hit', d.format) + opt('flex', 'Flex: pays with some misses', d.format) + opt('parlay', 'Parlay: odds on each bet (sportsbook, Kalshi)', d.format) + '</select></label>' +
      '<label class="sp-field"><span>Paper stake</span><span class="sp-money"><i>$</i><input data-sp-stake type="number" min="0.01" max="100000" step="0.01" inputmode="decimal" value="' + escape(d.stake) + '"></span></label></div>' + promoBoxHtml();
  }
  // The entry promo the app shows: a profit boost, or a protected play whose
  // net loss comes back as bonus credit.
  function promoBoxHtml() {
    const d = draft(), P = d.promo || {}, type = P.type || 'none';
    const opt = (v, t) => '<option value="' + v + '"' + (v === type ? ' selected' : '') + '>' + t + '</option>';
    const field = (key, name, pre, post, attrs) => '<label class="sp-field"><span>' + name + '</span><span class="sp-money">' + (pre ? '<i>' + pre + '</i>' : '') +
      '<input data-sp-promo-field="' + key + '" type="number" ' + attrs + ' inputmode="decimal" value="' + escape(P[key] == null ? '' : P[key]) + '">' + (post ? '<i>' + post + '</i>' : '') + '</span></label>';
    const fields = type === 'profit_boost' ? field('boost_pct', 'Boost', '', '%', 'min="1" max="500" step="1"') + field('max_boost', 'Most extra profit (optional)', '$', '', 'min="0.01" max="100000" step="0.01"')
      : type === 'protected' ? field('conversion', '$1 of bonus is worth', '', '¢', 'min="0" max="100" step="1" placeholder="40"') + field('max_bonus', 'Most bonus (optional)', '$', '', 'min="0.01" max="100000" step="0.01"') : '';
    const note = type === 'profit_boost' ? 'The boost raises the profit above your stake (a 50% boost turns 6× into 8.5×); a loss is unchanged.'
      : type === 'protected' ? 'A net loss comes back as bonus credit, not cash. Enter how much $1 of that credit is worth to you once played through (40¢ if you leave it empty).' : '';
    return '<div class="sp-settings sp-promo-box"><label class="sp-field"><span>Promo</span><select data-sp-promo-type>' + opt('none', 'None') + opt('profit_boost', 'Profit boost') + opt('protected', 'Protected (loss back as bonus)') + '</select></label>' + fields + '</div>' +
      (note ? '<p class="sp-note">' + escape(note) + '</p>' : '');
  }
  function payoutsHtml() {
    validateCarriedPayout();
    const d = draft(), n = d.legs.length;
    if (!n) return '';
    if (d.format === 'parlay') return parlayHtml();
    const ks = d.format === 'power' ? [n] : [n, n - 1, n - 2].filter((k) => k >= 1);
    return '<div class="sp-payouts"><p class="sp-label">Payout from your app</p><div class="sp-payout-row">' + ks.map((k) =>
      '<label class="sp-field"><span>' + (n === 1 ? 'Pick hits' : k === n ? 'All ' + n + ' hit' : k + ' of ' + n + ' hit') + '</span><span class="sp-money"><input data-sp-payout="' + k + '" type="number" min="0" max="100000" step="0.01" inputmode="decimal" value="' + escape(d.payouts[k] ?? '') + '"><i>×</i></span></label>').join('') + '</div>' +
      '<p class="sp-note">Type the multiplier your app shows for this exact entry, stake included (3× on $10 pays back $30).' + (d.format === 'flex' ? ' Leave a row empty if it pays nothing.' : '') + ' Payouts clear when the picks or entry type change.</p></div>';
  }
  // A parlay pays the picks' odds multiplied. Type each pick's odds above,
  // or the one price the app shows for the whole parlay here.
  function parlayHtml() {
    const d = draft(), n = d.legs.length;
    const each = d.legs.map((l) => priceOf(l.price));
    if (each.every(Boolean)) {
      const dec = each.reduce((a, o) => a * o.decimal, 1);
      return '<div class="sp-payouts"><p class="sp-label">Parlay odds</p><p class="sp-parlay-all">' + (n === 1 ? 'The bet pays ' : 'The ' + n + ' picks’ odds multiplied: ') + '<b>' + escape(oddsText({ decimal: Math.round(dec * 10000) / 10000 })) + '</b> (' + escape(dec.toFixed(2)) + '× the stake back)</p>' +
        '<p class="sp-note">A pick that pushes drops out and the rest pay at their own odds. Many apps price a same-game parlay below the multiplied odds; if yours shows a different price, clear one pick’s odds and type the app’s price for the whole parlay instead.</p></div>';
    }
    return '<div class="sp-payouts"><p class="sp-label">Parlay odds from your app</p><div class="sp-payout-row">' +
      '<label class="sp-field"><span>' + (n === 1 ? 'The bet' : 'All ' + n + ' win') + '</span><input data-sp-parlay type="text" maxlength="12" autocomplete="off" spellcheck="false" value="' + escape(d.parlayPrice || '') + '" placeholder="+600"></label>' +
      '<span class="sp-price-note" data-sp-parlay-note>' + parlayNoteHtml() + '</span></div>' +
      '<p class="sp-note">Type the price as American (+600), decimal (7.0) or Kalshi cents (14¢), or type every pick’s odds above and they are multiplied. With one price for the whole parlay, a pushed pick is treated as the stake back.</p></div>';
  }
  function parlayNoteHtml() {
    const raw = draft().parlayPrice;
    if (raw == null || raw === '') return '';
    const o = priceOf(raw);
    return o ? escape(oddsText(o)) + ' · pays ' + escape(o.decimal.toFixed(2)) + '× the stake' : '<span class="sp-bad">Type odds like +600, 7.0 or 14¢.</span>';
  }
  // The entry's price in every format: fair at the chance shown, what the
  // app pays and the edge.
  function oddsBlockHtml(E, ev) {
    const O = E && E.odds;
    if (!O) return '';
    const n = ev.legs.length;
    const row = (name, o, sub) => '<tr><th scope="row">' + name + (sub ? ' <small class="sp-muted">' + sub + '</small>' : '') + '</th><td class="sp-n">' + escape(oddsText(o)) + '</td></tr>';
    const same = E.status === 'joint_estimate' || E.status === 'not_calculated';
    const rows = [
      O.fair ? row('Fair odds', O.fair, n > 1 ? 'all ' + n + ' win, at the chance shown' : 'at the chance shown') : '',
      same && O.fair_if_unrelated ? row('Fair if unrelated', O.fair_if_unrelated, 'chances multiplied') : '',
      O.offered ? row(ev.format === 'parlay' ? 'Your odds' : 'Your payout', O.offered, ev.format === 'flex' ? 'top row' : '') : '',
    ].join('');
    if (!rows) return '';
    const edge = O.edge != null ? '<p class="sp-odds-edge">Edge: <b class="' + (O.edge > 0 ? 'sp-pos' : O.edge < 0 ? 'sp-neg' : '') + '">' + (O.edge > 0 ? '+' : O.edge < 0 ? '−' : '') + (Math.abs(O.edge) * 100).toFixed(1) + '%</b> expected profit per $1 at the chance shown' +
      (E.push_chance > 0.001 ? (ev.format === 'parlay' ? ' (a pushed pick drops out)' : ' (a push counted as a miss)') : '') + '.</p>' : '';
    return '<div class="sp-odds"><p class="sp-label">Odds</p><table class="sp-table sp-odds-table" data-nosort><tbody>' + rows + '</tbody></table>' + edge + '</div>';
  }
  // Same-game notes: picks on one number, and how much the links moved the
  // chance away from "unrelated".
  function sameGameNoteHtml(E, n) {
    const out = [];
    (E.shared_numbers || []).forEach((x) => out.push('Picks ' + (x.legs[0] + 1) + ' and ' + (x.legs[1] + 1) + ' settle on the same number, so they are priced exactly together (one cannot win without the other’s number landing too).'));
    if (E.status === 'joint_estimate' && E.independent_probability > 0) {
      const r = E.joint_probability / E.independent_probability;
      if (Math.abs(r - 1) >= 0.02) out.push('Together these picks hit ' + pct(E.joint_probability) + ', against ' + pct(E.independent_probability) + ' if they were unrelated: ' + (E.links && E.links.length ? 'the links make ' : 'sharing a number makes ') + (n === 2 ? 'both' : 'all ' + n) + ' winning ' + (r > 1 ? 'more' : 'less') + ' likely (' + r.toFixed(2) + '×).');
    }
    if ((E.shared_numbers || []).length && draft().format === 'parlay') out.push('Most sportsbooks will not put two bets on the same number in one parlay (like a team to win and to cover), or price them well below the odds multiplied; check the app’s own price.');
    if (E.push_chance > 0.001) out.push('About ' + pct(E.push_chance) + ' of the time a pick pushes and none loses; ' + (draft().format === 'parlay' ? 'the pushed pick drops out of the parlay. Expected return includes push refunds; the all-win fair odds and break-even line exclude them.' : 'apps usually drop that pick and pay a smaller entry.'));
    return out.length ? '<ul class="sp-sg-notes">' + out.map((x) => '<li>' + escape(x) + '</li>').join('') + '</ul>' : '';
  }
  function evalHtml() {
    const d = draft();
    if (!d.legs.length) return '';
    if (pb.evalErr) {
      const text = pb.evalErr.code === 'auth' ? 'Your Owner session has ended.' : pb.evalErr.detail || 'The entry could not be checked.';
      return '<div class="sp-eval sp-eval-bad"><b>' + escape(text) + '</b>' + (pb.evalErr.detail ? '' : ' <button type="button" class="sp-retry" data-sp-retry="evaluate">Try again</button>') + '</div>';
    }
    const ev = pb.evaluation;
    if (!ev) return '<div class="sp-eval"><p class="sp-muted">Checking the entry…</p></div>';
    const E = ev.evaluation, n = ev.legs.length, warn = [];
    ev.warnings.forEach((w) => warn.push(escape(w) + '.'));
    if (ev.locked) warn.push('A game in this entry has started. Paper picks are saved before the games.');
    ev.same_game.forEach((g) => warn.push('Picks ' + joinList(g.legs.map((i) => String(i + 1))) + ' are from the same game. Their results move together, so ' +
      (E.status === 'joint_estimate' ? (E.links && E.links.length ? 'they are priced with how such picks moved together in past games (below).' : 'they are priced together on the one number they share (below).') : 'they are priced only when every pair has a measured link.')));
    const perPick = E.breakeven_per_pick != null && n > 1 ? ' That is about <b>' + pct(E.breakeven_per_pick) + '</b> for each pick if they were independent and equally likely.' : '';
    const be = E.breakeven_probability != null ? '<p>Breakeven' + (ev.format === 'parlay' ? ' before push refunds' : '') + ': all ' + n + ' must hit together at least <b>' + pct(E.breakeven_probability) + '</b> of the time to pay back the stake on average.' + perPick + '</p>'
      : E.breakeven_per_pick != null ? '<p>Breakeven: each pick needs about <b>' + pct(E.breakeven_per_pick) + '</b> (if they were independent and equally likely) for this payout table to pay back the stake on average.</p>' : '';
    let body = '';
    if (E.status === 'needs_payout') {
      const first = String(E.problems[0] || '');
      body = '<p><b>' + escape(first.charAt(0).toUpperCase() + first.slice(1)) + '.</b></p>' + be;
    } else if (E.status === 'not_calculated') {
      const nr = E.expected_net_range;
      body = be + '<p class="sp-muted">No chance of all of them hitting is shown. ' + escape(E.detail || 'Picks from one game need a measured link between them.') + '</p>' +
        (E.bounds ? '<p class="sp-muted">Under any link the chance lies between ' + pct(E.bounds.low) + ' and ' + pct(E.bounds.high) + (E.independent_probability != null ? '; if the picks were unrelated it would be ' + pct(E.independent_probability) : '') + '.' +
          (nr ? ' Expected profit across that range: ' + signedMoney(nr.low) + ' to ' + signedMoney(nr.high) + '.' : '') + '</p>' : '') + sameGameNoteHtml(E, n) + oddsBlockHtml(E, ev);
    } else if (E.status === 'needs_probabilities') {
      body = be + '<p class="sp-muted">Enter your chance for every pick to see the expected value.</p>';
    } else if (E.status === 'joint_estimate') {
      body = jointHtml(ev, E, n);
    } else {
      const tile = (name, value, sub) => '<div class="sp-tile"><span>' + name + '</span><b>' + value + '</b>' + (sub ? '<i>' + sub + '</i>' : '') + '</div>';
      const tiles = [
        tile('All ' + n + ' hit', pct(E.joint_probability), 'if the picks are independent'),
        tile('Possible range', pct(E.bounds.low) + ' – ' + pct(E.bounds.high), 'under any link between picks'),
        E.breakeven_probability != null ? tile('Breakeven', pct(E.breakeven_probability), 'all ' + n + ' hit') : '',
        E.breakeven_per_pick != null ? tile('Each pick needs', pct(E.breakeven_per_pick), 'if equal and independent') : '',
        tile('Expected back', money(E.expected_gross), 'on ' + money(ev.stake) + ' paper'),
        tile('Expected profit', '<span class="' + (E.expected_net > 0 ? 'sp-pos' : E.expected_net < 0 ? 'sp-neg' : '') + '">' + signedMoney(E.expected_net) + '</span>', (E.expected_roi > 0 ? '+' : '') + (E.expected_roi * 100).toFixed(1) + '% return'),
      ].join('');
      const dist = ev.format === 'flex' ? '<p class="sp-dist">Chance of each result: ' + E.distribution.map((p, k) => ({ p, k })).reverse().map((x) => x.k + ' hit ' + pct(x.p)).join(' · ') + '</p>' : '';
      const fromHistory = ev.legs.some((l) => l.probability_source === 'history');
      body = beBarHtml(E.joint_probability, E.breakeven_probability, E.bounds) + '<div class="sp-tiles">' + tiles + '</div>' + dist + sameGameNoteHtml(E, n) + oddsBlockHtml(E, ev) +
        '<p class="sp-note">Independence baseline: it assumes no pick affects another, using the chances entered above' + (fromHistory ? ' (some copied from history rates)' : '') + '. A starting point, not a forecast.</p>';
    }
    return '<div class="sp-eval">' + (warn.length ? '<ul class="sp-warn">' + warn.map((w) => '<li>' + w + '</li>').join('') + '</ul>' : '') + evCheckHtml(E.ev_check) + beMultHtml(E.breakeven_multiplier) + body + promoEvalHtml(E, ev) + parlayCheckHtml(E.parlay_check) + '</div>';
  }
  // The multiplier the entry needs (journal.mjs breakevenMultiplier): chance
  // all hit, 1 / that, and a margin of safety at cautious chances.
  function beMultHtml(B) {
    if (!B || !B.breakeven_multiplier) return '';
    const x = (m) => (m == null ? '—' : m + '×');
    const offer = B.offered_multiplier != null ? ' This entry pays <b>' + x(B.offered_multiplier) + '</b>: ' + (B.verdict === 'worth_it' ? 'above the margin of safety.' : B.verdict === 'thin_edge' ? 'above breakeven, under the margin of safety (a thin edge).' : 'under breakeven, so it loses money on average.') : '';
    return '<div class="sp-bem" role="status"><p>All hit about <b>' + pct(B.chance_all_hit) + '</b>' + (B.status === 'if_unrelated' ? ' (if unrelated; no measured same-game link)' : '') + ' → breakeven multiplier <b>' + x(B.breakeven_multiplier) + '</b>; worth the risk from about <b>' + x(B.worth_it_multiplier) + '</b> (chances a few points lower still return 10%).' + offer + '</p></div>';
  }
  // The promo's value: the expected return with and without it, and the
  // promo size that makes the entry break even.
  function promoEvalHtml(E, ev) {
    const P = E && E.promo;
    if (!P) return '';
    const cls = (r) => (r > 0 ? 'sp-pos' : r < 0 ? 'sp-neg' : '');
    const even = P.type === 'profit_boost'
      ? (P.breakeven_boost_pct != null ? (P.breakeven_boost_pct === 0 ? 'The entry is already positive without the boost.' : 'A boost of ' + P.breakeven_boost_pct + '% or more breaks even.') : '')
      : (P.breakeven_conversion != null ? (P.breakeven_conversion === 0 ? 'The entry is already positive without the bonus.' : 'It breaks even if $1 of bonus is worth ' + (Math.round(P.breakeven_conversion * 1000) / 10) + '¢ or more; you set ' + Math.round(P.conversion * 100) + '¢' + (P.conversion_assumed ? ' (assumed)' : '') + '.') : '') +
        ' On average ' + pct(P.expected_net_loss_share) + ' of the stake comes back as bonus, not cash.';
    return '<div class="sp-promo-eval"><p class="sp-label">' + (P.type === 'profit_boost' ? 'Profit boost ' + escape(P.boost_pct) + '%' : 'Protected play') + '</p>' +
      '<p>Expected return without the promo <b class="' + cls(P.expected_roi_without) + '">' + roiText(P.expected_roi_without) + '</b>, with it <b class="' + cls(P.expected_roi_with) + '">' + roiText(P.expected_roi_with) + '</b> (' + signedMoney(P.expected_net_with) + ' on ' + money(ev.stake) + ').</p>' +
      (even ? '<p class="sp-note">' + escape(even) + '</p>' : '') + '</div>';
  }
  // The parlay check (lib/sports/parlay-check.mjs, the same read the MCP
  // gives): every pick's chance against what it needs with the others as they
  // are, the books' and the model's chance beside it, and how far it can be
  // trusted.
  const PC_HEAD = { plus_ev: 'Plus EV at market or measured chances', plus_ev_untested: 'Plus EV only on untested model chances', plus_ev_unconfirmed: 'Plus EV on your own or hit-rate chances',
    plus_ev_books_disagree: 'Plus EV, but it loses at the books’ prices', negative_ev: 'Negative EV', unsure: 'About break-even', unknown: 'Not priced yet' };
  const TRUST_TEXT = { market: 'books', measured: 'measured', model: 'model', model_untested: 'model, untested', history: 'hit rate', owner: 'yours', none: '—' };
  function parlayCheckHtml(C) {
    if (!C || !C.picks || !C.picks.length || C.verdict === 'unknown') return '';
    const gap = (g) => (g == null ? '—' : '<span class="' + (g > 0 ? 'sp-pos' : g < 0 ? 'sp-neg' : '') + '">' + (g > 0 ? '+' : g < 0 ? '−' : '') + Math.abs(g).toFixed(1) + '</span>');
    const rows = C.picks.map((p) => '<tr><th scope="row">' + p.pick + '. ' + escape(p.label) + (p.offer ? ' <small class="sp-muted">' + escape(OFFER_TEXT[p.offer] || p.offer) + (p.normal_line != null ? ' from ' + escape(p.normal_line) : '') + '</small>' : '') + '</th>' +
      '<td class="sp-n">' + pct(p.chance) + '</td><td class="sp-n">' + pct(p.needs) + '</td><td class="sp-n">' + gap(p.gap_pts) + '</td><td class="sp-n">' + pct(p.book) + '</td><td class="sp-n">' + pct(p.model) + '</td>' +
      '<td title="' + escape(p.trust_note || '') + '">' + escape(TRUST_TEXT[p.trust] || p.trust) + '</td></tr>').join('');
    const alt = [];
    const r = (x) => (x.expected_roi_with_promo != null ? x.expected_roi_with_promo : x.expected_roi);
    if (C.at_book_chances) alt.push('At the books’ chances: ' + roiText(r(C.at_book_chances)));
    if (C.at_model_chances) alt.push('at the model’s: ' + roiText(r(C.at_model_chances)));
    if (C.at_normal_lines) alt.push('with the promo lines back at their normal lines and no promo: ' + roiText(C.at_normal_lines.expected_roi));
    // A positive read gets its own box (the trust behind it is the point);
    // a negative or break-even one is already the box above.
    const plus = C.verdict.indexOf('plus_ev') === 0;
    const head = plus ? '<div class="sp-pc-v sp-pc-' + (C.verdict === 'plus_ev' ? 'good' : 'warn') + '" role="status"><b>' + escape(PC_HEAD[C.verdict] || C.verdict) + '</b><p>' + escape(C.summary) + '</p>'
      : '<div class="sp-pc-v"><b>Parlay check</b><p>' + escape(C.summary) + '</p>';
    return '<div class="sp-pc">' + head + (alt.length ? '<p class="sp-ev-src">' + escape(alt.join('; ')) + '.</p>' : '') + '</div>' +
      '<table class="sp-table sp-odds-table sp-pc-table" data-nosort><thead><tr><th scope="col">Pick</th><th scope="col">Chance</th><th scope="col">Needs</th><th scope="col">Gap</th><th scope="col">Books</th><th scope="col">Model</th><th scope="col">From</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="sp-note">Needs: the chance a pick must have for the entry' + (C.promo ? ', promo counted,' : '') + ' to break even with the other picks at their chances (treated as unrelated). Gap in points. Plus EV counts only on sportsbook prices and measured promo rates; a model stat that scores no better than a coin flip at real PrizePicks lines is marked untested.</p></div>';
  }
  // Is the entry worth playing at these chances (lib/sports/payout.mjs
  // evCheck, the same read the MCP gives): a warning when the expected return
  // is below 0, a caution when a check takes it below 0.
  const EV_HEAD = { negative_ev: 'Negative expected value', unsure: 'Not a clear edge', positive_ev: 'Positive expected value' };
  function evCheckHtml(C) {
    if (!C || !EV_HEAD[C.verdict]) return '';
    const W = C.weak_picks || [], under = W.filter((w) => w.needs != null), losing = W.filter((w) => w.edge != null);
    const weak = (under.length ? '<p class="sp-ev-weak">' + (under.length === 1 ? 'Pick ' : 'Picks ') + joinList(under.map((w) => w.pick + ' (' + pct(w.chance) + ')')) + (under.length === 1 ? ' is' : ' are') +
      ' under the ' + pct(under[0].needs) + ' each pick needs if all were equally likely and independent.</p>' : '') +
      losing.map((w) => '<p class="sp-ev-weak">Pick ' + w.pick + ' (' + pct(w.chance) + ') loses on its own odds: ' + (w.edge * 100).toFixed(1).replace('-', '−') + '% per $1.</p>').join('');
    const from = C.chances_from || {}, typed = (from.owner || 0) + (from.history || 0);
    const src = typed ? '<p class="sp-ev-src">' + typed + ' of the chances ' + (typed === 1 ? 'is' : 'are') + ' typed in or copied from hit rates, so this read is only as good as ' + (typed === 1 ? 'that number' : 'those numbers') + '.</p>' : '';
    return '<div class="sp-ev sp-ev-' + C.verdict.replace('_', '-') + '" role="status"><b>' + EV_HEAD[C.verdict] + '</b><p>' + escape(C.reason) + '</p>' + weak + src + '</div>';
  }
  // Same-game estimate: the measured links between picks from one game,
  // priced with the chances entered above (lib/sports/joint.mjs).
  const RELATION_TEXT = { same_player: 'one player', teammate: 'teammates', opponent: 'opponents', game: 'same game' };
  const TEAM_RELATION = { same_player: 'one team', teammate: 'same team', opponent: 'other team', game: 'same game' };
  function linkName(stats, relation) {
    const teamNum = stats.some((x) => x === 'team_margin' || x === 'team_points' || x === 'game_total');
    return (stats[0] === stats[1] ? label(stats[0]) : label(stats[0]) + ' and ' + label(stats[1]).toLowerCase()) + ', ' + (teamNum ? TEAM_RELATION : RELATION_TEXT)[relation];
  }
  const signedLink = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(2);
  function jointHtml(ev, E, n) {
    const tile = (name, value, sub) => '<div class="sp-tile"><span>' + name + '</span><b>' + value + '</b>' + (sub ? '<i>' + sub + '</i>' : '') + '</div>';
    const netRange = E.expected_net_range && E.expected_net_range.high - E.expected_net_range.low >= 0.005 ? signedMoney(E.expected_net_range.low) + ' to ' + signedMoney(E.expected_net_range.high) + ' across the range' : null;
    const tiles = [
      tile('All ' + n + ' hit', pct(E.joint_probability), 'same-game estimate ' + qualityBadge(E.quality)),
      E.links.length ? tile('Range', pct(E.range.low) + ' – ' + pct(E.range.high), 'from how sure each link is') : '',
      tile('If unrelated', pct(E.independent_probability), 'chances multiplied'),
      E.breakeven_probability != null ? tile('Breakeven', pct(E.breakeven_probability), 'all ' + n + ' hit') : '',
      tile('Expected back', money(E.expected_gross), 'on ' + money(ev.stake) + ' paper'),
      tile('Expected profit', '<span class="' + (E.expected_net > 0 ? 'sp-pos' : E.expected_net < 0 ? 'sp-neg' : '') + '">' + signedMoney(E.expected_net) + '</span>', netRange || ((E.expected_roi > 0 ? '+' : '') + (E.expected_roi * 100).toFixed(1) + '% return')),
    ].join('');
    const dist = ev.format === 'flex' ? '<p class="sp-dist">Chance of each result: ' + E.distribution.map((p, k) => ({ p, k })).reverse().map((x) => x.k + ' hit ' + pct(x.p)).join(' · ') + '</p>' : '';
    const links = '<ul class="sp-links">' + E.links.map((l) => '<li><b>Picks ' + (l.legs[0] + 1) + ' and ' + (l.legs[1] + 1) + '</b><span>' + escape(linkName(l.stats, l.relation)) + '</span>' +
      '<span class="sp-link-val">link ' + signedLink(l.link) + ' <i>(95%: ' + signedLink(l.low) + ' to ' + signedLink(l.high) + ')</i></span>' + qualityBadge(l.status) + '</li>').join('') + '</ul>';
    const why = E.quality === 'validated' ? '' : '<p class="sp-muted">Experimental: ' + escape(E.quality_reason || 'a link has not passed its check') + '.</p>';
    return beBarHtml(E.joint_probability, E.breakeven_probability, E.range) + '<div class="sp-tiles">' + tiles + '</div>' + dist + sameGameNoteHtml(E, n) + oddsBlockHtml(E, ev) +
      (E.links.length ? '<p class="sp-label">How these picks moved together in past games</p>' + links : '') + why +
      (!E.links.length ? '<p class="sp-note">Picks on the same number are priced exactly from the model’s chances; picks from different games are treated as unrelated.</p>' : '<p class="sp-note">The link runs from −1 to +1: above 0 means the two results went up and down together, 0 means unrelated. It is measured on the model’s misses in stored games (' + escape(E.as_of_date ? 'through ' + fmtDay(E.as_of_date) + ' ' + E.as_of_date.slice(0, 4) : 'stored seasons') +
      ') and applied to the chances entered above, in ' + Number(E.simulation.draws).toLocaleString('en-US') + ' simulated games (seed ' + escape(E.simulation.seed) + ').' + (E.simulation.adjusted ? ' The links did not fit together exactly, so they were pulled slightly toward 0.' : '') + ' Picks from different games are treated as unrelated.</p>');
  }
  // Break-even vs chance: one bar so the gap reads at a glance.
  function beBarHtml(chance, breakeven, range) {
    if (!(chance >= 0) || !(breakeven > 0)) return '';
    const hi = range && range.high > 0 ? range.high : chance;
    const top = Math.min(1, Math.max(chance, breakeven, hi) * 1.25) || 1;
    const x = (v) => Math.max(0, Math.min(100, (v / top) * 100)).toFixed(1) + '%';
    const ahead = chance >= breakeven;
    const band = range && range.low >= 0 && range.high > range.low ? '<span class="sp-be-band" style="left:' + x(range.low) + ';width:calc(' + x(range.high) + ' - ' + x(range.low) + ')"></span>' : '';
    const tip = 'Chance all hit ' + pct(chance) + '\nBreak-even ' + pct(breakeven) + '\n' + (ahead ? 'Above' : 'Short of') + ' break-even by ' + (Math.abs(chance - breakeven) * 100).toFixed(1) + ' pts' +
      (range && range.low >= 0 && range.high > range.low ? '\nLikely range ' + pct(range.low) + ' to ' + pct(range.high) : '');
    return '<div class="sp-be" role="img" aria-label="' + escape('Chance ' + pct(chance) + ' against break-even ' + pct(breakeven)) + '"' + tipAttr(tip, true) + '>' +
      '<div class="sp-be-head"><span>Chance all hit <b class="' + (ahead ? 'sp-pos' : 'sp-neg') + '">' + pct(chance) + '</b></span><span>Break-even <b>' + pct(breakeven) + '</b></span></div>' +
      '<div class="sp-be-track">' + band + '<span class="sp-be-fill ' + (ahead ? 'is-ahead' : 'is-behind') + '" style="width:' + x(chance) + '"></span><span class="sp-be-mark" style="left:' + x(breakeven) + '"></span></div>' +
      '<div class="sp-be-scale"><span>0%</span><span>' + (ahead ? 'Above break-even by ' : 'Short of break-even by ') + (Math.abs(chance - breakeven) * 100).toFixed(1) + ' pts</span><span>' + pct(top) + '</span></div></div>';
  }
  function canSave() {
    const ev = pb.evaluation;
    return !pb.saving && draft().legs.length > 0 && !!ev && !pb.evalErr && ev.evaluation.status !== 'needs_payout' && !ev.locked;
  }
  function saveHtml() {
    const d = draft();
    return '<div class="sp-save"' + (d.legs.length ? '' : ' hidden') + '><label class="sp-field sp-note-field"><span>Note (optional)</span><input data-sp-note maxlength="500" value="' + escape(d.note) + '" placeholder="Why this entry"></label>' +
      '<div class="sp-save-row"><button type="button" class="sp-btn sp-btn-primary" data-sp-save' + (canSave() ? '' : ' disabled') + '>' + (pb.saving ? 'Saving…' : 'Save paper pick') + '</button>' +
      '<button type="button" class="sp-btn" data-sp-clear>Clear entry</button></div></div>';
  }
  function saveMsgHtml() {
    return pb.msg ? '<p class="sp-pick-msg' + (pb.msg.ok ? '' : ' sp-bad') + '">' + escape(pb.msg.text) + '</p>' : '';
  }
  function paintEntry() {
    paint(BUILDER, 'legs', legsHtml());
    paint(BUILDER, 'payouts', payoutsHtml());
    paint(BUILDER, 'eval', evalHtml());
    paint(BUILDER, 'save', saveHtml());
    paint(BUILDER, 'save-msg', saveMsgHtml());
  }
  // After a check: refresh the parts that do not hold the cursor. The picks
  // list is repainted only when a pick from a shared link gets its name.
  function paintChecked(namesFilled) {
    if (namesFilled) paint(BUILDER, 'legs', legsHtml());
    else {
      draft().legs.forEach((_, i) => {
        const el = root(BUILDER)?.querySelector('[data-sp-hist="' + i + '"]'); if (el) el.innerHTML = histHtml(i);
        const note = root(BUILDER)?.querySelector('[data-sp-price-note="' + i + '"]'); if (note) note.innerHTML = legPriceNoteHtml(i);
      });
      paint(BUILDER, 'use-all', useAllHtml());
    }
    paint(BUILDER, 'eval', evalHtml());
    if (!(pb.cmp && pb.cmp.pending)) { pb.cmp = pb.cmp && (pb.cmp.tops || pb.cmp.cents) ? { tops: pb.cmp.tops, cents: pb.cmp.cents } : null; paint(BUILDER, 'compare', compareHtml()); }
    const btn = root(BUILDER)?.querySelector('[data-sp-save]');
    if (btn) btn.disabled = !canSave();
  }
  function scheduleEval(delay) {
    host.clearTimeout(pb.evalTimer);
    pb.evaluation = null;
    pb.evalSeq++; // an answer still on its way is for the entry before this change
    const btn = root(BUILDER)?.querySelector('[data-sp-save]');
    if (btn) btn.disabled = true;
    pb.evalTimer = host.setTimeout(runEval, delay == null ? 350 : delay);
  }
  function runEval() {
    const d = draft(), seq = ++pb.evalSeq;
    pb.evalErr = null;
    if (!d.legs.length) { pb.evaluation = null; if (state.page === BUILDER) paintChecked(false); return; }
    api('evaluate', null, draftBody()).then((data) => {
      if (seq !== pb.evalSeq) return;
      pb.evaluation = data;
      let filled = false;
      data.legs.forEach((e, i) => {
        const l = d.legs[i];
        if (l && isTeamPick(l) && e.kind === 'team' && l.game_id === e.game_id && !l.matchup) {
          Object.assign(l, { matchup: e.matchup, game_start_utc: e.game_start_utc, label: e.label });
          filled = true;
        } else if (l && !isTeamPick(l) && l.player_id === e.player_id && l.game_id === e.game_id && !l.player_name) {
          Object.assign(l, { player_name: e.player_name, team: e.team, matchup: e.matchup, game_start_utc: e.game_start_utc });
          filled = true;
        }
      });
      if (filled) saveDraft();
      if (state.page === BUILDER) paintChecked(filled);
      if (pb.useAllPending) { pb.useAllPending = false; if (state.page === BUILDER) useModelAll(); }
    }, (err) => {
      if (seq !== pb.evalSeq) return;
      pb.evaluation = null; pb.evalErr = err;
      if (state.page === BUILDER) paintChecked(false);
    });
  }
  // ---- Pick Builder: compare payouts (lib/sports/payout-compare.mjs, 2026-12-09)
  // The same entry at every app on one yardstick: the share of a fair price
  // each pays at the books' chances. Top payouts are typed; the books' own
  // single prices come from the stored line history. Nothing is saved.
  const CMP_APPS = ['prizepicks', 'underdog', 'betr', 'sportsbook', 'kalshi', 'polymarket'];
  function compareHtml() {
    const d = draft(), n = d.legs.length, C = pb.cmp || {};
    if (!n || d.legs.some(isTeamPick)) return '';
    const mine = d.format !== 'parlay' && d.payouts ? Number(d.payouts[n]) : NaN;
    const inputs = CMP_APPS.map((k) => {
      const v = C.tops && C.tops[k] != null ? C.tops[k] : k === d.operator && isFinite(mine) && mine > 0 ? mine : '';
      return '<label class="sp-field"><span>' + escape(OPERATOR_NAMES[k]) + '</span><input type="number" min="0" step="0.01" inputmode="decimal" placeholder="×" data-sp-cmp-top="' + k + '" value="' + escape(String(v)) + '"></label>';
    }).join('') + ['kalshi', 'polymarket'].map((k) => {
      // A combo typed as its price in cents (2026-12-10, venue-props.mjs).
      const v = C.cents && C.cents[k] != null ? C.cents[k] : '';
      return '<label class="sp-field"><span>' + escape(OPERATOR_NAMES[k]) + ' combo ¢</span><input type="number" min="1" max="99" step="0.1" inputmode="decimal" placeholder="¢" data-sp-cmp-cents="' + k + '" value="' + escape(String(v)) + '"></label>';
    }).join('');
    let body = '';
    if (C.pending) body = '<p class="sp-loading">Comparing…</p>';
    else if (C.err) body = '<p class="sp-neg">' + escape(C.err.detail || 'The comparison could not be loaded.') + '</p>';
    else if (C.data && C.data.state === 'off') body = '<p class="sp-muted">' + escape(C.data.message) + '</p>';
    else if (C.data) {
      const D = C.data, pct = (v) => (isNum(v) ? Math.round(v * 100) + '%' : '—');
      body = '<p>Books’ chance all ' + n + ' hit: <b>' + escape(pct(D.chance_all_hit)) + '</b>' + (isNum(D.fair_top_payout) ? ' · a fair top payout is <b>' + escape(D.fair_top_payout.toFixed(2)) + '×</b>' : '') + '</p>' +
        (D.venues.length ? '<div class="sp-table-wrap"><table class="sp-table"><thead><tr><th>Venue</th><th class="sp-n">Top payout</th><th class="sp-n" title="Top payout × the books’ chance all hit; 100% = fair">Share of fair</th><th class="sp-n">Return per $1</th><th class="sp-n">Each pick needs</th></tr></thead><tbody>' +
          D.venues.map((v) => '<tr' + (v.same_game_repriced ? ' class="sp-muted"' : '') + '><td>' + escape(v.label) + (v.kind === 'synthetic' ? ' <small class="sp-muted">' + escape(v.same_game_repriced ? 'same game: the book reprices it' : 'single prices multiplied') + '</small>' : '') + '</td><td class="sp-n">' + escape(isNum(v.top_payout) ? v.top_payout.toFixed(2) + '×' : '—') + '</td><td class="sp-n"><b class="' + (isNum(v.share_of_fair) ? (v.share_of_fair >= 1 ? 'sp-pos' : 'sp-neg') : '') + '">' + escape(pct(v.share_of_fair)) + '</b></td><td class="sp-n">' + escape(isNum(v.return_per_dollar) ? (v.return_per_dollar >= 0 ? '+' : '−') + '$' + Math.abs(v.return_per_dollar).toFixed(2) : '—') + '</td><td class="sp-n">' + escape(pct(v.needs_per_pick)) + '</td></tr>').join('') + '</tbody></table></div>' : '') +
        ((D.combo_check || []).length ? '<ul class="sp-note">' + D.combo_check.map((c) => '<li>' + escape((c.venue === 'kalshi' ? 'Kalshi' : 'Polymarket') + '’s own player prices put this combo at ' + (isNum(c.own_fair_cents) ? c.own_fair_cents.toFixed(1) + '¢' : '— (not every leg has a ladder)') +
          (isNum(c.cost_after_fee_cents) ? '; you typed ' + c.typed_cents + '¢ (' + c.cost_after_fee_cents.toFixed(1) + '¢ after the fee)' + (isNum(c.markup) ? ', ' + (c.markup >= 0 ? Math.round(c.markup * 100) + '% above' : Math.round(-c.markup * 100) + '% below') + ' it' : '') : '') + (c.ladders_from ? ' · from ' + c.ladders_from : '') + '.') + '</li>').join('') + '</ul>' : '') +
        ((D.warnings || []).length ? '<ul class="sp-note">' + D.warnings.map((w) => '<li>' + escape(String(w).replace(/^[A-Z_]+: /, '')) + '</li>').join('') + '</ul>' : '') +
        '<p class="sp-note">' + escape(D.note || '') + '</p>';
    }
    return '<details class="sp-matchup sp-cmp"' + (C.open ? ' open' : '') + '><summary>Compare payouts across apps</summary><p class="sp-note">Type the top payout each app shows for all ' + n + ' picks hitting (blank = skip), or a Kalshi / Polymarket combo’s price in cents. The books that post every line add their own parlay price; Kalshi’s and Polymarket’s own player ladders say what their combo should cost.</p><div class="sp-cmp-grid">' + inputs + '</div>' +
      '<button type="button" class="sp-retry" data-sp-cmp-run>Compare</button>' + body + '</details>';
  }
  function runCompare() {
    const d = draft(), n = d.legs.length, tops = {}, venues = [];
    root(BUILDER)?.querySelectorAll('[data-sp-cmp-top]').forEach((el) => {
      const k = el.getAttribute('data-sp-cmp-top'), v = Number(el.value);
      tops[k] = el.value;
      if (el.value !== '' && v > 0) venues.push({ operator: k, format: k === 'sportsbook' || k === 'kalshi' || k === 'polymarket' ? 'parlay' : 'power', payouts: { [n]: v }, label: OPERATOR_NAMES[k] });
    });
    const cents = {};
    root(BUILDER)?.querySelectorAll('[data-sp-cmp-cents]').forEach((el) => {
      const k = el.getAttribute('data-sp-cmp-cents'), v = Number(el.value);
      cents[k] = el.value;
      if (el.value !== '' && v > 0 && v < 100) venues.push({ operator: k, format: 'parlay', combo_price: v / 100 });
    });
    pb.cmp = { tops, cents, pending: true, open: true };
    paint(BUILDER, 'compare', compareHtml());
    const body = draftBody();
    api('compare-payouts', null, { legs: body.legs, venues }).then((data) => { pb.cmp.data = data; }, (err) => { pb.cmp.err = err; })
      .then(() => { pb.cmp.pending = false; if (state.page === BUILDER) paint(BUILDER, 'compare', compareHtml()); });
  }
  function saveEntry() {
    if (!canSave()) return;
    pb.saving = true; pb.msg = null;
    paint(BUILDER, 'save', saveHtml()); paint(BUILDER, 'save-msg', '');
    api('save-entry', null, draftBody()).then(() => {
      state.draft = blankDraft(draft());
      saveDraft(); dropAddedNotes();
      pb.evaluation = null; pb.prefill = null;
      pb.msg = { ok: true, text: 'Saved to the paper journal. It is graded from the final stats after the games.' };
      loadJournal();
    }, (err) => {
      pb.msg = { ok: false, text: err.code === 'auth' ? 'Your Owner session has ended. Sign in again, then save.' : err.detail || 'The entry could not be saved. Try again.' };
    }).then(() => {
      pb.saving = false;
      if (state.page === BUILDER) paintEntry();
    });
  }

  // ---- Pick Builder: paper journal ------------------------------------------------
  const RESULT_TEXT = { win: 'Hit', loss: 'Missed', push: 'Push', void: 'Void' };
  const OUTCOME_TEXT = { win: 'Won', loss: 'Lost', partial: 'Partly paid', refund: 'Stake back' };
  function payoutText(e) {
    const n = e.legs.length;
    if (e.format === 'parlay' && e.payouts[n] > 1) return 'Parlay at ' + escape(oddsText({ decimal: Number(e.payouts[n]) })) + (Array.isArray(e.prices) ? ' (each pick’s odds multiplied)' : '');
    const keys = Object.keys(e.payouts).map(Number).sort((a, b) => b - a);
    return keys.map((k) => escape(e.payouts[k]) + '× ' + (k === n ? (n === 1 ? 'if it hits' : 'all ' + n + ' hit') : k + ' of ' + n)).join(' · ');
  }
  function legResultHtml(l) {
    if (l.result) {
      const actual = l.actual != null ? ' · ' + escape(isTeamPick(l) && l.market !== 'total' && l.market !== 'team_total' ? (l.actual > 0 ? 'won by ' + l.actual : l.actual < 0 ? 'lost by ' + Math.abs(l.actual) : 'tied') : l.actual) : '';
      const why = l.result === 'void' ? (l.game_status === 'final' ? ' · did not play' : ' · game ' + escape(l.game_status)) : '';
      return '<span class="sp-res sp-res-' + escape(l.result) + '">' + RESULT_TEXT[l.result] + actual + why + '</span>';
    }
    const started = Date.parse(l.game_start_utc) <= Date.now();
    return '<span class="sp-res">' + (started ? (isTeamPick(l) ? 'Waiting for the final score' : l.sport === 'nfl' && l.game_status === 'final' ? 'No stat in the final file' : 'Waiting for the final stats') : 'Not started') + '</span>';
  }
  function badgeHtml(st) {
    if (st.state === 'settled') return '<span class="sp-badge sp-badge-' + escape(st.outcome) + '">' + escape(OUTCOME_TEXT[st.outcome] || st.outcome) + '</span>';
    const text = { pending: 'Open', review: 'Needs your payout', withdrawn: 'Withdrawn' }[st.state] || st.state;
    return '<span class="sp-badge sp-badge-' + escape(st.state) + '">' + escape(text) + '</span>';
  }
  function savedEvalText(E) {
    if (!E) return '';
    if (E.status === 'independence_baseline') return 'At save: ' + pct(E.joint_probability) + ' all hit (independence baseline), expected ' + signedMoney(E.expected_net) + '.';
    if (E.status === 'joint_estimate') return 'At save: ' + pct(E.joint_probability) + ' all hit (same-game estimate, ' + (E.quality === 'validated' ? 'passed the check' : 'experimental') + '), expected ' + signedMoney(E.expected_net) + '.';
    if (E.status === 'not_calculated') return 'At save: same-game picks, not priced.';
    if (E.status === 'needs_probabilities') return 'At save: no chances entered' + (E.breakeven_probability != null ? '; breakeven ' + pct(E.breakeven_probability) : '') + '.';
    return '';
  }
  function entryActionsHtml(e) {
    const id = e.entry_id, acts = e.actions || [], busy = pb.revising === id;
    let out = '';
    if (acts.indexOf('settle') >= 0) {
      out += pb.settleOpen === id
        ? '<div class="sp-settle"><label class="sp-field"><span>The app paid back</span><span class="sp-money"><i>$</i><input data-sp-settle-gross type="number" min="0" step="0.01" inputmode="decimal"></span></label>' +
          '<label class="sp-field"><span>Note (optional)</span><input data-sp-settle-note maxlength="300"></label>' +
          '<button type="button" class="sp-btn sp-btn-primary" data-sp-settle-save="' + escape(id) + '"' + (busy ? ' disabled' : '') + '>Save payout</button><button type="button" class="sp-btn" data-sp-settle-cancel>Cancel</button></div>'
        : '<button type="button" class="sp-btn" data-sp-settle="' + escape(id) + '">' + (e.settlement.manual ? 'Correct the payout' : 'Enter what the app paid') + '</button>';
    }
    if (acts.indexOf('withdraw') >= 0) {
      out += pb.confirmWithdraw === id
        ? '<span class="sp-confirm">Withdraw this entry? <button type="button" class="sp-btn" data-sp-withdraw-yes="' + escape(id) + '"' + (busy ? ' disabled' : '') + '>Withdraw</button><button type="button" class="sp-btn" data-sp-withdraw-no>Keep it</button></span>'
        : '<button type="button" class="sp-btn" data-sp-withdraw="' + escape(id) + '">Withdraw (saved by mistake)</button>';
    }
    const err = pb.reviseErr && pb.reviseErr.id === id ? '<p class="sp-pick-msg sp-bad">' + escape(pb.reviseErr.text) + '</p>' : '';
    return out || err ? '<div class="sp-entry-actions">' + out + '</div>' + err : '';
  }
  function entryCardHtml(e) {
    const st = e.settlement;
    const legs = e.legs.map((l) => '<li><span>' + (isTeamPick(l) ? escape(l.label || teamPickLabel(l)) : escape(l.player_name || l.player_id) + ' · ' + escape(label(l.stat)) + ' ' + sideWord(l.side) + ' ' + escape(l.threshold) + (OFFER_TEXT[l.offer_type] ? ' ' + lineBadge(l.offer_type) + (l.normal_line != null ? ' <span class="sp-muted">normally ' + escape(l.normal_line) + '</span>' : '') : '')) +
      ' <span class="sp-muted">' + matchupText(l.matchup) + (l.model && l.model.status === 'ok' && l.model.probability != null ? ' · model ' + pct(l.model.probability) : '') + (l.probability != null ? ' · used ' + pct(l.probability) + (l.probability_source ? ' ' + escape(SOURCE_TEXT[l.probability_source] || '') : '') : '') +
      (l.price > 1 ? ' · at ' + escape(oddsText({ decimal: l.price })) : '') + '</span></span>' + legResultHtml(l) + '</li>').join('');
    const money2 = st.state === 'settled' ? '<p class="sp-entry-money">Paid back ' + money(st.gross) + (st.boost_cash ? ' (boost ' + money(st.boost_cash) + ')' : '') + ' · <b class="' + (st.net > 0 ? 'sp-pos' : st.net < 0 ? 'sp-neg' : '') + '">' + signedMoney(st.net) + '</b>' + (st.manual ? ' <span class="sp-muted">entered by hand' + (st.note ? ': ' + escape(st.note) : '') + '</span>' : '') +
        (st.bonus ? ' · bonus credit ' + money(st.bonus.face) + ' <span class="sp-muted">(worth ' + money(st.bonus.value) + ' at ' + Math.round(st.bonus.conversion * 100) + '¢)</span>' : '') + '</p>'
      : st.state === 'review' ? '<p class="sp-entry-money">' + escape(st.reason || 'Enter what the app paid.') + '</p>' : '';
    return '<li class="sp-entry' + (st.state === 'withdrawn' ? ' is-withdrawn' : '') + '" data-sp-entry="' + escape(e.entry_id) + '"><div class="sp-entry-head"><span>' + escape(fmtWhen(e.created_utc, zone())) + ' · ' + escape(OPERATOR_NAMES[e.operator] || e.operator) + ' · ' + (e.format === 'flex' ? 'Flex' : e.format === 'parlay' ? 'Parlay' : 'Power') + ' · ' + money(e.stake) + ' paper</span>' + badgeHtml(st) + '</div>' +
      '<p class="sp-entry-pay">' + payoutText(e) + (e.promo ? ' · ' + (e.promo.type === 'profit_boost' ? escape(e.promo.boost_pct) + '% profit boost' : 'protected play') : '') + '</p><ul class="sp-entry-legs">' + legs + '</ul>' + money2 +
      (savedEvalText(e.evaluation) ? '<p class="sp-note">' + escape(savedEvalText(e.evaluation)) + '</p>' : '') +
      (e.note ? '<p class="sp-entry-note">' + escape(e.note) + '</p>' : '') +
      (e.mine ? '' : '<p class="sp-muted">Saved by the other owner.</p>') + entryActionsHtml(e) + '</li>';
  }
  function journalHtml() {
    if (pb.journalErr) return errorBox(pb.journalErr, 'journal');
    if (!pb.journal) return '<p class="sp-loading">Loading the journal…</p>';
    const J = pb.journal, S = J.summary;
    if (!J.entries.length) return emptyBox('No paper picks saved yet.', 'Saved entries are graded here from the final stats.');
    const tile = (name, value, sub) => '<div class="sp-tile"><span>' + name + '</span><b>' + value + '</b>' + (sub ? '<i>' + sub + '</i>' : '') + '</div>';
    const tiles = '<div class="sp-tiles">' +
      tile('Entries', escape(S.entries), S.pending + ' open' + (S.review ? ', ' + S.review + ' need a payout' : '')) +
      tile('Settled', escape(S.settled), S.wins + ' won') +
      tile('Paper profit', '<span class="' + (S.net > 0 ? 'sp-pos' : S.net < 0 ? 'sp-neg' : '') + '">' + signedMoney(S.net) + '</span>', S.roi == null ? 'nothing settled yet' : (S.roi > 0 ? '+' : '') + (S.roi * 100).toFixed(1) + '% on ' + money(S.staked)) +
      (S.priced_settled ? tile('Expected at save', signedMoney(S.expected_net_settled), 'on the ' + S.priced_settled + ' settled entr' + (S.priced_settled === 1 ? 'y' : 'ies') + ' with chances') : '') + '</div>';
    const C = J.calibration || {};
    const check = (name, x) => x && x.picks ? '<li><b>' + name + '</b> ' + x.picks + ' settled pick' + (x.picks === 1 ? '' : 's') + ': average chance ' + pct(x.mean_chance) + ', hit ' + pct(x.hit_rate) + ', score ' + x.brier.toFixed(3) + '</li>' : '';
    const calib = check('Model chances', C.model) + check('Chances used', C.used) + check('Measured promo-line chances', C.promo_lines);
    const calibHtml = calib ? '<ul class="sp-calib">' + calib + '</ul><p class="sp-note">Score is the average squared miss (lower is better; always guessing 50% scores 0.250). Pushes and voids are left out. A few dozen picks say little.</p>' : '';
    const shown = pb.journalAll ? J.entries : J.entries.slice(0, 30);
    return tiles + promoSplitHtml(J.by_promo) + calibHtml + '<ul class="sp-entries">' + shown.map(entryCardHtml).join('') + '</ul>' +
      (shown.length < J.entries.length ? '<button type="button" class="sp-btn" data-sp-journal-all>Show all ' + J.entries.length + ' entries</button>' : '');
  }
  // Promo entries read apart from normal ones: does the promo edge show up
  // in the paper results?
  const PROMO_KIND_TEXT = { normal: 'No promo', profit_boost: 'Profit boost', protected: 'Protected', discount: 'Discount line', guarantee: 'Guarantee line' };
  function promoSplitHtml(B) {
    if (!B || !B.promo || !B.promo.entries) return '';
    const row = (name, x) => '<tr><th scope="row">' + escape(name) + '</th><td class="sp-n">' + x.entries + '</td><td class="sp-n">' + x.settled + '</td><td class="sp-n">' + signedMoney(x.net) +
      (x.bonus_value ? ' <small class="sp-muted">+' + money(x.bonus_value) + ' bonus</small>' : '') + '</td><td class="sp-n">' + (x.roi == null ? '—' : roiText(x.roi)) + '</td><td class="sp-n">' + (x.expected_net_settled == null ? '—' : signedMoney(x.expected_net_settled)) + '</td></tr>';
    const kinds = Object.keys(B.kinds || {});
    return '<p class="sp-label">Promo entries apart from normal ones</p><table class="sp-table sp-odds-table" data-nosort><thead><tr><th scope="col">Entries</th><th scope="col">Saved</th><th scope="col">Settled</th><th scope="col">Cash profit</th><th scope="col">Return</th><th scope="col">Expected</th></tr></thead><tbody>' +
      row(PROMO_KIND_TEXT.normal, B.normal) + (kinds.length > 1 ? kinds.map((k) => row(PROMO_KIND_TEXT[k] || k, B.kinds[k])).join('') : row(PROMO_KIND_TEXT[kinds[0]] || 'Promo', B.promo)) + '</tbody></table>' +
      '<p class="sp-note">Bonus credit from protected plays is shown at the value you set, apart from cash. Expected is what the check said at save, with the promo.</p>';
  }
  function loadJournal() {
    pb.journalErr = null;
    api('journal').then((data) => { pb.journal = data; }, (err) => { pb.journalErr = err; })
      .then(() => { if (state.page === BUILDER) paint(BUILDER, 'journal', journalHtml()); });
  }
  function revise(body) {
    pb.revising = body.entry_id; pb.reviseErr = null;
    paint(BUILDER, 'journal', journalHtml());
    api('revise-entry', null, body).then(() => {
      pb.settleOpen = null; pb.confirmWithdraw = null;
      loadJournal();
    }, (err) => {
      pb.reviseErr = { id: body.entry_id, text: err.code === 'auth' ? 'Your Owner session has ended.' : err.detail || 'That could not be saved. Try again.' };
    }).then(() => { pb.revising = null; if (state.page === BUILDER) paint(BUILDER, 'journal', journalHtml()); });
  }

  // ---- Odds & EV calculator (owner ask 2026-12-13) --------------------------
  // A free-form calculator under the entry: one bet (moneyline, spread, total
  // or prop), no-vig fair odds, a parlay and a pick'em entry, from numbers the
  // owner types. All the math is lib/sports/odds-calc.mjs (options.oddsCalc),
  // the same code the smoke test checks; nothing is read, saved or sent.
  const OC = options.oddsCalc || null;
  const calc = {
    tab: 'bet',
    bet: { price: '', as: 'auto', chance: '', push: '', stake: '10', bankroll: '', kf: '0.25' },
    novig: { as: 'auto', prices: ['', ''] },
    parlay: { legs: [{ price: '', chance: '', push: '' }, { price: '', chance: '', push: '' }], stake: '10', boost: '', maxBoost: '', bankroll: '', kf: '0.25' },
    pickem: { format: 'power', n: 3, payouts: {}, chances: ['', '', ''], stake: '10', bankroll: '', kf: '0.25' },
  };
  const CALC_TABS = [['bet', 'Single bet'], ['novig', 'No-vig fair odds'], ['parlay', 'Parlay'], ['pickem', 'Pick’em']];
  const cNum = (v) => (v === '' || v == null ? null : Number(v));
  const cPct = (p, d = 1) => (p == null ? '—' : (p * 100).toFixed(d) + '%');
  const cAm = (a) => (a == null ? '—' : a > 0 ? '+' + a : '−' + Math.abs(a));
  const cMoney = (x) => (x == null ? '—' : (x < 0 ? '−$' : '$') + Math.abs(x).toFixed(2));
  const cSigned = (x, d = 1) => (x == null ? '—' : (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x * 100).toFixed(d) + '%');
  const cTone = (v) => (v == null || Math.abs(v) < 0.0005 ? '' : v > 0 ? ' sp-pos' : ' sp-neg');
  const cField = (label, key, value, attrs) => '<label class="sp-field"><span>' + escape(label) + '</span><input data-sp-calc="' + key + '" type="text" autocomplete="off" spellcheck="false" ' + (attrs || '') + ' value="' + escape(value ?? '') + '"></label>';
  const cAs = (key, value) => '<label class="sp-field"><span>Odds format</span><select data-sp-calc="' + key + '">' +
    [['auto', 'Auto'], ['american', 'American'], ['decimal', 'Decimal'], ['cents', 'Cents'], ['implied', 'Chance %']].map(([v, t]) => '<option value="' + v + '"' + (v === value ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>';
  const cKelly = (s) => cField('Bankroll ($, optional)', s + '.bankroll', calc[s].bankroll, 'inputmode="decimal" placeholder="1000"') +
    '<label class="sp-field"><span>Kelly share</span><select data-sp-calc="' + s + '.kf">' + [['1', 'Full'], ['0.5', 'Half'], ['0.25', 'Quarter'], ['0.1', 'Tenth']].map(([v, t]) => '<option value="' + v + '"' + (v === calc[s].kf ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>';
  const cRows = (rows) => '<dl class="sp-calc-kv">' + rows.filter(Boolean).map(([k, v, tone, tip]) => '<div' + (tip ? ' title="' + escape(tip) + '"' : '') + '><dt>' + escape(k) + '</dt><dd class="' + (tone || '').trim() + '">' + escape(v) + '</dd></div>').join('') + '</dl>';
  const cErr = (t) => '<p class="sp-note sp-neg" role="alert">' + escape(t) + '</p>';
  const cVerdict = (v) => ({ positive_ev: 'Positive expected value at your chances.', negative_ev: 'Negative expected value at your chances.', break_even: 'About break-even at your chances.' })[v] || '';
  const cSizing = (z) => !z ? null : z.kelly_full > 0
    ? ['Kelly stake', cPct(z.stake_share, 2) + ' of bankroll' + (z.stake != null ? ' (' + cMoney(z.stake) + ')' : '') + ' at ' + (z.kelly_fraction === 1 ? 'full' : z.kelly_fraction + '×') + ' Kelly; full Kelly ' + cPct(z.kelly_full, 2), '', 'Kelly sizes a bet by its edge and price. Fractions below full give up a little growth for much smaller swings.']
    : ['Kelly stake', 'None: no edge at these chances', ''];

  function calcBetOut() {
    const b = calc.bet;
    if (!String(b.price).trim()) return '<p class="sp-note">Type the odds (−110, +150, 1.91, 62¢ or 55%). Add your chance for the expected value.</p>';
    const R = OC.bet({ price: b.price, as: b.as, chance: b.chance, push: b.push, stake: cNum(b.stake), bankroll: cNum(b.bankroll), kellyFraction: cNum(b.kf) });
    const o = R.odds;
    if (!o) return cErr(R.error);
    const head = cRows([
      ['American', cAm(o.american)], ['Decimal', o.decimal.toFixed(3)], ['Implied chance', cPct(o.implied, 2)], ['Profit per $1', cMoney(o.profit_per_dollar)],
      ['Breakeven', cPct(R.breakeven, 2) + (R.push > 0 ? ' (with a ' + cPct(R.push, 1) + ' push)' : ''), '', 'The win chance where the bet makes nothing on average: (1 − push chance) ÷ decimal odds.'],
    ]);
    if (R.error) return head + cErr(R.error);
    if (R.chance == null) return head;
    return head + '<p class="sp-calc-verdict' + cTone(R.ev_per_dollar) + '">' + escape(cVerdict(R.verdict)) + '</p>' + cRows([
      ['Your edge', Math.abs(R.edge_pts) < 0.05 ? 'At breakeven' : Math.abs(R.edge_pts).toFixed(1) + ' pts ' + (R.edge_pts > 0 ? 'above' : 'below') + ' breakeven', cTone(R.edge_pts)],
      ['Expected value', cSigned(R.ev_per_dollar, 2) + ' of the stake (' + cMoney(R.expected_profit) + ' on ' + cMoney(R.stake) + ')', cTone(R.ev_per_dollar)],
      ['Fair odds', cAm(R.fair_odds.american) + ' (' + R.fair_odds.decimal.toFixed(3) + ')', '', R.push > 0 ? 'Fair odds at your chance once the push is set aside.' : 'The price where your chance breaks even.'],
      R.push > 0 ? ['Win, push, lose', cPct(R.chance) + ' · ' + cPct(R.push) + ' · ' + cPct(R.lose)] : null,
      cSizing(R.sizing),
    ]);
  }
  function calcBetHtml() {
    const b = calc.bet;
    return '<div class="sp-calc-form">' + cField('Odds', 'bet.price', b.price, 'maxlength="12" placeholder="−110"') + cAs('bet.as', b.as) +
      cField('Your chance to win', 'bet.chance', b.chance, 'inputmode="decimal" maxlength="8" placeholder="55%"') +
      cField('Push chance (optional)', 'bet.push', b.push, 'inputmode="decimal" maxlength="8" placeholder="0%"') +
      cField('Stake ($)', 'bet.stake', b.stake, 'inputmode="decimal" maxlength="10"') + cKelly('bet') + '</div>' +
      '<div class="sp-calc-out" data-sp-calc-out aria-live="polite">' + calcBetOut() + '</div>' +
      '<p class="sp-note">Works for moneylines, spreads, totals and props. A push is a whole-number line landing exactly (stake back); a half-point line never pushes.</p>';
  }

  function calcNovigOut() {
    const v = calc.novig;
    if (v.prices.filter((x) => String(x).trim()).length < 2) return '<p class="sp-note">Type the price of every side of one market from one book: both moneylines, a total’s over and under, or all three soccer results.</p>';
    const R = OC.noVig(v.prices, v.as);
    if (R.error) return cErr(R.error);
    return cRows([['Book’s margin', cPct(R.overround - 1, 2) + ' over 100% (hold ' + cPct(R.hold, 2) + ')', '', 'How much the prices add up to over 100%. The book keeps about the hold on balanced action.']]) +
      '<div class="sp-tablewrap"><table class="sp-calc-table"><thead><tr><th>Side</th><th>Price</th><th>Implied</th><th title="Shin method, used across the site">Fair chance</th><th>Fair odds</th><th title="Same margin removed in proportion">Proportional</th><th title="Margin removed with a power curve">Power</th></tr></thead><tbody>' +
      R.sides.map((s) => '<tr><td>' + s.side + '</td><td>' + escape(cAm(s.american)) + '</td><td>' + cPct(s.implied) + '</td><td><b>' + cPct(s.fair) + '</b></td><td>' + escape(cAm(s.fair_odds.american)) + ' (' + s.fair_odds.decimal.toFixed(3) + ')</td><td>' + cPct(s.proportional) + '</td><td>' + cPct(s.power) + '</td></tr>').join('') +
      '</tbody></table></div><p class="sp-note">' + escape(R.note) + ' Copy a fair chance into Single bet or Parlay to price a bet at another book.</p>';
  }
  function calcNovigHtml() {
    const v = calc.novig;
    return '<div class="sp-calc-form">' + v.prices.map((p, i) => cField('Side ' + (i + 1), 'novig.prices.' + i, p, 'maxlength="12" placeholder="' + (i ? '+130' : '−150') + '"')).join('') + cAs('novig.as', v.as) +
      '<span class="sp-calc-acts">' + (v.prices.length < 20 ? '<button type="button" class="sp-chip" data-sp-calc-act="novig-add">Add a side</button>' : '') + (v.prices.length > 2 ? '<button type="button" class="sp-chip" data-sp-calc-act="novig-drop">Remove a side</button>' : '') + '</span></div>' +
      '<div class="sp-calc-out" data-sp-calc-out aria-live="polite">' + calcNovigOut() + '</div>';
  }

  function calcParlayOut() {
    const P = calc.parlay;
    const R = OC.parlay({ legs: P.legs, stake: cNum(P.stake), boost: P.boost, maxBoost: cNum(P.maxBoost), bankroll: cNum(P.bankroll), kellyFraction: cNum(P.kf) });
    if (R.error) return P.legs.filter((l) => String(l.price).trim()).length < 2 ? '<p class="sp-note">Type at least two legs’ odds. Add each leg’s chance for the expected value.</p>' : cErr(R.error);
    const head = cRows([
      ['Parlay odds', cAm(R.american) + ' (' + R.decimal.toFixed(3) + ')' + (R.boosted_decimal ? ', boosted ' + cAm(R.boosted_american) + ' (' + R.boosted_decimal.toFixed(3) + ')' : '')],
      ['Pays', cMoney(R.payout) + ' back on ' + cMoney(R.stake) + ' (' + cMoney(R.to_win) + ' profit)'],
      ['Book’s implied chance', cPct(R.implied, 2), '', 'All legs must win at this chance to break even, before pushes.'],
    ]);
    if (R.status !== 'priced') return head + '<p class="sp-note">' + escape(R.note) + '</p>';
    return head + '<p class="sp-calc-verdict' + cTone(R.ev_per_dollar) + '">' + escape(cVerdict(R.verdict)) + '</p>' + cRows([
      ['Chance all win', cPct(R.chance_all_win, 2) + ' (fair odds ' + cAm(R.fair_american) + ')'],
      R.chance_some_push > 0 ? ['Chance of a push, no loss', cPct(R.chance_some_push, 2) + ' (that leg drops out)'] : null,
      ['Expected value', cSigned(R.ev_per_dollar, 2) + ' of the stake (' + cMoney(R.expected_profit) + ')', cTone(R.ev_per_dollar)],
      ['Book’s hold at your chances', cSigned(R.hold_at_chances, 1), '', 'What the book keeps per $1 if your chances are right; negative means the edge is yours.'],
      cSizing(R.sizing),
    ]) + '<table class="sp-calc-table"><thead><tr><th>Leg</th><th>Odds</th><th>Implied</th><th>Your chance</th><th>Leg edge</th></tr></thead><tbody>' +
      R.legs.map((l) => '<tr><td>' + l.leg + '</td><td>' + escape(cAm(l.american)) + '</td><td>' + cPct(l.implied) + '</td><td>' + cPct(l.chance) + (l.push > 0 ? ' +' + cPct(l.push) + ' push' : '') + '</td><td class="' + cTone(l.edge).trim() + '">' + cSigned(l.edge) + '</td></tr>').join('') +
      '</tbody></table><p class="sp-note">' + escape(R.note) + '</p>';
  }
  function calcParlayHtml() {
    const P = calc.parlay;
    return '<div class="sp-calc-legs">' + P.legs.map((l, i) => '<div class="sp-calc-form"><b class="sp-calc-leg">Leg ' + (i + 1) + '</b>' +
      cField('Odds', 'parlay.legs.' + i + '.price', l.price, 'maxlength="12" placeholder="−110"') +
      cField('Your chance', 'parlay.legs.' + i + '.chance', l.chance, 'inputmode="decimal" maxlength="8" placeholder="55%"') +
      cField('Push (optional)', 'parlay.legs.' + i + '.push', l.push, 'inputmode="decimal" maxlength="8" placeholder="0%"') + '</div>').join('') + '</div>' +
      '<div class="sp-calc-form"><span class="sp-calc-acts">' + (P.legs.length < OC.MAX_PARLAY_LEGS ? '<button type="button" class="sp-chip" data-sp-calc-act="parlay-add">Add a leg</button>' : '') + (P.legs.length > 2 ? '<button type="button" class="sp-chip" data-sp-calc-act="parlay-drop">Remove the last leg</button>' : '') + '</span>' +
      cField('Stake ($)', 'parlay.stake', P.stake, 'inputmode="decimal" maxlength="10"') +
      cField('Profit boost % (optional)', 'parlay.boost', P.boost, 'inputmode="decimal" maxlength="5" placeholder="25"') +
      cField('Boost cap $ (optional)', 'parlay.maxBoost', P.maxBoost, 'inputmode="decimal" maxlength="8"') + cKelly('parlay') + '</div>' +
      '<div class="sp-calc-out" data-sp-calc-out aria-live="polite">' + calcParlayOut() + '</div>';
  }

  function calcPickemOut() {
    const K = calc.pickem;
    const R = OC.pickem({ format: K.format, payouts: K.payouts, chances: K.chances, stake: cNum(K.stake), bankroll: cNum(K.bankroll), kellyFraction: cNum(K.kf) });
    if (R.error) return cErr(R.error);
    const head = cRows([
      ['Breakeven per pick', cPct(R.breakeven_per_pick, 2), '', 'If every pick had this chance, the entry would break even.'],
      R.breakeven_all_hit != null ? ['Breakeven, all hit', cPct(R.breakeven_all_hit, 2)] : null,
    ]);
    if (R.status !== 'priced') return head + '<p class="sp-note">' + escape(R.note) + '</p>';
    // Chance of each number of hits, on the site's shared chart hover.
    const D = R.distribution, bw = 36, gap = 8, H = 110, top = 8, base = 92, W = D.length * (bw + gap) + gap;
    const max = Math.max(...D.map((d) => d.chance), 0.0001);
    const hov = [], bar = D.map((d, i) => {
      const h = Math.max(1, (d.chance / max) * (base - top)), x = gap + i * (bw + gap);
      hov.push({ x: x + bw / 2, y: base - h, label: d.hits + ' of ' + R.picks + ' hit: ' + cPct(d.chance, 2) + (d.pays > 0 ? ', pays ' + d.pays + '×' : ', pays nothing') });
      return '<rect class="' + (d.pays > 0 ? 'sp-calc-pays' : 'sp-calc-miss') + '" x="' + x + '" y="' + (base - h).toFixed(1) + '" width="' + bw + '" height="' + h.toFixed(1) + '" rx="3"></rect><text x="' + (x + bw / 2) + '" y="' + (base + 14) + '" text-anchor="middle">' + d.hits + '</text>';
    }).join('');
    const bars = '<svg class="sp-calc-bars" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + escape('Chance of each number of hits: ' + D.map((d) => d.hits + ' hit ' + cPct(d.chance, 1)).join('; ')) + '"' + hoverAttr(hov) + '>' + bar + '</svg>';
    return head + '<p class="sp-calc-verdict' + cTone(R.ev_per_dollar) + '">' + escape(cVerdict(R.verdict)) + '</p>' + cRows([
      ['Chance all hit', cPct(R.chance_all_hit, 2)],
      ['Chance of losing money', cPct(R.chance_lose_stake, 1)],
      ['Expected value', cSigned(R.ev_per_dollar, 2) + ' of the stake (' + cMoney(R.expected_profit) + ')', cTone(R.ev_per_dollar)],
      R.short_picks.length ? ['Below breakeven', 'pick' + (R.short_picks.length > 1 ? 's ' : ' ') + R.short_picks.join(', '), ' sp-neg'] : null,
      cSizing(R.sizing),
    ]) + bars + '<p class="sp-note">' + escape(R.note) + '</p>';
  }
  function calcPickemHtml() {
    const K = calc.pickem, n = K.n;
    const ks = K.format === 'power' ? [n] : [n, n - 1, n - 2].filter((k) => k >= 1);
    return '<div class="sp-calc-form"><label class="sp-field"><span>Entry type</span><select data-sp-calc="pickem.format"><option value="power"' + (K.format === 'power' ? ' selected' : '') + '>Power</option><option value="flex"' + (K.format === 'flex' ? ' selected' : '') + '>Flex</option></select></label>' +
      '<label class="sp-field"><span>Picks</span><select data-sp-calc="pickem.n">' + [2, 3, 4, 5, 6, 7, 8].map((k) => '<option value="' + k + '"' + (k === n ? ' selected' : '') + '>' + k + '</option>').join('') + '</select></label>' +
      ks.map((k) => cField((k === n ? 'All ' + n : k + ' of ' + n) + ' hit pays (×)', 'pickem.payouts.' + k, K.payouts[k] ?? '', 'inputmode="decimal" maxlength="8" placeholder="' + (k === n ? (n === 2 ? '3' : n === 3 ? '6' : '10') : '1') + '"')).join('') + '</div>' +
      '<div class="sp-calc-form">' + K.chances.map((c, i) => cField('Pick ' + (i + 1) + ' chance', 'pickem.chances.' + i, c, 'inputmode="decimal" maxlength="8" placeholder="55%"')).join('') +
      cField('Stake ($)', 'pickem.stake', K.stake, 'inputmode="decimal" maxlength="10"') + cKelly('pickem') + '</div>' +
      '<div class="sp-calc-out" data-sp-calc-out aria-live="polite">' + calcPickemOut() + '</div>';
  }

  function calcBodyHtml() {
    return calc.tab === 'novig' ? calcNovigHtml() : calc.tab === 'parlay' ? calcParlayHtml() : calc.tab === 'pickem' ? calcPickemHtml() : calcBetHtml();
  }
  function calcOutHtml() {
    return calc.tab === 'novig' ? calcNovigOut() : calc.tab === 'parlay' ? calcParlayOut() : calc.tab === 'pickem' ? calcPickemOut() : calcBetOut();
  }
  function calcHtml() {
    if (!OC) return '';
    return '<section class="sp-calc"><h3>Odds &amp; EV calculator</h3><p class="sp-note">Quick math from numbers you type: odds in every format, a bet’s expected value, fair odds without the vig, a parlay or a pick’em entry. Nothing here is saved or placed.</p>' +
      '<div class="sp-ptabs" role="tablist" aria-label="Calculator">' + CALC_TABS.map(([k, t]) => '<button type="button" role="tab" data-sp-calc-tab="' + k + '" aria-selected="' + (calc.tab === k) + '" tabindex="' + (calc.tab === k ? '0' : '-1') + '">' + escape(t) + '</button>').join('') + '</div>' +
      '<div data-sp-part="calc-body" role="tabpanel">' + calcBodyHtml() + '</div></section>';
  }
  // Writes one typed value into the calculator state from its data-sp-calc
  // path ("bet.price", "parlay.legs.1.chance", "pickem.payouts.3").
  function calcSet(path, value) {
    const keys = path.split('.');
    let o = calc;
    for (let i = 0; i < keys.length - 1; i++) { if (!Object.prototype.hasOwnProperty.call(o, keys[i])) return false; o = o[keys[i]]; if (o == null || typeof o !== 'object') return false; }
    const last = keys[keys.length - 1];
    const okKey = Array.isArray(o) ? /^\d+$/.test(last) && Number(last) < o.length
      : keys[keys.length - 2] === 'payouts' ? /^\d+$/.test(last)
      : Object.prototype.hasOwnProperty.call(o, last) && typeof o[last] === 'string';
    if (!okKey) return false;
    o[last] = String(value);
    return true;
  }
  function calcInput(t) {
    const path = t.getAttribute('data-sp-calc');
    if (path === 'pickem.n') {
      const n = Number(t.value), K = calc.pickem;
      K.n = n; K.payouts = {}; K.chances = Array.from({ length: n }, (_, i) => K.chances[i] || '');
      paint(BUILDER, 'calc-body', calcBodyHtml()); return;
    }
    if (path === 'pickem.format') { calc.pickem.format = t.value; calc.pickem.payouts = {}; paint(BUILDER, 'calc-body', calcBodyHtml()); return; }
    if (!calcSet(path, t.value)) return;
    const out = root(BUILDER)?.querySelector('[data-sp-calc-out]');
    if (out) out.innerHTML = calcOutHtml();
  }
  function calcClick(t) {
    const tab = t.closest('[data-sp-calc-tab]');
    if (tab) {
      calc.tab = tab.getAttribute('data-sp-calc-tab');
      root(BUILDER)?.querySelectorAll('[data-sp-calc-tab]').forEach((b) => { const on = b === tab; b.setAttribute('aria-selected', String(on)); b.setAttribute('tabindex', on ? '0' : '-1'); });
      paint(BUILDER, 'calc-body', calcBodyHtml());
      return true;
    }
    const act = t.closest('[data-sp-calc-act]');
    if (!act) return false;
    const a = act.getAttribute('data-sp-calc-act');
    if (a === 'novig-add' && calc.novig.prices.length < 20) calc.novig.prices.push('');
    else if (a === 'novig-drop' && calc.novig.prices.length > 2) calc.novig.prices.pop();
    else if (a === 'parlay-add' && calc.parlay.legs.length < OC.MAX_PARLAY_LEGS) calc.parlay.legs.push({ price: '', chance: '', push: '' });
    else if (a === 'parlay-drop' && calc.parlay.legs.length > 2) calc.parlay.legs.pop();
    paint(BUILDER, 'calc-body', calcBodyHtml());
    return true;
  }

  function builderHtml(s) {
    const steps = [
      ['Add picks', 'Add 1 to 6 picks: player lines (stat, over or under, the line) or game bets (who wins, the spread, win by X or more, the game total, a team total). Add them here, from a player on the NBA and NFL pages, or from a game’s Team bets.'],
      ['Enter the payout', 'Pick’em apps (PrizePicks, Betr): type the power or flex payout. Sportsbooks and Kalshi: choose Parlay and type each bet’s odds (−110, 1.91 or 62¢) or the whole parlay’s price. The site never guesses one.'],
      ['Check the odds', 'Each pick shows its record against the line, the model’s chance and fair odds (game bets also the books’). The entry shows the chance all win, fair odds, your odds and the edge. Picks from one game are priced with how such results moved together in past games; picks on the same number (LAL to win and LAL −5.5) are priced exactly together.'],
      ['Save a paper pick', 'Save before the games start. The journal grades it from the final stats.'],
      ['Screenshots', 'Send a slip screenshot to Claude or ChatGPT; it can open this page with the picks filled in for you to check and save.'],
    ];
    return dayStrip(s) + '<div class="sp-grid"><div class="sp-board">' +
      '<h3>Add a pick</h3><div data-sp-part="add">' + addHtml() + '</div>' +
      '<h3 class="sp-gap">Entry</h3><div data-sp-part="legs">' + legsHtml() + '</div><div data-sp-part="settings">' + settingsHtml() + '</div>' +
      '<div data-sp-part="payouts">' + payoutsHtml() + '</div>' +
      '<div data-sp-part="eval" aria-live="polite">' + evalHtml() + '</div>' +
      '<div data-sp-part="compare" aria-live="polite">' + compareHtml() + '</div>' +
      '<div data-sp-part="save">' + saveHtml() + '</div><div data-sp-part="save-msg" aria-live="polite">' + saveMsgHtml() + '</div></div>' +
      '<details class="sp-builder-help"><summary>How Pick Builder works</summary><ol class="sp-steps">' + steps.map((st) => '<li><b>' + escape(st[0]) + '</b><span>' + escape(st[1]) + '</span></li>').join('') + '</ol></details></div>' +
      calcHtml() +
      '<section class="sp-journal"><h3>Paper journal</h3><div data-sp-part="journal" aria-live="polite">' + journalHtml() + '</div></section>' +
      '<p class="sp-foot">Paper picks only. The game pages read lines through PropLine. Nothing is placed and no AI model is called by this page.</p>';
  }

  function paint(page, name, html) {
    const el = part(page, name);
    if (el) el.innerHTML = html;
    if (page === 'sports-nba' && (name === 'player' || name === 'ptab')) nbaControls?.latest();
    if (el && (name === 'player' || name === 'chart' || name === 'chart-body' || name === 'view')) fitCharts(page);
    if (el && name === 'player' && cardsFor(leagueOf(page))) cards.painted(page);
  }

  function render(page) {
    const el = root(page);
    if (!el) return;
    if (!options.owner()) { el.innerHTML = emptyBox('Owner sign-in required.'); return; }
    if (state.error && !state.status) {
      const auth = state.error.code === 'auth';
      el.innerHTML = '<div class="sp-empty"><b>' + (auth ? 'Your Owner session has ended.' : 'The Sports data could not be loaded.') + '</b>' +
        (auth ? '<p><a href="/welcome.html">Sign in again</a></p>' : '<p><button type="button" class="sp-retry" data-sp-retry="status">Try again</button></p>') + '</div>';
      return;
    }
    if (!state.status) { el.textContent = 'Loading…'; return; }
    el.innerHTML = page === 'sports-pick-builder' ? builderHtml(state.status) : leagueHtml(state.status, leagueOf(page));
    if (leagueOf(page)) { syncPlayerMode(page, leagueOf(page)); refocus(page, league(leagueOf(page))); }
    fitCharts(page);
    if (cardsFor(leagueOf(page)) && part(page, 'player')) cards.painted(page);
  }
  // A player closed by Back is followed by a full redraw, which drops the
  // focus put back on the name; the redraws in the next few seconds restore it.
  function refocus(page, L) {
    const R = L.refocus;
    if (!R || Date.now() > R.until) { L.refocus = null; return; }
    if (focusLost()) focusIn(page, R.sel);
  }

  function loadBoard(page, lg, manual, force) {
    const L = league(lg), seq = ++L.boardSeq;
    L.boardErr = null;
    api('board', { sport: lg, tz: zone() }).then((data) => { if (seq === L.boardSeq) L.board = data; }, (err) => { if (seq === L.boardSeq) L.boardErr = err; })
      .then(() => { if (state.page === page && seq === L.boardSeq) paint(page, 'board', boardHtml(lg)); });
    loadProps(page, lg, manual, force);
  }
  // `manual` = the "Refresh lines & injuries" button: show that it is working
  // at once, ask the server to re-read the feeds, and say when it finished.
  function loadProps(page, lg, manual, force) {
    const L = league(lg);
    // A board priced with a payout just checked was built for this page: the
    // next look waits until that payout expires (lib/sports/saved-board.mjs).
    if (!manual && !force && Date.parse(L.props?.poll_after_utc) > Date.now()) return;
    const seq = ++L.propsSeq;
    host.clearTimeout(L.propsTimer);
    L.propsPending = true; L.propsErr = null;
    if (manual) { L.propsNote = ''; if (state.page === page) paint(page, 'board', boardHtml(lg)); }
    api('props', { sport: lg, tz: zone(), refresh: manual || force ? 1 : null }).then((data) => {
      if (seq === L.propsSeq) { L.props = data; L.propsErr = null; }
    }, (err) => { if (seq === L.propsSeq) { L.propsErr = err; if (lg !== 'nba') L.props = null; } }).then(() => {
      finishProps(page, lg, L, seq, manual);
    });
  }
  function finishProps(page, lg, L, seq, manual) {
      if (seq !== L.propsSeq) return;
      L.propsPending = false;
      if (manual) L.propsNote = L.propsErr ? 'Refresh failed. Try again in a minute.' : 'Refreshed at ' + fmtClock(new Date().toISOString(), zone()) + '.';
      if (state.page === page) paint(page, 'board', boardHtml(lg));
      const next = L.props?.refresh_after_utc || L.props?.expires_utc;
      const delay = L.props ? Math.max(lg === 'nba' ? 30000 : 1000, Math.min(120000, Date.parse(next) - Date.now()), Math.min(600000, Date.parse(L.props.poll_after_utc) - Date.now() + 1000) || 0) : 120000;
      // The next look is never a forced feed read (2026-12-22) and never a
      // build (2026-12-24): it gets the last saved board (one store read).
      // Only the Refresh button builds one.
      L.propsTimer = host.setTimeout(() => {
        const pane = doc.getElementById('page-pane-' + page);
        if (state.page === page && L.view === 'games' && pane && !pane.hidden && !doc.hidden && options.owner()) { loadBoard(page, lg, false, false); }
      }, delay);
  }
  function openGame(page, lg, id) {
    const L = league(lg);
    L.gameId = id; L.game = null; L.gameErr = null;
    if (L.tb) L.tb.line = '';
    paint(page, 'game', gamePanelHtml(lg)); paint(page, 'board', boardHtml(lg));
    L.glh = null; L.gbk = null; L.gwx = null;
    api('game', { sport: lg, id }).then((data) => { if (L.gameId === id) L.game = data; }, (err) => { if (L.gameId === id) L.gameErr = err; })
      .then(() => {
        if (L.gameId === id && L.game && L.game.game) loadGameLines(page, lg, id, L.game.game.start_utc);
        if (L.gameId === id && L.game && L.game.game) loadGameBooks(page, lg, id, L.game.game.start_utc);
        if (L.gameId === id && L.game && L.game.weather && L.game.weather.state !== 'indoors') loadGameWeather(page, lg, id);
        if (state.page === page && L.gameId === id) paint(page, 'game', gamePanelHtml(lg));
      });
  }
  // The open player lives in the address (?player=) so the browser's Back
  // button closes the player page and a link opens it.
  const embedded = () => !!(doc.documentElement && doc.documentElement.classList && doc.documentElement.classList.contains('is-embed'));
  function urlPlayer() {
    try { const v = new URLSearchParams(host.location.search).get('player'); return v && /^[A-Za-z0-9._:-]{1,40}$/.test(v) ? v : null; } catch (_) { return null; }
  }
  function setPlayerUrl(id, push) {
    try {
      const u = new URL(host.location.href);
      if (id) u.searchParams.set('player', id); else u.searchParams.delete('player');
      const next = u.pathname + u.search + u.hash;
      if (next === host.location.pathname + host.location.search + host.location.hash) return false;
      const add = push && !embedded();
      if (add) host.history.pushState(host.history.state, '', next); else host.history.replaceState(host.history.state, '', next);
      return add;
    } catch (_) { return false; }
  }
  function syncPlayerMode(page, lg) {
    const el = root(page);
    if (el && el.classList) el.classList.toggle('sp-has-player', !!league(lg).playerId);
  }
  function scrollToPage(page) {
    const el = root(page);
    if (!el || !el.getBoundingClientRect || !host.scrollTo) return;
    const y = host.scrollY || 0, top = el.getBoundingClientRect().top + y - 72;
    if (y > top) host.scrollTo(0, Math.max(0, top));
  }
  // Keyboard focus follows the page: onto the back button when a player
  // opens, back to the name that opened it when it closes.
  function focusIn(page, sel) {
    const el = root(page), b = el && el.querySelector(sel);
    if (b && b.focus && b.offsetParent !== null) { try { b.focus({ preventScroll: true }); } catch (_) { b.focus(); } return true; }
    return false;
  }
  const focusLost = () => !doc.activeElement || doc.activeElement === doc.body || !doc.documentElement.contains(doc.activeElement);
  function openPlayer(page, lg, id, how, from) {
    const L = league(lg), fromUrl = how === 'url', wasOpen = !!L.playerId;
    if (!wasOpen) L.returnY = fromUrl ? null : host.scrollY || 0;
    if (!fromUrl) { const pushed = setPlayerUrl(id, !wasOpen); if (!wasOpen) L.playerPushed = pushed; }
    if (lg === 'nba') nbaView?.start(id, from);
    L.playerId = id; L.player = null; L.playerErr = null; L.logAll = false; L.ptab = 'overview'; L.lh = null; L.pwx = null;
    // From the card view's player strip the reader stays where they are.
    const strip = how === 'strip', first = strip ? '[data-sp-cv-player="' + String(id).replace(/["\\]/g, '') + '"]' : '[data-sp-close="player"]';
    paint(page, 'player', playerPanelHtml(lg));
    syncPlayerMode(page, lg);
    if (!strip) scrollToPage(page);
    if (!fromUrl) focusIn(page, first);
    api('player', { sport: lg, id }).then((data) => { if (L.playerId === id) L.player = data; }, (err) => { if (L.playerId === id) L.playerErr = err; })
      .then(() => {
        if (state.page !== page || L.playerId !== id) return;
        const r = part(page, 'player'), had = !fromUrl && r && r.contains(doc.activeElement);
        paint(page, 'player', playerPanelHtml(lg));
        if (lg === 'nba' && nbaView && L.player && L.ptab === 'overview' && L.player.next_game) loadPlayerLines(page, lg);
        if (had || (!fromUrl && focusLost())) focusIn(page, first);
      });
  }
  // `fromUrl`: the address already changed (Back, a link). `direct`: close
  // now and leave the history alone (Open game from the player page).
  function closePlayer(page, lg, fromUrl, direct) {
    const L = league(lg);
    if (!L.playerId) return;
    if (!fromUrl && !direct && L.playerPushed && urlPlayer() === L.playerId && host.history && host.history.back) { L.playerPushed = false; host.history.back(); return; }
    const y = direct ? null : L.returnY, was = L.playerId;
    L.playerId = null; L.player = null; L.playerErr = null; L.playerPushed = false; L.returnY = null;
    if (!fromUrl) setPlayerUrl(null, false);
    paint(page, 'player', '');
    syncPlayerMode(page, lg);
    const sel = '.sp-board [data-sp-player="' + String(was).replace(/["\\]/g, '') + '"]';
    if (!direct && focusLost()) focusIn(page, sel);
    L.refocus = direct ? null : { sel, until: Date.now() + 4000 };
    if (y != null) host.setTimeout(() => host.scrollTo(0, y), 0);
  }
  function syncPlayerFromUrl(page, lg) {
    const id = urlPlayer(), L = league(lg);
    if (id && id !== L.playerId) openPlayer(page, lg, id, 'url');
    else if (!id && L.playerId) closePlayer(page, lg, true);
  }
  let searchTimer = null, lnTimer = null;
  // A team code typed in the Games search ("bos", "bos chi", "bos @ bkn")
  // narrows the board to those games (2026-12-13); a name still searches
  // players. Codes only, so a name like "Ja" never hides games.
  function boardTeams(lg, q) {
    const toks = tokens(String(q || '').replace(/@/g, ' ')).filter((t) => t !== 'at' && t !== 'vs');
    const games = (league(lg).board && league(lg).board.games) || [];
    if (!toks.length || !games.length) return null;
    const codes = new Set();
    games.forEach((g) => { codes.add(fold(g.away_team)); codes.add(fold(g.home_team)); });
    return toks.every((t) => codes.has(t)) ? toks : null;
  }
  function search(page, lg, q) {
    const L = league(lg);
    L.query = q;
    const fk = (boardTeams(lg, q) || []).join(' ');
    if (fk !== (L.boardFilter || '')) { L.boardFilter = fk; paint(page, 'board', boardHtml(lg)); }
    host.clearTimeout(searchTimer);
    if (q.trim().length < 2) { L.results = null; L.searchErr = null; paint(page, 'results', ''); return; }
    searchTimer = host.setTimeout(() => {
      api('players', { sport: lg, q }).then((data) => { if (L.query === q) { L.results = data; L.searchErr = null; } }, (err) => { if (L.query === q) L.searchErr = err; })
        .then(() => { if (state.page === page && L.query === q) paint(page, 'results', resultsHtml(lg)); });
    }, 250);
  }

  // Player and team stats load once per season and window, then sort and
  // filter in the page.
  const tableKey = (lg, Q, which) => (Q.season || '') + '|' + (which === 'leaders' ? Q.window : '') + '|' + (lg === 'soccer' ? Q.comp || '' : '');
  function loadTable(page, lg, which) {
    const Q = league(lg)[which];
    const key = tableKey(lg, Q, which);
    Q.key = key; Q.err = null;
    if (Q.cache[key]) { Q.data = Q.cache[key]; paint(page, 'view', viewHtml(lg)); return; }
    Q.data = null;
    paint(page, 'view', viewHtml(lg));
    const params = { sport: lg };
    if (Q.season) params.season = Q.season;
    if (which === 'leaders') params.window = Q.window;
    if (lg === 'soccer' && Q.comp) params.league = Q.comp;
    api(which, params).then((data) => { Q.cache[key] = data; if (Q.key === key) Q.data = data; }, (err) => { if (Q.key === key) Q.err = err; })
      .then(() => { if (state.page === page && league(lg).view === (which === 'leaders' ? 'players' : 'teams') && Q.key === key) paint(page, 'view', viewHtml(lg)); });
  }
  function showView(page, lg, v) {
    const L = league(lg);
    L.view = v;
    if (lg === 'nba') nbaView?.reveal(part(page, 'league-nav')?.querySelector('[data-sp-view="' + v + '"]'));
    root(page)?.querySelectorAll('[data-sp-view]').forEach((b) => b.setAttribute('aria-pressed', b.getAttribute('data-sp-view') === v ? 'true' : 'false'));
    if (v === 'players' && !L.leaders.data) loadTable(page, lg, 'leaders');
    else if (v === 'teams' && !L.teams.data) loadTable(page, lg, 'teams');
    else paint(page, 'view', viewHtml(lg));
    if (v === 'record') loadPropRecord(page, lg);
    if (v === 'futures' && !L.futures) loadFutures(page, lg);
    if (v === 'lines' && !L.lines.pending && (!L.lines.data || Date.parse(L.lines.data.checked_utc || L.lines.data.generated_utc) < Date.now() - 2 * 60000)) loadLines(page, lg);
    if (v === 'best-bets') {
      // A manual refresh or scan can supersede the open Rankings tab's cache.
      const updated = lg === 'nba' && !L.bestDate && Date.parse(L.props?.rankings?.generated_utc) > Date.parse(L.best?.generated_utc);
      if (!L.best || updated || Date.parse(L.best.generated_utc) < Date.now() - 10 * 60000) loadBestBets(page, lg);
    }
    if (v === 'games' && ((!L.board && !L.boardErr) || !L.props || Date.parse(L.props.expires_utc) <= Date.now())) loadBoard(page, lg);
  }
  let lineTimer = null;
  // The Team bets checker: a new bet kind or team redraws the form, a typed
  // line or price only the answer.
  function tbChange(page, lg, t) {
    const s = tbState(lg), k = t.getAttribute('data-sp-tb');
    if (['market', 'team', 'side', 'line', 'price'].indexOf(k) < 0 || !league(lg).game) return;
    s[k] = String(t.value).slice(0, 12);
    if (k === 'market') s.line = '';
    if (k === 'market' || k === 'team') { paint(page, 'tb-form', tbFormHtml(lg)); focusIn(page, '[data-sp-tb="' + k + '"]'); }
    else paint(page, 'tb-result', tbResultHtml(lg));
  }
  // League page controls (charts, game panel, player and team stats).
  function leagueChange(page, lg, t) {
    const L = league(lg);
    if (cardsFor(lg) && cards.change(page, lg, t)) return;
    if (t.matches('[data-sp-bb-list]')) {
      L.bestList = t.value;
      root(page).querySelectorAll('[data-sp-bb-group]').forEach((group) => {
        group.hidden = L.bestList !== 'all' && group.getAttribute('data-sp-bb-group') !== L.bestList;
      });
      return true;
    }
    if (t.matches('[data-sp-game-section]') && GAME_SECTIONS.some(([key]) => key === t.value)) {
      L.gameSection = t.value;
      try { host.localStorage.setItem('stonks-sports-game-section-' + lg, t.value); } catch (_) {}
      root(page).querySelectorAll('[data-sp-game-group]').forEach((group) => {
        group.hidden = t.value !== 'all' && group.getAttribute('data-sp-game-group') !== t.value;
      });
      // Line moves was sized while hidden: draw it again at its real width.
      if ((t.value === 'all' || t.value === 'markets') && part(page, 'game-lines')?.querySelector('.sp-ch-wrap')) paint(page, 'game-lines', gameLinesHtml(lg));
      return true;
    }
    if (t.matches('[data-sp-chart-stat]')) { L.chart.stat = t.value; paint(page, 'chart', chartHtml(lg)); return true; }
    if (t.matches('[data-sp-chart-stat2]')) { L.chart.stat2 = t.value; paint(page, 'chart-body', chartBodyHtml(lg)); return true; }
    if (t.matches('[data-sp-tb]')) { tbChange(page, lg, t); return true; }
    if (t.matches('[data-sp-game-stat]')) { L.gameStat = t.value; paint(page, 'game', gamePanelHtml(lg)); return true; }
    const N = L.lines;
    if (t.matches('[data-nb-ln-stat]')) {
      N.stat = t.value;
      N.all = false;
      paint(page, 'ln-body', linesBody(lg));
      focusIn(page, '[data-sp-part="ln-body"] [data-nb-quick][aria-pressed="true"]') || focusIn(page, '[data-nb-ln-stat]');
      return true;
    }
    if (t.matches('[data-sp-ln-game]')) { N.game = t.value; N.all = false; paint(page, 'ln-body', linesBody(lg)); return true; }
    if (t.matches('[data-sp-ln-offer]') && LN_OFFERS.some(([k]) => k === t.value)) { N.offer = t.value; N.all = false; paint(page, 'ln-body', linesBody(lg)); return true; }
    if (t.matches('[data-sp-ln-sort]') && LN_SORTS.some(([k]) => k === t.value)) { N.sort = t.value; N.dir = t.value === 'name' || t.value === 'time' ? 'asc' : 'desc'; N.all = false; paint(page, 'ln-body', linesBody(lg)); return true; }
    const Q = L.leaders, T = L.teams;
    if (t.matches('[data-sp-lead-season]')) { Q.season = Number(t.value); Q.all = false; loadTable(page, lg, 'leaders'); return true; }
    if (t.matches('[data-sp-lead-comp]')) { Q.comp = t.value; Q.team = ''; Q.all = false; loadTable(page, lg, 'leaders'); return true; }
    if (t.matches('[data-sp-team-comp]')) { T.comp = t.value; loadTable(page, lg, 'teams'); return true; }
    if (t.matches('[data-sp-lead-team]')) { Q.team = t.value; Q.all = false; }
    else if (t.matches('[data-sp-lead-group]')) { Q.group = t.value; Q.all = false; }
    else if (t.matches('[data-sp-lead-min]')) { Q.min = Number(t.value); Q.all = false; }
    else if (t.matches('[data-sp-lead-sort]')) { Q.sort = t.value; Q.dir = 'desc'; }
    else if (t.matches('[data-sp-team-season]')) { T.season = Number(t.value); loadTable(page, lg, 'teams'); return true; }
    else if (t.matches('[data-sp-team-stat]')) { T.stat = t.value; paint(page, 'team-body', teamsBody(lg)); return true; }
    else if (t.matches('[data-sp-team-side]')) { T.side = t.value; paint(page, 'team-body', teamsBody(lg)); return true; }
    else return false;
    paint(page, 'lead-body', leadersBody(lg));
    return true;
  }
  function leagueClick(page, lg, t) {
    const L = league(lg), Q = L.leaders, T = L.teams;
    let b;
    if (cardsFor(lg) && cards.click(page, lg, t)) return true;
    if ((b = t.closest('[data-sp-ptab]'))) {
      L.ptab = b.getAttribute('data-sp-ptab');
      root(page)?.querySelectorAll('[data-sp-ptab]').forEach((x) => { x.setAttribute('aria-selected', x === b ? 'true' : 'false'); x.setAttribute('tabindex', x === b ? '0' : '-1'); });
      const body = part(page, 'ptab');
      if (body) body.setAttribute('aria-label', b.getAttribute('aria-label') || b.textContent);
      if (L.ptab === 'lines') { loadPlayerLines(page, lg); fitLines(page); }
      if (L.ptab === 'books') loadPlayerBooks(page, lg);
      if (L.ptab === 'range') loadPlayerRange(page, lg);
      if (L.ptab === 'weather') loadPlayerWeather(page, lg);
      if (L.player) { paint(page, 'ptab', playerTabHtml(lg, L.ptab)); fitCharts(page); }
      return true;
    }
    if ((b = t.closest('[data-sp-pr-stat]')) && L.player) { L.prStat = b.getAttribute('data-sp-pr-stat'); loadPlayerRange(page, lg); paint(page, 'ptab', playerTabHtml(lg, 'range')); return true; }
    if ((b = t.closest('[data-sp-lh-game]')) && L.lh) { L.lh.pick = b.getAttribute('data-sp-lh-game'); L.lh.stat = null; fitLines(page); paint(page, 'ptab', playerTabHtml(lg, 'lines')); return true; }
    if ((b = t.closest('[data-sp-lh-stat]')) && L.lh) { L.lh.stat = b.getAttribute('data-sp-lh-stat'); fitLines(page); paint(page, 'ptab', playerTabHtml(lg, 'lines')); return true; }
    if ((b = t.closest('[data-sp-bk-player]'))) {
      openPlayer(page, lg, b.getAttribute('data-sp-bk-player'));
      L.ptab = 'books'; loadPlayerBooks(page, lg);
      return true;
    }
    if ((b = t.closest('[data-sp-lh-player]'))) {
      const id = b.getAttribute('data-sp-lh-player'), st = b.getAttribute('data-sp-lh-player-stat'), gid = L.gameId;
      openPlayer(page, lg, id);
      L.ptab = 'lines'; loadPlayerLines(page, lg);
      if (L.lh) { L.lh.pick = gid; L.lh.stat = st; }
      return true;
    }
    if ((b = t.closest('[data-sp-pp-game]'))) {
      const id = b.getAttribute('data-sp-pp-game');
      closePlayer(page, lg, false, true);
      if (L.view !== 'games') showView(page, lg, 'games');
      openGame(page, lg, id);
      const el = part(page, 'game');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
      return true;
    }
    if (lg === 'nba' && (b = t.closest('[data-sp-nba-export]'))) { exportNBAResearch(page, b.getAttribute('data-sp-nba-export'), b.getAttribute('data-sp-nba-season')); return true; }
    if (lg === 'nba' && (b = t.closest('[data-sp-nba-evaluate], [data-sp-nba-save]'))) { evaluateNBAPair(page, b.getAttribute('data-sp-nba-evaluate') || b.getAttribute('data-sp-nba-save'), b.hasAttribute('data-sp-nba-save')); return true; }
    if (t.closest('[data-sp-tb-add]') && L.game && L.game.game) {
      const g = L.game.game, s = tbState(lg), fc = L.game.team_bets && L.game.team_bets.forecast;
      const def = fc ? tbDefaultLine(fc, g, s, lg) : null;
      const raw = s.market === 'moneyline' ? null : s.line === '' ? def : Number(s.line);
      // The checker reads "win by 7.5" as 8 or more; the pick takes whole points.
      const line = s.market === 'win_by' && Number.isFinite(raw) ? Math.ceil(raw) : raw;
      const b = { market: s.market, team: s.market === 'total' ? null : s.team, side: s.market === 'moneyline' || s.market === 'spread' || s.market === 'win_by' ? 'over' : s.side, line };
      const err = addTeamPick(lg, g, b);
      const n = draft().legs.length;
      paint(page, 'tb-msg', err ? '<span class="sp-bad">' + escape(err) + '</span>' : 'Added ' + escape(teamPickLabel(b)) + '. The entry has ' + n + ' pick' + (n === 1 ? '' : 's') + '. <button type="button" class="sp-link" data-sp-goto="' + BUILDER + '">Open Pick Builder</button>');
      return true;
    }
    if (t.closest('[data-sp-record-export]')) { exportPropRecord(page, lg); return true; }
    if (t.closest('[data-sp-record-refresh]')) { loadPropRecord(page, lg); return true; }
    if ((b = t.closest('[data-sp-props-refresh]'))) { if (!b.disabled && !L.propsPending) loadBoard(page, lg, true); return true; }
    if (lg === 'nba' && (b = t.closest('[data-sp-stat-picker]'))) {
      L.nbaStatPicker = b.getAttribute('data-sp-stat-picker');
      paint(page, 'board', boardHtml('nba'));
      doc.getElementById('page-pane-' + page)?.querySelector('[data-sp-stat-picker="' + L.nbaStatPicker + '"]')?.focus();
      return true;
    }
    if ((b = t.closest('[data-sp-slate-check-payout]'))) { checkNBASlatePayout(page, b.getAttribute('data-sp-slate-day'), b.getAttribute('data-sp-slate-check-payout')); return true; }
    if ((b = t.closest('[data-sp-slate-custom-check]'))) { checkNBASlatePayout(page, b.getAttribute('data-sp-slate-custom-check'), null); return true; }
    if ((b = t.closest('[data-sp-slate-add]'))) {
      const S = nbaSlateRow(b.getAttribute('data-sp-slate-add'), b.getAttribute('data-sp-slate-pair-id')), d = draft();
      const games = S?.picks.map((p) => L.board?.games.find((g) => g.game_id === p.game_id)) || [];
      if (!S || S.picks.length !== 2 || Date.parse(S.expires_utc) <= Date.now() || games.some((g, i) => !g || g.status !== 'scheduled' || g.time_tbd || Math.min(Date.parse(g.start_utc), Date.parse(S.picks[i].start_utc)) <= Date.now()))
        L.propsMsg = 'This pair expired. Refresh the lines before adding it.';
      else if (d.legs.length > MAX_PICKS - 2) L.propsMsg = 'Make room for two picks in the entry first.';
      else if (S.picks.some((p) => d.legs.some((l) => l.sport === 'nba' && l.game_id === p.game_id && l.player_id === p.player_id && l.stat === p.stat))) L.propsMsg = 'One of these selections is already in the entry.';
      else {
        S.picks.forEach((p, i) => d.legs.push({ sport: 'nba', player_id: p.player_id, player_name: p.player_name, team: p.team, game_id: p.game_id,
          matchup: games[i].away_team + '@' + games[i].home_team, game_start_utc: games[i].start_utc,
          stat: p.stat, side: p.side, threshold: p.threshold, offer_type: p.offer_type || 'standard', probability: p.market?.probability ?? p.probability ?? null,
          probability_source: (p.market?.probability ?? p.probability) != null ? 'book' : null }));
        const carry = d.legs.length === 2 && S.payout && Date.parse(S.payout.expires_utc) > Date.now();
        d.payouts = carry ? { 2: S.payout.multiplier } : {};
        if (d.legs.length === 2) { d.operator = 'prizepicks'; d.format = 'power'; }
        delete d.payout_quote;
        if (carry) d.payout_quote = { signature: payoutSignature(d), expires_utc: S.payout.expires_utc };
        saveDraft(); L.propsMsg = carry ? 'Added both picks and the checked payout to Pick Builder.' : 'Added both slate picks. Enter the actual entry payout in Pick Builder.';
      }
      paint(page, 'board', boardHtml(lg)); return true;
    }
    if ((b = t.closest('[data-sp-prop-add]'))) {
      const gameId = b.getAttribute('data-sp-prop-add'), P = L.props;
      const game = L.board?.games.find((g) => g.game_id === gameId);
      const result = P?.games.find((g) => g.game_id === gameId);
      const active = lg === 'nba' && L.nbaStatPicker === 'opportunity' ? result?.opportunity : result;
      const p = active?.picks[Number(b.getAttribute('data-sp-prop-index'))];
      const d = draft();
      if (!p || !game || game.status !== 'scheduled' || game.time_tbd || Date.parse(game.start_utc) <= Date.now() || Date.parse(p.start_utc) <= Date.now() || Date.parse(active?.expires_utc || P.expires_utc) <= Date.now()) { L.propsMsg = 'This pick expired. Refresh the lines before adding it.'; }
      else if (d.legs.length >= MAX_PICKS) L.propsMsg = 'The entry already has 6 picks.';
      else if (d.legs.some((l) => l.sport === lg && l.game_id === gameId && l.player_id === p.player_id && l.stat === p.stat)) L.propsMsg = 'That player and stat is already in the entry.';
      else {
        d.legs.push({ sport: lg, player_id: p.player_id, player_name: p.player_name, team: p.team, game_id: gameId,
          matchup: game.away_team + '@' + game.home_team, game_start_utc: game.start_utc,
          stat: p.stat, side: p.side, threshold: p.threshold, probability: null, probability_source: null });
        d.payouts = {}; saveDraft(); L.propsMsg = 'Added ' + p.player_name + '. Enter the actual entry payout in Pick Builder.';
      }
      paint(page, 'board', boardHtml(lg)); return true;
    }
    if ((b = t.closest('[data-sp-move-tab]'))) {
      const key = b.getAttribute('data-sp-move-tab'), step = Number(b.getAttribute('data-step'));
      const from = L.viewOrder.indexOf(key), to = from + step;
      if (from < 0 || Math.abs(step) !== 1 || to < 0 || to >= L.viewOrder.length) return true;
      [L.viewOrder[from], L.viewOrder[to]] = [L.viewOrder[to], L.viewOrder[from]];
      try { host.localStorage.setItem('stonks-sports-tabs-' + lg, JSON.stringify(L.viewOrder)); } catch (_) {}
      const title = (viewTab(lg, key) || [key, key])[1];
      paint(page, 'league-nav', leagueNav(lg, true, title + ' moved to position ' + (to + 1) + ' of ' + L.viewOrder.length));
      const row = '[data-sp-move-tab="' + key + '"]';
      const next = part(page, 'league-nav')?.querySelector(row + '[data-step="' + step + '"]:enabled') ||
        part(page, 'league-nav')?.querySelector(row + ':enabled');
      next?.focus();
      return true;
    }
    if ((b = t.closest('[data-sp-view]'))) { showView(page, lg, b.getAttribute('data-sp-view')); return true; }
    const N = L.lines;
    if ((b = t.closest('[data-sp-ln-stat]'))) { N.stat = b.getAttribute('data-sp-ln-stat'); N.all = false; paint(page, 'ln-body', linesBody(lg)); focusIn(page, '[data-sp-ln-stat="' + N.stat + '"]'); return true; }
    if ((b = t.closest('[data-sp-ln-side]'))) {
      N.side = b.getAttribute('data-sp-ln-side') === 'under' ? 'under' : 'over';
      root(page)?.querySelectorAll('[data-sp-ln-side]').forEach((x) => x.setAttribute('aria-pressed', x.getAttribute('data-sp-ln-side') === N.side ? 'true' : 'false'));
      paint(page, 'ln-body', linesBody(lg)); return true;
    }
    if ((b = t.closest('[data-sp-lnsort]'))) {
      const k = b.getAttribute('data-sp-lnsort');
      N.dir = N.sort === k ? (N.dir === 'asc' ? 'desc' : 'asc') : k === 'name' || k === 'time' ? 'asc' : 'desc';
      N.sort = k; N.all = false;
      const sel = root(page)?.querySelector('[data-sp-ln-sort]'); if (sel) sel.value = k;
      paint(page, 'ln-body', linesBody(lg)); focusIn(page, '[data-sp-lnsort="' + k + '"]'); return true;
    }
    if (t.closest('[data-sp-ln-all]')) { N.all = true; paint(page, 'ln-body', linesBody(lg)); return true; }
    if ((b = t.closest('[data-sp-ln-refresh]'))) { if (!b.disabled && !N.pending) loadLines(page, lg, true); return true; }
    if (t.closest('[data-sp-search-clear]')) { L.query = ''; L.results = null; L.searchErr = null; paint(page, 'view', viewHtml(lg)); return true; }
    if ((b = t.closest('[data-sp-chart-n]'))) { const v = b.getAttribute('data-sp-chart-n'); L.chart.n = /^\d+$/.test(v) ? Number(v) : v; paint(page, 'chart', chartHtml(lg)); return true; }
    if ((b = t.closest('[data-sp-chart-kind]'))) { L.chart.kind = b.getAttribute('data-sp-chart-kind'); paint(page, 'chart', chartHtml(lg)); return true; }
    if (t.closest('[data-sp-logall]')) { L.logAll = true; paint(page, 'logset', playerTablesHtml(lg)); return true; }
    if ((b = t.closest('[data-sp-logset]'))) { L.logSet = b.getAttribute('data-sp-logset'); paint(page, 'logset', playerTablesHtml(lg)); return true; }
    if ((b = t.closest('[data-sp-lead-set]'))) { Q.set = b.getAttribute('data-sp-lead-set'); paint(page, 'view', viewHtml(lg)); return true; }
    if ((b = t.closest('[data-sp-lead-window]'))) { Q.window = b.getAttribute('data-sp-lead-window'); Q.all = false; loadTable(page, lg, 'leaders'); return true; }
    if ((b = t.closest('[data-sp-lead-mode]'))) { Q.mode = b.getAttribute('data-sp-lead-mode'); paint(page, 'view', viewHtml(lg)); return true; }
    if (t.closest('[data-sp-lead-all]')) { Q.all = true; paint(page, 'lead-body', leadersBody(lg)); return true; }
    if ((b = t.closest('[data-sp-lsort]'))) {
      const k = b.getAttribute('data-sp-lsort');
      Q.dir = Q.sort === k ? (Q.dir === 'asc' ? 'desc' : 'asc') : k === 'name' || k === 'team' ? 'asc' : 'desc';
      Q.sort = k;
      paint(page, 'view', viewHtml(lg));
      return true;
    }
    if ((b = t.closest('[data-sp-team-mode]'))) { T.mode = b.getAttribute('data-sp-team-mode'); paint(page, 'view', viewHtml(lg)); return true; }
    if ((b = t.closest('[data-sp-tsort]'))) {
      const k = b.getAttribute('data-sp-tsort');
      T.dir = T.sort === k ? (T.dir === 'asc' ? 'desc' : 'asc') : k === 'team' ? 'asc' : 'desc';
      T.sort = k;
      paint(page, 'team-body', teamsBody(lg));
      return true;
    }
    if ((b = t.closest('[data-sp-team-pick]'))) {
      Q.team = b.getAttribute('data-sp-team-pick'); Q.group = ''; Q.all = false;
      if (T.data && T.data.season !== (Q.data && Q.data.season)) Q.season = T.data.season;
      L.view = 'players';
      root(page)?.querySelectorAll('[data-sp-view]').forEach((x) => x.setAttribute('aria-pressed', x.getAttribute('data-sp-view') === 'players' ? 'true' : 'false'));
      const key = tableKey(lg, Q, 'leaders');
      if (Q.data && Q.key === key) paint(page, 'view', viewHtml(lg)); else loadTable(page, lg, 'leaders');
      const el = part(page, 'view');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return true;
    }
    return false;
  }

  function bind(page) {
    const el = root(page);
    if (!el || state.bound[page]) return;
    state.bound[page] = true;
    const lg = leagueOf(page);
    if (lg === 'nba' && nbaView) { nbaControls = nbaView.bind(el); plays?.bind(el); }
    el.addEventListener('keydown', (event) => {
      const ct = event.target && event.target.closest ? event.target.closest('[data-sp-calc-tab]') : null;
      if (ct && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) >= 0) {
        const tabs = [...el.querySelectorAll('[data-sp-calc-tab]')], i = tabs.indexOf(ct);
        const j = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        event.preventDefault(); tabs[j].click(); const now = el.querySelector('[data-sp-calc-tab="' + tabs[j].getAttribute('data-sp-calc-tab') + '"]'); if (now) now.focus();
        return;
      }
      const t = event.target && event.target.closest ? event.target.closest('[data-sp-ptab]') : null;
      if (!t) return;
      const tabs = [...el.querySelectorAll('[data-sp-ptab]')], i = tabs.indexOf(t);
      const across = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      const down = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      const columns = down && t.closest('.nb-stage') ? tabs.findIndex(b => b.offsetTop > tabs[0].offsetTop) : 0;
      if (!across && columns <= 0 && event.key !== 'Home' && event.key !== 'End') return;
      const j = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (i + across + down * columns + tabs.length) % tabs.length;
      event.preventDefault();
      tabs[j].focus();
      tabs[j].click();
    });
    el.addEventListener('change', (event) => {
      const t = event.target;
      if (t.closest('[data-sp-zone]')) {
        saveZone(t.value);
        state.status = null;
        Object.keys(state.leagues).forEach((k) => { const L = state.leagues[k]; L.board = null; L.props = null; L.propsSeq++; L.boardSeq++; host.clearTimeout(L.propsTimer); });
        load(page, true);
        return;
      }
      const pickForm = t.matches('[name="stat"]') ? t.closest('[data-sp-pickform]') : null;
      if (pickForm) {
        let avgs = {};
        try { avgs = JSON.parse(pickForm.getAttribute('data-sp-avgs') || '{}'); } catch (e) { avgs = {}; }
        const box = pickForm.querySelector('[name="line"]');
        if (box) box.placeholder = lineHint(avgs[t.value]);
        return;
      }
      if (lg === 'nba' && t.matches('[data-sp-slate-offer]')) {
        const [day, i] = t.getAttribute('data-sp-slate-offer').split('-'), D = nbaSlateDraft(day);
        if (D.ids[Number(i)] !== t.value) {
          D.ids[Number(i)] = t.value; D.value = ''; D.error = null;
          const payout = el.querySelector('[data-sp-slate-custom-payout="' + day + '"]'); if (payout) payout.value = '';
        }
        return;
      }
      if (lg) { leagueChange(page, lg, t); return; }
      if (page !== BUILDER) return;
      if (t.matches('[data-sp-calc]')) { if (t.tagName === 'SELECT') calcInput(t); return; }
      const d = draft();
      const legEl = t.closest('[data-sp-leg]');
      if (t.matches('[data-sp-leg-start]') && legEl) {
        const l = d.legs[Number(legEl.getAttribute('data-sp-leg'))];
        if (l) {
          if (t.value === 'yes') l.starting = true; else if (t.value === 'no') l.starting = false; else delete l.starting;
          clearChance(legEl, l); saveDraft(); scheduleEval();
        }
      } else if (t.matches('[data-sp-leg-offer]') && legEl) {
        const l = d.legs[Number(legEl.getAttribute('data-sp-leg'))];
        if (l) {
          const was = l.offer_type || 'standard';
          if (t.value === 'standard') delete l.offer_type; else l.offer_type = t.value;
          // Goblins, Demons and promo lines are More only; a Guarantee is the 0.5 line,
          // and the line typed before becomes the normal line.
          if (t.value !== 'standard') l.side = 'over';
          if (t.value === 'guarantee') { if (l.normal_line == null && l.threshold > 0.5) l.normal_line = l.threshold; l.threshold = 0.5; }
          else if (t.value === 'discount') { if (l.normal_line == null && l.threshold > 0) l.normal_line = l.threshold; }
          else { if (was === 'guarantee' && l.normal_line > 0.5) l.threshold = l.normal_line; delete l.normal_line; }
          clearChance(legEl, l); saveDraft(); paint(BUILDER, 'legs', legsHtml()); scheduleEval();
        }
      } else if (t.matches('[data-sp-promo-type]')) {
        d.promo = t.value === 'none' ? null : { type: t.value };
        saveDraft(); paint(BUILDER, 'settings', settingsHtml()); scheduleEval();
      } else if (t.matches('[data-sp-leg-side]') && legEl) {
        const l = d.legs[Number(legEl.getAttribute('data-sp-leg'))];
        if (l) {
          l.side = t.value; clearChance(legEl, l);
          if (isTeamPick(l)) { l.label = teamPickLabel(l); const lab = legEl.querySelector('[data-sp-tlabel]'); if (lab) lab.textContent = l.label; }
          else { const ms = legEl.querySelector('[data-sp-ms]'); if (ms) ms.textContent = milestone(l.side, l.threshold) || ''; }
          saveDraft(); scheduleEval();
        }
      } else if (t.matches('[data-sp-operator]')) {
        d.operator = t.value;
        // Sportsbooks and Kalshi price bets with odds; pick'em apps use a payout table.
        const odds = ODDS_APPS.indexOf(d.operator) >= 0;
        if (odds !== (d.format === 'parlay') && d.operator !== 'other') { d.format = odds ? 'parlay' : 'power'; d.payouts = {}; formatChanged('[data-sp-operator]'); }
        saveDraft(); scheduleEval();
      }
      else if (t.matches('[data-sp-format]')) { d.format = t.value; d.payouts = {}; saveDraft(); formatChanged('[data-sp-format]'); scheduleEval(); }
      else if (t.matches('[data-sp-add-sport]')) {
        const A = pb.add;
        A.sport = t.value; A.results = null; A.playerId = null; A.player = null;
        A.board = null; A.gameId = null; A.game = null; A.gbMsg = null;
        if (A.mode === 'game') { paint(BUILDER, 'gb-add', gameAddHtml()); loadAddBoard(); return; }
        paint(BUILDER, 'add-results', ''); paint(BUILDER, 'add-form', '');
        if (A.query.trim().length >= 2) addSearch(A.query);
      }
      else if (t.matches('[data-sp-gb-game]')) gbOpenGame(t.value);
      else if (t.matches('[data-sp-gb]')) gbChange(t);
    });
    el.addEventListener('input', (event) => {
      const t = event.target;
      if (lg === 'nba' && t.matches('[data-sp-slate-payout]')) {
        const d = nbaPayoutState(t.getAttribute('data-sp-slate-payout')); d.value = t.value; d.error = null;
        const status = t.closest('[data-sp-slate-check]')?.querySelector('[data-sp-slate-ev]'); if (status) status.textContent = 'Payout edited. Check it to recalculate expected value.';
        return;
      }
      if (lg === 'nba' && t.matches('[data-sp-slate-custom-payout]')) { nbaSlateDraft(t.getAttribute('data-sp-slate-custom-payout')).value = t.value; return; }
      if (lg === 'nba' && t.matches('[data-sp-slate-search]')) {
        const key = t.getAttribute('data-sp-slate-search'), [day, i] = key.split('-'); nbaSlateDraft(day).search[Number(i)] = t.value;
        const select = el.querySelector('[data-sp-slate-offer="' + key + '"]'); if (select) select.innerHTML = nbaSlateOptions(day, Number(i)); return;
      }
      if (lg === 'nba' && t.matches('[data-sp-nba-payout]')) {
        const d = league('nba').nbaPairs[t.getAttribute('data-sp-nba-payout')];
        if (d) { d.value = t.value; d.seq++; d.result = null; d.error = null; d.pending = false; const status = t.closest('.sp-nba-pair')?.querySelector('[data-sp-pair-result]'); if (status) status.textContent = 'Evaluate the entered payout before saving a paper pair.'; }
        return;
      }
      if (lg && t.matches('[data-sp-ln-q]')) {
        const N = league(lg).lines; N.q = String(t.value).slice(0, 80); N.all = false;
        host.clearTimeout(lnTimer);
        lnTimer = host.setTimeout(() => { if (state.page === page && league(lg).view === 'lines') paint(page, 'ln-body', linesBody(lg)); }, 120);
        return;
      }
      if (lg && t.matches('[data-sp-lead-q]')) {
        const Q = league(lg).leaders; Q.q = String(t.value).slice(0, 80); Q.all = false;
        host.clearTimeout(lnTimer);
        lnTimer = host.setTimeout(() => { if (state.page === page && league(lg).view === 'players') paint(page, 'lead-body', leadersBody(lg)); }, 120);
        return;
      }
      const box = t.closest('[data-sp-search]');
      if (box && lg) { search(page, lg, box.value); return; }
      if (t.matches('[data-sp-tb]') && lg) { tbChange(page, lg, t); return; }
      if (lg && cardsFor(lg) && cards.input(page, lg, t)) return;
      if (t.matches('[data-sp-chart-line]') && lg) {
        league(lg).chart.line = t.value;
        host.clearTimeout(lineTimer);
        lineTimer = host.setTimeout(() => { if (league(lg).player) paint(page, 'chart-body', chartBodyHtml(lg)); }, 150);
        return;
      }
      if (page !== BUILDER) return;
      if (t.matches('[data-sp-calc]')) { calcInput(t); return; }
      const d = draft();
      const legEl = t.closest('[data-sp-leg]');
      const l = legEl ? d.legs[Number(legEl.getAttribute('data-sp-leg'))] : null;
      if (t.matches('[data-sp-add-search]')) addSearch(t.value);
      else if (t.matches('[data-sp-gb]')) gbChange(t);
      else if (t.matches('[data-sp-leg-line]') && l) {
        l.threshold = t.value === '' ? '' : Number(t.value); clearChance(legEl, l);
        const ms = legEl.querySelector('[data-sp-ms]');
        if (ms) ms.textContent = milestone(l.side, l.threshold) || '';
        saveDraft(); scheduleEval();
      }
      else if (t.matches('[data-sp-leg-normal]') && l) {
        l.normal_line = t.value === '' ? null : Number(t.value); clearChance(legEl, l);
        saveDraft(); scheduleEval();
      }
      else if (t.matches('[data-sp-promo-field]')) {
        if (!d.promo) return;
        d.promo[t.getAttribute('data-sp-promo-field')] = t.value === '' ? '' : Number(t.value);
        saveDraft(); scheduleEval();
      }
      else if (t.matches('[data-sp-leg-tline]') && l) {
        l.line = t.value === '' ? '' : Number(t.value); l.label = teamPickLabel(l); clearChance(legEl, l);
        const lab = legEl.querySelector('[data-sp-tlabel]');
        if (lab) lab.textContent = l.label;
        saveDraft(); scheduleEval();
      }
      else if (t.matches('[data-sp-leg-price]') && l) {
        l.price = String(t.value).slice(0, 12);
        const note = legEl.querySelector('[data-sp-price-note]');
        if (note) note.innerHTML = legPriceNoteHtml(Number(legEl.getAttribute('data-sp-leg')));
        saveDraft(); paint(BUILDER, 'payouts', payoutsHtml()); scheduleEval();
      }
      else if (t.matches('[data-sp-parlay]')) {
        d.parlayPrice = String(t.value).slice(0, 12);
        const note = root(BUILDER)?.querySelector('[data-sp-parlay-note]');
        if (note) note.innerHTML = parlayNoteHtml();
        saveDraft(); scheduleEval();
      }
      else if (t.matches('[data-sp-leg-chance]') && l) {
        const v = Number(t.value);
        l.probability = t.value !== '' && v >= 0.1 && v <= 99.9 ? Math.round(v * 10) / 1000 : null;
        l.probability_source = l.probability == null ? null : 'owner';
        const src = legEl.querySelector('[data-sp-src]');
        if (src) src.textContent = l.probability == null ? '' : 'typed';
        saveDraft(); scheduleEval();
      } else if (t.matches('[data-sp-stake]')) { d.stake = t.value === '' ? null : Number(t.value); saveDraft(); scheduleEval(); }
      else if (t.matches('[data-sp-payout]')) { delete d.payout_quote; d.payouts[t.getAttribute('data-sp-payout')] = t.value === '' ? '' : Number(t.value); saveDraft(); scheduleEval(); }
      else if (t.matches('[data-sp-note]')) { d.note = t.value; saveDraft(); }
    });
    el.addEventListener('click', (event) => {
      const t = event.target;
      if (page === BUILDER && OC && t.closest && calcClick(t)) return;
      const bbCopy = t.closest('[data-sp-bb-copy]');
      if (bbCopy && lg) {
        const B = league(lg).best, note = el.querySelector('[data-sp-bb-copied]');
        const text = B && lg === 'nba' && rankings ? rankings.summary(B, league(lg).bestList) : (B && B.share_text) || '';
        const clip = globalThis.navigator && globalThis.navigator.clipboard;
        if (text && clip && clip.writeText) clip.writeText(text).then(() => { if (note) note.textContent = 'Copied.'; }, () => { if (note) note.textContent = 'Could not copy summary.'; });
        else if (note) note.textContent = 'Copy is not available here.';
        return;
      }
      const bbDay = t.closest('[data-sp-bb-day]');
      if (bbDay && lg) {
        const L = league(lg);
        L.bestDate = bbDay.getAttribute('data-sp-bb-day') || null; L.best = null;
        paint(page, 'view', viewHtml(lg)); loadBestBets(page, lg);
        return;
      }
      const retry = t.closest('[data-sp-retry]');
      if (retry) {
        const what = retry.getAttribute('data-sp-retry');
        const L = lg ? league(lg) : null;
        if (what === 'board' && L) { paint(page, 'board', '<p class="sp-loading">Loading games…</p>'); loadBoard(page, lg); }
        else if (what === 'props-record' && L) loadPropRecord(page, lg);
        else if (what === 'futures' && L) loadFutures(page, lg);
        else if (what === 'best-bets' && L) loadBestBets(page, lg);
        else if (what === 'lines' && L) { L.lines.err = null; loadLines(page, lg); paint(page, 'view', viewHtml(lg)); }
        else if (what === 'game' && L) openGame(page, lg, L.gameId);
        else if (what === 'player' && L) openPlayer(page, lg, L.playerId);
        else if (L && cardsFor(lg) && cards.retry(page, lg, what)) return;
        else if (what === 'player-lines' && L) { L.lh = null; loadPlayerLines(page, lg); paint(page, 'ptab', playerTabHtml(lg, 'lines')); }
        else if (what === 'player-books' && L) { L.pb = null; loadPlayerBooks(page, lg); paint(page, 'ptab', playerTabHtml(lg, 'books')); }
        else if (what === 'player-range' && L) { L.pr = null; loadPlayerRange(page, lg); paint(page, 'ptab', playerTabHtml(lg, 'range')); }
        else if (what === 'player-weather' && L) { L.pwx = null; loadPlayerWeather(page, lg); paint(page, 'ptab', playerTabHtml(lg, 'weather')); }
        else if (what === 'game-weather' && L && L.gameId) { loadGameWeather(page, lg, L.gameId); paint(page, 'game-weather', wxGamePlayersHtml(lg)); }
        else if (what === 'game-books' && L && L.game && L.game.game) { loadGameBooks(page, lg, L.gameId, L.game.game.start_utc); paint(page, 'game-books', gameBooksHtml(lg)); }
        else if (what === 'game-lines' && L && L.game && L.game.game) { loadGameLines(page, lg, L.gameId, L.game.game.start_utc); paint(page, 'game-lines', gameLinesHtml(lg)); }
        else if (what === 'search' && L) search(page, lg, L.query);
        else if ((what === 'leaders' || what === 'teams') && L) loadTable(page, lg, what);
        else if (what === 'journal') { paint(BUILDER, 'journal', '<p class="sp-loading">Loading the journal…</p>'); loadJournal(); }
        else if (what === 'evaluate') scheduleEval(0);
        else if (what === 'add-search') addSearch(pb.add.query);
        else if (what === 'add-player') addOpenPlayer(pb.add.playerId);
        else if (what === 'add-board') { paint(BUILDER, 'gb-add', '<p class="sp-loading">Loading games…</p>'); loadAddBoard(); }
        else if (what === 'add-game') gbOpenGame(pb.add.gameId);
        else load(page, true);
        return;
      }
      const goto = t.closest('[data-sp-goto]');
      if (goto) { if (options.go) options.go(goto.getAttribute('data-sp-goto')); return; }
      const addBtn = t.closest('[data-sp-addpick]');
      if (addBtn) {
        const form = addBtn.closest('[data-sp-pickform]');
        const fromBuilder = where(form) === 'builder';
        const P = fromBuilder ? pb.add.player : lg && league(lg).player;
        if (form && P && addPickFrom(form, P, fromBuilder ? pb.add.sport : lg) && fromBuilder) {
          pb.msg = null; pb.prefill = null;
          paintEntry(); scheduleEval(0);
        }
        return;
      }
      if (page === BUILDER) { builderClick(t); return; }
      if (lg && leagueClick(page, lg, t)) return;
      const game = t.closest('[data-sp-game]');
      if (game && lg) { openGame(page, lg, game.getAttribute('data-sp-game')); return; }
      const player = t.closest('[data-sp-player]');
      if (player && lg) { openPlayer(page, lg, player.getAttribute('data-sp-player'), null, player); return; }
      const wxPlayer = t.closest('[data-sp-wx-player]');
      if (wxPlayer && lg) { openPlayer(page, lg, wxPlayer.getAttribute('data-sp-wx-player')); return; }
      const close = t.closest('[data-sp-close]');
      if (close && lg) {
        const L = league(lg);
        if (close.getAttribute('data-sp-close') === 'game') { L.gameId = null; L.game = null; paint(page, 'game', ''); paint(page, 'board', boardHtml(lg)); }
        else closePlayer(page, lg, false);
      }
    });
  }
  // The game-bet form: a new bet kind or team redraws it, a line only the answer.
  function gbChange(t) {
    const s = gbState(), k = t.getAttribute('data-sp-gb');
    if (['market', 'team', 'side', 'line'].indexOf(k) < 0) return;
    s[k] = String(t.value).slice(0, 12);
    pb.add.gbMsg = null;
    if (k === 'market') { s.line = ''; if (s.market === 'win_by' || s.market === 'moneyline' || s.market === 'spread') s.side = 'over'; }
    if (k === 'market' || k === 'team') { paint(BUILDER, 'gb-form', gbFormHtml()); focusIn(BUILDER, '[data-sp-gb="' + k + '"]'); }
    else paint(BUILDER, 'gb-result', gbResultHtml());
  }
  // Power / flex / parlay changes which boxes each pick shows.
  function formatChanged(sel) {
    paint(BUILDER, 'settings', settingsHtml());
    paint(BUILDER, 'legs', legsHtml());
    paint(BUILDER, 'payouts', payoutsHtml());
    focusIn(BUILDER, sel);
  }
  function clearChance(legEl, l) {
    l.probability = null; l.probability_source = null;
    const input = legEl.querySelector('[data-sp-leg-chance]'), src = legEl.querySelector('[data-sp-src]');
    if (input) input.value = '';
    if (src) src.textContent = '';
    // The "Use X%" chips were worked out for the line before: off until the new check paints its own.
    legEl.querySelectorAll('[data-sp-usemodel],[data-sp-usebook],[data-sp-usehist],[data-sp-usemeasured]').forEach((c) => { c.disabled = true; });
  }
  // The model's own number is kept exactly, so the saved pick can say "from model".
  function useModel(i, p) {
    const l = draft().legs[i], legEl = root(BUILDER)?.querySelector('[data-sp-leg="' + i + '"]');
    if (!l || !(p > 0 && p < 1)) return;
    l.probability = p; l.probability_source = 'model';
    if (legEl) {
      legEl.querySelector('[data-sp-leg-chance]').value = chanceText(p);
      legEl.querySelector('[data-sp-src]').textContent = SOURCE_TEXT.model;
    }
  }
  function useModelAll() {
    draft().legs.forEach((l, i) => { const e = evalLeg(i); if (e && e.model && e.model.status === 'ok') useModel(i, e.model.probability); });
    saveDraft(); scheduleEval(0);
  }
  function builderClick(t) {
    const d = draft();
    const hit = (sel) => t.closest(sel);
    let b;
    if ((b = hit('[data-sp-add-player]'))) { addOpenPlayer(b.getAttribute('data-sp-add-player')); return; }
    if ((b = hit('[data-sp-add-mode]'))) {
      const A = pb.add, mode = b.getAttribute('data-sp-add-mode') === 'game' ? 'game' : 'player';
      if (A.mode !== mode) { A.mode = mode; paint(BUILDER, 'add', addHtml()); if (mode === 'game' && (!A.board || A.board.sport !== A.sport)) loadAddBoard(); }
      focusIn(BUILDER, '[data-sp-add-mode="' + mode + '"]');
      return;
    }
    if (hit('[data-sp-gb-add]')) { gbAdd(); return; }
    if (hit('[data-sp-cmp-run]')) { runCompare(); return; }
    if ((b = hit('[data-sp-usebook]'))) {
      const i = Number(b.getAttribute('data-sp-usebook')), p = Number(b.getAttribute('data-prob'));
      const l = d.legs[i], legEl = b.closest('[data-sp-leg]');
      if (l && legEl && p > 0 && p < 1) {
        l.probability = p; l.probability_source = 'book';
        legEl.querySelector('[data-sp-leg-chance]').value = chanceText(p);
        legEl.querySelector('[data-sp-src]').textContent = SOURCE_TEXT.book;
        saveDraft(); scheduleEval(0);
      }
      return;
    }
    if ((b = hit('[data-sp-usemeasured]'))) {
      const i = Number(b.getAttribute('data-sp-usemeasured')), p = Number(b.getAttribute('data-prob'));
      const l = d.legs[i], legEl = b.closest('[data-sp-leg]');
      if (l && legEl && p > 0 && p < 1) {
        l.probability = p; l.probability_source = 'measured';
        legEl.querySelector('[data-sp-leg-chance]').value = chanceText(p);
        legEl.querySelector('[data-sp-src]').textContent = SOURCE_TEXT.measured;
        saveDraft(); scheduleEval(0);
      }
      return;
    }
    if ((b = hit('[data-sp-remove]'))) {
      d.legs.splice(Number(b.getAttribute('data-sp-remove')), 1);
      d.payouts = {}; saveDraft(); pb.msg = null;
      dropAddedNotes(); paintEntry(); scheduleEval(0);
      return;
    }
    if ((b = hit('[data-sp-usehist]'))) {
      const legEl = b.closest('[data-sp-leg]'), l = d.legs[Number(b.getAttribute('data-sp-usehist'))];
      const r = Number(b.getAttribute('data-rate'));
      if (l && legEl && r >= 1 && r <= 99) {
        l.probability = r / 100; l.probability_source = 'history';
        legEl.querySelector('[data-sp-leg-chance]').value = String(r);
        legEl.querySelector('[data-sp-src]').textContent = 'from history';
        saveDraft(); scheduleEval(0);
      }
      return;
    }
    if ((b = hit('[data-sp-usemodel]'))) {
      const i = Number(b.getAttribute('data-sp-usemodel'));
      useModel(i, Number(b.getAttribute('data-prob')));
      saveDraft(); scheduleEval(0);
      return;
    }
    if (hit('[data-sp-usemodel-all]')) {
      // Clicked while a check is still running: apply when it answers.
      if (!pb.evaluation) { pb.useAllPending = true; return; }
      useModelAll();
      return;
    }
    if (hit('[data-sp-save]')) { saveEntry(); return; }
    if (hit('[data-sp-clear]')) {
      state.draft = blankDraft(d); saveDraft(); pb.useAllPending = false;
      pb.evaluation = null; pb.evalErr = null; pb.msg = null; pb.prefill = null; pb.evalSeq++;
      dropAddedNotes(); paintEntry();
      return;
    }
    if (hit('[data-sp-journal-all]')) { pb.journalAll = true; paint(BUILDER, 'journal', journalHtml()); return; }
    if ((b = hit('[data-sp-settle]'))) { pb.settleOpen = b.getAttribute('data-sp-settle'); pb.confirmWithdraw = null; pb.reviseErr = null; paint(BUILDER, 'journal', journalHtml()); const i = root(BUILDER)?.querySelector('[data-sp-settle-gross]'); if (i) i.focus(); return; }
    if (hit('[data-sp-settle-cancel]')) { pb.settleOpen = null; paint(BUILDER, 'journal', journalHtml()); return; }
    if ((b = hit('[data-sp-settle-save]'))) {
      const box = b.closest('.sp-settle');
      const gross = box.querySelector('[data-sp-settle-gross]').value, note = box.querySelector('[data-sp-settle-note]').value;
      if (gross === '' || !(Number(gross) >= 0)) { pb.reviseErr = { id: b.getAttribute('data-sp-settle-save'), text: 'Enter the total the app paid back, from $0.' }; paint(BUILDER, 'journal', journalHtml()); return; }
      revise({ entry_id: b.getAttribute('data-sp-settle-save'), action: 'settle', gross: Number(gross), note });
      return;
    }
    if ((b = hit('[data-sp-withdraw]'))) { pb.confirmWithdraw = b.getAttribute('data-sp-withdraw'); pb.settleOpen = null; pb.reviseErr = null; paint(BUILDER, 'journal', journalHtml()); return; }
    if (hit('[data-sp-withdraw-no]')) { pb.confirmWithdraw = null; paint(BUILDER, 'journal', journalHtml()); return; }
    if ((b = hit('[data-sp-withdraw-yes]'))) { revise({ entry_id: b.getAttribute('data-sp-withdraw-yes'), action: 'withdraw' }); }
  }

  function load(page, force) {
    state.page = page;
    // Every sport's picks in one list: its own page (sports/all-picks.mjs).
    if (picks && page === picks.PAGE) { picks.load(force); return; }
    bind(page);
    if (leagueOf(page) && options.owner()) syncPlayerFromUrl(page, leagueOf(page));
    if (page === BUILDER && options.owner()) { applyPrefill(); pb.evaluation = null; pb.evalErr = null; }
    render(page);
    if (!options.owner()) return;
    fetchStatus(force).then((s) => {
      render(page);
      const lg = leagueOf(page);
      if (lg && s.sources[lg] && s.sources[lg].state !== 'not_connected') {
        const L = league(lg);
        if (force || !L.board) loadBoard(page, lg);
        else if (!L.props || Date.parse(L.props.expires_utc) <= Date.now()) loadProps(page, lg);
        if (L.view === 'players' && !L.leaders.data) loadTable(page, lg, 'leaders');
        if (L.view === 'teams' && !L.teams.data) loadTable(page, lg, 'teams');
        if (L.view === 'record') loadPropRecord(page, lg);
        if (L.view === 'futures' && (force || !L.futures)) loadFutures(page, lg);
        if (L.view === 'best-bets' && (force || !L.best)) loadBestBets(page, lg);
      }
      if (page === BUILDER) {
        loadJournal();
        if (draft().legs.length) scheduleEval(0);
      }
    }, () => render(page));
  }

  // Redraw the open player's charts at the new width after a resize.
  let resizeTimer = null;
  if (host.addEventListener) host.addEventListener('resize', () => {
    host.clearTimeout(resizeTimer);
    resizeTimer = host.setTimeout(() => {
      const lg = leagueOf(state.page);
      if (!lg) return;
      fitCharts(state.page);
      // Phones fire resize when the address bar shows or hides during a
      // scroll: repaint Line moves only when its chart width really changed
      // (as fitCharts does), so the box, its scroll and focus stay put.
      const glWrap = part(state.page, 'game-lines')?.querySelector('.sp-ch-wrap');
      const glSvg = glWrap?.querySelector('svg.sp-ch');
      const drawnW = glSvg ? Number(String(glSvg.getAttribute('viewBox') || '').split(' ')[2]) : NaN;
      const nowW = glWrap ? Math.round(Math.max(240, Math.min(1800, glWrap.clientWidth))) : 0;
      if (glWrap?.clientWidth > 0 && !(Math.abs(nowW - drawnW) < 16)) paint(state.page, 'game-lines', gameLinesHtml(lg));
    }, 150);
  });
  // A hidden tab stops its timer. Returning to it must restart the live
  // scan (or refresh settled results) even without a navigation click.
  doc.addEventListener('visibilitychange', () => {
    const page = state.page, lg = leagueOf(page), pane = doc.getElementById('page-pane-' + page);
    if (doc.hidden || !lg || !pane || pane.hidden || !options.owner()) return;
    const L = league(lg);
    if (L.view === 'record') loadPropRecord(page, lg);
    else if (L.view === 'games' && !L.propsPending) { loadBoard(page, lg); paint(page, 'board', boardHtml(lg)); }
  });
  // priceOf is returned for the smoke test, which compares it with parsePrice.
  // linesTest drives the Props board and the two searches from the smoke test
  // (scripts/sports-lines-board-smoke.mjs) without a page.
  const linesTest = {
    body(lg, data, set) { const N = league(lg).lines; N.data = data; N.order = {}; (data.stat_order || []).forEach((st, i) => { N.order[st] = i; }); Object.assign(N, set || {}); if (!N.stat) N.stat = (data.stats || [])[0] || 'all'; return linesBody(lg); },
    sorted(rows, set, games) { return lnSorted(rows, { order: {}, side: 'over', dir: 'desc', sort: 'book', ...set }, new Map((games || []).map((g) => [g.game_id, g]))); },
    boardTeams(lg, board, q) { league(lg).board = board; return boardTeams(lg, q); },
    leaders(lg, data, set) { const Q = league(lg).leaders; Q.data = data; Object.assign(Q, set || {}); return leadersBody(lg); },
    leadMatch,
  };
  const picks = options.allPicks?.(host, doc, { escape, team, api, fmtTime, zone, seg, emptyBox, owner: options.owner });
  // The optional card view of a player page (sports/player-view.mjs).
  cards = options.cardView ? options.cardView(host, doc, { state, league, leagueOf, api, part, escape, team, label, unitWord, isNum, gv, f1, fv, avgOf, gamesN, pct0, ord, STAT_SETS, statGroup, UNIT_MANY,
    keyStats, latestSeason, seasonLabel, opportunityStat, groupName, scoreWord, fmtDay, fmtWhen, shortDate, etDate: etDateOf, zone, bookName, lhOdds, frame, axisTicks, yAxis, svgOpen, refLines, hoverAttr, tipAttr,
    seg, selectHtml, emptyBox, errorBox, photo: (lg, p, size) => (ownPage(lg) ? nbaView.photo(p, size) : ''), forecastBlockHtml, advancedHtml, recentGamesHtml, loadLines, openPlayer, focusIn, repaintPlayer: (page, lg) => paint(page, 'player', playerPanelHtml(lg)) }) : null;
  return { load, priceOf, neverBoth, evCheckHtml, availHtml, fcInputsHtml, legAvailHtml, linesTest, calcHtml, calcSet, calcOutHtml, calc,
    // For the smoke test only (2026-12-23).
    pageTest: { picks, dataChip, bestBetsHtml, teamsBody, league, cards, cardsFor, forecastBlock: forecastBlockHtml, playerTabHtml, linesBody, legChartHtml, hitText, tiesText, listedHtml, tokens } };
}
