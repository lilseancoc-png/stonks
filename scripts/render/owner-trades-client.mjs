// "My trades" Owner page (Owner · Trades → My trades). The trades the Owner
// places by hand in the Webull app, read from /api/auth/owner-trades
// (lib/owner-trades.mjs, docs/owner-trades.md). Kept apart from the engines:
// nothing on this page feeds an engine, Top Picks or track record number,
// and no engine page shows these trades.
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
  function pct(v, signed){ if (v == null || !isFinite(Number(v))) return '—'; var n = Number(v); return (n < 0 ? '−' : (signed && n > 0 ? '+' : '')) + Math.abs(n).toFixed(1) + '%'; }
  function tone(v){ return v == null ? '' : (Number(v) > 0 ? ' ot-pos' : (Number(v) < 0 ? ' ot-neg' : '')); }
  function held(d){ if (d == null || !isFinite(Number(d))) return '—'; var n = Number(d); return n < 1 ? '<1 day' : (Math.round(n * 10) / 10) + (n === 1 ? ' day' : ' days'); }
  function labelTag(t){
    return t && t.label === 'top-picks-match' ? ' <span class="os-tag" title="Matches a Top Pick opened in the last 3 days, so it was most likely placed by your agent from get_trade_instructions. Kept out of your stats.">Top Picks, placed by agent</span>' : '';
  }
  function dirText(t){ return t.instrument === 'option' ? (t.direction === 'short' ? 'Sold' : 'Bought') : (t.direction === 'short' ? 'Short' : 'Long'); }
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
  function openHtml(list){
    if (!list.length) return '<p class="os-muted">Nothing open from your hand trades.</p>';
    return '<div class="ot-wrap"><table class="ot-table"><thead><tr><th>Trade</th><th>Side</th><th class="num">Qty</th><th class="num">Avg price</th><th class="num">Cost</th><th>Opened</th></tr></thead><tbody>' +
      list.map(function(t){
        return '<tr><td>' + esc(t.what) + labelTag(t) + '</td><td>' + esc(dirText(t)) + '</td><td class="num">' + esc(t.qty) + '</td><td class="num">' + usd(t.avgPrice) + '</td><td class="num">' + usd(t.costUsd) + '</td><td>' + esc(when(t.openedIso)) + '</td></tr>';
      }).join('') + '</tbody></table></div><p class="os-muted">Prices are your own fills. Live marks for open trades come in the next update.</p>';
  }
  function closedHtml(list){
    if (!list.length) return '<p class="os-muted">No closed trades yet.</p>';
    var rows = list.slice().sort(function(a, b){ return (Date.parse(b.closedIso) || 0) - (Date.parse(a.closedIso) || 0); });
    var shown = showAll ? rows : rows.slice(0, 25);
    return '<div class="ot-wrap"><table class="ot-table"><thead><tr><th>Trade</th><th>Side</th><th>Opened</th><th>Closed</th><th class="num">Held</th><th class="num">Cost</th><th class="num">P&amp;L</th><th class="num">Return</th></tr></thead><tbody>' +
      shown.map(function(t){
        return '<tr><td>' + esc(t.what) + labelTag(t) + '</td><td>' + esc(dirText(t)) + '</td><td>' + esc(day(t.openedIso)) + '</td><td>' + esc(day(t.closedIso)) + '</td><td class="num">' + esc(held(t.heldDays)) + '</td><td class="num">' + usd(t.costUsd) + '</td><td class="num' + tone(t.pnlUsd) + '">' + usd(t.pnlUsd, true) + '</td><td class="num' + tone(t.pnlPct) + '">' + pct(t.pnlPct, true) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      (rows.length > 25 ? '<p><button type="button" class="book-more" data-ot-all>' + (showAll ? 'Show the latest 25' : 'Show all ' + rows.length) + '</button></p>' : '');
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
  function render(){
    var root = document.getElementById('owner-trades-root'); if (!root) return;
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (loading && !data) { root.innerHTML = '<p class="os-muted">Loading your trades…</p>'; return; }
    if (error && !data) { root.innerHTML = '<p class="os-warn">' + esc(error) + '</p><p><button type="button" class="book-more" data-ot-refresh>Try again</button></p>'; bind(root); return; }
    if (!data) { root.innerHTML = ''; return; }
    var open = Array.isArray(data.open) ? data.open : [], closed = Array.isArray(data.closed) ? data.closed : [], working = Array.isArray(data.working) ? data.working : [];
    root.innerHTML = statusHtml(data) +
      (error ? '<p class="os-warn">' + esc(error) + '</p>' : '') +
      '<h3 class="ot-h">Your record</h3>' + statsHtml(data.stats) +
      '<h3 class="ot-h">Open</h3>' + openHtml(open) +
      workingHtml(working) +
      '<h3 class="ot-h">Closed</h3>' + closedHtml(closed) +
      '<p class="os-toolbar"><button type="button" class="book-more" data-ot-refresh' + (loading ? ' disabled' : '') + '>' + (loading ? 'Refreshing…' : 'Refresh') + '</button></p>';
    bind(root);
  }
  function bind(root){
    var rf = root.querySelector('[data-ot-refresh]'); if (rf) rf.addEventListener('click', load);
    var all = root.querySelector('[data-ot-all]'); if (all) all.addEventListener('click', function(){ showAll = !showAll; render(); });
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
        data = j;
      });
    }).catch(function(e){ if (gen === generation) error = e.message || 'Your trades are unavailable right now.'; })
      .then(function(){ if (gen !== generation) return; loading = false; render(); });
  }
  function reset(){ generation++; data = null; error = ''; loading = false; showAll = false; var root = document.getElementById('owner-trades-root'); if (root) root.innerHTML = ''; }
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
`;
