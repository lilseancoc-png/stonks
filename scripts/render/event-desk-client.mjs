// Event desk section on Open picks (Owner · Trades, 2026-12-03, event desk
// builds C and D, lib/event-desk.mjs + lib/event-suggest.mjs). The next two
// weeks' big events with the market's guess and past moves, the desk's
// defined-risk suggestions with Approve / Skip, each kind's scored record,
// and the event journal. Reads event-desk.json (Owner-only) and the live
// choices from /api/auth/event-desk. Approve / Skip are read by the
// engines' event desk trades (ENGINES_EVENT_DESK); nothing here places an
// order or changes a pick.
// Serialized into app.js with toString(): ES5 only, self-contained.

export function eventDeskSection() {
  return `<section class="card" id="event-desk-section" data-owner-only>
    <header class="card-header"><h2 class="card-title">Event desk</h2></header>
    <p class="hint">Owner only. Fed decisions, CPI, jobs, core PCE, the earnings of held and Top Picks names, and the dated company events of held, Top Picks and watched names (Congress hearings, rules, filing deadlines, court dates, launches) in the next two weeks: the market's guess, how markets moved before, and the desk's ideas, options or shares, whichever fits the event, never short stock or an uncapped sale. The Earnings engine trades the protect ideas on paper when the event is one we can see clearly (a known time and enough past data; Owner Settings, Strategy engines: every such idea unless you skip it, only approved ones, or off); a reaction trade is logged and scored, not traded, unless its own switch there is turned off; the iron condor is placed by hand. Every idea is scored at its exit whether it trades or not. Nothing here changes a Top Pick. Dollars on the book: MCP get_event_desk.</p>
    <div id="event-desk-root" aria-live="polite"></div>
  </section>`;
}

export function eventDeskClient(window, document, ctx) {
  var desk = null, decisions = null, error = '', loading = false, generation = 0, busy = '', msg = '';
  var KINDS = { protect: 'Protect a held stock', 'rich-sale': 'Capped premium sale', cheap: 'Implied move cheap (shown only)', 'stand-aside': 'Stand aside', after: 'Reaction trade' };
  var ENGINES = { earnings: 'Earnings engine', macro: 'Macro engine' };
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
  // What option prices hold for each stock through a company event's date.
  function impliedText(c){
    var list = c.implied || [];
    if (!list.length) return c.date === null ? '—' : 'No option read for this date';
    return list.map(function(x){ return esc(x.sym) + ' ±' + esc(x.toDatePct) + '% by ' + esc(day(x.through)) + (n(x.eventPct) ? ' (the event itself ±' + esc(x.eventPct) + '%)' : ''); }).join('<br>');
  }
  function day(iso){ try { return new Date(String(iso) + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return String(iso || ''); } }
  function companyLine(c){
    var who = (c.syms || []).length > 1 ? esc(c.syms.join(', ')) + (c.others ? ' and ' + esc(c.others) + ' more tracked stocks' : '') + ' · ' : '';
    var src = /^https:[/][/]/.test(c.url || '') ? '<a href="' + esc(c.url) + '" target="_blank" rel="noopener noreferrer">' + esc(c.source || 'Source') + '</a>' : esc(c.source || '');
    return '<div class="ed-read">' + who + esc(c.title || '') + (c.who ? ' (' + esc(c.who) + ')' : '') + (c.witnesses && c.witnesses.length ? ' Witnesses: ' + esc(c.witnesses.join(', ')) + '.' : '') + ' ' + src + '</div>';
  }
  function guess(c){
    var m = c.market;
    if (c.kind === 'company') return impliedText(c);
    if (m && m.kind === 'fed') return 'Cut ' + (n(m.cutPct) ? m.cutPct + '%' : '—') + ', hike ' + (n(m.hikePct) ? m.hikePct + '%' : '—');
    if (m && m.kind === 'ladder' && n(m.expected)) return esc(m.expected) + esc(m.unit || '') + (n(m.lo) && n(m.hi) ? ' (80%: ' + esc(m.lo) + ' to ' + esc(m.hi) + ')' : '');
    if (c.kind === 'earnings') return n(c.impliedPct) ? '±' + c.impliedPct + '% implied' + (c.priced ? ' · ' + esc(c.priced) : '') : 'No implied move yet';
    return c.consensus != null ? 'Consensus ' + esc(c.consensus) : '—';
  }
  // The S&P 500 move to expect (lib/event-expected.mjs): one-day options once
  // the evening before is in, else the past average scaled by today's VIX.
  function basisText(x){ return x.basis === 'vix1d' ? 'one-day options, ' + esc(day(x.asOf)) + ' close' : 'past average, scaled by the VIX'; }
  function expectedText(c){
    var x = c.expected;
    return x && n(x.pct) ? '<div>S&amp;P 500 ±' + esc(x.pct) + '% expected <span class="os-muted">(' + basisText(x) + ')</span></div>' : '';
  }
  function past(c){
    if (c.kind === 'company') return '—';
    if (c.kind === 'earnings') return n(c.avgAbsPct) ? esc(c.avgAbsPct) + '% average, ' + esc(c.maxAbsPct) + '% largest (' + esc(c.n) + ' prints)' : '—';
    var d = c.releaseDays;
    if (d && n(d.meanAbsPct)) return 'S&amp;P 500 ' + esc(d.meanAbsPct) + '% on ' + esc(d.n) + ' releases since ' + esc(String(d.since).slice(0, 4)) + ', ' + esc(d.otherMeanAbsPct) + '% on days with no big report' + (d.last && d.last.length ? '<div class="os-muted">Last: ' + d.last.map(function(r){ return esc(day(r.date)) + ' ' + pct(r.spPct, 2); }).join(', ') + '</div>' : '');
    return c.typical && n(c.typical.meanAbsPct) ? 'S&amp;P 500 ' + esc(c.typical.meanAbsPct) + '% on ' + esc(c.typical.n) + ' releases' : '—';
  }
  function cardsHtml(){
    var cards = (desk.cards || []).filter(function(c){ return !n(c.startMs) || c.startMs > Date.now() - 6 * 3600000; });
    cards.sort(function(a, b){ return (n(a.startMs) ? a.startMs : 9e15) - (n(b.startMs) ? b.startMs : 9e15); });
    if (!cards.length) return '<p class="hint">No desk events in the next two weeks.</p>';
    var reads = desk.reads || {};
    var rows = cards.map(function(c){
      var r = reads[c.id];
      var tag = c.kind === 'earnings' || c.kind === 'company' ? (c.held ? ' <span class="ed-tag">held</span>' : '') + (c.pick ? ' <span class="ed-tag">Top Picks</span>' : '') + (c.watch ? ' <span class="ed-tag">watched</span>' : '') : '';
      var read = r && r.text ? '<div class="ed-read">' + esc(r.text) + (r.stale ? ' <span class="ed-tag">stale</span>' : '') + '</div>' : '';
      return '<tr><td>' + (n(c.startMs) ? (c.kind === 'company' && !c.time ? esc(day(c.date)) : when(c.startMs)) : 'Any day') + '</td><td><b>' + esc(c.label) + '</b>' + tag + (c.kind === 'company' ? companyLine(c) : '') + read + '</td><td>' + guess(c) + expectedText(c) + '</td><td>' + past(c) + '</td></tr>';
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
      var sp = s.spread, sh = s.shares, act = decisionOf(s), q = s.qty || 1, single = sp && sp.legs && sp.legs.length === 1;
      var money = sh ? 'Buy ' + esc(sh.qty) + ' shares at about ' + usd(sh.entry) + ' (' + usd(sh.usd) + ') · stop ' + usd(sh.stop) + ' (−' + esc(sh.stopPct) + '%) · about ' + usd(sh.riskUsd) + ' at risk'
        : sp ? (n(sp.debit) ? 'Cost ' + usd(sp.debit * 100 * q) : 'Credit ' + usd(sp.credit * 100 * q)) + ' · worst loss ' + usd(sp.maxLoss * q) + (single ? ' (the premium)' : n(sp.maxGain) ? ' · best ' + usd(sp.maxGain * q) : '') + (q > 1 ? ' · ' + q + (single ? ' contracts' : ' spreads') : '') : '';
      var r = rec[s.kind];
      var status = r ? (r.status === 'proving' ? 'proving, ' + r.n + ' of 20 scored' : r.status === 'positive' ? 'positive record over ' + r.n : r.status === 'paused' ? 'paused' : 'shown only') : '';
      var mode = sg.engineMode || 'auto', et = s.engineTrade;
      var who = s.placedBy ? (et ? 'Traded on paper by the ' + esc(ENGINES[s.placedBy] || s.placedBy) + ': ' + esc(et.tradeId) + ' (' + esc(et.qty) + ' ' + esc(et.unit) + (et.open ? ', open; Skip now does not close it' : ', closed') + ')'
          : s.logOnly ? 'Logged and scored, not traded: an engine could only buy this after most of the move.'
          : mode === 'off' ? 'Engine trading of event ideas is off.' : s.visibility && !s.visibility.ok ? 'Not traded: not enough visibility (' + esc(s.visibility.why) + ').' : act === 'skip' ? 'Skipped: the ' + esc(ENGINES[s.placedBy] || s.placedBy) + ' will not trade it.'
          : mode === 'approved' && act !== 'approve' ? 'The ' + esc(ENGINES[s.placedBy] || s.placedBy) + ' trades it on paper once you approve.' : 'The ' + esc(ENGINES[s.placedBy] || s.placedBy) + ' trades it on paper at its next run (11:00 or 15:30 ET).')
        : (sp ? 'Placed by hand.' : '');
      var btns = (sp || sh) && !s.logOnly ? '<div class="ed-act">' + (act ? '<span class="ed-tag ed-' + esc(act) + '">' + (act === 'approve' ? (s.placedBy ? 'Approved' : 'Approved: place it yourself') : 'Skipped') + '</span>' : '') +
        (act !== 'approve' ? '<button type="button" class="btn" data-ed-act="approve" data-ed-id="' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>Approve</button>' : '') +
        (act !== 'skip' ? '<button type="button" class="btn btn-ghost" data-ed-act="skip" data-ed-id="' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>Skip</button>' : '') +
        (act ? '<button type="button" class="btn btn-ghost" data-ed-act="clear" data-ed-id="' + esc(s.id) + '"' + (busy ? ' disabled' : '') + '>Undo</button>' : '') + '</div>' : '';
      return '<article class="ed-sug"><header><b>' + esc(KINDS[s.kind] || s.kind) + '</b> · ' + esc(s.sym || '') + ' · ' + esc(s.eventLabel || '') + (status ? ' <span class="os-muted">(' + esc(status) + ')</span>' : '') + '</header>' +
        '<p>' + esc(s.why || '') + (s.alt ? ' ' + esc(s.alt) + '' : '') + '</p>' + (s.vehicleWhy ? '<p class="os-muted">' + esc(s.vehicleWhy) + '</p>' : '') +
        (sp || sh ? '<div class="ed-struct">' + esc(sh ? (s.sym || '') + ' shares' : sp.structure) + ' · ' + money + ' · exit ' + when(s.exitMs) + '</div>' : '') + legsHtml(sp) + (who ? '<p class="ed-who">' + who + '</p>' : '') + btns + '</article>';
    }).join('') : '<p class="hint">No suggestions for events in the next three days.</p>';
    var recRows = Object.keys(KINDS).map(function(k){
      var r = rec[k] || {};
      var bv = r.byVehicle ? ' <span class="os-muted">(' + Object.keys(r.byVehicle).map(function(v){ var x = r.byVehicle[v]; return esc(v) + ' ' + esc(x.n) + (n(x.avgPctRisk) ? ', ' + pct(x.avgPctRisk) : '') + (x.status === 'paused' ? ', paused' : ''); }).join('; ') + ')</span>' : '';
      var h = r.hedge, hv = h ? '<br><span class="os-muted">As a hedge: the held stock ' + usd(h.stockPnlUsd) + ', the puts ' + usd(h.putPnlUsd) + ', together ' + usd(h.hedgedPnlUsd) + (h.against ? '; on ' + esc(h.against) + ' report' + (h.against === 1 ? '' : 's') + ' that went against the book the puts covered ' + (n(h.coveredPct) ? esc(h.coveredPct) + '%' : '—') + ' of the loss' : '') + '</span>' : '';
      return '<tr><td>' + esc(KINDS[k]) + hv + '</td><td>' + esc(r.n || 0) + '</td><td>' + esc(r.positive || 0) + '</td><td>' + (n(r.avgPctRisk) ? pct(r.avgPctRisk) : '—') + '</td><td>' + esc(r.approved || 0) + '</td><td>' + esc(r.status || 'proving') + bv + '</td></tr>';
    }).join('');
    return out + (msg ? '<p class="hint">' + esc(msg) + '</p>' : '') + '<h4 class="ed-h4">Record by kind</h4><table class="ed-table" data-nosort><thead><tr><th>Kind</th><th>Scored</th><th>Paid</th><th>Average, % of worst loss</th><th>You approved</th><th>Status</th></tr></thead><tbody>' + recRows + '</tbody></table>' +
      '<p class="hint">A kind is scored against doing nothing at its exit (the 11:00 ET run after the event), paying the ask and selling at the bid going in and coming out (shares: the stock price less 0.05% each way). After 20 scored, a kind with a negative average stops being suggested, and so does one vehicle of a kind on its own record. Protect is insurance and is judged as a hedge: it stops only when its puts lose more than half their price on average.</p>';
  }
  function journalHtml(){
    var j = (desk.journal || []).filter(function(e){ return e.outcome || e.moves; }).slice(-10).reverse();
    if (!j.length) return '<p class="hint">The journal fills as events pass.</p>';
    return '<table class="ed-table" data-nosort><thead><tr><th>Event</th><th>We said</th><th>What happened</th><th>Run-up</th><th>Day</th><th>Week after</th></tr></thead><tbody>' + j.map(function(e){
      var s = e.kind === 'earnings' ? e.sym : e.kind === 'company' ? (e.syms || [])[0] : 'SPY', mv = e.moves && e.moves[s] || {};
      var ex = e.predicted && e.predicted.expected;
      var said = e.predicted ? (ex && n(ex.pct) ? '±' + esc(ex.pct) + '% expected <span class="os-muted">(' + basisText(ex) + ')</span>' : n(e.predicted.impliedPct) ? '±' + e.predicted.impliedPct + '% implied' : n(e.predicted.typicalAbsPct) ? e.predicted.typicalAbsPct + '% typical' : e.kind === 'company' && e.predicted.implied ? impliedText(e.predicted) : '—') : '—';
      var got = e.outcome ? (e.kind === 'earnings' ? 'Moved ' + pct(e.outcome.movePct) + (e.outcome.beyondImplied != null ? (e.outcome.beyondImplied ? ', past the implied move' : ', inside the implied move') : '') : 'Actual ' + esc(e.outcome.actual) + ' vs ' + esc(e.outcome.expected) + (e.outcome.insideRange != null ? (e.outcome.insideRange ? ', inside the range' : ', outside the range') : '')) : (e.noPrint ? 'No print near this date' : e.kind === 'company' ? esc(e.title || '—') : '—');
      return '<tr><td>' + esc(e.label) + ' <span class="os-muted">' + esc(e.date) + '</span></td><td>' + said + '</td><td>' + got + '</td><td>' + pct(mv.runUpPct) + '</td><td>' + pct(mv.duringPct) + '</td><td>' + pct(mv.after5Pct) + '</td></tr>';
    }).join('') + '</tbody></table>';
  }
  // Expected against actual moves, from the journal.
  function scoreHtml(){
    var s = desk.scorecard;
    if (!s) return '';
    var names = { fomc: 'Fed decisions', nfp: 'Jobs reports', 'cpi-mom': 'CPI', 'core-pce-mom': 'Core PCE' }, m = s.macro || {}, rows = [];
    if (m.n) rows.push(['Fed, CPI, jobs and core PCE days', m]);
    Object.keys(m.byKind || {}).forEach(function(k){ rows.push([names[k] || k, m.byKind[k], 1]); });
    if (s.earnings && s.earnings.n) rows.push(['Earnings (the stock)', s.earnings]);
    var a = m.againstFixed, b = m.againstScaled, few = n(s.minN) && (m.n || 0) < s.minN;
    return '<h4 class="ed-h4">Expected against actual</h4>' + (rows.length ? '<table class="ed-table" data-nosort><thead><tr><th>Event</th><th>Days</th><th>Expected</th><th>Actual</th><th>Stayed inside</th><th>Average miss</th></tr></thead><tbody>' + rows.map(function(r){
      var x = r[1];
      return '<tr><td' + (r[2] ? ' class="ed-sub"' : '') + '>' + esc(r[0]) + '</td><td>' + esc(x.n) + '</td><td>±' + esc(x.expectedPct) + '%</td><td>±' + esc(x.actualPct) + '%</td><td>' + esc(x.insidePct) + '%</td><td>' + esc(x.missPct) + ' points</td></tr>';
    }).join('') + '</tbody></table>' : '<p class="hint">Fills as events pass.</p>') +
      (a && a.n ? '<p class="hint">On ' + esc(a.n) + ' day' + (a.n === 1 ? '' : 's') + ' the expected move missed by ' + esc(a.missPct) + ' points on average, and the fixed past average by ' + esc(a.fixedMissPct) + '.' + (b && b.n ? ' On the ' + esc(b.n) + ' read from one-day options they missed by ' + esc(b.missPct) + ', and the average scaled by the VIX by ' + esc(b.scaledMissPct) + '.' : '') + '</p>' : '') +
      '<p class="hint">Expected is an average size, so about 6 in 10 days should stay inside it.' + (few ? ' Under ' + esc(s.minN) + ' days is too few to judge.' : '') + ' In our test on 142 past days one-day options were not clearly better than the past average scaled by the VIX. Nothing trades on this.</p>';
  }
  // Share unlocks from a prospectus table (lib/market-dates.mjs): a list,
  // not a card. The engines hold back new longs on a big one (Owner Settings,
  // Strategy engines, ENGINES_UNLOCK_GATE).
  function sharesTxt(v){ return !n(v) ? '—' : v >= 1e9 ? (Math.round(v / 1e8) / 10) + 'B' : Math.round(v / 1e6) + 'M'; }
  function unlocksHtml(){
    var u = desk.unlocks || [];
    if (!u.length) return '';
    return '<h4 class="ed-h4">Share unlocks</h4><table class="ed-table" data-nosort><thead><tr><th>Stock</th><th>From</th><th>Up to</th><th>Of shares already trading</th><th>Rule</th></tr></thead><tbody>' + u.map(function(r){
      return '<tr><td>' + esc(r.sym) + (r.held ? ' <span class="os-muted">held</span>' : '') + '</td><td>' + esc(r.date) + (r.estimate ? ' <span class="os-muted">estimate</span>' : '') + ' <span class="os-muted">in ' + esc(r.daysOut) + 'd</span></td><td>' + sharesTxt(r.shares) + '</td><td>' + (n(r.pctOfFloat) ? r.pctOfFloat + '% of ' + sharesTxt(r.floatBefore) : '—') + '</td><td>' + esc(r.rule || '') + (r.sourceUrl && String(r.sourceUrl).indexOf('https://') === 0 ? ' <a href="' + esc(r.sourceUrl) + '" target="_blank" rel="noopener">prospectus</a>' : '') + '</td></tr>';
    }).join('') + '</tbody></table><p class="hint">Up to: a ceiling, holders may sell less, and the underwriters may release shares early.</p>';
  }
  function render(){
    var root = document.getElementById('event-desk-root');
    if (!root) return;
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (error) { root.innerHTML = '<p class="hint">' + esc(error) + '</p>'; return; }
    if (!desk) { root.innerHTML = '<p class="hint">' + (loading ? 'Loading the event desk…' : '') + '</p>'; return; }
    root.innerHTML = '<h4 class="ed-h4">Next two weeks</h4>' + cardsHtml() + unlocksHtml() + '<h4 class="ed-h4">Suggestions</h4>' + suggestHtml() + '<h4 class="ed-h4">Journal</h4>' + journalHtml() + scoreHtml() +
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
        decisions = x.j.decisions || {}; msg = act === 'approve' ? 'Approved. An engine idea trades on paper at the engine’s next run; a hand-placed one is yours to place.' : act === 'skip' ? 'Skipped. No engine trades it; it is still scored.' : 'Choice cleared.';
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
.ed-who { margin: 4px 0; font-size: 13px; }
.ed-act { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.ed-table td.ed-sub { padding-left: 22px; }
.ed-foot { font-size: 12px; margin-top: 10px; }
@media (max-width: 640px) { .ed-table { display: block; overflow-x: auto; } }
`;
