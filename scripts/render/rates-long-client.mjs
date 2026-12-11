// Rates page: US interest rates since 1857 (2026-12-10).
//
// Reads the public rates-long-history.json (lib/rates-long-history.mjs) when
// the Rates & the dollar page opens and draws it with CHART_KIT plus the range
// stats (scripts/render/range-stats-js.mjs): hover any month, drag a range or
// type years for change / mean / median / mode, recession shading, and chips
// for well-known stretches. ES5, pasted inside the app.js IIFE.

export function renderRatesLongJs() {
  return `
  var ratesLong = { loading: false, loaded: false, data: null, chart: null, on: null };
  // Stretches worth a look, as From / To years (inclusive).
  var RATES_LONG_PICKS = [
    { label: 'Since 2001', from: '2001', to: null },
    { label: 'Zero-rate years 2009–2015', from: '2009', to: '2015' },
    { label: '1970s inflation 1970–1982', from: '1970', to: '1982' },
    { label: 'Bretton Woods 1946–1971', from: '1946', to: '1971' },
    { label: 'Depression 1929–1939', from: '1929', to: '1939' },
    { label: 'Gold standard 1879–1913', from: '1879', to: '1913' },
    { label: 'Whole history', from: null, to: null }
  ];
  var RATES_LONG_COLORS = ['#d4a017', '#3b82f6', '#a855f7', '#14b8a6', '#f97316', '#ec4899', '#84cc16', '#ef4444', '#06b6d4', '#a1a1aa'];
  function loadRatesLong(){
    if (ratesLong.loaded || ratesLong.loading){ renderRatesLong(); return; }
    ratesLong.loading = true;
    fetch(dataUrl('rates-long-history.json'), { cache: 'no-cache' })
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(j){ ratesLong.data = j && Array.isArray(j.series) && j.series.length ? j : null; })
      .catch(function(){ ratesLong.data = null; })
      .finally(function(){ ratesLong.loaded = true; ratesLong.loading = false; renderRatesLong(); });
  }
  function ratesLongMonth(start, i){
    var p = String(start || '1857-01').split('-'), total = (+p[0]) * 12 + (+p[1] - 1) + i;
    var m = total % 12 + 1;
    return Math.floor(total / 12) + '-' + (m < 10 ? '0' : '') + m;
  }
  function ratesLongPoints(d, s){
    var out = [];
    for (var i = 0; i < s.values.length; i++){
      var v = s.values[i];
      if (v == null || !isFinite(v)) continue;
      out.push({ time: ratesLongMonth(d.start, s.offset + i) + '-01', value: v });
    }
    return out;
  }
  // The segment of a line that covers a month, for the hover note.
  function ratesLongSegment(s, month){
    var segs = s.segments || [];
    for (var i = 0; i < segs.length; i++) if (segs[i].from <= month && (!segs[i].to || segs[i].to >= month)) return segs[i];
    return null;
  }
  function renderRatesLong(){
    var host = document.getElementById('rates-long');
    if (!host) return;
    var d = ratesLong.data;
    if (!d){
      if (ratesLong.loaded) host.innerHTML = '<p class="bonds-live-empty">The long rate history appears after the next full build.</p>';
      return;
    }
    if (!ratesLong.on){
      ratesLong.on = {};
      d.series.forEach(function(s){ if (s.show) ratesLong.on[s.key] = true; });
    }
    var key = d.builtAtIso + ':' + Object.keys(ratesLong.on).filter(function(k){ return ratesLong.on[k]; }).join(',');
    if (host.getAttribute('data-built') === key && ratesLong.chart) return;
    host.setAttribute('data-built', key);
    var colorOf = {};
    d.series.forEach(function(s, i){ colorOf[s.key] = RATES_LONG_COLORS[i % RATES_LONG_COLORS.length]; });
    var chips = d.series.map(function(s){
      return '<button type="button" class="rl-chip" data-rl-line="' + escapeHtml(s.key) + '" aria-pressed="' + (ratesLong.on[s.key] ? 'true' : 'false') + '" title="' + escapeHtml(s.about || '') + '"><i style="background:' + colorOf[s.key] + '"></i>' + escapeHtml(s.label) + ' <span>since ' + escapeHtml(s.first.slice(0, 4)) + '</span></button>';
    }).join('');
    var picks = RATES_LONG_PICKS.map(function(p, i){ return '<button type="button" class="rl-pick" data-rl-pick="' + i + '">' + escapeHtml(p.label) + '</button>'; }).join('');
    var srcRows = d.series.map(function(s){
      return '<li><b>' + escapeHtml(s.label) + '</b><ul>' + (s.segments || []).map(function(g){
        var ids = (g.sources || []).map(function(x){ return '<a href="' + escapeHtml(x.url) + '" target="_blank" rel="noopener">' + escapeHtml(x.id) + '</a>' + (typeof x.shiftedBp === 'number' ? ' (newest months, moved ' + escapeHtml((x.shiftedBp > 0 ? '+' : '') + x.shiftedBp.toFixed(0)) + ' bp onto ' + escapeHtml(x.shiftedTo || '') + ')' : ''); }).join(', ');
        return '<li>' + escapeHtml(g.from + ' to ' + g.to) + ': ' + escapeHtml(g.label) + (g.proxy ? ' <em>(stand-in)</em>' : '') + (ids ? ' · ' + ids : '') + '</li>';
      }).join('') + '</ul></li>';
    }).join('');
    var latest = d.series.filter(function(s){ return s.key === 'policy' || s.key === 'long' || s.key === 'short'; }).map(function(s){
      var v = s.values[s.values.length - 1];
      return escapeHtml(s.short) + ' <b>' + (v == null ? '—' : v.toFixed(2) + '%') + '</b>' + (s.partial ? ' <span>(month to date)</span>' : '');
    }).join(' · ');
    if (ratesLong.chart) ratesLong.chart.destroy();
    host.innerHTML =
      '<div class="bonds-chart-head"><h3>Latest month</h3><p class="liq-now">' + latest + ' · ' + escapeHtml(d.end) + '</p></div>' +
      '<p class="hint">Monthly averages. Hover any month for its rates; drag across the chart, type years in From and To, or pick a stretch below for the change, mean, median and mode over it. Grey bands are recessions. Before 1953 the 10-year line is a stand-in (railroad bonds to 1918, long government bonds to 1953) and before 1934 the 3-month line is commercial paper; hover a month to see which.</p>' +
      '<div class="rl-chips" role="group" aria-label="Lines on the chart">' + chips + '</div>' +
      '<div class="rl-picks" role="group" aria-label="Pick a stretch">' + picks + '</div>' +
      '<div class="rates-long-chart"></div>' +
      '<details class="rl-sources"><summary>Sources and how the lines are joined</summary><ul>' + srcRows + '</ul>' +
      '<p class="hint">' + escapeHtml((d.notes || []).join(' ')) + ' Recessions: ' + escapeHtml(d.recessionSource || 'NBER') + '.</p></details>';
    var shown = d.series.filter(function(s){ return ratesLong.on[s.key]; });
    if (!shown.length) shown = d.series.slice(0, 1);
    var pct = function(v){ return v == null || !isFinite(v) ? '—' : v.toFixed(2) + '%'; };
    var series = shown.map(function(s){
      return { name: s.label, short: s.short, type: 'line', data: ratesLongPoints(d, s), color: colorOf[s.key], width: s.key === 'policy' ? 2 : 1.5, format: pct };
    });
    var shades = (d.recessions || []).map(function(r){
      var end = r[1].split('-');
      var last = new Date(Date.UTC(+end[0], +end[1], 0)).getUTCDate();
      return { from: r[0] + '-01', to: r[1] + '-' + (last < 10 ? '0' : '') + last, label: 'Recession ' + r[0] + ' to ' + r[1] + ' (NBER)' };
    });
    var recMonth = {};
    (d.recessions || []).forEach(function(r){ for (var m = r[0]; m <= r[1]; m = ratesLongMonth(m, 1)) recMonth[m] = true; });
    ratesLong.chart = CHART_KIT.mount(host.querySelector('.rates-long-chart'), {
      series: series,
      ranges: ['10Y', '25Y', '50Y', '100Y', 'All'], range: 'All', height: 380, priceLine: false, monthly: true,
      shades: shades,
      hoverNote: function(iso){
        var month = iso.slice(0, 7), notes = [];
        if (recMonth[month]) notes.push('Recession (NBER)');
        shown.forEach(function(s){
          var g = ratesLongSegment(s, month);
          if (g && g.proxy) notes.push(s.short + ': ' + g.label.replace(/ \\(.*\\)$/, ''));
        });
        return notes.join(' · ');
      },
      stats: { open: true, lines: ['mean', 'median', 'mode'], points: true, monthly: true, unitWord: 'months',
        onSelect: function(sel){
          // A pick chip stays pressed only while its own range is picked.
          Array.prototype.forEach.call(host.querySelectorAll('[data-rl-pick]'), function(o){
            var p = RATES_LONG_PICKS[+o.getAttribute('data-rl-pick')];
            var want = p && p.from ? CHART_STATS.parseEdge(p.from, false) : null;
            var wantTo = p ? (p.to ? CHART_STATS.parseEdge(p.to, true) : (p.from ? CHART_STATS.parseEdge(d.end, true) : null)) : null;
            var on = sel ? (want === sel.from && wantTo === sel.to) : (p && !p.from);
            o.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
        },
        note: 'Mode is the most common monthly level after rounding to the step shown. Change is in percentage points (1 point = 100 basis points). Stats use the line picked in "Stats for"; the table compares every line shown over the same months.' },
      source: 'FRED (St. Louis Fed): NBER Macrohistory, Federal Reserve, US Treasury, Moody\\u2019s, Freddie Mac, BLS · monthly · built ' + (d.builtAtIso || '').slice(0, 10) + (d.stale ? ' · last good copy' : '')
    });
    Array.prototype.forEach.call(host.querySelectorAll('[data-rl-line]'), function(b){
      b.addEventListener('click', function(){
        var k = b.getAttribute('data-rl-line');
        ratesLong.on[k] = !ratesLong.on[k];
        if (!Object.keys(ratesLong.on).some(function(x){ return ratesLong.on[x]; })) ratesLong.on[k] = true;
        renderRatesLong();
      });
    });
    Array.prototype.forEach.call(host.querySelectorAll('[data-rl-pick]'), function(b){
      b.addEventListener('click', function(){
        var p = RATES_LONG_PICKS[+b.getAttribute('data-rl-pick')];
        var h = ratesLong.chart;
        if (!p || !h || !h.stats) return;
        if (h.setRange) h.setRange('All');
        h.stats.select(p.from, p.to || (p.from ? d.end : null));
      });
    });
  }
`;
}
