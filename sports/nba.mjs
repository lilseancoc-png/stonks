// Serialized into the owner-only Sports UI. Each player has independent
// comparison controls. No account data or user selections go to image hosts.
export function nbaWorkspace({ escape: esc, label, league, time, season, api }) {
  const L = () => league('nba');
  const n = Number.isFinite;
  const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  const one = x => n(x) ? x.toFixed(1) : '—';
  const fmt = x => n(x) ? String(+x.toFixed(2)) : '—';
  const delta = x => n(x) ? (x > 0 ? '+' : '') + fmt(x) : '—';
  const cap = x => String(x || '').toUpperCase();
  const date = s => /^\d{4}-\d{2}-\d{2}/.test(s) ? +s.slice(5, 7) + '/' + +s.slice(8, 10) : '—';
  const statName = { points: 'Points', rebounds: 'Rebounds', assists: 'Assists', threes: '3PM', pra: 'PRA' };
  const short = { points:'PTS', rebounds:'REB', assists:'AST', threes:'3PM', pra:'PRA' };
  const groupName = { all: 'All', G: 'Guards', F: 'Forwards', C: 'Centers' };
  const logo = code => {
    const t = String(code || '').toLowerCase();
    return /^[a-z]{2,3}$/.test(t) ? '<img class="nb-logo" alt="" loading="lazy" referrerpolicy="no-referrer" src="https://a.espncdn.com/i/teamlogos/nba/500/' + t + '.png">' : '';
  };
  function photo(p, size = '') {
    const id = String(p.player_id || ''), provider = p.provider_ids || {};
    const espn = provider.espn || id;
    const nba = provider.nba || id.match(/^nbacom:(\d+)$/)?.[1];
    const src = /^\d{1,10}$/.test(espn) ? 'https://a.espncdn.com/i/headshots/nba/players/full/' + espn + '.png'
      : /^\d{1,10}$/.test(nba) ? 'https://cdn.nba.com/headshots/nba/latest/260x190/' + nba + '.png' : '';
    const names = String(p.name || p.player_name || '?').trim().split(/\s+/);
    const letters = cap((names[0][0] || '?') + (names.length > 1 ? names.at(-1)[0] : ''));
    return '<span aria-hidden="true" class="nb-photo ' + size + '" data-initials="' + esc(letters) + '">' +
      (src ? '<img alt="" referrerpolicy="no-referrer" decoding="async" loading="' + (size === 'nb-hero' ? 'eager' : 'lazy') + '" src="' + src + '">' : '') +
      (size ? logo(p.team) : '') + '</span>';
  }
  // The scan and manual refresh carry the ordered PrizePicks rows from
  // Rankings. Reuse a newer Rankings visit, never tomorrow's or another market.
  function board(games, today) {
    const l = L(), saved = l.props?.rankings, now = Date.now();
    if (saved?.state === 'off' || l.best?.state === 'off') return '';
    const source = [saved, l.best].filter(b => b?.date === today && Array.isArray(b.lists?.player))
      .sort((a, b) => Date.parse(b.generated_utc) - Date.parse(a.generated_utc))[0];
    if (!source) return '';
    const visible = new Map(games.filter(g => g.status === 'scheduled' && Date.parse(g.start_utc) > now)
      .map(g => [String(g.game_id), g]));
    const top = source.lists.player.filter(p => visible.has(String(p.game_id)) && Date.parse(p.start_utc) > now &&
      p.player_id && p.stat && n(p.line) && (p.side === 'over' || p.side === 'under') &&
      (l.nbaStatPicker !== 'opportunity' || ['rebounds', 'assists'].includes(p.stat))).slice(0, 3);
    if (!top.length) return '';
    const count = top.filter(p => p.tier === 'clears').length;
    const verdict = !count ? 'Pass · None qualify' : count === top.length ? ['','Qualifies','Both qualify','All three qualify'][count] :
      count === 1 ? 'First pick qualifies' : 'First two qualify';
    const note = source.injuries && source.injuries !== 'ok' ? ' · Injuries unavailable' : '';
    return '<section class="nb-board"><div class="nb-board-title"><b>Top ranked props</b><span>' + verdict + note + '</span></div>' +
      '<div class="nb-cards">' + top.map(p => {
        const g = visible.get(String(p.game_id)), team = cap(p.team), home = cap(g.home_team), away = cap(g.away_team);
        const matchup = team && (team === home || team === away) ? team + ' vs ' + (team === home ? away : home) : away + ' @ ' + home;
        return '<button type="button" data-sp-player="' + esc(p.player_id) + '" data-nb-stat="' + esc(p.stat) + '" data-nb-side="' + p.side +
          '" data-nb-quote="' + fmt(p.line) + '">' + photo(p,'nb-mini') + '<span><small>' + esc(matchup) +
          '</small><b>' + esc(p.player_name) + (p.injury?.status ? ' · ' + esc(p.injury.status) : '') +
          '</b><strong>' + (p.side === 'under' ? 'Under ' : 'Over ') + fmt(p.line) + ' ' +
          esc(statName[p.stat] || label(p.stat)) + '</strong></span></button>';
      }).join('') + '</div></section>';
  }
  function start(id, from) {
    const l = L();
    if (l.player) l.recentNBA = [l.player.player, ...(l.recentNBA || [])].slice(0, 12);
    const value = from?.dataset?.nbQuote;
    l.nba = { id, stat: from?.dataset?.nbStat, side: from?.dataset?.nbSide === 'under' ? 'under' : 'over',
      board: value && n(+value) ? +value : null, fixed: value ? true : null, custom: null, range: '10', venue: 'all' };
  }
  const searchIcon = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 16 5 5"/></svg>';
  function rail(P) {
    const l = L(), pool = new Map();
    function add(p) {
      if (p?.player_id && (p.name || p.player_name) && !pool.has(p.player_id) && pool.size < 9)
        pool.set(p.player_id, { ...p, name: p.name || p.player_name });
    }
    add(P.player);
    (l.recentNBA || []).forEach(add);
    if (l.view === 'games') {
      (l.results?.players || []).forEach(add);
      for (const team of Object.values(l.game?.teams || {})) (team.players || []).slice(0, 4).forEach(add);
    }
    if (l.view === 'players') (l.leaders.data?.players || []).filter(p => !l.leaders.team || p.team === l.leaders.team).forEach(add);
    if (l.view === 'lines') (l.lines.data?.rows || []).forEach(r => add({ player_id: r.p, name: r.n, team: r.t }));
    for (const g of l.props?.games || []) (g.picks || []).forEach(add);
    const search = '<button type="button" data-nb-find aria-label="Find another NBA player" title="Find another player">' + searchIcon + '</button>';
    return '<aside class="nb-rail" aria-label="NBA players">' + search + [...pool.values()].map(p => {
      const here = p.player_id === P.player.player_id;
      return '<button type="button" ' + (here ? 'aria-current="true" disabled' : 'data-sp-player="' + esc(p.player_id) + '"') +
        ' title="' + esc(p.name) + '" aria-label="' + esc(p.name) + '">' + photo(p, 'nb-mini') + '</button>';
    }).join('') + '</aside>';
  }
  function header(P, back, listed) {
    const u = P.upcoming?.[0], p = P.player;
    return '<div class="nb-workspace">' + rail(P) + '<div class="nb-stage">' +
      '<div class="nb-search" hidden><input type="search" placeholder="Find a player" aria-label="Find an NBA player" autocomplete="off" data-nb-query><button type="button" data-nb-find>Close</button><div role="status"></div></div>' +
      '<div class="nb-head">' + back + '<div class="nb-who">' + photo(p, 'nb-hero') + '<div><h3 class="sp-pp-name">' + esc(p.name) + '</h3><span>' +
      esc([cap(p.team), p.position].filter(Boolean).join(' · ')) + listed + '</span></div></div>' +
      '<button type="button" class="nb-phone-find" data-nb-find aria-label="Switch player">' + searchIcon + '</button>' +
      '<div class="nb-metric"><small>Next game</small><b>' + (u ? (u.home ? 'vs ' : '@ ') + esc(cap(u.opponent)) : '—') + '</b></div>' +
      '<div class="nb-metric"><small>Last 10 · PTS</small><b>' + one(avg(P.games.filter(g => g.played && n(g.stats?.points)).slice(0, 10).map(g => g.stats.points))) + '</b></div>' +
      '<div class="nb-metric"><small>Last 10 · MIN</small><b>' + one(avg(P.games.filter(g => g.played && n(g.minutes)).slice(0, 10).map(g => g.minutes))) + '</b></div></div>';
  }

  // Keep the observed pregame threshold attached to its original game. Never
  // count missed games, unanswered quotes or pushes as losses.
  function data(P, c, history) {
    const stats = P.stats.concat(P.context_stats || []).filter(st => P.games.some(g => g.played && n(g.stats?.[st])));
    const stat = stats.includes(c.stat) ? c.stat : stats.includes('points') ? 'points' : stats[0];
    const u = P.upcoming?.[0], opp = u?.opponent || P.forecast?.opponent;
    const gameId = P.next_game?.game_id || u?.game_id;
    const series = history?.data?.series?.find(s => gameId && s.game_id === gameId && s.stat === stat && s.player_id === P.player.player_id);
    const quote = series?.summary?.prizepicks;
    const board = c.stat === stat && n(c.board);
    const custom = n(c.custom);
    const line = custom ? c.custom : board ? c.board : n(quote?.latest) ? quote.latest : null;
    const fixed = c.fixed ?? n(line);
    const source = custom ? 'Custom line' : board ? 'Selected board line' : n(line) ? 'PrizePicks · ' + time(quote.latest_utc) : 'No next-game line';
    const games = P.games.filter(g => g.played && n(g.stats?.[stat])).map(g => {
      const v = g.stats[stat], old = g.prop_lines?.[stat], original = n(old) ? old : null;
      const ref = fixed ? line : original;
      const diff = n(ref) ? v - ref : null;
      const outcome = diff === null ? 'na' : diff === 0 ? 'push' : (diff > 0) === (c.side === 'over') ? 'hit' : 'miss';
      return { g, v, original, opening: g.opening_lines?.[stat], ref, outcome };
    });
    const filtered = games.filter(x => c.venue === 'all' || (c.venue === 'home') === x.g.home);
    const latest = P.games[0]?.season;
    const windows = [['5','L5'], ['10','L10'], ['20','L20'], ['h2h','H2H'], ['season','Season']].map(([key, name]) => {
      const rows = key === 'season' ? filtered.filter(x => x.g.season === latest && x.g.season_type !== 'CUP')
        : key === 'h2h' ? filtered.filter(x => opp && x.g.opponent === opp) : filtered.slice(0, +key);
      const hits = rows.filter(x => x.outcome === 'hit').length;
      const graded = hits + rows.filter(x => x.outcome === 'miss').length;
      const pushes = rows.filter(x => x.outcome === 'push').length;
      return { key, name, rows, hits, graded, pushes, rate: graded ? Math.round(100 * hits / graded) : null };
    });
    const chosen = windows.find(w => w.key === c.range) || windows[1];
    return { stat, stats, u, opp, series, quote, line, source, fixed, games, windows, ...chosen,
      mean: avg(chosen.rows.map(x => x.v)), minutes: avg(chosen.rows.map(x => x.g.minutes).filter(n)) };
  }

  const btn = (k, v, text, active, extra = '') => '<button type="button" data-nb="' + k + '" data-val="' + esc(v) + '" aria-pressed="' + active + '" ' + extra + '>' + text + '</button>';
  const opts = (list, value) => list.map(([id, name]) => '<option value="' + esc(id) + '"' + (value === id ? ' selected' : '') + '>' + esc(name) + '</option>').join('');
  const vs = g => (g.home ? 'vs ' : '@ ') + esc(cap(g.opponent));
  const pct = d => n(d.rate) ? d.rate + '%' : '—';
  const side = c => c.side === 'under' ? 'Under' : 'Over';
  const openTab = (tab, title) => '<button type="button" class="nb-jump" data-nb-jump="' + tab + '">' + title + ' ↗</button>';
  function chart(d) {
    if (!d.rows.length) return '<p class="nb-blank">No appearances for this selection.</p>';
    const rows = d.rows.slice().reverse();
    const hi = Math.max(1, ...rows.flatMap(x => [x.v, x.ref, x.original]));
    const step = Math.max(.5, Math.ceil(hi / 4 * (hi > 12 ? .5 : 2)) / (hi > 12 ? .5 : 2));
    const top = 4 * step, height = x => (100 * x / top).toFixed(3) + '%';
    const axis = [0,1,2,3,4].map(i => '<span style="bottom:' + i*25 + '%">' + fmt(i*step) + '</span>').join('');
    const bars = rows.map(({ g, v, original, outcome }, i) => {
      const desc = esc(g.date + ' ' + (g.home ? 'vs ' : 'at ') + cap(g.opponent) + ', ' + fmt(v) + ' ' + label(d.stat) +
        ', pregame line ' + fmt(original) + ', ' + outcome);
      return '<button type="button" class="nb-game ' + outcome + '" data-nb-game="' + i + '" aria-label="' + desc + '" aria-pressed="' + (i === rows.length-1) + '">' +
        '<span class="nb-bar" style="height:' + height(v) + '"><b>' + fmt(v) + '</b></span>' +
        (n(original) ? '<i class="nb-tick" style="bottom:' + height(original) + '"></i>' : '') +
        '<span class="nb-x"><span>' + (g.home ? '<span class="nb-vs">vs </span>' : '@') + esc(cap(g.opponent)) + '</span><small>' + date(g.date) + '</small><strong>' + fmt(original) + '</strong></span></button>';
    }).join('');
    const ref = (y, key) => '<div class="nb-guide ' + key + '" style="bottom:' + height(y) + '"></div>';
    return '<div class="nb-chart"><div class="nb-axis">' + axis + '</div><div class="nb-scroll"><div class="nb-plot" style="--nb-games:' + rows.length + ';min-width:' + rows.length * 44 + 'px">' +
      bars + ref(d.mean, 'avg') + (d.fixed && n(d.line) ? ref(d.line, 'ref') : '') +
      '</div></div><span class="nb-pp-label" title="Pregame PrizePicks line">PP</span></div>' +
      '<div class="nb-readout" data-nb-readout aria-live="polite">' + readout(rows.at(-1)) + '</div>';
  }
  function readout({ g, v, original }) {
    return '<strong>' + esc(g.date) + ' ' + vs(g) + '</strong><span>Actual <b>' + fmt(v) + '</b></span><span>Pregame <b>' + fmt(original) +
      '</b></span><span>Diff <b>' + (n(original) ? delta(v-original) : '—') + '</b></span><span>MIN <b>' + fmt(g.minutes) + '</b></span>';
  }
  function trends(P, d, c) {
    const primary = Object.keys(statName).filter(st => d.stats.includes(st));
    const more = d.stats.filter(st => !primary.includes(st));
    const forecast = P.forecast?.forecasts?.[d.stat];
    const missing = d.rows.length - d.graded - d.pushes;
    return '<section class="nb-card nb-trends"><div class="nb-stats">' +
      primary.map(st => btn('stat', st, '<span class="nb-long">' + statName[st] + '</span><span class="nb-short">' + short[st] + '</span>', st === d.stat, 'aria-label="' + statName[st] + '"')).join('') +
      (more.length ? '<label class="nb-other"><span class="nb-short">More⌄</span><select aria-label="Other NBA stats" data-nb-select="stat">' + opts([['','More'], ...more.map(st => [st,label(st)])], d.stat) + '</select></label>' : '') +
      '</div><div class="nb-controls"><div class="nb-switch">' + btn('side','over','Over',c.side === 'over') + btn('side','under','Under',c.side === 'under') +
      '</div><h4>' + esc(label(d.stat)) + '</h4><select aria-label="Home or away" data-nb-select="venue">' +
      opts([['all','All games'],['home','Home'],['away','Away']], c.venue) + '</select></div>' +
      '<div class="nb-controls nb-compare"><div class="nb-switch">' + btn('mode','archive','Game lines',!d.fixed) + btn('mode','fixed','Fixed line',d.fixed) + '</div>' +
      '<label><span>Line</span><input type="number" inputmode="decimal" step="any" min="0" max="1000" placeholder="Set" aria-label="Comparison line" data-nb-line value="' + (n(d.line) ? fmt(d.line) : '') + '"></label>' +
      (n(c.custom) || n(c.board) ? btn('reset','auto','<span class="nb-long">Reset</span><span class="nb-short">↺</span>',false,'aria-label="Reset line"') : '') + '</div>' +
      '<div class="nb-caption">' + (d.fixed ? esc(d.source) : 'Each game’s last recorded PrizePicks line') + '</div>' +
      '<div class="nb-summary">' + [['Average',one(d.mean)],['Avg min',one(d.minutes)],['Model',forecast?.status === 'ok' ? one(forecast.mean) : '—'],[side(c) + ' hit rate',pct(d)]].map(([k,v]) =>
        '<div><small>' + k + '</small><b>' + v + '</b></div>').join('') + '</div>' +
      chart(d) +
      '<div class="nb-keys"><span class="hit">Hit</span><span class="miss">Miss</span>' + (d.pushes ? '<span class="push">Push</span>' : '') + '<span class="na">No line</span><span class="old">Pregame</span><span class="avg">Average</span>' +
      (d.fixed && n(d.line) ? '<span class="ref">Fixed ' + fmt(d.line) + '</span>' : '') + '</div>' +
      '<div class="nb-windows">' + d.windows.map(w => btn('range',w.key, '<span>' + w.name + '</span><b>' + pct(w) + '</b><small>' + (w.graded ? w.hits + '/' + w.graded : '—') + '</small>',w.key===d.key,
        (!w.rows.length && w.key !== d.key ? 'disabled ' : '') + 'class="' + (!n(w.rate) ? 'na' : w.rate >= 50 ? 'hit' : 'miss') + '"')).join('') +
      '</div><div class="nb-caption">' + d.rows.length + ' games · ' + d.graded + ' graded · ' + d.pushes + (d.pushes === 1 ? ' push · ' : ' pushes · ') + missing + ' without a line' +
      (d.key === 'season' ? ' · ' + esc(season(P.games[0]?.season)) + ' excluding Cup final' : '') +
      (!d.graded && !d.pushes && d.rows.length ? '. Enter a comparison line to see hit rates.' : '') + '</div></section>';
  }

  function defense(P, d, c) {
    const u = d.u, t = u?.opponent_team;
    const tab = c.panel || 'defense';
    const tabs = '<div class="nb-stats">' + btn('panel','defense','Opponent',tab === 'defense') +
      btn('panel','h2h','Head to head',tab === 'h2h') + btn('panel','splits','Splits',tab === 'splits') + '</div>';
    if (!u && tab !== 'splits') return tabs + '<p class="nb-blank">No upcoming opponent on file.</p>';
    const head = u ? '<div class="nb-opponent">' + logo(u.opponent) + '<div><h4>' + esc(cap(u.opponent)) +
      (tab === 'defense' ? ' defense' : ' matchup') + '</h4><small>' + esc((u.home ? 'Home' : 'Away') + ' · ' + (u.time_tbd ? u.local_date + ' · TBD' : time(u.start_utc))) +
      '</small></div>' + (t ? '<div class="nb-record"><b>' + esc(t.record) + '</b><small>' + esc(season(t.season)) + '</small></div>' : '') + '</div>' : '';
    if (tab === 'h2h') {
      const list = d.games.filter(x => x.g.opponent === u.opponent);
      return tabs + head + '<div class="nb-subtitle">' + esc(label(d.stat)) + ' · ' + list.length + ' meetings · ' + one(avg(list.map(x => x.v))) + ' avg</div>' + table(list, 6);
    }
    if (tab === 'splits') {
      const groups = [['Home',g => g.home],['Away',g => !g.home],['Starter',g => g.starter === true],['Bench',g => g.starter === false],
        ['Back-to-back',g => g.rest_days === 1],['2+ days off',g => g.rest_days >= 3]];
      return tabs + '<div class="nb-subtitle">' + esc(label(d.stat)) + ' · Last 20 appearances</div><table><thead><tr><th>Split</th><th>Games</th><th>Avg</th><th>Min</th></tr></thead><tbody>' +
        groups.map(([title, f]) => {
          const list = d.games.slice(0,20).filter(x => f(x.g));
          return '<tr><td>' + title + '</td><td>' + list.length + '</td><td>' + one(avg(list.map(x => x.v))) + '</td><td>' + one(avg(list.map(x => x.g.minutes).filter(n))) + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    const group = c.group || t?.group || 'all';
    const metrics = Object.entries(t?.defense?.[group] || {});
    const context = u.lines ? '<div class="nb-context">' +
      (n(u.lines.total) ? '<span>Total <b>' + fmt(u.lines.total) + '</b></span>' : '') +
      (n(u.lines.team_margin) ? '<span>Spread <b>' + esc(cap(P.player.team)) + ' ' + delta(-u.lines.team_margin) + '</b></span>' : '') +
      (n(t?.points_against) ? '<span>Opp PPG <b>' + one(t.points_against) + '</b></span>' : '') + '</div>' : '';
    if (!metrics.length) return tabs + head + context + '<p class="nb-blank">No defensive splits recorded for this matchup.</p>';
    const choices = '<div class="nb-switch nb-groups" aria-label="Opponent defense by position">' +
      Object.keys(groupName).map(k => btn('group',k,groupName[k],k === group)).join('') + '</div>';
    const rows = metrics.map(([key,r]) => {
      const ratio = r.count > 1 ? (r.rank-1)/(r.count-1) : .5;
      const color = ratio < .333 ? 'miss' : ratio > .667 ? 'hit' : 'push';
      const w = Math.abs(50 - ratio * 100);
      return '<tr' + (key === d.stat ? ' class="nb-highlight"' : '') + '><td>' + esc(statName[key] || label(key)) + '</td><td><b>' + one(r.value) + '</b></td>' +
        '<td class="nb-meter ' + color + '"><i><em style="left:' + Math.min(50,ratio*100) + '%;width:' + w + '%"></em></i></td>' +
        '<td class="' + color + '"><strong>#' + fmt(r.rank) + '</strong></td><td>' + one(r.average) + '</td></tr>';
    }).join('');
    return tabs + head + context + choices +
      '<table class="nb-ranks"><thead><tr><th>Allowed</th><th>Per game</th><th>Tough ↔ Soft</th><th>Rank</th><th>League</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="nb-caption">Totals per game for ' + (group === 'all' ? 'all positions' : 'all ' + groupName[group].toLowerCase()) +
      ' combined. #1 allows the fewest among ' + metrics[0][1].count + ' teams with data.</div>';
  }
  function table(rows, limit) {
    if (!rows.length) return '<p class="nb-blank">No games on file.</p>';
    return '<table><thead><tr><th>Date</th><th>Opp</th><th>Open</th><th>Last</th><th>Actual</th><th>Diff</th></tr></thead><tbody>' +
      rows.slice(0,limit).map(({g, v, original, opening}) => {
        const diff = n(original) ? v - original : null;
        return '<tr><td>' + esc(date(g.date)) + '<small>/' + esc(String(g.date).slice(2,4)) + '</small></td><td>' + vs(g) + '</td><td>' + fmt(opening) + '</td><td>' + fmt(original) +
          '</td><td><b>' + fmt(v) + '</b></td><td class="' + (!n(diff) ? 'na' : diff > 0 ? 'hit' : diff < 0 ? 'miss' : 'push') + '"><strong>' + delta(diff) + '</strong></td></tr>';
      }).join('') + '</tbody></table>';
  }
  function moves(d, h) {
    const q = d.quote, s = d.series;
    if (h?.pending) return '<div class="nb-caption">Checking stored line changes…</div>';
    if (h?.err) return '<div class="nb-caption">Could not load line changes. Open Line moves to retry.</div>';
    const prices = Object.entries(s?.books || {}).map(([key, steps]) => [key, steps.at(-1)]).filter(([,x]) => n(x?.line));
    const odds = prices.length ? '<table><thead><tr><th>Book</th><th>Line</th><th>Over</th><th>Under</th></tr></thead><tbody>' +
      prices.slice(0,4).map(([key,x]) => '<tr><td>' + esc(key.replace(/_/g,' ')) + '</td><td>' + fmt(x.line) + '</td><td>' + delta(x.over) + '</td><td>' +
        delta(x.under) + '</td></tr>').join('') + '</tbody></table>' : '';
    return (q ? '<div class="nb-quote"><b>PrizePicks</b><span>Open <strong>' + fmt(q.first) + '</strong></span><span>Latest <strong>' +
      (q.pulled ? 'Pulled' : fmt(q.latest)) + '</strong></span><span>Move <strong>' + (q.pulled ? '—' : delta(q.move)) + '</strong></span></div>' :
      '<div class="nb-caption">No next-game PrizePicks quote on file for this stat.</div>') +
      odds + (q || odds ? '<div class="nb-caption">Stored quotes · ' + esc(time(h.data.updated_utc || q?.latest_utc || prices[0]?.[1].time_utc)) + '</div>' : '');
  }
  function overview() {
    const l = L(), c = l.nba, P = l.player;
    const d = data(P,c,l.lh);
    if (!d.stats.length) return '<p class="nb-blank">No box scores for this player yet.</p>';
    const history = d.rows.filter(x => n(x.original));
    return '<div class="nb-left">' + trends(P,d,c) +
      '<section class="nb-card nb-lines"><div class="nb-title"><h4>Next-game lines</h4>' + openTab('lines','Line moves') + openTab('books','All books') + '</div>' + moves(d,l.lh) + '</section></div>' +
      '<div class="nb-right"><section class="nb-card nb-defense">' + defense(P,d,c) + '</section>' +
      '<section class="nb-card nb-lines"><div class="nb-title"><h4>Previous lines</h4>' +
      (history.length > 5 ? btn('expanded','more',c.expanded ? 'Show fewer' : 'Show all', !!c.expanded) : '') + '</div><div class="nb-caption">' +
      esc(label(d.stat)) + ' · First and last pregame PrizePicks lines · ' + history.length + '/' + d.rows.length + ' games</div>' +
      (history.length ? table(history,c.expanded ? history.length : 5) : '<p class="nb-blank">No archived lines in this sample.</p>') + '</section></div>';
  }

  // Keep full labels on desktop and in the accessibility tree.
  function tabLabel(title) {
    const short = { 'Props board':'Props', 'Player stats':'Players', 'Team stats':'Teams',
      'Prop track record':'Record', 'Data sources':'Sources', 'Overview':'Stats',
      'Upcoming games':'Next', 'Line moves':'Lines', 'Game log':'Log', 'Add a pick':'+ Pick' }[title];
    return short ? '<span class="nb-long">' + esc(title) + '</span><span class="nb-short">' + esc(short) + '</span>' : esc(title);
  }

  function reveal(button) {
    const row = button?.parentElement;
    if (!row) return;
    // Switching a pinned tab should show the start of the new panel.
    if (getComputedStyle(row).position === 'sticky' && row.getBoundingClientRect().top <= 0) {
      const head = row.closest('.nb-stage')?.querySelector('.nb-head');
      const top = head ? head.getBoundingClientRect().bottom : row.closest('.sp-board').getBoundingClientRect().top;
      if (top < 0) window.scrollBy(0, top);
    } else if (row.scrollWidth > row.clientWidth) {
      row.scrollLeft += button.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - button.offsetWidth) / 2;
    }
  }

  // Shortcuts share the native select's options and change handler. The full
  // list stays one tap away, including stats with no room for a shortcut.
  function quickTabs(label, choices, current, select, more = 'More') {
    return '<div class="nb-quick" role="group" aria-label="' + esc(label) + '">' +
      choices.map(([key, title]) => '<button type="button" data-nb-quick="' + esc(key) +
        '" aria-pressed="' + (current === key) + '">' + esc(title) + '</button>').join('') +
      '<div class="nb-quick-more"><span aria-hidden="true">' + esc(more) + '⌄</span>' + select + '</div></div>';
  }
  function bind(root) {
    const find = sel => root.querySelector(sel);
    root.addEventListener('error', e => {
      if (e.target.matches?.('.nb-photo img,.nb-logo')) e.target.remove();
    }, true);
    function latest() {
      const scroller = find('.nb-scroll');
      if (scroller) scroller.scrollLeft = scroller.scrollWidth;
    }
    function refresh(target) {
      const body = find('.nb-overview');
      if (!body || !L().player) return;
      const oldScroll = find('.nb-scroll')?.scrollLeft;
      const old = target || root.ownerDocument.activeElement;
      const key = old?.dataset?.nb;
      const match = e => key ? e.dataset.nb === key && e.dataset.val === old.dataset.val :
        old?.matches?.('[data-nb-line]') ? e.matches('[data-nb-line]') :
        old?.dataset?.nbSelect && old.dataset.nbSelect === e.dataset.nbSelect;
      const typed = old?.matches?.('[data-nb-line]') && !target ? old.value : null;
      body.innerHTML = overview();
      const active = [...body.querySelectorAll('button,select,input')].find(match);
      if (active && typed != null) active.value = typed;
      if (active) active.focus({preventScroll:true});
      if (key === 'range' || key === 'stat' || old?.dataset?.nbSelect === 'venue') latest();
      else if (find('.nb-scroll')) find('.nb-scroll').scrollLeft = oldScroll || 0;
    }
    function inspect(event) {
      const b = event.target.closest?.('[data-nb-game]');
      if (!b || b.getAttribute('aria-pressed') === 'true') return;
      const l = L(), d = data(l.player,l.nba,l.lh);
      const row = d.rows[d.rows.length-1-Number(b.dataset.nbGame)];
      if (row) {
        find('.nb-game[aria-pressed="true"]')?.setAttribute('aria-pressed','false');
        b.setAttribute('aria-pressed','true');
        find('[data-nb-readout]').innerHTML = readout(row);
      }
    }
    root.addEventListener('pointerover', e => { if (e.pointerType === 'mouse') inspect(e); });
    root.addEventListener('click',inspect);
    root.addEventListener('focusin',inspect);
    root.addEventListener('click',e => {
      const filters = e.target.closest('[data-nb-filters]');
      if (filters) {
        filters.setAttribute('aria-expanded', String(filters.getAttribute('aria-expanded') !== 'true'));
        return;
      }
      const quick = e.target.closest('[data-nb-quick]');
      if (quick) {
        const select = quick.closest('.nb-quick').querySelector('select');
        select.value = quick.dataset.nbQuick;
        select.dispatchEvent(new Event('change', { bubbles:true }));
        return;
      }
      const shortcut = e.target.closest('[data-nb-view]');
      if (shortcut) {
        shortcut.closest('details').open = false;
        const view = [...root.querySelectorAll('.sp-league-nav [data-sp-view]')].find(b => b.dataset.spView === shortcut.dataset.nbView);
        view?.click();
        view?.focus({preventScroll:true});
        return;
      }
      const selected = e.target.closest('.sp-ptabs [data-sp-ptab]');
      if (selected) reveal(selected);
      if (e.target.closest('[data-nb-find]')) {
        const search = find('.nb-search');
        search.hidden = !search.hidden;
        const mobile = find('.nb-phone-find');
        const opener = mobile?.offsetWidth ? mobile : find('.nb-rail [data-nb-find]');
        (search.hidden ? opener : find('[data-nb-query]'))?.focus();
        return;
      }
      const jump = e.target.closest('[data-nb-jump]')?.dataset.nbJump;
      if (jump) {
        const l = L();
        if (jump === 'lines' && l.lh) {
          l.lh.stat = data(l.player,l.nba,l.lh).stat;
          l.lh.pick = l.player.next_game?.game_id;
        }
        const tab = find('[data-sp-ptab="' + jump + '"]');
        tab?.click(); tab?.focus();
        return;
      }
      const b = e.target.closest('[data-nb]');
      if (!b) return;
      const c = L().nba, { nb, val } = b.dataset;
      if (nb === 'reset') { c.board = c.custom = c.fixed = null; }
      else if (nb === 'mode') c.fixed = val === 'fixed';
      else if (nb === 'expanded') c.expanded = !c.expanded;
      else if (nb === 'stat') changeStat(c,val);
      else if (['side','group','range','panel'].includes(nb)) c[nb] = val;
      refresh(b);
      if (nb === 'mode' && c.fixed && !find('[data-nb-line]')?.value) find('[data-nb-line]')?.focus();
    });
    function changeStat(c, v) {
      if (v && c.stat !== v) { c.stat = v; c.board = c.custom = c.fixed = null; }
    }
    root.addEventListener('change',e => {
      const t = e.target, c = L().nba;
      if (t.closest('.nb-quick')) {
        t.closest('.nb-quick').querySelectorAll('[data-nb-quick]').forEach(b =>
          b.setAttribute('aria-pressed', String(b.dataset.nbQuick === t.value)));
      }
      if (t.matches('[data-nb-select]')) {
        if (t.dataset.nbSelect === 'stat') changeStat(c,t.value);
        else c.venue = t.value;
        refresh(t);
      }
    });
    let pending;
    root.addEventListener('input',e => {
      const t = e.target;
      if (t.matches('[data-nb-line]')) {
        const c = L().nba;
        if (!t.validity.valid) return;
        c.custom = t.value === '' ? null : +t.value;
        c.fixed = n(c.custom) ? true : null;
        const content = find('.nb-overview');
        // Keep the input and its caret while replacing computed values.
        const tmp = root.ownerDocument.createElement('template');
        tmp.innerHTML = overview();
        for (const sel of ['.nb-summary','.nb-chart','.nb-readout','.nb-keys','.nb-windows','.nb-compare + .nb-caption','.nb-windows + .nb-caption','.nb-compare .nb-switch']) {
          const next = tmp.content.querySelector(sel), old = content.querySelector(sel);
          if (next && old) {
            const left = old.querySelector('.nb-scroll')?.scrollLeft;
            old.replaceWith(next);
            if (left != null) next.querySelector('.nb-scroll').scrollLeft = left;
          }
        }
        const reset = find('[data-nb="reset"]');
        if (!reset && tmp.content.querySelector('[data-nb="reset"]')) find('.nb-compare').append(tmp.content.querySelector('[data-nb="reset"]'));
        if (reset && !n(c.custom) && !n(c.board)) reset.remove();
        return;
      }
      if (!t.matches('[data-nb-query]')) return;
      clearTimeout(pending);
      const results = t.parentNode.querySelector('[role="status"]'), q = t.value.trim();
      results.textContent = q.length < 2 ? '' : 'Searching…';
      if (q.length < 2) return;
      pending = setTimeout(async () => {
        try {
          const r = await api('players',{sport:'nba',q});
          if (q === t.value.trim() && t.isConnected) results.innerHTML = r.players.map(p =>
            '<button type="button" data-sp-player="' + esc(p.player_id) + '">' + photo(p) + esc(p.name) + ' · ' + esc(cap(p.team)) + '</button>').join('') || 'No matching players.';
        } catch { if (q === t.value.trim()) results.textContent = 'Could not load players.'; }
      },220);
    });
    root.addEventListener('keydown',e => {
      if (e.key === 'Escape' && e.target.closest('.nb-search')) find('.nb-search [data-nb-find]').click();
    });
    return { latest, refresh };
  }
  return { photo, logo, board, start, header, overview, data, bind, tabLabel, quickTabs, reveal };
}
