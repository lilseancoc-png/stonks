// Mission Control (Owner only, 2026-12-22): live windows of several pages on
// one screen, like Mission Control on a Mac. Every window is the site itself in
// a same-origin frame (?embed=1, the way split view already works), drawn at a
// normal page width and scaled down so all of them fit. Tap one to jump into
// it, or leave them all up and watch. Spaces along the top are saved sets of
// windows, kept in this browser only.
//
// What it costs the site: no AI and no new endpoint. The windows share the main
// window's one start-up read instead of making one each, load two at a time,
// refresh live prices once a minute instead of twice, stop refreshing when they
// are out of sight, and are closed five minutes after the page is left. The
// main window's 15-minute sign-in check covers them, and its answer also says
// when the site has new data, which is when the windows reload.
// Spec: docs/mission-control.md. Test: node scripts/mission-control-browser.mjs
export const MISSION_PAGE_ID = 'mission-control';

// The spaces a new visitor of the page starts with. Page ids from site-map.mjs.
export const MISSION_SPACES = Object.freeze([
  { id: 'desk', name: 'Desk', pages: ['open-picks', 'engines', 'picks', 'market', 'heatmap', 'news'] },
  { id: 'morning', name: 'Morning', pages: ['owner-market-brief', 'overnight', 'calendar', 'whats-changed', 'earnings-week', 'fear-greed'] },
  { id: 'research', name: 'Research', pages: ['unified-signal-engine', 'valuation-lab', 'quant-labs', 'earnings-forecast', 'narratives', 'prediction-markets'] },
]);

// Top level: what a copy of the site does when it runs inside a window, and the
// start-up read the main window shares with its windows.
export function renderMissionHelpers() {
  return `
  // The frame's name says it is a Mission Control window; it survives a link
  // that reloads the frame, which ?embed=1 does not.
  var IN_MISSION = IS_EMBED && String(window.name || '').slice(0, 3) === 'mc-';
  // view = one of several small windows, open = filling the screen,
  // sleep = out of sight (every live refresh on the site stops for a hidden page).
  var paneMode = 'view';
  // Small windows refresh live prices every second 30-second turn.
  function paneSkipsTurn(){ return IN_MISSION && paneMode === 'view' && Math.floor(Date.now() / 30000) % 2 === 1; }
  if (IN_MISSION) (function(){
    function real(key){
      var d = Object.getOwnPropertyDescriptor(Document.prototype, key);
      return d && d.get ? d.get.call(document) : undefined;
    }
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: function(){ return paneMode === 'sleep' || !!real('hidden'); } });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: function(){ return paneMode === 'sleep' ? 'hidden' : real('visibilityState'); } });
    } catch (_) {}
    document.documentElement.classList.add('mc-view');
    function dialogOpen(){
      return Array.prototype.some.call(document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]'), function(d){ return !d.hidden && d.getClientRects().length > 0; });
    }
    window.addEventListener('message', function(ev){
      if (ev.source !== window.parent || ev.origin !== window.location.origin || !ev.data) return;
      var mode = ev.data.stonksPane;
      if (mode !== 'view' && mode !== 'open' && mode !== 'sleep') return;
      var was = document.hidden;
      paneMode = mode;
      document.documentElement.classList.toggle('mc-view', mode !== 'open');
      if (was !== document.hidden) document.dispatchEvent(new Event('visibilitychange'));
    });
    // Keys pressed inside an open window reach only that window: pass on the
    // two that belong to Mission Control. Esc closes the page's own pop-ups first.
    window.addEventListener('keydown', function(ev){
      var toggle = ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'KeyM';
      if (!toggle){
        if (ev.key !== 'Escape' || ev.isComposing) return;
        var t = ev.target, tag = t && t.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
        if (document.body.classList.contains('cmd-palette-open') || dialogOpen()) return;
      } else ev.preventDefault();
      try { window.parent.postMessage({ stonksPaneKey: toggle ? 'toggle' : 'back' }, window.location.origin); } catch (_) {}
    }, true);
  })();
  // One start-up read (sign-in, owner controls, the two start files) for all the
  // windows. It is handed over as text, so each window parses its own copy, and
  // only for a minute, the same limit takeBoot uses.
  var MC_START = null, MC_STAMP = '', mcOnNewData = null;
  function mcIsOwnerAnswer(me){ return !!(me && me.enabled && me.authed === true && me.trackRecord === true && me.topPicks === true); }
  // The start file says when the site was last built: a new time means the
  // windows are showing the build before.
  function mcNoteBuild(me){
    var file = me.boot && me.boot.data ? me.boot.data['manifest.json'] : null, meta = file && file._meta;
    var stamp = meta ? String(meta.renderedAtIso || meta.dataBuiltAtIso || '') : '', old = MC_STAMP;
    if (!stamp || stamp === old) return;
    MC_STAMP = stamp;
    if (old && mcOnNewData) mcOnNewData();
  }
  function mcKeepStart(me){
    if (IS_EMBED || !mcIsOwnerAnswer(me) || !me.boot) return;
    MC_START = { at: Date.now(), p: Promise.resolve(JSON.stringify(me)) };
    mcNoteBuild(me);
  }
  // The 15-minute sign-in check asks for the start files too while Mission
  // Control is up, at most every ten minutes.
  function mcCheckHeaders(){
    return document.body.classList.contains('mc-on') && (!MC_START || Date.now() - MC_START.at > 600000) ? { 'X-Mingstreet-Boot': 'page' } : {};
  }
  if (!IS_EMBED) window.STONKS_PANE_START = function(){
    if (!HAS_OWNER_ACCESS) return null;
    if (!MC_START || Date.now() - MC_START.at > 60000){
      MC_START = { at: Date.now(), p: askSession({ 'X-Mingstreet-Boot': 'page' }).then(function(me){
        if (!mcIsOwnerAnswer(me)) return null;
        mcNoteBuild(me);
        return JSON.stringify(me);
      }).catch(function(){ MC_START = null; return null; }) };
    }
    return MC_START.p;
  };
  // A window's own start: the shared read, or its own when there is none.
  function paneSharedStart(){
    if (!IN_MISSION) return null;
    try {
      var ask = window.parent.STONKS_PANE_START, p = typeof ask === 'function' ? ask() : null;
      return p ? Promise.resolve(p).then(function(text){ return text ? JSON.parse(text) : null; }) : null;
    } catch (_) { return null; }
  }
`;
}

// Bound inside bindPageTabs, after the split view bindings: shares valid,
// resolveTab, selectTab, the wf* site-map helpers and the split view state.
export function renderMissionBindings() {
  return `
    var MC_ID = '${MISSION_PAGE_ID}', MC_KEY = 'stonks-mission-control-v1', MC_MAX = 9;
    var MC_DEFAULTS = ${JSON.stringify(MISSION_SPACES)};
    // How much of its real size a window's text keeps, by the text-size choice.
    var MC_SCALE = { s: 0.42, m: 0.6, l: 0.85 };
    var mcToggle = document.getElementById('mission-toggle');
    var mcHost = null, mcStage = null, mcSpaces = null, mcCur = 'desk', mcSize = 'm', mcSeq = 1;
    var mcTiles = {}, mcOpenId = '', mcEditing = false, mcFrom = 'home', mcRecent = [], mcSweep = null, mcUndo = null, mcUndoTimer = null;
    function mcIsOn(){ return document.body.classList.contains('mc-on'); }
    function mcSmall(){ try { return window.matchMedia('(max-width: 760px)').matches; } catch (_) { return false; } }
    function mcStill(){
      if (document.documentElement.classList.contains('reduce-motion')) return true;
      try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; }
    }

    // ---- Saved spaces -------------------------------------------------------
    // A window is remembered by its page address (tab, stock, sub-tab), checked
    // against the pages this visitor can open.
    function mcCleanQ(q){
      var p;
      try { p = new URLSearchParams(String(q || '').slice(0, 400)); } catch (_) { return ''; }
      p.delete('embed');
      p.delete('entry');
      p.delete('player');
      var tab = resolveTab(p.get('tab'));
      if (!tab || tab === MC_ID || !wfAllowed(tab)) return '';
      p.set('tab', tab);
      return p.toString();
    }
    function mcTabOf(q){ return new URLSearchParams(q).get('tab') || 'home'; }
    function mcLabel(q){
      var p = new URLSearchParams(q), tab = p.get('tab') || 'home', it = wfItem(tab);
      var sym = tab === 'stock' ? String(p.get('s') || '').toUpperCase() : '';
      return sym ? sym + ' stock page' : it ? it[1] : tab;
    }
    // y: how far down the page the window was left (null: the top).
    function mcWin(q, y){ return { id: 'w' + (mcSeq++), q: q, y: typeof y === 'number' && y > 0 ? y : null }; }
    // A saved window is [address, scroll]; a plain address is a fresh one.
    function mcWins(list){
      return list.map(function(v){ var q = mcCleanQ(Array.isArray(v) ? v[0] : v); return q ? mcWin(q, Array.isArray(v) ? v[1] : null) : null; }).filter(Boolean).slice(0, MC_MAX);
    }
    function mcDefault(id){
      for (var i = 0; i < MC_DEFAULTS.length; i++) if (MC_DEFAULTS[i].id === id) return MC_DEFAULTS[i];
      return null;
    }
    function mcFromDefault(d){ return { id: d.id, name: d.name, w: mcWins(d.pages.map(function(id){ return 'tab=' + id; })) }; }
    function mcLoadState(){
      if (mcSpaces) return;
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem(MC_KEY) || 'null'); } catch (_) {}
      var list = saved && Array.isArray(saved.spaces) ? saved.spaces : null;
      mcSpaces = list ? list.filter(function(s){ return s && typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.w); }).slice(0, 12).map(function(s){
        var wins = mcWins(s.w);
        // Keep any Stocks windows added to the retired default workspace.
        if (s.id === 'sports' && !wins.length) return null;
        var name = s.id === 'sports' && s.name === 'Sports' ? 'Saved windows' : s.name;
        return { id: s.id.slice(0, 40), name: name.slice(0, 24) || 'Space', w: wins };
      }).filter(Boolean) : [];
      if (!mcSpaces.length) mcSpaces = MC_DEFAULTS.map(mcFromDefault);
      if (saved && MC_SCALE.hasOwnProperty(saved.size)) mcSize = saved.size;
      mcCur = saved && (saved.cur === 'recent' || mcSpaceById(saved.cur)) ? saved.cur : mcSpaces[0].id;
    }
    function mcSave(){
      try {
        localStorage.setItem(MC_KEY, JSON.stringify({ v: 1, cur: mcCur, size: mcSize, spaces: mcSpaces.map(function(s){
          return { id: s.id, name: s.name, w: s.w.map(function(w){ return [w.q, w.y]; }) };
        }) }));
      } catch (_) {}
    }
    function mcSpaceById(id){
      for (var i = 0; i < mcSpaces.length; i++) if (mcSpaces[i].id === id) return mcSpaces[i];
      return null;
    }
    // Recent: the last pages opened in this browser, newest first.
    function mcReadRecent(){
      var old = {};
      mcRecent.forEach(function(w){ old[w.q] = w; });
      mcRecent = wfReadRecent().map(function(e){
        return mcCleanQ(e.slice(0, 4) === 'tab:' ? 'tab=' + e.slice(4) : e.slice(0, 4) === 'sym:' ? 'tab=stock&s=' + encodeURIComponent(e.slice(4)) : '');
      }).filter(Boolean).slice(0, 6).map(function(q){ return old[q] || mcWin(q); });
    }
    function mcCurWins(){ return mcCur === 'recent' ? mcRecent : mcSpaceById(mcCur).w; }
    function mcWinById(id){ return mcCurWins().filter(function(w){ return w.id === id; })[0] || null; }

    // ---- The page around the windows ----------------------------------------
    var MC_ICONS = {
      again: '<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 2.2v2.9h-2.9"/>',
      grid: '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/>',
      leave: '<path d="M6.5 3H3v10h10V9.5"/><path d="M9.5 2.5h4v4M13 3 7.5 8.5"/>',
      big: '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>',
      less: '<path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/>'
    };
    function mcIcon(name){ return '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + MC_ICONS[name] + '</svg>'; }
    function mcBuild(){
      if (mcHost) return;
      mcHost = document.createElement('div');
      mcHost.id = 'mission-control-view';
      mcHost.className = 'mc';
      mcHost.setAttribute('role', 'region');
      mcHost.setAttribute('aria-label', 'Mission Control');
      mcHost.innerHTML =
        '<div class="mc-bar mc-bar-all">' +
          '<nav class="mc-spaces" aria-label="Spaces"></nav>' +
          '<div class="mc-tools">' +
            '<span class="mc-fresh"></span>' +
            '<button type="button" class="mc-btn mc-x mc-wide" data-mc-refresh aria-label="Refresh every window" title="Refresh every window">' + mcIcon('again') + '</button>' +
            '<div class="mc-size" role="group" aria-label="Text size in the windows">' +
              '<button type="button" data-mc-size="s" aria-label="Small text, more of each page" title="Small text, more of each page">A</button>' +
              '<button type="button" data-mc-size="m" aria-label="Medium text" title="Medium text">A</button>' +
              '<button type="button" data-mc-size="l" aria-label="Large text, less of each page" title="Large text, less of each page">A</button>' +
            '</div>' +
            '<button type="button" class="mc-btn mc-x mc-wide" data-mc-big aria-pressed="false"></button>' +
            '<button type="button" class="mc-btn" data-mc-add aria-haspopup="dialog" aria-expanded="false">Add window</button>' +
            '<button type="button" class="mc-btn" data-mc-edit aria-pressed="false">Edit</button>' +
            '<button type="button" class="mc-btn mc-x" data-mc-exit aria-label="Close Mission Control" title="Close Mission Control (Esc)">&times;</button>' +
          '</div>' +
        '</div>' +
        '<div class="mc-bar mc-bar-one" hidden>' +
          '<button type="button" class="mc-btn mc-back" data-mc-back aria-label="All windows" title="Back to all windows (Esc)">' + mcIcon('grid') + '<span>All windows</span></button>' +
          '<b class="mc-one-name"></b>' +
          '<div class="mc-tools">' +
            '<button type="button" class="mc-btn mc-x" data-mc-step="-1" aria-label="Previous window" title="Previous window">&#8249;</button>' +
            '<button type="button" class="mc-btn mc-x" data-mc-step="1" aria-label="Next window" title="Next window">&#8250;</button>' +
            '<button type="button" class="mc-btn mc-x" data-mc-refresh aria-label="Refresh this window" title="Refresh this window">' + mcIcon('again') + '</button>' +
            '<button type="button" class="mc-btn mc-full" data-mc-full aria-label="Full page" title="Close Mission Control and open this page">' + mcIcon('leave') + '<span>Full page</span></button>' +
          '</div>' +
        '</div>' +
        '<div class="mc-edit" hidden></div>' +
        '<div class="mc-stage"></div>' +
        '<div class="mc-picker" role="dialog" aria-label="Add a window" hidden></div>' +
        '<div class="mc-toast" hidden><span></span><button type="button" class="mc-btn" data-mc-undo>Undo</button></div>' +
        '<p class="sr-only" role="status" aria-live="polite" data-mc-say></p>';
      document.body.appendChild(mcHost);
      mcStage = mcHost.querySelector('.mc-stage');
      mcHost.addEventListener('click', mcOnClick);
      mcHost.addEventListener('keydown', mcOnTileKey);
      mcHost.addEventListener('keydown', mcOnPickKey);
      mcHost.addEventListener('input', mcOnInput);
      if (typeof ResizeObserver === 'function') new ResizeObserver(function(){ if (mcIsOn()) mcLayout(); }).observe(mcStage);
      else window.addEventListener('resize', function(){ if (mcIsOn()) mcLayout(); });
    }
    // The pages' own freshness lines are left out of small windows, so say here
    // when the site was built, and say it louder once a build has been missed.
    function mcFresh(){
      var banner = document.getElementById('freshness-banner'), iso = MC_STAMP || (banner && banner.getAttribute('data-built-at')) || '';
      var el = mcHost.querySelector('.mc-fresh'), ageH = iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : NaN;
      var missed = ageH > 36 ? freshnessMissedSessions(iso) : 0, old = ageH > 36 && missed !== 0;
      el.classList.toggle('is-old', old);
      el.textContent = !(ageH >= 0) ? '' : old ? 'Out of date: site last updated ' + formatDisplayDate(new Date(iso), { weekday: 'short', month: 'short', day: 'numeric' })
        : 'Site updated ' + formatDisplayInstant(iso, ageH > 18 ? { weekday: 'short', hour: 'numeric', minute: '2-digit' } : { hour: 'numeric', minute: '2-digit' });
    }
    function mcSay(text){ var el = mcHost && mcHost.querySelector('[data-mc-say]'); if (el) el.textContent = text; }
    function mcRenderBar(){
      var nav = mcHost.querySelector('.mc-spaces');
      nav.innerHTML = mcSpaces.concat([{ id: 'recent', name: 'Recent' }]).map(function(s){
        return '<button type="button" class="mc-space" data-mc-space="' + escapeHtml(s.id) + '" aria-pressed="' + (s.id === mcCur) + '">' + escapeHtml(s.name) + '</button>';
      }).join('') + (mcSpaces.length < 12 ? '<button type="button" class="mc-space mc-space-new" data-mc-new aria-label="New space" title="New space">+</button>' : '');
      var on = nav.querySelector('[aria-pressed="true"]');
      if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = Math.max(0, on.offsetLeft - 16);
      Array.prototype.forEach.call(mcHost.querySelectorAll('[data-mc-size]'), function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-mc-size') === mcSize)); });
      var edit = mcHost.querySelector('[data-mc-edit]'), recent = mcCur === 'recent';
      edit.textContent = recent ? 'Save as a space' : mcEditing ? 'Done' : 'Edit';
      edit.title = recent ? '' : mcEditing ? 'Finish editing (Esc)' : 'Move, add or remove windows, or rename this space';
      edit.setAttribute('aria-pressed', String(mcEditing && !recent));
      edit.hidden = recent && !mcRecent.length;
      mcHost.querySelector('[data-mc-add]').hidden = recent;
      mcFresh();
      mcHost.querySelector('.mc-bar-all').hidden = !!mcOpenId;
      mcHost.querySelector('.mc-bar-one').hidden = !mcOpenId;
      if (mcOpenId){
        var w = mcWinById(mcOpenId), many = mcCurWins().length > 1;
        mcHost.querySelector('.mc-one-name').textContent = w ? mcLabel(w.q) : '';
        Array.prototype.forEach.call(mcHost.querySelectorAll('[data-mc-step]'), function(b){ b.hidden = !many; });
      }
      mcHost.classList.toggle('is-editing', mcEditing && !mcOpenId);
      mcHost.classList.toggle('is-fixed', recent);
      mcBigBar();
      var row = mcHost.querySelector('.mc-edit'), sp = mcSpaceById(mcCur), show = mcEditing && !mcOpenId && !!sp;
      if (show && row.getAttribute('data-for') !== sp.id){
        row.setAttribute('data-for', sp.id);
        row.innerHTML = '<label>Name of this space <input type="text" maxlength="24" data-mc-name value="' + escapeHtml(sp.name) + '"></label>' +
          (mcDefault(sp.id) ? '<button type="button" class="mc-btn" data-mc-reset>Put back the starting windows</button>' : '') +
          (mcSpaces.length > 1 ? '<button type="button" class="mc-btn" data-mc-delete>Delete this space</button>' : '') +
          '<span class="mc-edit-note">Drag a window to move it. Spaces are saved in this browser.</span>';
      }
      if (!show) row.removeAttribute('data-for');
      row.hidden = !show;
    }

    // ---- Windows --------------------------------------------------------------
    function mcTile(w){
      var t = mcTiles[w.id];
      if (t) { t.win = w; return t; }
      var el = document.createElement('section');
      el.className = 'mc-tile is-waiting';
      el.setAttribute('data-mc-tile', w.id);
      el.innerHTML = '<div class="mc-name"><span class="mc-icon" aria-hidden="true"></span><b></b><kbd class="mc-num" aria-hidden="true"></kbd>' +
          '<span class="mc-move"><button type="button" data-mc-shift="-1">&#8249;</button><button type="button" data-mc-shift="1">&#8250;</button><button type="button" data-mc-remove>&times;</button></span></div>' +
        '<div class="mc-screen"><div class="mc-frame-box" inert></div><div class="mc-wait"></div><button type="button" class="mc-hit" data-mc-open tabindex="-1"></button></div>';
      mcStage.appendChild(el);
      t = mcTiles[w.id] = { id: w.id, win: w, el: el, box: el.querySelector('.mc-frame-box'), frame: null, state: 'idle', mode: '', off: 0, dirty: false, k: 1, scroll: null, timer: null };
      mcNameTile(t);
      mcBindScroll(t, el.querySelector('.mc-hit'));
      mcBindDrag(t);
      return t;
    }
    function mcNameTile(t){
      var label = mcLabel(t.win.q), tab = mcTabOf(t.win.q);
      t.el.setAttribute('aria-label', label);
      t.el.querySelector('.mc-name b').textContent = label;
      t.el.querySelector('.mc-hit').setAttribute('aria-label', 'Open ' + label);
      t.el.querySelector('[data-mc-shift="-1"]').setAttribute('aria-label', 'Move ' + label + ' earlier');
      t.el.querySelector('[data-mc-shift="1"]').setAttribute('aria-label', 'Move ' + label + ' later');
      t.el.querySelector('[data-mc-remove]').setAttribute('aria-label', 'Remove ' + label);
      var icon = document.querySelector('#page-tab-' + tab + ' svg'), slot = t.el.querySelector('.mc-icon');
      slot.innerHTML = '';
      if (icon) slot.appendChild(icon.cloneNode(true));
      if (t.frame) t.frame.title = label;
    }
    function mcSrc(q){ return window.location.pathname + '?' + q + '&embed=1'; }
    function mcWaitText(t){
      var box = t.el.querySelector('.mc-wait');
      if (t.state === 'failed') stateInto(box, 'failed', { name: mcLabel(t.win.q), key: 'mc-' + t.id, detail: 'This window did not load.', retry: function(){ mcReload(t); } });
      else box.innerHTML = '<span class="mc-spin" aria-hidden="true"></span><span>' + (t.state === 'idle' ? 'Waiting its turn' : 'Loading') + '</span>';
      t.el.classList.toggle('is-waiting', t.state !== 'ready');
      t.el.classList.toggle('is-failed', t.state === 'failed');
    }
    function mcSetState(t, state){
      t.state = state;
      clearTimeout(t.timer);
      if (state === 'loading') t.timer = setTimeout(function(){ if (t.state === 'loading') { mcSetState(t, 'failed'); mcPump(); } }, 45000);
      mcWaitText(t);
    }
    function mcLoad(t){
      mcSetState(t, 'loading');
      t.dirty = false;
      if (t.frame){ try { t.frame.contentWindow.location.replace(mcSrc(t.win.q)); return; } catch (_) { t.frame.remove(); t.frame = null; } }
      var f = document.createElement('iframe');
      f.className = 'mc-frame';
      f.name = 'mc-' + t.id;
      f.title = mcLabel(t.win.q);
      f.src = mcSrc(t.win.q);
      f.addEventListener('load', function(){
        var ok = false;
        try { ok = !!f.contentDocument.getElementById('main-content'); } catch (_) {}
        if (!ok) { mcSetState(t, 'failed'); mcPump(); }
      });
      t.frame = f;
      t.box.appendChild(f);
      mcSizeFrame(t);
    }
    // Two windows load at a time (one on a phone), in reading order.
    function mcPump(){
      if (!mcIsOn()) return;
      var wins = mcCurWins(), room = mcSmall() ? 1 : 2;
      if (mcOpenId) wins = wins.filter(function(w){ return w.id === mcOpenId; });
      wins.forEach(function(w){ if (mcTile(w).state === 'loading') room--; });
      wins.forEach(function(w){ var t = mcTile(w); if (room > 0 && t.state === 'idle') { room--; mcLoad(t); } });
    }
    // Load a window again where it stands: same address, same scroll position.
    function mcReload(t){
      mcReadAddress(t);
      mcSetState(t, 'idle');
      mcPump();
    }
    function mcReadAddress(t){
      if (!t.frame || t.state !== 'ready') return;
      try {
        var fw = t.frame.contentWindow, q = mcCleanQ(fw.location.search.slice(1) || 'tab=home');
        if (q && mcTabOf(q) !== mcTabOf(t.win.q)) t.win.y = null;
        if (q) t.win.q = q;
        // An open window is wider, so its place on the page means nothing here.
        if (!t.scroll && t.id !== mcOpenId) t.win.y = mcPinned(t) ? null : Math.round(fw.scrollY) || null;
      } catch (_) {}
    }
    // Put a window back where it was left. Its data arrives after the page does,
    // so try until the page is long enough, or give up after eight seconds.
    // A page whose picture sits lower down starts there.
    var MC_START_AT = { heatmap: 'heatmap-root' };
    // Where that picture's top is now, -1 when it is not drawn (or not a page with one).
    function mcStartTop(t){
      var w = t.frame.contentWindow, id = MC_START_AT[mcTabOf(t.win.q)], el = id ? w.document.getElementById(id) : null;
      return el && el.getClientRects().length && el.offsetHeight > 200 ? Math.max(0, el.getBoundingClientRect().top + w.scrollY - 12) : -1;
    }
    function mcAtStart(t){
      try { var top = mcStartTop(t); return top >= 0 && Math.abs(t.frame.contentWindow.scrollY - top) < 4; } catch (_) { return false; }
    }
    // Still meant to be on its picture: nobody has scrolled it, even if something
    // that arrived late has pushed the picture down.
    function mcPinned(t){
      try { return mcAtStart(t) || (!t.moved && t.win.y == null && mcStartTop(t) >= 0); } catch (_) { return false; }
    }
    function mcScrollBack(t){
      var w = t.frame.contentWindow, tries = 0, held = 0, put = -1;
      clearInterval(t.scroll);
      t.scroll = null;
      if (!t.win.y && !MC_START_AT[mcTabOf(t.win.q)]) return;
      if (t.win.y == null) t.moved = false;
      t.scroll = setInterval(function(){
        try {
          var at = t.win.y == null ? mcStartTop(t) : t.win.y, y = w.scrollY;
          // Once open it is the reader's to scroll.
          var mine = t.id !== mcOpenId || put < 0 || Math.abs(y - put) < 3 || Math.abs(y - at) < 3;
          if (mine && at >= 0) { w.scrollTo({ top: at, behavior: 'instant' }); put = w.scrollY; }
          held = at >= 0 && Math.abs(put - at) < 3 ? held + 1 : 0;
          if (mine && ++tries < 32 && held < 6) return;
        } catch (_) {}
        clearInterval(t.scroll);
        t.scroll = null;
      }, 250);
    }
    function mcReadAddresses(cur){
      Object.keys(mcTiles).forEach(function(id){ mcReadAddress(mcTiles[id]); });
      if (cur) mcCur = cur;
      mcSave();
    }
    // The page inside is trimmed (its title, menus and explainers put away)
    // while the window is small. Done here and now, so it can be measured.
    function mcTrim(t, small){ try { t.frame.contentDocument.documentElement.classList.toggle('mc-view', small); } catch (_) {} }
    function mcSetMode(t, mode){
      t.mode = mode;
      if (t.frame && t.state === 'ready') mcTrim(t, mode !== 'open');
      if (t.frame && t.state === 'ready') try { t.frame.contentWindow.postMessage({ stonksPane: mode }, window.location.origin); } catch (_) {}
    }
    // Every window on screen runs. One out of sight (behind an open window, in
    // another space) rests after half a minute, so a quick look at one page does
    // not make the others fetch everything again.
    var MC_REST = 30000, mcRest = null;
    function mcModes(){
      var on = mcIsOn(), here = {}, soon = false;
      if (on) mcCurWins().forEach(function(w){ here[w.id] = 1; });
      Object.keys(mcTiles).forEach(function(id){
        var t = mcTiles[id], mode = !here[id] ? 'sleep' : !mcOpenId ? 'view' : id === mcOpenId ? 'open' : 'sleep';
        t.el.classList.toggle('is-off', !here[id]);
        if (mode !== 'sleep') t.off = 0;
        else {
          if (!t.off) t.off = Date.now();
          if (t.mode !== 'sleep' && Date.now() - t.off < MC_REST) { soon = true; return; }
        }
        if (t.mode !== mode) mcSetMode(t, mode);
        if (mode === 'view' && t.dirty && t.state === 'ready') mcReload(t);
      });
      clearTimeout(mcRest);
      mcRest = soon ? setTimeout(mcModes, MC_REST) : null;
      if (!mcSweep && Object.keys(mcTiles).length) mcSweep = setInterval(mcSweepNow, 30000);
    }
    // Close windows nobody has looked at for five minutes (one on a phone).
    function mcSweepNow(){
      var keep = mcSmall() ? 60000 : 300000, here = {};
      if (mcIsOn()) mcCurWins().forEach(function(w){ here[w.id] = 1; });
      Object.keys(mcTiles).forEach(function(id){ var t = mcTiles[id]; if (!here[id] && t.off && Date.now() - t.off > keep) mcDrop(t); });
      if (mcIsOn()) mcFresh();
      if (mcIsOn() && !mcOpenId) mcCurWins().forEach(function(w){ var t = mcTiles[w.id]; if (t && t.state === 'ready' && !t.scroll && mcPinned(t) && !mcAtStart(t)) mcScrollBack(t); });
      if (!Object.keys(mcTiles).length) { clearInterval(mcSweep); mcSweep = null; }
    }
    function mcDrop(t){
      clearTimeout(t.timer);
      clearInterval(t.scroll);
      t.el.remove();
      delete mcTiles[t.id];
    }

    // ---- Layout ---------------------------------------------------------------
    // Rows and columns that make the smallest window as large as possible. A
    // short last row stretches, so no space is wasted.
    function mcRects(n, W, H, gap, bar){
      var best = null;
      for (var rows = 1; rows <= n; rows++){
        var base = Math.floor(n / rows), extra = n % rows, most = base + (extra ? 1 : 0);
        var h = (H - gap * (rows - 1)) / rows, w = (W - gap * (most - 1)) / most, score = Math.min(w / 1.25, h - bar);
        if (!best || score > best.score) best = { rows: rows, base: base, extra: extra, h: h, score: score };
      }
      var out = [];
      for (var r = 0; best && r < best.rows; r++){
        var cols = best.base + (r < best.extra ? 1 : 0), cw = (W - gap * (cols - 1)) / cols;
        for (var c = 0; c < cols; c++) out.push({ x: c * (cw + gap), y: r * (best.h + gap), w: cw, h: best.h });
      }
      return out;
    }
    function mcSizeFrame(t){
      if (!t.frame) return;
      var open = t.id === mcOpenId, w = t.box.clientWidth, h = t.box.clientHeight;
      if (!w || !h) return;
      // A window keeps a real page width (never under a phone's), then shrinks.
      var vw = open ? w : Math.max(390, Math.round(w / MC_SCALE[mcSize]));
      // A new width moves everything on the page: a picture that was in place
      // is put back in place.
      var pinned = t.vw && t.vw !== vw && t.state === 'ready' && !t.scroll && (t.id === mcOpenId ? mcAtStart(t) : mcPinned(t));
      t.k = w / vw;
      t.vw = vw;
      t.frame.style.width = vw + 'px';
      t.frame.style.height = Math.ceil(h / t.k) + 'px';
      t.frame.style.transform = t.k === 1 ? 'none' : 'scale(' + t.k + ')';
      if (pinned) { t.win.y = null; mcScrollBack(t); }
    }
    function mcLayout(){
      if (!mcStage) return;
      var wins = mcCurWins(), W = mcStage.clientWidth, H = mcStage.clientHeight, small = mcSmall();
      var rects = mcRects(wins.length, W, H, small ? 8 : 12, small ? 26 : 32);
      wins.forEach(function(w, i){
        var t = mcTile(w), r = w.id === mcOpenId ? { x: 0, y: 0, w: W, h: H } : rects[i], s = t.el.style;
        s.left = r.x + 'px'; s.top = r.y + 'px'; s.width = r.w + 'px'; s.height = r.h + 'px';
        t.el.classList.toggle('is-open', w.id === mcOpenId);
        t.el.querySelector('[data-mc-shift="-1"]').disabled = i === 0;
        t.el.querySelector('[data-mc-shift="1"]').disabled = i === wins.length - 1;
        t.el.querySelector('.mc-num').textContent = i + 1;
        mcSizeFrame(t);
      });
      var empty = mcStage.querySelector('.mc-empty');
      if (!wins.length && !empty){
        empty = document.createElement('div');
        empty.className = 'mc-empty';
        mcStage.appendChild(empty);
      }
      if (empty && wins.length) empty.remove();
      else if (empty) empty.innerHTML = mcCur === 'recent'
        ? '<p>Pages you open show up here.</p>'
        : '<p>No windows in this space yet.</p><button type="button" class="mc-btn" data-mc-add2>Add a window</button>';
      mcRove();
    }
    // Arrow keys move between windows; Tab reaches the one that is current.
    function mcHit(id){ return mcTiles[id] ? mcTiles[id].el.querySelector('.mc-hit') : null; }
    function mcRove(id){
      var wins = mcCurWins(), keep = id || '';
      if (!keep) wins.forEach(function(w){ var h = mcHit(w.id); if (h && h.tabIndex === 0) keep = w.id; });
      if (!mcWinById(keep)) keep = wins.length ? wins[0].id : '';
      wins.forEach(function(w){ var h = mcHit(w.id); if (h) h.tabIndex = w.id === keep ? 0 : -1; });
      return keep;
    }
    function mcOnTileKey(ev){
      var hit = ev.target && ev.target.closest ? ev.target.closest('.mc-hit') : null;
      if (!hit || ev.altKey || ev.ctrlKey || ev.metaKey) return;
      var wins = mcCurWins(), id = hit.closest('[data-mc-tile]').getAttribute('data-mc-tile'), at = -1, to = -1;
      wins.forEach(function(w, i){ if (w.id === id) at = i; });
      if (ev.key === 'ArrowRight') to = at + 1;
      else if (ev.key === 'ArrowLeft') to = at - 1;
      else if (ev.key === 'Home') to = 0;
      else if (ev.key === 'End') to = wins.length - 1;
      else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp'){
        // The nearest window in the next row that way.
        var a = hit.getBoundingClientRect(), best = Infinity, dir = ev.key === 'ArrowDown' ? 1 : -1;
        wins.forEach(function(w, i){
          var b = mcHit(w.id).getBoundingClientRect(), dy = (b.top - a.top) * dir;
          var d = dy > 4 ? dy * 4 + Math.abs(b.left + b.width / 2 - a.left - a.width / 2) : Infinity;
          if (d < best) { best = d; to = i; }
        });
      } else return;
      ev.preventDefault();
      if (!wins[to]) return;
      mcRove(wins[to].id);
      mcHit(wins[to].id).focus();
    }
    // The page inside a small window scrolls under the wheel or a finger.
    function mcBindScroll(t, hit){
      function by(px){ clearInterval(t.scroll); t.scroll = null; t.moved = true; try { t.frame.contentWindow.scrollBy({ top: px / t.k, left: 0, behavior: 'instant' }); } catch (_) {} }
      hit.addEventListener('wheel', function(ev){
        if (ev.ctrlKey || !t.frame) return;
        ev.preventDefault();
        by(ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY);
      }, { passive: false });
      var last = null, moved = 0;
      hit.addEventListener('pointerdown', function(ev){ last = ev.pointerType === 'mouse' || mcEditing ? null : ev.clientY; moved = 0; });
      hit.addEventListener('pointermove', function(ev){
        if (last == null) return;
        moved += Math.abs(ev.clientY - last);
        if (moved > 8) by(last - ev.clientY);
        last = ev.clientY;
      });
      ['pointerup', 'pointercancel'].forEach(function(k){ hit.addEventListener(k, function(){ last = null; }); });
      hit.addEventListener('click', function(ev){ if (moved > 8) { ev.stopPropagation(); ev.preventDefault(); } moved = 0; });
    }

    // Drag a window onto another one's place: by its name with a mouse at any
    // time, and by any part of it, with a finger too, while editing. The places
    // stay where they are, so the others only step aside.
    function mcBindDrag(t){
      var grab = null, live = false, spots = null;
      function move(ev){
        if (!grab) return;
        if (!live){
          if (Math.abs(ev.clientX - grab.x) + Math.abs(ev.clientY - grab.y) < 7) return;
          live = true;
          mcUndoClear();
          spots = mcRects(mcCurWins().length, mcStage.clientWidth, mcStage.clientHeight, mcSmall() ? 8 : 12, mcSmall() ? 26 : 32);
          try { t.el.setPointerCapture(ev.pointerId); } catch (_) {}
          t.el.classList.add('is-dragging');
          mcHost.classList.add('is-arranging');
        }
        ev.preventDefault();
        var sp = mcEditable(), box = mcStage.getBoundingClientRect(), x = ev.clientX - box.left, y = ev.clientY - box.top, at = mcIndexOf(t.id), to = -1;
        spots.forEach(function(r, i){ if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) to = i; });
        if (sp && at >= 0 && to >= 0 && to !== at) { sp.w.splice(to, 0, sp.w.splice(at, 1)[0]); mcLayout(); }
        // Held at the same point of the window, even when its new place is a different size.
        t.el.style.transform = 'translate(' + (x - grab.fx * t.el.offsetWidth - t.el.offsetLeft) + 'px,' + (y - grab.fy * t.el.offsetHeight - t.el.offsetTop) + 'px)';
      }
      function drop(){
        if (live){
          t.el.classList.remove('is-dragging');
          mcHost.classList.remove('is-arranging');
          t.el.style.transform = '';
          t.dragged = true;
          setTimeout(function(){ t.dragged = false; }, 50);
          mcSave();
          mcSay(mcLabel(t.win.q) + ' is window ' + (mcIndexOf(t.id) + 1) + ' of ' + mcCurWins().length + '.');
        }
        grab = null;
        live = false;
      }
      t.el.addEventListener('pointerdown', function(ev){
        if (ev.button || mcOpenId || !mcEditable() || mcCurWins().length < 2 || ev.target.closest('.mc-move, .mc-wait button')) return;
        if (!mcEditing && !(ev.pointerType === 'mouse' && ev.target.closest('.mc-name'))) return;
        var b = t.el.getBoundingClientRect();
        grab = { x: ev.clientX, y: ev.clientY, fx: (ev.clientX - b.left) / b.width, fy: (ev.clientY - b.top) / b.height };
      });
      t.el.addEventListener('pointermove', move);
      ['pointerup', 'pointercancel'].forEach(function(k){ t.el.addEventListener(k, drop); });
      // A finger starts out held by the part it landed on; its handing over to
      // the window is not the end of the drag.
      t.el.addEventListener('lostpointercapture', function(ev){ if (ev.target === t.el) drop(); });
      t.el.addEventListener('click', function(ev){ if (t.dragged) { ev.stopPropagation(); ev.preventDefault(); } }, true);
    }

    // ---- Jump in and back -------------------------------------------------------
    // The page keeps its place through a change of size: find the piece of it at
    // a point of the window, and afterwards put that piece back there.
    function mcSpot(t, fx, fy){
      try {
        var w = t.frame.contentWindow, x = w.innerWidth * fx, y = w.innerHeight * fy, el = null, kids, r, i, next;
        kids = w.document.querySelectorAll('.page-pane');
        for (i = 0; i < kids.length; i++) if (kids[i].getClientRects().length) next = kids[i];
        while (next){
          el = next; next = null;
          if (el.tagName === 'TR' || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') break;
          for (i = 0, kids = el.children; i < kids.length && !next; i++){
            r = kids[i].getBoundingClientRect();
            if (r.width && r.top <= y && r.bottom > y && r.left <= x && r.right > x) next = kids[i];
          }
        }
        if (!el) return null;
        r = el.getBoundingClientRect();
        return { el: el, part: Math.min(1, Math.max(0, (y - r.top) / (r.height || 1))), fy: fy, top: w.scrollY < 5 };
      } catch (_) { return null; }
    }
    // Charts redraw a moment after the size changes, so settle it three times,
    // unless the page has been scrolled since.
    function mcToSpot(t, spot){
      var set = null, turn = 0;
      function go(){
        if (!t.frame || t.scroll || !spot) return;
        try {
          var w = t.frame.contentWindow, r = spot.el.getBoundingClientRect(), y = r.top + spot.part * r.height + w.scrollY;
          if (set !== null && Math.abs(w.scrollY - set) > 2) return;
          // Already at the top and still in view there: stay at the top.
          y = spot.top && y < w.innerHeight * 0.85 ? 0 : Math.max(0, y - w.innerHeight * spot.fy);
          w.scrollTo({ top: y, behavior: 'instant' });
          t.put = set = w.scrollY;
        } catch (_) { return; }
        if (turn < 2) setTimeout(go, [120, 380][turn++]);
      }
      go();
    }
    // Leaving an open window: back to where the small one was, or to what was on
    // screen if the page was read further.
    function mcPutAway(t){
      var y = -1, spot = null;
      try { y = t.frame.contentWindow.scrollY; } catch (_) {}
      if (y < 5 || mcAtStart(t)) t.win.y = null;
      else if (!(Math.abs(y - t.put) < 5 && t.from === mcTabOf(t.win.q))) spot = mcSpot(t, 0.5, 0.1);
      mcTrim(t, true);
      return function(){
        if (spot) { clearInterval(t.scroll); t.scroll = null; t.moved = true; mcToSpot(t, spot); return; }
        if (t.win.y || MC_START_AT[mcTabOf(t.win.q)]) mcScrollBack(t);
        else try { t.frame.contentWindow.scrollTo({ top: 0, behavior: 'instant' }); } catch (_) {}
      };
    }
    function mcFlip(el, from, done){
      var to = el.getBoundingClientRect();
      if (mcStill() || !el.animate || !from || !from.width || !to.width) { done(); return; }
      var a = el.animate([
        { transformOrigin: '0 0', transform: 'translate(' + (from.left - to.left) + 'px,' + (from.top - to.top) + 'px) scale(' + from.width / to.width + ',' + from.height / to.height + ')' },
        { transformOrigin: '0 0', transform: 'none' }
      ], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
      a.onfinish = a.oncancel = done;
    }
    function mcIndexOf(id){ var at = -1; mcCurWins().forEach(function(w, i){ if (w.id === id) at = i; }); return at; }
    // quiet: the address bar already says so (Back, Forward, a reload).
    // at: where in the window it was tapped, as parts of its width and height.
    function mcJump(id, quiet, at){
      var w = mcWinById(id);
      if (!w || mcOpenId === id) return;
      var t = mcTile(w), from = mcOpenId ? null : t.el.getBoundingClientRect(), prev = mcOpenId && mcTiles[mcOpenId], back = null, spot = null, home = t.state === 'ready' && mcPinned(t);
      mcPicker(false);
      if (prev) { mcReadAddress(prev); prev.box.inert = true; back = mcPutAway(prev); }
      if (t.state === 'ready') { mcReadAddress(t); clearInterval(t.scroll); t.scroll = null; if (!home) spot = mcSpot(t, at ? at.x : 0.5, at ? at.y : 0.1); }
      t.from = mcTabOf(w.q);
      t.put = -9;
      mcOpenId = id;
      mcHost.classList.add('has-open');
      mcRenderBar();
      mcLayout();
      mcModes();
      if (back) back();
      mcToSpot(t, spot);
      if (home && !t.scroll) mcScrollBack(t);
      mcPump();
      t.box.inert = false;
      t.el.classList.add('is-moving');
      mcFlip(t.el, from, function(){ t.el.classList.remove('is-moving'); });
      try { t.frame.contentWindow.focus(); } catch (_) {}
      if (!quiet){
        var mark = { mcWin: mcIndexOf(id), mcSpace: mcCur };
        try { if (history.state && typeof history.state.mcWin === 'number') history.replaceState(mark, ''); else history.pushState(mark, ''); } catch (_) {}
      }
      mcSay(mcLabel(w.q) + ' is open. Press Escape for all windows.');
    }
    function mcBack(quiet){
      if (!mcOpenId) return;
      // Our own history step: let Back undo it, and popstate lands here again.
      if (!quiet && history.state && typeof history.state.mcWin === 'number') { history.back(); return; }
      var t = mcTiles[mcOpenId], from = t && t.el.getBoundingClientRect(), id = mcOpenId, back = null;
      if (t) { mcReadAddress(t); mcNameTile(t); t.box.inert = true; if (t.state === 'ready') back = mcPutAway(t); }
      mcOpenId = '';
      mcHost.classList.remove('has-open');
      mcRenderBar();
      mcLayout();
      if (back) back();
      if (t) { t.el.classList.add('is-moving'); mcFlip(t.el, from, function(){ t.el.classList.remove('is-moving'); }); }
      mcModes();
      mcPump();
      mcSave();
      if (mcIsOn()) { mcRove(id); var hit = mcHit(id); if (hit) hit.focus({ preventScroll: true }); mcSay('All windows'); }
    }
    function mcStep(by){
      var wins = mcCurWins(), at = mcIndexOf(mcOpenId);
      if (at < 0 || wins.length < 2) return;
      mcJump(wins[(at + by + wins.length) % wins.length].id);
    }
    // Open the window's page as the normal full page, at the same address.
    function mcFull(){
      var t = mcTiles[mcOpenId];
      if (!t) return;
      mcReadAddress(t);
      mcFullTo(t.win.q);
    }
    function mcFullTo(q){
      mcSave();
      try { history.pushState(null, '', window.location.pathname + '?' + q); } catch (_) {}
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      try { window.scrollTo(0, 0); } catch (_) {}
    }

    // ---- Spaces and editing -------------------------------------------------------
    function mcShowSpace(id){
      if (id === 'recent') mcReadRecent();
      if (id !== 'recent' && !mcSpaceById(id)) return;
      if (id !== mcCur) mcEditing = false;
      if (mcUndo && mcUndo.cur !== id) mcUndoClear();
      mcReadAddresses(id);
      mcRedraw();
    }
    function mcRedraw(){
      mcRenderBar();
      mcLayout();
      mcModes();
      mcPump();
    }
    function mcEditable(){ return mcSpaceById(mcCur); }
    // Nothing here asks "are you sure": taking away a window or a space can be
    // undone for ten seconds instead.
    function mcKeep(){ mcReadAddresses(); return { cur: mcCur, editing: mcEditing, spaces: mcSpaces.map(function(s){ return { id: s.id, name: s.name, w: s.w.slice() }; }) }; }
    function mcOffer(kept, text){
      mcUndo = kept;
      var box = mcHost.querySelector('.mc-toast');
      box.querySelector('span').textContent = text;
      box.hidden = false;
      clearTimeout(mcUndoTimer);
      mcUndoTimer = setTimeout(function wait(){ if (box.contains(document.activeElement) || box.matches(':hover')) mcUndoTimer = setTimeout(wait, 2000); else mcUndoClear(); }, 10000);
      mcSay(text + ' Undo is available.');
    }
    function mcUndoClear(){
      clearTimeout(mcUndoTimer);
      mcUndo = null;
      if (mcHost) mcHost.querySelector('.mc-toast').hidden = true;
    }
    function mcUndoNow(){
      var u = mcUndo;
      if (!u) return;
      mcUndoClear();
      mcSpaces = u.spaces;
      mcCur = u.cur;
      mcEditing = u.editing;
      mcHost.querySelector('.mc-edit').removeAttribute('data-for');
      mcSave();
      mcRedraw();
      mcFocusSpace();
      mcSay('Put back.');
    }
    function mcAddQ(q){
      var sp = mcEditable();
      q = mcCleanQ(q);
      if (!sp || !q) return;
      if (sp.w.length >= MC_MAX) { mcSay('A space holds ' + MC_MAX + ' windows at most.'); return; }
      mcUndoClear();
      sp.w.push(mcWin(q));
      mcSave();
      mcRedraw();
      mcSay(mcLabel(q) + ' added.');
    }
    function mcRemove(id){
      var sp = mcEditable(), t = mcTiles[id];
      var gone = mcWinById(id);
      if (!sp || !gone) return;
      var kept = mcKeep(), at = mcIndexOf(id);
      sp.w = sp.w.filter(function(w){ return w.id !== id; });
      if (t) mcDrop(t);
      mcSave();
      mcRedraw();
      mcPickerRedraw();
      mcOffer(kept, mcLabel(gone.q) + ' removed.');
      // Focus goes to the window that took its place.
      var next = sp.w[Math.min(at, sp.w.length - 1)], btn = next && mcTiles[next.id].el.querySelector('[data-mc-remove]');
      if (btn && btn.getClientRects().length) btn.focus();
    }
    // A starting space that was deleted can be put in an empty one.
    function mcFill(id){
      var sp = mcEditable(), d = mcDefault(id);
      if (!sp || !d || sp.w.length) return;
      mcUndoClear();
      sp.w = mcFromDefault(d).w;
      if (/^Space [0-9]+$/.test(sp.name)) sp.name = d.name;
      mcHost.querySelector('.mc-edit').removeAttribute('data-for');
      mcEditing = false;
      mcPicker(false);
      mcSave();
      mcRedraw();
      mcFocusSpace();
    }
    function mcShift(id, by){
      var sp = mcEditable(), at = mcIndexOf(id), to = at + by;
      if (!sp || at < 0 || to < 0 || to >= sp.w.length) return;
      mcUndoClear();
      var w = sp.w.splice(at, 1)[0];
      sp.w.splice(to, 0, w);
      mcSave();
      mcLayout();
      mcSay(mcLabel(w.q) + ' is window ' + (to + 1) + ' of ' + sp.w.length + '.');
      var btn = mcTiles[id].el.querySelector('[data-mc-shift="' + by + '"]');
      if (btn.disabled) btn = mcTiles[id].el.querySelector('[data-mc-shift="' + (-by) + '"]');
      btn.focus();
    }
    function mcNewSpace(name, qs){
      var id = 's' + Date.now().toString(36);
      mcUndoClear();
      mcSpaces.push({ id: id, name: name, w: mcWins(qs) });
      mcShowSpace(id);
      mcEditing = true;
      mcRedraw();
      if (!qs.length) mcPicker(true);
    }

    // ---- Add a window ---------------------------------------------------------------
    function mcPickerHtml(find){
      var sp = mcEditable(), have = {}, text = String(find || '').trim().toLowerCase(), full = sp && sp.w.length >= MC_MAX;
      if (sp) sp.w.forEach(function(w){ have[mcTabOf(w.q)] = 1; });
      // How well a page fits the words typed: its name first, its older names last.
      // Search by word (site-search.mjs) gives each page a score. 0 here is a page whose
      // name was typed; only those lead a stock whose name fits ("nvidia" is NVDA first).
      var found = null;
      if (text && SITE_SEARCH){
        found = {};
        var all = [];
        wfVisibleSections().forEach(function(sec){ wfSectionItems(sec).forEach(function(it){ all.push({ id: it[0], label: it[1], alias: it[2], blurb: it[3], group: sec[1] + (it[5] && SITE_HUBS[it[5]] ? ' ' + SITE_HUBS[it[5]][0] : '') }); }); });
        SITE_SEARCH.findPages(SITE_SEARCH.pageIndex(all), text).forEach(function(x){ found[x.page.id] = x.score > 1.1 ? 1.5 - x.score : 2 + 5 * (1.1 - x.score); });
      }
      function fit(it){
        if (found) return found.hasOwnProperty(it[0]) ? found[it[0]] : 9;
        var name = String(it[1]).toLowerCase(), also = String(it[2] || '').toLowerCase();
        return name.indexOf(text) === 0 ? 0 : (' ' + name).indexOf(' ' + text) >= 0 ? 1 : name.indexOf(text) >= 0 ? 2 : (' ' + also).indexOf(' ' + text) >= 0 ? 3 : text.length > 2 && also.indexOf(text) >= 0 ? 4 : 9;
      }
      function btn(q, label, sub){ return '<button type="button" class="mc-pick" data-mc-pick="' + escapeHtml(q) + '"' + (full ? ' disabled' : '') + '>' + escapeHtml(label) + (sub ? '<small>' + escapeHtml(sub) + '</small>' : '') + '</button>'; }
      var out = full ? '<p class="mc-pick-note">This space is full. Remove a window to add another.</p>' : '';
      if (sp && !sp.w.length && !text) out += '<h3>Start with a ready-made set</h3><div class="mc-sets">' + MC_DEFAULTS.map(function(d){ return '<button type="button" class="mc-btn" data-mc-fill="' + d.id + '">' + escapeHtml(d.name) + '</button>'; }).join('') + '</div>';
      var syms = text ? (MANIFEST.symbols || []).map(function(s){
        var low = String(s).toLowerCase(), name = STOCK_PAGE.nameOf(s) || '';
        return [low === text ? 0 : low.indexOf(text) === 0 ? 1 : text.length > 2 && (' ' + name.toLowerCase()).indexOf(' ' + text) >= 0 ? 2 : 9, s, name];
      }).filter(function(x){ return x[0] < 9; }).sort(function(a, b){ return a[0] - b[0]; }).slice(0, 6) : [];
      var stocks = syms.length ? '<h3>Stocks</h3><div>' + syms.map(function(x){ return btn('tab=stock&s=' + encodeURIComponent(x[1]), x[1], x[2] || 'stock page'); }).join('') + '</div>' : '';
      var hits = [];
      wfVisibleSections().forEach(function(sec){
        var items = wfSectionItems(sec).filter(function(it){ return it[0] !== MC_ID; });
        if (text) items.forEach(function(it){ var f = fit(it); if (f < 9) hits.push([f, it, sec[1]]); });
        else if (items.length) out += '<h3>' + escapeHtml(sec[1]) + '</h3><div>' + items.map(function(it){ return btn('tab=' + it[0], it[1], have[it[0]] ? 'already here' : ''); }).join('') + '</div>';
      });
      hits.sort(function(a, b){ return a[0] - b[0]; });
      var pages = hits.length ? '<h3>Pages</h3><div>' + hits.map(function(h){ return btn('tab=' + h[1][0], h[1][1], have[h[1][0]] ? 'already here' : h[2]); }).join('') + '</div>' : '';
      // A ticker typed in full leads; otherwise a page with that name does.
      if (text) out += syms.length && (!syms[0][0] || !hits.length || hits[0][0] > 1) ? stocks + pages : pages + stocks;
      // The one Enter adds is marked.
      return (text ? out.replace('class="mc-pick"', 'class="mc-pick is-first"') : out) || '<p class="mc-pick-note">No page or stock matches.</p>';
    }
    function mcPicker(open){
      if (!mcHost) return;
      var box = mcHost.querySelector('.mc-picker'), was = !box.hidden;
      box.hidden = !open;
      mcHost.querySelector('[data-mc-add]').setAttribute('aria-expanded', String(!!open));
      if (open){
        box.innerHTML = '<div class="mc-pick-head"><input type="search" data-mc-find placeholder="Find a page or a stock" aria-label="Find a page or a stock" autocomplete="off" spellcheck="false"><button type="button" class="mc-btn" data-mc-picked>Done</button></div><div class="mc-pick-list">' + mcPickerHtml('') + '</div>';
        if (!mcSmall()) box.querySelector('input').focus();
        // Company names, so "nvidia" finds NVDA (the Heatmap's own file).
        STOCK_PAGE.names().then(function(){ var find = box.querySelector('[data-mc-find]'); if (find && find.value && document.activeElement === find) mcPickerRedraw(); });
      } else if (was) { box.innerHTML = ''; var add = mcHost.querySelector('[data-mc-add]'); if (mcIsOn() && !mcOpenId && !add.hidden) add.focus(); }
    }
    function mcPickerRedraw(){
      var box = mcHost.querySelector('.mc-picker'), list = box.querySelector('.mc-pick-list');
      if (box.hidden) return;
      var top = list.scrollTop;
      list.innerHTML = mcPickerHtml(box.querySelector('[data-mc-find]').value);
      list.scrollTop = top;
    }
    // Enter in the search adds the first match; up and down walk the list.
    function mcOnPickKey(ev){
      var t = ev.target, box = mcHost.querySelector('.mc-picker');
      if (box.hidden || !box.contains(t) || ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
      var all = Array.prototype.slice.call(box.querySelectorAll('.mc-pick:not(:disabled)')), find = box.querySelector('[data-mc-find]');
      if (ev.key === 'Enter' && t === find && find.value.trim() && all[0]) { ev.preventDefault(); all[0].click(); find.focus(); find.select(); return; }
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      ev.preventDefault();
      var next = t === find ? (ev.key === 'ArrowDown' ? all[0] : null) : all[all.indexOf(t) + (ev.key === 'ArrowDown' ? 1 : -1)] || (ev.key === 'ArrowUp' ? find : null);
      if (next) next.focus();
    }

    // ---- Refresh, and leaving it up on a screen ----------------------------------
    // The same as new data arriving: two windows at a time, from one start-up read.
    var mcAsked = 0;
    function mcRefresh(){
      if (Date.now() - mcAsked < 4000) return;
      mcAsked = Date.now();
      MC_START = null;
      mcCurWins().forEach(function(w){
        var t = mcTiles[w.id];
        if (!t || (mcOpenId && mcOpenId !== w.id)) return;
        if (t.state === 'failed') mcReload(t);
        else if (t.state === 'ready') { if (mcOpenId) mcReload(t); else t.dirty = true; }
      });
      mcModes();
      mcSay(mcOpenId ? 'Refreshing this window' : 'Refreshing every window');
    }
    // Full screen puts the site header away too, and keeps the screen from
    // turning off (where the browser allows it) until it is left.
    var mcAwake = null;
    function mcBigOn(){ return !!document.fullscreenElement; }
    function mcCanBig(){ return !!(document.fullscreenEnabled && document.documentElement.requestFullscreen); }
    function mcStayAwake(){
      if (!mcBigOn() || !mcIsOn() || mcAwake || document.hidden || !navigator.wakeLock) return;
      navigator.wakeLock.request('screen').then(function(lock){
        if (!mcBigOn() || !mcIsOn()) { lock.release(); return; }
        mcAwake = lock;
        lock.addEventListener('release', function(){ if (mcAwake === lock) mcAwake = null; });
      }).catch(function(){});
    }
    function mcBigBar(){
      var b = mcHost.querySelector('[data-mc-big]'), on = mcBigOn(), text = on ? 'Leave full screen' : 'Full screen';
      b.hidden = !mcCanBig();
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', text);
      b.title = on ? 'Leave full screen (Esc)' : 'Full screen, and keep the screen on';
      if (b.getAttribute('data-on') !== String(on)) { b.setAttribute('data-on', String(on)); b.innerHTML = mcIcon(on ? 'less' : 'big'); }
    }
    function mcBig(){
      var p = mcBigOn() ? document.exitFullscreen() : document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(function(){});
    }
    function mcBigChanged(){
      document.body.classList.toggle('mc-big', mcBigOn() && mcIsOn());
      if (mcAwake && !(mcBigOn() && mcIsOn())) { mcAwake.release(); mcAwake = null; }
      mcStayAwake();
      if (mcHost && mcIsOn()) { mcPlace(); mcBigBar(); mcLayout(); }
    }

    // ---- Clicks and keys --------------------------------------------------------------
    function mcOnInput(ev){
      var t = ev.target;
      if (t.hasAttribute('data-mc-find')) { mcPickerRedraw(); mcHost.querySelector('.mc-pick-list').scrollTop = 0; }
      else if (t.hasAttribute('data-mc-name')){
        var sp = mcEditable();
        if (!sp) return;
        mcUndoClear();
        sp.name = t.value.trim().slice(0, 24) || 'Space';
        mcSave();
        mcRenderBar();
      }
    }
    function mcOnClick(ev){
      var b = ev.target && ev.target.closest ? ev.target.closest('button') : null, tile = ev.target && ev.target.closest ? ev.target.closest('[data-mc-tile]') : null;
      var id = tile ? tile.getAttribute('data-mc-tile') : '', picking = !mcHost.querySelector('.mc-picker').hidden && !ev.target.closest('.mc-picker');
      function has(k){ return !!b && b.hasAttribute(k); }
      // With the list of pages up, a tap outside it only puts it away.
      if (picking && (!b || has('data-mc-open'))) { mcPicker(false); return; }
      if (!b) { if (tile && !mcEditing && ev.target.closest('.mc-name')) mcJump(id); return; }
      if (has('data-mc-open')) {
        var box = b.getBoundingClientRect();
        // Enter and Space also click, with no place of their own.
        mcJump(id, false, ev.detail ? { x: (ev.clientX - box.left) / box.width, y: (ev.clientY - box.top) / box.height } : null);
      }
      else if (has('data-mc-space')) { mcPicker(false); mcShowSpace(b.getAttribute('data-mc-space')); mcFocusSpace(); }
      else if (has('data-mc-new')) mcNewSpace('Space ' + (mcSpaces.length + 1), []);
      else if (has('data-mc-size')) { mcSize = b.getAttribute('data-mc-size'); mcSave(); mcRenderBar(); mcLayout(); }
      else if (has('data-mc-add') || has('data-mc-add2')) mcPicker(mcHost.querySelector('.mc-picker').hidden);
      else if (has('data-mc-picked')) mcPicker(false);
      else if (has('data-mc-fill')) mcFill(b.getAttribute('data-mc-fill'));
      else if (has('data-mc-undo')) mcUndoNow();
      else if (has('data-mc-refresh')) mcRefresh();
      else if (has('data-mc-big')) mcBig();
      else if (has('data-mc-pick')) { mcAddQ(b.getAttribute('data-mc-pick')); mcPickerRedraw(); }
      else if (has('data-mc-edit')) {
        if (mcCur === 'recent') mcNewSpace('My pages', mcRecent.map(function(w){ return w.q; }));
        else { mcEditing = !mcEditing; mcRedraw(); }
      }
      else if (has('data-mc-shift')) mcShift(id, Number(b.getAttribute('data-mc-shift')));
      else if (has('data-mc-remove')) mcRemove(id);
      else if (has('data-mc-reset')) {
        var sp = mcEditable(), d = sp && mcDefault(sp.id);
        if (d) {
          var before = mcKeep();
          sp.w.forEach(function(w){ if (mcTiles[w.id]) mcDrop(mcTiles[w.id]); });
          sp.w = mcFromDefault(d).w;
          mcSave(); mcRedraw();
          mcOffer(before, 'The starting windows are back.');
        }
      }
      else if (has('data-mc-delete')) {
        var gone = mcEditable();
        if (gone && mcSpaces.length > 1) {
          var whole = mcKeep();
          gone.w.forEach(function(w){ if (mcTiles[w.id]) mcDrop(mcTiles[w.id]); });
          mcSpaces = mcSpaces.filter(function(s){ return s !== gone; });
          mcEditing = false;
          mcCur = mcSpaces[0].id;
          mcSave(); mcRedraw(); mcFocusSpace();
          mcOffer(whole, gone.name + ' deleted.');
        }
      }
      else if (has('data-mc-back')) mcBack();
      else if (has('data-mc-step')) mcStep(Number(b.getAttribute('data-mc-step')));
      else if (has('data-mc-full')) mcFull();
      else if (has('data-mc-exit')) mcExit();
    }
    function mcFocusSpace(){ var on = mcHost.querySelector('.mc-space[aria-pressed="true"]'); if (on) on.focus(); }
    function mcExit(){ selectTab(mcFrom && mcFrom !== MC_ID && wfAllowed(mcFrom) ? mcFrom : 'home'); }
    function mcToggleNow(){ if (mcIsOn()) mcExit(); else if (HAS_OWNER_ACCESS) selectTab(MC_ID); }
    // One step back: the picker, then the open window, then editing, then the page.
    function mcEscape(){
      if (!mcHost.querySelector('.mc-picker').hidden) mcPicker(false);
      else if (mcOpenId) mcBack();
      else if (mcEditing) { mcEditing = false; mcRedraw(); }
      else mcExit();
    }
    if (!IS_EMBED && HAS_OWNER_ACCESS){
      if (mcToggle) mcToggle.addEventListener('click', function(){ closeWorkspaceSettings(false); mcToggleNow(); });
      document.addEventListener('keydown', function(ev){
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'KeyM') { ev.preventDefault(); mcToggleNow(); return; }
        if (!mcIsOn() || ev.defaultPrevented || ev.isComposing) return;
        var undo = (ev.key === 'z' || ev.key === 'Z') && (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && mcUndo;
        var nth = /^[1-9]$/.test(ev.key) && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !mcOpenId ? Number(ev.key) : 0;
        if (ev.key !== 'Escape' && !undo && !nth) return;
        var c = document.body.classList, set = document.getElementById('workspace-settings');
        if (c.contains('cmd-palette-open') || c.contains('kb-help-open') || c.contains('jr-picking') || (set && set.classList.contains('is-open'))) return;
        if (ev.target && ev.target.closest && ev.target.closest('.jr-panel, .export-panel')) return;
        if (ev.key !== 'Escape' && ev.target && ev.target.closest && ev.target.closest('input, textarea, select, [contenteditable]')) return;
        if (nth && (!mcCurWins()[nth - 1] || !mcHost.querySelector('.mc-picker').hidden)) return;
        ev.preventDefault();
        if (undo) mcUndoNow();
        else if (nth) mcJump(mcCurWins()[nth - 1].id);
        else mcEscape();
      });
      document.addEventListener('fullscreenchange', mcBigChanged);
      document.addEventListener('visibilitychange', mcStayAwake);
      window.addEventListener('message', function(ev){
        if (ev.origin !== window.location.origin || !ev.data || !mcHost) return;
        var t = null;
        Object.keys(mcTiles).forEach(function(id){ var f = mcTiles[id].frame; if (f && f.contentWindow === ev.source) t = mcTiles[id]; });
        if (!t) return;
        if (ev.data.stonksPaneKey) { if (mcIsOn()) { if (ev.data.stonksPaneKey === 'toggle') mcExit(); else mcEscape(); } return; }
        if (ev.data.stonksSplit !== 1) return;
        // The window finished starting, or someone moved to another page in it.
        var first = t.state !== 'ready';
        if (first) { mcSetState(t, 'ready'); mcScrollBack(t); }
        mcReadAddress(t);
        mcNameTile(t);
        mcSetMode(t, t.mode || 'view');
        if (first && t.id === mcOpenId) try { t.frame.contentWindow.focus(); } catch (_) {}
        if (t.id === mcOpenId) mcRenderBar();
        if (mcCur !== 'recent') mcSave();
        mcPump();
      });
      window.addEventListener('pagehide', function(){ if (mcIsOn()) mcReadAddresses(); });
      // The site has new data: load the windows again one after another. An open
      // window waits until it is put back.
      mcOnNewData = function(){
        Object.keys(mcTiles).forEach(function(id){ if (mcTiles[id].state === 'ready') mcTiles[id].dirty = true; });
        if (!mcHost) return;
        mcRenderBar();
        mcModes();
      };
    }

    // ---- Open and close the page ----------------------------------------------------
    // The windows sit right under the header, whatever height it has here.
    function mcPlace(){
      var header = document.querySelector('.site-header');
      mcHost.style.top = (header ? Math.max(0, header.getBoundingClientRect().bottom) : 0) + 'px';
    }
    function mcEnter(nav){
      if (IS_EMBED || !HAS_OWNER_ACCESS) return;
      mcLoadState();
      mcBuild();
      var mark = nav && nav.replace && history.state && typeof history.state.mcWin === 'number' ? history.state : null;
      if (!mcIsOn()){
        mcFrom = exportTabNow();
        if (splitState.on) { splitState.on = false; splitSave(); }
        document.body.classList.add('mc-on');
        if (mcToggle) { mcToggle.setAttribute('aria-pressed', 'true'); mcToggle.title = 'Close Mission Control (Alt+M)'; }
        mcBigChanged();
        window.addEventListener('resize', mcPlace);
        mcPlace();
        mcEditing = false;
        mcShowSpace(mark && (mark.mcSpace === 'recent' || mcSpaceById(mark.mcSpace)) ? mark.mcSpace : mcCur);
        if (!(nav && nav.replace)) { var first = mcHit(mcRove()); if (first) first.focus({ preventScroll: true }); }
      }
      if (mark){
        if (mark.mcSpace !== mcCur && (mark.mcSpace === 'recent' || mcSpaceById(mark.mcSpace))) { mcBack(true); mcShowSpace(mark.mcSpace); }
        var w = mcCurWins()[mark.mcWin];
        if (w) mcJump(w.id, true);
      } else mcBack(true);
    }
    function mcLeave(){
      if (!mcIsOn()) return;
      mcPicker(false);
      mcUndoClear();
      mcReadAddresses();
      // Keys would keep going to a window that is no longer there.
      if (mcHost.contains(document.activeElement)) { document.activeElement.blur(); window.focus(); }
      document.body.classList.remove('mc-on');
      if (document.body.classList.contains('mc-big')) mcBig();
      mcBigChanged();
      mcBack(true);
      window.removeEventListener('resize', mcPlace);
      if (mcToggle) { mcToggle.setAttribute('aria-pressed', 'false'); mcToggle.title = 'Mission Control: several pages at once (Alt+M)'; }
      mcModes();
    }
`;
}
