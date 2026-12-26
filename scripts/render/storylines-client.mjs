// Company storylines section on Open picks (Owner · Trades, 2026-12-22,
// lib/news-storylines.mjs): each company's running story with its status and
// severity, the figures people argue over with who said them, the next dates,
// the facts newer news has overturned, and, when NEWS_STORIES_IN_TEXT is off,
// what the news paragraph leaves out because only a stored story reports it
// (lib/news-public-text.mjs). Reads news-storylines.json (Owner-only). Display only: nothing here changes a pick or a trade.
// Serialized into app.js with toString(): ES5 only, self-contained.

export function storylinesSection() {
  return `<section class="card" id="storylines-section" data-owner-only>
    <header class="card-header"><h2 class="card-title">Company storylines</h2></header>
    <p class="hint">Owner only. One running story per company: its news events and stories joined across days by subject. Status and severity are rules; once a day Sonnet reads up to three serious ones for the figures being argued over and the next dates, and every quote is checked against its story. A major story that is getting worse holds the engines back from new longs on the name; a serious one halves them. No grade or Top Pick reads this yet.</p>
    <div id="storylines-root" aria-live="polite"></div>
  </section>`;
}

export function storylinesClient(window, document, ctx) {
  var file = null, error = '', loading = false, generation = 0, view = 'serious';
  var STATUS = { escalating: 'Getting worse', developing: 'Open', settled: 'Settled' };
  var SEVERITY = { 1: 'Minor', 2: 'Serious', 3: 'Major' };
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function day(v){
    var t = Date.parse(String(v || '').length === 10 ? v + 'T12:00:00Z' : v || '');
    if (!isFinite(t)) return '—';
    try { return new Date(t).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' }); } catch (e) { return String(v).slice(0, 10); }
  }
  function stamp(v){
    var t = Date.parse(v || '');
    if (!isFinite(t)) return '—';
    try { return new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'; } catch (e) { return esc(v); }
  }
  function statusText(l){ return l.status === 'escalating' && !(l.dir < 0) ? 'Moving fast' : STATUS[l.status] || l.status; }
  // What the status rests on (statusWhy in lib/news-storylines.mjs), and which
  // way a story points: the newest one can be good news on a matter that has
  // been getting worse.
  function whyOf(l){
    if (l.rule && l.status !== l.rule.status) return l.read && l.read.statusTitle || '';
    var t = (l.threads || []).filter(function(x){ return x.subject === l.lead; })[0];
    return t && t.why || '';
  }
  function newestDir(l){
    var t = (l.threads || []).filter(function(x){ return x.subject === l.lead; })[0];
    return t && t.items && t.items[0] && t.items[0].dir || 0;
  }
  function dirTag(d){ return d > 0 ? ' <span class="sl-tag sl-good">Good news</span>' : d < 0 ? ' <span class="sl-tag sl-bad">Bad news</span>' : ''; }
  function rows(){
    var lines = file && file.lines || {}, out = [];
    Object.keys(lines).forEach(function(k){ if (lines[k] && lines[k].status) out.push(lines[k]); });
    var rank = { escalating: 2, developing: 1, settled: 0 };
    out.sort(function(a, b){ return (b.status === 'settled' ? 0 : b.severity * 2 + rank[b.status]) - (a.status === 'settled' ? 0 : a.severity * 2 + rank[a.status]) || String(b.lastAt).localeCompare(String(a.lastAt)); });
    return out;
  }
  function pick(all){
    if (view === 'serious') return all.filter(function(l){ return l.status !== 'settled' && l.severity >= 2; });
    if (view === 'open') return all.filter(function(l){ return l.status !== 'settled'; });
    return all;
  }
  function source(x){ return '<span class="os-muted">' + esc(x.src || 'source not named') + (x.at ? ', ' + day(x.at) : '') + '</span>'; }
  function lineHtml(l){
    var r = l.read || null, old = r && l.by !== 'read' && r.status && r.status !== l.status;
    var threads = (l.threads || []).map(function(t){
      return '<li><b>' + esc(t.label) + '</b> <span class="os-muted">' + esc(STATUS[t.status] || t.status) + ' · ' + esc(SEVERITY[t.severity] || '') + ' · since ' + day(t.openedAt) + '</span>' + (t.why && t.subject !== l.lead ? '<div class="os-muted">Why ' + esc((STATUS[t.status] || t.status).toLowerCase()) + ': ' + esc(t.why) + '</div>' : '') + '<ul class="sl-items">' + (t.items || []).slice(0, 4).map(function(x){
        return '<li>' + esc(x.title) + dirTag(x.dir) + ' ' + source(x) + '</li>';
      }).join('') + '</ul></li>';
    }).join('');
    var why = whyOf(l), turn = l.status === 'escalating' && l.dir < 0 && newestDir(l) > 0;
    var numbers = r && r.numbers && r.numbers.length ? '<h5 class="sl-h5">Figures being argued over</h5><ul class="sl-items">' + r.numbers.map(function(x){
      return '<li><b>' + esc(x.value) + '</b> ' + esc(x.what) + (x.who ? ' <span class="os-muted">per ' + esc(x.who) + '</span>' : '') + '<br><span class="sl-quote">“' + esc(x.quote) + '”</span> ' + source(x) + '</li>';
    }).join('') + '</ul>' : '';
    var today = new Date().toISOString().slice(0, 10);
    var ahead = (r && r.next || []).filter(function(x){ return x.date >= today; });
    var next = ahead.length ? '<h5 class="sl-h5">Next dates</h5><ul class="sl-items">' + ahead.map(function(x){ return '<li><b>' + day(x.date) + '</b> ' + esc(x.what) + ' ' + source(x) + '</li>'; }).join('') + '</ul>' : '';
    return '<details class="sl-line sl-' + esc(l.status) + '"><summary><span class="sl-sym">' + esc(l.sym) + '</span><span class="sl-tag sl-sev' + esc(l.severity) + '">' + esc(SEVERITY[l.severity] || '') + '</span><span class="sl-tag">' + esc(statusText(l)) + '</span>' + (turn ? '<span class="sl-tag sl-good">Newest story is good news</span>' : '') + '<span class="sl-title"><b>' + esc(l.label) + ':</b> ' + esc(l.title) + '</span><span class="os-muted sl-when">' + day(l.lastAt) + '</span></summary>' +
      (r && r.summary ? '<p class="sl-sum">' + esc(r.summary) + ' <span class="os-muted">Read by Sonnet on ' + day(r.on) + (old ? '; the rules have moved it since' : '') + '.</span></p>' : '') +
      (why ? '<p class="sl-why"><b>Why ' + esc(statusText(l).toLowerCase()) + ':</b> ' + esc(why) + '</p>' : '') +
      numbers + next + '<h5 class="sl-h5">Threads</h5><ul class="sl-items sl-threads">' + threads + '</ul></details>';
  }
  function correctionsHtml(){
    var c = file.corrections || {}, list = [];
    Object.keys(c).forEach(function(s){ (c[s] || []).forEach(function(x){ list.push(x); }); });
    if (!list.length) return '<p class="hint">None yet. The stock news read checks its older facts against newer stories and filings on every read.</p>';
    list.sort(function(a, b){ return String(b.at).localeCompare(String(a.at)); });
    return '<ul class="sl-items">' + list.slice(0, 12).map(function(x){
      return '<li><b>' + esc(x.sym) + '</b> <s>' + esc(x.fact) + '</s> Now: ' + esc(x.now) + ' <span class="os-muted">' + esc(x.by && x.by.title) + ', ' + day(x.by && x.by.at) + '</span></li>';
    }).join('') + '</ul>';
  }
  function notesHtml(){
    var n = file.notes || {}, list = Object.keys(n).filter(function(s){ return n[s] && n[s].text; });
    if (!list.length) return '';
    list.sort(function(a, b){ return String(n[b].at).localeCompare(String(n[a].at)) || a.localeCompare(b); });
    var item = function(s){ return '<li><b>' + esc(s) + '</b> ' + esc(n[s].text) + ' <span class="os-muted">read ' + stamp(n[s].at) + '</span></li>'; };
    return '<h4 class="ed-h4">Kept out of the news paragraph</h4><p class="hint">Facts only Alpaca stories report. The stock news read used them for its tone, but its paragraph does not state them (a switch in Owner Settings).</p>' +
      '<ul class="sl-items">' + list.slice(0, 12).map(item).join('') + '</ul>' +
      (list.length > 12 ? '<details class="sl-more"><summary>' + (list.length - 12) + ' more</summary><ul class="sl-items">' + list.slice(12).map(item).join('') + '</ul></details>' : '');
  }
  function measureHtml(){
    var m = file.measure;
    if (!m || !m.pass) return '';
    var v = m.verdict, days = m.pass.days, wait = days ? ' Judged once, when they span ' + esc(days) + ' trading days (' + esc(m.days || 0) + ' so far).' : ' Still collecting.';
    var word = v ? 'Judged ' + esc(v.on) + ': the bar was ' + (v.verdict === 'pass' ? '' : 'not ') + 'met.' + (m.status === 'watch' ? ' Newer stories are worth watching.' : '') : (m.status === 'watch' ? 'Worth watching.' : '') + wait;
    return '<p class="os-muted sl-foot">Record toward grade use: ' + esc(m.n) + ' of ' + esc(m.pass.n) + ' scored' + (typeof m.mean === 'number' ? ', average ' + (m.mean > 0 ? '+' : '') + esc(m.mean) + '% over ' + esc(m.pass.horizon) + ' sessions after the market and the sector' : '') + '. ' + word.trim() + '</p>';
  }
  function render(){
    var root = document.getElementById('storylines-root');
    if (!root) return;
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (error) { root.innerHTML = '<p class="hint">' + esc(error) + '</p>'; return; }
    if (!file) { root.innerHTML = '<p class="hint">' + (loading ? 'Loading the storylines…' : '') + '</p>'; return; }
    var all = rows(), list = pick(all);
    var tabs = [['serious', 'Serious'], ['open', 'All open'], ['all', 'With settled']].map(function(t){
      var n = t[0] === 'serious' ? all.filter(function(l){ return l.status !== 'settled' && l.severity >= 2; }).length : t[0] === 'open' ? all.filter(function(l){ return l.status !== 'settled'; }).length : all.length;
      return '<button type="button" data-sl-view="' + t[0] + '" aria-pressed="' + (view === t[0]) + '">' + t[1] + ' (' + n + ')</button>';
    }).join('');
    root.innerHTML = '<div class="sl-tabs" role="group" aria-label="Which storylines">' + tabs + '</div>' +
      (list.length ? list.map(lineHtml).join('') : '<p class="hint">' + (all.length ? 'No storyline here right now.' : 'No storylines yet. They appear after the next site build.') + '</p>') +
      '<h4 class="ed-h4">Facts newer news has overturned</h4>' + correctionsHtml() +
      notesHtml() + measureHtml() +
      '<p class="os-muted sl-foot">Built ' + stamp(file.updatedAt) + '.</p>';
  }
  document.addEventListener('click', function(ev){
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-sl-view]') : null;
    if (!b || !ctx.owner()) return;
    view = b.getAttribute('data-sl-view'); render();
    var again = document.querySelector('[data-sl-view="' + view + '"]'); if (again) again.focus();
  });
  function load(){
    if (!ctx.owner()) { render(); return; }
    if (loading) return;
    var gen = ++generation;
    loading = true; error = ''; render();
    ctx.fetchData('news-storylines.json').then(function(d){ if (gen === generation) file = d || null; }).catch(function(){ if (gen === generation) error = 'No storylines yet. They appear after the next site build.'; })
      .then(function(){ if (gen !== generation) return; loading = false; render(); })
      .catch(function(){ file = null; error = 'The storylines could not be shown.'; render(); });
  }
  function reset(){ generation++; file = null; error = ''; loading = false; view = 'serious'; var root = document.getElementById('storylines-root'); if (root) root.innerHTML = ''; }
  return { load: load, reset: reset };
}

export const storylinesCss = `
#storylines-section { max-width: 1080px; }
.sl-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
.sl-tabs button { padding: 8px 12px; border: 1px solid var(--border); border-radius: 6px; background: transparent; color: var(--muted); font: 500 12px/1.4 var(--font-sans); cursor: pointer; }
.sl-tabs button[aria-pressed="true"] { background: var(--surface-2); color: var(--text-strong); border-color: var(--accent); }
.sl-line { border: 1px solid var(--border); border-radius: 10px; padding: 8px 12px; margin: 8px 0; }
.sl-line summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; cursor: pointer; font-size: 13px; line-height: 1.45; min-height: 24px; }
.sl-sym { font-weight: 700; min-width: 48px; }
.sl-title { flex: 1 1 260px; min-width: 0; overflow-wrap: anywhere; }
.sl-when { font-size: 12px; white-space: nowrap; }
.sl-tag { display: inline-block; padding: 1px 6px; border-radius: 6px; border: 1px solid var(--border); font-size: 11px; color: var(--muted); white-space: nowrap; }
.sl-escalating .sl-tag.sl-sev3, .sl-escalating .sl-tag.sl-sev2 { color: var(--neg, #c0392b); border-color: currentColor; }
.sl-tag.sl-good { color: var(--pos, #1e8449); border-color: currentColor; }
.sl-tag.sl-bad { color: var(--neg, #c0392b); border-color: currentColor; }
.sl-why { font-size: 13px; line-height: 1.5; margin: 8px 0; max-width: 760px; overflow-wrap: anywhere; }
.sl-sum { font-size: 13px; line-height: 1.5; margin: 8px 0; max-width: 760px; }
.sl-h5 { font: 600 12px/1.3 var(--font-sans); margin: 10px 0 4px; }
.sl-items { margin: 4px 0 8px 18px; padding: 0; font-size: 13px; line-height: 1.45; }
.sl-items li { margin: 3px 0; overflow-wrap: anywhere; }
.sl-quote { color: var(--muted); }
.sl-more summary { cursor: pointer; font-size: 13px; min-height: 24px; }
.sl-foot { font-size: 12px; margin-top: 10px; }
`;
