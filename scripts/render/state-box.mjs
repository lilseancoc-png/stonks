// One message for a page part that is loading, could not load, or has nothing
// yet (2026-12-22). Pages used to word this about 25 ways, and many failed
// loads were dead ends: "re-open this tab" or "refresh the page" with no
// button. Pasted into the app.js IIFE (ES5 inside a template string: no
// backticks, write regex escapes as \\d).
//
//   el.innerHTML = stateHtml('failed', { name: 'Open picks', retry: loadOpenPicks });
//   stateInto(el, 'empty', { name: 'Calls', detail: 'The first batch lands ...' });
//
// name    what the part is called, as its page or card title says it
// detail  one plain sentence: what to do meanwhile, or when it fills in
// retry   the loader to run again ("Try again" button; initRefreshFeedback in
//         app-js.mjs shows "Checking..." and the time it was checked)
export function renderStateBoxJs() {
  return `
  var STATE_RETRY = Object.create(null);
  var STATE_TEXT = { loading: 'Loading…', failed: 'This could not be loaded.', empty: 'Nothing to show yet.' };
  function stateHtml(kind, o){
    o = o || {};
    var key = '';
    if (typeof o.retry === 'function'){
      key = String(o.key || o.name || 'page').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      STATE_RETRY[key] = o.retry;
    }
    return '<div class="state-box is-' + kind + '" role="status"' + (kind === 'loading' ? ' aria-busy="true"' : '') + '>' +
      (o.name ? '<b>' + escapeHtml(o.name) + '</b>' : '') +
      '<span>' + STATE_TEXT[kind] + '</span>' +
      (o.detail ? '<p>' + escapeHtml(o.detail) + '</p>' : '') +
      (key ? '<button type="button" class="state-retry" data-state-retry="' + key + '">Try again</button>' : '') + '</div>';
  }
  function stateInto(el, kind, o){ if (el){ el.hidden = false; el.innerHTML = stateHtml(kind, o); } }
  document.addEventListener('click', function(ev){
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-state-retry]') : null;
    var run = b && STATE_RETRY[b.getAttribute('data-state-retry')];
    if (run) run();
  });
  // A failed load. The first one shows the message. A later refresh that fails
  // keeps the good copy on screen (its own date says how old it is) and the
  // next visit to the page asks again; it used to replace the page with an error.
  function loadFailed(state, failed){
    if (!state.data || state.data.loadError) state.data = failed;
  }
`;
}

export function renderStateBoxCss() {
  return `
/* One look for loading, failed and empty (scripts/render/state-box.mjs). */
.state-box { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin: 8px 0; padding: 14px 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--muted-strong); font: 400 14px/1.5 var(--font-sans); text-align: left; }
.state-box b { color: var(--text-strong); font-weight: 650; }
.state-box p { flex: 1 1 100%; margin: 0; max-width: 72ch; font-size: 13px; color: var(--muted-strong); }
.state-box.is-failed { border-left: 3px solid var(--warn); }
.state-retry { min-height: 32px; margin-left: auto; padding: 5px 14px; border: 1px solid var(--border-strong); border-radius: 6px; background: transparent; color: var(--text-strong); font: 600 13px/1.3 var(--font-sans); cursor: pointer; }
.state-retry:hover { border-color: var(--accent-line); color: var(--accent); }
.state-retry:focus-visible { outline: none; box-shadow: var(--focus-ring); }
@media (max-width: 640px) { .state-retry { min-height: 40px; margin-left: 0; } }
`;
}
