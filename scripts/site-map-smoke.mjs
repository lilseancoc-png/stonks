// Site map + wayfinding smoke: every page the app can open sits in exactly one
// sidebar section, Owner pages stay in the Owner section only, and the shared
// chart helpers (round axis ticks, sparkline area) behave.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SITE_SECTIONS, TAB_BAR_SECTIONS, TAB_BAR_OWNER_SECTION, siteMapForClient } from "./render/site-map.mjs";
import { renderAppJs } from "./render/app-js.mjs";

const appJs = renderAppJs({});

function arrayLiteral(name) {
  const m = appJs.match(new RegExp(`var ${name} = (\\[[^\\]]*\\]);`));
  assert.ok(m, `${name} must be declared in app.js`);
  return JSON.parse(m[1].replace(/'/g, '"'));
}
const pageTabs = arrayLiteral("PAGE_TAB_IDS");
const ownerTabs = Object.keys(JSON.parse(appJs.match(/var OWNER_TABS = (\{[^}]*\});/)[1]
  .replace(/'([^']+)'/g, '"$1"').replace(/([{,]\s*)([a-z][a-z-]*)\s*:/g, '$1"$2":')));

const mapIds = SITE_SECTIONS.flatMap((sec) => sec.items.map((it) => it.id));
assert.equal(new Set(mapIds).size, mapIds.length, "A page may appear in only one section");
assert.deepEqual([...mapIds].sort(), [...pageTabs].sort(), "The site map must list every page tab, and nothing else");

const ownerSection = SITE_SECTIONS.find((sec) => sec.owner);
assert.ok(ownerSection, "An Owner section must exist");
assert.deepEqual(SITE_SECTIONS.flatMap(s => s.items.filter(it => it.owner).map(it => it.id)).sort(), [...ownerTabs].sort(), "Owner policy covers restricted pages in every section");
for (const sec of SITE_SECTIONS.filter((s) => !s.owner)) {
  for (const it of sec.items) assert.equal(!!it.owner, ownerTabs.includes(it.id), `${it.id} has the same access policy in every section`);
}
for (const sec of SITE_SECTIONS) {
  assert.ok(sec.label && sec.short && sec.desc, `${sec.id} needs a label, short label and description`);
  for (const it of sec.items) {
    assert.ok(it.label, `${it.id} needs a label`);
    assert.ok(it.blurb && it.blurb.length <= 140, `${it.id} needs a one-line blurb`);
  }
}
for (const id of TAB_BAR_SECTIONS) assert.ok(SITE_SECTIONS.some((s) => s.id === id && !s.owner), `Tab bar section ${id} must be public`);
assert.ok(SITE_SECTIONS.some((s) => s.id === TAB_BAR_OWNER_SECTION && s.owner), 'The tab bar Owner button must open an Owner section');
assert.equal(JSON.parse(appJs.match(/var SITE_MAP = (.*);\n/)[1]).length, siteMapForClient().length);

function helper(name) {
  const a = appJs.indexOf(`  function ${name}(`);
  assert.ok(a >= 0, `${name} must exist`);
  const b = appJs.indexOf("\n  }\n", a) + 4;
  return new Function(`${appJs.slice(a, b)}; return ${name};`)();
}
const niceTicks = helper("niceTicks");
assert.deepEqual(niceTicks(198.4, 237.9, 5), { values: [200, 210, 220, 230], decimals: 0 });
assert.deepEqual(niceTicks(4.31, 4.62, 5).values, [4.4, 4.5, 4.6]);
assert.deepEqual(niceTicks(5, 5, 5).values, []);
for (const [lo, hi] of [[0.013, 0.021], [-3.2, 4.1], [1200, 98000]]) {
  const t = niceTicks(lo, hi, 5);
  assert.ok(t.values.length >= 2 && t.values.length <= 12, `ticks for ${lo}..${hi}`);
  assert.ok(t.values.every((v) => v >= lo - 1e-9 && v <= hi + 1e-9), `ticks stay inside ${lo}..${hi}`);
}
const sparkAreaHtml = helper("sparkAreaHtml");
assert.equal(sparkAreaHtml("0,10 50,4 100,8", 30), '<polygon class="spark-area" points="0,30 0,10 50,4 100,8 100,30"/>');
assert.equal(sparkAreaHtml("5,5", 30), "");

// Split view: the button sits beside the theme switch, panes load the site
// itself with ?embed=1, and framing stays limited to this site.
const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
assert.match(indexHtml, /id="split-toggle"[\s\S]{0,1500}id="theme-toggle"/, "Split view button must sit next to the theme switch");
// Language picker: right before the theme switch, kept out of translation.
// Checked against the renderer: the committed index.html only picks the
// picker up at the next scheduled build.
const htmlSrc = readFileSync(new URL("./render/html.mjs", import.meta.url), "utf8");
assert.match(htmlSrc, /\$\{i18nPickerHtml\(\)\}\s*<button id="theme-toggle"/, "Language picker must sit next to the theme switch");
const { i18nPickerHtml } = await import("./render/i18n-client.mjs");
assert.match(i18nPickerHtml(), /class="lang-control"[^>]*translate="no"/, "Language picker must not translate itself");
assert.match(indexHtml, /classList\.add\('is-embed'\)/, "Panes must hide the site chrome before first paint");
assert.ok(appJs.includes("var IS_EMBED = ") && appJs.includes("function splitOpen(") && appJs.includes("splitRestore();"), "Split view code must be in app.js");
assert.ok(appJs.includes("'&embed=1'"), "Panes must load the site in embed mode");
const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
const secHeaders = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));
assert.equal(secHeaders["X-Frame-Options"], "SAMEORIGIN", "Only this site may frame its pages");
assert.match(secHeaders["Content-Security-Policy"], /frame-ancestors 'self'(;|$)/);
assert.match(secHeaders["Content-Security-Policy"], /frame-src 'self' /);

// Sidebar trim + bigger page text: no section descriptions in the sidebar, four
// recent chips there, and small sizes scale only inside .page-pane.
assert.ok(!indexHtml.includes("side-nav-group-desc"), "Sidebar sections carry no description line");
assert.ok(appJs.includes("}).slice(0, 4).map(function(entry){"), "The sidebar shows four recently viewed pages");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
assert.match(css, /\.page-pane \{\n  --ts: 1\.1;/, "Feature pages set the text scale");
assert.match(css, /font-size: var\(--t-13\)/, "Small sizes use the shared type scale");
assert.match(css, /\.page-pane \{ --t-10:11px; --t-11:12px; --t-12:13px; --t-13:14px;/, "Feature pages read one whole-pixel step larger");
{
  const sizes = new Set([...css.matchAll(/font-size\s*:\s*([\d.]+)(px|rem)\b/g)].map((m) => m[0]));
  assert.ok(sizes.size <= 12, `Raw px/rem font sizes stay rare (found ${sizes.size}); use the --t-<n> scale`);
}
assert.ok(!/(^|\n)\s*:root \{[^}]*--ts:/.test(css), "The header and sidebar keep scale 1");

console.log("site map smoke passed");
