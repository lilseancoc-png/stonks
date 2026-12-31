// The All picks page (2026-12-31): every recommended player line and moneyline
// of the four sports in one list, one line each, with the place to bet it.
// One request (route op `picks`, lib/sports/all-picks.mjs) reads what the
// hourly props scan saved; nothing is built here and no pick is changed.
// Serialized by render.mjs into the page's one script, so it uses only what it
// is handed plus its own names.
export function sportsAllPicks(host, doc, { escape, team, api, fmtTime, zone, seg, emptyBox, owner }) {
  const PAGE = 'sports-all-picks', BOOKS_KEY = 'stonks-sports-my-books-v1', FIRST = 10, STALE_MS = 5 * 60000;
  const SPORTS = [['nba', 'NBA'], ['nfl', 'NFL'], ['mlb', 'MLB'], ['soccer', 'Soccer']];
  const sportName = (s) => (SPORTS.find(([k]) => k === s) || [s, s])[1];
  const S = { data: null, err: null, at: 0, pending: null, sport: 'all', day: 'all', all: false, books: false, games: false };
  const root = () => doc.getElementById(PAGE + '-root');
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

  // The sportsbooks this person can use, kept on the device; null = every one.
  function myBooks() {
    try { const v = JSON.parse(host.localStorage.getItem(BOOKS_KEY)); return Array.isArray(v) && v.length ? v : null; } catch (_) { return null; }
  }
  function saveBooks(list) {
    try { if (list) host.localStorage.setItem(BOOKS_KEY, JSON.stringify(list)); else host.localStorage.removeItem(BOOKS_KEY); } catch (_) {}
  }
  function allBooks(data) {
    const seen = new Map();
    data.players.concat(data.moneylines).forEach((r) => r.offers.forEach((o) => seen.set(o.book, o)));
    const rank = { sportsbook: 0, pickem: 1, exchange: 2 };
    return [...seen.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name));
  }

  // ---- What each line shows -----------------------------------------------
  const doubt = (o) => !!(o.stale || o.far);
  const good = (o, data) => !!o && !doubt(o) && isNum(o.edge) && o.edge >= data.good_edge;
  // The offers this person can take, best first, and the line's tag for them:
  // "Good price" follows the place named, not one they do not use.
  function mine(rows, books, data) {
    const out = [];
    rows.forEach((r) => {
      const offers = books ? r.offers.filter((o) => books.includes(o.book)) : r.offers;
      if (!offers.length) return;
      const tag = r.tier === 'clears' ? 'clears' : r.tier === 'app_only' ? 'app' : good(offers[0], data) ? 'good' : r.tier === 'model_lean' ? 'model' : '';
      out.push({ ...r, offers, tag });
    });
    const rank = { clears: 0, good: 1, model: 2, '': 3, app: 4 };
    return out.map((r, i) => [r, i]).sort((a, b) => rank[a[0].tag] - rank[b[0].tag] || (a[0].tag === 'good' ? b[0].offers[0].edge - a[0].offers[0].edge : 0) || a[1] - b[1]).map(([r]) => r);
  }
  const TAGS = { clears: 'Clears 57.7%', good: 'Good price', model: 'Our model likes it', app: 'No sportsbook price' };
  const price = (o) => (isNum(o.cents) ? String(o.cents).replace(/\.0$/, '') + '¢' : o.price == null ? '' : (o.price > 0 ? '+' : '−') + Math.abs(o.price));
  const place = (o) => escape(o.name) + (price(o) ? ' ' + price(o) : '');
  // The time zone is named once, on the "Prices from" line.
  const clock = (iso) => escape(fmtTime(iso, zone()).replace(/ (AM|PM) .+$/, '\u00a0$1'));
  function dayWord(iso) {
    const key = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: zone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    const d = new Date(iso), now = Date.now();
    if (key(d) === key(new Date(now))) return 'Today';
    if (key(d) === key(new Date(now + 86400000))) return 'Tomorrow';
    return new Intl.DateTimeFormat('en-US', { timeZone: zone(), weekday: 'short', month: 'short', day: 'numeric' }).format(d);
  }
  // The team the bet is on stands out in the matchup.
  const teams = (r) => r.matchup.split(' @ ').map((t) => (r.team && t.toLowerCase() === r.team ? '<b>' + escape(t) + '</b>' : escape(t))).join(' @ ');
  function rowHtml(r, bet) {
    const use = r.offers[0], others = r.offers.slice(1).filter((o) => !doubt(o)), next = others[0];
    // An exchange or PrizePicks first: also name the best regular sportsbook.
    const book = use.kind === 'sportsbook' ? next : others.find((o) => o.kind === 'sportsbook') || next;
    return '<li class="ap-row"><div class="ap-bet">' + bet +
      '<small>' + (S.sport === 'all' ? sportName(r.sport) + ' · ' : '') + teams(r) + ' · ' + dayWord(r.start_utc) + ' ' + clock(r.start_utc) + '</small>' +
      (r.tag || r.injury ? '<span class="ap-tags">' + (r.tag ? '<i class="ap-tag ap-' + r.tag + '">' + TAGS[r.tag] + '</i>' : '') + (r.injury ? '<i class="ap-tag ap-hurt">' + escape(r.injury) + '</i>' : '') + '</span>' : '') + '</div>' +
      '<div class="ap-chance"><b>' + (isNum(r.chance) ? Math.round(r.chance * 100) + '%' : '—') + '</b><small>chance</small></div>' +
      '<div class="ap-use"><b><span class="ap-word">Use </span>' + escape(use.name) + (price(use) ? ' <span class="ap-price">' + price(use) + '</span>' : '') + '</b>' +
      '<small>' + (use.stale ? 'Old price, check it first' : use.far ? 'Far from the others, check it first' : book ? 'or ' + place(book) : use.kind === 'pickem' ? 'with 2 or more picks' : r.offers.length > 1 ? 'the others look old or wrong' : myBooks() ? 'the only one of yours' : 'the only one we see') + '</small></div></li>';
  }
  const playerRow = (r) => rowHtml(r, '<a href="/?tab=sports-' + r.sport + '&player=' + encodeURIComponent(r.player_id) + '" data-ap-player>' + escape(r.player) + '</a><strong class="ap-' + r.side + '">' + (r.side === 'over' ? 'Over ' : 'Under ') + r.line + ' ' + escape(r.stat_label) + '</strong>');
  const moneyRow = (r) => rowHtml(r, '<strong>' + (r.team === 'draw' ? 'Draw' : (r.team_name ? escape(r.team_name) : team(r.team)) + ' to win') + '</strong>');

  // ---- The page -------------------------------------------------------------
  const list = (rows, html) => '<ol class="ap-list">' + rows.map(html).join('') + '</ol>';
  function booksHtml(data, books) {
    const every = allBooks(data);
    return '<details class="ap-books"' + (S.books ? ' open' : '') + '><summary>My sportsbooks: ' + (books ? every.filter((b) => books.includes(b.book)).length + ' of ' + every.length : 'all') + '</summary><div class="ap-booklist">' +
      every.map((b) => '<label><input type="checkbox" data-ap-book="' + escape(b.book) + '"' + (!books || books.includes(b.book) ? ' checked' : '') + '> ' + escape(b.name) + '</label>').join('') +
      '<button type="button" class="sp-link" data-ap="books-all">All</button><button type="button" class="sp-link" data-ap="books-none">None</button></div></details>';
  }
  function savedHtml(data) {
    const shown = Object.entries(data.sports).filter(([s, x]) => x.state === 'ok' && (S.sport === 'all' || S.sport === s) && x.players + x.moneylines);
    if (!shown.length) return '';
    const oldest = shown.sort((a, b) => a[1].saved_utc.localeCompare(b[1].saved_utc))[0][1];
    // Counted from the answer's own clock, plus the time this page has been open.
    const min = Math.max(0, Math.round((Date.parse(data.generated_utc) - Date.parse(oldest.saved_utc) + (Date.now() - S.at)) / 60000));
    const age = min < 90 ? min + ' min ago' : Math.round(min / 60) + ' hours ago';
    return '<p class="ap-when' + (min > 90 ? ' ap-old' : '') + '">Prices from ' + escape(fmtTime(oldest.saved_utc, zone())) + ', ' + age + '.' + (min > 90 ? ' Check the price in the app first.' : '') + '</p>';
  }
  function html() {
    if (!owner()) return emptyBox('Owner sign-in required.');
    const data = S.data;
    if (!data) return S.err ? emptyBox('The picks could not be loaded.', '<button type="button" class="sp-retry" data-ap="retry">Try again</button>') : '<p class="sp-loading">Loading…</p>';
    if (data.state === 'off') return emptyBox('This page is switched off.', 'Turn on "All picks page" in Settings.');
    if (data.state === 'unavailable') return emptyBox('The picks could not be loaded.', '<button type="button" class="sp-retry" data-ap="retry">Try again</button>');
    const now = Date.now(), open = (r) => Date.parse(r.start_utc) > now, P = data.players.filter(open), M = data.moneylines.filter(open), both = P.concat(M);
    if (!both.length) return emptyBox('No picks right now.', 'The list is made every hour on game days, once lines are posted.');
    const has = SPORTS.filter(([s]) => both.some((r) => r.sport === s)), none = SPORTS.filter(([s]) => !both.some((r) => r.sport === s));
    if (S.sport !== 'all' && !has.some(([s]) => s === S.sport)) S.sport = 'all';
    const inSport = (r) => S.sport === 'all' || r.sport === S.sport;
    const days = [...new Map(both.filter(inSport).sort((a, b) => a.start_utc.localeCompare(b.start_utc)).map((r) => [dayWord(r.start_utc), 1])).keys()];
    if (!days.includes(S.day)) S.day = 'all';
    const show = (r) => inSport(r) && (S.day === 'all' || dayWord(r.start_utc) === S.day), books = myBooks();
    const players = mine(P.filter(show), books, data), money = mine(M.filter(show), books, data), hidden = both.filter(show).length - players.length - money.length;
    const best = money.filter((r) => r.tag), rest = money.filter((r) => !r.tag), cut = S.all ? players : players.slice(0, FIRST);
    // Strong first; a pick that meets neither bar never sits under the same heading.
    const isStrong = (r) => r.tag === 'clears' || r.tag === 'good', strong = cut.filter(isStrong), weak = cut.filter((r) => !isStrong(r));
    return '<div class="ap-top">' + (has.length > 1 ? seg('data-ap-sport', [['all', 'All']].concat(has), S.sport, 'Sport') : '') +
      (days.length > 1 ? seg('data-ap-day', [['all', 'All days']].concat(days.map((d) => [d, d])), S.day, 'Day') : '') + booksHtml(data, books) + '</div>' + savedHtml(data) +
      (hidden ? '<p class="ap-when">' + hidden + (hidden === 1 ? ' pick is' : ' picks are') + ' hidden: not at the sportsbooks you chose.</p>' : '') +
      '<div class="ap-cols"><section><h2>Player picks <span>' + players.length + '</span>' + (players.length > 3 && money.length ? '<button type="button" class="sp-link ap-jump" data-ap="jump">Moneylines ↓</button>' : '') + '</h2>' +
      (players.length ? (strong.length ? list(strong, playerRow) : '<p class="sp-muted">No player pick is strong enough right now. These are the closest.</p>') +
        (weak.length ? (strong.length ? '<h3 class="ap-weak">Weaker picks <small>the best of the rest</small></h3>' : '') + list(weak, playerRow) : '') + (players.length > FIRST ? '<button type="button" class="ap-more" data-ap="all">' + (S.all ? 'Show the first ' + FIRST : 'Show all ' + players.length) + '</button>' : '') : '<p class="sp-muted">None right now.</p>') +
      '</section><section><h2 id="ap-money" tabindex="-1">Moneylines <span>' + money.length + '</span></h2>' +
      (!money.length ? '<p class="sp-muted">None right now.</p>' : best.length ? list(best, moneyRow) : '<p class="sp-muted">No moneyline pays more than it should right now. These are the best prices.</p>') +
      (!rest.length ? '' : !best.length ? list(rest, moneyRow) : '<details class="ap-rest"' + (S.games ? ' open' : '') + '><summary>' + rest.length + ' more game' + (rest.length === 1 ? '' : 's') + ', best price only</summary>' + list(rest, moneyRow) + '</details>') +
      '</section></div><div class="ap-notes"><p><b>No list has a proven edge yet.</b> Research and paper picks only.</p>' +
      '<p><b>Chance</b> is what the sportsbooks\u2019 own prices say with their cut taken out: the lowest of three or more for a player, the middle one for a moneyline. <b>Clears 57.7%</b> means even the lowest is at or above what each pick in a PrizePicks 2-pick entry needs. <b>Good price</b> means it pays at least 1% more than the other sportsbooks say it should. <b>Weaker picks</b> meet neither. PrizePicks needs two or more picks in an entry.</p>' +
      (none.length ? '<p>No picks right now: ' + none.map(([, n]) => n).join(', ') + '.</p>' : '') + '</div>';
  }
  function paint(focus) {
    const el = root();
    if (!el) return;
    el.innerHTML = html();
    if (focus) el.querySelector(focus)?.focus();
  }

  // ---- Loading and clicks -----------------------------------------------------
  function read() {
    if (S.pending) return S.pending;
    S.pending = api('picks').then((d) => {
      if (!Array.isArray(d.players) || !Array.isArray(d.moneylines) || !d.sports) throw new Error('Unexpected Sports response');
      S.data = d; S.err = null; S.at = Date.now();
    }).catch((e) => { S.err = e; }).finally(() => { S.pending = null; paint(); });
    return S.pending;
  }
  let bound = false;
  function bind() {
    const el = root();
    if (bound || !el) return;
    bound = true;
    el.addEventListener('click', (e) => {
      const a = e.target.closest('[data-ap-player]');
      if (a) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        // The site's own router opens the player; Back returns to this list.
        e.preventDefault();
        host.history.pushState(null, '', a.getAttribute('href'));
        host.dispatchEvent(new host.PopStateEvent('popstate'));
        host.scrollTo(0, 0);
        return;
      }
      const b = e.target.closest('button');
      if (!b) return;
      const sport = b.getAttribute('data-ap-sport'), day = b.getAttribute('data-ap-day'), act = b.getAttribute('data-ap');
      if (sport) { S.sport = sport; S.all = false; paint('[data-ap-sport="' + sport + '"]'); }
      else if (day) { S.day = day; S.all = false; paint('[data-ap-day="' + day + '"]'); }
      else if (act === 'all') { S.all = !S.all; paint('[data-ap="all"]'); }
      else if (act === 'jump') { const h = doc.getElementById('ap-money'); h.scrollIntoView(); h.focus({ preventScroll: true }); }
      else if (act === 'retry') { S.data = S.err = null; paint(); read(); }
      else if (act === 'books-all') { saveBooks(null); paint('[data-ap="books-all"]'); }
      else if (act === 'books-none') { saveBooks(['none']); paint('[data-ap="books-none"]'); }
    });
    el.addEventListener('change', (e) => {
      const id = e.target.getAttribute('data-ap-book');
      if (!id || !S.data) return;
      const every = allBooks(S.data).map((b) => b.book), had = myBooks() || every;
      const next = e.target.checked ? had.filter((b) => b !== 'none' && b !== id).concat(id) : had.filter((b) => b !== id);
      saveBooks(every.every((b) => next.includes(b)) ? null : next.length ? next : ['none']);
      paint('[data-ap-book="' + id + '"]');
    });
    el.addEventListener('toggle', (e) => {
      if (e.target.matches('.ap-books')) S.books = e.target.open;
      if (e.target.matches('.ap-rest')) S.games = e.target.open;
    }, true);
    doc.addEventListener('visibilitychange', () => { if (!doc.hidden && doc.body.dataset.activeTab === PAGE && owner()) fresh(); });
  }
  // A saved answer stays on screen while a newer one is read.
  function fresh() { paint(); if (!S.data || Date.now() - S.at > STALE_MS) read(); }
  function load(force) { bind(); if (!owner()) { paint(); return; } if (force) S.at = 0; fresh(); }
  return { PAGE, load, html, state: S, saveBooks };
}
