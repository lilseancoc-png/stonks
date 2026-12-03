// Event desk section on Open picks (Owner · Trades, 2026-12-03, event desk
// builds C and D, lib/event-desk.mjs + lib/event-suggest.mjs). The next two
// weeks' big events with the market's guess and past moves, the desk's
// defined-risk suggestions with Approve / Skip, each kind's scored record,
// and the event journal. Reads event-desk.json (Owner-only) and the live
// choices from /api/auth/event-desk. Approving records the choice only:
// nothing is placed, and nothing here changes a pick or an engine trade.
// Serialized into app.js with toString(): ES5 only, self-contained.

export function eventDeskSection() {
  return `<section class="card" id="event-desk-section" data-owner-only>
    <header class="card-header"><h2 class="card-title">Event desk</h2></header>
    <p class="hint">Owner only. Fed decisions, CPI, jobs, core PCE and the earnings of held and Top Picks names in the next two weeks: the market's guess, how markets moved before, and the desk's defined-risk ideas. Approving records your choice; nothing is placed, so place an approved spread yourself. Every idea is scored at its exit whether you take it or not. Nothing here changes a pick or an engine trade. Dollars on the book: MCP get_event_desk.</p>
    <div id="event-desk-root" aria-live="polite"></div>
  </section>`;
}

export function eventDeskClient(window, document, ctx) {
  var desk = null, decisions = null, error = '', loading = false, generation = 0, busy = '', msg = '';
  var KINDS = { protect: 'Protect a held stock', 'rich-sale': 'Capped premium sale', cheap: 'Implied move cheap (shown only)', 'stand-aside': 'Stand aside', after: 'Reaction spread' };
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function n(v){ return typeof v === 'number' && isFinite(v); }
  function pct(v, d){ return n(v) ? (v > 0 ? '+' : '') + v.toFixed(d == null ? 1 : d) + '%' : '—'; }
  function usd(v){ return n(v) ? (v < 0 ? '−$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US') : '—'; }
  function when(ms){
    if (!n(ms)) return '—';
    try { return new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'; }
    catch (e) { return new Date(ms).toISOString(); }
  }
  function expiry(sec){ try { return new Date(sec * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return String(sec); } }
  function guess(c){
    var m = c.market;
    if (m && m.kind === 'fed') return 'Cut ' + (n(m.cutPct) ? m.cutPct + '%' : '—') + ', hike ' + (n(m.hikePct) ? m.hikePct + '%' : '—');
    if (m && m.kind === 'ladder' && n(m.expected)) return esc(m.expected) + esc(m.unit || '') + (n(m.lo) && n(m.hi) ? ' (80%: ' + esc(m.lo) + ' to ' + esc(m.hi) + ')' : '');
    if (c.kind === 'earnings') return n(c.impliedPct) ? '±' + c.impliedPct + '% implied' + (c.priced ? ' · ' + esc(c.priced) : '') : 'No implied move yet';
    return c.consensus != null ? 'Consensus ' + esc(c.consensus) : '—';
  }
  function past(c){
    if (c.kind === 'earnings') return n(c.avgAbsPct) ? esc(c.avgAbsPct) + '% average, ' + esc(c.maxAbsPct) + '% largest (' + esc(c.n) + ' prints)' : '—';
    return c.typical && n(c.typical.meanAbsPct) ? 'S&amp;P 500 ' + esc(c.typical.meanAbsPct) + '% on ' + esc(c.typical.n) + ' releases' : '—';
  }
  function cardsHtml(){
    var cards = (desk.cards || []).filter(function(c){ return !n(c.startMs) || c.startMs > Date.now() - 6 * 3600000; });
    cards.sort(function(a, b){ return (n(a.startMs) ? a.startMs : 9e15) - (n(b.startMs) ? b.startMs : 9e15); });
    if (!cards.length) return '<p class="hint">No desk events in the next two weeks.</p>';
    var reads = desk.reads || {};
    var rows = cards.map(function(c){
      var r = reads[c.id];
      var tag = c.kind === 'earnings' ? (c.held ? ' <span class="ed-tag">held</span>' : '') + (c.pick ? ' <span class="ed-tag">Top Picks</span>' : '') : '';
      var read = r && r.text ? '<div class="ed-read">' + esc(r.text) + (r.stale ? ' <span class="ed-tag">stale</span>' : '') + '</div>' : '';
      return '<tr><td>' + when(c.startMs) + '</td><td><b>' + esc(c.label) + '</b>' + tag + read + '</td><td>' + guess(c) + '</td><td>' + past(c) + '</td></tr>';
    }).join('');
    return '<table class="ed-table" data-nosort><thead><tr><th>When</th><th>Event</th><th>Market’s guess</th><th>Past moves</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  function legsHtml(sp){
    if (!sp || !sp.legs) return '';
    return '<ul class="ed-legs">' + sp.legs.map(function(l){
      return '<li>' + (l.qty > 0 ? 'Buy' : 'Sell') + ' ' + esc(expiry(l.expiry)) + ' ' + esc(l.strike) + ' ' + esc(l.type) + ' <span class="os-muted">(bid ' + esc(l.bid) + ' / ask ' + esc(l.ask) + ')</span></li>';
    }).join('') + '</ul>';
  }
  function decisionOf(s){ var d = decisions && decisions[s.id]; return d ? d.act : (s.decision ? s.decision.act : null); }
  function suggestHtml(){
    var sg = desk.suggest;
    if (!sg) return '<p class="hint">No suggestions yet.</p>';
    var live = sg.live || [];
    var rec = sg.record || {};
    var out = live.length ? live.map(function(s){
      var sp = s.spread, act = decisionOf(s), q = s.qty || 1;
      var money = sp ? (n(sp.debit) ? 'Cost ' + usd(sp.debit * 100 * q) : 'Credit ' + usd(sp.credit * 100 * q)) + ' · worst loss ' + usd(sp.maxLoss * q) + ' · best ' + usd(sp.maxGain * q) + (q > 1 ? ' · ' + q + ' spreads' : '') : '';
      var r = rec[s.kind];
      var status = r ? (r.status === 'proving' ? 'proving, ' + r.n + ' of 20 scored' : r.status === 'positive' ? 'positive record over ' + r.n : r.status === 'paused' ? 'paused' : 'shown only') : '';
      var btns = sp ? '<div class="ed-act">' + (act ? '<span class="ed-tag ed-' + esc(act) + '">' + (act === 'approve' ? 'Approved: place it yourself' : 'Skipped') + '</span>' : '') +
        (act !== 'approve' ? '<button type="button" class="btn" data-ed-act="approve" data-ed-id="' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>Approve</button>' : '') +
        (act !== 'skip' ? '<button type="button" class="btn btn-ghost" data-ed-act="skip" data-ed-id="' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>Skip</button>' : '') +
        (act ? '<button type="button" class="btn btn-ghost" data-ed-act="clear" data-ed-id="' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>Undo</button>' : '') + '</div>' : '';
      return '<article class="ed-sug"><header><b>' + esc(KINDS[s.kind] || s.kind) + '</b> · ' + esc(s.sym || '') + ' · ' + esc(s.eventLabel || '') + ' <span class="os-muted">(' + esc(status) + ')</span></header>' +
        '<p>' + esc(s.why || '') + (s.alt ? ' ' + esc(s.alt) + '' : '') + '</p>' + (sp ? '<div class="ed-struct">' + esc(sp.structure) + ' · ' + money + ' · exit ' + when(s.exitMs) + '</div>' : '') + legsHtml(sp) + btns + '</article>';
    }).join('') : '<p class="hint">No suggestions for events in the next three days.</p>';
    var recRows = Object.keys(KINDS).map(function(k){
      var r = rec[k] || {};
      return '<tr><td>' + esc(KINDS[k]) + '</td><td>' + esc(r.n || 0) + '</td><td>' + esc(r.positive || 0) + '</td><td>' + (n(r.avgPctRisk) ? pct(r.avgPctRisk) : '—') + '</td><td>' + esc(r.approved || 0) + '</td><td>' + esc(r.status || 'proving') + '</td></tr>';
    }).join('');
    return out + (msg ? '<p class="hint">' + esc(msg) + '</p>' : '') + '<h4 class="ed-h4">Record by kind</h4><table class="ed-table" data-nosort><thead><tr><th>Kind</th><th>Scored</th><th>Paid</th><th>Average, % of worst loss</th><th>You approved</th><th>Status</th></tr></thead><tbody>' + recRows + '</tbody></table>' +
      '<p class="hint">A kind is scored against doing nothing at its exit (the 11:00 ET run after the event), paying the ask and selling at the bid going in and coming out. After 20 scored, a kind with a negative average stops being suggested.</p>';
  }
  function journalHtml(){
    var j = (desk.journal || []).filter(function(e){ return e.outcome || e.moves; }).slice(-10).reverse();
    if (!j.length) return '<p class="hint">The journal fills as events pass.</p>';
    return '<table class="ed-table" data-nosort><thead><tr><th>Event</th><th>We said</th><th>What happened</th><th>Run-up</th><th>Day</th><th>Week after</th></tr></thead><tbody>' + j.map(function(e){
      var s = e.kind === 'earnings' ? e.sym : 'SPY', mv = e.moves && e.moves[s] || {};
      var said = e.predicted ? (n(e.predicted.impliedPct) ? '±' + e.predicted.impliedPct + '% implied' : n(e.predicted.typicalAbsPct) ? e.predicted.typicalAbsPct + '% typical' : '—') : '—';
      var got = e.outcome ? (e.kind === 'earnings' ? 'Moved ' + pct(e.outcome.movePct) + (e.outcome.beyondImplied != null ? (e.outcome.beyondImplied ? ', past the implied move' : ', inside the implied move') : '') : 'Actual ' + esc(e.outcome.actual) + ' vs ' + esc(e.outcome.expected) + (e.outcome.insideRange != null ? (e.outcome.insideRange ? ', inside the range' : ', outside the range') : '')) : (e.noPrint ? 'No print near this date' : '—');
      return '<tr><td>' + esc(e.label) + ' <span class="os-muted">' + esc(e.date) + '</span></td><td>' + said + '</td><td>' + got + '</td><td>' + pct(mv.runUpPct) + '</td><td>' + pct(mv.duringPct) + '</td><td>' + pct(mv.after5Pct) + '</td></tr>';
    }).join('') + '</tbody></table>';
  }
  function render(){
    var root = document.getElementById('event-desk-root');
    if (!root) return;
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (error) { root.innerHTML = '<p class="hint">' + esc(error) + '</p>'; return; }
    if (!desk) { root.innerHTML = '<p class="hint">' + (loading ? 'Loading the event desk…' : '') + '</p>'; return; }
    root.innerHTML = '<h4 class="ed-h4">Next two weeks</h4>' + cardsHtml() + '<h4 class="ed-h4">Suggestions</h4>' + suggestHtml() + '<h4 class="ed-h4">Journal</h4>' + journalHtml() +
      '<p class="os-muted ed-foot">Built ' + esc(desk.builtAtIso || '—') + '.</p>';
  }
  function post(id, act){
    if (busy) return;
    busy = id; msg = ''; render();
    fetch('/api/auth/event-desk', { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, act: act }) })
      .then(function(r){ return r.json().catch(function(){ return null; }).then(function(j){ return { r: r, j: j }; }); })
      .then(function(x){
        if (x.r.status === 401) { ctx.revoke(); return; }
        if (!x.r.ok || !x.j) throw new Error(x.j && x.j.error ? x.j.error : 'The choice was not saved.');
        decisions = x.j.decisions || {}; msg = act === 'approve' ? 'Approved. Nothing is placed; place the spread yourself if you take it.' : act === 'skip' ? 'Skipped. It is still scored.' : 'Choice cleared.';
      })
      .catch(function(e){ msg = e.message || 'The choice was not saved.'; })
      .then(function(){ busy = ''; render(); });
  }
  document.addEventListener('click', function(ev){
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-ed-act]') : null;
    if (!b || !ctx.owner()) return;
    post(b.getAttribute('data-ed-id'), b.getAttribute('data-ed-act'));
  });
  function load(){
    if (!ctx.owner()) { render(); return; }
    if (loading) return;
    var gen = ++generation;
    loading = true; error = ''; render();
    var a = ctx.fetchData('event-desk.json').then(function(d){ if (gen === generation) desk = d || null; }).catch(function(){ if (gen === generation) error = 'The event desk has no data yet. It appears after the next site build.'; });
    var b = fetch('/api/auth/event-desk', { cache: 'no-store', credentials: 'same-origin' }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){ if (gen === generation && j && j.decisions) decisions = j.decisions; }).catch(function(){});
    Promise.all([a, b]).then(function(){ if (gen !== generation) return; loading = false; render(); });
  }
  function reset(){ generation++; desk = null; decisions = null; error = ''; loading = false; busy = ''; msg = ''; var root = document.getElementById('event-desk-root'); if (root) root.innerHTML = ''; }
  return { load: load, reset: reset };
}

export const eventDeskCss = `
#event-desk-section { max-width: 1080px; }
.ed-h4 { font: 600 13px/1.3 var(--font-sans); margin: 14px 0 6px; }
.ed-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ed-table th, .ed-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
.ed-table td { font-variant-numeric: tabular-nums; }
.ed-read { margin-top: 4px; color: var(--muted); font-size: 12px; line-height: 1.45; max-width: 520px; }
.ed-tag { display: inline-block; padding: 1px 6px; border-radius: 6px; border: 1px solid var(--border); font-size: 11px; color: var(--muted); margin-left: 4px; }
.ed-tag.ed-approve { color: var(--pos, #1f9d55); border-color: currentColor; }
.ed-sug { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin: 8px 0; }
.ed-sug header { font-size: 13px; }
.ed-sug p { margin: 6px 0; font-size: 13px; line-height: 1.45; }
.ed-struct { font-size: 13px; font-variant-numeric: tabular-nums; }
.ed-legs { margin: 6px 0 8px 18px; font-size: 13px; }
.ed-act { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.ed-foot { font-size: 12px; margin-top: 10px; }
@media (max-width: 640px) { .ed-table { display: block; overflow-x: auto; } }
`;
