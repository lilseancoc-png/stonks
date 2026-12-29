import { readFileSync } from 'node:fs';

// Translators maintain one source per language. Only labels marked as
// shared are published by both builds. Other unlisted keys belong to Stocks.
const catalog = JSON.parse(readFileSync(new URL('../i18n/site-keys.json', import.meta.url), 'utf8'));
const sports = new Set(catalog.sportsOnly);
const shared = new Set(catalog.shared);

export function siteLocale(site, source) {
  if (site !== 'sports' && site !== 'stocks') throw Error('Unknown locale destination');
  const { lang, strings } = JSON.parse(source);
  const entries = Object.entries(strings).filter(([key]) =>
    site === 'sports' ? sports.has(key) || shared.has(key) : !sports.has(key));
  return JSON.stringify({ lang, strings: Object.fromEntries(entries) }) + '\n';
}
