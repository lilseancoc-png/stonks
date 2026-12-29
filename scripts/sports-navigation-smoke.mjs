// Run the generated client with a minimal browser shell and no network or credentials.
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { renderSports } from '../sports/render.mjs';
import { encodePrefill } from '../lib/sports/prefill.mjs';
import { applyOwnerSettingsRequest, ownerSettingsView } from '../lib/owner-settings.mjs';

const { app } = renderSports();
const storage = new Map();
const sessionStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
const tick = () => new Promise(resolve => setImmediate(resolve));
async function open(search, { enabled = true, owner = true, status = 200, error } = {}) {
  const location = new URL('https://sports.test/' + search);
  const navigate = (_, __, path) => { location.href = new URL(path, location).href; };
  const requests = [], listeners = {}, nodes = new Map();
  let settings = null;
  function createElement() {
    return {
      children: [], dataset: {}, setAttribute() {}, showModal() {},
      append(...kids) { this.children.push(...kids); },
      get childElementCount() { return this.children.length; },
      replaceChildren() { this.mounted = false; this.children = []; },
    };
  }
  const element = key => {
    if (key.endsWith('-root')) return null; // No board rendering needed.
    if (!nodes.has(key)) nodes.set(key, {
      ...createElement(), hidden: true, content: { cloneNode() {} }, removeAttribute() {},
      replaceWith() { element('main').mounted = true; },
    });
    return nodes.get(key);
  };
  const document = {
    createElement, body: { dataset: {} }, documentElement: { lang: 'zh-TW', dataset: {}, classList: { remove() {} } },
    readyState: 'loading', addEventListener() {}, getElementById: element,
    querySelector: element, querySelectorAll: () => [],
  };
  const browser = {
    document, location, history: { pushState: navigate, replaceState: navigate }, sessionStorage,
    URL, URLSearchParams, TextDecoder, atob, setTimeout, clearTimeout, scrollTo() {},
    matchMedia: () => ({ matches: false }), addEventListener(type, fn) { listeners[type] = fn; },
    async fetch(path, init) {
      const operation = new URL(path, location).searchParams.get('sports');
      requests.push(operation || path);
      if (path === '/api/auth/me') return Response.json({
        enabled, authed: owner, trackRecord: owner, topPicks: owner, sports: owner,
      });
      if (path === '/api/auth/owner-settings') {
        if (init.body) settings = applyOwnerSettingsRequest(settings, JSON.parse(init.body), { site: 'sports' }).doc;
        return Response.json(ownerSettingsView(settings, { site: 'sports' }));
      }
      if (operation === 'status' && status === 200) return Response.json({ schema_version: 1, sources: {}, window: {} });
      return Response.json({ error }, { status: status === 200 ? 503 : status });
    },
  };
  browser.window = browser;
  runInNewContext(app, browser);
  await tick();
  return { browser, element, location, requests, listeners, active: () => document.body.dataset.activeTab };
}

const entry = encodePrefill({ operator: 'betr', legs: [
  { sport: 'nba', game_id: '123', player_id: '456', stat: 'points', side: 'over', threshold: 22.5 },
] });
const unconfigured = await open('?tab=sports-nba', { enabled: false });
assert.equal(unconfigured.active(), 'login');
assert.equal(unconfigured.element('.login').hidden, true);
assert.match(unconfigured.element('status').textContent, /sign-in is not enabled/);
assert.deepEqual(unconfigured.requests, ['/api/auth/me']);
const guest = await open('?tab=Sports-Pick-Builder&entry=' + entry, { owner: false });
assert.deepEqual(guest.requests, ['/api/auth/me']);
assert.equal(guest.element('.login').hidden, false);
guest.element('.login').onclick();
const retry = await open('?denied=role', { owner: false });
retry.element('.login').onclick();
const builder = await open('');
assert.equal(builder.active(), 'sports-pick-builder');
assert.equal(JSON.parse(storage.get('stonks-sports-draft-v1')).legs[0].player_id, '456');
assert(!builder.location.searchParams.has('entry'));
assert(!storage.has('sports-return'));
assert.equal((await open('?tab=NFL')).active(), 'sports-nfl');
const mlb = await open('?tab=MLB&player=660271');
assert.equal(mlb.active(), 'sports-mlb');
assert(mlb.requests.includes('player'));

for (const [status, error] of [[401, 'auth required'], [403, 'Sports is unavailable for this session']]) {
  const expired = await open('?tab=soccer', { status, error });
  assert.equal(expired.active(), 'login');
  assert.equal(expired.element('main').mounted, false);
  assert.equal(expired.element('settings').hidden, true);
  assert.equal(expired.element('.login').hidden, false);
  expired.listeners.popstate();
  assert.equal(expired.active(), 'login');
  assert.deepEqual(expired.requests, ['/api/auth/me', 'status']);
}
const rejected = await open('?tab=NBA', { status: 403, error: 'Same-origin request required' });
assert.equal(rejected.active(), 'sports-nba');
assert.equal(rejected.element('main').mounted, true);
// Exercise the action callbacks after translation has changed the visible labels.
const ui = await open('');
ui.element('settings').onclick();
await tick();
const rows = () => ui.element('switches').children;
const setting = () => rows().find(row => row.className === 'setting');
const input = () => setting().children[0].children[0];
async function perform(action, confirm) {
  const button = rows().flatMap(row => row.children).find(child => child.dataset?.action === action);
  assert(button, action);
  button.textContent = '已翻譯';
  ui.browser.confirm = () => confirm;
  button.onclick();
  await tick();
}
input().checked = false;
input().onchange();
await tick();
assert.equal(input().checked, false);
assert.equal(rows()[1].children[1].children.length, 1, 'one history entry');
for (const action of ['reset', 'undo', 'reset-all']) {
  await perform(action, false);
  assert.equal(input().checked, false, 'cancelling leaves the setting untouched');
}
await perform('reset', true);
assert.equal(input().checked, true);
await perform('undo', true);
assert.equal(input().checked, false);
await perform('reset-all', true);
assert.equal(input().checked, true);
console.log('Sports login retries, deep links, session expiry and settings controls passed.');
