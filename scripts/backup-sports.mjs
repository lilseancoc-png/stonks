// Independent daily recovery copy for non-reconstructible Sports records.
// Never walk stock request-time keys, and never prune a historical backup.
import { store } from '../lib/datastore.mjs';
import { requireSportsStorage, siteSettingsBytes } from '../lib/site-storage.mjs';
import { SPORTS_PREFIX } from '../lib/sports/store.mjs';
import { archiveKey, packArchive, unpackArchive, BACKUP_RAW_KEYS, BACKUP_RAW_PATTERN, BACKUP_RAW_PREFIXES } from '../lib/data-archive.mjs';
import { etClock } from '../lib/us-equity-calendar.mjs';

await requireSportsStorage(store);
const date = etClock(Date.now()).date;
const files = {}, sizes = {};
const add = (key, bytes) => {
  if (!bytes) throw Error('Missing Sports backup input');
  files[key] = JSON.parse(bytes);
  sizes[key] = bytes.length;
};
add('owner-settings.json', siteSettingsBytes(await store.rawGet('owner-settings.json'), 'sports'));
for (const {key} of await store.rawList(SPORTS_PREFIX)) {
  if (BACKUP_RAW_KEYS.includes(key) || BACKUP_RAW_PATTERN.test(key) ||
      BACKUP_RAW_PREFIXES.some(p=>key.startsWith(p))) add(key, await store.rawGet(key));
}
const count = Object.keys(files).length;
if (count < 2) throw Error('Incomplete Sports backup');
const key = archiveKey('backups',date);
const bytes = packArchive({v:1, kind:'backups',date, updatedAtIso:new Date().toISOString(),count,sizes,files});
await store.rawPut(key,bytes);
const copy = await store.rawGet(key);
if (!copy?.equals(bytes) || unpackArchive(copy).count !== count) throw Error('Sports backup readback failed');
console.log('Verified daily Sports backup:',count,'records');
