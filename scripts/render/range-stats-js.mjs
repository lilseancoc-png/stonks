// Range stats for every CHART_KIT time-series chart (2026-12-10).
//
// A chart mounted with opts.stats gets a "Range stats" bar and panel:
//   - drag across the chart (or type From / To, a year such as 2001 is
//     enough) to pick a stretch of time; with nothing picked the stats cover
//     what is in view, so zooming or a range button updates them;
//   - the panel reads change, mean, median, mode, spread, low / high with
//     dates, the middle 80% and where the last value sits, plus a small
//     distribution chart with the mean, median and mode marked;
//   - Mean / Median / Mode buttons draw those levels as lines on the chart;
//   - with several lines on one chart, a table compares them over the same
//     dates.
// opts.shades = [{ from, to, label }] shades stretches of time (recessions)
// on any CHART_KIT chart.
//
// The math is RANGE_STATS (lib/range-stats.mjs, pasted below with
// Function.toString()), the same rule the engines read. ES5, pasted inside the
// app.js IIFE after CHART_KIT; escapeHtml and chHoverAttr come from app.js.

import { rangeStatsFactory } from '../../lib/range-stats.mjs';

export function renderRangeStatsJs() {
  return `
  // One "what did this series do between two dates?" rule (source: lib/range-stats.mjs).
  var RANGE_STATS = (${rangeStatsFactory.toString()})();
  var CHART_STATS = (function(){
    var LINE_DEFS = [
      { key: 'mean', label: 'Mean', style: 0 },
      { key: 'median', label: 'Median', style: 2 },
      { key: 'mode', label: 'Mode', style: 1 }
    ];
    var uid = 0;
    function pad2(n){ return (n < 10 ? '0' : '') + n; }
    // Any lightweight-charts time (string, seconds, business day) -> "YYYY-MM-DD".
    function isoOf(t){
      if (t == null) return null;
      if (typeof t === 'string') return t.slice(0, 10);
      if (typeof t === 'number') return new Date(t * 1000).toISOString().slice(0, 10);
      if (typeof t === 'object' && t.year) return t.year + '-' + pad2(t.month) + '-' + pad2(t.day);
      return null;
    }
    // "2001" -> first or last day of 2001; "2001-06" -> first / last of June.
    function parseEdge(text, end){
      var s = String(text || '').trim();
      var m = /^(\\d{4})(?:[-\\/.](\\d{1,2}))?(?:[-\\/.](\\d{1,2}))?$/.exec(s);
      if (!m) return null;
      var y = +m[1], mo = m[2] ? +m[2] : (end ? 12 : 1), d = m[3] ? +m[3] : null;
      if (mo < 1 || mo > 12) return null;
      if (d == null) d = end ? new Date(Date.UTC(y, mo, 0)).getUTCDate() : 1;
      return y + '-' + pad2(mo) + '-' + pad2(d);
    }
    function monthName(iso, monthly){
      if (!iso) return '';
      var d = new Date(iso + 'T12:00:00Z');
      return d.toLocaleDateString(undefined, monthly ? { month: 'short', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    }
    function num(v){ return typeof v === 'number' && isFinite(v); }
    // Decimals a step needs to print exactly (0.025 -> 3, 2.5 -> 1, 5 -> 0).
    function stepDigits(step){
      for (var d = 0; d < 6; d++){ var x = step * Math.pow(10, d); if (Math.abs(x - Math.round(x)) < 1e-9) return d; }
      return 6;
    }
    function fmtNum(v, d){
      if (!num(v)) return '—';
      var a = Math.abs(v), dd = d != null ? d : (a >= 1000 ? 0 : a >= 100 ? 1 : 2);
      return v.toLocaleString(undefined, { minimumFractionDigits: dd, maximumFractionDigits: dd });
    }
    function attach(ctx){
      var el = ctx.el, canvas = ctx.canvas, chart = ctx.chart, made = ctx.made, opts = ctx.opts, c = ctx.colors;
      var so = opts.stats === true ? {} : (opts.stats || {});
      var id = 'ckst' + (++uid);
      var cands = made.filter(function(m){ return m.def.pane !== 'lower' && m.def.type !== 'histogram' && m.def.stats !== false; });
      var bar = el.querySelector('.ck-stats-bar'), panel = el.querySelector('.ck-stats'), layer = el.querySelector('.ck-st-layer');
      var state = {
        open: !!so.open, idx: Math.max(0, Math.min(cands.length - 1, so.series || 0)),
        sel: null, drag: null, lines: {}, priceLines: [], last: null
      };
      (so.lines || []).forEach(function(k){ state.lines[k] = true; });
      var monthly = !!so.monthly;
      function rowsOf(m){
        return m.api.data().map(function(d){ return { t: isoOf(d.time), v: d.value != null ? d.value : d.close, time: d.time }; }).filter(function(r){ return r.t && num(r.v); });
      }
      var rowCache = cands.map(rowsOf);
      function fmtFor(m){
        if (m && m.def && typeof m.def.format === 'function') return function(v){ return num(v) ? m.def.format(v) : '—'; };
        if (typeof opts.format === 'function') return function(v){ return num(v) ? opts.format(v) : '—'; };
        return function(v){ return num(v) ? (opts.prefix || '') + fmtNum(v, opts.decimals) + (opts.percent ? '%' : '') + (opts.suffix || '') : '—'; };
      }
      // Change in the series' own unit: points for rates and spreads
      // (so.points, or a series' own def.points), percent for prices.
      function ptsOf(m){ return m && m.def && m.def.points != null ? !!m.def.points : !!so.points; }
      function ratioOf(m){ return m && m.def && m.def.ratio != null ? !!m.def.ratio : !!so.ratio; }
      function changeHtml(st, m){
        var f = fmtFor(m);
        var parts = [];
        if (ptsOf(m)){
          var bp = Math.round(st.change * 100);
          parts.push('<b class="' + (st.change > 0 ? 'is-up' : st.change < 0 ? 'is-down' : '') + '">' + (st.change > 0 ? '+' : st.change < 0 ? '−' : '') + fmtNum(Math.abs(st.change), 2) + ' pts</b>' + (so.bp !== false ? ' <span>(' + (bp > 0 ? '+' : bp < 0 ? '−' : '') + Math.abs(bp) + ' bp)</span>' : ''));
        } else if (st.changePct != null && so.pct !== false && !(m && m.def && m.def.pct === false)){
          parts.push('<b class="' + (st.changePct > 0 ? 'is-up' : st.changePct < 0 ? 'is-down' : '') + '">' + (st.changePct > 0 ? '+' : st.changePct < 0 ? '−' : '') + fmtNum(Math.abs(st.changePct), 1) + '%</b>');
          if (st.cagr != null) parts.push('<span>' + (st.cagr > 0 ? '+' : st.cagr < 0 ? '−' : '') + fmtNum(Math.abs(st.cagr), 1) + '% a year</span>');
        } else parts.push('<b class="' + (st.change > 0 ? 'is-up' : st.change < 0 ? 'is-down' : '') + '">' + (st.change > 0 ? '+' : st.change < 0 ? '−' : '') + escapeHtml(f(Math.abs(st.change))) + '</b>');
        return parts.join(' ');
      }
      function tile(label, value, sub, tip){
        return '<div class="ck-st-tile"' + (tip ? ' title="' + escapeHtml(tip) + '"' : '') + '><dt>' + escapeHtml(label) + '</dt><dd>' + value + (sub ? '<small>' + sub + '</small>' : '') + '</dd></div>';
      }
      // Bars of the distribution with the mean, median, mode and last value marked.
      function histHtml(st, m){
        var h = st.histogram || [];
        if (h.length < 2) return '';
        var W = 320, H = 96, L = 4, R = 4, T = 6, B = 18;
        var lo = h[0].lo, hi = h[h.length - 1].hi, span = hi - lo || 1, maxN = 0;
        h.forEach(function(b){ if (b.n > maxN) maxN = b.n; });
        var x = function(v){ return L + (v - lo) / span * (W - L - R); };
        var bw = (W - L - R) / h.length, f = fmtFor(m);
        var bars = '', pts = [];
        h.forEach(function(b, i){
          var bh = maxN ? b.n / maxN * (H - T - B) : 0, bx = L + i * bw;
          bars += '<rect class="ck-st-bar" x="' + (bx + 0.5).toFixed(1) + '" y="' + (H - B - bh).toFixed(1) + '" width="' + Math.max(1, bw - 1).toFixed(1) + '" height="' + bh.toFixed(1) + '"/>';
          pts.push({ x: bx + bw / 2, y: H - B - bh, label: f(b.lo) + ' to ' + f(b.hi) + '\\n' + b.n + ' of ' + st.n + ' (' + Math.round(b.n / st.n * 100) + '%)' });
        });
        var mark = function(v, cls, label){
          if (!num(v)) return '';
          var mx = x(v).toFixed(1);
          return '<line class="ck-st-mark ' + cls + '" x1="' + mx + '" x2="' + mx + '" y1="' + T + '" y2="' + (H - B) + '"><title>' + escapeHtml(label + ' ' + f(v)) + '</title></line>';
        };
        var axis = '<text x="' + L + '" y="' + (H - 4) + '">' + escapeHtml(f(lo)) + '</text><text x="' + (W - R) + '" y="' + (H - 4) + '" text-anchor="end">' + escapeHtml(f(hi)) + '</text>';
        return '<figure class="ck-st-hist"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + escapeHtml('How often each level occurred, ' + st.n + ' readings') + '"' + (typeof chHoverAttr === 'function' ? chHoverAttr(pts) : '') + '>' + bars +
          mark(st.mean, 'is-mean', 'Mean') + mark(st.median, 'is-median', 'Median') + mark(st.mode && st.mode.value, 'is-mode', 'Mode') + mark(st.last.v, 'is-last', 'Last') + axis + '</svg>' +
          '<figcaption><span class="ck-st-key is-mean">Mean</span><span class="ck-st-key is-median">Median</span><span class="ck-st-key is-mode">Mode</span><span class="ck-st-key is-last">Last in range</span></figcaption></figure>';
      }
      function compareHtml(range){
        if (cands.length < 2) return '';
        var rows = '';
        cands.forEach(function(m, i){
          var st = RANGE_STATS.stats(rowCache[i], { from: range.from, to: range.to, ratio: ratioOf(m) });
          if (!st.n) return;
          var f = fmtFor(m);
          rows += '<tr' + (i === state.idx ? ' class="is-on"' : '') + '><th scope="row"><i style="background:' + m.color + '"></i>' + escapeHtml(m.def.name || m.def.short || ('Line ' + (i + 1))) + '</th>' +
            '<td>' + escapeHtml(f(st.first.v)) + ' → ' + escapeHtml(f(st.last.v)) + '</td><td>' + changeHtml(st, m) + '</td><td>' + escapeHtml(f(st.mean)) + '</td><td>' + escapeHtml(f(st.median)) + '</td><td>' + escapeHtml(f(st.min.v)) + ' – ' + escapeHtml(f(st.max.v)) + '</td></tr>';
        });
        if (!rows) return '';
        return '<div class="ck-st-cmp-wrap"><table class="ck-st-cmp" data-nosort><caption>Every line over the same dates</caption><thead><tr><th scope="col">Line</th><th scope="col">Start → end</th><th scope="col">Change</th><th scope="col">Mean</th><th scope="col">Median</th><th scope="col">Low – high</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
      }
      function basis(){
        if (state.sel) return { from: state.sel.from, to: state.sel.to, kind: 'sel' };
        var vr = null;
        try { vr = chart.timeScale().getVisibleRange(); } catch (_) {}
        if (vr && vr.from != null) return { from: isoOf(vr.from), to: isoOf(vr.to), kind: 'view' };
        return { from: null, to: null, kind: 'all' };
      }
      function clearPriceLines(){
        state.priceLines.forEach(function(p){ try { p.api.removePriceLine(p.line); } catch (_) {} });
        state.priceLines = [];
      }
      function drawPriceLines(st, m){
        clearPriceLines();
        if (!st || !st.n || !m) return;
        var f = fmtFor(m);
        LINE_DEFS.forEach(function(d){
          if (!state.lines[d.key]) return;
          var v = d.key === 'mode' ? (st.mode && st.mode.value) : st[d.key];
          if (!num(v)) return;
          var col = d.key === 'mean' ? c.strong : d.key === 'median' ? c.accent : '#14b8a6';
          var line = m.api.createPriceLine({ price: v, color: col, lineWidth: 1, lineStyle: d.style, axisLabelVisible: true, title: d.label + ' ' + f(v) });
          state.priceLines.push({ api: m.api, line: line });
        });
      }
      function render(){
        var m = cands[state.idx];
        var anyLine = !!(state.lines.mean || state.lines.median || state.lines.mode);
        if (!panel || !m || (!state.open && !anyLine)){
          clearPriceLines(); paintLayer();
          if (panel){ panel.hidden = true; panel.innerHTML = ''; }
          return;
        }
        var b = basis();
        var st = RANGE_STATS.stats(rowCache[state.idx], { from: b.from, to: b.to, modeStep: so.modeStep, ratio: ratioOf(m) });
        state.last = st;
        drawPriceLines(st, m);
        paintLayer();
        if (!state.open){ panel.hidden = true; return; }
        panel.hidden = false;
        if (!st.n){ panel.innerHTML = '<p class="ck-st-empty">No readings in this range. Pick a wider one.</p>'; return; }
        var f = fmtFor(m);
        var unitWord = so.unitWord || (monthly ? 'months' : 'readings');
        var head = '<p class="ck-st-head"><b>' + (b.kind === 'sel' ? 'Selected' : b.kind === 'view' ? 'In view' : 'All') + ':</b> ' + escapeHtml(monthName(st.from, monthly)) + ' to ' + escapeHtml(monthName(st.to, monthly)) +
          ' <span>· ' + (st.years != null ? fmtNum(st.years, st.years >= 10 ? 0 : 1) + ' years · ' : '') + st.n.toLocaleString() + ' ' + escapeHtml(unitWord) + (cands.length > 1 ? ' · ' + escapeHtml(m.def.name || '') : '') + '</span>' +
          (b.kind !== 'sel' ? ' <span class="ck-st-hint">Drag across the chart or type years to pick a range.</span>' : '') + '</p>';
        var modeSub = st.mode ? escapeHtml('Most common level, rounded to ' + fmtNum(st.mode.step, stepDigits(st.mode.step)) + (ptsOf(m) ? ' pts' : '') + '; ' + Math.round(st.mode.share * 100) + '% of ' + unitWord) : '';
        var pctl = st.lastPercentile != null ? Math.round(st.lastPercentile) : null;
        var tiles =
          tile('Start → end', escapeHtml(f(st.first.v)) + ' → ' + escapeHtml(f(st.last.v)), escapeHtml(monthName(st.first.t, monthly) + ' → ' + monthName(st.last.t, monthly))) +
          tile('Change', changeHtml(st, m), ptsOf(m) && so.bp !== false && st.changePct != null ? escapeHtml((st.changePct > 0 ? '+' : st.changePct < 0 ? '−' : '') + fmtNum(Math.abs(st.changePct), 0) + '% of the start level') : '') +
          tile('Mean', escapeHtml(f(st.mean)), escapeHtml('Above it ' + Math.round(st.aboveMeanShare * 100) + '% of the time'), 'The average of every reading in the range') +
          tile('Median', escapeHtml(f(st.median)), 'Half the readings above, half below', 'The middle reading; less pulled by spikes than the mean') +
          tile('Mode', escapeHtml(st.mode ? f(st.mode.value) : '—'), modeSub, 'The level the series sat at most often, after rounding') +
          tile('Spread (1 std dev)', escapeHtml(st.stdev != null ? (ptsOf(m) ? fmtNum(st.stdev, 2) + ' pts' : f(st.stdev)) : '—'), escapeHtml('Middle 80%: ' + f(st.p10) + ' to ' + f(st.p90))) +
          tile('Low', escapeHtml(f(st.min.v)), escapeHtml(monthName(st.min.t, monthly))) +
          tile('High', escapeHtml(f(st.max.v)), escapeHtml(monthName(st.max.t, monthly))) +
          tile('Last vs the range', pctl == null ? '—' : pctl + (pctl % 10 === 1 && pctl !== 11 ? 'st' : pctl % 10 === 2 && pctl !== 12 ? 'nd' : pctl % 10 === 3 && pctl !== 13 ? 'rd' : 'th') + ' percentile', escapeHtml(st.lastZ != null ? (st.lastZ >= 0 ? '+' : '−') + fmtNum(Math.abs(st.lastZ), 1) + ' std dev from the mean' : ''), 'Where the last reading in the range sits among all readings in it');
        panel.innerHTML = head + '<div class="ck-st-body"><dl class="ck-st-grid">' + tiles + '</dl>' + histHtml(st, m) + '</div>' + compareHtml({ from: st.from, to: st.to }) +
          (typeof so.note === 'string' ? '<p class="ck-st-note">' + escapeHtml(so.note) + '</p>' : '');
      }
      var timer = null;
      function schedule(){ if (timer) return; timer = setTimeout(function(){ timer = null; render(); }, 60); }
      // Shades (recessions) and the picked range, drawn as boxes over the chart.
      var shades = (opts.shades || []).filter(function(s){ return s && s.from && s.to; });
      function xOf(iso, edge){
        var rows = rowCache[0] && rowCache[0].length ? rowCache[0] : (cands[0] ? rowsOf(cands[0]) : []);
        if (!rows.length) return null;
        // Snap to the first reading on or after (start) / on or before (end).
        var pick = null;
        if (edge === 'end'){ for (var i = rows.length - 1; i >= 0; i--) if (rows[i].t <= iso){ pick = rows[i]; break; } }
        else { for (var j = 0; j < rows.length; j++) if (rows[j].t >= iso){ pick = rows[j]; break; } }
        if (!pick) return null;
        var x = chart.timeScale().timeToCoordinate(pick.time);
        return x == null ? null : x;
      }
      function box(x1, x2, cls, title){
        var w = canvas.clientWidth || 0;
        if (x1 == null || x2 == null) return '';
        var a = Math.max(0, Math.min(x1, x2)), b = Math.min(w, Math.max(x1, x2));
        if (b <= 0 || a >= w || b - a < 0.5) return b - a >= 0 && cls === 'ck-st-sel' && b > 0 && a < w ? '<div class="' + cls + '" style="left:' + a.toFixed(1) + 'px;width:2px"></div>' : '';
        return '<div class="' + cls + '" style="left:' + a.toFixed(1) + 'px;width:' + (b - a).toFixed(1) + 'px"' + (title ? ' title="' + escapeHtml(title) + '"' : '') + '></div>';
      }
      function paintLayer(){
        if (!layer) return;
        var html = '';
        shades.forEach(function(s){ html += box(xOf(s.from, 'start'), xOf(s.to, 'end'), 'ck-st-shade', s.label || ''); });
        var sel = state.drag || state.sel;
        if (sel) html += box(xOf(sel.from, 'start'), xOf(sel.to, 'end'), 'ck-st-sel');
        layer.innerHTML = html;
      }
      // The reading nearest a pointer position.
      function isoAt(clientX){
        var rect = canvas.getBoundingClientRect(), x = clientX - rect.left;
        var rows = rowCache[state.idx] || [], best = null, dist = Infinity;
        for (var i = 0; i < rows.length; i++){
          var rx = chart.timeScale().timeToCoordinate(rows[i].time);
          if (rx == null) continue;
          var d = Math.abs(rx - x);
          if (d < dist){ dist = d; best = rows[i].t; }
        }
        return best;
      }
      function setSel(from, to, fromInputs){
        if (!from || !to){ state.sel = null; }
        else state.sel = from <= to ? { from: from, to: to } : { from: to, to: from };
        if (!fromInputs && bar){
          var fi = bar.querySelector('.ck-st-from'), ti = bar.querySelector('.ck-st-to');
          if (fi) fi.value = state.sel ? (monthly ? state.sel.from.slice(0, 7) : state.sel.from) : '';
          if (ti) ti.value = state.sel ? (monthly ? state.sel.to.slice(0, 7) : state.sel.to) : '';
        }
        var clr = bar && bar.querySelector('.ck-st-clear');
        if (clr) clr.disabled = !state.sel;
        render();
        if (typeof so.onSelect === 'function') so.onSelect(state.sel, state.last);
      }
      // Dragging picks a range only while the stats are open, so a closed
      // chart pans exactly as before.
      function setDragMode(on){
        try { chart.applyOptions({ handleScroll: { mouseWheel: false, pressedMouseMove: !on, horzTouchDrag: !on, vertTouchDrag: false } }); } catch (_) {}
        canvas.classList.toggle('is-st-select', !!on);
      }
      canvas.addEventListener('pointerdown', function(e){
        if (!state.open || (e.button != null && e.button !== 0)) return;
        var t = isoAt(e.clientX);
        if (!t) return;
        state.drag = { from: t, to: t, pointerId: e.pointerId, x: e.clientX };
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        paintLayer();
      });
      canvas.addEventListener('pointermove', function(e){
        if (!state.drag || e.pointerId !== state.drag.pointerId) return;
        var t = isoAt(e.clientX);
        if (t && t !== state.drag.to){ state.drag.to = t; paintLayer(); }
      });
      function endDrag(e){
        if (!state.drag || (e && e.pointerId !== state.drag.pointerId)) return;
        var d = state.drag; state.drag = null;
        // A tap (no real drag) keeps the current range; the crosshair still
        // shows that day's values.
        if (Math.abs((e ? e.clientX : d.x) - d.x) < 4 || d.from === d.to){ paintLayer(); return; }
        setSel(d.from, d.to);
      }
      canvas.addEventListener('pointerup', endDrag);
      canvas.addEventListener('pointercancel', function(){ state.drag = null; paintLayer(); });
      // Toolbar
      if (bar){
        var seriesSel = cands.length > 1 ? '<label class="ck-st-field">Stats for <select class="ck-st-series">' + cands.map(function(m, i){ return '<option value="' + i + '"' + (i === state.idx ? ' selected' : '') + '>' + escapeHtml(m.def.name || m.def.short || ('Line ' + (i + 1))) + '</option>'; }).join('') + '</select></label>' : '';
        var lineBtns = '<span class="ck-st-lines" role="group" aria-label="Lines on the chart">' + LINE_DEFS.map(function(d){ return '<button type="button" class="ck-st-line is-' + d.key + '" data-st-line="' + d.key + '" aria-pressed="' + (state.lines[d.key] ? 'true' : 'false') + '">' + d.label + '</button>'; }).join('') + '</span>';
        var ph = monthly ? 'e.g. 2001' : 'e.g. 2024-06';
        bar.innerHTML = '<button type="button" class="ck-st-toggle" aria-expanded="' + (state.open ? 'true' : 'false') + '" aria-controls="' + id + '">Range stats</button>' +
          '<div class="ck-st-tools"' + (state.open ? '' : ' hidden') + '>' + seriesSel + lineBtns +
          '<label class="ck-st-field">From <input class="ck-st-from" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="' + ph + '" size="9"></label>' +
          '<label class="ck-st-field">To <input class="ck-st-to" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="' + ph + '" size="9"></label>' +
          '<button type="button" class="ck-st-clear" disabled>Clear range</button></div>';
        if (panel) panel.id = id;
        var tools = bar.querySelector('.ck-st-tools');
        bar.querySelector('.ck-st-toggle').addEventListener('click', function(){
          state.open = !state.open;
          this.setAttribute('aria-expanded', state.open ? 'true' : 'false');
          tools.hidden = !state.open;
          setDragMode(state.open);
          render();
        });
        var ss = bar.querySelector('.ck-st-series');
        if (ss) ss.addEventListener('change', function(){ state.idx = +ss.value || 0; render(); });
        Array.prototype.forEach.call(bar.querySelectorAll('[data-st-line]'), function(btn){
          btn.addEventListener('click', function(){
            var k = btn.getAttribute('data-st-line');
            state.lines[k] = !state.lines[k];
            btn.setAttribute('aria-pressed', state.lines[k] ? 'true' : 'false');
            render();
          });
        });
        var fi = bar.querySelector('.ck-st-from'), ti = bar.querySelector('.ck-st-to');
        function fromInputs(){
          var a = parseEdge(fi.value, false), b = parseEdge(ti.value, true);
          fi.classList.toggle('is-bad', !!fi.value && !a);
          ti.classList.toggle('is-bad', !!ti.value && !b);
          if (a || b){
            var rows = rowCache[state.idx] || [];
            setSel(a || (rows[0] && rows[0].t), b || (rows.length && rows[rows.length - 1].t), true);
          } else if (!fi.value && !ti.value) setSel(null, null, true);
        }
        fi.addEventListener('change', fromInputs); ti.addEventListener('change', fromInputs);
        [fi, ti].forEach(function(inp){ inp.addEventListener('keydown', function(e){ if (e.key === 'Enter') fromInputs(); }); });
        bar.querySelector('.ck-st-clear').addEventListener('click', function(){ setSel(null, null); });
      }
      try { chart.timeScale().subscribeVisibleLogicalRangeChange(function(){ paintLayer(); if (!state.sel) schedule(); }); } catch (_) {}
      try { if (window.ResizeObserver) new ResizeObserver(function(){ paintLayer(); }).observe(canvas); } catch (_) {}
      setDragMode(state.open);
      if (so.from || so.to) setSel(so.from ? parseEdge(so.from, false) : null, so.to ? parseEdge(so.to, true) : null);
      else render();
      return {
        select: function(from, to){ setSel(from ? parseEdge(from, false) : null, to ? parseEdge(to, true) : null); },
        stats: function(){ return state.last; },
        refresh: function(){ rowCache = cands.map(rowsOf); render(); },
        paint: paintLayer
      };
    }
    return { attach: attach, parseEdge: parseEdge, isoOf: isoOf };
  })();
`;
}
