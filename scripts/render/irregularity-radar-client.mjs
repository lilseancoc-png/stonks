// Irregularity radar card on the Owner Quant labs page (2026-12-04, R6 of the
// ML / pattern-mining roadmap). Reads the Owner-only irregularity-radar.json
// (lib/irregularity-radar.mjs): stock-only shocks, unusual volume and
// decoupled pairs over the last five sessions, each with the news events and
// earnings beside it. Pasted into app.js via Function.toString(), so it stays
// self-contained.
export function irregularityRadarFactory(host, doc, views, symbolHref, dataUrl, openSymbol) {
  const $ = id => doc.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const num = (value, digits = 2) => finite(value) ? value.toFixed(digits) : '—';
  const pct = value => finite(value) ? (value > 0 ? '+' : '') + value.toFixed(2) + '%' : '—';
  const state = {data:null, pending:false, error:null, bound:false, onlyUnexplained:views.get('irr-radar.unexplained', false)};
  const link = symbol => '<a class="pat-sym" href="' + esc(symbolHref(symbol)) + '" data-irr-open="' + esc(symbol) + '">' + esc(symbol) + '</a>';
  function newsHtml(row) {
    const bits = [];
    if (row.earnings) bits.push('<span class="irr-tag irr-earn">Earnings ' + esc(row.earnings) + '</span>');
    for (const n of row.news || []) bits.push('<span class="irr-news"><b>' + esc(n.date) + '</b> ' + esc(n.title) + (n.source ? ' <small>' + esc(n.source) + (n.impact ? ' · ' + esc(n.impact) + ' impact' : '') + '</small>' : '') + '</span>');
    return bits.length ? bits.join('') : '<span class="irr-tag irr-none">No news found</span>';
  }
  function table(cols, rows, key, empty) {
    return views.tableHtml(cols, rows, {key:'irr-' + key, empty});
  }
  function render() {
    const root = $('irregularity-radar-root'), eye = $('irregularity-radar-eyebrow');
    if (!root) return;
    if (!state.data) { root.innerHTML = '<p class="hint">' + (state.error ? 'The radar could not load (' + esc(state.error.message || state.error) + '). <button type="button" class="book-more" data-irr-retry>Retry</button>' : 'Loading the radar…') + '</p>'; return; }
    const d = state.data, c = d.counts || {}, rt = d.ruleText || {};
    if (eye) eye.textContent = 'Owner · ' + (d.window?.from || '—') + ' to ' + (d.window?.to || '—');
    const keep = row => !state.onlyUnexplained || !row.explained;
    const shocks = (d.shocks || []).filter(keep), volume = (d.volume || []).filter(keep);
    const pairs = (d.pairs || []).filter(p => !state.onlyUnexplained || !(p.aLink?.explained || p.bLink?.explained));
    const stale = Date.parse(d.builtAtIso);
    root.innerHTML =
      '<div class="irr-kpis"><div><b>' + esc(c.shocks ?? 0) + '</b><span>stock-only shocks</span></div><div><b>' + esc(c.unexplainedShocks ?? 0) + '</b><span>with no news found</span></div><div><b>' + esc(c.volume ?? 0) + '</b><span>3x volume days</span></div><div><b>' + esc(c.pairs ?? 0) + '</b><span>pairs broke apart (of ' + esc(c.pairsTested ?? 0) + ' linked)</span></div></div>' +
      '<label class="irr-toggle"><input type="checkbox" data-irr-unexplained' + (state.onlyUnexplained ? ' checked' : '') + '> Only rows with no news found</label>' +
      ((!finite(stale) || Date.now() - stale > 72 * 3600000) ? '<p class="pat-flag" role="status">This radar is more than three days old.</p>' : '') +
      '<h3 class="irr-h">Stock-only shocks</h3><p class="hint">' + esc(rt.shocks || '') + '</p>' +
      table([
        {label:'Ticker', cell:r => link(r.symbol), sort:r => r.symbol},
        {label:'Day', cell:r => esc(r.date), sort:r => r.date},
        {label:'Move', num:true, cell:r => pct(r.retPct), sort:r => r.retPct},
        {label:'vs market (sd)', num:true, cell:r => num(r.zMarket), sort:r => Math.abs(r.zMarket)},
        {label:'vs sector (sd)', num:true, cell:r => num(r.zSector) + (r.sectorUsed ? '' : '<small> market</small>'), sort:r => Math.abs(r.zSector)},
        {label:'Volume', num:true, cell:r => finite(r.volRatio) ? num(r.volRatio, 1) + 'x' : '—', sort:r => r.volRatio},
        {label:'News beside it', cell:r => newsHtml(r), sort:r => r.explained ? 1 : 0},
      ], shocks, 'shocks', 'No stock-only shock in the last five sessions.') +
      '<h3 class="irr-h">Unusual volume</h3><p class="hint">' + esc(rt.volume || '') + '</p>' +
      table([
        {label:'Ticker', cell:r => link(r.symbol) + (r.fund ? '<small> fund</small>' : ''), sort:r => r.symbol},
        {label:'Day', cell:r => esc(r.date), sort:r => r.date},
        {label:'Volume', num:true, cell:r => num(r.volRatio, 1) + 'x', sort:r => r.volRatio},
        {label:'Move', num:true, cell:r => pct(r.retPct), sort:r => r.retPct},
        {label:'vs sector (sd)', num:true, cell:r => num(r.zSector), sort:r => finite(r.zSector) ? Math.abs(r.zSector) : null},
        {label:'News beside it', cell:r => newsHtml(r), sort:r => r.explained ? 1 : 0},
      ], volume, 'volume', 'No 3x volume day in the last five sessions.') +
      '<h3 class="irr-h">Pairs that broke apart</h3><p class="hint">' + esc(rt.pairs || '') + '</p>' +
      table([
        {label:'Pair', cell:r => link(r.a) + ' / ' + link(r.b), sort:r => r.a + r.b},
        {label:'Link beyond market (120 sessions)', num:true, cell:r => num(r.corr) + '<small> beta ' + num(r.beta) + '</small>', sort:r => r.corr},
        {label:'Last 20 sessions', num:true, cell:r => num(r.corr20), sort:r => r.corr20},
        {label:'5-session moves', cell:r => esc(r.a) + ' ' + pct(r.aPct) + ' · ' + esc(r.b) + ' ' + pct(r.bPct), sort:r => r.gapPct},
        {label:'Gap (sd)', num:true, cell:r => num(r.z) + '<small> ' + esc(r.read || '') + '</small>', sort:r => Math.abs(r.z)},
        {label:'News beside it', cell:r => '<div><b>' + esc(r.a) + '</b> ' + newsHtml(r.aLink || {}) + '</div><div><b>' + esc(r.b) + '</b> ' + newsHtml(r.bLink || {}) + '</div>', sort:r => (r.aLink?.explained ? 1 : 0) + (r.bLink?.explained ? 1 : 0)},
      ], pairs, 'pairs', 'No linked pair broke apart in the last five sessions.') +
      '<p class="hint">' + esc(rt.news || '') + ' ' + esc(d.note || '') + '</p>';
  }
  function bind() {
    const root = $('irregularity-radar-root');
    if (!root || state.bound) return;
    state.bound = true;
    root.addEventListener('click', event => {
      const open = event.target.closest('a[data-irr-open]');
      if (open && typeof openSymbol === 'function' && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); openSymbol(open.dataset.irrOpen); return; }
      if (event.target.closest('[data-irr-retry]')) load(true);
    });
    root.addEventListener('change', event => {
      if (!event.target.hasAttribute('data-irr-unexplained')) return;
      state.onlyUnexplained = !!event.target.checked; views.set('irr-radar.unexplained', state.onlyUnexplained); render();
    });
  }
  async function load(force = false) {
    bind();
    if (state.pending) return;
    if (state.data && !force) { render(); return; }
    state.pending = true; state.error = null; render();
    try {
      const response = await host.fetch(dataUrl('irregularity-radar.json'), {cache:'no-store', credentials:'same-origin'});
      if (response.status === 404) throw Error('not built yet; the next data build creates it');
      if (!response.ok) throw Error('HTTP ' + response.status);
      state.data = await response.json();
    } catch (error) { state.error = error; }
    finally { state.pending = false; render(); }
  }
  return {load, render};
}
