// One Owner start-up read (2026-12-22). Every Owner page used to open with
// about 16 separate calls to this one function: the session check, the two
// manifest sidecars, the controls, the watchlist, the Update checker line and
// the Home tiles, each a function run and most of them the same on every page.
// The page now asks once: GET /api/auth/me with the header
// `X-Mingstreet-Boot: page` (or `home`) answers the session check plus `boot`,
// which holds the parts below. The browser uses each part once, in place of
// its own request (takeBoot in scripts/render/app-js.mjs).
//
// Nothing depends on it. A part that is missing, slow, too large or failed is
// left out and the page asks for it on its own, as before. Public visitors
// never get `boot`: their files come from the shared edge cache. OWNER_BOOT=0
// (a Vercel value) turns it off.
//
// The answer is private and never cached: api/auth/[action].js sets
// `private, no-store` before it calls this, and only for a session with both
// Owner claims, the same rule lib/data-response.mjs applies to `&owner=1`.
export const BOOT_HEADER = 'x-mingstreet-boot';
const EVERY_PAGE = ['manifest-free.json', 'manifest.json'];
// Read in this order, so the size cap drops the least needed file first.
export const BOOT_DATA = Object.freeze({
  page: Object.freeze([...EVERY_PAGE]),
  home: Object.freeze([...EVERY_PAGE, 'picks-open.json', 'owner-market-brief.json']),
});
export const BOOT_API = Object.freeze(['owner-controls', 'owner-watchlist', 'checker-summary']);
// Vercel caps a function answer at 4.5 MB; stay well under it.
export const BOOT_MAX_BYTES = 3_000_000;
export const BOOT_PART_MS = 4000;

export const bootWanted = (req) => {
  const v = String(req?.headers?.[BOOT_HEADER] || '');
  return Object.hasOwn(BOOT_DATA, v) ? v : null;
};
export const ownerBootEnabled = (env = process.env) => env.OWNER_BOOT !== '0' && env.PRIVATE_DATA_ENABLED === '1';

// Resolves to the value, or null when it fails or takes too long.
async function within(ms, run) {
  let timer;
  try {
    return await Promise.race([run(), new Promise((done) => { timer = setTimeout(() => done(null), ms); })]);
  } catch { return null; } finally { clearTimeout(timer); }
}

// Runs one of the function's own GET handlers and keeps its JSON answer, so
// the part is byte for byte what the page's own request would have returned.
async function capture(handler, req, query) {
  let status = 200, body = null;
  const res = {
    setHeader() { return res; }, getHeader() { return undefined; },
    status(code) { status = code; return res; },
    json(value) { body = value; return res; },
    end() { return res; },
  };
  await handler({ method: 'GET', headers: req.headers, cookies: req.cookies, query }, res);
  return status === 200 && body && typeof body === 'object' ? JSON.stringify(body) : null;
}

// session: the object /api/auth/me answers. handlers: { 'owner-controls', ... }.
// Returns the whole answer as JSON text. The stored files are passed through
// as they are; the browser checks the text when it parses it and falls back
// to the plain session check if a stored file was ever cut short.
export async function ownerBootBody({ req, session, want, store, handlers, maxBytes = BOOT_MAX_BYTES, partMs = BOOT_PART_MS }) {
  const queries = { 'checker-summary': { checker: 'summary' } };
  const [files, answers] = await Promise.all([
    Promise.all(BOOT_DATA[want].map(async (key) => [key, await within(partMs, () => store.get(key))])),
    Promise.all(BOOT_API.map(async (name) => [name, handlers[name] ? await within(partMs, () => capture(handlers[name], req, queries[name] || {})) : null])),
  ]);
  let used = 0;
  const parts = (list) => list.map(([name, value]) => {
    if (value == null) return null;
    const text = String(value).trim();
    const size = Buffer.byteLength(text);
    if (!size || used + size > maxBytes) return null;
    used += size;
    return JSON.stringify(name) + ':' + text;
  }).filter(Boolean).join(',');
  const api = parts(answers), data = parts(files);
  const head = JSON.stringify(session);
  return head.slice(0, -1) + ',"boot":{"api":{' + api + '},"data":{' + data + '}}}';
}
