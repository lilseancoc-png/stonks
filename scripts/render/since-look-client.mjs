// Home "Since you last looked" (rules in lib/since-look.mjs). Owner only: the
// box sits in the Owner's "Your desk" section and reads the Owner brief and the
// Owner controls that Home already loaded, so it adds no request. The time of
// the last look stays on this device (localStorage).
import { sinceLookFactory } from '../../lib/since-look.mjs';

export function renderSinceLookJs() {
  return `
  var SINCE_LOOK = (${sinceLookFactory.toString()})();
  var SINCE_KEY = 'stonks-home-last-look', sinceVisit = null;
  function sinceSave(){ try { localStorage.setItem(SINCE_KEY, JSON.stringify(sinceVisit)); } catch (_) {} }
  // Counts this as a look: called when the desk has loaded, then each minute
  // that Home is on screen.
  function sinceLook(){
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(SINCE_KEY) || 'null'); } catch (_) {}
    var next = SINCE_LOOK.visit(saved, Date.now());
    // Storage blocked: every read is a first look, so keep the first one's start.
    if (!sinceVisit || !next.first) sinceVisit = next; else sinceVisit.last = next.last;
    var brief = homeDeskState.brief, recent = brief && brief.desk && brief.desk.recent;
    if (recent && Array.isArray(recent.rows)) sinceVisit.cur = SINCE_LOOK.ids(recent); else if (saved && saved.cur) sinceVisit.cur = saved.cur;
    sinceSave();
  }
  function sinceAgo(ms){
    var h = Math.round(ms / 3600000);
    return h < 1 ? 'under an hour ago' : h === 1 ? '1 hour ago' : h < 48 ? h + ' hours ago' : Math.round(h / 24) + ' days ago';
  }
  function sinceBy(r){ return r.by === 'Top Picks' ? 'Top Picks' : engName(r.by); }
  function sinceSym(s){ return '<a class="wla-sym" href="' + STOCK_PAGE.href(s) + '">' + escapeHtml(s) + '</a>'; }
  function sinceGroup(list, one, many, go, engine, cell){
    if (!list.length) return '';
    var MAX = 5;
    return '<li class="since-row"><button type="button" class="since-n" data-go="' + go + '"' + (engine ? ' data-go-engine="' + engine + '"' : '') + '><b>' + list.length + '</b> ' + (list.length === 1 ? one : many) + '</button>' +
      '<span class="since-items">' + list.slice(0, MAX).map(function(r){ return '<span>' + cell(r) + '</span>'; }).join('') +
      (list.length > MAX ? '<span class="muted">+' + (list.length - MAX) + ' more</span>' : '') + '</span></li>';
  }
  function renderSinceLook(){
    var box = document.getElementById('landing-desk-since');
    if (!box) return;
    var brief = homeDeskState.brief, recent = brief && brief.desk && brief.desk.recent;
    // No list yet (the first full build writes it) or the switch is off.
    if (!HAS_OWNER_ACCESS || !sinceVisit || !recent || !Array.isArray(recent.rows)){ box.hidden = true; box.innerHTML = ''; box.__html = ''; return; }
    var base = Math.max(sinceVisit.base, Date.parse(recent.from) || 0);
    var got = SINCE_LOOK.pick(recent, OC.data && OC.data.log, base, sinceVisit.seen);
    var when = formatDisplayInstant(new Date(base), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    var trade = function(r){ return sinceSym(r.s) + ' ' + escapeHtml(r.side) + (r.pct == null ? '' : ' <b class="' + (r.pct >= 0 ? 'sig-pos' : 'sig-neg') + '">' + escapeHtml(accPct(r.pct)) + '</b>') + ' <small>' + escapeHtml(sinceBy(r)) + '</small>'; };
    var rows = sinceGroup(got.closed, 'trade closed', 'trades closed', 'track', '', trade) +
      sinceGroup(got.opened, 'trade opened', 'trades opened', 'open-picks', '', trade) +
      sinceGroup(got.news, 'news flag', 'news flags', 'open-picks', '', function(r){ return sinceSym(r.s) + ' ' + escapeHtml({ flag: 'flagged', tighten: 'stop tightened', close: 'marked to close' }[r.step] || 'flagged') + ' <small>' + escapeHtml(sinceBy(r)) + '</small>'; }) +
      sinceGroup(got.grade, 'grade moved', 'grades moved', 'tickers', '', function(r){ return sinceSym(r.s) + ' ' + escapeHtml(num1(r.from) + ' to ' + num1(r.to)) + (r.held ? ' <small>held</small>' : ''); }) +
      sinceGroup(got.control, 'control changed', 'controls changed', 'engines', 'controls', function(l){ return escapeHtml(String(l.text || l.act || 'change').slice(0, 90)); });
    var html = '<div class="wla-head"><h3>' + (sinceVisit.first ? 'The last 24 hours' : 'Since you last looked') + '</h3>' +
      '<span class="wla-sync">' + escapeHtml(when + ' · ' + sinceAgo(Date.now() - base)) + '</span></div>' +
      (rows ? '<ul class="since-list">' + rows + '</ul><button type="button" class="since-done" data-since-done>Mark as seen</button>'
        : '<p class="hint">Nothing new: no trade opened or closed, no news flag, no control change and no big grade move.</p>');
    // Home redraws each minute; leave the box alone (and any focus in it) when
    // nothing changed.
    if (box.__html !== html){ box.innerHTML = html; box.__html = html; }
    box.hidden = false;
  }
  function num1(v){ return v == null ? 'new' : (v > 0 ? '+' : '') + Number(v).toFixed(1); }
  document.addEventListener('click', function(ev){
    if (!sinceVisit || !(ev.target && ev.target.closest && ev.target.closest('[data-since-done]'))) return;
    sinceVisit = { base: Date.now(), last: Date.now(), first: false, seen: sinceVisit.cur, cur: sinceVisit.cur };
    sinceSave();
    renderSinceLook();
  });
`;
}

export function renderSinceLookCss() {
  return `
/* Home: since you last looked (scripts/render/since-look-client.mjs). */
.since-box { margin: 0 0 12px; padding: 14px 16px; border: 1px solid var(--accent-line); border-radius: 10px; background: var(--surface); }
.since-box[hidden] { display: none; }
.since-box .hint { margin: 6px 0 0; }
.since-list { display: grid; margin: 8px 0 0; padding: 0; list-style: none; }
.since-row { display: grid; grid-template-columns: 148px minmax(0, 1fr); gap: 2px 14px; align-items: baseline; padding: 7px 0; border-top: 1px solid var(--border); }
.since-n { min-height: 28px; padding: 0; border: 0; background: none; color: var(--text-strong); font: 500 13px/1.4 var(--font-sans); text-align: left; cursor: pointer; }
.since-n:hover { color: var(--accent); text-decoration: underline; }
.since-n:focus-visible, .since-done:focus-visible { outline: none; box-shadow: var(--focus-ring); border-radius: 4px; }
.since-items { display: flex; flex-wrap: wrap; gap: 4px 18px; font: 400 13px/1.5 var(--font-sans); color: var(--text); }
.since-items small { color: var(--muted); font-size: 12px; }
.since-items .wla-sym { display: inline-block; min-height: 24px; line-height: 24px; font-size: 13px; }
.since-items .wla-sym:hover { text-decoration: underline; }
.since-done { min-height: 32px; margin: 8px 0 0; padding: 5px 12px; border: 1px solid var(--border-strong); border-radius: 6px; background: transparent; color: var(--text); font: 600 12px/1.3 var(--font-sans); cursor: pointer; }
.since-done:hover { border-color: var(--accent-line); color: var(--accent); }
@media (max-width: 640px) { .since-row { grid-template-columns: minmax(0, 1fr); } .since-done { min-height: 40px; } }
`;
}
