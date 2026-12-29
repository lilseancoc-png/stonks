// Guard the boundary before a production site or a worker can access data.
// Vercel and Actions have different credentials scoped to the same site bucket.
export const SPORTS_READY = '_stonks/sports-ready.json';
export const BUCKETS = Object.freeze({stocks:'stonks-data', sports:'mingstreet-sports-data'});

export function requireBucket(site, env = process.env) {
  if (!Object.hasOwn(BUCKETS, site) || env.R2_BUCKET !== BUCKETS[site] || env.R2_ENDPOINT ||
      !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_ACCOUNT_ID) {
    throw Error('Wrong or incomplete ' + site + ' storage configuration');
  }
}

export async function requireSportsStorage(store, env = process.env) {
  requireBucket('sports', env);
  const ready = JSON.parse(await store.rawGet(SPORTS_READY) || 'null');
  if (store.backend !== 'r2' || ready?.v !== 1 || !ready.objects || ready.verified !== ready.objects + 1)
    throw Error('Sports storage migration has not been verified');
}

// Never carry a legacy setting or editor from the other site into a backup.
export function siteSettingsBytes(body, site) {
  if (body == null) return null;
  const d = JSON.parse(body);
  if (d.version !== 1 || !d.values || !Array.isArray(d.history)) throw Error('Unsupported owner settings document');
  const keep = k => typeof k === 'string' && k.startsWith('SPORTS_') === (site === 'sports');
  const values = Object.fromEntries(Object.entries(d.values).filter(([key]) => keep(key)));
  const history = d.history.map(h => ({...h, changes:h.changes.filter(c => keep(c.key))})).filter(h => h.changes.length);
  return Buffer.from(JSON.stringify({version:d.version, values, history, seq:d.seq || 0,
    updatedAt:history[0]?.at || null, by:history[0]?.by || null}));
}

// One small private settings recovery point per day of the week. R2 stays
// authoritative for all reads and leased writes. No backup enters public/.
export async function deploymentBackup(site, env = process.env) {
  if (env.VERCEL_ENV !== 'production') return;
  requireBucket(site, env);
  const { store } = await import('./datastore.mjs');
  if (site === 'sports') await requireSportsStorage(store, env);
  const token = site === 'sports' ? env.BLOB_READ_WRITE_TOKEN : env.STOCKS_BLOB_READ_WRITE_TOKEN;
  if (!token) throw Error('Missing project Blob binding');
  const { put, get } = await import('@vercel/blob');
  const key = site + '/recovery/settings-' + new Date().getUTCDay() + '.json';
  const settings = siteSettingsBytes(await store.rawGet('owner-settings.json'), site);
  const body = JSON.stringify({ site, savedAt: new Date().toISOString(), settings: settings && JSON.parse(settings) });
  const opts = { token, access:'private' };
  await put(key, body, { ...opts, contentType:'application/json', addRandomSuffix:false, allowOverwrite:true });
  const copy = await get(key, { ...opts, useCache:false });
  if (!copy?.stream || await new Response(copy.stream).text() !== body) throw Error('Private backup readback failed');
  console.log('Verified private ' + site + ' storage and settings recovery point');
}
