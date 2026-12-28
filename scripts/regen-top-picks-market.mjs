// Rebuild the affected browser assets offline, preserving research timestamps.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import vm from 'node:vm';
import {renderAppJs} from './render/app-js.mjs';
import {renderStylesCss} from './render/styles-css.mjs';
import {trackRecordSection,topPicksSection} from './render/html.mjs';
import {contentAssetVersion} from '../lib/asset-version.mjs';
const root=new URL('../',import.meta.url);
const original=await readFile(new URL('index.html',root),'utf8');
const app=renderAppJs(),css=renderStylesCss();
new vm.Script(app);
let html=original;
for(const [id,render]of[['picks-section',topPicksSection],['accuracy-section',trackRecordSection]]){
 const re=new RegExp('<section class="card" id="'+id+'">[\\s\\S]*?<\\/section>');
 assert(re.test(html),'Existing '+id+' required');html=html.replace(re,()=>render());
}
for(const [name,content]of[['app.js',app],['styles.css',css]])html=html.replace(new RegExp('('+name.replace('.','\\.')+'\\?v=)[^"\\s]+','g'),'$1'+contentAssetVersion(content));
assert.equal(html.match(/window\.STONKS_MANIFEST=(\{.*\});<\/script>/)?.[1],original.match(/window\.STONKS_MANIFEST=(\{.*\});<\/script>/)?.[1]);
await Promise.all([['index.html',html],['app.js',app],['styles.css',css]].map(([name,bytes])=>writeFile(new URL(name,root),bytes)));
console.log('Updated Top Picks and Track Record chrome; research snapshots and rate provenance preserved.');
