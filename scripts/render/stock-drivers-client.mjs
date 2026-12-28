// What is driving each stock: Owner only (2026-12-28).
//   - the card above the price chart on the stock page and the year of drivers
//     at the top of its Overview (drvMountStock), and
//   - the Owner page ?tab=stock-drivers: every stock by the driver in charge,
//     one stock in full, and the list of drivers that just changed.
// Reads the Owner-only stock-drivers.json (lib/stock-drivers.mjs); the browser
// does no arithmetic beyond drawing. It explains a price; it is not a signal.
//
// Pasted into the app.js IIFE after renderValuationLabJs(), so it reuses $,
// escapeHtml, dataUrl, quantFetchJson, STOCK_PAGE and HAS_OWNER_ACCESS.

export function renderStockDriversJs() {
  return `
  // ---- What is driving each stock (Owner) ------------------------------------
  var DRV_NAMES = ['Market', 'Sector', 'Fundamentals', 'Re-priced', 'Mixed'];
  var DRV_NOTES = ['Moving with the whole market.', 'Following its group.', 'Results days and changed estimates.', 'A story, a deal, money flows or the chart. No new numbers.', 'No part is clearly ahead.'];
  var drvState = { data: null, error: null, pending: null, sym: null };
  var drvWatch = null;

  function drvFin(v){ return typeof v === 'number' && isFinite(v); }
  function drvPct(v){ if (!drvFin(v)) return '—'; var a = Math.abs(Math.round(v)); return (a === 0 ? '' : v < 0 ? '−' : '+') + a + '%'; }
  function drvDate(s, year){ if (!s) return ''; try { return new Date(s + 'T12:00:00').toLocaleDateString('en-US', year === false ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }); } catch (_) { return s; } }
  function drvMoney(p){ return drvFin(p) ? '$' + p.toFixed(Math.abs(p) < 1000 ? 2 : 0) : '—'; }
  function drvDates(x){ return x.line.dates || drvState.data.dates; }
  function drvSegName(seg){ return seg.deal ? 'Deal' : DRV_NAMES[seg.d]; }
  function drvNarrow(){ try { return !!window.matchMedia && window.matchMedia('(max-width: 640px)').matches; } catch (_) { return false; } }
  function drvHref(sym){ return '?tab=stock-drivers' + (sym ? '&symbol=' + encodeURIComponent(sym) : ''); }

  function drvFetch(force){
    if (!HAS_OWNER_ACCESS) return Promise.resolve(null);
    if (!force && drvState.data) return Promise.resolve(drvState.data);
    if (drvState.pending) return drvState.pending;
    drvState.error = null;
    drvState.pending = quantFetchJson(dataUrl('stock-drivers.json')).then(function(d){
      drvState.pending = null;
      drvState.data = d && d.stocks ? d : null;
      if (!drvState.data) drvState.error = d && d.off ? 'off' : 'empty';
      return drvState.data;
    }, function(err){
      drvState.pending = null; drvState.error = err && err.status === 404 ? 'none' : 'failed'; return null;
    });
    return drvState.pending;
  }
  function drvWhyNone(){
    return drvState.error === 'off' ? 'Switched off in Owner Settings, under Research (What drives each stock).'
      : drvState.error === 'none' || drvState.error === 'empty' ? 'Not written yet. The next full build writes it.'
      : 'The driver file did not load. Try again in a minute.';
  }

  // ---- The card --------------------------------------------------------------
  function drvEvidence(x){
    var yes = [], no = [], maybe = [], k = x.held, up = x.gap >= 0;
    var estGap = drvFin(x.est) && drvFin(x.typicalEst) ? x.est - x.typicalEst : null;
    if (x.deal) yes.push(escapeHtml(x.deal.by) + ' has agreed to buy it (signed ' + escapeHtml(drvDate(x.deal.since)) + '). ' + escapeHtml(x.deal.text) + '. The bars show how the price got here; since the signing, the offer sets it.');
    else if (k < 4 && x.plain === k) yes.push(escapeHtml(DRV_NAMES[k]) + ' is ' + x.share + '% of all four parts together. The next biggest is ' + x.second + '%.');
    if (x.pending) no.push(x.pending.d === 4
      ? 'No part has been clearly ahead for ' + x.pending.run + ' of the 10 sessions it takes to change the label.'
      : escapeHtml(DRV_NAMES[x.pending.d]) + ' has been ahead for ' + x.pending.run + ' of the 10 sessions it takes to change the label.');
    if (k === 4 && !x.pending) no.push('The biggest part is ' + x.share + '% of all four, and the next is ' + x.second + '%.');
    if (estGap !== null && !x.deal){
      var t = 'Analysts’ estimates for the company are ' + Math.abs(Math.round(x.est)) + '% ' + (x.est < 0 ? 'below' : 'above') + ' their own 200-day average. The typical covered stock’s are ' + Math.abs(Math.round(x.typicalEst)) + '% ' + (x.typicalEst < 0 ? 'below' : 'above') + '.';
      var same = Math.abs(estGap) >= 3 && (estGap > 0) === up;
      if (k === 2) (same ? yes : no).push(t);
      else if (k === 3) (same ? no : yes).push(t);
    }
    if (k === 3 && !x.deal){
      if (x.big && x.big.length) yes.push('Its biggest days on its own: ' + x.big.map(function(b){ return escapeHtml(drvDate(b.d, false)) + ' (' + (b.pct < 0 ? '−' : '+') + Math.abs(b.pct).toFixed(1) + '%)'; }).join(', ') + '. Results days are not counted here.');
      (x.stories || []).forEach(function(s){ maybe.push('<b>' + escapeHtml(s.label) + '</b>, open since ' + escapeHtml(drvDate(s.since, false)) + '. ' + s.share + '% of the re-pricing came after that.' + (s.title ? ' One headline: “' + escapeHtml(s.title) + '”' : '')); });
      maybe.push(maybe.length ? 'These saved stories point the same way. That is timing, not proof: check them against the days above.' : 'No saved news story points the same way. Stories go back about 45 days.');
    }
    return { yes: yes, no: no, maybe: maybe };
  }
  function drvEnds(x){
    var next = x.next && x.held > 1 ? ' Next results: ' + escapeHtml(drvDate(x.next)) + '.' : '';
    if (x.deal) return 'The deal closes, changes or breaks.' + next;
    var t = ['The market turns.',
      'Its group turns, or its own results pull it away from the group.',
      'The next results report, or a change in analysts’ estimates.',
      'A results report puts numbers behind the move, or the reason for it settles.',
      'One part pulls 10 points ahead and stays there for 10 sessions.'][x.held] + next;
    var s = (drvState.data.stillLed || [])[x.held];
    return t + (s ? ' <span class="drv-dim">In our test ' + (x.held === 4 ? 'a stock with no clear driver still had none' : 'the same driver still led') + ' a quarter later ' + s[0] + '% of the time, against ' + s[1] + '% for a stock picked at random.</span>' : '');
  }
  function drvHeadline(sym, x){
    var t = { Market: 'the market leads', Sector: 'its sector leads', Fundamentals: 'fundamentals lead', 'Re-priced': 're-priced with no new numbers', Deal: 'the deal leads', Mixed: 'no single driver leads' }[x.label] || x.label;
    var p = x.pending;
    return escapeHtml(sym + ': ' + t + (!p ? '' : p.d === 4 ? ', but ' + (x.label === 'Fundamentals' ? 'their' : 'its') + ' lead is fading' : ', but ' + ['the market is', 'its sector is', 'fundamentals are', 'its own re-pricing is'][p.d] + ' pulling ahead'));
  }
  function drvCardHtml(sym, x, h, fold){
    var W = x.whole, total = Math.round(x.gap), m = Math.max.apply(null, W.map(Math.abs).concat([Math.abs(total), 1]));
    var small = Math.abs(x.gap) < 1.5;
    var bars = W.map(function(v, i){
      var name = DRV_NAMES[i];
      return '<div class="drv-bar"><span class="drv-dot drv-c' + i + '">' + name + '</span><span class="drv-track" aria-hidden="true"><i class="drv-f' + i + ' ' + (v < 0 ? 'is-neg' : 'is-pos') + '" style="width:' + (Math.abs(v) / m * 49).toFixed(1) + '%"></i></span><b>' + drvPct(v) + '</b></div>';
    }).join('');
    var ev = drvEvidence(x), segs = x.line.segs, prev = segs.length > 1 ? segs[segs.length - 2] : null;
    var li = function(t, a){ return a.length ? '<h' + (h + 1) + ' class="drv-h">' + t + '</h' + (h + 1) + '><ul class="drv-ul">' + a.map(function(s){ return '<li>' + s + '</li>'; }).join('') + '</ul>' : ''; };
    var mv = x.moves || [], own = (mv[2] || 0) + (mv[3] || 0);
    var top = [['most with the market', mv[0] || 0], ['most with its group', mv[1] || 0], ['mostly on its own', own]].sort(function(a, b){ return b[1] - a[1]; })[0];
    var peers = x.group ? (x.group.fund ? 'the ' + x.group.fund + ' fund' : x.group.peers.join(', ')) : null;
    return '<div class="drv-card"><div>' +
      '<h' + h + ' class="drv-title">' + drvHeadline(sym, x) + '</h' + h + '>' +
      '<p class="drv-sub">' + drvMoney(x.price) + ' is ' + (small ? 'about level with' : Math.abs(total) + '% ' + (x.gap < 0 ? 'below' : 'above')) + ' its 200-day average of ' + drvMoney(x.avg) + (x.times ? ', ' + x.times.toFixed(1) + ' times its usual distance' : '') + '. This is what put it there:</p>' +
      bars + '<div class="drv-bar drv-total"><span>Total</span><span></span><b>' + drvPct(total) + '</b></div>' +
      '<h' + (h + 1) + ' class="drv-h">What would end it</h' + (h + 1) + '><p class="drv-p">' + drvEnds(x) + '</p>' +
      '</div><details class="drv-why"' + (fold && drvNarrow() ? '' : ' open') + '><summary>Since when, how sure, and why</summary>' +
      '<dl class="drv-dl"><dt>Confidence</dt><dd>' + escapeHtml(x.confidence) + (x.decide ? '<small>Leaving ' + (x.decide.length > 1 ? 'any one of ' : '') + escapeHtml(x.decide.join(', ')) + ' out of its group would change today’s answer.</small>' : '') + '</dd>' +
      '<dt>' + (x.held === 4 && !x.deal ? 'Mixed since' : 'Led since') + '</dt><dd>' + (x.since ? escapeHtml(drvDate(x.since)) : 'Before ' + escapeHtml(drvDate(drvDates(x)[0]))) + '</dd>' +
      (prev ? '<dt>Before that</dt><dd>' + escapeHtml(drvSegName(prev)) + '</dd>' : '') +
      '<dt>Day to day</dt><dd>Moves ' + top[0] + ' (' + top[1] + '% of its swings)</dd>' +
      (peers ? '<dt>Its group</dt><dd>' + escapeHtml(x.group.label) + (x.group.fund ? '' : '<small>' + escapeHtml(peers) + '</small>') + '</dd>' : '') +
      (x.iv && drvFin(x.iv.x) ? '<dt>Options</dt><dd>Volatility at ' + x.iv.x.toFixed(2) + ' times its own usual<small>' + (drvFin(drvState.data.ivTypical) ? 'Typical stock ' + drvState.data.ivTypical.toFixed(2) + '. ' : '') + 'Not used to pick the driver: high volatility did not mark a narrative in our test.</small></dd>' : '') +
      '</dl>' + li('Points to it', ev.yes) + li('Points away from it', ev.no) + li('What might be behind it', ev.maybe) + '</details></div>';
  }

  // ---- The timeline ------------------------------------------------------------
  function drvLineHtml(sym, x, h){
    var D = drvDates(x), S = x.line.segs;
    var rows = S.map(function(s, i){ return '<tr><td>' + escapeHtml(drvSegName(s)) + '</td><td>' + (s.early ? 'Before ' + escapeHtml(drvDate(D[0])) : escapeHtml(drvDate(D[s.i]))) + '</td><td>' + (i === S.length - 1 ? 'Now' : escapeHtml(drvDate(D[S[i + 1].i]))) + '</td></tr>'; }).join('');
    return '<div class="drv-line" data-drv-line="' + escapeHtml(sym) + '"><h' + h + ' class="drv-h">One year, and who led</h' + h + '>' +
      '<div class="drv-key">' + DRV_NAMES.map(function(n, i){ return '<span class="drv-dot drv-c' + i + '">' + n + '</span>'; }).join('') + '</div>' +
      '<svg class="drv-svg" role="img" tabindex="0" aria-label="' + escapeHtml(sym) + ' price over one year against its 200-day average, with a strip for the driver that led. The table below lists each change."></svg>' +
      '<p class="drv-tip" aria-live="off"></p>' +
      '<details class="stp-more"><summary>Every change of driver</summary><table class="stp-table drv-table" data-nosort><thead><tr><th scope="col">Driver</th><th scope="col">From</th><th scope="col">To</th></tr></thead><tbody>' + rows + '</tbody></table></details></div>';
  }
  function drvDraw(box){
    var x = drvState.data && drvState.data.stocks[box.getAttribute('data-drv-line')], svg = box.querySelector('svg'), tip = box.querySelector('.drv-tip');
    if (!x || !svg) return;
    var W = Math.round(svg.clientWidth); if (!W) return;
    if (box.drvW === W) return; box.drvW = W;
    var D = drvDates(x), P = x.line.p, n = P.length - 1, S = x.line.segs, l = 6, r = W - 58, y0 = 12, y1 = 226;
    var A = []; x.line.ai.forEach(function(k, j){ A[k] = x.line.a[j]; });
    for (var i = 0, a = 0; i <= n; i++) if (A[i] == null){ while (a < x.line.ai.length - 2 && x.line.ai[a + 1] < i) a++; var k0 = x.line.ai[a], k1 = x.line.ai[a + 1]; A[i] = x.line.a[a] + (x.line.a[a + 1] - x.line.a[a]) * (i - k0) / (k1 - k0); }
    var lo = Math.min.apply(null, P.concat(x.line.a)), hi = Math.max.apply(null, P.concat(x.line.a)); if (hi === lo) hi = lo + 1;
    function X(i){ return l + (r - l) * i / n; }
    function Y(p){ return y1 - (p - lo) / (hi - lo) * (y1 - y0); }
    function path(a){ return a.map(function(p, i){ return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p).toFixed(1); }).join(''); }
    var o = '<path class="drv-avg" d="' + path(A) + '"/><path class="drv-price" d="' + path(P) + '"/>';
    var ya = Y(P[n]), yb = Y(A[n]);
    if (Math.abs(ya - yb) < 17){ var q = (ya + yb) / 2, up = ya < yb; ya = q + (up ? -9 : 9); yb = q + (up ? 9 : -9); }
    o += '<text class="drv-t1" x="' + (r + 6) + '" y="' + (ya + 5).toFixed(1) + '">' + '$' + (P[n] < 10 ? P[n].toFixed(2) : Math.round(P[n])) + '</text><text x="' + (r + 6) + '" y="' + (yb + 5).toFixed(1) + '">Avg</text>';
    S.forEach(function(s, i){
      var e = S[i + 1] ? S[i + 1].i : n, x0 = X(s.i), w = Math.max(X(e) - x0 - (S[i + 1] ? 2 : 0), 1), nm = drvSegName(s);
      o += '<rect class="drv-f' + s.d + '" x="' + x0.toFixed(1) + '" y="240" width="' + w.toFixed(1) + '" height="20" rx="3"/>';
      if (w > nm.length * 7.6 + 8) o += '<text class="drv-t1" x="' + (x0 + w / 2).toFixed(1) + '" y="279" text-anchor="middle">' + nm + '</text>';
    });
    (W < 560 ? [0, 0.5] : [0, 0.25, 0.5, 0.75]).forEach(function(f){ var i = Math.round(n * f); o += '<text x="' + X(i).toFixed(1) + '" y="301">' + escapeHtml(drvDate(D[i], false)) + '</text>'; });
    o += '<text x="' + r + '" y="301" text-anchor="end">' + escapeHtml(drvDate(D[n], false)) + '</text><line class="drv-cross" y1="' + y0 + '" y2="260" visibility="hidden"/>';
    svg.innerHTML = o;
    var at = n, cross = svg.querySelector('.drv-cross');
    function show(i, on){
      at = i; var s = S[0]; S.forEach(function(z){ if (z.i <= i) s = z; });
      tip.textContent = drvDate(D[i]) + ': ' + drvMoney(P[i]) + ', average ' + drvMoney(A[i]) + '. Driver: ' + drvSegName(s) + (s.early ? ', since before this chart starts' : ', since ' + drvDate(D[s.i], false));
      cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', on ? 'visible' : 'hidden');
    }
    svg.onpointermove = function(e){ show(Math.max(0, Math.min(n, Math.round((e.clientX - svg.getBoundingClientRect().left - l) / (r - l) * n))), true); };
    svg.onpointerleave = function(){ show(n, false); };
    svg.onkeydown = function(e){ var d = { ArrowLeft: -1, ArrowRight: 1, PageUp: -21, PageDown: 21, Home: -n, End: n }[e.key]; if (!d) return; e.preventDefault(); show(Math.max(0, Math.min(n, at + d)), true); };
    svg.onblur = function(){ show(n, false); };
    show(n, false);
  }
  function drvDrawAll(host){
    Array.prototype.forEach.call(host.querySelectorAll('[data-drv-line]'), function(b){
      drvDraw(b);
      if (typeof ResizeObserver === 'function'){ if (!drvWatch) drvWatch = new ResizeObserver(function(list){ list.forEach(function(e){ drvDraw(e.target); }); }); drvWatch.observe(b); }
    });
  }

  // ---- The stock page ------------------------------------------------------------
  // Two places: the card above the price chart (stp-driver) and the year of
  // drivers at the top of the Overview (stp-driver-line). sym null = another
  // tab is open, so the card steps aside.
  function drvMountStock(id, sym){
    var host = $(id); if (!host) return;
    if (!sym){ host.hidden = true; return; }
    if (host.innerHTML && host.getAttribute('data-drv-stock') === sym){ host.hidden = false; return; }
    drvFetch().then(function(d){
      host = $(id); if (!host || host.getAttribute('data-drv-stock') !== sym) return;
      var card = id === 'stp-driver', x = d && d.stocks[sym], skip = d && (d.skipped || []).filter(function(s){ return s.s === sym; })[0];
      if (!x && !(card && skip)) return;
      host.innerHTML = '<div class="drv drv-box">' + (!x ? '<h3 class="stp-h3">What is driving it</h3><p class="stp-empty">' + (skip.why === 'new' ? 'Too new: the 200-day average needs about 220 sessions and it has ' + skip.have + '.' : 'Not enough clean price history this build.') + '</p>'
        : card ? drvCardHtml(sym, x, 3, true) + '<p class="stp-src">Owner only. It explains the price; it is not a forecast. Prices to ' + escapeHtml(drvDate(x.asOf)) + '. <a href="' + drvHref(sym) + '">All stocks by driver</a></p>'
        : drvLineHtml(sym, x, 3)) + '</div>';
      host.hidden = card && typeof STOCK_PAGE !== 'undefined' && STOCK_PAGE.tab && STOCK_PAGE.tab() !== 'overview';
      drvDrawAll(host);
    });
  }

  // ---- The Owner page ------------------------------------------------------------
  function drvBoardHtml(){
    var S = drvState.data.stocks;
    return [3, 1, 2, 0, 4].map(function(k){
      var a = Object.keys(S).filter(function(s){ return (S[s].deal ? 3 : S[s].held) === k; }).sort(function(p, q){ return S[q].gap - S[p].gap; });
      return '<div class="drv-row"><div><strong class="drv-dot drv-c' + k + '">' + DRV_NAMES[k] + ', ' + a.length + '</strong><small>' + DRV_NOTES[k] + '</small></div><div class="drv-chips">' +
        (a.length ? a.map(function(s){ return '<button type="button" data-drv-go="' + escapeHtml(s) + '" aria-pressed="' + (s === drvState.sym) + '">' + escapeHtml(s) + ' <span>' + drvPct(S[s].gap) + '</span></button>'; }).join('') : '<span class="drv-dim">None today</span>') + '</div></div>';
    }).join('');
  }
  function drvListsHtml(){
    var S = drvState.data.stocks, K = Object.keys(S);
    var link = function(s){ return '<td><button type="button" class="drv-link" data-drv-go="' + escapeHtml(s) + '">' + escapeHtml(s) + '</button></td>'; };
    var last = function(x){ return x.line.segs[x.line.segs.length - 1]; };
    var ago = function(x){ return x.line.p.length - 1 - last(x).i; };
    var changed = K.filter(function(s){ return S[s].line.segs.length > 1 && ago(S[s]) <= 21; }).sort(function(a, b){ return ago(S[a]) - ago(S[b]) || (a < b ? -1 : 1); });
    var way = K.filter(function(s){ return S[s].pending; }).sort(function(a, b){ return S[b].pending.run - S[a].pending.run || (a < b ? -1 : 1); });
    var table = function(heads, rows, none){ return rows.length ? '<div class="stp-table-wrap"><table class="stp-table drv-table" data-nosort><thead><tr>' + heads.map(function(t){ return '<th scope="col">' + t + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>' : '<p class="drv-dim">' + none + '</p>'; };
    return '<div class="drv-two"><div><h4 class="drv-h">Changed in the last 21 sessions, ' + changed.length + '</h4>' +
      table(['Stock', 'From', 'To', 'Since'], changed.map(function(s){ var x = S[s], g = x.line.segs, p = g[g.length - 2]; return '<tr>' + link(s) + '<td>' + escapeHtml(drvSegName(p)) + '</td><td>' + escapeHtml(x.label) + '</td><td>' + escapeHtml(drvDate(x.since, false)) + '</td></tr>'; }), 'No driver changed.') +
      '</div><div><h4 class="drv-h">Change under way, not confirmed, ' + way.length + '</h4>' +
      table(['Stock', 'From', 'To', 'Days'], way.map(function(s){ var x = S[s]; return '<tr>' + link(s) + '<td>' + escapeHtml(x.label) + '</td><td>' + DRV_NAMES[x.pending.d] + '</td><td>' + x.pending.run + '/10</td></tr>'; }), 'None today.') + '</div></div>';
  }
  function drvUrlSym(){ try { var u = new URL(location.href); return u.searchParams.get('tab') === 'stock-drivers' ? String(u.searchParams.get('symbol') || '').toUpperCase() : ''; } catch (_) { return ''; } }
  function drvPick(sym){
    drvState.sym = sym;
    try { var u = new URL(location.href); if (u.searchParams.get('tab') === 'stock-drivers' && u.searchParams.get('symbol') !== sym){ u.searchParams.set('symbol', sym); history.replaceState(history.state, '', u.pathname + u.search + u.hash); } } catch (_) {}
  }
  function drvRenderStock(){
    var host = $('drv-one'), d = drvState.data; if (!host || !d) return;
    var sym = drvState.sym, x = d.stocks[sym]; if (!x) return;
    host.innerHTML = '<div class="drv-pick"><label for="drv-sel">Stock</label><select id="drv-sel">' + Object.keys(d.stocks).sort().map(function(s){ return '<option value="' + escapeHtml(s) + '"' + (s === sym ? ' selected' : '') + '>' + escapeHtml(s) + (d.stocks[s].name && d.stocks[s].name !== s ? ' · ' + escapeHtml(d.stocks[s].name) : '') + '</option>'; }).join('') + '</select><a href="' + STOCK_PAGE.href(sym) + '">Open its stock page</a></div>' + drvCardHtml(sym, x, 3) + drvLineHtml(sym, x, 4);
    drvDrawAll(host);
    Array.prototype.forEach.call(document.querySelectorAll('#stock-drivers-root .drv-chips [data-drv-go]'), function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-drv-go') === sym)); });
  }
  function renderStockDrivers(){
    var root = $('stock-drivers-root'), d = drvState.data; if (!root) return;
    if (!d){ root.innerHTML = drvState.error ? '<p class="hint">' + escapeHtml(drvWhyNone()) + '</p>' : ''; return; }
    drvState.shown = d;
    var S = d.stocks, want = drvUrlSym();
    if (S[want]) drvState.sym = want;
    if (!S[drvState.sym]) drvState.sym = S.NVDA ? 'NVDA' : Object.keys(S).sort()[0];
    var skip = (d.skipped || []).map(function(s){ return escapeHtml(s.s) + (s.why === 'new' ? ' (' + s.have + ' sessions)' : ''); }).join(', ');
    var log = d.log || {};
    root.innerHTML = '<div class="drv">' +
      '<section class="drv-sec"><h3 class="drv-h2">Every stock by the driver in charge</h3><p class="drv-p">The number is the distance from the 200-day average. Pick a stock to open it below.</p>' + drvBoardHtml() + (skip ? '<p class="drv-dim">Not enough history yet: ' + skip + '.</p>' : '') + '</section>' +
      '<section class="drv-sec" id="drv-one" tabindex="-1" aria-label="The stock you picked"></section>' +
      '<section class="drv-sec"><h3 class="drv-h2">Handoffs</h3><p class="drv-p">A new driver must lead 10 sessions in a row before the label changes, and the change is then dated from the first of them. In our test a handoff said nothing about which way the stock went next, how far, or how much it swung.</p>' + drvListsHtml() + '</section>' +
      '<section class="drv-sec"><details class="stp-more"><summary>How it is worked out</summary><ul class="drv-ul">' +
      '<li>Each day’s move is split into the market (SPY), the stock’s group (the middle move of a few close peers) and its own move, using how the stock moved with them over the year before.</li>' +
      '<li>Adding those up over 200 sessions gives the distance from the 200-day average, with nothing left over.</li>' +
      '<li>Fundamentals is the stock’s own move on results days (the reaction and the session after), plus what changes in analysts’ estimates can explain in the same direction.</li>' +
      '<li>Re-priced is the rest: the stock moved by itself with no new numbers. That can be a narrative, money flows or the chart. The page does not name which: it lists the biggest days and the saved stories that point the same way.</li>' +
      '<li>The driver is the part that is at least 40% of all four and 10 points ahead of the next.</li>' +
      '<li>Confidence says how clear the lead is: Low when the part is under half of all four, a change is under way, or one name in the group decides the answer. It is not a tested chance.</li>' +
      '<li>' + (log.unreadable ? 'The saved record of labels could not be read at this build, so nothing was added to it. It needs a repair.' : 'The labels are saved each session so they can be judged later: ' + (log.sessions || 0) + ' session' + (log.sessions === 1 ? '' : 's') + ' so far' + (log.start ? ', since ' + escapeHtml(drvDate(log.start)) : '') + (drvFin(log.perYear) ? ', ' + log.perYear + ' changes a year per stock (4 to 5 expected)' : '') + '.') + '</li>' +
      '<li>' + escapeHtml(d.sources || '') + '</li></ul></details></section></div>';
    drvRenderStock();
  }
  function loadStockDrivers(force){
    var status = $('stock-drivers-status');
    if (status && !drvState.data) status.textContent = 'Loading…';
    if (drvState.data) renderStockDrivers();
    drvFetch(force).then(function(d){
      if (status) status.textContent = d ? Object.keys(d.stocks).length + ' stocks · prices to ' + drvDate(d.asOf) : drvWhyNone();
      if (!drvState.data || !$('drv-one') || drvState.shown !== drvState.data) renderStockDrivers();
    });
  }
  document.addEventListener('change', function(ev){ if (ev.target && ev.target.id === 'drv-sel'){ drvPick(ev.target.value); drvRenderStock(); var s = $('drv-sel'); if (s) s.focus(); } });
  document.addEventListener('click', function(ev){
    var b = ev.target && ev.target.closest && ev.target.closest('#stock-drivers-root [data-drv-go]'); if (!b) return;
    drvPick(b.getAttribute('data-drv-go')); drvRenderStock();
    var one = $('drv-one'); if (one){ one.focus({ preventScroll: true }); one.scrollIntoView({ block: 'start' }); }
  });
`;
}
