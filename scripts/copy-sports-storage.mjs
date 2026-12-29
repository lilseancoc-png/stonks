// One-off copy. No deletes, no stock writes, no public data, no credentials in logs.
// Run only while the destination is offline. An activated bucket is never reseeded.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { store, createStore } from '../lib/datastore.mjs';
import { SPORTS_PREFIX, isSportsKey } from '../lib/sports/store.mjs';
import { OWNER_SETTINGS_KEY, OWNER_SETTINGS_VERSION } from '../lib/owner-settings.mjs';

const checkpoint = '_stonks/migration/sports-v1.json';
const readyKey = '_stonks/sports-ready.json';
const sha = b => createHash('sha256').update(b).digest('hex');

export function splitSettings(body, sports) {
  const d = body == null ? {version: OWNER_SETTINGS_VERSION, values: {}, history: []} : JSON.parse(body);
  if (d.version !== OWNER_SETTINGS_VERSION || !d.values || !Array.isArray(d.history)) throw Error('Invalid settings');
  const keep = key => typeof key === 'string' && key.startsWith('SPORTS_') === sports;
  const values = Object.fromEntries(Object.entries(d.values).filter(([key]) => keep(key)));
  const history = d.history.map(h => ({...h, changes:h.changes.filter(c => keep(c.key))})).filter(h => h.changes.length);
  return Buffer.from(JSON.stringify({version: d.version, values, history, seq:d.seq || 0,
    updatedAt:history[0]?.at || null, by:history[0]?.by || null}));
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const env=process.env;
  const fields=['ACCOUNT_ID','BUCKET','ACCESS_KEY_ID','SECRET_ACCESS_KEY'];
  if (fields.some(k=>!env['SPORTS_R2_'+k] || !env['R2_'+k]) || env.R2_BUCKET!=='stonks-data' ||
      env.SPORTS_R2_BUCKET!=='mingstreet-sports-data' || env.SPORTS_R2_ACCESS_KEY_ID===env.R2_ACCESS_KEY_ID ||
      env.SPORTS_R2_ACCOUNT_ID!==env.R2_ACCOUNT_ID || env.R2_ENDPOINT) throw Error('Check bucket scopes');
  const dst=createStore({r2AccountId:env.SPORTS_R2_ACCOUNT_ID,r2Bucket:env.SPORTS_R2_BUCKET,
    r2AccessKeyId:env.SPORTS_R2_ACCESS_KEY_ID,r2SecretAccessKey:env.SPORTS_R2_SECRET_ACCESS_KEY});
  // Read-only reconciliation after the domain switch. Never overwrite live Sports edits.
  const verified = JSON.parse(await dst.rawGet(checkpoint));
  const seal = JSON.parse(await dst.rawGet(readyKey));
  if(!seal?.verified || seal.verified!==Object.keys(verified).length) throw Error("No matching receipt");
  const rows = await store.rawList(SPORTS_PREFIX);
  const changed = rows.filter(o=>!verified[o.key] || !o.uploadedAt || Date.parse(o.uploadedAt)>=Date.parse(seal.at)-300000);
  let mismatches=0;
  for(const {key} of changed) {
    if(!isSportsKey(key)) throw Error("Invalid record");
    const src = await store.rawGet(key);
    if(sha(src)!==verified[key] && sha(src)!==sha(await dst.rawGet(key) || Buffer.alloc(0))) mismatches++;
  }
  const settings=splitSettings(await store.rawGet(OWNER_SETTINGS_KEY),true);
  if(sha(settings)!==verified[OWNER_SETTINGS_KEY]) mismatches++;
  console.log({sealedCount:seal.objects, legacyCount:rows.length, recentlyWritten:changed.length, mismatches});
  if (mismatches || rows.length!==seal.objects) throw Error('Reconcile the late writes before archiving');
}
