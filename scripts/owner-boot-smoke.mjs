#!/usr/bin/env node
// The one Owner start-up read (2026-12-22, lib/owner-boot.mjs): only an Owner
// gets it, it is never cached, each part equals what its own request returns,
// and a part that is slow, too large or broken is left out instead of failing
// the session check. Offline, against an in-memory store.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import handler from '../api/auth/[action].js';
import { store } from '../lib/datastore.mjs';
import { signSession, SESSION_COOKIE } from '../lib/session.mjs';
import { isRetiredKey } from '../lib/premium-keys.mjs';
import { BOOT_API, BOOT_DATA, bootWanted, ownerBootBody, ownerBootEnabled } from '../lib/owner-boot.mjs';

let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const same = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
Object.assign(process.env, { PRIVATE_DATA_ENABLED: '1', SESSION_SECRET: 'owner-boot-smoke-fixture-only' });
delete process.env.OWNER_BOOT;

const files = {
  'manifest-free.json': { spots: { NVDA: 140 } }, 'manifest.json': { oi: { rows: [1, 2] }, note: 'quotes " and </script>' },
  'picks-open.json': { open: [{ symbol: 'NVDA', optionPnlPct: 4 }] }, 'owner-market-brief.json': { headline: 'Synthetic' },
};
let reads = [];
const real = { get: store.get, rawGet: store.rawGet };
for (const m of ['put', 'del']) store[m] = async () => { throw new Error('the start-up read must never write'); };
const read = async (key) => { reads.push(key); return key in files ? Buffer.from(JSON.stringify(files[key])) : null; };
store.get = read; store.rawGet = read;

async function call({ claims = null, headers = {}, query = { action: 'me' }, method = 'GET' } = {}) {
  const out = { status: 200, headers: {}, text: '' };
  const res = {
    setHeader(k, v) { out.headers[k.toLowerCase()] = v; }, getHeader: (k) => out.headers[k.toLowerCase()],
    status(c) { out.status = c; return res; }, set statusCode(c) { out.status = c; }, get statusCode() { return out.status; },
    json(v) { out.text = JSON.stringify(v); return res; }, end(v) { if (v != null) out.text = String(v); return res; },
  };
  const cookie = claims ? `${SESSION_COOKIE}=${await signSession(claims)}` : '';
  await handler({ method, query, headers: { host: 'example.test', cookie, ...headers } }, res);
  return { ...out, body: JSON.parse(out.text) };
}
const OWNER = { sub: '1', name: 'Owner', tr: true, tp: true };
const ask = (want) => ({ 'x-mingstreet-boot': want });
try {
  // Who gets it.
  for (const [who, claims] of [['a visitor', null], ['a member', { sub: '2' }], ['one claim', { sub: '3', tr: true }], ['the other claim', { sub: '4', tp: true }]]) {
    reads = [];
    const r = await call({ claims, headers: ask('home') });
    ok(!('boot' in r.body) && reads.length === 0, who + ' gets no start-up data and reads nothing');
  }
  same(bootWanted({ headers: ask('everything') }), null, 'an unknown page kind is ignored');
  for (const bad of ['__proto__', 'constructor', '']) same(bootWanted({ headers: ask(bad) }), null, 'the header names a known kind only');
  const plain = await call({ claims: OWNER });
  ok(!('boot' in plain.body), 'the plain session check stays small');
  same((await call({ claims: OWNER, headers: ask('page'), method: 'POST' })).body.boot, undefined, 'reads only');

  // What it holds.
  const page = await call({ claims: OWNER, headers: ask('page') });
  same(page.headers['cache-control'], 'private, no-store', 'never cached');
  const { boot, ...session } = page.body;
  same(session, plain.body, 'the session part is the plain answer');
  same(Object.keys(boot.data), ['manifest-free.json', 'manifest.json'], 'every page gets the two manifests');
  same(boot.data['manifest.json'], files['manifest.json'], 'a stored file arrives unchanged');
  same(boot.api['owner-controls'].log, (await call({ claims: OWNER, query: { action: 'owner-controls' } })).body.log, 'controls');
  same(boot.api['owner-watchlist'], (await call({ claims: OWNER, query: { action: 'owner-watchlist' } })).body, 'watchlist');
  same(Object.keys(boot.api['checker-summary']).sort(), Object.keys((await call({ claims: OWNER, query: { action: 'me', checker: 'summary' } })).body).sort(), 'update checker line');
  const home = await call({ claims: OWNER, headers: ask('home') });
  same(home.body.boot.data['picks-open.json'], files['picks-open.json'], 'Home adds the open trades');
  same(home.body.boot.data['owner-market-brief.json'], files['owner-market-brief.json'], 'and the Owner brief');

  // Anything wrong leaves that part out.
  store.get = async (key) => { if (key === 'manifest.json') throw new Error('store down'); return read(key); };
  const partial = await call({ claims: OWNER, headers: ask('page') });
  ok(partial.status === 200 && partial.body.authed && partial.body.boot.data['manifest-free.json'] && !('manifest.json' in partial.body.boot.data), 'a failed file is left out');
  store.get = read;
  const direct = (opts) => ownerBootBody({ req: { headers: {} }, session: plain.body, want: 'home', store: { get: read }, handlers: {}, ...opts }).then(JSON.parse);
  same(Object.keys((await direct({ maxBytes: 90 })).boot.data).length < 4, true, 'the size cap drops files');
  same((await direct({ partMs: 20, store: { get: (k) => k === 'manifest.json' ? new Promise(() => {}) : read(k) } })).boot.data['manifest.json'], undefined, 'a slow file is not waited for');
  same((await direct({ handlers: { 'owner-controls': async (q, r) => r.status(502).json({ error: 'x' }) } })).boot.api, {}, 'an error answer is not passed on');
  process.env.OWNER_BOOT = '0';
  ok(!ownerBootEnabled() && !('boot' in (await call({ claims: OWNER, headers: ask('home') })).body), 'OWNER_BOOT=0 turns it off');
  delete process.env.OWNER_BOOT;
  for (const key of BOOT_DATA.home) ok(!isRetiredKey(key), key + ' is a live file');

  // The page uses every part it is sent, and still has its own request for each.
  const src = (await Promise.all(['app-js', 'owner-controls-client', 'stock-page-js', 'update-checker-client'].map((f) => readFile(new URL('./render/' + f + '.mjs', import.meta.url), 'utf8')))).join('\n');
  for (const key of BOOT_DATA.home) ok(src.includes("bootJson('" + key + "')"), 'the page reads ' + key + ' from it');
  for (const name of BOOT_API) ok(src.includes("takeBoot('api', '" + name + "')"), 'the page reads ' + name + ' from it');
} finally { Object.assign(store, real); }
console.log('owner boot smoke passed: ' + checks + ' checks');
