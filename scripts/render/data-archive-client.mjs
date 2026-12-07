// "Data archive" Owner page (Owner · Admin → Data archive, 2026-12-04,
// docs/data-archive.md). What the dated archive in the private store holds
// (lib/data-archive.mjs): one gzipped file per ET day of each kind (flow
// flags, grades, news reads, option chains at the close, Unified Signal
// decisions, the daily backup of the Owner records, and since 2026-12-05
// every page's data, every stock's data and each build's decisions), how big
// it is, which trading days are missing, which days now live only on the Mac,
// and how to copy it all to the Mac and a drive. Reads
// data-archive-status.json, written by every Daily build. The one write is
// the Mac copy's receipt (POST /api/auth/data-archive), which lets the next
// build clear the days the Mac holds once they are a week old.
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
    var have = {}, mac = {}; (row.recent || []).forEach(function(d){ have[d] = 1; }); (row.recentOnMac || []).forEach(function(d){ mac[d] = 1; });
    var first = row.first || '9999';
    return '<span class="da-strip" role="img" aria-label="' + esc(row.label) + ': last ' + days.length + ' trading days">' + days.map(function(d){
      var cls = mac[d] ? 'da-mac' : have[d] ? 'da-on' : d < first ? 'da-before' : d === etToday() ? 'da-today' : 'da-off';
      var tip = day(d) + (mac[d] ? ': on your Mac (cleared here)' : have[d] ? ': saved' : d < first ? ': before this kind started' : d === etToday() ? ': later today' : ': missing');
      return '<i class="' + cls + '" title="' + esc(tip) + '"></i>';
    }).join('') + '</span>';
  }
  function tile(k, v, sub){ return '<div class="rc-tile"><div class="rc-k">' + esc(k) + '</div><div class="rc-v">' + v + '</div>' + (sub ? '<div class="rc-s">' + sub + '</div>' : '') + '</div>'; }
  var CADENCE = { trading: 'Every trading day', daily: 'Every build day' };
  var WHEN = { flow: 'Each hourly flow scan', grades: 'Every Daily build', news: 'Every Daily build', chains: 'The 16:10 ET build', 'chains-intraday': 'Every Daily build during the session (10:00, 11:00, 13:30, 15:30 ET), one copy per build', 'unified-signal': '11:00 and 15:30 ET builds', backups: 'Every Daily build; kept until your Mac has it, month ends always', site: 'Every Daily build; the day\'s last copy of each file, changed files only', stocks: 'Every Daily build; each stock\'s file without the option chain', runs: 'Every Daily build; picks, engines, briefs and desks at each build' };
  var receipt = null, receiptMsg = '', receiptBusy = false;
  function clearHtml(c){
    if (!c) return '<p class="os-muted">No receipt yet. The weekly Mac copy sends it to the site by itself; if it could not, paste the receipt it printed below. Until a receipt arrives nothing is ever cleared from the store.</p>';
    var r = c.receipt || {};
    var parts = [int(c.cleared) + ' day files cleared (' + esc(bytes(c.clearedBytes)) + ')', c.startsOn ? int(c.waiting) + ' waiting: nothing is cleared before ' + esc(sday(c.startsOn)) : int(c.waiting) + ' waiting to be a week old'];
    if (c.monthEnds) parts.push(int(c.monthEnds) + ' month-end backups kept');
    if (c.changed) parts.push('<span class="neg">' + int(c.changed) + ' changed since the Mac copy (kept; the next copy picks them up)</span>');
    if (c.failed) parts.push('<span class="neg">' + int(c.failed) + ' could not be checked</span>');
    return '<p>Last check ' + esc(when(c.checkedAtIso)) + ', against the Mac copy of ' + esc(when(r.atIso)) + ' (' + int(r.files) + ' files, ' + esc(sday(r.first)) + ' – ' + esc(sday(r.last)) + '): ' + parts.join('; ') + '.</p>';
  }
  function receiptHtml(){
    var rs = receipt ? '<p class="os-muted">Saved receipt: Mac copy of ' + esc(when(receipt.atIso)) + ', ' + int(receipt.files) + ' files, ' + esc(sday(receipt.first)) + ' – ' + esc(sday(receipt.last)) + (receipt.receivedAtIso ? (receipt.by === 'Mac copy' ? ', sent by the Mac ' : ', pasted ') + esc(when(receipt.receivedAtIso)) : '') + '. The next Daily build uses it.</p>' : '';
    return rs + '<label class="da-rlabel" for="da-receipt">Paste a receipt by hand (only when the Mac copy says it could not send it)</label>' +
      '<textarea id="da-receipt" class="da-receipt" rows="5" spellcheck="false" placeholder="MINGSTREET ARCHIVE RECEIPT v1 …"></textarea>' +
      '<p class="os-toolbar"><button type="button" class="book-more" data-da-receipt' + (receiptBusy ? ' disabled' : '') + '>' + (receiptBusy ? 'Saving…' : 'Save receipt') + '</button></p>' +
      (receiptMsg ? '<p class="' + (receiptMsg.charAt(0) === '!' ? 'os-warn' : 'os-muted') + '">' + esc(receiptMsg.replace(/^!/, '')) + '</p>' : '');
  }
  function sendReceipt(text){
    if (receiptBusy) return;
    text = String(text || '').trim();
    if (!text) { receiptMsg = '!Paste the receipt first. The Mac copy prints it at the end and puts it on the clipboard.'; render(); return; }
    receiptBusy = true; receiptMsg = ''; render();
    fetch('/api/auth/data-archive', { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receipt: text }) }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (!r.ok) throw new Error(j && j.error ? j.error : 'HTTP ' + r.status);
        receipt = j.receipt || null;
        receiptMsg = 'Saved. ' + int(receipt && receipt.files) + ' files from the Mac copy. The next Daily build clears the ones that are a week old and match exactly.';
      });
    }).catch(function(e){ receiptMsg = '!The receipt was not saved: ' + ((e && e.message) || 'no answer') + '.'; })
      .then(function(){ receiptBusy = false; render(); });
  }
  function loadReceipt(gen){
    fetch('/api/auth/data-archive', { method: 'GET', cache: 'no-store', credentials: 'same-origin' }).then(function(r){ return r.ok ? r.json() : null; })
      .then(function(j){ if (gen === generation && j) { receipt = j.receipt || null; render(); } }).catch(function(){});
  }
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
    var bud = status.budget || null;
    var tiles = [
      tile('Stored in the archive', esc(bytes(t.bytes)), int(t.objects) + ' daily files' + (bud ? ' · ' + (bud.over ? '<span class="neg">' : '') + esc(bud.usedPct) + '% of the ' + esc(bytes(bud.bytes)) + ' budget' + (bud.over ? '</span>' : '') : '')),
      tile('On your Mac only', int(t.onMacOnly), t.onMacOnly ? esc(bytes(t.onMacBytes)) + ' cleared here after the Mac copy' : 'nothing cleared yet'),
      tile('Days kept', int(stored), firsts.length ? 'since ' + esc(day(firsts[0])) : 'starts with the next build'),
      tile('Missing trading days', int(t.missing), t.missing ? 'see the table below' : 'none since each kind started'),
      tile('Last archive run', esc(when(run && run.atIso)), run ? (failed.length ? '<span class="neg">' + failed.length + ' step' + (failed.length === 1 ? '' : 's') + ' failed</span>' : 'every step ran') : 'no run yet')
    ];
    var rows = kinds.map(function(k){
      var miss = k.missing ? '<span class="neg" title="' + esc((k.missingDates || []).map(day).join(', ')) + '">' + int(k.missing) + '</span>' : '0';
      return '<tr><td><b>' + esc(k.label || k.kind) + '</b><div class="os-muted">' + esc(WHEN[k.kind] || CADENCE[k.cadence] || '') + '</div></td>' +
        '<td class="num">' + int(k.days) + (k.onMacOnly ? '<div class="os-muted" title="Days cleared here after the Mac copy">' + int(k.onMacOnly) + ' on Mac</div>' : '') + '</td><td class="da-nw">' + esc(sday(k.first)) + ' – ' + esc(sday(k.last)) + '</td><td class="num da-nw da-size">' + esc(bytes(k.bytes)) + '</td><td class="num">' + miss + '</td><td class="da-strip-col">' + strip(k, days) + '</td></tr>';
    }).join('');
    var runRows = run ? (run.results || []).map(function(r){
      return '<tr><td>' + esc(r.kind) + '</td><td>' + esc(r.date ? day(r.date) : '—') + '</td><td>' + (r.state === 'failed' ? '<span class="neg">failed</span>' : esc(r.state)) + '</td><td class="num">' + (r.count == null ? '—' : int(r.count)) + '</td><td class="num">' + (r.bytes == null ? '—' : esc(bytes(r.bytes))) + '</td></tr>';
    }).join('') : '';
    root.innerHTML = '<div class="rc-tiles">' + tiles.join('') + '</div>' +
      '<h3 class="ot-h">What is kept, day by day</h3>' +
      '<p class="os-muted da-strip-col">Each bar is one trading day of the last 30: blue = in the store, green = on your Mac and cleared here, red = missing, faint = before that kind started. Hover a missing count for the dates.</p>' +
      '<div class="acc-tscroll"><table class="acc-qtable da-table" data-nosort><thead><tr><th scope="col">Kind</th><th scope="col" class="num">Days</th><th scope="col">From – to</th><th scope="col" class="num da-size">Size</th><th scope="col" class="num">Missing</th><th scope="col" class="da-strip-col">Last 30 trading days</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<h3 class="ot-h">Copy it to your Mac and a drive</h3>' +
      '<ol class="da-steps"><li>Once: put the read-only key in <code>~/.mingstreet/r2-read.env</code> (four lines: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET).</li>' +
      '<li>Weekly, from the repo folder: <code>node --env-file=$HOME/.mingstreet/r2-read.env scripts/archive-export.mjs</code>. New files only; each is checked; open <code>~/Mingstreet-archive/index.html</code>. At the end it sends its receipt to the site by itself (it prints it instead, and copies it to the clipboard, when it cannot).</li>' +
      '<li>With the receipt in, the next Daily build clears from the store only the day files that match the Mac copy exactly and are a week old (flow 10 days; month-end backups stay). Without a receipt nothing is cleared.</li>' +
      '<li>To see one whole day as it was, every file in full: <code>node scripts/archive-open.mjs --date=2026-12-05</code> (writes <code>~/Mingstreet-archive/open/&lt;date&gt;/</code>).</li>' +
      '<li>Now and then, with the drive plugged in: <code>node scripts/archive-to-drive.mjs --to="/Volumes/YOUR DRIVE/Mingstreet-archive"</code>. Every copy is read back and checked. The Mac keeps 90 days; older files leave the Mac only after the drive has them.</li></ol>' +
      '<h3 class="ot-h">Clearing the store after the Mac copy</h3>' + clearHtml(status.clear) + receiptHtml() +
      (run ? '<details class="da-run"><summary>Last run, step by step (' + esc(when(run.atIso)) + ')</summary><div class="acc-tscroll"><table class="acc-qtable" data-nosort><thead><tr><th scope="col">Kind</th><th scope="col">Day</th><th scope="col">Result</th><th scope="col" class="num">Rows</th><th scope="col" class="num">Size</th></tr></thead><tbody>' + runRows + '</tbody></table></div></details>' : '') +
      '<p class="os-muted">' + esc(status.note || '') + ' Status written ' + esc(when(status.updatedAtIso)) + '.</p>' +
      '<p class="os-toolbar"><button type="button" class="book-more" data-da-refresh' + (loading ? ' disabled' : '') + '>' + (loading ? 'Refreshing…' : 'Refresh') + '</button></p>';
    bind(root);
  }
  function bind(root){
    var rf = root.querySelector('[data-da-refresh]'); if (rf) rf.addEventListener('click', function(){ load(true); });
    var sb = root.querySelector('[data-da-receipt]'), ta = root.querySelector('#da-receipt');
    if (sb && ta) sb.addEventListener('click', function(){ sendReceipt(ta.value); });
  }
  function load(force){
    if (!ctx.owner() || loading) return;
    if (!force && status && Date.now() - (load.at || 0) < 5 * 60 * 1000) { render(); return; }
    var gen = generation;
    loading = true; error = ''; render();
    loadReceipt(gen);
    ctx.fetchData('data-archive-status.json').then(function(j){
      if (gen !== generation) return;
      if (!j || !Array.isArray(j.kinds)) throw new Error('The archive status is not written yet. Every Daily build writes it.');
      status = j;
    }).catch(function(e){ if (gen === generation) error = e && e.status === 401 ? 'Sign in again to see the archive.' : e && e.status === 404 ? 'The archive status is not written yet. Every Daily build writes it.' : 'The archive status could not be loaded (' + ((e && e.message) || 'no answer') + ').'; })
      .then(function(){ if (gen !== generation) return; loading = false; load.at = Date.now(); render(); });
  }
  function reset(){ generation++; status = null; error = ''; loading = false; load.at = 0; receipt = null; receiptMsg = ''; receiptBusy = false; var root = document.getElementById('data-archive-root'); if (root) root.innerHTML = ''; }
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
.da-strip i.da-mac { background: var(--pos, #16a34a); }
.da-rlabel { display: block; font-size: 13px; font-weight: 600; margin: 8px 0 4px; }
.da-receipt { width: 100%; box-sizing: border-box; font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--card, transparent); color: inherit; resize: vertical; }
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
