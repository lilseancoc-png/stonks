// Score bars on the Owner's Top Picks page (2026-12-28): one bar per pick that
// shows what its score is made of. Display only. It adds up numbers the page
// has already loaded (the four pillars, the option-cost step and the market
// step) and changes none of them.
//
// Self-contained: app-js.mjs puts the function in the page with toString().
// Off switch: PICKS_SCORE_BARS=0 (Owner Settings).
export function scoreBarsFactory() {
  var PARTS = [
    { key: 'fundamentals', name: 'Fundamentals', letter: 'F' },
    { key: 'technicals', name: 'Technicals', letter: 'T' },
    { key: 'mechanicals', name: 'Mechanicals', letter: 'M' },
    { key: 'narrative', name: 'Narrative', letter: 'N' },
    { key: 'option', name: 'Option cost', letter: '' },
    { key: 'market', name: 'Market', letter: '' }
  ];
  function num(v) { return v == null || v === '' || !isFinite(Number(v)) ? null : Number(v); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function signed(v) { var r = Math.round(v * 10) / 10; return (r > 0 ? '+' : r < 0 ? '-' : '') + Math.abs(r).toFixed(1); }

  // One pick as steps that add up to its score. Every step is turned toward the
  // trade: above zero supports it, below zero works against it, calls and puts alike.
  function read(p) {
    var total = num(p && p.total != null ? p.total : p && p.score), pillars = p && p.pillars;
    if (total == null || !pillars || !PARTS.slice(0, 4).some(function (d) { return num(pillars[d.key] && pillars[d.key].score) != null; })) return null;
    // A put's score is below zero, so the score's own sign says which way the trade goes.
    var way = total < 0 || (!total && p.side === 'put') ? -1 : 1, four = 0, parts = {};
    PARTS.slice(0, 4).forEach(function (d) { var v = num(pillars[d.key] && pillars[d.key].score) || 0; four += v; parts[d.key] = v * way; });
    // The page's own steps: stock conviction, then the option's cost, then the market.
    var adjusted = num(p.optionAdjustedConviction);
    if (adjusted == null) adjusted = four + (num(pillars.ivCost && pillars.ivCost.score) || 0);
    parts.option = (adjusted - four) * way;
    parts.market = (total - adjusted) * way;
    var up = 0, down = 0;
    PARTS.forEach(function (d) { if (Math.abs(parts[d.key]) < 0.05) parts[d.key] = 0; if (parts[d.key] > 0) up += parts[d.key]; else down -= parts[d.key]; });
    return { symbol: String(p.symbol || ''), side: p.side === 'put' ? 'put' : 'call', total: total, net: total * way, parts: parts, up: up, down: down };
  }

  function html(picks, open) {
    var rows = (picks || []).map(read).filter(Boolean).sort(function (a, b) { return b.net - a.net; });
    if (!rows.length) return '';
    var marks = [], rule = (picks || []).map(function (p) { return p.marketAdjustment; }).filter(function (a) { return a && num(a.tradeFloor) && num(a.strongBar); })[0];
    if (rule) marks = [[num(rule.tradeFloor), 'Call or put'], [num(rule.strongBar), 'Strong']];
    var right = Math.max.apply(null, rows.map(function (r) { return Math.max(r.up, r.net); }).concat(marks.map(function (m) { return m[0]; }))) * 1.03;
    var left = Math.max.apply(null, rows.map(function (r) { return Math.max(r.down, -r.net); })) * 1.06;
    var span = left + right, at = function (v) { return ((left + v) / span * 100).toFixed(2) + '%'; };
    var used = PARTS.filter(function (d) { return rows.some(function (r) { return r.parts[d.key]; }); });

    function side(r, dir) {
      var width = dir > 0 ? r.up : r.down;
      if (!width) return '';
      var edge = 0;
      var segs = PARTS.filter(function (d) { return r.parts[d.key] * dir > 0; }).map(function (d) {
        var v = Math.abs(r.parts[d.key]), middle = (edge + v / 2) * dir;
        edge += v;
        // A letter only where it fits and the score mark does not cross it.
        var letter = d.letter && v / span > 0.045 && Math.abs(middle - r.net) / span > 0.03 ? d.letter : '';
        return '<i class="sb-' + d.key + '" style="flex-grow:' + v.toFixed(3) + '" title="' + esc(d.name + ' ' + signed(r.parts[d.key])) + '">' + letter + '</i>';
      }).join('');
      return '<span class="sb-side ' + (dir > 0 ? 'is-for' : 'is-against') + '" style="' + (dir > 0 ? 'left:' + at(0) : 'right:' + (100 - left / span * 100).toFixed(2) + '%') + ';width:' + (width / span * 100).toFixed(2) + '%">' + segs + '</span>';
    }
    function said(r) {
      return r.symbol + ' ' + r.side + ', score ' + signed(r.total) + ': ' + PARTS.filter(function (d) { return r.parts[d.key]; }).map(function (d) { return d.name + ' ' + signed(r.parts[d.key]); }).join(', ');
    }
    var guide = '<span class="sb-line sb-zero" style="left:' + at(0) + '"></span>' + marks.map(function (m) { return '<span class="sb-line" style="left:' + at(m[0]) + '"></span>'; }).join('');
    return '<div class="sb-head"><h3>What each score is made of</h3>' +
        '<p>Right of the line supports the trade, left of it works against it. The upright mark is the final score.</p></div>' +
      '<div class="sb-key" aria-hidden="true">' + used.map(function (d) { return '<span><i class="sb-' + d.key + '"></i>' + d.name + '</span>'; }).join('') + '<span><i class="sb-mark"></i>Final score</span>' +
        (marks.length ? '<span class="sb-lines">Dashed lines: ' + marks.map(function (m) { return m[0] + ' ' + m[1].toLowerCase(); }).join(', ') + '</span>' : '') + '</div>' +
      '<div class="sb-rows">' +
        (marks.length ? '<div class="sb-row sb-axis" aria-hidden="true"><span></span><span class="sb-track">' + marks.map(function (m) { return '<span class="sb-tick" style="left:' + at(m[0]) + '"><em>' + m[1] + ' </em>' + m[0] + '</span>'; }).join('') + '</span><span></span></div>' : '') +
        rows.map(function (r) {
          return '<button type="button" class="sb-row" data-sb-open="' + esc(r.symbol) + '" aria-label="' + esc(said(r) + '. Open this pick') + '">' +
            '<span class="sb-name">' + esc(r.symbol) + '<small>' + (r.side === 'put' ? 'Put' : 'Call') + '</small></span>' +
            '<span class="sb-track">' + guide + side(r, 1) + side(r, -1) + '<b class="sb-mark" style="left:' + at(r.net) + '"></b></span>' +
            '<span class="sb-total">' + signed(r.total) + '</span></button>';
        }).join('') +
      '</div>' +
      '<details class="sb-numbers" data-chart-numbers' + (open ? ' open' : '') + '><summary>Show the numbers</summary><div class="sb-scroll"><table data-nosort><thead><tr><th scope="col">Pick</th>' + used.map(function (d) { return '<th scope="col">' + d.name + '</th>'; }).join('') + '<th scope="col">Score</th></tr></thead><tbody>' +
        rows.map(function (r) { return '<tr><th scope="row">' + esc(r.symbol) + ' ' + r.side + '</th>' + used.map(function (d) { return '<td>' + (r.parts[d.key] ? signed(r.parts[d.key]) : '0.0') + '</td>'; }).join('') + '<td><b>' + signed(r.total) + '</b></td></tr>'; }).join('') +
      '</tbody></table></div><p>A plus supports the trade, also for a put, whose own score is shown below zero.</p></details>';
  }
  return { read: read, html: html };
}
