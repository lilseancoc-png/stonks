// One chart kit for the whole site. Every new time-series chart (stock price,
// rates, event paths, equity curves, compare lines) goes through CHART_KIT so
// they share one look: a crosshair with a value readout, the last value on the
// right axis, range buttons in the same place, a source line in the corner, a
// skeleton while loading and colours read from the site's theme tokens.
//
// The drawing library is TradingView Lightweight Charts (Apache-2.0), vendored
// in js/vendor and loaded on first use, so pages without a chart never fetch
// it and no outside script host is involved. Its small TradingView logo stays
// on (the licence asks for a visible link to tradingview.com).
//
// The returned string is pasted inside the app.js IIFE (ES5, no imports).

export const CHART_LIB = 'js/vendor/lightweight-charts-4.2.3.js';

export function renderChartKitJs() {
  return `
  var CHART_KIT = (function(){
    var LIB = '${CHART_LIB}';
    var libLoad = null;
    var live = [];
    function ready(){
      if (window.LightweightCharts) return Promise.resolve(window.LightweightCharts);
      if (libLoad) return libLoad;
      libLoad = new Promise(function(resolve, reject){
        var s = document.createElement('script');
        // The query string skips a 404 that browsers may still hold under the
        // year-long /js/ cache header (the library was not deployed before 2026-11-18).
        s.src = LIB + '?v=20261118';
        s.async = true;
        s.onload = function(){ window.LightweightCharts ? resolve(window.LightweightCharts) : reject(new Error('Chart tool did not load')); };
        s.onerror = function(){ libLoad = null; reject(new Error('Chart tool did not load')); };
        document.head.appendChild(s);
      });
      return libLoad;
    }
    function cssVar(name, fallback){
      try {
        var v = getComputedStyle(document.documentElement).getPropertyValue(name);
        v = v && v.trim();
        return v || fallback;
      } catch (_) { return fallback; }
    }
    // Colours come from the theme tokens, so light and dark stay in step.
    function colors(){
      var dark = document.documentElement.getAttribute('data-theme') !== 'light';
      return {
        text: cssVar('--muted', dark ? '#a1a1aa' : '#52525b'),
        strong: cssVar('--text', dark ? '#f4f4f5' : '#18181b'),
        grid: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)',
        border: cssVar('--border', dark ? '#27272a' : '#e4e4e7'),
        up: cssVar('--pos', '#16a34a'),
        down: cssVar('--neg', '#dc2626'),
        accent: cssVar('--accent', '#d4a017'),
        surface: cssVar('--surface', dark ? '#111113' : '#ffffff'),
        series: [cssVar('--accent', '#d4a017'), '#3b82f6', '#a855f7', '#14b8a6', '#f97316', '#ec4899'],
        font: cssVar('--font-sans', 'system-ui, sans-serif')
      };
    }
    function withAlpha(color, a){
      var c = String(color || '').trim();
      var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
      if (m){
        var h = m[1].length === 3 ? m[1].replace(/(.)/g, '$1$1') : m[1];
        return 'rgba(' + parseInt(h.slice(0,2),16) + ',' + parseInt(h.slice(2,4),16) + ',' + parseInt(h.slice(4,6),16) + ',' + a + ')';
      }
      var r = /^rgba?\\(([^)]+)\\)$/i.exec(c);
      if (r){ var p = r[1].split(','); return 'rgba(' + p[0] + ',' + p[1] + ',' + p[2] + ',' + a + ')'; }
      return c;
    }
    // No logo on the chart itself: it sat over the oldest bars. The footer on
    // every page carries the TradingView credit and link the license asks for.
    function baseOptions(c, opts){
      return {
        autoSize: true,
        layout: { background: { type: 'solid', color: 'transparent' }, textColor: c.text, fontFamily: c.font, fontSize: 12, attributionLogo: false },
        grid: { vertLines: { visible: false }, horzLines: { color: c.grid } },
        rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: (opts.volume || opts.lowerPane) ? 0.3 : 0.08 } },
        leftPriceScale: { visible: !!opts.leftAxis, borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.08 } },
        timeScale: { borderVisible: false, timeVisible: !!opts.intraday, secondsVisible: false, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true },
        crosshair: { mode: 1, vertLine: { color: withAlpha(c.strong, 0.35), labelBackgroundColor: c.border }, horzLine: { color: withAlpha(c.strong, 0.35), labelBackgroundColor: c.border } },
        handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
        handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: { time: true, price: false } },
        // Per-series formats (two units on one chart) only apply when no
        // chart-wide formatter is set.
        localization: opts.seriesFormats ? {} : { priceFormatter: opts.format || function(v){ return fmtAxis(v, opts); } }
      };
    }
    function fmtAxis(v, opts){
      if (v == null || !isFinite(v)) return '';
      if (opts && opts.percent) return (v > 0 && opts.signed ? '+' : '') + v.toFixed(Math.abs(v) >= 100 ? 0 : (opts.decimals != null ? opts.decimals : 1)) + '%';
      var d = opts && opts.decimals != null ? opts.decimals : (Math.abs(v) >= 1000 ? 0 : 2);
      return (opts && opts.prefix || '') + Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) + (opts && opts.suffix || '');
    }
    // "2026-05-12 09:30" (exchange clock) -> seconds, shown as written.
    function toTime(t){
      if (typeof t === 'number') return t > 1e12 ? Math.floor(t / 1000) : t;
      var s = String(t || '');
      if (/^\\d{4}-\\d{2}-\\d{2}$/.test(s)) return s;
      var m = /^(\\d{4})-(\\d{2})-(\\d{2})[ T](\\d{2}):(\\d{2})/.exec(s);
      if (m) return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000);
      var d = Date.parse(s);
      return isFinite(d) ? Math.floor(d / 1000) : null;
    }
    function timeKey(t){ return typeof t === 'string' ? Date.parse(t + 'T00:00:00Z') / 1000 : t; }
    function clean(points){
      var out = [], seen = {};
      for (var i = 0; i < (points || []).length; i++){
        var p = points[i];
        if (!p) continue;
        var t = toTime(p.time);
        if (t == null) continue;
        var k = String(t);
        var row = { time: t };
        if (p.open != null){
          if (![p.open, p.high, p.low, p.close].every(function(v){ return v != null && isFinite(v); })) continue;
          row.open = +p.open; row.high = +p.high; row.low = +p.low; row.close = +p.close;
        } else {
          if (p.value == null || !isFinite(p.value)) continue;
          row.value = +p.value;
          if (p.color) row.color = p.color;
        }
        if (seen[k] != null) out[seen[k]] = row; else { seen[k] = out.length; out.push(row); }
      }
      out.sort(function(a, b){ return timeKey(a.time) - timeKey(b.time); });
      return out;
    }
    function rangeStart(key, lastKey){
      var d = new Date(lastKey * 1000);
      var day = 86400;
      if (key === '1D') return lastKey - day;
      if (key === '5D') return lastKey - 7 * day;
      if (key === '1M') return lastKey - 31 * day;
      if (key === '3M') return lastKey - 92 * day;
      if (key === '6M') return lastKey - 183 * day;
      if (key === 'YTD') return Date.UTC(d.getUTCFullYear(), 0, 1) / 1000;
      if (key === '1Y') return lastKey - 366 * day;
      if (key === '2Y') return lastKey - 731 * day;
      if (key === '5Y') return lastKey - 1827 * day;
      // Long histories (the Rates page's 1857 series).
      var yrs = /^(\\d+)Y$/.exec(key);
      if (yrs) return Date.UTC(d.getUTCFullYear() - (+yrs[1]), d.getUTCMonth(), d.getUTCDate()) / 1000;
      return null;
    }
    function skeleton(el, height){
      el.classList.add('ck-host');
      el.innerHTML = '<div class="ck-skeleton" style="height:' + (height || 320) + 'px" aria-hidden="true"></div>';
    }
    function emptyState(el, text){
      el.classList.add('ck-host');
      el.innerHTML = '<p class="ck-empty">' + escapeHtml(text || 'No chart data yet.') + '</p>';
    }
    // mount(el, opts) draws a chart into el and returns a handle.
    //   opts.series: [{ name, type: 'area'|'line'|'baseline'|'candles'|'histogram', data: [{time, value} | {time, open, high, low, close}], color }]
    //   opts.volume: [{ time, value, up }]   optional volume bars under the price
    //   opts.ranges: ['1M','3M','6M','YTD','1Y'], opts.range: default range key
    //   opts.height, opts.intraday, opts.percent, opts.signed, opts.decimals, opts.prefix
    //   opts.source: text for the bottom-left corner
    //   opts.markers: [{ time, text, color, position, tip }] on the first series;
    //   series[i].markers on that series. A marker with a tip explains itself:
    //   tipped markers on one bar merge into one dot (with a count), hovering
    //   or tapping that day shows their tips, and opts.markerLegend
    //   ({ one, many }) adds a legend key that opens the full list.
    //   opts.extendRange keeps a series
    //   that runs past the first one in view when a range button is pressed.
    //   opts.bands: [{ value, color, title }] horizontal price lines on the first series
    //   series[i].axis = 'left' puts that line on a left axis; series[i].pane =
    //   'lower' draws it in a short strip under the main chart; series[i].format
    //   formats its axis label and readout.
    //   opts.stats (true or { open, lines: ['mean','median','mode'], points,
    //   ratio, monthly, modeStep, from, to, note, unitWord }) adds the range
    //   stats bar and panel (CHART_STATS); opts.shades: [{ from, to, label }]
    //   shades spans of time; opts.hoverNote(isoDate) adds a legend note.
    function mount(el, opts){
      if (!el) return null;
      opts = opts || {};
      var height = opts.height || 320;
      if (!el.firstChild || !el.querySelector('.ck-canvas')) skeleton(el, height);
      var handle = { el: el, chart: null, series: [], destroyed: false, setRange: function(){}, destroy: function(){ handle.destroyed = true; } };
      var allSeries = (opts.series || []).filter(function(s){ return s && s.data && s.data.length; });
      if (!allSeries.length){ emptyState(el, opts.empty); return handle; }
      // A series can sit on the left axis (two units on one chart, such as a
      // yield and the dollar) or in a short lower pane (a drawdown under an
      // equity curve).
      opts.leftAxis = allSeries.some(function(s){ return s.axis === 'left'; });
      opts.lowerPane = allSeries.some(function(s){ return s.pane === 'lower'; });
      opts.seriesFormats = !opts.format && allSeries.some(function(s){ return typeof s.format === 'function'; });
      ready().then(function(LC){
        if (handle.destroyed) return;
        var c = colors();
        var ranges = opts.ranges || [];
        var html = '';
        if (ranges.length > 1 || opts.legend !== false){
          html += '<div class="ck-top">';
          html += '<div class="ck-legend" aria-live="off"></div>';
          if (ranges.length > 1){
            html += '<div class="ck-ranges" role="group" aria-label="Chart range">' + ranges.map(function(r){
              return '<button type="button" class="ck-range" data-ck-range="' + r + '" aria-pressed="false">' + r + '</button>';
            }).join('') + '</div>';
          }
          html += '</div>';
        }
        // Range stats (scripts/render/range-stats-js.mjs): a bar above the
        // chart, a layer for shaded spans and the picked range, a panel under it.
        if (opts.stats) html += '<div class="ck-stats-bar"></div>';
        html += '<div class="ck-canvas" style="height:' + height + 'px"><div class="ck-mark-tip" role="tooltip" hidden></div>' + ((opts.stats || opts.shades) ? '<div class="ck-st-layer" aria-hidden="true"></div>' : '') + '</div>';
        html += '<ul class="ck-mark-list" hidden></ul>';
        if (opts.stats) html += '<div class="ck-stats" hidden></div>';
        if (opts.source) html += '<p class="ck-source">' + escapeHtml(opts.source) + '</p>';
        el.innerHTML = html;
        var canvas = el.querySelector('.ck-canvas');
        var chart = LC.createChart(canvas, baseOptions(c, opts));
        handle.chart = chart;
        var made = [];
        allSeries.forEach(function(s, i){
          var col = s.color || c.series[i % c.series.length];
          var common = { priceLineVisible: i === 0 && opts.priceLine !== false, lastValueVisible: s.lastValue !== false, title: allSeries.length > 1 ? (s.short || '') : '' };
          if (s.axis === 'left') common.priceScaleId = 'left';
          if (s.pane === 'lower') { common.priceScaleId = 'ck-low'; common.priceLineVisible = false; }
          if (s.format) common.priceFormat = { type: 'custom', minMove: 0.0001, formatter: s.format };
          var series;
          if (s.type === 'candles'){
            series = chart.addCandlestickSeries(Object.assign(common, { upColor: c.up, downColor: c.down, borderVisible: false, wickUpColor: c.up, wickDownColor: c.down }));
          } else if (s.type === 'baseline'){
            // Shaded between zero and the line (a drawdown under an equity curve).
            series = chart.addBaselineSeries(Object.assign(common, { baseValue: { type: 'price', price: 0 }, lineWidth: 1.5,
              topLineColor: col, topFillColor1: withAlpha(col, 0), topFillColor2: withAlpha(col, 0),
              bottomLineColor: col, bottomFillColor1: withAlpha(col, 0.08), bottomFillColor2: withAlpha(col, 0.4) }));
          } else if (s.type === 'histogram'){
            series = chart.addHistogramSeries(Object.assign(common, { color: col, priceLineVisible: false }));
          } else if (s.type === 'line'){
            series = chart.addLineSeries(Object.assign(common, { color: col, lineWidth: s.width || 2, lineStyle: s.dashed ? 2 : 0, crosshairMarkerRadius: 3 }));
          } else {
            series = chart.addAreaSeries(Object.assign(common, { lineColor: col, topColor: withAlpha(col, 0.22), bottomColor: withAlpha(col, 0.0), lineWidth: 2, crosshairMarkerRadius: 3 }));
          }
          series.setData(clean(s.data));
          if (s.pane === 'lower') chart.priceScale('ck-low').applyOptions({ scaleMargins: { top: 0.76, bottom: 0 } });
          made.push({ def: s, api: series, color: col });
        });
        handle.series = made;
        if (opts.volume && opts.volume.length){
          var vol = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'ck-vol', priceLineVisible: false, lastValueVisible: false });
          chart.priceScale('ck-vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
          vol.setData(clean(opts.volume.map(function(v){ return { time: v.time, value: v.value, color: withAlpha(v.up === false ? c.down : c.up, 0.35) }; })));
          handle.volume = vol;
        }
        // A marker dated between two points moves to the next point, so a
        // rule change on a day with no close still shows. opts.markers go on
        // the first series; series[i].markers on that series. Markers with a
        // tip that land on one bar become one dot with a count (they used to
        // stack up the chart), and their tips are kept by bar for the hover
        // tooltip and the list.
        var markTips = {}, tipList = [];
        function placeMarkers(api, list){
          var times = api.data().map(function(d){ return d.time; });
          var snap = function(t){
            if (t == null) return null;
            var k = timeKey(t);
            for (var ti = 0; ti < times.length; ti++) if (timeKey(times[ti]) >= k) return times[ti];
            return null;
          };
          var mk = [], merged = {};
          list.forEach(function(m){
            var raw = toTime(m.time), t = snap(raw);
            if (t == null) return;
            var row = { time: t, position: m.position || 'aboveBar', color: m.color || c.accent, shape: m.shape || 'circle', text: m.text || '', size: m.size || 1 };
            if (m.tip){
              var k = timeKey(t), item = { time: raw, tip: String(m.tip), color: row.color };
              (markTips[k] = markTips[k] || []).push(item);
              tipList.push(item);
              var mkey = k + '|' + row.position;
              if (merged[mkey]){ merged[mkey].n++; merged[mkey].row.text = String(merged[mkey].n); return; }
              merged[mkey] = { n: 1, row: row };
            }
            mk.push(row);
          });
          mk.sort(function(a, b){ return timeKey(a.time) - timeKey(b.time); });
          try { api.setMarkers(mk); } catch (_) {}
        }
        made.forEach(function(m, mi){
          var list = (mi === 0 && opts.markers ? opts.markers : []).concat(m.def.markers || []);
          if (list.length) placeMarkers(m.api, list);
        });
        if (made[0] && opts.bands){
          opts.bands.forEach(function(b){
            if (b == null || b.value == null || !isFinite(b.value)) return;
            made[0].api.createPriceLine({ price: b.value, color: b.color || c.border, lineWidth: 1, lineStyle: 2, axisLabelVisible: b.axis !== false, title: b.title || '' });
          });
        }
        // Readout: the hovered point, or the latest one when the pointer leaves.
        var legend = el.querySelector('.ck-legend');
        function valueText(v, def){
          if (v == null) return '—';
          if (v.close != null) return fmtAxis(v.close, opts);
          return (def && def.format) ? def.format(v.value) : fmtAxis(v.value, opts);
        }
        // opts.monthly: one reading a month, so the legend reads "Feb 1983".
        var dayFmt = opts.monthly ? { month: 'short', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' };
        function timeText(t){
          if (t == null) return '';
          if (typeof t === 'string') return new Date(t + 'T12:00:00Z').toLocaleDateString(undefined, dayFmt);
          if (typeof t === 'object' && t.year) return new Date(Date.UTC(t.year, t.month - 1, t.day, 12)).toLocaleDateString(undefined, dayFmt);
          return new Date(t * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: opts.intraday ? 'numeric' : undefined, minute: opts.intraday ? '2-digit' : undefined, timeZone: 'UTC' });
        }
        function paintLegend(param){
          if (!legend) return;
          var parts = [];
          var hovered = !!(param && param.time != null && param.seriesData);
          var t = hovered ? param.time : null;
          made.forEach(function(m){
            var data = m.api.data();
            var v = hovered ? param.seriesData.get(m.api) : data[data.length - 1];
            if (!hovered && t == null && data.length) t = data[data.length - 1].time;
            parts.push('<span class="ck-leg-item"><i style="background:' + m.color + '"></i>' + (made.length > 1 || m.def.name ? '<span>' + escapeHtml(m.def.name || '') + '</span> ' : '') + '<b>' + escapeHtml(valueText(v, m.def)) + '</b></span>');
          });
          // opts.hoverNote(isoDate) adds a short line for the hovered (or
          // latest) point, such as the data source or a recession.
          var note = '';
          if (typeof opts.hoverNote === 'function' && t != null){
            try { var tn = typeof CHART_STATS !== 'undefined' ? CHART_STATS.isoOf(t) : null; note = tn ? (opts.hoverNote(tn) || '') : ''; } catch (_) { note = ''; }
          }
          legend.innerHTML = '<span class="ck-leg-time">' + escapeHtml(timeText(t)) + '</span>' + parts.join('') + markKeyHtml() + (note ? '<span class="ck-leg-note">' + escapeHtml(note) + '</span>' : '');
        }
        // Tipped markers: a legend key (a button that opens the list under
        // the chart) and a tooltip on the hovered or tapped day.
        var tipBox = el.querySelector('.ck-mark-tip');
        var listBox = el.querySelector('.ck-mark-list');
        var listOpen = false;
        tipList.sort(function(a, b){ return timeKey(a.time) - timeKey(b.time); });
        function markWord(n){
          var ml = opts.markerLegend || {};
          return n === 1 ? (ml.one || 'note') : (ml.many || ml.one || 'notes');
        }
        function markKeyHtml(){
          if (!tipList.length) return '';
          var n = tipList.length;
          return '<button type="button" class="ck-leg-item ck-mark-key" aria-expanded="' + (listOpen ? 'true' : 'false') + '" title="' + (listOpen ? 'Hide' : 'Show') + ' the list">' +
            '<i style="background:' + tipList[0].color + '"></i><span>' + n + ' ' + escapeHtml(markWord(n)) + '</span><span class="ck-mark-caret" aria-hidden="true">' + (listOpen ? '▴' : '▾') + '</span></button>';
        }
        function tipRowHtml(item){
          return '<li><b>' + escapeHtml(timeText(item.time)) + '</b> <span>' + escapeHtml(item.tip) + '</span></li>';
        }
        if (listBox && tipList.length){
          listBox.innerHTML = tipList.map(tipRowHtml).join('');
          // One key handler per element: a chart mounted again into the same
          // element drops the earlier one, which points at a removed chart.
          if (el._ckMarkClick) el.removeEventListener('click', el._ckMarkClick);
          el._ckMarkClick = function(ev){
            if (handle.destroyed) return;
            var key = ev.target && ev.target.closest ? ev.target.closest('.ck-mark-key') : null;
            if (!key || !el.contains(key)) return;
            listOpen = !listOpen;
            listBox.hidden = !listOpen;
            paintLegend(null);
          };
          el.addEventListener('click', el._ckMarkClick);
        }
        function paintTip(param){
          if (!tipBox) return;
          var items = param && param.time != null && param.point ? markTips[timeKey(param.time)] : null;
          if (!items || !items.length){ tipBox.hidden = true; return; }
          var ml = opts.markerLegend || {};
          tipBox.innerHTML = '<p class="ck-mark-tip-head">' + items.length + ' ' + escapeHtml(markWord(items.length)) + (ml.where ? ' ' + escapeHtml(ml.where) : '') + '</p><ul>' + items.map(tipRowHtml).join('') + '</ul>';
          tipBox.hidden = false;
          var w = canvas.clientWidth || 0, tw = tipBox.offsetWidth || 0;
          // Beside the hovered day, not on it, so the dot stays in view.
          var x = param.point.x + 14;
          if (x + tw > w - 4) x = param.point.x - 14 - tw;
          x = Math.max(4, Math.min(w - tw - 4, x));
          tipBox.style.left = Math.round(x) + 'px';
        }
        chart.subscribeCrosshairMove(function(param){
          paintLegend(param && param.time != null ? param : null);
          paintTip(param);
        });
        // A tap on a phone does not move the crosshair (only a long press
        // does), so a tap or click on a day also opens that day's tooltip.
        if (tipList.length) chart.subscribeClick(function(param){
          if (param && param.time != null && param.seriesData) paintLegend(param);
          paintTip(param);
        });
        paintLegend(null);
        // Ranges
        var firstData = made[0].api.data();
        var lastKey = firstData.length ? timeKey(firstData[firstData.length - 1].time) : null;
        // opts.extendRange: a series that runs past the first one (a forward
        // cone) stays in view; the range still counts back from the first.
        var endKey = lastKey;
        if (opts.extendRange) made.forEach(function(m){ var dd = m.api.data(); if (dd.length){ var k = timeKey(dd[dd.length - 1].time); if (endKey == null || k > endKey) endKey = k; } });
        handle.setRange = function(key){
          var from = lastKey != null ? rangeStart(key, lastKey) : null;
          if (from == null || key === 'All'){ chart.timeScale().fitContent(); }
          else {
            var to = endKey;
            var fromT = from, toT = to;
            if (typeof firstData[0].time === 'string'){
              fromT = new Date(from * 1000).toISOString().slice(0, 10);
              toT = new Date(to * 1000).toISOString().slice(0, 10);
            }
            try { chart.timeScale().setVisibleRange({ from: fromT, to: toT }); } catch (_) { chart.timeScale().fitContent(); }
          }
          el.querySelectorAll('.ck-range').forEach(function(b){ b.setAttribute('aria-pressed', b.getAttribute('data-ck-range') === key ? 'true' : 'false'); });
          if (typeof opts.onRange === 'function') opts.onRange(key);
        };
        el.querySelectorAll('.ck-range').forEach(function(b){
          b.addEventListener('click', function(){ handle.setRange(b.getAttribute('data-ck-range')); });
        });
        if (opts.range) handle.setRange(opts.range); else chart.timeScale().fitContent();
        if ((opts.stats || (opts.shades && opts.shades.length)) && typeof CHART_STATS !== 'undefined'){
          try { handle.stats = CHART_STATS.attach({ el: el, canvas: canvas, chart: chart, made: made, opts: opts, colors: c }); }
          catch (err) { try { console.warn('Range stats failed', err); } catch (_) {} }
        }
        handle.destroy = function(){
          handle.destroyed = true;
          try { chart.remove(); } catch (_) {}
          live = live.filter(function(h){ return h !== handle; });
        };
        handle.restyle = function(){
          var nc = colors();
          chart.applyOptions({
            layout: { textColor: nc.text, fontFamily: nc.font },
            grid: { horzLines: { color: nc.grid } },
            crosshair: { vertLine: { color: withAlpha(nc.strong, 0.35), labelBackgroundColor: nc.border }, horzLine: { color: withAlpha(nc.strong, 0.35), labelBackgroundColor: nc.border } }
          });
          made.forEach(function(m){
            if (m.def.type === 'candles') m.api.applyOptions({ upColor: nc.up, downColor: nc.down, wickUpColor: nc.up, wickDownColor: nc.down });
          });
        };
        live.push(handle);
        if (typeof opts.onReady === 'function') opts.onReady(handle);
      }).catch(function(err){
        try { console.warn('Chart failed', err); } catch (_) {}
        if (!handle.destroyed) emptyState(el, 'The chart could not load. Check your connection and refresh.');
      });
      return handle;
    }
    // Theme switches restyle every chart on the page.
    try {
      new MutationObserver(function(){
        live = live.filter(function(h){ return h.el && document.body.contains(h.el); });
        live.forEach(function(h){ try { h.restyle && h.restyle(); } catch (_) {} });
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch (_) {}
    return { ready: ready, mount: mount, colors: colors, withAlpha: withAlpha, skeleton: skeleton, empty: emptyState, toTime: toTime };
  })();
`;
}
