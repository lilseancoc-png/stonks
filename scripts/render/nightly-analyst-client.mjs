// "Nightly analyst" Owner page (Owner · Desk → Owner brief → Nightly analyst,
// 2026-12-22, docs/nightly-analyst.md). Shows the note the nightly AI analyst
// writes each trading evening (lib/nightly-analyst.mjs): a headline, a short
// summary, 3-5 findings and 3-5 charts whose series the AI computed with code
// over the day's records. Reads nightly-analyst.json (Owner-only). Display
// only: nothing here changes a pick, a grade or an engine.
// Serialized into app.js with toString(): ES5 only, self-contained, and no
// backslashes or backticks anywhere in this function (comments included).

export function nightlyAnalystSection() {
  return `<section class="card" id="nightly-analyst-section">
    <header class="card-header"><h2 class="card-title">Nightly analyst</h2></header>
    <p class="hint">Owner only. Each trading evening an AI reads the day's engine and Top Picks trades, the Webull paper fills, the Unified Signal record, the data checks and the AI spend, works the numbers out with code, and writes this short note. It is a report: nothing here changes a pick, a grade or a trade.</p>
    <div id="nightly-analyst-root" aria-live="polite"></div>
  </section>`;
}

export function nightlyAnalystClient(window, document, ctx) {
  var file = null, error = '', loading = false, generation = 0, shown = '';
  var NL = String.fromCharCode(10);
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function day(d){ if (!d) return '—'; try { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return d; } }
  function when(iso){ var ms = Date.parse(iso || ''); if (!isFinite(ms)) return '—'; try { return new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'; } catch (e) { return iso; } }
  function usd(n){ n = Number(n) || 0; return '$' + n.toFixed(2); }
  function fmt(unit){
    return function(v){
      v = Number(v); if (!isFinite(v)) return '—';
      var a = Math.abs(v);
      if (unit === 'usd') return (v < 0 ? '-$' : '$') + (a >= 1000 ? Math.round(a).toLocaleString('en-US') : a.toFixed(a >= 100 ? 0 : 2));
      if (unit === 'pct') return v.toFixed(a >= 100 ? 0 : 1) + '%';
      if (unit === 'count') return Math.round(v).toLocaleString('en-US');
      return a >= 1000 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 100) / 100);
    };
  }
  var SEV = { act: 'Needs a look', watch: 'Watch', info: 'Info' };
  var AREA = { engines: 'Engines', 'top-picks': 'Top Picks', signals: 'Signals', webull: 'Webull fills', data: 'Data', 'ai-spend': 'AI spend', other: 'Other' };
  function shortModel(m){ return /sonnet/.test(m || '') ? 'Sonnet' : /haiku/.test(m || '') ? 'Haiku' : (m || 'AI'); }
  function lineChart(c){
    var xs = [], seen = {};
    c.series.forEach(function(sr){ sr.points.forEach(function(p){ if (!seen[p[0]]) { seen[p[0]] = 1; xs.push(p[0]); } }); });
    if (xs.length < 2) return '';
    var dated = xs.every(function(x){ return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(x); });
    if (dated) xs.sort(); // other labels keep the order the note gave them
    var series = c.series.map(function(sr, i){
      var map = {}; sr.points.forEach(function(p){ map[p[0]] = p[1]; });
      return { name: sr.name, cls: 'ln-s' + i, values: xs.map(function(x){ return Object.prototype.hasOwnProperty.call(map, x) ? map[x] : null; }), dots: xs.length <= 20 };
    });
    var labels = xs.map(function(x){ if (!dated) return x; try { return new Date(x + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return x; } });
    var f = fmt(c.unit);
    // The axis: through zero when a value is negative, from zero when the
    // values are spread out, and around the values when they sit close together
    // (an account value would be a flat line on a zero axis).
    var vals = []; series.forEach(function(sr){ sr.values.forEach(function(v){ if (v != null) vals.push(v); }); });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var o = { labels: labels, series: series, yFmt: f, valueFmt: f, h: 220, ariaLabel: c.title, xEvery: Math.max(1, Math.ceil(xs.length / (window.innerWidth && window.innerWidth < 560 ? 4 : 8))) };
    if (lo < 0) o.zero = true; else if (lo < hi * 0.6) o.yRange = [0, hi * 1.08];
    var svg = ctx.lineSvgHtml(o);
    return svg ? svg + (series.length > 1 ? ctx.lineLegendHtml(series) : '') : '';
  }
  function barChart(c){
    var pts = (c.series[0] || {}).points || [];
    if (!pts.length) return '';
    var max = 0; pts.forEach(function(p){ max = Math.max(max, Math.abs(p[1])); });
    if (!(max > 0)) max = 1;
    var neg = pts.some(function(p){ return p[1] < 0; });
    var f = fmt(c.unit);
    var wide = 0; pts.forEach(function(p){ wide = Math.max(wide, f(p[1]).length); });
    return '<div class="na-bars' + (neg ? ' na-bars-neg' : '') + '" style="--na-v:' + (wide * 0.66).toFixed(2) + 'em" role="list" aria-label="' + esc(c.title) + '">' + pts.map(function(p){
      var w = Math.max(1, Math.round(Math.abs(p[1]) / max * 100));
      var bar = '<span class="na-bar ' + (p[1] < 0 ? 'na-bar-neg' : 'na-bar-pos') + '" style="width:' + (neg ? w / 2 : w) + '%' + (neg ? (p[1] < 0 ? ';margin-left:' + (50 - w / 2) + '%' : ';margin-left:50%') : '') + '"></span>';
      return '<div class="na-bar-row" role="listitem" tabindex="0" data-ch-tip="' + esc(p[0] + NL + f(p[1])) + '"><span class="na-bar-k">' + esc(p[0]) + '</span><span class="na-bar-track">' + bar + '</span><span class="na-bar-v">' + esc(f(p[1])) + '</span></div>';
    }).join('') + '</div>';
  }
  function chartHtml(c){
    var body = c.kind === 'bar' ? barChart(c) : lineChart(c);
    if (!body) return '';
    return '<figure class="na-chart"><figcaption class="na-chart-title">' + esc(c.title) + '</figcaption>' + body + (c.note ? '<p class="os-muted na-chart-note">' + esc(c.note) + '</p>' : '') + '</figure>';
  }
  function noteHtml(n){
    var meta = [day(n.date) + ' note', 'written ' + when(n.builtAtIso), shortModel(n.model)];
    if (isFinite(Number(n.usd))) meta.push(usd(n.usd) + ' of AI');
    if (n.codeRuns) meta.push(n.codeRuns + ' code run' + (n.codeRuns === 1 ? '' : 's'));
    var findings = (n.findings || []).map(function(f){
      var sev = SEV[f.severity] ? f.severity : 'info';
      return '<li class="na-finding na-sev-' + sev + '"><div class="na-finding-head"><span class="na-pill na-pill-' + sev + '">' + esc(SEV[sev]) + '</span><span class="na-area">' + esc(AREA[f.area] || 'Other') + '</span></div><div class="na-finding-title">' + esc(f.title) + '</div><p class="na-finding-detail">' + esc(f.detail) + '</p></li>';
    }).join('');
    var charts = (n.charts || []).map(chartHtml).filter(Boolean).join('');
    return '<article class="na-note">' +
      '<h3 class="na-headline">' + esc(n.headline) + '</h3>' +
      '<p class="os-muted na-meta">' + esc(meta.join(' · ')) + '</p>' +
      (n.summary ? '<p class="na-summary">' + esc(n.summary) + '</p>' : '') +
      (findings ? '<h4 class="na-h">Findings</h4><ol class="na-findings">' + findings + '</ol>' : '') +
      (charts ? '<h4 class="na-h">Charts</h4><div class="na-charts">' + charts + '</div>' : '') +
      '</article>';
  }
  function runsHtml(runs){
    if (!runs || !runs.length) return '';
    var rows = runs.slice(0, 14).map(function(r){
      var st = r.status === 'ok' ? 'Written' : r.status === 'over-cap' ? 'Stopped at the cap' : 'Did not finish';
      return '<tr><td>' + esc(day(r.date)) + '</td><td>' + esc(st) + (r.why ? '<div class="os-muted">' + esc(r.why) + '</div>' : '') + '</td><td class="num">' + esc(usd(r.usd)) + '</td><td class="num">' + esc(String(r.turns || 0)) + '</td></tr>';
    }).join('');
    return '<details class="na-runs"><summary>Recent runs</summary><div class="acc-tscroll"><table class="acc-qtable" data-nosort><thead><tr><th scope="col">Night</th><th scope="col">Result</th><th scope="col" class="num">AI cost</th><th scope="col" class="num">Requests</th></tr></thead><tbody>' + rows + '</tbody></table></div></details>';
  }
  function render(){
    var root = document.getElementById('nightly-analyst-root');
    if (!root) return;
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (loading && !file) { root.innerHTML = '<p class="os-muted">Loading the latest note…</p>'; return; }
    if (error && !file) { root.innerHTML = '<p class="os-muted">' + esc(error) + '</p><p class="os-toolbar"><button type="button" class="book-more" data-na-refresh>Try again</button></p>'; bind(root); return; }
    var notes = (file && file.notes) || [];
    var last = file && file.lastRun;
    var note = null;
    for (var i = 0; i < notes.length; i++) if (notes[i].date === shown) note = notes[i];
    if (!note) note = notes[0] || null;
    var warn = '';
    if (last && last.status === 'off') {
      warn = '<p class="na-warn">The nightly run is off' + (last.why ? ' (' + esc(last.why) + ')' : '') + '.' + (notes[0] ? ' Showing the last note.' : '') + '</p>';
    } else if (last && last.status !== 'ok' && (!notes[0] || notes[0].date !== last.date)) {
      warn = '<p class="na-warn">The ' + esc(day(last.date)) + ' run did not finish' + (last.why ? ' (' + esc(last.why) + ')' : '') + '.' + (notes[0] ? ' Showing the last note that did.' : '') + '</p>';
    }
    var picker = notes.length > 1 ? '<div class="na-days" role="group" aria-label="Earlier notes">' + notes.map(function(n){
      var on = note && n.date === note.date;
      return '<button type="button" class="na-day' + (on ? ' is-on' : '') + '" data-na-day="' + esc(n.date) + '" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + esc(n.headline) + '">' + esc(day(n.date)) + '</button>';
    }).join('') + '</div>' : '';
    root.innerHTML = warn + picker +
      (note ? noteHtml(note) : '<p class="os-muted">No note yet. The first one is written after the 19:00 ET job on a trading day.</p>') +
      runsHtml(file && file.runs) +
      "<p class='os-muted na-foot'>Written by an AI from the day's records. Its numbers come from code it ran on them, so check one before acting on it. One run a night, with its own spending cap (Owner Settings, AI &amp; cost).</p>" +
      '<p class="os-toolbar"><button type="button" class="book-more" data-na-refresh' + (loading ? ' disabled' : '') + '>' + (loading ? 'Refreshing…' : 'Refresh') + '</button></p>';
    bind(root);
  }
  function bind(root){
    var rf = root.querySelector('[data-na-refresh]'); if (rf) rf.addEventListener('click', function(){ load(true); });
    var days = root.querySelectorAll('[data-na-day]');
    for (var i = 0; i < days.length; i++) days[i].addEventListener('click', function(e){ shown = e.currentTarget.getAttribute('data-na-day') || ''; render(); });
  }
  function load(force){
    if (!ctx.owner() || loading) return;
    if (!force && file && Date.now() - (load.at || 0) < 5 * 60 * 1000) { render(); return; }
    var gen = generation;
    loading = true; error = ''; render();
    ctx.fetchData('nightly-analyst.json').then(function(j){
      if (gen !== generation) return;
      if (!j || !Array.isArray(j.notes)) throw { status: 404 };
      file = j;
    }).catch(function(e){ if (gen === generation) error = e && e.status === 401 ? 'Sign in again to see the note.' : e && e.status === 404 ? 'No note yet. The first one is written after the 19:00 ET job on a trading day.' : 'The note could not be loaded (' + ((e && e.message) || 'no answer') + ').'; })
      .then(function(){ if (gen !== generation) return; loading = false; load.at = Date.now(); render(); });
  }
  function reset(){ generation++; file = null; error = ''; loading = false; shown = ''; load.at = 0; var root = document.getElementById('nightly-analyst-root'); if (root) root.innerHTML = ''; }
  return { load: function(){ load(false); }, reset: reset };
}

export const nightlyAnalystCss = `
#nightly-analyst-section { max-width: 1080px; }
.na-headline { margin: 4px 0 2px; font-size: 20px; line-height: 1.3; color: var(--text-strong); }
.na-meta { margin: 0 0 10px; font-size: 13px; }
.na-summary { margin: 0 0 14px; line-height: 1.55; }
.na-h { margin: 16px 0 8px; font-size: 14px; color: var(--muted-strong); text-transform: none; }
.na-findings { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.na-finding { border: 1px solid var(--border); border-left-width: 4px; border-radius: var(--r-2, 8px); padding: 10px 12px; background: var(--surface); }
.na-sev-act { border-left-color: var(--neg); }
.na-sev-watch { border-left-color: var(--warn); }
.na-sev-info { border-left-color: var(--accent); }
.na-finding-head { display: flex; gap: 8px; align-items: center; margin-bottom: 4px; font-size: 12px; }
.na-pill { display: inline-block; padding: 1px 8px; border-radius: var(--r-pill, 999px); font-weight: 600; background: var(--surface-2); }
.na-pill-act { color: var(--neg); }
.na-pill-watch { color: var(--warn); }
.na-pill-info { color: var(--accent); }
.na-area { color: var(--muted); }
.na-finding-title { font-weight: 600; color: var(--text-strong); }
.na-finding-detail { margin: 4px 0 0; line-height: 1.5; }
.na-charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; }
.na-chart { margin: 0; border: 1px solid var(--border); border-radius: var(--r-2, 8px); padding: 10px 12px; background: var(--surface); min-width: 0; }
.na-chart-title { font-weight: 600; font-size: 14px; margin-bottom: 6px; color: var(--text-strong); }
.na-chart .ln-svg { width: 100%; height: auto; }
.na-chart-note { font-size: 12px; margin: 6px 0 0; }
.na-bars { display: grid; gap: 4px; }
.na-bar-row { display: grid; grid-template-columns: minmax(70px, 34%) 1fr var(--na-v, auto); gap: 8px; align-items: center; font-size: 12px; border-radius: 4px; }
.na-bar-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.na-bar-k { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.na-bar-track { position: relative; height: 12px; background: var(--surface-2); border-radius: 3px; overflow: hidden; }
.na-bar { display: block; height: 100%; border-radius: 3px; }
.na-bar-pos { background: var(--accent); }
.na-bars-neg .na-bar-pos { background: var(--pos); }
.na-bar-neg { background: var(--neg); }
.na-bar-v { font-family: var(--font-mono); font-variant-numeric: tabular-nums; text-align: right; }
.na-days { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; }
.na-day { font: inherit; font-size: 12px; padding: 3px 10px; border: 1px solid var(--border); border-radius: var(--r-pill, 999px); background: var(--surface); color: inherit; cursor: pointer; min-height: 24px; }
.na-day.is-on { border-color: var(--accent); color: var(--accent); font-weight: 600; }
.na-warn { margin: 0 0 12px; padding: 8px 10px; border-radius: var(--r-2, 8px); background: var(--surface-2); border-left: 4px solid var(--warn); }
.na-runs { margin: 14px 0 6px; font-size: 13px; }
.na-runs summary { cursor: pointer; font-weight: 600; }
.na-foot { font-size: 12px; margin-top: 12px; }
@media (max-width: 560px) { .na-charts { grid-template-columns: 1fr; } .na-headline { font-size: 18px; } }
`;
