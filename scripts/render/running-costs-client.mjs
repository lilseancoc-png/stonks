// "Running costs" Owner page (Owner · Admin → Running costs, 2026-11-30,
// docs/running-costs.md). What Mingstreet costs to run each day against the
// budget the Owners set, who pays for each service, and (with an admin key)
// Anthropic's own bill beside our estimate. Reads ai-cost-history.json
// (lib/ai-cost-history.mjs) and the Owner Settings "Costs" rows from
// /api/auth/owner-settings; saving goes through that same endpoint, so every
// change has a name, a time and an undo on the Settings page. Display only:
// nothing here stops or changes an AI call, a pick or an engine trade.
// Serialized into app.js with toString(): ES5 only, self-contained.

export function runningCostsSection() {
  return `<section class="card" id="running-costs-section">
    <header class="card-header"><h2 class="card-title">Running costs</h2></header>
    <p class="hint">Owner only. What it costs to run Mingstreet: AI spend by day against your budget, every service the site uses, and who pays for each. The budget is a line and a warning only. It never stops an AI call, so it cannot change a pick, a grade or an engine trade.</p>
    <div id="running-costs-root" aria-live="polite"></div>
  </section>`;
}

export function runningCostsClient(window, document, ctx) {
  var hist = null, settings = null, settingsError = '', error = '', loading = false, generation = 0, editing = false, busy = false, saveMsg = '';
  var SERVICES = ctx.services || [], FREE = ctx.freeServices || [], PAYERS = ctx.payers || [], LABELS = ctx.typeLabels || {};
  var DEFAULTS = { COST_BUDGET_DAY_USD: 4.5, COST_CLAUDE_CREDIT_USD: 100 };
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function usd(v, digits){
    if (v == null || !isFinite(Number(v))) return '—';
    var n = Number(v), d = digits != null ? digits : (Math.abs(n) < 100 ? 2 : 0);
    return (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function when(v){
    var n = Date.parse(v); if (!isFinite(n)) return '—';
    try { return new Date(n).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'; }
    catch (e) { return new Date(n).toLocaleString(); }
  }
  function dayLabel(d){ try { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return d; } }
  function etToday(){
    try { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); }
    catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  function addDays(d, n){ var t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function isTrading(d){
    var wd = new Date(d + 'T12:00:00Z').getUTCDay();
    return wd !== 0 && wd !== 6 && !(ctx.holidays && Object.prototype.hasOwnProperty.call(ctx.holidays, d));
  }
  function providerOf(model){ model = String(model || ''); return model.indexOf('claude-') === 0 ? 'claude' : (model.indexOf('gemini') === 0 ? 'gemini' : 'other'); }
  function typeLabel(t){ if (/^brief-/.test(t)) return 'Briefs'; return LABELS[t] || t; }
  function payerName(id){ for (var i = 0; i < PAYERS.length; i++) if (PAYERS[i][0] === id) return PAYERS[i][1]; return 'Not set'; }

  // --- settings: live from Owner Settings, else the bake's copy ---------------
  function setting(key){
    var list = settings && settings.settings || [];
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return null;
  }
  function value(key){
    var s = setting(key); if (s) return s.value;
    var c = hist && hist.config;
    if (c) {
      if (key === 'COST_BUDGET_DAY_USD') return c.budgetPerTradingDay;
      if (key === 'COST_CLAUDE_CREDIT_USD') return c.monthlyCredit;
      for (var i = 0; i < SERVICES.length; i++) {
        var sv = SERVICES[i], cs = c.services && c.services[sv.id];
        if (cs && key === sv.payerKey) return cs.payer;
        if (cs && key === sv.usdKey) return cs.price;
      }
    }
    if (DEFAULTS.hasOwnProperty(key)) return DEFAULTS[key];
    for (var j = 0; j < SERVICES.length; j++) { if (SERVICES[j].payerKey === key) return SERVICES[j].payerDefault; if (SERVICES[j].usdKey === key) return 0; }
    return null;
  }
  function monthlyOf(sv){ var p = Number(value(sv.usdKey)) || 0; return sv.per === 'year' ? p / 12 : p; }

  // --- the numbers --------------------------------------------------------------
  // One row per US Eastern day. Days before the Eastern ledger began come from
  // the UTC rows (the 19:00 ET transcript job then counts on the next day).
  function dayMap(){
    var map = {}, et = (hist && hist.etDays) || [], utc = (hist && hist.days) || [];
    var firstEt = et.length ? et[0].d : '9999-99-99';
    utc.forEach(function(r){
      if (r.d >= firstEt) return;
      var providers = {};
      Object.keys(r.models || {}).forEach(function(m){ var p = providerOf(m); providers[p] = (providers[p] || 0) + (r.models[m] || 0); });
      map[r.d] = { d: r.d, usd: r.usd || 0, calls: r.calls || 0, providers: providers, models: r.models || {}, types: r.types || {}, approx: true };
    });
    et.forEach(function(r){ map[r.d] = { d: r.d, usd: r.usd || 0, calls: r.calls || 0, providers: r.providers || {}, models: r.models || {}, types: r.types || {}, unpriced: r.unpriced || 0 }; });
    return map;
  }
  function numbers(){
    var map = dayMap(), today = etToday(), month = today.slice(0, 7);
    var budget = Number(value('COST_BUDGET_DAY_USD')) || DEFAULTS.COST_BUDGET_DAY_USD, credit = Number(value('COST_CLAUDE_CREDIT_USD'));
    var first = month + '-01', d, tdMonth = 0, tdLeft = 0, offLeft = 0, mtd = 0, claudeMtd = 0, geminiMtd = 0, types = {}, models = {}, approx = false;
    for (d = first; d.slice(0, 7) === month; d = addDays(d, 1)) {
      var trading = isTrading(d);
      if (trading) tdMonth++;
      if (d > today) { if (trading) tdLeft++; else offLeft++; continue; }
      var r = map[d]; if (!r) continue;
      if (r.approx) approx = true;
      mtd += r.usd; claudeMtd += r.providers.claude || 0; geminiMtd += r.providers.gemini || 0;
      Object.keys(r.types).forEach(function(t){ var k = typeLabel(t); var v = r.types[t]; types[k] = types[k] || { usd: 0, calls: 0 }; types[k].usd += v.usd || 0; types[k].calls += v.calls || 0; });
      Object.keys(r.models).forEach(function(m){ models[m] = (models[m] || 0) + (r.models[m] || 0); });
    }
    // Run rate: the last ten trading days and last eight other days before today.
    var tr = [], off = [];
    for (d = addDays(today, -1); (tr.length < 10 || off.length < 8) && d > addDays(today, -60); d = addDays(d, -1)) {
      var row = map[d]; if (!row) continue;
      if (isTrading(d)) { if (tr.length < 10) tr.push(row.usd); } else if (off.length < 8) off.push(row.usd);
    }
    var avg = function(a){ return a.length ? a.reduce(function(x, y){ return x + y; }, 0) / a.length : null; };
    var avgTr = avg(tr), avgOff = avg(off) || 0;
    var claudeShare = mtd > 0 ? claudeMtd / mtd : 1;
    var projected = avgTr == null ? null : mtd + avgTr * tdLeft + avgOff * offLeft;
    var last30 = [];
    for (d = addDays(today, -29); d <= today; d = addDays(d, 1)) last30.push({ d: d, row: map[d] || null, trading: isTrading(d) });
    var lastTrading = null; for (d = addDays(today, -1); d > addDays(today, -14); d = addDays(d, -1)) if (isTrading(d)) { lastTrading = d; break; }
    var t = map[today] || null;
    return {
      today: today, todayRow: t, todayUsd: t ? t.usd : 0, todayTrading: isTrading(today), budget: budget, credit: isFinite(credit) ? credit : 0,
      month: month, tdMonth: tdMonth, tdLeft: tdLeft, monthBudget: budget * tdMonth, mtd: mtd, claudeMtd: claudeMtd, geminiMtd: geminiMtd,
      avgTrading: avgTr, avgOff: avgOff, projected: projected, claudeProjected: projected == null ? null : projected * claudeShare,
      geminiProjected: projected == null ? null : projected * (mtd > 0 ? geminiMtd / mtd : 0),
      types: types, models: models, approx: approx, last30: last30, lastTrading: lastTrading, lastTradingRow: lastTrading ? map[lastTrading] || null : null,
      overDays: last30.filter(function(x){ return x.row && x.row.usd > budget; }).length
    };
  }

  // --- pieces -------------------------------------------------------------------
  function meter(v, max){
    var pct = max > 0 ? Math.min(100, Math.max(0, v / max * 100)) : 0, over = max > 0 && v > max;
    return '<div class="rc-meter' + (over ? ' rc-over' : '') + '" role="img" aria-label="' + Math.round(max > 0 ? v / max * 100 : 0) + '% of budget"><span style="width:' + pct.toFixed(1) + '%"></span></div>';
  }
  function tile(k, v, sub, extra){ return '<div class="rc-tile"><div class="rc-k">' + esc(k) + '</div><div class="rc-v">' + v + '</div>' + (extra || '') + (sub ? '<div class="rc-s">' + sub + '</div>' : '') + '</div>'; }
  function tilesHtml(n){
    var tiles = [];
    tiles.push(tile('Today (' + (n.todayTrading ? 'trading day' : 'market closed') + ')', esc(usd(n.todayUsd)), 'of ' + esc(usd(n.budget)) + ' a trading day' + (n.todayRow ? ' · ' + esc(n.todayRow.calls) + ' AI calls' : ' · no AI calls yet'), meter(n.todayUsd, n.budget)));
    tiles.push(tile('This month so far', esc(usd(n.mtd)), 'of ' + esc(usd(n.monthBudget, 0)) + ' (' + n.tdMonth + ' trading days × ' + esc(usd(n.budget)) + ')', meter(n.mtd, n.monthBudget)));
    tiles.push(tile('Month, at this pace', n.projected == null ? '—' : 'about ' + esc(usd(n.projected)), n.avgTrading == null ? 'Needs a few days of history.' : esc(usd(n.avgTrading)) + ' a trading day lately · ' + n.tdLeft + (n.tdLeft === 1 ? ' trading day left' : ' trading days left'), n.projected == null ? '' : meter(n.projected, n.monthBudget)));
    if (n.credit > 0) tiles.push(tile('Claude credit used', esc(usd(n.claudeMtd)), 'of ' + esc(usd(n.credit, 0)) + ' this month' + (n.claudeProjected != null ? ' · about ' + esc(usd(n.claudeProjected)) + ' by month end' : ''), meter(n.claudeMtd, n.credit)));
    var fixed = 0; SERVICES.forEach(function(sv){ if (sv.usdKey) fixed += monthlyOf(sv); });
    tiles.push(tile('Fixed plans', esc(usd(fixed)) + '<span class="rc-unit"> a month</span>', fixed ? 'from the prices you entered' : 'Everything else is on a free plan.'));
    return '<div class="rc-tiles">' + tiles.join('') + '</div>';
  }
  function warningsHtml(n){
    var w = [];
    if (n.todayTrading && n.todayUsd > n.budget) w.push('Today has already cost ' + usd(n.todayUsd) + ', over the ' + usd(n.budget) + ' budget for a trading day.');
    if (n.lastTradingRow && n.lastTradingRow.usd > n.budget) w.push(dayLabel(n.lastTrading) + ' cost ' + usd(n.lastTradingRow.usd) + ', over the ' + usd(n.budget) + ' budget.');
    if (n.projected != null && n.projected > n.monthBudget) w.push('At this pace the month comes to about ' + usd(n.projected) + ', over its ' + usd(n.monthBudget, 0) + ' budget.');
    if (n.credit > 0 && n.claudeProjected != null && n.claudeProjected > n.credit) w.push('Claude calls may use more than the ' + usd(n.credit, 0) + ' credit this month (about ' + usd(n.claudeProjected) + '). Past the credit, the key is billed or stops working, depending on the account.');
    else if (n.credit > 0 && n.claudeMtd > n.credit * 0.8) w.push('This month’s Claude calls have used ' + Math.round(n.claudeMtd / n.credit * 100) + '% of the ' + usd(n.credit, 0) + ' credit.');
    var b = hist && hist.bill;
    if (b && b.lastError) w.push('The last read of Anthropic’s bill failed (' + b.lastError + '), so the billed numbers are from ' + when(b.refreshedAt || b.fetchedAt) + '.');
    if (b && !b.ok && b.error) w.push('Anthropic’s bill could not be read (' + b.error + '). Check that the admin key is right and belongs to the organization that owns the Mingstreet key.');
    if (!w.length) return '<p class="rc-ok">Within budget: today, the month so far and the month at this pace are all under it.</p>';
    return '<div class="os-warn rc-warn"><strong>Over budget or close to it</strong><ul class="ot-list">' + w.map(function(x){ return '<li>' + esc(x) + '</li>'; }).join('') + '</ul><p class="os-muted">Warnings only. No AI call is stopped.</p></div>';
  }
  function chartHtml(n){
    var days = n.last30, W = 760, H = 220, L = 46, R = 12, T = 16, B = 34, w = W - L - R, h = H - T - B;
    var max = Math.max(n.budget * 1.25, Math.max.apply(null, days.map(function(x){ return x.row ? x.row.usd : 0; })) * 1.1, 0.01);
    var y = function(v){ return T + h - Math.min(1, v / max) * h; }, step = w / days.length, bw = Math.max(3, step - 3);
    var out = '', points = [];
    [0, max / 2, max].forEach(function(v){ out += '<line class="rc-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/><text class="rc-axis" x="' + (L - 6) + '" y="' + (y(v) + 4).toFixed(1) + '" text-anchor="end">' + esc(usd(v)) + '</text>'; });
    // Date labels: first, last, each 1st of the month and mid-window, never
    // closer than five bars (the last one wins a clash).
    var marks = [];
    days.forEach(function(x, i){ if (i === 0 || i === days.length - 1 || x.d.slice(8) === '01' || i === 15) marks.push(i); });
    var keep = {}, lastKept = 1e9;
    for (var mi = marks.length - 1; mi >= 0; mi--) if (lastKept - marks[mi] >= 5) { keep[marks[mi]] = true; lastKept = marks[mi]; }
    days.forEach(function(x, i){
      var v = x.row ? x.row.usd : 0, px = L + i * step + 1.5;
      var cls = 'rc-bar' + (v > n.budget ? ' rc-bar-over' : '') + (x.trading ? '' : ' rc-bar-off') + (x.d === n.today ? ' rc-bar-today' : '');
      out += '<rect class="' + cls + '" x="' + px.toFixed(1) + '" y="' + y(v).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(0.5, T + h - y(v)).toFixed(1) + '" rx="1.5"/>';
      var p = x.row && x.row.providers || {};
      points.push({ x: px + bw / 2, y: y(v), label: dayLabel(x.d) + (x.trading ? '' : ' (market closed)') + '\n' + usd(v, 3) + (x.row ? ' · ' + x.row.calls + ' calls' : ' · no calls') + (p.claude ? '\nClaude ' + usd(p.claude, 3) : '') + (p.gemini ? '\nGemini ' + usd(p.gemini, 3) : '') + (x.d === n.today ? '\nso far today' : '') });
      if (keep[i]) out += '<text class="rc-axis" x="' + (px + bw / 2).toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle">' + esc(new Date(x.d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })) + '</text>';
    });
    out += '<line class="rc-budget" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(n.budget).toFixed(1) + '" y2="' + y(n.budget).toFixed(1) + '"/>';
    var hover = typeof ctx.hover === 'function' ? ctx.hover(points) : '';
    return '<svg class="rc-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="AI cost by day, last 30 days" preserveAspectRatio="xMinYMin meet"' + hover + '>' + out + '</svg>' +
      '<p class="os-muted"><span class="rc-key" aria-hidden="true"></span> Dashed red line: the budget, ' + esc(usd(n.budget)) + ' a trading day. Days are US Eastern. Pale bars are days the market was closed. ' + n.overDays + ' of the last 30 days went over the budget line.' + (n.approx ? ' Days before this page began are counted by UTC day, so a 7 PM ET job can show on the next day.' : '') + '</p>';
  }
  function splitTable(title, obj, total, labelFn){
    var keys = Object.keys(obj).filter(function(k){ return (obj[k].usd != null ? obj[k].usd : obj[k]) > 0; });
    if (!keys.length) return '';
    var v = function(k){ return obj[k].usd != null ? obj[k].usd : obj[k]; };
    keys.sort(function(a, b){ return v(b) - v(a); });
    return '<div class="rc-split"><h4>' + esc(title) + '</h4><table class="ot-table"><thead><tr><th>' + esc(title.replace(/^By /, '').replace(/^./, function(c){ return c.toUpperCase(); })) + '</th>' + (obj[keys[0]].calls != null ? '<th class="num">Calls</th>' : '') + '<th class="num">Cost</th><th class="num">Share</th></tr></thead><tbody>' +
      keys.map(function(k){ return '<tr><td>' + esc(labelFn ? labelFn(k) : k) + '</td>' + (obj[k].calls != null ? '<td class="num">' + esc(obj[k].calls) + '</td>' : '') + '<td class="num">' + esc(usd(v(k))) + '</td><td class="num">' + (total > 0 ? Math.round(v(k) / total * 100) : 0) + '%</td></tr>'; }).join('') + '</tbody></table></div>';
  }
  function breakdownHtml(n){
    if (!(n.mtd > 0)) return '<p class="os-muted">No AI spend recorded this month yet.</p>';
    var prov = {}; if (n.claudeMtd) prov['Claude'] = n.claudeMtd; if (n.geminiMtd) prov['Gemini (backup)'] = n.geminiMtd;
    var other = n.mtd - n.claudeMtd - n.geminiMtd; if (other > 0.005) prov['Other'] = other;
    return '<div class="rc-splits">' + splitTable('By provider', prov, n.mtd) + splitTable('By job', n.types, n.mtd) + splitTable('By model', n.models, n.mtd) + '</div>';
  }
  function payerSelect(key){
    var cur = value(key);
    return '<select data-rc-key="' + esc(key) + '" aria-label="Who pays">' + PAYERS.map(function(p){ return '<option value="' + esc(p[0]) + '"' + (p[0] === cur ? ' selected' : '') + '>' + esc(p[1]) + '</option>'; }).join('') + '</select>';
  }
  function servicesHtml(n){
    var byPayer = {};
    var rows = SERVICES.map(function(sv){
      var monthly, costText;
      if (sv.kind === 'metered') {
        monthly = sv.id === 'claude' ? n.claudeProjected : n.geminiProjected;
        var sofar = sv.id === 'claude' ? n.claudeMtd : n.geminiMtd;
        if (monthly == null) monthly = sofar;
        costText = esc(usd(sofar)) + ' so far' + (monthly !== sofar ? '<br><span class="os-muted">about ' + esc(usd(monthly)) + ' by month end</span>' : '');
      } else {
        monthly = monthlyOf(sv);
        var price = Number(value(sv.usdKey)) || 0;
        costText = editing ? '<label class="rc-price">$<input type="number" min="0" max="1000" step="1" inputmode="decimal" data-rc-key="' + esc(sv.usdKey) + '" value="' + esc(price) + '" aria-label="' + esc(sv.label) + ' price per ' + esc(sv.per) + '"> a ' + esc(sv.per) + '</label>'
          : (price ? esc(usd(price)) + ' a ' + esc(sv.per) + (sv.per === 'year' ? '<br><span class="os-muted">' + esc(usd(monthly)) + ' a month</span>' : '') : (sv.id === 'domain' ? '<span class="os-muted">Price not entered</span>' : 'Free'));
      }
      var who = value(sv.payerKey);
      if (monthly) { byPayer[who] = (byPayer[who] || 0) + monthly; }
      return '<tr><td><strong>' + esc(sv.label) + '</strong><div class="os-muted">' + esc(sv.what) + (sv.plan ? ' Plan: ' + esc(sv.plan) + '.' : '') + (sv.tracked ? ' ' + esc(sv.tracked) : '') + '</div></td><td>' + (editing ? payerSelect(sv.payerKey) : esc(payerName(who))) + '</td><td class="num">' + costText + '</td></tr>';
    }).join('');
    var payerRows = Object.keys(byPayer).filter(function(k){ return byPayer[k] > 0.005; }).sort(function(a, b){ return byPayer[b] - byPayer[a]; });
    var total = payerRows.reduce(function(a, k){ return a + byPayer[k]; }, 0);
    return '<div class="ot-wrap"><table class="ot-table rc-services"><thead><tr><th>Service</th><th>Who pays</th><th class="num">This month</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      (payerRows.length ? '<h4 class="rc-h4">Each Owner’s share this month (AI at this pace, plans at their monthly price)</h4><div class="rc-tiles rc-payers">' + payerRows.map(function(k){ return tile(payerName(k), esc(usd(byPayer[k])), total > 0 ? Math.round(byPayer[k] / total * 100) + '% of ' + esc(usd(total)) : ''); }).join('') + '</div>' : '') +
      '<p class="os-muted">Also used, free: ' + FREE.map(function(f){ return esc(f[0]) + ' (' + esc(f[1]) + ')'; }).join(', ') + '.</p>';
  }
  function budgetFormHtml(){
    if (!editing) return '';
    return '<div class="rc-form"><label>AI budget per trading day <span class="rc-price">$<input type="number" min="0.5" max="50" step="0.25" inputmode="decimal" data-rc-key="COST_BUDGET_DAY_USD" value="' + esc(value('COST_BUDGET_DAY_USD')) + '"></span></label>' +
      '<label>Claude credit per month <span class="rc-price">$<input type="number" min="0" max="1000" step="5" inputmode="decimal" data-rc-key="COST_CLAUDE_CREDIT_USD" value="' + esc(value('COST_CLAUDE_CREDIT_USD')) + '"></span></label></div>';
  }
  function billHtml(){
    var b = hist && hist.bill;
    if (!b || (!b.ok && !b.days)) {
      return '<p>Not connected. The numbers above are our own estimate: every call is priced from the token counts Anthropic sends back, at Anthropic’s list prices. To show Anthropic’s actual bill beside it:</p><ol class="ot-list"><li>MiniMe creates an Admin API key in the Claude Console (Settings → Admin keys) in the organization that owns the Mingstreet key. Admin keys need a Console organization, not an individual account.</li><li>LilSean adds it to the repo as the GitHub Actions secret <code>ANTHROPIC_ADMIN_KEY</code>.</li><li>The next build reads the bill (at most once an hour) and saves only dollar amounts. The key stays in the build and is never shown here.</li></ol>';
    }
    var est = {}; ((hist && hist.days) || []).forEach(function(r){ var c = 0; Object.keys(r.models || {}).forEach(function(m){ if (providerOf(m) === 'claude') c += r.models[m] || 0; }); est[r.d] = c; });
    var days = (b.days || []).slice(-14).reverse();
    var names = b.keyNames || {}, keyTotals = {};
    (b.days || []).forEach(function(d){ if (d.d.slice(0, 7) === etToday().slice(0, 7)) Object.keys(d.keys || {}).forEach(function(k){ keyTotals[k] = (keyTotals[k] || 0) + d.keys[k]; }); });
    var keyRows = Object.keys(keyTotals).sort(function(a, c){ return keyTotals[c] - keyTotals[a]; });
    var estMonth = 0; Object.keys(est).forEach(function(d){ if (d.slice(0, 7) === etToday().slice(0, 7)) estMonth += est[d]; });
    return '<p>Billed by Anthropic this month: <strong>' + esc(usd(b.monthUsd)) + '</strong> (all keys in the organization), against our Claude estimate of ' + esc(usd(estMonth)) + ' for the same UTC days. Anthropic’s data runs to ' + esc(when(b.refreshedAt)) + ' and usually lags by up to a few hours, sometimes a day; read ' + esc(when(b.fetchedAt)) + '.</p>' +
      (keyRows.length ? '<h4 class="rc-h4">By API key, this month</h4><table class="ot-table"><tbody>' + keyRows.map(function(k){ return '<tr><td>' + esc(names[k] || (k === 'none' ? 'No key (Console use)' : k)) + '</td><td class="num">' + esc(usd(keyTotals[k])) + '</td></tr>'; }).join('') + '</tbody></table>' : '') +
      '<h4 class="rc-h4">Billed against our estimate, by UTC day</h4><div class="ot-wrap"><table class="ot-table"><thead><tr><th>Day (UTC)</th><th class="num">Billed</th><th class="num">Our estimate</th><th class="num">Gap</th></tr></thead><tbody>' +
      days.map(function(d){ var e = est[d.d] || 0, gap = d.usd - e; return '<tr><td>' + esc(dayLabel(d.d)) + '</td><td class="num">' + esc(usd(d.usd, 3)) + '</td><td class="num">' + esc(usd(e, 3)) + '</td><td class="num">' + (e > 0 || d.usd > 0 ? esc((gap >= 0 ? '+' : '') + usd(gap, 3)) : '—') + '</td></tr>'; }).join('') + '</tbody></table></div>' +
      '<p class="os-muted">The bill covers every key in the organization, including Console use; our estimate covers the site’s scheduled calls. The newest day is partial until Anthropic catches up.</p>';
  }
  function historyHtml(){
    var hs = (settings && settings.history) || [], out = [];
    hs.forEach(function(h){
      var ch = (h.changes || []).filter(function(c){ return /^COST_/.test(c.key); });
      if (!ch.length) return;
      out.push('<li>' + esc(when(h.at)) + (h.by ? ' · ' + esc(h.by) : '') + (h.undone ? ' · undone' : '') + ': ' + ch.map(function(c){
        var s = setting(c.key) || { label: c.key, kind: 'number' };
        var f = c.from == null ? s.default : c.from, t = c.to == null ? s.default : c.to;
        var fmt = function(v){ return s.kind === 'choice' ? payerName(v) : usd(v); };
        return esc(s.label) + ' ' + esc(fmt(f)) + ' → ' + esc(fmt(t));
      }).join('; ') + '</li>');
    });
    if (!out.length) return '<p class="os-muted">No changes to the budget or payers yet.</p>';
    return '<ul class="ot-list">' + out.slice(0, 12).join('') + '</ul><p class="os-muted">Undo a change on Settings → Costs.</p>';
  }
  function render(){
    var root = document.getElementById('running-costs-root'); if (!root) return;
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (loading && !hist) { root.innerHTML = '<p class="os-muted">Loading costs…</p>'; return; }
    if (error && !hist) { root.innerHTML = '<p class="os-warn">' + esc(error) + '</p><p><button type="button" class="book-more" data-rc-refresh>Try again</button></p>'; bind(root); return; }
    if (!hist) { root.innerHTML = ''; return; }
    var n = numbers();
    var canEdit = !!settings;
    root.innerHTML =
      (settingsError ? '<p class="os-note">' + esc(settingsError) + ' Showing the budget and payers as the last build saved them.</p>' : '') +
      warningsHtml(n) + tilesHtml(n) +
      '<h3 class="ot-h">AI cost by day</h3>' + chartHtml(n) +
      '<h3 class="ot-h">Where this month’s AI money went</h3>' + breakdownHtml(n) +
      '<h3 class="ot-h">Services and who pays</h3>' +
      '<p class="os-toolbar">' + (canEdit ? (editing
        ? '<button type="button" class="book-more" data-rc-save' + (busy ? ' disabled' : '') + '>' + (busy ? 'Saving…' : 'Save changes') + '</button> <button type="button" class="book-more" data-rc-cancel' + (busy ? ' disabled' : '') + '>Cancel</button>'
        : '<button type="button" class="book-more" data-rc-edit>Edit budget, payers and prices</button>') : '<span class="os-muted">Editing needs the Settings service, which did not answer.</span>') +
      (saveMsg ? ' <span class="os-meta" role="status">' + esc(saveMsg) + '</span>' : '') + '</p>' +
      budgetFormHtml() + servicesHtml(n) +
      '<h3 class="ot-h">Anthropic’s own bill</h3>' + billHtml() +
      '<h3 class="ot-h">Recent changes</h3>' + historyHtml() +
      '<p class="os-muted">AI cost is estimated per call from the token counts each provider returns, at list prices (Claude Sonnet 5.5 and 5.6 $2 / $10, Haiku 5.5 $0.10 / $0.50 per million input / output tokens, web searches $0.01 each; Gemini at Google’s paid rates). Ledger updated ' + esc(when(hist.updatedAt)) + '.' + (hist.config && hist.config.at ? ' Budget last applied by the ' + esc(when(hist.config.at)) + ' build.' : '') + '</p>' +
      '<p class="os-toolbar"><button type="button" class="book-more" data-rc-refresh' + (loading ? ' disabled' : '') + '>' + (loading ? 'Refreshing…' : 'Refresh') + '</button></p>';
    bind(root);
  }
  function bind(root){
    var rf = root.querySelector('[data-rc-refresh]'); if (rf) rf.addEventListener('click', function(){ load(true); });
    var ed = root.querySelector('[data-rc-edit]'); if (ed) ed.addEventListener('click', function(){ editing = true; saveMsg = ''; render(); });
    var cn = root.querySelector('[data-rc-cancel]'); if (cn) cn.addEventListener('click', function(){ editing = false; saveMsg = ''; render(); });
    var sv = root.querySelector('[data-rc-save]'); if (sv) sv.addEventListener('click', function(){ save(root); });
  }
  function save(root){
    if (busy) return;
    var values = {}, count = 0, bad = '';
    Array.prototype.forEach.call(root.querySelectorAll('[data-rc-key]'), function(el){
      var key = el.getAttribute('data-rc-key'), s = setting(key); if (!s) return;
      var v = el.tagName === 'SELECT' ? el.value : Number(el.value);
      if (el.tagName !== 'SELECT') {
        if (el.value === '' || !isFinite(v) || v < s.min || v > s.max) { bad = s.label + ' must be between $' + s.min + ' and $' + s.max + '.'; return; }
        if (s.step) v = Math.round(v / s.step) * s.step;
        v = Math.round(v * 100) / 100;
      }
      if (v !== s.value) { values[key] = v; count++; }
    });
    if (bad) { saveMsg = bad; render(); return; }
    if (!count) { editing = false; saveMsg = 'Nothing changed.'; render(); return; }
    busy = true; saveMsg = ''; render();
    var gen = generation;
    fetch('/api/auth/owner-settings', { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ act: 'set', values: values }) }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (gen !== generation) return;
        if (r.status === 401) { ctx.revoke(); throw new Error('Sign in again to change costs.'); }
        if (!r.ok || !j || !Array.isArray(j.settings)) throw new Error('Could not save (' + (j && j.error || ('HTTP ' + r.status)) + ').');
        settings = j; editing = false; saveMsg = 'Saved. ' + count + (count === 1 ? ' change' : ' changes') + ', shown here now and saved by the next build.';
      });
    }).catch(function(e){ if (gen === generation) saveMsg = e.message || 'Could not save.'; })
      .then(function(){ if (gen !== generation) return; busy = false; render(); });
  }
  function load(force){
    if (!ctx.owner() || loading) return;
    if (!force && hist && Date.now() - (load.at || 0) < 5 * 60 * 1000) { render(); return; }
    var gen = generation;
    loading = true; error = ''; render();
    var a = ctx.fetchData('ai-cost-history.json').then(function(j){
      if (gen !== generation) return;
      if (!j || !Array.isArray(j.days)) throw new Error('The cost ledger is not written yet. It is saved by every build.');
      hist = j;
    }).catch(function(e){ if (gen === generation) error = e && e.status === 401 ? 'Sign in again to see costs.' : e && e.status === 404 ? 'The cost ledger is not written yet. It is saved by every build.' : 'The cost ledger could not be loaded (' + ((e && e.message) || 'no answer') + ').'; });
    var b = fetch('/api/auth/owner-settings', { method: 'GET', cache: 'no-store', credentials: 'same-origin' }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (gen !== generation) return;
        if (r.status === 401) { ctx.revoke(); return; }
        if (!r.ok || !j || !Array.isArray(j.settings)) throw new Error('The Settings service did not answer.');
        settings = j; settingsError = '';
      });
    }).catch(function(e){ if (gen === generation) { settingsError = e.message || 'The Settings service did not answer.'; } });
    Promise.all([a, b]).then(function(){ if (gen !== generation) return; loading = false; load.at = Date.now(); render(); });
  }
  function reset(){ generation++; hist = null; settings = null; error = ''; settingsError = ''; loading = false; editing = false; busy = false; saveMsg = ''; load.at = 0; var root = document.getElementById('running-costs-root'); if (root) root.innerHTML = ''; }
  return { load: function(){ load(false); }, reset: reset };
}

export const runningCostsCss = `
#running-costs-section { max-width: 1080px; }
.rc-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin: 10px 0 4px; }
.rc-tile { padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; min-width: 0; }
.rc-k { font: 500 12px/1.3 var(--font-sans); color: var(--muted); }
.rc-v { font: 600 20px/1.3 var(--font-sans); color: var(--text); margin-top: 2px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.rc-unit { font-size: 12px; font-weight: 500; color: var(--muted); }
.rc-s { font-size: 12px; color: var(--muted); margin-top: 4px; line-height: 1.4; }
.rc-meter { height: 6px; border-radius: 3px; background: var(--border); margin-top: 6px; overflow: hidden; }
.rc-meter span { display: block; height: 100%; background: var(--accent, #3b82f6); border-radius: 3px; }
.rc-meter.rc-over span { background: var(--neg, #d8453f); }
.rc-ok { margin: 8px 0; padding: 8px 12px; border-radius: 8px; border: 1px solid var(--border); font-size: 13px; }
.rc-warn ul { margin-top: 6px; }
.rc-chart { width: 100%; height: auto; display: block; margin: 6px 0; }
.rc-grid { stroke: var(--border); stroke-width: 1; }
.rc-axis { font: 11px var(--font-sans); fill: var(--muted); }
.rc-bar { fill: var(--accent, #3b82f6); }
.rc-bar-off { opacity: 0.45; }
.rc-bar-over { fill: var(--neg, #d8453f); }
.rc-bar-today { stroke: var(--text); stroke-width: 1; }
.rc-budget { stroke: var(--neg, #d8453f); stroke-width: 1.5; stroke-dasharray: 5 4; }
.rc-key { display: inline-block; width: 18px; height: 0; border-top: 2px dashed var(--neg, #d8453f); vertical-align: middle; margin-right: 4px; }
.rc-splits { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
.rc-split h4, .rc-h4 { font: 600 13px/1.3 var(--font-sans); margin: 12px 0 6px; }
.rc-services td { vertical-align: top; }
.rc-services td .os-muted { font-size: 12px; margin-top: 2px; max-width: 560px; }
.rc-services select { max-width: 100%; }
.rc-price input { width: 84px; margin: 0 4px; }
.rc-form { display: flex; flex-wrap: wrap; gap: 10px 24px; margin: 8px 0 12px; font-size: 13px; }
.rc-form label { display: flex; align-items: center; gap: 6px; }
.rc-payers .rc-v { font-size: 18px; }
@media (max-width: 560px) { .rc-v { font-size: 18px; } .rc-services td .os-muted { display: none; } }
`;
