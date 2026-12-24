// Owner Lab: the Loop view (2026-11-09). Renders the Owner-only
// picks-loop.json written by every full bake (lib/self-loop/index.mjs): the
// stated odds the loop wrote for each name at each Top Picks run, whether
// those odds were honest once the moves happened, how well the grade called
// direction, what the planned option would have made, which open-pick rules
// paid, and the count model behind the odds. Step 2 adds the weekly report,
// input decay, the market-type splits and the loss patterns.
//
// Pasted into the app.js IIFE after renderRegimeLabJs(), so it reuses the
// evb* formatters, escapeHtml, $, dataUrl, quantFetchJson, VIEWS,
// lineSvgHtml, lineLegendHtml and NO_PICKS from that scope. ES5 only.
export function renderSelfLoopJs() {
  return `
  // ---- Owner Lab: self-improving loop ---------------------------------------
  var slpState = { data: null, loading: false, fetchedAt: 0, error: null };
  var SLP_OUT = { pick: 'Picked', held: 'Held as a watch idea', gate: 'Turned away', open: 'Already open', 'below-bar': 'Under the bar', other: 'Other' };
  var SLP_HOLD = { watch: 'Watch idea', tactical: 'Tactical put (watch only)' };
  var SLP_MK = { 'risk-on': 'Risk-on', neutral: 'Neutral', 'risk-off': 'Risk-off' };
  var SLP_VERDICT = { paying: ['Paying', 'evb-s-pass'], costing: ['Costing', 'evb-s-fail'], neutral: ['No clear effect', 'evb-s-unclear'], collecting: ['Collecting', 'evb-s-collect'] };
  function slpNum(v, d){ return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 1 : d); }
  function slpPct(v, d){ return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d == null ? 0 : d) + '%'; }
  function slpPts(v, d){ return v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(d == null ? 1 : d); }
  function slpSign(v){ return v == null || !isFinite(v) ? '' : v > 0 ? 'sig-pos' : v < 0 ? 'sig-neg' : ''; }
  function slpTable(head, body){ return '<div class="acc-tscroll"><table class="acc-qtable evb-table slp-table" data-nosort><thead><tr>' + head.map(function(h){ return '<th' + (h[1] === 'l' ? ' class="l"' : h[1] ? ' class="num"' : '') + (h[2] ? ' title="' + escapeHtml(h[2]) + '"' : '') + '>' + escapeHtml(h[0]) + '</th>'; }).join('') + '</tr></thead><tbody>' + body + '</tbody></table></div>'; }
  function slpSection(id, title, body){ return '<section class="evb-section slp-section" id="' + id + '"><h3>' + title + '</h3>' + body + '</section>'; }
  function slpGateName(g){ var L = (NO_PICKS && NO_PICKS.GATE_LABEL) || {}; return L[g] || SLP_HOLD[g] || g; }
  function slpOutName(out){
    var s = String(out || '');
    if (s === 'pick:actionable') return 'Picked';
    if (s.indexOf('pick:') === 0) return 'Watch idea';
    if (s.indexOf('held:') === 0) return 'Held back: ' + slpGateName(s.slice(5));
    if (s.indexOf('gate:') === 0) return 'Turned away: ' + slpGateName(s.slice(5));
    return SLP_OUT[s] || s || '—';
  }
  function slpKpis(list){ return '<div class="mm-kpis slp-kpis">' + list.map(function(k){ return '<div class="mm-kpi"' + (k[2] ? ' title="' + escapeHtml(k[2]) + '"' : '') + '><span>' + escapeHtml(k[0]) + '</span><b>' + k[1] + '</b></div>'; }).join('') + '</div>'; }

  // Where the loop stands: how much it has logged, and whether the count
  // model has enough resolved rows to speak for itself yet.
  function slpStatusHtml(d){
    var s = d.status || {};
    var need = s.needRows || 200, needD = s.needDays || 40;
    var dayTxt = s.modelDays != null ? ', ' + s.modelDays + ' of ' + needD + ' run days' : '';
    var learn = s.learning ? '<span class="evb-pill evb-s-collect">Learning: ' + (s.modelRows || 0) + ' of ' + need + ' rows' + dayTxt + '</span>' : '<span class="evb-pill evb-s-ready">Fitted on ' + (s.modelRows || 0) + ' rows' + (s.modelDays != null ? ' over ' + s.modelDays + ' run days' : '') + '</span>';
    var r = s.resolved || {};
    return '<p class="evb-lead">' + learn + ' Started ' + escapeHtml(evbDate(String(d.startedAt || '').slice(0, 10))) + '. Every 11:00 and 15:30 ET Top Picks run writes a stated chance for every scored name before the move happens; this page grades those chances once the move is in.</p>' +
      slpKpis([
        ['Runs logged', String(s.runs || 0)],
        ['Sessions', String(s.days || 0)],
        ['Estimates written', String(s.rows || 0)],
        ['Graded at 10 sessions', String(r.y10 || 0), 'Estimates whose 10-session stock move is known'],
        ['Option outcomes modeled', String(r.opt || 0), 'Planned contracts replayed on daily closes: +25% take-profit, -50% stop, 20 sessions, 3.5 points of costs'],
        ['This build', (s.filledThisBake || 0) + ' filled, ' + (s.prunedThisBake || 0) + ' pruned'],
      ]) +
      (s.learning ? '<p class="evb-note">Until the model holds ' + need + ' graded rows over ' + needD + ' run days, every stated chance is mostly the 50% starting point, and is labeled as learning. That is on purpose: a chance built on a handful of trades would read more sure than it is.</p>' : '') +
      '<p class="evb-note">Each run day counts as one sample, because one market move drives every name that day. The chances that a stock moves its way stay near 50% until months of run days say otherwise: on 20 years of price grades nothing finer than 50% beat the base rate. Graded from 7 Dec 2026 (the model before it chased the last fortnight&rsquo;s market).</p>';
  }

  // Today's run: the names with the strongest grades and the odds written for them.
  function slpLatestHtml(d){
    var L = d.latest;
    if (!L || !L.rows || !L.rows.length) return '<p class="hint">No run logged yet. The first 11:00 or 15:30 ET Top Picks run after this deploys writes the first estimates.</p>';
    var cols = [
      { label: 'Stock', cell: function(r){ return '<b>' + escapeHtml(r.s) + '</b> ' + escapeHtml(r.side || ''); }, sort: function(r){ return r.s; } },
      { label: 'Grade', num: true, cell: function(r){ return '<span class="' + slpSign(r.tot) + '">' + slpPts(r.tot) + '</span>'; }, sort: function(r){ return Math.abs(r.tot || 0); } },
      { label: 'What the run did', cell: function(r){ return escapeHtml(slpOutName(r.out)) + (r.ev ? '<div class="crd-dim">AI: ' + escapeHtml(r.ev) + '</div>' : ''); }, sort: function(r){ return String(r.out || ''); } },
      { label: '5 sessions', num: true, title: 'Stated chance the stock moves the trade\\'s way within 5 sessions', cell: function(r){ return slpPct(r.p5); }, sort: function(r){ return r.p5; } },
      { label: '10 sessions', num: true, title: 'Stated chance the stock moves the trade\\'s way within 10 sessions', cell: function(r){ return slpPct(r.p10); }, sort: function(r){ return r.p10; } },
      { label: '20 sessions', num: true, title: 'Stated chance the stock moves the trade\\'s way within 20 sessions', cell: function(r){ return slpPct(r.p20); }, sort: function(r){ return r.p20; } },
      { label: 'Expected move', num: true, title: 'Average 10-session move the trade\\'s way for setups like this one, against the move the options price (one standard deviation)', cell: function(r){ return slpPts(r.em10, 2) + '%' + (r.im10 != null ? '<div class="crd-dim">options ±' + slpNum(r.im10, 1) + '%</div>' : ''); }, sort: function(r){ return r.em10; } },
      { label: 'Hits +25% first', num: true, title: 'Stated chance the planned option reaches the +25% take-profit before the -50% stop', cell: function(r){ return slpPct(r.pTp); }, sort: function(r){ return r.pTp; } },
      { label: 'Like this', num: true, title: 'Graded rows behind the finest group this estimate came from (0 = the 50% starting point)', cell: function(r){ return String(r.n || 0); }, sort: function(r){ return r.n || 0; } },
    ];
    return '<p class="evb-lead">' + escapeHtml(evbDate(L.d)) + ' ' + escapeHtml(L.et || '') + ' ET run: ' + L.count + ' names scored; the ' + L.rows.length + ' strongest grades are shown. Chances are for the trade\\'s side: for a put, the chance the stock falls.</p>' +
      VIEWS.tableHtml(cols, L.rows, { key: 'slp-latest', tall: true, empty: 'No estimates in this run.' });
  }

  // Honesty: Brier score per horizon against the coin and the base rate, then
  // the stated-vs-actual bins for the 10-session chance.
  function slpHonestyHtml(d){
    var h = (d.scorecard && d.scorecard.honesty) || {};
    var rows = [['5 sessions', h.p5], ['10 sessions', h.p10], ['20 sessions', h.p20], ['Hits +25% first (stated from Nov 20, window over)', h.pTp]];
    var body = rows.map(function(r){
      var x = r[1] || {};
      var better = x.skillVsBase == null ? '' : x.skillVsBase > 0.01 ? 'sig-pos' : x.skillVsBase < -0.01 ? 'sig-neg' : '';
      return '<tr><td>' + r[0] + '</td><td class="num">' + (x.n || 0) + '</td><td class="num">' + slpNum(x.brier, 3) + '</td><td class="num">' + slpNum(x.brierBase, 3) + '</td><td class="num">' + slpPct(x.baseRate) + '</td><td class="num ' + better + '">' + slpPts(x.skillVsBase == null ? null : x.skillVsBase * 100, 0) + (x.skillVsBase == null ? '' : '%') + '</td></tr>';
    }).join('');
    var p10 = h.p10 || {};
    var chart = '';
    if (p10.bins && p10.bins.length >= 2){
      var labels = p10.bins.map(function(b){ return b.lo + '-' + b.hi + '%'; });
      var series = [
        { name: 'Stated', values: p10.bins.map(function(b){ return b.said; }), cls: 'ln-s1', dashed: true },
        { name: 'Happened', values: p10.bins.map(function(b){ return b.got; }), cls: 'ln-s0', dots: true },
      ];
      chart = lineLegendHtml(series) + lineSvgHtml({ labels: labels, series: series, h: 220, yRange: [0, 100], yFmt: function(v){ return Math.round(v) + '%'; }, ariaLabel: 'Stated 10-session chance against how often it happened' }) +
        '<p class="evb-note">Honest odds put the two lines on top of each other. Rows per group: ' + p10.bins.map(function(b){ return b.lo + '-' + b.hi + '% ' + b.n; }).join(', ') + '.</p>';
    }
    return '<p class="evb-lead">The Brier score is the average squared miss of a stated chance (lower is better; always saying 50% scores 0.250). It only counts estimates the model had real rows behind. "Beats the base rate" compares it with always stating how often moves went the trade\\'s way on the same rows.</p>' +
      slpTable([['Horizon'], ['Graded', 1], ['Brier', 1], ['Base rate Brier', 1], ['Went its way', 1], ['Beats the base rate', 1, 'Share of the base rate\\'s squared miss removed; positive means the stated odds add something']], body) + chart;
  }

  function slpDirectionHtml(d){
    var sc = d.scorecard || {};
    var dir = sc.direction || {}, rank = sc.rank || {};
    var hs = [['y5', '5'], ['y10', '10'], ['y20', '20']];
    var body = hs.map(function(h){
      var a = (dir.all || {})[h[0]] || {}, t = (dir.trade || {})[h[0]] || {}, k = rank[h[0]] || {};
      return '<tr><td>' + h[1] + '</td><td class="num">' + (a.n || 0) + '</td><td class="num">' + slpPct(a.hit, 1) + '</td><td class="num ' + slpSign(a.avg) + '">' + slpPts(a.avg, 2) + '%</td><td class="num">' + (t.n || 0) + '</td><td class="num">' + slpPct(t.hit, 1) + '</td><td class="num ' + slpSign(t.avg) + '">' + slpPts(t.avg, 2) + '%</td><td class="num ' + slpSign(k.avg) + '">' + (k.avg == null ? '—' : slpPts(k.avg, 3)) + '</td><td class="num">' + slpPct(k.positive) + '</td><td class="num">' + slpNum(k.t, 2) + '</td></tr>';
    }).join('');
    var m = sc.moves || {};
    var moves = m.n ? '<p class="evb-note">Size of the moves: over ' + m.n + ' graded names the average 10-session move was ' + slpNum(m.realized, 2) + '% against ' + slpNum(m.implied, 2) + '% priced by the options (ratio ' + slpNum(m.ratio, 2) + '; under 1 means the options charged for more movement than came).' + (m.emN ? ' The expected move the loop stated missed by ' + slpNum(m.emMae, 2) + ' points on average, ' + (m.emBias > 0 ? 'too low' : 'too high') + ' by ' + slpNum(Math.abs(m.emBias || 0), 2) + ' points.' : '') + '</p>' : '';
    return '<p class="evb-lead">Hit rate counts moves that went the grade\\'s way (flat moves left out). Rank skill is the correlation between the grade total and the stock\\'s move across every name in a run; the t value uses one run per horizon so overlapping windows are not counted twice.</p>' +
      slpTable([['Sessions'], ['Names', 1, 'Graded names with any lean (grade 1 or more either way)'], ['Its way', 1], ['Avg move', 1], ['Names 4+', 1, 'Graded trade-grade names (grade 4 or more either way)'], ['Its way', 1], ['Avg move', 1], ['Rank skill', 1], ['Runs above 0', 1], ['t', 1]], body) + moves;
  }

  function slpSplitRows(list, nameFn){
    return (list || []).map(function(g){
      var o = g.opt || {}, dr = g.dir || {};
      return '<tr><td>' + escapeHtml(nameFn ? nameFn(g.key) : g.key) + '</td><td class="num">' + (o.n || 0) + '</td><td class="num">' + slpPct(o.win) + '</td><td class="num">' + slpPct(o.tp) + '</td><td class="num">' + slpPct(o.stop) + '</td><td class="num ' + slpSign(o.avg) + '">' + slpPts(o.avg) + '</td><td class="num">' + slpPct(dr.hit, 1) + '</td></tr>';
    }).join('');
  }
  function slpOptionsHtml(d){
    var o = (d.scorecard && d.scorecard.options) || {};
    var t = o.trade || {};
    var head = [['Group'], ['Modeled', 1], ['Won', 1], ['+25% first', 1], ['Stopped', 1], ['Average after costs', 1, 'Percent of the premium paid, after 3.5 points of costs'], ['Stock went its way at 10', 1]];
    var tabs = [
      ['By side', o.bySide, function(k){ return k === 'call' ? 'Calls' : k === 'put' ? 'Puts' : k; }],
      ['By market type', o.byMarket, function(k){ return SLP_MK[k] || k; }],
      ['By Regime Lab cell', o.byCell, null],
      ['By event play', o.byEvent, function(k){ return k === 'none' ? 'Not an event play' : k; }],
      ['By AI entry call', o.byVerdict, null],
      ['By what the run did', o.byOutcome, function(k){ return SLP_OUT[k] || k; }],
      ['By grade band (any lean)', o.byBand, function(k){ return k === '9' ? '9 and up' : k + ' to ' + (Number(k) + 1); }],
    ];
    return '<p class="evb-lead">Every trade-grade name (grade 4 or more either way), picked or not, has its planned contract replayed on daily closes at its entry IV: +25% take-profit, -50% stop, 20 sessions at most, 3.5 points of costs. Across ' + (t.n || 0) + ' modeled: won ' + slpPct(t.win) + ', average ' + slpPts(t.avg) + ' points (wins ' + slpPts(t.avgWin) + ', losses ' + slpPts(t.avgLoss) + '). A model, not fills: the Track Record is the real book.</p>' +
      tabs.map(function(tb){ return (tb[1] && tb[1].length) ? '<details class="rgl-details slp-details"' + (tb[0] === 'By side' ? ' open' : '') + '><summary>' + tb[0] + '</summary>' + slpTable(head, slpSplitRows(tb[1], tb[2])) + '</details>' : ''; }).join('');
  }

  function slpGatesHtml(d){
    var g = (d.scorecard && d.scorecard.gates) || {};
    var th = g.through || {};
    if (!g.gates || !g.gates.length) return '<p class="hint">No trade-grade name has been turned away with a modeled outcome yet.</p>';
    var body = g.gates.map(function(x){
      var v = SLP_VERDICT[x.verdict] || SLP_VERDICT.collecting;
      return '<tr><td>' + escapeHtml(slpGateName(x.gate)) + (x.held ? '<div class="crd-dim">' + slpNum(x.held, 0) + ' held as watch ideas</div>' : '') + '</td><td class="num">' + slpNum(x.n, 0) + '</td><td class="num ' + slpSign(x.avg) + '">' + slpPts(x.avg) + '</td><td class="num ' + slpSign(x.saved) + '">' + slpPts(x.saved) + '</td><td><span class="evb-pill ' + v[1] + '">' + v[0] + '</span></td></tr>';
    }).join('');
    return '<p class="evb-lead">Names the run made actionable (' + slpNum(th.n || 0, 0) + ' modeled) averaged ' + slpPts(th.avg) + ' points after costs. For each rule: what the trade-grade names it stopped or held back as watch ideas would have made, at the bar each run used. "Saved" is let-through minus stopped, so a positive number means the rule kept the book out of worse trades. A verdict needs 20 names on each side.</p>' +
      slpTable([['Rule'], ['Stopped', 1], ['Their average', 1], ['Saved', 1, 'Let-through average minus the stopped names average'], ['Verdict']], body);
  }

  function slpModelHtml(d){
    var rows = (d.model || []).filter(function(r){ return r.n10 || r.nOpt; });
    if (!rows.length) return '<p class="hint">No graded rows yet; every cell reads the 50% starting point.</p>';
    var body = rows.map(function(r){ return '<tr><td>' + (r.band === 9 ? '9+' : r.band) + '</td><td>' + escapeHtml(r.side) + '</td><td class="num">' + r.n10 + '</td><td class="num">' + slpPct(r.p10) + '</td><td class="num ' + slpSign(r.em10) + '">' + slpPts(r.em10, 2) + '%</td><td class="num">' + r.nOpt + '</td><td class="num">' + slpPct(r.pTp) + '</td><td class="num ' + slpSign(r.ev) + '">' + slpPts(r.ev) + '</td></tr>'; }).join('');
    return '<p class="evb-lead">The count model the next run will use, by grade band and side (the market-type split sits under each). Each group is pulled toward the group above it until it has about 20 rows of its own, so small groups cannot shout.</p>' +
      slpTable([['Grade band'], ['Side'], ['Graded', 1], ['Went its way at 10', 1], ['Average move', 1], ['Options modeled', 1], ['+25% first', 1], ['Expected after costs', 1]], body);
  }

  function slpHistoryHtml(d){
    var h = (d.history || []).filter(function(x){ return x && x.d; });
    if (h.length < 2) return '<p class="hint">One point per run date appears once its 10-session moves are in (about two weeks after the first run).</p>';
    var labels = h.map(function(x){ return String(x.d).slice(5); });
    var xEvery = Math.max(1, Math.ceil(h.length / 8));
    var s1 = [{ name: 'Went its way (%)', values: h.map(function(x){ return x.hit; }), cls: 'ln-s0' }];
    var s2 = [{ name: 'Rank skill', values: h.map(function(x){ return x.ic; }), cls: 'ln-s0' }, { name: 'Brier', values: h.map(function(x){ return x.brier; }), cls: 'ln-s1', dashed: true }];
    return '<p class="evb-lead">By run date, once each date\\'s 10-session moves are in.</p>' +
      lineLegendHtml(s1) + lineSvgHtml({ labels: labels, series: s1, h: 200, xEvery: xEvery, ariaLabel: 'Share of names that moved the grade way, by run date' }) +
      lineLegendHtml(s2) + lineSvgHtml({ labels: labels, series: s2, h: 200, xEvery: xEvery, zero: true, yFmt: function(v){ return v.toFixed(2); }, ariaLabel: 'Rank skill and Brier score by run date' });
  }

  // ---- Step 2: diagnosis (D1-D4) ----
  var SLP_PILLAR = { f: 'Fundamentals pillar', t: 'Technicals pillar', m: 'Mechanicals pillar', n: 'Narrative pillar', iv: 'IV cost', rg: 'Market overlay' };
  var SLP_INPUT_STATUS = { against: ['Pointing the wrong way', 'evb-s-fail'], fading: ['Fading', 'evb-s-collect'], working: ['Working', 'evb-s-pass'], quiet: ['No clear read', 'evb-s-unclear'], collecting: ['Collecting', 'evb-s-wait'] };
  function slpInputName(k){
    k = String(k || '');
    if (k.indexOf('P:') === 0) return SLP_PILLAR[k.slice(2)] || k;
    return k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  }
  function slpIc(v){ return '<span class="' + (v > 0.02 ? 'sig-pos' : v < -0.02 ? 'sig-neg' : '') + '">' + (v == null ? '—' : slpPts(v, 3)) + '</span>'; }
  // A rank correlation with its t under it (lib/ic-bar.mjs).
  function slpIcT(x){ return slpIc(x && x.avg) + (x && x.avg != null ? '<div class="crd-dim">' + (x.t == null ? 'no t yet' : 't ' + slpNum(x.t, 2)) + '</div>' : ''); }
  function slpReportHtml(d){
    var reps = (d.reports || []).slice().reverse();
    if (!reps.length) return '<p class="hint">The first weekly report is written after the Friday close (16:00 ET), or at the next build if that one is missed.</p>';
    // [key, label, value text, change text, lower is better]
    var heads = [
      ['brier10', 'Brier, 10 sessions', function(v){ return slpNum(v, 3); }, function(c){ return slpPts(c, 3); }, true],
      ['skill10', 'Beats the base rate', function(v){ return slpPts(v * 100, 0) + '%'; }, function(c){ return slpPts(c * 100, 0) + ' pts'; }],
      ['hit10', 'Went its way, grade 4+', function(v){ return slpPct(v, 1); }, function(c){ return slpPts(c, 1) + ' pts'; }],
      ['rank10', 'Rank skill', function(v){ return slpPts(v, 3); }, function(c){ return slpPts(c, 3); }],
      ['optAvg', 'Option average after costs', function(v){ return slpPts(v, 1); }, function(c){ return slpPts(c, 1); }],
      ['optWin', 'Options won', function(v){ return slpPct(v, 0); }, function(c){ return slpPts(c, 0) + ' pts'; }],
    ];
    function one(r, open){
      var kp = heads.map(function(h){
        var v = r.head ? r.head[h[0]] : null, c = r.change ? r.change[h[0]] : null;
        var better = c == null ? '' : (h[4] ? c < 0 : c > 0) ? 'sig-pos' : c === 0 ? '' : 'sig-neg';
        return [h[1], (v == null ? '—' : h[2](v)) + (c == null ? '' : ' <small class="' + better + '">' + h[3](c) + '</small>')];
      });
      var items = (r.items || []).length ? '<ul class="rgl-lines slp-items">' + r.items.map(function(it){ return '<li>' + escapeHtml(it.text) + '</li>'; }).join('') + '</ul>' : '<p class="evb-note">Nothing stood out this week.</p>';
      return '<details class="rgl-details slp-details"' + (open ? ' open' : '') + '><summary>Week of ' + escapeHtml(evbDate(r.week)) + ' (' + ((r.logged && r.logged.runs) || 0) + ' runs, ' + ((r.logged && r.logged.rows) || 0) + ' estimates)</summary>' +
        slpKpis(kp) + '<h4 class="slp-h4">What to look at</h4>' + items + '</details>';
    }
    return '<p class="evb-lead">Written once a week after the Friday close. The small numbers are the change since the week before.</p>' + reps.map(function(r, i){ return one(r, i === 0); }).join('');
  }
  function slpInputsHtml(d){
    var list = (d.diagnosis && d.diagnosis.inputs) || [];
    if (!list.length) return '<p class="hint">Needs runs whose 5-session moves are in.</p>';
    var body = list.map(function(x){
      var st = SLP_INPUT_STATUS[x.status] || SLP_INPUT_STATUS.quiet;
      return '<tr><td>' + escapeHtml(slpInputName(x.key)) + '</td><td><span class="evb-pill ' + st[1] + '">' + st[0] + '</span></td><td class="num">' + slpIcT(x.w20) + '</td><td class="num">' + slpPct(x.w20 && x.w20.positive) + '</td><td class="num">' + slpIcT(x.w60) + '</td><td class="num">' + slpIcT(x.all) + '</td><td class="num">' + slpIcT(x.all10) + '</td><td class="num">' + ((x.all && x.all.days) || 0) + '</td></tr>';
    }).join('');
    return '<p class="evb-lead">For every input the grade uses: the rank correlation between its vote and the stock\\'s next 5-session move' + ((d.diagnosis || {}).move === 'adjusted' ? ', once its market beta and its sector\\'s average are taken out,' : '') + ' across every name in a run, averaged over the newest 20 sessions, the newest 60 and all of it (10-session moves in the last column). Pointing the wrong way: the newest 20 sessions average -0.03 or worse with under 35% of runs positive. Fading: it worked over 60 sessions and not over the last 20. These are early reads that only pick what to test on paper. The t under each number counts only dates whose windows do not overlap; self-tuning needs 40 sessions, a t of 2.5 or more and a pass of the false-discovery check over every input before it moves a weight.</p>' +
      slpTable([['Input'], ['Status'], ['Last 20', 1], ['Runs above 0', 1], ['Last 60', 1], ['All, 5 sessions', 1], ['All, 10 sessions', 1], ['Sessions', 1]], body);
  }
  function slpMarketsHtml(d){
    var m = (d.diagnosis && d.diagnosis.markets) || {};
    function rows(list){
      return (list || []).map(function(g){
        return '<tr><td>' + escapeHtml(SLP_MK[g.key] || g.key) + '</td><td class="num">' + g.n + '</td><td class="num">' + slpPct(g.dir && g.dir.hit, 1) + '</td><td class="num">' + slpIcT(g.rank) + '</td><td class="num">' + slpNum(g.brier, 3) + ' / ' + slpNum(g.brierBase, 3) + '</td><td class="num">' + ((g.opt && g.opt.n) || 0) + '</td><td class="num ' + slpSign(g.opt && g.opt.avg) + '">' + slpPts(g.opt && g.opt.avg) + '</td></tr>';
      }).join('');
    }
    var head = [['Group'], ['Names', 1], ['Its way, 4+', 1], ['Rank skill', 1, 'The grade\\'s rank correlation with the 10-session move after market and sector'], ['Brier / base', 1], ['Options', 1], ['Option avg', 1]];
    function flipRead(x, k){ var b = (x.by || {})[k] || {}; return k + (b.avg == null ? '' : ' (' + slpPts(b.avg, 3) + (b.t == null ? '' : ', t ' + slpNum(b.t, 2)) + ')'); }
    var flips = (m.inputs || []).filter(function(x){ return x.flips; });
    var flipHtml = flips.length ? '<ul class="rgl-lines">' + flips.map(function(x){ return '<li><b>' + escapeHtml(slpInputName(x.key)) + '</b> works in ' + escapeHtml(x.flips.works.map(function(k){ return flipRead(x, k); }).join(' and ')) + ', points the wrong way in ' + escapeHtml(x.flips.against.map(function(k){ return flipRead(x, k); }).join(' and ')) + '.</li>'; }).join('') + '</ul>' : '<p class="evb-note">No input works in one market type and points the wrong way in another yet (needs 10 sessions of each).</p>';
    return '<p class="evb-lead">The same reads split by the market type at the run and by the Regime Lab cell, so a part of the engine that only works in one kind of market shows up.</p>' +
      (m.byMarket && m.byMarket.length ? slpTable(head, rows(m.byMarket)) : '<p class="hint">No market types logged yet.</p>') +
      (m.byCell && m.byCell.length ? '<details class="rgl-details slp-details"><summary>By Regime Lab cell</summary>' + slpTable(head, rows(m.byCell)) + '</details>' : '') +
      '<h4 class="slp-h4">Inputs that change sign with the market</h4>' + flipHtml;
  }
  function slpLossesHtml(d){
    var L = (d.diagnosis && d.diagnosis.losses) || {};
    if (!L.n) return '<p class="hint">No trade-grade name has a modeled option result yet.</p>';
    var h = L.how || {};
    var lead = '<p class="evb-lead">' + L.n + ' trade-grade names modeled, ' + slpPct(L.lossRate) + ' lost, average ' + slpPts(L.avg) + ' points after costs. Of ' + (h.losses || 0) + ' losses: ' + (h.fastStop || 0) + ' stopped within 3 sessions, ' + (h.slowStop || 0) + ' stopped later, ' + (h.timedOut || 0) + ' ran out of time; ' + (h.wrongWay || 0) + ' had the stock going the wrong way and ' + (h.rightWayLost || 0) + ' lost with the stock going the trade\\'s way (time decay or a move too small).</p>';
    function rows(list){ return (list || []).map(function(g){ return '<tr><td>' + escapeHtml(g.feature) + '</td><td>' + escapeHtml(SLP_MK[g.value] || g.value) + '</td><td class="num">' + g.n + '</td><td class="num">' + slpPct(g.lossRate) + '</td><td class="num ' + slpSign(g.avg) + '">' + slpPts(g.avg) + '</td><td class="num ' + slpSign(g.gap) + '">' + slpPts(g.gap) + '</td></tr>'; }).join(''); }
    var head = [['What'], ['Value'], ['Names', 1], ['Lost', 1], ['Average', 1], ['Vs the book', 1, 'Average after costs minus the whole book']];
    return lead +
      '<h4 class="slp-h4">Setups that lose more than the book</h4>' + (L.worst && L.worst.length ? slpTable(head, rows(L.worst)) : '<p class="evb-note">None yet (needs 15 names in a group and 3 points worse than the book).</p>') +
      '<h4 class="slp-h4">Setups that do better</h4>' + (L.best && L.best.length ? slpTable(head, rows(L.best)) : '<p class="evb-note">None yet.</p>');
  }
  // ---- Step 3: challengers (C1-C4) ----
  var SLP_CH_STATUS = { running: ['Running', 'evb-s-collect'], ready: ['Passed the check', 'evb-s-pass'], 'no-edge': ['No edge', 'evb-s-unclear'] };
  var SLP_CHECKS = [['sessions', '126 sessions finished'], ['trades', '40+ trades'], ['edge', '2+ points better'], ['halves', 'Both halves'], ['holdout', 'Newest fifth'], ['dropTop3', 'Without its best 3'], ['doubleCost', 'Costs doubled'], ['t', 't above the bar']];
  function slpChallengersHtml(d){
    var c = d.challengers;
    if (!c) return '<p class="hint">Challengers start with the weekly reports.</p>';
    var lead = '<p class="evb-lead">Each challenger is one small change from a fixed menu, picked from the weekly report: mute an input, lean harder on one, move the trade bar, keep only names with a positive stated option value, switch off a rule, or skip a side in a market type. It is judged only on runs after it started, on the same modeled options as a replica of the current rules (' + (c.replica ? c.replica.trades + ' trades, average ' + slpPts(c.replica.avg) + ' points' : 'no trades yet') + '). ' + c.trials + ' tried so far, so a passing t value must be ' + slpNum(c.tNeed, 2) + ' or more. Each is judged once, on the trades of its first 126 sessions, about 20 sessions after the last of them opened; one that is behind after 30 sessions is dropped early. Passing is a recommendation, never a change.</p>';
    var run = c.running || [];
    var runHtml = run.length ? run.map(function(x){
      var st = x.watch ? ['Watch', 'evb-s-ready'] : SLP_CH_STATUS[x.status] || SLP_CH_STATUS.running;
      var checks = SLP_CHECKS.map(function(k){ var okv = x.checks && x.checks[k[0]]; return '<span class="slp-check ' + (okv ? 'is-ok' : 'is-no') + '">' + (okv ? '✓' : '·') + ' ' + k[1] + '</span>'; }).join('');
      return '<div class="slp-ch"><div class="slp-ch-head"><b>' + escapeHtml(x.label) + '</b> <span class="evb-pill ' + st[1] + '">' + st[0] + '</span></div>' +
        '<div class="crd-dim">Started ' + escapeHtml(evbDate(x.start)) + ' · ' + x.sessions + (c.needSessions ? ' of ' + c.needSessions : '') + ' sessions · ' + x.trades + ' trades against ' + x.baseTrades + ' for the replica · ' + (x.live ? 'step 4 can apply it' : escapeHtml(x.setting || '')) + '</div>' +
        slpKpis([['Its average', slpPts(x.avg)], ['Replica', slpPts(x.baseAvg)], ['Better by', '<span class="' + slpSign(x.diff) + '">' + slpPts(x.diff) + '</span>'], ['Halves', (x.halves || []).map(function(h){ return slpPts(h); }).join(' / ')], ['t', slpNum(x.t, 2) + ' of ' + slpNum(x.tNeed, 2)]]) +
        '<div class="slp-checks">' + checks + '</div></div>';
    }).join('') : '<p class="hint">No challenger is running. The next weekly report starts one if the menu has a candidate.</p>';
    var ready = (c.ready || []).length ? '<h4 class="slp-h4">Passed the check</h4><ul class="rgl-lines">' + c.ready.map(function(r){ return '<li><b>' + escapeHtml(r.label) + '</b>, ' + slpPts(r.diff) + ' points a trade over the replica. ' + (r.live ? 'With your OK, self-tuning can apply it within its limits once it is switched on.' : 'Needs ' + escapeHtml(r.setting || 'an Owner decision') + '.') + '</li>'; }).join('') + '</ul>' : '';
    var done = (c.done || []).length ? '<details class="rgl-details slp-details"><summary>Finished (' + c.done.length + ')</summary>' + slpTable([['Challenger'], ['Ran'], ['Sessions', 1], ['Trades', 1], ['Better by', 1], ['Result']], c.done.map(function(x){ var st = SLP_CH_STATUS[x.status] || SLP_CH_STATUS['no-edge']; return '<tr><td>' + escapeHtml(x.label) + '</td><td>' + escapeHtml(evbDate(x.start)) + ' to ' + escapeHtml(evbDate(x.end)) + '</td><td class="num">' + (x.sessions || 0) + '</td><td class="num">' + (x.trades || 0) + '</td><td class="num ' + slpSign(x.diff) + '">' + slpPts(x.diff) + '</td><td><span class="evb-pill ' + st[1] + '">' + st[0] + '</span></td></tr>'; }).join('')) + '</details>' : '';
    return lead + runHtml + ready + done;
  }
  // Step 4: self-tuning (lib/self-loop/tune.mjs). Buttons post the Owner's
  // approve / decline / undo / restore to /api/auth/picks-loop; the next
  // build applies them.
  var SLP_TUNE_MODE = { off: ['Off', 'evb-s-unclear', 'SELF_TUNE=0 or LOOP=0: the engine runs its base settings.'], shadow: ['Shadow', 'evb-s-collect', 'Proposals are worked out and shown here; nothing applies to a pick.'], on: ['On', 'evb-s-pass', 'Changes apply from the next Top Picks run, inside the limits below.'] };
  var SLP_TUNE_BY = { loop: 'the loop', owner: 'Owner', 'auto-undo': 'auto-undo', base: 'base', restore: 'restore' };
  function slpTuneCheck(c){
    if (!c) return '—';
    if (c.status === 'watching') return slpNum(c.trades, 0) + ' of ' + slpNum(c.need, 0) + ' tuned trades decided';
    if (c.status === 'kept') return 'Kept on the newest ' + slpNum(c.trades, 0) + ' (' + slpPts(c.gap) + ' points against the base rules)';
    if (c.status === 'undo') return 'Undone (' + slpPts(c.gap) + ' points against the base rules)';
    return escapeHtml(String(c.status || '—'));
  }
  function slpTuneBtn(act, label, attrs){ return '<button type="button" class="slp-btn' + (act === 'decline' || act === 'undo' ? ' is-quiet' : '') + '" data-loop-act="' + act + '"' + (attrs || '') + '>' + escapeHtml(label) + '</button>'; }
  function slpTuneHtml(d){
    var t = d.tune;
    if (!t) return '<p class="hint">Self-tuning starts with the next full build.</p>';
    var m = SLP_TUNE_MODE[t.mode] || SLP_TUNE_MODE.shadow;
    var L = t.limits || {};
    var lead = '<p class="evb-lead">The only part of the loop that can change a live pick. Automatic, logged and undoable: input weights that drift toward what has lined up with the move (' + slpNum(L.wMin, 1) + 'x to ' + slpNum(L.wMax, 1) + 'x, at most ' + slpNum(L.wStep, 1) + ' a week), a mute for an input that points the wrong way, and the stated odds on each pick card. Each input is judged once every ' + (L.inputSessions || 126) + ' sessions, at a t of ' + (L.inputT || 3) + ' or more, and that verdict holds until the next. Waiting for your OK: the expected-value gate and any challenger that passed its check. All weights together move a name by at most ' + slpNum(L.maxDelta, 0) + ' points and never flip its side. ' + escapeHtml(m[2]) + '</p>';
    var state = t.live ? 'Live since ' + escapeHtml(evbDate(t.liveSince)) : t.mode === 'on' ? 'Switched on; starts ' + escapeHtml(evbDate(t.floor)) : t.mode === 'shadow' ? 'Shadow' : 'Off';
    var cur = t.current || {};
    var frozen = t.frozen ? '<div class="slp-alert" role="status"><b>Frozen since ' + escapeHtml(evbDate(t.frozen.since)) + ':</b> ' + escapeHtml(t.frozen.why) + '. No new self-changes until it clears; trading goes on and the market mode stays your brake.</div>' : '';
    var kpis = slpKpis([
      ['Mode', '<span class="evb-pill ' + m[1] + '">' + m[0] + '</span>', m[2]],
      ['Status', state],
      ['In use', escapeHtml(cur.summary || 'base settings') + ' (v' + (cur.n || 0) + ')'],
      ['Undo check', slpTuneCheck(cur.check), 'While tuned settings are in use, the newest ' + (L.undoTrades || 15) + ' decided trades since tuning left the base settings are compared with the base rules on the same runs; trailing by more than ' + Math.abs(L.undoGap || 5) + ' points a trade goes back to the base settings.'],
      ['Freeze check', t.freeze ? (t.freeze.streak + ' loss' + (t.freeze.streak === 1 ? '' : 'es') + ' in a row' + (t.freeze.avg20 != null ? ', last 20 ' + slpPct(t.freeze.avg20, 1) : '')) : '—', (L.freezeStreak || 6) + ' losses in a row, or the last 20 record trades under ' + (L.freezeAvg || -10) + '%, since tuning went live, freezes new self-changes.'],
    ]);
    var waiting = (t.waiting || []).length ? '<h4 class="slp-h4">Waiting on you</h4><ul class="slp-wait">' + t.waiting.map(function(w){
      return '<li><div><b>' + escapeHtml(w.label) + '</b>: ' + escapeHtml(w.why) + (w.setting ? '. <span class="crd-dim">' + escapeHtml(w.setting) + '</span>' : '') + '</div><div class="slp-btns">' + slpTuneBtn('approve', 'Approve', ' data-loop-target="' + escapeHtml(w.id) + '"') + slpTuneBtn('decline', 'Decline', ' data-loop-target="' + escapeHtml(w.id) + '"') + '</div></li>';
    }).join('') + '</ul><p class="evb-note">An approval applies at the next build while self-tuning is live; in shadow it is kept for when it goes live. A decline is not offered again for 60 sessions.</p>' : '<p class="hint">Nothing is waiting on you.</p>';
    var w = cur.settings && cur.settings.weights ? Object.keys(cur.settings.weights) : [];
    var weights = w.length ? slpTable([['Input'], ['Weight', 1]], w.map(function(k){ var v = cur.settings.weights[k]; return '<tr><td>' + escapeHtml(slpInputName(k)) + '</td><td class="num">' + (v === 0 ? 'muted' : slpNum(v, 2) + 'x') + '</td></tr>'; }).join('')) : '';
    var sh = t.shadow;
    var shadow = sh ? '<h4 class="slp-h4">' + (t.live ? 'Shadow path' : 'What it would apply') + '</h4><p class="crd-dim">' + escapeHtml(sh.summary) + (sh.d ? ', as of ' + escapeHtml(evbDate(sh.d)) : '') + '.</p>' +
      ((sh.changes || []).length ? slpTable([['Input'], ['From', 1], ['To', 1], ['Why']], sh.changes.map(function(c){ return '<tr><td>' + escapeHtml(slpInputName(c.key)) + '</td><td class="num">' + slpNum(c.from, 2) + '</td><td class="num">' + (c.to === 0 ? 'muted' : slpNum(c.to, 2)) + '</td><td>' + escapeHtml(c.why || '') + '</td></tr>'; }).join('')) : '') : '';
    var vers = (t.versions || []).length ? '<h4 class="slp-h4">Versions</h4>' + slpTable([['Version'], ['Settings', 'l'], ['Undo check', 'l'], ['']], t.versions.map(function(v){
      var btn = v.current ? (v.n > 0 ? slpTuneBtn('undo', 'Undo') : '<span class="crd-dim">in use</span>') : slpTuneBtn('restore', 'Restore', ' data-loop-version="' + v.n + '"');
      var why = (v.changes || []).length ? v.changes.map(function(c){ return slpInputName(c.key) + ' ' + slpNum(c.from, 1) + ' to ' + (c.to === 0 ? 'muted' : slpNum(c.to, 1)); }).join(', ') : (v.why || '');
      var made = v.d ? escapeHtml(evbDate(v.d)) + (v.by && v.by !== 'base' ? ', ' + escapeHtml(SLP_TUNE_BY[v.by] || v.by) : '') : escapeHtml(SLP_TUNE_BY[v.by] || '');
      return '<tr' + (v.current ? ' class="is-current"' : '') + '><td>v' + v.n + (v.current ? ' (in use)' : '') + '<br><span class="crd-dim">' + made + '</span></td><td class="l">' + escapeHtml(v.summary || '') + (why && why !== v.summary ? '<br><span class="crd-dim">' + escapeHtml(why) + '</span>' : '') + '</td><td class="l">' + slpTuneCheck(v.check) + '</td><td>' + btn + '</td></tr>';
    }).join('')) : '';
    var log = (t.log || []).length ? '<details class="rgl-details slp-details"><summary>Log (' + t.log.length + ')</summary><ul class="rgl-lines">' + t.log.map(function(x){ return '<li>' + escapeHtml(evbDate(x.d)) + ': ' + escapeHtml(x.msg) + '</li>'; }).join('') + '</ul></details>' : '';
    return lead + frozen + kpis + '<p class="crd-dim" id="slp-tune-status" role="status" aria-live="polite"></p>' + waiting + weights + shadow + vers + log;
  }
  function slpTuneSend(btn){
    var act = btn.getAttribute('data-loop-act');
    var body = { act: act };
    var target = btn.getAttribute('data-loop-target');
    var ver = btn.getAttribute('data-loop-version');
    if (target) body.target = target;
    if (ver != null) body.version = Number(ver);
    var ask = act === 'approve' ? 'Approve ' + target + '? It applies from the next build while self-tuning is live.' : act === 'undo' ? 'Undo the settings in use? An undo goes back to the settings before them; undoing an undo brings back what it took away.' : act === 'restore' ? 'Restore the settings of v' + ver + '?' : null;
    if (ask && typeof window.confirm === 'function' && !window.confirm(ask)) return;
    var status = $('slp-tune-status');
    if (status) status.textContent = 'Saving…';
    btn.disabled = true;
    fetch('/api/auth/picks-loop', { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(j){ if (!r.ok) throw new Error(j && j.error || ('HTTP ' + r.status)); return j; }); })
      .then(function(){ if (status) status.textContent = 'Saved. The next build applies it (every build reads your clicks).'; })
      .catch(function(err){ btn.disabled = false; if (status) status.textContent = 'Not saved: ' + String(err && err.message || err); });
  }
  function slpWireTune(root){
    if (!root || root.__slpTuneWired) return;
    root.__slpTuneWired = true;
    root.addEventListener('click', function(ev){
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-loop-act]') : null;
      if (b && !b.disabled) slpTuneSend(b);
    });
  }
  // S1: the count model's stated odds on a Top Picks card (live only).
  function loopOddsHtml(p){
    var o = p && p.loopOdds;
    if (!o || o.p10 == null) return '';
    var tip = 'From the self-improving loop count model (Owner Lab, Loop tab): past scored names in the same grade band, side and market type, shrunk toward the wider groups. Settings v' + o.v + '.' + (o.learning ? ' Still learning: fewer than 200 graded rows or 40 run days, so this is mostly the starting point.' : '');
    return '<div class="odds-line slp-odds' + (o.learning ? ' is-few' : '') + '" title="' + escapeHtml(tip) + '"><span class="odds-lbl">Loop odds</span> <b>' + slpPct(o.p10) + ' its way in 10 sessions</b> · option +25% first ' + slpPct(o.pTp) + ' · stated value <span class="' + slpSign(o.ev) + '">' + slpPts(o.ev) + ' pts</span>' + (o.learning ? ' <span class="acc-few">learning</span>' : '') + '</div>';
  }
  function renderSelfLoop(){
    var root = $('self-loop-root'); if (!root) return;
    var d = slpState.data;
    if (!d){ stateInto(root, slpState.error === 'not written yet' ? 'empty' : slpState.error ? 'failed' : 'loading', { name: 'Self-improving loop', detail: slpState.error === 'not written yet' ? 'It is written by every full build.' : slpState.error, retry: slpState.error && function(){ loadSelfLoop(true); } }); return; }
    var parts = [
      ['slp-status', 'Where the loop stands', slpStatusHtml],
      ['slp-report', 'Weekly report', slpReportHtml],
      ['slp-latest', 'Latest estimates', slpLatestHtml],
      ['slp-honesty', 'Are the stated odds honest?', slpHonestyHtml],
      ['slp-direction', 'Does the grade call direction?', slpDirectionHtml],
      ['slp-options', 'What would the planned option have made?', slpOptionsHtml],
      ['slp-gates', 'Which open-pick rules pay?', slpGatesHtml],
      ['slp-inputs', 'Which inputs still work?', slpInputsHtml],
      ['slp-markets', 'Where does the engine work?', slpMarketsHtml],
      ['slp-losses', 'How do the losses happen?', slpLossesHtml],
      ['slp-challengers', 'Paper challengers', slpChallengersHtml],
      ['slp-tune', 'Self-tuning', slpTuneHtml],
      ['slp-model', 'The model behind the odds', slpModelHtml],
      ['slp-history', 'Day by day', slpHistoryHtml],
    ];
    var nav = '<nav class="rgl-nav" aria-label="Loop sections">' + parts.map(function(p){ return '<a href="#' + p[0] + '">' + escapeHtml(p[1].replace(/\\?$/, '')) + '</a>'; }).join('') + '</nav>';
    root.innerHTML = nav + parts.map(function(p){ return slpSection(p[0], escapeHtml(p[1]), p[2](d)); }).join('') +
      '<p class="evb-note">Measurement only: nothing on this page changes a pick, a grade or the Track Record unless self-tuning is switched on. Built ' + escapeHtml(rglEt(d.builtAt)) + '. Rules version ' + escapeHtml(String(d.v || '')) + '.</p>';
    slpWireTune(root);
  }
  function loadSelfLoop(force){
    var status = $('owner-loop-status');
    if (!force && slpState.data && Date.now() - slpState.fetchedAt < 15 * 60 * 1000){ renderSelfLoop(); return; }
    if (slpState.loading) return;
    slpState.loading = true; slpState.error = null;
    if (status) status.textContent = 'Loading the loop…';
    renderSelfLoop();
    quantFetchJson(dataUrl('picks-loop.json')).then(function(row){
      slpState.data = row && typeof row === 'object' ? row : null; slpState.fetchedAt = Date.now(); slpState.loading = false;
      if (status) status.textContent = slpState.data ? 'Written by the ' + rglEt(slpState.data.builtAt) + ' build.' : 'No loop file yet.';
      renderSelfLoop();
    }).catch(function(err){
      slpState.loading = false; slpState.error = err && err.status === 404 ? 'not written yet' : String(err && err.message || err);
      if (status) status.textContent = 'The loop is not available yet.';
      renderSelfLoop();
    });
  }
`;
}
