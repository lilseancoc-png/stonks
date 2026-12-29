// The data workflows already commit the rendered site. Vercel only needs to
// copy these browser assets; API functions and middleware are built separately.
// app.js and styles.css ship as smaller copies (lib/deploy-assets.mjs).
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { minifyAsset, minifyOn, pointPageAt } from "../lib/deploy-assets.mjs";
import { siteLocale } from "../lib/site-locales.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "public");
const assets = [
  "index.html",
  "app.js",
  "styles.css",
  "welcome.html",
  "favicon.svg",
  "manifest.webmanifest",
  "sw.js",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "js/streaks.js",
  "js/book-views.js",
  "js/vendor/html-to-image-1.11.11.js",
  // CHART_LIB in scripts/render/chart-kit-js.mjs: every zoomable time-series
  // chart loads it on first use. It was missing from this list from #746
  // (2026-11-05) to 2026-11-18, so production 404'd it and every such chart
  // read "The chart could not load".
  "js/vendor/lightweight-charts-4.2.3.js",
  "i18n/zh-CN.json",
  "i18n/zh-TW.json",
  "i18n/ja.json",
  "i18n/ko.json",
];

await rm(output, { recursive: true, force: true });
for (const asset of assets) {
  const target = resolve(output, asset);
  await mkdir(dirname(target), { recursive: true });
  const source = resolve(root, asset);
  if (asset.startsWith("i18n/")) {
    await writeFile(target, siteLocale("stocks", await readFile(source, "utf8")));
  } else {
    await copyFile(source, target);
  }
}
console.log(`Staged ${assets.length} browser assets in public/.`);

if (minifyOn()) {
  const page = resolve(output, "index.html");
  let html = await readFile(page, "utf8");
  for (const name of ["app.js", "styles.css"]) {
    const { code, note } = await minifyAsset(name, await readFile(resolve(root, name), "utf8"));
    const next = code && pointPageAt(html, name, code);
    if (!next) {
      console.warn(`${name}: shipping the readable file (${code ? "its address was not found in index.html" : note}).`);
      continue;
    }
    await writeFile(resolve(output, name), code, "utf8");
    html = next;
    console.log(`${name}: ${note}.`);
  }
  await writeFile(page, html, "utf8");
}

if (process.env.VERCEL_ENV === 'production') {
  const { deploymentBackup } = await import('../lib/site-storage.mjs');
  await deploymentBackup('stocks');
}
