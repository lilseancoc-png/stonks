// Serialized by render.mjs. All API requests stay on this deployment's origin.
export async function startSports(factory, options, labels, aliases) {
  const el = id => document.getElementById(id);
  const gate = el('gate');
  const status = el('status');
  let owner = false;
  const login = document.querySelector('.login');
  const color = window.matchMedia('(prefers-color-scheme: dark)');
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    el('theme').textContent = theme === 'dark' ? 'Light' : 'Dark';
  }
  let theme;
  try { theme = localStorage.getItem('stonks-theme'); } catch {}
  setTheme(theme || (color.matches ? 'dark' : 'light'));
  el('theme').onclick = () => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    try { localStorage.setItem('stonks-theme', document.documentElement.dataset.theme); } catch {}
  };

  async function json(path, data) {
    const init = { cache: 'no-store', credentials: 'same-origin' };
    if (data) Object.assign(init, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const res = await fetch('/api/auth/' + path, init);
    if (res.status === 401) sessionEnded();
    if (!res.ok) throw new Error('Request failed');
    return res.json();
  }
  function locked(text, allowLogin = true) {
    status.textContent = text;
    login.hidden = !allowLogin;
    document.body.dataset.activeTab = 'login';
  }
  function sessionEnded() {
    if (!owner) return;
    owner = false;
    el('settings').hidden = el('logout').hidden = true;
    document.querySelector('main').replaceChildren(gate);
    // Chart readouts are attached directly to the body.
    document.querySelectorAll('.ch-tip, .ch-line, .ch-dot').forEach(node => node.remove());
    document.title = 'Mingstreet Sports';
    locked('Your owner session has ended. Sign in again to continue.');
  }
  // Keep player and Pick Builder links on this device across Discord login.
  login.onclick = () => {
    try {
      const params = new URLSearchParams(location.search);
      // A failed callback carries only a denial reason. Keep the original
      // return link if the owner retries with another Discord account.
      if (params.has('denied') && params.size === 1) return;
      params.delete('denied');
      sessionStorage.setItem('sports-return', params.toString());
    } catch {}
  };
  let me;
  try { me = await json('me'); }
  catch { return locked('Could not check your sign-in. Reload this page to try again.', false); }
  if (!me.enabled) {
    return locked('Owner sign-in is not enabled on this site yet. The league boards and Pick Builder remain private.', false);
  }
  if (!me.authed || !me.trackRecord || !me.topPicks) {
    const denied = new URLSearchParams(location.search).has('denied');
    return locked(denied ? 'Discord could not verify owner access. Check the account and role, then try again.'
      : 'Sign in with an owner account to open the league boards and Pick Builder.');
  }
  try {
    const target = sessionStorage.getItem('sports-return');
    sessionStorage.removeItem('sports-return');
    if (!location.search && target) history.replaceState(null, '', '/?' + target);
  } catch {}
  owner = true;
  el('logout').hidden = el('settings').hidden = false;
  el('logout').onclick = async () => {
    try {
      const r = await fetch('/api/auth/logout', { method: 'POST' });
      if (!r.ok) throw new Error();
      try { sessionStorage.removeItem('stonks-sports-draft-v1'); } catch {}
      location.replace('/');
    } catch { window.alert('Could not log out. Please try again.'); }
  };
  const feedback = el('feedback');
  let settingsBusy = false;
  function actionButton(title, question, request) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = request.act;
    button.textContent = title;
    if (request.key) button.setAttribute('aria-label', question);
    button.onclick = () => {
      if (window.confirm(question)) settings({ ...request, confirm: true });
    };
    return button;
  }
  function settingsActions(list, data) {
    const history = data.history || [];
    const labels = new Map(data.settings.map(row => [row.key, row.label]));
    const names = entry => entry.changes.map(c => labels.get(c.key)).join(', ');
    const last = history.find(entry => entry.kind !== 'undo' && !entry.undone);
    const actions = document.createElement('div');
    actions.className = 'settings-actions';
    if (last) actions.append(actionButton('Undo', 'Undo the last Sports change? ' + names(last), { act: 'undo' }));
    if (data.settings.some(row => row.changed)) {
      actions.append(actionButton('Reset all', 'Restore all Sports settings to their defaults?', { act: 'reset-all' }));
    }
    if (actions.childElementCount) list.append(actions);

    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'History';
    details.append(summary);
    const changes = document.createElement('ol');
    const state = value => value == null ? 'Default' : value ? 'On' : 'Off';
    for (const entry of history.slice(0, 20)) {
      const item = document.createElement('li');
      const time = entry.at ? new Date(entry.at).toLocaleString(document.documentElement.lang) : '';
      const action = { set: 'Changed', reset: 'Reset', 'reset-all': 'Reset all', undo: 'Undo' }[entry.kind];
      item.textContent = [time, entry.by, action, entry.undone && 'Undone'].filter(Boolean).join(' · ');
      for (const c of entry.changes) {
        const line = document.createElement('div');
        line.textContent = labels.get(c.key) + ' · ' + state(c.from) + ' → ' + state(c.to);
        item.append(line);
      }
      changes.append(item);
    }
    if (history.length) details.append(changes);
    else details.append('No Sports changes yet.');
    list.append(details);
  }
  async function settings(change) {
    if (settingsBusy || !owner) return;
    settingsBusy = true;
    feedback.textContent = change ? 'Saving…' : 'Loading…';
    const list = el('switches');
    list.replaceChildren();
    try {
      const data = await json('owner-settings', change);
      if (!owner) return;
      settingsActions(list, data);
      for (const row of data.settings) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = row.value && !row.vercelOff;
        input.disabled = !!row.vercelOff;
        const help = document.createElement('small');
        help.textContent = row.vercelOff ? 'Disabled in this deployment.' : row.help;
        input.onchange = () => {
          if (row.confirm && !input.checked && !window.confirm(row.warn || 'Turn off ' + row.label + '?')) {
            input.checked = true;
            return;
          }
          settings({ act: 'set', values: { [row.key]: input.checked }, confirm: true });
        };
        label.append(input, row.label, help);
        const item = document.createElement('div');
        item.className = 'setting';
        item.append(label);
        if (row.changed) item.append(actionButton('Reset', 'Reset ' + row.label + ' to its default?', { act: 'reset', key: row.key }));
        list.append(item);
      }
      feedback.textContent = change ? 'Saved. Reload the page to refresh the boards.' : '';
    } catch { feedback.textContent = 'Could not load or save settings. Close and reopen to retry.'; }
    finally { settingsBusy = false; }
  }
  el('settings').onclick = () => { el('controls').showModal(); settings(); };
  if (me.sports === false) {
    status.textContent = 'The boards are disabled. Check Sports settings or the deployment configuration.';
    document.body.dataset.activeTab = 'disabled';
    return;
  }

  gate.replaceWith(el('boards').content.cloneNode(true));
  const pages = Object.keys(labels);
  const menu = el('nb-menu');
  if (menu) {
    menu.hidden = false;
    menu.onclick = () => menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'));
  }
  const sports = factory(window, document, { ...options, owner: () => owner, onSessionExpired: sessionEnded, go: navigate });
  function current() {
    const tab = new URLSearchParams(location.search).get('tab')?.toLowerCase();
    return pages.includes(tab) ? tab : Object.hasOwn(aliases, tab) ? aliases[tab] : pages[0];
  }
  function show() {
    if (!owner) return;
    const page = current();
    menu?.setAttribute('aria-expanded', 'false');
    document.title = labels[page] + ' · Mingstreet Sports';
    document.body.dataset.activeTab = page;
    for (const id of pages) {
      el('page-pane-' + id).hidden = page !== id;
      if (page === id) el('page-tab-' + id).setAttribute('aria-current', 'page');
      else el('page-tab-' + id).removeAttribute('aria-current');
    }
    sports.load(page);
  }
  function navigate(id) {
    if (!pages.includes(id)) return;
    if (id !== current()) history.pushState(null, '', '/?tab=' + id);
    show();
    window.scrollTo(0, 0);
  }
  for (const id of pages) el('page-tab-' + id).onclick = e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(id);
  };
  window.addEventListener('popstate', show);
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  show();
}
