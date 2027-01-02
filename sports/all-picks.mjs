// The All picks page (2026-12-31): the best player lines and moneylines of the
// four sports in one list, one line each, with the place to bet it. Only a best
// pick (the bar in lib/sports/all-picks.mjs, 2027-01-01) says "Use"; every
// other line is folded away below, in grey, with what it lacked. The best
// picks' own results so far stand over the list, good or bad.
// One request (route op `picks`, lib/sports/all-picks.mjs) reads what the
// hourly props scan saved; nothing is built here and no pick is changed.
// "Why?" on a line (or a tap anywhere on it) opens the reasons: the price put
// in words from the line's own numbers, then the saved reasons for and against
// it (lib/sports/all-picks-why.mjs), then every place that takes the bet.
// Serialized by render.mjs into the page's one script, so it uses only what it
// is handed plus its own names.
export function sportsAllPicks(host, doc, { escape, team, api, fmtTime, zone, seg, emptyBox, owner }) {
  const PAGE = 'sports-all-picks', BOOKS_KEY = 'stonks-sports-my-books-v1', FIRST = 10, STALE_MS = 5 * 60000;
  const SPORTS = [['nba', 'NBA'], ['nfl', 'NFL'], ['mlb', 'MLB'], ['soccer', 'Soccer']];
  const sportName = (s) => (SPORTS.find(([k]) => k === s) || [s, s])[1];
  const S = { data: null, err: null, at: 0, pending: null, sport: 'all', day: 'all', all: false, books: false, rest: false, open: new Set() };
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
  // The offers this person can take, best first, and whether the line is a best
  // pick at one of them. Best picks lead, then what pays most for its chance.
  function mine(rows, books) {
    const out = [];
    rows.forEach((r) => {
      const offers = books ? r.offers.filter((o) => books.includes(o.book)) : r.offers;
      // The percent is the one the place named first is judged on.
      if (offers.length) out.push({ ...r, offers, best: offers[0].best === true, chance: isNum(offers[0].fair) ? offers[0].fair : r.chance });
    });
    return out.map((r, i) => [r, i]).sort((a, b) => b[0].best - a[0].best || doubt(a[0].offers[0]) - doubt(b[0].offers[0]) || (b[0].offers[0].edge ?? -9) - (a[0].offers[0].edge ?? -9) || a[1] - b[1]).map(([r]) => r);
  }
  // What a place lacked to be a best pick, in two or three words.
  const few = (o) => (o.others ? 'Only ' + o.others + ' to compare' : 'Nothing to compare');
  function lacks(o) {
    if (o.stale) return 'Old price, check it';
    if (o.far) return 'Too good, check it';
    if (!isNum(o.edge)) return 'Nothing to compare';
    if (o.edge < 0) return o.kind === 'pickem' ? 'Chance too low' : 'Pays too little';
    return { old: 'Price may be gone', few: few(o), low: 'Not all agree', chance: 'Long shot', hurt: 'Injury report', report: 'Injuries not checked' }[o.miss] || 'About even';
  }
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
  // ---- Chance against what the price needs -----------------------------------
  // Whole percents, or one decimal when the two are within a point.
  const pc = (x, fine) => (fine ? (Math.round(x * 1000) / 10).toFixed(1) : Math.round(x * 100)) + '%';
  const tight = (r) => isNum(r.chance) && isNum(r.offers[0].need) && Math.abs(r.chance - r.offers[0].need) < 0.01;
  const needOf = (o, fine) => pc(o.need, fine || o.kind === 'pickem');
  const keyOf = (r) => [r.sport, r.game_id, r.player_id || r.team, r.stat || 'ml', r.side || '', r.line ?? ''].join('|');
  const betName = (r) => (r.player ? r.player + ', ' + (r.side === 'over' ? 'Over ' : 'Under ') + r.line + ' ' + r.stat_label : r.team === 'draw' ? 'Draw' : (r.team_name || team(r.team)) + ' to win');

  // The price in words, from the numbers on the line itself.
  function priceWords(r) {
    const o = r.offers[0], they = r.player || r.team === 'draw' ? 'this has' : 'they have', out = [];
    if (o.kind === 'pickem') {
      out.push('On PrizePicks each pick in a 2-pick entry has to win 57.7% of the time.');
      if (r.tier === 'app_only') out.push('No sportsbook prices this line, so there is nothing to check it against.' + (isNum(r.chance) ? ' Our last estimate was ' + pc(r.chance) + '.' : ''));
      else if (isNum(r.chance)) out.push('Going by the sportsbooks\u2019 prices, the chance is ' + pc(r.chance, true) + '.');
    } else {
      const fee = o.kind === 'exchange' ? ' after its fee' : '';
      if (isNum(o.need)) out.push(o.name + (isNum(o.cents) ? ' asks ' : ' pays ') + price(o) + ', so ' + they + ' to win ' + pc(o.need, true) + ' of the time to break even' + fee + '.');
      if (!isNum(o.edge)) out.push('It is the only price we see, so there is nothing to check it against.');
      else {
        const c = Math.round(Math.abs(o.edge) * 100);
        out.push('Going by everyone else\u2019s prices, the chance is ' + pc(r.chance, true) + '. ' + (c === 0 ? 'That is about break-even.' : 'If they are right, you ' + (o.edge > 0 ? 'make' : 'lose') + ' about ' + c + '\u00a2 per $1 on average.') + (r.books < 3 ? ' Only ' + r.books + ' sportsbook' + (r.books === 1 ? ' prices' : 's price') + ' it, so trust this less.' : ''));
      }
    }
    if (o.stale) out.push('This price has not changed for over 2 hours while the others moved. Check that it is still there.');
    else if (o.far) out.push('This price is far better than everywhere else, which usually means it is old or wrong. Check it first.');
    else if (o.best) out.push('It is a best pick because all ' + o.others + ' others at this ' + (r.player ? 'line' : 'game') + ' agree: even the lowest says ' + pc(o.low, true) + '.');
    else if (o.edge >= 0) {
      const miss = { old: 'the price was not in our newest read and may be gone', few: (o.others ? 'only ' + o.others + ' other' + (o.others === 1 ? ' place prices' : ' places price') : 'nobody else prices') + ' this exact ' + (r.player ? 'line' : 'bet'),
        low: 'the others do not all agree: the lowest says ' + pc(o.low ?? 0, true), chance: 'it wins less than 40% of the time', hurt: 'the player is on the injury report', report: 'we had no injury report to check the player against' }[o.miss] || 'it pays back too little to matter';
      out.push('We left it out of the best picks because ' + miss + '.');
    }
    return out.join(' ');
  }
  function whyHtml(r) {
    const KIND = { '+': ['ap-yes', 'For'], '-': ['ap-no', 'Against'], '': ['', 'Note'] }, order = ['+', '-', ''];
    const why = (Array.isArray(r.why) ? r.why : []).filter((w) => Array.isArray(w) && KIND[w[0]]).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    return '<div class="ap-why"><p>' + escape(priceWords(r)) + '</p>' +
      (why.length ? '<ul class="ap-reasons">' + why.map(([dir, text]) => '<li><b class="' + KIND[dir][0] + '">' + KIND[dir][1] + '</b><span>' + escape(text) + '</span></li>').join('') + '</ul>' : '') +
      '<h4>Where you can bet it</h4><ul class="ap-places">' + r.offers.map((o) => { return '<li><b>' + place(o) + '</b><span>' + (isNum(o.need) ? 'needs ' + needOf(o, true) : '') + '</span><span' + (o.best ? ' class="ap-yes">Best pick' : (o.edge < 0 ? ' class="ap-no"' : '') + '>' + lacks(o)) + '</span></li>'; }).join('') + '</ul></div>';
  }
  // The small line under the place named first.
  function underUse(r) {
    const use = r.offers[0], more = r.offers.length > 1;
    if (!r.best) return use.stale || use.far ? 'check it first' : !more ? (myBooks() ? 'the only one of yours' : 'the only one we see') : 'best price we see';
    // An exchange or PrizePicks first: also name the best regular sportsbook.
    const also = r.offers.slice(1).filter((o) => o.best), book = use.kind === 'sportsbook' ? also[0] : also.find((o) => o.kind === 'sportsbook') || also[0];
    return book ? 'or ' + place(book) : use.kind === 'pickem' ? 'with 2 or more picks' : more ? 'only here, the others fall short' : myBooks() ? 'the only one of yours' : 'the only one we see';
  }
  const shown = new Map();   // each line on the page by its key, for "Why?"
  function rowHtml(r, bet) {
    const use = r.offers[0], key = keyOf(r), open = S.open.has(key), fine = tight(r);
    shown.set(key, r);
    return '<li class="ap-row" data-ap-row="' + escape(key) + '"><div class="ap-bet">' + bet +
      '<small>' + (S.sport === 'all' ? sportName(r.sport) + ' · ' : '') + teams(r) + ' · ' + dayWord(r.start_utc) + ' ' + clock(r.start_utc) + '</small>' +
      '<span class="ap-tags">' + (r.best ? '<i class="ap-tag ap-agree">All ' + use.others + ' others agree</i>' : r.injury && use.miss === 'hurt' ? '' : '<i class="ap-tag">' + lacks(use) + '</i>') + (r.injury ? '<i class="ap-tag ap-hurt">' + escape(r.injury) + '</i>' : '') +
      '<button type="button" class="ap-ask" data-ap="why" aria-expanded="' + open + '" aria-label="Why? ' + escape(betName(r)) + '">Why?</button></span></div>' +
      '<div class="ap-chance"><span><b>' + (isNum(r.chance) ? pc(r.chance, fine) : '—') + '</b> <small>chance</small></span>' + (isNum(use.need) ? '<small>needs ' + needOf(use, fine) + '</small>' : '') + '</div>' +
      '<div class="ap-use' + (r.best ? '' : ' ap-poor') + '"><b>' + (r.best ? '<span class="ap-word">Use </span>' : '') + escape(use.name) + (price(use) ? ' <span class="ap-price">' + price(use) + '</span>' : '') + '</b><small>' + underUse(r) + '</small></div>' +
      (open ? whyHtml(r) : '') + '</li>';
  }
  // Opens or closes one line in place: nothing else on the page is redrawn.
  function toggleWhy(li) {
    const key = li.getAttribute('data-ap-row'), r = shown.get(key), open = !S.open.has(key);
    if (!r) return;
    if (open) { S.open.add(key); li.insertAdjacentHTML('beforeend', whyHtml(r)); } else { S.open.delete(key); li.querySelector('.ap-why')?.remove(); }
    li.querySelector('[data-ap="why"]').setAttribute('aria-expanded', String(open));
  }
  const playerRow = (r) => rowHtml(r, '<a href="/?tab=sports-' + r.sport + '&player=' + encodeURIComponent(r.player_id) + '" data-ap-player>' + escape(r.player) + '</a><strong class="ap-' + r.side + '">' + (r.side === 'over' ? 'Over ' : 'Under ') + r.line + ' ' + escape(r.stat_label) + '</strong>');
  const moneyRow = (r) => rowHtml(r, '<strong>' + (r.team === 'draw' ? 'Draw' : (r.team_name ? escape(r.team_name) : team(r.team)) + ' to win') + '</strong>');

  // ---- The page -------------------------------------------------------------
  const list = (rows) => '<ol class="ap-list">' + rows.map((r) => (r.player ? playerRow(r) : moneyRow(r))).join('') + '</ol>';
  // How the best picks have done: every one counted from its first listing.
  function scoreHtml(rec) {
    const x = rec?.all, cents = (v) => (v < 0 ? '\u2212' : '+') + Math.round(Math.abs(v) * 100) + '\u00a2';
    if (!x || x.state === 'none') return '<p class="ap-score"><b>Our score:</b> none graded yet. Each best pick is saved when it is first listed and graded after its game.</p>';
    const END = { few: 'Too few to judge.', open: 'Not proven yet.', ahead: 'Ahead so far, not proven.', proven: 'Ahead over ' + x.bets + ' bets.', behind: 'These have lost so far. Do not rely on them.' };
    return '<p class="ap-score' + (x.state === 'behind' ? ' ap-old' : '') + '"><b>Our score since ' + escape(new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(rec.since + 'T12:00:00Z'))) + ':</b> ' + x.won + ' won, ' + x.lost + ' lost' + (x.ties ? ', ' + x.ties + ' tied' : '') + ', ' + cents(x.return) + ' per $1 bet' +
      (isNum(x.low) ? ' (likely between ' + cents(x.low) + ' and ' + cents(x.high) + ')' : '') + '. ' + END[x.state] + (rec.missing?.length ? ' ' + rec.missing.map(sportName).join(' and ') + ' not counted right now.' : '') + '</p>';
  }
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
    const rows = both.filter(show), all = mine(rows, books), best = all.filter((r) => r.best), rest = all.filter((r) => !r.best), players = rest.filter((r) => r.player), money = rest.filter((r) => !r.player);
    const hidden = rows.length - all.length, elsewhere = rows.filter((r) => r.offers[0].best).length - best.length, cut = S.all ? best : best.slice(0, FIRST);
    const unread = has.filter(([s]) => data.sports[s]?.no_report && P.some((r) => r.sport === s));
    // A list past its time holds no best pick (allPicksView), so say that instead.
    const old = !best.length && !elsewhere && has.filter(([s]) => S.sport === 'all' || s === S.sport).every(([s]) => data.sports[s]?.old);
    return '<div class="ap-top">' + (has.length > 1 ? seg('data-ap-sport', [['all', 'All']].concat(has), S.sport, 'Sport') : '') +
      (days.length > 1 ? seg('data-ap-day', [['all', 'All days']].concat(days.map((d) => [d, d])), S.day, 'Day') : '') + booksHtml(data, books) + '</div>' + savedHtml(data) +
      (hidden ? '<p class="ap-when">' + hidden + (hidden === 1 ? ' pick is' : ' picks are') + ' hidden: not at the sportsbooks you chose.</p>' : '') +
      '<section class="ap-best"><h2>Best picks <span>' + best.length + '</span></h2>' + scoreHtml(data.record) +
      (best.length ? list(cut) + (best.length > FIRST ? '<button type="button" class="ap-more" data-ap="all">' + (S.all ? 'Show the first ' + FIRST : 'Show all ' + best.length) + '</button>' : '')
        : '<p class="ap-none"><b>' + (old ? 'These prices are too old to call anything a best pick.' : elsewhere ? 'No best pick at your sportsbooks right now.' : 'Nothing meets our bar right now.') + '</b> ' + (old ? 'The next read brings them back.' : elsewhere ? '' : 'We would rather show none than a weak one. Prices are read again every hour on game days.') + '</p>') +
      (elsewhere > 0 ? '<p class="ap-when">' + elsewhere + ' best pick' + (elsewhere === 1 ? ' is' : 's are') + ' at sportsbooks you did not choose.</p>' : '') + '</section>' +
      (rest.length ? '<details class="ap-rest"' + (S.rest ? ' open' : '') + '><summary>' + rest.length + ' other pick' + (rest.length === 1 ? '' : 's') + ' we do not recommend</summary><p class="ap-when">The closest lines and each game\u2019s best price. None meets our bar, and most lose on average at these prices.</p><div class="ap-cols">' +
        (players.length ? '<section><h2>Player picks <span>' + players.length + '</span>' + (players.length > 3 && money.length ? '<button type="button" class="sp-link ap-jump" data-ap="jump">Moneylines \u2193</button>' : '') + '</h2>' + list(players) + '</section>' : '') +
        (money.length ? '<section><h2 id="ap-money" tabindex="-1">Moneylines <span>' + money.length + '</span></h2>' + list(money) + '</section>' : '') + '</div></details>' : '') +
      '<div class="ap-notes"><p><b>No list has a proven edge yet.</b> Research and paper picks only. Tap a line to see why it is here.</p>' +
      '<p>A <b>best pick</b> has to pass all of this: the price pays 2% or more going by the middle of the other prices; at least 3 other places price the same bet, and even the lowest of them says it pays; it wins 40% of the time or more; the price was in our newest read; and the player is not on the injury report.' + (unread.length ? ' We have no injury report for ' + unread.map(([, n]) => n).join(' or ') + ' right now, so no player there can be one.' : '') + '</p>' +
      '<p><b>This bar is not proven.</b> We found it on player lines from December 3 to 19, 2026: 286 bets at closing prices, +12\u00a2 per $1 bet (likely between +1\u00a2 and +24\u00a2). On December 20 to 26, days it had never seen, 187 bets came to \u22124\u00a2 per $1 bet (likely between \u221217\u00a2 and +9\u00a2). So the 12\u00a2 did not hold up, and it is too early to say whether best picks make or lose money. Almost all of these bets were NBA; there were too few NFL lines and moneylines to check.</p>' +
      '<p><b>Chance</b> is the middle of the other sportsbooks\u2019 prices with their cut taken out. <b>Needs</b> is how often the bet has to win at the price shown to break even, fees included. PrizePicks needs two or more picks in an entry, and each has to win 57.7% of the time.</p>' +
      (none.length ? '<p>No picks right now: ' + none.map(([, n]) => n).join(', ') + '.</p>' : '') + '</div>';
  }
  function paint(focus) {
    const el = root();
    if (!el) return;
    shown.clear();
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
      const b = e.target.closest('button'), li = e.target.closest('[data-ap-row]');
      if (li && (b ? b.getAttribute('data-ap') === 'why' : !e.target.closest('a, .ap-why') && !String(host.getSelection?.() || ''))) { toggleWhy(li); return; }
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
      if (e.target.matches('.ap-rest')) S.rest = e.target.open;
    }, true);
    doc.addEventListener('visibilitychange', () => { if (!doc.hidden && doc.body.dataset.activeTab === PAGE && owner()) fresh(); });
  }
  // A saved answer stays on screen while a newer one is read.
  function fresh() { paint(); if (!S.data || Date.now() - S.at > STALE_MS) read(); }
  function load(force) { bind(); if (!owner()) { paint(); return; } if (force) S.at = 0; fresh(); }
  return { PAGE, load, html, state: S, saveBooks };
}
