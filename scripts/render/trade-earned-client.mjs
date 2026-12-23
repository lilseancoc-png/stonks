// What each trade really earned (lib/trade-earned.mjs, 2026-12-23): the panels
// that show the Owner-only trade-earned.json on Strategy engines (every engine
// on All engines, one engine on its Track record) and on the Top Picks Track
// Record (Breakdowns). Display only.
//
// Pasted into the app.js IIFE after renderEnginesJs(), so it reuses slpTable,
// slpSign, engPill, engDay, engName, engDetails, escapeHtml, $, dataUrl,
// quantFetchJson and VIEWS from that scope. ES5 only.
export function renderTradeEarnedJs() {
  return `
  // ---- What each trade really earned ----------------------------------------
  var ernState = { data: null, loading: false, error: null, at: 0 };
  var ERN_READ = { early: ['Too early', 'evb-s-collect'], unproven: ['Not proven', 'evb-s-unclear'], watch: ['Worth watching', 'evb-s-pass'], behind: ['Behind its list', 'evb-s-fail'] };
  var ERN_VS = { early: ['Too early', 'evb-s-collect'], unproven: ['No clear difference', 'evb-s-unclear'], watch: ['Options ahead', 'evb-s-pass'], behind: ['Options behind', 'evb-s-fail'] };
  var ERN_STOCK = [['market', 'Market', 'The stock’s usual swing with SPY (its beta over the 60 sessions before entry) times what SPY did'], ['list', 'Our list', 'What the average stock on our list did after its own swing with SPY'], ['sector', 'Sector', 'What the stock’s sector group did on top of our list'], ['left', 'The pick itself', 'The rest: what this stock did that the market, our list and its sector did not']];
  var ERN_OPT = [['curve', 'Curve', 'The gain or loss from the option’s exposure growing or shrinking as the stock moved (gamma)'], ['time', 'Time decay', 'What the passing days took from the premium'], ['vol', 'Volatility', 'What the change in implied volatility added or took'], ['cost', 'Costs', 'The spread paid to get in and out']];
  function ernLoad(){
    if (!HAS_OWNER_ACCESS || ernState.loading || (ernState.at && Date.now() - ernState.at < 5 * 60 * 1000)) return;
    ernState.loading = true;
    quantFetchJson(dataUrl('trade-earned.json')).then(function(j){ ernState.data = j && j.summary ? j : null; ernState.error = ernState.data ? null : 'none'; })
      .catch(function(err){ ernState.error = err && err.status === 404 ? 'none' : 'failed'; })
      .then(function(){
        ernState.loading = false; ernState.at = Date.now();
        var pg = $('page-pane-engines'); if (pg && !pg.hidden && engState.data) renderEngines();
        ernRenderPicks();
      });
  }
  function ernPts(v, dp){ return v == null || !isFinite(v) ? '—' : '<span class="' + slpSign(Number(Number(v).toFixed(dp))) + '">' + (Number(Number(v).toFixed(dp)) > 0 ? '+' : '') + Number(v).toFixed(dp) + '</span>'; }
  function ernWait(){
    if (!ernState.data) return '<p class="hint">' + (ernState.loading || !ernState.at ? 'Loading…' : ernState.error === 'failed' ? 'This report could not be loaded. Reload the page to try again.' : 'Not written yet. The next site build writes it from the closed trades.') + '</p>';
    return '';
  }
  function ernGroupName(g){ return g.group === 'shares' ? 'Shares' : g.group === 'put' ? 'Puts' : 'Calls'; }
  function ernVerdict(map, v, n, need){ var r = map[v] || map.early; return engPill(r[0], r[1]) + (v === 'early' && n < need ? '<div class="crd-dim">' + n + ' of ' + need + ' trades</div>' : ''); }
  // One table for one kind of trade. Shares are % of the share price, options
  // % of the premium, so the two never share a table.
  function ernTable(groups, opt, named){
    if (!groups.length) return '';
    var bar = ernState.data.summary.bar, dp = opt ? 1 : 2;
    var head = [[named ? 'Engine' : 'Trades', 'l'], ['Closed', 1, 'Closed trades split so far, and the entry weeks they came from'], ['Result', 1, opt ? 'Average result, % of the premium. The columns to the right add up to it' : 'Average result, % of the share price. The columns to the right add up to it']]
      .concat(ERN_STOCK.map(function(p){ return [p[1], 1, p[2]]; }), (opt ? ERN_OPT : [ERN_OPT[3]]).map(function(p){ return [p[1], 1, p[0] === 'cost' && !opt ? 'Trading cost, 0.1% a round trip' : p[2]]; }),
        [['Read on the pick', 'l', 'On “The pick itself”: worth watching from a t value of ' + bar.t + ', with one vote per entry week']]);
    var body = groups.map(function(g){
      return '<tr>' + ernNameCell(g, opt, named) + '<td class="num">' + g.n + '<div class="crd-dim">' + g.weeks + (g.weeks === 1 ? ' week' : ' weeks') + '</div></td><td class="num">' + ernPts(g.pnl, dp) + '%</td>' +
        ERN_STOCK.map(function(p){ return '<td class="num">' + ernPts(g.parts[p[0]], dp) + '</td>'; }).join('') +
        (opt ? ERN_OPT : [ERN_OPT[3]]).map(function(p){ return '<td class="num">' + ernPts(g.parts[p[0]], dp) + '</td>'; }).join('') +
        '<td class="l">' + ernVerdict(ERN_READ, g.verdict, g.n, bar.minTrades) + (g.leftT != null && g.verdict !== 'early' ? '<div class="crd-dim">t ' + Number(g.leftT).toFixed(1) + '</div>' : '') + '</td></tr>';
    }).join('');
    return slpTable(head, body);
  }
  function ernNameCell(g, opt, named){
    var name = named ? (g.book === 'picks' ? 'Top Picks' : engName(g.engine)) + (opt ? ' ' + ernGroupName(g).toLowerCase() : '') : ernGroupName(g);
    return '<td class="l"><b>' + escapeHtml(name) + '</b>' + (g.trial ? '<div class="crd-dim">Paper trials</div>' : '') + '</td>';
  }
  // Each option beside the shares its entry delta stood for.
  function ernVsTable(groups, named){
    var need = ernState.data.summary.bar.optionVsShares;
    return slpTable([[named ? 'Engine' : 'Trades', 'l'], ['Closed', 1], ['Option', 1, 'Average result, % of the premium'], ['Same exposure in shares', 1, 'What the shares behind the option’s entry delta would have made, in the same % of the premium, after share costs'], ['Option minus shares', 1], ['Option did better', 1], ['Read', 'l', 'A verdict needs ' + need + ' closed options']], groups.map(function(g){
      var v = g.vsShares || {};
      return '<tr>' + ernNameCell(g, true, named) + '<td class="num">' + g.n + '</td><td class="num">' + ernPts(g.pnl, 1) + '%</td><td class="num">' + ernPts(g.shares, 1) + '%</td><td class="num">' + ernPts(v.mean, 1) + '</td><td class="num">' + (v.better || 0) + ' of ' + g.n + '</td><td class="l">' + ernVerdict(ERN_VS, v.verdict, g.n, need) + (v.t != null && v.verdict !== 'early' ? '<div class="crd-dim">t ' + Number(v.t).toFixed(1) + '</div>' : '') + '</td></tr>';
    }).join(''));
  }
  function ernTables(groups, named){
    var shr = groups.filter(function(g){ return g.group === 'shares'; }), opt = groups.filter(function(g){ return g.group !== 'shares'; });
    return (shr.length ? '<h4 class="ern-h">Share trades, % of the share price</h4>' + ernTable(shr, false, named) : '') + (opt.length ? '<h4 class="ern-h">Options, % of the premium</h4>' + ernTable(opt, true, named) + '<h4 class="ern-h">Each option beside the same exposure in shares, % of the premium</h4>' + ernVsTable(opt, named) : '');
  }
  function ernTradeList(rows, key){
    if (!rows.length) return '';
    function part(k){ return function(r){ return r.parts[k] == null ? '<span class="crd-dim">—</span>' : ernPts(r.parts[k], r.kind === 'shares' ? 2 : 1); }; }
    var cols = [
      { label: 'Closed', cell: function(r){ return escapeHtml(engDay(r.exitDate)); }, sort: function(r){ return Date.parse(r.exitDate) || 0; } },
      { label: 'Trade', cell: function(r){ return '<b>' + escapeHtml(r.symbol) + '</b> ' + (r.kind === 'shares' ? '<span class="eng-side eng-shr">Shares</span>' : engSide(r.side)) + (r.trial ? '<div class="crd-dim">Paper trial</div>' : ''); }, sort: function(r){ return r.symbol; } },
      { label: 'Result', num: true, cell: function(r){ return ernPts(r.pnl, r.kind === 'shares' ? 2 : 1) + '%' + (r.record != null ? '<div class="crd-dim">' + (r.record > 0 ? '+' : '') + Number(r.record).toFixed(1) + '% on the record</div>' : ''); }, sort: function(r){ return r.pnl; } },
    ].concat(ERN_STOCK.concat(ERN_OPT).map(function(p){ return { label: p[1], title: p[2], num: true, cell: part(p[0]), sort: function(r){ return r.parts[p[0]] == null ? -1e9 : r.parts[p[0]]; } }; }));
    if (rows.some(function(r){ return r.shares != null; })) cols.push({ label: 'In shares', title: 'The same exposure held in shares, % of the premium', num: true, cell: function(r){ return r.shares == null ? '<span class="crd-dim">—</span>' : ernPts(r.shares, 1) + '%'; }, sort: function(r){ return r.shares == null ? -1e9 : r.shares; } });
    return engDetails('Trade by trade (newest ' + Math.min(rows.length, 60) + ' of ' + rows.length + ')', VIEWS.tableHtml(cols, rows.slice(0, 60), { key: key, tall: true, empty: 'No split trades yet.' }));
  }
  var ERN_LEAD = 'Every closed trade’s result split into what the market did, what our list did, what its sector did and what is left for the pick itself. The parts add up to the result.';
  // Options closed on a model price can't say what volatility or the spread did.
  function ernModel(books){
    var mod = 0;
    books.forEach(function(b){ mod += (ernState.data.model || {})[b] || 0; });
    return !mod ? '' : (mod + (books.length > 1 ? '' : books[0] === 'picks' ? ' Top Picks' : ' engine') + (mod === 1 ? ' option was' : ' options were') + ' closed on a model price, not a market quote, and ' + (mod === 1 ? 'is' : 'are') + ' left out');
  }
  function ernFoot(rows, books){
    var d = ernState.data, notes = [], mod = ernModel(books);
    if (mod) notes.push(mod);
    var daily = rows.filter(function(r){ return r.basis === 'daily'; }).length;
    if (daily) notes.push(daily + ' of ' + rows.length + ' use the day’s open or close for the market and the list, because the site did not save prices at that run');
    var est = rows.filter(function(r){ return r.px === 'est'; }).length;
    if (est) notes.push(est + ' option exits had no closing quote on file, so half the entry spread stands in for the cost of selling');
    if (d.waiting) notes.push('site-wide, ' + d.waiting + (d.waiting === 1 ? ' trade waits' : ' trades wait') + ' for daily closes');
    if ((d.skipped || []).length) notes.push('site-wide, ' + d.skipped.length + (d.skipped.length === 1 ? ' trade' : ' trades') + ' could not be split');
    return '<p class="evb-note">Each number is the average over the closed trades. Trades opened in the same week count as one when judging luck. Records only: nothing here changes a trade or a pick.' + (notes.length ? ' ' + notes.map(function(n){ return escapeHtml(n.charAt(0).toUpperCase() + n.slice(1)); }).join('. ') + '.' : '') + '</p>';
  }
  function ernNone(books){ var mod = ernModel(books); return '<p class="hint">No closed trade to split yet.' + (mod ? ' ' + escapeHtml(mod) + '.' : '') + '</p>'; }
  function ernEngineHtml(id){
    ernLoad();
    var wait = ernWait(); if (wait) return wait;
    var all = id === 'all';
    var groups = ernState.data.summary.groups.filter(function(g){ return all ? true : g.book === 'engine' && g.engine === id; });
    var rows = (ernState.data.rows || []).filter(function(r){ return all ? true : r.book === 'engine' && r.engine === id; });
    var books = all ? ['engine', 'picks'] : ['engine'];
    if (!groups.length) return ernNone(books);
    return '<p class="evb-note">' + ERN_LEAD + '</p>' + ernTables(groups, all) + (all ? '' : ernTradeList(rows, 'eng-earned-' + id)) + ernFoot(rows, books);
  }
  // Top Picks, on the Track Record's Breakdowns.
  function ernRenderPicks(){
    var box = $('an-earned'); if (!box || !HAS_OWNER_ACCESS) return;
    ernLoad();
    var body = ernWait();
    if (!body){
      var groups = ernState.data.summary.groups.filter(function(g){ return g.book === 'picks'; });
      var rows = (ernState.data.rows || []).filter(function(r){ return r.book === 'picks'; });
      // Trades wiped from this report stay out of the list; the averages say so.
      var d = accuracyState.data || {}, seen = {};
      (d.closed || []).concat(d.archive || []).forEach(function(e){ seen[tlTradeId(e)] = 1; });
      var shown = rows.filter(function(r){ return seen[r.id]; }), gone = rows.length - shown.length;
      body = !groups.length ? ernNone(['picks'])
        : '<p class="evb-note">' + ERN_LEAD + ' Each option is also scored beside the same exposure in shares: the shares its delta stood for at entry (sold short for a put, for comparison only). Results are at the real bid and ask.</p>' +
          ernTables(groups, false) + ernTradeList(shown, 'acc-earned') + (gone ? '<p class="evb-note">The averages include ' + gone + (gone === 1 ? ' trade' : ' trades') + ' no longer in this report.</p>' : '') + ernFoot(rows, ['picks']);
    }
    box.innerHTML = '<section class="evb-section slp-section ern-picks" id="acc-earned"><h3>What each trade really earned</h3>' + body + '</section>';
    if (VIEWS && VIEWS.rescan) VIEWS.rescan();
  }
`;
}
