// Valuation lab: Owner page (2026-11-17, Owner · Research, ?tab=valuation-lab).
// Round 2 (same day): eight methods, about 28 named environments (economy,
// Fed, market mood, policy and politics, oil and the dollar), a range of
// outcomes, and the story section (then vs now, last year vs the analysts vs
// our Earnings Forecast vs the price, what analysts or the model may miss).
// Renders the Owner-only valuation-lab.json written by every full bake
// (lib/valuation-lab.mjs) and recomputes every number in the browser with the
// same valuationLabFactory the bake and the MCP value_stock tool use, so a
// slider move updates the value, the gap read, the drivers, the football
// field and the rate x growth grid at once.
//
// Pasted into the app.js IIFE after renderQuantLabsJs(), so it reuses $,
// escapeHtml, dataUrl, quantFetchJson, VIEWS, rglEt and HAS_OWNER_ACCESS from
// that scope. Per-stock input changes are a per-device convenience in
// localStorage (stonks-valuation-v1); every read and write is guarded.
import { valuationLabFactory } from "../../lib/valuation-lab.mjs";
import { valuationUmbrellaFactory } from "../../lib/valuation-umbrella.mjs";

export function renderValuationLabJs() {
  return `
  // ---- Valuation lab (Owner page) --------------------------------------------
  var VL = (${valuationLabFactory.toString()})();
  // The umbrella (2026-11-30): rates, financing, policy, legal, demand and a
  // Taiwan tail over the lab's value, with odds you can change per stock.
  var VU = (${valuationUmbrellaFactory.toString()})(VL);
  var VU_STORE = 'stonks-valuation-umbrella-v1';
  var vlState = { data: null, error: null, pending: null, sym: null, inputs: null, defaults: null, scenario: null, inputsOpen: null };
  var VL_STORE = 'stonks-valuation-v1';
  var VL_COLORS = { dcf: '#4f7cff', earnings: '#12a37f', peers: '#d98a1c', history: '#0e9fb3', peg: '#d4507a', power: '#9b5de5', book: '#8c6a3f', street: '#7a8699' };

  function vlFin(x){ return typeof x === 'number' && isFinite(x); }
  function vlMoney(x){ if (!vlFin(x)) return '—'; var a = Math.abs(x); return '$' + (a >= 1000 ? Math.round(x).toLocaleString('en-US') : a >= 100 ? x.toFixed(1) : x.toFixed(2)); }
  function vlPct(x, d){ return vlFin(x) ? (x > 0 ? '+' : '') + x.toFixed(d == null ? 1 : d) + '%' : '—'; }
  function vlNum(x, d){ return vlFin(x) ? Number(x).toFixed(d == null ? 1 : d) : '—'; }
  function vlBig(x){ if (!vlFin(x)) return '—'; var a = Math.abs(x), s = x < 0 ? '-' : ''; return a >= 1e12 ? s + '$' + (a / 1e12).toFixed(2) + 'T' : a >= 1e9 ? s + '$' + (a / 1e9).toFixed(1) + 'B' : a >= 1e6 ? s + '$' + (a / 1e6).toFixed(0) + 'M' : s + '$' + a.toFixed(0); }
  function vlGapCls(x){ return !vlFin(x) ? '' : x >= 5 ? 'vl-up' : x <= -5 ? 'vl-down' : 'vl-flat'; }
  // Two decimals only where the slider steps need them (0.05, 0.25), else one.
  function vlDec(step){ return step < 0.1 || Math.abs(step * 2 - Math.round(step * 2)) > 1e-9 ? 2 : 1; }
  function vlFmtInput(def, v){ if (!vlFin(v)) return '—'; var dp = vlDec(def.step); return def.unit === 'x' ? Number(v).toFixed(dp) + 'x' : def.unit === 'bp' ? (v > 0 ? '+' : '') + Math.round(v) + 'bp' : def.unit === 'yrs' ? Math.round(v) + ' yrs' : def.unit === 'pp' ? (v > 0 ? '+' : '') + Number(v).toFixed(dp) + ' pts' : (def.min < 0 && v > 0 ? '+' : '') + Number(v).toFixed(dp) + '%'; }
  // Keep ?symbol= in the address in step with the stock on screen, so a
  // reload or a shared link opens the same one (only while this page is open).
  function vlUrl(sym){
    try {
      var u = new URL(location.href);
      if (u.searchParams.get('tab') !== 'valuation-lab' || u.searchParams.get('symbol') === sym) return;
      u.searchParams.set('symbol', sym);
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (_) {}
  }
  function vlWide(){ try { return !window.matchMedia || window.matchMedia('(min-width: 1101px)').matches; } catch (_) { return true; } }

  function vlSaved(){ try { var raw = localStorage.getItem(VL_STORE); var o = raw ? JSON.parse(raw) : {}; return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; } }
  function vlSave(sym, inputs){ try { var o = vlSaved(); if (inputs) o[sym] = inputs; else delete o[sym]; localStorage.setItem(VL_STORE, JSON.stringify(o)); } catch (_) {} }
  function vlClone(o){ return JSON.parse(JSON.stringify(o)); }
  function vuSaved(){ try { var raw = localStorage.getItem(VU_STORE); var o = raw ? JSON.parse(raw) : {}; return o && typeof o === 'object' ? o : {}; } catch (_) { return {}; } }
  function vuOdds(sym){ var o = vuSaved()[sym]; return o && typeof o === 'object' ? o : null; }
  function vuSave(sym, odds){ try { var o = vuSaved(); if (odds) o[sym] = odds; else delete o[sym]; localStorage.setItem(VU_STORE, JSON.stringify(o)); } catch (_) {} }

  function vlFetch(force){
    if (!HAS_OWNER_ACCESS) return Promise.resolve(null);
    if (!force && vlState.data) return Promise.resolve(vlState.data);
    if (vlState.pending) return vlState.pending;
    vlState.error = null;
    vlState.pending = quantFetchJson(dataUrl('valuation-lab.json')).then(function(d){
      vlState.data = d && d.rows ? d : null; vlState.pending = null; return vlState.data;
    }, function(err){
      vlState.pending = null; vlState.error = err && err.status === 404 ? 'not written yet' : String(err && err.message || err); return null;
    });
    return vlState.pending;
  }

  function vlSymbols(){
    var rows = (vlState.data && vlState.data.rows) || {};
    return Object.keys(rows).sort();
  }
  function vlRow(){ return vlState.data && vlState.sym ? vlState.data.rows[vlState.sym] : null; }

  function vlPick(sym){
    var rows = (vlState.data && vlState.data.rows) || {};
    if (!rows[sym]) sym = rows.NVDA ? 'NVDA' : vlSymbols()[0];
    if (!sym) return;
    vlState.sym = sym;
    vlState.scenario = null;
    VIEWS.set('valuation-lab.symbol', sym);
    vlUrl(sym);
    var def = VL.defaults(rows[sym]);
    vlState.defaults = def;
    var saved = vlSaved()[sym];
    vlState.inputs = saved && typeof saved === 'object' ? VL.normalize(Object.assign(vlClone(def.inputs), saved, { weights: Object.assign({}, def.inputs.weights, saved.weights || {}) })) : vlClone(def.inputs);
  }

  // ---- Pieces ----------------------------------------------------------------
  // Big news since the last report (labeling audit, 2026-11-29): the news
  // read's high-impact events for this stock (row.news, from the bake's
  // review list), the stock's move after SPY since each one (the market's
  // repricing) and, when the read stated a dollar size, a button that applies
  // the matching input change (the same chip as "News since the last report"
  // under More environments) with what it does to the model value.
  var VL_PRICED = { yes: 'looks priced in', partly: 'partly priced in', no: 'not priced in yet', against: 'the stock moved the other way', unclear: 'no move to read yet' };
  // Why it trades here (2026-12-01): the build's breakdown from
  // lib/price-explain.mjs at the default inputs. The move split into market /
  // peer group / own, four lenses of factors (up, down or context, with the
  // numbers and their source), what we could not see for this stock, and the
  // site-wide list of holes. Display only.
  var VLX_PULL = { up: ['Holds it up', 'vlx-up'], down: ['Holds it down', 'vlx-down'], mixed: ['Both ways', 'vlx-mixed'], context: ['Context', 'vlx-ctx'] };
  var VLX_STANCE = { supports: 'Holding the price up', weighs: 'Holding the price down', mixed: 'Pulling both ways', neutral: 'Not pushing either way' };
  function vlExplainHtml(row){
    var ex = row && row.explain;
    if (!ex || !ex.lenses) return '<div class="vl-card vlx"><h3 class="vl-h3">Why it trades here</h3><p class="hint">Not in this build yet: the first full build after this change writes it (VALUATION_EXPLAIN=0 turns it off).</p></div>';
    var sum = (ex.summary || []).map(function(t){ return '<li>' + escapeHtml(t) + '</li>'; }).join('');
    var at = ex.attribution, attr = '';
    if (at && at.windows && at.windows.length){
      var rows = at.windows.map(function(w){
        return '<tr><td>' + escapeHtml(w.label) + '</td><td class="' + vlGapCls(w.stock) + '"><b>' + vlPct(w.stock) + '</b></td><td>' + vlPct(w.market) + '</td><td>' + vlPct(w.group) + '</td><td class="' + vlGapCls(w.specific) + '">' + vlPct(w.specific) + '</td><td class="hint">' + vlPct(w.spy) + (vlFin(w.peers) ? ' / ' + vlPct(w.peers) : '') + '</td></tr>';
      }).join('');
      var v = at.variance || {};
      attr = '<div class="vlx-attr"><table class="vu-table vlx-t" data-nosort><thead><tr><th>Window</th><th>Stock</th><th>Market</th><th>' + escapeHtml(at.groupLabel || 'Peer group') + '</th><th>Its own</th><th>S&amp;P / peers</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<p class="hint">Market = beta (' + vlNum(at.beta, 2) + ') x the S&amp;P 500 move; group = the move of its ' + (at.peerCount || 0) + ' peers over the market x the measured load of the stock on them (' + vlNum(at.groupLoad, 2) + '); its own = the rest (news, flows, positioning). Over ' + (at.sessions || 0) + ' sessions, ' + vlNum(v.market, 0) + '% of the daily swings were the market, ' + vlNum(v.group, 0) + '% the group and ' + vlNum(v.specific, 0) + '% its own.</p></div>';
    }
    var order = ['fundamental', 'mechanical', 'technical', 'narrative'];
    var lenses = order.map(function(k){
      var L = ex.lenses[k]; if (!L) return '';
      var fs = (L.factors || []).map(function(f){
        var pl = VLX_PULL[f.pull] || VLX_PULL.context;
        return '<li class="vlx-f"><div class="vlx-fh"><span class="vlx-pill ' + pl[1] + '">' + pl[0] + '</span> <b>' + escapeHtml(f.label) + '</b></div><div class="vlx-ft">' + escapeHtml(f.text) + '</div>' +
          ((f.evidence || f.source) ? '<div class="vlx-fe">' + (f.evidence ? escapeHtml(f.evidence) : '') + (f.source ? (f.evidence ? ' · ' : '') + 'Source: ' + escapeHtml(f.source) : '') + '</div>' : '') + '</li>';
      }).join('');
      var cov = L.coverage || {};
      var blind = (L.blind || []).map(function(b){ return '<li>' + escapeHtml(b) + '</li>'; }).join('');
      var missing = (cov.missing || []).length ? '<p class="vlx-miss">Missing for this stock: ' + escapeHtml(cov.missing.join(', ')) + '.</p>' : '';
      return '<section class="vlx-lens"><div class="vlx-lh"><h4>' + escapeHtml(L.label) + '</h4><span class="vlx-stance vlx-s-' + escapeHtml(L.stance || 'neutral') + '">' + escapeHtml(VLX_STANCE[L.stance] || '') + '</span><span class="vlx-cov" title="Inputs this lens reads that this stock had">' + (cov.have || 0) + ' of ' + (cov.of || 0) + ' inputs</span></div>' +
        '<ul class="vlx-fl">' + (fs || '<li class="hint">Nothing to read here for this stock.</li>') + '</ul>' + missing +
        (blind ? '<details class="vlx-blind"><summary>What we could not see (' + (L.blind || []).length + ')</summary><ul>' + blind + '</ul></details>' : '') + '</section>';
    }).join('');
    return '<div class="vl-card vlx" id="vlx-card"><h3 class="vl-h3">Why it trades here</h3>' + (sum ? '<ul class="vlx-sum">' + sum + '</ul>' : '') + attr + '<div class="vlx-grid">' + lenses + '</div>' + vlHolesHtml() +
      '<p class="hint">From the build at the default inputs (your slider changes do not re-run it). Every reading comes from data the site already holds; nothing here is an AI call. Display only: it changes no pick, grade or engine.</p></div>';
  }
  // ---- Trends in money and prices (2026-12-01) ----------------------------
  // Which way rates, credit spreads, bond sales, hyperscaler capex and money
  // by sector are moving (market), and this stock's trends with what another
  // year of each would do to the value. Market trends tilt the umbrella's
  // rates and financing odds; the stock's trends are its seventh factor.
  var VLT_DIR = { up: ['Helps if it keeps going', 'vlx-up'], down: ['Hurts if it keeps going', 'vlx-down'], context: ['Context', 'vlx-ctx'] };
  var VLT_WORD = { up: 'Rising', down: 'Falling', flat: 'Flat', widening: 'Widening', tightening: 'Tightening', rising: 'Rising', falling: 'Falling', steady: 'Steady' };
  var VLT_TILT = { rates: ['higher for longer', 'cuts'], spreads: ['tighter credit', 'easier credit'], issuance: ['tighter credit', 'easier credit'], raising: ['tighter credit', 'easier credit'] };
  function vltMarketWord(k, m){
    if (k === 'capex') return m.dir === 'up' ? (m.slowing ? 'Rising, slowing' : 'Rising') : m.dir === 'down' ? 'Shrinking' : 'Holding';
    return (VLT_WORD[m.dir] || m.dir) + (m.early ? ' (early)' : '');
  }
  function vlTrendsHtml(row){
    var T = vlState.data && vlState.data.trends, tr = row && row.trends;
    if (!T && !tr) return '<div class="vl-card vlt"><h3 class="vl-h3">Trends: where money and prices are moving</h3><p class="hint">Not in this build yet: the first full build after this change writes it (VALUATION_TRENDS=0 turns it off).</p></div>';
    var mk = '';
    if (T){
      var ms = ['rates', 'spreads', 'issuance', 'raising', 'capex', 'flows'].map(function(k){
        var m = T[k]; if (!m || !m.read) return '';
        var tag = m.dir && m.dir !== 'unknown' && k !== 'flows' ? '<span class="vlx-pill vlx-ctx">' + escapeHtml(vltMarketWord(k, m)) + '</span> ' : '';
        var tw = VLT_TILT[k], sg = function(x){ return (x >= 0 ? '+' : '') + x; };
        var tilt = tw && m.tilt && (m.tilt.worse || m.tilt.lifted) ? ' Our odds move: chance of ' + tw[0] + ' ' + sg(m.tilt.worse) + ' points, chance of ' + tw[1] + ' ' + sg(m.tilt.lifted) + (k === 'rates' ? '.' : ' (scaled by how much credit bites the stock; credit trends together move these odds by at most 10 points).') : '';
        return '<li class="vlx-f"><div class="vlx-fh">' + tag + '<b>' + escapeHtml(m.label || k) + '</b></div><div class="vlx-ft">' + escapeHtml(m.read + tilt) + '</div>' + (m.source ? '<div class="vlx-fe">Source: ' + escapeHtml(m.source) + (m.asOf ? ' · as of ' + escapeHtml(String(m.asOf)) : '') + '</div>' : '') + '</li>';
      }).join('');
      mk = '<section class="vlx-lens"><div class="vlx-lh"><h4>The market</h4></div><ul class="vlx-fl">' + (ms || '<li class="hint">No market trend read in this build.</li>') + '</ul></section>';
    }
    var st = '';
    if (tr){
      var its = (tr.items || []).map(function(it){
        var pl = VLT_DIR[it.dir === 'up' || it.dir === 'down' ? (vlFin(it.effectPct) && it.effectPct < 0 ? 'down' : vlFin(it.effectPct) && it.effectPct > 0 ? 'up' : 'context') : 'context'];
        var eff = vlFin(it.effectPct) && it.effectPct !== 0 ? ' <b class="' + (it.effectPct > 0 ? 'vl-up' : 'vl-down') + '">' + (it.effectPct > 0 ? '+' : '') + vlNum(it.effectPct) + '%</b>' : '';
        var mv = it.moves && Object.keys(it.moves).length ? VU.describe({ add: it.moves, cash: 0 }, row) : '';
        return '<li class="vlx-f"><div class="vlx-fh"><span class="vlx-pill ' + pl[1] + '">' + pl[0] + '</span> <b>' + escapeHtml(it.label) + '</b>' + (it.early ? ' <small>early</small>' : '') + eff + '</div><div class="vlx-ft">' + escapeHtml(it.read) + '</div>' +
          '<div class="vlx-fe">' + (mv ? 'A year more: ' + escapeHtml(mv) + ' · ' : '') + (it.persistence ? 'we assume a ' + it.persistence + '% chance it keeps going (set by rule, not measured) · ' : '') + 'Source: ' + escapeHtml(it.source || '') + '</div></li>';
      }).join('');
      var head = tr.applies ? 'Together, another year of these trends moves the value ' + (tr.effectPct > 0 ? '+' : '') + vlNum(tr.effectPct) + '%. The umbrella below weighs three outcomes: they keep going (' + (tr.odds ? Math.round(tr.orient > 0 ? tr.odds.lifted : tr.odds.worse) : '—') + '%), they turn half back (' + (tr.odds ? Math.round(tr.orient > 0 ? tr.odds.worse : tr.odds.lifted) : '—') + '%; money raising only stops, it never reverses) or they stall (the rest, no change). These chances are set by rule, not measured yet.' : (tr.note || 'No trend with a priced move for this stock.');
      st = '<section class="vlx-lens"><div class="vlx-lh"><h4>This stock</h4></div><p class="vlx-ft">' + escapeHtml(head) + '</p><ul class="vlx-fl">' + (its || '<li class="hint">No trend read for this stock.</li>') + '</ul></section>';
    }
    return '<div class="vl-card vlt" id="vlt-card"><h3 class="vl-h3">Trends: where money and prices are moving</h3><div class="vlx-grid">' + mk + st + '</div>' +
      '<p class="hint">Rules written before looking at any stock: a trend counts when it holds over one and three months (or 20 and 60 sessions); a fresh turn counts as early and less. Sector strength and the price trend move only the risk premium, as momentum, not cash flow, and together by at most 0.15 points. Capex is priced as a second year beyond the path the analysts already have. From the build at the default inputs; the umbrella below prices them. Display only: it changes no pick, grade or engine.</p></div>';
  }
  function vlHolesHtml(){
    var h = vlState.data && vlState.data.explainHoles;
    if (!h || !h.names) return '';
    var LBL = { fundamental: 'Fundamental', mechanical: 'Flows and positioning', technical: 'Technical', narrative: 'News and sentiment' };
    var miss = [];
    Object.keys(h.missing || {}).forEach(function(k){ Object.keys(h.missing[k] || {}).forEach(function(m){ miss.push({ lens: LBL[k] || k, what: m, n: h.missing[k][m] }); }); });
    miss.sort(function(a, b){ return b.n - a.n; });
    var mrows = miss.map(function(x){ return '<tr><td>' + escapeHtml(x.lens) + '</td><td>' + escapeHtml(x.what) + '</td><td><b>' + x.n + '</b> of ' + h.names + '</td></tr>'; }).join('');
    var nrows = (h.notCollected || []).map(function(x){ return '<tr><td>' + escapeHtml(LBL[x.lens] || x.lens) + '</td><td><b>' + escapeHtml(x.what) + '</b><br><span class="hint">' + escapeHtml(x.why) + '</span></td><td>' + escapeHtml(x.free) + '</td></tr>'; }).join('');
    return '<details class="vlx-holes"><summary>Where our data is thin, across all ' + h.names + ' names</summary>' +
      (mrows ? '<h4>Inputs we collect but some names lack</h4><div class="vlx-scroll"><table class="vu-table" data-nosort><thead><tr><th>Lens</th><th>Input</th><th>Missing for</th></tr></thead><tbody>' + mrows + '</tbody></table></div>' : '') +
      (nrows ? '<h4>Data the site does not collect yet</h4><div class="vlx-scroll"><table class="vu-table" data-nosort><thead><tr><th>Lens</th><th>What and why</th><th>Free source</th></tr></thead><tbody>' + nrows + '</tbody></table></div>' : '') + '</details>';
  }
  // Reality checks (2026-12-22): the growth the price needs against how often
  // companies like it delivered that, red flags in its own SEC filings, and
  // how much of its sales rest on a few customers.
  var VL_FLAG = { serious: ['Red flag', 'high'], watch: ['Watch', 'medium'], clear: ['Clear', 'ok'], unread: ['Not read yet', 'medium'] };
  function vlSafeLink(u){ var s = String(u || ''); return s.indexOf('https://') === 0 ? s : ''; }
  function vlFiledHtml(fl){
    if (!fl) return '';
    var lv = VL_FLAG[fl.level] || VL_FLAG.unread;
    var li = (fl.items || []).map(function(x){
      var link = vlSafeLink(x.link);
      return '<li>' + escapeHtml(x.label) + (x.open ? '' : ' <span class="hint">(' + (x.cured ? 'since filed, ' + escapeHtml(x.cured) : 'past') + ')</span>') + ' · ' + escapeHtml(x.form || '') + ' ' + escapeHtml(x.date || '') + (link ? ' <a class="book-more" href="' + escapeHtml(link) + '" target="_blank" rel="noopener">Filing</a>' : '') + (x.quote ? '<div class="vl-news-n">"' + escapeHtml(String(x.quote).slice(0, 320)) + '"</div>' : '') + '</li>';
    }).join('');
    return '<h4 class="slp-h4">Its own SEC filings</h4><p><span class="vl-news-imp vl-news-' + lv[1] + '">' + lv[0] + '</span> ' + (li ? '' : escapeHtml(fl.read || '')) + '</p>' + (li ? '<ul class="ql-lines">' + li + '</ul>' : '');
  }
  function vlCustomersHtml(c){
    if (!c || !((c.customers || []).length || (c.groups || []).length)) return '';
    var rows = (c.customers || []).concat(c.groups || []).map(function(x){ return escapeHtml(x.name) + ' ' + Math.round(x.share * 100) + '%' + (x.segment ? ' (' + escapeHtml(x.segment) + ')' : ''); }).join(' · ');
    return '<h4 class="slp-h4">Largest customers</h4><p>' + rows + ' <span class="hint">of revenue, ' + escapeHtml(c.basis === 'annual' ? 'year' : c.basis === 'quarter' ? 'quarter' : 'year to date') + ' to ' + escapeHtml(c.periodEnd || '') + (vlFin(c.topSum) && c.customers.length > 1 ? ' (together ' + Math.round(c.topSum * 100) + '%)' : '') + '. As named in its ' + escapeHtml(c.form || 'SEC') + ' report; companies must list customers of 10% or more.</span></p>';
  }
  function vlChecksHtml(row, a){
    var o = a.outside, parts = '';
    if (o && o.lines && o.lines.length){
      var tag = o.level === 'rare' ? ['Rare', 'high'] : o.level === 'uncommon' ? ['Uncommon', 'medium'] : ['In line with history', 'ok'];
      parts += '<h4 class="slp-h4">Growth the price needs, against history</h4><p><span class="vl-news-imp vl-news-' + tag[1] + '">' + tag[0] + '</span> <button type="button" class="vl-preset' + (vlState.scenario === 'outside' ? ' vl-on' : '') + '" data-vl-preset="outside" title="Set growth to what the middle company like it went on to do">Try the outside view</button></p><ul class="ql-lines">' +
        o.lines.map(function(x){ return '<li>' + escapeHtml(x) + '</li>'; }).join('') + '</ul>' + (row.outside && row.outside.caveat ? '<p class="hint">Fiscal years since ' + escapeHtml(row.outside.from) + '. ' + escapeHtml(row.outside.caveat) + '</p>' : '');
    }
    parts += vlFiledHtml(row.filings) + vlCustomersHtml(row.concentration);
    return parts ? '<div class="vl-card vl-news" id="vl-checks"><h3 class="vl-h3">Reality checks</h3>' + parts + '</div>' : '';
  }
  // What the market has priced (2026-12-22): the growth today's price needs
  // beside the analysts' and the company's own guide, and the chances option
  // prices put on this stock's key prices.
  var VL_GAP = { 'much-less': ['Priced for far less', 'medium'], less: ['Priced for a little less', 'ok'], same: ['In line', 'ok'], more: ['Priced for a little more', 'ok'], 'much-more': ['Priced for far more', 'high'] };
  function vlChance(p){ return !vlFin(p) ? '—' : p < 0.01 ? 'under 1%' : p > 0.99 ? 'over 99%' : Math.round(p * 100) + '%'; }
  function vlWhole(x){ return vlFin(x) && x >= 100 ? '$' + Math.round(x).toLocaleString('en-US') : vlMoney(x); }
  function vlDay(iso){ var d = new Date(String(iso) + 'T12:00:00Z'); return isFinite(d) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''; }
  function vlOutlookHtml(row){
    var g = row.gap, o = row.odds, html = '';
    if (!g && !o) return '';
    if (g){
      var t = VL_GAP[g.verdict];
      html += (t ? '<p><span class="vl-news-imp vl-news-' + t[1] + '">' + t[0] + '</span></p>' : '') + '<ul class="ql-lines">' + (g.lines || []).map(function(x){
        var link = g.gpuRent && x === g.gpuRent.line ? vlSafeLink(g.gpuRent.url) : '';
        return '<li>' + escapeHtml(x) + (link ? ' <a class="book-more" href="' + escapeHtml(link) + '" target="_blank" rel="noopener">Market</a>' : '') + '</li>';
      }).join('') + '</ul>';
    }
    if (o && (o.expiries || []).length){
      html += '<h4 class="slp-h4">Odds from option prices</h4><div class="acc-tscroll"><table class="acc-qtable vu-table vl-odds" data-nosort><thead><tr><th scope="col">Price</th>' + o.expiries.map(function(e){ return '<th scope="col" class="num">By ' + escapeHtml(vlDay(e.date)) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        '<tr><td><b>Range covering 80%</b></td>' + o.expiries.map(function(e){ return '<td class="num">' + (vlFin(e.lo) && vlFin(e.hi) ? vlWhole(e.lo) + ' to ' + vlWhole(e.hi) : '—') + '<small>usual move ±' + vlNum(e.movePct, 0) + '%</small></td>'; }).join('') + '</tr>' +
        (o.levels || []).map(function(l){ return '<tr><td><b>' + (l.side === 'below' ? 'Below ' : 'Above ') + vlWhole(l.price) + '</b><div class="vl-detail">' + escapeHtml(l.label) + ', ' + vlPct(l.awayPct, 0) + ' from here</div></td>' + l.odds.map(function(x){ return '<td class="num">' + (x ? vlChance(x.past) + '<small>touches it: ' + vlChance(x.touch) + '</small>' : '—') + '</td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div><p class="hint">The chance of closing past each price on that date, and of touching it on the way (about twice that). ' + escapeHtml(vlState.data && vlState.data.oddsNote || '') + '</p>';
    }
    return '<div class="vl-card" id="vl-outlook"><h3 class="vl-h3">What the market has priced</h3>' + html + '</div>';
  }
  function vlNewsHtml(row){
    var list = row && row.news ? row.news : [];
    if (!list.length) return '';
    var items = list.map(function(n){
      var pr = n.priced || {}, bits = [];
      var when = n.at ? String(n.at).slice(0, 10) : '';
      var head = '<span class="vl-news-imp vl-news-' + escapeHtml(n.impact || 'medium') + '">' + escapeHtml(n.impact === 'high' ? 'High impact' : 'Medium impact') + '</span>' + (n.review ? '<span class="vl-news-rev">Needs review</span>' : '') +
        ' <b>' + escapeHtml(n.label || n.type || 'News') + '</b>' + (vlFin(n.surprise) ? ' (surprise ' + (n.surprise > 0 ? '+' : '') + n.surprise + ')' : '') + (when ? ' · ' + escapeHtml(when) : '');
      var what = n.detail || n.title || '';
      if (vlFin(pr.ownPct) || vlFin(pr.afterSpyPct)) bits.push('Stock ' + (vlFin(pr.ownPct) ? vlPct(pr.ownPct) + (pr.vs === 'the market' || !pr.vs ? ' after the market' : ' against ' + pr.vs + (vlFin(pr.groupPct) ? ' (which moved ' + vlPct(pr.groupPct) + ')' : '')) : vlPct(pr.afterSpyPct) + ' after SPY') + ' since' + (vlFin(pr.needPct) ? ' (a full reaction to news this size is about ' + pr.needPct.toFixed(1) + '%)' : '') + (VL_PRICED[pr.state] ? ': ' + VL_PRICED[pr.state] : '') + '.');
      if (n.preset && vlFin(n.modelMovePct)) bits.push('Matching input change moves the model value ' + vlPct(n.modelMovePct) + ' (to ' + vlMoney(n.valueWith) + ').');
      if (n.why && n.why.length) bits.push('Why flagged: ' + n.why.join('; ') + '.');
      var okLink = n.link && (String(n.link).toLowerCase().indexOf('https://') === 0 || String(n.link).toLowerCase().indexOf('http://') === 0);
      var src = okLink ? ' <a class="book-more" href="' + escapeHtml(n.link) + '" target="_blank" rel="noopener">Source</a>' : (n.source ? ' <span class="hint">' + escapeHtml(n.source) + '</span>' : '');
      var btn = n.preset ? ' <button type="button" class="vl-preset' + (vlState.scenario === n.id ? ' vl-on' : '') + '" data-vl-preset="' + escapeHtml(n.id) + '" title="' + escapeHtml(n.preset.note || '') + '">Try it in the model</button>' : '';
      return '<li class="vl-news-i"><div class="vl-news-h">' + head + '</div><div class="vl-news-t">' + escapeHtml(what) + src + btn + '</div>' + (bits.length ? '<div class="vl-news-n">' + escapeHtml(bits.join(' ')) + '</div>' : '') + '</li>';
    }).join('');
    return '<div class="vl-card vl-news"><h3 class="vl-h3">Big news since the last report</h3><ul class="vl-news-l">' + items + '</ul><p class="hint">From the news read: an event is high impact when it is a major surprise, lasts quarters, or its stated size is large next to the company. Nothing is applied by itself; the button sets the matching input so you can see the model reprice.</p></div>';
  }
  // ---- The umbrella --------------------------------------------------------
  // Clean (the lab at your inputs, no worries), the Mingstreet value (every
  // combination of the seven factors weighted by its odds), lifted (worries
  // gone, demand intact) and stress, then why the price sits where it does
  // and where we sit against the analysts, the factors with their odds (you
  // can change them), the bridge from clean to ours, and what would change it.
  function vuLadder(why, ev, row){
    var pts = why.ladder.filter(function(x){ return vlFin(x.value); });
    if (pts.length < 2) return '';
    var vals = pts.map(function(x){ return x.value; });
    var mn = Math.min.apply(null, vals), mx = Math.max.apply(null, vals), pad = (mx - mn) * 0.06 || mx * 0.1;
    mn = Math.max(0, mn - pad); mx = mx + pad;
    var W = 720, L = 30, R = 30, rowH = 20, H = pts.length * rowH + 44;
    function X(v){ return L + (v - mn) / (mx - mn) * (W - L - R); }
    var s = '<svg class="vu-ladder" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Where the price, our values and the analysts\\' targets sit">';
    for (var t = 0; t <= 4; t++){ var tv = mn + (mx - mn) * t / 4, tx = X(tv); s += '<line x1="' + tx + '" x2="' + tx + '" y1="6" y2="' + (H - 26) + '" class="vl-grid"/><text x="' + tx + '" y="' + (H - 10) + '" text-anchor="middle" class="vl-tick">' + escapeHtml(vlMoney(tv)) + '</text>'; }
    if (vlFin(ev.stress) && vlFin(ev.lifted)) s += '<rect x="' + X(ev.stress) + '" y="4" width="' + Math.max(2, X(ev.lifted) - X(ev.stress)) + '" height="' + (H - 32) + '" class="vu-span"><title>' + escapeHtml('Stress to lifted: ' + vlMoney(ev.stress) + ' to ' + vlMoney(ev.lifted)) + '</title></rect>';
    pts.forEach(function(p, i){
      var y = 14 + i * rowH, x = X(p.value), right = x > W * 0.62;
      s += '<circle cx="' + x + '" cy="' + y + '" r="' + (p.kind === 'price' || p.kind === 'ours' ? 6 : 4.5) + '" class="vu-pt vu-' + p.kind + '"><title>' + escapeHtml(p.label + ': ' + vlMoney(p.value)) + '</title></circle>';
      s += '<text x="' + x + '" y="' + (y + 4) + '" dx="' + (right ? -10 : 10) + '"' + (right ? ' text-anchor="end"' : '') + ' class="vu-lt vu-lt-' + p.kind + '">' + escapeHtml(p.label + ' ' + vlMoney(p.value)) + '</text>';
    });
    // A phone gets the same points as a list (the chart's text is too small there).
    var list = '<ol class="vu-ladder-list">' + pts.slice().reverse().map(function(p){ return '<li class="vu-li-' + p.kind + '"><span>' + escapeHtml(p.label) + '</span><b>' + vlMoney(p.value) + '</b></li>'; }).join('') + '</ol>';
    return s + '</svg>' + list;
  }
  function vuHtml(row, a, ev0){
    if (!row.umbrella){
      var off = vlState.data && !vlState.data.umbrella;
      return '<div class="vl-card vu"><h3 class="vl-h3">The umbrella: rates, credit, policy, legal, demand and trends</h3><p class="hint">' + (off ? 'Not in this build yet (the umbrella is switched off with VALUATION_UMBRELLA=0, or the first build since it shipped has not run).' : 'No umbrella read for this stock.') + '</p></div>';
    }
    if (row.umbrella.error) return '<div class="vl-card vu"><h3 class="vl-h3">The umbrella</h3><p class="hint">The build could not read the umbrella for this stock (' + escapeHtml(row.umbrella.error) + ').</p></div>';
    var odds = vuOdds(row.symbol);
    var ev = ev0 || VU.evaluate(row, vlState.inputs, odds);
    if (!ev || !vlFin(ev.today)) return '<div class="vl-card vu"><h3 class="vl-h3">The umbrella</h3><p class="hint">No value at these inputs.</p></div>';
    var why = VU.whyPriced(row, ev, a.implied, a.result.inputs) || { lines: [], ladder: [], verdict: null };
    var k = [
      ['Mingstreet value', vlMoney(ev.today), 'odds-weighted, ' + vlPct(ev.gapPct) + ' vs the price'],
      ['Clean', vlMoney(ev.clean), 'the lab at your inputs, no worries'],
      ['Lifted', vlMoney(ev.lifted), 'worries lift, demand intact'],
      ['Stress', vlMoney(ev.stress), 'every worry comes true'],
      ['Worth more than the price', vlFin(ev.chanceAbove) ? Math.round(ev.chanceAbove) + '%' : '—', 'across the ' + ev.combos + ' combinations, by their odds'],
      ['Price implies', ev.together && vlFin(ev.together.pct) ? Math.round(ev.together.pct) + '% each' : ev.together && ev.together.why === 'above' ? 'all clear' : ev.together && ev.together.why === 'below' ? 'all worse' : '—', 'chance every worry comes true; ours average ' + (vlFin(ev.oursAvgWorse) ? Math.round(ev.oursAvgWorse) + '%' : '—')]
    ];
    var kp = '<div class="mm-kpis vl-kpis vu-kpis">' + k.map(function(x, i){ return '<div class="mm-kpi' + (i === 0 ? ' vu-main' : '') + '"><span>' + escapeHtml(x[0]) + '</span><b>' + x[1] + '<small>' + escapeHtml(x[2]) + '</small></b></div>'; }).join('') + '</div>';
    var verdict = why.verdict ? '<p class="vl-headline">' + escapeHtml(why.verdict.text) + '</p>' : '';
    var whyBlock = '<details class="vu-why" open><summary>Why it is priced this way, and where we sit against the analysts</summary>' + vuLadder(why, ev, row) +
      '<ul class="ql-lines">' + why.lines.map(function(l){ return '<li>' + escapeHtml(l.text) + '</li>'; }).join('') + '</ul></details>';
    // Factors with editable odds.
    var rowsHtml = ev.factors.map(function(F){
      if (!F.applies) return '<tr class="vu-na"><td><b>' + escapeHtml(F.label) + '</b><div class="vl-detail">' + escapeHtml(F.note || 'Not counted for this stock.') + '</div></td><td colspan="4" class="hint">Not counted</td></tr>';
      var w = F.states[0], l = null;
      F.states.forEach(function(st){ if (st.id === 'lifted') l = st; if (st.id === 'worse') w = st; });
      function oddsIn(id, v, label){ return '<label class="vu-odds"><span>' + escapeHtml(label) + '</span><input type="number" min="0" max="95" step="1" inputmode="numeric" value="' + Math.round(v) + '" data-vu-odds="' + F.key + '" data-vu-state="' + id + '" aria-label="' + escapeHtml(F.label + ': chance of ' + label) + '">%</label>'; }
      var oddsCell = oddsIn('worse', F.odds.worse, w.label) + (l ? oddsIn('lifted', F.odds.lifted, l.label) : '') + '<small>As now ' + Math.round(F.odds.now) + '%' + (F.changed ? ' · changed by you' : '') + '</small>';
      var imp = F.implied ? (vlFin(F.implied.pct) ? Math.round(F.implied.pct) + '%' : 'not alone') : '—';
      var impTitle = F.implied && F.implied.note ? F.implied.note : 'The chance of "' + w.label + '" that makes our value equal the price, the other factors at their odds.';
      var dWorse = F.inputs && F.inputs.worse ? VU.describe(F.inputs.worse, row) : '', dLift = F.inputs && F.inputs.lifted ? VU.describe(F.inputs.lifted, row) : '';
      var detail = '<details class="vu-fd"><summary>Why these odds, and what each state does</summary><ul class="ql-lines">' + (F.why || []).map(function(x){ return '<li>' + escapeHtml(x) + '</li>'; }).join('') + '</ul>' +
        (F.note ? '<p class="vl-cap">' + escapeHtml(F.note) + '</p>' : '') +
        '<p class="vl-cap"><b>' + escapeHtml(w.label) + ':</b> ' + escapeHtml(dWorse || 'no input change') + '. ' + escapeHtml(F.trigger.worse) + (l ? ' <b>' + escapeHtml(l.label) + ':</b> ' + escapeHtml(dLift || 'no input change') + '. ' + escapeHtml(F.trigger.lifted) : '') + '</p></details>';
      return '<tr><td><b>' + escapeHtml(F.label) + '</b>' + detail + '</td><td class="vu-oc">' + oddsCell + '</td>' +
        '<td class="num">' + vlMoney(w.value) + '<small class="vl-down">' + (vlFin(F.moveIfWorse) ? (F.moveIfWorse >= 0 ? '+' : '-') + vlMoney(Math.abs(F.moveIfWorse)) : '') + '</small></td>' +
        '<td class="num">' + (l ? vlMoney(l.value) + '<small class="vl-up">' + (vlFin(F.moveIfLifted) ? (F.moveIfLifted >= 0 ? '+' : '-') + vlMoney(Math.abs(F.moveIfLifted)) : '') + '</small>' : '—') + '</td>' +
        '<td class="num" title="' + escapeHtml(impTitle) + '">' + escapeHtml(imp) + '<small>we say ' + Math.round(F.odds.worse) + '%</small></td></tr>';
    }).join('');
    var table = '<h4 class="slp-h4">The ' + (ev.factors.length === 7 ? 'seven' : ev.factors.length) + ' factors <button type="button" class="ql-linkbtn" data-vu-reset' + (odds ? '' : ' hidden') + '>Reset odds</button></h4><div class="acc-tscroll"><table class="acc-qtable vu-table" data-nosort><thead><tr><th>Factor</th><th>Our odds</th><th class="num">If worse</th><th class="num">If lifted</th><th class="num">Price implies (worse)</th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
      '<p class="vl-cap">If worse / if lifted = the Mingstreet value when that factor settles that way and the others stay at their odds (change from ours below). Price implies = the chance of the worse state that alone makes our value equal the price; "not alone" means no chance of that one factor gets there.</p>';
    // How big tighter export rules could be, by who says so (baked at the
    // lab's own inputs, the other factors at their odds).
    var pol = (row.umbrella.exposure && row.umbrella.exposure.policy) || {}, ladder = '';
    if (pol.ladder && pol.ladder.length) ladder = '<h4 class="slp-h4">If export rules tighten: how big, by who says so</h4><div class="acc-tscroll"><table class="acc-qtable vu-rungs" data-nosort><thead><tr><th>Size of the hit</th><th class="num">Share of sales</th><th class="num">Dollars</th><th class="num">Value then</th></tr></thead><tbody>' + pol.ladder.map(function(r){
      return '<tr><td><b>' + escapeHtml(r.label) + '</b>' + (r.used ? ' <span class="evb-pill evb-s-unclear">Our worse case</span>' : '') + '<div class="vl-detail">' + escapeHtml(r.from || '') + '</div></td><td class="num">' + vlNum(r.share * 100, 1) + '%</td><td class="num">' + (vlFin(r.usd) ? vlBig(r.usd) : '—') + '</td><td class="num">' + (vlFin(r.value) ? vlMoney(r.value) : '—') + '</td></tr>';
    }).join('') + '</tbody></table></div><p class="vl-cap">Smallest to largest. Values use the lab\\'s own inputs with the other factors at their odds, so they do not move with changes you make here. The SEC split shows where customers are billed, not where the product ends up.</p>';
    // Bridge from clean to ours.
    var mxd = 0; ev.bridge.forEach(function(b){ if (vlFin(b.delta)) mxd = Math.max(mxd, Math.abs(b.delta)); });
    var bridge = '<h4 class="slp-h4">From clean to the Mingstreet value</h4><div class="vl-tornado vu-bridge"><div class="vl-tr"><span class="vl-tr-l">Clean value</span><span></span><span class="vl-tr-v">' + vlMoney(ev.clean) + '</span></div>' + ev.bridge.map(function(b){
      var wd = mxd > 0 && vlFin(b.delta) ? Math.max(0.6, Math.abs(b.delta) / mxd * 50) : 0, left = b.delta < 0 ? 50 - wd : 50;
      return '<div class="vl-tr"><span class="vl-tr-l">' + escapeHtml(b.label) + '</span><span class="vl-tr-bar"><i class="' + (b.delta < 0 ? 'vu-neg' : 'vu-pos') + '" style="left:' + left.toFixed(2) + '%;width:' + wd.toFixed(2) + '%"></i><em></em></span><span class="vl-tr-v">' + (vlFin(b.delta) ? (b.delta >= 0 ? '+' : '-') + vlMoney(Math.abs(b.delta)) : '—') + '</span></div>';
    }).join('') + '<div class="vl-tr"><span class="vl-tr-l"><b>Mingstreet value</b></span><span></span><span class="vl-tr-v"><b>' + vlMoney(ev.today) + '</b></span></div></div>' +
      '<p class="vl-cap">Each factor\\'s odds switched on in turn, in the order shown; the steps add up to the gap between clean and ours.</p>';
    // What would change it.
    var moves = [];
    ev.factors.forEach(function(F){
      if (!F.applies) return;
      var wl = '', ll = '';
      F.states.forEach(function(st){ if (st.id === 'worse') wl = st.label; if (st.id === 'lifted') ll = st.label; });
      if (vlFin(F.moveIfLifted) && Math.abs(F.moveIfLifted) >= 0.01 && F.key !== 'geo') moves.push({ m: F.moveIfLifted, t: F.label + ' (' + ll + '): ' + F.trigger.lifted });
      if (vlFin(F.moveIfWorse) && Math.abs(F.moveIfWorse) >= 0.01) moves.push({ m: F.moveIfWorse, t: F.label + ' (' + wl + '): ' + F.trigger.worse });
    });
    moves.sort(function(x, y){ return Math.abs(y.m) - Math.abs(x.m); });
    var change = moves.length ? '<h4 class="slp-h4">What would change it</h4><ul class="ql-lines vu-moves">' + moves.slice(0, 8).map(function(x){ return '<li><b class="' + (x.m >= 0 ? 'vl-up' : 'vl-down') + '">' + (x.m >= 0 ? '+' : '-') + vlMoney(Math.abs(x.m)) + '</b> ' + escapeHtml(x.t) + '</li>'; }).join('') + '</ul>' : '';
    var ck = vlState.data && vlState.data.umbrella && vlState.data.umbrella.check, ckTxt = '';
    if (ck && ck.status === 'checked' && ck.medianMissPct) ckTxt = 'Three-month check (' + ck.pairs + ' stock-days): median miss against the price 91 days later, Mingstreet ' + vlNum(ck.medianMissPct.mingstreet) + '%, clean ' + vlNum(ck.medianMissPct.clean) + '%, analysts ' + vlNum(ck.medianMissPct.street) + '%, no change ' + vlNum(ck.medianMissPct.noChange) + '%' + (ck.direction ? '; direction right ' + vlNum(ck.direction.hitPct, 0) + '% of ' + ck.direction.n : '') + '.';
    else if (ck) ckTxt = 'Three-month check: collecting' + (ck.firstCheck ? '; the first comparison is due ' + ck.firstCheck : '') + '. Each day\\'s values are logged and graded against the price 91 days later.';
    return '<div class="vl-card vu" id="vu-card"><h3 class="vl-h3">The umbrella: rates, credit, policy, legal, demand and trends</h3>' + kp + verdict + whyBlock + table + ladder + bridge + change +
      '<p class="vl-cap">Odds come from written rules on the build\\'s own data (Fed odds, the 2-year yield, CPI, junk-bond spreads, Booms & busts, Federal Register rules, prediction-market lines, the labeled news, SEC filings, and which way rates, spreads, bond sales, capex, sector money and the price are moving). They are our estimates, not market prices. Odds you change stay on this device.' + (ckTxt ? ' ' + escapeHtml(ckTxt) : '') + '</p></div>';
  }
  function vlKpis(row, a){
    var r = a.result, imp = a.implied;
    var k = [
      ['Market price', vlMoney(row.spot), row.name],
      ['Modeled value', vlMoney(r.value), r.macroPct ? 'macro dials ' + vlPct(r.macroPct) : r.used.length + ' method' + (r.used.length === 1 ? '' : 's') + ' blended'],
      ['Gap', '<span class="' + vlGapCls(r.gapPct) + '">' + vlPct(r.gapPct) + '</span>', vlFin(r.gapPct) ? (r.gapPct >= 0 ? 'model above market' : 'model below market') : ''],
      ['Price implies growth', vlFin(imp.g1) ? vlNum(imp.g1) + '%' : '—', 'first-year revenue growth; you use ' + vlNum(r.inputs.g1) + '%'],
      ['Cost of equity', vlNum(r.rates.ke, 2) + '%', '10-year ' + vlNum(r.rates.rf, 2) + '% + ' + vlNum(r.inputs.beta, 2) + ' beta x ' + vlNum(r.inputs.erp, 2) + '% premium'],
      ['Worth more than the price', a.range ? Math.round(a.range.aboveShare * 100) + '%' : '—', a.range ? 'of ' + a.range.n + ' draws around your inputs' : 'not enough data']
    ];
    return '<div class="mm-kpis vl-kpis">' + k.map(function(x){ return '<div class="mm-kpi"><span>' + escapeHtml(x[0]) + '</span><b>' + x[1] + '<small>' + escapeHtml(x[2] || '') + '</small></b></div>'; }).join('') + '</div>';
  }

  // Football field: each method's value at the base inputs (dot) and across
  // rates +-100bp and growth +-6 points (bar), with the market price and the
  // blend as vertical lines.
  function vlField(row, a){
    var base = a.result, corners = [];
    [[-100, -6], [-100, 6], [100, -6], [100, 6]].forEach(function(c){
      var dd = vlClone(base.inputs); dd.rateShiftBp = Math.max(-300, Math.min(300, dd.rateShiftBp + c[0])); dd.g1 = dd.g1 + c[1]; dd.epsGrowth = dd.epsGrowth + c[1];
      corners.push(VL.compute(row, dd));
    });
    var lines = [], all = [row.spot];
    VL.METHODS.forEach(function(m){
      var v = base.methods[m.key].value; if (!vlFin(v)) return;
      var vals = [v]; corners.forEach(function(c){ var x = c.methods[m.key].value; if (vlFin(x)) vals.push(x); });
      if (m.key === 'street' && vlFin(row.street.low) && vlFin(row.street.high)) vals = [row.street.low, row.street.high, v];
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
      lines.push({ key: m.key, label: m.short || m.label, v: v, lo: lo, hi: hi, w: base.weightShares[m.key] || 0 }); all.push(lo, hi);
    });
    if (vlFin(base.value)) all.push(base.value);
    var opt = row.optionsRange && vlFin(row.optionsRange.lo) && vlFin(row.optionsRange.hi) ? row.optionsRange : null;
    if (opt) all.push(opt.lo, opt.hi);
    if (!lines.length) return '';
    var mn = Math.min.apply(null, all), mx = Math.max.apply(null, all), pad = (mx - mn) * 0.06 || mx * 0.1;
    mn = Math.max(0, mn - pad); mx = mx + pad;
    var W = 720, L = 190, R = 16, rowH = 30, H = (lines.length + (opt ? 1 : 0)) * rowH + 44;
    function X(v){ return L + (v - mn) / (mx - mn) * (W - L - R); }
    var s = '<svg class="vl-field" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Value by method compared with the market price">';
    var ticks = 5;
    for (var t = 0; t <= ticks; t++){ var tv = mn + (mx - mn) * t / ticks, tx = X(tv); s += '<line x1="' + tx + '" x2="' + tx + '" y1="8" y2="' + (H - 26) + '" class="vl-grid"/><text x="' + tx + '" y="' + (H - 10) + '" text-anchor="middle" class="vl-tick">' + escapeHtml(vlMoney(tv)) + '</text>'; }
    lines.forEach(function(l, i){
      var y = 14 + i * rowH;
      s += '<text x="' + (L - 10) + '" y="' + (y + 12) + '" text-anchor="end" class="vl-lbl">' + escapeHtml(l.label) + (l.w ? ' · ' + Math.round(l.w * 100) + '%' : ' · off') + '</text>';
      s += '<rect x="' + X(l.lo) + '" y="' + (y + 3) + '" width="' + Math.max(2, X(l.hi) - X(l.lo)) + '" height="14" rx="4" fill="' + VL_COLORS[l.key] + '" opacity="' + (l.w ? 0.32 : 0.14) + '"><title>' + escapeHtml(l.label + ': ' + vlMoney(l.lo) + ' to ' + vlMoney(l.hi)) + '</title></rect>';
      s += '<circle cx="' + X(l.v) + '" cy="' + (y + 10) + '" r="6" fill="' + VL_COLORS[l.key] + '" opacity="' + (l.w ? 1 : 0.45) + '"><title>' + escapeHtml(l.label + ': ' + vlMoney(l.v)) + '</title></circle>';
    });
    if (opt){
      var oy = 14 + lines.length * rowH;
      s += '<text x="' + (L - 10) + '" y="' + (oy + 12) + '" text-anchor="end" class="vl-lbl">Options, 1 year ±1σ</text>';
      s += '<rect x="' + X(opt.lo) + '" y="' + (oy + 3) + '" width="' + Math.max(2, X(opt.hi) - X(opt.lo)) + '" height="14" rx="4" class="vl-opt"><title>' + escapeHtml('Options price a one-year range of ' + vlMoney(opt.lo) + ' to ' + vlMoney(opt.hi) + ' (implied volatility ' + Math.round(opt.iv * 100) + '%)') + '</title></rect>';
    }
    var mxp = X(row.spot);
    s += '<line x1="' + mxp + '" x2="' + mxp + '" y1="4" y2="' + (H - 24) + '" class="vl-mkt"/><text x="' + mxp + '" y="' + 2 + '" dy="8" dx="4" class="vl-mkt-t">Market ' + escapeHtml(vlMoney(row.spot)) + '</text>';
    if (vlFin(base.value)){ var bx = X(base.value); s += '<line x1="' + bx + '" x2="' + bx + '" y1="4" y2="' + (H - 24) + '" class="vl-blend"/><text x="' + bx + '" y="' + (H - 26) + '"' + ((mxp > bx && mxp - bx < 96) ? ' dx="-4" text-anchor="end"' : ' dx="4"') + ' class="vl-blend-t">Model ' + escapeHtml(vlMoney(base.value)) + '</text>'; }
    return s + '</svg><p class="vl-cap">Dot = value at your inputs. Bar = range with rates 100bp lower to higher and growth 6 points lower to higher (street: analysts\\' low to high target). Percent = share of the blend.' + (opt ? ' Grey bar = the one-year range option prices imply (one standard deviation), for scale.' : '') + '</p>';
  }

  function vlMethodsTable(row, a){
    var r = a.result;
    var body = VL.METHODS.map(function(m){
      var x = r.methods[m.key], v = x.value, gap = vlFin(v) && row.spot > 0 ? (v / row.spot - 1) * 100 : null, w = r.inputs.weights[m.key];
      var detail = '';
      if (m.key === 'dcf' && vlFin(v)) detail = 'Discount rate ' + vlNum(x.discount, 2) + '%; ' + Math.round((x.terminalShare || 0) * 100) + '% of value after year ' + r.inputs.years;
      if (m.key === 'earnings' && vlFin(v)) detail = 'EPS ' + vlMoney(x.eps0) + ' now → ' + vlMoney(x.eps3) + ' in 3 years at ' + vlNum(r.inputs.exitPE) + 'x; ' + escapeHtml(x.epsSource || '');
      if (m.key === 'peers' && vlFin(v)) detail = (x.parts || []).map(function(p){ return escapeHtml(p.label) + ' → ' + vlMoney(p.value); }).join(' · ') + (x.basis ? ' (' + escapeHtml(x.basis) + ', ' + (x.n || 0) + ' peers)' : '');
      if (m.key === 'history' && vlFin(v)) detail = (x.parts || []).map(function(p){ return escapeHtml(p.label) + ' → ' + vlMoney(p.value); }).join(' · ') + ' · ' + x.days + ' saved sessions';
      if (m.key === 'peg' && vlFin(v)) detail = 'Fair P/E ' + vlNum(x.fairPE) + 'x = PEG ' + vlNum(r.inputs.targetPeg, 2) + ' x ' + vlNum(r.inputs.epsGrowth) + '% EPS growth';
      if (m.key === 'book' && vlFin(v)) detail = 'Book ' + vlMoney(x.bookPerShare) + ' a share; return on equity ' + (x.spreadPct >= 0 ? vlNum(x.spreadPct) + ' points above' : vlNum(-x.spreadPct) + ' points below') + ' the cost of equity';
      if (m.key === 'power' && vlFin(v)) detail = 'Justified P/E ' + vlNum(x.justifiedPE) + 'x at a ' + vlNum(r.rates.ke, 2) + '% cost of equity, ROE ' + vlNum(r.inputs.roe) + '%';
      if (m.key === 'street' && vlFin(v)) detail = vlMoney(x.low) + ' to ' + vlMoney(x.high) + (x.n ? ' · ' + x.n + ' analysts' : '') + (row.street.rating ? ' · ' + escapeHtml(row.street.rating) : '') + (row.street.source === 'webull-backup' ? ' · backup source (Webull)' : '');
      if (!vlFin(v)) detail = escapeHtml(x.reason || 'Not available');
      return '<tr><td><span class="vl-sw" style="background:' + VL_COLORS[m.key] + '"></span>' + escapeHtml(m.label) + '<div class="vl-detail">' + detail + '</div></td>' +
        '<td class="num">' + vlMoney(v) + '</td><td class="num ' + vlGapCls(gap) + '">' + vlPct(gap) + '</td>' +
        '<td class="vl-wcell"><input type="range" min="0" max="100" step="5" value="' + w + '" data-vl-weight="' + m.key + '" aria-label="Weight for ' + escapeHtml(m.label) + '"' + (vlFin(v) ? '' : ' disabled') + '><span class="vl-wv" data-vl-wv="' + m.key + '">' + w + '</span></td>' +
        '<td class="num">' + (r.weightShares[m.key] ? Math.round(r.weightShares[m.key] * 100) + '%' : '—') + '</td></tr>';
    }).join('');
    return '<div class="acc-tscroll"><table class="acc-qtable vl-table" data-nosort><thead><tr><th>Method</th><th class="num">Value</th><th class="num">vs market</th><th>Weight</th><th class="num">Share</th></tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  function vlInputsHtml(){
    var d = vlState.inputs, src = vlState.defaults.sources, defs = vlState.defaults.inputs, groups = {}, order = [];
    VL.INPUTS.forEach(function(def){ if (!groups[def.group]){ groups[def.group] = []; order.push(def.group); } groups[def.group].push(def); });
    var row = vlRow();
    return order.map(function(g){
      return '<fieldset class="vl-group"><legend>' + escapeHtml(g) + '</legend>' + groups[g].map(function(def){
        var changed = Math.abs((d[def.key] || 0) - (defs[def.key] || 0)) > 1e-9;
        var hint = 'Default ' + vlFmtInput(def, defs[def.key]) + ' · ' + (src[def.key] || '');
        if (def.key === 'g1' && row && row.growthBars) hint += ' · ' + row.growthBars.label + ' bars: normal ' + (row.growthBars.low == null ? '—' : row.growthBars.low + '%') + ', strong ' + row.growthBars.above + '%, very strong ' + row.growthBars.wellAbove + '%';
        if (def.key === 'usdPct' && row && row.sens && vlFin(row.sens.usd)) hint += ' · this stock moves about ' + vlNum(row.sens.usd, 2) + '% per 1% dollar move';
        if (def.key === 'oilPct' && row && row.sens && vlFin(row.sens.commodity)) hint += ' · about ' + vlNum(row.sens.commodity * VL.OIL_DAMP, 2) + '% per 1% oil move';
        if (def.key === 'rateShiftBp' && row && row.sens && vlFin(row.sens.rate10y)) hint += ' · past response ' + vlNum(row.sens.rate10y, 2) + '% per 10bp' + (row.sens.beyondMarket ? ' beyond the S&P 500' : '');
        if (def.key === 'marketPct' && row) hint += ' · moves the value by beta ' + vlNum(row.sens && vlFin(row.sens.marketBeta) ? row.sens.marketBeta : d.beta, 2) + ' x the move';
        if ((def.key === 'taxChangePp' || def.key === 'tradeHitPct') && row) hint += vlFin(row.facts.usShare) ? ' · ' + Math.round(row.facts.usShare * 100) + '% of revenue is US (SEC filings)' : ' · no US / foreign split on file, 60% US assumed';
        if (def.key === 'tariffPp' && row && vlFin(row.facts.profitMargin)) hint += ' · net margin today ' + vlNum(row.facts.profitMargin) + '%';
        if (def.key === 'politicsPct' && row && row.party) hint += ' · sector ' + row.party.etf + (vlFin(row.party.currentTilt) ? ', ' + vlPct(row.party.currentTilt) + ' a year under today\\'s mix' : '') + '; set by the party scenarios';
        if (def.key === 'recessionOdds') hint += ' · only changes the range of outcomes';
        return '<label class="vl-in' + (changed ? ' vl-changed' : '') + '"><span class="vl-in-l">' + escapeHtml(def.label) + '<b data-vl-iv="' + def.key + '">' + escapeHtml(vlFmtInput(def, d[def.key])) + '</b></span>' +
          '<input type="range" min="' + def.min + '" max="' + def.max + '" step="' + def.step + '" value="' + d[def.key] + '" data-vl-input="' + def.key + '" aria-label="' + escapeHtml(def.label) + '">' +
          '<small>' + escapeHtml(hint) + '</small></label>';
      }).join('') + '</fieldset>';
    }).join('');
  }

  function vlReadHtml(a){
    var e = a.explain;
    function list(title, xs){ return xs && xs.length ? '<div class="vl-read-b"><h4 class="slp-h4">' + escapeHtml(title) + '</h4><ul class="ql-lines">' + xs.map(function(x){ return '<li>' + escapeHtml(x) + '</li>'; }).join('') + '</ul></div>' : ''; }
    return '<p class="vl-headline">' + escapeHtml(e.headline) + '</p><div class="vl-read">' +
      list('What today\\'s price assumes', e.priced) + list('Where the methods disagree', e.disagree) +
      list('What the market may be seeing', e.market) + list('What the model may be missing', e.us) + '</div>';
  }

  // Range of outcomes: seeded draws around the inputs, as a histogram with the
  // price and the model value marked, beside the options-implied range.
  function vlRangeHtml(row, a){
    var g = a.range;
    if (!g) return '<p class="hint">Not enough data for a range at these inputs.</p>';
    var vals = g.values, lo = Math.min(vals[0], row.spot), hi = Math.max(vals[vals.length - 1], row.spot), bins = 24, counts = [], i;
    if (!(hi > lo)) hi = lo + 1;
    for (i = 0; i < bins; i++) counts.push(0);
    vals.forEach(function(v){ var b = Math.min(bins - 1, Math.floor((v - lo) / (hi - lo) * bins)); counts[b]++; });
    var mx = Math.max.apply(null, counts) || 1, W = 720, H = 120, P = 8;
    function X(v){ return P + (v - lo) / (hi - lo) * (W - 2 * P); }
    var bw = (W - 2 * P) / bins, svg = '<svg class="vl-hist" viewBox="0 0 ' + W + ' ' + (H + 22) + '" role="img" aria-label="Range of modeled values">';
    for (i = 0; i < bins; i++){
      var h = counts[i] / mx * (H - 10), x0 = P + i * bw, mid = lo + (i + 0.5) / bins * (hi - lo);
      svg += '<rect x="' + (x0 + 1) + '" y="' + (H - h) + '" width="' + Math.max(1, bw - 2) + '" height="' + h + '" rx="2" class="' + (mid > row.spot ? 'vl-hb-up' : 'vl-hb-dn') + '"><title>' + escapeHtml(vlMoney(lo + i / bins * (hi - lo)) + ' to ' + vlMoney(lo + (i + 1) / bins * (hi - lo)) + ': ' + counts[i] + ' draws') + '</title></rect>';
    }
    var sx = X(row.spot);
    svg += '<line x1="' + sx + '" x2="' + sx + '" y1="0" y2="' + H + '" class="vl-mkt"/><text x="' + sx + '" y="' + (H + 16) + '" text-anchor="middle" class="vl-mkt-t">Market ' + escapeHtml(vlMoney(row.spot)) + '</text>';
    [['p10', g.p10], ['p50', g.p50], ['p90', g.p90]].forEach(function(q){ var qx = X(q[1]); svg += '<line x1="' + qx + '" x2="' + qx + '" y1="' + (H - 4) + '" y2="' + (H + 4) + '" class="vl-q"/>'; });
    svg += '</svg>';
    var opt = row.optionsRange, spread = vlFin(g.p90) && vlFin(g.p10) && g.p50 > 0 ? (g.p90 - g.p10) / 2 / g.p50 * 100 : null;
    var kp = '<div class="vl-range-k"><span>Worth more than the price<b>' + Math.round(g.aboveShare * 100) + '%</b></span><span>Low (10th pct)<b>' + vlMoney(g.p10) + '</b></span><span>Middle<b>' + vlMoney(g.p50) + '</b></span><span>High (90th pct)<b>' + vlMoney(g.p90) + '</b></span><span>Recession draws<b>' + g.recessionDraws + ' of ' + g.n + '</b></span></div>';
    var note = 'Each draw moves growth, margin, the risk premium, rates, the exit P/E and the peer premium by a typical amount around your inputs, and ' + vlNum(g.recessionOdds, 0) + '% of draws (' + escapeHtml(vlState.defaults.sources.recessionOdds || '') + ') also take the recession case. It shows how much the answer depends on inputs nobody knows, not where the price will go.';
    if (opt && vlFin(spread)) note += ' Your inputs spread the value about ±' + Math.round(spread) + '%; option prices imply about ±' + Math.round(opt.iv * 100) + '% over a year.';
    return kp + svg + '<p class="vl-cap">' + note + '</p>';
  }

  // The story: then vs now, us vs the analysts.
  function vlStoryHtml(row, a){
    var st = row.story || {}, sy = a.story, an = st.analysts || {}, o = '';
    function cell(v, unit, note){ if (!vlFin(v)) return '<td class="num">—</td>'; return '<td class="num">' + (unit === 'x' ? vlNum(v) + 'x' : vlPct(v)) + (note ? '<small>' + escapeHtml(note) + '</small>' : '') + '</td>'; }
    var vhead = '<tr><th></th><th class="num">Last year</th><th class="num">Analysts</th><th class="num">Our forecast</th><th class="num">Today\\'s price implies</th><th class="num">Your input</th></tr>';
    var vbody = sy.views.map(function(v){
      var unit = v.key === 'pe' ? 'x' : '%';
      return '<tr><td>' + escapeHtml(v.label) + (v.key === 'pe' && vlFin(v.now) ? '<small>now ' + vlNum(v.now) + 'x</small>' : '') + '</td>' + cell(v.lastYear, unit, v.lastYearNote) + cell(v.analysts, unit, v.analystsNote || (v.key === 'pe' ? '' : 'next year')) + cell(v.ours, unit, v.oursNote) + cell(v.price, unit, v.priceNote || (v.key === 'revGrowth' ? 'first year, cash flow' : 'a year, earnings path')) + cell(v.yours, unit) + '</tr>';
    }).join('');
    o += '<h4 class="slp-h4">Five views of the same company</h4><div class="acc-tscroll"><table class="acc-qtable vl-views" data-nosort><thead>' + vhead + '</thead><tbody>' + vbody + '</tbody></table></div>' +
      '<p class="vl-cap">Last year = the trailing four quarters vs the four before (P/E: its own median over the saved sessions). Analysts = next fiscal year vs this one (P/E: the peer median). Our forecast = the Owner Earnings Forecast quarter vs a year earlier, from filed numbers, where the stock is covered.</p>';
    var rev = st.rev || {}, ni = st.netIncome || {}, nm = st.netMargin || {}, fcf = st.fcf || {}, eps = st.eps || {}, m = st.multiples || {};
    var tv = [
      ['Revenue', vlBig(rev.priorTtm), vlBig(rev.ttm), vlPct(rev.growthPct)],
      ['Net income', vlBig(ni.priorTtm), vlBig(ni.ttm), vlPct(ni.growthPct)],
      ['Net margin', vlFin(nm.priorTtm) ? vlNum(nm.priorTtm) + '%' : '—', vlFin(nm.ttm) ? vlNum(nm.ttm) + '%' : '—', vlFin(nm.ttm) && vlFin(nm.priorTtm) ? (nm.ttm - nm.priorTtm >= 0 ? '+' : '') + (nm.ttm - nm.priorTtm).toFixed(1) + ' pts' : '—'],
      ['Free cash flow', vlBig(fcf.priorTtm), vlBig(fcf.ttm), vlPct(fcf.growthPct)],
      ['EPS (last four reports)', vlFin(eps.priorTtm) ? vlMoney(eps.priorTtm) : '—', vlFin(eps.ttm) ? vlMoney(eps.ttm) : '—', vlPct(eps.growthPct)]
    ];
    if (m.fpe && vlFin(m.fpe.median)) tv.push(['Forward P/E (own median → now)', vlNum(m.fpe.median) + 'x', vlNum(m.fpe.now) + 'x', vlFin(m.fpe.pct) ? VL.ordinal(m.fpe.pct) + ' pct' : '—']);
    if (m.evs && vlFin(m.evs.median)) tv.push(['EV / sales (own median → now)', vlNum(m.evs.median) + 'x', vlNum(m.evs.now) + 'x', vlFin(m.evs.pct) ? VL.ordinal(m.evs.pct) + ' pct' : '—']);
    var tvBody = tv.filter(function(r){ return r[1] !== '—' || r[2] !== '—'; }).map(function(r){ return '<tr><td>' + escapeHtml(r[0]) + '</td><td class="num">' + r[1] + '</td><td class="num">' + r[2] + '</td><td class="num">' + r[3] + '</td></tr>'; }).join('');
    var qs = (rev.quarters || []).map(function(q){ return '<span class="vl-chip">' + escapeHtml(q.date.slice(0, 7)) + ' <b class="' + vlGapCls(q.yoyPct) + '">' + vlPct(q.yoyPct) + '</b></span>'; }).join('');
    o += '<div class="vl-two"><div><h4 class="slp-h4">Then vs now</h4>' + (tvBody ? '<div class="acc-tscroll"><table class="acc-qtable vl-then" data-nosort><thead><tr><th></th><th class="num">Year before</th><th class="num">Last 4 quarters</th><th class="num">Change</th></tr></thead><tbody>' + tvBody + '</tbody></table></div>' : '<p class="hint">Not enough saved quarters yet.</p>') + (qs ? '<p class="vl-qs">Revenue vs a year earlier, by quarter: ' + qs + '</p>' : '') + '</div>';
    var bt = st.beats || {}, beatRows = (bt.last || []).map(function(b){ return '<tr><td>' + escapeHtml(String(b.date).slice(0, 7)) + '</td><td class="num">' + vlMoney(b.estimate) + '</td><td class="num">' + vlMoney(b.actual) + '</td><td class="num ' + vlGapCls(b.surprisePct) + '">' + vlPct(b.surprisePct) + '</td></tr>'; }).join('');
    var chips = [];
    if (bt.longRun && bt.longRun.n) chips.push('Beat ' + bt.longRun.beat + ' of ' + bt.longRun.n + ' since ' + String(bt.longRun.since || '').slice(0, 4));
    if (vlFin(an.nextRevision30)) chips.push('Next year EPS estimate ' + vlPct(an.nextRevision30) + ' in 30 days' + (vlFin(an.nextRevision90) ? ', ' + vlPct(an.nextRevision90) + ' in 90' : '') + (vlFin(an.nextUp30) || vlFin(an.nextDown30) ? ' (' + (an.nextUp30 || 0) + ' raised, ' + (an.nextDown30 || 0) + ' cut)' : ''));
    if (vlFin(an.nextSales30)) chips.push('Next year sales estimate ' + vlPct(an.nextSales30) + ' in 30 days' + (vlFin(an.nextSales90) ? ', ' + vlPct(an.nextSales90) + ' in 90' : ''));
    if (vlFin(an.revision30)) chips.push('This year EPS estimate ' + vlPct(an.revision30) + ' in 30 days' + (vlFin(an.revision90) ? ', ' + vlPct(an.revision90) + ' in 90' : ''));
    if (vlFin(an.up30) || vlFin(an.down30)) chips.push((an.up30 || 0) + ' raised, ' + (an.down30 || 0) + ' cut (30 days)');
    if (vlFin(an.upgrades) || vlFin(an.downgrades)) chips.push((an.upgrades || 0) + ' upgrades, ' + (an.downgrades || 0) + ' downgrades' + (an.ratingWindowDays ? ' (' + an.ratingWindowDays + ' days)' : ''));
    if (row.street && vlFin(row.street.mean)) chips.push('Target ' + vlMoney(row.street.low) + ' / ' + vlMoney(row.street.mean) + ' / ' + vlMoney(row.street.high) + (row.street.n ? ' · ' + row.street.n + ' analysts' : '') + (row.street.source === 'webull-backup' ? ' · backup source (Webull)' : ''));
    if (st.ourForecast && (vlFin(st.ourForecast.vsStreetRevPct) || vlFin(st.ourForecast.vsStreetEpsPct))) chips.push('Our forecast vs street, quarter to ' + st.ourForecast.quarterEnd + ': revenue ' + vlPct(st.ourForecast.vsStreetRevPct) + ', EPS ' + vlPct(st.ourForecast.vsStreetEpsPct));
    if (st.capital && vlFin(st.capital.shareholderYield)) chips.push('Shareholder yield ' + vlNum(st.capital.shareholderYield) + '% (buybacks ' + vlNum(st.capital.buybackYield) + '%, dividends ' + vlNum(st.capital.dividendYield) + '%)');
    o += '<div><h4 class="slp-h4">The analysts\\' record</h4>' + (beatRows ? '<div class="acc-tscroll"><table class="acc-qtable vl-beats" data-nosort><thead><tr><th>Quarter</th><th class="num">Estimate</th><th class="num">Actual</th><th class="num">Surprise</th></tr></thead><tbody>' + beatRows + '</tbody></table></div>' : '<p class="hint">No recent EPS estimates on file.</p>') +
      (chips.length ? '<p class="vl-qs">' + chips.map(function(c){ return '<span class="vl-chip">' + escapeHtml(c) + '</span>'; }).join('') + '</p>' : '') +
      (vlFin(sy.beat) ? '<button type="button" class="vl-preset" data-vl-apply="beat">Assume the usual surprise (' + vlPct(sy.beat) + ')</button>' : '') + '</div></div>';
    function list(title, xs, empty){ return '<div class="vl-read-b"><h4 class="slp-h4">' + escapeHtml(title) + '</h4>' + (xs && xs.length ? '<ul class="ql-lines">' + xs.map(function(x){ return '<li>' + escapeHtml(x) + '</li>'; }).join('') + '</ul>' : '<p class="hint">' + escapeHtml(empty) + '</p>') + '</div>'; }
    o += '<div class="vl-read">' + list('What the analysts may be missing', sy.analystsMiss, 'Nothing stands out: their numbers line up with the record and the trend.') + list('What our model may be missing', sy.modelMiss, 'Nothing stands out beyond the limits listed above.') + '</div>';
    return o;
  }

  function vlDriversHtml(a){
    var ds = a.drivers.slice(0, 8), base = a.result.value;
    if (!ds.length || !vlFin(base)) return '<p class="hint">No single input moves the value much at these settings.</p>';
    var mx = 0; ds.forEach(function(d){ mx = Math.max(mx, Math.abs(d.low - base), Math.abs(d.high - base)); });
    return '<div class="vl-tornado">' + ds.map(function(d){
      var lo = Math.min(d.low, d.high) - base, hi = Math.max(d.low, d.high) - base;
      var left = 50 + lo / mx * 50, width = Math.max(0.6, (hi - lo) / mx * 50);
      var stepTxt = d.unit === 'x' ? d.step + 'x' : d.unit === '%' || d.unit === 'pp' ? d.step + ' pts' : d.step + ' ' + d.unit;
      return '<div class="vl-tr"><span class="vl-tr-l">' + escapeHtml(d.label) + ' <small>± ' + escapeHtml(stepTxt) + '</small></span>' +
        '<span class="vl-tr-bar"><i style="left:' + left.toFixed(2) + '%;width:' + width.toFixed(2) + '%"></i><em></em></span>' +
        '<span class="vl-tr-v">' + vlMoney(Math.min(d.low, d.high)) + ' – ' + vlMoney(Math.max(d.low, d.high)) + '</span></div>';
    }).join('') + '</div><p class="vl-cap">Each input moved down and up by the step shown, everything else held. Center line = the modeled value ' + vlMoney(base) + '.</p>';
  }

  function vlGridHtml(row, a){
    var g = a.grid;
    var head = '<tr><th>First-year growth</th>' + g.shifts.map(function(s){ return '<th class="num">' + (s === 0 ? 'Rates now' : (s > 0 ? '+' : '') + s + 'bp') + '</th>'; }).join('') + '</tr>';
    var body = g.rows.map(function(r){
      return '<tr' + (r.growthDelta === 0 ? ' class="vl-base"' : '') + '><td>' + vlNum(r.g1) + '%' + (r.growthDelta ? ' <small>(' + (r.growthDelta > 0 ? '+' : '') + r.growthDelta + ')</small>' : ' <small>(yours)</small>') + '</td>' + r.cells.map(function(c, i){
        var gap = vlFin(c) ? (c / row.spot - 1) * 100 : null;
        return '<td class="num ' + vlGapCls(gap) + (r.growthDelta === 0 && g.shifts[i] === 0 ? ' vl-here' : '') + '" title="' + escapeHtml(vlPct(gap) + ' vs market') + '">' + vlMoney(c) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<div class="acc-tscroll"><table class="acc-qtable vl-grid-t" data-nosort><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div><p class="vl-cap">Blended value with the 10-year yield moved (columns) and revenue and EPS growth moved together (rows). Green = above the market price by 5%+, red = below by 5%+.</p>';
  }

  function vlFactsHtml(row, a){
    var f = row.facts, p = row.peers, r = a.result;
    var items = [
      ['Revenue (trailing)', vlBig(f.revenue)], ['Free cash flow', vlBig(f.fcf)], ['Cash / debt', vlBig(f.cash) + ' / ' + vlBig(f.debt)],
      ['Shares', vlFin(f.shares) ? (f.shares / 1e9).toFixed(2) + 'B' : '—'], ['P/E trailing / forward', vlNum(f.trailingPE) + 'x / ' + vlNum(f.forwardPE) + 'x'],
      ['Peers (' + escapeHtml(p.label || 'none') + ')', 'fwd P/E ' + vlNum(p.fpe) + 'x · EV/sales ' + vlNum(p.evs) + 'x · P/S ' + vlNum(p.ps) + 'x'],
      ['Peer names', escapeHtml((p.members || []).join(', ') || '—')],
      ['Rates', '10-year ' + vlNum(row.market.tenY, 2) + '% · 2-year ' + vlNum(row.market.twoY, 2) + '% · WACC ' + vlNum(r.rates.wacc, 2) + '%'],
      ['Measured sensitivity', row.sens ? 'beta ' + vlNum(row.sens.marketBeta, 2) + ' · ' + vlNum(row.sens.rate10y, 2) + '% per 10bp · ' + vlNum(row.sens.usd, 2) + ' dollar · ' + vlNum(row.sens.commodity, 2) + ' oil' : 'not measured'],
      ['Site grade', row.context.grade && vlFin(row.context.grade.total) ? (row.context.grade.total > 0 ? '+' : '') + row.context.grade.total.toFixed(1) + (row.context.grade.side ? ' ' + row.context.grade.side : '') : '—']
    ];
    return '<dl class="vl-facts">' + items.map(function(x){ return '<div><dt>' + x[0] + '</dt><dd>' + x[1] + '</dd></div>'; }).join('') + '</dl>';
  }

  function vlScreenHtml(){
    var rows = (vlState.data && vlState.data.rows) || {};
    var list = Object.keys(rows).map(function(s){ var b = rows[s].base || {}, u = (rows[s].umbrella && rows[s].umbrella.base) || {}; return { s: s, name: rows[s].name, gap: b.gapPct, v: b.value, spot: rows[s].spot, ig: b.impliedGrowth, above: b.aboveShare, mv: u.today, mgap: u.gapPct, lifted: u.lifted }; }).filter(function(x){ return vlFin(x.gap); });
    list.sort(function(a, b){ return b.gap - a.gap; });
    if (!list.length) return '';
    function rowHtml(x){ return '<tr><td><button type="button" class="ql-linkbtn" data-vl-go="' + escapeHtml(x.s) + '">' + escapeHtml(x.s) + '</button> <small>' + escapeHtml(x.name || '') + '</small></td><td class="num">' + vlMoney(x.spot) + '</td><td class="num">' + vlMoney(x.v) + '</td><td class="num ' + vlGapCls(x.gap) + '">' + vlPct(x.gap) + '</td><td class="num">' + vlMoney(x.mv) + '</td><td class="num ' + vlGapCls(x.mgap) + '">' + vlPct(x.mgap) + '</td><td class="num">' + vlMoney(x.lifted) + '</td><td class="num">' + (vlFin(x.ig) ? vlNum(x.ig) + '%' : '—') + '</td><td class="num">' + (vlFin(x.above) ? Math.round(x.above * 100) + '%' : '—') + '</td></tr>'; }
    var head = '<thead><tr><th>Stock</th><th class="num">Market</th><th class="num">Clean model</th><th class="num">Gap</th><th class="num">Mingstreet</th><th class="num">Gap</th><th class="num">Lifted</th><th class="num">Price implies growth</th><th class="num">Worth more than price</th></tr></thead>';
    return '<details class="vl-screen"><summary>All covered stocks at default inputs (' + list.length + ')</summary><div class="acc-tscroll"><table class="acc-qtable vl-table">' + head + '<tbody>' + list.map(rowHtml).join('') + '</tbody></table></div><p class="vl-cap">Defaults and the build\\'s odds only, from the last build. Mingstreet = the umbrella\\'s odds-weighted value; lifted = worries gone with demand intact. A big gap at defaults is a question to ask, not a signal: open the stock and check which inputs drive it.</p></details>';
  }

  // ---- Render ----------------------------------------------------------------
  // The inputs panel is open beside the results on a wide screen and folded
  // above them on a phone, so the numbers come first; a choice sticks.
  function vlInputsOpen(){ return vlState.inputsOpen == null ? vlWide() : vlState.inputsOpen; }
  function vlChangedCount(){
    var d = vlState.inputs, defs = vlState.defaults && vlState.defaults.inputs, n = 0;
    if (!d || !defs) return 0;
    VL.INPUTS.forEach(function(def){ if (Math.abs((d[def.key] || 0) - (defs[def.key] || 0)) > 1e-9) n++; });
    VL.WEIGHT_KEYS.forEach(function(k){ if (Math.abs(((d.weights || {})[k] || 0) - ((defs.weights || {})[k] || 0)) > 1e-9) n++; });
    return n;
  }
  function vlChangedLabel(){ var n = vlChangedCount(); return n ? n + ' changed' : 'at defaults'; }
  function renderValuationLab(){
    var root = $('valuation-lab-root'); if (!root) return;
    if (!vlState.data){ stateInto(root, vlState.error === 'not written yet' ? 'empty' : vlState.error ? 'failed' : 'loading', { name: 'Valuation lab', detail: vlState.error === 'not written yet' ? 'It is written by every full build.' : vlState.error, retry: vlState.error && function(){ loadValuationLab(true); } }); return; }
    var want = null;
    try { want = (new URLSearchParams(location.search).get('symbol') || '').toUpperCase() || null; } catch (_) {}
    // First visit: the link's stock, else the last one viewed. Later, a link
    // to another stock (from the MCP or the Owner brief) switches to it.
    if (!vlState.sym) vlPick(want || VIEWS.get('valuation-lab.symbol', 'NVDA'));
    else if (want && want !== vlState.sym && vlState.data.rows[want]) vlPick(want);
    var row = vlRow(); if (!row){ root.innerHTML = '<p class="hint">No stock has valuation inputs yet.</p>'; return; }
    var opts = vlSymbols().map(function(s){ var r = vlState.data.rows[s]; return '<option value="' + escapeHtml(s) + '"' + (s === vlState.sym ? ' selected' : '') + '>' + escapeHtml(s + ' · ' + (r.name || '')) + '</option>'; }).join('');
    var scs = VL.scenarios(row), groups = [], byGroup = {};
    scs.forEach(function(x){ if (!byGroup[x.group]){ byGroup[x.group] = []; groups.push(x.group); } byGroup[x.group].push(x); });
    function chip(x){ return '<button type="button" class="vl-preset' + (vlState.scenario === x.id ? ' vl-on' : '') + '" data-vl-preset="' + escapeHtml(x.id) + '" title="' + escapeHtml(x.note || '') + '">' + escapeHtml(x.label) + '</button>'; }
    var presets = (byGroup.Quick || []).map(chip).join('');
    var more = groups.filter(function(g){ return g !== 'Quick'; }).map(function(g){ return '<div class="vl-env-g"><span class="vl-env-l">' + escapeHtml(g) + '</span>' + byGroup[g].map(chip).join('') + '</div>'; }).join('');
    var activeNote = '';
    scs.forEach(function(x){ if (x.id === vlState.scenario && x.id !== 'base') activeNote = '<b>' + escapeHtml(x.label) + ':</b> ' + escapeHtml(x.note || '') + ' Inputs it moved are marked.'; });
    root.innerHTML = '<div class="vl-bar"><label class="vl-pick">Stock <select data-vl-sym aria-label="Stock to value">' + opts + '</select></label><div class="vl-presets" role="group" aria-label="Scenarios">' + presets + '</div><a class="book-more" href="?tab=stock&s=' + encodeURIComponent(vlState.sym) + '">Stock page</a></div>' +
      '<details class="vl-env"' + (vlState.scenario && !(byGroup.Quick || []).some(function(x){ return x.id === vlState.scenario; }) ? ' open' : '') + '><summary>More environments: economy, the Fed, market mood, policy and politics, oil and the dollar (' + (scs.length - (byGroup.Quick || []).length) + ')</summary>' + more + '</details>' +
      '<p class="vl-scn-note" id="vl-scn-note">' + activeNote + '</p>' +
      '<div class="vl-sticky" id="vl-sticky" aria-live="polite"></div><div class="vl-layout"><div class="vl-main" id="vl-out"></div><aside class="vl-side"><details class="vl-inbox"' + (vlInputsOpen() ? ' open' : '') + '><summary class="slp-h4">Inputs <span class="vl-inbox-n" id="vl-inbox-n">' + vlChangedLabel() + '</span></summary><div class="vl-inbox-bar"><span>Drag a slider; everything on the page updates.</span><button type="button" class="ql-linkbtn" data-vl-reset>Reset</button></div><div id="vl-inputs">' + vlInputsHtml() + '</div></details></aside></div>' +
      vlScreenHtml() +
      '<p class="evb-note">Display only: nothing here changes a pick, a grade or the Track Record. Inputs from the ' + escapeHtml(rglEt(vlState.data.builtAtIso)) + ' build; your changes are kept on this device only.</p>';
    vlRenderOut();
  }

  function vlRenderOut(){
    var out = $('vl-out'), row = vlRow(); if (!out || !row) return;
    var a = VL.analyze(row, vlState.inputs);
    var st = $('vl-sticky');
    var uev = row.umbrella && !row.umbrella.error ? VU.evaluate(row, vlState.inputs, vuOdds(row.symbol)) : null;
    if (st) st.innerHTML = '<span>Market <b>' + vlMoney(row.spot) + '</b></span><span>Model <b>' + vlMoney(a.result.value) + '</b></span>' + (uev && vlFin(uev.today) ? '<span>Mingstreet <b>' + vlMoney(uev.today) + '</b></span>' : '') + '<span>Gap <b class="' + vlGapCls(a.result.gapPct) + '">' + vlPct(a.result.gapPct) + '</b></span>';
    out.innerHTML = vlKpis(row, a) + vlExplainHtml(row) + vlTrendsHtml(row) + vuHtml(row, a, uev) + vlOutlookHtml(row) + vlChecksHtml(row, a) + vlNewsHtml(row) +
      '<div class="vl-card">' + vlField(row, a) + '</div>' +
      '<div class="vl-card">' + vlReadHtml(a) + '</div>' +
      '<div class="vl-card vl-story"><h3 class="vl-h3">The story: then vs now, us vs the analysts</h3>' + vlStoryHtml(row, a) + '</div>' +
      '<div class="vl-card"><h3 class="vl-h3">Range of outcomes</h3>' + vlRangeHtml(row, a) + '</div>' +
      '<h4 class="slp-h4">Methods and weights</h4>' + vlMethodsTable(row, a) +
      '<h4 class="slp-h4">What moves the answer most</h4>' + vlDriversHtml(a) +
      '<h4 class="slp-h4">Rates x growth</h4>' + vlGridHtml(row, a) +
      '<h4 class="slp-h4">The numbers underneath</h4>' + vlFactsHtml(row, a);
  }

  function vlSync(){
    var d = vlState.inputs, defs = vlState.defaults.inputs;
    VL.INPUTS.forEach(function(def){
      var b = document.querySelector('[data-vl-iv="' + def.key + '"]'); if (b) b.textContent = vlFmtInput(def, d[def.key]);
      var inp = document.querySelector('[data-vl-input="' + def.key + '"]');
      if (inp){ if (String(inp.value) !== String(d[def.key])) inp.value = d[def.key]; var lab = inp.closest('.vl-in'); if (lab) lab.classList.toggle('vl-changed', Math.abs((d[def.key] || 0) - (defs[def.key] || 0)) > 1e-9); }
    });
    var cn = $('vl-inbox-n'); if (cn) cn.textContent = vlChangedLabel();
  }

  var vlTimer = null;
  function vlChanged(){
    var same = JSON.stringify(vlState.inputs) === JSON.stringify(vlState.defaults.inputs);
    vlSave(vlState.sym, same ? null : vlState.inputs);
    var cn = $('vl-inbox-n'); if (cn) cn.textContent = vlChangedLabel();
    if (vlTimer) cancelAnimationFrame(vlTimer);
    vlTimer = requestAnimationFrame(function(){ vlTimer = null; vlRenderOut(); });
  }

  function loadValuationLab(force){
    var status = $('valuation-lab-status');
    if (status && !vlState.data) status.textContent = 'Loading the lab…';
    renderValuationLab();
    vlFetch(force).then(function(d){
      if (status) status.textContent = d ? d.count + ' stocks · inputs from the ' + rglEt(d.builtAtIso) + ' build.' : (vlState.error === 'not written yet' ? 'No valuation file yet. The next full build writes it.' : 'The lab is not available right now.');
      renderValuationLab();
    });
  }

  document.addEventListener('input', function(ev){
    var t = ev.target; if (!t || !t.closest || !t.closest('#valuation-lab-root') || !vlState.inputs) return;
    var k = t.getAttribute('data-vl-input');
    if (k){ vlState.inputs[k] = Number(t.value); vlState.inputs = VL.normalize(vlState.inputs); vlSync(); vlChanged(); return; }
    var w = t.getAttribute('data-vl-weight');
    if (w){ vlState.inputs.weights[w] = Number(t.value); var wv = document.querySelector('[data-vl-wv="' + w + '"]'); if (wv) wv.textContent = t.value; vlChanged(); }
  });
  document.addEventListener('toggle', function(ev){
    var t = ev.target; if (t && t.classList && t.classList.contains('vl-inbox')) vlState.inputsOpen = !!t.open;
  }, true);
  document.addEventListener('change', function(ev){
    var t = ev.target; if (!t || !t.matches) return;
    if (t.matches('[data-vu-odds]')){
      var row = vlRow(); if (!row || !row.umbrella || !row.umbrella.odds) return;
      var key = t.getAttribute('data-vu-odds'), stt = t.getAttribute('data-vu-state'), v = Number(t.value);
      // Only the factors you change are kept, so the others follow the
      // build's odds as they change from day to day.
      var base = row.umbrella.odds[key] || { worse: 0, lifted: 0 };
      var cur = vuOdds(row.symbol) || {};
      var one = cur[key] ? vlClone(cur[key]) : { worse: base.worse, lifted: base.lifted };
      one[stt] = vlFin(v) ? Math.max(0, Math.min(95, v)) : base[stt];
      if (one.worse === base.worse && one.lifted === base.lifted) delete cur[key]; else cur[key] = one;
      var any = false; for (var ck in cur) if (Object.prototype.hasOwnProperty.call(cur, ck)) any = true;
      vuSave(row.symbol, any ? cur : null);
      vlRenderOut();
      var back = document.querySelector('[data-vu-odds="' + key + '"][data-vu-state="' + stt + '"]'); if (back && back.focus) back.focus();
      return;
    }
    if (!t.matches('[data-vl-sym]')) return;
    vlPick(t.value); renderValuationLab();
  });
  document.addEventListener('click', function(ev){
    var t = ev.target; if (!t || !t.closest || !t.closest('#valuation-lab-root')) return;
    var go = t.closest('[data-vl-go]');
    if (go){ vlPick(go.getAttribute('data-vl-go')); renderValuationLab(); var root = $('valuation-lab-root'); if (root && root.scrollIntoView) root.scrollIntoView({ block: 'start' }); return; }
    if (t.closest('[data-vu-reset]')){ vuSave(vlState.sym, null); vlRenderOut(); return; }
    if (t.closest('[data-vl-reset]')){ vlState.inputs = vlClone(vlState.defaults.inputs); vlState.scenario = null; vlSave(vlState.sym, null); renderValuationLab(); return; }
    if (t.closest('[data-vl-apply="beat"]')){
      var sb = VL.analyze(vlRow(), vlState.inputs, { range: false }).story.beat;
      if (vlFin(sb)){ vlState.inputs.epsShock = sb; vlState.inputs = VL.normalize(vlState.inputs); $('vl-inputs').innerHTML = vlInputsHtml(); vlChanged(); }
      return;
    }
    var pr = t.closest('[data-vl-preset]');
    if (pr){
      var id = pr.getAttribute('data-vl-preset');
      var next = id === 'base' ? vlClone(vlState.defaults.inputs) : VL.applyScenario(vlRow(), vlState.defaults.inputs, id);
      if (!next) return;
      // An environment moves the economic inputs; the method weights you set stay.
      next.weights = vlClone(vlState.inputs.weights || vlState.defaults.inputs.weights);
      vlState.inputs = VL.normalize(next); vlState.scenario = id === 'base' ? null : id;
      vlSave(vlState.sym, JSON.stringify(vlState.inputs) === JSON.stringify(vlState.defaults.inputs) ? null : vlState.inputs);
      renderValuationLab();
    }
  });
`;
}
