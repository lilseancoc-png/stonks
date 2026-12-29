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

export async function migrate(src, dst, {seal = false, workers = 12} = {}) {
  if (src === dst || src.backend !== 'r2' || dst.backend !== 'r2') throw Error('Separate R2 stores required');
  if (await dst.rawGet(readyKey) || await dst.rawGet('_stonks/published.json')) throw Error('Destination already active');
  const prior = JSON.parse(await dst.rawGet(checkpoint) || '{}');
  const list = async () => (await src.rawList(SPORTS_PREFIX)).sort((a,b) => a.key.localeCompare(b.key));
  const before = await list();
  if (!before.length || before.some(o => !isSportsKey(o.key) || !o.size)) throw Error('Invalid source listing');
  const inventory = new Set(before.map(o=>o.key));
  for (const k of ['nba','mlb','nfl','soccer']) if (!inventory.has(SPORTS_PREFIX+k+'/players.json')) throw Error('Incomplete league data');
  const existing = new Set((await dst.rawList('')).map(o=>o.key));
  for (const key of existing) if (![checkpoint, OWNER_SETTINGS_KEY].includes(key) && !inventory.has(key)) throw Error('Unexpected destination record');
  const receipts = {}, stats = {objects:before.length, bytes:0, written:0, verified:0};
  const copy = async (key, body) => {
    if (!body) throw Error('Source record missing');
    const digest = sha(body);
    let other = existing.has(key) ? await dst.rawGet(key) : null;
    if (!other || sha(other)!==digest) {
      if (other && prior[key]!==sha(other)) throw Error('Destination changed independently');
      await dst.rawPut(key, body);
      other = await dst.rawGet(key);
      stats.written++;
    }
    if (!other || sha(other)!==digest) throw Error('Readback mismatch');
    receipts[key]=digest;
    stats.bytes+=body.length;
    if (++stats.verified % 1000 === 0) console.log('Verified',stats.verified);
  };
  let i=0;
  await Promise.all(Array.from({length:workers},async()=>{
    while(i<before.length) {
      const {key}=before[i++];
      await copy(key, await src.rawGet(key));
    }
  }));
  const settings = splitSettings(await src.rawGet(OWNER_SETTINGS_KEY),true);
  await copy(OWNER_SETTINGS_KEY,settings);
  await dst.rawPut(checkpoint,JSON.stringify(receipts));
  if (JSON.stringify(before)!==JSON.stringify(await list()) ||
      !settings.equals(splitSettings(await src.rawGet(OWNER_SETTINGS_KEY),true))) throw Error('Source changed, repeat before launch');
  if ((await dst.rawList(SPORTS_PREFIX)).length!==before.length) throw Error('Count mismatch');
  if (seal) await dst.rawPut(readyKey,JSON.stringify({v:1,at:new Date().toISOString(),...stats}));
  return {...stats, sealed:seal};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const env=process.env;
  const fields=['ACCOUNT_ID','BUCKET','ACCESS_KEY_ID','SECRET_ACCESS_KEY'];
  if (fields.some(k=>!env['SPORTS_R2_'+k] || !env['R2_'+k]) || env.R2_BUCKET!=='stonks-data' ||
      env.SPORTS_R2_BUCKET!=='mingstreet-sports-data' || env.SPORTS_R2_ACCESS_KEY_ID===env.R2_ACCESS_KEY_ID ||
      env.SPORTS_R2_ACCOUNT_ID!==env.R2_ACCOUNT_ID || env.R2_ENDPOINT) throw Error('Check bucket scopes');
  const dst=createStore({r2AccountId:env.SPORTS_R2_ACCOUNT_ID,r2Bucket:env.SPORTS_R2_BUCKET,
    r2AccessKeyId:env.SPORTS_R2_ACCESS_KEY_ID,r2SecretAccessKey:env.SPORTS_R2_SECRET_ACCESS_KEY});
  console.log(await migrate(store,dst,{seal:process.argv.includes('--seal')}));
}
