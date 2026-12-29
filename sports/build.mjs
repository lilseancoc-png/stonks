// The only public files in this deployment. No market bake, credentials or data needed.
import { mkdir, writeFile, copyFile, rm } from 'node:fs/promises';
import { Script } from 'node:vm';
import { renderSports } from './render.mjs';

const { html, app, styles, locales } = renderSports();
new Script(app);
const out = new URL('./public/', import.meta.url);
await rm(out, { recursive: true, force: true });
await mkdir(new URL('i18n/', out), { recursive: true });
for (const [code, bytes] of Object.entries(locales)) await writeFile(new URL(`i18n/${code}.json`, out), bytes);
for (const [name, bytes] of Object.entries({ 'index.html': html, 'app.js': app, 'styles.css': styles })) {
  await writeFile(new URL(name, out), bytes);
}
await copyFile(new URL('./favicon.svg', import.meta.url), new URL('favicon.svg', out));
console.log('Mingstreet Sports built in sports/public/');

if (process.env.VERCEL_ENV === 'production') {
  const { deploymentBackup } = await import('../lib/site-storage.mjs');
  await deploymentBackup('sports');
}
