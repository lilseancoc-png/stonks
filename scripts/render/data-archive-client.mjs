// "Data archive" Owner page (Owner · Admin → Data archive, 2026-12-04,
// docs/data-archive.md). What the dated archive in the private store holds
// (lib/data-archive.mjs): one gzipped file per ET day of each kind (flow
// flags, grades, news reads, option chains at the close, Unified Signal
// decisions, the daily backup of the Owner records), how big it is, which
// trading days are missing, and how to copy it all to the Mac and a drive.
// Reads data-archive-status.json, written by every Daily build. Display only.
// Serialized into app.js with toString(): ES5 only, self-contained.

export function dataArchiveSection() {
  return `<section class="card" id="data-archive-section">
    <header class="card-header"><h2 class="card-title">Data archive</h2></header>
    <p class="hint">Owner only. A dated copy of the data the site collects, one file per day of each kind, kept in the private store and copied to your Mac each week. Nothing here changes a pick, a grade or a trade.</p>
    <div id="data-archive-root" aria-live="polite"></div>
  </section>`;
}

export function dataArchiveClient(window, document, ctx) {
  var status = null, error = '', loading = false, generation = 0;
  // MARKET_HOLIDAYS is a { date: name } map; a list of dates also works.
  var HOL = {}, hs = ctx.holidays || {};
  if (Object.prototype.toString.call(hs) === '[object Array]') { for (var hi = 0; hi < hs.length; hi++) HOL[hs[hi]] = 1; }
  else { for (var hk in hs) if (Object.prototype.hasOwnProperty.call(hs, hk)) HOL[hk] = 1; }
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function bytes(n){ n = Number(n) || 0; return n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B'; }
  function int(n){ return Number(n || 0).toLocaleString('en-US'); }
  function day(d){ if (!d) return '—'; try { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); } catch (e) { return d; } }
  // Short day for tables: "Nov 20", with the year only when it is not this year.
  function sday(d){ if (!d) return '—'; try { var y = d.slice(0, 4) !== etToday().slice(0, 4); return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', y ? { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch (e) { return d; } }
  function when(iso){ var ms = Date.parse(iso || ''); if (!isFinite(ms)) return '—'; try { return new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET'; } catch (e) { return iso; } }
  function etToday(){ try { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); } catch (e) { return new Date().toISOString().slice(0, 10); } }
  function addDays(d, n){ var t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function isTrading(d){ var w = new Date(d + 'T12:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && !HOL[d]; }
  // The last n trading days up to today (ET), oldest first.
  function lastTradingDays(n){ var out = [], d = etToday(); while (out.length < n) { if (isTrading(d)) out.unshift(d); d = addDays(d, -1); } return out; }
  function strip(row, days){
    var have = {}; (row.recent || []).forEach(function(d){ have[d] = 1; });
    var first = row.first || '9999';
    return '<span class="da-strip" role="img" aria-label="' + esc(row.label) + ': last ' + days.length + ' trading days">' + days.map(function(d){
      var cls = have[d] ? 'da-on' : d < first ? 'da-before' : d === etToday() ? 'da-today' : 'da-off';
      var tip = day(d) + (have[d] ? ': saved' : d < first ? ': before this kind started' : d === etToday() ? ': later today' : ': missing');
      return '<i class="' + cls + '" title="' + esc(tip) + '"></i>';
    }).join('') + '</span>';
  }
  function tile(k, v, sub){ return '<div class="rc-tile"><div class="rc-k">' + esc(k) + '</div><div class="rc-v">' + v + '</div>' + (sub ? '<div class="rc-s">' + sub + '</div>' : '') + '</div>'; }
  var CADENCE = { trading: 'Every trading day', daily: 'Every build day' };
  var WHEN = { flow: 'Each hourly flow scan', grades: 'Every Daily build', news: 'Every Daily build', chains: 'The 16:10 ET build', 'unified-signal': '11:00 and 15:30 ET builds', backups: 'Every Daily build; 30 days + month ends kept' };
  function render(){
    var root = document.getElementById('data-archive-root'); if (!root) return;
    if (!ctx.owner()) { root.innerHTML = ''; return; }
    if (loading && !status) { root.innerHTML = '<p class="os-muted">Loading the archive status…</p>'; return; }
    if (error && !status) { root.innerHTML = '<p class="os-warn">' + esc(error) + '</p><p><button type="button" class="book-more" data-da-refresh>Try again</button></p>'; bind(root); return; }
    if (!status) { root.innerHTML = ''; return; }
    var kinds = status.kinds || [], t = status.totals || {}, run = status.lastRun || null;
    var days = lastTradingDays(30);
    var stored = kinds.reduce(function(a, k){ return a + (k.days || 0); }, 0);
    var firsts = kinds.map(function(k){ return k.first; }).filter(Boolean).sort();
    var failed = run ? (run.results || []).filter(function(r){ return r.state === 'failed'; }) : [];
    var tiles = [
      tile('Stored in the archive', esc(bytes(t.bytes)), int(t.objects) + ' daily files'),
      tile('Days kept', int(stored), firsts.length ? 'since ' + esc(day(firsts[0])) : 'starts with the next build'),
      tile('Missing trading days', int(t.missing), t.missing ? 'see the table below' : 'none since each kind started'),
      tile('Last archive run', esc(when(run && run.atIso)), run ? (failed.length ? '<span class="neg">' + failed.length + ' step' + (failed.length === 1 ? '' : 's') + ' failed</span>' : 'every step ran') : 'no run yet')
    ];
    var rows = kinds.map(function(k){
      var miss = k.missing ? '<span class="neg" title="' + esc((k.missingDates || []).map(day).join(', ')) + '">' + int(k.missing) + '</span>' : '0';
      return '<tr><td><b>' + esc(k.label || k.kind) + '</b><div class="os-muted">' + esc(WHEN[k.kind] || CADENCE[k.cadence] || '') + '</div></td>' +
        '<td class="num">' + int(k.days) + '</td><td class="da-nw">' + esc(sday(k.first)) + ' – ' + esc(sday(k.last)) + '</td><td class="num da-nw da-size">' + esc(bytes(k.bytes)) + '</td><td class="num">' + miss + '</td><td class="da-strip-col">' + strip(k, days) + '</td></tr>';
    }).join('');
    var runRows = run ? (run.results || []).map(function(r){
      return '<tr><td>' + esc(r.kind) + '</td><td>' + esc(r.date ? day(r.date) : '—') + '</td><td>' + (r.state === 'failed' ? '<span class="neg">failed</span>' : esc(r.state)) + '</td><td class="num">' + (r.count == null ? '—' : int(r.count)) + '</td><td class="num">' + (r.bytes == null ? '—' : esc(bytes(r.bytes))) + '</td></tr>';
    }).join('') : '';
    root.innerHTML = '<div class="rc-tiles">' + tiles.join('') + '</div>' +
      '<h3 class="ot-h">What is kept, day by day</h3>' +
      '<p class="os-muted da-strip-col">Each bar is one trading day of the last 30: filled = saved, red = missing, faint = before that kind started. Hover a missing count for the dates.</p>' +
      '<div class="acc-tscroll"><table class="acc-qtable da-table" data-nosort><thead><tr><th scope="col">Kind</th><th scope="col" class="num">Days</th><th scope="col">From – to</th><th scope="col" class="num da-size">Size</th><th scope="col" class="num">Missing</th><th scope="col" class="da-strip-col">Last 30 trading days</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<h3 class="ot-h">Copy it to your Mac and a drive</h3>' +
      '<ol class="da-steps"><li>Once: put the read-only key in <code>~/.mingstreet/r2-read.env</code> (four lines: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET).</li>' +
      '<li>Weekly, from the repo folder: <code>node --env-file=$HOME/.mingstreet/r2-read.env scripts/archive-export.mjs</code>. New files only; each is checked; open <code>~/Mingstreet-archive/index.html</code>.</li>' +
      '<li>Now and then, with the drive plugged in: <code>node scripts/archive-to-drive.mjs --to="/Volumes/YOUR DRIVE/Mingstreet-archive"</code>. Every copy is read back and checked. The Mac keeps 90 days; older files leave the Mac only after the drive has them.</li></ol>' +
      (run ? '<details class="da-run"><summary>Last run, step by step (' + esc(when(run.atIso)) + ')</summary><div class="acc-tscroll"><table class="acc-qtable" data-nosort><thead><tr><th scope="col">Kind</th><th scope="col">Day</th><th scope="col">Result</th><th scope="col" class="num">Rows</th><th scope="col" class="num">Size</th></tr></thead><tbody>' + runRows + '</tbody></table></div></details>' : '') +
      '<p class="os-muted">' + esc(status.note || '') + ' Status written ' + esc(when(status.updatedAtIso)) + '.</p>' +
      '<p class="os-toolbar"><button type="button" class="book-more" data-da-refresh' + (loading ? ' disabled' : '') + '>' + (loading ? 'Refreshing…' : 'Refresh') + '</button></p>';
    bind(root);
  }
  function bind(root){ var rf = root.querySelector('[data-da-refresh]'); if (rf) rf.addEventListener('click', function(){ load(true); }); }
  function load(force){
    if (!ctx.owner() || loading) return;
    if (!force && status && Date.now() - (load.at || 0) < 5 * 60 * 1000) { render(); return; }
    var gen = generation;
    loading = true; error = ''; render();
    ctx.fetchData('data-archive-status.json').then(function(j){
      if (gen !== generation) return;
      if (!j || !Array.isArray(j.kinds)) throw new Error('The archive status is not written yet. Every Daily build writes it.');
      status = j;
    }).catch(function(e){ if (gen === generation) error = e && e.status === 401 ? 'Sign in again to see the archive.' : e && e.status === 404 ? 'The archive status is not written yet. Every Daily build writes it.' : 'The archive status could not be loaded (' + ((e && e.message) || 'no answer') + ').'; })
      .then(function(){ if (gen !== generation) return; loading = false; load.at = Date.now(); render(); });
  }
  function reset(){ generation++; status = null; error = ''; loading = false; load.at = 0; var root = document.getElementById('data-archive-root'); if (root) root.innerHTML = ''; }
  return { load: function(){ load(false); }, reset: reset };
}

export const dataArchiveCss = `
#data-archive-section { max-width: 1080px; }
.da-table td { vertical-align: top; }
.da-table td .os-muted { font-size: 12px; margin-top: 2px; }
.da-strip { display: inline-flex; gap: 2px; align-items: center; }
.da-strip i { display: inline-block; width: 7px; height: 14px; border-radius: 2px; background: var(--border); }
.da-strip i.da-on { background: var(--accent, #3b82f6); }
.da-strip i.da-off { background: var(--neg, #d8453f); }
.da-strip i.da-before { opacity: 0.35; }
.da-strip i.da-today { background: transparent; box-shadow: inset 0 0 0 1px var(--border); }
.da-steps { margin: 6px 0 10px 18px; padding: 0; font-size: 13px; line-height: 1.55; }
.da-steps li { margin: 4px 0; }
.da-steps code { font-size: 12px; overflow-wrap: anywhere; }
.da-run { margin: 8px 0; font-size: 13px; }
.da-run summary { cursor: pointer; font-weight: 600; }
.da-nw { white-space: nowrap; }
@media (max-width: 560px) { .da-strip-col, .da-size { display: none; } #data-archive-section .rc-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } #data-archive-section .rc-v { font-size: 16px; } .da-table td .os-muted { display: none; } }
`;
