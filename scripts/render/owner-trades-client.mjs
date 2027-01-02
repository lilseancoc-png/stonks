// "My trades" Owner page (Owner · Trades → My trades). The trades the Owner
// places by hand in the Webull app, read from /api/auth/owner-trades
// (lib/owner-trades.mjs, docs/owner-trades.md). Kept apart from the engines:
// nothing on this page feeds an engine, Top Picks or track record number,
// and no engine page shows these trades. Build 2 (2026-11-30): notes per
// trade (saved to the Owner's own notes file), journal links, live marks
// (/api/quotes, /api/contract), the engines beside you (read only), your
// record split, and your own book (?book=1), measured apart from the engines'.
// Serialized into app.js with toString(): ES5 only, self-contained.

export function ownerTradesSection() {
  return `<section class="card" id="owner-trades-section">
    <header class="card-header"><h2 class="card-title">My trades</h2></header>
    <p class="hint">Owner only. Trades you place by hand in the Webull app, found by their order ID each time the Webull mirror runs (several times every trading day). They are your own record: they never count toward any engine, Top Picks or track record number, and the engines never open an option contract you hold. Shares of the same stock can sit beside an engine's shares, and each side is counted on its own.</p>
    <div id="owner-trades-root" aria-live="polite"></div>
  </section>`;
}

export function ownerTradesClient(window, document, ctx) {
  var data = null, error = '', loading = false, generation = 0, showAll = false;
  var picked = '', saving = false, saveMsg = '', marks = {}, marksAt = 0, marksBusy = false, marksFor = '', marksFail = false;
  var book = null, bookErr = '', bookBusy = false, bookOpen = false;
  var PLACED = ['MiniMe', 'LilSean'];
  try { var want = new URLSearchParams(window.location.search).get('trade'); if (want && /^p[0-9a-f]{16}$/.test(want)) picked = want; } catch (e) {}
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function when(v){
    var n = Date.parse(v); if (!isFinite(n)) return '—';
    try { return new Date(n).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'; }
    catch (e) { return new Date(n).toLocaleString(); }
  }
  function day(v){
    var n = Date.parse(v); if (!isFinite(n)) return '—';
    try { return new Date(n).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' }); }
    catch (e) { return new Date(n).toLocaleDateString(); }
  }
  function usd(v, signed){
    if (v == null || !isFinite(Number(v))) return '—';
    var n = Number(v), s = '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 });
    if (n < 0) return '−' + s;
    return (signed && n > 0 ? '+' : '') + s;
  }
  function px(v){ var n = Number(v); return isFinite(n) ? '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'; }
  function pct(v, signed){ if (v == null || !isFinite(Number(v))) return '—'; var n = Number(v); return (n < 0 ? '−' : (signed && n > 0 ? '+' : '')) + Math.abs(n).toFixed(1) + '%'; }
  function tone(v){ return v == null ? '' : (Number(v) > 0 ? ' ot-pos' : (Number(v) < 0 ? ' ot-neg' : '')); }
  function held(d){ if (d == null || !isFinite(Number(d))) return '—'; var n = Number(d); return n < 1 ? '<1 day' : (Math.round(n * 10) / 10) + (n === 1 ? ' day' : ' days'); }
  function labelTag(t){
    return t && t.label === 'top-picks-match' ? ' <span class="os-tag" title="Matches a Top Pick opened in the last 3 days, so it was most likely placed by your agent from get_trade_instructions. Kept out of your stats.">Top Picks, placed by agent</span>' : '';
  }
  function isOpt(t){ return String(t && t.instrument || '').toUpperCase() === 'OPTION'; }
  function dirText(t){ return isOpt(t) ? (t.direction === 'short' ? 'Sold' : 'Bought') : (t.direction === 'short' ? 'Short' : 'Long'); }
  function betText(b){ return b > 0 ? 'bets up' : (b < 0 ? 'bets down' : 'no clear direction'); }
  var VIEW_WORDS = { 'with': 'with Mingstreet', against: 'against Mingstreet', mixed: 'Mingstreet mixed', none: 'nothing open on it', neutral: 'no direction' };
  // The stamp is taken when a mirror run first sees the order: "at entry"
  // only when that run came within two hours of the fill.
  function stampLate(t){ var a = Date.parse(t.stamp && t.stamp.atIso), b = Date.parse(t.openedIso); return isFinite(a) && isFinite(b) && a - b > 2 * 3600000; }
  function stampWhen(t){ return stampLate(t) ? 'When the mirror first saw it (' + when(t.stamp.atIso) + ')' : 'When you placed it'; }
  function stampChip(t){
    var st = t.stamp; if (!st) return '';
    var who = [];
    if (st.topPicks && st.topPicks.length) who.push(st.topPicks.length + (st.topPicks.length === 1 ? ' Top Pick' : ' Top Picks'));
    if (st.engines && st.engines.length) who.push(st.engines.map(function(e){ return (e.name || e.engine) + (e.bias > 0 ? ' (up)' : ' (down)'); }).join(', '));
    var tip = stampWhen(t) + ': ' + (who.length ? who.join('; ') : 'no Top Pick or engine trade open on this stock') + '. Your order ' + betText(st.bias) + '.';
    return ' <span class="ot-chip ot-v-' + esc(st.view) + '" title="' + esc(tip) + '">' + esc(VIEW_WORDS[st.view] || st.view) + '</span>';
  }
  function statsHtml(s){
    if (!s || !s.closed) return '<p class="os-muted">No closed trades yet. Your stats start with your first round trip (opened and closed back to flat).</p>';
    var tiles = [
      ['Closed trades', String(s.closed), s.wins + ' won · ' + s.losses + ' lost'],
      ['Win rate', pct(s.winRatePct), s.winRateRangePct ? 'likely ' + Math.round(s.winRateRangePct[0]) + '–' + Math.round(s.winRateRangePct[1]) + '%' : ''],
      ['Total P&L', usd(s.totalUsd, true), 'after fees'],
      ['Avg win / loss', usd(s.avgWinUsd, true) + ' / ' + usd(s.avgLossUsd, true), s.profitFactor != null ? 'profit factor ' + s.profitFactor : ''],
      ['Median hold', held(s.medianHeldDays), ''],
      ['Avg size', usd(s.avgCostUsd), 'cost at entry']
    ];
    return '<div class="ot-stats">' + tiles.map(function(t, i){
      return '<div class="ot-stat"><div class="ot-stat-k">' + esc(t[0]) + '</div><div class="ot-stat-v' + (i === 2 ? tone(s.totalUsd) : '') + '">' + esc(t[1]) + '</div>' + (t[2] ? '<div class="ot-stat-s">' + esc(t[2]) + '</div>' : '') + '</div>';
    }).join('') + '</div>' + (s.enoughToJudge ? '' : '<p class="os-muted">Fewer than 30 closed trades, so the win rate is a rough read. The range shows how far it could be off.</p>');
  }
  // Live value of one unit of an open trade: the stock's price, or the
  // legs' mids netted (bought legs +, sold legs -).
  function unitMark(t){
    if (!isOpt(t)) { var q = marks['S|' + t.symbol]; return q == null ? null : q; }
    var legs = Array.isArray(t.legs) ? t.legs : [], v = 0;
    for (var i = 0; i < legs.length; i++) {
      var m = marks[legKey(t.symbol, legs[i])]; if (m == null) return null;
      v += (legs[i].side === 'SELL' ? -1 : 1) * m;
    }
    return legs.length ? v : null;
  }
  function openPnl(t){
    var u = unitMark(t); if (u == null || !isFinite(Number(t.units)) || !isFinite(Number(t.cashUsd))) return null;
    return Number(t.units) * u * (isOpt(t) ? 100 : 1) + Number(t.cashUsd);
  }
  function legKey(sym, l){ return 'O|' + sym + '|' + l.expiry + '|' + String(l.type).toLowerCase() + '|' + l.strike; }
  function detailBtn(t){ return '<button type="button" class="ot-link" data-ot-pick="' + esc(t.id) + '" aria-expanded="' + (picked === t.id ? 'true' : 'false') + '">' + (picked === t.id ? 'Close' : 'Notes') + '</button>'; }
  function openHtml(list){
    if (!list.length) return '<p class="os-muted">Nothing open from your hand trades.</p>';
    var html = '<div class="ot-wrap"><table class="ot-table"><thead><tr><th>Trade</th><th>Side</th><th class="num">Qty</th><th class="num">Avg price</th><th class="num">Cost</th><th class="num">Live mark</th><th class="num">Open P&amp;L</th><th>Opened</th><th></th></tr></thead><tbody>' +
      list.map(function(t){
        var u = unitMark(t), pl = openPnl(t);
        return '<tr' + (picked === t.id ? ' class="is-picked"' : '') + '><td>' + esc(t.what) + labelTag(t) + stampChip(t) + (t.expired ? ' <span class="ot-chip ot-v-against" title="Its expiry date has passed. It drops off once Webull settles it and the mirror reads it.">expired</span>' : '') + '</td><td>' + esc(dirText(t)) + '</td><td class="num">' + esc(t.qty) + '</td><td class="num">' + usd(t.avgPrice) + '</td><td class="num">' + usd(t.costUsd) +
          '</td><td class="num">' + (u == null ? '—' : px(Math.abs(u))) + '</td><td class="num' + tone(pl) + '">' + usd(pl, true) + '</td><td>' + esc(when(t.openedIso)) + '</td><td>' + detailBtn(t) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    var hit = pickedIn(list);
    if (hit) html += detailHtml(hit, true);
    var miss = list.filter(function(t){ return unitMark(t) == null; }).length;
    html += '<p class="os-muted">Avg price and cost are your own fills. Live mark is ' + (marksAt ? 'from ' + esc(when(new Date(marksAt).toISOString())) : (marksFail ? 'unavailable right now' : 'loading')) + ' (stocks: last price; options: the mid of each leg)' + (marksAt && miss ? '; ' + miss + ' had no live quote' : '') + (marksFail && marksAt ? '; the last update failed, so these are older' : '') + '. Open P&amp;L is after the fees paid so far. <button type="button" class="ot-link" data-ot-marks' + (marksBusy ? ' disabled' : '') + '>' + (marksBusy ? 'Updating…' : 'Update marks') + '</button></p>';
    return html;
  }
  function pickedIn(list){ for (var i = 0; i < list.length; i++) if (list[i].id === picked) return list[i]; return null; }
  function opt(v, cur, text){ return '<option value="' + esc(v) + '"' + (String(cur) === String(v) ? ' selected' : '') + '>' + esc(text) + '</option>'; }
  function detailHtml(t, isOpen){
    var n = t.notes || {}, i, bits = [];
    bits.push('<div class="ot-detail" id="ot-detail" data-ot-id="' + esc(t.id) + '"><h4 class="ot-dh">' + esc(t.what) + ' · ' + esc(dirText(t)) + ', ' + esc(betText(t.bias)) + '</h4>');
    var st = t.stamp;
    if (st) {
      var w = [];
      if (st.topPicks && st.topPicks.length) w.push(st.topPicks.length + (st.topPicks.length === 1 ? ' Top Pick' : ' Top Picks') + ' (' + st.topPicks.map(function(b){ return b > 0 ? 'up' : 'down'; }).join(', ') + ')');
      if (st.engines && st.engines.length) w.push(st.engines.map(function(e){ return esc(e.name || e.engine) + (e.bias > 0 ? ' up' : ' down'); }).join(', '));
      bits.push('<p class="os-meta">' + esc(stampWhen(t)) + ': ' + (w.length ? w.join('; ') : 'no Top Pick or engine trade was open on ' + esc(t.symbol)) + '. Your trade went <strong>' + esc(VIEW_WORDS[st.view] || st.view) + '</strong>.</p>');
    } else bits.push('<p class="os-meta">What Mingstreet held at entry was not recorded for this trade (it was placed before notes existed).</p>');
    var ss = Array.isArray(t.sameStock) ? t.sameStock : [];
    bits.push('<p class="os-meta">Same stock, same days: ' + (ss.length ? ss.map(function(x){ return esc(x.name) + (x.bias > 0 ? ' (up)' : ' (down)'); }).join(', ') : 'no engine or Top Picks trade at Webull') + '. Read only: your trade never changes theirs.</p>');
    bits.push('<form class="ot-form" data-ot-form>' +
      '<label>Placed by<select name="placedBy">' + PLACED.map(function(p){ return opt(p, t.placedBy || PLACED[0], p); }).join('') + '</select></label>' +
      '<label>Who it was<select name="label">' + opt('owner', t.label, 'Your hand trade') + opt('top-picks-match', t.label, 'Top Pick placed by your agent') + '</select></label>' +
      '<label>Setup<input name="setup" maxlength="40" placeholder="e.g. breakout, earnings" value="' + esc(n.setup || '') + '"></label>' +
      '<label>Conviction<select name="conviction">' + opt('', n.conviction == null ? '' : n.conviction, '—'));
    for (i = 1; i <= 5; i++) bits.push(opt(String(i), n.conviction == null ? '' : n.conviction, i + ' of 5'));
    bits.push('</select></label>' +
      '<label>Stop (stock price)<input name="stop" inputmode="decimal" value="' + esc(n.stop == null ? '' : n.stop) + '"></label>' +
      '<label>Target (stock price)<input name="target" inputmode="decimal" value="' + esc(n.target == null ? '' : n.target) + '"></label>' +
      '<label class="ot-wide">Thesis<textarea name="thesis" rows="3" maxlength="2000" placeholder="Why this trade, and what would prove it wrong">' + esc(n.thesis || '') + '</textarea></label>' +
      '<label class="ot-wide">Note<textarea name="note" rows="2" maxlength="2000" placeholder="Anything else: the exit, what you learned">' + esc(n.note || '') + '</textarea></label>' +
      (data && data.notesUnreadable ? '<p class="ot-wide os-warn">Your saved notes could not be read just now, so saving is off (it would overwrite them). Refresh in a minute.</p>' : '') +
      '<p class="ot-wide ot-actions"><button type="submit" class="book-more"' + (saving || (data && data.notesUnreadable) ? ' disabled' : '') + '>' + (saving ? 'Saving…' : 'Save notes') + '</button> <span class="ot-msg" role="status">' + esc(saveMsg) + '</span></p>' +
      '</form>');
    if (n.updatedIso) bits.push('<p class="os-muted">Last saved ' + esc(when(n.updatedIso)) + (n.updatedBy ? ' by ' + esc(n.updatedBy) : '') + '. Notes stay on this page: no engine, Top Pick or track record reads them.</p>');
    bits.push('<h4 class="ot-dh">Journal</h4>');
    if (t.journal) bits.push('<p class="os-meta">Linked: “' + esc(t.journal.text) + '” · ' + esc(day(t.journal.createdAt)) + (t.journal.by ? ' · ' + esc(t.journal.by) : '') + '</p>');
    else {
      var sg = Array.isArray(t.journalSuggest) ? t.journalSuggest : [];
      if (sg.length) bits.push('<p class="os-meta">Calls you wrote on ' + esc(t.symbol) + ' around the entry:</p><ul class="ot-list">' + sg.map(function(e){ return '<li>“' + esc(e.text) + '” · ' + esc(day(e.createdAt)) + ' <button type="button" class="ot-link" data-ot-link="' + esc(e.id) + '">Link this</button></li>'; }).join('') + '</ul>');
      bits.push('<p><button type="button" class="book-more" data-ot-journal>Write the thesis in your journal</button></p>');
    }
    bits.push('</div>');
    return bits.join('');
  }
  function closedHtml(list){
    if (!list.length) return '<p class="os-muted">No closed trades yet.</p>';
    var rows = list.slice().sort(function(a, b){ return (Date.parse(b.closedIso) || 0) - (Date.parse(a.closedIso) || 0); });
    var shown = showAll ? rows : rows.slice(0, 25);
    var hit = pickedIn(rows);
    if (hit && shown.indexOf(hit) < 0) shown = shown.concat([hit]);
    return '<div class="ot-wrap"><table class="ot-table"><thead><tr><th>Trade</th><th>Side</th><th>Opened</th><th>Closed</th><th class="num">Held</th><th class="num">Cost</th><th class="num">P&amp;L</th><th class="num">Return</th><th></th></tr></thead><tbody>' +
      shown.map(function(t){
        return '<tr' + (picked === t.id ? ' class="is-picked"' : '') + '><td>' + esc(t.what) + labelTag(t) + stampChip(t) + (t.atExpiry ? ' <span class="ot-chip" title="Held to its expiry date. Closed at ' + (t.atClose ? 'what it was worth at the stock\'s closing price that day.' : 'the last price Webull showed for it.') + '">expired</span>' : '') + (t.notes && t.notes.thesis ? ' <span class="ot-chip" title="' + esc(t.notes.thesis) + '">thesis</span>' : '') + '</td><td>' + esc(dirText(t)) + '</td><td>' + esc(day(t.openedIso)) + '</td><td>' + esc(day(t.closedIso)) + '</td><td class="num">' + esc(held(t.heldDays)) + '</td><td class="num">' + usd(t.costUsd) + '</td><td class="num' + tone(t.pnlUsd) + '">' + usd(t.pnlUsd, true) + '</td><td class="num' + tone(t.pnlPct) + '">' + pct(t.pnlPct, true) + '</td><td>' + detailBtn(t) + '</td></tr>';
      }).join('') + '</tbody></table></div>' + (hit ? detailHtml(hit, false) : '') +
      (rows.length > 25 ? '<p><button type="button" class="book-more" data-ot-all>' + (showAll ? 'Show the latest 25' : 'Show all ' + rows.length) + '</button></p>' : '');
  }
  function statCells(r){
    return '<td class="num">' + esc(r.closed) + '</td><td class="num">' + pct(r.winRatePct) + '</td><td class="num' + tone(r.totalUsd) + '">' + usd(r.totalUsd, true) + '</td><td class="num">' + usd(r.avgWinUsd, true) + ' / ' + usd(r.avgLossUsd, true) + '</td><td class="num">' + esc(r.profitFactor == null ? '—' : r.profitFactor) + '</td><td class="num">' + esc(held(r.medianHeldDays)) + '</td>';
  }
  var STAT_HEAD = '<th class="num">Closed</th><th class="num">Win rate</th><th class="num">Total P&amp;L</th><th class="num">Avg win / loss</th><th class="num">Profit factor</th><th class="num">Median hold</th>';
  function compareHtml(d){
    var e = d.engines; if (!e) return '<p class="os-muted">The engines’ Webull results could not be read just now.</p>';
    var rows = [];
    if (d.stats && d.stats.closed) rows.push('<tr class="ot-you"><td>You</td>' + statCells(d.stats) + '</tr>');
    if (e.all) rows.push('<tr><td>' + esc(e.all.name) + '</td>' + statCells(e.all) + '</tr>');
    (e.rows || []).forEach(function(r){ rows.push('<tr><td>' + esc(r.name) + '</td>' + statCells(r) + '</tr>'); });
    if (!rows.length) return '<p class="os-muted">Nothing closed yet on either side since your record started.</p>';
    return '<div class="ot-wrap"><table class="ot-table"><thead><tr><th>Who</th>' + STAT_HEAD + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>' +
      '<p class="os-muted">The engines’ and Top Picks’ own trades closed in full at Webull since ' + esc(day(e.sinceIso)) + ', from their real fills and fees' + (e.settledUnpriced ? ' (' + esc(e.settledUnpriced) + ' more ended at expiry with no closing fill, so they have no P&amp;L here yet)' : '') + '. Read only: your trades never enter these numbers, and theirs never enter yours. Sizes differ, so compare win rates and returns more than dollars.</p>';
  }
  function splitsHtml(list){
    if (!list || !list.length) return '<p class="os-muted">Splits appear with your first closed trade.</p>';
    return '<div class="ot-wrap"><table class="ot-table"><thead><tr><th>Group</th>' + STAT_HEAD + '</tr></thead><tbody>' + list.map(function(r){ return '<tr><td>' + esc(r.name) + '</td>' + statCells(r) + '</tr>'; }).join('') + '</tbody></table></div>' +
      '<p class="os-muted">“With” or “against Mingstreet” is what Top Picks and the engines held on the stock when you placed the trade. Agent-placed Top Picks are left out.</p>';
  }
  function bookHtml(){
    if (bookBusy) return '<p class="os-muted">Measuring your book…</p>';
    if (bookErr) return '<p class="os-warn">' + esc(bookErr) + '</p>';
    if (!book) return '<p class="os-muted">' + (bookOpen ? 'Nothing open to measure.' : '') + '</p>';
    var b = book.book; if (!b) return '<p class="os-muted">Nothing open to measure.</p>';
    var tiles = [['Net stock exposure', usd(b.net_delta_usd, true), 'delta $'], ['In S&P 500 dollars', usd(b.sp500_usd, true), 'beta-weighted'], ['Gross exposure', usd(b.gross_delta_usd), ''],
      ['Decay a day / week', usd(b.decay_per_day_usd, true) + ' / ' + usd(b.decay_per_week_usd, true), 'options'], ['Per vol point', usd(b.vega_per_vol_point_usd, true), ''], ['1-in-20 bad day', usd(b.bad_day_1_in_20_usd, true), 'last year’s moves']];
    var html = '<div class="ot-stats">' + tiles.map(function(t){ return '<div class="ot-stat"><div class="ot-stat-k">' + esc(t[0]) + '</div><div class="ot-stat-v">' + esc(t[1]) + '</div>' + (t[2] ? '<div class="ot-stat-s">' + esc(t[2]) + '</div>' : '') + '</div>'; }).join('') + '</div>';
    var rows = Array.isArray(b.by_stock) ? b.by_stock : [];
    if (rows.length) html += '<div class="ot-wrap"><table class="ot-table"><thead><tr><th>Stock</th><th class="num">Your delta $</th><th class="num">Engines’ delta $</th><th>Trades</th></tr></thead><tbody>' + rows.map(function(r){
      return '<tr><td>' + esc(r.symbol) + (r.against_engines ? ' <span class="ot-chip ot-v-against" title="You lean one way, the engines net the other.">against the engines</span>' : '') + '</td><td class="num">' + usd(r.net_delta_usd, true) + '</td><td class="num">' + usd(r.engines_net_delta_usd, true) + '</td><td>' +
        (r.trades || []).map(function(x){ return esc(x.what || x.kind) + (x.agent_placed ? ' (Top Pick, by agent)' : ''); }).join('; ') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
    var lo = b.left_out || {}, loText = Object.keys(lo).map(function(k){ return lo[k] + ' ' + k; }).join(', ');
    html += '<p class="os-muted">Your open hand trades measured alone, with the same math as the Book risk panel, at the latest build’s prices. The engines’ book and every engine number are unchanged by this.' + (loText ? ' Left out: ' + esc(loText) + '.' : '') + '</p>';
    (book.warnings || []).forEach(function(w){ html += '<p class="os-note">' + esc(String(w).replace(/^[A-Z_]+: /, '')) + '</p>'; });
    return html;
  }
  function workingHtml(list){
    if (!list.length) return '';
    return '<h3 class="ot-h">Working orders</h3><ul class="ot-list">' + list.map(function(o){
      return '<li>' + esc(o.side === 'SELL' ? 'Sell' : 'Buy') + ' ' + esc(o.what) + ' · ' + esc(o.filledQty || 0) + ' of ' + esc(o.qty) + ' filled' + (o.limit != null ? ' · limit ' + usd(o.limit) : '') + ' · placed ' + esc(when(o.placedIso)) + '</li>';
    }).join('') + '</ul>';
  }
  function statusHtml(d){
    var bits = [];
    if (!d.enabled) bits.push('<p class="os-warn">My trades is switched off in Owner Settings → Live site, so new hand trades are not being read. The engines run exactly as they did before this page existed.</p>');
    if (d.unreadable) bits.push('<p class="os-warn">The saved record could not be read, so it was left untouched and nothing new is being added. The engines are not affected.</p>');
    var ls = d.lastScan;
    if (ls) {
      var line = 'Last read of your Webull orders: ' + esc(when(ls.atIso));
      if (ls.error) line += ' · it failed (' + esc(ls.error) + '), so the engines ran without it' + (ls.okIso ? '; last good read ' + esc(when(ls.okIso)) : '');
      else if (ls.complete === false) line += ' · partial (stopped early to leave the engines their run time)';
      bits.push('<p class="os-meta">' + line + '.</p>');
    } else if (d.enabled) bits.push('<p class="os-meta">Your Webull orders have not been read yet. The first read happens at the next mirror run in market hours.</p>');
    if (d.startedIso) bits.push('<p class="os-meta">Recording since ' + esc(when(d.startedIso)) + '. Hand trades from before then are not included.</p>');
    if (d.unparsed) bits.push('<p class="os-note">' + esc(d.unparsed) + (d.unparsed === 1 ? ' order' : ' orders') + ' could not be read in full (for example an adjusted contract) and are left out of the numbers.</p>');
    if (d.topPicksMatches) bits.push('<p class="os-meta">' + esc(d.topPicksMatches) + (d.topPicksMatches === 1 ? ' trade matches' : ' trades match') + ' a Top Pick and is labeled “Top Picks, placed by agent”. Those stay out of your stats.</p>');
    var al = Array.isArray(d.ownerAlerts) ? d.ownerAlerts : [];
    if (al.length) bits.push('<div class="os-warn"><strong>Needs a look:</strong><ul class="ot-list">' + al.map(function(a){ return '<li>' + esc(a) + '</li>'; }).join('') + '</ul><p class="os-muted">Only the named trades wait. Every other engine trade carries on.</p></div>');
    return bits.join('');
  }
  var FIELDS = ['placedBy', 'label', 'setup', 'conviction', 'stop', 'target', 'thesis', 'note'];
  // What the Owner is typing survives a re-render (marks and the book
  // arrive while the notes are open).
  function keepForm(root){
    var fm = root.querySelector('[data-ot-form]'), dd = root.querySelector('#ot-detail');
    if (!fm || !dd || dd.getAttribute('data-ot-id') !== picked) return null;
    var k = { v: {}, focus: '', a: 0, b: 0 };
    FIELDS.forEach(function(n){ if (fm.elements[n]) k.v[n] = fm.elements[n].value; });
    var ae = document.activeElement;
    if (ae && fm.contains(ae) && ae.name) { k.focus = ae.name; try { k.a = ae.selectionStart; k.b = ae.selectionEnd; } catch (e) {} }
    return k;
  }
  function restoreForm(root, k){
    if (!k) return;
    var fm = root.querySelector('[data-ot-form]'); if (!fm) return;
    FIELDS.forEach(function(n){ if (fm.elements[n] && k.v[n] != null) fm.elements[n].value = k.v[n]; });
    if (k.focus && fm.elements[k.focus]) { var el = fm.elements[k.focus]; el.focus(); try { if (k.a != null) el.setSelectionRange(k.a, k.b); } catch (e) {} }
  }
  function render(){
    var root = document.getElementById('owner-trades-root'); if (!root) return;
    var kept = keepForm(root);
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (loading && !data) { root.innerHTML = '<p class="os-muted">Loading your trades…</p>'; return; }
    if (error && !data) { root.innerHTML = '<p class="os-warn">' + esc(error) + '</p><p><button type="button" class="book-more" data-ot-refresh>Try again</button></p>'; bind(root); return; }
    if (!data) { root.innerHTML = ''; return; }
    var open = Array.isArray(data.open) ? data.open : [], closed = Array.isArray(data.closed) ? data.closed : [], working = Array.isArray(data.working) ? data.working : [];
    root.innerHTML = statusHtml(data) +
      (error ? '<p class="os-warn">' + esc(error) + '</p>' : '') +
      '<h3 class="ot-h">Your record</h3>' + statsHtml(data.stats) +
      '<h3 class="ot-h">You and the engines</h3>' + compareHtml(data) +
      '<h3 class="ot-h">Open</h3>' + openHtml(open) +
      workingHtml(working) +
      '<details class="ot-book" data-ot-book' + (bookOpen ? ' open' : '') + '><summary class="ot-h">Your book (your open trades as one position)</summary><div data-ot-book-body>' + bookHtml() + '</div></details>' +
      '<h3 class="ot-h">Closed</h3>' + closedHtml(closed) +
      '<h3 class="ot-h">Your record split</h3>' + splitsHtml(data.splits) +
      '<p class="os-toolbar"><button type="button" class="book-more" data-ot-refresh' + (loading ? ' disabled' : '') + '>' + (loading ? 'Refreshing…' : 'Refresh') + '</button></p>';
    restoreForm(root, kept);
    bind(root);
  }
  function bind(root){
    var rf = root.querySelector('[data-ot-refresh]'); if (rf) rf.addEventListener('click', load);
    var all = root.querySelector('[data-ot-all]'); if (all) all.addEventListener('click', function(){ showAll = !showAll; render(); });
    var mk = root.querySelector('[data-ot-marks]'); if (mk) mk.addEventListener('click', function(){ loadMarks(true); });
    Array.prototype.forEach.call(root.querySelectorAll('[data-ot-pick]'), function(b){
      b.addEventListener('click', function(){ var id = b.getAttribute('data-ot-pick'); picked = picked === id ? '' : id; saveMsg = ''; render(); if (picked) focusDetail(); });
    });
    var form = root.querySelector('[data-ot-form]'); if (form) form.addEventListener('submit', function(ev){ ev.preventDefault(); saveForm(form); });
    Array.prototype.forEach.call(root.querySelectorAll('[data-ot-link]'), function(b){ b.addEventListener('click', function(){ post({ journalId: b.getAttribute('data-ot-link') }); }); });
    var jr = root.querySelector('[data-ot-journal]'); if (jr) jr.addEventListener('click', writeThesis);
    // A re-render inserts <details open>, which fires toggle on its own: act
    // only on a real change, so a failed load is never retried in a loop.
    var bk = root.querySelector('[data-ot-book]'); if (bk) bk.addEventListener('toggle', function(){ if (bk.open === bookOpen) return; bookOpen = bk.open; if (bookOpen && !book && !bookBusy) loadBook(); });
  }
  function focusDetail(){ var d = document.getElementById('ot-detail'); if (d && d.scrollIntoView) { try { d.scrollIntoView({ block: 'nearest' }); } catch (e) {} } }
  function findTrade(id){ var all = (data && data.open || []).concat(data && data.closed || []); for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i]; return null; }
  function saveForm(form){
    var f = form.elements, note = {}, t = findTrade(picked);
    FIELDS.forEach(function(k){ if (f[k]) note[k] = String(f[k].value || ''); });
    note.stop = note.stop.replace(/[$,\s]/g, ''); note.target = note.target.replace(/[$,\s]/g, '');
    // The scan's own label is the default: only a change is kept as yours.
    if (t && note.label === t.scanLabel) note.label = '';
    if (t && !(t.notes && t.notes.placedBy) && note.placedBy === PLACED[0]) note.placedBy = '';
    post(note);
  }
  function post(note){
    if (!picked || saving || (data && data.notesUnreadable)) return;
    var gen = generation, id = picked;
    saving = true; saveMsg = ''; render();
    fetch('/api/auth/owner-trades', { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, note: note }) }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (gen !== generation) return;
        if (r.status === 401) { ctx.revoke(); throw new Error('Sign in again to save.'); }
        if (!r.ok) throw new Error(j.error || ('Not saved (HTTP ' + r.status + ').'));
        saveMsg = 'Saved.';
        if (j && Array.isArray(j.closed)) data = j; else setTimeout(load, 0);
      });
    }).catch(function(e){ if (gen === generation) saveMsg = e.message || 'Not saved. Try again.'; })
      .then(function(){ if (gen !== generation) return; saving = false; render(); });
  }
  function writeThesis(){
    var t = findTrade(picked); if (!t) return;
    var ok = ctx.journal && ctx.journal({
      text: (t.notes && t.notes.thesis) || '',
      call: { subject: t.symbol, direction: t.bias > 0 ? 'up' : (t.bias < 0 ? 'down' : ''), by: t.expiry || '' },
      evidence: { kind: 'page', page: 'my-trades', pageLabel: 'My trades', url: '/?tab=my-trades&trade=' + t.id, label: t.what, capturedAt: new Date().toISOString() }
    });
    if (ok == null) { saveMsg = 'The journal is not available here. Open it from the page header.'; render(); }
  }
  // Live marks: one /api/quotes call for the stocks, one /api/contract call
  // per option leg (at most 40), at most once a minute unless asked.
  function loadMarks(force){
    var open = data && Array.isArray(data.open) ? data.open : [];
    if (!open.length || marksBusy) return;
    var key = open.map(function(t){ return t.id; }).join(',');
    if (!force && marksFor === key && Date.now() - marksAt < 60000) return;
    var gen = generation, syms = [], legs = [], seen = {}, got = 0;
    open.forEach(function(t){
      if (syms.indexOf(t.symbol) < 0) syms.push(t.symbol);
      if (isOpt(t)) (t.legs || []).forEach(function(l){ var k = legKey(t.symbol, l); if (!seen[k] && legs.length < 40) { seen[k] = 1; legs.push({ k: k, sym: t.symbol, l: l }); } });
    });
    marksBusy = true; marksFail = false; render();
    var jobs = [fetch('/api/quotes?symbols=' + encodeURIComponent(syms.join(',')), { cache: 'no-store' }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
      if (!j || !Array.isArray(j.quotes)) return;
      got++;
      syms.forEach(function(x){ delete marks['S|' + String(x).toUpperCase()]; });
      (j && Array.isArray(j.quotes) ? j.quotes : []).forEach(function(q){ if (q && q.symbol && Number(q.spot) > 0) marks['S|' + String(q.symbol).toUpperCase()] = Number(q.spot); });
    }).catch(function(){})];
    legs.forEach(function(x){
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(x.l.expiry || '')); if (!m) return;
      var exp = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000;
      jobs.push(fetch('/api/contract?symbol=' + encodeURIComponent(x.sym) + '&side=' + encodeURIComponent(String(x.l.type).toLowerCase()) + '&exp=' + exp + '&strike=' + encodeURIComponent(x.l.strike), { cache: 'no-store' })
        .then(function(r){ if (r.ok || r.status === 404) got++; return r.ok ? r.json() : null; }).then(function(q){
          var b = Number(q && q.b), a = Number(q && q.a), l = Number(q && q.l);
          var mid = b >= 0 && a > 0 && a >= b ? (a + b) / 2 : (l > 0 ? l : null);
          if (mid != null) marks[x.k] = mid; else delete marks[x.k];
        }).catch(function(){}));
    });
    // The time moves only when a quote actually came back, so an outage never
    // dresses old marks up as new.
    Promise.all(jobs).then(function(){ if (gen !== generation) return; marksBusy = false; if (got) { marksAt = Date.now(); marksFor = key; } else marksFail = true; render(); });
  }
  function loadBook(){
    var gen = generation;
    bookBusy = true; bookErr = ''; render();
    fetch('/api/auth/owner-trades?book=1', { method: 'GET', cache: 'no-store', credentials: 'same-origin' }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (gen !== generation) return;
        if (!r.ok) throw new Error('Your book could not be measured (' + (j.error || ('HTTP ' + r.status)) + '). Try again in a minute.');
        book = j;
      });
    }).catch(function(e){ if (gen === generation) bookErr = e.message || 'Your book could not be measured.'; })
      .then(function(){ if (gen !== generation) return; bookBusy = false; render(); });
  }
  function load(){
    if (!ctx.owner() || loading) return;
    var gen = generation;
    loading = true; error = ''; render();
    fetch('/api/auth/owner-trades', { method: 'GET', cache: 'no-store', credentials: 'same-origin' }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (gen !== generation) return;
        if (r.status === 401) { ctx.revoke(); throw new Error('Sign in again to see your trades.'); }
        if (!r.ok) throw new Error('Your trades could not be loaded (' + (j.error || ('HTTP ' + r.status)) + '). Try again in a minute.');
        if (!j || !Array.isArray(j.closed)) throw new Error('Your trades are unavailable right now. Try Refresh in a minute.');
        data = j; book = null; bookErr = '';
      });
    }).catch(function(e){ if (gen === generation) error = e.message || 'Your trades are unavailable right now.'; })
      .then(function(){
        if (gen !== generation) return;
        loading = false; render();
        if (data) { loadMarks(true); if (bookOpen) loadBook(); if (picked && findTrade(picked)) focusDetail(); }
      });
  }
  function reset(){ generation++; data = null; error = ''; loading = false; showAll = false; picked = ''; saving = false; saveMsg = ''; marks = {}; marksAt = 0; marksBusy = false; marksFor = ''; marksFail = false; book = null; bookErr = ''; bookBusy = false; bookOpen = false; var root = document.getElementById('owner-trades-root'); if (root) root.innerHTML = ''; }
  return { load: load, reset: reset };
}

export const ownerTradesCss = `
#owner-trades-section { max-width: 1080px; }
.ot-h { font: 600 15px/1.3 var(--font-sans); margin: 22px 0 8px; }
.ot-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.ot-stat { padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; min-width: 0; }
.ot-stat-k { font: 500 12px/1.3 var(--font-sans); color: var(--muted); }
.ot-stat-v { font: 600 18px/1.3 var(--font-sans); color: var(--text); margin-top: 2px; overflow-wrap: anywhere; }
.ot-stat-s { font-size: 12px; color: var(--muted); margin-top: 2px; }
.ot-wrap { overflow-x: auto; max-width: 100%; }
.ot-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ot-table th, .ot-table td { padding: 6px 8px; border-top: 1px solid var(--border); text-align: left; vertical-align: top; }
.ot-table th { font-weight: 600; color: var(--muted); border-top: 0; }
.ot-table .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.ot-pos { color: var(--pos, #2e9d5b); }
.ot-neg { color: var(--neg, #d8453f); }
.ot-list { margin: 4px 0; padding-left: 18px; font-size: 13px; line-height: 1.5; }
.ot-chip { display: inline-block; font: 500 11px/1.5 var(--font-sans); padding: 0 6px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; }
.ot-v-with { color: var(--pos, #2e9d5b); border-color: currentColor; }
.ot-v-against { color: var(--neg, #d8453f); border-color: currentColor; }
.ot-link { background: none; border: 0; padding: 0; font: inherit; font-size: 13px; color: var(--accent, #2f6fde); cursor: pointer; text-decoration: underline; }
.ot-link[disabled] { color: var(--muted); cursor: default; }
.ot-table tr.is-picked td { background: var(--surface-2, rgba(127,127,127,.08)); }
.ot-you td { font-weight: 600; }
.ot-detail { margin: 10px 0 4px; padding: 12px; border: 1px solid var(--border); border-radius: 10px; max-width: 100%; box-sizing: border-box; }
.ot-dh { font: 600 14px/1.3 var(--font-sans); margin: 4px 0 6px; overflow-wrap: anywhere; }
.ot-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px 12px; margin: 8px 0; }
.ot-form label { display: flex; flex-direction: column; gap: 3px; font: 500 12px/1.3 var(--font-sans); color: var(--muted); min-width: 0; }
.ot-form input, .ot-form select, .ot-form textarea { font: 14px/1.4 var(--font-sans); color: var(--text); background: var(--bg, transparent); border: 1px solid var(--border); border-radius: 6px; padding: 5px 7px; min-width: 0; width: 100%; box-sizing: border-box; }
.ot-form .ot-wide { grid-column: 1 / -1; }
.ot-actions { margin: 0; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.ot-msg { font-size: 13px; color: var(--muted); }
.ot-book { margin-top: 18px; }
.ot-book > summary { cursor: pointer; margin: 0 0 8px; }
`;
