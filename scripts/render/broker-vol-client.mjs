// Options vol board card on the Owner Quant labs page (2026-12-10). Reads the
// Owner-only tastytrade-metrics.json (lib/tastytrade.mjs): IV with its rank
// and percentile over the past year, realized vol and the gap, IV by expiry,
// beta, borrow, liquidity and the next report's date and time for every
// covered name, plus the checks against our own IV history and report dates.
// Broker data: never on a public page. Pasted into app.js via
// Function.toString(), so it stays self-contained (no outside names, no
// backticks or backslashes).
export function brokerVolFactory(host, doc, views, symbolHref, dataUrl, openSymbol) {
  const $ = id => doc.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const pct = (value, digits = 1) => finite(value) ? (value * 100).toFixed(digits) + '%' : '—';
  const pts = value => finite(value) ? (value > 0 ? '+' : '') + (value * 100).toFixed(1) : '—';
  const whole = value => finite(value) ? String(Math.round(value)) : '—';
  const time = s => s === 'AM' ? 'before open' : s === 'PM' ? 'after close' : 'time not set';
  const state = {data:null, pending:false, error:null, bound:false};
  // tastytrade keeps a company's last report date until the next one is set,
  // so a date before today (ET) is the last report, not the next.
  const todayEt = () => new Date().toLocaleDateString('en-CA', {timeZone:'America/New_York'});
  const nextReport = r => !!(r.earn && r.earn.date && r.earn.date >= todayEt());
  const link = symbol => '<a class="pat-sym" href="' + esc(symbolHref(symbol)) + '" data-bvol-open="' + esc(symbol) + '">' + esc(symbol) + '</a>';
  function table(cols, rows, key, empty) {
    return views.tableHtml(cols, rows, {key:'bvol-' + key, empty});
  }
  function render() {
    const root = $('broker-vol-root'), eye = $('broker-vol-eyebrow');
    if (!root) return;
    if (!state.data) { root.innerHTML = '<p class="hint">' + (state.error ? 'The vol board could not load (' + esc(state.error.message || state.error) + '). <button type="button" class="book-more" data-bvol-retry>Retry</button>' : 'Loading the vol board…') + '</p>'; return; }
    const d = state.data, cov = d.coverage || {}, ck = d.checks || {};
    const asOf = Date.parse(d.asOfIso || '');
    if (eye) eye.textContent = 'Owner · tastytrade' + (finite(asOf) ? ' · ' + new Date(asOf).toLocaleString('en-US', {timeZone:'America/New_York', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) + ' ET' : '');
    if (d.off) { root.innerHTML = '<p class="hint">The tastytrade read is switched off (Owner Settings, Data &amp; desks). The engines and the AI grader use our own data only.</p>'; return; }
    const rows = Object.keys(d.rows || {}).sort().map(sym => Object.assign({symbol:sym}, d.rows[sym]));
    const thin = Array.isArray(ck.thinIv) ? ck.thinIv : [];
    const filled = (ck.earningsFilled || []).length + (ck.earningsSessions || []).length;
    const disagree = Array.isArray(ck.earningsDisagree) ? ck.earningsDisagree : [];
    root.innerHTML =
      '<div class="irr-kpis"><div><b>' + esc(cov.fresh ?? 0) + ' / ' + esc(cov.of ?? 0) + '</b><span>names read this build</span></div><div><b>' + esc(rows.filter(r => finite(r.ivp) && r.ivp >= 80).length) + '</b><span>IV in the top fifth of its year</span></div><div><b>' + esc(thin.length) + '</b><span>names where our own IV history is short</span></div><div><b>' + esc(filled) + '</b><span>report dates or times filled</span></div></div>' +
      (d.error ? '<p class="pat-flag" role="status">The last tastytrade read failed; rows below are carried from earlier builds (marked stale). The engines and the grader fall back to our own data.</p>' : '') +
      ((!finite(asOf) || Date.now() - asOf > 72 * 3600000) && rows.length ? '<p class="pat-flag" role="status">These numbers are more than three days old.</p>' : '') +
      table([
        {label:'Ticker', cell:r => link(r.symbol) + (r.stale ? '<small> stale</small>' : ''), sort:r => r.symbol},
        {label:'IV', num:true, cell:r => pct(r.iv), sort:r => r.iv},
        {label:'IV rank', num:true, cell:r => whole(r.ivr), sort:r => r.ivr},
        {label:'IV percentile', num:true, cell:r => whole(r.ivp), sort:r => r.ivp},
        {label:'5-day IV change', num:true, cell:r => pts(r.iv5dChg), sort:r => r.iv5dChg},
        {label:'30-day realized', num:true, cell:r => pct(r.hv30), sort:r => r.hv30},
        {label:'IV over realized (pts)', num:true, cell:r => pts(r.ivHv), sort:r => r.ivHv},
        {label:'Beta', num:true, cell:r => finite(r.beta) ? r.beta.toFixed(2) : '—', sort:r => r.beta},
        {label:'Borrow', num:true, cell:r => finite(r.borrow) ? r.borrow.toFixed(2) + '%' : '—', sort:r => r.borrow},
        {label:'Liquidity (1-5)', num:true, cell:r => whole(r.liq), sort:r => r.liq},
        {label:'Next report', cell:r => nextReport(r) ? esc(r.earn.date) + ' <small>' + esc(time(r.earn.session)) + '</small>' : (r.earn && r.earn.date ? '— <small>last ' + esc(r.earn.date) + '</small>' : '—'), sort:r => nextReport(r) ? r.earn.date : ''},
      ], rows, 'rows', 'No tastytrade rows yet; the next data build reads them.') +
      '<h3 class="irr-h">Short own IV history</h3><p class="hint">Our own IV history is one sample a session, so names added recently have little of it. For a name with under 60 sessions, the strategy engines read the tastytrade percentile for the options cheap or rich call (it decides options or shares). Names with a full history keep ours.</p>' +
      table([
        {label:'Ticker', cell:r => link(r.symbol), sort:r => r.symbol},
        {label:'Our sessions', num:true, cell:r => whole(r.ownN), sort:r => r.ownN},
        {label:'Our percentile', num:true, cell:r => whole(r.ownPctile), sort:r => r.ownPctile},
        {label:'tastytrade percentile', num:true, cell:r => whole(r.ivp), sort:r => r.ivp},
        {label:'tastytrade rank', num:true, cell:r => whole(r.ivr), sort:r => r.ivr},
      ], thin, 'thin', 'Every name has at least 60 sessions of our own IV history.') +
      '<h3 class="irr-h">Our IV against tastytrade</h3><p class="hint">Names where our own 30-day IV and the tastytrade IV for the same day are far apart (one is at least 1.75 times the other and 15 or more points away). One side is probably a bad read, often a one-sided or stale option quote; check the chain before trusting either.</p>' +
      table([
        {label:'Ticker', cell:r => link(r.symbol), sort:r => r.symbol},
        {label:'Our IV', num:true, cell:r => pct(r.own), sort:r => r.own},
        {label:'tastytrade IV', num:true, cell:r => pct(r.tasty), sort:r => r.tasty},
        {label:'Times apart', num:true, cell:r => finite(r.ratio) ? r.ratio.toFixed(2) + 'x' : '—', sort:r => r.ratio},
        {label:'Higher', cell:r => esc(r.high === 'own' ? 'ours' : 'tastytrade'), sort:r => r.high},
      ], Array.isArray(ck.ivMismatch) ? ck.ivMismatch : [], 'ivmis', 'Our IV and tastytrade agree for every name read today.') +
      '<h3 class="irr-h">Report dates and times</h3><p class="hint">Where our sources (Yahoo, Nasdaq, the Webull backup) have no upcoming report, or no time of day for it, the Top Picks run and the engines use the tastytrade date and time. Dates more than a day apart are listed to check by hand.</p>' +
      table([
        {label:'Ticker', cell:r => link(r.symbol), sort:r => r.symbol},
        {label:'What', cell:r => esc(r.what), sort:r => r.what},
        {label:'Ours', cell:r => esc(r.ours || '—'), sort:r => r.ours || ''},
        {label:'tastytrade', cell:r => esc(r.tasty || '—'), sort:r => r.tasty || ''},
      ], [].concat(
        (ck.earningsFilled || []).map(e => ({symbol:e.symbol, what:'Date filled', ours:'none', tasty:e.date + ' ' + time(e.session)})),
        (ck.earningsSessions || []).map(e => ({symbol:e.symbol, what:'Time filled', ours:e.date + ' time not set', tasty:e.date + ' ' + time(e.session)})),
        disagree.map(e => ({symbol:e.symbol, what:'Dates disagree', ours:e.main, tasty:e.tasty}))
      ), 'earn', 'Nothing to fill and no disagreements.') +
      '<p class="hint">Broker data from the tastytrade API, read once each build; Owner only, never on a public page. The Webull paper orders and the MCP position check read live tastytrade option quotes when TASTYTRADE_API_KEY is set in Vercel, Yahoo otherwise.</p>';
  }
  function bind() {
    const root = $('broker-vol-root');
    if (!root || state.bound) return;
    state.bound = true;
    root.addEventListener('click', event => {
      const open = event.target.closest('a[data-bvol-open]');
      if (open && typeof openSymbol === 'function' && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); openSymbol(open.dataset.bvolOpen); return; }
      if (event.target.closest('[data-bvol-retry]')) load(true);
    });
  }
  async function load(force = false) {
    bind();
    if (state.pending) return;
    if (state.data && !force) { render(); return; }
    state.pending = true; state.error = null; render();
    try {
      const response = await host.fetch(dataUrl('tastytrade-metrics.json'), {cache:'no-store', credentials:'same-origin'});
      if (response.status === 404) throw Error('not built yet; the next data build creates it');
      if (!response.ok) throw Error('HTTP ' + response.status);
      state.data = await response.json();
    } catch (error) { state.error = error; }
    finally { state.pending = false; render(); }
  }
  return {load, render};
}
